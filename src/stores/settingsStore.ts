import { create } from "zustand";
import type {
  AppSettings,
  ColumnId,
  FilterState,
  Language,
  ShortcutPreset,
  ThemeMode,
} from "@/types";
import { DEFAULT_FILTER_STATE } from "@/types";
import { loadSettings, readCachedSettings, saveSettings } from "@/db/settings";
import { setRuntimeLanguage } from "@/i18n/runtimeLang";
import { applyTheme, subscribeToSystemTheme } from "@/desktop/theme";
import { setAlwaysOnTopDesktop, setCloseToTrayDesktop } from "@/desktop/window";
import { getAutostartEnabled, setAutostartEnabled } from "@/desktop/autostart";
import { ensureNotificationPermission } from "@/desktop/notifications";
import { applyGlobalShortcut } from "@/desktop/shortcuts";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/db/client";

function syncTrayLanguage(language: Language) {
  if (isTauriRuntime()) {
    void invoke("set_tray_language", { language }).catch(() => {});
  }
}

interface UiModalState {
  settingsOpen: boolean;
  newTaskOpen: boolean;
  newTaskColumn: ColumnId | null;
  editingTaskId: string | null;
  deletingTaskId: string | null;
  completingTaskId: string | null;
  /** v1.4.2: done-task reports & archive dialog */
  doneReportsOpen: boolean;
  /** Optional drop position index among siblings excluding active task when completing via drag-drop */
  completingDropIndex: number | null;
}

interface SettingsStoreState {
  settings: AppSettings;
  filter: FilterState;
  ui: UiModalState;
  hydrated: boolean;
  startupError: string | null;

  hydrateSettings: () => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  setTheme: (theme: ThemeMode) => Promise<void>;
  setLanguage: (language: Language) => Promise<void>;
  toggleAlwaysOnTop: () => Promise<void>;
  setLaunchOnStartup: (enabled: boolean) => Promise<void>;
  setDeadlineNotifications: (enabled: boolean) => Promise<boolean>;
  setGlobalShortcutEnabled: (enabled: boolean) => Promise<boolean>;
  setGlobalShortcutPreset: (preset: ShortcutPreset) => Promise<boolean>;

  setFilter: (patch: Partial<FilterState>) => void;
  togglePriorityFilter: (priority: FilterState["priorities"][number]) => void;
  resetFilter: () => void;

  toggleColumnCollapsed: (id: ColumnId) => Promise<void>;

  openSettings: () => void;
  closeSettings: () => void;
  openNewTask: (column?: ColumnId | null) => void;
  closeNewTask: () => void;
  openEditTask: (taskId: string) => void;
  closeEditTask: () => void;
  openDeleteTask: (taskId: string) => void;
  closeDeleteTask: () => void;
  openCompleteTask: (taskId: string, dropIndexInOthers?: number | null) => void;
  closeCompleteTask: () => void;
  openDoneReports: () => void;
  closeDoneReports: () => void;
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPersistSettings: AppSettings | null = null;

function scheduleSettingsPersist(settings: AppSettings) {
  pendingPersistSettings = settings;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    if (pendingPersistSettings) {
      saveSettings(pendingPersistSettings).catch((err) => {
        console.error("Failed to persist settings:", err);
      });
      pendingPersistSettings = null;
    }
  }, 120);
}

