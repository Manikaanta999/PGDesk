import { and, count, desc, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import { recordAuditTx, type AuditTxExecutor } from '../audit.ts';
import { checkedNumber } from '../pricing/annualDiscount.ts';
import { isUniqueConstraintViolation, PG_INT4_MAX } from '../pricing/pricingVersionDrafts.ts';
import {
  evaluateCouponEligibility,
  normalizeCouponCode,
  type CouponBillingPeriod,
  type CouponDiscountType,
  type CouponEvaluationContext,
  type CouponEvaluationResult,
  type CouponRecord,
} from './couponPolicy.ts';

export interface CouponActor {
  id: number;
  organizationId: number;
  name: string;
  role: string;
}

export interface CouponRedemptionRow {
  id: number;
  couponId: number;
  organizationId: number;
  subscriptionId: number | null;
  subscriptionInvoiceId: number | null;
  discountAppliedPaise: number;
  subtotalBeforeDiscountPaise: number;
  status: 'APPLIED' | 'REVERSED';
  idempotencyKey: string;
  redeemedByUserId: number | null;
  redeemedAt: Date;
  reversedAt: Date | null;
  reversalReason: string | null;
}

export interface PersistedCouponRow {
  id: number;
  code: string;
  name: string;
  description: string;
  discountType: string;
  discountValue: bigint;
  maxDiscountCapPaise: bigint | null;
  minInvoiceSubtotalPaise: bigint;
  startsAt: Date;
  expiresAt: Date | null;
  isActive: boolean;
  retiredAt: Date | null;
  retiredByUserId: number | null;
  maxTotalRedemptions: number | null;
  maxRedemptionsPerOrg: number | null;
  currentRedemptionsCount: number;
  eligiblePlans: string[];
  allowedBillingPeriods: string[];
  newCustomerEligible: boolean;
  existingCustomerEligible: boolean;
  firstSubscriptionEligible: boolean;
  renewalEligible: boolean;
  minBedCount: number | null;
  maxBedCount: number | null;
  minTenantCount: number | null;
  maxTenantCount: number | null;
  restrictToAssignedOrgs: boolean;
  stackable: boolean;
  createdByUserId: number;
  createdAt: Date;
  updatedAt: Date;
}

const safeNonNegInt = z
  .number()
  .int()
  .min(0)
  .refine((v) => Number.isSafeInteger(v), 'Must be a non-negative safe integer.');

const safePositiveInt = z
  .number()
  .int()
  .min(1)
  .refine((v) => Number.isSafeInteger(v), 'Must be a positive safe integer.');

const int4NonNeg = z.number().int().min(0).max(PG_INT4_MAX);
const int4Pos = z.number().int().min(1).max(PG_INT4_MAX);

export const createCouponSchema = z
  .object({
    code: z.string().trim().min(2).max(40),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).default(''),
    discountType: z.enum(['PERCENTAGE', 'FIXED_AMOUNT']),
    discountValue: safePositiveInt,
    maxDiscountCapPaise: safeNonNegInt.nullable().default(null),
    minInvoiceSubtotalPaise: safeNonNegInt.default(0),
    startsAt: z.coerce.date(),
    expiresAt: z.coerce.date().nullable().default(null),
    isActive: z.boolean().default(true),
    maxTotalRedemptions: int4Pos.nullable().default(null),
    maxRedemptionsPerOrg: int4Pos.nullable().default(null),
    eligiblePlans: z.array(z.string().trim().min(1)).default([]),
    allowedBillingPeriods: z
      .array(z.enum(['MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM']))
      .default([]),
    newCustomerEligible: z.boolean().default(true),
    existingCustomerEligible: z.boolean().default(true),
    firstSubscriptionEligible: z.boolean().default(true),
    renewalEligible: z.boolean().default(true),
    minBedCount: int4NonNeg.nullable().default(null),
    maxBedCount: int4NonNeg.nullable().default(null),
    minTenantCount: int4NonNeg.nullable().default(null),
    maxTenantCount: int4NonNeg.nullable().default(null),
    restrictToAssignedOrgs: z.boolean().default(false),
    stackable: z.boolean().default(false),
  })
  .strict()
  .refine(
    (d) => d.discountType !== 'PERCENTAGE' || d.discountValue <= 10_000,
    'Percentage discountValue (basis points) cannot exceed 10000.'
  )
  .refine(
    (d) => d.expiresAt === null || d.expiresAt.getTime() > d.startsAt.getTime(),
    'expiresAt must be after startsAt.'
  )
  .refine(
    (d) => d.minBedCount === null || d.maxBedCount === null || d.maxBedCount >= d.minBedCount,
    'maxBedCount must be >= minBedCount.'
  )
  .refine(
    (d) =>
      d.minTenantCount === null || d.maxTenantCount === null || d.maxTenantCount >= d.minTenantCount,
    'maxTenantCount must be >= minTenantCount.'
  );

