import { useEffect, useState } from "react";
import { Fish, LogIn, Radio, ShieldCheck, UserPlus } from "lucide-react";
import { FishFlowLogo } from "@/components/FishFlowLogo";
import { HeroBeams } from "@/components/HeroBeams";
import { SpecularPill } from "@/components/SpecularPill";
import { useI18n } from "@/i18n";
import { useGroupStore } from "@/stores/groupStore";
import { isWebRuntime } from "@/db/client";

/** A tiny static kanban preview inside the hero showcase frame. */
function HeroBoardPreview() {
  const { t } = useI18n();
  const columns = [
    {
      key: "todo",
      dot: "bg-zinc-400",
      title: t("web.showcaseTodo"),
      cards: [
        { text: t("web.showcaseCard1"), pill: null, meta: "3" },
        { text: t("web.showcaseCard2"), pill: null, meta: "1" },
      ],
    },
    {
      key: "progress",
      dot: "bg-amber-500",
      title: t("web.showcaseProgress"),
      cards: [
        { text: t("web.showcaseCard3"), pill: t("web.showcaseMetaLive"), meta: t("web.showcaseMetaCard") },
      ],
    },
    {
      key: "done",
      dot: "bg-emerald-500",
      title: t("web.showcaseDone"),
      cards: [
        { text: t("web.showcaseCard4"), pill: t("web.showcaseMetaProof"), meta: "OK" },
      ],
    },
  ];

  return (
    <div className="welcome-showcase" aria-hidden="true">
      <div className="welcome-frame">
        <div className="welcome-frame__bar">
          <span className="welcome-frame__dot" />
          <span className="welcome-frame__dot" />
          <span className="welcome-frame__dot" />
          <span className="welcome-frame__title">{t("web.showcaseLabel")}</span>
        </div>
        <div className="welcome-frame__grid">
          {columns.map((col) => (
            <div key={col.key} className="welcome-frame__col">
              <div className="welcome-frame__col-title">
                <span className={"welcome-frame__col-dot " + col.dot} />
                {col.title}
              </div>
              {col.cards.map((card) => (
                <div key={card.text} className="welcome-frame__card">
                  {card.text}
                  <div className="welcome-frame__meta">
                    {card.pill && <span className="welcome-frame__pill">{card.pill}</span>}
                    <span>{card.meta}</span>
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Web-only login gate shown instead of the personal (offline SQLite) board:
 * the browser build is a cloud-collaboration client, so sign-in comes first.
 *
 * v1.9.0: dark hero treatment (animated beams, headline reveal, specular CTA,
 * glass secondary pill) inspired by antislop.ai.id while keeping FishFlow's
 * ocean-blue brand.
 */
export function WebWelcome({
  onDarkActive,
}: {
  /** Notifies the app shell to apply its dark palette while this hero shows. */
  onDarkActive?: (active: boolean) => void;
}) {
  const { t } = useI18n();
  const signInWithGoogle = useGroupStore((s) => s.signInWithGoogle);
  const signingIn = useGroupStore((s) => s.signingIn);
  const setJoinGroupOpen = useGroupStore((s) => s.setJoinGroupOpen);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    // Two frames so the reveal transition actually runs after first paint.
    let outer = 0;
    let inner = 0;
    outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setShown(true));
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, []);

  useEffect(() => {
    if (!isWebRuntime()) return;
    onDarkActive?.(true);
    return () => onDarkActive?.(false);
  }, [onDarkActive]);

  if (!isWebRuntime()) return null;

  const reveal = (delay: number) => ({
    className: `reveal-up ${shown ? "is-shown" : ""}`,
    style: { transitionDelay: `${delay}ms` },
  });

  return (
    <div className="welcome-hero" data-testid="web-welcome">
      <HeroBeams className="welcome-beams" />
      <div className="welcome-glow" aria-hidden="true" />

      <div className="relative flex w-full max-w-2xl flex-col items-center gap-5">
        <span className={`section-pill ${reveal(0).className}`} style={reveal(0).style}>
          <FishFlowLogo size={14} className="rounded-[4px]" />
          FishFlow Web
        </span>

        <h1 className={`welcome-title ${reveal(60).className}`} style={reveal(60).style}>
          {t("web.welcomeTitle")}
        </h1>

        <p className={`welcome-sub ${reveal(140).className}`} style={reveal(140).style}>
          {t("web.welcomeSubtitle")}
        </p>

        <div
          className={`flex w-full flex-col items-center gap-3 pt-2 ${reveal(220).className}`}
          style={reveal(220).style}
        >
          <SpecularPill
            type="button"
            onClick={() => void signInWithGoogle()}
            disabled={signingIn}
            data-testid="web-sign-in-google"
            className="h-12 w-full max-w-[300px] text-sm"
          >
            <LogIn className="h-4 w-4" />
            {signingIn ? t("auth.signingIn") : t("auth.signInGoogle")}
          </SpecularPill>

          <button
            type="button"
            onClick={() => setJoinGroupOpen(true)}
            data-testid="web-open-join"
            className="inline-flex h-10 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-5 text-sm text-white/80 backdrop-blur-md transition-colors hover:border-white/25 hover:bg-white/[0.12] hover:text-white cursor-pointer"
          >
            <UserPlus className="h-4 w-4" />
            {t("web.joinWithCode")}
          </button>
        </div>

        <ul
          className={`mt-2 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-[12px] text-white/55 ${reveal(300).className}`}
          style={reveal(300).style}
        >
          <li className="flex items-center gap-1.5">
            <Radio className="h-3.5 w-3.5 text-[#7dd3fc]" />
            {t("web.heroPointRealtime")}
          </li>
          <li className="flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-[#7dd3fc]" />
            {t("web.heroPointProof")}
          </li>
          <li className="flex items-center gap-1.5">
            <Fish className="h-3.5 w-3.5 text-[#7dd3fc]" />
            {t("web.heroPointCloud")}
          </li>
        </ul>

        <p
          className={`mt-2 flex max-w-md items-start justify-center gap-1.5 text-center text-[11px] leading-relaxed text-white/55 ${reveal(360).className}`}
          style={reveal(360).style}
        >
          <Fish className="mt-0.5 h-3 w-3 shrink-0" />
          <span>{t("web.welcomeHint")}</span>
        </p>
      </div>

      <div className={`mt-8 w-full ${reveal(420).className}`} style={reveal(420).style}>
        <HeroBoardPreview />
      </div>
    </div>
  );
}
