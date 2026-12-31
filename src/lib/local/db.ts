import { pool } from './pool'
import { checkRoomListing, normalizeRoomAmenities, roomProblemMessage } from './listing-room-policy'
import { buildUserListWhere, hidesListings, orderBySql } from './user-admin-core'
import type { UserListFilter, AccountStatus } from './user-admin-core'
import { normalizeStatus } from './user-admin-core'
import { countOpenDisputes, oldestOpenDisputeAt } from './disputes'
import { countFlaggedUsers, oldestFlaggedAt } from './moderation'
import { countPendingIdChanges, oldestPendingIdChangeAt } from './id-changes'
import { countOpenHostResponseAlerts, oldestOpenHostResponseAlertAt } from './host-response-alerts'
import { idChangeColumnFor, idColumnFor, statusForAction } from './document-core'
import { canPay, isLiveStayPass, outcomeFor, PaymentProofError } from './payment-flow-core'
import type { PaymentReviewAction } from './payment-flow-core'
import { branchLimit, wantsKind } from './activity-core'
import type { ActivityFilter, AuditFilter } from './activity-core'
import { PAID_SQL } from './analytics-core'
import { buildSeries, bucketsFor, METRICS, publicMetrics, RANGES, windowFor } from './overview-trends-core'
import type { MetricId, MetricSpec, RangeId, SeriesPoint, TrendPayload } from './overview-trends-core'
import type { DocumentKind, VerificationAction, VerificationFilter } from './document-core'

import {
  refundPercentFor, refundAmountFor, isCancellable, normalizePolicy,
  CANCELLATION_POLICIES,
  type CancellationPolicy,
} from './cancellation-core'
import { acceptBlockedSql, BookingConflictError, CLOSED_SPANS_SQL, holdsDatesSql, hostCanCancelSql } from './availability-core'
import { cairoToday, fromPriceRawSql, fromPriceWindow } from './from-price-core'
import { resolveResortSelection } from './resorts'
import { normalizeResortName, validateResortName, REGION_VALUES } from './resort-core'
import { buildDestinationTree, findRegion, isOtherArea, type DestinationRegion, type SubAreaRow } from './destinations-core'
import { resolveListingArea, AreaInputError, getTypedAreaSummary, hiddenAreaSpellings, spellingsOfArea } from './areas'
import { isOtherRegion, OTHER_REGION_SLUG, OTHER_REGION_NAME, OTHER_REGION_NAME_AR, OTHER_REGION_ICON, TYPED_AREA_ICON } from './area-core'
import {
  PUBLISH_RESPECTING_HOST_SQL,
  goesLiveOnReactivate,
  publishOnApprovalSql,
  reactivateBlock,
} from './host-visibility-core'
import type { ReactivateBlock, VisibilityRow } from './host-visibility-core'
import { shouldAnnounceRequeue } from './listing-requeue-core'
import { storeListingPhotos } from './blob-store'
import type { PoolClient } from 'pg'
import { randomInt } from 'node:crypto'
import { createNotification } from './notifications'
import { INBOX_LIMIT, bookingThreadId, mergeInboxThreads, parseThreadId } from './inbox-core'
import type { InboxThread, InboxThreadRow } from './inbox-core'
import { sendNotificationEmail } from './mailer'
import { sendPush } from './push'
import { bookingRequestNotice, hostApplicationNotice, listingDecisionNotice, type HostNotice } from './host-event-notices-core'
import { isContactBlockedError } from './contentguard'
import { guardContent, guardSplitContent } from './moderation'
import { PAYMENT_SETTING_KEYS, normalizePaymentMethod, rowsToPaymentConfig } from './payment-config-core'
import type { PaymentConfig } from './payment-config-core'
import { isFlashConfigured } from './flash'
import { isLegacyInstapay, rowToPayoutMethod } from './payout-method-core'
import { applicantProfile, type ApplicantProfile } from './host-application-core'
import { checkName, normalizeName } from './name-policy'
import { normalizePhone } from './phone-core'
import { needsIdentityDocuments, normalizeVerificationStatus, revokesListingPrivileges } from './host-verification-core'
import { GUEST_PHONE_VISIBLE_SQL, HOST_PHONE_VISIBLE_SQL } from './host-contact-core'
import type { PayoutMethodRecord, PayoutMethodView } from './payout-method-core'
import {
  COMMISSION_RATE_KEY,
  COMMISSION_RATE_SQL,
  parseRate,
  rateToStored,
  roundUpToStep,
  sqlWithCommission,
  bookingCommissionSql } from './commission-core'
import {
  DatePriceError,
  applyBlockChange,
  assertWithinWindow,
  blockRewriteWindow,
  checkDayPrice,
  dayPriceMessage,
  daysBetween,
  isIsoDate,
  sqlWithDatePrice,
  stayDiscountFactorSql,
  stayDiscountPercentSql,
  perNightSeasonalSql,
  weekendNightSql,
} from './date-pricing-core'
import type { BlockSpan, DayStatus, PriceSource } from './date-pricing-core'
import { sqlRankingOrderBy } from './ranking-core'
import { listingRejectionMessage, normalizeListingReviewNote } from './listing-review-note-core'
import { normalizeListingTitle, validateListingTitle } from './listing-title-policy'
import {
  checkListingCompleteness,
  checkListingEdit,
  listingCompletenessProblemMessage,
  MIN_LISTING_PHOTOS,
} from './listing-completeness-policy'
import type { ListingCurrentState } from './listing-completeness-policy'
import {
  checkListingCapacity,
  listingCapacityProblemMessage,
  parseCapacity,
} from './listing-capacity-policy'
import type { ListingCapacityField } from './listing-capacity-policy'
import { checkOwnershipDoc, ownershipDocProblemMessage } from './ownership-doc-core'
import { identityState, type IdentityState } from './signup-identity-core'
import { profileCompletion, type ProfileCompletion } from './profile-completion-core'
import {
  DEFAULT_CHECK_IN_TIME,
  DEFAULT_CHECK_OUT_TIME,
  normalizeCheckTime,
  resolveCreateCheckTime,
  checkTimeMessage,
} from './check-times-core'
import {
  checkMonthlyPrices,
  checkWeekendPrice,
  monthPriceMessage,
  resolveWeekendSchedule,
  weekendDaysMessage,
  weekendPriceMessage,
  anyWeekendRate,
} from './listing-pricing-core'

export type { PaymentConfig }

const WEB_URL = process.env.WEB_URL || 'https://quickin-frontend.vercel.app'

/** Feed row + phone push (+ email when the notice carries one) for a host event.
 *  Best-effort end to end: a failed push or email never undoes the decision. */
async function deliverHostNotice(userId: string, n: HostNotice): Promise<void> {
  await createNotification(userId, { type: n.type, title: n.title, body: n.body, link: n.link })
  await sendPush(userId, { title: n.pushTitle, body: n.pushBody, link: n.link }).catch(() => {})
  if (!n.email) return
  try {
    const { rows } = await pool.query(`SELECT email FROM users WHERE id = $1`, [userId])
    const to = rows[0]?.email as string | undefined
    if (to) {
      await sendNotificationEmail(to, n.email.subject, n.email.heading, n.email.paragraphs,
        { label: n.email.ctaLabel, url: `${WEB_URL}${n.link}` })
    }
  } catch (e) {
    console.error('host notice email failed (ignored):', e)
  }
}

// Look up a user's email for transactional notifications (best-effort).
async function userEmail(id: string): Promise<string | null> {
  if (!/^[0-9a-fA-F-]{36}$/.test(id)) return null
  try {
    const { rows } = await pool.query(`SELECT email FROM users WHERE id = $1`, [id])
    return rows[0]?.email ?? null
  } catch {
    return null
  }
}

// Data access via node-postgres (parameterized queries). Works locally and on
// Vercel/Neon. No Supabase, no psql CLI.

const isUuid = (s: string) => /^[0-9a-fA-F-]{36}$/.test(s)
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s)

export interface ListingImage {
  /** listing_images.id — what the photo add/delete/reorder endpoints address. */
  id: string
  url: string
  order: number
}

export interface Listing {
  id: string
  title: string
  description: string | null
  location: string | null
  country: string | null
  /** Guest projection: commission-inclusive. Host projection: the host's raw
   *  price. See LISTING_COLS vs LISTING_COLS_HOST. */
  price_per_night: number
  weekend_price: number | null
  /** SEARCH/WISHLIST READS ONLY. The lowest guest (commission-inclusive) nightly
   *  price over the searched stay or the next 12 months, available nights first —
   *  what a card shows as "From X / night". See from-price-core.ts. Absent on
   *  single-listing reads; clients fall back to price_per_night. */
  from_price?: number
  /** Which weekdays `weekend_price` is charged on (0=Sun … 6=Sat), or null when
   *  the host never chose — the ladder then falls back to DEFAULT_WEEKEND_DAYS
   *  (Fri+Sat). NOT a price, so it is identical in both projections: a guest
   *  needs it to preview which nights cost more, exactly as the host does. */
  weekend_days: number[] | null
  monthly_prices: Record<string, number>
  /** Weekend nightly rate per month, "1".."12". Beats `weekend_price` in the
   *  months it names. Same projection as the other prices. */
  monthly_weekend_prices: Record<string, number>
  /** The commission rate these prices were projected with (0.1 = 10%). */
  commission_rate?: number
  /** Host projection only — what a guest is quoted for the same nights. */
  guest_price_per_night?: number
  guest_weekend_price?: number | null
  guest_monthly_prices?: Record<string, number>
  guest_monthly_weekend_prices?: Record<string, number>
  currency: string
  bedrooms: number | null
  beds: number | null
  bathrooms: number | null
  max_guests: number | null
  property_type: string | null
  region: string | null
  /** The catalog resort this listing belongs to, or null when the host typed
   *  their own (see `resort`). Region is derived from it. */
  resort_id?: string | null
  /** Display name: the catalog resort's name, or the host's free text.
   *  Free text still shows to guests as typed while it awaits moderation. */
  resort?: string | null
  cancellation_policy: string
  /** Host-set arrival / departure times, 24-hour "HH:MM" (defaults 14:00 / 12:00).
   *  Not money, so identical in both projections. See check-times-core.ts. */
  check_in_time: string
  check_out_time: string
  approval_status: string
  /** The operator's reason for rejecting this listing, or null when they gave none
   *  (the note is optional) — see listing-review-note-core.ts. HOST PROJECTION ONLY:
   *  staff-authored text about the host, never part of a guest read. Cleared when the
   *  listing goes back into the queue, so it always describes the CURRENT rejection.
   *  The mobile host dashboards render it under the "Rejected" badge. */
  review_note?: string | null
  weekly_discount: number
  monthly_discount: number
  /** Whether guests can see the listing. False covers all four takedown reasons —
   *  the flags below say which. */
  is_published: boolean
  /** HOST PROJECTION ONLY. The host took this listing down themselves; the only
   *  one of the four flags they can clear. See host-visibility-core.ts. */
  unpublished_by_host?: boolean
  /** HOST PROJECTION ONLY. An account block hid it. */
  unpublished_by_admin?: boolean
  /** HOST PROJECTION ONLY. The identity gate hid it. */
  unpublished_by_verification?: boolean
  /** HOST PROJECTION ONLY. Booking requests still waiting on this host — the
   *  number a deactivate would decline. */
  pending_request_count?: number
  /** HOST PROJECTION ONLY. True when a proof-of-ownership document is stored —
   *  never the document itself, which is admin-only. The ownership doc is
   *  optional at create time, so this is what tells a host dashboard whether to
   *  offer "Upload ownership document" or "Re-upload ownership document". */
  has_ownership_doc?: boolean
  host_id: string | null
  host_name: string | null
  host_verified: boolean
  is_guest_favorite: boolean
  listing_code: string | null
  lat: number | null
  lng: number | null
  rating: number
  review_count: number
  created_at: string | null
  listing_images: ListingImage[]
}

// The coarse, host-picked areas Quick In covers. The host chooses one of these
// first; search can filter by it (chips) and it's matched by free-text too.
export const REGIONS = REGION_VALUES
export type Region = (typeof REGIONS)[number]

export type ListingSort = 'recommended' | 'price_asc' | 'price_desc' | 'newest'

export interface SearchFilters {
  /** Free text — matched across title, location, region and country. */
  q?: string
  /** Back-compat alias for q (the explore bar still sends `location`). */
  location?: string
  /** Exact region chip (one of REGIONS, or its slug from REGION_META). */
  region?: string
  /** Sub-area chip: a resort's slug (see destinations-core.ts). Narrows within
   *  the region; an unknown slug matches nothing rather than being ignored. */
  area?: string
  /** All published listings by a given host (for "more from this host"). */
  host?: string
  guests?: number
  checkIn?: string
  checkOut?: string
  minPrice?: number
  maxPrice?: number
  propertyType?: string
  /** Listings must have ALL of these amenities. */
  amenities?: string[]
  /** Map viewport bounds for "search this area". */
  bbox?: { minLat: number; minLng: number; maxLat: number; maxLng: number }
  sort?: ListingSort
}

export interface Booking {
  id: string
  listing_id: string
  /** The booked listing's property_type ('Room' = a private room, see listing-room-policy.ts). */
  listing_property_type?: string | null
  /** The booked listing's amenities — carries the room's bathroom tag. */
  listing_amenities?: string[]
  user_id: string
  check_in: string
  check_out: string
  guests: number
  /** COMMISSION-INCLUSIVE — what the guest owes. The host's raw stay total is
   *  what the column stores; it surfaces only as `host_payout`, below. */
  total_price: number
  /** The rate this booking was priced at, snapshotted when it was taken. */
  commission_rate?: number | null
  /** Host-only readers (getHostBookings) — the raw amount the host is owed. */
  host_payout?: number
  status: string
  created_at: string
  title: string
  location: string | null
  region: string | null
  image: string | null
  reservation_code: string | null
  host_id: string | null
  payment_status: string
  paid_at: string | null
  /** The host's phone — non-null only once the booking is confirmed AND paid. */
  host_phone: string | null
  /** 'instapay' once a transfer screenshot is submitted (else null / legacy value). */
  payment_method: string | null
  /** Latest payment_proofs row status: submitted | approved | rejected | disputed (null = no proof). */
  payment_proof_status: string | null
  payment_submitted_at: string | null
  payment_reject_reason: string | null
  host_notes: string | null
  amenities: string[]
  cancellation_policy: string
  /** The listing's CURRENT check-in / check-out times ("HH:MM"). Live, not
   *  snapshotted: a host who moves check-in should reach guests already booked. */
  check_in_time: string
  check_out_time: string
  cancelled_at: string | null
  refund_percent: number | null
  /** The money owed back on cancellation, from `refund_amount`. `null` until cancelled. */
  refund_amount: number | null
  /** When that refund was actually SENT, from `refunded_at`. `null` while still due —
   *  a cancellation records what is owed, a human in /ops settles it. */
  refunded_at: string | null
  promo_code: string | null
  promo_discount: number | null
}

// ---- Price projection (platform commission) ---------------------------------
// A listing carries ONE price in the database: the raw amount its host set and
// is paid. What a guest is quoted is that raw price marked up by the platform
// commission (see commission-core.ts). Which of the two lands in
// `price_per_night` is decided HERE, by whether the caller asked for the guest
// projection or the host one — so no read path can forget to apply the markup,
// and no guest response can leak the host's raw price.
//
// Guest reads  → price_per_night = marked up. No raw fields at all.
// Host reads   → price_per_night = raw (this is the number the host edits and
//                PATCHes back, so a load→save round trip must not inflate it),
//                plus read-only guest_* companions for "guests pay X".

/**
 * The seasonal rungs of the ladder, below the host's calendar: weekend price
 * (Fri/Sat in Egypt) → that month's override → base. Expects `l` (listings) and
 * `d` (a generate_series date) in scope.
 */
const PER_NIGHT_SEASONAL_SQL = perNightSeasonalSql('d')

/**
 * The host's RAW price for one night `d` of a stay — the WHOLE ladder:
 *
 *     host calendar (listing_date_prices) → weekend → month → base
 *
 * A day the host pinned on their calendar beats every seasonal rule, which is
 * the entire point of the feature: "this Thursday is Eid, charge 6,000" has to
 * survive a weekend rate and a month rate that both disagree.
 *
 * Wrap it in sqlWithCommission() for the guest-facing figure. This is the SQL
 * twin of resolveNightPrice() in date-pricing-core.ts — the two must answer the
 * same number, or a client's preview and the server's charge would disagree.
 */
const PER_NIGHT_RAW_SQL = sqlWithDatePrice('d', PER_NIGHT_SEASONAL_SQL)

/** This listing's taken spans as half-open dateranges (column `r`) — accepted
 *  bookings (holdsDatesSql) and closed spans, clipped to [$start, $end]. Same
 *  rule as getListingCalendar's 'booked'/'blocked'. For fromPriceRawSql. */
function takenRangesSql(startParam: number, endParam: number): string {
  return `SELECT daterange(b.check_in, b.check_out) AS r FROM bookings b
           WHERE b.listing_id = l.id AND ${holdsDatesSql('b')}
             AND b.check_out > $${startParam}::date AND b.check_in <= $${endParam}::date
          UNION ALL
          SELECT daterange(bd.start_date, bd.end_date) FROM ${CLOSED_SPANS_SQL} bd
           WHERE bd.listing_id = l.id
             AND bd.end_date > $${startParam}::date AND bd.start_date <= $${endParam}::date`
}

/**
 * `CROSS JOIN LATERAL` exposing `fp.from_raw` — the listing's lowest RAW nightly
 * price over the nights [$startParam, $endParam], available nights first. See
 * from-price-core.ts. A LATERAL rather than a column so the price filter and the
 * price sort can read the very same figure the card shows. COALESCEd to the base
 * price so a listing can never come back priceless.
 */
export function fromPriceLateral(startParam: number, endParam: number): string {
  const raw = fromPriceRawSql({
    startExpr: `$${startParam}`,
    endExpr: `$${endParam}`,
    seasonalSql: PER_NIGHT_SEASONAL_SQL,
    takenRangesSql: takenRangesSql(startParam, endParam),
  })
  return `CROSS JOIN LATERAL (SELECT COALESCE(${raw}, l.price_per_night) AS from_raw) fp`
}

/** The guest-facing "From" price column; needs fromPriceLateral in scope. */
export const FROM_PRICE_COL = `${sqlWithCommission('fp.from_raw')}::float8 AS from_price`

/** Mark up every entry of a month → price jsonb map, dropping junk values. */
const monthlyGuestSql = (column: 'monthly_prices' | 'monthly_weekend_prices') => `COALESCE((
    SELECT jsonb_object_agg(mp.k, ${sqlWithCommission('mp.v::numeric')})
      FROM jsonb_each_text(COALESCE(l.${column}, '{}'::jsonb)) AS mp(k, v)
     WHERE mp.v ~ '^[0-9.]+$'
  ), '{}'::jsonb)`

const GUEST_PRICE_COLS = `
  ${sqlWithCommission('l.price_per_night')}::float8 AS price_per_night,
  ${sqlWithCommission('l.weekend_price')}::float8 AS weekend_price,
  ${monthlyGuestSql('monthly_prices')} AS monthly_prices,
  ${monthlyGuestSql('monthly_weekend_prices')} AS monthly_weekend_prices,
  ${COMMISSION_RATE_SQL}::float8 AS commission_rate,`

const HOST_PRICE_COLS = `
  l.price_per_night::float8 AS price_per_night,
  l.weekend_price::float8 AS weekend_price,
  COALESCE(l.monthly_prices, '{}'::jsonb) AS monthly_prices,
  COALESCE(l.monthly_weekend_prices, '{}'::jsonb) AS monthly_weekend_prices,
  ${sqlWithCommission('l.price_per_night')}::float8 AS guest_price_per_night,
  ${sqlWithCommission('l.weekend_price')}::float8 AS guest_weekend_price,
  ${monthlyGuestSql('monthly_prices')} AS guest_monthly_prices,
  ${monthlyGuestSql('monthly_weekend_prices')} AS guest_monthly_weekend_prices,
  ${COMMISSION_RATE_SQL}::float8 AS commission_rate,`

/** Everything that isn't a price — identical in both projections. */
const LISTING_COMMON_COLS = `
  l.currency,
  -- The days the weekend rate is charged on. In the COMMON block, not the price
  -- blocks, because it is a schedule rather than money: there is no host figure
  -- and guest figure of "which nights are dearer", and both sides need it — the
  -- host edit form to seed its day pills (without this it always redrew Fri+Sat
  -- over whatever the host had chosen), and the guest detail page to preview the
  -- right nights. NULL travels as NULL rather than COALESCEing to Fri+Sat here:
  -- "the host never chose" and "the host chose Fri+Sat" are different answers,
  -- and only the first may be replaced by a client's own default.
  l.weekend_days,
  l.bedrooms, l.beds, l.bathrooms, l.max_guests, l.property_type, l.region,
  l.resort_id, COALESCE((SELECT name FROM resorts WHERE id = l.resort_id), l.resort_name) AS resort,
  COALESCE(l.cancellation_policy, 'moderate') AS cancellation_policy,
  COALESCE(l.check_in_time, '14:00') AS check_in_time,
  COALESCE(l.check_out_time, '12:00') AS check_out_time,
  COALESCE(l.approval_status, 'approved') AS approval_status,
  COALESCE(l.weekly_discount, 0) AS weekly_discount,
  COALESCE(l.monthly_discount, 0) AS monthly_discount,
  l.host_id, (SELECT u.full_name FROM users u WHERE u.id = l.host_id) AS host_name,
  COALESCE((SELECT u.verification_status = 'verified' FROM users u WHERE u.id = l.host_id), false) AS host_verified,
  l.is_guest_favorite, l.listing_code, l.lat::float8 AS lat, l.lng::float8 AS lng,
  -- Whether guests can see this listing at all. In BOTH projections because the
  -- guest-facing GET /listings/:id has to answer 404 on an unpublished one and
  -- needs the flag to decide; every listing that comes back from search has it
  -- true by construction.
  COALESCE(l.is_published, false) AS is_published,
  to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
  COALESCE(l.amenities, '{}') AS amenities,
  COALESCE((SELECT round(avg(rv.rating)::numeric, 2) FROM reviews rv WHERE rv.listing_id = l.id), 0)::float8 AS rating,
  COALESCE((SELECT count(*) FROM reviews rv WHERE rv.listing_id = l.id), 0)::int AS review_count,
  COALESCE(
    (SELECT json_agg(json_build_object('id', li.id, 'url', li.url, 'order', li."order") ORDER BY li."order")
     FROM listing_images li WHERE li.listing_id = l.id), '[]'
  ) AS listing_images
`

/** Guest projection — prices include the platform commission. */
export const LISTING_COLS = `
  l.id, l.title, l.description, l.location, l.country,
  ${GUEST_PRICE_COLS}
  ${LISTING_COMMON_COLS}
`

/** Host/staff projection — prices are the host's raw amounts, with guest_*
 *  companions showing what a guest is quoted. Never serve this to a guest. */
export const LISTING_COLS_HOST = `
  l.id, l.title, l.description, l.location, l.country,
  ${HOST_PRICE_COLS}
  ${LISTING_COMMON_COLS},
  -- Deliberately NOT in LISTING_COMMON_COLS: the rejection note is staff-authored
  -- text about this host's listing and belongs to the host alone. Adding it to the
  -- shared block would publish it on every guest read of a listing.
  l.review_note,
  -- WHY the listing is down, so the host's dashboard can say so instead of
  -- showing a card that looks live and isn't, and so it only offers "Reactivate"
  -- on a listing the host themselves hid. Host-only for the same reason as
  -- review_note: these are facts about this host's standing, not about the place.
  COALESCE(l.unpublished_by_host, false) AS unpublished_by_host,
  COALESCE(l.unpublished_by_admin, false) AS unpublished_by_admin,
  COALESCE(l.unpublished_by_verification, false) AS unpublished_by_verification,
  -- What a deactivate would cost right now. Deactivating declines every request
  -- still waiting on the host, so the confirmation dialog has to be able to name
  -- the number BEFORE the host commits — which means it travels with the card,
  -- not from a second round trip fired while a modal is already open.
  (SELECT count(*) FROM bookings b WHERE b.listing_id = l.id AND b.status = 'pending')::int
    AS pending_request_count,
  -- Whether a proof-of-ownership document is on file. A BOOLEAN, never the
  -- document: that stays admin-only and is served one at a time from the audited
  -- /api/local/admin/documents/ownership/:id. The flag is what lets a host card
  -- say "Upload ownership document" instead of "Re-upload" on a listing that
  -- never had one — the document is optional at create time (it is not in
  -- LISTING_REQUIRED_FIELDS), so a listing sits in the queue as 'pending' with
  -- nothing attached, and every client used to offer to re-upload it anyway.
  (l.ownership_doc IS NOT NULL AND l.ownership_doc <> '') AS has_ownership_doc
`

export async function getListings(filters: SearchFilters = {}): Promise<Listing[]> {
  const where: string[] = ['l.is_published = true']
  // $1/$2: the nights the card's "From" price is taken over — the searched stay,
  // or the next 12 months. See from-price-core.ts.
  const win = fromPriceWindow(cairoToday(Date.now()), filters.checkIn, filters.checkOut)
  const params: unknown[] = [win.start, win.end]

  // Free text: match the term across title, location, region and country, so
  // "north coast" surfaces a whole area AND a property name still finds it.
  const q = (filters.q ?? filters.location ?? '').trim()
  if (q) {
    params.push('%' + q + '%')
    const p = params.length
    where.push(
      `(l.title ILIKE $${p} OR l.location ILIKE $${p} OR l.region ILIKE $${p} OR l.country ILIKE $${p})`
    )
  }
  // Exact region chip. A slug ('north-coast') is accepted as well as the name.
  // Since 2026-12-07 it may also be a typed area (every stored spelling of it
  // matches) or 'other', the catch-all for typed areas /ops has hidden.
  if (filters.region && filters.region.trim()) {
    const curated = findRegion(filters.region)
    if (curated) {
      params.push(curated.name)
      where.push(`l.region = $${params.length}`)
    } else if (isOtherRegion(filters.region)) {
      params.push(await hiddenAreaSpellings())
      where.push(`l.region = ANY($${params.length}::text[])`)
    } else {
      const spellings = await spellingsOfArea(filters.region)
      params.push(spellings.length ? spellings : [filters.region.trim()])
      where.push(`l.region = ANY($${params.length}::text[])`)
    }
  }
  // Sub-area chip — a catalog resort, by slug. Index: idx_listings_resort.
  if (filters.area && filters.area.trim()) {
    // 'other' is the catch-all chip: everything the catalog doesn't cover,
    // including the free text a host typed (see destinations-core.ts).
    if (isOtherArea(filters.area)) {
      where.push(`l.resort_id IS NULL`)
    } else {
      params.push(filters.area.trim().toLowerCase())
      where.push(`l.resort_id = (SELECT id FROM resorts WHERE slug = $${params.length})`)
    }
  }
  // A specific host's listings.
  if (filters.host && /^[0-9a-fA-F-]{36}$/.test(filters.host)) {
    params.push(filters.host)
    where.push(`l.host_id = $${params.length}`)
  }
  if (filters.guests && Number.isFinite(filters.guests) && filters.guests > 0) {
    params.push(Math.floor(filters.guests))
    where.push(`COALESCE(l.max_guests, 0) >= $${params.length}`)
  }
  // Price filters compare against the COMMISSION-INCLUSIVE "From" price — a
  // guest who drags the slider to 3,000 means the number they see on the card
  // ("From 3,000"), not the base rate or the host's raw price underneath it.
  if (Number.isFinite(filters.minPrice as number) && (filters.minPrice as number) >= 0) {
    params.push(filters.minPrice)
    where.push(`${sqlWithCommission('fp.from_raw')} >= $${params.length}`)
  }
  if (Number.isFinite(filters.maxPrice as number) && (filters.maxPrice as number) > 0) {
    params.push(filters.maxPrice)
    where.push(`${sqlWithCommission('fp.from_raw')} <= $${params.length}`)
  }
  if (filters.propertyType && filters.propertyType.trim()) {
    params.push(filters.propertyType.trim())
    where.push(`l.property_type ILIKE $${params.length}`)
  }
  // Has ALL the requested amenities (text[] contains).
  if (Array.isArray(filters.amenities) && filters.amenities.length > 0) {
    params.push(filters.amenities)
    where.push(`COALESCE(l.amenities, '{}') @> $${params.length}::text[]`)
  }
  // Map viewport bounds ("search this area"): keep listings inside the box.
  if (filters.bbox) {
    const { minLat, minLng, maxLat, maxLng } = filters.bbox
    if ([minLat, minLng, maxLat, maxLng].every((n) => Number.isFinite(n))) {
      params.push(minLat); const a = params.length
      params.push(maxLat); const b = params.length
      params.push(minLng); const c = params.length
      params.push(maxLng); const d = params.length
      where.push(`l.lat BETWEEN $${a} AND $${b} AND l.lng BETWEEN $${c} AND $${d}`)
    }
  }
  if (filters.checkIn && filters.checkOut && isDate(filters.checkIn) && isDate(filters.checkOut)) {
    params.push(filters.checkOut)
    const a = params.length
    params.push(filters.checkIn)
    const b = params.length
    where.push(`NOT EXISTS (
      SELECT 1 FROM bookings bk
      WHERE bk.listing_id = l.id AND ${holdsDatesSql('bk')}
        AND bk.check_in < $${a} AND bk.check_out > $${b}
    ) AND NOT EXISTS (
      SELECT 1 FROM ${CLOSED_SPANS_SQL} bd
      WHERE bd.listing_id = l.id
        AND bd.start_date < $${a} AND bd.end_date > $${b}
    )`)
  }

  // Price sorts use the raw "From" price: the markup is a monotone
  // non-decreasing transform of it, so the guest-visible order is identical.
  // Sorting by the base column instead would put "From 3,000" after "From 4,000".
  //
  // `recommended` — the default, so this is what most guests actually see — is
  // the performance ranking: guest ratings (shrunk, so one 5★ can't top a body
  // of them) plus COMPLETED stays (never a cancellation), both recency-weighted.
  // See ranking-core.ts. It replaced `is_guest_favorite DESC, created_at DESC`,
  // which is now folded in as a small bonus and the tie-break.
  const ORDER: Record<string, string> = {
    price_asc: 'fp.from_raw ASC, l.created_at DESC',
    price_desc: 'fp.from_raw DESC, l.created_at DESC',
    newest: 'l.created_at DESC',
    recommended: sqlRankingOrderBy('l'),
  }
  const orderBy = ORDER[filters.sort ?? 'recommended'] ?? ORDER.recommended

  const { rows } = await pool.query(
    `SELECT ${LISTING_COLS}, ${FROM_PRICE_COL} FROM listings l
     ${fromPriceLateral(1, 2)}
     WHERE ${where.join(' AND ')}
     ORDER BY ${orderBy}`,
    params
  )
  return rows as Listing[]
}

/** Region facet counts for published listings — powers the search chips. Always
 *  returns the canonical REGIONS (count 0 when none) so the UI is stable. */
export async function getRegionCounts(): Promise<{ region: string; count: number }[]> {
  const { rows } = await pool.query(
    `SELECT region, count(*)::int AS count
       FROM listings
      WHERE is_published = true AND region IS NOT NULL
      GROUP BY region`
  )
  const map = new Map(rows.map((r) => [String(r.region), Number(r.count)]))
  return REGIONS.map((region) => ({ region, count: map.get(region) ?? 0 }))
}

/**
 * The explore region rail: every region (rail order) with its sub-areas and live
 * counts. A sub-area is offered when it is active OR still has published listings
 * (a deactivated resort keeps its guests able to find what's already there).
 *
 * Degrades rather than 500s before scripts/migrate-destinations.mjs has run on a
 * database: the display columns are missing (42703), so it falls back to names
 * only and the clients just show chips without Arabic names or km markers.
 */
export async function getDestinations(): Promise<DestinationRegion[]> {
  const counts = await pool.query(
    `SELECT region, count(*)::int AS count FROM listings
      WHERE is_published = true AND region IS NOT NULL GROUP BY region`
  )
  const regionCounts = new Map(counts.rows.map((r) => [String(r.region), Number(r.count)]))
  const others = await pool.query(
    `SELECT region, count(*)::int AS count FROM listings
      WHERE is_published = true AND region IS NOT NULL AND resort_id IS NULL GROUP BY region`
  )
  const otherCounts = new Map(others.rows.map((r) => [String(r.region), Number(r.count)]))
  const sub = (cols: string) => `
    SELECT r.id, r.slug, r.name, r.region, ${cols},
           (SELECT count(*)::int FROM listings l WHERE l.resort_id = r.id AND l.is_published = true) AS count
      FROM resorts r
     WHERE r.is_active
        OR EXISTS (SELECT 1 FROM listings l WHERE l.resort_id = r.id AND l.is_published = true)`
  let rows: SubAreaRow[]
  try {
    rows = (await pool.query(sub('r.name_ar, r.km_marker, r.location_note, r.sort_order'))).rows
  } catch (err) {
    if ((err as { code?: string }).code !== '42703') throw err
    rows = (await pool.query(
      sub('NULL::text AS name_ar, NULL::numeric AS km_marker, NULL::text AS location_note, 0 AS sort_order')
    )).rows
  }
  const tree = buildDestinationTree(regionCounts, rows, otherCounts)
  // Typed areas (2026-12-07): after the 12 curated regions, each typed area with a
  // published listing gets its own rail entry, then ONE catch-all "Other" holds
  // the ones /ops hid. No sub-area chips, because the catalog has no resorts there.
  // `custom: true` tells clients it isn't one of the curated 12.
  const typed = await getTypedAreaSummary()
  for (const a of typed.visible) {
    tree.push({ name: a.name, slug: a.key, name_ar: a.name, icon: TYPED_AREA_ICON, count: a.count, sub_areas: [], custom: true })
  }
  const hiddenCount = typed.hidden.reduce((n, a) => n + a.count, 0)
  if (hiddenCount > 0) {
    tree.push({ name: OTHER_REGION_NAME, slug: OTHER_REGION_SLUG, name_ar: OTHER_REGION_NAME_AR, icon: OTHER_REGION_ICON, count: hiddenCount, sub_areas: [], custom: true })
  }
  return tree
}

/**
 * One listing. Defaults to the GUEST projection (commission-inclusive prices,
 * no raw host figures). Pass `{ asHost: true }` only when the response goes to
 * the listing's own host or to staff — every write path does, because the host
 * form loads these values and PATCHes them straight back.
 */
export async function getListingById(id: string, opts: { asHost?: boolean } = {}): Promise<Listing | null> {
  if (!isUuid(id)) return null
  const cols = opts.asHost ? LISTING_COLS_HOST : LISTING_COLS
  // Joined host identity: the listing page shows who the guest would be staying
  // with, and without this every client had to make a second call for it.
  const { rows } = await pool.query(
    `SELECT ${cols}, l.host_id, u.full_name AS host_name, u.avatar_url AS host_avatar,
            u.host_type AS host_type, u.company AS host_company
       FROM listings l LEFT JOIN users u ON u.id = l.host_id WHERE l.id = $1`,
    [id]
  )
  return (rows[0] as Listing) ?? null
}

// ---- Availability -----------------------------------------------------------

/** One unavailable span on a listing's calendar. `kind` says why: an active
 *  booking ('booked') or a manual host block ('blocked'). Half-open [start,end). */
export interface UnavailableRange {
  id: string
  start: string
  end: string
  kind: 'booked' | 'blocked'
  note: string | null
  /** Imported from a connected calendar: the host cannot remove it here. */
  external?: boolean
}

/** Every span a listing is NOT bookable: ACCEPTED stays (confirmed/completed) plus
 *  host blocks. Public (no guest data leaks — only dates). Used to grey out calendar
 *  days.
 *
 *  Pending requests are deliberately absent — see availability-core. A day someone
 *  has merely ASKED for is still on sale, so the next guest sees it open and may ask
 *  for it too; it greys out the moment the host accepts one of them. */
export async function getListingAvailability(listingId: string): Promise<UnavailableRange[]> {
  if (!isUuid(listingId)) return []
  const { rows } = await pool.query(
    `SELECT id::text AS id,
            to_char(check_in, 'YYYY-MM-DD') AS start,
            to_char(check_out, 'YYYY-MM-DD') AS "end",
            'booked'::text AS kind, NULL::text AS note, false AS external
       FROM bookings
      WHERE listing_id = $1 AND ${holdsDatesSql('')}
     UNION ALL
     SELECT id,
            to_char(start_date, 'YYYY-MM-DD') AS start,
            to_char(end_date, 'YYYY-MM-DD') AS "end",
            'blocked'::text AS kind, note, external
       FROM ${CLOSED_SPANS_SQL} closed
      WHERE listing_id = $1
      ORDER BY start ASC`,
    [listingId]
  )
  return rows as UnavailableRange[]
}

/** Host blocks a date range on their own listing (returns null if not the host
 *  or the listing doesn't exist). Half-open [start,end); end must be after start. */
export async function blockListingDates(
  listingId: string,
  hostUserId: string,
  start: string,
  end: string,
  note: string | null = null
): Promise<UnavailableRange | null> {
  if (!isUuid(listingId) || !isUuid(hostUserId)) return null
  if (!isDate(start) || !isDate(end)) throw new Error('Invalid dates (use YYYY-MM-DD)')
  if (end <= start) throw new Error('End must be after start')
  const owns = await pool.query(`SELECT 1 FROM listings WHERE id = $1 AND host_id = $2`, [listingId, hostUserId])
  if (!owns.rowCount) return null
  const { rows } = await pool.query(
    `INSERT INTO listing_blocked_dates (listing_id, start_date, end_date, note)
     VALUES ($1, $2, $3, $4)
     RETURNING id::text AS id,
               to_char(start_date, 'YYYY-MM-DD') AS start,
               to_char(end_date, 'YYYY-MM-DD') AS "end",
               'blocked'::text AS kind, note`,
    [listingId, start, end, note]
  )
  return (rows[0] as UnavailableRange) ?? null
}

/** Host removes one of their own blocks. Returns true if a row was deleted. */
export async function unblockListingDates(blockId: string, hostUserId: string): Promise<boolean> {
  if (!isUuid(blockId) || !isUuid(hostUserId)) return false
  const { rowCount } = await pool.query(
    `DELETE FROM listing_blocked_dates b
      USING listings l
      WHERE b.id = $1 AND b.listing_id = l.id AND l.host_id = $2`,
    [blockId, hostUserId]
  )
  return (rowCount ?? 0) > 0
}

// ---- Host calendar (per-date pricing + day-level availability) ---------------
//
// The calendar is the host's day-by-day view of one listing: what each night
// costs, where that price came from, and whether the night is still sellable.
// It reads the SAME ladder the booking charges (PER_NIGHT_RAW_SQL), so the price
// a host sees on a day is exactly what a guest will be quoted for that night.

/** One day on a listing's calendar. */
export interface CalendarDay {
  date: string
  /** Nightly rate for the night starting on `date`. RAW for the host,
   *  commission-inclusive for a public reader — same rule as LISTING_COLS. */
  price: number
  /** What a guest pays for this night. Host reads only; never sent publicly
   *  (there it would just repeat `price`). */
  guest_price?: number
  /** Which rung of the ladder produced `price`. 'custom' = pinned by the host. */
  source: PriceSource
  /** Whether the host may still edit this day. */
  status: DayStatus
  /** The host's note on the block covering this day, when there is one. */
  note?: string | null
  /** Host reads only: the connected calendar(s) closing this night, e.g. "Airbnb". */
  synced_from?: string | null
}