export const updateCouponSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).optional(),
    maxDiscountCapPaise: safeNonNegInt.nullable().optional(),
    minInvoiceSubtotalPaise: safeNonNegInt.optional(),
    expiresAt: z.coerce.date().nullable().optional(),
    isActive: z.boolean().optional(),
    maxTotalRedemptions: int4Pos.nullable().optional(),
    maxRedemptionsPerOrg: int4Pos.nullable().optional(),
    eligiblePlans: z.array(z.string().trim().min(1)).optional(),
    allowedBillingPeriods: z
      .array(z.enum(['MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM']))
      .optional(),
    newCustomerEligible: z.boolean().optional(),
    existingCustomerEligible: z.boolean().optional(),
    firstSubscriptionEligible: z.boolean().optional(),
    renewalEligible: z.boolean().optional(),
    minBedCount: int4NonNeg.nullable().optional(),
    maxBedCount: int4NonNeg.nullable().optional(),
    minTenantCount: int4NonNeg.nullable().optional(),
    maxTenantCount: int4NonNeg.nullable().optional(),
    restrictToAssignedOrgs: z.boolean().optional(),
    stackable: z.boolean().optional(),
  })
  .strict();

export type CreateCouponInput = z.input<typeof createCouponSchema>;
export type UpdateCouponInput = z.input<typeof updateCouponSchema>;

export class CouponError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'CouponError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function toCouponRecord(row: PersistedCouponRow): CouponRecord {
  const discountType = row.discountType as CouponDiscountType;
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    discountType,
    discountValue: checkedNumber(row.discountValue, 'coupon.discountValue'),
    maxDiscountCapPaise:
      row.maxDiscountCapPaise === null
        ? null
        : checkedNumber(row.maxDiscountCapPaise, 'coupon.maxDiscountCapPaise'),
    minInvoiceSubtotalPaise: checkedNumber(
      row.minInvoiceSubtotalPaise,
      'coupon.minInvoiceSubtotalPaise'
    ),
    startsAt: row.startsAt,
    expiresAt: row.expiresAt,
    isActive: row.isActive,
    retiredAt: row.retiredAt,
    maxTotalRedemptions: row.maxTotalRedemptions,
    maxRedemptionsPerOrg: row.maxRedemptionsPerOrg,
    currentRedemptionsCount: row.currentRedemptionsCount,
    eligiblePlans: row.eligiblePlans,
    allowedBillingPeriods: row.allowedBillingPeriods as CouponBillingPeriod[],
    newCustomerEligible: row.newCustomerEligible,
    existingCustomerEligible: row.existingCustomerEligible,
    firstSubscriptionEligible: row.firstSubscriptionEligible,
    renewalEligible: row.renewalEligible,
    minBedCount: row.minBedCount,
    maxBedCount: row.maxBedCount,
    minTenantCount: row.minTenantCount,
    maxTenantCount: row.maxTenantCount,
    restrictToAssignedOrgs: row.restrictToAssignedOrgs,
    stackable: row.stackable,
  };
}

function toRedemptionRow(row: typeof schema.couponRedemptions.$inferSelect): CouponRedemptionRow {
  return {
    id: row.id,
    couponId: row.couponId,
    organizationId: row.organizationId,
    subscriptionId: row.subscriptionId,
    subscriptionInvoiceId: row.subscriptionInvoiceId,
    discountAppliedPaise: checkedNumber(row.discountAppliedPaise, 'discountAppliedPaise'),
    subtotalBeforeDiscountPaise: checkedNumber(
      row.subtotalBeforeDiscountPaise,
      'subtotalBeforeDiscountPaise'
    ),
    status: row.status as 'APPLIED' | 'REVERSED',
    idempotencyKey: row.idempotencyKey,
    redeemedByUserId: row.redeemedByUserId,
    redeemedAt: row.redeemedAt,
    reversedAt: row.reversedAt,
    reversalReason: row.reversalReason,
  };
}

