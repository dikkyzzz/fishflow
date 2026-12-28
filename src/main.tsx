import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/inter";
import "./index.css";
import App from "./App";
import { isWebRuntime } from "@/db/client";
import {
  clearWebOAuthPending,
  readWebOAuthCallback,
} from "@/cloud/googleAuth";
import {
  DEFAULT_CLOUD_SERVER_URL,
  loadCloudPrefs,
  normalizeServerUrl,
  saveStoredSession,
} from "@/db/cloudAuth";
import { cloudApi, CloudApiError } from "@/cloud/http";
import {
  readPendingJoinCode,
  storeLoginError,
  storePendingJoinCode,
} from "@/web/bootState";

function cleanUrl(): void {
  try {
    window.history.replaceState(null, "", window.location.pathname);
  } catch {
    // ignore
  }
}

async function resolveWebClientId(serverUrl: string): Promise<string> {
  try {
    const cfg = await cloudApi.getConfig(serverUrl);
    if (cfg.googleWebClientId) return cfg.googleWebClientId;
  } catch {
    // fall through to locally stored prefs
  }
  const prefs = await loadCloudPrefs();
  return prefs.googleWebClientId;
}

/**
 * Complete the browser OAuth redirect: exchange `?code=...&state=...` for a
 * FishFlow session and persist it BEFORE React hydrates, so the user lands
 * straight on their group board.
 */
async function handleWebOAuthCallback(): Promise<void> {
  const parsed = readWebOAuthCallback();
  if (!parsed) return;

  cleanUrl();
  if ("error" in parsed) {
    clearWebOAuthPending();
    storeLoginError(
      parsed.error === "access_denied"
        ? "Login Google dibatalkan."
        : parsed.error === "state_mismatch"
          ? "Sesi login tidak valid (state mismatch). Coba masuk lagi."
          : `Login Google gagal (${parsed.error}).`,
    );
    return;
  }

  const { code, verifier, serverUrl, redirectUri } = parsed.callback;
  const base = normalizeServerUrl(serverUrl) || DEFAULT_CLOUD_SERVER_URL;

  const exchange = async (): Promise<void> => {
    const clientId = await resolveWebClientId(base);
    const { token, user } = await cloudApi.loginWithCode(base, {
      code,
      codeVerifier: verifier,
      redirectUri,
      clientId,
    });
    await saveStoredSession({ token, user, serverUrl: base });
  };

  try {
    await exchange();
  } catch (err) {
    // The server answered with a real HTTP error (bad code, rate limit, …) —
    // retrying cannot help, surface the message directly.
    if (err instanceof CloudApiError && err.status !== 0) {
      storeLoginError(`Login Google gagal: ${String(err.message).slice(0, 200)}`);
      return;
    }
    // v1.8.0: network-level failure (server restart / tunnel blip). The Google
    // code is still valid because the failed request never reached the server —
    // retry up to 3 attempts with a short pause before giving up.
    let lastErr: unknown = err;
    let ok = false;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 900));
      try {
        await exchange();
        ok = true;
        break;
      } catch (retryErr) {
        lastErr = retryErr;
        if (retryErr instanceof CloudApiError && retryErr.status !== 0) break;
      }
    }
    if (ok) return;
    const detail = lastErr instanceof Error ? lastErr.message : String(lastErr);
    storeLoginError(
      `Login Google gagal: tidak dapat menghubungi server cloud. Periksa koneksi internet Anda lalu coba lagi dari halaman login. (${detail.slice(0, 120)})`,
    );
  }
}

/** Detect `?join=CODE` (or a bare `?code=CODE` invite link from the website). */
function handleWebJoinParam(): void {
  if (readPendingJoinCode()) return;
  const params = new URLSearchParams(window.location.search);
  if (params.has("state")) return; // OAuth callback, not an invite
  const raw = params.get("join") || params.get("invite") || params.get("code");
  const clean = (raw || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (clean.length >= 4 && clean.length <= 12) {
    storePendingJoinCode(clean);
    cleanUrl();
  }
}

/** Inject web-only PWA bits (manifest, apple meta) relative to the deploy base. */
function injectWebMeta(): void {
  const base = import.meta.env.BASE_URL || "/";
  const suffix = base.endsWith("/") ? base : `${base}/`;

  const appleIcon = document.createElement("link");
  appleIcon.rel = "apple-touch-icon";
  appleIcon.href = `${suffix}icons/icon-192.png`;
  document.head.appendChild(appleIcon);

  const manifest = document.createElement("link");
  manifest.rel = "manifest";
  manifest.href = `${suffix}manifest.webmanifest`;
  document.head.appendChild(manifest);

  const appleCapable = document.createElement("meta");
  appleCapable.name = "apple-mobile-web-app-capable";
  appleCapable.content = "yes";
  document.head.appendChild(appleCapable);

  const statusBar = document.createElement("meta");
  statusBar.name = "apple-mobile-web-app-status-bar-style";
  statusBar.content = "default";
  document.head.appendChild(statusBar);
}

async function registerWebServiceWorker(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  const secure =
    window.location.protocol === "https:" ||
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1";
  if (!secure) return;
  try {
    const base = import.meta.env.BASE_URL || "/";
    const suffix = base.endsWith("/") ? base : `${base}/`;
    await navigator.serviceWorker.register(`${suffix}sw.js`, { scope: suffix });
  } catch {
    // SW is a progressive enhancement only
  }
}

async function bootstrap(): Promise<void> {
  if (isWebRuntime()) {
    injectWebMeta();
    handleWebJoinParam();
    await handleWebOAuthCallback();
    void registerWebServiceWorker();
  }
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void bootstrap();
