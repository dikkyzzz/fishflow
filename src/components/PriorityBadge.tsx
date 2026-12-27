import type { Priority } from "@/types";
import { cn } from "@/lib/utils";
import { priorityLabel, useI18n } from "@/i18n";

const CONFIG: Record<Priority, { bar: string; className: string; hex: string }> = {
  high: {
    bar: "bg-[#d62828]",
    hex: "#d62828",
    className:
      "border-[#d62828]/40 bg-[#fff1f0] text-[#b91c1c] dark:border-[#ef4444]/45 dark:bg-[#dc2626]/18 dark:text-[#fca5a5]",
  },
  medium: {
    bar: "bg-[#d97706]",
    hex: "#d97706",
    className:
      "border-[#d97706]/40 bg-[#fffbeb] text-[#92400e] dark:border-[#f59e0b]/45 dark:bg-[#d97706]/18 dark:text-[#fcd34d]",
  },
  low: {
    bar: "bg-[#0033cc]",
    hex: "#0033cc",
    className:
      "border-[#0033cc]/30 bg-[#eff4ff] text-[#0033cc] dark:border-[#4d79ff]/40 dark:bg-[#0033cc]/20 dark:text-[#9db8ff]",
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
