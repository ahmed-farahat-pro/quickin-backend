// Account approval — a new account is PENDING until an admin accepts it.
//
// Accepting is the decision /ops already makes in the ID verification queue:
// approving the ID (or the host application it is linked to) accepts the account.
// There is no second flag to set, so the two can never disagree.
//
// Only accounts created once this shipped carry the requirement.
// `users.approval_required` is set when the row is created and never back-filled,
// so nobody who already had an account is stopped by this module.
//
// A pending account may sign in and browse. It may not book, comment or apply to
// host; creating or publishing a listing already needs a verified ID
// (host-verification-core).
//
// `verificationStatus` here is `users.verification_status`, NOT the latest
// id_verifications row: it stays 'verified' when an accepted user files a new
// document, so replacing an expiring ID does not lock them out again.
//
// No runtime imports, so `node --test` can import this file directly — see
// README → Testing.

export type ApprovalStatus = 'approved' | 'pending' | 'rejected'

/** Codes a client switches on — never the message. A rejected ID reuses
 *  signup-identity-core's code, which shipped apps answer with the re-upload flow. */
export type ApprovalBlockCode = 'account_pending' | 'identity_rejected'

export const ACCOUNT_PENDING_MESSAGE =
  'Your account is awaiting approval. You can browse now, and we will notify you as soon as it is approved.'

export const ACCOUNT_REJECTED_MESSAGE = 'Your ID was not approved. Upload a new one to continue.'

/** Carried by /api/auth/me and every auth response. */
export interface ApprovalState {
  approval_status: ApprovalStatus
}

export function approvalState(input: {
  /** users.approval_required — true only for accounts created after this shipped. */
  approvalRequired: unknown
  /** users.verification_status. */
  verificationStatus: unknown
}): ApprovalState {
  if (input.approvalRequired !== true) return { approval_status: 'approved' }
  const s = String(input.verificationStatus ?? '').trim()
  if (s === 'verified') return { approval_status: 'approved' }
  return { approval_status: s === 'rejected' ? 'rejected' : 'pending' }
}

/** The refusal a gated action gets, or null when it may go ahead. */
export function approvalBlock(state: ApprovalState): { code: ApprovalBlockCode; message: string } | null {
  if (state.approval_status === 'approved') return null
  return state.approval_status === 'rejected'
    ? { code: 'identity_rejected', message: ACCOUNT_REJECTED_MESSAGE }
    : { code: 'account_pending', message: ACCOUNT_PENDING_MESSAGE }
}
