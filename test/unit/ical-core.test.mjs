// Unit tests for src/lib/local/ical-core.ts — reading other sites' calendars, writing
// ours, and which URLs the server may open. Offline: no database, no network.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  IcalError, buildIcal, feedName, isPublicAddress, normalizeFeedUrl, ownUidSuffix, parseIcal,
} from '../../src/lib/local/ical-core.ts'

const today = '2027-01-01'
const cal = (...lines) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR'].join('\r\n')
const event = (...lines) => ['BEGIN:VEVENT', 'UID:a', ...lines, 'END:VEVENT']
const read = (text, opts = {}) => parseIcal(text, { today, ...opts })
const dates = (text, opts) => read(text, opts).spans.map((s) => [s.start, s.end])
const code = (c) => (err) => err instanceof IcalError && err.code === c

describe('parseIcal', () => {
  test('an all-day event keeps its exclusive end as the checkout day', () => {
    assert.deepEqual(
      dates(cal(...event('DTSTART;VALUE=DATE:20270110', 'DTEND;VALUE=DATE:20270113'))),
      [['2027-01-10', '2027-01-13']]
    )
  })
  test('unfolds long lines and survives bare LF and a BOM', () => {
    const text = '\uFEFF' + cal(...event('DTSTART;VALUE=DA\r\n TE:20270110', 'DTEND;VALUE=DATE:20270111')).replaceAll('\r\n', '\n')
    assert.deepEqual(dates(text), [['2027-01-10', '2027-01-11']])
  })
  test('a UTC instant is read on the Cairo clock', () => {
    // 22:30Z on the 9th is already 00:30 on the 10th in Cairo.
    assert.deepEqual(dates(cal(...event('DTSTART:20270109T223000Z', 'DTEND:20270112T090000Z'))), [['2027-01-10', '2027-01-12']])
  })
  test('a zoned time keeps its own wall-clock day, even with a colon in the parameter', () => {
    assert.deepEqual(
      dates(cal(...event('DTSTART;TZID="GMT+02:00":20270110T233000', 'DTEND;TZID=Africa/Cairo:20270112T110000'))),
      [['2027-01-10', '2027-01-12']]
    )
  })
  test('an event inside one day still closes that night; no end means one day', () => {
    assert.deepEqual(dates(cal(...event('DTSTART:20270110T100000', 'DTEND:20270110T120000'))), [['2027-01-10', '2027-01-11']])
    assert.deepEqual(dates(cal(...event('DTSTART;VALUE=DATE:20270110'))), [['2027-01-10', '2027-01-11']])
    assert.deepEqual(dates(cal(...event('DTSTART;VALUE=DATE:20270110', 'DURATION:P3D'))), [['2027-01-10', '2027-01-13']])
  })
  test("an alarm's DURATION is not the event's", () => {
    assert.deepEqual(
      dates(cal(...event('DTSTART;VALUE=DATE:20270110', 'BEGIN:VALARM', 'DURATION:P9D', 'END:VALARM', 'DURATION:P2D'))),
      [['2027-01-10', '2027-01-12']]
    )
  })
  test('cancelled and finished events are ignored; a stay in progress is not', () => {
    assert.deepEqual(dates(cal(
      ...event('STATUS:CANCELLED', 'DTSTART;VALUE=DATE:20270110', 'DTEND;VALUE=DATE:20270111'),
      ...event('DTSTART;VALUE=DATE:20261220', 'DTEND;VALUE=DATE:20270101'),
      ...event('DTSTART;VALUE=DATE:20261230', 'DTEND;VALUE=DATE:20270102'),
    )), [['2026-12-30', '2027-01-02']])
  })
  test('an empty calendar is valid and closes nothing', () => {
    assert.deepEqual(read(cal()), { spans: [], warning: null })
  })
  test('a web page or a cut-off download is refused, never read as empty', () => {
    assert.throws(() => read('<!doctype html><p>Log in'), code('not_calendar'))
    assert.throws(() => read(''), code('not_calendar'))
    const whole = cal(...event('DTSTART;VALUE=DATE:20270110'))
    assert.throws(() => read(whole.slice(0, -20)), code('not_calendar'))
  })
  test('an unreadable event is reported as partial and the rest are kept', () => {
    const r = read(cal(
      ...event('DTSTART:soon'),
      ...event('DTSTART;VALUE=DATE:20270231'),
      ...event('DTSTART;VALUE=DATE:20270110', 'DTEND;VALUE=DATE:20270109'),
      ...event('DTSTART;VALUE=DATE:20270110'),
    ))
    assert.equal(r.warning, 'partial')
    assert.equal(r.spans.length, 1)
  })
  test('a repeating event is imported once and flagged', () => {
    const r = read(cal(...event('DTSTART;VALUE=DATE:20270110', 'RRULE:FREQ=WEEKLY')))
    assert.equal(r.warning, 'recurring')
    assert.equal(r.spans.length, 1)
  })
  test('our own events coming back are dropped, another listing\'s are not', () => {
    const text = buildIcal([{ uid: `x${ownUidSuffix('L1')}`, start: '2027-01-10', end: '2027-01-12', kind: 'booked' }], new Date(0))
    assert.deepEqual(dates(text, { ownUidSuffix: ownUidSuffix('L1') }), [])
    assert.deepEqual(dates(text, { ownUidSuffix: ownUidSuffix('L2') }), [['2027-01-10', '2027-01-12']])
  })
})

