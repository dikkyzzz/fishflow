# 🐟 FishFlow

Aplikasi Kanban desktop ringan untuk Windows dengan logo **ikan + huruf F**, dibuat dengan **Tauri 2, React 18, TypeScript (strict), Vite, Tailwind CSS v4, shadcn/ui, dnd-kit, Zustand, SQLite, dan Framer Motion**.

Bahasa antarmuka utama adalah **Bahasa Indonesia** (otomatis saat pertama dibuka), dengan opsi **English** di Pengaturan. **Papan Pribadi** bekerja penuh secara **offline tanpa login**, sedangkan **Grup Cloud** menghadirkan papan bersama secara real-time, peran **Pemilik (Owner) / Editor**, kode undangan, **chat grup**, dan **log aktivitas** yang mencatat identitas Google pengguna secara terverifikasi.

---

## ✨ Fitur Utama

### Kanban & Tugas
- **3 kolom Kanban**: *Belum Dikerjakan* (`To Do`), *Sedang Dikerjakan* (`In Progress`), *Selesai* (`Done`). Judul default diterjemahkan otomatis per bahasa pengguna tanpa mengubah data kanonis di database.
- **Drag & drop lintas kolom & urutan dalam kolom** menggunakan *fractional indexing* (bebas bentrok posisi), dengan indikator drop zone dan `DragOverlay`.
- **Drag & urutkan kolom** (grip di header kolom) dan **ganti nama kolom**.
- **CRUD tugas lengkap**: judul, catatan, prioritas (*Rendah / Sedang / Tinggi*), tenggat (tanggal + jam + preset cepat), status.
- **Hapus aman**: selalu lewat dialog konfirmasi `DeleteTaskDialog` + toast **Urungkan** (`restoreTask`).
- **Pencarian & filter**: pencarian teks cepat (`Ctrl+K` atau `/`), filter prioritas ganda, filter tenggat (hari ini, ≤ 7 hari, terlambat, punya tenggat, tanpa tenggat).
- **Pengurutan**: Manual, Prioritas, Tenggat, Terbaru dibuat, Judul (drag otomatis kembali ke urutan manual).
- **Ringkasan progres**: persentase selesai, bar bertumpuk per status, penghitung terlambat.
- **Aksesibilitas DnD**: mouse (klik buka detail vs drag threshold 6px), touchpad, layar sentuh (long-press 220ms toleransi 8px), dan keyboard (`Space` + panah).
- **Tampilan jendela kecil tetap terbaca**: minimum window `560×420` memakai mode *dense* otomatis — judul kartu tetap penuh (wrap), header kolom wrap, badge ringkas, panel kolaborasi menjadi *overlay* di bawah lebar `820px` agar papan tidak terdesak.

### Integrasi Desktop Windows
- **Window frameless** dengan `TitleBar` kustom (`data-tauri-drag-region="deep"`), tombol native minimize / maximize / close, dan logo FishFlow.
- **System tray** berlogo ikan-F dengan menu dwibahasa (`id`/`en` ikut bahasa aplikasi secara real-time):
  - Klik kiri: tampilkan / sembunyikan jendela
  - Klik kanan: *Tampilkan / Sembunyikan FishFlow*, *Tugas Baru*, *Selalu di Atas*, *Keluar FishFlow*
- **Always on Top** (tombol pin, Pengaturan, dan menu tray tersinkronisasi).
- **Close to tray** (opsional; keluar penuh lewat **Keluar FishFlow** di Pengaturan atau menu tray). Event `ExitRequested` tidak pernah diblokir sehingga shutdown Windows tetap aman.
- **Launch on Startup** (`tauri-plugin-autostart`, menulis Registry `Run` Windows) dan **Global Shortcut** tampil/sembunyikan aplikasi.
- **Notifikasi tenggat** native Windows (`tauri-plugin-notification`).
- **Single instance** untuk mode normal, dengan penyimpanan **SQLite** lokal (`taskflow.db`, WAL + migrasi SQL dari Rust). Jika env `TASKFLOW_DATA_DIR` diset, aplikasi memakai folder tersebut sebagai root data dan melewati *single-instance lock* (dipakai untuk multi-instance & E2E).

