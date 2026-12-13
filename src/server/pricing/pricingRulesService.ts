import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import { recordAuditTx, type AuditTxExecutor } from '../audit.ts';
import { checkedNumber } from './annualDiscount.ts';
import {
  isUniqueConstraintViolation,
  PG_INT4_MAX,
  VERSION_ID_REGEX,
} from './pricingVersionDrafts.ts';
import {
  evaluateAffectedOrganizations,
  resolveApplicablePricingRule,
  validatePricingRule,
  type AffectedOrganizationImpact,
  type BillingPeriod,
  type IntroEligibilityUnit,
  type OrganizationAssignmentType,
  type OrganizationImpactInput,
  type OrganizationPricingAssignmentRecord,
  type PricingModel,
  type PricingResolutionContext,
  type PricingResolutionResult,
  type PricingRuleRecord,
  type PricingRuleScope,
  type PricingRuleStatus,
} from './rulesEngine.ts';
import type { PricingOffer } from './types.ts';
import { assertValidIsoDate } from './validation.ts';

export interface PricingRuleActor {
  id: number;
  organizationId: number;
  name: string;
  role: string;
}

const safeNonNegInt = z
  .number()
  .int()
  .min(0)
  .refine((v) => Number.isSafeInteger(v), 'Must be a non-negative safe integer.');
const int4NonNeg = z.number().int().min(0).max(PG_INT4_MAX);
const int4Pos = z.number().int().min(1).max(PG_INT4_MAX);

const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD.')
  .refine((value) => {
    try {
      assertValidIsoDate(value, 'date');
      return true;
    } catch {
      return false;
    }
  }, 'Date must be a valid YYYY-MM-DD date.');

export const createPricingRuleSchema = z
  .object({
    ruleId: z.string().trim().regex(VERSION_ID_REGEX, 'Invalid ruleId format.'),
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().max(1000).default(''),
    scope: z
      .enum([
        'GLOBAL_DEFAULT',
        'PLAN_SPECIFIC',
        'NEW_ORG',
        'EXISTING_ORG',
        'GLOBAL_PROMOTIONAL',
        'ORG_PROMOTIONAL',
        'ORG_OVERRIDE',
        'CUSTOM_NEGOTIATED',
      ])
      .default('GLOBAL_DEFAULT'),
    pricingModel: z
      .enum(['PER_BED_PLUS_PLATFORM', 'FLAT_RATE', 'TIERED', 'CUSTOM'])
      .default('PER_BED_PLUS_PLATFORM'),
    offer: z.enum(['LAUNCH', 'STANDARD']).nullable().default(null),
    planTier: z.enum(['FREE', 'STARTER', 'GROWTH', 'ENTERPRISE']).nullable().default(null),
    billingPeriod: z.enum(['MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM']).default('MONTHLY'),
    customBillingMonths: int4Pos.nullable().default(null),
    perBedChargePaise: safeNonNegInt,
    fixedPlatformChargePaise: safeNonNegInt,
    additionalPropertyChargePaise: safeNonNegInt.default(0),
    minimumMonthlyPaise: safeNonNegInt.default(0),
    annualDiscountBasisPoints: z.number().int().min(0).max(10_000).default(0),
    gstRateBasisPoints: z.number().int().min(0).max(10_000).default(0),
    gstEnabled: z.boolean().default(false),
    minBedCount: int4NonNeg.nullable().default(null),
    maxBedCount: int4NonNeg.nullable().default(null),
    minTenantCount: int4NonNeg.nullable().default(null),
    maxTenantCount: int4NonNeg.nullable().default(null),
    introEligibilityUnit: z.enum(['NONE', 'ORGANIZATIONS', 'BEDS', 'TENANTS']).default('NONE'),
    introEligibilityThreshold: int4NonNeg.nullable().default(null),
    firstYearEligible: z.boolean().default(true),
    renewalEligible: z.boolean().default(true),
    introductoryEligible: z.boolean().default(false),
    commercialRuleConfirmed: z.boolean().default(false),
    priority: z.number().int().min(-10000).max(10000).default(100),
    effectiveFrom: isoDateSchema,
    effectiveTo: isoDateSchema.nullable().default(null),
    replacesRuleId: z.string().trim().min(1).nullable().default(null),
  })
  .strict();

