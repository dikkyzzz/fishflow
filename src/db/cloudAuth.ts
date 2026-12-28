import { getDatabase, isTauriRuntime } from "./client";
import type { UserProfile } from "@/types";

const SESSION_KEY = "cloud_auth_session_v1";
const PREFS_KEY = "cloud_server_prefs_v1";

/** Web runtime reuses the same well-known keys in localStorage (no SQLite there). */
const WEB_SESSION_KEY = "fishflow.web.cloud_auth_session_v1";
const WEB_PREFS_KEY = "fishflow.web.cloud_server_prefs_v1";

export interface StoredCloudSession {
  token: string;
  user: UserProfile;
  serverUrl: string;
}

export interface CloudPrefs {
  serverUrl: string;
  googleClientId: string;
  /** v1.5.0: Google OAuth "Web application" client id used by the web build. */
  googleWebClientId: string;
}

export const DEFAULT_CLOUD_SERVER_URL =
  (import.meta.env.VITE_TASKFLOW_SERVER_URL as string | undefined)?.trim() || "https://api.realfish.biz.id";

export function normalizeServerUrl(url: string): string {
  return (url || "").trim().replace(/\/+$/, "");
}

// ---------------------------------------------------------------------------
// Web (localStorage) backend
// ---------------------------------------------------------------------------

function webReadJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function webWriteJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage quota / private mode — best effort
  }
}

function webRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

export async function loadStoredSession(): Promise<StoredCloudSession | null> {
  if (!isTauriRuntime()) {
    const parsed = webReadJson<StoredCloudSession>(WEB_SESSION_KEY);
    if (!parsed?.token || !parsed?.user?.id) return null;
    return { ...parsed, serverUrl: normalizeServerUrl(parsed.serverUrl) };
  }
  try {
    const db = await getDatabase();
    const rows = await db.select<Array<{ value: string }>>(
      "SELECT value FROM app_settings WHERE key = $1",
      [SESSION_KEY],
    );
    if (!rows.length) return null;
    const parsed = JSON.parse(rows[0].value) as StoredCloudSession;
    if (!parsed?.token || !parsed?.user?.id) return null;
    return { ...parsed, serverUrl: normalizeServerUrl(parsed.serverUrl) };
  } catch {
    return null;
  }
}

export async function saveStoredSession(session: StoredCloudSession): Promise<void> {
  if (!isTauriRuntime()) {
    webWriteJson(WEB_SESSION_KEY, session);
    return;
  }
  const db = await getDatabase();
  await db.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ($1, $2)", [
    SESSION_KEY,
    JSON.stringify(session),
  ]);
}

export async function clearStoredSession(): Promise<void> {
  if (!isTauriRuntime()) {
    webRemove(WEB_SESSION_KEY);
    return;
  }
  const db = await getDatabase();
  await db.execute("DELETE FROM app_settings WHERE key = $1", [SESSION_KEY]);
}

// ---------------------------------------------------------------------------
// Cloud prefs
// ---------------------------------------------------------------------------

export async function loadCloudPrefs(): Promise<CloudPrefs> {
  const fallback = (): CloudPrefs => ({
    serverUrl: DEFAULT_CLOUD_SERVER_URL,
    googleClientId: "",
    googleWebClientId: "",
  });
  if (!isTauriRuntime()) {
    const parsed = webReadJson<Partial<CloudPrefs>>(WEB_PREFS_KEY);
    if (!parsed) return fallback();
    return {
      serverUrl: normalizeServerUrl(parsed.serverUrl || DEFAULT_CLOUD_SERVER_URL),
      googleClientId: (parsed.googleClientId || "").trim(),
      googleWebClientId: (parsed.googleWebClientId || "").trim(),
    };
  }
  try {
    const db = await getDatabase();
    const rows = await db.select<Array<{ value: string }>>(
      "SELECT value FROM app_settings WHERE key = $1",
      [PREFS_KEY],
    );
    if (!rows.length) return fallback();
    const parsed = JSON.parse(rows[0].value) as Partial<CloudPrefs>;
    return {
      serverUrl: normalizeServerUrl(parsed.serverUrl || DEFAULT_CLOUD_SERVER_URL),
      googleClientId: (parsed.googleClientId || "").trim(),
      googleWebClientId: (parsed.googleWebClientId || "").trim(),
    };
  } catch {
    return fallback();
  }
}

export async function saveCloudPrefs(prefs: CloudPrefs): Promise<void> {
  if (!isTauriRuntime()) {
    webWriteJson(WEB_PREFS_KEY, prefs);
    return;
  }
  const db = await getDatabase();
  await db.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ($1, $2)", [
    PREFS_KEY,
    JSON.stringify(prefs),
  ]);
}
