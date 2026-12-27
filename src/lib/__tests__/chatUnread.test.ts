import { describe, expect, it } from "vitest";
import { nextUnreadChatCount } from "@/lib/chatUnread";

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
