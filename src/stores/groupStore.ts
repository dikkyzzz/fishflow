import { create } from "zustand";
import { toast } from "sonner";
import type {
  ActivityEntry,
  ChatMessage,
  CloudGroup,
  Column,
  GroupRole,
  InvitePreview,
  Task,
  UserProfile,
} from "@/types";
import { PERSONAL_GROUP_ID } from "@/types";
import { DEFAULT_COLUMNS } from "@/types";
import { cloudApi, CloudApiError, toWebSocketUrl } from "@/cloud/http";
import {
  clearStoredSession,
  loadCloudPrefs,
  loadStoredSession,
  normalizeServerUrl,
  saveCloudPrefs,
  saveStoredSession,
  type CloudPrefs,
} from "@/db/cloudAuth";
import { cancelGoogleOAuthPkce, startGoogleOAuthPkce } from "@/cloud/googleAuth";
import {
  setCloudBoardMode,
  type BoardOpName,
} from "@/cloud/syncBridge";
import { useTaskStore } from "@/stores/taskStore";
import { isWebRuntime } from "@/db/client";
import { sortByPosition } from "@/lib/ordering";
import { createId } from "@/lib/utils";
import { getCurrentLanguage, t } from "@/i18n";
import { applyBoardOpToState } from "@/lib/cloudBoardReducer";
import { setSessionContext } from "@/lib/sessionContext";
import { hasCompletedTour } from "@/stores/tourStore";
import { canManageColumns } from "@/lib/permissions";
import { useTourStore } from "@/stores/tourStore";
import { countUnreadFromHistory, loadLastChatReadMs, nextUnreadChatCount, persistChatRead } from "@/lib/chatUnread";

type ConnectionStatus = "offline" | "connecting" | "online" | "reconnecting";

interface GroupStoreState {
  hydrated: boolean;
  serverUrl: string;
  googleClientId: string;
  /** v1.5.0: Google OAuth "Web application" client id (web build only). */
  googleWebClientId: string;
  serverReachable: boolean | null;
  oauthConfiguredOnServer: boolean;

  user: UserProfile | null;
  token: string | null;
  signingIn: boolean;

  groups: CloudGroup[];
  groupsLoading: boolean;
  activeGroupId: string; // PERSONAL_GROUP_ID or cloud group UUID
  connectionStatus: ConnectionStatus;
  revision: number;

  messages: ChatMessage[];
  logs: ActivityEntry[];
  unreadChatCount: number;
  rightPanelOpen: boolean;
  rightPanelTab: "chat" | "logs" | "stats";

  authDialogOpen: boolean;
  groupManageOpen: boolean;
  createGroupOpen: boolean;
  joinGroupOpen: boolean;
  /** Invite code prefilled from an invite link or typed before login redirect. */
  joinCodePrefill: string;
  /** True when join dialog came from an invite link (1-click confirmation panel). */
  joinFromLink: boolean;
  /** Join again automatically after Google sign-in completes (0-click deep link). */
  pendingAutoJoinCode: string | null;

  hydrateCloud: () => Promise<void>;
  setServerUrl: (url: string) => Promise<void>;
  setGoogleClientId: (clientId: string) => Promise<void>;
  checkServerConnection: () => Promise<boolean>;
  signInWithGoogle: () => Promise<boolean>;
  cancelSignIn: () => Promise<void>;
  signOut: () => Promise<void>;
  refreshGroups: () => Promise<void>;

  createGroup: (name: string) => Promise<CloudGroup | null>;
  joinGroup: (code: string) => Promise<CloudGroup | null>;
  previewInviteCode: (code: string) => Promise<{ preview: InvitePreview; alreadyMember: boolean; currentRole: GroupRole | null } | null>;
  /** Open the Join Group panel with a code from a `fishflow://join/...` or web invite link. */
  openJoinWithCode: (code: string, options?: { fromLink?: boolean; autoJoin?: boolean }) => void;
  renameGroup: (groupId: string, name: string) => Promise<boolean>;
  regenerateInviteCode: (groupId: string, kind?: "main" | "viewer") => Promise<void>;
  updateMemberRole: (groupId: string, userId: string, role: "lead" | "staff" | "viewer") => Promise<boolean>;
  transferOwnership: (groupId: string, userId: string) => Promise<boolean>;
  updateGroupSettings: (
    groupId: string,
    settings: { requireDoneApproval?: boolean; requireDoneProof?: boolean },
  ) => Promise<boolean>;
  removeMember: (groupId: string, userId: string) => Promise<void>;
  leaveGroup: (groupId: string) => Promise<void>;
  deleteGroup: (groupId: string) => Promise<void>;

  selectPersonalBoard: () => Promise<void>;
  selectCloudGroup: (groupId: string) => Promise<void>;
  importPersonalTasksToActiveGroup: () => Promise<number>;

  sendChatMessage: (
    text: string,
    attachment?: { id: string; name: string } | null,
    options?: { replyToId?: string | null; mentions?: string[] },
  ) => void;
  /** v1.6.0: set group description (owner/lead only; server enforced). */
  setGroupDescription: (groupId: string, description: string) => Promise<boolean>;
  markChatRead: () => void;
  setRightPanelOpen: (open: boolean) => void;
  setRightPanelTab: (tab: "chat" | "logs" | "stats") => void;
  setAuthDialogOpen: (open: boolean) => void;
  setGroupManageOpen: (open: boolean) => void;
  setCreateGroupOpen: (open: boolean) => void;
  setJoinGroupOpen: (open: boolean) => void;
  setJoinCodePrefill: (code: string) => void;
}

const CLIENT_ID_STORAGE = "taskflow.cloud.clientId";

