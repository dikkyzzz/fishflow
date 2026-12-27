import { useEffect, useState } from "react";
import { Calendar, Check, ChevronDown, Trash2 } from "lucide-react";
import type { ColumnId, Priority, Task } from "@/types";
import { COLUMN_IDS, PRIORITIES } from "@/types";
import { toLocalDateTimeValue } from "@/lib/deadline";
import { taskAssigneeIds } from "@/lib/assignees";
import { Avatar } from "@/components/Avatar";
import { columnLabelById, priorityLabel, useI18n } from "@/i18n";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface TaskFormValues {
  title: string;
  description: string;
  status: ColumnId;
  priority: Priority;
  deadline: string | null;
  assigneeIds: string[];
}

export interface TaskFieldLocks {
  title?: boolean;
  description?: boolean;
  status?: boolean;
  priority?: boolean;
  deadline?: boolean;
  assignee?: boolean;
  /** Restrict status options to specific column ids */
  allowedStatusIds?: ColumnId[];
  /** Restrict PIC options (e.g. staff can only leave unassigned or self when creating) */
  allowedAssigneeIds?: Array<string | null>;
}

export function emptyTaskValues(status: ColumnId = "todo", priority: Priority = "medium"): TaskFormValues {
  return {
    title: "",
    description: "",
    status,
    priority,
    deadline: null,
    assigneeIds: [],
  };
}

export function valuesFromTask(task: Task): TaskFormValues {
  return {
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    deadline: task.deadline,
    assigneeIds: taskAssigneeIds(task),
  };
}

interface DeadlinePickerProps {
  value: string | null;
  onChange: (value: string | null) => void;
}