### Bahasa (i18n)
- Default **Bahasa Indonesia** (`"id"`), pilihan **English** (`"en"`) di Pengaturan.
- Teks UI, toast, judul kolom default, menu tray, halaman callback OAuth, dan label menu konteks mengikuti bahasa terpilih.

### Login Google Asli (OAuth 2.0 Authorization Code + PKCE)
- Alur login **tanpa password di aplikasi**: aplikasi membuka *loopback listener* `http://127.0.0.1:<port>/oauth-callback`, membuat `code_verifier` + `code_challenge` (**S256**) dan `state`, lalu membuka browser sistem ke Google.
- Setelah pengguna login di browser Google, kode otorisasi dikirim ke server cloud untuk **ditukar dengan `id_token`** dan diverifikasi oleh server:
  - Verifikasi tanda tangan **RS256** via Google **JWKS** (`kid`).
  - Validasi `iss` (`https://accounts.google.com`), `aud` (harus cocok dengan `GOOGLE_CLIENT_ID`), `exp`, dan `email_verified`.
- Aplikasi tidak menerima token mentah dari klien tanpa verifikasi server, dan tidak ada login mock di aplikasi produksi.
- Sesi login memakai token acak 32-byte (`Bearer`) yang disimpan di server dalam bentuk hash **SHA-256** dengan masa berlaku **30 hari**, disimpan lokal di tabel `app_settings` (`cloud_auth_session_v1`). Logout menghapus sesi dan jejak nama pengguna lokal (`localStorage`).

### Grup Cloud, Sinkronisasi Real-time, Chat & Log Aktivitas
- **Grup Cloud**: buat grup baru atau gabung via **kode undangan 6 karakter**.
- **Peran**: **Pemilik (Owner)** dan **Editor**.
  - Editor dapat membuat, mengubah, memindahkan, dan menghapus tugas serta mengobrol di grup.
  - Hanya Pemilik yang dapat **mengeluarkan anggota**, **menghapus grup**, atau memperbarui pengaturan grup. Anggota lain dapat **Keluar Grup** sendiri.
  - Pengeluaran anggota langsung mencabut akses baca/tulis papan di server (HTTP `403`) dan menerima event `membership-removed` lewat WebSocket sehingga klien yang dikeluarkan otomatis kembali ke **Papan Pribadi**.
- **Papan grup sinkron real-time** melalui WebSocket (`/ws?token=...`) dengan fallback HTTP (`POST /groups/:id/ops`) bila WS sedang reconnect:
  - Operasi papan (`task.create`, `task.update`, `task.delete`, `task.move`, `tasks.batchMove`, `columns.update`, dll.) dikirim ke server.
  - Perubahan lokal sudah diterapkan secara optimistis di klien pengirim; echo dari server dengan `originClientId` sendiri di-skip.
  - Klien lain menerima `board-op` dan menerapkannya lewat reducer murni `applyBoardOpToState` (`src/lib/cloudBoardReducer.ts`).
  - Perubahan posisi saat drag disimpan sebagai **satu** operasi `tasks.batchMove`.
- **Chat grup** real-time (`chat-send` → `chat-message` broadcast) dengan riwayat tersimpan di server, indikator **pesan belum dibaca** (badge angka pada tombol chat saat panel tertutup / di tab lain), dan notifikasi toast bila pengirim bukan diri sendiri.
- **Log aktivitas yang tidak bisa dipalsukan**:
  - Server sendiri yang menyusun `summary` dan mengambil `userId` + `userName` dari token sesi yang terverifikasi — field `summary`, `userName`, atau `actor` yang dikirim klien **diabaikan**.
  - Dikirim real-time ke semua anggota via `activity-added` dan dapat dilihat di tab **Log Aktivitas** (atau riwayat lokal di Papan Pribadi).

---

## 🧱 Arsitektur & Struktur Folder