export interface CouponTx {
  insertCoupon(values: typeof schema.coupons.$inferInsert): Promise<PersistedCouponRow>;
  findCouponById(couponId: number): Promise<PersistedCouponRow | null>;
  findCouponByCode(code: string): Promise<PersistedCouponRow | null>;
  lockCouponByIdForUpdate(couponId: number): Promise<PersistedCouponRow | null>;
  lockCouponByCodeForUpdate(code: string): Promise<PersistedCouponRow | null>;
  updateCoupon(
    couponId: number,
    patch: Partial<typeof schema.coupons.$inferInsert>
  ): Promise<PersistedCouponRow | null>;
  upsertOrganizationCouponAssignment(params: {
    organizationId: number;
    couponId: number;
    assignedByUserId: number;
  }): Promise<void>;
  deactivateOrganizationCouponAssignment(params: {
    organizationId: number;
    couponId: number;
    removedByUserId: number;
  }): Promise<boolean>;
  isOrganizationAssignedToCoupon(organizationId: number, couponId: number): Promise<boolean>;
  countOrganizationRedemptions(couponId: number, organizationId: number): Promise<number>;
  findRedemptionByIdempotencyKey(
    organizationId: number,
    idempotencyKey: string
  ): Promise<CouponRedemptionRow | null>;
  findAppliedRedemptionForInvoice(
    couponId: number,
    subscriptionInvoiceId: number
  ): Promise<CouponRedemptionRow | null>;
  findAppliedCouponCodesForInvoice(subscriptionInvoiceId: number): Promise<string[]>;
  incrementCouponRedemptionCount(
    couponId: number,
    maxTotalRedemptions: number | null
  ): Promise<boolean>;
  insertRedemption(
    values: typeof schema.couponRedemptions.$inferInsert
  ): Promise<CouponRedemptionRow>;
  listCoupons(filters?: { activeOnly?: boolean }): Promise<PersistedCouponRow[]>;
  listOrganizationRedemptions(organizationId: number): Promise<CouponRedemptionRow[]>;
  auditExecutor: AuditTxExecutor;
}

export interface CouponRepository {
  transaction<T>(fn: (tx: CouponTx) => Promise<T>): Promise<T>;
}

