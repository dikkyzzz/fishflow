import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/db/client";

export interface OAuthCallbackResult {
  code: string;
  codeVerifier: string;
  redirectUri: string;
}

export async function startGoogleOAuthPkce(clientId: string): Promise<OAuthCallbackResult> {
  if (!isTauriRuntime()) {
    throw new Error(
      "Login Google OAuth hanya tersedia di aplikasi desktop FishFlow (bukan browser preview biasa).",
    );
  }
  return invoke<OAuthCallbackResult>("start_google_oauth", {
    clientId,
    timeoutSecs: 180,
  });
}

export async function cancelGoogleOAuthPkce(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("cancel_google_oauth");
  } catch {
    // ignore
  }
}
