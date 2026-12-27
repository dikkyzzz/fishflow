<p align="center">
  <img src="assets/logo.svg" width="96" alt="Logo FishFlow">
</p>

<h1 align="center">FishFlow</h1>

<p align="center">
  Aplikasi Kanban desktop untuk Windows. Bisa dipakai sendiri secara offline, atau bareng tim lewat grup cloud.
</p>

## Download

Ambil versi terbaru di halaman [**Releases**](https://github.com/dikkyzzz/fishflow/releases/latest):

- **`FishFlow_1.0.0_x64-setup.exe`** — installer (disarankan).
- **`fishflow-portable.exe`** — versi portable, langsung jalan tanpa install.

Kalau muncul peringatan Windows SmartScreen, klik **More info → Run anyway** (installer ini belum memakai sertifikat code-signing berbayar).

Data tugas dan pengaturan disimpan di komputer masing-masing, jadi tidak hilang saat aplikasi di-update.

## Cara Pakai

### Papan Pribadi (offline, tanpa login)
Langsung bisa dipakai begitu aplikasi dibuka. Seret kartu antar kolom (*Belum Dikerjakan*, *Sedang Dikerjakan*, *Selesai*), klik kartu untuk mengisi catatan, prioritas, atau tenggat waktu. Kalau tidak sengaja menghapus tugas, klik **Urungkan** di notifikasi yang muncul.

Fitur desktop yang tersedia: Always on Top (pin di atas jendela lain), tutup ke system tray, jalan otomatis saat Windows nyala, tema gelap/terang, dan notifikasi tenggat waktu.

### Grup Cloud (kolaborasi online)
1. Klik **Login → Masuk dengan Google**. Alamat server dan Client ID sudah terisi otomatis, jadi kamu cuma perlu memilih akun Google di browser.
2. Buat grup baru, lalu kirim **kode undangan 6 karakter** ke temanmu.
3. Temanmu login Google, lalu pilih gabung grup dan masukkan kodenya.

Perubahan papan (tambah, ubah, geser kartu) tersinkron otomatis ke semua anggota yang sedang online. Ada juga **chat grup** dan tab **Log Aktivitas** yang mencatat siapa mengubah apa — nama pengambil aksi diambil dari akun Google yang sudah diverifikasi server, jadi tidak bisa dipalsukan dari aplikasi.

Peran anggota:
- **Pemilik**: bisa mengganti nama grup, mengeluarkan anggota, atau menghapus grup.
- **Editor**: bisa mengubah isi papan dan mengobrol di chat, tapi tidak bisa mengeluarkan anggota lain.

Tugas di Papan Pribadi dan di Grup Cloud disimpan terpisah — tugas grup tidak akan tercampur ke database lokalmu.

### Bahasa
Default Bahasa Indonesia. Bisa diganti ke English di **Pengaturan**.

## Pintasan Keyboard

| Tombol | Fungsi |
| --- | --- |
| `N` | Buat tugas baru |
| `Ctrl + K` atau `/` | Fokus ke pencarian tugas |
| `Ctrl + ,` | Buka Pengaturan |
| `Space` lalu panah | Mengangkat dan memindahkan kartu pakai keyboard |
| `Esc` | Menutup dialog / membatalkan drag |

## Menjalankan dari Source

Kebutuhan: Node.js 22+, pnpm, Rust (MSVC), dan Visual Studio Build Tools (C++). Untuk Windows 10/11, WebView2 sudah terpasang bawaan.

```powershell
pnpm install
cd server; npm ci; cd ..

# Mode development (hot reload)
pnpm dev:desktop

# Build aplikasi release + installer NSIS
pnpm build:desktop
```

Hasil build:
- Aplikasi: `src-tauri/target/release/fishflow.exe`
- Installer: `src-tauri/target/release/bundle/nsis/FishFlow_1.0.0_x64-setup.exe`

Kalau hanya ingin melihat tampilan UI di browser, jalankan `pnpm dev` (fitur SQLite dan integrasi desktop hanya aktif di aplikasi Tauri).

## Server Cloud

Server cloud ada di folder `server/`, ditulis dengan Node.js murni (`node:http`, `node:sqlite`) plus `ws` untuk WebSocket.

Menjalankan server secara lokal (PowerShell):

```powershell
cd server
npm ci
$env:GOOGLE_CLIENT_ID = "isi-client-id-kamu.apps.googleusercontent.com"
node index.mjs
```

Server berjalan di port `8787` secara default.

Environment variable server:

| Variable | Default | Fungsi |
| --- | --- | --- |
| `PORT` | `8787` | Port HTTP dan WebSocket |
| `GOOGLE_CLIENT_ID` | *(kosong)* | OAuth Client ID Google. Kalau diisi di server, aplikasi desktop otomatis mengambilnya |
| `TASKFLOW_SERVER_DB` | `./data/taskflow-server.db` | Lokasi file database SQLite server (di Docker: `/data/fishflow-server.db`) |
| `TRUST_PROXY` | `1` | Membaca IP asli pengguna dari header proxy (`CF-Connecting-IP` / `X-Forwarded-For`). Set `0` jika tidak memakai reverse proxy |
| `GOOGLE_CLIENT_SECRET` | *(kosong)* | Tidak wajib untuk OAuth tipe Desktop (login memakai PKCE) |

Server sudah memiliki rate limit bawaan untuk endpoint login, gabung grup, dan chat.

### Setup Google OAuth (jika memakai server sendiri)
1. Buka [Google Cloud Console](https://console.cloud.google.com), buat project baru.
2. Masuk ke **APIs & Services → OAuth consent screen**: pilih **External**, isi nama aplikasi dan email kontak, lalu tambahkan scope `openid`, `.../auth/userinfo.email`, dan `.../auth/userinfo.profile`. Klik **Publish App** supaya semua orang bisa login — jika masih status *Testing*, hanya email yang didaftarkan di *Test users* yang bisa masuk.
3. Masuk ke **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Pilih tipe **Desktop app**.
   - Tidak perlu mengisi *Authorized redirect URI* — Google otomatis mengizinkan alamat loopback `http://127.0.0.1` untuk tipe Desktop.
4. Salin Client ID ke environment variable `GOOGLE_CLIENT_ID` di server.

### Menjalankan di VPS (Docker)
`server/Dockerfile` dan `server/docker-compose.yml` sudah siap pakai. Pastikan volume `/data` terpasang supaya database tidak hilang saat container dibuat ulang, dan jalankan container di belakang reverse proxy HTTPS yang mendukung WebSocket (misalnya Caddy, Nginx, atau Cloudflare Tunnel).

Untuk aplikasi resmi, server berjalan di `https://api.realfish.biz.id` (WebSocket `wss://api.realfish.biz.id/ws`). Alamat ini bisa diganti oleh pengguna di dialog login jika ingin memakai server pribadi.

## Testing

```powershell
pnpm typecheck      # Cek tipe TypeScript
pnpm test           # Unit test frontend
pnpm test:server    # Test server cloud

# Tes end-to-end Windows (butuh build release & pip install websocket-client)
pnpm test:e2e:local   # Fitur lokal: drag & drop, SQLite, jendela 560x420, tray, autostart
pnpm test:e2e:collab  # 2 instance aplikasi nyata: login Google (mock RS256), grup, sync papan, chat, log, kick
```

## Struktur Folder

```text
src/               Kode React: komponen UI, Zustand store, SQLite lokal, drag & drop
src-tauri/         Kode Rust: jendela, system tray, migrasi SQLite, login Google (PKCE loopback)
server/            Server cloud HTTP + WebSocket (akun, grup, papan bersama, chat, log aktivitas)
scripts/           Skrip build, generate ikon, dan tes E2E
assets/logo.svg    File logo utama (jalankan pnpm icons setelah mengeditnya untuk memperbarui semua ikon)
```

## Catatan

Nama awal aplikasi ini adalah TaskFlow. Bundle ID (`com.taskflow.app`), nama database lokal (`taskflow.db`), dan awalan environment variable (`TASKFLOW_*`) sengaja dipertahankan supaya data pengguna lama tetap terbaca setelah aplikasi di-upgrade ke FishFlow. Database lokal tersimpan di `%APPDATA%\com.taskflow.app\taskflow.db`.
