// Profile completion — the mandatory information EVERY account must have on
// file, whenever it was created (added 2026-12-02).
//
// signup-identity-core only gates accounts created after the 2026-11-13 cutover
// (`users.identity_required`, never back-filled). This module closes the gap for
// the accounts that existed before it: an account missing any of
//   - full_name  — a non-blank name on the profile,
//   - phone      — a phone number on the profile,
//   - id_document — an ID on file (pending counts; rejected counts as "on file",
//                   the booking block below handles it),
//   - payout     — a payout destination, for APPROVED HOSTS only,
// is held on the clients' blocking "Complete your profile" screen, and the API
// refuses four NEW actions until it is complete: booking, creating/publishing a
// listing, posting listing comments (and host replies), and applying to host.
// Work already in flight keeps running — published listings stay live, hosts
// may accept/decline, guests may pay for or cancel bookings they already made.
//
// No runtime imports, so `node --test` can import this file directly.

export type ProfileField = 'full_name' | 'phone' | 'id_document' | 'payout'

/** Display/validation order — the clients render the form in this order. */
export const PROFILE_FIELDS: readonly ProfileField[] = ['full_name', 'phone', 'id_document', 'payout']

/** The new actions an incomplete profile may not take. */
export type ProfileGatedAction = 'book' | 'create_listing' | 'publish_listing' | 'comment' | 'host_apply'

export const PROFILE_INCOMPLETE_CODE = 'profile_incomplete' as const

export const PROFILE_INCOMPLETE_MESSAGE =
  'Please complete your profile information to continue using the application. ' +
  'Some features will remain unavailable until all required information is provided.'

export interface ProfileCompletionInput {
  fullName: unknown
  phone: unknown
  /** Status of the latest id_verifications row ('unverified' / null when none). */
  verificationStatus: unknown
  /** Approved host (is_host OR role='host'). */
  isHost: unknown
  /** A usable payout destination is on file (getPayoutMethod !== null). */
  hasPayout: unknown
}

/** Carried by /api/auth/me, every auth response and GET /api/local/account/profile-completion. */
export interface ProfileCompletion {
  profile_complete: boolean
  profile_missing: ProfileField[]
}

const filled = (v: unknown) => typeof v === 'string' && v.trim().length > 0

function hasDocument(v: unknown): boolean {
  const s = String(v ?? '').trim()
  return s === 'pending' || s === 'verified' || s === 'rejected'
}

export function profileCompletion(input: ProfileCompletionInput): ProfileCompletion {
  const missing: ProfileField[] = []
  if (!filled(input.fullName)) missing.push('full_name')
  if (!filled(input.phone)) missing.push('phone')
  if (!hasDocument(input.verificationStatus)) missing.push('id_document')
  if (input.isHost === true && input.hasPayout !== true) missing.push('payout')
  return { profile_complete: missing.length === 0, profile_missing: missing }
}

/** The refusal an action gets, or null when it may go ahead. */
export function profileActionBlock(
  state: ProfileCompletion,
  _action: ProfileGatedAction
): { code: typeof PROFILE_INCOMPLETE_CODE; message: string; missing: ProfileField[] } | null {
  if (state.profile_complete) return null
  return { code: PROFILE_INCOMPLETE_CODE, message: PROFILE_INCOMPLETE_MESSAGE, missing: state.profile_missing }
}

/**
 * Reactivating (republishing) a listing is gated; taking one off the market is
 * not — a host must always be able to stop taking bookings.
 */
export function visibilityChangeIsGated(nextPublished: boolean): boolean {
  return nextPublished === true
}

/**
 * Which fields a completion request must carry: exactly what is missing. Fields
 * already on file are ignored if sent, so a client can never overwrite them here
 * (the profile editor is the place for that).
 */
export function fieldsToCollect(state: ProfileCompletion): ProfileField[] {
  return PROFILE_FIELDS.filter((f) => state.profile_missing.includes(f))
}

/** id_verifications.source for a document filed from this screen. */
export const PROFILE_COMPLETION_SOURCE = 'profile_completion' as const
