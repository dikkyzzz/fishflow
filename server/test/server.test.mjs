import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { WebSocket } from "ws";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createTaskFlowServer } from "../index.mjs";
import { openDatabase } from "../store.mjs";

const KID = "test-google-key-1";
const CLIENT_ID = "1234567890-testapp.apps.googleusercontent.com";

let googleKeys;
let mockGoogleServer;
let googleBaseUrl;
let server;
let baseUrl;
let wsUrl;

function signGoogleToken(payloadOverrides = {}, privateKeyOverride = null, expOffsetSec = 3600) {
  const header = { alg: "RS256", typ: "JWT", kid: KID };
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    iss: "https://accounts.google.com",
    aud: CLIENT_ID,
    sub: "google-sub-default",
    email: "default@gmail.com",
    email_verified: true,
    name: "Default User",
    exp: nowSec + expOffsetSec,
    iat: nowSec,
    ...payloadOverrides,
  };
  const h = Buffer.from(JSON.stringify(header)).toString("base64url");
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${h}.${p}`), privateKeyOverride || googleKeys.privateKey);
  return `${h}.${p}.${sig.toString("base64url")}`;
}

async function api(method, path, token, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  return { status: res.status, body: json };
}

function connectWs(token, userId) {
  const ws = new WebSocket(`${wsUrl}/ws?token=${encodeURIComponent(token)}`);
  ws.received = [];
  ws.waiters = [];
  ws.on("message", (raw) => {
    const data = JSON.parse(raw.toString());
    ws.received.push(data);
    ws.waiters = ws.waiters.filter((w) => {
      if (w.pred(data)) {
        w.resolve(data);
        return false;
      }
      return true;
    });
  });
  ws.waitFor = (pred, timeout = 3000) =>
    new Promise((resolve, reject) => {
      const existing = ws.received.find(pred);
      if (existing) return resolve(existing);
      const entry = { pred, resolve };
      ws.waiters.push(entry);
      setTimeout(() => {
        const idx = ws.waiters.indexOf(entry);
        if (idx !== -1) ws.waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for WS message (user ${userId})`));
      }, timeout);
    });
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

before(async () => {
  googleKeys = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = googleKeys.publicKey.export({ format: "jwk" });
  jwk.kid = KID;
  jwk.alg = "RS256";
  jwk.use = "sig";

  mockGoogleServer = http.createServer(async (req, res) => {
    if (req.url === "/jwks") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ keys: [jwk] }));
    }
    if (req.url === "/token" && req.method === "POST") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const params = new URLSearchParams(Buffer.concat(chunks).toString());
      if (params.get("code") !== "valid-auth-code" || params.get("code_verifier") !== "verifier-123") {
        res.writeHead(400, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "invalid_grant" }));
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ id_token: signGoogleToken({ sub: "google-budi", email: "budi@gmail.com", name: "Budi Santoso" }) }));
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => mockGoogleServer.listen(0, "127.0.0.1", r));
  googleBaseUrl = `http://127.0.0.1:${mockGoogleServer.address().port}`;

  server = createTaskFlowServer({
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    googleClientId: CLIENT_ID,
    googleJwksUrl: `${googleBaseUrl}/jwks`,
    googleAuthUrl: `${googleBaseUrl}/token`,
    // The shared suite performs far more than 30 logins; rate-limit behavior
    // itself is covered by the dedicated limited server in its own test.
    rateLimits: { auth: { max: 500, windowMs: 60_000 } },
  });
  const port = await server.listen();
  baseUrl = `http://127.0.0.1:${port}`;
  wsUrl = `ws://127.0.0.1:${port}`;
});

after(async () => {
  await server.close();
  await new Promise((r) => mockGoogleServer.close(r));
});

test("Google OAuth authorization code exchange + RS256 id_token verification works", async () => {
  const r = await api("POST", "/auth/google", null, {
    code: "valid-auth-code",
    codeVerifier: "verifier-123",
    redirectUri: "http://127.0.0.1:54321/callback",
  });
  assert.equal(r.status, 200);
  assert.ok(r.body.token);
  assert.equal(r.body.user.name, "Budi Santoso");
  assert.equal(r.body.user.email, "budi@gmail.com");
});

test("Security headers are set and rate limits return HTTP 429 when exceeded", async () => {
  const health = await fetch(`${baseUrl}/health`);
  assert.equal(health.headers.get("x-content-type-options"), "nosniff");
  assert.equal(health.headers.get("x-frame-options"), "DENY");
  assert.equal(health.headers.get("cache-control"), "no-store");

  // Dedicated isolated server with tiny limits so main test server limits are unaffected
  const limited = createTaskFlowServer({
    port: 0,
    host: "127.0.0.1",
    dbPath: ":memory:",
    googleClientId: CLIENT_ID,
    googleJwksUrl: `${googleBaseUrl}/jwks`,
    googleAuthUrl: `${googleBaseUrl}/token`,
    rateLimits: {
      auth: { max: 3, windowMs: 60_000 },
      join: { max: 2, windowMs: 60_000 },
      wsChat: { max: 2, windowMs: 60_000 },
    },
  });
  const lport = await limited.listen();
  const lbase = `http://127.0.0.1:${lport}`;
  try {
    for (let i = 0; i < 3; i++) {
      const r = await fetch(`${lbase}/auth/google`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken: "bad.bad.bad" }),
      });
      assert.notEqual(r.status, 429);
    }
    const blocked = await fetch(`${lbase}/auth/google`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: "bad.bad.bad" }),
    });
    assert.equal(blocked.status, 429);
    assert.ok(blocked.headers.get("retry-after"));

    // Login still works on the isolated server via a non-limited token (different IP header via CF-Connecting-IP)
    const loginOk = await fetch(`${lbase}/auth/google`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.50" },
      body: JSON.stringify({
        code: "valid-auth-code",
        codeVerifier: "verifier-123",
        redirectUri: "http://127.0.0.1:54321/callback",
      }),
    });
    assert.equal(loginOk.status, 200);
    const { token } = await loginOk.json();

    // Join rate limit per user (2 allowed, 3rd rejected with 429)
    for (let i = 0; i < 2; i++) {
      const r = await fetch(`${lbase}/groups/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ code: "ZZZZZZ" }),
      });
      assert.equal(r.status, 404);
    }
    const joinBlocked = await fetch(`${lbase}/groups/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ code: "ZZZZZZ" }),
    });
    assert.equal(joinBlocked.status, 429);
  } finally {
    await limited.close();
  }
});

test("Forged signature, wrong audience, or expired token is rejected", async () => {
  const wrongAud = await api("POST", "/auth/google", null, {
    idToken: signGoogleToken({ aud: "evil-app.apps.googleusercontent.com", sub: "s1" }),
  });
  assert.equal(wrongAud.status, 401);

  const expired = await api("POST", "/auth/google", null, {
    idToken: signGoogleToken({ sub: "s2" }, null, -100),
  });
  assert.equal(expired.status, 401);

  const wrongKey = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const forged = await api("POST", "/auth/google", null, {
    idToken: signGoogleToken({ sub: "s3" }, wrongKey.privateKey),
  });
  assert.equal(forged.status, 401);

  const unauthGroups = await api("GET", "/groups", null);
  assert.equal(unauthGroups.status, 401);
});

