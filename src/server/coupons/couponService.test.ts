import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateCouponDiscountPaise,
  evaluateCouponEligibility,
  type CouponEvaluationContext,
  type CouponRecord,
} from './couponPolicy.ts';
import type {
  CouponActor,
  CouponRepository,
  CouponTx,
} from './couponService.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'coupon_service_unit_test_unused';
process.env.SQL_USER = 'coupon_service_unit_test_unused';
process.env.SQL_PASSWORD = 'coupon_service_unit_test_unused';

const {
  assignCouponToOrganization,
  CouponError,
  createCoupon,
  previewCouponForOrganization,
  redeemCoupon,
  removeCouponFromOrganization,
  retireCoupon,
} = await import('./couponService.ts');

function makeCoupon(overrides: Partial<CouponRecord> = {}): CouponRecord {
  return {
    id: 1,
    code: 'SAVE20',
    name: '20% Off',
    description: '20% discount',
    discountType: 'PERCENTAGE',
    discountValue: 2_000, // 20.00%
    maxDiscountCapPaise: null,
    minInvoiceSubtotalPaise: 0,
    startsAt: new Date('2026-01-01T00:00:00Z'),
    expiresAt: new Date('2026-12-31T23:59:59Z'),
    isActive: true,
    retiredAt: null,
    maxTotalRedemptions: null,
    maxRedemptionsPerOrg: null,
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
    ...overrides,
  };
}

function makeContext(
  overrides: Partial<CouponEvaluationContext> = {}
): CouponEvaluationContext {
  return {
    organizationId: 10,
    planTier: 'GROWTH',
    billingPeriod: 'MONTHLY',
    subtotalPaise: 50_000,
    billableBedCount: 50,
    activeTenantCount: 40,
    isNewCustomer: true,
    isFirstSubscription: true,
    isRenewal: false,
    orgRedemptionCount: 0,
    isOrgAssigned: false,
    now: new Date('2026-06-01T00:00:00Z'),
    ...overrides,
  };
}

