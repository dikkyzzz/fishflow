import { getDatabase } from "./client";
import type { UserProfile } from "@/types";

const SESSION_KEY = "cloud_auth_session_v1";
const PREFS_KEY = "cloud_server_prefs_v1";

export interface StoredCloudSession {
  token: string;
  user: UserProfile;
  serverUrl: string;
}

export interface CloudPrefs {
  serverUrl: string;
  googleClientId: string;
}

export const DEFAULT_CLOUD_SERVER_URL =
  (import.meta.env.VITE_TASKFLOW_SERVER_URL as string | undefined)?.trim() || "https://api.realfish.biz.id";

export function normalizeServerUrl(url: string): string {
  return (url || "").trim().replace(/\/+$/, "");
}

export async function loadStoredSession(): Promise<StoredCloudSession | null> {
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
  const db = await getDatabase();
  await db.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ($1, $2)", [
    SESSION_KEY,
    JSON.stringify(session),
  ]);
}

export async function clearStoredSession(): Promise<void> {
  const db = await getDatabase();
  await db.execute("DELETE FROM app_settings WHERE key = $1", [SESSION_KEY]);
}

export async function loadCloudPrefs(): Promise<CloudPrefs> {
  try {
    const db = await getDatabase();
    const rows = await db.select<Array<{ value: string }>>(
      "SELECT value FROM app_settings WHERE key = $1",
      [PREFS_KEY],
    );
    if (!rows.length) return { serverUrl: DEFAULT_CLOUD_SERVER_URL, googleClientId: "" };
    const parsed = JSON.parse(rows[0].value) as Partial<CloudPrefs>;
    return {
      serverUrl: normalizeServerUrl(parsed.serverUrl || DEFAULT_CLOUD_SERVER_URL),
      googleClientId: (parsed.googleClientId || "").trim(),
    };
  } catch {
    return { serverUrl: DEFAULT_CLOUD_SERVER_URL, googleClientId: "" };
  }
}

export async function saveCloudPrefs(prefs: CloudPrefs): Promise<void> {
  const db = await getDatabase();
  await db.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ($1, $2)", [
    PREFS_KEY,
    JSON.stringify(prefs),
  ]);
}