export const updatePricingRuleDraftSchema = z
  .object({
    revision: int4Pos,
    name: z.string().trim().min(1).max(160).optional(),
    description: z.string().trim().max(1000).optional(),
    scope: z
      .enum([
        'GLOBAL_DEFAULT',
        'PLAN_SPECIFIC',
        'NEW_ORG',
        'EXISTING_ORG',
        'GLOBAL_PROMOTIONAL',
        'ORG_PROMOTIONAL',
        'ORG_OVERRIDE',
        'CUSTOM_NEGOTIATED',
      ])
      .optional(),
    pricingModel: z
      .enum(['PER_BED_PLUS_PLATFORM', 'FLAT_RATE', 'TIERED', 'CUSTOM'])
      .optional(),
    offer: z.enum(['LAUNCH', 'STANDARD']).nullable().optional(),
    planTier: z.enum(['FREE', 'STARTER', 'GROWTH', 'ENTERPRISE']).nullable().optional(),
    billingPeriod: z.enum(['MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM']).optional(),
    customBillingMonths: int4Pos.nullable().optional(),
    perBedChargePaise: safeNonNegInt.optional(),
    fixedPlatformChargePaise: safeNonNegInt.optional(),
    additionalPropertyChargePaise: safeNonNegInt.optional(),
    minimumMonthlyPaise: safeNonNegInt.optional(),
    annualDiscountBasisPoints: z.number().int().min(0).max(10_000).optional(),
    gstRateBasisPoints: z.number().int().min(0).max(10_000).optional(),
    gstEnabled: z.boolean().optional(),
    minBedCount: int4NonNeg.nullable().optional(),
    maxBedCount: int4NonNeg.nullable().optional(),
    minTenantCount: int4NonNeg.nullable().optional(),
    maxTenantCount: int4NonNeg.nullable().optional(),
    introEligibilityUnit: z.enum(['NONE', 'ORGANIZATIONS', 'BEDS', 'TENANTS']).optional(),
    introEligibilityThreshold: int4NonNeg.nullable().optional(),
    firstYearEligible: z.boolean().optional(),
    renewalEligible: z.boolean().optional(),
    introductoryEligible: z.boolean().optional(),
    commercialRuleConfirmed: z.boolean().optional(),
    priority: z.number().int().min(-10000).max(10000).optional(),
    effectiveFrom: isoDateSchema.optional(),
    effectiveTo: isoDateSchema.nullable().optional(),
  })
  .strict();

export const assignPricingRuleSchema = z
  .object({
    organizationId: int4Pos,
    ruleId: z.string().trim().regex(VERSION_ID_REGEX),
    assignmentType: z
      .enum(['ORG_OVERRIDE', 'CUSTOM_NEGOTIATED', 'ORG_PROMOTIONAL'])
      .default('ORG_OVERRIDE'),
    customPerBedPaise: safeNonNegInt.nullable().default(null),
    customFixedPlatformPaise: safeNonNegInt.nullable().default(null),
    customMinimumMonthlyPaise: safeNonNegInt.nullable().default(null),
    effectiveFrom: z.coerce.date().optional(),
    effectiveTo: z.coerce.date().nullable().default(null),
    priceLockUntil: z.coerce.date().nullable().default(null),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

export type CreatePricingRuleInput = z.input<typeof createPricingRuleSchema>;
export type UpdatePricingRuleDraftInput = z.input<typeof updatePricingRuleDraftSchema>;
export type AssignPricingRuleInput = z.input<typeof assignPricingRuleSchema>;

export class PricingRuleError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'PricingRuleError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export type PersistedPricingRuleRow = typeof schema.pricingRules.$inferSelect;
export type PersistedOrgAssignmentRow = typeof schema.organizationPricingAssignments.$inferSelect;

export function toPricingRuleRecord(row: PersistedPricingRuleRow): PricingRuleRecord {
  return {
    ruleId: row.ruleId,
    name: row.name,
    description: row.description,
    scope: row.scope as PricingRuleScope,
    pricingModel: row.pricingModel as PricingModel,
    offer: (row.offer as PricingOffer | null) ?? null,
    planTier: row.planTier,
    billingPeriod: row.billingPeriod as BillingPeriod,
    customBillingMonths: row.customBillingMonths,
    perBedChargePaise: checkedNumber(row.perBedChargePaise, 'perBedChargePaise'),
    fixedPlatformChargePaise: checkedNumber(
      row.fixedPlatformChargePaise,
      'fixedPlatformChargePaise'
    ),
    additionalPropertyChargePaise: checkedNumber(
      row.additionalPropertyChargePaise,
      'additionalPropertyChargePaise'
    ),
    minimumMonthlyPaise: checkedNumber(row.minimumMonthlyPaise, 'minimumMonthlyPaise'),
    annualDiscountBasisPoints: row.annualDiscountBasisPoints,
    gstRateBasisPoints: row.gstRateBasisPoints,
    gstEnabled: row.gstEnabled,
    minBedCount: row.minBedCount,
    maxBedCount: row.maxBedCount,
    minTenantCount: row.minTenantCount,
    maxTenantCount: row.maxTenantCount,
    introEligibilityUnit: row.introEligibilityUnit as IntroEligibilityUnit,
    introEligibilityThreshold: row.introEligibilityThreshold,
    firstYearEligible: row.firstYearEligible,
    renewalEligible: row.renewalEligible,
    introductoryEligible: row.introductoryEligible,
    commercialRuleConfirmed: row.commercialRuleConfirmed,
    priority: row.priority,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    status: row.status as PricingRuleStatus,
    revision: row.revision,
    replacesRuleId: row.replacesRuleId,
  };
}

export function toOrgPricingAssignmentRecord(
  row: PersistedOrgAssignmentRow
): OrganizationPricingAssignmentRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    ruleId: row.ruleId,
    assignmentType: row.assignmentType as OrganizationAssignmentType,
    customPerBedPaise:
      row.customPerBedPaise === null
        ? null
        : checkedNumber(row.customPerBedPaise, 'customPerBedPaise'),
    customFixedPlatformPaise:
      row.customFixedPlatformPaise === null
        ? null
        : checkedNumber(row.customFixedPlatformPaise, 'customFixedPlatformPaise'),
    customMinimumMonthlyPaise:
      row.customMinimumMonthlyPaise === null
        ? null
        : checkedNumber(row.customMinimumMonthlyPaise, 'customMinimumMonthlyPaise'),
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    priceLockUntil: row.priceLockUntil,
    isActive: row.isActive,
    reason: row.reason,
  };
}

