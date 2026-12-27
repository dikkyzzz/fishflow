"""
End-to-end verification for FishFlow v1.4.0 features (two real desktop instances).

Covers the seven headline features:
  1. Multi-PIC: one task assigned to 2+ people (popover multi-select, stacked avatars)
  2. Easy time picker: Pagi/Siang/Sore/Malam quick buttons (no AM/PM confusion)
  3. Claim Task: unassigned task claimed by staff, claim proof badge visible, first claimant wins
  4. Unread chat indicator on the chat icon (appears for incoming, clears when read)
  5. Credit footer (© FishFlow — dikkyzzz + GitHub link) in Settings
  6. Group performance statistics tab in the collaboration panel
  7. Subtle fish/wave brand motif on the board background and task cards
  8. v1.4.1: staff cannot edit catatan/Jam Deadline of others' tasks (creator-only catatan),
     and the chat unread badge counts messages that arrived while the app was closed.

Usage:
  python scripts/e2e_v140_features.py [path-to-fishflow.exe]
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
WORK = ROOT / ".toolchains" / "e2e-v140"
SHOTS = WORK / "screenshots"
CLIENT_ID = "e2e-taskflow-test.apps.googleusercontent.com"


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def clean_env(extra: dict[str, str]) -> dict[str, str]:
    env = os.environ.copy()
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
            "TASKFLOW_OAUTH_URL_FILE": str(url_file),
        }
    )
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
                        if cdp.eval("document.querySelectorAll('section[data-column-id]').length === 3"):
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


def press_escape(cdp: CDP):
    """Send a real Escape key event (proven to close FishFlow dialogs in the v130 suite)."""
    cdp.call("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
    cdp.call("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})


def set_theme_via_settings(cdp: CDP, option_label: str):
    """Switch theme through the real Settings dialog and verify the dialog closed.

    More reliable than the TitleBar toggle: any stale overlay (tooltip, dialog)
    swallows coordinate clicks, while this path also verifies closure.
    """
    cdp.click_selector('[data-testid="open-settings-button"]')
    wait_until("settings dialog open", lambda: cdp.eval("document.querySelector('[data-testid=\"credit-footer\"]') !== null"))
    clicked = cdp.eval(
        """(() => {
            const btn = [...document.querySelectorAll('button')].find(b => b.offsetParent !== null && b.textContent.trim() === %s);
            if (!btn) return 'not-found';
            btn.click();
            return 'clicked';
        })()""" % json.dumps(option_label)
    )
    assert clicked == "clicked", f"Theme option {option_label!r} not visible in Settings"
    time.sleep(0.3)
    press_escape(cdp)
    wait_until("settings dialog closed", lambda: cdp.eval("document.querySelector('[data-testid=\"credit-footer\"]') === null"))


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
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, {"raw": raw.decode("utf-8", "ignore")}


def stored_session(data_dir: Path) -> dict:
    p = data_dir / "taskflow.db"
    if not p.exists():
        p = next(data_dir.rglob("taskflow.db"))
    conn = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
    try:
        row = conn.execute("SELECT value FROM app_settings WHERE key = 'cloud_auth_session_v1'").fetchone()
        return json.loads(row[0]) if row else {}
    finally:
        conn.close()


def sign_in_google(cdp: CDP, server_url: str, expected_name: str):
    cdp.click_selector('[data-testid="login-google-button"]')
    wait_until(f"{cdp.name}: login dialog", lambda: cdp.eval("document.querySelector('[data-testid=\"cloud-server-url-input\"]') !== null"))
    cdp.fill_input('[data-testid="cloud-server-url-input"]', server_url)
    cdp.click_text_button = None  # not used; use selector-based submit below
    # Save server URL via the dialog's Save button (text based, Indonesian default)
    save_clicked = cdp.eval(
        """(() => {
            const dlg = document.querySelector('[data-testid="google-login-dialog"]') || document;
            const btn = [...dlg.querySelectorAll('button')].find(b => b.textContent.trim() === 'Simpan');
            if (!btn) return false;
            btn.click();
            return true;
        })()"""
    )
    assert save_clicked, f"[{cdp.name}] Save button not found in login dialog"
    wait_until(
        f"{cdp.name}: server reachable",
        lambda: cdp.eval("document.querySelector('[data-testid=\"server-status-indicator\"]')?.getAttribute('data-reachable') === 'true'"),
    )
    cdp.fill_input('[data-testid="google-client-id-input"]', CLIENT_ID)
    time.sleep(0.2)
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

    auth_url = wait_until(f"{cdp.name}: PKCE authorization URL written", wait_oauth_url, timeout=20)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    resp = opener.open(auth_url, timeout=10)
    resp.read()
    wait_until(
        f"{cdp.name}: signed in as {expected_name}",
        lambda: cdp.eval("document.querySelector('[data-testid=\"account-avatar-button\"]')?.getAttribute('aria-label')") == expected_name,
        timeout=30,
    )
    # Skip the auto-started onboarding tour
    wait_until(f"{cdp.name}: tour auto-starts", lambda: cdp.eval("document.querySelector('[data-testid=\"tour-skip\"]') !== null"), timeout=10)
    cdp.click_selector('[data-testid="tour-skip"]')
    wait_until(f"{cdp.name}: tour closed", lambda: cdp.eval("document.querySelector('[data-testid=\"onboarding-tour\"]') === null"))
    print(f"   OK [{cdp.name}]: signed in as {expected_name}")


def create_task_ui(cdp: CDP, title: str):
    cdp.click_selector('button[aria-label="Task Baru"]')
    wait_until(f"{cdp.name}: new task dialog", lambda: cdp.eval("document.getElementById('task-title') !== null"))
    cdp.fill_input("#task-title", title)
    cdp.eval(
        """(() => {
            const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Buat Task');
            if (!btn) return false;
            btn.click();
            return true;
        })()"""
    )
    wait_until(f"{cdp.name}: new task dialog closed", lambda: cdp.eval("document.getElementById('task-title') === null"))


def card_exists(cdp: CDP, title: str) -> bool:
    return bool(cdp.eval(f"document.querySelector('div[aria-label={json.dumps('Task: ' + title)}]') !== null"))


def card_claim_badge_title(cdp: CDP, title: str) -> str | None:
    return cdp.eval(
        f"""(() => {{
            const card = document.querySelector('div[aria-label={json.dumps('Task: ' + title)}]');
            if (!card) return null;
            return card.querySelector('[data-testid="card-claim-badge"]')?.getAttribute('title') ?? null;
        }})()"""
    )


def click_option_by_text(cdp: CDP, option_text: str):
    deadline = time.time() + 8
    while time.time() < deadline:
        rect = cdp.eval(
            f"""(() => {{
                const opt = [...document.querySelectorAll('[data-testid="assignee-option"]')]
                    .find(o => o.textContent.includes({json.dumps(option_text)}));
                if (!opt) return null;
                const r = opt.getBoundingClientRect();
                if (r.width <= 0 || r.height <= 0) return null;
                return {{ x: r.left + r.width / 2, y: r.top + r.height / 2 }};
            }})()"""
        )
        if rect:
            cdp.click_point(rect["x"], rect["y"])
            return
        time.sleep(0.2)
    raise AssertionError(f"[{cdp.name}] Assignee option {option_text!r} not found")


def run():
    # Never taskkill by image name — the user may have FishFlow running. Only child procs are managed.
    time.sleep(0.5)
    if WORK.exists():
        shutil.rmtree(WORK, ignore_errors=True)
    SHOTS.mkdir(parents=True, exist_ok=True)

    mock_port = free_port()
    cloud_port = free_port()
    port_a = free_port()
    port_b = free_port()
    server_url = f"http://127.0.0.1:{cloud_port}"
    mock_base = f"http://127.0.0.1:{mock_port}"

    mock_proc = cloud_proc = proc_a = proc_b = None
    cdp_a = cdp_b = None

    try:
        print("1. Starting mock Google OAuth + FishFlow cloud server...")
        mock_log = open(WORK / "mock-google.log", "w", encoding="utf-8")
        mock_proc = subprocess.Popen(
            ["node", str(ROOT / "scripts" / "mock_google.mjs")],
            cwd=str(ROOT),
            env=clean_env({"MOCK_GOOGLE_PORT": str(mock_port), "MOCK_GOOGLE_CLIENT_ID": CLIENT_ID}),
            stdout=mock_log,
            stderr=subprocess.STDOUT,
        )
        wait_until("mock Google JWKS", lambda: http_status(f"{mock_base}/jwks")[0] == 200, timeout=15)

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
        status, health = http_status(f"{server_url}/health")
        assert status == 200, f"Cloud server health failed: {status}"
        version = str(health.get("version", ""))
        assert version.startswith("1.3.") or version.startswith("1.4."), f"Unexpected server version: {version}"
        print(f"   OK: cloud server {server_url} (version {version})")

        print("2. Launching two FishFlow instances (Budi = owner, Sinta = staff)...")
        proc_a, cdp_a = launch_app(WORK / "inst-a", port_a, f"{mock_base}/authorize/budi", "Budi(A)")
        proc_b, cdp_b = launch_app(WORK / "inst-b", port_b, f"{mock_base}/authorize/sinta", "Sinta(B)")

        print("3. Signing in both instances (real PKCE loopback flow)...")
        sign_in_google(cdp_a, server_url, "Budi Santoso")
        sign_in_google(cdp_b, server_url, "Sinta Dewi")

        print("4. Budi creates cloud group; Sinta joins via invite code...")
        cdp_a.click_selector('[data-testid="group-switcher-trigger"]')
        time.sleep(0.25)
        cdp_a.click_selector('[data-testid="menu-create-group"]')
        wait_until("A: create group dialog", lambda: cdp_a.eval("document.querySelector('[data-testid=\"group-name-input\"]') !== null"))
        cdp_a.fill_input('[data-testid="group-name-input"]', "Tim Statistik Laut")
        cdp_a.click_selector('[data-testid="create-group-submit"]')
        wait_until(
            "A: switched to cloud group",
            lambda: "Tim Statistik Laut" in (cdp_a.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
        )
        # Read invite code from manage dialog
        cdp_a.click_selector('[data-testid="group-switcher-trigger"]')
        time.sleep(0.25)
        cdp_a.click_selector('[data-testid="menu-manage-group"]')
        wait_until("A: manage dialog", lambda: cdp_a.eval("document.querySelector('[data-testid=\"group-invite-code\"]') !== null"))
        invite_code = cdp_a.eval("document.querySelector('[data-testid=\"group-invite-code\"]')?.textContent.trim()")
        assert invite_code and len(invite_code) == 6, f"Bad invite code: {invite_code!r}"
        cdp_a.click_text_button = None
        cdp_a.eval(
            """(() => {
                const dlg = document.querySelector('[data-testid="group-manage-dialog"]');
                const btn = [...(dlg?.querySelectorAll('button') || [])].find(b => b.textContent.trim() === 'Tutup');
                btn?.click();
                return true;
            })()"""
        )
        time.sleep(0.3)

        cdp_b.click_selector('[data-testid="group-switcher-trigger"]')
        time.sleep(0.25)
        cdp_b.click_selector('[data-testid="menu-join-group"]')
        wait_until("B: join dialog", lambda: cdp_b.eval("document.querySelector('[data-testid=\"invite-code-input\"]') !== null"))
        cdp_b.fill_input('[data-testid="invite-code-input"]', invite_code)
        cdp_b.click_selector('[data-testid="join-group-submit"]')
        wait_until(
            "B: joined cloud group",
            lambda: "Tim Statistik Laut" in (cdp_b.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
        )
        print("   OK: group ready, both members on shared board")

        # ---------- Feature 2: easy Pagi/Sore time picker ----------
        print("5. FEATURE: Easy time picker (Pagi/Siang/Sore/Malam)...")
        cdp_a.click_selector('button[aria-label="Task Baru"]')
        wait_until("A: new task dialog", lambda: cdp_a.eval("document.getElementById('task-title') !== null"))
        cdp_a.fill_input("#task-title", "Rapat Nelayan")
        cdp_a.click_selector('[data-testid="deadline-period-afternoon"]')
        time_val = cdp_a.eval("document.querySelector('input[aria-label=\"Jam tenggat\"]')?.value")
        assert time_val == "16:00", f"Sore button should set 16:00, got {time_val!r}"
        pressed = cdp_a.eval("document.querySelector('[data-testid=\"deadline-period-afternoon\"]')?.getAttribute('aria-pressed')")
        assert pressed == "true", "Sore button should show pressed state"
        cdp_a.click_selector('[data-testid="deadline-period-morning"]')
        time_val = cdp_a.eval("document.querySelector('input[aria-label=\"Jam tenggat\"]')?.value")
        assert time_val == "08:00", f"Pagi button should set 08:00, got {time_val!r}"
        labels = cdp_a.eval("document.querySelector('[data-testid=\"deadline-period-picker\"]')?.innerText")
        assert "Pagi" in labels and "Sore" in labels, f"Period labels missing: {labels!r}"
        # Cancel dialog (no task created)
        cdp_a.eval(
            """(() => {
                const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Batal');
                btn?.click();
                return true;
            })()"""
        )
        wait_until("A: new task dialog closed", lambda: cdp_a.eval("document.getElementById('task-title') === null"))
        print("   OK: Pagi -> 08:00, Sore -> 16:00 (no AM/PM needed)")

        # ---------- Feature 1: multi-PIC (2+ people) ----------
        print("6. FEATURE: Multi-PIC assignment (2 PICs on one task)...")
        create_task_ui(cdp_a, "Ekspedisi Timur")
        wait_until("B sees Ekspedisi Timur", lambda: card_exists(cdp_b, "Ekspedisi Timur"))
        cdp_a.click_selector('div[aria-label="Task: Ekspedisi Timur"]')
        wait_until("A: detail dialog open", lambda: cdp_a.eval("document.getElementById('task-title')?.value === 'Ekspedisi Timur'"))
        cdp_a.click_selector('[data-testid="task-assignee-select"]')
        wait_until("A: assignee options visible", lambda: cdp_a.eval("document.querySelectorAll('[data-testid=\"assignee-option\"]').length >= 2"))
        click_option_by_text(cdp_a, "Budi Santoso")
        click_option_by_text(cdp_a, "Sinta Dewi")
        selected = cdp_a.eval(
            """(() => [...document.querySelectorAll('[data-testid="assignee-option"]')]
                .filter(o => o.getAttribute('aria-selected') === 'true').length)()"""
        )
        assert selected == 2, f"Expected 2 selected PIC options, got {selected}"
        cdp_a.click_selector('[data-testid="detail-save-task"]')
        wait_until("A: detail dialog closed", lambda: cdp_a.eval("document.getElementById('task-title') === null"))

        stack_title = "Budi Santoso, Sinta Dewi"
        wait_until(
            "A card shows stacked 2-PIC avatars",
            lambda: cdp_a.eval(
                f"""(() => {{
                    const card = document.querySelector('div[aria-label="Task: Ekspedisi Timur"]');
                    const stack = card?.querySelector('span[title={json.dumps(stack_title)}]');
                    return stack ? stack.querySelectorAll('.rounded-full').length >= 2 : false;
                }})()"""
            ),
            timeout=10,
        )
        wait_until(
            "B card shows stacked 2-PIC avatars (live sync)",
            lambda: cdp_b.eval(
                f"""(() => {{
                    const card = document.querySelector('div[aria-label="Task: Ekspedisi Timur"]');
                    return Boolean(card?.querySelector('span[title={json.dumps(stack_title)}]'));
                }})()"""
            ),
            timeout=10,
        )
        b_claim_btn = cdp_b.eval(
            """(() => {
                const card = document.querySelector('div[aria-label="Task: Ekspedisi Timur"]');
                return Boolean(card?.querySelector('[data-testid="card-claim-button"]'));
            })()"""
        )
        assert not b_claim_btn, "Staff must NOT see claim button on a multi-PIC task"
        print("   OK: 2 PICs on one card, stacked avatars synced; no claim button on claimed task")

        # ---------- Feature 3: claim unassigned task ----------
        print("7. FEATURE: Ambil Task (claim) with visible proof...")
        create_task_ui(cdp_a, "Task Lapangan Pantai")
        wait_until("B sees unassigned task", lambda: card_exists(cdp_b, "Task Lapangan Pantai"))

        def b_claim_button():
            return cdp_b.eval(
                """(() => {
                    const card = document.querySelector('div[aria-label="Task: Task Lapangan Pantai"]');
                    const btn = card?.querySelector('[data-testid="card-claim-button"]');
                    if (!btn) return null;
                    const r = btn.getBoundingClientRect();
                    if (r.width <= 0) return null;
                    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
                })()"""
            )

        rect = wait_until("B: claim button visible", b_claim_button)
        cdp_b.click_point(rect["x"], rect["y"])
        wait_until(
            "B card shows claim badge (Diambil oleh Sinta Dewi)",
            lambda: (card_claim_badge_title(cdp_b, "Task Lapangan Pantai") or "").startswith("Diambil oleh Sinta Dewi"),
            timeout=10,
        )
        wait_until(
            "A sees the claim via live sync",
            lambda: (card_claim_badge_title(cdp_a, "Task Lapangan Pantai") or "").startswith("Diambil oleh Sinta Dewi"),
            timeout=10,
        )
        # A opens detail: claim proof banner with claimer + time
        cdp_a.click_selector('div[aria-label="Task: Task Lapangan Pantai"]')
        wait_until("A: detail dialog open", lambda: cdp_a.eval("document.getElementById('task-title')?.value === 'Task Lapangan Pantai'"))
        wait_until(
            "A detail shows claim proof (claimer + relative time)",
            lambda: "Diambil oleh Sinta Dewi" in (cdp_a.eval("document.querySelector('[data-testid=\"detail-claim-badge\"]')?.innerText") or ""),
        )
        cdp_a.screenshot("03-claim-proof-detail.png")
        cdp_a.eval("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 'esc'")
        time.sleep(0.4)
        print("   OK: first claimant wins, proof badge visible on both clients")

        # ---------- Feature 4: unread chat indicator ----------
        print("8. FEATURE: Unread chat indicator on the chat icon...")
        assert cdp_a.eval("document.querySelector('[data-testid=\"unread-chat-badge\"]') === null"), "No unread badge expected initially"
        # B opens panel (chat default tab) and sends a message.
        # v1.4.0 guard: a lingering bottom-right toast can swallow the coordinate click
        # on the send button — verify delivery via HTTP and retry with a JS click.
        cdp_b.click_selector('[data-testid="toggle-collab-panel"]')
        wait_until("B: chat input visible", lambda: cdp_b.eval("document.querySelector('[data-testid=\"chat-input\"]') !== null"))
        cdp_b.fill_input('[data-testid="chat-input"]', "Halo tim, perhatian dong!")
        cdp_b.click_selector('[data-testid="chat-send-button"]')
        token_b = stored_session(WORK / "inst-b")["token"]
        _gid_b = ((http_status(f"{server_url}/groups", token=token_b)[1] or {}).get("groups") or [{}])[0].get("id")
        for attempt in range(3):
            try:
                wait_until(
                    "B chat message reaches server",
                    lambda: any(
                        "Halo tim" in (m.get("text") or "")
                        for m in ((http_status(f"{server_url}/groups/{_gid_b}/messages", token=token_b)[1] or {}).get("messages") or [])
                    ),
                    timeout=6,
                )
                break
            except AssertionError:
                print(f"   DIAG chat attempt {attempt}: toasts={cdp_b.eval("[...document.querySelectorAll('[data-sonner-toast]')].map(e => e.innerText.slice(0, 80))")}")
                cdp_b.eval(
                    """(() => {
                        const el = document.querySelector('[data-testid="chat-input"]');
                        if (!el) return;
                        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                        el.focus();
                        setter.call(el, 'Halo tim, perhatian dong!');
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        document.querySelector('[data-testid="chat-send-button"]')?.click();
                    })()"""
                )
        wait_until(
            "A unread badge appears with count 1",
            lambda: cdp_a.eval("document.querySelector('[data-testid=\"unread-chat-badge\"]')?.textContent") == "1",
            timeout=10,
        )
        cdp_a.screenshot("04-unread-badge.png")
        # A opens the panel -> chat tab -> badge clears
        cdp_a.click_selector('[data-testid="toggle-collab-panel"]')
        wait_until(
            "A unread badge cleared after opening chat",
            lambda: cdp_a.eval("document.querySelector('[data-testid=\"unread-chat-badge\"]') === null"),
            timeout=8,
        )
        assert "Halo tim, perhatian dong!" in (cdp_a.eval("document.querySelector('[data-testid=\"chat-messages-list\"]')?.innerText") or "")
        print("   OK: badge 1 on incoming message, cleared when chat opened")

        # ---------- Feature 6: group performance statistics ----------
        print("9. FEATURE: Group performance statistics tab...")
        cdp_a.click_selector('[data-testid="panel-tab-stats"]')
        wait_until("A: stats panel visible", lambda: cdp_a.eval("document.querySelector('[data-testid=\"stats-panel\"]') !== null"))
        total = int(cdp_a.eval("document.querySelector('[data-testid=\"stats-total\"] p')?.textContent.trim()") or 0)
        done = cdp_a.eval("document.querySelector('[data-testid=\"stats-done\"]') !== null")
        overdue = cdp_a.eval("document.querySelector('[data-testid=\"stats-overdue\"]') !== null")
        member_rows = cdp_a.eval("document.querySelectorAll('[data-testid=\"stats-member-row\"]').length")
        assert total >= 2, f"Expected >= 2 total tasks in stats, got {total}"
        assert done and overdue, "Stats cells missing"
        assert member_rows >= 2, f"Expected >= 2 member rows, got {member_rows}"
        member_text = cdp_a.eval("document.querySelector('[data-testid=\"stats-panel\"]')?.innerText") or ""
        assert "Sinta Dewi" in member_text and "Budi Santoso" in member_text, f"Member names missing in stats: {member_text[:200]!r}"
        assert "selesai" in member_text.lower(), "Member completion counts missing"
        cdp_a.screenshot("05-stats-panel.png")
        print(f"   OK: stats tab shows total={total}, {member_rows} member rows with per-member progress")

        # ---------- Feature 5: credit footer ----------
        print("10. FEATURE: Credit footer in Settings...")
        cdp_a.click_selector('[data-testid="open-settings-button"]')
        wait_until("A: settings dialog", lambda: cdp_a.eval("document.querySelector('[data-testid=\"credit-footer\"]') !== null"))
        credit = cdp_a.eval("document.querySelector('[data-testid=\"credit-footer\"]')?.innerText") or ""
        assert "© 2026 FishFlow" in credit and "dikkyzzz" in credit, f"Credit text unexpected: {credit!r}"
        gh = cdp_a.eval("document.querySelector('[data-testid=\"credit-footer\"] a[href=\"https://github.com/dikkyzzz\"]') !== null")
        assert gh, "GitHub link missing in credit footer"
        cdp_a.screenshot("06-credit-footer.png")
        # Close via a real Escape key event + verify: a raw text search for the close
        # button can hit a hidden footer button and silently no-op, leaving the
        # dialog overlay to swallow every later coordinate click.
        press_escape(cdp_a)
        wait_until(
            "A: settings dialog closed",
            lambda: cdp_a.eval("document.querySelector('[data-testid=\"credit-footer\"]') === null"),
        )
        print("   OK: '© 2026 FishFlow — dibuat oleh dikkyzzz' + GitHub link in Settings")

        # ---------- Server-side multi-PIC + claim truth ----------
        print("11. Server board state: multi-PIC + claim metadata stamped by server...")
        session_a = stored_session(WORK / "inst-a")
        code, board = http_status(f"{server_url}/groups", token=session_a["token"])
        assert code == 200
        group_id = board["groups"][0]["id"]
        code, board_state = http_status(f"{server_url}/groups/{group_id}/board", token=session_a["token"])
        assert code == 200
        tasks = {t["id"]: t for t in board_state["tasks"]}
        ekspedisi = next(t for t in tasks.values() if t["title"] == "Ekspedisi Timur")
        lapangan = next(t for t in tasks.values() if t["title"] == "Task Lapangan Pantai")
        assert len(ekspedisi.get("assigneeIds", [])) == 2, f"Server must store 2 PICs: {ekspedisi.get('assigneeIds')}"
        assert ekspedisi.get("assigneeId") == ekspedisi["assignees"][0]["id"], "Legacy mirror must equal first PIC"
        assert lapangan.get("claimedById"), "Server must stamp claimedById"
        assert lapangan.get("assigneeId") == lapangan.get("claimedById"), "Claimer becomes the PIC"
        assert lapangan.get("claimedAt"), "Server must stamp claimedAt"
        print("   OK: server stores 2 PICs + claim proof metadata (claimedById/Name/At)")

        # ---------- Feature 7: motif decoration ----------
        print("12. FEATURE: Brand motif on board background and cards...")
        # Close the collaboration panel first: below 820px width it becomes an absolute
        # overlay that would cover the TitleBar buttons (incl. theme toggle) at 560x420.
        if cdp_a.eval("document.querySelector('[data-testid=\"chat-input\"]') !== null"):
            cdp_a.click_selector('[data-testid="toggle-collab-panel"]')
            time.sleep(0.4)
        # The WebView may inherit the OS dark preference — normalize to light first
        # so both variants can be asserted deterministically. Theme is switched through
        # the Settings dialog; a stale overlay otherwise swallows TitleBar coordinate clicks.
        if cdp_a.eval("document.documentElement.classList.contains('dark')"):
            set_theme_via_settings(cdp_a, "Terang")
        assert not cdp_a.eval("document.documentElement.classList.contains('dark')"), "Could not normalize to light theme"
        bg = cdp_a.eval("getComputedStyle(document.querySelector('main.fishflow-motif-bg')).backgroundImage") or ""
        assert "svg+xml" in bg, f"Board background motif missing: {bg[:120]!r}"
        card_after = cdp_a.eval(
            "getComputedStyle(document.querySelector('.card-motif'), '::after').backgroundImage"
        ) or ""
        assert "svg+xml" in card_after, f"Card corner motif missing: {card_after[:120]!r}"

        # 560x420 readability check in dark. Switch theme through the Settings dialog
        # first (TitleBar coordinate clicks are unreliable at veryNarrow width), then resize.
        set_theme_via_settings(cdp_a, "Gelap")
        assert cdp_a.eval("document.documentElement.classList.contains('dark')"), "Theme did not switch to dark"
        cdp_a.eval(
            "window.__TAURI_INTERNALS__.invoke('plugin:window|set_size', { label: 'main', value: { Logical: { width: 560, height: 420 } } })",
            await_promise=True,
        )
        time.sleep(0.6)
        dark_bg = cdp_a.eval("getComputedStyle(document.querySelector('main.fishflow-motif-bg')).backgroundImage") or ""
        assert "%2338bdf8" in dark_bg or "38bdf8" in dark_bg, "Dark motif variant missing"
        title_visible = cdp_a.eval(
            """(() => {
                const el = [...document.querySelectorAll('p')].find(p => p.textContent.trim() === 'Ekspedisi Timur');
                if (!el) return false;
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
            })()"""
        )
        assert title_visible, "Card titles must remain readable at 560x420"
        cdp_a.screenshot("07-motif-dark-560x420.png")
        print("   OK: fish/wave motif present (light + dark variants), titles readable at 560x420")

        # ---------- v1.4.1: description/deadline gating + offline chat badge ----------
        print("13. v1.4.1: staff cannot edit catatan or Jam Deadline of other people's tasks...")
        cdp_a.eval(
            "window.__TAURI_INTERNALS__.invoke('plugin:window|set_size', { label: 'main', value: { Logical: { width: 1000, height: 700 } } })",
            await_promise=True,
        )
        time.sleep(0.5)
        if cdp_a.eval("document.documentElement.classList.contains('dark')"):
            set_theme_via_settings(cdp_a, "Terang")

        token_b2 = stored_session(WORK / "inst-b")["token"]
        # 13a. HTTP: staff cannot change the description (catatan) of an owner-created task...
        code_desc = http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=token_b2,
            method="POST",
            body={"op": "task.update", "payload": {"id": ekspedisi["id"], "patch": {"description": "dicuri staf"}}},
        )[0]
        assert code_desc == 403, f"Staff must NOT edit catatan of someone else's task (got {code_desc})"
        # ...and still cannot change the title, even on a task they created themselves.
        # 13b. Staff creates her own task -> she IS the creator -> description edits allowed.
        own_task = {
            "id": "v141-sinta-own",
            "title": "Catatan Sinta Sendiri",
            "description": "",
            "status": "todo",
            "priority": "medium",
            "deadline": None,
            "position": "a7",
            "createdAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-01T00:00:00.000Z",
        }
        code_create = http_status(
            f"{server_url}/groups/{group_id}/ops", token=token_b2, method="POST",
            body={"op": "task.create", "payload": {"task": own_task}},
        )[0]
        assert code_create == 200, f"Staff should create a task (got {code_create})"
        code_title_own = http_status(
            f"{server_url}/groups/{group_id}/ops", token=token_b2, method="POST",
            body={"op": "task.update", "payload": {"id": "v141-sinta-own", "patch": {"title": "ganti judul"}}},
        )[0]
        assert code_title_own == 403, f"Staff must NOT edit titles even on own tasks (got {code_title_own})"
        code_own_desc = http_status(
            f"{server_url}/groups/{group_id}/ops", token=token_b2, method="POST",
            body={"op": "task.update", "payload": {"id": "v141-sinta-own", "patch": {"description": "Catatan dari pembuat task"}}},
        )[0]
        assert code_own_desc == 200, f"Creator (staff) must be able to edit own catatan (got {code_own_desc})"
        code_deadline = http_status(
            f"{server_url}/groups/{group_id}/ops", token=token_b2, method="POST",
            body={"op": "task.update", "payload": {"id": "v141-sinta-own", "patch": {"deadline": "2026-12-31T08:00"}}},
        )[0]
        assert code_deadline == 403, f"Staff must NOT change deadline (incl. Jam) (got {code_deadline})"
        print("   OK: HTTP catatan rules (creator-only) + deadline lock enforced by server")

        # 13c. UI: staff edit dialog locks catatan + the whole deadline row (Jam included)
        cdp_b.click_selector('div[aria-label="Task: Ekspedisi Timur"]')
        wait_until("B: edit dialog open", lambda: cdp_b.eval("document.getElementById('task-title')?.value === 'Ekspedisi Timur'"))
        assert cdp_b.eval("document.getElementById('task-description')?.disabled === true"), "Catatan must be locked for staff on others' tasks"
        assert cdp_b.eval("document.querySelector('input[aria-label=\"Tanggal tenggat\"]')?.disabled === true"), "Deadline date must be locked for staff"
        assert cdp_b.eval("document.querySelector('input[aria-label=\"Jam tenggat\"]')?.disabled === true"), "Jam tenggat must be locked for staff (v1.4.1 fix)"
        assert cdp_b.eval("document.querySelector('[data-testid=\"deadline-period-picker\"]') === null"), "Pagi/Sore picker must be hidden for staff"
        cdp_b.screenshot("08-v141-staff-locked-fields.png")
        press_escape(cdp_b)
        wait_until("B: edit dialog closed", lambda: cdp_b.eval("document.getElementById('task-title') === null"))

        # 13d. UI: on her OWN task the staff CAN type catatan (deadline stays locked)
        cdp_b.click_selector('div[aria-label="Task: Catatan Sinta Sendiri"]')
        wait_until("B: own-task dialog open", lambda: cdp_b.eval("document.getElementById('task-title')?.value === 'Catatan Sinta Sendiri'"))
        assert cdp_b.eval("document.getElementById('task-description')?.disabled === false"), "Creator (staff) must be able to edit own catatan"
        assert cdp_b.eval("document.querySelector('input[aria-label=\"Jam tenggat\"]')?.disabled === true"), "Jam tenggat stays locked for staff"
        press_escape(cdp_b)
        wait_until("B: own-task dialog closed", lambda: cdp_b.eval("document.getElementById('task-title') === null"))
        print("   OK: UI locks catatan+Jam for staff, unlocks catatan for the creator")

        # 13e. Chat badge must appear from HISTORY after a restart (offline messages count)
        print("14. v1.4.1: chat unread badge survives restart (offline messages counted)...")
        cdp_b.eval("setTimeout(() => window.__TAURI_INTERNALS__.invoke('quit_app'), 50); 'ok'")
        deadline_quit = time.time() + 15
        while time.time() < deadline_quit and proc_b.poll() is None:
            time.sleep(0.3)
        assert proc_b.poll() is not None, "Instance B did not quit cleanly"

        # A's panel may still be open on the stats tab (step 9) — normalize: open it
        # if closed, then switch to the chat tab before sending.
        if cdp_a.eval("document.querySelector('[data-testid=\"collab-panel\"]') === null"):
            cdp_a.click_selector('[data-testid="toggle-collab-panel"]')
            wait_until("A: collab panel visible", lambda: cdp_a.eval("document.querySelector('[data-testid=\"collab-panel\"]') !== null"))
        cdp_a.click_selector('[data-testid="panel-tab-chat"]')
        wait_until("A: chat input visible", lambda: cdp_a.eval("document.querySelector('[data-testid=\"chat-input\"]') !== null"))
        cdp_a.fill_input('[data-testid="chat-input"]', "Pesan saat Sinta offline!")
        cdp_a.click_selector('[data-testid="chat-send-button"]')
        token_a3 = stored_session(WORK / "inst-a")["token"]
        wait_until(
            "A offline message reaches server",
            lambda: any(
                "Pesan saat Sinta offline" in (m.get("text") or "")
                for m in ((http_status(f"{server_url}/groups/{group_id}/messages", token=token_a3)[1] or {}).get("messages") or [])
            ),
            timeout=10,
        )

        proc_b, cdp_b = launch_app(WORK / "inst-b", port_b, f"{mock_base}/authorize/sinta", "Sinta(B2)")
        wait_until(
            "B2 back on cloud group",
            lambda: "Tim Statistik Laut" in (cdp_b.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
            timeout=25,
        )
        badge = wait_until(
            "B2 unread badge appears from history without opening the panel",
            lambda: cdp_b.eval("document.querySelector('[data-testid=\"unread-chat-badge\"]')?.textContent"),
            timeout=15,
        )
        assert badge == "1", f"Expected offline unread badge '1', got {badge!r}"
        cdp_b.screenshot("09-v141-offline-unread-badge.png")
        print("   OK: message sent while B was closed shows unread badge '1' after relaunch")

        print("\nALL v1.4.0/v1.4.1 FEATURE E2E CHECKS PASSED!")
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
        # Do NOT taskkill /IM fishflow.exe — a user's own FishFlow may be running.


if __name__ == "__main__":
    run()
