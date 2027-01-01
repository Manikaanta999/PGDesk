import assert from 'node:assert/strict';
import test from 'node:test';
import type { Server } from 'node:http';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'historical_logbook_test_unused';
process.env.SQL_USER = 'historical_logbook_test_unused';
process.env.SQL_PASSWORD = 'historical_logbook_test_unused';

const [
  schema,
  policy,
  { isLogbookAutomationActive },
  { processNotificationOutboxWithRepository },
  { createHistoricalPropertyHandlers, createRoomAndBedMutationHandlers },
  {
    createAdmitTenantHandler,
    createHistoricalStayHandlers,
    createUpdateTenantHandler,
    createUpdateTenantKycStatusHandler,
  },
  { createGetBillingInvoicesHandler, createReversePaymentHandler, createGetInvoiceReceiptPdfHandler },
  { createDashboardRouter },
  { createPlatformMetricsHandler },
  { createPostComplaintHandler, createGetExpensesHandler, createPostExpenseHandler },
  { createExpenseRecord },
  { addRoomBeds, setRoomCapacity, RoomCapacityError },
  { PLATFORM_ORG_SLUG },
  { PgDialect },
  { DueSplitBadges },
] = await Promise.all([
  import('../db/schema.ts'),
  import('./historicalLogbookPolicy.ts'),
  import('./logbookSetupPolicy.ts'),
  import('./notificationOutboxWorker.ts'),
  import('./routes/properties.ts'),
  import('./routes/tenants.ts'),
  import('./routes/billing.ts'),
  import('./routes/dashboard.ts'),
  import('./routes/platformBusiness.ts'),
  import('./routes/operations.ts'),
  import('./expenseLedger.ts'),
  import('./roomCapacity.ts'),
  import('../lib/platformAuth.ts'),
  import('drizzle-orm/pg-core'),
  import('../components/billing/DueSplitBadges.tsx'),
]);

