import { useCallback } from "react";
import type { Column, ColumnId, Language, Priority } from "@/types";
import { DEFAULT_COLUMN_TITLES } from "@/types";
import { useSettingsStore } from "@/stores/settingsStore";
import { en, id, type Messages } from "./locales";
import { getRuntimeLanguage } from "./runtimeLang";

const DICTS: Record<Language, Messages> = { id, en };

export function getCurrentLanguage(): Language {
  return getRuntimeLanguage();
}

export type MessageKey = {
  [S in keyof Messages]: `${S & string}.${keyof Messages[S] & string}`;
}[keyof Messages];

function lookup(dict: Messages, path: string): string {
  const parts = path.split(".");
  let cur: unknown = dict;
  for (const p of parts) {
    if (cur && typeof cur === "object" && p in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[p];
    } else {
      return path;
    }
  }
  return typeof cur === "string" ? cur : path;
}

export function formatString(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, key: string) =>
    key in vars ? String(vars[key]) : `{${key}}`,
  );
}

export function translate(
  path: MessageKey,
  vars?: Record<string, string | number>,
  lang?: Language,
): string {
  const language = lang ?? getCurrentLanguage();
  const raw = lookup(DICTS[language] ?? id, path);
  return formatString(raw, vars);
}

/** Non-hook `t()` for stores, pure callbacks, and event handlers. */
export function t(path: MessageKey, vars?: Record<string, string | number>): string {
  return translate(path, vars);
}

/** React hook returning localized strings + active language. Re-renders on language switch. */
export function useI18n() {
  const language = useSettingsStore((s) => s.settings.language ?? "id");
  const tf = useCallback(
    (path: MessageKey, vars?: Record<string, string | number>) => translate(path, vars, language),
    [language],
  );
  return { t: tf, lang: language, locale: language === "id" ? "id-ID" : "en-US" };
}

/** Display localized default title for default columns unless user customized it. */
export function displayColumnTitle(col: Pick<Column, "id" | "title">, lang: Language): string {
  const canonical = DEFAULT_COLUMN_TITLES[col.id];
  if (
    col.title === canonical ||
    col.title === idLabel(col.id, "id") ||
    col.title === idLabel(col.id, "en")
  ) {
    return idLabel(col.id, lang);
  }
  return col.title;
}

function idLabel(id: ColumnId, lang: Language): string {
  const key = id === "todo" ? "todo" : id === "in_progress" ? "inProgress" : "done";
  return DICTS[lang].column[key];
}

export function columnLabelById(id: ColumnId, lang?: Language): string {
  const key = id === "todo" ? "todo" : id === "in_progress" ? "inProgress" : "done";
  return translate(`column.${key}` as MessageKey, undefined, lang);
}

export function priorityLabel(priority: Priority, style: "short" | "option" = "short", lang?: Language): string {
  const map =
    style === "option"
      ? ({ low: "toolbar.low", medium: "toolbar.medium", high: "toolbar.high" } as const)
      : ({ low: "toolbar.lowShort", medium: "toolbar.mediumShort", high: "toolbar.highShort" } as const);
  return translate(map[priority], undefined, lang);
}

export function formatRelativeTimeLocalized(iso: string, lang?: Language): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const language = lang ?? getCurrentLanguage();
  const diffMs = Date.now() - date.getTime();
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (diffMs < minute) return translate("dialogs.justNow", undefined, language);
  if (diffMs < hour)
    return translate("dialogs.minutesAgo", { n: Math.floor(diffMs / minute) }, language);
  if (diffMs < day) return translate("dialogs.hoursAgo", { n: Math.floor(diffMs / hour) }, language);
  if (diffMs < 7 * day) return translate("dialogs.daysAgo", { n: Math.floor(diffMs / day) }, language);
  return date.toLocaleDateString(language === "id" ? "id-ID" : "en-US", {
    month: "short",
    day: "numeric",
    year: date.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined,
  });
}
