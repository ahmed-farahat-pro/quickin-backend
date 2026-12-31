import { NextResponse } from 'next/server'
import { getBookingById, setBookingStatus, setBookingNotes } from '@/lib/local/db'
import { BookingConflictError } from '@/lib/local/availability-core'
import { getUserFromRequest } from '@/lib/local/auth'
import { syncBookingFeeds } from '@/lib/local/ical'
import { cancelAcceptedBookingAsHost, HostCancelPaidError } from '@/lib/local/host-cancel'

// Single reservation.
//   GET   /api/local/bookings/:id           → details (booking owner OR the listing's host)
//   PATCH /api/local/bookings/:id {status}  → host confirms/rejects a pending booking
//      status: "confirm" | "reject" (or "confirmed" | "rejected")
//   PATCH /api/local/bookings/:id {status:"cancel"} → host calls off a booking they
//      accepted, any time before its payment is confirmed (409 `already_paid` after)
export const dynamic = 'force-dynamic'
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Cache-Control': 'no-store',
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,PATCH,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    },
  })
}

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params
    const user = await getUserFromRequest(req)
    if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401, headers: CORS })
    const booking = await getBookingById(id)
    if (!booking) return NextResponse.json({ error: 'Reservation not found' }, { status: 404, headers: CORS })
    if (booking.user_id !== user.id && booking.host_id !== user.id && user.role !== 'admin') {
      return NextResponse.json({ error: 'Not allowed' }, { status: 403, headers: CORS })
    }
    return NextResponse.json(booking, { headers: CORS })
  } catch (err) {
    return NextResponse.json({ error: 'Failed to load reservation', detail: String(err) }, { status: 500, headers: CORS })
  }
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params
    const user = await getUserFromRequest(req)
    if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401, headers: CORS })
    const body = await req.json().catch(() => ({}))

    // Host attaches/updates the notes shown on the stay's QR pass (no status change).
    if (typeof body.host_notes === 'string') {
      const updated = await setBookingNotes(id, user.id, body.host_notes)
      if (!updated) {
        return NextResponse.json({ error: 'Only the listing host can edit stay notes' }, { status: 403, headers: CORS })
      }
      return NextResponse.json(updated, { headers: CORS })
    }

    const action = String(body.status ?? body.action ?? '')
    if (/^cancel/i.test(action)) {
      const cancelled = await cancelAcceptedBookingAsHost(id, user.id)
      if (!cancelled) {
        return NextResponse.json(
          { error: 'Not allowed — you must be the host of this listing and the booking must be accepted.' },
          { status: 403, headers: CORS }
        )
      }
      return NextResponse.json(cancelled, { headers: CORS })
    }
    const status = /^confirm/i.test(action) ? 'confirmed' : /^reject/i.test(action) ? 'rejected' : null
    if (!status) {
      return NextResponse.json({ error: 'status must be "confirm", "reject" or "cancel"' }, { status: 400, headers: CORS })
    }
    // Accepting is the moment a double booking would become real, so read the connected
    // calendars now. Outside setBookingStatus: it holds a row lock, and a download must not.
    if (status === 'confirmed') await syncBookingFeeds(id, user.id)
    const updated = await setBookingStatus(id, user.id, status)
    if (!updated) {
      return NextResponse.json(
        { error: 'Not allowed — you must be the host of this listing and the booking must still be pending.' },
        { status: 403, headers: CORS }
      )
    }
    return NextResponse.json(updated, { headers: CORS })
  } catch (err) {
    if (err instanceof HostCancelPaidError) {
      return NextResponse.json({ error: err.message, code: 'already_paid' }, { status: 409, headers: CORS })
    }
    // Two guests may hold pending requests for the same nights, so accepting one can
    // legitimately fail: the host already gave those nights away, or blocked them.
    // That is a 409 with a message worth showing — not a 500.
    if (err instanceof BookingConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409, headers: CORS })
    }
    return NextResponse.json({ error: 'Failed to update reservation', detail: String(err) }, { status: 500, headers: CORS })
  }
}
