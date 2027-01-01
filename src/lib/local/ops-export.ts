// Queries behind the /ops Excel buttons on Bookings, Listings, Users and Payments.
//
// Separate from the list queries in db.ts because the pages are deliberately capped
// (300 bookings, 300 listings, 100 settled refunds) and an export is not. Money uses
// the same commission fragments as the pages, so a file and its screen agree.
import { pool } from './pool'
import { bookingCommissionSql, bookingRateSql, sqlWithCommission } from './commission-core'
import { REFUND_DUE_SQL } from './db'
import { maskTail } from './guest-identity-core'
import { buildUserListWhere, orderBySql, type UserListFilter } from './user-admin-core'
import { ExportInputError, MAX_EXPORT_ROWS, rangeWhere, type ExportRange } from './ops-export-core'
import type { XlsxSheet } from './xlsx'

type Row = Record<string, string | number | boolean | null>
/** [heading, row key, column width in characters] */
type Column = readonly [string, string, number]

const GUEST_TOTAL_SQL = `${sqlWithCommission('b.total_price', bookingRateSql())}::float8`

const stamp = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI')`
const day = (column: string) => `to_char(${column}, 'YYYY-MM-DD')`
const whereSql = (clauses: string[]) => (clauses.length ? `WHERE ${clauses.join(' AND ')}` : '')

async function fetchSheet(
  name: string,
  columns: readonly Column[],
  sql: string,
  params: unknown[],
  /** Row keys holding phone numbers this operator may only see masked. */
  maskKeys: readonly string[] = [],
): Promise<XlsxSheet> {
  // One past the ceiling, so "exactly full" and "too many" can be told apart.
  const { rows } = await pool.query<Row>(`${sql} LIMIT ${MAX_EXPORT_ROWS + 1}`, params)
  if (rows.length > MAX_EXPORT_ROWS) {
    throw new ExportInputError(
      `${name} has more than ${MAX_EXPORT_ROWS.toLocaleString('en-US')} rows. Choose a shorter date range.`,
    )
  }
  return {
    name,
    headers: columns.map(([heading]) => heading),
    widths: columns.map(([, , width]) => width),
    rows: rows.map((r) =>
      columns.map(([, key]) => (maskKeys.includes(key) ? maskTail(r[key]) : r[key] ?? null)),
    ),
  }
}

/** By the date the booking was made. */
export async function exportBookings(range: ExportRange, fullPhones: boolean): Promise<XlsxSheet[]> {
  const { clauses, params } = rangeWhere('b.created_at', range)
  return [
    await fetchSheet(
      'Bookings',
      [
        ['Reservation', 'reservation_code', 14],
        ['Status', 'status', 12],
        ['Payment', 'payment', 10],
        ['Created (UTC)', 'created', 17],
        ['Check in', 'check_in', 12],
        ['Check out', 'check_out', 12],
        ['Nights', 'nights', 8],
        ['Guest', 'guest_name', 24],
        ['Guest email', 'guest_email', 30],
        ['Guest phone', 'guest_phone', 18],
        ['Listing', 'listing', 34],
        ['Host', 'host_name', 24],
        ['Host email', 'host_email', 30],
        ['Host phone', 'host_phone', 18],
        ['Currency', 'currency', 10],
        ['Guest total', 'guest_total', 13],
        ['Host payout', 'host_payout', 13],
        ['Commission', 'commission', 13],
        ['Commission %', 'commission_percent', 13],
        ['Paid (UTC)', 'paid', 17],
        ['Cancelled (UTC)', 'cancelled', 17],
      ],
      `SELECT NULLIF(b.reservation_code, '') AS reservation_code, b.status,
              CASE WHEN b.paid_at IS NULL THEN 'unpaid' ELSE 'paid' END AS payment,
              ${stamp('b.created_at')} AS created,
              ${day('b.check_in')} AS check_in, ${day('b.check_out')} AS check_out,
              (b.check_out::date - b.check_in::date)::int AS nights,
              gu.full_name AS guest_name, gu.email AS guest_email, gu.phone AS guest_phone,
              l.title AS listing,
              hu.full_name AS host_name, hu.email AS host_email, hu.phone AS host_phone,
              COALESCE(l.currency, 'USD') AS currency,
              ${GUEST_TOTAL_SQL} AS guest_total,
              b.total_price::float8 AS host_payout,
              ${bookingCommissionSql()}::float8 AS commission,
              round((${bookingRateSql()} * 100)::numeric, 2)::float8 AS commission_percent,
              ${stamp('b.paid_at')} AS paid, ${stamp('b.cancelled_at')} AS cancelled
         FROM bookings b
         LEFT JOIN listings l ON l.id = b.listing_id
         LEFT JOIN users gu ON gu.id = b.user_id
         LEFT JOIN users hu ON hu.id = l.host_id
         ${whereSql(clauses)}
        ORDER BY b.created_at DESC, b.id`,
      params,
      fullPhones ? [] : ['guest_phone', 'host_phone'],
    ),
  ]
}

