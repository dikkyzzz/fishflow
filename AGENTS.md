# AGENTS.md

## Project Identity
- **FishFlow** — Kanban desktop Windows dengan logo **ikan + huruf F** (`assets/logo.svg`, komponen React `src/components/FishFlowLogo.tsx`).
- Crate Rust: `fishflow` / `fishflow_lib`; binary release: `src-tauri/target/release/fishflow.exe`; installer NSIS: `FishFlow_1.2.0_x64-setup.exe` (with `src-tauri/nsis-hooks.nsh` `installerHooks` that also register `fishflow://` into `$INSTDIR` on install and clean it on uninstall only if pointing there).
- **Visual motif (v1.2.0)**: white card base + BMKG logo signature lists (blue `#0033CC` over green `#009900`, `.bmkg-stripe` utility in `src/index.css`), crisp `rounded-md` corners, `RoleBadge` (`src/components/RoleBadge.tsx`) with colored left strip per role, and explicit `card.priorityWithValue` ("Prioritas: ..." / "Priority: ...") on every card including `dense` mode.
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
- `pnpm test` — Vitest unit tests (`src/lib/__tests__/*`, includes `cloudBoardReducer`, `teamPermissions`, and `i18n`).
- `pnpm test:server` — Node built-in test runner tests for the cloud server (`server/test/server.test.mjs`).
- `pnpm server:start` — start cloud server locally (`node server/index.mjs`, default port `8787`).
- `pnpm build` — frontend production build into `dist/`.
- `pnpm build:desktop` — release Windows `fishflow.exe` + NSIS installer (`src-tauri/target/release/`).
- `pnpm icons` — regenerate `src-tauri/icons/*` (PNG + `icon.ico`) from `assets/logo.svg` via `scripts/generate_icons.py`.
- `pnpm test:e2e:local` — `python scripts/e2e_desktop.py` (13 checks, isolated `TASKFLOW_DATA_DIR`, CDP port).
- `pnpm test:e2e:collab` — `python scripts/e2e_collab.py` (16 major check groups, two concurrent `fishflow.exe` instances, mock RS256 Google OAuth + real cloud server, covering tour auto-start/replay, staff/viewer role enforcement, live promotion, PIC + "Tugas Saya" filter, comments, ownership transfer, kick/leave, chat role badges).
- `python scripts/e2e_v120_features.py` — v1.2.0 E2E (cold-start `fishflow://join/<CODE>` deep links for both logged-out and logged-in users, invite preview + `RoleBadge`, staff comment-only on PIC cards vs draggable unassigned cards, chat role badges, `Prioritas:` label & 560×420/dark-mode screenshots). E2E scripts never `taskkill /IM fishflow.exe` — they close only their own child processes via `quit_app` so a user's running FishFlow is never killed.

