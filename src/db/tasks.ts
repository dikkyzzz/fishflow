import { getDatabase } from "./client";
import type { ColumnId, CompletionFileRef, Priority, Task, TaskComment, TaskCompletionProof } from "@/types";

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
}

const TASK_COLUMNS =
  "id, title, description, status, priority, deadline, position, created_at, updated_at, completed_at, assignee_id, assignee_name, assignee_picture, created_by_id, comments_json, completion_proof_json";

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

function mapRow(row: TaskRow): Task {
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
    assigneeId: row.assignee_id || null,
    assigneeName: row.assignee_name || null,
    assigneePicture: row.assignee_picture || null,
    createdById: row.created_by_id || null,
    comments: parseComments(row.comments_json),
    completionProof: parseCompletionProof(row.completion_proof_json),
  };
}

export async function loadTasks(): Promise<Task[]> {
  const db = await getDatabase();
  // Clean up orphaned local proof blobs whose tasks were deleted (kept during session so Undo still works).
  await db
    .execute("DELETE FROM proof_files WHERE task_id NOT IN (SELECT id FROM tasks)")
    .catch(() => {});
  const rows = await db.select<TaskRow[]>(
    `SELECT ${TASK_COLUMNS} FROM tasks ORDER BY position ASC`,
  );
  return rows.map(mapRow);
}

export async function insertTask(task: Task): Promise<void> {
  const db = await getDatabase();
  await db.execute(
    `INSERT INTO tasks (${TASK_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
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
      task.assigneeId ?? null,
      task.assigneeName ?? null,
      task.assigneePicture ?? null,
      task.createdById ?? null,
      JSON.stringify(task.comments ?? []),
      task.completionProof ? JSON.stringify(task.completionProof) : null,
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
  assigneeId?: string | null;
  assigneeName?: string | null;
  assigneePicture?: string | null;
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
  if (fields.assigneeId !== undefined) add("assignee_id", fields.assigneeId);
  if (fields.assigneeName !== undefined) add("assignee_name", fields.assigneeName);
  if (fields.assigneePicture !== undefined) add("assignee_picture", fields.assigneePicture);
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
