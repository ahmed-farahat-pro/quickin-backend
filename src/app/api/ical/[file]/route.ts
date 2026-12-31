import { exportIcal } from '@/lib/local/ical'

// The link a host pastes into Airbnb, Booking.com, …
//   GET /api/ical/<token>.ics → the listing's busy nights, as text/calendar
// Unauthenticated by necessity (those sites cannot sign in): the token IS the
// credential, so the document carries dates only and the host can reset the link.
export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params
  const token = /^([A-Za-z0-9_-]{32})\.ics$/.exec(file)?.[1]
  try {
    const body = token ? await exportIcal(token) : null
    if (body === null) return new Response('Calendar not found', { status: 404 })
    return new Response(body, {
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': 'inline; filename="quickin.ics"',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
      },
    })
  } catch (err) {
    console.error('GET /api/ical failed:', err)
    // An error, never an empty calendar: the reader would reopen every booked night.
    return new Response('Calendar temporarily unavailable', { status: 503 })
  }
}