## Architecture Rules
- Keep layers separated:
  - `src/types/` — domain types, constants (`PERSONAL_GROUP_ID = "local-personal"`, `DEFAULT_COLUMNS`), defaults
  - `src/i18n/` — `locales.ts` (`id`, `en`), `t()`, `useI18n()`, `getCurrentLanguage()`/`getRuntimeLanguage()`, `displayColumnTitle(col, lang)` (both args required). **`t()` keys support at most ONE dot (`section.key`)** — so `perm.*` and `tour.*` are top-level sections in `locales.ts` (e.g. `t("perm.noDelete")`, `t("tour.s0Title")`), never nested two levels deep.
  - `src/lib/` — pure functions (ordering, deadlines, filters, progress, `cloudBoardReducer.ts` `applyBoardOpToState`, `permissions.ts` role predicates — unit tested, no DOM/Tauri imports). In `permissions.ts`, `role == null` means **Personal board → full local access**.
  - `src/db/` — local SQLite via `@tauri-apps/plugin-sql` (`sqlite:taskflow.db`), migrations in Rust (`src-tauri/migrations/001_init.sql`, `002_activity_logs.sql`, `003_task_team_fields.sql` for `assignee_*`, `created_by_id`, `comments_json`); `cloudAuth.ts` persists `cloud_auth_session_v1` and `cloud_server_prefs_v1` in `app_settings`.
  - `src/stores/` — Zustand:
    - `taskStore` dual-mode: Personal board → local SQLite + reactive `localLogs` (`loadLocalLogs`, `clearLocalLogs`); Cloud group board → optimistic in-memory update + `sendCloudBoardOp` (never writes cloud tasks to local SQLite). `updateTask` sends dirty-only cloud patch; comments via `addComment`/`deleteComment`.
    - `groupStore` — auth session, groups, role-scoped invite codes (`code`/`viewerCode` are `null` for staff/viewer), 4 roles, WS connection (opened only while viewing a cloud group), **`board-op` convergence**: applies `applyBoardOpToState` for **ALL** `board-op` messages (including sender's own echo with `effectivePayload` — do NOT skip `originClientId` for `board-op` because reducer ops are idempotent and server normalization must win), `op-rejected` + `group-updated` refresh, `membership-role-changed` (live role updates + localized toast), `activity-added`, `chat-message` + `unreadChatCount`, `presence`, `membership-removed` (auto switch to Personal). Auto-starts tour 700ms after `signInWithGoogle` if `!hasCompletedTour(user.id)`.
    - `tourStore` — interactive onboarding tour state (`isActive`, `stepIndex`, `startTour`, `next`, `prev`, `skip`, `complete`); completion persisted in `localStorage` under `taskflow.tour.completed.v1.<userId>`. UI in `src/components/OnboardingTour.tsx` (SVG mask spotlight cutout, `pointer-events-none` backdrop so clicks pass through to the app, `data-tour` anchors, viewport-clamped tooltip, Esc/arrow keys). Replay via TitleBar `?` button (`data-testid="replay-tour-button"`) and Settings.
    - `settingsStore` — theme, `language` (`id` default, syncs tray via `set_tray_language`), `alwaysOnTop`, `closeToTray`, `launchOnStartup`, UI dialog state.
  - `src/cloud/` — `http.ts` (REST client `cloudApi`, `toWebSocketUrl`), `googleAuth.ts` (`startGoogleOAuthPkce`, `cancelGoogleOAuthPkce` invoking Rust), `syncBridge.ts` (cloud mode bridge between `groupStore` and `taskStore`).
  - `src/dnd/` — dnd-kit sensors, collision detection, pure `createBoardDragHandlers`.
  - `src/desktop/` — Tauri API wrappers guarded by `isTauriRuntime()`.
  - `src/components/` — React UI + `src/components/ui/` shadcn/ui (Tailwind v4 + `tw-animate-css`).

## DnD & Window Conventions
- Columns: sortable id `col:<ColumnId>` (`data.type === "column"`, dragged only from header grip). Column drop zones: `col-drop:<ColumnId>` (`data.type === "column-drop"`). Tasks: `data.type === "task"`.
- **DnD permission gates**: `KanbanBoard` passes `authorizeDragStart`, `authorizeTaskMove`, and `onPermissionDenied` (deduped toast id `board-perm-denied`) to `createBoardDragHandlers`. `boardDnd.ts` checks them in `onDragStart`, `onDragOver`, and `onDragEnd` (against the original snapshot's status) — rolling back to `snapshot` and never calling `persistTaskChanges` on denial. Card sortable `useSortable({ disabled: !perms.canDrag })` also reflects `data-can-drag` on the card root.
- Cross-column movement happens in `onDragOver` via `moveTaskOptimistic`; final same-column index + persistence on `onDragEnd`:
  - Personal: `persistTaskChanges(snapshot)` → SQLite
  - Cloud: `persistTaskChanges(prev, mainId)` → single `tasks.batchMove` op.
  - `onDragCancel` rolls back to `snapshotBeforeDrag`.
- Use `CSS.Translate.toString(transform)` on sortable wrappers — never combine dnd-kit transforms with Framer Motion `layout` on the same element.
- Frameless window (`decorations: false`), `TitleBar` `data-tauri-drag-region="deep"` (`minWidth: 560`, `minHeight: 420` in `tauri.conf.json`).
- Small viewport breakpoints (`useViewport()`): `veryNarrow` (`<700w`), `ultraCompact` (`<600w`), dense board (`<920w` or `<620h`). Keep card titles fully readable (wrapping allowed, no truncation on titles) at `560×420`. `CollaborationPanel` becomes an absolute overlay (`z-20`) when viewport `< 820px` so board width is preserved.
- Close button hides to tray when `closeToTray` is true (Rust `CloseRequested`). Never block `ExitRequested`. Quit only via `quit_app` command (tray "Keluar FishFlow" / Settings) or explicit close when `closeToTray === false`.
- Delete flow: always `openDeleteTask(id)` → `DeleteTaskDialog` → Sonner Undo toast (`restoreTask`).

## Cloud Server, 4-Role Matrix & Google OAuth Rules
- Server lives in `server/` (Node 22 ESM, `node:sqlite` `DatabaseSync` + `ws`). Role rules live in **`server/permissions.mjs`** (`ROLES = ["owner", "lead", "staff", "viewer"]`, `PermissionError`, `normalizeRole`, `assertBoardOpAllowed`, etc.) and are enforced on **both** HTTP `POST /groups/:id/ops` and WS `board-op` messages.
- Endpoints: `GET /health` (includes `version: "1.2.0"`), `GET /config`, `POST /auth/google`, `POST /auth/logout`, `GET /auth/me`, `GET/POST /groups`, `POST /groups/join`, `POST /groups/invite-preview` (authenticated, non-joining check `{ code }` → `{ preview: { groupId, name, memberCount, roleIfJoining, kind }, alreadyMember, currentRole }`, 404 when code invalid/expired), and `/groups/:id/...` (`/board`, `/ops`, `/logs`, `/messages`, `/settings` (owner/lead toggles `requireDoneApproval`), `/members/:userId/role` (owner only: `lead`/`staff`/`viewer`), `/transfer-ownership` (owner only → target `owner`, former owner becomes `lead`), `regenerate-code` `{ kind: "main" | "viewer" }`, member kick, leave, delete). WS endpoint `/ws?token=...`.
- **4-role matrix (server enforced, UI mirrored in `src/lib/permissions.ts`)**:
  - `owner` (1 per group): everything; only role that can change member roles, transfer ownership, rename group, delete group, kick `lead`/`staff`/`viewer`. Cannot leave until transferring ownership.
  - `lead`: full board rights (tasks, PIC, columns, merge/snapshot/import), sees/regenerates both invite codes, toggles `requireDoneApproval` (default `false`), kicks only `staff`/`viewer`. Cannot change roles, rename, transfer, or delete group.
  - `staff` (default when joining via main `code`) — **"Ada PIC = hanya komentar; belum ada PIC = Staf bisa geser"**:
    - **Task WITH a PIC (`assigneeId` non-null, even when the PIC is the staff user themselves):** comment-only. `comment.add` and deleting own comments are allowed; `task.move`, `task.update` `status`/`position`/`description`/`title`/`priority`/`deadline`/`assigneeId`, and `tasks.batchMove` position/status changes on that card are **rejected (403)** by the server and blocked in UI (`canDragTask` → false, sortable disabled).
    - **Task WITHOUT a PIC (`assigneeId` null):** staff MAY move it (not to `done` when `requireDoneApproval`), reorder its position, and edit `description`. Still cannot change `title`/`priority`/`deadline`/`assigneeId`.
    - Staff can `task.create` (`assigneeId` only self or null; cannot create directly in `done` when `requireDoneApproval`). Cannot delete tasks, manage columns, import, or see invite codes (`code`/`viewerCode` = `null`). Mirrored in `src/lib/permissions.ts` (`canStaffEditDescription`, `canStaffMoveHere` reason key `permStaffCommentOnly` when `task.assigneeId` is set).
  - `viewer` (joins via `viewer_code`): read-only board/logs, chat, `comment.add` + delete own comments; no task/column ops, no invite codes.
  - Comments: authors can delete own comments; `owner`/`lead` can delete any comment (moderation).
  - Legacy `members.role = 'editor'` migrates to `'lead'` on `store.mjs` startup (`members` table rebuild allowing 4 roles + `ALTER TABLE groups ADD COLUMN viewer_code` / `require_done_approval`).
  - `serializeGroup` is **role-scoped** (`code`/`viewerCode` omitted → `null` for staff/viewer). `broadcastGroupMeta` never sends invite codes — clients fetch their own group record or merge member list to derive their own `role` (`updateGroupInList` syncs `merged.role` from `members` for `user.id`).
- **Server-enriched payloads**: server applies ops, normalizes tasks (`resolveAssignee` stamps `assigneeName`/`assigneePicture` from group membership, `createdById = user.id`, `comments` clean), builds server-authored `summary` (`Menambahkan tugas ...`, `Mengubah tugas ... (PIC → ...)`, etc.), and broadcasts `board-op` with `effectivePayload` + `revision`. Comments (`comment.add`) always stamp `userId`/`userName`/`userPicture` from the verified session user, never from `payload.comment`.
- **Security invariant**: Server NEVER trusts client-supplied `summary`, `userName`, `userId`, or `actor` for activity logs, comments, or board ops. Identity always comes from the verified Bearer session (`sessions` table stores SHA-256 token hashes; Google `id_token` verified via RS256 JWKS + `iss`/`aud`/`exp`/`email_verified`).
- Kick/leave/delete membership must immediately revoke server access (HTTP `403` on board endpoints), clear departed member's PIC from group tasks (`clearAssigneeForDepartedMember`), and broadcast `membership-removed` over WS; kicked client switches back to `PERSONAL_GROUP_ID`.
- **Chat role badges**: `chat_messages` stores `user_role` stamped by the server from the verified member role on every `chat-send` (never trusted from client payload; anti-spoofing tested). WS `chat-message` and `GET /messages` (`LEFT JOIN members` fallback for old rows) return `userRole`. Client `groupStore` `resolveChatRole` prefers live `group.members` role over `userRole` so promotions update badges immediately; rendered via `RoleBadge` in `CollaborationPanel` (`data-sender-role` on bubble wrapper).
- Column titles stored on the server/DB are canonical `"To Do"`/`"In Progress"`/`"Done"`; localize for display with `displayColumnTitle(col, lang)`.
- **Invite links & `fishflow://` deep link (v1.2.0)**:
  - Two link forms built in `src/lib/inviteLink.ts`: web landing page `https://realfish.biz.id/join?code=CODE` (`buildInviteUrl`) and direct app URL `fishflow://join/CODE` (`buildDeepLink`). `extractInviteCode` accepts either form or a raw code (4–12 alphanumeric chars).
  - Rust `src-tauri/src/deep_link.rs` registers `HKCU\Software\Classes\fishflow` (`shell\open\command` = `"<current_exe>" "%1"`) on startup via `winreg` (no admin, works for both NSIS install and `fishflow-portable.exe`). Cold-start argv URLs are stored in `PendingDeepLinks` (drained via `get_pending_deep_links` command); second-instance argv in the `tauri-plugin-single-instance` callback emits `fishflow://deep-link` and shows the main window. (`TASKFLOW_DATA_DIR` disables `single-instance`, so E2E uses cold-start argv or frontend event/invoke.)
  - Frontend `src/desktop/deepLink.ts` listens for the event + drains initial URLs after `hydrated` and calls `groupStore.openJoinWithCode(code, { fromLink: true, autoJoin: false })` — always opens the Join Group panel with the code prefilled. In `JoinGroupDialog`, users with a token see a debounced `invite-preview` preview (group name + member count + `RoleBadge` role) and click **Gabung** once; unauthenticated users see a Google button with their prefill preserved across `signInWithGoogle`.
  - Web landing page `website/join.html` + `website/join.js` (external JS only — strict site CSP forbids inline scripts) has a primary `<a href="fishflow://join/CODE">` button plus copy buttons. When deploying web, also upload `styles.css`, `script.js` if changed, and reload nginx when `deploy/web/nginx.conf` changes (`docker exec fishflow-web-site nginx -t` then `nginx -s reload`).
- Google OAuth desktop flow (`src-tauri/src/auth.rs`): loopback listener `http://127.0.0.1:<port>/oauth-callback` with S256 PKCE + `state` check, opens system browser, returns `{ code, codeVerifier, redirectUri }` to frontend, which posts it to cloud server `/auth/google` (server exchanges code with `GOOGLE_AUTH_URL` and verifies `id_token` with JWKS from `GOOGLE_JWKS_URL`).
  - **Windows Winsock gotcha**: listener is non-blocking (`set_nonblocking(true)`), and **accepted sockets inherit non-blocking mode on Windows**. `auth.rs` explicitly calls `stream.set_nonblocking(false)` + read/write timeouts + `shutdown(Shutdown::Write)` on accepted sockets so multi-packet HTTP headers are read fully and sockets close cleanly without TCP RST (`WinError 10053` in browser). Do not remove this.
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
  - When deploying server updates to the VPS: run `/etc/cron.daily/fishflow-backup` FIRST, upload `server/index.mjs`, `store.mjs`, `permissions.mjs`, `Dockerfile`, `package.json`, `package-lock.json` (NEVER overwrite `.env` on the VPS), then `cd /home/exmine/fishflow-server && docker compose up -d --build`. `Dockerfile` must copy `permissions.mjs` alongside `index.mjs` and `store.mjs`.
- **Public website (`realfish.biz.id`, `www.realfish.biz.id`, `/tos`, `/policy`)**: static editorial HTML/CSS/vanilla JS (no build step, Inter self-hosted, strict CSP blocking third-party scripts including Cloudflare's auto-injected RUM beacon). Source files live in `website/` (never put secrets there — public static root) and nginx/Docker Compose config in `deploy/web/`.
  - Hosted on the same VPS in `/home/exmine/fishflow-web/` via `docker compose` containers `fishflow-web-site` (nginx, `127.0.0.1:8088`, read-only bind mounts to `./html` and `./nginx.conf`) and `fishflow-web-tunnel` (dedicated Cloudflare Tunnel `fishflow-web`, ID `72cb9524-0a65-4aff-ac2d-b2f04e885591`, cloud-managed ingress `realfish.biz.id` & `www.realfish.biz.id` → `http://web:80`).
  - After editing `website/*`, upload changed files into `/home/exmine/fishflow-web/html/` (assets go under `html/assets/`, NOT outside `html/`) — no rebuild needed. Do NOT touch `/home/exmine/fishflow-server/.env`, `fishflow-cloud` container, `/etc/cloudflared/config.yml`, or `fishflow-tunnel.service`.
  - Legacy placeholder web (`python -m http.server` port 8099 on SumoPod behind tunnel `surf-dashboard`) is no longer serving root/`www` because the two CNAMEs point to `72cb9524-...cfargotunnel.com`. Subdomain CNAMEs on `surf-dashboard` and TXT `google-site-verification` were intentionally left untouched.
- Server security: rate limits enabled by default (HTTP 429 + `Retry-After`; `TRUST_PROXY=1` uses `CF-Connecting-IP`), security headers (`nosniff`, `DENY`, `no-store`). Never enable `TASKFLOW_ALLOW_DEV_LOGIN` or `TASKFLOW_DISABLE_RATE_LIMIT` in production.
- Never commit secrets (`.env`, Google `GOCSPX-` secret, GitHub tokens, VPS passwords) — all git-ignored and scanned before push.
- For two concurrent `fishflow.exe` instances on one machine, set unique per-instance:
  - `TASKFLOW_DATA_DIR`
  - `WEBVIEW2_USER_DATA_FOLDER` (Windows `SHGetKnownFolderPath` ignores `APPDATA`)
  - `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=<unique> --remote-allow-origins=*"`
  - pass `suppress_origin=True` to Python `websocket.create_connection`.
- Tauri v2 IPC from CDP: `window.__TAURI_INTERNALS__.invoke(cmd, args)`; `plugin:window|set_size` payload `{ label: 'main', value: { Logical: { width, height } } }`.
- Clean shutdown in E2E: invoke `quit_app` via CDP (or close-to-tray aware teardown), do not `taskkill /IM fishflow.exe` mid-test because two instances share the image name. Clean up leftover processes before starting new runs.
