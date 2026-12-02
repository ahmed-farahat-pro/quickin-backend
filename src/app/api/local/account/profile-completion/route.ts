import { NextResponse } from 'next/server'
import { getUserById, getUserFromRequest } from '@/lib/local/auth'
import {
  getHostState,
  getIdentityState,
  saveProfileBasics,
  savePayoutMethod,
  submitVerificationImages,
} from '@/lib/local/db'
import { readProfileCompletion } from '@/lib/local/profile-completion'
import { PROFILE_COMPLETION_SOURCE, PROFILE_INCOMPLETE_MESSAGE } from '@/lib/local/profile-completion-core'

// "Complete your profile" (profile-completion-core) — every account, whenever it
// was created, must have a name, phone, ID on file and (approved hosts) a payout
// destination. While anything is missing the clients hold the user on a blocking
// screen that asks for ONLY the missing fields, and the API refuses booking,
// listing create/republish, comments and host applications with 403
// `{ code: 'profile_incomplete', missing }`.
//   GET  /api/local/account/profile-completion (auth)
//        → { profile_complete, profile_missing, message, ...identity, ...host }
//   POST /api/local/account/profile-completion (auth)
//        { full_name?, phone?, doc_type?, id_number?, id_front?, id_back?, payout? }
//        → 200 same shape | 400 { error, fields } | 409 when nothing is owed.
// Only the missing fields are read; anything already on file is ignored.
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
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    },
  })
}

async function stateOf(userId: string) {
  const [identity, host] = await Promise.all([getIdentityState(userId), getHostState(userId)])
  return { ...identity, ...host, message: identity.profile_complete ? null : PROFILE_INCOMPLETE_MESSAGE }
}

export async function GET(req: Request) {
  try {
    const me = await getUserFromRequest(req)
    if (!me || me.id === 'admin') {
      return NextResponse.json({ error: 'Not signed in' }, { status: 401, headers: CORS })
    }
    return NextResponse.json(await stateOf(me.id), { headers: CORS })
  } catch (err) {
    console.error('GET /api/local/account/profile-completion failed:', err)
    return NextResponse.json({ error: 'Failed to load', detail: String(err) }, { status: 500, headers: CORS })
  }
}

export async function POST(req: Request) {
  try {
    const me = await getUserFromRequest(req)
    if (!me || me.id === 'admin') {
      return NextResponse.json({ error: 'Not signed in' }, { status: 401, headers: CORS })
    }
    const state = await getIdentityState(me.id)
    if (state.profile_complete) {
      return NextResponse.json(
        { error: 'Your profile is already complete', ...(await stateOf(me.id)) },
        { status: 409, headers: CORS }
      )
    }
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    const read = await readProfileCompletion(body, state, me.email)
    if (read.fields) {
      return NextResponse.json(
        { error: 'Please check the highlighted fields', fields: read.fields },
        { status: 400, headers: CORS }
      )
    }
    const { parts } = read
    await saveProfileBasics(me.id, { fullName: parts.fullName, phone: parts.phone })
    if (parts.document) {
      // The reviewer reads the account's name against the document.
      const row = await getUserById(me.id)
      await submitVerificationImages({
        userId: me.id,
        front: parts.document.idFront,
        back: parts.document.idBack,
        idNumber: parts.document.idNumber,
        fullName: row?.full_name ?? null,
        docType: parts.document.docType,
        source: PROFILE_COMPLETION_SOURCE,
      })
    }
    if (parts.payout) await savePayoutMethod(me.id, parts.payout)
    return NextResponse.json(await stateOf(me.id), { headers: CORS })
  } catch (err) {
    console.error('POST /api/local/account/profile-completion failed:', err)
    return NextResponse.json({ error: 'Could not save your details', detail: String(err) }, { status: 500, headers: CORS })
  }
}