function startServer(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0);
    server.once('listening', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Invalid test server address'));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
    server.once('error', reject);
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

function createHistoricalMockDb(seed: {
  orgs?: Array<Record<string, any>>;
  properties?: Array<Record<string, any>>;
  tenants?: Array<Record<string, any>>;
  beds?: Array<Record<string, any>>;
  invoices?: Array<Record<string, any>>;
  payments?: Array<Record<string, any>>;
}) {
  const state = {
    orgs: (seed.orgs ?? []).map((o) => ({ ...o })),
    properties: (seed.properties ?? []).map((p) => ({ ...p })),
    tenants: (seed.tenants ?? []).map((t) => ({ ...t })),
    beds: (seed.beds ?? []).map((b) => ({ ...b })),
    invoices: (seed.invoices ?? []).map((i) => ({ ...i })),
    payments: (seed.payments ?? []).map((p) => ({ ...p })),
    audits: [] as Array<Record<string, any>>,
    nextIds: { property: 200, tenant: 300, invoice: 400, payment: 500 },
  };

  function rowsForTable(table: unknown): Array<Record<string, any>> {
    if (table === schema.organizations) return state.orgs;
    if (table === schema.properties) return state.properties;
    if (table === schema.tenants) return state.tenants;
    if (table === schema.beds) return state.beds;
    if (table === schema.invoices) return state.invoices;
    if (table === schema.payments) return state.payments;
    throw new Error('Unexpected table queried in historicalLogbookPhase4 mock');
  }

  function makeExecutor(
    onSelect: (table: unknown, projection: any) => any[],
    requestedPropIdRef?: () => number | undefined,
    requestedTenantIdRef?: () => number | undefined
  ) {
    const tx = {
      select(projection?: any) {
        return {
          from(table: unknown) {
            const chain: any = {
              where() {
                return chain;
              },
              for() {
                return chain;
              },
              limit(n: number) {
                return Promise.resolve(onSelect(table, projection).slice(0, n));
              },
              then(resolve: (value: any) => any, reject?: (err: unknown) => any) {
                return Promise.resolve(onSelect(table, projection)).then(resolve, reject);
              },
            };
            return chain;
          },
        };
      },
      insert(table: unknown) {
        return {
          values(vals: Record<string, any>) {
            let created: Record<string, any>;
            if (table === schema.properties) {
              created = { id: state.nextIds.property++, deletedAt: null, ...vals };
              state.properties.push(created);
            } else if (table === schema.tenants) {
              created = { id: state.nextIds.tenant++, deletedAt: null, ...vals };
              state.tenants.push(created);
            } else if (table === schema.invoices) {
              created = { id: state.nextIds.invoice++, ...vals };
              state.invoices.push(created);
            } else if (table === schema.payments) {
              created = { id: state.nextIds.payment++, ...vals };
              state.payments.push(created);
            } else {
              throw new Error('Unexpected table inserted in historicalLogbookPhase4 mock');
            }
            return {
              returning() {
                return Promise.resolve([created]);
              },
            };
          },
        };
      },
      update(table: unknown) {
        return {
          set(patch: Record<string, any>) {
            return {
              where() {
                return {
                  returning() {
                    if (table === schema.organizations) {
                      const org = state.orgs[0];
                      if (!org) return Promise.resolve([]);
                      org.invoiceSeq = (org.invoiceSeq ?? 0) + 1;
                      return Promise.resolve([{ invoiceSeq: org.invoiceSeq }]);
                    }
                    if (table === schema.properties) {
                      const propId = requestedPropIdRef ? requestedPropIdRef() : undefined;
                      const prop = state.properties.find((p) => propId === undefined || p.id === propId) ?? state.properties[0];
                      if (!prop) return Promise.resolve([]);
                      Object.assign(prop, patch);
                      return Promise.resolve([prop]);
                    }
                    if (table === schema.tenants) {
                      const tenantId = requestedTenantIdRef ? requestedTenantIdRef() : undefined;
                      const tenant = state.tenants.find((t) => tenantId === undefined || t.id === tenantId) ?? state.tenants[0];
                      if (!tenant) return Promise.resolve([]);
                      Object.assign(tenant, patch);
                      return Promise.resolve([tenant]);
                    }
                    return Promise.resolve([]);
                  },
                };
              },
            };
          },
        };
      },
    };
    return tx;
  }

  return {
    state,
    buildDb(
      userOrgIdRef: () => number,
      requestedPropIdRef?: () => number | undefined,
      requestedTenantIdRef?: () => number | undefined
    ) {
      const selectRows = (table: unknown, projection: any) => {
        const orgId = userOrgIdRef();
        if (table === schema.organizations) {
          return state.orgs.filter((o) => o.id === orgId);
        }
        if (table === schema.properties) {
          const propId = requestedPropIdRef ? requestedPropIdRef() : undefined;
          const matches = state.properties.filter(
            (p) => p.organizationId === orgId && !p.deletedAt && (propId === undefined || p.id === propId)
          );
          if (projection && 'total' in projection) {
            return [{ total: state.properties.filter((p) => p.organizationId === orgId && !p.deletedAt && (p.recordStatus ?? 'ACTIVE') === 'ACTIVE').length }];
          }
          return matches;
        }
        if (table === schema.tenants) {
          if (projection && 'total' in projection) {
            const propId = requestedPropIdRef ? requestedPropIdRef() : undefined;
            const total = state.tenants.filter(
              (t) =>
                t.organizationId === orgId &&
                (propId === undefined || t.propertyId === propId) &&
                !t.deletedAt &&
                (t.recordSource ?? 'LIVE') === 'LIVE' &&
                (t.status === 'ACTIVE' || t.status === 'NOTICE')
            ).length;
            return [{ total }];
          }
          const tenantId = requestedTenantIdRef ? requestedTenantIdRef() : undefined;
          return state.tenants.filter(
            (t) => t.organizationId === orgId && !t.deletedAt && (tenantId === undefined || t.id === tenantId)
          );
        }
        if (table === schema.beds) {
          const propId = requestedPropIdRef ? requestedPropIdRef() : undefined;
          const total = state.beds.filter(
            (b) => b.organizationId === orgId && (propId === undefined || b.propertyId === propId) && b.status === 'OCCUPIED'
          ).length;
          return [{ total }];
        }
        return rowsForTable(table);
      };

      const executor = makeExecutor(selectRows, requestedPropIdRef, requestedTenantIdRef);
      return {
        ...executor,
        async transaction<T>(cb: (tx: any) => Promise<T>): Promise<T> {
          return cb(executor);
        },
      };
    },
    async auditWriter(_tx: unknown, entry: Record<string, any>) {
      state.audits.push(entry);
    },
  };
}

test('historicalLogbookPolicy enforces schema, non-occupancy defaults, notification suppression, and archive gates', () => {
  const badDates = policy.createHistoricalStaySchema.safeParse({
    propertyId: 10,
    name: 'Ramesh Kumar',
    joinDate: '2025-05-01',
    leaveDate: '2025-04-30',
  });
  assert.equal(badDates.success, false);

  const valid = policy.createHistoricalStaySchema.parse({
    propertyId: 10,
    name: 'Ramesh Kumar',
    phone: '9876543210',
    joinDate: '2024-06-01',
    leaveDate: '2025-03-15',
    monthlyRent: null,
    historicalRoomNumber: '204',
    historicalBedLabel: 'B2',
    notes: 'Old register stay',
    historicalPaymentNotes: 'Settled all months before leaving',
    historicalPayments: [{ amount: 18000, paidAt: '2025-03-15', method: 'CASH', reference: 'REG-24' }],
  });
  assert.equal(valid.monthlyRent, null);

  const values = policy.buildHistoricalTenantValues({
    organizationId: 1,
    propertyId: 10,
    name: valid.name,
    phone: valid.phone,
    email: null,
    joinDate: valid.joinDate,
    leaveDate: valid.leaveDate,
    monthlyRent: valid.monthlyRent,
    historicalRoomNumber: valid.historicalRoomNumber,
    historicalBedLabel: valid.historicalBedLabel,
    notes: valid.notes,
    historicalPaymentNotes: valid.historicalPaymentNotes,
  });

  assert.equal(values.bedId, null);
  assert.equal(values.status, 'LEFT');
  assert.equal(values.recordSource, 'HISTORICAL_IMPORT');
  assert.equal(values.securityDeposit, 0);
  assert.equal(values.monthlyRent, null);
  assert.equal(values.emailNotificationConsent, false);
  assert.equal(values.emailNotificationConsentAt, null);
  assert.equal(values.emailNotificationOptOutAt, null);
  assert.equal(values.whatsappNotificationConsent, false);
  assert.equal(values.whatsappNotificationConsentAt, null);
  assert.equal(values.whatsappNotificationOptOutAt, null);

  assert.equal(
    policy.canTenantReceiveNotifications({ recordSource: 'HISTORICAL_IMPORT', status: 'LEFT', deletedAt: null }),
    false
  );
  assert.equal(
    policy.canTenantReceiveNotifications({ recordSource: 'LIVE', status: 'LEFT', deletedAt: null }),
    false
  );
  assert.equal(
    policy.canTenantReceiveNotifications({ recordSource: 'LIVE', status: 'ACTIVE', deletedAt: null }),
    true
  );
  assert.equal(policy.isActiveHostelProperty({ recordStatus: 'ARCHIVED', deletedAt: null }), false);
  assert.equal(policy.isArchivedHostelProperty({ recordStatus: 'ARCHIVED', deletedAt: null }), true);

  assert.equal(policy.canPropertyBeArchived({ activeLiveTenants: 1, occupiedBeds: 0 }).allowed, false);
  assert.equal(policy.canPropertyBeArchived({ activeLiveTenants: 0, occupiedBeds: 2 }).allowed, false);
  assert.equal(policy.canPropertyBeArchived({ activeLiveTenants: 0, occupiedBeds: 0 }).allowed, true);
});

test('archived hostels disable Logbook automation and outbox suppresses reminders and notices for historical stays', async () => {
  assert.equal(
    isLogbookAutomationActive({
      automationEnabled: true,
      logbookActivatedAt: new Date('2025-01-01T00:00:00.000Z'),
      logbookActivatedByUserId: 9,
      recordStatus: 'ARCHIVED',
      deletedAt: null,
    }),
    false
  );
  assert.equal(
    isLogbookAutomationActive({
      automationEnabled: true,
      logbookActivatedAt: new Date('2025-01-01T00:00:00.000Z'),
      logbookActivatedByUserId: 9,
      recordStatus: 'ACTIVE',
      deletedAt: null,
    }),
    true
  );

  const now = new Date('2026-03-11T00:00:00.000Z');
  const old = new Date('2026-03-10T00:00:00.000Z');
  const skipped: string[] = [];
  const updates: Array<any> = [];
  let sendCount = 0;

  const workItems: any[] = [
    {
      id: 101,
      organizationId: 3,
      notificationType: 'RENT_REMINDER',
      propertyId: 5,
      tenantId: 9,
      invoiceId: 11,
      channel: 'WHATSAPP',
      idempotencyKey: 'hist-rent-skip',
      payloadJson: { invoiceId: 11, reminderKind: 'BEFORE_DUE' },
      status: 'PENDING',
      attemptCount: 0,
      nextAttemptAt: old,
      updatedAt: old,
    },
    {
      id: 102,
      organizationId: 3,
      notificationType: 'GENERAL',
      propertyId: 6,
      tenantId: 10,
      invoiceId: null,
      channel: 'WHATSAPP',
      idempotencyKey: 'arch-prop-skip',
      payloadJson: { recipient: '+919876543210', message: 'Test' },
      status: 'PENDING',
      attemptCount: 0,
      nextAttemptAt: old,
      updatedAt: old,
    },
  ];

  const contexts: Record<number, any> = {
    101: {
      property: {
        id: 5,
        organizationId: 3,
        name: 'Live PG',
        automationEnabled: true,
        logbookActivatedAt: old,
        logbookActivatedByUserId: 2,
        recordStatus: 'ACTIVE',
        deletedAt: null,
      },
      invoice: {
        id: 11,
        organizationId: 3,
        propertyId: 5,
        tenantId: 9,
        invoiceNumber: 'PGD-11',
        amount: 6000,
        dueDate: '2026-03-14',
        source: 'OPENING_BALANCE',
        createdAt: old,
      },
      tenant: {
        id: 9,
        organizationId: 3,
        propertyId: 5,
        userId: null,
        status: 'LEFT',
        recordSource: 'HISTORICAL_IMPORT',
        email: 'old@example.invalid',
        phone: '+919876543210',
        deletedAt: null,
        emailNotificationConsent: false,
        emailNotificationConsentAt: null,
        emailNotificationOptOutAt: old,
        whatsappNotificationConsent: false,
        whatsappNotificationConsentAt: null,
        whatsappNotificationOptOutAt: old,
      },
      approvedPayments: [],
      notificationPrefs: { hostelNotices: true, rentReminders: true, complaintUpdates: true, securityAlerts: true },
    },
    102: {
      property: {
        id: 6,
        organizationId: 3,
        name: 'Closed Branch',
        automationEnabled: false,
        logbookActivatedAt: null,
        logbookActivatedByUserId: null,
        recordStatus: 'ARCHIVED',
        deletedAt: null,
      },
      invoice: null,
      tenant: {
        id: 10,
        organizationId: 3,
        propertyId: 6,
        userId: null,
        status: 'ACTIVE',
        recordSource: 'LIVE',
        email: null,
        phone: '+919876543210',
        deletedAt: null,
        emailNotificationConsent: false,
        emailNotificationConsentAt: null,
        emailNotificationOptOutAt: null,
        whatsappNotificationConsent: true,
        whatsappNotificationConsentAt: old,
        whatsappNotificationOptOutAt: null,
      },
      approvedPayments: [],
      notificationPrefs: { hostelNotices: true, rentReminders: true, complaintUpdates: true, securityAlerts: true },
    },
  };

  let claimedOnce = false;
  const repo = {
    findCandidates: async () => {
      if (claimedOnce) return [];
      claimedOnce = true;
      return workItems;
    },
    claim: async (candidate: any) => ({
      ...candidate,
      status: 'PROCESSING',
      attemptCount: candidate.attemptCount + 1,
      updatedAt: now,
    }),
    loadContext: async (item: any) => contexts[item.id],
    markSkipped: async (_claimed: any, reason: string) => {
      skipped.push(reason);
      return true;
    },
    markUnknown: async () => true,
    persistOutcome: async (claimed: any, update: any) => {
      updates.push({ claimed, update });
      return true;
    },
  };

  const providers = {
    email: async () => ({ kind: 'unavailable' as const, channel: 'none' as const, reason: 'disabled' }),
    whatsapp: async () => {
      sendCount += 1;
      return { kind: 'accepted' as const, channel: 'meta_whatsapp' as const, messageId: 'unexpected' };
    },
  };

  const result = await processNotificationOutboxWithRepository(repo as any, providers as any, now);

  assert.equal(sendCount, 0);
  assert.equal(result.skippedCount, 2);
  assert.equal(result.sentCount, 0);
  assert.equal(skipped.length, 2);
  assert.equal(updates.length, 0);
});

test('POST & PATCH /api/tenants/historical support archived/active hostels, distinguish historical payments, block LIVE edits, and isolate orgs/managers', async () => {
  const mock = createHistoricalMockDb({
    orgs: [{ id: 1, invoiceSeq: 5 }],
    properties: [
      { id: 10, organizationId: 1, name: 'Closed Annex', recordStatus: 'ARCHIVED', deletedAt: null },
      { id: 20, organizationId: 2, name: 'Other Org PG', recordStatus: 'ACTIVE', deletedAt: null },
    ],
    tenants: [
      {
        id: 50,
        organizationId: 1,
        propertyId: 10,
        name: 'Existing Live Tenant',
        recordSource: 'LIVE',
        status: 'ACTIVE',
        deletedAt: null,
      },
    ],
    beds: [{ id: 90, organizationId: 1, propertyId: 10, status: 'VACANT' }],
  });

  let currentUser: any = {
    id: 7,
    name: 'Owner',
    role: 'OWNER',
    organizationId: 1,
    assignedPropertyIds: [],
    organizationPropertyIds: [10],
  };
  let reqPropId: number | undefined;
  let reqTenantId: number | undefined;

  const database = mock.buildDb(
    () => currentUser.organizationId,
    () => reqPropId!,
    () => reqTenantId!
  );
  const { createHistoricalStayHandler, updateHistoricalStayHandler } = createHistoricalStayHandlers({
    database: database as any,
    auditWriter: mock.auditWriter as any,
  });

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = currentUser;
    reqPropId = req.body?.propertyId ? Number(req.body.propertyId) : undefined;
    reqTenantId = undefined;
    next();
  });
  app.post('/api/tenants/historical', createHistoricalStayHandler as any);
  app.patch('/api/tenants/historical/:id', (req: any, res, next) => {
    reqTenantId = Number(req.params.id);
    return updateHistoricalStayHandler(req, res).catch(next);
  });

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Create historical stay with optional payment on archived property
    const createRes = await fetch(`${baseUrl}/api/tenants/historical`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        propertyId: 10,
        name: 'Suresh Babu',
        phone: '9988776655',
        joinDate: '2024-07-01',
        leaveDate: '2025-02-28',
        monthlyRent: null,
        historicalRoomNumber: '101',
        historicalBedLabel: 'Bed A',
        notes: 'Brought forward from paper logbook',
        historicalPaymentNotes: 'Settled Rs 24,000 in cash',
        historicalPayments: [{ amount: 24000, paidAt: '2025-02-28', method: 'CASH', reference: 'BOOK-09' }],
      }),
    });
    assert.equal(createRes.status, 201);
    const createdBody = (await createRes.json()) as any;
    assert.equal(createdBody.tenant.recordSource, 'HISTORICAL_IMPORT');
    assert.equal(createdBody.tenant.status, 'LEFT');
    assert.equal(createdBody.tenant.bedId, null);
    assert.equal(createdBody.tenant.monthlyRent, null);
    assert.equal(createdBody.tenant.emailNotificationConsent, false);
    assert.equal(createdBody.tenant.whatsappNotificationConsent, false);
    assert.equal(createdBody.invoice.source, 'OPENING_BALANCE');
    assert.equal(createdBody.invoice.status, 'PAID');
    assert.equal(createdBody.payments[0].source, 'HISTORICAL_IMPORT');
    assert.equal(mock.state.beds[0].status, 'VACANT');

    // 1b. Update created historical stay via PATCH /api/tenants/historical/:id
    const patchRes = await fetch(`${baseUrl}/api/tenants/historical/${createdBody.tenant.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Suresh Babu Updated',
        joinDate: '2024-07-01',
        leaveDate: '2025-02-28',
        monthlyRent: 6500,
        historicalRoomNumber: '102',
        notes: 'Corrected room number from physical register',
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchedBody = (await patchRes.json()) as any;
    assert.equal(patchedBody.tenant.name, 'Suresh Babu Updated');
    assert.equal(patchedBody.tenant.monthlyRent, 6500);
    assert.equal(patchedBody.tenant.historicalRoomNumber, '102');

    // 2. Patching a LIVE tenant via historical endpoint fails closed with 409
    const livePatchRes = await fetch(`${baseUrl}/api/tenants/historical/50`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Existing Live Tenant',
        joinDate: '2025-01-01',
        leaveDate: '2025-02-01',
      }),
    });
    assert.equal(livePatchRes.status, 409);

    // 3. Cross-organization property rejected (403 via propertyAccess guard; 404 via org-scoped DB check if bypassed)
    const crossOrgRes = await fetch(`${baseUrl}/api/tenants/historical`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        propertyId: 20,
        name: 'Intruder',
        joinDate: '2025-01-01',
        leaveDate: '2025-02-01',
      }),
    });
    assert.equal(crossOrgRes.status, 403);

    currentUser = { ...currentUser, organizationPropertyIds: [10, 20] };
    const crossOrgDbRes = await fetch(`${baseUrl}/api/tenants/historical`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        propertyId: 20,
        name: 'Intruder DB',
        joinDate: '2025-01-01',
        leaveDate: '2025-02-01',
      }),
    });
    assert.equal(crossOrgDbRes.status, 404);

    // 4. Unassigned manager rejected with 403
    currentUser = {
      id: 8,
      name: 'Manager',
      role: 'MANAGER',
      organizationId: 1,
      assignedPropertyIds: [999],
      organizationPropertyIds: [10],
    };
    const mgrDeniedRes = await fetch(`${baseUrl}/api/tenants/historical`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        propertyId: 10,
        name: 'Denied Resident',
        joinDate: '2025-01-01',
        leaveDate: '2025-02-01',
      }),
    });
    assert.equal(mgrDeniedRes.status, 403);
  } finally {
    await closeServer(server);
  }
});

test('Old/Closed hostels handlers enforce archive prerequisites, billing isolation defaults, plan limits on restore, and org isolation', async () => {
  const mock = createHistoricalMockDb({
    orgs: [
      {
        id: 1,
        planTier: 'STARTER',
        subscriptionStatus: 'TRIALING',
        trialEndsAt: new Date(Date.now() + 86_400_000),
      },
    ],
    properties: [
      {
        id: 10,
        organizationId: 1,
        name: 'Active Hostel One',
        recordStatus: 'ACTIVE',
        isPublic: true,
        automationEnabled: true,
        deletedAt: null,
      },
      {
        id: 20,
        organizationId: 2,
        name: 'Foreign Org Hostel',
        recordStatus: 'ACTIVE',
        isPublic: false,
        automationEnabled: false,
        deletedAt: null,
      },
    ],
    tenants: [
      {
        id: 100,
        organizationId: 1,
        propertyId: 10,
        recordSource: 'LIVE',
        status: 'ACTIVE',
        deletedAt: null,
      },
    ],
    beds: [{ id: 200, organizationId: 1, propertyId: 10, status: 'VACANT' }],
  });

  const currentUser = {
    id: 1,
    name: 'Owner',
    role: 'OWNER',
    organizationId: 1,
    assignedPropertyIds: [],
    organizationPropertyIds: [10],
  };
  let reqPropId: number | undefined;
  const database = mock.buildDb(
    () => currentUser.organizationId,
    () => reqPropId
  );

  const { createArchivedPropertyHandler, archivePropertyHandler, restorePropertyHandler } =
    createHistoricalPropertyHandlers({
      database: database as any,
      auditTxWriter: mock.auditWriter as any,
    });

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = {
      ...currentUser,
      organizationPropertyIds: mock.state.properties
        .filter((p) => p.organizationId === currentUser.organizationId && !p.deletedAt)
        .map((p) => p.id),
    };
    reqPropId = undefined;
    next();
  });
  app.post('/api/properties/historical', createArchivedPropertyHandler as any);
  app.post('/api/properties/:id/archive', (req: any, res, next) => {
    reqPropId = Number(req.params.id);
    return archivePropertyHandler(req, res).catch(next);
  });
  app.post('/api/properties/:id/restore', (req: any, res, next) => {
    reqPropId = Number(req.params.id);
    return restorePropertyHandler(req, res).catch(next);
  });

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Create archived hostel bypasses active property plan count and defaults to ARCHIVED/non-public/no-automation
    const createArchRes = await fetch(`${baseUrl}/api/properties/historical`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Old Boys Wing',
        city: 'Vijayawada',
        locality: 'Benz Circle',
        address: 'Closed in 2023',
        genderType: 'BOYS',
      }),
    });
    assert.equal(createArchRes.status, 201);
    const archBody = (await createArchRes.json()) as any;
    assert.equal(archBody.property.recordStatus, 'ARCHIVED');
    assert.equal(archBody.property.isPublic, false);
    assert.equal(archBody.property.automationEnabled, false);

    // 2. Archiving active hostel with live tenant is blocked with 409
    const blockedArchiveRes = await fetch(`${baseUrl}/api/properties/10/archive`, { method: 'POST' });
    assert.equal(blockedArchiveRes.status, 409);

    // Move out the live tenant and insert a historical stay instead -> archive succeeds!
    mock.state.tenants[0].status = 'LEFT';
    mock.state.tenants.push({
      id: 101,
      organizationId: 1,
      propertyId: 10,
      recordSource: 'HISTORICAL_IMPORT',
      status: 'LEFT',
      deletedAt: null,
    });

    const archiveRes = await fetch(`${baseUrl}/api/properties/10/archive`, { method: 'POST' });
    assert.equal(archiveRes.status, 200);
    const archivedBody = (await archiveRes.json()) as any;
    assert.equal(archivedBody.property.recordStatus, 'ARCHIVED');
    assert.equal(archivedBody.property.isPublic, false);
    assert.equal(archivedBody.property.automationEnabled, false);

    // 3. Cross-org archive fails closed (403)
    const foreignArchiveRes = await fetch(`${baseUrl}/api/properties/20/archive`, { method: 'POST' });
    assert.equal(foreignArchiveRes.status, 403);

    // 4. Restore archived hostel succeeds when under STARTER plan active property limit
    const prevSubs = process.env.SUBSCRIPTIONS_ENABLED;
    process.env.SUBSCRIPTIONS_ENABLED = 'true';
    try {
      const restoreRes = await fetch(`${baseUrl}/api/properties/10/restore`, { method: 'POST' });
      assert.equal(restoreRes.status, 200);
      const restoredBody = (await restoreRes.json()) as any;
      assert.equal(restoredBody.property.recordStatus, 'ACTIVE');

      // Now there is 1 active property (id 10); attempting to restore id 200 (another archived property) hits STARTER plan limit (403)
      const limitRestoreRes = await fetch(`${baseUrl}/api/properties/200/restore`, { method: 'POST' });
      assert.equal(limitRestoreRes.status, 403);
    } finally {
      if (prevSubs === undefined) delete process.env.SUBSCRIPTIONS_ENABLED;
      else process.env.SUBSCRIPTIONS_ENABLED = prevSubs;
    }
  } finally {
    await closeServer(server);
  }
});

test('DueSplitBadges renders separate current-month and past-dues indicators', () => {
  const html = renderToStaticMarkup(
    React.createElement(DueSplitBadges, {
      dueBreakdown: {
        currentMonthYm: '2027-01',
        currentMonthLabel: 'Jan 2027',
        currentMonthDue: 6000,
        currentMonthStatus: 'PENDING',
        currentMonthDueDate: '2027-01-05',
        currentMonthInvoiceId: 10,
        pastMonthsDue: 3000,
        pastMonthsCount: 2,
        pastDuesBreakdown: [
          {
            invoiceId: 8,
            invoiceNumber: 'INV-8',
            periodMonth: '2026-11',
            periodLabel: 'Nov 2026',
            balanceDue: 1000,
            amount: 1000,
            paidAmount: 0,
            originalRentAmount: 6000,
            status: 'OVERDUE',
            dueDate: '2026-11-05',
            source: 'HISTORICAL_ARREAR',
            isHistoricalImport: true,
            isLegacyOpeningBalance: false,
            note: null,
          },
        ],
        totalDue: 9000,
      },
      showTotalLine: true,
    })
  );

  assert.match(html, /Jan Due: ₹6,000/);
  assert.match(html, /Past Dues: ₹3,000 \(2 mos\)/);
  assert.match(html, /Total ₹9,000/);
});

test('GET /api/billing/invoices excludes ARCHIVED properties, HISTORICAL_IMPORT stays/payments while keeping LIVE NORMAL and OPENING_BALANCE records', async () => {
  const properties = [
    { id: 1, organizationId: 10, name: 'Active PG', recordStatus: 'ACTIVE', deletedAt: null },
    { id: 2, organizationId: 10, name: 'Closed Annex', recordStatus: 'ARCHIVED', deletedAt: null },
  ];
  const tenants = [
    {
      id: 50,
      organizationId: 10,
      propertyId: 1,
      bedId: 101,
      name: 'Live Tenant',
      phone: '9876543210',
      recordSource: 'LIVE',
      status: 'ACTIVE',
      whatsappNotificationConsent: true,
      whatsappNotificationOptOutAt: null,
      deletedAt: null,
    },
    {
      id: 51,
      organizationId: 10,
      propertyId: 1,
      bedId: null,
      name: 'Old Historical Tenant (Active Hostel)',
      phone: '9876543211',
      recordSource: 'HISTORICAL_IMPORT',
      status: 'LEFT',
      whatsappNotificationConsent: false,
      whatsappNotificationOptOutAt: null,
      deletedAt: null,
    },
    {
      id: 52,
      organizationId: 10,
      propertyId: 2,
      bedId: null,
      name: 'Closed Hostel Tenant',
      phone: '9876543212',
      recordSource: 'LIVE',
      status: 'LEFT',
      whatsappNotificationConsent: false,
      whatsappNotificationOptOutAt: null,
      deletedAt: null,
    },
  ];
  const invoices = [
    {
      id: 200,
      organizationId: 10,
      propertyId: 1,
      tenantId: 50,
      invoiceNumber: 'PGD/2026-27/0001',
      periodYear: 2026,
      periodMonth: 12,
      amount: 10000,
      paidAmount: 6000,
      source: 'NORMAL',
      dueDate: '2099-12-25',
      status: 'PARTIAL',
      createdAt: new Date('2026-12-01T00:00:00Z'),
    },
    {
      id: 201,
      organizationId: 10,
      propertyId: 1,
      tenantId: 50,
      invoiceNumber: 'PGD/2026-27/0002',
      periodYear: 2026,
      periodMonth: 11,
      amount: 3000,
      paidAmount: 0,
      source: 'OPENING_BALANCE', // legitimate LIVE resident opening balance from Logbook Setup
      dueDate: '2026-11-10',
      status: 'OVERDUE',
      createdAt: new Date('2026-11-01T00:00:00Z'),
    },
    {
      id: 202,
      organizationId: 10,
      propertyId: 1,
      tenantId: 51, // HISTORICAL_IMPORT stay on ACTIVE property
      invoiceNumber: 'PGD/2026-27/0003',
      periodYear: 2026,
      periodMonth: 12,
      amount: 25000,
      paidAmount: 25000,
      source: 'OPENING_BALANCE',
      dueDate: '2026-12-10',
      status: 'PAID',
      createdAt: new Date('2026-12-10T00:00:00Z'),
    },
    {
      id: 203,
      organizationId: 10,
      propertyId: 2, // ARCHIVED property
      tenantId: 52,
      invoiceNumber: 'PGD/2025-26/0099',
      periodYear: 2026,
      periodMonth: 12,
      amount: 9000,
      paidAmount: 9000,
      source: 'NORMAL',
      dueDate: '2026-12-05',
      status: 'PAID',
      createdAt: new Date('2026-12-01T00:00:00Z'),
    },
  ];
  const payments = [
    {
      id: 300,
      organizationId: 10,
      invoiceId: 200,
      tenantId: 50,
      amount: 6000,
      source: 'NORMAL',
      method: 'UPI',
      reference: 'LIVE-UPI-1',
      approvalStatus: 'APPROVED',
      paidAt: '2026-12-03',
      createdAt: new Date('2026-12-03T00:00:00Z'),
    },
    {
      id: 301,
      organizationId: 10,
      invoiceId: 202,
      tenantId: 51,
      amount: 25000,
      source: 'HISTORICAL_IMPORT',
      method: 'CASH',
      reference: 'HIST-1',
      approvalStatus: 'APPROVED',
      paidAt: '2026-12-10',
      createdAt: new Date('2026-12-10T00:00:00Z'),
    },
    {
      id: 302,
      organizationId: 10,
      invoiceId: 203,
      tenantId: 52,
      amount: 9000,
      source: 'NORMAL',
      method: 'CASH',
      reference: 'ARCH-1',
      approvalStatus: 'APPROVED',
      paidAt: '2026-12-04',
      createdAt: new Date('2026-12-04T00:00:00Z'),
    },
  ];

  const activePropFilter = new Set([1]);
  const select = () => ({
    from(table: unknown) {
      const chain: any = {
        where() {
          return chain;
        },
        orderBy() {
          return chain;
        },
        limit() {
          return chain;
        },
        then(resolve: (rows: unknown[]) => void) {
          if (table === schema.properties) return resolve(properties);
          if (table === schema.invoices) return resolve(invoices.filter((i) => activePropFilter.has(i.propertyId)));
          if (table === schema.tenants) return resolve(tenants.filter((t) => activePropFilter.has(t.propertyId)));
          if (table === schema.beds) return resolve([{ id: 101, organizationId: 10, propertyId: 1, roomId: 11, bedLabel: 'A1' }]);
          if (table === schema.rooms) return resolve([{ id: 11, organizationId: 10, propertyId: 1, roomNumber: '101' }]);
          if (table === schema.payments) return resolve(payments.filter((p) => p.invoiceId === 200 || p.invoiceId === 202));
          if (table === schema.organizations) return resolve([{ id: 10, upiId: 'pg@okicici' }]);
          return resolve([]);
        },
      };
      return chain;
    },
  });

  const handler = createGetBillingInvoicesHandler({ database: { select } as never });
  const app = express();
  app.use((req: any, _res, next) => {
    req.user = {
      id: 1,
      organizationId: 10,
      role: 'OWNER',
      assignedPropertyIds: [],
      organizationPropertyIds: [1, 2],
    };
    next();
  });
  app.get('/api/billing/invoices', handler as any);

  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/billing/invoices`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.deepEqual(
      body.invoices.map((i: any) => i.id),
      [200, 201]
    );
    assert.equal(body.summary.totalBilled, 13000); // 10000 + 3000 (excludes 25000 historical & 9000 archived)
    assert.equal(body.summary.totalCollected, 6000);
    assert.equal(body.summary.totalPending, 7000);
    assert.equal(body.summary.overdueCount, 1);

    // Explicit filter on ARCHIVED propertyId is rejected cleanly since archived properties are excluded from active billing
    const archivedReq = await fetch(`${baseUrl}/api/billing/invoices?propertyId=2`);
    assert.equal(archivedReq.status, 403);
  } finally {
    await closeServer(server);
  }
});