```text
src/
  types/             Tipe domain, konstanta, DEFAULT_COLUMNS, PERSONAL_GROUP_ID
  i18n/              Kamus id/en (locales.ts), runtime language, displayColumnTitle, useI18n
  db/                SQLite lokal (@tauri-apps/plugin-sql, sqlite:taskflow.db), sesi & preferensi cloud
  lib/               Fungsi murni (ordering, deadlines, filters, progress, cloudBoardReducer)
  stores/            Zustand stores:
                     - taskStore: dual-mode (SQLite lokal saat Pribadi, op cloud saat Grup) + localLogs reaktif
                     - settingsStore: tema, bahasa (sinkron ke tray), Always on Top, startup, UI dialog
                     - groupStore: sesi Google, daftar grup, WS realtime, presence, chat, logs, unread badge
  cloud/             http.ts (REST client + WS URL), googleAuth.ts (invoke PKCE Rust), syncBridge.ts
  dnd/               Sensor dnd-kit, collision detection, createBoardDragHandlers murni
  desktop/           Wrapper Tauri API (window, autostart, notifications, shortcut, tray language)
  components/        TitleBar (+ FishFlowLogo), Toolbar, KanbanBoard, TaskColumn, TaskCard,
                     GroupSwitcher, GroupDialogs, GoogleLoginDialog, CollaborationPanel, TaskDialogs
src-tauri/
  src/
    main.rs          Entry point Windows -> fishflow_lib::run()
    lib.rs           Plugin setup, migrasi SQLite, perintah Tauri, close-to-tray
    tray.rs          Tray icon ikan-F + menu dwibahasa + set_tray_language
    window.rs        Show/hide/toggle, Always on Top, quit_app
    auth.rs          OAuth loopback + PKCE S256 + state check + cancel_google_oauth
  migrations/        001_init.sql, 002_activity_logs.sql
  icons/             Ikon FishFlow (.ico + PNG berbagai ukuran, digenerate dari assets/logo.svg)
  capabilities/      Scope izin Tauri v2
server/
  index.mjs          Server HTTP + WebSocket (Node 22 ESM, node:sqlite DatabaseSync, ws)
  store.mjs          Skema SQLite server (users, sessions, groups, members, board, messages, activities)
  test/              Unit/integration test server (node --test)
  Dockerfile         Image produksi Node 22 slim (volume /data)
  render.yaml        Blueprint Render (Docker, persistent disk /data, health check /health)
assets/logo.svg      Logo master FishFlow (ikan + huruf F)
public/logo.svg      Favicon web
scripts/
  generate_icons.py  Rasterisasi assets/logo.svg via headless Edge + Pillow -> src-tauri/icons/*
  mock_google.mjs    Mock Google OAuth khusus E2E (RS256 JWT + JWKS asli, PKCE S256 nyata)
  e2e_desktop.py     E2E desktop lokal (13 langkah via Chrome DevTools Protocol)
  e2e_collab.py      E2E kolaborasi 2 instance nyata (14 langkah: Google OAuth, grup, sync, chat, log, ACL)
  env.ps1            Setup toolchain Rust + MSVC portable di .toolchains/
  build.ps1          Build release Tauri + NSIS
  dev.ps1            Jalankan tauri dev
```

### Model Penyimpanan (Pribadi vs Grup Cloud)
- **Papan Pribadi (`PERSONAL_GROUP_ID = "local-personal"`)**:
  - Disimpan di SQLite lokal `taskflow.db` (tabel `columns`, `tasks`, `app_settings`, `meta`, dan `activity_logs`).
  - Aktivitas lokal ditulis ke `activity_logs` dan diperbarui di state reaktif `taskStore.localLogs` (`loadLocalLogs()`, `clearLocalLogs()`).
- **Papan Grup Cloud (`activeGroupId !== PERSONAL_GROUP_ID`)**:
  - Disimpan di **SQLite server** (`server/index.mjs` → `store.mjs`) dan di-sync via WS/HTTP.
  - Di klien hanya berada di memori (`taskStore` dengan mode cloud aktif lewat `setCloudBoardMode`), **tidak pernah ditulis ke SQLite lokal**, sehingga tugas grup tidak bercampur dengan tugas pribadi offline.

---

## 🚀 Menjalankan Secara Lokal

### Prasyarat
- Node.js 22+ (server memakai modul bawaan `node:sqlite`) dan pnpm.
- Rust stable (MSVC) + Visual Studio Build Tools C++ / Windows SDK (atau pakai toolchain portable di `.toolchains/`).
- Microsoft Edge WebView2 Runtime (bawaan Windows 10/11).

