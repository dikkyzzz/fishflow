import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Clock, Hand, History, MessageSquare, Send, Trash2, UserCheck, X } from "lucide-react";
import type { ColumnId, GroupRole, TaskComment } from "@/types";
import { PERSONAL_GROUP_ID } from "@/types";
import { useTaskStore } from "@/stores/taskStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useGroupStore } from "@/stores/groupStore";
import {
  canClaimTask,
  canCreateTask,
  canDeleteTask,
  canEditTaskField,
  canMoveTask,
  canStaffMoveHere,
  isTaskPic,
} from "@/lib/permissions";
import { getTaskAssignees, hasTaskAssignee, taskAssigneeIds } from "@/lib/assignees";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import {
  emptyTaskValues,
  TaskFormFields,
  valuesFromTask,
  type TaskFieldLocks,
  type TaskFormValues,
} from "@/components/TaskFormFields";
import { cn, formatRelativeTime } from "@/lib/utils";
import { formatRelativeTimeLocalized, useI18n } from "@/i18n";
import { DeadlineBadge } from "@/components/DeadlineBadge";
import { PriorityBadge } from "@/components/PriorityBadge";
import { Avatar } from "@/components/Avatar";
import { CompletionProofCard } from "@/components/CompleteTaskDialog";

function useCloudContext() {
  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const groups = useGroupStore((s) => s.groups);
  const user = useGroupStore((s) => s.user);
  const isCloud = activeGroupId !== PERSONAL_GROUP_ID;
  const group = isCloud ? groups.find((g) => g.id === activeGroupId) ?? null : null;
  const myRole: GroupRole | null = group
    ? ((group.members.find((m) => m.id === user?.id)?.role as GroupRole | undefined) ?? group.role ?? null)
    : null;
  const requireDoneApproval = Boolean(group?.requireDoneApproval);
  const members = group?.members ?? [];
  return { isCloud, group, myRole, user, requireDoneApproval, members };
}

