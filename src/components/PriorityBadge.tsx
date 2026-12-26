import type { Priority } from "@/types";
import { cn } from "@/lib/utils";
import { priorityLabel, useI18n } from "@/i18n";

const CONFIG: Record<Priority, { dot: string; className: string }> = {
  low: {
    dot: "bg-zinc-400",
    className: "bg-zinc-100 text-zinc-600 border-zinc-200/80 dark:bg-zinc-800/70 dark:text-zinc-400 dark:border-zinc-700/60",
  },
  medium: {
    dot: "bg-blue-500",
    className: "bg-blue-50 text-blue-700 border-blue-200/70 dark:bg-blue-500/10 dark:text-blue-300 dark:border-blue-500/20",
  },
  high: {
    dot: "bg-rose-500",
    className: "bg-rose-50 text-rose-700 border-rose-200/70 dark:bg-rose-500/10 dark:text-rose-300 dark:border-rose-500/20",
  },
};

export function PriorityBadge({
  priority,
  compact = false,
}: {
  priority: Priority;
  compact?: boolean;
}) {
  const { lang } = useI18n();
  const cfg = CONFIG[priority] ?? CONFIG.medium;
  const label = priorityLabel(priority, "short", lang);
  const fullLabel = priorityLabel(priority, "option", lang);

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border font-medium leading-none shrink-0",
        compact ? "gap-1 px-1 py-[2px] text-[10px]" : "gap-1.5 px-1.5 py-0.5 text-[10.5px]",
        cfg.className,
      )}
      title={fullLabel}
    >
      <span className={cn("h-1.5 w-1.5 rounded-full", cfg.dot)} />
      {label}
    </span>
  );
}

export { CONFIG as PRIORITY_BADGE_CONFIG };
