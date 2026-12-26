import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ThemeMode } from "@/types";
import { isTauriRuntime } from "@/db/client";

export function resolveIsDark(mode: ThemeMode): boolean {
  if (mode === "dark") return true;
  if (mode === "light") return false;
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function applyTheme(mode: ThemeMode): void {
  const isDark = resolveIsDark(mode);
  const root = document.documentElement;
  root.classList.toggle("dark", isDark);
  root.style.colorScheme = isDark ? "dark" : "light";

  if (isTauriRuntime()) {
    getCurrentWindow()
      .setTheme(mode === "system" ? null : mode)
      .catch(() => {});
  }
}

export function subscribeToSystemTheme(callback: () => void): () => void {
  const mql = window.matchMedia("(prefers-color-scheme: dark)");
  const handler = () => callback();
  mql.addEventListener("change", handler);
  return () => mql.removeEventListener("change", handler);
}
