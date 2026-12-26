import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { emit, listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "@/db/client";

export async function minimizeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().minimize();
}

export async function toggleMaximizeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  const win = getCurrentWindow();
  if (await win.isMaximized()) {
    await win.unmaximize();
  } else {
    await win.maximize();
  }
}

/** Close button respects close-to-tray preference (handled in Rust window event too). */
export async function requestCloseWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().close();
}

export async function showWindowDesktop(): Promise<void> {
  if (!isTauriRuntime()) return;
  const win = getCurrentWindow();
  await win.setSkipTaskbar(false);
  await win.show();
  await win.unminimize();
  await win.setFocus();
}

export async function hideWindowToTray(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("hide_to_tray");
}

export async function setAlwaysOnTopDesktop(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("set_always_on_top_command", { enabled });
}

export async function setCloseToTrayDesktop(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("set_close_to_tray", { enabled });
}

export async function quitAppDesktop(): Promise<void> {
  if (!isTauriRuntime()) {
    window.close();
    return;
  }
  await invoke("quit_app");
}

/** Toggle between comfortable floating size and full maximized workspace. */
export async function toggleFloatingCompactSize(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  const win = getCurrentWindow();
  if (await win.isMaximized()) {
    await win.unmaximize();
  }
  if (enabled) {
    await win.setSize(new LogicalSize(1080, 680));
  } else {
    await win.setSize(new LogicalSize(1280, 780));
  }
  await win.center();
}

export async function onExternalAlwaysOnTopChange(
  callback: (enabled: boolean) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const unlistenPromise = listen<boolean>("desktop://always-on-top-changed", (event) => {
    callback(Boolean(event.payload));
  });
  return () => {
    unlistenPromise.then((fn) => fn()).catch(() => {});
  };
}

export async function onTrayNewTask(callback: () => void): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const unlistenPromise = listen("tray://new-task", () => callback());
  return () => {
    unlistenPromise.then((fn) => fn()).catch(() => {});
  };
}

export async function notifyWindowHiddenInTray(): Promise<void> {
  if (!isTauriRuntime()) return;
  await emit("tray://window-hidden");
}
