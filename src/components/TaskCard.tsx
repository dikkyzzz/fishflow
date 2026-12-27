import { memo } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { motion } from "framer-motion";
import { Check, Copy, Eye, MessageSquare, MoreHorizontal, Trash2 } from "lucide-react";
import type { ColumnId, GroupRole, Priority, Task } from "@/types";
import { cn } from "@/lib/utils";
import { columnLabelById, priorityLabel, useI18n } from "@/i18n";
import {
  canDeleteTask,
  canDragTask,
  canMoveTask,
} from "@/lib/permissions";
import { useGroupStore } from "@/stores/groupStore";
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

const DENSE_DOT: Record<Task["priority"], string> = {
  high: "bg-rose-500",
  medium: "bg-blue-500",
  low: "bg-zinc-400",
};

function useCardPermissions(task: Task) {
  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const groups = useGroupStore((s) => s.groups);
  const user = useGroupStore((s) => s.user);
  const isCloud = activeGroupId !== PERSONAL_GROUP_ID;
  const group = isCloud ? groups.find((g) => g.id === activeGroupId) ?? null : null;
  const role: GroupRole | null = group ? group.role : null;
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
  };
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
  const { t } = useI18n();
  const isDone = task.status === "done";
  const perms = useCardPermissions(task);
  const commentCount = task.comments?.length ?? 0;

  return (
    <motion.div
      initial={isOverlay || isPlaceholder ? false : { opacity: 0, y: 3 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.12, ease: "easeOut" }}
      onClick={isPlaceholder ? undefined : onOpenDetails}
      className={cn(
        "group relative rounded-xl border text-left transition-colors duration-150 select-none",
        isOverlay
          ? "rotate-[1.5deg] cursor-grabbing border-ring/50 bg-card shadow-xl ring-1 ring-black/5 dark:ring-white/10"
          : isPlaceholder
            ? "border-dashed border-zinc-400/70 bg-zinc-200/40 dark:border-zinc-600 dark:bg-zinc-800/35"
            : "border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04)] hover:border-zinc-300 hover:shadow-[0_3px_10px_rgba(0,0,0,0.06)] dark:hover:border-zinc-600 cursor-grab active:cursor-grabbing",
        dense ? "px-2 py-1.5" : compact ? "px-2.5 py-2" : "px-3 py-2.5",
      )}
    >
      {task.priority === "high" && (
        <span
          aria-hidden="true"
          className={cn(
            "absolute left-0 top-2.5 bottom-2.5 w-[2.5px] rounded-r",
            isPlaceholder ? "bg-transparent" : "bg-rose-500/80",
          )}
        />
      )}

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
              ? "border-emerald-500 bg-emerald-500 text-white hover:bg-emerald-600"
              : "border-zinc-300 bg-transparent text-transparent hover:border-emerald-500 hover:text-emerald-500 dark:border-zinc-600",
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
              <div className="mt-1 flex items-center justify-between gap-1">
                <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
              <span className="inline-flex shrink-0 items-center gap-0.5 text-[9.5px] text-muted-foreground">
                <span className={cn("h-1.5 w-1.5 rounded-full", DENSE_DOT[task.priority])} title={task.priority} />
                <span>{priorityLabelShortLocal(task.priority)}</span>
              </span>
                  <DeadlineBadge deadline={task.deadline} status={task.status} now={now} compact tiny />
                  {task.assigneeName && (
                    <span title={task.assigneeName} className="shrink-0">
                      <Avatar name={task.assigneeName} picture={task.assigneePicture || undefined} size={15} />
                    </span>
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
                          className="flex h-4 w-4 items-center justify-center rounded text-muted-foreground/70 hover:bg-accent hover:text-foreground cursor-pointer"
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
                  {commentCount > 0 && (
                    <span className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground" title={t("card.commentsCount", { n: commentCount })}>
                      <MessageSquare className="h-2.5 w-2.5" /> {commentCount}
                    </span>
                  )}
                </div>

                {task.assigneeName && !compact && (
                  <span
                    className="inline-flex items-center gap-1 shrink-0 text-[10px] text-muted-foreground"
                    title={task.assigneeName}
                  >
                    <Avatar name={task.assigneeName} picture={task.assigneePicture || undefined} size={16} />
                  </span>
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

function priorityLabelShortLocal(p: Priority): string {
  return priorityLabel(p, "short");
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
      <DropdownMenuItem onSelect={onDuplicate} disabled={!perms.canMoveTo("todo") && perms.isCloud}>
        <Copy /> {t("card.duplicateTask")}
      </DropdownMenuItem>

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
              <span className="h-2 w-2 rounded-full bg-blue-500" /> {columnLabelById("in_progress")}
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
        "touch-manipulation rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring",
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
