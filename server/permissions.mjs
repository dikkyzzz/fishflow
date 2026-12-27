// Pure role & board-operation permission rules for the FishFlow cloud server.
// These rules are enforced on BOTH HTTP /ops and WebSocket board-op so clients
// cannot bypass restrictions by sending crafted requests. UI mirrors these rules
// for convenience, but the server is always the source of truth.

export const ROLES = ["owner", "lead", "staff", "viewer"];

export class PermissionError extends Error {
  constructor(message, status = 403) {
    super(message);
    this.name = "PermissionError";
    this.status = status;
  }
}

export function normalizeRole(role) {
  if (role === "editor") return "lead"; // legacy editor mapped to Ketua Tim
  return ROLES.includes(role) ? role : null;
}

export function roleLabelId(role) {
  switch (role) {
    case "owner":
      return "Pemilik";
    case "lead":
      return "Ketua Tim";
    case "staff":
      return "Staf";
    case "viewer":
      return "Pengamat";
    default:
      return "Anggota";
  }
}

export function canViewMainCode(role) {
  return role === "owner" || role === "lead";
}

export function canManageColumns(role) {
  return role === "owner" || role === "lead";
}

export function canCreateTask(role) {
  return role === "owner" || role === "lead" || role === "staff";
}

export function canDeleteTask(role) {
  return role === "owner" || role === "lead";
}

/** Toggle group workflow settings like "Pindah ke Selesai perlu persetujuan Ketua Tim". */
export function canManageGroupWorkflow(role) {
  return role === "owner" || role === "lead";
}

export function canKickMember(actorRole, targetRole) {
  if (actorRole === "owner") return targetRole !== "owner";
  if (actorRole === "lead") return targetRole === "staff" || targetRole === "viewer";
  return false;
}

export function canSetMemberRole(actorRole, nextRole) {
  return actorRole === "owner" && ["lead", "staff", "viewer"].includes(nextRole);
}

export function canStaffTouchTask(userId, task) {
  void userId;
  return !task.assigneeId;
}

export function canMoveTaskToStatus(role, userId, task, nextStatus, requireDoneApproval) {
  void userId;
  if (role === "viewer") return false;
  if (role === "owner" || role === "lead") return true;
  if (role === "staff") {
    // Tasks with an assigned PIC are comment-only for staff (including the PIC themselves).
    if (task.assigneeId) return false;
    if (nextStatus !== task.status && nextStatus === "done" && requireDoneApproval) {
      return false;
    }
    return true;
  }
  return false;
}

/**
 * Validate a board operation before applying. Throws PermissionError (HTTP 403)
 * or Error (HTTP 400) on invalid input. Never trusts client-supplied identity fields.
 */
