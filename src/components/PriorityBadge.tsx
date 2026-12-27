import type { Priority } from "@/types";
import { cn } from "@/lib/utils";
import { priorityLabel, useI18n } from "@/i18n";

const CONFIG: Record<Priority, { bar: string; className: string; hex: string }> = {
  high: {
    bar: "bg-red-500",
    hex: "#ef4444",
    className:
      "border-red-200 bg-red-50 text-red-700 dark:border-red-500/35 dark:bg-red-500/12 dark:text-red-300",
  },
  medium: {
    bar: "bg-amber-500",
    hex: "#f59e0b",
    className:
      "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/35 dark:bg-amber-500/12 dark:text-amber-300",
  },
  low: {
    bar: "bg-emerald-500",
    hex: "#10b981",
    className:
      "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/35 dark:bg-emerald-500/12 dark:text-emerald-300",
  },
};

export function PriorityBadge({
  priority,
  compact = false,
}: {
  priority: Priority;
  compact?: boolean;
}) {
  const { t, lang } = useI18n();
  const cfg = CONFIG[priority] ?? CONFIG.medium;
  const label = priorityLabel(priority, "short", lang);
  const fullLabel = t("card.priorityWithValue", { p: label });

  return (
    <span
      data-testid="priority-badge"
      data-priority={priority}
      className={cn(
        "relative inline-flex items-center overflow-hidden rounded-[4px] border font-semibold leading-none shrink-0",
        compact ? "py-[2px] pl-2 pr-1.5 text-[9.5px]" : "py-1 pl-2.5 pr-2 text-[10.5px]",
        cfg.className,
      )}
      title={fullLabel}
    >
      <span aria-hidden="true" className={cn("absolute left-0 top-0 bottom-0 w-[3px]", cfg.bar)} />
      {fullLabel}
    </span>
  );
}

export { CONFIG as PRIORITY_BADGE_CONFIG };
