import assert from 'node:assert/strict';
import test from 'node:test';
import { platformDemoRequestSchema } from '../lib/validation.ts';

const valid = { hostelName: 'Demo Hostel', contactName: 'Example Owner', email: 'demo.owner@example.test',
  phone: '+91 00000 00000', city: 'Guntur', estimatedBedCount: 100, contactPreference: 'EMAIL' };

test('platform demo request accepts complete fictional contact details', () => {
  const result = platformDemoRequestSchema.safeParse(valid);
  assert.equal(result.success, true);
  if (result.success) assert.equal(result.data.email, 'demo.owner@example.test');
});

test('platform demo request accepts only the essential contact details', () => {
  const result = platformDemoRequestSchema.safeParse({
    hostelName: 'Demo Hostel',
    contactName: 'Example Owner',
    phone: '9876543210',
    city: 'Guntur',
  });
  assert.equal(result.success, true);
  if (result.success) {
    assert.equal(result.data.email, '');
    assert.equal(result.data.estimatedBedCount, 0);
    assert.equal(result.data.contactPreference, 'PHONE');
  }
});

test('platform demo request rejects invalid contact details, bed counts, and contact preferences', () => {
  for (const patch of [
    { email: 'not-an-email' }, { phone: '123' }, { estimatedBedCount: -1 },
    { estimatedBedCount: 100001 }, { contactPreference: 'SMS' }, { hostelName: 'x' },
  ]) assert.equal(platformDemoRequestSchema.safeParse({ ...valid, ...patch }).success, false);
});

test('platform demo request accepts the optional spam honeypot field', () => {
  const result = platformDemoRequestSchema.safeParse({ ...valid, website: 'bot-filled-field' });
  assert.equal(result.success, true);
  if (result.success) assert.equal(result.data.website, 'bot-filled-field');
});

test('platform demo request validates currentManagementMethod, message, and consent fields', () => {
  const withNotes = platformDemoRequestSchema.safeParse({
    ...valid,
    currentManagementMethod: 'Registers / Notebooks',
    message: 'Prefer call after 6 PM IST',
    consent: true,
  });
  assert.equal(withNotes.success, true);
  if (withNotes.success) {
    assert.equal(withNotes.data.currentManagementMethod, 'Registers / Notebooks');
    assert.equal(withNotes.data.message, 'Prefer call after 6 PM IST');
    assert.equal(withNotes.data.consent, true);
  }

  const tooLongMessage = platformDemoRequestSchema.safeParse({
    ...valid,
    message: 'x'.repeat(501),
  });
  assert.equal(tooLongMessage.success, false);
});
