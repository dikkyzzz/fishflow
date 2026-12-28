import { normalizeServerUrl } from "@/db/cloudAuth";
import { arrayBufferToBase64 } from "@/desktop/proofFiles";

/**
 * v1.6.0 chat image helpers.
 * Images are uploaded via POST /groups/:id/chat-images (magic-byte sniffed,
 * ≤2 MB) and served member-only via GET /groups/:id/chat-images/:fileId with a
 * Bearer header. We fetch as blobs and hand out object URLs to <img>, cached
 * per (groupId, fileId) so scrolling the chat does not refetch.
 * Pure module — user-facing validation messages live in the component (t()).
 */

export const MAX_CHAT_IMAGE_BYTES = 2_000_000;

const objectUrlCache = new Map<string, Promise<string>>();

export type ChatImageReadResult =
  | { ok: true; name: string; dataBase64: string }
  | { ok: false; reason: "mime" | "size" | "read" };

export function isSupportedChatImageMime(mime: string): boolean {
  return typeof mime === "string" && mime.startsWith("image/");
}

/** Read + validate a picked image file (size ≤2 MB, mime image/*). Pure result. */
export async function readChatImageFile(file: File): Promise<ChatImageReadResult> {
  if (!isSupportedChatImageMime(file.type)) return { ok: false, reason: "mime" };
  if (file.size > MAX_CHAT_IMAGE_BYTES) return { ok: false, reason: "size" };
  try {
    const buf = await file.arrayBuffer();
    return { ok: true, name: file.name || "image", dataBase64: arrayBufferToBase64(buf) };
  } catch {
    return { ok: false, reason: "read" };
  }
}

/** Fetch a chat image (authorized) and resolve to an object URL for <img>. Cached. */
export function chatImageObjectUrl(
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
    `${base}/groups/${encodeURIComponent(groupId)}/chat-images/${encodeURIComponent(fileId)}`,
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
