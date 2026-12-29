import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { TitleBar } from "@/components/TitleBar";
import { ProgressSummaryBar } from "@/components/ProgressSummaryBar";
import { Toolbar } from "@/components/Toolbar";
import { KanbanBoard } from "@/components/KanbanBoard";
import {
  DeleteTaskDialog,
  NewTaskDialog,
  TaskDetailDialog,
} from "@/components/TaskDialogs";
import { CompleteTaskDialog } from "@/components/CompleteTaskDialog";
import { DoneReportsDialog } from "@/components/DoneReportsDialog";
import { SettingsDialog } from "@/components/SettingsDialog";
import { GoogleLoginDialog } from "@/components/GoogleLoginDialog";
import { CreateGroupDialog, GroupManageDialog, JoinGroupDialog } from "@/components/GroupDialogs";
import { CollaborationPanel } from "@/components/CollaborationPanel";
import { OnboardingTour } from "@/components/OnboardingTour";
import { useTourStore } from "@/stores/tourStore";
import { useTaskStore } from "@/stores/taskStore";
import { useSettingsStore, onExternalAlwaysOnTopChange } from "@/stores/settingsStore";
import { useGroupStore } from "@/stores/groupStore";
import { hasActiveFilters, matchesFilter } from "@/lib/filters";
import { PERSONAL_GROUP_ID } from "@/types";
import { applyTheme } from "@/desktop/theme";
import { onTrayNewTask } from "@/desktop/window";
import { checkDeadlineNotifications } from "@/desktop/notifications";
import { useViewport } from "@/lib/useViewport";
import { toast } from "sonner";
import type { Task } from "@/types";
import { columnLabelById, useI18n } from "@/i18n";
import { initDeepLinkListener } from "@/desktop/deepLink";
import { cn } from "@/lib/utils";
import { WebWelcome } from "@/components/WebWelcome";
import { WebNoGroupNotice } from "@/components/WebNoGroupNotice";
import { isWebRuntime } from "@/db/client";
import { takePendingJoinCode, takeStoredLoginError } from "@/web/bootState";

