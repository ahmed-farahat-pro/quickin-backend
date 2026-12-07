// Typed areas: the /ops hide/merge overrides for areas hosts type under "Other"
// in Add Listing (2026-12-07). See src/lib/local/area-core.ts.
//
// Adds ONE table, area_overrides: one row per area KEY (areaKey() in area-core.ts)
//   status 'hidden' → off the explore rail, listings found under the catch-all "Other"
//   status 'merged' → an alias: its listings were moved to merge_into, and the next
//                     host who types the name is redirected there on save
//
// Typed areas themselves need NO migration: they live in listings.region, the
// column the curated regions already use. Until this runs, typed areas still
// save and still appear on the rail; only the /ops Hide and Merge buttons answer
// "run migrate-areas.mjs first".
//
// Idempotent, safe on prod.
//   node quickin-backend/scripts/migrate-areas.mjs
import pg from 'pg'
import { readFileSync } from 'node:fs'

function databaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL
  const env = readFileSync(new URL('../.env', import.meta.url), 'utf8')
  const m = env.match(/^DATABASE_URL=(.*)$/m)
  if (!m) throw new Error('DATABASE_URL not set and not found in quickin-backend/.env')
  return m[1].trim().replace(/^["']|["']$/g, '')
}

const pool = new pg.Pool({ connectionString: databaseUrl(), ssl: /localhost|127\.0\.0\.1/.test(databaseUrl()) ? false : { rejectUnauthorized: false } })

await pool.query(`
CREATE TABLE IF NOT EXISTS area_overrides (
  key         text PRIMARY KEY,
  status      text NOT NULL CHECK (status IN ('hidden', 'merged')),
  merge_into  text,
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'merged') = (merge_into IS NOT NULL))
);
`)
console.log('✅ area_overrides ready')
await pool.end()
