// SIPOND - PT Inti Prima Karya
// Express app untuk Vercel (serverless) dengan Neon Postgres + Cloudinary.
// App ini hanya di-export; Vercel menjalankannya lewat api/index.js
// (lokal: `npm run dev` -> dev.js).

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');
const { query, withTx } = require('./db');
const auth = require('./auth');

const TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Jakarta';

/* ------------------------------------------------------------------ */
/* Helper umum                                                         */
/* ------------------------------------------------------------------ */

// Server Vercel berjalan di UTC. Tanggal/jam transaksi HARUS dihitung di zona
// waktu kantor, kalau tidak jam akan mundur 7 jam & tanggal salah tiap dini hari.
function todayStr() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
}
function nowTime() {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).format(new Date());
}
function fmtDateID(dateStr) {
  if (!dateStr) return '-';
  const [y, m, d] = dateStr.split('-');
  return d + '/' + m + '/' + y;
}
// Format kode sama persis dengan versi lama (bulan/hari tanpa padding nol).
function dateCodeBase(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return String(y) + String(m) + String(d);
}
function genId(prefix) {
  return prefix + '-' + Date.now() + '-' + crypto.randomBytes(5).toString('hex');
}
const str = v => (v === undefined || v === null ? '' : String(v)).trim();

function syncStatus(item) {
  if (item.status !== 'discontinued') {
    item.status = item.available > 0 ? 'tersedia' : 'dipinjam';
  }
  return item;
}

// Mapper baris DB (snake_case) -> bentuk JSON yang sama dengan versi lama (camelCase),
// supaya frontend tidak perlu diubah.
function rowToItem(r) {
  return {
    id: r.id, name: r.name, location: r.location, tempat: r.tempat, mata: r.mata,
    papan: r.papan, rak: r.rak, manualNo: r.manual_no, customer: r.customer, note: r.note,
    imageUrl: r.image_url, stock: r.stock, available: r.available, status: r.status,
    unit: r.unit, discontinueReason: r.discontinue_reason,
    discontinueHistory: r.discontinue_history || []
  };
}
function rowToTx(r) {
  return {
    code: r.code, operator: r.operator, customer: r.customer, spk: r.spk, product: r.product,
    itemId: r.item_id, itemDetail: r.item_detail, manualNo: r.manual_no, location: r.location,
    qty: r.qty, date: r.date, time: r.time, voucherCount: r.voucher_count,
    adminCopyPrinted: r.admin_copy_printed, status: r.status,
    returnDate: r.return_date, returnTime: r.return_time, note: r.note
  };
}

const ITEM_COLS = [
  'id', 'name', 'location', 'tempat', 'mata', 'papan', 'rak', 'manual_no', 'customer',
  'note', 'image_url', 'stock', 'available', 'status', 'unit'
];

// Insert banyak pisau sekaligus (batch) -> cepat untuk import Excel ribuan baris.
async function insertItems(client, list) {
  const CHUNK = 500;
  for (let i = 0; i < list.length; i += CHUNK) {
    const part = list.slice(i, i + CHUNK);
    const params = [];
    const tuples = part.map((it, row) => {
      params.push(
        it.id, it.name, it.location, it.tempat, it.mata, it.papan, it.rak, it.manualNo,
        it.customer, it.note, it.imageUrl, it.stock, it.available, it.status, it.unit
      );
      const base = row * ITEM_COLS.length;
      return '(' + ITEM_COLS.map((_, c) => '$' + (base + c + 1)).join(',') + ')';
    });
    await client.query(
      'INSERT INTO items (' + ITEM_COLS.join(',') + ') VALUES ' + tuples.join(','),
      params
    );
  }
}

