import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import { recordAuditTx, type AuditTxExecutor } from '../audit.ts';
import { validatePricingConfiguration } from './calculation.ts';
import { toPricingConfiguration } from './persistedConfiguration.ts';
import type { PricingVersionDetailsRow } from './pricingVersionHistory.ts';
import type { PricingConfiguration } from './types.ts';
import { assertValidIsoDate } from './validation.ts';

export const VERSION_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
export const PG_INT4_MAX = 2_147_483_647;

const safeNonNegIntSchema = z
  .number()
  .int()
  .min(0)
  .refine((value) => Number.isSafeInteger(value), 'Value must be a non-negative safe integer.');

const int4NonNegIntSchema = z
  .number()
  .int()
  .min(0)
  .max(PG_INT4_MAX, `Value must not exceed ${PG_INT4_MAX}.`);

const int4PositiveIntSchema = z
  .number()
  .int()
  .min(1)
  .max(PG_INT4_MAX, `Value must not exceed ${PG_INT4_MAX}.`);

const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'effectiveFrom must be a valid YYYY-MM-DD date.')
  .refine((value) => {
    try {
      assertValidIsoDate(value, 'effectiveFrom');
      return true;
    } catch {
      return false;
    }
  }, 'effectiveFrom must be a valid YYYY-MM-DD date.');

export const createPricingDraftSchema = z
  .object({
    versionId: z
      .string()
      .trim()
      .regex(VERSION_ID_REGEX, 'Invalid pricing version ID format.'),
    offer: z.enum(['LAUNCH', 'STANDARD']),
    effectiveFrom: isoDateSchema,
    firstPropertyMonthlyPaise: safeNonNegIntSchema,
    additionalPropertyMonthlyPaise: safeNonNegIntSchema,
    perBedMonthlyPaise: safeNonNegIntSchema,
    minimumMonthlyPaise: safeNonNegIntSchema,
    annualDiscountBasisPoints: z.number().int().min(0).max(10_000),
    trialDurationDays: int4PositiveIntSchema,
    priceLockMonths: int4NonNegIntSchema.nullable(),
    whatsappUtilityPerMessagePaise: safeNonNegIntSchema,
    whatsappMarketingPerMessagePaise: safeNonNegIntSchema,
    emailFreePerBedPerMonth: int4NonNegIntSchema,
    inAppPerMessagePaise: z.literal(0).optional(),
  })
  .strict();

