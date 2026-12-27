"""Deploy the FishFlow cloud server to the production VPS via SSH (paramiko).

Order matters (see AGENTS.md):
  1. Run the daily SQLite backup FIRST (/etc/cron.daily/fishflow-backup).
  2. Upload ONLY server code files — NEVER overwrite .env on the VPS.
  3. docker compose up -d --build (with sudo fallback).
  4. Verify GET /health reports the expected version.

Credentials are read from environment variables — never hardcode them:
  FISHFLOW_VPS_HOST, FISHFLOW_VPS_USER, FISHFLOW_VPS_PASSWORD

Usage:
  python scripts/deploy_server_vps.py --expected-version 1.4.0
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.request

import paramiko  # type: ignore

SERVER_DIR = "/home/exmine/fishflow-server"
FILES_TO_UPLOAD = [
    "index.mjs",
    "store.mjs",
    "permissions.mjs",
    "Dockerfile",
    "package.json",
    "package-lock.json",
]
BYPASS_PROXY = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def run(ssh: paramiko.SSHClient, desc: str, cmd: str, timeout: int = 120) -> str:
    print(f"   $ {cmd}")
    _, stdout, stderr = ssh.exec_command(cmd, timeout=timeout)
    out = stdout.read().decode("utf-8", "replace").strip()
    err = stderr.read().decode("utf-8", "replace").strip()
    code = stdout.channel.recv_exit_status()
    if out:
        tail = out[-600:]
        print(f"   [{code}] {tail}")
    if code != 0:
        raise RuntimeError(f"{desc} failed (exit {code}): {err[-600:] if err else out[-600:]}")
    return out


def sudo(ssh: paramiko.SSHClient, desc: str, cmd: str, password: str, timeout: int = 600) -> str:
    """Run a command, retrying with `sudo -S` when the plain call fails."""
    try:
        return run(ssh, desc, cmd, timeout=timeout)
    except RuntimeError as exc:
        print(f"   .. plain call failed ({str(exc)[-160:]}); retrying with sudo -S")
        return run(
            ssh,
            desc,
            f"echo {json.dumps(password)} | sudo -S -p '' sh -c {json.dumps(cmd)}",
            timeout=timeout,
        )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--expected-version", default="1.4.0")
    parser.add_argument("--health-url", default="https://api.realfish.biz.id/health")
    args = parser.parse_args()

    host = os.environ["FISHFLOW_VPS_HOST"]
    user = os.environ["FISHFLOW_VPS_USER"]
    password = os.environ["FISHFLOW_VPS_PASSWORD"]
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    server_src = os.path.join(here, "server")

    print(f"1. Connecting to {user}@{host} ...")
    ssh = paramiko.SSHClient()
    ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    ssh.connect(host, username=user, password=password, timeout=30, look_for_keys=False, allow_agent=False)
    try:
        print("2. Backup FIRST: /etc/cron.daily/fishflow-backup ...")
        sudo(ssh, "backup", "/etc/cron.daily/fishflow-backup", password, timeout=300)
        run(ssh, "list backups", f"ls -1t {SERVER_DIR}-backups 2>/dev/null || ls -1t /home/exmine/fishflow-backups | head -3")

        print("3. Uploading server files (never .env) ...")
        sftp = ssh.open_sftp()
        for name in FILES_TO_UPLOAD:
            local = os.path.join(server_src, name)
            remote = f"{SERVER_DIR}/{name}"
            sftp.put(local, remote)
            print(f"   uploaded {name} -> {remote}")
        sftp.close()

        print("4. docker compose up -d --build ...")
        sudo(
            ssh,
            "compose rebuild",
            f"cd {SERVER_DIR} && docker compose up -d --build",
            password,
            timeout=900,
        )
        time.sleep(4)
        run(ssh, "container status", "docker ps --format '{{.Names}} {{.Status}}' | grep fishflow-cloud || docker ps | grep 8787")

        print("5. Verifying /health version ...")
        deadline = time.time() + 90
        health: dict = {}
        while time.time() < deadline:
            try:
                # Cloudflare bot rules reject the default Python-urllib UA with 403.
                req = urllib.request.Request(
                    args.health_url,
                    headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) FishFlow/deploy", "Accept": "application/json"},
                )
                with BYPASS_PROXY.open(req, timeout=10) as resp:
                    health = json.loads(resp.read().decode("utf-8"))
                if str(health.get("version", "")) == args.expected_version:
                    break
            except Exception:
                pass
            time.sleep(4)
        version = health.get("version")
        if version != args.expected_version:
            raise RuntimeError(f"/health version is {version!r}, expected {args.expected_version!r}")
        print(f"   OK: /health version = {version}")
        print("\nDEPLOY OK")
        return 0
    finally:
        ssh.close()


if __name__ == "__main__":
    sys.exit(main())
