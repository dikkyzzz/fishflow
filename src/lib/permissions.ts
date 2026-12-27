import type { ColumnId, GroupRole, Task } from "@/types";

export type RoleLabelKey = "group.roleOwner" | "group.roleLead" | "group.roleStaff" | "group.roleViewer";

export function roleLabelKey(role: GroupRole | null | undefined): RoleLabelKey {
  switch (role) {
    case "owner":
      return "group.roleOwner";
    case "lead":
      return "group.roleLead";
    case "viewer":
      return "group.roleViewer";
    default:
      return "group.roleStaff";
  }
}

export function canViewMainCode(role: GroupRole | null | undefined): boolean {
  return role === "owner" || role === "lead";
}

export function canManageColumns(role: GroupRole | null | undefined): boolean {
  return role == null || role === "owner" || role === "lead"; // null = Personal board
}

export function canCreateTask(role: GroupRole | null | undefined): boolean {
  return role == null || role === "owner" || role === "lead" || role === "staff";
}

export function canDeleteTask(role: GroupRole | null | undefined): boolean {
  return role == null || role === "owner" || role === "lead";
}

export function canRenameGroup(role: GroupRole | null | undefined): boolean {
  return role === "owner";
}

export function canDeleteGroup(role: GroupRole | null | undefined): boolean {
  return role === "owner";
}

export function canManageGroupWorkflow(role: GroupRole | null | undefined): boolean {
  return role === "owner" || role === "lead";
}

export function canChangeMemberRole(role: GroupRole | null | undefined): boolean {
  return role === "owner";
}

export function canKickMember(
  actorRole: GroupRole | null | undefined,
  targetRole: GroupRole,
): boolean {
  if (actorRole === "owner") return targetRole !== "owner";
  if (actorRole === "lead") return targetRole === "staff" || targetRole === "viewer";
  return false;
}

export function canTransferOwnership(
  actorRole: GroupRole | null | undefined,
  currentUserId: string | undefined,
  targetUserId: string,
): boolean {
  return actorRole === "owner" && Boolean(currentUserId) && targetUserId !== currentUserId;
}

/** Whether the user can drag a task card at all (within its column or across columns). */
export function canDragTask(
  role: GroupRole | null | undefined,
  userId: string | undefined,
  task: Task,
): boolean {
  void userId;
  if (role == null) return true; // Personal board
  if (role === "owner" || role === "lead") return true;
  // Staff may only move tasks that do NOT have a PIC yet. Assigned tasks are comment-only for staff.
  if (role === "staff") return !task.assigneeId;
  return false;
}

/** Staff can edit `description` only on tasks without a PIC; tasks with a PIC are comment-only. */
export function canStaffEditDescription(userId: string | undefined, task: Task): boolean {
  void userId;
  return !task.assigneeId;
}

export function canMoveTask(
  role: GroupRole | null | undefined,
  userId: string | undefined,
  task: Task,
  targetStatus: ColumnId,
  requireDoneApproval: boolean,
): boolean {
  void userId;
  if (role == null) return true; // Personal board
  if (role === "viewer") return false;
  if (role === "owner" || role === "lead") return true;
  if (role === "staff") {
    if (task.assigneeId) return false;
    if (targetStatus !== task.status && targetStatus === "done" && requireDoneApproval) return false;
    return true;
  }
  return false;
}

export type EditableTaskField =
  | "title"
  | "description"
  | "status"
  | "priority"
  | "deadline"
  | "assignee"
  | "delete"
  | "comment";

export function canEditTaskField(
  role: GroupRole | null | undefined,
  userId: string | undefined,
  task: Task,
  field: EditableTaskField,
  requireDoneApproval = false,
): boolean {
  if (role == null) return true; // Personal board
  switch (field) {
    case "comment":
      return true;
    case "delete":
      return canDeleteTask(role);
    case "title":
    case "priority":
    case "deadline":
    case "assignee":
      return role === "owner" || role === "lead";
    case "description":
      if (role === "owner" || role === "lead") return true;
      if (role === "staff") return canStaffEditDescription(userId, task);
      return false;
    case "status":
      return canMoveTask(role, userId, task, task.status === "done" ? "todo" : "done", requireDoneApproval);
  }
}

/** Reason key shown in UI when a user is blocked from moving a task. */
export function canStaffMoveHere(
  role: GroupRole | null | undefined,
  userId: string | undefined,
  task: Task,
  targetStatus: ColumnId,
  requireDoneApproval: boolean,
): { ok: boolean; reasonKey?: "permStaffPicOnly" | "permStaffCommentOnly" | "permDoneApproval" } {
  void userId;
  if (role == null) return { ok: true };
  if (role === "viewer") return { ok: false };
  if (role === "owner" || role === "lead") return { ok: true };
  if (task.assigneeId) {
    return { ok: false, reasonKey: "permStaffCommentOnly" };
  }
  if (targetStatus !== task.status && targetStatus === "done" && requireDoneApproval) {
    return { ok: false, reasonKey: "permDoneApproval" };
  }
  return { ok: true };
}

/**
 * Permission to complete a task to Done WITH proof (via the completion proof dialog / `task.complete`).
 * Same role rules as moving to Done (`canStaffMoveHere`), kept separate for clarity at call sites.
 */
export function canCompleteTaskWithProof(
  role: GroupRole | null | undefined,
  userId: string | undefined,
  task: Task,
  requireDoneApproval: boolean,
): boolean {
  if (task.status === "done") return true;
  return canStaffMoveHere(role, userId, task, "done", requireDoneApproval).ok;
}