export const updatePricingDraftSchema = z
  .object({
    revision: int4PositiveIntSchema,
    effectiveFrom: isoDateSchema.optional(),
    firstPropertyMonthlyPaise: safeNonNegIntSchema.optional(),
    additionalPropertyMonthlyPaise: safeNonNegIntSchema.optional(),
    perBedMonthlyPaise: safeNonNegIntSchema.optional(),
    minimumMonthlyPaise: safeNonNegIntSchema.optional(),
    annualDiscountBasisPoints: z.number().int().min(0).max(10_000).optional(),
    trialDurationDays: int4PositiveIntSchema.optional(),
    priceLockMonths: int4NonNegIntSchema.nullable().optional(),
    whatsappUtilityPerMessagePaise: safeNonNegIntSchema.optional(),
    whatsappMarketingPerMessagePaise: safeNonNegIntSchema.optional(),
    emailFreePerBedPerMonth: int4NonNegIntSchema.optional(),
    inAppPerMessagePaise: z.literal(0).optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.effectiveFrom !== undefined ||
      data.firstPropertyMonthlyPaise !== undefined ||
      data.additionalPropertyMonthlyPaise !== undefined ||
      data.perBedMonthlyPaise !== undefined ||
      data.minimumMonthlyPaise !== undefined ||
      data.annualDiscountBasisPoints !== undefined ||
      data.trialDurationDays !== undefined ||
      data.priceLockMonths !== undefined ||
      data.whatsappUtilityPerMessagePaise !== undefined ||
      data.whatsappMarketingPerMessagePaise !== undefined ||
      data.emailFreePerBedPerMonth !== undefined ||
      data.inAppPerMessagePaise !== undefined,
    { message: 'At least one editable pricing field must be provided.' }
  );

export type CreatePricingDraftInput = z.infer<typeof createPricingDraftSchema>;
export type UpdatePricingDraftInput = z.infer<typeof updatePricingDraftSchema>;

export interface PricingDraftActor {
  id: number;
  organizationId: number;
  name: string;
  role: string;
}

export interface PersistedPricingVersionRow {
  versionId: string;
  offer: string;
  effectiveFrom: string;
  firstPropertyMonthlyPaise: bigint;
  additionalPropertyMonthlyPaise: bigint;
  perBedMonthlyPaise: bigint;
  minimumMonthlyPaise: bigint;
  annualDiscountBasisPoints: number;
  trialDurationDays: number;
  priceLockMonths: number | null;
  whatsappUtilityPerMessagePaise: bigint;
  whatsappMarketingPerMessagePaise: bigint;
  emailFreePerBedPerMonth: number;
  inAppPerMessagePaise: bigint;
  status: string;
  revision: number;
  createdByUserId: number;
  createdAt: Date;
  publishedByUserId: number | null;
  publishedAt: Date | null;
}

export interface NewPricingDraftRow {
  versionId: string;
  offer: 'LAUNCH' | 'STANDARD';
  effectiveFrom: string;
  firstPropertyMonthlyPaise: bigint;
  additionalPropertyMonthlyPaise: bigint;
  perBedMonthlyPaise: bigint;
  minimumMonthlyPaise: bigint;
  annualDiscountBasisPoints: number;
  trialDurationDays: number;
  priceLockMonths: number | null;
  whatsappUtilityPerMessagePaise: bigint;
  whatsappMarketingPerMessagePaise: bigint;
  emailFreePerBedPerMonth: number;
  inAppPerMessagePaise: bigint;
  status: 'DRAFT';
  revision: 1;
  createdByUserId: number;
}

export interface PricingDraftPatchValues {
  effectiveFrom: string;
  firstPropertyMonthlyPaise: bigint;
  additionalPropertyMonthlyPaise: bigint;
  perBedMonthlyPaise: bigint;
  minimumMonthlyPaise: bigint;
  annualDiscountBasisPoints: number;
  trialDurationDays: number;
  priceLockMonths: number | null;
  whatsappUtilityPerMessagePaise: bigint;
  whatsappMarketingPerMessagePaise: bigint;
  emailFreePerBedPerMonth: number;
  inAppPerMessagePaise: bigint;
}

export interface PricingDraftTx {
  insertDraft(row: NewPricingDraftRow): Promise<PersistedPricingVersionRow>;
  lockByVersionId(versionId: string): Promise<PersistedPricingVersionRow | null>;
  conditionalUpdateDraft(params: {
    versionId: string;
    expectedRevision: number;
    nextRevision: number;
    patch: PricingDraftPatchValues;
  }): Promise<PersistedPricingVersionRow | null>;
  findUserSummary(userId: number): Promise<{ id: number; name: string } | null>;
  auditExecutor: AuditTxExecutor;
}

export interface PricingDraftRepository {
  transaction<T>(fn: (tx: PricingDraftTx) => Promise<T>): Promise<T>;
}

export class PricingDraftError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'PricingDraftError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function isUniqueConstraintViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth += 1) {
    const record = current as { code?: unknown; cause?: unknown };
    if (record.code === '23505') return true;
    current = record.cause;
  }
  return false;
}

function toDraftAuditSnapshot(row: PersistedPricingVersionRow) {
  return {
    versionId: row.versionId,
    offer: row.offer,
    effectiveFrom: row.effectiveFrom,
    firstPropertyMonthlyPaise: Number(row.firstPropertyMonthlyPaise),
    additionalPropertyMonthlyPaise: Number(row.additionalPropertyMonthlyPaise),
    perBedMonthlyPaise: Number(row.perBedMonthlyPaise),
    minimumMonthlyPaise: Number(row.minimumMonthlyPaise),
    annualDiscountBasisPoints: row.annualDiscountBasisPoints,
    trialDurationDays: row.trialDurationDays,
    priceLockMonths: row.priceLockMonths,
    whatsappUtilityPerMessagePaise: Number(row.whatsappUtilityPerMessagePaise),
    whatsappMarketingPerMessagePaise: Number(row.whatsappMarketingPerMessagePaise),
    emailFreePerBedPerMonth: row.emailFreePerBedPerMonth,
    inAppPerMessagePaise: Number(row.inAppPerMessagePaise),
    status: row.status,
    revision: row.revision,
  };
}