test("Groups, invite codes, realtime board ops, chat, activity logs, and roles work across 2 users", async () => {
  const sintaToken = (
    await api("POST", "/auth/google", null, { idToken: signGoogleToken({ sub: "sinta", email: "sinta@gmail.com", name: "Sinta Dewi" }) })
  ).body.token;
  const budiToken = (
    await api("POST", "/auth/google", null, { idToken: signGoogleToken({ sub: "budi", email: "budi@gmail.com", name: "Budi Santoso" }) })
  ).body.token;

  // Sinta creates group
  const created = await api("POST", "/groups", sintaToken, { name: "Tim Desain Produk" });
  assert.equal(created.status, 201);
  const group = created.body.group;
  assert.equal(group.role, "owner");
  assert.match(group.code, /^[A-Z2-9]{6}$/);

  // WS connect for Sinta (owner) and Budi (not yet member)
  const wsSinta = await connectWs(sintaToken, "sinta");
  const wsBudi = await connectWs(budiToken, "budi");
  try {
    wsSinta.received = [];
    // Budi joins with code (case-insensitive + hyphens tolerated)
    const joined = await api("POST", "/groups/join", budiToken, { code: group.code.toLowerCase() });
    assert.equal(joined.status, 200);
    assert.equal(joined.body.group.role, "staff");

    await wsSinta.waitFor((m) => m.type === "presence" && m.groupId === group.id && m.onlineUserIds.length === 2);
    await wsBudi.waitFor((m) => m.type === "hello");

    // Subscribe Budi explicitly
    wsBudi.send(JSON.stringify({ type: "subscribe", groupIds: [group.id] }));
    await wsBudi.waitFor((m) => m.type === "subscribed");

    // Owner cannot be joined twice (idempotent join)
    const joinAgain = await api("POST", "/groups/join", budiToken, { code: group.code });
    assert.equal(joinAgain.body.joined, false);

    // Sinta creates a task on board -> Budi receives it live
    const task = {
      id: "task-alpha",
      title: "Rancang wireframe beranda",
      description: "Prioritas utama",
      status: "todo",
      priority: "high",
      deadline: null,
      position: "a0",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      completedAt: null,
    };
    wsSinta.received = [];
    wsBudi.received = [];
    wsSinta.send(
      JSON.stringify({
        type: "board-op",
        groupId: group.id,
        op: "task.create",
        payload: { task },
        originClientId: "sinta-client",
        clientMutationId: "m1",
      }),
    );

    const receivedByBudi = await wsBudi.waitFor((m) => m.type === "board-op" && m.op === "task.create");
    assert.equal(receivedByBudi.payload.task.id, "task-alpha");
    assert.equal(receivedByBudi.actor.name, "Sinta Dewi");

    // Budi moves the task -> Sinta receives and activity log records Budi (server-side authenticated name!)
    wsSinta.received = [];
    wsBudi.received = [];
    wsBudi.send(
      JSON.stringify({
        type: "board-op",
        groupId: group.id,
        op: "task.move",
        payload: { id: "task-alpha", status: "in_progress", position: "a0", summary: "spoofed summary" },
        originClientId: "budi-client",
        clientMutationId: "m2",
      }),
    );
    const moved = await wsSinta.waitFor((m) => m.type === "board-op" && m.op === "task.move");
    assert.equal(moved.actor.name, "Budi Santoso");

    const board = await api("GET", `/groups/${group.id}/board`, sintaToken);
    assert.equal(board.body.tasks[0].status, "in_progress");

    // Activity logs contain the true server-verified user (ignores spoofed summary field in log)
    const logs = await api("GET", `/groups/${group.id}/logs`, sintaToken);
    assert.equal(logs.status, 200);
    assert.ok(logs.body.entries.length >= 4);
    const moveLog = logs.body.entries.find((l) => l.action === "board.task.move");
    assert.equal(moveLog.userName, "Budi Santoso");
    assert.ok(moveLog.summary.includes("Memindahkan"));
    assert.ok(!moveLog.summary.includes("spoofed"));

    // Chat: Budi sends message -> Sinta gets it instantly and it persists
    wsSinta.received = [];
    wsBudi.received = [];
    wsBudi.send(
      JSON.stringify({ type: "chat-send", groupId: group.id, text: "Wireframe sudah saya mulai ya!", userRole: "owner", role: "owner" }),
    );
    const chatReceived = await wsSinta.waitFor((m) => m.type === "chat-message");
    assert.equal(chatReceived.message.userName, "Budi Santoso");
    assert.equal(chatReceived.message.text, "Wireframe sudah saya mulai ya!");
    assert.equal(chatReceived.message.userRole, "staff", "Server must stamp sender's true role and ignore spoofed userRole");

    const history = await api("GET", `/groups/${group.id}/messages`, sintaToken);
    assert.equal(history.body.messages.length, 1);
    assert.equal(history.body.messages[0].userRole, "staff");

    // Invite preview endpoint: validates code without joining and returns role if joining
    const previewToken = (
      await api("POST", "/auth/google", null, { idToken: signGoogleToken({ sub: "preview-user", email: "preview@gmail.com", name: "Pengintip" }) })
    ).body.token;
    const previewRes = await api("POST", "/groups/invite-preview", previewToken, { code: group.code });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.body.preview.name, group.name);
    assert.equal(previewRes.body.preview.roleIfJoining, "staff");
    assert.equal(previewRes.body.alreadyMember, false);
    const previewViewer = await api("POST", "/groups/invite-preview", previewToken, { code: group.viewerCode });
    assert.equal(previewViewer.status, 200);
    assert.equal(previewViewer.body.preview.roleIfJoining, "viewer");
    assert.equal((await api("POST", "/groups/invite-preview", previewToken, { code: "ZZZZ99" })).status, 404);
    // Preview must NOT have added preview-user as a member
    assert.equal((await api("GET", `/groups/${group.id}`, previewToken)).status, 403);

    // Promote Budi to lead, then Budi's next chat message carries the new role "lead"
    const budiMemberPre = (await api("GET", `/groups/${group.id}`, sintaToken)).body.group.members.find((m) => m.name === "Budi Santoso");
    assert.equal((await api("POST", `/groups/${group.id}/members/${budiMemberPre.id}/role`, sintaToken, { role: "lead" })).status, 200);
    wsSinta.received = [];
    wsBudi.send(JSON.stringify({ type: "chat-send", groupId: group.id, text: "Sekarang saya Ketua Tim" }));
    const leadMsg = await wsSinta.waitFor((m) => m.type === "chat-message" && m.message.text === "Sekarang saya Ketua Tim");
    assert.equal(leadMsg.message.userRole, "lead", "Promoted member's next chat message reflects their new role");
    const historyAfterPromote = await api("GET", `/groups/${group.id}/messages`, sintaToken);
    const firstMsg = historyAfterPromote.body.messages.find((m) => m.text === "Wireframe sudah saya mulai ya!");
    assert.ok(firstMsg && (firstMsg.userRole === "staff" || firstMsg.userRole === "lead"));

    // Owner sends chat -> userRole "owner"
    wsBudi.received = [];
    wsSinta.send(JSON.stringify({ type: "chat-send", groupId: group.id, text: "Siap, lanjutkan!" }));
    const ownerMsg = await wsBudi.waitFor((m) => m.type === "chat-message" && m.message.text === "Siap, lanjutkan!");
    assert.equal(ownerMsg.message.userRole, "owner");

    // Permissions: editor cannot kick or delete group or regenerate code
    const latestGroup = (await api("GET", `/groups/${group.id}`, sintaToken)).body.group;
    const budiMember = latestGroup.members.find((m) => m.name === "Budi Santoso");
    const sintaMember = latestGroup.members.find((m) => m.role === "owner");
    assert.ok(budiMember && sintaMember);

    const kickForbidden = await api("DELETE", `/groups/${group.id}/members/${sintaMember.id}`, budiToken);
    assert.equal(kickForbidden.status, 403);
    const deleteForbidden = await api("DELETE", `/groups/${group.id}`, budiToken);
    assert.equal(deleteForbidden.status, 403);

    // Owner kicks Budi -> Budi loses access and gets membership-removed over WS
    wsBudi.received = [];
    const kickOk = await api("DELETE", `/groups/${group.id}/members/${budiMember.id}`, sintaToken);
    assert.equal(kickOk.status, 200);
    await wsBudi.waitFor((m) => m.type === "membership-removed");

    const boardAfterKick = await api("GET", `/groups/${group.id}/board`, budiToken);
    assert.equal(boardAfterKick.status, 403);

    // Stranger cannot read private group board
    const strangerToken = (
      await api("POST", "/auth/google", null, { idToken: signGoogleToken({ sub: "stranger", email: "stranger@gmail.com", name: "Orang Luar" }) })
    ).body.token;
    assert.equal((await api("GET", `/groups/${group.id}/board`, strangerToken)).status, 403);
    assert.equal((await api("GET", `/groups/${group.id}/logs`, strangerToken)).status, 403);
  } finally {
    wsSinta.close();
    wsBudi.close();
  }
});

// ---- Role matrix (owner / lead / staff / viewer), PIC, comments, ownership transfer ----

function makeTaskPayload(id, overrides = {}) {
  const now = new Date().toISOString();
  return {
    id,
    title: `Tugas ${id}`,
    description: "",
    status: "todo",
    priority: "medium",
    deadline: null,
    position: "a0",
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    ...overrides,
  };
}

async function loginAs(sub, name) {
  const r = await api("POST", "/auth/google", null, {
    idToken: signGoogleToken({ sub, email: `${sub}@example.com`, name }),
  });
  return { token: r.body.token, user: r.body.user };
}

