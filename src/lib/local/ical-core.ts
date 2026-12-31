// iCal calendar sync — the pure half: what our export looks like, how someone else's
// feed is read, and which URLs we are willing to fetch.
//
// No database, no network and no relative imports, so `node --test` can load it
// directly. ical.ts imports this; never the reverse. See README → Calendar sync (iCal).
//
// Every range here is half-open [start, end), like bookings and
// listing_blocked_dates. iCal agrees: an all-day event's DTEND is exclusive, so a
// checkout date maps straight onto it and no off-by-one is needed in either direction.
import { BlockList, isIP } from 'node:net'

export type IcalErrorCode =
  | 'bad_url'
  | 'unreachable'
  | 'timeout'
  | 'too_large'
  | 'not_calendar'
  | 'partial'
  | 'recurring'
  | 'duplicate'
  | 'too_many'

const MESSAGES: Record<IcalErrorCode, string> = {
  bad_url: 'Enter the full calendar link, starting with https://',
  unreachable: 'We could not open that calendar link. Copy it again from the other site.',
  timeout: 'The other site took too long to answer. Please try again.',
  too_large: 'That calendar is too large to import.',
  not_calendar: 'That link is not a calendar. Look for an "Export calendar" or iCal link.',
  partial: 'Some events in that calendar could not be read.',
  recurring: 'That calendar has repeating events. Only the first date of each was imported.',
  duplicate: 'That calendar is already connected to this listing.',
  too_many: 'This listing already has the maximum number of connected calendars.',
}

export function icalMessage(code: IcalErrorCode): string {
  return MESSAGES[code]
}

/** Carries a code the clients translate; `message` is the English fallback. */
export class IcalError extends Error {
  code: IcalErrorCode
  constructor(code: IcalErrorCode) {
    super(MESSAGES[code])
    this.name = 'IcalError'
    this.code = code
  }
}

// ---- Which URLs we will fetch ------------------------------------------------
// A host types this address and OUR server opens it, so it must never be able to
// reach anything the public internet can't.

const MAX_URL_LENGTH = 2000

/** Validate and normalise a pasted feed link. `webcal://` is what "subscribe" links
 *  use; it is https by another name. Throws IcalError('bad_url'). */
export function normalizeFeedUrl(raw: unknown): string {
  const text = String(raw ?? '').trim().replace(/^webcals?:\/\//i, 'https://')
  if (!text || text.length > MAX_URL_LENGTH) throw new IcalError('bad_url')
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new IcalError('bad_url')
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (
    url.protocol !== 'https:' || url.port !== '' || url.username || url.password ||
    // A real calendar provider has a name. Refusing literals also closes a gap: Node
    // skips the DNS lookup hook (where addresses are checked) for an IP literal.
    isIP(host) !== 0 || !host.includes('.') || /\.(local|localhost|internal)\.?$/i.test(host)
  ) {
    throw new IcalError('bad_url')
  }
  url.hash = ''
  return url.toString()
}

const PRIVATE_V4 = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) PRIVATE_V4.addSubnet(net, bits, 'ipv4')

const GLOBAL_V6 = new BlockList()
GLOBAL_V6.addSubnet('2000::', 3, 'ipv6')
const SPECIAL_V6 = new BlockList()
// Teredo, documentation and 6to4 — the last can smuggle a private IPv4 address.
for (const [net, bits] of [['2001::', 32], ['2001:db8::', 32], ['2002::', 16]] as const) {
  SPECIAL_V6.addSubnet(net, bits, 'ipv6')
}

/** Is this resolved address on the public internet? IPv6 is allow-listed to global
 *  unicast, which also rejects ::1, link-local, ULA and IPv4-mapped forms. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return !PRIVATE_V4.check(address, 'ipv4')
  if (family === 6) return GLOBAL_V6.check(address, 'ipv6') && !SPECIAL_V6.check(address, 'ipv6')
  return false
}

const KNOWN_SITES: [RegExp, string][] = [
  [/(^|\.)airbnb\./i, 'Airbnb'],
  [/(^|\.)booking\.com$/i, 'Booking.com'],
  [/(^|\.)(vrbo|homeaway)\./i, 'Vrbo'],
  [/(^|\.)expedia\./i, 'Expedia'],
  [/(^|\.)google\.com$/i, 'Google Calendar'],
]

/** The host's own label, or the site's name when they gave none. */
export function feedName(raw: unknown, url: string): string {
  const typed = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
  if (typed) return typed
  const host = new URL(url).hostname
  return KNOWN_SITES.find(([re]) => re.test(host))?.[1] ?? host.replace(/^www\./, '').slice(0, 40)
}

// ---- Reading a feed ----------------------------------------------------------

export interface FeedSpan {
  uid: string
  start: string
  end: string
}

export interface ParsedFeed {
  spans: FeedSpan[]
  /** Set when the feed was usable but not completely understood. */
  warning: 'partial' | 'recurring' | null
}

export const MAX_FEED_EVENTS = 5000
const DAY_MS = 86_400_000

function shiftDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

function cairoDate(instant: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(instant)
}

/**
 * An iCal date or date-time as a calendar day. A UTC instant is read on Cairo's
 * clock, where the listings are; a local or TZID time already IS the wall-clock day.
 */
