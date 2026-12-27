/**
 * Test-only mock Google OAuth 2.0 server for automated E2E testing.
 * Implements REAL RSA-SHA256 (RS256) JWT signing and REAL PKCE S256 challenge verification.
 *
 * Endpoints:
 *   GET  /jwks       -> JSON Web Key Set containing the public RSA key
 *   GET  /authorize  -> OAuth authorization endpoint. Requires ?mock_user=<key> in test mode
 *                       (simulates the user picking an account in the browser) and redirects
 *                       to redirect_uri?code=...&state=...
 *   POST /token      -> Token endpoint. Verifies code + code_verifier (SHA-256 S256), returns id_token.
 */
import http from "node:http";
import crypto from "node:crypto";

const CLIENT_ID = process.env.MOCK_GOOGLE_CLIENT_ID || "e2e-taskflow-test.apps.googleusercontent.com";
const PORT = Number(process.env.MOCK_GOOGLE_PORT || 0);

const MOCK_USERS = {
  budi: {
    sub: "google-sub-budi-1001",
    email: "budi.santoso@gmail.com",
    name: "Budi Santoso",
    picture: "",
  },
  sinta: {
    sub: "google-sub-sinta-2002",
    email: "sinta.dewi@gmail.com",
    name: "Sinta Dewi",
    picture: "",
  },
  rahma: {
    sub: "google-sub-rahma-3003",
    email: "rahma.putri@gmail.com",
    name: "Rahma Putri",
    picture: "",
  },
};

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
const KID = "taskflow-e2e-rsa-key-1";
jwk.kid = KID;
jwk.alg = "RS256";
jwk.use = "sig";

const pendingCodes = new Map();

function signIdToken(user) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT", kid: KID };
  const payload = {
    iss: "https://accounts.google.com",
    aud: CLIENT_ID,
    sub: user.sub,
    email: user.email,
    email_verified: true,
    name: user.name,
    picture: user.picture || "",
    iat: nowSec,
    exp: nowSec + 3600,
  };
  const h = Buffer.from(JSON.stringify(header)).toString("base64url");
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${h}.${p}`), privateKey);
  return `${h}.${p}.${sig.toString("base64url")}`;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");

  if (req.method === "GET" && url.pathname === "/jwks") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ keys: [jwk] }));
    return;
  }

  if (req.method === "GET" && (url.pathname === "/authorize" || url.pathname.startsWith("/authorize/"))) {
    const redirectUri = url.searchParams.get("redirect_uri") || "";
    const state = url.searchParams.get("state") || "";
    const codeChallenge = url.searchParams.get("code_challenge") || "";
    const challengeMethod = url.searchParams.get("code_challenge_method") || "";
    const clientId = url.searchParams.get("client_id") || "";
    const pathUser = url.pathname.startsWith("/authorize/") ? url.pathname.slice("/authorize/".length) : "";
    const userKey = pathUser || url.searchParams.get("mock_user") || "budi";
    const user = MOCK_USERS[userKey] || MOCK_USERS.budi;

    if (!redirectUri || !codeChallenge || challengeMethod !== "S256" || clientId !== CLIENT_ID) {
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end("Invalid OAuth authorize parameters (S256 PKCE required)");
      return;
    }

    const code = crypto.randomBytes(24).toString("base64url");
    pendingCodes.set(code, { codeChallenge, redirectUri, userKey, clientId, expiresAt: Date.now() + 60_000 });

    const target = new URL(redirectUri);
    target.searchParams.set("code", code);
    target.searchParams.set("state", state);

    res.writeHead(302, { Location: target.toString() });
    res.end();
    return;
  }

  if (req.method === "POST" && url.pathname === "/token") {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
    const code = params.get("code") || "";
    const verifier = params.get("code_verifier") || "";
    const redirectUri = params.get("redirect_uri") || "";

    const entry = pendingCodes.get(code);
    pendingCodes.delete(code);

    const computedChallenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    if (!entry || entry.expiresAt < Date.now() || entry.codeChallenge !== computedChallenge || entry.redirectUri !== redirectUri) {
      console.error("[MockGoogle] PKCE/token verification FAILED", { hasEntry: Boolean(entry), computedMatch: entry?.codeChallenge === computedChallenge });
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "invalid_grant" }));
      return;
    }

    const user = MOCK_USERS[entry.userKey] || MOCK_USERS.budi;
    console.log(`[MockGoogle] Issued id_token for ${user.name} (${user.email}) after valid PKCE S256 verification`);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        access_token: "mock-access-token",
        token_type: "Bearer",
        expires_in: 3600,
        id_token: signIdToken(user),
      }),
    );
    return;
  }

  res.writeHead(404);
  res.end();
});

server.listen(PORT, "127.0.0.1", () => {
  const addr = server.address();
  console.log(`MOCK_GOOGLE_READY ${addr.port}`);
});
