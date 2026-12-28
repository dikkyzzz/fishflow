import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  BarChart3,
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  History,
  MessageSquare,
  Paperclip,
  Pencil,
  Reply,
  Send,
  Smile,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type { ChatAttachment, ChatMessage, GroupRole } from "@/types";
import { PERSONAL_GROUP_ID } from "@/types";
import { useGroupStore } from "@/stores/groupStore";
import { useTaskStore } from "@/stores/taskStore";
import { cloudApi } from "@/cloud/http";
import {
  MAX_CHAT_FILE_BYTES,
  chatFileObjectUrl,
  downloadChatFile,
  formatChatFileSize,
  readChatFile,
} from "@/cloud/chatFiles";
import { canManageGroupWorkflow } from "@/lib/permissions";
import { computeBoardStats } from "@/lib/stats";
import {
  buildMentionSegments,
  extractMentionIds,
  filterMembersForPicker,
  insertMentionToken,
  mentionQueryAtCaret,
  type MentionMember,
} from "@/lib/chatMentions";
import { cn } from "@/lib/utils";
import { formatRelativeTimeLocalized, useI18n } from "@/i18n";
import { useViewport } from "@/lib/useViewport";
import { Avatar } from "@/components/Avatar";
import { RoleBadge } from "@/components/RoleBadge";
import { Button } from "@/components/ui/button";

/** v1.7.0: curated quick-pick emoji set (smileys, gestures, symbols, objects). */
const CHAT_EMOJIS: string[] = [
  "😀", "😄", "😁", "🤣", "😂", "🙂", "😉", "😊",
  "😍", "🥰", "😘", "😜", "🤪", "🤗", "🤔", "🤨",
  "😎", "🥳", "🤩", "😴", "🥱", "😢", "😭", "😤",
  "😡", "🤯", "😱", "🥹", "🙌", "👏", "👍", "👎",
  "🤝", "🙏", "💪", "🫶", "👀", "🔥", "✨", "🎉",
  "🎊", "❤️", "🧡", "💛", "💚", "💙", "💜", "💯",
  "✅", "❌", "⚠️", "❓", "❗", "⏰", "📅", "📌",
  "📎", "📝", "💡", "🚀", "⭐", "☕", "🍕", "😂",
];

