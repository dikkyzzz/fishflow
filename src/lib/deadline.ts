import { getIntlLocale, getRuntimeLanguage } from "@/i18n/runtimeLang";

export type DeadlineTone = "none" | "overdue" | "today" | "upcoming" | "done";

export interface DeadlineInfo {
  label: string;
  fullLabel: string;
  tone: DeadlineTone;
  isOverdue: boolean;
}

/** Build local `YYYY-MM-DDTHH:mm` string without UTC timezone shift. */
export function toLocalDateTimeValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function parseLocalDateTime(value: string): Date {
  // Format: YYYY-MM-DDTHH:mm
  const [datePart, timePart = "00:00"] = value.split("T");
  const [y, m, d] = datePart.split("-").map(Number);
  const [hh, mm] = timePart.split(":").map(Number);
  return new Date(y, (m || 1) - 1, d || 1, hh || 0, mm || 0, 0, 0);
}

export function combineDateAndTime(dateStr: string, timeStr: string): string {
  return `${dateStr}T${timeStr || "09:00"}`;
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d: Date, days: number): Date {
  const next = new Date(d);
  next.setDate(next.getDate() + days);
  return next;
}

export function getDeadlineInfo(
  deadline: string | null,
  status: string,
  now: Date = new Date(),
): DeadlineInfo | null {
  if (!deadline) return null;
  const date = parseLocalDateTime(deadline);
  if (Number.isNaN(date.getTime())) return null;

  const isId = getRuntimeLanguage() === "id";
  const locale = getIntlLocale();
  const isDone = status === "done";
  const todayStart = startOfDay(now).getTime();
  const dateStart = startOfDay(date).getTime();
  const dayDiff = Math.round((dateStart - todayStart) / 86_400_000);
  const isOverdue = !isDone && date.getTime() < now.getTime();

  const timeStr = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false });
  const dateStr = date.toLocaleDateString(locale, { month: "short", day: "numeric" });
  const fullLabel = date.toLocaleDateString(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  let label: string;
  if (dayDiff === 0) {
    label = isId ? `Hari ini, ${timeStr}` : `Today, ${timeStr}`;
  } else if (dayDiff === 1) {
    label = isId ? `Besok, ${timeStr}` : `Tomorrow, ${timeStr}`;
  } else if (dayDiff === -1) {
    label = isId ? `Kemarin, ${timeStr}` : `Yesterday, ${timeStr}`;
  } else {
    label = `${dateStr}, ${timeStr}`;
  }

  if (isDone) {
    return { label, fullLabel, tone: "done", isOverdue: false };
  }
  if (isOverdue) {
    return { label, fullLabel, tone: "overdue", isOverdue: true };
  }
  if (dayDiff === 0) {
    return { label, fullLabel, tone: "today", isOverdue: false };
  }
  return { label, fullLabel, tone: "upcoming", isOverdue: false };
}

export function isWithinNextDays(deadline: string | null, days: number, now: Date = new Date()): boolean {
  if (!deadline) return false;
  const date = parseLocalDateTime(deadline);
  const todayStart = startOfDay(now).getTime();
  const end = todayStart + days * 86_400_000;
  return date.getTime() < end;
}
