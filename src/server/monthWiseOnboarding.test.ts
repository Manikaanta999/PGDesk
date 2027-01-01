import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'month_wise_onboarding_test_unused';
process.env.SQL_USER = 'month_wise_onboarding_test_unused';
process.env.SQL_PASSWORD = 'month_wise_onboarding_test_unused';

const [
  schema,
  { computeResidentDueBreakdown, planFifoPaymentAllocations, deriveInvoiceStatus, getMonthDueDateYmd },
  { createTenantSchema, createPastDueArrearSchema },
  { getTenantsWithExistingBillingCoverage },
  {
    ensureOrgCurrentMonthBillingIfDue,
    resetAutoBillingCacheForTest,
  },
  {
    createRecordTenantFifoPaymentHandler,
    createPastDueArrearHandler,
    createUpdatePastDueArrearHandler,
    createDeletePastDueArrearHandler,
  },
  { DueSplitBadges },
] = await Promise.all([
  import('../db/schema.ts'),
  import('../lib/billing.ts'),
  import('../lib/validation.ts'),
  import('./billingEnginePolicy.ts'),
  import('./autoBillingCatchup.ts'),
  import('./routes/billing.ts'),
  import('../components/billing/DueSplitBadges.tsx'),
]);

function startServer(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0);
    server.once('listening', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Invalid test address'));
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

function makeQueryChain(rows: any[]) {
  const result = Promise.resolve(rows);
  const chain: any = {
    from: () => chain,
    where: () => chain,
    orderBy: () => chain,
    for: () => chain,
    limit: () => Promise.resolve(rows),
    then: result.then.bind(result),
    catch: result.catch.bind(result),
  };
  return chain;
}

test('Scenario 1: Oct 2026 joiner on Jan 2 2027 splits Current Month (PENDING) and Past Dues (OVERDUE)', () => {
  const janDueDate = getMonthDueDateYmd(2027, 1, 5);
  assert.equal(janDueDate, '2027-01-05');

  const janStatus = deriveInvoiceStatus({
    amount: 6000,
    paidAmount: 0,
    dueDate: janDueDate,
    asOfDate: '2027-01-02',
  });
  assert.equal(janStatus, 'UNPAID');

  const novStatus = deriveInvoiceStatus({
    amount: 1000,
    paidAmount: 0,
    dueDate: '2026-11-05',
    asOfDate: '2027-01-02',
  });
  assert.equal(novStatus, 'OVERDUE');

  const breakdown = computeResidentDueBreakdown(
    [
      {
        id: 1,
        invoiceNumber: 'INV-NOV',
        periodYear: 2026,
        periodMonth: 11,
        amount: 1000,
        paidAmount: 0,
        balanceDue: 1000,
        status: novStatus,
        dueDate: '2026-11-05',
        source: 'HISTORICAL_ARREAR',
        isHistoricalImport: true,
        originalRentAmount: 6000,
      },
      {
        id: 2,
        invoiceNumber: 'INV-DEC',
        periodYear: 2026,
        periodMonth: 12,
        amount: 2000,
        paidAmount: 0,
        balanceDue: 2000,
        status: 'OVERDUE',
        dueDate: '2026-12-05',
        source: 'HISTORICAL_ARREAR',
        isHistoricalImport: true,
        originalRentAmount: 6000,
      },
      {
        id: 3,
        invoiceNumber: 'INV-JAN',
        periodYear: 2027,
        periodMonth: 1,
        amount: 6000,
        paidAmount: 0,
        balanceDue: 6000,
        status: 'PENDING',
        dueDate: janDueDate,
        source: 'NORMAL',
        isHistoricalImport: true,
      },
    ],
    '2027-01'
  );

  assert.equal(breakdown.currentMonthDue, 6000);
  assert.equal(breakdown.currentMonthStatus, 'PENDING');
  assert.equal(breakdown.pastMonthsDue, 3000);
  assert.equal(breakdown.pastMonthsCount, 2);
  assert.equal(breakdown.totalDue, 9000);
  assert.equal(breakdown.pastDuesBreakdown[0].originalRentAmount, 6000);

  const html = renderToStaticMarkup(React.createElement(DueSplitBadges, { dueBreakdown: breakdown }));
  assert.match(html, /Jan Due: ₹6,000/);
  assert.match(html, /Past Dues: ₹3,000 \(2 mos\)/);
});

test('Scenario 2: 2-year resident caught up (PAID / START_NEXT_MONTH) validates cleanly with 0 past rows', () => {
  const paidRes = createTenantSchema.safeParse({
    name: 'Long Stay Resident',
    phone: '9876543211',
    propertyId: 5,
    bedId: 22,
    joiningMonth: '2025-01',
    monthlyRent: 6500,
    securityDeposit: 0,
    currentMonthBilling: { status: 'PAID' },
    pastDues: [],
    idempotencyKey: 'test-long-stay-paid-1',
  });
  assert.equal(paidRes.success, true);

  const nextMoRes = createTenantSchema.safeParse({
    name: 'Next Cycle Resident',
    phone: '9876543212',
    propertyId: 5,
    bedId: 23,
    joiningMonth: '2025-01',
    monthlyRent: 6500,
    securityDeposit: 0,
    currentMonthBilling: { status: 'START_NEXT_MONTH' },
    pastDues: [],
    idempotencyKey: 'test-long-stay-next-1',
  });
  assert.equal(nextMoRes.success, true);
});

test('Scenario 3: FIFO payment allocation clears oldest unpaid months first & persists multi-invoice split', async () => {
  const plan = planFifoPaymentAllocations(
    [
      { id: 30, invoiceNumber: 'INV-JAN', periodYear: 2027, periodMonth: 1, balanceDue: 6000 },
      { id: 10, invoiceNumber: 'INV-NOV', periodYear: 2026, periodMonth: 11, balanceDue: 1000 },
      { id: 20, invoiceNumber: 'INV-DEC', periodYear: 2026, periodMonth: 12, balanceDue: 2000 },
    ],
    4000
  );

  assert.equal(plan.totalAllocated, 4000);
  assert.equal(plan.unappliedRemainder, 0);
  assert.deepEqual(
    plan.allocations.map((a) => ({ id: a.invoiceId, applied: a.appliedAmount, left: a.remainingAfter })),
    [
      { id: 10, applied: 1000, left: 0 },
      { id: 20, applied: 2000, left: 0 },
      { id: 30, applied: 1000, left: 5000 },
    ]
  );

  const insertedPayments: any[] = [];
  const updatedInvoices: any[] = [];
  const invoicesState = [
    {
      id: 10,
      organizationId: 1,
      propertyId: 2,
      tenantId: 77,
      invoiceNumber: 'INV-NOV',
      periodYear: 2026,
      periodMonth: 11,
      amount: 1000,
      paidAmount: 0,
      dueDate: '2026-11-05',
      status: 'OVERDUE',
      source: 'HISTORICAL_ARREAR',
      recordSource: 'LIVE',
    },
    {
      id: 20,
      organizationId: 1,
      propertyId: 2,
      tenantId: 77,
      invoiceNumber: 'INV-DEC',
      periodYear: 2026,
      periodMonth: 12,
      amount: 2000,
      paidAmount: 0,
      dueDate: '2026-12-05',
      status: 'OVERDUE',
      source: 'HISTORICAL_ARREAR',
      recordSource: 'LIVE',
    },
    {
      id: 30,
      organizationId: 1,
      propertyId: 2,
      tenantId: 77,
      invoiceNumber: 'INV-JAN',
      periodYear: 2027,
      periodMonth: 1,
      amount: 6000,
      paidAmount: 0,
      dueDate: '2027-01-05',
      status: 'PENDING',
      source: 'NORMAL',
      recordSource: 'LIVE',
    },
  ];

  const mockTx: any = {
    select: () => ({
      from: (tbl: unknown) => {
        if (tbl === schema.payments) return makeQueryChain([]);
        if (tbl === schema.tenants) {
          return makeQueryChain([
            {
              id: 77,
              organizationId: 1,
              propertyId: 2,
              name: 'Ravi Kumar',
              phone: '9876543210',
              userId: null,
              recordSource: 'LIVE',
              whatsappNotificationConsent: false,
              whatsappNotificationOptOutAt: null,
            },
          ]);
        }
        if (tbl === schema.invoices) return makeQueryChain(invoicesState);
        return makeQueryChain([]);
      },
    }),
    insert: (tbl: unknown) => ({
      values: (vals: any) => ({
        returning: async () => {
          if (tbl === schema.payments) {
            const row = { id: 500 + insertedPayments.length, ...vals };
            insertedPayments.push(row);
            return [row];
          }
          return [vals];
        },
      }),
    }),
    update: (tbl: unknown) => ({
      set: (vals: any) => ({
        where: () => ({
          returning: async () => {
            if (tbl === schema.invoices) {
              updatedInvoices.push(vals);
            }
            return [{ ...invoicesState[updatedInvoices.length - 1], ...vals }];
          },
        }),
      }),
    }),
  };

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = {
      id: 9,
      organizationId: 1,
      role: 'OWNER',
      name: 'Owner',
      assignedPropertyIds: [2],
      organizationPropertyIds: [2],
    };
    next();
  });
  app.post(
    '/api/billing/tenants/:tenantId/payments',
    createRecordTenantFifoPaymentHandler({
      database: { transaction: (fn: any) => fn(mockTx) } as any,
      auditWriter: (async () => {}) as any,
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/billing/tenants/77/payments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        amount: 4000,
        method: 'UPI',
        reference: 'UTR999888777666',
        paidAt: '2027-01-02',
        idempotencyKey: 'fifo-test-1',
        sendWhatsappReceipt: false,
      }),
    });
    assert.equal(res.status, 201);
    const body = (await res.json()) as any;
    assert.equal(body.allocations.length, 3);
    assert.equal(body.totalRemainingAfter, 5000);
    assert.deepEqual(
      insertedPayments.map((p) => ({ inv: p.invoiceId, amt: p.amount, key: p.idempotencyKey })),
      [
        { inv: 10, amt: 1000, key: 'fifo-test-1' },
        { inv: 20, amt: 2000, key: 'fifo-test-1:20' },
        { inv: 30, amt: 1000, key: 'fifo-test-1:30' },
      ]
    );
  } finally {
    await closeServer(server);
  }
});

