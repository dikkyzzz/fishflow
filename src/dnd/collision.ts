import type { CollisionDetection, UniqueIdentifier } from "@dnd-kit/core";
import { closestCenter, pointerWithin, rectIntersection } from "@dnd-kit/core";

/**
 * Collision detection tuned for a Kanban board:
 * - When dragging a task, prioritize task cards under pointer, then column drop zones.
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

  // Task dragging: ignore column header drag handles, only collide with tasks and column drop zones
  const taskAndColumnContainers = args.droppableContainers.filter((container) => {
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

  // Fallback for fast flick movements when pointer is slightly outside card bounds
  const intersections = rectIntersection(filtered);
  if (intersections.length > 0) return intersections;

  return closestCenter(filtered);
};

export function findTaskIdFromOver(overId: UniqueIdentifier | null | undefined): string | null {
  if (typeof overId !== "string") return null;
  if (overId.startsWith("col-drop:")) return null;
  if (overId.startsWith("col:")) return null;
  return overId;
}
