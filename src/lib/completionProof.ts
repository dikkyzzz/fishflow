import type { CompletionFileRef, TaskCompletionProof } from "@/types";

export const MAX_PROOF_FILES = 3;
export const MAX_PROOF_FILE_BYTES = 2 * 1024 * 1024; // 2 MB per file
export const MAX_PROOF_TOTAL_RAW_BYTES = 2_700_000; // base64 adds ~33% -> ~3.6 MB < 4 MB HTTP body limit
export const MAX_PROOF_COMMENT_LEN = 1000;
export const MAX_PROOF_NAME_LEN = 180;

export type ProofValidationReason =
  | "proofRequired"
  | "proofLinkInvalid"
  | "proofCommentRequired"
  | "proofFileTooLarge"
  | "proofTooManyFiles"
  | "proofTotalTooLarge";

export interface ProofDraftInput {
  linkUrl: string;
  comment: string;
  files: ReadonlyArray<Pick<CompletionFileRef, "size" | "name">>;
}

/**
 * Normalizes a user-typed URL into a safe http(s) URL.
 * Bare domains like `drive.google.com/file/...` get `https://` prepended.
 * Rejects `javascript:`, `data:`, `file:`, `vbscript:`, and non-URLs.
 */
export function normalizeProofUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  if (/[\s\u0000-\u001f]/.test(trimmed)) return null;
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!parsed.hostname || !parsed.hostname.includes(".")) {
    // Allow localhost only with explicit port or IP, reject single-word garbage like "https://abc"
    if (parsed.hostname !== "localhost" && !/^\d{1,3}(\.\d{1,3}){3}$/.test(parsed.hostname)) return null;
  }
  return parsed.toString();
}

/** Validates the mandatory completion proof form before submitting. */
export function validateCompletionDraft(draft: ProofDraftInput): {
  ok: boolean;
  reasonKey?: ProofValidationReason;
} {
  const comment = draft.comment.trim();
  if (!comment) return { ok: false, reasonKey: "proofCommentRequired" };
  if (comment.length > MAX_PROOF_COMMENT_LEN) return { ok: false, reasonKey: "proofCommentRequired" };

  if (draft.files.length > MAX_PROOF_FILES) return { ok: false, reasonKey: "proofTooManyFiles" };
  if (draft.files.some((f) => f.size > MAX_PROOF_FILE_BYTES || f.size <= 0)) {
    return { ok: false, reasonKey: "proofFileTooLarge" };
  }
  const total = draft.files.reduce((acc, f) => acc + f.size, 0);
  if (total > MAX_PROOF_TOTAL_RAW_BYTES) return { ok: false, reasonKey: "proofTotalTooLarge" };

  const hasLink = draft.linkUrl.trim().length > 0;
  const hasFiles = draft.files.length > 0;
  // A completion proof is mandatory: either a valid link OR at least one file (or both).
  if (!hasLink && !hasFiles) return { ok: false, reasonKey: "proofRequired" };
  if (hasLink && !normalizeProofUrl(draft.linkUrl)) {
    return { ok: false, reasonKey: "proofLinkInvalid" };
  }
  return { ok: true };
}

/** Human-readable file size (Indonesian-friendly decimal MB / KB). */
export function formatProofFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2).replace(".", ",")} MB`;
}

/** Clean, short display label for a proof link (hostname + truncated path). */
export function formatProofLinkLabel(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname !== "/" ? u.pathname : "";
    const combined = `${u.hostname.replace(/^www\./, "")}${path}`;
    return combined.length > 42 ? `${combined.slice(0, 40)}…` : combined;
  } catch {
    return url.slice(0, 42);
  }
}

/** Build a compact summary of proof items for activity log / summary text. */
export function describeCompletionProof(proof: Pick<TaskCompletionProof, "url" | "files">): string {
  const parts: string[] = [];
  if (proof.url) parts.push("link bukti");
  if (proof.files.length > 0) {
    parts.push(
      proof.files.length === 1
        ? `file "${proof.files[0].name}"`
        : `${proof.files.length} file bukti`,
    );
  }
  return parts.join(" + ") || "bukti";
}
