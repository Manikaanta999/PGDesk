import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createReminderIdempotencyKey,
  getRentReminderKind,
  getRetrySchedule,
  isReminderConsentAllowed,
} from './notificationPolicy.ts';
import { createNotificationProviders } from './notificationProviders.ts';

const activatedAt = new Date('2026-01-01T00:00:00.000Z');

function eligibility(overrides: Partial<Parameters<typeof getRentReminderKind>[0]> = {}) {
  return {
    dueDate: '2026-03-10',
    asOfDate: '2026-03-07',
    balanceDue: 12000,
    invoiceCreatedAt: new Date('2026-02-01T00:00:00.000Z'),
    activatedAt,
    automationActive: true,
    ...overrides,
  };
}

test('rent reminders are scheduled 3 days before due and 1 day after due', () => {
  assert.equal(getRentReminderKind(eligibility()), 'BEFORE_DUE');
  assert.equal(
    getRentReminderKind(eligibility({ asOfDate: '2026-03-11' })),
    'OVERDUE'
  );
  assert.equal(
    getRentReminderKind(eligibility({ asOfDate: '2026-03-10' })),
    null
  );
});

test('rent reminders stop after payment, before activation, or when automation is disabled', () => {
  assert.equal(getRentReminderKind(eligibility({ balanceDue: 0 })), null);
  assert.equal(
    getRentReminderKind(
      eligibility({ invoiceCreatedAt: new Date('2025-12-31T23:59:59.000Z') })
    ),
    null
  );
  assert.equal(getRentReminderKind(eligibility({ automationActive: false })), null);
});

test('reminder idempotency keys distinguish invoice, reminder kind, and channel', () => {
  assert.equal(
    createReminderIdempotencyKey(42, 'BEFORE_DUE', 'EMAIL'),
    'rent-reminder:42:before_due:email'
  );
  assert.notEqual(
    createReminderIdempotencyKey(42, 'BEFORE_DUE', 'EMAIL'),
    createReminderIdempotencyKey(42, 'OVERDUE', 'EMAIL')
  );
  assert.notEqual(
    createReminderIdempotencyKey(42, 'BEFORE_DUE', 'EMAIL'),
    createReminderIdempotencyKey(42, 'BEFORE_DUE', 'WHATSAPP')
  );
});

test('retry schedule uses bounded exponential backoff and eventually stops', () => {
  const now = new Date('2026-03-11T00:00:00.000Z');
  assert.equal(getRetrySchedule(1, now).nextAttemptAt.getTime() - now.getTime(), 60_000);
  assert.equal(getRetrySchedule(3, now).nextAttemptAt.getTime() - now.getTime(), 4 * 60_000);
  assert.equal(getRetrySchedule(8, now).status, 'FAILED');
});

test('notification delivery requires explicit channel consent and no opt-out', () => {
  const consent = {
    channel: 'EMAIL' as const,
    emailConsent: true,
    emailConsentAt: new Date('2026-03-01T00:00:00.000Z'),
    emailOptOutAt: null,
    whatsappConsent: false,
    whatsappConsentAt: null,
    whatsappOptOutAt: null,
    rentRemindersEnabled: true,
  };
  assert.equal(isReminderConsentAllowed(consent), true);
  assert.equal(isReminderConsentAllowed({ ...consent, emailConsent: false }), false);
  assert.equal(
    isReminderConsentAllowed({ ...consent, emailOptOutAt: new Date() }),
    false
  );
  assert.equal(
    isReminderConsentAllowed({ ...consent, rentRemindersEnabled: false }),
    false
  );
});

test('notification providers keep email delivery and dispatch rent reminders to the WhatsApp adapter', async () => {
  const emailResult = { kind: 'accepted', channel: 'resend', messageId: 'resend-message-7' } as const;
  let whatsappInput: unknown;
  const providers = createNotificationProviders(async (_input, options) => {
    assert.equal(options?.idempotencyKey, 'rent-reminder:42:before_due:email');
    return emailResult;
  }, async (input) => {
    whatsappInput = input;
    return { kind: 'unavailable', channel: 'none', reason: 'WhatsApp is not configured.' };
  });
  const input = {
    outboxId: 7,
    idempotencyKey: 'rent-reminder:42:before_due:email',
    recipient: 'local-test@example.invalid',
    propertyName: 'Maple House',
    invoiceNumber: 'PGD-TEST-1',
    amountDue: 1000,
    dueDate: '2026-03-10',
    reminderKind: 'BEFORE_DUE' as const,
  };
  assert.deepEqual(await providers.email(input), emailResult);
  assert.deepEqual(await providers.whatsapp(input), {
    kind: 'unavailable',
    channel: 'none',
    reason: 'WhatsApp is not configured.',
  });
  assert.deepEqual(whatsappInput, {
    type: 'RENT_REMINDER',
    recipient: 'local-test@example.invalid',
    propertyName: 'Maple House',
    invoiceNumber: 'PGD-TEST-1',
    amountDue: 1000,
    dueDate: '2026-03-10',
    reminderKind: 'BEFORE_DUE',
  });
});