function toDetailsRow(
  row: PersistedPricingVersionRow,
  createdBy: { id: number; name: string },
  publishedBy: { id: number; name: string } | null = null
): PricingVersionDetailsRow {
  return {
    versionId: row.versionId,
    offer: row.offer,
    effectiveFrom: row.effectiveFrom,
    firstPropertyMonthlyPaise: row.firstPropertyMonthlyPaise,
    additionalPropertyMonthlyPaise: row.additionalPropertyMonthlyPaise,
    perBedMonthlyPaise: row.perBedMonthlyPaise,
    minimumMonthlyPaise: row.minimumMonthlyPaise,
    annualDiscountBasisPoints: row.annualDiscountBasisPoints,
    trialDurationDays: row.trialDurationDays,
    priceLockMonths: row.priceLockMonths,
    whatsappUtilityPerMessagePaise: row.whatsappUtilityPerMessagePaise,
    whatsappMarketingPerMessagePaise: row.whatsappMarketingPerMessagePaise,
    emailFreePerBedPerMonth: row.emailFreePerBedPerMonth,
    inAppPerMessagePaise: row.inAppPerMessagePaise,
    status: row.status,
    revision: row.revision,
    createdBy,
    createdAt: row.createdAt,
    publishedBy,
    publishedAt: row.publishedAt,
  };
}

export function createDbPricingDraftRepository(
  database: Pick<typeof db, 'transaction'> = db
): PricingDraftRepository {
  return {
    transaction<T>(fn: (tx: PricingDraftTx) => Promise<T>): Promise<T> {
      return database.transaction(async (tx) => {
        const draftTx: PricingDraftTx = {
          async insertDraft(row) {
            const [inserted] = await tx
              .insert(schema.pricingVersions)
              .values(row)
              .returning();
            if (!inserted) {
              throw new Error('Failed to insert pricing version draft.');
            }
            return inserted;
          },
          async lockByVersionId(versionId) {
            const [existing] = await tx
              .select()
              .from(schema.pricingVersions)
              .where(eq(schema.pricingVersions.versionId, versionId))
              .for('update')
              .limit(1);
            return existing ?? null;
          },
          async conditionalUpdateDraft({ versionId, expectedRevision, nextRevision, patch }) {
            const [updated] = await tx
              .update(schema.pricingVersions)
              .set({
                effectiveFrom: patch.effectiveFrom,
                firstPropertyMonthlyPaise: patch.firstPropertyMonthlyPaise,
                additionalPropertyMonthlyPaise: patch.additionalPropertyMonthlyPaise,
                perBedMonthlyPaise: patch.perBedMonthlyPaise,
                minimumMonthlyPaise: patch.minimumMonthlyPaise,
                annualDiscountBasisPoints: patch.annualDiscountBasisPoints,
                trialDurationDays: patch.trialDurationDays,
                priceLockMonths: patch.priceLockMonths,
                whatsappUtilityPerMessagePaise: patch.whatsappUtilityPerMessagePaise,
                whatsappMarketingPerMessagePaise: patch.whatsappMarketingPerMessagePaise,
                emailFreePerBedPerMonth: patch.emailFreePerBedPerMonth,
                inAppPerMessagePaise: patch.inAppPerMessagePaise,
                revision: nextRevision,
              })
              .where(
                and(
                  eq(schema.pricingVersions.versionId, versionId),
                  eq(schema.pricingVersions.status, 'DRAFT'),
                  eq(schema.pricingVersions.revision, expectedRevision)
                )
              )
              .returning();
            return updated ?? null;
          },
          async findUserSummary(userId) {
            const [user] = await tx
              .select({ id: schema.users.id, name: schema.users.name })
              .from(schema.users)
              .where(eq(schema.users.id, userId))
              .limit(1);
            return user ?? null;
          },
          auditExecutor: tx,
        };

        return fn(draftTx);
      });
    },
  };
}

