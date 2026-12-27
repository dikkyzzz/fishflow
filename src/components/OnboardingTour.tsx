import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, Check, X } from "lucide-react";
import { useTourStore } from "@/stores/tourStore";
import { useI18n, type MessageKey } from "@/i18n";
import { Button } from "@/components/ui/button";
import { FishFlowLogo } from "@/components/FishFlowLogo";

interface StepDef {
  anchor: string | null;
  fallbackAnchor?: string | null;
  titleKey: MessageKey;
  bodyKey: MessageKey;
}

const STEPS: StepDef[] = [
  { anchor: null, titleKey: "tour.s0Title", bodyKey: "tour.s0Body" },
  { anchor: "group-switcher", titleKey: "tour.s1Title", bodyKey: "tour.s1Body" },
  { anchor: "new-task", titleKey: "tour.s2Title", bodyKey: "tour.s2Body" },
  { anchor: "toolbar", titleKey: "tour.s3Title", bodyKey: "tour.s3Body" },
  { anchor: "task-card", fallbackAnchor: "board", titleKey: "tour.s4Title", bodyKey: "tour.s4Body" },
  {
    anchor: "group-members",
    fallbackAnchor: "group-switcher",
    titleKey: "tour.s5Title",
    bodyKey: "tour.s5Body",
  },
  { anchor: "chat-panel", titleKey: "tour.s6Title", bodyKey: "tour.s6Body" },
  {
    anchor: "settings-button",
    fallbackAnchor: "help-button",
    titleKey: "tour.s7Title",
    bodyKey: "tour.s7Body",
  },
];

interface RectBox {
  top: number;
  left: number;
  width: number;
  height: number;
  bottom: number;
  right: number;
}

function findAnchorRect(step: StepDef): RectBox | null {
  const selectors = [step.anchor, step.fallbackAnchor].filter(Boolean) as string[];
  for (const sel of selectors) {
    const els = Array.from(document.querySelectorAll<HTMLElement>(`[data-tour="${sel}"]`));
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.width > 2 && r.height > 2) {
        return { top: r.top, left: r.left, width: r.width, height: r.height, bottom: r.bottom, right: r.right };
      }
    }
  }
  return null;
}

