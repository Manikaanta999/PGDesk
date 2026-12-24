import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import type { AuthRequest } from '../middleware/auth.ts';
import {
  applyEnquiryMasking,
  computeLeadEntitlements,
  DEFAULT_LEAD_MONETIZATION_CONFIG,
  getIstMonthKey,
  maskEmailAddress,
  maskPhoneNumber,
  resolveLeadMonetizationConfig,
} from '../lib/leadMonetization.ts';
import { listingSettingsUpdateSchema } from '../lib/validation.ts';
import type { SubscriptionPaymentAdapter } from './paymentAdapter.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_PORT = '1';
process.env.SQL_DB_NAME = 'lead_monetization_test_unused';
process.env.SQL_USER = 'lead_monetization_test_unused';
process.env.SQL_PASSWORD = 'lead_monetization_test_unused';

const [
  { schema },
  {
    createGetEnquiriesHandler,
    createLeadPackCheckoutHandler,
    createLeadPackConfirmHandler,
    createUnlockEnquiryHandler,
  },
] = await Promise.all([import('../db/index.ts'), import('./routes/operations.ts')]);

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

test('DEFAULT_LEAD_MONETIZATION_CONFIG keeps launch mode free-for-all while defining 2 free/month + ₹100 for 5 leads', () => {
  assert.equal(DEFAULT_LEAD_MONETIZATION_CONFIG.leadMonetizationEnabled, false);
  assert.equal(DEFAULT_LEAD_MONETIZATION_CONFIG.freeLeadsPerMonth, 2);
  assert.equal(DEFAULT_LEAD_MONETIZATION_CONFIG.leadPackCredits, 5);
  assert.equal(DEFAULT_LEAD_MONETIZATION_CONFIG.leadPackPricePaise, 10000);

  const resolved = resolveLeadMonetizationConfig({
    leadMonetization: {
      leadMonetizationEnabled: true,
      freeLeadsPerMonth: 2,
      leadPackCredits: 5,
      leadPackPricePaise: 10000,
    },
  });
  assert.equal(resolved.leadMonetizationEnabled, true);
  assert.equal(resolved.freeLeadsPerMonth, 2);
  assert.equal(resolved.leadPackCredits, 5);
  assert.equal(resolved.leadPackPricePaise, 10000);
});

test('maskPhoneNumber and maskEmailAddress obscure contact details cleanly without leaking raw numbers', () => {
  assert.equal(maskPhoneNumber('9876543210'), '98XXXXXX10');
  assert.equal(maskPhoneNumber('+91 98765 43210'), '98XXXXXX10');
  assert.equal(maskPhoneNumber(null), null);
  assert.equal(maskEmailAddress('rahul.kumar@gmail.com'), 'r***@gmail.com');
  assert.equal(maskEmailAddress(null), null);
});

test('computeLeadEntitlements gives unlimited free leads during launch override (leadMonetizationEnabled=false) and for LISTING_AND_SOFTWARE', () => {
  const enquiries = [
    { id: 1, createdAt: '2026-12-01T10:00:00Z' },
    { id: 2, createdAt: '2026-12-05T10:00:00Z' },
    { id: 3, createdAt: '2026-12-10T10:00:00Z' },
    { id: 4, createdAt: '2026-12-12T10:00:00Z' },
  ];

  // Launch mode OFF -> everything free for LISTING_ONLY
  const launchResult = computeLeadEntitlements({
    accountTier: 'LISTING_ONLY',
    config: DEFAULT_LEAD_MONETIZATION_CONFIG,
    enquiries,
    purchasedCreditsTotal: 0,
    unlockedEnquiryIds: [],
    now: new Date('2026-12-15T10:00:00Z'),
  });
  for (const e of enquiries) {
    assert.equal(launchResult.accessByEnquiryId.get(e.id)?.isUnlocked, true);
    assert.equal(launchResult.accessByEnquiryId.get(e.id)?.accessReason, 'FREE_LAUNCH');
  }

  // Monetization ON + LISTING_AND_SOFTWARE -> unlimited free
  const softwareResult = computeLeadEntitlements({
    accountTier: 'LISTING_AND_SOFTWARE',
    config: { ...DEFAULT_LEAD_MONETIZATION_CONFIG, leadMonetizationEnabled: true },
    enquiries,
    purchasedCreditsTotal: 0,
    unlockedEnquiryIds: [],
    now: new Date('2026-12-15T10:00:00Z'),
  });
  for (const e of enquiries) {
    assert.equal(softwareResult.accessByEnquiryId.get(e.id)?.isUnlocked, true);
    assert.equal(softwareResult.accessByEnquiryId.get(e.id)?.accessReason, 'SOFTWARE_INCLUDED');
  }
});

