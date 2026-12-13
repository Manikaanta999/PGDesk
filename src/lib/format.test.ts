import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildWhatsAppReminderUrl,
  formatBedLabel,
  formatDateDDMMYYYY,
  formatDateIN,
  formatDateTimeIST,
  formatLongMonthYear,
  formatTitleCase,
  isExternalMessagingDisabled,
} from './format.ts';

const reminder = {
  phone: '9876543210',
  tenantName: 'Local Test Tenant',
  propertyName: 'Local Test Hostel',
  invoiceNumber: 'TEST-1',
  periodLabel: 'Apr 2026',
  balanceDue: 1200,
  dueDate: '2026-04-01',
};

test('browser WhatsApp links are disabled only by the local auth test flag', () => {
  assert.equal(isExternalMessagingDisabled({ VITE_PGDESK_AUTH_TEST_MODE: 'true' }), true);
  assert.equal(isExternalMessagingDisabled({ VITE_PGDESK_AUTH_TEST_MODE: 'false' }), false);
  assert.equal(isExternalMessagingDisabled({}), false);
});

test('WhatsApp reminder links remain unchanged outside local auth test mode', () => {
  assert.match(buildWhatsAppReminderUrl(reminder), /^https:\/\/wa\.me\/919876543210\?/);
});

test('title-case display formatting normalizes names and comma spacing', () => {
  assert.equal(formatTitleCase('  manikanta  '), 'Manikanta');
  assert.equal(formatTitleCase('vadlamudi , GUNTUR'), 'Vadlamudi, Guntur');
  assert.equal(formatTitleCase(null), '');
});

test('bed labels include one Bed prefix', () => {
  assert.equal(formatBedLabel('Bed 2'), 'Bed 2');
  assert.equal(formatBedLabel('Bed Bed 2'), 'Bed 2');
  assert.equal(formatBedLabel('2'), 'Bed 2');
});

test('long month-year formatting displays a readable dashboard period', () => {
  assert.equal(formatLongMonthYear(12, 2026), 'December 2026');
});

test('date formatters preserve YYYY-MM-DD calendar dates and convert UTC timestamps to IST DD/MM/YYYY', () => {
  assert.equal(formatDateIN('2026-12-09'), '09 Dec 2026');
  assert.equal(formatDateDDMMYYYY('2026-12-09'), '09/12/2026');
  // 16:25 UTC on Dec 9 is 21:55 IST on Dec 9 (same IST day)
  assert.equal(formatDateDDMMYYYY('2026-12-09T16:25:00.000Z'), '09/12/2026');
  // 19:00 UTC on Dec 9 crosses midnight in IST -> Dec 10 00:30 IST
  assert.equal(formatDateIN('2026-12-09T19:00:00.000Z'), '10 Dec 2026');
  assert.equal(formatDateDDMMYYYY('2026-12-09T19:00:00.000Z'), '10/12/2026');
  assert.match(formatDateTimeIST('2026-12-09T16:25:38.000Z'), /09\/12\/2026.*9:25:38|09:55:38/);
  assert.match(formatDateTimeIST('2026-12-09T16:25:38.000Z'), /^09\/12\/2026.*09:55:38.*IST$/i);
});