```powershell
# (Khusus repo ini dengan toolchain portable)
. .\scripts\env.ps1

# Install dependency frontend
pnpm install

# Install dependency server cloud (ws)
cd server; npm ci; cd ..

# Cek tipe & unit test
pnpm typecheck
pnpm test
pnpm test:server

# Jalankan UI web di browser (mode preview, Papan Pribadi in-memory)
pnpm dev

# Jalankan aplikasi desktop lengkap (dev dengan hot reload)
pnpm dev:desktop

# Build produksi: fishflow.exe + installer NSIS FishFlow_1.0.0_x64-setup.exe
pnpm build:desktop

# (Opsional) Build ulang semua ikon setelah mengedit assets/logo.svg
pnpm icons
```

### Output Build
- Executable mandiri: `src-tauri/target/release/fishflow.exe`
- Installer NSIS: `src-tauri/target/release/bundle/nsis/FishFlow_1.0.0_x64-setup.exe` (`installMode: currentUser`, bahasa Indonesia & Inggris, folder Start Menu `FishFlow`)
- Installer MSI (jika memakai `--bundles msi` atau `nsis,msi`): `src-tauri/target/release/bundle/msi/FishFlow_1.0.0_x64_en-US.msi`

> **Catatan kompatibilitas upgrade dari TaskFlow lama:** Bundle identifier tetap `com.taskflow.app` dan nama file SQLite tetap `taskflow.db`, sehingga pengguna lama yang memperbarui ke FishFlow **tidak kehilangan tugas atau pengaturan lokal**. Variabel environment internal juga tetap memakai awalan `TASKFLOW_*`.

---

## ☁️ Menjalankan Server Cloud & Deployment Internet

Server cloud terletak di `server/` (ESM, tanpa framework berat — hanya `ws` dan modul bawaan Node `node:http`, `node:sqlite`, `node:crypto`).

### Environment Variables Server

| Variabel | Default | Keterangan |
| --- | --- | --- |
| `PORT` | `8787` | Port HTTP & WebSocket |
| `HOST` | `0.0.0.0` | Alamat bind |
| `TASKFLOW_SERVER_DB` | `./data/taskflow-server.db` (atau `/data/fishflow-server.db` di Dockerfile) | Path file SQLite server (direktori parent dibuat otomatis) |
| `GOOGLE_CLIENT_ID` | _(kosong)_ | OAuth Client ID Google yang diizinkan (cocok dengan `aud` JWT). Bisa juga diisi klien lewat dialog login jika dikirim sebagai `clientId`. |
| `GOOGLE_CLIENT_SECRET` | _(kosong)_ | Opsional — hanya perlu jika memakai OAuth client tipe *Web* (client tipe *Desktop* adalah public client PKCE tanpa secret). |
| `GOOGLE_AUTH_URL` | `https://oauth2.googleapis.com/token` | Endpoint penukaran authorization code (override untuk pengujian) |
| `GOOGLE_JWKS_URL` | `https://www.googleapis.com/oauth2/v3/certs` | Endpoint JWKS Google untuk verifikasi RS256 |
| `TRUST_PROXY` | `"1"` (aktif) | Baca IP asli klien dari header `CF-Connecting-IP` / `X-Forwarded-For` (untuk rate limit per IP di balik Cloudflare/proxy). Set `"0"` bila tidak di belakang proxy tepercaya. |
| `TASKFLOW_DISABLE_RATE_LIMIT` | _(nonaktif)_ | Jangan set di produksi. Jika `"1"`, mematikan rate limiter (khusus skrip test beban lokal). |
| `TASKFLOW_ALLOW_DEV_LOGIN` | _(nonaktif)_ | Jika `"1"`, mengaktifkan endpoint `POST /auth/dev-login` **hanya untuk pengujian integrasi server** (jangan aktifkan di produksi). |

### Proteksi Produksi yang Sudah Aktif di Server
- **Rate limiting in-memory per IP / per user** (mengembalikan HTTP `429` + header `Retry-After`):
  - Login Google (`/auth/google` & dev-login): 30 permintaan / 5 menit per IP.
  - Gabung grup (`/groups/join`): 25 percobaan / 5 menit per user (anti brute-force kode undangan).
  - Operasi tulis HTTP grup: 400 permintaan / menit per user.
  - WebSocket: maksimal 60 koneksi baru / menit per IP; `chat-send` maksimal 30 pesan / 10 detik per user; `board-op` maksimal 200 op / 10 detik per user.
