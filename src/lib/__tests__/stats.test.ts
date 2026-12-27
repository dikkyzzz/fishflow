import { describe, expect, it } from "vitest";
import type { Task } from "@/types";
import { assigneeFields } from "@/lib/assignees";
import { computeBoardStats } from "@/lib/stats";

function makeTask(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: `Task ${id}`,
    description: "",
    status: "todo",
    priority: "medium",
    deadline: null,
    position: "a0",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    completedAt: null,
    ...overrides,
  };
}

const now = new Date("2026-06-15T10:00:00");

describe("computeBoardStats (group performance)", () => {
  it("summarizes totals per column and completion percent", () => {
    const tasks = [
      makeTask("t1", { status: "todo" }),
      makeTask("t2", { status: "in_progress" }),
      makeTask("t3", { status: "done" }),
      makeTask("t4", { status: "done" }),
    ];
    const stats = computeBoardStats(tasks, [], now);
    expect(stats.total).toBe(4);
    expect(stats.todo).toBe(1);
    expect(stats.inProgress).toBe(1);
    expect(stats.done).toBe(2);
    expect(stats.percent).toBe(50);
    expect(stats.unassigned).toBe(4);
  });

  it("counts overdue non-done tasks with past deadlines", () => {
    const tasks = [
      makeTask("t1", { deadline: "2026-06-01T09:00" }),
      makeTask("t2", { deadline: "2026-06-01T09:00", status: "done" }),
      makeTask("t3", { deadline: "2026-12-01T09:00" }),
    ];
    const stats = computeBoardStats(tasks, [], now);
    expect(stats.overdue).toBe(1);
  });

  it("credits a multi-PIC task to every assignee and tracks unassigned", () => {
    const tasks = [
      makeTask("t1", {
        ...assigneeFields([
          { id: "u1", name: "Budi", picture: null },
          { id: "u2", name: "Sinta", picture: null },
        ]),
        status: "done",
      }),
      makeTask("t2", { ...assigneeFields([{ id: "u1", name: "Budi", picture: null }]) }),
      makeTask("t3"),
    ];
    const members = [
      { id: "u1", name: "Budi", role: "staff" },
      { id: "u2", name: "Sinta", role: "lead" },
    ];
    const stats = computeBoardStats(tasks, members, now);
    expect(stats.unassigned).toBe(1);
    const budi = stats.members.find((m) => m.id === "u1");
    const sinta = stats.members.find((m) => m.id === "u2");
    expect(budi?.total).toBe(2);
    expect(budi?.done).toBe(1);
    expect(budi?.percent).toBe(50);
    expect(sinta?.total).toBe(1);
    expect(sinta?.done).toBe(1);
    // lead sorts before staff
    expect(stats.members[0].id).toBe("u2");
  });

  it("returns zero percent for an empty board", () => {
    const stats = computeBoardStats([], [], now);
    expect(stats.total).toBe(0);
    expect(stats.percent).toBe(0);
    expect(stats.members).toEqual([]);
  });
});
