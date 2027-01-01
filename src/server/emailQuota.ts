import crypto from 'node:crypto';
import { and, count, eq, gte, inArray, isNull, lt, min, ne, or, sql } from 'drizzle-orm';
import type { db as DbType } from '../db/index.ts';
import * as schema from '../db/schema.ts';
import { isLocalAuthTestMode } from '../lib/authTestMode.ts';

async function getDefaultDb(): Promise<typeof DbType> {
  const mod = await import('../db/index.ts');
  return mod.db;
}

export const PLATFORM_EMAIL_DAILY_LIMIT = 100;
export const ORG_TENANT_INVITE_DAILY_LIMIT = 100;
export const EMAIL_QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;
export const EMAIL_RESERVATION_STALE_MS = 3 * 60 * 1000;

export type EmailDeliveryType =
  | 'TENANT_INVITATION'
  | 'OWNER_INVITATION'
  | 'MANAGER_INVITATION'
  | 'AUTH_OTP'
  | 'PASSWORD_RESET'
  | 'SECURITY_ALERT'
  | 'OUTBOX'
  | 'OTHER';

export type EmailQuotaScope = 'PLATFORM' | 'ORGANIZATION';

export class EmailDailyQuotaExceededError extends Error {
  readonly status = 429;
  readonly code: 'PLATFORM_EMAIL_DAILY_LIMIT_REACHED' | 'ORG_INVITATION_DAILY_LIMIT_REACHED';
  readonly scope: EmailQuotaScope;
  readonly limit: number;
  readonly used: number;
  readonly remaining: number;
  readonly resetsAt: string | null;

  constructor(params: {
    scope: EmailQuotaScope;
    limit: number;
    used: number;
    remaining: number;
    resetsAt: string | null;
    message?: string;
  }) {
    super(
      params.message ||
        (params.scope === 'PLATFORM'
          ? `Platform 24-hour email limit reached (${params.used}/${params.limit} emails sent in the last 24 hours). Please try again later.`
          : `Organization 24-hour invitation limit reached (${params.used}/${params.limit} invitations sent in the last 24 hours). Please try again later.`)
    );
    this.name = 'EmailDailyQuotaExceededError';
    this.code =
      params.scope === 'PLATFORM'
        ? 'PLATFORM_EMAIL_DAILY_LIMIT_REACHED'
        : 'ORG_INVITATION_DAILY_LIMIT_REACHED';
    this.scope = params.scope;
    this.limit = params.limit;
    this.used = params.used;
    this.remaining = params.remaining;
    this.resetsAt = params.resetsAt;
  }
}

export interface EmailAndInviteQuotaStatus {
  platformLimit: number;
  platformUsed24h: number;
  platformRemaining24h: number;
  platformResetsAt: string | null;
  orgLimit: number;
  orgUsed24h: number;
  orgRemaining24h: number;
  orgResetsAt: string | null;
  effectiveRemaining: number;
}

export interface EmailQuotaDbExecutor {
  select: typeof DbType.select;
  insert: typeof DbType.insert;
  update: typeof DbType.update;
  execute?: typeof DbType.execute;
  transaction: typeof DbType.transaction;
}

/**
 * Detect whether a real Postgres connection is expected in the current process.
 * Unit tests that delete DATABASE_URL or set dummy SQL_DB_NAME *_unused bypass DB quota queries
 * unless an explicit executor is passed.
 */
export function hasQuotaDatabaseConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  if (isLocalAuthTestMode(env)) {
    return Boolean(env.PGDESK_AUTH_TEST_DATABASE_URL?.trim());
  }
  if (env.DATABASE_URL?.trim()) return true;
  const host = env.SQL_HOST?.trim();
  const dbName = env.SQL_DB_NAME?.trim();
  const port = env.SQL_PORT?.trim();
  if (!host || !dbName || dbName.endsWith('_unused') || port === '1') {
    return false;
  }
  return Boolean(env.SQL_USER?.trim() && env.SQL_PASSWORD !== undefined);
}