// Samakan huruf besar/kecil nama customer dengan yang sudah ada di data.
async function resolveCustomerCasing(rawName, client) {
  const name = str(rawName);
  if (!name) return '';
  const run = client ? client.query.bind(client) : query;
  const fromItem = await run(
    "SELECT customer FROM items WHERE lower(customer) = lower($1) ORDER BY seq LIMIT 1", [name]);
  if (fromItem.rows.length) return fromItem.rows[0].customer;
  const fromTx = await run(
    "SELECT customer FROM transactions WHERE lower(customer) = lower($1) ORDER BY seq DESC LIMIT 1", [name]);
  if (fromTx.rows.length) return fromTx.rows[0].customer;
  return name;
}

// Kode peminjaman: 20261015, 20261015-2, 20261015-3, ... (pakai nomor pertama yang belum terpakai)
async function nextCode(client, dateStr) {
  const base = dateCodeBase(dateStr);
  const { rows } = await client.query(
    "SELECT code FROM transactions WHERE code = $1 OR code LIKE $2", [base, base + '-%']);
  const used = new Set(rows.map(r => r.code));
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(base + '-' + n)) n++;
  return base + '-' + n;
}

function parseWorkbookToItems(workbook) {
  const result = [];
  workbook.SheetNames.forEach(sheetName => {
    const ws = workbook.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
    const headerIdx = rows.findIndex(r => r.some(c => String(c).trim().toLowerCase() === 'nama produk'));
    if (headerIdx === -1) return;
    const header = rows[headerIdx].map(h => String(h).trim().toLowerCase());
    const idx = {
      customer: header.indexOf('customer'),
      produk: header.indexOf('nama produk'),
      tempat: header.indexOf('tempat'),
      mata: header.indexOf('mata'),
      papan: header.indexOf('papan'),
      rak: header.indexOf('rak'),
      manualNo: header.findIndex(h => h.includes('urut baru'))
    };
    for (let i = headerIdx + 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || r.every(c => c === '' || c === undefined || c === null)) continue;
      const produk = idx.produk > -1 ? String(r[idx.produk] || '').trim() : '';
      if (!produk) continue;
      const rakValue = idx.rak > -1 ? String(r[idx.rak] || '').trim() : '';
      result.push({
        id: genId('imp'),
        name: produk,
        location: rakValue,
        tempat: idx.tempat > -1 ? String(r[idx.tempat]) : '',
        mata: idx.mata > -1 ? String(r[idx.mata]) : '',
        papan: idx.papan > -1 ? String(r[idx.papan]) : '',
        rak: rakValue,
        manualNo: idx.manualNo > -1 ? String(r[idx.manualNo] || '').trim() : '',
        customer: idx.customer > -1 ? String(r[idx.customer] || '').trim() : '',
        note: '',
        imageUrl: '',
        stock: 1,
        available: 1,
        status: 'tersedia',
        unit: 'unit'
      });
    }
  });
  return result;
}

// Bungkus handler async supaya error masuk ke error handler (Express 4 tidak menangkapnya otomatis).
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/* ------------------------------------------------------------------ */
/* App                                                                 */
/* ------------------------------------------------------------------ */

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
// Batas body request di Vercel Functions adalah 4,5 MB.
app.use(express.json({ limit: '4mb' }));

// Di Vercel file statis dilayani CDN langsung; baris ini hanya berguna untuk `npm run dev`.
app.use(express.static(path.join(__dirname, '..', 'public')));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024 } });

/* --- Auth --- */
app.post('/api/login', wrap(async (req, res) => {
  const username = str(req.body && req.body.username);
  const password = (req.body && req.body.password) || '';
  const { rows } = await query(
    'SELECT username, password_hash FROM users WHERE lower(username) = lower($1)', [username]);
  const user = rows[0];
  if (!user || !auth.verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'Username atau password salah.' });
  }
  auth.setSessionCookie(res, user.username);
  res.json({ username: user.username });
}));

app.post('/api/logout', (req, res) => {
  auth.clearSessionCookie(res);
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const username = auth.getSessionUser(req);
  if (username) return res.json({ username });
  return res.status(401).json({ error: 'Belum login.' });
});

