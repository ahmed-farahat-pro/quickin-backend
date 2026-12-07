// Check-in / check-out times a host sets on a listing.
//
// Stored as `listings.check_in_time` / `listings.check_out_time`, both `text` in
// 24-hour "HH:MM" form (e.g. "14:00"). Text rather than Postgres `time` so the
// value travels to every client exactly as the host chose it — a `time` column
// reads back as "14:00:00" and every client would have to trim it.
//
// Defaults: check-in 14:00, check-out 12:00 — the column DEFAULTs, so every
// listing written before the feature (and any create that omits them) carries
// these.
//
// Accepted input: "H:MM" or "HH:MM" (also "HH:MM:SS", seconds dropped — what a
// browser <input type="time" step=…> or a `time` value may hand over), 00:00–23:59.
// Anything else is refused rather than guessed at.
//
// No relative imports, so `node --test` can load this file directly. db.ts
// imports it, never the reverse.

export const DEFAULT_CHECK_IN_TIME = '14:00'
export const DEFAULT_CHECK_OUT_TIME = '12:00'

export type CheckTimeResult = { ok: true; value: string } | { ok: false }

const TIME_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/

/** Normalize a host-supplied time to "HH:MM", or refuse it. */
export function normalizeCheckTime(input: unknown): CheckTimeResult {
  if (typeof input !== 'string') return { ok: false }
  const m = TIME_RE.exec(input.trim())
  if (!m) return { ok: false }
  const h = Number(m[1])
  const min = Number(m[2])
  const sec = m[3] === undefined ? 0 : Number(m[3])
  if (h > 23 || min > 59 || sec > 59) return { ok: false }
  return { ok: true, value: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}` }
}

/**
 * The create door: absent (undefined / null / '') → the default; anything else
 * must be a valid time. Returns null for an invalid value so the caller can name
 * the field in its 400.
 */
export function resolveCreateCheckTime(input: unknown, fallback: string): string | null {
  if (input === undefined || input === null || (typeof input === 'string' && !input.trim())) return fallback
  const r = normalizeCheckTime(input)
  return r.ok ? r.value : null
}

export function checkTimeMessage(field: 'check_in_time' | 'check_out_time'): string {
  const label = field === 'check_in_time' ? 'Check-in time' : 'Check-out time'
  return `${label} must be a time between 00:00 and 23:59 (HH:MM)`
}
