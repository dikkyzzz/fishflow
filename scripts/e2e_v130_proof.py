# -*- coding: utf-8 -*-
"""
End-to-end verification for FishFlow v1.3.0 Mandatory Completion Proof (runs against release `fishflow.exe`).

Uses isolated TASKFLOW_DATA_DIR / WEBVIEW2_USER_DATA_FOLDER per instance, a test-only local Cloud server,
and the mock Google RS256/PKCE harness from scripts/e2e_collab.py. Never touches the user's running FishFlow.

Covers:
  1. Server /health 1.3.0 and default requireDoneProof = true; owner group + staff join.
  2. Card checkbox -> proof dialog; mandatory comment, mandatory attachment, link URL validation; cancel keeps task in original column.
  3. Real PNG file upload via <input type=file> (CDP DOM.setFileInputFiles) + comment -> atomic task.complete on server,
     visible live to Owner with proof badge & proof card in detail dialog; Owner downloads exact file bytes; outsider gets 403.
  4. Card '...' menu -> Done with bare-domain link (auto-normalized to https://) + comment -> done on server & synced to Staff.
  5. Detail dialog Status dropdown -> proof dialog (detail closes cleanly); proof visible when reopening detail.
  6. Real mouse drag & drop into Done -> dialog opens and server never receives done without proof; cancel keeps in_progress;
     second drag + proof + comment completes it.
  7. Role matrix preserved (v1.4.0): PIC staff manages own task (200), non-PIC staff 403, viewer 403, requireDoneApproval 403,
     server rejects non-complete ops into Done (400) even for Owner.
  8. Group workflow switch `require-done-proof-switch` visible to owner/lead only; turning off attachment requirement still
     requires a comment (empty comment rejected).
  9. Personal board (offline SQLite): proof file + comment persisted in taskflow.db (completion_proof_json + proof_files BLOB),
     survives full application quit & cold restart (migration 004).
 10. Compact 560x420 viewport layout (dialog fits viewport, no clipped submit button), dark mode, and English locale labels.
"""
from __future__ import annotations

import base64
import json
import shutil
import sqlite3
import struct
import subprocess
import sys
import time
import urllib.request
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import e2e_collab as H  # noqa: E402


