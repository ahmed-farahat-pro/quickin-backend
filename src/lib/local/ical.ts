// iCal calendar sync — the database half. A host connects other sites' calendars
// (Airbnb, Booking.com, …) and those nights close here; our export link closes ours
// there. Parsing and URL rules: ical-core.ts. README → Calendar sync (iCal).
//
// Imported nights live in listing_external_blocks, never in listing_blocked_dates:
// the calendar editor rewrites and merges those rows, which would lose track of which
// feed a night came from and leave it closed after the other site reopened it.
import { createHash, randomBytes } from 'node:crypto'
import { pool } from './pool'
import { holdsDatesSql } from './availability-core'
import { cairoToday } from './from-price-core'
import {
  IcalError, buildIcal, feedName, normalizeFeedUrl, ownUidSuffix, parseIcal,
} from './ical-core'
import type { ExportSpan, IcalErrorCode, ParsedFeed } from './ical-core'
import { fetchFeed } from './ical-fetch'

export const MAX_FEEDS_PER_LISTING = 10
const FETCH_TIMEOUT_MS = 10_000
const MINUTE = 60_000

export interface IcalFeed {
  id: string
  name: string
  /** Host name only. The full link is a secret of the other site's. */
  site: string
  last_synced_at: string | null
  last_error: IcalErrorCode | null
  /** Upcoming spans this feed currently closes. */
  blocks: number
}

