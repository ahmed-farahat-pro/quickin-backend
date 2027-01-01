import { scryptSync, randomBytes, timingSafeEqual, createHmac, randomInt } from 'node:crypto'
import { NextResponse } from 'next/server'
import { pool } from './pool'
import { blockedLoginBody, BLOCKED_STATUS_CODE, isActiveStatus } from './account-status-core'
import { pickLoginRow as pickLoginRowCore, blockedRowAmong as blockedRowAmongCore, LOGIN_ROW_ORDER_SQL } from './login-row-core'
import { guardContent } from './moderation'

// Local auth — no Supabase. Postgres via node-postgres (Vercel/Neon-ready),
// password hashing via node:crypto (scrypt), stateless HMAC-signed tokens.
// Roles: 'user' | 'host' | 'admin'. Email verified via 6-digit OTP on sign-up.

const SECRET = process.env.AUTH_SECRET || 'quickin-local-dev-secret-change-me'

export type Role = 'user' | 'host' | 'admin'

export interface User {
  id: string
  email: string
  full_name: string | null
  provider: string
  avatar_url: string | null
  role: string
}

// ---- Password hashing (scrypt) ----------------------------------------------
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(password, salt, 64).toString('hex')
  return `${salt}:${hash}`
}

export function verifyPassword(password: string, stored: string | null): boolean {
  if (!stored || !stored.includes(':')) return false
  const [salt, hash] = stored.split(':')
  const expected = Buffer.from(hash, 'hex')
  const actual = scryptSync(password, salt, 64)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

// ---- One-time passcode (email verification) ---------------------------------
export const OTP_TTL_MS = 10 * 60 * 1000 // 10 minutes

/** Cryptographically-random 6-digit numeric code, zero-padded. */
export function generateOtp(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}

// ---- Stateless HMAC token ----------------------------------------------------
export function signToken(payload: { sub: string; email: string; role?: string }): string {
  const body = Buffer.from(
    JSON.stringify({ sub: payload.sub, email: payload.email, role: payload.role || 'user', iat: 0 })
  ).toString('base64url')
  const sig = createHmac('sha256', SECRET).update(body).digest('base64url')
  return `${body}.${sig}`
}

export function verifyToken(token: string): { sub: string; email: string; role: string } | null {
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [body, sig] = parts
  const expected = createHmac('sha256', SECRET).update(body).digest('base64url')
  if (sig !== expected) return null
  try {
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString())
    return { sub: claims.sub, email: claims.email, role: claims.role || 'user' }
  } catch {
    return null
  }
}

/** Resolve the signed-in user from a request — Bearer header (mobile) or qk_token cookie (web). */
export async function getUserFromRequest(
  req: Request
): Promise<{ id: string; email: string; role: string } | null> {
  const auth = req.headers.get('authorization') || ''
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : null
  const cookie = req.headers.get('cookie') || ''
  const m = cookie.match(/(?:^|;\s*)qk_token=([^;]+)/)
  const cookieToken = m ? decodeURIComponent(m[1]) : null
  const token = bearer || cookieToken
  if (!token) return null
  const claims = verifyToken(token)
  if (!claims) return null
  // Hardcoded admin token has no DB row — and must stay above the status check, so
  // the ops operator can never be locked out by it.
  if (claims.role === 'admin' && claims.sub === 'admin') {
    return { id: 'admin', email: claims.email, role: 'admin' }
  }
  // Resolve by id (sub) — email is no longer unique now that one email can have
  // a separate guest AND host account.
  const row = await getUserById(claims.sub)
  if (!row) return null
  // D3/D4: tokens are stateless 30-day HMACs with no session table and no
  // revocation, so a blocked or removed account can only be stopped by re-reading
  // its status on every request — which this lookup already does. Returning null
  // (→ each caller's 401) means no route can forget to handle a status it never
  // sees: the failure mode is "signed out", never "still allowed".
  if (!isActiveStatus(row.account_status)) return null
  return { id: row.id, email: row.email, role: row.role }
}

// ---- User operations (parameterized pg) -------------------------------------
const USER_COLS = `id, email, full_name, provider, avatar_url, role`

