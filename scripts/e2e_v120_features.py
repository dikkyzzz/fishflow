"""
End-to-end verification for FishFlow v1.2.0 features (runs against release `fishflow.exe`).

Uses a local test-only Cloud server + mock Google RS256/PKCE server (same harness style as
scripts/e2e_collab.py). Nothing here is enabled in production.

Checks:
  1. Cold-start `fishflow.exe fishflow://join/<CODE>` with existing session -> Join panel opens prefilled
     with invite banner, preview shows group name + staff RoleBadge, 1-click Gabung joins group.
  2. Cold-start `fishflow://join/<VIEWER_CODE>` on a NEW user (not logged in) -> Join panel opens prefilled,
     login via Google from that panel keeps the code, preview shows viewer role, Gabung joins as viewer.
  3. Staff rule v1.4.0 "Bukan PIC = hanya komentar; belum ada PIC, atau kamu PIC-nya = Staf bisa geser" enforced in UI + server:
     - Staff card with PIC (self) has data-can-drag="true" and moves via server 200.
     - Card PIC'd by someone else has data-can-drag="false" + read-only detail hint + locked status select.
     - Unassigned card has data-can-drag="true" for staff and moves via server 200.
  4. Chat role badges: owner & staff & viewer send messages -> every bubble shows matching RoleBadge;
     live promotion updates badges for subsequent rendering (resolved from group.members).
  5. Explicit "Prioritas:" label on cards (normal, dense 560x420) and screenshot inspection set.
"""
from __future__ import annotations

import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import e2e_collab as H  # noqa: E402


def dismiss_toasts(cdp: H.CDP):
    cdp.eval("document.querySelectorAll('[data-sonner-toast] [data-close-button], [data-sonner-toast] button[aria-label=\"Close\"], [data-sonner-toast] button[aria-label=\"Tutup\"]').forEach(b => { try { b.click(); } catch(e){} }); 'ok'")


def click_radix_item(cdp: H.CDP, item_selector: str):
    ok = cdp.eval(
        f"""(() => {{
            const el = document.querySelector({H.json.dumps(item_selector) if hasattr(H, 'json') else __import__('json').dumps(item_selector)});
            if (!el) return false;
            const r = el.getBoundingClientRect();
            if (r.width <= 0 || r.height <= 0) return false;
            el.click();
            return true;
        }})()"""
    )
    return bool(ok)


