import { describe, expect, it, vi } from "vitest";
import type { Column, Task } from "@/types";
import {
  canClaimTask,
  canCreateTask,
  canDeleteTask,
  canDragTask,
  canEditTaskField,
  canKickMember,
  canManageColumns,
  canMoveTask,
  canStaffMoveHere,
  canTransferOwnership,
  canViewMainCode,
  roleLabelKey,
} from "@/lib/permissions";
import { assigneeFields } from "@/lib/assignees";
import { hasActiveFilters, matchesFilter } from "@/lib/filters";
import { applyBoardOpToState } from "@/lib/cloudBoardReducer";
import { createBoardDragHandlers } from "@/dnd/boardDnd";
import type { DragEndEvent, DragOverEvent, DragStartEvent } from "@dnd-kit/core";

const columns: Column[] = [
  { id: "todo", title: "To Do", position: "a0" },
  { id: "in_progress", title: "In Progress", position: "a1" },
  { id: "done", title: "Done", position: "a2" },
];

function task(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: `Tugas ${id}`,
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

const baseFilter = {
  search: "",
  priorities: [],
  deadline: "all" as const,
  sortMode: "manual" as const,
  assigneeFilter: "all",
  doneDate: "all" as const,
  doneDateValue: "",
};

describe("role permissions (server matrix mirror)", () => {
  it("Personal board (null role) keeps full unrestricted access", () => {
    const t = task("t1", { assigneeId: "someone-else" });
    expect(canCreateTask(null)).toBe(true);
    expect(canDeleteTask(null)).toBe(true);
    expect(canManageColumns(null)).toBe(true);
    expect(canDragTask(null, undefined, t)).toBe(true);
    expect(canMoveTask(null, undefined, t, "done", false)).toBe(true);
    expect(canEditTaskField(null, undefined, t, "title")).toBe(true);
    expect(canStaffMoveHere(null, undefined, t, "done", true).ok).toBe(true);
  });

  it("owner has full rights; viewer cannot modify tasks/columns but can comment", () => {
    const t = task("t1", { assigneeId: "staff-1" });
    expect(canDeleteTask("owner")).toBe(true);
    expect(canViewMainCode("owner")).toBe(true);
    expect(canChangeRole("owner")).toBe(true);
    expect(roleLabelKey("lead")).toBe("group.roleLead");
    expect(roleLabelKey("viewer")).toBe("group.roleViewer");

    expect(canCreateTask("viewer")).toBe(false);
    expect(canDeleteTask("viewer")).toBe(false);
    expect(canManageColumns("viewer")).toBe(false);
    expect(canDragTask("viewer", "v1", t)).toBe(false);
    expect(canMoveTask("viewer", "v1", t, "in_progress", false)).toBe(false);
    expect(canEditTaskField("viewer", "v1", t, "description")).toBe(false);
    expect(canEditTaskField("viewer", "v1", t, "comment")).toBe(true);
  });

  it("lead can manage board, codes, kick staff/viewer, not kick owner/lead or transfer ownership", () => {
    expect(canViewMainCode("lead")).toBe(true);
    expect(canManageColumns("lead")).toBe(true);
    expect(canDeleteTask("lead")).toBe(true);
    expect(canKickMember("lead", "staff")).toBe(true);
    expect(canKickMember("lead", "viewer")).toBe(true);
    expect(canKickMember("lead", "lead")).toBe(false);
    expect(canKickMember("lead", "owner")).toBe(false);
    expect(canKickMember("owner", "lead")).toBe(true);
    expect(canKickMember("owner", "owner")).toBe(false);
    expect(canTransferOwnership("owner", "u1", "u2")).toBe(true);
    expect(canTransferOwnership("owner", "u1", "u1")).toBe(false);
    expect(canTransferOwnership("lead", "u1", "u2")).toBe(false);
  });

  it("staff may move tasks without a PIC or where they are the PIC; other PIC'd tasks stay comment-only", () => {
    const mine = task("m", { assigneeId: "staff-1" });
    const unassigned = task("u", { assigneeId: null });
    const other = task("o", { assigneeId: "lead-1" });

    expect(canViewMainCode("staff")).toBe(false);
    expect(canCreateTask("staff")).toBe(true);
    expect(canDeleteTask("staff")).toBe(false);
    expect(canManageColumns("staff")).toBe(false);

    // v1.4.0: staff who IS the PIC can drag/move and complete their own task
    expect(canDragTask("staff", "staff-1", mine)).toBe(true);
    expect(canMoveTask("staff", "staff-1", mine, "in_progress", false)).toBe(true);
    expect(canStaffMoveHere("staff", "staff-1", mine, "in_progress", false).ok).toBe(true);
    expect(canMoveTask("staff", "staff-1", mine, "done", false)).toBe(true);

    // Tasks PIC'd by someone else remain comment-only for staff
    expect(canDragTask("staff", "staff-1", other)).toBe(false);
    expect(canMoveTask("staff", "staff-1", other, "in_progress", false)).toBe(false);
    expect(canStaffMoveHere("staff", "staff-1", other, "in_progress", false).reasonKey).toBe("permStaffCommentOnly");

    // Unassigned tasks can be moved by staff
    expect(canDragTask("staff", "staff-1", unassigned)).toBe(true);
    expect(canMoveTask("staff", "staff-1", unassigned, "in_progress", false)).toBe(true);

    // Done approval blocks moving unassigned tasks to Done
    expect(canMoveTask("staff", "staff-1", unassigned, "done", true)).toBe(false);
    expect(canStaffMoveHere("staff", "staff-1", unassigned, "done", true).reasonKey).toBe("permDoneApproval");
    expect(canMoveTask("staff", "staff-1", unassigned, "done", false)).toBe(true);
    // Done approval also blocks the PIC themself
    expect(canMoveTask("staff", "staff-1", mine, "done", true)).toBe(false);
    expect(canMoveTask("lead", "lead-1", other, "done", true)).toBe(true);

    // Fields (v1.4.1): staff edits description ONLY on tasks they created; always can comment
    expect(canEditTaskField("staff", "staff-1", mine, "description")).toBe(false);
    expect(canEditTaskField("staff", "staff-1", unassigned, "description")).toBe(false);
    expect(canEditTaskField("staff", "staff-1", other, "description")).toBe(false);
    const ownCreation = task("own", { createdById: "staff-1", assigneeId: null });
    expect(canEditTaskField("staff", "staff-1", ownCreation, "description")).toBe(true);
    expect(canEditTaskField("lead", "lead-1", mine, "description")).toBe(true);
    expect(canEditTaskField("owner", "owner-1", mine, "description")).toBe(true);
    expect(canEditTaskField("staff", "other-2", task("c", { createdById: "other-2", assigneeId: "lead-1" }), "description")).toBe(true);
    expect(canEditTaskField("staff", "staff-1", mine, "title")).toBe(false);
    expect(canEditTaskField("staff", "staff-1", mine, "priority")).toBe(false);
    expect(canEditTaskField("staff", "staff-1", mine, "assignee")).toBe(false);
    expect(canEditTaskField("staff", "staff-1", mine, "deadline")).toBe(false);
    expect(canEditTaskField("staff", "staff-1", mine, "status")).toBe(true);
    expect(canEditTaskField("staff", "staff-1", unassigned, "status")).toBe(true);
    expect(canEditTaskField("staff", "staff-1", mine, "comment")).toBe(true);
    expect(canEditTaskField("staff", "staff-1", unassigned, "comment")).toBe(true);
  });
});

function canChangeRole(role: "owner" | "lead") {
  return role === "owner";
}

describe("assignee filters", () => {
  const tasks = [
    task("1", { title: "Desain UI", assigneeId: "u1", assigneeName: "Budi" }),
    task("2", { title: "Backend API", assigneeId: "u2", assigneeName: "Siti" }),
    task("3", { title: "Riset pasar", assigneeId: null, comments: [{ id: "c1", userId: "u1", userName: "Budi", text: "progres riset lancar", createdAt: "2026-01-01" }] }),
  ];

  it("filters by me, specific user, and unassigned", () => {
    expect(matchesFilter(tasks[0], { ...baseFilter, assigneeFilter: "me" }, new Date(), "u1")).toBe(true);
    expect(matchesFilter(tasks[1], { ...baseFilter, assigneeFilter: "me" }, new Date(), "u1")).toBe(false);
    expect(matchesFilter(tasks[2], { ...baseFilter, assigneeFilter: "unassigned" }, new Date(), "u1")).toBe(true);
    expect(matchesFilter(tasks[1], { ...baseFilter, assigneeFilter: "u2" }, new Date(), "u1")).toBe(true);
    expect(hasActiveFilters({ ...baseFilter, assigneeFilter: "me" })).toBe(true);
  });

  it("search matches PIC name and comments", () => {
    expect(matchesFilter(tasks[1], { ...baseFilter, search: "siti" })).toBe(true);
    expect(matchesFilter(tasks[2], { ...baseFilter, search: "lancar" })).toBe(true);
  });
});

describe("cloudBoardReducer team convergence", () => {
  it("task.create merges server-normalized task without duplicating comments", () => {
    const serverTask = task("t1", { createdById: "u2", assigneeName: "Siti" });
    const s1 = applyBoardOpToState({ columns, tasks: [serverTask] }, "task.create", { task: { ...serverTask, assigneeName: "SERVER SITI" } });
    expect(s1.tasks).toHaveLength(1);
    expect(s1.tasks[0].assigneeName).toBe("SERVER SITI");
  });

  it("comment.add dedupes by id and converges to server identity; comment.delete removes", () => {
    const t1 = task("t1", {
      comments: [{ id: "c1", userId: "spoof", userName: "Spoof", text: "halo", createdAt: "2026-01-01" }],
    });
    const serverComment = { id: "c1", userId: "real-u1", userName: "Budi Asli", text: "halo", createdAt: "2026-01-02" };
    const s1 = applyBoardOpToState({ columns, tasks: [t1] }, "comment.add", { taskId: "t1", comment: serverComment });
    expect(s1.tasks[0].comments).toHaveLength(1);
    expect(s1.tasks[0].comments?.[0].userName).toBe("Budi Asli");

    const s2 = applyBoardOpToState(s1, "comment.delete", { taskId: "t1", commentId: "c1" });
    expect(s2.tasks[0].comments).toHaveLength(0);
  });
});

describe("boardDnd permission gates", () => {
  it("blocks cross-column preview and rolls back if unauthorized", async () => {
    const initial = [task("t1", { position: "a0" })];
    let tasks = [...initial];
    const onPermissionDenied = vi.fn();
    const persistTaskChanges = vi.fn().mockResolvedValue(true);

    const handlers = createBoardDragHandlers({
      getTasks: () => tasks,
      getSortMode: () => "manual",
      setManualSortMode: vi.fn(),
      moveTaskOptimistic: (id, status) => {
        tasks = tasks.map((t) => (t.id === id ? { ...t, status } : t));
        return tasks;
      },
      persistTaskChanges,
      rollbackTasks: (snap) => {
        tasks = [...snap];
      },
      moveColumn: vi.fn(),
      onTaskMovedFeedback: vi.fn(),
      authorizeTaskMove: (_t, target) =>
        target === "done" ? { ok: false, message: "Butuh persetujuan" } : { ok: true },
      onPermissionDenied,
    });

    handlers.onDragStart({
      active: { id: "t1", data: { current: { type: "task" } } },
    } as unknown as DragStartEvent);

    handlers.onDragOver({
      active: { id: "t1", rect: { current: { translated: null } } },
      over: { id: "col-drop:done", rect: { top: 0, left: 500, right: 700, bottom: 400 }, data: { current: { type: "column-drop", columnId: "done" } } },
    } as unknown as DragOverEvent);

    expect(tasks[0].status).toBe("todo");
    expect(onPermissionDenied).toHaveBeenCalled();

    await handlers.onDragEnd({
      active: { id: "t1", data: { current: { type: "task" } } },
      over: { id: "col-drop:done", data: { current: { type: "column-drop", columnId: "done" } } },
    } as unknown as DragEndEvent);

    expect(persistTaskChanges).not.toHaveBeenCalled();
  });
});

describe("claim & multi-PIC rules", () => {
  it("canClaimTask: only cloud non-viewer roles on unassigned, non-done tasks", () => {
    const unassigned = task("t1");
    const assigned = task("t2", { ...assigneeFields([{ id: "u1", name: "Budi", picture: null }]) });
    const done = task("t3", { status: "done" });

    expect(canClaimTask("staff", unassigned, true)).toBe(true);
    expect(canClaimTask("owner", unassigned, true)).toBe(true);
    expect(canClaimTask("lead", unassigned, true)).toBe(true);
    expect(canClaimTask("viewer", unassigned, true)).toBe(false);
    expect(canClaimTask("staff", assigned, true)).toBe(false);
    expect(canClaimTask("staff", done, true)).toBe(false);
    // Personal board has no claiming (not needed)
    expect(canClaimTask(null, unassigned, false)).toBe(false);
    expect(canClaimTask(null, unassigned, true)).toBe(false);
  });

  it("staff rules: PIC staff may manage their task; non-PIC staff stay comment-only (multi & legacy)", () => {
    const multi = task("t1", {
      ...assigneeFields([
        { id: "u1", name: "Budi", picture: null },
        { id: "u2", name: "Sinta", picture: null },
      ]),
    });
    const legacy = task("t2", { assigneeId: "u1", assigneeName: "Budi" });
    // v1.4.0: u1 is one of the PICs -> may drag/reorder; v1.4.1: description only for the creator
    for (const t of [multi, legacy]) {
      expect(canDragTask("staff", "u1", t)).toBe(true);
      expect(canStaffMoveHere("staff", "u1", t, "in_progress", false).ok).toBe(true);
      expect(canMoveTask("staff", "u1", t, "todo", false)).toBe(true);
      expect(canEditTaskField("staff", "u1", t, "description")).toBe(false);
      expect(canEditTaskField("staff", "u1", t, "title")).toBe(false);
      expect(canEditTaskField("staff", "u1", t, "comment")).toBe(true);
    }
    // ...unless the staff member is the task's creator
    const createdByU1 = task("t3", { assigneeId: "u1", assigneeName: "Budi", createdById: "u1" });
    expect(canEditTaskField("staff", "u1", createdByU1, "description")).toBe(true);
    // v1.4.1: creator may edit even when someone else is the PIC; a non-creator never may
    expect(canEditTaskField("staff", "other-2", task("c", { createdById: "other-2", assigneeId: "lead-1" }), "description")).toBe(true);
    expect(canEditTaskField("staff", "staff-1", task("c2", { createdById: "other-2", assigneeId: "lead-1" }), "description")).toBe(false);
    // u3 is NOT a PIC -> comment-only on both
    for (const t of [multi, legacy]) {
      expect(canDragTask("staff", "u3", t)).toBe(false);
      expect(canStaffMoveHere("staff", "u3", t, "in_progress", false).reasonKey).toBe("permStaffCommentOnly");
      expect(canMoveTask("staff", "u3", t, "todo", false)).toBe(false);
      expect(canEditTaskField("staff", "u3", t, "description")).toBe(false);
      expect(canEditTaskField("staff", "u3", t, "title")).toBe(false);
      expect(canEditTaskField("staff", "u3", t, "comment")).toBe(true);
    }
    // Still movable while no PIC at all
    const free = task("t3");
    expect(canDragTask("staff", "u1", free)).toBe(true);
    expect(canStaffMoveHere("staff", "u1", free, "in_progress", false).ok).toBe(true);
  });

  it("filters match multi-PIC tasks for My Tasks and PIC filter", () => {
    const multi = task("t1", {
      ...assigneeFields([
        { id: "u1", name: "Budi", picture: null },
        { id: "u2", name: "Sinta", picture: null },
      ]),
    });
    expect(matchesFilter(multi, { ...baseFilter, assigneeFilter: "me" }, new Date(), "u2")).toBe(true);
    expect(matchesFilter(multi, { ...baseFilter, assigneeFilter: "me" }, new Date(), "u3")).toBe(false);
    expect(matchesFilter(multi, { ...baseFilter, assigneeFilter: "u1" }, new Date(), undefined)).toBe(true);
    expect(matchesFilter(multi, { ...baseFilter, search: "sinta" }, new Date(), undefined)).toBe(true);
  });
});
