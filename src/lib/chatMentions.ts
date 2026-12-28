/**
 * v1.8.0: pure helpers for chat @mentions.
 *
 * Mentions are plain text (`@Nama Anggota`) — the sender's client extracts the
 * mentioned member ids and sends them alongside the text; the server keeps only
 * ids of real group members, so a mention toast can never be spoofed for
 * someone outside the group.
 */

export interface MentionMember {
  id: string;
  name: string;
}

export interface MentionSegment {
  text: string;
  /** userId of the mentioned member, or null for plain text. */
  mentionId: string | null;
}

export interface MentionQuery {
  /** Index of the "@" that starts the active token. */
  start: number;
  /** Text between the "@" and the caret (never contains whitespace). */
  query: string;
}

/** Maximum members a single message may mention (server enforces the same cap). */
export const MAX_MENTIONS = 10;

/** Members the picker offers, filtered by case-insensitive substring. */
export function filterMembersForPicker(members: MentionMember[], query: string, limit = 6): MentionMember[] {
  const usable = members.filter((m) => String(m?.name || "").trim().length > 0);
  const q = query.trim().toLowerCase();
  if (!q) return usable.slice(0, limit);
  return usable.filter((m) => m.name.toLowerCase().includes(q)).slice(0, limit);
}

/** Is `text` at `index + 1 + len` a mention boundary (end of string or whitespace)? */
function isMentionBoundary(text: string, index: number, len: number): boolean {
  const next = text[index + 1 + len];
  return next === undefined || /\s/.test(next);
}

/** Longest member whose name matches the "@…" token starting at `atIndex`. */
function matchMemberAt(text: string, atIndex: number, members: MentionMember[]): MentionMember | null {
  const after = text.slice(atIndex + 1).toLowerCase();
  if (!after) return null;
  let best: MentionMember | null = null;
  let bestLen = 0;
  for (const member of members) {
    const name = String(member.name || "").trim();
    if (!name) continue;
    const candidate = name.toLowerCase();
    if (candidate.length > bestLen && after.startsWith(candidate) && isMentionBoundary(text, atIndex, candidate.length)) {
      best = member;
      bestLen = candidate.length;
    }
  }
  return best;
}

/**
 * Split chat text into plain/mention segments for bubble rendering.
 * Longest member name wins, so "@Budi Santoso" prefers a member named
 * "Budi Santoso" over one named "Budi".
 */
export function buildMentionSegments(text: string, members: MentionMember[]): MentionSegment[] {
  const segments: MentionSegment[] = [];
  let plain = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "@") {
      const member = matchMemberAt(text, i, members);
      if (member) {
        const len = 1 + String(member.name).trim().length;
        if (plain) {
          segments.push({ text: plain, mentionId: null });
          plain = "";
        }
        segments.push({ text: text.slice(i, i + len), mentionId: member.id });
        i += len;
        continue;
      }
    }
    plain += text[i];
    i += 1;
  }
  if (plain) segments.push({ text: plain, mentionId: null });
  return segments;
}

/** Unique mentioned member userIds in `text` (capped at MAX_MENTIONS). */
export function extractMentionIds(text: string, members: MentionMember[]): string[] {
  const ids: string[] = [];
  for (const seg of buildMentionSegments(text, members)) {
    if (seg.mentionId && !ids.includes(seg.mentionId)) ids.push(seg.mentionId);
  }
  return ids.slice(0, MAX_MENTIONS);
}

/**
 * The active "@query" token ending exactly at `caret`, or null.
 * Returns null when the caret is not inside a token: after whitespace,
 * or in an email-like token where "@" is not preceded by whitespace/start.
 */
export function mentionQueryAtCaret(text: string, caret: number): MentionQuery | null {
  const pos = Math.max(0, Math.min(caret, text.length));
  for (let i = pos - 1; i >= 0; i -= 1) {
    const ch = text[i];
    if (ch === "@") {
      const prev = i > 0 ? text[i - 1] : "";
      if (prev && !/\s/.test(prev)) return null;
      return { start: i, query: text.slice(i + 1, pos) };
    }
    if (/\s/.test(ch)) return null;
  }
  return null;
}

/**
 * Replace the active "@query" token (or insert at the caret) with "@name "
 * and return the new text plus caret position.
 */
export function insertMentionToken(text: string, caret: number, name: string): { text: string; caret: number } {
  const token = `@${String(name).trim()} `;
  const q = mentionQueryAtCaret(text, caret);
  if (!q) {
    return { text: text.slice(0, caret) + token + text.slice(caret), caret: caret + token.length };
  }
  return { text: text.slice(0, q.start) + token + text.slice(caret), caret: q.start + token.length };
}
