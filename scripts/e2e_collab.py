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
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(el, {json.dumps(value)});
                el.dispatchEvent(new Event('input', {{ bubbles: true }}));
                el.dispatchEvent(new Event('change', {{ bubbles: true }}));
                return el.value === {json.dumps(value)};
            }})()"""
        )
        if not ok:
            raise AssertionError(f"[{self.name}] Failed to fill input {selector} with {value!r}")
        time.sleep(0.12)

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


def http_status(url: str, token: str | None = None, method: str = "GET") -> tuple[int, dict]:
    req = urllib.request.Request(url, method=method)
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
    print(f"   OK [{cdp.name}]: Signed in via Google PKCE as {expected_name}")


def create_task_ui(cdp: CDP, title: str):
    cdp.click_selector('button[aria-label="Tugas Baru"]')
    wait_until(f"{cdp.name}: new task dialog", lambda: cdp.eval("document.getElementById('task-title') !== null"))
    cdp.fill_input("#task-title", title)
    cdp.click_text_button("Buat Tugas")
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


def get_logs(cdp: CDP) -> list[dict]:
    return cdp.eval(
        """(() => {
            return [...document.querySelectorAll('[data-testid="activity-log-list"] [data-log-user]')]
                .map(el => ({ user: el.getAttribute('data-log-user'), text: el.innerText }));
        })()"""
    )


def run():
    subprocess.run(["taskkill", "/F", "/IM", "fishflow.exe"], capture_output=True)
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
        print(f"   OK: Group created, invite code = {invite_code}")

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
        close_manage_dialog(cdp_a)
        close_manage_dialog(cdp_b)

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
            has_budi_create = any(e["user"] == "Budi Santoso" and "Menambahkan tugas" in e["text"] and "Riset pasar Q1 oleh Budi" in e["text"] for e in entries)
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
        group_id = next(g["id"] for g in groups_res["groups"] if g["code"] == invite_code)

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

        print("12. Testing access revocation: Owner (A) kicks Sinta (B)...")
        s_b = stored_session(WORK / "inst-b")
        code_http, me_b = http_status(f"{server_url}/auth/me", token=s_b["token"])
        assert code_http == 200 and me_b["user"]["name"] == "Sinta Dewi"
        sinta_user_id = me_b["user"]["id"]

        open_manage_dialog(cdp_a)
        wait_until("A sees remove button for Sinta", lambda: cdp_a.eval(f"document.querySelector('[data-testid=\"remove-member-{sinta_user_id}\"]') !== null"))
        cdp_a.click_selector(f'[data-testid="remove-member-{sinta_user_id}"]')
        time.sleep(0.35)
        cdp_a.click_text_button("Hapus", exact=True, scope='[role="alertdialog"]')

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

        print("13. Testing 'Keluar Grup' (leave) flow: B rejoins then leaves voluntarily...")
        cdp_b.click_selector('[data-testid="group-switcher-trigger"]')
        time.sleep(0.25)
        cdp_b.click_selector('[data-testid="menu-join-group"]')
        wait_until("B join dialog (rejoin)", lambda: cdp_b.eval("document.querySelector('[data-testid=\"invite-code-input\"]') !== null"))
        cdp_b.fill_input('[data-testid="invite-code-input"]', invite_code)
        cdp_b.click_selector('[data-testid="join-group-submit"]')
        wait_until(
            "B rejoined cloud group",
            lambda: "Tim Produk Nusantara" in (cdp_b.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
        )
        open_manage_dialog(cdp_b)
        cdp_b.click_selector('[data-testid="leave-group-button"]')
        time.sleep(0.35)
        cdp_b.click_text_button("Keluar Grup", exact=True, scope='[role="alertdialog"]')
        wait_until(
            "B left group and returned to Personal board",
            lambda: "Tim Produk Nusantara" not in (cdp_b.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
        )
        code_after_leave, _ = http_status(f"{server_url}/groups/{group_id}/board", token=s_b["token"])
        assert code_after_leave == 403, f"Member who left can still read board! HTTP {code_after_leave}"
        print("   OK: Leave group revokes access (HTTP 403) and switches client back to Personal board")

        # Clean sign-out via UI to also exercise signOut flow on A
        print("14. Testing Sign Out cleanup on A...")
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
        subprocess.run(["taskkill", "/F", "/IM", "fishflow.exe"], capture_output=True)


if __name__ == "__main__":
    run()
