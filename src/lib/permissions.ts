import type { ColumnId, GroupRole, Task } from "@/types";
import { hasTaskAssignee, taskAssigneeIds } from "@/lib/assignees";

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

/** Whether userId is one of the task's PICs (multi-PIC aware; also matches legacy assigneeId). */
export function isTaskPic(userId: string | undefined, task: Task): boolean {
  const id = String(userId || "");
  return Boolean(id) && taskAssigneeIds(task).includes(id);
}

/** Whether the user can drag a task card at all (within its column or across columns). */
export function canDragTask(
  role: GroupRole | null | undefined,
  userId: string | undefined,
  task: Task,
): boolean {
  if (role == null) return true; // Personal board
  if (role === "owner" || role === "lead") return true;
  // Staff may move tasks without a PIC, and tasks where they are one of the PICs (v1.4.0).
  // Tasks PIC'd by someone else are comment-only for staff.
  if (role === "staff") return !hasTaskAssignee(task) || isTaskPic(userId, task);
  return false;
}

/**
 * v1.4.1: staff may edit `description` ONLY on tasks they created.
 * Admin/Ketua Tim can always edit; other staff use comments instead.
 */
export function canStaffEditDescription(userId: string | undefined, task: Task): boolean {
  return Boolean(userId) && task.createdById === userId;
}

/** Whether a cloud group member may claim an unassigned task (visible claim proof). */
export function canClaimTask(
  role: GroupRole | null | undefined,
  task: Task,
  isCloud = true,
): boolean {
  if (!isCloud || role == null) return false;
  if (role === "viewer") return false;
  if (task.status === "done") return false;
  return !hasTaskAssignee(task);
}

export function canMoveTask(
  role: GroupRole | null | undefined,
  userId: string | undefined,
  task: Task,
  targetStatus: ColumnId,
  requireDoneApproval: boolean,
): boolean {
  if (role == null) return true; // Personal board
  if (role === "viewer") return false;
  if (role === "owner" || role === "lead") return true;
  if (role === "staff") {
    if (hasTaskAssignee(task) && !isTaskPic(userId, task)) return false;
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
  if (role == null) return { ok: true };
  if (role === "viewer") return { ok: false };
  if (role === "owner" || role === "lead") return { ok: true };
  if (hasTaskAssignee(task) && !isTaskPic(userId, task)) {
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
