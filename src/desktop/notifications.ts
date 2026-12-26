import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import { isTauriRuntime } from "@/db/client";
import { parseLocalDateTime } from "@/lib/deadline";
import { getRuntimeLanguage } from "@/i18n/runtimeLang";
import type { Task } from "@/types";

const NOTIFIED_KEY = "taskflow.notified.deadlines.v1";

export async function ensureNotificationPermission(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    let granted = await isPermissionGranted();
    if (!granted) {
      const permission = await requestPermission();
      granted = permission === "granted";
    }
    return granted;
  } catch {
    return false;
  }
}

function readNotifiedMap(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(NOTIFIED_KEY) || "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

function writeNotifiedMap(map: Record<string, string>): void {
  try {
    localStorage.setItem(NOTIFIED_KEY, JSON.stringify(map));
  } catch {
    // ignore storage failure
  }
}

/** Send native Windows toast notifications for tasks that just became overdue or are due soon. */
export async function checkDeadlineNotifications(tasks: readonly Task[]): Promise<number> {
  if (!isTauriRuntime()) return 0;
  let granted = false;
  try {
    granted = await isPermissionGranted();
  } catch {
    granted = false;
  }
  if (!granted) return 0;

  const now = Date.now();
  const notified = readNotifiedMap();
  let sent = 0;

  for (const task of tasks) {
    if (task.status === "done" || !task.deadline) continue;
    const dueMs = parseLocalDateTime(task.deadline).getTime();
    if (Number.isNaN(dueMs)) continue;

    // Notify once when overdue, or 30 minutes before due
    const overdueWindow = now >= dueMs && now - dueMs < 12 * 3_600_000;
    const upcomingWindow = dueMs - now > 0 && dueMs - now <= 30 * 60_000;
    const signature = overdueWindow ? `overdue:${task.deadline}` : upcomingWindow ? `soon:${task.deadline}` : null;

    if (signature && notified[task.id] !== signature) {
      try {
        const isId = getRuntimeLanguage() === "id";
        sendNotification({
          title: overdueWindow
            ? isId
              ? "Tugas terlambat"
              : "Task overdue"
            : isId
              ? "Tugas segera jatuh tempo"
              : "Task due soon",
          body: task.title,
        });
        notified[task.id] = signature;
        sent++;
      } catch {
        // Ignore notification send failure
      }
    }
  }

  // Clean up stale IDs
  const taskIds = new Set(tasks.map((t) => t.id));
  for (const key of Object.keys(notified)) {
    if (!taskIds.has(key)) delete notified[key];
  }

  if (sent > 0) writeNotifiedMap(notified);
  return sent;
}