function getOrCreateClientInstanceId(): string {
  try {
    const existing = sessionStorage.getItem(CLIENT_ID_STORAGE);
    if (existing) return existing;
    const created = createId();
    sessionStorage.setItem(CLIENT_ID_STORAGE, created);
    return created;
  } catch {
    return createId();
  }
}

let ws: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let reconnectAttempts = 0;
let manualClose = false;

function cleanupSocket() {
  manualClose = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (ws) {
    try {
      ws.close();
    } catch {
      // ignore
    }
    ws = null;
  }
}

function applyBoardFromServer(columns: Column[], tasks: Task[]) {
  const safeCols = columns.length === 3 ? sortByPosition(columns) : DEFAULT_COLUMNS;
  useTaskStore.setState({
    tasks: sortByPosition(tasks),
    columns: safeCols,
    hydrated: true,
    loading: false,
    error: null,
  });
}

/** Apply an incremental board operation from another group member. */
function applyRemoteBoardOp(op: BoardOpName, payload: Record<string, unknown>) {
  const { tasks, columns } = useTaskStore.getState();
  const next = applyBoardOpToState({ tasks, columns }, op, payload);
  useTaskStore.setState({ tasks: next.tasks, columns: next.columns });
}

function resolveChatRole(m: ChatMessage, groups: CloudGroup[]): GroupRole | null {
  const group = groups.find((g) => g.id === m.groupId);
  const member = group?.members?.find((memberItem) => memberItem.id === m.userId);
  return member?.role ?? m.userRole ?? null;
}

async function loadGroupSideData(set: (partial: Partial<GroupStoreState>) => void, get: () => GroupStoreState, groupId: string) {
  const { token, serverUrl } = get();
  if (!token || groupId === PERSONAL_GROUP_ID) return;
  try {
    const [msgRes, logRes, groupRes] = await Promise.all([
      cloudApi.getMessages(serverUrl, token, groupId),
      cloudApi.getLogs(serverUrl, token, groupId),
      cloudApi.getGroup(serverUrl, token, groupId),
    ]);
    if (get().activeGroupId !== groupId) return;
    const groups = get().groups.map((g) => (g.id === groupRes.group.id ? { ...g, ...groupRes.group } : g));
    // v1.4.1: restore the unread badge from history — messages that arrived while
    // the app was closed still count (persisted per-group last-read timestamp).
    const stateNow = get();
    const chatVisible = stateNow.rightPanelOpen && stateNow.rightPanelTab === "chat";
    const unread = chatVisible
      ? 0
      : countUnreadFromHistory(msgRes.messages, stateNow.user?.id ?? null, loadLastChatReadMs(groupId));
    if (chatVisible) persistChatRead(groupId, msgRes.messages);
    set({
      messages: msgRes.messages.map((m) => ({ ...m, userRole: resolveChatRole(m, groups) })),
      logs: logRes.entries,
      unreadChatCount: unread,
    });
    updateGroupInList(set, get, groupRes.group);
  } catch (err) {
    console.warn("Failed to load group side data:", err);
  }
}

function updateGroupInList(
  set: (partial: Partial<GroupStoreState>) => void,
  get: () => GroupStoreState,
  partialGroup: Partial<CloudGroup> & { id: string },
) {
  const nextUserId = get().user?.id;
  const groups = get().groups.map((g) => {
    if (g.id !== partialGroup.id) return g;
    const merged: CloudGroup = { ...g, ...partialGroup };
    // Keep viewer's own role synced from membership list when available
    const selfMember = nextUserId ? merged.members?.find((m) => m.id === nextUserId) : undefined;
    merged.role = selfMember?.role ?? partialGroup.role ?? g.role;
    if (partialGroup.members) merged.memberCount = partialGroup.members.length;
    return merged;
  });
  const nextUser = get().user;
  if (groups.length > 0) {
    setSessionContext(
      nextUser,
      groups.flatMap((g) => g.members.map((m) => ({ id: m.id, name: m.name, picture: m.picture }))),
    );
  }
  set({ groups });
}

function setSessionWithContext(
  set: (partial: Partial<GroupStoreState>) => void,
  partial: Partial<GroupStoreState>,
  user: UserProfile | null,
) {
  setSessionContext(user);
  set({ ...partial, user });
}

function groupsForDirectory(get: () => GroupStoreState, groupId: string) {
  const s = get();
  const active = s.groups.find((g) => g.id === groupId);
  return (active ? active.members : s.groups.flatMap((g) => g.members)).map((m) => ({
    id: m.id,
    name: m.name,
    picture: m.picture,
  }));
}

