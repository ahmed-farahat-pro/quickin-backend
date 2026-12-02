// Unit tests for src/lib/local/profile-completion-core.ts — which mandatory
// profile fields an account still owes, and what an incomplete profile may not do.
//
// Offline: no database, no network, no server. Run with `npm test`.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  PROFILE_INCOMPLETE_CODE,
  PROFILE_INCOMPLETE_MESSAGE,
  fieldsToCollect,
  profileActionBlock,
  profileCompletion,
  visibilityChangeIsGated,
} from '../../src/lib/local/profile-completion-core.ts'

const complete = {
  fullName: 'Mona Adel',
  phone: '01012345678',
  verificationStatus: 'pending',
  isHost: false,
  hasPayout: false,
}
const state = (over = {}) => profileCompletion({ ...complete, ...over })

describe('profileCompletion', () => {
  test('a guest with name, phone and a document on file is complete', () => {
    assert.deepEqual(state(), { profile_complete: true, profile_missing: [] })
  })

  test('a legacy account with nothing on file owes name, phone and ID', () => {
    const s = state({ fullName: null, phone: null, verificationStatus: 'unverified' })
    assert.equal(s.profile_complete, false)
    assert.deepEqual(s.profile_missing, ['full_name', 'phone', 'id_document'])
  })

  test('blank strings count as missing', () => {
    assert.deepEqual(state({ fullName: '   ', phone: ' ' }).profile_missing, ['full_name', 'phone'])
  })

  test('pending, verified and rejected documents all count as on file', () => {
    for (const verificationStatus of ['pending', 'verified', 'rejected']) {
      assert.equal(state({ verificationStatus }).profile_complete, true, verificationStatus)
    }
  })

  test('an unknown or absent status means no document', () => {
    assert.deepEqual(state({ verificationStatus: 'weird' }).profile_missing, ['id_document'])
    assert.deepEqual(state({ verificationStatus: null }).profile_missing, ['id_document'])
  })

  test('an approved host without a payout method owes one', () => {
    assert.deepEqual(state({ isHost: true }).profile_missing, ['payout'])
    assert.equal(state({ isHost: true, hasPayout: true }).profile_complete, true)
  })

  test('a guest never owes a payout method', () => {
    assert.equal(state({ isHost: false, hasPayout: false }).profile_complete, true)
  })

  test('only a literal true makes someone a host', () => {
    assert.equal(state({ isHost: 'true' }).profile_complete, true)
  })
})

describe('profileActionBlock', () => {
  test('a complete profile is never blocked', () => {
    for (const action of ['book', 'create_listing', 'publish_listing', 'comment', 'host_apply']) {
      assert.equal(profileActionBlock(state(), action), null, action)
    }
  })

  test('an incomplete profile is refused with the code, message and missing list', () => {
    const block = profileActionBlock(state({ phone: null }), 'book')
    assert.equal(block.code, PROFILE_INCOMPLETE_CODE)
    assert.equal(block.code, 'profile_incomplete')
    assert.equal(block.message, PROFILE_INCOMPLETE_MESSAGE)
    assert.deepEqual(block.missing, ['phone'])
  })

  test('the message is the one product asked for', () => {
    assert.match(PROFILE_INCOMPLETE_MESSAGE, /^Please complete your profile information to continue using the application\./)
  })
})

describe('visibilityChangeIsGated', () => {
  test('republishing is gated, unpublishing never is', () => {
    assert.equal(visibilityChangeIsGated(true), true)
    assert.equal(visibilityChangeIsGated(false), false)
  })
})

describe('fieldsToCollect', () => {
  test('collects exactly what is missing, in form order', () => {
    const s = state({ isHost: true, phone: null, fullName: '' })
    assert.deepEqual(fieldsToCollect(s), ['full_name', 'phone', 'payout'])
  })

  test('nothing to collect on a complete profile', () => {
    assert.deepEqual(fieldsToCollect(state()), [])
  })
})
