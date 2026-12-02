// Unit tests for src/lib/local/from-price-core.ts — the "From X / night" price a
// listing card shows: which nights it is taken over, and which night wins.
//
// Offline: no database, no network. Run with `npm test`.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  FROM_PRICE_WINDOW_DAYS,
  cairoToday,
  fromPriceRawSql,
  fromPriceWindow,
  lowestNightPrice,
} from '../../src/lib/local/from-price-core.ts'

describe('fromPriceWindow', () => {
  test('no dates → today plus the next 12 months, inclusive', () => {
    assert.equal(FROM_PRICE_WINDOW_DAYS, 365)
    assert.deepEqual(fromPriceWindow('2026-12-02'), { start: '2026-12-02', end: '2027-12-01' })
  })

  test('a leap year still spans exactly 365 nights', () => {
    assert.deepEqual(fromPriceWindow('2028-01-01'), { start: '2028-01-01', end: '2028-12-30' })
  })

  test('a searched stay → exactly its nights (checkOut is not a night)', () => {
    assert.deepEqual(fromPriceWindow('2026-12-02', '2027-09-04', '2027-09-07'), {
      start: '2027-09-04',
      end: '2027-09-06',
    })
  })

  test('a one-night stay → that single night', () => {
    assert.deepEqual(fromPriceWindow('2026-12-02', '2027-01-10', '2027-01-11'), {
      start: '2027-01-10',
      end: '2027-01-10',
    })
  })

  test('half a range, reversed, equal or junk dates fall back to 12 months', () => {
    const def = { start: '2026-12-02', end: '2027-12-01' }
    assert.deepEqual(fromPriceWindow('2026-12-02', '2027-01-10'), def)
    assert.deepEqual(fromPriceWindow('2026-12-02', undefined, '2027-01-10'), def)
    assert.deepEqual(fromPriceWindow('2026-12-02', '2027-01-10', '2027-01-05'), def)
    assert.deepEqual(fromPriceWindow('2026-12-02', '2027-01-10', '2027-01-10'), def)
    assert.deepEqual(fromPriceWindow('2026-12-02', '2027-02-30', '2027-03-02'), def)
    assert.deepEqual(fromPriceWindow('2026-12-02', 'soon', 'later'), def)
  })
})

describe('cairoToday', () => {
  test('is already tomorrow in Cairo late in the UTC evening', () => {
    // 2026-12-02 23:00 UTC = 2026-12-03 01:00 Cairo (UTC+2 in winter).
    assert.equal(cairoToday(Date.UTC(2026, 11, 2, 23, 0)), '2026-12-03')
    assert.equal(cairoToday(Date.UTC(2026, 11, 2, 12, 0)), '2026-12-02')
  })
})

describe('lowestNightPrice', () => {
  // The brief's example: base 5,000, Fri/Sat 7,000, September 3,000.
  test('the cheapest available night wins — "From 3,000"', () => {
    const nights = [
      { price: 5000, available: true },
      { price: 7000, available: true },
      { price: 3000, available: true },
    ]
    assert.equal(lowestNightPrice(nights), 3000)
  })

  test('a cheaper night that is booked or blocked does not count', () => {
    const nights = [
      { price: 5000, available: true },
      { price: 3000, available: false },
    ]
    assert.equal(lowestNightPrice(nights), 5000)
  })

  test('nothing available → still the lowest night, never no price', () => {
    const nights = [
      { price: 5000, available: false },
      { price: 3000, available: false },
    ]
    assert.equal(lowestNightPrice(nights), 3000)
  })

  test('empty window → null; junk prices are skipped', () => {
    assert.equal(lowestNightPrice([]), null)
    assert.equal(
      lowestNightPrice([
        { price: 0, available: true },
        { price: Number.NaN, available: true },
        { price: -5, available: true },
        { price: 4000, available: true },
      ]),
      4000
    )
  })
})

describe('fromPriceRawSql', () => {
  const sql = fromPriceRawSql({
    startExpr: '$1',
    endExpr: '$2',
    seasonalSql: 'SEASONAL',
    takenRangesSql: 'SELECT TAKEN AS r',
  })

  test('available nights first, then any night — the SQL twin of lowestNightPrice', () => {
    assert.match(sql, /COALESCE\(MIN\(n\.p\) FILTER \(WHERE n\.available\), MIN\(n\.p\)\)/)
    assert.match(sql, /WHERE n\.p > 0/)
  })

  test('a night the host pinned beats the seasonal ladder (same precedence as sqlWithDatePrice)', () => {
    assert.match(sql, /COALESCE\(fp_dp\.price, \(SEASONAL\)\) AS p/)
    assert.match(sql, /LEFT JOIN listing_date_prices fp_dp ON fp_dp\.listing_id = l\.id AND fp_dp\.date = d::date/)
  })

  test('a night inside a taken span is unavailable', () => {
    assert.match(sql, /range_agg\(fp_x\.r\) AS taken FROM \(SELECT TAKEN AS r\) fp_x/)
    assert.match(sql, /NOT COALESCE\(fp_t\.taken @> d::date, false\) AS available/)
  })

  test('walks the window day by day as `d`, which the ladder SQL expects', () => {
    assert.match(sql, /generate_series\(\(\$1\)::date, \(\$2\)::date, interval '1 day'\) AS d/)
  })

  test('listingExpr is honoured', () => {
    const other = fromPriceRawSql({ startExpr: '$1', endExpr: '$2', seasonalSql: 'S', takenRangesSql: 'T', listingExpr: 'x.id' })
    assert.match(other, /fp_dp\.listing_id = x\.id/)
  })
})
