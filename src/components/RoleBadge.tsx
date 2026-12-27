import { Crown, Eye, ShieldCheck, UserCheck } from "lucide-react";
import type { GroupRole } from "@/types";
import { roleLabelKey } from "@/lib/permissions";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

/**
 * Role palette aligned with the official BMKG logo accent bars
 * (ocean blue #0033CC and leaf green #009900 on a white base),
 * plus amber/red signal accents for the Owner badge.
 */
const ROLE_STYLE: Record<
  GroupRole,
  { bar: string; badge: string; icon: typeof Crown }
> = {
  owner: {
    bar: "bg-[#d97706]",
    badge:
      "border-[#d97706]/35 bg-[#fffbeb] text-[#92400e] dark:border-[#f59e0b]/40 dark:bg-[#f59e0b]/12 dark:text-[#fcd34d]",
    icon: Crown,
  },
  lead: {
    bar: "bg-[#0033cc]",
    badge:
      "border-[#0033cc]/30 bg-[#eff4ff] text-[#0033cc] dark:border-[#4d79ff]/40 dark:bg-[#0033cc]/20 dark:text-[#9db8ff]",
    icon: ShieldCheck,
  },
  staff: {
    bar: "bg-[#009900]",
    badge:
      "border-[#009900]/30 bg-[#effbf0] text-[#006b00] dark:border-[#22c55e]/35 dark:bg-[#009900]/18 dark:text-[#86efac]",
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
