// Unit tests for src/lib/local/ops-export-core.ts: the /ops Excel buttons' sections,
// date range and file names.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  EXPORT_MODULES, ExportInputError, exportBaseName, isExportSection, parseExportRange, rangeWhere,
} from '../../src/lib/local/ops-export-core.ts'

const range = (obj) => parseExportRange((k) => obj[k] ?? null)

describe('sections', () => {
  test('each is guarded by its own page module', () => {
    assert.deepEqual(EXPORT_MODULES, {
      bookings: 'bookings', listings: 'listings', users: 'users', payments: 'payments',
    })
  })
  test('unknown and inherited names are refused', () => {
    assert.equal(isExportSection('bookings'), true)
    for (const s of ['staff', '', 'toString', '__proto__']) assert.equal(isExportSection(s), false)
  })
})

describe('parseExportRange', () => {
  test('no dates means every row', () => {
    assert.deepEqual(range({}), { from: null, to: null })
    assert.deepEqual(range({ from: '', to: ' ' }), { from: null, to: null })
  })
  test('either end may stand alone', () => {
    assert.deepEqual(range({ from: '2026-01-01' }), { from: '2026-01-01', to: null })
    assert.deepEqual(range({ to: '2026-01-31' }), { from: null, to: '2026-01-31' })
  })
  test('a bad, impossible or reversed date is an input error', () => {
    for (const bad of [
      { from: '01/02/2026' }, { to: '2026-02-31' }, { from: '2026-13-01' },
      { from: '2026-02-02', to: '2026-02-01' },
    ]) assert.throws(() => range(bad), ExportInputError)
  })
})

describe('rangeWhere', () => {
  test('binds dates and includes the whole last day', () => {
    const w = rangeWhere('b.created_at', { from: '2026-01-01', to: '2026-01-31' }, 3)
    assert.deepEqual(w.params, ['2026-01-01', '2026-01-31'])
    assert.match(w.clauses[0], />= \$3::date/)
    assert.match(w.clauses[1], /< \(\$4::date \+ interval '1 day'\)/)
  })
  test('the upper bound alone takes the first placeholder', () => {
    assert.match(rangeWhere('x', { from: null, to: '2026-01-31' }).clauses[0], /\$1::date/)
  })
  test('no range adds nothing', () => {
    assert.deepEqual(rangeWhere('x', { from: null, to: null }), { clauses: [], params: [] })
  })
})

test('exportBaseName says which range the file covers', () => {
  const today = '2026-09-09'
  assert.equal(exportBaseName('users', { from: null, to: null }, today), 'quickin-users-all-2026-09-09')
  assert.equal(exportBaseName('users', { from: '2026-01-01', to: null }, today), 'quickin-users-2026-01-01-to-2026-09-09')
  assert.equal(exportBaseName('users', { from: null, to: '2026-02-01' }, today), 'quickin-users-start-to-2026-02-01')
})
