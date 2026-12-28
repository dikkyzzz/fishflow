import { create } from "zustand";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { toast } from "sonner";
import type {
  ActivityEntry,
  Column,
  ColumnId,
  CompletionFileRef,
  CreateTaskInput,
  Task,
  TaskComment,
  TaskCompletionProof,
  UpdateTaskInput,
} from "@/types";
import { DEFAULT_COLUMNS } from "@/types";
import { ensureSeedData, isWebRuntime } from "@/db/client";
import { loadColumns, updateColumnPosition, updateColumnTitle } from "@/db/columns";
import { deleteTaskRow, insertLocalProofFiles, insertTask, loadTasks, updateTaskRow } from "@/db/tasks";
import {
  clearLocalActivities,
  insertLocalActivity,
  loadLocalActivities,
} from "@/db/activity";
import { computeInsertionPosition, reorderColumns, sortByPosition } from "@/lib/ordering";
import { useSettingsStore } from "@/stores/settingsStore";
import { createId } from "@/lib/utils";
import { columnLabelById, t } from "@/i18n";
import {
  getCloudBoardMode,
  isCloudBoardActive,
  sendCloudBoardOp,
  sendCloudBoardOpSync,
} from "@/cloud/syncBridge";
import { describeCompletionProof, normalizeProofUrl, validateCompletionDraft } from "@/lib/completionProof";
import { findSessionMember, getSessionUser } from "@/lib/sessionContext";
import { assigneeFields, getTaskAssignees, normalizeTaskAssignees } from "@/lib/assignees";


interface TaskStoreState {
  tasks: Task[];
  columns: Column[];
  localLogs: ActivityEntry[];
  hydrated: boolean;
  loading: boolean;
  error: string | null;

  hydrate: () => Promise<void>;
  refresh: () => Promise<void>;
  createTask: (input: CreateTaskInput) => Promise<Task>;
  updateTask: (id: string, input: UpdateTaskInput) => Promise<void>;
  toggleTaskDone: (id: string) => Promise<void>;
  /** Complete a task into Done with mandatory proof (link and/or files) + result comment. Atomic per task. */
  completeTaskWithProof: (
    id: string,
    input: {
      linkUrl?: string | null;
      comment: string;
      files?: Array<{ name: string; mime: string; size: number; dataBase64: string }>;
      position?: string | null;
      requireAttachment?: boolean;
    },
  ) => Promise<{ ok: boolean; error?: string }>;
  addComment: (taskId: string, text: string) => Promise<boolean>;
  deleteComment: (taskId: string, commentId: string) => Promise<void>;
  /** Claim an unassigned cloud task atomically; first claimant wins and proof metadata is visible. */
  claimTask: (id: string) => Promise<{ ok: boolean; error?: string }>;
  deleteTask: (id: string) => Promise<Task | null>;
  restoreTask: (task: Task) => Promise<void>;

  moveTaskOptimistic: (
    taskId: string,
    targetStatus: ColumnId,
    targetIndexInOthers: number,
  ) => Task[];

  persistTaskChanges: (previousTasks: readonly Task[], mainTaskId?: string) => Promise<boolean>;
  rollbackTasks: (snapshot: Task[]) => void;

  moveColumn: (activeId: ColumnId, overId: ColumnId) => Promise<void>;
  renameColumn: (id: ColumnId, title: string) => Promise<void>;

  // Local activity log & direct local DB readers
  loadLocalLogs: () => Promise<void>;
  clearLocalLogs: () => Promise<void>;
  readLocalTasksDirect: () => Promise<Task[]>;
  readLocalColumnsDirect: () => Promise<Column[]>;
}

function orderTasksInStatus(tasks: readonly Task[], status: ColumnId): Task[] {
  return sortByPosition(tasks.filter((t) => t.status === status));
}

function getLocalActorName(): string {
  const cloudUser = getSessionUser();
  if (cloudUser?.name) return cloudUser.name;
  try {
    const raw = localStorage.getItem("taskflow.lastUserName");
    if (raw) return raw;
  } catch {
    // ignore
  }
  return t("group.you");
}

