import { afterEach, describe, expect, it, vi } from "vitest";
import { countUnreadFromHistory, loadLastChatReadMs, nextUnreadChatCount, saveLastChatReadMs } from "@/lib/chatUnread";

const base = {
  current: 0,
  isActiveGroup: true,
  alreadyExists: false,
  isOwnMessage: false,
  panelOpen: false,
  panelTab: "logs" as const,
};

describe("nextUnreadChatCount (unread chat badge)", () => {
  it("increments for incoming messages from others", () => {
    expect(nextUnreadChatCount({ ...base, current: 2 })).toBe(3);
  });

  it("never counts own messages", () => {
    expect(nextUnreadChatCount({ ...base, isOwnMessage: true })).toBe(0);
  });

  it("ignores duplicates and messages from other groups", () => {
    expect(nextUnreadChatCount({ ...base, alreadyExists: true, current: 4 })).toBe(4);
    expect(nextUnreadChatCount({ ...base, isActiveGroup: false, current: 4 })).toBe(4);
  });

  it("treats messages as read while the chat tab is visibly open", () => {
    expect(nextUnreadChatCount({ ...base, panelOpen: true, panelTab: "chat" })).toBe(0);
  });

  it("still counts while logs or stats tab is open", () => {
    expect(nextUnreadChatCount({ ...base, panelOpen: true, panelTab: "logs" })).toBe(1);
    expect(nextUnreadChatCount({ ...base, panelOpen: true, panelTab: "stats" })).toBe(1);
  });
});

describe("countUnreadFromHistory (v1.4.1 badge from history)", () => {
  const t0 = 1_700_000_000_000;
  const msg = (id: string, userId: string, offsetMs: number) => ({
    id,
    userId,
    createdAt: new Date(t0 + offsetMs).toISOString(),
  });

  it("counts messages newer than last read, excluding own", () => {
    const msgs = [
      msg("a", "me", -5_000),
      msg("b", "sinta", 1_000),
      msg("c", "budi", 2_000),
      msg("d", "me", 3_000),
    ];
    expect(countUnreadFromHistory(msgs, "me", t0)).toBe(2);
  });

  it("returns 0 when everything was read (lastRead at or after newest message)", () => {
    const msgs = [msg("a", "sinta", 1_000), msg("b", "budi", 2_000)];
    expect(countUnreadFromHistory(msgs, "me", t0 + 2_000)).toBe(0);
  });

  it("ignores duplicate ids and invalid timestamps", () => {
    const msgs = [msg("a", "sinta", 1_000), msg("a", "sinta", 1_000), { id: "x", userId: "budi", createdAt: "bukan-tanggal" }];
    expect(countUnreadFromHistory(msgs, "me", t0)).toBe(1);
  });

  it("handles a missing user id (logged out) by counting everyone", () => {
    const msgs = [msg("a", "sinta", 1_000)];
    expect(countUnreadFromHistory(msgs, null, t0)).toBe(1);
  });
});

describe("last-read persistence (localStorage guarded)", () => {
  class MemoryStorage {
    private map = new Map<string, string>();
    getItem(k: string) {
      return this.map.has(k) ? (this.map.get(k) as string) : null;
    }
    setItem(k: string, v: string) {
      this.map.set(k, String(v));
    }
    removeItem(k: string) {
      this.map.delete(k);
    }
    clear() {
      this.map.clear();
    }
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("round-trips the last-read timestamp per group", () => {
    vi.stubGlobal("localStorage", new MemoryStorage());
    saveLastChatReadMs("group-1", 123_456);
    expect(loadLastChatReadMs("group-1")).toBe(123_456);
    expect(loadLastChatReadMs("group-other")).toBe(0);
  });

  it("defaults to 0 when nothing was stored", () => {
    vi.stubGlobal("localStorage", new MemoryStorage());
    expect(loadLastChatReadMs("never-stored-group")).toBe(0);
  });

  it("never throws when localStorage is unavailable", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(() => saveLastChatReadMs("group-x", 1)).not.toThrow();
    expect(loadLastChatReadMs("group-x")).toBe(0);
  });
});