export interface PricingRulesTx {
  insertRule(values: typeof schema.pricingRules.$inferInsert): Promise<PersistedPricingRuleRow>;
  lockRuleById(ruleId: string): Promise<PersistedPricingRuleRow | null>;
  conditionalUpdateRule(params: {
    ruleId: string;
    expectedStatus: PricingRuleStatus;
    expectedRevision: number;
    patch: Partial<typeof schema.pricingRules.$inferInsert>;
  }): Promise<PersistedPricingRuleRow | null>;
  listRules(filters?: { status?: PricingRuleStatus }): Promise<PersistedPricingRuleRow[]>;
  listOrgAssignments(organizationId: number): Promise<PersistedOrgAssignmentRow[]>;
  listAllActiveAssignments(): Promise<PersistedOrgAssignmentRow[]>;
  deactivateOrgAssignments(params: {
    organizationId: number;
    ruleId?: string;
    revokedByUserId: number;
  }): Promise<number>;
  insertOrgAssignment(
    values: typeof schema.organizationPricingAssignments.$inferInsert
  ): Promise<PersistedOrgAssignmentRow>;
  auditExecutor: AuditTxExecutor;
}

export interface PricingRulesRepository {
  transaction<T>(fn: (tx: PricingRulesTx) => Promise<T>): Promise<T>;
}

