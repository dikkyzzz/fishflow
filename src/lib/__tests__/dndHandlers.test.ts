import { describe, expect, it, vi } from "vitest";
import type { DragEndEvent, DragStartEvent } from "@dnd-kit/core";
import { generateNKeysBetween } from "fractional-indexing";
import { createBoardDragHandlers } from "../../dnd/boardDnd";
import { computeInsertionPosition } from "../../lib/ordering";
import type { ColumnId, Task } from "@/types";

function makeTask(id: string, status: ColumnId, position: string): Task {
  return {
    id,
    title: id,
    description: "",
    status,
    priority: "medium",
    deadline: null,
    position,
    createdAt: "2026-01-01T10:00:00Z",
    updatedAt: "2026-01-01T10:00:00Z",
    completedAt: null,
  };
}

function createHarness(initialTasks: Task[]) {
  let tasks = [...initialTasks];
  const persistTaskChanges = vi.fn().mockResolvedValue(true);
  const rollbackTasks = vi.fn((snap: Task[]) => {
    tasks = [...snap];
  });
  const onTaskMovedFeedback = vi.fn();
  const moveColumn = vi.fn().mockResolvedValue(undefined);

  const moveTaskOptimistic = (id: string, target: ColumnId, index: number) => {
    const active = tasks.find((t) => t.id === id)!;
    const others = tasks
      .filter((t) => t.status === target && t.id !== id)
      .sort((a, b) => (a.position < b.position ? -1 : 1));
    const pos = computeInsertionPosition(
      new Map(tasks.map((t) => [t.id, t])),
      others.map((t) => t.id),
      index,
    );
    const moved: Task = { ...active, status: target, position: pos };
    tasks = [...tasks.filter((t) => t.id !== id), moved];
    return tasks;
  };

  const handlers = createBoardDragHandlers({
    getTasks: () => tasks,
    getSortMode: () => "manual",
    setManualSortMode: vi.fn(),
    moveTaskOptimistic,
    persistTaskChanges,
    rollbackTasks,
    moveColumn,
    onTaskMovedFeedback,
  });

  return {
    getTasks: () => tasks,
    persistTaskChanges,
    rollbackTasks,
    onTaskMovedFeedback,
    moveColumn,
    handlers,
  };
}

const keys = generateNKeysBetween(null, null, 5);

function overEvent(activeId: string, overId: string, activeTop: number, overTop: number) {
  const overIsColDrop = overId.startsWith("col-drop:");
  return {
    active: {
      id: activeId,
      rect: { current: { translated: { top: activeTop, bottom: activeTop + 60, height: 60 } } },
    },
    over: {
      id: overId,
      rect: { top: overTop, bottom: overTop + 60, height: 60 },
      data: {
        current: overIsColDrop
          ? { type: "column-drop", columnId: overId.replace("col-drop:", "") }
          : { type: "task" },
      },
    },
  };
}

