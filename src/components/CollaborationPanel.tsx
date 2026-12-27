import { useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, History, MessageSquare, Send, Trash2, Users, X } from "lucide-react";
import type { GroupRole } from "@/types";
import { PERSONAL_GROUP_ID } from "@/types";
import { useGroupStore } from "@/stores/groupStore";
import { useTaskStore } from "@/stores/taskStore";
import { computeBoardStats } from "@/lib/stats";
import { cn } from "@/lib/utils";
import { formatRelativeTimeLocalized, useI18n } from "@/i18n";
import { useViewport } from "@/lib/useViewport";
import { Avatar } from "@/components/Avatar";
import { RoleBadge } from "@/components/RoleBadge";
import { Button } from "@/components/ui/button";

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

  const localLogs = useTaskStore((s) => s.localLogs);
  const clearLocalLogs = useTaskStore((s) => s.clearLocalLogs);
  const [confirmClear, setConfirmClear] = useState(false);
  const [draft, setDraft] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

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

  const submitChat = (e?: React.FormEvent) => {
    e?.preventDefault();
    const clean = draft.trim();
    if (!clean) return;
    sendChatMessage(clean);
    setDraft("");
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
                  <span className="text-xs font-semibold truncate">{activeCloudGroup?.name ?? "Grup"}</span>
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
                    return (
                      <div
                        key={m.id}
                        data-message-id={m.id}
                        data-sender={m.userName}
                        data-sender-role={senderRole ?? undefined}
                        className={cn("flex flex-col gap-1", mine ? "items-end" : "items-start")}
                      >
                        <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-muted-foreground px-0.5 max-w-[96%]">
                          <span className="font-semibold text-foreground/90 truncate max-w-[130px]">
                            {mine ? t("group.you") : m.userName}
                          </span>
                          {senderRole && <RoleBadge role={senderRole} compact />}
                          <span className="shrink-0 text-[10px]">{formatRelativeTimeLocalized(m.createdAt)}</span>
                        </div>
                        <div
                          className={cn(
                            "max-w-[92%] rounded-md border px-2.5 py-1.5 text-xs leading-relaxed break-words [overflow-wrap:anywhere] whitespace-pre-wrap",
                            mine
                              ? "border-[#0284c7]/40 border-l-[3px] border-l-[#0284c7] bg-[#f0f9ff] text-foreground dark:border-[#38bdf8]/40 dark:border-l-[#38bdf8] dark:bg-[#0284c7]/15"
                              : "border-border border-l-[3px] border-l-[#0284c7] bg-white text-foreground dark:bg-card",
                          )}
                        >
                          {m.text}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <form onSubmit={submitChat} className="border-t border-border p-2.5 space-y-2 shrink-0 bg-card">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          submitChat();
                        }
                      }}
                      maxLength={2000}
                      placeholder={t("chat.inputPlaceholder")}
                      aria-label={t("chat.inputPlaceholder")}
                      data-testid="chat-input"
                      className="flex-1 h-9 rounded-lg border border-input bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={!draft.trim()}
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
    </aside>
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
