import crypto from 'node:crypto';
import { and, asc, eq, gt, isNotNull, isNull, lte, ne, or } from 'drizzle-orm';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import {
  computeNextOtpFailure,
  DEFAULT_MAX_OTP_ATTEMPTS,
  evaluateAccountLockout,
  type RateLimiter,
} from '../../lib/otpPolicy.ts';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';
import { checkRateLimit, getSessionSecret } from '../../lib/security.ts';
import { recordAuditTx, type AuditTxExecutor } from '../audit.ts';
import { sendOutboxEmail } from '../mailer.ts';
import { toPricingConfiguration } from './persistedConfiguration.ts';
import {
  isUniqueConstraintViolation,
  PG_INT4_MAX,
  type PersistedPricingVersionRow,
} from './pricingVersionDrafts.ts';
import type { PricingVersionDetailsRow } from './pricingVersionHistory.ts';
import { assertPricingVersionStatusTransition } from './pricingVersionPolicy.ts';
import { assertValidIsoDate } from './validation.ts';

export const PRICING_OTP_TTL_MS = 5 * 60 * 1000;
export const PRICING_OTP_MAX_ATTEMPTS = DEFAULT_MAX_OTP_ATTEMPTS;
export const PRICING_OTP_RESEND_COOLDOWN_MS = 30 * 1000;
export const PRICING_OTP_RESEND_COOLDOWN_SECONDS = 30;
export const PRICING_OTP_WINDOW_MS = 15 * 60 * 1000;
export const PRICING_OTP_WINDOW_RETRY_AFTER_SECONDS = 15 * 60;
export const PRICING_OTP_WINDOW_MAX_REQUESTS = 5;
export const PRICING_OTP_ACTOR_WINDOW_MAX_REQUESTS = 20;
export const PRICING_OTP_RETENTION_MS = 24 * 60 * 60 * 1000;
export const PRICING_EFFECTIVE_DATE_TIMEZONE = 'Asia/Kolkata';

const kolkataDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: PRICING_EFFECTIVE_DATE_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export type PricingPublicationAction = 'PUBLISH' | 'RETIRE';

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

const int4PositiveIntSchema = z
  .number()
  .int()
  .min(1)
  .max(PG_INT4_MAX, `Value must not exceed ${PG_INT4_MAX}.`);

export const requestPricingPublicationChallengeSchema = z
  .object({
    action: z.enum(['PUBLISH', 'RETIRE']),
    revision: int4PositiveIntSchema,
    effectiveFrom: isoDateSchema,
  })
  .strict();

export const executePricingPublicationSchema = z
  .object({
    challengeId: z.string().trim().min(1, 'Challenge ID is required.'),
    otp: z.string().trim().regex(/^\d{6}$/, 'A valid 6-digit verification code is required.'),
    revision: int4PositiveIntSchema,
    effectiveFrom: isoDateSchema,
  })
  .strict();

export type RequestPricingPublicationChallengeInput = z.infer<
  typeof requestPricingPublicationChallengeSchema
>;
export type ExecutePricingPublicationInput = z.infer<typeof executePricingPublicationSchema>;

export interface PricingPublicationActor {
  id: number;
  organizationId: number;
  organizationSlug?: string;
  name: string;
  email: string;
  role: string;
  isActive?: boolean;
  sessionId?: string;
}

export interface PricingPublicationChallengeRow {
  challengeId: string;
  actorUserId: number;
  sessionId: string;
  action: string;
  versionId: string;
  expectedRevision: number;
  effectiveFrom: string;
  otpHash: string;
  expiresAt: Date;
  attemptCount: number;
  maxAttempts: number;
  lockedUntil: Date | null;
  consumedAt: Date | null;
  invalidatedAt: Date | null;
  createdAt: Date;
}

export interface NewPricingPublicationChallengeRow {
  challengeId: string;
  actorUserId: number;
  sessionId: string;
  action: PricingPublicationAction;
  versionId: string;
  expectedRevision: number;
  effectiveFrom: string;
  otpHash: string;
  expiresAt: Date;
  attemptCount: number;
  maxAttempts: number;
  lockedUntil: Date | null;
  consumedAt: Date | null;
  invalidatedAt: Date | null;
}

export interface PricingPublicationChallengeSummary {
  challengeId: string;
  action: PricingPublicationAction;
  versionId: string;
  revision: number;
  effectiveFrom: string;
  expiresAt: Date;
  deliveryChannel: 'EMAIL';
  maskedRecipient: string;
}

export interface StepUpEmailDispatchInput {
  to: string;
  actorName: string;
  action: PricingPublicationAction;
  versionId: string;
  offer: string;
  revision: number;
  effectiveFrom: string;
  otp: string;
  expiresAt: Date;
  challengeId: string;
}

export type StepUpEmailSenderResult =
  | { delivered: true; channel?: string; messageId?: string }
  | { delivered: false; reason?: string };

export type StepUpEmailSender = (
  input: StepUpEmailDispatchInput
) => Promise<StepUpEmailSenderResult>;

export interface PricingPublicationTx {
  verifyActivePlatformAdmin(
    actorUserId: number,
    sessionId: string
  ): Promise<{ activeAdmin: boolean; activeSession: boolean }>;
  lockVersionById(versionId: string): Promise<PersistedPricingVersionRow | null>;
  listPublishedByOfferForUpdate(offer: string): Promise<PersistedPricingVersionRow[]>;
  hasConflictingOfferEffectiveDate(params: {
    offer: string;
    effectiveFrom: string;
    excludeVersionId: string;
  }): Promise<boolean>;
  invalidateActiveChallenges(params: {
    actorUserId: number;
    action: PricingPublicationAction;
    versionId: string;
    now: Date;
  }): Promise<void>;
  insertChallenge(
    row: NewPricingPublicationChallengeRow
  ): Promise<PricingPublicationChallengeRow>;
  lockChallengeById(challengeId: string): Promise<PricingPublicationChallengeRow | null>;
  updateChallengeFailure(params: {
    challengeId: string;
    attemptCount: number;
    lockedUntil: Date | null;
    invalidatedAt: Date | null;
  }): Promise<void>;
  consumeChallenge(params: {
    challengeId: string;
    actorUserId: number;
    sessionId: string;
    action: PricingPublicationAction;
    versionId: string;
    expectedRevision: number;
    effectiveFrom: string;
    now: Date;
  }): Promise<PricingPublicationChallengeRow | null>;
  publishVersion(params: {
    versionId: string;
    expectedRevision: number;
    effectiveFrom: string;
    publishedByUserId: number;
    publishedAt: Date;
  }): Promise<PersistedPricingVersionRow | null>;
  retireVersion(params: {
    versionId: string;
    expectedRevision: number;
  }): Promise<PersistedPricingVersionRow | null>;
  findUserSummary(userId: number): Promise<{ id: number; name: string } | null>;
  auditExecutor: AuditTxExecutor;
}

