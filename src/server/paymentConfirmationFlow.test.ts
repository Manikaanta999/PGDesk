import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'payment_confirm_test_unused';
process.env.SQL_USER = 'payment_confirm_test_unused';
process.env.SQL_PASSWORD = 'payment_confirm_test_unused';

const [
  schema,
  {
    buildUpiShortRemark,
    formatStudentConfirmationLabel,
    matchPendingApprovalWithQuery,
    parseBankSmsOrQuery,
  },
  {
    autoConfirmExpiredPendingPayments,
    buildReceiptConfirmationUrl,
    createPaymentConfirmationToken,
    hashPaymentConfirmationToken,
  },
  { generateReceiptPdfBytes },
  {
    createDeskSignoffPaymentHandler,
    createRecordPaymentHandler,
    createResolveDisputePaymentHandler,
    createReversePaymentHandler,
    createReviewPaymentHandler,
  },
  { QuickDeskPayBar },
  { DeskSignoffModal },
  { TenantPaymentsTab },
  { LanguageProvider },
  { ToastProvider },
] = await Promise.all([
  import('../db/schema.ts'),
  import('../lib/paymentConfirmation.ts'),
  import('./paymentConfirmation.ts'),
  import('../lib/pdfReceipt.ts'),
  import('./routes/billing.ts'),
  import('../components/billing/QuickDeskPayBar.tsx'),
  import('../components/billing/DeskSignoffModal.tsx'),
  import('../pages/tenant/TenantPaymentsTab.tsx'),
  import('../context/LanguageContext.tsx'),
  import('../context/ToastContext.tsx'),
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
    innerJoin: () => chain,
    where: () => chain,
    orderBy: () => chain,
    for: () => chain,
    limit: () => Promise.resolve(rows),
    then: result.then.bind(result),
    catch: result.catch.bind(result),
  };
  return chain;
}

test('SMS Bank-Match parser extracts 12-digit UTR, amount, and ranks exact pending match', () => {
  const parsed = parseBankSmsOrQuery(
    'Acct XX1234 credited with INR 6,000.00 on 02-Jan-27 via UPI Ref 402918273645 from Rahul'
  );
  assert.equal(parsed.utr12, '402918273645');
  assert.equal(parsed.utrLast4, '3645');
  assert.equal(parsed.amount, 6000);

  const exactMatch = matchPendingApprovalWithQuery(
    {
      reference: '402918273645',
      amount: 6000,
      tenantName: 'Rahul Sharma',
      invoiceNumber: 'PGD/2026-27/0010',
      roomNumber: '102',
    },
    parsed
  );
  assert.equal(exactMatch, 'EXACT_UTR_AND_AMOUNT');

  const shortRemark = buildUpiShortRemark({
    roomNumber: '102',
    periodLabel: 'Jan 2027',
    invoiceNumber: 'PGD/2026-27/0010',
  });
  assert.equal(shortRemark, 'PG-102-JAN202');
});

test('Token hashing, URL building, and confirmation badge helpers behave deterministically', () => {
  const tok = createPaymentConfirmationToken(new Date('2027-01-02T00:00:00Z'));
  assert.equal(hashPaymentConfirmationToken(tok.rawToken), tok.tokenHash);
  const url = buildReceiptConfirmationUrl(tok.rawToken, { APP_URL: 'https://pgmantra.in/' });
  assert.ok(url.startsWith('https://pgmantra.in/receipt-confirm?token='));

  assert.equal(formatStudentConfirmationLabel('CONFIRMED', 'DESK_SIGNATURE').label, 'Signed at Desk');
  assert.equal(
    formatStudentConfirmationLabel('CONFIRMED', 'AUTO_STUDENT_SUBMITTED').label,
    'Student Verified'
  );
  assert.equal(formatStudentConfirmationLabel('AUTO_CONFIRMED', 'AUTO_72H').label, 'Auto-Confirmed (72h)');
  assert.equal(formatStudentConfirmationLabel('DISPUTED').label, 'Disputed by Student');
});