test('GET /api/dashboard excludes HISTORICAL_IMPORT stays and payments under ACTIVE hostels from live revenue metrics and latestPeriod', async () => {
  const properties = [
    { id: 1, organizationId: 10, name: 'Active PG', recordStatus: 'ACTIVE', deletedAt: null },
    { id: 2, organizationId: 10, name: 'Closed Annex', recordStatus: 'ARCHIVED', deletedAt: null },
  ];
  const beds = [
    { id: 10, organizationId: 10, propertyId: 1, roomId: 100, bedLabel: '101-A', status: 'OCCUPIED', notes: '' },
    { id: 11, organizationId: 10, propertyId: 1, roomId: 100, bedLabel: '101-B', status: 'VACANT', notes: '' },
  ];
  const rooms = [{ id: 100, organizationId: 10, propertyId: 1, roomNumber: '101' }];
  const tenants = [
    {
      id: 50,
      organizationId: 10,
      propertyId: 1,
      bedId: 10,
      name: 'Live Tenant',
      phone: '9876543210',
      recordSource: 'LIVE',
      status: 'ACTIVE',
      leaveDate: null,
      noticeRequestedAt: null,
      securityDeposit: 10000,
      deletedAt: null,
    },
    {
      id: 51,
      organizationId: 10,
      propertyId: 1,
      bedId: null,
      name: 'Imported Stay on Active PG',
      phone: '9876543211',
      recordSource: 'HISTORICAL_IMPORT',
      status: 'LEFT',
      leaveDate: '2027-02-01',
      noticeRequestedAt: null,
      securityDeposit: 0,
      deletedAt: null,
    },
  ];
  const invoices = [
    {
      id: 200,
      organizationId: 10,
      propertyId: 1,
      tenantId: 50,
      invoiceNumber: 'PGD/2026-27/0001',
      periodYear: 2026,
      periodMonth: 12,
      amount: 10000,
      paidAmount: 8000,
      source: 'NORMAL',
      dueDate: '2099-12-25',
      status: 'PARTIAL',
    },
    {
      id: 201,
      organizationId: 10,
      propertyId: 1,
      tenantId: 51, // historical stay on ACTIVE property, even with future/later period
      invoiceNumber: 'PGD/2026-27/0002',
      periodYear: 2027,
      periodMonth: 2,
      amount: 45000,
      paidAmount: 45000,
      source: 'OPENING_BALANCE',
      dueDate: '2027-02-01',
      status: 'PAID',
    },
    {
      id: 202,
      organizationId: 10,
      propertyId: 1,
      tenantId: 50, // legitimate LIVE opening balance collected this month
      invoiceNumber: 'PGD/2026-27/0003',
      periodYear: 2026,
      periodMonth: 12,
      amount: 2000,
      paidAmount: 2000,
      source: 'OPENING_BALANCE',
      dueDate: '2026-12-05',
      status: 'PAID',
    },
  ];
  const payments = [
    {
      id: 300,
      organizationId: 10,
      invoiceId: 200,
      tenantId: 50,
      amount: 8000,
      source: 'NORMAL',
      approvalStatus: 'APPROVED',
      createdAt: new Date('2026-12-02T00:00:00Z'),
    },
    {
      id: 301,
      organizationId: 10,
      invoiceId: 201,
      tenantId: 51,
      amount: 45000,
      source: 'HISTORICAL_IMPORT',
      approvalStatus: 'APPROVED',
      createdAt: new Date('2027-02-01T00:00:00Z'),
    },
    {
      id: 302,
      organizationId: 10,
      invoiceId: 202,
      tenantId: 50,
      amount: 2000,
      source: 'NORMAL',
      approvalStatus: 'APPROVED',
      createdAt: new Date('2026-12-03T00:00:00Z'),
    },
  ];

  const select = () => ({
    from(table: unknown) {
      const chain: any = {
        where() {
          return chain;
        },
        orderBy() {
          return chain;
        },
        then(resolve: (rows: unknown[]) => void) {
          if (table === schema.properties) return resolve(properties);
          if (table === schema.beds) return resolve(beds);
          if (table === schema.rooms) return resolve(rooms);
          if (table === schema.tenants) return resolve(tenants);
          if (table === schema.invoices) return resolve(invoices);
          if (table === schema.payments) return resolve(payments);
          return resolve([]);
        },
      };
      return chain;
    },
  });

  const router = createDashboardRouter({
    database: { select } as never,
    listExpenses: async () => [],
    authenticate: (req: any, _res, next) => {
      req.user = {
        id: 1,
        organizationId: 10,
        name: 'Owner',
        role: 'OWNER',
        assignedPropertyIds: [],
        organizationPropertyIds: [1, 2],
      };
      next();
    },
  });

  const app = express();
  app.use('/api/dashboard', router);
  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/dashboard`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    // Period must remain Dec 2026 (NOT shifted to Feb 2027 by historical invoice 201)
    assert.match(body.periodLabel, /Dec.*2026/);
    assert.equal(body.kpis.totalStudents, 1);
    assert.equal(body.kpis.collectedThisMonth, 10000); // 8000 LIVE + 2000 LIVE opening balance (NOT +45000 historical)
    assert.equal(body.financialSummary.monthlyIncome, 10000);
    const latestBucket = body.revenueSeries[body.revenueSeries.length - 1];
    assert.equal(latestBucket.collected, 10000);
    assert.equal(latestBucket.billed, 12000);
    // Archived property must not be listed in active dashboard properties
    assert.deepEqual(
      body.properties.map((p: any) => p.id),
      [1]
    );
  } finally {
    await closeServer(server);
  }
});

test('GET /api/platform/business/metrics dynamically evaluates active-property and bed filters across mixed ACTIVE, ARCHIVED, deleted, and platform fixtures', async () => {
  const fixtureOrgs = [
    { id: 1, slug: 'alpha-hostel', subscriptionStatus: 'ACTIVE' },
    { id: 2, slug: PLATFORM_ORG_SLUG, subscriptionStatus: 'ACTIVE' },
  ];
  const fixtureUsers = [
    { id: 10, organizationId: 1, role: 'OWNER', isActive: true },
    { id: 11, organizationId: 2, role: 'ADMIN', isActive: true },
  ];
  const fixtureProperties = [
    { id: 101, organizationId: 1, recordStatus: 'ACTIVE', deletedAt: null },
    { id: 102, organizationId: 1, recordStatus: 'ARCHIVED', deletedAt: null },
    { id: 103, organizationId: 1, recordStatus: 'ACTIVE', deletedAt: new Date('2026-01-01T00:00:00Z') },
    { id: 201, organizationId: 2, recordStatus: 'ACTIVE', deletedAt: null }, // platform org property
  ];
  const fixtureBeds = [
    { id: 1, organizationId: 1, propertyId: 101, status: 'OCCUPIED' },
    { id: 2, organizationId: 1, propertyId: 101, status: 'OCCUPIED' },
    { id: 3, organizationId: 1, propertyId: 101, status: 'OCCUPIED' },
    { id: 4, organizationId: 1, propertyId: 101, status: 'VACANT' },
    // 10 archived property beds & 6 deleted property beds & 4 platform beds:
    ...Array.from({ length: 10 }, (_, idx) => ({ id: 10 + idx, organizationId: 1, propertyId: 102, status: 'VACANT' })),
    ...Array.from({ length: 6 }, (_, idx) => ({ id: 30 + idx, organizationId: 1, propertyId: 103, status: 'VACANT' })),
    ...Array.from({ length: 4 }, (_, idx) => ({ id: 50 + idx, organizationId: 2, propertyId: 201, status: 'VACANT' })),
  ];

  const pgDialect = new PgDialect();
  let invCalls = 0;
  const database = {
    select() {
      return {
        from(table: unknown) {
          const joins: unknown[] = [];
          let whereExpr: any;
          const chain: any = {
            innerJoin(joinedTable: unknown) {
              joins.push(joinedTable);
              return chain;
            },
            leftJoin(joinedTable: unknown) {
              joins.push(joinedTable);
              return chain;
            },
            where(expr: unknown) {
              whereExpr = expr;
              return chain;
            },
            orderBy() {
              return chain;
            },
            then(resolve: (rows: unknown[]) => void) {
              const compiled = whereExpr ? pgDialect.sqlToQuery(whereExpr) : { sql: '', params: [] as unknown[] };
              const orgMap = new Map(fixtureOrgs.map((o) => [o.id, o]));
              const propMap = new Map(fixtureProperties.map((p) => [p.id, p]));
              const excludesPlatform =
                /"organizations"\."slug"\s*<>\s*\$\d+/i.test(compiled.sql) &&
                compiled.params.includes(PLATFORM_ORG_SLUG);

              if (table === schema.organizations) {
                const rows = fixtureOrgs.filter((o) => !excludesPlatform || o.slug !== PLATFORM_ORG_SLUG);
                return resolve([
                  {
                    total: rows.length,
                    active: rows.filter((o) => o.subscriptionStatus === 'ACTIVE').length,
                    trialing: 0,
                    expired: 0,
                    suspended: 0,
                  },
                ]);
              }
              if (table === schema.users) {
                const rows = fixtureUsers.filter(
                  (u) => (!excludesPlatform || orgMap.get(u.organizationId)?.slug !== PLATFORM_ORG_SLUG) && u.role === 'OWNER' && u.isActive
                );
                return resolve([{ total: rows.length }]);
              }
              if (table === schema.properties) {
                const checksNotDeleted = /"properties"\."deleted_at"\s+is\s+null/i.test(compiled.sql);
                const checksActiveStatus =
                  /"properties"\."record_status"\s*=\s*\$\d+/i.test(compiled.sql) && compiled.params.includes('ACTIVE');
                const rows = fixtureProperties.filter((p) => {
                  if (excludesPlatform && orgMap.get(p.organizationId)?.slug === PLATFORM_ORG_SLUG) return false;
                  if (checksNotDeleted && p.deletedAt !== null) return false;
                  if (checksActiveStatus && p.recordStatus !== 'ACTIVE') return false;
                  return true;
                });
                return resolve([{ total: rows.length }]);
              }
              if (table === schema.beds) {
                const joinsProperties = joins.includes(schema.properties);
                const checksNotDeleted =
                  joinsProperties && /"properties"\."deleted_at"\s+is\s+null/i.test(compiled.sql);
                const checksActiveStatus =
                  joinsProperties &&
                  /"properties"\."record_status"\s*=\s*\$\d+/i.test(compiled.sql) &&
                  compiled.params.includes('ACTIVE');
                const rows = fixtureBeds.filter((b) => {
                  if (excludesPlatform && orgMap.get(b.organizationId)?.slug === PLATFORM_ORG_SLUG) return false;
                  const prop = propMap.get(b.propertyId);
                  if (checksNotDeleted && (!prop || prop.deletedAt !== null)) return false;
                  if (checksActiveStatus && (!prop || prop.recordStatus !== 'ACTIVE')) return false;
                  return true;
                });
                return resolve([
                  {
                    total: rows.length,
                    occupied: rows.filter((b) => b.status === 'OCCUPIED').length,
                  },
                ]);
              }
              if (table === schema.subscriptions) return resolve([{ total: 1 }]);
              if (table === schema.subscriptionPaymentAttempts) return resolve([{ total: '0' }]);
              if (table === schema.subscriptionRefunds) return resolve([{ total: '0' }]);
              if (table === schema.subscriptionInvoices) {
                invCalls += 1;
                return resolve(invCalls === 1 ? [{ total: '0', count: 0 }] : []);
              }
              if (table === schema.coupons) return resolve([{ total: 0, assigned: 0 }]);
              if (table === schema.notificationUsageLedger) return resolve([{ messages: 0, providerCostPaise: '0', customerChargePaise: '0' }]);
              if (table === schema.platformDemoLeads) return resolve([{ total: 0, fresh: 0, converted: 0 }]);
              return resolve([]);
            },
          };
          return chain;
        },
      };
    },
    selectDistinctOn() {
      const chain: any = {
        from() {
          return chain;
        },
        innerJoin() {
          return chain;
        },
        where() {
          return chain;
        },
        orderBy() {
          return Promise.resolve([]);
        },
      };
      return chain;
    },
  };

  const handler = createPlatformMetricsHandler({ database: database as never });
  const app = express();
  app.get('/api/platform/business/metrics', handler as any);
  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/platform/business/metrics`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    // Only property 101 (ACTIVE, non-deleted, non-platform) counts; archived (102), deleted (103), and platform (201) are excluded
    assert.equal(body.properties, 1);
    // Only the 4 beds on property 101 count (3 occupied, 1 vacant -> 7500 basis points), not archived/deleted/platform beds
    assert.deepEqual(body.beds, { total: 4, occupied: 3, occupancyBasisPoints: 7500 });
  } finally {
    await closeServer(server);
  }
});