export const useSettingsStore = create<SettingsStoreState>((set, get) => ({
  settings: (() => {
    const cached = readCachedSettings();
    setRuntimeLanguage(cached.language);
    return cached;
  })(),
  filter: DEFAULT_FILTER_STATE,
  ui: {
    settingsOpen: false,
    newTaskOpen: false,
    newTaskColumn: null,
    editingTaskId: null,
    deletingTaskId: null,
    completingTaskId: null,
    doneReportsOpen: false,
    completingDropIndex: null,
  },
  hydrated: false,
  startupError: null,

  hydrateSettings: async () => {
    const stored = await loadSettings();
    // Synchronize OS-level settings with actual OS state
    let launchOnStartup = stored.launchOnStartup;
    try {
      const osAutostart = await getAutostartEnabled();
      if (osAutostart !== stored.launchOnStartup) {
        launchOnStartup = osAutostart;
      }
    } catch {
      // keep stored value
    }

    const merged: AppSettings = {
      ...stored,
      launchOnStartup,
      theme: stored.theme ?? "light",
      language: stored.language === "en" ? "en" : "id",
    };

    setRuntimeLanguage(merged.language);
    syncTrayLanguage(merged.language);
    applyTheme(merged.theme);
    subscribeToSystemTheme(() => {
      if (get().settings.theme === "system") applyTheme("system");
    });

    // Apply native window flags (non-blocking best effort)
    Promise.all([
      setAlwaysOnTopDesktop(merged.alwaysOnTop).catch(() => {}),
      setCloseToTrayDesktop(merged.closeToTray).catch(() => {}),
    ]);

    if (merged.globalShortcutEnabled) {
      const res = await applyGlobalShortcut(true, merged.globalShortcut);
      if (!res.ok) {
        merged.globalShortcutEnabled = false;
      }
    }

    set({ settings: merged, hydrated: true });
    await saveSettings(merged).catch(() => {});
  },

  updateSettings: async (patch) => {
    const next = { ...get().settings, ...patch };
    set({ settings: next });
    if ("theme" in patch && patch.theme) {
      applyTheme(patch.theme);
    }
    if ("language" in patch && patch.language) {
      setRuntimeLanguage(patch.language);
      syncTrayLanguage(patch.language);
    }
    if ("alwaysOnTop" in patch) {
      await setAlwaysOnTopDesktop(next.alwaysOnTop).catch(() => {});
    }
    if ("closeToTray" in patch) {
      await setCloseToTrayDesktop(next.closeToTray).catch(() => {});
    }
    if ("launchOnStartup" in patch) {
      await setAutostartEnabled(next.launchOnStartup).catch(() => {});
    }
    scheduleSettingsPersist(next);
  },

  setTheme: async (theme) => {
    await get().updateSettings({ theme });
  },

  setLanguage: async (language) => {
    await get().updateSettings({ language });
  },

  toggleAlwaysOnTop: async () => {
    await get().updateSettings({ alwaysOnTop: !get().settings.alwaysOnTop });
  },

  setLaunchOnStartup: async (enabled) => {
    const actual = await setAutostartEnabled(enabled).catch(() => enabled);
    const next = { ...get().settings, launchOnStartup: actual };
    set({ settings: next });
    scheduleSettingsPersist(next);
  },

  setDeadlineNotifications: async (enabled) => {
    if (!enabled) {
      await get().updateSettings({ deadlineNotifications: false });
      return true;
    }
    const granted = await ensureNotificationPermission();
    const next = { ...get().settings, deadlineNotifications: granted };
    set({ settings: next });
    scheduleSettingsPersist(next);
    return granted;
  },

  setGlobalShortcutEnabled: async (enabled) => {
    const res = await applyGlobalShortcut(enabled, get().settings.globalShortcut);
    const next = { ...get().settings, globalShortcutEnabled: res.ok ? enabled : false };
    set({ settings: next, startupError: res.error ?? null });
    scheduleSettingsPersist(next);
    return res.ok;
  },

  setGlobalShortcutPreset: async (preset) => {
    const enabled = get().settings.globalShortcutEnabled;
    const res = await applyGlobalShortcut(enabled, preset);
    const next: AppSettings = {
      ...get().settings,
      globalShortcut: preset,
      globalShortcutEnabled: res.ok ? enabled : false,
    };
    set({ settings: next, startupError: res.error ?? null });
    scheduleSettingsPersist(next);
    return res.ok;
  },

  setFilter: (patch) => set((s) => ({ filter: { ...s.filter, ...patch } })),

  togglePriorityFilter: (priority) => {
    const current = get().filter.priorities;
    const next = current.includes(priority)
      ? current.filter((p) => p !== priority)
      : [...current, priority];
    set((s) => ({ filter: { ...s.filter, priorities: next } }));
  },

  resetFilter: () => set({ filter: DEFAULT_FILTER_STATE }),

  toggleColumnCollapsed: async (id) => {
    const settings = get().settings;
    const nextCollapsed = { ...settings.collapsedColumns, [id]: !settings.collapsedColumns[id] };
    await get().updateSettings({ collapsedColumns: nextCollapsed });
  },

  openSettings: () => set((s) => ({ ui: { ...s.ui, settingsOpen: true } })),
  closeSettings: () => set((s) => ({ ui: { ...s.ui, settingsOpen: false } })),

  openNewTask: (column = null) =>
    set((s) => ({
      ui: {
        ...s.ui,
        newTaskOpen: true,
        newTaskColumn: column ?? null,
        editingTaskId: null,
        completingTaskId: null,
        completingDropIndex: null,
      },
    })),
  closeNewTask: () =>
    set((s) => ({ ui: { ...s.ui, newTaskOpen: false, newTaskColumn: null } })),

  openEditTask: (taskId) =>
    set((s) => ({
      ui: {
        ...s.ui,
        editingTaskId: taskId,
        newTaskOpen: false,
        completingTaskId: null,
        completingDropIndex: null,
      },
    })),
  closeEditTask: () => set((s) => ({ ui: { ...s.ui, editingTaskId: null } })),

  openDeleteTask: (taskId) =>
    set((s) => ({ ui: { ...s.ui, deletingTaskId: taskId, completingTaskId: null, completingDropIndex: null } })),
  closeDeleteTask: () => set((s) => ({ ui: { ...s.ui, deletingTaskId: null } })),

  openCompleteTask: (taskId, dropIndexInOthers = null) =>
    set((s) => ({
      ui: {
        ...s.ui,
        completingTaskId: taskId,
        completingDropIndex: dropIndexInOthers,
        editingTaskId: null,
        deletingTaskId: null,
      },
    })),
  closeCompleteTask: () =>
    set((s) => ({
      ui: { ...s.ui, completingTaskId: null, completingDropIndex: null },
    })),

  openDoneReports: () => set((s) => ({ ui: { ...s.ui, doneReportsOpen: true } })),
  closeDoneReports: () => set((s) => ({ ui: { ...s.ui, doneReportsOpen: false } })),
}));

export { onExternalAlwaysOnTopChange } from "@/desktop/window";
