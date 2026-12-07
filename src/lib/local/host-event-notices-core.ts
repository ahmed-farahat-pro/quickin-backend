// Host event notifications — the pure copy + deep links for the three moments an
// admin decision or a guest action lands on a host:
//
//   1. their host APPLICATION is approved / rejected   (reviewHostApplication)
//   2. a LISTING is approved / rejected                 (adminSetListingApproval, setListingApproval)
//   3. a guest posts a REVIEW on a listing              (reviews.ts)
//      (guest COMMENTS have their own copy in listing-comments-core.ts)
//
// No database, no network: `node --test` loads this file directly. db.ts and
// reviews.ts import it; never the reverse.
//
// The `link` of a notification is a relative WEB path, and the apps map it
// (iOS NotificationLinkRules.swift, Android NotificationLinkRules.kt):
//   /explore/<id>[#reviews|#comments] → that listing (both apps open the listing)
//   /host, /host/<id>/edit            → host dashboard on mobile (only the web has
//                                       a per-listing editor route)
//   /verify-id                        → ID verification
//   /account                          → profile
// So every link chosen here must start with one of those, or the tap opens nothing.

export interface HostNotice {
  /** Stored in notifications.type — the apps key small behaviours off it. */
  type: string
  /** In-app feed title + body. */
  title: string
  body: string
  /** Phone push copy (shorter). */
  pushTitle: string
  pushBody: string
  link: string
  /** Optional email; omitted when the event should not email. */
  email?: { subject: string; heading: string; paragraphs: string[]; ctaLabel: string }
}

const quoted = (t: string | null | undefined, fallback: string) => {
  const s = (t ?? '').toString().trim()
  return s ? `“${s}”` : fallback
}

/** The public listing page — where an approved listing is shown off. */
export function listingLink(listingId: string): string {
  return `/explore/${listingId}`
}

/** The listing page scrolled to its guest reviews. */
export function listingReviewsLink(listingId: string): string {
  return `/explore/${listingId}#reviews`
}

/** The host's editor for one listing (web); mobile falls back to the dashboard. */
export function listingEditLink(listingId: string): string {
  return `/host/${listingId}/edit`
}

/**
 * Host application decided. `verifiedIdentity` = the ID that came with the
 * application was approved in the same decision; without it the new host still
 * can't publish, so the tap goes to ID verification instead of the dashboard.
 */
export function hostApplicationNotice(
  action: 'approve' | 'reject',
  opts: { verifiedIdentity?: boolean; note?: string | null } = {},
): HostNotice {
  if (action === 'approve') {
    const verified = !!opts.verifiedIdentity
    return {
      type: 'host_approved',
      title: 'You are now a host! 🎉',
      body: verified
        ? 'Your host application was approved — you can now list your space and accept guests.'
        : 'Your host application was approved. Verify your identity to start publishing listings.',
      pushTitle: 'Host account approved 🎉',
      pushBody: verified ? 'You can now list your space on Quick In.' : 'One step left: verify your identity.',
      link: verified ? '/host' : '/verify-id',
      email: {
        subject: 'Your Quick In host account is approved 🎉',
        heading: 'Welcome to hosting',
        paragraphs: [
          'Your host application was approved.',
          verified
            ? 'You can now add your apartment or chalet and start accepting guests.'
            : 'One step left: verify your identity, then you can publish your first listing.',
        ],
        ctaLabel: verified ? 'Open host dashboard' : 'Verify your identity',
      },
    }
  }
  const note = (opts.note ?? '').toString().trim()
  return {
    type: 'host_rejected',
    title: 'Host application update',
    body: note ? `Your application needs attention: ${note}` : 'Your host application was not approved this time.',
    pushTitle: 'Host application update',
    pushBody: note ? 'Your application needs attention — tap to see why.' : 'Your host application was not approved.',
    link: '/account',
  }
}

/**
 * Listing decided. Approval opens the LIVE listing (what guests now see);
 * rejection opens its editor, since the host's next move is to fix it.
 * `rejectionBody` is the already-composed reason (listingRejectionMessage) so the
 * notification and the badge on /host can never word it differently.
 */
export function listingDecisionNotice(
  action: 'approve' | 'reject',
  listingId: string,
  listingTitle: string | null | undefined,
  rejectionBody?: string,
): HostNotice {
  const name = quoted(listingTitle, 'Your listing')
  if (action === 'approve') {
    return {
      type: 'listing_approved',
      title: 'Your listing is approved 🎉',
      body: `${name} was approved and is now live — guests can find and book it.`,
      pushTitle: 'Listing approved 🎉',
      pushBody: `${name} is now live.`,
      link: listingLink(listingId),
      email: {
        subject: 'Your Quick In listing is approved 🎉',
        heading: 'Your listing is live',
        paragraphs: [`${name} has been approved and is now visible to guests on Quick In.`],
        ctaLabel: 'View your listing',
      },
    }
  }
  return {
    type: 'listing_rejected',
    title: 'Listing needs changes',
    body: rejectionBody || `${name} was not approved yet.`,
    pushTitle: 'Listing needs changes',
    pushBody: `${name} — tap to see what to fix.`,
    link: listingEditLink(listingId),
  }
}

/** A guest left a star review on one of the host's listings. */
export function newReviewNotice(listingId: string, listingTitle: string | null | undefined, rating: number): HostNotice {
  const name = quoted(listingTitle, 'your listing')
  const stars = Math.max(1, Math.min(5, Math.round(Number(rating) || 0)))
  return {
    type: 'new_review',
    title: 'New guest review ⭐',
    body: `A guest left a ${stars}★ review on ${name}.`,
    pushTitle: 'New review ⭐',
    pushBody: `${stars}★ on ${name}`,
    link: listingReviewsLink(listingId),
  }
}

/**
 * "1 guest" / "N guests" — the headcount a host sees on a booking request.
 * Anything that isn't a positive whole number reads as 1: a booking always has
 * at least one guest (createBooking floors adults at 1).
 */
export function guestCountLabel(guests: unknown): string {
  const n = Math.floor(Number(guests))
  const count = Number.isFinite(n) && n >= 1 ? n : 1
  return count === 1 ? '1 guest' : `${count} guests`
}

/**
 * A guest requested one of the host's listings (createBooking). The headcount
 * leads every channel — in-app, push and email — so the host knows how many
 * people are coming before opening the request.
 */
export function bookingRequestNotice(input: {
  guests: unknown
  listingTitle: string | null | undefined
  checkIn: string
  checkOut: string
}): HostNotice {
  const who = guestCountLabel(input.guests)
  const title = (input.listingTitle ?? '').toString().trim() || 'your listing'
  return {
    type: 'booking_request',
    title: 'New booking request',
    body: `${who} requested ${title}`,
    pushTitle: 'New booking request',
    pushBody: `${who} · ${title} · ${input.checkIn} → ${input.checkOut}`,
    link: '/host',
    email: {
      subject: 'New booking request — Quick In',
      heading: 'You have a new booking request',
      paragraphs: [
        `${who} requested <strong>${title}</strong>.`,
        `Dates: ${input.checkIn} → ${input.checkOut}.`,
        'Open your host dashboard to confirm or decline.',
      ],
      ctaLabel: 'Open host dashboard',
    },
  }
}
