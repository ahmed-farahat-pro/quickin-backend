// Host-set check-in / check-out times on a listing.
//  - listings.check_in_time  text NOT NULL DEFAULT '14:00'
//  - listings.check_out_time text NOT NULL DEFAULT '12:00'
// "HH:MM", 24-hour. The DEFAULT backfills every existing listing. Idempotent.
// Apply BEFORE deploying: every listing and booking read selects both columns.
//   node scripts/migrate-check-times.mjs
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
ALTER TABLE listings ADD COLUMN IF NOT EXISTS check_in_time  text NOT NULL DEFAULT '14:00';
ALTER TABLE listings ADD COLUMN IF NOT EXISTS check_out_time text NOT NULL DEFAULT '12:00';
`

;(async () => {
  await pool.query(DDL)
  const { rows } = await pool.query(
    `SELECT column_name, column_default FROM information_schema.columns
      WHERE table_name='listings' AND column_name IN ('check_in_time','check_out_time') ORDER BY column_name`
  )
  console.log('listings check times:', rows.length === 2 ? '✅' : '❌', rows.map((r) => `${r.column_name}=${r.column_default}`).join(', '))
  await pool.end()
})().catch(async (e) => {
  console.error('migration failed:', e.message)
  try { await pool.end() } catch {}
  process.exit(1)
})
