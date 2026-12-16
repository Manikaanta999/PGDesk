import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { isEmailChannelAllowedForCategory } from './notificationPolicy.ts';
import { logServerError } from './safeLogger.ts';

export type OutboxChannel = 'EMAIL' | 'WHATSAPP' | 'IN_APP';
export type OutboxNotificationType =
  | 'RENT_REMINDER'
  | 'INVOICE_ISSUED'
  | 'PAYMENT_RECEIPT'
  | 'COMPLAINT_UPDATE'
  | 'NOTICE_BROADCAST'
  | 'OWNER_INVITATION'
  | 'TENANT_INVITATION'
  | 'TENANT_ADMISSION'
  | 'AUTH_OTP'
  | 'PASSWORD_RESET'
  | 'SUBSCRIPTION_ALERT';

export interface EnqueueOutboxNotificationInput {
  organizationId: number;
  propertyId?: number | null;
  tenantId?: number | null;
  userId?: number | null;
  invoiceId?: number | null;
  channel: OutboxChannel;
  notificationType: OutboxNotificationType;
  idempotencyKey: string;
  payloadJson?: Record<string, unknown> | null;
  now?: Date;
}

export type OutboxExecutor = Pick<typeof db, 'insert' | 'select'>;

export function formatIstTimestamp(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

export async function enqueueOutboxNotificationTx(
  tx: Pick<typeof db, 'insert'>,
  input: EnqueueOutboxNotificationInput
): Promise<number | null> {
  if (!isEmailChannelAllowedForCategory(input.channel, input.notificationType)) {
    return null;
  }
  const now = input.now ?? new Date();
  const [inserted] = await tx
    .insert(schema.notificationOutbox)
    .values({
      organizationId: input.organizationId,
      propertyId: input.propertyId ?? null,
      tenantId: input.tenantId ?? null,
      userId: input.userId ?? null,
      invoiceId: input.invoiceId ?? null,
      channel: input.channel,
      notificationType: input.notificationType,
      idempotencyKey: input.idempotencyKey,
      payload: null,
      payloadJson: input.payloadJson ?? null,
      status: 'PENDING',
      attemptCount: 0,
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({
      target: [schema.notificationOutbox.organizationId, schema.notificationOutbox.idempotencyKey],
    })
    .returning({ id: schema.notificationOutbox.id });

  return inserted?.id ?? null;
}

export async function enqueueOutboxNotificationSafe(
  input: EnqueueOutboxNotificationInput,
  executor: Pick<typeof db, 'insert'> = db
): Promise<number | null> {
  try {
    return await enqueueOutboxNotificationTx(executor, input);
  } catch (err) {
    logServerError('outbox.enqueue_failed', err, {
      organizationId: input.organizationId,
      context: {
        channel: input.channel,
        notificationType: input.notificationType,
        idempotencyKey: input.idempotencyKey,
      },
    });
    return null;
  }
}

export async function isEmailAddressSuppressedInOutbox(
  email: string,
  executor: Pick<typeof db, 'select'> = db
): Promise<boolean> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  try {
    const rows = await executor
      .select({
        id: schema.notificationOutbox.id,
      })
      .from(schema.notificationOutbox)
      .where(
        and(
          eq(schema.notificationOutbox.channel, 'EMAIL'),
          eq(schema.notificationOutbox.status, 'FAILED'),
          inArray(schema.notificationOutbox.providerErrorCode, ['BOUNCED', 'COMPLAINED', 'SUPPRESSED']),
          sql`lower(trim(coalesce(${schema.notificationOutbox.payloadJson}->>'recipient', ''))) = ${normalized}`
        )
      )
      .limit(1);

    return rows.length > 0;
  } catch {
    return false;
  }
}
