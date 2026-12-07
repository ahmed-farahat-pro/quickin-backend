// Unit tests for src/lib/local/check-times-core.ts — the check-in / check-out
// times a host sets on a listing. Offline. Run with `npm test`.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_CHECK_IN_TIME,
  DEFAULT_CHECK_OUT_TIME,
  normalizeCheckTime,
  resolveCreateCheckTime,
  checkTimeMessage,
} from '../../src/lib/local/check-times-core.ts'

describe('defaults', () => {
  test('check-in 14:00, check-out 12:00', () => {
    assert.equal(DEFAULT_CHECK_IN_TIME, '14:00')
    assert.equal(DEFAULT_CHECK_OUT_TIME, '12:00')
  })
})

describe('normalizeCheckTime', () => {
  test('accepts HH:MM and pads H:MM', () => {
    assert.deepEqual(normalizeCheckTime('14:00'), { ok: true, value: '14:00' })
    assert.deepEqual(normalizeCheckTime('9:30'), { ok: true, value: '09:30' })
    assert.deepEqual(normalizeCheckTime(' 00:00 '), { ok: true, value: '00:00' })
    assert.deepEqual(normalizeCheckTime('23:59'), { ok: true, value: '23:59' })
  })
  test('drops seconds', () => {
    assert.deepEqual(normalizeCheckTime('14:00:00'), { ok: true, value: '14:00' })
  })
  test('refuses out-of-range and malformed values', () => {
    for (const bad of ['24:00', '12:60', '1200', '12', '12:5', 'noon', '', '-1:00', '12:00:60', '2:00 PM']) {
      assert.equal(normalizeCheckTime(bad).ok, false, bad)
    }
  })
  test('refuses non-strings', () => {
    for (const bad of [null, undefined, 14, {}, []]) assert.equal(normalizeCheckTime(bad).ok, false)
  })
})

describe('resolveCreateCheckTime', () => {
  test('absent means the default', () => {
    assert.equal(resolveCreateCheckTime(undefined, '14:00'), '14:00')
    assert.equal(resolveCreateCheckTime(null, '12:00'), '12:00')
    assert.equal(resolveCreateCheckTime('  ', '12:00'), '12:00')
  })
  test('a valid value wins over the default', () => {
    assert.equal(resolveCreateCheckTime('15:30', '14:00'), '15:30')
  })
  test('an invalid value is null, never the default', () => {
    assert.equal(resolveCreateCheckTime('25:00', '14:00'), null)
    assert.equal(resolveCreateCheckTime(1400, '14:00'), null)
  })
})

test('messages name the field', () => {
  assert.match(checkTimeMessage('check_in_time'), /^Check-in time/)
  assert.match(checkTimeMessage('check_out_time'), /^Check-out time/)
})