export interface ListingCalendar {
  listing_id: string
  currency: string
  commission_rate: number
  /** listings.price_per_night, in the same raw/guest terms as `days[].price`. */
  base_price: number
  start: string
  /** Inclusive — the last day in `days`, not a half-open bound. */
  end: string
  days: CalendarDay[]
}

/** True when the host pinned a price on the day `d`. Kept next to the projection
 *  so `source` can never disagree with which rung PER_NIGHT_RAW_SQL took. */
const dateOverrideExistsSql = `EXISTS (SELECT 1 FROM listing_date_prices dp WHERE dp.listing_id = l.id AND dp.date = d::date)`

/** A calendar request may not ask for more than two years in one go. */
const MAX_CALENDAR_DAYS = 400

/**
 * A listing's calendar for [start, end] INCLUSIVE.
 *
 * `asHost` decides the money, exactly like the listing projections: a host sees
 * their raw prices (the numbers they type and PATCH back) plus a `guest_price`
 * companion, and anyone else sees only the commission-inclusive figure. A public
 * reader gets days and prices — never a booking id, never a host's block note.
 */
export async function getListingCalendar(
  listingId: string,
  start: string,
  end: string,
  opts: { asHost?: boolean } = {}
): Promise<ListingCalendar | null> {
  if (!isUuid(listingId) || !isIsoDate(start) || !isIsoDate(end)) return null
  if (end < start) return null
  if (daysBetween(start, end) + 1 > MAX_CALENDAR_DAYS) {
    throw new DatePriceError(`Ask for at most ${MAX_CALENDAR_DAYS} days at a time`)
  }
  const asHost = opts.asHost === true
  // `d` is the generate_series alias PER_NIGHT_RAW_SQL expects. The guest figure
  // is marked up PER NIGHT, not on the sum, so a guest multiplying a nightly rate
  // by the nights arrives at the subtotal we show them.
  const priceSql = asHost ? `(${PER_NIGHT_RAW_SQL})` : sqlWithCommission(PER_NIGHT_RAW_SQL)
  const { rows } = await pool.query(
    `SELECT to_char(d, 'YYYY-MM-DD') AS date,
            ${priceSql}::float8 AS price,
            ${sqlWithCommission(PER_NIGHT_RAW_SQL)}::float8 AS guest_price,
            CASE
              WHEN ${dateOverrideExistsSql} THEN 'custom'
              -- The SAME expression the price above took, not a second guess at
              -- it: a hardcoded dow IN (5, 6) here labelled a Thu+Fri weekend
              -- 'base' while PER_NIGHT_RAW_SQL charged the weekend rate for it.
              WHEN ${weekendNightSql('d')} THEN 'weekend'
              WHEN (l.monthly_prices ->> extract(month from d)::int::text) ~ '^[0-9.]+$' THEN 'monthly'
              ELSE 'base'
            END AS source,
            -- A booking outranks a block: if both cover the day, the host still
            -- may not touch it, and 'booked' is the honest reason why. 'booked'
            -- means ACCEPTED (holdsDatesSql) — a day with only a pending request on
            -- it reads 'available', because it is: the guest calendar is still
            -- selling it and the host has not said yes to anyone.
            CASE
              WHEN EXISTS (SELECT 1 FROM bookings b
                            WHERE b.listing_id = l.id AND ${holdsDatesSql('b')}
                              AND b.check_in <= d AND b.check_out > d) THEN 'booked'
              WHEN EXISTS (SELECT 1 FROM ${CLOSED_SPANS_SQL} bd
                            WHERE bd.listing_id = l.id AND bd.start_date <= d AND bd.end_date > d) THEN 'blocked'
              ELSE 'available'
            END AS status,
            (SELECT bd.note FROM listing_blocked_dates bd
              WHERE bd.listing_id = l.id AND bd.start_date <= d AND bd.end_date > d
              ORDER BY bd.start_date DESC LIMIT 1) AS note,
            (SELECT string_agg(DISTINCT f.name, ', ')
               FROM listing_external_blocks x JOIN listing_ical_feeds f ON f.id = x.feed_id
              WHERE x.listing_id = l.id AND x.start_date <= d AND x.end_date > d) AS synced_from,
            ${asHost ? 'l.price_per_night' : sqlWithCommission('l.price_per_night')}::float8 AS base_price,
            l.currency,
            ${COMMISSION_RATE_SQL}::float8 AS commission_rate
       FROM listings l,
            generate_series($2::date, $3::date, interval '1 day') AS d
      WHERE l.id = $1
      ORDER BY d ASC`,
    [listingId, start, end]
  )
  if (rows.length === 0) return null
  return {
    listing_id: listingId,
    currency: rows[0].currency ?? 'EGP',
    commission_rate: Number(rows[0].commission_rate),
    base_price: Number(rows[0].base_price),
    start,
    end,
    days: rows.map((r) => {
      const day: CalendarDay = {
        date: r.date,
        price: Math.round(Number(r.price)),
        source: r.source as PriceSource,
        status: r.status as DayStatus,
      }
      if (asHost) {
        day.guest_price = Math.round(Number(r.guest_price))
        day.note = r.note ?? null
        day.synced_from = r.synced_from ?? null
      }
      return day
    }),
  }
}

/** What one calendar edit did. `skipped` is never silent — a day the host
 *  selected and we refused has to be reported back or they'd believe it saved. */
export interface CalendarUpdateResult {
  updated: number
  /** 'synced': still closed, because a connected calendar says that night is taken. */
  skipped: { date: string; reason: 'booked' | 'synced' }[]
  calendar: ListingCalendar
}

/**
 * Apply one calendar edit to a set of days the host selected.
 *
 * `price`:   a number pins that rate on every day; `null` RESETS them (deletes
 *            the rows, so they fall back to weekend/month/base); `undefined`
 *            leaves prices alone.
 * `blocked`: `true`/`false` closes or opens the days; `undefined` leaves
 *            availability alone.
 *
 * BOOKED DAYS ARE SKIPPED, not refused. A host dragging across a month will
 * routinely cross a reservation, and failing the whole edit would make the
 * feature unusable; the days that were skipped come back in the result so the
 * UI can say so. Note this is a guardrail, not data safety: bookings.total_price
 * is snapshotted at creation, so no price edit can ever restate a live stay.
 *
 * Everything runs in ONE transaction — a partial calendar (prices written,
 * blocks not) would be a state no host asked for.
 */