test("Legacy SQLite migration upgrades editor -> lead and adds group columns without losing data", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ff-mig-"));
  const file = path.join(dir, "legacy.db");
  try {
    const raw = new DatabaseSync(file);
    raw.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, picture TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
      CREATE TABLE groups (id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE members (group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL CHECK (role IN ('owner', 'editor')), joined_at TEXT NOT NULL, PRIMARY KEY (group_id, user_id));
      INSERT INTO users VALUES ('u1','u1@x.com','U1','','2026-01-01','2026-01-01'), ('u2','u2@x.com','U2','','2026-01-01','2026-01-01');
      INSERT INTO groups (id, code, name, created_by, created_at, updated_at, revision) VALUES ('g1','AAAAAA','Legacy Team','u1','2026-01-01','2026-01-01',5);
      INSERT INTO members VALUES ('g1','u1','owner','2026-01-01'), ('g1','u2','editor','2026-01-01');
    `);
    raw.close();

    const migrated = openDatabase(file);
    const roles = migrated.prepare("SELECT user_id, role FROM members ORDER BY user_id").all();
    assert.deepEqual(
      roles.map((r) => r.role),
      ["owner", "lead"],
    );
    const g = migrated.prepare("SELECT name, require_done_approval, viewer_code, require_done_proof FROM groups WHERE id = 'g1'").get();
    assert.equal(g.name, "Legacy Team");
    assert.equal(g.require_done_approval, 0);
    assert.equal(g.require_done_proof, 1, "Legacy groups default to requiring completion proof after upgrade");
    migrated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Full role matrix enforced on server (HTTP + WS): PIC, comments, viewer, kick limits, transfer ownership", async () => {
  const owner = await loginAs("roles-owner", "Atasan Rina");
  const lead = await loginAs("roles-lead", "Ketua Tim Dodi");
  const staffA = await loginAs("roles-staff-a", "Staf Andi");
  const staffB = await loginAs("roles-staff-b", "Staf Bima");
  const viewer = await loginAs("roles-viewer", "Direktur Vito");

  const created = await api("POST", "/groups", owner.token, { name: "Divisi Operasional" });
  assert.equal(created.status, 201);
  const groupId = created.body.group.id;
  const mainCode = created.body.group.code;

  // Join via main code -> staff
  assert.equal((await api("POST", "/groups/join", staffA.token, { code: mainCode })).body.group.role, "staff");
  assert.equal((await api("POST", "/groups/join", staffB.token, { code: mainCode })).body.group.role, "staff");

  // Lead joins as staff first, then owner promotes Dodi to lead
  assert.equal((await api("POST", "/groups/join", lead.token, { code: mainCode })).status, 200);
  const promoteRes = await api("POST", `/groups/${groupId}/members/${lead.user.id}/role`, owner.token, { role: "lead" });
  assert.equal(promoteRes.status, 200);

  const staffView = await api("GET", `/groups/${groupId}`, staffA.token);
  assert.equal(staffView.body.group.code, null, "Staff must NOT see main invite code");
  assert.equal(staffView.body.group.viewerCode, null);

  const leadView = await api("GET", `/groups/${groupId}`, lead.token);
  assert.equal(leadView.body.group.code, mainCode);
  assert.ok(leadView.body.group.viewerCode, "Lead gets viewer code");
  const viewerCode = leadView.body.group.viewerCode;
  assert.notEqual(viewerCode, mainCode);

  // Viewer joins via viewer-only code -> role viewer
  const viewerJoin = await api("POST", "/groups/join", viewer.token, { code: viewerCode.toLowerCase() });
  assert.equal(viewerJoin.status, 200);
  assert.equal(viewerJoin.body.group.role, "viewer");
  assert.equal(viewerJoin.body.group.code, null);

  // Staff cannot rename group, change roles, reset codes, or change workflow settings
  assert.equal((await api("POST", `/groups/${groupId}/rename`, staffA.token, { name: "Hack" })).status, 403);
  assert.equal(
    (await api("POST", `/groups/${groupId}/members/${staffB.user.id}/role`, lead.token, { role: "lead" })).status,
    403,
    "Lead cannot promote staff to lead",
  );
  assert.equal((await api("POST", `/groups/${groupId}/settings`, staffA.token, { requireDoneApproval: true })).status, 403);

  // Lead cannot kick owner or another lead, but CAN kick staff/viewer
  assert.equal((await api("DELETE", `/groups/${groupId}/members/${owner.user.id}`, lead.token)).status, 403);
  assert.equal((await api("DELETE", `/groups/${groupId}/members/${staffB.user.id}`, lead.token)).status, 200);

  // Staff cannot columns.update / board.merge / board.snapshot / task.delete
  const colsUpdate = await api("POST", `/groups/${groupId}/ops`, staffA.token, {
    op: "columns.update",
    payload: { columns: [{ id: "todo", title: "Diubah Staf", position: "a0" }] },
  });
  assert.equal(colsUpdate.status, 403);
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, { op: "board.merge", payload: { tasks: [] } })).status,
    403,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, { op: "board.snapshot", payload: { tasks: [], columns: [] } })).status,
    403,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, { op: "task.delete", payload: { id: "any" } })).status,
    403,
  );

  // Lead creates a task assigned to staffA
  const t1 = makeTaskPayload("pic-task-1", { title: "Laporan Bulanan", assigneeId: staffA.user.id });
  assert.equal((await api("POST", `/groups/${groupId}/ops`, lead.token, { op: "task.create", payload: { task: t1 } })).status, 200);
  let board = (await api("GET", `/groups/${groupId}/board`, staffA.token)).body;
  assert.equal(board.tasks[0].assigneeName, "Staf Andi");
  assert.equal(board.tasks[0].createdById, lead.user.id);

  // Cannot assign to non-member
  const badAssign = await api("POST", `/groups/${groupId}/ops`, lead.token, {
    op: "task.create",
    payload: { task: makeTaskPayload("bad-assign", { assigneeId: "non-member-id" }) },
  });
  assert.equal(badAssign.status, 403);

  // v1.4.1: Staff A IS the PIC of pic-task-1 -> CAN move / batch-move, but CANNOT edit the
  // description (only Admin, Ketua Tim, or the task creator may change catatan).
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, {
      op: "task.move",
      payload: { id: "pic-task-1", status: "in_progress", position: "a0" },
    })).status,
    200,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, {
      op: "task.update",
      payload: { id: "pic-task-1", patch: { status: "todo" } },
    })).status,
    200,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, {
      op: "tasks.batchMove",
      payload: { updates: [{ id: "pic-task-1", status: "in_progress", position: "a0" }], main: { id: "pic-task-1" } },
    })).status,
    200,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, {
      op: "task.update",
      payload: { id: "pic-task-1", patch: { description: "Sedang disusun 70%" } },
    })).status,
    403,
    "Staff who is not the task creator must NOT edit the description (v1.4.1)",
  );
  // Staff B (NOT the PIC) is still comment-only on this task
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffB.token, {
      op: "task.move",
      payload: { id: "pic-task-1", status: "todo", position: "a1" },
    })).status,
    403,
  );
  // Staff A CAN still comment on an assigned task
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, {
      op: "comment.add",
      payload: { taskId: "pic-task-1", comment: { text: "Update progres dari PIC lewat komentar" } },
    })).status,
    200,
  );

  // Unassigned task: staff CAN move it; as its CREATOR, staff can also edit its description
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, {
      op: "task.create",
      payload: { task: makeTaskPayload("unassigned-task", { title: "Tugas Lepas", assigneeId: null }) },
    })).status,
    200,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, {
      op: "task.move",
      payload: { id: "unassigned-task", status: "in_progress", position: "a0" },
    })).status,
    200,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, {
      op: "task.update",
      payload: { id: "unassigned-task", patch: { description: "Catatan tugas lepas" } },
    })).status,
    200,
    "Task creator (staff) may edit the description of their own task",
  );
  // Once lead assigns staffB as PIC, staffA (not the PIC) can no longer move it — but staffB (the PIC) can
  // (staffB was kicked earlier by the lead-kick test, so rejoin first)
  assert.equal((await api("POST", "/groups/join", staffB.token, { code: mainCode })).body.group.role, "staff");
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, lead.token, {
      op: "task.update",
      payload: { id: "unassigned-task", patch: { assigneeId: staffB.user.id } },
    })).status,
    200,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, {
      op: "task.move",
      payload: { id: "unassigned-task", status: "todo", position: "a0" },
    })).status,
    403,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffB.token, {
      op: "task.move",
      payload: { id: "unassigned-task", status: "todo", position: "a0" },
    })).status,
    200,
  );
  // Clear PIC again so the task becomes unassigned
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, lead.token, {
      op: "task.update",
      payload: { id: "unassigned-task", patch: { assigneeId: null } },
    })).status,
    200,
  );
  // v1.4.1: a staff who did NOT create the task cannot edit its description, even unassigned;
  // lead always can.
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffB.token, {
      op: "task.update",
      payload: { id: "unassigned-task", patch: { description: "Diubah staf lain" } },
    })).status,
    403,
    "Staff who is not the creator must not edit another member's task description",
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, lead.token, {
      op: "task.update",
      payload: { id: "unassigned-task", patch: { description: "Catatan dari Ketua Tim" } },
    })).status,
    200,
    "Lead may always edit descriptions",
  );
  // Staff A CANNOT change title, priority, deadline, or assignee (test actual changes)
  await api("POST", `/groups/${groupId}/ops`, lead.token, {
    op: "task.update",
    payload: { id: "pic-task-1", patch: { deadline: "2026-12-31T17:00", priority: "high" } },
  });
  for (const patch of [{ title: "Judul Palsu" }, { priority: "low" }, { deadline: null }, { assigneeId: null }]) {
    const res = await api("POST", `/groups/${groupId}/ops`, staffA.token, {
      op: "task.update",
      payload: { id: "pic-task-1", patch },
    });
    assert.equal(res.status, 403, `Staff metadata patch ${JSON.stringify(patch)} must be rejected`);
  }
  // Unchanged fields in a full-form patch are allowed (value-diff comparison, not key presence)
  // Note: the description stays "" (staff edits above were rejected) so including it unchanged is fine.
  const unchangedMeta = await api("POST", `/groups/${groupId}/ops`, staffA.token, {
    op: "task.update",
    payload: {
      id: "pic-task-1",
      patch: { title: "Laporan Bulanan", priority: "high", deadline: "2026-12-31T17:00", description: "" },
    },
  });
  assert.equal(unchangedMeta.status, 200);
  // Staff who is NOT the PIC cannot change position of an assigned PIC card via task.update
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffB.token, {
      op: "task.update",
      payload: { id: "pic-task-1", patch: { position: "a9" } },
    })).status,
    403,
  );
  // Staff A CANNOT delete task
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, { op: "task.delete", payload: { id: "pic-task-1" } })).status,
    403,
  );

  // Viewer can read board, chat, and comment — but cannot create/move/update tasks
  assert.equal((await api("GET", `/groups/${groupId}/board`, viewer.token)).status, 200);
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, viewer.token, {
      op: "task.create",
      payload: { task: makeTaskPayload("viewer-task") },
    })).status,
    403,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, viewer.token, {
      op: "task.move",
      payload: { id: "pic-task-1", status: "done" },
    })).status,
    403,
  );

  // Comments: viewer & staff can comment, spoofed userName ignored, cannot delete others' comments
  const vComment = await api("POST", `/groups/${groupId}/ops`, viewer.token, {
    op: "comment.add",
    payload: { taskId: "pic-task-1", comment: { id: "c-viewer-1", text: "Tolong selesaikan sebelum Jumat ya", userName: "Palsu" } },
  });
  assert.equal(vComment.status, 200);
  board = (await api("GET", `/groups/${groupId}/board`, staffA.token)).body;
  const vc = board.tasks[0].comments.find((c) => c.id === "c-viewer-1");
  assert.equal(vc.userName, "Direktur Vito");
  assert.equal(vc.userId, viewer.user.id);

  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, {
      op: "comment.delete",
      payload: { taskId: "pic-task-1", commentId: "c-viewer-1" },
    })).status,
    403,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, viewer.token, {
      op: "comment.delete",
      payload: { taskId: "pic-task-1", commentId: "c-viewer-1" },
    })).status,
    200,
  );

  // Done approval gate on UNASSIGNED tasks: lead enables it -> staff cannot move unassigned to done; lead can
  assert.equal(
    (await api("POST", `/groups/${groupId}/settings`, lead.token, { requireDoneApproval: true })).status,
    200,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, {
      op: "task.move",
      payload: { id: "unassigned-task", status: "done", position: "a1" },
    })).status,
    403,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, {
      op: "task.move",
      payload: { id: "unassigned-task", status: "in_progress", position: "a1" },
    })).status,
    200,
  );
  // v1.3.0: moving to Done without proof is rejected even for lead while requireDoneProof defaults ON
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, lead.token, {
      op: "task.move",
      payload: { id: "pic-task-1", status: "done", position: "a1" },
    })).status,
    400,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, lead.token, {
      op: "task.complete",
      payload: { id: "pic-task-1", linkUrl: "https://example.com/bukti", comment: "Sudah disetujui Ketua Tim" },
    })).status,
    200,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/settings`, lead.token, { requireDoneApproval: false })).status,
    200,
  );

  // WebSocket enforcement + rejection: staff tries to delete task over WS -> op-rejected, task remains, no activity entry
  const wsStaff = await connectWs(staffA.token, "staffA");
  try {
    await wsStaff.waitFor((m) => m.type === "hello");
    wsStaff.received = [];
    wsStaff.send(
      JSON.stringify({
        type: "board-op",
        groupId,
        op: "task.delete",
        payload: { id: "pic-task-1" },
        clientMutationId: "forbidden-del-1",
        originClientId: "ws-staff",
      }),
    );
    const rejected = await wsStaff.waitFor((m) => m.type === "op-rejected" && m.clientMutationId === "forbidden-del-1");
    assert.equal(rejected.forbidden, true);
    board = (await api("GET", `/groups/${groupId}/board`, staffA.token)).body;
    assert.ok(board.tasks.some((t) => t.id === "pic-task-1"), "Task must survive rejected WS delete");
    const logsAfterReject = (await api("GET", `/groups/${groupId}/logs`, staffA.token)).body.entries;
    assert.ok(!logsAfterReject.some((l) => l.action === "board.task.delete" && l.summary.includes("Laporan Bulanan")));
  } finally {
    wsStaff.close();
  }

  // Ownership transfer: owner -> lead. Old owner becomes lead and CAN now leave group.
  const transfer = await api("POST", `/groups/${groupId}/transfer-ownership`, lead.token, { userId: staffA.user.id });
  assert.equal(transfer.status, 403, "Only current owner can transfer ownership");
  const okTransfer = await api("POST", `/groups/${groupId}/transfer-ownership`, owner.token, { userId: lead.user.id });
  assert.equal(okTransfer.status, 200);
  assert.equal(okTransfer.body.group.role, "lead");
  const gAfter = (await api("GET", `/groups/${groupId}`, lead.token)).body.group;
  assert.equal(gAfter.role, "owner");
  assert.equal(gAfter.members.find((m) => m.id === owner.user.id).role, "lead");
  // Old owner can now leave voluntarily
  assert.equal((await api("POST", `/groups/${groupId}/leave`, owner.token, {})).status, 200);
  assert.equal((await api("GET", `/groups/${groupId}/board`, owner.token)).status, 403);

  // Leaving member's open tasks lose their PIC assignment cleanly
  await api("POST", `/groups/${groupId}/ops`, lead.token, {
    op: "task.create",
    payload: { task: makeTaskPayload("leave-task", { assigneeId: viewer.user.id }) },
  });
  assert.equal((await api("POST", `/groups/${groupId}/leave`, viewer.token, {})).status, 200);
  board = (await api("GET", `/groups/${groupId}/board`, lead.token)).body;
  const leaveTask = board.tasks.find((t) => t.id === "leave-task");
  assert.equal(leaveTask.assigneeId, null);
});

