import { NextResponse } from 'next/server'
import { getIdentityState } from '@/lib/local/db'
import { profileActionBlock } from '@/lib/local/profile-completion-core'
import { approvalBlock } from '@/lib/local/account-approval-core'
import { getUserFromRequest } from '@/lib/local/auth'
import { deleteListingCommentReply, replyToListingComment } from '@/lib/local/listing-comments'
import { pendingWarningFor } from '@/lib/local/moderation'
import { warningGateBody, WARNING_GATE_STATUS } from '@/lib/local/moderation-core'
import { CORS, commentErrorResponse, preflight } from '../../_shared'

// The host's one reply to a comment.
//   PUT    /api/local/listings/:id/comments/:commentId/reply { body } → { comment }
//   DELETE /api/local/listings/:id/comments/:commentId/reply          → { comment }  (reply null)
export const dynamic = 'force-dynamic'

export async function OPTIONS() {
  return preflight('PUT,DELETE')
}

export async function PUT(req: Request, ctx: { params: Promise<{ id: string; commentId: string }> }) {
  try {
    const { id, commentId } = await ctx.params
    const user = await getUserFromRequest(req)
    if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401, headers: CORS })
    const account = await getIdentityState(user.id)
    const profileBlock = profileActionBlock(account, 'comment')
    if (profileBlock) {
      return NextResponse.json(
        { error: profileBlock.message, code: profileBlock.code, missing: profileBlock.missing },
        { status: 403, headers: CORS }
      )
    }
    // A new account is pending until an admin accepts it (account-approval-core).
    const pendingBlock = approvalBlock(account)
    if (pendingBlock) {
      return NextResponse.json({ error: pendingBlock.message, code: pendingBlock.code }, { status: 403, headers: CORS })
    }
    const warning = await pendingWarningFor(user.id)
    if (warning) return NextResponse.json(warningGateBody(warning), { status: WARNING_GATE_STATUS, headers: CORS })
    const body = await req.json().catch(() => ({}))
    const comment = await replyToListingComment(id, commentId, user.id, body?.body)
    return NextResponse.json({ comment }, { headers: CORS })
  } catch (err) {
    return commentErrorResponse(err, 'PUT /api/local/listings/:id/comments/:commentId/reply:')
  }
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string; commentId: string }> }) {
  try {
    const { id, commentId } = await ctx.params
    const user = await getUserFromRequest(req)
    if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401, headers: CORS })
    const comment = await deleteListingCommentReply(id, commentId, user.id)
    return NextResponse.json({ comment }, { headers: CORS })
  } catch (err) {
    return commentErrorResponse(err, 'DELETE /api/local/listings/:id/comments/:commentId/reply:')
  }
}