export async function updateListingCalendar(
  listingId: string,
  hostUserId: string,
  dates: string[],
  change: { price?: number | null; blocked?: boolean; note?: string | null },
  today: string
): Promise<CalendarUpdateResult | null> {
  if (!isUuid(listingId) || !isUuid(hostUserId)) return null
  if (dates.length === 0) throw new DatePriceError('Select at least one date')
  assertWithinWindow(dates, today)

  const setsPrice = change.price !== undefined
  const setsBlocked = change.blocked !== undefined
  if (!setsPrice && !setsBlocked) throw new DatePriceError('Nothing to change')

  let price: number | null = null
  if (setsPrice) {
    const checked = checkDayPrice(change.price)
    if (!checked.ok) throw new DatePriceError(dayPriceMessage(checked.problem))
    price = checked.value
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const owns = await client.query(
      `SELECT 1 FROM listings WHERE id = $1 AND host_id = $2 FOR UPDATE`,
      [listingId, hostUserId]
    )
    if (!owns.rowCount) {
      await client.query('ROLLBACK')
      return null
    }

    // Which of the selected days a reservation already owns — an ACCEPTED one; a
    // pending request owns nothing and never froze the host's own calendar. Read
    // INSIDE the transaction and with the listing row locked, so a booking confirmed
    // a moment ago cannot slip between the check and the write.
    const booked = await client.query(
      `SELECT to_char(d, 'YYYY-MM-DD') AS date
         FROM unnest($2::date[]) AS d
        WHERE EXISTS (SELECT 1 FROM bookings b
                       WHERE b.listing_id = $1 AND ${holdsDatesSql('b')}
                         AND b.check_in <= d AND b.check_out > d)`,
      [listingId, dates]
    )
    const bookedDays = new Set<string>(booked.rows.map((r) => r.date as string))
    const editable = dates.filter((d) => !bookedDays.has(d))

    let updated = 0
    if (editable.length > 0 && setsPrice) {
      if (price === null) {
        // RESET is a delete. Writing the base price instead would pin a day that
        // then stopped tracking the base the moment the host edited it.
        const res = await client.query(
          `DELETE FROM listing_date_prices WHERE listing_id = $1 AND date = ANY($2::date[])`,
          [listingId, editable]
        )
        updated = res.rowCount ?? 0
      } else {
        const res = await client.query(
          `INSERT INTO listing_date_prices (listing_id, date, price)
           SELECT $1, d, $3::numeric FROM unnest($2::date[]) AS d
           ON CONFLICT (listing_id, date)
             DO UPDATE SET price = EXCLUDED.price, updated_at = now()`,
          [listingId, editable, price]
        )
        updated = res.rowCount ?? 0
      }
    }

    if (editable.length > 0 && setsBlocked) {
      await rewriteBlocks(client, listingId, editable, change.blocked === true, change.note ?? null)
      if (!setsPrice) updated = editable.length
    }

    // Opening a night another site sold clears only the host's own block. Say so, or
    // they would believe the night is back on sale.
    let synced: string[] = []
    if (change.blocked === false && editable.length > 0) {
      const { rows } = await client.query(
        `SELECT to_char(d, 'YYYY-MM-DD') AS date FROM unnest($2::date[]) AS d
          WHERE EXISTS (SELECT 1 FROM listing_external_blocks x
                         WHERE x.listing_id = $1 AND x.start_date <= d AND x.end_date > d)
          ORDER BY d`,
        [listingId, editable]
      )
      synced = rows.map((r) => r.date as string)
      if (!setsPrice) updated -= synced.length
    }

    await client.query('COMMIT')
    const calendar = await getListingCalendar(listingId, dates[0], dates[dates.length - 1], { asHost: true })
    return {
      updated,
      skipped: [
        ...[...bookedDays].sort().map((date) => ({ date, reason: 'booked' as const })),
        ...synced.map((date) => ({ date, reason: 'synced' as const })),
      ],
      // getListingCalendar can only be null for a listing that vanished between
      // the commit and the read; the edit still happened, so report an empty one.
      calendar: calendar ?? {
        listing_id: listingId, currency: 'EGP', commission_rate: 0, base_price: 0,
        start: dates[0], end: dates[dates.length - 1], days: [],
      },
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

/**
 * Block or unblock individual days inside a range-based table.
 *
 * listing_blocked_dates stores half-open [start_date, end_date) SPANS, so
 * "unblock the Wednesday in the middle of this week-long block" cannot be
 * expressed as a DELETE. We explode every span that overlaps what the host
 * touched into days, apply the change, re-merge, and rewrite that window —
 * which is exactly what applyBlockChange() does, and why it is a pure function
 * with its own tests.
 */
async function rewriteBlocks(
  client: PoolClient,
  listingId: string,
  dates: string[],
  blocked: boolean,
  note: string | null
): Promise<void> {
  // Any span that could be affected. Widened past the selection because a span
  // extends beyond the day the host clicked.
  const existing = await client.query(
    `SELECT id::text AS id,
            to_char(start_date, 'YYYY-MM-DD') AS start,
            to_char(end_date, 'YYYY-MM-DD') AS "end",
            note
       FROM listing_blocked_dates
      WHERE listing_id = $1
        AND start_date <= ($3::date + interval '1 day') AND end_date > $2::date
      FOR UPDATE`,
    [listingId, dates[0], dates[dates.length - 1]]
  )
  const spans = existing.rows as BlockSpan[]
  const window = blockRewriteWindow(spans, dates)
  if (!window) return

  const next = applyBlockChange(spans, dates, blocked, note)
  // Replace only the spans we just accounted for. Rewriting the whole listing
  // would drop blocks the host set far outside the window they were editing.
  if (spans.length > 0) {
    await client.query(
      `DELETE FROM listing_blocked_dates WHERE id = ANY($1::uuid[])`,
      [spans.map((s) => s.id)]
    )
  }
  const fresh = next.filter((s) => s.start <= window.to && s.end > window.from)
  for (const span of fresh) {
    await client.query(
      `INSERT INTO listing_blocked_dates (listing_id, start_date, end_date, note) VALUES ($1, $2, $3, $4)`,
      [listingId, span.start, span.end, span.note ?? null]
    )
  }
}

/** Whether `userId` owns `listingId`. Decides which money a calendar read
 *  returns — the host's raw prices or the guest-facing marked-up ones. */
export async function isListingHost(listingId: string, userId: string | null | undefined): Promise<boolean> {
  if (!isUuid(listingId) || !userId || !isUuid(userId)) return false
  const { rowCount } = await pool.query(
    `SELECT 1 FROM listings WHERE id = $1 AND host_id = $2`,
    [listingId, userId]
  )
  return (rowCount ?? 0) > 0
}

/** The host's pinned prices for a listing, as { 'YYYY-MM-DD': raw nightly }.
 *  Feeds the clients' local preview so it agrees with the server's charge. */
export async function getListingDatePrices(
  listingId: string,
  start: string,
  end: string
): Promise<Record<string, number>> {
  if (!isUuid(listingId) || !isIsoDate(start) || !isIsoDate(end)) return {}
  const { rows } = await pool.query(
    `SELECT to_char(date, 'YYYY-MM-DD') AS date, price::float8 AS price
       FROM listing_date_prices
      WHERE listing_id = $1 AND date >= $2::date AND date <= $3::date`,
    [listingId, start, end]
  )
  const out: Record<string, number> = {}
  for (const r of rows) out[r.date as string] = Number(r.price)
  return out
}

/** How many days a host has pinned from today onwards — the "N custom prices"
 *  badge on the listing card, and the signal that the calendar is in use. */
export async function countUpcomingDatePrices(listingId: string): Promise<number> {
  if (!isUuid(listingId)) return 0
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM listing_date_prices WHERE listing_id = $1 AND date >= CURRENT_DATE`,
    [listingId]
  )
  return Number(rows[0]?.n ?? 0)
}

// ---- Bookings ---------------------------------------------------------------

/**
 * The commission rate to price a booking by: the rate SNAPSHOTTED when it was
 * taken, falling back to the live rate for rows written before the column
 * existed. Never the live rate for a booking that already has one — an admin
 * changing the rate must not restate a reservation a guest already agreed to.
 */
const BOOKING_RATE_SQL = `COALESCE(b.commission_rate, ${COMMISSION_RATE_SQL})`

// bookings.total_price stores the host's RAW stay total. This projection exposes
// only the COMMISSION-INCLUSIVE figure, because a booking response is read by the
// guest and the raw price would hand them the platform's margin. A host's payout
// is added explicitly by the host-only readers (see getHostBookings) and by
// money.ts, which query b.total_price directly.
const BOOKING_COLS = `
  b.id, b.listing_id, b.user_id, b.reservation_code,
  to_char(b.check_in, 'YYYY-MM-DD') AS check_in,
  to_char(b.check_out, 'YYYY-MM-DD') AS check_out,
  b.guests,
  ${sqlWithCommission('b.total_price', BOOKING_RATE_SQL)}::float8 AS total_price,
  b.status,
  COALESCE(b.payment_status, 'unpaid') AS payment_status,
  to_char(b.paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS paid_at,
  b.payment_method,
  -- Latest transfer-screenshot submission for this booking (metadata only — the
  -- base64 image itself is fetched on demand via getBookingProof to keep lists light).
  (SELECT pp.status FROM payment_proofs pp WHERE pp.booking_id = b.id ORDER BY pp.submitted_at DESC LIMIT 1) AS payment_proof_status,
  (SELECT to_char(pp.submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM payment_proofs pp WHERE pp.booking_id = b.id ORDER BY pp.submitted_at DESC LIMIT 1) AS payment_submitted_at,
  (SELECT pp.reject_reason FROM payment_proofs pp WHERE pp.booking_id = b.id ORDER BY pp.submitted_at DESC LIMIT 1) AS payment_reject_reason,
  b.host_notes,
  COALESCE(l.cancellation_policy, 'moderate') AS cancellation_policy,
  COALESCE(l.check_in_time, '14:00') AS check_in_time,
  COALESCE(l.check_out_time, '12:00') AS check_out_time,
  -- What kind of place was booked, so a booking screen can say "private room in
  -- a shared home" (listing-room-policy.ts). The bathroom answer is an amenity tag.
  l.property_type AS listing_property_type,
  COALESCE(l.amenities, '{}') AS listing_amenities,
  to_char(b.cancelled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS cancelled_at,
  b.cancelled_by, b.cancelled_by_role, b.cancellation_policy AS booked_cancellation_policy,
  b.commission_rate,
  b.refund_percent,
  -- What the cancellation actually owed, and whether anyone has sent it yet. Both
  -- are read by the clients, which split the single 'cancelled' status into
  -- Refunded / Partially Refunded / Cancelled -- see refundOutcomeFor().
  b.refund_amount::float8 AS refund_amount,
  to_char(b.refunded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS refunded_at,
  b.promo_code,
  b.promo_discount::float8 AS promo_discount,
  to_char(b.created_at, 'YYYY-MM-DD') AS created_at,
  l.title, l.location, l.region, l.host_id,
  -- The host's phone, released only once the stay is confirmed AND paid (see
  -- host-contact-core). NULL otherwise, so no booking read can leak it early.
  -- The profile number wins; the approved application's is the fallback for
  -- hosts approved before approval copied it across.
  CASE WHEN ${HOST_PHONE_VISIBLE_SQL} THEN COALESCE(
    (SELECT NULLIF(hu.phone, '') FROM users hu WHERE hu.id = l.host_id),
    (SELECT ha.phone FROM host_applications ha
      WHERE ha.user_id = l.host_id AND ha.status = 'approved'
      ORDER BY ha.reviewed_at DESC NULLS LAST LIMIT 1)
  ) END AS host_phone,
  (SELECT url FROM listing_images li WHERE li.listing_id = l.id ORDER BY li."order" LIMIT 1) AS image
`

export interface CreateBookingInput {
  listingId: string
  userId: string
  checkIn: string
  checkOut: string
  guests: number
  /** Adults + children are the headcount checked against max_guests. Infants and
   *  pets are recorded but do not count toward it. */
  adults?: number
  children?: number
  infants?: number
  pets?: number
}

/**
 * Issue the reservation code at a CONFIRMATION transition, and only there.
 *
 * The rule (shared by the web, iOS and Android): a booking that is still waiting
 * for approval has NO code — `reservation_code` stays NULL, so there is no QR,
 * no wallet pass and no /stay/<code> link. The code is minted the moment the
 * booking becomes confirmed, and COALESCE makes that idempotent: once a guest is
 * holding a QR, re-confirming / a gateway retry / an admin edit never changes it.
 *
 * `when` is the SQL predicate that means "this row is becoming confirmed";
 * `param` is the placeholder carrying a freshly generated candidate code.
 */
function issueCodeSql(when: string, param: string): string {
  return `reservation_code = CASE WHEN ${when} THEN COALESCE(b.reservation_code, ${param}) ELSE b.reservation_code END`
}

export async function createBooking(input: CreateBookingInput): Promise<Booking> {
  const { listingId, userId, checkIn, checkOut, guests } = input
  if (!isUuid(listingId) || !isUuid(userId)) throw new Error('Invalid id')
  if (!isDate(checkIn) || !isDate(checkOut)) throw new Error('Invalid dates (use YYYY-MM-DD)')
  // No bookings that start in the past. ISO dates compare correctly as strings.
  const today = new Date().toISOString().slice(0, 10)
  if (checkIn < today) throw new Error('Check-in cannot be in the past')
  if (checkOut <= checkIn) throw new Error('Check-out must be after check-in')
  const nn = (v: unknown) => Math.max(0, Math.floor(Number(v) || 0))
  // Adults + children = the headcount. Infants and pets don't count toward it.
  const adults = Math.max(1, nn(input.adults ?? guests))
  const children = nn(input.children)
  const infants = nn(input.infants)
  const pets = nn(input.pets)
  const g = Math.max(1, adults + children)

  // Load the listing (for max_guests / host) and enforce capacity. Search already
  // hides unpublished listings, but a booking can arrive with a listing id straight
  // from a deep link or a stale client, so the same rules are enforced here: an
  // unpublished listing and a blocked/removed host are both unbookable. Without
  // this, "hide their listings" would only hide them.
  const { rows: lrows } = await pool.query(
    `SELECT l.max_guests, COALESCE(l.is_published, false) AS is_published,
            COALESCE(hu.account_status, 'active') AS host_status
       FROM listings l LEFT JOIN users hu ON hu.id = l.host_id
      WHERE l.id = $1`,
    [listingId]
  )
  const listing = lrows[0] as
    | { max_guests: number | null; is_published: boolean; host_status: string }
    | undefined
  if (!listing) throw new Error('Could not create booking (listing not found)')
  if (!listing.is_published || listing.host_status !== 'active') {
    throw new Error('This listing is not available for booking')
  }
  if (listing.max_guests != null && g > listing.max_guests) {
    throw new Error('Exceeds the maximum guests for this listing')
  }

  // Only an ACCEPTED stay holds the dates (holdsDatesSql). A PENDING request holds
  // nothing: several guests may ask for the same nights and the host decides between
  // them — the alternative gave the nights to whoever clicked first, for a stay that
  // may never happen, and told everyone else the place was taken.
  // CLOSED_SPANS_SQL is part of the same question: a day the host blocked, or another
  // site's calendar closed, is unavailable even though no booking exists for it.
  const clash = await pool.query(
    `SELECT 1 FROM bookings
       WHERE listing_id = $1 AND ${holdsDatesSql('')}
         AND check_in < $2 AND check_out > $3
     UNION ALL
     SELECT 1 FROM ${CLOSED_SPANS_SQL} closed
       WHERE listing_id = $1
         AND start_date < $2 AND end_date > $3
     LIMIT 1`,
    [listingId, checkOut, checkIn]
  )
  if (clash.rowCount && clash.rowCount > 0) throw new Error('Those dates are not available')

  // The one thing the overlap check above used to catch for free: the SAME guest
  // asking twice. Competing requests are the point now, but a guest holding two
  // live requests for the same nights on the same listing is not competition, it is
  // a double-tap — and it would put two rows in the host's inbox that cancel each
  // other out whichever one they accept.
  const dupe = await pool.query(
    `SELECT 1 FROM bookings
       WHERE listing_id = $1 AND user_id = $2 AND status = 'pending'
         AND check_in < $3 AND check_out > $4
     LIMIT 1`,
    [listingId, userId, checkOut, checkIn]
  )
  if (dupe.rowCount && dupe.rowCount > 0) {
    throw new Error('You already have a request for those dates awaiting the host')
  }

  // NO reservation_code here on purpose — a booking starts 'pending' (awaiting the
  // host's approval) and a pending booking must have no code / no QR. It is issued
  // at the confirmation transition (see issueCodeSql).
  const { rows } = await pool.query(
    `WITH ins AS (
       -- cancellation_policy and commission_rate are SNAPSHOTTED here on purpose:
       -- both are editable after the fact (the listing's policy by its host, the
       -- rate by an admin), and a report must reflect what was in force when the
       -- booking was taken. See migrate-analytics.mjs.
       INSERT INTO bookings (listing_id, user_id, check_in, check_out, guests,
                             adults, children, infants, pets, total_price, status,
                             cancellation_policy, commission_rate)
       SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9,
         -- total_price is the host's RAW stay total — what the host is owed and
         -- what payout/earnings read directly. The guest's figure is derived as
         -- total_price × (1 + commission_rate) using the rate snapshotted below,
         -- so an admin changing the rate can never restate a live reservation.
         round(
           (SELECT COALESCE(sum(${PER_NIGHT_RAW_SQL}), 0)
            FROM generate_series($3::date, $4::date - interval '1 day', interval '1 day') AS d)
           -- Length-of-stay discount on the whole stay. Shared with the web via
           -- date-pricing-core so both projects price a long stay the same.
           * ${stayDiscountFactorSql('$3', '$4')}
         ),
         'pending',
         COALESCE(l.cancellation_policy, 'moderate'),
         ${COMMISSION_RATE_SQL}
       FROM listings l WHERE l.id = $1
       RETURNING *
     )
     SELECT ${BOOKING_COLS} FROM ins b JOIN listings l ON l.id = b.listing_id`,
    [listingId, userId, checkIn, checkOut, g, adults, children, infants, pets]
  )
  if (!rows[0]) throw new Error('Could not create booking (listing not found)')
  const booking = rows[0] as Booking
  // Notify the host that a guest requested their listing — in-app + push + email.
  // The headcount ("1 guest" / "N guests") leads every channel.
  if (booking.host_id) {
    await deliverHostNotice(booking.host_id, bookingRequestNotice({
      guests: booking.guests,
      listingTitle: booking.title,
      checkIn: booking.check_in,
      checkOut: booking.check_out,
    }))
  }
  return booking
}

export async function getUserBookings(userId: string): Promise<Booking[]> {
  if (!isUuid(userId)) return []
  const { rows } = await pool.query(
    `SELECT ${BOOKING_COLS} FROM bookings b JOIN listings l ON l.id = b.listing_id
     WHERE b.user_id = $1 ORDER BY b.check_in DESC`,
    [userId]
  )
  return rows as Booking[]
}

/** Records the promo code + discount applied to a booking (set at pay time). */
export async function setBookingPromo(
  bookingId: string,
  userId: string,
  code: string,
  discount: number
): Promise<void> {
  if (!isUuid(bookingId) || !isUuid(userId)) return
  await pool.query(
    `UPDATE bookings SET promo_code = $3, promo_discount = $4 WHERE id = $1 AND user_id = $2`,
    [bookingId, userId, code.toUpperCase().slice(0, 40), Math.max(0, Math.round(discount))]
  )
}

/** Host attaches free-text notes to a stay (directions, gate code, city tips…)
 *  shown on the QR-linked pass page. Only the listing's host may set them. */
export async function setBookingNotes(bookingId: string, hostUserId: string, notes: string): Promise<Booking | null> {
  if (!isUuid(bookingId) || !isUuid(hostUserId)) return null
  const { rows } = await pool.query(
    `WITH upd AS (
       UPDATE bookings b SET host_notes = $3
       FROM listings l
       WHERE b.id = $1 AND b.listing_id = l.id AND l.host_id = $2
       RETURNING b.*
     )
     SELECT ${BOOKING_COLS} FROM upd b JOIN listings l ON l.id = b.listing_id`,
    [bookingId, hostUserId, (notes ?? '').slice(0, 2000)]
  )
  return (rows[0] as Booking) ?? null
}

// ---- Cancellation policy ----------------------------------------------------

// The policy type, its values and the coercion live in cancellation-core.ts, beside
// the refund ladder that reads them. Re-exported here because callers have always
// imported them from db.ts.
export type { CancellationPolicy } from './cancellation-core'
export { CANCELLATION_POLICIES, normalizePolicy }

export interface CancellationQuote {
  policy: CancellationPolicy
  daysUntilCheckIn: number
  refundPercent: number
  refundAmount: number
  total: number
  currency: string
}

/** Refund % a guest gets for cancelling `daysUntilCheckIn` before check-in,
 *  given the listing's policy. Mock semantics (no real gateway yet):
 *   flexible — 100% if ≥1 day out, else 0%.
 *   moderate — 100% if ≥5 days out, else 50%.
 *   strict   — 50% if ≥7 days out, else 0%. */

function daysUntil(dateStr: string): number {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const target = new Date(dateStr + 'T00:00:00')
  return Math.floor((target.getTime() - today.getTime()) / 86_400_000)
}

/** What the guest would get back if they cancelled now (no mutation). */
/** The one row both the quote and the cancel need: what the guest PAID, how far out
 *  the stay is, and whether it can still be cancelled. Keyed on (booking, guest) so a
 *  stranger's booking id resolves to nothing rather than to someone else's refund. */
async function loadCancelable(userId: string, bookingId: string) {
  const { rows } = await pool.query(
    // Commission-inclusive on purpose: a refund is a percentage of what the GUEST
    // paid, not of the host's raw price. See cancellation-core -> refundAmountFor.
    `SELECT b.status, ${sqlWithCommission('b.total_price', BOOKING_RATE_SQL)}::float8 AS total,
            COALESCE(l.currency, 'EGP') AS currency,
            (b.check_in - CURRENT_DATE)::int AS days_until,
            -- The SNAPSHOT the booking was taken under, falling back to the listing's
            -- current policy only for rows written before the column existed. A host
            -- tightening their terms today must not reprice a stay already agreed.
            COALESCE(b.cancellation_policy, l.cancellation_policy, 'moderate') AS policy
       FROM bookings b JOIN listings l ON l.id = b.listing_id
      WHERE b.id = $1 AND b.user_id = $2`,
    [bookingId, userId]
  )
  return rows[0] as
    | { status: string; total: number; currency: string; days_until: number; policy: string }
    | undefined
}

/** Argument order is (userId, bookingId) in BOTH projects. They used to disagree, and
 *  since both are strings a swapped call compiles cleanly and silently returns null. */
export async function getCancellationQuote(
  userId: string,
  bookingId: string
): Promise<CancellationQuote | null> {
  if (!isUuid(bookingId) || !isUuid(userId)) return null
  const b = await loadCancelable(userId, bookingId)
  if (!b) return null
  // An already-cancelled booking owes nothing further — the guard against a retried
  // request refunding twice.
  const policy = normalizePolicy(b.policy)
  const refundPercent = isCancellable(b.status) ? refundPercentFor(policy, b.days_until) : 0
  return {
    policy,
    daysUntilCheckIn: b.days_until,
    refundPercent,
    refundAmount: refundAmountFor(b.total, refundPercent),
    total: b.total,
    currency: b.currency,
  }
}

/** A guest cancels their own (pending/confirmed) booking. Records the mock
 *  refund per the listing's policy, sets status='cancelled', notifies the host.
 *  Returns the updated booking + the quote, or null if it isn't the guest's /
 *  can't be cancelled. */
export async function cancelBooking(
  userId: string,
  bookingId: string
): Promise<{ booking: Booking; quote: CancellationQuote } | null> {
  const quote = await getCancellationQuote(userId, bookingId)
  if (!quote) return null
  const { rows } = await pool.query(
    `WITH upd AS (
       UPDATE bookings b SET
         status = 'cancelled',
         cancelled_at = now(),
         refund_percent = $3,
         refund_amount = $4,
         -- B3: record the actor in the SAME statement as the status change, so it
         -- can never be skipped. $2 is the guest's own id (also the WHERE guard).
         cancelled_by = $2::text,
         cancelled_by_role = 'guest'
       WHERE b.id = $1 AND b.user_id = $2 AND b.status IN ('pending', 'confirmed')
       RETURNING *
     )
     SELECT ${BOOKING_COLS} FROM upd b JOIN listings l ON l.id = b.listing_id`,
    [bookingId, userId, quote.refundPercent, quote.refundAmount]
  )
  const booking = rows[0] as Booking | undefined
  if (!booking) return null
  if (booking.host_id) {
    await createNotification(booking.host_id, {
      type: 'booking_cancelled',
      title: 'Reservation cancelled',
      body: `${booking.title} — ${booking.check_in} → ${booking.check_out} was cancelled by the guest.`,
      link: '/host',
    })
    await sendPush(booking.host_id, {
      title: 'Reservation cancelled',
      body: `${booking.title} (${booking.reservation_code ?? ''})`,
      link: '/host',
    })
  }
  return { booking, quote }
}

// The three single-purpose host edits below predate the full edit form. They now
// delegate to updateListingDetails so there is exactly ONE code path that writes a
// listing — and therefore no way to change a listing without the re-review rule in
// REVIEW_TRIGGERING_FIELDS applying. Signatures and return values are unchanged.

/** Host updates the cancellation policy on their own listing. Returns the
 *  refreshed listing, or null if the caller isn't the host. */
export async function updateListingPolicy(
  listingId: string,
  hostUserId: string,
  policy: string
): Promise<Listing | null> {
  return updateListingDetails(listingId, hostUserId, { cancellation_policy: policy })
}

/** Host updates the length-of-stay discounts (% off) on their own listing. */
export async function updateListingDiscounts(
  listingId: string,
  hostUserId: string,
  weekly: number,
  monthly: number
): Promise<Listing | null> {
  return updateListingDetails(listingId, hostUserId, {
    weekly_discount: weekly,
    monthly_discount: monthly,
  })
}

/** Host sets seasonal pricing: weekend nightly price + per-month overrides. */
export async function updateListingPricing(
  listingId: string,
  hostUserId: string,
  weekendPrice: unknown,
  monthlyPrices: unknown
): Promise<Listing | null> {
  return updateListingDetails(listingId, hostUserId, {
    weekend_price: weekendPrice ?? null,
    monthly_prices: monthlyPrices ?? {},
  })
}

export interface StayQuote {
  nights: number
  /** Commission-inclusive. Ties out exactly as nights × nightlyAvg when the
   *  listing has no seasonal pricing. */
  subtotal: number
  discountPercent: number
  /** Commission-inclusive, after the length-of-stay discount. What the guest owes. */
  total: number
  nightlyAvg: number
  currency: string
  hasSeasonalPricing: boolean
  /** Every night of the stay, priced and labelled — what the booking summary
   *  itemises. Commission-inclusive, like every other figure here. The nights
   *  are [checkIn, checkOut), so the checkout day is absent: a guest is never
   *  charged for the morning they leave. */
  nights_breakdown: { date: string; price: number; source: PriceSource }[]
  /** True when at least one night was pinned on the host's calendar. Clients use
   *  it to decide whether the per-night list is worth showing at all. */
  hasCustomNights: boolean
}

/** Authoritative price for a date range — honors the host's calendar, weekend +
 *  monthly pricing and the length-of-stay discount (same maths the booking
 *  uses). Lets clients show the exact total for the chosen dates without
 *  duplicating the logic.
 *
 *  GUEST-FACING and PUBLIC: every figure includes the platform commission and
 *  the host's raw price is never returned. Each night is marked up and rounded
 *  individually before summing, so a guest can multiply the nightly rate by the
 *  number of nights and arrive at the subtotal we show them. */
export async function getStayQuote(listingId: string, checkIn: string, checkOut: string): Promise<StayQuote | null> {
  if (!isUuid(listingId) || !isDate(checkIn) || !isDate(checkOut) || checkOut <= checkIn) return null
  // One row per NIGHT rather than one aggregate row: the summary has to itemise
  // "Aug 16 · 3,850 EGP" per night, and re-deriving that client-side is exactly
  // the duplication this endpoint exists to prevent. The subtotal is then summed
  // from the same rows the guest is shown, so the list always adds up to it.
  const { rows } = await pool.query(
    `SELECT to_char(d, 'YYYY-MM-DD') AS date,
            ${sqlWithCommission(PER_NIGHT_RAW_SQL)}::float8 AS price,
            CASE
              WHEN ${dateOverrideExistsSql} THEN 'custom'
              -- The SAME expression the price above took, not a second guess at
              -- it: a hardcoded dow IN (5, 6) here labelled a Thu+Fri weekend
              -- 'base' while PER_NIGHT_RAW_SQL charged the weekend rate for it.
              WHEN ${weekendNightSql('d')} THEN 'weekend'
              WHEN (l.monthly_prices ->> extract(month from d)::int::text) ~ '^[0-9.]+$' THEN 'monthly'
              ELSE 'base'
            END AS source,
            -- The SAME builder createBooking discounts the charge with, not a
            -- second copy of its CASE: the quote is what the guest is SHOWN and
            -- the booking is what they are CHARGED, and the two thresholds
            -- drifting apart is exactly how a guest gets quoted one price and
            -- billed another.
            (${stayDiscountPercentSql('$2', '$3')})::int AS discount_percent,
            (l.weekend_price IS NOT NULL OR l.monthly_prices <> '{}'::jsonb
             OR l.monthly_weekend_prices <> '{}'::jsonb) AS has_seasonal,
            l.currency
       FROM listings l,
            generate_series($2::date, $3::date - interval '1 day', interval '1 day') AS d
      WHERE l.id = $1
      ORDER BY d ASC`,
    [listingId, checkIn, checkOut]
  )
  const r = rows[0]
  if (!r) return null
  const breakdown = rows.map((row) => ({
    date: row.date as string,
    price: Math.round(Number(row.price)),
    source: row.source as PriceSource,
  }))
  const nights = breakdown.length
  // Each night is already a multiple of 10 (marked up and rounded individually),
  // so this sum needs no further rounding — and it ties out against the list the
  // guest can see, which a separately-computed aggregate would not guarantee.
  const subtotal = breakdown.reduce((sum, n) => sum + n.price, 0)
  const discountPercent = Number(r.discount_percent)
  // The discount reintroduces a fraction, so land the total back on a multiple
  // of 10. Rounding UP here matches every other guest-facing figure.
  const total = roundUpToStep(subtotal * (1 - discountPercent / 100))
  return {
    nights,
    subtotal,
    discountPercent,
    total,
    nightlyAvg: nights > 0 ? Math.round(subtotal / nights) : subtotal,
    currency: r.currency ?? 'EGP',
    // The host's calendar counts as seasonal pricing: a stay whose nights differ
    // from each other must not be summarised as "price × nights".
    hasSeasonalPricing: Boolean(r.has_seasonal) || breakdown.some((n) => n.source === 'custom'),
    nights_breakdown: breakdown,
    hasCustomNights: breakdown.some((n) => n.source === 'custom'),
  }
}

// ---- Listing approval queue (S7) -------------------------------------------

/** Listings awaiting moderation, with the host's name/email + the ownership doc
 *  (admin only — the doc is never exposed publicly). */
export async function listPendingListings(): Promise<
  (Listing & { host_email: string | null; has_ownership_doc: boolean })[]
> {
  // The ownership document itself is NOT returned. It used to ride inline, as base64,
  // on every pending listing, for anyone holding the `listings` module and with no
  // record of who saw it. The web project now serves one document at a time from
  // /api/local/admin/documents/ownership/:id, behind the `documents` module, and
  // audits every open. No mobile client ever read this field.
  const { rows } = await pool.query(
    `SELECT ${LISTING_COLS_HOST},
            (SELECT u.email FROM users u WHERE u.id = l.host_id) AS host_email
       FROM listings l
      WHERE COALESCE(l.approval_status, 'approved') = 'pending'
      ORDER BY l.created_at DESC`
  )
  return rows as (Listing & { host_email: string | null; has_ownership_doc: boolean })[]
}

/** Admin approves (publish + 'approved') or rejects (unpublish + 'rejected') a
 *  listing; notifies the host. Returns the refreshed listing.
 *
 *  Approving is refused while the listing's host is not identity-verified. The
 *  create route already blocks unverified hosts, but this is the actual publish
 *  step — a listing can outlive the verification that allowed it (an admin can
 *  revoke, or a listing may predate the gate), and going live is the moment that
 *  matters. Throws so the caller surfaces the reason rather than silently
 *  reporting success on a listing that stayed hidden. */
export async function setListingApproval(
  listingId: string,
  approve: boolean,
  /** Optional reason shown to the host on a rejection. Ignored when approving. */
  note?: string | null
): Promise<Listing | null> {
  if (!isUuid(listingId)) return null
  if (approve) {
    const { rows: hostRows } = await pool.query(
      `SELECT COALESCE(u.verification_status, 'unverified') AS status, u.email
         FROM listings l JOIN users u ON u.id = l.host_id
        WHERE l.id = $1`,
      [listingId]
    )
    const host = hostRows[0]
    if (host && host.status !== 'verified') {
      throw new ListingInputError(
        `This host is not identity-verified (${host.status}). Approve their ID in Verifications first — a listing must not go live before its host is verified.`
      )
    }
  }
  const status = approve ? 'approved' : 'rejected'
  // The note is stored, not just announced — it used to live only inside the
  // notification body, so a host who missed that notification saw a "Rejected" badge
  // with no reason. Approving clears it: the note describes a rejection, and a stale
  // one under a live listing reads as a fresh complaint.
  const reviewNote = approve ? null : normalizeListingReviewNote(note)
  // Approval is the one write that switches publication ON without the host
  // asking for it, so it is the one write that has to consult the host's own
  // takedown flag: a host who deactivated a listing while it sat in the queue
  // must not have it dragged back onto the search page by the approval. Expressed
  // in SQL so the check happens inside this UPDATE and cannot race a deactivate.
  const { rows } = await pool.query(
    `UPDATE listings SET approval_status = $2,
            is_published = ${publishOnApprovalSql('$3')}, review_note = $4
      WHERE id = $1
     RETURNING id, host_id, title`,
    [listingId, status, approve, reviewNote]
  )
  const r = rows[0]
  if (!r) return null
  if (r.host_id) {
    // Rejection reason composed from the SAME normalized note that was just
    // stored, so the notification and the badge on /host can never disagree.
    await deliverHostNotice(r.host_id, listingDecisionNotice(
      approve ? 'approve' : 'reject', r.id, r.title,
      approve ? undefined : listingRejectionMessage(r.title, reviewNote),
    ))
  }
  return getListingById(listingId, { asHost: true })
}

/** Host uploads/replaces their ownership doc → re-queues the listing to
 *  'pending' (and unpublishes) for re-review. Host-only. */
export async function setListingOwnershipDoc(
  listingId: string,
  hostUserId: string,
  doc: string
): Promise<Listing | null> {
  if (!isUuid(listingId) || !isUuid(hostUserId)) return null
  const d = assertOwnershipDoc(doc)
  const { rowCount } = await pool.query(
    `UPDATE listings SET ownership_doc = $3, ${REQUEUE_SET}
      WHERE id = $1 AND host_id = $2`,
    [listingId, hostUserId, d]
  )
  if (!rowCount) return null
  const updated = await getListingById(listingId, { asHost: true })
  if (updated) await notifyListingRequeued(updated)
  return updated
}

// ---- Full listing edit → automatic re-review (W3) ---------------------------
// A host can edit EVERY aspect of their own listing — details, pricing, photos —
// from web/iOS/Android. Two invariants hold for every helper below:
//   1. Ownership is enforced inside the SQL (`WHERE id = $1 AND host_id = $2`, or
//      a join back to listings.host_id for listing_images). A host id is never
//      taken from the request body. No row matched → null → the route answers 403.
//   2. The re-review flip lives in the SAME statement as the edit, so it can't be
//      skipped — exactly like setListingOwnershipDoc above.

/** Property types the create-listing forms offer (web icon grid, iOS
 *  AddListingView, Android HostScreen). The stored value stays English —
 *  clients translate the label only — so matching is case-insensitive. */
export const PROPERTY_TYPES = [
  'Apartment', 'House', 'Villa', 'Cabin', 'Studio', 'Loft', 'Chalet', 'Cottage',
  'Guest suite', 'Guest House',
  // A single private room in a shared home — see listing-room-policy.ts.
  'Room',
] as const

/** Max photos on a listing (15) — defined in listing-image-core.ts so it is unit-tested. */
export { MAX_LISTING_PHOTOS } from './listing-image-core'
import { MAX_LISTING_PHOTOS, fitsPhotoCap, photosForCreate } from './listing-image-core'

/** Max chars for an inline image (data: URL) — same budget as the ownership doc. */
const MAX_IMAGE_CHARS = 3_500_000

/** Every field a host may edit through PATCH /api/local/listings/:id.
 *  `images` is the photo set (listing_images rows), not a listings column. */
export const EDITABLE_LISTING_FIELDS = [
  // Moderation-relevant — what an admin actually looks at.
  'title', 'description', 'location', 'country', 'region', 'resort', 'lat', 'lng',
  'property_type', 'max_guests', 'bedrooms', 'beds', 'bathrooms', 'amenities',
  'ownership_doc', 'images',
  // Commercial — what the host tunes day to day.
  'price_per_night', 'weekend_price', 'weekend_days', 'monthly_prices', 'monthly_weekend_prices',
  'weekly_discount', 'monthly_discount', 'cancellation_policy',
  // House rules.
  'check_in_time', 'check_out_time',
] as const
export type ListingEditField = (typeof EDITABLE_LISTING_FIELDS)[number]

/**
 * THE re-review switch — the ONE place that decides which host edits send a
 * listing back to the admin queue (approval_status='pending' + is_published=false).
 *
 * Product decision, as specified: EVERY edit re-reviews, including price,
 * discounts, seasonal pricing and cancellation policy — so a host nudging their
 * nightly rate takes their own listing offline until an admin approves it.
 * To move to the usual split (moderation fields re-review, commercial fields save
 * live) replace the value below with the moderation subset, e.g.
 *   export const REVIEW_TRIGGERING_FIELDS: readonly ListingEditField[] =
 *     ['title','description','location','country','region','lat','lng',
 *      'property_type','max_guests','bedrooms','beds','bathrooms','amenities',
 *      'ownership_doc','images']
 * Nothing else in the codebase needs to change.
 */
export const REVIEW_TRIGGERING_FIELDS: readonly ListingEditField[] = EDITABLE_LISTING_FIELDS

/** Does this set of edited fields put the listing back in front of an admin? */
export function requeuesForReview(fields: readonly string[]): boolean {
  return fields.some((f) => (REVIEW_TRIGGERING_FIELDS as readonly string[]).includes(f))
}

/** Photos are one field of the edit form — same switch, asked once. */
const photosRequeue = () => requeuesForReview(['images'])

/** The SET fragment every re-queueing edit appends — identical to the ownership-doc flow. */
const REQUEUE_SET = `approval_status = 'pending', is_published = false, review_note = NULL`

/** Something the host can fix in the form (→ HTTP 400), as opposed to a real
 *  failure (→ 500). A named class rather than message-sniffing, so adding a
 *  validation rule can't silently start answering 500. Mirrors the web's
 *  HostApplicationError. */
export class ListingInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ListingInputError'
  }
}

/** Was this thrown by one of the listing validators above? (`name` is checked too
 *  so it still works if the module is instantiated twice in a bundle.) A blocked
 *  contact detail counts: it is the host's input to fix, not a server fault. */
export function isListingInputError(err: unknown): err is Error {
  // A blocked contact detail counts: it is the host's input to fix, not a
  // server fault, so the route answers 400 with the guard's wording.
  if (isContactBlockedError(err)) return true
  return err instanceof ListingInputError || (err instanceof Error && err.name === 'ListingInputError')
}

/** A photo / document source: an inline data:image or an http(s) URL, bounded in
 *  size. Mirrors setListingOwnershipDoc + assertProofImage. */
function assertImageSrc(src: unknown, message = 'Please attach a valid photo'): string {
  const v = String(src ?? '').trim()
  if (!/^(data:image\/|https?:\/\/)/i.test(v)) throw new ListingInputError(message)
  if (v.length > MAX_IMAGE_CHARS) throw new ListingInputError('That image is too large')
  return v
}

/** The proof-of-ownership document, which unlike a listing photo may also be a
 *  PDF — a title deed is issued as a document, not photographed as one. The rule
 *  lives in ownership-doc-core.ts, a verbatim copy of quickin-frontend's, so a
 *  document accepted on the website is accepted here too. */
function assertOwnershipDoc(src: unknown): string {
  const v = String(src ?? '').trim()
  const problem = checkOwnershipDoc(v)
  if (problem) throw new ListingInputError(ownershipDocProblemMessage(problem))
  return v
}

/** Non-blank text, else a per-field error (the clients highlight the input). */
function assertText(v: unknown, label: string): string {
  const s = String(v ?? '').trim()
  if (!s) throw new ListingInputError(`${label} is required`)
  return s
}

/** A title that reads as a title, else a per-field error. Shared by `createListing`
 *  and the title branch of the edit patch, so the create and edit doors can never
 *  disagree — and shared with the web repo through listing-title-policy.ts, so the
 *  mobile apps and the website cannot either. `12345` is refused here; `Sa7el
 *  chalet` is not. */
function assertListingTitle(v: unknown): string {
  const s = normalizeListingTitle(v)
  const problem = validateListingTitle(s)
  if (problem) throw new ListingInputError(problem)
  return s
}

/**
 * A typed "Other — not listed" compound name that reads as a name, else the same
 * sentence the web host forms show. Shares its rule with them through
 * resort-core.ts — `@@@@@` was accepted here too, and a name with no letters has
 * no slug, so the write path stored it as no resort at all.
 *
 * Two cases pass straight through, and both are real answers rather than
 * oversights: a resort PICKED from the catalog (the typed text is ignored when an
 * id is present), and nothing typed at all (a chalet outside any compound, or an
 * edit clearing the resort).
 */
function assertResortName(resortId: unknown, resortName: unknown): void {
  if (typeof resortId === 'string' && resortId.trim()) return
  if (normalizeResortName(resortName) === null) return
  const problem = validateResortName(resortName)
  if (problem) throw new ListingInputError(problem)
}

/**
 * One of the four capacity counts, as a whole number of at least 1.
 *
 * Both create and edit used to floor these at ZERO (`Math.max(0, Math.floor(…))`
 * on create, a generic whole-number check with `min = 0` on patch), so a chalet
 * with 0 bedrooms, 0 beds and 0 bathrooms was accepted from both mobile wizards
 * — whose steppers went down to 0 — and published with
 * "0 bedrooms · 0 beds · 0 baths" as the line under its card. The rule now comes
 * from listing-capacity-policy.ts, byte-identical to the web repo's copy
 * (check-listing-capacity-policy-parity.mjs keeps it that way), so the phone and
 * the website cannot disagree about how small a place may claim to be.
 *
 * The count is also judged from ABOVE, which is what a Studio with 27,373
 * bedrooms slipped through for want of. Bedrooms are capped per property type,
 * so `propertyType` is the type the listing will HAVE once this write lands —
 * the patched value when the host is changing it, the stored one otherwise.
 * The other three fields ignore it and take their blanket ceiling.
 *
 * `undefined` means the client never sent the field, which is not the same as
 * sending a zero: create falls back to its documented default, and the patch
 * door never reaches here for a key it wasn't given.
 */
function assertCapacity(
  v: unknown,
  field: ListingCapacityField,
  fallback: number,
  propertyType?: unknown
): number {
  if (v === undefined) return fallback
  const problem = checkListingCapacity(field, v, propertyType)
  if (problem) throw new ListingInputError(listingCapacityProblemMessage(problem))
  return parseCapacity(v) as number
}

/** A coordinate inside its valid range, or null to clear the pin. */
function assertCoord(v: unknown, label: string, limit: number): number | null {
  if (v === null || v === '') return null
  const n = Number(v)
  if (!Number.isFinite(n) || Math.abs(n) > limit) throw new ListingInputError(`${label} must be between -${limit} and ${limit}`)
  return n
}

/** Canonical (English) property type for any casing the clients send. */
function assertPropertyType(v: unknown): string {
  const s = String(v ?? '').trim()
  const match = PROPERTY_TYPES.find((p) => p.toLowerCase() === s.toLowerCase())
  if (!match) throw new ListingInputError(`Choose a property type: ${PROPERTY_TYPES.join(', ')}`)
  return match
}

/**
 * The area to store: one of the curated REGIONS (any spelling), or, since
 * 2026-12-07, a name the host typed under "Other" (see area-core.ts). A typed
 * name is cleaned, folded onto an existing spelling of the same area, and
 * redirected if /ops merged it away.
 */
async function assertRegion(v: unknown): Promise<string> {
  try {
    const area = await resolveListingArea(v)
    if (!area) throw new ListingInputError('Choose an area')
    return area
  } catch (err) {
    if (err instanceof AreaInputError) throw new ListingInputError(err.message)
    throw err
  }
}

/** An array of non-empty amenity names (trimmed, deduped). */
function assertAmenities(v: unknown): string[] {
  if (!Array.isArray(v)) throw new ListingInputError('Amenities must be a list')
  const out: string[] = []
  for (const a of v) {
    if (typeof a !== 'string') throw new ListingInputError('Amenities must be a list of names')
    const s = a.trim().slice(0, 64)
    if (s && !out.includes(s)) out.push(s)
  }
  return out
}

/** The full replacement photo set for a listing (array order = display order, so
 *  the first entry is the cover). Validated like every other image we accept. */
function assertPhotoSet(v: unknown): string[] {
  if (!Array.isArray(v)) throw new ListingInputError('Photos must be a list')
  if (v.length > MAX_LISTING_PHOTOS) throw new ListingInputError(`A listing can have at most ${MAX_LISTING_PHOTOS} photos`)
  return v.map((u) => assertImageSrc(u, 'Each photo must be an image'))
}

/** Partial edit — ONLY the keys actually present are written; omitted keys keep
 *  their current value (never nulled out). Values are `unknown` by design: the
 *  route hands the raw JSON straight through and validation happens here, once. */
export interface ListingPatch {
  title?: unknown
  description?: unknown
  location?: unknown
  country?: unknown
  region?: unknown
  resort_id?: unknown
  resort_name?: unknown
  lat?: unknown
  lng?: unknown
  property_type?: unknown
  max_guests?: unknown
  bedrooms?: unknown
  beds?: unknown
  bathrooms?: unknown
  amenities?: unknown
  ownership_doc?: unknown
  /** Full replacement photo set (first = cover). Omit to leave photos untouched. */
  images?: unknown
  price_per_night?: unknown
  weekend_price?: unknown
  /** Which weekdays the weekend rate is charged on (0=Sun … 6=Sat). Omitted =
   *  leave the stored set alone; `[]` = the host cleared every pill, which is
   *  refused under a real rate rather than guessed at. */
  weekend_days?: unknown
  monthly_prices?: unknown
  /** Weekend rate per month. Omitted = leave the stored map alone; `{}` clears it. */
  monthly_weekend_prices?: unknown
  weekly_discount?: unknown
  monthly_discount?: unknown
  cancellation_policy?: unknown
  /** "HH:MM". Omitted = leave unchanged; anything sent must be a valid time. */
  check_in_time?: unknown
  check_out_time?: unknown
}

/**
 * Host edits their own listing. Ownership is enforced in the SQL, so a listing
 * that isn't theirs matches no row and returns null (the route maps that to 403).
 * Every re-review-triggering field (today: all of them — see
 * REVIEW_TRIGGERING_FIELDS) puts the listing back to 'pending' + unpublished in
 * the SAME statement as the edit. Returns the refreshed listing.
 */
export async function updateListingDetails(
  listingId: string,
  hostUserId: string,
  patch: ListingPatch
): Promise<Listing | null> {
  if (!isUuid(listingId) || !isUuid(hostUserId)) return null

  // The same bar the create door holds, applied to the fields THIS patch touches
  // — see listing-completeness-policy.ts. A listing that cleared the bar when it
  // was created must not be editable back below it, and clearing a field is
  // touching it. Fields the patch leaves alone are not judged: a patch is
  // partial by design here more than anywhere — the iOS app re-submits a proof
  // document with `PATCH { ownership_doc }` and nothing else, and its edit screen
  // never sends `images` at all, because photos travel through the /images
  // routes (which carry their own floor — see deleteListingImage).
  //
  // Two of the rules span more than one column — the pin is a lat/lng pair, the
  // area can be answered by a region OR by a resort — so when the patch touches
  // either, the half already stored is read and merged before judging. That read
  // doubles as the ownership check, which is why a miss returns the same `null`
  // (404) the UPDATE would have.
  const touchesMergedField =
    patch.region !== undefined ||
    patch.resort_id !== undefined ||
    patch.resort_name !== undefined ||
    patch.lat !== undefined ||
    patch.lng !== undefined
  let current: ListingCurrentState = {}
  if (touchesMergedField) {
    const { rows: cur } = await pool.query(
      `SELECT region, resort_id, resort_name, lat::float8 AS lat, lng::float8 AS lng
         FROM listings WHERE id = $1 AND host_id = $2`,
      [listingId, hostUserId]
    )
    if (!cur.length) return null
    current = cur[0] as ListingCurrentState
  }
  // The weekend rate and the days it is charged on are a pair (see
  // listing-pricing-core.ts), and a patch may carry either half. Judging the days
  // needs a rate, so when only the days arrive the stored rate is read first —
  // otherwise "I moved my weekend to Thu+Fri" would be judged as though the
  // listing had no weekend rate at all and would quietly store nothing.
  // The bedroom count and the property type are a PAIR — the cap on one comes
  // from the other — and a patch may carry either half, or both. Whichever half
  // is missing is read from the row, the same way the pin and the weekend rate
  // are read above, and the pair that RESULTS from this save is what gets
  // judged. All three shapes have to be caught, because each is a real edit:
  //
  //   { bedrooms: 40 }                      → judged against the stored type
  //   { property_type: 'Cabin' }            → the stored 8 bedrooms are now a
  //                                           Cabin's, and 8 is not a Cabin
  //   { property_type: 'Cabin', bedrooms }  → judged against the new type
  //
  // The middle one is the one a client cannot be trusted to catch: it changes no
  // number at all, so a patch built from "only the fields the host edited" sends
  // the type by itself and nothing on this door would have looked at bedrooms.
  const touchesBedroomPair = patch.bedrooms !== undefined || patch.property_type !== undefined
  let patchPropertyType: unknown = patch.property_type
  let bedroomsToJudge: unknown = patch.bedrooms
  if (touchesBedroomPair && (patch.bedrooms === undefined || patch.property_type === undefined)) {
    const { rows: pair } = await pool.query(
      `SELECT property_type, bedrooms FROM listings WHERE id = $1 AND host_id = $2`,
      [listingId, hostUserId]
    )
    // Same as the reads around it: a miss is a listing that isn't theirs, and it
    // gets the null the UPDATE would have returned.
    if (!pair.length) return null
    if (patch.property_type === undefined) patchPropertyType = pair[0].property_type ?? null
    // A NULL stored count is a question nobody answered — there is nothing to
    // refuse, and the type edit passes through untouched.
    if (patch.bedrooms === undefined) bedroomsToJudge = pair[0].bedrooms ?? undefined
  }
  const touchesWeekend =
    patch.weekend_price !== undefined ||
    patch.weekend_days !== undefined ||
    patch.monthly_weekend_prices !== undefined
  let storedWeekendPrice: number | null = null
  let storedWeekendMonths: Record<string, number> = {}
  if (touchesWeekend && (patch.weekend_price === undefined || patch.monthly_weekend_prices === undefined)) {
    const { rows: wk } = await pool.query(
      `SELECT weekend_price::float8 AS weekend_price, monthly_weekend_prices FROM listings WHERE id = $1 AND host_id = $2`,
      [listingId, hostUserId]
    )
    // Same as the read above: a miss is a listing that isn't theirs, and it gets
    // the null the UPDATE would have returned.
    if (!wk.length) return null
    storedWeekendPrice = wk[0].weekend_price ?? null
    storedWeekendMonths = wk[0].monthly_weekend_prices ?? {}
  }
  // The property type and the amenities are a PAIR for a room listing (see
  // listing-room-policy.ts): a Room must carry exactly one bathroom tag, and any
  // other type carries neither. Same shape as the bedroom pair above —
  // whichever half the patch leaves out is read from the row, and the pair that
  // RESULTS from the save is judged. `{ property_type: 'Room' }` alone is
  // refused unless the stored amenities already answer the bathroom question;
  // `{ property_type: 'Apartment' }` alone quietly drops a stored tag.
  const touchesRoomPair = patch.property_type !== undefined || patch.amenities !== undefined
  let roomAmenitiesToStore: string[] | null = null
  if (touchesRoomPair) {
    let roomType: unknown = patch.property_type
    let storedAmenities: string[] = []
    if (patch.property_type === undefined || patch.amenities === undefined) {
      const { rows: rp } = await pool.query(
        `SELECT property_type, COALESCE(amenities, '{}') AS amenities FROM listings WHERE id = $1 AND host_id = $2`,
        [listingId, hostUserId]
      )
      if (!rp.length) return null
      if (patch.property_type === undefined) roomType = rp[0].property_type ?? null
      storedAmenities = Array.isArray(rp[0].amenities) ? rp[0].amenities : []
    }
    const amenities = patch.amenities !== undefined ? assertAmenities(patch.amenities) : storedAmenities
    const roomProblem = checkRoomListing(roomType, amenities)
    if (roomProblem) throw new ListingInputError(roomProblemMessage(roomProblem))
    const normalized = normalizeRoomAmenities(roomType, amenities)
    // Written when the host sent amenities, or when the type change strips a
    // bathroom tag that no longer applies. Otherwise the column is left alone,
    // because an edit marks a listing for re-review.
    const changed = normalized.length !== storedAmenities.length || normalized.some((a, i) => a !== storedAmenities[i])
    if (patch.amenities !== undefined || changed) roomAmenitiesToStore = normalized
  }
  const editProblem = checkListingEdit(patch, current)
  if (editProblem) throw new ListingInputError(listingCompletenessProblemMessage(editProblem))

  const sets: string[] = []
  const vals: unknown[] = [listingId, hostUserId]
  const touched: ListingEditField[] = []
  // Column name === patch key for every scalar field, so one helper covers them all.
  const put = (field: Exclude<ListingEditField, 'images'>, val: unknown, cast = '') => {
    vals.push(val)
    sets.push(`${field} = $${vals.length}${cast}`)
    touched.push(field)
  }

  // --- Moderation-relevant fields ---
  // Guarded on edit as well as on create — otherwise a clean listing could be
  // published and then quietly edited to carry a number.
  if (patch.title !== undefined) {
    // `.slice(0, 200)` used to stand here and silently truncated; the policy
    // refuses an over-long title instead of storing half of one.
    const title = assertListingTitle(patch.title)
    await guardContent(hostUserId, title, 'listing', { type: 'listing', id: listingId })
    put('title', title)
  }
  if (patch.description !== undefined) {
    const description = assertText(patch.description, 'Description').slice(0, 5000)
    await guardContent(hostUserId, description, 'listing', { type: 'listing', id: listingId })
    put('description', description)
  }
  if (patch.location !== undefined) put('location', assertText(patch.location, 'Location').slice(0, 200))
  if (patch.country !== undefined) put('country', String(patch.country ?? '').trim().slice(0, 100) || null)
  // Resort is THREE columns (resort_id, resort_name, region) driven by one logical
  // edit, so it cannot go through put(), which maps one field to one column. When a
  // resort is chosen its region wins, so the standalone region edit is skipped.
  const resortEdited = patch.resort_id !== undefined || patch.resort_name !== undefined
  if (patch.region !== undefined && !resortEdited) put('region', await assertRegion(patch.region))
  if (resortEdited) {
    // A listing that was created with a real compound name must not be editable
    // down to `!!!!!` afterwards — same rule the create door runs.
    assertResortName(patch.resort_id, patch.resort_name)
    const sel = await resolveResortSelection({
      resortId: patch.resort_id === undefined ? null : String(patch.resort_id ?? '') || null,
      resortName: patch.resort_name === undefined ? null : (patch.resort_name as string | null),
      region: patch.region === undefined ? null : await assertRegion(patch.region),
      userId: hostUserId,
    })
    vals.push(sel.resort_id); sets.push(`resort_id = $${vals.length}::uuid`)
    vals.push(sel.resort_name); sets.push(`resort_name = $${vals.length}`)
    vals.push(sel.region); sets.push(`region = $${vals.length}`)
    touched.push('resort')
  }
  if (patch.lat !== undefined) put('lat', assertCoord(patch.lat, 'Latitude', 90))
  if (patch.lng !== undefined) put('lng', assertCoord(patch.lng, 'Longitude', 180))
  if (patch.property_type !== undefined) put('property_type', assertPropertyType(patch.property_type))
  // The four counts, floored at 1 and capped from above by
  // listing-capacity-policy.ts. Bedrooms, beds and bathrooms used to be floored
  // at 0 here, so a listing created with a real capacity could be edited down to
  // a place with nowhere to sleep — and nothing capped them at all, so the same
  // door could edit a Cabin UP to 40 bedrooms. Bedrooms carry the property type
  // resolved above; the other three take their blanket ceiling.
  if (patch.max_guests !== undefined) put('max_guests', assertCapacity(patch.max_guests, 'guests', 1))
  // Judged even when the patch carries no bedroom count of its own — see
  // touchesBedroomPair above. `assertCapacity` returns the number rather than
  // writing it; only a bedroom count the host actually SENT is written back,
  // because re-writing the stored one would mark the column as edited (and this
  // table's edits send a listing back for review).
  if (touchesBedroomPair) {
    const bedrooms = assertCapacity(bedroomsToJudge, 'bedrooms', 1, patchPropertyType)
    if (patch.bedrooms !== undefined) put('bedrooms', bedrooms)
  }
  if (patch.beds !== undefined) put('beds', assertCapacity(patch.beds, 'beds', 1))
  if (patch.bathrooms !== undefined) put('bathrooms', assertCapacity(patch.bathrooms, 'bathrooms', 1))
  // Validated and normalized with the room pair above.
  if (roomAmenitiesToStore !== null) put('amenities', roomAmenitiesToStore)
  if (patch.ownership_doc !== undefined) {
    put('ownership_doc', assertOwnershipDoc(patch.ownership_doc))
  }

  // --- Commercial fields (same re-review rule today) ---
  if (patch.price_per_night !== undefined) {
    const price = Number(patch.price_per_night)
    if (!Number.isFinite(price) || price <= 0) throw new ListingInputError('Price must be greater than 0')
    put('price_per_night', Math.round(price))
  }
  if (touchesWeekend) {
    // A rate the host typed has to be money. Empty (null / '') still means "no
    // weekend rate" and is how weekend pricing is turned off; `0` is a typo or a
    // misread field, and cleanPrice used to turn it into the former — the edit
    // saved, the pricing screen reopened blank, and nothing said why.
    let rate = storedWeekendPrice
    if (patch.weekend_price !== undefined) {
      const checked = checkWeekendPrice(patch.weekend_price)
      if (!checked.ok) throw new ListingInputError(weekendPriceMessage(checked.problem))
      rate = checked.value === null ? null : Math.round(checked.value)
      put('weekend_price', rate)
    }
    let weekendMonths = storedWeekendMonths
    if (patch.monthly_weekend_prices !== undefined) {
      const checked = checkMonthlyPrices(patch.monthly_weekend_prices)
      if (!checked.ok) throw new ListingInputError(monthPriceMessage(checked.problem, checked.month, 'weekend'))
      weekendMonths = checked.value
      put('monthly_weekend_prices', JSON.stringify(weekendMonths), '::jsonb')
    }
    // The days belong to every weekend rate, flat or per-month, so they are only
    // cleared once the last of them is gone. A client that predates the per-month
    // rates clears the flat one with `weekend_days: null`; that must not refuse
    // the save, or drop the days, while month rates are still using them.
    const anyRate = anyWeekendRate(rate, weekendMonths)
    if (patch.weekend_days === undefined || (patch.weekend_days === null && rate === null)) {
      // An omitted key keeps its current value — that is what a patch means here,
      // and it is what keeps an OLDER mobile build (which sends the rate alone)
      // from quietly stamping Fri+Sat over a weekend the host moved on the web.
      // The one exception is a rate being cleared: it takes its days with it, so
      // turning weekend pricing off leaves nothing behind to turn back on.
      if (anyRate === null) put('weekend_days', null, '::int[]')
    } else {
      // Days the host actually chose. resolveWeekendSchedule refuses the two
      // sets that cannot mean what they say — the whole week (which leaves
      // price_per_night applying to no night at all) and none of it under a real
      // rate (a rate that could never be charged).
      const schedule = resolveWeekendSchedule(anyRate, patch.weekend_days)
      if (!schedule.ok) throw new ListingInputError(weekendDaysMessage(schedule.problem))
      put('weekend_days', schedule.days, '::int[]')
    }
  }
  if (patch.monthly_prices !== undefined) {
    // Same rule, one rung down: a blank month is cleared, a month typed as 0 is
    // named and refused rather than quietly dropped from the map.
    const months = checkMonthlyPrices(patch.monthly_prices)
    if (!months.ok) throw new ListingInputError(monthPriceMessage(months.problem, months.month))
    put('monthly_prices', JSON.stringify(months.value), '::jsonb')
  }
  if (patch.weekly_discount !== undefined) put('weekly_discount', clampDiscount(patch.weekly_discount))
  if (patch.monthly_discount !== undefined) put('monthly_discount', clampDiscount(patch.monthly_discount))
  if (patch.cancellation_policy !== undefined) put('cancellation_policy', normalizePolicy(String(patch.cancellation_policy)))
  for (const field of ['check_in_time', 'check_out_time'] as const) {
    if (patch[field] === undefined) continue
    const t = normalizeCheckTime(patch[field])
    if (!t.ok) throw new ListingInputError(checkTimeMessage(field))
    put(field, t.value)
  }

  // --- Photos (listing_images rows, replaced wholesale when supplied) ---
  // null = not sent (leave photos alone); [] = sent empty (clear them).
  const nextPhotos = patch.images === undefined ? null : assertPhotoSet(patch.images)
  if (nextPhotos !== null) touched.push('images')

  if (!touched.length) throw new ListingInputError('No listing fields to update')
  const requeue = requeuesForReview(touched)

  // As in addListingImages: upload before the transaction, insert the URLs.
  // Photos already stored as URLs pass through untouched, so re-saving a
  // listing whose photos have not changed uploads nothing.
  const storedPhotos = nextPhotos === null ? null : await storeListingPhotos(listingId, nextPhotos)

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    if (sets.length || requeue) {
      // Ownership + the re-review flip in ONE statement — nothing can bypass it.
      const { rowCount } = await client.query(
        `UPDATE listings SET ${[...sets, ...(requeue ? [REQUEUE_SET] : [])].join(', ')}
          WHERE id = $1 AND host_id = $2`,
        vals
      )
      if (!rowCount) {
        await client.query('ROLLBACK')
        return null
      }
    } else if (!(await ownsListing(client, listingId, hostUserId))) {
      await client.query('ROLLBACK')
      return null
    }
    if (storedPhotos !== null) await replaceListingImages(client, listingId, storedPhotos)
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }

  const updated = await getListingById(listingId, { asHost: true })
  if (updated && requeue) await notifyListingRequeued(updated)
  return updated
}

// ---- Photos (listing_images) ------------------------------------------------
// Add / delete / reorder, each ownership-checked through listings.host_id and each
// re-queuing the listing — a photo change is exactly what a moderator looks at.

/** Does this host own this listing? (Row locked for the rest of the transaction.) */
async function ownsListing(client: PoolClient, listingId: string, hostUserId: string): Promise<boolean> {
  const { rowCount } = await client.query(
    `SELECT 1 FROM listings WHERE id = $1 AND host_id = $2 FOR UPDATE`,
    [listingId, hostUserId]
  )
  return (rowCount ?? 0) > 0
}

/** The listing's review state as it stands NOW — read before an edit re-queues it,
 *  because that is the only moment it can be told from the state the edit produces.
 *  Decides whether the edit is announced; see listing-requeue-core.ts. */
async function reviewStateBefore(
  client: PoolClient,
  listingId: string,
  hostUserId: string
): Promise<{ approval_status: string | null; is_published: boolean | null } | null> {
  const { rows } = await client.query(
    `SELECT approval_status, is_published FROM listings WHERE id = $1 AND host_id = $2`,
    [listingId, hostUserId]
  )
  return (rows[0] as { approval_status: string | null; is_published: boolean | null }) ?? null
}

/** Re-queue for admin review inside an open transaction. Ownership re-checked. */
async function requeueListing(client: PoolClient, listingId: string, hostUserId: string): Promise<void> {
  await client.query(`UPDATE listings SET ${REQUEUE_SET} WHERE id = $1 AND host_id = $2`, [listingId, hostUserId])
}

/** Swap a listing's whole photo set — array order becomes display order (first = cover). */
async function replaceListingImages(client: PoolClient, listingId: string, urls: string[]): Promise<void> {
  await client.query(`DELETE FROM listing_images WHERE listing_id = $1`, [listingId])
  for (let i = 0; i < urls.length; i++) {
    await client.query(`INSERT INTO listing_images (listing_id, url, "order") VALUES ($1,$2,$3)`, [listingId, urls[i], i])
  }
}

/** Host appends photos to their own listing (kept under MAX_LISTING_PHOTOS) →
 *  re-queues for review. Returns the refreshed listing, or null if not theirs. */
export async function addListingImages(
  listingId: string,
  hostUserId: string,
  urls: unknown
): Promise<Listing | null> {
  if (!isUuid(listingId) || !isUuid(hostUserId)) return null
  const list = Array.isArray(urls) ? urls : [urls]
  if (!list.length) throw new ListingInputError('Please attach at least one photo')
  const validated = list.map((u) => assertImageSrc(u, 'Each photo must be an image'))
  // Bytes go to Blob BEFORE the transaction opens: an upload is network I/O and
  // must never run while this listing's row lock is held. What gets inserted is
  // the returned URL — see blob-store.ts.
  const photos = await storeListingPhotos(listingId, validated)

  const client = await pool.connect()
  // Whether the host and the admins hear about this. Decided from the row as it
  // stands before the re-queue overwrites the answer — a listing already sitting
  // in the queue has nothing to announce, and the phones append a new listing's
  // photos a batch at a time, so without this a 15-photo create sent several
  // "back under review" pushes about a listing that had never been live.
  let announce = false
  try {
    await client.query('BEGIN')
    if (!(await ownsListing(client, listingId, hostUserId))) {
      await client.query('ROLLBACK')
      return null
    }
    announce = shouldAnnounceRequeue(photosRequeue(), await reviewStateBefore(client, listingId, hostUserId))
    const { rows } = await client.query(
      `SELECT count(*)::int AS count, COALESCE(max("order"), -1)::int AS max_order
         FROM listing_images WHERE listing_id = $1`,
      [listingId]
    )
    const { count, max_order } = rows[0] as { count: number; max_order: number }
    if (!fitsPhotoCap(count, photos.length)) {
      throw new ListingInputError(`A listing can have at most ${MAX_LISTING_PHOTOS} photos`)
    }
    for (let i = 0; i < photos.length; i++) {
      await client.query(
        `INSERT INTO listing_images (listing_id, url, "order") VALUES ($1,$2,$3)`,
        [listingId, photos[i], max_order + 1 + i]
      )
    }
    if (photosRequeue()) await requeueListing(client, listingId, hostUserId)
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }

  const updated = await getListingById(listingId, { asHost: true })
  if (updated && announce) await notifyListingRequeued(updated)
  return updated
}

/** Host removes one photo from their own listing (the remaining orders are
 *  re-packed to 0..n-1, so the next photo becomes the cover) → re-queues for review. */
export async function deleteListingImage(
  listingId: string,
  hostUserId: string,
  imageId: string
): Promise<Listing | null> {
  if (!isUuid(listingId) || !isUuid(hostUserId) || !isUuid(imageId)) return null

  const client = await pool.connect()
  // See addListingImages: read before the edit, or it always reads 'pending'.
  let announce = false
  try {
    await client.query('BEGIN')
    announce = shouldAnnounceRequeue(photosRequeue(), await reviewStateBefore(client, listingId, hostUserId))
    // Ownership via a join back to listings.host_id — the image id alone proves nothing.
    const { rowCount } = await client.query(
      `DELETE FROM listing_images li
        USING listings l
        WHERE li.id = $3 AND li.listing_id = $1 AND l.id = li.listing_id AND l.host_id = $2`,
      [listingId, hostUserId, imageId]
    )
    if (!rowCount) {
      await client.query('ROLLBACK')
      return null
    }
    // A listing needs a photo — the create door and the edit patch both refuse a
    // listing without one (listing-completeness-policy.ts), and removing them one
    // at a time from here is the same listing arriving at the same place. Counted
    // after the delete, inside the transaction, so the answer is the one this
    // statement actually produced; the ROLLBACK puts the photo back.
    const { rows: left } = await client.query(
      `SELECT count(*)::int AS count FROM listing_images WHERE listing_id = $1`,
      [listingId]
    )
    if ((left[0] as { count: number }).count < MIN_LISTING_PHOTOS) {
      await client.query('ROLLBACK')
      throw new ListingInputError(
        'A listing needs at least one photo — add another before removing this one'
      )
    }
    await client.query(
      `UPDATE listing_images li SET "order" = ranked.rn - 1
         FROM (SELECT id, row_number() OVER (ORDER BY "order", id) AS rn
                 FROM listing_images WHERE listing_id = $1) ranked
        WHERE li.id = ranked.id AND li."order" <> ranked.rn - 1`,
      [listingId]
    )
    if (photosRequeue()) await requeueListing(client, listingId, hostUserId)
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }

  const updated = await getListingById(listingId, { asHost: true })
  if (updated && announce) await notifyListingRequeued(updated)
  return updated
}

/** Host reorders their own listing's photos — `orderedImageIds` must list every
 *  photo of the listing exactly once; index 0 becomes the cover. Re-queues for review. */
export async function reorderListingImages(
  listingId: string,
  hostUserId: string,
  orderedImageIds: unknown
): Promise<Listing | null> {
  if (!isUuid(listingId) || !isUuid(hostUserId)) return null
  if (!Array.isArray(orderedImageIds)) throw new ListingInputError('Photo order must be a list of photo ids')
  const ids = orderedImageIds.map((v) => String(v ?? '').trim())
  if (!ids.length || ids.some((v) => !isUuid(v))) throw new ListingInputError('Photo order must be a list of photo ids')
  if (new Set(ids).size !== ids.length) throw new ListingInputError('Each photo can appear only once in the order')

  const client = await pool.connect()
  // See addListingImages: read before the edit, or it always reads 'pending'.
  let announce = false
  try {
    await client.query('BEGIN')
    if (!(await ownsListing(client, listingId, hostUserId))) {
      await client.query('ROLLBACK')
      return null
    }
    announce = shouldAnnounceRequeue(photosRequeue(), await reviewStateBefore(client, listingId, hostUserId))
    const { rows } = await client.query(`SELECT id FROM listing_images WHERE listing_id = $1`, [listingId])
    const current = new Set((rows as { id: string }[]).map((r) => r.id))
    if (current.size !== ids.length || ids.some((id) => !current.has(id))) {
      throw new ListingInputError('The photo order must list every photo of this listing exactly once')
    }
    for (let i = 0; i < ids.length; i++) {
      await client.query(`UPDATE listing_images SET "order" = $3 WHERE id = $2 AND listing_id = $1`, [listingId, ids[i], i])
    }
    if (photosRequeue()) await requeueListing(client, listingId, hostUserId)
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }

  const updated = await getListingById(listingId, { asHost: true })
  if (updated && announce) await notifyListingRequeued(updated)
  return updated
}

/** A host edit put this listing back in the moderation queue: tell the host it's
 *  hidden until approved (the same shape as createListing's "submitted for review")
 *  and ping every admin so the /ops queue is picked up. Best-effort — a
 *  notification failure never fails the edit. */
async function notifyListingRequeued(listing: Listing): Promise<void> {
  try {
    if (listing.host_id) {
      await createNotification(listing.host_id, {
        type: 'listing_submitted',
        title: 'Listing back under review',
        body: `“${listing.title}” was updated, so it’s under review again. It stays hidden from guests until an admin approves it.`,
        link: '/host',
      })
      await sendPush(listing.host_id, {
        title: 'Listing back under review',
        body: `${listing.title} — hidden from guests until approved`,
        link: '/host',
      })
    }
    const { rows } = await pool.query(`SELECT id FROM users WHERE role = 'admin'`)
    for (const admin of rows as { id: string }[]) {
      await createNotification(admin.id, {
        type: 'listing_pending',
        title: 'Listing edited — needs review',
        body: `“${listing.title}” was edited by its host and is waiting for approval.`,
        link: '/ops',
      })
    }
  } catch (e) {
    console.error('notifyListingRequeued failed (ignored):', e)
  }
}

// ---- Stay guide (host-authored content on a confirmed booking) ---------------
// The host enriches a confirmed reservation with info blocks, photos, QR links to
// places and attachments; the guest sees them on the stay pass the QR opens.
// bookings.host_notes (free text) still works exactly as before — these are
// structured items alongside it.

export const STAY_GUIDE_KINDS = ['info', 'photo', 'place_qr', 'attachment'] as const
export type StayGuideKind = (typeof STAY_GUIDE_KINDS)[number]

export interface StayGuideItem {
  id: string
  kind: StayGuideKind
  title: string | null
  body: string | null
  url: string | null
  order: number
}

/** Display fields only — never the booking id or anything about the guest. The
 *  public stay page returns exactly this shape too. */
const GUIDE_COLS = `g.id::text AS id, g.kind, g.title, g.body, g.url, g."order"`
const GUIDE_ORDER = `ORDER BY g."order", g.created_at`

const MAX_GUIDE_ASSET = 3_500_000 // same cap as ownership docs / payment proofs
const MAX_GUIDE_TITLE = 120
const MAX_GUIDE_BODY = 4000
const MAX_GUIDE_LINK = 2000

/** One of the four item types, else a guest-readable error. */
function assertGuideKind(kind: unknown): StayGuideKind {
  const k = String(kind ?? '').trim().toLowerCase()
  if (!(STAY_GUIDE_KINDS as readonly string[]).includes(k)) {
    throw new Error('Choose a type: info, photo, place_qr or attachment')
  }
  return k as StayGuideKind
}

/** Host-typed text, capped and stored as PLAIN TEXT — it is rendered to strangers
 *  on the public pass, so every client escapes it (never dangerouslySetInnerHTML). */
function cleanGuideText(v: unknown, max: number): string | null {
  const s = String(v ?? '').trim()
  return s ? s.slice(0, max) : null
}

/** Validate the item's URL for its kind (mirrors setListingOwnershipDoc):
 *   photo/attachment — an inline data: URL or an http(s) link, max ~3.5MB;
 *   place_qr        — a link the guest's phone will OPEN, so http(s) ONLY
 *                     (data: and javascript: are rejected);
 *   info            — carries no URL. */
function cleanGuideUrl(kind: StayGuideKind, url: unknown): string | null {
  const u = String(url ?? '').trim()
  if (kind === 'info') return null
  if (kind === 'place_qr') {
    if (!/^https?:\/\//i.test(u)) throw new Error('Please use a link starting with http:// or https://')
    if (u.length > MAX_GUIDE_LINK) throw new Error('That link is too long')
    return u
  }
  if (!/^(data:|https?:\/\/)/i.test(u)) {
    throw new Error(kind === 'photo' ? 'Please attach a photo' : 'Please attach a file')
  }
  if (u.length > MAX_GUIDE_ASSET) throw new Error('That file is too large (max ~3.5MB)')
  return u
}

/** Clamp the manual sort position. */
function clampGuideOrder(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null
  const n = Math.floor(Number(v))
  return Number.isFinite(n) ? Math.max(0, Math.min(9999, n)) : null
}

export interface StayGuideInput {
  kind: unknown
  title?: unknown
  body?: unknown
  url?: unknown
  order?: unknown
}

/** The booking's guide items. Read side only — callers authorize first. */
async function getStayGuideItems(bookingId: string): Promise<StayGuideItem[]> {
  const { rows } = await pool.query(
    `SELECT ${GUIDE_COLS} FROM stay_guide_items g WHERE g.booking_id = $1 ${GUIDE_ORDER}`,
    [bookingId]
  )
  return rows as StayGuideItem[]
}

/** The guide for a reservation, for the booking's guest, the listing's host, or
 *  an admin — else null (same authorization shape as getBookingProof).
 *
 *  The GUEST additionally has to have a live pass. The guide is what the QR leads
 *  to — gate codes, the Wi-Fi password, directions — so serving it to a guest
 *  whose stay is confirmed but unpaid hands over the keys before the money
 *  arrives, exactly as the QR itself did. The host and an operator always read
 *  it: the host has to be able to write it while the guest pays. */
export async function listStayGuide(
  bookingId: string,
  requester: { id: string; role: string },
): Promise<StayGuideItem[] | null> {
  if (!isUuid(bookingId)) return null
  const auth = await pool.query(
    `SELECT b.user_id, l.host_id, b.status,
            COALESCE(b.payment_status, 'unpaid') AS payment_status,
            b.paid_at,
            (SELECT pp.status FROM payment_proofs pp WHERE pp.booking_id = b.id
              ORDER BY pp.submitted_at DESC LIMIT 1) AS payment_proof_status
       FROM bookings b JOIN listings l ON l.id = b.listing_id WHERE b.id = $1`,
    [bookingId]
  )
  const a = auth.rows[0]
  if (!a) return null
  const isStaff = requester.role === 'admin'
  const isHost = requester.id === a.host_id
  const isGuest = requester.id === a.user_id
  if (!isStaff && !isHost && !isGuest) return null
  // A guest with no live pass gets an empty guide, not a 403 — there is nothing
  // wrong with the request, there is simply nothing to show them yet.
  if (isGuest && !isHost && !isStaff && !isLiveStayPass(a)) return []
  return getStayGuideItems(bookingId)
}

/**
 * Host adds an item to one of THEIR confirmed bookings. Ownership + the confirmed
 * gate live in the INSERT ... SELECT itself, so a client-supplied host id can
 * never widen it: no matching (booking, host) row → no insert → null.
 * Omitting `order` appends the item to the end of the guide.
 */
export async function addStayGuideItem(
  bookingId: string,
  hostUserId: string,
  input: StayGuideInput,
): Promise<StayGuideItem | null> {
  if (!isUuid(bookingId) || !isUuid(hostUserId)) return null
  const kind = assertGuideKind(input.kind)
  const title = cleanGuideText(input.title, MAX_GUIDE_TITLE)
  const body = cleanGuideText(input.body, MAX_GUIDE_BODY)
  const url = cleanGuideUrl(kind, input.url)
  if (kind === 'info' && !title && !body) throw new Error('Add a title or some text for this item')
  const { rows } = await pool.query(
    `WITH ins AS (
       INSERT INTO stay_guide_items (booking_id, kind, title, body, url, "order")
       SELECT b.id, $3, $4, $5, $6,
              COALESCE($7::int, (SELECT COALESCE(max(x."order"), -1) + 1 FROM stay_guide_items x WHERE x.booking_id = b.id))
         FROM bookings b JOIN listings l ON l.id = b.listing_id
        WHERE b.id = $1 AND l.host_id = $2 AND b.status = 'confirmed'
       RETURNING *
     )
     SELECT ${GUIDE_COLS} FROM ins g`,
    [bookingId, hostUserId, kind, title, body, url, clampGuideOrder(input.order)]
  )
  return (rows[0] as StayGuideItem) ?? null
}

/** Host edits / reorders one of their items. `kind` is immutable (delete + re-add
 *  to change it) so the URL rules can't be swapped out from under an item.
 *  Only the fields present in `patch` change; ownership is enforced in the SQL. */
export async function updateStayGuideItem(
  bookingId: string,
  itemId: string,
  hostUserId: string,
  patch: { title?: unknown; body?: unknown; url?: unknown; order?: unknown },
): Promise<StayGuideItem | null> {
  if (!isUuid(bookingId) || !isUuid(itemId) || !isUuid(hostUserId)) return null
  // The item's own kind decides how a new URL is validated.
  const cur = await pool.query(
    `SELECT g.kind FROM stay_guide_items g
       JOIN bookings b ON b.id = g.booking_id
       JOIN listings l ON l.id = b.listing_id
      WHERE g.id = $1 AND b.id = $2 AND l.host_id = $3`,
    [itemId, bookingId, hostUserId]
  )
  if (!cur.rows[0]) return null
  const kind = cur.rows[0].kind as StayGuideKind
  const hasTitle = patch.title !== undefined
  const hasBody = patch.body !== undefined
  const hasUrl = patch.url !== undefined && kind !== 'info'
  const { rows } = await pool.query(
    `WITH upd AS (
       UPDATE stay_guide_items g SET
         title = CASE WHEN $4::boolean THEN $5 ELSE g.title END,
         body  = CASE WHEN $6::boolean THEN $7 ELSE g.body END,
         url   = CASE WHEN $8::boolean THEN $9 ELSE g.url END,
         "order" = COALESCE($10::int, g."order")
       FROM bookings b, listings l
       WHERE g.id = $1 AND g.booking_id = b.id AND b.id = $2
         AND l.id = b.listing_id AND l.host_id = $3
       RETURNING g.*
     )
     SELECT ${GUIDE_COLS} FROM upd g`,
    [
      itemId, bookingId, hostUserId,
      hasTitle, hasTitle ? cleanGuideText(patch.title, MAX_GUIDE_TITLE) : null,
      hasBody, hasBody ? cleanGuideText(patch.body, MAX_GUIDE_BODY) : null,
      hasUrl, hasUrl ? cleanGuideUrl(kind, patch.url) : null,
      clampGuideOrder(patch.order),
    ]
  )
  return (rows[0] as StayGuideItem) ?? null
}

/** Host removes one of their items. True if a row was deleted. */
export async function deleteStayGuideItem(
  bookingId: string,
  itemId: string,
  hostUserId: string,
): Promise<boolean> {
  if (!isUuid(bookingId) || !isUuid(itemId) || !isUuid(hostUserId)) return false
  const { rowCount } = await pool.query(
    `DELETE FROM stay_guide_items g
      USING bookings b, listings l
      WHERE g.id = $1 AND g.booking_id = b.id AND b.id = $2
        AND l.id = b.listing_id AND l.host_id = $3`,
    [itemId, bookingId, hostUserId]
  )
  return (rowCount ?? 0) > 0
}

export interface StayPass {
  reservation_code: string | null
  title: string
  location: string | null
  region: string | null
  check_in: string
  check_out: string
  guests: number
  status: string
  payment_status: string
  /** Set once the payment was APPROVED; null while the transfer is unpaid,
   *  submitted or disputed. Half of `is_live` — exposed so the pass page can
   *  explain *why* a pass isn't live yet without re-deriving the rule. */
  paid_at: string | null
  /** Latest payment_proofs.status (null when the guest hasn't uploaded one). */
  payment_proof_status: string | null
  /** `isLiveStayPass` evaluated server-side — confirmed AND paid, or completed.
   *  THE flag a client should render on; the raw columns are for copy. */
  is_live: boolean
  host_notes: string | null
  guest_name: string | null
  host_name: string | null
  image: string | null
  /** Host-authored guide items (empty unless the pass is live — see `is_live`). */
  guide: StayGuideItem[]
}

/** Normalize a code coming off a QR / URL segment. Returns null when there is no
 *  usable code — including the literal "null"/"undefined" that a client with an
 *  unconfirmed booking may have stringified into the link. A pending booking has
 *  reservation_code NULL, so it can never be reached by code at all. A confirmed
 *  but UNPAID booking does have a code; `is_live` is what stops it (see
 *  `isLiveStayPass`). */
export function normalizeStayCode(code: unknown): string | null {
  const c = String(code ?? '').trim().toUpperCase()
  if (!c || c === 'NULL' || c === 'UNDEFINED' || c === 'NONE') return null
  return c
}

/** Public stay "pass" data, looked up by the reservation code embedded in the
 *  QR. Returns only non-sensitive fields (no emails/phones, no ids) so the QR
 *  link is safe to open by anyone holding the code.
 *
 *  The row is returned for any status so the page can say something useful
 *  ("waiting on your payment", "this reservation was cancelled") rather than
 *  "not found" — but `is_live` carries the real verdict and the host's guide is
 *  withheld unless it is true. */
export async function getStayByCode(code: string): Promise<StayPass | null> {
  const c = normalizeStayCode(code)
  if (!c) return null
  const { rows } = await pool.query(
    `SELECT b.id, b.reservation_code,
            l.title, l.location, l.region,
            to_char(b.check_in, 'YYYY-MM-DD') AS check_in,
            to_char(b.check_out, 'YYYY-MM-DD') AS check_out,
            b.guests, b.status, COALESCE(b.payment_status, 'unpaid') AS payment_status,
            to_char(b.paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS paid_at,
            (SELECT pp.status FROM payment_proofs pp WHERE pp.booking_id = b.id
              ORDER BY pp.submitted_at DESC LIMIT 1) AS payment_proof_status,
            b.host_notes,
            (SELECT split_part(u.full_name, ' ', 1) FROM users u WHERE u.id = b.user_id) AS guest_name,
            (SELECT u.full_name FROM users u WHERE u.id = l.host_id) AS host_name,
            (SELECT url FROM listing_images li WHERE li.listing_id = l.id ORDER BY li."order" LIMIT 1) AS image
       FROM bookings b JOIN listings l ON l.id = b.listing_id
      WHERE b.reservation_code IS NOT NULL AND upper(b.reservation_code) = $1 LIMIT 1`,
    [c]
  )
  const row = rows[0] as (Omit<StayPass, 'guide' | 'is_live'> & { id: string }) | undefined
  if (!row) return null
  const { id, ...pass } = row
  // THE gate, shared with the web / iOS / Android: confirmed AND paid, or
  // completed. A booking the host merely approved is NOT a live pass — the code
  // is minted at that transition but the money arrives afterwards, so serving
  // the pass there hands out a QR for a stay nobody has paid for.
  const is_live = isLiveStayPass({
    status: pass.status,
    payment_state: pass.payment_status,
    payment_proof_status: pass.payment_proof_status,
    paid_at: pass.paid_at,
  })
  // The guide belongs to a live stay: while it is unpaid — and once it is
  // cancelled/rejected — the host's content (gate codes, directions…) stops
  // being served. Best-effort so a dev DB without the table still renders the pass.
  let guide: StayGuideItem[] = []
  if (is_live) {
    try {
      guide = await getStayGuideItems(id)
    } catch (e) {
      console.error('stay guide unavailable (run the stay_guide_items migration):', e)
    }
  }
  return { ...pass, is_live, guide }
}

// ---- Reservation lifecycle: host listings + booking confirmation -------------

/** THE reservation-code generator — one format for every surface (backend, web,
 *  iOS, Android): "QK-" + 6 chars from an alphabet with no ambiguous glyphs, e.g.
 *  "QK-7F3K9Q". Never derive a code from the booking id; the stored column is the
 *  only truth, and it is written exactly once, at confirmation (see issueCodeSql). */
export function genReservationCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no ambiguous chars
  let s = ''
  for (let i = 0; i < 6; i++) s += alphabet[randomInt(0, alphabet.length)]
  return `QK-${s}`
}

export interface CreateListingInput {
  title: string
  description?: string
  location?: string
  country?: string
  pricePerNight: number
  bedrooms?: number
  beds?: number
  bathrooms?: number
  maxGuests?: number
  propertyType?: string
  region?: string
  /** Resort picked from the catalog. Wins over resortName. */
  resortId?: string | null
  /** Free text the host typed via "Other". Queued for admin review. */
  resortName?: string | null
  lat?: number
  lng?: number
  images?: string[]
  amenities?: string[]
  cancellationPolicy?: string
  ownershipDoc?: string
  weeklyDiscount?: number
  monthlyDiscount?: number
  weekendPrice?: number | null
  /** Which weekdays the weekend rate applies to (0=Sun … 6=Sat). `undefined`
   *  means the client never asked the host — see resolveWeekendSchedule, which
   *  is the one place that decides what that silence means. */
  weekendDays?: unknown
  monthlyPrices?: unknown
  /** Weekend rate per month, "1".."12". */
  monthlyWeekendPrices?: unknown
  /** "HH:MM"; absent → 14:00 / 12:00. See check-times-core.ts. */
  checkInTime?: unknown
  checkOutTime?: unknown
}

/** Clamp a percent discount to 0..90 (integers). */
function clampDiscount(v: unknown): number {
  const n = Math.floor(Number(v) || 0)
  return Math.max(0, Math.min(90, n))
}

// cleanPrice / cleanMonthlyPrices used to live here. Both answered "nothing" to
// a 0 — the one behaviour this whole pair of doors was silently wrong about —
// and checkWeekendPrice / checkMonthlyPrices in listing-pricing-core.ts replace
// them, so the API and the web forms now judge these fields with one file.

/** A host (or admin) creates a listing. Returns the full listing with images. */
export async function createListing(hostUserId: string, input: CreateListingInput): Promise<Listing> {
  if (!isUuid(hostUserId)) throw new Error('Invalid host id')
  // A title is what the listing IS everywhere it appears — the explore card, the
  // search result, the booking request. A non-empty check published `12345` and
  // `@@@@@` as a listing's name; listing-title-policy is what decides now, and it
  // is the same file the web repo runs, so the two doors onto this one database
  // cannot disagree about what a listing may be called.
  const title = assertListingTitle(input.title)
  const price = Number(input.pricePerNight)
  if (!Number.isFinite(price) || price <= 0) throw new Error('Price must be a positive number')
  // A title and a price were the WHOLE bar on both doors onto this table: a
  // listing was created with no description, no address, no area, no map pin and
  // no photos, and neither the web form nor either mobile wizard said otherwise.
  // listing-completeness-policy.ts is byte-identical to the web repo's copy
  // (check-listing-completeness-policy-parity.mjs keeps it that way), so the
  // phone and the website cannot disagree about what a listing must say.
  const incomplete = checkListingCompleteness({
    description: input.description,
    location: input.location,
    region: input.region,
    resort_id: input.resortId,
    resort_name: input.resortName,
    lat: input.lat,
    lng: input.lng,
    property_type: input.propertyType,
    images: input.images,
  })
  if (incomplete) throw new ListingInputError(listingCompletenessProblemMessage(incomplete))
  // How many rooms, beds, baths and guests — floored at 1 each, because a stay
  // with nowhere to sleep is not a stay, and capped from above, because a Cabin
  // with 40 bedrooms is not a cabin. Judged before anything is written so a 0 or
  // a 27,373 is refused rather than clamped into a number the host never chose;
  // see listing-capacity-policy.ts, which is the same file the web repo runs.
  // The bedroom cap depends on the property type, so it is judged against the
  // value that will actually be STORED below — including that `?? 'Apartment'`.
  const propertyType = input.propertyType ?? 'Apartment'
  const bedrooms = assertCapacity(input.bedrooms, 'bedrooms', 1, propertyType)
  const beds = assertCapacity(input.beds, 'beds', 1)
  const bathrooms = assertCapacity(input.bathrooms, 'bathrooms', 1)
  const maxGuests = assertCapacity(input.maxGuests, 'guests', 2)
  // A room must say whether its bathroom is private or shared; other types never
  // carry those tags. See listing-room-policy.ts.
  const rawAmenities = input.amenities === undefined ? [] : assertAmenities(input.amenities)
  const roomProblem = checkRoomListing(propertyType, rawAmenities)
  if (roomProblem) throw new ListingInputError(roomProblemMessage(roomProblem))
  const amenities = normalizeRoomAmenities(propertyType, rawAmenities)
  // A number in the listing copy reaches every guest at once, so the same guard
  // the chat runs applies to the fields a host writes freely.
  await guardContent(hostUserId, title, 'listing')
  await guardContent(hostUserId, input.description ?? '', 'listing')

  // New listings enter the moderation queue: unpublished + 'pending' until an
  // admin approves them (S7). Ownership doc (if provided) is stored for review.
  // Unlike the edit paths this one does NOT refuse the listing over a bad
  // document — create has always stored what it could and left the rest to the
  // moderation queue, and a host who attaches nothing usable simply lands there
  // with no document to review.
  const ownershipDoc = checkOwnershipDoc(input.ownershipDoc) === null ? String(input.ownershipDoc).trim() : null
  // The resort decides the region — that is the point of a resort belonging to one.
  // An unknown typed name is kept as free text AND queued for /ops.
  assertResortName(input.resortId, input.resortName)
  // The area is resolved first (curated, or typed under "Other") so a typed one
  // survives resolveResortSelection, which keeps whatever region it is handed.
  const area =
    input.region === undefined || input.region === null || String(input.region).trim() === ''
      ? null
      : await assertRegion(input.region)
  const resort = await resolveResortSelection({
    resortId: input.resortId,
    resortName: input.resortName,
    region: area,
    userId: hostUserId,
  })
  // The map pin. Create used to write whatever arrived straight into the column,
  // so a latitude of 999 was stored here while the patch path (assertCoord) had
  // always refused it. Whether the pin agrees with the country and region the
  // host chose is a softer question answered by listing-geo-policy.ts — the route
  // returns it as a warning and never refuses the listing over it.
  const lat = input.lat === undefined ? null : assertCoord(input.lat, 'Latitude', 90)
  const lng = input.lng === undefined ? null : assertCoord(input.lng, 'Longitude', 180)
  // The weekend rate and the days it is charged on, decided as ONE thing —
  // see listing-pricing-core.ts, the same file the web forms run before they
  // submit. A client that never mentions days (an older mobile build) gets
  // Fri+Sat — the weekend its own UI promised the host.
  //
  // The rate goes through checkWeekendPrice rather than cleanPrice, which is
  // what closes the last hole a typed `0` could still fall through. cleanPrice
  // answered null for 0, so the listing saved as though the host had never set
  // a weekend rate at all — no error, and a pricing screen that reopened blank.
  // Empty is still how weekend pricing is turned off; the mobile apps send an
  // explicit null for that and always have, so nothing that reaches this door
  // means "clear" by sending a zero.
  const weekendCheck = checkWeekendPrice(input.weekendPrice)
  if (!weekendCheck.ok) throw new ListingInputError(weekendPriceMessage(weekendCheck.problem))
  const weekendRate = weekendCheck.value === null ? null : Math.round(weekendCheck.value)
  const weekendMonthsCheck = checkMonthlyPrices(input.monthlyWeekendPrices)
  if (!weekendMonthsCheck.ok) {
    throw new ListingInputError(monthPriceMessage(weekendMonthsCheck.problem, weekendMonthsCheck.month, 'weekend'))
  }
  const weekendSchedule = resolveWeekendSchedule(
    anyWeekendRate(weekendRate, weekendMonthsCheck.value),
    input.weekendDays
  )
  if (!weekendSchedule.ok) throw new ListingInputError(weekendDaysMessage(weekendSchedule.problem))
  // …and the rung under it: the twelve optional per-month rates. A blank month
  // has no opinion and falls through to price_per_night, but a month the host
  // typed a 0 into is named and refused — cleanMonthlyPrices used to drop it,
  // and a dropped month is indistinguishable from one that was never set.
  const monthsCheck = checkMonthlyPrices(input.monthlyPrices)
  if (!monthsCheck.ok) throw new ListingInputError(monthPriceMessage(monthsCheck.problem, monthsCheck.month))
  const checkInTime = resolveCreateCheckTime(input.checkInTime, DEFAULT_CHECK_IN_TIME)
  if (checkInTime === null) throw new ListingInputError(checkTimeMessage('check_in_time'))
  const checkOutTime = resolveCreateCheckTime(input.checkOutTime, DEFAULT_CHECK_OUT_TIME)
  if (checkOutTime === null) throw new ListingInputError(checkTimeMessage('check_out_time'))
  const { rows } = await pool.query(
    `INSERT INTO listings
       (host_id, title, description, location, country, price_per_night, currency,
        bedrooms, beds, bathrooms, max_guests, property_type, region, lat, lng, listing_code, is_published, amenities,
        cancellation_policy, approval_status, ownership_doc, weekly_discount, monthly_discount, weekend_price, monthly_prices,
        resort_id, resort_name, weekend_days, check_in_time, check_out_time,
        monthly_weekend_prices)
     VALUES ($1,$2,$3,$4,$5,$6,'EGP',$7,$8,$9,$10,$11,$12,$13,$14,$15,false,$16,$17,'pending',$18,$19,$20,$21,$22::jsonb,$23,$24,$25,$26,$27,$28::jsonb)
     RETURNING id`,
    [
      hostUserId, title, input.description ?? null, input.location ?? null, input.country ?? null,
      price, bedrooms, beds,
      bathrooms, maxGuests,
      propertyType, resort.region, lat, lng, genReservationCode(),
      amenities, normalizePolicy(input.cancellationPolicy), ownershipDoc,
      clampDiscount(input.weeklyDiscount), clampDiscount(input.monthlyDiscount),
      weekendRate, JSON.stringify(monthsCheck.value),
      resort.resort_id, resort.resort_name, weekendSchedule.days,
      checkInTime, checkOutTime,
      JSON.stringify(weekendMonthsCheck.value),
    ]
  )
  const id = rows[0].id as string
  const images = photosForCreate(input.images)
  // The listing row exists, so its id can group the photos in Blob. Uploaded
  // here rather than inline in the loop so all of them go up concurrently.
  const storedImages = await storeListingPhotos(id, images)
  for (let i = 0; i < storedImages.length; i++) {
    await pool.query(`INSERT INTO listing_images (listing_id, url, "order") VALUES ($1,$2,$3)`, [id, storedImages[i], i])
  }
  const created = await getListingById(id, { asHost: true })
  if (!created) throw new Error('Failed to create listing')
  // New listings await admin approval before going live (S7).
  await createNotification(hostUserId, {
    type: 'listing_submitted',
    title: 'Listing submitted for review',
    body: `“${created.title}” is under review. We’ll let you know once it’s approved.`,
    link: '/host',
  })
  await sendPush(hostUserId, {
    title: 'Listing submitted for review',
    body: `${created.title} — pending approval`,
    link: '/host',
  })
  return created
}

/** A host's own listings — raw prices, plus guest_* for "guests pay X". */
export async function getHostListings(hostUserId: string): Promise<Listing[]> {
  if (!isUuid(hostUserId)) return []
  const { rows } = await pool.query(
    `SELECT ${LISTING_COLS_HOST} FROM listings l WHERE l.host_id = $1 ORDER BY l.created_at DESC`,
    [hostUserId]
  )
  return rows as Listing[]
}

/** What `hostSetListingPublished` did, for the client's confirmation toast. */
export interface HostVisibilityResult {
  id: string
  is_published: boolean
  unpublished_by_host: boolean
  /** Booking requests declined by a deactivate. Always 0 on a reactivate. */
  declined_requests: number
  /** On a reactivate that did NOT go live, who is still holding the listing
   *  down. Null when the listing is now visible to guests. */
  blocked_by: ReactivateBlock
  listing: Listing | null
}

/**
 * The host takes their own listing off the market, or puts it back.
 *
 * This is Quick In's answer to "delete my listing": there is no host-facing
 * DELETE and there is not going to be one. Bookings, reviews, payments, messages
 * and the stay guide all hang off this listing id; deleting the row would cascade
 * through every one of them and erase a guest's completed stay along with it. So
 * a takedown is `is_published = false` — search stops returning it (getListings
 * filters on the flag), createBooking refuses it, and the guest-facing detail
 * route answers 404 — while every existing record stays exactly as it was, and
 * the host can undo the whole thing later.
 *
 * DEACTIVATE also declines every booking request still waiting on this host.
 * Leaving them would have let a guest end up with a confirmed, paid-for stay at a
 * place the host has walked away from — the one outcome a takedown must not
 * produce. The clients warn with the exact count first (`pending_request_count`
 * rides along on the card) and the decline runs through the SAME setBookingStatus
 * a manual decline uses, so each guest gets the ordinary "your request was
 * declined" notification, push and email rather than silence.
 *
 * Order matters: the flag is written BEFORE the declines, so no new request can
 * slip into the window between the two and survive the sweep.
 *
 * REACTIVATE clears only the host's own flag. Whether the listing actually goes
 * live again is decided by everyone else still holding it down — an account
 * block, the identity gate, or the moderation queue — and `blocked_by` names the
 * first of those so the UI can say "reactivated, but it stays hidden until X"
 * instead of claiming a listing is live when it isn't. Clearing the flag against
 * a block is still worth doing: it means the listing returns the moment that
 * other reason clears, rather than staying dark forever.
 *
 * Returns null when the listing isn't this host's (ownership is enforced in the
 * SQL, so a stranger's listing simply matches no row).
 */
export async function hostSetListingPublished(
  listingId: string,
  hostUserId: string,
  next: boolean,
): Promise<HostVisibilityResult | null> {
  if (!isUuid(listingId) || !isUuid(hostUserId)) return null

  const { rows: current } = await pool.query(
    `SELECT COALESCE(is_published, false) AS is_published,
            COALESCE(unpublished_by_host, false) AS unpublished_by_host,
            COALESCE(unpublished_by_admin, false) AS unpublished_by_admin,
            COALESCE(unpublished_by_verification, false) AS unpublished_by_verification,
            COALESCE(approval_status, 'approved') AS approval_status
       FROM listings WHERE id = $1 AND host_id = $2`,
    [listingId, hostUserId],
  )
  const row = current[0] as VisibilityRow | undefined
  if (!row) return null

  if (!next) {
    // Take it down. `unpublished_by_host` is set even when the listing was already
    // unpublished for some other reason — that is how a host says "do not put this
    // back in front of guests when you approve it", and setListingApproval honours
    // the flag when it publishes.
    await pool.query(
      `UPDATE listings SET is_published = false, unpublished_by_host = true
        WHERE id = $1 AND host_id = $2`,
      [listingId, hostUserId],
    )
    const { rows: pending } = await pool.query(
      `SELECT id FROM bookings WHERE listing_id = $1 AND status = 'pending'`,
      [listingId],
    )
    let declined = 0
    for (const p of pending as { id: string }[]) {
      // Best-effort per request: one guest's email bouncing must not leave the
      // rest of them hanging on a listing that is already gone.
      try {
        if (await setBookingStatus(p.id, hostUserId, 'rejected')) declined++
      } catch (err) {
        console.error('deactivate: failed to decline booking', p.id, err)
      }
    }
    return {
      id: listingId,
      is_published: false,
      unpublished_by_host: true,
      declined_requests: declined,
      blocked_by: null,
      listing: await getListingById(listingId, { asHost: true }),
    }
  }

  // Put it back. `PUBLISH_RESPECTING_HOST_SQL` is not used here — this IS the host
  // releasing their own grip — but every other reason still applies, so the new
  // is_published is computed from them rather than assumed true.
  const goesLive = goesLiveOnReactivate(row)
  await pool.query(
    `UPDATE listings SET unpublished_by_host = false, is_published = $3
      WHERE id = $1 AND host_id = $2`,
    [listingId, hostUserId, goesLive],
  )
  return {
    id: listingId,
    is_published: goesLive,
    unpublished_by_host: false,
    declined_requests: 0,
    blocked_by: goesLive ? null : reactivateBlock(row),
    listing: await getListingById(listingId, { asHost: true }),
  }
}

/**
 * The host's decision, as one statement. Guarded by `b.status = 'pending'`, so it is
 * a no-op against a booking someone else already decided — which is what makes it
 * safe to run from inside the confirm transaction and straight from the pool on the
 * decline path.
 *
 * Approving is THE confirmation transition — the reservation code (and with it the
 * guest's QR / wallet pass / stay link) is born here. Declining leaves it NULL.
 */
const HOST_DECIDE_SQL = `
  UPDATE bookings b SET status = $3,
         ${issueCodeSql(`$3 = 'confirmed'`, '$4')},
         -- B3: the cancelled_* columns record who ENDED a booking, for any
         -- terminal transition. A host cannot "cancel" in this system — declining
         -- a pending request is their only termination — so it is attributed here
         -- as role 'host'. Without this the cancellation report could never show
         -- a host at all.
         cancelled_at      = CASE WHEN $3 = 'rejected' THEN COALESCE(b.cancelled_at, now()) ELSE b.cancelled_at END,
         cancelled_by      = CASE WHEN $3 = 'rejected' THEN $2::text ELSE b.cancelled_by END,
         cancelled_by_role = CASE WHEN $3 = 'rejected' THEN 'host' ELSE b.cancelled_by_role END
    FROM listings l
   WHERE b.id = $1 AND b.listing_id = l.id AND l.host_id = $2 AND b.status = 'pending'`

/**
 * Host confirms or rejects a PENDING booking for one of THEIR listings. Returns
 * null if not allowed (not their listing, or it is no longer pending).
 *
 * ACCEPTING is a decision between rivals, not a rubber stamp. Since a pending
 * request holds no dates (see availability-core), several guests can be waiting on
 * the same nights, so confirming RE-CHECKS availability under a lock on the listing
 * row. The nights were free when the guest asked; between then and now the host may
 * have accepted a rival or blocked the range on their own calendar. Throws
 * BookingConflictError — a `409`, not a `500`: nothing is broken, the answer is just no.
 *
 * It does NOT decline the rivals. Accepted is not paid: they stay pending, and
 * unacceptable, until the accepted guest's payment is confirmed
 * (declineDisplacedRequests) or the host calls that reservation off
 * (hostCancelAcceptedBooking) and picks someone else.
 */
export async function setBookingStatus(
  bookingId: string,
  hostUserId: string,
  status: 'confirmed' | 'rejected'
): Promise<Booking | null> {
  if (!isUuid(bookingId) || !isUuid(hostUserId)) return null

  if (status === 'confirmed') {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      // Lock the LISTING, not the booking: the thing being contended is the
      // calendar, and two hosts' clicks on two different requests for the same
      // nights have to serialise against each other, not against themselves.
      const { rows: pend } = await client.query(
        `SELECT b.listing_id::text AS listing_id,
                to_char(b.check_in, 'YYYY-MM-DD')  AS check_in,
                to_char(b.check_out, 'YYYY-MM-DD') AS check_out
           FROM bookings b
           JOIN listings l ON l.id = b.listing_id AND l.host_id = $2
          WHERE b.id = $1 AND b.status = 'pending'
            FOR UPDATE OF l`,
        [bookingId, hostUserId]
      )
      const req = pend[0] as { listing_id: string; check_in: string; check_out: string } | undefined
      if (!req) {
        await client.query('ROLLBACK')
        return null
      }
      const { rows: clashes } = await client.query(
        `SELECT ${hostCanCancelSql('b')} AS cancellable FROM bookings b
           WHERE b.listing_id = $1 AND b.id <> $2 AND ${holdsDatesSql('b')}
             AND b.check_in < $3 AND b.check_out > $4
         UNION ALL
         SELECT false AS cancellable FROM ${CLOSED_SPANS_SQL} closed
           WHERE listing_id = $1
             AND start_date < $3 AND end_date > $4`,
        [req.listing_id, bookingId, req.check_out, req.check_in]
      )
      if (clashes.length > 0) {
        await client.query('ROLLBACK')
        // Only point the host at cancelling when that would actually free the nights.
        throw new BookingConflictError(
          clashes.every((c: { cancellable: boolean }) => c.cancellable)
            ? 'You already accepted another guest for these nights. Cancel that reservation first to accept this one.'
            : 'Those nights are already taken — another reservation or a block on your calendar covers them'
        )
      }
      // Written INSIDE the same transaction as the check, under the same lock. A
      // COMMIT here and an UPDATE afterwards would reopen the very race the lock
      // was taken to close.
      await client.query(HOST_DECIDE_SQL, [bookingId, hostUserId, status, genReservationCode()])
      await client.query('COMMIT')
    } catch (err) {
      try { await client.query('ROLLBACK') } catch { /* already rolled back */ }
      throw err
    } finally {
      client.release()
    }
  }

  // Rejecting needs none of that machinery — a decline contends with nothing.
  if (status !== 'confirmed') {
    await pool.query(HOST_DECIDE_SQL, [bookingId, hostUserId, status, genReservationCode()])
  }
  const { rows } = await pool.query(
    `SELECT ${BOOKING_COLS} FROM bookings b JOIN listings l ON l.id = b.listing_id
      WHERE b.id = $1 AND l.host_id = $2`,
    [bookingId, hostUserId]
  )
  const updated = (rows[0] as Booking) ?? null
  // Notify the guest that the host confirmed/declined their request — in-app + push + email.
  if (updated) {
    const confirmed = status === 'confirmed'
    await createNotification(updated.user_id, {
      type: `booking_${status}`,
      title: confirmed ? 'Reservation accepted' : 'Reservation declined',
      body: confirmed
        ? `${updated.title} — send your payment to confirm the stay`
        : `Your stay at ${updated.title}`,
      link: `/reservation/${updated.id}`,
    })
    await sendPush(updated.user_id, {
      title: confirmed ? 'Reservation accepted 🎉' : 'Reservation update',
      body: confirmed
        ? `${updated.title} — pay now to confirm your stay`
        : `Your request for ${updated.title} wasn’t accepted`,
      link: `/reservation/${updated.id}`,
    })
    const guestEmail = await userEmail(updated.user_id)
    if (guestEmail) {
      if (confirmed) {
        // The code goes out here because it is the reference a guest quotes to
        // support — but it is NOT the pass, and this mail must not read as if the
        // stay were settled. Payment comes next, and the QR only appears once we
        // have confirmed the transfer (see isLiveStayPass).
        await sendNotificationEmail(
          guestEmail,
          'Your host accepted your reservation 🎉 — Quick In',
          'Your host accepted — one step left',
          [
            `Your host accepted your reservation at <strong>${updated.title}</strong>.`,
            `Dates: ${updated.check_in} → ${updated.check_out}.`,
            `Reservation code: <strong>${updated.reservation_code ?? ''}</strong>.`,
            'To lock the stay in, send your payment now. Your QR stay pass appears as soon as we have confirmed the transfer.',
          ],
          { label: 'Pay for your stay', url: `${WEB_URL}/reservation/${updated.id}` }
        )
      } else {
        await sendNotificationEmail(
          guestEmail,
          'Update on your reservation — Quick In',
          'Your request wasn’t accepted',
          [
            `Unfortunately your request for <strong>${updated.title}</strong> wasn’t accepted this time.`,
            'There are plenty of other boutique stays waiting for you.',
          ],
          { label: 'Explore stays', url: `${WEB_URL}/explore` }
        )
      }
    }
  }
  return updated
}

/**
 * Decline every pending request that overlaps a reservation which is now PAID.
 * Called from each place a payment becomes confirmed: an admin accepting a transfer,
 * an admin approving a dispute, and Flash reporting a successful checkout.
 *
 * Safe to call on any booking: it does nothing unless the booking both holds its
 * dates and is paid, so a payment landing on a reservation the host has already
 * called off leaves the waiting guests alone.
 *
 * Never throws. The payment is already committed, and a failed decline must not
 * report it as failed. Each guest gets the ordinary decline notification, push and email.
 */
export async function declineDisplacedRequests(bookingId: string): Promise<number> {
  let declined = 0
  try {
    const { rows } = await pool.query(
      `SELECT r.id::text AS id, l.host_id::text AS host_id
         FROM bookings w
         JOIN listings l ON l.id = w.listing_id
         JOIN bookings r ON r.listing_id = w.listing_id AND r.id <> w.id AND r.status = 'pending'
                        AND r.check_in < w.check_out AND r.check_out > w.check_in
        WHERE w.id = $1 AND ${holdsDatesSql('w')} AND w.payment_status = 'paid'`,
      [bookingId]
    )
    for (const r of rows as { id: string; host_id: string }[]) {
      // Best-effort per request: one guest's email bouncing must not leave the rest
      // waiting on a request that can never be accepted.
      try {
        if (await setBookingStatus(r.id, r.host_id, 'rejected')) declined++
      } catch (err) {
        console.error('paid: failed to decline displaced request', r.id, err)
      }
    }
  } catch (err) {
    console.error('paid: failed to look up displaced requests', bookingId, err)
  }
  return declined
}

/**
 * The host calls off a reservation they accepted, which frees the nights so they can
 * accept someone else. Returns null when it isn't theirs, isn't accepted, or the
 * payment has been confirmed — all in the WHERE, so a payment confirmed at the same
 * moment wins or loses cleanly on the row lock.
 *
 * Written as a cancellation owing 100%, whatever the listing's policy: the guest did
 * nothing. Nothing is actually due while they are unpaid, but if a transfer already in
 * flight is confirmed later, the row becomes a refund in /ops with no further step.
 *
 * Routes call host-cancel.ts, which also closes an open Flash checkout.
 */
export async function hostCancelAcceptedBooking(
  bookingId: string,
  hostUserId: string
): Promise<Booking | null> {
  if (!isUuid(bookingId) || !isUuid(hostUserId)) return null
  const { rows } = await pool.query(
    `WITH upd AS (
       UPDATE bookings b SET
         status = 'cancelled',
         cancelled_at = now(),
         cancelled_by = $2::text,
         cancelled_by_role = 'host',
         refund_percent = 100,
         refund_amount = round((${sqlWithCommission('b.total_price', BOOKING_RATE_SQL)})::numeric, 2)
        FROM listings own
       WHERE b.id = $1 AND own.id = b.listing_id AND own.host_id = $2::uuid
         AND ${hostCanCancelSql('b')}
       RETURNING b.*
     )
     SELECT ${BOOKING_COLS} FROM upd b JOIN listings l ON l.id = b.listing_id`,
    [bookingId, hostUserId]
  )
  const booking = (rows[0] as Booking) ?? null
  if (!booking) return null
  await createNotification(booking.user_id, {
    type: 'booking_cancelled',
    title: 'Reservation cancelled by the host',
    body: `Your stay at ${booking.title} was cancelled. Please don't send a payment for it.`,
    link: `/reservation/${booking.id}`,
  })
  await sendPush(booking.user_id, {
    title: 'Reservation cancelled',
    body: `The host cancelled your stay at ${booking.title}`,
    link: `/reservation/${booking.id}`,
  })
  const guestEmail = await userEmail(booking.user_id)
  if (guestEmail) {
    await sendNotificationEmail(
      guestEmail,
      'Your reservation was cancelled — Quick In',
      'The host cancelled your reservation',
      [
        `Your reservation at <strong>${booking.title}</strong> was cancelled by the host.`,
        `Dates: ${booking.check_in} → ${booking.check_out}.`,
        'Please don’t send a payment for this stay. If you already did, we will refund it in full once we confirm the transfer.',
      ],
      { label: 'Explore stays', url: `${WEB_URL}/explore` }
    )
  }
  return booking
}

/** A booking as the HOST sees it: the shared projection plus the two host-only
 *  columns — what they are owed, and who is asking. */
export interface HostBookingRow extends Booking {
  host_payout: number
  /** The guest's full name; null when the account is gone or never set one. */
  guest_name: string | null
  /** The guest's phone — non-null only once the booking is confirmed/completed
   *  (host-contact-core → GUEST_PHONE_VISIBLE_SQL). Never on a pending request. */
  guest_phone: string | null
}

/** All bookings across a host's listings (host "requests" view). Host-only, so
 *  it also carries `host_payout` — the raw amount this host is owed, which the
 *  shared projection deliberately withholds — and `guest_name`, which the shared
 *  projection also withholds because a guest reading their own booking has no
 *  business seeing it. A host deciding Approve/Decline does: "a request from
 *  someone" is not something anyone can act on. */
export async function getHostBookings(hostUserId: string): Promise<HostBookingRow[]> {
  if (!isUuid(hostUserId)) return []
  const { rows } = await pool.query(
    // LEFT JOIN, not JOIN: a deleted guest account must not delete the host's
    // record of the stay — the row stays, the name reads null.
    `SELECT ${BOOKING_COLS}, b.total_price::float8 AS host_payout,
            gu.full_name AS guest_name,
            -- The guest's number, released to the host only once the booking is
            -- confirmed (see host-contact-core). NULL on pending/rejected/cancelled.
            CASE WHEN ${GUEST_PHONE_VISIBLE_SQL} THEN NULLIF(gu.phone, '') END AS guest_phone,
            ${acceptBlockedSql('b')} AS accept_blocked,
            ${hostCanCancelSql('b')} AS host_can_cancel
       FROM bookings b
       JOIN listings l ON l.id = b.listing_id
       LEFT JOIN users gu ON gu.id = b.user_id
      WHERE l.host_id = $1 ORDER BY b.created_at DESC`,
    [hostUserId]
  )
  return rows as HostBookingRow[]
}

/** A single reservation (for the detail card / QR / wallet pass). */
export async function getBookingById(bookingId: string): Promise<Booking | null> {
  if (!isUuid(bookingId)) return null
  const { rows } = await pool.query(
    `SELECT ${BOOKING_COLS} FROM bookings b JOIN listings l ON l.id = b.listing_id WHERE b.id = $1`,
    [bookingId]
  )
  return (rows[0] as Booking) ?? null
}

// ---- Instapay manual payment (app_settings + payment_proofs) -----------------
// Flow: guest transfers via Instapay, uploads a screenshot at booking time
// (payment 'submitted') → host accepts (confirmed + paid) or rejects → guest may
// dispute a rejection → admin resolves. See scripts/migrate-instapay.mjs.

const MAX_PROOF_BYTES = 3_500_000

/** Validate a base64 data-URL (or https URL) screenshot, matching the id_verifications convention. */
function assertProofImage(src: unknown): string {
  const v = String(src ?? '').trim()
  if (!/^data:image\//i.test(v) && !/^https?:\/\//i.test(v)) {
    throw new Error('Please attach a screenshot of your transfer')
  }
  if (v.length > MAX_PROOF_BYTES) throw new Error('That screenshot is too large (max ~3.5MB)')
  return v
}

/** Read one admin setting (null if unset). */
export async function getSetting(key: string): Promise<string | null> {
  const { rows } = await pool.query(`SELECT value FROM app_settings WHERE key = $1`, [key])
  return rows[0] ? ((rows[0].value as string | null) ?? null) : null
}

/** Upsert an admin setting. `updatedBy` is a user id or 'admin' (free text). */
export async function setSetting(key: string, value: string, updatedBy: string | null = null): Promise<void> {
  await pool.query(
    `INSERT INTO app_settings (key, value, updated_at, updated_by)
     VALUES ($1, $2, now(), $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [key, value, updatedBy]
  )
}

// ---- Platform commission -----------------------------------------------------

export interface CommissionConfig {
  /** Fraction, e.g. 0.1 = 10%. */
  rate: number
  /** The same value as the percentage the admin form edits, e.g. 10. */
  percent: number
  updated_at: string | null
  updated_by: string | null
}

/** The live commission rate and who last changed it (the /ops/pricing screen). */
export async function getCommissionConfig(): Promise<CommissionConfig> {
  const { rows } = await pool.query(
    `SELECT value, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at, updated_by
       FROM app_settings WHERE key = $1`,
    [COMMISSION_RATE_KEY]
  )
  const rate = parseRate(rows[0]?.value)
  return {
    rate,
    percent: Math.round(rate * 10_000) / 100,
    updated_at: rows[0]?.updated_at ?? null,
    updated_by: rows[0]?.updated_by ?? null,
  }
}

/** Write a validated rate (a fraction — validate with rateFromPercent first). */
export async function setCommissionRate(rate: number, updatedBy: string | null = null): Promise<CommissionConfig> {
  await setSetting(COMMISSION_RATE_KEY, rateToStored(rate), updatedBy)
  return getCommissionConfig()
}

/**
 * Every guest-facing way to pay, in one read: the Instapay destination (handle,
 * optional deep link, optional uploaded QR) and the bank-transfer destination
 * (bank, account holder, account number, optional IBAN), each with its own
 * on/off toggle, plus the derived `available_methods` a client renders a picker
 * from.
 *
 * Rows that were never saved read as '' — **no migration is needed to add a
 * key**, which is why the bank destination ships without one. An absent toggle
 * row reads as ON (see storedToBool), so a database that predates this never
 * goes dark; an empty destination is hidden by `configured` instead.
 */
export async function getPaymentConfig(): Promise<PaymentConfig> {
  const { rows } = await pool.query(
    `SELECT key, value FROM app_settings WHERE key = ANY($1::text[])`,
    [PAYMENT_SETTING_KEYS]
  )
  return rowsToPaymentConfig(rows as Array<{ key: string; value: string | null }>, {
    flashConfigured: isFlashConfigured(),
  })
}

/**
 * Guest uploads a transfer screenshot for their booking. Inserts a payment_proofs
 * row, flips payment_status → 'submitted', and (if the host had rejected) reopens
 * the booking to 'pending' for re-review. Only the booking's owner, never on an
 * already-paid booking. Returns the updated booking (or null if not theirs).
 */
export async function submitPaymentProof(
  bookingId: string,
  userId: string,
  imageData: string,
  method = 'instapay',
): Promise<Booking | null> {
  if (!isUuid(bookingId) || !isUuid(userId)) return null
  const img = assertProofImage(imageData)
  // Constrained to the shared vocabulary rather than any 32-char string: this
  // value labels the row in the ops queue, and a reviewer needs to know which
  // account to check the money landed in. An unknown value falls back to
  // 'instapay' — see normalizePaymentMethod.
  const m = normalizePaymentMethod(method)
  const cur = await pool.query(
    `SELECT payment_status FROM bookings WHERE id = $1 AND user_id = $2`,
    [bookingId, userId]
  )
  if (!cur.rows[0]) return null
  if (cur.rows[0].payment_status === 'paid') throw new Error('This booking is already paid')

  await pool.query(
    `INSERT INTO payment_proofs (booking_id, method, image_data, amount)
     VALUES ($1, $2, $3, (SELECT total_price FROM bookings WHERE id = $1))`,
    [bookingId, m, img]
  )
  const { rows } = await pool.query(
    `WITH upd AS (
       UPDATE bookings b SET
         payment_status = 'submitted',
         payment_method = $3,
         status = CASE WHEN b.status = 'rejected' THEN 'pending' ELSE b.status END
       WHERE b.id = $1 AND b.user_id = $2
       RETURNING b.*
     )
     SELECT ${BOOKING_COLS} FROM upd b JOIN listings l ON l.id = b.listing_id`,
    [bookingId, userId, m]
  )
  const booking = (rows[0] as Booking) ?? null
  if (booking) {
    // The GUEST is told their part is done. This used to notify only the host, with
    // "Payment to review" and a link to /host — but hosts no longer confirm transfers
    // (the money goes to Quick In's account, and an admin decides), so that message
    // asked them to do something they can't. The host is still told money arrived.
    await createNotification(userId, {
      type: 'payment_submitted',
      title: 'Transfer received',
      body: `We got your screenshot for ${booking.title}. We'll confirm it shortly.`,
      link: '/reservations',
    })
    if (booking.host_id) {
      await createNotification(booking.host_id, {
        type: 'payment_submitted',
        title: 'Guest sent a payment',
        body: `${booking.title} — Quick In is confirming the transfer`,
        link: '/host',
      })
      await sendPush(booking.host_id, {
        title: 'Guest sent a payment',
        body: `${booking.title} — ${booking.reservation_code ?? ''}`,
        link: '/host',
      })
    }
  }
  return booking
}

export interface PaymentProof {
  image_data: string
  method: string
  status: string
  submitted_at: string
  reject_reason: string | null
  dispute_note: string | null
  amount: number | null
}

/** The latest transfer screenshot for a booking. Authorized to the booking's
 *  guest, the listing's host, or an admin — else null. */
export async function getBookingProof(
  bookingId: string,
  requester: { id: string; role: string },
): Promise<PaymentProof | null> {
  if (!isUuid(bookingId)) return null
  const auth = await pool.query(
    `SELECT b.user_id, l.host_id FROM bookings b JOIN listings l ON l.id = b.listing_id WHERE b.id = $1`,
    [bookingId]
  )
  const a = auth.rows[0]
  if (!a) return null
  const allowed = requester.role === 'admin' || requester.id === a.user_id || requester.id === a.host_id
  if (!allowed) return null
  const { rows } = await pool.query(
    `SELECT image_data, method, status,
            to_char(submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS submitted_at,
            reject_reason, dispute_note, amount::float8 AS amount
       FROM payment_proofs WHERE booking_id = $1 ORDER BY payment_proofs.submitted_at DESC LIMIT 1`,
    [bookingId]
  )
  return (rows[0] as PaymentProof) ?? null
}

/**
 * Host accepts or rejects a booking's payment (doubles as accepting the stay).
 * Accept → booking 'confirmed' + payment 'paid'. Reject → 'rejected' + reason.
 * Only the listing's host, only while the booking is 'pending'. Updates the
 * latest proof row and notifies the guest. Returns null if not the host / not pending.
 */
// hostReviewPayment was removed with the payment-flow change: hosts no longer approve
// transfers, an admin does (adminReviewProof). It was also unreachable in practice —
// it required b.status = 'pending' while a guest can only pay once a booking is
// 'confirmed', so a normal screenshot could never be approved through it.
export async function guestDisputePayment(
  bookingId: string,
  userId: string,
  note: string | null = null,
): Promise<Booking | null> {
  if (!isUuid(bookingId) || !isUuid(userId)) return null
  const latest = await pool.query(
    `SELECT pp.id, pp.status FROM payment_proofs pp
       JOIN bookings b ON b.id = pp.booking_id
      WHERE pp.booking_id = $1 AND b.user_id = $2
      ORDER BY pp.submitted_at DESC LIMIT 1`,
    [bookingId, userId]
  )
  const l = latest.rows[0]
  if (!l) return null
  if (l.status !== 'rejected') throw new Error('Only a rejected payment can be disputed')
  await pool.query(
    `UPDATE payment_proofs SET status = 'disputed', dispute_note = $2, disputed_at = now() WHERE id = $1`,
    [l.id, note ? String(note).slice(0, 1000) : null]
  )
  const { rows } = await pool.query(
    `WITH upd AS (
       UPDATE bookings b SET payment_status = 'disputed' WHERE b.id = $1 AND b.user_id = $2 RETURNING b.*
     )
     SELECT ${BOOKING_COLS} FROM upd b JOIN listings l ON l.id = b.listing_id`,
    [bookingId, userId]
  )
  return (rows[0] as Booking) ?? null
}

export interface DisputeRow {
  booking_id: string
  reservation_code: string | null
  title: string
  guest_id: string
  guest_name: string | null
  guest_email: string | null
  host_id: string | null
  total_price: number
  /** Which destination the guest says they sent to — see PAYMENT_METHODS. */
  method: string | null
  reject_reason: string | null
  dispute_note: string | null
  submitted_at: string | null
  disputed_at: string | null
  booking_status: string
}

/** All open payment disputes (latest proof still 'disputed'), for the admin queue. */
export async function adminListDisputes(): Promise<DisputeRow[]> {
  const { rows } = await pool.query(
    `SELECT b.id AS booking_id, b.reservation_code, l.title,
            b.user_id AS guest_id,
            (SELECT full_name FROM users u WHERE u.id = b.user_id) AS guest_name,
            (SELECT email     FROM users u WHERE u.id = b.user_id) AS guest_email,
            l.host_id, b.total_price::float8 AS total_price,
            pp.method, pp.reject_reason, pp.dispute_note,
            b.status AS booking_status,
            to_char(pp.submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS submitted_at,
            to_char(pp.disputed_at AT TIME ZONE 'UTC',  'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS disputed_at
       FROM payment_proofs pp
       JOIN bookings b ON b.id = pp.booking_id
       JOIN listings l ON l.id = b.listing_id
      WHERE pp.status = 'disputed'
        AND pp.id = (SELECT id FROM payment_proofs p2 WHERE p2.booking_id = pp.booking_id ORDER BY p2.submitted_at DESC LIMIT 1)
      ORDER BY pp.disputed_at DESC NULLS LAST`
  )
  return rows as DisputeRow[]
}

/** What a guest is told when their money is confirmed on a stay already called off. */
export function paidAfterCancelBody(title: string | null, refundPercent: number | null | undefined): string {
  const stay = title ?? 'your stay'
  return Number(refundPercent) > 0
    ? `We received your payment for ${stay}, but the reservation was cancelled. Your refund is on its way.`
    : `We received your payment for ${stay}. The reservation was already cancelled.`
}

/** Admin resolves a dispute. Approve → confirm + mark paid; Uphold → keep rejected.
 *  Not constrained to 'pending' (a rejected booking can be revived). Notifies guest (+ host on approve). */
export async function adminResolveDispute(
  bookingId: string,
  adminId: string,
  action: 'approve' | 'uphold',
  note: string | null = null,
): Promise<Booking | null> {
  if (!isUuid(bookingId)) return null
  const approve = action === 'approve'
  const { rows } = await pool.query(
    `WITH upd AS (
       UPDATE bookings b SET
         -- A cancelled stay stays cancelled: its nights may belong to someone else by
         -- now. Approving still marks it paid, which puts it in the refunds queue.
         status = CASE WHEN b.status = 'cancelled' THEN b.status
                       WHEN $2 THEN 'confirmed' ELSE 'rejected' END,
         payment_status = CASE WHEN $2 THEN 'paid' ELSE 'rejected' END,
         paid_at = CASE WHEN $2 THEN COALESCE(b.paid_at, now()) ELSE b.paid_at END,
         -- Upholding the guest ("I did pay") confirms the stay → issue the code.
         ${issueCodeSql('$2', '$3')}
       WHERE b.id = $1
       RETURNING b.*
     )
     SELECT ${BOOKING_COLS} FROM upd b JOIN listings l ON l.id = b.listing_id`,
    [bookingId, approve, genReservationCode()]
  )
  const booking = (rows[0] as Booking) ?? null
  if (!booking) return null
  await pool.query(
    `UPDATE payment_proofs SET
        status = CASE WHEN $2 THEN 'approved' ELSE 'rejected' END,
        reviewed_by = $3, reviewed_at = now(),
        reject_reason = CASE WHEN $2 THEN NULL ELSE COALESCE($4, reject_reason) END
      WHERE id = (SELECT id FROM payment_proofs WHERE booking_id = $1 ORDER BY submitted_at DESC LIMIT 1)`,
    [bookingId, approve, String(adminId).slice(0, 64), note ? String(note).slice(0, 500) : null]
  )
  const cancelled = booking.status === 'cancelled'
  await createNotification(booking.user_id, {
    type: approve ? 'payment_approved' : 'payment_rejected',
    title: approve ? 'Payment confirmed' : 'Payment dispute closed',
    body: approve
      ? (cancelled ? paidAfterCancelBody(booking.title, booking.refund_percent) : `Your stay at ${booking.title} is confirmed`)
      : `${booking.title}: the transfer could not be verified`,
    link: `/reservation/${booking.id}`,
  })
  await sendPush(booking.user_id, {
    title: approve && !cancelled ? 'Booking confirmed 🎉' : 'Payment update',
    body: booking.title,
    link: `/reservation/${booking.id}`,
  })
  if (approve && !cancelled) {
    if (booking.host_id) {
      await createNotification(booking.host_id, {
        type: 'booking_paid',
        title: 'Booking paid',
        body: `${booking.title} — payment confirmed by admin`,
        link: '/host',
      })
    }
    await declineDisplacedRequests(booking.id)
  }
  return booking
}

// ---- Host applications ("become a host" → admin review → approve) -----------
// Mirrors the web's helpers (quickin-master/src/lib/local/db.ts) so both projects
// behave identically against the shared Neon DB. Applying NEVER grants hosting —
// only an admin approval flips users.is_host.

export const HOST_TYPES = ['individual', 'company', 'brokerage'] as const
export type HostType = (typeof HOST_TYPES)[number]

/** Derived host state every client reads on launch to gate host surfaces. */
export type HostStatus = 'none' | 'pending' | 'rejected' | 'approved'

export interface HostState {
  is_host: boolean
  host_type: string | null
  host_status: HostStatus
  host_review_note: string | null
}

export interface HostApplication {
  id: string
  user_id: string
  email?: string
  full_name: string | null
  national_id: string | null
  phone: string | null
  address: string | null
  company: string | null
  host_type: string | null
  notes: string | null
  status: 'pending' | 'approved' | 'rejected'
  submitted_at: string
  reviewed_at: string | null
  review_note: string | null
}

// host_applications has no host_type column (canonical schema) — the choice is
// persisted on users.host_type at apply time and read back through the join.
const HOST_APP_COLS = `a.id, a.user_id, a.full_name, a.national_id, a.phone, a.address, a.company,
            u.host_type, a.notes, a.status,
            to_char(a.submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS submitted_at,
            to_char(a.reviewed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS reviewed_at,
            a.review_note`

/** Legacy rule: is_host = true ALWAYS means approved, even with no application
 *  row, so pre-existing hosts keep working. Conversely 'approved' is never taken
 *  from the application alone — users.is_host is the only source of host access. */
function deriveHostStatus(isHost: boolean, appStatus: string | null): HostStatus {
  if (isHost) return 'approved'
  if (appStatus === 'pending') return 'pending'
  if (appStatus === 'rejected') return 'rejected'
  return 'none'
}

function hostStateOf(isHost: boolean, hostType: string | null, appStatus: string | null, note: string | null): HostState {
  const status = deriveHostStatus(isHost, appStatus)
  return {
    is_host: isHost,
    host_type: hostType ?? null,
    host_status: status,
    host_review_note: status === 'rejected' ? (note ?? null) : null, // the note only ever explains a rejection
  }
}

/** The authoritative host fields for a user — returned by /api/auth/me and every
 *  auth response so a client can validate host access on each launch. */
export async function getHostState(userId: string): Promise<HostState> {
  const none: HostState = { is_host: false, host_type: null, host_status: 'none', host_review_note: null }
  if (!isUuid(userId)) return none
  try {
    const { rows } = await pool.query(
      `SELECT COALESCE(u.is_host, false) AS is_host, u.host_type, a.status, a.review_note
         FROM users u LEFT JOIN host_applications a ON a.user_id = u.id
        WHERE u.id = $1`,
      [userId]
    )
    const r = rows[0]
    return r ? hostStateOf(Boolean(r.is_host), r.host_type, r.status, r.review_note) : none
  } catch (e) {
    // host_applications is absent on an old dev DB — fall back to users.is_host
    // alone so sign-in never breaks and legacy hosts still read as approved.
    console.error('getHostState fell back to users.is_host:', e)
    const { rows } = await pool.query(`SELECT COALESCE(is_host, false) AS is_host, host_type FROM users WHERE id = $1`, [userId])
    const r = rows[0]
    return r ? hostStateOf(Boolean(r.is_host), r.host_type, null, null) : none
  }
}

/** Spread the host fields onto a user payload so login / verify-otp / social all
 *  return exactly the shape /api/auth/me does. */
export async function withHostState<T extends { id: string }>(user: T): Promise<T & HostState & AccountIdentityState> {
  const [host, identity] = await Promise.all([getHostState(user.id), getIdentityState(user.id)])
  return { ...user, ...host, ...identity }
}

/** The signup identity fields (signup-identity-core) for a user — carried by
 *  /api/auth/me and every auth response, and read by the booking gate. On a DB
 *  without users.identity_required (42703) every account reads as not required,
 *  which is exactly the pre-cutover behaviour. */
export async function getIdentityState(userId: string): Promise<AccountIdentityState> {
  const verification = await getVerificationStatusFromTable(userId)
  let required = false
  let phone: string | null = null
  let fullName: string | null = null
  let isHost = false
  if (isUuid(userId)) {
    try {
      const { rows } = await pool.query(
        `SELECT COALESCE(identity_required, false) AS required, phone, full_name,
                (COALESCE(is_host, false) = true OR role = 'host') AS is_host
           FROM users WHERE id = $1`,
        [userId]
      )
      required = Boolean(rows[0]?.required)
      phone = rows[0]?.phone ?? null
      fullName = rows[0]?.full_name ?? null
      isHost = Boolean(rows[0]?.is_host)
    } catch (err) {
      if ((err as { code?: string }).code !== '42703') throw err
      // Pre-migration DB: identity_required is absent — read the rest without it.
      const { rows } = await pool.query(
        `SELECT phone, full_name, (COALESCE(is_host, false) = true OR role = 'host') AS is_host
           FROM users WHERE id = $1`,
        [userId]
      )
      phone = rows[0]?.phone ?? null
      fullName = rows[0]?.full_name ?? null
      isHost = Boolean(rows[0]?.is_host)
    }
  }
  // Only approved hosts owe a payout destination — skip the read for everyone else.
  const hasPayout = isHost ? (await getPayoutMethod(userId)) !== null : false
  return {
    ...identityState({
      identityRequired: required,
      phone,
      verificationStatus: verification.status,
      verificationNote: verification.notes,
    }),
    ...profileCompletion({
      fullName,
      phone,
      verificationStatus: verification.status,
      isHost,
      hasPayout,
    }),
  }
}

/** Save the name and/or phone a "Complete your profile" request carried
 *  (profile-completion.ts already validated + normalized them). Deliberately does
 *  NOT set identity_required: that flag marks post-cutover signups only. */
export async function saveProfileBasics(
  userId: string,
  f: { fullName?: string; phone?: string }
): Promise<void> {
  if (!isUuid(userId)) throw new Error('Invalid user')
  if (f.fullName === undefined && f.phone === undefined) return
  await pool.query(
    `UPDATE users
        SET full_name = COALESCE($2, full_name),
            phone     = COALESCE($3, phone)
      WHERE id = $1`,
    [userId, f.fullName ?? null, f.phone ?? null]
  )
}

/** The signup identity fields plus the profile-completion fields every account carries. */
export type AccountIdentityState = IdentityState & ProfileCompletion

/** The signed-in user's application, or null when they never applied. */
export async function getHostApplication(userId: string): Promise<HostApplication | null> {
  if (!isUuid(userId)) return null
  const { rows } = await pool.query(
    `SELECT ${HOST_APP_COLS}
       FROM host_applications a JOIN users u ON u.id = a.user_id
      WHERE a.user_id = $1`,
    [userId]
  )
  return (rows[0] as HostApplication) ?? null
}

/** Submit (or re-submit after a rejection) an application: upserts on the
 *  UNIQUE (user_id) constraint, back to 'pending' with the old review cleared.
 *  Does NOT touch users.is_host. Callers validate the fields first.
 *
 *  The identity documents ride along and are filed as the applicant's pending
 *  id_verifications row, linked through host_applications.verification_id, so
 *  ONE admin decision covers both host status and identity — and so no
 *  application reaches the queue with nothing for the reviewer to read the
 *  declared name and national ID against. An applicant who already has a
 *  verified or pending submission is linked to it instead of photographing the
 *  same document twice (`needsIdentityDocuments`); the route enforces the same
 *  rule up front so the applicant gets per-field messages. */
/** The profile half of a become-a-host application — what signup already
 *  collected, run through the same name/phone rules the form would apply, so
 *  `applicantProfile` can trust whatever it gets. See host-application-core. */
export async function getApplicantProfile(userId: string): Promise<ApplicantProfile & {
  doc_type: string | null
  verification_status: string
}> {
  const [{ rows }, identity] = await Promise.all([
    pool.query(`SELECT full_name, phone FROM users WHERE id = $1`, [isUuid(userId) ? userId : null]),
    getVerificationStatusFromTable(userId),
  ])
  const name = normalizeName(rows[0]?.full_name ?? '')
  const profile = applicantProfile({
    fullName: name && !checkName(name) ? name : null,
    phone: normalizePhone(rows[0]?.phone ?? ''),
    verificationStatus: identity.status,
    idNumber: identity.id_number,
  })
  return { ...profile, doc_type: identity.doc_type, verification_status: identity.status }
}

export async function submitHostApplication(
  userId: string,
  f: {
    full_name: string
    national_id: string
    phone: string
    address: string
    host_type: HostType
    company?: string | null
    notes?: string | null
    /** national_id | passport | residence_permit — which document was photographed. */
    doc_type?: string | null
    /** FRONT / BACK photos as `data:image/…` URLs (or https links). */
    id_front?: string | null
    id_back?: string | null
    /** HOST_TERMS_VERSION the applicant accepted; stamped with now(). */
    terms_version: string
  }
): Promise<HostApplication | null> {
  if (!isUuid(userId)) throw new Error('Invalid user')
  const company = f.host_type === 'individual' ? null : (f.company || null)
  const vals = [userId, f.full_name, f.national_id, f.phone, f.address, company, f.notes || null, f.terms_version]
  const upd = await pool.query(
    `UPDATE host_applications
        SET full_name = $2, national_id = $3, phone = $4, address = $5, company = $6, notes = $7,
            terms_version = $8, terms_accepted_at = now(),
            status = 'pending', submitted_at = now(), reviewed_at = NULL, reviewed_by = NULL, review_note = NULL
      WHERE user_id = $1 RETURNING id`,
    vals
  )
  if (!upd.rows[0]) {
    await pool.query(
      `INSERT INTO host_applications (user_id, full_name, national_id, phone, address, company, notes,
                                      terms_version, terms_accepted_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())`,
      vals
    )
  }
  // File the identity documents and link them to the application, so approving
  // the application can approve the identity in the same decision. Re-reading
  // the status here rather than trusting the caller keeps the two writes
  // consistent even if a route ever forgets the check.
  const identity = await getVerificationStatusFromTable(userId)
  if (needsIdentityDocuments(identity.status) && f.id_front) {
    await submitVerificationImages({
      userId,
      front: f.id_front,
      back: f.id_back ?? null,
      idNumber: f.national_id,
      fullName: f.full_name,
      docType: f.doc_type ?? null,
      source: 'host_application',
    })
  }
  // Whether we just filed it or it was already on file, the application points at
  // the submission the reviewer should open.
  await pool.query(
    `UPDATE host_applications
        SET verification_id = (SELECT v.id FROM id_verifications v
                                WHERE v.user_id = $1 ORDER BY v.submitted_at DESC LIMIT 1)
      WHERE user_id = $1`,
    [userId]
  )
  // Persist the host type + company on the user (same as the web) so listings can
  // show a "Company"/"Brokerage" badge once the application is approved.
  await pool.query(`UPDATE users SET host_type = $2, company = $3 WHERE id = $1`, [userId, f.host_type, company])
  return getHostApplication(userId)
}

/** Admin queue — applications with the applicant's email. Defaults to 'pending'. */
export async function listHostApplications(status = 'pending'): Promise<HostApplication[]> {
  const filterable = status === 'pending' || status === 'approved' || status === 'rejected'
  const { rows } = await pool.query(
    `SELECT ${HOST_APP_COLS}, u.email
       FROM host_applications a JOIN users u ON u.id = a.user_id
      ${filterable ? 'WHERE a.status = $1' : ''}
      ORDER BY a.submitted_at ASC`,
    filterable ? [status] : []
  )
  return rows as HostApplication[]
}

// NOTE: this is the /ops version, adopted 21 Aug 2026. It keys on the APPLICATION
// id (not the user id) and records the deciding operator, which the audit log and
// the console both depend on. The previous signature took no actor.
/** Admin decision on a host application. Approve → set users.is_host + notify; reject → notify.
 *  The application row and the users flip are one transaction so an approval can never
 *  half-land (approved application, still not a host). The notification is sent after
 *  the commit — it must never roll a decision back. */
export async function reviewHostApplication(appId: string, action: 'approve' | 'reject', note: string | null, actor: string): Promise<void> {
  if (!isUuid(appId)) throw new Error('Invalid application')
  const status = action === 'approve' ? 'approved' : 'rejected'
  const client = await pool.connect()
  let uid = ''
  let verifiedIdentity = false
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      // `actor` is staff:<uuid>; this used to be the literal 'admin', which threw
      // away who actually made the call.
      `UPDATE host_applications SET status=$2, reviewed_at=now(), reviewed_by=$4, review_note=$3
        WHERE id=$1 RETURNING user_id`,
      [appId, status, note, actor]
    )
    uid = rows[0]?.user_id ?? ''
    if (!uid) throw new Error('Application not found')
    if (action === 'approve') {
      await client.query(`UPDATE users SET is_host = true WHERE id = $1`, [uid])
      // Hosts must have a phone (guests get it once a booking is paid), and the
      // application already carries a validated one — so a host never starts
      // without it. A number they already keep on their profile is left alone.
      await client.query(
        `UPDATE users u SET phone = a.phone
           FROM host_applications a
          WHERE a.id = $1 AND u.id = a.user_id AND COALESCE(u.phone, '') = ''`,
        [appId],
      )
      // Keep the legacy `role` flag in sync so the mobile backend (which reads role)
      // also recognizes this host. The column is absent on a frontend-only dev DB, so
      // it runs behind a SAVEPOINT: a missing column must not abort the approval.
      try {
        await client.query('SAVEPOINT role_sync')
        await client.query(`UPDATE users SET role = 'host' WHERE id = $1`, [uid])
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT role_sync') /* role column not present */
      }
      // ONE decision approves both facts: the applicant becomes a host AND their
      // identity documents — submitted with the application and linked by
      // verification_id — are marked verified. Without this an approved host
      // would still be blocked by the listing gate with nothing left to do.
      const linked = await client.query(
        `SELECT verification_id FROM host_applications WHERE id = $1`,
        [appId],
      )
      const verifId = linked.rows[0]?.verification_id ?? null
      if (verifId) {
        await client.query(
          `UPDATE id_verifications
              SET status = 'verified', reviewed_at = now(), reviewed_by = $2, notes = $3
            WHERE id = $1`,
          [verifId, actor, note],
        )
        await client.query(
          `UPDATE users SET verification_status = 'verified', verified_at = now() WHERE id = $1`,
          [uid],
        )
        verifiedIdentity = true
      }
    } else {
      // Rejecting the application leaves the ID submission alone: it may be a
      // perfectly good document and the applicant may reapply. Rejecting the
      // identity is a separate decision in Verifications.
    }
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
  await deliverHostNotice(uid, hostApplicationNotice(action, { verifiedIdentity, note }))
}

// ---- The host listing gate ---------------------------------------------------

/**
 * The two facts that decide whether someone may put a listing in front of
 * guests: are they an approved host, and did an admin approve their ID?
 *
 * Host status is read from `is_host` OR `role='host'` because the two projects
 * write different columns — the web's application approval sets `is_host` (and
 * syncs `role` behind a SAVEPOINT that may not fire on a DB without the column),
 * while this backend has always keyed off `role`. Trusting only one would lock
 * out hosts approved through the other.
 */
export async function getListingGateState(
  userId: string
): Promise<{ isHost: boolean; verificationStatus: string }> {
  if (!isUuid(userId)) return { isHost: false, verificationStatus: 'unverified' }
  const { rows } = await pool.query(
    `SELECT (COALESCE(is_host, false) = true OR role = 'host') AS is_host,
            COALESCE(verification_status, 'unverified') AS verification_status
       FROM users WHERE id = $1`,
    [userId]
  )
  const r = rows[0]
  if (!r) return { isHost: false, verificationStatus: 'unverified' }
  return { isHost: Boolean(r.is_host), verificationStatus: String(r.verification_status) }
}

// ---- ID verification (id_verifications table — shared with web /ops admin) ---

export type VerificationTableStatus = 'unverified' | 'pending' | 'verified' | 'rejected'

export interface VerificationTableState {
  status: VerificationTableStatus
  verified_at: string | null
  /** Which document was filed, and the reviewer's note when one was left. The web's
   *  become-a-host form shows both — it used to read them from its own copy of this
   *  query, so leaving them out here would blank the screen rather than fail loudly. */
  doc_type: string | null
  notes: string | null
  /** The number on that submission, when it carried one. Sent to the signed-in
   *  user's own client so the become-a-host form can reuse an identity already
   *  on file instead of asking for the same number a second time — the rule is
   *  `nationalIdForApplication` in host-verification-core. */
  id_number: string | null
}

/** Submit FRONT (+ optional BACK) ID photos for review → upserts the user's
 *  PENDING row in id_verifications (the table the web /ops admin reads), so
 *  mobile-submitted IDs are visible to admins. Reuses an existing pending row.
 *  Stores FRONT→image_data, BACK→back_image_data, source='manual',
 *  status='pending'. */
export async function submitVerificationImages(args: {
  userId: string
  front: string
  back?: string | null
  idNumber?: string | null
  fullName?: string | null
  /** Which document this is. Required on new submissions (the reviewer checks
   *  the photo against the declared type); null only on rows predating it. */
  docType?: string | null
  /** Where the submission came from — 'manual' (the profile's verify card) or
   *  'host_application' (filed with a become-a-host application) or 'signup'
   *  (filed with the account itself, signup-identity-core). /ops shows it,
   *  and it is the same vocabulary the web writes. */
  source?: 'manual' | 'host_application' | 'signup' | 'profile_completion'
}): Promise<VerificationTableState> {
  const { userId, front, back = null, idNumber = null, fullName = null, docType = null, source = 'manual' } = args
  if (!isUuid(userId)) throw new Error('Invalid user')
  const f = String(front ?? '').trim()
  if (!/^data:image\//i.test(f) && !/^https?:\/\//i.test(f)) {
    throw new Error('Please attach a photo of the front of your ID')
  }
  if (f.length > 3_500_000) throw new Error('That front image is too large')
  const b = back == null ? null : String(back).trim() || null
  if (b && !/^data:image\//i.test(b) && !/^https?:\/\//i.test(b)) {
    throw new Error('Please attach a valid photo of the back of your ID')
  }
  if (b && b.length > 3_500_000) throw new Error('That back image is too large')

  const existing = await pool.query(
    `SELECT id FROM id_verifications WHERE user_id = $1 AND status = 'pending' LIMIT 1`,
    [userId]
  )
  if (existing.rows[0]) {
    await pool.query(
      `UPDATE id_verifications
          SET image_data = $2, back_image_data = $3,
              id_number = COALESCE($4, id_number),
              full_name = COALESCE($5, full_name),
              doc_type = COALESCE($6, doc_type),
              source = $7, status = 'pending',
              submitted_at = now(), reviewed_at = NULL, reviewed_by = NULL, notes = NULL
        WHERE id = $1`,
      [existing.rows[0].id, f, b, idNumber, fullName, docType, source]
    )
  } else {
    await pool.query(
      `INSERT INTO id_verifications (user_id, image_data, back_image_data, id_number, full_name, doc_type, source, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')`,
      [userId, f, b, idNumber, fullName, docType, source]
    )
  }
  // A resubmission must clear a previous rejection on the user row, or the gate
  // would keep reporting 'rejected' while a fresh submission sits in the queue.
  await pool.query(
    `UPDATE users SET verification_status = 'pending', verified_at = NULL
      WHERE id = $1 AND COALESCE(verification_status, 'unverified') <> 'verified'`,
    [userId]
  )
  // Read the row back rather than asserting `{ status: 'pending' }`: the upsert
  // COALESCEs the number, so what we just stored is not always what was sent
  // (a resubmission that omits it keeps the earlier one), and the clients now
  // prefill the host application from this value.
  return getVerificationStatusFromTable(userId)
}

/** The reviewer's note on the user's latest ID submission, or null.
 *  Only meaningful on a rejection, where it is the reason written for the host. */
export async function getVerificationNote(userId: string): Promise<string | null> {
  if (!isUuid(userId)) return null
  const { rows } = await pool.query(
    `SELECT notes FROM id_verifications WHERE user_id = $1 ORDER BY submitted_at DESC LIMIT 1`,
    [userId]
  )
  return (rows[0]?.notes as string | null) ?? null
}

/** The signed-in user's verification status, read from the latest
 *  id_verifications row. Defaults to 'unverified' when no row exists.
 *  verified_at is the review timestamp once status is 'verified'. */
export async function getVerificationStatusFromTable(userId: string): Promise<VerificationTableState> {
  if (!isUuid(userId)) return { status: 'unverified', verified_at: null, id_number: null, doc_type: null, notes: null }
  const { rows } = await pool.query(
    `SELECT status, id_number,
            CASE WHEN status = 'verified'
                 THEN to_char(reviewed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') END AS verified_at, doc_type, notes
       FROM id_verifications
      WHERE user_id = $1
      ORDER BY submitted_at DESC
      LIMIT 1`,
    [userId]
  )
  const r = rows[0]
  if (!r) return { status: 'unverified', verified_at: null, id_number: null, doc_type: null, notes: null }
  return {
    status: (r.status as VerificationTableStatus) ?? 'unverified',
    verified_at: r.verified_at ?? null,
    id_number: (r.id_number as string | null)?.trim() || null,
    doc_type: (r.doc_type as string | null) ?? null,
    notes: (r.notes as string | null) ?? null,
  }
}

// ---- Chat: per-booking messages between guest and host ----------------------

export interface Message {
  id: string
  booking_id: string
  sender_id: string
  sender_name: string | null
  body: string
  created_at: string
}

/** All messages for a booking, oldest first, with the sender's display name. */
export async function getBookingMessages(bookingId: string): Promise<Message[]> {
  if (!isUuid(bookingId)) return []
  const { rows } = await pool.query(
    `SELECT m.id, m.booking_id, m.sender_id, u.full_name AS sender_name, m.body, m.created_at
       FROM messages m JOIN users u ON u.id = m.sender_id
      WHERE m.booking_id = $1
      ORDER BY m.created_at ASC`,
    [bookingId]
  )
  return rows as Message[]
}

/** Post a message to a booking thread. Phone numbers, email addresses, social
 *  handles and off-platform links are blocked by any trick (see contentguard) —
 *  including splitting one across several messages. */
export async function createMessage(bookingId: string, senderId: string, body: string): Promise<Message> {
  if (!isUuid(bookingId) || !isUuid(senderId)) throw new Error('Invalid id')
  const text = String(body || '').trim().slice(0, 2000)
  if (!text) throw new Error('Message cannot be empty')

  // Block contact details — in this single message, or completed across the
  // sender's recent messages in this thread.
  await guardContent(senderId, text, 'chat', { type: 'booking', id: bookingId })
  const recent = await pool.query(
    `SELECT body FROM messages WHERE booking_id = $1 AND sender_id = $2 ORDER BY created_at DESC LIMIT 16`,
    [bookingId, senderId]
  )
  const priorBodies = recent.rows.map((r) => String(r.body || '')).reverse()
  await guardSplitContent(senderId, priorBodies, text, 'chat', { type: 'booking', id: bookingId })

  const { rows } = await pool.query(
    `WITH ins AS (
       INSERT INTO messages (booking_id, sender_id, body) VALUES ($1, $2, $3) RETURNING *
     )
     SELECT ins.id, ins.booking_id, ins.sender_id, u.full_name AS sender_name, ins.body, ins.created_at
       FROM ins JOIN users u ON u.id = ins.sender_id`,
    [bookingId, senderId, text]
  )

  // Tell the other side, exactly as the pre-booking thread does. This thread sent
  // nothing at all until now: the message landed in the database and the
  // recipient learned about it only by reopening the reservation. `/messages` is
  // a real destination for it since the inbox started listing reservations.
  const other = await pool.query(
    `SELECT CASE WHEN b.user_id = $2 THEN l.host_id ELSE b.user_id END AS recipient_id
       FROM bookings b JOIN listings l ON l.id = b.listing_id
      WHERE b.id = $1`,
    [bookingId, senderId]
  )
  await createNotification(other.rows[0]?.recipient_id as string | undefined, {
    type: 'message',
    title: 'New message',
    body: text.slice(0, 80),
    link: '/messages',
  })

  return rows[0] as Message
}

// ---- Place autocomplete (search-by-place typeahead) -------------------------

const CURATED_PLACES = [
  'Giza', 'North Coast', 'Sahel', 'El Gouna', 'Cairo', 'Zamalek', 'New Cairo',
  'Sheikh Zayed', '6th of October', 'Maadi', 'Hurghada', 'Sharm El Sheikh',
  'Alexandria', 'Marina', 'Ain Sokhna', 'Dahab', 'Luxor', 'Aswan',
]

/** Up to 8 place suggestions: distinct listing locations matching q, merged with
 *  a curated list of well-known Egyptian destinations. Empty q → curated list. */
export async function getPlaceSuggestions(q: string): Promise<string[]> {
  const query = (q || '').trim()
  const out: string[] = []
  const seen = new Set<string>()
  const push = (p: string) => {
    const k = p.trim().toLowerCase()
    if (!p.trim() || seen.has(k)) return
    seen.add(k); out.push(p.trim())
  }
  if (!query) {
    CURATED_PLACES.slice(0, 8).forEach(push)
    return out
  }
  try {
    const { rows } = await pool.query(
      `SELECT DISTINCT location FROM listings
        WHERE location IS NOT NULL AND location ILIKE '%' || $1 || '%'
        ORDER BY location LIMIT 8`,
      [query]
    )
    for (const r of rows) push(String(r.location))
  } catch { /* fall back to curated matches */ }
  CURATED_PLACES.filter((p) => p.toLowerCase().includes(query.toLowerCase())).forEach(push)
  return out.slice(0, 8)
}

// ---- The Messages inbox (guest ⇄ host) --------------------------------------
// Two stores, one list. `conversations` + `chat_messages` hold the PRE-BOOKING
// thread (one per listing+guest, opened by "Message host"); the `messages` table
// above holds the PER-RESERVATION thread (one per booking, opened from a
// reservation request). This section reads both — see inbox-core.ts for why they
// are namespaced instead of merged, and for the `booking:<uuid>` id shape every
// function below accepts wherever it used to take a bare conversation id.

/** One inbox row. `kind`/`booking_id`/`check_in`/`check_out`/`booking_status`
 *  are present on reservation threads and null on pre-booking ones. */
export type ConversationSummary = InboxThread

export interface ChatThreadMessage {
  id: string
  sender_id: string
  body: string
  created_at: string
  mine?: boolean
}

/** Guest opens (or reuses) a thread with the listing's host. Returns the thread id. */
export async function getOrCreateConversation(
  guestId: string,
  listingId: string
): Promise<{ id: string; host_id: string; listing_title: string | null }> {
  if (!isUuid(guestId) || !isUuid(listingId)) throw new Error('Invalid id')
  const { rows: lr } = await pool.query(`SELECT host_id, title FROM listings WHERE id = $1`, [listingId])
  const listing = lr[0] as { host_id: string | null; title: string | null } | undefined
  if (!listing) throw new Error('Listing not found')
  if (!listing.host_id || !isUuid(listing.host_id)) throw new Error('This listing has no host to message yet')
  if (listing.host_id === guestId) throw new Error("You can't message your own listing")
  const { rows } = await pool.query(
    `INSERT INTO conversations (listing_id, guest_id, host_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (listing_id, guest_id) DO UPDATE SET listing_id = EXCLUDED.listing_id
     RETURNING id`,
    [listingId, guestId, listing.host_id]
  )
  return { id: rows[0].id as string, host_id: listing.host_id, listing_title: listing.title }
}

/**
 * Every thread a user is part of, as guest or host, newest activity first —
 * PRE-BOOKING conversations and RESERVATION threads together.
 *
 * The reservation half is why this function exists in this shape. It used to
 * read `conversations` alone, so a host replying inside a reservation request
 * sent a message that reached the guest's screen only if the guest thought to
 * reopen that reservation; the inbox said they had no messages at all.
 *
 * A reservation only appears once somebody has actually said something in it —
 * the inner join to its latest message is what enforces that. An inbox listing
 * every booking as an empty thread would be a second copy of the trips list.
 */
export async function listConversations(userId: string): Promise<ConversationSummary[]> {
  if (!isUuid(userId)) return []
  const [listingThreads, bookingThreads] = await Promise.all([
    listListingThreads(userId),
    listBookingThreads(userId),
  ])
  return mergeInboxThreads(listingThreads, bookingThreads, INBOX_LIMIT)
}

/** The pre-booking half of the inbox: one row per (listing, guest) conversation. */
async function listListingThreads(userId: string): Promise<InboxThreadRow[]> {
  const { rows } = await pool.query(
    `SELECT c.id, c.listing_id,
            l.title AS listing_title,
            (SELECT url FROM listing_images li WHERE li.listing_id = l.id ORDER BY li."order" LIMIT 1) AS listing_image,
            CASE WHEN c.guest_id = $1 THEN hu.full_name ELSE gu.full_name END AS other_name,
            (SELECT m.body FROM chat_messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message,
            to_char(c.last_message_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_message_at,
            (c.host_id = $1) AS is_host
       FROM conversations c
       LEFT JOIN listings l ON l.id = c.listing_id
       LEFT JOIN users gu ON gu.id = c.guest_id
       LEFT JOIN users hu ON hu.id = c.host_id
      WHERE c.guest_id = $1 OR c.host_id = $1
      ORDER BY c.last_message_at DESC
      LIMIT ${INBOX_LIMIT}`,
    [userId]
  )
  return rows as InboxThreadRow[]
}

/**
 * The reservation half of the inbox: one row per booking that has at least one
 * message, for either side of it.
 *
 * `JOIN LATERAL … ON true` does double duty — it fetches the latest message for
 * the row preview AND drops silent reservations, because an inner lateral join
 * with no matching row eliminates the booking. The host side reads `l.host_id`
 * rather than a column on `bookings`: the listing owns the host, and that is the
 * same rule `/api/local/bookings/:id/messages` authorizes against, so a thread
 * can never appear in an inbox its owner would be refused entry to.
 */
async function listBookingThreads(userId: string): Promise<InboxThreadRow[]> {
  const { rows } = await pool.query(
    `SELECT b.id::text AS booking_id,
            b.listing_id,
            l.title AS listing_title,
            (SELECT url FROM listing_images li WHERE li.listing_id = l.id ORDER BY li."order" LIMIT 1) AS listing_image,
            CASE WHEN b.user_id = $1 THEN hu.full_name ELSE gu.full_name END AS other_name,
            lm.body AS last_message,
            to_char(lm.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_message_at,
            (l.host_id = $1) AS is_host,
            to_char(b.check_in, 'YYYY-MM-DD') AS check_in,
            to_char(b.check_out, 'YYYY-MM-DD') AS check_out,
            b.status AS booking_status
       FROM bookings b
       JOIN listings l ON l.id = b.listing_id
       LEFT JOIN users gu ON gu.id = b.user_id
       LEFT JOIN users hu ON hu.id = l.host_id
       JOIN LATERAL (
         SELECT m.body, m.created_at
           FROM messages m
          WHERE m.booking_id = b.id
          ORDER BY m.created_at DESC
          LIMIT 1
       ) lm ON true
      WHERE b.user_id = $1 OR l.host_id = $1
      ORDER BY lm.created_at DESC
      LIMIT ${INBOX_LIMIT}`,
    [userId]
  )
  // The inbox id is minted here, not in SQL, so the `booking:` namespace has one
  // definition and it is the one parseThreadId reads back.
  return rows.map((r) => ({ ...r, id: bookingThreadId(String(r.booking_id)) })) as InboxThreadRow[]
}

async function conversationForUser(userId: string, conversationId: string) {
  const { rows } = await pool.query(
    `SELECT id, listing_id, guest_id, host_id FROM conversations
      WHERE id = $1 AND (guest_id = $2 OR host_id = $2)`,
    [conversationId, userId]
  )
  return rows[0] as { id: string; listing_id: string | null; guest_id: string; host_id: string } | undefined
}

/**
 * Membership check for a reservation thread — the booking's guest, or the host
 * of the listing it is on. Same rule as the booking-messages route; kept next to
 * `conversationForUser` because they are the two halves of one question.
 */
async function bookingThreadForUser(userId: string, bookingId: string) {
  const { rows } = await pool.query(
    `SELECT b.id, b.listing_id, b.user_id AS guest_id, l.host_id
       FROM bookings b JOIN listings l ON l.id = b.listing_id
      WHERE b.id = $1 AND (b.user_id = $2 OR l.host_id = $2)`,
    [bookingId, userId]
  )
  return rows[0] as { id: string; listing_id: string; guest_id: string; host_id: string | null } | undefined
}

/** Messages in a thread, oldest first. Only members can read. Accepts either
 *  inbox id shape — a conversation uuid or `booking:<uuid>`. */
export async function listChatMessages(userId: string, threadId: string): Promise<ChatThreadMessage[]> {
  const ref = parseThreadId(threadId)
  if (!isUuid(userId) || !ref) throw new Error('Invalid id')

  if (ref.kind === 'booking') {
    if (!(await bookingThreadForUser(userId, ref.id))) throw new Error('Conversation not found')
    const { rows } = await pool.query(
      `SELECT id, sender_id, body, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
         FROM messages WHERE booking_id = $1 ORDER BY messages.created_at ASC LIMIT 500`,
      [ref.id]
    )
    return (rows as ChatThreadMessage[]).map((m) => ({ ...m, mine: m.sender_id === userId }))
  }

  const conversationId = ref.id
  const convo = await conversationForUser(userId, conversationId)
  if (!convo) throw new Error('Conversation not found')
  const { rows } = await pool.query(
    `SELECT id, sender_id, body, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
       FROM chat_messages WHERE conversation_id = $1 ORDER BY chat_messages.created_at ASC LIMIT 500`,
    [conversationId]
  )
  return (rows as ChatThreadMessage[]).map((m) => ({ ...m, mine: m.sender_id === userId }))
}

/** Post a message. Contact details are blocked (contentguard), including ones
 *  split across the sender's recent messages. Notifies the other party.
 *  Accepts either inbox id shape — a conversation uuid or `booking:<uuid>`. */
export async function postChatMessage(userId: string, threadId: string, rawBody: string): Promise<ChatThreadMessage> {
  const ref = parseThreadId(threadId)
  if (!isUuid(userId) || !ref) throw new Error('Invalid id')

  // A reservation thread is written by exactly one function, whichever door the
  // sender came through — createMessage runs the content guards, the insert and
  // the recipient's notification. Replying from the inbox and replying from the
  // reservation screen must not be two different code paths.
  if (ref.kind === 'booking') {
    if (!(await bookingThreadForUser(userId, ref.id))) throw new Error('Conversation not found')
    const sent = await createMessage(ref.id, userId, rawBody)
    return {
      id: sent.id,
      sender_id: sent.sender_id,
      body: sent.body,
      created_at: new Date(sent.created_at).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      mine: true,
    }
  }

  const conversationId = ref.id
  const body = String(rawBody || '').trim().slice(0, 2000)
  if (!body) throw new Error('Message is empty')
  await guardContent(userId, body, 'chat', { type: 'conversation', id: conversationId })
  const convo = await conversationForUser(userId, conversationId)
  if (!convo) throw new Error('Conversation not found')
  // Pre-booking is where a host is most tempted to hand over a number, so the
  // same drip-feed check the booking thread runs applies here too.
  const recent = await pool.query(
    `SELECT body FROM chat_messages WHERE conversation_id = $1 AND sender_id = $2 ORDER BY created_at DESC LIMIT 16`,
    [conversationId, userId]
  )
  await guardSplitContent(userId, recent.rows.map((r) => String(r.body || '')).reverse(), body, 'chat', { type: 'conversation', id: conversationId })
  const { rows } = await pool.query(
    `WITH ins AS (
       INSERT INTO chat_messages (conversation_id, sender_id, body) VALUES ($1, $2, $3) RETURNING *
     ), upd AS ( UPDATE conversations SET last_message_at = now() WHERE id = $1 )
     SELECT id, sender_id, body, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at FROM ins`,
    [conversationId, userId, body]
  )
  const other = convo.guest_id === userId ? convo.host_id : convo.guest_id
  await createNotification(other, { type: 'message', title: 'New message', body: body.slice(0, 80), link: '/messages' })
  const msg = rows[0] as ChatThreadMessage
  return { ...msg, mine: true }
}

/**
 * Record a user sign-in (F1) — the ONE activity event that can't be derived, because
 * nothing else in the schema records that a user logged in: no last_login_at, and no
 * user session table (auth is a stateless 30-day JWT). The web project's /ops activity
 * feed reads this table; both projects write it, since the mobile apps sign in here.
 *
 * Best-effort by design: a logging failure must never stop someone signing in.
 */
export async function recordLogin(
  userId: string,
  method: 'password' | 'otp' | 'google' | 'social',
  req?: Request,
): Promise<void> {
  try {
    if (!isUuid(userId)) return
    const ip = req
      ? (req.headers.get('x-forwarded-for')?.split(',')[0].trim() || req.headers.get('x-real-ip') || null)
      : null
    const ua = req ? (req.headers.get('user-agent') || '').slice(0, 300) || null : null
    await pool.query(
      `INSERT INTO user_logins (user_id, method, ip, user_agent) VALUES ($1, $2, $3, $4)`,
      [userId, method, ip, ua],
    )
  } catch {
    /* never block a sign-in over telemetry */
  }
}

// ---- Host payout method (host_payout_methods) --------------------------------

/**
 * Where a host wants their earnings sent. One row per host, so this reads at
 * most one; `null` means they have not completed that part of their profile.
 *
 * Returns the view shape (labels + the masked `display` line) rather than the
 * raw row, so web, iOS and Android all render the same wording.
 */
export async function getPayoutMethod(userId: string): Promise<PayoutMethodView | null> {
  if (!isUuid(userId)) return null
  try {
    const { rows } = await pool.query(
      `SELECT method, account_name, account_ref, bank_name, iban, account_number,
              swift_bic, branch, provider, updated_at
         FROM host_payout_methods WHERE user_id = $1`,
      [userId]
    )
    const view = rowToPayoutMethod(rows[0] ?? null)
    // A pre-2026-12-02 InstaPay row holds a name@bank address, not a phone:
    // read as "none set" so the host/guest is made to re-enter a phone number.
    return isLegacyInstapay(view) ? null : view
  } catch (e) {
    // The table is absent until migrate-payout-methods.mjs runs. Read as "none
    // set" rather than 500ing the whole profile over a feature the host has not
    // used yet.
    console.error('getPayoutMethod fell back to null:', e)
    return null
  }
}

/**
 * Save the host's chosen destination, replacing whatever was there.
 *
 * `record` must come from validatePayout — that is what guarantees the fields of
 * the other method are cleared rather than carried over. Upsert on user_id:
 * a host has one payout method, and switching from a bank account to InstaPay
 * rewrites the row rather than adding one.
 */
export async function savePayoutMethod(
  userId: string,
  record: PayoutMethodRecord
): Promise<PayoutMethodView | null> {
  if (!isUuid(userId)) throw new Error('Invalid user')
  const { rows } = await pool.query(
    `INSERT INTO host_payout_methods
       (user_id, method, account_name, account_ref, bank_name, iban, account_number, swift_bic, branch, provider)
     VALUES ($1, $2,
             -- InstaPay asks for no payee name: fall back to the profile's, so /ops still sees who to pay.
             COALESCE(NULLIF($3::text, ''), (SELECT COALESCE(u.full_name, '') FROM users u WHERE u.id = $1), ''),
             $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (user_id) DO UPDATE
        SET method         = EXCLUDED.method,
            account_name   = EXCLUDED.account_name,
            account_ref    = EXCLUDED.account_ref,
            bank_name      = EXCLUDED.bank_name,
            iban           = EXCLUDED.iban,
            account_number = EXCLUDED.account_number,
            swift_bic      = EXCLUDED.swift_bic,
            branch         = EXCLUDED.branch,
            provider       = EXCLUDED.provider,
            updated_at     = now()
     RETURNING method, account_name, account_ref, bank_name, iban, account_number,
               swift_bic, branch, provider, updated_at`,
    [userId, record.method, record.account_name, record.account_ref, record.bank_name,
     record.iban, record.account_number, record.swift_bic, record.branch, record.provider]
  )
  return rowToPayoutMethod(rows[0] ?? null)
}

/** Remove the host's payout method. Idempotent — returns false if none existed. */
export async function deletePayoutMethod(userId: string): Promise<boolean> {
  if (!isUuid(userId)) return false
  const { rowCount } = await pool.query(`DELETE FROM host_payout_methods WHERE user_id = $1`, [userId])
  return (rowCount ?? 0) > 0
}

// ============================================================================
// /ops — the staff console
//
// Ported from quickin-frontend on 21 Aug 2026, consolidating both projects'
// API onto this one. The web keeps the /ops PAGES and reaches these through
// the API instead of its own database client. See README -> /ops.
// ============================================================================

/** Admin: manually mark a user's email as verified (when OTP email can't reach them). */
export async function adminActivateUser(id: string): Promise<void> {
  if (!isUuid(id)) throw new Error('Invalid user')
  await pool.query(`UPDATE users SET email_verified = true WHERE id = $1`, [id])
  await createNotification(id, { type: 'account', title: 'Account activated', body: 'Your email was verified by our team — you can use your account normally now.', link: '/account' })
}

/** Delete a listing (FK cascades remove its images / bookings / reviews). */
export async function adminDeleteListing(id: string): Promise<void> {
  if (!isUuid(id)) throw new Error('Invalid listing')
  await pool.query(`DELETE FROM listings WHERE id = $1`, [id])
}

/** Self-service account deletion ONLY — the App Store 5.1.1(v) / Google Play route
 *  at /api/local/account. **Not** an admin action: /ops blocks and removes instead
 *  (adminSetAccountStatus), which is reversible and keeps booking and payment
 *  history for disputes. Most child rows cascade, but listings.host_id has no
 *  ON DELETE CASCADE, so their listings are removed first (which cascades to those
 *  listings' images / bookings / reviews). Transactional. */
export async function adminDeleteUser(id: string): Promise<void> {
  if (!isUuid(id)) throw new Error('Invalid user')
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`DELETE FROM listings WHERE host_id = $1`, [id])
    await client.query(`DELETE FROM users WHERE id = $1`, [id])
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}

/** D2 — everything the /ops user profile renders, in one round of queries.
 *  Returns null for an unknown or non-uuid id so the route can 404. */
export async function adminGetUserDetail(id: string): Promise<AdminUserDetail | null> {
  if (!isUuid(id)) return null
  const { rows: urows } = await pool.query(
    `SELECT ${ADMIN_USER_COLS},
            u.phone, u.country, u.bio, u.avatar_url, u.role, u.host_type, u.company, u.referral_code
       FROM users u WHERE u.id = $1`,
    [id],
  )
  const user = urows[0] as AdminUserDetail['user'] | undefined
  if (!user) return null

  const [listings, bookings, payments, conversations, verifications, applications, stats] = await Promise.all([
    pool.query(
      `SELECT l.id, l.title, COALESCE(l.is_published, false) AS is_published,
              COALESCE(l.approval_status, 'approved') AS approval_status,
              COALESCE(l.unpublished_by_admin, false) AS unpublished_by_admin,
              COALESCE(l.unpublished_by_host, false) AS unpublished_by_host,
              COALESCE(l.price_per_night, 0)::float8 AS price_per_night,
              COALESCE(l.currency, 'USD') AS currency,
              to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
              (SELECT COUNT(*) FROM bookings b WHERE b.listing_id = l.id)::int AS booking_count
         FROM listings l WHERE l.host_id = $1 ORDER BY l.created_at DESC LIMIT 200`,
      [id],
    ),
    pool.query(
      `SELECT b.id, b.reservation_code, b.listing_id, l.title AS listing_title,
              b.status, COALESCE(b.payment_status, 'unpaid') AS payment_status,
              COALESCE(b.total_price, 0)::float8 AS total_price,
              COALESCE(l.currency, 'USD') AS currency,
              to_char(b.check_in, 'YYYY-MM-DD') AS check_in,
              to_char(b.check_out, 'YYYY-MM-DD') AS check_out,
              to_char(b.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
         FROM bookings b LEFT JOIN listings l ON l.id = b.listing_id
        WHERE b.user_id = $1 ORDER BY b.created_at DESC LIMIT 200`,
      [id],
    ),
    // Payment proofs have no direct user FK — they hang off the booking.
    pool.query(
      `SELECT pp.id, pp.booking_id, b.reservation_code, l.title AS listing_title,
              COALESCE(pp.amount, b.total_price, 0)::float8 AS amount,
              pp.status, pp.reject_reason,
              to_char(pp.submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS submitted_at,
              to_char(pp.reviewed_at AT TIME ZONE 'UTC',  'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS reviewed_at
         FROM payment_proofs pp
         JOIN bookings b ON b.id = pp.booking_id
         LEFT JOIN listings l ON l.id = b.listing_id
        WHERE b.user_id = $1 ORDER BY pp.submitted_at DESC LIMIT 200`,
      [id],
    ),
    adminListUserConversations(id),
    pool.query(
      `SELECT id, status, notes,
              to_char(submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS submitted_at,
              to_char(reviewed_at AT TIME ZONE 'UTC',  'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS reviewed_at,
              (image_data IS NOT NULL) AS has_document
         FROM id_verifications WHERE user_id = $1 ORDER BY id_verifications.submitted_at DESC LIMIT 20`,
      [id],
    ),
    pool.query(
      `SELECT id, status, COALESCE(review_note, notes) AS notes,
              to_char(submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS submitted_at,
              to_char(reviewed_at AT TIME ZONE 'UTC',  'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS reviewed_at,
              (national_id IS NOT NULL) AS has_document
         FROM host_applications WHERE user_id = $1 ORDER BY host_applications.submitted_at DESC LIMIT 20`,
      [id],
    ),
    pool.query(
      `SELECT COALESCE((SELECT SUM(b.total_price) FROM bookings b
                         WHERE b.user_id = $1 AND COALESCE(b.payment_status,'unpaid') = 'paid'), 0)::float8 AS gross_paid,
              COALESCE((SELECT SUM(b.check_out - b.check_in) FROM bookings b
                         WHERE b.user_id = $1 AND b.status <> 'cancelled'), 0)::int AS nights_booked,
              (SELECT COUNT(*) FROM messages m WHERE m.sender_id = $1)::int AS mobile_message_count,
              (SELECT COUNT(*) FROM reports r WHERE r.target_type = 'user' AND r.target_id = $1)::int AS report_count`,
      [id],
    ),
  ])

  const documents: AdminUserDocument[] = [
    ...verifications.rows.map((r) => ({ ...(r as Omit<AdminUserDocument, 'kind'>), kind: 'id_verification' as const })),
    ...applications.rows.map((r) => ({ ...(r as Omit<AdminUserDocument, 'kind'>), kind: 'host_application' as const })),
  ]

  return {
    user,
    listings: listings.rows as AdminUserListing[],
    bookings: bookings.rows as AdminUserBooking[],
    payments: payments.rows as AdminUserPayment[],
    conversations,
    documents,
    stats: stats.rows[0] as AdminUserDetail['stats'],
  }
}

/** Newest-first bookings (LIMIT 300) with guest + listing details. */
export async function adminListBookings(): Promise<AdminBookingRow[]> {
  const { rows } = await pool.query(
    `SELECT b.id,
            NULLIF(b.reservation_code, '') AS reservation_code,
            b.status,
            CASE WHEN b.paid_at IS NULL THEN 'unpaid' ELSE 'paid' END AS payment_status,
            -- What the guest owes; host_payout is the host's raw share of it, and
            -- commission is the gap between them — the platform's margin on this
            -- one booking, priced at the rate it was taken at.
            ${sqlWithCommission('b.total_price', BOOKING_RATE_SQL)}::float8 AS total_price,
            b.total_price::float8 AS host_payout,
            ${COMMISSION_AMOUNT_SQL}::float8 AS commission,
            ${BOOKING_RATE_SQL}::float8 AS commission_rate,
            COALESCE(l.currency, 'USD') AS currency,
            to_char(b.check_in, 'YYYY-MM-DD') AS check_in,
            to_char(b.check_out, 'YYYY-MM-DD') AS check_out,
            gu.full_name AS guest_name, gu.email AS guest_email,
            -- The guest summary on each row (guest-identity-core.ts). The route masks
            -- the phone before it leaves; the full number is on the profile's Reveal.
            b.user_id AS guest_id, gu.phone AS guest_phone,
            COALESCE(gu.verification_status, 'unverified') AS guest_verification_status,
            l.title AS listing_title,
            to_char(b.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
       FROM bookings b
       LEFT JOIN listings l ON l.id = b.listing_id
       LEFT JOIN users gu ON gu.id = b.user_id
      ORDER BY b.created_at DESC
      LIMIT 300`
  )
  return rows as AdminBookingRow[]
}

/** Newest-first listings (LIMIT 300) with host name, booking count and a primary image. */
export async function adminListListings(): Promise<AdminListingRow[]> {
  const { rows } = await pool.query(
    `SELECT l.id, l.title, l.location, COALESCE(l.currency, 'USD') AS currency,
            -- Staff see both: the price guests are quoted, and the host's own.
            ${sqlWithCommission('l.price_per_night')}::float8 AS price_per_night,
            l.price_per_night::float8 AS host_price_per_night,
            l.is_published,
            -- Why it is down, so the console can say "Hidden by host" rather than
            -- offering a Show button that the write layer will refuse.
            COALESCE(l.unpublished_by_host, false) AS unpublished_by_host,
            COALESCE(l.approval_status, 'approved') AS approval_status,
            (l.ownership_doc IS NOT NULL AND l.ownership_doc <> '') AS has_ownership_doc,
            l.host_id, u.full_name AS host_name, l.region,
            -- Location fields the console cross-checks against the map pin.
            l.country, l.lat::float8 AS lat, l.lng::float8 AS lng,
            -- The approval flow needs to know whether the resort is a catalog entry
            -- or free text the host typed via "Other" (which needs review).
            l.resort_id, l.resort_name,
            COALESCE(r.name, l.resort_name) AS resort,
            to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
            (SELECT COUNT(*) FROM bookings b WHERE b.listing_id = l.id)::int AS booking_count,
            (SELECT li.url FROM listing_images li WHERE li.listing_id = l.id
              ORDER BY li."order" LIMIT 1) AS image,
            -- How many photos the /ops viewer will page through; the gallery itself
            -- comes from GET /admin/listings/:id/photos so this list stays light.
            (SELECT COUNT(*) FROM listing_images li WHERE li.listing_id = l.id)::int AS image_count
       FROM listings l
       LEFT JOIN users u ON u.id = l.host_id
       LEFT JOIN resorts r ON r.id = l.resort_id
      ORDER BY l.created_at DESC
      LIMIT 300`
  )
  return rows as AdminListingRow[]
}

/** Pending bookings awaiting host (or admin) approval. Newest-first. */
export async function adminListPendingBookings(): Promise<AdminPendingBookingRow[]> {
  const { rows } = await pool.query(
    `SELECT b.id,
            NULLIF(b.reservation_code, '') AS reservation_code,
            b.status,
            CASE WHEN b.paid_at IS NULL THEN 'unpaid' ELSE 'paid' END AS payment_status,
            b.total_price::float8 AS total_price,
            COALESCE(l.currency, 'USD') AS currency,
            to_char(b.check_in, 'YYYY-MM-DD') AS check_in,
            to_char(b.check_out, 'YYYY-MM-DD') AS check_out,
            b.guests,
            gu.full_name AS guest_name, gu.email AS guest_email,
            l.title AS listing_title, l.location AS listing_location,
            hu.full_name AS host_name, hu.email AS host_email, l.host_id,
            (SELECT url FROM listing_images li WHERE li.listing_id = l.id ORDER BY li."order" LIMIT 1) AS image,
            to_char(b.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
       FROM bookings b
       LEFT JOIN listings l ON l.id = b.listing_id
       LEFT JOIN users gu ON gu.id = b.user_id
       LEFT JOIN users hu ON hu.id = l.host_id
      WHERE b.status = 'pending'
      ORDER BY b.created_at DESC
      LIMIT 200`
  )
  return rows as AdminPendingBookingRow[]
}

/**
 * Transfer screenshots waiting for a decision.
 *
 * This queue did not exist. `adminListDisputes` is hard-filtered to
 * `pp.status = 'disputed'`, and the only path that could approve a FRESH proof —
 * hostReviewPayment — was guarded by `b.status = 'pending'`, while a guest can only
 * pay once the booking is 'confirmed'. So a screenshot submitted through the normal
 * flow had no reviewer at all and sat in 'submitted' indefinitely.
 *
 * Latest proof per booking only, so a superseded submission doesn't queue twice.
 */
export async function adminListPendingProofs(): Promise<PendingProofRow[]> {
  const { rows } = await pool.query(
    `SELECT b.id AS booking_id, b.reservation_code, l.title,
            b.user_id AS guest_id,
            (SELECT full_name FROM users u WHERE u.id = b.user_id) AS guest_name,
            (SELECT email     FROM users u WHERE u.id = b.user_id) AS guest_email,
            l.host_id,
            -- Commission-inclusive on BOTH: the reviewer compares these against
            -- the sum on a guest's Instapay screenshot, and the guest transferred
            -- the marked-up total. Showing the raw price here would make every
            -- correct payment look like an overpayment.
            ${sqlWithCommission('b.total_price', BOOKING_RATE_SQL)}::float8 AS total_price,
            COALESCE(pp.amount, ${sqlWithCommission('b.total_price', BOOKING_RATE_SQL)})::float8 AS amount,
            pp.method,
            to_char(pp.submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS submitted_at,
            to_char(b.check_in, 'YYYY-MM-DD') AS check_in,
            to_char(b.check_out, 'YYYY-MM-DD') AS check_out,
            -- A host may cancel while the transfer is under review; accepting it
            -- then means a refund, and the reviewer has to see that first.
            b.status AS booking_status
       FROM payment_proofs pp
       JOIN bookings b ON b.id = pp.booking_id
       JOIN listings l ON l.id = b.listing_id
      WHERE pp.status = 'submitted'
        AND pp.id = (SELECT id FROM payment_proofs p2 WHERE p2.booking_id = pp.booking_id ORDER BY p2.submitted_at DESC LIMIT 1)
      ORDER BY pp.submitted_at ASC`
  )
  return rows as PendingProofRow[]
}

// ---- Refunds (the /ops queue that actually pays a cancelled guest back) ------
//
// Cancelling stamps what the guest is OWED and stops. There is no gateway, so the
// money moves when a human transfers it — and until this queue existed nothing
// listed who was still waiting. A guest could be told "Refunded" by their app while
// no one on this side had any record that anything was outstanding.
//
// Membership is the SQL twin of isRefundDue() in cancellation-core.ts: cancelled,
// a refund earned, the guest had actually paid, not yet settled. The two must agree
// or a row will show as due in /ops and settled on the phone.

/** One line of the refunds queue — who is owed what, and on which booking. */
export interface RefundRow {
  booking_id: string
  reservation_code: string | null
  title: string | null
  guest_id: string
  guest_name: string | null
  guest_email: string | null
  /** Where to send it. Guests are refunded by hand, so this is the whole point of the row. */
  guest_phone: string | null
  /** Commission-inclusive total the guest paid — what the percentage is OF. */
  total_price: number
  refund_percent: number
  /** Money owed, as stamped at cancel time. Never recomputed here: the ladder may
   *  have changed since, and the guest was quoted this number. */
  refund_amount: number
  cancelled_at: string | null
  /** 'guest' | 'host' — who called the stay off. */
  cancelled_by_role: string | null
  check_in: string
  check_out: string
  /** Null while due; the settlement stamp once someone has sent the money. */
  refunded_at: string | null
  refund_reference: string | null
  /** The bank account / InstaPay address the guest gave for refunds (at signup or
   *  on their profile), or null when they gave none — then the phone is the lead. */
  guest_refund_method: PayoutMethodView | null
}

/** Where a refunded guest wants their money — the same one-row-per-user table a
 *  host's payout destination lives in. */
const REFUND_METHOD_JOIN = `LEFT JOIN host_payout_methods rm ON rm.user_id = b.user_id`

const REFUND_ROW_COLS = `
  b.id AS booking_id, b.reservation_code, l.title,
  b.user_id AS guest_id,
  gu.full_name AS guest_name, gu.email AS guest_email, gu.phone AS guest_phone,
  ${sqlWithCommission('b.total_price', BOOKING_RATE_SQL)}::float8 AS total_price,
  COALESCE(b.refund_percent, 0)::int AS refund_percent,
  COALESCE(b.refund_amount, 0)::float8 AS refund_amount,
  to_char(b.cancelled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS cancelled_at,
  b.cancelled_by_role,
  to_char(b.check_in, 'YYYY-MM-DD') AS check_in,
  to_char(b.check_out, 'YYYY-MM-DD') AS check_out,
  to_char(b.refunded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS refunded_at,
  b.refund_reference,
  rm.method AS rm_method, rm.account_name AS rm_account_name, rm.account_ref AS rm_account_ref,
  rm.bank_name AS rm_bank_name, rm.iban AS rm_iban, rm.account_number AS rm_account_number,
  rm.swift_bic AS rm_swift_bic, rm.branch AS rm_branch, rm.provider AS rm_provider,
  rm.updated_at AS rm_updated_at
`

/** Fold the `rm_*` columns into one `guest_refund_method` view. */
function toRefundRow(r: Record<string, unknown>): RefundRow {
  const out: Record<string, unknown> = {}
  const rm: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(r)) {
    if (k.startsWith('rm_')) rm[k.slice(3)] = v
    else out[k] = v
  }
  out.guest_refund_method = rm.method ? rowToPayoutMethod(rm) : null
  return out as unknown as RefundRow
}

