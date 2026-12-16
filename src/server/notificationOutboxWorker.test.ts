import assert from 'node:assert/strict';
import test from 'node:test';
import { createNotificationProviders } from './notificationProviders.ts';
import type { DispatchDecision } from './notificationCommercePolicy.ts';
import {
  isNotificationOutboxClaimable,
  mapNotificationOutcome,
  processNotificationOutboxWithRepository,
  type NotificationContext,
  type NotificationOutboxRepository,
  type NotificationOutboxWorkItem,
  type NotificationOutcomeUpdate,
} from './notificationOutboxWorker.ts';

const now = new Date('2026-03-11T00:00:00.000Z');
const old = new Date('2026-03-10T00:00:00.000Z');
const fenceDate = now;
const reclaimBefore = new Date(now.getTime() - 10 * 60_000);

function outboxItem(
  overrides: Partial<NotificationOutboxWorkItem> = {}
): NotificationOutboxWorkItem {
  return {
    id: 7,
    organizationId: 3,
    notificationType: 'RENT_REMINDER',
    propertyId: 5,
    tenantId: 9,
    invoiceId: 11,
    channel: 'EMAIL',
    idempotencyKey: 'rent-reminder:11:before_due:email',
    payload: { invoiceId: 11, reminderKind: 'BEFORE_DUE' },
    status: 'PENDING',
    attemptCount: 0,
    nextAttemptAt: old,
    updatedAt: old,
    ...overrides,
  };
}

function context(overrides: Partial<NotificationContext> = {}): NotificationContext {
  return {
    property: {
      id: 5,
      organizationId: 3,
      name: 'Test Property',
      automationEnabled: true,
      logbookActivatedAt: new Date('2026-01-01T00:00:00.000Z'),
      logbookActivatedByUserId: 2,
      deletedAt: null,
    },
    invoice: {
      id: 11,
      organizationId: 3,
      propertyId: 5,
      tenantId: 9,
      invoiceNumber: 'PGD-11',
      amount: 12000,
      dueDate: '2026-03-14',
      source: 'NORMAL',
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
    },
    tenant: {
      id: 9,
      organizationId: 3,
      propertyId: 5,
      userId: 14,
      status: 'ACTIVE',
      email: 'tenant@example.invalid',
      phone: '+910000000000',
      deletedAt: null,
      emailNotificationConsent: true,
      emailNotificationConsentAt: new Date('2026-01-01T00:00:00.000Z'),
      emailNotificationOptOutAt: null,
      whatsappNotificationConsent: true,
      whatsappNotificationConsentAt: new Date('2026-01-01T00:00:00.000Z'),
      whatsappNotificationOptOutAt: null,
    },
    approvedPayments: [],
    notificationPrefs: {
      hostelNotices: true,
      rentReminders: true,
      complaintUpdates: true,
      securityAlerts: true,
    },
    ...overrides,
  };
}

function repositoryHarness(options: {
  items?: NotificationOutboxWorkItem[];
  context?: NotificationContext;
  fence?: boolean;
  prepareDecision?: DispatchDecision | null;
} = {}): {
  repository: NotificationOutboxRepository;
  updates: Array<{ item: NotificationOutboxWorkItem; update: NotificationOutcomeUpdate; billing?: Extract<DispatchDecision,{allowed:true}> }>;
  skipped: string[];
  fenced: number;
} {
  const items = options.items ?? [outboxItem()];
  const updates: Array<{ item: NotificationOutboxWorkItem; update: NotificationOutcomeUpdate; billing?: Extract<DispatchDecision,{allowed:true}> }> = [];
  const skipped: string[] = [];
  const state = new Map(items.map((item) => [item.id, item]));
  let fenced = 0;
  const repository: NotificationOutboxRepository = {
    findCandidates: async () => items,
    claim: async (candidate) => {
      const current = state.get(candidate.id);
      if (!current) return null;
      const claimed = {
        ...current,
        status: 'PROCESSING',
        attemptCount: current.attemptCount + 1,
        updatedAt: now,
      };
      state.set(candidate.id, claimed);
      return claimed;
    },
    loadContext: async () => options.context ?? context(),
    markSkipped: async (_claimed, reason) => {
      skipped.push(reason);
      return true;
    },
    markUnknown: async (claimed) => {
      fenced += 1;
      if (options.fence === false) return false;
      state.set(claimed.id, { ...claimed, status: 'UNKNOWN', updatedAt: fenceDate });
      return true;
    },
    ...(options.prepareDecision !== undefined ? {prepareDispatch: async(claimed:NotificationOutboxWorkItem)=>{fenced+=1;if(options.prepareDecision?.allowed)state.set(claimed.id,{...claimed,status:'UNKNOWN',updatedAt:fenceDate});return options.prepareDecision??null;}} : {}),
    persistOutcome: async (claimed, update,billing) => {
      updates.push({ item: claimed, update,billing });
      state.set(claimed.id, { ...claimed, status: update.status, updatedAt: update.updatedAt });
      return true;
    },
  };
  return { repository, updates, skipped, get fenced() { return fenced; } };
}

