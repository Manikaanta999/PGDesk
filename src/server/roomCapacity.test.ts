import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createRoomSchema,
  updateRoomCapacitySchema,
  updateRoomSchema,
  updateSettingsSchema,
} from '../lib/validation.ts';
import { bedLabelForNumber, MAX_ROOM_CAPACITY } from './roomCapacityPolicy.ts';

test('room capacity accepts the supported 1-to-8 range only', () => {
  const roomData = { floorId: 1, roomNumber: '101', roomType: 'DOUBLE', rentPerBed: 1000 };
  for (const capacity of [1, MAX_ROOM_CAPACITY]) {
    assert.equal(updateRoomCapacitySchema.safeParse({ capacity }).success, true);
    assert.equal(createRoomSchema.safeParse({ ...roomData, bedCount: capacity }).success, true);
  }
  for (const capacity of [0, 9, 1.5]) {
    assert.equal(updateRoomCapacitySchema.safeParse({ capacity }).success, false);
    assert.equal(createRoomSchema.safeParse({ ...roomData, bedCount: capacity }).success, false);
  }
});

test('bed labels are sequential and use the Bed N format', () => {
  assert.deepEqual(
    Array.from({ length: 8 }, (_, index) => bedLabelForNumber(index + 1)),
    ['Bed 1', 'Bed 2', 'Bed 3', 'Bed 4', 'Bed 5', 'Bed 6', 'Bed 7', 'Bed 8']
  );
});

test('updateRoomSchema validates room editing attributes including AC toggle', () => {
  assert.equal(
    updateRoomSchema.safeParse({
      roomNumber: '204',
      roomType: 'TRIPLE',
      isAc: false,
      attachedBath: true,
      rentPerBed: 6000,
    }).success,
    true
  );
  assert.equal(
    updateRoomSchema.safeParse({
      roomNumber: '',
      roomType: 'TRIPLE',
      isAc: true,
      attachedBath: true,
      rentPerBed: 6000,
    }).success,
    false
  );
});

test('updateSettingsSchema allows blank address or >=3 char address and lateFeePerDay 0', () => {
  const base = {
    name: 'Sri Sai Hostel',
    brandColor: '#065F46',
    upiId: 'srisai@okaxis',
    upiPayeeName: 'Sri Sai Hostel',
    billingDayDefault: 1,
    dueDaysAfterInvoice: 5,
    lateFeePerDay: 0,
    graceDays: 3,
    noticePeriodDays: 30,
    phone: '9876543210',
    email: 'owner@srisai.in',
  };
  assert.equal(updateSettingsSchema.safeParse({ ...base, address: '' }).success, true);
  assert.equal(updateSettingsSchema.safeParse({ ...base, address: 'AB' }).success, false);
  assert.equal(updateSettingsSchema.safeParse({ ...base, address: 'MGR' }).success, true);
});
