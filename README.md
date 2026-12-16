# AI Social Media Lead Hunter

## 1. Deskripsi Aplikasi
**AI Social Media Lead Hunter** adalah platform **Website Control Plane + Desktop Agent** untuk mendeteksi, memfilter, memberi skor, dan menindaklanjuti calon pembeli potensial dari konten dan komentar publik media sosial secara patuh, aman, dan teraudit. Aplikasi memisahkan secara tegas **Control Plane** (API, antrean task, AI scoring, CRM prospek, database) dari **Execution Plane** (Desktop Agent Playwright yang berjalan lokal di komputer operator).

---

## 2. Fitur Utama
- **Autentikasi & RBAC Aman**: Bootstrap Super Admin perdana, Login/Logout/Ganti Password (`scrypt` + HMAC-SHA256 Bearer token), dan 3 peran (`super_admin`, `operator`, `viewer`) dengan proteksi anti-self-lockout Super Admin serta pencabutan akses instan saat akun dinonaktifkan.
- **Manajemen Kata Kunci & Wilayah Target**: Pengelolaan kata kunci properti/bisnis, sinonim kecamatan/daerah (`Pontianak`, `Kubu Raya`, dll.), serta usulan variasi kata kunci berbasis Gemini AI (`manual`, `approval`, `auto`).
- **Sistem Scoring Terstandar (40 / 35 / 25)**:
  - **40%** Isi Komentar (niat harga, DP/KPR, ketersediaan, survei, pembelian)
  - **35%** Bukti Wilayah Eksplisit
  - **25%** Kebaruan Waktu Komentar (`<= 10 hari` default)
  - **Ambang Hijau >= 70%**, sedangkan status `unknown` atau bukti lokasi kosong **tidak pernah** diberi skor positif palsu.
- **Control & Worker Execution**: Tombol operasional `START`, `PAUSE`, `RESUME`, `STOP`, dan `EMERGENCY_STOP`, antrean task atomik (`FOR UPDATE SKIP LOCKED`), checkpoint per video, heartbeat 15 detik, retry terbatas, log event task (`task_events`), serta pembatasan **1 worker aktif** (Lokal Desktop atau VPS).
- **Dashboard & CRM Prospek**: KPI ringkas, **Grafik Perkembangan Prospek & Komentar 7 Hari (WIB)**, **Distribusi Platform & Status Desktop Agent**, drawer detail riwayat komentar prospek, status tindak lanjut bilingual (`Baru (New)` hingga `Konversi (Converted)`), tautan manual lintas-platform, filter prospek hijau, dan ekspor CSV/XLSX aman anti-formula-injection.
- **Upload Bukti Publik Cloudinary**: Penyimpanan gambar/PDF bukti publik (`PNG`, `JPG`, `WEBP`, `PDF`, maks `5 MB`) dengan validasi magic bytes dan pemblokiran teks sensitif.
- **Isolasi Mode DEMO vs PRODUCTION**: Data contoh selalu ditandai `[DEMO]` (`is_demo = TRUE`) dan dilarang digabungkan dengan prospek aktual (`is_demo = FALSE`).

---

## 3. Arsitektur Sistem
1. **Website Control Plane (`React 19 + Tailwind CSS v4 + TypeScript`)**: Antarmuka operator/admin, grafik tren 7 hari, CRM, log aktivitas, dan pengaturan AI/Worker.
2. **Backend API & Task Queue (`Express + TypeScript`)**: Autentikasi, RBAC, validasi payload ketat, lease task atomik, AI scoring + cache 30 hari, ekspor CSV/XLSX, serta serving aset statis `dist/` pada production atau mode `SERVE_DIST=true`.
3. **Desktop Agent (`agent/worker.mjs` + Playwright Chromium)**: Berjalan lokal di Windows 10/11 (`headless: false`) dengan profil terisolasi (`agent/.browser-profile`), melakukan pencarian publik YouTube, ekstraksi komentar & timestamp jujur, lalu mengirim capture & checkpoint ke server.
4. **Platform Adapters Hybrid 4 Platform (`server/adapters/`)**:
   - **YouTube (`youtube`)**: YouTube Data API v3 resmi + oEmbed + Desktop Agent (`keyword_search`).
   - **Facebook (`facebook`)**: Mode Hybrid — Meta Graph API v22.0 resmi untuk Facebook Page terhubung OAuth + Webhook (`X-Hub-Signature-256`) + Hybrid Manual Capture.
   - **Instagram (`instagram`)**: Mode Hybrid — Instagram Graph API resmi untuk akun Business/Creator terhubung OAuth + Webhook + Hybrid Manual Capture.
   - **TikTok (`tiktok`)**: Mode Hybrid — TikTok Login Kit/Display API v2 OAuth (PKCE) + TikTok oEmbed publik + Webhook + Hybrid Manual Capture.