- **Header keamanan** pada semua respons HTTP: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`.
- Batas ukuran payload (4 MB HTTP, 2 MB WS), pesan chat dibatasi maksimal 2000 karakter, riwayat chat (2000 pesan/grup) dan log aktivitas (1000 entri/grup) di-trim otomatis di SQLite.
- Container Docker di produksi hanya listen di `127.0.0.1:8787` (tidak terekspos langsung ke port publik); trafik internet masuk lewat **Cloudflare Tunnel** (`https://api.realfish.biz.id` → `http://127.0.0.1:8787`).

### Deployment Produksi Aktif (Server Resmi FishFlow)
Saat ini server cloud resmi berjalan di:
- **URL publik**: `https://api.realfish.biz.id` (WebSocket `wss://api.realfish.biz.id/ws`) melalui Cloudflare Tunnel.
- **Infrastruktur**: Docker Compose di `/home/exmine/fishflow-server` pada VPS (bind `127.0.0.1:8787`, volume Docker `fishflow-server_fishflow-data` → `/data/fishflow-server.db`, restart `unless-stopped`, healthcheck `/health`).
- **Tunnel**: systemd service `fishflow-tunnel.service` (`/etc/cloudflared/config.yml`, auto-start saat boot).
- **Backup harian**: `/etc/cron.daily/fishflow-backup` membuat snapshot konsisten (SQLite `VACUUM INTO`) ke `/home/exmine/fishflow-backups/` dan menghapus backup berumur >14 hari.

Untuk memperbarui kode server di VPS:
```bash
# Salin server/index.mjs, store.mjs, dll ke /home/exmine/fishflow-server/ lalu:
cd /home/exmine/fishflow-server
docker compose up -d --build
curl http://127.0.0.1:8787/health
```

Untuk menanam URL server default ke build aplikasi desktop rilis, gunakan `.env.production` lokal (tidak ikut ter-commit jika berisi nilai rahasia, atau set env saat build):
`VITE_TASKFLOW_SERVER_URL=https://api.realfish.biz.id` — default di `src/db/cloudAuth.ts` juga sudah diset ke URL tersebut.

### Menjalankan Lokal untuk Banyak Komputer dalam Satu Jaringan
```powershell
# Di komputer yang menjadi server:
$env:GOOGLE_CLIENT_ID = "xxxx-xxxx.apps.googleusercontent.com"
$env:PORT = "8787"
pnpm server:start
```
Semua anggota mengisi **Alamat Server Cloud FishFlow** di dialog Login Google dengan alamat IP/domain mesin tersebut, misalnya `http://192.168.1.10:8787` atau `https://fishflow-cloud.onrender.com`.

> Untuk akses lewat **internet**, disarankan men-deploy server ke layanan HTTPS/WSS (Render, Railway, Fly.io, VPS dengan Caddy/Nginx reverse proxy). Aplikasi otomatis mengubah `https://...` menjadi `wss://...` dan `http://...` menjadi `ws://...` untuk WebSocket.

### Deployment ke Render (Blueprint siap pakai)
`server/render.yaml` sudah disiapkan dengan Docker runtime, `healthCheckPath: /health`, dan disk persisten 1 GB di-mount ke `/data` (`TASKFLOW_SERVER_DB=/data/fishflow-server.db`).
1. Push repo ke GitHub/GitLab, lalu di Render pilih **New → Blueprint** dan arahkan ke repo ini (atau buat Web Service manual dengan **Root Directory** = `server` dan **Runtime** = `Docker`).
2. Render persistent disk hanya tersedia di plan berbayar (**Starter ke atas**; plan Free tidak mendukung disk persisten — jika memaksa di Free, database SQLite akan hilang setiap restart/deploy). Alternatif gratis dengan DB persisten: hosting di **VPS** (Docker volume `/data`), **Railway/Fly.io dengan Volume**, atau ganti `TASKFLOW_SERVER_DB` ke volume yang persisten.
3. Set environment variable di dashboard Render:
   - `GOOGLE_CLIENT_ID` = Client ID OAuth Google Anda (wajib agar `aud` token diverifikasi ketat dan bisa diisi otomatis oleh aplikasi via `GET /config`).
   - (Opsional) `GOOGLE_CLIENT_SECRET` bila memakai client tipe Web.
