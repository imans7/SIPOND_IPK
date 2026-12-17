-- Schema SIPOND untuk Neon (PostgreSQL). Aman dijalankan berulang (IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS users (
  username      TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_idx ON users (lower(username));

CREATE TABLE IF NOT EXISTS items (
  seq                 BIGSERIAL UNIQUE,            -- menjaga urutan asli data
  id                  TEXT PRIMARY KEY,
  name                TEXT NOT NULL,
  location            TEXT NOT NULL DEFAULT '',
  tempat              TEXT NOT NULL DEFAULT '',
  mata                TEXT NOT NULL DEFAULT '',
  papan               TEXT NOT NULL DEFAULT '',
  rak                 TEXT NOT NULL DEFAULT '',
  manual_no           TEXT NOT NULL DEFAULT '',
  customer            TEXT NOT NULL DEFAULT '',
  note                TEXT NOT NULL DEFAULT '',
  image_url           TEXT NOT NULL DEFAULT '',    -- URL Cloudinary
  stock               INTEGER NOT NULL DEFAULT 1,
  available           INTEGER NOT NULL DEFAULT 1,
  status              TEXT NOT NULL DEFAULT 'tersedia'
                      CHECK (status IN ('tersedia','dipinjam','discontinued')),
  unit                TEXT NOT NULL DEFAULT 'unit',
  discontinue_reason  TEXT NOT NULL DEFAULT '',
  discontinue_history JSONB NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS items_customer_lower_idx ON items (lower(customer));

CREATE TABLE IF NOT EXISTS transactions (
  seq                 BIGSERIAL UNIQUE,            -- seq lebih besar = lebih baru
  code                TEXT PRIMARY KEY,
  operator            TEXT NOT NULL,
  customer            TEXT NOT NULL,
  spk                 TEXT NOT NULL,
  product             TEXT NOT NULL,
  item_id             TEXT NOT NULL,               -- sengaja tanpa FK: riwayat tetap ada walau pisau dihapus
  item_detail         TEXT NOT NULL DEFAULT '',
  manual_no           TEXT NOT NULL DEFAULT '',
  location            TEXT NOT NULL DEFAULT '',
  qty                 INTEGER NOT NULL DEFAULT 1,
  date                TEXT NOT NULL,               -- 'YYYY-MM-DD' (teks, tanpa konversi zona waktu)
  time                TEXT NOT NULL DEFAULT '',
  voucher_count       INTEGER NOT NULL DEFAULT 1,
  admin_copy_printed  BOOLEAN NOT NULL DEFAULT false,
  status              TEXT NOT NULL DEFAULT 'dipinjam' CHECK (status IN ('dipinjam','dikembalikan')),
  return_date         TEXT,
  return_time         TEXT,
  note                TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS transactions_item_idx ON transactions (item_id);
CREATE INDEX IF NOT EXISTS transactions_customer_lower_idx ON transactions (lower(customer));