function accepted(messageId: string) {
  return { kind: 'accepted', channel: 'resend', messageId } as const;
}

test('dispatch fence affecting zero rows prevents the provider request', async () => {
  const harness = repositoryHarness({ items: [authEmailItem()], fence: false });
  let providerCalls = 0;
  const providers = {
    email: async () => {
      providerCalls += 1;
      return accepted('not-sent');
    },
    whatsapp: async () => ({ kind: 'unavailable', channel: 'none', reason: 'not configured' } as const),
  };
  await processNotificationOutboxWithRepository(harness.repository, providers, now);
  assert.equal(harness.fenced, 1);
  assert.equal(providerCalls, 0);
  assert.equal(harness.updates.length, 0);
});

test('a duplicate worker that loses the conditional claim never reaches the fence', async () => {
  const harness = repositoryHarness();
  const repository: NotificationOutboxRepository = {
    ...harness.repository,
    claim: async () => null,
  };
  let providerCalls = 0;
  const providers = {
    email: async () => {
      providerCalls += 1;
      return accepted('duplicate-send');
    },
    whatsapp: async () => ({ kind: 'unavailable', channel: 'none', reason: 'not configured' } as const),
  };
  const result = await processNotificationOutboxWithRepository(repository, providers, now);
  assert.equal(result.processedCount, 0);
  assert.equal(harness.fenced, 0);
  assert.equal(providerCalls, 0);
});

function authEmailItem(
  overrides: Partial<NotificationOutboxWorkItem> = {}
): NotificationOutboxWorkItem {
  return outboxItem({
    notificationType: 'AUTH_OTP',
    propertyId: null,
    tenantId: null,
    invoiceId: null,
    channel: 'EMAIL',
    idempotencyKey: 'auth-otp:11:email',
    payload: null,
    payloadJson: { recipient: 'tenant@example.invalid', subject: 'Verification OTP', text: 'Your OTP is 123456' },
    ...overrides,
  });
}

test('accepted email is recorded as SENT with only the real provider ID and stable key', async () => {
  const harness = repositoryHarness({ items: [authEmailItem()] });
  const provider = createNotificationProviders(async (_input, options) => {
    assert.equal(options?.idempotencyKey, 'auth-otp:11:email');
    return accepted('resend-actual-id');
  });
  const result = await processNotificationOutboxWithRepository(harness.repository, provider, now);
  assert.equal(result.sentCount, 1);
  assert.equal(harness.updates[0]?.update.status, 'SENT');
  assert.equal(harness.updates[0]?.update.providerMessageId, 'resend-actual-id');
  assert.equal(harness.updates[0]?.update.deliveredAt, null);
});

test('retryable provider rejection schedules only the bounded retry', async () => {
  const harness = repositoryHarness({ items: [authEmailItem()] });
  const providers = {
    email: async () => ({ kind: 'retryable', channel: 'resend', status: 429 } as const),
    whatsapp: async () => ({ kind: 'unavailable', channel: 'none', reason: 'not configured' } as const),
  };
  const result = await processNotificationOutboxWithRepository(harness.repository, providers, now);
  assert.equal(result.retryScheduledCount, 1);
  assert.equal(harness.updates[0]?.update.status, 'PENDING');
  assert.equal(harness.updates[0]?.update.nextAttemptAt.getTime(), now.getTime() + 60_000);
});

