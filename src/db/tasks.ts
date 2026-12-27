import { getDatabase } from "./client";
import type {
  ColumnId,
  CompletionFileRef,
  Priority,
  Task,
  TaskAssignee,
  TaskComment,
  TaskCompletionProof,
} from "@/types";
import { assigneeFields, normalizeTaskAssignees } from "@/lib/assignees";

interface TaskRow {
  id: string;
  title: string;
  description: string;
  status: string;
  priority: string;
  deadline: string | null;
  position: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  assignee_id: string | null;
  assignee_name: string | null;
  assignee_picture: string | null;
  created_by_id: string | null;
  comments_json: string | null;
  completion_proof_json?: string | null;
  assignees_json?: string | null;
  assignee_ids_json?: string | null;
  claimed_by_id?: string | null;
  claimed_by_name?: string | null;
  claimed_at?: string | null;
}

const TASK_COLUMNS =
  "id, title, description, status, priority, deadline, position, created_at, updated_at, completed_at, assignee_id, assignee_name, assignee_picture, created_by_id, comments_json, completion_proof_json, assignees_json, assignee_ids_json, claimed_by_id, claimed_by_name, claimed_at";
const TASK_SELECT_COLUMNS =
  TASK_COLUMNS.replace("assignees_json", "COALESCE(assignees_json, '[]') AS assignees_json")
    .replace("assignee_ids_json", "COALESCE(assignee_ids_json, '[]') AS assignee_ids_json");

function parseComments(raw: string | null | undefined): TaskComment[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TaskComment[]) : [];
  } catch {
    return [];
  }
}

function parseCompletionProof(raw: string | null | undefined): TaskCompletionProof | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && typeof parsed.comment === "string") {
      return parsed as TaskCompletionProof;
    }
    return null;
  } catch {
    return null;
  }
}

function parseAssigneeList(raw: string | null | undefined): TaskAssignee[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TaskAssignee[]) : [];
  } catch {
    return [];
  }
}

function mapRow(row: TaskRow): Task {
  const normalizedAssignees = normalizeTaskAssignees({
    assignees: parseAssigneeList(row.assignees_json),
    assigneeIds: parseJsonStringArray(row.assignee_ids_json),
    assigneeId: row.assignee_id || null,
    assigneeName: row.assignee_name || null,
    assigneePicture: row.assignee_picture || null,
  });
  const assignment = assigneeFields(normalizedAssignees);
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? "",
    status: (row.status as ColumnId) || "todo",
    priority: (["low", "medium", "high"].includes(row.priority) ? row.priority : "medium") as Priority,
    deadline: row.deadline || null,
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
    ...assignment,
    claimedById: row.claimed_by_id || null,
    claimedByName: row.claimed_by_name || null,
    claimedAt: row.claimed_at || null,
    createdById: row.created_by_id || null,
    comments: parseComments(row.comments_json),
    completionProof: parseCompletionProof(row.completion_proof_json),
  };
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export async function loadTasks(): Promise<Task[]> {
  const db = await getDatabase();
  // Clean up orphaned local proof blobs whose tasks were deleted (kept during session so Undo still works).
  await db
    .execute("DELETE FROM proof_files WHERE task_id NOT IN (SELECT id FROM tasks)")
    .catch(() => {});
  const rows = await db.select<TaskRow[]>(
    `SELECT ${TASK_SELECT_COLUMNS} FROM tasks ORDER BY position ASC`,
  );
  return rows.map(mapRow);
}

export async function insertTask(task: Task): Promise<void> {
  const db = await getDatabase();
  const assignment = assigneeFields(normalizeTaskAssignees(task));
  await db.execute(
    `INSERT INTO tasks (${TASK_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)`,
    [
      task.id,
      task.title,
      task.description,
      task.status,
      task.priority,
      task.deadline,
      task.position,
      task.createdAt,
      task.updatedAt,
      task.completedAt,
      assignment.assigneeId,
      assignment.assigneeName,
      assignment.assigneePicture,
      task.createdById ?? null,
      JSON.stringify(task.comments ?? []),
      task.completionProof ? JSON.stringify(task.completionProof) : null,
      JSON.stringify(assignment.assignees ?? []),
      JSON.stringify(assignment.assigneeIds ?? []),
      task.claimedById ?? null,
      task.claimedByName ?? null,
      task.claimedAt ?? null,
    ],
  );
}

