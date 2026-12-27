import { Crown, Eye, ShieldCheck, UserCheck } from "lucide-react";
import type { GroupRole } from "@/types";
import { roleLabelKey } from "@/lib/permissions";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

/**
 * Single-hue role palette based on the FishFlow logo ocean blue (#0284c7).
 * Roles are distinguished by weight and the role label, keeping the UI calm.
 */
const ROLE_STYLE: Record<
  GroupRole,
  { bar: string; badge: string; icon: typeof Crown }
> = {
  owner: {
    bar: "bg-[#0284c7]",
    badge:
      "border-[#0284c7] bg-[#0284c7] text-white dark:border-[#38bdf8] dark:bg-[#0284c7] dark:text-white",
    icon: Crown,
  },
  lead: {
    bar: "bg-[#38bdf8]",
    badge:
      "border-[#38bdf8]/50 bg-[#e0f2fe] text-[#075985] dark:border-[#38bdf8]/40 dark:bg-[#0284c7]/18 dark:text-[#7dd3fc]",
    icon: ShieldCheck,
  },
  staff: {
    bar: "bg-[#bae6fd]",
    badge:
      "border-[#bae6fd] bg-[#f0f9ff] text-[#0369a1] dark:border-[#0c4a6e] dark:bg-[#0284c7]/10 dark:text-[#bae6fd]",
    icon: UserCheck,
  },
  viewer: {
    bar: "bg-zinc-500",
    badge:
      "border-zinc-300 bg-zinc-100/80 text-zinc-700 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-300",
    icon: Eye,
  },
};

export function RoleBadge({
  role,
  compact = false,
  className,
}: {
  role: GroupRole;
  compact?: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  const style = ROLE_STYLE[role] ?? ROLE_STYLE.staff;
  const Icon = style.icon;

  return (
    <span
      data-role={role}
      data-testid={`role-badge-${role}`}
      className={cn(
        "relative inline-flex shrink-0 items-center overflow-hidden whitespace-nowrap rounded-[4px] border font-semibold leading-none tracking-tight",
        compact ? "gap-1 py-[2px] pl-2 pr-1.5 text-[9.5px]" : "gap-1.5 py-0.5 pl-2.5 pr-2 text-[10.5px]",
        style.badge,
        className,
      )}
    >
      <span aria-hidden="true" className={cn("absolute left-0 top-0 bottom-0 w-[3px]", style.bar)} />
      <Icon className={cn("shrink-0", compact ? "h-2.5 w-2.5" : "h-3 w-3")} strokeWidth={2.4} />
      <span className="whitespace-nowrap">{t(roleLabelKey(role))}</span>
    </span>
  );
}