function connectWebSocket(set: (partial: Partial<GroupStoreState>) => void, get: () => GroupStoreState) {
  cleanupSocket();
  const { token, serverUrl, activeGroupId } = get();
  if (!token || activeGroupId === PERSONAL_GROUP_ID) {
    set({ connectionStatus: "offline" });
    return;
  }

  manualClose = false;
  set({ connectionStatus: reconnectAttempts > 0 ? "reconnecting" : "connecting" });

  const socket = new WebSocket(toWebSocketUrl(serverUrl, token));
  ws = socket;

  socket.onopen = () => {
    if (ws !== socket) return;
    reconnectAttempts = 0;
    set({ connectionStatus: "online" });
    socket.send(JSON.stringify({ type: "subscribe", groupIds: get().groups.map((g) => g.id) }));
    const activeId = get().activeGroupId;
    if (activeId !== PERSONAL_GROUP_ID) {
      socket.send(JSON.stringify({ type: "request-board", groupId: activeId }));
    }
    pingTimer = setInterval(() => {
      if (ws === socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "ping" }));
      }
    }, 25_000);
  };

  socket.onmessage = (ev) => {
    if (ws !== socket) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    const currentGroupId = get().activeGroupId;

    switch (msg.type) {
      case "board-op": {
        const gid = String(msg.groupId);
        if (gid !== currentGroupId || currentGroupId === PERSONAL_GROUP_ID) return;
        // Always apply server-normalized payload (idempotent reducer) so PIC names, comment ids,
        // and other server-stamped fields converge on every client including the origin sender.
        applyRemoteBoardOp(msg.op as BoardOpName, (msg.payload || {}) as Record<string, unknown>);
        set({ revision: Number(msg.revision) || get().revision });
        break;
      }

      case "board-snapshot":
      case "board-sync-needed": {
        const gid = String(msg.groupId);
        if (gid !== currentGroupId || currentGroupId === PERSONAL_GROUP_ID) break;
        const board = msg.board as { columns: Column[]; tasks: Task[]; revision: number } | undefined;
        if (board && Array.isArray(board.tasks) && Array.isArray(board.columns)) {
          applyBoardFromServer(board.columns, board.tasks);
          set({ revision: board.revision });
        }
        break;
      }

      case "chat-message": {
        const raw = msg.message as ChatMessage | undefined;
        if (!raw) break;
        const m: ChatMessage = { ...raw, userRole: resolveChatRole(raw, get().groups) };
        const isActiveGroup = m.groupId === currentGroupId;
        const prev = get().messages;
        if (isActiveGroup) {
          const exists = prev.some((x) => x.id === m.id || (m.clientId && x.clientId === m.clientId));
          const nextList = exists ? prev.map((x) => (x.id === m.id || (m.clientId && x.clientId === m.clientId) ? m : x)) : [...prev, m];
          const stateNow = get();
          const chatVisible = stateNow.rightPanelOpen && stateNow.rightPanelTab === "chat";
          if (chatVisible) persistChatRead(m.groupId, nextList);
          set({
            messages: nextList.slice(-300),
            unreadChatCount: nextUnreadChatCount({
              current: stateNow.unreadChatCount,
              isActiveGroup,
              alreadyExists: exists,
              isOwnMessage: m.userId === stateNow.user?.id,
              panelOpen: stateNow.rightPanelOpen,
              panelTab: stateNow.rightPanelTab,
            }),
          });
        }
        if (m.userId !== get().user?.id && !(get().rightPanelOpen && get().rightPanelTab === "chat" && isActiveGroup)) {
          const firstAtt = m.attachments?.[0] ?? null;
          const attToast = firstAtt
            ? String(firstAtt.mime || "").startsWith("image/")
              ? t("chat.imageToast")
              : t("chat.fileToast")
            : "";
          const body = m.text.slice(0, 120) || attToast;
          // v1.8.0: @mention gets its own, more prominent toast.
          const mentionedMe = Array.isArray(m.mentions) && Boolean(get().user?.id) && m.mentions.includes(get().user!.id);
          if (mentionedMe) {
            toast.message(t("chat.mentionToast", { name: m.userName }), {
              description: body,
              duration: 6000,
            });
          } else {
            toast.message(m.userName, {
              description: body,
              duration: 3500,
            });
          }
        }
        break;
      }

      case "activity-added": {
        const e = msg.entry as ActivityEntry | undefined;
        if (e && e.groupId === currentGroupId) {
          const list = [e, ...get().logs.filter((x) => x.id !== e.id)];
          set({ logs: list.slice(0, 300) });
        }
        break;
      }

      case "presence": {
        const gid = String(msg.groupId || "");
        const onlineUserIds = Array.isArray(msg.onlineUserIds) ? (msg.onlineUserIds as string[]) : [];
        const members = Array.isArray(msg.members) ? (msg.members as CloudGroup["members"]) : undefined;
        const groups = get().groups.map((g) =>
          g.id === gid
            ? {
                ...g,
                onlineUserIds,
                members: members
                  ? members.map((m) => ({ ...m, online: onlineUserIds.includes(m.id) }))
                  : g.members.map((m) => ({ ...m, online: onlineUserIds.includes(m.id) })),
              }
            : g,
        );
        set({ groups });
        break;
      }

      case "group-updated": {
        const g = msg.group as Partial<CloudGroup> & { id: string };
        if (g && g.id) updateGroupInList(set, get, g);
        if (g && g.id === currentGroupId) {
          // Refresh full group record (roles/membership) if needed
          const { token, serverUrl } = get();
          if (token) {
            void cloudApi
              .getGroup(serverUrl, token, g.id)
              .then((res) => {
                if (get().activeGroupId === g.id || get().groups.some((x) => x.id === g.id)) {
                  updateGroupInList(set, get, res.group);
                }
              })
              .catch(() => {});
          }
        }
        break;
      }

      case "membership-removed": {
        const gid = String(msg.groupId);
        const uid = String(msg.userId);
        if (uid === get().user?.id) {
          set({ groups: get().groups.filter((g) => g.id !== gid) });
          if (gid === currentGroupId) {
            toast.info(t("group.kickedNotice"));
            void get().selectPersonalBoard();
          }
        } else {
          void get().refreshGroups();
        }
        break;
      }

      case "group-deleted": {
        const gid = String(msg.groupId);
        set({ groups: get().groups.filter((g) => g.id !== gid) });
        if (gid === currentGroupId) {
          toast.info(t("group.groupDeletedNotice"));
          void get().selectPersonalBoard();
        }
        break;
      }

      case "membership-role-changed": {
        const gid = String(msg.groupId || "");
        const newRole = msg.role as GroupRole | undefined;
        void get().refreshGroups();
        if (gid === currentGroupId) {
          const labelMap: Record<string, { id: string; en: string }> = {
            owner: { id: "Admin", en: "Admin" },
            lead: { id: "Ketua Tim", en: "Team Lead" },
            staff: { id: "Anggota Tim", en: "Team Member" },
            viewer: { id: "Pengamat", en: "Viewer" },
          };
          const entry = labelMap[newRole || ""] || labelMap.staff;
          toast.info(
            getCurrentLanguage() === "en"
              ? `Your role in this group is now ${entry.en}`
              : `Peran Anda di grup ini kini ${entry.id}`,
          );
        }
        break;
      }

      case "op-rejected": {
        const gid = String(msg.groupId || "");
        const errorMsg = String(msg.error || "Operasi ditolak server");
        console.warn("[Cloud op rejected]", errorMsg);
        toast.error(errorMsg, { id: `op-rejected-${gid}`, duration: 4500 });
        if (gid === currentGroupId && currentGroupId !== PERSONAL_GROUP_ID) {
          const { token, serverUrl } = get();
          if (token) {
            void cloudApi
              .getBoard(serverUrl, token, currentGroupId)
              .then((board) => {
                applyBoardFromServer(board.columns, board.tasks);
                useGroupStore.setState({ revision: board.revision });
              })
              .catch(() => {});
          }
        }
        break;
      }

      case "error": {
        const errorMsg = String(msg.error || "");
        if (errorMsg) console.warn("[Cloud WS error]", errorMsg);
        break;
      }
    }
  };

  socket.onclose = () => {
    if (ws !== socket) return;
    ws = null;
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (manualClose || !get().token || get().activeGroupId === PERSONAL_GROUP_ID) {
      set({ connectionStatus: "offline" });
      return;
    }
    reconnectAttempts += 1;
    set({ connectionStatus: "reconnecting" });
    const delay = Math.min(15000, 800 * Math.pow(1.6, reconnectAttempts - 1));
    reconnectTimer = setTimeout(() => {
      if (!manualClose && get().activeGroupId !== PERSONAL_GROUP_ID) {
        connectWebSocket(set, get);
      }
    }, delay);
  };

  socket.onerror = () => {
    // handled by onclose
  };
}

