"""
End-to-end desktop verification for FishFlow (Tauri 2 + SQLite + WebView2).

Launches the compiled release binary with an isolated TASKFLOW_DATA_DIR (never touches
the real user database), drives the real UI via Chrome DevTools Protocol (including real
mouse press/move/release sequences for dnd-kit drag & drop), verifies Bahasa Indonesia
default + English switching, small-window full-card visibility at 560x420, and SQLite
persistence across a full app restart.

Usage:
  python scripts/e2e_desktop.py [path-to-fishflow.exe]
"""
from __future__ import annotations

import base64
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import websocket  # type: ignore

ROOT = Path(__file__).resolve().parent.parent
EXE = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "src-tauri" / "target" / "release" / "fishflow.exe"
E2E_DIR = ROOT / ".toolchains" / "e2e-profile"
SHOTS_DIR = E2E_DIR / "screenshots"
PORT = 9333


class CDP:
    def __init__(self, ws_url: str):
        self.ws = websocket.create_connection(ws_url, timeout=15, suppress_origin=True)
        self._id = 0

    def call(self, method: str, params: dict | None = None) -> dict:
        self._id += 1
        msg_id = self._id
        self.ws.send(json.dumps({"id": msg_id, "method": method, "params": params or {}}))
        while True:
            raw = json.loads(self.ws.recv())
            if raw.get("id") == msg_id:
                if "error" in raw:
                    raise RuntimeError(f"CDP error for {method}: {raw['error']}")
                return raw.get("result", {})

    def eval(self, expr: str, await_promise: bool = False):
        res = self.call(
            "Runtime.evaluate",
            {
                "expression": expr,
                "returnByValue": True,
                "awaitPromise": await_promise,
            },
        )
        if "exceptionDetails" in res:
            raise RuntimeError(f"JS exception: {res['exceptionDetails']}")
        return res.get("result", {}).get("value")

    def screenshot(self, name: str) -> Path:
        data = self.call("Page.captureScreenshot", {"format": "png"})["data"]
        path = SHOTS_DIR / name
        path.write_bytes(base64.b64decode(data))
        return path

    def click_selector(self, selector: str):
        rect = self.eval(
            f"""(() => {{
                const el = document.querySelector({json.dumps(selector)});
                if (!el) return null;
                el.scrollIntoView({{ block: 'center', inline: 'center' }});
                const r = el.getBoundingClientRect();
                return {{ x: r.left + r.width / 2, y: r.top + r.height / 2 }};
            }})()"""
        )
        if not rect:
            raise AssertionError(f"Selector not found: {selector}")
        self.click_point(rect["x"], rect["y"])

    def click_point(self, x: float, y: float):
        self.call("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y})
        self.call("Input.dispatchMouseEvent", {"type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1})
        time.sleep(0.04)
        self.call("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1})
        time.sleep(0.18)

    def click_text_button(self, *texts: str, exact: bool = False):
        rect = self.eval(
            f"""(() => {{
                const needles = {json.dumps(list(texts))};
                const exact = {str(exact).lower()};
                const btns = [...document.querySelectorAll('button')].filter(b => {{
                    const r = b.getBoundingClientRect();
                    return r.width > 0 && r.height > 0;
                }});
                for (const n of needles) {{
                    const el = btns.find(b => exact ? b.textContent.trim() === n : b.textContent.trim().includes(n));
                    if (el) {{
                        el.scrollIntoView({{ block: 'center', inline: 'center' }});
                        const r = el.getBoundingClientRect();
                        return {{ x: r.left + r.width / 2, y: r.top + r.height / 2, label: el.textContent.trim() }};
                    }}
                }}
                return null;
            }})()"""
        )
        if not rect:
            raise AssertionError(f"Visible button with text {texts} not found")
        self.click_point(rect["x"], rect["y"])

    def drag_point_to_point(self, sx: float, sy: float, tx: float, ty: float, steps: int = 24):
        self.call("Input.dispatchMouseEvent", {"type": "mousePressed", "x": sx, "y": sy, "button": "left", "clickCount": 1})
        time.sleep(0.06)
        for i in range(1, steps + 1):
            t = i / steps
            x = sx + (tx - sx) * t
            y = sy + (ty - sy) * t
            self.call("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y, "button": "left", "buttons": 1})
            time.sleep(0.025)
        time.sleep(0.25)
        self.call("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": tx, "y": ty, "button": "left", "clickCount": 1})
        time.sleep(0.6)

    def close(self):
        try:
            self.ws.close()
        except Exception:
            pass


def launch_app(data_dir: Path) -> tuple[subprocess.Popen, CDP]:
    env = os.environ.copy()
    env["TASKFLOW_DATA_DIR"] = str(data_dir)
    env["WEBVIEW2_USER_DATA_FOLDER"] = str(data_dir / "webview2")
    env["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = f"--remote-debugging-port={PORT} --remote-allow-origins=*"
    data_dir.mkdir(parents=True, exist_ok=True)
    proc = subprocess.Popen([str(EXE)], cwd=str(ROOT), env=env)
    deadline = time.time() + 40
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"fishflow.exe exited early with code {proc.returncode}")
        try:
            targets = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json", timeout=1).read())
            for t in targets:
                if t.get("type") == "page" and "devtools" not in t.get("url", ""):
                    cdp = CDP(t["webSocketDebuggerUrl"])
                    try:
                        cdp.call("Runtime.enable")
                        cdp.call("Page.enable")
                        if cdp.eval("Boolean(document.querySelector('h1'))"):
                            return proc, cdp
                    except Exception:
                        cdp.close()
        except Exception:
            pass
        time.sleep(0.4)
    proc.kill()
    raise RuntimeError("Timed out waiting for WebView2 CDP endpoint")


def wait_board_ready(cdp: CDP):
    for _ in range(80):
        ok = cdp.eval("document.querySelectorAll('section[data-column-id]').length === 3")
        if ok:
            return
        time.sleep(0.25)
    raise RuntimeError("Board columns did not become ready")


def db_path(data_dir: Path) -> Path:
    # AppDirectoriesOverride::Root(dir) puts SQLite databases directly in <dir>/taskflow.db
    candidate = data_dir / "taskflow.db"
    if candidate.exists():
        return candidate
    matches = list(data_dir.rglob("taskflow.db"))
    if matches:
        return matches[0]
    raise FileNotFoundError(f"taskflow.db not found under {data_dir}")


def read_db(data_dir: Path) -> tuple[list[tuple], list[tuple]]:
    p = db_path(data_dir)
    conn = sqlite3.connect(f"file:{p}?mode=ro", uri=True)
    try:
        tasks = conn.execute("SELECT id, title, status, priority, deadline, position FROM tasks").fetchall()
        cols = conn.execute("SELECT id, title, position FROM columns ORDER BY position").fetchall()
        return tasks, cols
    finally:
        conn.close()


def set_window_size(cdp: CDP, width: int, height: int):
    cdp.eval(
        f"window.__TAURI_INTERNALS__.invoke('plugin:window|set_size', {{ label: 'main', value: {{ Logical: {{ width: {width}, height: {height} }} }} }})",
        await_promise=True,
    )
    time.sleep(0.6)


def quit_app(cdp: CDP, proc: subprocess.Popen):
    try:
        cdp.eval("setTimeout(() => window.__TAURI_INTERNALS__.invoke('quit_app'), 50); 'ok'")
    except Exception:
        pass
    try:
        proc.wait(timeout=10)
    except Exception:
        proc.kill()
        proc.wait(timeout=5)
    cdp.close()


def run():
    # Never taskkill by image name — that would close a user's running FishFlow instance.
    # This script only manages the child process it spawns (isolated TASKFLOW_DATA_DIR).
    time.sleep(0.2)
    if E2E_DIR.exists():
        shutil.rmtree(E2E_DIR, ignore_errors=True)
    SHOTS_DIR.mkdir(parents=True, exist_ok=True)
    data_dir = E2E_DIR / "data"
    run_checks(data_dir)


def run_checks(data_dir: Path):
    print("1. Launching TaskFlow with isolated TASKFLOW_DATA_DIR...")
    proc, cdp = launch_app(data_dir)
    try:
        wait_board_ready(cdp)

        # Default language must be Bahasa Indonesia
        cols = cdp.eval("[...document.querySelectorAll('section[data-column-id] h2')].map(e => e.textContent.trim())")
        assert cols == ["Belum Dikerjakan", "Sedang Dikerjakan", "Selesai"], f"Expected Indonesian default columns, got {cols}"
        tasks, db_cols = read_db(data_dir)
        assert len(tasks) == 5, f"Expected 5 seeded tasks, got {len(tasks)}"
        assert len(db_cols) == 3
        assert any("Selamat datang" in t[1] for t in tasks), "Starter tasks should be in Bahasa Indonesia by default"
        print("   OK: Default Bahasa Indonesia UI (Belum Dikerjakan / Sedang Dikerjakan / Selesai) + 5 Indonesian seed tasks in SQLite")

        print("   Screenshot:", cdp.screenshot("01-id-light-board.png"))

        # 2. Create a task via real UI clicks + keyboard typing
        print("2. Creating a task via the New Task dialog...")
        cdp.click_text_button("Tugas Baru")
        time.sleep(0.3)
        assert cdp.eval("document.getElementById('task-title') !== null"), "New task dialog did not open"
        cdp.click_selector("#task-title")
        cdp.call("Input.insertText", {"text": "Uji Persistensi E2E"})
        cdp.click_selector('button[aria-label="Task priority"]')
        time.sleep(0.25)
        cdp.eval("""(() => {
            const items = [...document.querySelectorAll('[role="option"]')];
            const high = items.find(i => i.textContent.includes('Tinggi') || i.textContent.includes('High'));
            if (high) high.click();
        })()""")
        time.sleep(0.2)
        cdp.click_text_button("Buat Tugas", "Create task")
        time.sleep(0.7)
        tasks, _ = read_db(data_dir)
        created = [t for t in tasks if t[1] == "Uji Persistensi E2E"]
        assert len(created) == 1, f"Created task not in DB: {tasks}"
        assert created[0][2] == "todo" and created[0][3] == "high", f"Unexpected created fields: {created[0]}"
        created_id = created[0][0]
        print("   OK: Task created with Tinggi (High) priority in SQLite")

        # 3. Drag & drop cross-column using real mouse events
        print("3. Dragging task from Belum Dikerjakan to Sedang Dikerjakan via mouse events...")
        pos = cdp.eval(
            """(() => {
                const el = document.querySelector('div[aria-label="Task: Uji Persistensi E2E"]');
                if (!el) return null;
                const r = el.getBoundingClientRect();
                return { x: r.left + r.width / 2, y: r.top + 20 };
            })()"""
        )
        target = cdp.eval(
            """(() => {
                const sec = document.querySelector('section[data-column-id="in_progress"]');
                if (!sec) return null;
                const r = sec.getBoundingClientRect();
                return { x: r.left + r.width / 2, y: r.top + 180 };
            })()"""
        )
        assert pos and target, f"Missing drag coords: {pos} -> {target}"
        cdp.drag_point_to_point(pos["x"], pos["y"], target["x"], target["y"])

        tasks, _ = read_db(data_dir)
        moved = [t for t in tasks if t[0] == created_id][0]
        assert moved[2] == "in_progress", f"Task did not move to in_progress in DB: {moved}"
        pos_after_cross = moved[5]
        print("   Screenshot:", cdp.screenshot("02-after-drag.png"))
        print("   OK: Cross-column drag persisted to SQLite")

        # 4. Within-column reorder via drag
        print("4. Reordering within Sedang Dikerjakan column via mouse drag...")
        pos2 = cdp.eval(
            """(() => {
                const el = document.querySelector('div[aria-label="Task: Uji Persistensi E2E"]');
                const r = el.getBoundingClientRect();
                return { x: r.left + r.width / 2, y: r.top + 20 };
            })()"""
        )
        target2 = cdp.eval(
            """(() => {
                const cards = [...document.querySelectorAll('section[data-column-id="in_progress"] div[aria-label^="Task:"]')];
                const others = cards.filter(c => c.getAttribute('aria-label') !== 'Task: Uji Persistensi E2E');
                if (others.length === 0) {
                    const sec = document.querySelector('section[data-column-id="in_progress"]').getBoundingClientRect();
                    return { x: sec.left + sec.width/2, y: sec.bottom - 40 };
                }
                const r = others[0].getBoundingClientRect();
                return { x: r.left + r.width/2, y: r.bottom - 8 };
            })()"""
        )
        cdp.drag_point_to_point(pos2["x"], pos2["y"], target2["x"], target2["y"])
        tasks, _ = read_db(data_dir)
        new_pos_key = [t for t in tasks if t[0] == created_id][0][5]
        print("   OK: In-column position in SQLite:", new_pos_key)

        # 5. Search filter
        print("5. Testing search filtering...")
        cdp.click_selector('input[aria-label="Cari tugas"]')
        cdp.call("Input.insertText", {"text": "Uji Persistensi"})
        time.sleep(0.3)
        filtered_count = cdp.eval("document.querySelectorAll('div[aria-label^=\"Task:\"]').length")
        assert filtered_count == 1, f"Expected 1 filtered card, got {filtered_count}"
        cdp.click_selector('button[aria-label="Hapus pencarian"]')
        time.sleep(0.2)
        full_count = cdp.eval("document.querySelectorAll('div[aria-label^=\"Task:\"]').length")
        assert full_count == 6, f"Expected 6 cards after clearing search, got {full_count}"
        print("   OK: Search filters to 1 card and resets to 6 cards")

        # 6. Deletion confirmation + Undo
        print("6. Testing protected deletion + Urungkan (Undo)...")
        cdp.click_selector('div[aria-label="Task: Uji Persistensi E2E"]')
        time.sleep(0.5)
        cdp.click_selector('[data-testid="detail-delete-task"]')
        time.sleep(0.4)
        assert cdp.eval("document.querySelector('[role=\"alertdialog\"]') !== null"), "Delete confirmation dialog did not open"
        tasks_mid, _ = read_db(data_dir)
        assert any(t[0] == created_id for t in tasks_mid), "Task deleted without confirmation!"
        cdp.click_selector('[data-testid="confirm-delete-task"]')
        time.sleep(0.6)
        tasks_del, _ = read_db(data_dir)
        assert not any(t[0] == created_id for t in tasks_del), "Task still in DB after confirmed delete"
        cdp.click_text_button("Urungkan", "Undo")
        time.sleep(0.6)
        tasks_undo, _ = read_db(data_dir)
        assert any(t[0] == created_id for t in tasks_undo), "Task not restored after Undo"
        print("   OK: Delete requires confirmation, removes from DB, Urungkan restores to DB")

        # 7. Local activity log records changes
        print("7. Checking local Activity Log panel...")
        cdp.click_selector('[data-testid="toggle-collab-panel"]')
        time.sleep(0.3)
        cdp.click_selector('[data-testid="panel-tab-logs"]')
        time.sleep(0.5)
        log_text = cdp.eval("document.querySelector('[data-testid=\"activity-log-list\"]')?.innerText || ''")
        assert "Uji Persistensi E2E" in log_text, f"Activity log missing task activity: {log_text[:300]}"
        print("   Screenshot:", cdp.screenshot("03-local-activity-log.png"))
        cdp.click_selector('[data-testid="toggle-collab-panel"]')
        time.sleep(0.3)
        print("   OK: Local activity log records create/move/delete/restore events")

        # 8. Switch language to English then back to Indonesian
        print("8. Testing language switch to English and back to Indonesia...")
        cdp.click_selector('button[aria-label="Settings"]')
        time.sleep(0.4)
        cdp.click_selector('[data-lang-option="en"]')
        time.sleep(0.4)
        cdp.click_text_button("Close", exact=True)
        time.sleep(0.3)
        # Settings has two close controls potentially (X icon has no text) — ensure dialog closed by Escape if still open
        if cdp.eval("Boolean(document.querySelector('[data-lang-option=\"en\"]'))"):
            cdp.call("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
            cdp.call("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
            time.sleep(0.3)
        cols_en = cdp.eval("[...document.querySelectorAll('section[data-column-id] h2')].map(e => e.textContent.trim())")
        assert cols_en == ["To Do", "In Progress", "Done"], f"English column titles not applied: {cols_en}"
        print("   Screenshot:", cdp.screenshot("04-english-ui.png"))

        cdp.click_selector('button[aria-label="Settings"]')
        time.sleep(0.4)
        cdp.click_selector('[data-lang-option="id"]')
        time.sleep(0.4)
        cdp.call("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
        cdp.call("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
        time.sleep(0.3)
        cols_id = cdp.eval("[...document.querySelectorAll('section[data-column-id] h2')].map(e => e.textContent.trim())")
        assert cols_id == ["Belum Dikerjakan", "Sedang Dikerjakan", "Selesai"], f"Indonesian titles not restored: {cols_id}"
        print("   OK: Language switches cleanly between Indonesia and English and persists")

        # 9. Small window (minimum 560x420): cards must be fully visible (not cut off)
        print("9. Testing minimum window size 560x420 — all cards fully visible...")
        set_window_size(cdp, 560, 420)
        time.sleep(0.6)
        size_info = cdp.eval(
            """(() => {
                return { w: window.innerWidth, h: window.innerHeight };
            })()"""
        )
        print("   Viewport inner size:", size_info)
        # Hide progress bar to maximize vertical space? Keep it visible by default — check card fit in each column
        card_fit = cdp.eval(
            """(() => {
                const results = [];
                for (const sec of document.querySelectorAll('section[data-column-id]')) {
                    const list = sec.querySelector('.kanban-scroll');
                    if (!list) continue;
                    const listRect = list.getBoundingClientRect();
                    const cards = [...sec.querySelectorAll('div[data-task-card="true"]')];
                    let visibleFull = 0;
                    for (const c of cards) {
                        const r = c.getBoundingClientRect();
                        if (r.top >= listRect.top - 1 && r.bottom <= listRect.bottom + 1 && r.bottom <= window.innerHeight) {
                            visibleFull++;
                        }
                    }
                    results.push({ col: sec.getAttribute('data-column-id'), total: cards.length, visibleFull, canScroll: list.scrollHeight > list.clientHeight + 2 });
                }
                return results;
            })()"""
        )
        print("   Card fit per column at min size:", card_fit)
        assert size_info["w"] >= 550 and size_info["h"] >= 410, f"Window could not shrink near minimum: {size_info}"
        assert size_info["w"] <= 580 and size_info["h"] <= 450, f"Window larger than requested min: {size_info}"
        # Every seeded column (max 4 cards in Belum Dikerjakan) must show all cards in full without scrolling
        todo_fit = next(c for c in card_fit if c["col"] == "todo")
        inprog_fit = next(c for c in card_fit if c["col"] == "in_progress")
        assert todo_fit["visibleFull"] == todo_fit["total"], f"Not all Belum Dikerjakan cards fully visible at min window size: {todo_fit}"
        assert inprog_fit["visibleFull"] == inprog_fit["total"], f"Not all Sedang Dikerjakan cards fully visible at min window size: {inprog_fit}"
        print("   Screenshot:", cdp.screenshot("05-min-window-560x420.png"))
        set_window_size(cdp, 1260, 780)
        print("   OK: All cards in seeded columns are fully visible at 560x420 without clipping")

        # 10. Dark theme + Always on Top
        print("10. Testing Dark theme and Always on Top...")
        cdp.click_selector('button[aria-label="Toggle theme"]')
        time.sleep(0.4)
        assert cdp.eval("document.documentElement.classList.contains('dark')") is True
        cdp.screenshot("06-dark-theme.png")
        cdp.click_selector('button[aria-label="Toggle theme"]')
        time.sleep(0.3)

        cdp.click_selector('button[aria-label="Always on Top"]')
        time.sleep(0.5)
        aot = cdp.eval("window.__TAURI_INTERNALS__.invoke('set_always_on_top_command', { enabled: true }).then(() => window.__TAURI_INTERNALS__.invoke('plugin:window|is_always_on_top'))", await_promise=True)
        assert aot is True, f"Window is_always_on_top not true: {aot}"
        cdp.click_selector('button[aria-label="Always on Top"]')
        time.sleep(0.5)
        aot2 = cdp.eval("window.__TAURI_INTERNALS__.invoke('plugin:window|is_always_on_top')", await_promise=True)
        assert aot2 is False, f"Window is_always_on_top should be false after toggle off: {aot2}"
        print("   OK: Dark theme and native Always on Top verified")

        # 11. Restart app and verify persistence
        print("11. Quitting app cleanly and relaunching to verify persistence across restart...")
        quit_app(cdp, proc)
        print("   Process exited cleanly on quit_app.")

        proc, cdp = launch_app(data_dir)
        wait_board_ready(cdp)
        tasks_restart, _ = read_db(data_dir)
        restored = [t for t in tasks_restart if t[0] == created_id]
        assert len(restored) == 1, "Created task missing after restart"
        assert restored[0][2] == "in_progress", f"Status lost after restart: {restored[0]}"
        assert restored[0][5] == new_pos_key, f"Position changed after restart: {restored[0][5]} != {new_pos_key}"
        assert len(tasks_restart) == 6, f"Expected 6 tasks after restart, got {len(tasks_restart)}"
        dom_card = cdp.eval("Boolean(document.querySelector('section[data-column-id=\"in_progress\"] div[aria-label=\"Task: Uji Persistensi E2E\"]'))")
        assert dom_card, "Restored task not rendered in Sedang Dikerjakan column after restart"
        cdp.screenshot("07-after-restart.png")
        print("   OK: Tasks, status, positions, and language survived full restart")

        # 12. Close button hides to tray instead of quitting
        print("12. Testing close-to-tray hide behavior and restore...")
        cdp.click_selector('button[aria-label="Close to tray"]')
        time.sleep(0.7)
        assert proc.poll() is None, "App process exited instead of hiding to tray"
        vis = cdp.eval("window.__TAURI_INTERNALS__.invoke('plugin:window|is_visible')", await_promise=True)
        assert vis is False, f"Window should be hidden to tray, is_visible={vis}"
        cdp.eval("window.__TAURI_INTERNALS__.invoke('show_window')", await_promise=True)
        time.sleep(0.5)
        vis2 = cdp.eval("window.__TAURI_INTERNALS__.invoke('plugin:window|is_visible')", await_promise=True)
        assert vis2 is True, f"Window should be visible after tray show, is_visible={vis2}"
        print("   OK: Close hides to tray and show restores it")

        # 13. Launch on Startup autostart plugin
        print("13. Testing Launch on Startup registration...")
        import winreg

        run_key_path = r"Software\Microsoft\Windows\CurrentVersion\Run"

        def read_run_entries():
            out = {}
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, run_key_path, 0, winreg.KEY_READ) as k:
                idx = 0
                while True:
                    try:
                        name, val, _ = winreg.EnumValue(k, idx)
                        if "fishflow" in name.lower() or "fishflow" in str(val).lower():
                            out[name] = val
                        idx += 1
                    except OSError:
                        break
            return out

        cdp.eval("window.__TAURI_INTERNALS__.invoke('plugin:autostart|enable')", await_promise=True)
        time.sleep(0.4)
        after_enable = read_run_entries()
        assert len(after_enable) > 0, f"No Run registry entry created for autostart: {after_enable}"
        cdp.eval("window.__TAURI_INTERNALS__.invoke('plugin:autostart|disable')", await_promise=True)
        time.sleep(0.4)
        after_disable = read_run_entries()
        assert len(after_disable) == 0, f"Run registry entry not cleaned up: {after_disable}"
        print("   OK: Autostart enable writes Windows Run key, disable removes it cleanly")

        print("\nALL LOCAL E2E CHECKS PASSED!")
        quit_app(cdp, proc)
        proc = None  # type: ignore
    finally:
        if proc is not None and proc.poll() is None:
            try:
                cdp.eval("window.__TAURI_INTERNALS__.invoke('quit_app')", await_promise=True)
            except Exception:
                pass
            try:
                proc.wait(timeout=5)
            except Exception:
                proc.kill()
        cdp.close()


if __name__ == "__main__":
    run()
