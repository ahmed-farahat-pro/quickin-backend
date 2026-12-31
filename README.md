# QuickIn Backend

Standalone backend (API + data layer + admin) extracted from the QuickIn full-stack app.
Built with **Next.js 16** (App Router) route handlers over **node-postgres (`pg`)** — no Supabase,
no psql CLI in the request path. Deployable to Vercel/Neon or any Node host.

## Run

```bash
npm install
npm run dev        # API at http://localhost:4000
```

- `npm run build` — production build
- `npm run start` — serve the production build on :4000

## Endpoints

| Method | Path | Notes |
| --- | --- | --- |
| GET  | `/api/local/destinations` | The explore **region rail**: all 12 regions in rail order, each `{ name, slug, name_ar, icon, count, sub_areas: [{ id, slug, name, name_ar, km_marker, location_note, count }] }`. A sub-area is a `resorts` row (active, or still holding published listings), ordered by `sort_order` → km marker → name. Empty `sub_areas` = hide the chip row. When a region has chips AND published listings with no catalog resort, a synthetic **Other** chip comes last (`slug: 'other'`, `id: 'other-<region slug>'`, `name_ar: 'أخرى'`) — see *Typed resorts go to Other* below. Public, `s-maxage=60`. Before `migrate-destinations.mjs` runs it degrades to names only. **Since 2026-12-07** the 12 may be followed by host-typed areas (`custom: true`, `icon: 'map-pin'`, `slug` = `areaKey`, `name_ar` = the typed name, no `sub_areas`) and finally one catch-all `{ name: 'Other', slug: 'other', icon: 'compass', custom: true }` for areas /ops hid; see *An area can be typed* below. Pure logic: `destinations-core.ts`, `area-core.ts` |
| GET  | `/api/local/admin/areas` | /ops (module `resorts`): every typed area on any listing `{ key, name, spellings, published, total, status }`, the merge aliases, the 12 `regions`, and `migrated` (false before `migrate-areas.mjs`). |
| POST | `/api/local/admin/areas` | /ops (module `resorts`): `{ action: 'hide' \| 'show' \| 'unalias', area }` or `{ action: 'merge', area, into }` → `{ ok, moved?, into? }`. 400 `{ error, code }` for bad input; `code: 'notMigrated'` before `migrate-areas.mjs`. Audited as `area_<action>`. |
| GET  | `/api/local/listings` | All published listings. Filters: `?region=` (name or slug) `&area=` (sub-area slug — narrows within the region; unknown slug → `[]`; **`other`** = listings with no catalog resort, i.e. what hosts typed themselves) `&location=&guests=&checkIn=YYYY-MM-DD&checkOut=YYYY-MM-DD`. `?minPrice=&maxPrice=` and the price sorts use **`from_price`**, the lowest night shown on the card (see "A card shows the lowest night"). `?sort=` is `recommended` (default) \| `price_asc` \| `price_desc` \| `newest`; **`recommended` ranks by rating + completed bookings** — see Search ranking below |
| GET  | `/api/local/listings/[id]` | One listing by UUID (404 if missing). **404 also when the listing is unpublished** — a listing a host or an operator has taken down stops resolving from a deep link too, not only from search. Its own host still gets it (that is what the dashboard's *View* opens); `?asHost=1` additionally switches to the raw-price projection, and is honoured only for the actual host |
| POST | `/api/local/listings` | Create a listing (approved + identity-verified host). Optional `check_in_time` / `check_out_time` (`"HH:MM"`, 24-hour, 00:00–23:59) — absent means **14:00 / 12:00**, malformed answers **400**. Every listing read (guest and host projection) returns both, and every booking read returns the listing's current `check_in_time` / `check_out_time` (pure logic: `check-times-core.ts`). The response is the listing plus **`pin_warning`** — `null`, or `{code, scope, message}` when the map pin falls outside the `country` / `region` the host chose. It is a **warning**: the listing is created either way. A lat/lng outside ±90/±180 is a different matter and answers **400** |
| PATCH | `/api/local/listings/[id]` | The host edits their listing. Carries the same **`pin_warning`** field, for the same reason — a pin can be dragged into the wrong country from the editor too. Accepts `check_in_time` / `check_out_time` (`"HH:MM"`, 00:00–23:59; omitted = unchanged, invalid = **400**). Like every listing edit they re-queue the listing for review |
| GET  | `/api/local/listings/[id]/calendar` | The listing's day-by-day calendar, `?start=&end=` (**inclusive** of both ends, ≤400 days; defaults to today → +92d). `{ listing_id, currency, commission_rate, base_price, start, end, days[] }` where each day is `{ date, price, source, status }`. `source` is which rung priced the night — `custom` \| `weekend` \| `monthly` \| `base`; `status` is `available` \| `blocked` \| `booked`. **Public, but money-aware:** the listing's host gets their RAW rates plus a `guest_price` companion and the block `note`; everyone else gets only the commission-inclusive figure |
| PUT  | `/api/local/listings/[id]/calendar` | The host prices or opens/closes a set of days: `{ dates: ["YYYY-MM-DD" \| {start,end}], price?, blocked?, note? }` → `{ updated, skipped, calendar }`. `price: <n>` pins that nightly rate, `price: null` **resets** those days to the listing's normal pricing (deletes the rows), and omitting `price` leaves prices alone; `blocked: true/false` closes or opens them. Days held by a reservation come back in **`skipped`** rather than failing the request. 401 unsigned, 403 not the host, 400 on a bad date or price |
| GET  | `/api/local/listings/[id]/ical` | Calendar sync settings, the listing's host only → `{ export_url, feeds: [{ id, name, site, last_synced_at, last_error, blocks }] }`. `site` is a host name; the full imported link is never returned. 401 unsigned, 404 not theirs. See [Calendar sync (iCal)](#calendar-sync-ical) |
| POST | `/api/local/listings/[id]/ical` | `{ action: 'add', url, name? }` connects a calendar (read before it is saved), `{ action: 'sync' }` refreshes them all, `{ action: 'reset' }` replaces the export link. Answers with the settings. A refusal is **400 `{ error, code }`**: `bad_url` \| `unreachable` \| `timeout` \| `too_large` \| `not_calendar` \| `duplicate` \| `too_many` |
| DELETE | `/api/local/listings/[id]/ical?feedId=` | Disconnects a calendar and reopens the nights only it was closing |
| GET  | `/api/ical/[token].ics` | The export other sites import: accepted bookings and host blocks as `text/calendar`. Public, the token is the credential; dates only |
| GET  | `/api/local/profile` | The signed-in user's own profile → `{ id, email, full_name, role, age, id_document, phone, bio, avatar_url, country, … }`. **The user's own `phone` is only ever returned here.** `phone_required` is `true` for hosts — the field must not be shown as optional to them. The one place a *host's* number reaches anyone else is `host_phone` on a paid booking (see *The host's number waits for the money too*) |
| PATCH | `/api/local/profile` | **The one door that writes these columns** — the web account page, iOS and Android all save through it. Any subset of `{ full_name, age, phone, bio, avatar_url, country }`; `fullName` / `avatarUrl` / `Age` are accepted as aliases. **A field you don't send is left alone; a field you send as `null` or `''` is CLEARED** — that is how "remove my photo" works, and see *Absent is not the same as cleared*. `id_document` is read-only (400 `{code:'id_change_required'}` on an attempt to change it); refusals name the input as `field` so a form can put the reason under it. **A host may change their phone but not clear it** → `400 {field:'phone', code:'phone_required'}` |
| GET  | `/api/local/profile/id-change` | The signed-in user's ID number and the state of any request to change it → `{ current, request, can_request, available }`. The request half **degrades**: if `id_change_requests` has not been migrated onto this database the read still answers with the number on file, `request: null` and `available: false`, rather than taking the Edit Profile row down with it |
| POST | `/api/local/profile/id-change` | File a change request: `{ requested_value, doc_type, front, back?, reason? }`. **`front` is required** — without a document the reviewer has nothing to check the number against. Resubmitting replaces a request still awaiting review. **503 `{ code: 'id_change_unavailable' }`** when the table has not been migrated onto this database — not a 500, because nothing about the request is wrong and "try again later" is true |
| DELETE | `/api/local/profile/id-change` | Withdraw a request still awaiting review (a decided one stays, as the record of the decision) |
| POST | `/api/local/bookings` | Create a reservation (auth required). `403 {error, code}` with `code` `identity_incomplete` \| `identity_rejected` for an account that owes its phone/ID or had its ID rejected — see [Every new account gives a phone and an ID](#every-new-account-gives-a-phone-and-an-id) |
| GET  | `/api/local/bookings` | The signed-in user's reservations. Each carries `host_phone` — the host's number, **`null` until the booking is `confirmed`/`completed` AND `payment_status='paid'`** |
| GET\|POST | `/api/local/chat`, `/api/local/bookings/:id/messages` | **Removed 2026-10-02 — answer 410** `{error}` with a sentence the old apps can show. Host ⇄ guest messaging was replaced by listing comments (below); the old threads stay in the database, unread |
| GET  | `/api/local/listings/:id/comments` | **Public** Q&A on a listing, newest first (max 200): `{ comments: [{ id, listing_id, user_id, author_name, author_avatar, body, created_at, mine, reply: {body, created_at} \| null }], is_host, can_comment }`. Auth optional — it only decides `mine`, `is_host` (show reply controls) and `can_comment` (signed in, not the host, listing published). See Listing comments below |
| POST | `/api/local/listings/:id/comments` | `{ body }` → 201 `{ comment }`. Signed in. 403 the listing's own host, 404 unpublished, 400 empty / over 1000 chars / contact details (contentguard surface `comment`), 409 the moderation warning gate, 429 over 10 per 10 min. Notifies the host (`type: 'comment'`) + push |
| DELETE | `/api/local/listings/:id/comments/:commentId` | The author (or `role='admin'`) removes a comment — soft delete. → `{ ok: true }` |
| PUT  | `/api/local/listings/:id/comments/:commentId/reply` | `{ body }` → `{ comment }`. **The listing's host only**; one reply per comment, a second PUT replaces it. Same 400/409 rules as a comment. Notifies the commenter (`type: 'comment_reply'`) + push |
| DELETE | `/api/local/listings/:id/comments/:commentId/reply` | The host removes their reply → `{ comment }` with `reply: null` |
| GET  | `/api/local/host/comments` | The host's "Guest questions" — comments across all their listings, unanswered first: `{ comments: [...same shape + listing_title, listing_image], unanswered }` |
| GET  | `/api/local/admin/comments` | **/ops → Comments** (module `moderation`). `?scope=review\|visible\|hidden\|removed\|all` (default `visible`; `review` = live comments no staff member has marked Keep, the screen's default tab), `?q=` searches comment, reply, author name/email and listing title, `?listingId=` / `?userId=` narrow it. → `{ comments: [{ …, author_name, author_email, author_status, deleted_by, delete_reason, reviewed_at, reviewed_by, state }], review_count }` (`review_count` = size of the To review queue, whatever the scope) — full name and email, because staff need to know whom they are banning. `state` is `visible` \| `hidden` (author banned) \| `removed_by_author` \| `removed_by_staff`. Max 300, newest first |
| DELETE | `/api/local/admin/comments/:id` | Staff remove a comment (`moderation`), optional `{ reason }` kept for the audit log only. The author is notified (`type: 'comment_removed'`). `?part=reply` removes only the host's reply. Audited as `comment_removed` / `comment_reply_removed`. **Banning the author** is the existing `POST /api/local/admin/moderation {userId, action:'suspend', reason}` |
| PATCH | `/api/local/admin/comments/:id` | Staff (`moderation`) `{ action: 'keep' }` marks a live comment reviewed — it leaves To review and stays up; `{ action: 'restore' }` puts back a comment **staff** removed (never one its author deleted; 404 otherwise), counts as reviewed, author not re-notified. Audited as `comment_kept` / `comment_restored`. Needs `listing_comments.reviewed_at/reviewed_by` — `scripts/sql/pending-neon-2026-11-19-comment-review.sql` |
| POST | `/api/auth/signup` | Register: email + password + `full_name`, **plus `phone`, `doc_type`, `id_number`, `id_front`, `id_back` (all required)**, plus the role pages: `role` (`guest` default \| `host`); a guest may add `refund_method` (optional, the payout-method body); a host must add `host_type`, `address`, `company?`, `notes?`, `terms_accepted: true` and `payout` (the payout-method body) and is filed as a **pending host application**. `400 {error, fields}` keyed like the body, every step's fields in one map. Files the ID to `/ops` as `source='signup'`. See *Signup picks Guest or Host* |
| GET  | `/api/local/account/identity` | The signed-in user's identity state (`identity_required`, `identity_complete`, `verification_status`, `verification_note`) |
| POST | `/api/local/account/identity` | "Complete your account" for a first Google sign-in: `{phone, doc_type, id_number, id_front, id_back}` + the same role fields as `/api/auth/signup` → identity state + host state. `400 {error, fields}`; `409` when nothing is owed |
| GET  | `/api/local/account/profile-completion` | Every account's mandatory-profile state: `profile_complete`, `profile_missing` (`full_name` \| `phone` \| `id_document` \| `payout` — payout for approved hosts only), `message`, plus identity + host state. Also carried by `/api/auth/me` and every auth response |
| POST | `/api/local/account/profile-completion` | "Complete your profile": `{full_name?, phone?, doc_type?, id_number?, id_front?, id_back?, payout?}` — only the MISSING fields are read, the rest are ignored → same shape as GET. `400 {error, fields}`; `409` when nothing is owed. See "Every account needs a complete profile" |
| GET/PUT/DELETE | `/api/local/account/refund-method` | Any signed-in user's **refund destination** (bank account / InstaPay) → `{refund_method, refund_ready}`. Same body and validation as `PUT /api/local/host/payout-method`, and the **same one-row-per-user record** (`host_payout_methods`) — one place QuickIn sends this person money. `400` with the reason, `401` signed out. Shown to `/ops` in the refunds queue as `guest_refund_method` |
| POST | `/api/auth/login` | Sign in (email + password) |
| POST | `/api/auth/social` | Demo social sign-in (`google`) |
| POST | `/api/auth/google` | Google sign-in — verifies a Google ID token against Google's JWKS |
| GET  | `/api/auth/me` | Resolve the current user (Bearer token or `qk_token` cookie) |
| —    | *(all auth routes above)* | A **blocked or removed** account is refused with **403 `{ error, accountStatus }`** — deliberately **without** `needsVerification`, so the apps show the message instead of routing to the OTP screen. See Account status below |
| DELETE | `/api/local/admin/users/:id` | **410 Gone** — hard delete is retired. Block or remove the account in `/ops` → Users |
| GET  | `/api/local/admin/users/:id` | **/ops → Users → profile** (module `users`). Now also carries `identity` (same shape as the route below), and `user.phone` is **masked** to its last three characters. See *Guest identity in /ops* |
| GET  | `/api/local/admin/users/:id/identity` | The guest's identity panel, **masked** (`users`): `{ phone_masked, phone_country, id_number_masked, id_number_source: 'verification'\|'profile', doc_type, doc_type_label, verification_status, verification_notes, verification_source, verification_submitted_at, files: [{ kind, id, n?, group, label, status, context, submitted_at }] }`. `files` are references — open each through `/api/local/admin/documents/:kind/:id`. `phone_country` — see *A phone shows its country* |
| POST | `/api/local/admin/users/:id/identity` | **Reveal** (`users`) → `{ phone, id_number, id_number_source, doc_type }` unmasked. Writes an `identity_revealed` audit row FIRST and fails closed — no row, no values |
| GET  | `/api/local/admin/documents/:kind/:id` | One document's bytes, audited as `document_viewed`. Needs `documents` **and** the kind's owning module: `id_front`/`id_back`/`id_selfie` → `verifications`, `id_change_front`/`id_change_back` → `id_changes`, `ownership` → `listings`, **`payment_proof` → `payments`** (id = the `payment_proofs` row), **`dispute_photo` → `disputes`** (id = the dispute, `?n=` the 0-based photo index; 400 without it) |
| GET  | `/api/local/admin/listings/:id/photos` | **/ops listing photo viewer** (`listings`): `{ listing_id, title, photos: [{ id, url, kind: 'hosted'\|'inline', position }] }` — every photo in the host's order, for ANY listing state (pending, rejected, hidden), which the public detail route 404s. Unusable urls and duplicates are dropped. 404 unknown id. The `/ops` list itself carries only the cover `image` plus **`image_count`**. Pure logic: `admin-listing-photos-core.ts` |
| GET  | `/api/local/admin/bookings` | **/ops → Bookings** (`bookings`). Each row now also has `guest_id`, `guest_phone` (**masked**), `guest_phone_country` and `guest_verification_status` |
| GET  | `/api/auth/logout` | Clear the auth cookie, then **302 to the relative `/explore`** (relative on purpose — the browser reaches this through the web app’s `/api/*` rewrite, so an absolute redirect built from `req.url` would point at this backend, which serves no pages) |
| GET  | `/api/local/payment-config` | Every destination shown at checkout (auth required): `{instapay_handle, instructions, instapay_link, instapay_qr_image, qr_payload, instapay_enabled, bank:{…}, flash:{enabled, configured}, available_methods}` |
| POST | `/api/local/bookings/[id]/flash-checkout` | Guest starts (or resumes) a **Flash** card/wallet checkout → `{status, paid, payment_link, expires_at, amount_cents, order_id}`. Open `payment_link` in a browser. Re-POSTing while the link is still good returns the **same** link, never a second order. `409 {code:'flash_unavailable'}` when Flash is off/unconfigured, `409 {code:'not_payable'}` when the booking can't be paid, `400 {code:'below_minimum'}` under 5 EGP, `502 {code:'flash_error'}` when Flash refuses. See *Flash — the automatic way to pay* |
| GET  | `/api/local/bookings/[id]/flash-checkout` | Same shape, refreshed **from Flash** while the checkout is open — poll it after the guest returns from the checkout page and stop when `paid` is `true`. `status:'none'` before any checkout |
| POST | `/api/local/payments/flash/webhook` | Flash's transaction callback. **Signed** (`signature` header, HMAC-SHA256 — `401` otherwise); the status is then re-read from Flash's API before anything is applied. `200` for an order we don't know |
| GET  | `/api/local/admin/settings/instapay` | Read the same config for editing (both methods). Staff session with the `payments` module |
| PUT  | `/api/local/admin/settings/instapay` | Update the Instapay half — `{enabled?, instapay_handle?, instapay_link?, instapay_qr_image?, instructions?}`. Each field is optional: omit to leave untouched, send `""` to clear. `400` on an invalid link or QR |
| GET  | `/api/local/admin/settings/bank` | Read the config (same payload as the Instapay route). Staff session with the `payments` module |
| PUT  | `/api/local/admin/settings/bank` | Update the bank-transfer half — `{enabled?, bank_name?, account_name?, account_number?, iban?, instructions?}`. `400` with the reason on a malformed account number or IBAN |
| GET  | `/api/local/admin/settings/flash` | Read the config (same payload). Staff session with the `payments` module |
| PUT  | `/api/local/admin/settings/flash` | `{enabled: boolean}` — the only Flash setting; credentials are env vars. Audited as `flash_updated` |
| GET | `/api/local/host/application` | The signed-in user's host application: `{host_status, application, profile: {full_name, phone, national_id, doc_type, verification_status, missing[]}, payout_method, terms_version}`. `profile` is what the form shows read-only; `missing` is the only profile data it asks for |
| POST | `/api/local/host/apply` | Submit (or re-submit after a rejection) a host application — `{full_name, national_id, phone, address, host_type, doc_type, id_front, id_back, company?, notes?}`. **The ID documents are required** (`doc_type` + both sides, as `data:image/…` URLs) unless the applicant's identity is already `verified` or `pending`, in which case they are omitted and the application is linked to the submission on file; they are filed as a pending `id_verifications` row (`source='host_application'`) so one admin decision covers host status and identity. Never grants hosting; only an admin approval does. `400 {error, fields}` with a message per offending input — the **phone must be a phone number** and the **name must be a name**, not merely non-empty, and both are stored normalized (see below); a refused name also carries `nameProblem`. `409` if the user is already a host or has one under review. **Same account, no re-typing (2026-11-13):** `full_name`, `phone` and `national_id` are taken from the **profile** whenever it has them (a submitted value only fills a gap — see `GET /api/local/host/application` → `profile.missing`); the body also needs `terms_accepted: true` (field `terms`) and a `payout` object — the same body as `PUT /api/local/host/payout-method`, field `payout` — unless a payout method is already on file. The payout is saved only after the application is filed. See *Becoming a host on the same account* |
| PATCH | `/api/local/host/listings/[id]/visibility` | **The host takes their own listing off the market, or puts it back** — `{is_published: false\|true}` → `{id, is_published, unpublished_by_host, declined_requests, blocked_by, blocked_message, listing}`. There is no host-facing DELETE and there will not be one; see *A host removes a listing by hiding it* below. Deactivating also **declines every booking request still waiting on this host** (`declined_requests` says how many) through the same path a manual decline uses, so each guest gets the ordinary notification. Reactivating clears only the host's own flag: when an account block, the identity gate or the review queue still holds the listing down, `blocked_by` names it (`verification` \| `staff` \| `rejected` \| `under_review`) and `is_published` comes back **false**. 401 unsigned, 403 not the host |
| ANY  | `/api/local/services`, `/api/local/services/[id]`, `/api/local/service-requests`, `/api/local/service-requests/[id]`, `/api/local/host/services`, `/api/local/host/services/[id]/visibility`, `/api/local/host/service-requests` | **410 Gone** — Services were removed 2026-10-20. See *Services were removed* below |
| GET  | `/api/local/wishlist` | `{listings, listingIds, services: [], serviceIds: []}` — listings only; the two service keys are always empty, kept for old app builds |
| POST | `/api/local/wishlist` | `{item_type?, item_id, action?: add\|remove\|toggle}` → `{saved}`. `item_type: 'service'` → **410** (`DELETE` the same) |
| GET  | `/api/local/host/bookings` | The host's reservation inbox — every booking across their listings, **a bare JSON array**, newest first. Not `{bookings}`: iOS decodes `[HostBooking]`, Android `JSONArray(text)`, and the web reads the array through `hostBookingsFrom()`. Carries three host-only columns the shared booking projection withholds — **`host_payout`** (the raw amount owed, before commission), **`guest_name`** (null when the guest account is gone), and **`guest_phone`** — the guest's number, **`null` until the booking is `confirmed`/`completed`** (never on a pending, rejected or cancelled one; payment is not required — see `GUEST_PHONE_VISIBLE_SQL` in `host-contact-core.ts`). Every row also carries **`guests`** (the headcount, ≥ 1) — all three host clients show it as "1 guest" / "N guests" on the inbox card and the request detail, and the host's new-request notification (feed, push, email — `bookingRequestNotice` in `host-event-notices-core.ts`) leads with it. 401 unsigned |
| GET  | `/api/local/host/listing-gate` | May this host add a listing — `{allowed, code, message, reason}`. Same `code` the create route returns on 403, so the apps can refuse up front. `reason` only on a rejection |
| GET  | `/api/local/host/commission` | The platform commission — `{rate, percent}` — so the add/edit-listing screens can show a host what guests will pay. Auth required (a guest holding the rate could divide out the host's raw price) |
| GET  | `/api/local/host/payout-method` | Where QuickIn sends this host's earnings — `{payout_method, payout_ready, is_host}`. `payout_method` is `null` until they add one. Host-only; a guest gets `403 {code:'not_host'}` |
| PUT  | `/api/local/host/payout-method` | Add or replace it — `{method, account_name, …}` where `method` is `bank_account` \| `instapay`. `400` with the reason on invalid input (the IBAN checksum included); a retired `wallet` gets its own `400` telling the host to switch |
| DELETE | `/api/local/host/payout-method` | Remove it — `{removed, payout_method:null, payout_ready:false}`. Idempotent |
| GET  | `/api/local/admin/settings/commission` | The platform commission — `{rate, percent, updated_at, updated_by}`. Staff session with the `pricing` module |
| PUT  | `/api/local/admin/settings/commission` | Set it — `{percent}` (e.g. `12.5`). `400` outside 0–100. Reprices every listing immediately (the `impact` payload is `{listings}` — the old `services` count is gone); existing bookings keep their snapshotted rate |
| GET  | `/api/local/admin/host-response-alerts` | Booking requests hosts left unanswered 24h+ (`bookings` module). `?status=open` (default) \| `handled` \| `closed` \| `all`. Each row carries the host's contact details and `host_alert_count` (repeat offenders). See [Host response alerts](#host-response-alerts) |
| POST | `/api/local/admin/host-response-alerts` | `{id, note}` — open → handled. `note` is required (≤500). `409` when the alert is no longer open. Does not touch the booking. Audited as `host_response_alert_handled` |
| POST | `/api/local/admin/notify` | Send a notification (`notify` module). `{title, body?, link?, push?=true, email?=false}` plus either `user_ids: uuid[]` (1–200 hand-picked users; wins over audience) or `audience: all\|guests\|hosts`. In-app row + FCM push + optional email per recipient; suspended/removed accounts skipped. Returns `{recipients, emailed, with_device, skipped}`. `400` on bad input. Audited as `broadcast_sent`. See [Admin notifications](#admin-notifications) |
| GET  | `/api/local/admin/notify/recipients` | `?q=` (2+ chars) — up to 20 active users matching name/email/phone/id, each with `device_count` (registered push devices). `notify` module. Powers the /ops Notifications picker |
| GET  | `/api/cron/host-response-alerts` | The nightly sweep (01:00 UTC = 03:00 Cairo in winter, 04:00 in summer). Opens/refreshes alerts, closes answered or past-check-in ones, reminds each host once per night. `Authorization: Bearer <CRON_SECRET>` when that is set. Returns `{today, resolved, expired, opened, stale, nudged}` |
| GET  | `/api/cron/ical-sync` | Refreshes connected calendars, oldest first, for up to 45s. Daily at 02:00 UTC. `Authorization: Bearer <CRON_SECRET>` when that is set. Returns `{synced, failed, remaining}` |

All responses send `Access-Control-Allow-Origin: *`. Every POST route answers a CORS
preflight (`OPTIONS` → `204`) so browsers can call the API cross-origin.

Auth is stateless: an HMAC-signed token returned on login/signup, sent back either as a
`Bearer` header (mobile) or the `qk_token` cookie (web).

### Host identity verification

A host must be **both** an approved host (`users.is_host`, or the legacy `users.role='host'`)
**and** identity-verified (`users.verification_status`) before they can create or publish a
listing. `canPublishListing()` in `src/lib/local/host-verification-core.ts` is the single
place those two facts are combined; every refusal carries a `code`
(`not_host` | `verification_missing` | `verification_pending` | `verification_rejected`)
that web, iOS and Android switch on to pick a call to action. Clients must never parse the
message — the wording is server-owned so all three say the same thing.

The same module exports `needsIdentityDocuments(status)` — whether someone with that
verification status still has to upload documents (`verified` and `pending` do not;
`rejected` and "no submission" do) — and `checkApplicationIdentity({verificationStatus,
docType, idFront, idBack})`, which turns that into the per-field errors an application is
refused with. **`POST /api/local/host/apply` runs it**: the ID documents are part of the
application, not a later step, so no application can reach the admin queue with nothing for
the reviewer to read the declared name and national ID against. Until 2026-08-19 this
endpoint collected no ID at all, and an app could file a complete-looking application with
no document behind it — the hole this closes. An applicant who already has a `verified` or
`pending` submission does not send the documents again; their application is linked to the
row they already have. The web application form and the web `submitHostApplication` run the
same two functions, which is why the file is byte-identical across both projects.

**One identity, one number.** Its companion `nationalIdForApplication({status,
submittedIdNumber, previousNationalId})` answers the other half of that question — what the
become-a-host form puts in its National ID field. A `verified` submission's number is
returned `locked` (an admin approved a document bearing it; an application carrying a
different one leaves the reviewer holding two answers with nothing to say which is the
person's); anything else is a seed — a reapply's own answer first, then the number on a
submission still under review — and stays editable, because nothing about it is approved
yet. `GET /api/local/verification` now returns `id_number` alongside `status` so iOS and
Android can run it — their twins are `IdentityRules` (`android/.../IdentityRules.kt`, and
`ios/Sources/TrustService.swift` beside the payload it reads). The same call tells them
whether to show the document uploaders at all, so a verified applicant is asked neither for
the number nor for the photos we already hold. It is the caller's own number and nobody
else's — the read is scoped to the bearer's user id, same as the status.

`POST /api/local/verification` answers with the stored row rather than a hardcoded
`{status:'pending'}`, since the upsert `COALESCE`s the number: a resubmission that omits it
keeps the earlier one, and the clients prefill from what is actually on file.

The gate bites in three places:

| Where | What happens |
| --- | --- |
| `POST /api/local/listings` | 403 `{error, code}` — on **both** projects. The web route previously required only a session, so any signed-in guest could create a listing there |
| `setListingApproval(id, true)` | Throws rather than publishing an unverified host's listing. A listing can outlive the verification that allowed it, and going live is the moment that matters |
| `GET /api/local/host/listing-gate` | Advisory — lets the apps and `/host/new` refuse before the host fills in a whole listing |

**Losing verification unpublishes.** `reviewVerification` compares the old status to the new
one and, when a verified host stops being verified (including re-opening a decided case),
takes their published listings down, flagged with `listings.unpublished_by_verification` so
re-verifying restores exactly those. That flag is deliberately **separate** from the account
block's `unpublished_by_admin`: sharing one would let unblocking an account republish
listings verification had hidden. The two reasons compose — hidden for both stays hidden
until both clear.

**Identity is folded into the host application.** The apply form submits the ID documents
with the application (`doc_type` + front/back/selfie), linked by
`host_applications.verification_id`, so one admin decision in /ops approves host status
*and* identity. They used to be two requests, the second fired after the first succeeded —
so a failed upload left an application on file with no ID attached. The standalone
`/verify-id` path stays: verification is open to any signed-in user (guests verify for the
trust badge), and already-approved hosts need it to satisfy the cutover.

**The phone number has to be a phone number.** Presence was the only test, so `asdf`
was filed for review as the number our team would call. `src/lib/local/phone-core.ts`
now decides, and it is **byte-identical to the web's copy**
(`scripts/check-phone-core-parity.mjs`) — both repos write the same
`host_applications.phone`, so a rule that held on one surface and not the other would
let the apps file what the web refuses. It normalizes as well as validates, for the
same reason `payout-method-core.ts` does: an Egyptian mobile sent as `+20 10…`,
`0020 10…` or `010…` is stored once as `01XXXXXXXXX`, so one host is one row in `/ops`
and not three. A mobile is 01 + 9 digits **exactly** (a number typed a digit short is
caught here, not by the person dialling it); landlines keep their local form and
anything foreign keeps `+<digits>` E.164, because a host abroad still has to be
reachable. Arabic-Indic and Persian digits fold to ASCII — the apps run in Arabic.

`national_id` is deliberately **not** given the same treatment: a foreign applicant's
passport number contains letters, so "digits only" would refuse a valid document.

**A name has to be a name.** `POST /api/auth/signup` asked only that `full_name` be
non-empty, so `12345` created an account whose display name is `12345` — what a host
reads next to a booking request and what an operator matches against an ID document.
`src/lib/local/name-policy.ts` decides now, and it is **byte-identical to the web's
copy** (`scripts/check-name-policy-parity.mjs`), because both repos create accounts in
the same `users` table. **A name is letters and nothing else** — `\p{L}` in any script
(Arabic, Cyrillic and the CJK ideographs count), the combining marks that sit on those
letters (`\p{M}`: harakat, the accent of a decomposed `José`), and the three characters
that hold a real name together: the space between its parts, the hyphen of `Jean-Luc`,
the apostrophe of `O'Brien` — both of the last two in the typographic forms a phone
keyboard actually sends (`’`, `‐`, `‑`), because smart punctuation substitutes them as
the guest types and the guest cannot see it. At least two letters, at most 60
characters.

Digits and symbols are refused outright, which is a **tightening**: the first version of
this rule asked only that a name contain *some* letter, so `Ma7moud` and `3omar` were
deliberately let in. They are refused now — the field is what an operator matches
against an ID document, and `Ma7moud` is not what the document says. Two consequences
worth knowing: a guest who writes their name that way is asked for `Mahmoud`, and an
account whose stored name predates this rule keeps it until the account next saves a
name, at which point it is judged like any other.

A 400 carries the plain sentence in `error` **and** the code in `nameProblem`
(`required` · `invalidCharacters` · `letters` · `tooShort` · `tooLong`), the same shape
`emailProblem` and `passwordProblem` use, so a client can localize the reason without
re-deciding it — both apps do, in `Sources/NameRules.swift` and `NameRules.kt`.
`letters` survives alongside `invalidCharacters` for the one input the character rule
cannot catch: `-----`, every character legal and no name in it.

A request that sends **no** name at all is still accepted, because social sign-in has
none: the name falls back to the local part of the address, and to `Guest` when that
isn't a name either — `0100@gmail.com` would otherwise seed the very thing the rule
refuses.

**`POST /api/local/host/apply` applies the same policy**, and this is where it bites
hardest: the application's `full_name` is the name an operator reads *against the ID
photos* when approving a host, so `12345` was not merely ugly, it was unreviewable. The
name arrives in `fields.full_name` like the other per-field messages, with the code in
`nameProblem` beside it. Both clients check the same rule before submitting through
their `NameRules` twin — iOS shares it between the host form and sign-up, and Android's
`HostApplyScreen.kt` shows the reason under the field and keeps Submit disabled until
the name clears it.

**`PATCH /api/local/profile` applies it too**, and until now it did not — which made
every gate above a front door with an open window beside it. Signup refused `12345`,
then Edit profile in both apps took it without a word, because this route passed
`full_name` straight to `updateProfile`. Anyone could sign up as `Layla` and be `0100`
a minute later. The name is now normalized and checked here before anything is written,
and a refusal answers 400 with `error`, `field: 'full_name'` and the `nameProblem` code,
the same shape `/host/apply` uses. A request that omits `full_name` is untouched
(`COALESCE` leaves the column alone) — it is only a name actually submitted that is
judged, so an avatar-only save still works (the check is inline in the route, like
the sibling `users/[id]` route on the web — `name-policy.ts` stays import-free so
`node --test` can load it). One consequence worth knowing: sending
`full_name: ""` used to blank the column silently and is now a `required` 400.
`PATCH /api/local/users/[id]` on the web has enforced the same rule since it was added.

### The platform commission

QuickIn takes its cut as a **markup**, not a fee. A host names the price they want to
receive; a guest is quoted `raw × (1 + rate)`, rounded **up to the nearest 10 EGP**.
The commission is never itemised — the guest sees one inclusive price, and the host is
paid their full raw price.

This replaced the older fee model, which charged the guest a 10% service fee *and*
withheld 10% from the host, plus a ±5% card/bank-transfer adjustment that stopped
meaning anything once Instapay became the only method. `serviceFee` and `methodFee`
still appear on the pay receipt as hardcoded **zeros**, purely so already-installed
mobile builds — whose decoders require those keys — don't fail to parse a receipt.
Delete them once those builds are retired.

The rate is one `app_settings` row, `platform_commission_rate`, stored as a fraction
(`'0.1'` = 10%) and edited at `/ops/pricing` behind the `pricing` staff module.

**Guest prices are derived at read time, never stored**, so changing the rate reprices
the whole catalogue at once with no backfill and nothing to drift. The one thing that
*is* stored is `bookings.commission_rate`: every booking snapshots the rate it was
taken at, so a rate change can never restate a reservation a guest already agreed to.

Which price a query returns is decided by the **projection**, not by the caller
remembering to convert:

| | `price_per_night` / `total_price` | Extra fields |
| --- | --- | --- |
| `LISTING_COLS`, `BOOKING_COLS` (guest) | commission-inclusive | — (the raw price is never sent to a guest) |
| `LISTING_COLS_HOST` | the host's raw price | `guest_price_per_night`, `guest_weekend_price`, `guest_monthly_prices`, `guest_monthly_weekend_prices` |
| `getHostBookings` | commission-inclusive | `host_payout` — the raw amount owed |

The host projection returns the **raw** price on purpose: the edit form loads that
field and PATCHes it straight back, so returning the marked-up figure there would
inflate the listing a little more on every save. `getListingById(id, { asHost: true })`
selects it; every write path already does.

The formula and its rounding rule live in `src/lib/local/commission-core.ts`, in both
TypeScript **and** SQL (`sqlWithCommission()`), because the markup has to run inside
Postgres too — for the price filter and the per-night stay sum. `scripts/_verify-commission.mjs`
runs both against a local database and asserts they agree to the pound; the file is
byte-identical in the web repo, guarded by `scripts/check-commission-core-parity.mjs`.

**Reporting the platform's margin.** Two more SQL builders live in the same file, for
any query that has to say what QuickIn actually earned:

| Builder | Yields |
| --- | --- |
| `bookingRateSql(alias)` | `COALESCE(<alias>.commission_rate, <live rate>)` — the booking's own snapshot, never the live rate for a booking that already has one |
| `bookingCommissionSql(alias)` | the cut in EGP: **guest price − raw price**, floored at zero |

The margin is deliberately **not** `total_price × rate`. The guest price rounds up to
the nearest 10 EGP, so the true cut sits a few pounds above the flat percentage, and a
percentage would never reconcile against what the guest was charged. Anything reporting
commission — the `/ops` dashboard tiles, the bookings table, the analytics revenue
report, the CSV export — goes through these, so all four agree by construction.

One subtlety worth keeping: `raw * (1 + rate)` is binary-float, so `100 × 1.1` is
`110.00000000000001` and a naive `ceil` would bill 120. `roundUpToStep()` settles to
piasters before rounding up.

### Search ranking — chalets earn their position

`GET /api/local/listings` defaults to `sort=recommended`, and that order is no longer
"newest first with the editorial favourites on top". It is a performance score in
`[0, 1.05]`, built in `src/lib/local/ranking-core.ts` and evaluated inside Postgres:

```
score = 0.6 × rating component      (guest reviews, shrunk and discounted for doubt)
      + 0.4 × bookings component    (COMPLETED stays, log-damped)
      + 0.05 if is_guest_favorite
```

**Reviews — why the average alone is not enough.** A chalet with one 5★ review must
not outrank one with hundreds of good ones, so the rating half applies two corrections
in order:

1. **Shrinkage.** Every listing is scored as though it also carried `PRIOR_REVIEWS` (5)
   reviews at the platform's own mean, so a lone 5★ lands near that mean instead of at
   the top.
2. **A lower confidence bound.** Shrinkage alone was **not sufficient**, and this was
   caught against real rows rather than reasoned about: on a catalogue averaging 4.71,
   a single 5★ shrinks to 4.76 and *still* beat forty reviews averaging 4.70. So the
   score subtracts `1.28 / √(n + 5)` — one review is worth ±0.52★ of doubt, forty is
   worth ±0.19★. A large body of strong reviews now wins because the platform is *sure*
   of it, which is what the rule was always about.

The boundary is deliberate: a large body of reviews that is genuinely *below* the
catalogue average still ranks lower, because "stronger customer reviews" has to respect
the average too. Volume buys certainty, not immunity.

**Bookings — only stays that happened.** The booking half counts `status = 'completed'`
**or** a `confirmed` booking whose `check_out` has passed — the same test `reviews.ts`
uses to decide a stay is over. `pending`, `rejected` and **`cancelled` never count**, so
a host cannot lift a listing by taking reservations that fall through. It is
`ln(1+n) / ln(1+50)`, capped: proving demand at all is worth far more than extending an
already long record, and past ~50 stays a listing competes on rating alone rather than
crowding out the catalogue.

**Both halves are recency-weighted.** Full weight for a year, then a straight line down
to a 0.25 floor over the following two. A chalet that was busy three years ago and quiet
since drifts down; nothing ever falls to zero, because old success is weaker evidence,
not no evidence.

**Cold start.** A listing with no history scores the platform average minus the doubt of
having no reviews — below a proven listing, above one with genuinely bad reviews, and
never zero. `created_at DESC` breaks ties, so two brand-new listings keep exactly the
order this replaced.

`is_guest_favorite` used to *be* the whole recommended order; it survives as the 0.05
bonus, enough to break a tie but never enough to float a poor listing over a good one.

Nothing is stored or backfilled — the score is derived at read time from `reviews` and
`bookings`, like guest prices are (see the commission above), so a new review or a
completed stay reorders search immediately. The cost is three correlated subqueries per
listing; `scripts/migrate-ranking-indexes.mjs` adds the two indexes that keep them cheap
as the catalogue grows.

`ranking-core.ts` is **byte-identical** to the frontend's copy — both projects rank the
same catalogue, and a drifted weight would put the same two chalets in different orders
on the web and in the apps. `scripts/check-ranking-core-parity.mjs` fails on drift.

### The payment destinations

Guests pay by transferring manually, so everything they see is admin-controlled —
edited in the web ops panel at `/ops/payments` and stored as `app_settings` rows.
There are **two destinations**, each with its own on/off toggle:

| Method | Rows | Shown when |
| --- | --- | --- |
| `instapay` | `instapay_enabled`, `instapay_handle`, `instapay_instructions`, `instapay_link`, `instapay_qr_image` | enabled, and a handle **or** a link is set |
| `bank_transfer` | `bank_transfer_enabled`, `bank_name`, `bank_account_name`, `bank_account_number`, `bank_iban`, `bank_instructions` | enabled, and the bank, the account holder **and** an account number or IBAN are all set |

`GET /api/local/payment-config` derives `available_methods` from those two rules, and
every client renders its picker from that list rather than hardcoding one — that is
what keeps a toggle meaningful on a build that shipped months ago. Which method the
guest chose is posted back as `method` on the payment proof, so the reviewer in
`/ops/payments` knows which account the money should have landed in.

Validation lives in `src/lib/local/payment-config-core.ts`: the Instapay link must be
`http(s)` (it is rendered inside an anchor), the QR must be a PNG/JPEG/GIF/WebP data
URL under ~500KB (SVG is rejected because it can carry markup), an account number is
letters and digits with at least one digit — optionally split by spaces, `-` or `/` —
and the **optional** IBAN is checked against both the ISO 7064 mod-97 checksum and its
country's length, because a transposed digit can survive either one alone.

Two rules worth not re-deriving:

- **No migration is needed.** `app_settings` is key/value, `getPaymentConfig()` reads a
  missing row as `''` and `setSetting()` upserts — which is how the bank destination
  shipped without touching the schema.
- **A missing toggle row means ON.** Both methods predate their own toggle, so a
  database that has never seen these keys must keep showing what it was showing. A
  method with nothing filled in is hidden by its `configured` rule, not by the toggle,
  so defaulting to on can never expose an empty destination.

The bank account number and IBAN are stored and shown back **whole**, never masked —
same reasoning as the host payout method: a masked destination is one nobody can send
money to.

`instapay_qr_image` holds the QR the admin uploaded, base64-inline like every other
World-1 image. When it is empty, clients draw their own QR from `qr_payload` (the link
if one is set, else the handle) — the web with `qrcode.react`, iOS with CoreImage — so
a guest always has something to scan. Nothing is stored twice: `qr_payload`,
`bank.iban_formatted`, `bank.configured` and `available_methods` are all derived on
read, never persisted.

### Flash — the automatic way to pay

Instapay and bank transfer are manual: the guest sends money elsewhere and uploads a
screenshot an admin reviews. **Flash** (useflash.app) is the third method and the only
automatic one — a hosted card / wallet / Valu checkout that confirms itself.

1. The guest picks Flash; the client `POST`s `/bookings/:id/flash-checkout`.
2. The backend creates a Flash order for the booking's **commission-inclusive**
   `total_price` (in piastres), stores it in `flash_orders`, and returns `payment_link`.
3. The client opens the link (`webEnabled: true` — no Flash app needed). Flash's API
   has no return URL, so the client simply polls `GET …/flash-checkout` when the guest
   comes back.
4. The booking flips to `payment_status='paid'`, `payment_method='flash'`, `paid_at` —
   from whichever arrives first: the webhook or the poll. The guest and host are
   notified **once**.

Rules worth not re-deriving (all in `flash-core.ts`, unit-tested):

- **Off until switched on.** Unlike the manual methods, a missing `flash_enabled` row
  reads as OFF, so setting `FLASH_*` in an environment never by itself starts charging
  cards. It is offered only when enabled **and** all four credentials are present, and
  it leads `available_methods` because it confirms instantly.
- **One id per attempt.** `aggregatorOrderId` is `qk-<booking>-<time>-<nonce>`. Flash
  staging was seen to accept a duplicate id silently (despite documenting
  `DUPLICATE_ORDER`), so ids are never reused. Starting a new checkout cancels the
  previous pending one first, so there is only ever one payable link per booking; an
  open link for the same amount with more than 5 minutes left is handed back instead.
- **Links live 30 minutes** — the amount is the booking's price at minting time.
- **Money only moves forward.** `succeeded` can only become `refunded`; a late
  `pending` from a slow poll can't un-pay a booking. A success that arrives after we
  marked an order expired or cancelled still counts.
- **The webhook is a doorbell.** It must carry a valid signature (flatten the JSON,
  drop empties, sort keys, join `k=v` with commas, HMAC-SHA256 hex — the test pins
  Flash's own worked example byte for byte), and even then the status is re-read from
  `GET /v1/orders/aggregator/:id`. A `paidAmountCents` below the order is treated as a
  failure.
- **`customer` needs a phone.** Flash rejects a `customer` object without one
  (`invalid: phone (field required)`), so it is omitted for guests with no number.
- **Refunds are not wired yet.** Flash has `POST /v1/orders/refund`; cancellations
  still go through the existing manual refund process.

The callback URL to give Flash is
`https://quickin-backend.vercel.app/api/local/payments/flash/webhook`. Payments work
without it (the poll settles them), but the webhook confirms a guest who closes the app
before returning.

## The address has to be one mail can reach

`POST /api/auth/signup` used to check one thing about an email: that the request
carried one. Not a shape, not a domain — `if (!email)`. Everything downstream depends
on that address being real, because the account is created *unverified* and the only
way in is the OTP we mail to it. So two things went wrong quietly and constantly.

`layla@email.con` created a real row. `.con` is not a delegated top-level domain, so
nothing can ever be delivered there; the guest sat on the OTP screen waiting for a
code that did not exist, and we kept a dead account. Neither `type="email"` on the
client nor the usual `/^[^\s@]+@[^\s@]+\.[^\s@]+$/` catches it — both check the
*shape* of an address, and the shape is fine. Only the root zone knows.

And every temp-mail service was an unlimited supply of accounts. `x@mailinator.com`
receives the OTP perfectly well, which is the problem: the verification step proves
the mailbox exists, not that anyone owns it.

`src/lib/local/email-core.ts` decides now, and it is **byte-identical to the web's
copy** (`scripts/check-email-core-parity.mjs`), for the reason `name-policy.ts` and
`password-policy.ts` are: both repos open accounts in the same `users` table, and a
rule that holds on only one of the two doors does not hold. It is the largest of the
shared cores — most of it is the IANA root zone, ~1,450 delegated TLDs as a plain
string — and like the others it has no imports, so the same code runs in the routes
and under `node --test`.

Three tiers, cheapest first:

1. **Shape.** RFC 5321 lengths (254 total, 64 local), a dot-atom local part, domain
   labels that start and end alphanumeric, a TLD of the right shape.
2. **The trusted-provider allowlist.** ~180 mailbox providers guests and hosts
   actually use — Gmail, the Microsoft four and their regional suffixes, Yahoo,
   Apple, Proton, Zoho, GMX, Yandex, the Egyptian and Gulf ISPs. A domain on the list
   is accepted immediately and skips the two checks below. **This is a fast path, not
   the policy**: a domain missing from it is *not* refused, which is exactly what
   keeps company addresses (`ahmed@orascom.com`) and universities (`@aucegypt.edu`)
   working. Adding to it is safe; deleting from it is not.
   `privaterelay.appleid.com` stays on the list even though Sign in with Apple is
   gone: accounts created through it still carry a relay address.
3. **Root zone, then blocklist.** Everything else must have a really-delegated TLD
   and must not be a known disposable domain (or a subdomain of one — a parent-domain
   walk, so `x@sub.mailinator.com` is refused too).

A refusal names the real problem and, when it can, guesses: `gmail.con` comes back
"“.con” isn't a valid domain extension. Did you mean @gmail.com?" Suggestions are
drawn from a short shortlist of popular domains and TLDs, never from the whole root
zone — `con` is one deletion from `cn` (China) just as it is from `com`, and
searching 1,450 entries produces confident nonsense.

A 400 carries the plain sentence in `error` **and** the code in `emailProblem`
(`required` · `format` · `tooLong` · `unknownTld` · `disposable`, plus `tld` and
`suggestion` when there is one), the same shape `nameProblem` and `passwordProblem`
use, so iOS and Android can localize the reason without re-deciding it.

**The recovery routes are deliberately looser.** `POST /api/auth/forgot-password` and
`POST /api/auth/resend-otp` call `isValidEmail`, which enforces shape and the root
zone but *tolerates* a disposable domain. Both only ever mail an account that already
exists, so refusing there would strand anyone who signed up before the blocklist
without stopping a single new account. The temp-mail gate belongs on `/signup`, and
that is where it is. `POST /api/auth/reset-password` adds no check of its own: it
consumes a code this API issued, so the address already cleared forgot-password.

Refreshing the root zone is a two-repo job: run `npm run check:tlds` on the frontend,
paste the new list into its `email-core.ts`, then copy the whole file over this one
and let `scripts/check-email-core-parity.mjs` confirm they match.

## Password policy — one floor, all three doors

Six characters of anything used to be the whole rule, in all three places that write
a `password_hash`: `POST /api/auth/signup`, `POST /api/auth/reset-password` and
`POST /api/local/change-password`. So `123456` opened a real account, and — because
the web and this API sign into the *same* `users` row — an account created strong on
the web could be weakened back to `123456` through the mobile API. A floor only one
door enforces is not a floor.

`src/lib/local/password-policy.ts` decides now, and it is **byte-identical to the
web's copy** (`scripts/check-password-policy-parity.mjs`), for exactly the reason
`name-policy.ts` is. Like it, the module has no imports, so the same code runs in the
routes and under `node --test`.

Five rules, checked in the order a form's checklist shows them: **8 characters**,
**uppercase**, **lowercase**, **digit**, **symbol**. The order is the point — a
refusal names the first box the guest hasn't ticked, not a paragraph of policy. Three
more checks can't be drawn as a box and are decided after: `whitespace` (a password of
only spaces), `email` (signup and reset pass the address, and change-password passes
the signed-in user's — an account's own address is the top of every
credential-stuffing list) and `common`.

`common` strips the decoration people add to get past exactly this kind of rule:
`Password1!` and `P@ssw0rd123` clear all five character rules, both reduce to
`password`, and both are refused. The blocklist is a few dozen bases rather than a
dictionary, and it matches the *whole* reduced password — `Cairo-Nights-42!` is not
`cairo`.

A 400 carries the plain sentence in `error` **and** the code in `passwordProblem`
(`required` · `tooLong` · `whitespace` · `length` · `uppercase` · `lowercase` ·
`digit` · `symbol` · `email` · `common`), the same shape `emailProblem` and
`nameProblem` use, so a client can localize the reason without re-deciding it.

Two things worth knowing. **A password written purely in a script without case
(Arabic, for one) cannot satisfy `uppercase`/`lowercase`** — a real constraint on an
app whose guests are Egyptian, which is why the web draws the checklist up front
rather than failing on submit; the mobile apps have no such checklist yet and will
show the sentence from `error` instead. And **existing weak passwords keep working** —
nothing rehashes or expires them; the rules apply the next time one is set.

## A compound name has to be a name

`POST /api/local/listings` (and the `PATCH`) take the resort a chalet sits in as
**either** `resort_id` — a row picked from the catalog — **or** `resort_name`, the
free text a host types under the apps' *Other — not listed* option. The typed name
was only ever checked for being non-blank, so `@@@@@`, `!!!!!` and `12345` were
accepted and the listing created. Worse than an ugly catalog entry: a name with no
alphanumerics slugs to `''`, and `resolveResortSelection` reads a slug-less name as
*no resort chosen* — the host's answer was thrown away on save, the listing missed
every resort filter, and nothing queued for the /ops catalog.

**`checkResortName` in `src/lib/local/resort-core.ts`** decides now, next to the
normalizer and the slug it protects. `assertResortName` in `db.ts` runs it on both
doors — `createListing` and `updateListingDetails` — and throws `ListingInputError`,
so the routes answer **400** with the reason. `resolveResortSelection` re-checks as a
storage backstop, so a caller that forgets can't dirty the catalog.

The rule: the name must contain **letters** (`\p{L}`, so Arabic counts), at least two
of them. Deliberately **not** "no punctuation" and **not** "Latin only" — `Marassi
(North)`, `Sa7el Chalet`, `90 Avenue` and `هاسيندا باي` are all names a host really
types, and a rule that turns one of those away leaves the resort blank, which is the
failure it was meant to prevent. `letters` is reported before `tooShort`, so `@@@@@`
hears "write it in words" rather than "add another `@`". A resort **picked** from the
catalog and *nothing typed at all* both pass straight through: they are real answers,
not oversights.

A name with letters but **no** slug — anything in a non-Latin script — is now **kept**
as free text rather than dropped. It has no match key, so it can't auto-link to a
catalog row and can't queue (`resort_submissions` is keyed on the slug), but it is
stored, returned to the apps as typed, and visible to an admin in the /ops
unassigned-names sweep.

### An area can be typed, too (2026-12-07)

The Add Listing **area** used to be a closed list: the 12 regions in
`REGION_VALUES`. A host in Siwa or Fayoum had no answer to give. The area picker on
all three host forms now ends with **Other**, which opens a text box. The typed name
goes in the same `listings.region` column, so search, the feed filter and the
listing page need no new field.

- **Write** (`assertRegion` in `db.ts` → `resolveListingArea` in `areas.ts` →
  `resolveAreaInput` in `area-core.ts`): any spelling of a curated region maps to it
  (`'north coast'` → North Coast). A name /ops merged away follows its alias. A name
  matching an area already stored (`areaKey`: case, space, accent and punctuation
  folded, Arabic letters kept and its alef/ta-marbuta/ya variants folded) reuses that
  spelling. Anything else is stored cleaned. Junk is refused like a resort name
  (`required` / `letters` / `tooShort`), plus `reserved` for "Other" itself.
  `resolveResortSelection` now keeps the region it is handed instead of nulling a
  non-curated one. With a typed area the resort is free text only, because the
  catalog has none there.
- **Rail**: a typed area appears after the 12 as soon as one listing in it is
  published. Most listings first.
- **/ops** (Resorts page, `GET/POST /api/local/admin/areas`): **Hide** takes an area
  off the rail. Its listings stay live under one catch-all **Other** entry
  (`?region=other`). **Merge into** moves every listing of an area to a curated region
  or another typed area and records the key as an alias, so the next host who types
  it is corrected on save.
- **Feed**: `?region=` is a curated name/slug (exact match), `other` (every
  spelling of a hidden area), or a typed area (all its stored spellings).
- The pin check (`listing-geo-policy.ts`) stays silent for typed areas: there is
  no box to judge against.

`area-core.ts` is byte-identical to the web copy (`scripts/check-area-core-parity.mjs`).
Tests: `test/unit/area-core.test.mjs`. Hide/merge need `migrate-areas.mjs`. Until it
runs, typed areas still save and show, and only those two buttons answer 400.

### Typed resorts go to "Other" (2026-10-29)

A resort a host types that isn't in the catalog is **not** mapped into a new
sub-area by default — that grew every region's chip row without bound. The
listing keeps `resort_name` (guests still see what the host typed) and explore
files it under the region's **Other** chip: `buildDestinationTree` appends it from
a per-region count of published `resort_id IS NULL` listings, and the feed reads
`?area=other` as `l.resort_id IS NULL`. Blank-resort listings land there too.

Mapping stays **optional**: the /ops queue, the "Map resort…" button on a pending
listing and the unassigned sweep all still work, but approving a listing no longer
stops on a resort review, and pending submissions no longer raise an /ops alert.
`other` is a reserved slug — every path that creates or renames a catalog resort
refuses it (`assertNotOtherSlug` in `resorts.ts`). No migration, no client change:
all three apps render whatever `sub_areas` arrive and send the chip's slug.

`resort-core.ts` is byte-identical to the web project's copy — the same rule runs on
the web host forms, which localize the problem code. `scripts/check-resort-core-parity.mjs`
fails if they drift; `test/unit/resort-core.test.mjs` covers the rule in both
directions.

## The map pin has to be where the listing says it is

A listing states its place twice: in words (`location`, `country`, the curated
`region` chip, the resort) and as a **map pin** (`lat`/`lng`) the host drops. Nothing
compared the two. A host could choose Egypt → North Coast → Porto, pin the map in
**Germany**, and the listing saved without a murmur — then every surface that draws a
listing on a map put that Egyptian chalet in Bavaria. `createListing` here wrote
`input.lat ?? null` straight into the column, so it did not even bound the value: a
latitude of `999` was stored, on a path where the `PATCH` (`assertCoord`) had always
refused it.

**`checkListingPin` in `src/lib/local/listing-geo-policy.ts`** answers the question
now, from **bounding boxes** — one per country the host form offers, one per curated
area (North Coast, Ain Sokhna, El Gouna, Cairo). Not a polygon and not a
reverse-geocode: a reverse-geocode is a rate-limited network call on every pin drag,
offline on mobile and fuzzy to compare against free text, while a box is explainable
to the operator who has to act on it. The boxes are padded outward, because a chalet
pinned a few hundred metres offshore is not an error.

It **warns, it does not refuse.** `POST` and `PATCH` answer with `pin_warning`
(`{code, scope, message}` — `outsideCountry` \| `outsideRegion` \| `outOfRange`) and
create/save the listing regardless: a box drawn in a source file must never be the
reason a real property can't be listed. The web host forms render the same verdict
under their map in the host's own language, and **/ops badges a listing whose pin was
ignored** ("Pin outside Egypt") on the card the operator approves from. Nothing about
the mismatch is stored — it is derived from `lat`/`lng`/`country`/`region` at read
time, so there is no column to migrate and no flag that goes stale when a host fixes
their pin.

The one hard refusal: a coordinate outside ±90/±180 is not a pin at all, and
`assertCoord` now runs on **both** doors — `createListing` as well as
`updateListingDetails` — answering **400**.

`listing-geo-policy.ts` is byte-identical to the web project's copy;
`scripts/check-listing-geo-policy-parity.mjs` fails if they drift (`npm run check`
runs it), and `test/unit/listing-geo-policy.test.mjs` is the same suite in both — it
pins the reported bug (Egypt + North Coast + a Berlin pin), every curated area
against every other, Morocco's negative longitudes, and the silence the module keeps
when it cannot honestly judge (no pin, a country or region it has no box for).
`mobile/ios/Sources/ListingGeoPolicy.swift` and
`mobile/android/app/src/main/java/com/quickin/app/ListingGeoPolicy.kt` are the Swift
and Kotlin translations the two apps warn with — same numbers, same boxes, updated by
hand. Nothing guards those two, so the boxes are the contract between all four files.

## A listing title has to be a title

`createListing` asked for a non-empty string, so `12345`, `2024`, `٠١٢٣٤` and
`@@@@@` cleared it and were published as the listing's **name** — the line on the
explore card, the search result, the booking request the host reads, every push that
names the stay. A field that only checks for emptiness is not checking anything, and
the title is the one field a guest sees before anything else.

**`checkListingTitle` in `src/lib/local/listing-title-policy.ts`** decides now, on
both doors: `createListing` and the `title` branch of the edit patch, through one
`assertListingTitle` helper so the two can never disagree. The rule that does the
work is **letters**: a title must contain at least `MIN_TITLE_LETTERS` (3) letters in
*any* script. Not "must be Latin" and not "no punctuation" — `Nile-view flat (2BR)`,
`Sa7el chalet` (Franco-Arabic spells real words with numerals) and
`شقة بإطلالة على النيل` are all real titles, and a rule that turned one of them away
would be the worse failure. What it refuses is a title with **no letters at all**.
Invisible characters (zero-width spaces, bidi marks, the BOM) are stripped and
whitespace runs collapsed before anything looks, so a title made only of them reads
as empty rather than as non-empty. An over-long title (over `MAX_TITLE_LENGTH`, 200
**code points**, so an emoji counts once) is now **refused** on the edit door instead
of being silently truncated by the `.slice(0, 200)` that used to stand there.

The answer is **400** with the sentence the host has to act on — "Please describe
your listing in words — a title can't be only symbols or numbers" — chosen by problem
code (`required` \| `letters` \| `tooShort` \| `tooLong`), with `letters` checked
before `tooShort` so `@@@@@` is told what is actually wrong with it rather than being
sent back to add a sixth `@`.

`listing-title-policy.ts` is byte-identical to the web project's copy;
`scripts/check-listing-title-policy-parity.mjs` fails if they drift (`npm run check`
runs it). That parity is the whole point here: both repos write titles into the
**same** `listings` table — this one for the iOS and Android apps, the web one for
`/host/new`, the host edit form and the dashboard wizard — so a rule living in only
one of them means `12345` is refused on the website and published from the phone,
into the same grid. `test/unit/listing-title-policy.test.mjs` is the same suite in
both: that digit-only, symbol-only and Arabic-Indic-digit titles are refused, that
the Franco-Arabic and Arabic titles above still get in, that invisibles do not pass
for content, and that the code chosen for each refusal is the one the host can act on.

**The rule reaches the phones as a translation, not as a 400.** Enforcing it only here
was still enforcing it three steps too late: the mobile add-listing wizard is four
steps, its step 1 gated on `title.isNotBlank()`, and the refusal arrived from this API
on step 4 — after Location, Details and Review, with no way back to the offending field
but the Back button. (The website never had that failure mode: `/host/new` is a single
page whose only gate already runs this file.) Both apps now carry a hand-written
`ListingTitlePolicy` — `mobile/android/app/src/main/java/com/quickin/app/ListingTitlePolicy.kt`
and the enum of the same name in `mobile/ios/Sources/AddListingView.swift` — checked on
step 1 of the create wizard and on the editor, with the sentence shown under the field.
`MIN_TITLE_LETTERS` / `MAX_TITLE_LENGTH` are the contract between all four copies;
`ListingTitlePolicyTest.kt` mirrors the suite above case for case and is what notices
when Kotlin drifts. Nothing can run the Swift copy — that project has no test target —
so it is the one to change by eye, and the parity script's header says so.

## A listing has to say enough to be a listing

`createListing` required a **title and a price. That was all.** Every other column
went in as whatever arrived, or `null` — so a listing reached the `listings` table
with no description, no address, no curated area, no map pin and not one photo, from
either door onto this database. The result is a listing a guest cannot **read** (no
description), cannot **find** (no region to filter by), cannot **see** (no photos)
and cannot **place** (no pin, so it is missing from the map the whole browse
experience is built on). Both mobile wizards had already reached half of that
conclusion on their own — each required the area and the pin, neither required a
description or a photo — which is the worst number of clients to nearly agree.

**`src/lib/local/listing-completeness-policy.ts`** decides now, on both doors:

| Door | What it does |
| --- | --- |
| `createListing` | Judges the **whole** listing — a description (at least `MIN_DESCRIPTION_LETTERS`, 20), an address, an area, a map pin, a property type and at least `MIN_LISTING_PHOTOS` (1) photo. Throws `ListingInputError`, so the create route answers **400** with the sentence the host has to act on |
| `updateListingDetails` | Judges only the fields the **patch touches** (`checkListingEdit`). Clearing a field is touching it, so a listing cannot be created complete and then emptied out |
| `deleteListingImage` | Refuses to remove the **last** photo. Counted after the delete, inside the transaction, so the `ROLLBACK` puts it back. Without this the photo rule is bypassable one image at a time — which is exactly how the mobile apps remove them |

The floors count **letters**, not characters, for the same reason
`listing-title-policy.ts` counts them: `....................` is twenty characters and
no description at all. `letters` is reported before `tooShort`, so a box of symbols
hears the real problem instead of being told to add a twenty-first one.

The edit door is deliberately narrower than the create door, because a patch is
partial by design: the iOS app re-submits a proof of ownership with
`PATCH { ownership_doc }` and nothing else, and its edit screen never sends `images`
at all. Re-running the create check on the merged row would refuse both, and would
hold a host's price change hostage to a description their listing never had. The
two-column rules are merged before judging, so patching `lat` alone is still judged as
a pin against the stored `lng`, and swapping the region on a listing that names a
resort is still judged as an area.

The **resort is not required**, and a resort **answers the area requirement on its
own** — a standalone villa belongs to no compound, and `resolveResortSelection`
already derives the region from a chosen resort, so demanding the region separately
would refuse a listing that names its compound and then fill the region in a line
later.

This is a completeness rule, not a quality one: whether the description is any *good*
is what the `/ops` review is for, and every new listing still lands there as
`pending`.

`listing-completeness-policy.ts` is byte-identical to the web project's copy;
`scripts/check-listing-completeness-policy-parity.mjs` fails if they drift (`npm run
check` runs it). That parity is the point — both repos write into the **same**
`listings` table, so a rule living in only one of them means a listing with no photos
is refused on the website and created from the phone, into the same explore grid.
`test/unit/listing-completeness-policy.test.mjs` is the same suite in both: that a
title and a price alone are refused, that each required field is caught when it alone
is missing, that the first problem is reported in **form order**, that half a pin is
no pin while `0,0` is a real coordinate, that a non-array `images` value is zero
photos rather than an exemption — and, for the edit door, that clearing any required
field is refused while a field the patch never mentions is left alone.

## A place has to have somewhere to sleep — and not twenty of them

Bedrooms, beds and bathrooms were floored at **zero** on both doors: `createListing`
wrote `Math.max(0, Math.floor(value ?? 1))` straight into the row, the patch door
asked for a whole number of at least `0`, and both mobile wizards' steppers went
**down to 0** — so a host could publish a chalet with 0 bedrooms, 0 beds and 0
bathrooms. Those three numbers are the line under every listing card ("0 bedrooms ·
0 beds · 0 baths"), they are what a guest filters and compares on, and a stay with
nowhere to sleep is not a stay. `max_guests` had a floor of 1 already, because a
0-guest listing cannot be booked at all (`createBooking` checks `guests <=
max_guests`) — the other three simply never got one.

**`src/lib/local/listing-capacity-policy.ts`** decides now, for all four counts:

| Door | What it does |
| --- | --- |
| `createListing` | Judges `bedrooms`, `beds`, `bathrooms` and `max_guests`. An **omitted** field still falls back to its documented default (1/1/1/2) — a client that never asks the question is not the same as a host answering zero — but a value that IS sent must clear the floor and the ceiling. Bedrooms are judged against the property type the row will actually store, `?? 'Apartment'` included. Throws `ListingInputError`, so the create route answers **400** |
| `updateListingDetails` | Same rule on each of the four capacity branches, so a listing created with a real capacity cannot be edited down to nothing — or up to forty bedrooms. `bedrooms` and `property_type` are judged as a **pair**, because the cap on one comes from the other and a patch may carry either half: whichever half is absent is read from the row (the way the pin and the weekend rate are read) and the pair that RESULTS from the save is what gets judged. That includes `{ property_type: 'Cabin' }` **on its own** — it changes no number, but it makes the stored 8 bedrooms a Cabin's, and 8 is not a Cabin. A patch that touches neither reads nothing extra |

Each count is a **whole number of at least `MIN_CAPACITY` (1)**.

### …and not more than a place of that kind can hold

There was no upper bound at all, on any door. The mobile steppers stopped at 20
bedrooms because that is as far as the control scrolled, not because anything refused
a bigger number, and the API refused nothing — so Neon carries a **Studio with 27,373
bedrooms** and a **Chalet with 12**. Numbers like that mean nothing to a guest, sort to
the top of a bedrooms filter, and read as a broken product rather than as a typo.

Two ceilings, because "too many" only means something once you know what the place is:

| What | Ceiling |
| --- | --- |
| `bedrooms` | **Per property type** — `MAX_BEDROOMS_BY_PROPERTY_TYPE`: Apartment 5, House 6, Villa 8, Cabin 3, Studio 1, Loft 3, Chalet 6, Cottage 4, Guest suite 2. A type the table does not name (`Guest House`, or anything a later release adds) gets `DEFAULT_MAX_BEDROOMS` (8) |
| `beds`, `bathrooms`, `guests` | One blanket ceiling each — `MAX_CAPACITY`: 30, 20, 32. No per-type table, but the same keypad types into them, so leaving them open would move 27,373 one field to the right |

`DEFAULT_MAX_BEDROOMS` is the **most permissive** number in the table on purpose: a
type product has not ruled on must never be judged harder than one they have. For the
same reason the error sentence names the type only when the table actually carries it
— "a Guest House can have at most 8 bedrooms" would state a rule that does not exist.

The ceilings apply to the **edit** door too, so a stored row that exceeds them is shown
as it is and blocks Save until the host corrects it — the same treatment a stored `0`
already got. Four rows on Neon are in that state today (a Studio at 27,373, a Chalet at
12, two Apartments at 0); all four are unpublished, and no published listing is affected.

`parseCapacity` is strict where `Math.floor(Number(v))` was lenient: `2.5`, `1e3`,
`0x2`, `true` and `['2']` are refused rather than silently rounded into a number
nobody typed, and Arabic-Indic digits (`٣`) are folded to ASCII first, because these
values arrive as JSON from the mobile apps where no browser number input is involved.
`required` is reported before `notWhole` and `tooFew` before `tooMany`, so an empty
field hears "you skipped this" rather than being told that nothing is not a whole
number, and a value is only measured against the ceiling once it is known to be one.

**A studio has exactly 1 bedroom.** Product's table says a studio "must be 0", meaning
it has no separate bedroom; `MIN_CAPACITY` is 1. The two statements are the same
statement — the single room IS the bedroom — so a studio's floor and ceiling are both
1: it may not claim a second, and it may not claim none. If studios should instead be
modelled with 0 bedrooms, `MIN_CAPACITY` is the one constant to change (and
`test/unit/listing-capacity-policy.test.mjs` the one suite to update).

`listing-capacity-policy.ts` is byte-identical to the web project's copy;
`scripts/check-listing-capacity-policy-parity.mjs` fails if they drift (`npm run check`
runs it) — both repos write into the **same** `listings` table, so a floor living in
only one of them means "0 beds" is refused on the website and created from the phone.
`test/unit/listing-capacity-policy.test.mjs` is the same suite in both: that `0` and
the string `'0'` are refused for every field, that a blank field is `required` rather
than `notWhole`, that fractions and exotic JSON shapes are refused instead of floored,
that Arabic-Indic digits are read as the numbers they are, that each refusal carries
the code, field and bound a client needs to localize it, and — transcribing product's
table so a change to the module has to be a deliberate change to the test too — that
every type accepts its maximum and refuses one more, that the type is matched however
a client cased or spaced it, and that ordinary listings (a 3-bedroom chalet, a
2-bedroom apartment) still save, which is the half a badly chosen cap would break.

The two mobile apps carry the same rule again, by hand, in
`mobile/ios/Sources/ListingCapacityPolicy.swift` and Android's
`ListingCapacityPolicy.kt` — each with its own mirror of this suite
(`mobile/ios/Tests/run.sh`, `./gradlew testDebugUnitTest`). A change to
`MIN_CAPACITY` or to the bedroom table belongs in all four files.

## A host can rent out a single room

Added 2026-12-16. Besides a whole place, a host can list **one private room** in a
home they share. It is one more property type, **`Room`**, in `PROPERTY_TYPES`
(`db.ts`) and every client picker, so no migration was needed; the explore
`propertyType` filter and the AI search already carry it. Shared rooms (several
guests in one bedroom) are deliberately **not** offered.

**`src/lib/local/listing-room-policy.ts`** decides what a room must say:

| Rule | Where |
| --- | --- |
| A Room has **exactly 1 bedroom**, same as Studio | `room: 1` in `MAX_BEDROOMS_BY_PROPERTY_TYPE` (listing-capacity-policy.ts) |
| A Room must say whether its bathroom is **private or shared**: exactly one of the amenity tags `Private bathroom` / `Shared bathroom`. None → `bathroomRequired`, both → `bathroomConflict`, both 400 with the sentence from `roomProblemMessage` | `createListing`, `updateListingDetails` |
| Any other type carries **neither** tag: `normalizeRoomAmenities` strips them, so turning a Room back into an Apartment drops "Shared bathroom" | same |

The bathroom answer lives in the existing `amenities text[]` column, so it reaches
every surface with no API shape change. Clients detect a room with
`property_type = 'Room'` and read the tag to show "Private room · Private
bathroom" on cards, on the listing page and on the booking screen.

On the edit door `property_type` and `amenities` are judged as a **pair**, like
bedrooms: whichever half the patch leaves out is read from the row.
`{ property_type: 'Room' }` alone is refused unless the stored amenities already
answer the bathroom question; `{ property_type: 'Apartment' }` alone also writes the
amenities back without the tag.

The file is byte-identical to the web project's copy;
`scripts/check-listing-room-policy-parity.mjs` fails on drift (`npm run check` runs
it). `test/unit/listing-room-policy.test.mjs` (the same file in both repos) covers
type matching, the one-bedroom cap, reading/replacing the tag, both refusals, that
other types always pass, and normalization on a type change. Mirrored by hand in
iOS `ListingRoomPolicy.swift` and Android `ListingRoomPolicy.kt`.

## A night costs what the host said that night costs

A listing carries one `price_per_night`, but a host does not want one price. They want
the long weekend to cost more than the Tuesday after it, Eid to cost more than March,
and the week nobody books to cost less than either. The **host calendar** is where they
say so, one day at a time.

The rule is a ladder, and the calendar sits on top of it:

```
listing_date_prices  →  monthly_weekend_prices[month]  →  weekend_price (both on the listing's weekend_days)  →  monthly_prices[month]  →  price_per_night
```

A day the host pinned beats every seasonal rule. That is the whole point: "this Thursday
is a holiday, charge 6,000" has to survive a weekend rate and a month rate that both
disagree.

**"Reset to default" deletes the row; it does not write the base price.** A day pinned at
whatever the base happened to be would look identical — right up until the host edited
their listing's price, at which point that day would silently stop following it. The
absence of a row is the only honest way to say "this day has no opinion of its own".

**A day's price is the price of the NIGHT that starts on it.** A stay `[check_in,
check_out)` is charged for `check_in … check_out-1`, so the checkout day is never priced.
Aug 15 → Aug 18 is three nights, not four.

The ladder is written **twice**, in `date-pricing-core.ts`: once as `resolveNightPrice()`
for the clients' previews, and once as `sqlWithDatePrice()` for the per-night sum that
runs inside Postgres. They must answer the same number for the same day — a client's
preview and the server's charge disagreeing is the failure this feature invites — so the
file is byte-identical across both repos, guarded by
`scripts/check-date-pricing-core-parity.mjs`.

Prices land on the calendar the same way they land on a listing: the host reads and edits
their **raw** rate, and the guest figure is derived at read time by the commission markup
and never stored (see *Platform commission* above). `GET …/calendar` decides which of the
two it returns from the bearer token, exactly like the listing projections — so a host
cannot accidentally be shown, and then re-save, the marked-up number.

**A booked night is not editable.** `bookings.total_price` is snapshotted when the
reservation is taken, so a later price change can never restate a stay a guest already
agreed to — the guard is about not misleading the host, not about data safety. Days held
by a reservation come back in `skipped` rather than failing the whole request, because a
host dragging across a month will cross a booking routinely and refusing the edit
outright would make the calendar unusable.

Availability lives in the same calendar. `listing_blocked_dates` stores half-open
`[start, end)` **ranges** (that is what the mobile range picker and the older
`/availability` endpoint write), but the calendar edits single **days** — so "unblock the
Wednesday in the middle of this week-long block" cannot be expressed as a DELETE. The
spans that overlap what the host touched are exploded into days, changed, re-merged and
rewritten; notes ride along per day, so splitting a *maintenance* block leaves two
*maintenance* blocks rather than two unlabelled ones. That is `applyBlockChange()` and
`blockRewriteWindow()`, both pure and both tested.

### Resolved: the web vs backend stay totals

**Fixed 21 Aug 2026.** The two projects used to run different ladders below the calendar
rung, so the same listing and the same dates produced a different total depending on
which client took the booking:

| | was `quickin-backend` | was `quickin-frontend` | now (both) |
| --- | --- | --- | --- |
| Weekend rung | hardcoded Fri/Sat | the listing's `weekend_days`, skipped when NULL | `weekend_days`, defaulting to Fri/Sat |
| Monthly rung | applied | **not applied** | applied |
| Length-of-stay discount | applied in `createBooking` | **not applied** | applied |

The tiebreak was not a matter of taste. `resolveNightPrice()` in `date-pricing-core.ts`
is byte-identical in both repos and is what the CLIENTS use to preview a price — so it
was already the agreed spec, and **both** SQL ladders had drifted from it in different
directions. Each server was charging something the guest had not been quoted.

All three rungs now come from `date-pricing-core.ts`, which the parity guard covers:

- `perNightSeasonalSql(dateExpr, alias)` — weekend → month → base, the SQL twin of
  `resolveNightPrice`.
- `stayDiscountPercentSql(checkIn, checkOut, alias)`, `stayDiscountFactorSql(...)` built
  on top of it, and their twin `stayDiscountPercent()` — `weekly_discount` from 7
  nights, `monthly_discount` from 28, whichever applies (they never compound), clamped
  at 100% so a stay total can never go negative. The percent is a builder of its own
  because the quote SHOWS it while the booking CHARGES with it; see *the discount the
  web never showed* below.

`npm run check` proves the file is identical across the repos; it cannot prove the SQL
and TypeScript rungs inside it agree with each other. **`scripts/_verify-night-price.mjs`
does** — it runs both against a real database over weekend/monthly/NULL/empty-array
cases. Run it after touching either rung.

### Resolved: the length-of-stay discount the web never showed

**Fixed 15 Sep 2026.** A host set a weekly or monthly discount, saved it, and a guest
booking on the **web** was quoted the full undiscounted total — then charged the
discounted one. The discount was never missing from the money; it was missing from the
page, which is the worse half of the two: the number a guest agrees to is the number
they are shown.

Nothing was wrong in this repo's arithmetic. `createBooking` had discounted the stay
since the ladders were unified (above), and `getStayQuote` returned `discountPercent`
and a discounted `total` all along. The web simply never asked:
`explore/[id]/reserve-panel.tsx` summed the per-night list from
`GET /api/local/listings/:id/calendar` — an endpoint that prices **nights**, and a
night has no idea how many other nights are beside it. The discount comes off the
**stay**, so no amount of summing nights could ever produce it. iOS had been reading
`/quote` and showing a discount row for the same listing the whole time.

| | was (web) | now (web) |
| --- | --- | --- |
| Price source | `GET .../calendar`, summed client-side | `GET .../quote`, the same figure the booking is priced against |
| Length-of-stay discount | **never applied, never shown** | its own line in the breakdown, subtotal → discount → total |
| Offline/pre-quote estimate | base + weekend rungs only | the same, plus `stayDiscountPercent()` on the listing's two rates |

The web-side fix is in `quickin-frontend`. What changed **here** is the one thing that
let the bug recur quietly: `getStayQuote` had derived `discount_percent` from a CASE
hand-copied out of `stayDiscountFactorSql` rather than from the shared builder, so an
edit to `WEEKLY_DISCOUNT_MIN_NIGHTS` / `MONTHLY_DISCOUNT_MIN_NIGHTS` would have moved
what a guest is charged without moving what they are told. Both now come from
`stayDiscountPercentSql()`, and `stayDiscountFactorSql()` is expressed in terms of it —
there is one CASE in the codebase, and the quote and the booking read the same one.

### Resolved: a weekend the host chooses

**Fixed 26 Aug 2026.** "Weekend" is not Friday and Saturday everywhere, and it is not
Friday and Saturday for every property — a chalet's busy nights are not a city flat's.
`listings.weekend_days` (`integer[]`, `0`=Sun … `6`=Sat) is what the ladder reads, and
`NULL` means "the host never chose", which falls back to Fri+Sat.

The column existed, the ladder read it, and **nothing ever wrote it.** When the two
backends were merged this door was dropped along with `?asHost` (see
*The host edit form reads RAW prices*):

| | was | now |
| --- | --- | --- |
| `LISTING_COMMON_COLS` | absent — no client ever received the days | selected, in **both** projections |
| `createListing` | absent — the create door dropped them | `weekendDays`, resolved with the rate |
| `ListingPatch` | absent — the edit door dropped them | `weekend_days`, resolved with the rate |
| `source` label (calendar + quote) | hardcoded `dow IN (5, 6)` | `weekendNightSql()`, the price's own expression |

The symptom was silence in three directions at once. The web forms rendered day pills,
validated them and PATCHed `weekend_days` into a route that ignored the key — and could
not seed the pills on the edit form either, since the read never returned them, so a
host who had chosen Thu+Fri was shown Fri+Sat every time they opened their own listing.
Both mobile apps had no picker at all and said so in their copy ("Applied on Fri + Sat
nights"). Nothing threw anywhere.

**The rate and the days are one field with two column names**, and
`listing-pricing-core.ts` — now byte-identical across both repos, guarded by
`scripts/check-listing-pricing-core-parity.mjs` — is the only place that decides what a
pair means. `resolveWeekendSchedule(rate, days)`:

- **no rate** → no days, always. Clearing the weekend price clears its days at every
  door, so weekend pricing cannot be left half-on.
- **days absent** → on **create**, `DEFAULT_WEEKEND_DAYS`: the client never asked the
  host, and Fri+Sat is what its own UI promised them. On **patch**, the stored set is
  left alone — an older mobile build sends the rate by itself, and it must not stamp
  Fri+Sat over a weekend the host moved on the web.
- **days empty under a real rate** → refused (`noDaysChosen`). The host cleared every
  pill, so the rate could never be charged on any night; guessing Fri+Sat back would put
  two days back without telling them.
- **all seven days** → refused (`wholeWeek`). That is a nightly price wearing a
  weekend's name, and it leaves `price_per_night` applying to no night at all.

Patching the days alone is allowed and reads the stored rate first to judge the pair —
"I moved my weekend to Thu+Fri" is a whole edit on its own.

`weekend_days` is in `EDITABLE_LISTING_FIELDS`, so changing it re-queues the listing for
review exactly as changing the weekend **price** already did.
`test/unit/listing-pricing-core.test.mjs` is the same suite in both repos and locks each
of those four answers, including that an absent day set and an empty one are never
squashed together.

The label fix is the same class of bug one layer down: the price and the `source` badge
beside it were built by two different expressions, and only one of them had been taught
about `weekend_days`. A Thu+Fri host was charged the weekend rate and told the night was
`base`. `weekendNightSql()` is now the single expression both use.

### Resolved: a weekend or seasonal rate of `0`

**Fixed 26 Aug 2026.** A host typed `0` into Weekend price, or into August under
Seasonal pricing, and the listing saved. No error, no warning — and no weekend rate
either. Reported against iOS and Android; the API was the layer that made it possible on
every client at once.

Every layer coerced the zero away instead of refusing it:

| | was | now |
| --- | --- | --- |
| `createListing` | `cleanPrice(0)` → `null` → `weekend_price` stored NULL | `checkWeekendPrice` → **400** `Weekend price must be greater than 0` |
| `createListing` | `cleanMonthlyPrices` kept only positive months → the month vanished | `checkMonthlyPrices` → **400**, naming the month |
| `updateListing` | same two helpers, same silence | the same two checks, same messages |
| iOS `SeasonalPricingFields.parseWeekend` | `nil` for anything ≤ 0 | `ListingPricingRules.checkPrice` — refused in the field and on save |
| Android `toDoubleOrNull()?.takeIf { it > 0.0 }` | dropped | `ListingPricingRules.checkPrice` — same |

`cleanPrice` and `cleanMonthlyPrices` are gone. Both doors now run
`listing-pricing-core.ts`, which is the file the two web forms already ran before
submitting, so the API and the website judge these fields with one file
(`scripts/check-listing-pricing-core-parity.mjs` keeps the two copies identical).

**Empty is still how a rate is cleared, and that is the half that must not break.**
`null`, `undefined` and `''` all mean "no weekend rate" and still save; clearing the rate
still takes its `weekend_days` with it. Nothing that reaches these doors ever meant
"clear" by sending a zero — both mobile clients send an explicit `null`, and the web
forms refuse a typed `0` before they submit — so refusing `0` costs no client anything.

The month is **named** in the refusal (`monthPriceMessage`): a host with twelve month
fields open needs to know which one to fix. The API says it in English; the web forms and
both mobile apps name the month in the reader's own language from their own month
formatter.

`test/unit/listing-pricing-core.test.mjs` (both repos) locks the rules and the messages;
`test/listing-edit.mjs` locks both doors end to end — every zero/negative/non-numeric
shape 400s on create and on patch, and clearing still 200s.

### A card shows the lowest night: "From X / night" (2 Dec 2026)

A chalet at 5,000 a night, 7,000 on Fri/Sat and 3,000 in September used to show
**5,000** on every card, because cards read the base `price_per_night`. The ladder above
decides what a night actually costs, so the card now advertises the **cheapest night the
ladder produces**, and every client prints it as "From 3,300 EGP / night" (the guest
figure, commission included).

`GET /api/local/listings`, `GET /api/local/wishlist` and `GET /api/local/wishlists`
carry a new field, **`from_price`** (guest, commission-inclusive). Single-listing
reads do not have it, so clients fall back to `price_per_night` when it is missing.

| Rule (user-confirmed) | What it means |
| --- | --- |
| Window | Today (Cairo) and the next 364 nights, so every month rate is seen once |
| Searched dates | With `checkIn` + `checkOut`, the window is **the stay's nights** (`checkOut` itself excluded) |
| Availability | Only nights not booked (`holdsDatesSql`) and not blocked count |
| Nothing available | The lowest night **anyway**. A card always has a price |
| Filter + sort | `minPrice` / `maxPrice` and `price_asc` / `price_desc` act on `from_price`, so the slider means the number on the card |

Every rung is the ladder's own: a pinned calendar day, then weekend, then month, then
base. The rule lives in `from-price-core.ts`: `fromPriceWindow`, `lowestNightPrice`
(the TypeScript twin) and `fromPriceRawSql`. The query runs as a `CROSS JOIN LATERAL
… fp` in `getListings`, so the WHERE and ORDER BY read the same `fp.from_raw` the
SELECT prints. The markup goes on after the `MIN`, which is safe because it is
monotone.

**Performance:** the query runs for every listing on every home-page search, so it is
set-based. Calendar prices are a `LEFT JOIN`, and booked plus blocked spans fold once per
listing into a `range_agg` multirange that each night is tested against. That is about
10× faster than per-night `EXISTS` lookups (~0.6 ms per listing locally). It needs
Postgres 14+.

Tests: `test/unit/from-price-core.test.mjs`.

## Listing photos live in Blob, not in the database

`listing_images.url` used to hold the photo itself — a `data:image/jpeg;base64,…`
string of 250–640 KB per picture. The cost of that was not subtle:

| | before |
| --- | --- |
| `GET /api/local/listings` | **7,290,461 bytes** for **two** listings |
| of which `listing_images` | 7,288,792 bytes — **99.97%** |
| `/en/explore` HTML | 8.4 MB (the server component serialises the same photos into the RSC payload) |
| wall clock | 38–68 s, against a TTFB of 0.64 s |

It was never a slow query. It was twenty full-resolution JPEGs inlined into JSON,
served `Cache-Control: no-store` so every visit paid for them again, and growing
linearly — 50 listings would have been ~180 MB and the page would never have
finished loading. Base64 also inflates the bytes by a third and, not being a URL,
defeats every cache between Postgres and the screen.

Photos are now uploaded to Vercel Blob and the row stores the returned https URL:
~100 bytes per photo, served from the CDN as an immutable cached object.

- **`listing-image-core.ts`** — pure logic: parse a data URL, size it, name its
  blob key, and the per-listing photo cap `MAX_LISTING_PHOTOS` (15) with `fitsPhotoCap`.
  Unit-tested (`test/unit/listing-image-core.test.mjs`).
- **`blob-store.ts`** — the upload itself. `storeListingPhotos(listingId, srcs)`
  is called by `createListing`, `updateListing` and `addListingImages`, always
  **before** the transaction opens — an upload is network I/O and must not run
  while a row lock is held.
- **`scripts/backfill-listing-images-to-blob.mjs`** — moves rows already written.
  Re-runnable; `--dry-run` reports without uploading.

```bash
DATABASE_URL='<url>' BLOB_READ_WRITE_TOKEN='<token>' node scripts/backfill-listing-images-to-blob.mjs --dry-run
```

**Both url shapes stay legal, permanently.** With no `BLOB_READ_WRITE_TOKEN`, and
if an upload fails, the data URL is stored exactly as before — a missing store or
a Blob outage costs a slow response, never a host who cannot add a photo. Any
reader that assumed every url were an https link would blank the photos on every
listing the backfill has not reached.

**The list response deliberately still carries the whole gallery.** Trimming it to
a cover photo looks like an easy win and is not one: iOS reads the gallery straight
off the LIST payload — `ListingDetailView` holds `let listing: Listing` and never
refetches it — so a trimmed list would leave a tapped card showing one photo
instead of ten. At ~100 bytes a URL the full set costs ~1 KB per listing; trimming
was only ever a workaround for the base64 bloat this section removes.

## A listing's photos arrive in more than one request

`POST /api/local/listings` used to be handed the whole listing at once, photos
included, and a host who attached the ten the wizard offers got:

```
Couldn't create the listing (413).
```

Nothing in this codebase produced that. The backend runs as a Vercel function and
the platform refuses a request body over **~4.5 MB before the function is invoked**,
so there was no route, no validation and no `{"error"}` — just a bare 413 the app
could only render as a number. Measured against the deployed backend:

| body | answer |
| --- | --- |
| 4.19 MB | `401 {"error":"Please sign in"}` — reached the function |
| 4.61 MB | `413` — never did |

A phone photo re-encoded to 1600 px at quality 0.8 is 300–700 KB once base64 has
added its third, so ten of them is 3–7 MB: sometimes under the wall, sometimes over
it, which is why this looked intermittent.

**The clients now split the upload**, and the endpoints for it already existed:

1. `POST /api/local/listings` — the fields, the cover photo, and as many more
   photos as fit under the budget. At least one photo always travels with it,
   because `checkListingCompleteness` refuses a listing with none.
2. `POST /api/local/listings/:id/images` — the rest, one budgeted batch per
   request, appended in order.
3. `PATCH /api/local/listings/:id { ownership_doc }` — only when the document was
   too big to share a body with the photos (its own cap is 3.5M chars).

iOS decides the split in `ListingPhotoUpload.swift` (`mobile/ios`, unit-tested by
`Tests/ListingPhotoUploadTests`) with a 3.5 MB ceiling per request — well under the
wall, because the margin costs one extra round trip and being wrong costs a host
their listing. Photo quality is deliberately untouched: re-encoding smaller was the
other way to make ten photos fit, and it would degrade every listing on the site to
serve a limit that has nothing to do with photos.

**Nothing changed server-side about what is accepted** — `MAX_LISTING_PHOTOS` is
15 per listing (raised from 10 on 2026-12-07; defined in `listing-image-core.ts` and
unit-tested there, re-exported by `db.ts`) and `MAX_IMAGE_CHARS` still 3.5M per photo, counted across the
create and the appends alike.

### …so a create must not announce itself three times

Appending photos is a host edit, and every host edit re-queues the listing and says
so: the host gets "Listing back under review — hidden from guests until approved"
and every admin gets "…was edited by its host and is waiting for approval". True of
a listing that was live; nonsense about a listing created seconds ago that has never
left the queue — and it now arrived once per batch.

`listing-requeue-core.ts` (`shouldAnnounceRequeue`, unit-tested by
`test/unit/listing-requeue-core.test.mjs`) gates the announcement on the row as it
stood **before** the edit: a listing already `pending` and unpublished has nothing
to announce. `addListingImages`, `deleteListingImage` and `reorderListingImages`
read that state under the same row lock ownership takes, before the re-queue
overwrites the answer.

The re-queue UPDATE itself is untouched — it is idempotent, and skipping it would
leave a stale `review_note` on the row. Only the notifications are gated, and only
for a listing that was already in the queue: editing a live listing still tells the
host why it disappeared and still pings /ops.

## Every account needs a complete profile

Phone + ID became mandatory at signup on 2026-11-13, but only for accounts created
after that (`users.identity_required`). Since 2026-12-02 **every** account, whenever
it was created, must have on file: a **full name**, a **phone**, an **ID document**
(pending counts — the review is the reviewer's move) and, for **approved hosts only**,
a **payout destination**. The rule is `src/lib/local/profile-completion-core.ts`;
`getIdentityState` folds `profile_complete` / `profile_missing` into `/api/auth/me` and
every auth response.

While anything is missing, the clients hold the user on a blocking "Complete your
profile" screen (with a way out to their existing bookings), and the API refuses
exactly these NEW actions with `403 { error, code: 'profile_incomplete', missing }`:

| Action | Route |
|---|---|
| Book | `POST /api/local/bookings` |
| Create a listing | `POST /api/local/listings` (and the advisory `GET /api/local/host/listing-gate`) |
| Republish a listing | `PATCH /api/local/host/listings/:id/visibility` with `is_published: true` (unpublishing is never gated) |
| Comment / host reply | `POST /api/local/listings/:id/comments`, `PUT …/comments/:commentId/reply` |
| Apply to host | `POST /api/local/host/apply` |

Work already in flight keeps running: published listings stay live, hosts can still
accept/decline requests, guests can still pay for and cancel bookings they made.
A **rejected** ID now blocks booking (`identity_rejected`) for every account, not
only post-cutover ones. Saving the missing fields through
`POST /api/local/account/profile-completion` lifts every block at once — there is no
flag to clear; the state is derived on each read. No migration.

## Environment

| Var | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | Postgres connection string. Falls back to `postgresql://ahmedfarahat@127.0.0.1:5432/quickin_local` for local dev. Managed Postgres (Neon/Vercel/RDS) uses TLS automatically. |
| `AUTH_SECRET` | yes (prod) | Secret used to HMAC-sign auth tokens. Defaults to a dev secret — set a real one in production. |
| `GOOGLE_CLIENT_ID` | optional | Enables `/api/auth/google` (Google ID-token audience). |
| `FLASH_CLIENT_ID` / `FLASH_CLIENT_SECRET` | for Flash | Flash API client credentials (Basic auth for `POST /v1/auth/token`). |
| `FLASH_INTEGRATION_ID` | for Flash | The numeric integration id Flash assigned (one per payment method — Flash and Instapay-via-Flash have different ids). |
| `FLASH_HMAC_SECRET` | for Flash | Verifies webhook signatures. Without it Flash counts as **unconfigured** — an automatic method we can't authenticate isn't offered. |
| `FLASH_BASE_URL` | optional | Defaults to production `https://beta-api.useflash.app`. Staging is `https://stg-api.useflash.app`. **All four credentials above must be set** or Flash stays out of `available_methods` whatever the admin toggle says. |
| `CRON_SECRET` | yes (prod) | Bearer secret Vercel sends to `/api/cron/*`. **Opt-in guard**: unset, the cron routes are open to anyone — and `host-response-alerts` sends hosts reminders, so set it in production. |
| `PUBLIC_API_URL` | optional | Origin used in calendar export links, e.g. `https://quickin-backend.vercel.app`. Unset, production uses Vercel's `VERCEL_PROJECT_PRODUCTION_URL` and everything else the request's own origin. Hosts paste these links into other sites, so set it if the API ever moves to a custom domain. |
| `BLOB_READ_WRITE_TOKEN` | optional | Vercel Blob store for listing photos. Injected automatically when a Blob store is linked to the project; locally via `vercel env pull`. **Unset is a supported state** — photos then keep being stored inline as data URLs, exactly as they were before. See [Listing photos live in Blob, not in the database](#listing-photos-live-in-blob-not-in-the-database). |

## Run the whole stack locally

Everything runs locally — no Vercel, no Neon, no SMTP account needed.

```bash
# 1. a local Postgres (any 14+)
brew services start postgresql@14
createdb quickin_local

# 2. build the ENTIRE schema + demo data + your admin login, one command
export DATABASE_URL=postgresql://localhost:5432/quickin_local
SUPERADMIN_EMAIL=you@quickin.app SUPERADMIN_PASSWORD='LocalDev12345' \
  node scripts/setup-local.mjs

# 3. run the apps (each in its own shell, DATABASE_URL exported in both)
npm run dev                                    # API      → :4000
cd ../../quickin-frontend && npm run dev       # web+/ops → :3000
```

Then sign in to the admin console at **http://localhost:3000/ops/login**.

`setup-local.mjs` is idempotent — re-run it any time to pick up new migrations. It
refuses to touch a non-local `DATABASE_URL` unless `ALLOW_REMOTE=1`, because it seeds
demo data.

> **`local-backend/init.sql` alone is NOT a working schema.** It creates the base
> tables, but 20+ later `scripts/migrate-*.mjs` files add columns and tables the apps
> actually read (`users.is_host`, `bookings.paid_at`, `host_applications`,
> `id_verifications`, …). A DB built from `init.sql` only will 500 on several
> endpoints. `setup-local.mjs` runs all of them in order.

Optional locally:

| Variable | Without it |
| --- | --- |
| `SMTP_*` | OTP and staff-reset codes are printed to the server console instead of emailed (the reset UI shows the code) |
| `STAFF_AUTH_SECRET` | Falls back to a dev default — fine locally, **set it in production** |
| `FIREBASE_*` | Push notifications are inert |

### Seeding just the schema

```bash
psql "$DATABASE_URL" -f local-backend/init.sql   # base tables only — see the warning above
```

## Testing

**Every addition to this repo must be documented above and covered by a unit test.**

```bash
npm test          # offline unit tests — no database, no network, ~1s
npm run check     # parity guards + unit tests. Run before EVERY deploy of EITHER repo.
npm run test:watch
```

`node --test`, zero dependencies (Node 22 ships `node:test`, `node:assert` and native
`.ts` type-stripping).

| Path | What it is | Safe to run anytime? |
| --- | --- | --- |
| `test/unit/*.test.mjs` | **Unit tests.** Offline, assertion-based, what `npm test` runs. | Yes |
| `test/*.mjs` | **Live-HTTP smoke scripts that hit PRODUCTION** and write real rows. | **No** — run deliberately |
| `scripts/_guardtest.mjs` | The original offline guard script (phone numbers only). Superseded by `test/unit/contentguard.test.mjs`; kept because it still passes and costs nothing. | Yes |
| `scripts/check-*-parity.mjs` | Fail if a file duplicated across both repos has drifted. Includes `payment-flow-core.ts`, which now carries the stay-pass gate as well as the payment stages. | Yes |
| `scripts/_verify-*.mjs` | **Database-backed proofs** of things a unit test cannot reach — that the SQL and its TypeScript twin agree, or that a whole flow behaves. They need `DATABASE_URL` and create/delete their own fixtures. | Against a LOCAL database |

The scripts name `test/unit/*.test.mjs` explicitly rather than passing a directory —
Node treats *every* file under `test/` as a test file, so a bare `node --test` would
fire the production smoke scripts.

### Writing a testable module

Node's ESM resolver rejects the extension-less relative imports this codebase uses
(`import { pool } from './pool'`), so `db.ts`, `auth.ts` and friends **cannot be
imported by a test at all**. The rule that works around it:

> Pure logic lives in a `*-core.ts` module with **no runtime imports**. `db.ts`
> imports the core — never the reverse. A test then imports the core directly, with
> an explicit `.ts` extension.

`src/lib/local/resort-core.ts`, `payment-config-core.ts`, `contentguard.ts`,
`moderation-core.ts`, `disputes-core.ts`, `ranking-core.ts`, `phone-core.ts`,
`name-policy.ts`, `password-policy.ts`, `email-core.ts`, `listing-geo-policy.ts`,
`listing-title-policy.ts`, `listing-review-note-core.ts`, `profile-core.ts` and
`account-status-core.ts` are the working examples.

`name-policy.test.mjs` carries the signup name rule in both directions: that `12345`,
`٠١٢٣٤`, `0100`, `Layla2`, `j.doe`, an emoji and `-----` are refused, that `Ma7moud`
joined them when the rule tightened to letters-only, and — the half that matters more —
that `Bo`, `محمد أحمد`, `مُحَمَّد` with its harakat, `李伟`, `Jean-Luc` and `O’Brien`
with the apostrophe a phone actually sends still get in, because a name rule that turns
away a paying guest is the worse failure. It also pins that the email fallback reads
`layla.hassan@` as `layla hassan` and can never seed a name the rule would refuse.

`password-policy.test.mjs` is the web's suite verbatim, which is the point: the two
copies of the module are byte-identical, so the tests that hold one honest have to
hold the other. It pins that `123456`, `password` and `qwerty` are refused; which
single rule a password is told about first (the one a checklist shows unticked); that
length counts characters and not UTF-16 units; that Arabic-Indic digits are digits
while a space is not a symbol; the account-email rule; and the blocklist's
decoration-stripping — `P@ssw0rd123` is `password`, `Cairo-Nights-42!` is not `cairo`.

`email-core.test.mjs` is the web's suite verbatim, for the same reason
`password-policy.test.mjs` is. Its headline assertion is the one the module was
written for — `layla@email.con` must be refused, because both checks that used to
guard signup (`type="email"` and a shape regex) pass it. But the larger half of the
suite is the mirror image, and it is the half to keep growing: the ordinary addresses
a hand-written allowlist would have quietly locked out. `.eg`, `.com.eg`, `.co.uk`
and new gTLDs; a host on their company domain; a student on `@aucegypt.edu`; and
`privaterelay.appleid.com`, still carried by accounts made back when Sign in with
Apple existed. A domain
rule that turns away a paying guest is the worse failure, and unlike a bounced OTP it
generates no support ticket — they just leave.

`ranking-core.test.mjs` is worth reading as a cautionary one. Its headline assertion —
that one 5★ review cannot outrank two hundred — passed against an implementation that
did not actually hold the property, because the test only ever asked at one platform
average, and that average happened to be favourable. The bug surfaced only when the
score was run against real rows. The suite now sweeps the assertion across the whole
plausible range of platform averages, and pins the boundary where the rule stops
applying. **A test that only asks under the conditions you had in mind is not a test of
the rule.**

`account-status-core.ts` is the one core that is **not** parity-guarded, on purpose.
It is a deliberately smaller sibling of the web project's `user-admin-core.ts`: only
`/ops` *writes* account status, this project only *reads* it, so all that lives here
is the predicate, the rejection copy and the mobile response contract. Guarding it
would make every future edit a mandatory two-repo commit for no correctness gain. What
does matter — that a blocked login is a `403` carrying no `needsVerification` key — is
locked by `test/unit/account-status-core.test.mjs`.

Unit-test the pure cores: serializers, filter/clause builders, validators, money
math, normalizers. **Do not** build a mock-Postgres layer for the thin SQL wrappers —
their logic already lives in the cores, and they are covered by each migration's own
verification query plus the smoke scripts.

> **There is no CI.** No `.github/`, no `vercel.json` here — Vercel only runs
> `next build`, so a failing test cannot block a deploy. `npm run check` is a
> **manual gate**. Wiring it into a GitHub Action is the obvious next step.

## One inbox, two kinds of thread

QuickIn grew two independent message stores between the same two people:

| Store | What it is | Opened from |
| --- | --- | --- |
| `conversations` + `chat_messages` | The **pre-booking** thread — one per (listing, guest) | "Message host" on a listing |
| `messages` (booking-scoped) | The **reservation** thread — one per booking | The reservation request, by either side |

`GET /api/local/chat` read only the first one. So a host who replied inside a
reservation request sent a message that was delivered, stored and readable — and
completely absent from the guest's Messages screen. The only door to it was
reopening that reservation, which a guest with an empty inbox has no reason to do.
On top of that, `createMessage` never notified anyone, so nothing pointed at the
reservation either. The message existed; the guest had no way to learn it did.

The inbox is now the union of both stores.

| Piece | What it does |
| --- | --- |
| `lib/local/inbox-core.ts` | The pure seam. `bookingThreadId` / `parseThreadId` namespace a reservation thread as **`booking:<uuid>`**, and `mergeInboxThreads` interleaves the two result sets by `last_message_at` (newest first, missing timestamps last, capped at `INBOX_LIMIT`). Rejecting a malformed id lives here too — the prefix would have walked straight past the `isUuid` guard the callers used to lean on |
| `listConversations` | Runs both queries and merges them. The reservation query's `JOIN LATERAL … ON true` does double duty: it fetches the row's last-message preview **and** drops reservations nobody has spoken in, because an inner lateral join with no matching row eliminates the booking. An inbox listing every booking would be a second copy of the trips list |
| `listChatMessages` / `postChatMessage` | Accept **either** id shape. A `booking:` id is authorized against the booking (its guest, or the listing's host — the same rule `/api/local/bookings/:id/messages` applies) and then delegates to `getBookingMessages` / `createMessage` |
| `createMessage` | Now notifies the other party, exactly as `postChatMessage` always has |

The two stores are deliberately **not** merged into one scrollback. A guest can book
the same listing twice, and a message about the March stay does not belong in the
August one — so each reservation keeps its own thread and earns its own inbox row,
carrying `check_in` / `check_out` so the clients can label which stay it is about.

Because the id is opaque to callers, one endpoint change fixed all three clients:
iOS, Android and the web all hand `id` straight back. They each gained a
"Reservation · 12 Sep – 15 Sep" line on the row, and nothing else.

`test/unit/inbox-core.test.mjs` locks the namespace round-trip, the rejection of
malformed ids, the interleaving order, and that reservation-only fields never leak
onto a pre-booking row.

## Contact details are blocked, everywhere a user can type

QuickIn earns on the booking, so a host and a guest agreeing to settle off-platform
costs the platform the reservation *and* removes the guest's protection. The counter
is `src/lib/local/contentguard.ts`: one module, enforced server-side on every path
that stores free text.

**What it blocks** — phone numbers, email addresses, social/messaging handles, and
links to other sites. It never lifts: there is no "after the booking is confirmed"
exemption, so check-in details belong in the stay guide, not in chat.

**Where it runs**

| Surface | Enforced in |
| --- | --- |
| Booking chat (`POST /api/local/bookings/:id/messages`) | `createMessage` (db.ts) |
| Pre-booking chat (`POST /api/local/chat`) | `postChatMessage` (db.ts) |
| Reviews (`POST /api/local/reviews`) | `createReview` (reviews.ts) |
| Listing title + description (`POST/PATCH /api/local/listings`) | `createListing`, `updateListingDetails` (db.ts) |
| Profile name + bio (`PATCH /api/local/profile`) | `updateProfile` (auth.ts) |
| Listing comments + host replies (`POST /api/local/listings/:id/comments`, `…/:commentId/reply`) | `createListingComment`, `replyToListingComment` (listing-comments.ts) — single-post check **and** the split check below |

`users.age` is on the same screen but is **not** guarded here and cannot be: it is an
integer column, so there is no text to read. It is held to a range instead — see *An
age is a number, not a channel*.

`users.phone` is deliberately **exempt** — it is the user's own number and is only
ever returned to themselves, never on a listing or a booking.

**Listing comments are held to the strictest phone rules (2026-12-16).** Comments
are public and permanent, so a number split over several of them is readable to
everyone scrolling the page. On top of the single-post guard, every new comment is
checked with `combinesIntoContact(previous, body, 'comment')` against the author's
last 20 visible comments **on the same listing** (for a host reply: the host's other
replies on that listing). For this surface `commentsSpellPhoneNumber` also fires
when the new comment plus a consecutive run of earlier ones adds up to *exactly* an
Egyptian mobile (trunk 0 / `+20` optional): "near 010 beach?" / "the 1234 villa?" /
"5678 thanks" is blocked, while dates and head-counts can't add up by accident
because the match is anchored at both ends. A hit is refused (400) and logged as a
`split` policy violation. Gaps closed in the same change apply to every surface:
lookalike letters inside a mostly-digit token (`O1O1234S678`) or standing alone
between digit groups (`O 1 O 1 2 3 4 S 6 7 8`), leet number words (`z3r0 f1v3`),
English teens/tens (`thirty four`), Franco-Arabic words (`wa7ed arba3a`), Arabic
teens/tens and units-first compounds (`اربعه وتلاتين` = 34), a 7-digit partial mobile
(`0101234`), and more intent words (`whats`, `phone`, `kalemny`, `ra2my`, …). Tests:
`test/unit/contentguard-comments.test.mjs`.

**How it resists evasion.** Every detector runs after one shared `fold()` pass:
NFKD (which flattens fullwidth `０１０`, enclosed `⓪①`, and presentation forms),
combining marks dropped (Arabic harakat, the keycap on `0️⃣`), invisible characters
dropped (zero-width space, soft hyphen, RTL marks), Cyrillic/Greek lookalikes mapped
to Latin, and Arabic-Indic digits converted. On top of that the phone detector
handles spelled-out numbers in English *and* Arabic, "double five", leet (`0l0`),
and — when the sender has stated intent ("my number is…") — an all-letter number
like `OIO IZ34S67`. Addresses survive `at`/`dot` spelling and bracketing; links are
matched against an explicit TLD list, so "arrive at 5 p.m." is not a domain.

**Letters used as separators.** `A0101 S416 M3280` was the one obfuscation that got
through (reported against the iOS bio field, and it applied to all four surfaces).
The separator collapse only bridges *punctuation* between digits — a letter is
correctly not punctuation — so each group stayed under the 8-digit threshold and
nothing matched. The phone detector now also reduces the whole field to its digits
and matches a **shape** against that concatenation: `01[0125]` plus eight more
digits, a full Egyptian mobile. Shape and not length is the whole point — testing a
whole-field concatenation for a merely *long* run would read "built 2000, 12 rooms,
34 beds, 567 sqm" as a 14-digit number. The landline form (`0[23]` + eight digits) is
looser, so it stays behind the intent check. The residual cost is real and accepted:
a bio dense enough to put eleven digits back to back in the right order can still
false-positive, which is why `test/unit/contentguard.test.mjs` carries number-heavy
honest bios in its allow half.

**Padding that isn't an Egyptian mobile.** Matching a shape against a whole-field
concatenation is safe only because that shape is *specific*, which left the same
padding working on every number written to some other plan — a Saudi `05x`, a
ten-digit international line, a landline typed without its 0. Reported against the
Android name and bio fields; it applied to all four surfaces. `letterInterleavedDigits`
closes it by counting a **contiguous** run instead of the whole field, so a plain
eight-digit floor is enough: prose puts whole words between its numbers and never
forms a run. Three things must hold together — every digit group is one or two digits
long (a third digit is a year, a price or a size, so it *ends* the run), each group is
at most three characters from the next, and at least three of those gaps contain a
letter (a gap of pure punctuation is the separator collapse's job, already done).
`0a1b0c1d2e3f4g5h6i7j8`, `05a0b1c2d3e4f5g6` and `12a34b56c78` are blocked;
`Sizes: 90m2, 120m2, 150m2, 200m2` and `Rooms A12 B34` are not. Under stated intent
the floor drops to six digits.

**Chunked padding, and the leading zero left for the reader.** The scan above ends a
run at the first group of three digits, because a three-digit group is usually a year
or a size. `ajajx101 bsjs416 jsua3 aj2 a10` is written entirely in groups of three and
four, so it read as five unrelated little numbers — and the whole-field shape match
missed it too, because the writer had dropped the trunk `0` the shape is anchored on.
Reported by QA against the Android name and bio fields; it applied to all four
surfaces. What makes it a leak rather than a curiosity is that a reader reconstructs
`01014163210` from `1014163210` without effort — the `0`, or the whole `01`, is
decoration, and decoration is the first thing an evader drops.

A second, more forgiving scan (`CHUNK_PADDING`) therefore runs over the same text,
allowing four-digit groups and wider gaps. Two things keep it from eating honest copy:

* **Glue, not gap length.** A run is held together by letters *touching* the digits
  that follow them, and it **ends** at the first gap that isn't glue. Padding welds
  its letters to the number (`bsjs416`) so the eye slides off them; prose keeps a
  number a word of its own (`floor 12`, `الدور 4`) because that is what makes it
  readable. `Villa 12, block 3, phase 2, road 9, gate 4, floor 3, unit 21, apt 5`
  stitches to a perfectly mobile-shaped ten digits and never forms a run at all.
  Ending the run is what does the second half of that work: `Villas 100m2 to 400m2, 3
  to 6 bedrooms` has real glue in it — the `m` of each `100m2` — and if an unglued gap
  merely failed to *count*, those two joins would carry one run across `" to "`.
* **The run's digits must BE the number, end to end.** Only a country code and/or the
  trunk zero may sit in front, and nothing may follow. Matching a mobile-shaped
  *substring* would block `90m2, 120m2, 150m2, 200m2 units`, which stitches to
  `902120215022002` — that contains one. Anchoring both ends is the whole difference.

The nine-digit form (the whole `01` dropped) is a weaker anchor, so it asks for one
more glued join before it counts. Under stated intent a chunked run needs no shape at
all, just eight digits, which is what catches the same trick on another country's plan.

Measured on 200 000 generated number-heavy listing sentences this adds **no** new
false positives; on a synthetic corpus made *only* of glued alphanumeric tokens
(`A12 g2000 A50 flat96` — not text a person writes) it costs about 0.8%. It catches
100% of 4 000 generated chunkings of one number, against 55.6% before.

**Split across messages.** `combinesIntoContact` stitches the sender's last 16
messages in the thread, so `010` / `1234567` / `8` is caught, as is `kareem@gmail`
followed by `.com`. Ordinary chat never accumulates: a message only counts as a
fragment if it is nearly all digits, and the sentence path additionally requires
contact intent in the window.

**Allowed through.** QuickIn's own links and a Google/OpenStreetMap map pin — the
guard is about leaving the platform, not about links as such. Extend `ALLOWED_HOSTS`
if that list needs to grow.

**Errors.** `assertNoContactInfo` throws a `ContactBlockedError`; routes detect it
with `isContactBlockedError` and answer **400** with `err.message` verbatim, which is
the sentence the user sees. The iOS and Android clients already surface that text
inline and keep the typed draft.

**Two copies, one policy.** The web project enforces the same module against the same
Neon rows, so `contentguard.ts` is duplicated byte-for-byte and guarded by
`scripts/check-contentguard-parity.mjs` (part of `npm run check`). If the copies
drifted, the weaker one would become the way around the policy for everyone. Edit one,
copy it over the other verbatim, and add cases to `test/unit/contentguard.test.mjs` —
the false-positive half of that file matters as much as the block half.

## Absent is not the same as cleared

`updateProfile` wrote every column it touched as `COALESCE($n, col)`, which reads SQL
NULL as *leave this alone*. Both mobile apps, meanwhile, send an explicit `null` to
mean *I removed this* — iOS says so in as many words ("explicit null when removed"),
and Android sends `JSONObject.NULL`. The two halves disagreed and the SQL won:
**removing your profile photo or clearing your bio silently did nothing, on every
client.** The save returned 200 and the old value came straight back.

No value can carry that distinction, because the value for "cleared" is the same shape
as the value for "not mentioned". Only the **presence of the key** can, so
`src/lib/local/profile-patch-core.ts` classifies each field before any SQL runs —
`absent` | `cleared` | `set` — and `updateProfile` builds its `SET` list from the
fields that were actually submitted. Blank covers **both** `null` and `''`, because
the clients disagree about which they send for an emptied field (iOS nulls it, Android
trims it to `''`, the web form posts `''`); one absent bio should look like every other
absent bio in the column.

A **name** is the one field that never clears — everyone has one, and `name-policy`
refuses an empty one anyway. A save that carries no name at all is left alone rather
than refused, because both apps save the avatar through this same endpoint.

The core has **no imports**, which is what makes it loadable by
`test/unit/profile-patch-core.test.mjs` — see *Testing*.

## The web account page saves here too

`quickin-frontend`'s /account used to PATCH `/api/local/users/:id`, a near-identical
second writer that the backend merge deleted along with the rest of the web API. The
path stayed in the client, so **every profile save from the website answered 405** and
the form reported a generic failure. Both callers (the profile form and the avatar
picker) now use `PATCH /api/local/profile`, which takes the user from the session —
there is no id in the path to get wrong, and no way to aim an edit at someone else.

That deleted route validated the **phone** and the **bio** where this one did not, so
those checks moved across rather than being lost with it: `normalizePhone` (so one
number is one number however it was typed) and `checkBio`. The avatar gained a size
cap — a `data:` URL and an `https://` URL are both legal, so there is no shape check
that accepts both, and an unbounded string in a column read on every request is the
actual hazard.


## An age is a number, not a channel

`users.age` is the field on Edit profile between the name and the bio, and it was the
one box on that screen the contact guard could not read. It is an **integer column**,
so by the time a value reaches storage there is no text left for `contentguard` to
look at — and `PATCH /api/local/profile` reached the column through `Number()`, which
reads `01012345678` as the age `1012345678`. A phone number, rendered on a profile,
through the gap between the two fields either side of it. Reported against iOS, where
the field additionally had no input filter at all; Android has capped the box at three
digits since it shipped, which is why the same tap did nothing there.

`src/lib/local/profile-core.ts` decides now — `checkAge` before the write, `parseAge`
instead of `Number()` — and it is **byte-identical to the web's copy**
(`scripts/check-profile-core-parity.mjs`, part of `npm run check`), because both repos
edit the same `users` row and a rule that only holds on one door is not a rule.

**The rule.** A whole number, 1–3 digits, `MIN_AGE` 13 to `MAX_AGE` 120. Blank stays
blank — the age is optional, and clearing it is something a person is allowed to do.
The parse is deliberately stricter than `Number()`, which also accepts `3e2` (300),
`0x22` (34) and `34.5`; each of those either passes a range check as an age nobody is
or stores a number the user never typed. A refusal is the only honest answer to a
phone number — storing the first three digits of it would put `101` on the profile of
someone who typed no such thing.

The bounds are a **plausibility check, not an eligibility rule**. Whether an account
has to be 18 to book is a decision for the booking door, where it can be held against
an ID document, not for a number a user types about themselves.

**The answer.** `400` with `{ error, field: 'age', ageProblem: { code } }` — the same
shape `full_name` refusals use, so a client can localize from the code
(`notANumber` / `tooYoung` / `tooOld`) instead of re-deciding the rule. iOS's
`AgeRules.swift` is the Swift twin: it filters the field to three ASCII digits as they
are typed (folding `٣٤` from an Arabic number pad), shows the sentence under the field,
and refuses at Save, so the answer arrives without a round trip. A value stored before
this rule existed is shown as stored and explained on Save, never silently truncated.

Covered by `test/unit/profile-core.test.mjs`, including the phone forms — plain,
`+20`, Arabic-Indic, and separated — that used to be storable.

**What is already stored.** Refusing new ones does not remove the ones that got in,
and they are still rendered. `scripts/cleanup-implausible-ages.mjs` reports them and,
with `--apply`, clears them to NULL. Run it after the deploy, not before.

## Every blocked attempt is recorded

The guard refusing a message left no trace, so someone could try forty times and
nobody would know — and a novel obfuscation that got through was invisible by
definition. `src/lib/local/moderation.ts` is what remembers.

**One row per blocked attempt** in `policy_violations`: who, which category, which
surface, **the full text they typed**, and whether it was only caught by stitching
their recent messages together (`split` — drip-feeding a number over four messages is
not something anyone does by accident). Every guarded write path goes through
`guardContent` / `guardSplitContent` rather than a bare `assertNoContactInfo`, so no
surface can block something silently.

Storing the text is deliberate: a count alone can't tell a determined evader from
someone whose booking reference tripped the guard, and that difference is the whole
decision a moderator makes. It sits behind the `moderation` staff module and reading
it writes a `moderation_viewed` row to `staff_audit_log`.

**Recording is best-effort; blocking is not.** If the insert fails — the migration
hasn't run, the table is briefly unavailable — the user is still refused. A logging
fault must never become a way past the guard. Same reasoning inverted for the gate
below: if `policy_warnings` can't be read, chat keeps working.

**The warning gate.** A moderator can issue a warning, and until the user
acknowledges it every chat send answers **409** with
`{ error, policyWarning: { id, message } }`. Enforced server-side precisely so an app
build that predates the acknowledge dialog cannot ignore it — and `error` repeats the
warning text so such a build still *shows* it rather than a dead end.

|  |  |
| --- | --- |
| `GET /api/local/policy-warning` | `{ warning: { id, message } \| null }` |
| `POST /api/local/policy-warning` | `{ id }` → acknowledged; chat reopens |

Nothing else notifies the user — no email, no push, by design — so the dialog is the
delivery as well as the gate. The clients keep the typed draft, so acknowledging
reopens the composer with the message still in it.

**The console is in the web project** (`/ops` → Moderation, `moderation` module). This
project has no console to serve; what lives here is the recording and the gate, which
must exist on both because the mobile apps only ever talk to this one.

## Guest disputes

A guest raising an issue about a stay — before, during or after — routed to /ops
for investigation. `src/lib/local/disputes.ts` owns filing and reading-your-own;
the console lives in the web project.

**Three separate things, deliberately.** This is none of the two that already
existed, and conflating them would have broken both:

| | What it is | Where |
| --- | --- | --- |
| `payment_proofs.status='disputed'` | "The host rejected my proof and I did pay" — one payment proof's lifecycle | /ops → Payments |
| `reports` | Abuse about a listing, user or review. No booking target, no attachments, three states | /ops → Reports |
| `disputes` | The stay itself: not as described, couldn't get in, host never replied | /ops → Guest disputes |

**Not `/bookings/:id/dispute`** — that path is the payment dispute. Two features
on one path would be a trap for whoever reads it next.

|  |  |
| --- | --- |
| `GET /api/local/disputes` | `{ disputes, categories }` — the guest's own, plus the category list so no client hardcodes it |
| `GET /api/local/disputes?id=…` | `{ dispute, events }` — one, with its full history |
| `GET /api/local/disputes?eligible=1` | `{ eligible[], existing{} }` — which bookings can be disputed, and which already are |
| `POST /api/local/disputes` | `{ bookingId, category, description, photos? }` → 201 |

**Eligible bookings are `confirmed` or `completed`.** Confirmed covers before and
during the stay, completed covers after. `pending` is out (nothing agreed yet —
that's a question for the host, in chat) and so are `cancelled`/`rejected` (no
stay happened; a refund goes through the refund path). The rule is
`canDisputeBooking` in disputes-core, and the clients ask the server rather than
carrying a second copy of it.

**All history is stored** in `dispute_events`: one row when it is filed, one for
every status change, each with the actor and an optional note. Nothing is
overwritten, so "who moved this to Resolved, when, and why" always has an answer.
`closed` is terminal — a resolved dispute can be reopened, a closed one cannot,
which is what makes the queue trustworthy.

**Photos** are base64 data-URLs inline in Postgres, the same convention as
`payment_proofs.image_data`, capped at 6 × ~3.5MB. Every client downscales before
upload; an unmodified phone photo is several MB of base64 and dies against the
request-body limit with no usable error.

**Deliberately NOT content-guarded.** Every other free-text surface runs through
contentguard, but a dispute is addressed to QuickIn staff rather than to the other
party, and it routinely needs to quote contact details as *evidence* ("the host
told me to pay him directly on 010…"). Guarding it would suppress exactly what an
investigator needs.

**The host is not shown the dispute.** It goes to QuickIn, and the copy on every
client says so.

## Admin notifications

/ops → **Notifications** (web, `notify` module) sends one message to hand-picked
users or to a segment. Each recipient gets an in-app notification (the bell), an
FCM push to every registered iOS/Android device, and optionally an email.

- Input rules live in `src/lib/local/notify-core.ts` (tested in
  `test/unit/notify-core.test.mjs`): title ≤120, message ≤500, link must be an app
  path (`/reservations`) or `https://` URL, at most 200 hand-picked users.
- `user_ids` always beats `audience`, so a named send can never widen to everyone.
- Suspended/removed accounts never receive anything; picked ones come back in
  `skipped`.
- Users with no registered device (`device_count = 0`) still get the in-app copy —
  the picker shows this so the operator knows push won't reach them.
- Push needs Firebase credentials (see `src/lib/local/push.ts`); without them the
  push step no-ops and the in-app + email copies still go out.

## Host event notifications

Three things land on a host as a feed row (the bell / Notifications screen), a
phone push, and — for approvals — an email. Copy and links live in
`src/lib/local/host-event-notices-core.ts` (tested by
`test/unit/host-event-notices-core.test.mjs`); `db.ts` delivers them through
`deliverHostNotice`. No new endpoint and no migration: they are ordinary
`notifications` rows.

| Event | Fired by | `type` | Tap opens | Push | Email |
| --- | --- | --- | --- | --- | --- |
| Host application approved | `reviewHostApplication` (/ops → Host applications) | `host_approved` | `/host` (or `/verify-id` if the ID wasn't approved with it) | ✅ | ✅ |
| Host application rejected | same | `host_rejected` | `/account` | ✅ | — |
| Listing approved | `adminSetListingApproval` (/ops → Listings), `setListingApproval` | `listing_approved` | `/explore/<id>` — the live listing | ✅ | ✅ |
| Listing rejected | same | `listing_rejected` | `/host/<id>/edit` (dashboard on mobile) | ✅ | — |
| Guest review | `reviews.ts` | `new_review` | `/explore/<id>#reviews` | ✅ | — |
| Guest comment | `listing-comments.ts` (unchanged) | `comment` | `/explore/<id>#comments` | ✅ | — |

A notification is marked read when it is tapped (web bell, iOS, Android), via
`PATCH /api/local/notifications/<id>`; "mark all read" uses `/read-all`.

## Admin actions are audited

Every staff-gated mutation in this repo now writes a `staff_audit_log` row — it
previously wrote **none at all**, so an action taken through this API was
unattributable. That includes `admin/notify` (a push + email blast to every user) and
`admin/settings/instapay` + `admin/settings/bank` (the accounts guests are told to pay).

`admin/host-applications` was gated on `users.role === 'admin'` — the pre-RBAC check,
which bypassed the staff module system entirely. It now uses
`requireStaff(req, 'applications')` like every other admin route.

Sign-ins are recorded to `user_logins` from every token-minting path here (login,
verify-otp, social, google, reset-password) so the web `/ops` activity feed sees
mobile sign-ins too. Best-effort: a logging failure never blocks a sign-in.

## Who confirms a payment

**QuickIn, not the host.** Guests transfer to QuickIn's Instapay account and upload a
screenshot; an admin accepts or rejects it in the web project's `/ops/payments`. Hosts
still accept or decline the *reservation* — they no longer review transfers, and
`POST /api/local/host/bookings/:id/review` is gone from both repos.

`submitPaymentProof` therefore notifies the **guest** ("we got your screenshot") and
tells the host money arrived without asking them to act. It previously notified only
the host, with "Payment to review" and a link to `/host` — a request they can no longer
fulfil.

The flow, unchanged in the schema: `payment_proofs.status = 'submitted'` +
`bookings.payment_status = 'submitted'` is the pending-confirmation state that both
mobile apps already gate on (`payment_status == "submitted"`), so no app change was
needed.

### The guest must be told WHY a transfer was turned down

**The defect (web).** Rejecting a payment sent the reservation back to the payment
stage with the button relabelled "Upload a new screenshot" — and nothing else. The
guest was asked to fix something without being told what, so the obvious move was to
re-upload the same unreadable photo. iOS and Android had shown the reviewer's words
since the feature shipped; only the web never read them.

**Not a data problem.** `/ops` has always *required* a non-empty reason to reject
(`POST /api/local/admin/payments` answers `400 "A reason is required when rejecting"`),
`adminReviewProof` stores it on the latest proof, and `BOOKING_COLS` has always carried
it out as `payment_reject_reason` on every booking both guest readers return
(`getUserBookings`, `getBookingById`). The column was shipped and simply never rendered.

| Piece | Rule |
| --- | --- |
| `rejectReasonText` | The READ half of `normalizeRejectReason`. Trims, and collapses blank **and the literal `"null"` / `"undefined"`** to `null` — a client that stringified a missing value on the way in would otherwise show the guest "null" as the reason. Mirrors `PaymentFlowRules.rejectReasonText` on iOS and Android |
| `paymentRejectionFor` | Gates the reason on `paymentStageFor` being `rejected`, **never on the column alone**. `payment_reject_reason` is the *latest proof's* reason and it outlives the rejection: a guest who re-uploaded and was approved still has one on the row, so reading the column bare puts "your transfer wasn't accepted" next to a payment that has since gone through. Same trap `setListingApproval` NULLs its way out of for listing review notes |
| No reason ≠ no card | A rejection with an empty reason is still announced, under a generic line (`instapay.rejected.noReason`). Dispute outcomes carry no reason at all (`adminResolveDispute` passes an optional note), and "we couldn't confirm your transfer" is still far more than the guest used to be told |

The copy is three keys — `instapay.rejected.title` / `.noReason` / `.subtitle`, in all
four locales, worded to match the iOS/Android `pay.rejected.*` strings — so a guest
reads the identical explanation on `/reservations`, on `/pay/:id` and in both apps. The
admin's reason itself is shown **verbatim**: it is free text a human typed for this
guest, and translating or paraphrasing it would defeat the point of demanding one.

## The host's number waits for the money too

A guest never sees their host's phone while browsing, requesting or waiting. Every
booking response carries `host_phone`, and it is `null` until the booking is
**`confirmed` (or `completed`) AND `payment_status = 'paid'`** — host acceptance
alone is not enough, otherwise an accepted-but-unpaid request would hand the guest
a number to settle off-platform with. A refund or cancellation hides it again.

The rule is `HOST_PHONE_VISIBLE_SQL` in `src/lib/local/host-contact-core.ts`,
selected inside `BOOKING_COLS`, so no booking read path can forget it; its JS twin
`hostPhoneVisible()` is pinned by `test/unit/host-contact-core.test.mjs`. The number
is the host's profile phone, falling back to their approved host application's.

Because a paid guest is promised a number, **a host's phone is mandatory**: the
host application already requires one, approving it copies it onto the profile when
the profile has none, and `PATCH /api/local/profile` refuses to clear a host's phone
(`code:'phone_required'`). `GET /api/local/profile` returns `phone_required` so the
clients label the field required instead of optional. No migration.

## A phone shows its country

Every number a client SHOWS — `guest_phone` to a host, `host_phone` to a guest, the
profile, the host application, /ops — is printed with its country as flag + name
("🇪🇬 Egypt · 01012345678"), read from the dialing code. The clients derive it
themselves; the API sends nothing extra for an unmasked number.

The exception is /ops, which masks a guest's phone to its last digits and so loses
the code. There the API adds the ISO country beside the mask:
`identity.phone_country` (`GET /api/local/admin/users/:id[/identity]`) and
`guest_phone_country` on `GET /api/local/admin/bookings`. A country is not the
number, so this is not a leak.

The rule is `countryForPhone()` in `src/lib/local/phone-country-core.ts` —
**byte-identical to the web's copy** (`scripts/check-phone-country-core-parity.mjs`,
part of `npm run check`), pinned by `test/unit/phone-country-core.test.mjs`:
`+…`/`00…` → longest dialing code (a shared code reads as its primary country:
`+1` → US unless the area code is a Caribbean member, `+44` → UK); a stored `0…`
→ Egypt, because `normalizePhone` keeps only Egyptian numbers in local form;
anything else, or a masked value, → `null` and the number is shown alone. iOS
(`PhoneCountryRules.swift` → `countryForPhone`) and Android (`PhoneCountryRules.kt`)
carry the same rule over their own copy of the table. No migration.

## The stay pass waits for the money, not for the host

**The defect.** A guest requested a stay, the host tapped Approve, and the reservation
pass was live immediately — the in-app pass, the Apple Wallet pass, the public `/stay/<code>`
page and the host's stay guide behind it — on both the guest's screen and the host's,
with nothing paid.

**Why.** The gate everywhere read `status = 'confirmed'`. That status means *the host
accepted the request*, nothing more: `setBookingStatus` mints `reservation_code` at
exactly that transition (see `issueCodeSql`), and payment happens **afterwards** — a
guest can only pay a confirmed booking, which is what `canPay` enforces. So `confirmed`
was both the moment the pass appeared and precisely the moment it should not.

**The rule.** `isLiveStayPass` in `src/lib/local/payment-flow-core.ts`:

> `confirmed` **AND** the payment approved — plus `completed` unconditionally.

- Payment must be **approved**, not merely submitted. A screenshot in the ops queue
  (`submitted` / `disputed`) is not money in the account, so the rule asks
  `paymentStageFor` rather than comparing a column.
- `completed` keeps its pass whatever the payment columns say. The stay happened, so the
  pass is the guest's receipt of it, and rows predating this rule don't lose it.
- The rule says nothing about `reservation_code`. That is the *other* half of the gate
  and each caller already owns it, so a paid stay whose code never landed still renders
  nothing.

**Where it is enforced.** One rule, five surfaces — a client-side gate alone would only
have hidden the QR, not the pass behind it:

| Surface | What the rule stops |
|---|---|
| `getStayByCode` | `is_live` on the payload; `guide` is withheld entirely when false, so a scan of an unpaid code can't read the gate codes |
| `GET /api/wallet/pass/:id` | `400` instead of a signed `.pkpass` |
| `listStayGuide` | a **guest** without a live pass gets `[]`; the host and an operator always read it |
| Web / iOS / Android | no code, no stay link, no Wallet button — a placeholder saying the payment is what's outstanding |

**The reservation code is deliberately still issued at approval.** It is the reference
the acceptance email, the host's inbox card, the ops queues, disputes and payouts all
quote. It just stopped being the pass. The acceptance email now says so — *"Your host
accepted — one step left"*, with a Pay CTA — instead of "Your stay is confirmed".

**The host's stay-guide editor is the one deliberate exception.** It unlocks on approval,
not on payment, so the host can write check-in notes while the guest pays. Nothing
reaches the guest early: their read is gated on the pass, on the server and in all three
clients.

Covered by `test/unit/stay-pass-core.test.mjs`, mirrored verbatim in the web repo and
translated into `StayPassGateTest.kt` (Android) and `Tests/StayPassGateTests` (iOS). A
change to the rule belongs in all four.

### The stay pass has no QR code

Removed on 2026-11-13, on every surface: the web reservation card, the public
`/stay/<code>` page, the host's guest-link preview, iOS, Android, and the Apple Wallet
pass built by `GET /api/wallet/pass/:id`. The pass is the **reservation code** plus a
link to `/stay/<code>`. The Wallet pass sets **no barcode**; it shows the code as a
header field (`Code`) on the front, and again on the back. A Wallet pass a guest added
before the change keeps its QR until they re-add it.

What still has a QR, on purpose: the **places** a host adds to the stay guide
(`place_qr` items), and the Instapay payment destination.

Covered by `test/unit/wallet-pass-no-qr.test.mjs` (a source assertion — the route
cannot be imported by a test).

## How a host gets paid — the payout method

Money flows *in* through Instapay (above) and *out* to whatever destination the host
declared. `host_payout_methods` holds **one row per host** — a single preferred
destination, not a wallet of many — chosen from two:

| `method` | Fields it carries | `account_ref` (the canonical destination) |
| --- | --- | --- |
| `bank_account` | `bank_name` (required), `iban`, `account_number`, `swift_bic`, `branch` | the IBAN, or the account number when there is no IBAN |
| `instapay` | `instapay_phone` (no name asked) | the Egyptian mobile the InstaPay account is registered to, stored as `01XXXXXXXXX` |
| `wallet` *(retired)* | `provider` (`vodafone_cash`, `etisalat_cash`, `orange_money`, `we_pay`, `other`) | the wallet number |

**InstaPay is a phone number since 2026-12-02.** `normalizeInstapayPhone()` accepts
`+20` / `0020` / `20` / local forms and stores `01[0125]XXXXXXXX`; anything else (a
`name@instapay` address included) is a 400. InstaPay asks for **no payee name** —
`account_name` is required only for `bank_account`; for InstaPay `savePayoutMethod()`
fills it from `users.full_name` so /ops still sees who to pay. The body key is
`instapay_phone`; `instapay_address` is still read so a phone typed into an older build's
box is accepted. A row saved before then still holds a `name@bank` address:
`isLegacyInstapay()` flags it and `getPayoutMethod()` reads it as **not set**, so the
host (or guest, for refunds) must re-enter a phone number. /ops reads the old row as-is.

**`wallet` was retired on 2026-10-20.** `normalizePayoutMethod()` refuses it with
"Wallet payouts are no longer available…" (older app builds still offer it, so the
host must read a reason, not "unknown method"). It stays in `RETIRED_PAYOUT_METHODS`
so a row saved before then is still **read** — `rowToPayoutMethod()` returns it and
`payout_ready` stays true, because dropping it would lose the only place we know to pay
that host. Every client lists only `PAYOUT_METHODS` in its picker, shows a "switch to a
bank account or InstaPay" notice under a retired row, and opens the editor on a bank
account. No migration: the rows are left as they are.

**Every destination is stored whole, because it has to be payable.** That is why a
credit-card option was withdrawn before this shipped: a card number cannot be paid out
without a processor token, and holding one would have put this database in PCI-DSS
scope for nothing. Bank details carry no such restriction — an IBAN exists to be handed
out — so they are kept in full and shown back in full, which is what lets a host confirm
they typed them correctly.

A bank account needs the bank plus **an IBAN or an account number** — either identifies
the account (an IBAN covers any transfer, an account number plus the bank covers a
domestic one), and demanding both would block a host who only knows one of them.
`normalizeIban()` enforces the ISO 7064 mod-97 checksum *and* the country length, since
a transposition can survive one but not the other; `IBAN_LENGTHS` lists the countries
QuickIn's hosts actually bank in, and an unlisted country is accepted on the checksum
alone rather than refused.

Everything else is derived, never stored: `display`, `method_label`, `provider_label`
and `iban_formatted` come from `rowToPayoutMethod()` at read time, so all three clients
render one wording.

The section is **host-only** (`is_host` OR the legacy `role='host'`, the same rule the
listing gate uses) and gates nothing — a host with no payout method can still list and
still take bookings; they simply have nowhere to be paid. `payout_ready` on the GET is
the profile-completeness flag the clients show that with.

## Every new account gives a phone and an ID

Since 2026-11-13 every account created — guest or host — hands over a **phone number
and an identity document** (`doc_type`, `id_number`, front and back photos) at signup.
The rule is `src/lib/local/signup-identity-core.ts`; field checks reuse `phone-core`,
`host-verification-core` (`normalizeDocType`, `isIdDocumentImage`) and `id-change-core`
(`normalizeDocumentNumber` — a national ID is 14 digits), run by
`signup-identity.ts`'s `readSignupIdentity`.

- **New accounts only.** `users.identity_required` is set when the row is created
  (`createPendingUser`, or the INSERT in `upsertSocialUser`) and never back-filled, so
  no pre-existing account is affected.
- **Email signup** validates every field before writing anything, then files the ID
  (`submitVerificationImages`, `source='signup'`) **before** the OTP is emailed.
- **First Google sign-in** creates the account with nothing on file, so it reads
  `identity_complete: false`; the clients hold it on a blocking "Complete your account"
  screen that posts to `POST /api/local/account/identity`.
- **Pending** ID: nothing is blocked (the host publish gate is separate). **Rejected**
  ID: `POST /api/local/bookings` refuses with `code: identity_rejected` until the user
  re-uploads through `POST /api/local/verification` (pending again).
- **One account per phone**: `phoneTakenByOther` refuses a number another
  email-verified account holds. Unverified (abandoned) signups don't count.
- Every auth response (`withHostState`) and `/api/auth/me` carry `identity_required`,
  `identity_complete`, `verification_status`, `verification_note`.
- The phone is **not** SMS-verified — format only.

## Account verification — the verified badge

`users.verification_status` (`unverified | pending | verified | rejected`) is written
by `/ops` in the web project and only **read** here — by `getUserBadges`
(`trust.ts`) and by `host_verified` in `LISTING_COLS`, which ships on every listing
payload the apps receive.

Until this landed, nothing wrote that column: `/ops` updated only
`id_verifications.status`, so **every iOS and Android verified badge was permanently
false** and this repo's own verification queue (which reads
`users WHERE verification_status = 'pending'`) was permanently empty. The apps needed
no change — the columns they already read simply started being populated.

`GET /api/local/admin/listings` no longer returns the inline `ownership_doc`; it
returns `has_ownership_doc` instead. The document itself is served by the web
project's audited `/api/local/admin/documents/:kind/:id`, behind the `documents`
module. No mobile client ever read that field (iOS only writes it, on listing
creation).

### What an ownership document may be

`lib/local/ownership-doc-core.ts` decides what lands in `listings.ownership_doc`:
an image data URL, an `application/pdf` data URL whose bytes really start with
`%PDF-` (the mime is uploader-supplied text; the magic number is not), or an
http(s) link — capped at `OWNERSHIP_DOC_MAX_CHARS` (3.5M chars ≈ a 2.5 MB file).
SVG is refused: `/ops` will not render it, so accepting it only ever stored a
document no operator could open.

PDF was added on 2026-08-19 for the website, where a host can pick a file — a
deed or utility bill is *issued* as a PDF, and image-only forced them to
photograph it off a screen. **This repo accepts PDFs but no mobile client sends
one**: iOS and Android both use a photo picker. It is here so the two halves
cannot disagree about a document already on file — a host who uploads a PDF deed
on the web and then edits that listing from the app must not be refused over it.

| Piece | What it does |
| --- | --- |
| `checkOwnershipDoc` | Returns `'missing' \| 'unsupported' \| 'too_large'` or `null`. Returns the problem instead of throwing so this repo can raise `ListingInputError` (which the routes map to 400) while the web raises a plain `Error` — both answering with the same sentence from `ownershipDocProblemMessage` |
| `assertOwnershipDoc` (db.ts) | The edit paths: `setListingOwnershipDoc` and `updateListing`'s `ownership_doc` field. Refuses the write and tells the host why |
| `createListing` | Deliberately does **not** refuse: an unusable document is stored as `null` and the listing still enters the moderation queue, as it always has |
| `ownershipDocAction` | `'upload'` or `'reupload'` — which action a host's own listing card should offer, from `has_ownership_doc` alone |

#### "Re-upload" is a claim, and it has to be true

The document is **optional at create time** (it is not in `LISTING_REQUIRED_FIELDS`,
and `createListing` stores an unusable one as `null`), so a listing reaches the
moderation queue as `pending` with nothing attached. All three host dashboards used
to label that card's button off the *approval status* — pending or rejected → "Re-upload
ownership document" — which told hosts who had never uploaded anything to re-upload it.

`LISTING_COLS_HOST` therefore carries **`has_ownership_doc`**: a boolean, never the
document (that stays admin-only, one at a time, from the audited
`/api/local/admin/documents/ownership/:id`). It rides on `GET /api/local/host/listings`
and `GET /api/local/listings/:id?asHost=1`, and `ownershipDocAction` turns it into the
label. Absent → `'upload'`: an older client's unknown must not become a claim that a
document is already on file. The two mobile apps mirror the same rule off
`Listing.hasOwnershipDoc`.

**Kept byte-identical with the quickin-frontend copy** — both write the same Neon
column. `scripts/check-ownership-doc-core-parity.mjs` (wired into `npm run check`)
fails on drift.

## A host removes a listing by hiding it

There is no host-facing listing DELETE, and there is not going to be one.

A listing id is load-bearing. `bookings`, `reviews`, `messages`, `payment_proofs`,
`stay_guide_items`, `listing_date_prices` and `listing_blocked_dates` all point at
it, most of them `ON DELETE CASCADE`. Deleting the row to satisfy "remove my
listing" would take a guest's completed, paid-for stay with it — including the
record of what they were charged and the conversation that surrounded it.

So the host's *Deactivate* is a reversible unpublish: `listings.is_published`
goes false and **not one row is deleted**. That already means something, because
both readers were built to honour the flag long before there was a button:

- `getListings()` filters on `l.is_published = true`, so search and Explore drop it.
- `createBooking()` re-checks it, so a stale client or a deep link cannot book it.
- `GET /api/local/listings/:id` now answers **404** for anyone but the host, so a
  shared URL stops rendering it too.

Existing bookings are untouched, on purpose. A guest with a confirmed stay keeps
their reservation, their QR pass, their `/stay/<code>` page and their messages;
the money and the cancellation policy were snapshotted onto the booking when it
was made, so nothing about it depends on the listing still being live.

**Requests still waiting on the host are declined**, and this is the one
destructive thing a deactivate does. Leaving them would let a guest end up with a
confirmed stay at a place the host has walked away from — the exact outcome the
takedown exists to prevent. Each decline runs through the same `setBookingStatus`
a manual decline uses, so the guest gets the ordinary "your request was declined"
notification, push and email rather than silence. The count travels with the card
as `pending_request_count`, so all three clients name the number in the
confirmation dialog *before* the host commits, and the response reports what
actually happened as `declined_requests`.

### Four parties, four flags, one rule

A listing can be held down by more than one party at a time, and each may only
release its own grip:

| Who | Flag | Released by |
| --- | --- | --- |
| The host | `unpublished_by_host` | The host, via the visibility route |
| An account block or removal | `unpublished_by_admin` | Returning the account to active |
| The identity gate | `unpublished_by_verification` | Verifying the host again |
| An operator, by hand in `/ops` | *(none — deliberately)* | The same operator, by hand |

The rule that keeps it honest is **a host may only re-publish what the host
themselves hid** — which is why reactivating is gated on `unpublished_by_host`
rather than on "is it currently unpublished". That single condition is also what
makes the flagless operator takedown safe: `adminSetListingPublished(id, false)`
writes no flag (a flag would make an account-unblock resurrect a listing an
operator killed by hand), so the host sees `unpublished_by_host = false` and is
offered nothing to reactivate.

It composes in both directions. Approving a listing publishes it *unless* the
host has taken it down (`publishOnApprovalSql`), so a host who deactivates while
their edit sits in the queue does not have it dragged back onto the search page
by the approval. An operator's *Show* is refused on a host-hidden listing for the
same reason, and `/ops` labels the row "Hidden by host" instead of offering the
button. An account restore and a re-verification each skip anything the host is
also holding.

Reactivating against another party's hold is still allowed and still useful: it
clears the host's flag, `is_published` stays false, and the response's
`blocked_by` / `blocked_message` say who is still holding it — so the listing
returns the moment that reason clears instead of staying dark forever.

The whole rule set is one pure module, `src/lib/local/host-visibility-core.ts`,
unit-tested in `test/unit/host-visibility-core.test.mjs` and **byte-identical to
the web's copy** (`scripts/check-host-visibility-core-parity.mjs`, run by `npm run
check`). The backend enforces it on the write; the web dashboard renders the
badge, the filter chip and the button from the same functions. If the two drifted,
the web would offer a Reactivate on a listing the API refuses to republish — or
badge a deactivated listing "live".

### Services worked the same way (removed 2026-10-20)

Historical — the routes below now answer 410; see *Services were removed*.
`services.unpublished_by_host` was the twin, behind
`PATCH /api/local/host/services/:id/visibility`. Deactivating declines every
pending `service_requests` row, `getServices()` drops it, `GET
/api/local/services/:id` 404s for everyone but the host — and
`createServiceRequest()` now refuses an unpublished service, which it did not
before, so "removed" no longer meant "removed from the list but still taking
requests through the back door". Services have no moderation queue and no
identity gate, so the host's flag is the only reason one is ever down and a
reactivate always goes live.

## Account status — blocked and removed accounts

`users.account_status` (`'active' | 'blocked' | 'removed'`) is written by `/ops` in the
web project and only **read** here. Two things to know when touching auth:

1. **Enforcement is per-request, not per-login.** Tokens are stateless 30-day HMACs
   with no session table and no revocation, so `getUserFromRequest` re-reads the
   status on every call and returns `null` for a non-active account — the caller's
   normal 401 path. That single chokepoint covers every authenticated route. The
   hardcoded `sub === 'admin'` token is checked *above* it and is never lockable.
2. **Routes that mint a token run before there is a session** and each need their own
   `blockedAccountResponse` call: `login`, `verify-otp`, `resend-otp`, `signup`,
   `forgot-password`, `social`, `google`. The social ones must check
   **before** `upsertSocialUser`, which writes the row and marks the email verified —
   otherwise a removed user reactivates themselves by tapping "Sign in with Google".

The rejection is **403 `{ error, accountStatus }` with no `needsVerification`**. Keep
that shape: the apps branch on `403 && needsVerification === true` to reach the OTP
screen, so adding the key would send a suspended user somewhere they can succeed and
still be refused. `adminBroadcast` also skips non-active accounts, so a blocked user
receives no push or email.

## One email, several rows — the credentials pick the account

`scripts/migrate-split-accounts.mjs` dropped the unique constraint on `users.email` and
keyed uniqueness on **`(lower(email), role)`** instead, so an address may legitimately
own more than one row on the shared Neon DB. The split-account model itself was later
abandoned (signup now creates one unified `role = 'user'` account), but **the index and
the duplicate rows created under it are still there**, so "the user with this email" is
ambiguous and every sign-in path has to say what it means.

The rule: **verify the password against every row for the address, and let the match
decide** — never pick a row first and check the password against only that one.

That ordering was a real production bug, and an unusually confusing one. Both projects
picked first and verified second, and they picked *differently* — this API with
`ORDER BY (role = 'user') DESC LIMIT 1`, the web with an unordered `rows[0]`. For an
address whose password sat on the row this API did not pick, **the same email and
password signed in on the web and came back `401 Invalid email or password` on iOS and
Android**, with nothing in either log to explain the asymmetry. Users read that as "the
app is broken" or "the apps use a different database"; they do not.

- `src/lib/local/login-row-core.ts` — `pickLoginRow`, `blockedRowAmong`,
  `LOGIN_ROW_ORDER_SQL`. No imports, so `node --test` can load it. **Byte-identical to
  the web copy**, enforced by `scripts/check-login-row-core-parity.mjs` (in `npm run
  check`) — if the copies drift, the cross-client asymmetry silently returns.
- `getUserRowsByEmail(email)` in `src/lib/local/auth.ts` returns all rows in
  `LOGIN_ROW_ORDER_SQL` order — a **total** order (`role='user'`, then `created_at`,
  then `id`), so a tie never falls back to physical row order.
- `pickLoginRow` returns the canonical row when nothing matches, so the wrong-password
  branch and its 401 are unchanged. It must never turn "wrong password" into "no such
  user", which would leak which addresses are registered.
- **A block is enforced across all rows.** `/ops` suspends one row by id, so
  `blockedRowAmong(rows)` refuses the address if *any* row is blocked or removed —
  otherwise a suspended person signs in through a sibling row that was never blocked.

`getUserRowByEmail` (single row, `LIMIT 1`) is still fine for lookups that only need an
identity. It is **not** fine for deciding a sign-in. Tests: `test/unit/login-row-core.test.mjs`.

The lasting fix is to merge the duplicates and restore uniqueness on `lower(email)` —
see **Database migrations → `dedupe-user-emails.mjs`**. Until that runs, this rule is
what keeps the web and the apps agreeing.

## What a guest gets back when they cancel

Refund maths lives in `src/lib/local/cancellation-core.ts`. It exists because the two
projects disagreed and both answers were live: for a stay 6 days out this API refunded
**100% of the host's raw price** while the web refunded **50% of what the guest paid**.
Same booking, same day, two numbers — decided by which app the guest opened. (The web no
longer computes refunds at all; it is UI and calls this API.)

Three things to know:

1. **The host's policy decides the ladder** (switched on 2026-08-21 — before that one
   flat ladder applied and the policy was recorded but ignored):

   | days before check-in | `flexible` | `moderate` | `strict` |
   | --- | --- | --- | --- |
   | 7 or more | 100% | 100% | 50% |
   | 5–6 | 100% | 100% | — |
   | 1–4 | 100% | 50% | — |
   | day of check-in or later | — | — | — |

   **Nothing refunds on or after the check-in day, under any policy.** The stay has
   begun; a guest who does not show up has consumed the night the host held. That floor
   applies to `moderate` too — an earlier unused draft of this ladder returned 50% for
   moderate however late the cancellation, which would have paid half a stay to a
   no-show.

   The policy read is the **snapshot on the booking**, never the listing's current
   value: `COALESCE(b.cancellation_policy, l.cancellation_policy, 'moderate')`. A host
   tightening their terms cannot reprice a reservation a guest already agreed to.
   Switching this on needed **no migration and no backfill** because `createBooking` had
   been writing that snapshot since the column existed.
2. **The refund is a share of what the GUEST PAID**, commission included — so callers
   must pass a commission-inclusive total, which in SQL is
   `sqlWithCommission('b.total_price', BOOKING_RATE_SQL)`. Refunding the host's raw
   price quietly kept the platform's commission on a stay that never happened and handed
   the guest less than the percentage they were shown.
3. **`isCancellable` blocks the double refund.** A retried cancel would otherwise write a
   second `refund_amount` over the first.

`getCancellationQuote` and `cancelBooking` both take **`(userId, bookingId)`**. They used
to disagree on the order between the projects, and since both are strings a swapped call
compiles cleanly and silently returns nothing.

The quote's `policy` field now reports the booking's real policy rather than a fixed
label, so the mobile clients' refund copy resolves per reservation. Hosts choose the
policy on `/host/new` and `/host/:id/edit` (web), in the Details step of Add listing and
the availability manager (iOS), and in the listing editor (Android); every surface
defaults to `moderate`, matching the column's database default.

## What a cancelled reservation ENDED as, and who still owes money

The reported defect: **"Cancelled" said nothing about the refund.** A guest who
cancelled 10 days out and got everything back, one who cancelled 2 days out and got
half, and one who cancelled on the morning of check-in and got nothing all read the
same word — on their own screen and on the host's. The refund is the whole substance
of a cancellation and it was the one thing the status did not say.

`bookings.status` is unchanged: `cancelled` stays the single lifecycle value every
query, filter and host inbox already speaks. Only the LABEL splits, and it is derived
by `refundOutcomeFor` in `src/lib/local/cancellation-core.ts` (tests:
`test/unit/cancellation-core.test.mjs`):

| outcome | when | shown as |
| --- | --- | --- |
| `open` | not cancelled | the plain status |
| `refunded` | `refund_percent >= 100`, guest had paid | Refunded |
| `partially_refunded` | `0 < refund_percent < 100`, guest had paid | Partially Refunded |
| `cancelled` | no refund earned, **or the guest never paid** | Cancelled |

Two decisions:

1. **An unpaid cancellation is a plain cancellation.** The ladder quotes a percentage
   for every cancellation, paid or not, and most cancellations are pending requests
   called off before any transfer — so the ladder happily says "100%" of nothing.
   Labelling that "Refunded" tells a guest money came back that was never taken.
   `payment_status = 'paid'` **or** a `paid_at` stamp is the gate.
2. **`refund_percent IS NULL` is no refund, never an invented one** — the same rule
   host retention already applies, for the same reason: an `/ops` cancellation and
   every row written before the column existed have no refund recorded, and guessing
   here is the one mistake with a cash cost.

`CancellationOutcome.swift` and `CancellationOutcome.kt` are the mobile twins of this
function, each with its own suite (`mobile/ios/Tests/run.sh`,
`CancellationOutcomeTest.kt`). They must answer the same word for the same booking.

### The refunds queue (`/ops` → Payments)

There is no payment gateway. Cancelling records what the guest is **owed**
(`refund_percent` / `refund_amount`) and stops; a human transfers the money. Until
this queue existed nothing on this side listed who was still waiting — a guest's app
could say "Refunded" while no operator had any record that anything was outstanding.

Run `node scripts/migrate-refund-settlement.mjs` first: it adds `bookings.refunded_at`
(NULL = still due), `refunded_by`, `refund_reference`, and the partial index the queue
reads. It prints the backlog it finds. **Deliberately separate from `cancelled_at`** —
the two are days apart, and reusing it would call every cancellation settled the moment
it was made.

| Route | Does |
| --- | --- |
| `GET /api/local/admin/refunds` | `{ due, settled }` — oldest debt first, last 100 settlements |
| `POST /api/local/admin/refunds` `{booking_id, reference?}` | marks it sent, notifies + pushes the guest |

Both are gated on the **`payments`** module, not a new one: the person who reviews
transfer screenshots and disputes is the person who moves the money back, and a fresh
module would need granting to every existing moderator before anyone could see the
queue. `adminMarkRefunded` is idempotent by construction — the `UPDATE` still carries
`refunded_at IS NULL`, so a double-click or a second moderator gets a **409**, not a
restamped row under a second name. The POST is audited (`refund_sent`).

`isRefundDue` in the core and `REFUND_DUE_SQL` in `db.ts` are twins: cancelled, refund
earned, guest had paid, not yet settled. If they drift, a row shows as due in `/ops` and
settled on the phone.

**`adminMarkRefunded` does not touch `payment_status`.** Writing `'refunded'` there is
the retired Paymob vocabulary that analytics reads as "this booking earned nothing"
(`REFUNDED_SQL`) — and a *partial* refund did earn something, so it would silently erase
the half the platform kept from every revenue figure.

## What a host keeps when a booking is cancelled

The mirror of the section above, and the fix for a reported bug: **cancelling a booking
under a no-refund policy deducted 100% of the host's earnings** even though the guest was
refunded nothing. `getHostEarnings` carried a blanket `b.status <> 'cancelled'`, so the
moment a booking was cancelled it vanished from the host's totals — the host was charged
for a refund that never happened. `getHostAnalytics` had the *opposite* bug: it summed
every paid booking with no cancellation filter at all, so a fully refunded stay was
reported as full revenue. Two screens, two contradictory wrong answers, one booking.

The rule now lives once, in `src/lib/local/host-retention-core.ts`
(tests: `test/unit/host-retention-core.test.mjs`):

> A cancelled booking is worth the fraction of it that was **not** refunded, and that
> fraction applies to **both** sides of the money — the host's raw price and the
> platform's commission shrink together.

| `refund_percent` | host keeps | platform keeps its commission on |
| --- | --- | --- |
| `0` / `NULL` | 100% | 100% |
| `50` | 50% | 50% |
| `100` | nothing (row is hidden) | nothing |

Anything **not** cancelled is worth 100% of itself, so this is a no-op on almost every
row. `payment_status` still has to be `paid` — a payment reversed to `refunded`/`voided`
is excluded before this module sees it.

Three decisions worth knowing:

1. **The split is proportional, not host-absorbed.** A guest who paid 11,000 (10,000 to
   the host, 10% markup) and is refunded 50% leaves 5,500 behind: **5,000 host, 500
   platform**. The platform does not keep a whole commission on half a stay, and the host
   does not absorb the entire refund out of their own side.
2. **`refund_percent IS NULL` means *no* refund, not a full one.** `adminSetBookingStatus`
   cancels without writing the column, and no cancellation taken before the column existed
   has it. Reading NULL as a full refund would silently confiscate a host's earnings on
   every `/ops` cancellation. `0` also matches what the `/ops` reports already show for
   those rows (`COALESCE(b.refund_percent, 0)`), so the money an operator sees as "not
   refunded" is exactly the money the host sees as earned. **Consequence: hosts with
   historical cancellations will see their totals go up when this deploys.** No migration
   is involved — the numbers are derived at read time.
3. **A cancellation settles when it is cancelled.** Its retained amount is reported as
   `paid_out`, never `upcoming` — there is no future check-out date to wait for.

Callers, all reading the same builders (`sqlRetained`, `sqlRefundPercent`,
`sqlHasRetainedValue`):

| Surface | Figure |
| --- | --- |
| `getHostEarnings` (`GET /api/local/host/earnings`) | `totalEarned`, `paidOut`, `pending`, `guestPaid`, every `recent[].gross` / `.net` |
| `getHostAnalytics` (`GET /api/local/host/analytics`) | `revenue`, `byMonth[].revenue`, `topListings[].revenue` |
| `revenueReport` (`/ops` → Revenue) | `hostPayouts`, `pendingPayout`, `settledPayout` |

`gross`, `commission` and `refunded` in the `/ops` revenue report are deliberately left
alone: they record what was charged at the time, and `refunded` is the separate line that
reverses it.

Each `recent[]` row now also carries **`cancelled`** (boolean) and **`refundPercent`**
(0–100) so a client can label the row rather than showing an unexplained part-payment.
Both are additive; `status` keeps its two values (`paid_out` / `upcoming`) because shipped
mobile decoders switch on it.

## Timestamps are serialised as real UTC

Every `to_char(...)` that renders a timestamp for a client goes through
`col AT TIME ZONE 'UTC'` and ends in a literal `Z`. Both parts matter, and the codebase
previously had neither consistently:

```sql
to_char(b.paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS paid_at
```

`to_char` on a `timestamptz` renders in the **session** time zone. Without the
conversion, a server sitting in `Africa/Cairo` produced `2026-08-21T04:18:29` for an
instant whose real UTC value was `01:18:29` — and the web then appended a `Z` to exactly
that string, asserting UTC for a time that was three hours off. Omitting the `Z` instead
is not a fix either: clients parse a bare timestamp as **device-local**, so it only looked
right to a viewer who happened to share the database's zone.

Converting explicitly makes the output independent of how any server is configured. All
74 timestamp columns are `timestamptz`, so the conversion is always safe. When adding a
column, follow the same shape.

## What makes a booking refusable

`createBooking` is the one place a reservation can be stopped, so every rule lives there
rather than in the route. The two projects had each written half the list and neither
enforced the other's half — a booking the app refused, the browser took, and vice versa.

Refused when:

- the dates are malformed, check-out is not after check-in, or **check-in is in the past**;
- the listing does not exist, **is not published**, or its **host is blocked or removed** —
  search already hides those, but a booking can arrive with a listing id from a deep link
  or a stale client, and without the check "hide their listings" would only hide them;
- **adults + children exceeds `max_guests`** (infants and pets are recorded but do not
  count toward the headcount);
- the window overlaps an **accepted** stay — `status IN ('confirmed', 'completed')`, see
  *Only an accepted stay holds the dates* below — **or a range in `listing_blocked_dates`**,
  a day the host blocked on their calendar even though no booking exists for it;
- the same guest already has a **pending request overlapping those same nights** on that
  listing. Rival requests from *different* guests are the point; the same guest holding two
  live requests for one window is a double-tap, and it would put two rows in the host's
  inbox that cancel each other out whichever one they accept.

`bookings` stores `adults`/`children`/`infants`/`pets` alongside `guests`, so a reservation
carries the same breakdown whichever client took it.

## Only an accepted stay holds the dates

A pending reservation is a **request**, not a claim. Any number of guests may ask for the
same nights; the nights come off the market when the **host accepts one of them**.

This was a bug, reported against all three clients. Guest A sent a request, the host had
not looked at it yet, and Guest B was already told the dates were unavailable — for a stay
that might never happen. Worse, the block was invisible to everyone: the host saw the
request sitting in their inbox and had no idea it was turning other guests away, and Guest
A could sit on the calendar indefinitely without paying anything or being accepted.

The rule lives in `src/lib/local/availability-core.ts` — once, as a predicate
(`holdsDates`) and as the SQL the queries embed (`holdsDatesSql`), written from the same
list so the two halves cannot drift:

| status | holds the nights? | |
| --- | --- | --- |
| `pending` | **no** | a request. Several may exist for one window. |
| `confirmed` | yes | the host said yes. This is what takes the dates off sale. |
| `completed` | yes | a stay that happened still owns its nights. |
| `rejected` | no | over. |
| `cancelled` | no | over. |

Five queries in `db.ts` read that one rule, and they used to disagree with each other —
three said "not cancelled", two said "not cancelled or rejected", so a **rejected** request
still hid a listing from dated search and greyed out its calendar:

- `searchListings` — the `checkIn`/`checkOut` filter;
- `getListingAvailability` — the public spans the guest calendar greys out. Pending
  requests are deliberately **absent** from this response, which is what fixes web, iOS and
  Android at once: all three treat every span it returns as unavailable, so no client
  change was needed;
- the host pricing calendar's `booked` / `blocked` / `available` day status, and the guard
  on which days a host may re-price. A day with only a pending request on it now reads
  `available` to the host too — because it is: the guest calendar is still selling it;
- `createBooking`'s clash check.

### Accepting is a decision between rivals

Accepted is not paid, so accepting one guest does not turn the others away:

| Step | The accepted booking | The other pending requests for those nights |
|---|---|---|
| Host accepts A | `confirmed`, holds the dates | Stay `pending`. The host cannot accept them (`409`) and those guests are told nothing |
| A's payment is confirmed | paid | **Declined**, with the ordinary notification, push and email |
| Host cancels A before that | `cancelled`, dates released | Still `pending`, and the host can accept one |

There is no payment deadline: an accepted guest who never pays keeps the dates until the
host cancels them. New guests cannot request those nights meanwhile.

- **Accepting re-checks availability** under a lock on the *listing* row, in the same
  transaction as the write, and throws `BookingConflictError` (`409`) when another accepted
  stay or a host block covers the nights. The lock is on the listing because the contended
  thing is the calendar: two clicks on two different requests have to serialise.
- **`declineDisplacedRequests` runs wherever a payment becomes confirmed**: an admin
  accepting a transfer, an admin approving a dispute, and Flash reporting a success. A new
  way to pay has to call it too. It does nothing unless the booking holds its dates and is
  paid, and it never throws, because the payment is already committed by then.
- **Cancelling an accepted guest** is `PATCH /api/local/bookings/:id {status:"cancel"}`
  (`host-cancel.ts`). Allowed until the payment is *confirmed*, so an uploaded screenshot
  does not lock it; after that it answers `409 {code:"already_paid"}`. It asks Flash about
  an open checkout first, and closes the link afterwards.
- **A transfer confirmed after the host cancelled becomes a refund.** The cancellation is
  written owing 100%, whatever the listing's policy, so the row enters the `/ops` refunds
  queue by itself. The payments queues carry `booking_status` so the reviewer sees it was
  cancelled. Approving a dispute on such a stay no longer revives it.
- `GET /api/local/host/bookings` carries `accept_blocked` and `host_can_cancel`. All three
  clients gate their buttons on these and never re-derive them.
- The unanswered-request sweep skips requests with `accept_blocked`: the host cannot answer.

Note what is **not** covered: `adminSetBookingStatus` is a deliberate staff override and
still writes any status without a clash check.

Covered by `test/unit/availability-core.test.mjs` for the rule itself, and end to end —
rival requests, the calendar, dated search, the `409`, the same-day turnover, the host's
cancel, and the sweep through all three payment paths — by `scripts/_verify-pending-does-not-hold.mjs`, which needs a database:

```bash
DATABASE_URL='postgresql://localhost:5432/quickin_local' \
  node --experimental-transform-types --import ./scripts/_ts-resolve-hook.mjs scripts/_verify-pending-does-not-hold.mjs
```

## Calendar sync (iCal)

A host who also lists on Airbnb, Booking.com or Vrbo connects the calendars both ways: our
export link goes into the other site, and theirs is pasted here. iCal carries **dates only**
— no prices, guests or messages.

- **Imported nights live in `listing_external_blocks`, not `listing_blocked_dates`.** The
  calendar editor rewrites and merges the host's own blocks, which would lose which feed a
  night came from. Every "can this night be sold?" query reads both through
  `CLOSED_SPANS_SQL` (`availability-core.ts`); only code that *edits* the host's blocks reads
  `listing_blocked_dates` directly. A new availability query must use the constant.
- **Imported nights read as `blocked`**, so guests and older app versions need no change. The
  host also gets `synced_from` on a calendar day and `external: true` on an availability span.
  Opening such a night clears only the host's own block; the day comes back in `skipped` with
  `reason: 'synced'`.
- **When feeds refresh.** Before a host accepts (if older than 30s), before a guest's request
  is created (5 min), after someone views the availability (15 min, in the background), on
  "Sync now", and in the daily cron. The cron is only a backstop, because Vercel's Hobby plan
  rejects anything more frequent; on Pro, change `vercel.json` to `*/30 * * * *`.
- **A failed sync never reopens a night.** Unreachable, timed out, not a calendar, or cut off
  half-way: the nights already held stay closed and `last_error` says why. If only some events
  were unreadable (`partial`), new ones are added and nothing is removed. A failed sync does
  not stop a booking either — it falls back on the last known nights.
- **The export leaves imported nights out**, so two sites cannot keep a cancelled stay alive
  between them. Our own events coming back unchanged are dropped by UID.
- **Links are fetched defensively** (`ical-fetch.ts`): https on the default port, names not IP
  literals, every resolved address public and checked at connect time, redirects re-checked,
  2 MB and 10 s at most.

Known limits: other sites poll our link on their own schedule, often hours apart, so a double
booking is unlikely rather than impossible. Repeating events (`RRULE`) import only their first
date and are flagged `recurring`. If another site re-publishes the nights it imported from us
under new UIDs, a stay the host cancels here can stay closed until that site next refreshes.

Tests: `test/unit/ical-core.test.mjs`.

## /ops — the staff console

**This project now owns the whole `/ops` API.** It was ported from quickin-frontend on
21 Aug 2026 as the first real step of collapsing the two backends into one: the web keeps
the 21 `/ops` PAGES, and reaches this API instead of holding its own database client.

What moved: **43 routes** (`api/local/admin/*`, `api/local/staff/*`, `auth/change-password`,
`cron/staff-cleanup`, `api/local/app-links`, `api/local/wishlists`), the db functions
behind them, and 9 modules — `analytics`, `analytics-core`, `overview-trends-core`,
`activity-core`, `user-admin-core`, `document-core`, `payment-flow-core`, `staff-email`
and `xlsx` (which brings the `write-excel-file` dependency; any route importing it must
declare `export const runtime = 'nodejs'`).

Of the 11 admin routes this project already had, the **7 that the web also had were
replaced** by the web's versions — nothing called this project's copies (the mobile apps
never did, this project serves no console, and the only references in the tree were
comments), while the web's are the live console. The other **4 are backend-only and were
kept**: `admin/[entity]/[id]`, `admin/notify`, `admin/overview` and `admin/promos` have no
web counterpart, so replacing the directory wholesale would have silently dropped them.

Two things did NOT move, deliberately:

- **`local/xmig8` and `local/xmig9`** are one-shot, key-gated migration endpoints that
  exist only because Vercel has no shell. They are marked REMOVE-after-run and belong to
  the web's deploy history. This project runs the equivalent `scripts/migrate-*.mjs`
  instead. Confirm both have been applied to Neon before the web's copies are deleted.
- **`reviewHostApplication`** was a genuinely drifted pair, and the /ops version won: it
  keys on the APPLICATION id rather than the user id, and records the deciding operator.
  The audit log and the console both depend on that actor; the old signature had none.

`scripts/_verify-ops-port.mjs` calls all 22 ported read paths against a real database, so
a bad SQL port fails there rather than in the console:

```
DATABASE_URL=postgresql://localhost:5432/quickin_local \
  node --import ./scripts/_ts-resolve-hook.mjs scripts/_verify-ops-port.mjs
```

The `--import` hook is what lets a plain script load `src/lib/local/*.ts` despite their
extension-less relative imports; see README → Testing for why those exist.

**Before the web is cut over**, `STAFF_AUTH_SECRET` must be set to the SAME value on both
Vercel projects. It is currently unset on both, so each falls back to its own
`AUTH_SECRET` — and a `qk_staff` cookie signed by one will not verify on the other.

## Guest identity in /ops

An operator can see a guest's phone, ID number and every file they uploaded from
`/ops/users/:id` (the "Identity & documents" panel), and each `/ops` → Bookings row
shows the guest's masked phone, ID status and a link to that profile. Built 2026-11-13.

| Piece | What it does |
| --- | --- |
| `lib/local/guest-identity-core.ts` | Pure rules, unit-tested: `maskTail` (all but the last 3 characters hidden, `+`/spaces kept so a phone still reads as one, short values hidden entirely), `pickIdNumber` (the latest ID verification's number wins over the never-reviewed `users.id_document`, and says which it came from), `listGuestFiles` (ID photos → ID-change photos → payment screenshots → dispute photos, only files that exist) |
| `lib/local/guest-identity.ts` | The reads, plus `recordIdentityReveal` — an audit insert that THROWS, unlike the best-effort `logStaffAction` |
| `admin/users/:id/identity` | GET masked view; POST reveal (audited `identity_revealed`, which records *which* fields were shown, never the values) |
| `document-core.ts` | Two new kinds, `payment_proof` and `dispute_photo`, so a guest's screenshots and dispute photos open through the same audited, one-view-at-a-time channel as ID photos |

**Masked at the API, not in the browser.** The full phone and number never sit in a
page payload an operator merely opened; they come from the POST, one audited reveal at a
time. Permissions are the existing modules — `users` for the panel and Reveal, and
`documents` **plus** the owning module for each image — so no grant changes. The refunds
queue (`payments`) still returns the guest's full phone: whoever sends a refund needs it.

No migration: it reads tables that already exist (`disputes` / `id_change_requests`
read as empty if absent).

## A rejected listing has to say why

`setListingApproval` used to spend the rejection reason and then lose it: the note was
interpolated into the host's notification body and nothing stored it. A host who missed
that one notification was left with a red **Rejected** badge and no way to find out what
to fix — the whole difference between rejecting a listing and deleting it.

`POST /api/local/admin/listings` now takes an optional `note` (`review_note` is accepted
too) and `setListingApproval(listingId, approve, note)` stores it on
`listings.review_note`:

| Piece | What it does |
| --- | --- |
| `lib/local/listing-review-note-core.ts` | `normalizeListingReviewNote` — blank, whitespace and non-string all collapse to the same `null`, so the column never fills with `''` rows that read as a reason downstream; an over-long note is truncated at `MAX_LISTING_REVIEW_NOTE_CHARS` rather than refused, because a slip of the finger must not leave a listing stuck in the queue. `listingRejectionMessage` builds the notification body from that same normalized note. **Kept byte-identical with the quickin-frontend copy** — `/ops` rejects through the web app, this API rejects for the mobile clients, and a disagreement would make the same rejection read differently depending on the door |
| `setListingApproval` | Stores the note on reject, **NULLs it on approve** — the note describes a rejection, and a stale one under a live listing reads as a fresh complaint |
| `REQUEUE_SET` | Clears it whenever an edit or a re-uploaded ownership document sends the listing back to `pending`, so a reason on screen always describes the *current* rejection |
| `LISTING_COLS_HOST` | Returns `review_note`, which is how `GET /api/local/host/listings` feeds the iOS and Android host dashboards. Deliberately **not** in `LISTING_COMMON_COLS`: it is staff-authored text about the host and has no business on a guest read |

The audit row records `noted: true|false`, not the text — the log is read by every staff
member and the note already lives on the listing.

The note stays **optional**: someone clearing a queue of obvious spam should not have to
type, and forcing a reason there would only produce `.`. Every client falls back to
generic "needs changes" copy when it is NULL.

## Database migrations

Every schema change is an idempotent script in `scripts/migrate-*.mjs`, run manually
against `DATABASE_URL`. `scripts/setup-local.mjs` runs all of them in order — that is
the list of record. Recent additions:

| Script | Adds |
| --- | --- |
| `migrate-staff-rbac.mjs` | `staff_accounts`, `staff_permissions`, `staff_sessions`, `staff_password_resets`, `staff_audit_log` — the `/ops` role system |
| `migrate-web-tables.mjs` | Tables and columns the web app reads that never had a script (`host_applications`, `id_verifications`, `otp_codes`, `saved_listings`, `conversations`, `chat_messages`, `users.is_host`/`host_type`, …) |
| `migrate-resorts.mjs` | `resorts`, `resort_aliases`, `resort_submissions`, `listings.resort_id`/`resort_name` — the curated compound catalog that replaces free-text location as the geographic filter |
| `migrate-areas.mjs` | `area_overrides (key PK, status 'hidden'\|'merged', merge_into, updated_by, updated_at)`: the /ops Hide / Merge decisions on host-typed areas (2026-12-07). Typed areas themselves need no schema; everything degrades without this table except those two actions |
| `migrate-destinations.mjs` | `resorts.name_ar` / `km_marker` / `location_note` / `sort_order`, plus the business owner's ~120 sub-areas across North Coast, Ain Sokhna, Ras Sudr, Cairo, New Cairo and Giza (2026-10-22). Same name in two regions → region-suffixed slug (`lasirena-ain-sokhna`). Unused starter resorts not in the list are deactivated. Run after `migrate-resorts.mjs` |
| `migrate-analytics.mjs` | `bookings.cancelled_by`/`cancelled_by_role`/`cancellation_policy`/`commission_rate`/`refunded_at`, the `platform_commission_rate` setting, and the analytics indexes |
| `migrate-instapay.mjs` | `app_settings`, `payment_proofs`, and the four seeded `instapay_*` setting rows |
| `migrate-flash.mjs` | `flash_orders` (one row per Flash checkout attempt) and the `flash_enabled = '0'` setting. Run it **before** deploying the Flash routes — they read the table |
| `migrate-host-verification.mjs` | `id_verifications.doc_type`, `host_applications.verification_id` (links an application to the ID filed with it), `listings.unpublished_by_verification`, and the host verification-status index. Also **reports** how many approved hosts are unverified and how many live listings they hold — read that before deploying, since the gate is a hard cutover |
| `migrate-commission.mjs` | Makes the platform commission safe on any database: creates `app_settings` if absent, seeds `platform_commission_rate`, adds `bookings.commission_rate` — and backfills it on **every** booking, not just paid ones (`migrate-analytics.mjs` only did the paid ones, which was fine when the column was a reporting field and is not now that guest prices derive from it) |
| `migrate-host-terms.mjs` | `host_applications.terms_version` + `terms_accepted_at`. Run it **before** deploying — `POST /api/local/host/apply` WRITES both and 500s without them |
| `migrate-signup-identity.mjs` | `users.identity_required` (default false — never back-filled) and a partial index on `users.phone` for the one-account-per-phone check. Run it **before** deploying — signup and first Google sign-in WRITE the column and 500 without it |
| `migrate-host-response-alerts.mjs` | `host_response_alerts` (one row per booking request a host left unanswered 24h+) and a partial index on pending bookings by `created_at`. Run it **before** deploying — the cron and the ops screen 500 without it (the alert centre degrades to 0) |
| `migrate-activity.mjs` | `user_logins` (the one activity event nothing recorded) plus timestamp indexes on `users`/`listings`/`payment_proofs` and a partial index on open reports — the derived activity feed and alert centre in `/ops` |
| `migrate-documents-audit.mjs` | The `staff_audit_log (target_type, target_id)` index, a partial index on `users.verification_status`, the `documents` module grant for existing `verifications`/`listings` moderators, and the backfill of `users.verification_status` from `id_verifications` — the source of truth behind the verified badge |
| `migrate-account-status.mjs` | `users.account_status`/`status_reason`/`status_changed_at`/`status_changed_by`, `listings.unpublished_by_admin`, and the user search indexes — the block / remove lifecycle behind `/ops` → Users |
| `migrate-policy-violations.mjs` | `policy_violations` (every blocked contact-sharing attempt, with the text) and `policy_warnings` (a warning the user must acknowledge before chatting again) — the record behind `/ops` → Moderation. Purely additive, so it is safe to apply well ahead of the deploy |
| `migrate-disputes.mjs` | `disputes` (a guest's issue with a stay: category, description, photos, four-state status, resolution) and `dispute_events` (the filing plus every status change, with actor and note) — behind `/ops` → Guest disputes. Additive |
| `migrate-payout-methods.mjs` | `host_payout_methods` — one row per host (`UNIQUE user_id`) holding the single destination they chose for their earnings (`bank_name`/`iban`/`account_number`/`swift_bic`/`branch` for a bank account). Also **reports** how many approved hosts have not added one. Additive, and the read path degrades to "none set" if it has not run, so it is safe to apply well ahead of the deploy. Re-running it converges a database built by the first version of the script, which had a `credit_card` method with an `expiry` — that version never reached production, so there is nothing to back-fill |

| `migrate-id-change-requests.mjs` | `id_change_requests` — a user's request to change the ID number on their profile, with the document photo backing it, one open request per user (partial unique index). Behind `/ops` → ID verifications, and the only thing that writes `users.id_document` now that `PATCH /api/local/profile` refuses it. Also **reports** how many accounts already carry a self-declared number that nobody ever reviewed. Additive, and the reads degrade to an empty queue if it has not run, so it is safe to apply well ahead of the deploy. Until it runs the mobile submit answers **503 `id_change_unavailable`** — it used to answer a bare 500 reading "Could not submit your request", which QA and users both read as the request being at fault |
| `migrate-listing-review-note.mjs` | `listings.review_note` — the operator's reason for rejecting a listing, which used to exist only inside a notification body and is now shown to the host on the web dashboard, in the listing editor and on both mobile host dashboards. Nullable, no backfill: NULL means "no reason recorded", the honest answer both for an unexplained rejection (the note is optional) and for every listing rejected before the column existed. Also **reports** how many rejected listings carry no reason. **Unlike most additive columns this one must be applied BEFORE the deploy** — the host projection selects it, so a database without it fails every host read |
| `migrate-date-prices.mjs` | `listing_date_prices` — one row per (listing, day) holding the RAW nightly rate a host pinned on their calendar, `PRIMARY KEY (listing_id, date)` so setting a day twice is an upsert rather than a second row whose precedence would depend on row order. The **absence** of a row is what "this day follows the listing's normal pricing" means, which is why "reset to default" deletes rather than writing the base price. Additive, and the ladder falls through to weekend/month/base if it has not run — but it **must be applied before the deploy**, since the per-night stay sum joins it on every quote and booking |
| `dedupe-user-emails.mjs` | **Data repair, not a schema change — and the only script here that is destructive, so it reports by default and writes nothing without `--apply`.** Merges `users` rows that share an email (legal since `migrate-split-accounts.mjs` keyed uniqueness on `(lower(email), role)`), re-pointing every referencing row onto one keeper — referencing tables are read from the catalog, not hardcoded, so a table added later is not orphaned. The keeper is the row with the most linked data, then verified/active/has-a-password, then oldest. It **warns** when a discarded row holds a different password: login currently accepts either, so after the merge only the keeper's works. `--restore-unique` then re-creates `UNIQUE (lower(email))` and drops `users_email_role_uidx` — refused while any duplicate remains. Run the report against Neon before deciding anything |
| `cleanup-implausible-ages.mjs` | **Data repair, not a schema change**, and like `dedupe-user-emails.mjs` it reports by default and writes nothing without `--apply`. Clears `users.age` values outside 13–120 — the phone numbers `PATCH /api/local/profile` used to store as ages before it checked the range (see *An age is a number, not a channel*). Sets them to NULL rather than to a guess: the age is optional, so none is honest and an invented one is not. Run it **after** the deploy — before, and the route would let a new one straight back in |
| `migrate-host-visibility.mjs` | `listings.unpublished_by_host` and `services.unpublished_by_host` — the fourth and last reason a row can be unpublished, and the only one the host controls. Its own column rather than a reuse of `unpublished_by_admin`/`unpublished_by_verification`, for the same reason those two are separate: each party may only release its own grip. **Nothing is backfilled** — every existing unpublished row reads "the host did not hide this", which is true, since until now they could not. Also **reports** the current visibility breakdown, including how many listings are down with no flag at all (manual `/ops` takedowns). Additive, but apply it **before** the deploy: the host projection selects the column, so a database without it fails every host read |
| `migrate-check-times.mjs` | `listings.check_in_time` (`text NOT NULL DEFAULT '14:00'`) and `listings.check_out_time` (`text NOT NULL DEFAULT '12:00'`), 24-hour `"HH:MM"`. The DEFAULT backfills every existing listing. **Apply BEFORE the deploy** — every listing and booking read selects both columns, so a database without them fails search, listing detail and bookings |
| `migrate-ical.mjs` | `listing_ical_exports` (one secret export token per listing), `listing_ical_feeds` (calendars a host connected) and `listing_external_blocks` (the nights those close). Additive. **Must be applied before the deploy** — search, availability, the calendar and booking all read `listing_external_blocks`. Production builds run it automatically (`package.json` → `build`, when `VERCEL_ENV=production`); a failure stops the build and leaves the live version up |
| `migrate-ranking-indexes.mjs` | Two indexes for the search ranking — `reviews(listing_id) INCLUDE (rating, created_at)` and `bookings(listing_id, status, check_out)`. **Pure performance, no schema change:** the ranking is correct without it, so the usual order does not apply and it can be run before or after the deploy |

Apply a migration to Neon **before** deploying code that reads the new columns. The
reverse gap is safe — the columns are additive and unread until the deploy lands.

`app_settings` is the exception: it is a key/value table, `getPaymentConfig()` reads a
missing row as `''` and `setSetting()` upserts, so **adding a setting needs no
migration on an existing database** — the seeds in `migrate-instapay.mjs` are only
there so a freshly built local database starts with the rows present.

## Admin panel (optional)

A dependency-free admin UI (listings + users) lives in `local-backend/admin-server.mjs`
(uses the `psql` client directly). Run it separately:

```bash
node local-backend/admin-server.mjs   # http://localhost:3001
```

## Listing comments

Host ⇄ guest messaging was **removed on 2026-10-02**. In its place, every listing has
public comments: anyone can read them, any signed-in user can ask, and the listing's
host answers with **one reply per comment**. Public on purpose — the answer to "is the
pool heated?" is written once and read by every later guest.

| Piece | Role |
|---|---|
| `listing_comments` table | `scripts/migrate-listing-comments.mjs` (idempotent). `host_reply`/`host_replied_at` live on the comment row because there is at most one reply. `deleted_at` is a soft delete |
| `lib/local/listing-comments-core.ts` | The pure rules, tested by `test/unit/listing-comments-core.test.mjs`: body validation (trimmed, 1–1000 chars), the public byline (**first name + last initial** — the page is public), `commentPermissions` (the host replies, never asks), the host-inbox order, the notification link `/explore/<id>#comments` |
| `lib/local/listing-comments.ts` | SQL, notifications and push |

**Contact details are blocked on both the comment and the reply** — contentguard
surface `comment`, recorded in `policy_violations` like every other surface, and the
moderation warning gate (409) that used to stop chat now stops comments and replies.
**Staff moderation.** /ops → Comments (module `moderation`) lists every comment with its
author's full name, email and account status; staff can remove a comment (the author is
notified, the reason goes to the audit log), remove just the host's reply, or ban the
author. A ban is the ordinary reversible account block, and **a banned author's comments
are hidden, not deleted** — every public and host read filters on the author's
`account_status`, so lifting the ban in /ops → Users brings them back. `deleted_by`
(`author` \| `staff`) and `delete_reason` were added to the table by the same migration
script; a deleted row with `deleted_by` NULL predates them and was the author's.

The old `conversations`, `chat_messages` and `messages` tables are no longer read or
written by any route; `lib/local/inbox-core.ts` and the chat functions in `db.ts` remain
only because `/ops` can still open a user's historical threads.

## Services were removed

**2026-10-20.** Services — host-posted experiences (jet ski, diving, tours …) that
guests requested — are gone from the API. Code and API only; **the data stays**.

- **Every route answers `410 {error: 'Services have been removed'}`** for each method
  it used to export (`OPTIONS` still 204 with CORS), so app builds already on phones
  show a sentence instead of a bare 404: `/api/local/services`, `/services/[id]`,
  `/service-requests`, `/service-requests/[id]`, `/host/services`,
  `/host/services/[id]/visibility`, `/host/service-requests`. The stubs make no auth
  or database call.
- **Tables kept, dormant.** `services`, `service_requests` and the `wishlists` rows
  with `item_type = 'service'` are untouched — no DROP, no migration, no in-flight
  request cancelled or notified. Nothing reads or writes them. `migrate-services.mjs`
  stays as history.
- **Wishlist** keeps its response shape: `services: []` and `serviceIds: []` always.
  Adding, toggling or removing an `item_type: 'service'` answers 410; any other value
  (or none) is a listing, exactly as before. The rule is `parseWishItemType()` in
  `src/lib/local/wishlist-core.ts`, tested by `test/unit/wishlist-core.test.mjs`.
- **Admin**: `GET /api/local/admin/overview` no longer returns `services` /
  `serviceRequests` (or their counts), `DELETE /api/local/admin/services|service-requests/:id`
  is `400 Unknown entity`, and the commission `impact` counts listings only.
- `src/lib/local/services.ts` is deleted, and with it the only code that created
  service-request notifications. `scripts/seed-demo.mjs` no longer seeds services.

## Host response alerts

Added 2026-10-22. A guest's booking request that the host has neither accepted nor
declined after **24 hours** becomes an alert in `/ops → Host response`, and the host
is reminded once a night until they answer.

| Piece | Role |
|---|---|
| `host_response_alerts` table | `scripts/migrate-host-response-alerts.mjs`. One row per booking, ever (`booking_id` is unique). `status` is `open` → `handled` (staff noted what they did) → `resolved` (the booking left `pending`) or `expired` (check-in passed unanswered) |
| `lib/local/host-response-alerts-core.ts` | The pure rules, tested by `test/unit/host-response-alerts-core.test.mjs`: the 24h threshold, the Cairo calendar day, `closureFor`, the once-a-night nudge gap, the handling note, the reminder copy. **Byte-identical copy in quickin-frontend** — `scripts/check-host-response-alerts-core-parity.mjs` guards it |
| `lib/local/host-response-alerts.ts` | The SQL: `runHostResponseSweep`, the admin list/handle, and the degrade-to-0 counters for the alert centre |
| `GET /api/cron/host-response-alerts` | Scheduled in `vercel.json` at `0 1 * * *` |
| Alert centre | `stale_booking_requests` in `ALERT_SOURCES` (`activity-core.ts`, both repos), gated by `bookings` |

**Why stored rows**, when every other alert is a derived count: staff need to mark an
alert handled with a note, and the history shows which hosts ignore guests repeatedly
(`host_alert_count`).

**The sweep, in order:** (1) close every active alert whose booking left `pending`
(`resolved`, reason = the booking's status) or whose check-in date has passed
(`expired`); (2) upsert an alert for every `pending` booking with `created_at` ≤ now−24h
and `check_in` ≥ today in Cairo. A `resolved` row whose booking went back to `pending`
(a guest re-uploading after a decline) reopens; (3) remind each of those hosts by
in-app notification, push and email, unless they were reminded within the last
`NUDGE_MIN_GAP_HOURS` (20, not 24, because Vercel fires a daily cron "within the
hour"). Re-running the sweep the same night opens nothing and nudges no one.

**Behaviour to know:**
- Running once a day means a request is flagged between 24 and 48 hours after it was
  made. The screen shows its real age.
- `handled` does not stop the host reminders. They are about the host, not staff,
  and continue until the booking leaves `pending` or its check-in passes.
- Marking handled never changes the booking. To decide a request yourself, use
  `/ops → Booking Requests`.
- **DST:** a Vercel cron is fixed UTC and can't follow Egypt's daylight saving.
  `01:00 UTC` is **03:00 Cairo in winter (EET, UTC+2) and 04:00 in summer (EEST,
  UTC+3)**. An exact 03:00 all year would need a second cron entry plus an hour check
  in the route.

## Becoming a host on the same account

A guest becomes a host from their own account (profile → *Become a host*); there is no
second account. A host signup (see *Signup picks Guest or Host*, Guest preselected) files
this same application. The application **never re-asks what the
profile holds**: `src/lib/local/host-application-core.ts` decides, per field, whether the
profile supplies it (`applicantProfile`) — the name if it passes the name policy, the phone
if it normalizes, the ID number while its submission is `verified` or `pending`. The forms
show those read-only and ask only for `profile.missing`; the server ignores a submitted
value the profile already has (`resolveProfileField`). The application adds the host-only
facts: host type, address, company, a payout destination (`payoutRequired` — skipped when
one is on file) and the host terms (`hostTermsAccepted`, stored with `HOST_TERMS_VERSION`).
Admin review and the publish gate (approved host + verified ID) are unchanged.
Tests: `test/unit/host-application-core.test.mjs`.

## Signup picks Guest or Host

From 2026-11-13 a first-time signup (email form, or the Google *Complete your account*
screen) opens on two cards — **Guest is preselected**, so nobody has to choose — and then
walks stepped pages with a step indicator (`SIGNUP_STEPS` in
`src/lib/local/signup-role-core.ts`):

| Role | Pages |
|---|---|
| guest | account → identity → refund (optional, skippable) |
| host | account → identity → hosting → payout (required) |

Everything is posted once, at the end, before the email code. The identity half is
*Every new account gives a phone and an ID*. The host's **hosting** page files the same
application as `POST /api/local/host/apply` (host type, address, company, notes, host terms),
linked to the ID the signup just filed, so it reaches `/ops` at once; the **payout** is saved
after it. A guest's optional **refund** destination goes into the same `host_payout_methods`
row — there is one destination per person, so a guest who later becomes a host already has
payout details, and the refunds queue reads it (`guest_refund_method`). **No migration.** A
client that sends no `role` is a guest without a refund step — the old behaviour. Becoming a
host later from the account (*Becoming a host on the same account*) is unchanged. Rules:
`signup-role-core.ts` (pure, tested in `test/unit/signup-role-core.test.mjs`); the reader and
writer: `signup-role.ts`.