export function DeadlinePicker({ value, onChange, disabled = false }: DeadlinePickerProps & { disabled?: boolean }) {
  const { t } = useI18n();
  const datePart = value ? value.split("T")[0] : "";
  const timePart = value ? value.split("T")[1] || "17:00" : "17:00";

  const quickTime = /^\d{2}:\d{2}$/.test(timePart) ? timePart : "17:00";
  const quickSet = (kind: "today" | "tomorrow" | "week") => {
    const d = new Date();
    if (kind === "tomorrow") d.setDate(d.getDate() + 1);
    if (kind === "week") d.setDate(d.getDate() + 7);
    const [hh, mm] = quickTime.split(":").map(Number);
    d.setHours(Number.isFinite(hh) ? hh : 17, Number.isFinite(mm) ? mm : 0, 0, 0);
    onChange(toLocalDateTimeValue(d));
  };

  const periods = [
    { key: "morning", time: "08:00", label: t("taskForm.periodMorning") },
    { key: "noon", time: "12:00", label: t("taskForm.periodNoon") },
    { key: "afternoon", time: "16:00", label: t("taskForm.periodAfternoon") },
    { key: "evening", time: "19:00", label: t("taskForm.periodEvening") },
  ] as const;

  const applyPeriod = (time: string) => {
    const baseDate = datePart || toLocalDateTimeValue(new Date()).split("T")[0];
    onChange(`${baseDate}T${time}`);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Calendar className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="date"
            aria-label={t("taskForm.deadlineDate")}
            value={datePart}
            disabled={disabled}
            onChange={(e) => {
              const v = e.target.value;
              if (!v) {
                onChange(null);
              } else {
                onChange(`${v}T${timePart}`);
              }
            }}
            className="pl-9"
          />
        </div>
        <Input
          type="time"
          aria-label={t("taskForm.deadlineTime")}
          value={timePart}
          disabled={disabled || !datePart}
          onChange={(e) => {
            if (!disabled && datePart) onChange(`${datePart}T${e.target.value || "17:00"}`);
          }}
          className="w-28"
        />
        {value && !disabled && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("taskForm.clearDeadline")}
            onClick={() => onChange(null)}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        )}
      </div>
      {disabled ? null : (
      <>
        {/* Easy time-of-day picker: Pagi / Siang / Sore / Malam */}
        <div
          role="group"
          aria-label={t("taskForm.periodLabel")}
          className="flex flex-wrap items-center gap-1.5"
          data-testid="deadline-period-picker"
        >
          {periods.map((p) => {
            const active = Boolean(datePart) && timePart === p.time;
            return (
              <button
                key={p.key}
                type="button"
                data-testid={`deadline-period-${p.key}`}
                aria-pressed={active}
                onClick={() => applyPeriod(p.time)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                  active
                    ? "border-[#0284c7] bg-[#f0f9ff] text-[#0369a1] dark:border-[#38bdf8]/60 dark:bg-[#0284c7]/20 dark:text-[#7dd3fc]"
                    : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                {p.label}
                <span className="tabular-nums opacity-70">{p.time}</span>
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => quickSet("today")}
          className="rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
        >
          {t("taskForm.today")}
        </button>
        <button
          type="button"
          onClick={() => quickSet("tomorrow")}
          className="rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
        >
          {t("taskForm.tomorrow")}
        </button>
        <button
          type="button"
          onClick={() => quickSet("week")}
          className="rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
        >
          {t("taskForm.nextWeek")}
        </button>
        {value && (
          <button
            type="button"
            onClick={() => onChange(null)}
            className="rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
          >
            {t("taskForm.clear")}
          </button>
        )}
        </div>
      </>
      )}
    </div>
  );
}

interface TaskFormFieldsProps {
  values: TaskFormValues;
  onChange: (patch: Partial<TaskFormValues>) => void;
  titleInputRef?: React.RefObject<HTMLInputElement>;
  onSubmit?: () => void;
  locks?: TaskFieldLocks;
  isCloud?: boolean;
  members?: Array<{ id: string; name: string; picture?: string | null }>;
  /** Intercept selecting "Selesai" so caller opens the mandatory proof dialog instead */
  onRequestComplete?: () => void;
}

export function TaskFormFields({
  values,
  onChange,
  titleInputRef,
  onSubmit,
  locks,
  isCloud = false,
  members = [],
  onRequestComplete,
}: TaskFormFieldsProps) {
  const { t, lang } = useI18n();
  const [titleError, setTitleError] = useState<string | null>(null);

  useEffect(() => {
    if (values.title.trim()) setTitleError(null);
  }, [values.title]);

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="task-title">{t("taskForm.title")}</Label>
        <Input
          id="task-title"
          ref={titleInputRef}
          value={values.title}
          onChange={(e) => onChange({ title: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (!values.title.trim()) {
                setTitleError(t("taskForm.titleRequired"));
                titleInputRef?.current?.focus();
              } else {
                onSubmit?.();
              }
            }
          }}
          placeholder={t("taskForm.titlePlaceholder")}
          maxLength={200}
          autoComplete="off"
          disabled={locks?.title}
          aria-invalid={Boolean(titleError)}
        />
        {titleError && <p className="text-xs text-destructive">{titleError}</p>}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="task-description">{t("taskForm.notes")}</Label>
        <Textarea
          id="task-description"
          value={values.description}
          onChange={(e) => onChange({ description: e.target.value })}
          placeholder={t("taskForm.notesPlaceholder")}
          rows={4}
          disabled={locks?.description}
          className="min-h-[96px]"
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label>{t("taskForm.status")}</Label>
          <Select
            value={values.status}
            onValueChange={(v) => {
              if (v === "done" && values.status !== "done" && onRequestComplete) {
                onRequestComplete();
                return;
              }
              onChange({ status: v as ColumnId });
            }}
            disabled={locks?.status}
          >
            <SelectTrigger aria-label="Task status" data-testid="task-status-select">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {COLUMN_IDS.filter((c) => !locks?.allowedStatusIds || locks.allowedStatusIds.includes(c)).map((c) => (
                <SelectItem key={c} value={c}>
                  {columnLabelById(c, lang)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label>{t("taskForm.priority")}</Label>
          <Select
            value={values.priority}
            disabled={locks?.priority}
            onValueChange={(v) => onChange({ priority: v as Priority })}
          >
            <SelectTrigger aria-label="Task priority">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PRIORITIES.map((p) => (
                <SelectItem key={p} value={p}>
                  <span className="flex items-center gap-2">
                    <span
                      className={cn(
                        "h-2 w-2 rounded-full",
                        p === "high" ? "bg-[#0284c7]" : p === "medium" ? "bg-[#38bdf8]" : "bg-[#bae6fd]",
                      )}
                    />
                    {priorityLabel(p, "option", lang)}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="space-y-1.5">
        <Label>{t("taskForm.deadline")}</Label>
        <DeadlinePicker value={values.deadline} onChange={(deadline) => onChange({ deadline })} disabled={locks?.deadline} />
      </div>

      {isCloud && (
        <MultiAssigneePicker
          selectedIds={values.assigneeIds}
          onChange={(assigneeIds) => onChange({ assigneeIds })}
          members={members}
          disabled={locks?.assignee}
          allowedAssigneeIds={locks?.allowedAssigneeIds}
          staffLocked={Boolean(locks?.assignee)}
        />
      )}
    </div>
  );
}

interface MultiAssigneePickerProps {
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  members: Array<{ id: string; name: string; picture?: string | null }>;
  disabled?: boolean;
  allowedAssigneeIds?: Array<string | null>;
  staffLocked?: boolean;
}

/** Multi-PIC selector: one task can have 2+ people responsible (PIC). */
export function MultiAssigneePicker({
  selectedIds,
  onChange,
  members,
  disabled = false,
  allowedAssigneeIds,
  staffLocked = false,
}: MultiAssigneePickerProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const allowed = allowedAssigneeIds
    ? allowedAssigneeIds.filter((x): x is string => typeof x === "string")
    : null;
  const visibleMembers = members.filter((m) => !allowed || allowed.includes(m.id));

  const toggle = (id: string) => {
    if (disabled) return;
    if (allowed && !allowed.includes(id)) return;
    onChange(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
  };

  const selected = selectedIds
    .map((id) => members.find((m) => m.id === id))
    .filter((m): m is { id: string; name: string; picture?: string | null } => Boolean(m));

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label>{t("taskForm.assigneeMulti")}</Label>
        {!disabled && selectedIds.length > 0 && (
          <button
            type="button"
            onClick={() => onChange([])}
            aria-label={t("taskForm.assigneeClear")}
            className="rounded px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
          >
            {t("taskForm.assigneeClear")}
          </button>
        )}
      </div>

      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            aria-label={t("taskForm.assigneeMulti")}
            data-testid="task-assignee-select"
            data-testid-count={selectedIds.length}
            className={cn(
              "flex min-h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-2.5 py-1.5 text-left text-xs transition-colors",
              disabled
                ? "cursor-not-allowed opacity-60"
                : "cursor-pointer hover:border-[#0284c7]/50 dark:hover:border-[#38bdf8]/50",
            )}
          >
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
              {selected.length === 0 ? (
                <span className="text-muted-foreground">{t("taskForm.assigneePlaceholder")}</span>
              ) : (
                selected.map((m) => (
                  <span
                    key={m.id}
                    className="inline-flex max-w-[130px] items-center gap-1 rounded-md bg-accent px-1.5 py-0.5 text-[11px] font-medium text-accent-foreground"
                  >
                    <Avatar name={m.name} picture={m.picture || undefined} size={14} />
                    <span className="truncate">{m.name}</span>
                  </span>
                ))
              )}
            </span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-1.5">
          <div className="max-h-56 overflow-y-auto kanban-scroll" role="listbox" aria-multiselectable="true">
            {visibleMembers.length === 0 && (
              <p className="px-2 py-3 text-center text-[11px] text-muted-foreground">
                {t("taskForm.assigneeEmpty")}
              </p>
            )}
            {visibleMembers.map((m) => {
              const active = selectedIds.includes(m.id);
              return (
                <button
                  key={m.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-testid="assignee-option"
                  data-member-id={m.id}
                  onClick={() => toggle(m.id)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors cursor-pointer",
                    active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                  )}
                >
                  <span
                    className={cn(
                      "flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors",
                      active
                        ? "border-[#0284c7] bg-[#0284c7] text-white dark:border-[#38bdf8] dark:bg-[#0284c7]"
                        : "border-zinc-300 dark:border-zinc-600",
                    )}
                  >
                    {active && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                  </span>
                  <Avatar name={m.name} picture={m.picture || undefined} size={20} />
                  <span className="min-w-0 flex-1 truncate">{m.name}</span>
                </button>
              );
            })}
          </div>
        </PopoverContent>
      </Popover>

      <p className="text-[11px] text-muted-foreground">
        {staffLocked ? t("taskForm.assigneeStaffHint") : t("taskForm.assigneeMultiHint")}
      </p>
    </div>
  );
}
