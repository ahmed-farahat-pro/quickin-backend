// Proves the reported bug is gone: a PENDING request must not take dates off the
// market, accepting one leaves the others waiting, and only a confirmed payment
// declines them — unless the host cancels the accepted guest and picks another.
//
//   DATABASE_URL='postgresql://localhost:5432/quickin_local' \
//     node --experimental-transform-types --import ./scripts/_ts-resolve-hook.mjs scripts/_verify-pending-does-not-hold.mjs
//
// The rule itself is unit-tested (test/unit/availability-core.test.mjs), but the
// rule is only half of it: five queries in db.ts have to actually read it, and the
// confirm path has to hold a lock, and every payment path has to sweep the losers. That needs a database, so
// this is a script rather than a unit test. It creates its own listing, host and
// guests and deletes them again — it does NOT touch existing rows.
import pg from 'pg'
import {
  createBooking, setBookingStatus, getListingAvailability, getListings,
  getBookingById, getHostBookings, submitPaymentProof, adminReviewProof, adminListPendingProofs,
  adminListRefunds, adminResolveDispute, guestDisputePayment,
} from '../src/lib/local/db.ts'
import { cancelAcceptedBookingAsHost, HostCancelPaidError } from '../src/lib/local/host-cancel.ts'
import { applyFlashStatus } from '../src/lib/local/flash-payments.ts'
import { BookingConflictError } from '../src/lib/local/availability-core.ts'

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: false })
const day = (n) => {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
const IN = day(40), OUT = day(43)

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : ` — ${detail}`}`)
  if (!ok) failures++
}

// ---- fixtures ---------------------------------------------------------------
const mk = async (email) => (await pool.query(
  `INSERT INTO users (email, full_name) VALUES ($1, $2) RETURNING id::text AS id`,
  [email, email.split('@')[0]],
)).rows[0].id
const stamp = process.pid
const hostId = await mk(`verify-host-${stamp}@example.test`)
const guestA = await mk(`verify-a-${stamp}@example.test`)
const guestB = await mk(`verify-b-${stamp}@example.test`)
const guestC = await mk(`verify-c-${stamp}@example.test`)
const listingId = (await pool.query(
  `INSERT INTO listings (host_id, title, price_per_night, max_guests, is_published, approval_status)
   VALUES ($1, 'Verify pending-hold ${stamp}', 1000, 8, true, 'approved') RETURNING id::text AS id`,
  [hostId],
)).rows[0].id

const cleanup = async () => {
  await pool.query(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [[hostId, guestA, guestB, guestC]])
  await pool.query(`DELETE FROM flash_orders WHERE booking_id IN (SELECT id FROM bookings WHERE listing_id = $1)`, [listingId])
  await pool.query(`DELETE FROM payment_proofs WHERE booking_id IN (SELECT id FROM bookings WHERE listing_id = $1)`, [listingId])
  await pool.query(`DELETE FROM bookings WHERE listing_id = $1`, [listingId])
  await pool.query(`DELETE FROM listing_blocked_dates WHERE listing_id = $1`, [listingId])
  await pool.query(`DELETE FROM listings WHERE id = $1`, [listingId])
  await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[hostId, guestA, guestB, guestC]])
}

try {
  console.log(`\nlisting ${listingId}, nights ${IN} → ${OUT}\n`)

  // ---- 1. rival requests ----------------------------------------------------
  console.log('rival requests for the same nights')
  const a = await createBooking({ listingId, userId: guestA, checkIn: IN, checkOut: OUT, guests: 2 })
  check('guest A can request', a.status === 'pending', `status=${a.status}`)

  let b = null
  try {
    b = await createBooking({ listingId, userId: guestB, checkIn: IN, checkOut: OUT, guests: 2 })
  } catch (err) {
    check('guest B can request the SAME nights while A is pending', false, err.message)
  }
  if (b) check('guest B can request the SAME nights while A is pending', b.status === 'pending')

  const c = await createBooking({ listingId, userId: guestC, checkIn: IN, checkOut: day(42), guests: 2 })
  check('guest C can request an OVERLAPPING window', c.status === 'pending')

  let dupe = null
  try {
    dupe = await createBooking({ listingId, userId: guestA, checkIn: IN, checkOut: OUT, guests: 2 })
  } catch (err) {
    check('the same guest cannot double-tap the same nights', /already have a request/i.test(err.message), err.message)
  }
  if (dupe) check('the same guest cannot double-tap the same nights', false, 'a second row was created')

  // ---- 2. what the guest and search see -------------------------------------
  console.log('\nwhat the calendar and search show while everything is pending')
  const spansPending = await getListingAvailability(listingId)
  check('the public calendar greys out nothing', spansPending.length === 0, JSON.stringify(spansPending))
  const found = await getListings({ checkIn: IN, checkOut: OUT })
  check('dated search still returns the listing', found.some((l) => l.id === listingId))

  // ---- 3. the host accepts one ----------------------------------------------
  console.log('\nthe host accepts guest A')
  const accepted = await setBookingStatus(a.id, hostId, 'confirmed')
  check('A is confirmed and gets a reservation code', accepted?.status === 'confirmed' && !!accepted?.reservation_code)

  const after = await pool.query(
    `SELECT id::text AS id, status FROM bookings WHERE listing_id = $1`, [listingId],
  )
  const statusOf = (id) => after.rows.find((r) => r.id === id)?.status
  check('B stays pending — accepted is not paid', statusOf(b?.id) === 'pending', statusOf(b?.id))
  check('C stays pending too', statusOf(c.id) === 'pending', statusOf(c.id))

  const spansAfter = await getListingAvailability(listingId)
  check('the calendar now greys out exactly one span', spansAfter.length === 1, JSON.stringify(spansAfter))
  check('and it is the accepted stay', spansAfter[0]?.start === IN && spansAfter[0]?.end === OUT && spansAfter[0]?.kind === 'booked')
  const foundAfter = await getListings({ checkIn: IN, checkOut: OUT })
  check('dated search no longer returns the listing', !foundAfter.some((l) => l.id === listingId))

  // ---- 4. the dates are genuinely gone now ----------------------------------
  console.log('\nafter acceptance the nights are really taken')
  let late = null
  try {
    late = await createBooking({ listingId, userId: guestB, checkIn: IN, checkOut: OUT, guests: 2 })
  } catch (err) {
    check('a new request for those nights is refused', /not available/i.test(err.message), err.message)
  }
  if (late) check('a new request for those nights is refused', false, 'it was accepted')

  const turnover = await createBooking({ listingId, userId: guestB, checkIn: OUT, checkOut: day(46), guests: 2 })
  check('a same-day turnover is still allowed', turnover.status === 'pending')

  // ---- 5. the host cannot double-book ---------------------------------------
  console.log('\nthe host cannot give the same nights away twice')
  const rival = await createBooking({ listingId, userId: guestC, checkIn: day(60), checkOut: day(63), guests: 2 })
  const rival2 = await createBooking({ listingId, userId: guestB, checkIn: day(60), checkOut: day(63), guests: 2 })
  await setBookingStatus(rival.id, hostId, 'confirmed')
  let conflict = null
  try {
    await setBookingStatus(rival2.id, hostId, 'confirmed')
  } catch (err) {
    conflict = err
  }
  check('confirming over a confirmed stay throws BookingConflictError',
    conflict instanceof BookingConflictError, conflict ? conflict.message : 'nothing was thrown')
  const waiting = await pool.query(`SELECT status FROM bookings WHERE id = $1`, [rival2.id])
  check('and the waiting request is left pending', waiting.rows[0].status === 'pending', waiting.rows[0].status)

  // ---- 6. a host block also blocks acceptance -------------------------------
  console.log('\na block on the host calendar blocks acceptance too')
  const blocked = await createBooking({ listingId, userId: guestA, checkIn: day(80), checkOut: day(83), guests: 2 })
  await pool.query(
    `INSERT INTO listing_blocked_dates (listing_id, start_date, end_date) VALUES ($1, $2, $3)`,
    [listingId, day(81), day(82)],
  )
  let blockErr = null
  try { await setBookingStatus(blocked.id, hostId, 'confirmed') } catch (err) { blockErr = err }
  check('confirming over a self-blocked range throws BookingConflictError',
    blockErr instanceof BookingConflictError, blockErr ? blockErr.message : 'nothing was thrown')

  // ---- 7. what the host's inbox says about it -------------------------------
  console.log('\nthe host inbox flags')
  const inbox = async (id) => (await getHostBookings(hostId)).find((r) => r.id === id)
  check('the accepted, unpaid stay can be cancelled', (await inbox(rival.id)).host_can_cancel === true)
  check('and is not itself blocked', (await inbox(rival.id)).accept_blocked === false)
  check('the waiting rival is blocked', (await inbox(rival2.id)).accept_blocked === true)
  check('and has nothing to cancel', (await inbox(rival2.id)).host_can_cancel === false)
  check('a request with no rival is not blocked', (await inbox(turnover.id)).accept_blocked === false)

  // ---- 8. the host cancels the first and accepts the second -----------------
  console.log('\nthe host cancels the accepted guest and picks the other one')
  check('another host cannot cancel it', (await cancelAcceptedBookingAsHost(rival.id, guestA)) === null)
  check('a pending request cannot be "cancelled"', (await cancelAcceptedBookingAsHost(rival2.id, hostId)) === null)
  // The transfer is already under review: the host may still cancel.
  await submitPaymentProof(rival.id, guestC, 'data:image/png;base64,AAAA')
  const called = await cancelAcceptedBookingAsHost(rival.id, hostId)
  check('cancelled, by the host, owing 100%', called?.status === 'cancelled' && called?.cancelled_by_role === 'host' && called?.refund_percent === 100, JSON.stringify(called))
  check('the refund is what the guest was charged', called?.refund_amount === called?.total_price, `${called?.refund_amount} vs ${called?.total_price}`)
  check('the rival is unblocked', (await inbox(rival2.id)).accept_blocked === false)
  const second = await setBookingStatus(rival2.id, hostId, 'confirmed')
  check('and can now be accepted', second?.status === 'confirmed')
  const due = async (id) => (await adminListRefunds()).due.some((r) => r.booking_id === id)
  check('nothing is due while the transfer is unconfirmed', !(await due(rival.id)))
  check('ops sees the stay was cancelled', (await adminListPendingProofs()).find((r) => r.booking_id === rival.id)?.booking_status === 'cancelled')
  await adminReviewProof(rival.id, 'accept', null, 'verify')
  check('confirming that late transfer makes it a refund', await due(rival.id))
  check('and does not touch the second guest', (await getBookingById(rival2.id)).status === 'confirmed')

  // ---- 9. payment is what declines the rest ---------------------------------
  console.log('\nconfirming the payment declines the waiting guests')
  await submitPaymentProof(a.id, guestA, 'data:image/png;base64,AAAA')
  check('an uploaded screenshot declines nobody', (await getBookingById(b.id)).status === 'pending')
  await adminReviewProof(a.id, 'reject', 'blurry', 'verify')
  check('a rejected screenshot declines nobody', (await getBookingById(b.id)).status === 'pending')
  await adminReviewProof(a.id, 'accept', null, 'verify')
  check('B is declined once A is paid', (await getBookingById(b.id)).status === 'rejected')
  check('C — overlapping — is declined too', (await getBookingById(c.id)).status === 'rejected')
  check('the same-day turnover is left alone', (await getBookingById(turnover.id)).status === 'pending')
  let paidErr = null
  try { await cancelAcceptedBookingAsHost(a.id, hostId) } catch (err) { paidErr = err }
  check('a paid stay can no longer be cancelled by the host', paidErr instanceof HostCancelPaidError, String(paidErr))

  // ---- 10. the same two outcomes through Flash ------------------------------
  console.log('\nand the same when Flash reports the payment')
  const flashPay = async (booking) => {
    const ref = `verify-${booking.id}`
    await pool.query(
      `INSERT INTO flash_orders (booking_id, user_id, aggregator_order_id, amount_cents, status)
       VALUES ($1, $2, $3, 100, 'pending')`, [booking.id, booking.user_id, ref])
    await applyFlashStatus(ref, { id: ref, status: 'succeeded', paidAmountCents: 100, paymentLink: null }, null)
  }
  const pair = async (from) => {
    const x = await createBooking({ listingId, userId: guestA, checkIn: day(from), checkOut: day(from + 3), guests: 2 })
    const y = await createBooking({ listingId, userId: guestB, checkIn: day(from), checkOut: day(from + 3), guests: 2 })
    await setBookingStatus(x.id, hostId, 'confirmed')
    return [x, y]
  }
  const [f1, f2] = await pair(100)
  await flashPay(f1)
  check('the rival is declined', (await getBookingById(f2.id)).status === 'rejected')
  const [g1, g2] = await pair(110)
  await cancelAcceptedBookingAsHost(g1.id, hostId)
  await flashPay(g1)
  check('a payment landing after the host cancelled is a refund', (await getBookingById(g1.id)).status === 'cancelled' && await due(g1.id))
  check('and the waiting guest is still waiting', (await getBookingById(g2.id)).status === 'pending')

  // ---- 11. a dispute approved on a cancelled stay ---------------------------
  console.log('\ndisputes')
  const [h1, h2] = await pair(120)
  await submitPaymentProof(h1.id, guestA, 'data:image/png;base64,AAAA')
  await adminReviewProof(h1.id, 'reject', 'not found', 'verify')
  await guestDisputePayment(h1.id, guestA, 'I paid')
  await cancelAcceptedBookingAsHost(h1.id, hostId)
  await setBookingStatus(h2.id, hostId, 'confirmed')
  await adminResolveDispute(h1.id, 'verify', 'approve')
  check('approving does not revive the cancelled stay over the new one', (await getBookingById(h1.id)).status === 'cancelled')
  check('it becomes a refund', await due(h1.id))
} finally {
  await cleanup()
  await pool.end()
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}\n`)
process.exit(failures === 0 ? 0 : 1)