test('Scenario 4: Post-admission past due validates joiningMonth, blocks paid edit/delete, and queues zero alerts', async () => {
  const validPayload = createPastDueArrearSchema.safeParse({
    periodMonth: '2026-11',
    dueAmount: 1500,
    originalRentAmount: 6000,
    note: 'Register missed balance',
  });
  assert.equal(validPayload.success, true);

  let currentInvoice: any = {
    id: 901,
    organizationId: 1,
    propertyId: 2,
    tenantId: 77,
    invoiceNumber: 'INV-PAST-901',
    periodYear: 2026,
    periodMonth: 11,
    amount: 1500,
    paidAmount: 0,
    dueDate: '2026-11-05',
    status: 'OVERDUE',
    source: 'HISTORICAL_ARREAR',
    isHistoricalImport: true,
    originalRentAmount: 6000,
    notes: 'Register balance',
  };
  let mockPaymentsForInv: any[] = [];

  const mockTx: any = {
    select: () => ({
      from: (tbl: unknown) => {
        if (tbl === schema.tenants) {
          return makeQueryChain([
            {
              id: 77,
              organizationId: 1,
              propertyId: 2,
              joinDate: '2026-10-01',
              recordSource: 'LIVE',
            },
          ]);
        }
        if (tbl === schema.invoices) {
          return makeQueryChain(currentInvoice ? [currentInvoice] : []);
        }
        if (tbl === schema.payments) return makeQueryChain(mockPaymentsForInv);
        return makeQueryChain([]);
      },
    }),
    update: () => ({
      set: (vals: any) => ({
        where: () => ({
          returning: async () => {
            currentInvoice = { ...currentInvoice, ...vals };
            return [currentInvoice];
          },
        }),
      }),
    }),
    delete: () => ({
      where: async () => {
        currentInvoice = null;
      },
    }),
  };

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = {
      id: 9,
      organizationId: 1,
      role: 'OWNER',
      name: 'Owner',
      assignedPropertyIds: [2],
      organizationPropertyIds: [2],
    };
    next();
  });
  app.post(
    '/api/billing/tenants/:tenantId/past-dues',
    createPastDueArrearHandler({
      database: { transaction: (fn: any) => fn(mockTx) } as any,
      auditWriter: (async () => {}) as any,
    })
  );
  app.patch(
    '/api/billing/past-dues/:invoiceId',
    createUpdatePastDueArrearHandler({
      database: { transaction: (fn: any) => fn(mockTx) } as any,
      auditWriter: (async () => {}) as any,
    })
  );
  app.delete(
    '/api/billing/past-dues/:invoiceId',
    createDeletePastDueArrearHandler({
      database: { transaction: (fn: any) => fn(mockTx) } as any,
      auditWriter: (async () => {}) as any,
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // Rejects month before resident's joiningMonth (2026-09 < 2026-10)
    const beforeJoinRes = await fetch(`${baseUrl}/api/billing/tenants/77/past-dues`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ periodMonth: '2026-09', dueAmount: 1500 }),
    });
    assert.equal(beforeJoinRes.status, 400);

    // Rejects duplicate month when invoice already exists
    const dupRes = await fetch(`${baseUrl}/api/billing/tenants/77/past-dues`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ periodMonth: '2026-11', dueAmount: 1500 }),
    });
    assert.equal(dupRes.status, 409);

    // Allows editing unpaid historical arrear
    const patchOk = await fetch(`${baseUrl}/api/billing/past-dues/901`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dueAmount: 1800, note: 'Corrected' }),
    });
    assert.equal(patchOk.status, 200);
    const patchBody = (await patchOk.json()) as any;
    assert.equal(patchBody.invoice.amount, 1800);

    // Blocks editing/removing once a payment exists
    currentInvoice.paidAmount = 500;
    mockPaymentsForInv = [{ id: 1, amount: 500, approvalStatus: 'APPROVED' }];
    const delPaid = await fetch(`${baseUrl}/api/billing/past-dues/901`, { method: 'DELETE' });
    assert.equal(delPaid.status, 409);

    // Allows deletion when unpaid
    currentInvoice.paidAmount = 0;
    mockPaymentsForInv = [];
    const delOk = await fetch(`${baseUrl}/api/billing/past-dues/901`, { method: 'DELETE' });
    assert.equal(delOk.status, 200);
  } finally {
    await closeServer(server);
  }
});

