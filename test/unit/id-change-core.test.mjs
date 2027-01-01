// Unit tests for src/lib/local/id-change-core.ts — the rules behind a request to
// change the ID number on a profile.
//
// What these are really guarding: `users.id_document` used to be a plain editable
// field any account could PATCH over, reviewed by nobody. It is now written only by an
// approved request, and this module is what decides which requests are even coherent.
// The two rules worth breaking a build over are that a request must carry a document
// (assertReviewable) and that a rejection must carry a reason (assertRejectionExplained)
// — without either, the review is theatre and the queue may as well not exist.
//
// Offline: no database, no network, no server. Run with `npm test`.
// Note the explicit `.ts` extension — Node 22 strips types, but its ESM resolver
// needs the extension. id-change-core.ts has no relative imports, which is what makes
// it loadable here at all. See README → Testing.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  ID_CHANGE_ACTIONS,
  ID_CHANGE_STATUSES,
  MAX_DOCUMENT_NUMBER_CHARS,
  MAX_ID_CHANGE_IMAGE_CHARS,
  MAX_ID_CHANGE_NOTE_CHARS,
  MAX_ID_CHANGE_REASON_CHARS,
  assertActuallyChanges,
  assertRejectionExplained,
  assertReviewable,
  canRequestIdChange,
  canonicalDocumentNumber,
  idChangeStatusLabel,
  IdChangeError,
  isIdChangeError,
  IdChangeUnavailableError,
  isIdChangeUnavailableError,
  isMissingRelationError,
  normalizeDocumentImage,
  normalizeDocumentNumber,
  normalizeIdChangeAction,
  normalizeIdChangeNote,
  normalizeIdChangeReason,
  normalizeIdChangeStatus,
  statusForIdChangeAction,
} from '../../src/lib/local/id-change-core.ts'

const VALID_NATIONAL_ID = '29801011234567'
const PNG = 'data:image/png;base64,iVBORw0KGgo='

/** Every throw from this module must be an IdChangeError, so routes answer 400 not 500. */
function assertRejects(fn, matching) {
  assert.throws(fn, (err) => {
    assert.equal(isIdChangeError(err), true, `expected an IdChangeError, got ${err?.name}`)
    if (matching) assert.match(err.message, matching)
    return true
  })
}

describe('canonicalDocumentNumber', () => {
  test('upper-cases and strips the spacing people type for readability', () => {
    assert.equal(canonicalDocumentNumber('a123-456 789'), 'A123456789')
    assert.equal(canonicalDocumentNumber('  x 1  '), 'X1')
  })

  test('absent input canonicalises to empty rather than "null" or "undefined"', () => {
    for (const v of [null, undefined, '']) assert.equal(canonicalDocumentNumber(v), '')
  })
})

describe('normalizeDocumentNumber — any nationality', () => {
  test('accepts national IDs of any length and format', () => {
    assert.equal(normalizeDocumentNumber('298 0101 1234567'), '29801011234567') // Egypt
    assert.equal(normalizeDocumentNumber('1012345678'), '1012345678') // Saudi Arabia
    assert.equal(normalizeDocumentNumber('784-1990-1234567-1'), '784199012345671') // UAE
    assert.equal(normalizeDocumentNumber('12345678z'), '12345678Z') // Spain
    assert.equal(normalizeDocumentNumber('12 A/345.6'), '12A/345.6')
    assert.equal(normalizeDocumentNumber('A1'), 'A1')
  })

  test('folds Arabic-Indic digits, so one number is stored one way', () => {
    assert.equal(normalizeDocumentNumber('٢٩٨٠١٠١١٢٣٤٥٦٧'), '29801011234567')
  })

  test('refuses only an empty or absurdly long number', () => {
    for (const v of ['', '   ', '--', null, undefined]) {
      assertRejects(() => normalizeDocumentNumber(v), /enter the number/)
    }
    const max = 'A'.repeat(MAX_DOCUMENT_NUMBER_CHARS)
    assert.equal(normalizeDocumentNumber(max), max)
    assertRejects(() => normalizeDocumentNumber(max + 'A'), /at most/)
  })
})

