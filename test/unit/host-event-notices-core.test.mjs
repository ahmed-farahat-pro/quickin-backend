// Unit tests for src/lib/local/host-event-notices-core.ts — what a host is told,
// and where a tap takes them, when an admin approves/rejects their host
// application or a listing, or a guest reviews a listing.
//
// The thing worth breaking a build over is the LINK: the iOS/Android apps route
// only a few path shapes (/explore/<id>, /host…, /verify-id, /account), so a link
// that drifts from those makes a tapped notification open nothing.
//
// Offline: no database, no network. Run with `npm test`.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  hostApplicationNotice,
  listingDecisionNotice,
  newReviewNotice,
  listingLink,
  listingReviewsLink,
  listingEditLink,
} from '../../src/lib/local/host-event-notices-core.ts'

const ID = '11111111-2222-3333-4444-555555555555'
const APP_ROUTES = /^\/(explore\/[^/#]+(#(reviews|comments))?|host(\/[^/]+\/edit)?|verify-id|account)$/

describe('link builders', () => {
  test('shapes the apps can route', () => {
    assert.equal(listingLink(ID), `/explore/${ID}`)
    assert.equal(listingReviewsLink(ID), `/explore/${ID}#reviews`)
    assert.equal(listingEditLink(ID), `/host/${ID}/edit`)
  })
})

describe('hostApplicationNotice', () => {
  test('approved with a verified ID → dashboard, push and email', () => {
    const n = hostApplicationNotice('approve', { verifiedIdentity: true })
    assert.equal(n.type, 'host_approved')
    assert.equal(n.link, '/host')
    assert.match(n.title, /host/i)
    assert.ok(n.pushTitle && n.pushBody)
    assert.ok(n.email)
    assert.match(n.email.ctaLabel, /dashboard/i)
  })
  test('approved without a verified ID → ID verification, never the dashboard', () => {
    const n = hostApplicationNotice('approve', { verifiedIdentity: false })
    assert.equal(n.link, '/verify-id')
    assert.match(n.body, /verify your identity/i)
    assert.ok(n.email)
  })
  test('rejected → profile, pushes, does not email, carries the note', () => {
    const n = hostApplicationNotice('reject', { note: 'ID photo is blurry' })
    assert.equal(n.type, 'host_rejected')
    assert.equal(n.link, '/account')
    assert.match(n.body, /ID photo is blurry/)
    assert.ok(n.pushTitle)
    assert.equal(n.email, undefined)
  })
  test('rejected with a blank note reads as a plain decline', () => {
    const n = hostApplicationNotice('reject', { note: '   ' })
    assert.equal(n.body, 'Your host application was not approved this time.')
  })
})

describe('listingDecisionNotice', () => {
  test('approved → the live public listing, with email', () => {
    const n = listingDecisionNotice('approve', ID, 'Sea View Chalet')
    assert.equal(n.type, 'listing_approved')
    assert.equal(n.link, `/explore/${ID}`)
    assert.match(n.body, /“Sea View Chalet”/)
    assert.ok(n.email)
  })
  test('rejected → the listing editor, uses the stored reason verbatim, no email', () => {
    const n = listingDecisionNotice('reject', ID, 'Sea View Chalet', 'Fix the photos.')
    assert.equal(n.type, 'listing_rejected')
    assert.equal(n.link, `/host/${ID}/edit`)
    assert.equal(n.body, 'Fix the photos.')
    assert.equal(n.email, undefined)
  })
  test('a missing title never prints empty quotes', () => {
    const n = listingDecisionNotice('approve', ID, '  ')
    assert.doesNotMatch(n.body, /“”/)
    assert.match(n.body, /^Your listing/)
  })
})

describe('newReviewNotice', () => {
  test('opens the listing at its reviews', () => {
    const n = newReviewNotice(ID, 'Loft', 4)
    assert.equal(n.type, 'new_review')
    assert.equal(n.link, `/explore/${ID}#reviews`)
    assert.match(n.body, /4★/)
  })
  test('rating is clamped to 1–5', () => {
    assert.match(newReviewNotice(ID, 'x', 9).body, /5★/)
    assert.match(newReviewNotice(ID, 'x', 0).body, /1★/)
  })
})

test('every link produced is one the mobile apps route', () => {
  const all = [
    hostApplicationNotice('approve', { verifiedIdentity: true }),
    hostApplicationNotice('approve'),
    hostApplicationNotice('reject'),
    listingDecisionNotice('approve', ID, 't'),
    listingDecisionNotice('reject', ID, 't', 'r'),
    newReviewNotice(ID, 't', 5),
  ]
  for (const n of all) assert.match(n.link, APP_ROUTES, n.type)
})
