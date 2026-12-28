export const COLUMN_IDS = ["todo", "in_progress", "done"] as const;

export type ColumnId = (typeof COLUMN_IDS)[number];

export function isColumnId(value: unknown): value is ColumnId {
  return typeof value === "string" && (COLUMN_IDS as readonly string[]).includes(value);
}

export interface Column {
  id: ColumnId;
  title: string;
  position: string;
}

export const PRIORITIES = ["low", "medium", "high"] as const;
export type Priority = (typeof PRIORITIES)[number];

export interface TaskComment {
  id: string;
  userId: string;
  userName: string;
  userPicture?: string;
  text: string;
  createdAt: string;
}

export interface TaskAssignee {
  id: string;
  name: string;
  picture?: string | null;
}

export interface Task {
  id: string;
  title: string;
  description: string;
  status: ColumnId;
  priority: Priority;
  /** Local datetime string `YYYY-MM-DDTHH:mm` or null */
  deadline: string | null;
  /** Fractional-indexing key for stable ordering within a column */
  position: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  /** Multi-PIC list (2+ people). Legacy single-PIC fields mirror the first entry for compatibility. */
  assignees?: TaskAssignee[];
  assigneeIds?: string[];
  /** Primary/first person responsible (PIC) — user id in cloud group, or null */
  assigneeId?: string | null;
  assigneeName?: string | null;
  assigneePicture?: string | null;
  /** Visible claim proof: who claimed this unassigned task and when */
  claimedById?: string | null;
  claimedByName?: string | null;
  claimedAt?: string | null;
  /** Verified creator user id (set by server on cloud boards) */
  createdById?: string | null;
  /** Progress comments with verified author name & timestamp */
  comments?: TaskComment[];
  /** Required proof of completion (link and/or uploaded file + comment) attached when moved to Done */
  completionProof?: TaskCompletionProof | null;
}

export interface CompletionFileRef {
  /** Server/local SQLite proof_files row id */
  id: string;
  name: string;
  mime: string;
  size: number;
}

export interface TaskCompletionProof {
  /** Validated http(s) proof link (optional if at least one file is attached) */
  url?: string | null;
  /** Attached proof files metadata (binary lives in proof_files table, never in board JSON) */
  files: CompletionFileRef[];
  /** Result note / comment explaining why this task is done (also mirrored into comments) */
  comment: string;
  completedById?: string | null;
  completedByName?: string | null;
  completedAt: string;
}

export interface CreateTaskInput {
  title: string;
  description?: string;
  status?: ColumnId;
  priority?: Priority;
  deadline?: string | null;
  assigneeId?: string | null;
  assigneeIds?: string[];
}

export interface UpdateTaskInput {
  title?: string;
  description?: string;
  status?: ColumnId;
  priority?: Priority;
  deadline?: string | null;
  assigneeId?: string | null;
  assigneeIds?: string[];
}

export type ThemeMode = "light" | "dark" | "system";

export type SortMode = "manual" | "priority" | "deadline" | "created" | "title";

export type DeadlineFilter =
  | "all"
  | "overdue"
  | "today"
  | "week"
  | "has_deadline"
  | "no_deadline";

export interface FilterState {
  search: string;
  priorities: Priority[];
  deadline: DeadlineFilter;
  sortMode: SortMode;
  /** "all" | "me" | "unassigned" | specific userId */
  assigneeFilter: string;
  /** v1.4.2: filter done tasks by their completion date (completedAt). */
  doneDate: DoneDateFilter;
  /** v1.4.2: local YYYY-MM-DD when doneDate === "date". */
  doneDateValue: string;
}

/** v1.4.2: done-column completion-date filter. */
export type DoneDateFilter = "all" | "today" | "week" | "date";

export type ShortcutPreset = "Ctrl+Shift+Space" | "Ctrl+Alt+T" | "Ctrl+Shift+J";

export type Language = "id" | "en";

export interface AppSettings {
  language: Language;
  theme: ThemeMode;
  alwaysOnTop: boolean;
  launchOnStartup: boolean;
  closeToTray: boolean;
  showProgress: boolean;
  compactMode: boolean;
  collapsedColumns: Record<ColumnId, boolean>;
  deadlineNotifications: boolean;
  globalShortcutEnabled: boolean;
  globalShortcut: ShortcutPreset;
  defaultPriority: Priority;
}

