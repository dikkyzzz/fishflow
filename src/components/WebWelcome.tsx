import { Fish, LogIn, UserPlus } from "lucide-react";
import { FishFlowLogo } from "@/components/FishFlowLogo";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { useGroupStore } from "@/stores/groupStore";
import { isWebRuntime } from "@/db/client";

/**
 * Web-only login gate shown instead of the personal (offline SQLite) board:
 * the browser build is a cloud-collaboration client, so sign-in comes first.
 */
export function WebWelcome() {
  const { t } = useI18n();
  const signInWithGoogle = useGroupStore((s) => s.signInWithGoogle);
  const signingIn = useGroupStore((s) => s.signingIn);
  const setJoinGroupOpen = useGroupStore((s) => s.setJoinGroupOpen);

  if (!isWebRuntime()) return null;

  return (
    <div className="flex h-full w-full items-center justify-center overflow-y-auto px-4 py-8 fishflow-motif-bg">
      <div className="flex w-full max-w-sm flex-col items-center gap-5 text-center">
        <div className="flex flex-col items-center gap-3">
          <FishFlowLogo size={72} />
          <h1 className="text-xl font-bold tracking-tight text-foreground">
            {t("web.welcomeTitle")}
          </h1>
          <p className="max-w-xs text-sm text-muted-foreground">{t("web.welcomeSubtitle")}</p>
        </div>

        <div className="w-full space-y-2.5">
          <Button
            type="button"
            onClick={() => void signInWithGoogle()}
            disabled={signingIn}
            data-testid="web-sign-in-google"
            className="h-11 w-full gap-2 text-sm font-semibold"
          >
            <LogIn className="h-4 w-4" />
            {signingIn ? t("auth.signingIn") : t("auth.signInGoogle")}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => setJoinGroupOpen(true)}
            data-testid="web-open-join"
            className="h-10 w-full gap-2 text-sm"
          >
            <UserPlus className="h-4 w-4" />
            {t("web.joinWithCode")}
          </Button>
        </div>

        <p className="flex items-start gap-1.5 text-left text-[11px] leading-relaxed text-muted-foreground">
          <Fish className="mt-0.5 h-3 w-3 shrink-0" />
          {t("web.welcomeHint")}
        </p>
      </div>
    </div>
  );
}