export async function createPricingVersionDraft(
  params: {
    input: CreatePricingDraftInput;
    actor: PricingDraftActor;
    requestId?: string;
  },
  repository: PricingDraftRepository = createDbPricingDraftRepository()
): Promise<PricingVersionDetailsRow> {
  const { input, actor, requestId } = params;

  const configuration: PricingConfiguration = {
    versionId: input.versionId,
    offer: input.offer,
    effectiveFrom: input.effectiveFrom,
    firstPropertyMonthlyPaise: input.firstPropertyMonthlyPaise,
    additionalPropertyMonthlyPaise: input.additionalPropertyMonthlyPaise,
    perBedMonthlyPaise: input.perBedMonthlyPaise,
    minimumMonthlyPaise: input.minimumMonthlyPaise,
    annualDiscountBasisPoints: input.annualDiscountBasisPoints,
    trialDurationDays: input.trialDurationDays,
    priceLockMonths: input.priceLockMonths,
    whatsappUtilityPerMessagePaise: input.whatsappUtilityPerMessagePaise,
    whatsappMarketingPerMessagePaise: input.whatsappMarketingPerMessagePaise,
    freeEmailsPerBedPerMonth: input.emailFreePerBedPerMonth,
    inAppPerMessagePaise: 0,
  };
  validatePricingConfiguration(configuration);

  try {
    return await repository.transaction(async (tx) => {
      const inserted = await tx.insertDraft({
        versionId: configuration.versionId,
        offer: configuration.offer,
        effectiveFrom: configuration.effectiveFrom,
        firstPropertyMonthlyPaise: BigInt(configuration.firstPropertyMonthlyPaise),
        additionalPropertyMonthlyPaise: BigInt(configuration.additionalPropertyMonthlyPaise),
        perBedMonthlyPaise: BigInt(configuration.perBedMonthlyPaise),
        minimumMonthlyPaise: BigInt(configuration.minimumMonthlyPaise),
        annualDiscountBasisPoints: configuration.annualDiscountBasisPoints,
        trialDurationDays: configuration.trialDurationDays,
        priceLockMonths: configuration.priceLockMonths,
        whatsappUtilityPerMessagePaise: BigInt(configuration.whatsappUtilityPerMessagePaise),
        whatsappMarketingPerMessagePaise: BigInt(configuration.whatsappMarketingPerMessagePaise),
        emailFreePerBedPerMonth: configuration.freeEmailsPerBedPerMonth,
        inAppPerMessagePaise: 0n,
        status: 'DRAFT',
        revision: 1,
        createdByUserId: actor.id,
      });

      await recordAuditTx(tx.auditExecutor, {
        organizationId: actor.organizationId,
        actorUserId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'PRICING_VERSION_DRAFT_CREATED',
        entityType: 'PRICING_VERSION',
        entityId: inserted.versionId,
        metadata: {
          revision: inserted.revision,
          after: toDraftAuditSnapshot(inserted),
          requestId: requestId ?? null,
        },
      });

      return toDetailsRow(inserted, { id: actor.id, name: actor.name }, null);
    });
  } catch (error) {
    if (error instanceof PricingDraftError) {
      throw error;
    }
    if (isUniqueConstraintViolation(error)) {
      throw new PricingDraftError(
        409,
        'PRICING_VERSION_CONFLICT',
        'A pricing version with this ID or offer and effective date already exists.'
      );
    }
    throw error;
  }
}

