import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Clock, History, Trash2 } from "lucide-react";
import { useTaskStore } from "@/stores/taskStore";
import { useSettingsStore } from "@/stores/settingsStore";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  emptyTaskValues,
  TaskFormFields,
  valuesFromTask,
  type TaskFormValues,
} from "@/components/TaskFormFields";
import { formatRelativeTime } from "@/lib/utils";
import { useI18n } from "@/i18n";
import { DeadlineBadge } from "@/components/DeadlineBadge";
import { PriorityBadge } from "@/components/PriorityBadge";

/** New task creation modal */
export function NewTaskDialog() {
  const { t } = useI18n();
  const open = useSettingsStore((s) => s.ui.newTaskOpen);
  const defaultColumn = useSettingsStore((s) => s.ui.newTaskColumn);
  const defaultPriority = useSettingsStore((s) => s.settings.defaultPriority);
  const closeNewTask = useSettingsStore((s) => s.closeNewTask);

  const [values, setValues] = useState<TaskFormValues>(() =>
    emptyTaskValues(defaultColumn ?? "todo", defaultPriority),
  );
  const [submitting, setSubmitting] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setValues(emptyTaskValues(defaultColumn ?? "todo", defaultPriority));
      setSubmitting(false);
      const timer = setTimeout(() => titleRef.current?.focus(), 50);
      return () => clearTimeout(timer);
    }
  }, [open, defaultColumn, defaultPriority]);

  const handleSubmit = async () => {
    if (!values.title.trim() || submitting) return;
    setSubmitting(true);
    try {
      await useTaskStore.getState().createTask(values);
      toast.success(t("dialogs.taskCreated"), { description: values.title.trim() });
      closeNewTask();
    } catch {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && closeNewTask()}>
      <DialogContent className="max-w-md" data-testid="new-task-dialog">
        <DialogHeader>
          <DialogTitle>{t("dialogs.newTask")}</DialogTitle>
          <DialogDescription>{t("dialogs.newTaskDesc")}</DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmit();
          }}
        >
          <TaskFormFields
            values={values}
            onChange={(patch) => setValues((v) => ({ ...v, ...patch }))}
            titleInputRef={titleRef}
            onSubmit={() => void handleSubmit()}
          />

          <DialogFooter className="mt-6">
            <Button type="button" variant="outline" onClick={closeNewTask}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={!values.title.trim() || submitting}>
              {submitting ? t("dialogs.creating") : t("dialogs.createTask")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Task detail & inline editing modal */
export function TaskDetailDialog() {
  const { t } = useI18n();
  const editingTaskId = useSettingsStore((s) => s.ui.editingTaskId);
  const closeEditTask = useSettingsStore((s) => s.closeEditTask);
  const openDeleteTask = useSettingsStore((s) => s.openDeleteTask);
  const tasks = useTaskStore((s) => s.tasks);

  const task = tasks.find((t) => t.id === editingTaskId) ?? null;
  const [values, setValues] = useState<TaskFormValues>(emptyTaskValues());
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (task && editingTaskId) {
      setValues(valuesFromTask(task));
      setDirty(false);
    }
  }, [editingTaskId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!task) {
    return (
      <Dialog open={false} onOpenChange={(v) => !v && closeEditTask()}>
        <span />
      </Dialog>
    );
  }

  const handleSave = async (closeAfter = true) => {
    if (!values.title.trim() || saving) return;
    setSaving(true);
    try {
      await useTaskStore.getState().updateTask(task.id, {
        title: values.title,
        description: values.description,
        status: values.status,
        priority: values.priority,
        deadline: values.deadline,
      });
      setDirty(false);
      toast.success(t("dialogs.changesSaved"));
      if (closeAfter) closeEditTask();
    } finally {
      setSaving(false);
    }
  };

  const handleOpenChange = (open: boolean) => {
    if (!open) {
      if (dirty) {
        if (values.title.trim()) {
          void useTaskStore.getState().updateTask(task.id, {
            title: values.title,
            description: values.description,
            status: values.status,
            priority: values.priority,
            deadline: values.deadline,
          });
          toast.success(t("dialogs.changesSaved"));
        } else {
          toast.error(t("dialogs.emptyTitleDiscarded"));
        }
      }
      closeEditTask();
    }
  };

  return (
    <Dialog open={Boolean(editingTaskId)} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <div className="flex items-center gap-2 pr-6">
            <PriorityBadge priority={task.priority} />
            <DeadlineBadge deadline={values.deadline} status={values.status} />
          </div>
          <DialogTitle className="sr-only">{t("dialogs.detailTitle")}</DialogTitle>
          <DialogDescription className="sr-only">{t("dialogs.detailDesc")}</DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSave(true);
          }}
        >
          <TaskFormFields
            values={values}
            onChange={(patch) => {
              setValues((v) => ({ ...v, ...patch }));
              setDirty(true);
            }}
            onSubmit={() => void handleSave(true)}
          />

          <Separator className="my-4" />

          <div className="flex flex-wrap items-center justify-between gap-3 text-[11px] text-muted-foreground">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1" title={task.createdAt}>
                <Clock className="h-3 w-3" /> {t("dialogs.createdAgo", { time: formatRelativeTime(task.createdAt) })}
              </span>
              <span className="inline-flex items-center gap-1" title={task.updatedAt}>
                <History className="h-3 w-3" /> {t("dialogs.updatedAgo", { time: formatRelativeTime(task.updatedAt) })}
              </span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={() => {
                closeEditTask();
                openDeleteTask(task.id);
              }}
            >
              <Trash2 className="h-3.5 w-3.5" /> {t("common.delete")}
            </Button>
          </div>

          <DialogFooter className="mt-4">
            <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
              {t("common.close")}
            </Button>
            <Button
              type="submit"
              disabled={!values.title.trim() || saving}
              onClick={(e) => {
                e.preventDefault();
                void handleSave(true);
              }}
            >
              {saving ? t("common.saving") : t("dialogs.saveChanges")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Explicit confirmation before deleting any task — prevents accidental deletion. */
export function DeleteTaskDialog() {
  const { t } = useI18n();
  const deletingTaskId = useSettingsStore((s) => s.ui.deletingTaskId);
  const closeDeleteTask = useSettingsStore((s) => s.closeDeleteTask);
  const tasks = useTaskStore((s) => s.tasks);
  const task = tasks.find((t) => t.id === deletingTaskId) ?? null;

  const confirmDelete = async () => {
    if (!task) {
      closeDeleteTask();
      return;
    }
    const deleted = await useTaskStore.getState().deleteTask(task.id);
    closeDeleteTask();
    if (deleted) {
      toast.success(t("dialogs.taskDeleted"), {
        description: deleted.title,
        duration: 6000,
        action: {
          label: t("common.undo"),
          onClick: () => {
            void useTaskStore.getState().restoreTask(deleted);
            toast.success(t("dialogs.taskRestored"));
          },
        },
      });
    }
  };

  return (
    <AlertDialog open={Boolean(deletingTaskId)} onOpenChange={(v) => !v && closeDeleteTask()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("dialogs.deleteThisTask")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("dialogs.deleteConfirmDesc", { title: task?.title ?? "" })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={(e) => {
              e.preventDefault();
              void confirmDelete();
            }}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {t("dialogs.deleteTaskConfirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
