import { Laptop, Plus, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { useGroupStore } from "@/stores/groupStore";
import { isWebRuntime } from "@/db/client";

/**
 * Web-only empty state: signed in but not a member of any group yet (and the
 * personal offline board does not exist in the browser). Offers create/join.
 */
export function WebNoGroupNotice() {
  const { t } = useI18n();
  const setCreateGroupOpen = useGroupStore((s) => s.setCreateGroupOpen);
  const setJoinGroupOpen = useGroupStore((s) => s.setJoinGroupOpen);

  if (!isWebRuntime()) return null;

  return (
    <div className="flex h-full w-full items-center justify-center overflow-y-auto px-4 py-8">
      <div className="flex w-full max-w-sm flex-col items-center gap-4 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Laptop className="h-6 w-6" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-base font-semibold text-foreground">{t("web.noGroupTitle")}</h2>
          <p className="text-sm text-muted-foreground">{t("web.noGroupDesc")}</p>
        </div>
        <div className="flex w-full flex-col gap-2 sm:flex-row sm:justify-center">
          <Button
            type="button"
            onClick={() => setCreateGroupOpen(true)}
            data-testid="web-no-group-create"
            className="h-10 gap-2 text-sm font-semibold"
          >
            <Plus className="h-4 w-4" />
            {t("web.noGroupCreate")}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => setJoinGroupOpen(true)}
            data-testid="web-no-group-join"
            className="h-10 gap-2 text-sm"
          >
            <UserPlus className="h-4 w-4" />
            {t("web.joinWithCode")}
          </Button>
        </div>
        <p className="text-[11px] text-muted-foreground">{t("web.desktopHint")}</p>
      </div>
    </div>
  );
}
