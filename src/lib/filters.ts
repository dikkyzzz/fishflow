import type { FilterState, Priority, Task } from "@/types";
import { getTaskAssignees, hasTaskAssignee, taskAssigneeIds } from "@/lib/assignees";
import { isWithinNextDays, parseLocalDateTime, startOfDay } from "@/lib/deadline";
import { matchesDoneDateFilter } from "@/lib/doneTracking";

const PRIORITY_WEIGHT: Record<Priority, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

export function hasActiveFilters(filter: FilterState): boolean {
  return (
    filter.search.trim().length > 0 ||
    filter.priorities.length > 0 ||
    filter.deadline !== "all" ||
    (Boolean(filter.assigneeFilter) && filter.assigneeFilter !== "all") ||
    filter.doneDate !== "all"
  );
}

export function matchesFilter(
  task: Task,
  filter: FilterState,
  now: Date = new Date(),
  currentUserId: string | null = null,
): boolean {
  const query = filter.search.trim().toLowerCase();
  if (query) {
    const commentText = (task.comments || []).map((c) => c.text).join("\n");
    const assigneeNames = getTaskAssignees(task)
      .map((a) => a.name)
      .join("\n");
    const haystack = `${task.title}\n${task.description}\n${assigneeNames}\n${commentText}`.toLowerCase();
    if (!haystack.includes(query)) return false;
  }

  // v1.4.2: completion-date filter only narrows done tasks.
  if (!matchesDoneDateFilter(task, filter, now)) return false;

  const assigneeFilter = filter.assigneeFilter || "all";
  if (assigneeFilter === "me") {
    if (!currentUserId || !taskAssigneeIds(task).includes(currentUserId)) return false;
  } else if (assigneeFilter === "unassigned") {
    if (hasTaskAssignee(task)) return false;
  } else if (assigneeFilter !== "all") {
    if (!taskAssigneeIds(task).includes(assigneeFilter)) return false;
  }

  if (filter.priorities.length > 0 && !filter.priorities.includes(task.priority)) {
    return false;
  }

  switch (filter.deadline) {
    case "all":
      return true;
    case "no_deadline":
      return task.deadline === null;
    case "has_deadline":
      return task.deadline !== null;
    case "overdue":
      return (
        task.deadline !== null &&
        task.status !== "done" &&
        parseLocalDateTime(task.deadline).getTime() < now.getTime()
      );
    case "today": {
      if (task.deadline === null) return false;
      const d = startOfDay(parseLocalDateTime(task.deadline)).getTime();
      return d === startOfDay(now).getTime();
    }
    case "week":
      return (
        task.deadline !== null &&
        (task.status === "done" ||
          parseLocalDateTime(task.deadline).getTime() >= now.getTime()) &&
        isWithinNextDays(task.deadline, 7, now)
      );
  }
}

export function sortTasksForView(tasks: readonly Task[], sortMode: FilterState["sortMode"]): Task[] {
  const copy = [...tasks];
  switch (sortMode) {
    case "manual":
      return copy.sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0));
    case "priority":
      return copy.sort(
        (a, b) =>
          PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority] ||
          (a.position < b.position ? -1 : a.position > b.position ? 1 : 0),
      );
    case "deadline":
      return copy.sort((a, b) => {
        if (!a.deadline && !b.deadline) return a.position < b.position ? -1 : 1;
        if (!a.deadline) return 1;
        if (!b.deadline) return -1;
        return a.deadline.localeCompare(b.deadline);
      });
    case "created":
      return copy.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    case "title":
      return copy.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
  }
}

export interface ProgressSummary {
  total: number;
  todo: number;
  inProgress: number;
  done: number;
  percent: number;
  overdue: number;
}

export function computeProgress(tasks: readonly Task[], now: Date = new Date()): ProgressSummary {
  let todo = 0;
  let inProgress = 0;
  let done = 0;
  let overdue = 0;

  for (const task of tasks) {
    if (task.status === "todo") todo++;
    else if (task.status === "in_progress") inProgress++;
    else done++;

    if (
      task.status !== "done" &&
      task.deadline &&
      parseLocalDateTime(task.deadline).getTime() < now.getTime()
    ) {
      overdue++;
    }
  }

  const total = tasks.length;
  return {
    total,
    todo,
    inProgress,
    done,
    percent: total === 0 ? 0 : Math.round((done / total) * 100),
    overdue,
  };
}
