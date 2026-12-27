import { memo, useEffect, useRef, useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { AnimatePresence, motion } from "framer-motion";
import {
  ChevronDown,
  ChevronRight,
  GripVertical,
  Pencil,
  Plus,
} from "lucide-react";
import type { ColumnId, Task } from "@/types";
import { cn } from "@/lib/utils";
import { displayColumnTitle, useI18n } from "@/i18n";
import { SortableTaskCard } from "@/components/TaskCard";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const STATUS_DOT: Record<ColumnId, string> = {
  todo: "bg-[#0033cc]",
  in_progress: "bg-[#d97706]",
  done: "bg-[#009900]",
};

interface TaskColumnProps {
  id: ColumnId;
  title: string;
  tasks: Task[];
  totalCount: number;
  collapsed: boolean;
  compact: boolean;
  dense: boolean;
  isDropTarget: boolean;
  activeTaskId: string | null;
  dragOverlayColumnId: ColumnId | null;
  now?: Date;
  onToggleCollapsed: (id: ColumnId) => void;
  onAddTask: (columnId: ColumnId) => void;
  onRenameColumn: (id: ColumnId, title: string) => void;
  onToggleTaskDone: (taskId: string) => void;
  onOpenTask: (taskId: string) => void;
  onDuplicateTask: (taskId: string) => void;
  onDeleteTask: (taskId: string) => void;
  onMoveTaskTo: (taskId: string, status: ColumnId) => void;
  onClearFilterHint?: () => void;
  isFilterActive: boolean;
  canEditColumns?: boolean;
  canAddTask?: boolean;
}

export const TaskColumn = memo(function TaskColumn({
  id,
  title,
  tasks,
  totalCount,
  collapsed,
  compact,
  dense,
  isDropTarget,
  activeTaskId,
  dragOverlayColumnId,
  now,
  onToggleCollapsed,
  onAddTask,
  onRenameColumn,
  onToggleTaskDone,
  onOpenTask,
  onDuplicateTask,
  onDeleteTask,
  onMoveTaskTo,
  onClearFilterHint,
  isFilterActive,
  canEditColumns = true,
  canAddTask = true,
}: TaskColumnProps) {
  const { t, lang } = useI18n();
  const displayTitle = displayColumnTitle({ id, title }, lang);
  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState(displayTitle);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraftTitle(displayTitle);
  }, [displayTitle]);

  useEffect(() => {
    if (editingTitle) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editingTitle]);

  const {
    attributes,
    listeners,
    setNodeRef: setSortableNodeRef,
    transform,
    transition,
    isDragging: isColumnDragging,
  } = useSortable({
    id: `col:${id}`,
    disabled: !canEditColumns,
    data: {
      type: "column",
      columnId: id,
    },
  });

  const { setNodeRef: setDropRef, isOver: isDroppableOver } = useDroppable({
    id: `col-drop:${id}`,
    data: {
      type: "column-drop",
      columnId: id,
    },
  });

  const style: React.CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition: transition ?? "transform 200ms cubic-bezier(0.2, 0, 0, 1)",
  };

  const highlighted = (isDropTarget || isDroppableOver || dragOverlayColumnId === id) && Boolean(activeTaskId);
  const isBeingDragged = activeTaskId !== null;

  const commitTitle = () => {
    setEditingTitle(false);
    if (draftTitle.trim() && draftTitle.trim() !== displayTitle) {
      onRenameColumn(id, draftTitle);
    } else {
      setDraftTitle(displayTitle);
    }
  };

  if (collapsed) {
    return (
      <motion.div
        ref={setSortableNodeRef}
        style={style}
        initial={{ opacity: 0.8 }}
        animate={{ opacity: isColumnDragging ? 0.35 : 1 }}
        data-column-id={id}
        data-column-collapsed="true"
        className={cn(
          "group/section flex w-11 shrink-0 flex-col items-center rounded-2xl border bg-column py-2 transition-colors",
          highlighted ? "border-ring/60 bg-column-drop" : "border-border",
        )}
        {...attributes}
        {...listeners}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => onToggleCollapsed(id)}
              className="flex flex-1 flex-col items-center gap-2 rounded-lg px-1 py-1 hover:bg-accent transition-colors cursor-pointer"
            >
              <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
              <span
                className={cn("mt-1 h-2 w-2 shrink-0 rounded-full", STATUS_DOT[id])}
                aria-hidden="true"
              />
              <span className="text-xs font-semibold tracking-wide text-foreground [writing-mode:vertical-rl] rotate-180">
                {displayTitle}
              </span>
              <span className="mt-1 rounded-full bg-background px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground border border-border tabular-nums">
                {totalCount}
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t("column.expand", { title: displayTitle })}</TooltipContent>
        </Tooltip>
      </motion.div>
    );
  }

  return (
    <motion.section
      ref={setSortableNodeRef}
      style={style}
      aria-label={`${displayTitle} column`}
      data-column-id={id}
      className={cn(
        "group/section relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md border bg-column transition-colors duration-150",
        isColumnDragging && "opacity-35",
        highlighted
          ? "border-[#0033cc]/60 bg-column-drop ring-1 ring-[#0033cc]/25"
          : isBeingDragged
            ? "border-border"
            : "border-border hover:border-zinc-300 dark:hover:border-zinc-600",
      )}
    >
      {/* BMKG logo accent: blue + green horizontal lists */}
      <div className="flex h-1 w-full shrink-0" aria-hidden="true">
        <div className="h-full w-2/3 bg-[#0033cc] dark:bg-[#3b6cff]" />
        <div className="h-full w-1/3 bg-[#009900] dark:bg-[#22c55e]" />
      </div>

      {/* Column header */}
      <div
        className={cn(
          "flex items-center gap-1 shrink-0",
          dense ? "px-2 py-1" : compact ? "px-2.5 pt-2.5 pb-1.5" : "px-3 pt-2.5 pb-2",
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className={cn("h-2 w-2 shrink-0 rounded-full", STATUS_DOT[id])} aria-hidden="true" />

          {editingTitle ? (
            <input
              ref={inputRef}
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitTitle();
                if (e.key === "Escape") {
                  setDraftTitle(displayTitle);
                  setEditingTitle(false);
                }
              }}
              onPointerDown={(e) => e.stopPropagation()}
              maxLength={40}
              aria-label={t("column.columnName")}
              className="w-full min-w-0 rounded-md border border-input bg-background px-1 py-0.5 text-xs font-semibold text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            />
          ) : (
            <div className="flex items-center gap-1.5 min-w-0">
              <h2
                className={cn(
                  "font-semibold tracking-tight text-foreground cursor-pointer",
                  dense ? "text-[11px] leading-[1.15] whitespace-normal break-words" : "text-[13px] truncate",
                )}
                title={canEditColumns ? t("column.renameHint") : undefined}
                onDoubleClick={(e) => {
                  if (!canEditColumns) return;
                  e.stopPropagation();
                  setDraftTitle(displayTitle);
                  setEditingTitle(true);
                }}
              >
                {displayTitle}
              </h2>
              <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-background px-1 text-[10.5px] font-medium text-muted-foreground border border-border tabular-nums shrink-0">
                {totalCount === tasks.length || isFilterActive === false ? totalCount : `${tasks.length}/${totalCount}`}
              </span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-0 shrink-0">
          {!editingTitle && !dense && canEditColumns && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => {
                    setDraftTitle(displayTitle);
                    setEditingTitle(true);
                  }}
                  aria-label={t("column.renameLabel", { title: displayTitle })}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground/70 opacity-0 group-hover/section:opacity-100 focus:opacity-100 hover:bg-accent hover:text-foreground transition-all cursor-pointer"
                >
                  <Pencil className="h-3 w-3" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{t("column.renameColumn")}</TooltipContent>
            </Tooltip>
          )}

          {canAddTask && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => onAddTask(id)}
                aria-label={t("column.addTaskTo", { title: displayTitle })}
                className={cn(
                  "flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer",
                  dense ? "h-5 w-5" : "h-7 w-7",
                )}
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent>{t("column.addTo", { title: displayTitle })}</TooltipContent>
          </Tooltip>
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => onToggleCollapsed(id)}
                aria-label={t("column.collapseLabel", { title: displayTitle })}
                className={cn(
                  "flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer",
                  dense ? "h-5 w-5" : "h-7 w-7",
                )}
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent>{t("column.collapse")}</TooltipContent>
          </Tooltip>

          {!dense && canEditColumns && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={t("column.dragReorder", { title: displayTitle })}
                  className="flex h-7 w-5 items-center justify-center rounded-md text-muted-foreground/50 hover:text-muted-foreground hover:bg-accent transition-colors cursor-grab active:cursor-grabbing touch-none"
                  {...attributes}
                  {...listeners}
                >
                  <GripVertical className="h-3.5 w-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{t("column.dragReorderTip")}</TooltipContent>
            </Tooltip>
          )}
          {dense && canEditColumns && (
            <span
              className="flex h-6 w-4 items-center justify-center text-muted-foreground/50 cursor-grab touch-none"
              {...attributes}
              {...listeners}
              aria-hidden="true"
            >
              <GripVertical className="h-3 w-3" />
            </span>
          )}
        </div>
      </div>

      {/* Drop zone / scrollable card list */}
      <div
        ref={setDropRef}
        className={cn(
          "kanban-scroll flex-1 overflow-y-auto rounded-b-md transition-colors duration-150 min-h-0",
          dense ? "px-1.5 pb-1 pt-0.5" : "px-2.5 pb-2.5 pt-1",
          highlighted && "bg-ring/5",
        )}
      >
        <SortableContext items={tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
          <div className={cn("flex flex-col", dense ? "gap-1" : compact ? "gap-1.5" : "gap-2")}>
            {tasks.map((task) => (
              <SortableTaskCard
                key={task.id}
                task={task}
                compact={compact}
                dense={dense}
                activeTaskId={activeTaskId}
                now={now}
                onToggleDone={onToggleTaskDone}
                onOpenDetails={onOpenTask}
                onDuplicate={onDuplicateTask}
                onDelete={onDeleteTask}
                onMoveTo={onMoveTaskTo}
              />
            ))}
          </div>
        </SortableContext>

        <AnimatePresence mode="wait">
          {tasks.length === 0 && (
            <motion.button
              key={highlighted ? "drop-active" : "empty"}
              type="button"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.12 }}
              onClick={() => !highlighted && canAddTask && onAddTask(id)}
              disabled={highlighted || !canAddTask}
              className={cn(
                "mt-1 flex w-full flex-col items-center justify-center rounded-lg border border-dashed px-2 text-center transition-colors",
                dense ? "py-4" : "py-7",
                highlighted
                  ? "border-ring bg-accent/60 text-foreground"
                  : "border-border text-muted-foreground hover:border-zinc-300 hover:bg-accent/40 hover:text-foreground cursor-pointer",
              )}
            >
              <span className="text-xs font-medium">
                {highlighted
                  ? t("column.dropInto", { title: displayTitle })
                  : isFilterActive
                    ? t("column.noMatching")
                    : t("column.noTasks")}
              </span>
              <span className="mt-1 text-[11px] text-muted-foreground/80">
                {highlighted
                  ? t("column.releaseToMove")
                  : isFilterActive
                    ? t("column.tryClearFilters")
                    : canAddTask
                      ? t("column.clickToAdd")
                      : ""}
              </span>
              {isFilterActive && !highlighted && onClearFilterHint && (
                <span
                  role="button"
                  tabIndex={0}
                  onClick={(e) => {
                    e.stopPropagation();
                    onClearFilterHint();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.stopPropagation();
                      onClearFilterHint();
                    }
                  }}
                  className="mt-2 text-[11px] font-medium text-foreground underline underline-offset-2"
                >
                  {t("column.clearFilters")}
                </span>
              )}
            </motion.button>
          )}
        </AnimatePresence>

        {highlighted && tasks.length > 0 && (
          <motion.div
            initial={{ opacity: 0, scaleX: 0.95 }}
            animate={{ opacity: 1, scaleX: 1 }}
            className="mt-1.5 flex h-7 items-center justify-center rounded-lg border border-dashed border-ring/50 bg-accent/40 text-[11px] font-medium text-muted-foreground"
          >
            {t("column.dropToPlace", { title: displayTitle })}
          </motion.div>
        )}
      </div>
    </motion.section>
  );
});
