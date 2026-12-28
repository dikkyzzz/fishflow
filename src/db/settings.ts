import { getDatabase, isTauriRuntime } from "./client";
import { DEFAULT_SETTINGS, type AppSettings } from "@/types";

const SETTINGS_KEY = "app_settings";
const LOCAL_CACHE_KEY = "taskflow.settings.cache.v1";

export function readCachedSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(LOCAL_CACHE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return mergeSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/** Set runtime language immediately (also called from non-React paths). */
export function readInitialLanguage(): "id" | "en" {
  const cached = readCachedSettings();
  return cached.language === "en" ? "en" : "id";
}

export function writeCachedSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors; SQLite remains source of truth
  }
}

function mergeSettings(raw: Partial<AppSettings> | null | undefined): AppSettings {
  const language = raw?.language === "en" || raw?.language === "id" ? raw.language : "id";
  return {
    ...DEFAULT_SETTINGS,
    ...(raw ?? {}),
    language,
    collapsedColumns: {
      ...DEFAULT_SETTINGS.collapsedColumns,
      ...(raw?.collapsedColumns ?? {}),
    },
  };
}

export async function loadSettings(): Promise<AppSettings> {
  if (!isTauriRuntime()) {
    // Web: localStorage cache is the source of truth
    const cached = readCachedSettings();
    return cached;
  }
  const db = await getDatabase();
  const rows = await db.select<Array<{ value: string }>>(
    "SELECT value FROM app_settings WHERE key = $1",
    [SETTINGS_KEY],
  );
  if (rows.length === 0) {
    const defaults: AppSettings = { ...DEFAULT_SETTINGS };
    await saveSettings(defaults);
    return defaults;
  }
  try {
    const parsed = JSON.parse(rows[0].value) as Partial<AppSettings>;
    const merged = mergeSettings(parsed);
    writeCachedSettings(merged);
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  writeCachedSettings(settings);
  if (!isTauriRuntime()) return; // Web: localStorage cache already written
  const db = await getDatabase();
  await db.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ($1, $2)", [
    SETTINGS_KEY,
    JSON.stringify(settings),
  ]);
}