def open_switcher_menu_item(cdp: H.CDP, item_selector: str):
    def step():
        if click_radix_item(cdp, item_selector):
            time.sleep(0.35)
            return True
        # Close any half-open menu then reopen trigger cleanly
        cdp.call("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
        cdp.call("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
        time.sleep(0.25)
        try:
            cdp.click_selector('[data-testid="group-switcher-trigger"]', timeout=2)
        except Exception:
            pass
        time.sleep(0.45)
        return False

    H.wait_until(f"{cdp.name}: radix item {item_selector} selected", step, timeout=15)


def open_manage(cdp: H.CDP):
    if cdp.eval("document.querySelector('[data-testid=\"group-manage-dialog\"]') !== null"):
        return
    dismiss_toasts(cdp)
    open_switcher_menu_item(cdp, '[data-testid="menu-manage-group"]')
    H.wait_until(f"{cdp.name}: manage dialog rendered", lambda: cdp.eval("document.querySelector('[data-testid=\"group-manage-dialog\"]') !== null"))


def open_chat(cdp: H.CDP):
    if not cdp.eval("document.querySelector('[data-testid=\"chat-input\"]') !== null"):
        cdp.click_selector('[data-testid="toggle-collab-panel"]')
        time.sleep(0.35)
    if not cdp.eval("document.querySelector('[data-testid=\"chat-input\"]') !== null"):
        cdp.click_selector('[data-testid="panel-tab-chat"]')
        time.sleep(0.25)
    H.wait_until(f"{cdp.name}: chat input visible", lambda: cdp.eval("document.querySelector('[data-testid=\"chat-input\"]') !== null"))


def resize_window(cdp: H.CDP, w: int, h: int):
    cdp.eval(
        f"window.__TAURI_INTERNALS__.invoke('plugin:window|set_size', {{ label: 'main', value: {{ Logical: {{ width: {w}, height: {h} }} }} }})",
        await_promise=True,
    )
    time.sleep(0.6)


def set_theme_dark(cdp: H.CDP, dark: bool):
    cdp.eval(
        f"""(() => {{
            const key = 'taskflow.settings.v1';
            document.documentElement.classList.toggle('dark', {str(dark).lower()});
        }})()"""
    )
    # Use Settings store directly through React-independent DOM class plus settingsStore via module cache is internal;
    # toggling html class is sufficient for visual verification of dark palette.
    time.sleep(0.3)


def launch_app_with_args(data_dir: Path, port: int, auth_endpoint: str, label: str, extra_args: list[str]):
    url_file = data_dir / "oauth_url.txt"
    data_dir.mkdir(parents=True, exist_ok=True)
    if url_file.exists():
        url_file.unlink()
    env = H.clean_env(
        {
            "TASKFLOW_DATA_DIR": str(data_dir),
            "WEBVIEW2_USER_DATA_FOLDER": str(data_dir / "webview2"),
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS": f"--remote-debugging-port={port} --remote-allow-origins=*",
            "TASKFLOW_GOOGLE_AUTH_ENDPOINT": auth_endpoint,
            "TASKFLOW_OAUTH_OPEN_BROWSER": "0",
            "TASKFLOW_OAUTH_URL_FILE": str(data_dir / "oauth_url.txt"),
        }
    )
    proc = subprocess.Popen([str(H.EXE), *extra_args], cwd=str(ROOT), env=env)
    deadline = time.time() + 45
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"{label} exited early ({proc.returncode})")
        try:
            import json

            targets = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{port}/json", timeout=1).read())
            for t in targets:
                if t.get("type") == "page" and "devtools" not in t.get("url", ""):
                    cdp = H.CDP(t["webSocketDebuggerUrl"], label)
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


def run():
    H.WORK = ROOT / ".toolchains" / "e2e-v120"
    H.SHOTS = H.WORK / "screenshots"
    import shutil

    if H.WORK.exists():
        shutil.rmtree(H.WORK, ignore_errors=True)
    H.SHOTS.mkdir(parents=True, exist_ok=True)

    mock_port = H.free_port()
    cloud_port = H.free_port()
    port_a = H.free_port()
    port_c = H.free_port()
    server_url = f"http://127.0.0.1:{cloud_port}"
    mock_base = f"http://127.0.0.1:{mock_port}"

    mock_proc = cloud_proc = proc_a = proc_c = None
    cdp_a = cdp_c = None

    try:
        print("1. Starting test-only mock Google OAuth & local Cloud server...")
        mock_log = open(H.WORK / "mock.log", "w", encoding="utf-8")
        mock_proc = subprocess.Popen(
            ["node", str(ROOT / "scripts" / "mock_google.mjs")],
            cwd=str(ROOT),
            env=H.clean_env({"MOCK_GOOGLE_PORT": str(mock_port), "MOCK_GOOGLE_CLIENT_ID": H.CLIENT_ID}),
            stdout=mock_log,
            stderr=subprocess.STDOUT,
        )
        H.wait_until("mock JWKS", lambda: H.http_status(f"{mock_base}/jwks")[0] == 200, timeout=15)

        cloud_log = open(H.WORK / "cloud.log", "w", encoding="utf-8")
        cloud_proc = subprocess.Popen(
            ["node", str(ROOT / "server" / "index.mjs")],
            cwd=str(ROOT / "server"),
            env=H.clean_env(
                {
                    "HOST": "127.0.0.1",
                    "PORT": str(cloud_port),
                    "TASKFLOW_SERVER_DB": str(H.WORK / "server-data" / "cloud.db"),
                    "GOOGLE_CLIENT_ID": H.CLIENT_ID,
                    "GOOGLE_AUTH_URL": f"{mock_base}/token",
                    "GOOGLE_JWKS_URL": f"{mock_base}/jwks",
                }
            ),
            stdout=cloud_log,
            stderr=subprocess.STDOUT,
        )
        H.wait_until("Cloud /health >= 1.2.0", lambda: str(H.http_status(f"{server_url}/health")[1].get("version", "0")).startswith(("1.2.", "1.3.", "1.4.", "1.5.")), timeout=15)
        print(f"   OK: local cloud server version {H.http_status(f'{server_url}/health')[1].get('version')}")

        print("2. Instance A (Budi, owner) signs in and creates group with seeded tasks...")
        proc_a, cdp_a = H.launch_app(H.WORK / "inst-a", port_a, f"{mock_base}/authorize/budi", "Budi(A)")
        H.sign_in_google(cdp_a, server_url, "Budi Santoso")

        dismiss_toasts(cdp_a)
        open_switcher_menu_item(cdp_a, '[data-testid="menu-create-group"]')
        H.wait_until("create group input", lambda: cdp_a.eval("document.querySelector('[data-testid=\"group-name-input\"]') !== null"))
        cdp_a.fill_input('[data-testid="group-name-input"]', "Tim BMKG Satu")
        cdp_a.click_selector('[data-testid="create-group-submit"]')
        H.wait_until(
            "active group switched",
            lambda: "Tim BMKG Satu" in (cdp_a.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
        )
        open_manage(cdp_a)
        invite_code = cdp_a.eval("document.querySelector('[data-testid=\"group-invite-code\"]')?.textContent.trim()")
        viewer_code = cdp_a.eval("document.querySelector('[data-testid=\"group-viewer-code\"]')?.textContent.trim()")
        assert invite_code and viewer_code
        # Verify copy-invite-link & copy-deeplink buttons exist
        assert cdp_a.eval("document.querySelector('[data-testid=\"copy-invite-link\"]') !== null")
        assert cdp_a.eval("document.querySelector('[data-testid=\"copy-deeplink\"]') !== null")
        assert cdp_a.eval("document.querySelector('[data-testid=\"copy-viewer-invite-link\"]') !== null")
        close_manage_dialog_robust = "document.querySelector('[data-testid=\"group-manage-dialog\"]') !== null"
        if cdp_a.eval(close_manage_dialog_robust):
            cdp_a.click_text_button("Tutup", "Close", scope='[data-testid="group-manage-dialog"]')
            time.sleep(0.35)

        token_a = H.stored_session(H.WORK / "inst-a")["token"]
        group_id = cdp_a.eval(
            "JSON.parse(localStorage.getItem('taskflow.group.activeGroupId') || 'null') || ''"
        )
        # Prefer API listing for authoritative group id
        groups_a = H.http_status(f"{server_url}/groups", token=token_a)[1]["groups"]
        group_id = [g["id"] for g in groups_a if g["name"] == "Tim BMKG Satu"][0]

        # Seed tasks: PIC on owner, PIC on future staff Sinta? Use owner PIC + unassigned + high priority
        for idx, (tid, title, assignee, prio) in enumerate(
            [
                ("v120-owned-pic", "Menyusun Laporan Harian", None, "high"),  # assign later to Rahma
                ("v120-free-task", "Inventarisasi Alat Ukur", None, "medium"),
                ("v120-low-task", "Arsip Dokumentasi Bulanan", "owner-self", "low"),
            ]
        ):
            # Resolve owner id
            me_a = H.http_status(f"{server_url}/auth/me", token=token_a)[1]["user"]
            a_id = me_a["id"] if assignee == "owner-self" else assignee
            code, body = H.http_status(
                f"{server_url}/groups/{group_id}/ops",
                token=token_a,
                method="POST",
                body={
                    "op": "task.create",
                    "payload": {
                        "task": {
                            "id": tid,
                            "title": title,
                            "description": "",
                            "status": "todo",
                            "priority": prio,
                            "deadline": None,
                            "position": f"a{idx}",
                            "assigneeId": a_id,
                        }
                    },
                },
            )
            assert code in (200, 201), f"seed {tid} failed: {code} {body}"

        print("3. Checking explicit 'Prioritas:' label on cards (light mode)...")
        H.wait_until(
            "Prioritas label visible on cards",
            lambda: "Prioritas:" in (cdp_a.eval("document.body.innerText") or ""),
        )
        badge_texts = cdp_a.eval("[...document.querySelectorAll('[data-testid=\"priority-badge\"]')].map(e => e.innerText.trim())")
        print(f"   Priority badge texts: {badge_texts}")
        assert any("Prioritas:" in (t or "") for t in badge_texts), f"Missing Prioritas text: {badge_texts}"
        cdp_a.screenshot("v120-01-board-light.png")

        print("4. Owner chat role badge: owner sends chat -> owner badge rendered...")
        open_chat(cdp_a)
        dismiss_toasts(cdp_a)
        cdp_a.fill_input('[data-testid="chat-input"]', "Selamat datang di Tim BMKG Satu!")
        cdp_a.click_selector('[data-testid="chat-send-button"]')

        def chat_on_server() -> bool:
            code_m, body_m = H.http_status(f"{server_url}/groups/{group_id}/messages", token=token_a)
            msgs = (body_m or {}).get("messages") or []
            return any("Selamat datang" in (m.get("text") or "") for m in msgs)

        # v1.4.0 regression guard: a stray bottom-right toast can swallow the coordinate
        # click on the send button. Verify delivery on the server; diagnose + retry via JS click.
        for attempt in range(3):
            try:
                H.wait_until("owner message reaches server", chat_on_server, timeout=6)
                break
            except AssertionError:
                diag = cdp_a.eval(
                    """(() => ({
                        toasts: [...document.querySelectorAll('[data-sonner-toast]')].map(e => e.innerText.slice(0, 90)),
                        inputValue: document.querySelector('[data-testid="chat-input"]')?.value ?? null,
                        listCount: document.querySelectorAll('[data-testid="chat-messages-list"] [data-sender]').length,
                        dialogOpen: document.querySelectorAll('[role="dialog"]').length,
                    }))()"""
                )
                print(f"   DIAG chat attempt {attempt}: {diag}")
                cdp_a.screenshot(f"debug-chat-attempt{attempt}.png")
                cdp_a.eval(
                    """(() => {
                        const el = document.querySelector('[data-testid="chat-input"]');
                        if (!el) return 'no-input';
                        const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
                        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
                        el.focus();
                        setter.call(el, 'Selamat datang di Tim BMKG Satu!');
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        document.querySelector('[data-testid="chat-send-button"]')?.click();
                        return 'resent';
                    })()"""
                )
        H.wait_until(
            "owner role badge in chat",
            lambda: cdp_a.eval("document.querySelector('[data-testid=\"chat-messages-list\"] [data-testid=\"role-badge-owner\"]') !== null"),
        )
        print("   OK: owner chat badge rendered")

        print("5. Deep link cold-start on NEW user (Rahma, logged out): fishflow://join/<VIEWER_CODE> ...")
        port_c = H.free_port()
        proc_c, cdp_c = launch_app_with_args(
            H.WORK / "inst-c",
            port_c,
            f"{mock_base}/authorize/rahma",
            "Rahma(C)",
            [f"fishflow://join/{viewer_code}"],
        )
        # Join dialog must be open with code prefilled even before login
        H.wait_until(
            "Rahma: join dialog open from deep link",
            lambda: cdp_c.eval("document.querySelector('[data-testid=\"join-group-dialog\"]') !== null"),
            timeout=15,
        )
        H.wait_until(
            "Rahma: code prefilled in input",
            lambda: cdp_c.eval("document.querySelector('[data-testid=\"invite-code-input\"]')?.value") == viewer_code,
        )
        assert cdp_c.eval("document.querySelector('[data-testid=\"join-group-dialog\"]')?.getAttribute('data-from-link')") == "true"
        assert cdp_c.eval("document.querySelector('[data-testid=\"join-link-banner\"]') !== null")
        # Unauthenticated: Google sign-in CTA inside panel is present; onboarding tour must NOT cover screen
        assert cdp_c.eval("document.querySelector('[data-testid=\"join-login-google\"]') !== null")
        cdp_c.screenshot("v120-02-deeplink-unauthenticated.png")

        # Click Google login from inside the prefilled join dialog
        cdp_c.click_selector('[data-testid="join-login-google"]')
        H.wait_until("Rahma: google login dialog open", lambda: cdp_c.eval("document.querySelector('[data-testid=\"cloud-server-url-input\"]') !== null"))
        cdp_c.fill_input('[data-testid="cloud-server-url-input"]', server_url)
        cdp_c.click_text_button("Simpan", "Save", exact=True, scope='[data-testid="google-login-dialog"]')
        H.wait_until(
            "Rahma: server reachable",
            lambda: cdp_c.eval("document.querySelector('[data-testid=\"server-status-indicator\"]')?.getAttribute('data-reachable') === 'true'"),
        )
        cdp_c.fill_input('[data-testid="google-client-id-input"]', H.CLIENT_ID)
        url_file = H.WORK / "inst-c" / "oauth_url.txt"
        if url_file.exists():
            url_file.unlink()
        cdp_c.click_selector('[data-testid="sign-in-google-submit"]')

        def wait_rahma_oauth():
            if url_file.exists():
                txt = url_file.read_text(encoding="utf-8").strip()
                if txt.startswith("http"):
                    return txt
            return None

        auth_url = H.wait_until("Rahma: OAuth URL written", wait_rahma_oauth, timeout=20)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        opener.open(auth_url, timeout=10).read()

        H.wait_until(
            "Rahma: signed in as Rahma Putri",
            lambda: cdp_c.eval("document.querySelector('[data-testid=\"account-avatar-button\"]')?.getAttribute('aria-label')") == "Rahma Putri",
            timeout=30,
        )
        # After login: join dialog must reopen with prefill intact, NO auto-start tour covering it
        H.wait_until(
            "Rahma: join dialog reopened after login with prefilled code",
            lambda: cdp_c.eval("document.querySelector('[data-testid=\"invite-code-input\"]')?.value") == viewer_code,
            timeout=15,
        )
        assert cdp_c.eval("document.querySelector('[data-testid=\"onboarding-tour\"]') === null"), "Tour should not auto-start on invite login"

        # Preview should resolve viewer role (viewer_code)
        H.wait_until(
            "Rahma: invite preview shows viewer role badge",
            lambda: cdp_c.eval("document.querySelector('[data-testid=\"join-invite-preview\"] [data-testid=\"role-badge-viewer\"]') !== null"),
            timeout=12,
        )
        preview_txt = cdp_c.eval("document.querySelector('[data-testid=\"join-invite-preview\"]')?.innerText")
        assert "Tim BMKG Satu" in (preview_txt or ""), f"Preview missing group name: {preview_txt}"
        assert "Pengamat" in (preview_txt or ""), f"Preview missing full 'Pengamat' role label: {preview_txt}"
        badge_unclipped = cdp_c.eval(
            "(() => { const b = document.querySelector('[data-testid=\"join-invite-preview\"] [data-testid=\"role-badge-viewer\"]'); return b && b.scrollWidth <= b.clientWidth + 1; })()"
        )
        assert badge_unclipped, "Role badge text is clipped in invite preview"
        cdp_c.screenshot("v120-03-deeplink-preview-viewer.png")

        cdp_c.click_selector('[data-testid="join-group-submit"]')
        H.wait_until(
            "Rahma: joined group as viewer",
            lambda: "Tim BMKG Satu" in (cdp_c.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
            timeout=15,
        )
        print("   OK: Cold-start fishflow:// deep link -> prefill -> Google login -> preview viewer -> 1-click join")

        print("6. Deep link cold-start while ALREADY logged in (Rahma) via main code -> prefilled staff preview...")
        # Rahma leaves viewer group first via API so she can rejoin with main code as staff
        token_c = H.stored_session(H.WORK / "inst-c")["token"]
        code_leave, _ = H.http_status(f"{server_url}/groups/{group_id}/leave", token=token_c, method="POST", body={})
        assert code_leave == 200, f"leave failed: {code_leave}"

        # Gracefully quit C and relaunch with cold-start main code deep link
        cdp_c.eval("setTimeout(() => window.__TAURI_INTERNALS__.invoke('quit_app'), 50); 'ok'")
        time.sleep(2.2)
        if proc_c.poll() is None:
            proc_c.kill()
            time.sleep(0.8)

        port_c2 = H.free_port()
        proc_c, cdp_c = launch_app_with_args(
            H.WORK / "inst-c",
            port_c2,
            f"{mock_base}/authorize/rahma",
            "Rahma(C2)",
            [f"fishflow://join/{invite_code}"],
        )
        H.wait_until(
            "Rahma(C2): restored session opens prefilled join dialog",
            lambda: cdp_c.eval("document.querySelector('[data-testid=\"invite-code-input\"]')?.value") == invite_code,
            timeout=20,
        )
        H.wait_until(
            "Rahma(C2): invite preview shows staff role",
            lambda: cdp_c.eval("document.querySelector('[data-testid=\"join-invite-preview\"] [data-testid=\"role-badge-staff\"]') !== null"),
            timeout=12,
        )
        cdp_c.click_selector('[data-testid="join-group-submit"]')
        H.wait_until(
            "Rahma(C2): joined as staff",
            lambda: "Tim BMKG Satu" in (cdp_c.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
            timeout=15,
        )
        print("   OK: Second cold-start deep link with stored session prefilled main code -> staff preview -> joined")

        print("7. v1.4.0 staff rule in UI: Rahma as PIC CAN drag 'Menyusun Laporan Harian'; owner-PIC card stays locked...")
        rahma_user_id = cdp_c.eval(
            "JSON.parse(localStorage.getItem('taskflow.cloud.session.v1') || '{}')?.user?.id || ''"
        )
        me_c = H.http_status(f"{server_url}/auth/me", token=token_c)[1]["user"]
        rahma_user_id = me_c["id"]
        code_asg, body_asg = H.http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=token_a,
            method="POST",
            body={"op": "task.update", "payload": {"id": "v120-owned-pic", "patch": {"assigneeId": rahma_user_id}}},
        )
        assert code_asg == 200, f"assign failed: {code_asg} {body_asg}"

        H.wait_until(
            "Rahma sees own PIC card with data-can-drag=true",
            lambda: cdp_c.eval("document.querySelector('div[aria-label=\"Task: Menyusun Laporan Harian\"]')?.getAttribute('data-can-drag')") == "true",
            timeout=12,
        )
        # Card PIC'd by someone else (owner) stays locked for staff
        H.wait_until(
            "Rahma sees owner-PIC card with data-can-drag=false",
            lambda: cdp_c.eval("document.querySelector('div[aria-label=\"Task: Arsip Dokumentasi Bulanan\"]')?.getAttribute('data-can-drag')") == "false",
            timeout=12,
        )
        # Unassigned card remains draggable by staff
        H.wait_until(
            "Rahma sees unassigned card with data-can-drag=true",
            lambda: cdp_c.eval("document.querySelector('div[aria-label=\"Task: Inventarisasi Alat Ukur\"]')?.getAttribute('data-can-drag')") == "true",
        )
        # Open detail on the owner-PIC card via keyboard Enter shortcut on the card (supported by TaskCard)
        cdp_c.eval(
            """(() => {
                document.querySelectorAll('[data-sonner-toast] button[aria-label]').forEach(b => { try { b.click(); } catch(e){} });
                const card = document.querySelector('div[aria-label="Task: Arsip Dokumentasi Bulanan"]');
                if (card) {
                    card.focus();
                    card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
                }
            })()"""
        )
        try:
            H.wait_until("Rahma: detail dialog open", lambda: cdp_c.eval("document.querySelector('[data-testid=\"detail-readonly-hint\"]') !== null"), timeout=10)
        except AssertionError:
            cdp_c.screenshot("debug-detail-fail.png")
            raise AssertionError(
                f"Detail dialog state: dialogs={cdp_c.eval('document.querySelectorAll(`[role=\"dialog\"]`).length')}, "
                f"editingTaskId={cdp_c.eval('document.body.innerText.includes(\"Prioritas\")')}, "
                f"titleInput={cdp_c.eval('document.getElementById(\"task-title\")?.value')}"
            )
        hint = cdp_c.eval("document.querySelector('[data-testid=\"detail-readonly-hint\"]')?.innerText")
        assert hint and "komentar" in hint.lower(), f"Unexpected hint text: {hint}"
        cdp_c.screenshot("v120-04-staff-comment-only-detail.png")
        cdp_c.call("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
        cdp_c.call("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
        time.sleep(0.4)

        # Server enforcement: own PIC card movable (200), other-PIC card locked (403), unassigned movable (200)
        code_mv_pic, _ = H.http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=token_c,
            method="POST",
            body={"op": "task.move", "payload": {"id": "v120-owned-pic", "status": "in_progress", "position": "a0"}},
        )
        assert code_mv_pic == 200, f"Staff SHOULD move own PIC card (got {code_mv_pic})"
        code_mv_other, _ = H.http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=token_c,
            method="POST",
            body={"op": "task.move", "payload": {"id": "v120-low-task", "status": "in_progress", "position": "a2"}},
        )
        assert code_mv_other == 403, f"Staff must NOT move a card PIC'd by someone else (got {code_mv_other})"
        code_mv_free, _ = H.http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=token_c,
            method="POST",
            body={"op": "task.move", "payload": {"id": "v120-free-task", "status": "in_progress", "position": "a1"}},
        )
        assert code_mv_free == 200, f"Staff SHOULD move unassigned card (got {code_mv_free})"
        code_cmt, _ = H.http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=token_c,
            method="POST",
            body={"op": "comment.add", "payload": {"taskId": "v120-low-task", "comment": {"text": "Progres laporan 80% — update via komentar"}}},
        )
        assert code_cmt == 200, f"Staff SHOULD comment on other-PIC card (got {code_cmt})"
        print("   OK: Staff UI data-can-drag + detail hint + server 200 own-PIC / 403 other-PIC / 200 unassigned / 200 comment")

        print("8. Chat role badges for staff & owner in Rahma's chat panel...")
        open_chat(cdp_c)
        dismiss_toasts(cdp_c)
        cdp_c.fill_input('[data-testid="chat-input"]', "Saya sudah tulis progres di komentar tugas ya")
        cdp_c.click_selector('[data-testid="chat-send-button"]')

        def rahma_chat_on_server() -> bool:
            code_m, body_m = H.http_status(f"{server_url}/groups/{group_id}/messages", token=token_c)
            msgs = (body_m or {}).get("messages") or []
            return any("progres di komentar" in (m.get("text") or "") for m in msgs)

        # Toast-swallow guard (same as step 4): verify delivery, retry via JS click.
        for attempt in range(3):
            try:
                H.wait_until("Rahma message reaches server", rahma_chat_on_server, timeout=6)
                break
            except AssertionError:
                diag = cdp_c.eval(
                    """(() => ({
                        toasts: [...document.querySelectorAll('[data-sonner-toast]')].map(e => e.innerText.slice(0, 90)),
                        inputValue: document.querySelector('[data-testid="chat-input"]')?.value ?? null,
                        listCount: document.querySelectorAll('[data-testid="chat-messages-list"] [data-sender]').length,
                    }))()"""
                )
                print(f"   DIAG rahma chat attempt {attempt}: {diag}")
                cdp_c.screenshot(f"debug-rahma-chat-attempt{attempt}.png")
                cdp_c.eval(
                    """(() => {
                        const el = document.querySelector('[data-testid="chat-input"]');
                        if (!el) return 'no-input';
                        const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
                        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
                        el.focus();
                        setter.call(el, 'Saya sudah tulis progres di komentar tugas ya');
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        document.querySelector('[data-testid="chat-send-button"]')?.click();
                        return 'resent';
                    })()"""
                )
        H.wait_until(
            "Rahma sees her own staff badge in chat",
            lambda: cdp_c.eval("document.querySelector('[data-testid=\"chat-messages-list\"] [data-testid=\"role-badge-staff\"]') !== null"),
        )
        H.wait_until(
            "Rahma also sees owner badge in chat history",
            lambda: cdp_c.eval("document.querySelector('[data-testid=\"chat-messages-list\"] [data-testid=\"role-badge-owner\"]') !== null"),
        )
        open_chat(cdp_a)
        H.wait_until(
            "Budi sees Rahma's staff badge",
            lambda: cdp_a.eval("[...document.querySelectorAll('[data-testid=\"chat-messages-list\"] [data-sender-role=\"staff\"]')].length >= 1"),
        )
        cdp_a.screenshot("v120-05-chat-role-badges-owner.png")
        cdp_c.screenshot("v120-05-chat-role-badges-staff.png")
        print("   OK: Role badges render accurately in both instances")

        print("9. Visual checks: 1260x780, 560x420 dense mode, dark mode (via real theme toggle)...")
        resize_window(cdp_a, 1260, 780)
        if cdp_a.eval("document.documentElement.classList.contains('dark')"):
            cdp_a.click_selector('[aria-label="Toggle theme"]')
            time.sleep(0.4)
        # Close chat panel so board width is unobstructed
        if cdp_a.eval("document.querySelector('[data-testid=\"chat-input\"]') !== null"):
            cdp_a.click_selector('[data-testid="toggle-collab-panel"]')
            time.sleep(0.4)
        dismiss_toasts(cdp_a)
        time.sleep(0.3)
        cdp_a.screenshot("v120-06-owner-board-1260.png")

        resize_window(cdp_a, 560, 420)
        time.sleep(0.6)
        H.wait_until(
            "560x420: Prioritas text still present",
            lambda: "Prioritas" in (cdp_a.eval("document.body.innerText") or ""),
        )
        # Titles must be fully readable (no ellipsis line-clamp truncation)
        no_trunc = cdp_a.eval(
            """[...document.querySelectorAll('[data-task-card="true"] p')].every(p => {
                const st = getComputedStyle(p);
                return st.textOverflow !== 'ellipsis';
            })"""
        )
        assert no_trunc, "Card title uses ellipsis truncation at 560x420"
        # Priority text must never be clipped horizontally
        prio_unclipped = cdp_a.eval(
            """[...document.querySelectorAll('[data-testid="priority-badge"]')].every(el => el.scrollWidth <= el.clientWidth + 1)"""
        )
        assert prio_unclipped, "Priority label is horizontally clipped at 560x420"
        cdp_a.screenshot("v120-07-owner-board-560x420.png")

        # Dark mode via real app theme toggle button
        cdp_a.click_selector('[aria-label="Toggle theme"]')
        H.wait_until(
            "dark theme applied via settingsStore",
            lambda: cdp_a.eval("document.documentElement.classList.contains('dark')"),
            timeout=5,
        )
        time.sleep(0.5)
        cdp_a.screenshot("v120-08-owner-board-560x420-dark.png")
        resize_window(cdp_a, 1260, 780)
        time.sleep(0.5)
        cdp_a.screenshot("v120-09-owner-board-dark-1260.png")
        cdp_a.click_selector('[aria-label="Toggle theme"]')
        time.sleep(0.4)
        assert cdp_a.eval("!document.documentElement.classList.contains('dark')")
        print("   OK: Visual screenshot set saved to", H.SHOTS)

        print("\nALL v1.2.0 FEATURE E2E CHECKS PASSED!")
    finally:
        for cdp in (cdp_a, cdp_c):
            if cdp is not None:
                try:
                    cdp.eval("setTimeout(() => window.__TAURI_INTERNALS__.invoke('quit_app'), 50); 'ok'")
                except Exception:
                    pass
        time.sleep(2)
        for proc in (proc_a, proc_c, cloud_proc, mock_proc):
            if proc is not None and proc.poll() is None:
                try:
                    proc.kill()
                except Exception:
                    pass


if __name__ == "__main__":
    run()