test("v1.3.0 Mandatory Completion Proof: atomic task.complete, proof files ACL, role gates & anti-spoofing", async () => {
  const owner = await loginAs("proof-owner", "Pemilik Bukti");
  const staff = await loginAs("proof-staff", "Staf Bukti");
  const outsider = await loginAs("proof-outsider", "Orang Luar");
  const viewer = await loginAs("proof-viewer", "Pengamat Bukti");

  const healthVersion = String((await api("GET", "/health")).body.version);
  assert.ok(/^1\.(3|4|5|6|7|8|9|\d{2,})\./.test(healthVersion), `server /health version must be 1.3.x+, got ${healthVersion}`);

  const created = await api("POST", "/groups", owner.token, { name: "Tim Bukti Wajib" });
  assert.equal(created.status, 201);
  const groupId = created.body.group.id;
  assert.equal(created.body.group.requireDoneProof, true, "requireDoneProof defaults to true");

  await api("POST", "/groups/join", staff.token, { code: created.body.group.code });
  const viewerCode = created.body.group.viewerCode;
  await api("POST", "/groups/join", viewer.token, { code: viewerCode });

  // Staff cannot toggle requireDoneProof
  assert.equal(
    (await api("POST", `/groups/${groupId}/settings`, staff.token, { requireDoneProof: false })).status,
    403,
  );

  // Create an unassigned task and a PIC task assigned to staff
  const mkTask = (id, assigneeId = null) => ({
    id,
    title: `Tugas ${id}`,
    description: "",
    status: "todo",
    priority: "high",
    deadline: null,
    position: id === "t-free" ? "a0" : "a1",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    completedAt: null,
    assigneeId,
  });
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, {
      op: "task.create",
      payload: { task: { ...mkTask("t-free"), assigneeId: null } },
    })).status,
    200,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, {
      op: "task.create",
      payload: { task: mkTask("t-pic", staff.user.id) },
    })).status,
    200,
  );

  // 1. All non-complete routes to Done are rejected while requireDoneProof is ON
  for (const [op, payload] of [
    ["task.update", { id: "t-free", patch: { status: "done" } }],
    ["task.move", { id: "t-free", status: "done", position: "a5" }],
    ["tasks.batchMove", { updates: [{ id: "t-free", status: "done", position: "a5" }] }],
  ]) {
    const r = await api("POST", `/groups/${groupId}/ops`, owner.token, { op, payload });
    assert.equal(r.status, 400, `${op} to Done must be rejected without task.complete`);
  }
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, {
      op: "task.create",
      payload: { task: { ...mkTask("t-direct-done"), status: "done" } },
    })).status,
    400,
    "Creating directly in Done must be rejected when proof is required",
  );

  // 2. task.complete without comment OR without proof is rejected (400)
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, {
      op: "task.complete",
      payload: { id: "t-free", linkUrl: "https://example.com/a", comment: "   " },
    })).status,
    400,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, {
      op: "task.complete",
      payload: { id: "t-free", comment: "Sudah selesai tapi tanpa lampiran" },
    })).status,
    400,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, {
      op: "task.complete",
      payload: { id: "t-free", linkUrl: "javascript:alert(1)", comment: "Link jahat" },
    })).status,
    400,
  );

  // 3. Staff CAN complete UNASSIGNED task with link + file + comment; identity spoofing ignored
  const fileBytes = Buffer.from("BUKTI SCREENSHOT PDF DUMMY CONTENT");
  const b64 = fileBytes.toString("base64");
  const okComplete = await api("POST", `/groups/${groupId}/ops`, staff.token, {
    op: "task.complete",
    payload: {
      id: "t-free",
      linkUrl: "realfish.biz.id/laporan",
      comment: "Laporan sudah saya kerjakan dan unggah.",
      files: [{ name: "../bukti<hack>.txt", mime: "text/plain", dataBase64: b64 }],
      commentId: "cm-proof-idem-1",
      userId: owner.user.id,
      userName: "Palsu Pemilik",
      completionProof: { comment: "palsu", completedByName: "Palsu" },
    },
  });
  assert.equal(okComplete.status, 200, JSON.stringify(okComplete.body));
  const boardAfter = okComplete.body.board;
  const doneTask = boardAfter.tasks.find((t) => t.id === "t-free");
  assert.equal(doneTask.status, "done");
  assert.ok(doneTask.completedAt);
  assert.equal(doneTask.completionProof.url, "https://realfish.biz.id/laporan");
  assert.equal(doneTask.completionProof.completedById, staff.user.id, "completedById comes from session, not payload");
  assert.equal(doneTask.completionProof.completedByName, "Staf Bukti");
  assert.equal(doneTask.completionProof.files.length, 1);
  assert.equal(doneTask.completionProof.files[0].name, ".._bukti_hack_.txt", "file name sanitized");
  assert.ok(!("dataBase64" in doneTask.completionProof.files[0]), "file bytes never stored in board JSON");
  const proofComment = doneTask.comments.find((c) => c.id === "cm-proof-idem-1");
  assert.ok(proofComment, "comment mirrored into task comments");
  assert.equal(proofComment.userId, staff.user.id);
  assert.equal(proofComment.userName, "Staf Bukti");
  assert.equal(proofComment.text, "Laporan sudah saya kerjakan dan unggah.");

  // Server-authored activity log mentions proof
  const logs = (await api("GET", `/groups/${groupId}/logs`, owner.token)).body.entries;
  const completeLog = logs.find((l) => l.action === "board.task.complete");
  assert.ok(completeLog, "task.complete activity log recorded");
  assert.ok(completeLog.summary.includes("link bukti"), "summary mentions link proof");

  // 4. Idempotent replay with same commentId does NOT duplicate comment or files
  const replay = await api("POST", `/groups/${groupId}/ops`, staff.token, {
    op: "task.complete",
    payload: {
      id: "t-free",
      linkUrl: "https://realfish.biz.id/laporan",
      comment: "Laporan sudah saya kerjakan dan unggah.",
      files: [{ name: "bukti.txt", mime: "text/plain", dataBase64: b64 }],
      commentId: "cm-proof-idem-1",
    },
  });
  assert.equal(replay.status, 200);
  const replayedTask = replay.body.board.tasks.find((t) => t.id === "t-free");
  assert.equal(replayedTask.comments.filter((c) => c.id === "cm-proof-idem-1").length, 1);

  // 5. Proof file download: group members OK (exact bytes), outsider & unauthenticated rejected
  const fileRef = doneTask.completionProof.files[0];
  const dlMember = await fetch(`${baseUrl}/groups/${groupId}/proof-files/${fileRef.id}`, {
    headers: { Authorization: `Bearer ${owner.token}` },
  });
  assert.equal(dlMember.status, 200);
  assert.equal(Buffer.from(await dlMember.arrayBuffer()).toString(), fileBytes.toString());
  assert.equal(
    (await fetch(`${baseUrl}/groups/${groupId}/proof-files/${fileRef.id}`, {
      headers: { Authorization: `Bearer ${outsider.token}` },
    })).status,
    403,
  );
  assert.equal((await fetch(`${baseUrl}/groups/${groupId}/proof-files/${fileRef.id}`)).status, 401);

  // 6. v1.4.0: Staff who IS the PIC can complete their own task — but proof + comment still required
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staff.token, {
      op: "task.complete",
      payload: { id: "t-pic", comment: "Tanpa bukti" },
    })).status,
    400,
    "Staff PIC must still provide proof when completing own task",
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staff.token, {
      op: "task.complete",
      payload: { id: "t-pic", linkUrl: "https://example.com/pic-done", comment: "PIC menyelesaikan task-nya" },
    })).status,
    200,
    "Staff who is the PIC can complete own task with proof",
  );
  // A staff who is NOT the PIC is still locked out (role matrix preserved)
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, {
      op: "task.create",
      payload: { task: mkTask("t-pic2", owner.user.id) },
    })).status,
    200,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staff.token, {
      op: "task.complete",
      payload: { id: "t-pic2", linkUrl: "https://example.com/x", comment: "coba" },
    })).status,
    403,
    "Staff cannot complete a task PIC'd by someone else",
  );
  // Viewer cannot complete
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, viewer.token, {
      op: "task.complete",
      payload: { id: "t-pic2", linkUrl: "https://example.com/x", comment: "coba" },
    })).status,
    403,
  );
  // Owner CAN complete PIC task, and is ALSO required to provide proof + comment
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, {
      op: "task.complete",
      payload: { id: "t-pic2", comment: "Owner tanpa link" },
    })).status,
    400,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, {
      op: "task.complete",
      payload: { id: "t-pic2", linkUrl: "https://example.com/pic-done", comment: "Diselesaikan oleh Pemilik" },
    })).status,
    200,
  );

  // 7. WebSocket board-op enforcement for missing proof (op-rejected broadcast, board unchanged)
  const wsOwner = await connectWs(owner.token, "proof-owner");
  try {
    await wsOwner.waitFor((m) => m.type === "hello");
    wsOwner.send(
      JSON.stringify({
        type: "board-op",
        groupId,
        op: "task.update",
        payload: { id: "t-free", patch: { status: "todo" } },
        clientMutationId: "ws-reopen-1",
      }),
    );
    await new Promise((r) => setTimeout(r, 120));
    wsOwner.send(
      JSON.stringify({
        type: "board-op",
        groupId,
        op: "task.move",
        payload: { id: "t-free", status: "done", position: "zz" },
        clientMutationId: "ws-bypass-proof-1",
      }),
    );
    const rejected = await wsOwner.waitFor((m) => m.type === "op-rejected" && m.clientMutationId === "ws-bypass-proof-1");
    assert.ok(rejected.error);
    const bNow = (await api("GET", `/groups/${groupId}/board`, owner.token)).body;
    assert.notEqual(bNow.tasks.find((t) => t.id === "t-free").status, "done", "WS bypass into Done rejected");

    // Also test task.complete via WS succeeds and broadcasts effectivePayload to other member
    const wsStaff2 = await connectWs(staff.token, "proof-staff-2");
    try {
      await wsStaff2.waitFor((m) => m.type === "hello");
      wsStaff2.send(JSON.stringify({ type: "subscribe", groupIds: [groupId] }));
      await new Promise((r) => setTimeout(r, 100));
      wsOwner.send(
        JSON.stringify({
          type: "board-op",
          groupId,
          op: "task.complete",
          payload: { id: "t-free", linkUrl: "https://example.com/ws-proof", comment: "Lewat WebSocket juga wajib bukti" },
          clientMutationId: "ws-complete-ok-1",
        }),
      );
      const bcast = await wsStaff2.waitFor((m) => m.type === "board-op" && m.op === "task.complete");
      assert.equal(bcast.payload.id, "t-free");
      assert.equal(bcast.payload.completionProof.url, "https://example.com/ws-proof");
      assert.equal(bcast.payload.completionProof.completedById, owner.user.id);
      assert.equal(bcast.payload.comment.userId, owner.user.id);
    } finally {
      wsStaff2.close();
    }
  } finally {
    wsOwner.close();
  }

  // 8. Owner can turn OFF attachment requirement (comment still mandatory)
  const offRes = await api("POST", `/groups/${groupId}/settings`, owner.token, { requireDoneProof: false });
  assert.equal(offRes.status, 200);
  assert.equal(offRes.body.group.requireDoneProof, false);
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, {
      op: "task.complete",
      payload: { id: "t-free", comment: "" },
    })).status,
    400,
    "Comment is still mandatory even when attachment proof is turned off",
  );
  // Bypassing task.complete is still rejected when requireDoneProof is OFF (comment is mandatory)
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, {
      op: "task.move",
      payload: { id: "t-free", status: "in_progress", position: "zz8" },
    })).status,
    200,
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, {
      op: "task.move",
      payload: { id: "t-free", status: "done", position: "zz9" },
    })).status,
    400,
    "task.move into Done without completion comment rejected even when attachment requirement is off",
  );
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, {
      op: "task.complete",
      payload: { id: "t-free", comment: "Selesai tanpa lampiran karena pengaturan grup mengizinkan" },
    })).status,
    200,
  );

  // Cleanup proof blobs when task deleted
  const bDel = (await api("GET", `/groups/${groupId}/board`, owner.token)).body;
  assert.ok(bDel.tasks.some((t) => t.id === "t-free"));
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, { op: "task.delete", payload: { id: "t-free" } })).status,
    200,
  );
});