export function hashRecipientEmail(email: string): string {
  return crypto
    .createHash('sha256')
    .update(email.trim().toLowerCase())
    .digest('hex');
}

async function acquirePlatformQuotaLock(tx: Pick<EmailQuotaDbExecutor, 'execute'>): Promise<void> {
  if (typeof tx.execute !== 'function') return;
  try {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('pgmantra_platform_email_quota_24h'))`);
  } catch {
    // Non-Postgres or mocked executors may omit pg_advisory_xact_lock
  }
}

async function acquireOrgInviteQuotaLock(
  tx: Pick<EmailQuotaDbExecutor, 'execute'>,
  organizationId: number
): Promise<void> {
  if (typeof tx.execute !== 'function') return;
  try {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('pgmantra_org_invite_quota_24h'), ${organizationId})`
    );
  } catch {
    // Non-Postgres or mocked executors may omit pg_advisory_xact_lock
  }
}

function toResetIso(oldestCreatedAt: Date | string | null | undefined, now: Date): string | null {
  if (!oldestCreatedAt) return null;
  const date = oldestCreatedAt instanceof Date ? oldestCreatedAt : new Date(oldestCreatedAt);
  if (Number.isNaN(date.getTime())) return null;
  const reset = new Date(date.getTime() + EMAIL_QUOTA_WINDOW_MS);
  return reset.getTime() > now.getTime() ? reset.toISOString() : null;
}

async function readPlatformEmailUsageInTx(
  tx: Pick<EmailQuotaDbExecutor, 'select'>,
  now: Date
): Promise<{ used: number; remaining: number; resetsAt: string | null }> {
  const windowStart = new Date(now.getTime() - EMAIL_QUOTA_WINDOW_MS);
  const staleReservationCutoff = new Date(now.getTime() - EMAIL_RESERVATION_STALE_MS);

  const [agg] = await tx
    .select({
      used: count(),
      oldestAt: min(schema.emailDeliveryLogs.createdAt),
    })
    .from(schema.emailDeliveryLogs)
    .where(
      and(
        gte(schema.emailDeliveryLogs.createdAt, windowStart),
        or(
          eq(schema.emailDeliveryLogs.status, 'SENT'),
          and(
            eq(schema.emailDeliveryLogs.status, 'RESERVED'),
            gte(schema.emailDeliveryLogs.createdAt, staleReservationCutoff)
          )
        )
      )
    );

  const used = Number(agg?.used ?? 0);
  const remaining = Math.max(0, PLATFORM_EMAIL_DAILY_LIMIT - used);
  return {
    used,
    remaining,
    resetsAt: used > 0 ? toResetIso(agg?.oldestAt, now) : null,
  };
}

async function readOrgTenantInviteUsageInTx(
  tx: Pick<EmailQuotaDbExecutor, 'select'>,
  organizationId: number,
  now: Date
): Promise<{ used: number; remaining: number; resetsAt: string | null }> {
  const windowStart = new Date(now.getTime() - EMAIL_QUOTA_WINDOW_MS);

  const [agg] = await tx
    .select({
      used: count(),
      oldestAt: min(schema.invitations.createdAt),
    })
    .from(schema.invitations)
    .where(
      and(
        eq(schema.invitations.organizationId, organizationId),
        eq(schema.invitations.role, 'TENANT'),
        gte(schema.invitations.createdAt, windowStart),
        or(
          isNull(schema.invitations.idempotencyKey),
          ne(schema.invitations.idempotencyKey, 'delivery-failed')
        )
      )
    );

  const used = Number(agg?.used ?? 0);
  const remaining = Math.max(0, ORG_TENANT_INVITE_DAILY_LIMIT - used);
  return {
    used,
    remaining,
    resetsAt: used > 0 ? toResetIso(agg?.oldestAt, now) : null,
  };
}

