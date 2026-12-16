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

test('notification delivery rejects EMAIL rent reminders and enforces explicit WHATSAPP consent without opt-out', () => {
  const whatsappConsent = {
    channel: 'WHATSAPP' as const,
    emailConsent: true,
    emailConsentAt: new Date('2026-03-01T00:00:00.000Z'),
    emailOptOutAt: null,
    whatsappConsent: true,
    whatsappConsentAt: new Date('2026-03-01T00:00:00.000Z'),
    whatsappOptOutAt: null,
    rentRemindersEnabled: true,
  };
  assert.equal(isReminderConsentAllowed({ ...whatsappConsent, channel: 'EMAIL' }), false);
  assert.equal(isReminderConsentAllowed(whatsappConsent), true);
  assert.equal(isReminderConsentAllowed({ ...whatsappConsent, whatsappConsent: false }), false);
  assert.equal(
    isReminderConsentAllowed({ ...whatsappConsent, whatsappOptOutAt: new Date() }),
    false
  );
  assert.equal(
    isReminderConsentAllowed({ ...whatsappConsent, rentRemindersEnabled: false }),
    false
  );
});

test('notification providers block prohibited email rent reminders while allowing auth emails and WhatsApp rent reminders', async () => {
  let emailCalls = 0;
  let whatsappInput: unknown;
  const emailResult = { kind: 'accepted', channel: 'resend', messageId: 'resend-auth-7' } as const;
  const providers = createNotificationProviders(async (_input, options) => {
    emailCalls += 1;
    assert.equal(options?.idempotencyKey, 'auth-otp:42:email');
    return emailResult;
  }, async (input) => {
    whatsappInput = input;
    return { kind: 'unavailable', channel: 'none', reason: 'WhatsApp is not configured.' };
  });
  const rentInput = {
    outboxId: 7,
    idempotencyKey: 'rent-reminder:42:before_due:whatsapp',
    recipient: 'local-test@example.invalid',
    propertyName: 'Maple House',
    invoiceNumber: 'PGD-TEST-1',
    amountDue: 1000,
    dueDate: '2026-03-10',
    reminderKind: 'BEFORE_DUE' as const,
  };
  const rejectedEmail = await providers.email({
    ...rentInput,
    idempotencyKey: 'rent-reminder:42:before_due:email',
    notificationType: 'RENT_REMINDER',
  });
  assert.equal(rejectedEmail.kind, 'rejected');
  assert.equal(emailCalls, 0);

  const authEmail = await providers.email({
    ...rentInput,
    notificationType: 'AUTH_OTP',
    idempotencyKey: 'auth-otp:42:email',
    payloadJson: { subject: 'Login OTP', text: 'Code 123456' },
  });
  assert.deepEqual(authEmail, emailResult);
  assert.equal(emailCalls, 1);

  assert.deepEqual(await providers.whatsapp(rentInput), {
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
