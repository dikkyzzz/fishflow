<p align="center">
  <img src="assets/logo.svg" width="96" alt="Logo FishFlow">
</p>

<h1 align="center">FishFlow</h1>

<p align="center">
  Aplikasi Kanban desktop untuk Windows. Bisa dipakai sendiri secara offline, atau bareng tim lewat grup cloud.
</p>

## Download

Ambil versi terbaru di halaman [**Releases**](https://github.com/dikkyzzz/fishflow/releases/latest):

- **`FishFlow_1.2.0_x64-setup.exe`** — installer (disarankan).
- **`fishflow-portable.exe`** — versi portable, langsung jalan tanpa install.

Kalau muncul peringatan Windows SmartScreen, klik **More info → Run anyway** (installer ini belum memakai sertifikat code-signing berbayar).

Data tugas dan pengaturan disimpan di komputer masing-masing, jadi tidak hilang saat aplikasi di-update.

## Cara Pakai

### Papan Pribadi (offline, tanpa login)
Langsung bisa dipakai begitu aplikasi dibuka. Seret kartu antar kolom (*Belum Dikerjakan*, *Sedang Dikerjakan*, *Selesai*), klik kartu untuk mengisi catatan, prioritas, atau tenggat waktu. Kalau tidak sengaja menghapus tugas, klik **Urungkan** di notifikasi yang muncul.

Fitur desktop yang tersedia: Always on Top (pin di atas jendela lain), tutup ke system tray, jalan otomatis saat Windows nyala, tema gelap/terang, dan notifikasi tenggat waktu.

### Panduan Interaktif (Tour)
Setelah berhasil login Google, aplikasi otomatis membuka **panduan singkat 8 langkah** bergaya sorot layar (*tour*) yang menunjukkan cara membuat tugas, menggeser kartu, membuka detail dan komentar, mencari tugas, serta berpindah ke Grup Cloud. Tour ini tidak mengunci aplikasi — kamu tetap bisa mengklik papan saat tour berjalan, menekan `Esc` atau **Lewati** kapan saja. Kalau ingin mengulangnya, klik tombol **?** di bilah judul atau buka **Pengaturan → Panduan penggunaan → Mulai Panduan**.

### Grup Cloud (kolaborasi online)
1. Klik **Login → Masuk dengan Google**. Alamat server dan Client ID sudah terisi otomatis, jadi kamu cuma perlu memilih akun Google di browser.
2. Buat grup baru, lalu buka **Kelola Grup** untuk melihat dua jenis kode undangan:
   - **Kode Anggota (Staf)** — untuk anggota tim yang ikut mengerjakan tugas.
   - **Kode Pengamat (Hanya Lihat)** — untuk atasan atau klien yang hanya ingin memantau progres dan menulis komentar tanpa mengubah papan.
3. Bagikan **tautan undangan** dari **Kelola Grup** (tombol *Salin Tautan Undangan* / *Salin Link Aplikasi*):
   - Tautan web `https://realfish.biz.id/join?code=KODE` — dibuka di browser, lalu klik **Buka di FishFlow**.
   - Tautan langsung `fishflow://join/KODE` — langsung membuka FishFlow.
   - Aplikasi akan membuka **panel Gabung Grup dengan kode sudah terisi** plus pratinjau nama grup dan peran yang akan didapat. Cukup klik **Gabung** sekali. (Jika baru pertama kali memakai FishFlow, jalankan aplikasinya sekali agar protokol `fishflow://` terdaftar di Windows; pengguna installer terbaru sudah otomatis terdaftar.)
   - Cara lama tetap bisa: login Google, pilih **Gabung Grup**, lalu ketik kodenya manual.

Perubahan papan (tambah, ubah, geser kartu, komentar) tersinkron otomatis ke semua anggota yang sedang online. Ada juga **chat grup** dengan **tag peran pengirim** (Pemilik / Ketua Tim / Staf / Pengamat) dan tab **Log Aktivitas** yang mencatat siapa mengubah apa — nama dan peran diambil dari akun Google yang sudah diverifikasi server, jadi tidak bisa dipalsukan dari aplikasi.

#### Peran anggota (4 peran)
Semua batasan peran ini ditegakkan langsung oleh server (bukan cuma disembunyikan di tampilan), jadi permintaan yang dibuat-buat dari luar aplikasi juga akan ditolak (HTTP 403):

- **Pemilik (`owner`, 1 orang per grup)** — akses penuh. Satu-satunya yang bisa mengubah peran anggota (Ketua Tim / Staf / Pengamat), **mentransfer kepemilikan** grup, mengganti nama grup, dan menghapus grup. Pemilik tidak bisa keluar grup sebelum mentransfer kepemilikan ke anggota lain (setelah transfer, pemilik lama otomatis menjadi Ketua Tim).
- **Ketua Tim (`lead`)** — akses penuh ke papan (buat/edit/hapus/pindah tugas, atur PIC, kelola kolom, impor tugas lokal), melihat dan membuat ulang kedua kode undangan, mengaktifkan opsi **Pindah ke Selesai perlu persetujuan**, serta mengeluarkan Staf atau Pengamat. Tidak bisa mengubah peran anggota, mengganti nama grup, atau menghapus grup.
- **Staf (`staff`, peran default saat gabung lewat Kode Anggota)** — aturannya **“Ada PIC = hanya komentar; belum ada PIC = Staf bisa geser”**:
  - **Tugas yang sudah punya PIC** (siapa pun PIC-nya, termasuk dirinya sendiri): Staf **hanya bisa membaca dan menulis komentar** progres. Kartu tidak bisa digeser, dan judul, catatan, prioritas, tenggat, status, maupun PIC tidak bisa diubah.
  - **Tugas yang belum punya PIC:** Staf **boleh menggeser** kartu dan mengubah **catatan (*description*)**, tetapi tetap tidak bisa mengubah judul, prioritas, tenggat, atau PIC. Kalau opsi *persetujuan Selesai* aktif, Staf tidak bisa memindahkan kartu ke kolom **Selesai** — harus oleh Ketua Tim atau Pemilik.
  - Staf tetap bisa **membuat tugas baru** (PIC hanya diri sendiri atau kosong), tetapi tidak bisa menghapus tugas, mengatur kolom, atau melihat kode undangan.
- **Pengamat (`viewer`, peran saat gabung lewat Kode Pengamat)** — hanya melihat papan, progres, dan Log Aktivitas, ikut chat grup, dan menulis komentar progres (bisa menghapus komentarnya sendiri). Tidak bisa mengubah atau menggeser kartu dan tidak bisa melihat kode undangan.

Catatan migrasi: peran lama **Editor** dari versi 1.0 otomatis diubah menjadi **Ketua Tim (`lead`)** saat server diperbarui.

#### PIC (Penanggung Jawab), Filter Tugas Saya, dan Komentar Progres
- Setiap tugas bisa punya **PIC** (avatar nama anggota tampil di kartu). Pemilik/Ketua Tim bebas memilih PIC dari anggota grup; Staf hanya bisa menetapkan dirinya sendiri atau tanpa PIC saat membuat tugas.
- Di Grup Cloud, bilah alat (*toolbar*) punya tombol **Tugas Saya** dan dropdown filter per anggota supaya kamu cepat fokus ke tugas yang menjadi tanggung jawabmu.
- Buka detail kartu untuk menulis **komentar progres** di bagian *Komentar & Progres*. Komentar tersinkron real-time ke semua anggota. Komentar hanya bisa dihapus oleh penulisnya sendiri atau oleh Pemilik/Ketua Tim (moderasi).

Tugas di Papan Pribadi dan di Grup Cloud disimpan terpisah — tugas grup tidak akan tercampur ke database lokalmu, dan Papan Pribadi tidak punya batasan peran.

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
- Installer: `src-tauri/target/release/bundle/nsis/FishFlow_1.2.0_x64-setup.exe`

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
pnpm test:e2e:local   # Fitur lokal: drag & drop, SQLite, jendela 560x420, tray, autostart (13 cek)
pnpm test:e2e:collab  # 2 instance aplikasi nyata: login Google (mock RS256), tour otomatis, peran, PIC, komentar, chat, transfer kepemilikan, kick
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
