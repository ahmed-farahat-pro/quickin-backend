import { NextResponse } from 'next/server'
import { syncAllFeeds } from '@/lib/local/ical'

// Refreshes every connected calendar, oldest first.
//   GET /api/cron/ical-sync     header: Authorization: Bearer <CRON_SECRET>
//
// Daily in vercel.json because Vercel's Hobby plan rejects anything more frequent. It
// is only the backstop: a listing also syncs when it is viewed, requested and accepted
// (README → Calendar sync). On Pro, "*/30 * * * *" is a good schedule. Safe to run as
// often as you like — a feed checked in the last five minutes is skipped.
//
// Same opt-in guard as the other crons: set CRON_SECRET in production.
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

export async function GET(req: Request) {
  const authHeader = req.headers.get('authorization')
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    // One feed may take 10s past the budget; 45s keeps the total under maxDuration.
    const result = await syncAllFeeds(45_000)
    console.log('ical sync:', JSON.stringify(result))
    return NextResponse.json({ success: true, ...result }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    console.error('ical-sync cron:', err)
    return NextResponse.json({ error: 'Sync failed' }, { status: 500 })
  }
}