test('computeLeadEntitlements resets 2 free leads per IST calendar month and masks 3rd+ lead until unlocked', () => {
  const enquiries = [
    // November 2026 (IST)
    { id: 10, createdAt: '2026-11-10T10:00:00Z' },
    { id: 11, createdAt: '2026-11-12T10:00:00Z' },
    { id: 12, createdAt: '2026-11-20T10:00:00Z' },
    // December 2026 (IST) - quota resets!
    { id: 20, createdAt: '2026-12-02T10:00:00Z' },
    { id: 21, createdAt: '2026-12-04T10:00:00Z' },
    { id: 22, createdAt: '2026-12-08T10:00:00Z' },
  ];

  // UTC 2026-11-30T19:00:00Z is IST 2026-12-01 00:30 AM -> confirms IST boundary handling
  assert.equal(getIstMonthKey('2026-11-30T19:00:00Z'), '2026-12');

  const result = computeLeadEntitlements({
    accountTier: 'LISTING_ONLY',
    config: { ...DEFAULT_LEAD_MONETIZATION_CONFIG, leadMonetizationEnabled: true },
    enquiries,
    purchasedCreditsTotal: 5,
    unlockedEnquiryIds: [12],
    now: new Date('2026-12-15T10:00:00Z'),
  });

  assert.equal(result.accessByEnquiryId.get(10)?.accessReason, 'FREE_MONTHLY');
  assert.equal(result.accessByEnquiryId.get(11)?.accessReason, 'FREE_MONTHLY');
  assert.equal(result.accessByEnquiryId.get(12)?.accessReason, 'PAID_UNLOCK');
  assert.equal(result.accessByEnquiryId.get(20)?.accessReason, 'FREE_MONTHLY');
  assert.equal(result.accessByEnquiryId.get(21)?.accessReason, 'FREE_MONTHLY');
  assert.equal(result.accessByEnquiryId.get(22)?.accessReason, 'LOCKED');
  assert.equal(result.accessByEnquiryId.get(22)?.isMasked, true);

  assert.equal(result.summary.freeLeadsUsedThisMonth, 2);
  assert.equal(result.summary.freeLeadsRemainingThisMonth, 0);
  assert.equal(result.summary.paidLeadCreditsRemaining, 4);
  assert.equal(result.summary.lockedLeadsThisMonth, 1);
  assert.equal(result.summary.perLeadPricePaise, 2000);

  const maskedRow = applyEnquiryMasking(
    { id: 22, phone: '9876543210', email: 'student@example.com', createdAt: '2026-12-08T10:00:00Z' },
    result.accessByEnquiryId.get(22)!
  );
  assert.equal(maskedRow.phone, '98XXXXXX10');
  assert.equal(maskedRow.email, 's***@example.com');
  assert.equal(maskedRow.isMasked, true);
});

test('listingSettingsUpdateSchema validates lead monetization controls cleanly', () => {
  const valid = listingSettingsUpdateSchema.safeParse({
    listingMonthlyPricePaise: 0,
    showListingPricePublicly: false,
    leadMonetizationEnabled: true,
    freeLeadsPerMonth: 2,
    leadPackCredits: 5,
    leadPackPricePaise: 10000,
    reason: 'Enable paid lead packs after pilot',
  });
  assert.equal(valid.success, true);
});

