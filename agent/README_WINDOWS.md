# Panduan Lengkap Desktop Agent (Windows 10 / 11)

Desktop Agent (`agent/worker.mjs`) berjalan secara lokal di komputer Windows Anda sebagai **Execution Plane** menggunakan browser Chromium khusus (terpisah total dari profil Google Chrome/Edge pribadi Anda).

## 1. Prasyarat Sistem
- **Windows 10 atau Windows 11 (64-bit)**.
- **Node.js 22 LTS** (`>=22.0.0 <23.0.0`) terpasang di Windows agar selaras dengan konfigurasi root Control Plane dan CI. Cek di PowerShell dengan `node -v` dan `npm -v`.
- Akses internet ke URL **Website Control Plane** Anda (`CONTROL_PLANE_URL`, misalnya `http://localhost:3000` saat lokal atau `https://domain-anda.com` saat produksi).

## 2. Langkah Instalasi Awal & Verifikasi (Windows PowerShell)
Buka **PowerShell** atau **Windows Terminal**, arahkan ke folder `agent` di dalam repositori proyek:

```powershell
cd C:\path\ke\proyek\agent
npm install
npm test
npx playwright install chromium
```

> **Catatan:** Playwright mengunduh Chromium terisolasi ke `%LOCALAPPDATA%\ms-playwright` dan menyimpan sesi terpisah di folder `agent\.browser-profile` agar tidak mengganggu browser harian Anda.

## 3. Cara Membuat Pairing Code di Control Plane
1. Buka Website Control Plane di browser dan login sebagai **Super Admin** atau **Operator**.
2. Pilih menu **Browser & Worker** di sidebar kiri.
3. Pastikan **Mode Operasi Worker** berada di **Lokal (Desktop Agent)**.
4. Klik tombol **Buat Pairing Code (LOCAL)**. Salin kode berformat `PAIR-XXXX-XXXX` (berlaku 10 menit dan hanya dapat dipakai 1 kali).

## 4. Menjalankan Pairing Pertama Kali

### Menggunakan Windows PowerShell:
```powershell
$env:CONTROL_PLANE_URL="http://localhost:3000"
$env:PAIRING_CODE="PAIR-XXXX-XXXX"
$env:DEVICE_NAME="PC-Admin-Pontianak"
npm start
```

### Menggunakan Command Prompt (`cmd.exe`):
```cmd
set CONTROL_PLANE_URL=http://localhost:3000
set PAIRING_CODE=PAIR-XXXX-XXXX
set DEVICE_NAME=PC-Admin-Pontianak
npm start
```

Setelah pairing berhasil:
- Kredensial perangkat (`deviceToken`) tersimpan otomatis di berkas lokal `agent\.agent-device.json`.
- Jendela Chromium terbuka dalam mode terlihat (`headless: false`).
- Jika Anda ingin masuk ke akun media sosial Anda sendiri agar konten publik tertentu terbaca dengan baik, **loginlah secara manual** langsung di jendela Chromium tersebut. Password dan cookie akun media sosial tidak pernah dikirim ke server Control Plane maupun database Neon.

## 5. Menjalankan Ulang di Hari Berikutnya
Anda **tidak perlu** mengisi `PAIRING_CODE` lagi selama worker belum dicabut (`Revoke`):

```powershell
$env:CONTROL_PLANE_URL="http://localhost:3000"
npm start
```

## 6. Alur Kerja YouTube & Penanganan Kondisi Lapangan
Saat tombol **Start** ditekan di Dashboard Control Plane:
1. **Heartbeat & Lease Atomik**: Agent mengirim heartbeat setiap 15 detik (`POST /api/workers/heartbeat`) dan mengambil tepat 1 task ber-lease (`POST /api/tasks/lease`) agar tidak bentrok dengan worker lain.
2. **Pencarian Publik YouTube**: Membuka halaman hasil pencarian YouTube publik menggunakan beberapa fallback selector (`ytd-video-renderer`, `ytd-rich-item-renderer`, `ytd-grid-video-renderer`) serta mendeteksi halaman kosong atau perubahan DOM dengan peringatan terstruktur di checkpoint.
3. **Deteksi Gerbang / Anti-Bot Tanpa Bypass**: Jika muncul CAPTCHA, persetujuan Google, atau halaman paksa login, Agent **langsung berhenti aman** dengan kode `MANUAL_ACTION_REQUIRED` dan tidak pernah mengakali pembatasan platform.
4. **Penanganan Video Tidak Tersedia & Komentar Dinonaktifkan**: Jika suatu video bersifat privat/tidak tersedia atau komentarnya dimatikan pemilik, Agent mencatatnya di checkpoint dan melanjutkan ke video berikutnya tanpa membuat seluruh task crash.
5. **Verifikasi Urutan Terbaru & Timestamp Jujur**:
   - Agent hanya menandai `newestSortVerified = true` apabila opsi **Terbaru / Newest first** benar-benar terkonfirmasi terpilih di DOM; bila tidak terkonfirmasi, backend otomatis menandai tangkapan sebagai `partial`.
   - Teks waktu relatif yang tidak dikenali menghasilkan `publishedAt = null` (`timestamp_unknown`) — tidak pernah dibuat-buat.
6. **Batas Waktu & Checkpoint**: Ekstraksi dibatasi maksimal 45 detik per video dan 10 menit per task dengan checkpoint tersimpan setiap video, serta pengiriman capture ke `POST /api/tasks/:id/captures`.

## 7. Keamanan Berkas Token Lokal di Windows
- File `agent\.agent-device.json` berisi **Device Token** worker (bukan password media sosial Anda).
- Folder `.browser-profile` dan `.agent-device.json` sudah masuk `.gitignore`.
- Untuk membatasi akses file di Windows NTFS bila PC dipakai bersama: klik kanan `.agent-device.json` -> **Properties** -> **Security** -> sisakan izin hanya untuk akun Windows Anda.
- Jika perangkat hilang/tidak dipakai lagi, klik **Revoke** di menu **Browser & Worker**; Agent lama akan berhenti otomatis (`HTTP 401`).

## 8. Pemecahan Masalah Umum (Troubleshooting Windows)

| Gejala | Penyebab Umum | Solusi |
|---|---|---|
| `PAIRING_CODE belum diisi` | Variabel env `PAIRING_CODE` belum disetel sebelum `npm start` | Buat pairing code baru di dashboard lalu set `$env:PAIRING_CODE="PAIR-..."` di PowerShell yang sama. |
| `Pairing code tidak valid atau sudah kedaluwarsa` | Kode lewat 10 menit atau sudah pernah dipakai | Buat ulang pairing code baru di menu **Browser & Worker**. |
| `Device token ditolak / HTTP 401` | Worker dicabut (`Revoke`) oleh admin atau database berganti | Hapus `agent\.agent-device.json`, buat pairing code baru, lalu jalankan pairing ulang. |
| `Executable doesn't exist` saat membuka browser | Chromium Playwright belum terunduh di PC Windows | Jalankan `npx playwright install chromium` di dalam folder `agent`. |
| Task berhenti `MANUAL_ACTION_REQUIRED` | YouTube meminta consent/CAPTCHA/login | Selesaikan secara manual di jendela Chromium yang terbuka, lalu jalankan **Resume**/**Start** di dashboard. |
| Error `fetch failed` / `Timeout` | `CONTROL_PLANE_URL` salah atau terblokir firewall | Pastikan URL dapat dibuka di browser Windows dan jangan akhiri URL dengan tanda `/`. |