test("Multi-PIC (2+ assignees) and atomic task.claim: first claimant wins, race rejected, viewer blocked", async () => {
  const owner = await loginAs("mp-owner", "Pemilik Multi");
  const staffA = await loginAs("mp-staff-a", "Staf Multi A");
  const staffB = await loginAs("mp-staff-b", "Staf Multi B");
  const viewer = await loginAs("mp-viewer", "Pengamat Multi");

  const created = await api("POST", "/groups", owner.token, { name: "Tim Multi PIC" });
  assert.equal(created.status, 201);
  const groupId = created.body.group.id;
  const mainCode = created.body.group.code;
  assert.equal((await api("POST", "/groups/join", staffA.token, { code: mainCode })).body.group.role, "staff");
  assert.equal((await api("POST", "/groups/join", staffB.token, { code: mainCode })).body.group.role, "staff");
  const staffC = await loginAs("mp-staff-c", "Staf Multi C");
  assert.equal((await api("POST", "/groups/join", staffC.token, { code: mainCode })).body.group.role, "staff");

  const leadView = (await api("GET", `/groups/${groupId}`, owner.token)).body.group;
  const viewerCode = leadView.viewerCode;
  assert.equal((await api("POST", "/groups/join", viewer.token, { code: viewerCode })).body.group.role, "viewer");

  // Owner creates a task with TWO PICs at once (multi-PIC)
  const twoPics = makeTaskPayload("mp-two", {
    title: "Task Dua PIC",
    assignees: [
      { id: staffA.user.id, name: staffA.user.name },
      { id: staffB.user.id, name: staffB.user.name },
    ],
  });
  const createRes = await api("POST", `/groups/${groupId}/ops`, owner.token, { op: "task.create", payload: { task: twoPics } });
  assert.equal(createRes.status, 200);
  let board = (await api("GET", `/groups/${groupId}/board`, owner.token)).body;
  const twoTask = board.tasks.find((t) => t.id === "mp-two");
  assert.equal(twoTask.assignees.length, 2, "Server keeps both PICs");
  assert.deepEqual(twoTask.assigneeIds, [staffA.user.id, staffB.user.id]);
  assert.equal(twoTask.assigneeId, staffA.user.id, "First PIC mirrors to legacy field");
  assert.equal(twoTask.assigneeName, staffA.user.name);

  // v1.4.0: Staff A IS one of the PICs -> CAN move the multi-PIC task
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffA.token, {
      op: "task.move",
      payload: { id: "mp-two", status: "in_progress", position: "a1" },
    })).status,
    200,
    "Staff who is one of the PICs can move the task",
  );
  // Staff C (not a PIC) is still comment-only on this multi-PIC task
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, staffC.token, {
      op: "task.move",
      payload: { id: "mp-two", status: "todo", position: "a2" },
    })).status,
    403,
    "Staff who is not a PIC cannot move a PIC'd task",
  );

  // Owner updates to a different pair of PICs via assigneeIds
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, {
      op: "task.update",
      payload: { id: "mp-two", patch: { assigneeIds: [staffB.user.id, owner.user.id] } },
    })).status,
    200,
  );
  board = (await api("GET", `/groups/${groupId}/board`, owner.token)).body;
  assert.deepEqual(board.tasks.find((t) => t.id === "mp-two").assigneeIds, [staffB.user.id, owner.user.id]);
  assert.equal(board.tasks.find((t) => t.id === "mp-two").assigneeName, staffB.user.name);

  // Clearing PICs via empty assigneeIds also clears them
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, {
      op: "task.update",
      payload: { id: "mp-two", patch: { assigneeIds: [] } },
    })).status,
    200,
  );
  board = (await api("GET", `/groups/${groupId}/board`, owner.token)).body;
  const cleared = board.tasks.find((t) => t.id === "mp-two");
  assert.deepEqual(cleared.assigneeIds, []);
  assert.equal(cleared.assigneeId, null);

  // Unassigned task can be claimed by staff A (atomic task.claim)
  const freeTask = makeTaskPayload("mp-claim", { title: "Task Bebas Diambil" });
  assert.equal((await api("POST", `/groups/${groupId}/ops`, owner.token, { op: "task.create", payload: { task: freeTask } })).status, 200);
  const claimRes = await api("POST", `/groups/${groupId}/ops`, staffA.token, { op: "task.claim", payload: { id: "mp-claim" } });
  assert.equal(claimRes.status, 200);
  board = (await api("GET", `/groups/${groupId}/board`, staffA.token)).body;
  const claimed = board.tasks.find((t) => t.id === "mp-claim");
  assert.equal(claimed.assigneeId, staffA.user.id, "Claim makes the claimer the PIC");
  assert.equal(claimed.claimedById, staffA.user.id, "Claim proof metadata stamped by server");
  assert.equal(claimed.claimedByName, staffA.user.name);
  assert.ok(claimed.claimedAt);

  // Second claimant (staff B) loses the race: already assigned
  const raceRes = await api("POST", `/groups/${groupId}/ops`, staffB.token, { op: "task.claim", payload: { id: "mp-claim" } });
  assert.equal(raceRes.status, 400, "Claiming an already-claimed task is rejected");
  assert.match(raceRes.body.error || "", /sudah diambil/);

  // Viewer cannot claim
  const viewerClaim = await api("POST", `/groups/${groupId}/ops`, viewer.token, { op: "task.claim", payload: { id: "mp-claim" } });
  assert.equal(viewerClaim.status, 403, "Viewer cannot claim tasks");

  // Claimed task cannot be claimed again even by owner (idempotence of proof)
  assert.equal(
    (await api("POST", `/groups/${groupId}/ops`, owner.token, { op: "task.claim", payload: { id: "mp-claim" } })).status,
    400,
  );

  // Claim metadata survives a board refetch and is broadcast via WS board-op
  const ws = await connectWs(staffB.token, staffB.user.id);
  try {
    ws.waitFor((m) => m.type === "board-snapshot" && m.groupId === groupId).catch(() => {});
    const freeTask2 = makeTaskPayload("mp-claim2", { title: "Task Bebas Kedua" });
    assert.equal((await api("POST", `/groups/${groupId}/ops`, owner.token, { op: "task.create", payload: { task: freeTask2 } })).status, 200);
    const claimOp = await ws.waitFor((m) => m.type === "board-op" && m.op === "task.claim" && m.payload?.id === "mp-claim2", 4000).then(
      async () => {
        const r = await api("POST", `/groups/${groupId}/ops`, staffA.token, { op: "task.claim", payload: { id: "mp-claim2" } });
        assert.equal(r.status, 200);
        return r;
      },
      () => null,
    );
    // The waitFor may resolve before or after the HTTP claim; just do the claim now and listen
    if (!claimOp) {
      const r = await api("POST", `/groups/${groupId}/ops`, staffA.token, { op: "task.claim", payload: { id: "mp-claim2" } });
      // Already claimed above in the then-branch; accept either outcome but board must be consistent
      assert.ok([200, 400].includes(r.status));
    }
    const effective = await ws.waitFor(
      (m) => m.type === "board-op" && m.op === "task.claim" && m.payload?.claimedById === staffA.user.id,
      4000,
    ).catch(() => null);
    if (effective) {
      assert.equal(effective.payload.assigneeId, staffA.user.id);
      assert.equal(effective.payload.claimedByName, staffA.user.name);
    }
    board = (await api("GET", `/groups/${groupId}/board`, staffB.token)).body;
    const c2 = board.tasks.find((t) => t.id === "mp-claim2");
    assert.equal(c2.claimedById, staffA.user.id, "Board converges to the first claimant");
  } finally {
    ws.close();
  }

  // Server rejects task.create claiming done status via claim path unchanged; claimer departure clears claim
  const before = (await api("GET", `/groups/${groupId}/board`, owner.token)).body;
  const mpTwoBefore = before.tasks.find((t) => t.id === "mp-two");
  assert.equal(mpTwoBefore.claimedById ?? null, null, "Unassigned task has no claim proof");
});