/** New task creation modal */
export function NewTaskDialog() {
  const { t } = useI18n();
  const open = useSettingsStore((s) => s.ui.newTaskOpen);
  const defaultColumn = useSettingsStore((s) => s.ui.newTaskColumn);
  const defaultPriority = useSettingsStore((s) => s.settings.defaultPriority);
  const closeNewTask = useSettingsStore((s) => s.closeNewTask);
  const { isCloud, myRole, user, members, requireDoneApproval } = useCloudContext();
  const openCompleteTask = useSettingsStore((s) => s.openCompleteTask);

  const [values, setValues] = useState<TaskFormValues>(() =>
    emptyTaskValues(defaultColumn ?? "todo", defaultPriority),
  );
  const [submitting, setSubmitting] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      if (isCloud && !canCreateTask(myRole)) {
        toast.error(t("perm.noCreate"));
        closeNewTask();
        return;
      }
      setValues(emptyTaskValues(defaultColumn ?? "todo", defaultPriority));
      setSubmitting(false);
      const timer = setTimeout(() => titleRef.current?.focus(), 50);
      return () => clearTimeout(timer);
    }
  }, [open, defaultColumn, defaultPriority, isCloud, myRole, closeNewTask, t]);

  const handleSubmit = async () => {
    if (!values.title.trim() || submitting) return;
    if (isCloud && !canCreateTask(myRole)) {
      toast.error(t("perm.noCreate"));
      closeNewTask();
      return;
    }
    setSubmitting(true);
    try {
      await useTaskStore.getState().createTask({
        ...values,
        status: values.status === "done" ? "todo" : values.status,
      });
      toast.success(t("dialogs.taskCreated"), { description: values.title.trim() });
      closeNewTask();
    } catch {
      setSubmitting(false);
    }
  };

  const locks: TaskFieldLocks | undefined =
    isCloud && myRole === "staff"
      ? {
          allowedAssigneeIds: [null, ...(user ? [user.id] : [])],
          allowedStatusIds: requireDoneApproval ? ["todo", "in_progress"] : undefined,
        }
      : undefined;

  return (
    <Dialog open={open} onOpenChange={(v) => !v && closeNewTask()}>
      <DialogContent className="max-w-md" data-testid="new-task-dialog">
        <DialogHeader>
          <DialogTitle>{t("dialogs.newTask")}</DialogTitle>
          <DialogDescription>{t("dialogs.newTaskDesc")}</DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmit();
          }}
        >
          <TaskFormFields
            values={values}
            onChange={(patch) => setValues((v) => ({ ...v, ...patch }))}
            titleInputRef={titleRef}
            onSubmit={() => void handleSubmit()}
            locks={locks}
            isCloud={isCloud}
            members={members}
            onRequestComplete={() => {
              // New task: create it in its non-done column first, then open mandatory proof dialog.
              void (async () => {
                if (!values.title.trim()) {
                  toast.error(t("taskForm.titleRequired"));
                  return;
                }
                const created = await useTaskStore.getState().createTask({ ...values, status: values.status === "done" ? "todo" : values.status });
                toast.success(t("dialogs.taskCreated"), { description: created.title });
                closeNewTask();
                openCompleteTask(created.id);
              })();
            }}
          />

          <DialogFooter className="mt-6">
            <Button type="button" variant="outline" onClick={closeNewTask}>
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              disabled={!values.title.trim() || submitting}
              data-testid="create-task-submit"
            >
              {submitting ? t("dialogs.creating") : t("dialogs.createTask")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Progress comments thread for a task — works on both Cloud and Personal boards. */
export function TaskCommentsSection({ taskId }: { taskId: string }) {
  const { t, lang } = useI18n();
  const task = useTaskStore((s) => s.tasks.find((t) => t.id === taskId) ?? null);
  const { user, myRole } = useCloudContext();
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const prevCountRef = useRef(0);

  const comments = task?.comments || [];

  useEffect(() => {
    prevCountRef.current = comments.length;
    setDraft("");
  }, [taskId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (comments.length > prevCountRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    prevCountRef.current = comments.length;
  }, [comments.length]);

  const submitComment = async () => {
    const clean = draft.trim();
    if (!clean || sending) return;
    if (clean.length > 1000) {
      toast.error(t("dialogs.commentTooLong"));
      return;
    }
    setSending(true);
    const ok = await useTaskStore.getState().addComment(taskId, clean);
    setSending(false);
    if (ok) setDraft("");
  };

  const canDeleteComment = (c: TaskComment) => {
    if (myRole === "owner" || myRole === "lead") return true;
    if (!myRole) return c.userId === user?.id || c.userId === "local";
    return Boolean(user && c.userId === user.id);
  };

  const locale = lang === "id" ? "id-ID" : "en-US";

  return (
    <div className="space-y-3" data-testid="task-comments-section" data-tour="task-comments">
      <div className="flex items-center justify-between">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <MessageSquare className="h-3.5 w-3.5 text-[#0284c7] dark:text-[#38bdf8]" />
          {t("dialogs.commentsTitle")}
        </p>
        <span className="text-[11px] text-muted-foreground">
          {t("dialogs.commentsCount", { n: comments.length })}
        </span>
      </div>

      <div className="max-h-52 space-y-2 overflow-y-auto pr-1 kanban-scroll">
        {comments.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border bg-muted/25 px-3 py-3 text-center text-[11px] text-muted-foreground">
            {t("dialogs.commentsEmpty")}
          </p>
        ) : (
          comments.map((c) => (
            <div
              key={c.id}
              className="flex items-start gap-2.5 rounded-lg border border-border/60 bg-muted/25 px-2.5 py-2"
              data-testid="task-comment-item"
              data-comment-id={c.id}
            >
              <Avatar name={c.userName} picture={c.userPicture} size={24} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium text-foreground">{c.userName}</span>
                  <span className="shrink-0 text-[10px] text-muted-foreground" title={c.createdAt}>
                    {new Date(c.createdAt).toLocaleString(locale, {
                      day: "numeric",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </div>
                <p className="mt-0.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground/90 [overflow-wrap:anywhere]">
                  {c.text}
                </p>
              </div>
              {canDeleteComment(c) && (
                <button
                  type="button"
                  onClick={() => void useTaskStore.getState().deleteComment(taskId, c.id)}
                  aria-label={t("dialogs.commentDelete")}
                  title={t("dialogs.commentDelete")}
                  className="shrink-0 rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>

      <div className="space-y-1.5">
        <Textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void submitComment();
            }
          }}
          placeholder={t("dialogs.commentPlaceholder")}
          rows={2}
          maxLength={1000}
          aria-label={t("dialogs.commentsTitle")}
          data-testid="task-comment-input"
          className="min-h-[58px] text-xs"
        />
        <div className="flex items-center justify-between">
          <span className="text-[10px] text-muted-foreground">
            {draft.length > 0 ? `${draft.length}/1000` : ""}
          </span>
          <Button
            type="button"
            size="sm"
            className="h-7 text-xs"
            disabled={!draft.trim() || sending}
            onClick={() => void submitComment()}
            data-testid="task-comment-send"
          >
            <Send className="h-3 w-3" />
            {sending ? t("dialogs.commentSending") : t("dialogs.commentSend")}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Task detail & inline editing modal */
export function TaskDetailDialog() {
  const { t } = useI18n();
  const editingTaskId = useSettingsStore((s) => s.ui.editingTaskId);
  const closeEditTask = useSettingsStore((s) => s.closeEditTask);
  const openDeleteTask = useSettingsStore((s) => s.openDeleteTask);
  const tasks = useTaskStore((s) => s.tasks);
  const { isCloud, group, myRole, user, requireDoneApproval, members } = useCloudContext();

  const task = tasks.find((t) => t.id === editingTaskId) ?? null;
  const [values, setValues] = useState<TaskFormValues>(emptyTaskValues());
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (task && editingTaskId) {
      setValues(valuesFromTask(task));
      setDirty(false);
    }
  }, [editingTaskId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!task) {
    return (
      <Dialog open={false} onOpenChange={(v) => !v && closeEditTask()}>
        <span />
      </Dialog>
    );
  }

  const editable = (field: "title" | "description" | "priority" | "deadline" | "assignee" | "delete") =>
    !isCloud || canEditTaskField(myRole, user?.id, task, field, requireDoneApproval);

  const allowedStatusIds = (["todo", "in_progress", "done"] as ColumnId[]).filter(
    (s) =>
      s === task.status ||
      (!isCloud ? true : canMoveTask(myRole, user?.id, task, s, requireDoneApproval)),
  );
  const canChangeStatus = !isCloud || allowedStatusIds.some((s) => s !== task.status);

  const locks: TaskFieldLocks = {
    title: !editable("title"),
    description: !editable("description"),
    priority: !editable("priority"),
    deadline: !editable("deadline"),
    assignee: !editable("assignee"),
    status: !canChangeStatus,
    allowedStatusIds: allowedStatusIds.includes(values.status)
      ? allowedStatusIds
      : [...allowedStatusIds, values.status],
  };

  const assigneeList = getTaskAssignees(task);
  const claimAllowed = isCloud && canClaimTask(myRole, task) && task.status !== "done";
  const handleClaim = () => {
    void useTaskStore.getState().claimTask(task.id);
  };

  const canModifyAnyField =
    editable("title") || editable("description") || canChangeStatus || editable("priority") || editable("deadline") || editable("assignee");
  const staffCommentOnlyOnAssigned =
    isCloud && myRole === "staff" && hasTaskAssignee(task) && !isTaskPic(user?.id, task);

  const buildCleanPatch = () => {
    const patch: Record<string, unknown> = {};
    if (editable("title") && values.title.trim() && values.title.trim() !== task.title) patch.title = values.title.trim();
    if (editable("description") && values.description !== task.description) patch.description = values.description;
    if (editable("priority") && values.priority !== task.priority) patch.priority = values.priority;
    if (editable("deadline") && values.deadline !== task.deadline) patch.deadline = values.deadline;
    if (editable("assignee")) {
      const prevIds = taskAssigneeIds(task);
      const nextIds = values.assigneeIds;
      const changed =
        prevIds.length !== nextIds.length || nextIds.some((id) => !prevIds.includes(id));
      if (changed) patch.assigneeIds = nextIds;
    }
    if (
      values.status !== task.status &&
      values.status !== "done" &&
      (!isCloud || canMoveTask(myRole, user?.id, task, values.status, requireDoneApproval))
    ) {
      patch.status = values.status;
    }
    return patch;
  };

  const handleSave = async (closeAfter = true) => {
    if (saving) return;
    if (values.status !== task.status && !canMoveTask(myRole, user?.id, task, values.status, requireDoneApproval)) {
      const reason = canStaffMoveHere(myRole, user?.id, task, values.status, requireDoneApproval).reasonKey;
      toast.error(t(`perm.${reason ?? "permStaffPicOnly"}`));
      return;
    }
    const patch = buildCleanPatch();
    if (Object.keys(patch).length === 0) {
      if (closeAfter) closeEditTask();
      return;
    }
    setSaving(true);
    try {
      await useTaskStore.getState().updateTask(task.id, patch);
      setDirty(false);
      toast.success(t("dialogs.changesSaved"));
      if (closeAfter) closeEditTask();
    } finally {
      setSaving(false);
    }
  };

  const handleOpenChange = (open: boolean) => {
    if (!open) {
      if (dirty && canModifyAnyField) {
        void handleSave(false);
      }
      closeEditTask();
    }
  };

  return (
    <Dialog open={Boolean(editingTaskId)} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-lg max-h-[92vh] overflow-y-auto kanban-scroll">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2 pr-6">
            <PriorityBadge priority={task.priority} />
            <DeadlineBadge deadline={values.deadline} status={values.status} />
            {assigneeList.map((a) => (
              <span
                key={a.id}
                className="inline-flex items-center gap-1 rounded-md bg-accent px-1.5 py-0.5 text-[11px] font-medium text-foreground"
              >
                <Avatar name={a.name} picture={a.picture || undefined} size={16} />
                {a.name}
              </span>
            ))}
          </div>
          <DialogTitle className="sr-only">{t("dialogs.detailTitle")}</DialogTitle>
          <DialogDescription className="sr-only">{t("dialogs.detailDesc")}</DialogDescription>
        </DialogHeader>

        {(task.claimedById || claimAllowed) && (
          <div
            className={cn(
              "flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-2 text-[11px]",
              task.claimedById
                ? "border-[#0284c7]/30 bg-[#f0f9ff] text-[#0369a1] dark:border-[#38bdf8]/30 dark:bg-[#0284c7]/12 dark:text-[#7dd3fc]"
                : "border-border bg-muted/40 text-muted-foreground",
            )}
            data-testid={task.claimedById ? "detail-claim-badge" : "detail-claim-banner"}
          >
            <UserCheck className="h-3.5 w-3.5 shrink-0" />
            {task.claimedById ? (
              <span className="min-w-0 flex-1 leading-relaxed">
                {task.claimedById === user?.id
                  ? t("claim.claimedByYou")
                  : t("claim.claimedBy", { name: task.claimedByName || "" })}
                {task.claimedAt && (
                  <span className="ml-1 text-[10px] opacity-75">
                    • {formatRelativeTimeLocalized(task.claimedAt)}
                  </span>
                )}
              </span>
            ) : (
              <span className="min-w-0 flex-1 leading-relaxed">{t("claim.actionDesc")}</span>
            )}
            {claimAllowed && !task.claimedById && (
              <Button
                type="button"
                size="sm"
                className="h-7 shrink-0 text-[11px]"
                data-testid="detail-claim-button"
                onClick={handleClaim}
              >
                <Hand className="h-3 w-3" /> {t("claim.action")}
              </Button>
            )}
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSave(true);
          }}
        >
          <TaskFormFields
            values={values}
            onChange={(patch) => {
              setValues((v) => ({ ...v, ...patch }));
              setDirty(true);
            }}
            onSubmit={() => void handleSave(true)}
            locks={locks}
            isCloud={isCloud}
            members={members}
            onRequestComplete={() => {
              // Close detail first so Radix focus/pointer-events never stack, flush non-status edits, open proof dialog.
              const patch = buildCleanPatch();
              delete patch.status;
              closeEditTask();
              if (Object.keys(patch).length > 0) {
                void useTaskStore.getState().updateTask(task.id, patch);
              }
              useSettingsStore.getState().openCompleteTask(task.id);
            }}
          />

          {!canModifyAnyField && isCloud && (
            <p
              className={cn(
                "mt-3 rounded-md border px-2.5 py-2 text-[11px] leading-relaxed",
                staffCommentOnlyOnAssigned
                  ? "border-[#0284c7]/30 bg-[#f0f9ff] text-[#0369a1] dark:border-[#38bdf8]/30 dark:bg-[#0284c7]/12 dark:text-[#7dd3fc]"
                  : "border-border bg-muted/50 text-muted-foreground",
              )}
              data-testid="detail-readonly-hint"
            >
              {staffCommentOnlyOnAssigned ? t("dialogs.commentOnlyStaffHint") : t("dialogs.readOnlyHint")}
            </p>
          )}

          {task.completionProof && (
            <CompletionProofCard
              proof={task.completionProof}
              isCloud={isCloud}
              groupId={group?.id}
              canEditProof={
                !isCloud || (myRole === "owner" || myRole === "lead")
              }
              onEditProof={() => useSettingsStore.getState().openCompleteTask(task.id)}
            />
          )}

          <Separator className="my-4" />

          <TaskCommentsSection taskId={task.id} />

          <Separator className="my-4" />

          <div className="flex flex-wrap items-center justify-between gap-3 text-[11px] text-muted-foreground">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1" title={task.createdAt}>
                <Clock className="h-3 w-3" /> {t("dialogs.createdAgo", { time: formatRelativeTime(task.createdAt) })}
              </span>
              <span className="inline-flex items-center gap-1" title={task.updatedAt}>
                <History className="h-3 w-3" /> {t("dialogs.updatedAgo", { time: formatRelativeTimeLocalized(task.updatedAt) })}
              </span>
            </div>
            {editable("delete") && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                data-testid="detail-delete-task"
                onClick={() => {
                  closeEditTask();
                  openDeleteTask(task.id);
                }}
              >
                <Trash2 className="h-3.5 w-3.5" /> {t("common.delete")}
              </Button>
            )}
          </div>

          <DialogFooter className="mt-4">
            <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
              {t("common.close")}
            </Button>
            {canModifyAnyField && (
              <Button
                type="submit"
                disabled={saving}
                data-testid="detail-save-task"
                onClick={(e) => {
                  e.preventDefault();
                  void handleSave(true);
                }}
              >
                {saving ? t("common.saving") : t("dialogs.saveChanges")}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Explicit confirmation before deleting any task — prevents accidental deletion. */
export function DeleteTaskDialog() {
  const { t } = useI18n();
  const deletingTaskId = useSettingsStore((s) => s.ui.deletingTaskId);
  const closeDeleteTask = useSettingsStore((s) => s.closeDeleteTask);
  const tasks = useTaskStore((s) => s.tasks);
  const { isCloud, myRole } = useCloudContext();
  const task = tasks.find((t) => t.id === deletingTaskId) ?? null;

  const confirmDelete = async () => {
    if (!task) {
      closeDeleteTask();
      return;
    }
    if (isCloud && !canDeleteTask(myRole)) {
      toast.error(t("perm.noDelete"));
      closeDeleteTask();
      return;
    }
    const deleted = await useTaskStore.getState().deleteTask(task.id);
    closeDeleteTask();
    if (deleted) {
      toast.success(t("dialogs.taskDeleted"), {
        description: deleted.title,
        duration: 6000,
        action: {
          label: t("common.undo"),
          onClick: () => {
            void useTaskStore.getState().restoreTask(deleted);
            toast.success(t("dialogs.taskRestored"));
          },
        },
      });
    }
  };

  return (
    <AlertDialog open={Boolean(deletingTaskId)} onOpenChange={(v) => !v && closeDeleteTask()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("dialogs.deleteThisTask")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("dialogs.deleteConfirmDesc", { title: task?.title ?? "" })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={(e) => {
              e.preventDefault();
              void confirmDelete();
            }}
            className={cn("bg-destructive text-destructive-foreground hover:bg-destructive/90")}
            data-testid="confirm-delete-task"
          >
            {t("dialogs.deleteTaskConfirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
