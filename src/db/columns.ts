import { getDatabase } from "./client";
import { DEFAULT_COLUMN_TITLES, isColumnId } from "@/types";
import { sortByPosition } from "@/lib/ordering";
import type { Column, ColumnId } from "@/types";

interface ColumnRow {
  id: string;
  title: string;
  position: string;
}

export async function loadColumns(): Promise<Column[]> {
  const db = await getDatabase();
  const rows = await db.select<ColumnRow[]>("SELECT id, title, position FROM columns");
  const columns: Column[] = [];
  for (const row of rows) {
    if (isColumnId(row.id)) {
      columns.push({
        id: row.id,
        title: row.title || DEFAULT_COLUMN_TITLES[row.id],
        position: row.position,
      });
    }
  }
  return sortByPosition(columns);
}

export async function updateColumnTitle(id: ColumnId, title: string): Promise<void> {
  const db = await getDatabase();
  await db.execute("UPDATE columns SET title = $1 WHERE id = $2", [title, id]);
}

export async function updateColumnPosition(id: ColumnId, position: string): Promise<void> {
  const db = await getDatabase();
  await db.execute("UPDATE columns SET position = $1 WHERE id = $2", [position, id]);
}