test('GET /api/operations/expenses P&L excludes ARCHIVED properties and HISTORICAL_IMPORT revenue while preserving LIVE revenue & expenses', async () => {
  const properties = [
    { id: 1, organizationId: 10, name: 'Active PG', recordStatus: 'ACTIVE', deletedAt: null },
    { id: 2, organizationId: 10, name: 'Closed Annex', recordStatus: 'ARCHIVED', deletedAt: null },
  ];
  const tenants = [
    { id: 50, organizationId: 10, propertyId: 1, recordSource: 'LIVE' },
    { id: 51, organizationId: 10, propertyId: 1, recordSource: 'HISTORICAL_IMPORT' },
    { id: 52, organizationId: 10, propertyId: 2, recordSource: 'HISTORICAL_IMPORT' },
  ];
  const invoices = [
    { id: 200, organizationId: 10, propertyId: 1, tenantId: 50, periodYear: 2026, periodMonth: 12, amount: 12000, dueDate: '2026-12-05', source: 'NORMAL' },
    { id: 201, organizationId: 10, propertyId: 1, tenantId: 50, periodYear: 2026, periodMonth: 12, amount: 3000, dueDate: '2026-12-05', source: 'OPENING_BALANCE' },
    { id: 202, organizationId: 10, propertyId: 1, tenantId: 51, periodYear: 2026, periodMonth: 12, amount: 40000, dueDate: '2026-12-05', source: 'OPENING_BALANCE' },
    { id: 203, organizationId: 10, propertyId: 2, tenantId: 52, periodYear: 2026, periodMonth: 12, amount: 15000, dueDate: '2026-12-05', source: 'OPENING_BALANCE' },
  ];
  const payments = [
    { id: 300, organizationId: 10, invoiceId: 200, tenantId: 50, amount: 12000, source: 'NORMAL', approvalStatus: 'APPROVED' },
    { id: 301, organizationId: 10, invoiceId: 201, tenantId: 50, amount: 3000, source: 'NORMAL', approvalStatus: 'APPROVED' },
    { id: 302, organizationId: 10, invoiceId: 202, tenantId: 51, amount: 40000, source: 'HISTORICAL_IMPORT', approvalStatus: 'APPROVED' },
    { id: 303, organizationId: 10, invoiceId: 203, tenantId: 52, amount: 15000, source: 'HISTORICAL_IMPORT', approvalStatus: 'APPROVED' },
  ];
  const expenses = [
    {
      id: 1,
      organizationId: 10,
      propertyId: 1,
      category: 'ELECTRICITY' as const,
      amount: 2500,
      originalAmount: 2500,
      expenseDate: '2026-12-05',
      vendor: 'BESCOM',
      note: '',
      recordedByUserId: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
      status: 'ACTIVE' as const,
      adjustments: [],
    },
    {
      id: 2,
      organizationId: 10,
      propertyId: 2,
      category: 'WATER' as const,
      amount: 999,
      originalAmount: 999,
      expenseDate: '2026-12-06',
      vendor: 'Old Tanker',
      note: '',
      recordedByUserId: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
      status: 'ACTIVE' as const,
      adjustments: [],
    },
  ];

  const requestedPropertyIds: number[][] = [];
  const activeSet = new Set([1]);
  const select = () => ({
    from(table: unknown) {
      const chain: any = {
        where() {
          return chain;
        },
        then(resolve: (rows: unknown[]) => void) {
          if (table === schema.properties) return resolve(properties);
          if (table === schema.invoices) return resolve(invoices.filter((i) => activeSet.has(i.propertyId)));
          if (table === schema.payments) return resolve(payments);
          if (table === schema.tenants) return resolve(tenants.filter((t) => activeSet.has(t.propertyId)));
          return resolve([]);
        },
      };
      return chain;
    },
  });

  const handler = createGetExpensesHandler({
    database: { select } as never,
    listExpenses: async (_orgId, propIds) => {
      requestedPropertyIds.push(propIds);
      const set = new Set(propIds);
      return expenses.filter((e) => set.has(e.propertyId));
    },
  });

  const app = express();
  app.use((req: any, _res, next) => {
    req.user = {
      id: 1,
      organizationId: 10,
      role: 'OWNER',
      assignedPropertyIds: [],
      organizationPropertyIds: [1, 2],
    };
    next();
  });
  app.get('/api/operations/expenses', handler as any);

  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/operations/expenses`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.deepEqual(requestedPropertyIds[0], [1]);
    assert.equal(body.expenses.length, 1);
    assert.equal(body.pnl.length, 1);
    assert.equal(body.pnl[0].revenue, 15000); // 12000 LIVE + 3000 LIVE OPENING_BALANCE (excludes 40000 & 15000 historical)
    assert.equal(body.pnl[0].expenses, 2500);
    assert.equal(body.pnl[0].netProfit, 12500);

    // Explicit archived propertyId is rejected with 409
    const archivedRes = await fetch(`${baseUrl}/api/operations/expenses?propertyId=2`);
    assert.equal(archivedRes.status, 409);
  } finally {
    await closeServer(server);
  }
});

test('Archived properties reject room capacity changes, adding beds, room edits, and bed edits, and archived beds do not consume active quota', async () => {
  const properties = [
    { id: 1, organizationId: 10, recordStatus: 'ACTIVE', deletedAt: null },
    { id: 2, organizationId: 10, recordStatus: 'ARCHIVED', deletedAt: null },
  ];
  const orgs = [
    {
      id: 10,
      planTier: 'STARTER', // STARTER maxBeds = 10
      subscriptionStatus: 'ACTIVE',
      trialStartedAt: null,
      trialEndsAt: null,
      pilotEntitlement: null,
      graceEndsAt: null,
    },
  ];
  const rooms = [
    { id: 101, organizationId: 10, propertyId: 1, floorId: 11, roomNumber: 'A1', roomType: 'DOUBLE', isAc: false, attachedBath: true, rentPerBed: 6000 },
    { id: 102, organizationId: 10, propertyId: 2, floorId: 12, roomNumber: 'B1', roomType: 'DOUBLE', isAc: false, attachedBath: true, rentPerBed: 5000 },
  ];
  // 8 beds in ACTIVE property (1) and 10 beds in ARCHIVED property (2) => 18 total, only 8 active!
  const beds: Array<Record<string, any>> = [
    ...Array.from({ length: 8 }, (_, idx) => ({
      id: idx + 1,
      organizationId: 10,
      propertyId: 1,
      floorId: 11,
      roomId: 101,
      bedLabel: `Bed ${idx + 1}`,
      status: 'VACANT',
      notes: '',
      monthlyRentOverride: null,
    })),
    ...Array.from({ length: 10 }, (_, idx) => ({
      id: 100 + idx,
      organizationId: 10,
      propertyId: 2,
      floorId: 12,
      roomId: 102,
      bedLabel: `Bed ${idx + 1}`,
      status: 'VACANT',
      notes: '',
      monthlyRentOverride: null,
    })),
  ];

  let currentRoomId = 101;
  let currentBedId = 1;
  let nextBedId = 200;

  const makeCapacityDb = () => {
    const tx = {
      select(projection?: any) {
        return {
          from(table: unknown) {
            const joins: unknown[] = [];
            const chain: any = {
              innerJoin(joinedTable: unknown) {
                joins.push(joinedTable);
                return chain;
              },
              where() {
                return chain;
              },
              orderBy() {
                return chain;
              },
              for() {
                return chain;
              },
              limit() {
                if (table === schema.rooms) return Promise.resolve(rooms.filter((r) => r.id === currentRoomId));
                if (table === schema.properties) {
                  const targetPropId =
                    currentRoomId ? rooms.find((r) => r.id === currentRoomId)?.propertyId : beds.find((b) => b.id === currentBedId)?.propertyId;
                  return Promise.resolve(properties.filter((p) => p.id === targetPropId));
                }
                if (table === schema.organizations) return Promise.resolve(orgs);
                if (table === schema.beds) return Promise.resolve(beds.filter((b) => b.id === currentBedId));
                if (table === schema.tenants) return Promise.resolve([]);
                return Promise.resolve([]);
              },
              then(resolve: (rows: unknown[]) => void) {
                if (table === schema.beds && projection && 'total' in projection) {
                  const activePropIds = new Set(properties.filter((p) => p.recordStatus === 'ACTIVE' && !p.deletedAt).map((p) => p.id));
                  const counted = joins.includes(schema.properties)
                    ? beds.filter((b) => activePropIds.has(b.propertyId))
                    : beds;
                  return resolve([{ total: counted.length }]);
                }
                if (table === schema.beds) {
                  return resolve(beds.filter((b) => b.roomId === currentRoomId));
                }
                if (table === schema.tenants) return resolve([]);
                return resolve([]);
              },
            };
            return chain;
          },
        };
      },
      insert(table: unknown) {
        return {
          values(rows: any) {
            const arr = Array.isArray(rows) ? rows : [rows];
            const inserted = arr.map((r) => ({ id: nextBedId++, ...r }));
            if (table === schema.beds) beds.push(...inserted);
            return {
              returning: () => Promise.resolve(inserted),
            };
          },
        };
      },
      update(table: unknown) {
        return {
          set(patch: Record<string, any>) {
            return {
              where() {
                return {
                  returning() {
                    if (table === schema.rooms) {
                      const room = rooms.find((r) => r.id === currentRoomId);
                      if (!room) return Promise.resolve([]);
                      Object.assign(room, patch);
                      return Promise.resolve([room]);
                    }
                    if (table === schema.beds) {
                      const bed = beds.find((b) => b.id === currentBedId);
                      if (!bed) return Promise.resolve([]);
                      Object.assign(bed, patch);
                      return Promise.resolve([bed]);
                    }
                    return Promise.resolve([]);
                  },
                };
              },
            };
          },
        };
      },
    };
    return {
      transaction: async <T>(cb: (t: any) => Promise<T>) => cb(tx),
    };
  };

  const capDb = makeCapacityDb();

  // 1. Adding beds or changing capacity on ARCHIVED property room (102) rejects with 409
  currentRoomId = 102;
  await assert.rejects(
    () =>
      addRoomBeds({
        roomId: 102,
        organizationId: 10,
        canAccessProperty: () => true,
        count: 1,
        database: capDb as never,
      }),
    (err: unknown) => err instanceof RoomCapacityError && err.status === 409
  );
  await assert.rejects(
    () =>
      setRoomCapacity({
        roomId: 102,
        organizationId: 10,
        canAccessProperty: () => true,
        capacity: 5,
        database: capDb as never,
      }),
    (err: unknown) => err instanceof RoomCapacityError && err.status === 409
  );

  // 2. Active property room (101) currently has 8 beds (archived property 2 has 10 beds); adding 2 beds under STARTER maxBeds=10 succeeds (8+2<=10)
  const prevSubs = process.env.SUBSCRIPTIONS_ENABLED;
  process.env.SUBSCRIPTIONS_ENABLED = 'true';
  try {
    currentRoomId = 101;
    // Wait: changeCapacity limits per-room capacity to MAX_ROOM_CAPACITY (8), so move 3 beds of property 1 into another active room 103
    beds[0].roomId = 103;
    beds[1].roomId = 103;
    beds[2].roomId = 103;
    const added = await addRoomBeds({
      roomId: 101,
      organizationId: 10,
      canAccessProperty: () => true,
      count: 2,
      database: capDb as never,
    });
    assert.equal(added.addedBeds.length, 2);
  } finally {
    if (prevSubs === undefined) delete process.env.SUBSCRIPTIONS_ENABLED;
    else process.env.SUBSCRIPTIONS_ENABLED = prevSubs;
  }

  // 3. PATCH /rooms/:roomId and PATCH /beds/:bedId reject ARCHIVED properties with 409 and permit ACTIVE properties
  const { updateRoomHandler, updateBedHandler } = createRoomAndBedMutationHandlers({
    database: capDb as never,
    auditTxWriter: async () => ({}) as never,
  });

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = {
      id: 1,
      organizationId: 10,
      name: 'Owner',
      role: 'OWNER',
      assignedPropertyIds: [],
      organizationPropertyIds: [1, 2],
    };
    next();
  });
  app.patch('/api/properties/rooms/:roomId', (req: any, res) => {
    currentRoomId = Number(req.params.roomId);
    currentBedId = 0;
    return updateRoomHandler(req, res);
  });
  app.patch('/api/properties/beds/:bedId', (req: any, res) => {
    currentRoomId = 0;
    currentBedId = Number(req.params.bedId);
    return updateBedHandler(req, res);
  });

  const { server, baseUrl } = await startServer(app);
  try {
    const archivedRoomPatch = await fetch(`${baseUrl}/api/properties/rooms/102`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ roomNumber: 'B1-Edit', roomType: 'DOUBLE', isAc: true, attachedBath: true, rentPerBed: 6000 }),
    });
    assert.equal(archivedRoomPatch.status, 409);

    const archivedBedPatch = await fetch(`${baseUrl}/api/properties/beds/100`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'MAINTENANCE' }),
    });
    assert.equal(archivedBedPatch.status, 409);

    const activeBedPatch = await fetch(`${baseUrl}/api/properties/beds/4`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'MAINTENANCE' }),
    });
    assert.equal(activeBedPatch.status, 200);
    assert.equal(beds[3].status, 'MAINTENANCE');
  } finally {
    await closeServer(server);
  }
});

test('Normal tenant profile update, KYC update, and live admission guard against HISTORICAL_IMPORT and ARCHIVED records', async () => {
  const properties = [
    {
      id: 1,
      organizationId: 10,
      name: 'Active PG',
      recordStatus: 'ACTIVE',
      deletedAt: null,
      automationEnabled: true,
      logbookActivatedAt: new Date('2026-01-01T00:00:00Z'),
      logbookActivatedByUserId: 1,
    },
    {
      id: 2,
      organizationId: 10,
      name: 'Archived PG',
      recordStatus: 'ARCHIVED',
      deletedAt: null,
      automationEnabled: true, // even stale true must fail closed when recordStatus === 'ARCHIVED'
      logbookActivatedAt: new Date('2026-01-01T00:00:00Z'),
      logbookActivatedByUserId: 1,
    },
  ];
  const tenants = [
    {
      id: 50,
      organizationId: 10,
      propertyId: 1,
      name: 'Live Tenant',
      phone: '9876543210',
      email: 'live@example.com',
      recordSource: 'LIVE',
      status: 'ACTIVE',
      userId: null,
      idDocumentUrl: null,
      photoUrl: null,
      occupation: 'Student',
      emergencyContactRelation: '',
      kycVerifiedStatus: 'PENDING',
      deletedAt: null,
    },
    {
      id: 51,
      organizationId: 10,
      propertyId: 1,
      name: 'Historical Tenant',
      phone: '9876543211',
      email: 'hist@example.com',
      recordSource: 'HISTORICAL_IMPORT',
      status: 'LEFT',
      userId: null,
      idDocumentUrl: null,
      photoUrl: null,
      occupation: 'Student',
      emergencyContactRelation: '',
      kycVerifiedStatus: 'PENDING',
      deletedAt: null,
    },
  ];

  let reqTenantId = 50;
  let reqPropId = 1;
  const executor = {
    select() {
      return {
        from(table: unknown) {
          const chain: any = {
            where() {
              return chain;
            },
            for() {
              return chain;
            },
            limit() {
              if (table === schema.organizations) return Promise.resolve([{ id: 10, planTier: 'PRO', subscriptionStatus: 'ACTIVE' }]);
              if (table === schema.auditLogs) return Promise.resolve([]);
              if (table === schema.properties) return Promise.resolve(properties.filter((p) => p.id === reqPropId));
              if (table === schema.tenants) return Promise.resolve(tenants.filter((t) => t.id === reqTenantId));
              return Promise.resolve([]);
            },
          };
          return chain;
        },
      };
    },
    update(table: unknown) {
      return {
        set(patch: Record<string, any>) {
          return {
            where() {
              return {
                returning() {
                  if (table === schema.tenants) {
                    const row = tenants.find((t) => t.id === reqTenantId);
                    if (!row) return Promise.resolve([]);
                    Object.assign(row, patch);
                    return Promise.resolve([row]);
                  }
                  return Promise.resolve([]);
                },
              };
            },
          };
        },
      };
    },
  };
  const database = {
    ...executor,
    transaction: async <T>(cb: (tx: any) => Promise<T>) => cb(executor),
  };

  const updateHandler = createUpdateTenantHandler({ database: database as never });
  const kycHandler = createUpdateTenantKycStatusHandler({
    database: database as never,
    auditWriter: async () => ({}) as never,
  });
  const admitHandler = createAdmitTenantHandler({
    database: database as never,
    auditWriter: async () => ({}) as never,
  });

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = {
      id: 1,
      organizationId: 10,
      name: 'Owner',
      role: 'OWNER',
      assignedPropertyIds: [],
      organizationPropertyIds: [1, 2],
    };
    next();
  });
  app.patch('/api/tenants/:id', (req: any, res) => {
    reqTenantId = Number(req.params.id);
    return updateHandler(req, res);
  });
  app.patch('/api/tenants/:id/kyc-status', (req: any, res) => {
    reqTenantId = Number(req.params.id);
    return kycHandler(req, res);
  });
  app.post('/api/tenants', (req: any, res) => {
    reqPropId = Number(req.body?.propertyId ?? 1);
    return admitHandler(req, res);
  });

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Reject normal update & KYC on HISTORICAL_IMPORT (409)
    const histPatch = await fetch(`${baseUrl}/api/tenants/51`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Tampered', phone: '9876543211', monthlyRent: 7000 }),
    });
    assert.equal(histPatch.status, 409);
    assert.equal(tenants[1].name, 'Historical Tenant');

    const histKyc = await fetch(`${baseUrl}/api/tenants/51/kyc-status`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'VERIFIED' }),
    });
    assert.equal(histKyc.status, 409);
    assert.equal(tenants[1].kycVerifiedStatus, 'PENDING');

    // 2. Preserve normal profile & KYC updates on LIVE tenant (200)
    const livePatch = await fetch(`${baseUrl}/api/tenants/50`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Live Tenant Updated', phone: '9876543210' }),
    });
    assert.equal(livePatch.status, 200);
    assert.equal(tenants[0].name, 'Live Tenant Updated');

    const liveKyc = await fetch(`${baseUrl}/api/tenants/50/kyc-status`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'VERIFIED' }),
    });
    assert.equal(liveKyc.status, 200);
    assert.equal(tenants[0].kycVerifiedStatus, 'VERIFIED');

    // 3. Reject live admission on ARCHIVED property even if automationEnabled was true (409)
    const archivedAdmit = await fetch(`${baseUrl}/api/tenants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        propertyId: 2,
        bedId: 10,
        name: 'New Student',
        phone: '9876500000',
        joinDate: '2026-12-16',
        monthlyRent: 6000,
        securityDeposit: 0,
        idempotencyKey: 'admit-arch-check',
      }),
    });
    assert.equal(archivedAdmit.status, 409);
  } finally {
    await closeServer(server);
  }
});

