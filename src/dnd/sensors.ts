import { KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors } from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";

/**
 * MouseSensor uses a small movement threshold so clicking a card opens details cleanly
 * without accidentally initiating a drag.
 * TouchSensor uses a short long-press delay with tolerance so touchscreens can still
 * scroll columns vertically while long-pressing a card to drag it.
 * KeyboardSensor enables full keyboard drag-and-drop accessibility (Space to lift/drop).
 */
export function useKanbanSensors() {
  return useSensors(
    useSensor(MouseSensor, {
      activationConstraint: {
        distance: 6,
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 220,
        tolerance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
}
