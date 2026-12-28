import { memo } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { motion } from "framer-motion";
import { Check, Copy, Eye, Hand, MessageSquare, MoreHorizontal, ShieldCheck, Trash2, UserCheck } from "lucide-react";
import type { ColumnId, GroupRole, Task } from "@/types";
import { cn } from "@/lib/utils";
import { columnLabelById, priorityLabel, useI18n } from "@/i18n";
import { formatDoneDate, taskCompletedAtMs } from "@/lib/doneTracking";
import { formatAssigneeNames, getTaskAssignees } from "@/lib/assignees";
import {
  canClaimTask,
  canDeleteTask,
  canDragTask,
  canMoveTask,
} from "@/lib/permissions";
import { useGroupStore } from "@/stores/groupStore";
import { useTaskStore } from "@/stores/taskStore";
import { PERSONAL_GROUP_ID } from "@/types";
import { DeadlineBadge } from "@/components/DeadlineBadge";
import { PriorityBadge } from "@/components/PriorityBadge";
import { Avatar } from "@/components/Avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export interface TaskCardVisualProps {
  task: Task;
  compact?: boolean;
  dense?: boolean;
  isOverlay?: boolean;
  isPlaceholder?: boolean;
  now?: Date;
  onToggleDone?: (e: React.MouseEvent) => void;
  onOpenDetails?: () => void;
  onDuplicate?: () => void;
  onDelete?: () => void;
  onMoveTo?: (status: ColumnId) => void;
}

const PRIORITY_RAIL: Record<Task["priority"], string> = {
  high: "bg-red-500",
  medium: "bg-amber-500",
  low: "bg-emerald-500",
};

const DENSE_PRIORITY_TEXT: Record<Task["priority"], string> = {
  high: "text-red-700 dark:text-red-300",
  medium: "text-amber-700 dark:text-amber-300",
  low: "text-emerald-700 dark:text-emerald-300",
};

function useCardPermissions(task: Task) {
  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const groups = useGroupStore((s) => s.groups);
  const user = useGroupStore((s) => s.user);
  const isCloud = activeGroupId !== PERSONAL_GROUP_ID;
  const group = isCloud ? groups.find((g) => g.id === activeGroupId) ?? null : null;
  const role: GroupRole | null = group
    ? ((group.members.find((m) => m.id === user?.id)?.role as GroupRole | undefined) ?? group.role ?? null)
    : null;
  const requireApproval = Boolean(group?.requireDoneApproval);
  return {
    isCloud,
    role,
    userId: user?.id,
    requireApproval,
    canDelete: !isCloud || canDeleteTask(role),
    canMoveTo: (target: ColumnId) =>
      !isCloud || canMoveTask(role, user?.id, task, target, requireApproval),
    canToggleDone: () => {
      const target = task.status === "done" ? "todo" : "done";
      return !isCloud || canMoveTask(role, user?.id, task, target, requireApproval);
    },
    canDrag: !isCloud || canDragTask(role, user?.id, task),
    canClaim: isCloud && canClaimTask(role, task),
  };
}

/** Stacked multi-PIC avatars (2+ people can share one task). */
function AssigneeStack({ task, size = 16, max = 2 }: { task: Task; size?: number; max?: number }) {
  const list = getTaskAssignees(task);
  if (list.length === 0) return null;
  const shown = list.slice(0, max);
  const rest = list.length - shown.length;
  return (
    <span className="inline-flex shrink-0 items-center" title={formatAssigneeNames(task)}>
      {shown.map((a, i) => (
        <span key={a.id} className={cn("rounded-full ring-1 ring-card", i > 0 && "-ml-1.5")}>
          <Avatar name={a.name} picture={a.picture || undefined} size={size} />
        </span>
      ))}
      {rest > 0 && (
        <span
          style={{ height: size, minWidth: size }}
          className="-ml-1.5 inline-flex items-center justify-center rounded-full bg-muted px-1 text-[9px] font-semibold text-muted-foreground ring-1 ring-card"
        >
          +{rest}
        </span>
      )}
    </span>
  );
}