test('POST /api/billing/payments/:id/reverse blocks HISTORICAL_IMPORT payments (409) while allowing NORMAL payment reversals', async () => {
  const tenants = [
    { id: 50, organizationId: 10, propertyId: 1, recordSource: 'LIVE' },
    { id: 51, organizationId: 10, propertyId: 1, recordSource: 'HISTORICAL_IMPORT' },
  ];
  const invoices = [
    { id: 200, organizationId: 10, propertyId: 1, tenantId: 50, amount: 10000, paidAmount: 5000, dueDate: '2099-12-25', status: 'PARTIAL' },
    { id: 201, organizationId: 10, propertyId: 1, tenantId: 51, amount: 18000, paidAmount: 18000, dueDate: '2025-03-01', status: 'PAID' },
  ];
  const payments: Array<Record<string, any>> = [
    { id: 300, organizationId: 10, invoiceId: 200, tenantId: 50, amount: 5000, source: 'NORMAL', method: 'UPI', approvalStatus: 'APPROVED' },
    { id: 301, organizationId: 10, invoiceId: 201, tenantId: 51, amount: 18000, source: 'HISTORICAL_IMPORT', method: 'CASH', approvalStatus: 'APPROVED' },
  ];
  const reversals: Array<Record<string, any>> = [];

  let reqPayId = 301;
  let nextPayId = 400;
  let nextRevId = 1;
  let checkedDupKey = false;

  const tx = {
    select() {
      return {
        from(table: unknown) {
          const chain: any = {
            where() {
              return chain;
            },
            for() {
              return chain;
            },
            limit() {
              if (table === schema.payments) {
                if (!checkedDupKey) {
                  checkedDupKey = true;
                  return Promise.resolve([]);
                }
                return Promise.resolve(payments.filter((p) => p.id === reqPayId));
              }
              if (table === schema.invoices) {
                const invId = payments.find((p) => p.id === reqPayId)?.invoiceId;
                return Promise.resolve(invoices.filter((i) => i.id === invId));
              }
              if (table === schema.tenants) {
                const tId = payments.find((p) => p.id === reqPayId)?.tenantId;
                return Promise.resolve(tenants.filter((t) => t.id === tId));
              }
              if (table === schema.paymentReversals) {
                return Promise.resolve(reversals.filter((r) => r.originalPaymentId === reqPayId));
              }
              return Promise.resolve([]);
            },
            then(resolve: (rows: unknown[]) => void) {
              if (table === schema.payments) {
                const invId = payments.find((p) => p.id === reqPayId)?.invoiceId;
                return resolve(payments.filter((p) => p.invoiceId === invId));
              }
              return resolve([]);
            },
          };
          return chain;
        },
      };
    },
    insert(table: unknown) {
      return {
        values(vals: Record<string, any>) {
          if (table === schema.payments) {
            const row = { id: nextPayId++, ...vals };
            payments.push(row);
            return { returning: () => Promise.resolve([row]) };
          }
          if (table === schema.paymentReversals) {
            const row = { id: nextRevId++, ...vals };
            reversals.push(row);
            return Promise.resolve([row]);
          }
          return Promise.resolve([]);
        },
      };
    },
    update(table: unknown) {
      return {
        set(patch: Record<string, any>) {
          return {
            where() {
              return {
                returning() {
                  if (table === schema.invoices) {
                    const invId = payments.find((p) => p.id === reqPayId)?.invoiceId;
                    const inv = invoices.find((i) => i.id === invId);
                    if (inv) Object.assign(inv, patch);
                    return Promise.resolve(inv ? [inv] : []);
                  }
                  return Promise.resolve([]);
                },
              };
            },
          };
        },
      };
    },
  };

  const handler = createReversePaymentHandler({
    database: { transaction: async <T>(cb: (t: any) => Promise<T>) => cb(tx) } as never,
    auditWriter: async () => ({}) as never,
  });

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = { id: 1, organizationId: 10, name: 'Owner', role: 'OWNER', assignedPropertyIds: [], organizationPropertyIds: [1] };
    checkedDupKey = false;
    next();
  });
  app.post('/api/billing/payments/:id/reverse', (req: any, res) => {
    reqPayId = Number(req.params.id);
    return handler(req, res);
  });

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. HISTORICAL_IMPORT payment reversal fails with 409 and writes nothing
    const histRev = await fetch(`${baseUrl}/api/billing/payments/301/reverse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idempotencyKey: 'rev-hist-1', reason: 'Mistaken reversal attempt' }),
    });
    assert.equal(histRev.status, 409);
    assert.equal(reversals.length, 0);
    assert.equal(payments.length, 2);
    assert.equal(invoices[1].status, 'PAID');

    // 2. NORMAL LIVE payment reversal succeeds with 201 and reconciles invoice back to UNPAID
    const liveRev = await fetch(`${baseUrl}/api/billing/payments/300/reverse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idempotencyKey: 'rev-live-1', reason: 'Bounced entry' }),
    });
    assert.equal(liveRev.status, 201);
    assert.equal(reversals.length, 1);
    assert.equal(invoices[0].paidAmount, 0);
  } finally {
    await closeServer(server);
  }
});