export interface UserRow {
  id: string
  email: string
  password_hash: string | null
  full_name: string | null
  provider: string
  avatar_url: string | null
  role: string
  email_verified: boolean
  /** D3/D4 lifecycle — 'active' | 'blocked' | 'removed'. Written only by /ops in
   *  the web project; read here to refuse blocked and removed accounts. */
  account_status: string
}

export async function getUserRowByEmail(email: string): Promise<UserRow | null> {
  const { rows } = await pool.query(
    `SELECT id, email, password_hash, full_name, provider, avatar_url, role, email_verified,
            COALESCE(account_status, 'active') AS account_status
     FROM users WHERE lower(email) = lower($1) ORDER BY (role = 'user') DESC LIMIT 1`,
    [email]
  )
  return rows[0] ?? null
}

/** Every row for an address, most-canonical first. `migrate-split-accounts.mjs` keyed
 *  uniqueness on (lower(email), role) instead of email, so one address can own several
 *  rows and "the user with this email" is genuinely ambiguous. Ordered so callers that
 *  want a single row get a STABLE one rather than whatever the heap returns. */
export async function getUserRowsByEmail(email: string): Promise<UserRow[]> {
  const { rows } = await pool.query(
    `SELECT id, email, password_hash, full_name, provider, avatar_url, role, email_verified,
            COALESCE(account_status, 'active') AS account_status
     FROM users WHERE lower(email) = lower($1)
     ${LOGIN_ROW_ORDER_SQL}`,
    [email]
  )
  return rows
}

/**
 * Resolve the account an email+password pair actually belongs to.
 *
 * Sign-in must NOT pick one row and test the password only against that one. Because an
 * address can own several rows (see getUserRowsByEmail), picking first and verifying
 * second means the password is checked against a row that may not be the one holding it
 * — and the web and mobile APIs disambiguated differently, so identical credentials
 * signed in on quickin-frontend and were rejected with "Invalid email or password" by
 * this project, i.e. only on iOS/Android. Verify against every row instead; the
 * credentials decide, so both clients now agree no matter how the duplicates are laid out.
 *
 * Falls back to the canonical row when nothing matches, so the wrong-password path and
 * its 401 are unchanged.
 */
export function pickLoginRow(rows: UserRow[], password: string): UserRow | null {
  return pickLoginRowCore(rows, r => verifyPassword(password, r.password_hash))
}

/** The row that decides whether an address may sign in at all. /ops suspends a single
 *  row by id, so with duplicates present a block could otherwise be sidestepped by
 *  signing in with a sibling row's password — refuse the address as a whole. */
export function blockedRowAmong(rows: UserRow[]): UserRow | null {
  return blockedRowAmongCore(rows, r => isActiveStatus(r.account_status))
}

/**
 * Gate for every route that MINTS a token or sends account mail — login, verify-otp,
 * resend-otp, signup, the social providers and password reset. `getUserFromRequest`
 * covers already-authenticated requests; these run before there is a session, so
 * without their own check a blocked user could log in again for a fresh 30-day token
 * and only discover the block on their next call.
 *
 * Returns null when the account may proceed, otherwise the response to return as-is.
 * The 403 body deliberately carries no `needsVerification` — see blockedLoginBody
 * for why that matters to the iOS and Android clients.
 */
export function blockedAccountResponse(
  status: string | null | undefined,
  headers: Record<string, string>,
): NextResponse | null {
  if (isActiveStatus(status)) return null
  return NextResponse.json(blockedLoginBody(status), { status: BLOCKED_STATUS_CODE, headers })
}

/** Look up the account for a specific (email, role). One email can have a separate
 *  guest and host account, so role is required to disambiguate. */
export async function getUserRowByEmailRole(email: string, role: string): Promise<UserRow | null> {
  const r = role === 'host' ? 'host' : 'user'
  const { rows } = await pool.query(
    `SELECT id, email, password_hash, full_name, provider, avatar_url, role, email_verified,
            COALESCE(account_status, 'active') AS account_status
     FROM users WHERE lower(email) = lower($1) AND role = $2`,
    [email, r]
  )
  return rows[0] ?? null
}

