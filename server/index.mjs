import http from "node:http";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { openDatabase } from "./store.mjs";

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

export function createTaskFlowServer(options = {}) {
  const port = options.port ?? Number(process.env.PORT || 8787);
  const host = options.host ?? process.env.HOST ?? "0.0.0.0";
  const dbPath =
    options.dbPath ??
    process.env.TASKFLOW_SERVER_DB ??
    path.resolve(process.cwd(), "data", "taskflow-server.db");
  const googleClientId = options.googleClientId ?? process.env.GOOGLE_CLIENT_ID ?? "";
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
    const effectiveClientId = googleClientId || clientIdOverride;
    if (!effectiveClientId) {
      throw new Error("GOOGLE_CLIENT_ID belum dikonfigurasi di server maupun di aplikasi");
    }
    const audOk = Array.isArray(payload.aud)
      ? payload.aud.includes(effectiveClientId)
      : payload.aud === effectiveClientId;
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
    const row = db
      .prepare("SELECT role FROM members WHERE group_id = ? AND user_id = ?")
      .get(groupId, userId);
    return row ? row.role : null;
  }

  function getGroupRow(groupId) {
    return db.prepare("SELECT * FROM groups WHERE id = ?").get(groupId);
  }

  function getMembers(groupId) {
    return db
      .prepare(
        `SELECT m.user_id AS id, u.name, u.email, u.picture, m.role, m.joined_at
         FROM members m JOIN users u ON u.id = m.user_id
         WHERE m.group_id = ?
         ORDER BY CASE WHEN m.role = 'owner' THEN 0 ELSE 1 END, m.joined_at ASC`,
      )
      .all(groupId)
      .map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        picture: r.picture,
        role: r.role,
        joinedAt: r.joined_at,
        online: isUserOnline(r.id),
      }));
  }

  function serializeGroup(row, role) {
    const countRow = db.prepare("SELECT COUNT(*) AS c FROM members WHERE group_id = ?").get(row.id);
    const members = getMembers(row.id);
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      role,
      memberCount: countRow?.c ?? members.length,
      createdAt: row.created_at,
      members,
      onlineUserIds: members.filter((m) => m.online).map((m) => m.id),
    };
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
  function applyBoardOp(groupId, user, op, payload) {
    const board = getBoardState(groupId);
    let columns = board.columns;
    let tasks = board.tasks;
    let summary = "Memperbarui papan";
    let entityId = payload.id || null;
    const nextRev = board.revision + 1;

    const touchTask = (t) => ({ ...t, updatedAt: nowIso() });

    switch (op) {
      case "task.create": {
        const t = payload.task;
        if (!t || !t.id || !t.title) throw new Error("Data tugas tidak lengkap");
        if (tasks.some((x) => x.id === t.id)) {
          return { state: { columns, tasks, revision: board.revision }, noop: true };
        }
        tasks = [...tasks, t];
        summary = `Menambahkan tugas "${t.title}"`;
        entityId = t.id;
        break;
      }
      case "task.update": {
        const idx = tasks.findIndex((x) => x.id === payload.id);
        if (idx === -1) return { state: { columns, tasks, revision: board.revision }, noop: true };
        const prev = tasks[idx];
        const updated = touchTask({ ...prev, ...payload.patch, id: prev.id });
        tasks = tasks.map((t, i) => (i === idx ? updated : t));
        const changes = [];
        const p = payload.patch || {};
        if (p.title && p.title !== prev.title) changes.push(`judul menjadi "${p.title}"`);
        if (p.priority && p.priority !== prev.priority) changes.push(`prioritas menjadi ${priorityLabelId(p.priority)}`);
        if (p.status && p.status !== prev.status) changes.push(`status: ${statusLabelId(prev.status)} → ${statusLabelId(p.status)}`);
        if (p.deadline !== undefined && p.deadline !== prev.deadline) {
          changes.push(p.deadline ? `tenggat → ${p.deadline}` : "menghapus tenggat");
        }
        if (p.description !== undefined && p.description !== prev.description) changes.push("catatan diperbarui");
        summary = `Mengubah tugas "${updated.title}"${changes.length ? ` (${changes.join(", ")})` : ""}`;
        entityId = updated.id;
        break;
      }
      case "task.delete": {
        const target = tasks.find((t) => t.id === payload.id);
        tasks = tasks.filter((t) => t.id !== payload.id);
        summary = `Menghapus tugas "${target?.title || payload.id}"`;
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
          summary = `Memperbarui posisi ${updates.length} tugas`;
        }
        break;
      }
      case "tasks.rebalance": {
        const updates = new Map((payload.updates || []).map((u) => [u.id, u.position]));
        tasks = tasks.map((t) => (updates.has(t.id) ? touchTask({ ...t, position: updates.get(t.id) }) : t));
        summary = `Menyesuaikan urutan posisi tugas`;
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
        // Merge tasks & columns by id without duplicating existing ones
        const incomingTasks = Array.isArray(payload.tasks) ? payload.tasks : [];
        const existingIds = new Set(tasks.map((t) => t.id));
        tasks = [...tasks, ...incomingTasks.filter((t) => !existingIds.has(t.id))];
        const incomingCols = Array.isArray(payload.columns) ? payload.columns : [];
        const colMap = new Map(columns.map((c) => [c.id, c]));
        for (const c of incomingCols) {
          if (!colMap.has(c.id)) colMap.set(c.id, c);
        }
        columns = [...colMap.values()];
        summary = payload.summary || "Menggabungkan data papan";
        break;
      }
      case "board.snapshot": {
        columns = payload.columns || [];
        tasks = payload.tasks || [];
        summary = payload.summary || "Menyinkronkan ulang isi papan";
        break;
      }
      default:
        throw new Error(`Operasi tidak dikenali: ${op}`);
    }

    setBoardState(groupId, columns, tasks, nextRev);
    return { state: { columns, tasks, revision: nextRev }, noop: false, summary, entityId };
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
        return sendHttp(res, 200, { ok: true, service: "fishflow-cloud", time: nowIso() });
      }
      if (method === "GET" && pathname === "/config") {
        return sendHttp(res, 200, {
          googleClientId: googleClientId || "",
          oauthConfigured: Boolean(googleClientId),
        });
      }

      if (method === "POST" && pathname === "/auth/google") {
        if (!rateLimitHttp(req, res, "auth", rateLimitConfig.auth)) return;
        const body = await readJsonBody(req);
        let idToken = body.idToken;
        const effectiveClientId = googleClientId || String(body.clientId || "").trim();

        if (!idToken && body.code && body.codeVerifier) {
          if (!effectiveClientId) {
            return sendHttp(res, 400, { error: "Google OAuth Client ID belum diisi di server atau aplikasi" });
          }
          const clientSecret =
            options.googleClientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? "";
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

        const info = await verifyGoogleIdToken(idToken, String(body.clientId || "").trim());
        const user = upsertUser(info);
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

      if (pathname === "/groups/join" && method === "POST") {
        if (!rateLimitHttp(req, res, "join", rateLimitConfig.join, user.id)) return;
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

        let code = randomCode();
        while (db.prepare("SELECT id FROM groups WHERE code = ?").get(code)) code = randomCode();

        const groupId = uid();
        const ts = nowIso();
        db.prepare(
          "INSERT INTO groups (id, code, name, created_by, created_at, updated_at, revision) VALUES (?, ?, ?, ?, ?, ?, 1)",
        ).run(groupId, code, name, user.id, ts, ts);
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
        const row = db.prepare("SELECT * FROM groups WHERE code = ?").get(code);
        if (!row) return sendHttp(res, 404, { error: `Grup dengan kode "${code}" tidak ditemukan` });

        const already = getRole(row.id, user.id);
        if (!already) {
          db.prepare("INSERT INTO members (group_id, user_id, role, joined_at) VALUES (?, ?, 'editor', ?)").run(
            row.id,
            user.id,
            nowIso(),
          );
          logActivity(row.id, user, "member.joined", `Bergabung ke grup sebagai Editor`);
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
          const resOp = applyBoardOp(groupId, user, op, payload);
          if (!resOp.noop) {
            logActivity(groupId, user, `board.${op}`, resOp.summary, resOp.entityId);
            broadcastToGroup(groupId, {
              type: "board-op",
              groupId,
              op,
              payload,
              actor: { id: user.id, name: user.name },
              clientMutationId: body.clientMutationId || null,
              originClientId: body.originClientId || null,
              revision: resOp.state.revision,
              serverTime: nowIso(),
            });
          }
          return sendHttp(res, 200, { ok: true, board: resOp.state });
        }
        if (method === "GET" && subPath === "messages") {
          const limit = Math.min(Number(url.searchParams.get("limit")) || 100, 300);
          const rows = db
            .prepare("SELECT * FROM chat_messages WHERE group_id = ? ORDER BY created_at DESC LIMIT ?")
            .all(groupId, limit)
            .reverse();
          return sendHttp(res, 200, {
            messages: rows.map((m) => ({
              id: m.id,
              groupId: m.group_id,
              userId: m.user_id,
              userName: m.user_name,
              userPicture: m.user_picture,
              text: m.text,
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
          if (role !== "owner") return sendHttp(res, 403, { error: "Hanya Pemilik grup yang dapat mengganti nama grup" });
          const body = await readJsonBody(req);
          const name = String(body.name || "").trim().slice(0, 60);
          if (!name) return sendHttp(res, 400, { error: "Nama grup wajib diisi" });
          const oldName = group.name;
          db.prepare("UPDATE groups SET name = ?, updated_at = ? WHERE id = ?").run(name, nowIso(), groupId);
          logActivity(groupId, user, "group.renamed", `Mengubah nama grup dari "${oldName}" menjadi "${name}"`);
          broadcastToGroup(groupId, { type: "group-updated", group: serializeGroup(getGroupRow(groupId), null) });
          return sendHttp(res, 200, { group: serializeGroup(getGroupRow(groupId), role) });
        }
        if (method === "POST" && subPath === "regenerate-code") {
          if (role !== "owner") return sendHttp(res, 403, { error: "Hanya Pemilik grup yang dapat membuat ulang kode undangan" });
          let code = randomCode();
          while (db.prepare("SELECT id FROM groups WHERE code = ?").get(code)) code = randomCode();
          db.prepare("UPDATE groups SET code = ?, updated_at = ? WHERE id = ?").run(code, nowIso(), groupId);
          logActivity(groupId, user, "group.code_reset", `Memperbarui kode undangan grup`);
          broadcastToGroup(groupId, { type: "group-updated", group: { id: groupId, code, name: group.name } });
          return sendHttp(res, 200, { group: serializeGroup(getGroupRow(groupId), role) });
        }
        const memberMatch = subPath.match(/^members\/([^/]+)$/);
        if (method === "DELETE" && memberMatch) {
          if (role !== "owner") return sendHttp(res, 403, { error: "Hanya Pemilik grup yang dapat mengeluarkan anggota" });
          const targetId = memberMatch[1];
          if (targetId === user.id) return sendHttp(res, 400, { error: "Pemilik tidak bisa mengeluarkan dirinya sendiri" });
          const target = getUserById(targetId);
          db.prepare("DELETE FROM members WHERE group_id = ? AND user_id = ?").run(groupId, targetId);
          logActivity(groupId, user, "member.removed", `Mengeluarkan ${target?.name || "anggota"} dari grup`);
          broadcastToGroup(groupId, { type: "membership-removed", groupId, userId: targetId });
          unsubscribeUserSockets(targetId, groupId);
          broadcastPresence(groupId);
          return sendHttp(res, 200, { ok: true });
        }
        if (method === "POST" && subPath === "leave") {
          if (role === "owner") {
            return sendHttp(res, 400, {
              error: "Anda adalah Pemilik grup. Gunakan 'Hapus grup' jika ingin membubarkan grup untuk semua anggota.",
            });
          }
          db.prepare("DELETE FROM members WHERE group_id = ? AND user_id = ?").run(groupId, user.id);
          logActivity(groupId, user, "member.left", `Keluar dari grup`);
          broadcastToGroup(groupId, { type: "membership-removed", groupId, userId: user.id });
          unsubscribeUserSockets(user.id, groupId);
          broadcastPresence(groupId);
          return sendHttp(res, 200, { ok: true });
        }
        if (method === "DELETE" && subPath === "") {
          if (role !== "owner") return sendHttp(res, 403, { error: "Hanya Pemilik yang dapat membubarkan grup" });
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
      return sendHttp(res, isAuthError ? 401 : 500, { error: message });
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
            const res = applyBoardOp(groupId, user, op, payload || {});
            if (!res.noop) {
              logActivity(groupId, user, `board.${op}`, res.summary, res.entityId);
              broadcastToGroup(groupId, {
                type: "board-op",
                groupId,
                op,
                payload,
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
            if (!clean) return;
            const message = {
              id: uid(),
              groupId,
              userId: user.id,
              userName: user.name,
              userPicture: user.picture || "",
              text: clean,
              clientId: clientId || null,
              createdAt: nowIso(),
            };
            db.prepare(
              `INSERT INTO chat_messages (id, group_id, user_id, user_name, user_picture, text, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
            ).run(message.id, groupId, user.id, user.name, user.picture || "", clean, message.createdAt);
            // Keep last 2000 messages per group bounded
            db.prepare(
              `DELETE FROM chat_messages WHERE group_id = ? AND id NOT IN (
                 SELECT id FROM chat_messages WHERE group_id = ? ORDER BY created_at DESC LIMIT 2000
               )`,
            ).run(groupId, groupId);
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