export const DEFAULT_SETTINGS: AppSettings = {
  language: "id",
  theme: "light",
  alwaysOnTop: false,
  launchOnStartup: false,
  closeToTray: true,
  showProgress: true,
  compactMode: false,
  collapsedColumns: {
    todo: false,
    in_progress: false,
    done: false,
  },
  deadlineNotifications: false,
  globalShortcutEnabled: false,
  globalShortcut: "Ctrl+Shift+Space",
  defaultPriority: "medium",
};

export const DEFAULT_COLUMN_TITLES: Record<ColumnId, string> = {
  todo: "To Do",
  in_progress: "In Progress",
  done: "Done",
};

export const DEFAULT_COLUMNS: Column[] = [
  { id: "todo", title: "To Do", position: "a0" },
  { id: "in_progress", title: "In Progress", position: "a1" },
  { id: "done", title: "Done", position: "a2" },
];

export interface FilterStateSnapshot extends FilterState {}

export const DEFAULT_FILTER_STATE: FilterStateSnapshot = {
  search: "",
  priorities: [],
  deadline: "all",
  sortMode: "manual",
  assigneeFilter: "all",
  doneDate: "all",
  doneDateValue: "",
};

// ---- Cloud collaboration & auth domain types ----

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  picture: string;
  createdAt?: string;
}

export type GroupRole = "owner" | "lead" | "staff" | "viewer";

export interface GroupMember {
  id: string;
  name: string;
  email: string;
  picture: string;
  role: GroupRole;
  joinedAt: string;
  online: boolean;
}

export interface CloudGroup {
  id: string;
  code: string | null;
  viewerCode?: string | null;
  name: string;
  /** v1.6.0: "personal" = the user's auto-provisioned cloud personal board (single member). */
  kind?: "team" | "personal";
  role: GroupRole | null;
  memberCount: number;
  createdAt: string;
  members: GroupMember[];
  onlineUserIds: string[];
  requireDoneApproval?: boolean;
  /** v1.3.0: require link/file proof + comment when moving tasks to Done (defaults to true on server) */
  requireDoneProof?: boolean;
  /** v1.6.0: group description shown in the chat panel (important links, notes). Owner/lead editable. */
  description?: string;
}

export interface ChatMessage {
  id: string;
  groupId: string;
  userId: string;
  userName: string;
  userPicture?: string;
  /** Server-stamped role of the sender in this group (never trusted from client payload). */
  userRole?: GroupRole | null;
  text: string;
  clientId?: string | null;
  /** v1.6.0 legacy: image attachment (old clients / old rows). */
  imageFileId?: string | null;
  imageName?: string | null;
  /** v1.7.0: one attachment of any type ≤2 MB (stored server-side, member-only URL). */
  attachments?: ChatAttachment[] | null;
  /** v1.8.0: quoted snapshot of the message this one replies to (survives original deletion). */
  replyTo?: ChatReplySnapshot | null;
  /** v1.8.0: userIds of group members mentioned as @Name in the text. */
  mentions?: string[] | null;
  createdAt: string;
}

/** v1.8.0: denormalized snapshot of the quoted message stored by the server. */
export interface ChatReplySnapshot {
  id: string;
  userId: string;
  userName: string;
  text: string;
}

/** v1.7.0: a chat attachment referenced by its member-only file id. */
export interface ChatAttachment {
  id: string;
  name: string;
  mime: string;
  size: number;
}

export interface InvitePreview {
  groupId: string;
  name: string;
  memberCount: number;
  roleIfJoining: GroupRole;
  kind: "main" | "viewer";
}

export type ActivityAction =
  | "task.created"
  | "task.updated"
  | "task.deleted"
  | "task.restored"
  | "task.moved"
  | "task.reordered"
  | "column.renamed"
  | "column.moved"
  | "group.created"
  | "group.renamed"
  | "member.joined"
  | "member.removed"
  | "member.left"
  | "group.synced"
  | string;

export interface ActivityEntry {
  id: string;
  groupId: string;
  userId: string;
  userName: string;
  action: string;
  summary: string;
  entityId?: string | null;
  createdAt: string;
}

/** Sentinel ID for the local offline Personal board (backed by SQLite, not cloud). */
export const PERSONAL_GROUP_ID = "local-personal";
