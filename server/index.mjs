import http from "node:http";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { openDatabase } from "./store.mjs";
import {
  PermissionError,
  assertBoardOpAllowed,
  canKickMember,
  canManageGroupWorkflow,
  canSetMemberRole,
  canViewMainCode,
  hasTaskAssignee,
  isProofRequired,
  normalizeRole,
  roleLabelId,
  taskAssigneeIds,
  validateCompletionPayload,
} from "./permissions.mjs";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no ambiguous O/0, I/1

function randomCode(len = 6) {
  const bytes = crypto.randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

export function normalizeCode(raw) {
  return String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function sha256Hex(s) {
  return crypto.createHash("sha256").update(s).digest("hex");
}

function nowIso() {
  return new Date().toISOString();
}

function uid() {
  return crypto.randomUUID();
}

function b64urlDecode(str) {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  return Buffer.from(str.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64");
}

// v1.6.0 chat attachments; v1.7.0 generalized to ANY file type ≤2 MB ("berkas").
// Files are stored server-side and referenced by id from chat messages; the
// served mime is derived from magic bytes (images) — the client-declared mime
// is never trusted for rendering.
const CHAT_FILE_MAX_BYTES = 2_000_000;

function sniffImageMime(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  const ascii = buf.subarray(0, 6).toString("latin1");
  if (ascii === "GIF87a" || ascii === "GIF89a") return "image/gif";
  if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") {
    return "image/webp";
  }
  return null;
}

/** Strip path separators / control characters so the name is safe in headers and UI. */
function sanitizeChatFileName(raw) {
  const name = String(raw || "")
    .replace(/[\\/\r\n\0]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return name || "file";
}

// Conservative mime-token check for the client-declared type (display only).
const SAFE_MIME_RE = /^[a-zA-Z0-9][a-zA-Z0-9!#$&^_.+-]{0,63}\/[a-zA-Z0-9][a-zA-Z0-9!#$&^_.+-]{0,63}$/;

export function createTaskFlowServer(options = {}) {
  const port = options.port ?? Number(process.env.PORT || 8787);
  const host = options.host ?? process.env.HOST ?? "0.0.0.0";
  const dbPath =
    options.dbPath ??
    process.env.TASKFLOW_SERVER_DB ??
    path.resolve(process.cwd(), "data", "taskflow-server.db");
  const googleClientId = options.googleClientId ?? process.env.GOOGLE_CLIENT_ID ?? "";
  // v1.5.0: second OAuth client for the web build (browser redirect flow). A
  // "Web application" client requires a client_secret at the token exchange,
  // which this trusted server holds — the web client itself stays secret-less.
  const googleWebClientId =
    options.googleWebClientId ?? process.env.GOOGLE_WEB_CLIENT_ID ?? "";
  const googleWebClientSecret =
    options.googleWebClientSecret ?? process.env.GOOGLE_WEB_CLIENT_SECRET ?? "";
  const googleAuthUrl =
    options.googleAuthUrl ?? process.env.GOOGLE_AUTH_URL ?? "https://oauth2.googleapis.com/token";
  const googleJwksUrl =
    options.googleJwksUrl ??
    process.env.GOOGLE_JWKS_URL ??
    "https://www.googleapis.com/oauth2/v3/certs";
  const allowDevLogin =
    options.allowDevLogin ?? process.env.TASKFLOW_ALLOW_DEV_LOGIN === "1";
  const trustProxyHeaders = options.trustProxyHeaders ?? process.env.TRUST_PROXY !== "0";
  const rateLimitConfig = {
    enabled: options.rateLimits?.enabled ?? process.env.TASKFLOW_DISABLE_RATE_LIMIT !== "1",
    auth: options.rateLimits?.auth ?? { max: 30, windowMs: 5 * 60 * 1000 },
    join: options.rateLimits?.join ?? { max: 25, windowMs: 5 * 60 * 1000 },
    httpWrite: options.rateLimits?.httpWrite ?? { max: 400, windowMs: 60 * 1000 },
    wsChat: options.rateLimits?.wsChat ?? { max: 30, windowMs: 10 * 1000 },
    wsOp: options.rateLimits?.wsOp ?? { max: 200, windowMs: 10 * 1000 },
    wsConnectPerIp: options.rateLimits?.wsConnectPerIp ?? { max: 60, windowMs: 60 * 1000 },
  };

  // Simple in-memory fixed-window rate limiter with periodic pruning
  const rateBuckets = new Map();
  const pruneTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of rateBuckets) {
      if (bucket.resetAt <= now) rateBuckets.delete(key);
    }
  }, 60_000);
  pruneTimer.unref?.();

  function hitRateLimit(bucketKey, rule) {
    if (!rateLimitConfig.enabled) return null;
    const now = Date.now();
    let bucket = rateBuckets.get(bucketKey);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + rule.windowMs };
      rateBuckets.set(bucketKey, bucket);
    }
    bucket.count += 1;
    if (bucket.count > rule.max) {
      return Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    }
    return null;
  }

  function clientIpFromReq(req) {
    if (trustProxyHeaders) {
      const cfIp = req.headers["cf-connecting-ip"];
      if (typeof cfIp === "string" && cfIp.trim()) return cfIp.trim();
      const xff = req.headers["x-forwarded-for"];
      if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
    }
    return req.socket?.remoteAddress || "unknown";
  }

  const db = openDatabase(dbPath);

  // JWKS cache for offline-free RS256 verification
  let jwksCache = { keys: new Map(), fetchedAt: 0 };

  async function getJwk(kid) {
    const now = Date.now();
    if (jwksCache.keys.has(kid) && now - jwksCache.fetchedAt < 60 * 60 * 1000) {
      return jwksCache.keys.get(kid);
    }
    const res = await fetch(googleJwksUrl, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Gagal mengambil kunci publik Google (HTTP ${res.status})`);
    const body = await res.json();
    const keys = new Map();
    for (const k of body.keys || []) {
      if (k.kid) keys.set(k.kid, k);
    }
    jwksCache = { keys, fetchedAt: now };
    return keys.get(kid);
  }

  async function verifyGoogleIdToken(idToken, clientIdOverride = "") {
    const parts = String(idToken || "").split(".");
    if (parts.length !== 3) throw new Error("Format token Google tidak valid");
    const [h, p, s] = parts;
    const header = JSON.parse(b64urlDecode(h).toString("utf8"));
    const payload = JSON.parse(b64urlDecode(p).toString("utf8"));

    if (header.alg !== "RS256") throw new Error("Algoritma token harus RS256");
    const jwk = await getJwk(header.kid);
    if (!jwk) throw new Error("Kunci publik untuk token Google tidak ditemukan");

    const pubKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
    const validSig = crypto.verify(
      "RSA-SHA256",
      Buffer.from(`${h}.${p}`),
      pubKey,
      b64urlDecode(s),
    );
    if (!validSig) throw new Error("Tanda tangan token Google tidak valid");

    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp <= nowSec) throw new Error("Sesi token Google telah kedaluwarsa");
    if (!["https://accounts.google.com", "accounts.google.com"].includes(payload.iss)) {
      throw new Error("Penerbit (issuer) token bukan Google");
    }
    // Accept tokens issued to any of the configured OAuth clients (desktop
    // GOOGLE_CLIENT_ID and/or web GOOGLE_WEB_CLIENT_ID), or the client the
    // caller declared when the server has none configured (self-host mode).
    const allowedClientIds = [googleClientId, googleWebClientId, clientIdOverride].filter(Boolean);
    if (allowedClientIds.length === 0) {
      throw new Error("GOOGLE_CLIENT_ID belum dikonfigurasi di server maupun di aplikasi");
    }
    const audOk = Array.isArray(payload.aud)
      ? payload.aud.some((a) => allowedClientIds.includes(a))
      : allowedClientIds.includes(payload.aud);
    if (!audOk) throw new Error("Token Google tidak sesuai dengan OAuth Client ID aplikasi ini");
    if (payload.email_verified === false) throw new Error("Email Google belum diverifikasi");
    if (!payload.sub) throw new Error("Token Google tidak memiliki subjek pengguna");

    return {
      sub: payload.sub,
      email: payload.email || "",
      name: payload.name || payload.email?.split("@")[0] || "Pengguna",
      picture: payload.picture || "",
    };
  }

  function upsertUser(info) {
    const existing = db.prepare("SELECT * FROM users WHERE id = ? OR email = ?").get(info.sub, info.email);
    const id = existing ? existing.id : info.sub;
    const ts = nowIso();
    db.prepare(
      `INSERT INTO users (id, email, name, picture, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET email=excluded.email, name=excluded.name, picture=excluded.picture, updated_at=excluded.updated_at`,
    ).run(id, info.email, info.name, info.picture || "", existing ? existing.created_at : ts, ts);
    return getUserById(id);
  }

  function getUserById(id) {
    const row = db.prepare("SELECT id, email, name, picture, created_at FROM users WHERE id = ?").get(id);
    if (!row) return null;
    return { id: row.id, email: row.email, name: row.name, picture: row.picture, createdAt: row.created_at };
  }

  function createSession(userId) {
    const token = crypto.randomBytes(32).toString("base64url");
    const expiresAt = Date.now() + 30 * 24 * 3600 * 1000;
    db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
      sha256Hex(token),
      userId,
      expiresAt,
    );
    return token;
  }

  function userFromToken(token) {
    if (!token) return null;
    const row = db
      .prepare("SELECT user_id, expires_at FROM sessions WHERE token_hash = ?")
      .get(sha256Hex(token));
    if (!row) return null;
    if (row.expires_at < Date.now()) {
      db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256Hex(token));
      return null;
    }
    return getUserById(row.user_id);
  }

  // ---- Group helpers ----
  function getRole(groupId, userId) {
    if (!groupId || !userId) return null;
    const row = db
      .prepare("SELECT role FROM members WHERE group_id = ? AND user_id = ?")
      .get(groupId, userId);
    return row ? normalizeRole(row.role) : null;
  }

  function getGroupRow(groupId) {
    return db.prepare("SELECT * FROM groups WHERE id = ?").get(groupId);
  }

  // v1.7.0: attachments of a chat message row. New rows carry attachment_json;
  // legacy v1.6.0 rows only have image_file_id (always a sniffed image).
  function parseChatAttachments(m) {
    try {
      const arr = JSON.parse(m.attachment_json || "[]");
      if (Array.isArray(arr)) {
        const clean = arr.filter((a) => a && a.id);
        if (clean.length) return clean;
      }
    } catch {
      // fall through to the legacy column
    }
    if (m.image_file_id) {
      return [{ id: m.image_file_id, name: m.image_name || "image", mime: "image/png", size: 0 }];
    }
    return [];
  }

  // v1.8.0: quoted-message snapshot of a chat message row (may be null).
  function parseChatReply(m) {
    if (!m.reply_to_id || !m.reply_json) return null;
    try {
      const snap = JSON.parse(m.reply_json);
      if (snap && snap.id) {
        return { id: String(snap.id), userId: String(snap.userId || ""), userName: String(snap.userName || ""), text: String(snap.text || "") };
      }
    } catch {
      // corrupt snapshot → treat as no reply
    }
    return null;
  }

  // v1.8.0: mentioned member userIds of a chat message row.
  function parseChatMentions(m) {
    try {
      const arr = JSON.parse(m.mentions_json || "[]");
      if (Array.isArray(arr)) return arr.filter((x) => typeof x === "string").slice(0, 10);
    } catch {
      // ignore
    }
    return [];
  }

  // v1.6.0: every user owns exactly one cloud personal board (kind = "personal").
  // Auto-provisioned on login and lazily on GET /groups for existing users.
  // Personal boards are not joinable, have hidden codes, and proof/approval off.
  function ensurePersonalGroup(user) {
    const existing = db
      .prepare(
        `SELECT g.id FROM groups g JOIN members m ON m.group_id = g.id
         WHERE g.kind = 'personal' AND m.user_id = ? LIMIT 1`,
      )
      .get(user.id);
    if (existing) return getGroupRow(existing.id);
    const id = uid();
    const code = generateUniqueGroupCode();
    const ts = nowIso();
    db.prepare(
      `INSERT INTO groups (id, code, name, kind, created_by, created_at, updated_at, revision, require_done_approval, require_done_proof)
       VALUES (?, ?, 'Personal', 'personal', ?, ?, ?, 1, 0, 0)`,
    ).run(id, code, user.id, ts, ts);
    db.prepare("INSERT INTO members (group_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").run(
      id,
      user.id,
      ts,
    );
    const defaultColumns = [
      { id: "todo", title: "To Do", position: "a0" },
      { id: "in_progress", title: "In Progress", position: "a1" },
      { id: "done", title: "Done", position: "a2" },
    ];
    setBoardState(id, defaultColumns, [], 1);
    return getGroupRow(id);
  }

  function getUserBrief(userId) {
    if (!userId) return null;
    return db.prepare("SELECT id, name, picture FROM users WHERE id = ?").get(userId) || null;
  }

  function isMemberId(groupId, userId) {
    return Boolean(getRole(groupId, userId));
  }

  function getMembers(groupId) {
    return db
      .prepare(
        `SELECT m.user_id AS id, u.name, u.email, u.picture, m.role, m.joined_at
         FROM members m JOIN users u ON u.id = m.user_id
         WHERE m.group_id = ?
         ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'lead' THEN 1 WHEN 'staff' THEN 2 ELSE 3 END, m.joined_at ASC`,
      )
      .all(groupId)
      .map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        picture: r.picture,
        role: normalizeRole(r.role) || "staff",
        joinedAt: r.joined_at,
        online: isUserOnline(r.id),
      }));
  }

  function ensureViewerCode(row) {
    if (row.viewer_code) return row.viewer_code;
    const code = generateUniqueGroupCode();
    db.prepare("UPDATE groups SET viewer_code = ? WHERE id = ?").run(code, row.id);
    return code;
  }

  function serializeGroup(row, role) {
    const canonicalRole = normalizeRole(role);
    const viewerCode = row ? ensureViewerCode(row) : null;
    const countRow = db.prepare("SELECT COUNT(*) AS c FROM members WHERE group_id = ?").get(row.id);
    const members = getMembers(row.id);
    return {
      id: row.id,
      // v1.6.0: personal boards never expose invite codes
      code: row.kind === "personal" ? null : canViewMainCode(canonicalRole) ? row.code : null,
      viewerCode: row.kind === "personal" ? null : canViewMainCode(canonicalRole) ? viewerCode : null,
      name: row.name,
      kind: row.kind === "personal" ? "personal" : "team",
      role: canonicalRole,
      memberCount: countRow?.c ?? members.length,
      createdAt: row.created_at,
      members,
      onlineUserIds: members.filter((m) => m.online).map((m) => m.id),
      requireDoneApproval: Boolean(row.require_done_approval),
      requireDoneProof: isProofRequired(row),
      description: row.description || "",
    };
  }

  function broadcastGroupMeta(groupId) {
    const row = getGroupRow(groupId);
    if (!row) return;
    const members = getMembers(groupId);
    // Never include invite codes in broadcasts — each client fetches its own role-scoped group record.
    broadcastToGroup(groupId, {
      type: "group-updated",
      group: {
        id: groupId,
        name: row.name,
        kind: row.kind === "personal" ? "personal" : "team",
        memberCount: members.length,
        members,
        requireDoneApproval: Boolean(row.require_done_approval),
        requireDoneProof: isProofRequired(row),
        description: row.description || "",
      },
    });
  }

  function generateUniqueGroupCode() {
    let code = randomCode();
    while (db.prepare("SELECT id FROM groups WHERE code = ? OR viewer_code = ?").get(code, code)) {
      code = randomCode();
    }
    return code;
  }

  function clearAssigneeForDepartedMember(groupId, departedUserId) {
    const board = getBoardState(groupId);
    const hasAssigned = board.tasks.some((t) => taskAssigneeIds(t).includes(departedUserId));
    if (!hasAssigned) return;
    const nextTasks = board.tasks.map((t) => {
      const ids = taskAssigneeIds(t);
      if (!ids.includes(departedUserId)) return t;
      const remainingIds = ids.filter((id) => id !== departedUserId);
      const remaining = remainingIds.map((id) => {
        const u = getUserBrief(id);
        return { id, name: u?.name || id, picture: u?.picture || "" };
      });
      const first = remaining[0] || null;
      const next = {
        ...t,
        assignees: remaining,
        assigneeIds: remaining.map((a) => a.id),
        assigneeId: first?.id ?? null,
        assigneeName: first?.name ?? null,
        assigneePicture: first?.picture ?? null,
        updatedAt: nowIso(),
      };
      if (next.claimedById === departedUserId || remaining.length === 0) {
        next.claimedById = null;
        next.claimedByName = null;
        next.claimedAt = null;
      }
      return next;
    });
    setBoardState(groupId, board.columns, nextTasks, board.revision + 1);
    broadcastToGroup(groupId, {
      type: "board-snapshot",
      groupId,
      board: { columns: board.columns, tasks: nextTasks, revision: board.revision + 1 },
    });
  }


  function logActivity(groupId, user, action, summary, entityId = null) {
    const entry = {
      id: uid(),
      groupId,
      userId: user?.id || "system",
      userName: user?.name || "Sistem",
      action,
      summary,
      entityId,
      createdAt: nowIso(),
    };
    db.prepare(
      `INSERT INTO activities (id, group_id, user_id, user_name, action, summary, entity_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(entry.id, entry.groupId, entry.userId, entry.userName, entry.action, entry.summary, entry.entityId, entry.createdAt);

    // Keep last 1000 activity entries per group bounded
    db.prepare(
      `DELETE FROM activities WHERE group_id = ? AND id NOT IN (
         SELECT id FROM activities WHERE group_id = ? ORDER BY created_at DESC LIMIT 1000
       )`,
    ).run(groupId, groupId);

    broadcastToGroup(groupId, { type: "activity-added", entry });
    return entry;
  }

  function getBoardState(groupId) {
    const row = db.prepare("SELECT state_json, revision FROM boards WHERE group_id = ?").get(groupId);
    if (!row) return { columns: [], tasks: [], revision: 0 };
    const parsed = JSON.parse(row.state_json);
    return { columns: parsed.columns || [], tasks: parsed.tasks || [], revision: row.revision };
  }

  function setBoardState(groupId, columns, tasks, nextRevision) {
    const ts = nowIso();
    db.prepare(
      `INSERT INTO boards (group_id, state_json, revision, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(group_id) DO UPDATE SET state_json=excluded.state_json, revision=excluded.revision, updated_at=excluded.updated_at`,
    ).run(groupId, JSON.stringify({ columns, tasks }), nextRevision, ts);
  }

  const STATUS_LABELS_ID = {
    todo: "Belum Dikerjakan",
    in_progress: "Sedang Dikerjakan",
    done: "Selesai",
  };
  const PRIORITY_LABELS_ID = {
    low: "Rendah",
    medium: "Sedang",
    high: "Tinggi",
  };
  const statusLabelId = (s) => STATUS_LABELS_ID[s] || s;
  const priorityLabelId = (p) => PRIORITY_LABELS_ID[p] || p;

  // ---- Activity summary templates (canonical Indonesian; actor identity is server-verified) ----
  function applyBoardOp(groupId, user, op, rawPayload, actorRole) {
    const payload = rawPayload || {};
    const group = getGroupRow(groupId);
    const role = actorRole || getRole(groupId, user.id);
    if (!role) throw new PermissionError("Anda bukan anggota grup ini");

    const board = getBoardState(groupId);
    // Enforce permissions before touching state (throws PermissionError -> 403)
    assertBoardOpAllowed({
      role,
      userId: user.id,
      board,
      group,
      op,
      payload,
      isMemberId: (uidValue) => isMemberId(groupId, uidValue),
    });

    let columns = board.columns;
    let tasks = board.tasks;
    let summary = "Memperbarui papan";
    let entityId = payload.id || payload.taskId || null;
    let effectivePayload = payload;
    const nextRev = board.revision + 1;

    const touchTask = (t) => ({ ...t, updatedAt: nowIso() });
    const rawAssigneeIds = (obj) => {
      let ids = [];
      if (Array.isArray(obj?.assignees)) {
        ids = obj.assignees.map((a) => (typeof a === "string" ? a : a?.id));
      } else if (Array.isArray(obj?.assigneeIds)) {
        ids = obj.assigneeIds;
      } else if (obj?.assigneeId) {
        ids = [obj.assigneeId];
      }
      const unique = [];
      for (const id of ids) {
        if (typeof id === "string" && id && !unique.includes(id)) unique.push(id);
      }
      return unique;
    };
    const resolveAssignees = (ids) => {
      const assignees = [];
      for (const id of ids || []) {
        const u = getUserBrief(String(id));
        if (!u || !isMemberId(groupId, u.id)) {
          throw new PermissionError("Penanggung jawab (PIC) harus merupakan anggota grup ini.");
        }
        assignees.push({ id: u.id, name: u.name, picture: u.picture || "" });
      }
      const first = assignees[0] || null;
      return {
        assignees,
        assigneeIds: assignees.map((a) => a.id),
        assigneeId: first?.id ?? null,
        assigneeName: first?.name ?? null,
        assigneePicture: first?.picture ?? null,
      };
    };
    const hasAssignmentKeys = (obj) =>
      Boolean(obj) &&
      (Object.prototype.hasOwnProperty.call(obj, "assignees") ||
        Object.prototype.hasOwnProperty.call(obj, "assigneeIds") ||
        Object.prototype.hasOwnProperty.call(obj, "assigneeId"));
    const normalizeComments = (raw) => {
      if (!Array.isArray(raw)) return [];
      return raw.slice(-200).map((c) => {
        const authorId = c && typeof c.userId === "string" ? c.userId : "";
        const author = getUserBrief(authorId);
        return {
          id: String(c?.id || uid()),
          userId: author ? author.id : user.id,
          userName: author ? author.name : user.name,
          userPicture: author ? author.picture || "" : user.picture || "",
          text: String(c?.text || "").slice(0, 1000),
          createdAt: c?.createdAt || nowIso(),
        };
      });
    };
    const normalizeIncomingTask = (t, actor) => {
      const now = nowIso();
      const assignees = rawAssigneeIds(t)
        .filter((id) => isMemberId(groupId, id))
        .map((id) => {
          const u = getUserBrief(id);
          return { id, name: u?.name || id, picture: u?.picture || "" };
        });
      const first = assignees[0] || null;
      const assignee = {
        assignees,
        assigneeIds: assignees.map((a) => a.id),
        assigneeId: first?.id ?? null,
        assigneeName: first?.name ?? null,
        assigneePicture: first?.picture ?? null,
      };
      const claimedById = t.claimedById && isMemberId(groupId, t.claimedById) ? String(t.claimedById) : null;
      const claimer = claimedById ? getUserBrief(claimedById) : null;
      return {
        id: String(t.id),
        title: String(t.title || "Task").slice(0, 300),
        description: String(t.description ?? "").slice(0, 20_000),
        status: ["todo", "in_progress", "done"].includes(t.status) ? t.status : "todo",
        priority: ["low", "medium", "high"].includes(t.priority) ? t.priority : "medium",
        deadline: t.deadline ? String(t.deadline).slice(0, 30) : null,
        position: String(t.position || "a0"),
        createdAt: t.createdAt || now,
        updatedAt: now,
        completedAt: t.status === "done" ? t.completedAt || now : null,
        ...assignee,
        claimedById: assignees.length > 0 && claimedById ? claimedById : null,
        claimedByName: assignees.length > 0 && claimedById ? claimer?.name || String(t.claimedByName || "") : null,
        claimedAt: assignees.length > 0 && claimedById ? String(t.claimedAt || now) : null,
        createdById: isMemberId(groupId, t.createdById) ? t.createdById : actor.id,
        comments: normalizeComments(t.comments),
        completionProof:
          t.status === "done" && t.completionProof && typeof t.completionProof === "object"
            ? {
                url: t.completionProof.url ? String(t.completionProof.url).slice(0, 2048) : null,
                files: Array.isArray(t.completionProof.files)
                  ? t.completionProof.files.slice(0, 3).map((f) => ({
                      id: String(f?.id || ""),
                      name: String(f?.name || "bukti").slice(0, 180),
                      mime: String(f?.mime || "application/octet-stream").slice(0, 100),
                      size: Number(f?.size) || 0,
                    }))
                  : [],
                comment: String(t.completionProof.comment || "").slice(0, 1000),
                completedById: t.completionProof.completedById ? String(t.completionProof.completedById) : actor.id,
                completedByName: t.completionProof.completedByName ? String(t.completionProof.completedByName).slice(0, 120) : actor.name,
                completedAt: t.completionProof.completedAt || now,
              }
            : null,
      };
    };

    switch (op) {
      case "task.create": {
        const t = payload.task;
        if (!t || !t.id || !t.title) throw new Error("Data task tidak lengkap");
        if (tasks.some((x) => x.id === t.id)) {
          return { state: { columns, tasks, revision: board.revision }, noop: true };
        }
        const now = nowIso();
        const assignee = resolveAssignees(rawAssigneeIds(t));
        const cleanTask = {
          id: String(t.id),
          title: String(t.title).trim().slice(0, 300),
          description: String(t.description ?? "").slice(0, 20_000),
          status: ["todo", "in_progress", "done"].includes(t.status) ? t.status : "todo",
          priority: ["low", "medium", "high"].includes(t.priority) ? t.priority : "medium",
          deadline: t.deadline ? String(t.deadline).slice(0, 30) : null,
          position: String(t.position || "a0"),
          createdAt: now,
          updatedAt: now,
          completedAt: t.status === "done" ? now : null,
          ...assignee,
          claimedById: null,
          claimedByName: null,
          claimedAt: null,
          createdById: user.id,
          comments: [],
          completionProof: null,
        };
        tasks = [...tasks, cleanTask];
        effectivePayload = { task: cleanTask };
        const assigneeLabel = assignee.assignees.map((a) => a.name).join(", ");
        summary = `Menambahkan task "${cleanTask.title}"${assigneeLabel ? ` untuk ${assigneeLabel}` : ""}`;
        entityId = cleanTask.id;
        break;
      }
      case "task.update": {
        const idx = tasks.findIndex((x) => x.id === payload.id);
        if (idx === -1) return { state: { columns, tasks, revision: board.revision }, noop: true };
        const prev = tasks[idx];
        const p = payload.patch || {};
        const allowedKeys = [
          "title",
          "description",
          "status",
          "priority",
          "deadline",
          "position",
          "completedAt",
          "assignees",
          "assigneeIds",
          "assigneeId",
        ];
        const safePatch = {};
        for (const k of allowedKeys) {
          if (Object.prototype.hasOwnProperty.call(p, k)) safePatch[k] = p[k];
        }
        if (safePatch.title !== undefined) safePatch.title = String(safePatch.title).slice(0, 300);
        if (safePatch.description !== undefined) safePatch.description = String(safePatch.description).slice(0, 20_000);
        if (safePatch.priority !== undefined && !["low", "medium", "high"].includes(safePatch.priority)) {
          delete safePatch.priority;
        }
        if (safePatch.status !== undefined && !["todo", "in_progress", "done"].includes(safePatch.status)) {
          delete safePatch.status;
        }
        const prevAssigneeIds = taskAssigneeIds(prev);
        const assignmentChanging = hasAssignmentKeys(p);
        if (assignmentChanging) {
          const resolved = resolveAssignees(rawAssigneeIds(p));
          // Drop raw client assignment keys, then store only validated server-resolved fields.
          delete safePatch.assignees;
          delete safePatch.assigneeIds;
          delete safePatch.assigneeId;
          Object.assign(safePatch, resolved);
          if (resolved.assignees.length === 0) {
            safePatch.claimedById = null;
            safePatch.claimedByName = null;
            safePatch.claimedAt = null;
          }
        }
        if (safePatch.status !== undefined && safePatch.status !== prev.status && safePatch.completedAt === undefined) {
          safePatch.completedAt = safePatch.status === "done" ? nowIso() : null;
        }
        const updated = touchTask({ ...prev, ...safePatch, id: prev.id, comments: prev.comments || [] });
        tasks = tasks.map((t, i) => (i === idx ? updated : t));
        effectivePayload = { id: prev.id, patch: safePatch };
        const changes = [];
        if (safePatch.title && safePatch.title !== prev.title) changes.push(`judul menjadi "${safePatch.title}"`);
        if (safePatch.priority && safePatch.priority !== prev.priority) changes.push(`prioritas menjadi ${priorityLabelId(safePatch.priority)}`);
        if (safePatch.status && safePatch.status !== prev.status) changes.push(`status: ${statusLabelId(prev.status)} → ${statusLabelId(safePatch.status)}`);
        if (safePatch.deadline !== undefined && safePatch.deadline !== prev.deadline) {
          changes.push(safePatch.deadline ? `tenggat → ${safePatch.deadline}` : "menghapus tenggat");
        }
        if (assignmentChanging) {
          const nextIds = taskAssigneeIds(updated);
          const idsChanged =
            nextIds.length !== prevAssigneeIds.length || nextIds.some((id) => !prevAssigneeIds.includes(id));
          if (idsChanged) {
            const names = (updated.assignees || []).map((a) => a.name).filter(Boolean);
            changes.push(names.length ? `PIC → ${names.join(", ")}` : "PIC dikosongkan");
          }
        }
        if (safePatch.description !== undefined && safePatch.description !== prev.description) changes.push("catatan diperbarui");
        summary = changes.length
          ? `Mengubah task "${updated.title}" (${changes.join(", ")})`
          : `Memperbarui task "${updated.title}"`;
        entityId = updated.id;
        break;
      }
      case "task.complete": {
        const idx = tasks.findIndex((x) => x.id === payload.id);
        if (idx === -1) return { state: { columns, tasks, revision: board.revision }, noop: true };
        const prev = tasks[idx];
        const requestedCommentId = payload.commentId;
        const commentId =
          typeof requestedCommentId === "string" && requestedCommentId.length >= 4 && requestedCommentId.length <= 80
            ? requestedCommentId
            : uid();
        const existingComment = (prev.comments || []).find((c) => c.id === commentId);
        if (existingComment && prev.status === "done" && prev.completionProof) {
          return { state: { columns, tasks, revision: board.revision }, noop: true };
        }
        const validated = validateCompletionPayload(payload, isProofRequired(group));
        const now = nowIso();
        const fileRefs = [];
        for (const f of validated.files) {
          const fileId = uid();
          db.prepare(
            `INSERT INTO proof_files (id, group_id, task_id, name, mime, size, data, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(fileId, groupId, prev.id, f.name, f.mime, f.size, f.data, now);
          fileRefs.push({ id: fileId, name: f.name, mime: f.mime, size: f.size });
        }
        const comment = {
          id: commentId,
          userId: user.id,
          userName: user.name,
          userPicture: user.picture || "",
          text: validated.comment,
          createdAt: now,
        };
        const position =
          typeof payload.position === "string" && payload.position.length > 0 && payload.position.length <= 64
            ? payload.position
            : prev.position;
        const completionProof = {
          url: validated.linkUrl,
          files: fileRefs,
          comment: validated.comment,
          completedById: user.id,
          completedByName: user.name,
          completedAt: now,
        };
        // Remove superseded proof file blobs when proof is replaced on an already-done task
        if (Array.isArray(prev.completionProof?.files) && prev.completionProof.files.length > 0) {
          const delStmt = db.prepare("DELETE FROM proof_files WHERE group_id = ? AND task_id = ? AND id = ?");
          for (const oldF of prev.completionProof.files) {
            if (oldF?.id && !fileRefs.some((nf) => nf.id === oldF.id)) {
              delStmt.run(groupId, prev.id, String(oldF.id));
            }
          }
        }
        const updated = {
          ...touchTask(prev),
          status: "done",
          completedAt: now,
          position,
          completionProof,
          comments: [...(prev.comments || []), comment].slice(-200),
        };
        tasks = tasks.map((t, i) => (i === idx ? updated : t));
        effectivePayload = {
          id: prev.id,
          status: "done",
          position,
          completedAt: now,
          completionProof,
          comment,
        };
        const proofParts = [];
        if (completionProof.url) proofParts.push("link bukti");
        if (fileRefs.length === 1) proofParts.push(`file "${fileRefs[0].name}"`);
        else if (fileRefs.length > 1) proofParts.push(`${fileRefs.length} file bukti`);
        const proofDesc = proofParts.join(" + ") || "bukti";
        summary =
          prev.status === "done"
            ? `Memperbarui bukti penyelesaian "${prev.title}" dengan ${proofDesc}`
            : `Menyelesaikan "${prev.title}" dengan ${proofDesc}`;
        entityId = prev.id;
        break;
      }

      case "task.claim": {
        const idx = tasks.findIndex((x) => x.id === payload.id);
        if (idx === -1) throw new Error("Task tidak ditemukan");
        const prev = tasks[idx];
        if (hasTaskAssignee(prev)) {
          const who = (prev.assignees || []).map((a) => a.name).filter(Boolean).join(", ") || prev.assigneeName || "anggota lain";
          throw new Error(`Task sudah diambil oleh ${who}.`);
        }
        const now = nowIso();
        const assignees = [{ id: user.id, name: user.name, picture: user.picture || "" }];
        const claimPatch = {
          assignees,
          assigneeIds: [user.id],
          assigneeId: user.id,
          assigneeName: user.name,
          assigneePicture: user.picture || "",
          claimedById: user.id,
          claimedByName: user.name,
          claimedAt: now,
        };
        const updated = touchTask({ ...prev, ...claimPatch });
        tasks = tasks.map((t, i) => (i === idx ? updated : t));
        effectivePayload = { id: prev.id, ...claimPatch };
        summary = `Mengambil task "${prev.title}"`;
        entityId = prev.id;
        break;
      }
      case "task.delete": {
        const target = tasks.find((t) => t.id === payload.id);
        tasks = tasks.filter((t) => t.id !== payload.id);
        db.prepare("DELETE FROM proof_files WHERE group_id = ? AND task_id = ?").run(groupId, String(payload.id));
        summary = `Menghapus task "${target?.title || payload.id}"`;
        entityId = payload.id;
        break;
      }
      case "task.move": {
        const idx = tasks.findIndex((t) => t.id === payload.id);
        if (idx === -1) return { state: { columns, tasks, revision: board.revision }, noop: true };
        const prev = tasks[idx];
        const next = touchTask({
          ...prev,
          status: payload.status ?? prev.status,
          position: payload.position ?? prev.position,
          completedAt: payload.completedAt !== undefined ? payload.completedAt : prev.completedAt,
        });
        tasks = tasks.map((t, i) => (i === idx ? next : t));
        if (prev.status !== next.status) {
          summary = `Memindahkan "${next.title}" dari ${statusLabelId(prev.status)} ke ${statusLabelId(next.status)}`;
        } else {
          summary = `Mengurutkan ulang posisi "${next.title}"`;
        }
        entityId = next.id;
        break;
      }
      case "tasks.batchMove": {
        const updates = Array.isArray(payload.updates) ? payload.updates : [];
        if (updates.length === 0) return { state: { columns, tasks, revision: board.revision }, noop: true };
        const updateMap = new Map(updates.map((u) => [u.id, u]));
        const beforeById = new Map(tasks.map((t) => [t.id, t]));
        tasks = tasks.map((t) => {
          const u = updateMap.get(t.id);
          if (!u) return t;
          return touchTask({
            ...t,
            status: u.status ?? t.status,
            position: u.position ?? t.position,
            completedAt: u.completedAt !== undefined ? u.completedAt : t.completedAt,
          });
        });
        const main = payload.main || {};
        const mainBefore = main.id ? beforeById.get(main.id) : null;
        if (main.id && mainBefore) {
          const after = tasks.find((t) => t.id === main.id) || mainBefore;
          entityId = main.id;
          if (mainBefore.status !== after.status) {
            summary = `Memindahkan "${after.title}" dari ${statusLabelId(mainBefore.status)} ke ${statusLabelId(after.status)}`;
          } else {
            summary = `Mengurutkan ulang posisi "${after.title}"`;
          }
        } else {
          summary = `Memperbarui posisi ${updates.length} task`;
        }
        break;
      }
      case "tasks.rebalance": {
        const updates = new Map((payload.updates || []).map((u) => [u.id, u.position]));
        tasks = tasks.map((t) => (updates.has(t.id) ? touchTask({ ...t, position: updates.get(t.id) }) : t));
        summary = `Menyesuaikan urutan posisi task`;
        break;
      }
      case "columns.update": {
        columns = payload.columns;
        const prevTitles = new Map(board.columns.map((c) => [c.id, c.title]));
        const renamed = (columns || []).find((c) => prevTitles.has(c.id) && prevTitles.get(c.id) !== c.title);
        if (renamed) {
          summary = `Mengganti nama kolom "${prevTitles.get(renamed.id)}" menjadi "${renamed.title}"`;
        } else {
          summary = `Mengubah susunan kolom papan`;
        }
        break;
      }
      case "board.merge": {
        // Merge tasks & columns by id without duplicating existing ones.
        // Only owner/lead pass assertBoardOpAllowed above. Never trust client summary or comment authors.
        const incomingTasks = Array.isArray(payload.tasks) ? payload.tasks : [];
        const existingIds = new Set(tasks.map((t) => t.id));
        const cleanIncoming = [];
        for (const t of incomingTasks) {
          if (!t || !t.id || existingIds.has(t.id)) continue;
          existingIds.add(t.id);
          cleanIncoming.push(normalizeIncomingTask(t, user));
        }
        const addedCount = cleanIncoming.length;
        tasks = [...tasks, ...cleanIncoming];
        const incomingCols = Array.isArray(payload.columns) ? payload.columns : [];
        const colMap = new Map(columns.map((c) => [c.id, c]));
        for (const c of incomingCols) {
          if (c && ["todo", "in_progress", "done"].includes(c.id) && !colMap.has(c.id)) {
            colMap.set(c.id, { id: c.id, title: String(c.title || c.id), position: String(c.position || "a0") });
          }
        }
        columns = [...colMap.values()];
        effectivePayload = { columns, tasks };
        summary = `Menggabungkan ${addedCount} task ke dalam papan grup`;
        break;
      }
      case "board.snapshot": {
        const incomingTasks = Array.isArray(payload.tasks) ? payload.tasks : [];
        tasks = incomingTasks.filter((t) => t && t.id).map((t) => normalizeIncomingTask(t, user));
        columns = (Array.isArray(payload.columns) ? payload.columns : [])
          .filter((c) => c && ["todo", "in_progress", "done"].includes(c.id))
          .map((c, i) => ({ id: c.id, title: String(c.title || c.id), position: String(c.position || `a${i}`) }));
        effectivePayload = { columns, tasks };
        summary = `Menyinkronkan ulang isi papan (${tasks.length} task)`;
        break;
      }
      case "comment.add": {
        const idx = tasks.findIndex((x) => x.id === payload.taskId);
        if (idx === -1) return { state: { columns, tasks, revision: board.revision }, noop: true };
        const prev = tasks[idx];
        const cleanText = String(payload.comment?.text ?? payload.text ?? "").trim().slice(0, 1000);
        const requestedId = payload.comment?.id;
        const commentId =
          typeof requestedId === "string" && requestedId.length >= 4 && requestedId.length <= 80
            ? requestedId
            : uid();
        const existing = (prev.comments || []).find((c) => c.id === commentId);
        if (existing) return { state: { columns, tasks, revision: board.revision }, noop: true };
        const comment = {
          id: commentId,
          userId: user.id,
          userName: user.name,
          userPicture: user.picture || "",
          text: cleanText,
          createdAt: nowIso(),
        };
        const updated = {
          ...touchTask(prev),
          comments: [...(prev.comments || []), comment].slice(-200),
        };
        tasks = tasks.map((t, i) => (i === idx ? updated : t));
        effectivePayload = { taskId: prev.id, comment };
        summary = `Menulis komentar di task "${prev.title}": "${cleanText.slice(0, 60)}${cleanText.length > 60 ? "…" : ""}"`;
        entityId = prev.id;
        break;
      }
      case "comment.delete": {
        const idx = tasks.findIndex((x) => x.id === payload.taskId);
        if (idx === -1) return { state: { columns, tasks, revision: board.revision }, noop: true };
        const prev = tasks[idx];
        const beforeLen = (prev.comments || []).length;
        const nextComments = (prev.comments || []).filter((c) => c.id !== payload.commentId);
        if (nextComments.length === beforeLen) {
          return { state: { columns, tasks, revision: board.revision }, noop: true };
        }
        const updated = touchTask({ ...prev, comments: nextComments });
        tasks = tasks.map((t, i) => (i === idx ? updated : t));
        summary = `Menghapus komentar di task "${prev.title}"`;
        entityId = prev.id;
        break;
      }
      default:
        throw new Error(`Operasi tidak dikenali: ${op}`);
    }

    setBoardState(groupId, columns, tasks, nextRev);
    return {
      state: { columns, tasks, revision: nextRev },
      noop: false,
      summary,
      entityId,
      effectivePayload,
    };
  }

  // ---- Presence & WebSocket broadcast ----
  const onlineSockets = new Map(); // userId -> Set<WebSocket>
  let closed = false;

  function isUserOnline(userId) {
    if (closed) return false;
    const s = onlineSockets.get(userId);
    return Boolean(s && s.size > 0);
  }

  function sendJson(ws, obj) {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(obj));
    }
  }

  function broadcastToGroup(groupId, message, exceptWs = null) {
    const payload = JSON.stringify(message);
    for (const [userId, sockets] of onlineSockets.entries()) {
      void userId;
      for (const ws of sockets) {
        if (ws === exceptWs || ws.readyState !== 1) continue;
        if (ws.subscriptions?.has(groupId)) {
          ws.send(payload);
        }
      }
    }
  }

  function broadcastPresence(groupId) {
    const members = getMembers(groupId);
    const onlineIds = members.filter((m) => m.online).map((m) => m.id);
    // Only push presence to sockets of users who are currently members
    const memberIds = new Set(members.map((m) => m.id));
    for (const [userId, sockets] of onlineSockets.entries()) {
      if (!memberIds.has(userId)) continue;
      for (const ws of sockets) {
        if (ws.readyState === 1 && ws.subscriptions?.has(groupId)) {
          sendJson(ws, { type: "presence", groupId, onlineUserIds: onlineIds, members });
        }
      }
    }
  }

  function unsubscribeUserSockets(userId, groupId) {
    const sockets = onlineSockets.get(userId);
    if (!sockets) return;
    for (const ws of sockets) {
      ws.subscriptions?.delete(groupId);
    }
  }

  function unsubscribeAllFromGroup(groupId) {
    for (const sockets of onlineSockets.values()) {
      for (const ws of sockets) {
        ws.subscriptions?.delete(groupId);
      }
    }
  }

  // ---- HTTP helpers ----
  function sendHttp(res, status, body, extraHeaders = {}) {
    const text = status === 204 ? "" : JSON.stringify(body);
    const headers = {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
      ...extraHeaders,
    };
    if (status === 204) delete headers["Content-Type"];
    res.writeHead(status, headers);
    res.end(text);
  }

  function rateLimitHttp(req, res, scope, rule, keySuffix = "") {
    const ip = clientIpFromReq(req);
    const retryAfter = hitRateLimit(`${scope}:${ip}${keySuffix ? ":" + keySuffix : ""}`, rule);
    if (retryAfter !== null) {
      sendHttp(
        res,
        429,
        { error: "Terlalu banyak permintaan. Silakan coba lagi beberapa saat lagi.", retryAfter },
        { "Retry-After": String(retryAfter) },
      );
      return false;
    }
    return true;
  }

  async function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      let data = "";
      let size = 0;
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) {
          reject(new Error("Payload terlalu besar"));
          req.destroy();
          return;
        }
        data += chunk;
      });
      req.on("end", () => {
        if (!data) return resolve({});
        try {
          resolve(JSON.parse(data));
        } catch {
          reject(new Error("Format JSON tidak valid"));
        }
      });
      req.on("error", reject);
    });
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

  const httpServer = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      const pathname = url.pathname.replace(/\/+$/, "") || "/";
      const method = req.method || "GET";

      if (method === "OPTIONS") return sendHttp(res, 204, {});

      // Public endpoints
      if (method === "GET" && pathname === "/health") {
        return sendHttp(res, 200, { ok: true, service: "fishflow-cloud", version: "1.8.0", time: nowIso() });
      }
      if (method === "GET" && pathname === "/config") {
        return sendHttp(res, 200, {
          googleClientId: googleClientId || "",
          googleWebClientId: googleWebClientId || "",
          oauthConfigured: Boolean(googleClientId || googleWebClientId),
        });
      }

      if (method === "POST" && pathname === "/auth/google") {
        if (!rateLimitHttp(req, res, "auth", rateLimitConfig.auth)) return;
        const body = await readJsonBody(req);
        let idToken = body.idToken;
        const requestedClientId = String(body.clientId || "").trim();
        // The app always knows which OAuth client issued its code — prefer it,
        // then fall back to the desktop client, then the web client.
        const effectiveClientId = requestedClientId || googleClientId || googleWebClientId;

        if (!idToken && body.code && body.codeVerifier) {
          if (!effectiveClientId) {
            return sendHttp(res, 400, { error: "Google OAuth Client ID belum diisi di server atau aplikasi" });
          }
          // Pick the client_secret matching the client that owns the code
          let clientSecret = options.googleClientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? "";
          if (googleWebClientId && requestedClientId === googleWebClientId) {
            clientSecret = googleWebClientSecret || clientSecret;
          }
          const params = new URLSearchParams({
            code: body.code,
            client_id: effectiveClientId,
            redirect_uri: body.redirectUri,
            grant_type: "authorization_code",
            code_verifier: body.codeVerifier,
          });
          if (clientSecret) params.set("client_secret", clientSecret);
          const tokenRes = await fetch(googleAuthUrl, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: params.toString(),
            signal: AbortSignal.timeout(15_000),
          });
          if (!tokenRes.ok) {
            const errText = await tokenRes.text();
            return sendHttp(res, 401, { error: `Penukaran kode OAuth Google gagal: ${errText.slice(0, 240)}` });
          }
          const tokenJson = await tokenRes.json();
          idToken = tokenJson.id_token;
        }

        if (!idToken) {
          return sendHttp(res, 400, { error: "Token Google (idToken) atau kode OAuth wajib disertakan" });
        }

        const info = await verifyGoogleIdToken(idToken, requestedClientId);
        const user = upsertUser(info);
        ensurePersonalGroup(user);
        const token = createSession(user.id);
        return sendHttp(res, 200, { token, user });
      }

      if (method === "POST" && pathname === "/auth/dev-login" && allowDevLogin) {
        if (!rateLimitHttp(req, res, "auth", rateLimitConfig.auth)) return;
        // Only enabled when explicitly opted in for local automated testing
        const body = await readJsonBody(req);
        const email = String(body.email || "").trim().toLowerCase();
        if (!email || !email.includes("@")) return sendHttp(res, 400, { error: "Email tidak valid" });
        const sub = "dev-" + sha256Hex(email).slice(0, 20);
        const user = upsertUser({ sub, email, name: body.name || email.split("@")[0], picture: "" });
        ensurePersonalGroup(user);
        const token = createSession(user.id);
        return sendHttp(res, 200, { token, user, dev: true });
      }

      // Authenticated endpoints
      const authHeader = req.headers.authorization || "";
      const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
      const user = userFromToken(bearer);
      if (!user) {
        return sendHttp(res, 401, { error: "Sesi tidak valid atau telah berakhir. Silakan login kembali." });
      }

      if ((pathname === "/groups/join" || pathname === "/groups/invite-preview") && method === "POST") {
        if (!rateLimitHttp(req, res, "join", rateLimitConfig.join, user.id)) return;
      }
      if (pathname === "/groups/invite-preview" && method === "POST") {
        const body = await readJsonBody(req);
        const code = normalizeCode(body.code);
        if (!code || code.length < 4) return sendHttp(res, 400, { error: "Kode undangan tidak valid" });
        const row = db.prepare("SELECT * FROM groups WHERE code = ? OR viewer_code = ?").get(code, code);
        if (!row || row.kind === "personal") return sendHttp(res, 404, { error: "Kode undangan tidak ditemukan atau sudah diganti" });
        const existingRole = getRole(row.id, user.id);
        const isViewerCode = Boolean(row.viewer_code) && code === row.viewer_code;
        const countRow = db.prepare("SELECT COUNT(*) AS c FROM members WHERE group_id = ?").get(row.id);
        return sendHttp(res, 200, {
          preview: {
            groupId: row.id,
            name: row.name,
            memberCount: countRow?.c ?? 0,
            roleIfJoining: existingRole || (isViewerCode ? "viewer" : "staff"),
            kind: isViewerCode ? "viewer" : "main",
          },
          alreadyMember: Boolean(existingRole),
          currentRole: existingRole || null,
        });
      }
      if (pathname.startsWith("/groups") && method !== "GET" && method !== "OPTIONS") {
        if (!rateLimitHttp(req, res, "http-write", rateLimitConfig.httpWrite, user.id)) return;
      }

      if (method === "GET" && pathname === "/auth/me") {
        return sendHttp(res, 200, { user });
      }
      if (method === "POST" && pathname === "/auth/logout") {
        if (bearer) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256Hex(bearer));
        return sendHttp(res, 200, { ok: true });
      }

      if (method === "GET" && pathname === "/groups") {
        // v1.6.0: lazily provision the cloud personal board for pre-existing users
        ensurePersonalGroup(user);
        const rows = db
          .prepare(
            `SELECT g.*, m.role FROM groups g JOIN members m ON m.group_id = g.id WHERE m.user_id = ? ORDER BY g.created_at ASC`,
          )
          .all(user.id);
        return sendHttp(res, 200, { groups: rows.map((r) => serializeGroup(r, r.role)) });
      }

      if (method === "POST" && pathname === "/groups") {
        const body = await readJsonBody(req);
        const name = String(body.name || "").trim().slice(0, 60);
        if (!name) return sendHttp(res, 400, { error: "Nama grup wajib diisi" });

        const code = generateUniqueGroupCode();
        const viewerCode = generateUniqueGroupCode();

        const groupId = uid();
        const ts = nowIso();
        db.prepare(
          "INSERT INTO groups (id, code, viewer_code, name, created_by, created_at, updated_at, revision) VALUES (?, ?, ?, ?, ?, ?, ?, 1)",
        ).run(groupId, code, viewerCode, name, user.id, ts, ts);
        db.prepare("INSERT INTO members (group_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").run(
          groupId,
          user.id,
          ts,
        );

        const defaultColumns = [
          { id: "todo", title: "To Do", position: "a0" },
          { id: "in_progress", title: "In Progress", position: "a1" },
          { id: "done", title: "Done", position: "a2" },
        ];
        const columns =
          Array.isArray(body.columns) && body.columns.length === 3 ? body.columns : defaultColumns;
        setBoardState(groupId, columns, [], 1);

        logActivity(groupId, user, "group.created", `Membuat grup "${name}"`);
        return sendHttp(res, 201, { group: serializeGroup(getGroupRow(groupId), "owner") });
      }

      if (method === "POST" && pathname === "/groups/join") {
        const body = await readJsonBody(req);
        const code = normalizeCode(body.code);
        if (!code) return sendHttp(res, 400, { error: "Kode undangan wajib diisi" });
        let row = db.prepare("SELECT * FROM groups WHERE code = ? OR viewer_code = ?").get(code, code);
        if (row && row.kind === "personal") row = null; // v1.6.0: personal boards are not joinable
        if (row && !row.viewer_code) {
          ensureViewerCode(row);
          row = getGroupRow(row.id);
        }
        if (!row) return sendHttp(res, 404, { error: `Grup dengan kode "${code}" tidak ditemukan` });

        const already = getRole(row.id, user.id);
        if (!already) {
          // Code identifies whether user joins as staff (main code) or viewer (viewer-only code)
          const isViewerCode = Boolean(row.viewer_code) && code === row.viewer_code;
          const joinRole = isViewerCode ? "viewer" : "staff";
          db.prepare("INSERT INTO members (group_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)").run(
            row.id,
            user.id,
            joinRole,
            nowIso(),
          );
          logActivity(row.id, user, "member.joined", `Bergabung ke grup sebagai ${roleLabelId(joinRole)}`);
        }
        broadcastPresence(row.id);
        return sendHttp(res, 200, { group: serializeGroup(row, getRole(row.id, user.id)), joined: !already });
      }

      // /groups/:id/... routes
      const groupMatch = pathname.match(/^\/groups\/([^/]+)(?:\/(.*))?$/);
      if (groupMatch) {
        const groupId = groupMatch[1];
        const subPath = groupMatch[2] || "";
        const group = getGroupRow(groupId);
        if (!group) return sendHttp(res, 404, { error: "Grup tidak ditemukan" });
        const role = getRole(groupId, user.id);

        // Public (via invite code lookup) — only via /groups/by-code/:code handled below
        if (!role) return sendHttp(res, 403, { error: "Anda bukan anggota grup ini" });

        if (method === "GET" && subPath === "") {
          return sendHttp(res, 200, { group: serializeGroup(group, role) });
        }
        if (method === "GET" && subPath === "board") {
          return sendHttp(res, 200, getBoardState(groupId));
        }
        if (method === "POST" && subPath === "ops") {
          const body = await readJsonBody(req);
          const op = String(body.op || "");
          const payload = body.payload || {};
          try {
            const resOp = applyBoardOp(groupId, user, op, payload, role);
            if (!resOp.noop) {
              logActivity(groupId, user, `board.${op}`, resOp.summary, resOp.entityId);
              broadcastToGroup(groupId, {
                type: "board-op",
                groupId,
                op,
                payload: resOp.effectivePayload || payload,
                actor: { id: user.id, name: user.name },
                clientMutationId: body.clientMutationId || null,
                originClientId: body.originClientId || null,
                revision: resOp.state.revision,
                serverTime: nowIso(),
              });
            }
            return sendHttp(res, 200, { ok: true, board: resOp.state });
          } catch (err) {
            if (err instanceof PermissionError) {
              return sendHttp(res, 403, { error: err.message, code: "FORBIDDEN_OP" });
            }
            const msg = err instanceof Error ? err.message : "Operasi gagal";
            return sendHttp(res, 400, { error: msg });
          }
        }
        if (method === "GET" && subPath === "messages") {
          const limit = Math.min(Number(url.searchParams.get("limit")) || 100, 300);
          const rows = db
            .prepare(
              `SELECT cm.*, m.role AS current_role
               FROM chat_messages cm
               LEFT JOIN members m ON m.group_id = cm.group_id AND m.user_id = cm.user_id
               WHERE cm.group_id = ? ORDER BY cm.created_at DESC LIMIT ?`,
            )
            .all(groupId, limit)
            .reverse();
          return sendHttp(res, 200, {
            messages: rows.map((m) => ({
              id: m.id,
              groupId: m.group_id,
              userId: m.user_id,
              userName: m.user_name,
              userPicture: m.user_picture,
              userRole: normalizeRole(m.user_role) || normalizeRole(m.current_role) || null,
              text: m.text,
              imageFileId: m.image_file_id || null,
              imageName: m.image_name || null,
              attachments: parseChatAttachments(m),
              replyTo: parseChatReply(m),
              mentions: parseChatMentions(m),
              createdAt: m.created_at,
            })),
          });
        }
        if (method === "GET" && subPath === "logs") {
          const limit = Math.min(Number(url.searchParams.get("limit")) || 150, 300);
          const rows = db
            .prepare("SELECT * FROM activities WHERE group_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?")
            .all(groupId, limit);
          return sendHttp(res, 200, {
            entries: rows.map((r) => ({
              id: r.id,
              groupId: r.group_id,
              userId: r.user_id,
              userName: r.user_name,
              action: r.action,
              summary: r.summary,
              entityId: r.entity_id,
              createdAt: r.created_at,
            })),
          });
        }
        if (method === "POST" && subPath === "rename") {
          if (role !== "owner") return sendHttp(res, 403, { error: "Hanya Admin grup yang dapat mengganti nama grup" });
          const body = await readJsonBody(req);
          const name = String(body.name || "").trim().slice(0, 60);
          if (!name) return sendHttp(res, 400, { error: "Nama grup wajib diisi" });
          const oldName = group.name;
          db.prepare("UPDATE groups SET name = ?, updated_at = ? WHERE id = ?").run(name, nowIso(), groupId);
          logActivity(groupId, user, "group.renamed", `Mengubah nama grup dari "${oldName}" menjadi "${name}"`);
          broadcastGroupMeta(groupId);
          return sendHttp(res, 200, { group: serializeGroup(getGroupRow(groupId), role) });
        }
        if (method === "POST" && subPath === "description") {
          // v1.6.0: group description shown in the chat panel (important links, notes).
          if (!canManageGroupWorkflow(role)) {
            return sendHttp(res, 403, { error: "Hanya Admin atau Ketua Tim yang dapat mengubah deskripsi grup" });
          }
          const body = await readJsonBody(req);
          const description = String(body.description || "").replace(/\r\n/g, "\n").slice(0, 2000);
          db.prepare("UPDATE groups SET description = ?, updated_at = ? WHERE id = ?").run(description, nowIso(), groupId);
          logActivity(
            groupId,
            user,
            "group.description_updated",
            description ? "Memperbarui deskripsi grup" : "Menghapus deskripsi grup",
          );
          broadcastGroupMeta(groupId);
          return sendHttp(res, 200, { group: serializeGroup(getGroupRow(groupId), role) });
        }
        if (method === "POST" && subPath === "regenerate-code") {
          if (getGroupRow(groupId)?.kind === "personal") {
            return sendHttp(res, 400, { error: "Papan pribadi tidak memiliki kode undangan" });
          }
          if (!canViewMainCode(role)) {
            return sendHttp(res, 403, { error: "Hanya Admin atau Ketua Tim yang dapat membuat ulang kode undangan" });
          }
          const body = await readJsonBody(req).catch(() => ({}));
          const kind = body?.kind === "viewer" ? "viewer" : "main";
          const newCode = generateUniqueGroupCode();
          if (kind === "viewer") {
            db.prepare("UPDATE groups SET viewer_code = ?, updated_at = ? WHERE id = ?").run(newCode, nowIso(), groupId);
            logActivity(groupId, user, "group.code_reset", "Membuat ulang kode khusus Pengamat");
          } else {
            db.prepare("UPDATE groups SET code = ?, updated_at = ? WHERE id = ?").run(newCode, nowIso(), groupId);
            logActivity(groupId, user, "group.code_reset", "Membuat ulang kode undangan anggota utama");
          }
          broadcastGroupMeta(groupId);
          return sendHttp(res, 200, { group: serializeGroup(getGroupRow(groupId), role) });
        }
        if (method === "POST" && subPath === "settings") {
          if (!canManageGroupWorkflow(role)) {
            return sendHttp(res, 403, { error: "Hanya Admin atau Ketua Tim yang dapat mengubah pengaturan alur kerja grup" });
          }
          const body = await readJsonBody(req);
          if (typeof body.requireDoneApproval === "boolean") {
            const val = body.requireDoneApproval ? 1 : 0;
            db.prepare("UPDATE groups SET require_done_approval = ?, updated_at = ? WHERE id = ?").run(val, nowIso(), groupId);
            logActivity(
              groupId,
              user,
              "group.workflow_updated",
              body.requireDoneApproval
                ? "Mengaktifkan persetujuan Ketua Tim untuk memindahkan task ke Selesai"
                : "Menonaktifkan persetujuan Ketua Tim untuk memindahkan task ke Selesai",
            );
          }
          if (typeof body.requireDoneProof === "boolean") {
            const val = body.requireDoneProof ? 1 : 0;
            db.prepare("UPDATE groups SET require_done_proof = ?, updated_at = ? WHERE id = ?").run(val, nowIso(), groupId);
            logActivity(
              groupId,
              user,
              "group.workflow_updated",
              body.requireDoneProof
                ? "Mengaktifkan kewajiban bukti (file/link) dan komentar saat menyelesaikan task"
                : "Menonaktifkan kewajiban lampiran bukti (komentar tetap wajib saat menyelesaikan task)",
            );
          }
          broadcastGroupMeta(groupId);
          return sendHttp(res, 200, { group: serializeGroup(getGroupRow(groupId), role) });
        }
        const proofFileMatch = subPath.match(/^proof-files\/([^/]+)$/);
        if (method === "GET" && proofFileMatch) {
          const fileId = decodeURIComponent(proofFileMatch[1]);
          const frow = db
            .prepare("SELECT name, mime, size, data FROM proof_files WHERE id = ? AND group_id = ?")
            .get(fileId, groupId);
          if (!frow) return sendHttp(res, 404, { error: "File bukti tidak ditemukan" });
          const buf = Buffer.isBuffer(frow.data) ? frow.data : Buffer.from(frow.data);
          res.writeHead(200, {
            "Content-Type": frow.mime || "application/octet-stream",
            "Content-Length": String(buf.length),
            "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(frow.name)}`,
            // The desktop WebView fetches this cross-origin with an Authorization
            // header — without CORS the response is blocked ("Failed to fetch").
            "Access-Control-Allow-Origin": "*",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, no-store",
          });
          return res.end(buf);
        }
        // v1.6.0 chat images; v1.7.0 generalized to /chat-files (any file type).
        // Only images (magic-byte sniffed) and PDFs render inline — everything
        // else downloads as application/octet-stream so HTML/SVG can never
        // execute in the app origin.
        const chatFileMatch = subPath.match(/^chat-(?:files|images)\/([^/]+)$/);
        if (method === "GET" && chatFileMatch) {
          const fileId = decodeURIComponent(chatFileMatch[1]);
          const frow = db
            .prepare("SELECT name, mime, data FROM chat_files WHERE id = ? AND group_id = ?")
            .get(fileId, groupId);
          if (!frow) return sendHttp(res, 404, { error: "Berkas chat tidak ditemukan" });
          const buf = Buffer.isBuffer(frow.data) ? frow.data : Buffer.from(frow.data);
          const sniffed = sniffImageMime(buf);
          const inline = Boolean(sniffed) || frow.mime === "application/pdf";
          const servedMime = sniffed || (inline ? "application/pdf" : "application/octet-stream");
          res.writeHead(200, {
            "Content-Type": servedMime,
            "Content-Length": String(buf.length),
            "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(frow.name || "file")}`,
            // Desktop WebView + web app fetch this cross-origin with an Authorization header.
            "Access-Control-Allow-Origin": "*",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, max-age=86400",
          });
          return res.end(buf);
        }
        if (method === "POST" && (subPath === "chat-files" || subPath === "chat-images")) {
          // /chat-images is kept as a legacy alias for v1.6.0 desktop clients and
          // keeps the strict v1.6.0 rule: images only, verified by magic bytes.
          if (!rateLimitHttp(req, res, "httpWrite", rateLimitConfig.httpWrite)) return;
          const body = await readJsonBody(req);
          const rawName = sanitizeChatFileName(body.name);
          const buf = Buffer.from(String(body.dataBase64 || ""), "base64");
          if (!buf.length) return sendHttp(res, 400, { error: "Berkas kosong" });
          if (buf.length > CHAT_FILE_MAX_BYTES) {
            return sendHttp(res, 400, { error: `Berkas terlalu besar (maksimal ${Math.round(CHAT_FILE_MAX_BYTES / 1_000_000)} MB)` });
          }
          const sniffed = sniffImageMime(buf);
          if (subPath === "chat-images" && !sniffed) {
            return sendHttp(res, 400, { error: "Format gambar tidak didukung (gunakan PNG, JPG, GIF, atau WebP)" });
          }
          const declaredMime = SAFE_MIME_RE.test(String(body.mime || ""))
            ? String(body.mime).toLowerCase()
            : "";
          // Stored mime is display metadata only; serving re-sniffs images and
          // forces everything non-inline-able to octet-stream (see GET above).
          const mime = sniffed || declaredMime || "application/octet-stream";
          const fileId = uid();
          db.prepare(
            `INSERT INTO chat_files (id, group_id, uploader_id, uploader_name, name, mime, size, data, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(fileId, groupId, user.id, user.name, rawName, mime, buf.length, buf, nowIso());
          return sendHttp(res, 201, {
            fileId,
            name: rawName,
            mime,
            size: buf.length,
            kind: sniffed ? "image" : "file",
          });
        }
        const memberRoleMatch = subPath.match(/^members\/([^/]+)\/role$/);
        if (method === "POST" && memberRoleMatch) {
          const targetId = memberRoleMatch[1];
          const body = await readJsonBody(req);
          const nextRole = String(body.role || "");
          const targetRole = getRole(groupId, targetId);
          if (!targetRole) return sendHttp(res, 404, { error: "Anggota tidak ditemukan di grup ini" });
          if (nextRole === "owner") {
            return sendHttp(res, 400, { error: "Gunakan endpoint transfer kepemilikan untuk memindahkan peran Admin" });
          }
          if (!canSetMemberRole(role, nextRole)) {
            return sendHttp(res, 403, { error: "Hanya Admin grup yang dapat mengubah peran anggota" });
          }
          if (targetRole === "owner") {
            return sendHttp(res, 400, { error: "Peran Admin hanya dapat dipindahkan melalui Transfer Kepemilikan" });
          }
          db.prepare("UPDATE members SET role = ? WHERE group_id = ? AND user_id = ?").run(nextRole, groupId, targetId);
          const targetUser = getUserById(targetId);
          logActivity(
            groupId,
            user,
            "member.role_changed",
            `Mengubah peran ${targetUser?.name || "anggota"} dari ${roleLabelId(targetRole)} menjadi ${roleLabelId(nextRole)}`,
          );
          // Notify role change so target refreshes their own role-scoped group info
          broadcastGroupMeta(groupId);
          const targetUserRow = targetUser;
          if (targetUserRow) {
            for (const [uidKey, sockets] of onlineSockets.entries()) {
              if (uidKey !== targetId) continue;
              for (const s of sockets) {
                if (s.readyState === 1) {
                  sendJson(s, { type: "membership-role-changed", groupId, role: nextRole });
                }
              }
            }
          }
          return sendHttp(res, 200, { group: serializeGroup(getGroupRow(groupId), role) });
        }
        if (method === "POST" && subPath === "transfer-ownership") {
          if (role !== "owner") {
            return sendHttp(res, 403, { error: "Hanya Admin saat ini yang dapat mentransfer kepemilikan grup" });
          }
          const body = await readJsonBody(req);
          const targetId = String(body.userId || "");
          const targetRole = getRole(groupId, targetId);
          if (getGroupRow(groupId)?.kind === "personal") {
            return sendHttp(res, 400, { error: "Papan pribadi selalu milikmu sendiri" });
          }
          if (!targetRole || targetId === user.id) {
            return sendHttp(res, 400, { error: "Pilih anggota lain di grup ini sebagai Admin baru" });
          }
          const targetUser = getUserById(targetId);
          const ts = nowIso();
          db.exec("BEGIN");
          try {
            db.prepare("UPDATE members SET role = 'owner' WHERE group_id = ? AND user_id = ?").run(groupId, targetId);
            // Previous owner becomes Ketua Tim (can still leave voluntarily afterwards)
            db.prepare("UPDATE members SET role = 'lead' WHERE group_id = ? AND user_id = ?").run(groupId, user.id);
            db.prepare("UPDATE groups SET created_by = ?, updated_at = ? WHERE id = ?").run(targetId, ts, groupId);
            db.exec("COMMIT");
          } catch (err) {
            db.exec("ROLLBACK");
            throw err;
          }
          logActivity(
            groupId,
            user,
            "group.ownership_transferred",
            `Mentransfer kepemilikan grup kepada ${targetUser?.name || "anggota"} (peran Anda kini Ketua Tim)`,
          );
          broadcastGroupMeta(groupId);
          return sendHttp(res, 200, { group: serializeGroup(getGroupRow(groupId), "lead") });
        }
        const memberMatch = subPath.match(/^members\/([^/]+)$/);
        if (method === "DELETE" && memberMatch) {
          const targetId = memberMatch[1];
          const targetRole = getRole(groupId, targetId);
          if (!targetRole) return sendHttp(res, 404, { error: "Anggota tidak ditemukan di grup ini" });
          if (targetId === user.id) return sendHttp(res, 400, { error: "Gunakan fitur Keluar Grup untuk keluar sendiri" });
          if (!canKickMember(role, targetRole)) {
            return sendHttp(res, 403, {
              error:
                role === "lead"
                  ? "Ketua Tim hanya dapat mengeluarkan Anggota Tim atau Pengamat, bukan Admin atau sesama Ketua Tim."
                  : "Hanya Admin atau Ketua Tim yang dapat mengeluarkan anggota.",
            });
          }
          const target = getUserById(targetId);
          db.prepare("DELETE FROM members WHERE group_id = ? AND user_id = ?").run(groupId, targetId);
          clearAssigneeForDepartedMember(groupId, targetId);
          logActivity(
            groupId,
            user,
            "member.removed",
            `Mengeluarkan ${target?.name || "anggota"} (${roleLabelId(targetRole)}) dari grup`,
          );
          broadcastToGroup(groupId, { type: "membership-removed", groupId, userId: targetId });
          unsubscribeUserSockets(targetId, groupId);
          broadcastGroupMeta(groupId);
          broadcastPresence(groupId);
          return sendHttp(res, 200, { ok: true });
        }
        if (method === "POST" && subPath === "leave") {
          if (getGroupRow(groupId)?.kind === "personal") {
            return sendHttp(res, 400, { error: "Papan pribadi tidak dapat ditinggalkan" });
          }
          if (role === "owner") {
            return sendHttp(res, 400, {
              error: "Anda adalah Admin grup. Transfer kepemilikan ke anggota lain terlebih dahulu, atau Hapus grup.",
            });
          }
          db.prepare("DELETE FROM members WHERE group_id = ? AND user_id = ?").run(groupId, user.id);
          clearAssigneeForDepartedMember(groupId, user.id);
          logActivity(groupId, user, "member.left", "Keluar dari grup");
          broadcastToGroup(groupId, { type: "membership-removed", groupId, userId: user.id });
          unsubscribeUserSockets(user.id, groupId);
          broadcastGroupMeta(groupId);
          broadcastPresence(groupId);
          return sendHttp(res, 200, { ok: true });
        }
        if (method === "DELETE" && subPath === "") {
          if (role !== "owner") return sendHttp(res, 403, { error: "Hanya Admin yang dapat membubarkan grup" });
          if (getGroupRow(groupId)?.kind === "personal") {
            return sendHttp(res, 400, { error: "Papan pribadi tidak dapat dihapus" });
          }
          broadcastToGroup(groupId, { type: "group-deleted", groupId });
          db.prepare("DELETE FROM groups WHERE id = ?").run(groupId);
          unsubscribeAllFromGroup(groupId);
          return sendHttp(res, 200, { ok: true });
        }
      }

      return sendHttp(res, 404, { error: "Endpoint tidak ditemukan" });
    } catch (err) {
      console.error("[HTTP error]", err);
      const message = err instanceof Error ? err.message : "Kesalahan server";
      const isAuthError =
        message.includes("token Google") ||
        message.includes("Token Google") ||
        message.includes("tanda tangan") ||
        message.includes("Tanda tangan") ||
        message.includes("kedaluwarsa") ||
        message.includes("issuer") ||
        message.includes("OAuth") ||
        message.includes("Algoritma");
      return sendHttp(res, err instanceof PermissionError ? 403 : isAuthError ? 401 : 500, { error: message });
    }
  });

  // ---- WebSocket upgrade & message handling ----
  httpServer.on("upgrade", (req, socket, head) => {
    try {
      const ip = clientIpFromReq(req);
      if (hitRateLimit(`ws-connect:${ip}`, rateLimitConfig.wsConnectPerIp) !== null) {
        socket.write("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      const url = new URL(req.url || "/", "http://localhost");
      if (url.pathname !== "/ws") {
        socket.destroy();
        return;
      }
      const token = url.searchParams.get("token");
      const user = userFromToken(token);
      if (!user) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.user = user;
        ws.subscriptions = new Set();
        wss.emit("connection", ws, req);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on("connection", (ws) => {
    const user = ws.user;
    if (!onlineSockets.has(user.id)) onlineSockets.set(user.id, new Set());
    onlineSockets.get(user.id).add(ws);

    // Auto-subscribe all groups the user belongs to
    const memberRows = db.prepare("SELECT group_id FROM members WHERE user_id = ?").all(user.id);
    ws.subscriptions = new Set(memberRows.map((r) => r.group_id));

    sendJson(ws, { type: "hello", user, serverTime: nowIso() });
    for (const gid of ws.subscriptions) {
      broadcastPresence(gid);
    }

    ws.on("message", async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return sendJson(ws, { type: "error", error: "Pesan JSON tidak valid" });
      }

      try {
        switch (msg.type) {
          case "ping":
            sendJson(ws, { type: "pong", at: nowIso() });
            break;

          case "subscribe": {
            const ids = Array.isArray(msg.groupIds) ? msg.groupIds : [];
            for (const gid of ids) {
              if (getRole(gid, user.id)) ws.subscriptions.add(gid);
            }
            for (const gid of ws.subscriptions) broadcastPresence(gid);
            sendJson(ws, { type: "subscribed", groupIds: [...ws.subscriptions] });
            break;
          }

              case "board-op": {
            if (hitRateLimit(`ws-op:${user.id}`, rateLimitConfig.wsOp) !== null) {
              return sendJson(ws, {
                type: "op-rejected",
                groupId: msg.groupId,
                clientMutationId: msg.clientMutationId,
                error: "Terlalu banyak operasi papan, coba lagi sebentar lagi",
              });
            }
            const { groupId, op, payload, clientMutationId, baseRevision } = msg;
            const role = getRole(groupId, user.id);
            if (!role) {
              return sendJson(ws, { type: "op-rejected", groupId, clientMutationId, error: "Bukan anggota grup" });
            }
            const current = getBoardState(groupId);
            // Detect concurrent edits based on stale revision, but still merge non-conflicting item ops
            let res;
            try {
              res = applyBoardOp(groupId, user, op, payload || {}, role);
            } catch (err) {
              return sendJson(ws, {
                type: "op-rejected",
                groupId,
                clientMutationId,
                forbidden: err instanceof PermissionError,
                error: err instanceof Error ? err.message : "Operasi ditolak server",
              });
            }
            if (!res.noop) {
              logActivity(groupId, user, `board.${op}`, res.summary, res.entityId);
              // Broadcast to everyone (including the actor's other tabs/devices) using server-normalized payload.
              // Sender dedupes by clientMutationId/originClientId; comments & normalized fields apply cleanly.
              broadcastToGroup(groupId, {
                type: "board-op",
                groupId,
                op,
                payload: res.effectivePayload || payload || {},
                actor: { id: user.id, name: user.name },
                clientMutationId,
                originClientId: msg.originClientId || null,
                revision: res.state.revision,
                staleBaseRevision: baseRevision !== undefined && baseRevision < current.revision,
                serverTime: nowIso(),
              });
            } else {
              sendJson(ws, {
                type: "board-sync-needed",
                groupId,
                clientMutationId,
                board: res.state,
              });
            }
            break;
          }

          case "request-board": {
            const { groupId } = msg;
            if (!getRole(groupId, user.id)) return;
            sendJson(ws, { type: "board-snapshot", groupId, board: getBoardState(groupId) });
            break;
          }

          case "chat-send": {
            if (hitRateLimit(`ws-chat:${user.id}`, rateLimitConfig.wsChat) !== null) {
              return sendJson(ws, { type: "error", error: "Pesan terlalu cepat. Tunggu sebentar lalu kirim lagi." });
            }
            const { groupId, text, clientId } = msg;
            const role = getRole(groupId, user.id);
            if (!role) return sendJson(ws, { type: "error", error: "Bukan anggota grup" });
            const clean = String(text || "").trim().slice(0, 2000);
            // v1.7.0: one optional attachment (any file ≤2 MB, uploaded via
            // POST /chat-files). `imageFileId` is the legacy v1.6.0 field kept
            // for old desktop clients. The file must belong to this group AND
            // to the sender — identity is never trusted from the payload.
            const fileRef = msg.file && typeof msg.file === "object" ? msg.file : msg.imageFileId ? { id: msg.imageFileId } : null;
            let attFile = null;
            if (fileRef && fileRef.id) {
              attFile =
                db
                  .prepare(
                    "SELECT id, name, mime, size FROM chat_files WHERE id = ? AND group_id = ? AND uploader_id = ?",
                  )
                  .get(String(fileRef.id), groupId, user.id) || null;
            }
            if (!clean && !attFile) return;
            const attachments = attFile
              ? [
                  {
                    id: attFile.id,
                    name: attFile.name || "file",
                    mime: attFile.mime || "application/octet-stream",
                    size: attFile.size || 0,
                  },
                ]
              : [];
            const isImageAtt = Boolean(attFile) && String(attFile.mime || "").startsWith("image/");
            // v1.8.0: optional reply-to. The target must be an existing message
            // of the SAME group; a snapshot is stored so the quoted preview
            // survives the original message being deleted or aged out.
            let replyTo = null;
            const rawReplyId = typeof msg.replyToId === "string" ? msg.replyToId : "";
            if (rawReplyId) {
              const target = db
                .prepare("SELECT id, user_id, user_name, text FROM chat_messages WHERE id = ? AND group_id = ?")
                .get(rawReplyId.slice(0, 80), groupId);
              if (target) {
                replyTo = {
                  id: target.id,
                  userId: target.user_id,
                  userName: target.user_name,
                  text: String(target.text || "").slice(0, 800),
                };
              }
            }
            // v1.8.0: mentions — only real, current member userIds are kept so
            // the "X menyebut Anda" toast can never be spoofed for strangers.
            const rawMentions = Array.isArray(msg.mentions) ? msg.mentions : [];
            const memberIds = new Set(
              db.prepare("SELECT user_id FROM members WHERE group_id = ?").all(groupId).map((r) => r.user_id),
            );
            const mentions = [...new Set(rawMentions.filter((x) => typeof x === "string" && memberIds.has(x)))].slice(0, 10);
            const message = {
              id: uid(),
              groupId,
              userId: user.id,
              userName: user.name,
              userPicture: user.picture || "",
              userRole: normalizeRole(role) || "staff",
              text: clean,
              imageFileId: isImageAtt ? attFile.id : null,
              imageName: isImageAtt ? attFile.name : null,
              attachments,
              replyTo,
              mentions,
              clientId: clientId || null,
              createdAt: nowIso(),
            };
            db.prepare(
              `INSERT INTO chat_messages (id, group_id, user_id, user_name, user_picture, text, created_at, user_role, image_file_id, image_name, attachment_json, reply_to_id, reply_json, mentions_json)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            ).run(
              message.id,
              groupId,
              user.id,
              user.name,
              user.picture || "",
              clean,
              message.createdAt,
              message.userRole,
              message.imageFileId,
              message.imageName,
              JSON.stringify(attachments),
              replyTo ? replyTo.id : null,
              replyTo ? JSON.stringify(replyTo) : null,
              JSON.stringify(mentions),
            );
            if (attFile) {
              db.prepare("UPDATE chat_files SET attached_message_id = ? WHERE id = ?").run(message.id, attFile.id);
            }
            // Keep last 2000 messages per group bounded
            db.prepare(
              `DELETE FROM chat_messages WHERE group_id = ? AND id NOT IN (
                 SELECT id FROM chat_messages WHERE group_id = ? ORDER BY created_at DESC LIMIT 2000
               )`,
            ).run(groupId, groupId);
            // v1.6.0/v1.7.0: drop uploaded files that were never attached (1h
            // grace) or whose message aged out of the 2000-message window
            db.prepare(
              `DELETE FROM chat_files WHERE group_id = ? AND created_at < ? AND (
                 attached_message_id IS NULL OR attached_message_id NOT IN (
                   SELECT id FROM chat_messages WHERE group_id = ?
                 )
               )`,
            ).run(groupId, new Date(Date.now() - 60 * 60 * 1000).toISOString(), groupId);
            broadcastToGroup(groupId, { type: "chat-message", message });
            break;
          }

          default:
            break;
        }
      } catch (err) {
        sendJson(ws, { type: "error", error: err instanceof Error ? err.message : "Operasi gagal" });
      }
    });

    ws.on("close", () => {
      if (closed) return;
      const set = onlineSockets.get(user.id);
      if (set) {
        set.delete(ws);
        if (set.size === 0) {
          onlineSockets.delete(user.id);
          for (const gid of ws.subscriptions) {
            if (getRole(gid, user.id)) broadcastPresence(gid);
          }
        }
      }
    });
  });

  return {
    db,
    httpServer,
    wss,
    config: { googleClientId, googleAuthUrl, googleJwksUrl, allowDevLogin, rateLimitsEnabled: rateLimitConfig.enabled },
    listen: () =>
      new Promise((resolve) => {
        httpServer.listen(port, host, () => {
          const addr = httpServer.address();
          resolve(typeof addr === "object" && addr ? addr.port : port);
        });
      }),
    close: () =>
      new Promise((resolve) => {
        closed = true;
        clearInterval(pruneTimer);
        rateBuckets.clear();
        for (const client of wss.clients) client.terminate();
        wss.close();
        httpServer.close(() => {
          try {
            db.close();
          } catch {
            // already closed
          }
          resolve();
        });
      }),
  };
}

// Run directly
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const server = createTaskFlowServer();
  const listeningPort = await server.listen();
  console.log(`[FishFlow Cloud] Server berjalan di http://0.0.0.0:${listeningPort}`);
  console.log(`[FishFlow Cloud] Health check: http://localhost:${listeningPort}/health`);
  console.log(
    `[FishFlow Cloud] Google OAuth: ${
      server.config.googleClientId
        ? "GOOGLE_CLIENT_ID terkonfigurasi"
        : "BELUM diatur — set GOOGLE_CLIENT_ID agar pengguna dapat login dengan Google"
    }`,
  );
}
