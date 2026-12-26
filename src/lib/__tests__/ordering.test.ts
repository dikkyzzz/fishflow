import { describe, expect, it } from "vitest";
import { generateNKeysBetween } from "fractional-indexing";
import { computeInsertionPosition, reorderColumns, sortByPosition } from "../ordering";
import { computeProgress, hasActiveFilters, matchesFilter, sortTasksForView } from "../filters";
import { DEFAULT_FILTER_STATE, type Task } from "@/types";
import { computeCrossColumnOrder } from "@/dnd/boardDnd";
import { arrayMove } from "@/lib/ordering";

function makeTask(id: string, status: Task["status"], position: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    title: extra.title ?? id,
    description: "",
    status,
    priority: "medium",
    deadline: null,
    position,
    createdAt: "2026-01-01T10:00:00.000Z",
    updatedAt: "2026-01-01T10:00:00.000Z",
    completedAt: null,
    ...extra,
  };
}

describe("fractional ordering", () => {
  it("produces keys that sort back to insertion order", () => {
    const keys = generateNKeysBetween(null, null, 5);
    expect(sortByPosition(keys.map((position, i) => ({ id: String(i), position }))).map((k) => k.id)).toEqual([
      "0",
      "1",
      "2",
      "3",
      "4",
    ]);
  });

  it("computes valid positions when moving to start, middle, and end", () => {
    const keys = generateNKeysBetween(null, null, 3);
    const tasks = ["a", "b", "c"].map((id, i) => makeTask(id, "todo", keys[i]));
    const map = new Map(tasks.map((t) => [t.id, t]));

    // Move c to top -> ["c", "a", "b"]
    const posTop = computeInsertionPosition(map, ["a", "b"], 0);
    const afterTop = tasks.map((t) => (t.id === "c" ? { ...t, position: posTop } : t));
    expect(sortByPosition(afterTop).map((t) => t.id)).toEqual(["c", "a", "b"]);

    // Move b to middle (index 1 among others ["a", "c"]) -> ["a", "b", "c"]? Actually insert b at 1
    const posMid = computeInsertionPosition(map, ["a", "c"], 1);
    const afterMid = tasks.map((t) => (t.id === "b" ? { ...t, position: posMid } : t));
    expect(sortByPosition(afterMid).map((t) => t.id)).toEqual(["a", "b", "c"]);

    // Move a to end (index 2 among others ["b", "c"]) -> ["b", "c", "a"]
    const posEnd = computeInsertionPosition(map, ["b", "c"], 2);
    const afterEnd = tasks.map((t) => (t.id === "a" ? { ...t, position: posEnd } : t));
    expect(sortByPosition(afterEnd).map((t) => t.id)).toEqual(["b", "c", "a"]);
  });

  it("reorders columns and persists via positions", () => {
    const cols = [
      { id: "todo" as const, position: "a0" },
      { id: "in_progress" as const, position: "a1" },
      { id: "done" as const, position: "a2" },
    ];
    const moved = reorderColumns(cols, "done", "todo");
    expect(sortByPosition(moved).map((c) => c.id)).toEqual(["done", "todo", "in_progress"]);
  });
});

describe("board DnD order computations", () => {
  const tasks = [
    makeTask("a", "todo", "a0"),
    makeTask("b", "todo", "a1"),
    makeTask("c", "todo", "a2"),
    makeTask("d", "in_progress", "a0"),
  ];

  it("computes same-column reorder via arrayMove", () => {
    expect(arrayMove(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(arrayMove(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
  });

  it("computes cross-column placement without duplicates or losses", () => {
    const order = computeCrossColumnOrder(tasks, "a", "in_progress", 1);
    expect(order).toEqual(["d", "a"]);
  });
});

describe("filters and progress summary", () => {
  const now = new Date(2026, 0, 10, 12, 0, 0); // Jan 10 2026 noon

  it("matches search case-insensitively on title and description", () => {
    const t = makeTask("1", "todo", "a0", { title: "Deploy API", description: "Production server" });
    expect(matchesFilter(t, { ...DEFAULT_FILTER_STATE, search: "deploy" }, now)).toBe(true);
    expect(matchesFilter(t, { ...DEFAULT_FILTER_STATE, search: "production" }, now)).toBe(true);
    expect(matchesFilter(t, { ...DEFAULT_FILTER_STATE, search: "design" }, now)).toBe(false);
  });

  it("filters by priority and deadline states", () => {
    const overdue = makeTask("1", "todo", "a0", {
      priority: "high",
      deadline: "2026-01-09T09:00",
    });
    const doneOverdue = makeTask("2", "done", "a0", { deadline: "2026-01-09T09:00" });
    const today = makeTask("3", "todo", "a0", { deadline: "2026-01-10T15:00" });

    expect(matchesFilter(overdue, { ...DEFAULT_FILTER_STATE, deadline: "overdue" }, now)).toBe(true);
    expect(matchesFilter(doneOverdue, { ...DEFAULT_FILTER_STATE, deadline: "overdue" }, now)).toBe(false);
    expect(matchesFilter(today, { ...DEFAULT_FILTER_STATE, deadline: "today" }, now)).toBe(true);
    expect(
      matchesFilter(overdue, { ...DEFAULT_FILTER_STATE, priorities: ["high"] }, now),
    ).toBe(true);
    expect(
      matchesFilter(overdue, { ...DEFAULT_FILTER_STATE, priorities: ["low"] }, now),
    ).toBe(false);
  });

  it("sorts by priority and deadline without mutating input", () => {
    const input = [
      makeTask("low", "todo", "a0", { priority: "low" }),
      makeTask("high", "todo", "a1", { priority: "high" }),
      makeTask("med", "todo", "a2", { priority: "medium" }),
    ];
    const sorted = sortTasksForView(input, "priority");
    expect(sorted.map((t) => t.id)).toEqual(["high", "med", "low"]);
    expect(input.map((t) => t.id)).toEqual(["low", "high", "med"]);
  });

  it("computes progress summary accurately", () => {
    const tasks = [
      makeTask("1", "todo", "a0", { deadline: "2026-01-01T09:00" }),
      makeTask("2", "in_progress", "a0"),
      makeTask("3", "done", "a0"),
      makeTask("4", "done", "a1"),
    ];
    const p = computeProgress(tasks, now);
    expect(p).toEqual({ total: 4, todo: 1, inProgress: 1, done: 2, percent: 50, overdue: 1 });
  });

  it("detects whether filters are active", () => {
    expect(hasActiveFilters(DEFAULT_FILTER_STATE)).toBe(false);
    expect(hasActiveFilters({ ...DEFAULT_FILTER_STATE, search: "x" })).toBe(true);
  });
});
