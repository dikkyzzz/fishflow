"""
End-to-end verification for the FishFlow WEB app (v1.5.0) in a real browser.

Spins up:
  1. Mock Google OAuth server (real RS256 + PKCE S256) from scripts/mock_google.mjs
  2. The real cloud server (server/index.mjs) with GOOGLE_WEB_CLIENT_ID configured
  3. The production web build (dist-web, base /app/) served by a tiny static server
     with SPA fallback — mirrors the nginx /app/ deployment layout
  4. A headless Chromium (msedge.exe / chrome.exe) driven via Chrome DevTools Protocol

Covers:
  1. Web welcome/login gate renders (personal offline board hidden on the web)
  2. Google web OAuth: click sign-in -> mock authorize (PKCE S256) -> redirect to
     /app/auth/callback?code -> code exchange -> session in localStorage
  3. Web OAuth client: server /config exposes googleWebClientId; exchange works
  4. Cloud personal board auto-selected after sign-in (v1.6.0) with switcher checks
  5. Create a cloud group -> cloud board loads (auto-land on first group)
  6. Create a task through the real UI -> card renders on the cloud board
  7. Session restore: page reload keeps the user signed in (localStorage session)
  8. Desktop-only UI hidden on web: settings has no window/tray section, group
     switcher has no personal-board item, no window control buttons
  9. Mobile viewport 390x844: board is usable, no horizontal overflow, screenshots
 10. Dark mode toggle works on web (screenshot)
 11. Chat reply-to (preview + quoted bubble + jump highlight) and the @mention
     picker (member list, @Name token, mention highlight) — v1.8.0

Usage:
  python scripts/e2e_web_app.py
"""
from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import e2e_collab as H  # noqa: E402

WORK = ROOT / ".toolchains" / "e2e-web"
SHOTS = WORK / "screenshots"
CLIENT_ID = "e2e-taskflow-test.apps.googleusercontent.com"
GROUP_NAME = "Tim Web Nusantara"

BROWSER_CANDIDATES = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
]


def find_browser() -> Path:
    for cand in BROWSER_CANDIDATES:
        if Path(cand).exists():
            return Path(cand)
    raise RuntimeError("No Chrome/Edge found for the web E2E")


def build_web_app(server_url: str, mock_authorize: str) -> None:
    """Build the web app with test-only env overrides baked in.

    IMPORTANT: builds into a SEPARATE outDir (dist-web-e2e) so the poisoned
    test bundle never overwrites the real dist-web/, which upload_web_vps.py
    uploads to production. (Once the E2E build overwrote dist-web and the
    production app pointed at a dead 127.0.0.1 test server.)
    """
    env = H.clean_env(
        {
            "VITE_TASKFLOW_SERVER_URL": server_url,
            "VITE_GOOGLE_AUTH_ENDPOINT": mock_authorize,
        }
    )
    vite_js = ROOT / "node_modules" / "vite" / "bin" / "vite.js"
    proc = subprocess.run(
        ["node", str(vite_js), "build", "--config", "vite.config.web.ts", "--outDir", "dist-web-e2e", "--emptyOutDir"],
        cwd=str(ROOT),
        env=env,
        capture_output=True,
        text=True,
        timeout=300,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"build:web failed:\n{proc.stdout[-2000:]}\n{proc.stderr[-2000:]}")
    print("   OK: dist-web-e2e built (base /app/, test server baked in)")


class SpaHandler(SimpleHTTPRequestHandler):
    """Static server with SPA fallback for /app/* (mirrors nginx try_files)."""

    def translate_path(self, path: str) -> str:
        # strip query/fragment
        path = path.split("?", 1)[0].split("#", 1)[0]
        if path == "/app" or path == "/app/":
            path = "/app/index.html"
        return super().translate_path(path)

    def send_head(self):  # noqa: N802
        path = self.path.split("?", 1)[0].split("#", 1)[0]
        if path.startswith("/app/") and "." not in Path(path).name:
            self.path = "/app/index.html"
        return super().send_head()

    def log_message(self, *args):  # silence
        return

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