/**
 * Synchronous REST board-op transport: resolves after server persisted the op (and broadcasts WS echo),
 * or throws CloudApiError with the exact server message on rejection (403/400). Caller handles rollback/UI.
 */
async function sendBoardOpSyncHttp(
  get: () => GroupStoreState,
  op: BoardOpName,
  payload: Record<string, unknown>,
): Promise<boolean> {
  const { activeGroupId, token, serverUrl } = get();
  if (activeGroupId === PERSONAL_GROUP_ID || !token) throw new Error("Sesi grup tidak aktif");
  const clientId = getOrCreateClientInstanceId();
  const mutationId = createId();
  const res = await cloudApi.postOp(serverUrl, token, activeGroupId, op, payload, clientId, mutationId, 45_000);
  if (res.board) {
    useGroupStore.setState({ revision: res.board.revision });
    if (Array.isArray(res.board.columns) && Array.isArray(res.board.tasks)) {
      applyBoardFromServer(res.board.columns, res.board.tasks);
    }
  }
  return true;
}

async function sendBoardOpViaTransport(
  get: () => GroupStoreState,
  op: BoardOpName,
  payload: Record<string, unknown>,
): Promise<boolean> {
  const { activeGroupId, token, serverUrl } = get();
  if (activeGroupId === PERSONAL_GROUP_ID || !token) return false;
  const clientId = getOrCreateClientInstanceId();

  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(
      JSON.stringify({
        type: "board-op",
        groupId: activeGroupId,
        op,
        payload,
        originClientId: clientId,
        clientMutationId: createId(),
      }),
    );
    return true;
  }

  // Fallback over HTTP when WS is reconnecting
  try {
    const res = await cloudApi.postOp(serverUrl, token, activeGroupId, op, payload, clientId);
    if (res.board) useGroupStore.setState({ revision: res.board.revision });
    return true;
  } catch (err) {
    toast.error(err instanceof Error ? err.message : getCurrentLanguage() === "en" ? "Failed to sync group changes" : "Gagal mengirim perubahan ke grup", {
      id: `http-op-fail-${activeGroupId}`,
      description: undefined,
    });
    const { token: tk, serverUrl: su } = get();
    if (tk) {
      cloudApi
        .getBoard(su, tk, activeGroupId)
        .then((board) => applyBoardFromServer(board.columns, board.tasks))
        .catch(() => {});
    }
    return false;
  }
}

// ---------------------------------------------------------------------------
// v1.4.1: remember the last active cloud group so a restart returns to the
// team board — this is also what makes offline chat messages surface as the
// unread badge immediately on relaunch (instead of landing on Personal).
// ---------------------------------------------------------------------------
const LAST_CLOUD_GROUP_KEY = "taskflow.lastCloudGroup.v1";

function loadLastCloudGroupId(): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage.getItem(LAST_CLOUD_GROUP_KEY) || null;
  } catch {
    return null;
  }
}

function saveLastCloudGroupId(groupId: string | null): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (groupId) localStorage.setItem(LAST_CLOUD_GROUP_KEY, groupId);
    else localStorage.removeItem(LAST_CLOUD_GROUP_KEY);
  } catch {
    // storage unavailable — restore simply stays disabled
  }
}

