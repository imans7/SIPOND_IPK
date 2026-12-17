// Migrasi SEKALI JALAN: pindahkan data lama (data/*.json) ke Neon.
//
// Persiapan:
//   1. Isi DATABASE_URL di file .env (salin dari .env.example)
//   2. Taruh items.json, transactions.json, users.json lama di folder data/
// Jalankan:
//   npm run db:migrate
//
// Aman dijalankan ulang: data yang sudah ada dilewati (ON CONFLICT DO NOTHING).

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { getPool } = require('../src/db');

const DATA_DIR = path.join(__dirname, '..', 'data');
const read = name => {
  const file = path.join(DATA_DIR, name);
  if (!fs.existsSync(file)) { console.log('  (lewati) ' + name + ' tidak ditemukan'); return []; }
  const raw = fs.readFileSync(file, 'utf8').trim();
  return raw ? JSON.parse(raw) : [];
};

async function batchInsert(client, table, cols, rows, conflictCol) {
  const CHUNK = 300;
  let inserted = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    const params = [];
    const tuples = part.map((r, ri) => {
      r.forEach(v => params.push(v));
      return '(' + r.map((_, ci) => '$' + (ri * cols.length + ci + 1)).join(',') + ')';
    });
    const res = await client.query(
      'INSERT INTO ' + table + ' (' + cols.join(',') + ') VALUES ' + tuples.join(',') +
      ' ON CONFLICT (' + conflictCol + ') DO NOTHING', params);
    inserted += res.rowCount;
  }
  return inserted;
}

const s = v => (v === undefined || v === null ? '' : String(v));

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL belum diisi di file .env'); process.exit(1);
  }
  const pool = getPool();
  const client = await pool.connect();
  try {
    console.log('1) Membuat tabel...');
    await client.query(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));

    const users = read('users.json');
    const items = read('items.json');
    const txs = read('transactions.json');

    await client.query('BEGIN');

    console.log('2) Users (' + users.length + ')...');
    const u = await batchInsert(client, 'users', ['username', 'password_hash', 'created_at'],
      users.map(x => [x.username, x.passwordHash, x.createdAt || new Date().toISOString()]), 'username');

    console.log('3) Pisau (' + items.length + ')...');
    const itemRows = items.map(i => {
      const status = ['tersedia', 'dipinjam', 'discontinued'].includes(i.status)
        ? i.status : ((i.available > 0) ? 'tersedia' : 'dipinjam');
      const rak = s(i.rak) || s(i.location);
      return [
        i.id, s(i.name), s(i.location) || rak, s(i.tempat), s(i.mata), s(i.papan), rak,
        s(i.manualNo), s(i.customer), s(i.note), s(i.imageUrl),
        Number(i.stock ?? 1), Number(i.available ?? 1), status, s(i.unit) || 'unit',
        s(i.discontinueReason), JSON.stringify(Array.isArray(i.discontinueHistory) ? i.discontinueHistory : [])
      ];
    });
    const it = await batchInsert(client, 'items',
      ['id', 'name', 'location', 'tempat', 'mata', 'papan', 'rak', 'manual_no', 'customer', 'note',
        'image_url', 'stock', 'available', 'status', 'unit', 'discontinue_reason', 'discontinue_history'],
      itemRows, 'id');

    console.log('4) Transaksi (' + txs.length + ')...');
    // File lama berurutan terbaru -> terlama; dibalik agar seq terbaru = paling besar.
    const txRows = txs.slice().reverse().map(t => [
      t.code, s(t.operator), s(t.customer), s(t.spk), s(t.product), s(t.itemId), s(t.itemDetail),
      s(t.manualNo), s(t.location), Number(t.qty ?? 1), s(t.date), s(t.time),
      Number(t.voucherCount ?? 1), !!t.adminCopyPrinted, t.status === 'dikembalikan' ? 'dikembalikan' : 'dipinjam',
      t.returnDate || null, t.returnTime || null, s(t.note)
    ]);
    const tx = await batchInsert(client, 'transactions',
      ['code', 'operator', 'customer', 'spk', 'product', 'item_id', 'item_detail', 'manual_no', 'location',
        'qty', 'date', 'time', 'voucher_count', 'admin_copy_printed', 'status', 'return_date', 'return_time', 'note'],
      txRows, 'code');

    await client.query('COMMIT');

    const count = async t => (await client.query('SELECT count(*)::int AS n FROM ' + t)).rows[0].n;
    console.log('\nSelesai. Baris baru dimasukkan: users ' + u + ', pisau ' + it + ', transaksi ' + tx);
    console.log('Total di database sekarang  : users ' + await count('users') +
      ', pisau ' + await count('items') + ', transaksi ' + await count('transactions'));
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* abaikan */ }
    console.error('\nMigrasi GAGAL (dibatalkan, tidak ada data setengah jalan):', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}
main();
