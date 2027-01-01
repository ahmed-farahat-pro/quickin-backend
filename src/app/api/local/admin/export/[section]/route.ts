import { NextResponse } from 'next/server'
import { requireStaff, staffCan, clientIpOf } from '@/lib/local/staff'
import { parseUserListFilter, UserInputError } from '@/lib/local/user-admin-core'
import {
  EXPORT_MODULES, ExportInputError, exportBaseName, isExportSection, parseExportRange,
} from '@/lib/local/ops-export-core'
import {
  exportBookings, exportListings, exportPayments, exportUsers, recordOpsExport,
} from '@/lib/local/ops-export'
import { attachmentName, toXlsxWorkbook } from '@/lib/local/xlsx'

// The "Export Excel" button on an /ops table page.
//   POST /api/local/admin/export/bookings|listings|users|payments
//        { from?, to? }                       every section; both optional, inclusive
//        { q?, status?, role?, sort? }        users only, as on GET /admin/users
//     → the .xlsx file
//
// Needs the same module as the page it sits on. Phones are full only for staff who
// also hold `users`, the module the profile's Reveal needs; everyone else gets them
// masked. Refund sheets are the exception: that page already shows the full number. Every file writes an `ops_export` audit row first.
//
// POST, not GET, so nothing prefetches or caches it and a searched name stays out of
// URL logs. runtime = 'nodejs' is required by the xlsx writer.
export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const NO_STORE = { 'Cache-Control': 'no-store, private' }

export async function POST(req: Request, ctx: { params: Promise<{ section: string }> }) {
  const { section } = await ctx.params
  if (!isExportSection(section)) {
    return NextResponse.json({ error: 'Unknown export' }, { status: 404, headers: NO_STORE })
  }
  const gate = await requireStaff(req, EXPORT_MODULES[section])
  if ('error' in gate) return gate.error

  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
    const get = (key: string) => {
      const v = body?.[key]
      return v === undefined || v === null ? null : String(v)
    }
    const range = parseExportRange(get)
    const fullPhones = staffCan(gate.staff, 'users')

    let sheets
    let filters: Record<string, unknown> = {}
    if (section === 'users') {
      const filter = parseUserListFilter(get)
      // That a search was used, not what was typed: it is usually a person's name.
      filters = { status: filter.status, role: filter.role, searched: filter.q !== null }
      sheets = await exportUsers(filter, range)
    } else if (section === 'bookings') sheets = await exportBookings(range, fullPhones)
    else if (section === 'listings') sheets = await exportListings(range, fullPhones)
    else sheets = await exportPayments(range, fullPhones)

    const file = await toXlsxWorkbook(sheets)

    await recordOpsExport({
      staffId: gate.staff.legacy ? null : gate.staff.staffId,
      staffEmail: gate.staff.email,
      detail: {
        section,
        ...range,
        ...filters,
        rows: sheets.reduce((n, s) => n + s.rows.length, 0),
        // Refund sheets carry full phones for everyone who can open Payments.
        phones: fullPhones ? 'full' : section === 'payments' ? 'full on refunds' : 'masked',
      },
      ip: clientIpOf(req),
    })

    const filename = attachmentName(
      exportBaseName(section, range, new Date().toISOString().slice(0, 10)),
      'xlsx',
    )
    return new Response(new Uint8Array(file), {
      headers: {
        ...NO_STORE,
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    })
  } catch (err) {
    if (err instanceof ExportInputError || err instanceof UserInputError) {
      return NextResponse.json({ error: err.message }, { status: 400, headers: NO_STORE })
    }
    console.error('admin export:', err)
    return NextResponse.json({ error: 'Could not build the export' }, { status: 500, headers: NO_STORE })
  }
}
