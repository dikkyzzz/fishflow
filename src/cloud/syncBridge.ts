import type { Column, Task } from "@/types";

export type BoardOpName =
  | "task.create"
  | "task.update"
  | "task.delete"
  | "task.move"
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