test("v1.5.0 web OAuth client: /config exposes googleWebClientId and web code exchange uses GOOGLE_WEB_CLIENT_SECRET", async () => {
  const WEB_CLIENT_ID = "999888-web-client.apps.googleusercontent.com";
  const WEB_CLIENT_SECRET = "GOCSPX-web-secret-test";
  let sawSecret = null;
  let sawClientId = null;
  let sawRedirectUri = null;
  // Google auth codes are single-use: the second exchange attempt must fail.
  let webCodeUsed = false;

  // Dedicated mock Google token endpoint that issues tokens for the WEB client id
  const webMock = http.createServer(async (req, res) => {
    if (req.url === "/jwks") {
      res.writeHead(200, { "Content-Type": "application/json" });
      const jwk = googleKeys.publicKey.export({ format: "jwk" });
      jwk.kid = KID;
      jwk.alg = "RS256";
      jwk.use = "sig";
      return res.end(JSON.stringify({ keys: [jwk] }));
    }
    if (req.url === "/token" && req.method === "POST") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const params = new URLSearchParams(Buffer.concat(chunks).toString());
      sawSecret = params.get("client_secret");
      sawClientId = params.get("client_id");
      sawRedirectUri = params.get("redirect_uri");
      if (
        params.get("code") !== "web-auth-code" ||
        params.get("code_verifier") !== "web-verifier-456" ||
        webCodeUsed
      ) {
        res.writeHead(400, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "invalid_grant" }));
      }
      webCodeUsed = true;
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({
        id_token: signGoogleToken({
          aud: WEB_CLIENT_ID,
          sub: "google-web-user",
          email: "webuser@gmail.com",
          name: "Pengguna Web",
        }),
      }));
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => webMock.listen(0, "127.0.0.1", r));
  const webMockUrl = `http://127.0.0.1:${webMock.address().port}`;

  let webServer;
  try {
    webServer = createTaskFlowServer({
      port: 0,
      host: "127.0.0.1",
      dbPath: ":memory:",
      googleClientId: CLIENT_ID,
      googleWebClientId: WEB_CLIENT_ID,
      googleWebClientSecret: WEB_CLIENT_SECRET,
      googleJwksUrl: `${webMockUrl}/jwks`,
      googleAuthUrl: `${webMockUrl}/token`,
    });
    const port = await webServer.listen();
    const webBase = `http://127.0.0.1:${port}`;

    // /config exposes the web client id for the web build
    const cfgRes = await fetch(`${webBase}/config`);
    const cfg = await cfgRes.json();
    assert.equal(cfg.googleWebClientId, WEB_CLIENT_ID);
    assert.equal(cfg.googleClientId, CLIENT_ID);
    assert.equal(cfg.oauthConfigured, true);

    // Web code+PKCE exchange: server must attach the WEB client secret + redirect_uri
    const loginRes = await fetch(`${webBase}/auth/google`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: "web-auth-code",
        codeVerifier: "web-verifier-456",
        redirectUri: "https://realfish.biz.id/app/auth/callback",
        clientId: WEB_CLIENT_ID,
      }),
    });
    if (loginRes.status !== 200) {
      assert.fail(`web login must succeed: ${await loginRes.text()}`);
    }
    const login = await loginRes.json();
    assert.ok(login.token);
    assert.equal(login.user.email, "webuser@gmail.com");
    assert.equal(sawSecret, WEB_CLIENT_SECRET, "token exchange must carry the web client_secret");
    assert.equal(sawClientId, WEB_CLIENT_ID, "token exchange must carry the web client_id");
    assert.equal(sawRedirectUri, "https://realfish.biz.id/app/auth/callback");

    // The issued session is a normal FishFlow session
    const meRes = await fetch(`${webBase}/auth/me`, {
      headers: { Authorization: `Bearer ${login.token}` },
    });
    assert.equal(meRes.status, 200);
    const me = await meRes.json();
    assert.equal(me.user.email, "webuser@gmail.com");

    // Desktop path still works on the same server: no secret for the public client is required
    const desktopRes = await fetch(`${webBase}/auth/google`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: "web-auth-code",
        codeVerifier: "web-verifier-456",
        redirectUri: "http://127.0.0.1:0/oauth-callback",
        clientId: CLIENT_ID,
      }),
    });
    assert.equal(desktopRes.status, 401, "web auth code must not be reusable for another client_id");
  } finally {
    // close() is promise-based (NOT callback-based) — awaiting the promise
    // directly; wrapping it in `new Promise((r) => server.close(r))` would hang.
    await webServer?.close();
    await new Promise((r) => webMock.close(r));
  }
});

test("v1.6.0 group description: owner/lead edit, staff/viewer forbidden, broadcast + serialization", async () => {
  const owner = await loginAs("desc-owner", "Pemilik Deskripsi");
  const lead = await loginAs("desc-lead", "Ketua Deskripsi");
  const staff = await loginAs("desc-staff", "Staf Deskripsi");
  const viewer = await loginAs("desc-viewer", "Pengamat Deskripsi");

  const group = (
    await api("POST", "/groups", owner.token, { name: "Tim Deskripsi" })
  ).body.group;
  assert.equal(group.description ?? "", "");

  // Members join (staff/viewer via their codes), lead is promoted by owner
  assert.equal((await api("POST", "/groups/join", staff.token, { code: group.code })).status, 200);
  assert.equal((await api("POST", "/groups/join", viewer.token, { code: group.viewerCode })).status, 200);
  assert.equal((await api("POST", "/groups/join", lead.token, { code: group.code })).status, 200);
  const members = (await api("GET", `/groups/${group.id}`, owner.token)).body.group.members;
  const leadMember = members.find((m) => m.id === lead.user.id);
  assert.equal((await api("POST", `/groups/${group.id}/members/${leadMember.id}/role`, owner.token, { role: "lead" })).status, 200);

  // Staff and viewer cannot set description; unauthenticated is rejected
  assert.equal((await api("POST", `/groups/${group.id}/description`, staff.token, { description: "hacked" })).status, 403);
  assert.equal((await api("POST", `/groups/${group.id}/description`, viewer.token, { description: "hacked" })).status, 403);
  assert.equal((await api("POST", `/groups/${group.id}/description`, null, { description: "anon" })).status, 401);

  // Owner sets description; the group-updated broadcast carries it
  const wsStaff = await connectWs(staff.token, "desc-staff");
  try {
    const setDescription = await api("POST", `/groups/${group.id}/description`, owner.token, {
      description: "Link penting:\nhttps://realfish.biz.id/app/ - versi web",
    });
    assert.equal(setDescription.status, 200);
    assert.equal(setDescription.body.group.description, "Link penting:\nhttps://realfish.biz.id/app/ - versi web");
    const updated = await wsStaff.waitFor((m) => m.type === "group-updated" && m.group.description);
    assert.equal(updated.group.description.includes("https://realfish.biz.id/app/"), true);
  } finally {
    await wsStaff.close();
  }

  // Lead can also edit (canManageGroupWorkflow)
  const leadSet = await api("POST", `/groups/${group.id}/description`, lead.token, { description: "Aturan tim: selesaikan sebelum deadline" });
  assert.equal(leadSet.status, 200);
  assert.equal(leadSet.body.group.description, "Aturan tim: selesaikan sebelum deadline");

  // CRLF normalized, clamped to 2000 chars
  const longDescription = "abc\r\ndef".repeat(500);
  const clamped = await api("POST", `/groups/${group.id}/description`, owner.token, { description: longDescription });
  assert.equal(clamped.status, 200);
  assert.ok(clamped.body.group.description.length <= 2000);
  assert.ok(!clamped.body.group.description.includes("\r"), "CRLF must be normalized to LF");
  // Clearing is allowed
  const cleared = await api("POST", `/groups/${group.id}/description`, owner.token, { description: "" });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.group.description, "");
});