test('permanent rejection becomes FAILED and ambiguous outcome remains UNKNOWN', () => {
  assert.equal(
    mapNotificationOutcome({ kind: 'rejected', channel: 'resend', status: 400 }, 1, now).status,
    'FAILED'
  );
  assert.equal(
    mapNotificationOutcome(
      { kind: 'ambiguous', channel: 'resend', reason: 'timeout' },
      1,
      now
    ).status,
    'UNKNOWN'
  );
});

test('UNKNOWN rows are never reclaimed while stale PROCESSING rows remain reclaimable', () => {
  assert.equal(
    isNotificationOutboxClaimable(
      outboxItem({ status: 'UNKNOWN', updatedAt: old }),
      now,
      reclaimBefore
    ),
    false
  );
  assert.equal(
    isNotificationOutboxClaimable(
      outboxItem({ status: 'PROCESSING', updatedAt: old }),
      now,
      reclaimBefore
    ),
    true
  );
});

test('stale PROCESSING is reclaimed only after the prior run could not pass the fence', async () => {
  const harness = repositoryHarness({
    items: [authEmailItem({ status: 'PROCESSING', attemptCount: 1, updatedAt: old })],
  });
  let providerCalls = 0;
  const providers = {
    email: async () => {
      providerCalls += 1;
      return accepted('reclaimed-message');
    },
    whatsapp: async () => ({ kind: 'unavailable', channel: 'none', reason: 'not configured' } as const),
  };
  const result = await processNotificationOutboxWithRepository(harness.repository, providers, now);
  assert.equal(result.processedCount, 1);
  assert.equal(providerCalls, 1);
  assert.equal(harness.updates[0]?.update.status, 'SENT');
});

test('WhatsApp unavailability is not success and does not block allowed email processing', async () => {
  const harness = repositoryHarness({
    items: [
      outboxItem({ id: 7, channel: 'WHATSAPP', idempotencyKey: 'wa-7' }),
      authEmailItem({ id: 8, idempotencyKey: 'email-8' }),
    ],
  });
  const providers = createNotificationProviders(async () => accepted('email-accepted'));
  const result = await processNotificationOutboxWithRepository(harness.repository, providers, now);
  assert.equal(result.skippedCount, 1);
  assert.equal(result.sentCount, 1);
  assert.equal(harness.updates[0]?.update.status, 'SKIPPED');
  assert.equal(harness.updates[1]?.update.status, 'SENT');
});

test('consent revocation and organization mismatch stop dispatch before the fence', async () => {
  const optedOutContext = context({
    tenant: {
      ...context().tenant!,
      whatsappNotificationOptOutAt: now,
    },
  });
  const mismatchedContext = context({
    invoice: { ...context().invoice!, organizationId: 99 },
  });
  for (const invalidContext of [optedOutContext, mismatchedContext]) {
    const harness = repositoryHarness({
      items: [outboxItem({ channel: 'WHATSAPP', idempotencyKey: 'rent-reminder:11:before_due:whatsapp' })],
      context: invalidContext,
    });
    let providerCalls = 0;
    const providers = {
      email: async () => accepted('unused'),
      whatsapp: async () => {
        providerCalls += 1;
        return { kind: 'accepted' as const, channel: 'whatsapp' as const, messageId: 'should-not-send' };
      },
    };
    const result = await processNotificationOutboxWithRepository(harness.repository, providers, now);
    assert.equal(result.skippedCount, 1);
    assert.equal(providerCalls, 0);
    assert.equal(harness.fenced, 0);
  }
});

test('WhatsApp opt-out prevents dispatch before the fence', async () => {
  const optedOutContext = context({
    tenant: {
      ...context().tenant!,
      whatsappNotificationOptOutAt: now,
    },
  });
  const harness = repositoryHarness({
    items: [outboxItem({ channel: 'WHATSAPP' })],
    context: optedOutContext,
  });
  let providerCalls = 0;
  const providers = {
    email: async () => accepted('unused'),
    whatsapp: async () => {
      providerCalls += 1;
      return { kind: 'accepted', channel: 'whatsapp', messageId: 'should-not-send' } as const;
    },
  };
  const result = await processNotificationOutboxWithRepository(harness.repository, providers, now);
  assert.equal(result.skippedCount, 1);
  assert.equal(providerCalls, 0);
  assert.equal(harness.fenced, 0);
});

