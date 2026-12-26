import { isRegistered, register, unregister } from "@tauri-apps/plugin-global-shortcut";
import { isTauriRuntime } from "@/db/client";
import { showWindowDesktop } from "@/desktop/window";
import { getCurrentWindow } from "@tauri-apps/api/window";

export function shortcutPresetToAccelerator(preset: string): string {
  return preset.replace(/^Ctrl/i, "CommandOrControl");
}

const KNOWN_ACCELERATORS = [
  "CommandOrControl+Shift+Space",
  "CommandOrControl+Alt+T",
  "CommandOrControl+Shift+J",
];

export async function applyGlobalShortcut(
  enabled: boolean,
  preset: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!isTauriRuntime()) {
    return { ok: !enabled, error: enabled ? "Global shortcut is available in the desktop app" : undefined };
  }

  const accelerator = shortcutPresetToAccelerator(preset);
  try {
    for (const acc of [...KNOWN_ACCELERATORS, accelerator]) {
      if (await isRegistered(acc).catch(() => false)) {
        await unregister(acc).catch(() => {});
      }
    }

    if (!enabled) return { ok: true };

    await register(accelerator, async () => {
      const win = getCurrentWindow();
      const visible = await win.isVisible();
      const focused = await win.isFocused();
      if (visible && focused) {
        await win.hide();
      } else {
        await showWindowDesktop();
      }
    });

    return { ok: await isRegistered(accelerator) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
