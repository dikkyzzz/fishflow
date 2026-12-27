import { describe, expect, it } from "vitest";
import type { Task } from "@/types";
import {
  buildArchiveCsv,
  buildArchiveEntries,
  buildDailyEntries,
  buildDailySummaryText,
  formatDoneDate,
  localDateKey,
  matchesDoneDateFilter,
  taskCompletedAtMs,
} from "@/lib/doneTracking";

function task(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: `Tugas ${id}`,
    description: "",
    status: "todo",
    priority: "medium",
    deadline: null,
    position: "a0",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    completedAt: null,
    ...overrides,
  };
}

// Fixed "now": Wed 2026-12-23 10:00 local.
const NOW = new Date(2026, 11, 23, 10, 0, 0, 0);

const iso = (y: number, m: number, d: number, h = 9, min = 0) => {
  // Local-time ISO string without Z so Date.parse reads it as local time.
  const mm = String(m).padStart(2, "0");
  const dd = String(d).padStart(2, "0");
  const hh = String(h).padStart(2, "0");
  const mi = String(min).padStart(2, "0");
  return `${y}-${mm}-${dd}T${hh}:${mi}`;
};

describe("matchesDoneDateFilter (done completion-date filter)", () => {
  const doneToday = task("t1", { status: "done", completedAt: iso(2026, 12, 23, 8) });
  const doneYesterday = task("t2", { status: "done", completedAt: iso(2026, 12, 22, 17) });
  const doneOld = task("t3", { status: "done", completedAt: iso(2026, 12, 10, 12) });
  const todo = task("t4");

  it("never hides tasks that are not done", () => {
    for (const doneDate of ["all", "today", "week", "date"] as const) {
      expect(matchesDoneDateFilter(todo, { doneDate, doneDateValue: "2026-12-23" }, NOW)).toBe(true);
    }
  });

  it("'today' only keeps tasks completed today", () => {
    expect(matchesDoneDateFilter(doneToday, { doneDate: "today", doneDateValue: "" }, NOW)).toBe(true);
    expect(matchesDoneDateFilter(doneYesterday, { doneDate: "today", doneDateValue: "" }, NOW)).toBe(false);
  });

  it("'week' keeps the rolling last 7 days including today", () => {
    expect(matchesDoneDateFilter(doneToday, { doneDate: "week", doneDateValue: "" }, NOW)).toBe(true);
    expect(matchesDoneDateFilter(doneYesterday, { doneDate: "week", doneDateValue: "" }, NOW)).toBe(true);
    const sixDaysAgo = task("t5", { status: "done", completedAt: iso(2026, 12, 17, 23) });
    const sevenDaysAgo = task("t6", { status: "done", completedAt: iso(2026, 12, 16, 23) });
    expect(matchesDoneDateFilter(sixDaysAgo, { doneDate: "week", doneDateValue: "" }, NOW)).toBe(true);
    expect(matchesDoneDateFilter(sevenDaysAgo, { doneDate: "week", doneDateValue: "" }, NOW)).toBe(false);
    expect(matchesDoneDateFilter(doneOld, { doneDate: "week", doneDateValue: "" }, NOW)).toBe(false);
  });

  it("'date' matches the exact local calendar day", () => {
    expect(matchesDoneDateFilter(doneYesterday, { doneDate: "date", doneDateValue: "2026-12-22" }, NOW)).toBe(true);
    expect(matchesDoneDateFilter(doneYesterday, { doneDate: "date", doneDateValue: "2026-12-23" }, NOW)).toBe(false);
  });

  it("tasks without a completion stamp only pass with 'all'", () => {
    const noStamp = task("t7", { status: "done", completedAt: null });
    expect(matchesDoneDateFilter(noStamp, { doneDate: "all", doneDateValue: "" }, NOW)).toBe(true);
    expect(matchesDoneDateFilter(noStamp, { doneDate: "today", doneDateValue: "" }, NOW)).toBe(false);
  });

  it("treats late-night stamps near midnight on the correct local day", () => {
    const justBeforeMidnight = task("t8", { status: "done", completedAt: iso(2026, 12, 22, 23, 59) });
    expect(matchesDoneDateFilter(justBeforeMidnight, { doneDate: "today", doneDateValue: "" }, NOW)).toBe(false);
    expect(matchesDoneDateFilter(justBeforeMidnight, { doneDate: "date", doneDateValue: "2026-12-22" }, NOW)).toBe(true);
  });
});

