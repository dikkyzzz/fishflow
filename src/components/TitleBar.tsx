import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  CircleHelp,
  Copy,
  LogIn,
  MessageSquare,
  Minus,
  Moon,
  Pin,
  Plus,
  Settings2,
  Square,
  Sun,
  Users,
  X,
} from "lucide-react";
import { PERSONAL_GROUP_ID } from "@/types";
import { isTauriRuntime, isWebRuntime } from "@/db/client";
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
  const { t, lang } = useI18n();
  const isDarkEffective = useIsDarkEffective();
  const theme = useSettingsStore((s) => s.settings.theme);
  const alwaysOnTop = useSettingsStore((s) => s.settings.alwaysOnTop);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const toggleAlwaysOnTop = useSettingsStore((s) => s.toggleAlwaysOnTop);
  const openNewTask = useSettingsStore((s) => s.openNewTask);
  const openSettings = useSettingsStore((s) => s.openSettings);

  const user = useGroupStore((s) => s.user);
  const webGroupHydrated = useGroupStore((s) => s.hydrated);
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
  const webRuntime = isWebRuntime();
  const isWebLoggedOut = webRuntime && webGroupHydrated && !user;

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
      <div data-tauri-drag-region="deep" className="brand-bar">
        {/* Left: brand + group switcher */}
        <div data-tauri-drag-region="deep" className="flex items-center gap-2 min-w-0 flex-1 mr-1">
          {webRuntime ? (
            <a
              href="/"
              className="flex items-center gap-2 shrink-0 rounded-md focus-visible:outline-2"
              title={lang === "en" ? "FishFlow Home" : "Beranda FishFlow"}
            >
              <FishFlowLogo size={ultraCompact ? 24 : 26} className="rounded-md shrink-0" />
              {(!veryNarrow || isWebLoggedOut) && (
                <span className="text-sm font-bold tracking-tight text-foreground">FishFlow</span>
              )}
            </a>
          ) : (
            <div className="flex items-center gap-2 shrink-0" data-tauri-drag-region="false">
              <FishFlowLogo size={ultraCompact ? 24 : 26} className="rounded-md shrink-0" />
              {!veryNarrow && (
                <h1 className="text-sm font-bold tracking-tight text-foreground">FishFlow</h1>
              )}
            </div>
          )}

          {!isWebLoggedOut && (
            <>
              <GroupSwitcher compact={veryNarrow} tiny={ultraCompact} />

              {activeCloudGroup && activeCloudGroup.kind !== "personal" && !veryNarrow && (
                <button
                  type="button"
                  data-tauri-drag-region="false"
                  data-tour="group-members"
                  onClick={() => setGroupManageOpen(true)}
                  title={t("group.openMembers")}
                  aria-label={t("group.openMembers")}
                  className="brand-chip hidden sm:inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
                >
                  <Users className="h-3 w-3" />
                  <span className="tabular-nums">{activeCloudGroup.memberCount}</span>
                </button>
              )}
            </>
          )}
        </div>

        {/* Right controls */}
        <div className="flex h-full items-center shrink-0" data-tauri-drag-region="false">
          <div className={cn("flex items-center gap-1", veryNarrow && "gap-0.5")}>
            {isWebLoggedOut && !ultraCompact && (
              <a
                href="/"
                className="brand-chip inline-flex h-8 items-center rounded-lg px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                {lang === "en" ? "Home" : "Beranda"}
              </a>
            )}

            {!isWebLoggedOut && (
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
                      "rounded-lg shadow-xs",
                      veryNarrow ? "h-8 w-8 p-0" : "h-8 gap-1.5 px-3 text-xs font-semibold",
                    )}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {!veryNarrow && <span>{t("titleBar.newTask")}</span>}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">{t("titleBar.newTaskTooltip")}</TooltipContent>
              </Tooltip>
            )}

            {/* Account / Google sign-in */}
            <Tooltip>
              <TooltipTrigger asChild>
                {user ? (
                  <button
                    type="button"
                    onClick={() => setAuthDialogOpen(true)}
                    aria-label={user.name}
                    data-testid="account-avatar-button"
                    className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-muted transition-colors cursor-pointer"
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
                    className={cn("brand-chip rounded-lg", veryNarrow ? "h-8 w-8 p-0" : "h-8 gap-1.5 px-2.5 text-xs")}
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    {!veryNarrow && <span className="hidden lg:inline">{lang === "en" ? "Sign in" : "Masuk"}</span>}
                  </Button>
                )}
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {user ? `${t("auth.signedInAs")} ${user.name}` : t("auth.signInGoogle")}
              </TooltipContent>
            </Tooltip>

            {/* Group Chat & Activity Log toggle */}
            {!isWebLoggedOut && (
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
                      "brand-chip relative rounded-lg h-8 w-8",
                      rightPanelOpen && "bg-secondary text-secondary-foreground",
                    )}
                  >
                    <MessageSquare className="h-3.5 w-3.5" />
                    {unreadChatCount > 0 && (
                      <span
                        data-testid="unread-chat-badge"
                        aria-hidden="true"
                        className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-bold text-primary-foreground shadow-xs"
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
            )}

            <div className="h-4 w-px bg-border mx-0.5" />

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
                      "brand-chip rounded-lg h-8 w-8",
                      alwaysOnTop && "bg-secondary text-secondary-foreground",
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
                  className="brand-chip flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  {isDarkEffective ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {theme === "system" ? t("titleBar.themeSystem") : isDarkEffective ? t("titleBar.switchToLight") : t("titleBar.switchToDark")}
              </TooltipContent>
            </Tooltip>

            {!isWebLoggedOut && !ultraCompact && (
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
                    className="brand-chip rounded-lg h-8 w-8 text-muted-foreground hover:text-foreground"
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
                  className="brand-chip rounded-lg h-8 w-8 text-muted-foreground hover:text-foreground"
                >
                  <Settings2 className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t("titleBar.settings")}</TooltipContent>
            </Tooltip>
          </div>

          {/* Native-style window controls (desktop only) */}
          {tauri && (
            <div className="flex h-full items-center ml-1">
              <button
                type="button"
                onClick={() => void minimizeWindow()}
                aria-label="Minimize window"
                className="brand-chip flex h-7 w-8 items-center justify-center rounded-md text-muted-foreground hover:text-foreground cursor-default"
              >
                <Minus className="h-4 w-4 stroke-[1.5]" />
              </button>
              <button
                type="button"
                onClick={() => void toggleMaximizeWindow()}
                aria-label={isMaximized ? "Restore window" : "Maximize window"}
                className="brand-chip flex h-7 w-8 items-center justify-center rounded-md text-muted-foreground hover:text-foreground cursor-default"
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
                className="flex h-7 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-red-600 hover:text-white cursor-default"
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
