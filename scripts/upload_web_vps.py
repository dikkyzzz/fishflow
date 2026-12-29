"""Upload updated website HTML files + the web app build to the production web VPS.

Reads host/user/password from env (FISHFLOW_VPS_HOST / FISHFLOW_VPS_USER /
FISHFLOW_VPS_PASSWORD). Only touches /home/exmine/fishflow-web/html/*.

Usage:
  python scripts/upload_web_vps.py              # site pages + web app build (dist-web)
  python scripts/upload_web_vps.py --site-only  # only website/*.html pages
  python scripts/upload_web_vps.py --nginx      # also upload nginx.conf + test + reload
"""

from __future__ import annotations

import os
import re
import sys

import paramiko  # type: ignore

FILES = [
    (r"website\index.html", "/home/exmine/fishflow-web/html/index.html"),
    (r"website\join.html", "/home/exmine/fishflow-web/html/join.html"),
    (r"website\join.js", "/home/exmine/fishflow-web/html/join.js"),
    (r"website\script.js", "/home/exmine/fishflow-web/html/script.js"),
    (r"website\styles.css", "/home/exmine/fishflow-web/html/styles.css"),
    (r"website\antislop.css", "/home/exmine/fishflow-web/html/antislop.css"),
    (r"website\theme-init.js", "/home/exmine/fishflow-web/html/theme-init.js"),
    (r"website\tos.html", "/home/exmine/fishflow-web/html/tos.html"),
    (r"website\policy.html", "/home/exmine/fishflow-web/html/policy.html"),
    (r"website\404.html", "/home/exmine/fishflow-web/html/404.html"),
    (r"website\robots.txt", "/home/exmine/fishflow-web/html/robots.txt"),
    (r"website\sitemap.xml", "/home/exmine/fishflow-web/html/sitemap.xml"),
]

WEB_APP_DIR = r"dist-web"
WEB_APP_REMOTE = "/home/exmine/fishflow-web/html/app"
SKIP_DIRS = {".vite"}


def collect_web_app_files(root: str) -> list[tuple[str, str]]:
    """Return (absolute_local, relative_remote) pairs for every file in dist-web."""
    out: list[tuple[str, str]] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for name in filenames:
            local = os.path.join(dirpath, name)
            rel = os.path.relpath(local, root).replace("\\", "/")
            out.append((local, rel))
    return out


def main() -> int:
    host = os.environ["FISHFLOW_VPS_HOST"]
    user = os.environ["FISHFLOW_VPS_USER"]
    password = os.environ["FISHFLOW_VPS_PASSWORD"]
    site_only = "--site-only" in sys.argv
    with_nginx = "--nginx" in sys.argv

    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    ssh.connect(host, username=user, password=password, timeout=30)
    try:
        sftp = ssh.open_sftp()
        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        for local_rel, remote in FILES:
            local = os.path.join(here, local_rel)
            sftp.put(local, remote)
            print(f"uploaded {local_rel} -> {remote}")

        if not site_only:
            web_root = os.path.join(here, WEB_APP_DIR)
            if not os.path.isdir(web_root):
                print(f"ERROR: {web_root} missing — run `pnpm build:web` first", file=sys.stderr)
                return 1
            # Ensure the target directory tree exists (sftp mkdir -p equivalent)
            ssh.exec_command(f"mkdir -p {WEB_APP_REMOTE}/icons")[1].channel.recv_exit_status()
            pairs = collect_web_app_files(web_root)
            # Poison guard: refuse to upload a test/E2E build. The web E2E
            # bakes VITE_TASKFLOW_SERVER_URL (ephemeral 127.0.0.1 port) and
            # VITE_GOOGLE_AUTH_ENDPOINT (mock /authorize/budi) into the bundle.
            # Legit local literals in a clean build are exactly port 8787
            # (store placeholder default + i18n example), so anything else is
            # poison. (Once an E2E build overwrote dist-web and production
            # pointed at a dead 127.0.0.1 test server.)
            local_url_re = re.compile(r"http://(?:127\.0\.0\.1|localhost)(?::(\d+))?")
            poisoned: list[str] = []
            for local, rel in pairs:
                if not rel.lower().endswith((".js", ".html", ".css")):
                    continue
                with open(local, "r", encoding="utf-8", errors="replace") as fh:
                    body = fh.read()
                if "/authorize/budi" in body:
                    poisoned.append(f"{rel}: mock Google authorize endpoint (/authorize/budi) baked in")
                    continue
                for m in local_url_re.finditer(body):
                    port = m.group(1) or "80"
                    if port != "8787":
                        poisoned.append(f"{rel}: local server URL {m.group(0)} baked in (test port)")
                        break
            if poisoned:
                for line in poisoned[:5]:
                    print(f"POISONED: {line}", file=sys.stderr)
                print(
                    "ERROR: dist-web looks like a test/E2E build (local test server baked in).\n"
                    "       Run `pnpm build:web` in a clean shell (no VITE_TASKFLOW_SERVER_URL / VITE_GOOGLE_AUTH_ENDPOINT) and retry.",
                    file=sys.stderr,
                )
                return 1
            for local, rel in pairs:
                remote = f"{WEB_APP_REMOTE}/{rel}"
                parent = os.path.dirname(remote)
                # cheap: ensure each needed subdir (icons/ + assets/) exists
                if parent.startswith(WEB_APP_REMOTE):
                    ssh.exec_command(f"mkdir -p '{parent}'")[1].channel.recv_exit_status()
                sftp.put(local, remote)
            print(f"uploaded {len(pairs)} web app files -> {WEB_APP_REMOTE}/")

        if with_nginx:
            local_nginx = os.path.join(here, r"deploy\web\nginx.conf")
            sftp.put(local_nginx, "/home/exmine/fishflow-web/nginx.conf")
            print("uploaded deploy/web/nginx.conf -> /home/exmine/fishflow-web/nginx.conf")
            _, stdout, _ = ssh.exec_command("docker exec fishflow-web-site nginx -t 2>&1")
            test_out = stdout.read().decode().strip()
            print(f"nginx -t: {test_out}")
            if "successful" not in test_out and "ok" not in test_out.lower():
                print("ERROR: nginx config test failed — NOT reloading", file=sys.stderr)
                return 1
            ssh.exec_command("docker exec fishflow-web-site nginx -s reload")[1].channel.recv_exit_status()
            print("nginx reloaded")

        sftp.close()
        # Sanity check: the live site must serve the current release links now.
        _, stdout, _ = ssh.exec_command("curl -s http://127.0.0.1:8088/ | grep -o 'v1\\.8\\.0' | head -1")
        body = stdout.read().decode().strip()
        print(f"live check: first v1.8.0 occurrence on / -> {body!r}")
        _, stdout, _ = ssh.exec_command("curl -s http://127.0.0.1:8088/join | grep -o 'v1\\.8\\.0' | head -1")
        body = stdout.read().decode().strip()
        print(f"live check: first v1.8.0 occurrence on /join -> {body!r}")
        _, stdout, _ = ssh.exec_command("curl -s http://127.0.0.1:8088/ | grep -c 'releases/download/v1\\.4\\.2'")
        stale = stdout.read().decode().strip()
        print(f"live check: stale v1.4.2 download links on / -> {stale}")
        if not site_only:
            _, stdout, _ = ssh.exec_command("curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8088/app/")
            code = stdout.read().decode().strip()
            print(f"live check: /app/ HTTP status -> {code}")
    finally:
        ssh.close()
    print("WEB UPLOAD OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
