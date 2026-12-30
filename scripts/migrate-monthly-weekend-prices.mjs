// Weekend price per month.
//  - listings.monthly_weekend_prices: jsonb { "1".."12": weekendNightlyPrice }.
// Per-night precedence: host calendar → this month's weekend rate → weekend_price
// → monthly_prices[month] → price_per_night.
// Idempotent. Run BEFORE deploying the backend that reads the column.
//   node scripts/migrate-monthly-weekend-prices.mjs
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
ALTER TABLE listings ADD COLUMN IF NOT EXISTS monthly_weekend_prices jsonb NOT NULL DEFAULT '{}'::jsonb;
`

;(async () => {
  await pool.query(DDL)
  const { rowCount } = await pool.query(
    `SELECT 1 FROM information_schema.columns WHERE table_name='listings' AND column_name='monthly_weekend_prices'`
  )
  console.log('listings.monthly_weekend_prices:', rowCount ? '✅' : '❌')
  await pool.end()
})().catch(async (e) => {
  console.error('migration failed:', e.message)
  try { await pool.end() } catch {}
  process.exit(1)
})