export function CollaborationPanel() {
  const { t, lang } = useI18n();
  const viewport = useViewport();
  const open = useGroupStore((s) => s.rightPanelOpen);
  const setOpen = useGroupStore((s) => s.setRightPanelOpen);
  const tab = useGroupStore((s) => s.rightPanelTab);
  const setTab = useGroupStore((s) => s.setRightPanelTab);
  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const connectionStatus = useGroupStore((s) => s.connectionStatus);
  const user = useGroupStore((s) => s.user);
  const groups = useGroupStore((s) => s.groups);
  const messages = useGroupStore((s) => s.messages);
  const cloudLogs = useGroupStore((s) => s.logs);
  const sendChatMessage = useGroupStore((s) => s.sendChatMessage);
  const setAuthDialogOpen = useGroupStore((s) => s.setAuthDialogOpen);
  const setCreateGroupOpen = useGroupStore((s) => s.setCreateGroupOpen);
  const setJoinGroupOpen = useGroupStore((s) => s.setJoinGroupOpen);

  const activeCloudGroup = groups.find((g) => g.id === activeGroupId) ?? null;
  const isCloudBoard = activeGroupId !== PERSONAL_GROUP_ID;
  // v1.6.0: the cloud personal board has no group chat
  const isPersonalBoard = activeCloudGroup?.kind === "personal";

  useEffect(() => {
    if (isPersonalBoard && tab === "chat") {
      setTab("logs");
    }
  }, [isPersonalBoard, tab, setTab]);

  const localLogs = useTaskStore((s) => s.localLogs);
  const clearLocalLogs = useTaskStore((s) => s.clearLocalLogs);
  const [confirmClear, setConfirmClear] = useState(false);
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  // v1.7.0: chat attachment state (any file ≤2 MB; images get a local preview)
  const [pendingFile, setPendingFile] = useState<{ file: File; previewUrl: string | null; name: string } | null>(null);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [viewingImage, setViewingImage] = useState<{ fileId: string; name: string } | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const chatInputRef = useRef<HTMLInputElement>(null);
  const emojiPopoverRef = useRef<HTMLDivElement>(null);
  // v1.8.0: reply-to + @mention picker state
  const [replyTarget, setReplyTarget] = useState<ChatMessage | null>(null);
  const [mentionPicker, setMentionPicker] = useState<{ start: number; query: string; index: number } | null>(null);
  const [highlightMsgId, setHighlightMsgId] = useState<string | null>(null);
  const mentionPopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open && !isCloudBoard) {
      void useTaskStore.getState().loadLocalLogs();
    }
  }, [open, isCloudBoard, activeGroupId]);

  const displayLogs = useMemo(() => (isCloudBoard ? cloudLogs : localLogs), [isCloudBoard, cloudLogs, localLogs]);

  useEffect(() => {
    if (tab === "chat" && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, tab, open]);

  useEffect(() => {
    if (open && tab === "chat") {
      useGroupStore.getState().markChatRead();
    }
  }, [open, tab, messages.length]);

  const clearPendingFile = () => {
    setPendingFile((cur) => {
      if (cur?.previewUrl) URL.revokeObjectURL(cur.previewUrl);
      return null;
    });
  };

  // v1.8.0: members available for @mentions (group members only).
  const mentionMembers = useMemo<MentionMember[]>(
    () => (activeCloudGroup?.members ?? []).map((mb) => ({ id: mb.id, name: mb.name })),
    [activeCloudGroup],
  );
  const mentionCandidates = useMemo(() => {
    if (!mentionPicker) return [];
    return filterMembersForPicker(mentionMembers, mentionPicker.query);
  }, [mentionPicker, mentionMembers]);

  /** Track the active "@query" token while typing. */
  const updateMentionPicker = (text: string, caret: number) => {
    const q = mentionQueryAtCaret(text, caret);
    if (!q) {
      setMentionPicker(null);
      return;
    }
    setMentionPicker((cur) => (cur ? { ...cur, start: q.start, query: q.query } : { start: q.start, query: q.query, index: 0 }));
  };

  /** Insert the picked member as "@Name " replacing the active token. */
  const chooseMention = (member: MentionMember) => {
    const el = chatInputRef.current;
    const caret = el?.selectionStart ?? draft.length;
    const next = insertMentionToken(draft, caret, member.name);
    if (next.text.length <= 2000) setDraft(next.text);
    setMentionPicker(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(next.caret, next.caret);
    });
  };

  // Close the mention picker on outside click (Escape is handled in onKeyDown)
  useEffect(() => {
    if (!mentionPicker) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (mentionPopoverRef.current?.contains(target) || chatInputRef.current === target) return;
      setMentionPicker(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [mentionPicker]);

  /** v1.8.0: jump to the quoted original message and highlight it briefly. */
  const scrollToMessage = (id: string) => {
    const el = scrollRef.current?.querySelector(`[data-message-id="${typeof CSS !== "undefined" ? CSS.escape(id) : id}"]`);
    if (!el) {
      toast.info(t("chat.originalGone"));
      return;
    }
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    setHighlightMsgId(id);
    window.setTimeout(() => setHighlightMsgId((cur) => (cur === id ? null : cur)), 1600);
  };

  useEffect(() => {
    return () => {
      if (pendingFile?.previewUrl) URL.revokeObjectURL(pendingFile.previewUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** v1.7.0: any file type ≤2 MB becomes a pending attachment (paste or picker). */
  const pickAttachment = (file: File | undefined | null) => {
    if (!file) return;
    if (file.size > MAX_CHAT_FILE_BYTES) {
      toast.error(t("chat.fileTooBig"));
      return;
    }
    if (file.size === 0) {
      toast.error(t("chat.fileEmpty"));
      return;
    }
    clearPendingFile();
    const isImage = typeof file.type === "string" && file.type.startsWith("image/");
    setPendingFile({ file, previewUrl: isImage ? URL.createObjectURL(file) : null, name: file.name || "file" });
  };

  /** v1.7.0: paste an image (or any file) straight into the chat input. */
  const onChatPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = Array.from(e.clipboardData?.files ?? []).find((f) => f.size > 0);
    if (pasted) {
      e.preventDefault();
      pickAttachment(pasted);
    }
  };

  const insertEmoji = (em: string) => {
    const el = chatInputRef.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    const next = draft.slice(0, start) + em + draft.slice(end);
    if (next.length > 2000) return;
    setDraft(next);
    requestAnimationFrame(() => {
      el?.focus();
      const pos = start + em.length;
      el?.setSelectionRange(pos, pos);
    });
  };

  // Close the emoji popover on outside click / Escape
  useEffect(() => {
    if (!emojiOpen) return;
    const onDown = (e: MouseEvent) => {
      if (emojiPopoverRef.current && !emojiPopoverRef.current.contains(e.target as Node)) {
        setEmojiOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setEmojiOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [emojiOpen]);

  const submitChat = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const clean = draft.trim();
    if (uploadingFile) return;
    if (!clean && !pendingFile) return;
    // v1.8.0: reply target + @mention ids travel with every send
    const replyToId = replyTarget?.id ?? null;
    const mentions = extractMentionIds(draft, mentionMembers);
    const finishSend = () => {
      setDraft("");
      setReplyTarget(null);
      setMentionPicker(null);
    };
    if (pendingFile) {
      const { serverUrl, token } = useGroupStore.getState();
      if (!token) {
        toast.error(t("chat.fileUploadFailed"));
        return;
      }
      setUploadingFile(true);
      try {
        const prepared = await readChatFile(pendingFile.file);
        if (!prepared.ok) {
          toast.error(t("chat.fileReadFailed"));
          return;
        }
        const uploaded = await cloudApi.uploadChatFile(serverUrl, token, activeGroupId, prepared);
        sendChatMessage(clean, { id: uploaded.fileId, name: uploaded.name }, { replyToId, mentions });
        finishSend();
        clearPendingFile();
      } catch (err) {
        toast.error(err instanceof Error && err.message ? `${t("chat.fileUploadFailed")} (${err.message})` : t("chat.fileUploadFailed"));
      } finally {
        setUploadingFile(false);
      }
      return;
    }
    sendChatMessage(clean, null, { replyToId, mentions });
    finishSend();
  };

  return (
    <aside
      data-testid="collab-panel"
      aria-hidden={!open}
      className={cn(
        "flex h-full min-h-0 w-[300px] shrink-0 flex-col border-l border-border bg-card transition-all duration-200 overflow-hidden",
        viewport.width < 820 && "absolute right-0 top-0 bottom-0 z-20 shadow-xl",
        open ? "opacity-100 translate-x-0" : "w-0 border-l-0 opacity-0 pointer-events-none translate-x-full",
      )}
    >
      {open && (
        <div className="flex h-full w-full flex-col">
          {/* Header */}
          <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5 shrink-0">
            <div className="flex items-center gap-1.5 rounded-lg bg-muted/70 p-0.5">
              <button
                type="button"
                onClick={() => setTab("chat")}
                data-testid="panel-tab-chat"
                hidden={isPersonalBoard}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                  tab === "chat" ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <MessageSquare className="h-3.5 w-3.5" /> {t("chat.tabChat")}
              </button>
              <button
                type="button"
                onClick={() => setTab("logs")}
                data-testid="panel-tab-logs"
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                  tab === "logs" ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <History className="h-3.5 w-3.5" /> <span className="max-w-[110px] truncate">{t("chat.tabLog")}</span>
              </button>
              <button
                type="button"
                onClick={() => setTab("stats")}
                data-testid="panel-tab-stats"
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                  tab === "stats" ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <BarChart3 className="h-3.5 w-3.5" /> <span className="max-w-[90px] truncate">{t("stats.tab")}</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t("chat.closePanel")}
              className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {tab === "stats" ? (
            <StatsPanel />
          ) : tab === "chat" ? (
            isCloudBoard ? (
              <>
                <div className="border-b border-border px-3 py-2 flex items-center justify-between gap-2 shrink-0 bg-muted/25">
                  <span className="text-xs font-semibold truncate">
                    {isPersonalBoard ? t("group.personal") : (activeCloudGroup?.name ?? "Grup")}
                  </span>
                  <span className="inline-flex items-center gap-1 text-[10.5px] text-muted-foreground">
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        connectionStatus === "online" ? "bg-[#0284c7]" : "bg-amber-500",
                      )}
                    />
                    {connectionStatus === "online" ? t("group.liveBadge") : t("group.connecting")}
                  </span>
                </div>

                <GroupDescriptionBlock
                  groupId={activeGroupId}
                  role={activeCloudGroup?.role ?? null}
                  description={activeCloudGroup?.description ?? ""}
                />

                <div ref={scrollRef} className="flex-1 overflow-y-auto kanban-scroll p-3 space-y-3" data-testid="chat-messages-list">
                  {messages.length === 0 && (
                    <p className="py-10 text-center text-xs text-muted-foreground leading-relaxed">
                      {t("chat.noMessages")}
                    </p>
                  )}
                  {messages.map((m) => {
                    const mine = m.userId === user?.id;
                    const memberRole = activeCloudGroup?.members?.find((mb) => mb.id === m.userId)?.role;
                    const senderRole = memberRole ?? m.userRole ?? null;
                    // v1.7.0: attachments (new) with legacy imageFileId fallback
                    const atts: ChatAttachment[] = m.attachments?.length
                      ? m.attachments
                      : m.imageFileId
                        ? [{ id: m.imageFileId, name: m.imageName || "image", mime: "image/png", size: 0 }]
                        : [];
                    const imageAtt = atts.find((a) => String(a.mime || "").startsWith("image/")) ?? null;
                    const fileAtts = atts.filter((a) => a !== imageAtt);
                    return (
                      <div
                        key={m.id}
                        data-message-id={m.id}
                        data-sender={m.userName}
                        data-sender-role={senderRole ?? undefined}
                        className={cn("group flex flex-col gap-1", mine ? "items-end" : "items-start")}
                      >
                        <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-muted-foreground px-0.5 max-w-[96%]">
                          <span className="font-semibold text-foreground/90 truncate max-w-[130px]">
                            {mine ? t("group.you") : m.userName}
                          </span>
                          {senderRole && <RoleBadge role={senderRole} compact />}
                          <span className="shrink-0 text-[10px]">{formatRelativeTimeLocalized(m.createdAt)}</span>
                          <button
                            type="button"
                            onClick={() => {
                              setReplyTarget(m);
                              chatInputRef.current?.focus();
                            }}
                            aria-label={t("chat.reply")}
                            title={t("chat.reply")}
                            data-testid="chat-reply-button"
                            className="inline-flex items-center gap-0.5 rounded px-1 py-px -my-px text-[10px] text-muted-foreground/80 transition-colors hover:bg-accent hover:text-[#0284c7] focus-visible:outline-none focus-visible:text-[#0284c7] cursor-pointer dark:hover:text-[#38bdf8]"
                          >
                            <Reply className="h-3 w-3 shrink-0" />
                            <span className="leading-none">{t("chat.reply")}</span>
                          </button>
                        </div>
                        <div
                          className={cn(
                            "max-w-[92%] rounded-md border text-xs leading-relaxed break-words [overflow-wrap:anywhere]",
                            m.text ? "px-2.5 py-1.5" : "p-1",
                            !atts.length && "whitespace-pre-wrap",
                            highlightMsgId === m.id && "ring-2 ring-[#0284c7]/60 dark:ring-[#38bdf8]/60",
                            mine
                              ? "border-[#0284c7]/40 border-l-[3px] border-l-[#0284c7] bg-[#f0f9ff] text-foreground dark:border-[#38bdf8]/40 dark:border-l-[#38bdf8] dark:bg-[#0284c7]/15"
                              : "border-border border-l-[3px] border-l-[#0284c7] bg-white text-foreground dark:bg-card",
                          )}
                        >
                          {m.replyTo && (
                            <button
                              type="button"
                              onClick={() => scrollToMessage(m.replyTo!.id)}
                              data-testid="chat-quoted"
                              title={m.replyTo.userName}
                              className={cn(
                                "mb-1 flex max-w-full items-center gap-1.5 rounded border-l-2 px-1.5 py-0.5 text-left cursor-pointer",
                                mine ? "border-l-[#0369a1]/60 bg-[#0369a1]/5 dark:border-l-[#7dd3fc]/60 dark:bg-[#7dd3fc]/5" : "border-l-[#0284c7] bg-muted/60",
                              )}
                            >
                              <span className="shrink-0 max-w-[100px] truncate text-[10px] font-semibold text-[#0369a1] dark:text-[#7dd3fc]">
                                {m.replyTo.userName}
                              </span>
                              <span className="min-w-0 flex-1 truncate text-[10.5px] text-muted-foreground">
                                {m.replyTo.text || t("chat.attachmentMessage")}
                              </span>
                            </button>
                          )}
                          {imageAtt && (
                            <ChatImageThumb
                              fileId={imageAtt.id}
                              alt={imageAtt.name || m.text || "Gambar chat"}
                              onOpen={() => setViewingImage({ fileId: imageAtt.id, name: imageAtt.name || "image" })}
                            />
                          )}
                          {fileAtts.map((f) => (
                            <ChatFileCard key={f.id} fileId={f.id} name={f.name} size={f.size} />
                          ))}
                          {m.text && (
                            <span className={atts.length ? "block pt-1" : undefined}>
                              {buildMentionSegments(m.text, mentionMembers).map((seg, i) =>
                                seg.mentionId ? (
                                  <span
                                    key={`${seg.mentionId}-${i}`}
                                    data-testid="chat-mention"
                                    className={cn(
                                      "font-semibold underline decoration-2 underline-offset-2",
                                      mine
                                        ? "text-[#0369a1] decoration-[#0369a1]/50 dark:text-[#7dd3fc] dark:decoration-[#7dd3fc]/50"
                                        : "text-[#0284c7] decoration-[#0284c7]/50 dark:text-[#38bdf8] dark:decoration-[#38bdf8]/50",
                                    )}
                                  >
                                    {seg.text}
                                  </span>
                                ) : (
                                  <span key={`p-${i}`}>{seg.text}</span>
                                ),
                              )}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <form onSubmit={submitChat} className="border-t border-border p-2.5 space-y-2 shrink-0 bg-card">
                  {replyTarget && (
                    <div
                      className="flex items-center gap-2 rounded-md border border-l-[3px] border-l-[#0284c7] border-border bg-muted/40 p-1.5"
                      data-testid="chat-reply-preview"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-[10px] font-semibold text-[#0284c7] dark:text-[#38bdf8] truncate">
                          {t("chat.replyingTo", { name: replyTarget.userName })}
                        </p>
                        <p className="text-[11px] text-muted-foreground truncate">
                          {replyTarget.text || t("chat.attachmentMessage")}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setReplyTarget(null)}
                        aria-label={t("chat.replyCancel")}
                        data-testid="chat-reply-cancel"
                        className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-destructive cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                  {pendingFile && (
                    <div
                      className="flex items-center gap-2 rounded-md border border-border bg-muted/40 p-1.5"
                      data-testid="chat-attachment-preview"
                    >
                      {pendingFile.previewUrl ? (
                        <img
                          src={pendingFile.previewUrl}
                          alt={pendingFile.name}
                          className="h-10 w-10 rounded border border-border/60 object-cover"
                        />
                      ) : (
                        <span className="h-10 w-10 rounded border border-border/60 bg-background inline-flex items-center justify-center shrink-0">
                          <FileText className="h-4 w-4 text-muted-foreground" />
                        </span>
                      )}
                      <span className="min-w-0 flex-1 truncate text-[11px] text-foreground">{pendingFile.name}</span>
                      <button
                        type="button"
                        onClick={clearPendingFile}
                        aria-label={t("chat.fileRemove")}
                        data-testid="chat-attachment-remove"
                        className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-destructive cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    className="hidden"
                    onChange={(e) => {
                      pickAttachment(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                  <div className="relative flex items-center gap-1.5">
                    {mentionPicker && mentionCandidates.length > 0 && (
                      <div
                        ref={mentionPopoverRef}
                        data-testid="chat-mention-popover"
                        className="absolute bottom-full left-0 mb-2 z-30 w-[240px] rounded-lg border border-border bg-card p-1 shadow-lg"
                      >
                        <p className="px-1.5 pb-0.5 pt-0.5 text-[10px] font-medium text-muted-foreground">
                          {t("chat.mentionTitle")}
                        </p>
                        <div className="max-h-[148px] overflow-y-auto kanban-scroll">
                          {mentionCandidates.map((cand, i) => (
                            <button
                              key={cand.id}
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                chooseMention(cand);
                              }}
                              onMouseEnter={() => setMentionPicker((cur) => (cur ? { ...cur, index: i } : cur))}
                              data-testid="chat-mention-option"
                              data-mention-name={cand.name}
                              className={cn(
                                "flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs cursor-pointer",
                                i === mentionPicker.index ? "bg-accent" : "hover:bg-accent/60",
                              )}
                            >
                              <Avatar name={cand.name} picture="" size={20} />
                              <span className="min-w-0 flex-1 truncate">{cand.name}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {emojiOpen && (
                      <div
                        ref={emojiPopoverRef}
                        data-testid="chat-emoji-popover"
                        className="absolute bottom-full left-0 mb-2 z-30 w-[248px] rounded-lg border border-border bg-card p-1.5 shadow-lg"
                      >
                        <div className="grid grid-cols-8 gap-0.5">
                          {CHAT_EMOJIS.map((em, i) => (
                            <button
                              key={`${em}-${i}`}
                              type="button"
                              onClick={() => {
                                insertEmoji(em);
                                setEmojiOpen(false);
                              }}
                              className="h-7 w-7 rounded text-base leading-none hover:bg-accent cursor-pointer"
                              aria-label={em}
                            >
                              {em}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={uploadingFile}
                      aria-label={t("chat.attachFile")}
                      title={t("chat.attachFile")}
                      data-testid="chat-file-attach"
                      className="h-9 w-9 shrink-0 rounded-lg border border-input bg-background inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-accent disabled:opacity-50 cursor-pointer"
                    >
                      <Paperclip className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEmojiOpen((v) => !v)}
                      aria-label={t("chat.emoji")}
                      title={t("chat.emoji")}
                      data-testid="chat-emoji-button"
                      className={cn(
                        "h-9 w-9 shrink-0 rounded-lg border border-input bg-background inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-accent cursor-pointer",
                        emojiOpen && "text-foreground bg-accent",
                      )}
                    >
                      <Smile className="h-4 w-4" />
                    </button>
                    <input
                      ref={chatInputRef}
                      type="text"
                      value={draft}
                      onChange={(e) => {
                        setDraft(e.target.value);
                        updateMentionPicker(e.target.value, e.target.selectionStart ?? e.target.value.length);
                      }}
                      onClick={(e) => updateMentionPicker(draft, e.currentTarget.selectionStart ?? draft.length)}
                      onPaste={onChatPaste}
                      onKeyDown={(e) => {
                        // v1.8.0: @mention picker keyboard navigation wins over send
                        if (mentionPicker && mentionCandidates.length > 0) {
                          if (e.key === "ArrowDown") {
                            e.preventDefault();
                            setMentionPicker((cur) =>
                              cur ? { ...cur, index: (cur.index + 1) % mentionCandidates.length } : cur,
                            );
                            return;
                          }
                          if (e.key === "ArrowUp") {
                            e.preventDefault();
                            setMentionPicker((cur) =>
                              cur ? { ...cur, index: (cur.index - 1 + mentionCandidates.length) % mentionCandidates.length } : cur,
                            );
                            return;
                          }
                          if (e.key === "Enter" || e.key === "Tab") {
                            e.preventDefault();
                            chooseMention(mentionCandidates[mentionPicker.index] ?? mentionCandidates[0]);
                            return;
                          }
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setMentionPicker(null);
                            return;
                          }
                        }
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void submitChat();
                        }
                      }}
                      maxLength={2000}
                      placeholder={uploadingFile ? t("chat.fileSending") : t("chat.inputPlaceholder")}
                      aria-label={t("chat.inputPlaceholder")}
                      data-testid="chat-input"
                      className="flex-1 h-9 min-w-0 rounded-lg border border-input bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={uploadingFile || (!draft.trim() && !pendingFile)}
                      aria-label={t("chat.send")}
                      data-testid="chat-send-button"
                      className="h-9 w-9 p-0 shrink-0"
                    >
                      <Send className="h-3.5 w-3.5" />
                    </Button>
                  </div>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {lang === "id"
                  ? `Terkirim sebagai ${user?.name ?? ""}`
                  : `Sending as ${user?.name ?? ""}`}
              </p>
                </form>
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-5 text-center">
                <MessageSquare className="h-8 w-8 text-muted-foreground/50" />
                <p className="text-xs font-medium text-foreground">{t("chat.onlyCloud")}</p>
                <p className="text-[11px] text-muted-foreground leading-relaxed">{t("chat.localLogHint")}</p>
                <div className="flex flex-wrap justify-center gap-1.5 pt-1">
                  {!user && (
                    <Button size="sm" onClick={() => setAuthDialogOpen(true)}>
                      {t("auth.signInGoogle")}
                    </Button>
                  )}
                  {user && (
                    <>
                      <Button size="sm" variant="outline" onClick={() => setCreateGroupOpen(true)}>
                        {t("group.newGroup")}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setJoinGroupOpen(true)}>
                        {t("group.joinGroup")}
                      </Button>
                    </>
                  )}
                </div>
              </div>
            )
          ) : (
            /* Activity log tab */
            <div className="flex flex-1 flex-col min-h-0" data-testid="activity-log-list">
              <div className="border-b border-border px-3 py-2 bg-muted/25 shrink-0">
                <p className="text-[11px] font-medium text-foreground">
                  {isCloudBoard ? t("activity.cloudSubtitle") : t("activity.localSubtitle")}                </p>
              </div>

              <div className="flex-1 overflow-y-auto kanban-scroll p-2.5 space-y-2">
                {displayLogs.length === 0 && (
                  <p className="py-10 text-center text-xs text-muted-foreground">{t("activity.empty")}</p>
                )}
                {displayLogs.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex items-start gap-2 rounded-lg border border-border/50 bg-background px-2 py-1.5"
                    data-log-id={entry.id}
                    data-log-user={entry.userName}
                  >
                    <Avatar name={entry.userName} size={22} />
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] leading-snug text-foreground break-words [overflow-wrap:anywhere]">
                        <span className="font-semibold">{entry.userName}</span>{" "}
                        <span className="text-muted-foreground">· {entry.summary}</span>
                      </p>
                      <p className="mt-0.5 text-[10px] text-muted-foreground/80">
                        {formatRelativeTimeLocalized(entry.createdAt)}
                      </p>
                    </div>
                  </div>
                ))}
              </div>

              {!isCloudBoard && (
                <div className="border-t border-border px-3 py-2 shrink-0 flex items-center justify-between gap-2">
                  <p className="text-[10px] text-muted-foreground flex items-center gap-1">
                    <Users className="h-3 w-3" />
                    {localLogs.length} log tersimpan lokal
                  </p>
                  {localLogs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        if (confirmClear) {
                          void clearLocalLogs();
                          setConfirmClear(false);
                        } else {
                          setConfirmClear(true);
                          setTimeout(() => setConfirmClear(false), 3500);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[10px] font-medium text-muted-foreground hover:bg-accent hover:text-destructive cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                      {confirmClear
                        ? lang === "id"
                          ? "Klik lagi untuk hapus"
                          : "Click again to confirm"
                        : t("activity.clearLocal")}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {viewingImage && (
        <ChatImageLightbox
          fileId={viewingImage.fileId}
          name={viewingImage.name}
          onClose={() => setViewingImage(null)}
        />
      )}
    </aside>
  );
}

/** Render plain description text, auto-linking http(s) URLs so important links are one tap away. */
function linkifyDescription(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const re = /(https?:\/\/[^\s<>"')\]]+)/g;
  let last = 0;
  let key = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push(
      <a
        key={`link-${key++}`}
        href={m[1]}
        target="_blank"
        rel="noopener noreferrer"
        className="text-[#0284c7] underline underline-offset-2 break-all dark:text-[#38bdf8]"
      >
        {m[1]}
      </a>,
    );
    last = m.index + m[1].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** v1.6.0: group description block above the chat (owner/lead editable, live-synced). */
function GroupDescriptionBlock({
  groupId,
  role,
  description,
}: {
  groupId: string;
  role: GroupRole | null;
  description: string;
}) {
  const { t } = useI18n();
  const setGroupDescription = useGroupStore((s) => s.setGroupDescription);
  const canEdit = canManageGroupWorkflow(role);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(description);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!editing) setValue(description);
  }, [description, editing]);

  const startEdit = () => {
    setValue(description);
    setEditing(true);
  };

  const save = async () => {
    if (saving) return;
    setSaving(true);
    const ok = await setGroupDescription(groupId, value);
    setSaving(false);
    if (ok) setEditing(false);
  };

  const trimmed = description.trim();
  // v1.7.0: long descriptions start collapsed so the chat stays usable —
  // clicking the text (or the chevron) shows the full version with its own scroll.
  const [expanded, setExpanded] = useState(false);
  const isLong = trimmed.length > 140 || trimmed.split("\n").length > 4;

  if (!editing && !trimmed) {
    if (!canEdit) return null;
    return (
      <div className="border-b border-border px-3 py-1.5 shrink-0" data-testid="group-description-block">
        <button
          type="button"
          onClick={startEdit}
          data-testid="group-description-add"
          className="w-full rounded-md border border-dashed border-border px-2 py-1.5 text-left text-[10.5px] text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
        >
          + {t("chat.descriptionAdd")}
        </button>
      </div>
    );
  }

  if (!editing) {
    return (
      <div
        className="border-b border-border px-3 py-2 shrink-0 bg-background/60"
        data-testid="group-description-block"
        data-description={trimmed}
        data-expanded={expanded ? "true" : "false"}
      >
        <div className="flex items-start justify-between gap-1.5">
          <p className="pt-0.5 text-[9.5px] font-semibold uppercase tracking-wide text-muted-foreground/80">
            {t("chat.descriptionLabel")}
          </p>
          <span className="flex items-center gap-0.5 shrink-0">
            {canEdit && (
              <button
                type="button"
                onClick={startEdit}
                aria-label={t("chat.descriptionEdit")}
                title={t("chat.descriptionEdit")}
                data-testid="group-description-edit"
                className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
              >
                <Pencil className="h-3 w-3" />
              </button>
            )}
            {isLong && (
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                aria-expanded={expanded}
                aria-label={expanded ? t("chat.descShowLess") : t("chat.descShowMore")}
                title={expanded ? t("chat.descShowLess") : t("chat.descShowMore")}
                data-testid="group-description-toggle"
                className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
              >
                {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>
            )}
          </span>
        </div>
        <div
          onClick={() => {
            if (isLong) setExpanded((v) => !v);
          }}
          className={cn(
            "mt-0.5 text-[11px] leading-relaxed text-foreground/90 break-words [overflow-wrap:anywhere] whitespace-pre-wrap",
            isLong && !expanded && "line-clamp-2 cursor-pointer hover:text-foreground",
            expanded && "max-h-48 overflow-y-auto kanban-scroll pr-1",
          )}
          title={isLong && !expanded ? t("chat.descShowMore") : undefined}
        >
          {linkifyDescription(trimmed)}
        </div>
        {isLong && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            data-testid="group-description-more"
            className="mt-0.5 text-[10px] font-medium text-[#0284c7] hover:underline dark:text-[#38bdf8] cursor-pointer"
          >
            {expanded ? t("chat.descShowLess") : t("chat.descShowMore")}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="border-b border-border px-3 py-2 shrink-0 bg-background/60" data-testid="group-description-block">
      <p className="text-[9.5px] font-semibold uppercase tracking-wide text-muted-foreground/80">
        {t("chat.descriptionLabel")}
      </p>
      <textarea
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void save();
          }
          if (e.key === "Escape") {
            e.preventDefault();
            setEditing(false);
          }
        }}
        rows={3}
        maxLength={2000}
        placeholder={t("chat.descriptionPlaceholder")}
        aria-label={t("chat.descriptionLabel")}
        data-testid="group-description-input"
        autoFocus
        className="mt-1 w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-[11px] leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
      />
      <div className="mt-1.5 flex items-center justify-end gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 px-2 text-[11px]"
          onClick={() => setEditing(false)}
          disabled={saving}
          data-testid="group-description-cancel"
        >
          {t("chat.descriptionCancel")}
        </Button>
        <Button
          type="button"
          size="sm"
          className="h-7 px-2 text-[11px]"
          onClick={() => void save()}
          disabled={saving}
          data-testid="group-description-save"
        >
          {t("chat.descriptionSave")}
        </Button>
      </div>
    </div>
  );
}

/** v1.6.0: authorized chat image thumbnail (object URL cached per fileId). */
function ChatImageThumb({ fileId, alt, onOpen }: { fileId: string; alt: string; onOpen: () => void }) {
  const { t } = useI18n();
  const serverUrl = useGroupStore((s) => s.serverUrl);
  const token = useGroupStore((s) => s.token);
  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    if (!token) {
      setFailed(true);
      return;
    }
    chatFileObjectUrl(serverUrl, token, activeGroupId, fileId)
      .then((u) => {
        if (alive) setUrl(u);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [serverUrl, token, activeGroupId, fileId]);

  if (failed) {
    return (
      <span className="block rounded border border-border/50 bg-muted/40 px-2 py-1.5 text-[10px] text-muted-foreground">
        {t("chat.imageLoadFailed")}
      </span>
    );
  }
  if (!url) {
    return <div className="h-32 w-full max-w-[220px] animate-pulse rounded border border-border/50 bg-muted/40" data-testid="chat-image-loading" />;
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      className="block cursor-zoom-in"
      data-testid="chat-image-thumb"
      title={t("chat.imageViewFull")}
    >
      <img
        src={url}
        alt={alt}
        className="block max-h-48 max-w-full rounded border border-border/50 object-cover"
      />
    </button>
  );
}

/** v1.7.0: non-image chat attachment — tap the card to download the file. */
function ChatFileCard({ fileId, name, size }: { fileId: string; name: string; size: number }) {
  const { t, lang } = useI18n();
  const serverUrl = useGroupStore((s) => s.serverUrl);
  const token = useGroupStore((s) => s.token);
  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const [busy, setBusy] = useState(false);

  const onDownload = async () => {
    if (busy) return;
    if (!token) {
      toast.error(t("chat.fileLoadFailed"));
      return;
    }
    setBusy(true);
    try {
      const saved = await downloadChatFile(serverUrl, token, activeGroupId, fileId, name);
      if (saved) toast.success(t("chat.fileSaved"));
    } catch {
      toast.error(t("chat.fileLoadFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="chat-file-card"
      className="flex items-center gap-2 rounded border border-border/50 bg-muted/40 px-2 py-1.5"
    >
      <FileText className="h-4 w-4 shrink-0 text-[#0284c7] dark:text-[#38bdf8]" />
      <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-foreground" title={name}>
        {name}
      </span>
      {size > 0 && <span className="shrink-0 text-[10px] text-muted-foreground">{formatChatFileSize(size, lang)}</span>}
      <button
        type="button"
        onClick={() => void onDownload()}
        disabled={busy}
        aria-label={t("chat.fileDownload")}
        title={t("chat.fileDownload")}
        data-testid="chat-file-download"
        className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50 cursor-pointer"
      >
        <Download className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/** v1.6.0: full-size chat image viewer (portal overlay, Esc/click to close). */
function ChatImageLightbox({ fileId, name, onClose }: { fileId: string; name: string; onClose: () => void }) {
  const { t } = useI18n();
  const serverUrl = useGroupStore((s) => s.serverUrl);
  const token = useGroupStore((s) => s.token);
  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const [url, setUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // v1.7.1: save the image via the same mechanism as file downloads (native
  // Save As dialog on desktop — WebView2 blocks anchor downloads).
  const onSave = async () => {
    if (saving) return;
    if (!token) {
      toast.error(t("chat.fileLoadFailed"));
      return;
    }
    setSaving(true);
    try {
      const saved = await downloadChatFile(serverUrl, token, activeGroupId, fileId, name);
      if (saved) toast.success(t("chat.fileSaved"));
    } catch {
      toast.error(t("chat.fileLoadFailed"));
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    let alive = true;
    if (!token) return;
    chatFileObjectUrl(serverUrl, token, activeGroupId, fileId)
      .then((u) => {
        if (alive) setUrl(u);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [serverUrl, token, activeGroupId, fileId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-[90] flex flex-col items-center justify-center gap-2 bg-black/80 p-4"
      onClick={onClose}
      data-testid="chat-image-lightbox"
    >
      {url ? (
        <img
          src={url}
          alt={name}
          className="max-h-[80vh] max-w-full rounded-md object-contain shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        />
      ) : (
        <div className="h-40 w-40 animate-pulse rounded bg-white/20" />
      )}
      <p className="max-w-full truncate text-[11px] text-white/80">{name}</p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void onSave()}
          disabled={saving}
          aria-label={t("chat.fileDownload")}
          title={t("chat.fileDownload")}
          data-testid="chat-image-save"
          className="inline-flex items-center gap-1.5 rounded-md bg-white/10 px-3 py-1 text-[11px] text-white hover:bg-white/20 disabled:opacity-50 cursor-pointer"
        >
          <Download className="h-3.5 w-3.5" /> {t("chat.fileDownload")}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md bg-white/10 px-3 py-1 text-[11px] text-white hover:bg-white/20 cursor-pointer"
        >
          ✕
        </button>
      </div>
    </div>,
    document.body,
  );
}

function StatCell({
  label,
  value,
  accent = false,
  danger = false,
  testId,
}: {
  label: string;
  value: number;
  accent?: boolean;
  danger?: boolean;
  testId?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-md border px-1.5 py-1 text-center",
        danger
          ? "border-destructive/30 bg-destructive/5"
          : accent
            ? "border-[#0284c7]/30 bg-[#f0f9ff] dark:border-[#38bdf8]/30 dark:bg-[#0284c7]/12"
            : "border-border bg-muted/30",
      )}
      data-testid={testId}
    >
      <p
        className={cn(
          "text-[13px] font-bold leading-none tabular-nums",
          danger ? "text-destructive" : accent ? "text-[#0369a1] dark:text-[#7dd3fc]" : "text-foreground",
        )}
      >
        {value}
      </p>
      <p className="mt-0.5 text-[9px] leading-tight text-muted-foreground">{label}</p>
    </div>
  );
}

/** Group / board performance statistics derived from current tasks + members. */
function StatsPanel() {
  const { t } = useI18n();
  const tasks = useTaskStore((s) => s.tasks);
  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const groups = useGroupStore((s) => s.groups);
  const isCloudBoard = activeGroupId !== PERSONAL_GROUP_ID;
  const group = isCloudBoard ? groups.find((g) => g.id === activeGroupId) ?? null : null;

  const stats = useMemo(() => computeBoardStats(tasks, group?.members ?? []), [tasks, group]);

  return (
    <div className="flex flex-1 flex-col min-h-0" data-testid="stats-panel">
      <div className="border-b border-border px-3 py-2 bg-muted/25 shrink-0">
        <p className="text-[11px] font-semibold text-foreground">
          {isCloudBoard ? t("stats.title") : t("stats.localTitle")}
        </p>
        <p className="text-[10px] text-muted-foreground">
          {isCloudBoard ? t("stats.subtitle") : t("stats.localSubtitle")}
        </p>
      </div>

      <div className="flex-1 overflow-y-auto kanban-scroll p-3 space-y-3">
        {stats.total === 0 ? (
          <p className="py-10 text-center text-xs text-muted-foreground">{t("stats.emptyBoard")}</p>
        ) : (
          <>
            <div className="rounded-lg border border-border bg-background px-3 py-2.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-foreground">{t("stats.completion")}</span>
                <span className="font-semibold tabular-nums text-[#0369a1] dark:text-[#7dd3fc]">
                  {stats.percent}%
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-[#0284c7] transition-[width] duration-300 dark:bg-[#38bdf8]"
                  style={{ width: `${stats.percent}%` }}
                />
              </div>
              <div className="mt-2 grid grid-cols-3 gap-1.5">
                <StatCell label={t("stats.totalTasks")} value={stats.total} testId="stats-total" />
                <StatCell label={t("stats.done")} value={stats.done} accent testId="stats-done" />
                <StatCell label={t("stats.inProgress")} value={stats.inProgress} testId="stats-inprogress" />
                <StatCell label={t("stats.todo")} value={stats.todo} testId="stats-todo" />
                <StatCell label={t("stats.overdue")} value={stats.overdue} danger testId="stats-overdue" />
                <StatCell label={t("stats.unassigned")} value={stats.unassigned} testId="stats-unassigned" />
              </div>
            </div>

            <div>
              <p className="mb-1.5 text-[11px] font-semibold text-foreground">{t("stats.membersTitle")}</p>
              {stats.members.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border px-3 py-3 text-center text-[11px] text-muted-foreground">
                  {t("stats.noMembers")}
                </p>
              ) : (
                <div className="space-y-1.5">
                  {stats.members.map((m) => (
                    <div
                      key={m.id}
                      data-testid="stats-member-row"
                      data-member-id={m.id}
                      className="rounded-lg border border-border/60 bg-background px-2.5 py-2"
                    >
                      <div className="flex items-center gap-2">
                        <Avatar name={m.name} picture={m.picture || undefined} size={22} />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[11px] font-medium text-foreground">{m.name}</p>
                          {m.role && <RoleBadge role={m.role as GroupRole} compact />}
                        </div>
                        <div className="shrink-0 text-right">
                          <p className="text-[11px] font-semibold tabular-nums text-foreground">
                            {t("stats.memberOf", { done: m.done, total: m.total })}
                          </p>
                          {m.overdue > 0 && (
                            <p className="text-[10px] font-medium text-destructive">
                              {t("stats.overdueChip", { n: m.overdue })}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-[#0284c7] dark:bg-[#38bdf8]"
                          style={{ width: `${m.percent}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
