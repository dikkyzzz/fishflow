import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

/**
 * v1.5.0 web build configuration.
 *
 * Produces `dist-web/` meant to be deployed under the `/app/` path of
 * https://realfish.biz.id (nginx SPA fallback + dedicated CSP). The desktop
 * Tauri build keeps using the default `vite.config.ts` with base "/".
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  base: "/app/",
  build: {
    outDir: "dist-web",
    emptyOutDir: true,
  },
});
