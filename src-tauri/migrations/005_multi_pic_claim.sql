ALTER TABLE tasks ADD COLUMN assignees_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE tasks ADD COLUMN assignee_ids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE tasks ADD COLUMN claimed_by_id TEXT;
ALTER TABLE tasks ADD COLUMN claimed_by_name TEXT;
ALTER TABLE tasks ADD COLUMN claimed_at TEXT;