/** By the date the listing was created. */
export async function exportListings(range: ExportRange, fullPhones: boolean): Promise<XlsxSheet[]> {
  const { clauses, params } = rangeWhere('l.created_at', range)
  return [
    await fetchSheet(
      'Listings',
      [
        ['Listing', 'title', 34],
        ['Host', 'host_name', 24],
        ['Host email', 'host_email', 30],
        ['Host phone', 'host_phone', 18],
        ['Region', 'region', 18],
        ['Resort', 'resort', 24],
        ['Location', 'location', 30],
        ['Country', 'country', 14],
        ['Currency', 'currency', 10],
        ['Guest price / night', 'guest_price', 18],
        ['Host price / night', 'host_price', 18],
        ['Approval', 'approval', 12],
        ['Published', 'published', 11],
        ['Hidden by host', 'hidden_by_host', 14],
        ['Bookings', 'bookings', 10],
        ['Photos', 'photos', 9],
        ['Created (UTC)', 'created', 17],
        ['Listing ID', 'id', 38],
      ],
      `SELECT l.id, l.title, l.location, l.country, l.region,
              u.full_name AS host_name, u.email AS host_email, u.phone AS host_phone,
              COALESCE(r.name, l.resort_name) AS resort,
              COALESCE(l.currency, 'USD') AS currency,
              ${sqlWithCommission('l.price_per_night')}::float8 AS guest_price,
              l.price_per_night::float8 AS host_price,
              COALESCE(l.approval_status, 'approved') AS approval,
              CASE WHEN l.is_published THEN 'yes' ELSE 'no' END AS published,
              CASE WHEN l.unpublished_by_host THEN 'yes' ELSE 'no' END AS hidden_by_host,
              (SELECT COUNT(*) FROM bookings b WHERE b.listing_id = l.id)::int AS bookings,
              (SELECT COUNT(*) FROM listing_images li WHERE li.listing_id = l.id)::int AS photos,
              ${stamp('l.created_at')} AS created
         FROM listings l
         LEFT JOIN users u ON u.id = l.host_id
         LEFT JOIN resorts r ON r.id = l.resort_id
         ${whereSql(clauses)}
        ORDER BY l.created_at DESC, l.id`,
      params,
      fullPhones ? [] : ['host_phone'],
    ),
  ]
}

/** The Users page's own search, status, type and sort, without its paging. The date
 *  range is applied here rather than through the filter so every sheet reads a day
 *  the same way. Needs the `users` module, which is what a full phone needs. */
export async function exportUsers(filter: UserListFilter, range: ExportRange): Promise<XlsxSheet[]> {
  const list = buildUserListWhere({ ...filter, from: null, to: null })
  const dates = rangeWhere('u.created_at', range, list.params.length + 1)
  return [
    await fetchSheet(
      'Users',
      [
        ['Name', 'full_name', 24],
        ['Email', 'email', 30],
        ['Phone', 'phone', 18],
        ['Country', 'country', 14],
        ['Type', 'type', 9],
        ['Status', 'status', 11],
        ['Status reason', 'status_reason', 28],
        ['Email verified', 'email_verified', 14],
        ['ID verification', 'id_verification', 15],
        ['Listings', 'listing_count', 10],
        ['Bookings', 'booking_count', 10],
        ['Joined (UTC)', 'joined', 17],
        ['User ID', 'id', 38],
      ],
      `SELECT u.id, u.full_name, u.email, u.phone, u.country,
              CASE WHEN u.is_host THEN 'host' ELSE 'guest' END AS type,
              COALESCE(u.account_status, 'active') AS status, u.status_reason,
              CASE WHEN u.email_verified THEN 'yes' ELSE 'no' END AS email_verified,
              COALESCE((SELECT v.status FROM id_verifications v
                         WHERE v.user_id = u.id ORDER BY v.submitted_at DESC LIMIT 1), 'none') AS id_verification,
              (SELECT COUNT(*) FROM listings l WHERE l.host_id = u.id)::int AS listing_count,
              (SELECT COUNT(*) FROM bookings b WHERE b.user_id = u.id)::int AS booking_count,
              ${stamp('u.created_at')} AS joined
         FROM users u
         ${whereSql([...list.where, ...dates.clauses])}
        ORDER BY ${orderBySql(filter.sort)}, u.id`,
      [...list.params, ...dates.params],
    ),
  ]
}

const PROOF_FROM = `
         FROM payment_proofs pp
         JOIN bookings b ON b.id = pp.booking_id
         JOIN listings l ON l.id = b.listing_id
         LEFT JOIN users gu ON gu.id = b.user_id`
/** Only the newest proof of a booking is live, as on the Payments page. */
const LATEST_PROOF = `pp.id = (SELECT p2.id FROM payment_proofs p2
                                WHERE p2.booking_id = pp.booking_id
                                ORDER BY p2.submitted_at DESC LIMIT 1)`