export const useGroupStore = create<GroupStoreState>((set, get) => ({
  hydrated: false,
  serverUrl: "http://127.0.0.1:8787",
  googleClientId: "",
  googleWebClientId: "",
  serverReachable: null,
  oauthConfiguredOnServer: false,
  user: null,
  token: null,
  signingIn: false,
  groups: [],
  groupsLoading: false,
  activeGroupId: PERSONAL_GROUP_ID,
  connectionStatus: "offline",
  revision: 0,
  messages: [],
  logs: [],
  unreadChatCount: 0,
  rightPanelOpen: false,
  rightPanelTab: "chat",
  authDialogOpen: false,
  groupManageOpen: false,
  createGroupOpen: false,
  joinGroupOpen: false,
  joinCodePrefill: "",
  joinFromLink: false,
  pendingAutoJoinCode: null,

  hydrateCloud: async () => {
    const prefs: CloudPrefs = await loadCloudPrefs();
    set({
      serverUrl: prefs.serverUrl,
      googleClientId: prefs.googleClientId,
      googleWebClientId: prefs.googleWebClientId,
    });

    // Try restoring session
    const stored = await loadStoredSession();
    if (stored) {
      const serverUrl = stored.serverUrl || prefs.serverUrl;
      try {
        const { user } = await cloudApi.me(serverUrl, stored.token);
        try {
          localStorage.setItem("taskflow.lastUserName", user.name);
        } catch {
          // ignore
        }
        setSessionWithContext(set, { token: stored.token, serverUrl }, user);
        await saveStoredSession({ token: stored.token, user, serverUrl });
        await get().refreshGroups();
      } catch (err) {
        if (err instanceof CloudApiError && err.status === 401) {
          await clearStoredSession();
        } else {
          // Offline or server not reachable — keep token so it retries later, stay on Personal board
          set({ token: stored.token, user: stored.user, serverUrl });
          await get().refreshGroups();
        }
      }
    }

    await get().checkServerConnection();

    // v1.4.1: return to the last active cloud group (membership verified) so the
    // board — and the offline-message unread badge — is right there on relaunch.
    const lastGroupId = loadLastCloudGroupId();
    if (
      lastGroupId &&
      lastGroupId !== PERSONAL_GROUP_ID &&
      get().token &&
      get().groups.some((g) => g.id === lastGroupId)
    ) {
      try {
        await get().selectCloudGroup(lastGroupId);
      } catch {
        // fall back to the Personal board silently
      }
    }

    // v1.6.0: signed-in users land on their cloud personal board ("Papan Pribadi")
    // when no specific cloud group was last active — on web AND desktop.
    if (
      get().token &&
      get().activeGroupId === PERSONAL_GROUP_ID &&
      !loadLastCloudGroupId()
    ) {
      const personalCloud = get().groups.find((g) => g.kind === "personal");
      if (personalCloud) {
        try {
          await get().selectCloudGroup(personalCloud.id);
        } catch {
          // keep the local personal placeholder; App shows the no-group notice on web
        }
      }
    }

    // v1.5.0 web: the personal (offline SQLite) board does not exist in the browser,
    // so land on the member's first group when no explicit last group was saved.
    if (
      isWebRuntime() &&
      get().token &&
      get().activeGroupId === PERSONAL_GROUP_ID &&
      get().groups.length > 0
    ) {
      try {
        await get().selectCloudGroup(get().groups[0].id);
      } catch {
        // keep the (hidden) personal placeholder; App shows the no-group notice
      }
    }

    set({ hydrated: true });

    // Resume a deep-link auto-join that arrived before stored session finished hydrating
    const deferredAutoJoin = get().pendingAutoJoinCode;
    if (deferredAutoJoin) {
      set({ pendingAutoJoinCode: null });
      if (get().token) {
        await get().joinGroup(deferredAutoJoin);
      } else {
        set({ joinCodePrefill: deferredAutoJoin, joinFromLink: true, joinGroupOpen: true, authDialogOpen: false });
      }
    }
  },

  setServerUrl: async (url) => {
    const clean = normalizeServerUrl(url) || "http://127.0.0.1:8787";
    set({ serverUrl: clean });
    await saveCloudPrefs({
      serverUrl: clean,
      googleClientId: get().googleClientId,
      googleWebClientId: get().googleWebClientId,
    });
    await get().checkServerConnection();
    const token = get().token;
    if (token) {
      try {
        const { user } = await cloudApi.me(clean, token);
        await saveStoredSession({ token, user, serverUrl: clean });
        await get().refreshGroups();
      } catch {
        // session belongs to a different server
        await get().signOut();
      }
    }
  },

  setGoogleClientId: async (clientId) => {
    const clean = clientId.trim();
    if (isWebRuntime()) {
      // On the web the manual override edits the "Web application" client id
      set({ googleWebClientId: clean });
      await saveCloudPrefs({
        serverUrl: get().serverUrl,
        googleClientId: get().googleClientId,
        googleWebClientId: clean,
      });
      return;
    }
    set({ googleClientId: clean });
    await saveCloudPrefs({
      serverUrl: get().serverUrl,
      googleClientId: clean,
      googleWebClientId: get().googleWebClientId,
    });
  },

  checkServerConnection: async () => {
    // v1.8.0: tolerate brief server restarts / tunnel blips — 3 tries, 600 ms
    // apart, so a 2-second container restart during a deploy no longer breaks
    // the login flow with "server unreachable".
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await cloudApi.health(get().serverUrl);
        const cfg = await cloudApi.getConfig(get().serverUrl);
        set({
          serverReachable: true,
          oauthConfiguredOnServer: cfg.oauthConfigured,
          googleClientId: cfg.googleClientId || get().googleClientId,
          googleWebClientId: cfg.googleWebClientId || get().googleWebClientId,
        });
        return true;
      } catch {
        set({ serverReachable: false });
        if (attempt < 2) {
          await new Promise<void>((resolve) => setTimeout(resolve, 600));
        }
      }
    }
    return false;
  },

  signInWithGoogle: async () => {
    if (get().signingIn) return false;
    set({ signingIn: true });
    try {
      // v1.5.0 web: use the "Web application" OAuth client; desktop keeps the loopback client
      let clientId = (isWebRuntime() ? get().googleWebClientId : get().googleClientId).trim();
      // Check server config if not provided locally
      if (!clientId) {
        const reachable = await get().checkServerConnection();
        if (!reachable) {
          toast.error(t("auth.loginFailed"), {
            // v1.8.0: on web the "run pnpm server:start" hint makes no sense
            description: isWebRuntime() ? t("auth.serverUnreachableWeb") : t("auth.serverUnreachable"),
          });
          return false;
        }
        clientId = (isWebRuntime() ? get().googleWebClientId : get().googleClientId).trim();
      }
      if (!clientId) {
        toast.error(t("auth.googleClientId"), {
          description: t("auth.clientIdMissing"),
        });
        set({ authDialogOpen: true });
        return false;
      }

      const oauthResult = await startGoogleOAuthPkce(clientId);
      const { token, user } = await cloudApi.loginWithCode(get().serverUrl, {
        ...oauthResult,
        clientId,
      });

      const serverUrl = get().serverUrl;
      try {
        localStorage.setItem("taskflow.lastUserName", user.name);
      } catch {
        // ignore
      }
      setSessionWithContext(set, { token, signingIn: false, authDialogOpen: false }, user);
      await saveStoredSession({ token, user, serverUrl });
      await saveCloudPrefs({
        serverUrl,
        googleClientId: clientId,
        googleWebClientId: get().googleWebClientId,
      });
      toast.success(`${t("auth.loginSuccess")} — ${user.name}`);
      await get().refreshGroups();

      // Resume a pending invite link / typed join code after Google login
      const pendingJoin = get().pendingAutoJoinCode;
      const prefillJoin = get().joinCodePrefill;
      if (pendingJoin) {
        set({ pendingAutoJoinCode: null, joinCodePrefill: pendingJoin });
        await get().joinGroup(pendingJoin);
      } else if (prefillJoin) {
        set({ joinGroupOpen: true });
      } else {
        // v1.6.0: land on the cloud personal board after signing in
        const personalCloud = get().groups.find((g) => g.kind === "personal");
        if (personalCloud && get().activeGroupId === PERSONAL_GROUP_ID) {
          try {
            await get().selectCloudGroup(personalCloud.id);
          } catch {
            // keep the local personal board on failure
          }
        }
      }

      if (!hasCompletedTour(user.id) && !pendingJoin && !prefillJoin) {
        setTimeout(() => useTourStore.getState().start(user.id), 700);
      }
      return true;
    } catch (err) {
      set({ signingIn: false });
      // v1.8.0: a network-level failure (status 0) on web reads as a connection
      // problem, not a dev hint — show a friendly, actionable message.
      if (err instanceof CloudApiError && err.status === 0 && isWebRuntime()) {
        toast.error(t("auth.loginFailed"), { description: t("auth.serverUnreachableWeb") });
        return false;
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes("dibatalkan oleh pengguna")) {
        toast.error(t("auth.loginFailed"), { description: msg });
      }
      return false;
    }
  },

  cancelSignIn: async () => {
    await cancelGoogleOAuthPkce();
    set({ signingIn: false });
  },

  signOut: async () => {
    const { token, serverUrl, activeGroupId } = get();
    if (activeGroupId !== PERSONAL_GROUP_ID) {
      await get().selectPersonalBoard();
    }
    cleanupSocket();
    setCloudBoardMode(null);
    if (token) await cloudApi.logout(serverUrl, token);
    await clearStoredSession();
    try {
      localStorage.removeItem("taskflow.lastUserName");
    } catch {
      // ignore
    }
    useTourStore.getState().stop();
    setSessionWithContext(set, {
      token: null,
      groups: [],
      messages: [],
      logs: [],
      connectionStatus: "offline",
    }, null);
    toast.success(t("auth.signedOut"));
  },

  refreshGroups: async () => {
    const { token, serverUrl } = get();
    if (!token) {
      set({ groups: [] });
      return;
    }
    set({ groupsLoading: true });
    try {
      const { groups } = await cloudApi.listGroups(serverUrl, token);
      setSessionContext(
        get().user,
        groups.flatMap((g) => g.members.map((m) => ({ id: m.id, name: m.name, picture: m.picture }))),
      );
      set({ groups, groupsLoading: false });
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "subscribe", groupIds: groups.map((g) => g.id) }));
      }
    } catch (err) {
      set({ groupsLoading: false });
      if (err instanceof CloudApiError && err.status === 401) {
        set({ token: null, user: null });
        await clearStoredSession();
      }
    }
  },

  createGroup: async (name) => {
    const { token, serverUrl, user } = get();
    if (!token) {
      set({ createGroupOpen: false, authDialogOpen: true });
      return null;
    }
    const cleanName = name.trim();
    if (!cleanName) return null;

    try {
      // Keep canonical column titles; `displayColumnTitle` localizes per viewer language
      void user;
      const { group } = await cloudApi.createGroup(serverUrl, token, cleanName, DEFAULT_COLUMNS);
      group.role = "owner";
      const { groups } = await cloudApi.listGroups(serverUrl, token);
      set({ groups, createGroupOpen: false });
      toast.success(t("group.groupCreated", { name: group.name }));
      await get().selectCloudGroup(group.id);
      return group;
    } catch (err) {
      toast.error(t("auth.createFailed"), {
        description: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  },

  joinGroup: async (code) => {
    const { token, serverUrl } = get();
    const cleanCode = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 12);
    if (!cleanCode) return null;
    if (!token) {
      set({
        joinGroupOpen: false,
        authDialogOpen: true,
        joinCodePrefill: cleanCode,
        pendingAutoJoinCode: cleanCode,
      });
      return null;
    }
    try {
      const { group, joined } = await cloudApi.joinGroup(serverUrl, token, cleanCode);
      const { groups } = await cloudApi.listGroups(serverUrl, token);
      set({
        groups,
        joinGroupOpen: false,
        joinCodePrefill: "",
        joinFromLink: false,
        pendingAutoJoinCode: null,
      });
      toast.success(
        joined
          ? t("group.groupJoined", { name: group.name })
          : t("group.alreadyInGroup", { name: group.name }),
      );
      await get().selectCloudGroup(group.id);
      return group;
    } catch (err) {
      set({ pendingAutoJoinCode: null });
      // If triggered by a deep link while logged in, open the panel with the code prefilled so user can retry
      if (!get().joinGroupOpen && get().joinFromLink) {
        set({ joinCodePrefill: cleanCode, joinGroupOpen: true });
      }
      toast.error(t("auth.joinFailed"), {
        description: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  },

  previewInviteCode: async (code) => {
    const { token, serverUrl } = get();
    const cleanCode = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 12);
    if (!token || cleanCode.length < 4) return null;
    try {
      return await cloudApi.invitePreview(serverUrl, token, cleanCode);
    } catch {
      return null;
    }
  },

  openJoinWithCode: (code, options = {}) => {
    const cleanCode = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 12);
    if (cleanCode.length < 4) return;
    const fromLink = options.fromLink !== false;
    const autoJoin = Boolean(options.autoJoin);

    if (autoJoin) {
      if (get().token && get().hydrated) {
        void get().joinGroup(cleanCode);
        return;
      }
      // Defer until session hydration finishes (or wait for Google login if unauthenticated)
      set({
        pendingAutoJoinCode: cleanCode,
        joinCodePrefill: cleanCode,
        joinFromLink: true,
        joinGroupOpen: !get().hydrated ? false : get().joinGroupOpen,
        authDialogOpen: get().hydrated ? true : false,
        groupManageOpen: false,
        createGroupOpen: false,
      });
      if (!get().hydrated) {
        set({ joinGroupOpen: false });
      }
      return;
    }

    set({
      joinCodePrefill: cleanCode,
      joinFromLink: fromLink,
      joinGroupOpen: true,
      groupManageOpen: false,
      createGroupOpen: false,
    });
  },

  renameGroup: async (groupId, name) => {
    const { token, serverUrl } = get();
    if (!token) return false;
    try {
      const { group } = await cloudApi.renameGroup(serverUrl, token, groupId, name);
      updateGroupInList(set, get, group);
      toast.success(t("group.groupRenamed"));
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengganti nama grup");
      return false;
    }
  },

  regenerateInviteCode: async (groupId, kind = "main") => {
    const { token, serverUrl } = get();
    if (!token) return;
    try {
      const { group } = await cloudApi.regenerateCode(serverUrl, token, groupId, kind);
      updateGroupInList(set, get, group);
      toast.success(t("group.codeReset"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengganti kode undangan");
    }
  },

  updateMemberRole: async (groupId, userId, role) => {
    const { token, serverUrl } = get();
    if (!token) return false;
    try {
      const { group } = await cloudApi.updateMemberRole(serverUrl, token, groupId, userId, role);
      updateGroupInList(set, get, group);
      toast.success(t("group.roleUpdated"));
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("group.roleUpdateFailed"));
      return false;
    }
  },

  transferOwnership: async (groupId, userId) => {
    const { token, serverUrl } = get();
    if (!token) return false;
    try {
      const { group } = await cloudApi.transferOwnership(serverUrl, token, groupId, userId);
      updateGroupInList(set, get, group);
      toast.success(t("group.ownershipTransferred"));
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("group.transferFailed"));
      return false;
    }
  },

  updateGroupSettings: async (groupId, settings) => {
    const { token, serverUrl } = get();
    if (!token) return false;
    try {
      const { group } = await cloudApi.updateGroupSettings(serverUrl, token, groupId, settings);
      updateGroupInList(set, get, group);
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("group.settingsUpdateFailed"));
      return false;
    }
  },

  removeMember: async (groupId, userId) => {
    const { token, serverUrl } = get();
    if (!token) return;
    try {
      await cloudApi.removeMember(serverUrl, token, groupId, userId);
      const { group } = await cloudApi.getGroup(serverUrl, token, groupId);
      updateGroupInList(set, get, group);
      toast.success(t("group.memberRemoved"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengeluarkan anggota");
    }
  },

  leaveGroup: async (groupId) => {
    const { token, serverUrl } = get();
    if (!token) return;
    try {
      await cloudApi.leaveGroup(serverUrl, token, groupId);
      set({ groups: get().groups.filter((g) => g.id !== groupId), groupManageOpen: false });
      if (get().activeGroupId === groupId) {
        await get().selectPersonalBoard();
      }
      toast.success(t("group.leftGroup"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal keluar grup");
    }
  },

  deleteGroup: async (groupId) => {
    const { token, serverUrl } = get();
    if (!token) return;
    try {
      await cloudApi.deleteGroup(serverUrl, token, groupId);
      set({ groups: get().groups.filter((g) => g.id !== groupId), groupManageOpen: false });
      if (get().activeGroupId === groupId) {
        await get().selectPersonalBoard();
      }
      toast.success(t("group.deletedGroup"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menghapus grup");
    }
  },

  selectPersonalBoard: async () => {
    cleanupSocket();
    setCloudBoardMode(null);
    set({
      activeGroupId: PERSONAL_GROUP_ID,
      connectionStatus: "offline",
      messages: [],
      logs: [],
      unreadChatCount: 0,
    });
    saveLastCloudGroupId(null);
    await useTaskStore.getState().hydrate();
    await useTaskStore.getState().loadLocalLogs();
  },

  selectCloudGroup: async (groupId) => {
    const { token, serverUrl } = get();
    if (!token || groupId === PERSONAL_GROUP_ID) return;

    cleanupSocket();
    setCloudBoardMode(null);
    set({
      activeGroupId: groupId,
      messages: [],
      logs: [],
      unreadChatCount: 0,
      connectionStatus: "connecting",
    });
    useTaskStore.setState({ loading: true });

    try {
      const board = await cloudApi.getBoard(serverUrl, token, groupId);
      applyBoardFromServer(board.columns, board.tasks);
      set({ revision: board.revision });

      const clientId = getOrCreateClientInstanceId();
      setCloudBoardMode({
        groupId,
        clientId,
        sendOp: (op, payload) => sendBoardOpViaTransport(get, op, payload),
        sendOpSync: (op, payload) => sendBoardOpSyncHttp(get, op, payload),
        fetchFullBoard: () => cloudApi.getBoard(serverUrl, token, groupId),
      });

      await loadGroupSideData(set, get, groupId);
      setSessionContext(get().user, groupsForDirectory(get, groupId));
      connectWebSocket(set, get);
      saveLastCloudGroupId(groupId);
    } catch (err) {
      set({ connectionStatus: "offline" });
      useTaskStore.setState({ loading: false });
      toast.error(t("auth.boardLoadFailed"), {
        description: err instanceof Error ? err.message : String(err),
      });
      await get().selectPersonalBoard();
    }
  },

  importPersonalTasksToActiveGroup: async () => {
    const { activeGroupId, groups } = get();
    if (activeGroupId === PERSONAL_GROUP_ID) return 0;
    const role = groups.find((g) => g.id === activeGroupId)?.role;
    if (!canManageColumns(role)) {
      toast.error(t("perm.noImport"));
      return 0;
    }

    const localTasks = await useTaskStore.getState().readLocalTasksDirect();
    const localCols = await useTaskStore.getState().readLocalColumnsDirect();
    if (localTasks.length === 0) return 0;

    // Send as merge batch via WS ops (each task via merge payload)
    const ok = await sendBoardOpViaTransport(get, "board.merge", {
      tasks: localTasks,
      columns: localCols,
    });
    if (!ok) return 0;

    // Apply locally too (idempotent)
    applyRemoteBoardOp("board.merge", { tasks: localTasks, columns: localCols });
    const refreshed = await cloudApi
      .getBoard(get().serverUrl, get().token!, activeGroupId)
      .catch(() => null);
    if (refreshed) {
      applyBoardFromServer(refreshed.columns, refreshed.tasks);
      set({ revision: refreshed.revision });
    }
    toast.success(t("group.importedTasks", { n: localTasks.length }));
    return localTasks.length;
  },

  sendChatMessage: (text, attachment, options) => {
    const clean = text.trim().slice(0, 2000);
    const { activeGroupId, user } = get();
    if (!clean && !attachment) return;
    if (activeGroupId === PERSONAL_GROUP_ID || !user) return;
    const clientId = createId();

    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: "chat-send",
          groupId: activeGroupId,
          text: clean,
          file: attachment ? { id: attachment.id, name: attachment.name } : null,
          // v1.8.0: reply-to + @mentions (server validates both)
          replyToId: options?.replyToId || null,
          mentions: options?.mentions && options.mentions.length ? options.mentions : null,
          clientId,
        }),
      );
    } else {
      toast.error("Koneksi grup sedang terputus — pesan belum terkirim");
    }
  },

  setGroupDescription: async (groupId, description) => {
    const { serverUrl, token } = get();
    if (!token || groupId === PERSONAL_GROUP_ID) return false;
    try {
      const res = await cloudApi.setGroupDescription(serverUrl, token, groupId, description.trim().slice(0, 2000));
      updateGroupInList(set, get, res.group);
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan deskripsi grup");
      return false;
    }
  },

  markChatRead: () => {
    persistChatRead(get().activeGroupId, get().messages);
    set({ unreadChatCount: 0 });
  },
  setRightPanelOpen: (open) => {
    const wasOpen = get().rightPanelOpen;
    set({ rightPanelOpen: open });
    if ((open && get().rightPanelTab === "chat") || (!open && wasOpen && get().rightPanelTab === "chat")) {
      persistChatRead(get().activeGroupId, get().messages);
      set({ unreadChatCount: 0 });
    }
  },
  setRightPanelTab: (tab) => {
    set({ rightPanelTab: tab });
    if (tab === "chat") {
      persistChatRead(get().activeGroupId, get().messages);
      set({ unreadChatCount: 0 });
    }
  },
  setAuthDialogOpen: (open) => set({ authDialogOpen: open }),
  setGroupManageOpen: (open) => set({ groupManageOpen: open }),
  setCreateGroupOpen: (open) => set({ createGroupOpen: open }),
  setJoinGroupOpen: (open) => {
    if (open) {
      // Manual open from menu: clear any stale link prefill so the field starts clean.
      set({ joinGroupOpen: true, joinCodePrefill: "", joinFromLink: false, pendingAutoJoinCode: null });
    } else {
      set({ joinGroupOpen: false, joinCodePrefill: "", joinFromLink: false, pendingAutoJoinCode: null });
    }
  },
  setJoinCodePrefill: (code) => set({ joinCodePrefill: code }),
}));
