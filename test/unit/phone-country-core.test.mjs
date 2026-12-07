// Backend copy: src/lib/local/phone-country-core.ts is byte-identical to the web's
// (check-phone-country-core-parity.mjs); here it reads the country of a phone
// /ops masks — guest_phone_country, identity.phone_country.
//
// Unit tests for src/lib/local/phone-country-core.ts — the country picker in
// front of the phone field on sign-up (Guest and Host), Google "Complete your
// account" and the host application.
//
// The picker must never change what gets stored: whatever it hands the form has
// to normalize, through phone-core, to the same value a fully typed number would.
//
// Offline: no database, no network, no server. Run with `npm test`.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_COUNTRY,
  DIAL_COUNTRIES,
  countryByIso,
  countryForPhone,
  flagEmoji,
  joinPhone,
  matchDialPrefix,
  searchCountries,
  splitPhone,
} from '../../src/lib/local/phone-country-core.ts'
import { normalizePhone } from '../../src/lib/local/phone-core.ts'

describe('the country list', () => {
  test('covers the world, once per country', () => {
    assert.ok(DIAL_COUNTRIES.length >= 230, `only ${DIAL_COUNTRIES.length} countries`)
    const isos = DIAL_COUNTRIES.map((c) => c.iso)
    assert.equal(new Set(isos).size, isos.length, 'duplicate ISO code')
    for (const c of DIAL_COUNTRIES) {
      assert.match(c.iso, /^[A-Z]{2}$/)
      assert.match(c.dial, /^[1-9]\d{0,3}$/)
    }
  })

  test('Egypt is the default and is +20', () => {
    assert.equal(DEFAULT_COUNTRY, 'EG')
    assert.equal(countryByIso('eg')?.dial, '20')
  })

  test('the neighbours a host is most likely to be from', () => {
    const want = { SA: '966', AE: '971', KW: '965', QA: '974', JO: '962', LB: '961', MA: '212', GB: '44', US: '1', FR: '33' }
    for (const [iso, dial] of Object.entries(want)) assert.equal(countryByIso(iso)?.dial, dial, iso)
  })

  test('flag emoji', () => {
    assert.equal(flagEmoji('EG'), '🇪🇬')
    assert.equal(flagEmoji('gb'), '🇬🇧')
  })
})

describe('joinPhone — what the form submits', () => {
  test('an Egyptian mobile stores exactly as before, with or without the trunk 0', () => {
    for (const national of ['1012345678', '01012345678', '10 1234 5678', '١٠١٢٣٤٥٦٧٨']) {
      const joined = joinPhone('EG', national)
      assert.equal(normalizePhone(joined), '01012345678', `${national} → ${joined}`)
    }
  })

  test('a number abroad keeps its country code', () => {
    assert.equal(joinPhone('SA', '0501234567'), '+966 501234567')
    assert.equal(normalizePhone(joinPhone('SA', '0501234567')), '+966501234567')
    assert.equal(normalizePhone(joinPhone('GB', '07700 900123')), '+447700900123')
  })

  test('Italy keeps its leading 0', () => {
    assert.equal(joinPhone('IT', '06 1234 5678'), '+39 0612345678')
  })

  test('an empty number is empty, so required still bites', () => {
    assert.equal(joinPhone('EG', ''), '')
    assert.equal(joinPhone('EG', '  - '), '')
  })
})

describe('splitPhone — reading a stored or pasted value back', () => {
  test('empty → default country', () => {
    assert.deepEqual(splitPhone(''), { iso: 'EG', national: '' })
    assert.deepEqual(splitPhone(null, 'SA'), { iso: 'SA', national: '' })
  })

  test('the local Egyptian form phone-core stores', () => {
    assert.deepEqual(splitPhone('01012345678'), { iso: 'EG', national: '01012345678' })
  })

  test('E.164 and 00-prefixed numbers find their country', () => {
    assert.deepEqual(splitPhone('+966501234567'), { iso: 'SA', national: '501234567' })
    assert.deepEqual(splitPhone('00971 50 123 4567'), { iso: 'AE', national: '501234567' })
    assert.deepEqual(splitPhone('+447700900123'), { iso: 'GB', national: '7700900123' })
  })

  test('shared codes: the selected country wins, otherwise the main one', () => {
    assert.equal(splitPhone('+14165550100').iso, 'US')
    assert.equal(splitPhone('+14165550100', 'CA').iso, 'CA')
    assert.equal(splitPhone('+12685551234').iso, 'AG') // NANP area code
  })

  test('round trip', () => {
    for (const v of ['+966501234567', '+447700900123', '+12025550100']) {
      const { iso, national } = splitPhone(v)
      assert.equal(normalizePhone(joinPhone(iso, national)), v)
    }
  })

  test('matchDialPrefix prefers the longest code', () => {
    assert.equal(matchDialPrefix('212612345678')?.country.iso, 'MA')
    assert.equal(matchDialPrefix('201012345678')?.country.iso, 'EG')
  })
})

