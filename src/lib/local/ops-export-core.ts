// The pure half of the /ops table exports (Bookings, Listings, Users, Payments):
// which sections exist, how the optional date range is read, and how a date range
// becomes SQL.
//
// DELIBERATELY free of runtime imports, like the other *-core modules, so
// `node --test` can load it directly. ops-export.ts holds the queries.

/** Each section and the staff module that guards it: the same module its page needs,
 *  so nobody can download a table they cannot open. */
export const EXPORT_MODULES = {
  bookings: 'bookings',
  listings: 'listings',
  users: 'users',
  payments: 'payments',
} as const
export type ExportSection = keyof typeof EXPORT_MODULES

/** Refuse, rather than silently truncate, past this many rows on one sheet. An
 *  operator who asked for everything must not be handed part of it unannounced. */
export const MAX_EXPORT_ROWS = 50_000

export function isExportSection(value: string): value is ExportSection {
  return Object.prototype.hasOwnProperty.call(EXPORT_MODULES, value)
}

/** Bad input. The route maps this to HTTP 400. */
export class ExportInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ExportInputError'
  }
}

export interface ExportRange {
  /** 'YYYY-MM-DD', inclusive, or null for no lower bound. */
  from: string | null
  /** 'YYYY-MM-DD', inclusive, or null for no upper bound. */
  to: string | null
}

function optionalDate(raw: string | null, label: string): string | null {
  const v = (raw ?? '').trim()
  if (!v) return null
  const d = /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : null
  // The round trip catches 2026-02-31, which Date rolls over into March.
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) {
    throw new ExportInputError(`${label} must be a real date (YYYY-MM-DD)`)
  }
  return v
}

/** Both ends are optional: no dates means every row. */
export function parseExportRange(get: (key: string) => string | null): ExportRange {
  const from = optionalDate(get('from'), 'From')
  const to = optionalDate(get('to'), 'To')
  if (from && to && from > to) throw new ExportInputError('From must be on or before To')
  return { from, to }
}

/**
 * Clauses limiting `column` (a timestamptz) to the range, in UTC because that is how
 * the exported timestamps are printed. `column` is always a literal from
 * ops-export.ts, never input; the dates are bound.
 */
export function rangeWhere(
  column: string,
  range: ExportRange,
  startIndex = 1,
): { clauses: string[]; params: string[] } {
  const clauses: string[] = []
  const params: string[] = []
  if (range.from) {
    params.push(range.from)
    clauses.push(`(${column} AT TIME ZONE 'UTC') >= $${startIndex + params.length - 1}::date`)
  }
  if (range.to) {
    params.push(range.to)
    // Widened to the whole final day.
    clauses.push(`(${column} AT TIME ZONE 'UTC') < ($${startIndex + params.length - 1}::date + interval '1 day')`)
  }
  return { clauses, params }
}

/** quickin-bookings-2026-01-01-to-2026-03-31, or `all-<today>` with no range. */
export function exportBaseName(section: ExportSection, range: ExportRange, today: string): string {
  if (!range.from && !range.to) return `quickin-${section}-all-${today}`
  return `quickin-${section}-${range.from ?? 'start'}-to-${range.to ?? today}`
}
