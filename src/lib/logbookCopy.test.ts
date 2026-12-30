import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPaymentStatusChange,
  findNextFreeBed,
  getLogbookCopy,
  groupBedsForPicker,
  incrementRoomNumber,
  inferPaymentStatus,
  resolveSetupBedRent,
  type SetupBedInfo,
} from './logbookCopy.ts';

test('getLogbookCopy removes technical jargon and preserves exact Safe mode banner', () => {
  const en = getLogbookCopy('en');
  assert.equal(en.safeModeBanner, 'Safe mode: No bills or WhatsApp messages will go out until you click Finish.');
  assert.equal(en.pendingBalanceLabel, 'Pending balance (₹)');
  assert.equal(en.pastPaymentsTitle, 'Past payments');
  assert.equal(en.moreDetailsShow, '+ More details');
  assert.equal(en.advancedToggle, 'Advanced');
  assert.equal(en.finishButton, 'Finish');
  assert.equal(en.assignedProgress(2, 17), '2 / 17 beds assigned');

  const te = getLogbookCopy('te');
  assert.ok(te.safeModeBanner.includes('పూర్తి చేయి'));
  assert.ok(te.pendingBalanceLabel.includes('బాకీ'));
  assert.ok(te.bedPickerTitle.length > 0);
});

test('applyPaymentStatusChange maps Paid, Pending, and Partial cleanly with due-date safety', () => {
  const pending = applyPaymentStatusChange({
    nextStatus: 'PENDING',
    monthlyRent: 6000,
    currentBalance: 0,
    currentDueDate: '',
    todayIso: '2026-12-30',
  });
  assert.deepEqual(pending, {
    paymentStatus: 'PENDING',
    openingBalance: 6000,
    dueDate: '2026-12-30',
  });

  const partial = applyPaymentStatusChange({
    nextStatus: 'PARTIAL',
    monthlyRent: 6000,
    currentBalance: 6000,
    currentDueDate: '2026-12-30',
    todayIso: '2026-12-30',
  });
  assert.deepEqual(partial, {
    paymentStatus: 'PARTIAL',
    openingBalance: '',
    dueDate: '2026-12-30',
  });

  const paid = applyPaymentStatusChange({
    nextStatus: 'PAID',
    monthlyRent: 6000,
    currentBalance: 2500,
    currentDueDate: '2026-12-30',
    todayIso: '2026-12-30',
  });
  assert.deepEqual(paid, {
    paymentStatus: 'PAID',
    openingBalance: 0,
    dueDate: '2026-12-30',
  });

  assert.equal(inferPaymentStatus(6000, 0), 'PAID');
  assert.equal(inferPaymentStatus(6000, 6000), 'PENDING');
  assert.equal(inferPaymentStatus(6000, 2000), 'PARTIAL');
});

test('groupBedsForPicker, findNextFreeBed, resolveSetupBedRent & incrementRoomNumber work cleanly', () => {
  const beds: SetupBedInfo[] = [
    { id: 1, floorNumber: 1, floorName: '1st Floor', roomNumber: '102', roomType: 'DORM', isAc: false, rentPerBed: 6000, bedLabel: 'Bed 1', status: 'VACANT' },
    { id: 2, floorNumber: 1, floorName: '1st Floor', roomNumber: '101', roomType: 'DOUBLE', isAc: true, rentPerBed: 7500, bedLabel: 'Bed 2', status: 'VACANT' },
    { id: 3, floorNumber: 1, floorName: '1st Floor', roomNumber: '101', roomType: 'DOUBLE', isAc: true, rentPerBed: 7500, bedLabel: 'Bed 1', status: 'OCCUPIED' },
    { id: 4, floorNumber: 2, floorName: '2nd Floor', roomNumber: '201', roomType: 'SINGLE', isAc: true, rentPerBed: 9000, monthlyRentOverride: 9500, bedLabel: 'Bed 1', status: 'VACANT' },
  ];

  const grouped = groupBedsForPicker(beds, new Set([2]));
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].rooms[0].roomNumber, '101');
  assert.equal(grouped[0].rooms[0].freeCount, 0); // Bed 1 occupied, Bed 2 already taken in draft
  assert.equal(grouped[0].rooms[1].freeCount, 1);

  const next = findNextFreeBed(beds, new Set([2]));
  assert.equal(next?.id, 1);
  assert.equal(resolveSetupBedRent(beds[1]), 7500);
  assert.equal(resolveSetupBedRent(beds[3]), 9500);

  assert.equal(incrementRoomNumber('101'), '102');
  assert.equal(incrementRoomNumber('G-04'), 'G-05');
  assert.equal(incrementRoomNumber(''), '101');
});
