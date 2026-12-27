"""
End-to-end collaboration verification for FishFlow.

Launches TWO real release `fishflow.exe` instances simultaneously on Windows, each with
its own SQLite data dir (TASKFLOW_DATA_DIR), WebView2 profile, and remote debugging port.

Spins up:
  1. A test-only mock Google OAuth server (scripts/mock_google.mjs) performing REAL RSA RS256
     JWT signing and REAL PKCE S256 verification (different Google identity per instance:
     Budi Santoso on instance A, Sinta Dewi on instance B).
  2. The real TaskFlow Cloud server (server/index.mjs) configured to exchange codes with the
     mock Google token endpoint and verify tokens against its JWKS endpoint.

Verifies through real UI interactions (via Chrome DevTools Protocol):
  - Google sign-in via Authorization Code + PKCE loopback flow in both instances
  - Creating a cloud group (A) and joining by invite code (B)
  - Presence / online member indicators
  - Live board sync: create, edit, real-mouse drag & drop across columns, non-leakage into local SQLite
  - Group chat A<->B and unread badge when panel is closed
  - Activity log attribution to each user's verified Google name, including anti-spoof check
    (server ignores client-supplied summary/userName)
  - Membership access control: kick and leave immediately revoke board access and return client to Personal
"""
from __future__ import annotations

import base64
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import websocket  # type: ignore

ROOT = Path(__file__).resolve().parent.parent
EXE = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "src-tauri" / "target" / "release" / "fishflow.exe"
WORK = ROOT / ".toolchains" / "e2e-collab"
SHOTS = WORK / "screenshots"
CLIENT_ID = "e2e-taskflow-test.apps.googleusercontent.com"


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def clean_env(extra: dict[str, str]) -> dict[str, str]:
    env = os.environ.copy()
    # Ensure localhost fetches from Node/Python never traverse an HTTP proxy
    for k in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"):
        env.pop(k, None)
    env["NO_PROXY"] = "*"
    env.update(extra)
    return env