export interface TaskRowPatch {
  title?: string;
  description?: string;
  status?: ColumnId;
  priority?: Priority;
  deadline?: string | null;
  position?: string;
  completedAt?: string | null;
  updatedAt: string;
  assignees?: TaskAssignee[];
  assigneeIds?: string[];
  assigneeId?: string | null;
  assigneeName?: string | null;
  assigneePicture?: string | null;
  claimedById?: string | null;
  claimedByName?: string | null;
  claimedAt?: string | null;
  comments?: TaskComment[];
  completionProof?: TaskCompletionProof | null;
}

export async function updateTaskRow(id: string, fields: TaskRowPatch): Promise<void> {
  const db = await getDatabase();
  const sets: string[] = [];
  const params: Array<string | null> = [];
  let i = 1;

  const add = (col: string, value: string | null | undefined) => {
    if (value === undefined) return;
    sets.push(`${col} = $${i++}`);
    params.push(value ?? null);
  };

  add("title", fields.title);
  add("description", fields.description);
  add("status", fields.status);
  add("priority", fields.priority);
  if (fields.deadline !== undefined) add("deadline", fields.deadline);
  add("position", fields.position);
  if (fields.completedAt !== undefined) add("completed_at", fields.completedAt);
  if (fields.assignees !== undefined) add("assignees_json", JSON.stringify(fields.assignees));
  if (fields.assigneeIds !== undefined) add("assignee_ids_json", JSON.stringify(fields.assigneeIds));
  if (fields.assigneeId !== undefined) add("assignee_id", fields.assigneeId);
  if (fields.assigneeName !== undefined) add("assignee_name", fields.assigneeName);
  if (fields.assigneePicture !== undefined) add("assignee_picture", fields.assigneePicture);
  if (fields.claimedById !== undefined) add("claimed_by_id", fields.claimedById);
  if (fields.claimedByName !== undefined) add("claimed_by_name", fields.claimedByName);
  if (fields.claimedAt !== undefined) add("claimed_at", fields.claimedAt);
  if (fields.comments !== undefined) add("comments_json", JSON.stringify(fields.comments));
  if (fields.completionProof !== undefined) {
    add("completion_proof_json", fields.completionProof ? JSON.stringify(fields.completionProof) : null);
  }
  add("updated_at", fields.updatedAt);

  if (sets.length === 0) return;
  params.push(id);
  await db.execute(`UPDATE tasks SET ${sets.join(", ")} WHERE id = $${i}`, params);
}

export async function deleteTaskRow(id: string): Promise<void> {
  const db = await getDatabase();
  // Keep proof_files blobs so Undo (restoreTask) can restore the task with working proof attachments.
  // Orphaned blobs are cleaned up on next startup in loadTasks().
  await db.execute("DELETE FROM tasks WHERE id = $1", [id]);
}

export interface IncomingLocalProofFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  dataBase64: string;
}

/** Persist local Personal-board proof file bytes into SQLite `proof_files`. */
export async function insertLocalProofFiles(
  taskId: string,
  files: ReadonlyArray<IncomingLocalProofFile>,
): Promise<CompletionFileRef[]> {
  const db = await getDatabase();
  const refs: CompletionFileRef[] = [];
  for (const f of files) {
    await db.execute(
      `INSERT INTO proof_files (id, task_id, name, mime, size, data_base64, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [f.id, taskId, f.name, f.mime || "application/octet-stream", f.size, f.dataBase64, new Date().toISOString()],
    );
    refs.push({ id: f.id, name: f.name, mime: f.mime || "application/octet-stream", size: f.size });
  }
  return refs;
}

export async function readLocalProofFileData(id: string): Promise<string | null> {
  const db = await getDatabase();
  const rows = await db.select<Array<{ data_base64: string }>>(
    "SELECT data_base64 FROM proof_files WHERE id = $1 LIMIT 1",
    [id],
  );
  return rows[0]?.data_base64 ?? null;
}
