import { useEffect, useState } from "react";

export interface ViewportInfo {
  width: number;
  height: number;
  isSmall: boolean;
  isVerySmall: boolean;
}

export function useViewport(): ViewportInfo {
  const [size, setSize] = useState(() => ({
    width: typeof window !== "undefined" ? window.innerWidth : 1200,
    height: typeof window !== "undefined" ? window.innerHeight : 780,
  }));

  useEffect(() => {
    const onResize = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  return {
    width: size.width,
    height: size.height,
    isSmall: size.width < 920 || size.height < 620,
    isVerySmall: size.width < 700 || size.height < 500,
  };
}
