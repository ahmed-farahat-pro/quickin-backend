// iCal calendar sync.
//  - listing_ical_exports: one secret export token per listing (/api/ical/<token>.ics).
//  - listing_ical_feeds: the calendars a host connected from other sites.
//  - listing_external_blocks: the nights those calendars close, half-open [start, end).
// Additive and idempotent. Run BEFORE deploying the backend that reads the tables —
// search, availability and booking all read listing_external_blocks. Production builds
// run it automatically (package.json → build).
//   node scripts/migrate-ical.mjs
import pg from 'pg'
import { readFileSync } from 'node:fs'

function dbUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL
  const env = readFileSync(new URL('../.env', import.meta.url), 'utf8')
  return env.match(/^DATABASE_URL=(.*)$/m)[1].trim().replace(/^["']|["']$/g, '')
}
const _cs = dbUrl()
const _isLocal = _cs.includes('127.0.0.1') || _cs.includes('localhost')
const pool = new pg.Pool({ connectionString: _cs, ssl: _isLocal ? false : { rejectUnauthorized: false } })

const DDL = `
CREATE TABLE IF NOT EXISTS listing_ical_exports (
  listing_id uuid PRIMARY KEY REFERENCES listings(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS listing_ical_feeds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  name text NOT NULL,
  url text NOT NULL,
  last_attempt_at timestamptz,
  last_synced_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (listing_id, url)
);
CREATE INDEX IF NOT EXISTS idx_ical_feeds_attempt ON listing_ical_feeds(last_attempt_at);
CREATE TABLE IF NOT EXISTS listing_external_blocks (
  feed_id uuid NOT NULL REFERENCES listing_ical_feeds(id) ON DELETE CASCADE,
  listing_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  uid text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  PRIMARY KEY (feed_id, uid, start_date, end_date),
  CHECK (end_date > start_date)
);
CREATE INDEX IF NOT EXISTS idx_external_blocks_listing ON listing_external_blocks(listing_id, end_date);
`

;(async () => {
  await pool.query(DDL)
  console.log('✅ iCal tables ready')
  await pool.end()
})().catch(async (e) => {
  console.error('migration failed:', e.message)
  try { await pool.end() } catch {}
  process.exit(1)
})