export function App() {
  const { t: tr } = useI18n();
  const hydratedTasks = useTaskStore((s) => s.hydrated);
  const loading = useTaskStore((s) => s.loading);
  const error = useTaskStore((s) => s.error);
  const tasks = useTaskStore((s) => s.tasks);

  const hydratedSettings = useSettingsStore((s) => s.hydrated);
  const webGroupHydrated = useGroupStore((s) => s.hydrated);
  const filter = useSettingsStore((s) => s.filter);
  const showProgress = useSettingsStore((s) => s.settings.showProgress);
  const deadlineNotifications = useSettingsStore((s) => s.settings.deadlineNotifications);
  const resetFilter = useSettingsStore((s) => s.resetFilter);
  const openNewTask = useSettingsStore((s) => s.openNewTask);
  const openSettings = useSettingsStore((s) => s.openSettings);

  const viewport = useViewport();
  const searchRef = useRef<HTMLInputElement>(null);
  const [liveMessage, setLiveMessage] = useState("");
  const [now, setNow] = useState(() => new Date());

  // Initial hydration
  useEffect(() => {
    void (async () => {
      await useSettingsStore.getState().hydrateSettings();
      await useTaskStore.getState().hydrate();
      await useGroupStore.getState().hydrateCloud();
    })();
  }, []);

  // Web: surface stored OAuth callback errors and resume a pending invite code
  useEffect(() => {
    if (!isWebRuntime()) return;
    if (!useGroupStore.getState().hydrated) return;
    const loginError = takeStoredLoginError();
    if (loginError) {
      toast.error(tr("auth.loginFailed"), { description: loginError });
    }
    const joinCode = takePendingJoinCode();
    if (joinCode) {
      useGroupStore.getState().openJoinWithCode(joinCode, { fromLink: true, autoJoin: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [webGroupHydrated]);

  // Ensure initial theme applied immediately to avoid flash
  useEffect(() => {
    applyTheme(useSettingsStore.getState().settings.theme);
  }, []);

  // Sync Always-on-Top toggled from tray menu back into settings
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    void onExternalAlwaysOnTopChange((enabled) => {
      const store = useSettingsStore.getState();
      if (store.settings.alwaysOnTop !== enabled) {
        void store.updateSettings({ alwaysOnTop: enabled });
      }
    }).then((fn) => {
      cleanup = fn;
    });
    return () => cleanup?.();
  }, []);

  // Tray "New Task" event
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    void onTrayNewTask(() => openNewTask(null)).then((fn) => {
      cleanup = fn;
    });
    return () => cleanup?.();
  }, [openNewTask]);

  // `fishflow://join/<CODE>` deep links from browser or OS shell
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    void initDeepLinkListener().then((fn) => {
      cleanup = fn;
    });
    return () => cleanup?.();
  }, []);

  // Toast feedback on task status movement
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ task: Task; from: string }>).detail;
      if (!detail) return;
      toast.success(columnLabelById(detail.task.status), {
        description: detail.task.title,
        duration: 2200,
      });
    };
    window.addEventListener("taskflow:task-moved", handler);
    return () => window.removeEventListener("taskflow:task-moved", handler);
  }, []);

  // Periodic deadline check & clock refresh
  useEffect(() => {
    const interval = setInterval(() => {
      setNow(new Date());
      if (useSettingsStore.getState().settings.deadlineNotifications) {
        void checkDeadlineNotifications(useTaskStore.getState().tasks);
      }
    }, 60_000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (deadlineNotifications && hydratedTasks) {
      void checkDeadlineNotifications(tasks);
    }
  }, [deadlineNotifications, hydratedTasks]); // eslint-disable-line react-hooks/exhaustive-deps

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (useTourStore.getState().active) return;
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key === ",") {
        e.preventDefault();
        openSettings();
        return;
      }

      if (!isTyping && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const ui = useSettingsStore.getState().ui;
        const g = useGroupStore.getState();
        const anyModalOpen =
          ui.settingsOpen ||
          ui.newTaskOpen ||
          Boolean(ui.editingTaskId) ||
          Boolean(ui.deletingTaskId) ||
          Boolean(ui.completingTaskId) ||
          g.authDialogOpen ||
          g.createGroupOpen ||
          g.joinGroupOpen ||
          g.groupManageOpen;
        if (anyModalOpen) return;

        if (e.key.toLowerCase() === "n") {
          e.preventDefault();
          openNewTask(null);
        } else if (e.key === "/") {
          e.preventDefault();
          searchRef.current?.focus();
        } else if (e.key === "Escape") {
          if (hasActiveFilters(useSettingsStore.getState().filter)) {
            resetFilter();
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openNewTask, openSettings, resetFilter]);

  const currentUserId = useGroupStore((s) => s.user?.id ?? null);
  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const webUser = useGroupStore((s) => s.user);
  const webGroups = useGroupStore((s) => s.groups);
  const webServerReachable = useGroupStore((s) => s.serverReachable);
  const effectiveFilter = useMemo(
    () =>
      activeGroupId === PERSONAL_GROUP_ID && filter.assigneeFilter !== "all"
        ? { ...filter, assigneeFilter: "all" }
        : filter,
    [filter, activeGroupId],
  );
  const filteredTasks = useMemo(() => {
    return tasks.filter((t) => matchesFilter(t, effectiveFilter, now, currentUserId));
  }, [tasks, effectiveFilter, now, currentUserId]);

  const isFilterActive = hasActiveFilters(effectiveFilter);
  const handleAnnounceMove = useCallback((msg: string) => setLiveMessage(msg), []);

  const ready = hydratedTasks && hydratedSettings && !error;
  const dense = viewport.isVerySmall;

  // v1.5.0 web gates: the browser build is a cloud-collaboration client.
  const webRuntime = isWebRuntime();
  const showWebWelcome = webRuntime && webGroupHydrated && !webUser;
  // While the dark web login hero is on screen, the app root adopts the dark
  // palette so the pill header blends with it (the user's theme is untouched).
  const [welcomeGateActive, setWelcomeGateActive] = useState(false);
  // Only paint the shell dark while the hero is actually mounted, so a stale
  // `true` can never flash the board dark after sign-in.
  const shellDark = showWebWelcome && welcomeGateActive;
  const showWebNoGroup =
    webRuntime &&
    webGroupHydrated &&
    Boolean(webUser) &&
    activeGroupId === PERSONAL_GROUP_ID &&
    webGroups.length === 0 &&
    webServerReachable !== false;

  return (
    <TooltipProvider delayDuration={350}>
      <div
        className={cn(
          "flex h-dvh w-full flex-col overflow-hidden bg-background text-foreground",
          shellDark && "dark",
        )}
      >
        <TitleBar />
        {/* Signature FishFlow accent strip: a single line in the logo ocean blue */}
        <div className="brand-stripe h-[4px] w-full shrink-0" aria-hidden="true" />

        {/* Body: board + optional right collaboration panel */}
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {/* Board toolbar & progress (hidden on the web login hero) */}
            <div
              className={
                showWebWelcome
                  ? "hidden"
                  : dense
                    ? "shrink-0 space-y-1 px-2 pt-1.5 pb-1"
                    : viewport.isSmall
                      ? "shrink-0 space-y-1.5 px-2.5 pt-2 pb-2"
                      : "shrink-0 space-y-2 px-3.5 pt-2.5 pb-2.5"
              }
            >
              <Toolbar
                searchInputRef={searchRef}
                filteredCount={filteredTasks.length}
                totalCount={tasks.length}
                compact={viewport.isSmall}
                dense={dense}
                progressSlot={
                  showProgress && dense ? (
                    <ProgressSummaryBar tasks={tasks} now={now} compact inline />
                  ) : undefined
                }
              />
              {showProgress && !dense && (
                <ProgressSummaryBar tasks={tasks} now={now} compact={viewport.isSmall} />
              )}
            </div>

            {/* Board area */}
            <main className={showWebWelcome ? "relative min-h-0 flex-1" : "relative min-h-0 flex-1 fishflow-motif-bg"}>
              {showWebWelcome ? (
                <WebWelcome onDarkActive={setWelcomeGateActive} />
              ) : showWebNoGroup ? (
                <WebNoGroupNotice />
              ) : !ready ? (
                <div className="flex h-full items-center justify-center">
                  <div className="flex flex-col items-center gap-3 text-center px-6">
                    {error ? (
                      <>
                        <p className="text-sm font-semibold text-foreground">{tr("dialogs.dbFailedTitle")}</p>
                        <p className="text-xs text-muted-foreground max-w-md break-words">{error}</p>
                        <button
                          type="button"
                          onClick={() => void useTaskStore.getState().hydrate()}
                          className="mt-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground"
                        >
                          {tr("common.retry")}
                        </button>
                      </>
                    ) : (
                      <>
                        <div className="h-6 w-6 animate-spin rounded-full border-2 border-border border-t-foreground" />
                        <p className="text-xs text-muted-foreground">
                          {loading ? tr("dialogs.loadingSqlite") : tr("dialogs.starting")}
                        </p>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <KanbanBoard
                  filteredTasks={filteredTasks}
                  isFilterActive={isFilterActive}
                  onResetFilters={resetFilter}
                  now={now}
                  onAnnounceMove={handleAnnounceMove}
                />
              )}
            </main>
          </div>

          <CollaborationPanel />
        </div>

        {/* Screen-reader live region for immediate movement feedback */}
        <div className="sr-only" aria-live="polite" aria-atomic="true">
          {liveMessage}
        </div>

        {/* Modals */}
        <NewTaskDialog />
        <TaskDetailDialog />
        <DeleteTaskDialog />
        <CompleteTaskDialog />
        <DoneReportsDialog />
        <SettingsDialog />
        <GoogleLoginDialog />
        <CreateGroupDialog />
        <JoinGroupDialog />
        <GroupManageDialog />
        <OnboardingTour />
        <Toaster />
      </div>
    </TooltipProvider>
  );
}

export default App;
