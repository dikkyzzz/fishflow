import type { Column, Task } from "@/types";
import type { BoardOpName } from "@/cloud/syncBridge";
import { sortByPosition } from "@/lib/ordering";

export interface BoardSnapshotState {
  columns: Column[];
  tasks: Task[];
}

/**
 * Pure reducer applying a remote `board-op` payload to the current board snapshot.
 * Kept free of React, stores, WebSocket, and DOM globals so it can be unit tested in Node.
 */
export function applyBoardOpToState(
  state: BoardSnapshotState,
  op: BoardOpName,
  payload: Record<string, unknown>,
  nowIso: string = new Date().toISOString(),
): BoardSnapshotState {
  switch (op) {
    case "task.create": {
      const t = payload.task as Task | undefined;
      if (!t || !t.id || state.tasks.some((x) => x.id === t.id)) return state;
      return { ...state, tasks: [...state.tasks, t] };
    }

    case "task.update": {
      const id = String(payload.id || "");
      const patch = (payload.patch || {}) as Partial<Task>;
      return {
        ...state,
        tasks: state.tasks.map((task) =>
          task.id === id ? { ...task, ...patch, id: task.id, updatedAt: nowIso } : task,
        ),
      };
    }

    case "task.delete": {
      const id = String(payload.id || "");
      return { ...state, tasks: state.tasks.filter((task) => task.id !== id) };
    }

    case "task.move": {
      const id = String(payload.id || "");
      return {
        ...state,
        tasks: state.tasks.map((task) =>
          task.id === id
            ? {
                ...task,
                status: (payload.status as Task["status"]) ?? task.status,
                position: (payload.position as string) ?? task.position,
                completedAt:
                  payload.completedAt !== undefined
                    ? (payload.completedAt as string | null)
                    : task.completedAt,
                updatedAt: nowIso,
              }
            : task,
        ),
      };
    }

    case "tasks.batchMove": {
      const updates = Array.isArray(payload.updates)
        ? (payload.updates as Array<{
            id: string;
            status: Task["status"];
            position: string;
            completedAt?: string | null;
          }>)
        : [];
      const map = new Map(updates.map((u) => [u.id, u]));
      return {
        ...state,
        tasks: state.tasks.map((task) => {
          const u = map.get(task.id);
          if (!u) return task;
          return {
            ...task,
            status: u.status ?? task.status,
            position: u.position ?? task.position,
            completedAt: u.completedAt !== undefined ? u.completedAt : task.completedAt,
            updatedAt: nowIso,
          };
        }),
      };
    }

    case "tasks.rebalance": {
      const updates = Array.isArray(payload.updates)
        ? (payload.updates as Array<{ id: string; position: string }>)
        : [];
      const map = new Map(updates.map((u) => [u.id, u.position]));
      return {
        ...state,
        tasks: state.tasks.map((task) =>
          map.has(task.id) ? { ...task, position: map.get(task.id)!, updatedAt: nowIso } : task,
        ),
      };
    }

    case "columns.update": {
      const cols = payload.columns as Column[] | undefined;
      if (Array.isArray(cols) && cols.length === 3) {
        return { ...state, columns: sortByPosition(cols) };
      }
      return state;
    }

    case "board.merge": {
      const incomingTasks = Array.isArray(payload.tasks) ? (payload.tasks as Task[]) : [];
      const ids = new Set(state.tasks.map((t) => t.id));
      const merged = [...state.tasks, ...incomingTasks.filter((t) => !ids.has(t.id))];
      return { ...state, tasks: merged };
    }

    default:
      return state;
  }
}
