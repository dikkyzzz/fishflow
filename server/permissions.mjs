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
      return "Admin";
    case "lead":
      return "Ketua Tim";
    case "staff":
      return "Anggota Tim";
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

/** Collect deduped PIC user ids from multi-PIC fields plus legacy single-PIC field. */
export function taskAssigneeIds(task) {
  const out = [];
  const seen = new Set();
  const push = (id) => {
    if (typeof id !== "string" || !id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  if (Array.isArray(task?.assignees)) {
    for (const a of task.assignees) push(typeof a === "string" ? a : a?.id);
  }
  if (Array.isArray(task?.assigneeIds)) {
    for (const id of task.assigneeIds) push(id);
  }
  push(task?.assigneeId);
  return out;
}

export function hasTaskAssignee(task) {
  return taskAssigneeIds(task).length > 0;
}

/** Whether userId is one of the task's PICs (multi-PIC aware; also matches legacy assigneeId). */
export function isTaskPic(task, userId) {
  const id = String(userId || "");
  return Boolean(id) && taskAssigneeIds(task).includes(id);
}

/** Whether userId created this task (createdById is stamped by the server on task.create). */
export function isTaskCreator(userId, task) {
  return Boolean(userId) && String(task.createdById || "") === String(userId);
}

export function canMoveTaskToStatus(role, userId, task, nextStatus, requireDoneApproval) {
  if (role === "viewer") return false;
  if (role === "owner" || role === "lead") return true;
  if (role === "staff") {
    // v1.4.0: staff may move tasks without a PIC, and tasks where they are one of the PICs.
    // Tasks PIC'd by someone else stay comment-only for staff.
    if (hasTaskAssignee(task) && !isTaskPic(task, userId)) return false;
    if (nextStatus !== task.status && nextStatus === "done" && requireDoneApproval) {
      return false;
    }
    return true;
  }
  return false;
}

export const MAX_PROOF_FILES = 3;
export const MAX_PROOF_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_PROOF_TOTAL_RAW_BYTES = 2_700_000;
export const MAX_PROOF_COMMENT_LEN = 1000;

export function isProofRequired(group) {
  // Default ON for groups (including legacy rows pre-migration where undefined)
  return !group || group.require_done_proof === undefined || group.require_done_proof === null
    ? true
    : Number(group.require_done_proof) !== 0;
}

export function normalizeProofLinkUrl(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  if (trimmed.length > 2048 || /[\s\u0000-\u001f]/.test(trimmed)) return null;
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
  let u;
  try {
    u = new URL(candidate);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!u.hostname) return null;
  return u.toString();
}

function decodeBase64Strict(b64) {
  if (typeof b64 !== "string" || !b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0) {
    return null;
  }
  const buf = Buffer.from(b64, "base64");
  if (buf.length === 0 || buf.toString("base64") !== b64) return null;
  return buf;
}

/**
 * Validate the `task.complete` payload (proof link and/or files + mandatory comment).
 * Returns normalized { linkUrl, comment, files: [{ name, mime, data, size }] }.
 * Never trusts client-supplied file ids, user identity, or completion timestamps.
 */
export function validateCompletionPayload(payload, requireProof) {
  const cleanComment = String(payload?.comment ?? "").trim();
  if (!cleanComment) {
    throw new Error("Komentar penyelesaian wajib diisi.");
  }
  if (cleanComment.length > MAX_PROOF_COMMENT_LEN) {
    throw new Error(`Komentar penyelesaian maksimal ${MAX_PROOF_COMMENT_LEN} karakter.`);
  }

  const rawLink = payload?.linkUrl !== undefined && payload?.linkUrl !== null ? String(payload.linkUrl) : "";
  const linkUrl = normalizeProofLinkUrl(rawLink);
  if (rawLink.trim() && !linkUrl) {
    throw new Error("Link bukti tidak valid. Gunakan alamat http:// atau https:// yang benar.");
  }

  const rawFiles = Array.isArray(payload?.files) ? payload.files : [];
  if (requireProof && !linkUrl && rawFiles.length === 0) {
    throw new Error("Bukti penyelesaian wajib dilampirkan: unggah file bukti atau isi link bukti.");
  }
  if (rawFiles.length > MAX_PROOF_FILES) {
    throw new Error(`Maksimal ${MAX_PROOF_FILES} file bukti per penyelesaian.`);
  }

  let totalBytes = 0;
  const files = rawFiles.map((f) => {
    const name = String(f?.name || "bukti").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim().slice(0, 180) || "bukti";
    const mime = String(f?.mime || "application/octet-stream").slice(0, 100);
    const data = decodeBase64Strict(f?.dataBase64);
    if (!data || data.length > MAX_PROOF_FILE_BYTES) {
      throw new Error(`File "${name}" tidak valid atau melebihi ukuran maksimal 2 MB.`);
    }
    totalBytes += data.length;
    return { name, mime, data, size: data.length };
  });

  if (totalBytes > MAX_PROOF_TOTAL_RAW_BYTES) {
    throw new Error("Total ukuran file bukti melebihi batas (maksimal sekitar 2,7 MB per penyelesaian).");
  }

  return { linkUrl, comment: cleanComment, files };
}

/**
 * Validate a board operation before applying. Throws PermissionError (HTTP 403)
 * or Error (HTTP 400) on invalid input. Never trusts client-supplied identity fields.
 */
export function assertBoardOpAllowed({ role, userId, board, group, op, payload, isMemberId }) {
  const requireDoneApproval = Boolean(group?.require_done_approval);
  const requireProof = isProofRequired(group);
  const tasks = board?.tasks || [];
  const findTask = (id) => tasks.find((t) => t.id === id);

  const assertProofViaCompleteOp = (prevStatus) => {
    if (prevStatus === "done") return;
    // Every transition into Done must go through task.complete so a completion comment is always recorded.
    // requireDoneProof only controls whether an attachment (file/link) is also mandatory.
    throw new Error(
      requireProof
        ? "Bukti penyelesaian wajib diisi: tandai Selesai lewat tombol Selesaikan Task dengan melampirkan file atau link bukti serta komentar hasil."
        : "Komentar penyelesaian wajib diisi: tandai Selesai lewat tombol Selesaikan Task dan isi komentar hasil penyelesaian.",
    );
  };

  const assertNotViewer = () => {
    if (role === "viewer") {
      throw new PermissionError("Peran Pengamat hanya dapat melihat papan dan menulis komentar.");
    }
  };

  const assigneeIdsFromInput = (obj) => {
    if (Array.isArray(obj?.assignees)) {
      return obj.assignees
        .map((a) => (typeof a === "string" ? a : a?.id))
        .filter((id) => typeof id === "string" && id);
    }
    if (Array.isArray(obj?.assigneeIds)) {
      return obj.assigneeIds.filter((id) => typeof id === "string" && id);
    }
    if (obj?.assigneeId !== undefined) {
      return obj.assigneeId ? [String(obj.assigneeId)] : [];
    }
    return null;
  };
  const hasAssignmentInput = (obj) =>
    obj?.assignees !== undefined || obj?.assigneeIds !== undefined || obj?.assigneeId !== undefined;

  const assertCanMoveTask = (task, nextStatus) => {
    if (!task) return;
    if (role === "staff") {
      if (hasTaskAssignee(task) && !isTaskPic(task, userId)) {
        throw new PermissionError(
          "Task ini sudah memiliki PIC lain — bagi Anggota Tim bersifat komentar saja. Perpindahan dilakukan oleh PIC task, Admin, atau Ketua Tim.",
        );
      }
      if (nextStatus !== task.status && nextStatus === "done" && requireDoneApproval) {
        throw new PermissionError(
          "Pemindahan task ke Selesai memerlukan persetujuan Ketua Tim atau Admin.",
        );
      }
      return;
    }
    if (!canMoveTaskToStatus(role, userId, task, nextStatus, requireDoneApproval)) {
      throw new PermissionError("Peran Anda tidak diizinkan memindahkan task ini.");
    }
  };

  switch (op) {
    case "task.create": {
      assertNotViewer();
      const t = payload?.task;
      if (!t || typeof t.id !== "string" || !String(t.title || "").trim()) {
        throw new Error("Data task tidak lengkap");
      }
      const createAssignees = assigneeIdsFromInput(t) || [];
      for (const aid of createAssignees) {
        if (!isMemberId(aid)) {
          throw new PermissionError("Penanggung jawab (PIC) harus merupakan anggota grup ini.");
        }
      }
      if (role === "staff" && createAssignees.some((aid) => aid !== userId)) {
        throw new PermissionError("Anggota Tim hanya dapat menetapkan PIC ke dirinya sendiri. Serahkan pembagian PIC kepada Ketua Tim.");
      }
      if (role === "staff" && t.status === "done" && requireDoneApproval) {
        throw new PermissionError("Pemindahan task ke Selesai memerlukan persetujuan Ketua Tim atau Admin.");
      }
      if (t.status === "done") assertProofViaCompleteOp("todo");
      return;
    }

    case "task.update": {
      assertNotViewer();
      const prev = findTask(String(payload?.id || ""));
      if (!prev) return; // noop handled later
      const p = payload.patch || {};

      if (p.status !== undefined && p.status !== prev.status) {
        if (!["todo", "in_progress", "done"].includes(p.status)) {
          throw new Error("Status task tidak valid");
        }
        assertCanMoveTask(prev, p.status);
        if (p.status === "done") assertProofViaCompleteOp(prev.status);
      }

      if (hasAssignmentInput(p)) {
        const incomingIds = assigneeIdsFromInput(p) || [];
        for (const aid of incomingIds) {
          if (!isMemberId(aid)) {
            throw new PermissionError("Penanggung jawab (PIC) harus merupakan anggota grup ini.");
          }
        }
      }

      if (role === "staff") {
        const prevIds = taskAssigneeIds(prev);
        let assigneeChanged = false;
        if (hasAssignmentInput(p)) {
          const incoming = assigneeIdsFromInput(p) || [];
          const uniqueIncoming = [...new Set(incoming)];
          const uniquePrev = [...new Set(prevIds)];
          assigneeChanged =
            uniqueIncoming.length !== uniquePrev.length ||
            uniqueIncoming.some((id) => !uniquePrev.includes(id));
        }
        const metaChanged =
          (p.title !== undefined && p.title !== prev.title) ||
          (p.priority !== undefined && p.priority !== prev.priority) ||
          (p.deadline !== undefined && p.deadline !== prev.deadline) ||
          assigneeChanged;
        if (metaChanged) {
          throw new PermissionError(
            "Anggota Tim tidak dapat mengubah judul, prioritas, tenggat, atau PIC. Tulis usulan Anda di kolom komentar.",
          );
        }
        if (p.position !== undefined && p.position !== prev.position && hasTaskAssignee(prev) && !isTaskPic(prev, userId)) {
          throw new PermissionError("Anggota Tim tidak dapat mengubah urutan kartu task yang PIC-nya bukan diri sendiri.");
        }
        if (p.description !== undefined && p.description !== prev.description) {
          // v1.4.1: catatan (description) hanya boleh diubah Admin, Ketua Tim, atau pembuat task.
          if (!isTaskCreator(userId, prev)) {
            throw new PermissionError(
              "Catatan task hanya dapat diubah oleh Admin, Ketua Tim, atau pembuat task. Gunakan kolom komentar untuk memberi masukan.",
            );
          }
        }
      }
      return;
    }

    case "task.delete": {
      if (!canDeleteTask(role)) {
        throw new PermissionError("Anggota Tim tidak dapat menghapus task. Hubungi Ketua Tim atau Admin untuk membatalkan task.");
      }
      return;
    }

    case "task.move": {
      assertNotViewer();
      const prev = findTask(String(payload?.id || ""));
      if (!prev) return;
      const nextStatus = payload.status ?? prev.status;
      if (!["todo", "in_progress", "done"].includes(nextStatus)) {
        throw new Error("Status task tidak valid");
      }
      assertCanMoveTask(prev, nextStatus);
      if (nextStatus === "done") assertProofViaCompleteOp(prev.status);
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
            throw new Error("Status task tidak valid");
          }
          assertCanMoveTask(prev, nextStatus);
          if (nextStatus === "done") assertProofViaCompleteOp(prev.status);
          continue;
        }
        // Staff reordering inside a column must not drag-assign position changes onto cards PIC'd by someone else.
        if (role === "staff" && hasTaskAssignee(prev) && !isTaskPic(prev, userId)) {
          if (u.position !== undefined && u.position !== prev.position) {
            if (mainId && u.id === mainId) assertCanMoveTask(prev, nextStatus);
            else throw new PermissionError("Anggota Tim tidak dapat mengubah posisi kartu task yang PIC-nya bukan diri sendiri.");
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
        throw new PermissionError("Hanya Admin atau Ketua Tim yang dapat mengubah susunan kolom atau menggabungkan/menimpa papan.");
      }
      return;
    }

    case "task.complete": {
      assertNotViewer();
      const prev = findTask(String(payload?.id || ""));
      if (!prev) return;
      assertCanMoveTask(prev, "done");
      // Validates proof link/files & non-empty comment; throws Error (400) on bad proof.
      validateCompletionPayload(payload, requireProof);
      return;
    }

    case "task.claim": {
      assertNotViewer();
      const prev = findTask(String(payload?.id || payload?.taskId || ""));
      if (!prev) throw new Error("Task tidak ditemukan");
      if (hasTaskAssignee(prev)) {
        const names = Array.isArray(prev.assignees)
          ? prev.assignees.map((a) => a?.name).filter(Boolean).join(", ")
          : "";
        const who = names || prev.assigneeName || "anggota lain";
        throw new Error(`Task sudah diambil oleh ${who}.`);
      }
      if (prev.status === "done") {
        throw new Error("Task yang sudah selesai tidak dapat diambil.");
      }
      return;
    }

    case "comment.add": {
      // All group roles (including viewer) may write progress comments / feedback
      const clean = String(payload?.comment?.text ?? payload?.text ?? "").trim();
      if (!clean) throw new Error("Komentar tidak boleh kosong");
      if (clean.length > 1000) throw new Error("Komentar maksimal 1000 karakter");
      const taskId = String(payload?.taskId || "");
      if (!findTask(taskId)) throw new Error("Task tidak ditemukan");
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
