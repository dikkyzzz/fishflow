import { describe, expect, it } from "vitest";
import {
  MAX_PROOF_FILE_BYTES,
  MAX_PROOF_FILES,
  formatProofFileSize,
  formatProofLinkLabel,
  normalizeProofUrl,
  validateCompletionDraft,
} from "@/lib/completionProof";

describe("completionProof helpers", () => {
  it("normalizes bare domains and http(s) URLs while rejecting dangerous schemes", () => {
    expect(normalizeProofUrl("drive.google.com/file/d/123")).toBe("https://drive.google.com/file/d/123");
    expect(normalizeProofUrl("http://example.com/bukti.pdf")).toBe("http://example.com/bukti.pdf");
    expect(normalizeProofUrl("HTTPS://Example.COM/A")).toBe("https://example.com/A");
    expect(normalizeProofUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeProofUrl("data:text/html;base64,PHNjcmlwdD4=")).toBeNull();
    expect(normalizeProofUrl("file:///C:/Windows/win.ini")).toBeNull();
    expect(normalizeProofUrl("")).toBeNull();
    expect(normalizeProofUrl("not a url with spaces")).toBeNull();
    expect(normalizeProofUrl("https://singleword")).toBeNull();
    expect(normalizeProofUrl("http://localhost:8787/file")).toBe("http://localhost:8787/file");
  });

  it("requires BOTH non-empty comment AND (link or at least 1 file)", () => {
    expect(validateCompletionDraft({ linkUrl: "", comment: "Sudah selesai", files: [] })).toEqual({
      ok: false,
      reasonKey: "proofRequired",
    });
    expect(
      validateCompletionDraft({
        linkUrl: "https://example.com/bukti",
        comment: "   ",
        files: [],
      }),
    ).toEqual({ ok: false, reasonKey: "proofCommentRequired" });

    expect(
      validateCompletionDraft({
        linkUrl: "",
        comment: "Sudah dikirim ke klien",
        files: [{ name: "ss.png", size: 120_000 }],
      }).ok,
    ).toBe(true);

    expect(
      validateCompletionDraft({
        linkUrl: "realfish.biz.id/laporan",
        comment: "Laporan final sudah diunggah",
        files: [],
      }).ok,
    ).toBe(true);
  });

  it("enforces file count, per-file size, total size, and URL validity limits", () => {
    const f = { name: "a.png", size: 1024 };
    expect(
      validateCompletionDraft({
        linkUrl: "",
        comment: "ok",
        files: Array.from({ length: MAX_PROOF_FILES + 1 }, () => f),
      }).reasonKey,
    ).toBe("proofTooManyFiles");

    expect(
      validateCompletionDraft({
        linkUrl: "",
        comment: "ok",
        files: [{ name: "big.pdf", size: MAX_PROOF_FILE_BYTES + 1 }],
      }).reasonKey,
    ).toBe("proofFileTooLarge");

    expect(
      validateCompletionDraft({
        linkUrl: "",
        comment: "ok",
        files: [{ name: "zero.txt", size: 0 }],
      }).reasonKey,
    ).toBe("proofFileTooLarge");

    expect(
      validateCompletionDraft({
        linkUrl: "",
        comment: "ok",
        files: [
          { name: "a.bin", size: 1_400_000 },
          { name: "b.bin", size: 1_400_000 },
        ],
      }).reasonKey,
    ).toBe("proofTotalTooLarge");

    expect(
      validateCompletionDraft({
        linkUrl: "javascript:alert(1)",
        comment: "ok",
        files: [f],
      }).reasonKey,
    ).toBe("proofLinkInvalid");
  });

  it("formats proof file sizes and link labels cleanly", () => {
    expect(formatProofFileSize(512)).toBe("512 B");
    expect(formatProofFileSize(2048)).toBe("2 KB");
    expect(formatProofFileSize(2 * 1024 * 1024)).toBe("2,00 MB");
    expect(formatProofLinkLabel("https://www.drive.google.com/file/d/abc/view")).toBe(
      "drive.google.com/file/d/abc/view",
    );
  });
});