/** Cancelled, owed money, guest had paid, nobody has sent it. The SQL twin of
 *  isRefundDue(). LEFT JOIN on users so a deleted guest account still shows the
 *  debt — the money is owed whether or not the account survives. */
const REFUND_DUE_SQL = `
  b.status = 'cancelled'
  AND b.refunded_at IS NULL
  AND COALESCE(b.refund_percent, 0) > 0
  AND (b.payment_status = 'paid' OR b.paid_at IS NOT NULL)
`

/**
 * The queue, oldest first — a guest who has been waiting longest is paid first.
 * `settled` returns the other half instead: the last 100 refunds actually sent, so
 * the operator can check their own work and answer "did you refund me?".
 */
export async function adminListRefunds(): Promise<{ due: RefundRow[]; settled: RefundRow[] }> {
  const [due, settled] = await Promise.all([
    pool.query(
      `SELECT ${REFUND_ROW_COLS}
         FROM bookings b
         JOIN listings l ON l.id = b.listing_id
         LEFT JOIN users gu ON gu.id = b.user_id
         ${REFUND_METHOD_JOIN}
        WHERE ${REFUND_DUE_SQL}
        ORDER BY b.cancelled_at ASC NULLS LAST`
    ),
    pool.query(
      `SELECT ${REFUND_ROW_COLS}
         FROM bookings b
         JOIN listings l ON l.id = b.listing_id
         LEFT JOIN users gu ON gu.id = b.user_id
         ${REFUND_METHOD_JOIN}
        WHERE b.status = 'cancelled' AND b.refunded_at IS NOT NULL
        ORDER BY b.refunded_at DESC
        LIMIT 100`
    ),
  ])
  return { due: due.rows.map(toRefundRow), settled: settled.rows.map(toRefundRow) }
}

