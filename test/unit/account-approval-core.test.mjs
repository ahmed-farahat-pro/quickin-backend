// Unit tests for src/lib/local/account-approval-core.ts — a new account is pending
// until an admin accepts it. Offline; run with `npm test`.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { approvalBlock, approvalState } from '../../src/lib/local/account-approval-core.ts'

const status = (approvalRequired, verificationStatus) =>
  approvalState({ approvalRequired, verificationStatus }).approval_status

describe('approvalState', () => {
  test('an account from before the rule is approved, whatever its ID says', () => {
    for (const v of [null, 'unverified', 'pending', 'verified', 'rejected']) {
      assert.equal(status(false, v), 'approved')
    }
    assert.equal(status(undefined, 'pending'), 'approved') // pre-migration database
  })

  test('a new account is pending until its ID is verified', () => {
    for (const v of [null, undefined, 'unverified', 'pending', 'nonsense']) {
      assert.equal(status(true, v), 'pending')
    }
    assert.equal(status(true, 'verified'), 'approved')
    assert.equal(status(true, 'rejected'), 'rejected')
  })
})

describe('approvalBlock', () => {
  test('an approved account is not stopped', () => {
    assert.equal(approvalBlock({ approval_status: 'approved' }), null)
  })

  test('a pending account is refused with its own code', () => {
    const b = approvalBlock({ approval_status: 'pending' })
    assert.equal(b.code, 'account_pending')
    assert.match(b.message, /awaiting approval/)
  })

  test('a rejected one reuses the code shipped apps answer with the re-upload flow', () => {
    assert.equal(approvalBlock({ approval_status: 'rejected' }).code, 'identity_rejected')
  })
})
