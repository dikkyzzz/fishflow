import { describe, expect, it } from "vitest";
import {
  buildMentionSegments,
  extractMentionIds,
  filterMembersForPicker,
  insertMentionToken,
  mentionQueryAtCaret,
} from "@/lib/chatMentions";

const members = [
  { id: "u1", name: "Budi" },
  { id: "u2", name: "Budi Santoso" },
  { id: "u3", name: "Siti Aminah" },
  { id: "u4", name: "Dewi" },
];

describe("mentionQueryAtCaret", () => {
  it("detects an active @ token at the caret", () => {
    expect(mentionQueryAtCaret("halo @bud", 9)).toEqual({ start: 5, query: "bud" });
    expect(mentionQueryAtCaret("@", 1)).toEqual({ start: 0, query: "" });
  });

  it("returns null after whitespace or in email-like tokens", () => {
    expect(mentionQueryAtCaret("halo @budi ", 11)).toBeNull();
    expect(mentionQueryAtCaret("budi@mail.com", 13)).toBeNull();
    expect(mentionQueryAtCaret("plain text", 10)).toBeNull();
  });

  it("clamps the caret into range", () => {
    expect(mentionQueryAtCaret("@ab", 99)).toEqual({ start: 0, query: "ab" });
  });
});

describe("buildMentionSegments", () => {
  it("marks @Name runs that match members (longest name wins)", () => {
    const segs = buildMentionSegments("hai @Budi Santoso dan @Budi", members);
    expect(segs).toEqual([
      { text: "hai ", mentionId: null },
      { text: "@Budi Santoso", mentionId: "u2" },
      { text: " dan ", mentionId: null },
      { text: "@Budi", mentionId: "u1" },
    ]);
  });

  it("is case-insensitive and leaves unknown names untouched", () => {
    const segs = buildMentionSegments("@budi ok @Unknown", members);
    expect(segs).toEqual([
      { text: "@budi", mentionId: "u1" },
      { text: " ok @Unknown", mentionId: null },
    ]);
  });

  it("does not match email addresses", () => {
    const segs = buildMentionSegments("kirim ke budi@mail.com ya", members);
    expect(segs).toEqual([{ text: "kirim ke budi@mail.com ya", mentionId: null }]);
  });

  it("matches a mention followed by punctuation-less boundary only", () => {
    // "@Budiono" must NOT match member "Budi" (no whitespace boundary)
    const segs = buildMentionSegments("@Budiono hadir", members);
    expect(segs).toEqual([{ text: "@Budiono hadir", mentionId: null }]);
  });
});

describe("extractMentionIds", () => {
  it("returns unique ids capped at 10", () => {
    const text = "@budi @Budi Santoso @Siti Aminah";
    expect(extractMentionIds(text, members)).toEqual(["u1", "u2", "u3"]);
  });
});

describe("insertMentionToken", () => {
  it("replaces the active token and moves the caret", () => {
    const next = insertMentionToken("halo @bud", 9, "Budi Santoso");
    expect(next).toEqual({ text: "halo @Budi Santoso ", caret: 19 });
  });

  it("inserts at the caret when no token is active", () => {
    const next = insertMentionToken("halo ", 5, "Dewi");
    expect(next).toEqual({ text: "halo @Dewi ", caret: 11 });
  });
});

describe("filterMembersForPicker", () => {
  it("filters by substring, case-insensitive, and keeps order", () => {
    expect(filterMembersForPicker(members, "budi").map((m) => m.id)).toEqual(["u1", "u2"]);
    expect(filterMembersForPicker(members, "").length).toBe(4);
    expect(filterMembersForPicker(members, "zzz")).toEqual([]);
  });
});
