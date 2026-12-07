// Typed areas, the SQL half. The rules live in area-core.ts (pure, unit-tested).
//
// A typed area is stored in `listings.region`, the same column the 12 curated
// regions use. The one table this adds is `area_overrides`
// (scripts/migrate-areas.mjs): one row per area KEY that /ops has hidden or
// merged. Until that migration runs, every read here treats the table as empty
// (42P01), so typed areas still save and still show on the rail. Only the
// /ops hide/merge actions need it.
import { pool } from './pool'
import { REGION_VALUES } from './resort-core'
import {
  areaKey,
  resolveAreaInput,
  summarizeTypedAreas,
  matchCuratedRegion,
  areaNameProblemMessage,
  type AreaCountRow,
  type TypedAreaSummary,
} from './area-core'

const CURATED: readonly string[] = REGION_VALUES

export class AreaInputError extends Error {
  code: string
  constructor(message: string, code: string) {
    super(message)
    this.code = code
  }
}

interface OverrideRow {
  key: string
  status: 'hidden' | 'merged'
  merge_into: string | null
}

function isMissingTable(err: unknown): boolean {
  return (err as { code?: string })?.code === '42P01'
}

/** Every override, or none before migrate-areas.mjs has run. */
async function loadOverrides(): Promise<OverrideRow[]> {
  try {
    const { rows } = await pool.query<OverrideRow>(`SELECT key, status, merge_into FROM area_overrides`)
    return rows
  } catch (err) {
    if (isMissingTable(err)) return []
    throw err
  }
}

/** The typed (non-curated) area spellings already stored on any listing. */
async function storedTypedAreas(): Promise<string[]> {
  const { rows } = await pool.query<{ region: string }>(
    `SELECT DISTINCT region FROM listings WHERE region IS NOT NULL AND NOT (region = ANY($1::text[]))`,
    [CURATED]
  )
  return rows.map((r) => r.region)
}

/**
 * The value to store for whatever the host sent as the area. Throws
 * AreaInputError (→ 400 with `code`) for a typed name that isn't a name.
 * Blank input returns null: "no area" is a completeness question, answered
 * elsewhere (listing-completeness-policy.ts).
 */
export async function resolveListingArea(input: unknown): Promise<string | null> {
  if (input === null || input === undefined || String(input).trim() === '') return null
  // The common case, a curated region, costs no queries.
  const curated = matchCuratedRegion(input, CURATED)
  if (curated) return curated
  const [overrides, existing] = await Promise.all([loadOverrides(), storedTypedAreas()])
  const merges = new Map(
    overrides.filter((o) => o.status === 'merged' && o.merge_into).map((o) => [o.key, o.merge_into as string])
  )
  const res = resolveAreaInput(input, { curated: CURATED, merges, existing })
  if (!res.ok) throw new AreaInputError(areaNameProblemMessage(res.problem), res.problem.code)
  return res.region
}

/** True for a stored region that is one of the curated 12. */
export function isCuratedArea(region: string | null | undefined): boolean {
  return typeof region === 'string' && CURATED.includes(region)
}

/** Published listing counts per typed area, split into rail-visible and hidden. */
export async function getTypedAreaSummary(): Promise<TypedAreaSummary> {
  const [{ rows }, overrides] = await Promise.all([
    pool.query<AreaCountRow>(
      `SELECT region, count(*)::int AS count FROM listings
        WHERE is_published = true AND region IS NOT NULL AND NOT (region = ANY($1::text[]))
        GROUP BY region`,
      [CURATED]
    ),
    loadOverrides(),
  ])
  return summarizeTypedAreas(rows, CURATED, new Set(overrides.map((o) => o.key)))
}

/** Every stored spelling of the typed areas that sit under the catch-all "Other". */
export async function hiddenAreaSpellings(): Promise<string[]> {
  const overrides = await loadOverrides()
  if (overrides.length === 0) return []
  const keys = new Set(overrides.map((o) => o.key))
  return (await storedTypedAreas()).filter((s) => keys.has(areaKey(s)))
}

/** Every stored spelling of one typed area, by name or key. */
export async function spellingsOfArea(nameOrKey: string): Promise<string[]> {
  const key = areaKey(nameOrKey)
  if (!key) return []
  return (await storedTypedAreas()).filter((s) => areaKey(s) === key)
}

// ---- /ops ----

export interface OpsAreaRow {
  key: string
  name: string
  spellings: string[]
  /** Published listings. */
  published: number
  /** All listings, published or not. */
  total: number
  status: 'visible' | 'hidden'
}

export interface OpsMergeRow {
  key: string
  merge_into: string
  updated_at: string | null
}

