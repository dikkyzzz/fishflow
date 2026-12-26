# AGENTS.md

## Project Identity
- **FishFlow** — Kanban desktop Windows dengan logo **ikan + huruf F** (`assets/logo.svg`, komponen React `src/components/FishFlowLogo.tsx`).
- Crate Rust: `fishflow` / `fishflow_lib`; binary release: `src-tauri/target/release/fishflow.exe`; installer NSIS: `FishFlow_1.0.0_x64-setup.exe`.
- **Jangan mengganti** bundle identifier `com.taskflow.app` atau nama file database lokal `taskflow.db`, dan tetap pertahankan awalan env `TASKFLOW_*` — ini disengaja agar data SQLite pengguna lama (dari nama lama TaskFlow) tetap terbaca setelah upgrade.
- Default bahasa UI **Bahasa Indonesia (`"id"`)**; English (`"en"`) bisa dipilih di Pengaturan. Semua label pengguna baru harus ditambahkan ke `src/i18n/locales.ts` (`id` dan `en`) dan memakai `t()` / `useI18n()`.

## Environment & Toolchain Notes (Important on this machine)
- **PowerShell 5.1** is the shell:
  - `&&` is a syntax error — use `;` or separate statements.
  - Native command stderr (`cargo`, `pnpm`) triggers `NativeCommandError` noise — scripts set `$ErrorActionPreference = "Continue"`.
  - `Invoke-WebRequest` fails in non-interactive sessions — use `curl.exe` or Python `urllib` with `ProxyHandler({})` for loopback.
  - `Start-Process` cannot execute shell shims without extensions (like `pnpm` or `pnpm.ps1`). Run Node CLIs via `node.exe path\to\cli.js` or invoke `pnpm.cmd`.
  - Proxy `127.0.0.1:41987` (`HTTP_PROXY`/`HTTPS_PROXY`) is active and required for external downloads (`pnpm`, `cargo`). Python `urllib` honors proxy env unless `urllib.request.build_opener(urllib.request.ProxyHandler({}))` is used — always bypass proxy when simulating the OAuth browser redirect to `127.0.0.1`.
- **Portable Rust + MSVC toolchain** lives inside `.toolchains/`:
  - `scripts/env.ps1` must be dot-sourced (`. .\scripts\env.ps1`) before running `cargo` directly.
  - Prefer wrapper scripts which handle `env.ps1`, `LOCALAPPDATA` isolation, and call `node.exe node_modules/@tauri-apps/cli/tauri.js`:
    - `pnpm dev:desktop` → `scripts/dev.ps1`
    - `pnpm build:desktop` → `scripts/build.ps1` (`tauri build --bundles nsis`)

## Commands
- `pnpm typecheck` — TypeScript check (`tsc -b`, `noUnusedLocals` & `noUnusedParameters` enabled).
- `pnpm test` — Vitest unit tests (`src/lib/__tests__/*`, includes `cloudBoardReducer` and `i18n`).
- `pnpm test:server` — Node built-in test runner tests for the cloud server (`server/test/server.test.mjs`).
- `pnpm server:start` — start cloud server locally (`node server/index.mjs`, default port `8787`).
- `pnpm build` — frontend production build into `dist/`.
- `pnpm build:desktop` — release Windows `fishflow.exe` + NSIS installer (`src-tauri/target/release/`).
- `pnpm icons` — regenerate `src-tauri/icons/*` (PNG + `icon.ico`) from `assets/logo.svg` via `scripts/generate_icons.py`.
- `pnpm test:e2e:local` — `python scripts/e2e_desktop.py` (13 checks, isolated `TASKFLOW_DATA_DIR`, CDP port).
- `pnpm test:e2e:collab` — `python scripts/e2e_collab.py` (14 checks, two concurrent `fishflow.exe` instances, mock RS256 Google OAuth + real cloud server).