/** How many guests are still owed money, and how much — for the /ops badge counts. */
export async function countRefundsDue(): Promise<{ count: number; total: number }> {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS count, COALESCE(sum(b.refund_amount), 0)::float8 AS total
       FROM bookings b WHERE ${REFUND_DUE_SQL}`
  )
  return rows[0] as { count: number; total: number }
}

/**
 * Mark a refund as sent. Idempotent by construction: the WHERE still carries
 * `refunded_at IS NULL`, so a double-click — or two moderators working the queue at
 * once — settles the row once and the second call answers null rather than
 * restamping it under a second name.
 *
 * Does NOT touch payment_status. 'refunded' there is the retired Paymob vocabulary
 * that analytics reads as "this booking earned nothing" (REFUNDED_SQL), and a
 * PARTIAL refund did earn something — writing it would silently erase the half the
 * platform kept from every revenue figure.
 */
export async function adminMarkRefunded(
  bookingId: string,
  adminId: string,
  reference: string | null = null
): Promise<Booking | null> {
  if (!isUuid(bookingId)) return null
  const { rows } = await pool.query(
    `WITH upd AS (
       UPDATE bookings b SET
         refunded_at = now(),
         refunded_by = $2,
         refund_reference = NULLIF(btrim(COALESCE($3, '')), '')
       WHERE b.id = $1 AND b.status = 'cancelled' AND b.refunded_at IS NULL
         AND COALESCE(b.refund_percent, 0) > 0
       RETURNING b.*
     )
     SELECT ${BOOKING_COLS} FROM upd b JOIN listings l ON l.id = b.listing_id`,
    [bookingId, String(adminId).slice(0, 64), reference ? String(reference).slice(0, 120) : null]
  )
  const booking = (rows[0] as Booking) ?? null
  if (!booking) return null
  // The guest is the only person who can confirm the money landed, so they are the
  // one who has to be told it was sent.
  await createNotification(booking.user_id, {
    type: 'refund_sent',
    title: 'Refund sent',
    body: `${booking.title} — ${fmtEgp(booking.refund_amount)} has been refunded to you.`,
    link: `/reservation/${booking.id}`,
  })
  await sendPush(booking.user_id, {
    title: 'Refund sent',
    body: `${fmtEgp(booking.refund_amount)} for ${booking.title}`,
    link: `/reservation/${booking.id}`,
  })
  return booking
}

/** "EGP 5,500" — the one place a refund figure is worded for a human. */
function fmtEgp(amount: number | null): string {
  const n = Number(amount)
  return `EGP ${Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '0'}`
}

/**
 * The abuse-report queue (F4).
 *
 * Ported from the backend's trust.ts, which has had this logic — and a full triage API
 * — since the trust work landed. /ops lives in this project and had neither, so the
 * `reports` staff module gated a route the console could never reach and no filed
 * report had ever been seen by anyone.
 *
 * The target is resolved to a label here rather than in the UI so a moderator can tell
 * what they're looking at without opening three tabs.
 */
export async function adminListReports(status = 'open'): Promise<AdminReport[]> {
  const filterable = status === 'open' || status === 'resolved' || status === 'dismissed'
  const { rows } = await pool.query(
    `SELECT r.id, r.reporter_id, u.full_name AS reporter_name, u.email AS reporter_email,
            r.target_type, r.target_id, r.reason, r.details, r.status,
            to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
            to_char(r.resolved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS resolved_at,
            CASE r.target_type
              WHEN 'user'    THEN (SELECT COALESCE(NULLIF(tu.full_name, ''), tu.email) FROM users tu WHERE tu.id = r.target_id)
              WHEN 'listing' THEN (SELECT tl.title FROM listings tl WHERE tl.id = r.target_id)
              WHEN 'review'  THEN (SELECT left(COALESCE(tr.comment, ''), 80) FROM reviews tr WHERE tr.id = r.target_id)
            END AS target_label
       FROM reports r LEFT JOIN users u ON u.id = r.reporter_id
      ${filterable ? 'WHERE r.status = $1' : ''}
      ORDER BY r.created_at DESC
      LIMIT 300`,
    filterable ? [status] : [],
  )
  return rows as AdminReport[]
}

/** Read a thread's message bodies for /ops. Returns null unless the conversation is
 *  one THIS user belongs to — so an operator can't page through arbitrary threads by
 *  guessing ids; they have to come in via a profile. The route logs every call. */
export async function adminReadConversation(
  userId: string,
  conversationId: string,
): Promise<{ conversation: AdminUserConversation; messages: AdminThreadMessage[] } | null> {
  if (!isUuid(userId) || !isUuid(conversationId)) return null
  const conversation = (await adminListUserConversations(userId)).find((c) => c.id === conversationId)
  if (!conversation) return null
  const { rows } = await pool.query(
    `SELECT m.id, m.sender_id, u.full_name AS sender_name, m.body,
            to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
       FROM chat_messages m LEFT JOIN users u ON u.id = m.sender_id
      WHERE m.conversation_id = $1 ORDER BY m.created_at ASC LIMIT 500`,
    [conversationId],
  )
  return { conversation, messages: rows as AdminThreadMessage[] }
}

/**
 * One document's stored value, looked up THROUGH its subject.
 *
 * Returns null for a missing row, a missing column value, and a non-uuid id alike —
 * the route collapses all three to an identical 404 so an operator can't tell "no
 * such user" from "that user has no selfie on file".
 *
 * `column` comes from `idColumnFor`, a closed map that is unit-tested to contain only
 * bare identifiers — nothing user-supplied is ever interpolated here.
 */
export async function adminReadDocument(
  kind: DocumentKind,
  id: string,
  /** dispute_photo only: which of the dispute's photos. */
  index?: number,
): Promise<{ value: string; subjectId: string } | null> {
  if (!isUuid(id)) return null
  // A guest's own uploads: the guest is the subject, so the view lands on their
  // audit trail beside their ID photos (see guest-identity-core.ts).
  if (kind === 'payment_proof') {
    const { rows } = await pool.query(
      `SELECT pp.image_data AS value, b.user_id AS subject_id
         FROM payment_proofs pp JOIN bookings b ON b.id = pp.booking_id
        WHERE pp.id = $1`,
      [id],
    )
    const row = rows[0] as { value: string | null; subject_id: string } | undefined
    if (!row?.value) return null
    return { value: row.value, subjectId: row.subject_id }
  }
  if (kind === 'dispute_photo') {
    if (index === undefined || index < 0) return null
    // Postgres arrays are 1-based.
    const { rows } = await pool.query(
      `SELECT photos[$2] AS value, guest_id AS subject_id FROM disputes WHERE id = $1`,
      [id, index + 1],
    )
    const row = rows[0] as { value: string | null; subject_id: string } | undefined
    if (!row?.value) return null
    return { value: row.value, subjectId: row.subject_id }
  }
  if (kind === 'ownership') {
    const { rows } = await pool.query(
      `SELECT ownership_doc AS value, host_id AS subject_id FROM listings WHERE id = $1`,
      [id],
    )
    const row = rows[0] as { value: string | null; subject_id: string | null } | undefined
    if (!row?.value) return null
    // The listing is the subject for audit purposes, so its own id is the target.
    return { value: row.value, subjectId: id }
  }
  const changeColumn = idChangeColumnFor(kind)
  if (changeColumn) {
    const { rows } = await pool.query(
      `SELECT ${changeColumn} AS value, user_id AS subject_id FROM id_change_requests WHERE id = $1`,
      [id],
    )
    const row = rows[0] as { value: string | null; subject_id: string } | undefined
    if (!row?.value) return null
    // The user is the subject, same as a verification — so "everything ever opened
    // about this person" stays one lookup whichever queue the document came from.
    return { value: row.value, subjectId: row.subject_id }
  }
  const column = idColumnFor(kind)
  if (!column) return null
  const { rows } = await pool.query(
    `SELECT ${column} AS value, user_id AS subject_id FROM id_verifications WHERE id = $1`,
    [id],
  )
  const row = rows[0] as { value: string | null; subject_id: string } | undefined
  if (!row?.value) return null
  return { value: row.value, subjectId: row.subject_id }
}

/**
 * Take a profile photo down (/ops → user → Remove photo).
 *
 * A photo goes live the moment it is picked, on the web and in both apps — there
 * is no review queue in front of it, and there shouldn't be: nobody would wait an
 * hour to have a face on their profile. What a photo needs instead is a way DOWN,
 * because it is the one field on a profile that no filter can read. `contentguard`
 * catches a phone number typed into a name or a bio; a phone number written on a
 * piece of paper and photographed is invisible to it, and so is everything else a
 * photo can be. So the answer to a reported photo is a moderator with one button,
 * and this is that button.
 *
 * Returns null for an unknown id — the route 404s on it — and `removed: false`
 * when the account exists but had no photo, so the console can say so rather than
 * claim to have taken down nothing.
 */
export async function adminRemoveUserAvatar(
  userId: string,
): Promise<{ removed: boolean; email: string } | null> {
  if (!isUuid(userId)) return null
  // The self-join reads the row as it was BEFORE this statement, which is how one
  // query can both clear the photo and report whether there was one to clear — a
  // read followed by a write would race a second moderator clicking the same
  // button, and report "removed" twice for one photo.
  const { rows } = await pool.query(
    `UPDATE users u SET avatar_url = NULL
       FROM users prev
      WHERE u.id = $1 AND prev.id = u.id
      RETURNING u.email, (prev.avatar_url IS NOT NULL) AS had_photo`,
    [userId],
  )
  const row = rows[0] as { email: string; had_photo: boolean } | undefined
  if (!row) return null
  return { removed: !!row.had_photo, email: row.email }
}

/** Resolve or dismiss a report. Returns false when the id doesn't exist. */
export async function adminResolveReport(
  reportId: string,
  status: 'resolved' | 'dismissed',
): Promise<boolean> {
  if (!isUuid(reportId)) return false
  const { rowCount } = await pool.query(
    `UPDATE reports SET status = $2, resolved_at = now() WHERE id = $1`,
    [reportId, status],
  )
  return (rowCount ?? 0) > 0
}

/**
 * An admin accepts or rejects a transfer screenshot.
 *
 * Note what rejecting does NOT do: it leaves `bookings.status` alone. The old host
 * review flipped the whole booking to 'rejected' on a bad screenshot, cancelling a
 * real reservation over an unreadable photo. Here the booking stays confirmed and the
 * guest can upload a clearer one — `canPay` treats a rejected payment as payable.
 *
 * Transactional so the proof row and the booking can never disagree about the outcome.
 */
export async function adminReviewProof(
  bookingId: string,
  action: PaymentReviewAction,
  reason: string | null,
  actor: string,
): Promise<{ guestId: string; title: string | null } | null> {
  if (!isUuid(bookingId)) throw new Error('Invalid booking')
  const out = outcomeFor(action)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT b.user_id, l.title FROM bookings b JOIN listings l ON l.id = b.listing_id WHERE b.id = $1`,
      [bookingId],
    )
    const row = rows[0] as { user_id: string; title: string | null } | undefined
    if (!row) { await client.query('ROLLBACK'); return null }

    // Status read back from the write itself: the host may have called the stay off
    // while this screenshot was waiting.
    const { rows: after } = await client.query(
      `UPDATE bookings SET payment_status = $2,
              paid_at = CASE WHEN $3 THEN COALESCE(paid_at, now()) ELSE paid_at END
        WHERE id = $1
        RETURNING status, refund_percent`,
      [bookingId, out.paymentState, out.markPaid],
    )
    const cancelled = after[0]?.status === 'cancelled'
    // Only the latest proof — an older superseded one keeps its own history.
    await client.query(
      `UPDATE payment_proofs SET status = $2, reviewed_by = $3, reviewed_at = now(),
              reject_reason = $4
        WHERE id = (SELECT id FROM payment_proofs WHERE booking_id = $1 ORDER BY submitted_at DESC LIMIT 1)`,
      [bookingId, out.proofStatus, actor, reason],
    )
    await client.query('COMMIT')

    await createNotification(row.user_id, {
      type: 'payment',
      title: action === 'accept' ? 'Payment confirmed' : 'We could not confirm your transfer',
      body: action === 'accept'
        ? (cancelled
            ? paidAfterCancelBody(row.title, after[0]?.refund_percent)
            : `Your booking for ${row.title ?? 'your stay'} is fully confirmed.`)
        : cancelled
          ? `${row.title ?? 'Your stay'} — ${reason ?? 'the transfer could not be verified'}. The reservation was cancelled, so there is nothing more to pay.`
          : (reason
              ? `${row.title ?? 'Your stay'} — ${reason}. You can upload another screenshot.`
              : `${row.title ?? 'Your stay'} — please upload a clearer screenshot of the transfer.`),
      link: '/reservations',
    })
    if (action === 'accept') await declineDisplacedRequests(bookingId)
    return { guestId: row.user_id, title: row.title }
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}

