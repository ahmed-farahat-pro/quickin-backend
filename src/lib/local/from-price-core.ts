// "From X / night" — the lowest nightly price a listing card advertises.
//
// A listing has one base price, but what a guest actually pays per night comes
// from the whole ladder (host calendar → weekend → month → base, see
// date-pricing-core.ts). A card showing the base price hides a cheaper September
// or an Eid discount; it is the LOWEST night that belongs on the card, prefixed
// "From" so nobody reads it as a flat rate.
//
// Decisions (user-confirmed 2026-12-02):
//   - The window is the next 12 months (FROM_PRICE_WINDOW_DAYS days, starting
//     today in Cairo). Every month rate is seen exactly once.
//   - When the guest searched with dates, the window is THOSE NIGHTS instead —
//     the cheapest night of the stay they asked about.
//   - Only AVAILABLE nights count (not booked, not blocked). When there is none
//     in the window, the card still shows the lowest night ignoring
//     availability, rather than no price at all.
//   - The price filter and "price: low to high" act on this same figure, so the
//     number on the card is the number the slider means.
//
// Self-contained on purpose (no relative imports): the unit test loads it
// directly under `node --test`. The per-night ladder SQL and the availability
// SQL are handed in by db.ts, so this file can never disagree with them.

/** Days in the default "From" window: 365 → today + the next 364 nights. */
export const FROM_PRICE_WINDOW_DAYS = 365

const ISO = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86_400_000

function isIso(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO.test(value)) return false
  const ms = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value
}

function plusDays(date: string, days: number): string {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * DAY_MS).toISOString().slice(0, 10)
}

/** Today's date in Cairo, YYYY-MM-DD — the guest's calendar, not UTC's. */
export function cairoToday(nowMs: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(nowMs))
}

/** The nights to scan, both ends INCLUSIVE (a day prices the night starting on it). */
export interface FromPriceWindow {
  start: string
  end: string
}

/**
 * Which nights the "From" price is taken over.
 *
 * A complete date search (checkOut after checkIn) → exactly the stay's nights,
 * checkIn … checkOut−1. Anything else — no dates, half a range, garbage, a
 * reversed range — → the default 12 months from today.
 */
export function fromPriceWindow(
  today: string,
  checkIn?: string | null,
  checkOut?: string | null
): FromPriceWindow {
  if (isIso(checkIn) && isIso(checkOut) && checkOut > checkIn) {
    return { start: checkIn, end: plusDays(checkOut, -1) }
  }
  return { start: today, end: plusDays(today, FROM_PRICE_WINDOW_DAYS - 1) }
}

/** One priced night as the rule sees it. */
export interface PricedNight {
  price: number
  available: boolean
}

/**
 * The TypeScript twin of fromPriceRawSql: the lowest AVAILABLE night, else the
 * lowest night at all, else null (empty window). Non-positive or non-finite
 * prices are not prices and are skipped.
 */
export function lowestNightPrice(nights: readonly PricedNight[]): number | null {
  let anyMin: number | null = null
  let availMin: number | null = null
  for (const n of nights) {
    const p = Number(n?.price)
    if (!Number.isFinite(p) || p <= 0) continue
    if (anyMin === null || p < anyMin) anyMin = p
    if (n.available && (availMin === null || p < availMin)) availMin = p
  }
  return availMin ?? anyMin
}

/**
 * SQL scalar: the lowest RAW nightly price over [startExpr, endExpr], same
 * fallback as lowestNightPrice.
 *
 * Shaped for speed — it runs once per listing on every home-page search:
 *   - The host's calendar prices are a LEFT JOIN on (listing_id, date), not a
 *     correlated lookup per night. Precedence is unchanged: a pinned day beats
 *     `seasonalSql`, exactly as sqlWithDatePrice() does (COALESCE, pin first).
 *   - Availability is folded ONCE per listing into a datemultirange of the
 *     listing's taken spans (`takenRangesSql`), then each night is a single
 *     containment test instead of two EXISTS subqueries. ~10x cheaper measured.
 *
 * `seasonalSql` must price the generate_series day `d` with the weekend -> month
 * -> base rungs (perNightSeasonalSql('d')). `takenRangesSql` must be a SELECT of
 * half-open `daterange`s, one column named `r`, for this listing's booked and
 * blocked spans — the caller owns the "which bookings hold dates" rule. All of
 * these, and the bounds (normally `$n` parameters), are SQL fragments the caller
 * controls — never user input. Needs Postgres 14+ (range_agg).
 *
 * The markup is applied by the CALLER on the result: it is monotone, so the
 * marked-up minimum is the minimum of the marked-up nights.
 */
export function fromPriceRawSql(opts: {
  startExpr: string
  endExpr: string
  seasonalSql: string
  takenRangesSql: string
  listingExpr?: string
}): string {
  const l = opts.listingExpr ?? 'l.id'
  return `(SELECT COALESCE(MIN(n.p) FILTER (WHERE n.available), MIN(n.p))
     FROM (SELECT COALESCE(fp_dp.price, (${opts.seasonalSql})) AS p,
                  NOT COALESCE(fp_t.taken @> d::date, false) AS available
             FROM generate_series((${opts.startExpr})::date, (${opts.endExpr})::date, interval '1 day') AS d
             CROSS JOIN (SELECT range_agg(fp_x.r) AS taken FROM (${opts.takenRangesSql}) fp_x) fp_t
             LEFT JOIN listing_date_prices fp_dp ON fp_dp.listing_id = ${l} AND fp_dp.date = d::date
          ) n
    WHERE n.p > 0)`
}