4. Setelah deploy, salin URL `https://<nama-service>.onrender.com` ke kolom **Alamat Server Cloud FishFlow** di aplikasi.

### Deployment via Docker (VPS / Railway / Fly.io)
```bash
cd server
docker build -t fishflow-cloud .
docker run -d --name fishflow-cloud \
  -p 8787:8787 \
  -e GOOGLE_CLIENT_ID="xxxx.apps.googleusercontent.com" \
  -v fishflow-data:/data \
  --restart unless-stopped \
  fishflow-cloud
```
Taruh di belakang reverse proxy HTTPS (misalnya Caddy) agar `wss://` dan `https://` berjalan aman melalui internet publik.

---

## 🔑 Cara Mendapatkan Google OAuth Client ID (Login Google Asli)

1. Buka **Google Cloud Console** → buat project (misal `FishFlow`).
2. **APIs & Services → OAuth consent screen**:
   - Pilih **External** (atau *Internal* jika akun Google Workspace organisasi), isi nama aplikasi `FishFlow`, email support, dan developer contact.
   - Tambahkan scope: `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`.
   - Jika status masih **Testing**, tambahkan email Gmail penguji di **Test users** (maksimal 100 email) — atau klik **Publish App** agar semua orang bisa login.
3. **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Desktop app**.
   - Beri nama (misal `FishFlow Desktop`), klik **Create**.
   - **Tidak perlu menambahkan Authorized redirect URI manual** — Google mendukung alamat loopback `http://127.0.0.1:<port>` secara dinamis untuk client tipe Desktop (RFC 8252). Aplikasi FishFlow otomatis membuka port kosong di `127.0.0.1` dan memakai `http://127.0.0.1:<port>/oauth-callback`.
4. Salin **Client ID** (berakhiran `.apps.googleusercontent.com`), lalu pilih salah satu cara:
   - Set `GOOGLE_CLIENT_ID` di server cloud (paling praktis — aplikasi otomatis mengambilnya dari `GET /config` dan kolom Client ID tidak perlu diisi ulang), **atau**
   - Tempel langsung ke kolom **Google OAuth Client ID** di dialog Login Google pada masing-masing aplikasi.
5. Pastikan setiap pengguna mengarah ke **URL Server Cloud yang sama** (misal `https://fishflow-cloud.onrender.com`) lalu klik **Masuk dengan Google**.

---

## 🗄️ Lokasi Database & Skema

- **Database klien lokal**: `%APPDATA%\com.taskflow.app\taskflow.db` (atau `<TASKFLOW_DATA_DIR>/taskflow.db` bila env `TASKFLOW_DATA_DIR` diisi).
  - `columns (id PK, title, position)` — judul kanonis `To Do` / `In Progress` / `Done`
  - `tasks (id PK, title, description, status, priority, deadline, position, created_at, updated_at, completed_at)`
  - `app_settings (key PK, value)` — JSON pengaturan aplikasi, preferensi server cloud (`cloud_server_prefs_v1`), sesi login (`cloud_auth_session_v1`)
  - `meta (key PK, value)` — penanda seed awal agar 5 tugas contoh hanya dibuat sekali
  - `activity_logs` (migrasi `002_activity_logs.sql`) — riwayat aktivitas papan pribadi lokal
- **Database server cloud**: path dari `TASKFLOW_SERVER_DB` (default `server/data/taskflow-server.db` lokal atau `/data/fishflow-server.db` di Docker). Berisi tabel `users`, `sessions` (hash token SHA-256), `groups`, `members`, tabel kolom/tugas grup beserta `revision`, `messages`, dan `activities` (maksimal 1000 entri terakhir per grup).

---

## ✅ Pengujian End-to-End (E2E)

Selain `pnpm typecheck`, `pnpm test` (Vitest), dan `pnpm test:server` (Node test runner), tersedia dua skrip E2E Windows nyata yang menggerakkan binary release `fishflow.exe` via **Chrome DevTools Protocol** (mouse events sungguhan, bukan mock DOM). Keduanya membutuhkan Python 3 dengan paket `websocket-client` (`pip install websocket-client`).

