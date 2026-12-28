/**
 * Cross-boot state passed from the pre-React bootstrap (src/main.tsx) into the
 * React tree (App.tsx) on the web runtime: a pending invite code found in the
 * URL and a stored login error message.
 */

const PENDING_JOIN_KEY = "taskflow.web.pendingJoin.v1";
const LOGIN_ERROR_KEY = "taskflow.web.loginError.v1";

export function readPendingJoinCode(): string | null {
  try {
    return sessionStorage.getItem(PENDING_JOIN_KEY);
  } catch {
    return null;
  }
}

export function storePendingJoinCode(code: string): void {
  try {
    sessionStorage.setItem(PENDING_JOIN_KEY, code);
  } catch {
    // ignore
  }
}

export function takePendingJoinCode(): string | null {
  try {
    const code = sessionStorage.getItem(PENDING_JOIN_KEY);
    if (code) sessionStorage.removeItem(PENDING_JOIN_KEY);
    return code;
  } catch {
    return null;
  }
}

export function takeStoredLoginError(): string | null {
  try {
    const msg = localStorage.getItem(LOGIN_ERROR_KEY);
    if (msg) localStorage.removeItem(LOGIN_ERROR_KEY);
    return msg;
  } catch {
    return null;
  }
}

export function storeLoginError(message: string): void {
  try {
    localStorage.setItem(LOGIN_ERROR_KEY, message);
  } catch {
    // ignore
  }
}
