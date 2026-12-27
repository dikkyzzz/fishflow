import type { Column, Task, TaskAssignee, TaskComment, TaskCompletionProof } from "@/types";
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
      if (!t || !t.id) return state;
      const existing = state.tasks.find((x) => x.id === t.id);
      if (existing) {
        // Converge optimistic local task with server-normalized fields (PIC name, createdBy, etc.)
        const mergedComments = [...(t.comments || []), ...(existing.comments || [])];
        const seen = new Set<string>();
        const comments = mergedComments.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)));
        return {
          ...state,
          tasks: state.tasks.map((x) => (x.id === t.id ? { ...t, comments: comments.length ? comments : x.comments } : x)),
        };
      }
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

    case "task.complete": {
      const id = String(payload.id || "");
      const proof = payload.completionProof as TaskCompletionProof | undefined;
      const comment = payload.comment as TaskComment | undefined;
      return {
        ...state,
        tasks: state.tasks.map((task) => {
          if (task.id !== id) return task;
          const existing = task.comments || [];
          const hasComment = comment ? existing.some((c) => c.id === comment.id) : true;
          const nextComments = comment
            ? hasComment
              ? existing.map((c) => (c.id === comment.id ? comment : c))
              : [...existing, comment]
            : existing;
          return {
            ...task,
            status: "done",
            position: (payload.position as string) ?? task.position,
            completedAt: (payload.completedAt as string | null) ?? nowIso,
            completionProof: proof ?? task.completionProof ?? null,
            comments: nextComments,
            updatedAt: nowIso,
          };
        }),
      };
    }

    case "task.claim": {
      const id = String(payload.id || "");
      return {
        ...state,
        tasks: state.tasks.map((task) =>
          task.id === id
            ? {
                ...task,
                assignees: Array.isArray(payload.assignees)
                  ? (payload.assignees as TaskAssignee[])
                  : task.assignees,
                assigneeIds: Array.isArray(payload.assigneeIds)
                  ? (payload.assigneeIds as string[])
                  : task.assigneeIds,
                assigneeId: (payload.assigneeId as string | null | undefined) ?? task.assigneeId,
                assigneeName: (payload.assigneeName as string | null | undefined) ?? task.assigneeName,
                assigneePicture: (payload.assigneePicture as string | null | undefined) ?? task.assigneePicture,
                claimedById: (payload.claimedById as string | null | undefined) ?? task.claimedById,
                claimedByName: (payload.claimedByName as string | null | undefined) ?? task.claimedByName,
                claimedAt: (payload.claimedAt as string | null | undefined) ?? task.claimedAt,
                updatedAt: nowIso,
              }
            : task,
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
      const incomingCols = Array.isArray(payload.columns) ? (payload.columns as Column[]) : [];
      const columns = incomingCols.length === 3 ? sortByPosition(incomingCols) : state.columns;
      return { ...state, columns, tasks: merged };
    }

    case "board.snapshot": {
      const cols = payload.columns as Column[] | undefined;
      const tasks = payload.tasks as Task[] | undefined;
      if (Array.isArray(tasks)) {
        return {
          columns: Array.isArray(cols) && cols.length === 3 ? sortByPosition(cols) : state.columns,
          tasks: sortByPosition(tasks),
        };
      }
      return state;
    }

    case "comment.add": {
      const taskId = String(payload.taskId || "");
      const comment = payload.comment as TaskComment | undefined;
      if (!taskId || !comment || !comment.id || !comment.text) return state;
      return {
        ...state,
        tasks: state.tasks.map((task) => {
          if (task.id !== taskId) return task;
          const existing = task.comments || [];
          if (existing.some((c) => c.id === comment.id)) {
            // Replace optimistic entry with server-normalized version (convergent, no duplicates)
            return {
              ...task,
              comments: existing.map((c) => (c.id === comment.id ? comment : c)),
              updatedAt: nowIso,
            };
          }
          return { ...task, comments: [...existing, comment], updatedAt: nowIso };
        }),
      };
    }

    case "comment.delete": {
      const taskId = String(payload.taskId || "");
      const commentId = String(payload.commentId || "");
      return {
        ...state,
        tasks: state.tasks.map((task) =>
          task.id === taskId
            ? {
                ...task,
                comments: (task.comments || []).filter((c) => c.id !== commentId),
                updatedAt: nowIso,
              }
            : task,
        ),
      };
    }

    default:
      return state;
  }
}