export function createDbCouponRepository(
  database: Pick<typeof db, 'transaction'> = db
): CouponRepository {
  return {
    transaction<T>(fn: (tx: CouponTx) => Promise<T>): Promise<T> {
      return database.transaction(async (tx) => {
        const couponTx: CouponTx = {
          async insertCoupon(values) {
            const [inserted] = await tx.insert(schema.coupons).values(values).returning();
            if (!inserted) throw new Error('Failed to insert coupon.');
            return inserted;
          },
          async findCouponById(couponId) {
            const [row] = await tx
              .select()
              .from(schema.coupons)
              .where(eq(schema.coupons.id, couponId))
              .limit(1);
            return row ?? null;
          },
          async findCouponByCode(code) {
            const [row] = await tx
              .select()
              .from(schema.coupons)
              .where(eq(schema.coupons.code, code))
              .limit(1);
            return row ?? null;
          },
          async lockCouponByIdForUpdate(couponId) {
            const [row] = await tx
              .select()
              .from(schema.coupons)
              .where(eq(schema.coupons.id, couponId))
              .for('update')
              .limit(1);
            return row ?? null;
          },
          async lockCouponByCodeForUpdate(code) {
            const [row] = await tx
              .select()
              .from(schema.coupons)
              .where(eq(schema.coupons.code, code))
              .for('update')
              .limit(1);
            return row ?? null;
          },
          async updateCoupon(couponId, patch) {
            const [updated] = await tx
              .update(schema.coupons)
              .set({ ...patch, updatedAt: new Date() })
              .where(eq(schema.coupons.id, couponId))
              .returning();
            return updated ?? null;
          },
          async upsertOrganizationCouponAssignment({ organizationId, couponId, assignedByUserId }) {
            await tx
              .insert(schema.organizationCouponAssignments)
              .values({
                organizationId,
                couponId,
                isActive: true,
                assignedByUserId,
                removedByUserId: null,
                removedAt: null,
              })
              .onConflictDoUpdate({
                target: [
                  schema.organizationCouponAssignments.organizationId,
                  schema.organizationCouponAssignments.couponId,
                ],
                set: {
                  isActive: true,
                  assignedByUserId,
                  removedByUserId: null,
                  removedAt: null,
                },
              });
          },
          async deactivateOrganizationCouponAssignment({
            organizationId,
            couponId,
            removedByUserId,
          }) {
            const updated = await tx
              .update(schema.organizationCouponAssignments)
              .set({
                isActive: false,
                removedByUserId,
                removedAt: new Date(),
              })
              .where(
                and(
                  eq(schema.organizationCouponAssignments.organizationId, organizationId),
                  eq(schema.organizationCouponAssignments.couponId, couponId),
                  eq(schema.organizationCouponAssignments.isActive, true)
                )
              )
              .returning({ id: schema.organizationCouponAssignments.id });
            return updated.length > 0;
          },
          async isOrganizationAssignedToCoupon(organizationId, couponId) {
            const [row] = await tx
              .select({ id: schema.organizationCouponAssignments.id })
              .from(schema.organizationCouponAssignments)
              .where(
                and(
                  eq(schema.organizationCouponAssignments.organizationId, organizationId),
                  eq(schema.organizationCouponAssignments.couponId, couponId),
                  eq(schema.organizationCouponAssignments.isActive, true)
                )
              )
              .limit(1);
            return Boolean(row);
          },
          async countOrganizationRedemptions(couponId, organizationId) {
            const [result] = await tx
              .select({ total: count() })
              .from(schema.couponRedemptions)
              .where(
                and(
                  eq(schema.couponRedemptions.couponId, couponId),
                  eq(schema.couponRedemptions.organizationId, organizationId),
                  eq(schema.couponRedemptions.status, 'APPLIED')
                )
              );
            return Number(result?.total ?? 0);
          },
          async findRedemptionByIdempotencyKey(organizationId, idempotencyKey) {
            const [row] = await tx
              .select()
              .from(schema.couponRedemptions)
              .where(
                and(
                  eq(schema.couponRedemptions.organizationId, organizationId),
                  eq(schema.couponRedemptions.idempotencyKey, idempotencyKey)
                )
              )
              .limit(1);
            return row ? toRedemptionRow(row) : null;
          },
          async findAppliedRedemptionForInvoice(couponId, subscriptionInvoiceId) {
            const [row] = await tx
              .select()
              .from(schema.couponRedemptions)
              .where(
                and(
                  eq(schema.couponRedemptions.couponId, couponId),
                  eq(schema.couponRedemptions.subscriptionInvoiceId, subscriptionInvoiceId),
                  eq(schema.couponRedemptions.status, 'APPLIED')
                )
              )
              .limit(1);
            return row ? toRedemptionRow(row) : null;
          },
          async findAppliedCouponCodesForInvoice(subscriptionInvoiceId) {
            const rows = await tx
              .select({ code: schema.coupons.code })
              .from(schema.couponRedemptions)
              .innerJoin(schema.coupons, eq(schema.coupons.id, schema.couponRedemptions.couponId))
              .where(
                and(
                  eq(schema.couponRedemptions.subscriptionInvoiceId, subscriptionInvoiceId),
                  eq(schema.couponRedemptions.status, 'APPLIED')
                )
              );
            return rows.map((r) => r.code);
          },
          async incrementCouponRedemptionCount(couponId, maxTotalRedemptions) {
            const condition =
              maxTotalRedemptions === null
                ? eq(schema.coupons.id, couponId)
                : and(
                    eq(schema.coupons.id, couponId),
                    lt(schema.coupons.currentRedemptionsCount, maxTotalRedemptions)
                  );
            const updated = await tx
              .update(schema.coupons)
              .set({
                currentRedemptionsCount: sql`${schema.coupons.currentRedemptionsCount} + 1`,
                updatedAt: new Date(),
              })
              .where(condition)
              .returning({ id: schema.coupons.id });
            return updated.length > 0;
          },
          async insertRedemption(values) {
            const [inserted] = await tx
              .insert(schema.couponRedemptions)
              .values(values)
              .returning();
            if (!inserted) throw new Error('Failed to insert coupon redemption.');
            return toRedemptionRow(inserted);
          },
          async listCoupons(filters) {
            if (filters?.activeOnly) {
              return tx
                .select()
                .from(schema.coupons)
                .where(
                  and(
                    eq(schema.coupons.isActive, true),
                    isNull(schema.coupons.retiredAt),
                    or(
                      isNull(schema.coupons.expiresAt),
                      sql`${schema.coupons.expiresAt} > now()`
                    )
                  )
                )
                .orderBy(desc(schema.coupons.createdAt));
            }
            return tx.select().from(schema.coupons).orderBy(desc(schema.coupons.createdAt));
          },
          async listOrganizationRedemptions(organizationId) {
            const rows = await tx
              .select()
              .from(schema.couponRedemptions)
              .where(eq(schema.couponRedemptions.organizationId, organizationId))
              .orderBy(desc(schema.couponRedemptions.redeemedAt));
            return rows.map(toRedemptionRow);
          },
          auditExecutor: tx,
        };
        return fn(couponTx);
      });
    },
  };
}

