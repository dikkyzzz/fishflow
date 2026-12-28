import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { isTauriRuntime } from "@/db/client";
import { normalizeServerUrl } from "@/db/cloudAuth";
import { arrayBufferToBase64 } from "@/desktop/proofFiles";

/**
 * v1.7.0 chat file (attachment) helpers — generalized from v1.6.0 chat images.
 * Any file ≤2 MB can be uploaded via POST /groups/:id/chat-files and is served
 * member-only via GET /groups/:id/chat-files/:fileId with a Bearer header.
 * Images handed out as object URLs for <img> are cached per (groupId, fileId)
 * so scrolling the chat does not refetch.
 * Pure module — user-facing validation messages live in the component (t()).
 */

export const MAX_CHAT_FILE_BYTES = 2_000_000;

const objectUrlCache = new Map<string, Promise<string>>();

export type ChatFileReadResult =
  | { ok: true; name: string; mime: string; dataBase64: string; isImage: boolean }
  | { ok: false; reason: "size" | "read" };

/** Read + validate a picked file (any type, size ≤2 MB). Pure result. */
export async function readChatFile(file: File): Promise<ChatFileReadResult> {
  if (file.size > MAX_CHAT_FILE_BYTES) return { ok: false, reason: "size" };
  try {
    const buf = await file.arrayBuffer();
    const mime = typeof file.type === "string" ? file.type : "";
    return {
      ok: true,
      name: file.name || "file",
      mime,
      dataBase64: arrayBufferToBase64(buf),
      isImage: mime.startsWith("image/"),
    };
  } catch {
    return { ok: false, reason: "read" };
  }
}

/** Fetch a chat file (authorized) and resolve to an object URL for <img>. Cached. */
export function chatFileObjectUrl(
  serverUrl: string,
  token: string,
  groupId: string,
  fileId: string,
): Promise<string> {
  const key = `${groupId}:${fileId}`;
  const cached = objectUrlCache.get(key);
  if (cached) return cached;
  const base = normalizeServerUrl(serverUrl);
  const promise = fetch(
    `${base}/groups/${encodeURIComponent(groupId)}/chat-files/${encodeURIComponent(fileId)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  ).then(async (res) => {
    if (!res.ok) {
      objectUrlCache.delete(key);
      throw new Error(`HTTP ${res.status}`);
    }
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  });
  objectUrlCache.set(key, promise);
  return promise;
}

/**
 * Download a chat file via an authorized fetch.
 * - Desktop (WebView2): `<a download>` is silently blocked by the webview, so
 *   we use the native Save As dialog + `save_proof_file` — the same proven
 *   mechanism as completion-proof and CSV downloads. Resolves false when the
 *   user cancels the dialog.
 * - Web: blob object URL + anchor click.
 */
export async function downloadChatFile(
  serverUrl: string,
  token: string,
  groupId: string,
  fileId: string,
  name: string,
): Promise<boolean> {
  const base = normalizeServerUrl(serverUrl);
  const res = await fetch(
    `${base}/groups/${encodeURIComponent(groupId)}/chat-files/${encodeURIComponent(fileId)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  if (isTauriRuntime()) {
    const dest = await save({ defaultPath: name || "file", title: "Simpan berkas chat" });
    if (!dest) return false;
    await invoke("save_proof_file", { name: name || "file", dataBase64: arrayBufferToBase64(buf), destPath: dest });
    return true;
  }
  const blob = new Blob([buf]);
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = name || "file";
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 4_000);
  }
  return true;
}

/** Compact human-readable size (e.g. "12,4 KB"), decimal like the server limit. */
export function formatChatFileSize(bytes: number, lang: string): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const units = lang === "id" ? ["B", "KB", "MB"] : ["B", "KB", "MB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const num = unit === 0 ? String(Math.round(value)) : value.toFixed(1).replace(".", lang === "id" ? "," : ".");
  return `${num} ${units[unit]}`;
}
