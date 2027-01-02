import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test, { afterEach } from 'node:test';
import express, { type RequestHandler } from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../context/ToastContext.tsx';
import { WhatsAppIntegrationCard } from '../components/settings/WhatsAppIntegrationCard.tsx';
import { ManualWhatsAppBuilderModal } from '../components/whatsapp/ManualWhatsAppBuilderModal.tsx';
import {
  buildManualPaymentReceiptWhatsappText,
  buildUniversalGroupTemplateText,
  buildWhatsAppDirectShareUrl,
  buildWhatsAppGroupShareUrl,
  estimateMonthlyWhatsAppCost,
  type ManualTemplatesContextPayload,
} from '../lib/whatsappTemplates.ts';
import {
  resolveWhatsAppTrialCredits,
  resolveWhatsAppUnitPricePaise,
} from './whatsappBillingConfig.ts';
import {
  getWhatsAppAutomationSkipReason,
  processNotificationOutboxWithRepository,
  type NotificationContext,
  type NotificationOutboxRepository,
  type NotificationOutboxWorkItem,
} from './notificationOutboxWorker.ts';
import type { NotificationProviders } from './notificationProviders.ts';
import type { WhatsAppRouterDeps } from './routes/whatsapp.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_PORT = '1';
process.env.SQL_DB_NAME = 'whatsapp_automation_test_unused';
process.env.SQL_USER = 'whatsapp_automation_test_unused';
process.env.SQL_PASSWORD = 'whatsapp_automation_test_unused';

const [{ createWhatsAppRouter }] = await Promise.all([import('./routes/whatsapp.ts')]);

let activeServer: Server | null = null;