/** Resolve a user by id (the token's sub) — the unambiguous key. */
export async function getUserById(id: string): Promise<UserRow | null> {
  if (!/^[0-9a-fA-F-]{36}$/.test(id)) return null
  const { rows } = await pool.query(
    `SELECT id, email, password_hash, full_name, provider, avatar_url, role, email_verified,
            COALESCE(account_status, 'active') AS account_status
     FROM users WHERE id = $1`,
    [id]
  )
  return rows[0] ?? null
}

/** Create a verified email/password user immediately (used by legacy callers / seeds). */
export async function createUser(args: {
  email: string
  passwordHash: string
  fullName: string
  role?: string
}): Promise<User> {
  const { rows } = await pool.query(
    `INSERT INTO users (email, password_hash, full_name, provider, role, email_verified)
     VALUES ($1, $2, $3, 'email', $4, true)
     RETURNING ${USER_COLS}`,
    [args.email, args.passwordHash, args.fullName, args.role === 'host' ? 'host' : 'user']
  )
  if (!rows[0]) throw new Error('Failed to create user')
  return rows[0] as User
}

/** Promote a user to a new role — e.g. a verified guest who later registers "as a
 *  host" keeps the same account/email and just gains hosting. Returns the updated row. */
export async function setUserRole(id: string, role: Role): Promise<User> {
  const { rows } = await pool.query(
    `UPDATE users SET role = $2 WHERE id = $1 RETURNING ${USER_COLS}`,
    [id, role]
  )
  if (!rows[0]) throw new Error('Failed to update role')
  return rows[0] as User
}

export interface Profile {
  id: string
  email: string
  full_name: string | null
  role: string
  provider: string
  avatar_url: string | null
  bio: string | null
  age: number | null
  id_document: string | null
  phone: string | null
  country: string | null
  verification_status: string
  /** Hosts may change their phone but never clear it — see host-contact-core. */
  phone_required: boolean
}

/** The signed-in user's full profile (incl. phone) — only ever returned to themselves. */
export async function getFullProfile(id: string): Promise<Profile | null> {
  const { rows } = await pool.query(
    `SELECT id, email, full_name, role, provider, avatar_url, bio, age, id_document, phone, country,
            COALESCE(verification_status, 'unverified') AS verification_status,
            (COALESCE(is_host, false) = true OR role = 'host') AS phone_required
       FROM users WHERE id = $1`,
    [id]
  )
  return (rows[0] as Profile) ?? null
}

/** Update editable profile fields (name, bio, avatar, age, phone, country).
 *  COALESCE keeps any field the caller omits (passes null).
 *
 *  `id_document` is deliberately NOT here. It is identity, and it is only written by
 *  an approved change request (see reviewIdChangeRequest / id-change-core.ts). Leaving
 *  it on this helper would mean any future caller could quietly reopen the hole the
 *  request queue was built to close. */
