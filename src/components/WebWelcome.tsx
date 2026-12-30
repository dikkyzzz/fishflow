import { CheckCircle2, Cloud, ShieldCheck, UserPlus } from "lucide-react";
import { FishFlowLogo } from "@/components/FishFlowLogo";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { useGroupStore } from "@/stores/groupStore";
import { isWebRuntime } from "@/db/client";

function GoogleBadgeIcon() {
  return (
    <span
      className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-white shadow-xs shrink-0"
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" className="h-3.5 w-3.5">
        <path
          fill="#4285F4"
          d="M21.8 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.5a4.7 4.7 0 0 1-2 3.1v2.6h3.3c1.9-1.8 3-4.4 3-7.5z"
        />
        <path
          fill="#34A853"
          d="M12 22c2.7 0 5-.9 6.7-2.4l-3.3-2.6c-.9.6-2.1 1-3.4 1-2.6 0-4.8-1.8-5.6-4.1H3v2.6A10 10 0 0 0 12 22z"
        />
        <path
          fill="#FBBC05"
          d="M6.4 13.9a6 6 0 0 1 0-3.8V7.5H3a10 10 0 0 0 0 9l3.4-2.6z"
        />
        <path
          fill="#EA4335"
          d="M12 6c1.5 0 2.8.5 3.8 1.5l2.9-2.9A10 10 0 0 0 3 7.5l3.4 2.6C7.2 7.8 9.4 6 12 6z"
        />
      </svg>
    </span>
  );
}

/** Crisp light Kanban preview showing how tasks flow in FishFlow. */
function HeroBoardPreview() {
  const { t } = useI18n();
  const columns = [
    {
      key: "todo",
      dot: "bg-zinc-400",
      title: t("web.showcaseTodo"),
      count: 2,
      cards: [
        {
          text: t("web.showcaseCard1"),
          badge: "Tinggi",
          badgeCls: "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300",
          meta: "Raka",
        },
        {
          text: t("web.showcaseCard2"),
          badge: "Sedang",
          badgeCls: "bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300",
          meta: "Nadia",
        },
      ],
    },
    {
      key: "progress",
      dot: "bg-amber-500",
      title: t("web.showcaseProgress"),
      count: 1,
      cards: [
        {
          text: t("web.showcaseCard3"),
          badge: t("web.showcaseMetaLive"),
          badgeCls: "bg-sky-100 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300",
          meta: t("web.showcaseMetaCard"),
        },
      ],
    },
    {
      key: "done",
      dot: "bg-emerald-500",
      title: t("web.showcaseDone"),
      count: 1,
      cards: [
        {
          text: t("web.showcaseCard4"),
          badge: `✓ ${t("web.showcaseMetaProof")}`,
          badgeCls: "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300",
          meta: "Selesai",
        },
      ],
    },
  ];

  return (
    <div className="welcome-preview" aria-hidden="true">
      <div className="welcome-preview__bar">
        <div className="flex items-center gap-2">
          <div className="welcome-preview__dots">
            <span className="welcome-preview__dot" />
            <span className="welcome-preview__dot" />
            <span className="welcome-preview__dot" />
          </div>
          <span className="text-xs font-semibold text-foreground">{t("web.showcaseLabel")}</span>
        </div>
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          Tersinkron
        </span>
      </div>

      <div className="welcome-preview__grid">
        {columns.map((col) => (
          <div key={col.key} className="welcome-preview__col">
            <div className="flex items-center justify-between gap-2 pb-0.5">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <span className={`h-2 w-2 rounded-full ${col.dot}`} />
                {col.title}
              </span>
              <span className="rounded-full border border-border bg-card px-1.5 py-px text-[10.5px] font-medium text-muted-foreground tabular-nums">
                {col.count}
              </span>
            </div>
            {col.cards.map((card) => (
              <div key={card.text} className="welcome-preview__card">
                <p className="text-xs font-medium leading-snug text-foreground">{card.text}</p>
                <div className="mt-2 flex items-center justify-between gap-2 text-[10.5px]">
                  <span className={`inline-flex items-center rounded-full px-2 py-0.5 font-semibold ${card.badgeCls}`}>
                    {card.badge}
                  </span>
                  <span className="text-muted-foreground font-medium">{card.meta}</span>
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Web login screen shown when signed out on `/app/`.
 * Bright, clean, straightforward sign-in and workspace overview.
 */
export function WebWelcome() {
  const { t, lang } = useI18n();
  const signInWithGoogle = useGroupStore((s) => s.signInWithGoogle);
  const signingIn = useGroupStore((s) => s.signingIn);
  const setJoinGroupOpen = useGroupStore((s) => s.setJoinGroupOpen);

  if (!isWebRuntime()) return null;

  return (
    <div className="welcome-shell kanban-scroll" data-testid="web-welcome">
      <div className="welcome-container">
        <span className="welcome-badge">
          <FishFlowLogo size={16} className="rounded-[4px]" />
          FishFlow Web
        </span>

        <h1 className="welcome-title">{t("web.welcomeTitle")}</h1>

        <p className="welcome-sub">{t("web.welcomeSubtitle")}</p>

        <div className="mt-6 flex w-full max-w-md flex-col items-center justify-center gap-2.5 sm:flex-row">
          <Button
            type="button"
            onClick={() => void signInWithGoogle()}
            disabled={signingIn}
            data-testid="web-sign-in-google"
            className="h-11 w-full sm:w-auto sm:min-w-[220px] gap-2.5 rounded-lg px-5 text-sm font-semibold shadow-xs"
          >
            <GoogleBadgeIcon />
            {signingIn ? t("auth.signingIn") : t("auth.signInGoogle")}
          </Button>

          <Button
            type="button"
            variant="outline"
            onClick={() => setJoinGroupOpen(true)}
            data-testid="web-open-join"
            className="h-11 w-full sm:w-auto gap-2 rounded-lg bg-card px-4 text-sm font-medium"
          >
            <UserPlus className="h-4 w-4 text-muted-foreground" />
            {t("web.joinWithCode")}
          </Button>
        </div>

        <ul className="mt-5 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-muted-foreground">
          <li className="flex items-center gap-1.5">
            <Cloud className="h-3.5 w-3.5 text-primary" />
            {t("web.heroPointCloud")}
          </li>
          <li className="flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            {t("web.heroPointRealtime")}
          </li>
          <li className="flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-primary" />
            {t("web.heroPointProof")}
          </li>
        </ul>

        <HeroBoardPreview />

        <div className="mt-6 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>{t("web.welcomeHint")}</span>
          <a
            href="/"
            className="font-medium text-primary hover:underline"
          >
            {lang === "en" ? "Learn more & Desktop app →" : "Tentang FishFlow & aplikasi PC →"}
          </a>
        </div>
      </div>
    </div>
  );
}