export function createDbPricingRulesRepository(
  database: Pick<typeof db, 'transaction'> = db
): PricingRulesRepository {
  return {
    transaction<T>(fn: (tx: PricingRulesTx) => Promise<T>): Promise<T> {
      return database.transaction(async (tx) => {
        const rulesTx: PricingRulesTx = {
          async insertRule(values) {
            const [inserted] = await tx.insert(schema.pricingRules).values(values).returning();
            if (!inserted) throw new Error('Failed to insert pricing rule.');
            return inserted;
          },
          async lockRuleById(ruleId) {
            const [row] = await tx
              .select()
              .from(schema.pricingRules)
              .where(eq(schema.pricingRules.ruleId, ruleId))
              .for('update')
              .limit(1);
            return row ?? null;
          },
          async conditionalUpdateRule({ ruleId, expectedStatus, expectedRevision, patch }) {
            const [updated] = await tx
              .update(schema.pricingRules)
              .set({ ...patch, updatedAt: new Date() })
              .where(
                and(
                  eq(schema.pricingRules.ruleId, ruleId),
                  eq(schema.pricingRules.status, expectedStatus),
                  eq(schema.pricingRules.revision, expectedRevision)
                )
              )
              .returning();
            return updated ?? null;
          },
          async listRules(filters) {
            if (filters?.status) {
              return tx
                .select()
                .from(schema.pricingRules)
                .where(eq(schema.pricingRules.status, filters.status))
                .orderBy(desc(schema.pricingRules.priority), desc(schema.pricingRules.effectiveFrom));
            }
            return tx
              .select()
              .from(schema.pricingRules)
              .orderBy(desc(schema.pricingRules.createdAt));
          },
          async listOrgAssignments(organizationId) {
            return tx
              .select()
              .from(schema.organizationPricingAssignments)
              .where(eq(schema.organizationPricingAssignments.organizationId, organizationId))
              .orderBy(desc(schema.organizationPricingAssignments.createdAt));
          },
          async listAllActiveAssignments() {
            return tx
              .select()
              .from(schema.organizationPricingAssignments)
              .where(eq(schema.organizationPricingAssignments.isActive, true));
          },
          async deactivateOrgAssignments({ organizationId, ruleId, revokedByUserId }) {
            const condition = ruleId
              ? and(
                  eq(schema.organizationPricingAssignments.organizationId, organizationId),
                  eq(schema.organizationPricingAssignments.ruleId, ruleId),
                  eq(schema.organizationPricingAssignments.isActive, true)
                )
              : and(
                  eq(schema.organizationPricingAssignments.organizationId, organizationId),
                  eq(schema.organizationPricingAssignments.isActive, true)
                );
            const updated = await tx
              .update(schema.organizationPricingAssignments)
              .set({
                isActive: false,
                revokedByUserId,
                revokedAt: new Date(),
              })
              .where(condition)
              .returning({ id: schema.organizationPricingAssignments.id });
            return updated.length;
          },
          async insertOrgAssignment(values) {
            const [inserted] = await tx
              .insert(schema.organizationPricingAssignments)
              .values(values)
              .returning();
            if (!inserted) throw new Error('Failed to insert organization pricing assignment.');
            return inserted;
          },
          auditExecutor: tx,
        };
        return fn(rulesTx);
      });
    },
  };
}

export async function createPricingRuleDraft(
  params: { input: CreatePricingRuleInput; actor: PricingRuleActor; requestId?: string },
  repository: PricingRulesRepository = createDbPricingRulesRepository()
): Promise<PricingRuleRecord> {
  const parsed = createPricingRuleSchema.parse(params.input);
  const candidateRecord: PricingRuleRecord = {
    ruleId: parsed.ruleId,
    name: parsed.name,
    description: parsed.description,
    scope: parsed.scope,
    pricingModel: parsed.pricingModel,
    offer: parsed.offer,
    planTier: parsed.planTier,
    billingPeriod: parsed.billingPeriod,
    customBillingMonths: parsed.customBillingMonths,
    perBedChargePaise: parsed.perBedChargePaise,
    fixedPlatformChargePaise: parsed.fixedPlatformChargePaise,
    additionalPropertyChargePaise: parsed.additionalPropertyChargePaise,
    minimumMonthlyPaise: parsed.minimumMonthlyPaise,
    annualDiscountBasisPoints: parsed.annualDiscountBasisPoints,
    gstRateBasisPoints: parsed.gstRateBasisPoints,
    gstEnabled: parsed.gstEnabled,
    minBedCount: parsed.minBedCount,
    maxBedCount: parsed.maxBedCount,
    minTenantCount: parsed.minTenantCount,
    maxTenantCount: parsed.maxTenantCount,
    introEligibilityUnit: parsed.introEligibilityUnit,
    introEligibilityThreshold: parsed.introEligibilityThreshold,
    firstYearEligible: parsed.firstYearEligible,
    renewalEligible: parsed.renewalEligible,
    introductoryEligible: parsed.introductoryEligible,
    commercialRuleConfirmed: parsed.commercialRuleConfirmed,
    priority: parsed.priority,
    effectiveFrom: parsed.effectiveFrom,
    effectiveTo: parsed.effectiveTo,
    status: 'DRAFT',
    revision: 1,
    replacesRuleId: parsed.replacesRuleId,
  };
  validatePricingRule(candidateRecord);

  try {
    return await repository.transaction(async (tx) => {
      const inserted = await tx.insertRule({
        ruleId: parsed.ruleId,
        name: parsed.name,
        description: parsed.description,
        scope: parsed.scope,
        pricingModel: parsed.pricingModel,
        offer: parsed.offer,
        planTier: parsed.planTier,
        billingPeriod: parsed.billingPeriod,
        customBillingMonths: parsed.customBillingMonths,
        perBedChargePaise: BigInt(parsed.perBedChargePaise),
        fixedPlatformChargePaise: BigInt(parsed.fixedPlatformChargePaise),
        additionalPropertyChargePaise: BigInt(parsed.additionalPropertyChargePaise),
        minimumMonthlyPaise: BigInt(parsed.minimumMonthlyPaise),
        annualDiscountBasisPoints: parsed.annualDiscountBasisPoints,
        gstRateBasisPoints: parsed.gstRateBasisPoints,
        gstEnabled: parsed.gstEnabled,
        minBedCount: parsed.minBedCount,
        maxBedCount: parsed.maxBedCount,
        minTenantCount: parsed.minTenantCount,
        maxTenantCount: parsed.maxTenantCount,
        introEligibilityUnit: parsed.introEligibilityUnit,
        introEligibilityThreshold: parsed.introEligibilityThreshold,
        firstYearEligible: parsed.firstYearEligible,
        renewalEligible: parsed.renewalEligible,
        introductoryEligible: parsed.introductoryEligible,
        commercialRuleConfirmed: parsed.commercialRuleConfirmed,
        priority: parsed.priority,
        effectiveFrom: parsed.effectiveFrom,
        effectiveTo: parsed.effectiveTo,
        status: 'DRAFT',
        revision: 1,
        replacesRuleId: parsed.replacesRuleId,
        createdByUserId: params.actor.id,
      });

      const record = toPricingRuleRecord(inserted);
      await recordAuditTx(tx.auditExecutor, {
        organizationId: params.actor.organizationId,
        actorUserId: params.actor.id,
        actorName: params.actor.name,
        actorRole: params.actor.role,
        action: 'PRICING_RULE_DRAFT_CREATED',
        entityType: 'PRICING_RULE',
        entityId: record.ruleId,
        metadata: {
          revision: record.revision,
          scope: record.scope,
          commercialRuleConfirmed: record.commercialRuleConfirmed,
          requestId: params.requestId ?? null,
        },
      });
      return record;
    });
  } catch (error) {
    if (isUniqueConstraintViolation(error)) {
      throw new PricingRuleError(
        409,
        'PRICING_RULE_EXISTS',
        `Pricing rule ${parsed.ruleId} already exists.`
      );
    }
    throw error;
  }
}