export async function updateProfile(
  id: string,
  fields: {
    fullName?: string | null
    bio?: string | null
    avatarUrl?: string | null
    age?: number | null
    phone?: string | null
    country?: string | null
  }
): Promise<Profile | null> {
  // Name and bio are shown to the other party in every thread, so they're a way
  // to publish a number without ever typing it into chat. `phone` is exempt on
  // purpose: it is the user's own number, only ever returned to themselves.
  if (fields.fullName != null) await guardContent(id, fields.fullName, 'profile')
  if (fields.bio != null) await guardContent(id, fields.bio, 'profile')

  // Only the columns actually submitted are written, and a submitted null CLEARS.
  //
  // Every column here used to be written as `COALESCE($n, col)`, which reads NULL
  // as "leave this alone" — so there was no way to say "remove it". Both mobile
  // apps send an explicit null meaning exactly that (see readProfilePatch), and
  // the SQL quietly ignored them: removing your photo or clearing your bio was a
  // no-op on every client. Building the SET list from the keys present is what
  // lets absent and cleared mean two different things.
  const sets: string[] = []
  const values: unknown[] = [id]
  const set = (column: string, value: unknown) => {
    values.push(value)
    sets.push(`${column} = $${values.length}`)
  }
  // A name is the one column that never clears — everyone has one, and
  // name-policy refuses an empty one before it reaches here.
  if (fields.fullName != null) set('full_name', fields.fullName)
  if (fields.age !== undefined) set('age', fields.age)
  if (fields.phone !== undefined) set('phone', fields.phone)
  if (fields.bio !== undefined) set('bio', fields.bio)
  if (fields.avatarUrl !== undefined) set('avatar_url', fields.avatarUrl)
  if (fields.country !== undefined) set('country', fields.country)

  // A save that submitted nothing writable is not an error — it just reads back.
  if (sets.length) {
    await pool.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1`, values)
  }
  return getFullProfile(id)
}

// ---- Password reset (forgot password) + change password ---------------------

/** Put a reset OTP on the (email, role) account. True if a row matched. */
export async function setResetOtp(email: string, otp: string, otpExpires: Date, role?: string): Promise<boolean> {
  const useRole = role === 'user' || role === 'host'
  const { rowCount } = await pool.query(
    `UPDATE users SET otp_code = $2, otp_expires_at = $3
      WHERE lower(email) = lower($1) ${useRole ? 'AND role = $4' : ''}`,
    useRole ? [email, otp, otpExpires.toISOString(), role] : [email, otp, otpExpires.toISOString()]
  )
  return (rowCount ?? 0) > 0
}

/** Verify a reset OTP and set the new password. Returns the user on success (also
 *  marks the email verified, since they proved control of the inbox), else null. */
export async function resetPasswordWithOtp(
  email: string,
  code: string,
  passwordHash: string,
  passwordPlain: string,
  role?: string
): Promise<User | null> {
  const useRole = role === 'user' || role === 'host'
  const { rows } = await pool.query(
    `SELECT id, otp_code, otp_expires_at, COALESCE(account_status, 'active') AS account_status FROM users
      WHERE lower(email) = lower($1) ${useRole ? 'AND role = $2' : ''}
      ORDER BY (otp_code = ${useRole ? '$3' : '$2'}) DESC LIMIT 1`,
    useRole ? [email, role, code] : [email, code]
  )
  const r = rows[0]
  // A blocked or removed account can't reset its way back in. Failing as "invalid
  // code" rather than plumbing a distinct error is deliberate: login already refuses
  // them with the real reason, and this path must not become a way to probe status.
  if (r && !isActiveStatus(r.account_status)) return null
  if (!r || !r.otp_code || r.otp_code !== code) return null
  if (r.otp_expires_at && new Date(r.otp_expires_at).getTime() < Date.now()) return null
  const { rows: updated } = await pool.query(
    `UPDATE users SET password_hash = $2, password_plain = $3, otp_code = null,
            otp_expires_at = null, email_verified = true
      WHERE id = $1 RETURNING ${USER_COLS}`,
    [r.id, passwordHash, passwordPlain]
  )
  return (updated[0] as User) ?? null
}

/** Change password for a signed-in user who supplies their CURRENT password. */
export async function changePassword(
  id: string,
  currentPassword: string,
  newPasswordHash: string,
  newPasswordPlain: string
): Promise<boolean> {
  const { rows } = await pool.query(`SELECT password_hash FROM users WHERE id = $1`, [id])
  const r = rows[0]
  if (!r || !verifyPassword(currentPassword, r.password_hash)) return false
  await pool.query(
    `UPDATE users SET password_hash = $2, password_plain = $3 WHERE id = $1`,
    [id, newPasswordHash, newPasswordPlain]
  )
  return true
}

/** Create an UNVERIFIED user awaiting email OTP verification. */
export async function createPendingUser(args: {
  email: string
  passwordHash: string
  passwordPlain?: string // PROTOTYPE: stored so the admin can display it
  fullName: string
  role: string
  otp: string
  otpExpires: Date
  country?: string | null
  /** Already normalized by phone-core. Required since signup-identity-core. */
  phone: string
}): Promise<string> {
  // identity_required marks the account as created under the signup identity
  // rule — see signup-identity-core; approval_required holds it as pending until
  // an admin accepts it (account-approval-core). Returns the id so signup can file the ID.
  const { rows } = await pool.query(
    `INSERT INTO users (email, password_hash, password_plain, full_name, provider, role, email_verified, otp_code, otp_expires_at, country, phone, identity_required, approval_required)
     VALUES ($1, $2, $3, $4, 'email', $5, false, $6, $7, $8, $9, true, true)
     RETURNING id`,
    [args.email, args.passwordHash, args.passwordPlain ?? null, args.fullName, args.role, args.otp, args.otpExpires.toISOString(), args.country ?? null, args.phone]
  )
  return rows[0].id as string
}

/**
 * True when another account already holds this (normalized) phone number.
 * Accounts whose email was never verified don't count: an abandoned signup
 * must not squat on a number. `exceptEmail` lets a re-signup keep its own.
 */
export async function phoneTakenByOther(phone: string, exceptEmail: string): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT 1 FROM users
      WHERE phone = $1 AND lower(email) <> lower($2) AND email_verified = true
      LIMIT 1`,
    [phone, exceptEmail]
  )
  return rows.length > 0
}