/** The /ops Areas list: every typed area on any listing, and the merge aliases. */
export async function listTypedAreasForOps(): Promise<{ areas: OpsAreaRow[]; merges: OpsMergeRow[]; regions: readonly string[]; migrated: boolean }> {
  const { rows } = await pool.query<{ region: string; published: number; total: number }>(
    `SELECT region,
            count(*) FILTER (WHERE is_published)::int AS published,
            count(*)::int AS total
       FROM listings
      WHERE region IS NOT NULL AND NOT (region = ANY($1::text[]))
      GROUP BY region`,
    [CURATED]
  )
  let overrides: (OverrideRow & { updated_at: string | null })[] = []
  let migrated = true
  try {
    overrides = (await pool.query(`SELECT key, status, merge_into, updated_at FROM area_overrides ORDER BY updated_at DESC`)).rows
  } catch (err) {
    if (!isMissingTable(err)) throw err
    migrated = false
  }
  const hidden = new Set(overrides.filter((o) => o.status === 'hidden').map((o) => o.key))
  const byKey = new Map<string, { spellings: Map<string, number>; published: number; total: number }>()
  for (const r of rows) {
    const key = areaKey(r.region)
    if (!key) continue
    const e = byKey.get(key) ?? { spellings: new Map(), published: 0, total: 0 }
    e.spellings.set(r.region, (e.spellings.get(r.region) ?? 0) + Number(r.total))
    e.published += Number(r.published)
    e.total += Number(r.total)
    byKey.set(key, e)
  }
  const areas: OpsAreaRow[] = [...byKey.entries()].map(([key, e]) => {
    const spellings = [...e.spellings.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([s]) => s)
    return { key, name: spellings[0], spellings, published: e.published, total: e.total, status: hidden.has(key) ? 'hidden' : 'visible' }
  })
  areas.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
  const merges = overrides
    .filter((o) => o.status === 'merged' && o.merge_into)
    .map((o) => ({ key: o.key, merge_into: o.merge_into as string, updated_at: o.updated_at }))
  return { areas, merges, regions: CURATED, migrated }
}

function migrationMissing(): AreaInputError {
  return new AreaInputError('Run scripts/migrate-areas.mjs on this database first', 'notMigrated')
}

/** Hide a typed area from the rail. Its listings stay live under "Other". */
export async function hideArea(nameOrKey: string, actor: string | null): Promise<void> {
  const key = areaKey(nameOrKey)
  if (!key || matchCuratedRegion(nameOrKey, CURATED)) throw new AreaInputError('Only a typed area can be hidden', 'notTyped')
  try {
    await pool.query(
      `INSERT INTO area_overrides (key, status, merge_into, updated_by, updated_at)
       VALUES ($1, 'hidden', NULL, $2, now())
       ON CONFLICT (key) DO UPDATE SET status = 'hidden', merge_into = NULL, updated_by = $2, updated_at = now()`,
      [key, actor]
    )
  } catch (err) {
    if (isMissingTable(err)) throw migrationMissing()
    throw err
  }
}

/** Put a hidden typed area back on the rail. */
export async function showArea(nameOrKey: string): Promise<void> {
  try {
    await pool.query(`DELETE FROM area_overrides WHERE key = $1 AND status = 'hidden'`, [areaKey(nameOrKey)])
  } catch (err) {
    if (isMissingTable(err)) throw migrationMissing()
    throw err
  }
}

/**
 * Merge a typed area into another area, which can be a curated region or another typed
 * area. Every listing under any spelling of `from` moves to `into`, and the key is
 * recorded so the next host who types it is corrected on save. Returns the
 * number of listings moved.
 */
export async function mergeArea(from: string, into: string, actor: string | null): Promise<{ moved: number; into: string }> {
  const fromKey = areaKey(from)
  if (!fromKey || matchCuratedRegion(from, CURATED)) throw new AreaInputError('Only a typed area can be merged away', 'notTyped')
  const curatedTarget = matchCuratedRegion(into, CURATED)
  let target: string
  if (curatedTarget) {
    target = curatedTarget
  } else {
    const spellings = await spellingsOfArea(into)
    if (spellings.length === 0) throw new AreaInputError('Merge into one of the 12 regions or an existing area', 'unknownTarget')
    target = spellings[0]
  }
  if (areaKey(target) === fromKey) throw new AreaInputError('An area cannot be merged into itself', 'self')

  const fromSpellings = await spellingsOfArea(from)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const moved = fromSpellings.length
      ? (await client.query(`UPDATE listings SET region = $1 WHERE region = ANY($2::text[])`, [target, fromSpellings])).rowCount ?? 0
      : 0
    await client.query(
      `INSERT INTO area_overrides (key, status, merge_into, updated_by, updated_at)
       VALUES ($1, 'merged', $2, $3, now())
       ON CONFLICT (key) DO UPDATE SET status = 'merged', merge_into = $2, updated_by = $3, updated_at = now()`,
      [fromKey, target, actor]
    )
    // Anything previously merged INTO the area being merged away now points at the
    // new target directly: shorter chains, and no dangling alias.
    await client.query(`UPDATE area_overrides SET merge_into = $1 WHERE status = 'merged' AND merge_into = ANY($2::text[])`, [
      target,
      fromSpellings.length ? fromSpellings : [from],
    ])
    await client.query('COMMIT')
    return { moved, into: target }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    if (isMissingTable(err)) throw migrationMissing()
    throw err
  } finally {
    client.release()
  }
}

/** Forget a merge alias, so the name is a typed area of its own again. */
export async function removeMergeAlias(key: string): Promise<void> {
  try {
    await pool.query(`DELETE FROM area_overrides WHERE key = $1 AND status = 'merged'`, [areaKey(key)])
  } catch (err) {
    if (isMissingTable(err)) throw migrationMissing()
    throw err
  }
}
