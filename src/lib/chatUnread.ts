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