class CDP:
    def __init__(self, ws_url: str, name: str):
        self.name = name
        self.ws = websocket.create_connection(ws_url, timeout=20, suppress_origin=True)
        self._id = 0

    def call(self, method: str, params: dict | None = None) -> dict:
        self._id += 1
        msg_id = self._id
        self.ws.send(json.dumps({"id": msg_id, "method": method, "params": params or {}}))
        while True:
            raw = json.loads(self.ws.recv())
            if raw.get("id") == msg_id:
                if "error" in raw:
                    raise RuntimeError(f"[{self.name}] CDP error {method}: {raw['error']}")
                return raw.get("result", {})

    def eval(self, expr: str, await_promise: bool = False):
        res = self.call(
            "Runtime.evaluate",
            {"expression": expr, "returnByValue": True, "awaitPromise": await_promise},
        )
        if "exceptionDetails" in res:
            raise RuntimeError(f"[{self.name}] JS exception: {res['exceptionDetails']}")
        return res.get("result", {}).get("value")

    def screenshot(self, filename: str):
        data = self.call("Page.captureScreenshot", {"format": "png"})["data"]
        path = SHOTS / f"{self.name}-{filename}"
        path.write_bytes(base64.b64decode(data))
        return path

    def click_point(self, x: float, y: float):
        self.call("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})
        self.call("Input.dispatchMouseEvent", {"type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1})
        time.sleep(0.04)
        self.call("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1})
        time.sleep(0.2)

    def click_selector(self, selector: str, timeout: float = 8.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            rect = self.eval(
                f"""(() => {{
                    const el = document.querySelector({json.dumps(selector)});
                    if (!el) return null;
                    el.scrollIntoView({{ block: 'center', inline: 'center' }});
                    const r = el.getBoundingClientRect();
                    if (r.width <= 0 || r.height <= 0) return null;
                    return {{ x: r.left + r.width / 2, y: r.top + r.height / 2 }};
                }})()"""
            )
            if rect:
                self.click_point(rect["x"], rect["y"])
                return
            time.sleep(0.2)
        raise AssertionError(f"[{self.name}] Selector not clickable: {selector}")

    def click_text_button(self, *texts: str, exact: bool = True, scope: str = "body", timeout: float = 8.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            rect = self.eval(
                f"""(() => {{
                    const root = document.querySelector({json.dumps(scope)}) || document;
                    const needles = {json.dumps(list(texts))};
                    const exact = {str(exact).lower()};
                    const btns = [...root.querySelectorAll('button')].filter(b => {{
                        const r = b.getBoundingClientRect();
                        return r.width > 0 && r.height > 0;
                    }});
                    for (const n of needles) {{
                        const el = btns.find(b => exact ? b.textContent.trim() === n : b.textContent.trim().includes(n));
                        if (el) {{
                            el.scrollIntoView({{ block: 'center', inline: 'center' }});
                            const r = el.getBoundingClientRect();
                            return {{ x: r.left + r.width / 2, y: r.top + r.height / 2 }};
                        }}
                    }}
                    return null;
                }})()"""
            )
            if rect:
                self.click_point(rect["x"], rect["y"])
                return
            time.sleep(0.2)
        raise AssertionError(f"[{self.name}] Button {texts} not found in {scope}")

    def fill_input(self, selector: str, value: str):
        ok = self.eval(
            f"""(() => {{
                const el = document.querySelector({json.dumps(selector)});
                if (!el) return false;
                el.focus();
                const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
                const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
                setter.call(el, {json.dumps(value)});
                el.dispatchEvent(new Event('input', {{ bubbles: true }}));
                el.dispatchEvent(new Event('change', {{ bubbles: true }}));
                return el.value === {json.dumps(value)};
            }})()"""
        )
        if not ok:
            raise AssertionError(f"[{self.name}] Failed to fill input {selector} with {value!r}")
        time.sleep(0.12)

    def choose_radix_option(self, trigger_selector: str, option_text: str, timeout: float = 8.0):
        self.click_selector(trigger_selector)
        deadline = time.time() + timeout
        while time.time() < deadline:
            pt = self.eval(
                f"""(() => {{
                    const opts = [...document.querySelectorAll('[role="option"]')];
                    const el = opts.find(o => o.textContent.includes({json.dumps(option_text)}));
                    if (!el) return null;
                    const r = el.getBoundingClientRect();
                    if (r.width <= 0 || r.height <= 0) return null;
                    return {{ x: r.left + r.width / 2, y: r.top + r.height / 2 }};
                }})()"""
            )
            if pt:
                self.click_point(pt["x"], pt["y"])
                time.sleep(0.3)
                return
            time.sleep(0.2)
        raise AssertionError(f"[{self.name}] Option {option_text!r} not found for {trigger_selector}")

    def drag_point_to_point(self, sx: float, sy: float, tx: float, ty: float, steps: int = 26):
        self.call("Input.dispatchMouseEvent", {"type": "mousePressed", "x": sx, "y": sy, "button": "left", "clickCount": 1})
        time.sleep(0.07)
        for i in range(1, steps + 1):
            t = i / steps
            self.call(
                "Input.dispatchMouseEvent",
                {"type": "mouseMoved", "x": sx + (tx - sx) * t, "y": sy + (ty - sy) * t, "button": "left", "buttons": 1},
            )
            time.sleep(0.025)
        time.sleep(0.3)
        self.call("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": tx, "y": ty, "button": "left", "clickCount": 1})
        time.sleep(0.8)

    def close(self):
        try:
            self.ws.close()
        except Exception:
            pass


def launch_app(data_dir: Path, port: int, auth_endpoint: str, label: str) -> tuple[subprocess.Popen, CDP]:
    url_file = data_dir / "oauth_url.txt"
    data_dir.mkdir(parents=True, exist_ok=True)
    if url_file.exists():
        url_file.unlink()
    env = clean_env(
        {
            "TASKFLOW_DATA_DIR": str(data_dir),
            "WEBVIEW2_USER_DATA_FOLDER": str(data_dir / "webview2"),
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS": f"--remote-debugging-port={port} --remote-allow-origins=*",
            "TASKFLOW_GOOGLE_AUTH_ENDPOINT": auth_endpoint,
            "TASKFLOW_OAUTH_OPEN_BROWSER": "0",
            "TASKFLOW_OAUTH_URL_FILE": str(data_dir / "oauth_url.txt"),
        }
    )
    data_dir.mkdir(parents=True, exist_ok=True)
    proc = subprocess.Popen([str(EXE)], cwd=str(ROOT), env=env)
    deadline = time.time() + 45
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"{label} exited early ({proc.returncode})")
        try:
            targets = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{port}/json", timeout=1).read())
            for t in targets:
                if t.get("type") == "page" and "devtools" not in t.get("url", ""):
                    cdp = CDP(t["webSocketDebuggerUrl"], label)
                    try:
                        cdp.call("Runtime.enable")
                        cdp.call("Page.enable")
                        ready = cdp.eval("document.querySelectorAll('section[data-column-id]').length === 3")
                        if ready:
                            cdp.data_dir = data_dir
                            return proc, cdp
                    except Exception:
                        cdp.close()
        except Exception:
            pass
        time.sleep(0.4)
    proc.kill()
    raise RuntimeError(f"Timed out launching {label}")


def wait_until(desc: str, fn, timeout: float = 15.0, interval: float = 0.25):
    deadline = time.time() + timeout
    last_err = None
    while time.time() < deadline:
        try:
            val = fn()
            if val:
                return val
        except Exception as e:  # noqa: BLE001
            last_err = e
        time.sleep(interval)
    raise AssertionError(f"Timed out waiting for: {desc}" + (f" (last error: {last_err})" if last_err else ""))


def local_db_path(data_dir: Path) -> Path:
    direct = data_dir / "taskflow.db"
    if direct.exists():
        return direct
    return next(data_dir.rglob("taskflow.db"))


def local_tasks(data_dir: Path) -> list[str]:
    p = local_db_path(data_dir)
    conn = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
    try:
        return [r[0] for r in conn.execute("SELECT title FROM tasks").fetchall()]
    finally:
        conn.close()


def stored_session(data_dir: Path) -> dict:
    p = local_db_path(data_dir)
    conn = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
    try:
        row = conn.execute("SELECT value FROM app_settings WHERE key = 'cloud_auth_session_v1'").fetchone()
        return json.loads(row[0]) if row else {}
    finally:
        conn.close()


def http_status(url: str, token: str | None = None, method: str = "GET", body: dict | None = None) -> tuple[int, dict]:
    data_bytes = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data_bytes, method=method)
    if body is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as e:
        body = e.read()
        try:
            return e.code, json.loads(body)
        except Exception:
            return e.code, {"raw": body.decode("utf-8", "ignore")}


def sign_in_google(cdp: CDP, server_url: str, expected_name: str):
    cdp.click_selector('[data-testid="login-google-button"]')
    wait_until(
        f"{cdp.name}: login dialog visible",
        lambda: cdp.eval("document.querySelector('[data-testid=\"cloud-server-url-input\"]') !== null"),
    )
    cdp.fill_input('[data-testid="cloud-server-url-input"]', server_url)
    cdp.click_text_button("Simpan", "Save", exact=True, scope='[data-testid="google-login-dialog"]')
    wait_until(
        f"{cdp.name}: server reachable after setting server URL",
        lambda: cdp.eval("document.querySelector('[data-testid=\"server-status-indicator\"]')?.getAttribute('data-reachable') === 'true'"),
    )
    cdp.fill_input('[data-testid="google-client-id-input"]', CLIENT_ID)
    time.sleep(0.2)

    # Clear any stale OAuth URL file BEFORE clicking sign-in so we only read the fresh PKCE URL.
    url_file = cdp.data_dir / "oauth_url.txt"
    if url_file.exists():
        url_file.unlink()

    cdp.click_selector('[data-testid="sign-in-google-submit"]')

    def wait_oauth_url():
        if url_file.exists():
            txt = url_file.read_text(encoding="utf-8").strip()
            if txt.startswith("http"):
                return txt
        return None

    auth_url = wait_until(f"{cdp.name}: Rust PKCE flow wrote authorization URL", wait_oauth_url, timeout=20)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    resp = opener.open(auth_url, timeout=10)
    resp.read()
    print(f"   [browser-sim {cdp.name}] Opened OAuth URL, final status HTTP {resp.status} ({resp.geturl().split('?')[0]})")

    def check_user():
        u = cdp.eval(
            "document.querySelector('[data-testid=\"account-avatar-button\"]')?.getAttribute('aria-label')"
        )
        return u == expected_name

    wait_until(f"{cdp.name}: signed in as {expected_name}", check_user, timeout=30)
    last_name = cdp.eval("localStorage.getItem('taskflow.lastUserName')")
    assert last_name == expected_name, f"Expected lastUserName {expected_name}, got {last_name}"

    # Interactive onboarding tour must auto-start on first login after sign-in
    wait_until(
        f"{cdp.name}: interactive tour auto-starts after login",
        lambda: cdp.eval("document.querySelector('[data-testid=\"onboarding-tour\"]') !== null"),
        timeout=10,
    )
    first_step_text = cdp.eval("document.querySelector('[data-testid=\"onboarding-tour\"]')?.innerText")
    assert "LANGKAH 1 DARI 8" in (first_step_text or "").upper(), f"Unexpected tour step: {first_step_text}"
    cdp.click_selector('[data-testid="tour-next"]')
    wait_until(
        f"{cdp.name}: tour advances to step 2",
        lambda: "LANGKAH 2 DARI 8" in (cdp.eval("document.querySelector('[data-testid=\"onboarding-tour\"]')?.innerText") or "").upper(),
    )
    cdp.click_selector('[data-testid="tour-skip"]')
    wait_until(
        f"{cdp.name}: tour closed after Skip",
        lambda: cdp.eval("document.querySelector('[data-testid=\"onboarding-tour\"]') === null"),
    )
    completed_flags = cdp.eval(
        "Object.keys(localStorage).filter(k => k.startsWith('taskflow.tour.completed.v1.') && localStorage.getItem(k) === '1')"
    )
    assert completed_flags and len(completed_flags) == 1, f"Tour completion not persisted: {completed_flags}"

    # Replay from titlebar help button works
    cdp.click_selector('[data-testid="replay-tour-button"]')
    wait_until(
        f"{cdp.name}: tour replays from help button",
        lambda: cdp.eval("document.querySelector('[data-testid=\"onboarding-tour\"]') !== null"),
    )
    cdp.click_selector('[data-testid="tour-skip"]')
    wait_until(
        f"{cdp.name}: replayed tour closed",
        lambda: cdp.eval("document.querySelector('[data-testid=\"onboarding-tour\"]') === null"),
    )
    print(f"   OK [{cdp.name}]: Signed in as {expected_name}; auto-tour started, advanced, closed & persisted; replay works")


def create_task_ui(cdp: CDP, title: str):
    cdp.click_selector('button[aria-label="Task Baru"]')
    wait_until(f"{cdp.name}: new task dialog", lambda: cdp.eval("document.getElementById('task-title') !== null"))
    cdp.fill_input("#task-title", title)
    cdp.click_text_button("Buat Task")
    wait_until(f"{cdp.name}: new task dialog closed", lambda: cdp.eval("document.getElementById('task-title') === null"))


def card_status_in_dom(cdp: CDP, title: str) -> str | None:
    return cdp.eval(
        f"""(() => {{
            const card = document.querySelector('div[aria-label={json.dumps("Task: " + title)}]');
            if (!card) return null;
            const sec = card.closest('section[data-column-id]');
            return sec ? sec.getAttribute('data-column-id') : null;
        }})()"""
    )


def open_manage_dialog(cdp: CDP):
    # Ensure closed first if already open
    if cdp.eval("document.querySelector('[data-testid=\"group-manage-dialog\"]') !== null"):
        cdp.click_text_button("Tutup", "Close", scope='[data-testid="group-manage-dialog"]')
        time.sleep(0.3)
    cdp.click_selector('[data-testid="group-switcher-trigger"]')
    time.sleep(0.25)
    cdp.click_selector('[data-testid="menu-manage-group"]')
    wait_until(f"{cdp.name}: manage dialog open", lambda: cdp.eval("document.querySelector('[data-testid=\"group-manage-dialog\"]') !== null"))


def close_manage_dialog(cdp: CDP):
    if cdp.eval("document.querySelector('[data-testid=\"group-manage-dialog\"]') !== null"):
        cdp.click_text_button("Tutup", "Close", scope='[data-testid="group-manage-dialog"]')
        time.sleep(0.25)


def choose_assignee(cdp: CDP, name: str):
    """v1.4.0 multi-PIC picker: Popover trigger + checkbox options (multi-select)."""
    cdp.click_selector('[data-testid="task-assignee-select"]')
    wait_until(
        f"{cdp.name}: assignee options visible",
        lambda: cdp.eval("document.querySelectorAll('[data-testid=\"assignee-option\"]').length >= 1"),
    )

    def find_option():
        return cdp.eval(
            f"""(() => {{
                const opt = [...document.querySelectorAll('[data-testid="assignee-option"]')]
                    .find(o => o.textContent.includes({json.dumps(name)}));
                if (!opt) return null;
                const r = opt.getBoundingClientRect();
                if (r.width <= 0 || r.height <= 0) return null;
                return {{ x: r.left + r.width / 2, y: r.top + r.height / 2 }};
            }})()"""
        )

    rect = wait_until(f"{cdp.name}: assignee option {name!r}", find_option)
    cdp.click_point(rect["x"], rect["y"])
    wait_until(
        f"{cdp.name}: option {name!r} selected",
        lambda: cdp.eval(
            f"""(() => {{
                const opt = [...document.querySelectorAll('[data-testid="assignee-option"]')]
                    .find(o => o.textContent.includes({json.dumps(name)}));
                return opt?.getAttribute('aria-selected') === 'true';
            }})()"""
        ),
    )
    # Escape closes only the popover, not the task dialog
    cdp.eval("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 'esc'")
    time.sleep(0.25)


def get_logs(cdp: CDP) -> list[dict]:
    return cdp.eval(
        """(() => {
            return [...document.querySelectorAll('[data-testid="activity-log-list"] [data-log-user]')]
                .map(el => ({ user: el.getAttribute('data-log-user'), text: el.innerText }));
        })()"""
    )


def run():
    # Never taskkill by image name — a separate user FishFlow instance may be running.
    time.sleep(0.6)
    if WORK.exists():
        shutil.rmtree(WORK, ignore_errors=True)
    SHOTS.mkdir(parents=True, exist_ok=True)

    mock_port = free_port()
    cloud_port = free_port()
    port_a = free_port()
    port_b = free_port()
    server_url = f"http://127.0.0.1:{cloud_port}"
    mock_base = f"http://127.0.0.1:{mock_port}"

    mock_proc = None
    cloud_proc = None
    proc_a = proc_b = None
    cdp_a = cdp_b = None

    try:
        print("1. Starting mock Google OAuth server (real RS256 + PKCE S256) and TaskFlow Cloud server...")
        mock_log = open(WORK / "mock-google.log", "w", encoding="utf-8")
        mock_proc = subprocess.Popen(
            ["node", str(ROOT / "scripts" / "mock_google.mjs")],
            cwd=str(ROOT),
            env=clean_env({"MOCK_GOOGLE_PORT": str(mock_port), "MOCK_GOOGLE_CLIENT_ID": CLIENT_ID}),
            stdout=mock_log,
            stderr=subprocess.STDOUT,
        )
        wait_until(
            "mock Google JWKS endpoint",
            lambda: http_status(f"{mock_base}/jwks")[0] == 200,
            timeout=15,
        )

        cloud_log = open(WORK / "cloud-server.log", "w", encoding="utf-8")
        cloud_proc = subprocess.Popen(
            ["node", str(ROOT / "server" / "index.mjs")],
            cwd=str(ROOT / "server"),
            env=clean_env(
                {
                    "HOST": "127.0.0.1",
                    "PORT": str(cloud_port),
                    "TASKFLOW_SERVER_DB": str(WORK / "server-data" / "cloud.db"),
                    "GOOGLE_CLIENT_ID": CLIENT_ID,
                    "GOOGLE_AUTH_URL": f"{mock_base}/token",
                    "GOOGLE_JWKS_URL": f"{mock_base}/jwks",
                }
            ),
            stdout=cloud_log,
            stderr=subprocess.STDOUT,
        )
        wait_until("TaskFlow Cloud /health", lambda: http_status(f"{server_url}/health")[0] == 200, timeout=15)
        print(f"   OK: Mock Google on {mock_base}, Cloud server on {server_url}")

        print("2. Launching two independent FishFlow desktop instances (Budi & Sinta)...")
        proc_a, cdp_a = launch_app(WORK / "inst-a", port_a, f"{mock_base}/authorize/budi", "Budi(A)")
        proc_b, cdp_b = launch_app(WORK / "inst-b", port_b, f"{mock_base}/authorize/sinta", "Sinta(B)")
        print("   OK: Both instances running with isolated TASKFLOW_DATA_DIR")

        print("3. Signing in both instances with real Google OAuth PKCE flow (loopback redirect + S256)...")
        sign_in_google(cdp_a, server_url, "Budi Santoso")
        sign_in_google(cdp_b, server_url, "Sinta Dewi")
        cdp_a.screenshot("01-signed-in-personal.png")
        cdp_b.screenshot("01-signed-in-personal.png")

        print("4. Budi (A) creates a Cloud Group 'Tim Produk Nusantara'...")  # FishFlow group
        cdp_a.click_selector('[data-testid="group-switcher-trigger"]')
        time.sleep(0.25)
        cdp_a.click_selector('[data-testid="menu-create-group"]')
        wait_until("A: create group dialog", lambda: cdp_a.eval("document.querySelector('[data-testid=\"group-name-input\"]') !== null"))
        cdp_a.fill_input('[data-testid="group-name-input"]', "Tim Produk Nusantara")
        cdp_a.click_selector('[data-testid="create-group-submit"]')
        wait_until(
            "A: switched to new cloud group",
            lambda: "Tim Produk Nusantara" in (cdp_a.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
        )
        open_manage_dialog(cdp_a)
        invite_code = cdp_a.eval("document.querySelector('[data-testid=\"group-invite-code\"]')?.textContent.trim()")
        assert invite_code and len(invite_code) == 6, f"Invalid invite code: {invite_code!r}"
        viewer_code = cdp_a.eval("document.querySelector('[data-testid=\"group-viewer-code\"]')?.textContent.trim()")
        assert viewer_code and len(viewer_code) == 6 and viewer_code != invite_code, f"Invalid viewer code: {viewer_code!r}"
        assert cdp_a.eval("document.querySelector('[data-testid=\"require-done-approval-switch\"]') !== null"), "Owner should see Done approval switch"
        print(f"   OK: Group created, member invite code = {invite_code}, viewer code = {viewer_code}")

        print("5. Sinta (B) joins using the 6-character invite code...")
        cdp_b.click_selector('[data-testid="group-switcher-trigger"]')
        time.sleep(0.25)
        cdp_b.click_selector('[data-testid="menu-join-group"]')
        wait_until("B: join group dialog", lambda: cdp_b.eval("document.querySelector('[data-testid=\"invite-code-input\"]') !== null"))
        cdp_b.fill_input('[data-testid="invite-code-input"]', invite_code)
        cdp_b.click_selector('[data-testid="join-group-submit"]')
        wait_until(
            "B: switched to cloud group board",
            lambda: "Tim Produk Nusantara" in (cdp_b.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
        )
        print("   OK: Sinta joined and opened shared cloud board")

        print("6. Checking live presence (both members online on both clients)...")
        open_manage_dialog(cdp_b)

        def online_count(cdp: CDP):
            return cdp.eval(
                """(() => {
                    return [...document.querySelectorAll('[data-testid="group-members-list"] [data-member-online]')]
                        .filter(el => el.getAttribute('data-member-online') === 'true').length;
                })()"""
            )

        wait_until("A sees 2 online members", lambda: online_count(cdp_a) == 2)
        wait_until("B sees 2 online members", lambda: online_count(cdp_b) == 2)
        print("   OK: Presence online count = 2 on both clients")

        # Role enforcement checks while B is default Staff (joined via main code)
        s_a = stored_session(WORK / "inst-a")
        s_b = stored_session(WORK / "inst-b")
        group_id = next(g["id"] for g in http_status(f"{server_url}/groups", token=s_a["token"])[1]["groups"] if g["name"] == "Tim Produk Nusantara")
        me_a = http_status(f"{server_url}/auth/me", token=s_a["token"])[1]["user"]
        me_b = http_status(f"{server_url}/auth/me", token=s_b["token"])[1]["user"]
        sinta_user_id = me_b["id"]

        # 6b. Staff UI hides invite codes and role controls
        assert cdp_b.eval("document.querySelector('[data-testid=\"group-invite-code\"]') === null"), "Staff must NOT see invite code in manage dialog"
        assert cdp_b.eval(f"document.querySelector('[data-testid=\"member-role-select-{me_a['id']}\"]') === null"), "Staff must NOT change roles"
        assert cdp_b.eval("document.querySelector('[data-testid=\"require-done-approval-switch\"]') === null"), "Staff must NOT see workflow switch"
        assert invite_code not in (cdp_b.eval("document.body.innerText") or ""), "Staff must not see invite code anywhere in DOM"
        print("   OK: Staff UI hides invite codes, role selects, and workflow settings")

        # 6c. Staff HTTP restrictions on server (create allowed; delete / title edit forbidden)
        board_a = http_status(f"{server_url}/groups/{group_id}/board", token=s_a["token"])[1]
        # Create one task as owner to be target of staff permission tests
        seed_id = f"perm-seed-{int(time.time())}"
        code_op, _ = http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=s_a["token"],
            method="POST",
            body={
                "op": "task.create",
                "payload": {
                    "task": {
                        "id": seed_id, "title": "Tugas Uji Izin Staf", "description": "", "status": "todo",
                        "priority": "medium", "deadline": None, "position": "zzzz0", "assigneeId": me_a["id"],
                    }
                },
            },
        )
        assert code_op in (200, 201), f"Owner failed to create seed task: {code_op}"
        code_del, _ = http_status(f"{server_url}/groups/{group_id}/ops", token=s_b["token"], method="POST", body={"op": "task.delete", "payload": {"id": seed_id}})
        assert code_del == 403, f"Staff must not delete tasks (got {code_del})"
        code_title, _ = http_status(f"{server_url}/groups/{group_id}/ops", token=s_b["token"], method="POST", body={"op": "task.update", "payload": {"id": seed_id, "patch": {"title": "dibajak staff"}}})
        assert code_title == 403, f"Staff must not edit task title (got {code_title})"

        # Done approval: owner enables switch -> staff cannot move task to Done even if PIC self/unassigned
        cdp_a.click_selector('[data-testid="require-done-approval-switch"]')
        wait_until(
            "server requireDoneApproval = true",
            lambda: http_status(f"{server_url}/groups/{group_id}", token=s_a["token"])[1]["group"]["requireDoneApproval"] is True,
        )
        unassigned_id = f"perm-unassigned-{int(time.time())}"
        code_u, _ = http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=s_b["token"],
            method="POST",
            body={"op": "task.create", "payload": {"task": {"id": unassigned_id, "title": "Tugas Tanpa PIC", "status": "todo", "priority": "low", "position": "zzzz1"}}},
        )
        assert code_u in (200, 201), f"Staff should be able to create task (got {code_u})"
        code_done, body_done = http_status(f"{server_url}/groups/{group_id}/ops", token=s_b["token"], method="POST", body={"op": "task.update", "payload": {"id": unassigned_id, "patch": {"status": "done"}}})
        assert code_done == 403, f"Done approval must block staff from moving to done (got {code_done}, {body_done})"
        # Staff CAN move to in_progress
        code_ip, _ = http_status(f"{server_url}/groups/{group_id}/ops", token=s_b["token"], method="POST", body={"op": "task.update", "payload": {"id": unassigned_id, "patch": {"status": "in_progress"}}})
        assert code_ip == 200, f"Staff should move unassigned task to in_progress (got {code_ip})"
        # Owner disables Done approval switch again
        cdp_a.click_selector('[data-testid="require-done-approval-switch"]')
        wait_until(
            "server requireDoneApproval = false",
            lambda: http_status(f"{server_url}/groups/{group_id}", token=s_a["token"])[1]["group"]["requireDoneApproval"] is False,
        )
        print("   OK: Server enforces Staff matrix (no delete/title edit, Done approval 403, self-create & progress allowed)")

        # 6d. Owner promotes Sinta to Team Lead via the role Select in Manage Group UI
        cdp_a.choose_radix_option(f'[data-testid="member-role-select-{sinta_user_id}"]', "Ketua Tim")
        wait_until(
            "Sinta promoted to lead on server via UI",
            lambda: http_status(f"{server_url}/groups/{group_id}", token=s_b["token"])[1]["group"]["role"] == "lead",
            timeout=12,
        )
        close_manage_dialog(cdp_a)
        close_manage_dialog(cdp_b)

        # Verify code is now visible to B after promotion to Lead (live role update, no reload)
        open_manage_dialog(cdp_b)
        wait_until(
            "B promoted to lead sees invite code",
            lambda: cdp_b.eval("document.querySelector('[data-testid=\"group-invite-code\"]')?.textContent.trim()") == invite_code,
            timeout=12,
        )
        close_manage_dialog(cdp_b)
        print("   OK: Owner promoted Staff -> Ketua Tim via UI Select; B received live role update and sees invite code")

        print("7. Live board sync: A creates task -> B sees it; B edits -> A sees it...")
        create_task_ui(cdp_a, "Riset pasar Q1 oleh Budi")
        wait_until("B sees A's new task", lambda: card_status_in_dom(cdp_b, "Riset pasar Q1 oleh Budi") == "todo")

        cdp_b.click_selector('div[aria-label="Task: Riset pasar Q1 oleh Budi"]')
        wait_until("B edit dialog open", lambda: cdp_b.eval("document.getElementById('task-title')?.value === 'Riset pasar Q1 oleh Budi'"))
        cdp_b.fill_input("#task-title", "Riset pasar Q1 (direvisi Sinta)")
        cdp_b.click_text_button("Simpan Perubahan")
        wait_until(
            "A sees B's title revision",
            lambda: card_status_in_dom(cdp_a, "Riset pasar Q1 (direvisi Sinta)") == "todo"
            and card_status_in_dom(cdp_a, "Riset pasar Q1 oleh Budi") is None,
        )
        print("   OK: Create & update synced live A->B and B->A")

        print("8. Live drag & drop (real mouse events): A drags card to 'Sedang Dikerjakan' -> B updates...")
        pos = cdp_a.eval(
            """(() => {
                const el = document.querySelector('div[aria-label="Task: Riset pasar Q1 (direvisi Sinta)"]');
                const r = el.getBoundingClientRect();
                return { x: r.left + r.width / 2, y: r.top + 16 };
            })()"""
        )
        target = cdp_a.eval(
            """(() => {
                const sec = document.querySelector('section[data-column-id="in_progress"]');
                const r = sec.getBoundingClientRect();
                return { x: r.left + r.width / 2, y: r.top + 110 };
            })()"""
        )
        cdp_a.drag_point_to_point(pos["x"], pos["y"], target["x"], target["y"])
        wait_until(
            "A shows card in in_progress",
            lambda: card_status_in_dom(cdp_a, "Riset pasar Q1 (direvisi Sinta)") == "in_progress",
        )
        wait_until(
            "B shows card moved to in_progress via live sync",
            lambda: card_status_in_dom(cdp_b, "Riset pasar Q1 (direvisi Sinta)") == "in_progress",
        )
        cdp_a.screenshot("02-board-synced-A.png")
        cdp_b.screenshot("02-board-synced-B.png")
        print("   OK: Drag & drop move synced live to the other client")

        print("8b. Testing PIC assignment, 'Task Saya' filter, and progress comments sync + anti-spoof...")
        # A assigns Sinta as PIC of the card via Task Detail dialog
        cdp_a.click_selector('div[aria-label="Task: Riset pasar Q1 (direvisi Sinta)"]')
        wait_until("A detail dialog open", lambda: cdp_a.eval("document.getElementById('task-title')?.value === 'Riset pasar Q1 (direvisi Sinta)'"))
        choose_assignee(cdp_a, "Sinta Dewi")
        cdp_a.click_selector('[data-testid="detail-save-task"]')
        wait_until("A detail dialog closed", lambda: cdp_a.eval("document.getElementById('task-title') === null"))

        # B sees PIC avatar on card and filters via "Task Saya"
        def b_sees_pic():
            return cdp_b.eval(
                """(() => {
                    const card = document.querySelector('div[aria-label="Task: Riset pasar Q1 (direvisi Sinta)"]');
                    return card ? Boolean(card.querySelector('[title="Sinta Dewi"]')) : false;
                })()"""
            )

        wait_until("B sees Sinta PIC badge on card", b_sees_pic, timeout=10)
        cdp_b.click_selector('[data-testid="my-tasks-filter-button"]')
        time.sleep(0.4)
        assert card_status_in_dom(cdp_b, "Riset pasar Q1 (direvisi Sinta)") == "in_progress", "My Tasks filter should keep PIC task visible"
        assert card_status_in_dom(cdp_b, "Tugas Tanpa PIC") is None, "My Tasks filter should hide unassigned task"
        assert cdp_b.eval("document.querySelector('[data-testid=\"my-tasks-filter-button\"]')?.getAttribute('aria-pressed')") == "true"
        cdp_b.click_selector('[data-testid="my-tasks-filter-button"]')  # reset
        time.sleep(0.3)
        assert card_status_in_dom(cdp_b, "Tugas Tanpa PIC") is not None, "Unassigned task should reappear after resetting My Tasks"
        print("   OK: PIC assignment synced live; 'Task Saya' filter shows only PIC tasks")

        # B posts a progress comment via UI -> A sees it live in task detail
        cdp_b.click_selector('div[aria-label="Task: Riset pasar Q1 (direvisi Sinta)"]')
        wait_until("B detail dialog open", lambda: cdp_b.eval("document.querySelector('[data-testid=\"task-comment-input\"]') !== null"))
        cdp_b.fill_input('[data-testid="task-comment-input"]', "Progress riset 60% — data survei awal sudah masuk!")
        cdp_b.click_selector('[data-testid="task-comment-send"]')
        wait_until(
            "B sees own comment in thread",
            lambda: cdp_b.eval("[...document.querySelectorAll('[data-testid=\"task-comment-item\"]')].some(el => el.innerText.includes('Progress riset 60%'))"),
        )
        cdp_b.click_text_button("Tutup", exact=True, scope='[role="dialog"]')
        time.sleep(0.3)

        cdp_a.click_selector('div[aria-label="Task: Riset pasar Q1 (direvisi Sinta)"]')
        wait_until("A detail dialog reopened for comments", lambda: cdp_a.eval("document.querySelector('[data-testid=\"task-comment-input\"]') !== null"))
        wait_until(
            "A sees Sinta comment live in task detail",
            lambda: cdp_a.eval("document.querySelector('[data-testid=\"task-comments-section\"]')?.innerText.includes('Progress riset 60% — data survei awal sudah masuk!')"),
        )
        # Comment author identity must be Sinta's verified name
        assert cdp_a.eval("document.querySelector('[data-testid=\"task-comments-section\"]')?.innerText.includes('Sinta Dewi')")
        cdp_a.screenshot("02b-comments-pic-A.png")
        cdp_a.click_text_button("Tutup", exact=True, scope='[role="dialog"]')
        time.sleep(0.3)

        # Comment anti-spoof: B sends comment.add over WS with forged userName -> server stamps Sinta's name
        c_b_tok = stored_session(WORK / "inst-b")["token"]
        code_task, _ = http_status(f"{server_url}/groups/{group_id}/board", token=c_b_tok)
        spoof_comment = {
            "id": "spoof-comment-001",
            "userId": me_a["id"],
            "userName": "Budi Santoso",
            "text": "Komentar uji anti pemalsuan identitas",
            "createdAt": "2026-01-01T00:00:00.000Z",
        }
        code_c, _ = http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=c_b_tok,
            method="POST",
            body={"op": "comment.add", "payload": {"taskId": unassigned_id, "comment": spoof_comment, "summary": "PALSU"}},
        )
        assert code_c == 200, f"Staff should be allowed to post comment (got {code_c})"
        board_check = http_status(f"{server_url}/groups/{group_id}/board", token=c_b_tok)[1]
        u_task = next(t for t in board_check["tasks"] if t["id"] == unassigned_id)
        assert any(cm["id"] == "spoof-comment-001" and cm["userName"] == "Sinta Dewi" and cm["userId"] == me_b["id"] for cm in (u_task.get("comments") or [])), \
            f"Server did not override comment identity: {u_task.get('comments')}"
        print("   OK: Progress comments sync live; server overrides spoofed comment userName/userId with verified identity")

        print("9. Verifying local SQLite isolation: cloud tasks do NOT pollute Personal offline SQLite...")
        titles_a_local = local_tasks(WORK / "inst-a")
        titles_b_local = local_tasks(WORK / "inst-b")
        assert all("Riset pasar Q1" not in t for t in titles_a_local), f"Cloud task leaked into A local SQLite: {titles_a_local}"
        assert all("Riset pasar Q1" not in t for t in titles_b_local), f"Cloud task leaked into B local SQLite: {titles_b_local}"
        print(f"   OK: Local SQLite untouched by cloud tasks (A has {len(titles_a_local)} local, B has {len(titles_b_local)} local)")

        print("10. Verifying Activity Log attribution (who changed what) and anti-spoofing...")
        for cdp in (cdp_a, cdp_b):
            cdp.click_selector('[data-testid="toggle-collab-panel"]')
            time.sleep(0.25)
            cdp.click_selector('[data-testid="panel-tab-logs"]')
            time.sleep(0.4)

        def logs_match(cdp: CDP):
            entries = get_logs(cdp)
            has_budi_create = any(e["user"] == "Budi Santoso" and "Menambahkan task" in e["text"] and "Riset pasar Q1 oleh Budi" in e["text"] for e in entries)
            has_sinta_edit = any(e["user"] == "Sinta Dewi" and "direvisi Sinta" in e["text"] for e in entries)
            has_budi_move = any(e["user"] == "Budi Santoso" and "Memindahkan" in e["text"] and "Sedang Dikerjakan" in e["text"] for e in entries)
            return has_budi_create and has_sinta_edit and has_budi_move

        wait_until("A activity log shows Budi's create/move and Sinta's edit", lambda: logs_match(cdp_a), timeout=15)
        wait_until("B activity log shows Budi's create/move and Sinta's edit", lambda: logs_match(cdp_b), timeout=15)
        cdp_a.screenshot("03-activity-log-A.png")

        # Anti-spoof test: B sends a raw WS board-op payload with fake summary & userName fields
        s_b = stored_session(WORK / "inst-b")
        code_http, groups_res = http_status(f"{server_url}/groups", token=s_b["token"])
        assert code_http == 200
        assert any(g["id"] == group_id for g in groups_res["groups"])

        ws_spoof_js = {
            "url": f"ws://127.0.0.1:{cloud_port}/ws?token={s_b['token']}",
            "msg": {
                "type": "board-op",
                "groupId": group_id,
                "op": "task.create",
                "payload": {
                    "task": {
                        "id": "spoof-test-task-final",
                        "title": "Tugas Uji Anti-Pemalsuan",
                        "description": "",
                        "status": "todo",
                        "priority": "low",
                        "deadline": None,
                        "position": "zzzz",
                        "createdAt": "2026-12-27T01:30:00.000Z",
                        "updatedAt": "2026-12-27T01:30:00.000Z",
                        "completedAt": None,
                    },
                    "summary": "PALSU: Budi Santoso",
                    "userName": "Budi Santoso",
                    "actor": {"id": "fake", "name": "Budi Santoso"},
                },
                "summary": "PALSU: Budi Santoso",
                "userName": "Budi Santoso",
            },
        }
        cdp_b.eval(
            f"""new Promise((resolve, reject) => {{
                const spec = {json.dumps(ws_spoof_js)};
                const w = new WebSocket(spec.url);
                w.onopen = () => {{
                    w.send(JSON.stringify(spec.msg));
                    setTimeout(() => {{ w.close(); resolve('sent'); }}, 800);
                }};
                w.onerror = (e) => reject('ws error');
            }})""",
            await_promise=True,
        )
        wait_until("A sees anti-spoof test task", lambda: card_status_in_dom(cdp_a, "Tugas Uji Anti-Pemalsuan") == "todo")
        time.sleep(0.6)

        def spoof_attributed_to_sinta(cdp: CDP):
            entries = get_logs(cdp)
            spoof_entries = [e for e in entries if "Tugas Uji Anti-Pemalsuan" in e["text"]]
            return len(spoof_entries) >= 1 and all(e["user"] == "Sinta Dewi" for e in spoof_entries) and all("PALSU" not in e["text"] for e in spoof_entries)

        wait_until("A log attributes spoof op to Sinta Dewi (not spoofed Budi)", lambda: spoof_attributed_to_sinta(cdp_a))
        assert spoof_attributed_to_sinta(cdp_b), "B local log shows spoofed attribution"
        print("   OK: Logs attribute Budi's actions to 'Budi Santoso', Sinta's to 'Sinta Dewi'; spoofed userName/summary ignored by server")

        # Close log panels and open chat tabs for both
        for cdp in (cdp_a, cdp_b):
            cdp.click_selector('[data-testid="panel-tab-chat"]')
            time.sleep(0.2)

        print("11. Testing Group Chat A->B, unread badge when B's panel is closed, and chat B->A...")
        cdp_a.fill_input('[data-testid="chat-input"]', "Halo Sinta, riset pasar sudah aku geser ke proses ya!")
        cdp_a.click_selector('[data-testid="chat-send-button"]')
        wait_until(
            "B sees A's chat from Budi Santoso",
            lambda: cdp_b.eval(
                """[...document.querySelectorAll('#collab, [data-testid="chat-messages-list"] [data-sender]')]
                    .some(el => el.getAttribute('data-sender') === 'Budi Santoso' && el.innerText.includes('Halo Sinta'))"""
            ),
        )

        # Close B's panel, then A sends a message -> unread badge must appear on B
        cdp_b.click_selector('[data-testid="toggle-collab-panel"]')
        time.sleep(0.4)
        cdp_a.fill_input('[data-testid="chat-input"]', "Sinta, tolong cek deadline minggu depan")
        cdp_a.click_selector('[data-testid="chat-send-button"]')
        wait_until(
            "B shows unread badge 1 when panel closed",
            lambda: (cdp_b.eval("document.querySelector('[data-testid=\"unread-chat-badge\"]')?.textContent.trim()") == "1"),
        )
        print("   OK: A->B chat delivered; unread badge=1 shows on B when panel closed")

        # B opens panel (badge clears), replies to A
        cdp_b.click_selector('[data-testid="toggle-collab-panel"]')
        time.sleep(0.4)
        wait_until("B unread badge cleared", lambda: cdp_b.eval("document.querySelector('[data-testid=\"unread-chat-badge\"]') === null"))
        # v1.4.0: receiving a chat while the panel is closed shows a bottom-right toast
        # (duration 3.5s) that overlaps the panel's send button — dismiss & wait it out.
        cdp_b.eval(
            "document.querySelectorAll('[data-sonner-toast] button[aria-label]').forEach(b => { try { b.click(); } catch(e){} })"
        )
        wait_until(
            "B chat notification toast cleared",
            lambda: not cdp_b.eval("[...document.querySelectorAll('[data-sonner-toast]')].some(e => e.innerText.includes('Sinta, tolong cek'))"),
            timeout=10,
        )
        cdp_b.fill_input('[data-testid="chat-input"]', "Siap Budi, deadline sudah aku cek!")
        cdp_b.click_selector('[data-testid="chat-send-button"]')
        wait_until(
            "A sees B's reply from Sinta Dewi",
            lambda: cdp_a.eval(
                """[...document.querySelectorAll('[data-testid="chat-messages-list"] [data-sender]')]
                    .some(el => el.getAttribute('data-sender') === 'Sinta Dewi' && el.innerText.includes('Siap Budi'))"""
            ),
        )
        cdp_a.screenshot("04-chat-A.png")
        cdp_b.screenshot("04-chat-B.png")
        for cdp in (cdp_a, cdp_b):
            cdp.click_selector('[data-testid="toggle-collab-panel"]')
            time.sleep(0.2)
        print("   OK: B->A chat delivered and unread badge cleared when B opened chat")

        # Chat role badges: A is owner, B is lead at this point — verify both sides show accurate badges
        for cdp, expected_a, expected_b in ((cdp_a, "owner", "lead"), (cdp_b, "owner", "lead")):
            cdp.click_selector('[data-testid="toggle-collab-panel"]')
            cdp.click_selector('[data-testid="panel-tab-chat"]')
            wait_until(
                f"{cdp.name}: role badges visible in chat",
                lambda c=cdp, ea=expected_a, eb=expected_b: c.eval(
                    f"document.querySelectorAll('[data-testid=\"chat-messages-list\"] [data-testid=\"role-badge-{ea}\"]').length >= 1 && document.querySelectorAll('[data-testid=\"chat-messages-list\"] [data-testid=\"role-badge-{eb}\"]').length >= 1"
                ),
            )
            cdp.click_selector('[data-testid="toggle-collab-panel"]')
            time.sleep(0.2)
        print("   OK: Chat messages show accurate role badges (Pemilik & Ketua Tim) on both clients")

        print("12. Testing Ownership Transfer (A -> B via UI, B -> A via UI)...")
        s_b = stored_session(WORK / "inst-b")
        open_manage_dialog(cdp_a)
        wait_until("A sees transfer button for Sinta", lambda: cdp_a.eval(f"document.querySelector('[data-testid=\"transfer-owner-{sinta_user_id}\"]') !== null"))
        cdp_a.click_selector(f'[data-testid="transfer-owner-{sinta_user_id}"]')
        wait_until("Transfer confirm dialog visible", lambda: cdp_a.eval("document.querySelector('[data-testid=\"transfer-ownership-confirm\"]') !== null"))
        cdp_a.click_selector('[data-testid="confirm-transfer-ownership"]')

        wait_until(
            "B becomes owner on server and A becomes lead",
            lambda: (
                http_status(f"{server_url}/groups/{group_id}", token=s_b["token"])[1]["group"]["role"] == "owner"
                and http_status(f"{server_url}/groups/{group_id}", token=s_a["token"])[1]["group"]["role"] == "lead"
            ),
            timeout=10,
        )
        wait_until("A transfer alert closed", lambda: cdp_a.eval("document.querySelector('[data-testid=\"transfer-ownership-confirm\"]') === null"))
        close_manage_dialog(cdp_a)
        time.sleep(0.3)
        # New owner B sees owner controls (delete-group-button in manage dialog)
        open_manage_dialog(cdp_b)
        wait_until("B sees owner delete-group button", lambda: cdp_b.eval("document.querySelector('[data-testid=\"delete-group-button\"]') !== null"))
        # B transfers ownership back to A via B's UI
        budi_id = me_a["id"]
        cdp_b.click_selector(f'[data-testid="transfer-owner-{budi_id}"]')
        wait_until("B transfer confirm visible", lambda: cdp_b.eval("document.querySelector('[data-testid=\"transfer-ownership-confirm\"]') !== null"))
        cdp_b.click_selector('[data-testid="confirm-transfer-ownership"]')
        wait_until(
            "A is owner again and B is lead",
            lambda: (
                http_status(f"{server_url}/groups/{group_id}", token=s_a["token"])[1]["group"]["role"] == "owner"
                and http_status(f"{server_url}/groups/{group_id}", token=s_b["token"])[1]["group"]["role"] == "lead"
            ),
            timeout=10,
        )
        wait_until("B transfer alert closed", lambda: cdp_b.eval("document.querySelector('[data-testid=\"transfer-ownership-confirm\"]') === null"))
        # Open A's manage dialog to verify live role change reflected
        open_manage_dialog(cdp_a)
        wait_until("A manage dialog sees Sinta remove button (back as owner)", lambda: cdp_a.eval(f"document.querySelector('[data-testid=\"remove-member-{sinta_user_id}\"]') !== null"))
        # B (now lead) sees leave-group-button (no longer delete-group-button)
        wait_until("B sees leave-group-button after becoming lead", lambda: cdp_b.eval("document.querySelector('[data-testid=\"leave-group-button\"]') !== null"))
        close_manage_dialog(cdp_a)
        close_manage_dialog(cdp_b)
        print("   OK: Ownership transfer works both ways via confirmation dialog; former owner becomes Ketua Tim and gains leave button")

        print("13. Testing access revocation: Owner (A) kicks Sinta (B)...")
        open_manage_dialog(cdp_a)
        wait_until("A sees remove button for Sinta", lambda: cdp_a.eval(f"document.querySelector('[data-testid=\"remove-member-{sinta_user_id}\"]') !== null"))
        cdp_a.click_selector(f'[data-testid="remove-member-{sinta_user_id}"]')
        time.sleep(0.4)
        cdp_a.click_text_button("Hapus", exact=True, scope='[role="alertdialog"]')
        time.sleep(0.5)

        # B should automatically be removed from group, dropped from cloud board back to Personal
        wait_until(
            "B automatically returned to Personal board after being kicked",
            lambda: "Tim Produk Nusantara" not in (cdp_b.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
        )
        code_for_b, _ = http_status(f"{server_url}/groups/{group_id}/board", token=s_b["token"])
        assert code_for_b == 403, f"Kicked member can still access board! HTTP {code_for_b}"
        # B's Google session remains valid for logging in again
        code_me_again, _ = http_status(f"{server_url}/auth/me", token=s_b["token"])
        assert code_me_again == 200, "B's user session should still be valid after group kick"
        close_manage_dialog(cdp_a)
        print("   OK: Kicked member lost board access immediately (HTTP 403, auto-returned to Personal), session remains valid")

        print("14. Testing Viewer invite code join -> read-only board + comments allowed...")
        cdp_b.click_selector('[data-testid="group-switcher-trigger"]')
        time.sleep(0.25)
        cdp_b.click_selector('[data-testid="menu-join-group"]')
        wait_until("B join dialog (viewer code)", lambda: cdp_b.eval("document.querySelector('[data-testid=\"invite-code-input\"]') !== null"))
        cdp_b.fill_input('[data-testid="invite-code-input"]', viewer_code)
        cdp_b.click_selector('[data-testid="join-group-submit"]')
        wait_until(
            "B joined via viewer code and is role viewer",
            lambda: http_status(f"{server_url}/groups/{group_id}", token=s_b["token"])[1]["group"]["role"] == "viewer",
        )
        wait_until(
            "B switched to cloud group board as viewer",
            lambda: "Tim Produk Nusantara" in (cdp_b.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
        )
        # Viewer cannot create tasks via Task Baru button
        cdp_b.click_selector('button[aria-label="Task Baru"]')
        time.sleep(0.4)
        assert cdp_b.eval("document.getElementById('task-title') === null"), "Viewer must NOT be able to open New Task dialog"
        # Viewer cannot drag cards and cannot see invite code
        first_card_drag = cdp_b.eval("document.querySelector('div[data-task-card=\"true\"]')?.getAttribute('data-can-drag')")
        assert first_card_drag == "false", f"Viewer card must be non-draggable (got {first_card_drag})"
        # Viewer CAN still post progress comments via HTTP and UI
        code_vc, _ = http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=s_b["token"],
            method="POST",
            body={"op": "comment.add", "payload": {"taskId": unassigned_id, "comment": {"text": "Catatan dari Pengamat"}}},
        )
        assert code_vc == 200, f"Viewer must be allowed to post comment (got {code_vc})"
        time.sleep(0.3)

        # Owner promotes viewer -> staff live; B can now drag unassigned card and create tasks
        code_vs, _ = http_status(f"{server_url}/groups/{group_id}/members/{sinta_user_id}/role", token=s_a["token"], method="POST", body={"role": "staff"})
        assert code_vs == 200
        wait_until(
            "B promoted viewer -> staff and can drag unassigned task",
            lambda: cdp_b.eval(
                """(() => {
                    const card = document.querySelector('div[aria-label="Task: Tugas Tanpa PIC"]');
                    return card ? card.getAttribute('data-can-drag') === 'true' : false;
                })()"""
            ),
            timeout=12,
        )
        print("   OK: Viewer code join enforces read-only board + comments allowed; live promotion Viewer -> Staff unlocks board")

        print("15. Testing 'Keluar Grup' (leave) flow: Staff B leaves voluntarily...")
        open_manage_dialog(cdp_b)
        cdp_b.click_selector('[data-testid="leave-group-button"]')
        time.sleep(0.4)
        cdp_b.click_text_button("Keluar Grup", exact=True, scope='[role="alertdialog"]')
        time.sleep(0.5)
        wait_until(
            "B left group and returned to Personal board",
            lambda: "Tim Produk Nusantara" not in (cdp_b.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
        )
        code_after_leave, _ = http_status(f"{server_url}/groups/{group_id}/board", token=s_b["token"])
        assert code_after_leave == 403, f"Member who left can still read board! HTTP {code_after_leave}"
        print("   OK: Leave group revokes access (HTTP 403) and switches client back to Personal board")

        # Clean sign-out via UI to also exercise signOut flow on A
        print("16. Testing Sign Out cleanup on A...")
        cdp_a.click_selector('[data-testid="account-avatar-button"]')
        wait_until("A signed-in card visible", lambda: cdp_a.eval("document.querySelector('[data-testid=\"signed-in-card\"]') !== null"))
        cdp_a.click_selector('[data-testid="sign-out-button"]')
        wait_until("A signed out (login button back)", lambda: cdp_a.eval("document.querySelector('[data-testid=\"login-google-button\"]') !== null"))
        assert cdp_a.eval("localStorage.getItem('taskflow.lastUserName')") is None, "lastUserName not cleared on sign out"
        print("   OK: Sign out clears session and local identity state")

        print("\nALL CLOUD COLLABORATION E2E CHECKS PASSED!")
    finally:
        for cdp in (cdp_a, cdp_b):
            if cdp is not None:
                try:
                    cdp.eval("setTimeout(() => window.__TAURI_INTERNALS__.invoke('quit_app'), 50); 'ok'")
                except Exception:
                    pass
        time.sleep(2)
        for proc in (proc_a, proc_b, cloud_proc, mock_proc):
            if proc is not None and proc.poll() is None:
                try:
                    proc.kill()
                except Exception:
                    pass
        # Do not taskkill /IM fishflow.exe here — the user may have a separate FishFlow instance running.


if __name__ == "__main__":
    run()