/** Store the phone + identity requirement on an account (re-signup, Google completion). */
export async function setUserPhone(userId: string, phone: string): Promise<void> {
  await pool.query(`UPDATE users SET phone = $2, identity_required = true WHERE id = $1`, [userId, phone])
}

/** Hold an account as pending until an admin accepts it (account-approval-core).
 *  For a re-signup on an address whose email was never verified: that person is
 *  signing up now, whenever the abandoned row was first written. */
export async function requireAccountApproval(userId: string): Promise<void> {
  await pool.query(`UPDATE users SET approval_required = true WHERE id = $1`, [userId])
}

/** Refresh the OTP (and optionally details) for a still-unverified account. Returns true if a row matched. */
export async function setUserOtp(args: {
  email: string
  otp: string
  otpExpires: Date
  passwordHash?: string
  passwordPlain?: string
  fullName?: string
  role?: string
  country?: string | null
}): Promise<boolean> {
  const { rowCount } = await pool.query(
    `UPDATE users
        SET otp_code = $2,
            otp_expires_at = $3,
            password_hash = COALESCE($4, password_hash),
            password_plain = COALESCE($5, password_plain),
            full_name = COALESCE($6, full_name),
            role = COALESCE($7, role),
            country = COALESCE($8, country)
      WHERE lower(email) = lower($1) AND email_verified = false
        AND ($7::text IS NULL OR role = $7)`,
    [args.email, args.otp, args.otpExpires.toISOString(), args.passwordHash ?? null, args.passwordPlain ?? null, args.fullName ?? null, args.role ?? null, args.country ?? null]
  )
  return (rowCount ?? 0) > 0
}

/**
 * Arm an OTP on an ALREADY-VERIFIED account for a role change it must confirm by
 * email (a guest registering "as a host"). Does NOT touch role/password/verified
 * yet — verifyUserOtp promotes role := pending_role only once the code is entered,
 * so nobody can gain hosting (or reset anything) just by knowing the email.
 */
export async function setPendingRoleOtp(args: {
  email: string
  pendingRole: Role
  otp: string
  otpExpires: Date
  fullName?: string
}): Promise<boolean> {
  const { rowCount } = await pool.query(
    `UPDATE users
        SET pending_role = $2,
            otp_code = $3,
            otp_expires_at = $4,
            full_name = COALESCE($5, full_name)
      WHERE lower(email) = lower($1)`,
    [args.email, args.pendingRole, args.otp, args.otpExpires.toISOString(), args.fullName ?? null]
  )
  return (rowCount ?? 0) > 0
}

/** Validate an OTP and activate that (email, role) account. When an email has both
 *  a guest and a host account, `role` scopes it; otherwise the row whose OTP matches
 *  the submitted code is chosen. */
