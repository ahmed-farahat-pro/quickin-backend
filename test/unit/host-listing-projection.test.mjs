// The host's booking cards and earnings rows show the listing's photo and open the
// listing when tapped. Both need `listing_id` and `image` on every row.
//
// Offline: no database, no network. Source assertions for the same reason as
// host-bookings-projection.test.mjs: db.ts and money.ts cannot be imported by a
// test, and a dropped column is exactly what this guards against.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (p) => readFileSync(fileURLToPath(new URL(`../../src/lib/local/${p}`, import.meta.url)), 'utf8')

/** `src` from `start` up to the next `end`. */
function slice(src, start, end) {
  const from = src.indexOf(start)
  assert.notEqual(from, -1, `"${start}" has been renamed or removed`)
  const to = src.indexOf(end, from)
  assert.notEqual(to, -1, `could not find the end of "${start}"`)
  return src.slice(from, to)
}

describe('which listing a host booking or payment is for', () => {
  const earnings = slice(read('money.ts'), 'export async function getHostEarnings', '\n}')
  const db = read('db.ts')

  test('earnings rows select the listing id and its cover photo', () => {
    assert.match(earnings, /l\.id AS listing_id/)
    assert.match(earnings, /listing_images[\s\S]*?AS image\b/)
  })

  test('earnings rows return both, with null for a listing that has no photo', () => {
    assert.match(earnings, /listing_id: r\.listing_id/)
    assert.match(earnings, /image: r\.image \?\? null/)
  })

  test('host bookings carry both through the shared booking projection', () => {
    assert.match(slice(db, 'export async function getHostBookings', '\n}'), /\$\{BOOKING_COLS\}/)
    const cols = slice(db, 'const BOOKING_COLS = `', '\n`')
    assert.match(cols, /b\.listing_id/)
    assert.match(cols, /listing_images[\s\S]*?AS image\b/)
  })
})
