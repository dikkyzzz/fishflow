import type { Task } from "@/types";
import { getTaskAssignees } from "@/lib/assignees";
import { parseLocalDateTime } from "@/lib/deadline";

export interface MemberPerformance {
  id: string;
  name: string;
  picture?: string | null;
  role?: string | null;
  total: number;
  todo: number;
  inProgress: number;
  done: number;
  overdue: number;
  percent: number;
}

export interface BoardPerformance {
  total: number;
  todo: number;
  inProgress: number;
  done: number;
  overdue: number;
  unassigned: number;
  percent: number;
  members: MemberPerformance[];
}

export interface PerformanceMember {
  id: string;
  name: string;
  picture?: string | null;
  role?: string | null;
}

function isOverdue(task: Task, now: Date): boolean {
  return task.status !== "done" && task.deadline !== null && parseLocalDateTime(task.deadline).getTime() < now.getTime();
}

function percentOf(done: number, total: number): number {
  return total === 0 ? 0 : Math.round((done / total) * 100);
}

/** Pure group/board performance summary derived from current tasks + group members. */
export function computeBoardStats(
  tasks: readonly Task[],
  members: readonly PerformanceMember[] = [],
  now: Date = new Date(),
): BoardPerformance {
  let todo = 0;
  let inProgress = 0;
  let done = 0;
  let overdue = 0;
  let unassigned = 0;

  const perMember = new Map<string, MemberPerformance>();
  for (const m of members) {
    perMember.set(m.id, {
      id: m.id,
      name: m.name,
      picture: m.picture ?? null,
      role: m.role ?? null,
      total: 0,
      todo: 0,
      inProgress: 0,
      done: 0,
      overdue: 0,
      percent: 0,
    });
  }

  for (const task of tasks) {
    if (task.status === "todo") todo++;
    else if (task.status === "in_progress") inProgress++;
    else done++;
    const late = isOverdue(task, now);
    if (late) overdue++;

    const assignees = getTaskAssignees(task);
    if (assignees.length === 0) {
      unassigned++;
      continue;
    }
    for (const a of assignees) {
      let entry = perMember.get(a.id);
      if (!entry) {
        entry = {
          id: a.id,
          name: a.name,
          picture: a.picture ?? null,
          role: null,
          total: 0,
          todo: 0,
          inProgress: 0,
          done: 0,
          overdue: 0,
          percent: 0,
        };
        perMember.set(a.id, entry);
      }
      if (!entry.name || entry.name === a.id) entry.name = a.name;
      if (!entry.picture && a.picture) entry.picture = a.picture;
      entry.total++;
      if (task.status === "todo") entry.todo++;
      else if (task.status === "in_progress") entry.inProgress++;
      else entry.done++;
      if (late) entry.overdue++;
    }
  }

  const memberStats = [...perMember.values()]
    .map((m) => ({ ...m, percent: percentOf(m.done, m.total) }))
    .sort((a, b) => {
      const roleOrder: Record<string, number> = { owner: 0, lead: 1, staff: 2, viewer: 3 };
      const ra = a.role ? roleOrder[a.role] ?? 9 : 9;
      const rb = b.role ? roleOrder[b.role] ?? 9 : 9;
      return ra - rb || b.done - a.done || b.total - a.total || a.name.localeCompare(b.name);
    });

  const total = tasks.length;
  return {
    total,
    todo,
    inProgress,
    done,
    overdue,
    unassigned,
    percent: percentOf(done, total),
    members: memberStats,
  };
}