function createFakeLeadDb() {
  const org = { id: 10, accountTier: 'LISTING_ONLY' };
  const properties = [{ id: 1, organizationId: 10, name: 'Sri Sai Boys PG', deletedAt: null }];
  const enquiries = [
    {
      id: 101,
      organizationId: 10,
      propertyId: 1,
      name: 'Kiran Reddy',
      phone: '9848011111',
      email: 'kiran@example.com',
      preferredRoomType: 'DOUBLE',
      moveInDate: '2026-12-20',
      message: 'Need 2-sharing near college',
      status: 'NEW_ENQUIRY',
      source: 'PUBLIC_LISTING',
      notes: '',
      createdAt: new Date('2026-12-02T09:00:00Z'),
      updatedAt: new Date('2026-12-02T09:00:00Z'),
    },
    {
      id: 102,
      organizationId: 10,
      propertyId: 1,
      name: 'Anusha Devi',
      phone: '9848022222',
      email: 'anusha@example.com',
      preferredRoomType: 'SINGLE',
      moveInDate: '2026-12-21',
      message: 'Single room enquiry',
      status: 'NEW_ENQUIRY',
      source: 'PUBLIC_LISTING',
      notes: '',
      createdAt: new Date('2026-12-04T09:00:00Z'),
      updatedAt: new Date('2026-12-04T09:00:00Z'),
    },
    {
      id: 103,
      organizationId: 10,
      propertyId: 1,
      name: 'Suresh Babu',
      phone: '9848033333',
      email: 'suresh@example.com',
      preferredRoomType: 'TRIPLE',
      moveInDate: '2026-12-22',
      message: 'Joining next week',
      status: 'NEW_ENQUIRY',
      source: 'PUBLIC_LISTING',
      notes: '',
      createdAt: new Date('2026-12-06T09:00:00Z'),
      updatedAt: new Date('2026-12-06T09:00:00Z'),
    },
  ];
  const auditLogs: Array<{
    id: number;
    organizationId: number;
    actorUserId: number | null;
    actorName: string;
    actorRole: string;
    action: string;
    entityType: string;
    entityId: string;
    metadata: Record<string, unknown>;
    createdAt: Date;
  }> = [];
  let auditSeq = 1;

  const makeApi = (): any => ({
    select() {
      const chain: any = {
        _table: null as unknown,
        from(tbl: unknown) {
          chain._table = tbl;
          return chain;
        },
        where() {
          return chain;
        },
        for() {
          return chain;
        },
        orderBy() {
          return chain;
        },
        limit() {
          return chain;
        },
        then(resolve: (val: unknown) => void, reject: (err: unknown) => void) {
          try {
            if (chain._table === schema.properties) return resolve(properties);
            if (chain._table === schema.organizations) return resolve([org]);
            if (chain._table === schema.enquiries) {
              return resolve([...enquiries].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()));
            }
            if (chain._table === schema.auditLogs) return resolve([...auditLogs]);
            return resolve([]);
          } catch (err) {
            return reject(err);
          }
        },
      };
      return chain;
    },
    insert(tbl: unknown) {
      return {
        values(val: any) {
          if (tbl === schema.auditLogs) {
            auditLogs.push({
              id: auditSeq++,
              createdAt: val.createdAt ?? new Date(),
              ...val,
            });
          }
          return Promise.resolve([]);
        },
      };
    },
    async transaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      return fn(makeApi());
    },
  });

  return { db: makeApi(), enquiries, auditLogs };
}