function makeMemoryCouponRepo(): {
  repo: CouponRepository;
  audits: Array<Record<string, unknown>>;
} {
  const coupons = new Map<number, Record<string, unknown>>();
  const assignments = new Map<string, Record<string, unknown>>();
  const redemptions: Array<Record<string, unknown>> = [];
  const audits: Array<Record<string, unknown>> = [];
  let nextCouponId = 1;
  let nextRedemptionId = 1;
  // Async mutex to simulate PostgreSQL row lock / transaction serialization
  let lockChain = Promise.resolve();

  const repo: CouponRepository = {
    transaction<T>(fn: (tx: CouponTx) => Promise<T>): Promise<T> {
      const run = lockChain.then(async () => {
        const couponsBackup = new Map(
          Array.from(coupons.entries()).map(([k, v]) => [k, { ...v }])
        );
        const assignmentsBackup = new Map(
          Array.from(assignments.entries()).map(([k, v]) => [k, { ...v }])
        );
        const redemptionsLen = redemptions.length;
        const auditsLen = audits.length;

        const tx: CouponTx = {
          async insertCoupon(values) {
            for (const c of coupons.values()) {
              if (c.code === values.code) {
                throw Object.assign(new Error('duplicate'), { code: '23505' });
              }
            }
            const id = nextCouponId++;
            const row = {
              id,
              ...values,
              description: values.description ?? '',
              maxDiscountCapPaise: values.maxDiscountCapPaise ?? null,
              minInvoiceSubtotalPaise: values.minInvoiceSubtotalPaise ?? 0n,
              expiresAt: values.expiresAt ?? null,
              isActive: values.isActive ?? true,
              retiredAt: null,
              retiredByUserId: null,
              maxTotalRedemptions: values.maxTotalRedemptions ?? null,
              maxRedemptionsPerOrg: values.maxRedemptionsPerOrg ?? null,
              currentRedemptionsCount: values.currentRedemptionsCount ?? 0,
              eligiblePlans: values.eligiblePlans ?? [],
              allowedBillingPeriods: values.allowedBillingPeriods ?? [],
              newCustomerEligible: values.newCustomerEligible ?? true,
              existingCustomerEligible: values.existingCustomerEligible ?? true,
              firstSubscriptionEligible: values.firstSubscriptionEligible ?? true,
              renewalEligible: values.renewalEligible ?? true,
              minBedCount: values.minBedCount ?? null,
              maxBedCount: values.maxBedCount ?? null,
              minTenantCount: values.minTenantCount ?? null,
              maxTenantCount: values.maxTenantCount ?? null,
              restrictToAssignedOrgs: values.restrictToAssignedOrgs ?? false,
              stackable: values.stackable ?? false,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
            coupons.set(id, row);
            return { ...row } as never;
          },
          async findCouponById(couponId) {
            const row = coupons.get(couponId);
            return (row ? { ...row } : null) as never;
          },
          async findCouponByCode(code) {
            for (const row of coupons.values()) {
              if (row.code === code) return { ...row } as never;
            }
            return null;
          },
          async lockCouponByIdForUpdate(couponId) {
            const row = coupons.get(couponId);
            return (row ? { ...row } : null) as never;
          },
          async lockCouponByCodeForUpdate(code) {
            for (const row of coupons.values()) {
              if (row.code === code) return { ...row } as never;
            }
            return null;
          },
          async updateCoupon(couponId, patch) {
            const row = coupons.get(couponId);
            if (!row) return null;
            const updated = { ...row, ...patch, updatedAt: new Date() };
            coupons.set(couponId, updated);
            return { ...updated } as never;
          },
          async upsertOrganizationCouponAssignment({ organizationId, couponId, assignedByUserId }) {
            assignments.set(`${organizationId}:${couponId}`, {
              organizationId,
              couponId,
              isActive: true,
              assignedByUserId,
              removedByUserId: null,
              removedAt: null,
            });
          },
          async deactivateOrganizationCouponAssignment({
            organizationId,
            couponId,
            removedByUserId,
          }) {
            const key = `${organizationId}:${couponId}`;
            const existing = assignments.get(key);
            if (!existing || !existing.isActive) return false;
            existing.isActive = false;
            existing.removedByUserId = removedByUserId;
            existing.removedAt = new Date();
            return true;
          },
          async isOrganizationAssignedToCoupon(organizationId, couponId) {
            const existing = assignments.get(`${organizationId}:${couponId}`);
            return Boolean(existing?.isActive);
          },
          async countOrganizationRedemptions(couponId, organizationId) {
            return redemptions.filter(
              (r) =>
                r.couponId === couponId &&
                r.organizationId === organizationId &&
                r.status === 'APPLIED'
            ).length;
          },
          async findRedemptionByIdempotencyKey(organizationId, idempotencyKey) {
            const row = redemptions.find(
              (r) => r.organizationId === organizationId && r.idempotencyKey === idempotencyKey
            );
            return (row ? { ...row, discountAppliedPaise: Number(row.discountAppliedPaise), subtotalBeforeDiscountPaise: Number(row.subtotalBeforeDiscountPaise) } : null) as never;
          },
          async findAppliedRedemptionForInvoice(couponId, subscriptionInvoiceId) {
            const row = redemptions.find(
              (r) =>
                r.couponId === couponId &&
                r.subscriptionInvoiceId === subscriptionInvoiceId &&
                r.status === 'APPLIED'
            );
            return (row ? { ...row, discountAppliedPaise: Number(row.discountAppliedPaise), subtotalBeforeDiscountPaise: Number(row.subtotalBeforeDiscountPaise) } : null) as never;
          },
          async findAppliedCouponCodesForInvoice(subscriptionInvoiceId) {
            return redemptions
              .filter(
                (r) => r.subscriptionInvoiceId === subscriptionInvoiceId && r.status === 'APPLIED'
              )
              .map((r) => String(coupons.get(Number(r.couponId))?.code ?? ''));
          },
          async incrementCouponRedemptionCount(couponId, maxTotalRedemptions) {
            const row = coupons.get(couponId);
            if (!row) return false;
            const current = Number(row.currentRedemptionsCount);
            if (maxTotalRedemptions !== null && current >= maxTotalRedemptions) {
              return false;
            }
            row.currentRedemptionsCount = current + 1;
            return true;
          },
          async insertRedemption(values) {
            const row = {
              id: nextRedemptionId++,
              ...values,
              subscriptionId: values.subscriptionId ?? null,
              subscriptionInvoiceId: values.subscriptionInvoiceId ?? null,
              status: values.status ?? 'APPLIED',
              redeemedByUserId: values.redeemedByUserId ?? null,
              redeemedAt: new Date(),
              reversedAt: null,
              reversalReason: null,
            };
            redemptions.push(row);
            return {
              ...row,
              discountAppliedPaise: Number(row.discountAppliedPaise),
              subtotalBeforeDiscountPaise: Number(row.subtotalBeforeDiscountPaise),
            } as never;
          },
          async listCoupons() {
            return Array.from(coupons.values()).map((r) => ({ ...r })) as never;
          },
          async listOrganizationRedemptions(organizationId) {
            return redemptions
              .filter((r) => r.organizationId === organizationId)
              .map((r) => ({
                ...r,
                discountAppliedPaise: Number(r.discountAppliedPaise),
                subtotalBeforeDiscountPaise: Number(r.subtotalBeforeDiscountPaise),
              })) as never;
          },
          auditExecutor: {
            insert: () => ({
              values: async (val) => {
                audits.push(val as unknown as Record<string, unknown>);
              },
            }),
          },
        };

        try {
          return await fn(tx);
        } catch (err) {
          coupons.clear();
          for (const [k, v] of couponsBackup.entries()) coupons.set(k, v);
          assignments.clear();
          for (const [k, v] of assignmentsBackup.entries()) assignments.set(k, v);
          redemptions.length = redemptionsLen;
          audits.length = auditsLen;
          throw err;
        }
      });

      lockChain = run.then(
        () => undefined,
        () => undefined
      );
      return run;
    },
  };

  return { repo, audits };
}

const adminActor: CouponActor = {
  id: 1,
  organizationId: 1,
  name: 'Platform Admin',
  role: 'ADMIN',
};

test('Part 12.2: valid percentage and fixed discounts, maximum cap, and zero/negative invoice prevention', () => {
  // 20% of 50000 = 10000, capped at 7500
  const cappedPct = evaluateCouponEligibility(
    makeCoupon({ discountType: 'PERCENTAGE', discountValue: 2_000, maxDiscountCapPaise: 7_500 }),
    makeContext({ subtotalPaise: 50_000 })
  );
  assert.equal(cappedPct.eligible, true);
  assert.equal(cappedPct.discountPaise, 7_500);
  assert.equal(cappedPct.finalSubtotalPaise, 42_500);

  // Fixed ₹1000 off ₹400 invoice -> clamped to 40000, final subtotal === 0 (never negative)
  const clampedFixed = evaluateCouponEligibility(
    makeCoupon({ discountType: 'FIXED_AMOUNT', discountValue: 100_000 }),
    makeContext({ subtotalPaise: 40_000 })
  );
  assert.equal(clampedFixed.eligible, true);
  assert.equal(clampedFixed.discountPaise, 40_000);
  assert.equal(clampedFixed.finalSubtotalPaise, 0);

  // Half-up rounding on odd percentage
  assert.equal(
    calculateCouponDiscountPaise(
      { discountType: 'PERCENTAGE', discountValue: 1_500, maxDiscountCapPaise: null },
      103
    ),
    15 // 103 * 0.15 = 15.45 -> 15
  );
  assert.equal(
    calculateCouponDiscountPaise(
      { discountType: 'PERCENTAGE', discountValue: 1_500, maxDiscountCapPaise: null },
      105
    ),
    16 // 105 * 0.15 = 15.75 -> 16
  );
});

test('Part 12.2: enforces date windows, minimum subtotal, bed/plan/customer/renewal/org eligibility, and non-stackable default', () => {
  // Not yet active
  assert.equal(
    evaluateCouponEligibility(
      makeCoupon({ startsAt: new Date('2026-07-01T00:00:00Z') }),
      makeContext({ now: new Date('2026-06-01T00:00:00Z') })
    ).reasonCode,
    'COUPON_NOT_YET_ACTIVE'
  );

  // Expired
  assert.equal(
    evaluateCouponEligibility(
      makeCoupon({ expiresAt: new Date('2026-05-01T00:00:00Z') }),
      makeContext({ now: new Date('2026-06-01T00:00:00Z') })
    ).reasonCode,
    'COUPON_EXPIRED'
  );

  // Minimum subtotal
  assert.equal(
    evaluateCouponEligibility(
      makeCoupon({ minInvoiceSubtotalPaise: 60_000 }),
      makeContext({ subtotalPaise: 50_000 })
    ).reasonCode,
    'COUPON_MIN_SUBTOTAL_NOT_MET'
  );

  // Bed-count restrictions
  assert.equal(
    evaluateCouponEligibility(
      makeCoupon({ minBedCount: 60 }),
      makeContext({ billableBedCount: 50 })
    ).reasonCode,
    'COUPON_BED_COUNT_OUT_OF_RANGE'
  );
  assert.equal(
    evaluateCouponEligibility(
      makeCoupon({ maxBedCount: 40 }),
      makeContext({ billableBedCount: 50 })
    ).reasonCode,
    'COUPON_BED_COUNT_OUT_OF_RANGE'
  );

  // New-customer vs existing-customer eligibility
  assert.equal(
    evaluateCouponEligibility(
      makeCoupon({ newCustomerEligible: false }),
      makeContext({ isNewCustomer: true })
    ).reasonCode,
    'COUPON_CUSTOMER_TYPE_NOT_ELIGIBLE'
  );

  // Renewal eligibility
  assert.equal(
    evaluateCouponEligibility(
      makeCoupon({ renewalEligible: false }),
      makeContext({ isFirstSubscription: false, isRenewal: true })
    ).reasonCode,
    'COUPON_SUBSCRIPTION_STAGE_NOT_ELIGIBLE'
  );

  // Organization restriction
  assert.equal(
    evaluateCouponEligibility(
      makeCoupon({ restrictToAssignedOrgs: true }),
      makeContext({ isOrgAssigned: false })
    ).reasonCode,
    'COUPON_ORG_NOT_ELIGIBLE'
  );

  // Non-stackable default
  assert.equal(
    evaluateCouponEligibility(
      makeCoupon({ stackable: false }),
      makeContext({ alreadyAppliedCouponCodes: ['OTHER10'] })
    ).reasonCode,
    'COUPON_NOT_STACKABLE'
  );
  assert.equal(
    evaluateCouponEligibility(
      makeCoupon({ stackable: true }),
      makeContext({ alreadyAppliedCouponCodes: ['OTHER10'] })
    ).eligible,
    true
  );
});

test('Part 12.2: preview handles invalid code, org assignment, redemption limits, idempotency, duplicate prevention, concurrency, and retirement', async () => {
  const { repo, audits } = makeMemoryCouponRepo();

  // Invalid code preview
  const missing = await previewCouponForOrganization(
    { code: 'DOESNOTEXIST', context: makeContext() },
    repo
  );
  assert.equal(missing.eligible, false);
  assert.equal(missing.reasonCode, 'COUPON_NOT_FOUND');

  // Create org-restricted coupon with total limit = 1, per-org limit = 1
  const created = await createCoupon(
    {
      input: {
        code: 'LAUNCH100',
        name: 'Launch ₹100 Off',
        discountType: 'FIXED_AMOUNT',
        discountValue: 10_000,
        startsAt: new Date('2026-01-01T00:00:00Z'),
        maxTotalRedemptions: 1,
        maxRedemptionsPerOrg: 1,
        restrictToAssignedOrgs: true,
      },
      actor: adminActor,
    },
    repo
  );
  assert.equal(created.code, 'LAUNCH100');

  // Unassigned org rejected
  const unassignedPreview = await previewCouponForOrganization(
    { code: 'launch100', context: makeContext({ organizationId: 20 }) },
    repo
  );
  assert.equal(unassignedPreview.eligible, false);
  assert.equal(unassignedPreview.reasonCode, 'COUPON_ORG_NOT_ELIGIBLE');

  // Assign org 20 & org 21
  await assignCouponToOrganization({ couponId: created.id, organizationId: 20, actor: adminActor }, repo);
  await assignCouponToOrganization({ couponId: created.id, organizationId: 21, actor: adminActor }, repo);

  // Concurrent redemption race between org 20 and org 21 with maxTotalRedemptions = 1
  const results = await Promise.allSettled([
    redeemCoupon(
      {
        code: 'LAUNCH100',
        context: makeContext({ organizationId: 20 }),
        subscriptionInvoiceId: 101,
        idempotencyKey: 'redeem-org-20',
        actor: adminActor,
      },
      repo
    ),
    redeemCoupon(
      {
        code: 'LAUNCH100',
        context: makeContext({ organizationId: 21 }),
        subscriptionInvoiceId: 102,
        idempotencyKey: 'redeem-org-21',
        actor: adminActor,
      },
      repo
    ),
  ]);

  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(
    rejected[0]!.reason instanceof CouponError &&
      rejected[0]!.reason.code === 'COUPON_TOTAL_LIMIT_REACHED'
  );

  // Idempotent replay with same idempotencyKey returns existing redemption without error
  const winnerOrgId = (fulfilled[0]! as PromiseFulfilledResult<Awaited<ReturnType<typeof redeemCoupon>>>).value
    .redemption.organizationId;
  const winnerKey = winnerOrgId === 20 ? 'redeem-org-20' : 'redeem-org-21';
  const replay = await redeemCoupon(
    {
      code: 'LAUNCH100',
      context: makeContext({ organizationId: winnerOrgId }),
      subscriptionInvoiceId: winnerOrgId === 20 ? 101 : 102,
      idempotencyKey: winnerKey,
      actor: adminActor,
    },
    repo
  );
  assert.equal(replay.idempotentReplay, true);

  // Duplicate redemption on same invoice with new idempotency key is rejected
  await assert.rejects(
    () =>
      redeemCoupon(
        {
          code: 'LAUNCH100',
          context: makeContext({ organizationId: winnerOrgId }),
          subscriptionInvoiceId: winnerOrgId === 20 ? 101 : 102,
          idempotencyKey: 'new-key-same-invoice',
          actor: adminActor,
        },
        repo
      ),
    (err: unknown) =>
      err instanceof CouponError && err.code === 'COUPON_DUPLICATE_INVOICE_REDEMPTION'
  );

  // Remove org assignment & test retirement
  await removeCouponFromOrganization(
    { couponId: created.id, organizationId: 21, actor: adminActor },
    repo
  );
  const retired = await retireCoupon(
    { couponId: created.id, reason: 'Campaign ended', actor: adminActor },
    repo
  );
  assert.equal(retired.isActive, false);
  assert.ok(retired.retiredAt instanceof Date);

  const afterRetire = await previewCouponForOrganization(
    { code: 'LAUNCH100', context: makeContext({ organizationId: 20 }) },
    repo
  );
  assert.equal(afterRetire.eligible, false);
  assert.equal(afterRetire.reasonCode, 'COUPON_RETIRED');
  assert.ok(audits.length >= 5);
});