const STAY_COLUMNS: readonly Column[] = [
  ['Reservation', 'reservation_code', 14],
  ['Listing', 'listing', 34],
  ['Guest', 'guest_name', 24],
  ['Guest email', 'guest_email', 30],
  ['Guest phone', 'guest_phone', 18],
  ['Check in', 'check_in', 12],
  ['Check out', 'check_out', 12],
  ['Booking status', 'booking_status', 15],
  ['Guest total', 'guest_total', 13],
]
const STAY_SQL = `NULLIF(b.reservation_code, '') AS reservation_code, l.title AS listing,
              gu.full_name AS guest_name, gu.email AS guest_email, gu.phone AS guest_phone,
              ${day('b.check_in')} AS check_in, ${day('b.check_out')} AS check_out,
              b.status AS booking_status, ${GUEST_TOTAL_SQL} AS guest_total`

const REFUND_COLUMNS: readonly Column[] = [
  ...STAY_COLUMNS,
  ['Refund %', 'refund_percent', 10],
  ['Refund amount', 'refund_amount', 14],
  ['Cancelled by', 'cancelled_by', 13],
  ['Cancelled (UTC)', 'cancelled', 17],
]
const REFUND_SQL = `SELECT ${STAY_SQL},
              COALESCE(b.refund_percent, 0)::int AS refund_percent,
              COALESCE(b.refund_amount, 0)::float8 AS refund_amount,
              b.cancelled_by_role AS cancelled_by, ${stamp('b.cancelled_at')} AS cancelled,
              ${stamp('b.refunded_at')} AS refunded, b.refund_reference
         FROM bookings b
         JOIN listings l ON l.id = b.listing_id
         LEFT JOIN users gu ON gu.id = b.user_id`

/**
 * The four queues on the Payments page, one sheet each, each by its own date:
 * submitted, disputed, cancelled, refunded.
 *
 * Refund sheets always carry the full phone, as the page does, because refunds are
 * sent by hand. They leave out the guest's bank details: those belong on the page
 * where the transfer is made, not in a file that gets forwarded.
 */
export async function exportPayments(range: ExportRange, fullPhones: boolean): Promise<XlsxSheet[]> {
  const submitted = rangeWhere('pp.submitted_at', range)
  const disputed = rangeWhere('pp.disputed_at', range)
  const cancelled = rangeWhere('b.cancelled_at', range)
  const refunded = rangeWhere('b.refunded_at', range)
  const mask = fullPhones ? [] : ['guest_phone']

  return Promise.all([
    fetchSheet(
      'Waiting for review',
      [
        ...STAY_COLUMNS,
        ['Amount sent', 'amount', 13],
        ['Method', 'method', 15],
        ['Submitted (UTC)', 'submitted', 17],
      ],
      `SELECT ${STAY_SQL}, COALESCE(pp.amount, ${GUEST_TOTAL_SQL})::float8 AS amount,
              pp.method, ${stamp('pp.submitted_at')} AS submitted
         ${PROOF_FROM}
         ${whereSql([`pp.status = 'submitted'`, LATEST_PROOF, ...submitted.clauses])}
        ORDER BY pp.submitted_at ASC`,
      submitted.params,
      mask,
    ),
    fetchSheet(
      'Open disputes',
      [
        ...STAY_COLUMNS,
        ['Method', 'method', 15],
        ['Reject reason', 'reject_reason', 30],
        ['Guest note', 'dispute_note', 36],
        ['Submitted (UTC)', 'submitted', 17],
        ['Disputed (UTC)', 'disputed', 17],
      ],
      `SELECT ${STAY_SQL}, pp.method, pp.reject_reason, pp.dispute_note,
              ${stamp('pp.submitted_at')} AS submitted, ${stamp('pp.disputed_at')} AS disputed
         ${PROOF_FROM}
         ${whereSql([`pp.status = 'disputed'`, LATEST_PROOF, ...disputed.clauses])}
        ORDER BY pp.disputed_at DESC NULLS LAST`,
      disputed.params,
      mask,
    ),
    fetchSheet(
      'Refunds due',
      REFUND_COLUMNS,
      `${REFUND_SQL}
         ${whereSql([REFUND_DUE_SQL, ...cancelled.clauses])}
        ORDER BY b.cancelled_at ASC NULLS LAST`,
      cancelled.params,
    ),
    fetchSheet(
      'Refunds sent',
      [...REFUND_COLUMNS, ['Refunded (UTC)', 'refunded', 17], ['Reference', 'refund_reference', 24]],
      `${REFUND_SQL}
         ${whereSql([`b.status = 'cancelled'`, 'b.refunded_at IS NOT NULL', ...refunded.clauses])}
        ORDER BY b.refunded_at DESC`,
      refunded.params,
    ),
  ])
}

/** One audit row per file. Unlike logStaffAction this may throw: a file can hold every
 *  phone number on the platform, so one that cannot be recorded is not sent. */
export async function recordOpsExport(entry: {
  staffId: string | null
  staffEmail: string | null
  detail: unknown
  ip: string | null
}): Promise<void> {
  await pool.query(
    `INSERT INTO staff_audit_log (staff_id, staff_email, action, target_type, target_id, detail, ip)
     VALUES ($1, $2, 'ops_export', NULL, NULL, $3::jsonb, $4)`,
    [entry.staffId, entry.staffEmail, JSON.stringify(entry.detail), entry.ip],
  )
}
