// Which bookings hold a listing's dates — the single rule behind every calendar,
// every search filter and the clash check that refuses a reservation.
//
// Pure, and DELIBERATELY free of runtime imports, so `node --test` can load it
// directly. db.ts imports this; never the reverse. See README → Testing.
//
// The rule, in one line: **only an ACCEPTED stay holds dates.**
//
// It used to be "anything that isn't cancelled" (and, in a couple of places,
// "anything that isn't cancelled or rejected"), which quietly handed the dates to
// whoever asked FIRST rather than to whoever the host actually said yes to. Guest
// A sends a request, the host has not looked at it yet, and Guest B is already
// told the chalet is taken — for a stay that may never happen. A request is an
// ask, not a claim; the host's acceptance is what turns it into one.

/** `bookings.status` values that make a night unavailable to everyone else.
 *
 *  - `pending`   — a REQUEST. Holds nothing: any number of guests may ask for the
 *                  same nights, and the host picks one.
 *  - `confirmed` — the host said yes. This is what holds the dates.
 *  - `completed` — a stay that already happened; it still owns its nights.
 *  - `rejected` / `cancelled` — over. They never hold anything. */
export const DATE_HOLDING_STATUSES = ['confirmed', 'completed'] as const
export type DateHoldingStatus = (typeof DATE_HOLDING_STATUSES)[number]

/** Does a booking in this status take its nights off the market? */
export function holdsDates(status: unknown): boolean {
  const v = String(status ?? '').trim().toLowerCase()
  return (DATE_HOLDING_STATUSES as readonly string[]).includes(v)
}

/**
 * The same rule as SQL, so no query can spell it differently. `alias` is the
 * table alias the `status` column hangs off (`''` for an unaliased `FROM bookings`).
 *
 * Written from DATE_HOLDING_STATUSES rather than typed out, so the list can never
 * disagree with `holdsDates`.
 */
export function holdsDatesSql(alias = 'b'): string {
  const col = alias ? `${alias}.status` : 'status'
  return `${col} IN (${DATE_HOLDING_STATUSES.map((s) => `'${s}'`).join(', ')})`
}

/**
 * SQL: every span a listing is closed for without a QuickIn booking — ranges the host
 * blocked, plus nights imported from calendars they connected (ical.ts). Use it as a
 * table, `FROM ${CLOSED_SPANS_SQL} bd`, wherever the question is "can this night be
 * sold?". Only code that EDITS the host's own blocks reads listing_blocked_dates.
 *
 * `external` is true for an imported night, which the host cannot open from here.
 */
export const CLOSED_SPANS_SQL = `(
  SELECT id::text AS id, listing_id, start_date, end_date, note, false AS external
    FROM listing_blocked_dates
  UNION ALL
  SELECT 'ical-' || md5(concat_ws('|', feed_id, uid, start_date, end_date)) AS id, listing_id, start_date, end_date, NULL::text AS note, true AS external
    FROM listing_external_blocks)`

/**
 * SQL: is this pending request unacceptable right now because the host has already
 * accepted someone else for overlapping nights? Drives `accept_blocked` on the host
 * inbox and keeps the unanswered-request sweep from chasing a host who cannot answer.
 *
 * The request itself stays pending — it is only declined once the accepted guest's
 * payment is confirmed (db.ts → declineDisplacedRequests).
 */
export function acceptBlockedSql(alias = 'b'): string {
  return `(${alias}.status = 'pending' AND EXISTS (
    SELECT 1 FROM bookings held
     WHERE held.listing_id = ${alias}.listing_id AND held.id <> ${alias}.id
       AND ${holdsDatesSql('held')}
       AND held.check_in < ${alias}.check_out AND held.check_out > ${alias}.check_in))`
}

/** Payment states that mean money was confirmed at some point. */
const SETTLED_PAYMENT_STATES = ['paid', 'refunded', 'voided'] as const

/**
 * May the host call off a reservation they accepted? Only until the payment is
 * CONFIRMED. A transfer screenshot still under review does not lock it: if that
 * transfer turns out to be real, the guest is owed all of it back and the booking
 * lands in the /ops refunds queue.
 */
export function hostCanCancel(b: {
  status?: string | null
  payment_status?: string | null
  paid_at?: string | null
}): boolean {
  if (String(b.status ?? '').trim().toLowerCase() !== 'confirmed' || b.paid_at) return false
  const state = String(b.payment_status ?? 'unpaid').trim().toLowerCase()
  return !(SETTLED_PAYMENT_STATES as readonly string[]).includes(state)
}

/** The same rule as SQL. */
export function hostCanCancelSql(alias = 'b'): string {
  return `(${alias}.status = 'confirmed' AND ${alias}.paid_at IS NULL
    AND COALESCE(${alias}.payment_status, 'unpaid') NOT IN (${SETTLED_PAYMENT_STATES.map((s) => `'${s}'`).join(', ')}))`
}

/**
 * Do two half-open date ranges [start, end) collide?
 *
 * Half-open is what makes a same-day turnover legal: one guest checking out on the
 * 10th and another checking in on the 10th do NOT overlap. ISO `YYYY-MM-DD`
 * strings compare correctly, which is why the SQL can use the same `<` / `>`.
 */
export function rangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart < bEnd && aEnd > bStart
}

/**
 * Thrown when dates that were free when the guest asked are not free any more —
 * the host accepting a second request over nights they already gave away, or
 * accepting one over a range they have since blocked on their own calendar.
 *
 * Its own type because the caller has to answer `409`, not `500`: nothing is
 * broken, the answer is simply no.
 */
export class BookingConflictError extends Error {
  constructor(message = 'Those dates are no longer available') {
    super(message)
    this.name = 'BookingConflictError'
  }
}
