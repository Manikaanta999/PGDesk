import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBedTileAriaLabel,
  formatCompactBedCode,
  formatCompactRupee,
  formatShortOrdinalFloor,
  getBedMapCopy,
  getResidentFirstName,
  matchesRoomOrStudentQuery,
} from './bedMapCopy.ts';

test('getBedMapCopy returns bilingual EN/TE labels without empty strings', () => {
  const en = getBedMapCopy('en');
  const te = getBedMapCopy('te');

  assert.equal(en.sectionTitle, 'Rooms & Beds');
  assert.equal(en.blocksView, 'Blocks');
  assert.equal(en.addShort, '+ Add');
  assert.equal(en.resetFilter, 'Reset filters');
  assert.ok(en.searchPlaceholder.includes('Search'));

  assert.equal(te.sectionTitle, 'గదులు & బెడ్లు');
  assert.equal(te.blocksView, 'బ్లాక్స్');
  assert.equal(te.addShort, '+ చేర్చు');
  assert.ok(te.existingShortcutAction.length > 0);
  assert.ok(Object.values(te).every((v) => typeof v === 'string' && v.trim().length > 0));
});

test('compact formatters keep ordinals, rupees, bed codes and names concise', () => {
  assert.equal(formatShortOrdinalFloor(1, '1st Floor'), '1st');
  assert.equal(formatShortOrdinalFloor(2, 'Second'), '2nd');
  assert.equal(formatShortOrdinalFloor(3, 'Third'), '3rd');
  assert.equal(formatShortOrdinalFloor(4, 'Fourth'), '4th');
  assert.equal(formatShortOrdinalFloor(11, 'Eleventh'), '11th');

  assert.equal(formatCompactRupee(6000), '₹6k');
  assert.equal(formatCompactRupee(7500), '₹7.5k');
  assert.equal(formatCompactRupee(850), '₹850');

  assert.equal(formatCompactBedCode('Bed 1', 0), 'B1');
  assert.equal(formatCompactBedCode('101-A', 0), '101-A');
  assert.equal(formatCompactBedCode('Dorm Bed 12', 3), 'B4');

  assert.equal(getResidentFirstName('karthik reddy'), 'Karthik');
  assert.equal(getResidentFirstName('  ravi '), 'Ravi');
});

test('matchesRoomOrStudentQuery and buildBedTileAriaLabel support room #, resident name, and accessible labels', () => {
  const en = getBedMapCopy('en');

  assert.deepEqual(
    matchesRoomOrStudentQuery({
      query: '304',
      roomNumber: '304',
      bedLabel: 'Bed 1',
      tenantName: null,
    }),
    { roomMatch: true, bedMatch: false }
  );

  assert.deepEqual(
    matchesRoomOrStudentQuery({
      query: 'ravi',
      roomNumber: '101',
      bedLabel: 'Bed 2',
      tenantName: 'Ravi Kumar',
      tenantPhone: '9876543210',
    }),
    { roomMatch: false, bedMatch: true }
  );

  assert.equal(
    buildBedTileAriaLabel({
      roomNumber: '101',
      bedLabel: 'Bed 1',
      status: 'VACANT',
      copy: en,
    }),
    'Room 101, Bed 1, Vacant. Tap to assign student'
  );
  assert.equal(
    buildBedTileAriaLabel({
      roomNumber: '101',
      bedLabel: 'Bed 2',
      status: 'OCCUPIED',
      tenantName: 'Ravi Kumar',
      copy: en,
    }),
    'Room 101, Bed 2, Occupied by Ravi Kumar. Tap to manage resident'
  );
});