function toDay(value: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/i.exec(value.trim())
  if (!m) return null
  const day = `${m[1]}-${m[2]}-${m[3]}`
  const midnight = new Date(`${day}T00:00:00Z`)
  if (Number.isNaN(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day) return null
  if (!m[7]) return day
  const instant = new Date(`${day}T${m[4]}:${m[5]}:${m[6]}Z`)
  return Number.isNaN(instant.getTime()) ? null : cairoDate(instant)
}

/** DURATION as whole days, rounded up. Used only when an event has no DTEND. */
function durationDays(value: string): number | null {
  const m = /^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(value.trim())
  if (!m) return null
  const [w, d, h, min, s] = m.slice(1).map((n) => Number(n ?? 0))
  return Math.ceil(w * 7 + d + (h * 3600 + min * 60 + s) / 86_400)
}

/**
 * Read the busy spans out of an iCal feed.
 *
 * Throws 'not_calendar' unless the document both opens and CLOSES as a calendar: a
 * login page or a download cut off half-way must never be mistaken for "nothing is
 * booked", because the caller replaces what it held with what this returns.
 *
 * `ownUidSuffix` drops events we exported ourselves that another site handed back
 * unchanged, so a cancelled stay cannot keep its own nights closed through an echo.
 */
export function parseIcal(text: string, opts: { today: string; ownUidSuffix?: string }): ParsedFeed {
  const body = text.replace(/^\uFEFF/, '').trim()
  if (!/^BEGIN:VCALENDAR\b/i.test(body) || !/\bEND:VCALENDAR$/i.test(body)) {
    throw new IcalError('not_calendar')
  }
  // RFC 5545 folds long lines: a newline followed by a space or tab is no newline.
  const lines = body.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)

  const spans = new Map<string, FeedSpan>()
  let partial = false
  let recurring = false
  let events = 0
  let event: Record<string, string> | null = null
  let nested = 0

  for (const line of lines) {
    const upper = line.trim().toUpperCase()
    if (upper === 'BEGIN:VEVENT') {
      event = {}
      nested = 0
      if (++events > MAX_FEED_EVENTS) throw new IcalError('too_large')
      continue
    }
    if (!event) continue
    if (upper === 'END:VEVENT') {
      const e = event
      event = null
      if (e.STATUS?.trim().toUpperCase() === 'CANCELLED') continue
      const uid = (e.UID ?? '').trim()
      if (opts.ownUidSuffix && uid.endsWith(opts.ownUidSuffix)) continue

      const start = toDay(e.DTSTART ?? '')
      let end = e.DTEND !== undefined ? toDay(e.DTEND) : null
      if (start && e.DTEND === undefined) {
        const days = e.DURATION === undefined ? 1 : durationDays(e.DURATION)
        end = days === null ? null : shiftDays(start, days)
      }
      if (!start || !end || end < start) {
        partial = true
        continue
      }
      // A few hours inside one day still makes that night unsellable.
      if (end === start) end = shiftDays(start, 1)
      if (e.RRULE !== undefined || e.RDATE !== undefined) recurring = true
      if (end <= opts.today) continue
      const span = { uid: uid.slice(0, 500), start, end }
      spans.set(`${span.uid}|${start}|${end}`, span)
      continue
    }
    // A VALARM inside the event has its own DURATION; it is not the event's.
    if (upper.startsWith('BEGIN:')) { nested++; continue }
    if (upper.startsWith('END:')) { nested--; continue }
    if (nested > 0) continue
    // NAME;PARAM="a:b";PARAM=c:VALUE — a quoted parameter may itself hold a colon.
    const m = /^([A-Za-z0-9-]+)(?:;(?:"[^"]*"|[^":])*)?:(.*)$/.exec(line)
    if (m) event[m[1].toUpperCase()] ??= m[2]
  }
  if (event) partial = true

  return { spans: [...spans.values()], warning: partial ? 'partial' : recurring ? 'recurring' : null }
}

// ---- Writing ours ------------------------------------------------------------

export interface ExportSpan {
  /** Opaque id, stable for as long as the span exists. */
  uid: string
  start: string
  end: string
  kind: 'booked' | 'blocked'
}

/** Ends every UID we export for a listing; parseIcal uses it to spot an echo. */
export function ownUidSuffix(listingId: string): string {
  return `-${listingId}@quickin`
}

/** The listing's busy nights as an iCal document. Dates only: anyone holding the
 *  link can read it, so it never names a guest, a price or a host's note. */
export function buildIcal(spans: readonly ExportSpan[], now: Date): string {
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, '')
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//QuickIn//Calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH']
  for (const s of spans) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${s.uid}`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${s.start.replaceAll('-', '')}`,
      `DTEND;VALUE=DATE:${s.end.replaceAll('-', '')}`,
      `SUMMARY:${s.kind === 'booked' ? 'Reserved' : 'Not available'}`,
      'END:VEVENT'
    )
  }
  lines.push('END:VCALENDAR')
  // Every line above fits the RFC's 75 octets, so none needs folding (a test checks).
  return lines.join('\r\n') + '\r\n'
}