export async function updatePricingRuleDraft(
  params: {
    ruleId: string;
    input: UpdatePricingRuleDraftInput;
    actor: PricingRuleActor;
    requestId?: string;
  },
  repository: PricingRulesRepository = createDbPricingRulesRepository()
): Promise<PricingRuleRecord> {
  const parsed = updatePricingRuleDraftSchema.parse(params.input);

  return repository.transaction(async (tx) => {
    const existing = await tx.lockRuleById(params.ruleId);
    if (!existing) {
      throw new PricingRuleError(404, 'PRICING_RULE_NOT_FOUND', 'Pricing rule not found.');
    }
    if (existing.status !== 'DRAFT') {
      throw new PricingRuleError(
        409,
        'PRICING_RULE_NOT_EDITABLE',
        `Only DRAFT pricing rules can be edited (current status: ${existing.status}).`
      );
    }
    if (existing.revision !== parsed.revision) {
      throw new PricingRuleError(
        409,
        'STALE_PRICING_RULE_REVISION',
        'Pricing rule was modified by another administrator. Reload before saving.'
      );
    }

    const current = toPricingRuleRecord(existing);
    const merged: PricingRuleRecord = {
      ...current,
      name: parsed.name ?? current.name,
      description: parsed.description ?? current.description,
      scope: parsed.scope ?? current.scope,
      pricingModel: parsed.pricingModel ?? current.pricingModel,
      offer: parsed.offer !== undefined ? parsed.offer : current.offer,
      planTier: parsed.planTier !== undefined ? parsed.planTier : current.planTier,
      billingPeriod: parsed.billingPeriod ?? current.billingPeriod,
      customBillingMonths:
        parsed.customBillingMonths !== undefined
          ? parsed.customBillingMonths
          : current.customBillingMonths,
      perBedChargePaise: parsed.perBedChargePaise ?? current.perBedChargePaise,
      fixedPlatformChargePaise:
        parsed.fixedPlatformChargePaise ?? current.fixedPlatformChargePaise,
      additionalPropertyChargePaise:
        parsed.additionalPropertyChargePaise ?? current.additionalPropertyChargePaise,
      minimumMonthlyPaise: parsed.minimumMonthlyPaise ?? current.minimumMonthlyPaise,
      annualDiscountBasisPoints:
        parsed.annualDiscountBasisPoints ?? current.annualDiscountBasisPoints,
      gstRateBasisPoints: parsed.gstRateBasisPoints ?? current.gstRateBasisPoints,
      gstEnabled: parsed.gstEnabled ?? current.gstEnabled,
      minBedCount: parsed.minBedCount !== undefined ? parsed.minBedCount : current.minBedCount,
      maxBedCount: parsed.maxBedCount !== undefined ? parsed.maxBedCount : current.maxBedCount,
      minTenantCount:
        parsed.minTenantCount !== undefined ? parsed.minTenantCount : current.minTenantCount,
      maxTenantCount:
        parsed.maxTenantCount !== undefined ? parsed.maxTenantCount : current.maxTenantCount,
      introEligibilityUnit: parsed.introEligibilityUnit ?? current.introEligibilityUnit,
      introEligibilityThreshold:
        parsed.introEligibilityThreshold !== undefined
          ? parsed.introEligibilityThreshold
          : current.introEligibilityThreshold,
      firstYearEligible: parsed.firstYearEligible ?? current.firstYearEligible,
      renewalEligible: parsed.renewalEligible ?? current.renewalEligible,
      introductoryEligible: parsed.introductoryEligible ?? current.introductoryEligible,
      commercialRuleConfirmed: parsed.commercialRuleConfirmed ?? current.commercialRuleConfirmed,
      priority: parsed.priority ?? current.priority,
      effectiveFrom: parsed.effectiveFrom ?? current.effectiveFrom,
      effectiveTo: parsed.effectiveTo !== undefined ? parsed.effectiveTo : current.effectiveTo,
      revision: current.revision + 1,
    };
    validatePricingRule(merged);

    const updated = await tx.conditionalUpdateRule({
      ruleId: params.ruleId,
      expectedStatus: 'DRAFT',
      expectedRevision: parsed.revision,
      patch: {
        name: merged.name,
        description: merged.description,
        scope: merged.scope,
        pricingModel: merged.pricingModel,
        offer: merged.offer,
        planTier: merged.planTier,
        billingPeriod: merged.billingPeriod,
        customBillingMonths: merged.customBillingMonths,
        perBedChargePaise: BigInt(merged.perBedChargePaise),
        fixedPlatformChargePaise: BigInt(merged.fixedPlatformChargePaise),
        additionalPropertyChargePaise: BigInt(merged.additionalPropertyChargePaise),
        minimumMonthlyPaise: BigInt(merged.minimumMonthlyPaise),
        annualDiscountBasisPoints: merged.annualDiscountBasisPoints,
        gstRateBasisPoints: merged.gstRateBasisPoints,
        gstEnabled: merged.gstEnabled,
        minBedCount: merged.minBedCount,
        maxBedCount: merged.maxBedCount,
        minTenantCount: merged.minTenantCount,
        maxTenantCount: merged.maxTenantCount,
        introEligibilityUnit: merged.introEligibilityUnit,
        introEligibilityThreshold: merged.introEligibilityThreshold,
        firstYearEligible: merged.firstYearEligible,
        renewalEligible: merged.renewalEligible,
        introductoryEligible: merged.introductoryEligible,
        commercialRuleConfirmed: merged.commercialRuleConfirmed,
        priority: merged.priority,
        effectiveFrom: merged.effectiveFrom,
        effectiveTo: merged.effectiveTo,
        revision: merged.revision,
      },
    });
    if (!updated) {
      throw new PricingRuleError(
        409,
        'STALE_PRICING_RULE_REVISION',
        'Concurrent edit detected; reload pricing rule.'
      );
    }

    const record = toPricingRuleRecord(updated);
    await recordAuditTx(tx.auditExecutor, {
      organizationId: params.actor.organizationId,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: 'PRICING_RULE_DRAFT_UPDATED',
      entityType: 'PRICING_RULE',
      entityId: record.ruleId,
      metadata: {
        previousRevision: parsed.revision,
        revision: record.revision,
        requestId: params.requestId ?? null,
      },
    });
    return record;
  });
}