test('UNKNOWN delivery remains quarantined after a crash following the fence', async () => {
  const persisted = mapNotificationOutcome(
    { kind: 'ambiguous', channel: 'resend', reason: 'network' },
    1,
    now
  );
  assert.equal(persisted.status, 'UNKNOWN');
  assert.equal(persisted.nextAttemptAt, now);
  assert.equal(persisted.providerMessageId, null);
  const harness = repositoryHarness({
    items: [outboxItem({ status: 'UNKNOWN', updatedAt: old })],
  });
  let providerCalls = 0;
  const providers = {
    email: async () => {
      providerCalls += 1;
      return accepted('must-not-resend');
    },
    whatsapp: async () => ({ kind: 'unavailable', channel: 'none', reason: 'not configured' } as const),
  };
  const result = await processNotificationOutboxWithRepository(harness.repository, providers, now);
  assert.equal(result.processedCount, 0);
  assert.equal(providerCalls, 0);
});

test('commercial gate prevents dispatch when owner funding is not authorized', async()=>{
 const h=repositoryHarness({items:[outboxItem({channel:'WHATSAPP',idempotencyKey:'rent-reminder:11:before_due:whatsapp'})],prepareDecision:{allowed:false,reason:'INSUFFICIENT_BALANCE'}});let calls=0;
 const providers={email:async()=>{calls+=1;return accepted('should-not-send');},whatsapp:async()=>{calls+=1;return {kind:'accepted' as const,channel:'whatsapp' as const,messageId:'should-not-send'};}};
 const result=await processNotificationOutboxWithRepository(h.repository,providers,now);
 assert.equal(calls,0);assert.equal(result.skippedCount,1);assert.equal(h.updates.length,0);
});

test('commercial reservation snapshot is forwarded to outcome accounting',async()=>{
 const billing:Extract<DispatchDecision,{allowed:true}>={allowed:true,fundingSource:'OWNER',pricingRuleId:19,providerCostPaise:5n,customerChargePaise:8n,billingStatus:'DEDUCTED'};
 const h=repositoryHarness({items:[outboxItem({channel:'WHATSAPP',idempotencyKey:'rent-reminder:11:before_due:whatsapp'})],prepareDecision:billing});const providers={email:async()=>accepted('msg-commercial'),whatsapp:async()=>({kind:'accepted' as const,channel:'whatsapp' as const,messageId:'msg-commercial'})};
 await processNotificationOutboxWithRepository(h.repository,providers,now);
 assert.equal(h.updates[0]?.billing?.pricingRuleId,19);assert.equal(h.updates[0]?.billing?.customerChargePaise,8n);
});

test('in-app reminder is recorded without external provider calls or consent dependency',async()=>{
 const h=repositoryHarness({items:[outboxItem({channel:'IN_APP',idempotencyKey:'rent-reminder:11:before_due:in_app'})],context:context({tenant:{...context().tenant!,emailNotificationOptOutAt:now,whatsappNotificationOptOutAt:now}})});let calls=0;
 const result=await processNotificationOutboxWithRepository(h.repository,{email:async()=>{calls++;return accepted('unused');},whatsapp:async()=>{calls++;return {kind:'unavailable',channel:'none',reason:'unused'};}},now);
 assert.equal(result.sentCount,1);assert.equal(calls,0);assert.equal(h.updates[0]?.update.status,'SENT');
});