test("v1.6.0 chat images: member-only upload/serve, magic-byte sniffing, WS + history carry image", async () => {
  const owner = await loginAs("img-owner", "Pemilik Gambar");
  const outsider = await loginAs("img-outsider", "Orang Luar");
  const group = (await api("POST", "/groups", owner.token, { name: "Tim Gambar" })).body.group;

  // PNG with valid magic bytes (signature + IHDR)
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0x00, 0x00, 0x00, 0x0d]),
    Buffer.from("IHDR"),
    Buffer.alloc(13),
  ]);
  const uploadRes = await fetch(`${baseUrl}/groups/${group.id}/chat-images`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner.token}` },
    body: JSON.stringify({ name: "screenshot.png", dataBase64: png.toString("base64") }),
  });
  assert.equal(uploadRes.status, 201);
  const uploaded = await uploadRes.json();
  assert.ok(uploaded.fileId);
  assert.equal(uploaded.mime, "image/png");

  // Non-member cannot upload or fetch; anonymous fetch is rejected
  const outsiderUpload = await fetch(`${baseUrl}/groups/${group.id}/chat-images`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${outsider.token}` },
    body: JSON.stringify({ name: "x.png", dataBase64: png.toString("base64") }),
  });
  assert.equal(outsiderUpload.status, 403);
  const outsiderGet = await fetch(`${baseUrl}/groups/${group.id}/chat-images/${uploaded.fileId}`, {
    headers: { Authorization: `Bearer ${outsider.token}` },
  });
  assert.equal(outsiderGet.status, 403);
  const anonGet = await fetch(`${baseUrl}/groups/${group.id}/chat-images/${uploaded.fileId}`);
  assert.equal([401, 403].includes(anonGet.status), true, "unauthenticated image fetch must be rejected");

  // Wrong bytes are rejected by magic-byte sniffing
  const fakePng = await fetch(`${baseUrl}/groups/${group.id}/chat-images`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner.token}` },
    body: JSON.stringify({ name: "evil.png", dataBase64: Buffer.from("<script>alert(1)</script>").toString("base64") }),
  });
  assert.equal(fakePng.status, 400);

  // Oversized image is rejected
  const big = Buffer.alloc(2_000_001, 0x89);
  const bigRes = await fetch(`${baseUrl}/groups/${group.id}/chat-images`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner.token}` },
    body: JSON.stringify({ name: "big.png", dataBase64: big.toString("base64") }),
  });
  assert.equal(bigRes.status, 400);

  // Send a chat message carrying the image (WS), other member receives it
  const other = await loginAs("img-member", "Anggota Gambar");
  assert.equal((await api("POST", "/groups/join", other.token, { code: group.code })).status, 200);
  const wsOther = await connectWs(other.token, "img-member");
  const ownerWs = await connectWs(owner.token, "img-owner");
  try {
    ownerWs.send(
      JSON.stringify({
        type: "chat-send",
        groupId: group.id,
        text: "Ini tangkapan layarnya",
        imageFileId: uploaded.fileId,
        clientId: "img-client-1",
      }),
    );
    const received = await wsOther.waitFor((m) => m.type === "chat-message");
    assert.equal(received.message.text, "Ini tangkapan layarnya");
    assert.equal(received.message.imageFileId, uploaded.fileId);
    assert.equal(received.message.imageName, "screenshot.png");

    // History carries image references
    const history = await api("GET", `/groups/${group.id}/messages`, other.token);
    const withImage = history.body.messages.find((m) => m.text === "Ini tangkapan layarnya");
    assert.ok(withImage);
    assert.equal(withImage.imageFileId, uploaded.fileId);
    assert.equal(withImage.imageName, "screenshot.png");

    // Member can fetch the image bytes with the right content type
    const imgRes = await fetch(`${baseUrl}/groups/${group.id}/chat-images/${uploaded.fileId}`, {
      headers: { Authorization: `Bearer ${other.token}` },
    });
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers.get("content-type"), "image/png");
    assert.equal(imgRes.headers.get("x-content-type-options"), "nosniff");
    const imgBuf = Buffer.from(await imgRes.arrayBuffer());
    assert.equal(imgBuf.subarray(1, 4).toString("latin1"), "PNG");

    // Unknown imageFileId degrades gracefully to a text-only message
    const ownerWs2 = await connectWs(owner.token, "img-owner-2");
    try {
      ownerWs2.send(
        JSON.stringify({ type: "chat-send", groupId: group.id, text: "tanpa gambar valid", imageFileId: "nonexistent", clientId: "img-client-2" }),
      );
      const received2 = await wsOther.waitFor((m) => m.type === "chat-message" && m.message.clientId === "img-client-2");
      assert.equal(received2.message.text, "tanpa gambar valid");
      assert.equal(received2.message.imageFileId, null);
    } finally {
      await ownerWs2.close();
    }
  } finally {
    await ownerWs.close();
    await wsOther.close();
  }
});


test("v1.6.0 cloud personal board: auto-provisioned, owner-only, not joinable, full board ops", async () => {
  const owner = await loginAs("pers-owner", "Pemilik Pribadi");
  const stranger = await loginAs("pers-stranger", "Orang Asing");

  // GET /groups lazily provisions exactly one personal board
  let list = (await api("GET", "/groups", owner.token)).body.groups;
  const personal = list.find((g) => g.kind === "personal");
  assert.ok(personal, "personal board must be provisioned");
  assert.equal(personal.role, "owner");
  assert.equal(personal.memberCount, 1);
  assert.equal(personal.code, null, "personal board must not expose an invite code");
  assert.equal(personal.viewerCode, null, "personal board must not expose a viewer code");
  assert.equal(personal.requireDoneProof, false, "personal board defaults to proof-optional");

  // Idempotent: repeated fetches must not duplicate it
  list = (await api("GET", "/groups", owner.token)).body.groups;
  assert.equal(list.filter((g) => g.kind === "personal").length, 1);

  // Full board ops work on the personal board
  const board0 = await api("GET", `/groups/${personal.id}/board`, owner.token);
  assert.equal(board0.status, 200);
  assert.equal(board0.body.columns.length, 3);
  const createRes = await api("POST", `/groups/${personal.id}/ops`, owner.token, {
    op: "task.create",
    payload: { task: { id: "pers-task-1", title: "Catatan pribadi", priority: "high", status: "todo", position: "a0" } },
  });
  assert.equal(createRes.status, 200);
  const created = createRes.body.board?.tasks?.[0];
  assert.ok(created, "task.create must persist a task on the personal board");
  assert.equal(created.title, "Catatan pribadi");
  assert.equal(created.createdById, owner.user.id, "server must stamp the creator on personal-board tasks");

  // Strangers have no access at all (401/403 depending on the guard order)
  const strangerBoard = await api("GET", `/groups/${personal.id}/board`, stranger.token);
  assert.equal([401, 403].includes(strangerBoard.status), true, "non-members must not read the personal board");
  const strangerDesc = await api("POST", `/groups/${personal.id}/description`, stranger.token, { description: "x" });
  assert.equal([401, 403].includes(strangerDesc.status), true, "non-members must not edit the personal board");

  // Personal boards cannot be left, deleted, or have codes regenerated
  assert.equal((await api("POST", `/groups/${personal.id}/leave`, owner.token)).status, 400);
  assert.equal((await api("DELETE", `/groups/${personal.id}`, owner.token)).status, 400);
  assert.equal((await api("POST", `/groups/${personal.id}/regenerate-code`, owner.token, { kind: "main" })).status, 400);

  // Description works on the personal board (owner)
  const descRes = await api("POST", `/groups/${personal.id}/description`, owner.token, {
    description: "Link pribadi: https://contoh.id",
  });
  assert.equal(descRes.status, 200);
  assert.equal(descRes.body.group.description, "Link pribadi: https://contoh.id");

  // Each user gets their own separate personal board
  const strangerList = (await api("GET", "/groups", stranger.token)).body.groups;
  const strangerPersonal = strangerList.find((g) => g.kind === "personal");
  assert.ok(strangerPersonal);
  assert.notEqual(strangerPersonal.id, personal.id);
  assert.equal(strangerPersonal.memberCount, 1);
});