app.get('/api/health', (req, res) => res.json({ ok: true }));

function requireAuth(req, res, next) {
  if (auth.getSessionUser(req)) return next();
  return res.status(401).json({ error: 'Sesi berakhir, silakan login lagi.' });
}
app.use('/api', requireAuth);

/* --- Cloudinary: tanda tangan upload (signed upload) ---
   Browser upload langsung ke Cloudinary (tidak lewat Vercel, jadi tidak kena batas 4,5 MB).
   API Secret tetap di server; browser hanya menerima signature sekali pakai. */
app.post('/api/cloudinary/signature', (req, res) => {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) {
    return res.status(503).json({ error: 'Cloudinary belum dikonfigurasi di server (CLOUDINARY_CLOUD_NAME / API_KEY / API_SECRET).' });
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const folder = process.env.CLOUDINARY_FOLDER || 'sipond/pisau';
  // Parameter di-sign harus urut abjad: folder, timestamp
  const signature = crypto.createHash('sha1')
    .update('folder=' + folder + '&timestamp=' + timestamp + apiSecret)
    .digest('hex');
  res.json({ cloudName, apiKey, timestamp, folder, signature });
});

/* --- Pisau --- */
app.get('/api/items', wrap(async (req, res) => {
  const includeDiscontinued = req.query.includeDiscontinued === 'true';
  const { rows } = await query(
    'SELECT * FROM items ' + (includeDiscontinued ? '' : "WHERE status <> 'discontinued' ") + 'ORDER BY seq');
  res.json(rows.map(rowToItem));
}));

app.post('/api/items', wrap(async (req, res) => {
  const b = req.body || {};
  const name = str(b.name);
  const rak = str(b.rak);
  if (!name) return res.status(400).json({ error: 'Nama pisau wajib diisi.' });
  if (!rak) return res.status(400).json({ error: 'Rak wajib diisi.' });

  const newItem = {
    id: genId('manual'),
    name,
    location: rak,
    tempat: str(b.tempat),
    mata: str(b.mata),
    papan: str(b.papan),
    rak,
    manualNo: str(b.manualNo),
    customer: await resolveCustomerCasing(b.customer),
    note: str(b.note),
    imageUrl: str(b.imageUrl),
    stock: 1,
    available: 1,
    status: 'tersedia',
    unit: 'unit'
  };
  await withTx(client => insertItems(client, [newItem]));
  const { rows } = await query('SELECT * FROM items WHERE id = $1', [newItem.id]);
  res.status(201).json(rowToItem(rows[0]));
}));