## Architecture Rules
- Keep layers separated:
  - `src/types/` — domain types, constants (`PERSONAL_GROUP_ID = "local-personal"`, `DEFAULT_COLUMNS`), defaults
  - `src/i18n/` — `locales.ts` (`id`, `en`), `t()`, `useI18n()`, `getCurrentLanguage()`/`getRuntimeLanguage()`, `displayColumnTitle(col, lang)` (both args required)
  - `src/lib/` — pure functions (ordering, deadlines, filters, progress, `cloudBoardReducer.ts` `applyBoardOpToState`) — unit tested, no DOM/Tauri imports
  - `src/db/` — local SQLite via `@tauri-apps/plugin-sql` (`sqlite:taskflow.db`), migrations in Rust (`src-tauri/migrations/001_init.sql`, `002_activity_logs.sql`); `cloudAuth.ts` persists `cloud_auth_session_v1` and `cloud_server_prefs_v1` in `app_settings`
  - `src/stores/` — Zustand:
    - `taskStore` dual-mode: Personal board → local SQLite + reactive `localLogs` (`loadLocalLogs`, `clearLocalLogs`); Cloud group board → optimistic in-memory update + `sendCloudBoardOp` (never writes cloud tasks to local SQLite).
    - `groupStore` — auth session, groups, invite codes, roles, WS connection (opened only while viewing a cloud group), `originClientId` echo suppression, `board-op` → `applyBoardOpToState`, `activity-added`, `chat-message` + `unreadChatCount`, `presence`, `membership-removed` (auto switch to Personal), `group-updated`/`op-rejected` refresh.
    - `settingsStore` — theme, `language` (`id` default, syncs tray via `set_tray_language`), `alwaysOnTop`, `closeToTray`, `launchOnStartup`, UI dialog state.
  - `src/cloud/` — `http.ts` (REST client `cloudApi`, `toWebSocketUrl`), `googleAuth.ts` (`startGoogleOAuthPkce`, `cancelGoogleOAuthPkce` invoking Rust), `syncBridge.ts` (cloud mode bridge between `groupStore` and `taskStore`).
  - `src/dnd/` — dnd-kit sensors, collision detection, pure `createBoardDragHandlers`.
  - `src/desktop/` — Tauri API wrappers guarded by `isTauriRuntime()`.
  - `src/components/` — React UI + `src/components/ui/` shadcn/ui (Tailwind v4 + `tw-animate-css`).

## DnD & Window Conventions
- Columns: sortable id `col:<ColumnId>` (`data.type === "column"`, dragged only from header grip). Column drop zones: `col-drop:<ColumnId>` (`data.type === "column-drop"`). Tasks: `data.type === "task"`.
- Cross-column movement happens in `onDragOver` via `moveTaskOptimistic`; final same-column index + persistence on `onDragEnd`:
  - Personal: `persistTaskChanges(snapshot)` → SQLite
  - Cloud: `persistTaskChanges(prev, mainId)` → single `tasks.batchMove` op.
  - `onDragCancel` rolls back to `snapshotBeforeDrag`.
- Use `CSS.Translate.toString(transform)` on sortable wrappers — never combine dnd-kit transforms with Framer Motion `layout` on the same element.
- Frameless window (`decorations: false`), `TitleBar` `data-tauri-drag-region="deep"` (`minWidth: 560`, `minHeight: 420` in `tauri.conf.json`).
- Small viewport breakpoints (`useViewport()`): `veryNarrow` (`<700w`), `ultraCompact` (`<600w`), dense board (`<920w` or `<620h`). Keep card titles fully readable (wrapping allowed, no truncation on titles) at `560×420`. `CollaborationPanel` becomes an absolute overlay (`z-20`) when viewport `< 820px` so board width is preserved.
- Close button hides to tray when `closeToTray` is true (Rust `CloseRequested`). Never block `ExitRequested`. Quit only via `quit_app` command (tray "Keluar FishFlow" / Settings) or explicit close when `closeToTray === false`.
- Delete flow: always `openDeleteTask(id)` → `DeleteTaskDialog` → Sonner Undo toast (`restoreTask`).