export async function createCoupon(
  params: { input: CreateCouponInput; actor: CouponActor; requestId?: string },
  repository: CouponRepository = createDbCouponRepository()
): Promise<CouponRecord> {
  const parsed = createCouponSchema.parse(params.input);
  const code = normalizeCouponCode(parsed.code);

  try {
    return await repository.transaction(async (tx) => {
      const inserted = await tx.insertCoupon({
        code,
        name: parsed.name,
        description: parsed.description,
        discountType: parsed.discountType,
        discountValue: BigInt(parsed.discountValue),
        maxDiscountCapPaise:
          parsed.maxDiscountCapPaise === null ? null : BigInt(parsed.maxDiscountCapPaise),
        minInvoiceSubtotalPaise: BigInt(parsed.minInvoiceSubtotalPaise),
        startsAt: parsed.startsAt,
        expiresAt: parsed.expiresAt,
        isActive: parsed.isActive,
        maxTotalRedemptions: parsed.maxTotalRedemptions,
        maxRedemptionsPerOrg: parsed.maxRedemptionsPerOrg,
        currentRedemptionsCount: 0,
        eligiblePlans: parsed.eligiblePlans.map((p) => p.toUpperCase()),
        allowedBillingPeriods: parsed.allowedBillingPeriods,
        newCustomerEligible: parsed.newCustomerEligible,
        existingCustomerEligible: parsed.existingCustomerEligible,
        firstSubscriptionEligible: parsed.firstSubscriptionEligible,
        renewalEligible: parsed.renewalEligible,
        minBedCount: parsed.minBedCount,
        maxBedCount: parsed.maxBedCount,
        minTenantCount: parsed.minTenantCount,
        maxTenantCount: parsed.maxTenantCount,
        restrictToAssignedOrgs: parsed.restrictToAssignedOrgs,
        stackable: parsed.stackable,
        createdByUserId: params.actor.id,
      });

      const record = toCouponRecord(inserted);
      await recordAuditTx(tx.auditExecutor, {
        organizationId: params.actor.organizationId,
        actorUserId: params.actor.id,
        actorName: params.actor.name,
        actorRole: params.actor.role,
        action: 'COUPON_CREATED',
        entityType: 'COUPON',
        entityId: inserted.id,
        metadata: {
          code: record.code,
          discountType: record.discountType,
          discountValue: record.discountValue,
          maxDiscountCapPaise: record.maxDiscountCapPaise,
          requestId: params.requestId ?? null,
        },
      });
      return record;
    });
  } catch (error) {
    if (isUniqueConstraintViolation(error)) {
      throw new CouponError(409, 'COUPON_CODE_EXISTS', `Coupon code ${code} already exists.`);
    }
    throw error;
  }
}

export async function updateCoupon(
  params: { couponId: number; input: UpdateCouponInput; actor: CouponActor; requestId?: string },
  repository: CouponRepository = createDbCouponRepository()
): Promise<CouponRecord> {
  const parsed = updateCouponSchema.parse(params.input);

  return repository.transaction(async (tx) => {
    const existing = await tx.lockCouponByIdForUpdate(params.couponId);
    if (!existing) {
      throw new CouponError(404, 'COUPON_NOT_FOUND', 'Coupon not found.');
    }
    if (existing.retiredAt !== null) {
      throw new CouponError(409, 'COUPON_RETIRED', 'Retired coupons cannot be modified.');
    }

    const patch: Partial<typeof schema.coupons.$inferInsert> = {};
    if (parsed.name !== undefined) patch.name = parsed.name;
    if (parsed.description !== undefined) patch.description = parsed.description;
    if (parsed.maxDiscountCapPaise !== undefined) {
      patch.maxDiscountCapPaise =
        parsed.maxDiscountCapPaise === null ? null : BigInt(parsed.maxDiscountCapPaise);
    }
    if (parsed.minInvoiceSubtotalPaise !== undefined) {
      patch.minInvoiceSubtotalPaise = BigInt(parsed.minInvoiceSubtotalPaise);
    }
    if (parsed.expiresAt !== undefined) {
      if (parsed.expiresAt !== null && parsed.expiresAt.getTime() <= existing.startsAt.getTime()) {
        throw new CouponError(400, 'INVALID_EXPIRY_DATE', 'expiresAt must be after startsAt.');
      }
      patch.expiresAt = parsed.expiresAt;
    }
    if (parsed.isActive !== undefined) patch.isActive = parsed.isActive;
    if (parsed.maxTotalRedemptions !== undefined) {
      patch.maxTotalRedemptions = parsed.maxTotalRedemptions;
    }
    if (parsed.maxRedemptionsPerOrg !== undefined) {
      patch.maxRedemptionsPerOrg = parsed.maxRedemptionsPerOrg;
    }
    if (parsed.eligiblePlans !== undefined) {
      patch.eligiblePlans = parsed.eligiblePlans.map((p) => p.toUpperCase());
    }
    if (parsed.allowedBillingPeriods !== undefined) {
      patch.allowedBillingPeriods = parsed.allowedBillingPeriods;
    }
    if (parsed.newCustomerEligible !== undefined) {
      patch.newCustomerEligible = parsed.newCustomerEligible;
    }
    if (parsed.existingCustomerEligible !== undefined) {
      patch.existingCustomerEligible = parsed.existingCustomerEligible;
    }
    if (parsed.firstSubscriptionEligible !== undefined) {
      patch.firstSubscriptionEligible = parsed.firstSubscriptionEligible;
    }
    if (parsed.renewalEligible !== undefined) patch.renewalEligible = parsed.renewalEligible;
    if (parsed.minBedCount !== undefined) patch.minBedCount = parsed.minBedCount;
    if (parsed.maxBedCount !== undefined) patch.maxBedCount = parsed.maxBedCount;
    if (parsed.minTenantCount !== undefined) patch.minTenantCount = parsed.minTenantCount;
    if (parsed.maxTenantCount !== undefined) patch.maxTenantCount = parsed.maxTenantCount;
    if (parsed.restrictToAssignedOrgs !== undefined) {
      patch.restrictToAssignedOrgs = parsed.restrictToAssignedOrgs;
    }
    if (parsed.stackable !== undefined) patch.stackable = parsed.stackable;

    const updated = await tx.updateCoupon(params.couponId, patch);
    if (!updated) {
      throw new CouponError(404, 'COUPON_NOT_FOUND', 'Coupon not found.');
    }

    const record = toCouponRecord(updated);
    await recordAuditTx(tx.auditExecutor, {
      organizationId: params.actor.organizationId,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: 'COUPON_UPDATED',
      entityType: 'COUPON',
      entityId: updated.id,
      metadata: {
        code: record.code,
        isActive: record.isActive,
        requestId: params.requestId ?? null,
      },
    });
    return record;
  });
}