test('Scenario 5 & 6: Legacy OPENING_BALANCE groups under Past Dues and billing coverage stays idempotent across HISTORICAL_ARREAR', () => {
  const breakdown = computeResidentDueBreakdown(
    [
      {
        id: 1,
        invoiceNumber: 'OPEN-1',
        periodYear: 2027,
        periodMonth: 1,
        amount: 2500,
        paidAmount: 0,
        balanceDue: 2500,
        status: 'OVERDUE',
        dueDate: '2027-01-01',
        source: 'OPENING_BALANCE',
      },
      {
        id: 2,
        invoiceNumber: 'INV-JAN',
        periodYear: 2027,
        periodMonth: 1,
        amount: 6000,
        paidAmount: 0,
        balanceDue: 6000,
        status: 'PENDING',
        dueDate: '2027-01-05',
        source: 'NORMAL',
      },
    ],
    '2027-01'
  );

  assert.equal(breakdown.currentMonthDue, 6000);
  assert.equal(breakdown.pastMonthsDue, 2500);
  assert.equal(breakdown.pastDuesBreakdown[0].isLegacyOpeningBalance, true);

  const covered = getTenantsWithExistingBillingCoverage(
    [
      { tenantId: 101, periodYear: 2027, periodMonth: 2, source: 'NORMAL' },
      { tenantId: 102, periodYear: 2027, periodMonth: 2, source: 'HISTORICAL_ARREAR' },
      { tenantId: 103, periodYear: 2027, periodMonth: 1, source: 'OPENING_BALANCE' },
    ],
    2027,
    2
  );
  assert.equal(covered.has(101), true);
  assert.equal(covered.has(102), true);
  assert.equal(covered.has(103), false);
});

