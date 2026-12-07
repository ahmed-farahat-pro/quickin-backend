import { NextResponse } from 'next/server'
import { requireStaff } from '@/lib/local/staff'
import { adminListBookings } from '@/lib/local/db'
import { maskTail } from '@/lib/local/guest-identity-core'
import { countryForPhone } from '@/lib/local/phone-country-core'

// Admin (staff session + module permission): GET  → newest-first bookings with guest + listing info.
export const dynamic = 'force-dynamic'
const CORS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }

export async function GET(req: Request) {
  const gate = await requireStaff(req, 'bookings')
  if ('error' in gate) return gate.error
  try {
    // Guest phones go out masked; the full number is on the guest's profile, behind
    // an audited Reveal that needs the `users` module. The mask hides the dialing
    // code, so the country (ISO, e.g. "EG") rides beside it for the flag.
    const bookings = (await adminListBookings()).map((b) => ({
      ...b,
      guest_phone: maskTail(b.guest_phone),
      guest_phone_country: countryForPhone(b.guest_phone)?.iso ?? null,
    }))
    return NextResponse.json({ bookings }, { headers: CORS })
  } catch (err) {
    console.error('admin bookings GET:', err)
    return NextResponse.json({ error: 'Failed to load' }, { status: 500, headers: CORS })
  }
}