export async function getEmailAndInviteQuotaStatus(params: {
  organizationId: number;
  database?: EmailQuotaDbExecutor;
  now?: Date;
  emailDeliveryActive?: boolean;
}): Promise<EmailAndInviteQuotaStatus> {
  const now = params.now ?? new Date();
  const executor =
    params.database ?? (hasQuotaDatabaseConfigured() ? await getDefaultDb() : null);

  if (!executor) {
    return {
      platformLimit: PLATFORM_EMAIL_DAILY_LIMIT,
      platformUsed24h: 0,
      platformRemaining24h: PLATFORM_EMAIL_DAILY_LIMIT,
      platformResetsAt: null,
      orgLimit: ORG_TENANT_INVITE_DAILY_LIMIT,
      orgUsed24h: 0,
      orgRemaining24h: ORG_TENANT_INVITE_DAILY_LIMIT,
      orgResetsAt: null,
      effectiveRemaining: ORG_TENANT_INVITE_DAILY_LIMIT,
    };
  }

  const [platformUsage, orgUsage] = await Promise.all([
    readPlatformEmailUsageInTx(executor, now),
    readOrgTenantInviteUsageInTx(executor, params.organizationId, now),
  ]);

  const countPlatform = params.emailDeliveryActive !== false;
  return {
    platformLimit: PLATFORM_EMAIL_DAILY_LIMIT,
    platformUsed24h: platformUsage.used,
    platformRemaining24h: platformUsage.remaining,
    platformResetsAt: platformUsage.resetsAt,
    orgLimit: ORG_TENANT_INVITE_DAILY_LIMIT,
    orgUsed24h: orgUsage.used,
    orgRemaining24h: orgUsage.remaining,
    orgResetsAt: orgUsage.resetsAt,
    effectiveRemaining: countPlatform
      ? Math.min(orgUsage.remaining, platformUsage.remaining)
      : orgUsage.remaining,
  };
}

export async function assertOrgAndPlatformInviteCapacity(params: {
  organizationId: number;
  requestedCount: number;
  emailDeliveryActive: boolean;
  database?: EmailQuotaDbExecutor;
  now?: Date;
}): Promise<EmailAndInviteQuotaStatus> {
  const status = await getEmailAndInviteQuotaStatus({
    organizationId: params.organizationId,
    database: params.database,
    now: params.now,
    emailDeliveryActive: params.emailDeliveryActive,
  });

  if (params.requestedCount > status.orgRemaining24h) {
    throw new EmailDailyQuotaExceededError({
      scope: 'ORGANIZATION',
      limit: status.orgLimit,
      used: status.orgUsed24h,
      remaining: status.orgRemaining24h,
      resetsAt: status.orgResetsAt,
      message:
        status.orgRemaining24h === 0
          ? `Your hostel has reached the daily limit of ${status.orgLimit} student invitations per 24 hours.`
          : `You selected ${params.requestedCount} students, but your hostel only has ${status.orgRemaining24h} of ${status.orgLimit} invitations left in this 24-hour window.`,
    });
  }

  if (params.emailDeliveryActive && params.requestedCount > status.platformRemaining24h) {
    throw new EmailDailyQuotaExceededError({
      scope: 'PLATFORM',
      limit: status.platformLimit,
      used: status.platformUsed24h,
      remaining: status.platformRemaining24h,
      resetsAt: status.platformResetsAt,
      message:
        status.platformRemaining24h === 0
          ? `Platform daily email limit (${status.platformLimit} emails per 24 hours across PGMantra) has been reached. Please try again after reset.`
          : `Platform email capacity only has ${status.platformRemaining24h} of ${status.platformLimit} emails remaining for the next 24 hours. Please select at most ${status.platformRemaining24h} students.`,
    });
  }

  return status;
}

