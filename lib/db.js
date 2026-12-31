// Database access. One Postgres connection pool per lambda instance.
import postgres from 'postgres';

let client = null;

export function db() {
  if (client) return client;
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  client = postgres(url, {
    max: 3,
    prepare: false,
    idle_timeout: 20,
    ssl: /localhost|127\.0\.0\.1/.test(url) ? false : 'require',
    onnotice: () => {},
  });
  return client;
}

export async function q(text, params = []) {
  return db().unsafe(text, params);
}

export async function one(text, params = []) {
  const rows = await q(text, params);
  return rows[0] || null;
}

let migrated = false;
export async function ensureSchema() {
  if (migrated) return;
  await q(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGSERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at TIMESTAMPTZ NOT NULL
    );
    CREATE TABLE IF NOT EXISTS children (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      age INT,
      avatar TEXT NOT NULL DEFAULT '🦉',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS runs (
      id BIGSERIAL PRIMARY KEY,
      child_id BIGINT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
      topic TEXT NOT NULL,
      level INT NOT NULL,
      started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      ended_at TIMESTAMPTZ,
      total INT NOT NULL DEFAULT 0,
      correct INT NOT NULL DEFAULT 0,
      points INT NOT NULL DEFAULT 0,
      best_streak INT NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS run_items (
      id TEXT PRIMARY KEY,
      run_id BIGINT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      idx INT NOT NULL,
      topic TEXT NOT NULL,
      prompt TEXT NOT NULL,
      choices JSONB NOT NULL,
      answer TEXT NOT NULL,
      explain TEXT NOT NULL,
      chosen TEXT,
      correct BOOLEAN,
      served_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      answered_at TIMESTAMPTZ,
      points INT NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS run_items_run ON run_items(run_id, idx);
    CREATE INDEX IF NOT EXISTS runs_child ON runs(child_id, started_at DESC);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS premium BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS premium_since TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS premium_until TIMESTAMPTZ;
    CREATE TABLE IF NOT EXISTS plus_requests (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      amount INT NOT NULL,
      reference TEXT,
      receipt TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      duration TEXT,
      note TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      decided_at TIMESTAMPTZ
    );
    ALTER TABLE plus_requests ADD COLUMN IF NOT EXISTS sender_name TEXT;
    ALTER TABLE plus_requests ADD COLUMN IF NOT EXISTS sender_phone TEXT;
    CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO app_settings (key, value) VALUES ('plus_price','1000') ON CONFLICT (key) DO NOTHING;
    INSERT INTO app_settings (key, value) VALUES ('plus_pay_url','https://ipn.eg/fatmakarora/instapay/5A5pHJ') ON CONFLICT (key) DO NOTHING;
    CREATE INDEX IF NOT EXISTS plus_requests_status ON plus_requests(status, created_at DESC);
  `);
    await q(`
    ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub_key ON users (google_sub) WHERE google_sub IS NOT NULL;
  `);

  migrated = true;
}