test('M1 policy: PAYMENT_RECEIPT on WhatsApp and AUTH_OTP on Email send for ₹0, while SEASONAL and RENT_REMINDER on Email are SKIPPED', async () => {
  const sentWhatsAppTypes: string[] = [];
  const sentEmails: string[] = [];
  const items = [
    outboxItem({
      id: 21,
      notificationType: 'PAYMENT_RECEIPT',
      channel: 'WHATSAPP',
      invoiceId: null,
      propertyId: null,
      idempotencyKey: 'pay-rcpt-21',
      payload: null,
      payloadJson: { recipient: '+919876543210', amountPaid: 6500, paidDate: '2026-03-11', receiptNumber: 'RCPT-21' },
    }),
    outboxItem({
      id: 22,
      notificationType: 'AUTH_OTP',
      channel: 'EMAIL',
      invoiceId: null,
      propertyId: null,
      tenantId: null,
      idempotencyKey: 'otp-22',
      payload: null,
      payloadJson: { recipient: 'owner@example.invalid', subject: 'Login OTP', text: 'Your OTP is 123456' },
    }),
    outboxItem({
      id: 23,
      notificationType: 'SEASONAL',
      channel: 'EMAIL',
      invoiceId: null,
      propertyId: null,
      tenantId: null,
      idempotencyKey: 'seasonal-23',
      payload: null,
      payloadJson: { recipient: 'tenant@example.invalid', subject: 'Happy Ugadi', text: 'Warm wishes!' },
    }),
    outboxItem({
      id: 24,
      notificationType: 'RENT_REMINDER',
      channel: 'EMAIL',
      idempotencyKey: 'rent-reminder:11:before_due:email',
    }),
  ];

  const nonRentContext = context({ property: null, invoice: null, tenant: null });
  const h = repositoryHarness({
    items,
    context: nonRentContext,
    prepareDecision: {
      allowed: true,
      fundingSource: 'PLATFORM',
      pricingRuleId: 0,
      providerCostPaise: 14n,
      customerChargePaise: 0n,
      billingStatus: 'PLATFORM_FUNDED',
    },
  });

  const providers = createNotificationProviders(
    async (emailInput) => {
      sentEmails.push(emailInput.subject);
      return accepted('resend-non-rent');
    },
    async (waInput) => {
      sentWhatsAppTypes.push(waInput.type);
      return { kind: 'accepted', channel: 'whatsapp', messageId: 'wamid.pay-21' };
    }
  );

  const result = await processNotificationOutboxWithRepository(h.repository, providers, now);
  assert.equal(result.sentCount, 2);
  assert.equal(result.skippedCount, 2);
  assert.deepEqual(sentWhatsAppTypes, ['PAYMENT_CONFIRMATION']);
  assert.deepEqual(sentEmails, ['Login OTP']);
  for (const row of h.updates) {
    assert.equal(row.update.status, 'SENT');
    assert.equal(row.billing?.customerChargePaise, 0n);
  }
});

test('transient 429 retry schedules bounded retry without premature capture and WHATSAPP_NOT_CONNECTED maps to SKIPPED', async () => {
  const retryItem = outboxItem({
    id: 31,
    channel: 'WHATSAPP',
    payload: { invoiceId: 11, reminderKind: 'OVERDUE' },
    idempotencyKey: 'rent-reminder:11:overdue:whatsapp',
  });
  const h1 = repositoryHarness({
    items: [retryItem],
    prepareDecision: {
      allowed: true,
      fundingSource: 'OWNER',
      pricingRuleId: 5,
      providerCostPaise: 80n,
      customerChargePaise: 90n,
      billingStatus: 'DEDUCTED',
    },
  });
  const retryResult = await processNotificationOutboxWithRepository(
    h1.repository,
    {
      email: async () => accepted('unused'),
      whatsapp: async () => ({ kind: 'retryable', channel: 'whatsapp', status: 429 }),
    },
    now
  );
  assert.equal(retryResult.retryScheduledCount, 1);
  assert.equal(h1.updates[0]?.update.status, 'PENDING');
  assert.equal(h1.updates[0]?.update.nextAttemptAt.getTime(), now.getTime() + 60_000);

  const disconnectedResult = mapNotificationOutcome(
    { kind: 'unavailable', channel: 'none', skipped: true, reason: 'WHATSAPP_NOT_CONNECTED' },
    1,
    now
  );
  assert.equal(disconnectedResult.status, 'SKIPPED');
  assert.equal(disconnectedResult.lastError, 'WHATSAPP_NOT_CONNECTED');
});

test('UNKNOWN is included in the persisted outbox status constraint', async () => {
  const { readFile } = await import('node:fs/promises');
  const schemaText = await readFile(new URL('../db/schema.ts', import.meta.url), 'utf8');
  assert.match(schemaText, /'PROCESSING', 'UNKNOWN', 'SENT'/);
  const migration = await readFile(
    new URL('../../drizzle/0015_glossy_fallen_one.sql', import.meta.url),
    'utf8'
  );
  assert.match(migration, /ADD CONSTRAINT "notification_outbox_status_check"/);
  assert.match(migration, /'PROCESSING', 'UNKNOWN', 'SENT'/);
});

