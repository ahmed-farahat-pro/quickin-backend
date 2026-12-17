// Unit tests for src/lib/local/listing-room-policy.ts — the rule a private-room
// listing ('Room') clears on create and on edit: it must say whether its
// bathroom is private or shared, and no other type may carry either tag.
//
// Byte-identical to the web repo's copy of the module under test — see
// scripts/check-listing-room-policy-parity.mjs.
//
// Offline: no database, no network. Run with `npm test`.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  ROOM_PROPERTY_TYPE,
  PRIVATE_BATHROOM,
  SHARED_BATHROOM,
  ROOM_BATHROOM_TAGS,
  isRoomPropertyType,
  isRoomBathroomTag,
  roomBathroomOf,
  roomBathroomTag,
  withRoomBathroom,
  normalizeRoomAmenities,
  checkRoomListing,
  roomProblemMessage,
  validateRoomListing,
} from '../../src/lib/local/listing-room-policy.ts'
import { checkListingCapacity } from '../../src/lib/local/listing-capacity-policy.ts'

describe('what counts as a room', () => {
  test('the stored type is the English word Room, matched in any casing', () => {
    assert.equal(ROOM_PROPERTY_TYPE, 'Room')
    for (const v of ['Room', 'room', ' ROOM ']) assert.equal(isRoomPropertyType(v), true, v)
    for (const v of ['Apartment', 'Studio', 'Rooms', '', null, undefined]) assert.equal(isRoomPropertyType(v), false, String(v))
  })

  test('a room has exactly one bedroom (capacity table)', () => {
    assert.equal(checkListingCapacity('bedrooms', 1, 'Room'), null)
    assert.equal(checkListingCapacity('bedrooms', 2, 'Room')?.code, 'tooMany')
  })
})

describe('the bathroom tags', () => {
  test('two tags, private first', () => {
    assert.deepEqual([...ROOM_BATHROOM_TAGS], [PRIVATE_BATHROOM, SHARED_BATHROOM])
    assert.equal(roomBathroomTag('private'), 'Private bathroom')
    assert.equal(roomBathroomTag('shared'), 'Shared bathroom')
    assert.equal(isRoomBathroomTag('private  BATHROOM'), true)
    assert.equal(isRoomBathroomTag('Wifi'), false)
  })

  test('roomBathroomOf reads one answer; none or both is no answer', () => {
    assert.equal(roomBathroomOf(['Wifi', 'Private bathroom']), 'private')
    assert.equal(roomBathroomOf(['shared bathroom']), 'shared')
    assert.equal(roomBathroomOf(['Wifi']), null)
    assert.equal(roomBathroomOf([PRIVATE_BATHROOM, SHARED_BATHROOM]), null)
    assert.equal(roomBathroomOf('Private bathroom'), null)
    assert.equal(roomBathroomOf(undefined), null)
  })

  test('withRoomBathroom replaces the tag and keeps every other amenity in order', () => {
    assert.deepEqual(withRoomBathroom(['Wifi', 'Shared bathroom', 'Pool'], 'private'), ['Wifi', 'Pool', 'Private bathroom'])
    assert.deepEqual(withRoomBathroom(['Wifi', 'private bathroom'], null), ['Wifi'])
  })
})

describe('checkRoomListing', () => {
  test('a room must answer the bathroom question', () => {
    assert.equal(checkRoomListing('Room', ['Wifi'])?.code, 'bathroomRequired')
    assert.equal(checkRoomListing('Room', [])?.code, 'bathroomRequired')
    assert.equal(checkRoomListing('Room', undefined)?.code, 'bathroomRequired')
    assert.equal(checkRoomListing('Room', ['Private bathroom']), null)
    assert.equal(checkRoomListing('room', ['shared bathroom']), null)
  })

  test('a room cannot be both private and shared', () => {
    assert.equal(checkRoomListing('Room', [PRIVATE_BATHROOM, SHARED_BATHROOM])?.code, 'bathroomConflict')
  })

  test('any other type always passes', () => {
    assert.equal(checkRoomListing('Apartment', []), null)
    assert.equal(checkRoomListing('Villa', [PRIVATE_BATHROOM, SHARED_BATHROOM]), null)
    assert.equal(checkRoomListing(undefined, undefined), null)
  })

  test('messages', () => {
    assert.equal(roomProblemMessage({ code: 'bathroomRequired' }), 'For a room, please say whether the bathroom is private or shared')
    assert.match(validateRoomListing('Room', [PRIVATE_BATHROOM, SHARED_BATHROOM]), /choose one/)
    assert.equal(validateRoomListing('Room', [SHARED_BATHROOM]), null)
  })
})

describe('normalizeRoomAmenities — what gets stored', () => {
  test('a room keeps its tag in canonical spelling', () => {
    assert.deepEqual(normalizeRoomAmenities('Room', ['Wifi', 'private BATHROOM']), ['Wifi', 'Private bathroom'])
  })

  test('switching a room to another type drops the tag', () => {
    assert.deepEqual(normalizeRoomAmenities('Apartment', ['Wifi', 'Shared bathroom']), ['Wifi'])
  })

  test('a room with no clear answer is left as it is (check refuses it first)', () => {
    assert.deepEqual(normalizeRoomAmenities('Room', ['Wifi']), ['Wifi'])
  })
})
