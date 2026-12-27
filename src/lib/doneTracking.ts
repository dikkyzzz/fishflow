import type { Language, Task } from "@/types";
import { getTaskAssignees } from "@/lib/assignees";
import { startOfDay } from "@/lib/deadline";

// ---------------------------------------------------------------------------
// v1.4.2: done-task tracking helpers — completion-date filter, daily summary
// text, and archive CSV. All pure; unit tested in doneTracking.test.ts.
// ---------------------------------------------------------------------------

/** Epoch ms of the task's completion stamp, or null when absent/invalid. */
export function taskCompletedAtMs(task: Task): number | null {
  if (!task.completedAt) return null;
  const ts = Date.parse(task.completedAt);
  return Number.isFinite(ts) ? ts : null;
}

/** Local YYYY-MM-DD key for an epoch ms value. */
export function localDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Whether a done task passes the completion-date filter. Non-done tasks are
 * never affected (the filter only narrows the Selesai column).
 */
export function matchesDoneDateFilter(
  task: Task,
  filter: { doneDate: "all" | "today" | "week" | "date"; doneDateValue: string },
  now: Date = new Date(),
): boolean {
  if (task.status !== "done") return true;
  if (filter.doneDate === "all") return true;
  const ts = taskCompletedAtMs(task);
  if (ts === null) return false;
  const today0 = startOfDay(now).getTime();
  const day0 = startOfDay(new Date(ts)).getTime();
  switch (filter.doneDate) {
    case "today":
      return day0 === today0;
    case "week":
      // Rolling window: today plus the previous 6 days.
      return day0 <= today0 && day0 >= today0 - 6 * 86_400_000;
    case "date":
      return Boolean(filter.doneDateValue) && localDateKey(ts) === filter.doneDateValue;
  }
}

export interface DoneEntry {
  task: Task;
  completedAtMs: number;
}

/** Done tasks completed on the given local date key, oldest first. */
export function buildDailyEntries(tasks: readonly Task[], dateKey: string): DoneEntry[] {
  return tasks
    .filter((t) => t.status === "done")
    .map((t) => ({ task: t, completedAtMs: taskCompletedAtMs(t) }))
    .filter((e): e is DoneEntry => e.completedAtMs !== null && localDateKey(e.completedAtMs) === dateKey)
    .sort((a, b) => a.completedAtMs - b.completedAtMs);
}

/** All done tasks with a completion stamp, newest first (archive view). */
export function buildArchiveEntries(tasks: readonly Task[]): DoneEntry[] {
  return tasks
    .filter((t) => t.status === "done")
    .map((t) => ({ task: t, completedAtMs: taskCompletedAtMs(t) }))
    .filter((e): e is DoneEntry => e.completedAtMs !== null)
    .sort((a, b) => b.completedAtMs - a.completedAtMs);
}

function localeOf(lang: Language): string {
  return lang === "en" ? "en-US" : "id-ID";
}

/** Compact "28 Des" / "Dec 28" label for done cards and report headers. */
export function formatDoneDate(ms: number, lang: Language = "id"): string {
  return new Intl.DateTimeFormat(localeOf(lang), { day: "numeric", month: "short" }).format(new Date(ms));
}

function entryPicNames(task: Task): string {
  return getTaskAssignees(task)
    .map((a) => a.name)
    .join(", ");
}

const PRIORITY_LABEL: Record<Task["priority"], { id: string; en: string }> = {
  high: { id: "Tinggi", en: "High" },
  medium: { id: "Sedang", en: "Medium" },
  low: { id: "Rendah", en: "Low" },
};

/**
 * Ready-to-paste daily summary text, e.g.
 *
 * Laporan Task Selesai — 28 Des 2026
 * Total: 3 task selesai
 *
 * 1. 09:30 • Judul task (Prioritas Tinggi) — PIC: Budi
 */
export function buildDailySummaryText(entries: readonly DoneEntry[], lang: Language = "id"): string {
  const locale = localeOf(lang);
  const headerDate = entries.length
    ? new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(
        new Date(entries[0].completedAtMs),
      )
    : "";
  const totalLabel = lang === "en" ? "Total: {n} completed task(s)" : "Total: {n} task selesai";
  const lines: string[] = [];
  lines.push(`${lang === "en" ? "Completed Tasks Report" : "Laporan Task Selesai"} — ${headerDate}`.trimEnd());
  lines.push(totalLabel.replace("{n}", String(entries.length)));
  if (entries.length) lines.push("");
  entries.forEach((e, i) => {
    const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(new Date(e.completedAtMs));
    const prio = PRIORITY_LABEL[e.task.priority][lang];
    const pics = entryPicNames(e.task);
    const picPart = pics ? ` — ${lang === "en" ? "PIC" : "PIC"}: ${pics}` : "";
    lines.push(`${i + 1}. ${time} • ${e.task.title} (${lang === "en" ? "Priority" : "Prioritas"} ${prio})${picPart}`);
  });
  return lines.join("\n");
}

function csvCell(value: string): string {
  const v = value ?? "";
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/**
 * Archive CSV (BOM + CRLF so Excel opens it cleanly). Locale-aware headers.
 * `search`/range filtering is the caller's job (dialog state).
 */
export function buildArchiveCsv(entries: readonly DoneEntry[], lang: Language = "id"): string {
  const header =
    lang === "en"
      ? ["completed_date", "completed_time", "title", "assignees", "priority"]
      : ["tanggal_selesai", "jam", "judul", "pic", "prioritas"];
  const dateFmt = new Intl.DateTimeFormat(localeOf(lang), { day: "2-digit", month: "2-digit", year: "numeric" });
  const timeFmt = new Intl.DateTimeFormat(localeOf(lang), { hour: "2-digit", minute: "2-digit" });
  const rows = entries.map((e) => {
    const d = new Date(e.completedAtMs);
    return [
      dateFmt.format(d),
      timeFmt.format(d),
      e.task.title,
      entryPicNames(e.task),
      PRIORITY_LABEL[e.task.priority][lang],
    ]
      .map(csvCell)
      .join(",");
  });
  return "\uFEFF" + [header.join(","), ...rows].join("\r\n") + "\r\n";
}

/** Case-insensitive haystack for archive search: title, PIC names, comments. */
export function archiveHaystack(task: Task): string {
  const comments = (task.comments || []).map((c) => c.text).join("\n");
  return `${task.title}\n${entryPicNames(task)}\n${comments}`.toLowerCase();
}
