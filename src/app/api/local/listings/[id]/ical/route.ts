import { NextResponse } from 'next/server'
import { getUserFromRequest } from '@/lib/local/auth'
import { IcalError } from '@/lib/local/ical-core'
import {
  FEED_AGE, addIcalFeed, getIcalSettings, removeIcalFeed, resetIcalExport, syncListingFeeds,
} from '@/lib/local/ical'

// Calendar sync settings for one listing — its host only.
//   GET    /api/local/listings/:id/ical                          → settings
//   POST   /api/local/listings/:id/ical {action:'add', url, name?} → connect a calendar
//   POST   … {action:'sync'}                                     → refresh them all now
//   POST   … {action:'reset'}                                    → replace the export link
//   DELETE /api/local/listings/:id/ical?feedId=…                 → disconnect a calendar
// Every success answers with the full settings:
//   { export_url, feeds: [{ id, name, site, last_synced_at, last_error, blocks }] }
// A refusal the host can act on is 400 { error, code }; see IcalErrorCode.
export const dynamic = 'force-dynamic'
export const maxDuration = 60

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
      'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    },
  })
}

/** Where other sites can reach us. Not simply the request's origin: on Vercel that may
 *  be a one-off deployment address, and this link is pasted elsewhere for good. */
function publicOrigin(req: Request): string {
  if (process.env.PUBLIC_API_URL) return process.env.PUBLIC_API_URL.replace(/\/+$/, '')
  if (process.env.VERCEL_ENV === 'production' && process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
  }
  return new URL(req.url).origin
}

type Ctx = { params: Promise<{ id: string }> }

/** Sign-in, ownership and error mapping, shared by all three methods. */
async function handle(req: Request, ctx: Ctx, act: (listingId: string, hostId: string) => Promise<boolean>) {
  try {
    const user = await getUserFromRequest(req)
    if (!user) return NextResponse.json({ error: 'Please sign in' }, { status: 401, headers: CORS })
    const { id } = await ctx.params
    const settings = (await act(id, user.id)) ? await getIcalSettings(id, user.id) : null
    if (!settings) {
      return NextResponse.json({ error: 'Calendar not found (or not yours)' }, { status: 404, headers: CORS })
    }
    const { export_path, feeds } = settings
    return NextResponse.json({ export_url: publicOrigin(req) + export_path, feeds }, { headers: CORS })
  } catch (err) {
    if (err instanceof IcalError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 400, headers: CORS })
    }
    console.error('listing ical failed:', err)
    return NextResponse.json({ error: 'Calendar sync is unavailable right now' }, { status: 500, headers: CORS })
  }
}

export async function GET(req: Request, ctx: Ctx) {
  return handle(req, ctx, async () => true)
}

export async function POST(req: Request, ctx: Ctx) {
  const body = (await req.json().catch(() => null)) ?? {}
  if (!['add', 'sync', 'reset'].includes(body.action)) {
    return NextResponse.json({ error: 'action must be "add", "sync" or "reset"' }, { status: 400, headers: CORS })
  }
  return handle(req, ctx, async (listingId, hostId) => {
    if (body.action === 'add') return addIcalFeed(listingId, hostId, body.url, body.name)
    if (body.action === 'reset') return resetIcalExport(listingId, hostId)
    if (!(await getIcalSettings(listingId, hostId))) return false
    await syncListingFeeds(listingId, FEED_AGE.decision)
    return true
  })
}

export async function DELETE(req: Request, ctx: Ctx) {
  const feedId = new URL(req.url).searchParams.get('feedId') ?? ''
  return handle(req, ctx, (listingId, hostId) => removeIcalFeed(listingId, hostId, feedId))
}
