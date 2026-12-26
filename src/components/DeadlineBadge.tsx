import { CalendarClock, Check } from "lucide-react";
import type { Task } from "@/types";
import { getDeadlineInfo } from "@/lib/deadline";
import { cn } from "@/lib/utils";
import { useI18n } from "@/i18n";

export function DeadlineBadge({
  deadline,
  status,
  now,
  compact = false,
  tiny = false,
}: {
  deadline: Task["deadline"];
  status: Task["status"];
  now?: Date;
  compact?: boolean;
  tiny?: boolean;
}) {
  // Re-render on language changes via hook
  useI18n();
  const info = getDeadlineInfo(deadline, status, now);
  if (!info) return null;

  const toneClass =
    info.tone === "done"
      ? "text-zinc-500 bg-zinc-100/80 dark:text-zinc-400 dark:bg-zinc-800/60"
      : info.tone === "overdue"
        ? "text-red-600 bg-red-50 dark:text-red-400 dark:bg-red-500/10 font-medium"
        : info.tone === "today"
          ? "text-amber-700 bg-amber-50 dark:text-amber-300 dark:bg-amber-500/10 font-medium"
          : "text-muted-foreground bg-muted/70";

  // Compact label: keep both short date label and time, just drop the comma separator
  const shortText = compact ? info.label.replace(", ", " ") : info.label;

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md leading-none min-w-0",
        tiny ? "gap-0.5 px-1 py-[2px] text-[9.5px]" : "gap-1 px-1.5 py-0.5 text-[10.5px] max-w-full",
        toneClass,
      )}
      title={info.fullLabel}
    >
      {info.tone === "done" ? (
        <Check className="h-2.5 w-2.5 shrink-0" />
      ) : (
        !tiny && <CalendarClock className="h-2.5 w-2.5 shrink-0" />
      )}
      <span className="truncate">{shortText}</span>
    </span>
  );
}