test('POST /api/operations/complaints and GET /api/billing/invoices/:id/receipt.pdf enforce historical exclusions and no fabricated bed label', async () => {
  const organizations = [{ id: 10, name: 'PGMantra Test Org', address: 'MG Road', phone: '9876543210', upiId: 'pg@okicici', gstRatePct: 0 }];
  const properties = [
    { id: 1, organizationId: 10, name: 'Active PG', address: 'Road 1', recordStatus: 'ACTIVE', deletedAt: null },
    { id: 2, organizationId: 10, name: 'Archived PG', address: 'Road 2', recordStatus: 'ARCHIVED', deletedAt: null },
  ];
  const tenants = [
    { id: 50, organizationId: 10, propertyId: 1, bedId: null, name: 'Live Left Tenant', phone: '9876543210', recordSource: 'LIVE', deletedAt: null },
    { id: 51, organizationId: 10, propertyId: 1, bedId: null, name: 'Historical Stay Tenant', phone: '9876543211', recordSource: 'HISTORICAL_IMPORT', deletedAt: null },
    { id: 52, organizationId: 10, propertyId: 2, bedId: null, name: 'Archived Prop Live Tenant', phone: '9876543212', recordSource: 'LIVE', deletedAt: null },
  ];
  const invoices = [
    {
      id: 200,
      organizationId: 10,
      propertyId: 1,
      tenantId: 50,
      invoiceNumber: 'PGD-LIVE-1',
      periodYear: 2026,
      periodMonth: 12,
      amount: 8000,
      paidAmount: 8000,
      dueDate: '2026-12-05',
      createdAt: new Date('2026-12-01T00:00:00Z'),
      items: [{ label: 'Monthly Rent', amount: 8000 }],
      source: 'NORMAL',
    },
    {
      id: 201,
      organizationId: 10,
      propertyId: 1,
      tenantId: 51,
      invoiceNumber: 'PGD-HIST-1',
      periodYear: 2025,
      periodMonth: 3,
      amount: 18000,
      paidAmount: 18000,
      dueDate: '2025-03-10',
      createdAt: new Date('2025-03-10T00:00:00Z'),
      items: [{ label: 'Historical imported stay payments (not live rent)', amount: 18000 }],
      source: 'OPENING_BALANCE',
    },
  ];
  const payments = [
    { id: 300, organizationId: 10, invoiceId: 200, tenantId: 50, amount: 8000, source: 'NORMAL', method: 'UPI', reference: 'UPI-1', paidAt: '2026-12-03', approvalStatus: 'APPROVED' },
    { id: 301, organizationId: 10, invoiceId: 201, tenantId: 51, amount: 18000, source: 'HISTORICAL_IMPORT', method: 'CASH', reference: 'REG-1', paidAt: '2025-03-10', approvalStatus: 'APPROVED' },
  ];
  const complaints: Array<Record<string, any>> = [];

  let reqTenantId = 0;
  let reqPropId = 0;
  let reqInvoiceId = 0;

  const exec = {
    select() {
      return {
        from(table: unknown) {
          const chain: any = {
            where() {
              return chain;
            },
            limit() {
              if (table === schema.organizations) return Promise.resolve(organizations);
              if (table === schema.tenants) {
                const targetId = reqTenantId || invoices.find((i) => i.id === reqInvoiceId)?.tenantId;
                return Promise.resolve(tenants.filter((t) => t.id === targetId));
              }
              if (table === schema.properties) {
                const targetId =
                  reqPropId || tenants.find((t) => t.id === reqTenantId)?.propertyId || invoices.find((i) => i.id === reqInvoiceId)?.propertyId;
                return Promise.resolve(properties.filter((p) => p.id === targetId));
              }
              if (table === schema.invoices) return Promise.resolve(invoices.filter((i) => i.id === reqInvoiceId));
              return Promise.resolve([]);
            },
            then(resolve: (rows: unknown[]) => void) {
              if (table === schema.payments) return resolve(payments.filter((p) => p.invoiceId === reqInvoiceId));
              return resolve([]);
            },
          };
          return chain;
        },
      };
    },
    insert(table: unknown) {
      return {
        values(vals: Record<string, any>) {
          const created = { id: complaints.length + 1, ...vals };
          if (table === schema.complaints) complaints.push(created);
          return { returning: () => Promise.resolve([created]) };
        },
      };
    },
  };
  const database = { ...exec, transaction: async <T>(cb: (t: any) => Promise<T>) => cb(exec) };

  const postComplaintHandler = createPostComplaintHandler({
    database: database as never,
    auditTxWriter: async () => ({}) as never,
  });
  const receiptPdfHandler = createGetInvoiceReceiptPdfHandler({ database: database as never });

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = { id: 1, organizationId: 10, name: 'Owner', role: 'OWNER', assignedPropertyIds: [], organizationPropertyIds: [1, 2] };
    reqTenantId = 0;
    reqPropId = 0;
    reqInvoiceId = 0;
    next();
  });
  app.post('/api/operations/complaints', (req: any, res) => {
    reqTenantId = Number(req.body?.tenantId ?? 0);
    return postComplaintHandler(req, res);
  });
  app.get('/api/billing/invoices/:id/receipt.pdf', (req: any, res) => {
    reqInvoiceId = Number(req.params.id);
    return receiptPdfHandler(req, res);
  });

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Historical stay & archived property cannot file complaints
    const histComplaint = await fetch(`${baseUrl}/api/operations/complaints`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: 51, title: 'Leak', category: 'PLUMBING', priority: 'HIGH', description: 'Tap broken' }),
    });
    assert.equal(histComplaint.status, 409);

    const archComplaint = await fetch(`${baseUrl}/api/operations/complaints`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: 52, title: 'Leak', category: 'PLUMBING', priority: 'HIGH', description: 'Tap broken' }),
    });
    assert.equal(archComplaint.status, 409);

    const liveComplaint = await fetch(`${baseUrl}/api/operations/complaints`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: 50, title: 'Leak', category: 'PLUMBING', priority: 'HIGH', description: 'Tap broken' }),
    });
    assert.equal(liveComplaint.status, 201);
    assert.equal(complaints.length, 1);

    // 2. Receipt PDF blocks historical-only invoice (409) and generates live PDF without 'Assigned Bed'
    const histPdf = await fetch(`${baseUrl}/api/billing/invoices/201/receipt.pdf`);
    assert.equal(histPdf.status, 409);

    const livePdf = await fetch(`${baseUrl}/api/billing/invoices/200/receipt.pdf`);
    assert.equal(livePdf.status, 200);
    assert.equal(livePdf.headers.get('content-type'), 'application/pdf');
    const pdfText = Buffer.from(await livePdf.arrayBuffer()).toString('latin1');
    assert.match(pdfText, /^%PDF-/);
    assert.equal(pdfText.includes('Assigned Bed'), false);
  } finally {
    await closeServer(server);
  }
});

