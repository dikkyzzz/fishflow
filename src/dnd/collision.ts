import type {
  ClientRect,
  CollisionDetection,
  DroppableContainer,
  UniqueIdentifier,
} from "@dnd-kit/core";
import { closestCenter, pointerWithin } from "@dnd-kit/core";

/**
 * Distance from a point to a rectangle (0 when the point is inside it).
 * Used for a layout-independent fallback when the pointer sits in the gap
 * between columns: we resolve the nearest column from the POINTER instead of
 * the dragged card's rect. Using the card's rect (rectIntersection /
 * closestCenter) creates a feedback loop while hovering a gap: moving the card
 * into a column shifts that column's cards, which flips the collision back to
 * the original column, which moves the card back again (infinite re-render).
 */
function distancePointToRect(
  point: { x: number; y: number },
  rect: Pick<ClientRect, "top" | "left" | "bottom" | "right">,
): number {
  const dx =
    point.x < rect.left ? rect.left - point.x : point.x > rect.right ? point.x - rect.right : 0;
  const dy =
    point.y < rect.top ? rect.top - point.y : point.y > rect.bottom ? point.y - rect.bottom : 0;
  return Math.hypot(dx, dy);
}

function nearestByPointer(
  containers: DroppableContainer[],
  droppableRects: Map<UniqueIdentifier, ClientRect>,
  point: { x: number; y: number },
) {
  let best: DroppableContainer | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const container of containers) {
    const rect = droppableRects.get(container.id);
    if (!rect) continue;
    const distance = distancePointToRect(point, rect);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = container;
    }
  }
  if (!best) return [];
  return [{ id: best.id, data: { droppableContainer: best, value: bestDistance } }];
}

/**
 * Collision detection tuned for a Kanban board:
 * - When dragging a task, prioritize task cards under pointer, then column drop zones.
 * - When the pointer is in a gap outside every droppable, target the column closest to the pointer.
 * - When dragging a column, only collide with other column headers/containers.
 */
export const kanbanCollisionDetection: CollisionDetection = (args) => {
  const activeType = args.active.data.current?.type as string | undefined;

  if (activeType === "column") {
    const droppables = args.droppableContainers.filter(
      (container) => container.data.current?.type === "column",
    );
    const filtered = { ...args, droppableContainers: droppables };
    const pointer = pointerWithin(filtered);
    if (pointer.length > 0) return pointer;
    return closestCenter(filtered);
  }

  // Task dragging: ignore column header drag handles and the dragged card itself;
  // only collide with other tasks and column drop zones.
  const taskAndColumnContainers = args.droppableContainers.filter((container) => {
    if (container.id === args.active.id) return false;
    const type = container.data.current?.type;
    return type === "task" || type === "column-drop";
  });

  const filtered = { ...args, droppableContainers: taskAndColumnContainers };

  // Prefer exact pointer-over collisions for predictable placement
  const pointerCollisions = pointerWithin(filtered);
  if (pointerCollisions.length > 0) {
    // Sort so task cards win over broad column-drop containers
    const sorted = [...pointerCollisions].sort((a, b) => {
      const aTask =
        taskAndColumnContainers.find((c) => c.id === a.id)?.data.current?.type === "task";
      const bTask =
        taskAndColumnContainers.find((c) => c.id === b.id)?.data.current?.type === "task";
      if (aTask && !bTask) return -1;
      if (!aTask && bTask) return 1;
      return 0;
    });
    return sorted;
  }

  // Pointer is in a gap between columns (or slightly outside a column): pick the
  // column drop zone nearest to the pointer. This depends only on the pointer and
  // column layout, so it never oscillates when the dragged card changes columns.
  if (args.pointerCoordinates) {
    const columnDrops = taskAndColumnContainers.filter(
      (container) => container.data.current?.type === "column-drop",
    );
    const nearest = nearestByPointer(
      columnDrops.length > 0 ? columnDrops : taskAndColumnContainers,
      args.droppableRects,
      args.pointerCoordinates,
    );
    if (nearest.length > 0) return nearest;
  }

  return [];
};

export function findTaskIdFromOver(overId: UniqueIdentifier | null | undefined): string | null {
  if (typeof overId !== "string") return null;
  if (overId.startsWith("col-drop:")) return null;
  if (overId.startsWith("col:")) return null;
  return overId;
}
