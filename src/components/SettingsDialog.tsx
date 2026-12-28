import { useState } from "react";
import {
  Cloud,
  Github,
  Keyboard,
  Monitor,
  Moon,
  Palette,
  Pin,
  Power,
  Rows3,
  ShieldCheck,
  Sun,
  Trash2,
} from "lucide-react";
import type { Language, ShortcutPreset, ThemeMode } from "@/types";
import { useSettingsStore } from "@/stores/settingsStore";
import { useTaskStore } from "@/stores/taskStore";
import { useGroupStore } from "@/stores/groupStore";
import { useTourStore } from "@/stores/tourStore";
import { isTauriRuntime, isWebRuntime } from "@/db/client";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { quitAppDesktop } from "@/desktop/window";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { checkDeadlineNotifications } from "@/desktop/notifications";
import { useI18n } from "@/i18n";
import { Avatar } from "@/components/Avatar";

interface SettingRowProps {
  title: string;
  description: string;
  children: React.ReactNode;
}

function SettingRow({ title, description, children }: SettingRowProps) {
  return (
    <div className="flex items-center justify-between gap-6 py-3">
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-foreground">{title}</p>
        <p className="mt-0.5 text-xs text-muted-foreground leading-relaxed">{description}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export function SettingsDialog() {
  const { t } = useI18n();
  const open = useSettingsStore((s) => s.ui.settingsOpen);
  const closeSettings = useSettingsStore((s) => s.closeSettings);
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const setLanguage = useSettingsStore((s) => s.setLanguage);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const setLaunchOnStartup = useSettingsStore((s) => s.setLaunchOnStartup);
  const setDeadlineNotifications = useSettingsStore((s) => s.setDeadlineNotifications);
  const setGlobalShortcutEnabled = useSettingsStore((s) => s.setGlobalShortcutEnabled);
  const setGlobalShortcutPreset = useSettingsStore((s) => s.setGlobalShortcutPreset);

  const tasks = useTaskStore((s) => s.tasks);
  const user = useGroupStore((s) => s.user);
  const setAuthDialogOpen = useGroupStore((s) => s.setAuthDialogOpen);

  const [confirmClearDone, setConfirmClearDone] = useState(false);
  const [confirmQuit, setConfirmQuit] = useState(false);

  const handleClearDone = async () => {
    const doneTasks = tasks.filter((t) => t.status === "done");
    setConfirmClearDone(false);
    if (doneTasks.length === 0) return;
    for (const t of doneTasks) {
      await useTaskStore.getState().deleteTask(t.id);
    }
    toast.success(t("settings.removedDone", { n: doneTasks.length }));
  };

  const isId = settings.language !== "en";
  const webRuntime = isWebRuntime();

  return (
    <>
      <Dialog open={open} onOpenChange={(v) => !v && closeSettings()}>
        <DialogContent className="max-w-xl p-0 gap-0 overflow-hidden">
          <div className="px-6 pt-6 pb-4">
            <DialogHeader>
              <DialogTitle>{t("settings.title")}</DialogTitle>
              <DialogDescription>{t("settings.subtitle")}</DialogDescription>
            </DialogHeader>
          </div>

          <div className="max-h-[72vh] overflow-y-auto px-6 pb-6 kanban-scroll">
            {/* Appearance & Language */}
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              <Palette className="h-3.5 w-3.5" /> {t("settings.appearance")}
            </div>

            <div className="mt-2 space-y-1">
              <div className="flex items-center justify-between gap-4 py-2">
                <div>
                  <p className="text-[13px] font-medium text-foreground">{t("settings.languageLabel")}</p>
                  <p className="text-xs text-muted-foreground">{t("settings.languageDesc")}</p>
                </div>
                <div className="flex items-center rounded-lg border border-border bg-muted/60 p-0.5" data-testid="language-selector">
                  {(
                    [
                      { value: "id", label: "Indonesia", flag: "🇮🇩" },
                      { value: "en", label: "English", flag: "🇬🇧" },
                    ] as const
                  ).map(({ value, label, flag }) => {
                    const active = settings.language === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        onClick={() => void setLanguage(value as Language)}
                        className={cn(
                          "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                          active
                            ? "bg-card text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                        aria-pressed={active}
                        data-lang-option={value}
                      >
                        <span aria-hidden="true">{flag}</span>
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 py-2">
                <div>
                  <p className="text-[13px] font-medium text-foreground">{t("settings.theme")}</p>
                  <p className="text-xs text-muted-foreground">{t("settings.themeDesc")}</p>
                </div>
                <div className="flex items-center rounded-lg border border-border bg-muted/60 p-0.5">
                  {(
                    [
                      { value: "light", label: t("settings.light"), icon: Sun },
                      { value: "dark", label: t("settings.dark"), icon: Moon },
                      { value: "system", label: t("settings.system"), icon: Monitor },
                    ] as const
                  ).map(({ value, label, icon: Icon }) => {
                    const active = settings.theme === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        onClick={() => void setTheme(value as ThemeMode)}
                        className={cn(
                          "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                          active
                            ? "bg-card text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                        aria-pressed={active}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="divide-y divide-border">
                <SettingRow
                  title={t("settings.compactCards")}
                  description={t("settings.compactDesc")}
                >
                  <Switch
                    checked={settings.compactMode}
                    onCheckedChange={(v) => void updateSettings({ compactMode: v })}
                    aria-label="Compact cards"
                  />
                </SettingRow>
                <SettingRow
                  title={t("settings.interactiveGuide")}
                  description={t("settings.interactiveGuideDesc")}
                >
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="settings-start-tour"
                    onClick={() => {
                      closeSettings();
                      useTourStore.getState().start(user?.id || "local");
                    }}
                  >
                    {t("settings.startGuide")}
                  </Button>
                </SettingRow>
              </div>
            </div>

            <Separator className="my-4" />

            {/* Account & Cloud */}
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              <Cloud className="h-3.5 w-3.5" /> {isId ? "Akun & Kolaborasi Cloud" : "Account & Cloud Collaboration"}
            </div>
            <div className="mt-2 rounded-xl border border-border bg-muted/30 p-3 flex items-center justify-between gap-3">
              {user ? (
                <div className="flex items-center gap-2.5 min-w-0">
                  <Avatar name={user.name} picture={user.picture} size={34} online />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-foreground truncate">{user.name}</p>
                    <p className="text-[11px] text-muted-foreground truncate">{user.email}</p>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {webRuntime ? t("web.localModeHint") : t("auth.localModeHint")}
                </p>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  closeSettings();
                  setAuthDialogOpen(true);
                }}
              >
                {user ? (isId ? "Kelola Akun" : "Manage Account") : t("auth.signInGoogle")}
              </Button>
            </div>

            {!webRuntime && (
              <>
                <Separator className="my-4" />

                {/* Window & System (desktop app only) */}
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  <Pin className="h-3.5 w-3.5" /> {t("settings.windowSystem")}
                </div>

                <div className="mt-1 divide-y divide-border">
                  <SettingRow
                    title={t("settings.alwaysOnTop")}
                    description={t("settings.alwaysOnTopDesc")}
                  >
                    <Switch
                      checked={settings.alwaysOnTop}
                      onCheckedChange={(v) => void updateSettings({ alwaysOnTop: v })}
                      aria-label="Always on Top"
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.launchOnStartup")}
                    description={t("settings.launchDesc")}
                  >
                    <Switch
                      checked={settings.launchOnStartup}
                      onCheckedChange={(v) => {
                        void setLaunchOnStartup(v).then(() => {
                          toast.success(v ? t("settings.startupEnabled") : t("settings.startupDisabled"));
                        });
                      }}
                      aria-label="Launch on Startup"
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.closeToTray")}
                    description={t("settings.closeToTrayDesc")}
                  >
                    <Switch
                      checked={settings.closeToTray}
                      onCheckedChange={(v) => void updateSettings({ closeToTray: v })}
                      aria-label="Close to system tray"
                    />
                  </SettingRow>
                </div>
              </>
            )}

            <div className="mt-1 divide-y divide-border">
              <SettingRow
                title={t("settings.showProgress")}
                description={t("settings.showProgressDesc")}
              >
                <Switch
                  checked={settings.showProgress}
                  onCheckedChange={(v) => void updateSettings({ showProgress: v })}
                  aria-label="Show progress summary"
                />
              </SettingRow>
            </div>

            {!webRuntime && (
              <>
                <Separator className="my-4" />

                {/* Notifications & Shortcuts (desktop app only) */}
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  <ShieldCheck className="h-3.5 w-3.5" /> {t("settings.alerts")}
                </div>

                <div className="mt-1 divide-y divide-border">
                  <SettingRow
                    title={t("settings.deadlineNotif")}
                    description={t("settings.deadlineNotifDesc")}
                  >
                    <Switch
                      checked={settings.deadlineNotifications}
                      onCheckedChange={(v) => {
                        void setDeadlineNotifications(v).then((ok) => {
                          if (v && !ok) {
                            toast.error(t("settings.permNotGranted"));
                          } else if (v && ok) {
                            void checkDeadlineNotifications(tasks);
                            toast.success(t("settings.deadlineEnabled"));
                          }
                        });
                      }}
                      aria-label="Deadline notifications"
                    />
                  </SettingRow>

                  <SettingRow
                    title={t("settings.globalShortcut")}
                    description={
                      isTauriRuntime() ? t("settings.globalShortcutDesc") : t("settings.globalShortcutDesktopOnly")
                    }
                  >
                    <div className="flex items-center gap-2">
                      <Select
                        value={settings.globalShortcut}
                        onValueChange={(v) =>
                          void setGlobalShortcutPreset(v as ShortcutPreset).then((ok) => {
                            if (!ok) toast.error(t("settings.shortcutFailed"));
                          })
                        }
                      >
                        <SelectTrigger className="h-8 w-40 text-xs" aria-label="Shortcut preset">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="Ctrl+Shift+Space">Ctrl + Shift + Space</SelectItem>
                          <SelectItem value="Ctrl+Alt+T">Ctrl + Alt + T</SelectItem>
                          <SelectItem value="Ctrl+Shift+J">Ctrl + Shift + J</SelectItem>
                        </SelectContent>
                      </Select>
                      <Switch
                        checked={settings.globalShortcutEnabled}
                        onCheckedChange={(v) => {
                          void setGlobalShortcutEnabled(v).then((ok) => {
                            if (v && ok) toast.success(t("settings.shortcutEnabled"));
                            else if (v && !ok) toast.error(t("settings.shortcutFailed"));
                          });
                        }}
                        aria-label="Enable global shortcut"
                      />
                    </div>
                  </SettingRow>
                </div>
              </>
            )}

            {/* Keyboard reference */}
            <div className="mt-4 rounded-lg border border-border bg-muted/40 p-3.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <Keyboard className="h-3.5 w-3.5" /> {t("settings.keyboardShortcuts")}
              </div>
              <div className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1.5 text-xs text-muted-foreground">
                <div className="flex items-center justify-between">
                  <span>{t("settings.shortcutNewTask")}</span>
                  <kbd className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-medium text-foreground">N</kbd>
                </div>
                <div className="flex items-center justify-between">
                  <span>{t("settings.shortcutSearch")}</span>
                  <kbd className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-medium text-foreground">Ctrl K</kbd>
                </div>
                <div className="flex items-center justify-between">
                  <span>{t("settings.shortcutSettings")}</span>
                  <kbd className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-medium text-foreground">Ctrl ,</kbd>
                </div>
                <div className="flex items-center justify-between">
                  <span>{t("settings.shortcutMove")}</span>
                  <kbd className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-medium text-foreground">Space + Arrows</kbd>
                </div>
              </div>
            </div>

            {!webRuntime && (
              <>
                <Separator className="my-4" />

                {/* Data maintenance & Quit (desktop app only) */}
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  <Rows3 className="h-3.5 w-3.5" /> {t("settings.dataApp")}
                </div>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setConfirmClearDone(true)}
                  >
                    <Trash2 className="h-3.5 w-3.5" /> {t("settings.clearDone")}
                  </Button>

                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-muted-foreground hidden sm:inline">
                      {t("settings.localSqlite")}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setConfirmQuit(true)}
                    >
                      <Power className="h-3.5 w-3.5" /> {t("settings.quit")}
                    </Button>
                  </div>
                </div>
              </>
            )}

            {/* Subtle credit footer */}
            <div
              className="mt-4 flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 border-t border-border/60 pt-3 text-center text-[10.5px] text-muted-foreground"
              data-testid="credit-footer"
            >
              <span>{t("credit.footer")}</span>
              <span aria-hidden="true" className="text-border">•</span>
              <a
                href="https://github.com/dikkyzzz"
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center gap-1 font-medium text-[#0284c7] hover:text-[#0369a1] hover:underline dark:text-[#38bdf8] dark:hover:text-[#7dd3fc]"
              >
                <Github className="h-3 w-3" /> {t("credit.github")}
              </a>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmClearDone} onOpenChange={setConfirmClearDone}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.clearDoneTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.clearDoneDesc", { count: tasks.filter((t) => t.status === "done").length })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void handleClearDone();
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t("settings.clearDoneAction")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmQuit} onOpenChange={setConfirmQuit}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.quitTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("settings.quitDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                closeSettings();
                setConfirmQuit(false);
                void quitAppDesktop();
              }}
            >
              {t("settings.quitAction")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
