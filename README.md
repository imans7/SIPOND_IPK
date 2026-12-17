# SIPOND — PT Inti Prima Karya (versi Vercel)

Sistem peminjaman pisau pond. Stack:

| Bagian | Layanan |
|---|---|
| Hosting (frontend statis + API serverless) | **Vercel** |
| Data (pisau, transaksi, akun) | **Neon** (PostgreSQL) |
| Foto pisau | **Cloudinary** |

## Struktur

```
index.js              entry point untuk Vercel (mode Express)
src/app.js            semua endpoint API (Express)
src/db.js             koneksi Neon
src/auth.js           hash password + sesi cookie bertanda tangan
db/schema.sql         skema tabel
scripts/              migrate-to-neon.js, create-account.js
public/               frontend (index.html, login.html, main.js, styles.css)
dev.js                server lokal (npm run dev)
```

## Langkah deploy

### 1. Neon
1. Buat project di https://neon.tech — pilih region **Singapore (ap-southeast-1)**.
2. Di **Connect**, pilih **Pooled connection**, salin connection string-nya
   (host mengandung `-pooler`). Ini nilai `DATABASE_URL`.

### 2. Cloudinary
Dashboard → **Settings → API Keys**: catat `Cloud name`, `API Key`, `API Secret`.
Foto lama (URL `res.cloudinary.com/...` yang sudah tersimpan di data) tetap berfungsi.

### 3. Migrasi data lama ke Neon (sekali saja, dari komputer Anda)
```bash
npm install
cp .env.example .env        # lalu isi DATABASE_URL, SESSION_SECRET, dst.
# salin items.json, transactions.json, users.json lama ke folder data/
npm run db:migrate
```
Akun lama ikut terbawa (password tetap sama). Untuk membuat akun baru / ganti password:
```bash
npm run account -- <username> <password>
```
Isi `SESSION_SECRET` dengan string acak:
`node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`

### 4. Vercel
1. Push folder ini ke GitHub (`data/*.json` dan `.env` sudah di-`.gitignore`).
2. Vercel → **Add New Project** → import repo. Framework Preset: **Express** (terdeteksi otomatis).
   Biarkan Build Command / Output Directory kosong. Folder `public/` otomatis dilayani sebagai file statis.
3. **Settings → Environment Variables**, isi:

| Variabel | Keterangan |
|---|---|
| `DATABASE_URL` | connection string Neon (pooled) |
| `SESSION_SECRET` | string acak panjang |
| `CLOUDINARY_CLOUD_NAME` | mis. `w9qq2nc2` |
| `CLOUDINARY_API_KEY` | dari Cloudinary |
| `CLOUDINARY_API_SECRET` | dari Cloudinary (rahasia) |
| `CLOUDINARY_FOLDER` | opsional, default `sipond/pisau` |
| `APP_TIMEZONE` | opsional, default `Asia/Jakarta` |

4. **Deploy**. Selesai — buka URL Vercel dan login.

Cek: buka `https://<domain-anda>/api/health` → harus tampil `{"ok":true}`.

Jika Neon Anda bukan di Singapura, ubah `"regions"` di `vercel.json` ke region Vercel
terdekat dengan database (query lebih cepat bila dekat).

## Catatan penting
- **Batas 4 MB** untuk upload import Excel (batas request Vercel). Foto tidak terkena batas ini
  karena diunggah browser langsung ke Cloudinary.
- Tanggal & jam transaksi memakai zona **Asia/Jakarta**, bukan jam server (UTC).
- Foto yang sudah diunggah **tidak ikut terhapus** di Cloudinary saat pisau dihapus.
- Sesi login berlaku 12 jam. Mengganti password tidak langsung memutus sesi yang sedang aktif.
- Vercel paket Hobby hanya untuk penggunaan non-komersial; untuk dipakai perusahaan,
  gunakan paket Pro.
- Development lokal: `npm run dev` → http://localhost:3000 (butuh `.env`).
