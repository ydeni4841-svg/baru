# AI Social Media Lead Hunter — Audit & Rencana Implementasi Awal

Dokumen ini menyajikan hasil audit repositori dan lingkungan saat ini, analisis konflik spesifikasi terhadap aturan kepatuhan blueprint, rekomendasi stack final beserta estimasi biaya, rancangan ERD dan skema migrasi awal Neon PostgreSQL, arsitektur komponen dan kontrak API, wireframe halaman utama, serta rencana fase implementasi beserta kriteria penerimaan.

---

## User Review & Critical Decisions

> [!WARNING]
> **Konflik Spesifikasi Ditemukan (Klarifikasi Q1 vs. Aturan Utama Blueprint #1, #2, #3, #6, dan H)**
>
> Pada sesi klarifikasi, Anda memilih: *"Integrasikan semua melalui browser link publik tanpa api"*. Namun, **Master Blueprint** menetapkan batasan wajib berikut:
> 1. **Aturan #2 & #6**: Jangan mengklaim platform dapat diakses sebelum memvalidasi API resmi, izin, kuota, dan ketentuan terkini; mulai dengan **satu platform yang telah lolos validasi akses** dan sediakan antarmuka adapter modular untuk platform berikutnya.
> 2. **Aturan #3 & §3**: Sistem hanya boleh mengakses data publik melalui sumber yang diizinkan, **dilarang** mengakali login, CAPTCHA, rate limit, private account, paywall, atau mekanisme anti-bot.
> 3. **Aturan H**: Jika data komentar publik atau pengurutan terbaru pada suatu platform tidak tersedia secara sah tanpa bypass, sistem wajib menandainya sebagai `NOT_SUPPORTED` atau `UNAVAILABLE` beserta alasannya—bukan membuat workaround.
>
> **Temuan Validasi Teknis Platform Saat Ini:**
> - **YouTube**: Mendukung akses publik yang sah via **YouTube Data API v3** (kuota gratis `10.000 unit/hari`, `commentThreads.list` = `1 unit` untuk hingga 100 komentar + timestamp terverifikasi) maupun tautan video publik.
> - **TikTok**: TikTok Research API hanya untuk peneliti akademik/non-profit (penggunaan komersial dilarang); halaman web publik dilindungi login wall dan anti-bot terhadap pembacaan komentar massal.
> - **Instagram & Facebook**: Legacy Basic Display API sudah dihentikan; Meta Graph API hanya mengizinkan pembacaan komentar pada akun Bisnis/Kreator milik sendiri atau membutuhkan *Meta App Review* & verifikasi bisnis untuk *Public Content Access*. Membaca komentar publik lintas akun tanpa login via browser otomatis terhalang login wall dan batasan ToS.
>
> **Solusi yang Diusulkan untuk Persetujuan Anda:**
> Kita membangun **antarmuka Adapter Modular** yang mendukung mode **Public Link Browser Inspection (via Desktop Agent dengan login manual oleh pengguna tanpa bypass)** DAN jalur **API Resmi** per platform, namun pada tahap awal (Fase 3) kita **memvalidasi satu platform terlebih dahulu (YouTube)** sebagai adapter aktif yang teruji penuh, sementara adapter TikTok/Instagram/Facebook dipasang sebagai modul berstatus `UNAVAILABLE` / `MANUAL_SESSION_ONLY` (menampilkan alasan batasan platform secara transparan dan hanya bekerja pada halaman yang dibuka/diizinkan secara sah oleh pengguna di Desktop Agent).

> [!IMPORTANT]
> **Ringkasan Keputusan Terkonfirmasi & Kebutuhan Secret Lingkungan**
> - **Database Utama**: Neon PostgreSQL eksternal via `DATABASE_URL` (server-side only). Hingga `DATABASE_URL` diisi di panel Secrets, migrasi SQL tetap disiapkan lengkap dan pratinjau UI hanya menampilkan status koneksi atau data contoh berlabel eksplisit **`DEMO`**.
> - **Desktop Agent**: Paket worker lokal **Node.js + Playwright + Chromium** yang berjalan di komputer pengguna beserta panduan instalasi Windows.
> - **Notifikasi & Ekspor**: Notifikasi in-app di dashboard + ekspor **CSV** dan **XLSX**.

---

## 1. Audit Repositori & Lingkungan

### 1.1 Hasil Audit Workspace Saat Ini
Pemeriksaan langsung terhadap seluruh struktur dan dependensi proyek menghasilkan temuan berikut:

| Komponen Audit | Kondisi Saat Ini | Kesenjangan Terhadap Blueprint |
| :--- | :--- | :--- |
| **Frontend Runtime** | React `19.0.1`, Vite `8.3.0`, Tailwind CSS `v4.3.3`, `lucide-react`, `motion` | Belum ada layout dashboard, navigasi 12 menu, tabel prospek, kontrol worker, maupun tema Modern Premium (`App.tsx` masih kosong). |
| **Backend Server** | `express` `4.21.2` dan `dotenv` `17.2.3` terpasang di `package.json`, tetapi belum ada entry point server (`server.ts`) | Perlu `server.ts` (Express + `vite.middlewares` untuk dev, script `"dev": "tsx server.ts"` dan `"start": "node server.ts"` untuk produksi). |
| **Database & Migrasi** | Belum ada driver PostgreSQL (`pg`), skema tabel, maupun runner migrasi | Perlu driver `pg` (parameterized SQL), skrip migrasi `001_initial_schema.sql`, serta `DATABASE_URL` di `.env.example`. |
| **AI SDK (`@google/genai`)** | Versi terpasang `^2.4.0` | Untuk model aktif `gemini-4-hydrogen` + `ThinkingLevel` + `responseSchema`, SDK perlu diperbarui ke `>= 2.29.1` saat fase fondasi/AI. |
| **Metadata & HTML** | `metadata.json` masih kosong (`name: ""`); `index.html` memakai judul placeholder; `.gitignore` sudah mengabaikan `.env*` dan mengizinkan `!.env.example` | Perlu penamaan aplikasi pada Turn implementasi pertama dan sinkronisasi `<title>` / meta tag dengan `metadata.json`. |
| **Keamanan & Ekspor** | Belum ada autentikasi Super Admin, RBAC, pairing worker, Cloudinary SDK, maupun generator XLSX/CSV | Perlu ditambahkan bertahap sesuai fase tanpa menaruh secret di frontend atau Git. |

### 1.2 Gambaran Produk & Tujuan Utama
- **Apa yang Dibangun**: Sistem kendali (*Control Plane* web dashboard + backend API) dan mesin eksekusi (*Execution Plane* Desktop Agent lokal berbasis Playwright/Chromium) untuk mencari konten publik relevan, mengekstrak komentar dalam jendela waktu default 10 hari, menilai indikasi minat beli melalui Gemini AI (bobot isi 40%, wilayah 35%, kebaruan waktu 25%, ambang hijau `>= 70%`), mengelompokkan komentar ke profil prospek tanpa penggabungan identitas palsu, dan menyajikan alur kerja CRM ringan.
- **Target Pengguna**: Super Admin dan tim sales/marketing (sasaran awal: calon pembeli rumah/KPR di Pontianak dan sekitarnya, namun kategori produk dan wilayah bersifat generik dan dapat diubah melalui menu pengaturan).

---

## 2. Pengalaman Pengguna, Desain Visual & Wireframe Halaman Utama

### 2.1 Identitas Visual (Modern Premium)
- **Arah Estetika**: Konsol intelijen eksekutif bernuansa tenang, kontras tinggi, dan bebas klise SaaS generik (tanpa gradien neon, tanpa dekorasi titik berkedip palsu, tanpa kotak pil/badge bertumpuk pada metadata statis).
- **Palet Warna (60-30-10 & Dual-Theme Light/Dark)**:
  - **Mode Siang (Default)**: Kanvas netral abu-abu muda (`#F8FAFC`), permukaan kartu putih bersih (`#FFFFFF`) dengan garis tepi tipis `1px` (`#E2E8F0`), teks utama navy gelap (`#0F172A`), teks sekunder slate (`#475569`).
  - **Mode Malam / Panel Navigasi**: Navy elegan (`#0B1120` / `#111827`) dengan kompensasi kontras teks yang nyaman dibaca.
  - **Aksen Champagne Gold**: `#C9A96E` / `#B49252` digunakan secara hemat (`<= 10%`) untuk tombol aksi utama, indikator menu aktif, dan fokus kontrol.
  - **Aturan Ketat Warna Hijau**: Hijau (`#16A34A` / latar `#DCFCE7` + teks `#15803D`) **hanya** digunakan untuk skor kecocokan yang memenuhi ambang `>= 70%` beserta label tekstual (`Sangat potensial` / `Potensial`), tidak pernah dipakai untuk status umum atau skor `< 70%`. Skor `< 70%` memakai warna netral/amber tanpa hijau, dan `Tidak cukup data` memakai abu-abu netral.
- **Tipografi & Disiplin Angka**:
  - Display & Navigasi: `Plus Jakarta Sans` (600–700).
  - Isi & Tabel Padat: `DM Sans` (400–500).
  - Angka Skor, Timestamp (`Asia/Jakarta`), ID Tugas, dan Biaya Token: `JetBrains Mono` dengan `font-variant-numeric: tabular-nums`.
  - Metadata dalam daftar menggunakan teks polos dengan pemisah tipografis (`·` atau `/`), bukan kotak pil.

### 2.2 Wireframe Halaman Utama Dashboard (Desktop 1440px)

```text
+--------------------+-------------------------------------------------------------------------+
| SIDEBAR (252px)    | TOP BAR: Breadcrumbs / Worker Live Status / Emergency Stop (Selalu Ada) |
| Navy (#0B1120)     +-------------------------------------------------------------------------+
|                    | Dashboard > Ringkasan          Worker: [ONLINE · Lokal]  [EMERGENCY STOP]|
| [Lead Hunter]      +-------------------------------------------------------------------------+
|                    | KONTROL BOT CEPAT & BATAS ANGGARAN                                      |
| 01. Dashboard  [*] | [Start]  [Pause]  [Resume]  [Stop]   | Estimasi AI Bulan Ini:         |
| 02. Browser/Worker | Checkpoint: Video #14 · Lease: 04m12s  | Rp 24.500 / Cap Rp 100.000      |
| 03. Data Prospek   +-------------------------------------------------------------------------+
| 04. Data Komentar  | RINGKASAN METRIK AKTUAL (Dari Neon PostgreSQL - Tanpa Angka Statis)      |
| 05. Data Video     | +----------------+ +----------------+ +----------------+ +------------+ |
| 06. Kata Kunci     | | Total Prospek  | | Skor >= 70%    | | Komentar Masuk | | Video Lolos| |
| 07. Wilayah Target | | 128            | | 34  [HIJAU]    | | 1.420          | | 46         | |
| 08. Platform       | +----------------+ +----------------+ +----------------+ +------------+ |
| 09. AI Settings    | | Task Gagal: 2  | | Cache Hit: 62% | | Kuota Platform | | Antrean: 8 | |
| 10. Jadwal & Batas +------------------+------------------+------------------+------------+ |
| 11. Analitik/Ekspor+--------------------------------------+----------------------------------+
| 12. Pengguna/Role  | AKTIVITAS WORKER & NOTIFIKASI        | TREN & DISTRIBUSI INTENT         |
| 13. Log Sistem     | - Lead baru skor 84 (Pontianak Kota) | - DP/Pembiayaan  38%             |
|                    | - YouTube Adapter: 42 komentar baru  | - Lokasi         29%             |
|                    | - TikTok Adapter: UNAVAILABLE (ToS)  | - Harga          21%             |
+--------------------+--------------------------------------+----------------------------------+
| PROSPEK PRIORITAS TERBARU (Pencarian, Filter Platform/Skor/Status, Sortir, Ekspor CSV/XLSX)  |
| Akun Publik   | Platform | Komentar Terakhir         | Wilayah   | Skor    | Status        |
|---------------+----------+---------------------------+-----------+---------+---------------|
| @budi_ptk     | YouTube  | "DP rumah subsidi brp?"   | Pontianak | 84 [H]  | Baru          |
| @sari_kubu    | YouTube  | "Lokasi dekat Sungai Raya"| Kubu Raya | 74 [H]  | Ditinjau      |
| @andi_99      | YouTube  | "Bagus desainnya min"     | Unknown   | 42      | Perlu Review  |
| @anon_user    | YouTube  | "Info?"                   | Unknown   | N/A [A] | Belum Dinilai |
+----------------------------------------------------------------------------------------------+
[Keterangan: [H] = Penanda Hijau (>=70%) + Label Teks; [A] = Abu-abu (Tidak cukup data)]
```

---

## 3. Rekomendasi Stack Final, Alasan & Estimasi Biaya

### 3.1 Stack Teknologi Final
1. **Frontend**: React 19 + Vite + Tailwind CSS v4 (sudah terpasang; cepat, modular, mendukung tema ganda navy/abu-abu muda dan tabel padat berkinerja tinggi).
2. **Backend API & Scheduler**: Express (`server.ts` TypeScript) + Antrean Tugas berbasis PostgreSQL (`FOR UPDATE SKIP LOCKED` + lease berbasis waktu). *Alasan*: Menghilangkan biaya dan kompleksitas layanan Redis/BullMQ tambahan pada tahap MVP sambil menjamin tidak ada dua worker mengambil task yang sama.
3. **Database**: Neon PostgreSQL eksternal via `pg` (node-postgres) dengan parameterized query, penyimpanan waktu UTC (konversi tampilan `Asia/Jakarta`), dan migrasi SQL terversi.
4. **Desktop Agent (Execution Plane)**: Paket worker **Node.js + Playwright + Chromium** (berjalan lokal di Windows pengguna, berkomunikasi via HTTPS Polling/SSE + Bearer Device Token). *Alasan*: Menghindari biaya sewa VPS browser 24 jam pada tahap awal, dan memungkinkan login manual langsung oleh pengguna di jendela browser khusus tanpa menyimpan cookie/password di Neon. (Opsi packaging Electron/Tauri `.exe` disiapkan di tahap lanjutan setelah skrip worker stabil).
5. **AI & Scoring**: `@google/genai` (server-side only) memakai `gemini-4-hydrogen` dengan `ThinkingLevel.LOW` dan `responseSchema` JSON tervalidasi, dikombinasikan dengan pre-filter aturan lokal, *prompt/response caching* berbasis hash di Neon, serta budget cap harian & bulanan.
6. **Penyimpanan Media**: Cloudinary SDK (opsional & hanya untuk aset bukti terpilih yang diizinkan, bukan re-upload video pihak ketiga).
7. **Ekspor & Notifikasi**: Library `exceljs` / `xlsx` untuk XLSX + generator CSV aman (proteksi formula injection) + notifikasi in-app persisten di Neon.

### 3.2 Estimasi Biaya Operasional Awal (Target ~Rp100.000/Bulan)

| Komponen | Paket / Strategi | Estimasi Biaya / Bulan | Kontrol Batas Biaya |
| :--- | :--- | :--- | :--- |
| **Neon PostgreSQL** | Free Tier (1 GB storage, 100 CU-hours/bln, auto-suspend 5 mnt idle) | **Rp 0** | Retensi log berkala & monitor batas 1 GB / 100 CU-hours di dashboard. |
| **Desktop Agent** | Berjalan di laptop/PC Windows lokal | **Rp 0** | Tidak menyewa VPS browser di fase awal. |
| **Adapter Pertama (YouTube)** | YouTube Data API v3 (10.000 unit/hari gratis) + Playwright publik | **Rp 0** | Pembatasan jumlah video/halaman per siklus di menu *Jadwal & Batas*. |
| **Gemini API (`gemini-4-hydrogen`)** | Pay-as-you-go / kuota dengan pre-filter kata kunci lokal + cache hash | **Rp 40.000 – Rp 90.000** | Hard budget cap harian & bulanan di server; fallback ke rule-based jika cap tercapai. |
| **Cloudinary** | Free Plan (25 kredit/bln = 25 GB storage/bandwidth gabungan) | **Rp 0** | Hanya unggah aset terpilih; tidak menyimpan video pihak ketiga. |
| **Hosting Control Plane** | Cloud Run / AI Studio / tier gratis | **Rp 0 – Rp 10.000** | Arsitektur ringan satu proses Node.js. |
| **TOTAL ESTIMASI** | | **~Rp 40.000 – Rp 100.000 / bulan** | *Catatan: Nilai kurs & tarif API dapat berubah; dashboard pemakaian wajib memantau token aktual.* |

---

## 4. Arsitektur Sistem, ERD, Migrasi SQL & Kontrak API

### 4.1 Diagram Arsitektur & Aliran Data

```text
+--------------------------------------------------------------------------------------+
| CONTROL PLANE (Website Dashboard + Backend API - Express + Vite/React)               |
|                                                                                      |
|  [Admin UI] ---> [Auth/RBAC & CSRF] ---> [REST API & SSE] ---> [Task Queue / Lease]  |
|                                                |                      |              |
|                                                v                      v              |
|                                    [Gemini Service + Cache]    [Neon PostgreSQL]     |
|                                    (JSON Schema + Cap Guard)   (19 Core Tables)      |
|                                                |                                     |
|                                                v                                     |
|                                    [Lead Scoring 40/35/25 & Dedup]                   |
+------------------------------------------------+-------------------------------------+
                                                 ^  HTTPS + Device Bearer Token
                                                 |  (Heartbeat, Lease, Checkpoint, Results)
+------------------------------------------------+-------------------------------------+
| EXECUTION PLANE (Desktop Agent Lokal Windows / Mode VPS Terpisah)                    |
|                                                                                      |
|  [Worker Agent] ---> [Platform Adapter Interface]                                    |
|                             |                                                        |
|            +----------------+----------------+------------------+                    |
|            v                                 v                  v                    |
|   [YouTube Adapter]               [Browser Public Link]   [Other Adapters]           |
|   (API v3 + Public URL)           (Playwright Manual/     (Status: UNAVAILABLE /     |
|                                    Lawful Public Read)     NOT_SUPPORTED jika diblok)|
+--------------------------------------------------------------------------------------+
```

**Perlindungan Keamanan Inti (Diterapkan di Semua Fase):**
- Semua secret (`DATABASE_URL`, `GEMINI_API_KEY`, `APP_AUTH_SECRET`, `WORKER_PAIRING_SECRET`, Cloudinary keys) hanya berada di `process.env` server dan tidak pernah dikirim ke browser frontend atau Git.
- Autentikasi dashboard memakai hash kata sandi `scrypt` di server (mendukung `ADMIN_BOOTSTRAP_PASSCODE` atau formulir klaim Super Admin sekali pakai saat database masih kosong) dengan token sesi terverifikasi di server dan audit log untuk setiap mutasi.
- Seluruh kueri Neon PostgreSQL menggunakan *parameterized queries* (`$1, $2, ...`), validasi skema input ketat, validasi URL (`http:`/`https:` dengan allowlist host platform untuk mencegah SSRF), serta isolasi teks komentar sebagai data tidak tepercaya saat dikirim ke Gemini.

### 4.2 Entity Relationship Diagram (ERD) Neon PostgreSQL

```text
USERS ──< AUDIT_LOGS
  │
  ├──< KEYWORDS ──< KEYWORD_SUGGESTIONS
  │       │
  │       └──< SEARCH_RUNS >── TARGET_LOCATIONS
  │               │
  │               v
  │           CONTENTS >── PLATFORMS ──< SOCIAL_ACCOUNTS
  │               │                            │
  │               v                            v
  └──────────< COMMENTS >────────────── LEAD_IDENTITIES >── LEAD_PROFILES
                  │                                               │
                  v                                               v
              ANALYSES                                       LEAD_SCORES

WORKERS ──< BOT_TASKS ──< TASK_EVENTS
USERS ──< NOTIFICATIONS
BOT_SETTINGS (key-value konfigurasi bobot, batas biaya, jadwal)
AI_ANALYSIS_CACHE (hash teks + konteks + versi prompt/model -> respons tervalidasi)
```

### 4.3 Rancangan Skema & Migrasi SQL Awal (`001_initial_schema.sql`)
Semua tabel menggunakan UUID (`gen_random_uuid()`) sebagai primary key internal, menyimpan timestamp dalam `TIMESTAMPTZ` (UTC), dan menerapkan *unique constraint* serta indeks sesuai blueprint:
- **Identitas & Konfigurasi**: `users` (`email` unik, `password_hash`, `role`, `status`), `platforms` (`code` unik, `display_name`, `adapter_key`, `enabled`, `capability_json`), `keywords` (`phrase`, `category`, `priority`, `approval_mode`, `active`, `created_by` -> `users.id ON DELETE SET NULL`), `keyword_suggestions` (`keyword_id ON DELETE CASCADE`, `suggested_phrase`, `rationale`, `status`, `model_version`), `target_locations` (`name`, `region_code`, `synonyms_json`, `active`), `bot_settings` (`setting_key` unik, `setting_value_json`, `updated_by`).
- **Pencarian, Konten & Komentar**: `search_runs` (`platform_id`, `keyword_id`, `location_id`, `status`, `started_at`, `finished_at`), `contents` (`platform_id`, `external_id`, `url`, `title`, `caption`, `published_at`, `relevance_status`, `relevance_reason`, `last_seen_at`, `UNIQUE(platform_id, external_id)`), `social_accounts` (`platform_id`, `external_id`, `display_name`, `profile_url`, `public_metadata_json`, `UNIQUE(platform_id, external_id)`), `comments` (`platform_id`, `external_id`, `content_id ON DELETE CASCADE`, `social_account_id ON DELETE SET NULL`, `lead_profile_id ON DELETE SET NULL`, `text`, `published_at`, `captured_at`, `capture_status`, `UNIQUE(platform_id, external_id)`).
- **Prospek & Penilaian AI**: `lead_profiles` (`display_label`, `lifecycle_status`, `first_seen_at`, `last_seen_at`, `admin_notes`), `lead_identities` (`lead_profile_id ON DELETE CASCADE`, `social_account_id ON DELETE CASCADE`, `match_method`, `confidence`, `reviewed_by`, `UNIQUE(lead_profile_id, social_account_id)`), `analyses` (`comment_id ON DELETE CASCADE`, `intent`, `component_scores_json`, `total_score`, `confidence`, `location_evidence`, `rationale`, `needs_human_review`, `model_version`, `prompt_version`), `lead_scores` (`lead_profile_id ON DELETE CASCADE`, `score`, `threshold`, `scoring_version`, `calculated_at`), `ai_analysis_cache` (`cache_hash` unik, `response_json`, `token_usage_json`, `created_at`).
- **Worker, Antrean & Audit**: `workers` (`device_name`, `mode`, `status`, `device_token_hash`, `last_heartbeat_at`, `agent_version`, `revoked_at`), `worker_pairings` (`code_hash` unik, `expires_at`, `used_at`, `created_by`), `bot_tasks` (`correlation_id`, `task_type`, `payload_json`, `checkpoint_json`, `status`, `lease_owner`, `lease_expires_at`, `retry_count`, `error_code`), `task_events` (`task_id ON DELETE CASCADE`, `event_type`, `message`, `metadata_json`, `created_at`), `notifications` (`user_id ON DELETE CASCADE`, `channel`, `title`, `body`, `status`), `audit_logs` (`user_id ON DELETE SET NULL`, `action`, `entity_type`, `entity_id`, `metadata_json`, `created_at`).
- **Indeks Wajib**: `comments(published_at)`, `comments(content_id)`, `comments(lead_profile_id)`, `analyses(total_score)`, `lead_profiles(lifecycle_status)`, `bot_tasks(status, lease_expires_at)`, `audit_logs(created_at)`.
- **Kebijakan Nol-Kredensial Platform**: Tidak ada kolom cookie, session storage, atau password media sosial di seluruh tabel Neon.

### 4.4 Arsitektur Modul & Kontrak API Utama

**Pembagian Modul Sistem:**
1. **Modul Control Plane Web**: Navigasi 13 menu, komponen tabel terstandar (pencarian, filter, sortir, paginasi, ekspor), panel kontrol worker & Emergency Stop, tampilan skor & bukti sumber.
2. **Modul Backend API & Auth**: Server Express, validasi request, RBAC Super Admin/Operator, sesi autentikasi, audit logging otomatis.
3. **Modul Task Queue & Lease**: Scheduler pembuat `bot_tasks`, mekanisme *atomic lease* PostgreSQL, `Start / Pause / Resume / Stop / Emergency Stop`, rekonsiliasi task macet saat lease kedaluwarsa atau perpindahan mode Lokal ↔ VPS.
4. **Modul Platform Adapter**: Antarmuka standar (`searchPublicContent`, `inspectPublicUrl`, `fetchAccessibleComments`, `getCapabilities`) sehingga adapter baru dapat ditambah tanpa mengubah inti aplikasi.
5. **Modul AI & Scoring**: Klien Gemini server-side (`@google/genai`), hash caching, validasi JSON + 1x repair terkontrol, kalkulator skor deterministik `(content × 0,40) + (location × 0,35) + (recency × 0,25)`, penanganan `unknown` & jendela 10 hari.
6. **Modul Desktop Agent**: Skrip worker Node.js + Playwright yang dijalankan di Windows, mendaftar dengan pairing code sekali pakai, mengirim heartbeat berkala, membuka browser non-headless agar pengguna login sendiri bila perlu, serta mengirim event/hasil terstruktur.

**Kontrak API Inti:**

| Domain | Endpoint & Metode | Fungsi & Validasi Utama |
| :--- | :--- | :--- |
| **Auth & Users** | `POST /api/auth/bootstrap`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `GET/POST/PATCH /api/users` | Klaim Super Admin perdana / login `scrypt`, RBAC, tidak ada credential default statis. |
| **Dashboard** | `GET /api/dashboard/summary` | Metrik agregat aktual dari Neon + pemakaian budget AI vs cap bulanan. |
| **Kata Kunci & Wilayah** | `GET/POST/PATCH/DELETE /api/keywords`, `POST /api/keywords/:id/suggest`, `POST /api/keywords/suggestions/:id/decision`, `GET/POST/PATCH/DELETE /api/locations` | CRUD kata kunci & sinonim wilayah; usulan AI menghormati mode `manual` / `approval` / `auto`. |
| **Platform & Pengaturan** | `GET/PATCH /api/platforms`, `GET/PUT /api/settings` | Status kapabilitas adapter (`AVAILABLE` / `UNAVAILABLE` / `NOT_SUPPORTED`), bobot skor, ambang 70%, cap biaya, jendela hari. |
| **Worker & Kontrol Bot** | `POST /api/workers/pair-code`, `POST /api/workers/register`, `POST /api/workers/heartbeat`, `POST /api/workers/revoke`, `POST /api/bot/control` (`START`/`PAUSE`/`RESUME`/`STOP`/`EMERGENCY_STOP`) | Pairing sekali pakai, token perangkat dapat dicabut, lease lock, dan rekonsiliasi task `interrupted`. |
| **Antrean Task** | `POST /api/tasks/lease`, `POST /api/tasks/:id/events`, `POST /api/tasks/:id/checkpoint`, `POST /api/tasks/:id/complete` | Hanya worker ber-lease aktif yang boleh menulis checkpoint dan hasil konten/komentar. |
| **Konten, Komentar & Prospek** | `GET /api/contents`, `GET /api/comments`, `GET/PATCH /api/leads`, `POST /api/leads/:id/link-identity`, `GET /api/leads/export?format=csv\|xlsx` | Filter, sortir, paginasi, catatan admin, status CRM, pemetaan identitas manual, ekspor CSV/XLSX. |
| **AI, Notifikasi & Log** | `POST /api/ai/analyze-comment`, `GET/PATCH /api/notifications`, `GET /api/audit-logs` | Analisis JSON tervalidasi + cache hit + audit setiap aksi sistem. |

---

## 5. Rencana Fase Implementasi & Acceptance Criteria

Pengerjaan dilakukan bertahap dan **berhenti setiap akhir fase** untuk menjalankan unit/integration test serta melaporkan perubahan, hasil uji, dan risiko sebelum lanjut ke fase berikutnya:

1. **Fase 0 — Validasi Kelayakan & Desain Awal** *(Saat Ini — Menunggu Persetujuan)*
   - *Acceptance Criteria*: Audit repo selesai, konflik platform tercatat dan disetujui, skema ERD & kontrak API disetujui.
2. **Fase 1 — Fondasi Website, Auth, RBAC & Neon Schema**
   - *Ruang Lingkup*: Upgrade `@google/genai`, setup `server.ts` + `.env.example`, runner migrasi `001_initial_schema.sql`, autentikasi Super Admin (`scrypt` + bootstrap), kerangka UI Modern Premium (13 menu navigasi + dashboard metrik nyata + mode DEMO berlabel), CRUD Kata Kunci, Wilayah Target, AI Settings, Jadwal & Batas, Audit Log.
   - *Acceptance Criteria*: Build & lint bersih; Super Admin bisa login dan CRUD kata kunci/wilayah; migrasi SQL berjalan di Neon tanpa error; UI lolos pemeriksaan aksesibilitas & aturan warna hijau.
3. **Fase 2 — Task Queue, Lease Locking, Worker API & Paket Desktop Agent**
   - *Ruang Lingkup*: Endpoint pairing code sekali pakai, heartbeat, atomic lease `FOR UPDATE SKIP LOCKED`, kontrol `START / PAUSE / RESUME / STOP / EMERGENCY_STOP`, checkpoint & rekonsiliasi, serta paket worker Node.js/Playwright + panduan Windows.
   - *Acceptance Criteria*: Uji integrasi membuktikan dua worker bersamaan tidak dapat mengambil task yang sama; PAUSE menyimpan checkpoint; EMERGENCY_STOP menandai task `interrupted` dan merekonsiliasi antrean.
4. **Fase 3 — Adapter Platform Pertama (Tervalidasi) & Normalizer**
   - *Ruang Lingkup*: Implementasi interface `PlatformAdapter` + Adapter **YouTube** (API v3 & public URL inspection yang sah) + garda status `UNAVAILABLE`/`NOT_SUPPORTED` untuk platform lain tanpa workaround, serta parser tanggal & aturan jendela 10 hari.
   - *Acceptance Criteria*: Unit test normalizer tanggal, deteksi urutan terbaru terverifikasi vs parsial, dan penanganan komentar kosong/duplikat/timestamp tidak jelas (`timestamp_unknown`).
5. **Fase 4 — Layanan AI Gemini, Caching, Budget Cap & Lead Scoring (40/35/25)**
   - *Ruangkup*: Integrasi `@google/genai` (`gemini-4-hydrogen`), skema JSON wajib + 1x repair terkontrol, cache hash, budget cap harian/bulanan, formula skor 40/35/25, aturan `unknown`, dan penanda hijau ketat `>= 70%`.
   - *Acceptance Criteria*: Unit test membuktikan skor `70` hijau, `69` tidak hijau, `unknown` tidak mendapat nilai positif palsu, dan JSON rusak ditangani aman tanpa crash.
6. **Fase 5 — CRM Prospek, Deduplikasi, Notifikasi & Ekspor CSV/XLSX**
   - *Ruang Lingkup*: Pengelompokan banyak komentar ke satu `lead_profile`, larangan penggabungan lintas platform otomatis tanpa verifikasi, ubah status tindak lanjut & catatan admin, notifikasi dashboard untuk skor `>= 70%`, serta ekspor CSV & XLSX.
   - *Acceptance Criteria*: Tabel prospek dapat dicari/difilter/diekspor ke CSV & XLSX; pemetaan identitas manual tercatat di audit log; seluruh perjalanan pengguna utama diverifikasi di browser nyata.
7. **Fase 6 — Operasional Lanjut, Adapter Tambahan (Bila Lolos Validasi), VPS & Android**
   - *Ruang Lingkup*: Peningkatan observabilitas, integrasi Cloudinary opsional, penambahan adapter baru hanya jika akses sah tervalidasi, mode VPS worker, dan aplikasi pendamping Android pada tahap akhir.
   - *Acceptance Criteria*: Uji failover worker Lokal ↔ VPS tanpa task ganda dan audit kepatuhan/keamanan penuh sebelum produksi.
