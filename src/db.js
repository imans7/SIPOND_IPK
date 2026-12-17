// Koneksi Neon Postgres. Pakai connection string "pooled" (host -pooler) agar aman
// untuk serverless: banyak instance function tidak akan menghabiskan koneksi.
const { Pool } = require('pg');

let pool;
function getPool() {
  if (!pool) {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL belum diisi (Environment Variables).');
    }
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 3,                      // kecil: tiap instance serverless punya pool sendiri
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000
    });
    pool.on('error', err => console.error('Pool error:', err.message));
  }
  return pool;
}

const query = (text, params) => getPool().query(text, params);

// Jalankan beberapa query dalam satu transaksi.
async function withTx(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* abaikan */ }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { getPool, query, withTx };
