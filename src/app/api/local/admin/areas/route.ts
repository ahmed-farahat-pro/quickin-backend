import { NextResponse } from 'next/server'
import { requireStaff, staffActor, logStaffAction, clientIpOf } from '@/lib/local/staff'
import { listTypedAreasForOps, hideArea, showArea, mergeArea, removeMergeAlias, AreaInputError } from '@/lib/local/areas'

// Typed areas: the areas hosts type under "Other" in Add Listing (area-core.ts).
// Lives in the /ops Resorts module, with the same permission.
//   GET  /api/local/admin/areas → { areas, merges, regions, migrated }
//   POST /api/local/admin/areas { action: 'hide' | 'show', area }
//   POST /api/local/admin/areas { action: 'merge', area, into }   → { moved, into }
//   POST /api/local/admin/areas { action: 'unalias', area }       → forget a merge alias
export const dynamic = 'force-dynamic'
const NO_STORE = { 'Cache-Control': 'no-store' }

export async function GET(req: Request) {
  const gate = await requireStaff(req, 'resorts')
  if ('error' in gate) return gate.error
  try {
    return NextResponse.json(await listTypedAreasForOps(), { headers: NO_STORE })
  } catch (err) {
    console.error('admin areas GET:', err)
    return NextResponse.json({ error: 'Failed to load areas' }, { status: 500, headers: NO_STORE })
  }
}

export async function POST(req: Request) {
  const gate = await requireStaff(req, 'resorts')
  if ('error' in gate) return gate.error
  const actor = gate.staff.legacy ? null : staffActor(gate.staff)
  try {
    const b = await req.json().catch(() => ({}))
    const action = String(b.action ?? '')
    const area = String(b.area ?? '').trim()
    if (!area) return NextResponse.json({ error: 'Which area?' }, { status: 400, headers: NO_STORE })
    let result: Record<string, unknown> = { ok: true }
    if (action === 'hide') await hideArea(area, actor)
    else if (action === 'show') await showArea(area)
    else if (action === 'unalias') await removeMergeAlias(area)
    else if (action === 'merge') result = { ok: true, ...(await mergeArea(area, String(b.into ?? ''), actor)) }
    else return NextResponse.json({ error: 'Unknown action' }, { status: 400, headers: NO_STORE })
    await logStaffAction({
      staffId: gate.staff.legacy ? null : gate.staff.staffId,
      staffEmail: gate.staff.email,
      action: `area_${action}`,
      targetType: 'area',
      targetId: null,
      detail: { area, into: b.into ?? null, ...result },
      ip: clientIpOf(req),
    })
    return NextResponse.json(result, { headers: NO_STORE })
  } catch (err) {
    if (err instanceof AreaInputError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 400, headers: NO_STORE })
    }
    console.error('admin areas POST:', err)
    return NextResponse.json({ error: 'Failed to update the area' }, { status: 500, headers: NO_STORE })
  }
}