/** D1 — the /ops users directory: search, filter, sort and page through every
 *  account with their verification status, listing and booking counts.
 *
 *  `total` is the post-filter count, taken from the same query via COUNT(*) OVER ()
 *  so pagination needs no second round trip. Replaces the old unfiltered
 *  `adminListUsers()`, whose hardcoded LIMIT 300 silently hid older accounts. */
export async function adminSearchUsers(
  filter: UserListFilter,
): Promise<{ users: AdminUserRow[]; total: number }> {
  const { where, params } = buildUserListWhere(filter)
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  // ORDER BY comes from a whitelist (orderBySql), never from raw input.
  const { rows } = await pool.query(
    `SELECT ${ADMIN_USER_COLS}, COUNT(*) OVER ()::int AS total_count
       FROM users u
       ${whereSql}
      ORDER BY ${orderBySql(filter.sort)}
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, filter.limit, filter.offset],
  )
  // total_count rides on every row; strip it so callers get a clean AdminUserRow.
  const users = rows.map(({ total_count: _total, ...rest }) => rest) as AdminUserRow[]
  let total = rows.length ? Number((rows[0] as { total_count: number }).total_count) : 0
  // An empty page past the end carries no row to read the window count from, so
  // "0 of 0" would be reported for a non-empty table. Only then pay for a COUNT.
  if (!rows.length && filter.offset > 0) {
    const { rows: c } = await pool.query(
      `SELECT COUNT(*)::int AS total FROM users u ${whereSql}`,
      params,
    )
    total = Number((c[0] as { total: number })?.total ?? 0)
  }
  return { users, total }
}

/**
 * The one writer of `users.account_status`, for all four transitions.
 *
 * Blocking or removing hides the account's published listings and flags them
 * `unpublished_by_admin`; returning to active republishes EXACTLY those, so a
 * listing the host had taken down themselves stays down. Transactional, with the
 * user row locked, so status and listing visibility can never disagree.
 *
 * Refuses to touch a `role='admin'` row: staff.ts's legacy-admin fallback resolves
 * such a user through getUserFromRequest, so blocking one would lock the legacy
 * operator out of /ops entirely.
 *
 * History lives in staff_audit_log (written by the route); the status_changed_*
 * columns hold just the latest transition for cheap display.
 */
export async function adminSetAccountStatus(
  id: string,
  next: AccountStatus,
  opts: { reason?: string | null; actor: string },
): Promise<{ previous: AccountStatus; email: string; listingsChanged: number }> {
  if (!isUuid(id)) throw new Error('Invalid user')
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT email, role, COALESCE(account_status, 'active') AS account_status
         FROM users WHERE id = $1 FOR UPDATE`,
      [id],
    )
    const row = rows[0] as { email: string; role: string | null; account_status: string } | undefined
    if (!row) throw new Error('User not found')
    if (String(row.role ?? '').toLowerCase() === 'admin') {
      throw new Error('Cannot change the status of an admin account')
    }
    const previous = normalizeStatus(row.account_status)

    await client.query(
      `UPDATE users
          SET account_status = $2, status_reason = $3,
              status_changed_at = now(), status_changed_by = $4
        WHERE id = $1`,
      [id, next, opts.reason ?? null, opts.actor],
    )

    let listingsChanged = 0
    if (hidesListings(next) && !hidesListings(previous)) {
      // Only currently-published listings are touched, so pending/rejected ones are
      // never flagged and can't be published by a later restore.
      const hid = await client.query(
        `UPDATE listings SET is_published = false, unpublished_by_admin = true
          WHERE host_id = $1 AND is_published = true`,
        [id],
      )
      listingsChanged = hid.rowCount ?? 0
    } else if (!hidesListings(next) && hidesListings(previous)) {
      const shown = await client.query(
        // Not the ones verification took down — those come back only when the
        // host is verified again — and not the ones the host took down
        // themselves, which only the host may put back.
        `UPDATE listings SET is_published = true, unpublished_by_admin = false
          WHERE host_id = $1 AND unpublished_by_admin = true
            AND COALESCE(unpublished_by_verification, false) = false
            AND COALESCE(unpublished_by_host, false) = false
            AND COALESCE(approval_status, 'approved') = 'approved'`,
        [id],
      )
      listingsChanged = shown.rowCount ?? 0
      // A listing rejected while the account was down stays hidden, but must not
      // stay flagged — otherwise a future restore would resurrect it.
      await client.query(
        `UPDATE listings SET unpublished_by_admin = false
          WHERE host_id = $1 AND unpublished_by_admin = true`,
        [id],
      )
    }

    await client.query('COMMIT')
    return { previous, email: row.email, listingsChanged }
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}