export async function retireCoupon(
  params: { couponId: number; reason: string; actor: CouponActor; requestId?: string },
  repository: CouponRepository = createDbCouponRepository()
): Promise<CouponRecord> {
  const reason = params.reason.trim();
  if (!reason) {
    throw new CouponError(400, 'REASON_REQUIRED', 'Retirement reason is required.');
  }
  return repository.transaction(async (tx) => {
    const existing = await tx.lockCouponByIdForUpdate(params.couponId);
    if (!existing) {
      throw new CouponError(404, 'COUPON_NOT_FOUND', 'Coupon not found.');
    }
    if (existing.retiredAt !== null) {
      return toCouponRecord(existing);
    }

    const updated = await tx.updateCoupon(params.couponId, {
      isActive: false,
      retiredAt: new Date(),
      retiredByUserId: params.actor.id,
    });
    if (!updated) {
      throw new CouponError(404, 'COUPON_NOT_FOUND', 'Coupon not found.');
    }

    const record = toCouponRecord(updated);
    await recordAuditTx(tx.auditExecutor, {
      organizationId: params.actor.organizationId,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: 'COUPON_RETIRED',
      entityType: 'COUPON',
      entityId: updated.id,
      metadata: {
        code: record.code,
        reason,
        requestId: params.requestId ?? null,
      },
    });
    return record;
  });
}

export async function assignCouponToOrganization(
  params: { couponId: number; organizationId: number; actor: CouponActor; requestId?: string },
  repository: CouponRepository = createDbCouponRepository()
): Promise<void> {
  await repository.transaction(async (tx) => {
    const existing = await tx.findCouponById(params.couponId);
    if (!existing) {
      throw new CouponError(404, 'COUPON_NOT_FOUND', 'Coupon not found.');
    }
    if (existing.retiredAt !== null) {
      throw new CouponError(409, 'COUPON_RETIRED', 'Cannot assign a retired coupon.');
    }
    await tx.upsertOrganizationCouponAssignment({
      organizationId: params.organizationId,
      couponId: params.couponId,
      assignedByUserId: params.actor.id,
    });
    await recordAuditTx(tx.auditExecutor, {
      organizationId: params.organizationId,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: 'COUPON_ASSIGNED_TO_ORGANIZATION',
      entityType: 'COUPON',
      entityId: params.couponId,
      metadata: {
        code: existing.code,
        targetOrganizationId: params.organizationId,
        requestId: params.requestId ?? null,
      },
    });
  });
}

