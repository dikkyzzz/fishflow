export interface UnreadChatIncoming {
  current: number;
  isActiveGroup: boolean;
  alreadyExists: boolean;
  isOwnMessage: boolean;
  panelOpen: boolean;
  panelTab: "chat" | "logs" | "stats";
}

/**
 * Pure unread counter transition for incoming group chat messages.
 * - Messages for other groups or duplicates never change the badge.
 * - Own messages never increment unread.
 * - While the chat tab is visibly open, incoming messages are immediately read.
 */
export function nextUnreadChatCount(args: UnreadChatIncoming): number {
  if (!args.isActiveGroup) return args.current;
  if (args.alreadyExists) return args.current;
  if (args.isOwnMessage) return args.current;
  if (args.panelOpen && args.panelTab === "chat") return 0;
  return args.current + 1;
}

// ---------------------------------------------------------------------------
// v1.4.1: unread badge from HISTORY — messages that arrived while the app was
// closed must still show a badge after reopening. We persist a per-group
// "last read" timestamp and count history messages newer than it.
// ---------------------------------------------------------------------------

export interface UnreadHistoryMessage {
  id: string;
  userId: string;
  createdAt: string;
}

function lastReadKey(groupId: string): string {
  return `taskflow.chat.lastRead.v1.${groupId}`;
}

/** Last-read epoch ms for a group; 0 when never recorded (or storage unavailable). */
export function loadLastChatReadMs(groupId: string): number {
  try {
    if (typeof localStorage === "undefined") return 0;
    const raw = localStorage.getItem(lastReadKey(groupId));
    if (!raw) return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function saveLastChatReadMs(groupId: string, ts: number = Date.now()): void {
  try {
    if (typeof localStorage === "undefined" || !groupId) return;
    localStorage.setItem(lastReadKey(groupId), String(ts));
  } catch {
    // storage unavailable (private mode/quota) — badge simply stays session-only
  }
}

/**
 * Persist "read up to here" using max(now, newest message timestamp) so a
 * server/client clock skew can never re-show already-read messages after restart.
 */
export function persistChatRead(groupId: string, messages: readonly UnreadHistoryMessage[]): void {
  let newest = 0;
  for (const m of messages) {
    const ts = Date.parse(m?.createdAt || "");
    if (Number.isFinite(ts) && ts > newest) newest = ts;
  }
  saveLastChatReadMs(groupId, Math.max(Date.now(), newest));
}

/**
 * Count messages newer than `lastReadMs` that were NOT sent by me.
 * Duplicate ids are ignored (idempotent), own messages never count.
 */
export function countUnreadFromHistory(
  messages: readonly UnreadHistoryMessage[],
  myUserId: string | null | undefined,
  lastReadMs: number,
): number {
  const seen = new Set<string>();
  let count = 0;
  for (const m of messages) {
    if (!m || seen.has(m.id)) continue;
    seen.add(m.id);
    if (myUserId && m.userId === myUserId) continue;
    const ts = Date.parse(m.createdAt);
    if (!Number.isFinite(ts)) continue;
    if (ts > lastReadMs) count += 1;
  }
  return count;
}
