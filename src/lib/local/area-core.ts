// Typed areas — the "Other" answer to the Add Listing AREA question (2026-12-07).
//
// A listing's area is the `listings.region` text column. It used to be a closed
// set: the 12 curated regions in REGION_VALUES (resort-core.ts). A host in
// Siwa, Fayoum or Luxor had no answer to give and could not list. Now the area
// picker ends with "Other", which opens a text box, and the typed name is
// stored in the SAME column, so the feed filter, search and listing page keep
// working unchanged.
//
// What happens to a typed area (the decision the user made on 2026-12-07):
//   • It joins the explore rail as its own entry once it has a published
//     listing, after the 12 curated regions. Names are matched
//     case-, space-, accent- and punctuation-insensitively (`areaKey`), so 'siwa',
//     'Siwa ' and 'SIWA.' are one area, not three.
//   • /ops can HIDE one: it leaves the rail, and its listings stay live and are
//     found under one catch-all "Other" rail entry.
//   • /ops can MERGE one into another area to fix a typo ('Sewa' → 'Siwa',
//     'north cost' → North Coast). The listings move, and the old name is kept
//     as an alias, so the next host who types it lands on the right area.
//
// Pure and import-free, like resort-core.ts: `node --test` loads it directly. The
// curated list is passed IN rather than imported so the module stays leaf-level.
// The SQL half lives in areas.ts. A byte-identical copy lives in the web repo
// (scripts/check-area-core-parity.mjs keeps it that way): the web form runs
// `checkAreaName` before submitting.

/** Longest area name stored. Real places are short; this stops paste accidents. */
export const MAX_AREA_NAME = 60

/** Enough letters to be a place name. `A5` is a building, not an area. */
export const MIN_AREA_NAME_LETTERS = 2

/** The catch-all rail entry for HIDDEN typed areas. A host may not type it. */
export const OTHER_REGION_SLUG = 'other'
export const OTHER_REGION_NAME = 'Other'
export const OTHER_REGION_NAME_AR = 'أخرى'

/** Semantic icon keys. Clients fall back to a pin for any key they don't know. */
export const TYPED_AREA_ICON = 'map-pin'
export const OTHER_REGION_ICON = 'compass'

// Invisible characters people paste in without meaning to — the same set
// resort-core.ts strips. They survive a trim and render as nothing.
const INVISIBLE = /[­᠎​-‏‪-‮⁠-⁤﻿]/gu
const LETTER = /\p{L}/u

/**
 * Clean a host-typed area for DISPLAY and storage: drop invisibles, collapse
 * whitespace, trim, cap length. Capitalisation is kept, since guests see the
 * host's own spelling. Returns null for anything blank.
 */
export function normalizeAreaName(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const cleaned = input.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim().slice(0, MAX_AREA_NAME).trim()
  return cleaned.length > 0 ? cleaned : null
}

/**
 * The MATCH key. Two spellings with the same key are one area.
 *
 * Unlike resortSlug() it keeps letters in EVERY script: resortSlug keeps only
 * [a-z0-9], so an area typed in Arabic would key to '' and could never be
 * grouped, hidden or merged. Arabic spelling variants that people use
 * interchangeably are folded too: hamza-carrying alefs → ا, ة → ه, ى → ي,
 * diacritics and tatweel dropped. So 'سيوة' and 'سيوه' are one area.
 *
 * Returns '' when nothing usable is left.
 */
export function areaKey(name: unknown): string {
  return String(name ?? '')
    .replace(INVISIBLE, '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // Latin combining marks: Café → Cafe
    .replace(/[ً-ٰٟـ]/g, '') // Arabic tashkeel + tatweel
    .replace(/[آأإٱ]/g, 'ا') // آ أ إ ٱ → ا
    .replace(/ة/g, 'ه') // ة → ه
    .replace(/ى/g, 'ي') // ى → ي
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_AREA_NAME * 2)
}

/** Keys a host may never type: they would collide with the catch-all entry. */
const RESERVED_KEYS = new Set([OTHER_REGION_SLUG, areaKey(OTHER_REGION_NAME_AR), 'others'])

export type AreaNameProblemCode = 'required' | 'letters' | 'tooShort' | 'reserved'

export interface AreaNameProblem {
  code: AreaNameProblemCode
}

/**
 * Decide a host-typed area. Returns the first problem, or null when it is fine.
 * `letters` before `tooShort`, for the same reason checkResortName orders them:
 * `@@@@` should be told to use words, not to add a fifth `@`.
 */
export function checkAreaName(input: unknown): AreaNameProblem | null {
  const value = normalizeAreaName(input)
  if (!value) return { code: 'required' }
  let letters = 0
  for (const ch of value) if (LETTER.test(ch)) letters++
  if (letters === 0) return { code: 'letters' }
  if (letters < MIN_AREA_NAME_LETTERS) return { code: 'tooShort' }
  if (RESERVED_KEYS.has(areaKey(value))) return { code: 'reserved' }
  return null
}