export async function removeCouponFromOrganization(
  params: { couponId: number; organizationId: number; actor: CouponActor; requestId?: string },
  repository: CouponRepository = createDbCouponRepository()
): Promise<void> {
  await repository.transaction(async (tx) => {
    const existing = await tx.findCouponById(params.couponId);
    if (!existing) {
      throw new CouponError(404, 'COUPON_NOT_FOUND', 'Coupon not found.');
    }
    await tx.deactivateOrganizationCouponAssignment({
      organizationId: params.organizationId,
      couponId: params.couponId,
      removedByUserId: params.actor.id,
    });
    await recordAuditTx(tx.auditExecutor, {
      organizationId: params.organizationId,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: 'COUPON_REMOVED_FROM_ORGANIZATION',
      entityType: 'COUPON',
      entityId: params.couponId,
      metadata: {
        code: existing.code,
        targetOrganizationId: params.organizationId,
        requestId: params.requestId ?? null,
      },
    });
  });
}

export async function previewCouponForOrganization(
  params: {
    code: string;
    context: Omit<CouponEvaluationContext, 'orgRedemptionCount' | 'isOrgAssigned'>;
    subscriptionInvoiceId?: number | null;
  },
  repository: CouponRepository = createDbCouponRepository()
): Promise<CouponEvaluationResult> {
  const normalizedCode = normalizeCouponCode(params.code);
  return repository.transaction(async (tx) => {
    const row = await tx.findCouponByCode(normalizedCode);
    if (!row) {
      return {
        eligible: false,
        couponId: 0,
        code: normalizedCode,
        reasonCode: 'COUPON_NOT_FOUND',
        reason: 'Invalid coupon code.',
        discountPaise: 0,
        finalSubtotalPaise: params.context.subtotalPaise,
        snapshot: null,
      };
    }

    const coupon = toCouponRecord(row);
    const [orgRedemptionCount, isOrgAssigned, invoiceCodes] = await Promise.all([
      tx.countOrganizationRedemptions(coupon.id, params.context.organizationId),
      tx.isOrganizationAssignedToCoupon(params.context.organizationId, coupon.id),
      params.subscriptionInvoiceId
        ? tx.findAppliedCouponCodesForInvoice(params.subscriptionInvoiceId)
        : Promise.resolve([]),
    ]);

    const alreadyApplied = Array.from(
      new Set([...(params.context.alreadyAppliedCouponCodes ?? []), ...invoiceCodes])
    );

    return evaluateCouponEligibility(coupon, {
      ...params.context,
      orgRedemptionCount,
      isOrgAssigned,
      alreadyAppliedCouponCodes: alreadyApplied,
    });
  });
}

export interface RedeemCouponTxParams {
  code: string;
  context: Omit<CouponEvaluationContext, 'orgRedemptionCount' | 'isOrgAssigned'>;
  subscriptionId?: number | null;
  subscriptionInvoiceId?: number | null;
  idempotencyKey: string;
  actor?: CouponActor | null;
  requestId?: string;
}

export interface RedeemCouponResult {
  redemption: CouponRedemptionRow;
  evaluation: CouponEvaluationResult;
  idempotentReplay: boolean;
}

