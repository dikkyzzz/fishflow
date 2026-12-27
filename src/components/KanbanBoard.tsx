import { useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  defaultDropAnimationSideEffects,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { SortableContext, horizontalListSortingStrategy } from "@dnd-kit/sortable";
import { useShallow } from "zustand/react/shallow";
import type { ColumnId, GroupRole, Task } from "@/types";
import { COLUMN_IDS, PERSONAL_GROUP_ID } from "@/types";
import { toast } from "sonner";
import { useTaskStore } from "@/stores/taskStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useGroupStore } from "@/stores/groupStore";
import {
  canCreateTask,
  canDeleteTask,
  canDragTask,
  canManageColumns,
  canStaffMoveHere,
} from "@/lib/permissions";
import { createBoardDragHandlers } from "@/dnd/boardDnd";
import { hasTaskAssignee } from "@/lib/assignees";
import { useKanbanSensors } from "@/dnd/sensors";
import { TaskColumn } from "@/components/TaskColumn";
import { TaskCardVisual } from "@/components/TaskCard";
import { sortTasksForView } from "@/lib/filters";
import { kanbanCollisionDetection } from "@/dnd/collision";
import { useViewport } from "@/lib/useViewport";
import { columnLabelById, displayColumnTitle, t as translate, type MessageKey } from "@/i18n";
import { getRuntimeLanguage } from "@/i18n/runtimeLang";

export interface KanbanBoardProps {
  filteredTasks: Task[];
  isFilterActive: boolean;
  onResetFilters: () => void;
  now?: Date;
  onAnnounceMove?: (message: string) => void;
}

export function KanbanBoard({
  filteredTasks,
  isFilterActive,
  onResetFilters,
  now,
  onAnnounceMove,
}: KanbanBoardProps) {
  const { columns, tasks } = useTaskStore(
    useShallow((s) => ({
      columns: s.columns,
      tasks: s.tasks,
    })),
  );
  const {
    compactMode,
    sortMode,
    collapsedColumns,
  } = useSettingsStore(
    useShallow((s) => ({
      compactMode: s.settings.compactMode,
      sortMode: s.filter.sortMode,
      collapsedColumns: s.settings.collapsedColumns,
    })),
  );
  const settingsActions = useSettingsStore(
    useShallow((s) => ({
      toggleColumnCollapsed: s.toggleColumnCollapsed,
      openNewTask: s.openNewTask,
      openEditTask: s.openEditTask,
      openDeleteTask: s.openDeleteTask,
      setFilter: s.setFilter,
    })),
  );
  const taskActions = useTaskStore(
    useShallow((s) => ({
      toggleTaskDone: s.toggleTaskDone,
      updateTask: s.updateTask,
      moveColumn: s.moveColumn,
      renameColumn: s.renameColumn,
    })),
  );

  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const groups = useGroupStore((s) => s.groups);
  const user = useGroupStore((s) => s.user);
  const isCloud = activeGroupId !== PERSONAL_GROUP_ID;
  const activeGroup = isCloud ? groups.find((g) => g.id === activeGroupId) ?? null : null;
  const myRole: GroupRole | null = activeGroup
    ? ((activeGroup.members.find((m) => m.id === user?.id)?.role as GroupRole | undefined) ?? activeGroup.role ?? null)
    : null;
  const requireApproval = Boolean(activeGroup?.requireDoneApproval);
  const canEditColumns = !isCloud || canManageColumns(myRole);
  const canCreate = !isCloud || canCreateTask(myRole);

  const viewport = useViewport();
  const dense = viewport.isVerySmall;
  const effectiveCompact = compactMode || viewport.isSmall;

  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeKind, setActiveKind] = useState<"task" | "column" | null>(null);
  const [activeColumnId, setActiveColumnId] = useState<ColumnId | null>(null);
  const [activeTask, setActiveTask] = useState<Task | null>(null);

  const sensors = useKanbanSensors();

  const latest = useRef({
    onAnnounceMove,
    setFilter: settingsActions.setFilter,
  });
  latest.current = {
    onAnnounceMove,
    setFilter: settingsActions.setFilter,
  };

  const handlers = useMemo(
    () =>
      createBoardDragHandlers({
        getTasks: () => useTaskStore.getState().tasks,
        getSortMode: () => useSettingsStore.getState().filter.sortMode,
        setManualSortMode: () => {
          latest.current.setFilter({ sortMode: "manual" });
        },
        moveTaskOptimistic: (id, status, index) =>
          useTaskStore.getState().moveTaskOptimistic(id, status, index),
        persistTaskChanges: (prev, mainId) =>
          useTaskStore.getState().persistTaskChanges(prev, mainId),
        rollbackTasks: (snap) => useTaskStore.getState().rollbackTasks(snap),
        moveColumn: (active, over) => useTaskStore.getState().moveColumn(active, over),
        onTaskMovedFeedback: (task, prevStatus) => {
          const colLabel = columnLabelById(task.status);
          latest.current.onAnnounceMove?.(translate("card.movedAnnounce", { title: task.title, column: colLabel }));
          window.dispatchEvent(
            new CustomEvent("taskflow:task-moved", {
              detail: { task, from: prevStatus },
            }),
          );
        },
        authorizeDragStart: (kind, task) => {
          const s = useGroupStore.getState();
          const cloud = s.activeGroupId !== PERSONAL_GROUP_ID;
          if (!cloud) return { ok: true };
          const g = s.groups.find((gr) => gr.id === s.activeGroupId);
          const role = g?.role ?? null;
          if (kind === "column") {
            return canManageColumns(role)
              ? { ok: true }
              : { ok: false, message: translate("perm.noColumnEdit") };
          }
          if (!task) return { ok: true };
          if (canDragTask(role, s.user?.id, task)) return { ok: true };
          if (role === "viewer") return { ok: false, message: translate("perm.noCreate") };
          return {
            ok: false,
            message: hasTaskAssignee(task) ? translate("perm.permStaffCommentOnly") : translate("perm.permStaffPicOnly"),
          };
        },
        authorizeTaskMove: (task, targetStatus) => {
          const s = useGroupStore.getState();
          const cloud = s.activeGroupId !== PERSONAL_GROUP_ID;
          if (!cloud) return { ok: true };
          const g = s.groups.find((gr) => gr.id === s.activeGroupId);
          const role = g?.role ?? null;
          const res = canStaffMoveHere(role, s.user?.id, task, targetStatus, Boolean(g?.requireDoneApproval));
          if (res.ok) return { ok: true };
          return {
            ok: false,
            message: res.reasonKey ? translate(`perm.${res.reasonKey}` as MessageKey) : translate("perm.permStaffPicOnly"),
          };
        },
        onPermissionDenied: (message) => {
          toast.error(message || translate("perm.permStaffPicOnly"), { id: "board-perm-denied" });
        },
        onCompleteTaskRequested: (taskId, indexInDoneOthers) => {
          useSettingsStore.getState().openCompleteTask(taskId, indexInDoneOthers);
        },
      }),
    [],
  );

  const tasksByColumn = useMemo(() => {
    const map: Record<ColumnId, Task[]> = {
      todo: [],
      in_progress: [],
      done: [],
    };
    for (const col of COLUMN_IDS) {
      map[col] = sortTasksForView(
        filteredTasks.filter((t) => t.status === col),
        sortMode,
      );
    }
    return map;
  }, [filteredTasks, sortMode]);

  const sortedColumns = useMemo(
    () => [...columns].sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0)),
    [columns],
  );
  const columnIds = useMemo(() => sortedColumns.map((c) => `col:${c.id}`), [sortedColumns]);

  useEffect(() => {
    return () => {
      setActiveId(null);
    };
  }, []);

  const handleDragStart = (e: DragStartEvent) => {
    const type = e.active.data.current?.type as string | undefined;
    if (isCloud) {
      if (type === "column" && !canEditColumns) return;
      if (type !== "column") {
        const task = useTaskStore.getState().tasks.find((t) => t.id === String(e.active.id));
        if (task && !canDragTask(myRole, user?.id, task)) return;
      }
    }
    if (type === "column") {
      setActiveKind("column");
      setActiveId(String(e.active.id));
      setActiveColumnId((e.active.data.current?.columnId as ColumnId) ?? null);
      setActiveTask(null);
    } else {
      const id = String(e.active.id);
      const task = useTaskStore.getState().tasks.find((t) => t.id === id) ?? null;
      setActiveKind("task");
      setActiveId(id);
      setActiveTask(task);
      setActiveColumnId(null);
    }
    handlers.onDragStart(e);
  };

  const handleDragOver = (e: DragOverEvent) => {
    handlers.onDragOver(e);
    if (activeKind === "task" && e.over) {
      const overType = e.over.data.current?.type as string | undefined;
      if (overType === "column" || overType === "column-drop") {
        const cid = e.over.data.current?.columnId as ColumnId | undefined;
        setActiveColumnId(cid ?? null);
      } else {
        setActiveColumnId(null);
      }
    }
  };

  const handleDragEnd = (e: DragEndEvent) => {
    handlers.onDragEnd(e);
    setActiveId(null);
    setActiveKind(null);
    setActiveTask(null);
    setActiveColumnId(null);
  };

  const handleDragCancel = () => {
    handlers.onDragCancel();
    setActiveId(null);
    setActiveKind(null);
    setActiveTask(null);
    setActiveColumnId(null);
  };

  const activeColumnObj = activeColumnId
    ? sortedColumns.find((c) => c.id === activeColumnId)
    : null;

  const liveActiveTask = activeTask
    ? tasks.find((t) => t.id === activeTask.id) ?? activeTask
    : null;

  const handleDuplicateTask = async (taskId: string) => {
    const original = useTaskStore.getState().tasks.find((t) => t.id === taskId);
    if (!original) return;
    if (isCloud && (!canCreate || !canStaffMoveHere(myRole, user?.id, original, original.status, requireApproval).ok)) {
      toast.error(
        canCreate
          ? hasTaskAssignee(original)
            ? translate("perm.permStaffCommentOnly")
            : translate("perm.permStaffPicOnly")
          : translate("perm.noCreate"),
      );
      return;
    }
    try {
      await useTaskStore.getState().createTask({
        title: `${original.title} ${translate("card.copySuffix")}`.slice(0, 200),
        description: original.description,
        status: original.status === "done" ? "todo" : original.status,
        priority: original.priority,
        deadline: original.deadline,
      });
    } catch {
      // error toast handled by store
    }
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={kanbanCollisionDetection}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
      autoScroll={{
        enabled: true,
        threshold: { x: 0.12, y: 0.14 },
        acceleration: 10,
      }}
    >
      <div
        data-tour="board"
        className={`flex h-full min-h-0 w-full items-stretch overflow-x-auto kanban-scroll ${
          dense ? "gap-1.5 px-1.5 pb-1.5" : "gap-2.5 px-3 pb-3"
        }`}
      >
        <SortableContext items={columnIds} strategy={horizontalListSortingStrategy}>
          {sortedColumns.map((col) => (
            <TaskColumn
              key={col.id}
              id={col.id}
              title={col.title}
              tasks={tasksByColumn[col.id]}
              totalCount={tasks.filter((t) => t.status === col.id).length}
              collapsed={Boolean(collapsedColumns[col.id])}
              compact={effectiveCompact}
              dense={dense}
              isDropTarget={Boolean(activeId && activeKind === "task" && activeColumnId === col.id)}
              activeTaskId={activeKind === "task" ? activeId : null}
              dragOverlayColumnId={activeKind === "task" ? activeColumnId : null}
              now={now}
              isFilterActive={isFilterActive}
              onToggleCollapsed={(id) => void settingsActions.toggleColumnCollapsed(id)}
              canEditColumns={canEditColumns}
              canAddTask={canCreate}
              onAddTask={(columnId) => {
                if (isCloud && !canCreate) {
                  toast.error(translate("perm.noCreate"));
                  return;
                }
                settingsActions.openNewTask(columnId);
              }}
              onRenameColumn={(id, title) => {
                if (isCloud && !canEditColumns) {
                  toast.error(translate("perm.noColumnEdit"));
                  return;
                }
                void taskActions.renameColumn(id, title);
              }}
              onToggleTaskDone={(taskId) => {
                const task = tasks.find((t) => t.id === taskId);
                if (task && isCloud) {
                  const target = task.status === "done" ? "todo" : "done";
                  const res = canStaffMoveHere(myRole, user?.id, task, target, requireApproval);
                  if (!res.ok) {
                    toast.error(res.reasonKey ? translate(`perm.${res.reasonKey}` as MessageKey) : translate("perm.permStaffPicOnly"));
                    return;
                  }
                }
                void taskActions.toggleTaskDone(taskId);
              }}
              onOpenTask={(taskId) => settingsActions.openEditTask(taskId)}
              onDuplicateTask={(taskId) => void handleDuplicateTask(taskId)}
              onDeleteTask={(taskId) => {
                if (isCloud && !canDeleteTask(myRole)) {
                  toast.error(translate("perm.noDelete"));
                  return;
                }
                settingsActions.openDeleteTask(taskId);
              }}
              onMoveTaskTo={(taskId, status) => {
                const task = tasks.find((t) => t.id === taskId);
                if (task && isCloud) {
                  const res = canStaffMoveHere(myRole, user?.id, task, status, requireApproval);
                  if (!res.ok) {
                    toast.error(res.reasonKey ? translate(`perm.${res.reasonKey}` as MessageKey) : translate("perm.permStaffPicOnly"));
                    return;
                  }
                }
                void taskActions.updateTask(taskId, { status });
                onAnnounceMove?.(translate("dialogs.taskMovedLabel", { column: columnLabelById(status) }));
              }}
              onClearFilterHint={onResetFilters}
            />
          ))}
        </SortableContext>
      </div>

      <DragOverlay
        dropAnimation={{
          duration: 180,
          easing: "cubic-bezier(0.2, 0, 0, 1)",
          sideEffects: defaultDropAnimationSideEffects({
            styles: { active: { opacity: "0.35" } },
          }),
        }}
      >
        {activeKind === "task" && liveActiveTask ? (
          <div className="w-[300px] max-w-[80vw]">
            <TaskCardVisual task={liveActiveTask} compact={effectiveCompact} isOverlay />
          </div>
        ) : activeKind === "column" && activeColumnObj ? (
          <div className="w-64 rounded-xl border border-ring/40 bg-column px-4 py-3 shadow-xl opacity-95">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <span className="h-2.5 w-2.5 rounded-full bg-[#0284c7] dark:bg-[#38bdf8]" />
              {displayColumnTitle(activeColumnObj, getRuntimeLanguage())}
            </div>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