def start_static_server(root_dir: Path, port: int) -> ThreadingHTTPServer:
    handler = partial(SpaHandler, directory=str(root_dir))
    httpd = ThreadingHTTPServer(("127.0.0.1", port), handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd


def launch_browser(port: int, profile_dir: Path) -> tuple[subprocess.Popen, H.CDP]:
    browser = find_browser()
    proc = subprocess.Popen(
        [
            str(browser),
            "--headless=new",
            f"--remote-debugging-port={port}",
            f"--user-data-dir={profile_dir}",
            "--no-first-run",
            "--disable-gpu",
            "--window-size=1280,800",
            "--remote-allow-origins=*",
            "about:blank",
        ],
        cwd=str(ROOT),
        env=H.clean_env({}),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    # Wait for the DevTools endpoint
    deadline = time.time() + 20
    ws_url = None
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=2) as res:
                tabs = json.loads(res.read().decode())
            page = next((t for t in tabs if t.get("type") == "page"), None)
            if page and page.get("webSocketDebuggerUrl"):
                ws_url = page["webSocketDebuggerUrl"]
                break
        except Exception:
            time.sleep(0.3)
    if not ws_url:
        raise RuntimeError("Browser DevTools endpoint did not come up")
    time.sleep(0.5)
    return proc, H.CDP(ws_url, "web")


def body_overflow(cdp: H.CDP) -> bool:
    return bool(
        cdp.eval(
            "(() => { const d = document.documentElement; return d.scrollWidth > d.clientWidth + 1; })()"
        )
    )


def raw_status(url: str) -> int:
    try:
        with urllib.request.urlopen(url, timeout=5) as res:
            return res.status
    except urllib.error.HTTPError as e:
        return e.code
    except Exception:
        return 0


def run():
    if WORK.exists():
        shutil.rmtree(WORK, ignore_errors=True)
    SHOTS.mkdir(parents=True, exist_ok=True)

    mock_port = H.free_port()
    cloud_port = H.free_port()
    web_port = H.free_port()
    browser_port = H.free_port()
    server_url = f"http://127.0.0.1:{cloud_port}"
    mock_base = f"http://127.0.0.1:{mock_port}"
    web_base = f"http://127.0.0.1:{web_port}"
    app_url = f"{web_base}/app/"

    mock_proc = None
    cloud_proc = None
    browser_proc = None
    httpd = None

    try:
        print("1. Building the web app (dist-web-e2e, base /app/) with test env...")
        build_web_app(server_url, f"{mock_base}/authorize/budi")

        # Serve dist-web under /app/ like nginx does
        web_root = WORK / "web-root"
        (web_root / "app").mkdir(parents=True, exist_ok=True)
        shutil.copytree(ROOT / "dist-web-e2e", web_root / "app", dirs_exist_ok=True)
        httpd = start_static_server(web_root, web_port)
        H.wait_until("static /app/ responds", lambda: raw_status(app_url) == 200, timeout=10)
        H.wait_until("static /app/assets js responds", lambda: raw_status(f"{web_base}/app/assets/") in (200, 404), timeout=5)
        print(f"   OK: web app served at {app_url}")

        print("2. Starting mock Google OAuth + cloud server (GOOGLE_WEB_CLIENT_ID set)...")
        mock_log = open(WORK / "mock-google.log", "w", encoding="utf-8")
        mock_proc = subprocess.Popen(
            ["node", str(ROOT / "scripts" / "mock_google.mjs")],
            cwd=str(ROOT),
            env=H.clean_env({"MOCK_GOOGLE_PORT": str(mock_port), "MOCK_GOOGLE_CLIENT_ID": CLIENT_ID}),
            stdout=mock_log,
            stderr=subprocess.STDOUT,
        )
        H.wait_until("mock Google JWKS", lambda: H.http_status(f"{mock_base}/jwks")[0] == 200, timeout=15)
        cloud_log = open(WORK / "cloud-server.log", "w", encoding="utf-8")
        cloud_proc = subprocess.Popen(
            ["node", str(ROOT / "server" / "index.mjs")],
            cwd=str(ROOT / "server"),
            env=H.clean_env(
                {
                    "HOST": "127.0.0.1",
                    "PORT": str(cloud_port),
                    "TASKFLOW_SERVER_DB": str(WORK / "server-data" / "cloud.db"),
                    "GOOGLE_CLIENT_ID": CLIENT_ID,
                    "GOOGLE_WEB_CLIENT_ID": CLIENT_ID,
                    "GOOGLE_AUTH_URL": f"{mock_base}/token",
                    "GOOGLE_JWKS_URL": f"{mock_base}/jwks",
                }
            ),
            stdout=cloud_log,
            stderr=subprocess.STDOUT,
        )
        H.wait_until("cloud /health", lambda: H.http_status(f"{server_url}/health")[0] == 200, timeout=15)

        # /config must expose the web client id
        cfg = json.loads(urllib.request.urlopen(f"{server_url}/config", timeout=5).read().decode())
        assert cfg.get("googleWebClientId") == CLIENT_ID, f"/config web client id: {cfg}"
        print(f"   OK: mock + cloud on {mock_base} / {server_url}; /config exposes googleWebClientId")

        print("3. Launching headless Chromium and opening /app/ ...")
        browser_proc, cdp = launch_browser(browser_port, WORK / "browser-profile")
        cdp.call("Page.enable")
        cdp.call("Runtime.enable")
        cdp.call("Page.navigate", {"url": app_url})
        time.sleep(1.0)
        H.wait_until("web welcome screen", lambda: cdp.eval("document.querySelector('[data-testid=\"web-sign-in-google\"]') !== null"))
        assert cdp.eval("document.querySelector('[data-testid=\"web-sign-in-google\"]') !== null"), "Welcome gate missing"
        assert "FishFlow" in (cdp.eval("document.title") or ""), "Page title must be FishFlow"
        cdp.screenshot("01-web-welcome.png")
        print("   OK: Welcome gate rendered (no board before login)")

        print("4. Desktop-only UI hidden on web (pre-login): no window controls ...")
        assert cdp.eval("document.querySelector('button[aria-label=\"Minimize window\"]') === null"), "Window controls must be hidden on web"

        print("5. Signing in through the browser OAuth redirect (mock Google, PKCE S256)...")
        cdp.click_selector('[data-testid="web-sign-in-google"]')
        # Page navigates to mock authorize then back to /app/auth/callback?code=...
        H.wait_until(
            "redirected back from Google mock",
            lambda: (cdp.eval("(() => { try { return JSON.parse(localStorage.getItem('fishflow.web.cloud_auth_session_v1') || 'null'); } catch { return null; } })()") or {}).get("token"),
            timeout=25,
        )
        url_now = cdp.eval("location.href") or ""
        assert "code=" not in url_now, f"Callback query must be cleaned, got {url_now}"
        session = cdp.eval("(() => { try { return JSON.parse(localStorage.getItem('fishflow.web.cloud_auth_session_v1') || 'null'); } catch { return null; } })()")
        assert session and session.get("token"), "Web session must be stored in localStorage"
        assert (session.get("user") or {}).get("name") == "Budi Santoso", f"Wrong user: {session.get('user')}"
        cdp.screenshot("02-web-no-group.png")
        print("   OK: OAuth web flow complete — Budi Santoso signed in, session persisted")

        print("6. Cloud personal board auto-selected right after sign-in (v1.6.0)...")
        H.wait_until(
            "personal cloud board landed",
            lambda: "Papan Pribadi" in (cdp.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
            timeout=20,
        )
        H.wait_until(
            "board columns render",
            lambda: cdp.eval("document.querySelectorAll('section[data-column-id]').length") == 3,
            timeout=20,
        )
        cdp.screenshot("02b-web-personal-board.png")
        print("   OK: Landed on the cloud personal board (Papan Pribadi)")

        print("7. Group switcher: cloud personal present, local (offline) board hidden on web...")
        cdp.click_selector('[data-testid="group-switcher-trigger"]')
        time.sleep(0.4)
        assert cdp.eval("document.querySelector('[data-testid=\"group-item-personal\"]') === null"), "Local personal board item must be hidden on web"
        assert cdp.eval("document.querySelector('[data-testid=\"group-item-personal-cloud\"]') !== null"), "Cloud personal board item must be listed"
        cdp.call("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
        cdp.call("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Escape", "windowsVirtualKeyCode": 27})
        time.sleep(0.3)
        print("   OK: Cloud personal board listed; local board entry hidden in switcher")

        print("8. Creating a cloud group from the web...")
        cdp.click_selector('[data-testid="group-switcher-trigger"]')
        H.wait_until("create group menu item", lambda: cdp.eval("document.querySelector('[data-testid=\"menu-create-group\"]') !== null"))
        cdp.click_selector('[data-testid="menu-create-group"]')
        H.wait_until("create group dialog", lambda: cdp.eval("document.querySelector('[data-testid=\"group-name-input\"]') !== null"))
        cdp.fill_input('[data-testid="group-name-input"]', GROUP_NAME)
        cdp.click_selector('[data-testid="create-group-submit"]')
        H.wait_until(
            "switched to the new cloud group",
            lambda: GROUP_NAME in (cdp.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
            timeout=20,
        )
        cdp.screenshot("03-web-board.png")
        print(f"   OK: '{GROUP_NAME}' created and board opened")

        print("9. Creating a task through the web UI...")
        cdp.click_selector('button[aria-label="Task Baru"]')
        H.wait_until("new task dialog", lambda: cdp.eval("document.getElementById('task-title') !== null"))
        cdp.fill_input("#task-title", "Tugas pertama dari Web")
        cdp.click_text_button("Buat Task")
        H.wait_until(
            "task card appears",
            lambda: cdp.eval("(() => { const c = [...document.querySelectorAll('div[aria-label]')].find(el => el.getAttribute('aria-label').startsWith('Task: ') && el.textContent.includes('Tugas pertama dari Web')); return Boolean(c); })()"),
            timeout=15,
        )
        print("   OK: Task created and rendered on the cloud board")

        print("10. Settings dialog hides desktop-only sections on web...")
        cdp.click_selector('[data-testid="open-settings-button"]')
        H.wait_until("settings dialog open", lambda: cdp.eval("document.querySelector('[data-testid=\"open-settings-button\"]') !== null && document.body.innerText.includes('Pengaturan')"))
        time.sleep(0.4)
        settings_text = cdp.eval("document.body.innerText") or ""
        assert "Always on Top" not in settings_text, "Always-on-Top must be hidden on web"
        assert "system tray" not in settings_text.lower() and "tray" not in settings_text.lower(), "Tray setting must be hidden on web"
        assert "Shortcut Global" not in settings_text and "Global Shortcut" not in settings_text, "Global shortcut must be hidden on web"
        assert "Bahasa" in settings_text or "Language" in settings_text, "Language setting must remain"
        cdp.call("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
        cdp.call("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
        time.sleep(0.3)
        print("   OK: Window/tray/shortcut settings hidden; language + theme remain")

        print("11. Chat reply + @mention picker on web...")
        # The success toasts from checks 8-9 stack at the bottom-right, exactly
        # over the chat input row — wait for them to disappear, then force-clear.
        H.wait_until("stale toasts cleared", lambda: cdp.eval("document.querySelectorAll('[data-sonner-toast]').length") == 0, timeout=20)
        cdp.eval("[...document.querySelectorAll('[data-sonner-toast]')].forEach(t => t.remove())")
        cdp.click_selector('[data-testid="toggle-collab-panel"]')
        H.wait_until("collab panel open", lambda: (cdp.eval("document.querySelector('[data-testid=\"collab-panel\"]')?.getAttribute('aria-hidden')") != "true"))
        cdp.click_selector('[data-testid="panel-tab-chat"]')
        H.wait_until("chat input visible", lambda: cdp.eval("document.querySelector('[data-testid=\"chat-input\"]') !== null"))
        # plain message first (the future reply target)
        cdp.fill_input('[data-testid="chat-input"]', "Rapat papan jam 10 ya")
        cdp.click_selector('[data-testid="chat-send-button"]')
        H.wait_until(
            "first message rendered",
            lambda: cdp.eval("(() => { const el = [...document.querySelectorAll('[data-testid=\"chat-messages-list\"] [data-message-id]')]; return el.length > 0 && el[el.length-1].textContent.includes('Rapat papan jam 10 ya'); })()"),
        )
        # typing "@" opens the member picker listing the group member
        cdp.fill_input('[data-testid="chat-input"]', "@")
        H.wait_until("mention popover", lambda: cdp.eval("document.querySelector('[data-testid=\"chat-mention-popover\"]') !== null"))
        assert cdp.eval("(document.querySelector('[data-testid=\"chat-mention-option\"]')?.textContent || '').includes('Budi Santoso')"), "Mention picker must list the member"
        cdp.click_selector('[data-testid="chat-mention-option"]')
        H.wait_until("mention token inserted", lambda: (cdp.eval("document.querySelector('[data-testid=\"chat-input\"]')?.value") or "").startswith("@Budi Santoso"))
        cdp.fill_input('[data-testid="chat-input"]', "@Budi Santoso tolong cek papan ya")
        cdp.click_selector('[data-testid="chat-send-button"]')
        H.wait_until(
            "mention highlighted in bubble",
            lambda: cdp.eval("(() => { const m = [...document.querySelectorAll('[data-testid=\"chat-mention\"]')]; return m.length > 0 && m[m.length-1].textContent === '@Budi Santoso'; })()"),
        )
        # reply to the first message via the hover reply button
        cdp.eval("document.querySelector('[data-testid=\"chat-reply-button\"]').click()")
        H.wait_until("reply preview above input", lambda: cdp.eval("document.querySelector('[data-testid=\"chat-reply-preview\"]') !== null"))
        assert "Rapat papan jam 10 ya" in (cdp.eval("document.querySelector('[data-testid=\"chat-reply-preview\"]')?.innerText") or ""), "Reply preview must quote the target"
        cdp.fill_input('[data-testid="chat-input"]', "Siap, saya cek sekarang")
        cdp.click_selector('[data-testid="chat-send-button"]')
        H.wait_until(
            "quoted block in reply bubble",
            lambda: cdp.eval("(() => { const q = [...document.querySelectorAll('[data-testid=\"chat-quoted\"]')]; return q.length > 0 && q[q.length-1].textContent.includes('Rapat papan jam 10 ya'); })()"),
        )
        # clicking the quoted block jumps to and highlights the original message
        cdp.eval("[...document.querySelectorAll('[data-testid=\"chat-quoted\"]')].pop().click()")
        H.wait_until("original message highlighted", lambda: cdp.eval("document.querySelector('[data-testid=\"chat-messages-list\"] .ring-2') !== null"))
        cdp.screenshot("03b-web-chat-reply-mention.png")
        print("   OK: reply preview + quoted bubble + jump highlight; @mention picker + highlight work")

        print("12. Session restore: reload keeps the user signed in...")
        cdp.call("Page.navigate", {"url": app_url})
        time.sleep(1.0)
        H.wait_until("board after reload", lambda: GROUP_NAME in (cdp.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""), timeout=20)
        assert cdp.eval("document.querySelector('[data-testid=\"web-sign-in-google\"]') === null"), "Must not show welcome after session restore"
        print("   OK: Session restored from localStorage; landed back on the group board")

        print("13. Mobile viewport 390x844: no horizontal overflow, board usable...")
        cdp.call(
            "Emulation.setDeviceMetricsOverride",
            {"width": 390, "height": 844, "deviceScaleFactor": 2, "mobile": True},
        )
        time.sleep(0.8)
        assert not body_overflow(cdp), "Horizontal overflow at 390px"
        assert cdp.eval("document.querySelector('.kanban-scroll') !== null"), "Board scroll container missing"
        board_rect = cdp.eval("(() => { const r = document.querySelector('.kanban-scroll').getBoundingClientRect(); return r.width; })()")
        assert board_rect and board_rect <= 391, f"Board must fit the 390px viewport, got {board_rect}"
        cdp.screenshot("04-mobile-390-board.png")
        print("   OK: Mobile layout clean at 390x844")

        print("14. Mobile: new task still reachable...")
        cdp.click_selector('button[aria-label="Task Baru"]')
        H.wait_until("mobile new task dialog", lambda: cdp.eval("document.getElementById('task-title') !== null"))
        cdp.fill_input("#task-title", "Task Mobile 390px")
        cdp.click_text_button("Buat Task")
        H.wait_until(
            "mobile task card",
            lambda: cdp.eval("(() => { const c = [...document.querySelectorAll('div[aria-label]')].find(el => el.getAttribute('aria-label').startsWith('Task: ') && el.textContent.includes('Task Mobile 390px')); return Boolean(c); })()"),
            timeout=15,
        )
        cdp.screenshot("05-mobile-task-created.png")
        print("   OK: Task creation works on mobile viewport")

        print("15. Dark mode toggle works on web...")
        cdp.call("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
        cdp.call("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
        time.sleep(0.3)
        cdp.eval("document.querySelector('button[aria-label=\"Toggle theme\"]').click()")
        time.sleep(0.6)
        is_dark = cdp.eval("document.documentElement.classList.contains('dark')")
        assert is_dark, "Dark mode must apply on web"
        cdp.screenshot("06-mobile-dark.png")
        print("   OK: Dark mode applied")

        print("16. Logout clears the web session...")
        cdp.click_selector('[data-testid="open-settings-button"]')
        H.wait_until("settings open for logout", lambda: (cdp.eval("document.body.innerText") or "").find("Kelola Akun") >= 0)
        time.sleep(0.4)
        cdp.click_text_button("Kelola Akun", "Manage Account")
        H.wait_until("account dialog open", lambda: cdp.eval("document.querySelector('[data-testid=\"sign-out-button\"]') !== null"))
        time.sleep(0.4)
        cdp.click_selector('[data-testid="sign-out-button"]')
        H.wait_until("welcome after logout", lambda: cdp.eval("document.querySelector('[data-testid=\"web-sign-in-google\"]') !== null"), timeout=15)
        session = cdp.eval("(() => { try { return JSON.parse(localStorage.getItem('fishflow.web.cloud_auth_session_v1') || 'null'); } catch { return null; } })()")
        assert not session or not session.get("token"), "Session must be cleared on logout"
        cdp.screenshot("07-web-logged-out.png")
        print("   OK: Logout returns to the web welcome gate")

        print("\nALL WEB E2E CHECKS PASSED (16 groups)")
        return 0
    finally:
        if browser_proc:
            try:
                browser_proc.kill()
            except Exception:
                pass
        if httpd:
            httpd.shutdown()
        for proc in (cloud_proc, mock_proc):
            if proc:
                try:
                    proc.kill()
                except Exception:
                    pass


if __name__ == "__main__":
    sys.exit(run())