app.patch('/api/items/:id', wrap(async (req, res) => {
  const b = req.body || {};
  const result = await withTx(async client => {
    const cur = await client.query('SELECT * FROM items WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!cur.rows.length) return { status: 404, error: 'Pisau tidak ditemukan.' };
    const item = rowToItem(cur.rows[0]);

    if (b.name !== undefined) item.name = str(b.name);
    if (b.rak !== undefined) { item.rak = str(b.rak); item.location = item.rak; }
    if (b.tempat !== undefined) item.tempat = str(b.tempat);
    if (b.mata !== undefined) item.mata = str(b.mata);
    if (b.papan !== undefined) item.papan = str(b.papan);
    if (b.manualNo !== undefined) item.manualNo = str(b.manualNo);
    if (b.customer !== undefined) item.customer = await resolveCustomerCasing(b.customer, client);
    if (b.note !== undefined) item.note = str(b.note);
    if (b.imageUrl !== undefined) item.imageUrl = str(b.imageUrl);

    if (!item.name || !item.rak) return { status: 400, error: 'Nama dan Rak wajib diisi.' };

    await client.query(
      `UPDATE items SET name=$2, rak=$3, location=$4, tempat=$5, mata=$6, papan=$7,
         manual_no=$8, customer=$9, note=$10, image_url=$11 WHERE id=$1`,
      [item.id, item.name, item.rak, item.location, item.tempat, item.mata, item.papan,
        item.manualNo, item.customer, item.note, item.imageUrl]);
    return { item };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json(result.item);
}));

app.post('/api/items/:id/discontinue', wrap(async (req, res) => {
  const reason = str(req.body && req.body.reason);
  const result = await withTx(async client => {
    const cur = await client.query('SELECT * FROM items WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!cur.rows.length) return { status: 404, error: 'Pisau tidak ditemukan.' };
    const item = rowToItem(cur.rows[0]);
    if (item.status === 'dipinjam') {
      return { status: 400, error: 'Pisau ini sedang dipinjam — tidak bisa di-discontinue sebelum dikembalikan.' };
    }
    if (item.status === 'discontinued') {
      return { status: 400, error: 'Pisau ini sudah berstatus discontinued.' };
    }
    item.status = 'discontinued';
    item.discontinueReason = reason;
    item.discontinueHistory.push({ reason, dateDiscontinued: todayStr(), dateReactivated: null });
    await client.query(
      'UPDATE items SET status=$2, discontinue_reason=$3, discontinue_history=$4::jsonb WHERE id=$1',
      [item.id, item.status, item.discontinueReason, JSON.stringify(item.discontinueHistory)]);
    return { item };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json(result.item);
}));

app.post('/api/items/:id/reactivate', wrap(async (req, res) => {
  const result = await withTx(async client => {
    const cur = await client.query('SELECT * FROM items WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!cur.rows.length) return { status: 404, error: 'Pisau tidak ditemukan.' };
    const item = rowToItem(cur.rows[0]);
    if (item.status !== 'discontinued') {
      return { status: 400, error: 'Pisau ini sedang tidak berstatus discontinued.' };
    }
    item.status = item.available > 0 ? 'tersedia' : 'dipinjam';
    item.discontinueReason = '';
    const last = item.discontinueHistory[item.discontinueHistory.length - 1];
    if (last && !last.dateReactivated) last.dateReactivated = todayStr();
    await client.query(
      'UPDATE items SET status=$2, discontinue_reason=$3, discontinue_history=$4::jsonb WHERE id=$1',
      [item.id, item.status, item.discontinueReason, JSON.stringify(item.discontinueHistory)]);
    return { item };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json(result.item);
}));

app.delete('/api/items/:id', wrap(async (req, res) => {
  const { rowCount } = await query('DELETE FROM items WHERE id = $1', [req.params.id]);
  if (!rowCount) return res.status(404).json({ error: 'Pisau tidak ditemukan.' });
  res.json({ ok: true });
}));

app.post('/api/items/bulk-delete', wrap(async (req, res) => {
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(String) : [];
  if (ids.length === 0) return res.status(400).json({ error: 'Tidak ada pisau yang dipilih.' });
  const { rowCount } = await query('DELETE FROM items WHERE id = ANY($1::text[])', [ids]);
  res.json({ deleted: rowCount });
}));

app.post('/api/import', upload.single('file'), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'File tidak ditemukan.' });
  let wb, parsed;
  try {
    wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    parsed = parseWorkbookToItems(wb);
  } catch (err) {
    return res.status(400).json({ error: 'Gagal membaca file: ' + err.message });
  }
  if (parsed.length === 0) {
    return res.status(400).json({ error: 'Tidak ada baris yang bisa dibaca. Pastikan ada kolom "Nama Produk".' });
  }

  await withTx(async client => {
    // Peta casing customer dimuat sekali (bukan satu query per baris).
    const casing = new Map();
    (await client.query("SELECT DISTINCT ON (lower(customer)) customer FROM items WHERE customer <> '' ORDER BY lower(customer), seq"))
      .rows.forEach(r => casing.set(r.customer.toLowerCase(), r.customer));
    (await client.query("SELECT DISTINCT ON (lower(customer)) customer FROM transactions WHERE customer <> '' ORDER BY lower(customer), seq DESC"))
      .rows.forEach(r => { if (!casing.has(r.customer.toLowerCase())) casing.set(r.customer.toLowerCase(), r.customer); });

    parsed.forEach(inc => {
      const key = inc.customer.toLowerCase();
      if (!key) return;
      if (casing.has(key)) inc.customer = casing.get(key);
      else casing.set(key, inc.customer);
    });
    await insertItems(client, parsed);
  });
  res.json({ ok: true, count: parsed.length, added: parsed.length, sheets: wb.SheetNames.length });
}));

/* --- Transaksi peminjaman --- */
app.get('/api/transactions', wrap(async (req, res) => {
  const { rows } = await query('SELECT * FROM transactions ORDER BY seq DESC');
  res.json(rows.map(rowToTx));
}));

app.post('/api/loans', wrap(async (req, res) => {
  const b = req.body || {};
  const operator = str(b.operator);
  const spk = str(b.spk);
  const product = str(b.product);
  const date = str(b.date);
  const note = str(b.note);

  if (!operator) return res.status(400).json({ error: 'Nama operator wajib diisi.' });
  const customer = await resolveCustomerCasing(b.customer);
  if (!customer) return res.status(400).json({ error: 'Nama customer wajib diisi.' });
  if (!spk) return res.status(400).json({ error: 'Nomor SPK wajib diisi.' });
  if (!product) return res.status(400).json({ error: 'Nama produk wajib diisi.' });
  if (!date) return res.status(400).json({ error: 'Tanggal pinjam wajib diisi.' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Format tanggal pinjam tidak valid.' });

  const result = await withTx(async client => {
    // Kunci baris pisau: dua operator yang meminjam pisau yang sama tidak bisa lolos bersamaan.
    const cur = await client.query('SELECT * FROM items WHERE id = $1 FOR UPDATE', [b.itemId]);
    if (!cur.rows.length) return { status: 404, error: 'Pisau tidak ditemukan.' };
    const item = rowToItem(cur.rows[0]);
    if (item.status === 'discontinued') return { status: 400, error: 'Pisau ini sudah discontinued dan tidak bisa dipinjam.' };
    if (item.available <= 0) return { status: 400, error: 'Pisau ini sedang tidak tersedia.' };

    const itemDetail = 'Tempat ' + item.tempat + ' · Rak ' + item.rak + ' · Mata ' + item.mata + ' · Papan ' + item.papan;
    let voucherCount = parseInt(b.voucherCount, 10);
    if (!voucherCount || voucherCount < 1) {
      const papanNum = parseInt(item.papan, 10);
      voucherCount = (papanNum && papanNum > 0) ? papanNum : 1;
    }

    await client.query('SELECT pg_advisory_xact_lock(7001)'); // cegah kode ganda saat dua transaksi bersamaan
    const code = await nextCode(client, date);
    const time = nowTime();
    await client.query(
      `INSERT INTO transactions
        (code, operator, customer, spk, product, item_id, item_detail, manual_no, location,
         qty, date, time, voucher_count, admin_copy_printed, status, return_date, return_time, note)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$11,$12,false,'dipinjam',NULL,NULL,$13)`,
      [code, operator, customer, spk, product, item.id, itemDetail, item.manualNo || '',
        item.location, date, time, voucherCount, note]);

    item.available -= 1;
    syncStatus(item);
    await client.query('UPDATE items SET available=$2, status=$3 WHERE id=$1', [item.id, item.available, item.status]);

    const tx = await client.query('SELECT * FROM transactions WHERE code = $1', [code]);
    return { tx: rowToTx(tx.rows[0]) };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.status(201).json(result.tx);
}));

app.post('/api/loans/:code/mark-admin-printed', wrap(async (req, res) => {
  const { rows } = await query(
    'UPDATE transactions SET admin_copy_printed = true WHERE code = $1 RETURNING *', [req.params.code]);
  if (!rows.length) return res.status(404).json({ error: 'Transaksi tidak ditemukan.' });
  res.json(rowToTx(rows[0]));
}));

app.post('/api/returns/:code', wrap(async (req, res) => {
  const returnDate = str(req.body && req.body.returnDate) || todayStr();
  const result = await withTx(async client => {
    const cur = await client.query('SELECT * FROM transactions WHERE code = $1 FOR UPDATE', [req.params.code]);
    if (!cur.rows.length) return { status: 404, error: 'Transaksi tidak ditemukan.' };
    const tx = rowToTx(cur.rows[0]);
    if (tx.status === 'dikembalikan') return { status: 400, error: 'Transaksi sudah dikembalikan.' };

    const upd = await client.query(
      "UPDATE transactions SET status='dikembalikan', return_date=$2, return_time=$3 WHERE code=$1 RETURNING *",
      [tx.code, returnDate, nowTime()]);

    const it = await client.query('SELECT * FROM items WHERE id = $1 FOR UPDATE', [tx.itemId]);
    if (it.rows.length) {
      const item = rowToItem(it.rows[0]);
      item.available = Math.min(item.stock, item.available + tx.qty);
      syncStatus(item);
      await client.query('UPDATE items SET available=$2, status=$3 WHERE id=$1', [item.id, item.available, item.status]);
    }
    return { tx: rowToTx(upd.rows[0]) };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json(result.tx);
}));

app.patch('/api/loans/:code', wrap(async (req, res) => {
  const operator = str(req.body && req.body.operator);
  const date = str(req.body && req.body.date);
  const cur = await query('SELECT status FROM transactions WHERE code = $1', [req.params.code]);
  if (!cur.rows.length) return res.status(404).json({ error: 'Transaksi tidak ditemukan.' });
  if (cur.rows[0].status !== 'dipinjam') {
    return res.status(400).json({ error: 'Hanya transaksi yang masih berstatus "dipinjam" yang bisa diedit.' });
  }
  if (!operator) return res.status(400).json({ error: 'Nama operator wajib diisi.' });
  if (!date) return res.status(400).json({ error: 'Tanggal pinjam wajib diisi.' });
  const { rows } = await query(
    'UPDATE transactions SET operator=$2, date=$3 WHERE code=$1 RETURNING *', [req.params.code, operator, date]);
  res.json(rowToTx(rows[0]));
}));

app.delete('/api/loans/:code', wrap(async (req, res) => {
  const result = await withTx(async client => {
    const cur = await client.query('SELECT * FROM transactions WHERE code = $1 FOR UPDATE', [req.params.code]);
    if (!cur.rows.length) return { status: 404, error: 'Transaksi tidak ditemukan.' };
    const tx = rowToTx(cur.rows[0]);
    if (tx.status === 'dipinjam') {
      const it = await client.query('SELECT * FROM items WHERE id = $1 FOR UPDATE', [tx.itemId]);
      if (it.rows.length) {
        const item = rowToItem(it.rows[0]);
        item.available = Math.min(item.stock, item.available + 1);
        syncStatus(item);
        await client.query('UPDATE items SET available=$2, status=$3 WHERE id=$1', [item.id, item.available, item.status]);
      }
    }
    await client.query('DELETE FROM transactions WHERE code = $1', [tx.code]);
    return { ok: true };
  });
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json({ ok: true });
}));

/* --- Export Excel --- */
function sendXlsx(res, wb, filename) {
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Disposition', 'attachment; filename="' + filename + '"');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.send(buffer);
}

app.get('/api/export-items', wrap(async (req, res) => {
  const { rows: dbRows } = await query('SELECT * FROM items ORDER BY seq');
  const items = dbRows.map(rowToItem);
  const header = [
    'ID Data', 'Nama Pisau', 'Tempat', 'Rak', 'Mata', 'Papan', 'Lokasi',
    'Customer', 'No. Urut', 'Catatan', 'Total Stok', 'Stok Tersedia',
    'Status', 'Alasan Discontinue', 'URL Foto', 'Jumlah Riwayat Discontinue'
  ];
  const rows = items.map(item => [
    item.id || '', item.name || '', item.tempat || '', item.rak || '', item.mata || '',
    item.papan || '', item.location || '', item.customer || '', item.manualNo || '',
    item.note || '', Number(item.stock ?? 1), Number(item.available ?? 0),
    item.status === 'discontinued' ? 'Discontinued' : (item.available > 0 ? 'Tersedia' : 'Dipinjam'),
    item.discontinueReason || '', item.imageUrl || '',
    Array.isArray(item.discontinueHistory) ? item.discontinueHistory.length : 0
  ]);

  const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
  ws['!cols'] = [
    { wch: 28 }, { wch: 28 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 },
    { wch: 18 }, { wch: 24 }, { wch: 12 }, { wch: 36 }, { wch: 12 }, { wch: 16 },
    { wch: 18 }, { wch: 32 }, { wch: 48 }, { wch: 24 }
  ];
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: header.length - 1 } }) };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Data Pisau');
  sendXlsx(res, wb, 'data-pisau-sipond-' + todayStr() + '.xlsx');
}));

app.post('/api/export', (req, res) => {
  const rows = Array.isArray(req.body && req.body.rows) ? req.body.rows : [];
  if (rows.length === 0) return res.status(400).json({ error: 'Tidak ada data untuk diekspor.' });

  const header = [
    'Kode Peminjaman', 'Operator', 'Customer', 'No. SPK', 'Nama Produk',
    'Detail Pisau', 'No Urut', 'Catatan', 'Tanggal Pinjam', 'Waktu Pinjam', 'Tanggal Kembali', 'Waktu Kembali', 'Status'
  ];
  const aoa = [header, ...rows.map(r => [
    r.code || '', r.operator || '', r.customer || '', r.spk || '', r.product || '',
    r.itemDetail || '', r.manualNo || '-', r.note || '-', fmtDateID(r.date), r.time || '',
    r.returnDate ? fmtDateID(r.returnDate) : '-', r.returnTime || '-',
    r.status === 'dipinjam' ? 'Dipinjam' : 'Dikembalikan'
  ])];

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = header.map(() => ({ wch: 18 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Riwayat Peminjaman');
  sendXlsx(res, wb, 'riwayat-peminjaman-' + todayStr() + '.xlsx');
});

app.post('/api/export-discontinue', (req, res) => {
  const rows = Array.isArray(req.body && req.body.rows) ? req.body.rows : [];
  if (rows.length === 0) return res.status(400).json({ error: 'Tidak ada data untuk diekspor.' });

  const header = ['Nama Pisau', 'Deskripsi Pisau', 'Total Discontinue', 'Tgl Discontinue', 'Tgl Aktif', 'Alasan'];
  const aoa = [header, ...rows.map(r => [
    r.name || '', r.detail || '', r.total || '', r.dateDiscontinued || '',
    r.dateReactivated || 'Masih nonaktif', r.reason || '-'
  ])];

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = header.map(() => ({ wch: 22 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Laporan Discontinue');
  sendXlsx(res, wb, 'laporan-discontinue-' + todayStr() + '.xlsx');
});

/* --- Error handler --- */
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error(err);
  if (res.headersSent) return;
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'File terlalu besar. Maksimal 4 MB (batas Vercel).' });
  }
  const isConfig = /belum diisi|terlalu pendek/.test(err.message || '');
  res.status(500).json({ error: isConfig ? err.message : 'Terjadi kesalahan pada server.' });
});

module.exports = app;