export async function reservePlatformEmailSlot(params: {
  recipientEmail: string;
  emailType?: EmailDeliveryType;
  organizationId?: number | null;
  actorUserId?: number | null;
  channel?: 'resend' | 'webhook';
  database?: EmailQuotaDbExecutor;
  now?: Date;
}): Promise<
  | { allowed: true; reservationId: number | null; remainingAfter: number }
  | { allowed: false; limit: number; used: number; remaining: number; resetsAt: string | null }
> {
  const executor =
    params.database ?? (hasQuotaDatabaseConfigured() ? await getDefaultDb() : null);
  if (!executor) {
    return { allowed: true, reservationId: null, remainingAfter: PLATFORM_EMAIL_DAILY_LIMIT };
  }

  const now = params.now ?? new Date();
  const recipientHash = hashRecipientEmail(params.recipientEmail);
  const channel = params.channel ?? 'resend';
  const emailType = params.emailType ?? 'OTHER';

  return executor.transaction(async (tx) => {
    await acquirePlatformQuotaLock(tx);

    // Expire any stale abandoned reservations older than 3 minutes so crashed sends don't wedge quota.
    const staleCutoff = new Date(now.getTime() - EMAIL_RESERVATION_STALE_MS);
    await tx
      .update(schema.emailDeliveryLogs)
      .set({
        status: 'FAILED',
        errorCode: 'RESERVATION_EXPIRED',
        updatedAt: now,
      })
      .where(
        and(
          eq(schema.emailDeliveryLogs.status, 'RESERVED'),
          lt(schema.emailDeliveryLogs.createdAt, staleCutoff)
        )
      );

    const usage = await readPlatformEmailUsageInTx(tx, now);
    if (usage.remaining <= 0) {
      return {
        allowed: false as const,
        limit: PLATFORM_EMAIL_DAILY_LIMIT,
        used: usage.used,
        remaining: 0,
        resetsAt: usage.resetsAt,
      };
    }

    const [inserted] = await tx
      .insert(schema.emailDeliveryLogs)
      .values({
        organizationId: params.organizationId ?? null,
        actorUserId: params.actorUserId ?? null,
        recipientHash,
        emailType,
        channel,
        status: 'RESERVED',
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: schema.emailDeliveryLogs.id });

    return {
      allowed: true as const,
      reservationId: inserted?.id ?? null,
      remainingAfter: Math.max(0, usage.remaining - 1),
    };
  });
}

export async function finalizePlatformEmailSlot(params: {
  reservationId: number | null | undefined;
  status: 'SENT' | 'FAILED';
  channel?: 'resend' | 'webhook';
  providerMessageId?: string;
  errorCode?: string;
  database?: EmailQuotaDbExecutor;
  now?: Date;
}): Promise<void> {
  if (!params.reservationId) return;
  const executor =
    params.database ?? (hasQuotaDatabaseConfigured() ? await getDefaultDb() : null);
  if (!executor) return;

  const now = params.now ?? new Date();
  await executor
    .update(schema.emailDeliveryLogs)
    .set({
      status: params.status,
      ...(params.channel ? { channel: params.channel } : {}),
      ...(params.providerMessageId !== undefined ? { providerMessageId: params.providerMessageId } : {}),
      ...(params.errorCode !== undefined ? { errorCode: params.errorCode } : {}),
      updatedAt: now,
    })
    .where(
      and(
        eq(schema.emailDeliveryLogs.id, params.reservationId),
        inArray(schema.emailDeliveryLogs.status, ['RESERVED', 'FAILED'])
      )
    );
}

export async function runWithOrgInviteQuotaLock<T>(
  organizationId: number,
  fn: (tx: EmailQuotaDbExecutor) => Promise<T>,
  database?: EmailQuotaDbExecutor
): Promise<T> {
  const executor = database ?? (await getDefaultDb());
  return executor.transaction(async (tx) => {
    await acquireOrgInviteQuotaLock(tx, organizationId);
    return fn(tx as unknown as EmailQuotaDbExecutor);
  });
}