describe('assertActuallyChanges', () => {
  test('refuses a request for the value already on file', () => {
    assertRejects(() => assertActuallyChanges(VALID_NATIONAL_ID, VALID_NATIONAL_ID), /already/)
  })

  test('compares canonically — reformatting the same number is not a change', () => {
    assertRejects(() => assertActuallyChanges('a123-456', 'A123 456'), /already/)
  })

  test('allows a real change, and allows any value when nothing is on file', () => {
    assert.doesNotThrow(() => assertActuallyChanges(VALID_NATIONAL_ID, '29801011234568'))
    assert.doesNotThrow(() => assertActuallyChanges(null, VALID_NATIONAL_ID))
    assert.doesNotThrow(() => assertActuallyChanges('', VALID_NATIONAL_ID))
  })
})

describe('assertReviewable — the rule that keeps the queue honest', () => {
  test('refuses a request with no document to check the number against', () => {
    for (const v of [null, undefined, '']) {
      assertRejects(() => assertReviewable(v), /photo of the front/)
    }
  })

  test('accepts one that carries a front image', () => {
    assert.doesNotThrow(() => assertReviewable(PNG))
  })
})

describe('normalizeDocumentImage', () => {
  test('passes through a data URL and an https URL unchanged', () => {
    assert.equal(normalizeDocumentImage(PNG, 'Front'), PNG)
    assert.equal(normalizeDocumentImage('https://cdn.example/x.jpg', 'Front'), 'https://cdn.example/x.jpg')
  })

  test('wraps the bare base64 body the mobile pickers produce', () => {
    assert.equal(normalizeDocumentImage('iVBORw0KGgo=', 'Front'), 'data:image/jpeg;base64,iVBORw0KGgo=')
  })

  test('strips the newlines a wrapped base64 body carries', () => {
    assert.equal(normalizeDocumentImage('iVBO\nRw0K\nGgo=', 'Front'), 'data:image/jpeg;base64,iVBORw0KGgo=')
  })

  test('absent input is null, not an error — the back is optional', () => {
    for (const v of [null, undefined, '', '   ', 42]) {
      assert.equal(normalizeDocumentImage(v, 'Back'), null)
    }
  })

  test('refuses one too large for the column, naming the slot', () => {
    const huge = `data:image/png;base64,${'A'.repeat(MAX_ID_CHANGE_IMAGE_CHARS)}`
    assertRejects(() => normalizeDocumentImage(huge, 'The front of your document'), /front of your document is too large/)
  })
})

describe('reason and note text', () => {
  test('trims, and empty becomes null so the column stays honest', () => {
    assert.equal(normalizeIdChangeReason('  fixed a typo '), 'fixed a typo')
    for (const v of ['', '   ', null, undefined, 7]) {
      assert.equal(normalizeIdChangeReason(v), null)
      assert.equal(normalizeIdChangeNote(v), null)
    }
  })

  test('enforces its own ceiling on each', () => {
    assertRejects(() => normalizeIdChangeReason('x'.repeat(MAX_ID_CHANGE_REASON_CHARS + 1)), /under/)
    assertRejects(() => normalizeIdChangeNote('x'.repeat(MAX_ID_CHANGE_NOTE_CHARS + 1)), /under/)
    assert.equal(normalizeIdChangeReason('x'.repeat(MAX_ID_CHANGE_REASON_CHARS)).length, MAX_ID_CHANGE_REASON_CHARS)
  })
})