export function assertBoardOpAllowed({ role, userId, board, group, op, payload, isMemberId }) {
  const requireDoneApproval = Boolean(group?.require_done_approval);
  const tasks = board?.tasks || [];
  const findTask = (id) => tasks.find((t) => t.id === id);

  const assertNotViewer = () => {
    if (role === "viewer") {
      throw new PermissionError("Peran Pengamat hanya dapat melihat papan dan menulis komentar.");
    }
  };

  const assertCanMoveTask = (task, nextStatus) => {
    if (!task) return;
    if (role === "staff") {
      if (task.assigneeId) {
        throw new PermissionError(
          "Tugas yang sudah memiliki PIC hanya dapat diberi komentar oleh Staf (termasuk PIC-nya sendiri). Perpindahan kolom dilakukan Pemilik atau Ketua Tim.",
        );
      }
      if (nextStatus !== task.status && nextStatus === "done" && requireDoneApproval) {
        throw new PermissionError(
          "Pemindahan tugas ke Selesai memerlukan persetujuan Ketua Tim atau Pemilik.",
        );
      }
      return;
    }
    if (!canMoveTaskToStatus(role, userId, task, nextStatus, requireDoneApproval)) {
      throw new PermissionError("Peran Anda tidak diizinkan memindahkan tugas ini.");
    }
  };

  switch (op) {
    case "task.create": {
      assertNotViewer();
      const t = payload?.task;
      if (!t || typeof t.id !== "string" || !String(t.title || "").trim()) {
        throw new Error("Data tugas tidak lengkap");
      }
      if (t.assigneeId != null && t.assigneeId !== "" && !isMemberId(t.assigneeId)) {
        throw new PermissionError("Penanggung jawab (PIC) harus merupakan anggota grup ini.");
      }
      if (role === "staff" && t.assigneeId && t.assigneeId !== userId) {
        throw new PermissionError("Staf hanya dapat menetapkan PIC ke dirinya sendiri. Serahkan pembagian PIC kepada Ketua Tim.");
      }
      if (role === "staff" && t.status === "done" && requireDoneApproval) {
        throw new PermissionError("Pemindahan tugas ke Selesai memerlukan persetujuan Ketua Tim atau Pemilik.");
      }
      return;
    }

    case "task.update": {
      assertNotViewer();
      const prev = findTask(String(payload?.id || ""));
      if (!prev) return; // noop handled later
      const p = payload.patch || {};

      if (p.status !== undefined && p.status !== prev.status) {
        if (!["todo", "in_progress", "done"].includes(p.status)) {
          throw new Error("Status tugas tidak valid");
        }
        assertCanMoveTask(prev, p.status);
      }

      if (role === "staff") {
        const metaChanged =
          (p.title !== undefined && p.title !== prev.title) ||
          (p.priority !== undefined && p.priority !== prev.priority) ||
          (p.deadline !== undefined && p.deadline !== prev.deadline) ||
          (p.assigneeId !== undefined && (p.assigneeId || null) !== (prev.assigneeId || null));
        if (metaChanged) {
          throw new PermissionError(
            "Staf tidak dapat mengubah judul, prioritas, tenggat, atau PIC. Tulis usulan Anda di catatan atau komentar.",
          );
        }
        if (p.position !== undefined && p.position !== prev.position && prev.assigneeId) {
          throw new PermissionError("Staf tidak dapat mengubah urutan kartu tugas yang sudah memiliki PIC.");
        }
        if (p.description !== undefined && p.description !== prev.description) {
          if (!canStaffTouchTask(userId, prev)) {
            throw new PermissionError("Tugas yang sudah memiliki PIC bersifat komentar saja bagi Staf. Gunakan kolom komentar untuk memberi masukan.");
          }
        }
      }
      return;
    }

    case "task.delete": {
      if (!canDeleteTask(role)) {
        throw new PermissionError("Staf tidak dapat menghapus tugas. Hubungi Ketua Tim atau Pemilik untuk membatalkan tugas.");
      }
      return;
    }

    case "task.move": {
      assertNotViewer();
      const prev = findTask(String(payload?.id || ""));
      if (!prev) return;
      const nextStatus = payload.status ?? prev.status;
      if (!["todo", "in_progress", "done"].includes(nextStatus)) {
        throw new Error("Status tugas tidak valid");
      }
      assertCanMoveTask(prev, nextStatus);
      return;
    }

    case "tasks.batchMove": {
      assertNotViewer();
      const updates = Array.isArray(payload?.updates) ? payload.updates : [];
      const mainId = payload?.main && typeof payload.main.id === "string" ? payload.main.id : null;
      for (const u of updates) {
        const prev = findTask(String(u?.id || ""));
        if (!prev) continue;
        const nextStatus = u.status ?? prev.status;
        if (nextStatus !== prev.status) {
          if (!["todo", "in_progress", "done"].includes(nextStatus)) {
            throw new Error("Status tugas tidak valid");
          }
          assertCanMoveTask(prev, nextStatus);
          continue;
        }
        // Staff reordering inside a column must not drag-assign position changes onto assigned PIC cards.
        if (role === "staff" && prev.assigneeId) {
          if (u.position !== undefined && u.position !== prev.position) {
            if (mainId && u.id === mainId) assertCanMoveTask(prev, nextStatus);
            else throw new PermissionError("Staf tidak dapat mengubah posisi kartu tugas yang sudah memiliki PIC.");
          }
        }
      }
      return;
    }

    case "tasks.rebalance":
    case "columns.update":
    case "board.merge":
    case "board.snapshot": {
      if (!canManageColumns(role)) {
        throw new PermissionError("Hanya Pemilik atau Ketua Tim yang dapat mengubah susunan kolom atau menggabungkan/menimpa papan.");
      }
      return;
    }

    case "comment.add": {
      // All group roles (including viewer) may write progress comments / feedback
      const clean = String(payload?.comment?.text ?? payload?.text ?? "").trim();
      if (!clean) throw new Error("Komentar tidak boleh kosong");
      if (clean.length > 1000) throw new Error("Komentar maksimal 1000 karakter");
      const taskId = String(payload?.taskId || "");
      if (!findTask(taskId)) throw new Error("Tugas tidak ditemukan");
      return;
    }

    case "comment.delete": {
      const taskId = String(payload?.taskId || "");
      const task = findTask(taskId);
      if (!task) return;
      const target = (task.comments || []).find((c) => c.id === payload?.commentId);
      if (!target) return;
      if (target.userId !== userId && role !== "owner" && role !== "lead") {
        throw new PermissionError("Anda hanya dapat menghapus komentar milik sendiri.");
      }
      return;
    }

    default:
      throw new Error(`Operasi tidak dikenali: ${op}`);
  }
}
