import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { WebSocket } from "ws";
import { createTaskFlowServer } from "../index.mjs";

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
    assert.equal(joined.body.group.role, "editor");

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
      JSON.stringify({ type: "chat-send", groupId: group.id, text: "Wireframe sudah saya mulai ya!" }),
    );
    const chatReceived = await wsSinta.waitFor((m) => m.type === "chat-message");
    assert.equal(chatReceived.message.userName, "Budi Santoso");
    assert.equal(chatReceived.message.text, "Wireframe sudah saya mulai ya!");

    const history = await api("GET", `/groups/${group.id}/messages`, sintaToken);
    assert.equal(history.body.messages.length, 1);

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
