// A host calling off a reservation they accepted, start to finish. db.ts owns the
// write; this adds the Flash checkout around it. Separate from both because
// flash-payments.ts already imports db.ts, and db.ts must not import it back.
import { getBookingById, hostCancelAcceptedBooking } from './db'
import type { Booking } from './db'
import { closeOpenFlashOrder, settleOpenFlashOrder } from './flash-payments'

/** The guest's payment is confirmed, so the host can no longer cancel. A 409. */
export class HostCancelPaidError extends Error {
  constructor() {
    super('This guest has already paid, so the reservation can no longer be cancelled here. Contact Quick In for help.')
    this.name = 'HostCancelPaidError'
  }
}

/** Null when it isn't this host's booking or it isn't an accepted one. */
export async function cancelAcceptedBookingAsHost(
  bookingId: string,
  hostUserId: string,
): Promise<Booking | null> {
  const before = await getBookingById(bookingId)
  if (!before || before.host_id !== hostUserId || before.status !== 'confirmed') return null

  // A card payment may have gone through without us hearing yet. Find out first, so
  // the host is refused rather than cancelling a guest who has just paid.
  await settleOpenFlashOrder(bookingId)

  const cancelled = await hostCancelAcceptedBooking(bookingId, hostUserId)
  if (!cancelled) {
    const now = await getBookingById(bookingId)
    if (now?.status === 'confirmed') throw new HostCancelPaidError()
    return null
  }
  await closeOpenFlashOrder(bookingId, 'Reservation cancelled by the host')
  return cancelled
}
