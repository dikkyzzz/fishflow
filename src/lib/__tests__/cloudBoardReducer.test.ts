import { describe, expect, it } from "vitest";
import type { Column, Task } from "@/types";
import { applyBoardOpToState } from "@/lib/cloudBoardReducer";

const columns: Column[] = [
  { id: "todo", title: "To Do", position: "a0" },
  { id: "in_progress", title: "In Progress", position: "a1" },
  { id: "done", title: "Done", position: "a2" },
];

function makeTask(id: string, status: Task["status"] = "todo", position = "a0"): Task {
  return {
    id,
    title: `Task ${id}`,
    description: "",
    status,
    priority: "medium",
    deadline: null,
    position,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    completedAt: status === "done" ? "2026-01-01T01:00:00.000Z" : null,
  };
}

describe("cloudBoardReducer (applyBoardOpToState)", () => {
  it("applies task.create idempotently without duplicating tasks", () => {
    const s0 = { columns, tasks: [] };
    const s1 = applyBoardOpToState(s0, "task.create", { task: makeTask("t1") });
    const s2 = applyBoardOpToState(s1, "task.create", { task: makeTask("t1") });
    expect(s1.tasks).toHaveLength(1);
    expect(s2.tasks).toHaveLength(1);
    expect(s0.tasks).toHaveLength(0);
  });

  it("applies task.update patch while preserving task identity", () => {
    const s0 = { columns, tasks: [makeTask("t1"), makeTask("t2")] };
    const s1 = applyBoardOpToState(
      s0,
      "task.update",
      { id: "t2", patch: { title: "Updated by peer", priority: "high", id: "spoof" } },
      "2026-02-02T00:00:00.000Z",
    );
    expect(s1.tasks[0].title).toBe("Task t1");
    expect(s1.tasks[1].id).toBe("t2");
    expect(s1.tasks[1].title).toBe("Updated by peer");
    expect(s1.tasks[1].priority).toBe("high");
    expect(s1.tasks[1].updatedAt).toBe("2026-02-02T00:00:00.000Z");
  });

  it("applies task.delete and task.move with completedAt updates", () => {
    const s0 = { columns, tasks: [makeTask("t1"), makeTask("t2")] };
    const moved = applyBoardOpToState(s0, "task.move", {
      id: "t1",
      status: "done",
      position: "a5",
      completedAt: "2026-03-01T10:00:00.000Z",
    });
    expect(moved.tasks.find((t) => t.id === "t1")?.status).toBe("done");
    expect(moved.tasks.find((t) => t.id === "t1")?.completedAt).toBe("2026-03-01T10:00:00.000Z");

    const deleted = applyBoardOpToState(moved, "task.delete", { id: "t2" });
    expect(deleted.tasks.map((t) => t.id)).toEqual(["t1"]);
  });

  it("applies tasks.batchMove from drag-and-drop on only the affected tasks", () => {
    const s0 = {
      columns,
      tasks: [makeTask("a", "todo", "a0"), makeTask("b", "todo", "a1"), makeTask("c", "done", "a2")],
    };
    const next = applyBoardOpToState(s0, "tasks.batchMove", {
      main: { id: "a" },
      updates: [
        { id: "a", status: "done", position: "a3", completedAt: "2026-04-01T12:00:00.000Z" },
        { id: "b", status: "todo", position: "a0", completedAt: null },
      ],
    });
    const a = next.tasks.find((t) => t.id === "a")!;
    const b = next.tasks.find((t) => t.id === "b")!;
    const c = next.tasks.find((t) => t.id === "c")!;
    expect(a.status).toBe("done");
    expect(a.position).toBe("a3");
    expect(a.completedAt).toBe("2026-04-01T12:00:00.000Z");
    expect(b.position).toBe("a0");
    expect(c.position).toBe("a2");
    expect(c.updatedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("updates columns and merges boards without duplicate IDs", () => {
    const reorderedCols: Column[] = [
      { id: "done", title: "Done", position: "a0" },
      { id: "todo", title: "To Do", position: "a1" },
      { id: "in_progress", title: "In Progress", position: "a2" },
    ];
    const s0 = { columns, tasks: [makeTask("t1")] };
    const s1 = applyBoardOpToState(s0, "columns.update", { columns: reorderedCols });
    expect(s1.columns.map((c) => c.id)).toEqual(["done", "todo", "in_progress"]);

    const s2 = applyBoardOpToState(s1, "board.merge", {
      tasks: [makeTask("t1"), makeTask("t3", "in_progress", "a0")],
    });
    expect(s2.tasks.map((t) => t.id).sort()).toEqual(["t1", "t3"]);
  });

  it("applies task.complete atomically (status done + proof + mirrored comment, idempotent)", () => {
    const s0 = { columns, tasks: [makeTask("t1", "todo", "a0")] };
    const proof = {
      url: "https://example.com/bukti",
      files: [{ id: "pf1", name: "ss.png", mime: "image/png", size: 1234 }],
      comment: "Selesai dikerjakan",
      completedById: "u1",
      completedByName: "Budi",
      completedAt: "2026-12-27T10:00:00.000Z",
    };
    const comment = {
      id: "c1",
      userId: "u1",
      userName: "Budi",
      userPicture: "",
      text: "Selesai dikerjakan",
      createdAt: "2026-12-27T10:00:00.000Z",
    };
    const payload = {
      id: "t1",
      status: "done",
      position: "a2",
      completedAt: "2026-12-27T10:00:00.000Z",
      completionProof: proof,
      comment,
    };
    const s1 = applyBoardOpToState(s0, "task.complete", payload);
    const s2 = applyBoardOpToState(s1, "task.complete", payload);
    expect(s1.tasks[0].status).toBe("done");
    expect(s1.tasks[0].completedAt).toBe("2026-12-27T10:00:00.000Z");
    expect(s1.tasks[0].completionProof).toEqual(proof);
    expect(s1.tasks[0].comments).toHaveLength(1);
    expect(s2.tasks[0].comments).toHaveLength(1);
    // Original state untouched (immutable)
    expect(s0.tasks[0].status).toBe("todo");
  });

  it("applies task.claim: assignee + claim metadata converge, idempotent", () => {
    const s0 = { columns, tasks: [makeTask("t1")] };
    const payload = {
      id: "t1",
      assignees: [{ id: "u9", name: "Claimer", picture: "p9" }],
      assigneeIds: ["u9"],
      assigneeId: "u9",
      assigneeName: "Claimer",
      assigneePicture: "p9",
      claimedById: "u9",
      claimedByName: "Claimer",
      claimedAt: "2026-12-27T09:00:00.000Z",
    };
    const s1 = applyBoardOpToState(s0, "task.claim", payload, "2026-12-27T09:00:00.000Z");
    const s2 = applyBoardOpToState(s1, "task.claim", payload, "2026-12-27T09:00:00.000Z");
    const claimed = s2.tasks[0];
    expect(claimed.assigneeId).toBe("u9");
    expect(claimed.assigneeIds).toEqual(["u9"]);
    expect(claimed.claimedById).toBe("u9");
    expect(claimed.claimedByName).toBe("Claimer");
    expect(claimed.claimedAt).toBe("2026-12-27T09:00:00.000Z");
    expect(claimed.updatedAt).toBe("2026-12-27T09:00:00.000Z");
    // Other tasks are untouched
    expect(s0.tasks[0].claimedById).toBeUndefined();
  });

  it("multi-PIC task.update patch converges assignees across peers", () => {
    const s0 = { columns, tasks: [makeTask("t1")] };
    const s1 = applyBoardOpToState(s0, "task.update", {
      id: "t1",
      patch: {
        assignees: [
          { id: "u1", name: "Budi", picture: "" },
          { id: "u2", name: "Sinta", picture: "" },
        ],
        assigneeIds: ["u1", "u2"],
        assigneeId: "u1",
        assigneeName: "Budi",
        assigneePicture: "",
      },
    });
    expect(s1.tasks[0].assigneeIds).toEqual(["u1", "u2"]);
    expect(s1.tasks[0].assignees?.map((a) => a.name)).toEqual(["Budi", "Sinta"]);
  });
});