describe('searchCountries', () => {
  const list = [
    { iso: 'EG', dial: '20', name: 'مصر', englishName: 'Egypt' },
    { iso: 'AE', dial: '971', name: 'الإمارات العربية المتحدة', englishName: 'United Arab Emirates' },
    { iso: 'GB', dial: '44', name: 'المملكة المتحدة', englishName: 'United Kingdom' },
    { iso: 'US', dial: '1', name: 'الولايات المتحدة', englishName: 'United States' },
    { iso: 'CI', dial: '225', name: 'ساحل العاج', englishName: "Côte d'Ivoire" },
    { iso: 'SA', dial: '966', name: 'المملكة العربية السعودية', englishName: 'Saudi Arabia' },
  ]
  const isos = (q) => searchCountries(list, q).map((c) => c.iso)

  test('empty query returns everything', () => assert.equal(isos('').length, list.length))
  test('by English name, case-insensitive', () => assert.deepEqual(isos('egy'), ['EG']))
  test('by localized name, ignoring hamza', () => assert.deepEqual(isos('الامارات'), ['AE']))
  test('accent-free', () => assert.deepEqual(isos('cote'), ['CI']))
  test('word starts', () => assert.deepEqual(isos('arab').sort(), ['AE', 'SA']))
  test('prefix matches rank first', () => assert.deepEqual(isos('united'), ['AE', 'GB', 'US']))
  test('by dialing code, with or without +', () => {
    assert.deepEqual(isos('+966'), ['SA'])
    assert.deepEqual(isos('97'), ['AE'])
  })
  test('by ISO code', () => assert.deepEqual(isos('gb')[0], 'GB'))
  test('no match → empty', () => assert.deepEqual(isos('zzzz'), []))
})

describe('countryForPhone — the flag beside a number we show', () => {
  const iso = (v) => countryForPhone(v)?.iso ?? null

  test('an Egyptian number in the stored local form is Egypt', () => {
    assert.equal(iso('01012345678'), 'EG')
    assert.equal(iso('0223456789'), 'EG') // Cairo landline
    assert.equal(iso('010 1234 5678'), 'EG')
  })

  test('international forms read the dialing code, + or 00', () => {
    assert.equal(iso('+201012345678'), 'EG')
    assert.equal(iso('00201012345678'), 'EG')
    assert.equal(iso('+20 100 123 4567'), 'EG')
    assert.equal(iso('+966501234567'), 'SA')
    assert.equal(iso('+971501234567'), 'AE')
    assert.equal(iso('+447911123456'), 'GB')
    assert.equal(iso('+33612345678'), 'FR')
    assert.equal(iso('+4915112345678'), 'DE')
  })

  test('the longest code wins', () => {
    assert.equal(iso('+212612345678'), 'MA') // not +2x
    assert.equal(iso('+218912345678'), 'LY')
    assert.equal(iso('+35312345678'), 'IE') // 353, not 35x
  })

  test('a shared code is read as its primary country', () => {
    assert.equal(iso('+12125551234'), 'US') // +1, no Caribbean area code
    assert.equal(iso('+14165551234'), 'US') // Toronto: the number cannot say Canada
    assert.equal(iso('+12685551234'), 'AG') // +1 268 is Antigua
    assert.equal(iso('+79161234567'), 'RU')
  })

  test('Arabic-Indic digits are digits', () => {
    assert.equal(iso('٠١٠١٢٣٤٥٦٧٨'), 'EG')
    assert.equal(iso('+٩٦٦٥٠١٢٣٤٥٦٧'), 'SA')
  })

  test('unknown or unreadable → null, so the number is shown alone', () => {
    for (const v of [null, undefined, '', '   ', '+', '+20', '1012345678', 'asdf', '+999123456789']) {
      assert.equal(countryForPhone(v), null, String(v))
    }
  })

  test('a masked number never guesses from the digits it still shows', () => {
    // "+••••••••5678" would otherwise read "56" as Chile.
    assert.equal(countryForPhone('+••••••••5678'), null)
    assert.equal(countryForPhone('•••••••5678'), null)
    assert.equal(countryForPhone('0••••••5678'), null)
  })

  test('agrees with what normalizePhone stores', () => {
    for (const [typed, want] of [
      ['+20 10 1234 5678', 'EG'],
      ['0020 10 1234 5678', 'EG'],
      ['+966 50 123 4567', 'SA'],
      ['+44 7911 123456', 'GB'],
    ]) {
      assert.equal(iso(normalizePhone(typed)), want, typed)
    }
  })
})
