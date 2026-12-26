import { getDatabase } from "./client";
import type { ActivityEntry } from "@/types";
import { createId } from "@/lib/utils";

interface ActivityRow {
  id: string;
  actor_name: string;
  action: string;
  summary: string;
  entity_id: string | null;
  created_at: string;
}

function mapRow(r: ActivityRow): ActivityEntry {
  return {
    id: r.id,
    groupId: "local-personal",
    userId: "local",
    userName: r.actor_name,
    action: r.action,
    summary: r.summary,
    entityId: r.entity_id,
    createdAt: r.created_at,
  };
}

export async function loadLocalActivities(limit = 200): Promise<ActivityEntry[]> {
  try {
    const db = await getDatabase();
    const rows = await db.select<ActivityRow[]>(
      "SELECT id, actor_name, action, summary, entity_id, created_at FROM activity_logs ORDER BY created_at DESC, rowid DESC LIMIT $1",
      [limit],
    );
    return rows.map(mapRow);
  } catch {
    // Table may not exist yet before migration runs
    return [];
  }
}

export async function insertLocalActivity(
  entry: Omit<ActivityEntry, "id" | "groupId" | "userId" | "createdAt"> & {
    id?: string;
    userId?: string;
    createdAt?: string;
  },
): Promise<ActivityEntry> {
  const full: ActivityEntry = {
    id: entry.id ?? createId(),
    groupId: "local-personal",
    userId: entry.userId || "local",
    userName: entry.userName || "Anda",
    action: entry.action,
    summary: entry.summary,
    entityId: entry.entityId ?? null,
    createdAt: entry.createdAt || new Date().toISOString(),
  };
  try {
    const db = await getDatabase();
    await db.execute(
      `INSERT INTO activity_logs (id, actor_name, action, summary, entity_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [full.id, full.userName, full.action, full.summary, full.entityId, full.createdAt],
    );
    // Bound table to latest 1000 entries
    await db.execute(
      `DELETE FROM activity_logs WHERE id NOT IN (
         SELECT id FROM activity_logs ORDER BY created_at DESC, rowid DESC LIMIT 1000
       )`,
    );
  } catch (err) {
    console.error("Failed to persist local activity log:", err);
  }
  return full;
}

export async function clearLocalActivities(): Promise<void> {
  const db = await getDatabase();
  await db.execute("DELETE FROM activity_logs");
}
