import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  CircleHelp,
  Copy,
  LogIn,
  MessageSquare,
  Minus,
  Pin,
  Plus,
  Settings2,
  Square,
  Users,
  X,
} from "lucide-react";
import { PERSONAL_GROUP_ID } from "@/types";
import { isTauriRuntime } from "@/db/client";
import { useSettingsStore } from "@/stores/settingsStore";
import { useGroupStore } from "@/stores/groupStore";
import { useTourStore } from "@/stores/tourStore";
import { canCreateTask } from "@/lib/permissions";
import { toast } from "sonner";
import { minimizeWindow, requestCloseWindow, toggleMaximizeWindow } from "@/desktop/window";
import { useViewport } from "@/lib/useViewport";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { Avatar } from "@/components/Avatar";
import { GroupSwitcher } from "@/components/GroupSwitcher";
import { FishFlowLogo } from "@/components/FishFlowLogo";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export function TitleBar() {
  const { t } = useI18n();
  const isDarkEffective = useIsDarkEffective();
  const theme = useSettingsStore((s) => s.settings.theme);
  const alwaysOnTop = useSettingsStore((s) => s.settings.alwaysOnTop);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const toggleAlwaysOnTop = useSettingsStore((s) => s.toggleAlwaysOnTop);
  const openNewTask = useSettingsStore((s) => s.openNewTask);
  const openSettings = useSettingsStore((s) => s.openSettings);

  const user = useGroupStore((s) => s.user);
  const unreadChatCount = useGroupStore((s) => s.unreadChatCount);
  const rightPanelOpen = useGroupStore((s) => s.rightPanelOpen);
  const setRightPanelOpen = useGroupStore((s) => s.setRightPanelOpen);
  const setAuthDialogOpen = useGroupStore((s) => s.setAuthDialogOpen);
  const setGroupManageOpen = useGroupStore((s) => s.setGroupManageOpen);
  const activeCloudGroup = useGroupStore((s) =>
    s.activeGroupId === PERSONAL_GROUP_ID ? null : s.groups.find((g) => g.id === s.activeGroupId) ?? null,
  );

  const viewport = useViewport();
  const veryNarrow = viewport.width < 700;
  const ultraCompact = viewport.width < 600;

  const [isMaximized, setIsMaximized] = useState(false);
  const tauri = isTauriRuntime();

  useEffect(() => {
    if (!tauri) return;
    const win = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | null = null;

    win
      .isMaximized()
      .then((m) => !disposed && setIsMaximized(m))
      .catch(() => {});

    win
      .onResized(async () => {
        try {
          const m = await win.isMaximized();
          if (!disposed) setIsMaximized(m);
        } catch {
          // ignore
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [tauri]);

  return (
    <header
      data-tauri-drag-region="deep"
      className="brand-header relative z-30 flex shrink-0 items-center select-none"
    >
      {/* v1.9.0: the whole title bar is one floating glass pill (antislop-style nav) */}
      <div data-tauri-drag-region="deep" className="brand-pill">
        {/* Left: brand + group switcher */}
        <div data-tauri-drag-region="deep" className="flex items-center gap-1.5 min-w-0 flex-1 mr-1">
          <div className="flex items-center gap-1.5 shrink-0" data-tauri-drag-region="false">
            <FishFlowLogo size={ultraCompact ? 22 : 26} className="rounded-md shadow-xs shrink-0" />
            {!veryNarrow && (
              <h1 className="text-sm font-semibold tracking-tight text-foreground">FishFlow</h1>
            )}
          </div>

          <GroupSwitcher compact={veryNarrow} tiny={ultraCompact} />

          {activeCloudGroup && !veryNarrow && (
            <button
              type="button"
              data-tauri-drag-region="false"
              data-tour="group-members"
              onClick={() => setGroupManageOpen(true)}
              title={t("group.openMembers")}
              aria-label={t("group.openMembers")}
              className="brand-chip hidden sm:inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
            >
              <Users className="h-3 w-3" />
              <span className="tabular-nums">{activeCloudGroup.memberCount}</span>
            </button>
          )}
        </div>

        {/* Right controls */}
        <div className="flex h-full items-center shrink-0" data-tauri-drag-region="false">
        <div className={cn("flex items-center gap-0.5", veryNarrow ? "pr-1" : "gap-1 px-1.5")}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="sm"
                data-tour="new-task"
                onClick={() => {
                  if (activeCloudGroup && !canCreateTask(activeCloudGroup.role)) {
                    toast.error(t("perm.noCreate"));
                    return;
                  }
                  openNewTask(null);
                }}
                aria-label={t("titleBar.newTask")}
                className={cn(
                  "rounded-full shadow-[0_8px_20px_-8px_rgba(59,91,245,0.7)] transition-transform active:scale-95",
                  veryNarrow ? "h-7 w-7 p-0" : "h-8 gap-1.5 px-3 text-xs",
                )}
              >
                <Plus className="h-3.5 w-3.5" />
                {!veryNarrow && <span>{t("titleBar.newTask")}</span>}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t("titleBar.newTaskTooltip")}</TooltipContent>
          </Tooltip>

          {/* Account / Google sign-in */}
          <Tooltip>
            <TooltipTrigger asChild>
              {user ? (
                <button
                  type="button"
                  onClick={() => setAuthDialogOpen(true)}
                  aria-label={user.name}
                  data-testid="account-avatar-button"
                  className="flex h-7 w-7 items-center justify-center rounded-full hover:ring-2 hover:ring-ring/40 transition-all cursor-pointer mx-0.5"
                >
                  <Avatar name={user.name} picture={user.picture} size={24} online />
                </button>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setAuthDialogOpen(true)}
                  aria-label="Login Google"
                  data-testid="login-google-button"
                  className={cn("brand-chip rounded-full", veryNarrow ? "h-7 w-7 p-0" : "h-8 gap-1 px-2.5 text-xs")}
                >
                  <LogIn className="h-3.5 w-3.5" />
                  {!veryNarrow && <span className="hidden lg:inline">Login</span>}
                </Button>
              )}
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {user ? `${t("auth.signedInAs")} ${user.name}` : t("auth.signInGoogle")}
            </TooltipContent>
          </Tooltip>

          {/* Group Chat & Activity Log toggle */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={rightPanelOpen ? "secondary" : "ghost"}
                size="icon-sm"
                onClick={() => setRightPanelOpen(!rightPanelOpen)}
                aria-label={unreadChatCount > 0 ? t("chat.unread", { n: unreadChatCount }) : "Chat & Log"}
                aria-live="polite"
                data-testid="toggle-collab-panel"
                data-tour="chat-panel"
                aria-pressed={rightPanelOpen}
                className={cn(
                  "brand-chip relative rounded-full",
                  rightPanelOpen && "bg-accent text-foreground ring-1 ring-border",
                )}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                {unreadChatCount > 0 && (
                  <span
                    data-testid="unread-chat-badge"
                    aria-hidden="true"
                    className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#0284c7] px-1 text-[9px] font-bold text-white shadow-sm"
                  >
                    {unreadChatCount > 99 ? "99+" : unreadChatCount}
                  </span>
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {unreadChatCount > 0 ? t("chat.unread", { n: unreadChatCount }) : t("chat.openPanel")}
            </TooltipContent>
          </Tooltip>

          <div className={cn("h-5 w-px bg-border", veryNarrow ? "mx-0.5" : "mx-1")} />

          {tauri && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant={alwaysOnTop ? "secondary" : "ghost"}
                  size="icon-sm"
                  onClick={() => void toggleAlwaysOnTop()}
                  aria-pressed={alwaysOnTop}
                  aria-label="Always on Top"
                  className={cn(
                    "brand-chip rounded-full",
                    veryNarrow ? "h-7 w-7" : "h-8 w-8",
                    alwaysOnTop && "bg-accent text-foreground ring-1 ring-border",
                  )}
                >
                  <Pin className={cn("h-3.5 w-3.5", alwaysOnTop && "fill-current rotate-45")} />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {alwaysOnTop ? t("titleBar.alwaysOnTopOn") : t("titleBar.alwaysOnTopOff")}
              </TooltipContent>
            </Tooltip>
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                role="switch"
                aria-checked={isDarkEffective}
                aria-label="Toggle theme"
                onClick={() => void setTheme(isDarkEffective ? "light" : "dark")}
                className="brand-chip flex h-8 w-8 items-center justify-center rounded-full cursor-pointer"
              >
                <span className="as-switch" data-on={isDarkEffective ? "true" : "false"} aria-hidden="true">
                  <span className="as-switch__thumb" />
                </span>
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {theme === "system" ? t("titleBar.themeSystem") : isDarkEffective ? t("titleBar.switchToLight") : t("titleBar.switchToDark")}
            </TooltipContent>
          </Tooltip>

          {!ultraCompact && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => {
                    useTourStore.getState().start(user?.id || "local");
                  }}
                  aria-label={t("titleBar.guide")}
                  title={t("titleBar.guideTooltip")}
                  data-testid="replay-tour-button"
                  data-tour="help-button"
                  className={cn("brand-chip rounded-full", veryNarrow ? "h-7 w-7" : "h-8 w-8")}
                >
                  <CircleHelp className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t("titleBar.guideTooltip")}</TooltipContent>
            </Tooltip>
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={openSettings}
                aria-label="Settings"
                data-tour="settings-button"
                data-testid="open-settings-button"
                className={cn("brand-chip rounded-full", veryNarrow ? "h-7 w-7" : "h-8 w-8")}
              >
                <Settings2 className="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t("titleBar.settings")}</TooltipContent>
          </Tooltip>
        </div>

          {/* Native-style window controls (desktop only) */}
          {tauri && (
            <div className="flex h-full items-center ml-0.5">
              <button
                type="button"
                onClick={() => void minimizeWindow()}
                aria-label="Minimize window"
                className={cn(
                  "brand-chip flex h-7 items-center justify-center rounded-full text-muted-foreground hover:text-foreground cursor-default",
                  ultraCompact ? "w-7" : veryNarrow ? "w-7" : "w-8",
                )}
              >
                <Minus className="h-4 w-4 stroke-[1.5]" />
              </button>
              <button
                type="button"
                onClick={() => void toggleMaximizeWindow()}
                aria-label={isMaximized ? "Restore window" : "Maximize window"}
                className={cn(
                  "brand-chip flex h-7 items-center justify-center rounded-full text-muted-foreground hover:text-foreground cursor-default",
                  ultraCompact ? "w-7" : veryNarrow ? "w-7" : "w-8",
                )}
              >
                {isMaximized ? (
                  <Copy className="h-3.5 w-3.5 stroke-[1.5]" />
                ) : (
                  <Square className="h-3.5 w-3.5 stroke-[1.5]" />
                )}
              </button>
              <button
                type="button"
                onClick={() => void requestCloseWindow()}
                aria-label="Close to tray"
                title={t("titleBar.closeTitle")}
                className={cn(
                  "flex h-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-red-600 hover:text-white cursor-default",
                  ultraCompact ? "w-7" : veryNarrow ? "w-7" : "w-8",
                )}
              >
                <X className="h-4 w-4 stroke-[1.5]" />
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

function useIsDarkEffective(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const obs = new MutationObserver(() => {
      setDark(document.documentElement.classList.contains("dark"));
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);
  return dark;
}
