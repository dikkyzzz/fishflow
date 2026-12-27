import { describe, expect, it } from "vitest";
import type { Task } from "@/types";
import {
  assigneeFields,
  formatAssigneeNames,
  getTaskAssignees,
  hasTaskAssignee,
  normalizeTaskAssignees,
  taskAssigneeIds,
} from "@/lib/assignees";

function taskWith(overrides: Partial<Task>): Task {
  return {
    id: "t1",
    title: "Task t1",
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

describe("assignees (multi-PIC helpers)", () => {
  it("normalizes legacy single-PIC fields into a one-entry list", () => {
    const list = normalizeTaskAssignees({
      assigneeId: "u1",
      assigneeName: "Budi",
      assigneePicture: "http://p/1.png",
    });
    expect(list).toEqual([{ id: "u1", name: "Budi", picture: "http://p/1.png" }]);
    expect(hasTaskAssignee(taskWith({ ...assigneeFields(list) }))).toBe(true);
  });

  it("combines assignees objects and ids, deduping by id", () => {
    const list = normalizeTaskAssignees({
      assignees: [
        { id: "u1", name: "Budi", picture: null },
        { id: "u2", name: "Sinta", picture: "p2" },
      ],
      assigneeIds: ["u2", "u3"],
    });
    expect(list.map((a) => a.id)).toEqual(["u1", "u2", "u3"]);
    expect(list[2].name).toBe("u3"); // unknown id falls back to the raw id
  });

  it("returns an empty list for unassigned tasks", () => {
    expect(normalizeTaskAssignees(null)).toEqual([]);
    expect(getTaskAssignees(taskWith({ assigneeId: null }))).toEqual([]);
    expect(hasTaskAssignee(taskWith({}))).toBe(false);
    expect(taskAssigneeIds(taskWith({}))).toEqual([]);
  });

  it("assigneeFields mirrors the first PIC into legacy fields", () => {
    const fields = assigneeFields([
      { id: "u1", name: "Budi", picture: "p1" },
      { id: "u2", name: "Sinta", picture: "p2" },
    ]);
    expect(fields.assigneeIds).toEqual(["u1", "u2"]);
    expect(fields.assigneeId).toBe("u1");
    expect(fields.assigneeName).toBe("Budi");
    expect(fields.assigneePicture).toBe("p1");
    expect(formatAssigneeNames(taskWith(fields))).toBe("Budi, Sinta");
  });

  it("multi-PIC ids include every PIC for filters", () => {
    const t = taskWith({ ...assigneeFields([{ id: "u1", name: "Budi", picture: null }, { id: "u2", name: "Sinta", picture: null }]) });
    expect(taskAssigneeIds(t)).toEqual(["u1", "u2"]);
  });
});
