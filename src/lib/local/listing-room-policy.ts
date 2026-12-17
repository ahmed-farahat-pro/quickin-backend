// =============================================================================
// LISTING ROOM POLICY — renting one room, not the whole place
// =============================================================================
// Added 2026-12-16. A host may list a single PRIVATE room in a home they share
// (the guest gets a bedroom of their own; the rest of the home is shared). It is
// modelled as one more property type, 'Room', beside Apartment, Villa and the
// rest — product chose that over a separate "entire place / room" column, so no
// migration was needed and every existing property_type filter, picker and
// label already carries it.
//
// A room has two rules the other types do not:
//
//   1. Exactly ONE bedroom — the room itself. That lives in
//      listing-capacity-policy.ts's per-type table (room: 1), next to Studio.
//   2. The host MUST say whether the bathroom is private or shared. A guest
//      cannot judge a room without knowing that, and it is the one question a
//      whole-place listing never has to answer.
//
// The bathroom answer is stored as ONE of two amenity tags — 'Private bathroom'
// or 'Shared bathroom' — in the listing's existing `amenities text[]`. That is
// why there is no new column: amenities already travel to every surface, are
// already shown on the listing page, and are already filterable.
//
// A listing that is NOT a room never carries either tag: switching a room back
// to an Apartment drops it, because "Shared bathroom" on a whole apartment is
// simply untrue. `normalizeRoomAmenities` does that, and the API runs it on every
// write that touches the type or the amenities.
//
// Pure logic, no imports, so the same code runs in `db.ts`, in the web forms and
// under `node --test`. Byte-identical to the web repo's copy — see
// scripts/check-listing-room-policy-parity.mjs. Mirrored by hand into
// iOS `ListingRoomPolicy.swift` and Android `ListingRoomPolicy.kt`.
// =============================================================================

/** The stored property_type for a private-room listing. English, like every type. */
export const ROOM_PROPERTY_TYPE = 'Room'

/** The amenity tag a room carries when the guest has a bathroom of their own. */
export const PRIVATE_BATHROOM = 'Private bathroom'

/** The amenity tag a room carries when the bathroom is shared with others. */
export const SHARED_BATHROOM = 'Shared bathroom'

/** Both tags, in the order a picker shows them. */
export const ROOM_BATHROOM_TAGS = [PRIVATE_BATHROOM, SHARED_BATHROOM] as const

export type RoomBathroom = 'private' | 'shared'

export type RoomProblemCode = 'bathroomRequired' | 'bathroomConflict'

export interface RoomProblem {
  code: RoomProblemCode
}

const fold = (v: unknown): string => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

/** True when the property type is a private room (any casing). */
export function isRoomPropertyType(propertyType: unknown): boolean {
  return fold(propertyType) === ROOM_PROPERTY_TYPE.toLowerCase()
}

/** True when an amenity name is one of the two bathroom tags (any casing). */
export function isRoomBathroomTag(amenity: unknown): boolean {
  const a = fold(amenity)
  return a === PRIVATE_BATHROOM.toLowerCase() || a === SHARED_BATHROOM.toLowerCase()
}

/**
 * Which bathroom the amenities say, or null when they say neither — or BOTH,
 * which is not an answer either. Non-array input reads as "nothing said".
 */
export function roomBathroomOf(amenities: unknown): RoomBathroom | null {
  if (!Array.isArray(amenities)) return null
  let priv = false
  let shared = false
  for (const a of amenities) {
    const f = fold(a)
    if (f === PRIVATE_BATHROOM.toLowerCase()) priv = true
    else if (f === SHARED_BATHROOM.toLowerCase()) shared = true
  }
  if (priv === shared) return null
  return priv ? 'private' : 'shared'
}

/** The amenity tag for a bathroom choice. */
export function roomBathroomTag(choice: RoomBathroom): string {
  return choice === 'private' ? PRIVATE_BATHROOM : SHARED_BATHROOM
}

/**
 * The amenities with the bathroom tags replaced by `choice` (or removed, for
 * null). Every other amenity keeps its place; the chosen tag goes last.
 */
export function withRoomBathroom(amenities: readonly string[], choice: RoomBathroom | null): string[] {
  const out = amenities.filter((a) => !isRoomBathroomTag(a))
  if (choice) out.push(roomBathroomTag(choice))
  return out
}

/**
 * The amenities to STORE for a listing of this type: a room keeps its one
 * bathroom tag in canonical spelling; any other type loses both tags.
 * A room with no clear answer keeps what it had — `checkRoomListing` is what
 * refuses that, and it runs first.
 */
export function normalizeRoomAmenities(propertyType: unknown, amenities: readonly string[]): string[] {
  if (!isRoomPropertyType(propertyType)) return withRoomBathroom(amenities, null)
  const choice = roomBathroomOf(amenities)
  return choice ? withRoomBathroom(amenities, choice) : [...amenities]
}

/**
 * Decide a listing's room rule. Returns the problem, or null when acceptable.
 * Anything but a room always passes — the rule has nothing to say about it.
 */
export function checkRoomListing(propertyType: unknown, amenities: unknown): RoomProblem | null {
  if (!isRoomPropertyType(propertyType)) return null
  if (Array.isArray(amenities)) {
    let priv = false
    let shared = false
    for (const a of amenities) {
      const f = fold(a)
      if (f === PRIVATE_BATHROOM.toLowerCase()) priv = true
      else if (f === SHARED_BATHROOM.toLowerCase()) shared = true
    }
    if (priv && shared) return { code: 'bathroomConflict' }
    if (priv || shared) return null
  }
  return { code: 'bathroomRequired' }
}

/** The plain-English sentence the API returns as `error`. */
export function roomProblemMessage(problem: RoomProblem): string {
  switch (problem.code) {
    case 'bathroomRequired':
      return 'For a room, please say whether the bathroom is private or shared'
    case 'bathroomConflict':
      return 'A room’s bathroom is either private or shared — choose one'
  }
}

/** One-shot: the message to show, or null when the listing is acceptable. */
export function validateRoomListing(propertyType: unknown, amenities: unknown): string | null {
  const problem = checkRoomListing(propertyType, amenities)
  return problem ? roomProblemMessage(problem) : null
}