export function OnboardingTour() {
  const active = useTourStore((s) => s.active);
  const stepIndex = useTourStore((s) => s.stepIndex);
  const next = useTourStore((s) => s.next);
  const prev = useTourStore((s) => s.prev);
  const stop = useTourStore((s) => s.stop);
  const { t } = useI18n();

  const [rect, setRect] = useState<RectBox | null>(null);
  const [tooltipSize, setTooltipSize] = useState({ w: 340, h: 220 });

  const clampedIndex = Math.min(Math.max(0, stepIndex), STEPS.length - 1);
  const step = STEPS[clampedIndex];
  const isLast = clampedIndex === STEPS.length - 1;

  const measure = useCallback(() => {
    if (!useTourStore.getState().active) return;
    const target = findAnchorRect(step);
    if (target) {
      target.left = Math.max(4, target.left);
      target.top = Math.max(4, target.top);
    }
    setRect((prevRect) => {
      if (
        prevRect &&
        target &&
        Math.abs(prevRect.top - target.top) < 0.5 &&
        Math.abs(prevRect.left - target.left) < 0.5 &&
        Math.abs(prevRect.width - target.width) < 0.5 &&
        Math.abs(prevRect.height - target.height) < 0.5
      ) {
        return prevRect;
      }
      if (!prevRect && !target) return prevRect;
      return target;
    });
  }, [step]);

  useLayoutEffect(() => {
    if (!active) return;
    const el = document.querySelector<HTMLElement>(
      `[data-tour="${step.anchor ?? ""}"]`,
    );
    if (el && step.anchor) {
      try {
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
      } catch {
        // ignore
      }
    }
    measure();
    let raf = 0;
    const loop = () => {
      if (!useTourStore.getState().active) return;
      measure();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [active, step, measure]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        stop();
      } else if (e.key === "ArrowRight" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        if (isLast) stop();
        else next();
      } else if (e.key === "ArrowLeft" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        prev();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, isLast, next, prev, stop]);

  if (!active || typeof document === "undefined") return null;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const tipW = Math.min(350, vw - 16);
  const tipH = Math.min(Math.max(tooltipSize.h, 170), vh - 16);
  const pad = 6;

  let tipLeft = (vw - tipW) / 2;
  let tipTop = (vh - tipH) / 2;
  let hole = null as null | { x: number; y: number; w: number; h: number };

  if (rect) {
    hole = {
      x: Math.max(0, rect.left - pad),
      y: Math.max(0, rect.top - pad),
      w: Math.min(vw, rect.width + pad * 2),
      h: Math.min(vh, rect.height + pad * 2),
    };
    // Prefer below if there is room, otherwise above, otherwise centered overlay
    if (rect.bottom + 14 + tipH <= vh - 8) {
      tipTop = rect.bottom + 14;
    } else if (rect.top - 14 - tipH >= 8) {
      tipTop = rect.top - 14 - tipH;
    } else {
      tipTop = Math.min(Math.max(8, vh - tipH - 8), Math.max(8, (vh - tipH) / 2));
    }
    tipLeft = Math.min(Math.max(8, rect.left + rect.width / 2 - tipW / 2), Math.max(8, vw - tipW - 8));
    if (tipLeft < hole.x + hole.w && tipLeft + tipW > hole.x && tipTop < hole.y + hole.h && tipTop + tipH > hole.y) {
      tipTop = Math.max(8, vh - tipH - 8);
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[100]" role="dialog" aria-modal="false" aria-label={t("tour.dialogAria")} data-testid="onboarding-tour">
      {/* Non-interactive dim backdrop with spotlight cutout — clicks pass through to the app */}
      <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
        <defs>
          <mask id="ff-tour-mask">
            <rect x="0" y="0" width={vw} height={vh} fill="white" />
            {hole && <rect x={hole.x} y={hole.y} width={hole.w} height={hole.h} rx="10" fill="black" />}
          </mask>
        </defs>
        <rect x="0" y="0" width={vw} height={vh} fill="rgba(15,23,42,0.45)" mask="url(#ff-tour-mask)" />
      </svg>

      {hole && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute rounded-[10px] ring-2 ring-[#0284c7] shadow-[0_0_0_4px_rgba(2,132,199,0.2)] dark:ring-[#38bdf8]"
          style={{ left: hole.x, top: hole.y, width: hole.w, height: hole.h }}
        />
      )}

      <div
        ref={(el) => {
          if (el) {
            const h = el.offsetHeight;
            const w = el.offsetWidth;
            if (h > 0 && (Math.abs(h - tooltipSize.h) > 2 || Math.abs(w - tooltipSize.w) > 2)) {
              setTooltipSize({ w, h });
            }
          }
        }}
        className="pointer-events-auto absolute rounded-2xl border border-border bg-card p-4 text-card-foreground shadow-2xl"
        style={{ left: tipLeft, top: tipTop, width: tipW }}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <FishFlowLogo size={22} className="rounded-md shrink-0" />
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#0284c7] dark:text-[#38bdf8]">
              {t("tour.stepCounter", { current: clampedIndex + 1, total: STEPS.length })}
            </span>
          </div>
          <button
            type="button"
            onClick={stop}
            aria-label={t("common.close")}
            title={t("common.close")}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <h3 className="mt-2.5 text-sm font-semibold text-foreground">{t(step.titleKey)}</h3>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{t(step.bodyKey)}</p>

        {/* Progress dots */}
        <div className="mt-3 flex items-center gap-1" aria-hidden="true">
          {STEPS.map((_, i) => (
            <span
              key={i}
              className={`h-1.5 rounded-full transition-all ${
                i === clampedIndex ? "w-5 bg-[#0284c7] dark:bg-[#38bdf8]" : "w-1.5 bg-muted-foreground/30"
              }`}
            />
          ))}
        </div>

        <div className="mt-3.5 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={stop}
            data-testid="tour-skip"
            className="text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer px-1 py-1"
          >
            {t("tour.skip")}
          </button>

          <div className="flex items-center gap-1.5">
            {clampedIndex > 0 && (
              <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={prev} data-testid="tour-prev">
                <ArrowLeft className="h-3 w-3" /> {t("tour.back")}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              className="h-7 text-xs"
              onClick={() => (isLast ? stop() : next())}
              data-testid="tour-next"
            >
              {isLast ? (
                <>
                  <Check className="h-3 w-3" /> {t("tour.finish")}
                </>
              ) : (
                <>
                  {t("tour.next")} <ArrowRight className="h-3 w-3" />
                </>
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
