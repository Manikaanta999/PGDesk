import { and, asc, eq } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { enqueueOutboxNotificationSafe } from './transactionalOutbox.ts';

export type SubscriptionAlertEventKind =
  | 'PAYMENT_RECEIPT'
  | 'PAYMENT_FAILURE'
  | 'RENEWAL_REMINDER'
  | 'RENEWAL_CONFIRMATION'
  | 'EXPIRY_WARNING'
  | 'EXPIRED'
  | 'BILLING_ALERT';

export interface EnqueueSubscriptionWhatsAppAlertInput {
  organizationId: number;
  organizationName: string;
  eventKind: SubscriptionAlertEventKind;
  idempotencyKey: string;
  invoiceNumber?: string | null;
  amountRupees?: string | null;
  paidDate?: string | null;
  billingPeriod?: string | null;
  expiresAt?: string | null;
  expiredAt?: string | null;
  daysLeft?: number | null;
  reason?: string | null;
  now?: Date;
}

export async function resolveOrganizationOwnerWhatsAppTarget(
  organizationId: number
): Promise<{ userId: number; phone: string | null } | null> {
  const owners = await db
    .select({
      id: schema.users.id,
      phone: schema.users.phone,
    })
    .from(schema.users)
    .where(
      and(
        eq(schema.users.organizationId, organizationId),
        eq(schema.users.role, 'OWNER'),
        eq(schema.users.isActive, true)
      )
    )
    .orderBy(asc(schema.users.id))
    .limit(10);

  if (!owners.length) return null;
  const withPhone = owners.find((owner) => Boolean(owner.phone && owner.phone.trim()));
  const selected = withPhone ?? owners[0];
  return {
    userId: selected.id,
    phone: selected.phone?.trim() || null,
  };
}

/**
 * Enqueues a platform-to-owner subscription notification exclusively on WhatsApp.
 * Never uses Email, never uses tenant channels, and is always tagged for PGMantra's
 * own platform WABA (`routePolicy: 'PLATFORM_ONLY'`).
 */
export async function enqueueSubscriptionWhatsAppAlertSafe(
  input: EnqueueSubscriptionWhatsAppAlertInput,
  deps: {
    resolveOwner?: typeof resolveOrganizationOwnerWhatsAppTarget;
    enqueueOutbox?: typeof enqueueOutboxNotificationSafe;
  } = {}
): Promise<number | null> {
  const resolveOwner = deps.resolveOwner ?? resolveOrganizationOwnerWhatsAppTarget;
  const enqueueOutbox = deps.enqueueOutbox ?? enqueueOutboxNotificationSafe;

  const owner = await resolveOwner(input.organizationId);
  return enqueueOutbox({
    organizationId: input.organizationId,
    userId: owner?.userId ?? null,
    tenantId: null,
    channel: 'WHATSAPP',
    notificationType: 'SUBSCRIPTION_ALERT',
    idempotencyKey: input.idempotencyKey,
    now: input.now,
    payloadJson: {
      ...(owner?.phone ? { recipient: owner.phone } : {}),
      routePolicy: 'PLATFORM_ONLY',
      eventKind: input.eventKind,
      organizationName: input.organizationName,
      ...(input.invoiceNumber ? { invoiceNumber: input.invoiceNumber } : {}),
      ...(input.amountRupees ? { amountRupees: input.amountRupees } : {}),
      ...(input.paidDate ? { paidDate: input.paidDate } : {}),
      ...(input.billingPeriod ? { billingPeriod: input.billingPeriod } : {}),
      ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
      ...(input.expiredAt ? { expiredAt: input.expiredAt } : {}),
      ...(typeof input.daysLeft === 'number' ? { daysLeft: input.daysLeft } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
    },
  });
}