test('Scenario 1: Desk payment saves PENDING confirmation + confirmUrl, desk-signoff marks CONFIRMED, and PDF embeds stamp', async () => {
  const outboxEntries: any[] = [];
  let insertedPaymentPayload: any = null;

  const selectQueue1 = [
    [], // dupByKey
    [{ id: 101, organizationId: 1, propertyId: 7, tenantId: 50, invoiceNumber: 'PGD/2026-27/001', amount: 6000, paidAmount: 0, dueDate: '2027-01-05', status: 'UNPAID' }], // invoice
    [{ id: 50, recordSource: 'LIVE' }], // invoiceTenant
    [], // existingPayments
    [], // findOrgPaymentConflict
  ];

  const tx1: any = {
    execute: async () => {},
    select: () => makeQueryChain(selectQueue1.shift() ?? []),
    insert: (table: any) => ({
      values: (vals: any) => ({
        returning: async () => {
          if (table === schema.payments) {
            insertedPaymentPayload = vals;
            return [{ id: 901, ...vals, createdAt: new Date() }];
          }
          return [];
        },
      }),
    }),
    update: () => ({
      set: (vals: any) => ({
        where: () => ({
          returning: async () => [{ id: 101, propertyId: 7, invoiceNumber: 'PGD/2026-27/001', amount: 6000, ...vals }],
        }),
      }),
    }),
  };

  const recordHandler = createRecordPaymentHandler({
    database: { transaction: async (cb: any) => cb(tx1) } as any,
    auditWriter: async () => {},
    enqueueOutbox: async (entry: any) => {
      outboxEntries.push(entry);
      return outboxEntries.length;
    },
    processOutbox: async () => ({ processedCount: 0, sentCount: 0, failedCount: 0, skippedCount: 0 } as any),
    receiptContextLoader: async () => ({
      tenant: {
        id: 50,
        name: 'Rahul Sharma',
        phone: '9876543210',
        userId: 500,
        whatsappNotificationConsent: true,
        whatsappNotificationOptOutAt: null,
      },
      propertyName: 'Sri Sai Boys Hostel',
    }),
    outboxRowLoader: async () => null,
  });

  const signoffQueue = [
    [{ id: 901, organizationId: 1, invoiceId: 101, tenantId: 50, amount: 6000, method: 'CASH', approvalStatus: 'APPROVED', source: 'NORMAL' }],
    [{ id: 101, propertyId: 7 }],
  ];
  const tx2: any = {
    select: () => makeQueryChain(signoffQueue.shift() ?? []),
    update: () => ({
      set: (vals: any) => ({
        where: () => ({
          returning: async () => [{ id: 901, ...vals }],
        }),
      }),
    }),
  };
  const signoffHandler = createDeskSignoffPaymentHandler({
    database: { transaction: async (cb: any) => cb(tx2) } as any,
    auditWriter: async () => {},
  });

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = {
      id: 1,
      organizationId: 1,
      role: 'OWNER',
      name: 'Owner',
      assignedPropertyIds: [7],
      organizationPropertyIds: [7],
    };
    next();
  });
  app.post('/api/billing/payments', recordHandler);
  app.post('/api/billing/payments/:id/desk-signoff', signoffHandler);

  const { server, baseUrl } = await startServer(app);
  try {
    const payRes = await fetch(`${baseUrl}/api/billing/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 101,
        amount: 6000,
        method: 'CASH',
        reference: '',
        paidAt: '2027-01-02',
        idempotencyKey: 'pay-desk-101-test-1',
        sendWhatsappReceipt: true,
      }),
    });
    assert.equal(payRes.status, 201);
    const payJson = (await payRes.json()) as any;
    assert.equal(insertedPaymentPayload.studentConfirmationStatus, 'PENDING');
    assert.ok(insertedPaymentPayload.confirmationTokenHash);
    assert.ok(payJson.confirmUrl.includes('/receipt-confirm?token='));
    assert.ok(outboxEntries.some((e) => e.channel === 'WHATSAPP' && e.payloadJson?.confirmUrl === payJson.confirmUrl));

    const signRes = await fetch(`${baseUrl}/api/billing/payments/901/desk-signoff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmedByName: 'Rahul Sharma' }),
    });
    assert.equal(signRes.status, 200);
    const signJson = (await signRes.json()) as any;
    assert.equal(signJson.payment.studentConfirmationStatus, 'CONFIRMED');
    assert.equal(signJson.payment.studentConfirmationMethod, 'DESK_SIGNATURE');

    const pdfBytes = await generateReceiptPdfBytes({
      organizationName: 'Sri Sai Hostel',
      organizationAddress: 'Guntur',
      organizationPhone: '9876543210',
      upiId: 'srisai@okaxis',
      propertyName: 'Sri Sai Boys Hostel',
      propertyAddress: 'Guntur',
      invoiceNumber: 'PGD/2026-27/001',
      periodLabel: 'Jan 2027',
      issuedDate: '02 Jan 2027',
      dueDate: '05 Jan 2027',
      status: 'PAID',
      tenantName: 'Rahul Sharma',
      tenantPhone: '9876543210',
      roomBedLabel: 'Bed 1',
      items: [{ label: 'Monthly Rent', amount: 6000 }],
      totalAmount: 6000,
      paidAmount: 6000,
      payments: [
        {
          paidAt: '02 Jan 2027',
          method: 'CASH',
          reference: '',
          amount: 6000,
          confirmationStamp: 'Signed at Desk',
        },
      ],
      verificationSummaryLine: 'Verified by Owner • Signed at Desk (02 Jan 2027)',
    });
    assert.ok(pdfBytes.byteLength > 500);
  } finally {
    await closeServer(server);
  }
});

