import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';

export type WhatsappReceiptDeliveryStatus =
  | 'NOT_SENT'
  | 'PENDING'
  | 'QUEUED'
  | 'PROCESSING'
  | 'UNKNOWN'
  | 'SENT'
  | 'DELIVERED'
  | 'READ'
  | 'FAILED'
  | 'SKIPPED';

export interface WhatsappReceiptStatusSummary {
  enabled: boolean;
  status: WhatsappReceiptDeliveryStatus;
  receiptNumber: string;
  outboxId: number | null;
  reason: string | null;
  canRetry: boolean;
}

export interface PaymentReceiptBreakdown {
  receiptNumber: string;
  tenantName: string;
  propertyName: string;
  invoiceNumber: string;
  totalRent: number;
  previouslyPaid: number;
  amountReceived: number;
  remainingBalance: number;
  paidDate: string;
  paymentMethod: string;
}

export interface OutboxReceiptRowLike {
  id: number;
  idempotencyKey: string;
  status: string;
  lastError: string | null;
  providerErrorCode: string | null;
}

export function getIstTodayYmd(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

export function paymentReceiptOutboxKey(paymentId: number, channel: 'wa' | 'in_app' = 'wa'): string {
  return `payment-receipt:${paymentId}:${channel}`;
}

export function normalizeReceiptOutboxStatus(rawStatus?: string | null): WhatsappReceiptDeliveryStatus {
  const upper = String(rawStatus || '').trim().toUpperCase();
  switch (upper) {
    case 'PENDING':
    case 'QUEUED':
    case 'PROCESSING':
    case 'UNKNOWN':
    case 'SENT':
    case 'DELIVERED':
    case 'READ':
    case 'FAILED':
    case 'SKIPPED':
    case 'NOT_SENT':
      return upper;
    default:
      return 'NOT_SENT';
  }
}

export function isReceiptSentOrDelivered(status: WhatsappReceiptDeliveryStatus): boolean {
  return status === 'SENT' || status === 'DELIVERED' || status === 'READ';
}

export function isReceiptInFlight(status: WhatsappReceiptDeliveryStatus): boolean {
  return status === 'PENDING' || status === 'QUEUED' || status === 'PROCESSING' || status === 'UNKNOWN';
}

export function buildPaymentReceiptBreakdown(input: {
  paymentId: number;
  invoiceAmount: number;
  previouslyPaid: number;
  amountReceived: number;
  paidDate: string;
  paymentMethod: string;
  tenantName?: string | null;
  propertyName?: string | null;
  invoiceNumber: string;
}): PaymentReceiptBreakdown {
  const receiptNumber = `RCPT-${input.paymentId}`;
  const totalRent = Math.max(0, Math.round(input.invoiceAmount));
  const previouslyPaid = Math.max(0, Math.round(input.previouslyPaid));
  const amountReceived = Math.max(0, Math.round(input.amountReceived));
  const remainingBalance = Math.max(0, totalRent - previouslyPaid - amountReceived);

  return {
    receiptNumber,
    tenantName: input.tenantName?.trim() || 'Resident',
    propertyName: input.propertyName?.trim() || 'PG Residence',
    invoiceNumber: input.invoiceNumber,
    totalRent,
    previouslyPaid,
    amountReceived,
    remainingBalance,
    paidDate: input.paidDate,
    paymentMethod: input.paymentMethod,
  };
}

export function buildPaymentReceiptNotificationContent(breakdown: PaymentReceiptBreakdown) {
  const inr = (value: number) => `₹${value.toLocaleString('en-IN')}`;
  const isPartial = breakdown.remainingBalance > 0;
  const subject = isPartial
    ? `Partial payment received: ${inr(breakdown.amountReceived)} (Balance ${inr(breakdown.remainingBalance)})`
    : `Payment received: ${inr(breakdown.amountReceived)} (Paid in full)`;

  const body =
    `Receipt ${breakdown.receiptNumber} for ${breakdown.invoiceNumber} (${breakdown.propertyName}): ` +
    `Received ${inr(breakdown.amountReceived)} via ${breakdown.paymentMethod} on ${breakdown.paidDate}. ` +
    `Total rent: ${inr(breakdown.totalRent)}, Previously paid: ${inr(breakdown.previouslyPaid)}, ` +
    `Remaining balance: ${inr(breakdown.remainingBalance)}.`;

  return { subject, body };
}

function formatWhatsappReceiptOutboxReason(
  lastError: string | null | undefined,
  providerErrorCode: string | null | undefined
): string | null {
  if (lastError === 'WHATSAPP_AUTOMATION_OFF') {
    return 'WhatsApp automation is OFF. Share receipt manually for free.';
  }
  if (lastError === 'WHATSAPP_AUTOMATION_TRIGGER_DISABLED') {
    return 'Payment receipt automation trigger is turned off in Settings.';
  }
  return lastError || (providerErrorCode ? `Provider error ${providerErrorCode}` : null);
}

export function mapOutboxRowToWhatsappReceipt(input: {
  paymentId: number;
  source?: string | null;
  approvalStatus?: string | null;
  isReversed: boolean;
  outboxRow?: OutboxReceiptRowLike | null;
  tenantPhone?: string | null;
  whatsappConsent?: boolean | null;
  whatsappOptOutAt?: Date | string | null;
}): WhatsappReceiptStatusSummary {
  const receiptNumber = `RCPT-${input.paymentId}`;
  const row = input.outboxRow ?? null;
  const hasEligibility =
    Boolean(input.tenantPhone && input.tenantPhone.trim()) &&
    Boolean(input.whatsappConsent) &&
    !input.whatsappOptOutAt;
  const isRetryablePayment =
    !input.isReversed &&
    (input.approvalStatus ?? 'APPROVED') === 'APPROVED' &&
    (input.source ?? 'NORMAL') === 'NORMAL';

  if (row) {
    const status = normalizeReceiptOutboxStatus(row.status);
    const reason = input.isReversed
      ? 'Payment has been reversed.'
      : formatWhatsappReceiptOutboxReason(row.lastError, row.providerErrorCode);
    return {
      enabled: true,
      status,
      receiptNumber,
      outboxId: row.id,
      reason,
      canRetry:
        isRetryablePayment &&
        hasEligibility &&
        (status === 'FAILED' || status === 'SKIPPED' || status === 'NOT_SENT'),
    };
  }

  let reason: string | null = null;
  if (input.isReversed) {
    reason = 'Payment has been reversed.';
  } else if ((input.source ?? 'NORMAL') === 'HISTORICAL_IMPORT') {
    reason = 'Historical import record; WhatsApp receipt not sent.';
  } else if ((input.source ?? 'NORMAL') === 'REVERSAL') {
    reason = 'Reversal entry.';
  } else if (!input.tenantPhone?.trim()) {
    reason = 'Tenant phone number missing.';
  } else if (input.whatsappOptOutAt) {
    reason = 'Tenant opted out of WhatsApp notifications.';
  } else if (!input.whatsappConsent) {
    reason = 'Tenant WhatsApp consent not enabled.';
  }

  return {
    enabled: false,
    status: 'NOT_SENT',
    receiptNumber,
    outboxId: null,
    reason,
    canRetry: isRetryablePayment && hasEligibility,
  };
}

export async function loadWhatsappReceiptOutboxMap(
  database: Pick<typeof db, 'select'>,
  organizationId: number,
  paymentIds: number[]
): Promise<Map<number, OutboxReceiptRowLike>> {
  const map = new Map<number, OutboxReceiptRowLike>();
  if (paymentIds.length === 0) return map;

  const keyToPaymentId = new Map<string, number>();
  const keys: string[] = [];
  for (const paymentId of paymentIds) {
    const key = paymentReceiptOutboxKey(paymentId, 'wa');
    keyToPaymentId.set(key, paymentId);
    keys.push(key);
  }

  const rows = await database
    .select({
      id: schema.notificationOutbox.id,
      idempotencyKey: schema.notificationOutbox.idempotencyKey,
      status: schema.notificationOutbox.status,
      lastError: schema.notificationOutbox.lastError,
      providerErrorCode: schema.notificationOutbox.providerErrorCode,
    })
    .from(schema.notificationOutbox)
    .where(
      and(
        eq(schema.notificationOutbox.organizationId, organizationId),
        eq(schema.notificationOutbox.channel, 'WHATSAPP'),
        inArray(schema.notificationOutbox.idempotencyKey, keys)
      )
    );

  for (const row of rows) {
    const paymentId = keyToPaymentId.get(row.idempotencyKey);
    if (paymentId !== undefined) {
      map.set(paymentId, row);
    }
  }
  return map;
}