export interface IcalSettings {
  /** Path of the export link; the route adds the origin. */
  export_path: string
  feeds: IcalFeed[]
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

async function ownsListing(listingId: string, hostId: string): Promise<boolean> {
  if (!UUID.test(listingId) || !UUID.test(hostId)) return false
  const { rowCount } = await pool.query(
    `SELECT 1 FROM listings WHERE id = $1 AND host_id = $2`, [listingId, hostId]
  )
  return (rowCount ?? 0) > 0
}

const newToken = () => randomBytes(24).toString('base64url')

/** The export link and connected calendars, or null when it is not their listing. */
export async function getIcalSettings(listingId: string, hostId: string): Promise<IcalSettings | null> {
  if (!(await ownsListing(listingId, hostId))) return null
  // DO UPDATE rather than DO NOTHING so the existing row comes back.
  const { rows: tokens } = await pool.query(
    `INSERT INTO listing_ical_exports (listing_id, token) VALUES ($1, $2)
     ON CONFLICT (listing_id) DO UPDATE SET token = listing_ical_exports.token
     RETURNING token`,
    [listingId, newToken()]
  )
  const { rows } = await pool.query(
    `SELECT f.id::text AS id, f.name, f.url, f.last_synced_at, f.last_error,
            (SELECT count(*)::int FROM listing_external_blocks x
              WHERE x.feed_id = f.id AND x.end_date > $2::date) AS blocks
       FROM listing_ical_feeds f WHERE f.listing_id = $1 ORDER BY f.created_at, f.id`,
    [listingId, cairoToday(Date.now())]
  )
  return {
    export_path: `/api/ical/${tokens[0].token}.ics`,
    feeds: rows.map(({ url, last_synced_at, ...f }) => ({
      ...f,
      site: new URL(url).hostname,
      last_synced_at: last_synced_at ? new Date(last_synced_at).toISOString() : null,
    })),
  }
}

/** Replace the export link. The old one stops working at once. */
export async function resetIcalExport(listingId: string, hostId: string): Promise<boolean> {
  if (!(await ownsListing(listingId, hostId))) return false
  await pool.query(
    `INSERT INTO listing_ical_exports (listing_id, token) VALUES ($1, $2)
     ON CONFLICT (listing_id) DO UPDATE SET token = EXCLUDED.token`,
    [listingId, newToken()]
  )
  return true
}

/** The .ics document behind an export token, or null for an unknown token. */
export async function exportIcal(token: string): Promise<string | null> {
  const { rows: found } = await pool.query(
    `SELECT listing_id::text AS listing_id FROM listing_ical_exports WHERE token = $1`, [token]
  )
  if (!found[0]) return null
  const listingId = found[0].listing_id as string
  // Imported nights are left out: sending one site's dates on to another lets two
  // calendars keep a cancelled stay alive between them.
  const { rows } = await pool.query(
    `SELECT id::text AS id, to_char(check_in, 'YYYY-MM-DD') AS start,
            to_char(check_out, 'YYYY-MM-DD') AS "end", 'booked' AS kind
       FROM bookings
      WHERE listing_id = $1 AND ${holdsDatesSql('')} AND check_out > $2::date
     UNION ALL
     SELECT id::text, to_char(start_date, 'YYYY-MM-DD'), to_char(end_date, 'YYYY-MM-DD'), 'blocked'
       FROM listing_blocked_dates
      WHERE listing_id = $1 AND end_date > $2::date
      ORDER BY start`,
    [listingId, cairoToday(Date.now())]
  )
  const spans: ExportSpan[] = rows.map((r) => ({
    // Hashed: a booking id should not travel to other sites.
    uid: createHash('sha256').update(`${r.kind}:${r.id}`).digest('hex').slice(0, 16) + ownUidSuffix(listingId),
    start: r.start, end: r.end, kind: r.kind,
  }))
  return buildIcal(spans, new Date())
}

async function readFeed(listingId: string, url: string, timeoutMs: number): Promise<ParsedFeed> {
  const text = await fetchFeed(url, timeoutMs)
  return parseIcal(text, { today: cairoToday(Date.now()), ownUidSuffix: ownUidSuffix(listingId) })
}

/**
 * Make our copy match a feed we just read. The feed row is locked, so two syncs of one
 * feed serialise and a feed removed mid-download is not resurrected.
 *
 * When some events could not be read, nothing is removed: we cannot tell "gone" from
 * "unreadable", and wrongly reopening a sold night costs far more than a late one.
 */
async function storeFeed(feedId: string, parsed: ParsedFeed): Promise<void> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT listing_id FROM listing_ical_feeds WHERE id = $1 FOR UPDATE`, [feedId]
    )
    if (rows[0]) {
      if (parsed.warning !== 'partial') {
        await client.query(`DELETE FROM listing_external_blocks WHERE feed_id = $1`, [feedId])
      }
      await client.query(
        `INSERT INTO listing_external_blocks (feed_id, listing_id, uid, start_date, end_date)
         SELECT $1, $2, u.uid, u.s, u.e
           FROM unnest($3::text[], $4::date[], $5::date[]) AS u(uid, s, e)
         ON CONFLICT DO NOTHING`,
        [feedId, rows[0].listing_id, parsed.spans.map((s) => s.uid), parsed.spans.map((s) => s.start), parsed.spans.map((s) => s.end)]
      )
      await client.query(
        `UPDATE listing_ical_feeds SET last_synced_at = now(), last_attempt_at = now(), last_error = $2 WHERE id = $1`,
        [feedId, parsed.warning]
      )
    }
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

/** Connect a calendar. It is read BEFORE it is saved, so a wrong link is refused while
 *  the host is still looking at it. False when it is not their listing. */
export async function addIcalFeed(listingId: string, hostId: string, rawUrl: unknown, rawName: unknown): Promise<boolean> {
  if (!(await ownsListing(listingId, hostId))) return false
  const url = normalizeFeedUrl(rawUrl)
  const { rows: existing } = await pool.query(
    `SELECT url FROM listing_ical_feeds WHERE listing_id = $1`, [listingId]
  )
  if (existing.some((f) => f.url === url)) throw new IcalError('duplicate')
  if (existing.length >= MAX_FEEDS_PER_LISTING) throw new IcalError('too_many')
  const parsed = await readFeed(listingId, url, FETCH_TIMEOUT_MS)
  const { rows } = await pool.query(
    `INSERT INTO listing_ical_feeds (listing_id, name, url, last_attempt_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (listing_id, url) DO NOTHING RETURNING id::text AS id`,
    [listingId, feedName(rawName, url), url]
  )
  if (!rows[0]) throw new IcalError('duplicate')
  await storeFeed(rows[0].id, parsed)
  return true
}

/** Disconnect a calendar and reopen the nights only it was closing. */
export async function removeIcalFeed(listingId: string, hostId: string, feedId: string): Promise<boolean> {
  if (!UUID.test(feedId) || !(await ownsListing(listingId, hostId))) return false
  const { rowCount } = await pool.query(
    `DELETE FROM listing_ical_feeds WHERE id = $1 AND listing_id = $2`, [feedId, listingId]
  )
  return (rowCount ?? 0) > 0
}

interface FeedRow { id: string; listing_id: string; url: string }

/** Refresh one feed. A failure is recorded and the nights we already hold stay closed. */
async function refresh(feed: FeedRow, maxAgeMs: number, timeoutMs: number): Promise<'synced' | 'failed' | 'fresh'> {
  // Claimed in one statement, so a burst of visitors causes one download, not many.
  const { rowCount } = await pool.query(
    `UPDATE listing_ical_feeds SET last_attempt_at = now()
      WHERE id = $1 AND (last_attempt_at IS NULL OR last_attempt_at < now() - $2 * interval '1 millisecond')`,
    [feed.id, maxAgeMs]
  )
  if (!rowCount) return 'fresh'
  try {
    await storeFeed(feed.id, await readFeed(feed.listing_id, feed.url, timeoutMs))
    return 'synced'
  } catch (err) {
    if (!(err instanceof IcalError)) throw err
    await pool.query(`UPDATE listing_ical_feeds SET last_error = $2 WHERE id = $1`, [feed.id, err.code])
    return 'failed'
  }
}

/** How stale a feed may be before each kind of caller refreshes it. */
export const FEED_AGE = {
  /** A host pressing "Sync now", or about to accept a guest. */
  decision: MINUTE / 2,
  /** A guest sending a request. */
  request: 5 * MINUTE,
  /** Someone looking at the listing's calendar. */
  view: 15 * MINUTE,
} as const

/**
 * Bring one listing's calendars up to date. NEVER throws: a sync that fails must not
 * stop a booking, which then relies on the nights we last knew about.
 */
export async function syncListingFeeds(listingId: string, maxAgeMs: number, timeoutMs = FETCH_TIMEOUT_MS): Promise<void> {
  if (!UUID.test(listingId)) return
  try {
    const { rows } = await pool.query(
      `SELECT id::text AS id, listing_id::text AS listing_id, url FROM listing_ical_feeds
        WHERE listing_id = $1 AND (last_attempt_at IS NULL OR last_attempt_at < now() - $2 * interval '1 millisecond')`,
      [listingId, maxAgeMs]
    )
    await Promise.all(rows.map((f) => refresh(f as FeedRow, maxAgeMs, timeoutMs)))
  } catch (err) {
    console.error('ical sync failed for listing', listingId, err)
  }
}

/** Refresh the listing behind a booking the host is about to accept. */
export async function syncBookingFeeds(bookingId: string, hostId: string): Promise<void> {
  if (!UUID.test(bookingId) || !UUID.test(hostId)) return
  const { rows } = await pool.query(
    `SELECT b.listing_id::text AS listing_id FROM bookings b JOIN listings l ON l.id = b.listing_id
      WHERE b.id = $1 AND l.host_id = $2 AND b.status = 'pending'`,
    [bookingId, hostId]
  )
  if (rows[0]) await syncListingFeeds(rows[0].listing_id, FEED_AGE.decision, 6_000)
}

/** The scheduled sweep: oldest first, a few at a time, stopping before the function's
 *  own time limit. Whatever is left is first in line next time. */
export async function syncAllFeeds(budgetMs: number): Promise<{ synced: number; failed: number; remaining: number }> {
  const deadline = Date.now() + budgetMs
  const { rows } = await pool.query(
    `SELECT id::text AS id, listing_id::text AS listing_id, url FROM listing_ical_feeds
      WHERE last_attempt_at IS NULL OR last_attempt_at < now() - $1 * interval '1 millisecond'
      ORDER BY last_attempt_at NULLS FIRST LIMIT 1000`,
    [FEED_AGE.request]
  )
  const queue = rows as FeedRow[]
  const result = { synced: 0, failed: 0, remaining: 0 }
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (queue.length > 0 && Date.now() < deadline) {
        const feed = queue.shift() as FeedRow
        try {
          const outcome = await refresh(feed, FEED_AGE.request, FETCH_TIMEOUT_MS)
          if (outcome !== 'fresh') result[outcome]++
        } catch (err) {
          console.error('ical sync failed for feed', feed.id, err)
          result.failed++
        }
      }
    })
  )
  result.remaining = queue.length
  return result
}
