import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime, isWebRuntime } from "@/db/client";

export interface OAuthCallbackResult {
  code: string;
  codeVerifier: string;
  redirectUri: string;
}

const GOOGLE_AUTH_ENDPOINT =
  (import.meta.env.VITE_GOOGLE_AUTH_ENDPOINT as string | undefined)?.trim() ||
  "https://accounts.google.com/o/oauth2/v2/auth";
/** sessionStorage entry that survives the cross-origin redirect to Google and back. */
const WEB_OAUTH_KEY = "taskflow.oauth.web.v1";

export interface WebOAuthPending {
  codeVerifier: string;
  state: string;
  serverUrl: string;
  redirectUri: string;
  createdAt: number;
}

export interface WebOAuthCallback {
  code: string;
  verifier: string;
  state: string;
  serverUrl: string;
  redirectUri: string;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

async function sha256Base64Url(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return base64UrlEncode(new Uint8Array(digest));
}

/**
 * Public redirect URI registered on the Google "Web application" OAuth client.
 *
 * Google matches `redirect_uri` byte-for-byte against the Authorized redirect
 * URIs list, which holds the canonical apex `https://realfish.biz.id/app/auth/callback`.
 * When the app is opened via `www.realfish.biz.id` (the site also answers there),
 * `window.location.origin` would yield `https://www.realfish.biz.id/...` and Google
 * rejects the request with `Error 400: redirect_uri_mismatch`. Strip a leading
 * `www.` so the registered apex URI is always sent; the callback page itself is
 * served on both hosts, so the round-trip still completes.
 */
export function buildWebRedirectUri(): string {
  const base = import.meta.env.BASE_URL || "/";
  const suffix = base.endsWith("/") ? base : `${base}/`;
  const origin = window.location.origin.replace(/^(https?:\/\/)www\./i, "$1");
  return `${origin}${suffix}auth/callback`;
}

/**
 * Web browser flow: store the PKCE verifier + state in sessionStorage, then
 * navigate the whole page to Google's consent screen. Google redirects back to
 * `<base>auth/callback?code=...&state=...`, handled by `readWebOAuthCallback`.
 */
export async function startGoogleOAuthWeb(clientId: string, serverUrl: string): Promise<void> {
  const codeVerifier = randomBase64Url(32);
  const codeChallenge = await sha256Base64Url(codeVerifier);
  const state = randomBase64Url(16);
  const redirectUri = buildWebRedirectUri();

  const pending: WebOAuthPending = {
    codeVerifier,
    state,
    serverUrl,
    redirectUri,
    createdAt: Date.now(),
  };
  try {
    sessionStorage.setItem(WEB_OAUTH_KEY, JSON.stringify(pending));
  } catch {
    // sessionStorage unavailable (private mode?) — the callback will fail state check
  }

  const url = new URL(GOOGLE_AUTH_ENDPOINT);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("prompt", "select_account");
  window.location.assign(url.toString());
}

export function readWebOAuthPending(): WebOAuthPending | null {
  try {
    const raw = sessionStorage.getItem(WEB_OAUTH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WebOAuthPending;
    if (!parsed?.codeVerifier || !parsed?.state) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearWebOAuthPending(): void {
  try {
    sessionStorage.removeItem(WEB_OAUTH_KEY);
  } catch {
    // ignore
  }
}

/**
 * Parse `?code=...&state=...` (or `?error=...`) from the current URL after the
 * Google redirect. Returns null when this page load is not an OAuth callback.
 * The caller is responsible for verifying `state` against the pending entry.
 */
export function readWebOAuthCallback(): { callback: WebOAuthCallback } | { error: string } | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const oauthError = params.get("error");
  const code = params.get("code");
  const state = params.get("state");
  if (!oauthError && !code) return null;

  const pending = readWebOAuthPending();
  if (oauthError) {
    return { error: oauthError === "access_denied" ? "access_denied" : oauthError };
  }
  if (!code || !state) return { error: "invalid_response" };
  if (!pending || pending.state !== state) return { error: "state_mismatch" };
  // Single-use: consume the pending entry immediately
  clearWebOAuthPending();
  return {
    callback: {
      code,
      verifier: pending.codeVerifier,
      state,
      serverUrl: pending.serverUrl,
      redirectUri: pending.redirectUri,
    },
  };
}

export async function startGoogleOAuthPkce(clientId: string): Promise<OAuthCallbackResult> {
  if (isTauriRuntime()) {
    return invoke<OAuthCallbackResult>("start_google_oauth", {
      clientId,
      timeoutSecs: 180,
    });
  }
  if (isWebRuntime()) {
    // The web flow redirects the browser away; this promise intentionally never
    // resolves (page unload). The session is completed by the boot callback in
    // src/main.tsx, which stores it before App hydration.
    const { useGroupStore } = await import("@/stores/groupStore");
    await startGoogleOAuthWeb(clientId, useGroupStore.getState().serverUrl);
    throw new Error("redirecting");
  }
  throw new Error(
    "Login Google OAuth hanya tersedia di aplikasi desktop FishFlow (bukan browser preview biasa).",
  );
}

export async function cancelGoogleOAuthPkce(): Promise<void> {
  if (isWebRuntime()) {
    clearWebOAuthPending();
    return;
  }
  if (!isTauriRuntime()) return;
  try {
    await invoke("cancel_google_oauth");
  } catch {
    // ignore
  }
}