### 1. E2E Lokal (13 langkah)
```powershell
python scripts/e2e_desktop.py
```
Menguji: default Bahasa Indonesia + 5 tugas seed Indonesia, buat tugas via UI, drag mouse lintas kolom & dalam kolom ke SQLite, filter pencarian, konfirmasi hapus + **Urungkan**, log aktivitas lokal, ganti bahasa `id ↔ en`, **semua kartu tampil penuh tanpa clipping pada ukuran minimum `560×420`**, tema gelap + Always on Top, restart aplikasi (`quit_app`) dan persistensi data, close-to-tray + `show_window`, serta registry **Launch on Startup**. Screenshot disimpan di `.toolchains/e2e-profile/screenshots/`.

### 2. E2E Kolaborasi 2 Instance (14 langkah)
```powershell
python scripts/e2e_collab.py
```
Cara kerjanya:
- Menjalankan `scripts/mock_google.mjs` (server OAuth tiruan **khusus pengujian**, tetapi melakukan **tanda tangan RSA RS256 asli**, menerbitkan JWKS asli, dan memverifikasi **PKCE S256 asli**) dengan dua identitas Google berbeda: **Budi Santoso** (instance A) dan **Sinta Dewi** (instance B).
- Menjalankan `server/index.mjs` asli dengan `GOOGLE_AUTH_URL` dan `GOOGLE_JWKS_URL` mengarah ke mock Google tersebut.
- Menjalankan **dua proses `fishflow.exe` release bersamaan**, masing-masing dengan `TASKFLOW_DATA_DIR`, `WEBVIEW2_USER_DATA_FOLDER`, dan `--remote-debugging-port` terpisah, serta hook Rust `TASKFLOW_GOOGLE_AUTH_ENDPOINT`, `TASKFLOW_OAUTH_OPEN_BROWSER=0`, dan `TASKFLOW_OAUTH_URL_FILE`.
- Menguji end-to-end melalui UI nyata: login OAuth PKCE loopback untuk Budi & Sinta → Budi membuat grup → Sinta gabung dengan kode undangan 6 karakter → presence 2 online → buat tugas (A→B) & edit tugas (B→A) → drag mouse ke kolom lain tersinkron → verifikasi tugas cloud **tidak bocor** ke SQLite lokal masing-masing → **log aktivitas mengatribusikan Budi ke "Budi Santoso" dan Sinta ke "Sinta Dewi"** → **uji anti-pemalsuan** (mengirim `userName`/`summary` palsu lewat WebSocket mentah tetap dicatat sebagai Sinta Dewi dan summary server) → chat A↔B + badge unread saat panel tertutup → **Owner mengeluarkan Sinta** (Sinta otomatis kembali ke Papan Pribadi, API papan mengembalikan `403`, sesi Google Sinta tetap sah) → Sinta gabung ulang lalu **Keluar Grup** (`403`) → **Keluar akun (Sign out)** membersihkan `lastUserName`.

Screenshot E2E kolaborasi disimpan di `.toolchains/e2e-collab/screenshots/`.

> **Catatan keamanan hook E2E:** Hook `TASKFLOW_OAUTH_OPEN_BROWSER=0`, `TASKFLOW_OAUTH_URL_FILE`, dan `TASKFLOW_GOOGLE_AUTH_ENDPOINT` hanya aktif bila env tersebut di-set secara eksplisit saat menjalankan aplikasi — perilaku default aplikasi tetap membuka browser Google resmi (`https://accounts.google.com/o/oauth2/v2/auth`) dan memverifikasi JWKS Google asli.

---

## ⌨️ Pintasan Keyboard

| Pintasan | Aksi |
| --- | --- |
| `N` | Tugas baru (saat tidak sedang mengetik di input) |
| `Ctrl + K` atau `/` | Fokus ke kotak pencarian |
| `Ctrl + ,` | Buka Pengaturan |
| `Esc` | Tutup dialog / reset filter aktif / batalkan drag |
| `Space` + tombol Panah | Angkat & pindahkan kartu lewat keyboard |