export async function updatePricingVersionDraft(
  params: {
    versionId: string;
    input: UpdatePricingDraftInput;
    actor: PricingDraftActor;
    requestId?: string;
  },
  repository: PricingDraftRepository = createDbPricingDraftRepository()
): Promise<PricingVersionDetailsRow> {
  const { versionId, input, actor, requestId } = params;

  try {
    return await repository.transaction(async (tx) => {
      const existing = await tx.lockByVersionId(versionId);
      if (!existing) {
        throw new PricingDraftError(
          404,
          'PRICING_VERSION_NOT_FOUND',
          'Pricing version not found.'
        );
      }

      if (existing.status !== 'DRAFT') {
        throw new PricingDraftError(
          409,
          'PRICING_VERSION_NOT_EDITABLE',
          'Only draft pricing versions can be edited.',
          { status: existing.status }
        );
      }

      if (existing.revision !== input.revision) {
        throw new PricingDraftError(
          409,
          'STALE_PRICING_VERSION',
          'This draft was updated by another administrator. Reload the latest version before saving.',
          { currentRevision: existing.revision }
        );
      }

      const currentConfig = toPricingConfiguration(existing);
      const mergedConfig: PricingConfiguration = {
        versionId: currentConfig.versionId,
        offer: currentConfig.offer,
        effectiveFrom: input.effectiveFrom ?? currentConfig.effectiveFrom,
        firstPropertyMonthlyPaise:
          input.firstPropertyMonthlyPaise ?? currentConfig.firstPropertyMonthlyPaise,
        additionalPropertyMonthlyPaise:
          input.additionalPropertyMonthlyPaise ?? currentConfig.additionalPropertyMonthlyPaise,
        perBedMonthlyPaise: input.perBedMonthlyPaise ?? currentConfig.perBedMonthlyPaise,
        minimumMonthlyPaise: input.minimumMonthlyPaise ?? currentConfig.minimumMonthlyPaise,
        annualDiscountBasisPoints:
          input.annualDiscountBasisPoints ?? currentConfig.annualDiscountBasisPoints,
        trialDurationDays: input.trialDurationDays ?? currentConfig.trialDurationDays,
        priceLockMonths:
          input.priceLockMonths !== undefined
            ? input.priceLockMonths
            : currentConfig.priceLockMonths,
        whatsappUtilityPerMessagePaise:
          input.whatsappUtilityPerMessagePaise ?? currentConfig.whatsappUtilityPerMessagePaise,
        whatsappMarketingPerMessagePaise:
          input.whatsappMarketingPerMessagePaise ??
          currentConfig.whatsappMarketingPerMessagePaise,
        freeEmailsPerBedPerMonth:
          input.emailFreePerBedPerMonth ?? currentConfig.freeEmailsPerBedPerMonth,
        inAppPerMessagePaise: 0,
      };
      validatePricingConfiguration(mergedConfig);

      const nextRevision = existing.revision + 1;
      const updated = await tx.conditionalUpdateDraft({
        versionId,
        expectedRevision: input.revision,
        nextRevision,
        patch: {
          effectiveFrom: mergedConfig.effectiveFrom,
          firstPropertyMonthlyPaise: BigInt(mergedConfig.firstPropertyMonthlyPaise),
          additionalPropertyMonthlyPaise: BigInt(mergedConfig.additionalPropertyMonthlyPaise),
          perBedMonthlyPaise: BigInt(mergedConfig.perBedMonthlyPaise),
          minimumMonthlyPaise: BigInt(mergedConfig.minimumMonthlyPaise),
          annualDiscountBasisPoints: mergedConfig.annualDiscountBasisPoints,
          trialDurationDays: mergedConfig.trialDurationDays,
          priceLockMonths: mergedConfig.priceLockMonths,
          whatsappUtilityPerMessagePaise: BigInt(mergedConfig.whatsappUtilityPerMessagePaise),
          whatsappMarketingPerMessagePaise: BigInt(mergedConfig.whatsappMarketingPerMessagePaise),
          emailFreePerBedPerMonth: mergedConfig.freeEmailsPerBedPerMonth,
          inAppPerMessagePaise: 0n,
        },
      });

      if (!updated) {
        const latest = await tx.lockByVersionId(versionId);
        if (latest && latest.status !== 'DRAFT') {
          throw new PricingDraftError(
            409,
            'PRICING_VERSION_NOT_EDITABLE',
            'Only draft pricing versions can be edited.',
            { status: latest.status }
          );
        }
        throw new PricingDraftError(
          409,
          'STALE_PRICING_VERSION',
          'This draft was updated by another administrator. Reload the latest version before saving.',
          latest ? { currentRevision: latest.revision } : undefined
        );
      }

      const creator =
        updated.createdByUserId === actor.id
          ? { id: actor.id, name: actor.name }
          : (await tx.findUserSummary(updated.createdByUserId)) ?? {
              id: updated.createdByUserId,
              name: 'Platform Admin',
            };

      await recordAuditTx(tx.auditExecutor, {
        organizationId: actor.organizationId,
        actorUserId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'PRICING_VERSION_DRAFT_UPDATED',
        entityType: 'PRICING_VERSION',
        entityId: updated.versionId,
        metadata: {
          revision: updated.revision,
          previousRevision: existing.revision,
          before: toDraftAuditSnapshot(existing),
          after: toDraftAuditSnapshot(updated),
          requestId: requestId ?? null,
        },
      });

      return toDetailsRow(updated, creator, null);
    });
  } catch (error) {
    if (error instanceof PricingDraftError) {
      throw error;
    }
    if (isUniqueConstraintViolation(error)) {
      throw new PricingDraftError(
        409,
        'PRICING_VERSION_CONFLICT',
        'A pricing version with this offer and effective date already exists.'
      );
    }
    throw error;
  }
}