/** Admin drives a reservation's lifecycle (pending → confirmed → completed, or
 *  rejected/cancelled). Issues the reservation code on confirm/complete. */
export async function adminSetBookingStatus(
  bookingId: string,
  status: string,
): Promise<{ updated: boolean; status: string }> {
  if (!/^[0-9a-fA-F-]{36}$/.test(bookingId)) throw new Error('Invalid id')
  if (!(BOOKING_STATUSES as readonly string[]).includes(status)) throw new Error('Invalid status')
  const { rows } = await pool.query(
    `UPDATE bookings b SET status = $2,
            reservation_code = CASE WHEN $2 IN ('confirmed', 'completed')
                                    THEN COALESCE(b.reservation_code, $3)
                                    ELSE b.reservation_code END
       FROM listings l
      WHERE b.id = $1 AND l.id = b.listing_id
      RETURNING b.user_id, l.title`,
    [bookingId, status, genReservationCode()]
  )
  const row = rows[0]
  if (row) {
    const completed = status === 'completed'
    await createNotification(row.user_id, {
      type: 'booking',
      title: completed ? 'Your stay is complete' : `Reservation ${status}`,
      body: completed
        ? `How was ${row.title}? Tap to leave a review.`
        : `Your reservation for ${row.title} is now ${status}.`,
      link: `/reservation/${bookingId}`,
    })
  }
  return { updated: rows.length > 0, status }
}

/** Admin: directly set (or clear) a user's host role. Unified account — a host is
 *  also a guest, so this only flips `is_host` (and keeps the legacy `role` in sync
 *  for the mobile backend). Notifies the user when they gain hosting. Note: the
 *  mobile apps cache is_host at login and only re-read it on a fresh sign-in, so a
 *  user promoted here sees host surfaces after signing out and back in. */
export async function adminSetHost(id: string, makeHost: boolean): Promise<void> {
  if (!isUuid(id)) throw new Error('Invalid user')
  await pool.query(`UPDATE users SET is_host = $2 WHERE id = $1`, [id, makeHost])
  // Legacy role column: absent on some dev DBs, so best-effort.
  try { await pool.query(`UPDATE users SET role = $2 WHERE id = $1`, [id, makeHost ? 'host' : 'guest']) } catch { /* role column not present */ }
  if (makeHost) {
    await createNotification(id, { type: 'host', title: 'You are now a host!', body: 'Your account was upgraded to host — sign out and back in to start listing your space.', link: '/host' })
  }
}

/**
 * Admin moderation decision on a pending listing. Approving flips approval_status
 * to 'approved' AND publishes it (so it appears in search); rejecting sets
 * 'rejected' and keeps it unpublished. Either way the host gets a notification —
 * which surfaces on both web and mobile (shared notifications table). Mirrors
 * reviewHostApplication.
 */
export async function adminSetListingApproval(
  id: string,
  action: 'approve' | 'reject',
  note?: string | null,
): Promise<void> {
  if (!isUuid(id)) throw new Error('Invalid listing')
  // Going live is the moment that matters: a listing can outlive the verification
  // that allowed it to be created, so publishing re-checks the host rather than
  // trusting the create-time gate. The backend project's setListingApproval has
  // always done this; /ops — where approvals actually happen — did not, which
  // meant the one path an operator uses could publish an unverified host.
  if (action === 'approve') {
    const { rows: hostRows } = await pool.query(
      `SELECT COALESCE(u.verification_status, 'unverified') AS status
         FROM listings l JOIN users u ON u.id = l.host_id
        WHERE l.id = $1`,
      [id],
    )
    const hostStatus = hostRows[0]?.status as string | undefined
    if (hostStatus && hostStatus !== 'verified') {
      throw new ListingInputError(
        `This host is not identity-verified (${hostStatus}). Approve their ID in Verifications first — ` +
        `a listing must not go live before its host is verified.`,
      )
    }
  }
  const status = action === 'approve' ? 'approved' : 'rejected'
  // The note is stored, not just announced. It used to exist only inside the
  // notification body below, so a host who missed that one notification saw a
  // "Rejected" badge and had no way to learn what to fix — /host and the listing
  // editor now read `review_note` back. Approving clears it: the note describes a
  // rejection, and a stale one under a live listing reads as a fresh complaint.
  const reviewNote = action === 'reject' ? normalizeListingReviewNote(note) : null
  // Same guard as setListingApproval: approving must not republish a listing its
  // own host has taken down. See host-visibility-core.ts.
  const { rows } = await pool.query(
    `UPDATE listings SET approval_status = $2,
            is_published = ${publishOnApprovalSql('$3')}, review_note = $4
      WHERE id = $1
     RETURNING host_id, title`,
    [id, status, action === 'approve', reviewNote],
  )
  const row = rows[0] as { host_id: string | null; title: string | null } | undefined
  if (!row) throw new Error('Listing not found')
  if (!row.host_id) return
  // The rejection reason is composed from the SAME normalized note that was just
  // stored, so the notification and the reason on /host can never word it differently.
  await deliverHostNotice(row.host_id, listingDecisionNotice(
    action, id, row.title,
    action === 'reject' ? listingRejectionMessage(row.title || 'Your listing', reviewNote) : undefined,
  ))
}

/** Publish / unpublish a listing.
 *  Publishing clears `unpublished_by_admin` — once an operator puts a listing back
 *  up by hand it is no longer "hidden by a block", so a later account restore must
 *  not claim it. Unpublishing deliberately does NOT set the flag: that would make a
 *  manual takedown get auto-republished when the host is unblocked. */
export async function adminSetListingPublished(id: string, published: boolean): Promise<void> {
  if (!isUuid(id)) throw new Error('Invalid listing')
  await pool.query(
    published
      // An operator pressing "Show" is undoing a STAFF decision, and a listing the
      // HOST took down is not a staff decision to undo — publishing it would
      // silently overrule them. /ops labels such a row "Hidden by host" and offers
      // no button, but the guard lives in the write because the API is reachable
      // without the console. The admin flag is cleared either way: whatever
      // happens to visibility, this listing is no longer "hidden by a block".
      ? `UPDATE listings SET is_published = ${PUBLISH_RESPECTING_HOST_SQL},
                             unpublished_by_admin = false WHERE id = $1`
      : `UPDATE listings SET is_published = false WHERE id = $1`,
    [id],
  )
}

/**
 * The history behind the Overview's number cards — one dense series per chartable
 * metric, for the card → graph panel.
 *
 * TWO round trips for all eight metrics, not two per metric: the per-bucket counts
 * are one UNION ALL and the baselines are another. The Overview already polls
 * `adminStats` every 30 seconds from every operator's browser, so a fan-out of
 * sixteen queries behind a chart nobody has clicked yet is exactly the load this
 * screen cannot afford. The page fetches this once per range instead, and switching
 * cards is then free — every series is already on the client.
 *
 * `baseline` is what makes a running total honest: rows dated before the window
 * start. Without it the 7-day view would draw the platform's entire user base as
 * having arrived in the last week.
 *
 * Injection surface: `metric` is validated against METRIC_IDS by the route, and the
 * only interpolated identifiers are the constant from/where/at fragments that
 * METRICS keys off it. Dates are $n placeholders.
 */
export async function adminStatTrends(
  range: RangeId,
  now: Date = new Date(),
): Promise<TrendPayload> {
  const spec = RANGES[range]
  const buckets = bucketsFor(range, now)
  const { from, toExclusive } = windowFor(range, now)

  // date_trunc's unit is a constant from RANGES ('day' | 'month'), never user text.
  const bucketOf = (at: string) => `to_char(date_trunc('${spec.granularity}', ${at}), 'YYYY-MM-DD')`
  const scoped = (m: MetricSpec, extra: string) =>
    `FROM ${m.from} WHERE ${m.where ? `${m.where} AND ` : ''}${extra}`

  const ids = Object.keys(METRICS) as MetricId[]

  const countsSql = ids
    .map((id) => {
      const m = METRICS[id]
      return `SELECT '${id}' AS metric, ${bucketOf(m.at)} AS bucket, COUNT(*)::int AS count
                ${scoped(m, `${m.at} >= $1::date AND ${m.at} < $2::date`)}
               GROUP BY 2`
    })
    .join('\nUNION ALL\n')

  // A row with a NULL date axis has no bucket to sit in, so it can never appear in
  // the series — count it in the baseline instead of losing it, or the final
  // running total would fall short of the card.
  const baselineSql = ids
    .map((id) => {
      const m = METRICS[id]
      return `SELECT '${id}' AS metric, COUNT(*)::int AS count
                ${scoped(m, `(${m.at} IS NULL OR ${m.at} < $1::date)`)}`
    })
    .join('\nUNION ALL\n')

  const [counts, baselines] = await Promise.all([
    pool.query(countsSql, [from, toExclusive]),
    pool.query(baselineSql, [from]),
  ])

  const baselineOf = new Map<string, number>()
  for (const r of baselines.rows) baselineOf.set(r.metric, Number(r.count) || 0)

  const rowsOf = new Map<string, Array<{ bucket: string; count: number }>>()
  for (const r of counts.rows) {
    const list = rowsOf.get(r.metric) ?? []
    list.push({ bucket: r.bucket, count: Number(r.count) || 0 })
    rowsOf.set(r.metric, list)
  }

  const series = {} as Record<MetricId, SeriesPoint[]>
  for (const id of ids) {
    series[id] = buildSeries(buckets, rowsOf.get(id) ?? [], baselineOf.get(id) ?? 0, METRICS[id].cumulative)
  }

  // The whole response, not just the series: /ops/page.tsx seeds the client with
  // this on the server and the API route returns it verbatim, so assembling it here
  // is what stops the two paths shipping subtly different shapes.
  return { range, granularity: spec.granularity, series, metrics: publicMetrics() }
}

/** Top-line counts for the admin dashboard, plus the alert queues (F3/F4).
 *  gross_paid = SUM(total_price) of paid bookings — the HOST side, before the
 *  markup; commission_paid is the platform's cut on the same population, so
 *  gross_paid + commission_paid is what guests actually handed over. */