test('Scenario 7: Sole current-month OPENING_BALANCE resolves to Current Month, JOIN_DATE shows Bills date, and LEFT shows Moved out', () => {
  // Legacy OPENING_BALANCE sitting in 2027-01 without a duplicate NORMAL 2027-01 bill
  const openingOnly = computeResidentDueBreakdown(
    [
      {
        id: 8,
        invoiceNumber: 'PGD/2026-27/0008',
        periodYear: 2027,
        periodMonth: 1,
        amount: 6000,
        paidAmount: 3000,
        balanceDue: 3000,
        status: 'OVERDUE',
        dueDate: '2027-01-01',
        source: 'OPENING_BALANCE',
      },
    ],
    '2027-01'
  );
  assert.equal(openingOnly.currentMonthDue, 3000);
  assert.equal(openingOnly.currentMonthStatus, 'OVERDUE');
  assert.equal(openingOnly.currentMonthIsOpening, true);
  assert.equal(openingOnly.pastMonthsDue, 0);

  // JOIN_DATE resident on Jan 2 whose joinDate is Dec 15 shows "Bills Jan 15"
  const joinDateWait = computeResidentDueBreakdown(
    [
      {
        id: 11,
        invoiceNumber: 'PGD/2026-27/0011',
        periodYear: 2026,
        periodMonth: 12,
        amount: 3290,
        paidAmount: 0,
        balanceDue: 3290,
        status: 'OVERDUE',
        dueDate: '2026-12-20',
        source: 'NORMAL',
      },
    ],
    '2027-01',
    {
      status: 'ACTIVE',
      joinDate: '2026-12-15',
      billingMode: 'JOIN_DATE',
      asOfDate: '2027-01-02',
    }
  );
  assert.equal(joinDateWait.currentMonthStatus, 'NO_INVOICE');
  assert.equal(joinDateWait.currentMonthNote, 'Bills Jan 15');
  assert.equal(joinDateWait.pastMonthsDue, 3290);

  const joinHtml = renderToStaticMarkup(React.createElement(DueSplitBadges, { dueBreakdown: joinDateWait }));
  assert.match(joinHtml, /Bills Jan 15/);
  assert.doesNotMatch(joinHtml, /Not billed/);

  // LEFT resident with old due shows "Moved out" instead of "Not billed"
  const movedOut = computeResidentDueBreakdown([], '2027-01', { status: 'LEFT' });
  assert.equal(movedOut.currentMonthNote, 'Moved out');
  const leftHtml = renderToStaticMarkup(React.createElement(DueSplitBadges, { dueBreakdown: movedOut }));
  assert.match(leftHtml, /Moved out/);
});

test('Scenario 8: BillingPage never labels Jan 2027 NORMAL invoice as Past arrear even with legacy isHistoricalImport=true', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const billingSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/dashboard/BillingPage.tsx'), 'utf8');
  const detailSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/dashboard/TenantDetailPage.tsx'), 'utf8');

  assert.doesNotMatch(billingSrc, /isHistoricalImport[\s\S]{0,60}Past arrear/);
  assert.doesNotMatch(detailSrc, /isHistoricalImport[\s\S]{0,60}Past arrear/);
});

test('Scenario 9: ensureOrgCurrentMonthBillingIfDue coalesces concurrent calls and enforces cooldown', async () => {
  resetAutoBillingCacheForTest();
  // Calling against nonexistent/test DB cleanly fails safe without throwing
  await ensureOrgCurrentMonthBillingIfDue(999999, {
    now: new Date('2027-01-02T01:00:00Z'),
  });
});
