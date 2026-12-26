import { useMemo } from "react";
import { motion } from "framer-motion";
import type { Task } from "@/types";
import { computeProgress } from "@/lib/filters";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

export function ProgressSummaryBar({
  tasks,
  now,
  compact = false,
  inline = false,
}: {
  tasks: Task[];
  now?: Date;
  compact?: boolean;
  inline?: boolean;
}) {
  const { t } = useI18n();
  const summary = useMemo(() => computeProgress(tasks, now ?? new Date()), [tasks, now]);

  return (
    <div
      className={cn(
        "flex items-center rounded-lg border border-border bg-card shadow-xs",
        inline ? "w-[104px] shrink-0 gap-1.5 px-2 py-1 h-7" : "gap-2.5 rounded-xl",
        !inline && (compact ? "px-2.5 py-1" : "px-3.5 py-1.5"),
      )}
    >
      <div className="flex items-baseline gap-1.5 shrink-0">
        <span className={cn("font-semibold tabular-nums text-foreground", inline ? "text-[11px]" : compact ? "text-xs" : "text-sm")}>
          {summary.percent}%
        </span>
        {!inline && <span className="text-[11px] text-muted-foreground hidden xl:inline">{t("progress.complete")}</span>}
      </div>

      <div
        className={cn("h-1.5 flex-1 max-w-[220px] overflow-hidden rounded-full bg-muted flex", (compact || inline) && "max-w-none")}
        role="progressbar"
        aria-valuenow={summary.percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={t("progress.progressAria", { percent: summary.percent })}
      >
        <motion.div
          className="h-full bg-emerald-500"
          initial={false}
          animate={{ width: `${summary.total ? (summary.done / summary.total) * 100 : 0}%` }}
          transition={{ type: "spring", stiffness: 260, damping: 28 }}
        />
        <motion.div
          className="h-full bg-blue-500/80"
          initial={false}
          animate={{
            width: `${summary.total ? (summary.inProgress / summary.total) * 100 : 0}%`,
          }}
          transition={{ type: "spring", stiffness: 260, damping: 28 }}
        />
      </div>

      <div className="hidden md:flex items-center gap-2.5 text-[11px] text-muted-foreground tabular-nums shrink-0">
        <span title={t("progress.todoHint")} className="inline-flex items-center gap-1">
          <span className="h-1.5 w-1.5 rounded-full bg-zinc-400" />
          {t("progress.todo", { n: summary.todo })}
        </span>
        <span title={t("progress.doingHint")} className="inline-flex items-center gap-1">
          <span className="h-1.5 w-1.5 rounded-full bg-blue-500" />
          {t("progress.doing", { n: summary.inProgress })}
        </span>
        <span title={t("progress.doneHint")} className="inline-flex items-center gap-1">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          {t("progress.done", { n: summary.done })}
        </span>
      </div>

      {summary.overdue > 0 && (
        <span className="ml-auto rounded-md bg-red-50 px-1.5 py-0.5 text-[10.5px] font-medium text-red-600 dark:bg-red-500/10 dark:text-red-400 shrink-0">
          {t("progress.overdue", { n: summary.overdue })}
        </span>
      )}
    </div>
  );
}
