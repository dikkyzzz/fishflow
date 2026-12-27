import type { Task, TaskAssignee } from "@/types";

type AssigneeSource = {
  assignees?: TaskAssignee[] | null;
  assigneeIds?: string[] | null;
  assigneeId?: string | null;
  assigneeName?: string | null;
  assigneePicture?: string | null;
};

function cleanList(list: TaskAssignee[]): TaskAssignee[] {
  const out: TaskAssignee[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item.id !== "string" || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push({
      id: item.id,
      name: item.name || item.id,
      picture: item.picture ?? null,
    });
  }
  return out;
}

/** Normalize multi-PIC (assignees/assigneeIds) and legacy single-PIC fields into one deduped list. */
export function normalizeTaskAssignees(source: AssigneeSource | null | undefined): TaskAssignee[] {
  if (!source) return [];
  const fromObjects: TaskAssignee[] = [];
  if (Array.isArray(source.assignees)) {
    for (const a of source.assignees) {
      if (a && typeof a === "object" && typeof a.id === "string") {
        fromObjects.push({
          id: a.id,
          name: typeof a.name === "string" && a.name ? a.name : a.id,
          picture: a.picture ?? null,
        });
      }
    }
  }
  const fromIds: TaskAssignee[] = [];
  if (Array.isArray(source.assigneeIds)) {
    const byId = new Map(fromObjects.map((a) => [a.id, a]));
    for (const id of source.assigneeIds) {
      if (typeof id !== "string" || !id) continue;
      const existing = byId.get(id);
      fromIds.push(existing ?? { id, name: id, picture: null });
    }
  }
  const combined = cleanList([...fromObjects, ...fromIds]);
  if (combined.length > 0) return combined;
  if (source.assigneeId) {
    return [
      {
        id: source.assigneeId,
        name: source.assigneeName || source.assigneeId,
        picture: source.assigneePicture ?? null,
      },
    ];
  }
  return [];
}

export function getTaskAssignees(task: Task): TaskAssignee[] {
  return normalizeTaskAssignees(task);
}

export function hasTaskAssignee(task: Task): boolean {
  return getTaskAssignees(task).length > 0;
}

export function taskAssigneeIds(task: Task): string[] {
  return getTaskAssignees(task).map((a) => a.id);
}

/** Build all task fields (multi + legacy mirror) from a normalized assignee list. */
export function assigneeFields(
  assignees: TaskAssignee[],
): Pick<Task, "assignees" | "assigneeIds" | "assigneeId" | "assigneeName" | "assigneePicture"> {
  const list = cleanList(assignees);
  const first = list[0] ?? null;
  return {
    assignees: list,
    assigneeIds: list.map((a) => a.id),
    assigneeId: first?.id ?? null,
    assigneeName: first?.name ?? null,
    assigneePicture: first?.picture ?? null,
  };
}

export function formatAssigneeNames(task: Task): string {
  return getTaskAssignees(task)
    .map((a) => a.name)
    .join(", ");
}