test('POST /api/operations/expenses and createExpenseRecord permit LIVE properties, return 409 for ARCHIVED/deleted properties, and reject cross-org or unauthorized managers', async () => {
  const properties = [
    { id: 1, organizationId: 10, recordStatus: 'ACTIVE', deletedAt: null },
    { id: 2, organizationId: 10, recordStatus: 'ARCHIVED', deletedAt: null },
    { id: 3, organizationId: 10, recordStatus: 'ACTIVE', deletedAt: null },
    { id: 4, organizationId: 10, recordStatus: 'ACTIVE', deletedAt: new Date('2026-12-01T00:00:00Z') },
    { id: 99, organizationId: 20, recordStatus: 'ACTIVE', deletedAt: null },
  ];
  const createdExpenses: any[] = [];
  const auditEntries: any[] = [];
  const dialect = new PgDialect();

  const matchesPropertyWhere = (row: (typeof properties)[number], whereExpr: unknown): boolean => {
    const q = dialect.sqlToQuery(whereExpr as any);
    const matchesOrg = !q.sql.includes('"organization_id" =') || q.params.includes(row.organizationId);
    const matchesId = !q.sql.includes('"properties"."id" =') || q.params.includes(row.id);
    return matchesOrg && matchesId;
  };

  const fakeDb: any = {
    async transaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const tx = {
        select() {
          return {
            from(table: unknown) {
              let whereExpr: unknown;
              const chain: any = {
                where(expr: unknown) {
                  whereExpr = expr;
                  return chain;
                },
                for() {
                  return chain;
                },
                limit() {
                  return chain;
                },
                then(resolve: (rows: any[]) => void) {
                  if (table === schema.properties) {
                    return resolve(properties.filter((p) => matchesPropertyWhere(p, whereExpr)));
                  }
                  if (table === schema.expenses) {
                    return resolve(createdExpenses);
                  }
                  return resolve([]);
                },
              };
              return chain;
            },
          };
        },
        insert(table: unknown) {
          return {
            values(val: any) {
              const chain: any = {
                onConflictDoNothing() {
                  return chain;
                },
                returning() {
                  if (table === schema.expenses) {
                    const row = {
                      id: createdExpenses.length + 1,
                      ...val,
                      createdAt: new Date(),
                      updatedAt: new Date(),
                    };
                    createdExpenses.push(row);
                    return Promise.resolve([row]);
                  }
                  return Promise.resolve([]);
                },
                then(resolve: (res: unknown) => void) {
                  if (table === schema.auditLogs) {
                    auditEntries.push(val);
                  }
                  return resolve([]);
                },
              };
              return chain;
            },
          };
        },
      };
      return fn(tx);
    },
  };

  const handler = createPostExpenseHandler({ database: fakeDb });

  let currentUser: any = {
    id: 1,
    organizationId: 10,
    role: 'OWNER',
    name: 'Owner 10',
    email: 'owner10@example.com',
    assignedPropertyIds: [],
    organizationPropertyIds: [1, 2, 3, 4],
  };

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = currentUser;
    next();
  });
  app.post('/api/operations/expenses', handler as any);

  const makePayload = (propertyId: number, suffix: string) => ({
    propertyId,
    category: 'MAINTENANCE' as const,
    amount: 1500,
    expenseDate: '2026-12-16',
    vendor: 'Plumbing Co',
    note: 'Pipe fix',
    idempotencyKey: `11111111-1111-4111-8111-11111111111${suffix}`,
  });

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Active property succeeds (201)
    const activeRes = await fetch(`${baseUrl}/api/operations/expenses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(makePayload(1, '1')),
    });
    assert.equal(activeRes.status, 201);
    assert.equal(createdExpenses.length, 1);
    assert.equal(auditEntries.length, 1);

    // 2. Archived property returns 409 without creating expense
    const archivedRes = await fetch(`${baseUrl}/api/operations/expenses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(makePayload(2, '2')),
    });
    assert.equal(archivedRes.status, 409);
    assert.equal(createdExpenses.length, 1);

    // 3. Soft-deleted property returns 409 without creating expense
    const deletedRes = await fetch(`${baseUrl}/api/operations/expenses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(makePayload(4, '3')),
    });
    assert.equal(deletedRes.status, 409);
    assert.equal(createdExpenses.length, 1);

    // 4. Cross-organization property rejected (403)
    const crossOrgRes = await fetch(`${baseUrl}/api/operations/expenses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(makePayload(99, '4')),
    });
    assert.equal(crossOrgRes.status, 403);
    assert.equal(createdExpenses.length, 1);

    // 5. Manager permissions: assigned active prop succeeds, unassigned prop rejected (403), archived prop rejected (409)
    currentUser = {
      id: 2,
      organizationId: 10,
      role: 'MANAGER',
      name: 'Manager 10',
      email: 'mgr10@example.com',
      assignedPropertyIds: [1, 2],
      organizationPropertyIds: [1, 2, 3, 4],
    };
    const mgrAllowedRes = await fetch(`${baseUrl}/api/operations/expenses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(makePayload(1, '5')),
    });
    assert.equal(mgrAllowedRes.status, 201);
    assert.equal(createdExpenses.length, 2);

    const mgrUnassignedRes = await fetch(`${baseUrl}/api/operations/expenses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(makePayload(3, '6')),
    });
    assert.equal(mgrUnassignedRes.status, 403);
    assert.equal(createdExpenses.length, 2);

    const mgrArchivedRes = await fetch(`${baseUrl}/api/operations/expenses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(makePayload(2, '7')),
    });
    assert.equal(mgrArchivedRes.status, 409);
    assert.equal(createdExpenses.length, 2);

    // 6. Direct createExpenseRecord guard rejects cross-org & deleted properties
    const directCrossOrg = await createExpenseRecord(
      {
        actor: currentUser,
        expense: makePayload(99, '8'),
        idempotencyKey: makePayload(99, '8').idempotencyKey,
      },
      fakeDb
    );
    assert.equal(directCrossOrg.kind, 'property-not-found');

    const directDeleted = await createExpenseRecord(
      {
        actor: currentUser,
        expense: makePayload(4, '9'),
        idempotencyKey: makePayload(4, '9').idempotencyKey,
      },
      fakeDb
    );
    assert.equal(directDeleted.kind, 'property-archived');
    assert.equal(createdExpenses.length, 2);
  } finally {
    await closeServer(server);
  }
});

test('Logbook partial OPENING_BALANCE dues and Already-Staying DUE_THIS_MONTH UNPAID dues appear on Home Screen (/api/dashboard) and Rent Tab (/api/billing/invoices)', async () => {
  const properties = [{ id: 1, organizationId: 10, name: 'Sunrise PG', recordStatus: 'ACTIVE', deletedAt: null }];
  const tenants = [
    {
      id: 61,
      organizationId: 10,
      propertyId: 1,
      bedId: 201,
      name: 'Logbook Partial Student',
      phone: '9876543210',
      recordSource: 'LIVE',
      status: 'ACTIVE',
      whatsappNotificationConsent: false,
      whatsappNotificationOptOutAt: null,
      deletedAt: null,
    },
    {
      id: 62,
      organizationId: 10,
      propertyId: 1,
      bedId: 202,
      name: 'Already Staying Due Student',
      phone: '9876543211',
      recordSource: 'LIVE',
      status: 'ACTIVE',
      whatsappNotificationConsent: false,
      whatsappNotificationOptOutAt: null,
      deletedAt: null,
    },
    {
      id: 63,
      organizationId: 10,
      propertyId: 1,
      bedId: 203,
      name: 'Already Staying Paid Student',
      phone: '9876543212',
      recordSource: 'LIVE',
      status: 'ACTIVE',
      whatsappNotificationConsent: false,
      whatsappNotificationOptOutAt: null,
      deletedAt: null,
    },
  ];
  const invoices = [
    // Logbook student with ₹5,000 total (₹2,000 past payment + ₹3,000 still pending)
    {
      id: 501,
      organizationId: 10,
      propertyId: 1,
      tenantId: 61,
      invoiceNumber: 'PGD/2026-27/0101',
      periodYear: 2026,
      periodMonth: 12,
      amount: 5000,
      paidAmount: 2000,
      source: 'OPENING_BALANCE',
      dueDate: '2099-12-31',
      status: 'UNPAID',
      createdAt: new Date('2026-12-30T00:00:00Z'),
    },
    // Already Staying student with DUE_THIS_MONTH ₹6,500 UNPAID due today
    {
      id: 502,
      organizationId: 10,
      propertyId: 1,
      tenantId: 62,
      invoiceNumber: 'PGD/2026-27/0102',
      periodYear: 2026,
      periodMonth: 12,
      amount: 6500,
      paidAmount: 0,
      source: 'OPENING_BALANCE',
      dueDate: '2099-12-31',
      status: 'UNPAID',
      createdAt: new Date('2026-12-30T00:00:00Z'),
    },
    // Already Staying student with PAID_THIS_MONTH ₹6,000 fully settled via HISTORICAL_IMPORT
    {
      id: 503,
      organizationId: 10,
      propertyId: 1,
      tenantId: 63,
      invoiceNumber: 'PGD/2026-27/0103',
      periodYear: 2026,
      periodMonth: 12,
      amount: 6000,
      paidAmount: 6000,
      source: 'OPENING_BALANCE',
      dueDate: '2026-12-31',
      status: 'PAID',
      createdAt: new Date('2026-12-30T00:00:00Z'),
    },
  ];
  const payments = [
    {
      id: 601,
      organizationId: 10,
      invoiceId: 501,
      tenantId: 61,
      amount: 2000,
      source: 'HISTORICAL_IMPORT',
      method: 'CASH',
      reference: 'BOOK-PART-1',
      approvalStatus: 'APPROVED',
      paidAt: '2026-12-10',
      createdAt: new Date('2026-12-30T00:00:00Z'),
    },
    {
      id: 602,
      organizationId: 10,
      invoiceId: 503,
      tenantId: 63,
      amount: 6000,
      source: 'HISTORICAL_IMPORT',
      method: 'CASH',
      reference: 'BOOK-PAID-1',
      approvalStatus: 'APPROVED',
      paidAt: '2026-12-10',
      createdAt: new Date('2026-12-30T00:00:00Z'),
    },
  ];

  // 1. Direct policy verification
  const isolated = policy.excludeHistoricalBillingRecords({ tenants, invoices, payments });
  assert.deepEqual(
    isolated.liveInvoices.map((i) => i.id),
    [501, 502],
    'Unpaid Logbook OPENING_BALANCE with historical partial payment (501) and DUE_THIS_MONTH (502) must stay live; settled PAID_THIS_MONTH (503) excluded'
  );
  assert.equal(isolated.historicalOpeningPaidByInvoiceId.get(501), 2000);

  const select = () => ({
    from(table: unknown) {
      const chain: any = {
        where() {
          return chain;
        },
        orderBy() {
          return chain;
        },
        limit() {
          return chain;
        },
        then(resolve: (rows: unknown[]) => void) {
          if (table === schema.properties) return resolve(properties);
          if (table === schema.invoices) return resolve(invoices);
          if (table === schema.tenants) return resolve(tenants);
          if (table === schema.beds)
            return resolve([
              { id: 201, organizationId: 10, propertyId: 1, roomId: 11, bedLabel: 'A1', status: 'OCCUPIED', notes: '' },
              { id: 202, organizationId: 10, propertyId: 1, roomId: 11, bedLabel: 'A2', status: 'OCCUPIED', notes: '' },
              { id: 203, organizationId: 10, propertyId: 1, roomId: 11, bedLabel: 'A3', status: 'OCCUPIED', notes: '' },
            ]);
          if (table === schema.rooms) return resolve([{ id: 11, organizationId: 10, propertyId: 1, roomNumber: '101' }]);
          if (table === schema.payments) return resolve(payments);
          if (table === schema.organizations) return resolve([{ id: 10, upiId: 'pg@okicici' }]);
          return resolve([]);
        },
      };
      return chain;
    },
  });

  const app = express();
  app.use('/api/dashboard', createDashboardRouter({
    database: { select } as never,
    listExpenses: async () => [],
    authenticate: (req: any, _res, next) => {
      req.user = {
        id: 1,
        organizationId: 10,
        role: 'OWNER',
        assignedPropertyIds: [],
        organizationPropertyIds: [1],
      };
      next();
    },
  }));
  app.get(
    '/api/billing/invoices',
    (req: any, _res, next) => {
      req.user = {
        id: 1,
        organizationId: 10,
        role: 'OWNER',
        assignedPropertyIds: [],
        organizationPropertyIds: [1],
      };
      next();
    },
    createGetBillingInvoicesHandler({ database: { select } as never }) as any
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // 2. Verify Home Screen (/api/dashboard)
    const dashRes = await fetch(`${baseUrl}/api/dashboard`);
    assert.equal(dashRes.status, 200);
    const dashBody = (await dashRes.json()) as any;
    assert.equal(dashBody.kpis.pendingThisMonth, 9500, 'Home screen Due must show 3000 + 6500 = 9500');
    assert.equal(dashBody.kpis.collectedThisMonth, 0, 'Pre-PGMantra historical payments must not inflate live collected income');
    assert.deepEqual(
      dashBody.unpaidInvoices.map((i: any) => ({ id: i.invoiceId, due: i.balanceDue, status: i.status })),
      [
        { id: 501, due: 3000, status: 'PARTIAL' },
        { id: 502, due: 6500, status: 'UNPAID' },
      ]
    );
    assert.equal(dashBody.needsAttention.partialInvoices.length, 1);
    assert.equal(dashBody.needsAttention.pendingInvoices.length, 1);
    assert.equal(dashBody.needsAttention.pendingInvoices[0].invoiceId, 502);

    // 3. Verify Rent Tab (/api/billing/invoices and ?status=PARTIAL)
    const billRes = await fetch(`${baseUrl}/api/billing/invoices`);
    assert.equal(billRes.status, 200);
    const billBody = (await billRes.json()) as any;
    assert.deepEqual(
      billBody.invoices.map((i: any) => ({ id: i.id, paid: i.paidAmount, due: i.balanceDue, status: i.status })),
      [
        { id: 501, paid: 2000, due: 3000, status: 'PARTIAL' },
        { id: 502, paid: 0, due: 6500, status: 'UNPAID' },
      ]
    );
    assert.equal(billBody.summary.totalPending, 9500);

    const partialOnlyRes = await fetch(`${baseUrl}/api/billing/invoices?status=PARTIAL`);
    assert.equal(partialOnlyRes.status, 200);
    const partialOnlyBody = (await partialOnlyRes.json()) as any;
    assert.deepEqual(
      partialOnlyBody.invoices.map((i: any) => i.id),
      [501],
      'Rent tab Partially Paid filter includes part-paid students with due'
    );
  } finally {
    await closeServer(server);
  }
});