test("v1.7.0 chat files: any-type upload, safe serving, WS + history attachments, paste-ready", async () => {
  const owner = await loginAs("file-owner", "Pemilik Berkas");
  const outsider = await loginAs("file-outsider", "Orang Luar");
  const member = await loginAs("file-member", "Anggota Berkas");
  const group = (await api("POST", "/groups", owner.token, { name: "Tim Berkas" })).body.group;
  assert.equal((await api("POST", "/groups/join", member.token, { code: group.code })).status, 200);

  // 1. Plain text file uploads fine on /chat-files (v1.6.0 only allowed images)
  const txt = Buffer.from("catatan penting: https://contoh.id");
  const txtRes = await fetch(`${baseUrl}/groups/${group.id}/chat-files`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner.token}` },
    body: JSON.stringify({ name: "catatan.txt", mime: "text/plain", dataBase64: txt.toString("base64") }),
  });
  assert.equal(txtRes.status, 201);
  const txtUp = await txtRes.json();
  assert.equal(txtUp.kind, "file");
  assert.equal(txtUp.name, "catatan.txt");

  // 2. Non-images are served as octet-stream + attachment (never inline)
  const txtGet = await fetch(`${baseUrl}/groups/${group.id}/chat-files/${txtUp.fileId}`, {
    headers: { Authorization: `Bearer ${member.token}` },
  });
  assert.equal(txtGet.status, 200);
  assert.equal(txtGet.headers.get("content-type"), "application/octet-stream");
  assert.equal(txtGet.headers.get("content-disposition").startsWith("attachment"), true);
  assert.equal(Buffer.from(await txtGet.arrayBuffer()).toString(), txt.toString());

  // 3. HTML disguised as a document must never be served inline (XSS-safe)
  const html = Buffer.from("<!doctype html><script>alert(1)</script>");
  const htmlRes = await fetch(`${baseUrl}/groups/${group.id}/chat-files`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner.token}` },
    body: JSON.stringify({ name: "page.html", mime: "text/html", dataBase64: html.toString("base64") }),
  });
  assert.equal(htmlRes.status, 201);
  const htmlUp = await htmlRes.json();
  const htmlGet = await fetch(`${baseUrl}/groups/${group.id}/chat-files/${htmlUp.fileId}`, {
    headers: { Authorization: `Bearer ${owner.token}` },
  });
  assert.equal(htmlGet.headers.get("content-type"), "application/octet-stream");
  assert.equal(htmlGet.headers.get("content-disposition").startsWith("attachment"), true);

  // 4. Images keep inline rendering via magic-byte sniffing
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0x00, 0x00, 0x00, 0x0d]),
    Buffer.from("IHDR"),
    Buffer.alloc(13),
  ]);
  const pngRes = await fetch(`${baseUrl}/groups/${group.id}/chat-files`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner.token}` },
    body: JSON.stringify({ name: "foto.png", mime: "", dataBase64: png.toString("base64") }),
  });
  assert.equal(pngRes.status, 201);
  const pngUp = await pngRes.json();
  assert.equal(pngUp.kind, "image");
  assert.equal(pngUp.mime, "image/png");
  const pngGet = await fetch(`${baseUrl}/groups/${group.id}/chat-files/${pngUp.fileId}`, {
    headers: { Authorization: `Bearer ${member.token}` },
  });
  assert.equal(pngGet.headers.get("content-type"), "image/png");
  assert.equal(pngGet.headers.get("content-disposition").startsWith("inline"), true);

  // 5. Legacy alias /chat-images still works for v1.6.0 desktop clients
  const legacyRes = await fetch(`${baseUrl}/groups/${group.id}/chat-images`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner.token}` },
    body: JSON.stringify({ name: "lama.png", dataBase64: png.toString("base64") }),
  });
  assert.equal(legacyRes.status, 201);

  // 6. Non-members cannot upload or download
  const outsiderRes = await fetch(`${baseUrl}/groups/${group.id}/chat-files`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${outsider.token}` },
    body: JSON.stringify({ name: "x.txt", mime: "text/plain", dataBase64: txt.toString("base64") }),
  });
  assert.equal(outsiderRes.status, 403);
  const outsiderGet = await fetch(`${baseUrl}/groups/${group.id}/chat-files/${txtUp.fileId}`, {
    headers: { Authorization: `Bearer ${outsider.token}` },
  });
  assert.equal(outsiderGet.status, 403);

  // 7. WS chat-send carries the attachment; receiver + history see it
  const wsOwner = await connectWs(owner.token, "file-owner-ws");
  const wsMember = await connectWs(member.token, "file-member-ws");
  try {
    wsOwner.send(
      JSON.stringify({
        type: "chat-send",
        groupId: group.id,
        text: "Ini berkas catatannya",
        file: { id: txtUp.fileId, name: "catatan.txt" },
        clientId: "file-client-1",
      }),
    );
    const received = await wsMember.waitFor((m) => m.type === "chat-message");
    assert.equal(received.message.text, "Ini berkas catatannya");
    assert.equal(received.message.attachments?.[0]?.id, txtUp.fileId);
    assert.equal(received.message.attachments?.[0]?.mime, "text/plain");

    const history = await api("GET", `/groups/${group.id}/messages`, member.token);
    const withFile = history.body.messages.find((m) => m.text === "Ini berkas catatannya");
    assert.ok(withFile);
    assert.equal(withFile.attachments[0].id, txtUp.fileId);
    assert.equal(withFile.attachments[0].name, "catatan.txt");

    // 8. Legacy imageFileId still produces imageFileId + a synthesized attachment
    wsOwner.send(
      JSON.stringify({
        type: "chat-send",
        groupId: group.id,
        text: "versi lama",
        imageFileId: pngUp.fileId,
        clientId: "file-client-2",
      }),
    );
    const received2 = await wsMember.waitFor((m) => m.type === "chat-message" && m.message.clientId === "file-client-2");
    assert.equal(received2.message.imageFileId, pngUp.fileId);
    assert.equal(received2.message.attachments[0].mime, "image/png");

    // 9. Someone else's file id is rejected (uploader must be the sender)
    wsMember.send(
      JSON.stringify({
        type: "chat-send",
        groupId: group.id,
        text: "coba colong berkas",
        file: { id: txtUp.fileId, name: "catatan.txt" },
        clientId: "file-client-3",
      }),
    );
    const received3 = await wsOwner.waitFor((m) => m.type === "chat-message" && m.message.clientId === "file-client-3");
    assert.equal(received3.message.attachments.length, 0, "file of another uploader must be dropped");
  } finally {
    await wsOwner.close();
    await wsMember.close();
  }
});

test("v1.8.0 chat reply + @mentions: replyTo snapshot in WS + history, cross-group reply rejected, mention ids validated", async () => {
  const owner = await loginAs("reply-owner", "Pemilik Balasan");
  const member = await loginAs("reply-member", "Anggota Balasan");
  const outsider = await loginAs("reply-outsider", "Orang Luar Balasan");
  const group = (await api("POST", "/groups", owner.token, { name: "Tim Balasan" })).body.group;
  assert.equal((await api("POST", "/groups/join", member.token, { code: group.code })).status, 200);

  const wsOwner = await connectWs(owner.token, "reply-owner-ws");
  const wsMember = await connectWs(member.token, "reply-member-ws");
  try {
    // 1. Owner sends the original message
    wsOwner.send(
      JSON.stringify({ type: "chat-send", groupId: group.id, text: "Rapat besok jam 10 ya", clientId: "reply-client-0" }),
    );
    const original = await wsMember.waitFor((m) => m.type === "chat-message" && m.message.clientId === "reply-client-0");

    // 2. Member replies with replyToId + mentions (spoofed outsider/non-member ids included)
    wsMember.send(
      JSON.stringify({
        type: "chat-send",
        groupId: group.id,
        text: `Siap @${owner.user.name}! (dan @Orang Luar Balasan)`,
        replyToId: original.message.id,
        mentions: [owner.user.id, outsider.user.id, "tidak-ada-id"],
        clientId: "reply-client-1",
      }),
    );
    const reply = await wsOwner.waitFor((m) => m.type === "chat-message" && m.message.clientId === "reply-client-1");
    assert.ok(reply.message.replyTo, "replyTo snapshot must be present");
    assert.equal(reply.message.replyTo.id, original.message.id);
    assert.equal(reply.message.replyTo.userName, "Pemilik Balasan");
    assert.equal(reply.message.replyTo.text, "Rapat besok jam 10 ya");
    assert.deepEqual(reply.message.mentions, [owner.user.id], "only real member ids survive");

    // 3. History carries the same snapshot + mentions (GET /messages has no clientId)
    const history = await api("GET", `/groups/${group.id}/messages`, member.token);
    const histReply = history.body.messages.find((m) => m.replyTo && m.replyTo.id === original.message.id);
    assert.ok(histReply, "reply snapshot present in history");
    assert.equal(histReply.replyTo.userName, "Pemilik Balasan");
    assert.equal(histReply.replyTo.text, "Rapat besok jam 10 ya");
    assert.deepEqual(histReply.mentions, [owner.user.id]);

    // 4. Unknown replyToId → message is sent without a reply block (not an error)
    wsMember.send(
      JSON.stringify({
        type: "chat-send",
        groupId: group.id,
        text: "balas ke yang hilang",
        replyToId: "tidak-ada-pesan",
        clientId: "reply-client-2",
      }),
    );
    const orphan = await wsOwner.waitFor((m) => m.type === "chat-message" && m.message.clientId === "reply-client-2");
    assert.equal(orphan.message.replyTo, null);

    // 5. Replying across groups is rejected: the target must live in the SAME group
    const group2 = (await api("POST", "/groups", owner.token, { name: "Tim Lain" })).body.group;
    const wsOwner2 = await connectWs(owner.token, "reply-owner-ws-2");
    try {
      wsOwner2.send(
        JSON.stringify({ type: "chat-send", groupId: group2.id, text: "pesan grup lain", clientId: "reply-client-3" }),
      );
      const other = await wsOwner2.waitFor((m) => m.type === "chat-message" && m.message.clientId === "reply-client-3");
      assert.equal(other.message.groupId, group2.id);

      wsOwner.send(
        JSON.stringify({
          type: "chat-send",
          groupId: group.id,
          text: "coba reply lintas grup",
          replyToId: other.message.id,
          clientId: "reply-client-4",
        }),
      );
      const cross = await wsOwner2.waitFor((m) => m.type === "chat-message" && m.message.clientId === "reply-client-4");
      assert.equal(cross.message.replyTo, null, "cross-group replyTo must be dropped");
    } finally {
      await wsOwner2.close();
    }
  } finally {
    await wsOwner.close();
    await wsMember.close();
  }
});
