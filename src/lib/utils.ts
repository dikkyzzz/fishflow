import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { getIntlLocale, getRuntimeLanguage } from "@/i18n/runtimeLang";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatRelativeTime(iso: string): string {
  const date = new Date(iso);
  const now = Date.now();
  const diffMs = now - date.getTime();
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const isId = getRuntimeLanguage() === "id";
  const locale = getIntlLocale();

  if (Number.isNaN(date.getTime())) return "";
  if (diffMs < minute) return isId ? "Baru saja" : "Just now";
  if (diffMs < hour)
    return isId ? `${Math.floor(diffMs / minute)} mnt lalu` : `${Math.floor(diffMs / minute)}m ago`;
  if (diffMs < day)
    return isId ? `${Math.floor(diffMs / hour)} jam lalu` : `${Math.floor(diffMs / hour)}h ago`;
  if (diffMs < 7 * day)
    return isId ? `${Math.floor(diffMs / day)} hr lalu` : `${Math.floor(diffMs / day)}d ago`;
  return date.toLocaleDateString(locale, { month: "short", day: "numeric" });
}

export function createId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
