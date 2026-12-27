import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauriRuntime } from "@/db/client";
import { extractInviteCode } from "@/lib/inviteLink";
import { useGroupStore } from "@/stores/groupStore";
import { toast } from "sonner";
import { translate } from "@/i18n";
import { showWindowDesktop } from "@/desktop/window";

export const DEEP_LINK_EVENT = "fishflow://deep-link";

function handleIncomingUrls(urls: readonly string[], options: { autoJoin: boolean }) {
  const store = useGroupStore.getState();
  for (const raw of urls) {
    const code = extractInviteCode(raw);
    if (!code) {
      toast.warning(translate("auth.joinFailed"), { description: raw.slice(0, 120) });
      continue;
    }
    store.openJoinWithCode(code, { fromLink: true, autoJoin: options.autoJoin });
  }
}

/**
 * Subscribe to `fishflow://join/<CODE>` deep links delivered by Rust:
 * - cold start (stored in Rust queue, drained once after hydrate)
 * - running instance (emitted by Rust from single-instance callback or event)
 */
export async function initDeepLinkListener(): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};

  let disposed = false;
  let unlisten: UnlistenFn | null = null;
  const seen = new Set<string>();
  const seenOrder: string[] = [];

  const dedupePush = (urls: string[]): string[] => {
    const fresh: string[] = [];
    for (const u of urls) {
      if (seen.has(u)) continue;
      seen.add(u);
      seenOrder.push(u);
      if (seenOrder.length > 50) {
        const oldest = seenOrder.shift();
        if (oldest) seen.delete(oldest);
      }
      fresh.push(u);
    }
    return fresh;
  };

  try {
    unlisten = await listen<string[] | string>(DEEP_LINK_EVENT, (event) => {
      const arr = Array.isArray(event.payload) ? event.payload : [event.payload];
      void showWindowDesktop().catch(() => {});
      handleIncomingUrls(dedupePush(arr), { autoJoin: false });
    });
    if (disposed) {
      unlisten();
      return () => {};
    }

    // Cold-start URLs queued in Rust before frontend ready: 1-click into group directly
    const startupUrls = await invoke<string[]>("get_pending_deep_links");
    if (Array.isArray(startupUrls) && startupUrls.length > 0) {
      // Wait for session hydration so existing login tokens are honored
      const waitForHydration = async () => {
        for (let i = 0; i < 60; i++) {
          if (useGroupStore.getState().hydrated || disposed) break;
          await new Promise((r) => setTimeout(r, 150));
        }
      };
      void waitForHydration().then(() => {
        if (disposed) return;
        handleIncomingUrls(dedupePush(startupUrls), { autoJoin: false });
      });
    }
  } catch {
    // Non-fatal: deep link support is optional in browser preview
  }

  return () => {
    disposed = true;
    unlisten?.();
  };
}