describe('statuses and actions', () => {
  test('the catalogs are what the schema and the UI assume', () => {
    assert.deepEqual([...ID_CHANGE_STATUSES], ['pending', 'approved', 'rejected'])
    assert.deepEqual([...ID_CHANGE_ACTIONS], ['approve', 'reject'])
  })

  test('an unknown stored status reads as pending — the state that offers nothing', () => {
    assert.equal(normalizeIdChangeStatus('approved'), 'approved')
    assert.equal(normalizeIdChangeStatus('APPROVED'), 'approved')
    for (const v of ['nonsense', '', null, undefined]) {
      assert.equal(normalizeIdChangeStatus(v), 'pending')
    }
  })

  test('an unknown ACTION throws instead of defaulting — there is no safe default decision', () => {
    assert.equal(normalizeIdChangeAction('APPROVE'), 'approve')
    for (const v of ['pending', 'delete', '', null, undefined]) {
      assertRejects(() => normalizeIdChangeAction(v), /action must be one of/)
    }
  })

  test('a decision maps to the status it lands the row in', () => {
    assert.equal(statusForIdChangeAction('approve'), 'approved')
    assert.equal(statusForIdChangeAction('reject'), 'rejected')
  })

  test('every status has a label', () => {
    for (const s of ID_CHANGE_STATUSES) {
      assert.equal(typeof idChangeStatusLabel(s), 'string')
      assert.ok(idChangeStatusLabel(s).length > 0)
    }
  })
})

describe('assertRejectionExplained', () => {
  test('a rejection without a reason is refused — the user would have nothing to act on', () => {
    assertRejects(() => assertRejectionExplained('reject', null), /why the request is being rejected/)
  })

  test('a rejection with a reason, and any approval, pass', () => {
    assert.doesNotThrow(() => assertRejectionExplained('reject', 'The photo was too blurry to read.'))
    assert.doesNotThrow(() => assertRejectionExplained('approve', null))
  })
})

describe('canRequestIdChange', () => {
  test('only a waiting request blocks a new one', () => {
    assert.equal(canRequestIdChange('pending'), false)
  })

  test('a decided request does not — a rejection has to be fixable', () => {
    assert.equal(canRequestIdChange('rejected'), true)
    assert.equal(canRequestIdChange('approved'), true)
  })

  test('having never filed one allows it', () => {
    assert.equal(canRequestIdChange(null), true)
    assert.equal(canRequestIdChange(undefined), true)
    assert.equal(canRequestIdChange(''), true)
  })
})

describe('isMissingRelationError', () => {
  test('recognises the two Postgres codes that mean "not on this database"', () => {
    // 42P01 undefined_table is the real-world one: id_change_requests ships with a
    // migration that is run by hand, so the code can be live before the table is.
    assert.equal(isMissingRelationError({ code: '42P01' }), true)
    assert.equal(isMissingRelationError({ code: '42703' }), true)
  })

  test('every other failure keeps travelling — a fault must not read as un-migrated', () => {
    // 23505 is the one-open-request-per-user index, 42601 a syntax error, 08006 a
    // dropped connection. Swallowing any of these would hide a real bug behind a
    // "temporarily unavailable" that never becomes available.
    for (const code of ['23505', '42601', '08006', '23503', undefined]) {
      assert.equal(isMissingRelationError({ code }), false, `code ${code} must not count`)
    }
    assert.equal(isMissingRelationError(new Error('boom')), false)
    assert.equal(isMissingRelationError(null), false)
    assert.equal(isMissingRelationError('42P01'), false)
  })
})

describe('IdChangeUnavailableError', () => {
  test('is told apart from a validation error, so the route can answer 503 not 400', () => {
    const unavailable = new IdChangeUnavailableError()
    assert.equal(isIdChangeUnavailableError(unavailable), true)
    assert.equal(isIdChangeError(unavailable), false)
    assert.equal(isIdChangeUnavailableError(new IdChangeError('nope')), false)
  })

  test('says the queue is unavailable, not that the request was wrong', () => {
    // The whole point: "Could not submit your request" sent people back to re-type a
    // number that was never the problem. The default message has to point elsewhere.
    assert.match(new IdChangeUnavailableError().message, /unavailable/i)
    assert.match(new IdChangeUnavailableError().message, /try again later/i)
  })
})