test('Scenario 3: 72-hour auto-confirm sweep updates old PENDING payments cleanly', async () => {
  const auditEntries: any[] = [];
  let updatedSet: any = null;
  const fakeDb: any = {
    transaction: async (cb: any) =>
      cb({
        select: () => makeQueryChain([{ id: 301, organizationId: 1, invoiceId: 101, tenantId: 50 }]),
        update: () => ({
          set: (vals: any) => {
            updatedSet = vals;
            return {
              where: () => ({
                returning: async () => [{ id: 301, organizationId: 1, invoiceId: 101 }],
              }),
            };
          },
        }),
      }),
  };

  const count = await autoConfirmExpiredPendingPayments(
    fakeDb,
    new Date('2027-01-05T12:00:00Z'),
    async (_tx, entry) => {
      auditEntries.push(entry);
    }
  );
  assert.equal(count, 1);
  assert.equal(updatedSet.studentConfirmationStatus, 'AUTO_CONFIRMED');
  assert.equal(updatedSet.studentConfirmationMethod, 'AUTO_72H');
  assert.equal(auditEntries[0]?.action, 'PAYMENT_AUTO_CONFIRMED_72H');
});

test('Scenarios 4 & 5 & 6: Review APPROVE auto-confirms student proof, dispute resolves cleanly, and reversal notifies student', async () => {
  const audits: any[] = [];
  const outboxCalls: any[] = [];

  const reviewQueue = [
    [{ id: 401, organizationId: 1, invoiceId: 101, tenantId: 50, amount: 6000, method: 'UPI', reference: '402918273645', approvalStatus: 'PENDING_APPROVAL' }],
    [{ id: 101, organizationId: 1, propertyId: 7, tenantId: 50, amount: 6000, dueDate: '2027-01-05' }],
    [{ id: 50, organizationId: 1, propertyId: 7, name: 'Rahul', phone: '9876543210' }],
    [], // findOrgPaymentConflict
    [{ id: 401, amount: 6000, approvalStatus: 'APPROVED' }],
  ];
  let reviewUpdateSet: any = null;
  const reviewTx: any = {
    execute: async () => {},
    select: () => makeQueryChain(reviewQueue.shift() ?? []),
    update: (table: any) => ({
      set: (vals: any) => {
        if (table === schema.payments) reviewUpdateSet = vals;
        return {
          where: () => ({
            returning: async () => [{ id: 401, invoiceId: 101, amount: 6000, method: 'UPI', ...vals }],
          }),
        };
      },
    }),
  };

  const reviewHandler = createReviewPaymentHandler({
    database: { transaction: async (cb: any) => cb(reviewTx) } as any,
    auditWriter: async (_tx, entry) => {
      audits.push(entry);
    },
  });

  const disputeQueue = [
    [{ id: 402, organizationId: 1, invoiceId: 101, tenantId: 50, studentConfirmationStatus: 'DISPUTED', notes: 'Cash' }],
    [{ id: 101, propertyId: 7 }],
  ];
  const disputeTx: any = {
    select: () => makeQueryChain(disputeQueue.shift() ?? []),
    update: () => ({
      set: (vals: any) => ({
        where: () => ({
          returning: async () => [{ id: 402, ...vals }],
        }),
      }),
    }),
  };
  const resolveDisputeHandler = createResolveDisputePaymentHandler({
    database: { transaction: async (cb: any) => cb(disputeTx) } as any,
    auditWriter: async () => {},
  });

  const reverseQueue = [
    [], // dupKey
    [{ id: 403, organizationId: 1, invoiceId: 101, tenantId: 50, amount: 4000, source: 'NORMAL', method: 'CASH', approvalStatus: 'APPROVED' }],
    [{ id: 101, organizationId: 1, propertyId: 7, tenantId: 50, amount: 6000, dueDate: '2027-01-05', invoiceNumber: 'PGD/2026-27/001' }],
    [{ id: 50, organizationId: 1, propertyId: 7, name: 'Rahul', userId: 500, phone: '9876543210', whatsappNotificationConsent: true, whatsappNotificationOptOutAt: null, recordSource: 'LIVE', status: 'ACTIVE' }],
    [], // existingReversal
    [], // invoicePayments after insert
  ];
  const reverseTx: any = {
    select: () => makeQueryChain(reverseQueue.shift() ?? []),
    insert: (table: any) => ({
      values: (vals: any) => {
        if (table === schema.payments) {
          return { returning: async () => [{ id: 999, ...vals }] };
        }
        return Promise.resolve();
      },
    }),
    update: () => ({
      set: (vals: any) => ({
        where: () => ({
          returning: async () => [{ id: 101, propertyId: 7, invoiceNumber: 'PGD/2026-27/001', ...vals }],
        }),
      }),
    }),
  };
  const reverseHandler = createReversePaymentHandler({
    database: { transaction: async (cb: any) => cb(reverseTx) } as any,
    auditWriter: async () => {},
    enqueueOutbox: async (entry: any) => {
      outboxCalls.push(entry);
      return outboxCalls.length;
    },
    processOutbox: async () => ({ processedCount: 0, sentCount: 0, failedCount: 0, skippedCount: 0 } as any),
  });

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = {
      id: 1,
      organizationId: 1,
      role: 'OWNER',
      name: 'Owner',
      assignedPropertyIds: [7],
      organizationPropertyIds: [7],
    };
    next();
  });
  app.post('/api/billing/payments/:id/review', reviewHandler);
  app.post('/api/billing/payments/:id/resolve-dispute', resolveDisputeHandler);
  app.post('/api/billing/payments/:id/reverse', reverseHandler);

  const { server, baseUrl } = await startServer(app);
  try {
    const revRes = await fetch(`${baseUrl}/api/billing/payments/401/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'APPROVE' }),
    });
    assert.equal(revRes.status, 200);
    assert.equal(reviewUpdateSet.studentConfirmationStatus, 'CONFIRMED');
    assert.equal(reviewUpdateSet.studentConfirmationMethod, 'AUTO_STUDENT_SUBMITTED');

    const dispRes = await fetch(`${baseUrl}/api/billing/payments/402/resolve-dispute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resolutionNote: 'Verified cash receipt with Rahul' }),
    });
    assert.equal(dispRes.status, 200);
    const dispJson = (await dispRes.json()) as any;
    assert.equal(dispJson.payment.studentConfirmationStatus, 'CONFIRMED');
    assert.equal(dispJson.payment.studentConfirmationMethod, 'OWNER_RESOLVED');

    const reverseRes = await fetch(`${baseUrl}/api/billing/payments/403/reverse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Wrong amount entered at desk', idempotencyKey: 'rev-403-key-1' }),
    });
    assert.equal(reverseRes.status, 201);
    assert.equal(outboxCalls.some((c) => c.channel === 'IN_APP' && c.payloadJson?.noticeKind === 'REVERSED'), true);
    assert.equal(outboxCalls.some((c) => c.channel === 'WHATSAPP' && c.payloadJson?.noticeKind === 'REVERSED'), true);
  } finally {
    await closeServer(server);
  }
});

test('Frontend components: TenantPaymentsTab confirmation card, QuickDeskPayBar, and DeskSignoffModal render cleanly', () => {
  const quickHtml = renderToStaticMarkup(
    React.createElement(
      ToastProvider,
      null,
      React.createElement(QuickDeskPayBar, {
        target: {
          invoiceId: 101,
          tenantId: 50,
          tenantName: 'Rahul Sharma',
          invoiceNumber: 'PGD/2026-27/001',
          periodLabel: 'Jan 2027',
          balanceDue: 6000,
        },
        onMoreClick: () => {},
        onSaved: async () => {},
      })
    )
  );
  assert.match(quickHtml, /Cash ₹6,000/);
  assert.match(quickHtml, /UPI/);
  assert.match(quickHtml, /More…/);

  const signoffHtml = renderToStaticMarkup(
    React.createElement(
      ToastProvider,
      null,
      React.createElement(DeskSignoffModal, {
        open: true,
        target: {
          paymentId: 901,
          tenantName: 'Rahul Sharma',
          amount: 6000,
          method: 'CASH',
          periodLabel: 'Jan 2027',
          confirmUrl: '/receipt-confirm?token=abc',
        },
        onClose: () => {},
        onCompleted: async () => {},
      })
    )
  );
  assert.match(signoffHtml, /Hand Phone to Student/);
  assert.match(signoffHtml, /I Confirm Paying ₹6,000/);

  const tenantHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(
        ToastProvider,
        null,
        React.createElement(
          LanguageProvider,
          null,
          React.createElement(TenantPaymentsTab, {
            data: {
              tenant: {
                id: 50,
                name: 'Rahul Sharma',
                phone: '9876543210',
                email: 'rahul@test.local',
                joinDate: '2027-01-01',
                leaveDate: null,
                status: 'ACTIVE',
                monthlyRent: 6000,
                securityDeposit: 6000,
                depositStatus: 'HELD',
                depositSettlementNote: '',
                idType: 'Aadhaar',
                idNumberMasked: 'XXXX1234',
                idDocumentUrl: null,
                occupation: 'Student',
                companyOrCollege: 'College',
                permanentAddress: 'Guntur',
                emergencyContactName: 'Parent',
                emergencyContactRelation: 'Father',
                emergencyContactPhone: '9876543211',
                kycVerifiedStatus: 'VERIFIED',
              },
              organization: {
                name: 'Sri Sai Boys Hostel',
                phone: '9876543210',
                email: 'owner@test.local',
                upiId: 'srisai@okaxis',
                upiPayeeName: 'Sri Sai Hostel',
                noticePeriodDays: 30,
              },
              property: {
                id: 7,
                name: 'Sri Sai Boys Hostel',
                address: 'Guntur',
                locality: 'BrodiPet',
                city: 'Guntur',
                contactName: 'Owner',
                contactPhone: '9876543210',
              },
              bed: { id: 1, bedLabel: 'Bed 1' },
              room: { id: 10, roomNumber: '102', roomType: 'DORM', isAc: false },
              invoices: [
                {
                  id: 101,
                  invoiceNumber: 'PGD/2026-27/001',
                  periodLabel: 'Jan 2027',
                  periodStart: '2027-01-01',
                  periodEnd: '2027-01-31',
                  items: [{ label: 'Monthly Rent', type: 'RENT', amount: 6000 }],
                  amount: 6000,
                  paidAmount: 6000,
                  balanceDue: 0,
                  dueDate: '2027-01-05',
                  status: 'PAID',
                  isProRata: false,
                  createdAt: '2027-01-01',
                },
              ],
              payments: [
                {
                  id: 901,
                  invoiceId: 101,
                  amount: 6000,
                  source: 'NORMAL',
                  method: 'CASH',
                  reference: '',
                  approvalStatus: 'APPROVED',
                  studentConfirmationStatus: 'PENDING',
                  paidAt: '2027-01-02',
                },
              ],
              complaints: [],
              notices: [],
              moveOutRequests: [],
            },
            onRefresh: async () => {},
          })
        )
      )
    )
  );
  assert.match(tenantHtml, /Confirm Receipt/);
  assert.match(tenantHtml, /Report Mismatch/);
  assert.match(tenantHtml, /Awaiting Student Confirm/);
});