test('HTTP endpoints enforce masking after 2 free leads/mo, reject unlock without credits, process ₹100 5-lead pack idempotently, and unlock lead contact', async () => {
  const fake = createFakeLeadDb();
  const mockAdapter: SubscriptionPaymentAdapter = {
    provider: 'RAZORPAY',
    isConfigured: () => true,
    getStatus: () => ({ provider: 'RAZORPAY', configured: true, mode: 'SANDBOX', message: 'Test' }),
    async createOrder(input) {
      return {
        provider: 'RAZORPAY',
        providerOrderId: 'order_test_5pack_1',
        providerReference: input.referenceId,
        amountPaise: input.amountPaise,
        currency: 'INR',
        status: 'CREATED',
        checkoutMetadata: {
          provider: 'RAZORPAY',
          environment: 'TEST',
          keyId: 'rzp_test_12345',
          orderId: 'order_test_5pack_1',
          amount: input.amountPaise,
          currency: 'INR',
          checkoutScriptUrl: 'https://checkout.razorpay.com/v1/checkout.js',
        },
      };
    },
    async getPaymentOrderStatus(input) {
      return {
        provider: 'RAZORPAY',
        providerOrderId: input.providerOrderId,
        amountPaise: input.amountPaise,
        currency: input.currency,
        status: 'SUCCEEDED',
        providerPaymentId: 'pay_test_5pack_1',
      };
    },
    verifyCheckoutSignature: ({ signature }) => signature === 'valid_sig_hex',
    verifyWebhookSignature: () => ({ valid: true }),
    parseWebhookEvent: () => null,
    async refundPayment() {
      throw new Error('unused');
    },
  };

  const deps = {
    database: fake.db,
    paymentAdapter: mockAdapter,
    leadConfig: {
      leadMonetizationEnabled: true,
      freeLeadsPerMonth: 2,
      leadPackCredits: 5,
      leadPackPricePaise: 10000,
    },
  };

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as AuthRequest).user = {
      id: 7,
      organizationId: 10,
      role: 'OWNER',
      name: 'Sri Sai Owner',
      email: 'owner@srisai.test',
      phone: null,
      assignedPropertyIds: [],
      organizationPropertyIds: [1],
    };
    next();
  });
  app.get('/api/enquiries', createGetEnquiriesHandler(deps));
  app.post('/api/enquiries/lead-pack/checkout', createLeadPackCheckoutHandler(deps));
  app.post('/api/enquiries/lead-pack/confirm', createLeadPackConfirmHandler(deps));
  app.post('/api/enquiries/:id/unlock', createUnlockEnquiryHandler(deps));

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. First 2 free, 3rd masked
    const listRes1 = await fetch(`${baseUrl}/api/enquiries`);
    assert.equal(listRes1.status, 200);
    const listJson1 = (await listRes1.json()) as any;
    assert.equal(listJson1.enquiries.length, 3);
    assert.equal(listJson1.leadMonetizationSummary.freeLeadsRemainingThisMonth, 0);
    assert.equal(listJson1.leadMonetizationSummary.paidLeadCreditsRemaining, 0);

    const lead101 = listJson1.enquiries.find((e: any) => e.id === 101);
    const lead103 = listJson1.enquiries.find((e: any) => e.id === 103);
    assert.equal(lead101.phone, '9848011111');
    assert.equal(lead101.isMasked, false);
    assert.equal(lead103.phone, '98XXXXXX33');
    assert.equal(lead103.email, 's***@example.com');
    assert.equal(lead103.isMasked, true);

    // 2. Attempt unlock without credits -> 402
    const unlockFail = await fetch(`${baseUrl}/api/enquiries/103/unlock`, { method: 'POST' });
    assert.equal(unlockFail.status, 402);
    const unlockFailJson = (await unlockFail.json()) as any;
    assert.equal(unlockFailJson.code, 'LEAD_CREDITS_REQUIRED');

    // 3. Checkout ₹100 / 5 leads
    const checkoutRes = await fetch(`${baseUrl}/api/enquiries/lead-pack/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(checkoutRes.status, 201);
    const checkoutJson = (await checkoutRes.json()) as any;
    assert.equal(checkoutJson.packCredits, 5);
    assert.equal(checkoutJson.amountPaise, 10000);
    assert.equal(checkoutJson.perLeadPricePaise, 2000);

    // 4. Reject invalid Razorpay signature
    const badConfirm = await fetch(`${baseUrl}/api/enquiries/lead-pack/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        razorpay_order_id: 'order_test_5pack_1',
        razorpay_payment_id: 'pay_test_5pack_1',
        razorpay_signature: 'invalid_sig',
      }),
    });
    assert.equal(badConfirm.status, 400);

    // 5. Confirm payment -> +5 credits, and replay is idempotent (still 5!)
    const confirm1 = await fetch(`${baseUrl}/api/enquiries/lead-pack/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        razorpay_order_id: 'order_test_5pack_1',
        razorpay_payment_id: 'pay_test_5pack_1',
        razorpay_signature: 'valid_sig_hex',
      }),
    });
    assert.equal(confirm1.status, 200);
    const confirm1Json = (await confirm1.json()) as any;
    assert.equal(confirm1Json.creditsAdded, 5);
    assert.equal(confirm1Json.leadMonetizationSummary.paidLeadCreditsRemaining, 5);

    const confirmReplay = await fetch(`${baseUrl}/api/enquiries/lead-pack/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        razorpay_order_id: 'order_test_5pack_1',
        razorpay_payment_id: 'pay_test_5pack_1',
        razorpay_signature: 'valid_sig_hex',
      }),
    });
    assert.equal(confirmReplay.status, 200);
    const confirmReplayJson = (await confirmReplay.json()) as any;
    assert.equal(confirmReplayJson.alreadyCredited, true);
    assert.equal(confirmReplayJson.leadMonetizationSummary.paidLeadCreditsRemaining, 5);

    // 6. Unlock masked lead 103 -> 4 credits remaining, real contact returned; repeat unlock is idempotent
    const unlockOk = await fetch(`${baseUrl}/api/enquiries/103/unlock`, { method: 'POST' });
    assert.equal(unlockOk.status, 200);
    const unlockOkJson = (await unlockOk.json()) as any;
    assert.equal(unlockOkJson.enquiry.phone, '9848033333');
    assert.equal(unlockOkJson.enquiry.email, 'suresh@example.com');
    assert.equal(unlockOkJson.enquiry.isMasked, false);
    assert.equal(unlockOkJson.leadMonetizationSummary.paidLeadCreditsRemaining, 4);

    const unlockReplay = await fetch(`${baseUrl}/api/enquiries/103/unlock`, { method: 'POST' });
    assert.equal(unlockReplay.status, 200);
    const unlockReplayJson = (await unlockReplay.json()) as any;
    assert.equal(unlockReplayJson.alreadyUnlocked, true);
    assert.equal(unlockReplayJson.leadMonetizationSummary.paidLeadCreditsRemaining, 4);
  } finally {
    await closeServer(server);
  }
});