export async function publishPricingRule(
  params: {
    ruleId: string;
    expectedRevision: number;
    actor: PricingRuleActor;
    challengeId?: string;
    requestId?: string;
  },
  repository: PricingRulesRepository = createDbPricingRulesRepository()
): Promise<PricingRuleRecord> {
  return repository.transaction(async (tx) => {
    const existing = await tx.lockRuleById(params.ruleId);
    if (!existing) {
      throw new PricingRuleError(404, 'PRICING_RULE_NOT_FOUND', 'Pricing rule not found.');
    }
    if (existing.status !== 'DRAFT') {
      throw new PricingRuleError(
        409,
        'INVALID_RULE_TRANSITION',
        `Only DRAFT rules can be published (current status: ${existing.status}).`
      );
    }
    if (existing.revision !== params.expectedRevision) {
      throw new PricingRuleError(
        409,
        'STALE_PRICING_RULE_REVISION',
        'Pricing rule revision changed before publication.'
      );
    }
    if (!existing.commercialRuleConfirmed) {
      throw new PricingRuleError(
        409,
        'COMMERCIAL_RULE_CONFIRMATION_REQUIRED',
        'Commercial pricing must be explicitly confirmed before publication.'
      );
    }

    const updated = await tx.conditionalUpdateRule({
      ruleId: params.ruleId,
      expectedStatus: 'DRAFT',
      expectedRevision: params.expectedRevision,
      patch: {
        status: 'PUBLISHED',
        revision: existing.revision + 1,
        publishedByUserId: params.actor.id,
        publishedAt: new Date(),
      },
    });
    if (!updated) {
      throw new PricingRuleError(
        409,
        'STALE_PRICING_RULE_REVISION',
        'Failed to publish pricing rule due to concurrent update.'
      );
    }

    const record = toPricingRuleRecord(updated);
    await recordAuditTx(tx.auditExecutor, {
      organizationId: params.actor.organizationId,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: 'PRICING_RULE_PUBLISHED',
      entityType: 'PRICING_RULE',
      entityId: record.ruleId,
      metadata: {
        revision: record.revision,
        challengeId: params.challengeId ?? null,
        requestId: params.requestId ?? null,
      },
    });
    return record;
  });
}

