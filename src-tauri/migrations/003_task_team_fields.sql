ALTER TABLE tasks ADD COLUMN assignee_id TEXT;
ALTER TABLE tasks ADD COLUMN assignee_name TEXT;
ALTER TABLE tasks ADD COLUMN assignee_picture TEXT;
ALTER TABLE tasks ADD COLUMN created_by_id TEXT;
ALTER TABLE tasks ADD COLUMN comments_json TEXT NOT NULL DEFAULT '[]';