5. **Neon PostgreSQL & Cloudinary**: Persistensi transaksi fail-fast (tanpa fallback ke demo saat `DATABASE_URL` terisi), SSL terverifikasi, migrasi SQL terurut (`001`–`004`), serta enkripsi token OAuth (`AES-256-GCM`) dan penyimpanan bukti publik Cloudinary.

---

## 4. Teknologi yang Digunakan
- **Frontend**: React 19, Tailwind CSS v4, Lucide Icons, Motion, Vite 8 / `esbuild-wasm`
- **Backend**: Node.js, Express 4, `tsx`, TypeScript, `pg` (`node-postgres`), `exceljs`
- **AI & Storage**: `@google/genai` (`gemini-4-hydrogen`, `gemini-3.1-flash-lite`), Cloudinary SDK v2, Neon PostgreSQL
- **Desktop Automation & Testing**: Playwright Chromium (`agent/`), `node:test`, `node:assert/strict`

---

## 5. Persyaratan Sistem
- **Sistem Operasi**: Windows 10/11 (64-bit), macOS, atau Linux.
- **Versi Node.js Target Utama**: **Node.js 22 LTS** (`>=22.0.0 <23.0.0`) dan **npm >= 10.0.0**, selaras dengan `package.json`, `agent/package.json`, dan GitHub Actions CI.
  > **Catatan Runtime:** Gunakan **Node.js 22 LTS** resmi dari [nodejs.org](https://nodejs.org) atau `nvm-windows` sebagai target utama yang teruji. Apabila kebijakan Application Control Windows 11 memblokir file `.node`/`.exe` native pada dependensi build standar, gunakan jalur `npm run build:wasm` + `SERVE_DIST=true` (lihat Bagian 7B).
- **Memori (RAM)**: Minimum 4 GB (direkomendasikan 8 GB saat menjalankan Control Plane + Chromium Desktop Agent bersamaan). Untuk perangkat Windows dengan RAM 4 GB, jalankan perintah berikut di PowerShell sebelum build/dev:
  ```powershell
  $env:NODE_OPTIONS="--max-old-space-size=2048"
  ```

---

## 6. Variabel Environment & `.env.example`
Salin `.env.example` menjadi `.env` (jangan pernah commit `.env` atau menaruh secret di `VITE_*`):

| Variabel | Wajib | Fungsi | Lokasi Penggunaan |
|---|---|---|---|
| `NODE_ENV` | Wajib di Prod | Mode runtime (`development` / `production`) | `server.ts`, `server/security.ts` |
| `PORT` | Opsional | Port HTTP Express (default `3000`) | `server.ts` |
| `SERVE_DIST` | Opsional | Jika `true`, server langsung menyajikan `dist/` hasil `build:wasm` tanpa memuat binary native Vite | `server.ts` |
| `APP_AUTH_SECRET` | **Wajib di Prod** | Secret HMAC-SHA256 penandatangan token sesi (min 32 karakter acak kuat) | `server/security.ts` |
| `PLATFORM_TOKEN_ENCRYPTION_KEY` | Direkomendasikan di Prod | Kunci enkripsi AES-256-GCM token OAuth platform (min 32 karakter; fallback turunan `APP_AUTH_SECRET` bila kosong) | `server/security.ts` |
| `ADMIN_BOOTSTRAP_PASSCODE` | Opsional | Passcode opsional untuk bootstrap Super Admin perdana saat `users` kosong | `server/store.ts` |
| `DATABASE_URL` | Wajib di Prod | Connection string Neon PostgreSQL (`?sslmode=require`); kosong = Mode DEMO; bila terisi dan gagal konek -> fail-fast | `server.ts`, `server/store.ts` |
| `TEST_DATABASE_URL` | Opsional | URL PostgreSQL terpisah untuk menjalankan suite uji migrasi SQL (`001`–`004`) | `server/store.test.ts` |
| `GEMINI_API_KEY` | Direkomendasikan | Kunci API Google Gemini server-side; kosong = fallback aturan lokal | `server/geminiService.ts` |
| `GEMINI_MODEL` | Opsional | Model default server (`gemini-4-hydrogen` / `gemini-3.1-flash-lite`) | `server/geminiService.ts` |
| `YOUTUBE_API_KEY` | Opsional | Kunci resmi YouTube Data API v3 untuk pencarian & komentar dari server | `server/adapters/platformAdapter.ts` |
| `META_APP_ID`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN` | Opsional (untuk FB/IG OAuth) | Kredensial Meta App & verifikasi HMAC-SHA256 webhook Facebook/Instagram | `server/adapters/facebookAdapter.ts`, `server/app.ts` |
| `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` | Opsional (jika dipisah dari Meta) | Kredensial Meta App khusus Instagram Business/Creator (fallback ke `META_APP_*`) | `server/adapters/instagramAdapter.ts` |
| `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` | Opsional (untuk TikTok OAuth) | Kredensial TikTok Login Kit / Display API v2 + verifikasi webhook | `server/adapters/tiktokAdapter.ts` |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Opsional | Kredensial server Cloudinary untuk upload bukti publik | `server/cloudinaryService.ts` |
| `APP_URL` | Direkomendasikan di Prod | Domain HTTPS Control Plane untuk daftar origin CORS & URL callback OAuth | `server/app.ts` |
| `CONTROL_PLANE_URL`, `PAIRING_CODE`, `DEVICE_NAME` | Saat jalankan Agent | URL Control Plane, kode pairing sekali pakai, dan nama perangkat agent | `agent/worker.mjs` |

---

## 7. Instalasi Lokal (Windows & Linux/Mac) + Troubleshooting Windows 11

### A. Langkah Instalasi Standar (Clean Install dengan Node.js 22 LTS)
```powershell
# 1. Pastikan Node.js 22 LTS aktif
node -v

# 2. Salin konfigurasi environment
Copy-Item .env.example .env

# 3. Install dependensi bersih via npm (memakai package-lock.json)
npm ci
# (atau 'npm install' saat memperbarui dependensi)

# 4. Jalankan server development
npm run dev
```

### B. Troubleshooting Error Build Windows 11 (`Cannot find native binding` / `An Application Control policy has blocked this file`)
Pada sebagian perangkat Windows 11 dengan kebijakan **Application Control / Smart App Control**, sistem operasi dapat memblokir binary native `.node` / `.exe` tak bertanda tangan di dalam `node_modules` (misalnya `rolldown-binding.win32-x64-msvc.node`, `lightningcss.win32-x64-msvc.node`, `@tailwindcss/oxide-win32-x64-msvc.node`, atau `esbuild.exe`).

**JANGAN menonaktifkan Windows Smart App Control atau Windows Defender, dan JANGAN memakai `npm install --force` atau `--legacy-peer-deps`.** Gunakan salah satu dari dua jalur resmi aman berikut:

1. **Build Mode WASM Nol-Native-Binary (Lokal Windows 11):**
   Repositori ini menyediakan skrip [`scripts/build-wasm.mjs`](./scripts/build-wasm.mjs) yang mengompilasi CSS Tailwind v4 via pure JavaScript + membundel React/TypeScript via `esbuild-wasm` tanpa memuat satu pun file `.node` atau `.exe` native:
   ```powershell
   $env:NODE_OPTIONS="--max-old-space-size=2048"
   npm run build:wasm
   $env:SERVE_DIST="true"
   npm start
   ```
   Setelah `npm start`, buka `http://localhost:3000`. Mode `SERVE_DIST=true` tidak mengimpor Vite sehingga tidak memuat binary native Vite/Rolldown, sembari menyajikan folder `dist/` hasil `build:wasm` beserta seluruh endpoint API.
2. **Build di GitHub Actions Linux CI:**
   Workflow [`.github/workflows/ci-build.yml`](./.github/workflows/ci-build.yml) dikonfigurasi memakai Node.js 22 LTS + `npm ci` (`package-lock.json` dan `agent/package-lock.json`) untuk menjalankan `npm run lint`, `npm test`, `npm --prefix agent test`, `npm run build:wasm`, dan `npm run build` di runner `ubuntu-latest` serta mengunggah artefak `lead-hunter-dist` (`dist/`).

---

## 8. Panduan Build & Menjalankan Development vs Production

| Mode | Perintah | Keterangan |
|---|---|---|
| **Development** | `npm run dev` | Menjalankan server Express + Vite dev middleware di `http://localhost:3000` (bila Vite terblokir OS dan `dist/` tersedia, otomatis fallback ke `dist/`). |
| **Clean** | `npm run clean` | Menghapus `dist/` dan `server.js` secara aman dan kompatibel dengan Windows PowerShell/CMD. |
| **Standard Build** | `npm run build` | Build frontend produksi melalui Vite 8 (direkomendasikan di Linux CI / macOS / Windows tanpa blokir `.node`). |
| **WASM Safe Build (Windows 11)** | `npm run build:wasm` | Build frontend produksi tanpa binary native `.node`/`.exe` (`esbuild-wasm` + compiler CSS pure JS). |
| **Production Start** | `$env:NODE_ENV="production"; npm start` | Wajib menyetel `APP_AUTH_SECRET` (>= 32 karakter acak kuat), `DATABASE_URL`, dan folder `dist/` sudah terbuat. |

---

## 9. Panduan Setup Neon PostgreSQL & Migrasi SQL
1. Buat project database di [Neon](https://neon.tech) dan salin connection string berformat `postgresql://user:pass@ep-xxxx.aws.neon.tech/neondb?sslmode=require`.
2. Tempel ke variabel `DATABASE_URL` pada `.env`.
3. Jalankan `npm run dev` atau `npm start`. Server otomatis mengeksekusi file migrasi berurutan dalam transaksi (`migrations/001_initial_schema.sql` sampai `004_platform_integrations.sql`) serta mencatat versinya di tabel `schema_migrations`.
4. **Fail-Fast & Isolasi Data**: Jika `DATABASE_URL` diisi tetapi koneksi gagal/invalid, server langsung gagal start dengan pesan tersensor (tidak pernah diam-diam fallback ke `demo_memory`). Seluruh capture aktual & manual disimpan dengan `is_demo = FALSE`.

### 9B. Panduan Setup OAuth & Webhook 4 Platform (Meta / Instagram / TikTok)
Daftarkan **OAuth Redirect URI** berikut pada Meta Developer Console (Facebook Login & Instagram) dan TikTok Developer Portal sesuai URL runtime Anda:

- **Development URL**:
  - Facebook: `https://ais-dev-fnmtfrhvp2sy6v4ho2j53e-1005502593355.asia-east1.run.app/api/integrations/facebook/oauth/callback`
  - Instagram: `https://ais-dev-fnmtfrhvp2sy6v4ho2j53e-1005502593355.asia-east1.run.app/api/integrations/instagram/oauth/callback`
  - TikTok: `https://ais-dev-fnmtfrhvp2sy6v4ho2j53e-1005502593355.asia-east1.run.app/api/integrations/tiktok/oauth/callback`
- **Shared / Preview URL**:
  - Facebook: `https://ais-pre-fnmtfrhvp2sy6v4ho2j53e-1005502593355.asia-east1.run.app/api/integrations/facebook/oauth/callback`
  - Instagram: `https://ais-pre-fnmtfrhvp2sy6v4ho2j53e-1005502593355.asia-east1.run.app/api/integrations/instagram/oauth/callback`
  - TikTok: `https://ais-pre-fnmtfrhvp2sy6v4ho2j53e-1005502593355.asia-east1.run.app/api/integrations/tiktok/oauth/callback`
- **Endpoint Webhook** (`POST` terverifikasi HMAC + `GET` challenge Meta):
  - `/api/webhooks/facebook`, `/api/webhooks/instagram`, `/api/webhooks/tiktok`

Jika Anda belum memiliki Facebook Page, akun Instagram Business/Creator, atau aplikasi TikTok Developer, gunakan menu **Integrasi Platform → Hybrid Manual Capture & Pratinjau URL Publik** untuk memvalidasi URL dan menilai komentar publik secara sah dengan persetujuan operator.

---

## 10. Panduan Setup Gemini API
1. Buat API key di Google AI Studio dan setel ke `GEMINI_API_KEY` pada `.env` server (jangan pernah menaruhnya di `VITE_*`).
2. Model terdukung yang divalidasi server:
   - `gemini-4-hydrogen` (default seimbang & akurat)
   - `gemini-3.1-flash-lite` (hemat biaya untuk volume tinggi)
3. **Cache & Batas Biaya**: Hasil analisis di-hash (`SHA-256`) dan disimpan di cache selama **30 hari** (`ai_analysis_cache`) sambil mengkalibrasi ulang komponen waktu saat cache hit. Bila `estimatedSpendIdr` menyentuh batas harian/bulanan (default `Rp100.000/bulan`), sistem otomatis beralih ke fallback aturan lokal berbiaya `Rp0`.

---

## 11. Panduan Setup Cloudinary Upload Bukti Publik
1. Daftar akun Cloudinary dan salin `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, dan `CLOUDINARY_API_SECRET` ke `.env`.
2. Endpoint `POST /api/evidence/upload` hanya menerima gambar (`PNG`, `JPG`, `WEBP`) dan `PDF` hingga `5 MB`, memvalidasi magic bytes file secara langsung di server, serta menolak keterangan yang mengandung kata sandi, cookie, atau token otorisasi.
3. Jika kredensial Cloudinary kosong, endpoint merespons `HTTP 503` secara transparan tanpa berpura-pura berhasil.

---

## 12. Panduan Setup & Menjalankan Desktop Agent Playwright di Windows
Ikuti panduan langkah demi langkah lengkap di [`agent/README_WINDOWS.md`](./agent/README_WINDOWS.md). Ringkasnya:
```powershell
cd agent
npm install
npx playwright install chromium
$env:CONTROL_PLANE_URL="http://localhost:3000"
$env:PAIRING_CODE="PAIR-XXXX-XXXX"
npm start
```
Kredensial perangkat (`deviceToken`) disimpan lokal di `agent/.agent-device.json` (masuk `.gitignore`).

---

## 13. Panduan Pengujian
```powershell
# 1. Typecheck TypeScript seluruh workspace
npm run lint

# 2. Jalankan suite unit & integrasi Control Plane + Scoring + Agent (28 tests)
npm test

# 3. Jalankan unit test khusus folder agent/
npm --prefix agent test

# 4. Uji koneksi & migrasi PostgreSQL pada database uji terpisah
$env:TEST_DATABASE_URL="postgresql://user:pass@host/db_uji?sslmode=require"
npm test

# 5. Validasi sintaks JS & build WASM
node --check agent/worker.mjs
node --check scripts/build-wasm.mjs
npm run build:wasm
```

---

## 14. Kebijakan Keamanan, Privasi, & Kepatuhan Platform
- **Dilarang Bypass Proteksi Platform**: Desktop Agent berhenti aman (`MANUAL_ACTION_REQUIRED`) apabila muncul CAPTCHA, persetujuan cookie/consent, atau layar login wajib.
- **Login Media Sosial Manual**: Pengguna login secara manual di browser Desktop Agent (`agent/.browser-profile`). Aplikasi **tidak pernah** menyimpan password akun media sosial atau cookie sesi platform di Neon PostgreSQL.
- **Tanpa Otomatisasi Interaksi**: Sistem hanya membaca komentar & metadata publik; tidak ada fitur auto-comment, auto-DM, auto-like, maupun auto-follow.
- **Keamanan API**: Parameterized SQL (`pg`), sanitasi sel CSV terhadap formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`), rate limiting auth & mutasi, pembatasan origin CORS, validasi tipe & rentang seluruh `PATCH`/`PUT`, serta pemisahan tegas data `DEMO` dan `AKTUAL`.

---

## 15. Daftar Masalah yang Diketahui / Belum Diverifikasi Penuh
1. **Eksekusi Fisik Windows 11 & GUI Desktop Agent**: Di dalam kontainer Linux headless tempat pengembangan berlangsung, perilaku kebijakan Application Control Windows 11 maupun jendela GUI Playwright (`headless: false`) belum dieksekusi langsung pada mesin Windows fisik. Untuk memastikan `npm run lint` juga bebas binary native di Windows x64, kompiler **TypeScript 5.9.3** (pure JavaScript tanpa paket platform `@typescript/typescript-win32-x64`) digunakan bersama jalur build `npm run build:wasm`.
2. **Eksekusi GitHub Actions di Runner Cloud GitHub**: File workflow `.github/workflows/ci-build.yml` belum dijalankan langsung di server GitHub Actions (baru divalidasi secara lokal dengan perintah yang setara).
3. **Database Neon Eksternal Live (`TEST_DATABASE_URL`)**: Pengujian migrasi SQL terisolasi ke PostgreSQL eksternal dilewati secara jujur (`SKIP`) saat `TEST_DATABASE_URL` belum disetel di lingkungan uji.
4. **Live Scraping YouTube DOM di Browser Desktop Agent**: Alur ekstraksi DOM telah diuji melalui unit test helper dan integrasi API ingest backend, namun belum dijalankan langsung terhadap halaman live YouTube di luar kontainer.
