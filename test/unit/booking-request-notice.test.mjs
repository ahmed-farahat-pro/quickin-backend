// Unit tests for the booking-request notice in host-event-notices-core.ts — the
// in-app / push / email a host gets when a guest requests one of their listings.
// The host must always see HOW MANY guests are coming, worded "1 guest" /
// "N guests" (never "guest(s)").
//
// Offline: no database, no network. Run with `npm test`.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { bookingRequestNotice, guestCountLabel } from '../../src/lib/local/host-event-notices-core.ts'

describe('guestCountLabel', () => {
  test('singular for one guest', () => {
    assert.equal(guestCountLabel(1), '1 guest')
  })
  test('plural for more than one', () => {
    assert.equal(guestCountLabel(2), '2 guests')
    assert.equal(guestCountLabel(12), '12 guests')
  })
  test('numeric strings (pg may hand back strings) are read as numbers', () => {
    assert.equal(guestCountLabel('4'), '4 guests')
  })
  test('missing / zero / junk floors at one guest', () => {
    for (const v of [null, undefined, 0, -3, 'abc', NaN]) assert.equal(guestCountLabel(v), '1 guest')
  })
  test('fractions are floored', () => {
    assert.equal(guestCountLabel(2.9), '2 guests')
  })
})

describe('bookingRequestNotice', () => {
  const n = bookingRequestNotice({ guests: 3, listingTitle: 'Sea View Chalet', checkIn: '2027-01-10', checkOut: '2027-01-14' })

  test('headcount appears in feed, push and email', () => {
    assert.equal(n.body, '3 guests requested Sea View Chalet')
    assert.match(n.pushBody, /^3 guests · Sea View Chalet · 2027-01-10 → 2027-01-14$/)
    assert.ok(n.email)
    assert.match(n.email.paragraphs[0], /^3 guests requested <strong>Sea View Chalet<\/strong>\.$/)
    assert.ok(n.email.paragraphs.some((p) => p.includes('2027-01-10 → 2027-01-14')))
  })

  test('never says "guest(s)"', () => {
    const one = bookingRequestNotice({ guests: 1, listingTitle: 'X', checkIn: 'a', checkOut: 'b' })
    const all = [one.body, one.pushBody, ...(one.email?.paragraphs ?? [])].join(' ')
    assert.ok(!all.includes('guest(s)'))
    assert.equal(one.body, '1 guest requested X')
  })

  test('type and link unchanged (apps route /host to the host dashboard)', () => {
    assert.equal(n.type, 'booking_request')
    assert.equal(n.link, '/host')
  })

  test('blank title falls back', () => {
    const b = bookingRequestNotice({ guests: 2, listingTitle: '  ', checkIn: 'a', checkOut: 'b' })
    assert.equal(b.body, '2 guests requested your listing')
  })
})
