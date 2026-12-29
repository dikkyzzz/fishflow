import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

interface SpecularPillProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** When true the light overlay is disabled (e.g. disabled state). */
  disabled?: boolean;
}

/**
 * Pill-shaped CTA with a moving specular highlight on top (the antislop-style
 * "light sweep"). Falls back to a plain hover brightness when the user
 * prefers reduced motion or when the canvas context is unavailable.
 */
export function SpecularPill({
  className,
  children,
  disabled,
  ...rest
}: SpecularPillProps) {
  const hostRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

    let raf = 0;
    let targetX = 0.3;
    let curX = 0.3;
    let visible = true;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      const rect = host.getBoundingClientRect();
      const w = Math.max(1, rect.width);
      const h = Math.max(1, rect.height);
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = () => {
      const rect = host.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      if (w < 2 || h < 2) return;
      ctx.clearRect(0, 0, w, h);
      curX += (targetX - curX) * 0.12;

      // Soft whitish sweep band
      const cx = curX * w;
      const g = ctx.createLinearGradient(cx - w * 0.35, 0, cx + w * 0.35, h);
      g.addColorStop(0, "rgba(255,255,255,0)");
      g.addColorStop(0.5, "rgba(255,255,255,0.16)");
      g.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);

      // Rim highlight along the top edge at the current position
      const rim = ctx.createLinearGradient(0, 0, w, 0);
      rim.addColorStop(0, "rgba(255,255,255,0)");
      rim.addColorStop(Math.min(1, Math.max(0, curX)), "rgba(255,255,255,0.75)");
      rim.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = rim;
      ctx.fillRect(0, 0, w, 1.5);

      if (!reduce && visible && !disabled) raf = requestAnimationFrame(draw);
    };

    // Slow ambient drift so the highlight is never dead
    let env = 0;
    const envLoop = (t: number) => {
      if (!reduce && visible && !disabled) {
        env = 0.5 + 0.42 * Math.sin(t / 3400);
        if (!hovering) targetX = env * 0.6 + 0.2;
        envRaf = requestAnimationFrame(envLoop);
      }
    };
    let envRaf = 0;
    let hovering = false;

    const onMove = (e: PointerEvent) => {
      hovering = true;
      const rect = host.getBoundingClientRect();
      targetX = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    };
    const onLeave = () => {
      hovering = false;
    };

    const io = new IntersectionObserver((entries) => {
      visible = entries.some((e) => e.isIntersecting);
      if (visible) {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(draw);
      }
    });
    io.observe(host);

    resize();
    raf = requestAnimationFrame(draw);
    if (!reduce) envRaf = requestAnimationFrame(envLoop);
    host.addEventListener("pointermove", onMove);
    host.addEventListener("pointerleave", onLeave);
    window.addEventListener("resize", resize);

    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(envRaf);
      io.disconnect();
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("resize", resize);
    };
  }, [disabled]);

  return (
    <button
      ref={hostRef}
      type="button"
      disabled={disabled}
      className={cn(
        "specular-pill-host inline-flex items-center justify-center gap-2",
        "rounded-full bg-[#3b5bf5] px-6 font-semibold text-white",
        "shadow-[0_14px_34px_-8px_rgba(59,91,245,0.65)] transition-[transform,filter,box-shadow] duration-200",
        "hover:brightness-110 active:scale-[0.98]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-2 focus-visible:ring-offset-[#07060c]",
        "disabled:pointer-events-none disabled:opacity-60",
        className,
      )}
      {...rest}
    >
      <canvas ref={canvasRef} className="specular-button__light" aria-hidden="true" />
      {children}
    </button>
  );
}
