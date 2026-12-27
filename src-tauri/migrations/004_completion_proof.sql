ALTER TABLE tasks ADD COLUMN completion_proof_json TEXT;
CREATE TABLE IF NOT EXISTS proof_files (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL DEFAULT 'application/octet-stream',
  size INTEGER NOT NULL,
  data_base64 TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_proof_files_task ON proof_files(task_id);