describe('buildIcal', () => {
  const uid = 'a'.repeat(16) + ownUidSuffix('123e4567-e89b-12d3-a456-426614174000')
  const text = buildIcal([
    { uid, start: '2027-01-10', end: '2027-01-13', kind: 'booked' },
    { uid: 'b', start: '2027-02-01', end: '2027-02-02', kind: 'blocked' },
  ], new Date('2026-12-31T10:20:30.456Z'))

  test('round-trips through the parser', () => {
    assert.deepEqual(dates(text), [['2027-01-10', '2027-01-13'], ['2027-02-01', '2027-02-02']])
  })
  test('is CRLF, stamped, and within the 75-octet line limit', () => {
    assert.ok(text.endsWith('END:VCALENDAR\r\n'))
    assert.ok(text.includes('DTSTAMP:20261231T102030Z\r\n'))
    assert.ok(!/[^\r]\n/.test(text))
    for (const line of text.split('\r\n')) assert.ok(line.length <= 75, line)
  })
})

describe('normalizeFeedUrl', () => {
  test('accepts https and webcal, trimmed', () => {
    assert.equal(normalizeFeedUrl('  https://www.airbnb.com/calendar/ical/1.ics?s=x '), 'https://www.airbnb.com/calendar/ical/1.ics?s=x')
    assert.equal(normalizeFeedUrl('webcal://example.com/a.ics'), 'https://example.com/a.ics')
  })
  test('refuses everything that could point inside', () => {
    for (const bad of [
      '', null, 'airbnb', 'http://example.com/a.ics', 'file:///etc/passwd', 'https://localhost/a',
      'https://127.0.0.1/a', 'https://2130706433/a', 'https://0x7f.1/a', 'https://[::1]/a', 'https://db.internal/a',
      'https://metadata.google.internal./a', 'https://example.com:8443/a', 'https://user:pw@example.com/a',
      'https://example.com/' + 'a'.repeat(2000),
    ]) assert.throws(() => normalizeFeedUrl(bad), code('bad_url'), String(bad).slice(0, 60))
  })
})

test('isPublicAddress refuses private, link-local, mapped and tunnelled addresses', () => {
  for (const ok of ['8.8.8.8', '172.15.0.1', '172.32.0.1', '2606:4700::1111']) assert.equal(isPublicAddress(ok), true, ok)
  for (const bad of [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1',
    '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2002:a00:1::', 'nonsense',
  ]) assert.equal(isPublicAddress(bad), false, bad)
})

test('feedName prefers the label, then the site, then the host name', () => {
  assert.equal(feedName('  My   villa ', 'https://www.airbnb.com/x'), 'My villa')
  assert.equal(feedName('', 'https://www.airbnb.co.uk/x'), 'Airbnb')
  assert.equal(feedName(undefined, 'https://ical.booking.com/x'), 'Booking.com')
  assert.equal(feedName('', 'https://www.example.org/x'), 'example.org')
})