export async function adminStats(): Promise<AdminStats> {
  const { rows } = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM users)::int AS users,
       (SELECT COUNT(*) FROM users WHERE is_host = true)::int AS hosts,
       -- users.verification_status is the source of truth (E2/E3), not the
       -- submission log — otherwise this tile disagrees with every badge the
       -- moment someone is verified without a matching id_verifications row.
       (SELECT COUNT(*) FROM users WHERE verification_status = 'verified')::int AS verified,
       (SELECT COUNT(*) FROM listings)::int AS listings,
       (SELECT COUNT(*) FROM listings WHERE is_published = true)::int AS published,
       (SELECT COUNT(*) FROM bookings)::int AS bookings,
       (SELECT COUNT(*) FROM bookings WHERE status = 'pending')::int AS pending_bookings,
       (SELECT COUNT(*) FROM bookings WHERE status = 'confirmed')::int AS confirmed_bookings,
       -- payment_status, NOT "paid_at IS NOT NULL": a refund CLEARS paid_at, so that
       -- predicate silently under-counted. Same rule as analytics-core's PAID_SQL.
       (SELECT COUNT(*) FROM bookings WHERE COALESCE(payment_status, 'unpaid') = 'paid')::int AS paid_bookings,
       (SELECT COUNT(*) FROM host_applications WHERE status = 'pending')::int AS pending_applications,
       (SELECT COUNT(*) FROM id_verifications WHERE status = 'pending')::int AS pending_verifications,
       COALESCE((SELECT SUM(total_price) FROM bookings WHERE COALESCE(payment_status, 'unpaid') = 'paid'), 0)::float8 AS gross_paid,
       -- The platform's margin. Because the commission is a MARKUP, it is the gap
       -- between what the guest was charged and the host's raw price — not a
       -- percentage of total_price, which would ignore the round-up to 10 EGP.
       -- Each booking prices at ITS OWN snapshot, so changing the rate never
       -- restates what has already been earned.
       COALESCE((SELECT SUM(${COMMISSION_AMOUNT_SQL}) FROM bookings b
                  WHERE COALESCE(b.payment_status, 'unpaid') = 'paid'), 0)::float8 AS commission_paid,
       -- Expected, not earned: live reservations with the money still outstanding.
       -- Cancelled/rejected bookings and refunded ones are excluded — that money is
       -- never arriving.
       COALESCE((SELECT SUM(${COMMISSION_AMOUNT_SQL}) FROM bookings b
                  WHERE b.status IN ('pending', 'confirmed')
                    AND COALESCE(b.payment_status, 'unpaid') NOT IN ('paid', 'refunded', 'voided')), 0)::float8 AS commission_pending,
       -- F3/F4: the queues that need someone's attention. These drive both the
       -- dashboard's alert tiles and the alert centre, so they live in the same single
       -- query rather than fanning out per poll.
       (SELECT COUNT(*) FROM bookings WHERE created_at >= date_trunc('day', now()))::int AS bookings_today,
       (SELECT COUNT(*) FROM listings WHERE COALESCE(approval_status, 'approved') = 'pending')::int AS pending_listings,
       -- Only the LATEST proof per booking counts — an old disputed proof superseded by
       -- a fresh one is not an open dispute. Mirrors adminListDisputes.
       (SELECT COUNT(*) FROM payment_proofs pp
         WHERE pp.status = 'disputed'
           AND pp.id = (SELECT id FROM payment_proofs p2 WHERE p2.booking_id = pp.booking_id
                         ORDER BY p2.submitted_at DESC LIMIT 1))::int AS disputed_payments,
       -- Transfers waiting for a first decision. Nothing counted these before, so a
       -- guest could pay and no one would ever be told.
       (SELECT COUNT(*) FROM payment_proofs pp
         WHERE pp.status = 'submitted'
           AND pp.id = (SELECT id FROM payment_proofs p2 WHERE p2.booking_id = pp.booking_id
                         ORDER BY p2.submitted_at DESC LIMIT 1))::int AS pending_payments,
       (SELECT COUNT(*) FROM resort_submissions WHERE status = 'pending')::int AS pending_resort_submissions,
       (SELECT COUNT(*) FROM reports WHERE status = 'open')::int AS open_reports,
       -- How long the oldest item in each queue has waited, so the alert centre can say
       -- "3 days" rather than just a number.
       (SELECT to_char((MIN(submitted_at)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM id_verifications WHERE status = 'pending') AS oldest_verification,
       (SELECT to_char((MIN(submitted_at)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM host_applications WHERE status = 'pending') AS oldest_application,
       (SELECT to_char((MIN(created_at)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM listings WHERE COALESCE(approval_status, 'approved') = 'pending') AS oldest_listing,
       (SELECT to_char((MIN(created_at)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM reports WHERE status = 'open') AS oldest_report,
       (SELECT to_char((MIN(submitted_at)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM payment_proofs WHERE status = 'submitted') AS oldest_payment`
  )
  // The two newest queues are read through their own helpers rather than as
  // subqueries above, ON PURPOSE: a subquery against a table that doesn't exist
  // yet fails the WHOLE statement, which would take the dashboard and the alert
  // centre down on any database where migrate-policy-violations / migrate-disputes
  // hasn't run. Each helper answers 0 in that case, so the console degrades to
  // "nothing in this queue" instead of breaking.
  const [
    flagged_users, open_disputes, pending_id_changes, stale_booking_requests,
    oldest_flag, oldest_dispute, oldest_id_change, oldest_stale_request,
  ] =
    await Promise.all([
      countFlaggedUsers(),
      countOpenDisputes(),
      countPendingIdChanges(),
      countOpenHostResponseAlerts(),
      oldestFlaggedAt(),
      oldestOpenDisputeAt(),
      oldestPendingIdChangeAt(),
      oldestOpenHostResponseAlertAt(),
    ])
  return {
    ...(rows[0] as AdminStats),
    flagged_users,
    open_disputes,
    pending_id_changes,
    stale_booking_requests,
    oldest_flag,
    oldest_dispute,
    oldest_id_change,
    oldest_stale_request,
  }
}

/**
 * Verify a reset code without consuming it. A wrong code increments the attempt
 * counter (so guessing is bounded); the row is only marked used once the password
 * has actually been changed — same ordering as HubDrives' Verify()/MarkUsed().
 */
export async function checkStaffReset(
  email: string,
  code: string,
  maxAttempts: number
): Promise<{ ok: true; id: string; staffId: string } | { ok: false; reason: 'not_found' | 'expired' | 'used' | 'locked' | 'mismatch' }> {
  const { rows } = await pool.query<{
    id: string
    staff_id: string
    code: string
    used_at: string | null
    failed_attempts: number
    expired: boolean
  }>(
    `SELECT id, staff_id, code, used_at, failed_attempts, (expires_at <= now()) AS expired
       FROM staff_password_resets
      WHERE lower(email) = lower($1)
      ORDER BY created_at DESC LIMIT 1`,
    [email]
  )
  const row = rows[0]
  if (!row) return { ok: false, reason: 'not_found' }
  if (row.used_at) return { ok: false, reason: 'used' }
  if (row.failed_attempts >= maxAttempts) return { ok: false, reason: 'locked' }
  if (row.expired) return { ok: false, reason: 'expired' }
  if (row.code !== String(code).trim()) {
    await pool.query(
      `UPDATE staff_password_resets SET failed_attempts = failed_attempts + 1 WHERE id = $1`,
      [row.id]
    )
    return { ok: false, reason: 'mismatch' }
  }
  return { ok: true, id: row.id, staffId: row.staff_id }
}

export async function createStaffAccount(input: {
  email: string
  passwordHash: string
  fullName: string
  role: 'super_admin' | 'moderator'
  createdBy: string | null
  modules: string[]
}): Promise<StaffAccount> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO staff_accounts (email, password_hash, full_name, role, created_by)
       VALUES (lower($1), $2, $3, $4, $5) RETURNING id`,
      [input.email.trim(), input.passwordHash, input.fullName.trim().slice(0, 120), input.role,
       input.createdBy && isUuid(input.createdBy) ? input.createdBy : null]
    )
    const id = rows[0].id
    if (input.role === 'moderator' && input.modules.length) {
      await client.query(
        `INSERT INTO staff_permissions (staff_id, module, granted_by)
         SELECT $1, m, $2 FROM unnest($3::text[]) AS m
         ON CONFLICT (staff_id, module) DO NOTHING`,
        [id, input.createdBy && isUuid(input.createdBy) ? input.createdBy : null, input.modules]
      )
    }
    await client.query('COMMIT')
    return (await getStaffAccount(id))!
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}

/** Invalidates any outstanding codes for the account, then issues a fresh one. */
export async function createStaffReset(input: {
  staffId: string
  email: string
  code: string
  ttlMs: number
  ip: string | null
}): Promise<void> {
  if (!isUuid(input.staffId)) throw new Error('Invalid id')
  await pool.query(
    `UPDATE staff_password_resets SET used_at = now()
      WHERE staff_id = $1 AND used_at IS NULL`,
    [input.staffId]
  )
  await pool.query(
    `INSERT INTO staff_password_resets (staff_id, email, code, expires_at, request_ip)
     VALUES ($1, lower($2), $3, now() + ($4 || ' milliseconds')::interval, $5)`,
    [input.staffId, input.email, input.code, String(input.ttlMs), input.ip]
  )
}

/**
 * Everything that happened on the site, newest first.
 *
 * There is NO activity_log table. Six of the seven kinds are derived from timestamps
 * already sitting on real rows, so this feed has full history from the day it shipped
 * rather than starting empty — and it cannot drift from the data it describes, because
 * it IS the data. `login` is the exception and has its own table.
 *
 * Each branch is date-windowed and LIMITed BEFORE the union, so every one uses its own
 * created_at index instead of sorting a whole table; the outer query only merges an
 * already-small set. Branches the filter excludes are not emitted at all.
 */
export async function getActivityFeed(
  filter: ActivityFilter,
): Promise<{ events: ActivityEvent[]; hasMore: boolean }> {
  const params: unknown[] = []
  const bind = (v: unknown) => `$${params.push(v)}`

  // One shared window; `to` widens to the whole final day.
  const from = filter.from ? bind(filter.from) : null
  const to = filter.to ? bind(filter.to) : null
  const windowFor = (col: string) => {
    const parts: string[] = [`${col} IS NOT NULL`]
    if (from) parts.push(`${col} >= ${from}::date`)
    if (to) parts.push(`${col} < (${to}::date + interval '1 day')`)
    return parts.join(' AND ')
  }
  const cap = bind(branchLimit(filter))
  const search = filter.q ? bind(`%${filter.q}%`) : null
  // Applied to the actor, whoever that is for the branch in question.
  const match = (email: string, name: string) =>
    search ? ` AND (${email} ILIKE ${search} OR COALESCE(${name}, '') ILIKE ${search})` : ''

  const branches: string[] = []

  if (wantsKind(filter, 'signup')) branches.push(`
    (SELECT 'signup' AS kind, u.created_at AS at, u.id AS actor_id, u.email AS actor_email,
            u.full_name AS actor_name, NULL::text AS subject, 'user' AS subject_type,
            u.id::text AS subject_id, NULL::float8 AS amount,
            CASE WHEN COALESCE(u.is_host, false) THEN 'host' ELSE 'guest' END AS detail
       FROM users u
      WHERE ${windowFor('u.created_at')}${match('u.email', 'u.full_name')}
      ORDER BY u.created_at DESC LIMIT ${cap})`)

  if (wantsKind(filter, 'login')) branches.push(`
    (SELECT 'login' AS kind, lg.created_at AS at, u.id AS actor_id, u.email AS actor_email,
            u.full_name AS actor_name, NULL::text AS subject, 'user' AS subject_type,
            u.id::text AS subject_id, NULL::float8 AS amount, lg.method AS detail
       FROM user_logins lg JOIN users u ON u.id = lg.user_id
      WHERE ${windowFor('lg.created_at')}${match('u.email', 'u.full_name')}
      ORDER BY lg.created_at DESC LIMIT ${cap})`)

  if (wantsKind(filter, 'listing_created')) branches.push(`
    (SELECT 'listing_created' AS kind, l.created_at AS at, u.id AS actor_id, u.email AS actor_email,
            u.full_name AS actor_name, l.title AS subject, 'listing' AS subject_type,
            l.id::text AS subject_id, l.price_per_night::float8 AS amount,
            COALESCE(l.approval_status, 'approved') AS detail
       FROM listings l LEFT JOIN users u ON u.id = l.host_id
      WHERE ${windowFor('l.created_at')}${match("COALESCE(u.email, '')", 'u.full_name')}
      ORDER BY l.created_at DESC LIMIT ${cap})`)

  if (wantsKind(filter, 'booking_created')) branches.push(`
    (SELECT 'booking_created' AS kind, b.created_at AS at, u.id AS actor_id, u.email AS actor_email,
            u.full_name AS actor_name, l.title AS subject, 'booking' AS subject_type,
            b.id::text AS subject_id, ${sqlWithCommission('b.total_price', BOOKING_RATE_SQL)}::float8 AS amount, b.status AS detail
       FROM bookings b LEFT JOIN users u ON u.id = b.user_id
                       LEFT JOIN listings l ON l.id = b.listing_id
      WHERE ${windowFor('b.created_at')}${match("COALESCE(u.email, '')", 'u.full_name')}
      ORDER BY b.created_at DESC LIMIT ${cap})`)

  if (wantsKind(filter, 'payment_submitted')) branches.push(`
    (SELECT 'payment_submitted' AS kind, pp.submitted_at AS at, u.id AS actor_id, u.email AS actor_email,
            u.full_name AS actor_name, l.title AS subject, 'booking' AS subject_type,
            b.id::text AS subject_id, COALESCE(pp.amount, ${sqlWithCommission('b.total_price', BOOKING_RATE_SQL)})::float8 AS amount,
            pp.status AS detail
       FROM payment_proofs pp JOIN bookings b ON b.id = pp.booking_id
                              LEFT JOIN users u ON u.id = b.user_id
                              LEFT JOIN listings l ON l.id = b.listing_id
      WHERE ${windowFor('pp.submitted_at')}${match("COALESCE(u.email, '')", 'u.full_name')}
      ORDER BY pp.submitted_at DESC LIMIT ${cap})`)

  // NB the paid_at trap: it is NULLed on refund. Gating on PAID_SQL means this branch
  // shows payments that are still paid, and a refund shows up as its own money event
  // rather than a payment that silently vanished.
  if (wantsKind(filter, 'payment_approved')) branches.push(`
    (SELECT 'payment_approved' AS kind, b.paid_at AS at, u.id AS actor_id, u.email AS actor_email,
            u.full_name AS actor_name, l.title AS subject, 'booking' AS subject_type,
            b.id::text AS subject_id, ${sqlWithCommission('b.total_price', BOOKING_RATE_SQL)}::float8 AS amount, b.payment_status AS detail
       FROM bookings b LEFT JOIN users u ON u.id = b.user_id
                       LEFT JOIN listings l ON l.id = b.listing_id
      WHERE ${windowFor('b.paid_at')} AND ${PAID_SQL}${match("COALESCE(u.email, '')", 'u.full_name')}
      ORDER BY b.paid_at DESC LIMIT ${cap})`)

  if (wantsKind(filter, 'booking_cancelled')) branches.push(`
    (SELECT 'booking_cancelled' AS kind, b.cancelled_at AS at, u.id AS actor_id, u.email AS actor_email,
            u.full_name AS actor_name, l.title AS subject, 'booking' AS subject_type,
            b.id::text AS subject_id, b.refund_amount::float8 AS amount,
            COALESCE(b.cancelled_by_role, 'guest') AS detail
       FROM bookings b LEFT JOIN users u ON u.id = b.user_id
                       LEFT JOIN listings l ON l.id = b.listing_id
      WHERE ${windowFor('b.cancelled_at')}${match("COALESCE(u.email, '')", 'u.full_name')}
      ORDER BY b.cancelled_at DESC LIMIT ${cap})`)

  if (branches.length === 0) return { events: [], hasMore: false }

  const dir = filter.sort === 'oldest' ? 'ASC' : 'DESC'
  // Fetch one extra row so the client knows whether a next page exists without a
  // COUNT over a seven-branch union.
  const limit = bind(filter.limit + 1)
  const offset = bind(filter.offset)
  const { rows } = await pool.query(
    `SELECT kind, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at, actor_id, actor_email,
            actor_name, subject, subject_type, subject_id, amount, detail
       FROM (${branches.join('\n    UNION ALL')}) e
      ORDER BY at ${dir}
      LIMIT ${limit} OFFSET ${offset}`,
    params,
  )
  const hasMore = rows.length > filter.limit
  return { events: rows.slice(0, filter.limit) as ActivityEvent[], hasMore }
}

/** The mobile app store links surfaced by the web "download the app" bar.
 *  Returns nulls when nothing is configured yet (or the table doesn't exist),
 *  so the public banner endpoint never errors. */
export async function getAppLinks(): Promise<AppLinks> {
  try {
    const { rows } = await pool.query(
      `SELECT key, value FROM app_settings WHERE key IN ('app_ios_url', 'app_android_url')`
    )
    const norm = (v: unknown): string | null => {
      const s = String(v ?? '').trim()
      return s || null
    }
    const map = new Map(rows.map((r) => [r.key as string, r.value as string | null]))
    return { ios: norm(map.get('app_ios_url')), android: norm(map.get('app_android_url')) }
  } catch {
    // Table not created yet → treat as "no links configured".
    return { ios: null, android: null }
  }
}

/** The distinct actions actually present, for the filter dropdown — so it offers what
 *  this deployment has really recorded rather than a hardcoded list that drifts. */
export async function getAuditActions(): Promise<string[]> {
  const { rows } = await pool.query(
    `SELECT DISTINCT action FROM staff_audit_log ORDER BY action`,
  )
  return rows.map((r) => String(r.action))
}

/**
 * The staff audit trail (F2).
 *
 * staff_audit_log has been written since the RBAC work landed but NEVER read — until
 * this, the only way to answer "who deleted that?" was psql against Neon. The table
 * itself needed no change; it needed a reader.
 *
 * `action` and `target_type` arrive pre-validated as plain slugs (parseAuditFilter)
 * and are still bound, never interpolated.
 */
export async function getAuditLog(
  filter: AuditFilter,
): Promise<{ entries: AuditEntry[]; hasMore: boolean }> {
  const where: string[] = []
  const params: unknown[] = []
  const bind = (v: unknown) => `$${params.push(v)}`

  if (filter.q) where.push(`COALESCE(staff_email, '') ILIKE ${bind(`%${filter.q}%`)}`)
  if (filter.action) where.push(`action = ${bind(filter.action)}`)
  if (filter.targetType) where.push(`target_type = ${bind(filter.targetType)}`)
  if (filter.from) where.push(`created_at >= ${bind(filter.from)}::date`)
  if (filter.to) where.push(`created_at < (${bind(filter.to)}::date + interval '1 day')`)

  const limit = bind(filter.limit + 1)
  const offset = bind(filter.offset)
  const { rows } = await pool.query(
    `SELECT id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at,
            staff_id, staff_email, action, target_type, target_id, detail, ip
       FROM staff_audit_log
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at DESC
      LIMIT ${limit} OFFSET ${offset}`,
    params,
  )
  const hasMore = rows.length > filter.limit
  return { entries: rows.slice(0, filter.limit) as AuditEntry[], hasMore }
}

/** How many listings the current rate is repricing. Shown on the admin screen so
 *  an operator sees the blast radius before they change it. (Services were
 *  removed 2026-10-20, so they are no longer counted.) */
export async function getCommissionImpact(): Promise<{ listings: number }> {
  const { rows } = await pool.query(
    `SELECT (SELECT count(*) FROM listings WHERE is_published = true)::int AS listings`
  )
  return { listings: Number(rows[0]?.listings ?? 0) }
}

/** The admin queue. Defaults to the applications still awaiting a decision;
 *  `status` accepts 'pending' | 'approved' | 'rejected' | 'all'. */
export async function getPendingHostApplications(status: string = 'pending'): Promise<HostApplication[]> {
  const filter = ['pending', 'approved', 'rejected'].includes(status) ? status : null
  const { rows } = await pool.query(
    // The linked ID submission rides along so the reviewer can open the document
    // before approving — approving an application now verifies the identity too,
    // and approving that blind would defeat the point of the check.
    `SELECT a.id, a.user_id, a.full_name, a.national_id, a.phone, a.address, a.company, a.notes, a.status,
            to_char(a.submitted_at,'YYYY-MM-DD HH24:MI') AS submitted_at,
            to_char(a.reviewed_at,'YYYY-MM-DD HH24:MI') AS reviewed_at, a.review_note,
            u.email, u.host_type,
            a.verification_id,
            (SELECT v.doc_type FROM id_verifications v WHERE v.id = a.verification_id) AS doc_type,
            (SELECT v.status   FROM id_verifications v WHERE v.id = a.verification_id) AS verification_status
       FROM host_applications a JOIN users u ON u.id = a.user_id
      WHERE ($1::text IS NULL OR a.status = $1) ORDER BY a.submitted_at ASC`,
    [filter]
  )
  return rows as HostApplication[]
}

/** The /ops verification queue. `filter` defaults to 'pending' — the work list —
 *  but a decided case can be found again and reopened. */
export async function getPendingVerifications(
  filter: VerificationFilter = 'pending',
): Promise<AdminVerificationRow[]> {
  const { rows } = await pool.query(
    `SELECT v.id, v.user_id, u.email, v.full_name, v.id_number, v.status,
            (v.image_data        IS NOT NULL AND v.image_data        <> '') AS has_front,
            (v.back_image_data   IS NOT NULL AND v.back_image_data   <> '') AS has_back,
            (v.selfie_image_data IS NOT NULL AND v.selfie_image_data <> '') AS has_selfie,
            v.source,
            to_char(v.submitted_at,'YYYY-MM-DD HH24:MI') AS submitted_at,
            to_char(v.reviewed_at, 'YYYY-MM-DD HH24:MI') AS reviewed_at,
            v.reviewed_by, v.notes
       FROM id_verifications v JOIN users u ON u.id = v.user_id
      WHERE ($1 = 'all' OR v.status = $1)
      ORDER BY v.submitted_at ASC
      LIMIT 300`,
    [filter],
  )
  return rows as AdminVerificationRow[]
}

/** Login lookup. Returns the hash and lockout state; case-insensitive on email. */
export async function getStaffByEmail(email: string): Promise<{
  id: string
  email: string
  password_hash: string
  full_name: string
  role: 'super_admin' | 'moderator'
  is_active: boolean
  failed_login_attempts: number
  locked_until: string | null
} | null> {
  const { rows } = await pool.query(
    `SELECT id, email, password_hash, full_name, role, is_active,
            failed_login_attempts, locked_until
       FROM staff_accounts WHERE lower(email) = lower($1)`,
    [email]
  )
  return rows[0] ?? null
}

/** Newest-last list for the staff screen: super admins first, then by creation. */
export async function listStaffAccounts(): Promise<StaffAccount[]> {
  const { rows } = await pool.query<StaffAccount>(
    `${STAFF_SELECT}
      GROUP BY a.id, c.email
      ORDER BY (a.role = 'super_admin') DESC, a.created_at`
  )
  return rows
}

/** Consume the code. Call only after the new password is committed. */
export async function markStaffResetUsed(id: string): Promise<void> {
  await pool.query(`UPDATE staff_password_resets SET used_at = now() WHERE id = $1`, [id])
}

/** Count a failed sign-in and lock the account once the threshold is hit.
 *  Per-account columns rather than the in-memory limiter, which dies on cold start
 *  and isn't shared across serverless instances. Returns the post-update state. */
export async function noteStaffLoginFailure(
  id: string,
  maxAttempts: number,
  lockoutMs: number
): Promise<{ attempts: number; lockedUntil: string | null }> {
  const { rows } = await pool.query<{ failed_login_attempts: number; locked_until: string | null }>(
    `UPDATE staff_accounts
        SET failed_login_attempts = failed_login_attempts + 1,
            locked_until = CASE WHEN failed_login_attempts + 1 >= $2
                                THEN now() + ($3 || ' milliseconds')::interval
                                ELSE locked_until END,
            updated_at = now()
      WHERE id = $1
      RETURNING failed_login_attempts, locked_until`,
    [id, maxAttempts, String(lockoutMs)]
  )
  return { attempts: rows[0]?.failed_login_attempts ?? 0, lockedUntil: rows[0]?.locked_until ?? null }
}

/** Clear the failure counter and stamp the successful sign-in. */
export async function noteStaffLoginSuccess(id: string): Promise<void> {
  await pool.query(
    `UPDATE staff_accounts
        SET failed_login_attempts = 0, locked_until = NULL, last_login_at = now(), updated_at = now()
      WHERE id = $1`,
    [id]
  )
}

/** Housekeeping for the daily cron — sessions and reset codes accumulate forever. */
export async function purgeStaffExpired(): Promise<{ sessions: number; resets: number; logins: number }> {
  const s = await pool.query(
    `DELETE FROM staff_sessions WHERE expires_at < now() - interval '30 days'`
  )
  const r = await pool.query(
    `DELETE FROM staff_password_resets
      WHERE created_at < now() - interval '30 days' AND (used_at IS NOT NULL OR expires_at < now())`
  )
  // user_logins carries an IP and a user agent per sign-in — real PII, and unbounded.
  // 90 days is long enough to investigate an incident and short enough that the table
  // isn't a standing liability.
  const l = await pool.query(`DELETE FROM user_logins WHERE created_at < now() - interval '90 days'`)
  return { sessions: s.rowCount ?? 0, resets: r.rowCount ?? 0, logins: l.rowCount ?? 0 }
}

/**
 * Write a document-view audit row — and THROW if it fails.
 *
 * Deliberately not `logStaffAction` (staff.ts), which swallows every error by
 * contract so an audit hiccup can't break the action being audited. That trade is
 * right for a block/unblock: losing the log is worse than losing the action. Here it
 * inverts — "log who viewed what" IS the feature, so an unlogged view is the exact
 * outcome E4 exists to prevent. No log, no bytes.
 *
 * Do not "fix" the inconsistency by routing this through logStaffAction.
 */
export async function recordDocumentView(entry: {
  staffId: string | null
  staffEmail: string | null
  targetType: 'user' | 'listing'
  targetId: string
  detail: unknown
  ip: string | null
}): Promise<void> {
  await pool.query(
    `INSERT INTO staff_audit_log (staff_id, staff_email, action, target_type, target_id, detail, ip)
     VALUES ($1, $2, 'document_viewed', $3, $4, $5::jsonb, $6)`,
    [entry.staffId, entry.staffEmail, entry.targetType, entry.targetId, JSON.stringify(entry.detail), entry.ip],
  )
}

/**
 * Admin decision on an ID submission — the one writer of a user's verified state.
 *
 * Writes BOTH tables in one transaction: `id_verifications` is the submission log,
 * `users.verification_status` is the source of truth every badge reads (mobile
 * `getUserBadges`, `host_verified` on every listing payload, and the web host
 * profile). They used to disagree — /ops wrote only the submission row, so the
 * apps' verified badges were permanently dark and `users.verified_at` was never
 * written at all.
 *
 * `action: 'pending'` reopens a decided case, clearing the review so it returns to
 * the queue. `actor` is `staff:<uuid>`, replacing the hardcoded 'admin' that
 * discarded who actually decided.
 */
export async function reviewVerification(
  verifId: string,
  action: VerificationAction,
  note: string | null,
  actor: string,
): Promise<void> {
  if (!isUuid(verifId)) throw new Error('Invalid verification')
  const status = statusForAction(action)
  const client = await pool.connect()
  let uid = ''
  let listingsHidden = 0
  let listingsRestored = 0
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      // Reopening clears the review; deciding stamps it.
      `UPDATE id_verifications
          SET status = $2,
              reviewed_at = CASE WHEN $2 = 'pending' THEN NULL ELSE now() END,
              reviewed_by = CASE WHEN $2 = 'pending' THEN NULL ELSE $4 END,
              notes = $3
        WHERE id = $1 RETURNING user_id`,
      [verifId, status, note, actor],
    )
    uid = rows[0]?.user_id ?? ''
    if (!uid) throw new Error('Verification not found')
    // Read the OLD status before overwriting it — losing verification has to take
    // the host's listings off the market, and that is only knowable by comparing.
    const prev = await client.query(
      `SELECT COALESCE(verification_status, 'unverified') AS status FROM users WHERE id = $1`,
      [uid],
    )
    const previousStatus = prev.rows[0]?.status ?? 'unverified'
    await client.query(
      `UPDATE users
          SET verification_status = $2,
              verified_at = CASE WHEN $2 = 'verified' THEN now() ELSE NULL END
        WHERE id = $1`,
      [uid, status],
    )

    // A host who is no longer verified must not keep listings in front of guests
    // — that is the whole point of the gate. Flagged with a dedicated column so
    // re-verifying restores exactly these and nothing else; sharing the account
    // block's unpublished_by_admin flag would let unblocking republish listings
    // that verification had hidden.
    if (revokesListingPrivileges(previousStatus, status)) {
      const hid = await client.query(
        `UPDATE listings SET is_published = false, unpublished_by_verification = true
          WHERE host_id = $1 AND is_published = true`,
        [uid],
      )
      listingsHidden = hid.rowCount ?? 0
    } else if (normalizeVerificationStatus(status) === 'verified') {
      // Restore only what verification hid, and only if the account is not ALSO
      // blocked — the two reasons compose, so a listing hidden for both stays
      // hidden until both clear.
      const shown = await client.query(
        `UPDATE listings SET is_published = true, unpublished_by_verification = false
          WHERE host_id = $1 AND unpublished_by_verification = true
            AND COALESCE(unpublished_by_admin, false) = false
            AND COALESCE(unpublished_by_host, false) = false`,
        [uid],
      )
      listingsRestored = shown.rowCount ?? 0
    }
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
  // Reopening is an internal correction — don't tell the user their ID "changed".
  // It can still have unpublished their listings, so that is reported separately.
  if (action === 'pending') {
    if (listingsHidden > 0) {
      await createNotification(uid, { type: 'verification', title: 'Listings paused', body: `We're re-checking your identity documents. ${listingsHidden} listing${listingsHidden === 1 ? ' is' : 's are'} paused until that's done.`, link: '/host' })
    }
    return
  }
  const verified = action === 'verify'
  // Say what happened to their listings — a host whose listings vanished with no
  // explanation will open a support ticket.
  const listingNote = verified
    ? (listingsRestored > 0
        ? ` ${listingsRestored} listing${listingsRestored === 1 ? '' : 's'} ${listingsRestored === 1 ? 'is' : 'are'} live again.`
        : '')
    : (listingsHidden > 0
        ? ` ${listingsHidden} listing${listingsHidden === 1 ? '' : 's'} ${listingsHidden === 1 ? 'has' : 'have'} been paused until you're verified.`
        : '')
  await createNotification(uid, {
      type: 'verification',
      title: verified ? 'Identity verified' : 'Identity check update',
      body: (verified
      ? 'Your ID was verified — your account is now verified and you can publish listings.'
      : (note ? `We could not verify your ID: ${note}` : 'We could not verify your ID. Please re-submit a clear photo.')
    ) + listingNote,
      link: verified ? '/host' : '/verify-id',
    })
}

/** Persist the app store links (admin only). Creates the settings table on
 *  first use so no separate migration is needed. Pass null to clear a link. */
export async function setAppLinks(ios: string | null, android: string | null): Promise<void> {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS app_settings (
       key text PRIMARY KEY, value text, updated_at timestamptz DEFAULT now()
     )`
  )
  const upsert = async (key: string, value: string | null) => {
    await pool.query(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, value]
    )
  }
  await upsert('app_ios_url', ios)
  await upsert('app_android_url', android)
}

/** Set a new password and clear any lockout. Callers must also revoke sessions. */
export async function setStaffPassword(id: string, passwordHash: string): Promise<boolean> {
  if (!isUuid(id)) return false
  const { rowCount } = await pool.query(
    `UPDATE staff_accounts
        SET password_hash = $2, password_changed_at = now(), updated_at = now(),
            failed_login_attempts = 0, locked_until = NULL
      WHERE id = $1`,
    [id, passwordHash]
  )
  return (rowCount ?? 0) > 0
}

/** The projection the /ops users list renders. Kept as a fragment so the list and
 *  the profile header agree on what a user row looks like. `u` is the users alias. */
const ADMIN_USER_COLS = `
  u.id, u.email, u.full_name, COALESCE(u.is_host, false) AS is_host,
  COALESCE(u.email_verified, false) AS email_verified,
  COALESCE(
    (SELECT v.status FROM id_verifications v
      WHERE v.user_id = u.id ORDER BY v.submitted_at DESC LIMIT 1),
    'none'
  ) AS verification_status,
  u.provider,
  u.push_platform,
  (u.fcm_token IS NOT NULL OR EXISTS (SELECT 1 FROM device_tokens dt WHERE dt.user_id = u.id)) AS has_push,
  (SELECT string_agg(DISTINCT dt.platform, ', ') FROM device_tokens dt WHERE dt.user_id = u.id) AS device_platforms,
  (SELECT COUNT(*) FROM device_tokens dt WHERE dt.user_id = u.id)::int AS device_count,
  to_char(u.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
  (SELECT COUNT(*) FROM listings l WHERE l.host_id = u.id)::int AS listing_count,
  (SELECT COUNT(*) FROM bookings b WHERE b.user_id = u.id)::int AS booking_count,
  COALESCE(u.account_status, 'active') AS account_status,
  u.status_reason,
  to_char(u.status_changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS status_changed_at,
  u.status_changed_by
`
export interface ActivityEvent {
  kind: string
  at: string
  actor_id: string | null
  actor_email: string | null
  actor_name: string | null
  /** What the event was about — a listing title, a reservation code, an amount. */
  subject: string | null
  subject_type: string | null
  subject_id: string | null
  /** Money, where the event has any. */
  amount: number | null
  detail: string | null
}

export interface AdminBookingRow {
  id: string
  /** NULL until the booking is confirmed (see genReservationCode). */
  reservation_code: string | null
  status: string
  payment_status: string
  /** Commission-inclusive — what the guest owes. */
  total_price: number
  /** The host's raw share of it. */
  host_payout: number
  /** The platform's cut: total_price − host_payout, at this booking's own rate. */
  commission: number
  /** The rate this booking was taken at, as a fraction. Snapshot, not the live rate. */
  commission_rate: number
  currency: string
  check_in: string
  check_out: string
  guest_name: string | null
  guest_email: string | null
  guest_id: string | null
  /** Masked by the route before it is sent — see guest-identity-core.ts. */
  guest_phone: string | null
  guest_verification_status: string
  listing_title: string | null
  created_at: string
}

export interface AdminListingRow {
  id: string
  title: string
  location: string | null
  region: string | null
  /** The three fields the pin badge is derived from — see listing-geo-policy.ts.
   *  Nothing about the mismatch is stored: the console recomputes it per row, so
   *  a host who fixes their pin clears the badge on the next load. */
  country: string | null
  lat: number | null
  lng: number | null
  /** Set when the host picked from the catalog. */
  resort_id: string | null
  /** Set when the host typed their own via "Other" — this is what needs review
   *  before the listing is approved. Never set at the same time as resort_id. */
  resort_name: string | null
  /** Display name, whichever column it came from. */
  resort: string | null
  currency: string
  /** Commission-inclusive — what a guest is quoted. */
  price_per_night: number
  /** The host's raw price, before the platform commission. */
  host_price_per_night: number
  is_published: boolean
  /** The host took this listing down themselves. Staff cannot put it back —
   *  adminSetListingPublished refuses — so the console shows "Hidden by host"
   *  in place of the Show button. */
  unpublished_by_host: boolean
  approval_status: string
  host_id: string | null
  host_name: string | null
  created_at: string
  booking_count: number
  image: string | null
  /** Total photos on the listing — the /ops viewer fetches them on demand. */
  image_count: number
  /** True when the host attached a proof-of-ownership document. The document ITSELF
   *  is no longer shipped here — it comes one at a time from the audited
   *  /api/local/admin/documents/ownership/:id, which needs the `documents` module
   *  and records who opened it. This payload used to carry the inline base64 for
   *  every pending listing, to anyone holding `listings`, with no record at all. */
  has_ownership_doc: boolean
}

export interface AdminPendingBookingRow {
  id: string
  reservation_code: string | null
  status: string
  payment_status: string
  total_price: number
  currency: string
  check_in: string
  check_out: string
  guests: number
  guest_name: string | null
  guest_email: string | null
  listing_title: string | null
  listing_location: string | null
  host_name: string | null
  host_email: string | null
  host_id: string | null
  image: string | null
  created_at: string
}

export interface AdminReport {
  id: string
  reporter_id: string | null
  reporter_name: string | null
  reporter_email: string | null
  target_type: string
  target_id: string
  /** Who or what was reported, resolved to something readable. */
  target_label: string | null
  reason: string | null
  details: string | null
  status: string
  created_at: string
  resolved_at: string | null
}

export interface AdminStats {
  users: number
  hosts: number
  verified: number
  listings: number
  published: number
  bookings: number
  pending_bookings: number
  confirmed_bookings: number
  paid_bookings: number
  pending_applications: number
  pending_verifications: number
  /** Requests to change an account's ID number, awaiting a decision. */
  pending_id_changes: number
  gross_paid: number
  /** The platform's cut — guest price minus the host's raw price — summed over
   *  bookings that were actually collected. Refunded rows drop out with PAID_SQL. */
  commission_paid: number
  /** The same cut on bookings still expected to be collected: live reservations
   *  that have not been paid yet. Expected, not earned. */
  commission_pending: number
  /** F3/F4 — the "needs attention" counts behind the alert tiles and the alert centre. */
  bookings_today: number
  pending_listings: number
  disputed_payments: number
  /** Transfer screenshots waiting for an accept/reject. */
  pending_payments: number
  pending_resort_submissions: number
  open_reports: number
  /** Users with unreviewed content-guard blocks (F5) — the Moderation queue. */
  flagged_users: number
  /** Guest disputes still open or in review — the Disputes queue. */
  open_disputes: number
  /** Booking requests unanswered 24h+ with an open alert — /ops → Host response. */
  stale_booking_requests: number
  oldest_stale_request: string | null
  /** When the oldest item in each queue arrived, so an alert can show how long it has waited. */
  oldest_verification: string | null
  oldest_id_change: string | null
  oldest_application: string | null
  oldest_listing: string | null
  oldest_report: string | null
  oldest_payment: string | null
  oldest_flag: string | null
  oldest_dispute: string | null
}

export interface AdminThreadMessage {
  id: string
  sender_id: string
  sender_name: string | null
  body: string
  created_at: string
}

export interface AdminUserBooking {
  id: string
  reservation_code: string | null
  listing_id: string | null
  listing_title: string | null
  status: string
  payment_status: string
  total_price: number
  currency: string
  check_in: string
  check_out: string
  created_at: string
}

export interface AdminUserConversation {
  id: string
  listing_id: string | null
  listing_title: string | null
  counterparty_id: string | null
  counterparty_name: string | null
  counterparty_email: string | null
  message_count: number
  last_message_at: string | null
  /** Which side of the thread this user is on. */
  viewer_role: 'guest' | 'host'
}

export interface AdminUserDetail {
  user: AdminUserRow & {
    phone: string | null
    country: string | null
    bio: string | null
    avatar_url: string | null
    role: string | null
    host_type: string | null
    company: string | null
    referral_code: string | null
  }
  listings: AdminUserListing[]
  bookings: AdminUserBooking[]
  payments: AdminUserPayment[]
  conversations: AdminUserConversation[]
  documents: AdminUserDocument[]
  stats: {
    gross_paid: number
    nights_booked: number
    /** Booking-scoped mobile messages. Those threads have a different shape from
     *  the web `conversations` above, so they're counted rather than merged. */
    mobile_message_count: number
    report_count: number
  }
}

export interface AdminUserDocument {
  kind: 'id_verification' | 'host_application'
  id: string
  status: string
  submitted_at: string | null
  reviewed_at: string | null
  notes: string | null
  /** Whether a document image is on file. The image itself is NOT returned — it's
   *  reviewed on the Verifications screen, and a profile shouldn't ship megabytes
   *  of inline base64 (or that much PII) on every open. */
  has_document: boolean
}

export interface AdminUserListing {
  id: string
  title: string
  is_published: boolean
  approval_status: string
  /** True when a block/removal took this listing down — so /ops can say WHY it's
   *  hidden rather than leaving the operator guessing. */
  unpublished_by_admin: boolean
  /** True when the HOST took it down themselves. Staff cannot undo this one —
   *  the write layer refuses — so the console shows it instead of a Show button. */
  unpublished_by_host: boolean
  price_per_night: number
  currency: string
  created_at: string
  booking_count: number
}

export interface AdminUserPayment {
  id: string
  booking_id: string
  reservation_code: string | null
  listing_title: string | null
  amount: number
  status: string
  submitted_at: string | null
  reviewed_at: string | null
  reject_reason: string | null
}

export interface AdminUserRow {
  id: string
  email: string
  full_name: string | null
  is_host: boolean
  email_verified: boolean
  verification_status: string
  provider: string
  push_platform: string | null
  has_push: boolean
  device_platforms: string | null
  device_count: number
  created_at: string
  listing_count: number
  booking_count: number
  /** D3/D4 lifecycle — 'active' | 'blocked' | 'removed'. */
  account_status: string
  status_reason: string | null
  status_changed_at: string | null
  /** Free-text actor, `staff:<uuid>`. */
  status_changed_by: string | null
}

export interface AdminVerificationRow {
  id: string
  user_id: string
  email: string
  full_name: string | null
  id_number: string | null
  status: string
  /** Which documents are on file. The BYTES are deliberately absent — they come
   *  from the audited /api/local/admin/documents endpoint, one explicit request at
   *  a time. This queue used to ship every pending submission's three base64 photos
   *  to anyone who opened the tab, with no record of who saw them. */
  has_front: boolean
  has_back: boolean
  has_selfie: boolean
  /** Where it was filed — 'manual' | 'host_application' | 'signup' (null on old rows). */
  source: string | null
  submitted_at: string
  reviewed_at: string | null
  reviewed_by: string | null
  notes: string | null
}

export interface AppLinks {
  ios: string | null
  android: string | null
}

export interface AuditEntry {
  id: string
  at: string
  staff_id: string | null
  staff_email: string | null
  action: string
  target_type: string | null
  target_id: string | null
  detail: unknown
  ip: string | null
}

const BOOKING_STATUSES = ['pending', 'confirmed', 'completed', 'rejected', 'cancelled'] as const

/** Admin drives a reservation's lifecycle (pending → confirmed → completed, or
 *  rejected/cancelled). Issues the reservation code on confirm/complete. */

/** Guest price − host's raw price, for one booking. See bookingCommissionSql(). */
const COMMISSION_AMOUNT_SQL = bookingCommissionSql()

// bookings.total_price stores the host's RAW stay total. This projection exposes
// only the COMMISSION-INCLUSIVE figure, because a booking response is read by the
// guest and the raw price would hand them the platform's margin. A host's payout
// is added explicitly by the host-only readers (see getHostBookings).

/** All open payment disputes (latest proof still 'disputed'), for the admin queue. */
export interface PendingProofRow {
  booking_id: string
  reservation_code: string | null
  title: string | null
  guest_id: string
  guest_name: string | null
  guest_email: string | null
  host_id: string | null
  total_price: number
  amount: number
  method: string | null
  submitted_at: string
  check_in: string
  check_out: string
  /** 'cancelled' when the stay was called off while the transfer was under review. */
  booking_status: string
}

const STAFF_SELECT = `
  SELECT a.id, a.email, a.full_name, a.role, a.is_active, a.last_login_at,
         a.locked_until, a.failed_login_attempts, a.created_at,
         c.email AS created_by_email,
         COALESCE(array_agg(DISTINCT p.module) FILTER (WHERE p.module IS NOT NULL), '{}') AS modules,
         (SELECT count(*)::int FROM staff_sessions s
           WHERE s.staff_id = a.id AND s.revoked_at IS NULL AND s.expires_at > now()) AS active_sessions
    FROM staff_accounts a
    LEFT JOIN staff_accounts c ON c.id = a.created_by
    LEFT JOIN staff_permissions p ON p.staff_id = a.id`
export type StaffAccount = {
  id: string
  email: string
  full_name: string
  role: 'super_admin' | 'moderator'
  is_active: boolean
  last_login_at: string | null
  locked_until: string | null
  failed_login_attempts: number
  created_at: string
  created_by_email: string | null
  modules: string[]
  active_sessions: number
}

/** Thread metadata for the /ops profile — who with, which listing, how many
 *  messages, last activity. Message BODIES are deliberately absent: reading them
 *  goes through adminReadConversation, which the route audits. */
export async function adminListUserConversations(userId: string): Promise<AdminUserConversation[]> {
  if (!isUuid(userId)) return []
  const { rows } = await pool.query(
    `SELECT c.id, c.listing_id, l.title AS listing_title,
            CASE WHEN c.guest_id = $1 THEN c.host_id ELSE c.guest_id END AS counterparty_id,
            CASE WHEN c.guest_id = $1 THEN hu.full_name ELSE gu.full_name END AS counterparty_name,
            CASE WHEN c.guest_id = $1 THEN hu.email ELSE gu.email END AS counterparty_email,
            (SELECT COUNT(*) FROM chat_messages m WHERE m.conversation_id = c.id)::int AS message_count,
            to_char(c.last_message_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_message_at,
            CASE WHEN c.host_id = $1 THEN 'host' ELSE 'guest' END AS viewer_role
       FROM conversations c
       LEFT JOIN listings l ON l.id = c.listing_id
       LEFT JOIN users gu ON gu.id = c.guest_id
       LEFT JOIN users hu ON hu.id = c.host_id
      WHERE c.guest_id = $1 OR c.host_id = $1
      ORDER BY c.last_message_at DESC NULLS LAST
      LIMIT 200`,
    [userId],
  )
  return rows as AdminUserConversation[]
}

export async function getStaffAccount(id: string): Promise<StaffAccount | null> {
  if (!isUuid(id)) return null
  const { rows } = await pool.query<StaffAccount>(
    `${STAFF_SELECT} WHERE a.id = $1 GROUP BY a.id, c.email`,
    [id]
  )
  return rows[0] ?? null
}

// ---- /ops + wishlists, ported from quickin-frontend 21 Aug 2026 ----

/** Partial update of the editable profile fields. Role is intentionally included so
 *  a super admin can promote/demote, but callers must run the last-super-admin guard. */
export async function updateStaffAccount(
  id: string,
  fields: { fullName?: string; role?: 'super_admin' | 'moderator'; isActive?: boolean }
): Promise<StaffAccount | null> {
  if (!isUuid(id)) return null
  const { rowCount } = await pool.query(
    `UPDATE staff_accounts
        SET full_name = COALESCE($2, full_name),
            role      = COALESCE($3, role),
            is_active = COALESCE($4, is_active),
            updated_at = now()
      WHERE id = $1`,
    [id, fields.fullName?.trim().slice(0, 120) ?? null, fields.role ?? null,
     fields.isActive === undefined ? null : fields.isActive]
  )
  if (!rowCount) return null
  return getStaffAccount(id)
}

/** Replace a moderator's module set wholesale (the checkbox grid posts the full list).
 *  Takes effect on the moderator's next request — no re-login needed, since
 *  getStaffFromRequest re-reads permissions every time. */
export async function setStaffModules(id: string, modules: string[], grantedBy: string | null): Promise<void> {
  if (!isUuid(id)) throw new Error('Invalid id')
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`DELETE FROM staff_permissions WHERE staff_id = $1 AND NOT (module = ANY($2::text[]))`, [id, modules])
    if (modules.length) {
      await client.query(
        `INSERT INTO staff_permissions (staff_id, module, granted_by)
         SELECT $1, m, $2 FROM unnest($3::text[]) AS m
         ON CONFLICT (staff_id, module) DO NOTHING`,
        [id, grantedBy && isUuid(grantedBy) ? grantedBy : null, modules]
      )
    }
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}

export async function deleteStaffAccount(id: string): Promise<boolean> {
  if (!isUuid(id)) return false
  const { rowCount } = await pool.query(`DELETE FROM staff_accounts WHERE id = $1`, [id])
  return (rowCount ?? 0) > 0
}

/** How many super admins could still sign in — the last-one-standing guard. */
export async function countActiveSuperAdmins(excludeId?: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM staff_accounts
      WHERE role = 'super_admin' AND is_active AND ($1::uuid IS NULL OR id <> $1::uuid)`,
    [excludeId ?? null]
  )
  return rows[0]?.n ?? 0
}

/** The user's saved listings (same row shape as getListings, incl. a primary image_url). */
export async function getWishlistListings(userId: string): Promise<Listing[]> {
  if (!isUuid(userId)) return []
  // $2/$3: the card's "From" window — the next 12 months (no dates here).
  const win = fromPriceWindow(cairoToday(Date.now()))
  const { rows } = await pool.query(
    `SELECT ${LISTING_COLS}, ${FROM_PRICE_COL},
            (SELECT url FROM listing_images li WHERE li.listing_id = l.id ORDER BY li."order" LIMIT 1) AS image_url
       FROM saved_listings w JOIN listings l ON l.id = w.listing_id
       ${fromPriceLateral(2, 3)}
      WHERE w.user_id = $1
      ORDER BY w.created_at DESC`,
    [userId, win.start, win.end]
  )
  return rows as Listing[]
}

/** Toggle a listing in the user's wishlist. Insert → {saved:true}; existing → delete → {saved:false}. */
export async function toggleWishlist(userId: string, listingId: string): Promise<{ saved: boolean }> {
  if (!isUuid(userId) || !isUuid(listingId)) throw new Error('Invalid id')
  const del = await pool.query(
    `DELETE FROM saved_listings WHERE user_id = $1 AND listing_id = $2`,
    [userId, listingId]
  )
  if (del.rowCount && del.rowCount > 0) return { saved: false }
  await pool.query(
    `INSERT INTO saved_listings (user_id, listing_id) VALUES ($1, $2)
     ON CONFLICT (user_id, listing_id) DO NOTHING`,
    [userId, listingId]
  )
  return { saved: true }
}