/** The plain-English sentence the API returns. Clients localize by `code`. */
export function areaNameProblemMessage(problem: AreaNameProblem): string {
  switch (problem.code) {
    case 'required':
      return 'Please type the name of the area'
    case 'letters':
      return 'Please write the area name in words — it can’t be only symbols or numbers'
    case 'tooShort':
      return `An area name needs at least ${MIN_AREA_NAME_LETTERS} letters`
    case 'reserved':
      return 'Please type the actual name of the area'
  }
}

/** The curated region with this key, if the host typed one ('north coast', 'DAHAB'). */
export function matchCuratedRegion(input: unknown, curated: readonly string[]): string | null {
  const key = areaKey(input)
  if (!key) return null
  return curated.find((c) => areaKey(c) === key) ?? null
}

/** True when a stored region is one of the curated 12 (exact spelling). */
export function isCuratedRegion(value: unknown, curated: readonly string[]): boolean {
  return typeof value === 'string' && curated.includes(value)
}

export type AreaResolution =
  | { ok: true; region: string; typed: boolean }
  | { ok: false; problem: AreaNameProblem }

/**
 * Turn whatever the host sent as the area into the value to STORE. The order
 * matters:
 *   1. A curated region, by any spelling ('north coast' → 'North Coast').
 *   2. A name /ops merged away, followed to its target. Chains are followed
 *      (a → b → c) and cycles are cut, so a bad merge can never loop forever.
 *   3. A typed area that already exists under another spelling → THAT spelling,
 *      so the rail and the feed filter see one name, not five.
 *   4. Anything else that passes checkAreaName → the host's cleaned text.
 *
 * `merges` maps an area KEY to the area NAME it was merged into.
 * `existing` lists typed areas already stored on listings.
 */
export function resolveAreaInput(
  input: unknown,
  ctx: { curated: readonly string[]; merges?: ReadonlyMap<string, string>; existing?: readonly string[] }
): AreaResolution {
  const curatedHit = matchCuratedRegion(input, ctx.curated)
  if (curatedHit) return { ok: true, region: curatedHit, typed: false }

  const problem = checkAreaName(input)
  if (problem) return { ok: false, problem }
  const name = normalizeAreaName(input) as string

  let key = areaKey(name)
  let target: string | null = null
  const seen = new Set<string>()
  while (ctx.merges?.has(key) && !seen.has(key)) {
    seen.add(key)
    target = ctx.merges.get(key) as string
    key = areaKey(target)
  }
  if (target !== null) {
    const curatedTarget = matchCuratedRegion(target, ctx.curated)
    if (curatedTarget) return { ok: true, region: curatedTarget, typed: false }
  }

  const spelled = (ctx.existing ?? []).find((e) => areaKey(e) === key)
  if (spelled) return { ok: true, region: spelled, typed: true }
  return { ok: true, region: target ?? name, typed: true }
}

/** One stored area value with its published-listing count, as db.ts reads it. */
export interface AreaCountRow {
  region: string
  count: number | string
}

export interface TypedAreaEntry {
  key: string
  /** The spelling with the most listings: what the rail shows. */
  name: string
  /** Every stored spelling of this area: what the feed filter matches. */
  spellings: string[]
  count: number
}

export interface TypedAreaSummary {
  /** Visible typed areas, most listings first, then by name. */
  visible: TypedAreaEntry[]
  /** Hidden typed areas, which fill the catch-all "Other" rail entry. */
  hidden: TypedAreaEntry[]
}

/**
 * Group the non-curated stored areas by key and split them into the rail
 * entries and the hidden ones. A key /ops MERGED but which still has listings
 * (written before the merge reached them) is treated as hidden rather than
 * shown as its old self.
 */
export function summarizeTypedAreas(
  rows: readonly AreaCountRow[],
  curated: readonly string[],
  hiddenKeys: ReadonlySet<string>
): TypedAreaSummary {
  const byKey = new Map<string, { counts: Map<string, number>; total: number }>()
  for (const row of rows) {
    if (!row.region || isCuratedRegion(row.region, curated)) continue
    const key = areaKey(row.region)
    if (!key) continue
    const n = Number(row.count) || 0
    const entry = byKey.get(key) ?? { counts: new Map(), total: 0 }
    entry.counts.set(row.region, (entry.counts.get(row.region) ?? 0) + n)
    entry.total += n
    byKey.set(key, entry)
  }
  const visible: TypedAreaEntry[] = []
  const hidden: TypedAreaEntry[] = []
  for (const [key, entry] of byKey) {
    const spellings = [...entry.counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    const item = { key, name: spellings[0][0], spellings: spellings.map(([s]) => s), count: entry.total }
    if (hiddenKeys.has(key) || RESERVED_KEYS.has(key)) hidden.push(item)
    else if (entry.total > 0) visible.push(item)
  }
  const order = (a: TypedAreaEntry, b: TypedAreaEntry) => b.count - a.count || a.name.localeCompare(b.name)
  return { visible: visible.sort(order), hidden: hidden.sort(order) }
}

/** True when a feed `?region=` value means the catch-all entry. */
export function isOtherRegion(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const key = areaKey(value)
  return key === OTHER_REGION_SLUG || key === areaKey(OTHER_REGION_NAME_AR)
}