export async function retirePricingRule(
  params: {
    ruleId: string;
    expectedRevision: number;
    reason: string;
    actor: PricingRuleActor;
    requestId?: string;
  },
  repository: PricingRulesRepository = createDbPricingRulesRepository()
): Promise<PricingRuleRecord> {
  const reason = params.reason.trim();
  if (!reason) {
    throw new PricingRuleError(400, 'REASON_REQUIRED', 'Retirement reason is required.');
  }

  return repository.transaction(async (tx) => {
    const existing = await tx.lockRuleById(params.ruleId);
    if (!existing) {
      throw new PricingRuleError(404, 'PRICING_RULE_NOT_FOUND', 'Pricing rule not found.');
    }
    if (existing.status !== 'PUBLISHED') {
      throw new PricingRuleError(
        409,
        'INVALID_RULE_TRANSITION',
        `Only PUBLISHED rules can be retired (current status: ${existing.status}).`
      );
    }
    if (existing.revision !== params.expectedRevision) {
      throw new PricingRuleError(
        409,
        'STALE_PRICING_RULE_REVISION',
        'Pricing rule revision changed before retirement.'
      );
    }

    const updated = await tx.conditionalUpdateRule({
      ruleId: params.ruleId,
      expectedStatus: 'PUBLISHED',
      expectedRevision: params.expectedRevision,
      patch: {
        status: 'RETIRED',
        revision: existing.revision + 1,
        retiredByUserId: params.actor.id,
        retiredAt: new Date(),
      },
    });
    if (!updated) {
      throw new PricingRuleError(
        409,
        'STALE_PRICING_RULE_REVISION',
        'Failed to retire pricing rule due to concurrent update.'
      );
    }

    const record = toPricingRuleRecord(updated);
    await recordAuditTx(tx.auditExecutor, {
      organizationId: params.actor.organizationId,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: 'PRICING_RULE_RETIRED',
      entityType: 'PRICING_RULE',
      entityId: record.ruleId,
      metadata: {
        revision: record.revision,
        reason,
        requestId: params.requestId ?? null,
      },
    });
    return record;
  });
}

