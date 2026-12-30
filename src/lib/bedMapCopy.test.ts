import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatCompactBedCode,
  formatCompactRupee,
  formatShortOrdinalFloor,
  getBedMapCopy,
  getResidentFirstName,
} from './bedMapCopy.ts';

test('bedMapCopy exposes concise bilingual English and Telugu labels without empty strings', () => {
  const en = getBedMapCopy('en');
  const te = getBedMapCopy('te');
  assert.equal(en.sectionTitle, 'Rooms & Beds');
  assert.equal(te.sectionTitle, 'గదులు & బెడ్లు');
  assert.equal(en.addShort, '+ Add');
  assert.equal(te.addShort, '+ చేర్చు');
  assert.ok(te.assignStudent.length > 0);
  assert.ok(te.vacateBed.length > 0);
});

test('compact formatters produce scannable block labels for floors, rupees, beds and first names', () => {
  assert.equal(formatShortOrdinalFloor(1, 'Floor 1'), '1st');
  assert.equal(formatShortOrdinalFloor(2, 'Floor 2'), '2nd');
  assert.equal(formatShortOrdinalFloor(3, 'Floor 3'), '3rd');
  assert.equal(formatShortOrdinalFloor(4, 'Floor 4'), '4th');

  assert.equal(formatCompactRupee(6000), '₹6k');
  assert.equal(formatCompactRupee(7500), '₹7.5k');
  assert.equal(formatCompactRupee(850), '₹850');

  assert.equal(formatCompactBedCode('Bed 1', 0), 'B1');
  assert.equal(formatCompactBedCode('Bed 4', 3), 'B4');
  assert.equal(formatCompactBedCode('101-A', 0), '101-A');
  assert.equal(formatCompactBedCode('Dorm-Bed-2', 1), '2');

  assert.equal(getResidentFirstName('karthik reddy'), 'Karthik');
  assert.equal(getResidentFirstName(''), 'Resident');
});
