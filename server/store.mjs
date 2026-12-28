import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function openDatabase(dbPath) {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      picture TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      viewer_code TEXT,
      require_done_approval INTEGER NOT NULL DEFAULT 0,
      require_done_proof INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS members (
      group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('owner', 'lead', 'staff', 'viewer')),
      joined_at TEXT NOT NULL,
      PRIMARY KEY (group_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_members_user ON members(user_id);

    CREATE TABLE IF NOT EXISTS boards (
      group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
      state_json TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      user_picture TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_group_time ON chat_messages(group_id, created_at);

    CREATE TABLE IF NOT EXISTS activities (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      action TEXT NOT NULL,
      summary TEXT NOT NULL,
      entity_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_activities_group_time ON activities(group_id, created_at);

    CREATE TABLE IF NOT EXISTS proof_files (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      task_id TEXT NOT NULL,
      name TEXT NOT NULL,
      mime TEXT NOT NULL DEFAULT 'application/octet-stream',
      size INTEGER NOT NULL,
      data BLOB NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_proof_files_group_task ON proof_files(group_id, task_id);
  `);

  // Migrate legacy databases created before v1.1.0:
  // - members.role CHECK previously only allowed ('owner', 'editor').
  //   Existing editors become 'lead' (Ketua Tim) so ongoing teams do not lose board access on upgrade.
  // - groups gains viewer_code and require_done_approval columns.
  const groupCols = db.prepare("PRAGMA table_info(groups)").all().map((c) => c.name);
  if (!groupCols.includes("viewer_code")) {
    db.exec("ALTER TABLE groups ADD COLUMN viewer_code TEXT");
  }
  if (!groupCols.includes("require_done_approval")) {
    db.exec("ALTER TABLE groups ADD COLUMN require_done_approval INTEGER NOT NULL DEFAULT 0");
  }
  if (!groupCols.includes("require_done_proof")) {
    db.exec("ALTER TABLE groups ADD COLUMN require_done_proof INTEGER NOT NULL DEFAULT 1");
  }
  // v1.6.0: group description shown in the chat panel (links, notes, etc.)
  if (!groupCols.includes("description")) {
    db.exec("ALTER TABLE groups ADD COLUMN description TEXT NOT NULL DEFAULT ''");
  }
  // v1.6.0: cloud personal boards — one per user, auto-provisioned, not joinable
  if (!groupCols.includes("kind")) {
    db.exec("ALTER TABLE groups ADD COLUMN kind TEXT NOT NULL DEFAULT 'team'");
  }

  const chatCols = db.prepare("PRAGMA table_info(chat_messages)").all().map((c) => c.name);
  if (!chatCols.includes("user_role")) {
    db.exec("ALTER TABLE chat_messages ADD COLUMN user_role TEXT");
  }
  // v1.6.0: optional attached image per chat message (stored in chat_images)
  if (!chatCols.includes("image_file_id")) {
    db.exec("ALTER TABLE chat_messages ADD COLUMN image_file_id TEXT");
  }
  if (!chatCols.includes("image_name")) {
    db.exec("ALTER TABLE chat_messages ADD COLUMN image_name TEXT");
  }
  // v1.7.0: generic chat attachments — one file (any type ≤2 MB) per message.
  // attachment_json = [{ id, name, mime, size }]; image_file_id/image_name are
  // still written for image attachments so old clients keep rendering them.
  if (!chatCols.includes("attachment_json")) {
    db.exec("ALTER TABLE chat_messages ADD COLUMN attachment_json TEXT NOT NULL DEFAULT '[]'");
  }
  // v1.8.0: reply-to + mentions. reply_json snapshots the quoted message
  // ({ id, userId, userName, text }) so replies survive original deletion;
  // mentions_json lists member userIds referenced as @Name in the text.
  if (!chatCols.includes("reply_to_id")) {
    db.exec("ALTER TABLE chat_messages ADD COLUMN reply_to_id TEXT");
  }
  if (!chatCols.includes("reply_json")) {
    db.exec("ALTER TABLE chat_messages ADD COLUMN reply_json TEXT");
  }
  if (!chatCols.includes("mentions_json")) {
    db.exec("ALTER TABLE chat_messages ADD COLUMN mentions_json TEXT NOT NULL DEFAULT '[]'");
  }

  // v1.7.0: chat_images becomes chat_files (generic attachments, any file type).
  // Renaming preserves every uploaded blob from v1.6.0.
  const tableNames = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all()
    .map((r) => String(r.name));
  if (tableNames.includes("chat_images") && !tableNames.includes("chat_files")) {
    db.exec("ALTER TABLE chat_images RENAME TO chat_files");
  }
  if (!tableNames.includes("chat_files") && !tableNames.includes("chat_images")) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS chat_files (
        id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        uploader_id TEXT NOT NULL,
        uploader_name TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL DEFAULT 'file',
        mime TEXT NOT NULL DEFAULT 'application/octet-stream',
        size INTEGER NOT NULL,
        data BLOB NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }
  db.exec("DROP INDEX IF EXISTS idx_chat_images_group");
  db.exec("CREATE INDEX IF NOT EXISTS idx_chat_files_group ON chat_files(group_id, created_at)");
  const chatFileCols = db.prepare("PRAGMA table_info(chat_files)").all().map((c) => c.name);
  if (!chatFileCols.includes("attached_message_id")) {
    db.exec("ALTER TABLE chat_files ADD COLUMN attached_message_id TEXT");
  }

  const memberTableSql =
    db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='members'").get()?.sql || "";
  if (memberTableSql.includes("'editor'")) {
    db.exec("PRAGMA foreign_keys = OFF;");
    try {
      db.exec("BEGIN");
      db.exec(`
        CREATE TABLE members_new (
          group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          role TEXT NOT NULL CHECK (role IN ('owner', 'lead', 'staff', 'viewer')),
          joined_at TEXT NOT NULL,
          PRIMARY KEY (group_id, user_id)
        );
        INSERT INTO members_new (group_id, user_id, role, joined_at)
          SELECT group_id, user_id,
            CASE WHEN role = 'editor' THEN 'lead' WHEN role = 'owner' THEN 'owner' ELSE 'staff' END,
            joined_at
          FROM members;
        DROP TABLE members;
        ALTER TABLE members_new RENAME TO members;
        CREATE INDEX IF NOT EXISTS idx_members_user ON members(user_id);
      `);
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    } finally {
      db.exec("PRAGMA foreign_keys = ON;");
    }
  }

  return db;
}
