import { useEffect, useRef } from "react";

/**
 * Animated light-beam backdrop for the web welcome hero (antislop-inspired).
 *
 * Thin diagonal light shafts drift slowly behind the content; a soft
 * horizontal glow pulse ties them together. Renders on a canvas at device
 * pixel ratio with a cap, pauses when the tab is hidden, and draws a single
 * static frame when the user prefers reduced motion.
 */
export function HeroBeams({ className }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let width = 0;
    let height = 0;
    let raf = 0;
    let paused = document.hidden;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = rect.width;
      height = rect.height;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    /** A slanted light shaft that sweeps slowly across the hero. */
    const drawBeam = (x: number, w: number, alpha: number, hue: string) => {
      const skew = height * 0.45;
      const g = ctx.createLinearGradient(x, 0, x + skew, height);
      g.addColorStop(0, `rgba(${hue}, 0)`);
      g.addColorStop(0.45, `rgba(${hue}, ${alpha})`);
      g.addColorStop(1, `rgba(${hue}, 0)`);
      ctx.save();
      ctx.transform(1, 0, -0.28, 1, skew * 0.28, 0);
      ctx.fillStyle = g;
      ctx.fillRect(x, 0, w, height);
      ctx.restore();
    };

    const frame = (t: number) => {
      const time = t / 1000;
      ctx.clearRect(0, 0, width, height);

      // Sweeping shafts (blue / cyan / violet), staggered phases
      const beams: Array<{ speed: number; phase: number; w: number; alpha: number; hue: string }> = [
        { speed: 0.035, phase: 0.1, w: 110, alpha: 0.16, hue: "99, 132, 255" },
        { speed: 0.022, phase: 0.55, w: 160, alpha: 0.11, hue: "56, 189, 248" },
        { speed: 0.05, phase: 0.8, w: 70, alpha: 0.1, hue: "139, 92, 246" },
        { speed: 0.016, phase: 0.32, w: 220, alpha: 0.08, hue: "59, 91, 245" },
      ];
      for (const b of beams) {
        const p = (time * b.speed + b.phase) % 1;
        const x = -height * 0.5 + p * (width + height);
        drawBeam(x, b.w, b.alpha, b.hue);
      }

      // Horizon glow pulsing gently at the top
      const pulse = 0.5 + 0.5 * Math.sin(time * 0.8);
      const glow = ctx.createRadialGradient(width / 2, 0, 0, width / 2, 0, Math.max(width, height) * 0.55);
      glow.addColorStop(0, `rgba(59, 91, 245, ${0.14 + pulse * 0.1})`);
      glow.addColorStop(1, "rgba(59, 91, 245, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      if (!reduce && !paused) raf = requestAnimationFrame(frame);
    };

    resize();
    if (reduce) {
      frame(0);
    } else {
      raf = requestAnimationFrame(frame);
    }

    const onVisibility = () => {
      paused = document.hidden;
      if (!paused && !reduce) {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(frame);
      }
    };
    const onResize = () => {
      resize();
      if (reduce) frame(0);
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("resize", onResize);

    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}