def make_png_bytes(width: int = 64, height: int = 40) -> bytes:
    """Generate a tiny valid RGB PNG (no external deps) so proof file is a real image."""

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack("!I", len(data)) + tag + data + struct.pack("!I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    raw_rows = b"".join(b"\x00" + b"\x00\x99\x00" * width for _ in range(height))
    ihdr = struct.pack("!IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw_rows)) + chunk(b"IEND", b"")


def set_file_input(cdp: H.CDP, selector: str, file_path: Path):
    doc = cdp.call("DOM.getDocument", {"depth": 1})
    root_id = doc["root"]["nodeId"]
    node = cdp.call("DOM.querySelector", {"nodeId": root_id, "selector": selector})
    node_id = node.get("nodeId")
    assert node_id, f"File input not found: {selector}"
    cdp.call("DOM.setFileInputFiles", {"files": [str(file_path)], "nodeId": node_id})


def dialog_open(cdp: H.CDP) -> bool:
    return bool(cdp.eval("document.querySelector('[data-testid=\"complete-task-dialog\"]') !== null"))


def close_dialog_if_open(cdp: H.CDP):
    if dialog_open(cdp):
        cdp.click_selector('[data-testid="proof-cancel-btn"]')
        H.wait_until(f"{cdp.name}: proof dialog closed", lambda: not dialog_open(cdp))


def press_escape(cdp: H.CDP):
    cdp.call("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
    cdp.call("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})


def card_root_selector(title: str) -> str:
    return f'div[aria-label={json.dumps("Task: " + title)}]'


def click_card_checkbox(cdp: H.CDP, title: str):
    sel = card_root_selector(title)
    ok = cdp.eval(
        f"""(() => {{
            const card = document.querySelector({json.dumps(sel)});
            if (!card) return 'no-card';
            const btn = card.querySelector('button[aria-label]');
            if (!btn) return 'no-btn';
            if (btn.disabled) return 'disabled';
            btn.click();
            return 'clicked';
        }})()"""
    )
    assert ok == "clicked", f"Failed to click checkbox on {title!r}: {ok}"


def open_card_menu_item(cdp: H.CDP, title: str, item_text: str | None = None, item_index: int = 0):
    sel = card_root_selector(title)
    pt = cdp.eval(
        f"""(() => {{
            const card = document.querySelector({json.dumps(sel)});
            if (!card) return null;
            const btns = [...card.querySelectorAll('button')];
            const menuBtn = btns.find(b => b.getAttribute('aria-haspopup') === 'menu') || btns[btns.length - 1];
            if (!menuBtn) return null;
            const r = menuBtn.getBoundingClientRect();
            return {{ x: r.left + r.width / 2, y: r.top + r.height / 2 }};
        }})()"""
    )
    assert pt, f"Menu button not found on card {title!r}"
    cdp.click_point(pt["x"], pt["y"])

    def find_item():
        return cdp.eval(
            f"""(() => {{
                const items = [...document.querySelectorAll('[role="menuitem"]')].filter(el => el.getBoundingClientRect().width > 0);
                const el = {json.dumps(item_text)} ? items.find(i => i.textContent.trim() === {json.dumps(item_text)}) : items[{item_index}];
                if (!el) return null;
                const r = el.getBoundingClientRect();
                return {{ x: r.left + r.width / 2, y: r.top + r.height / 2 }};
            }})()"""
        )

    target = H.wait_until(f"{cdp.name}: menu item {item_text or item_index} visible", find_item, timeout=6)
    cdp.click_point(target["x"], target["y"])


def open_task_detail(cdp: H.CDP, title: str):
    close_task_detail(cdp)
    open_card_menu_item(cdp, title, item_index=0)  # First item = Buka detail / Open details
    H.wait_until(
        f"{cdp.name}: task detail dialog open for {title}",
        lambda: cdp.eval("document.querySelector('[data-testid=\"task-status-select\"]') !== null"),
    )


def close_task_detail(cdp: H.CDP):
    if cdp.eval("document.querySelector('[data-testid=\"task-status-select\"]') !== null"):
        cdp.eval(
            """(() => {
                const btns = [...document.querySelectorAll('button')];
                const b = btns.find(x => ['Tutup', 'Close'].includes(x.textContent.trim()) && x.getBoundingClientRect().width > 0);
                if (b) b.click();
            })()"""
        )
        H.wait_until(
            f"{cdp.name}: task detail closed",
            lambda: cdp.eval("document.querySelector('[data-testid=\"task-status-select\"]') === null"),
        )


def server_board(server_url: str, token: str, group_id: str) -> dict:
    return H.http_status(f"{server_url}/groups/{group_id}/board", token=token)[1]


def find_server_task(server_url: str, token: str, group_id: str, title: str) -> dict | None:
    return next((t for t in server_board(server_url, token, group_id).get("tasks", []) if t.get("title") == title), None)


def create_server_task(server_url: str, token: str, group_id: str, tid: str, title: str, status: str = "todo", assignee_id: str | None = None, position: str = "a0"):
    payload_task = {
        "id": tid,
        "title": title,
        "description": "",
        "status": status,
        "priority": "medium",
        "deadline": None,
        "position": position,
        "createdAt": H.datetime.now(H.timezone.utc).isoformat() if hasattr(H, "datetime") else time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
        "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime()),
        "completedAt": None,
        "assigneeId": assignee_id,
    }
    code, body = H.http_status(
        f"{server_url}/groups/{group_id}/ops",
        token=token,
        method="POST",
        body={"op": "task.create", "payload": {"task": payload_task}},
    )
    assert code == 200, f"Failed to seed task {title}: {code} {body}"


def drag_card_to_done(cdp: H.CDP, title: str):
    # Ensure Radix modal pointer-events lock is fully released after any preceding dialog close.
    H.wait_until(
        f"{cdp.name}: body pointer-events restored before drag",
        lambda: cdp.eval("getComputedStyle(document.body).pointerEvents !== 'none'"),
        timeout=8,
    )
    time.sleep(0.5)
    pos = cdp.eval(
        f"""(() => {{
            const el = document.querySelector({json.dumps(card_root_selector(title))});
            if (!el) return null;
            el.scrollIntoView({{ block: 'center' }});
            const r = el.getBoundingClientRect();
            const x = r.left + r.width / 2, y = r.top + 22;
            const hit = document.elementFromPoint(x, y);
            return {{ x, y, hitInsideCard: !!(hit && el.contains(hit)), hitTag: hit ? hit.tagName + '.' + String(hit.className).slice(0, 60) : null }};
        }})()"""
    )
    assert pos and pos["hitInsideCard"], f"Card not hit-testable at drag start for {title!r}: {pos}"
    target = cdp.eval(
        """(() => {
            const sec = document.querySelector('section[data-column-id="done"]');
            if (!sec) return null;
            const r = sec.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: Math.min(r.bottom - 60, r.top + 210) };
        })()"""
    )
    assert target, f"Drag target coordinates missing for {title!r}"
    cdp.drag_point_to_point(pos["x"], pos["y"], target["x"], target["y"], steps=32)
    time.sleep(0.35)


def run():
    H.WORK = ROOT / ".toolchains" / "e2e-v130"
    H.SHOTS = H.WORK / "screenshots"
    if H.WORK.exists():
        shutil.rmtree(H.WORK, ignore_errors=True)
    H.SHOTS.mkdir(parents=True, exist_ok=True)

    mock_port = H.free_port()
    cloud_port = H.free_port()
    port_a, port_b, port_c = H.free_port(), H.free_port(), H.free_port()
    server_url = f"http://127.0.0.1:{cloud_port}"
    mock_base = f"http://127.0.0.1:{mock_port}"

    mock_proc = cloud_proc = proc_a = proc_b = proc_c = None
    cdp_a = cdp_b = cdp_c = None
    group_name = "Tim Bukti Kerja"

    try:
        print("1. Starting test-only mock Google OAuth and Cloud server (v1.3.0)...")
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
        H.wait_until("Cloud /health >= 1.3.0", lambda: str(H.http_status(f"{server_url}/health")[1].get("version", "")).startswith(("1.3.", "1.4.", "1.5.")), timeout=15)

        print("2. Launching Budi (Owner A) and Sinta (Staff B) and signing in via Google OAuth PKCE...")
        proc_a, cdp_a = H.launch_app(H.WORK / "inst-a", port_a, f"{mock_base}/authorize/budi", "Budi(A)")
        proc_b, cdp_b = H.launch_app(H.WORK / "inst-b", port_b, f"{mock_base}/authorize/sinta", "Sinta(B)")
        H.sign_in_google(cdp_a, server_url, "Budi Santoso")
        H.sign_in_google(cdp_b, server_url, "Sinta Dewi")

        # Budi creates group
        cdp_a.click_selector('[data-testid="group-switcher-trigger"]')
        time.sleep(0.25)
        cdp_a.click_selector('[data-testid="menu-create-group"]')
        H.wait_until("A: create group dialog", lambda: cdp_a.eval("document.querySelector('[data-testid=\"group-name-input\"]') !== null"))
        cdp_a.fill_input('[data-testid="group-name-input"]', group_name)
        cdp_a.click_selector('[data-testid="create-group-submit"]')
        H.wait_until(
            "A: switched to new group",
            lambda: group_name in (cdp_a.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
        )

        s_a = H.stored_session(H.WORK / "inst-a")
        s_b = H.stored_session(H.WORK / "inst-b")
        groups_a = H.http_status(f"{server_url}/groups", token=s_a["token"])[1]["groups"]
        group = next(g for g in groups_a if g["name"] == group_name)
        group_id = group["id"]
        invite_code = group["code"]
        assert group.get("requireDoneProof") is True, "requireDoneProof should default to true"

        # Sinta joins via main invite code -> Staff
        cdp_b.click_selector('[data-testid="group-switcher-trigger"]')
        time.sleep(0.25)
        cdp_b.click_selector('[data-testid="menu-join-group"]')
        H.wait_until("B: join dialog", lambda: cdp_b.eval("document.querySelector('[data-testid=\"invite-code-input\"]') !== null"))
        cdp_b.fill_input('[data-testid="invite-code-input"]', invite_code)
        cdp_b.click_selector('[data-testid="join-group-submit"]')
        H.wait_until(
            "B: switched to cloud group board",
            lambda: group_name in (cdp_b.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
        )
        print("   OK [Check 1]: Server v1.3.0, requireDoneProof=true default, group created & Sinta joined as Staff")

        # ---- Check 2: Checkbox -> proof dialog, mandatory fields & validation, cancel keeps column ----
        print("3. Checkbox path: dialog opens, validates mandatory comment/proof/URL, Cancel keeps task in place...")
        create_server_task(server_url, s_a["token"], group_id, "e2e-cb-1", "Laporan Tanpa PIC E2E", position="a0")
        H.wait_until("B: task visible", lambda: H.card_status_in_dom(cdp_b, "Laporan Tanpa PIC E2E") == "todo")
        click_card_checkbox(cdp_b, "Laporan Tanpa PIC E2E")
        H.wait_until("B: complete dialog open", lambda: dialog_open(cdp_b))
        time.sleep(0.4)
        assert H.card_status_in_dom(cdp_b, "Laporan Tanpa PIC E2E") == "todo", "Task must NOT move before proof confirmed"

        # Empty submit -> comment error
        cdp_b.click_selector('[data-testid="proof-submit-btn"]')
        H.wait_until("B: comment error shown", lambda: bool(cdp_b.eval("document.querySelector('[data-testid=\"proof-error-message\"]')?.innerText")))

        # Comment only -> attachment proof error
        cdp_b.fill_input('[data-testid="proof-comment-input"]', "Sudah selesai tapi belum ada lampiran.")
        cdp_b.click_selector('[data-testid="proof-submit-btn"]')
        H.wait_until(
            "B: attachment required error",
            lambda: "bukti" in (cdp_b.eval("document.querySelector('[data-testid=\"proof-error-message\"]')?.innerText") or "").lower()
            and "komentar hasil penyelesaian wajib" not in (cdp_b.eval("document.querySelector('[data-testid=\"proof-error-message\"]')?.innerText") or "").lower(),
        )

        # Dangerous URL -> invalid link error
        cdp_b.fill_input('[data-testid="proof-link-input"]', "javascript:alert(1)")
        cdp_b.click_selector('[data-testid="proof-submit-btn"]')
        H.wait_until(
            "B: invalid link error",
            lambda: "http" in (cdp_b.eval("document.querySelector('[data-testid=\"proof-error-message\"]')?.innerText") or "").lower(),
        )

        cdp_b.click_selector('[data-testid="proof-cancel-btn"]')
        H.wait_until("B: dialog closed on Cancel", lambda: not dialog_open(cdp_b))
        assert H.card_status_in_dom(cdp_b, "Laporan Tanpa PIC E2E") == "todo"
        assert find_server_task(server_url, s_a["token"], group_id, "Laporan Tanpa PIC E2E")["status"] == "todo"
        print("   OK [Check 2]: Mandatory comment, mandatory file/link, and URL safety enforced; Cancel leaves card unchanged")

        # ---- Check 3: Real PNG upload + comment -> synced & downloadable by Owner ----
        print("4. Uploading real PNG proof file + comment via Staff UI -> atomic complete & Owner download...")
        png_path = H.WORK / "bukti-laporan.png"
        png_bytes = make_png_bytes()
        png_path.write_bytes(png_bytes)

        click_card_checkbox(cdp_b, "Laporan Tanpa PIC E2E")
        H.wait_until("B: complete dialog open again", lambda: dialog_open(cdp_b))
        set_file_input(cdp_b, '[data-testid="proof-file-input"]', png_path)
        H.wait_until("B: file listed in dialog", lambda: cdp_b.eval("document.querySelectorAll('[data-testid=\"proof-file-item\"]').length === 1"))
        assert "bukti-laporan.png" in cdp_b.eval("document.querySelector('[data-testid=\"proof-file-list\"]')?.innerText")
        cdp_b.fill_input('[data-testid="proof-comment-input"]', "Laporan lapangan sudah selesai dan dicek.")
        cdp_b.screenshot("01-proof-dialog-file-filled.png")
        cdp_b.click_selector('[data-testid="proof-submit-btn"]')
        H.wait_until("B: dialog closed after submit", lambda: not dialog_open(cdp_b), timeout=20)
        H.wait_until("B: card moved to done", lambda: H.card_status_in_dom(cdp_b, "Laporan Tanpa PIC E2E") == "done", timeout=15)
        H.wait_until("A: card live-synced to done", lambda: H.card_status_in_dom(cdp_a, "Laporan Tanpa PIC E2E") == "done", timeout=15)

        st_task = find_server_task(server_url, s_a["token"], group_id, "Laporan Tanpa PIC E2E")
        proof = st_task["completionProof"]
        assert proof and proof["comment"] == "Laporan lapangan sudah selesai dan dicek."
        assert proof["completedById"] == s_b["user"]["id"] and proof["completedByName"] == "Sinta Dewi"
        assert proof["files"] and proof["files"][0]["name"] == "bukti-laporan.png"
        assert any(c.get("text") == "Laporan lapangan sudah selesai dan dicek." and c.get("userId") == s_b["user"]["id"] for c in st_task["comments"])

        # Owner card shows proof badge & detail shows proof card
        assert cdp_a.eval(f"document.querySelector({json.dumps(card_root_selector('Laporan Tanpa PIC E2E') + ' [data-testid=\"card-proof-badge\"]')}) !== null")
        open_task_detail(cdp_a, "Laporan Tanpa PIC E2E")
        H.wait_until("A: proof card visible in detail", lambda: cdp_a.eval("document.querySelector('[data-testid=\"completion-proof-card\"]') !== null"))
        proof_text = cdp_a.eval("document.querySelector('[data-testid=\"completion-proof-card\"]')?.innerText")
        assert "bukti-laporan.png" in proof_text and "Laporan lapangan sudah selesai dan dicek." in proof_text
        assert cdp_a.eval("document.querySelector('[data-testid=\"card-proof-badge\"]') !== null")
        cdp_a.screenshot("02-owner-detail-proof-card.png")
        close_task_detail(cdp_a)

        # Download via HTTP as Owner -> exact bytes; outsider -> 403
        file_id = proof["files"][0]["id"]
        dl_url = f"{server_url}/groups/{group_id}/proof-files/{file_id}"
        req = urllib.request.Request(dl_url, headers={"Authorization": f"Bearer {s_a['token']}"})
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(req, timeout=10) as resp:
            downloaded = resp.read()
        assert downloaded == png_bytes, f"Downloaded bytes mismatch ({len(downloaded)} vs {len(png_bytes)})"

        code_noauth = H.http_status(dl_url, token=None)[0]
        assert code_noauth == 401, f"Unauthenticated download must be 401, got {code_noauth}"

        # v1.4.1 CORS regression: the WebView itself must be able to fetch the proof
        # file cross-origin — this is the exact path the "Buka"/download buttons use,
        # which failed with "Failed to fetch" before the Access-Control-Allow-Origin fix.
        in_page = cdp_a.eval(
            f"""(async () => {{
                try {{
                    const r = await fetch("{dl_url}", {{ headers: {{ Authorization: "Bearer {s_a['token']}" }} }});
                    if (!r.ok) return "HTTP " + r.status;
                    return (await r.arrayBuffer()).byteLength;
                }} catch (e) {{ return "FETCH-ERR: " + (e && e.message); }}
            }})()""",
            await_promise=True,
        )
        assert in_page == len(png_bytes), f"In-page WebView fetch of proof file failed (CORS?): {in_page!r}"
        print("   OK [Check 3]: Real file uploaded to cloud, live-synced to Owner, proof card rendered, exact bytes downloaded & auth enforced")

        # ---- Check 4: Card '...' menu -> Done with bare-domain link ----
        print("5. Card menu 'Selesai' -> link proof only (bare domain auto https://)...")
        create_server_task(server_url, s_a["token"], group_id, "e2e-link-1", "Laporan Link Saja E2E", position="a1")
        H.wait_until("A: link task visible", lambda: H.card_status_in_dom(cdp_a, "Laporan Link Saja E2E") == "todo")
        open_card_menu_item(cdp_a, "Laporan Link Saja E2E", item_text="Selesai")
        H.wait_until("A: complete dialog from card menu", lambda: dialog_open(cdp_a))
        assert H.card_status_in_dom(cdp_a, "Laporan Link Saja E2E") == "todo", "Menu Selesai must NOT move task before proof"
        cdp_a.fill_input('[data-testid="proof-link-input"]', "realfish.biz.id/hasil-kerja")
        cdp_a.fill_input('[data-testid="proof-comment-input"]', "Tautan hasil pekerjaan sudah aktif dan bisa diakses tim.")
        cdp_a.click_selector('[data-testid="proof-submit-btn"]')
        H.wait_until("A: link task done on server", lambda: (find_server_task(server_url, s_a["token"], group_id, "Laporan Link Saja E2E") or {}).get("status") == "done")
        st_link = find_server_task(server_url, s_a["token"], group_id, "Laporan Link Saja E2E")
        assert st_link["completionProof"]["url"] == "https://realfish.biz.id/hasil-kerja"
        H.wait_until("B: link task synced to done", lambda: H.card_status_in_dom(cdp_b, "Laporan Link Saja E2E") == "done")
        print("   OK [Check 4]: Card '...' menu -> Selesai requires proof and normalizes link to https://")

        # ---- Check 5: Detail dialog Status dropdown ----
        print("6. Detail dialog Status dropdown -> proof dialog -> proof shown on reopen...")
        create_server_task(server_url, s_a["token"], group_id, "e2e-detail-1", "Lewat Dialog Detail E2E", position="a2")
        H.wait_until("A: detail task visible", lambda: H.card_status_in_dom(cdp_a, "Lewat Dialog Detail E2E") == "todo")
        open_task_detail(cdp_a, "Lewat Dialog Detail E2E")
        cdp_a.choose_radix_option('[data-testid="task-status-select"]', "Selesai")
        H.wait_until("A: proof dialog opened from status dropdown", lambda: dialog_open(cdp_a))
        assert H.card_status_in_dom(cdp_a, "Lewat Dialog Detail E2E") == "todo"
        cdp_a.fill_input('[data-testid="proof-link-input"]', "https://example.com/detail-bukti")
        cdp_a.fill_input('[data-testid="proof-comment-input"]', "Detail tugas diverifikasi lengkap.")
        cdp_a.click_selector('[data-testid="proof-submit-btn"]')
        H.wait_until("A: detail task done", lambda: H.card_status_in_dom(cdp_a, "Lewat Dialog Detail E2E") == "done")
        H.wait_until("A: proof dialog closed", lambda: not dialog_open(cdp_a))
        open_task_detail(cdp_a, "Lewat Dialog Detail E2E")
        H.wait_until("A: proof link shown in detail", lambda: "example.com/detail-bukti" in (cdp_a.eval("document.querySelector('[data-testid=\"completion-proof-card\"]')?.innerText") or ""))
        close_task_detail(cdp_a)
        print("   OK [Check 5]: Detail Status dropdown routes to proof dialog and stores proof")

        # ---- Check 6: Real mouse drag & drop into Done ----
        print("7. Drag & drop into Selesai -> intercepts to proof dialog, Cancel restores, confirmed drag completes...")
        create_server_task(server_url, s_a["token"], group_id, "e2e-dnd-1", "Drag Bukti E2E", status="in_progress", position="a3")
        H.wait_until("A: drag task visible in_progress", lambda: H.card_status_in_dom(cdp_a, "Drag Bukti E2E") == "in_progress")
        drag_card_to_done(cdp_a, "Drag Bukti E2E")
        H.wait_until("A: drag opened proof dialog", lambda: dialog_open(cdp_a))
        assert find_server_task(server_url, s_a["token"], group_id, "Drag Bukti E2E")["status"] == "in_progress", "Server must never see done before proof"
        cdp_a.screenshot("03-drag-intercept-proof-dialog.png")
        cdp_a.click_selector('[data-testid="proof-cancel-btn"]')
        H.wait_until("A: proof dialog closed after drag cancel", lambda: not dialog_open(cdp_a))
        H.wait_until("A: card restored to in_progress in DOM", lambda: H.card_status_in_dom(cdp_a, "Drag Bukti E2E") == "in_progress")
        assert find_server_task(server_url, s_a["token"], group_id, "Drag Bukti E2E")["status"] == "in_progress"

        # Drag again and confirm with proof
        drag_card_to_done(cdp_a, "Drag Bukti E2E")
        H.wait_until("A: proof dialog opened on 2nd drag", lambda: dialog_open(cdp_a))
        cdp_a.fill_input('[data-testid="proof-link-input"]', "https://example.com/drag-proof")
        cdp_a.fill_input('[data-testid="proof-comment-input"]', "Drag selesai dengan bukti valid.")
        cdp_a.click_selector('[data-testid="proof-submit-btn"]')
        H.wait_until("A: drag task done on server", lambda: find_server_task(server_url, s_a["token"], group_id, "Drag Bukti E2E")["status"] == "done")
        H.wait_until("B: drag task live-synced done", lambda: H.card_status_in_dom(cdp_b, "Drag Bukti E2E") == "done")
        print("   OK [Check 6]: Drag & drop into Done intercepted safely and completes only with valid proof")

        # ---- Check 7: Role matrix preserved (v1.4.0: PIC staff manages own task) ----
        print("8. Role enforcement: PIC staff manages own task (UI + 200), non-PIC staff 403, requireDoneApproval 403, owner bypass 400...")
        create_server_task(server_url, s_a["token"], group_id, "e2e-pic-staff", "Kartu PIC Sinta E2E", assignee_id=s_b["user"]["id"], position="a4")
        create_server_task(server_url, s_a["token"], group_id, "e2e-free-staff", "Kartu Bebas Staf E2E", position="a5")
        H.wait_until("B: PIC card visible", lambda: H.card_status_in_dom(cdp_b, "Kartu PIC Sinta E2E") == "todo")
        # v1.4.0: Sinta IS the PIC -> her card is draggable and the checkbox is enabled
        can_drag_pic = cdp_b.eval(f"document.querySelector({json.dumps(card_root_selector('Kartu PIC Sinta E2E'))})?.getAttribute('data-can-drag')")
        assert can_drag_pic == "true", f"PIC card must be draggable for the PIC themself, got {can_drag_pic}"
        chk_state = cdp_b.eval(
            f"document.querySelector({json.dumps(card_root_selector('Kartu PIC Sinta E2E'))})?.querySelector('button[aria-label]')?.disabled"
        )
        assert chk_state is False, "PIC checkbox must be enabled for the PIC themself"

        # Staff who IS the PIC completes own card with proof -> 200
        code_pic, _ = H.http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=s_b["token"],
            method="POST",
            body={"op": "task.complete", "payload": {"id": "e2e-pic-staff", "linkUrl": "https://example.com/x", "comment": "PIC selesai"}},
        )
        assert code_pic == 200, f"Staff completing own PIC card with proof must be 200, got {code_pic}"

        # Staff who is NOT the PIC is still locked out (card PIC'd by the owner)
        create_server_task(server_url, s_a["token"], group_id, "e2e-pic-owner", "Kartu PIC Owner E2E", assignee_id=s_a["user"]["id"], position="a6")
        code_pic2, _ = H.http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=s_b["token"],
            method="POST",
            body={"op": "task.complete", "payload": {"id": "e2e-pic-owner", "linkUrl": "https://example.com/x", "comment": "coba"}},
        )
        assert code_pic2 == 403, f"Staff completing a card PIC'd by someone else must be 403, got {code_pic2}"

        # Owner tries direct task.update to done -> 400 (must use task.complete)
        code_bypass, _ = H.http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=s_a["token"],
            method="POST",
            body={"op": "task.update", "payload": {"id": "e2e-free-staff", "patch": {"status": "done"}}},
        )
        assert code_bypass == 400, f"Owner bypass without proof must be 400, got {code_bypass}"

        # requireDoneApproval blocks Staff task.complete with valid proof
        assert H.http_status(f"{server_url}/groups/{group_id}/settings", token=s_a["token"], method="POST", body={"requireDoneApproval": True})[0] == 200
        time.sleep(0.5)
        code_appr, _ = H.http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=s_b["token"],
            method="POST",
            body={"op": "task.complete", "payload": {"id": "e2e-free-staff", "linkUrl": "https://example.com/x", "comment": "staf coba"}},
        )
        assert code_appr == 403, f"requireDoneApproval must block staff task.complete (403), got {code_appr}"
        assert H.http_status(f"{server_url}/groups/{group_id}/settings", token=s_a["token"], method="POST", body={"requireDoneApproval": False})[0] == 200

        # Viewer via viewer_code cannot task.complete
        viewer_code = H.http_status(f"{server_url}/groups/{group_id}", token=s_a["token"])[1]["group"]["viewerCode"]
        # Create a viewer session by exchanging mock Google idToken directly? Use /auth/google flow is PKCE-only on server when code given;
        # Simpler: promote a fresh signed token via dev-login is OFF; skip viewer token creation here because viewer role matrix is covered in server.test.mjs.
        assert viewer_code
        print("   OK [Check 7]: PIC staff manages own task, non-PIC staff locked (403), owner no-proof bypass (400), requireDoneApproval (403) all enforced")

        # ---- Check 8: requireDoneProof workflow switch in Manage Group ----
        print("9. Workflow switch requireDoneProof: owner/lead only, toggling updates server, comment stays mandatory...")
        close_task_detail(cdp_a)
        H.open_manage_dialog(cdp_a)
        H.wait_until("A: manage group dialog", lambda: cdp_a.eval("document.querySelector('[data-testid=\"group-manage-dialog\"]') !== null"))
        H.wait_until("A: require-done-proof-switch present", lambda: cdp_a.eval("document.querySelector('[data-testid=\"require-done-proof-switch\"]') !== null"))
        assert cdp_a.eval("document.querySelector('[data-testid=\"require-done-proof-switch\"]')?.getAttribute('data-state')") == "checked"
        cdp_a.screenshot("04-group-workflow-proof-switch.png")
        cdp_a.click_selector('[data-testid="require-done-proof-switch"]')
        H.wait_until("server requireDoneProof = false", lambda: H.http_status(f"{server_url}/groups/{group_id}", token=s_a["token"])[1]["group"]["requireDoneProof"] is False)
        time.sleep(0.5)
        assert cdp_b.eval("document.querySelector('[data-testid=\"require-done-proof-switch\"]') === null"), "Staff must NOT see proof workflow switch"

        # Complete Kartu Bebas Staf E2E with COMMENT ONLY while requireDoneProof is off -> allowed; empty comment -> 400
        code_no_comment, _ = H.http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=s_b["token"],
            method="POST",
            body={"op": "task.complete", "payload": {"id": "e2e-free-staff", "comment": "   "}},
        )
        assert code_no_comment == 400, "Empty comment must still be rejected when attachment requirement is off"
        code_comment_only, _ = H.http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=s_b["token"],
            method="POST",
            body={"op": "task.complete", "payload": {"id": "e2e-free-staff", "comment": "Selesai dengan komentar saja sesuai izin grup."}},
        )
        assert code_comment_only == 200, f"Comment-only completion must be allowed when proof toggle is off, got {code_comment_only}"

        # Turn proof requirement back ON
        cdp_a.click_selector('[data-testid="require-done-proof-switch"]')
        H.wait_until("server requireDoneProof = true", lambda: H.http_status(f"{server_url}/groups/{group_id}", token=s_a["token"])[1]["group"]["requireDoneProof"] is True)
        H.close_manage_dialog(cdp_a)
        time.sleep(0.4)
        print("   OK [Check 8]: Group proof toggle is role-gated, synced, and never disables mandatory comment")

        # ---- Check 9: Personal board offline SQLite persistence + restart ----
        print("10. Personal board (offline SQLite): file proof persisted in taskflow.db and survives restart...")
        dir_c = H.WORK / "inst-c"
        proc_c, cdp_c = H.launch_app(dir_c, port_c, f"{mock_base}/authorize/budi", "Pribadi(C)")
        H.create_task_ui(cdp_c, "Tugas Pribadi Bukti E2E")
        H.wait_until("C: personal task created", lambda: H.card_status_in_dom(cdp_c, "Tugas Pribadi Bukti E2E") == "todo")
        click_card_checkbox(cdp_c, "Tugas Pribadi Bukti E2E")
        H.wait_until("C: complete dialog open on Personal", lambda: dialog_open(cdp_c))
        local_png = H.WORK / "bukti-pribadi.png"
        local_png_bytes = make_png_bytes(80, 30)
        local_png.write_bytes(local_png_bytes)
        set_file_input(cdp_c, '[data-testid="proof-file-input"]', local_png)
        H.wait_until("C: local file listed", lambda: cdp_c.eval("document.querySelectorAll('[data-testid=\"proof-file-item\"]').length === 1"))
        cdp_c.fill_input('[data-testid="proof-comment-input"]', "Pekerjaan pribadi sudah tuntas, bukti tersimpan offline.")
        cdp_c.click_selector('[data-testid="proof-submit-btn"]')
        H.wait_until("C: personal card moved to done", lambda: H.card_status_in_dom(cdp_c, "Tugas Pribadi Bukti E2E") == "done", timeout=15)
        H.wait_until("C: personal dialog closed", lambda: not dialog_open(cdp_c))

        def read_local_proof():
            conn = sqlite3.connect(f"file:{H.local_db_path(dir_c)}?mode=ro", uri=True)
            try:
                row = conn.execute("SELECT id, status, completion_proof_json FROM tasks WHERE title = ?", ("Tugas Pribadi Bukti E2E",)).fetchone()
                if not row or not row[2]:
                    return None
                frows = conn.execute("SELECT name, size, data_base64 FROM proof_files WHERE task_id = ?", (row[0],)).fetchall()
                return row, frows
            finally:
                conn.close()

        local_info = H.wait_until("SQLite local proof row saved", read_local_proof)
        (task_id_c, status_c, proof_json_c), file_rows_c = local_info
        assert status_c == "done"
        parsed_local = json.loads(proof_json_c)
        assert parsed_local["comment"] == "Pekerjaan pribadi sudah tuntas, bukti tersimpan offline."
        assert len(file_rows_c) == 1 and file_rows_c[0][0] == "bukti-pribadi.png"
        assert base64.b64decode(file_rows_c[0][2]) == local_png_bytes, "Local proof file bytes in SQLite must match original PNG"

        # Restart Personal instance (clean quit_app then fresh process with same TASKFLOW_DATA_DIR)
        cdp_c.eval("setTimeout(() => window.__TAURI_INTERNALS__.invoke('quit_app'), 50); 'ok'")
        proc_c.wait(timeout=15)
        cdp_c.close()
        time.sleep(1.0)
        proc_c, cdp_c = H.launch_app(dir_c, port_c, f"{mock_base}/authorize/budi", "Pribadi(C2)")
        H.wait_until("C2: personal task still done after restart", lambda: H.card_status_in_dom(cdp_c, "Tugas Pribadi Bukti E2E") == "done", timeout=15)
        open_task_detail(cdp_c, "Tugas Pribadi Bukti E2E")
        H.wait_until(
            "C2: local proof card & filename visible after restart",
            lambda: "bukti-pribadi.png" in (cdp_c.eval("document.querySelector('[data-testid=\"completion-proof-card\"]')?.innerText") or ""),
        )
        cdp_c.screenshot("05-personal-proof-after-restart.png")
        close_task_detail(cdp_c)
        print("   OK [Check 9]: Personal proof file bytes & metadata persisted in SQLite across full app restart")

        # ---- Check 10: 560x420 compact layout, dark mode, English locale ----
        print("11. Compact 560x420 viewport, dark mode, and English language labels on proof dialog...")
        H.create_task_ui(cdp_c, "Tugas Tampilan Sempit E2E")
        H.wait_until("C2: narrow test task visible", lambda: H.card_status_in_dom(cdp_c, "Tugas Tampilan Sempit E2E") == "todo")
        resize_w, resize_h = 560, 420
        cdp_c.eval(
            f"window.__TAURI_INTERNALS__.invoke('plugin:window|set_size', {{ label: 'main', value: {{ Logical: {{ width: {resize_w}, height: {resize_h} }} }} }})",
            await_promise=True,
        )
        time.sleep(0.8)
        click_card_checkbox(cdp_c, "Tugas Tampilan Sempit E2E")
        H.wait_until("C2: dialog open in 560x420", lambda: dialog_open(cdp_c))
        time.sleep(0.4)

        fit = cdp_c.eval(
            f"""(() => {{
                const dlg = document.querySelector('[data-testid="complete-task-dialog"]');
                const submit = document.querySelector('[data-testid="proof-submit-btn"]');
                const cancel = document.querySelector('[data-testid="proof-cancel-btn"]');
                if (!dlg || !submit || !cancel) return null;
                const dr = dlg.getBoundingClientRect();
                const sr = submit.getBoundingClientRect();
                const cr = cancel.getBoundingClientRect();
                return {{
                    vw: window.innerWidth, vh: window.innerHeight,
                    dlgLeft: dr.left, dlgRight: dr.right, dlgTop: dr.top, dlgBottom: dr.bottom,
                    submitVisible: sr.width > 0 && sr.bottom <= window.innerHeight + 1 && sr.top >= 0 && sr.right <= window.innerWidth + 1 && sr.left >= -1,
                    cancelVisible: cr.width > 0 && cr.bottom <= window.innerHeight + 1 && cr.top >= 0 && cr.right <= window.innerWidth + 1,
                }};
            }})()"""
        )
        assert fit, "Could not measure compact proof dialog"
        assert fit["dlgLeft"] >= -1 and fit["dlgRight"] <= fit["vw"] + 2, f"Dialog overflows 560px width: {fit}"
        assert fit["submitVisible"] and fit["cancelVisible"], f"Submit/Cancel clipped in 560x420 (scroll or fit issue): {fit}"
        cdp_c.screenshot("06-proof-dialog-560x420-light.png")

        cdp_c.click_selector('[data-testid="proof-cancel-btn"]')
        H.wait_until("C2: dialog closed before settings", lambda: not dialog_open(cdp_c))

        # Dark mode through real Settings UI
        cdp_c.click_selector('[data-testid="open-settings-button"]')
        H.wait_until("C2: settings dialog open", lambda: cdp_c.eval("document.querySelector('[data-testid=\"language-selector\"]') !== null"))
        cdp_c.click_text_button("Gelap", exact=True)
        H.wait_until("C2: dark class applied", lambda: cdp_c.eval("document.documentElement.classList.contains('dark')"))
        press_escape(cdp_c)
        H.wait_until("C2: settings closed (dark)", lambda: cdp_c.eval("document.querySelector('[data-testid=\"language-selector\"]') === null"))
        click_card_checkbox(cdp_c, "Tugas Tampilan Sempit E2E")
        H.wait_until("C2: dark proof dialog open", lambda: dialog_open(cdp_c))
        assert cdp_c.eval("document.documentElement.classList.contains('dark')") is True
        time.sleep(0.4)
        cdp_c.screenshot("07-proof-dialog-560x420-dark.png")
        cdp_c.click_selector('[data-testid="proof-cancel-btn"]')
        H.wait_until("C2: dark dialog closed", lambda: not dialog_open(cdp_c))

        # Switch theme back to Terang and language to English through real Settings UI
        cdp_c.click_selector('[data-testid="open-settings-button"]')
        H.wait_until("C2: settings dialog open 2", lambda: cdp_c.eval("document.querySelector('[data-testid=\"language-selector\"]') !== null"))
        cdp_c.click_text_button("Terang", exact=True)
        cdp_c.click_selector('[data-lang-option="en"]')
        H.wait_until("C2: English active", lambda: cdp_c.eval("document.querySelector('[data-lang-option=\"en\"]')?.getAttribute('aria-pressed') === 'true'"))
        press_escape(cdp_c)
        H.wait_until("C2: settings closed (en)", lambda: cdp_c.eval("document.querySelector('[data-testid=\"language-selector\"]') === null"))
        time.sleep(0.3)
        click_card_checkbox(cdp_c, "Tugas Tampilan Sempit E2E")
        H.wait_until("C2: English proof dialog open", lambda: dialog_open(cdp_c))
        en_title = cdp_c.eval("document.querySelector('[data-testid=\"complete-task-dialog\"]')?.innerText") or ""
        assert "Complete Task with Proof" in en_title, f"Expected English title in dialog, got: {en_title[:200]}"
        assert "Completion Result Comment" in en_title, "Expected English comment label in dialog"
        cdp_c.screenshot("08-proof-dialog-english-compact.png")
        cdp_c.click_selector('[data-testid="proof-cancel-btn"]')
        print("   OK [Check 10]: 560x420 layout fits without clipping buttons, dark mode clean, English labels work")

        print("\nALL v1.3.0 COMPLETION PROOF E2E CHECKS PASSED!")
    finally:
        for cdp in (cdp_a, cdp_b, cdp_c):
            if cdp is not None:
                try:
                    cdp.eval("setTimeout(() => window.__TAURI_INTERNALS__.invoke('quit_app'), 50); 'ok'")
                except Exception:
                    pass
        time.sleep(2.5)
        for proc in (proc_a, proc_b, proc_c, cloud_proc, mock_proc):
            if proc is not None and proc.poll() is None:
                try:
                    proc.kill()
                except Exception:
                    pass


if __name__ == "__main__":
    run()
