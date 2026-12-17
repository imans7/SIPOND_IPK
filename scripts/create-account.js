// Buat akun baru / ganti password akun lama, langsung ke database Neon.
// SENGAJA tidak ada fitur "daftar" di aplikasi web - akun hanya bisa dibuat
// lewat perintah ini oleh orang yang memegang DATABASE_URL.
//
//   npm run account -- <username> <password>
// Contoh:
//   npm run account -- operator1 rahasia123

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { getPool } = require('../src/db');
const { hashPassword } = require('../src/auth');

async function main() {
  const [, , username, password] = process.argv;
  if (!username || !password) {
    console.log('Cara pakai: npm run account -- <username> <password>');
    process.exit(1);
  }
  if (password.length < 6) {
    console.log('Password minimal 6 karakter.');
    process.exit(1);
  }
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL belum diisi di file .env'); process.exit(1);
  }

  const pool = getPool();
  try {
    // pastikan tabel ada (aman dijalankan berulang)
    await pool.query(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));

    const existing = await pool.query('SELECT username FROM users WHERE lower(username) = lower($1)', [username]);
    if (existing.rows.length) {
      await pool.query('UPDATE users SET password_hash = $2 WHERE username = $1',
        [existing.rows[0].username, hashPassword(password)]);
      console.log('Password untuk akun "' + existing.rows[0].username + '" berhasil diperbarui.');
    } else {
      await pool.query('INSERT INTO users (username, password_hash) VALUES ($1, $2)', [username, hashPassword(password)]);
      console.log('Akun "' + username + '" berhasil dibuat.');
    }
    const total = (await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n;
    console.log('Total akun terdaftar sekarang: ' + total);
  } catch (err) {
    console.error('Gagal:', err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
main();