export async function assignPricingRuleToOrganization(
  params: { input: AssignPricingRuleInput; actor: PricingRuleActor; requestId?: string },
  repository: PricingRulesRepository = createDbPricingRulesRepository()
): Promise<OrganizationPricingAssignmentRecord> {
  const parsed = assignPricingRuleSchema.parse(params.input);

  return repository.transaction(async (tx) => {
    const rule = await tx.lockRuleById(parsed.ruleId);
    if (!rule) {
      throw new PricingRuleError(404, 'PRICING_RULE_NOT_FOUND', 'Pricing rule not found.');
    }
    if (rule.status !== 'PUBLISHED') {
      throw new PricingRuleError(
        409,
        'PRICING_RULE_NOT_PUBLISHED',
        'Only PUBLISHED pricing rules can be assigned to an organization.'
      );
    }

    const effectiveFrom = parsed.effectiveFrom ?? new Date();
    if (parsed.effectiveTo && parsed.effectiveTo.getTime() <= effectiveFrom.getTime()) {
      throw new PricingRuleError(
        400,
        'INVALID_ASSIGNMENT_WINDOW',
        'effectiveTo must be after effectiveFrom.'
      );
    }

    await tx.deactivateOrgAssignments({
      organizationId: parsed.organizationId,
      revokedByUserId: params.actor.id,
    });

    const inserted = await tx.insertOrgAssignment({
      organizationId: parsed.organizationId,
      ruleId: parsed.ruleId,
      assignmentType: parsed.assignmentType,
      customPerBedPaise:
        parsed.customPerBedPaise === null ? null : BigInt(parsed.customPerBedPaise),
      customFixedPlatformPaise:
        parsed.customFixedPlatformPaise === null
          ? null
          : BigInt(parsed.customFixedPlatformPaise),
      customMinimumMonthlyPaise:
        parsed.customMinimumMonthlyPaise === null
          ? null
          : BigInt(parsed.customMinimumMonthlyPaise),
      effectiveFrom,
      effectiveTo: parsed.effectiveTo,
      priceLockUntil: parsed.priceLockUntil,
      isActive: true,
      reason: parsed.reason,
      assignedByUserId: params.actor.id,
    });

    const record = toOrgPricingAssignmentRecord(inserted);
    await recordAuditTx(tx.auditExecutor, {
      organizationId: parsed.organizationId,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: 'PRICING_RULE_ASSIGNED_TO_ORGANIZATION',
      entityType: 'ORGANIZATION_PRICING_ASSIGNMENT',
      entityId: record.id,
      metadata: {
        targetOrganizationId: parsed.organizationId,
        ruleId: record.ruleId,
        assignmentType: record.assignmentType,
        reason: record.reason,
        requestId: params.requestId ?? null,
      },
    });
    return record;
  });
}

export async function revokeOrganizationPricingAssignment(
  params: {
    organizationId: number;
    ruleId?: string;
    reason: string;
    actor: PricingRuleActor;
    requestId?: string;
  },
  repository: PricingRulesRepository = createDbPricingRulesRepository()
): Promise<number> {
  const reason = params.reason.trim();
  if (!reason) {
    throw new PricingRuleError(400, 'REASON_REQUIRED', 'Revocation reason is required.');
  }

  return repository.transaction(async (tx) => {
    const count = await tx.deactivateOrgAssignments({
      organizationId: params.organizationId,
      ruleId: params.ruleId,
      revokedByUserId: params.actor.id,
    });

    await recordAuditTx(tx.auditExecutor, {
      organizationId: params.organizationId,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: 'PRICING_RULE_ASSIGNMENT_REVOKED',
      entityType: 'ORGANIZATION_PRICING_ASSIGNMENT',
      entityId: params.organizationId,
      metadata: {
        ruleId: params.ruleId ?? null,
        deactivatedCount: count,
        reason,
        requestId: params.requestId ?? null,
      },
    });
    return count;
  });
}

export async function resolveOrganizationPricingFromDb(
  context: PricingResolutionContext,
  repository: PricingRulesRepository = createDbPricingRulesRepository()
): Promise<PricingResolutionResult> {
  return repository.transaction(async (tx) => {
    const [ruleRows, assignmentRows] = await Promise.all([
      tx.listRules({ status: 'PUBLISHED' }),
      tx.listOrgAssignments(context.organizationId),
    ]);
    return resolveApplicablePricingRule(
      ruleRows.map(toPricingRuleRecord),
      assignmentRows.map(toOrgPricingAssignmentRecord),
      context
    );
  });
}

export async function listPricingRules(
  filters?: { status?: PricingRuleStatus },
  repository: PricingRulesRepository = createDbPricingRulesRepository()
): Promise<PricingRuleRecord[]> {
  return repository.transaction(async (tx) => {
    const rows = await tx.listRules(filters);
    return rows.map(toPricingRuleRecord);
  });
}

export async function getAffectedOrganizationsForRule(
  params: {
    ruleId: string;
    organizations: readonly OrganizationImpactInput[];
    effectiveDate: string;
  },
  repository: PricingRulesRepository = createDbPricingRulesRepository()
): Promise<AffectedOrganizationImpact[]> {
  return repository.transaction(async (tx) => {
    const [targetRow, allRules, allAssignments] = await Promise.all([
      tx.lockRuleById(params.ruleId),
      tx.listRules({ status: 'PUBLISHED' }),
      tx.listAllActiveAssignments(),
    ]);
    if (!targetRow) {
      throw new PricingRuleError(404, 'PRICING_RULE_NOT_FOUND', 'Pricing rule not found.');
    }
    return evaluateAffectedOrganizations({
      candidateRule: toPricingRuleRecord(targetRow),
      existingRules: allRules.map(toPricingRuleRecord),
      assignments: allAssignments.map(toOrgPricingAssignmentRecord),
      organizations: params.organizations,
      effectiveDate: params.effectiveDate,
    });
  });
}