afterEach(async () => {
  if (activeServer) {
    const server = activeServer;
    activeServer = null;
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
});

test('Cost Estimator math & WHATSAPP_UNIT_PRICE_PAISE / WHATSAPP_TRIAL_CREDITS env helpers', () => {
  assert.equal(resolveWhatsAppUnitPricePaise({}), 14);
  assert.equal(resolveWhatsAppUnitPricePaise({ WHATSAPP_UNIT_PRICE_PAISE: '18' }), 18);
  assert.equal(resolveWhatsAppTrialCredits({}), 0);
  assert.equal(resolveWhatsAppTrialCredits({ WHATSAPP_TRIAL_CREDITS: '25' }), 25);

  const estimate250 = estimateMonthlyWhatsAppCost({
    residentCount: 250,
    triggers: {
      rentReminder: true,
      paymentReceipt: true,
      overdueReminder: false,
      proofRejectedOrReversed: false,
      tenantInvite: false,
    },
    unitPricePaise: 14,
  });

  assert.equal(estimate250.enabledTriggerCount, 2);
  assert.equal(estimate250.estimatedMessagesPerMonth, 500);
  assert.equal(estimate250.estimatedMonthlyPaise, 7000);
  assert.equal(estimate250.estimatedMonthlyRupees, 70);
  assert.equal(estimate250.formattedMonthlyInr, '₹70');
});

test('Outbox worker skips all org WhatsApp notifications when whatsappAutomationEnabled is false (₹0 deduction, 0 Cloud API calls)', async () => {
  const now = new Date('2027-01-10T10:00:00.000Z');
  const workItems: NotificationOutboxWorkItem[] = [
    {
      id: 101,
      organizationId: 1,
      notificationType: 'RENT_REMINDER',
      propertyId: 10,
      tenantId: 20,
      invoiceId: 30,
      channel: 'WHATSAPP',
      idempotencyKey: 'rent-101',
      payload: { invoiceId: 30, reminderKind: 'BEFORE_DUE' },
      status: 'PENDING',
      attemptCount: 0,
      nextAttemptAt: new Date('2027-01-10T09:00:00.000Z'),
      updatedAt: now,
    },
    {
      id: 102,
      organizationId: 1,
      notificationType: 'PAYMENT_RECEIPT',
      propertyId: 10,
      tenantId: 20,
      invoiceId: 30,
      channel: 'WHATSAPP',
      idempotencyKey: 'rcpt-102',
      payload: null,
      payloadJson: { recipient: '9848012345', amountPaid: 6000 },
      status: 'PENDING',
      attemptCount: 0,
      nextAttemptAt: new Date('2027-01-10T09:00:00.000Z'),
      updatedAt: now,
    },
    {
      id: 103,
      organizationId: 1,
      notificationType: 'SUBSCRIPTION_ALERT',
      propertyId: null,
      tenantId: null,
      invoiceId: null,
      channel: 'WHATSAPP',
      idempotencyKey: 'sub-103',
      payload: null,
      payloadJson: { recipient: '9848099999', subject: 'Plan Renewal' },
      status: 'PENDING',
      attemptCount: 0,
      nextAttemptAt: new Date('2027-01-10T09:00:00.000Z'),
      updatedAt: now,
    },
  ];

  const skippedReasons: Array<{ id: number; reason: string }> = [];
  let prepareDispatchCalls = 0;
  let providerCalls = 0;
  let subscriptionProviderCalls = 0;

  const repository: NotificationOutboxRepository = {
    findCandidates: async () => workItems,
    claim: async (candidate) => candidate,
    markUnknown: async () => true,
    loadContext: async (): Promise<NotificationContext> => ({
      organization: {
        whatsappAutomationEnabled: false,
        whatsappAutomationTriggers: {
          rentReminder: true,
          paymentReceipt: true,
          overdueReminder: true,
          proofRejectedOrReversed: true,
          tenantInvite: false,
        },
      },
      property: {
        id: 10,
        organizationId: 1,
        name: 'Sri Sai Hostel',
        automationEnabled: true,
        logbookActivatedAt: new Date('2026-01-01T00:00:00.000Z'),
        logbookActivatedByUserId: 1,
        deletedAt: null,
        recordStatus: 'ACTIVE',
      },
      invoice: {
        id: 30,
        organizationId: 1,
        propertyId: 10,
        tenantId: 20,
        invoiceNumber: 'INV-30',
        amount: 6000,
        dueDate: '2027-01-15',
        source: 'NORMAL',
        createdAt: new Date('2026-06-01T00:00:00.000Z'),
      },
      tenant: {
        id: 20,
        organizationId: 1,
        propertyId: 10,
        userId: null,
        status: 'ACTIVE',
        email: null,
        phone: '9848012345',
        deletedAt: null,
        emailNotificationConsent: false,
        emailNotificationConsentAt: null,
        emailNotificationOptOutAt: null,
        whatsappNotificationConsent: true,
        whatsappNotificationConsentAt: new Date('2026-01-01T00:00:00.000Z'),
        whatsappNotificationOptOutAt: null,
        recordSource: 'LIVE',
      },
      approvedPayments: [],
      notificationPrefs: null,
    }),
    markSkipped: async (claimed, reason) => {
      skippedReasons.push({ id: claimed.id, reason });
      return true;
    },
    prepareDispatch: async () => {
      prepareDispatchCalls += 1;
      return {
        allowed: true,
        fundingSource: 'OWNER',
        billingStatus: 'RECORDED',
        pricingRuleId: 1,
        providerCostPaise: 14n,
        customerChargePaise: 14n,
      };
    },
    persistOutcome: async () => true,
  };

  const providers: NotificationProviders = {
    email: async () => {
      throw new Error('Should not send email');
    },
    whatsapp: async (input) => {
      if (input.notificationType === 'SUBSCRIPTION_ALERT') {
        subscriptionProviderCalls += 1;
      } else {
        providerCalls += 1;
      }
      return { kind: 'accepted', channel: 'whatsapp', messageId: 'wa-1' };
    },
  };

  const result = await processNotificationOutboxWithRepository(repository, providers, now, 10);
  assert.equal(result.skippedCount, 2);
  assert.equal(result.sentCount, 1);
  assert.deepEqual(skippedReasons, [
    { id: 101, reason: 'WHATSAPP_AUTOMATION_OFF' },
    { id: 102, reason: 'WHATSAPP_AUTOMATION_OFF' },
  ]);
  assert.equal(providerCalls, 0);
  assert.equal(subscriptionProviderCalls, 1);
  // Only SUBSCRIPTION_ALERT reached prepareDispatch (not RENT_REMINDER or PAYMENT_RECEIPT)
  assert.equal(prepareDispatchCalls, 1);
});

test('getWhatsAppAutomationSkipReason honors individual triggers when whatsappAutomationEnabled is true', () => {
  const orgOn = {
    whatsappAutomationEnabled: true,
    whatsappAutomationTriggers: {
      rentReminder: true,
      paymentReceipt: false,
      overdueReminder: false,
      proofRejectedOrReversed: true,
      tenantInvite: false,
    },
  };

  assert.equal(getWhatsAppAutomationSkipReason(orgOn, 'RENT_REMINDER', { invoiceId: 30, reminderKind: 'BEFORE_DUE' }, null), null);
  assert.equal(
    getWhatsAppAutomationSkipReason(orgOn, 'RENT_REMINDER', { invoiceId: 30, reminderKind: 'OVERDUE' }, null),
    'WHATSAPP_AUTOMATION_TRIGGER_DISABLED'
  );
  assert.equal(
    getWhatsAppAutomationSkipReason(orgOn, 'PAYMENT_RECEIPT', null, null),
    'WHATSAPP_AUTOMATION_TRIGGER_DISABLED'
  );
  assert.equal(getWhatsAppAutomationSkipReason(orgOn, 'PROOF_REJECTED', null, null), null);
  assert.equal(
    getWhatsAppAutomationSkipReason(orgOn, 'TENANT_INVITATION', null, null),
    'WHATSAPP_AUTOMATION_TRIGGER_DISABLED'
  );
  assert.equal(getWhatsAppAutomationSkipReason(orgOn, 'SUBSCRIPTION_ALERT', null, null), null);
});

test('Universal Group Message Builder generates privacy modes (GENERAL, ROOMS_ONLY, NAMES_AND_ROOMS) & wa.me links', () => {
  const sampleContext: ManualTemplatesContextPayload = {
    organizationName: 'Sri Sai Hostels',
    upiId: 'srisai@okicici',
    upiPayeeName: 'Sri Sai Boys Hostel',
    selectedPropertyId: 1,
    properties: [
      {
        id: 1,
        name: 'Sri Sai Boys Hostel',
        slug: 'sri-sai-boys',
        joinCode: '4821',
        selfRegistrationEnabled: true,
        activeResidentsCount: 30,
        pendingAmount: 12000,
        pendingResidentsCount: 2,
      },
    ],
    roomsWithDue: [
      {
        roomId: 10,
        roomNumber: '101',
        floorNumber: 1,
        propertyId: 1,
        propertyName: 'Sri Sai Boys Hostel',
        pendingCount: 2,
        pendingAmount: 12000,
        tenants: [
          { id: 1, name: 'Ravi Kumar', phone: '9848011111', balanceDue: 6000, earliestDueDate: '2027-01-05' },
          { id: 2, name: 'Suresh Babu', phone: '9848022222', balanceDue: 6000, earliestDueDate: '2027-01-05' },
        ],
      },
    ],
    pendingStudents: [
      {
        id: 1,
        name: 'Ravi Kumar',
        phone: '9848011111',
        roomNumber: '101',
        floorNumber: 1,
        propertyId: 1,
        propertyName: 'Sri Sai Boys Hostel',
        balanceDue: 6000,
        dueInvoicesCount: 1,
      },
    ],
    allActiveStudentsCount: 30,
  };

  const roomsOnlyMsg = buildUniversalGroupTemplateText({
    templateId: 'PENDING_FOLLOWUP',
    privacyMode: 'ROOMS_ONLY',
    context: sampleContext,
    appOrigin: 'https://pgmantra.in',
    monthLabel: 'January 2027',
  });
  assert.match(roomsOnlyMsg, /Room 101/);
  assert.match(roomsOnlyMsg, /₹12,000 pending/);
  assert.doesNotMatch(roomsOnlyMsg, /Ravi Kumar/);

  const generalMsg = buildUniversalGroupTemplateText({
    templateId: 'PENDING_FOLLOWUP',
    privacyMode: 'GENERAL',
    context: sampleContext,
    appOrigin: 'https://pgmantra.in',
    monthLabel: 'January 2027',
  });
  assert.doesNotMatch(generalMsg, /Room 101/);
  assert.doesNotMatch(generalMsg, /Ravi Kumar/);

  const namesAndRoomsMsg = buildUniversalGroupTemplateText({
    templateId: 'PENDING_FOLLOWUP',
    privacyMode: 'NAMES_AND_ROOMS',
    context: sampleContext,
    appOrigin: 'https://pgmantra.in',
  });
  assert.match(namesAndRoomsMsg, /Ravi Kumar \(Room 101\) — ₹6,000/);

  const selfRegMsg = buildUniversalGroupTemplateText({
    templateId: 'SELF_REGISTRATION',
    privacyMode: 'ROOMS_ONLY',
    context: sampleContext,
    appOrigin: 'https://pgmantra.in',
  });
  assert.match(selfRegMsg, /https:\/\/pgmantra\.in\/join\/sri-sai-boys/);
  assert.match(selfRegMsg, /4821/);

  const groupUrl = buildWhatsAppGroupShareUrl(roomsOnlyMsg);
  assert.ok(groupUrl.startsWith('https://wa.me/?text='));

  const directUrl = buildWhatsAppDirectShareUrl(
    '9848011111',
    buildManualPaymentReceiptWhatsappText({
      tenantName: 'Ravi Kumar',
      propertyName: 'Sri Sai Boys Hostel',
      amount: 3000,
      method: 'CASH',
      remainingBalance: 3000,
      confirmUrl: 'https://pgmantra.in/receipt-confirm?token=abc',
    })
  );
  assert.ok(directUrl?.startsWith('https://wa.me/919848011111?text='));
});

test('WhatsApp router exposes status automation fields, PATCH /automation, and GET /manual-templates/context', async () => {
  let state = {
    whatsappAutomationEnabled: false,
    whatsappAutomationTriggers: {
      rentReminder: true,
      paymentReceipt: true,
      overdueReminder: true,
      proofRejectedOrReversed: true,
      tenantInvite: false,
    },
    activeResidentsCount: 42,
  };

  const app = express();
  app.use(express.json());
  const authenticate: RequestHandler = (req, _res, next) => {
    const roleHeader = req.headers['x-test-role'];
    const role = roleHeader === 'MANAGER' ? 'MANAGER' : 'OWNER';
    (req as express.Request & { user?: unknown }).user = {
      id: 7,
      organizationId: 1,
      role,
      name: 'Owner User',
      email: 'owner@pgmantra.in',
      phone: '9848012345',
      assignedPropertyIds: [],
    };
    next();
  };

  const deps: WhatsAppRouterDeps = {
    authenticate,
    environment: { WHATSAPP_UNIT_PRICE_PAISE: '14', WHATSAPP_FREE_ALLOWANCE: '0' },
    getQuotaSnapshot: async () => ({
      freeMessagesTotal: 0,
      freeMessagesUsed: 0,
      freeMessagesRemaining: 0,
      walletAvailablePaise: 0n,
      perMessageCostPaise: 14n,
    }),
    getAutomationState: async () => state,
    updateAutomationState: async (_orgId, patch) => {
      state = {
        ...state,
        ...(patch.whatsappAutomationEnabled !== undefined
          ? { whatsappAutomationEnabled: patch.whatsappAutomationEnabled }
          : {}),
        whatsappAutomationTriggers: {
          ...state.whatsappAutomationTriggers,
          ...(patch.whatsappAutomationTriggers ?? {}),
        },
      };
      return state;
    },
    getManualTemplatesContext: async () => ({
      organizationName: 'Sri Sai Hostels',
      upiId: 'srisai@okicici',
      upiPayeeName: 'Sri Sai Boys Hostel',
      selectedPropertyId: 1,
      properties: [],
      roomsWithDue: [],
      pendingStudents: [],
      allActiveStudentsCount: 42,
    }),
  };

  app.use('/api/whatsapp', createWhatsAppRouter(deps));
  activeServer = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = activeServer.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}/api/whatsapp`;

  const statusRes = await fetch(`${baseUrl}/status`);
  assert.equal(statusRes.status, 200);
  const statusBody = (await statusRes.json()) as {
    whatsappAutomationEnabled: boolean;
    whatsappUnitPricePaise: number;
    activeResidentsCount: number;
    freeMessagesTotal: number;
  };
  assert.equal(statusBody.whatsappAutomationEnabled, false);
  assert.equal(statusBody.whatsappUnitPricePaise, 14);
  assert.equal(statusBody.activeResidentsCount, 42);
  assert.equal(statusBody.freeMessagesTotal, 0);

  const patchRes = await fetch(`${baseUrl}/automation`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      whatsappAutomationEnabled: true,
      whatsappAutomationTriggers: { tenantInvite: true },
    }),
  });
  assert.equal(patchRes.status, 200);
  const patchBody = (await patchRes.json()) as {
    ok: boolean;
    whatsappAutomationEnabled: boolean;
    whatsappAutomationTriggers: { tenantInvite: boolean; rentReminder: boolean };
  };
  assert.equal(patchBody.ok, true);
  assert.equal(patchBody.whatsappAutomationEnabled, true);
  assert.equal(patchBody.whatsappAutomationTriggers.tenantInvite, true);
  assert.equal(patchBody.whatsappAutomationTriggers.rentReminder, true);

  const managerPatchRes = await fetch(`${baseUrl}/automation`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'x-test-role': 'MANAGER' },
    body: JSON.stringify({ whatsappAutomationEnabled: false }),
  });
  assert.equal(managerPatchRes.status, 403);

  const ctxRes = await fetch(`${baseUrl}/manual-templates/context`, {
    headers: { 'x-test-role': 'MANAGER' },
  });
  assert.equal(ctxRes.status, 200);
  const ctxBody = (await ctxRes.json()) as ManualTemplatesContextPayload;
  assert.equal(ctxBody.organizationName, 'Sri Sai Hostels');
  assert.equal(ctxBody.allActiveStudentsCount, 42);
});

test('WhatsAppIntegrationCard and ManualWhatsAppBuilderModal render cleanly under React SSR', () => {
  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(
        ToastProvider,
        null,
        React.createElement(WhatsAppIntegrationCard),
        React.createElement(ManualWhatsAppBuilderModal, {
          open: false,
          onClose: () => undefined,
        })
      )
    )
  );
  assert.match(html, /WhatsApp Notifications/);
  assert.match(html, /WhatsApp Group Message \(Free\)/);
  assert.doesNotMatch(html, /150 monthly free/);
});