function resolveAssignees(
  assigneeIds: string[] | null | undefined,
): Pick<Task, "assignees" | "assigneeIds" | "assigneeId" | "assigneeName" | "assigneePicture"> {
  const ids = (assigneeIds || []).filter((id): id is string => typeof id === "string" && id.length > 0);
  if (ids.length === 0) return assigneeFields([]);
  const user = getSessionUser();
  const list = ids.map((id) => {
    const member = findSessionMember(id);
    const fallbackName = user?.id === id ? user.name : id;
    return {
      id,
      name: member?.name ?? fallbackName,
      picture: member?.picture ?? (user?.id === id ? user.picture : null) ?? null,
    };
  });
  return assigneeFields(normalizeTaskAssignees({ assignees: list }));
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

export const useTaskStore = create<TaskStoreState>((set, get) => {
  const logLocal = (action: string, summary: string, entityId?: string | null) => {
    void insertLocalActivity({
      userName: getLocalActorName(),
      action,
      summary,
      entityId: entityId ?? null,
    })
      .then((entry) => {
        set((s) => ({ localLogs: [entry, ...s.localLogs.filter((x) => x.id !== entry.id)].slice(0, 200) }));
      })
      .catch(() => {
        // Local log must never break the primary mutation flow
      });
  };

  return {
  tasks: [],
  columns: DEFAULT_COLUMNS,
  localLogs: [],
  hydrated: false,
  loading: false,
  error: null,

  hydrate: async () => {
    // If currently viewing a cloud group, do not overwrite in-memory cloud board with local SQLite
    if (isCloudBoardActive()) return;
    // Web runtime has no local SQLite: personal board is desktop-only. The web UI
    // never renders the personal board (login gate / cloud groups instead), but the
    // store still needs a valid hydrated state with the default columns.
    if (isWebRuntime()) {
      set({ tasks: [], columns: DEFAULT_COLUMNS, localLogs: [], hydrated: true, loading: false, error: null });
      return;
    }
    set({ loading: true, error: null });
    try {
      await ensureSeedData();
      const [tasks, columns] = await Promise.all([loadTasks(), loadColumns()]);
      set({
        tasks,
        columns: columns.length === 3 ? columns : DEFAULT_COLUMNS,
        hydrated: true,
        loading: false,
      });
      await get().loadLocalLogs();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({ loading: false, error: message });
      toast.error("Database", { description: message });
    }
  },

  refresh: async () => {
    if (isCloudBoardActive()) return;
    if (isWebRuntime()) return; // no local SQLite on the web
    try {
      const [tasks, columns] = await Promise.all([loadTasks(), loadColumns()]);
      set({
        tasks,
        columns: columns.length === 3 ? columns : DEFAULT_COLUMNS,
        error: null,
      });
    } catch (err) {
      toast.error("Database", {
        description: err instanceof Error ? err.message : String(err),
      });
    }
  },

  createTask: async (input) => {
    const title = input.title.trim();
    if (!title) throw new Error(t("taskForm.taskTitle"));

    const requestedStatus = input.status ?? "todo";
    const status: ColumnId = requestedStatus === "done" ? "todo" : requestedStatus;
    const siblings = orderTasksInStatus(get().tasks, status);
    const firstPos = siblings.length > 0 ? siblings[0].position : null;

    let position: string;
    try {
      position = generateKeyBetween(null, firstPos);
    } catch {
      position = generateNKeysBetween(null, null, 1)[0];
    }

    const now = new Date().toISOString();
    const requestedAssigneeIds =
      input.assigneeIds !== undefined
        ? input.assigneeIds
        : input.assigneeId
          ? [input.assigneeId]
          : [];
    const assignee = resolveAssignees(requestedAssigneeIds);
    const task: Task = {
      id: createId(),
      title,
      description: input.description?.trim() ?? "",
      status,
      priority: input.priority ?? "medium",
      deadline: input.deadline ?? null,
      position,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      ...assignee,
      claimedById: null,
      claimedByName: null,
      claimedAt: null,
      createdById: getSessionUser()?.id ?? null,
      comments: [],
    };

    set((s) => ({ tasks: [...s.tasks, task] }));

    if (isCloudBoardActive()) {
      await sendCloudBoardOp("task.create", { task });
      return task;
    }

    try {
      await insertTask(task);
      logLocal("task.created", t("activity.createdSummary", { title: task.title }), task.id);
      return task;
    } catch (err) {
      set((s) => ({ tasks: s.tasks.filter((t) => t.id !== task.id) }));
      toast.error(t("dialogs.newTask"), {
        description: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  },

  updateTask: async (id, input) => {
    const existing = get().tasks.find((t) => t.id === id);
    if (!existing) return;
    // Completing a task must always go through completeTaskWithProof (enforces proof + comment).
    if (input.status === "done" && existing.status !== "done") {
      useSettingsStore.getState().openCompleteTask(id);
      return;
    }

    const now = new Date().toISOString();
    const nextStatus = input.status ?? existing.status;
    const updated: Task = { ...existing, updatedAt: now };

    if (input.title !== undefined) {
      const trimmed = input.title.trim();
      if (!trimmed) throw new Error(t("taskForm.taskTitle"));
      updated.title = trimmed;
    }
    if (input.description !== undefined) updated.description = input.description.trim();
    if (input.priority !== undefined) updated.priority = input.priority;
    if (input.deadline !== undefined) updated.deadline = input.deadline;
    const nextAssigneeFields =
      input.assigneeIds !== undefined
        ? resolveAssignees(input.assigneeIds)
        : input.assigneeId !== undefined
          ? resolveAssignees(input.assigneeId ? [input.assigneeId] : [])
          : null;
    if (nextAssigneeFields) {
      Object.assign(updated, nextAssigneeFields);
      if ((nextAssigneeFields.assigneeIds ?? []).length === 0) {
        updated.claimedById = null;
        updated.claimedByName = null;
        updated.claimedAt = null;
      }
    }

    if (input.status !== undefined && input.status !== existing.status) {
      updated.status = input.status;
      updated.completedAt = nextStatus === "done" ? now : null;
      const targetList = orderTasksInStatus(
        get().tasks.filter((t) => t.id !== id),
        input.status,
      );
      const lastPos = targetList.length > 0 ? targetList[targetList.length - 1].position : null;
      updated.position = generateKeyBetween(lastPos, null);
    }

    set((s) => ({
      tasks: s.tasks.map((t) => (t.id === id ? updated : t)),
    }));

    if (isCloudBoardActive()) {
      const patch: Record<string, unknown> = {};
      if (updated.title !== existing.title) patch.title = updated.title;
      if (updated.description !== existing.description) patch.description = updated.description;
      if (updated.status !== existing.status) patch.status = updated.status;
      if (updated.priority !== existing.priority) patch.priority = updated.priority;
      if (updated.deadline !== existing.deadline) patch.deadline = updated.deadline;
      const prevAssigneeIds = getTaskAssignees(existing).map((a) => a.id);
      const nextAssigneeIds = getTaskAssignees(updated).map((a) => a.id);
      if (!sameIds(prevAssigneeIds, nextAssigneeIds)) {
        patch.assigneeIds = nextAssigneeIds;
        if (nextAssigneeIds.length === 0) {
          patch.claimedById = null;
          patch.claimedByName = null;
          patch.claimedAt = null;
        }
      }
      if (updated.position !== existing.position || updated.status !== existing.status) {
        patch.position = updated.position;
      }
      if (updated.completedAt !== existing.completedAt) patch.completedAt = updated.completedAt;
      if (Object.keys(patch).length > 0) {
        await sendCloudBoardOp("task.update", { id, patch });
      }
      return;
    }

    try {
      await updateTaskRow(id, {
        title: updated.title,
        description: updated.description,
        status: updated.status,
        priority: updated.priority,
        deadline: updated.deadline,
        position: updated.position,
        completedAt: updated.completedAt,
        updatedAt: updated.updatedAt,
        assignees: updated.assignees ?? [],
        assigneeIds: updated.assigneeIds ?? [],
        assigneeId: updated.assigneeId,
        assigneeName: updated.assigneeName,
        assigneePicture: updated.assigneePicture,
        claimedById: updated.claimedById ?? null,
        claimedByName: updated.claimedByName ?? null,
        claimedAt: updated.claimedAt ?? null,
      });

      if (existing.status !== updated.status) {
        logLocal(
          "task.moved",
          t("activity.movedSummary", {
            title: updated.title,
            from: columnLabelById(existing.status),
            to: columnLabelById(updated.status),
          }),
          id,
        );
      } else {
        logLocal("task.updated", t("activity.updatedSummary", { title: updated.title }), id);
      }
    } catch (err) {
      set((s) => ({
        tasks: s.tasks.map((t) => (t.id === id ? existing : t)),
      }));
      toast.error(t("dialogs.changesSaved"), {
        description: err instanceof Error ? err.message : String(err),
      });
    }
  },

  toggleTaskDone: async (id) => {
    const task = get().tasks.find((t) => t.id === id);
    if (!task) return;
    if (task.status !== "done") {
      useSettingsStore.getState().openCompleteTask(id);
      return;
    }
    await get().updateTask(id, { status: "todo" });
  },

  completeTaskWithProof: async (id, input) => {
    const existing = get().tasks.find((t) => t.id === id);
    if (!existing) return { ok: false, error: t("proof.taskNotFound") };

    const files = input.files ?? [];
    const requireAttachment = input.requireAttachment !== false;
    const linkUrl = input.linkUrl?.trim() ? normalizeProofUrl(input.linkUrl) : null;
    if (input.linkUrl?.trim() && !linkUrl) {
      return { ok: false, error: t("proof.proofLinkInvalid") };
    }

    if (!input.comment.trim()) {
      return { ok: false, error: t("proof.proofCommentRequired") };
    }
    if (requireAttachment && !linkUrl && files.length === 0) {
      return { ok: false, error: t("proof.proofRequired") };
    }
    const check = validateCompletionDraft({ linkUrl: input.linkUrl ?? "", comment: input.comment, files });
    if (!check.ok) {
      if (check.reasonKey === "proofRequired" && !requireAttachment) {
        // Attachment not required by group settings — comment is enough.
      } else {
        return { ok: false, error: t(`proof.${check.reasonKey ?? "proofRequired"}`) };
      }
    }

    const now = new Date().toISOString();
    const commentId = createId();
    const user = getSessionUser();

    // Compute destination position (preserve requested drop position, else append to end of Done)
    const siblingsDone = orderTasksInStatus(
      get().tasks.filter((t) => t.id !== id),
      "done",
    );
    const lastPos = siblingsDone.length > 0 ? siblingsDone[siblingsDone.length - 1].position : null;
    const position =
      input.position && typeof input.position === "string"
        ? input.position
        : existing.status === "done"
          ? existing.position
          : (() => {
              try {
                return generateKeyBetween(lastPos, null);
              } catch {
                return generateNKeysBetween(null, null, 1)[0];
              }
            })();

    const rollback = () => {
      set((s) => ({ tasks: s.tasks.map((t) => (t.id === id ? existing : t)) }));
    };

    if (isCloudBoardActive()) {
      // Cloud: send over synchronous HTTP so server validation & permission errors return directly.
      try {
        await sendCloudBoardOpSync("task.complete", {
          id,
          linkUrl: linkUrl || null,
          comment: input.comment.trim(),
          files: files.map((f) => ({ name: f.name, mime: f.mime, dataBase64: f.dataBase64 })),
          position,
          commentId,
        });
        return { ok: true };
      } catch (err) {
        rollback();
        const message = err instanceof Error ? err.message : String(err);
        toast.error(t("proof.completeFailedTitle"), { description: message });
        return { ok: false, error: message };
      }
    }

    // Personal local board: write file blobs to SQLite first, then update task row + comments atomically.
    let savedRefs: CompletionFileRef[] = [];
    try {
      if (files.length > 0) {
        savedRefs = await insertLocalProofFiles(
          id,
          files.map((f) => ({ id: createId(), name: f.name, mime: f.mime, size: f.size, dataBase64: f.dataBase64 })),
        );
      }
      const localUserId = user?.id ?? "local";
      const localUserName = getLocalActorName();
      const comment: TaskComment = {
        id: commentId,
        userId: localUserId,
        userName: localUserName,
        userPicture: user?.picture ?? "",
        text: input.comment.trim().slice(0, 1000),
        createdAt: now,
      };
      const completionProof: TaskCompletionProof = {
        url: linkUrl,
        files: savedRefs,
        comment: input.comment.trim().slice(0, 1000),
        completedById: localUserId,
        completedByName: localUserName,
        completedAt: now,
      };
      const updated: Task = {
        ...existing,
        status: "done",
        completedAt: now,
        position,
        completionProof,
        comments: [...(existing.comments || []), comment].slice(-200),
        updatedAt: now,
      };
      set((s) => ({ tasks: s.tasks.map((t) => (t.id === id ? updated : t)) }));
      await updateTaskRow(id, {
        status: updated.status,
        position: updated.position,
        completedAt: updated.completedAt,
        completionProof: updated.completionProof,
        comments: updated.comments,
        updatedAt: updated.updatedAt,
      });
      logLocal(
        "task.moved",
        existing.status === "done"
          ? t("proof.activityProofUpdated", { title: updated.title, proof: describeCompletionProof(completionProof) })
          : t("proof.activityCompleted", {
              title: updated.title,
              from: columnLabelById(existing.status),
              proof: describeCompletionProof(completionProof),
            }),
        id,
      );
      return { ok: true };
    } catch (err) {
      rollback();
      const message = err instanceof Error ? err.message : String(err);
      toast.error(t("proof.completeFailedTitle"), { description: message });
      return { ok: false, error: message };
    }
  },

  addComment: async (taskId, text) => {
    const clean = text.trim().slice(0, 1000);
    const task = get().tasks.find((t) => t.id === taskId);
    if (!clean || !task) return false;
    const now = new Date().toISOString();
    const user = getSessionUser();
    const comment: TaskComment = {
      id: createId(),
      userId: user?.id ?? "local",
      userName: user?.name ?? getLocalActorName(),
      userPicture: user?.picture ?? "",
      text: clean,
      createdAt: now,
    };
    const nextComments = [...(task.comments || []), comment];
    set((s) => ({
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, comments: nextComments, updatedAt: now } : t)),
    }));

    if (isCloudBoardActive()) {
      const ok = await sendCloudBoardOp("comment.add", { taskId, comment });
      if (!ok) {
        set((s) => ({
          tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, comments: task.comments || [] } : t)),
        }));
      }
      return ok;
    }

    try {
      await updateTaskRow(taskId, { comments: nextComments, updatedAt: now });
      logLocal("task.comment", `Menulis komentar di task "${task.title}"`, taskId);
      return true;
    } catch {
      set((s) => ({
        tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, comments: task.comments || [] } : t)),
      }));
      return false;
    }
  },

  claimTask: async (id) => {
    const task = get().tasks.find((t) => t.id === id);
    if (!task) return { ok: false, error: t("claim.taskNotFound") };
    if (getTaskAssignees(task).length > 0) return { ok: false, error: t("claim.alreadyClaimed") };
    if (!isCloudBoardActive()) return { ok: false, error: t("claim.cloudOnly") };
    const user = getSessionUser();
    if (!user) return { ok: false, error: t("claim.loginRequired") };
    try {
      await sendCloudBoardOpSync("task.claim", { id });
      const now = new Date().toISOString();
      const fields = resolveAssignees([user.id]);
      set((s) => ({
        tasks: s.tasks.map((t) =>
          t.id === id && getTaskAssignees(t).length === 0
            ? {
                ...t,
                ...fields,
                claimedById: user.id,
                claimedByName: user.name,
                claimedAt: now,
                updatedAt: now,
              }
            : t,
        ),
      }));
      toast.success(t("claim.successToast", { title: task.title }));
      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      toast.error(t("claim.failedTitle"), { description: message });
      // Pull the authoritative board so a lost claim race immediately shows the real assignee.
      try {
        const board = await getCloudBoardMode()?.fetchFullBoard();
        if (board && Array.isArray(board.tasks) && Array.isArray(board.columns)) {
          set({
            tasks: sortByPosition(board.tasks),
            columns: board.columns.length === 3 ? sortByPosition(board.columns) : get().columns,
          });
        }
      } catch {
        // keep current state
      }
      return { ok: false, error: message };
    }
  },

  deleteComment: async (taskId, commentId) => {
    const task = get().tasks.find((t) => t.id === taskId);
    if (!task) return;
    const nextComments = (task.comments || []).filter((c) => c.id !== commentId);
    const now = new Date().toISOString();
    set((s) => ({
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, comments: nextComments, updatedAt: now } : t)),
    }));
    if (isCloudBoardActive()) {
      await sendCloudBoardOp("comment.delete", { taskId, commentId });
      return;
    }
    await updateTaskRow(taskId, { comments: nextComments, updatedAt: now }).catch(() => {});
  },

  deleteTask: async (id) => {
    const target = get().tasks.find((t) => t.id === id);
    if (!target) return null;

    set((s) => ({ tasks: s.tasks.filter((t) => t.id !== id) }));

    if (isCloudBoardActive()) {
      await sendCloudBoardOp("task.delete", { id });
      return target;
    }

    try {
      await deleteTaskRow(id);
      logLocal("task.deleted", t("activity.deletedSummary", { title: target.title }), id);
      return target;
    } catch (err) {
      set((s) => ({ tasks: [...s.tasks, target] }));
      toast.error("Database", {
        description: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  },

  restoreTask: async (task) => {
    if (isCloudBoardActive()) {
      // Server task.delete removes proof file blobs and task.create enforces proof for Done.
      // Restore cloud Done tasks into todo so no completed card ever exists without verifiable proof.
      const restoredStatus: ColumnId = task.status === "done" ? "todo" : task.status;
      const restored: Task = {
        ...task,
        status: restoredStatus,
        completedAt: null,
        completionProof: null,
      };
      set((s) => ({ tasks: [...s.tasks.filter((t) => t.id !== restored.id), restored] }));
      await sendCloudBoardOp("task.create", { task: restored });
      return;
    }
    set((s) => ({ tasks: [...s.tasks.filter((t) => t.id !== task.id), task] }));
    try {
      await insertTask(task);
      logLocal("task.restored", t("activity.restoredSummary", { title: task.title }), task.id);
    } catch {
      await get().refresh();
    }
  },

  moveTaskOptimistic: (taskId, targetStatus, targetIndexInOthers) => {
    const previous = get().tasks;
    const active = previous.find((t) => t.id === taskId);
    if (!active) return previous;

    const othersInTarget = orderTasksInStatus(
      previous.filter((t) => t.id !== taskId),
      targetStatus,
    );
    const orderedOthersIds = othersInTarget.map((t) => t.id);

    const now = new Date().toISOString();
    const completedAt =
      targetStatus === "done"
        ? active.status === "done"
          ? active.completedAt ?? now
          : now
        : null;

    try {
      const newPos = computeInsertionPosition(
        new Map(previous.map((t) => [t.id, t])),
        orderedOthersIds,
        targetIndexInOthers,
      );
      const next = previous.map((t) =>
        t.id === taskId
          ? { ...t, status: targetStatus, position: newPos, completedAt }
          : t,
      );
      set({ tasks: next });
      return next;
    } catch {
      const keys = generateNKeysBetween(null, null, orderedOthersIds.length + 1);
      const orderedIds = [...orderedOthersIds];
      const insertAt = Math.max(0, Math.min(orderedIds.length, targetIndexInOthers));
      orderedIds.splice(insertAt, 0, taskId);

      const posForId = new Map<string, string>();
      orderedIds.forEach((id, idx) => posForId.set(id, keys[idx]));

      const next = previous.map((t) => {
        if (t.id === taskId) {
          return {
            ...t,
            status: targetStatus,
            position: posForId.get(taskId) ?? t.position,
            completedAt,
          };
        }
        if (t.status === targetStatus && posForId.has(t.id)) {
          return { ...t, position: posForId.get(t.id)! };
        }
        return t;
      });
      set({ tasks: next });
      return next;
    }
  },

  persistTaskChanges: async (previousTasks, mainTaskId) => {
    const prevMap = new Map(previousTasks.map((t) => [t.id, t]));
    // Gate: any transition into Done from outside must go through completeTaskWithProof (proof + comment).
    const unauthorizedDone = get().tasks.find((t) => {
      const p = prevMap.get(t.id);
      return p && p.status !== "done" && t.status === "done";
    });
    if (unauthorizedDone) {
      const id = mainTaskId && get().tasks.some((x) => x.id === mainTaskId) ? mainTaskId : unauthorizedDone.id;
      set({ tasks: [...previousTasks] });
      useSettingsStore.getState().openCompleteTask(id);
      return false;
    }
    const changed = get().tasks.filter((t) => {
      const p = prevMap.get(t.id);
      if (!p) return false;
      return (
        p.status !== t.status ||
        p.position !== t.position ||
        p.completedAt !== t.completedAt
      );
    });

    if (changed.length === 0) return true;

    const now = new Date().toISOString();

    if (isCloudBoardActive()) {
      const mainId = mainTaskId ?? changed[0].id;
      await sendCloudBoardOp("tasks.batchMove", {
        updates: changed.map((task) => ({
          id: task.id,
          status: task.status,
          position: task.position,
          completedAt: task.completedAt,
        })),
        main: { id: mainId },
      });
      // Apply fresh updatedAt locally for consistency
      const changedIds = new Set(changed.map((c) => c.id));
      set((s) => ({
        tasks: s.tasks.map((t) => (changedIds.has(t.id) ? { ...t, updatedAt: now } : t)),
      }));
      return true;
    }

    try {
      await Promise.all(
        changed.map((task) =>
          updateTaskRow(task.id, {
            status: task.status,
            position: task.position,
            completedAt: task.completedAt,
            updatedAt: now,
          }),
        ),
      );

      const focusTask =
        changed.find((c) => c.id === mainTaskId) ?? changed[0];
      const prevFocus = prevMap.get(focusTask.id);
      if (prevFocus) {
        if (prevFocus.status !== focusTask.status) {
          logLocal(
            "task.moved",
            t("activity.movedSummary", {
              title: focusTask.title,
              from: columnLabelById(prevFocus.status),
              to: columnLabelById(focusTask.status),
            }),
            focusTask.id,
          );
        } else {
          logLocal(
            "task.reordered",
            t("activity.reorderedSummary", { title: focusTask.title }),
            focusTask.id,
          );
        }
      }
      return true;
    } catch (err) {
      set({ tasks: [...previousTasks] });
      toast.error("Database", {
        description: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  },

  rollbackTasks: (snapshot) => {
    set({ tasks: [...snapshot] });
  },

  moveColumn: async (activeId, overId) => {
    const previous = get().columns;
    const reordered = reorderColumns(previous, activeId, overId);
    if (reordered.every((c, i) => c.id === previous[i]?.id && c.position === previous[i]?.position)) {
      return;
    }
    set({ columns: reordered });

    if (isCloudBoardActive()) {
      await sendCloudBoardOp("columns.update", { columns: reordered });
      return;
    }

    try {
      await Promise.all(reordered.map((c) => updateColumnPosition(c.id, c.position)));
      logLocal("column.moved", t("activity.movedColSummary"), activeId);
    } catch (err) {
      set({ columns: previous });
      toast.error("Database", {
        description: err instanceof Error ? err.message : String(err),
      });
    }
  },

  renameColumn: async (id, title) => {
    const previous = get().columns;
    const fallback = columnLabelById(id);
    const trimmed = title.trim() || fallback;
    const prevTitle = previous.find((c) => c.id === id)?.title ?? fallback;
    set({ columns: previous.map((c) => (c.id === id ? { ...c, title: trimmed } : c)) });

    if (isCloudBoardActive()) {
      await sendCloudBoardOp("columns.update", { columns: get().columns });
      return;
    }

    try {
      await updateColumnTitle(id, trimmed);
      if (prevTitle !== trimmed) {
        logLocal(
          "column.renamed",
          t("activity.renamedColSummary", { from: prevTitle, to: trimmed }),
          id,
        );
      }
    } catch (err) {
      set({ columns: previous });
      toast.error("Database", {
        description: err instanceof Error ? err.message : String(err),
      });
    }
  },

  loadLocalLogs: async () => {
    if (isWebRuntime()) {
      set({ localLogs: [] });
      return;
    }
    const logs = await loadLocalActivities(200);
    set({ localLogs: logs });
  },

  clearLocalLogs: async () => {
    if (isWebRuntime()) return;
    await clearLocalActivities();
    set({ localLogs: [] });
  },

  readLocalTasksDirect: async () => (isWebRuntime() ? [] : loadTasks()),
  readLocalColumnsDirect: async () => loadColumns(),
  };
});
