import type { ChatAttachment, CloudGroup, Column, GroupRole, InvitePreview, Task, UserProfile } from "@/types";
import { normalizeServerUrl } from "@/db/cloudAuth";

export class CloudApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "CloudApiError";
    this.status = status;
  }
}

async function request<T>(
  baseUrl: string,
  path: string,
  options: {
    method?: string;
    token?: string | null;
    body?: unknown;
    timeoutMs?: number;
  } = {},
): Promise<T> {
  const base = normalizeServerUrl(baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 12_000);
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;

    const res = await fetch(`${base}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    let data: Record<string, unknown> = {};
    try {
      data = (await res.json()) as Record<string, unknown>;
    } catch {
      // Non-JSON response
    }

    if (!res.ok) {
      const msg = typeof data.error === "string" ? data.error : `HTTP ${res.status}`;
      throw new CloudApiError(msg, res.status);
    }
    return data as unknown as T;
  } catch (err) {
    if (err instanceof CloudApiError) throw err;
    if (err instanceof Error && err.name === "AbortError") {
      throw new CloudApiError("Server cloud tidak merespons (timeout)", 0);
    }
    throw new CloudApiError(
      `Tidak dapat terhubung ke server cloud (${err instanceof Error ? err.message : "network error"})`,
      0,
    );
  } finally {
    clearTimeout(timer);
  }
}

export function toWebSocketUrl(baseUrl: string, token: string): string {
  const base = normalizeServerUrl(baseUrl)
    .replace(/^http:\/\//i, "ws://")
    .replace(/^https:\/\//i, "wss://");
  return `${base}/ws?token=${encodeURIComponent(token)}`;
}

export interface ServerConfig {
  googleClientId: string;
  /** v1.5.0: "Web application" OAuth client id served for the web build. */
  googleWebClientId?: string;
  oauthConfigured: boolean;
}

export const cloudApi = {
  health: (baseUrl: string) =>
    request<{ ok: boolean }>(baseUrl, "/health", { timeoutMs: 5000 }),
  getConfig: (baseUrl: string) => request<ServerConfig>(baseUrl, "/config", { timeoutMs: 6000 }),

  loginWithCode: (
    baseUrl: string,
    params: { code: string; codeVerifier: string; redirectUri: string; clientId?: string },
  ) =>
    request<{ token: string; user: UserProfile }>(baseUrl, "/auth/google", {
      method: "POST",
      body: params,
      timeoutMs: 25_000,
    }),

  me: (baseUrl: string, token: string) =>
    request<{ user: UserProfile }>(baseUrl, "/auth/me", { token }),

  logout: (baseUrl: string, token: string) =>
    request<{ ok: boolean }>(baseUrl, "/auth/logout", { method: "POST", token }).catch(() => ({ ok: true })),

  listGroups: (baseUrl: string, token: string) =>
    request<{ groups: CloudGroup[] }>(baseUrl, "/groups", { token }),

  createGroup: (baseUrl: string, token: string, name: string, columns?: Column[]) =>
    request<{ group: CloudGroup }>(baseUrl, "/groups", {
      method: "POST",
      token,
      body: { name, columns },
    }),

  joinGroup: (baseUrl: string, token: string, code: string) =>
    request<{ group: CloudGroup; joined: boolean }>(baseUrl, "/groups/join", {
      method: "POST",
      token,
      body: { code },
    }),

  getGroup: (baseUrl: string, token: string, groupId: string) =>
    request<{ group: CloudGroup }>(baseUrl, `/groups/${encodeURIComponent(groupId)}`, { token }),

  getBoard: (baseUrl: string, token: string, groupId: string) =>
    request<{ columns: Column[]; tasks: Task[]; revision: number }>(
      baseUrl,
      `/groups/${encodeURIComponent(groupId)}/board`,
      { token },
    ),

  postOp: (
    baseUrl: string,
    token: string,
    groupId: string,
    op: string,
    payload: Record<string, unknown>,
    originClientId: string,
    clientMutationId?: string,
    timeoutMs?: number,
  ) =>
    request<{ ok: boolean; board: { columns: Column[]; tasks: Task[]; revision: number } }>(
      baseUrl,
      `/groups/${encodeURIComponent(groupId)}/ops`,
      {
        method: "POST",
        token,
        body: { op, payload, originClientId, clientMutationId },
        timeoutMs: timeoutMs ?? 12_000,
      },
    ),

  getMessages: (baseUrl: string, token: string, groupId: string) =>
    request<{
      messages: Array<{
        id: string;
        groupId: string;
        userId: string;
        userName: string;
        userPicture: string;
        userRole?: GroupRole | null;
        text: string;
        imageFileId?: string | null;
        imageName?: string | null;
        attachments?: ChatAttachment[] | null;
        replyTo?: { id: string; userId: string; userName: string; text: string } | null;
        mentions?: string[] | null;
        createdAt: string;
      }>;
    }>(baseUrl, `/groups/${encodeURIComponent(groupId)}/messages?limit=200`, { token }),

  invitePreview: (baseUrl: string, token: string, code: string) =>
    request<{
      preview: InvitePreview;
      alreadyMember: boolean;
      currentRole: GroupRole | null;
    }>(baseUrl, "/groups/invite-preview", {
      method: "POST",
      token,
      body: { code },
    }),

  getLogs: (baseUrl: string, token: string, groupId: string) =>
    request<{
      entries: Array<{
        id: string;
        groupId: string;
        userId: string;
        userName: string;
        action: string;
        summary: string;
        entityId: string | null;
        createdAt: string;
      }>;
    }>(baseUrl, `/groups/${encodeURIComponent(groupId)}/logs?limit=200`, { token }),

  renameGroup: (baseUrl: string, token: string, groupId: string, name: string) =>
    request<{ group: CloudGroup }>(baseUrl, `/groups/${encodeURIComponent(groupId)}/rename`, {
      method: "POST",
      token,
      body: { name },
    }),

  /** v1.6.0: group description shown in the chat panel (owner/lead only, server enforced). */
  setGroupDescription: (baseUrl: string, token: string, groupId: string, description: string) =>
    request<{ group: CloudGroup }>(baseUrl, `/groups/${encodeURIComponent(groupId)}/description`, {
      method: "POST",
      token,
      body: { description },
    }),

  /** v1.7.0: upload a chat attachment (any file type, ≤2 MB; images magic-byte sniffed). */
  uploadChatFile: (
    baseUrl: string,
    token: string,
    groupId: string,
    file: { name: string; mime: string; dataBase64: string },
  ) =>
    request<{ fileId: string; name: string; mime: string; size: number; kind: "image" | "file" }>(
      baseUrl,
      `/groups/${encodeURIComponent(groupId)}/chat-files`,
      {
        method: "POST",
        token,
        body: { name: file.name, mime: file.mime, dataBase64: file.dataBase64 },
        timeoutMs: 45_000,
      },
    ),

  regenerateCode: (baseUrl: string, token: string, groupId: string, kind: "main" | "viewer" = "main") =>
    request<{ group: CloudGroup }>(baseUrl, `/groups/${encodeURIComponent(groupId)}/regenerate-code`, {
      method: "POST",
      token,
      body: { kind },
    }),

  updateMemberRole: (
    baseUrl: string,
    token: string,
    groupId: string,
    userId: string,
    role: "lead" | "staff" | "viewer",
  ) =>
    request<{ group: CloudGroup }>(
      baseUrl,
      `/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}/role`,
      { method: "POST", token, body: { role } },
    ),

  transferOwnership: (baseUrl: string, token: string, groupId: string, userId: string) =>
    request<{ group: CloudGroup }>(
      baseUrl,
      `/groups/${encodeURIComponent(groupId)}/transfer-ownership`,
      { method: "POST", token, body: { userId } },
    ),

  updateGroupSettings: (
    baseUrl: string,
    token: string,
    groupId: string,
    settings: { requireDoneApproval?: boolean; requireDoneProof?: boolean },
  ) =>
    request<{ group: CloudGroup }>(baseUrl, `/groups/${encodeURIComponent(groupId)}/settings`, {
      method: "POST",
      token,
      body: settings,
    }),

  removeMember: (baseUrl: string, token: string, groupId: string, userId: string) =>
    request<{ ok: boolean }>(
      baseUrl,
      `/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}`,
      { method: "DELETE", token },
    ),

  leaveGroup: (baseUrl: string, token: string, groupId: string) =>
    request<{ ok: boolean }>(baseUrl, `/groups/${encodeURIComponent(groupId)}/leave`, {
      method: "POST",
      token,
    }),

  deleteGroup: (baseUrl: string, token: string, groupId: string) =>
    request<{ ok: boolean }>(baseUrl, `/groups/${encodeURIComponent(groupId)}`, {
      method: "DELETE",
      token,
    }),
};
