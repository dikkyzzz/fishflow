export const INVITE_WEB_BASE = "https://realfish.biz.id/join";
export const INVITE_SCHEME = "fishflow";

const MAX_CODE_LENGTH = 12;
const MIN_CODE_LENGTH = 4;

export function sanitizeInviteCode(raw: string): string {
  return raw.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, MAX_CODE_LENGTH);
}

export function isValidInviteCode(code: string): boolean {
  const clean = sanitizeInviteCode(code);
  return clean.length >= MIN_CODE_LENGTH && /^[A-Z0-9]+$/.test(clean);
}

export function buildInviteUrl(code: string): string {
  return `${INVITE_WEB_BASE}?code=${encodeURIComponent(sanitizeInviteCode(code))}`;
}

export function buildDeepLink(code: string): string {
  return `fishflow://join/${sanitizeInviteCode(code)}`;
}

/**
 * Extract an invite code from:
 * - a raw code (`ab12cd`)
 * - a web invite URL (`https://realfish.biz.id/join?code=AB12CD`)
 * - a deep link (`fishflow://join/AB12CD` or `fishflow://join?code=AB12CD`)
 */
export function extractInviteCode(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Direct deep link handling (scheme can be fishflow: or fishflow://)
  if (/^fishflow:/i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const fromQuery = u.searchParams.get("code");
      if (fromQuery) {
        const clean = sanitizeInviteCode(fromQuery);
        return isValidInviteCode(clean) ? clean : null;
      }
      // URL("fishflow://join/AB12CD"): host = "join", pathname = "/AB12CD"
      // Also accept non-slashed form `fishflow:join/AB12CD` (host = "", pathname = "join/AB12CD")
      const pathParts = u.pathname.split("/").filter(Boolean);
      const host = u.host.toLowerCase();
      if (host === "join") {
        for (const seg of pathParts) {
          const clean = sanitizeInviteCode(seg);
          if (isValidInviteCode(clean)) return clean;
        }
        return null;
      }
      if (!host && pathParts[0]?.toLowerCase() === "join" && pathParts[1]) {
        const clean = sanitizeInviteCode(pathParts[1]);
        return isValidInviteCode(clean) ? clean : null;
      }
      return null;
    } catch {
      const match = trimmed.match(/^fishflow:\/\/join\/([A-Za-z0-9-]+)/i);
      if (!match) return null;
      const clean = sanitizeInviteCode(match[1]);
      return isValidInviteCode(clean) ? clean : null;
    }
  }

  // Web URL or query string containing ?code=...
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith("/")) {
    try {
      const u = new URL(trimmed, "https://realfish.biz.id");
      const fromQuery = u.searchParams.get("code");
      if (fromQuery) {
        const clean = sanitizeInviteCode(fromQuery);
        return isValidInviteCode(clean) ? clean : null;
      }
      const parts = u.pathname.split("/").filter(Boolean);
      const joinIdx = parts.findIndex((p) => p.toLowerCase() === "join");
      if (joinIdx !== -1 && parts[joinIdx + 1]) {
        const clean = sanitizeInviteCode(parts[joinIdx + 1]);
        return isValidInviteCode(clean) ? clean : null;
      }
      return null;
    } catch {
      return null;
    }
  }

  const clean = sanitizeInviteCode(trimmed);
  return isValidInviteCode(clean) ? clean : null;
}

/** Extract invite codes from a list of CLI argv strings (used by second-instance launches). */
export function extractInviteCodeFromArgv(argv: readonly string[]): string | null {
  for (const arg of argv) {
    if (/^fishflow:/i.test(arg) || /^https?:\/\/(www\.)?realfish\.biz\.id\/join/i.test(arg)) {
      const code = extractInviteCode(arg);
      if (code) return code;
    }
  }
  return null;
}
