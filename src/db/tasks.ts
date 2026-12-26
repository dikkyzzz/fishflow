import { getDatabase } from "./client";
import type { ColumnId, Priority, Task } from "@/types";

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
  };
}

export async function loadTasks(): Promise<Task[]> {
  const db = await getDatabase();
  const rows = await db.select<TaskRow[]>(
    "SELECT id, title, description, status, priority, deadline, position, created_at, updated_at, completed_at FROM tasks ORDER BY position ASC",
  );
  return rows.map(mapRow);
}

export async function insertTask(task: Task): Promise<void> {
  const db = await getDatabase();
  await db.execute(
    `INSERT INTO tasks (id, title, description, status, priority, deadline, position, created_at, updated_at, completed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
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
    ],
  );
}

export async function updateTaskRow(
  id: string,
  fields: {
    title?: string;
    description?: string;
    status?: ColumnId;
    priority?: Priority;
    deadline?: string | null;
    position?: string;
    completedAt?: string | null;
    updatedAt: string;
  },
): Promise<void> {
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
  add("updated_at", fields.updatedAt);

  if (sets.length === 0) return;
  params.push(id);
  await db.execute(`UPDATE tasks SET ${sets.join(", ")} WHERE id = $${i}`, params);
}

export async function deleteTaskRow(id: string): Promise<void> {
  const db = await getDatabase();
  await db.execute("DELETE FROM tasks WHERE id = $1", [id]);
}
