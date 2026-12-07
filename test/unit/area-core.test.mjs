// Unit tests for src/lib/local/area-core.ts — the "Other" answer to Add Listing's
// area question, and how typed areas reach the explore rail.
//
// Offline: no database, no network, no server. Run with `npm test`.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeAreaName,
  areaKey,
  checkAreaName,
  matchCuratedRegion,
  resolveAreaInput,
  summarizeTypedAreas,
  isOtherRegion,
  MAX_AREA_NAME,
} from '../../src/lib/local/area-core.ts'
import { REGION_VALUES } from '../../src/lib/local/resort-core.ts'

const curated = REGION_VALUES

describe('normalizeAreaName', () => {
  test('trims, collapses whitespace, strips invisibles, keeps the host’s case', () => {
    assert.equal(normalizeAreaName('  Siwa​   Oasis '), 'Siwa Oasis')
  })
  test('blank and non-strings are null', () => {
    assert.equal(normalizeAreaName('   '), null)
    assert.equal(normalizeAreaName('​'), null)
    assert.equal(normalizeAreaName(42), null)
  })
  test('caps the length', () => {
    assert.equal(normalizeAreaName('a'.repeat(200)).length, MAX_AREA_NAME)
  })
})

describe('areaKey', () => {
  test('case, spaces, punctuation and accents do not split an area', () => {
    assert.equal(areaKey('Siwa'), areaKey(' SIWA. '))
    assert.equal(areaKey('Marsa  Alam'), areaKey('marsa-alam'))
    assert.equal(areaKey('Fayoúm'), areaKey('fayoum'))
  })
  test('keeps Arabic letters and folds common spelling variants', () => {
    assert.notEqual(areaKey('سيوة'), '')
    assert.equal(areaKey('سيوة'), areaKey('سيوه'))
    assert.equal(areaKey('أسوان'), areaKey('اسوان'))
    assert.equal(areaKey('مرسى'), areaKey('مرسي'))
  })
  test('symbols only is no key', () => {
    assert.equal(areaKey('@@@'), '')
  })
})

describe('checkAreaName', () => {
  test('accepts real names in any script', () => {
    for (const n of ['Siwa', 'Marsa Alam', 'سيوة', 'Wadi El Rayan (Fayoum)']) assert.equal(checkAreaName(n), null, n)
  })
  test('required, letters, tooShort, in that order', () => {
    assert.deepEqual(checkAreaName(''), { code: 'required' })
    assert.deepEqual(checkAreaName('12345'), { code: 'letters' })
    assert.deepEqual(checkAreaName('@@@@'), { code: 'letters' })
    assert.deepEqual(checkAreaName('A5'), { code: 'tooShort' })
  })
  test('"Other" itself is reserved for the catch-all entry', () => {
    assert.deepEqual(checkAreaName('other'), { code: 'reserved' })
    assert.deepEqual(checkAreaName('أخرى'), { code: 'reserved' })
  })
})

describe('matchCuratedRegion', () => {
  test('any spelling of a curated region is that region', () => {
    assert.equal(matchCuratedRegion('north coast', curated), 'North Coast')
    assert.equal(matchCuratedRegion('NORTH-COAST', curated), 'North Coast')
    assert.equal(matchCuratedRegion(' dahab ', curated), 'Dahab')
  })
  test('a new place is not curated', () => {
    assert.equal(matchCuratedRegion('Siwa', curated), null)
  })
})

describe('resolveAreaInput', () => {
  test('curated wins over everything', () => {
    assert.deepEqual(resolveAreaInput('el gouna', { curated }), { ok: true, region: 'El Gouna', typed: false })
  })
  test('a new typed area is stored as cleaned', () => {
    assert.deepEqual(resolveAreaInput('  Siwa  ', { curated }), { ok: true, region: 'Siwa', typed: true })
  })
  test('folds onto the spelling already stored', () => {
    assert.deepEqual(resolveAreaInput('siwa', { curated, existing: ['Siwa'] }), { ok: true, region: 'Siwa', typed: true })
  })
  test('a merged name is redirected, chains followed, to a curated target too', () => {
    const merges = new Map([['sewa', 'Siwa'], ['north-cost', 'North Coast']])
    assert.deepEqual(resolveAreaInput('Sewa', { curated, merges, existing: ['Siwa'] }), { ok: true, region: 'Siwa', typed: true })
    assert.deepEqual(resolveAreaInput('north cost', { curated, merges }), { ok: true, region: 'North Coast', typed: false })
    const chain = new Map([['a-a', 'Bb Bb'], ['bb-bb', 'Cc Cc']])
    assert.deepEqual(resolveAreaInput('A A', { curated, merges: chain }), { ok: true, region: 'Cc Cc', typed: true })
  })
  test('a merge cycle terminates', () => {
    const loop = new Map([['aa', 'Bb'], ['bb', 'Aa']])
    const r = resolveAreaInput('Aa', { curated, merges: loop })
    assert.equal(r.ok, true)
  })
  test('refuses junk with a code', () => {
    assert.deepEqual(resolveAreaInput('!!!', { curated }), { ok: false, problem: { code: 'letters' } })
    assert.deepEqual(resolveAreaInput('Other', { curated }), { ok: false, problem: { code: 'reserved' } })
  })
})

describe('summarizeTypedAreas', () => {
  const rows = [
    { region: 'North Coast', count: 9 },
    { region: 'Siwa', count: 3 },
    { region: 'siwa', count: 1 },
    { region: 'Fayoum', count: '2' },
    { region: 'Sewa', count: 1 },
  ]
  test('curated regions are ignored; spellings group by key; biggest spelling names it', () => {
    const { visible } = summarizeTypedAreas(rows, curated, new Set())
    assert.deepEqual(visible.map((a) => [a.name, a.count]), [['Siwa', 4], ['Fayoum', 2], ['Sewa', 1]])
    assert.deepEqual(visible[0].spellings, ['Siwa', 'siwa'])
  })
  test('a hidden key leaves the rail and is reported as hidden', () => {
    const { visible, hidden } = summarizeTypedAreas(rows, curated, new Set(['sewa']))
    assert.ok(!visible.some((a) => a.key === 'sewa'))
    assert.deepEqual(hidden.map((a) => a.name), ['Sewa'])
  })
})

describe('isOtherRegion', () => {
  test('slug, name and Arabic name all mean the catch-all', () => {
    for (const v of ['other', 'Other', 'أخرى']) assert.equal(isOtherRegion(v), true, v)
    assert.equal(isOtherRegion('Siwa'), false)
    assert.equal(isOtherRegion(undefined), false)
  })
})