describe("drag lifecycle handlers", () => {
  it("moves across columns via onDragOver and persists on drop with feedback", async () => {
    const h = createHarness([
      makeTask("t1", "todo", keys[0]),
      makeTask("t2", "todo", keys[1]),
      makeTask("p1", "in_progress", keys[2]),
    ]);

    h.handlers.onDragStart({
      active: { id: "t1", data: { current: { type: "task" } } },
    } as unknown as DragStartEvent);

    h.handlers.onDragOver(overEvent("t1", "p1", 10, 200) as never);
    expect(h.getTasks().find((t) => t.id === "t1")?.status).toBe("in_progress");

    await h.handlers.onDragEnd(overEvent("t1", "p1", 10, 200) as unknown as DragEndEvent);

    expect(h.persistTaskChanges).toHaveBeenCalledTimes(1);
    expect(h.onTaskMovedFeedback).toHaveBeenCalledTimes(1);
    expect(h.onTaskMovedFeedback.mock.calls[0][0].status).toBe("in_progress");
    expect(h.onTaskMovedFeedback.mock.calls[0][1]).toBe("todo");
  });

  it("moves to an empty column via its column-drop zone", async () => {
    const h = createHarness([
      makeTask("t1", "todo", keys[0]),
      makeTask("d1", "done", keys[3]),
    ]);

    h.handlers.onDragStart({
      active: { id: "t1", data: { current: { type: "task" } } },
    } as unknown as DragStartEvent);

    h.handlers.onDragOver(overEvent("t1", "col-drop:in_progress", 10, 300) as never);
    expect(h.getTasks().find((t) => t.id === "t1")?.status).toBe("in_progress");

    await h.handlers.onDragEnd(
      overEvent("t1", "col-drop:in_progress", 10, 300) as unknown as DragEndEvent,
    );

    expect(h.persistTaskChanges).toHaveBeenCalledTimes(1);
  });

  it("reorders within the same column on drop without touching other columns", async () => {
    const h = createHarness([
      makeTask("a", "todo", keys[0]),
      makeTask("b", "todo", keys[1]),
      makeTask("c", "todo", keys[2]),
      makeTask("d", "in_progress", keys[3]),
    ]);

    h.handlers.onDragStart({
      active: { id: "a", data: { current: { type: "task" } } },
    } as unknown as DragStartEvent);

    // Drop "a" onto "c" (index 2)
    await h.handlers.onDragEnd(overEvent("a", "c", 0, 120) as unknown as DragEndEvent);

    const sortedTodo = h
      .getTasks()
      .filter((t) => t.status === "todo")
      .sort((x, y) => (x.position < y.position ? -1 : 1))
      .map((t) => t.id);
    expect(sortedTodo).toEqual(["b", "c", "a"]);
    expect(h.getTasks().find((t) => t.id === "d")?.status).toBe("in_progress");
    expect(h.persistTaskChanges).toHaveBeenCalledTimes(1);
  });

  it("rolls back to snapshot on drag cancel (Escape)", () => {
    const h = createHarness([
      makeTask("a", "todo", keys[0]),
      makeTask("b", "in_progress", keys[1]),
    ]);

    h.handlers.onDragStart({
      active: { id: "a", data: { current: { type: "task" } } },
    } as unknown as DragStartEvent);
    h.handlers.onDragOver(overEvent("a", "b", 0, 100) as never);
    expect(h.getTasks().find((t) => t.id === "a")?.status).toBe("in_progress");

    h.handlers.onDragCancel();
    expect(h.getTasks().find((t) => t.id === "a")?.status).toBe("todo");
  });

  it("persists column order changes on column drag", async () => {
    const h = createHarness([makeTask("a", "todo", keys[0])]);
    h.handlers.onDragStart({
      active: { id: "col:todo", data: { current: { type: "column", columnId: "todo" } } },
    } as unknown as DragStartEvent);
    await h.handlers.onDragEnd({
      active: { id: "col:todo", data: { current: { type: "column", columnId: "todo" } } },
      over: { id: "col:done", data: { current: { type: "column", columnId: "done" } } },
    } as unknown as DragEndEvent);

    expect(h.moveColumn).toHaveBeenCalledWith("todo", "done");
  });

  it("intercepts drop into Done: rolls back optimistic move, opens proof dialog, never persists done directly", async () => {
    let tasks = [makeTask("t1", "todo", keys[0]), makeTask("d1", "done", keys[3])];
    const persistTaskChanges = vi.fn().mockResolvedValue(true);
    const onCompleteTaskRequested = vi.fn();
    const handlers = createBoardDragHandlers({
      getTasks: () => tasks,
      getSortMode: () => "manual",
      setManualSortMode: vi.fn(),
      moveTaskOptimistic: (id, target, index) => {
        const active = tasks.find((t) => t.id === id)!;
        const others = tasks.filter((t) => t.status === target && t.id !== id);
        const pos = computeInsertionPosition(new Map(tasks.map((t) => [t.id, t])), others.map((t) => t.id), index);
        tasks = [...tasks.filter((t) => t.id !== id), { ...active, status: target, position: pos }];
        return tasks;
      },
      persistTaskChanges,
      rollbackTasks: (snap) => {
        tasks = [...snap];
      },
      moveColumn: vi.fn(),
      onTaskMovedFeedback: vi.fn(),
      onCompleteTaskRequested,
    });

    handlers.onDragStart({
      active: { id: "t1", data: { current: { type: "task" } } },
    } as unknown as DragStartEvent);

    // Optimistic cross-column preview moves into done during dragOver
    handlers.onDragOver(overEvent("t1", "d1", 10, 200) as never);
    expect(tasks.find((t) => t.id === "t1")?.status).toBe("done");

    // Drop on column drop zone (empty area) in Done
    await handlers.onDragEnd(overEvent("t1", "col-drop:done", 10, 200) as unknown as DragEndEvent);
    expect(tasks.find((t) => t.id === "t1")?.status).toBe("todo");
    expect(persistTaskChanges).not.toHaveBeenCalled();
    expect(onCompleteTaskRequested).toHaveBeenCalledWith("t1", 1);

    // Drop directly over an existing done card
    handlers.onDragStart({
      active: { id: "t1", data: { current: { type: "task" } } },
    } as unknown as DragStartEvent);
    await handlers.onDragEnd(overEvent("t1", "d1", 10, 200) as unknown as DragEndEvent);
    expect(tasks.find((t) => t.id === "t1")?.status).toBe("todo");
    expect(persistTaskChanges).not.toHaveBeenCalled();
    expect(onCompleteTaskRequested).toHaveBeenLastCalledWith("t1", 0);
  });
});
