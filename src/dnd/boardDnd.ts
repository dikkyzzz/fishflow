import type { DragEndEvent, DragOverEvent, DragStartEvent } from "@dnd-kit/core";
import { isColumnId } from "@/types";
import type { ColumnId, Task } from "@/types";

export interface DndCallbacksContext {
  getTasks: () => Task[];
  getSortMode: () => string;
  setManualSortMode: () => void;
  moveTaskOptimistic: (taskId: string, targetStatus: ColumnId, targetIndexInOthers: number) => Task[];
  persistTaskChanges: (previousTasks: readonly Task[], mainTaskId?: string) => Promise<boolean>;
  rollbackTasks: (snapshot: Task[]) => void;
  moveColumn: (activeId: ColumnId, overId: ColumnId) => Promise<void>;
  onTaskMovedFeedback: (task: Task, previousStatus: ColumnId) => void;
  /** Optional permission gate before previewing/persisting cross-column moves */
  authorizeTaskMove?: (task: Task, targetStatus: ColumnId) => { ok: boolean; message?: string };
  /** Optional permission gate for moving/reordering cards at all */
  authorizeDragStart?: (kind: "task" | "column", task?: Task) => { ok: boolean; message?: string };
  onPermissionDenied?: (message?: string) => void;
  /**
   * When a task is dropped into Done from another column, rollback optimistic move and ask for
   * mandatory completion proof instead of persisting `status: "done"` directly.
   */
  onCompleteTaskRequested?: (taskId: string, indexInDoneOthers: number) => void;
}

/** Resolve which column an `over` droppable belongs to (live task state preferred). */
export function getColumnIdFromDroppable(
  overId: string,
  tasks: readonly Task[],
  overDataType?: string,
  overColumnId?: ColumnId,
): ColumnId | null {
  const found = tasks.find((t) => t.id === overId);
  if (found) return found.status;

  if (overDataType === "column" || overDataType === "column-drop") {
    if (overColumnId) return overColumnId;
    const cleaned = overId.replace("col-drop:", "").replace("col:", "");
    return isColumnId(cleaned) ? cleaned : null;
  }
  if (overId.startsWith("col-drop:")) {
    const id = overId.slice("col-drop:".length);
    return isColumnId(id) ? id : null;
  }
  return null;
}

function sortByPos(list: readonly Task[]): Task[] {
  return [...list].sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0));
}

/** Compute insertion index among siblings EXCLUDING active task. */
export function resolveDropIndexInOthers(
  tasks: readonly Task[],
  activeId: string,
  targetColumn: ColumnId,
  overId: string,
  overType: string | undefined,
  translatedRect: { top: number; bottom: number; height: number } | null,
  overRect: { top: number; bottom: number; height: number } | null,
): number {
  const siblings = sortByPos(tasks.filter((t) => t.status === targetColumn && t.id !== activeId));

  if (
    overType === "column" ||
    overType === "column-drop" ||
    overId.startsWith("col-drop:") ||
    overId.startsWith("col:")
  ) {
    return siblings.length;
  }

  const overIndex = siblings.findIndex((t) => t.id === overId);
  if (overIndex === -1) return siblings.length;

  if (translatedRect && overRect && overRect.height > 0) {
    const activeCenter = (translatedRect.top + translatedRect.bottom) / 2;
    const overCenter = (overRect.top + overRect.bottom) / 2;
    return activeCenter <= overCenter ? overIndex : overIndex + 1;
  }

  return overIndex;
}

/** Pure helper for tests: ordered IDs after cross-column insertion. */
export function computeCrossColumnOrder(
  tasks: readonly Task[],
  activeId: string,
  targetColumn: ColumnId,
  insertIndexInOthers: number,
): string[] {
  const others = sortByPos(tasks.filter((t) => t.status === targetColumn && t.id !== activeId)).map(
    (t) => t.id,
  );
  const clamped = Math.max(0, Math.min(others.length, insertIndexInOthers));
  others.splice(clamped, 0, activeId);
  return others;
}