describe("daily entries & summary text", () => {
  const entries = buildDailyEntries(
    [
      task("a", { title: "Laporan pagi", status: "done", completedAt: iso(2026, 12, 23, 9, 5), priority: "high", assigneeId: "u1", assigneeName: "Budi" }),
      task("b", { title: "Rapat sore", status: "done", completedAt: iso(2026, 12, 23, 16, 30) }),
      task("c", { title: "Kemarin", status: "done", completedAt: iso(2026, 12, 22, 10) }),
      task("d"), // not done
    ],
    "2026-12-23",
  );

  it("collects only that day's done tasks, oldest first", () => {
    expect(entries.map((e) => e.task.title)).toEqual(["Laporan pagi", "Rapat sore"]);
  });

  it("builds a copy-ready summary with numbering, time, priority and PIC", () => {
    const text = buildDailySummaryText(entries, "id");
    expect(text).toContain("Laporan Task Selesai —");
    expect(text).toContain("Total: 2 task selesai");
    expect(text).toMatch(/1\. 09[.:]05 • Laporan pagi \(Prioritas Tinggi\) — PIC: Budi/);
    expect(text).toMatch(/2\. 16[.:]30 • Rapat sore \(Prioritas Sedang\)/);
  });

  it("localizes to English", () => {
    const text = buildDailySummaryText(entries, "en");
    expect(text).toContain("Completed Tasks Report —");
    expect(text).toContain("Total: 2 completed task(s)");
    expect(text).toContain("(Priority High)");
  });

  it("handles an empty day", () => {
    const text = buildDailySummaryText([], "id");
    expect(text).toContain("Total: 0 task selesai");
  });
});

describe("archive", () => {
  const tasks = [
    task("old", { title: "Task lama", status: "done", completedAt: iso(2026, 12, 10, 8) }),
    task("new", { title: 'Task "baru", dengan koma', status: "done", completedAt: iso(2026, 12, 23, 9) }),
    task("open", { title: "Belum selesai" }),
  ];

  it("lists done tasks newest first", () => {
    expect(buildArchiveEntries(tasks).map((e) => e.task.id)).toEqual(["new", "old"]);
  });

  it("escapes CSV cells and emits a BOM + header + rows", () => {
    const csv = buildArchiveCsv(buildArchiveEntries(tasks), "id");
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("tanggal_selesai,jam,judul,pic,prioritas");
    expect(csv).toContain('"Task ""baru"", dengan koma"');
    expect(csv).toContain("Task lama");
  });

  it("uses English headers for en", () => {
    const csv = buildArchiveCsv(buildArchiveEntries(tasks), "en");
    expect(csv).toContain("completed_date,completed_time,title,assignees,priority");
  });
});

describe("helpers", () => {
  it("taskCompletedAtMs returns null for missing/invalid stamps", () => {
    expect(taskCompletedAtMs(task("x"))).toBeNull();
    expect(taskCompletedAtMs(task("x", { status: "done", completedAt: "bukan-tanggal" }))).toBeNull();
    expect(taskCompletedAtMs(task("x", { status: "done", completedAt: iso(2026, 12, 1, 8) }))).toBeTypeOf("number");
  });

  it("localDateKey formats zero-padded local dates", () => {
    expect(localDateKey(new Date(2026, 0, 5, 7, 30).getTime())).toBe("2026-01-05");
  });

  it("formatDoneDate renders compact labels", () => {
    const ms = new Date(2026, 11, 28, 9).getTime();
    expect(formatDoneDate(ms, "id")).toMatch(/28/);
    expect(formatDoneDate(ms, "id")).toMatch(/Des/);
    expect(formatDoneDate(ms, "en")).toMatch(/Dec/);
  });
});
