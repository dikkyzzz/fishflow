import { useState } from "react";
import { cn } from "@/lib/utils";

const AVATAR_COLORS = [
  "bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300",
  "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300",
  "bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300",
  "bg-purple-100 text-purple-700 dark:bg-purple-500/20 dark:text-purple-300",
  "bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300",
];

function hashName(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return h;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function Avatar({
  name,
  picture,
  size = 26,
  online,
  className,
}: {
  name: string;
  picture?: string;
  size?: number;
  online?: boolean;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const color = AVATAR_COLORS[hashName(name || "?") % AVATAR_COLORS.length];

  return (
    <span
      className={cn("relative inline-flex shrink-0 select-none", className)}
      style={{ width: size, height: size }}
    >
      {picture && !failed ? (
        <img
          src={picture}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="h-full w-full rounded-full object-cover border border-border bg-muted"
          style={{ width: size, height: size }}
        />
      ) : (
        <span
          className={cn("flex h-full w-full items-center justify-center rounded-full font-semibold", color)}
          style={{ fontSize: Math.max(9, Math.round(size * 0.4)), width: size, height: size }}
        >
          {initials(name)}
        </span>
      )}
      {online !== undefined && (
        <span
          className={cn(
            "absolute -right-0.5 -bottom-0.5 rounded-full ring-2 ring-background",
            online ? "bg-emerald-500" : "bg-zinc-400",
          )}
          style={{ width: Math.max(7, Math.round(size * 0.32)), height: Math.max(7, Math.round(size * 0.32)) }}
          title={online ? "Online" : "Offline"}
        />
      )}
    </span>
  );
}