export interface PricingPublicationRepository {
  transaction<T>(fn: (tx: PricingPublicationTx) => Promise<T>): Promise<T>;
  invalidateChallengeById(challengeId: string, now: Date): Promise<void>;
  deleteChallengesPastRetention(cutoff: Date): Promise<number>;
}

export interface PricingPublicationDeps {
  repository?: PricingPublicationRepository;
  rateLimiter?: RateLimiter;
  sendStepUpEmail?: StepUpEmailSender;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
}

export class PricingPublicationError extends Error {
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
    this.name = 'PricingPublicationError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function formatKolkataIsoDate(now: Date = new Date()): string {
  return kolkataDateFormatter.format(now);
}

export function maskRecipientEmail(email: string): string {
  const trimmed = email.trim();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0 || atIndex === trimmed.length - 1) {
    return '***';
  }
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  const prefix = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${prefix}***@${domain}`;
}

export function getPricingOtpSecret(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.PRICING_OTP_SECRET?.trim();
  if (configured) {
    if (env.NODE_ENV === 'production' && configured.length < 32) {
      throw new Error('PRICING_OTP_SECRET must be at least 32 characters in production.');
    }
    return configured;
  }
  if (env.NODE_ENV?.trim() === 'production') {
    throw new Error('PRICING_OTP_SECRET is required in production.');
  }
  return getSessionSecret(env);
}

export function generatePricingOtp(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function buildPricingOtpBindingPayload(params: {
  challengeId: string;
  action: PricingPublicationAction;
  versionId: string;
  expectedRevision: number;
  effectiveFrom: string;
  actorUserId: number;
  sessionId: string;
  otp: string;
}): string {
  return [
    params.challengeId,
    params.action,
    params.versionId,
    String(params.expectedRevision),
    params.effectiveFrom,
    String(params.actorUserId),
    params.sessionId,
    params.otp,
  ].join(':');
}

export function computePricingOtpHash(
  params: {
    challengeId: string;
    action: PricingPublicationAction;
    versionId: string;
    expectedRevision: number;
    effectiveFrom: string;
    actorUserId: number;
    sessionId: string;
    otp: string;
  },
  secret: string
): string {
  return crypto
    .createHmac('sha256', secret)
    .update(buildPricingOtpBindingPayload(params))
    .digest('hex');
}

export function verifyPricingOtpHash(
  params: {
    challengeId: string;
    action: PricingPublicationAction;
    versionId: string;
    expectedRevision: number;
    effectiveFrom: string;
    actorUserId: number;
    sessionId: string;
    otp: string;
  },
  storedHash: string,
  secret: string
): boolean {
  if (!storedHash || !/^[0-9a-f]+$/i.test(storedHash) || storedHash.length % 2 !== 0) {
    return false;
  }
  const candidate = Buffer.from(computePricingOtpHash(params, secret), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  if (candidate.length === 0 || candidate.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(candidate, expected);
}

/**
 * Step-up OTP email transport readiness check.
 * Checks RESEND_API_KEY / EMAIL_WEBHOOK_URL directly and is intentionally NOT
 * gated on REQUIRE_EMAIL_VERIFICATION=false (which applies only to signup verification).
 */
export function isStepUpEmailConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const hasResend = Boolean(env.RESEND_API_KEY && env.RESEND_API_KEY.trim().length > 0);
  const hasWebhook = Boolean(env.EMAIL_WEBHOOK_URL && env.EMAIL_WEBHOOK_URL.trim().length > 0);
  return hasResend || hasWebhook;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function createDefaultStepUpEmailSender(
  env: NodeJS.ProcessEnv = process.env
): StepUpEmailSender {
  return async (input) => {
    if (!isStepUpEmailConfigured(env)) {
      return { delivered: false, reason: 'unconfigured' };
    }
    const actionVerb = input.action === 'PUBLISH' ? 'publish' : 'retire';
    const actionLabel = input.action === 'PUBLISH' ? 'Publication' : 'Retirement';
    const subject = `PGDesk Pricing ${actionLabel} Verification Code (${input.versionId})`;
    const text = [
      `Hello ${input.actorName},`,
      '',
      `Use this one-time verification code to ${actionVerb} pricing version ${input.versionId}:`,
      '',
      `Verification code: ${input.otp}`,
      '',
      `Offer: ${input.offer}`,
      `Revision: ${input.revision}`,
      `Effective from: ${input.effectiveFrom}`,
      `Expires at: ${input.expiresAt.toISOString()} (valid for 5 minutes)`,
      '',
      'If you did not request this action, do not share this code and review platform administrator sessions.',
    ].join('\n');

    const html = [
      `<p>Hello ${escapeHtml(input.actorName)},</p>`,
      `<p>Use this one-time verification code to ${actionVerb} pricing version <strong>${escapeHtml(input.versionId)}</strong>:</p>`,
      `<p style="font-size:24px;font-weight:bold;letter-spacing:4px;">${escapeHtml(input.otp)}</p>`,
      '<ul>',
      `<li><strong>Action:</strong> ${escapeHtml(input.action)}</li>`,
      `<li><strong>Offer:</strong> ${escapeHtml(input.offer)}</li>`,
      `<li><strong>Revision:</strong> ${input.revision}</li>`,
      `<li><strong>Effective from:</strong> ${escapeHtml(input.effectiveFrom)}</li>`,
      `<li><strong>Expires at:</strong> ${escapeHtml(input.expiresAt.toISOString())} (5 minutes)</li>`,
      '</ul>',
      '<p>If you did not request this action, do not share this code and review platform administrator sessions.</p>',
    ].join('');

    const result = await sendOutboxEmail(
      {
        to: input.to,
        subject,
        text,
        html,
      },
      { idempotencyKey: `pricing-step-up/${input.challengeId}` }
    );

    if (result.kind === 'accepted') {
      return {
        delivered: true,
        channel: result.channel,
        ...(result.messageId !== undefined ? { messageId: result.messageId } : {}),
      };
    }

    return { delivered: false, reason: result.kind };
  };
}

export function createDbPricingChallengeRateLimiter(): RateLimiter {
  return {
    checkRateLimit(key: string, maxRequests: number, windowMs: number) {
      return checkRateLimit(key, maxRequests, windowMs);
    },
  };
}

/**
 * Safe Retirement Policy:
 * Uses `asOfDate` in Asia/Kolkata (`YYYY-MM-DD`). Among PUBLISHED versions for
 * `target.offer`, identify the currently effective version (`effectiveFrom <= asOfDate`
 * with greatest `effectiveFrom`).
 *
 * Retiring `target` is BLOCKED when `target` is the currently effective PUBLISHED
 * version — whether sole (would leave zero effective pricing) or newest-effective
 * with an older PUBLISHED version beneath it (would silently fall back to an older price).
 *
 * Only future-dated (`effectiveFrom > asOfDate`) or already-superseded historical
 * (`effectiveFrom < currentEffective.effectiveFrom`) PUBLISHED versions may be retired.
 */
export function evaluateSafePricingRetirement(params: {
  target: Pick<PersistedPricingVersionRow, 'versionId' | 'offer' | 'effectiveFrom' | 'status'>;
  publishedSameOfferVersions: ReadonlyArray<
    Pick<PersistedPricingVersionRow, 'versionId' | 'offer' | 'effectiveFrom' | 'status'>
  >;
  asOfDate: string;
}):
  | { safe: true }
  | { safe: false; reason: 'SOLE_EFFECTIVE' | 'FALLBACK_TO_OLDER'; currentEffectiveVersionId: string } {
  assertValidIsoDate(params.asOfDate, 'asOfDate');
  const activeCandidates = params.publishedSameOfferVersions
    .filter(
      (row) =>
        row.offer === params.target.offer &&
        row.status === 'PUBLISHED' &&
        row.effectiveFrom <= params.asOfDate
    )
    .sort((left, right) => right.effectiveFrom.localeCompare(left.effectiveFrom));

  const currentEffective = activeCandidates[0];
  if (!currentEffective || currentEffective.versionId !== params.target.versionId) {
    return { safe: true };
  }

  return {
    safe: false,
    reason: activeCandidates.length > 1 ? 'FALLBACK_TO_OLDER' : 'SOLE_EFFECTIVE',
    currentEffectiveVersionId: currentEffective.versionId,
  };
}

export function buildExpiredPricingChallengesDeleteQuery(
  cutoff: Date,
  database: Pick<typeof db, 'delete'> = db
) {
  return database
    .delete(schema.pricingPublicationChallenges)
    .where(
      or(
        lte(schema.pricingPublicationChallenges.expiresAt, cutoff),
        and(
          isNotNull(schema.pricingPublicationChallenges.consumedAt),
          lte(schema.pricingPublicationChallenges.consumedAt, cutoff)
        ),
        and(
          isNotNull(schema.pricingPublicationChallenges.invalidatedAt),
          lte(schema.pricingPublicationChallenges.invalidatedAt, cutoff)
        )
      )
    )
    .returning({ challengeId: schema.pricingPublicationChallenges.challengeId });
}

export function createDbPricingPublicationRepository(
  database: Pick<typeof db, 'transaction' | 'update' | 'delete'> = db
): PricingPublicationRepository {
  return {
    transaction<T>(fn: (tx: PricingPublicationTx) => Promise<T>): Promise<T> {
      return database.transaction(async (tx) => {
        const pubTx: PricingPublicationTx = {
          async verifyActivePlatformAdmin(actorUserId, sessionId) {
            const [adminRow] = await tx
              .select({
                id: schema.users.id,
                isActive: schema.users.isActive,
                role: schema.users.role,
                organizationSlug: schema.organizations.slug,
              })
              .from(schema.users)
              .innerJoin(
                schema.organizations,
                eq(schema.users.organizationId, schema.organizations.id)
              )
              .where(eq(schema.users.id, actorUserId))
              .limit(1);

            const activeAdmin = Boolean(
              adminRow &&
                adminRow.isActive === true &&
                adminRow.role === 'ADMIN' &&
                adminRow.organizationSlug === PLATFORM_ORG_SLUG
            );

            const [sessionRow] = await tx
              .select({ id: schema.userSessions.id })
              .from(schema.userSessions)
              .where(
                and(
                  eq(schema.userSessions.userId, actorUserId),
                  eq(schema.userSessions.sessionId, sessionId),
                  isNull(schema.userSessions.revokedAt)
                )
              )
              .limit(1);

            return {
              activeAdmin,
              activeSession: Boolean(sessionRow),
            };
          },
          async lockVersionById(versionId) {
            const [row] = await tx
              .select()
              .from(schema.pricingVersions)
              .where(eq(schema.pricingVersions.versionId, versionId))
              .for('update')
              .limit(1);
            return row ?? null;
          },
          async listPublishedByOfferForUpdate(offer) {
            return tx
              .select()
              .from(schema.pricingVersions)
              .where(
                and(
                  eq(schema.pricingVersions.offer, offer),
                  eq(schema.pricingVersions.status, 'PUBLISHED')
                )
              )
              .orderBy(asc(schema.pricingVersions.versionId))
              .for('update');
          },
          async hasConflictingOfferEffectiveDate({ offer, effectiveFrom, excludeVersionId }) {
            const [conflict] = await tx
              .select({ versionId: schema.pricingVersions.versionId })
              .from(schema.pricingVersions)
              .where(
                and(
                  eq(schema.pricingVersions.offer, offer),
                  eq(schema.pricingVersions.effectiveFrom, effectiveFrom),
                  ne(schema.pricingVersions.versionId, excludeVersionId)
                )
              )
              .limit(1);
            return Boolean(conflict);
          },
          async invalidateActiveChallenges({ actorUserId, action, versionId, now }) {
            await tx
              .update(schema.pricingPublicationChallenges)
              .set({ invalidatedAt: now })
              .where(
                and(
                  eq(schema.pricingPublicationChallenges.actorUserId, actorUserId),
                  eq(schema.pricingPublicationChallenges.action, action),
                  eq(schema.pricingPublicationChallenges.versionId, versionId),
                  isNull(schema.pricingPublicationChallenges.consumedAt),
                  isNull(schema.pricingPublicationChallenges.invalidatedAt)
                )
              );
          },
          async insertChallenge(row) {
            const [inserted] = await tx
              .insert(schema.pricingPublicationChallenges)
              .values(row)
              .returning();
            if (!inserted) {
              throw new Error('Failed to insert pricing publication challenge.');
            }
            return inserted;
          },
          async lockChallengeById(challengeId) {
            const [challenge] = await tx
              .select()
              .from(schema.pricingPublicationChallenges)
              .where(eq(schema.pricingPublicationChallenges.challengeId, challengeId))
              .for('update')
              .limit(1);
            return challenge ?? null;
          },
          async updateChallengeFailure({ challengeId, attemptCount, lockedUntil, invalidatedAt }) {
            await tx
              .update(schema.pricingPublicationChallenges)
              .set({
                attemptCount,
                lockedUntil,
                invalidatedAt,
              })
              .where(eq(schema.pricingPublicationChallenges.challengeId, challengeId));
          },
          async consumeChallenge({
            challengeId,
            actorUserId,
            sessionId,
            action,
            versionId,
            expectedRevision,
            effectiveFrom,
            now,
          }) {
            const [consumed] = await tx
              .update(schema.pricingPublicationChallenges)
              .set({ consumedAt: now })
              .where(
                and(
                  eq(schema.pricingPublicationChallenges.challengeId, challengeId),
                  eq(schema.pricingPublicationChallenges.actorUserId, actorUserId),
                  eq(schema.pricingPublicationChallenges.sessionId, sessionId),
                  eq(schema.pricingPublicationChallenges.action, action),
                  eq(schema.pricingPublicationChallenges.versionId, versionId),
                  eq(schema.pricingPublicationChallenges.expectedRevision, expectedRevision),
                  eq(schema.pricingPublicationChallenges.effectiveFrom, effectiveFrom),
                  isNull(schema.pricingPublicationChallenges.consumedAt),
                  isNull(schema.pricingPublicationChallenges.invalidatedAt),
                  gt(schema.pricingPublicationChallenges.expiresAt, now)
                )
              )
              .returning();
            return consumed ?? null;
          },
          async publishVersion({
            versionId,
            expectedRevision,
            effectiveFrom,
            publishedByUserId,
            publishedAt,
          }) {
            const [updated] = await tx
              .update(schema.pricingVersions)
              .set({
                status: 'PUBLISHED',
                effectiveFrom,
                publishedByUserId,
                publishedAt,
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
          async retireVersion({ versionId, expectedRevision }) {
            // ONLY update `status` so 0018_dark_lizard.sql trigger `(to_jsonb(NEW) - 'status')` passes.
            const [updated] = await tx
              .update(schema.pricingVersions)
              .set({
                status: 'RETIRED',
              })
              .where(
                and(
                  eq(schema.pricingVersions.versionId, versionId),
                  eq(schema.pricingVersions.status, 'PUBLISHED'),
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

        return fn(pubTx);
      });
    },
    async invalidateChallengeById(challengeId, now) {
      await database
        .update(schema.pricingPublicationChallenges)
        .set({ invalidatedAt: now })
        .where(
          and(
            eq(schema.pricingPublicationChallenges.challengeId, challengeId),
            isNull(schema.pricingPublicationChallenges.consumedAt),
            isNull(schema.pricingPublicationChallenges.invalidatedAt)
          )
        );
    },
    async deleteChallengesPastRetention(cutoff) {
      const deleted = await buildExpiredPricingChallengesDeleteQuery(cutoff, database);
      return deleted.length;
    },
  };
}

function assertAuthorizedActor(actor: PricingPublicationActor): {
  sessionId: string;
  email: string;
} {
  if (!Number.isSafeInteger(actor.id) || actor.id < 1) {
    throw new PricingPublicationError(401, 'AUTHENTICATION_REQUIRED', 'Authentication required.');
  }
  if (actor.isActive === false) {
    throw new PricingPublicationError(
      403,
      'PLATFORM_ADMIN_INACTIVE',
      'Active platform administrator privileges are required.'
    );
  }
  if (actor.role !== 'ADMIN') {
    throw new PricingPublicationError(
      403,
      'FORBIDDEN',
      'Insufficient permissions for this action.'
    );
  }
  if (actor.organizationSlug !== undefined && actor.organizationSlug !== PLATFORM_ORG_SLUG) {
    throw new PricingPublicationError(
      403,
      'FORBIDDEN',
      'Insufficient permissions for this action.'
    );
  }
  const sessionId = actor.sessionId?.trim();
  if (!sessionId) {
    throw new PricingPublicationError(
      401,
      'SESSION_REQUIRED',
      'An active authenticated session is required for step-up verification.'
    );
  }
  const email = actor.email?.trim();
  if (!email) {
    throw new PricingPublicationError(
      403,
      'ADMIN_EMAIL_REQUIRED',
      'A verified administrator email address is required for step-up verification.'
    );
  }
  return { sessionId, email };
}

async function assertTxActorAndSession(
  tx: PricingPublicationTx,
  actorUserId: number,
  sessionId: string
): Promise<void> {
  const verification = await tx.verifyActivePlatformAdmin(actorUserId, sessionId);
  if (!verification.activeAdmin) {
    throw new PricingPublicationError(
      403,
      'PLATFORM_ADMIN_INACTIVE',
      'Active platform administrator privileges are required.'
    );
  }
  if (!verification.activeSession) {
    throw new PricingPublicationError(
      401,
      'SESSION_REQUIRED',
      'An active authenticated session is required for step-up verification.'
    );
  }
}

function toDetailsRow(
  row: PersistedPricingVersionRow,
  createdBy: { id: number; name: string },
  publishedBy: { id: number; name: string } | null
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

function assertValidConfigurationForEffectiveDate(
  row: PersistedPricingVersionRow,
  effectiveFrom: string
): void {
  try {
    toPricingConfiguration({
      ...row,
      effectiveFrom,
    });
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError) {
      throw new PricingPublicationError(400, 'INVALID_PRICING_CONFIGURATION', error.message);
    }
    throw error;
  }
}

async function resolveDependencies(deps: PricingPublicationDeps) {
  const env = deps.env ?? process.env;
  const now = (deps.now ?? (() => new Date()))();
  const repository = deps.repository ?? createDbPricingPublicationRepository();
  const rateLimiter = deps.rateLimiter ?? createDbPricingChallengeRateLimiter();
  const sendStepUpEmail = deps.sendStepUpEmail ?? createDefaultStepUpEmailSender(env);
  return { env, now, repository, rateLimiter, sendStepUpEmail };
}

export async function requestPricingPublicationChallenge(
  params: {
    versionId: string;
    input: RequestPricingPublicationChallengeInput;
    actor: PricingPublicationActor;
  },
  deps: PricingPublicationDeps = {}
): Promise<PricingPublicationChallengeSummary> {
  const versionId = params.versionId.trim();
  if (!versionId) {
    throw new PricingPublicationError(400, 'INVALID_VERSION_ID', 'Invalid pricing version ID.');
  }

  const parsedInput = requestPricingPublicationChallengeSchema.safeParse(params.input);
  if (!parsedInput.success) {
    throw new PricingPublicationError(
      400,
      'INVALID_STEP_UP_PAYLOAD',
      parsedInput.error.issues[0]?.message || 'Invalid step-up challenge request.'
    );
  }

  const { sessionId, email } = assertAuthorizedActor(params.actor);
  const { env, now, repository, rateLimiter, sendStepUpEmail } = await resolveDependencies(deps);
  const input = parsedInput.data;

  const actorAllowed = await rateLimiter.checkRateLimit(
    `pricing-otp-actor:${params.actor.id}`,
    PRICING_OTP_ACTOR_WINDOW_MAX_REQUESTS,
    PRICING_OTP_WINDOW_MS,
    now
  );
  if (!actorAllowed) {
    throw new PricingPublicationError(
      429,
      'OTP_RATE_LIMITED',
      'Too many verification code requests. Please wait before trying again.',
      { retryAfterSeconds: PRICING_OTP_WINDOW_RETRY_AFTER_SECONDS }
    );
  }

  // Validate target version eligibility before consuming per-version resend cooldown/window slots.
  await repository.transaction(async (tx) => {
    await assertTxActorAndSession(tx, params.actor.id, sessionId);
    const existing = await tx.lockVersionById(versionId);
    if (!existing) {
      throw new PricingPublicationError(
        404,
        'PRICING_VERSION_NOT_FOUND',
        'Pricing version not found.'
      );
    }

    if (existing.revision !== input.revision) {
      throw new PricingPublicationError(
        409,
        'STALE_PRICING_VERSION',
        'This pricing version has changed. Reload the latest version before requesting verification.',
        { currentRevision: existing.revision }
      );
    }

    if (input.action === 'PUBLISH') {
      if (existing.status !== 'DRAFT') {
        throw new PricingPublicationError(
          409,
          'PRICING_VERSION_NOT_PUBLISHABLE',
          'Only draft pricing versions can be published.',
          { status: existing.status }
        );
      }
      assertPricingVersionStatusTransition('DRAFT', 'PUBLISHED');
      assertValidConfigurationForEffectiveDate(existing, input.effectiveFrom);
      const hasConflict = await tx.hasConflictingOfferEffectiveDate({
        offer: existing.offer,
        effectiveFrom: input.effectiveFrom,
        excludeVersionId: existing.versionId,
      });
      if (hasConflict) {
        throw new PricingPublicationError(
          409,
          'PRICING_VERSION_CONFLICT',
          'Another pricing version for this offer already uses that effective date.'
        );
      }
    } else {
      if (existing.status !== 'PUBLISHED') {
        throw new PricingPublicationError(
          409,
          'PRICING_VERSION_NOT_RETIREABLE',
          'Only published pricing versions can be retired.',
          { status: existing.status }
        );
      }
      assertPricingVersionStatusTransition('PUBLISHED', 'RETIRED');
      if (existing.effectiveFrom !== input.effectiveFrom) {
        throw new PricingPublicationError(
          409,
          'PRICING_VERSION_CONFLICT',
          'Retirement effective date must match the published pricing version.'
        );
      }
      const publishedSameOffer = await tx.listPublishedByOfferForUpdate(existing.offer);
      const safety = evaluateSafePricingRetirement({
        target: existing,
        publishedSameOfferVersions: publishedSameOffer,
        asOfDate: formatKolkataIsoDate(now),
      });
      if (!safety.safe) {
        throw new PricingPublicationError(
          409,
          'UNSAFE_PRICING_RETIREMENT',
          safety.reason === 'FALLBACK_TO_OLDER'
            ? 'Cannot retire the currently effective pricing version because doing so would fall back to an older published version.'
            : 'Cannot retire the currently effective pricing version because no replacement version is currently effective.'
        );
      }
    }
  });

  const cooldownAllowed = await rateLimiter.checkRateLimit(
    `pricing-otp-cooldown:${params.actor.id}:${input.action}:${versionId}`,
    1,
    PRICING_OTP_RESEND_COOLDOWN_MS,
    now
  );
  if (!cooldownAllowed) {
    throw new PricingPublicationError(
      429,
      'OTP_RESEND_COOLDOWN',
      'Please wait before requesting another verification code.',
      { retryAfterSeconds: PRICING_OTP_RESEND_COOLDOWN_SECONDS }
    );
  }

  const windowAllowed = await rateLimiter.checkRateLimit(
    `pricing-otp-window:${params.actor.id}:${versionId}`,
    PRICING_OTP_WINDOW_MAX_REQUESTS,
    PRICING_OTP_WINDOW_MS,
    now
  );
  if (!windowAllowed) {
    throw new PricingPublicationError(
      429,
      'OTP_RATE_LIMITED',
      'Too many verification code requests for this pricing version. Please wait before trying again.',
      { retryAfterSeconds: PRICING_OTP_WINDOW_RETRY_AFTER_SECONDS }
    );
  }

  const challengeId = crypto.randomUUID();
  const otp = generatePricingOtp();
  const expiresAt = new Date(now.getTime() + PRICING_OTP_TTL_MS);
  const secret = getPricingOtpSecret(env);
  const otpHash = computePricingOtpHash(
    {
      challengeId,
      action: input.action,
      versionId,
      expectedRevision: input.revision,
      effectiveFrom: input.effectiveFrom,
      actorUserId: params.actor.id,
      sessionId,
      otp,
    },
    secret
  );

  const issued = await repository.transaction(async (tx) => {
    await assertTxActorAndSession(tx, params.actor.id, sessionId);
    const existing = await tx.lockVersionById(versionId);
    if (!existing) {
      throw new PricingPublicationError(
        404,
        'PRICING_VERSION_NOT_FOUND',
        'Pricing version not found.'
      );
    }
    if (existing.revision !== input.revision) {
      throw new PricingPublicationError(
        409,
        'STALE_PRICING_VERSION',
        'This pricing version has changed. Reload the latest version before requesting verification.',
        { currentRevision: existing.revision }
      );
    }

    await tx.invalidateActiveChallenges({
      actorUserId: params.actor.id,
      action: input.action,
      versionId,
      now,
    });

    const challenge = await tx.insertChallenge({
      challengeId,
      actorUserId: params.actor.id,
      sessionId,
      action: input.action,
      versionId,
      expectedRevision: input.revision,
      effectiveFrom: input.effectiveFrom,
      otpHash,
      expiresAt,
      attemptCount: 0,
      maxAttempts: PRICING_OTP_MAX_ATTEMPTS,
      lockedUntil: null,
      consumedAt: null,
      invalidatedAt: null,
    });

    return {
      challenge,
      offer: existing.offer,
    };
  });

  let dispatched: StepUpEmailSenderResult;
  try {
    dispatched = await sendStepUpEmail({
      to: email,
      actorName: params.actor.name,
      action: input.action,
      versionId,
      offer: issued.offer,
      revision: input.revision,
      effectiveFrom: input.effectiveFrom,
      otp,
      expiresAt,
      challengeId,
    });
  } catch {
    dispatched = { delivered: false, reason: 'send_threw' };
  }

  if (!dispatched.delivered) {
    await repository.invalidateChallengeById(challengeId, now);
    throw new PricingPublicationError(
      503,
      'STEP_UP_EMAIL_UNAVAILABLE',
      'Step-up verification email delivery is currently unavailable. Please try again later.'
    );
  }

  return {
    challengeId,
    action: input.action,
    versionId,
    revision: input.revision,
    effectiveFrom: input.effectiveFrom,
    expiresAt,
    deliveryChannel: 'EMAIL',
    maskedRecipient: maskRecipientEmail(email),
  };
}

type ChallengeVerificationGuardOutcome =
  | { ok: true }
  | {
      ok: false;
      statusCode: number;
      code: string;
      message: string;
      details?: Record<string, unknown>;
    };

/**
 * Two-Step Concurrency & Attempt-Tracking Design for Publication & Retirement:
 *
 * Step A (Committed Challenge Verification Guard):
 *   Runs in its own short DB transaction locking the challenge row (`FOR UPDATE`).
 *   If OTP verification fails, `attemptCount`, progressive `lockedUntil`, and
 *   `invalidatedAt` (when `attemptCount >= maxAttempts`) are written and COMMITTED
 *   before throwing `PricingPublicationError` — guaranteeing failed OTP attempts
 *   cannot be rolled back by an error throw.
 *
 * Step B (Atomic Publication / Retirement Transaction):
 *   Runs in a single DB transaction (`tx`) that:
 *     1. Locks target `pricing_versions` row (`FOR UPDATE`) — and for `RETIRE`,
 *        also locks same-offer `PUBLISHED` rows (`FOR UPDATE`) to prevent
 *        concurrent safe-retirement TOCTOU races.
 *     2. Re-verifies version status, revision, effective-date conflicts, and
 *        safe retirement policy (`Asia/Kolkata` effective date).
 *     3. Atomically consumes the challenge via conditional UPDATE (`WHERE
 *        consumed_at IS NULL AND invalidated_at IS NULL AND expires_at > now
 *        AND exact bindings ... RETURNING *`), preventing OTP replay and
 *        concurrent duplicate execution.
 *     4. Performs conditional `UPDATE pricing_versions` (`status = 'PUBLISHED'`
 *        or `status = 'RETIRED'` only, preserving `0018_dark_lizard.sql`
 *        immutability trigger compatibility on retirement).
 *     5. Inserts the mandatory audit record via `recordAuditTx(tx, ...)` in the
 *        same transaction. Any failure rolls back BOTH `pricing_versions` and
 *        challenge consumption (`consumed_at`).
 */
async function executePricingAction(
  params: {
    expectedAction: PricingPublicationAction;
    versionId: string;
    input: ExecutePricingPublicationInput;
    actor: PricingPublicationActor;
    requestId?: string;
  },
  deps: PricingPublicationDeps
): Promise<PricingVersionDetailsRow> {
  const versionId = params.versionId.trim();
  if (!versionId) {
    throw new PricingPublicationError(400, 'INVALID_VERSION_ID', 'Invalid pricing version ID.');
  }

  const parsedInput = executePricingPublicationSchema.safeParse(params.input);
  if (!parsedInput.success) {
    throw new PricingPublicationError(
      400,
      'INVALID_STEP_UP_PAYLOAD',
      parsedInput.error.issues[0]?.message || 'Invalid step-up verification payload.'
    );
  }

  const { sessionId } = assertAuthorizedActor(params.actor);
  const { env, now, repository } = await resolveDependencies(deps);
  const input = parsedInput.data;
  const secret = getPricingOtpSecret(env);

  // Step A: Committed Challenge Verification Guard
  const guardOutcome = await repository.transaction<ChallengeVerificationGuardOutcome>(
    async (tx) => {
      await assertTxActorAndSession(tx, params.actor.id, sessionId);

      const challenge = await tx.lockChallengeById(input.challengeId);
      if (
        !challenge ||
        challenge.actorUserId !== params.actor.id ||
        challenge.sessionId !== sessionId ||
        challenge.action !== params.expectedAction ||
        challenge.versionId !== versionId
      ) {
        return {
          ok: false,
          statusCode: 400,
          code: 'INVALID_STEP_UP_CHALLENGE',
          message: 'Invalid or expired verification challenge.',
        };
      }

      if (challenge.consumedAt !== null) {
        return {
          ok: false,
          statusCode: 409,
          code: 'STEP_UP_CHALLENGE_ALREADY_USED',
          message: 'This verification challenge has already been used. Request a new code.',
        };
      }

      if (challenge.invalidatedAt !== null) {
        return {
          ok: false,
          statusCode: 409,
          code: 'STEP_UP_CHALLENGE_INVALIDATED',
          message: 'This verification challenge is no longer valid. Request a new code.',
        };
      }

      if (challenge.expiresAt.getTime() <= now.getTime()) {
        return {
          ok: false,
          statusCode: 400,
          code: 'STEP_UP_CHALLENGE_EXPIRED',
          message: 'This verification challenge has expired. Request a new code.',
        };
      }

      if (challenge.attemptCount >= challenge.maxAttempts) {
        await tx.updateChallengeFailure({
          challengeId: challenge.challengeId,
          attemptCount: challenge.attemptCount,
          lockedUntil: challenge.lockedUntil,
          invalidatedAt: now,
        });
        return {
          ok: false,
          statusCode: 429,
          code: 'STEP_UP_CHALLENGE_LOCKED',
          message: 'Too many failed verification attempts. Request a new verification code.',
          details: { retryAfterSeconds: PRICING_OTP_WINDOW_RETRY_AFTER_SECONDS },
        };
      }

      const lockout = evaluateAccountLockout({
        failedAttempts: challenge.attemptCount,
        lockedUntil: challenge.lockedUntil,
        now,
      });
      if (lockout.locked) {
        return {
          ok: false,
          statusCode: 429,
          code: 'STEP_UP_CHALLENGE_LOCKED',
          message: 'Too many failed verification attempts. Please wait before trying again.',
          details: { retryAfterSeconds: lockout.retryAfterSeconds },
        };
      }

      if (challenge.expectedRevision !== input.revision) {
        return {
          ok: false,
          statusCode: 409,
          code: 'STALE_PRICING_VERSION',
          message:
            'The pricing version revision does not match this verification challenge. Reload and request a new code.',
        };
      }

      if (challenge.effectiveFrom !== input.effectiveFrom) {
        return {
          ok: false,
          statusCode: 409,
          code: 'STEP_UP_BINDING_MISMATCH',
          message:
            'The effective date does not match this verification challenge. Request a new verification code.',
        };
      }

      const isOtpValid = verifyPricingOtpHash(
        {
          challengeId: challenge.challengeId,
          action: params.expectedAction,
          versionId: challenge.versionId,
          expectedRevision: challenge.expectedRevision,
          effectiveFrom: challenge.effectiveFrom,
          actorUserId: challenge.actorUserId,
          sessionId: challenge.sessionId,
          otp: input.otp,
        },
        challenge.otpHash,
        secret
      );

      if (!isOtpValid) {
        const failure = computeNextOtpFailure({
          failedAttempts: challenge.attemptCount,
          now,
          maxAttempts: challenge.maxAttempts,
        });
        await tx.updateChallengeFailure({
          challengeId: challenge.challengeId,
          attemptCount: failure.failedAttempts,
          lockedUntil: failure.lockedUntil,
          invalidatedAt: failure.invalidateCode ? now : null,
        });

        if (failure.invalidateCode || failure.retryAfterSeconds > 0) {
          return {
            ok: false,
            statusCode: 429,
            code: 'STEP_UP_CHALLENGE_LOCKED',
            message: failure.invalidateCode
              ? 'Too many failed verification attempts. Request a new verification code.'
              : 'Too many failed verification attempts. Please wait before trying again.',
            details: {
              retryAfterSeconds:
                failure.retryAfterSeconds > 0
                  ? failure.retryAfterSeconds
                  : PRICING_OTP_WINDOW_RETRY_AFTER_SECONDS,
            },
          };
        }

        return {
          ok: false,
          statusCode: 400,
          code: 'INVALID_STEP_UP_OTP',
          message: 'Invalid verification code.',
        };
      }

      return { ok: true };
    }
  );

  if (!guardOutcome.ok) {
    throw new PricingPublicationError(
      guardOutcome.statusCode,
      guardOutcome.code,
      guardOutcome.message,
      guardOutcome.details
    );
  }

  // Step B: Atomic Publication / Retirement Transaction
  try {
    return await repository.transaction(async (tx) => {
      await assertTxActorAndSession(tx, params.actor.id, sessionId);

      const existing = await tx.lockVersionById(versionId);
      if (!existing) {
        throw new PricingPublicationError(
          404,
          'PRICING_VERSION_NOT_FOUND',
          'Pricing version not found.'
        );
      }

      if (existing.revision !== input.revision) {
        throw new PricingPublicationError(
          409,
          'STALE_PRICING_VERSION',
          'This pricing version was modified after verification was requested. Reload and request a new code.',
          { currentRevision: existing.revision }
        );
      }

      if (params.expectedAction === 'PUBLISH') {
        if (existing.status !== 'DRAFT') {
          throw new PricingPublicationError(
            409,
            'PRICING_VERSION_NOT_PUBLISHABLE',
            'Only draft pricing versions can be published.',
            { status: existing.status }
          );
        }
        assertPricingVersionStatusTransition('DRAFT', 'PUBLISHED');
        assertValidConfigurationForEffectiveDate(existing, input.effectiveFrom);

        const hasConflict = await tx.hasConflictingOfferEffectiveDate({
          offer: existing.offer,
          effectiveFrom: input.effectiveFrom,
          excludeVersionId: existing.versionId,
        });
        if (hasConflict) {
          throw new PricingPublicationError(
            409,
            'PRICING_VERSION_CONFLICT',
            'Another pricing version for this offer already uses that effective date.'
          );
        }
      } else {
        if (existing.status !== 'PUBLISHED') {
          throw new PricingPublicationError(
            409,
            'PRICING_VERSION_NOT_RETIREABLE',
            'Only published pricing versions can be retired.',
            { status: existing.status }
          );
        }
        assertPricingVersionStatusTransition('PUBLISHED', 'RETIRED');
        if (existing.effectiveFrom !== input.effectiveFrom) {
          throw new PricingPublicationError(
            409,
            'PRICING_VERSION_CONFLICT',
            'Retirement effective date must match the published pricing version.'
          );
        }

        const publishedSameOffer = await tx.listPublishedByOfferForUpdate(existing.offer);
        const safety = evaluateSafePricingRetirement({
          target: existing,
          publishedSameOfferVersions: publishedSameOffer,
          asOfDate: formatKolkataIsoDate(now),
        });
        if (!safety.safe) {
          throw new PricingPublicationError(
            409,
            'UNSAFE_PRICING_RETIREMENT',
            safety.reason === 'FALLBACK_TO_OLDER'
              ? 'Cannot retire the currently effective pricing version because doing so would fall back to an older published version.'
              : 'Cannot retire the currently effective pricing version because no replacement version is currently effective.'
          );
        }
      }

      const consumed = await tx.consumeChallenge({
        challengeId: input.challengeId,
        actorUserId: params.actor.id,
        sessionId,
        action: params.expectedAction,
        versionId,
        expectedRevision: input.revision,
        effectiveFrom: input.effectiveFrom,
        now,
      });
      if (!consumed) {
        throw new PricingPublicationError(
          409,
          'STEP_UP_CHALLENGE_UNUSABLE',
          'Verification challenge could not be consumed because it was already used, invalidated, or expired.'
        );
      }

      const updated =
        params.expectedAction === 'PUBLISH'
          ? await tx.publishVersion({
              versionId,
              expectedRevision: input.revision,
              effectiveFrom: input.effectiveFrom,
              publishedByUserId: params.actor.id,
              publishedAt: now,
            })
          : await tx.retireVersion({
              versionId,
              expectedRevision: input.revision,
            });

      if (!updated) {
        throw new PricingPublicationError(
          409,
          'PRICING_VERSION_CONFLICT',
          'Pricing version state changed concurrently. Reload and try again.'
        );
      }

      if (params.expectedAction === 'PUBLISH') {
        await recordAuditTx(tx.auditExecutor, {
          organizationId: params.actor.organizationId,
          actorUserId: params.actor.id,
          actorName: params.actor.name,
          actorRole: params.actor.role,
          action: 'PRICING_VERSION_PUBLISHED',
          entityType: 'PRICING_VERSION',
          entityId: updated.versionId,
          metadata: {
            previousStatus: 'DRAFT',
            newStatus: 'PUBLISHED',
            offer: updated.offer,
            revision: updated.revision,
            effectiveFrom: updated.effectiveFrom,
            publishedAt: (updated.publishedAt ?? now).toISOString(),
            challengeId: input.challengeId,
            requestId: params.requestId ?? null,
          },
        });
      } else {
        await recordAuditTx(tx.auditExecutor, {
          organizationId: params.actor.organizationId,
          actorUserId: params.actor.id,
          actorName: params.actor.name,
          actorRole: params.actor.role,
          action: 'PRICING_VERSION_RETIRED',
          entityType: 'PRICING_VERSION',
          entityId: updated.versionId,
          metadata: {
            previousStatus: 'PUBLISHED',
            newStatus: 'RETIRED',
            offer: updated.offer,
            revision: updated.revision,
            effectiveFrom: updated.effectiveFrom,
            retiredAt: now.toISOString(),
            challengeId: input.challengeId,
            requestId: params.requestId ?? null,
          },
        });
      }

      const creator =
        updated.createdByUserId === params.actor.id
          ? { id: params.actor.id, name: params.actor.name }
          : (await tx.findUserSummary(updated.createdByUserId)) ?? {
              id: updated.createdByUserId,
              name: 'Platform Admin',
            };

      const publisher =
        updated.publishedByUserId === null
          ? null
          : updated.publishedByUserId === params.actor.id
            ? { id: params.actor.id, name: params.actor.name }
            : (await tx.findUserSummary(updated.publishedByUserId)) ?? {
                id: updated.publishedByUserId,
                name: 'Platform Admin',
              };

      return toDetailsRow(updated, creator, publisher);
    });
  } catch (error) {
    if (error instanceof PricingPublicationError) {
      throw error;
    }
    if (isUniqueConstraintViolation(error)) {
      throw new PricingPublicationError(
        409,
        'PRICING_VERSION_CONFLICT',
        'Another pricing version for this offer already uses that effective date.'
      );
    }
    throw error;
  }
}

export async function publishPricingVersion(
  params: {
    versionId: string;
    input: ExecutePricingPublicationInput;
    actor: PricingPublicationActor;
    requestId?: string;
  },
  deps: PricingPublicationDeps = {}
): Promise<PricingVersionDetailsRow> {
  return executePricingAction(
    {
      expectedAction: 'PUBLISH',
      versionId: params.versionId,
      input: params.input,
      actor: params.actor,
      requestId: params.requestId,
    },
    deps
  );
}

export async function retirePricingVersion(
  params: {
    versionId: string;
    input: ExecutePricingPublicationInput;
    actor: PricingPublicationActor;
    requestId?: string;
  },
  deps: PricingPublicationDeps = {}
): Promise<PricingVersionDetailsRow> {
  return executePricingAction(
    {
      expectedAction: 'RETIRE',
      versionId: params.versionId,
      input: params.input,
      actor: params.actor,
      requestId: params.requestId,
    },
    deps
  );
}

export async function cleanupExpiredPricingChallenges(
  now: Date = new Date(),
  retentionMs: number = PRICING_OTP_RETENTION_MS,
  repository: Pick<PricingPublicationRepository, 'deleteChallengesPastRetention'> =
    createDbPricingPublicationRepository()
): Promise<number> {
  if (!Number.isFinite(retentionMs) || retentionMs < 0) {
    throw new RangeError('retentionMs must be a non-negative finite number.');
  }
  const cutoff = new Date(now.getTime() - retentionMs);
  return repository.deleteChallengesPastRetention(cutoff);
}
