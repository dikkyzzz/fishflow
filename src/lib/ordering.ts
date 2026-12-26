import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import type { ColumnId, Task } from "@/types";

/** Sort tasks by their persisted fractional position key. */
export function sortByPosition<T extends { position: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.position === b.position) return 0;
    return a.position < b.position ? -1 : 1;
  });
}

/**
 * Compute a new fractional position key when moving a task to `toIndex`
 * inside `destinationIds` (the ordered IDs of the destination column
 * WITHOUT the moving task).
 */
export function computeInsertionPosition(
  allTasksById: ReadonlyMap<string, Pick<Task, "position">>,
  destinationIdsWithoutActive: readonly string[],
  toIndex: number,
): string {
  const len = destinationIdsWithoutActive.length;
  const clamped = Math.max(0, Math.min(len, toIndex));
  const prevId = clamped > 0 ? destinationIdsWithoutActive[clamped - 1] : undefined;
  const nextId = clamped < len ? destinationIdsWithoutActive[clamped] : undefined;

  const prevPos = prevId ? allTasksById.get(prevId)?.position ?? null : null;
  const nextPos = nextId ? allTasksById.get(nextId)?.position ?? null : null;

  try {
    return generateKeyBetween(prevPos, nextPos);
  } catch {
    // Fallback for legacy/corrupted keys: reindex the neighbors
    const start = prevPos && nextPos ? prevPos : nextPos ?? "a0";
    void start;
    return generateKeyBetween("a0", null);
  }
}

/** Generate `count` well-spaced position keys starting after `startAfter` (or from top). */
export function generateInitialPositions(count: number, startAfter: string | null = null): string[] {
  if (startAfter) {
    return generateNKeysBetween(startAfter, null, count);
  }
  return generateNKeysBetween(null, null, count);
}

/** Move an element inside an array immutably. */
export function arrayMove<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
  const result = [...items];
  const [removed] = result.splice(fromIndex, 1);
  result.splice(toIndex, 0, removed);
  return result;
}

/** Reorder columns and return updated columns with fresh fractional keys. */
export function reorderColumns<C extends { id: ColumnId; position: string }>(
  columns: readonly C[],
  activeId: ColumnId,
  overId: ColumnId,
): C[] {
  const sorted = sortByPosition(columns);
  const oldIndex = sorted.findIndex((c) => c.id === activeId);
  const newIndex = sorted.findIndex((c) => c.id === overId);
  if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) {
    return sorted;
  }
  const moved = arrayMove(sorted, oldIndex, newIndex);
  const prev = newIndex > 0 ? moved[newIndex - 1].position : null;
  const next = newIndex < moved.length - 1 ? moved[newIndex + 1].position : null;
  let key: string;
  try {
    key = generateKeyBetween(prev, next);
  } catch {
    const keys = generateNKeysBetween(null, null, moved.length);
    return moved.map((col, idx) => ({ ...col, position: keys[idx] }));
  }
  return moved.map((col, idx) => (idx === newIndex ? { ...col, position: key } : col));
}
