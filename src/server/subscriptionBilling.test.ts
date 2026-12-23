import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test from 'node:test';
import { createHmac } from 'node:crypto';
import cookieParser from 'cookie-parser';
import express from 'express';
import { SESSION_COOKIE_NAME } from '../lib/authRoles.ts';
import { createCsrfOriginGuard } from '../middleware/security.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'm2_sub_billing_test_unused';
process.env.SQL_USER = 'm2_sub_billing_test_unused';
process.env.SQL_PASSWORD = 'm2_sub_billing_test_unused';

import type {
  PaymentWebhookEventRecord,
  SubscriptionBillingRepository,
  SubscriptionInvoiceLineItemRecord,
  SubscriptionInvoiceRecord,
  SubscriptionPaymentAttemptRecord,
  SubscriptionRefundRecord,
} from './subscriptionBilling.ts';
import type { CouponRedemptionRow, PersistedCouponRow } from './coupons/couponService.ts';
import type { PersistedPlatformSettingsRow } from './platformSettings.ts';
import type {
  OrganizationSnapshotRow,
  SubscriptionEventRow,
  SubscriptionRow,
} from './subscriptions.ts';

const [
  {
    PaymentAdapterError,
    buildSignedSandboxWebhookEvent,
    createRazorpayPaymentAdapter,
    isDefiniteOrderCreationRejection,
    isMinimumRazorpayOrderAmountPaise,
    createSandboxPaymentAdapter,
    createPaytmPaymentAdapter,
    createPaytmCallbackSignatureForTesting,
    createPaytmSignatureForTesting,
    getSubscriptionPaymentAdapter,
    verifyRazorpayCheckoutSignature,
    resolveRazorpayFeeBearer,
  },
  {
    SubscriptionBillingError,
    buildSubscriptionQuotePreview,
    cancelRazorpayCheckoutAttempt,
    generateSubscriptionInvoice,
    initiateSubscriptionPayment,
    reconcileSubscriptionPaymentOrder,
    processSubscriptionWebhook,
    recordSubscriptionRefund,
    reconcileSubscriptionRefundStatus,
  },
  { createSubscriptionWebhookRouter },
] = await Promise.all([
  import('./paymentAdapter.ts'),
  import('./subscriptionBilling.ts'),
  import('./routes/subscriptionWebhook.ts'),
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

interface BillingTestStore {
  orgs: Map<number, OrganizationSnapshotRow>;
  subscriptions: SubscriptionRow[];
  events: SubscriptionEventRow[];
  settings: PersistedPlatformSettingsRow[];
  rules: import('./pricing/rulesEngine.ts').PricingRuleRecord[];
  assignments: import('./pricing/rulesEngine.ts').OrganizationPricingAssignmentRecord[];
  coupons: PersistedCouponRow[];
  couponAssignments: Array<{ organizationId: number; couponId: number; isActive: boolean }>;
  couponRedemptions: CouponRedemptionRow[];
  invoices: SubscriptionInvoiceRecord[];
  lineItems: SubscriptionInvoiceLineItemRecord[];
  attempts: SubscriptionPaymentAttemptRecord[];
  refunds: SubscriptionRefundRecord[];
  webhooks: PaymentWebhookEventRecord[];
  audits: Array<Record<string, unknown>>;
  nextId: number;
}

function createBillingTestStore(): BillingTestStore {
  const now = new Date('2026-12-01T00:00:00Z');
  return {
    orgs: new Map([
      [
        1,
        {
          id: 1,
          name: 'Demo Hostel',
          slug: 'demo-hostel',
          commercialClassification: 'CUSTOMER',
          planTier: 'STARTER',
          subscriptionStatus: 'TRIALING',
          trialStartedAt: new Date('2026-11-15T00:00:00Z'),
          trialEndsAt: new Date('2026-12-15T00:00:00Z'),
          pilotEntitlement: false,
          subscriptionUpdatedAt: now,
          renewalAt: null,
          graceEndsAt: null,
          suspendedAt: null,
        },
      ],
    ]),
    subscriptions: [
      {
        id: 1,
        organizationId: 1,
        planTier: 'STARTER',
        status: 'TRIALING',
        billingPeriod: 'MONTHLY',
        pricingRuleId: null,
        pricingVersionId: null,
        activationEvent: 'OWNER_ACCOUNT_ACTIVATED',
        activatedAt: new Date('2026-11-15T00:00:00Z'),
        trialStartedAt: new Date('2026-11-15T00:00:00Z'),
        trialEndsAt: new Date('2026-12-15T00:00:00Z'),
        currentPeriodStart: null,
        currentPeriodEnd: null,
        renewalAt: null,
        graceEndsAt: null,
        priceLockUntil: null,
        cancelledAt: null,
        cancellationReason: null,
        suspendedAt: null,
        suspensionReason: null,
        expiredAt: null,
        autoRenew: true,
        isFirstSubscription: true,
        createdByUserId: 1,
        createdAt: now,
        updatedAt: now,
      },
    ],
    events: [],
    settings: [
      {
        id: 1,
        versionNumber: 1,
        trialDurationDays: 30,
        gracePeriodDays: 7,
        defaultBillingPeriod: 'MONTHLY',
        commercialRuleConfirmed: true,
        introEligibilityUnit: 'NONE',
        introEligibilityThreshold: 100,
        paymentRetryMaxAttempts: 2,
        paymentRetryBackoffHours: 24,
        expiryBehavior: 'READ_ONLY_GRACE',
        suspensionPolicy: 'MANUAL_AND_AUTO_PAST_DUE',
        walletLowBalanceThresholdPaise: 10000n,
        walletInsufficientBalancePolicy: 'BLOCK_OWNER_FUNDED',
        planEntitlementsJson: {},
        notificationFundingPolicyJson: {},
        commercialDescriptionsJson: {},
        listingMonthlyPricePaise: 0,
        showListingPricePublicly: false,
        createdByUserId: 1,
        reason: 'Initial settings',
        effectiveFrom: now,
        isActive: true,
        createdAt: now,
      },
    ],
    rules: [
      {
        ruleId: 'global-monthly-v1',
        name: 'Standard Commercial Monthly',
        description: '₹2/bed + ₹100 platform charge',
        scope: 'GLOBAL_DEFAULT',
        pricingModel: 'PER_BED_PLUS_PLATFORM',
        offer: null,
        planTier: null,
        billingPeriod: 'MONTHLY',
        customBillingMonths: null,
        perBedChargePaise: 200,
        fixedPlatformChargePaise: 10_000,
        additionalPropertyChargePaise: 5_000,
        minimumMonthlyPaise: 0,
        annualDiscountBasisPoints: 1_000,
        gstRateBasisPoints: 1_800,
        gstEnabled: true,
        minBedCount: null,
        maxBedCount: null,
        minTenantCount: null,
        maxTenantCount: null,
        introEligibilityUnit: 'NONE',
        introEligibilityThreshold: null,
        firstYearEligible: true,
        renewalEligible: true,
        introductoryEligible: false,
        commercialRuleConfirmed: true,
        priority: 100,
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        status: 'PUBLISHED',
        revision: 1,
        replacesRuleId: null,
      },
    ],
    assignments: [],
    coupons: [
      {
        id: 10,
        code: 'WELCOME50',
        name: 'Welcome ₹50 off',
        description: '₹50 discount',
        discountType: 'FIXED_AMOUNT',
        discountValue: 5000n,
        maxDiscountCapPaise: null,
        minInvoiceSubtotalPaise: 0n,
        startsAt: new Date('2026-01-01T00:00:00Z'),
        expiresAt: new Date('2027-01-01T00:00:00Z'),
        isActive: true,
        retiredAt: null,
        retiredByUserId: null,
        maxTotalRedemptions: 1,
        maxRedemptionsPerOrg: 1,
        currentRedemptionsCount: 0,
        eligiblePlans: [],
        allowedBillingPeriods: [],
        newCustomerEligible: true,
        existingCustomerEligible: true,
        firstSubscriptionEligible: true,
        renewalEligible: true,
        minBedCount: null,
        maxBedCount: null,
        minTenantCount: null,
        maxTenantCount: null,
        restrictToAssignedOrgs: false,
        stackable: false,
        createdByUserId: 1,
        createdAt: now,
        updatedAt: now,
      },
    ],
    couponAssignments: [],
    couponRedemptions: [],
    invoices: [],
    lineItems: [],
    attempts: [],
    refunds: [],
    webhooks: [],
    audits: [],
    nextId: 100,
  };
}

function createBillingRepo(store: BillingTestStore): SubscriptionBillingRepository {
  return {
    async transaction(fn) {
      const snap = structuredClone(store);
      try {
        const settingsTx = {
          async findActiveSettings(now: Date) {
            return (
              store.settings.find((s) => s.isActive && s.effectiveFrom.getTime() <= now.getTime()) ??
              null
            );
          },
        };
        const auditExecutor = {
          insert: () => ({
            values: async (v: unknown) => {
              store.audits.push(v as Record<string, unknown>);
            },
          }),
        };
        const subscriptionTx: import('./subscriptions.ts').SubscriptionTx = {
          async lockOrganization(orgId) {
            return store.orgs.get(orgId) ?? null;
          },
          async updateOrganization(orgId, patch) {
            const cur = store.orgs.get(orgId)!;
            const next = { ...cur, ...patch };
            store.orgs.set(orgId, next);
            return next;
          },
          async findLatestSubscription(orgId) {
            return store.subscriptions.filter((s) => s.organizationId === orgId).at(-1) ?? null;
          },
          async lockLatestSubscription(orgId) {
            return store.subscriptions.filter((s) => s.organizationId === orgId).at(-1) ?? null;
          },
          async insertSubscription(values) {
            const row: SubscriptionRow = {
              id: store.nextId++,
              organizationId: values.organizationId,
              planTier: values.planTier ?? 'STARTER',
              status: values.status ?? 'PILOT',
              billingPeriod: values.billingPeriod ?? 'MONTHLY',
              pricingRuleId: values.pricingRuleId ?? null,
              pricingVersionId: values.pricingVersionId ?? null,
              activationEvent: values.activationEvent ?? null,
              activatedAt: values.activatedAt ?? null,
              trialStartedAt: values.trialStartedAt ?? null,
              trialEndsAt: values.trialEndsAt ?? null,
              currentPeriodStart: values.currentPeriodStart ?? null,
              currentPeriodEnd: values.currentPeriodEnd ?? null,
              renewalAt: values.renewalAt ?? null,
              graceEndsAt: values.graceEndsAt ?? null,
              priceLockUntil: values.priceLockUntil ?? null,
              cancelledAt: values.cancelledAt ?? null,
              cancellationReason: values.cancellationReason ?? null,
              suspendedAt: values.suspendedAt ?? null,
              suspensionReason: values.suspensionReason ?? null,
              expiredAt: values.expiredAt ?? null,
              autoRenew: values.autoRenew ?? true,
              isFirstSubscription: values.isFirstSubscription ?? true,
              createdByUserId: values.createdByUserId ?? null,
              createdAt: values.createdAt ?? new Date(),
              updatedAt: values.updatedAt ?? new Date(),
            };
            store.subscriptions.push(row);
            return row;
          },
          async allocateStandardCustomerCohort() {
            return { cohortPosition: 1, assignedPlatformFeePaise: 5000n };
          },
          async updateSubscription(subscriptionId, patch) {
            const idx = store.subscriptions.findIndex((s) => s.id === subscriptionId);
            const next = { ...store.subscriptions[idx], ...patch };
            store.subscriptions[idx] = next;
            return next;
          },
          async findExpiredTrialOrganizations() {
            return [];
          },
          async findExpiredGraceOrganizations() {
            return [];
          },
          async insertSubscriptionEvent(values) {
            const row: SubscriptionEventRow = {
              id: store.nextId++,
              subscriptionId: values.subscriptionId,
              organizationId: values.organizationId,
              eventType: values.eventType,
              fromStatus: values.fromStatus ?? null,
              toStatus: values.toStatus,
              actorUserId: values.actorUserId ?? null,
              reason: values.reason ?? null,
              metadataJson: (values.metadataJson ?? {}) as Record<string, unknown>,
              createdAt: values.createdAt ?? new Date(),
            };
            store.events.push(row);
            return row;
          },
          async listSubscriptionEvents(orgId) {
            return store.events.filter((e) => e.organizationId === orgId);
          },
          settingsTx,
          auditExecutor,
        };

        const couponTx: import('./coupons/couponService.ts').CouponTx = {
          async insertCoupon() {
            throw new Error('Not needed in billing test');
          },
          async findCouponById(id) {
            return store.coupons.find((c) => c.id === id) ?? null;
          },
          async findCouponByCode(code) {
            return store.coupons.find((c) => c.code === code) ?? null;
          },
          async lockCouponByIdForUpdate(id) {
            return store.coupons.find((c) => c.id === id) ?? null;
          },
          async lockCouponByCodeForUpdate(code) {
            return store.coupons.find((c) => c.code === code) ?? null;
          },
          async updateCoupon() {
            return null;
          },
          async upsertOrganizationCouponAssignment() {},
          async deactivateOrganizationCouponAssignment() {
            return false;
          },
          async isOrganizationAssignedToCoupon(orgId, couponId) {
            return store.couponAssignments.some(
              (a) => a.organizationId === orgId && a.couponId === couponId && a.isActive
            );
          },
          async countOrganizationRedemptions(couponId, orgId) {
            return store.couponRedemptions.filter(
              (r) => r.couponId === couponId && r.organizationId === orgId && r.status === 'APPLIED'
            ).length;
          },
          async findRedemptionByIdempotencyKey(orgId, key) {
            return (
              store.couponRedemptions.find(
                (r) => r.organizationId === orgId && r.idempotencyKey === key
              ) ?? null
            );
          },
          async findAppliedRedemptionForInvoice(couponId, invId) {
            return (
              store.couponRedemptions.find(
                (r) =>
                  r.couponId === couponId &&
                  r.subscriptionInvoiceId === invId &&
                  r.status === 'APPLIED'
              ) ?? null
            );
          },
          async findAppliedCouponCodesForInvoice(invId) {
            return store.couponRedemptions
              .filter((r) => r.subscriptionInvoiceId === invId && r.status === 'APPLIED')
              .map((r) => store.coupons.find((c) => c.id === r.couponId)?.code ?? '');
          },
          async incrementCouponRedemptionCount(couponId, maxTotal) {
            const c = store.coupons.find((row) => row.id === couponId);
            if (!c) return false;
            if (maxTotal !== null && c.currentRedemptionsCount >= maxTotal) return false;
            c.currentRedemptionsCount += 1;
            return true;
          },
          async insertRedemption(values) {
            const row: CouponRedemptionRow = {
              id: store.nextId++,
              couponId: values.couponId,
              organizationId: values.organizationId,
              subscriptionId: values.subscriptionId ?? null,
              subscriptionInvoiceId: values.subscriptionInvoiceId ?? null,
              discountAppliedPaise: Number(values.discountAppliedPaise),
              subtotalBeforeDiscountPaise: Number(values.subtotalBeforeDiscountPaise),
              status: (values.status ?? 'APPLIED') as 'APPLIED' | 'REVERSED',
              idempotencyKey: values.idempotencyKey,
              redeemedByUserId: values.redeemedByUserId ?? null,
              redeemedAt: new Date(),
              reversedAt: null,
              reversalReason: null,
            };
            store.couponRedemptions.push(row);
            return row;
          },
          async listCoupons() {
            return store.coupons;
          },
          async listOrganizationRedemptions(orgId) {
            return store.couponRedemptions.filter((r) => r.organizationId === orgId);
          },
          auditExecutor,
        };

        return await fn({
          subscriptionTx,
          settingsTx,
          runWithCouponTx: (cFn) => cFn(couponTx),
          async listPublishedPricingRules() {
            return store.rules.filter((r) => r.status === 'PUBLISHED');
          },
          async listOrganizationPricingAssignments(orgId) {
            return store.assignments.filter((a) => a.organizationId === orgId);
          },
          async findInvoiceByIdempotencyKey(orgId, key) {
            return (
              store.invoices.find((i) => i.organizationId === orgId && i.idempotencyKey === key) ??
              null
            );
          },
          async findOutstandingInvoiceForOrganization(orgId) {
            return store.invoices.find((invoice) =>
              invoice.organizationId === orgId &&
              ['ISSUED', 'PARTIALLY_PAID', 'PAST_DUE'].includes(invoice.status)
            ) ?? null;
          },
          async lockInvoiceById(id) {
            return store.invoices.find((i) => i.id === id) ?? null;
          },
          async listInvoiceLineItems(invId) {
            return store.lineItems.filter((l) => l.subscriptionInvoiceId === invId);
          },
          async allocateNextInvoiceNumber(now) {
            const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
            const prefix = `SUB-${ym}-`;
            const matching = store.invoices
              .filter((i) => i.invoiceNumber.startsWith(prefix))
              .sort((a, b) => b.invoiceNumber.localeCompare(a.invoiceNumber));
            const nextSeq = matching[0] ? Number(matching[0].invoiceNumber.slice(prefix.length)) + 1 : 1;
            return `${prefix}${String(nextSeq).padStart(4, '0')}`;
          },
          async insertInvoice(values) {
            const row: SubscriptionInvoiceRecord = {
              id: store.nextId++,
              organizationId: values.organizationId,
              subscriptionId: values.subscriptionId,
              invoiceNumber: values.invoiceNumber,
              billingPeriod: values.billingPeriod as SubscriptionInvoiceRecord['billingPeriod'],
              periodStart: values.periodStart,
              periodEnd: values.periodEnd,
              dueDate: values.dueDate,
              status: (values.status ?? 'ISSUED') as SubscriptionInvoiceRecord['status'],
              currency: values.currency ?? 'INR',
              billablePropertiesCount: values.billablePropertiesCount ?? 1,
              billableBedsCount: values.billableBedsCount ?? 0,
              subtotalPaise: Number(values.subtotalPaise),
              annualDiscountPaise: Number(values.annualDiscountPaise ?? 0n),
              couponDiscountPaise: Number(values.couponDiscountPaise ?? 0n),
              taxableAmountPaise: Number(values.taxableAmountPaise),
              taxPaise: Number(values.taxPaise ?? 0n),
              totalPaise: Number(values.totalPaise),
              paidPaise: Number(values.paidPaise ?? 0n),
              pricingSnapshotJson: values.pricingSnapshotJson,
              couponSnapshotJson: values.couponSnapshotJson ?? null,
              idempotencyKey: values.idempotencyKey,
              issuedAt: values.issuedAt ?? new Date(),
              paidAt: values.paidAt ?? null,
              voidedAt: values.voidedAt ?? null,
              notes: values.notes ?? null,
              createdAt: values.createdAt ?? new Date(),
              updatedAt: values.updatedAt ?? new Date(),
            };
            store.invoices.push(row);
            return row;
          },
          async updateInvoice(id, patch) {
            const idx = store.invoices.findIndex((i) => i.id === id);
            const cur = store.invoices[idx];
            const next: SubscriptionInvoiceRecord = {
              ...cur,
              ...(patch.status !== undefined ? { status: patch.status as SubscriptionInvoiceRecord['status'] } : {}),
              ...(patch.paidPaise !== undefined ? { paidPaise: Number(patch.paidPaise) } : {}),
              ...(patch.paidAt !== undefined ? { paidAt: patch.paidAt } : {}),
              ...(patch.updatedAt !== undefined ? { updatedAt: patch.updatedAt } : {}),
            };
            store.invoices[idx] = next;
            return next;
          },
          async insertInvoiceLineItems(values) {
            const inserted = values.map((v) => ({
              id: store.nextId++,
              subscriptionInvoiceId: v.subscriptionInvoiceId,
              lineType: v.lineType,
              description: v.description,
              quantity: v.quantity,
              unitAmountPaise: Number(v.unitAmountPaise),
              amountPaise: Number(v.amountPaise),
              sortOrder: v.sortOrder ?? 0,
              createdAt: v.createdAt ?? new Date(),
            }));
            store.lineItems.push(...inserted);
            return inserted;
          },
          async findPaymentAttemptByIdempotencyKey(orgId, key) {
            return (
              store.attempts.find((a) => a.organizationId === orgId && a.idempotencyKey === key) ??
              null
            );
          },
          async lockPaymentAttemptById(id) {
            return store.attempts.find((a) => a.id === id) ?? null;
          },
          async lockPaymentAttemptByProviderOrderId(provider, orderId) {
            return (
              store.attempts.find(
                (a) => a.provider === provider && a.providerOrderId === orderId
              ) ?? null
            );
          },
          async listPaymentAttemptsForInvoice(invId) {
            return store.attempts
              .filter((a) => a.subscriptionInvoiceId === invId)
              .sort((a, b) => b.attemptNumber - a.attemptNumber);
          },
          async insertPaymentAttempt(values) {
            const row: SubscriptionPaymentAttemptRecord = {
              id: store.nextId++,
              organizationId: values.organizationId,
              subscriptionId: values.subscriptionId,
              subscriptionInvoiceId: values.subscriptionInvoiceId,
              provider: (values.provider ?? 'SANDBOX') as SubscriptionPaymentAttemptRecord['provider'],
              providerOrderId: values.providerOrderId ?? null,
              providerPaymentId: values.providerPaymentId ?? null,
              amountPaise: Number(values.amountPaise),
              currency: values.currency ?? 'INR',
              status: (values.status ?? 'CREATED') as SubscriptionPaymentAttemptRecord['status'],
              attemptNumber: values.attemptNumber ?? 1,
              failureCode: values.failureCode ?? null,
              failureReason: values.failureReason ?? null,
              nextRetryAt: values.nextRetryAt ?? null,
              idempotencyKey: values.idempotencyKey,
              metadataJson: (values.metadataJson ?? {}) as Record<string, unknown>,
              initiatedByUserId: values.initiatedByUserId ?? null,
              completedAt: values.completedAt ?? null,
              createdAt: values.createdAt ?? new Date(),
              updatedAt: values.updatedAt ?? new Date(),
            };
            store.attempts.push(row);
            return row;
          },
          async updatePaymentAttempt(id, patch) {
            const idx = store.attempts.findIndex((a) => a.id === id);
            const cur = store.attempts[idx];
            const next: SubscriptionPaymentAttemptRecord = {
              ...cur,
              ...(patch.status !== undefined
                ? { status: patch.status as SubscriptionPaymentAttemptRecord['status'] }
                : {}),
              ...(patch.providerOrderId !== undefined ? { providerOrderId: patch.providerOrderId } : {}),
              ...(patch.providerPaymentId !== undefined
                ? { providerPaymentId: patch.providerPaymentId }
                : {}),
              ...(patch.failureCode !== undefined ? { failureCode: patch.failureCode } : {}),
              ...(patch.failureReason !== undefined ? { failureReason: patch.failureReason } : {}),
              ...(patch.metadataJson !== undefined ? { metadataJson: patch.metadataJson as Record<string, unknown> } : {}),
              ...(patch.nextRetryAt !== undefined ? { nextRetryAt: patch.nextRetryAt } : {}),
              ...(patch.completedAt !== undefined ? { completedAt: patch.completedAt } : {}),
              ...(patch.updatedAt !== undefined ? { updatedAt: patch.updatedAt } : {}),
            };
            store.attempts[idx] = next;
            return next;
          },
          async findRefundByIdempotencyKey(orgId, key) {
            return (
              store.refunds.find((r) => r.organizationId === orgId && r.idempotencyKey === key) ??
              null
            );
          },
          async listRefundsForPaymentAttempt(attemptId) {
            return store.refunds.filter((refund) => refund.paymentAttemptId === attemptId);
          },
          async insertRefund(values) {
            const row: SubscriptionRefundRecord = {
              id: store.nextId++,
              organizationId: values.organizationId,
              subscriptionInvoiceId: values.subscriptionInvoiceId,
              paymentAttemptId: values.paymentAttemptId,
              provider: (values.provider ?? 'SANDBOX') as SubscriptionRefundRecord['provider'],
              providerRefundId: values.providerRefundId ?? null,
              amountPaise: Number(values.amountPaise),
              status: (values.status ?? 'PENDING') as SubscriptionRefundRecord['status'],
              reason: values.reason,
              idempotencyKey: values.idempotencyKey,
              initiatedByUserId: values.initiatedByUserId ?? null,
              processedAt: values.processedAt ?? null,
              createdAt: values.createdAt ?? new Date(),
            };
            store.refunds.push(row);
            return row;
          },
          async findRefundByProviderRefundId(provider, refundId) {
            return (
              store.refunds.find(
                (r) => r.provider === provider && r.providerRefundId === refundId
              ) ?? null
            );
          },
          async updateRefund(id, patch) {
            const idx = store.refunds.findIndex((r) => r.id === id);
            const next: SubscriptionRefundRecord = {
              ...store.refunds[idx],
              ...(patch.status !== undefined
                ? { status: patch.status as SubscriptionRefundRecord['status'] }
                : {}),
              ...(patch.processedAt !== undefined ? { processedAt: patch.processedAt } : {}),
            };
            store.refunds[idx] = next;
            return next;
          },
          async findWebhookEvent(provider, eventId) {
            return (
              store.webhooks.find((w) => w.provider === provider && w.eventId === eventId) ?? null
            );
          },
          async insertWebhookEvent(values) {
            const row: PaymentWebhookEventRecord = {
              id: store.nextId++,
              provider: values.provider as 'SANDBOX' | 'RAZORPAY',
              eventId: values.eventId,
              eventType: values.eventType,
              signatureVerified: values.signatureVerified ?? false,
              processingStatus: (values.processingStatus ??
                'RECEIVED') as PaymentWebhookEventRecord['processingStatus'],
              payloadHash: values.payloadHash,
              payloadJson: values.payloadJson,
              errorMessage: values.errorMessage ?? null,
              receivedAt: values.receivedAt ?? new Date(),
              processedAt: values.processedAt ?? null,
            };
            store.webhooks.push(row);
            return row;
          },
          async updateWebhookEvent(id, patch) {
            const idx = store.webhooks.findIndex((w) => w.id === id);
            const next: PaymentWebhookEventRecord = {
              ...store.webhooks[idx],
              ...(patch.processingStatus !== undefined
                ? {
                    processingStatus:
                      patch.processingStatus as PaymentWebhookEventRecord['processingStatus'],
                  }
                : {}),
              ...(patch.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
              ...(patch.processedAt !== undefined ? { processedAt: patch.processedAt } : {}),
            };
            store.webhooks[idx] = next;
            return next;
          },
          auditExecutor,
        });
      } catch (err) {
        Object.assign(store, snap);
        throw err;
      }
    },
  };
}

test('Razorpay configuration defaults to Test Mode and fails closed for missing, live, or mismatched credentials', async () => {
  const missing=createRazorpayPaymentAdapter({} as NodeJS.ProcessEnv);
  assert.equal(missing.isConfigured(),false);
  await assert.rejects(missing.createOrder({organizationId:1,subscriptionInvoiceId:1,amountPaise:1000,currency:'INR',idempotencyKey:'razorpay-test'}),(error:unknown)=>error instanceof PaymentAdapterError&&error.code==='PROVIDER_NOT_CONFIGURED');
  const common={RAZORPAY_KEY_SECRET:'server-secret',RAZORPAY_WEBHOOK_SECRET:'webhook-secret'};
  assert.equal(createRazorpayPaymentAdapter({...common,RAZORPAY_KEY_ID:'rzp_live_secret'} as NodeJS.ProcessEnv).isConfigured(),false);
  assert.equal(createRazorpayPaymentAdapter({...common,RAZORPAY_MODE:'live',RAZORPAY_KEY_ID:'rzp_live_secret'} as NodeJS.ProcessEnv).isConfigured(),false);
  const testAdapter=createRazorpayPaymentAdapter({...common,RAZORPAY_KEY_ID:'rzp_test_public'} as NodeJS.ProcessEnv,async()=>new Response('{}'));
  assert.equal(testAdapter.isConfigured(),true);
  assert.equal(testAdapter.getStatus().mode,'SANDBOX');
  assert.equal(resolveRazorpayFeeBearer({} as NodeJS.ProcessEnv),'MERCHANT_BEARER');
  assert.equal(resolveRazorpayFeeBearer({RAZORPAY_CONVENIENCE_FEE_BEARER:'CUSTOMER_BEARER'} as NodeJS.ProcessEnv),null);
  assert.equal(resolveRazorpayFeeBearer({RAZORPAY_CONVENIENCE_FEE_BEARER:'CUSTOMER_BEARER',RAZORPAY_CUSTOMER_BEARER_APPROVED:'true',RAZORPAY_CONVENIENCE_FEE_ACTIVE:'true',RAZORPAY_CUSTOMER_BEARER_CHECKOUT_ACCEPTED:'true'} as NodeJS.ProcessEnv),'CUSTOMER_BEARER');
});

test('Razorpay creates a server-priced order with a stable receipt and exposes only Test Mode checkout fields',async()=>{
  const env={RAZORPAY_MODE:'test',RAZORPAY_KEY_ID:'rzp_test_public',RAZORPAY_KEY_SECRET:'server-secret',RAZORPAY_WEBHOOK_SECRET:'webhook-secret'} as NodeJS.ProcessEnv;
  const calls:Array<{url:string;init:RequestInit}> = [];
  const adapter=createRazorpayPaymentAdapter(env,async(url,init)=>{calls.push({url:String(url),init:init??{}});return new Response(JSON.stringify({id:'order_gateway_123',amount:12500,currency:'INR',receipt:JSON.parse(String(init?.body)).receipt,status:'created',attempts:0}),{status:200});});
  const input={organizationId:42,subscriptionInvoiceId:9,invoiceNumber:'SUB-9',amountPaise:12500,currency:'INR',idempotencyKey:'razorpay-order-9'};
  const reference=adapter.getOrderReference!(input);
  assert.ok(reference.startsWith('PGMRZP'));
  assert.ok(reference.length<=40);
  const result=await adapter.createOrder({...input,providerOrderId:reference});
  assert.equal(result.providerOrderId,'order_gateway_123');
  assert.equal(result.providerReference,reference);
  assert.equal(result.amountPaise,12500);
  assert.equal(result.checkoutMetadata.environment,'TEST');
  assert.equal(result.checkoutMetadata.keyId,'rzp_test_public');
  assert.equal(calls.length,1);
  assert.equal(calls[0]?.url,'https://api.razorpay.com/v1/orders');
  const body=JSON.parse(String(calls[0]?.init.body));
  assert.deepEqual({amount:body.amount,currency:body.currency,receipt:body.receipt},{amount:12500,currency:'INR',receipt:reference});
  assert.match(String((calls[0]?.init.headers as Record<string,string>).Authorization),/^Basic /);
});

test('Razorpay enforces the 100-paise minimum and classifies only definite credential rejection as non-creation',async()=>{
  const env={RAZORPAY_KEY_ID:'rzp_test_public',RAZORPAY_KEY_SECRET:'server-secret',RAZORPAY_WEBHOOK_SECRET:'webhook-secret'} as NodeJS.ProcessEnv;
  let apiCalls=0;
  const adapter=createRazorpayPaymentAdapter(env,async(_url,init)=>{
    apiCalls++;
    const body=JSON.parse(String(init?.body));
    return new Response(JSON.stringify({id:'order_minimum',amount:body.amount,currency:body.currency,receipt:body.receipt,status:'created',attempts:0}),{status:200});
  });
  const base={organizationId:1,subscriptionInvoiceId:1,currency:'INR',idempotencyKey:'minimum-order'};
  await assert.rejects(adapter.createOrder({...base,amountPaise:99}),(error:unknown)=>error instanceof PaymentAdapterError&&error.code==='INVALID_PAYMENT_AMOUNT');
  assert.equal(apiCalls,0);
  assert.equal(isMinimumRazorpayOrderAmountPaise(99n),false);
  assert.equal(isMinimumRazorpayOrderAmountPaise(100n),true);
  assert.equal((await adapter.createOrder({...base,amountPaise:100})).amountPaise,100);
  assert.equal(apiCalls,1);

  const rejected=createRazorpayPaymentAdapter(env,async()=>new Response(JSON.stringify({error:{description:'do not expose this provider detail'}}),{status:401}));
  await assert.rejects(rejected.createOrder({...base,amountPaise:100}),(error:unknown)=>error instanceof PaymentAdapterError&&error.code==='RAZORPAY_AUTHENTICATION_FAILED'&&!error.message.includes('provider detail'));
  const forbidden=createRazorpayPaymentAdapter(env,async()=>new Response('{}',{status:403}));
  await assert.rejects(forbidden.createOrder({...base,amountPaise:100}),(error:unknown)=>error instanceof PaymentAdapterError&&error.code==='RAZORPAY_AUTHENTICATION_FAILED');
  const ambiguous=createRazorpayPaymentAdapter(env,async()=>new Response('{}',{status:500}));
  await assert.rejects(ambiguous.createOrder({...base,amountPaise:100}),(error:unknown)=>error instanceof PaymentAdapterError&&error.code==='RAZORPAY_OUTCOME_UNKNOWN');
  assert.equal(isDefiniteOrderCreationRejection('RAZORPAY','RAZORPAY_AUTHENTICATION_FAILED'),true);
  assert.equal(isDefiniteOrderCreationRejection('RAZORPAY','RAZORPAY_OUTCOME_UNKNOWN'),false);
  assert.equal(isDefiniteOrderCreationRejection('PAYTM','PAYTM_ORDER_NOT_CREATED'),true);
  assert.equal(isDefiniteOrderCreationRejection('PAYTM','RAZORPAY_AUTHENTICATION_FAILED'),false);
});

test('definite Razorpay credential rejection closes the reserved subscription order without treating it as unknown',async()=>{
  const store=createBillingTestStore();
  const repo=createBillingRepo(store);
  const {invoice}=await generateSubscriptionInvoice({organizationId:1,periodStart:new Date('2026-12-01T00:00:00Z'),periodEnd:new Date('2027-01-01T00:00:00Z'),dueDate:new Date('2026-12-06T00:00:00Z'),propertyCount:1,billableBedCount:20,idempotencyKey:'razorpay-auth-failure-invoice'},repo);
  const adapter=createRazorpayPaymentAdapter({RAZORPAY_KEY_ID:'rzp_test_k',RAZORPAY_KEY_SECRET:'secret',RAZORPAY_WEBHOOK_SECRET:'webhook'} as NodeJS.ProcessEnv,async()=>new Response('{}',{status:401}));
  await assert.rejects(initiateSubscriptionPayment({organizationId:1,subscriptionInvoiceId:invoice.id,provider:'RAZORPAY',idempotencyKey:'razorpay-auth-failure'},repo,adapter),(error:unknown)=>error instanceof PaymentAdapterError&&error.code==='RAZORPAY_AUTHENTICATION_FAILED');
  assert.equal(store.attempts.length,1);
  assert.equal(store.attempts[0]!.status,'FAILED');
  assert.equal((store.attempts[0]!.metadataJson.orderInitiation as {state:string}).state,'CONFIRMED_NOT_CREATED');
  assert.equal(store.invoices[0]!.paidPaise,0);
});

test('Razorpay receipt reconciliation recovers exactly one order and verifies captured payment identity',async()=>{
  const adapter=createRazorpayPaymentAdapter({RAZORPAY_KEY_ID:'rzp_test_k',RAZORPAY_KEY_SECRET:'secret',RAZORPAY_WEBHOOK_SECRET:'webhook'} as NodeJS.ProcessEnv,async(url)=>{
    if(String(url).includes('/orders?receipt='))return new Response(JSON.stringify({items:[{id:'order_123',amount:5000,currency:'INR',receipt:'PGMRZP123',status:'paid',attempts:1}]}),{status:200});
    if(String(url).endsWith('/orders/order_123/payments?count=100'))return new Response(JSON.stringify({items:[{id:'pay_123',order_id:'order_123',amount:5000,currency:'INR',status:'captured',captured:true}]}),{status:200});
    throw new Error('unexpected URL');
  });
  const result=await adapter.getPaymentOrderStatus!({providerOrderId:'PGMRZP123',amountPaise:5000,currency:'INR'});
  assert.equal(result.status,'SUCCEEDED');
  assert.equal(result.providerOrderId,'PGMRZP123');
  assert.equal(result.resolvedProviderOrderId,'order_123');
  assert.equal(result.providerPaymentId,'pay_123');
});

test('Razorpay missing receipt remains unknown and duplicate or mismatched receipt results fail closed',async()=>{
  const make=(items:unknown[])=>createRazorpayPaymentAdapter({RAZORPAY_KEY_ID:'rzp_test_k',RAZORPAY_KEY_SECRET:'secret',RAZORPAY_WEBHOOK_SECRET:'webhook'} as NodeJS.ProcessEnv,async()=>new Response(JSON.stringify({items}),{status:200}));
  assert.equal((await make([]).getPaymentOrderStatus!({providerOrderId:'PGMRZP123',amountPaise:5000,currency:'INR'})).status,'UNKNOWN');
  await assert.rejects(make([{id:'a',amount:5000,currency:'INR',receipt:'PGMRZP123',status:'created',attempts:0},{id:'b',amount:5000,currency:'INR',receipt:'PGMRZP123',status:'created',attempts:0}]).getPaymentOrderStatus!({providerOrderId:'PGMRZP123',amountPaise:5000,currency:'INR'}),(error:unknown)=>error instanceof PaymentAdapterError&&error.code==='RAZORPAY_RECEIPT_AMBIGUOUS');
  await assert.rejects(make([{id:'a',amount:5001,currency:'INR',receipt:'PGMRZP123',status:'created',attempts:0}]).getPaymentOrderStatus!({providerOrderId:'PGMRZP123',amountPaise:5000,currency:'INR'}),(error:unknown)=>error instanceof PaymentAdapterError&&error.code==='RAZORPAY_ORDER_MISMATCH');
});

test('Razorpay lost order response recovers the same receipt and activates once after server-confirmed capture',async()=>{
  const store=createBillingTestStore();
  const repo=createBillingRepo(store);
  const {invoice}=await generateSubscriptionInvoice({
    organizationId:1,periodStart:new Date('2026-12-01T00:00:00Z'),periodEnd:new Date('2027-01-01T00:00:00Z'),
    dueDate:new Date('2026-12-06T00:00:00Z'),propertyCount:1,billableBedCount:20,
    idempotencyKey:'razorpay-ambiguous-order-invoice',now:new Date('2026-12-01T00:00:00Z'),
  },repo);
  const calls:string[]=[];
  const adapter=createRazorpayPaymentAdapter({RAZORPAY_KEY_ID:'rzp_test_k',RAZORPAY_KEY_SECRET:'secret',RAZORPAY_WEBHOOK_SECRET:'webhook'} as NodeJS.ProcessEnv,async(url,init)=>{
    const target=String(url);calls.push(`${init?.method??'GET'} ${target}`);
    if(target.endsWith('/orders')&&init?.method==='POST')throw new Error('simulated lost create-order response');
    if(target.includes('/orders?receipt=')){
      const receipt=new URL(target).searchParams.get('receipt');
      return new Response(JSON.stringify({items:[{id:'order_recovered_1',amount:invoice.totalPaise,currency:'INR',receipt,status:'paid',attempts:1}]}),{status:200});
    }
    if(target.endsWith('/orders/order_recovered_1/payments?count=100'))return new Response(JSON.stringify({items:[{id:'pay_recovered_1',order_id:'order_recovered_1',amount:invoice.totalPaise,currency:'INR',status:'captured',captured:true}]}),{status:200});
    throw new Error('Unexpected fake Razorpay request');
  });

  await assert.rejects(initiateSubscriptionPayment({organizationId:1,subscriptionInvoiceId:invoice.id,provider:'RAZORPAY',idempotencyKey:'razorpay-ambiguous-order'},repo,adapter),
    (error:unknown)=>error instanceof PaymentAdapterError&&error.code==='RAZORPAY_OUTCOME_UNKNOWN');
  const reserved=store.attempts[0]!;
  const stableReceipt=reserved.providerOrderId;
  assert.match(stableReceipt!,/^PGMRZP/);
  assert.equal((reserved.metadataJson.orderInitiation as {state:string}).state,'OUTCOME_UNKNOWN');
  await assert.rejects(initiateSubscriptionPayment({organizationId:1,subscriptionInvoiceId:invoice.id,provider:'RAZORPAY',idempotencyKey:'razorpay-replacement-order'},repo,adapter),
    (error:unknown)=>error instanceof SubscriptionBillingError&&error.code==='PAYMENT_ORDER_UNRESOLVED');

  const reconciled=await reconcileSubscriptionPaymentOrder({organizationId:1,paymentAttemptId:reserved.id,now:new Date(Date.now()+60_000)},repo,adapter);
  assert.equal(reconciled.state,'SUCCEEDED');
  assert.equal(reconciled.attempt.providerOrderId,'order_recovered_1');
  assert.equal((reconciled.attempt.metadataJson.orderInitiation as {providerReceipt:string}).providerReceipt,stableReceipt);
  assert.equal(store.invoices[0]!.paidPaise,invoice.totalPaise);
  assert.equal(store.orgs.get(1)!.subscriptionStatus,'ACTIVE');
  assert.equal(store.attempts.filter(row=>row.status==='SUCCEEDED').length,1);

  const callCount=calls.length;
  const replay=await reconcileSubscriptionPaymentOrder({organizationId:1,paymentAttemptId:reserved.id,now:new Date(Date.now()+120_000)},repo,adapter);
  assert.equal(replay.state,'SUCCEEDED');
  assert.equal(calls.length,callCount);
  assert.equal(store.invoices[0]!.paidPaise,invoice.totalPaise);
  assert.equal(store.attempts.filter(row=>row.status==='SUCCEEDED').length,1);
  assert.equal(calls.filter(call=>call.includes('POST https://api.razorpay.com/v1/orders')).length,1);
  assert.ok(calls.some(call=>call.includes(`/orders?receipt=${stableReceipt}`)));
});

test('Razorpay checkout and webhook signatures verify raw expected material only',()=>{
  const keySecret='checkout-secret';
  const signature=createHmac('sha256',keySecret).update('order_1|pay_1').digest('hex');
  assert.equal(verifyRazorpayCheckoutSignature({orderId:'order_1',paymentId:'pay_1',signature,keySecret}),true);
  assert.equal(verifyRazorpayCheckoutSignature({orderId:'order_2',paymentId:'pay_1',signature,keySecret}),false);
  const webhookSecret='webhook-secret';const rawBody=Buffer.from('{"event":"payment.captured"}');
  const adapter=createRazorpayPaymentAdapter({RAZORPAY_KEY_ID:'rzp_test_k',RAZORPAY_KEY_SECRET:keySecret,RAZORPAY_WEBHOOK_SECRET:webhookSecret} as NodeJS.ProcessEnv,async()=>new Response('{}'));
  const webhookSignature=createHmac('sha256',webhookSecret).update(rawBody).digest('hex');
  assert.equal(adapter.verifyWebhookSignature({rawBody,signatureHeader:webhookSignature}).valid,true);
  assert.equal(adapter.verifyWebhookSignature({rawBody,signatureHeader:'00'}).valid,false);
  assert.equal(adapter.parseWebhookEvent({event:'payment.captured',payload:{payment:{entity:{id:'pay_1',order_id:'order_1',amount:5000,currency:'INR',status:'captured'}}}})?.eventType,'payment.succeeded');
  assert.equal(adapter.parseWebhookEvent({event:'payment.authorized',payload:{}}),null);
});

test('Razorpay refunds use stable receipt/idempotency and remain pending until reconciliation confirms final state',async()=>{
  const calls:Array<{url:string;init:RequestInit}> = [];
  const adapter=createRazorpayPaymentAdapter({RAZORPAY_KEY_ID:'rzp_test_k',RAZORPAY_KEY_SECRET:'secret',RAZORPAY_WEBHOOK_SECRET:'webhook'} as NodeJS.ProcessEnv,async(url,init)=>{calls.push({url:String(url),init:init??{}});return new Response(JSON.stringify({id:'rfnd_gateway_1',payment_id:'pay_1',amount:500,currency:'INR',receipt:'PGWR123456789012345678901234567',status:'pending'}),{status:200});});
  const refund=await adapter.refundPayment({organizationId:3,paymentPurpose:'SUBSCRIPTION',subscriptionInvoiceId:7,providerOrderId:'order_1',providerPaymentId:'pay_1',amountPaise:500,reason:'Approved refund',idempotencyKey:'refund-test-key',providerRefundReference:'PGWR123456789012345678901234567'});
  assert.deepEqual(refund,{provider:'RAZORPAY',providerRefundId:'PGWR123456789012345678901234567',status:'PENDING',amountPaise:500});
  assert.equal((calls[0]?.init.headers as Record<string,string>)['X-Refund-Idempotency'],'PGWR123456789012345678901234567');
  assert.equal(JSON.parse(String(calls[0]?.init.body)).receipt,'PGWR123456789012345678901234567');
});

test('Razorpay refund status reconciles pending and processed states by exact payment, receipt, and amount',async()=>{
  let refundStatus='pending';
  const adapter=createRazorpayPaymentAdapter({RAZORPAY_KEY_ID:'rzp_test_k',RAZORPAY_KEY_SECRET:'secret',RAZORPAY_WEBHOOK_SECRET:'webhook'} as NodeJS.ProcessEnv,async(url)=>{
    const target=String(url);
    if(target.endsWith('/orders/order_1'))return new Response(JSON.stringify({id:'order_1',amount:5000,currency:'INR',receipt:'PGMRZP1',status:'paid',attempts:1}),{status:200});
    if(target.endsWith('/orders/order_1/payments?count=100'))return new Response(JSON.stringify({items:[{id:'pay_1',order_id:'order_1',amount:5000,currency:'INR',status:'captured',captured:true}]}),{status:200});
    if(target.endsWith('/payments/pay_1/refunds?count=100'))return new Response(JSON.stringify({items:[{id:'rfnd_gateway_1',payment_id:'pay_1',amount:500,currency:'INR',receipt:'PGWR-stable',status:refundStatus}]}),{status:200});
    throw new Error('Unexpected fake Razorpay refund status request');
  });
  const input={providerOrderId:'order_1',providerRefundId:'PGWR-stable',amountPaise:500};
  assert.equal((await adapter.getRefundStatus!(input)).status,'PENDING');
  refundStatus='processed';
  assert.equal((await adapter.getRefundStatus!(input)).status,'SUCCEEDED');
  await assert.rejects(adapter.getRefundStatus!({...input,amountPaise:501}),(error:unknown)=>error instanceof PaymentAdapterError&&error.code==='RAZORPAY_REFUND_MISMATCH');
});

test('Razorpay provider timeout remains unknown and never exposes credentials',async()=>{
  const secret='secret-that-must-not-leak';
  const adapter=createRazorpayPaymentAdapter({RAZORPAY_KEY_ID:'rzp_test_private',RAZORPAY_KEY_SECRET:secret,RAZORPAY_WEBHOOK_SECRET:'webhook'} as NodeJS.ProcessEnv,async()=>{throw new Error(secret);});
  const input={organizationId:1,subscriptionInvoiceId:1,amountPaise:1000,currency:'INR',idempotencyKey:'razorpay-timeout'};
  await assert.rejects(adapter.createOrder({...input,providerOrderId:adapter.getOrderReference!(input)}),(error:unknown)=>error instanceof PaymentAdapterError&&error.code==='RAZORPAY_OUTCOME_UNKNOWN'&&!error.message.includes(secret)&&!error.message.includes('rzp_test_private'));
});

test('subscription invoice generation creates sequential immutable snapshots, redeems coupons idempotently, and rolls back on coupon failure', async () => {
  const store = createBillingTestStore();
  const repo = createBillingRepo(store);
  const now = new Date('2026-12-01T12:00:00Z');

  // 100 beds + 1 property -> ₹200 + ₹100 = ₹300 (30000 paise) - ₹50 WELCOME50 (5000 paise) = 25000 paise + 18% GST (4500 paise) = 29500 paise
  const created = await generateSubscriptionInvoice(
    {
      organizationId: 1,
      periodStart: new Date('2026-12-01T00:00:00Z'),
      periodEnd: new Date('2027-01-01T00:00:00Z'),
      dueDate: new Date('2026-12-06T00:00:00Z'),
      propertyCount: 1,
      billableBedCount: 100,
      couponCode: 'welcome50',
      idempotencyKey: 'inv-dec-2026',
      now,
    },
    repo
  );

  assert.equal(created.idempotentReplay, false);
  assert.equal(created.invoice.invoiceNumber, 'SUB-202612-0001');
  assert.equal(created.invoice.subtotalPaise, 30_000);
  assert.equal(created.invoice.couponDiscountPaise, 5_000);
  assert.equal(created.invoice.taxableAmountPaise, 25_000);
  assert.equal(created.invoice.taxPaise, 4_500);
  assert.equal(created.invoice.totalPaise, 29_500);
  assert.equal((created.invoice.pricingSnapshotJson as { revision: number }).revision, 1);
  assert.ok(created.invoice.pricingSnapshotJson.taxConfigJson);
  assert.equal((created.invoice.couponSnapshotJson as { code: string }).code, 'WELCOME50');
  assert.equal(store.coupons[0].currentRedemptionsCount, 1);

  // Replay with same idempotencyKey returns existing invoice without double-redeeming coupon
  const replay = await generateSubscriptionInvoice(
    {
      organizationId: 1,
      periodStart: new Date('2026-12-01T00:00:00Z'),
      periodEnd: new Date('2027-01-01T00:00:00Z'),
      dueDate: new Date('2026-12-06T00:00:00Z'),
      propertyCount: 1,
      billableBedCount: 100,
      couponCode: 'welcome50',
      idempotencyKey: 'inv-dec-2026',
      now,
    },
    repo
  );
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.invoice.id, created.invoice.id);
  assert.equal(store.invoices.length, 1);

  // Attempting a second invoice with exhausted WELCOME50 rolls back cleanly (no orphan invoice!)
  await assert.rejects(
    () =>
      generateSubscriptionInvoice(
        {
          organizationId: 1,
          periodStart: new Date('2027-01-01T00:00:00Z'),
          periodEnd: new Date('2027-02-01T00:00:00Z'),
          dueDate: new Date('2027-01-06T00:00:00Z'),
          propertyCount: 1,
          billableBedCount: 100,
          couponCode: 'WELCOME50',
          idempotencyKey: 'inv-jan-2027-fail',
          now,
        },
        repo
      ),
    SubscriptionBillingError
  );
  assert.equal(store.invoices.length, 1);

  // Mutating pricing rule afterward must never rewrite historical invoice snapshot
  store.rules[0].perBedChargePaise = 999;
  const second = await generateSubscriptionInvoice(
    {
      organizationId: 1,
      periodStart: new Date('2027-01-01T00:00:00Z'),
      periodEnd: new Date('2027-02-01T00:00:00Z'),
      dueDate: new Date('2027-01-06T00:00:00Z'),
      propertyCount: 1,
      billableBedCount: 100,
      idempotencyKey: 'inv-jan-2027-ok',
      now,
    },
    repo
  );
  assert.equal(second.invoice.invoiceNumber, 'SUB-202612-0002');
  assert.equal(
    (
      created.invoice.pricingSnapshotJson as {
        rates: { perBedChargePaise: number };
      }
    ).rates.perBedChargePaise,
    200
  );
});

test('owner quote resolves applicable versioned pricing and recalculates from server bed counts and billing period', () => {
  const store = createBillingTestStore();
  const pricingVersions = [
    store.rules[0]!,
    {
      ...store.rules[0]!,
      ruleId: 'starter-plan-v2',
      name: 'Starter plan revision 2',
      scope: 'PLAN_SPECIFIC' as const,
      planTier: 'STARTER',
      priority: 200,
      revision: 2,
      perBedChargePaise: 300,
    },
  ];
  const base = {
    organizationId: 1,
    planTier: 'STARTER',
    isNewOrganization: true,
    isRenewal: false,
    isFirstYear: true,
    propertyCount: 1,
    billableBedCount: 20,
    activeTenantCount: 12,
    billingPeriod: 'MONTHLY' as const,
    effectiveDate: '2026-12-01',
    now: new Date('2026-12-01T12:00:00Z'),
    rules: pricingVersions,
    assignments: store.assignments,
  };
  const monthly = buildSubscriptionQuotePreview(base);
  assert.equal(monthly.rule.ruleId, 'starter-plan-v2');
  assert.equal(monthly.rule.revision, 2);
  assert.equal(monthly.quote.perBedAmountPaise, 6_000);
  assert.equal(monthly.quote.fixedPlatformAmountPaise, 10_000);
  assert.equal(monthly.quote.billableBedCount, 20);

  const largerBedCount = buildSubscriptionQuotePreview({ ...base, billableBedCount: 30 });
  assert.equal(largerBedCount.quote.perBedAmountPaise, 9_000);
  assert.notEqual(largerBedCount.quote.finalPayablePaise, monthly.quote.finalPayablePaise);
  const annual = buildSubscriptionQuotePreview({ ...base, billingPeriod: 'ANNUAL' });
  assert.equal(annual.quote.billingMonths, 12);
  assert.equal(annual.quote.billingPeriod, 'ANNUAL');
  assert.notEqual(annual.quote.finalPayablePaise, monthly.quote.finalPayablePaise);
});

test('owner invoice issuance can require confirmed pricing and prevent a second outstanding invoice idempotently', async () => {
  const store = createBillingTestStore();
  const repo = createBillingRepo(store);
  const base = {
    organizationId: 1,
    periodStart: new Date('2026-12-01T00:00:00Z'),
    periodEnd: new Date('2027-01-01T00:00:00Z'),
    dueDate: new Date('2026-12-01T00:00:00Z'),
    propertyCount: 1,
    billableBedCount: 20,
    idempotencyKey: 'owner-subscription:1:2026-12-01:MONTHLY',
    now: new Date('2026-12-01T12:00:00Z'),
    requireConfirmedPricing: true,
    preventOutstandingInvoice: true,
  };
  const created = await generateSubscriptionInvoice(base, repo);
  assert.equal(created.idempotentReplay, false);
  const replay = await generateSubscriptionInvoice(base, repo);
  assert.equal(replay.idempotentReplay, true);
  await assert.rejects(
    () => generateSubscriptionInvoice({
      ...base,
      periodStart: new Date('2026-12-01T00:00:00Z'),
      periodEnd: new Date('2027-03-01T00:00:00Z'),
      billingPeriod: 'QUARTERLY',
      idempotencyKey: 'owner-subscription:1:2026-12-01:QUARTERLY',
    }, repo),
    (error: unknown) => error instanceof SubscriptionBillingError && error.code === 'OUTSTANDING_INVOICE_EXISTS'
  );
  assert.equal(store.invoices.length, 1);

  const unconfirmedStore = createBillingTestStore();
  unconfirmedStore.rules[0]!.commercialRuleConfirmed = false;
  await assert.rejects(
    () => generateSubscriptionInvoice({ ...base, idempotencyKey: 'unconfirmed', requireConfirmedPricing: true }, createBillingRepo(unconfirmedStore)),
    (error: unknown) => error instanceof SubscriptionBillingError && error.code === 'PRICING_AWAITING_CONFIRMATION'
  );
  assert.equal(unconfirmedStore.invoices.length, 0);
});

test('payment sandbox + webhook HTTP route enforces HMAC, CSRF exemption, replay protection, retry policy, past-due/grace, activation, and refunds', async () => {
  const store = createBillingTestStore();
  const repo = createBillingRepo(store);
  const secret = 'sandbox-webhook-secret-test';
  const sandboxAdapter = createSandboxPaymentAdapter({
    SUBSCRIPTION_SANDBOX_WEBHOOK_SECRET: secret,
  } as NodeJS.ProcessEnv);

  const { invoice } = await generateSubscriptionInvoice(
    {
      organizationId: 1,
      periodStart: new Date('2026-12-01T00:00:00Z'),
      periodEnd: new Date('2027-01-01T00:00:00Z'),
      dueDate: new Date('2026-12-06T00:00:00Z'),
      propertyCount: 1,
      billableBedCount: 50,
      idempotencyKey: 'inv-pay-flow-1',
      now: new Date('2026-12-01T10:00:00Z'),
    },
    repo
  );

  // Razorpay payment initiation fails cleanly with PROVIDER_NOT_CONFIGURED
  await assert.rejects(
    () =>
      initiateSubscriptionPayment(
        {
          organizationId: 1,
          subscriptionInvoiceId: invoice.id,
          provider: 'RAZORPAY',
          idempotencyKey: 'rzp-attempt-1',
        },
        repo
      ),
    (err: unknown) => err instanceof PaymentAdapterError && err.code === 'PROVIDER_NOT_CONFIGURED'
  );

  // Initiate attempt 1 via Sandbox (idempotent)
  const attempt1 = await initiateSubscriptionPayment(
    {
      organizationId: 1,
      subscriptionInvoiceId: invoice.id,
      provider: 'SANDBOX',
      idempotencyKey: 'sbx-attempt-1',
      now: new Date('2026-12-01T10:05:00Z'),
    },
    repo,
    sandboxAdapter
  );
  const attempt1Replay = await initiateSubscriptionPayment(
    {
      organizationId: 1,
      subscriptionInvoiceId: invoice.id,
      provider: 'SANDBOX',
      idempotencyKey: 'sbx-attempt-1',
    },
    repo,
    sandboxAdapter
  );
  assert.equal(attempt1Replay.idempotentReplay, true);
  assert.equal(attempt1Replay.attempt.id, attempt1.attempt.id);

  // Mount webhook router behind CSRF guard (just like server.ts) and test HTTP end-to-end
  const app = express();
  app.use(cookieParser());
  app.use(
    '/api/webhooks/subscription-payments',
    createSubscriptionWebhookRouter({
      repository: repo,
      getAdapter: (p) => (p === 'SANDBOX' ? sandboxAdapter : getSubscriptionPaymentAdapter(p)),
      environment: { SUBSCRIPTION_SANDBOX_WEBHOOK_SECRET: secret } as NodeJS.ProcessEnv,
      now: () => new Date('2026-12-01T10:10:00Z'),
    })
  );
  app.use('/api', createCsrfOriginGuard({} as NodeJS.ProcessEnv));

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Unconfigured razorpay webhook returns 503
    const rzpRes = await fetch(`${baseUrl}/api/webhooks/subscription-payments/razorpay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId: 'evt-rzp-1' }),
    });
    assert.equal(rzpRes.status, 503);

    // 2. Invalid signature returns 401
    const badSigRes = await fetch(`${baseUrl}/api/webhooks/subscription-payments/sandbox`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sandbox-signature': 'sha256=' + '0'.repeat(64),
      },
      body: JSON.stringify({
        eventId: 'evt-bad-sig',
        eventType: 'payment.failed',
        providerOrderId: attempt1.attempt.providerOrderId,
      }),
    });
    assert.equal(badSigRes.status, 401);

    // 3. Payment failure webhook (even with session cookie + evil Origin -> CSRF exempt!) transitions TRIALING -> PAST_DUE with retry scheduled
    const failEvent = buildSignedSandboxWebhookEvent({
      eventId: 'evt-fail-1',
      eventType: 'payment.failed',
      providerOrderId: attempt1.attempt.providerOrderId!,
      failureCode: 'INSUFFICIENT_FUNDS',
      failureReason: 'Test sandbox failure',
      secret,
    });
    const failRes = await fetch(`${baseUrl}/api/webhooks/subscription-payments/sandbox`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sandbox-signature': failEvent.signatureHeader,
        Cookie: `${SESSION_COOKIE_NAME}=dummy`,
        Origin: 'https://evil.example.com',
      },
      body: failEvent.rawBody.toString('utf8'),
    });
    assert.equal(failRes.status, 200);
    const failJson = (await failRes.json()) as { status: string };
    assert.equal(failJson.status, 'PROCESSED');
    assert.equal(store.attempts[0].status, 'FAILED');
    assert.ok(store.attempts[0].nextRetryAt !== null);
    assert.equal(store.invoices[0].status, 'PAST_DUE');
    assert.equal(store.orgs.get(1)!.subscriptionStatus, 'PAST_DUE');

    // 4. Initiate attempt 2 (allowed since paymentRetryMaxAttempts = 2)
    const attempt2 = await initiateSubscriptionPayment(
      {
        organizationId: 1,
        subscriptionInvoiceId: invoice.id,
        provider: 'SANDBOX',
        idempotencyKey: 'sbx-attempt-2',
        now: new Date('2026-12-01T11:00:00Z'),
      },
      repo,
      sandboxAdapter
    );
    assert.equal(attempt2.attempt.attemptNumber, 2);

    // A new checkout is blocked while attempt 2 is still unresolved, even if the retry limit is also reached.
    await assert.rejects(
      () =>
        initiateSubscriptionPayment(
          {
            organizationId: 1,
            subscriptionInvoiceId: invoice.id,
            provider: 'SANDBOX',
            idempotencyKey: 'sbx-attempt-3',
          },
          repo,
          sandboxAdapter
        ),
      (err: unknown) =>
        err instanceof SubscriptionBillingError && err.code === 'PAYMENT_ORDER_UNRESOLVED'
    );

    // 5. Payment succeeded webhook activates org PAST_DUE -> ACTIVE and settles invoice PAID
    const okEvent = buildSignedSandboxWebhookEvent({
      eventId: 'evt-ok-2',
      eventType: 'payment.succeeded',
      providerOrderId: attempt2.attempt.providerOrderId!,
      providerPaymentId: 'sbx_pay_999',
      amountPaise: invoice.totalPaise,
      secret,
    });
    const okRes = await fetch(`${baseUrl}/api/webhooks/subscription-payments/sandbox`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sandbox-signature': okEvent.signatureHeader,
      },
      body: okEvent.rawBody.toString('utf8'),
    });
    assert.equal(okRes.status, 200);
    assert.equal(store.invoices[0].status, 'PAID');
    assert.equal(store.invoices[0].paidPaise, invoice.totalPaise);
    assert.equal(store.orgs.get(1)!.subscriptionStatus, 'ACTIVE');
    assert.equal(store.subscriptions[0]!.pricingRuleId, 'global-monthly-v1');

    const lateFailure = buildSignedSandboxWebhookEvent({
      eventId: 'evt-late-failure',
      eventType: 'payment.failed',
      providerOrderId: attempt2.attempt.providerOrderId!,
      failureCode: 'LATE_FAILURE',
      secret,
    });
    const lateFailureRes = await fetch(`${baseUrl}/api/webhooks/subscription-payments/sandbox`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sandbox-signature': lateFailure.signatureHeader },
      body: lateFailure.rawBody.toString('utf8'),
    });
    assert.equal(lateFailureRes.status, 200);
    assert.equal(store.attempts[1].status, 'SUCCEEDED');
    assert.equal(store.invoices[0].status, 'PAID');

    // 6. Replay exact same eventId -> IGNORED_REPLAY
    const replayRes = await fetch(`${baseUrl}/api/webhooks/subscription-payments/sandbox`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sandbox-signature': okEvent.signatureHeader,
      },
      body: okEvent.rawBody.toString('utf8'),
    });
    assert.equal(replayRes.status, 200);
    assert.equal(((await replayRes.json()) as { status: string }).status, 'IGNORED_REPLAY');

    // A distinct callback event for the same already-settled order must not charge or activate again.
    const duplicateSuccess = buildSignedSandboxWebhookEvent({
      eventId: 'evt-ok-2-distinct-delivery', eventType: 'payment.succeeded',
      providerOrderId: attempt2.attempt.providerOrderId!, providerPaymentId: 'sbx_pay_999',
      amountPaise: invoice.totalPaise, secret,
    });
    const duplicateSuccessRes = await fetch(`${baseUrl}/api/webhooks/subscription-payments/sandbox`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sandbox-signature': duplicateSuccess.signatureHeader },
      body: duplicateSuccess.rawBody.toString('utf8'),
    });
    assert.equal(duplicateSuccessRes.status, 200);
    assert.equal(((await duplicateSuccessRes.json()) as { status: string }).status, 'PROCESSED');
    assert.equal(store.invoices[0].paidPaise, invoice.totalPaise);
    assert.equal(store.orgs.get(1)!.subscriptionStatus, 'ACTIVE');
    assert.equal(store.audits.filter((entry) => entry.action === 'SUBSCRIPTION_PAYMENT_SUCCEEDED').length, 1);

    // 7. Tamper payload with same eventId -> 409 WEBHOOK_PAYLOAD_MISMATCH
    const tamperedEvent = buildSignedSandboxWebhookEvent({
      eventId: 'evt-ok-2',
      eventType: 'payment.succeeded',
      providerOrderId: attempt2.attempt.providerOrderId!,
      providerPaymentId: 'sbx_pay_tampered',
      amountPaise: 1,
      secret,
    });
    const mismatchRes = await fetch(`${baseUrl}/api/webhooks/subscription-payments/sandbox`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sandbox-signature': tamperedEvent.signatureHeader,
      },
      body: tamperedEvent.rawBody.toString('utf8'),
    });
    assert.equal(mismatchRes.status, 409);
  } finally {
    await closeServer(server);
  }

  // 8. Record refund on attempt 2
  const refundRes = await recordSubscriptionRefund(
    {
      organizationId: 1,
      subscriptionInvoiceId: invoice.id,
      paymentAttemptId: store.attempts[1].id,
      reason: 'Customer requested duplicate charge refund.',
      idempotencyKey: 'refund-1',
      actor: { id: 1, name: 'Admin', role: 'ADMIN' },
      now: new Date('2026-12-02T00:00:00Z'),
    },
    repo,
    sandboxAdapter
  );
  assert.equal(refundRes.idempotentReplay, false);
  assert.equal(refundRes.invoice.status, 'REFUNDED');
  assert.equal(refundRes.invoice.paidPaise, 0);
  assert.equal(store.attempts[1].status, 'REFUNDED');

  const refundReplay = await recordSubscriptionRefund(
    {
      organizationId: 1,
      subscriptionInvoiceId: invoice.id,
      paymentAttemptId: store.attempts[1].id,
      reason: 'Customer requested duplicate charge refund.',
      idempotencyKey: 'refund-1',
      actor: { id: 1, name: 'Admin', role: 'ADMIN' },
    },
    repo,
    sandboxAdapter
  );
  assert.equal(refundReplay.idempotentReplay, true);

  // Verify processSubscriptionWebhook directly on failed final retry with expired grace transitions PAST_DUE -> SUSPENDED
  store.orgs.get(1)!.subscriptionStatus = 'PAST_DUE';
  store.orgs.get(1)!.graceEndsAt = new Date('2026-12-01T00:00:00Z');
  const inv2 = await generateSubscriptionInvoice(
    {
      organizationId: 1,
      periodStart: new Date('2027-01-01T00:00:00Z'),
      periodEnd: new Date('2027-02-01T00:00:00Z'),
      dueDate: new Date('2027-01-06T00:00:00Z'),
      propertyCount: 1,
      billableBedCount: 20,
      idempotencyKey: 'inv-fail-suspend',
      now: new Date('2027-01-01T00:00:00Z'),
    },
    repo
  );
  const attFail1 = await initiateSubscriptionPayment(
    {
      organizationId: 1,
      subscriptionInvoiceId: inv2.invoice.id,
      provider: 'SANDBOX',
      idempotencyKey: 'att-fail-1',
    },
    repo,
    sandboxAdapter
  );
  const firstFailEvt = buildSignedSandboxWebhookEvent({
    eventId: 'evt-first-fail', eventType: 'payment.failed',
    providerOrderId: attFail1.attempt.providerOrderId!, secret,
  });
  await processSubscriptionWebhook({
    provider: 'SANDBOX', rawBody: firstFailEvt.rawBody,
    signatureHeader: firstFailEvt.signatureHeader, webhookSecret: secret,
    now: new Date('2027-01-01T12:00:00Z'),
  }, repo, sandboxAdapter);
  const attFail2 = await initiateSubscriptionPayment(
    {
      organizationId: 1,
      subscriptionInvoiceId: inv2.invoice.id,
      provider: 'SANDBOX',
      idempotencyKey: 'att-fail-2',
    },
    repo,
    sandboxAdapter
  );
  assert.equal(attFail1.attempt.attemptNumber, 1);
  const finalFailEvt = buildSignedSandboxWebhookEvent({
    eventId: 'evt-final-fail',
    eventType: 'payment.failed',
    providerOrderId: attFail2.attempt.providerOrderId!,
    secret,
  });
  await processSubscriptionWebhook(
    {
      provider: 'SANDBOX',
      rawBody: finalFailEvt.rawBody,
      signatureHeader: finalFailEvt.signatureHeader,
      webhookSecret: secret,
      now: new Date('2027-01-02T00:00:00Z'),
    },
    repo,
    sandboxAdapter
  );
  assert.equal(store.orgs.get(1)!.subscriptionStatus, 'SUSPENDED');
});

test('Paytm adapter is staging-only, validates checksum callbacks, and returns a server-created token', async () => {
  const key = '1234567890123456';
  const env = {
    PAYTM_STAGING_MID: 'STAGING_MID',
    PAYTM_STAGING_MERCHANT_KEY: key,
    PAYTM_STAGING_WEBSITE_NAME: 'WEBSTAGING',
    PAYTM_STAGING_CALLBACK_URL: 'https://example.test/api/webhooks/subscription-payments/paytm',
  } as NodeJS.ProcessEnv;
  let requestedUrl = '';
  let sentBody: Record<string, unknown> = {};
  const adapter = createPaytmPaymentAdapter(env, async (input, init) => {
    requestedUrl = String(input);
    sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const body = { resultInfo: { resultStatus: 'S', resultCode: '0000' }, txnToken: 'staging-token' };
    return new Response(JSON.stringify({ body, head: { signature: createPaytmSignatureForTesting(JSON.stringify(body), key, 'salt') } }), { status: 200 });
  });
  assert.equal(adapter.isConfigured(), true);
  assert.equal(adapter.getStatus().mode, 'STAGING');
  const order = await adapter.createOrder({ organizationId: 8, subscriptionInvoiceId: 17, invoiceNumber: 'SUB-1', amountPaise: 12345, currency: 'INR', idempotencyKey: 'payment-attempt-1' });
  const sameOrderRetry = await adapter.createOrder({ organizationId: 8, subscriptionInvoiceId: 17, invoiceNumber: 'SUB-1', amountPaise: 12345, currency: 'INR', idempotencyKey: 'payment-attempt-1' });
  assert.match(requestedUrl, /^https:\/\/securestage\.paytmpayments\.com\//);
  assert.equal(order.provider, 'PAYTM');
  assert.equal(sameOrderRetry.providerOrderId, order.providerOrderId);
  assert.equal(order.amountPaise, 12345);
  assert.equal((order.checkoutMetadata as { txnToken: string }).txnToken, 'staging-token');
  const request = sentBody.body as { txnAmount: { value: string; currency: string }; mid: string };
  assert.equal(request.mid, 'STAGING_MID');
  assert.deepEqual(request.txnAmount, { value: '123.45', currency: 'INR' });

  const callbackFields: Record<string, string> = { MID: 'STAGING_MID', ORDERID: order.providerOrderId, STATUS: 'TXN_SUCCESS', TXNAMOUNT: '123.45', TXNID: 'TXN-STAGE-1' };
  const checksum = createPaytmCallbackSignatureForTesting(callbackFields, key, 'test');
  assert.equal(createPaytmCallbackSignatureForTesting(Object.fromEntries(Object.entries(callbackFields).reverse()), key, 'test'), checksum);
  const rawBody = Buffer.from(new URLSearchParams({ ...callbackFields, CHECKSUMHASH: checksum }).toString());
  assert.equal(adapter.verifyWebhookSignature({ rawBody, signatureHeader: checksum }).valid, true);
  assert.equal(adapter.verifyWebhookSignature({ rawBody, signatureHeader: 'bad-checksum' }).valid, false);
  const duplicateFields = Buffer.from(`${rawBody.toString('utf8')}&STATUS=TXN_FAILURE`);
  assert.equal(adapter.verifyWebhookSignature({ rawBody: duplicateFields, signatureHeader: checksum }).valid, false);
  assert.equal(adapter.parseWebhookEvent(callbackFields)?.amountPaise, 12345);
});

test('Paytm confirms callback identity and amount from signed staging status before accepting it', async () => {
  const key = '1234567890123456';
  const env = {
    PAYTM_STAGING_MID: 'STAGING_MID', PAYTM_STAGING_MERCHANT_KEY: key,
    PAYTM_STAGING_CALLBACK_URL: 'https://example.test/paytm-callback',
  } as NodeJS.ProcessEnv;
  let statusResponse: Record<string, unknown> = {
    mid: 'STAGING_MID', orderId: 'PGM123', txnId: 'TXN-1', txnAmount: '125.00',
    resultInfo: { resultStatus: 'TXN_SUCCESS' },
  };
  let calledUrl = '';
  const adapter = createPaytmPaymentAdapter(env, async (input) => {
    calledUrl = String(input);
    const signature = createPaytmSignatureForTesting(JSON.stringify(statusResponse), key, 'salt');
    return new Response(JSON.stringify({ body: statusResponse, head: { signature } }), { status: 200 });
  });
  const callback = {
    eventId: 'paytm-event', eventType: 'payment.succeeded' as const,
    providerOrderId: 'PGM123', providerPaymentId: 'TXN-callback', providerRefundId: null,
    amountPaise: 12500, currency: 'INR', failureCode: null, failureReason: null,
    occurredAt: new Date(), rawPayload: { MID: 'STAGING_MID', ORDERID: 'PGM123' },
  };
  const confirmed = await adapter.confirmPaymentEvent!(callback);
  assert.equal(confirmed?.eventType, 'payment.succeeded');
  assert.equal(confirmed?.providerPaymentId, 'TXN-1');
  assert.match(calledUrl, /^https:\/\/securegw-stage\.paytmpayments\.in\/v3\/order\/status$/);

  statusResponse = { ...statusResponse, mid: 'OTHER_MID' };
  // The signed but wrong merchant response must be rejected as an identity mismatch.
  await assert.rejects(adapter.confirmPaymentEvent!(callback), /identity or amount/i);
  statusResponse = { ...statusResponse, mid: 'STAGING_MID', txnAmount: '124.99' };
  await assert.rejects(adapter.confirmPaymentEvent!(callback), /identity or amount/i);
  statusResponse = { ...statusResponse, txnAmount: '125.00', resultInfo: { resultStatus: 'PENDING' } };
  assert.equal(await adapter.confirmPaymentEvent!(callback), null);
});

test('Paytm order reconciliation verifies signed identity, amount and available currency fields', async () => {
  const key = '1234567890123456';
  const env = { PAYTM_STAGING_MID: 'STAGING_MID', PAYTM_STAGING_MERCHANT_KEY: key, PAYTM_STAGING_CALLBACK_URL: 'https://example.test/paytm-callback' } as NodeJS.ProcessEnv;
  let body: Record<string, unknown> = { mid: 'STAGING_MID', orderId: 'PGM-1', txnId: 'TXN-1', txnAmount: '125.00', currency: 'INR', resultInfo: { resultStatus: 'PENDING' } };
  const adapter = createPaytmPaymentAdapter(env, async () => new Response(JSON.stringify({ body, head: { signature: createPaytmSignatureForTesting(JSON.stringify(body), key, 'salt') } }), { status: 200 }));
  const expected = { providerOrderId: 'PGM-1', amountPaise: 12500, currency: 'INR' };
  assert.equal((await adapter.getPaymentOrderStatus!(expected)).status, 'PENDING');
  body = { ...body, resultInfo: { resultStatus: 'NO_RECORD_FOUND' }, txnAmount: undefined };
  assert.equal((await adapter.getPaymentOrderStatus!(expected)).status, 'UNKNOWN');
  body = { ...body, resultInfo: { resultStatus: 'TXN_SUCCESS' }, txnAmount: '125.00' };
  assert.equal((await adapter.getPaymentOrderStatus!(expected)).status, 'SUCCEEDED');
  body = { ...body, mid: 'OTHER_MID' };
  await assert.rejects(adapter.getPaymentOrderStatus!(expected), /merchant and order/i);
  body = { ...body, mid: 'STAGING_MID', orderId: 'OTHER-ORDER' };
  await assert.rejects(adapter.getPaymentOrderStatus!(expected), /merchant and order/i);
  body = { ...body, orderId: 'PGM-1', txnAmount: '124.99' };
  await assert.rejects(adapter.getPaymentOrderStatus!(expected), /amount does not match/i);
  body = { ...body, txnAmount: '125.00', currency: 'USD' };
  await assert.rejects(adapter.getPaymentOrderStatus!(expected), /currency does not match/i);
  await assert.rejects(adapter.getPaymentOrderStatus!({ ...expected, currency: 'USD' }), /reference is invalid/i);
});

test('Paytm only classifies documented deterministic validation responses as confirmed non-creation', async () => {
  const key = '1234567890123456';
  const env = { PAYTM_STAGING_MID: 'STAGING_MID', PAYTM_STAGING_MERCHANT_KEY: key, PAYTM_STAGING_CALLBACK_URL: 'https://example.test/paytm-callback' } as NodeJS.ProcessEnv;
  let resultInfo: Record<string, string> = { resultStatus: 'F', resultCode: '2005' };
  const adapter = createPaytmPaymentAdapter(env, async () => {
    const body = { resultInfo, ...(resultInfo.resultStatus === 'S' ? { txnToken: 'same-order-token' } : {}) };
    return new Response(JSON.stringify({ body, head: { signature: createPaytmSignatureForTesting(JSON.stringify(body), key, 'salt') } }), { status: 200 });
  });
  const input = { organizationId: 1, subscriptionInvoiceId: 2, invoiceNumber: 'SUB-1', amountPaise: 12500, currency: 'INR', idempotencyKey: 'same-id' };
  await assert.rejects(adapter.createOrder(input), (error: unknown) => error instanceof PaymentAdapterError && error.code === 'PAYTM_ORDER_NOT_CREATED');
  resultInfo = { resultStatus: 'F', resultCode: '2023' }; // Repeat Request Inconsistent is ambiguous about the earlier order.
  await assert.rejects(adapter.createOrder(input), (error: unknown) => error instanceof PaymentAdapterError && error.code === 'PAYTM_ORDER_OUTCOME_UNKNOWN');
  resultInfo = { resultStatus: 'U', resultCode: '00000900' };
  await assert.rejects(adapter.createOrder(input), (error: unknown) => error instanceof PaymentAdapterError && error.code === 'PAYTM_ORDER_OUTCOME_UNKNOWN');
  resultInfo = { resultStatus: 'S', resultCode: '0002' };
  const idempotent = await adapter.createOrder(input);
  assert.equal(idempotent.providerOrderId, adapter.getOrderReference!(input));
});

test('Paytm refund initiation and status preserve pending outcomes, stable references, and exact amounts', async () => {
  const key = '1234567890123456';
  const env = {
    PAYTM_STAGING_MID: 'STAGING_MID', PAYTM_STAGING_MERCHANT_KEY: key,
    PAYTM_STAGING_CALLBACK_URL: 'https://example.test/paytm-callback',
  } as NodeJS.ProcessEnv;
  let responseBody: Record<string, unknown> = { resultInfo: { resultStatus: 'PENDING' }, mid: 'STAGING_MID', orderId: 'PGM123', refId: 'PGMR-1' };
  const requested: string[] = [];
  const adapter = createPaytmPaymentAdapter(env, async (input) => {
    requested.push(String(input));
    return new Response(JSON.stringify({ body: responseBody, head: { signature: createPaytmSignatureForTesting(JSON.stringify(responseBody), key, 'salt') } }), { status: 200 });
  });
  const input = {
    organizationId: 1, subscriptionInvoiceId: 2, providerOrderId: 'PGM123', providerPaymentId: 'TXN-1',
    amountPaise: 12500, reason: 'Approved refund', idempotencyKey: 'refund-key', providerRefundReference: 'PGMR-1',
  };
  const pending = await adapter.refundPayment(input);
  assert.equal(pending.status, 'PENDING');
  assert.equal(pending.providerRefundId, 'PGMR-1');
  assert.match(requested[0], /^https:\/\/securegw-stage\.paytmpayments\.in\/refund\/apply$/);
  responseBody = { ...responseBody, resultInfo: { resultStatus: 'TXN_SUCCESS' }, refundAmount: '125.00' };
  const confirmed = await adapter.getRefundStatus!({ providerOrderId: 'PGM123', providerRefundId: 'PGMR-1', amountPaise: 12500 });
  assert.equal(confirmed.status, 'SUCCEEDED');
  assert.match(requested[1], /^https:\/\/securegw-stage\.paytmpayments\.in\/v2\/refund\/status$/);
  responseBody = { ...responseBody, refundAmount: '124.99' };
  await assert.rejects(adapter.getRefundStatus!({ providerOrderId: 'PGM123', providerRefundId: 'PGMR-1', amountPaise: 12500 }), /amount does not match/i);
});

test('Paytm timeout is an unresolved outcome and diagnostics do not disclose credentials', async () => {
  const key = '1234567890123456';
  const env = {
    PAYTM_STAGING_MID: 'PRIVATE_MID', PAYTM_STAGING_MERCHANT_KEY: key,
    PAYTM_STAGING_CALLBACK_URL: 'https://example.test/paytm-callback', PAYTM_API_TIMEOUT_MS: '1000',
  } as NodeJS.ProcessEnv;
  const adapter = createPaytmPaymentAdapter(env, async () => { throw new Error('network failed'); });
  await assert.rejects(
    adapter.createOrder({ organizationId: 1, subscriptionInvoiceId: 2, invoiceNumber: 'SUB', amountPaise: 100, currency: 'INR', idempotencyKey: 'key' }),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'PAYTM_OUTCOME_UNKNOWN' && !error.message.includes(key) && !error.message.includes('PRIVATE_MID')
  );
  await assert.rejects(
    adapter.createOrder({ organizationId: 1, subscriptionInvoiceId: 2, invoiceNumber: 'SUB', amountPaise: 100, currency: 'USD', idempotencyKey: 'key' }),
    (error: unknown) => error instanceof Error && error.message.includes('INR')
  );
});

test('ambiguous Paytm initiation keeps one reserved identity and never opens replacement checkout', async () => {
  const store = createBillingTestStore();
  const repo = createBillingRepo(store);
  const { invoice } = await generateSubscriptionInvoice({
    organizationId: 1, periodStart: new Date('2026-12-01T00:00:00Z'), periodEnd: new Date('2027-01-01T00:00:00Z'),
    dueDate: new Date('2026-12-06T00:00:00Z'), propertyCount: 1, billableBedCount: 20,
    idempotencyKey: 'paytm-ambiguous-invoice', now: new Date('2026-12-01T00:00:00Z'),
  }, repo);
  let providerAccepted = false;
  let acceptBeforeResponseLoss = false;
  const dispatchedOrderIds: string[] = [];
  const adapter = {
    ...createSandboxPaymentAdapter({} as NodeJS.ProcessEnv),
    provider: 'PAYTM' as const,
    isConfigured: () => true,
    getOrderReference: (input: { idempotencyKey: string }) => `PGM-${input.idempotencyKey}`,
    async createOrder(input: { providerOrderId?: string }) {
      dispatchedOrderIds.push(input.providerOrderId ?? '');
      providerAccepted = acceptBeforeResponseLoss; // Toggle to cover loss before and after provider acceptance.
      throw new PaymentAdapterError(503, 'PAYTM_OUTCOME_UNKNOWN', 'response was lost');
    },
    async getPaymentOrderStatus(input: { providerOrderId: string; amountPaise: number; currency: string }) {
      assert.equal(providerAccepted, true);
      return { provider: 'PAYTM' as const, providerOrderId: input.providerOrderId, amountPaise: input.amountPaise, currency: input.currency, status: 'UNKNOWN' as const, providerPaymentId: null };
    },
  };

  await assert.rejects(initiateSubscriptionPayment({ organizationId: 1, subscriptionInvoiceId: invoice.id, provider: 'PAYTM', idempotencyKey: 'stable-key' }, repo, adapter));
  const reserved = store.attempts[0];
  assert.equal(reserved.providerOrderId, 'PGM-stable-key');
  assert.equal((reserved.metadataJson.orderInitiation as { state: string }).state, 'OUTCOME_UNKNOWN');
  assert.deepEqual(dispatchedOrderIds, ['PGM-stable-key']);

  await assert.rejects(initiateSubscriptionPayment({ organizationId: 1, subscriptionInvoiceId: invoice.id, provider: 'PAYTM', idempotencyKey: 'stable-key' }, repo, adapter), (error: unknown) => error instanceof SubscriptionBillingError && error.code === 'PAYMENT_ORDER_UNRESOLVED');
  await assert.rejects(initiateSubscriptionPayment({ organizationId: 1, subscriptionInvoiceId: invoice.id, provider: 'PAYTM', idempotencyKey: 'replacement-key' }, repo, adapter), (error: unknown) => error instanceof SubscriptionBillingError && error.code === 'PAYMENT_ORDER_UNRESOLVED');
  const reconciled = await reconcileSubscriptionPaymentOrder({ organizationId: 1, paymentAttemptId: reserved.id, now: new Date(Date.now() + 31_000) }, repo, adapter);
  assert.equal(reconciled.state, 'UNKNOWN');
  assert.equal(store.attempts.length, 1);
  assert.equal(dispatchedOrderIds.length, 1);
  assert.equal(store.invoices[0].paidPaise, 0);

  // A request timeout before the provider receives the request is also unknown;
  // status API NO_RECORD_FOUND cannot prove non-creation, so the reservation stays blocking.
  const secondInvoice = await generateSubscriptionInvoice({
    organizationId: 1, periodStart: new Date('2027-01-01T00:00:00Z'), periodEnd: new Date('2027-02-01T00:00:00Z'),
    dueDate: new Date('2027-01-06T00:00:00Z'), propertyCount: 1, billableBedCount: 20,
    idempotencyKey: 'paytm-timeout-before-receive-invoice', now: new Date('2027-01-01T00:00:00Z'),
  }, repo);
  acceptBeforeResponseLoss = false;
  await assert.rejects(initiateSubscriptionPayment({ organizationId: 1, subscriptionInvoiceId: secondInvoice.invoice.id, provider: 'PAYTM', idempotencyKey: 'before-receive-key' }, repo, adapter));
  assert.equal(providerAccepted, false);
  assert.equal(store.attempts.length, 2);
  assert.equal((store.attempts[1].metadataJson.orderInitiation as { state: string }).state, 'OUTCOME_UNKNOWN');
});

test('concurrent checkout requests reserve only one order and reconciled success pays and activates once', async () => {
  const store = createBillingTestStore();
  const baseRepo = createBillingRepo(store);
  let transactionQueue = Promise.resolve();
  const repo: SubscriptionBillingRepository = {
    ...baseRepo,
    transaction<T>(fn: Parameters<SubscriptionBillingRepository['transaction']>[0]) {
      const result = transactionQueue.then(() => baseRepo.transaction(fn as never)) as Promise<T>;
      transactionQueue = result.then(() => undefined, () => undefined);
      return result;
    },
  };
  const { invoice } = await generateSubscriptionInvoice({
    organizationId: 1, periodStart: new Date('2026-12-01T00:00:00Z'), periodEnd: new Date('2027-01-01T00:00:00Z'),
    dueDate: new Date('2026-12-06T00:00:00Z'), propertyCount: 1, billableBedCount: 20,
    idempotencyKey: 'paytm-concurrent-checkout-invoice', now: new Date('2026-12-01T00:00:00Z'),
  }, repo);
  let createCalls = 0;
  const adapter = {
    ...createSandboxPaymentAdapter({} as NodeJS.ProcessEnv), provider: 'PAYTM' as const, isConfigured: () => true,
    getOrderReference: (input: { idempotencyKey: string }) => `PGM-${input.idempotencyKey}`,
    async createOrder(input: { providerOrderId?: string; amountPaise: number; currency: string }) {
      createCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { provider: 'PAYTM' as const, providerOrderId: input.providerOrderId!, amountPaise: input.amountPaise, currency: input.currency, status: 'CREATED' as const, checkoutMetadata: { txnToken: 'token' } };
    },
    async getPaymentOrderStatus(input: { providerOrderId: string; amountPaise: number; currency: string }) {
      return { provider: 'PAYTM' as const, providerOrderId: input.providerOrderId, amountPaise: input.amountPaise, currency: input.currency, status: 'SUCCEEDED' as const, providerPaymentId: 'TXN-ONCE' };
    },
  };
  const [first, second] = await Promise.allSettled([
    initiateSubscriptionPayment({ organizationId: 1, subscriptionInvoiceId: invoice.id, provider: 'PAYTM', idempotencyKey: 'parallel-a' }, repo, adapter),
    initiateSubscriptionPayment({ organizationId: 1, subscriptionInvoiceId: invoice.id, provider: 'PAYTM', idempotencyKey: 'parallel-b' }, repo, adapter),
  ]);
  assert.equal([first, second].filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal([first, second].filter((result) => result.status === 'rejected').length, 1);
  assert.equal(createCalls, 1);
  const attempt = (first.status === 'fulfilled' ? first.value : second.status === 'fulfilled' ? second.value : null)!.attempt;
  const reconciled = await reconcileSubscriptionPaymentOrder({ organizationId: 1, paymentAttemptId: attempt.id, now: new Date(Date.now() + 31_000) }, repo, adapter);
  const repeated = await reconcileSubscriptionPaymentOrder({ organizationId: 1, paymentAttemptId: attempt.id }, repo, adapter);
  assert.equal(reconciled.state, 'SUCCEEDED');
  assert.equal(repeated.state, 'SUCCEEDED');
  assert.equal(store.attempts.filter((row) => row.status === 'SUCCEEDED').length, 1);
  assert.equal(store.invoices[0].paidPaise, invoice.totalPaise);
  assert.equal(store.orgs.get(1)!.subscriptionStatus, 'ACTIVE');
});

test('concurrent order reconciliations serialize by lease and are organization-scoped', async () => {
  const store = createBillingTestStore();
  const baseRepo = createBillingRepo(store);
  let transactionQueue = Promise.resolve();
  const repo: SubscriptionBillingRepository = {
    ...baseRepo,
    transaction<T>(fn: Parameters<SubscriptionBillingRepository['transaction']>[0]) {
      const result = transactionQueue.then(() => baseRepo.transaction(fn as never)) as Promise<T>;
      transactionQueue = result.then(() => undefined, () => undefined);
      return result;
    },
  };
  const { invoice } = await generateSubscriptionInvoice({
    organizationId: 1, periodStart: new Date('2026-12-01T00:00:00Z'), periodEnd: new Date('2027-01-01T00:00:00Z'),
    dueDate: new Date('2026-12-06T00:00:00Z'), propertyCount: 1, billableBedCount: 20,
    idempotencyKey: 'paytm-concurrent-invoice', now: new Date('2026-12-01T00:00:00Z'),
  }, repo);
  let statusCalls = 0;
  let releaseStatus!: () => void;
  const statusGate = new Promise<void>((resolve) => { releaseStatus = resolve; });
  const adapter = {
    ...createSandboxPaymentAdapter({} as NodeJS.ProcessEnv), provider: 'PAYTM' as const, isConfigured: () => true,
    getOrderReference: (input: { idempotencyKey: string }) => `PGM-${input.idempotencyKey}`,
    async getPaymentOrderStatus(input: { providerOrderId: string; amountPaise: number; currency: string }) {
      statusCalls += 1;
      await statusGate;
      return { provider: 'PAYTM' as const, providerOrderId: input.providerOrderId, amountPaise: input.amountPaise, currency: input.currency, status: 'PENDING' as const, providerPaymentId: null };
    },
  };
  const initiation = await initiateSubscriptionPayment({ organizationId: 1, subscriptionInvoiceId: invoice.id, provider: 'PAYTM', idempotencyKey: 'concurrent-key' }, repo, {
    ...adapter, async createOrder(input: { providerOrderId?: string; amountPaise: number; currency: string }) { return { provider: 'PAYTM' as const, providerOrderId: input.providerOrderId!, amountPaise: input.amountPaise, currency: input.currency, status: 'CREATED' as const, checkoutMetadata: { txnToken: 'token' } }; },
  });
  const now = new Date(Date.now() + 1);
  const first = reconcileSubscriptionPaymentOrder({ organizationId: 1, paymentAttemptId: initiation.attempt.id, now }, repo, adapter);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const second = await reconcileSubscriptionPaymentOrder({ organizationId: 1, paymentAttemptId: initiation.attempt.id, now }, repo, adapter);
  assert.equal(second.state, 'RECONCILIATION_IN_PROGRESS');
  await assert.rejects(reconcileSubscriptionPaymentOrder({ organizationId: 2, paymentAttemptId: initiation.attempt.id, now }, repo, adapter), (error: unknown) => error instanceof SubscriptionBillingError && error.statusCode === 404);
  releaseStatus();
  assert.equal((await first).state, 'PENDING');
  assert.equal(statusCalls, 1);
});

test('subscription refund timeout stays reserved and reconciles failure then success exactly once', async () => {
  const store = createBillingTestStore();
  const repo = createBillingRepo(store);
  const secret = 'refund-lifecycle-test-secret';
  const sandbox = createSandboxPaymentAdapter({ SUBSCRIPTION_SANDBOX_WEBHOOK_SECRET: secret } as NodeJS.ProcessEnv);
  let refundStatus: 'PENDING' | 'FAILED' | 'SUCCEEDED' = 'PENDING';
  let refundRequests = 0;
  let statusRequests = 0;
  const adapter = {
    ...sandbox,
    isConfigured: () => true,
    getOrderReference: (input: { idempotencyKey: string }) => `PGM-${input.idempotencyKey}`,
    async createOrder(input: { providerOrderId?: string; amountPaise: number; currency: string }) {
      return {
        provider: 'SANDBOX' as const, providerOrderId: input.providerOrderId!,
        amountPaise: input.amountPaise, currency: input.currency, status: 'CREATED' as const,
        checkoutMetadata: { checkoutToken: 'fake-token' },
      };
    },
    async refundPayment() {
      refundRequests += 1;
      throw new PaymentAdapterError(503, 'PAYTM_OUTCOME_UNKNOWN', 'Fake provider response lost after refund request.');
    },
    async getRefundStatus(input: { providerOrderId: string; providerRefundId: string; amountPaise: number }) {
      statusRequests += 1;
      return {
        provider: 'SANDBOX' as const, providerRefundId: input.providerRefundId,
        amountPaise: input.amountPaise, status: refundStatus,
      };
    },
  };

  const { invoice } = await generateSubscriptionInvoice({
    organizationId: 1, periodStart: new Date('2026-12-01T00:00:00Z'),
    periodEnd: new Date('2027-01-01T00:00:00Z'), dueDate: new Date('2026-12-06T00:00:00Z'),
    propertyCount: 1, billableBedCount: 20, idempotencyKey: 'refund-reconcile-invoice',
    now: new Date('2026-12-01T00:00:00Z'),
  }, repo);
  const checkout = await initiateSubscriptionPayment({
    organizationId: 1, subscriptionInvoiceId: invoice.id, provider: 'SANDBOX',
    idempotencyKey: 'refund-reconcile-payment',
  }, repo, adapter);
  const paidEvent = buildSignedSandboxWebhookEvent({
    eventId: 'refund-test-paid-event', eventType: 'payment.succeeded',
    providerOrderId: checkout.attempt.providerOrderId!, providerPaymentId: 'TXN-REFUND-1',
    amountPaise: invoice.totalPaise, secret,
  });
  await processSubscriptionWebhook({
    provider: 'SANDBOX', rawBody: paidEvent.rawBody, signatureHeader: paidEvent.signatureHeader,
    webhookSecret: secret, now: new Date('2026-12-01T01:00:00Z'),
  }, repo, adapter);
  assert.equal(store.invoices[0].paidPaise, invoice.totalPaise);
  assert.equal(store.orgs.get(1)!.subscriptionStatus, 'ACTIVE');

  const actor = { id: 1, name: 'Test Admin', role: 'ADMIN' as const };
  const refundParams = {
    organizationId: 1, subscriptionInvoiceId: invoice.id, paymentAttemptId: checkout.attempt.id,
    amountPaise: invoice.totalPaise, reason: 'Test refund reconciliation', actor,
  };
  await assert.rejects(
    recordSubscriptionRefund({ ...refundParams, idempotencyKey: 'refund-timeout-1' }, repo, adapter),
    (error: unknown) => error instanceof PaymentAdapterError && error.code === 'PAYTM_OUTCOME_UNKNOWN'
  );
  assert.equal(refundRequests, 1);
  assert.equal(store.refunds.length, 1);
  assert.equal(store.refunds[0].status, 'PENDING');
  assert.equal(store.invoices[0].paidPaise, invoice.totalPaise, 'unknown refund outcome must not reduce paid balance');
  const stableRefundId = store.refunds[0].providerRefundId!;

  const stillPending = await reconcileSubscriptionRefundStatus({
    provider: 'SANDBOX', providerRefundId: stableRefundId, now: new Date('2026-12-01T02:00:00Z'), actor,
  }, repo, adapter);
  assert.equal(stillPending.changed, false);
  assert.equal(stillPending.refund.status, 'PENDING');
  assert.equal(store.invoices[0].paidPaise, invoice.totalPaise);

  refundStatus = 'FAILED';
  const failed = await reconcileSubscriptionRefundStatus({
    provider: 'SANDBOX', providerRefundId: stableRefundId, now: new Date('2026-12-01T03:00:00Z'), actor,
  }, repo, adapter);
  assert.equal(failed.changed, true);
  assert.equal(failed.refund.status, 'FAILED');
  assert.equal(failed.invoice.paidPaise, invoice.totalPaise);
  assert.equal(store.attempts[0].status, 'SUCCEEDED');

  await assert.rejects(
    recordSubscriptionRefund({ ...refundParams, idempotencyKey: 'refund-timeout-2' }, repo, adapter),
    (error: unknown) => error instanceof PaymentAdapterError && error.code === 'PAYTM_OUTCOME_UNKNOWN'
  );
  const secondRefundId = store.refunds[1].providerRefundId!;
  refundStatus = 'SUCCEEDED';
  const succeeded = await reconcileSubscriptionRefundStatus({
    provider: 'SANDBOX', providerRefundId: secondRefundId, now: new Date('2026-12-01T04:00:00Z'), actor,
  }, repo, adapter);
  assert.equal(succeeded.changed, true);
  assert.equal(succeeded.refund.status, 'SUCCEEDED');
  assert.equal(succeeded.invoice.status, 'REFUNDED');
  assert.equal(succeeded.invoice.paidPaise, 0);
  assert.equal(store.attempts[0].status, 'REFUNDED');
  assert.equal(store.orgs.get(1)!.subscriptionStatus, 'ACTIVE');

  const duplicateReconciliation = await reconcileSubscriptionRefundStatus({
    provider: 'SANDBOX', providerRefundId: secondRefundId, now: new Date('2026-12-01T05:00:00Z'), actor,
  }, repo, adapter);
  assert.equal(duplicateReconciliation.changed, false);
  assert.equal(duplicateReconciliation.invoice.paidPaise, 0);
  assert.equal(refundRequests, 2);
  assert.equal(statusRequests, 3);
  assert.equal(store.audits.filter((entry) => entry.action === 'SUBSCRIPTION_REFUND_SUCCEEDED').length, 1);
  assert.equal(store.audits.filter((entry) => entry.action === 'SUBSCRIPTION_REFUND_FAILED').length, 1);
});

test('cancelRazorpayCheckoutAttempt cancels uncaptured attempts safely and reconciles if already captured', async () => {
  const store = createBillingTestStore();
  const repo = createBillingRepo(store);
  const { invoice } = await generateSubscriptionInvoice({
    organizationId: 1,
    periodStart: new Date('2026-12-01T00:00:00Z'),
    periodEnd: new Date('2027-01-01T00:00:00Z'),
    dueDate: new Date('2026-12-06T00:00:00Z'),
    propertyCount: 1,
    billableBedCount: 10,
    idempotencyKey: 'cancel-checkout-inv',
    now: new Date('2026-12-01T00:00:00Z'),
  }, repo);

  let orderStatus: 'CONFIRMED_CREATED' | 'SUCCEEDED' = 'CONFIRMED_CREATED';
  const baseAdapter = createSandboxPaymentAdapter({} as NodeJS.ProcessEnv);
  const adapter = {
    ...baseAdapter,
    provider: 'RAZORPAY' as const,
    isConfigured: () => true,
    getOrderReference: (input: { idempotencyKey: string }) => `PGMRZP-${input.idempotencyKey}`,
    async createOrder(input: { providerOrderId?: string; amountPaise: number; currency: string }) {
      return {
        provider: 'RAZORPAY' as const,
        providerOrderId: 'order_cancel_test_1',
        providerReference: input.providerOrderId!,
        amountPaise: input.amountPaise,
        currency: input.currency,
        status: 'CREATED' as const,
        checkoutMetadata: { orderId: 'order_cancel_test_1' },
      };
    },
    async getPaymentOrderStatus(input: { providerOrderId: string; amountPaise: number; currency: string }) {
      return {
        provider: 'RAZORPAY' as const,
        providerOrderId: input.providerOrderId,
        amountPaise: input.amountPaise,
        currency: input.currency,
        status: orderStatus,
        providerPaymentId: orderStatus === 'SUCCEEDED' ? 'pay_captured_race_1' : null,
      };
    },
  };

  const initiation = await initiateSubscriptionPayment(
    { organizationId: 1, subscriptionInvoiceId: invoice.id, provider: 'RAZORPAY', idempotencyKey: 'cancel-attempt-1' },
    repo,
    adapter
  );
  const cancelled = await cancelRazorpayCheckoutAttempt(
    { organizationId: 1, paymentAttemptId: initiation.attempt.id, reason: 'Owner closed popup' },
    repo,
    adapter
  );
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.attempt.status, 'CANCELLED');

  // If gateway actually captured the payment before cancel ran, never overwrite as CANCELLED
  const secondInitiation = await initiateSubscriptionPayment(
    { organizationId: 1, subscriptionInvoiceId: invoice.id, provider: 'RAZORPAY', idempotencyKey: 'cancel-attempt-2' },
    repo,
    adapter
  );
  orderStatus = 'SUCCEEDED';
  const capturedInstead = await cancelRazorpayCheckoutAttempt(
    { organizationId: 1, paymentAttemptId: secondInitiation.attempt.id },
    repo,
    adapter
  );
  assert.equal(capturedInstead.cancelled, false);
  assert.equal(store.invoices[0].status, 'PAID');
});

test('0-paise coupon invoice activates subscription immediately in transaction', async () => {
  const store = createBillingTestStore();
  const repo = createBillingRepo(store);
  const zeroRule = {
    ...store.rules[0],
    ruleId: 'zero-fee-rule',
    perBedChargePaise: 0,
    fixedPlatformChargePaise: 0,
    gstEnabled: false,
  };
  const { invoice } = await generateSubscriptionInvoice({
    organizationId: 1,
    periodStart: new Date('2026-12-01T00:00:00Z'),
    periodEnd: new Date('2027-01-01T00:00:00Z'),
    dueDate: new Date('2026-12-06T00:00:00Z'),
    propertyCount: 1,
    billableBedCount: 5,
    pricingRuleOverride: zeroRule,
    idempotencyKey: 'zero-paise-activation',
    now: new Date('2026-12-01T00:00:00Z'),
  }, repo);
  assert.equal(invoice.status, 'PAID');
  assert.equal(invoice.totalPaise, 0);
  assert.equal(store.orgs.get(1)!.subscriptionStatus, 'ACTIVE');
});

test('pilot organizations cannot generate subscription invoices or initiate subscription payment checkout', async () => {
  const store = createBillingTestStore();
  store.orgs.set(2, {
    id: 2,
    name: 'Early Pilot Hostel',
    slug: 'early-pilot-hostel',
    commercialClassification: 'PILOT',
    planTier: 'STARTER',
    subscriptionStatus: 'PILOT',
    trialStartedAt: null,
    trialEndsAt: null,
    pilotEntitlement: true,
    subscriptionUpdatedAt: new Date('2026-12-01T00:00:00Z'),
    renewalAt: null,
    graceEndsAt: null,
    suspendedAt: null,
  });
  store.subscriptions.push({
    id: 2,
    organizationId: 2,
    planTier: 'STARTER',
    status: 'PILOT',
    billingPeriod: 'MONTHLY',
    pricingRuleId: null,
    pricingVersionId: null,
    activationEvent: 'OWNER_ACCOUNT_ACTIVATED',
    activatedAt: new Date('2026-12-01T00:00:00Z'),
    trialStartedAt: null,
    trialEndsAt: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    renewalAt: null,
    graceEndsAt: null,
    priceLockUntil: null,
    cancelledAt: null,
    cancellationReason: null,
    suspendedAt: null,
    suspensionReason: null,
    expiredAt: null,
    autoRenew: true,
    isFirstSubscription: true,
    createdByUserId: 1,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
  });
  const repo = createBillingRepo(store);

  await assert.rejects(
    () =>
      generateSubscriptionInvoice(
        {
          organizationId: 2,
          periodStart: new Date('2026-12-01T00:00:00Z'),
          periodEnd: new Date('2027-01-01T00:00:00Z'),
          dueDate: new Date('2026-12-06T00:00:00Z'),
          propertyCount: 1,
          billableBedCount: 10,
          idempotencyKey: 'pilot-blocked-invoice',
          now: new Date('2026-12-01T00:00:00Z'),
        },
        repo
      ),
    (err: { code?: string; statusCode?: number }) =>
      err.code === 'PILOT_BILLING_DISABLED' && err.statusCode === 409
  );
  assert.equal(store.invoices.length, 0);

  let adapterOrderCreated = false;
  const spyAdapter = {
    provider: 'SANDBOX' as const,
    isConfigured: () => true,
    getOrderReference: () => 'should-not-generate',
    async createOrder() {
      adapterOrderCreated = true;
      throw new Error('Must not be invoked for pilot org');
    },
    async queryOrderStatus() {
      throw new Error('unused');
    },
    parseAndVerifyWebhook: () => {
      throw new Error('unused');
    },
    async refundPayment() {
      throw new Error('unused');
    },
    async queryRefundStatus() {
      throw new Error('unused');
    },
  };

  await assert.rejects(
    () =>
      initiateSubscriptionPayment(
        {
          organizationId: 2,
          subscriptionInvoiceId: 999,
          provider: 'SANDBOX',
          idempotencyKey: 'pilot-blocked-checkout',
        },
        repo,
        spyAdapter as never
      ),
    (err: { code?: string; statusCode?: number }) =>
      err.code === 'PILOT_BILLING_DISABLED' && err.statusCode === 409
  );
  assert.equal(adapterOrderCreated, false);
  assert.equal(store.attempts.length, 0);
});
