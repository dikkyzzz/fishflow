import { useEffect, useState } from "react";
import { CheckCircle2, Cloud, HelpCircle, Loader2, LogIn, LogOut, RefreshCw, XCircle } from "lucide-react";
import { useGroupStore } from "@/stores/groupStore";
import { isWebRuntime } from "@/db/client";
import { useI18n } from "@/i18n";
import { Avatar } from "@/components/Avatar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";

export function GoogleLoginDialog() {
  const { t } = useI18n();
  const webRuntime = isWebRuntime();
  const open = useGroupStore((s) => s.authDialogOpen);
  const setOpen = useGroupStore((s) => s.setAuthDialogOpen);
  const serverUrl = useGroupStore((s) => s.serverUrl);
  const googleClientId = useGroupStore((s) => s.googleClientId);
  const googleWebClientId = useGroupStore((s) => s.googleWebClientId);
  const serverReachable = useGroupStore((s) => s.serverReachable);
  const oauthConfiguredOnServer = useGroupStore((s) => s.oauthConfiguredOnServer);
  const user = useGroupStore((s) => s.user);
  const signingIn = useGroupStore((s) => s.signingIn);

  const setServerUrl = useGroupStore((s) => s.setServerUrl);
  const setGoogleClientId = useGroupStore((s) => s.setGoogleClientId);
  const checkServerConnection = useGroupStore((s) => s.checkServerConnection);
  const signInWithGoogle = useGroupStore((s) => s.signInWithGoogle);
  const cancelSignIn = useGroupStore((s) => s.cancelSignIn);
  const signOut = useGroupStore((s) => s.signOut);

  const [urlDraft, setUrlDraft] = useState(serverUrl);
  const [clientDraft, setClientDraft] = useState(webRuntime ? googleWebClientId : googleClientId);
  const [showGuide, setShowGuide] = useState(false);
  const [savingUrl, setSavingUrl] = useState(false);

  useEffect(() => {
    if (open) {
      setUrlDraft(serverUrl);
      setClientDraft(webRuntime ? googleWebClientId : googleClientId);
      void checkServerConnection();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, serverUrl, googleClientId, googleWebClientId, checkServerConnection]);

  const effectiveClientId = clientDraft.trim() || (webRuntime ? googleWebClientId : googleClientId).trim();

  const handleServerBlur = () => {
    const clean = urlDraft.trim().replace(/\/+$/, "");
    if (clean && clean !== serverUrl) {
      setSavingUrl(true);
      void setServerUrl(clean).finally(() => setSavingUrl(false));
    }
  };

  const handleSignIn = async () => {
    const cleanUrl = urlDraft.trim().replace(/\/+$/, "");
    if (cleanUrl && cleanUrl !== serverUrl) {
      await setServerUrl(cleanUrl);
    }
    const currentClientId = webRuntime ? googleWebClientId : googleClientId;
    if (clientDraft.trim() && clientDraft.trim() !== currentClientId) {
      await setGoogleClientId(clientDraft.trim());
    }
    await signInWithGoogle();
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !signingIn && setOpen(false)}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto kanban-scroll" data-testid="google-login-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-[#0284c7] dark:text-[#38bdf8]" /> {t("auth.title")}
          </DialogTitle>
          <DialogDescription>{t("auth.subtitle")}</DialogDescription>
        </DialogHeader>

        {user ? (
          <div className="rounded-xl border border-border bg-card p-3.5 space-y-3" data-testid="signed-in-card">
            <div className="flex items-center gap-3">
              <Avatar name={user.name} picture={user.picture} size={44} online />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-foreground truncate">{user.name}</p>
                <p className="text-xs text-muted-foreground truncate">{user.email}</p>
                <p className="text-[11px] text-[#0284c7] dark:text-[#38bdf8] mt-0.5">{t("auth.signedInAs")} ✓</p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void signOut()}
                data-testid="sign-out-button"
                className="gap-1.5"
              >
                <LogOut className="h-3.5 w-3.5" /> {t("auth.signOut")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-xl border border-border bg-muted/40 p-4 space-y-3">
              <p className="text-xs text-muted-foreground">
                {webRuntime ? t("web.localModeHint") : t("auth.localModeHint")}
              </p>
              <Button
                type="button"
                onClick={() => void handleSignIn()}
                disabled={signingIn || !effectiveClientId}
                className="w-full h-10 gap-2 text-sm font-semibold"
                data-testid="sign-in-google-submit"
              >
                {signingIn ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" /> {t("auth.signingIn")}
                  </>
                ) : (
                  <>
                    <GoogleIcon /> {t("auth.signInGoogle")}
                  </>
                )}
              </Button>
              {signingIn && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full"
                  onClick={() => void cancelSignIn()}
                >
                  {t("auth.cancelLogin")}
                </Button>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="google-client-id-input">{t("auth.googleClientId")}</Label>
              <Input
                id="google-client-id-input"
                value={clientDraft}
                onChange={(e) => setClientDraft(e.target.value)}
                onBlur={() => {
                  const current = webRuntime
                    ? useGroupStore.getState().googleWebClientId
                    : googleClientId;
                  if (clientDraft.trim() !== current) {
                    void setGoogleClientId(clientDraft);
                  }
                }}
                placeholder={t("auth.googleClientIdPlaceholder")}
                className="font-mono text-xs"
                data-testid="google-client-id-input"
              />
              <div className="flex items-start justify-between gap-2">
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  {oauthConfiguredOnServer && !clientDraft
                    ? t("auth.serverProvidedClientId")
                    : webRuntime
                      ? t("web.clientIdDesc")
                      : t("auth.googleClientIdDesc")}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0284c7] dark:text-[#38bdf8] hover:underline cursor-pointer"
              >
                <HelpCircle className="h-3 w-3" /> {t("auth.showGuide")}
              </button>
              {showGuide && (
                <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-1 text-[11px] text-muted-foreground leading-relaxed">
                  {webRuntime ? (
                    <>
                      <p>{t("web.guideStep1")}</p>
                      <p>{t("web.guideStep2")}</p>
                      <p>{t("web.guideStep3")}</p>
                    </>
                  ) : (
                    <>
                      <p>{t("auth.guideStep1")}</p>
                      <p>{t("auth.guideStep2")}</p>
                      <p>{t("auth.guideStep3")}</p>
                      <p>{t("auth.guideStep4")}</p>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        <Separator />

        {/* Cloud server URL */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="cloud-server-url-input">{t("auth.serverUrl")}</Label>
            <span
              className="inline-flex items-center gap-1 text-[11px]"
              data-testid="server-status-indicator"
              data-reachable={serverReachable ? "true" : serverReachable === false ? "false" : "unknown"}
            >
              {serverReachable === null ? (
                <>
                  <RefreshCw className="h-3 w-3 animate-spin" /> {t("common.loading")}
                </>
              ) : serverReachable ? (
                <>
                  <CheckCircle2 className="h-3 w-3 text-[#0284c7] dark:text-[#38bdf8]" /> <span className="text-[#0284c7] dark:text-[#38bdf8]">{t("auth.connected")}</span>
                </>
              ) : (
                <>
                  <XCircle className="h-3 w-3 text-red-500" /> <span className="text-red-500">{t("common.offline")}</span>
                </>
              )}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Input
              id="cloud-server-url-input"
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
              onBlur={handleServerBlur}
              placeholder={t("auth.serverUrlPlaceholder")}
              className="text-xs font-mono"
              data-testid="cloud-server-url-input"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={savingUrl}
              onClick={() => {
                setSavingUrl(true);
                void setServerUrl(urlDraft).finally(() => setSavingUrl(false));
              }}
            >
              {t("common.save")}
            </Button>
          </div>
          <p className="text-[11px] text-muted-foreground leading-relaxed">{t("auth.serverUrlDesc")}</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M12 10.2v3.9h5.4c-.24 1.4-1.66 4.1-5.4 4.1-3.25 0-5.9-2.7-5.9-6s2.65-6 5.9-6c1.85 0 3.09.8 3.8 1.5l2.6-2.5C16.7 3.6 14.6 2.7 12 2.7 6.95 2.7 2.8 6.85 2.8 12s4.15 9.3 9.2 9.3c5.3 0 8.8-3.7 8.8-9 0-.6-.06-1.05-.15-1.5H12z"
      />
    </svg>
  );
}

export { LogIn };
