import { useEffect, useState } from "react";
import { Calendar, Trash2 } from "lucide-react";
import type { ColumnId, Priority, Task } from "@/types";
import { COLUMN_IDS, PRIORITIES } from "@/types";
import { toLocalDateTimeValue } from "@/lib/deadline";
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
import { cn } from "@/lib/utils";

export interface TaskFormValues {
  title: string;
  description: string;
  status: ColumnId;
  priority: Priority;
  deadline: string | null;
}

export function emptyTaskValues(status: ColumnId = "todo", priority: Priority = "medium"): TaskFormValues {
  return {
    title: "",
    description: "",
    status,
    priority,
    deadline: null,
  };
}

export function valuesFromTask(task: Task): TaskFormValues {
  return {
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    deadline: task.deadline,
  };
}

interface DeadlinePickerProps {
  value: string | null;
  onChange: (value: string | null) => void;
}

export function DeadlinePicker({ value, onChange }: DeadlinePickerProps) {
  const { t } = useI18n();
  const datePart = value ? value.split("T")[0] : "";
  const timePart = value ? value.split("T")[1] || "17:00" : "17:00";

  const quickSet = (kind: "today" | "tomorrow" | "week") => {
    const d = new Date();
    if (kind === "tomorrow") d.setDate(d.getDate() + 1);
    if (kind === "week") d.setDate(d.getDate() + 7);
    d.setHours(17, 0, 0, 0);
    onChange(toLocalDateTimeValue(d));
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
          disabled={!datePart}
          onChange={(e) => {
            if (datePart) onChange(`${datePart}T${e.target.value || "17:00"}`);
          }}
          className="w-28"
        />
        {value && (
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
    </div>
  );
}

interface TaskFormFieldsProps {
  values: TaskFormValues;
  onChange: (patch: Partial<TaskFormValues>) => void;
  titleInputRef?: React.RefObject<HTMLInputElement>;
  onSubmit?: () => void;
}

export function TaskFormFields({ values, onChange, titleInputRef, onSubmit }: TaskFormFieldsProps) {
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
          className="min-h-[96px]"
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label>{t("taskForm.status")}</Label>
          <Select value={values.status} onValueChange={(v) => onChange({ status: v as ColumnId })}>
            <SelectTrigger aria-label="Task status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {COLUMN_IDS.map((c) => (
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
                        p === "high" ? "bg-rose-500" : p === "medium" ? "bg-blue-500" : "bg-zinc-400",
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
        <DeadlinePicker value={values.deadline} onChange={(deadline) => onChange({ deadline })} />
      </div>
    </div>
  );
}
