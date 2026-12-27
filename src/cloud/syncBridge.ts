import type { Column, Task } from "@/types";

export type BoardOpName =
  | "task.create"
  | "task.update"
  | "task.delete"
  | "task.move"
  | "task.complete"
  | "task.claim"
  | "tasks.batchMove"
  | "tasks.rebalance"
  | "columns.update"
  | "board.merge"
  | "board.snapshot"
  | "comment.add"
  | "comment.delete";

export type CloudModeInfo = {
  groupId: string;
  clientId: string;
  sendOp: (op: BoardOpName, payload: Record<string, unknown>) => Promise<boolean>;
  /**
   * Synchronous HTTP board-op transport that resolves only after the server accepted & persisted the op,
   * or rejects with the exact server error message. Used for operations that must not apply optimistically
   * on failure (e.g. `task.complete` with proof).
   */
  sendOpSync?: (op: BoardOpName, payload: Record<string, unknown>) => Promise<boolean>;
  fetchFullBoard: () => Promise<{ columns: Column[]; tasks: Task[]; revision: number } | null>;
};

let activeCloudMode: CloudModeInfo | null = null;

export function setCloudBoardMode(mode: CloudModeInfo | null): void {
  activeCloudMode = mode;
}

export function getCloudBoardMode(): CloudModeInfo | null {
  return activeCloudMode;
}

export function isCloudBoardActive(): boolean {
  return activeCloudMode !== null;
}

export async function sendCloudBoardOp(
  op: BoardOpName,
  payload: Record<string, unknown>,
): Promise<boolean> {
  if (!activeCloudMode) return false;
  return activeCloudMode.sendOp(op, payload);
}

/** Send a board op over synchronous HTTP so caller can await authoritative server acceptance. */
export async function sendCloudBoardOpSync(
  op: BoardOpName,
  payload: Record<string, unknown>,
): Promise<boolean> {
  if (!activeCloudMode || !activeCloudMode.sendOpSync) {
    throw new Error("Koneksi server grup tidak tersedia");
  }
  return activeCloudMode.sendOpSync(op, payload);
}