export function createBoardDragHandlers(ctx: DndCallbacksContext) {
  let snapshotBeforeDrag: Task[] | null = null;
  let activeKind: "task" | "column" | null = null;
  let activeTaskId: string | null = null;

  const onDragStart = (event: DragStartEvent) => {
    const { active } = event;
    const type = active.data.current?.type as string | undefined;
    snapshotBeforeDrag = [...ctx.getTasks()];

    if (ctx.authorizeDragStart) {
      const task =
        type === "column"
          ? undefined
          : ctx.getTasks().find((t) => t.id === String(active.id));
      const verdict = ctx.authorizeDragStart(type === "column" ? "column" : "task", task);
      if (!verdict.ok) {
        ctx.onPermissionDenied?.(verdict.message);
        onDragCancel();
        return;
      }
    }

    if (type === "column") {
      activeKind = "column";
      activeTaskId = null;
      return;
    }

    activeKind = "task";
    activeTaskId = String(active.id);
    if (ctx.getSortMode() !== "manual") {
      ctx.setManualSortMode();
    }
  };

  /**
   * Cross-column preview: immediately move active task into hovered column so the
   * user sees a live placeholder slot. Within-column reordering is left to
   * dnd-kit SortableContext transforms until drop for maximum smoothness.
   */
  const onDragOver = (event: DragOverEvent) => {
    if (activeKind !== "task" || !activeTaskId || !event.over) return;

    const tasks = ctx.getTasks();
    const active = tasks.find((t) => t.id === activeTaskId);
    if (!active) return;

    const over = event.over;
    const overType = over.data.current?.type as string | undefined;
    const overColumnRaw = over.data.current?.columnId as ColumnId | undefined;
    const targetColumn = getColumnIdFromDroppable(String(over.id), tasks, overType, overColumnRaw);
    if (!targetColumn || targetColumn === active.status) return;

    if (ctx.authorizeTaskMove) {
      const verdict = ctx.authorizeTaskMove(active, targetColumn);
      if (!verdict.ok) {
        ctx.onPermissionDenied?.(verdict.message);
        return;
      }
    }

    const indexInOthers = resolveDropIndexInOthers(
      tasks,
      activeTaskId,
      targetColumn,
      String(over.id),
      overType,
      event.active.rect.current.translated,
      over.rect,
    );

    ctx.moveTaskOptimistic(activeTaskId, targetColumn, indexInOthers);
  };

  const onDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    const snapshot = snapshotBeforeDrag;
    const kind = activeKind;

    snapshotBeforeDrag = null;
    activeKind = null;
    activeTaskId = null;

    if (kind === "column") {
      if (over && active.id !== over.id) {
        const activeColId = active.data.current?.columnId as ColumnId | undefined;
        const overColId =
          (over.data.current?.columnId as ColumnId | undefined) ??
          (isColumnId(String(over.id).replace("col:", ""))
            ? (String(over.id).replace("col:", "") as ColumnId)
            : undefined);
        if (activeColId && overColId && isColumnId(activeColId) && isColumnId(overColId)) {
          await ctx.moveColumn(activeColId, overColId);
        }
      }
      return;
    }

    const taskId = String(active.id);
    const currentTasks = ctx.getTasks();
    const taskNow = currentTasks.find((t) => t.id === taskId);

    if (!taskNow) {
      if (snapshot) ctx.rollbackTasks(snapshot);
      return;
    }

    if (over) {
      const overId = String(over.id);
      const overType = over.data.current?.type as string | undefined;
      const overColumnRaw = over.data.current?.columnId as ColumnId | undefined;
      const targetColumn =
        getColumnIdFromDroppable(overId, currentTasks, overType, overColumnRaw) ?? taskNow.status;

      // Compute siblings (including active) exactly as SortableContext renders them
      const siblings = sortByPos(currentTasks.filter((t) => t.status === targetColumn));
      const oldIndex = siblings.findIndex((t) => t.id === taskId);
      let newIndex = -1;

      if (overType === "task" || currentTasks.some((t) => t.id === overId)) {
        newIndex = siblings.findIndex((t) => t.id === overId);
      } else {
        // Dropped on empty column space / drop zone -> place at bottom of target column
        newIndex = siblings.length - 1;
      }

      // Enforce final authorization against the original snapshot before persisting
      if (ctx.authorizeTaskMove && snapshot) {
        const prevMain = snapshot.find((t) => t.id === taskId);
        if (prevMain && targetColumn !== prevMain.status) {
          const verdict = ctx.authorizeTaskMove(prevMain, targetColumn);
          if (!verdict.ok) {
            ctx.rollbackTasks(snapshot);
            ctx.onPermissionDenied?.(verdict.message);
            return;
          }
        }
        for (const cur of ctx.getTasks()) {
          const prev = snapshot.find((t) => t.id === cur.id);
          if (prev && prev.status !== cur.status) {
            const verdict = ctx.authorizeTaskMove(prev, cur.status);
            if (!verdict.ok) {
              ctx.rollbackTasks(snapshot);
              ctx.onPermissionDenied?.(verdict.message);
              return;
            }
          }
        }
      }

      // Completion gate: dropping a non-done task into Done opens the proof dialog instead of moving directly.
      const prevMainForDone = snapshot ? snapshot.find((t) => t.id === taskId) : undefined;
      const effectiveTarget = targetColumn ?? taskNow.status;
      if (snapshot && prevMainForDone && prevMainForDone.status !== "done" && (effectiveTarget === "done" || taskNow.status === "done")) {
        ctx.rollbackTasks(snapshot);
        if (ctx.onCompleteTaskRequested) {
          const doneSiblings = sortByPos(snapshot.filter((t) => t.status === "done" && t.id !== taskId));
          let idxInDone = doneSiblings.length;
          if (overType === "task" || snapshot.some((t) => t.id === overId)) {
            const oi = doneSiblings.findIndex((t) => t.id === overId);
            if (oi !== -1) idxInDone = oi;
          }
          ctx.onCompleteTaskRequested(taskId, idxInDone);
        }
        return;
      }

      if (oldIndex !== -1 && newIndex !== -1 && oldIndex !== newIndex) {
        const reordered = arrayMoveIds(
          siblings.map((t) => t.id),
          oldIndex,
          newIndex,
        );
        const targetIdxInOthers = reordered.indexOf(taskId);
        ctx.moveTaskOptimistic(taskId, targetColumn, targetIdxInOthers);
      }
    }

    const updatedTask = ctx.getTasks().find((t) => t.id === taskId);
    const persisted = snapshot ? await ctx.persistTaskChanges(snapshot, taskId) : true;

    if (persisted && updatedTask && snapshot) {
      const prev = snapshot.find((t) => t.id === taskId);
      if (prev && prev.status !== updatedTask.status) {
        ctx.onTaskMovedFeedback(updatedTask, prev.status);
      }
    }
  };

  const onDragCancel = () => {
    const snapshot = snapshotBeforeDrag;
    snapshotBeforeDrag = null;
    activeKind = null;
    activeTaskId = null;
    if (snapshot) {
      ctx.rollbackTasks(snapshot);
    }
  };

  return { onDragStart, onDragOver, onDragEnd, onDragCancel };
}

function arrayMoveIds(ids: readonly string[], from: number, to: number): string[] {
  const copy = [...ids];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item);
  return copy;
}
