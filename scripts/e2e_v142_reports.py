"""
End-to-end verification for FishFlow v1.4.2 done-task tracking (two real desktop instances).

Covers:
  1. Done-column completion-date filter in the filter popover (Hari ini / 7 hari / pilih tanggal)
     — narrows ONLY the done column, non-done tasks stay visible.
  2. "Selesai <tanggal>" chip on done cards (card-done-date).
  3. Reports dialog (toolbar Laporan button):
     - Daily tab: entry list + copy-ready summary preview + "Salin Ringkasan" toast.
     - Archive tab: search box, date range (from/to), count, CSV export button state.
  4. Backdating a completed task to yesterday via task.update completedAt (server-op path)
     drives the filter/report/archive behavior.

Usage:
  python scripts/e2e_v142_reports.py [path-to-fishflow.exe]
"""
from __future__ import annotations

import json
import shutil
import socket
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import e2e_collab as H  # noqa: E402

WORK = ROOT / ".toolchains" / "e2e-v142"
SHOTS = WORK / "screenshots"
GROUP_NAME = "Tim Laporan Harian"


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def press_escape(cdp: H.CDP):
    cdp.call("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})
    cdp.call("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27})


def card_root_selector(title: str) -> str:
    return f'div[aria-label={json.dumps("Task: " + title)}]'


def card_visible(cdp: H.CDP, title: str) -> bool:
    return bool(cdp.eval(f"document.querySelector({json.dumps(card_root_selector(title))}) !== null"))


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


def complete_with_comment(cdp: H.CDP, title: str, comment: str):
    click_card_checkbox(cdp, title)
    H.wait_until(f"{cdp.name}: complete dialog open for {title!r}", lambda: cdp.eval("document.querySelector('[data-testid=\"complete-task-dialog\"]') !== null"))
    cdp.fill_input('[data-testid="proof-comment-input"]', comment)
    cdp.click_selector('[data-testid="proof-submit-btn"]')
    H.wait_until(f"{cdp.name}: {title!r} moved to done", lambda: H.card_status_in_dom(cdp, title) == "done", timeout=20)
    H.wait_until(f"{cdp.name}: complete dialog closed", lambda: cdp.eval("document.querySelector('[data-testid=\"complete-task-dialog\"]') === null"))


def read_toasts(cdp: H.CDP) -> list[str]:
    return cdp.eval("[...document.querySelectorAll('[data-sonner-toast]')].map(e => e.innerText)")


def run():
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
        print("1. Starting test-only mock Google OAuth & local Cloud server...")
        mock_log = open(WORK / "mock-google.log", "w", encoding="utf-8")
        mock_proc = subprocess.Popen(
            ["node", str(ROOT / "scripts" / "mock_google.mjs")],
            cwd=str(ROOT),
            env=H.clean_env({"MOCK_GOOGLE_PORT": str(mock_port), "MOCK_GOOGLE_CLIENT_ID": H.CLIENT_ID}),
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
                    "GOOGLE_CLIENT_ID": H.CLIENT_ID,
                    "GOOGLE_AUTH_URL": f"{mock_base}/token",
                    "GOOGLE_JWKS_URL": f"{mock_base}/jwks",
                }
            ),
            stdout=cloud_log,
            stderr=subprocess.STDOUT,
        )
        H.wait_until(
            "Cloud /health >= 1.4.0",
            lambda: str(H.http_status(f"{server_url}/health")[1].get("version", "")).startswith(("1.4.", "1.5.")),
            timeout=15,
        )
        print(f"   OK: local cloud server version {H.http_status(f'{server_url}/health')[1].get('version')}")

        print("2. Launching Budi (Owner A) and Sinta (Staff B) and signing in...")
        proc_a, cdp_a = H.launch_app(WORK / "inst-a", port_a, f"{mock_base}/authorize/budi", "Budi(A)")
        proc_b, cdp_b = H.launch_app(WORK / "inst-b", port_b, f"{mock_base}/authorize/sinta", "Sinta(B)")
        H.sign_in_google(cdp_a, server_url, "Budi Santoso")
        H.sign_in_google(cdp_b, server_url, "Sinta Dewi")

        print("3. Creating group; Sinta joins; proof requirement turned OFF (comment-only completion)...")
        cdp_a.click_selector('[data-testid="group-switcher-trigger"]')
        time.sleep(0.25)
        cdp_a.click_selector('[data-testid="menu-create-group"]')
        H.wait_until("A: create group dialog", lambda: cdp_a.eval("document.querySelector('[data-testid=\"group-name-input\"]') !== null"))
        cdp_a.fill_input('[data-testid="group-name-input"]', GROUP_NAME)
        cdp_a.click_selector('[data-testid="create-group-submit"]')
        H.wait_until(
            "A: switched to new group",
            lambda: GROUP_NAME in (cdp_a.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
        )

        s_a = H.stored_session(WORK / "inst-a")
        groups_a = H.http_status(f"{server_url}/groups", token=s_a["token"])[1]["groups"]
        group = next(g for g in groups_a if g["name"] == GROUP_NAME)
        group_id = group["id"]

        cdp_b.click_selector('[data-testid="group-switcher-trigger"]')
        time.sleep(0.25)
        cdp_b.click_selector('[data-testid="menu-join-group"]')
        H.wait_until("B: join dialog", lambda: cdp_b.eval("document.querySelector('[data-testid=\"invite-code-input\"]') !== null"))
        cdp_b.fill_input('[data-testid="invite-code-input"]', group["code"])
        cdp_b.click_selector('[data-testid="join-group-submit"]')
        H.wait_until(
            "B: switched to cloud group board",
            lambda: GROUP_NAME in (cdp_b.eval("document.querySelector('[data-testid=\"group-switcher-trigger\"]')?.innerText") or ""),
        )

        H.open_manage_dialog(cdp_a)
        H.wait_until("A: require-done-proof-switch present", lambda: cdp_a.eval("document.querySelector('[data-testid=\"require-done-proof-switch\"]') !== null"))
        cdp_a.click_selector('[data-testid="require-done-proof-switch"]')
        H.wait_until(
            "server requireDoneProof = false",
            lambda: H.http_status(f"{server_url}/groups/{group_id}", token=s_a["token"])[1]["group"]["requireDoneProof"] is False,
        )
        H.close_manage_dialog(cdp_a)
        time.sleep(0.4)
        print("   OK: group ready with comment-only completion")

        print("4. Seeding tasks: 2 completed today, 1 stays in progress; backdating one to yesterday...")
        for title in ("Selesaikan Laporan Air", "Kirim Dokumen Log", "Siapkan Presentasi"):
            H.create_task_ui(cdp_a, title)
        H.wait_until("A: seed tasks visible", lambda: all(card_visible(cdp_a, t) for t in ("Selesaikan Laporan Air", "Kirim Dokumen Log", "Siapkan Presentasi")))

        complete_with_comment(cdp_a, "Selesaikan Laporan Air", "Laporan air bulanan sudah final dan dikirim ke tim.")
        complete_with_comment(cdp_a, "Kirim Dokumen Log", "Dokumen log sudah terkirim ke gudang data.")

        # Backdate "Kirim Dokumen Log" to yesterday ~10:00 local time via a server-op patch.
        tz = datetime.now().astimezone().tzinfo
        yesterday_local = datetime.now().replace(tzinfo=tz) - timedelta(days=1)
        yesterday_local = yesterday_local.replace(hour=10, minute=0, second=0, microsecond=0)
        yesterday_iso = yesterday_local.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
        yesterday_key = yesterday_local.strftime("%Y-%m-%d")
        today_key = datetime.now().strftime("%Y-%m-%d")
        # Resolve the real task id by title from the board endpoint, then patch completedAt.
        board = H.http_status(f"{server_url}/groups/{group_id}/board", token=s_a["token"])[1]
        target = next(t for t in board["tasks"] if t["title"] == "Kirim Dokumen Log")
        code, _ = H.http_status(
            f"{server_url}/groups/{group_id}/ops",
            token=s_a["token"],
            method="POST",
            body={"op": "task.update", "payload": {"id": target["id"], "patch": {"completedAt": yesterday_iso}}},
        )
        assert code == 200, f"completedAt backdate op failed: {code}"

        def backdated():
            tasks = H.http_status(f"{server_url}/groups/{group_id}/board", token=s_a["token"])[1]["tasks"]
            t = next((x for x in tasks if x["id"] == target["id"]), None)
            return t is not None and str(t.get("completedAt", "")).startswith(yesterday_key)

        H.wait_until("A: backdated completedAt applied to the board", backdated, timeout=15)
        time.sleep(0.6)
        print(f"   OK: 2 done tasks (today + {yesterday_key}), 1 in progress")

        # ---------- Check 1+2: done-date filter & Selesai chip ----------
        print("5. FEATURE: done-column completion-date filter + 'Selesai <tanggal>' chip...")
        chip = cdp_a.eval(
            """(() => {
                const el = document.querySelector('[data-testid="card-done-date"]');
                return el ? el.textContent.trim() : null;
            })()"""
        )
        assert chip and "Selesai" in chip, f"card-done-date chip missing: {chip!r}"
        print(f"   OK: done card shows chip {chip!r}")

        cdp_a.click_selector('[data-testid="filter-menu-trigger"]')
        H.wait_until("A: done-date filter section", lambda: cdp_a.eval("document.querySelector('[data-testid=\"done-date-filter-section\"]') !== null"))

        # "today": only today's done task; yesterday's hidden; in_progress unaffected
        cdp_a.click_selector('[data-testid="done-date-option-today"]')
        time.sleep(0.4)
        assert card_visible(cdp_a, "Selesaikan Laporan Air"), "today's done task must stay visible with doneDate=today"
        assert not card_visible(cdp_a, "Kirim Dokumen Log"), "yesterday's done task must be hidden with doneDate=today"
        assert card_visible(cdp_a, "Siapkan Presentasi"), "non-done tasks must be unaffected by the done-date filter"
        print("   OK: 'Selesai hari ini' narrows only the done column")

        # "date": exact day
        cdp_a.click_selector('[data-testid="done-date-option-date"]')
        H.wait_until("A: done-date-input visible", lambda: cdp_a.eval("document.querySelector('[data-testid=\"done-date-input\"]') !== null"))
        cdp_a.fill_input('[data-testid="done-date-input"]', yesterday_key)
        time.sleep(0.4)
        assert card_visible(cdp_a, "Kirim Dokumen Log"), "backdated task must match the exact date filter"
        assert not card_visible(cdp_a, "Selesaikan Laporan Air"), "today's task must be hidden when filtering for yesterday"
        cdp_a.screenshot("01-done-date-filter-yesterday.png")
        print(f"   OK: 'Pilih tanggal' {yesterday_key} shows only that day's task")

        # "week" rolling window includes both
        cdp_a.click_selector('[data-testid="done-date-option-week"]')
        time.sleep(0.4)
        assert card_visible(cdp_a, "Selesaikan Laporan Air") and card_visible(cdp_a, "Kirim Dokumen Log"), "both tasks completed within 7 days must be visible"
        # back to all
        cdp_a.click_selector('[data-testid="done-date-option-all"]')
        time.sleep(0.4)
        assert card_visible(cdp_a, "Selesaikan Laporan Air") and card_visible(cdp_a, "Kirim Dokumen Log"), "doneDate=all must show everything"
        press_escape(cdp_a)
        time.sleep(0.3)
        print("   OK: '7 hari terakhir' includes both; 'Semua' restores the full done column")

        # ---------- Check 3: reports dialog (daily + archive) ----------
        print("6. FEATURE: Laporan dialog — daily summary + copy toast...")
        cdp_a.click_selector('[data-testid="done-reports-button"]')
        H.wait_until("A: reports dialog open", lambda: cdp_a.eval("document.querySelector('[data-testid=\"done-reports-dialog\"]') !== null"))
        H.wait_until("A: daily entry listed", lambda: "Selesaikan Laporan Air" in (cdp_a.eval("document.querySelector('[data-testid=\"report-entry-list\"]')?.innerText") or ""))

        preview = cdp_a.eval("document.querySelector('[data-testid=\"report-summary-preview\"]')?.textContent") or ""
        assert "Laporan Task Selesai" in preview, f"summary header missing: {preview!r}"
        assert "Total: 1 task selesai" in preview, f"today total wrong: {preview!r}"
        assert "Selesaikan Laporan Air" in preview, "summary must contain the task title"
        assert "PIC" not in preview, "unassigned task must not show a PIC line"
        print("   OK: daily preview = copy-ready summary for today")

        cdp_a.fill_input('[data-testid="report-date-input"]', yesterday_key)
        time.sleep(0.4)
        preview_y = cdp_a.eval("document.querySelector('[data-testid=\"report-summary-preview\"]')?.textContent") or ""
        assert "Kirim Dokumen Log" in preview_y, f"yesterday summary wrong: {preview_y!r}"
        assert "Total: 1 task selesai" in preview_y, "yesterday total wrong"
        cdp_a.screenshot("02-report-daily-yesterday.png")

        cdp_a.click_selector('[data-testid="report-copy-button"]')
        H.wait_until(
            "copy toast appears",
            lambda: any("disalin" in t for t in read_toasts(cdp_a)),
            timeout=10,
        )
        print("   OK: 'Salin Ringkasan' shows the success toast")

        print("7. FEATURE: Archive tab — search, date range, export button state...")
        cdp_a.click_selector('[data-testid="report-tab-archive"]')
        H.wait_until("A: archive panel", lambda: cdp_a.eval("document.querySelector('[data-testid=\"report-archive-panel\"]') !== null"))
        count_txt = cdp_a.eval("document.querySelector('[data-testid=\"archive-count\"]')?.textContent") or ""
        assert "2" in count_txt, f"archive count must list 2 tasks: {count_txt!r}"
        arch = cdp_a.eval("document.querySelector('[data-testid=\"archive-list\"]')?.innerText") or ""
        assert "Selesaikan Laporan Air" in arch and "Kirim Dokumen Log" in arch, f"archive rows wrong: {arch!r}"

        cdp_a.fill_input('[data-testid="archive-search-input"]', "Laporan")
        time.sleep(0.5)
        count_s = cdp_a.eval("document.querySelector('[data-testid=\"archive-count\"]')?.textContent") or ""
        arch_s = cdp_a.eval("document.querySelector('[data-testid=\"archive-list\"]')?.innerText") or ""
        assert "Selesaikan Laporan Air" in arch_s and "Kirim Dokumen Log" not in arch_s, f"archive search narrows wrong: {arch_s!r}"
        cdp_a.fill_input('[data-testid="archive-search-input"]', " ")
        time.sleep(0.4)

        cdp_a.fill_input('[data-testid="archive-from-input"]', yesterday_key)
        cdp_a.fill_input('[data-testid="archive-to-input"]', yesterday_key)
        time.sleep(0.5)
        arch_r = cdp_a.eval("document.querySelector('[data-testid=\"archive-list\"]')?.innerText") or ""
        assert "Kirim Dokumen Log" in arch_r and "Selesaikan Laporan Air" not in arch_r, f"date range narrows wrong: {arch_r!r}"

        export_disabled = cdp_a.eval("document.querySelector('[data-testid=\"archive-export-button\"]')?.disabled")
        assert export_disabled is False, "export button must be enabled when archive rows exist"
        cdp_a.screenshot("03-report-archive-range.png")
        press_escape(cdp_a)
        H.wait_until("A: reports dialog closed", lambda: cdp_a.eval("document.querySelector('[data-testid=\"done-reports-dialog\"]') === null"))
        print("   OK: archive search + range filter work; CSV export enabled")

        # ---------- Check 4: regression — second member sees synced board & features ----------
        print("8. Regression: staff (B) sees the same done board and reports dialog...")
        H.wait_until("B: both done cards visible", lambda: card_visible(cdp_b, "Selesaikan Laporan Air") and card_visible(cdp_b, "Kirim Dokumen Log"))
        chip_b = cdp_b.eval("document.querySelector('[data-testid=\"card-done-date\"]')?.textContent?.trim()")
        assert chip_b and "Selesai" in chip_b, f"staff done chip missing: {chip_b!r}"
        cdp_b.click_selector('[data-testid="done-reports-button"]')
        H.wait_until("B: reports dialog open", lambda: cdp_b.eval("document.querySelector('[data-testid=\"done-reports-dialog\"]') !== null"))
        H.wait_until("B: daily entry listed", lambda: "Selesaikan Laporan Air" in (cdp_b.eval("document.querySelector('[data-testid=\"report-entry-list\"]')?.innerText") or ""))
        cdp_b.screenshot("04-report-staff-view.png")
        press_escape(cdp_b)
        H.wait_until("B: reports dialog closed", lambda: cdp_b.eval("document.querySelector('[data-testid=\"done-reports-dialog\"]') === null"))
        print("   OK: staff sees identical done dates + reports (live sync)")

        print("\nALL v1.4.2 DONE-TRACKING E2E CHECKS PASSED!")

    finally:
        print("Cleaning up test processes...")
        for cdp in (cdp_a, cdp_b):
            if cdp is not None:
                try:
                    cdp.eval("setTimeout(() => window.__TAURI_INTERNALS__.invoke('quit_app'), 50); 'ok'")
                except Exception:  # noqa: BLE001
                    pass
        time.sleep(2.5)
        for proc in (proc_a, proc_b, mock_proc, cloud_proc):
            if proc is not None and proc.poll() is None:
                proc.kill()


if __name__ == "__main__":
    run()