export async function redeemCouponTx(
  tx: CouponTx,
  params: RedeemCouponTxParams
): Promise<RedeemCouponResult> {
  const idempotencyKey = params.idempotencyKey.trim();
  if (!idempotencyKey) {
    throw new CouponError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'idempotencyKey is required.');
  }
  const normalizedCode = normalizeCouponCode(params.code);

  const existingByKey = await tx.findRedemptionByIdempotencyKey(
    params.context.organizationId,
    idempotencyKey
  );
  if (existingByKey) {
    const existingCoupon = await tx.findCouponById(existingByKey.couponId);
    const code = existingCoupon?.code ?? normalizedCode;
    return {
      redemption: existingByKey,
      evaluation: {
        eligible: true,
        couponId: existingByKey.couponId,
        code,
        reasonCode: null,
        reason: 'Coupon already redeemed for this idempotency key.',
        discountPaise: existingByKey.discountAppliedPaise,
        finalSubtotalPaise: Math.max(
          0,
          existingByKey.subtotalBeforeDiscountPaise - existingByKey.discountAppliedPaise
        ),
        snapshot: existingCoupon
          ? {
              schemaVersion: 1,
              couponId: existingCoupon.id,
              code: existingCoupon.code,
              name: existingCoupon.name,
              discountType: existingCoupon.discountType as CouponDiscountType,
              discountValue: checkedNumber(existingCoupon.discountValue, 'discountValue'),
              maxDiscountCapPaise:
                existingCoupon.maxDiscountCapPaise === null
                  ? null
                  : checkedNumber(existingCoupon.maxDiscountCapPaise, 'maxDiscountCapPaise'),
              subtotalBeforeDiscountPaise: existingByKey.subtotalBeforeDiscountPaise,
              discountAppliedPaise: existingByKey.discountAppliedPaise,
              finalSubtotalPaise: Math.max(
                0,
                existingByKey.subtotalBeforeDiscountPaise - existingByKey.discountAppliedPaise
              ),
              stackable: existingCoupon.stackable,
            }
          : null,
      },
      idempotentReplay: true,
    };
  }

  const row = await tx.lockCouponByCodeForUpdate(normalizedCode);
  if (!row) {
    throw new CouponError(404, 'COUPON_NOT_FOUND', 'Invalid coupon code.');
  }

  if (params.subscriptionInvoiceId) {
    const duplicateForInvoice = await tx.findAppliedRedemptionForInvoice(
      row.id,
      params.subscriptionInvoiceId
    );
    if (duplicateForInvoice) {
      throw new CouponError(
        409,
        'COUPON_DUPLICATE_INVOICE_REDEMPTION',
        'This coupon has already been applied to the invoice.'
      );
    }
  }

  const coupon = toCouponRecord(row);
  const [orgRedemptionCount, isOrgAssigned, invoiceCodes] = await Promise.all([
    tx.countOrganizationRedemptions(coupon.id, params.context.organizationId),
    tx.isOrganizationAssignedToCoupon(params.context.organizationId, coupon.id),
    params.subscriptionInvoiceId
      ? tx.findAppliedCouponCodesForInvoice(params.subscriptionInvoiceId)
      : Promise.resolve([]),
  ]);

  const alreadyApplied = Array.from(
    new Set([...(params.context.alreadyAppliedCouponCodes ?? []), ...invoiceCodes])
  );

  const evaluation = evaluateCouponEligibility(coupon, {
    ...params.context,
    orgRedemptionCount,
    isOrgAssigned,
    alreadyAppliedCouponCodes: alreadyApplied,
  });

  if (!evaluation.eligible) {
    throw new CouponError(
      400,
      evaluation.reasonCode ?? 'COUPON_INELIGIBLE',
      evaluation.reason
    );
  }

  const incremented = await tx.incrementCouponRedemptionCount(
    coupon.id,
    coupon.maxTotalRedemptions
  );
  if (!incremented) {
    throw new CouponError(
      409,
      'COUPON_TOTAL_LIMIT_REACHED',
      'Coupon total redemption limit has been reached.'
    );
  }

  const redemption = await tx.insertRedemption({
    couponId: coupon.id,
    organizationId: params.context.organizationId,
    subscriptionId: params.subscriptionId ?? null,
    subscriptionInvoiceId: params.subscriptionInvoiceId ?? null,
    discountAppliedPaise: BigInt(evaluation.discountPaise),
    subtotalBeforeDiscountPaise: BigInt(params.context.subtotalPaise),
    status: 'APPLIED',
    idempotencyKey,
    redeemedByUserId: params.actor?.id ?? null,
  });

  await recordAuditTx(tx.auditExecutor, {
    organizationId: params.context.organizationId,
    actorUserId: params.actor?.id ?? null,
    actorName: params.actor?.name ?? 'System',
    actorRole: params.actor?.role ?? 'SYSTEM',
    action: 'COUPON_REDEEMED',
    entityType: 'COUPON_REDEMPTION',
    entityId: redemption.id,
    metadata: {
      couponId: coupon.id,
      code: coupon.code,
      subscriptionId: params.subscriptionId ?? null,
      subscriptionInvoiceId: params.subscriptionInvoiceId ?? null,
      discountAppliedPaise: evaluation.discountPaise,
      subtotalBeforeDiscountPaise: params.context.subtotalPaise,
      idempotencyKey,
      requestId: params.requestId ?? null,
    },
  });

  return {
    redemption,
    evaluation,
    idempotentReplay: false,
  };
}

export async function redeemCoupon(
  params: RedeemCouponTxParams,
  repository: CouponRepository = createDbCouponRepository()
): Promise<RedeemCouponResult> {
  return repository.transaction((tx) => redeemCouponTx(tx, params));
}

export async function listCoupons(
  filters?: { activeOnly?: boolean },
  repository: CouponRepository = createDbCouponRepository()
): Promise<CouponRecord[]> {
  return repository.transaction(async (tx) => {
    const rows = await tx.listCoupons(filters);
    return rows.map(toCouponRecord);
  });
}

export async function listOrganizationCouponRedemptions(
  organizationId: number,
  repository: CouponRepository = createDbCouponRepository()
): Promise<CouponRedemptionRow[]> {
  return repository.transaction((tx) => tx.listOrganizationRedemptions(organizationId));
}