## Cloud Server & Google OAuth Rules
- Server lives in `server/` (Node 22 ESM, `node:sqlite` `DatabaseSync` + `ws`).
- Endpoints: `GET /health`, `GET /config`, `POST /auth/google`, `POST /auth/logout`, `GET /auth/me`, `GET/POST /groups`, `POST /groups/join`, and `/groups/:id/...` (`/board`, `/ops`, `/logs`, `/messages`, member kick, leave, delete). WS endpoint `/ws?token=...`.
- **Security invariant**: Server NEVER trusts client-supplied `summary`, `userName`, `userId`, or `actor` for activity logs or board ops. Identity always comes from the verified Bearer session (`sessions` table stores SHA-256 token hashes; Google `id_token` verified via RS256 JWKS + `iss`/`aud`/`exp`/`email_verified`).
- Kick/leave/delete membership must immediately revoke server access (HTTP `403` on board endpoints) and broadcast `membership-removed` over WS; kicked client switches back to `PERSONAL_GROUP_ID`.
- Column titles stored on the server/DB are canonical `"To Do"`/`"In Progress"`/`"Done"`; localize for display with `displayColumnTitle(col, lang)`.
- Google OAuth desktop flow (`src-tauri/src/auth.rs`): loopback listener `http://127.0.0.1:<port>/oauth-callback` with S256 PKCE + `state` check, opens system browser, returns `{ code, codeVerifier, redirectUri }` to frontend, which posts it to cloud server `/auth/google` (server exchanges code with `GOOGLE_AUTH_URL` and verifies `id_token` with JWKS from `GOOGLE_JWKS_URL`).
- **Never add mock/dev login UI to the product app.** Mock Google OAuth (`scripts/mock_google.mjs`) and dev-login server flag (`TASKFLOW_ALLOW_DEV_LOGIN=1`) are strictly for automated tests.
- Test-only env hooks in Rust (`src-tauri/src/auth.rs`, `lib.rs`):
  - `TASKFLOW_DATA_DIR` — overrides app data root (DB at `<dir>/taskflow.db`) and disables single-instance plugin so multiple instances can run on one PC.
  - `TASKFLOW_GOOGLE_AUTH_ENDPOINT` — overrides Google authorize base URL.
  - `TASKFLOW_OAUTH_OPEN_BROWSER=0` — skip opening OS browser; write authorize URL to `TASKFLOW_OAUTH_URL_FILE` for E2E harness.

## Deployment & Multi-Instance E2E Tips
- **Production deployment is LIVE** at `https://api.realfish.biz.id` (`wss://api.realfish.biz.id/ws`), defaulting in `src/db/cloudAuth.ts` (`DEFAULT_CLOUD_SERVER_URL`).
  - Runs on user's VPS (Ubuntu, Docker Compose at `/home/exmine/fishflow-server` via `server/docker-compose.yml`, bound to `127.0.0.1:8787` with named volume → `/data/fishflow-server.db`).
  - Exposed to the internet via **Cloudflare Tunnel** systemd service `fishflow-tunnel.service` (`/etc/cloudflared/config.yml`), hostname `api.realfish.biz.id` → `http://127.0.0.1:8787`.
  - Daily SQLite backup via `/etc/cron.daily/fishflow-backup` (`VACUUM INTO` snapshots into `/home/exmine/fishflow-backups/`, 14-day retention).
- Server security: rate limits enabled by default (HTTP 429 + `Retry-After`; `TRUST_PROXY=1` uses `CF-Connecting-IP`), security headers (`nosniff`, `DENY`, `no-store`). Never enable `TASKFLOW_ALLOW_DEV_LOGIN` or `TASKFLOW_DISABLE_RATE_LIMIT` in production.
- Never commit secrets (`.env`, Google `GOCSPX-` secret, GitHub tokens, VPS passwords) — all git-ignored and scanned before push.
- For two concurrent `fishflow.exe` instances on one machine, set unique per-instance:
  - `TASKFLOW_DATA_DIR`
  - `WEBVIEW2_USER_DATA_FOLDER` (Windows `SHGetKnownFolderPath` ignores `APPDATA`)
  - `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=<unique> --remote-allow-origins=*"`
  - pass `suppress_origin=True` to Python `websocket.create_connection`.
- Tauri v2 IPC from CDP: `window.__TAURI_INTERNALS__.invoke(cmd, args)`; `plugin:window|set_size` payload `{ label: 'main', value: { Logical: { width, height } } }`.
- Clean shutdown in E2E: invoke `quit_app` via CDP (or close-to-tray aware teardown), do not `taskkill /IM fishflow.exe` mid-test because two instances share the image name. Clean up leftover processes before starting new runs.