export function TaskCardVisual({
  task,
  compact = false,
  dense = false,
  isOverlay = false,
  isPlaceholder = false,
  now,
  onToggleDone,
  onOpenDetails,
  onDuplicate,
  onDelete,
  onMoveTo,
}: TaskCardVisualProps) {
  const { t, lang } = useI18n();
  const isDone = task.status === "done";
  const perms = useCardPermissions(task);
  const commentCount = task.comments?.length ?? 0;
  // v1.4.2: completion date chip on done cards ("Selesai 28 Des").
  const doneOnMs = isDone ? taskCompletedAtMs(task) : null;

  return (
    <motion.div
      initial={isOverlay || isPlaceholder ? false : { opacity: 0, y: 3 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.12, ease: "easeOut" }}
      onClick={isPlaceholder ? undefined : onOpenDetails}
      className={cn(
        "group relative overflow-hidden rounded-md border text-left transition-colors duration-150 select-none",
        isOverlay
          ? "rotate-[1.5deg] cursor-grabbing border-[#0284c7]/50 bg-card shadow-xl ring-1 ring-[#0284c7]/20"
          : isPlaceholder
            ? "border-dashed border-zinc-400/70 bg-zinc-200/40 dark:border-zinc-600 dark:bg-zinc-800/35"
            : perms.canDrag
              ? "card-motif border-[#d4d4d8] bg-card shadow-none hover:border-zinc-400 dark:border-zinc-700 dark:hover:border-zinc-500 cursor-grab active:cursor-grabbing"
              : "card-motif border-[#d4d4d8] bg-card shadow-none hover:border-zinc-400 dark:border-zinc-700 cursor-pointer",
        dense ? "px-2 pb-1.5 pt-2" : compact ? "px-2.5 pb-2 pt-2.5" : "px-3 pb-2.5 pt-3",
      )}
      data-priority={task.priority}
    >

      <div className={cn("flex items-start gap-2", isPlaceholder && "opacity-0")}>
        <button
          type="button"
          tabIndex={-1}
          aria-label={isDone ? t("card.markNotDone") : t("card.markDone")}
          onClick={(e) => {
            e.stopPropagation();
            if (perms.canToggleDone()) onToggleDone?.(e);
          }}
          disabled={!perms.canToggleDone()}
          onPointerDown={(e) => e.stopPropagation()}
          className={cn(
            "mt-0.5 flex h-[16px] w-[16px] shrink-0 items-center justify-center rounded-full border transition-colors",
            perms.canToggleDone() ? "cursor-pointer" : "cursor-not-allowed opacity-50",
            isDone
              ? "border-[#0284c7] bg-[#0284c7] text-white hover:bg-[#0369a1] dark:border-[#38bdf8] dark:bg-[#0284c7]"
              : "border-zinc-300 bg-transparent text-transparent hover:border-[#0284c7] hover:text-[#0284c7] dark:border-zinc-600 dark:hover:border-[#38bdf8] dark:hover:text-[#38bdf8]",
          )}
        >
          <Check className="h-2.5 w-2.5 stroke-[2.5]" />
        </button>

        <div className="min-w-0 flex-1">
          {dense ? (
            <>
              {/* Full-width title (never squeezed by the actions button) */}
              <p
                className={cn(
                  "text-[12px] font-medium leading-[1.3] break-words [overflow-wrap:anywhere]",
                  isDone ? "text-muted-foreground line-through decoration-zinc-300 dark:decoration-zinc-600" : "text-foreground",
                )}
              >
                {task.title}
              </p>
              <div className="mt-1 flex min-w-0 flex-wrap items-center justify-between gap-x-1 gap-y-0.5">
                <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 whitespace-normal [overflow-wrap:anywhere] text-[9.5px] font-semibold leading-none",
                      DENSE_PRIORITY_TEXT[task.priority],
                    )}
                    title={t("card.priorityWithValue", { p: priorityLabel(task.priority, "short") })}
                    data-testid="priority-badge"
                  >
                    <span className={cn("h-[9px] w-[3px]", PRIORITY_RAIL[task.priority])} aria-hidden="true" />
                    {t("card.priorityWithValue", { p: priorityLabel(task.priority, "short") })}
                  </span>
                  <DeadlineBadge deadline={task.deadline} status={task.status} now={now} compact tiny />
                  {doneOnMs !== null && (
                    <span
                      className="inline-flex items-center whitespace-normal [overflow-wrap:anywhere] text-[9.5px] font-medium leading-none text-emerald-700 dark:text-emerald-300"
                      data-testid="card-done-date"
                    >
                      {t("card.doneOn", { date: formatDoneDate(doneOnMs, lang) })}
                    </span>
                  )}
                  {isDone && task.completionProof && (
                    <ShieldCheck
                      className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-300/90"
                      aria-label={t("proof.cardTitle")}
                      data-testid="card-proof-badge"
                    />
                  )}
                  {task.claimedById && (
                    <span
                      className="inline-flex shrink-0 items-center text-zinc-500 dark:text-zinc-300"
                      title={t("claim.claimedBy", { name: task.claimedByName || "" })}
                      data-testid="card-claim-badge"
                    >
                      <UserCheck className="h-3 w-3" />
                    </span>
                  )}
                  <AssigneeStack task={task} size={15} max={1} />
                  {perms.canClaim && !isDone && (
                    <button
                      type="button"
                      data-testid="card-claim-button"
                      aria-label={t("claim.action")}
                      title={t("claim.action")}
                      onClick={(e) => {
                        e.stopPropagation();
                        void useTaskStore.getState().claimTask(task.id);
                      }}
                      onPointerDown={(e) => e.stopPropagation()}
                      className="inline-flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded border border-zinc-200 bg-zinc-50 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-700 dark:border-zinc-500/40 dark:bg-zinc-500/10 dark:text-zinc-300 dark:hover:bg-zinc-500/20 transition-colors cursor-pointer"
                    >
                      <Hand className="h-2.5 w-2.5" />
                    </button>
                  )}
                </div>
                {!isOverlay && !isPlaceholder && (
                  <div
                    className="shrink-0"
                    onClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label={t("card.actionsFor", { title: task.title })}
                          className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted-foreground/70 hover:bg-accent hover:text-foreground cursor-pointer"
                        >
                          <MoreHorizontal className="h-3 w-3" />
                        </button>
                      </DropdownMenuTrigger>
                      <CardActionsMenuContent
                        task={task}
                        onOpenDetails={onOpenDetails}
                        onDuplicate={onDuplicate}
                        onDelete={onDelete}
                        onMoveTo={onMoveTo}
                      />
                    </DropdownMenu>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <p
                className={cn(
                  "font-medium leading-[1.35] break-words [overflow-wrap:anywhere]",
                  compact ? "text-[12.5px]" : "text-[13px]",
                  isDone
                    ? "text-muted-foreground line-through decoration-zinc-300 dark:decoration-zinc-600"
                    : "text-foreground",
                )}
              >
                {task.title}
              </p>

              {!compact && task.description && (
                <p className="mt-1 text-xs leading-snug text-muted-foreground line-clamp-2 break-words [overflow-wrap:anywhere]">
                  {task.description}
                </p>
              )}

              <div className="mt-1.5 flex items-center justify-between gap-1">
                <div className="flex flex-wrap items-center gap-1 min-w-0">
                  <PriorityBadge priority={task.priority} compact={compact} />
                  <DeadlineBadge deadline={task.deadline} status={task.status} now={now} compact={compact} />
                  {doneOnMs !== null && (
                    <span
                      className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded bg-emerald-100/80 px-1 py-px text-[10px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                      data-testid="card-done-date"
                    >
                      {t("card.doneOn", { date: formatDoneDate(doneOnMs, lang) })}
                    </span>
                  )}
                  {commentCount > 0 && (
                    <span className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground" title={t("card.commentsCount", { n: commentCount })}>
                      <MessageSquare className="h-2.5 w-2.5" /> {commentCount}
                    </span>
                  )}
                  {isDone && task.completionProof && (
                    <span
                      className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-100/80 px-1 py-px text-[10px] font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                      title={t("proof.cardTitle")}
                      data-testid="card-proof-badge"
                    >
                      <ShieldCheck className="h-2.5 w-2.5" />
                    </span>
                  )}
                  {task.claimedById && (
                    <span
                      className="inline-flex shrink-0 items-center gap-0.5 rounded bg-zinc-100 px-1 py-px text-[10px] font-semibold text-zinc-600 dark:bg-zinc-500/15 dark:text-zinc-300"
                      title={t("claim.claimedBy", { name: task.claimedByName || "" })}
                      data-testid="card-claim-badge"
                    >
                      <UserCheck className="h-2.5 w-2.5" />
                      {(task.claimedByName || "").split(" ")[0]}
                    </span>
                  )}
                  {perms.canClaim && !isDone && (
                    <button
                      type="button"
                      data-testid="card-claim-button"
                      aria-label={t("claim.action")}
                      title={t("claim.action")}
                      onClick={(e) => {
                        e.stopPropagation();
                        void useTaskStore.getState().claimTask(task.id);
                      }}
                      onPointerDown={(e) => e.stopPropagation()}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-600 hover:bg-zinc-100 dark:border-zinc-500/40 dark:bg-zinc-500/10 dark:text-zinc-300 dark:hover:bg-zinc-500/20 transition-colors cursor-pointer"
                    >
                      <Hand className="h-2.5 w-2.5" />
                      {t("claim.actionShort")}
                    </button>
                  )}
                </div>

                {!compact && (
                  <div className="shrink-0">
                    <AssigneeStack task={task} size={16} />
                  </div>
                )}

                {!isOverlay && !isPlaceholder && (
                  <div
                    className="flex items-center shrink-0 opacity-60 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                    onClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <DropdownMenu>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              aria-label={t("card.actionsFor", { title: task.title })}
                              className="flex h-5 w-5 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
                            >
                              <MoreHorizontal className="h-3.5 w-3.5" />
                            </button>
                          </DropdownMenuTrigger>
                        </TooltipTrigger>
                        <TooltipContent side="top">{t("card.taskActions")}</TooltipContent>
                      </Tooltip>
                      <CardActionsMenuContent
                        task={task}
                        onOpenDetails={onOpenDetails}
                        onDuplicate={onDuplicate}
                        onDelete={onDelete}
                        onMoveTo={onMoveTo}
                      />
                    </DropdownMenu>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </motion.div>
  );
}

function CardActionsMenuContent({
  task,
  onOpenDetails,
  onDuplicate,
  onDelete,
  onMoveTo,
}: {
  task: Task;
  onOpenDetails?: () => void;
  onDuplicate?: () => void;
  onDelete?: () => void;
  onMoveTo?: (status: ColumnId) => void;
}) {
  const { t } = useI18n();
  const perms = useCardPermissions(task);
  const moveTargets = (["todo", "in_progress", "done"] as ColumnId[]).filter(
    (c) => task.status !== c && perms.canMoveTo(c),
  );
  return (
    <DropdownMenuContent align="end" className="w-52">
      <DropdownMenuLabel className="text-[11px]">{t("card.manageTask")}</DropdownMenuLabel>
      <DropdownMenuItem onSelect={onOpenDetails}>
        <Eye /> {t("card.openDetails")}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onDuplicate} disabled={perms.isCloud && !perms.canMoveTo(task.status)}>
        <Copy /> {t("card.duplicateTask")}
      </DropdownMenuItem>

      {perms.canClaim && task.status !== "done" && (
        <DropdownMenuItem
          data-testid="menu-claim-task"
          onSelect={() => void useTaskStore.getState().claimTask(task.id)}
        >
          <Hand /> {t("claim.menuClaim")}
        </DropdownMenuItem>
      )}

      {moveTargets.length > 0 && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-[11px]">{t("card.moveTo")}</DropdownMenuLabel>
          {moveTargets.includes("todo") && (
            <DropdownMenuItem onSelect={() => onMoveTo?.("todo")}>
              <span className="h-2 w-2 rounded-full bg-zinc-400" /> {columnLabelById("todo")}
            </DropdownMenuItem>
          )}
          {moveTargets.includes("in_progress") && (
            <DropdownMenuItem onSelect={() => onMoveTo?.("in_progress")}>
              <span className="h-2 w-2 rounded-full bg-amber-500" /> {columnLabelById("in_progress")}
            </DropdownMenuItem>
          )}
          {moveTargets.includes("done") && (
            <DropdownMenuItem onSelect={() => onMoveTo?.("done")}>
              <span className="h-2 w-2 rounded-full bg-emerald-500" /> {columnLabelById("done")}
            </DropdownMenuItem>
          )}
        </>
      )}

      {perms.canDelete && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={onDelete}
            className="text-destructive focus:text-destructive [&_svg]:text-destructive"
          >
            <Trash2 /> {t("card.deleteTask")}
          </DropdownMenuItem>
        </>
      )}
    </DropdownMenuContent>
  );
}

interface SortableTaskCardProps {
  task: Task;
  compact?: boolean;
  dense?: boolean;
  activeTaskId: string | null;
  now?: Date;
  onToggleDone: (taskId: string) => void;
  onOpenDetails: (taskId: string) => void;
  onDuplicate: (taskId: string) => void;
  onDelete: (taskId: string) => void;
  onMoveTo: (taskId: string, status: ColumnId) => void;
}

export const SortableTaskCard = memo(function SortableTaskCard({
  task,
  compact,
  dense,
  activeTaskId,
  now,
  onToggleDone,
  onOpenDetails,
  onDuplicate,
  onDelete,
  onMoveTo,
}: SortableTaskCardProps) {
  const perms = useCardPermissions(task);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
    disabled: !perms.canDrag,
    data: {
      type: "task",
      taskId: task.id,
      columnId: task.status,
    },
  });

  const style: React.CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition: transition ?? "transform 180ms cubic-bezier(0.2, 0, 0, 1)",
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      aria-label={`Task: ${task.title}`}
      data-task-card="true"
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" && !isDragging) {
          e.preventDefault();
          e.stopPropagation();
          onOpenDetails(task.id);
        }
      }}
      data-tour="task-card"
      data-can-drag={perms.canDrag ? "true" : "false"}
      className={cn(
        "touch-manipulation rounded-md outline-none focus-visible:ring-2 focus-visible:ring-[#0284c7]",
        isDragging && "z-0",
        !perms.canDrag && "cursor-default",
      )}
    >
      <TaskCardVisual
        task={task}
        compact={compact}
        dense={dense}
        isPlaceholder={isDragging || activeTaskId === task.id}
        now={now}
        onToggleDone={() => onToggleDone(task.id)}
        onOpenDetails={() => onOpenDetails(task.id)}
        onDuplicate={() => onDuplicate(task.id)}
        onDelete={() => onDelete(task.id)}
        onMoveTo={(status) => onMoveTo(task.id, status)}
      />
    </div>
  );
});