test('M1: createNotificationProviders preserves pre-rendered HTML for tenantWelcomeEmail, loginSecurityNotification, payoutSettingsSecurityAlert, and email-change alerts', async () => {
  const { emailTemplates } = await import('./emailTemplates.ts');
  const sentPayloads: Array<{ to: string; subject: string; text: string; html?: string }> = [];
  const providers = createNotificationProviders(
    async (input) => {
      sentPayloads.push(input);
      return { kind: 'accepted', channel: 'resend', messageId: 're_test_1' };
    },
    async () => ({ kind: 'unavailable', channel: 'none', skipped: true, reason: 'unused' })
  );

  const welcome = emailTemplates.tenantWelcomeEmail({
    tenantName: 'Anitha',
    propertyName: 'Sri Sai PG',
    portalUrl: 'https://pgmantra.in/tenant',
  });
  const loginAlert = emailTemplates.loginSecurityNotification({
    recipientName: 'Ramesh',
    method: 'GOOGLE',
    occurredAt: '14/12/2026, 11:00 PM',
    ipAddress: '203.0.113.10',
  });
  const payoutAlert = emailTemplates.payoutSettingsSecurityAlert({
    organizationName: 'Sri Sai PG',
    changedFields: ['upiId', 'gstin'],
    changedAt: '14/12/2026, 11:05 PM',
    actorName: 'Ramesh',
  });

  await providers.email({
    outboxId: 1,
    organizationId: 10,
    notificationType: 'TENANT_INVITATION',
    idempotencyKey: 'welcome-1',
    recipient: 'anitha@example.com',
    propertyName: 'Sri Sai PG',
    invoiceNumber: '',
    amountDue: 0,
    dueDate: '',
    reminderKind: 'BEFORE_DUE',
    payloadJson: { recipient: 'anitha@example.com', subject: welcome.subject, text: welcome.text, html: welcome.html },
  });
  const blockedAdmission = await providers.email({
    outboxId: 11,
    organizationId: 10,
    notificationType: 'TENANT_ADMISSION',
    idempotencyKey: 'adm-11',
    recipient: 'anitha@example.com',
    propertyName: 'Sri Sai PG',
    invoiceNumber: '',
    amountDue: 0,
    dueDate: '',
    reminderKind: 'BEFORE_DUE',
    payloadJson: { recipient: 'anitha@example.com', subject: 'Admitted', text: 'Routine admission' },
  });
  assert.equal(blockedAdmission.kind, 'rejected');
  await providers.email({
    outboxId: 2,
    organizationId: 10,
    notificationType: 'AUTH_OTP',
    idempotencyKey: 'login-2',
    recipient: 'ramesh@example.com',
    propertyName: 'Sri Sai PG',
    invoiceNumber: '',
    amountDue: 0,
    dueDate: '',
    reminderKind: 'BEFORE_DUE',
    payloadJson: { recipient: 'ramesh@example.com', subject: loginAlert.subject, text: loginAlert.text, html: loginAlert.html },
  });
  await providers.email({
    outboxId: 3,
    organizationId: 10,
    notificationType: 'AUTH_OTP',
    idempotencyKey: 'payout-3',
    recipient: 'ramesh@example.com',
    propertyName: 'Sri Sai PG',
    invoiceNumber: '',
    amountDue: 0,
    dueDate: '',
    reminderKind: 'BEFORE_DUE',
    payloadJson: { recipient: 'ramesh@example.com', subject: payoutAlert.subject, text: payoutAlert.text, html: payoutAlert.html },
  });
  await providers.email({
    outboxId: 4,
    organizationId: 10,
    notificationType: 'AUTH_OTP',
    idempotencyKey: 'legacy-4',
    recipient: 'legacy@example.com',
    propertyName: 'Sri Sai PG',
    invoiceNumber: '',
    amountDue: 0,
    dueDate: '',
    reminderKind: 'BEFORE_DUE',
    payloadJson: { recipient: 'legacy@example.com', subject: 'Legacy notice', text: 'Fallback plain text' },
  });

  assert.equal(sentPayloads[0]?.html, welcome.html);
  assert.ok(sentPayloads[0]?.html?.includes('Open Resident Portal'));
  assert.equal(sentPayloads[1]?.html, loginAlert.html);
  assert.ok(sentPayloads[1]?.html?.includes('203.0.113.10'));
  assert.equal(sentPayloads[2]?.html, payoutAlert.html);
  assert.ok(sentPayloads[2]?.html?.includes('upiId, gstin'));
  assert.ok(sentPayloads[3]?.html?.includes('Fallback plain text'));
});
