// Account approval: new accounts wait for an admin — see
// src/lib/local/account-approval-core.ts.
//   node scripts/migrate-account-approval.mjs
// Idempotent. Runs on production builds (package.json → build) because signup and
// the first Google sign-in WRITE users.approval_required: without the column every
// new account fails with a 500.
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

;(async () => {
  // false for every existing row: accounts that already exist are never back-filled.
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS approval_required boolean NOT NULL DEFAULT false`)
  console.log('users.approval_required: ✅')
  await pool.end()
})().catch(async (e) => {
  console.error('migration failed:', e.message)
  try { await pool.end() } catch {}
  process.exit(1)
})