export async function verifyUserOtp(email: string, code: string, role?: string): Promise<User | null> {
  const useRole = role === 'user' || role === 'host'
  const { rows } = await pool.query(
    `SELECT id, otp_code, otp_expires_at, email_verified,
            COALESCE(account_status, 'active') AS account_status FROM users
      WHERE lower(email) = lower($1) ${useRole ? 'AND role = $3' : ''}
      ORDER BY (otp_code = $2) DESC, email_verified ASC
      LIMIT 1`,
    useRole ? [email, code, role] : [email, code]
  )
  const r = rows[0]
  if (!r) return null
  // Verifying an email must not resurrect a blocked or removed account — note the
  // early-return below hands back the user whenever email_verified is already true.
  if (!isActiveStatus(r.account_status)) return null
  if (r.email_verified) {
    const u = await pool.query(`SELECT ${USER_COLS} FROM users WHERE id = $1`, [r.id])
    return (u.rows[0] as User) ?? null
  }
  const otpOk =
    !!r.otp_code &&
    r.otp_code === code &&
    !(r.otp_expires_at && new Date(r.otp_expires_at).getTime() < Date.now())
  if (!otpOk) return null
  const { rows: updated } = await pool.query(
    `UPDATE users SET email_verified = true, otp_code = null, otp_expires_at = null
      WHERE id = $1 RETURNING ${USER_COLS}`,
    [r.id]
  )
  return (updated[0] as User) ?? null
}

/** Upsert a social (google) user — provider already verified the email. */
export async function upsertSocialUser(args: {
  email: string
  fullName: string
  provider: 'google'
  avatarUrl?: string
  role?: string
}): Promise<User> {
  const role = args.role === 'host' ? 'host' : 'user'
  // One (email, role) account. Update the matching role's row if it exists, else insert.
  const existing = await pool.query(
    `SELECT id FROM users WHERE lower(email) = lower($1) AND role = $2`,
    [args.email, role]
  )
  if (existing.rows[0]) {
    const { rows } = await pool.query(
      `UPDATE users SET full_name = COALESCE(full_name, $2),
              avatar_url = COALESCE($3, avatar_url), email_verified = true
        WHERE id = $1 RETURNING ${USER_COLS}`,
      [existing.rows[0].id, args.fullName, args.avatarUrl || null]
    )
    return rows[0] as User
  }
  // A first Google sign-in brings no phone or ID — identity_required sends the
  // new account to the clients' "Complete your account" screen (signup-identity-core),
  // and approval_required keeps it pending until an admin accepts it.
  const { rows } = await pool.query(
    `INSERT INTO users (email, full_name, provider, avatar_url, role, email_verified, identity_required, approval_required)
     VALUES ($1, $2, $3, $4, $5, true, true, true) RETURNING ${USER_COLS}`,
    [args.email, args.fullName, args.provider, args.avatarUrl || null, role]
  )
  if (!rows[0]) throw new Error('Failed to upsert social user')
  return rows[0] as User
}


// ---- /ops additions, ported from quickin-frontend 21 Aug 2026 ----

/** Best-effort client IP from proxy headers (Vercel/Next). */
export function clientIp(req: Request): string {
  const xff = req.headers.get('x-forwarded-for')
  if (xff) return xff.split(',')[0].trim()
  return req.headers.get('x-real-ip') || 'local'
}

/**
 * Resolve a user's host state from the database — the single source of truth the
 * clients read on every launch (never a cached local flag).
 *
 * `approved` follows `users.is_host`, NOT the application row, so pre-existing
 * hosts (is_host=true with no application) keep working. One tolerant query: on a
 * pre-migration DB (no host_type / host_applications) it degrades to is_host alone
 * rather than failing the session.
 */

/**
 * Returns null when the action is allowed, or the seconds the caller must wait
 * once [key] exceeds [max] hits within [windowMs]. Best-effort, per-process.
 */
export function rateLimit(key: string, max: number, windowMs: number): number | null {
  const now = Date.now()
  const hit = _buckets.get(key)
  if (!hit || now >= hit.resetAt) {
    _buckets.set(key, { count: 1, resetAt: now + windowMs })
    return null
  }
  if (hit.count >= max) return Math.ceil((hit.resetAt - now) / 1000)
  hit.count++
  return null
}

/** Replace a user's password with a fresh scrypt hash. */

/** Replace a user's password with a fresh scrypt hash. */
export async function updatePassword(userId: string, newPassword: string): Promise<void> {
  const hash = hashPassword(newPassword)
  await pool.query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [userId, hash])
}

const _buckets = new Map<string, Hit>()

/**
 * Returns null when the action is allowed, or the seconds the caller must wait
 * once [key] exceeds [max] hits within [windowMs]. Best-effort, per-process.
 */

type Hit = { count: number; resetAt: number }
