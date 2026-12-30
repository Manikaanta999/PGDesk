import { createHash, randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, like } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { recordAuditTx, type AuditTxExecutor } from './audit.ts';
import {
  createDbCouponRepository,
  redeemCouponTx,
  type CouponActor,
  type CouponTx,
} from './coupons/couponService.ts';
import type { CouponBillingPeriod, CouponEvaluationResult } from './coupons/couponPolicy.ts';
import {
  getSubscriptionPaymentAdapter,
  isDefiniteOrderCreationRejection,
  PaymentAdapterError,
  type CreatePaymentOrderInput,
  type ParsedPaymentWebhookEvent,
  type SubscriptionPaymentAdapter,
  type SubscriptionPaymentProvider,
  type SubscriptionWebhookEventType,
} from './paymentAdapter.ts';
import {
  createDbPlatformSettingsTx,
  getActivePlatformSettingsTx,
  type PlatformSettingsTx,
} from './platformSettings.ts';
import { checkedNumber } from './pricing/annualDiscount.ts';
import { acquireAdvisoryLockIfSupported } from './utils/duplicatePrevention.ts';
import { enqueueSubscriptionWhatsAppAlertSafe } from './subscriptionNotifications.ts';
import {
  calculateSubscriptionQuote,
  resolveApplicablePricingRule,
  type BillingPeriod,
  type OrganizationPricingAssignmentRecord,
  type PricingRuleRecord,
  type SubscriptionQuoteResult,
} from './pricing/rulesEngine.ts';
import {
  toOrgPricingAssignmentRecord,
  toPricingRuleRecord,
} from './pricing/pricingRulesService.ts';
import type { TaxConfiguration, WhatsAppUsage } from './pricing/types.ts';
import {
  addCalendarMonths,
  isPilotOrganization,
} from '../lib/subscriptionPolicy.ts';
import {
  convertTrialToPaidTx,
  createDbSubscriptionTx,
  markSubscriptionPastDueTx,
  reconcilePastDueGraceExpiryTx,
  renewSubscriptionTx,
  type SubscriptionActor,
  type SubscriptionBillingPeriod,
  type SubscriptionTx,
} from './subscriptions.ts';

export class SubscriptionBillingError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'SubscriptionBillingError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface SubscriptionQuotePreviewInput {
  organizationId: number;
  planTier: string | null;
  isNewOrganization: boolean;
  isRenewal: boolean;
  isFirstYear: boolean;
  propertyCount: number;
  billableBedCount: number;
  activeTenantCount: number;
  eligibleOrganizationOrdinal?: number | null;
  cohortPosition?: number | null;
  cohortAssignedPlatformFeePaise?: number | null;
  billingPeriod: BillingPeriod;
  effectiveDate: string;
  now?: Date;
  rules: readonly PricingRuleRecord[];
  assignments: readonly OrganizationPricingAssignmentRecord[];
  coupon?: CouponEvaluationResult | null;
}

/** Resolves and calculates a quote from server-owned organization and pricing records. */
export function buildSubscriptionQuotePreview(input: SubscriptionQuotePreviewInput): {
  rule: PricingRuleRecord;
  quote: SubscriptionQuoteResult;
} {
  if (!Number.isSafeInteger(input.propertyCount) || input.propertyCount < 1) {
    throw new SubscriptionBillingError(409, 'NO_BILLABLE_PROPERTIES', 'Add an active property before selecting a subscription.');
  }
  const resolution = resolveApplicablePricingRule(input.rules, input.assignments, {
    organizationId: input.organizationId,
    planTier: input.planTier,
    isNewOrganization: input.isNewOrganization,
    isRenewal: input.isRenewal,
    isFirstYear: input.isFirstYear,
    propertyCount: input.propertyCount,
    billableBedCount: input.billableBedCount,
    activeTenantCount: input.activeTenantCount,
    eligibleOrganizationOrdinal: input.cohortPosition ?? input.eligibleOrganizationOrdinal,
    effectiveDate: input.effectiveDate,
    now: input.now,
  });
  const rule = input.cohortAssignedPlatformFeePaise === undefined || input.cohortAssignedPlatformFeePaise === null
    ? resolution.selectedRule
    : { ...resolution.selectedRule, fixedPlatformChargePaise: input.cohortAssignedPlatformFeePaise };
  const assignment = resolution.selectedAssignment && input.cohortAssignedPlatformFeePaise !== undefined && input.cohortAssignedPlatformFeePaise !== null
    ? { ...resolution.selectedAssignment, customFixedPlatformPaise: input.cohortAssignedPlatformFeePaise }
    : resolution.selectedAssignment;
  const quote = calculateSubscriptionQuote({
    rule,
    assignment,
    propertyCount: input.propertyCount,
    billableBedCount: input.billableBedCount,
    billingPeriod: input.billingPeriod,
    effectiveDate: input.effectiveDate,
    coupon: input.coupon,
    resolutionReason: resolution.reason,
  });
  return { rule, quote };
}

// Only this module can mark an event as verified through the server-side status API.
// No HTTP route accepts this symbol, so browser payloads cannot bypass webhook checks.
const TRUSTED_PROVIDER_STATUS_EVENT = Symbol('trusted-provider-status-event');

export interface SubscriptionInvoiceRecord {
  id: number;
  organizationId: number;
  subscriptionId: number;
  invoiceNumber: string;
  billingPeriod: BillingPeriod;
  periodStart: Date;
  periodEnd: Date;
  dueDate: Date;
  status: 'DRAFT' | 'ISSUED' | 'PAID' | 'PARTIALLY_PAID' | 'PAST_DUE' | 'VOID' | 'REFUNDED';
  currency: string;
  billablePropertiesCount: number;
  billableBedsCount: number;
  subtotalPaise: number;
  annualDiscountPaise: number;
  couponDiscountPaise: number;
  taxableAmountPaise: number;
  taxPaise: number;
  totalPaise: number;
  paidPaise: number;
  pricingSnapshotJson: Record<string, unknown>;
  couponSnapshotJson: Record<string, unknown> | null;
  idempotencyKey: string;
  issuedAt: Date;
  paidAt: Date | null;
  voidedAt: Date | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SubscriptionInvoiceLineItemRecord {
  id: number;
  subscriptionInvoiceId: number;
  lineType: string;
  description: string;
  quantity: number;
  unitAmountPaise: number;
  amountPaise: number;
  sortOrder: number;
  createdAt: Date;
}

export interface SubscriptionPaymentAttemptRecord {
  id: number;
  organizationId: number;
  subscriptionId: number;
  subscriptionInvoiceId: number;
  provider: SubscriptionPaymentProvider | 'MANUAL_ADMIN';
  providerOrderId: string | null;
  providerPaymentId: string | null;
  amountPaise: number;
  currency: string;
  status: 'CREATED' | 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'REFUNDED';
  attemptNumber: number;
  failureCode: string | null;
  failureReason: string | null;
  nextRetryAt: Date | null;
  idempotencyKey: string;
  metadataJson: Record<string, unknown>;
  initiatedByUserId: number | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SubscriptionRefundRecord {
  id: number;
  organizationId: number;
  subscriptionInvoiceId: number;
  paymentAttemptId: number;
  provider: SubscriptionPaymentProvider | 'MANUAL_ADMIN';
  providerRefundId: string | null;
  amountPaise: number;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  reason: string;
  idempotencyKey: string;
  initiatedByUserId: number | null;
  processedAt: Date | null;
  createdAt: Date;
}

export interface PaymentWebhookEventRecord {
  id: number;
  provider: SubscriptionPaymentProvider;
  eventId: string;
  eventType: string;
  signatureVerified: boolean;
  processingStatus: 'RECEIVED' | 'PROCESSED' | 'IGNORED' | 'FAILED';
  payloadHash: string;
  payloadJson: Record<string, unknown>;
  errorMessage: string | null;
  receivedAt: Date;
  processedAt: Date | null;
}

export function toSubscriptionInvoiceRecord(
  row: typeof schema.subscriptionInvoices.$inferSelect
): SubscriptionInvoiceRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    subscriptionId: row.subscriptionId,
    invoiceNumber: row.invoiceNumber,
    billingPeriod: row.billingPeriod as BillingPeriod,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    dueDate: row.dueDate,
    status: row.status as SubscriptionInvoiceRecord['status'],
    currency: row.currency,
    billablePropertiesCount: row.billablePropertiesCount,
    billableBedsCount: row.billableBedsCount,
    subtotalPaise: checkedNumber(row.subtotalPaise, 'subtotalPaise'),
    annualDiscountPaise: checkedNumber(row.annualDiscountPaise, 'annualDiscountPaise'),
    couponDiscountPaise: checkedNumber(row.couponDiscountPaise, 'couponDiscountPaise'),
    taxableAmountPaise: checkedNumber(row.taxableAmountPaise, 'taxableAmountPaise'),
    taxPaise: checkedNumber(row.taxPaise, 'taxPaise'),
    totalPaise: checkedNumber(row.totalPaise, 'totalPaise'),
    paidPaise: checkedNumber(row.paidPaise, 'paidPaise'),
    pricingSnapshotJson: row.pricingSnapshotJson,
    couponSnapshotJson: row.couponSnapshotJson,
    idempotencyKey: row.idempotencyKey,
    issuedAt: row.issuedAt,
    paidAt: row.paidAt,
    voidedAt: row.voidedAt,
    notes: row.notes,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function invoicePricingRuleId(invoice: SubscriptionInvoiceRecord): string | null {
  const ruleId = invoice.pricingSnapshotJson.ruleId;
  return typeof ruleId === 'string' && ruleId.length > 0 ? ruleId : null;
}

export function toSubscriptionInvoiceLineItemRecord(
  row: typeof schema.subscriptionInvoiceLineItems.$inferSelect
): SubscriptionInvoiceLineItemRecord {
  return {
    id: row.id,
    subscriptionInvoiceId: row.subscriptionInvoiceId,
    lineType: row.lineType,
    description: row.description,
    quantity: row.quantity,
    unitAmountPaise: checkedNumber(row.unitAmountPaise, 'unitAmountPaise'),
    amountPaise: checkedNumber(row.amountPaise, 'amountPaise'),
    sortOrder: row.sortOrder,
    createdAt: row.createdAt,
  };
}

export function toSubscriptionPaymentAttemptRecord(
  row: typeof schema.subscriptionPaymentAttempts.$inferSelect
): SubscriptionPaymentAttemptRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    subscriptionId: row.subscriptionId,
    subscriptionInvoiceId: row.subscriptionInvoiceId,
    provider: row.provider as SubscriptionPaymentAttemptRecord['provider'],
    providerOrderId: row.providerOrderId,
    providerPaymentId: row.providerPaymentId,
    amountPaise: checkedNumber(row.amountPaise, 'amountPaise'),
    currency: row.currency,
    status: row.status as SubscriptionPaymentAttemptRecord['status'],
    attemptNumber: row.attemptNumber,
    failureCode: row.failureCode,
    failureReason: row.failureReason,
    nextRetryAt: row.nextRetryAt,
    idempotencyKey: row.idempotencyKey,
    metadataJson: row.metadataJson,
    initiatedByUserId: row.initiatedByUserId,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toSubscriptionRefundRecord(
  row: typeof schema.subscriptionRefunds.$inferSelect
): SubscriptionRefundRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    subscriptionInvoiceId: row.subscriptionInvoiceId,
    paymentAttemptId: row.paymentAttemptId,
    provider: row.provider as SubscriptionRefundRecord['provider'],
    providerRefundId: row.providerRefundId,
    amountPaise: checkedNumber(row.amountPaise, 'amountPaise'),
    status: row.status as SubscriptionRefundRecord['status'],
    reason: row.reason,
    idempotencyKey: row.idempotencyKey,
    initiatedByUserId: row.initiatedByUserId,
    processedAt: row.processedAt,
    createdAt: row.createdAt,
  };
}

export function toPaymentWebhookEventRecord(
  row: typeof schema.paymentWebhookEvents.$inferSelect
): PaymentWebhookEventRecord {
  return {
    id: row.id,
    provider: row.provider as SubscriptionPaymentProvider,
    eventId: row.eventId,
    eventType: row.eventType,
    signatureVerified: row.signatureVerified,
    processingStatus: row.processingStatus as PaymentWebhookEventRecord['processingStatus'],
    payloadHash: row.payloadHash,
    payloadJson: row.payloadJson,
    errorMessage: row.errorMessage,
    receivedAt: row.receivedAt,
    processedAt: row.processedAt,
  };
}

export function formatSubscriptionInvoiceNumber(yearMonth: string, sequence: number): string {
  const seq = String(Math.max(1, Math.floor(sequence))).padStart(4, '0');
  return `SUB-${yearMonth}-${seq}`;
}

export interface SubscriptionBillingTx {
  subscriptionTx: SubscriptionTx;
  settingsTx: Pick<PlatformSettingsTx, 'findActiveSettings'>;
  runWithCouponTx<T>(fn: (couponTx: CouponTx) => Promise<T>): Promise<T>;
  listPublishedPricingRules(): Promise<PricingRuleRecord[]>;
  listOrganizationPricingAssignments(
    organizationId: number
  ): Promise<OrganizationPricingAssignmentRecord[]>;
  findInvoiceByIdempotencyKey(
    organizationId: number,
    idempotencyKey: string
  ): Promise<SubscriptionInvoiceRecord | null>;
  findOutstandingInvoiceForOrganization(
    organizationId: number
  ): Promise<SubscriptionInvoiceRecord | null>;
  lockInvoiceById(invoiceId: number): Promise<SubscriptionInvoiceRecord | null>;
  listInvoiceLineItems(
    subscriptionInvoiceId: number
  ): Promise<SubscriptionInvoiceLineItemRecord[]>;
  allocateNextInvoiceNumber(now: Date): Promise<string>;
  insertInvoice(
    values: typeof schema.subscriptionInvoices.$inferInsert
  ): Promise<SubscriptionInvoiceRecord>;
  updateInvoice(
    invoiceId: number,
    patch: Partial<typeof schema.subscriptionInvoices.$inferInsert>
  ): Promise<SubscriptionInvoiceRecord>;
  insertInvoiceLineItems(
    values: Array<typeof schema.subscriptionInvoiceLineItems.$inferInsert>
  ): Promise<SubscriptionInvoiceLineItemRecord[]>;
  findPaymentAttemptByIdempotencyKey(
    organizationId: number,
    idempotencyKey: string
  ): Promise<SubscriptionPaymentAttemptRecord | null>;
  lockPaymentAttemptById(attemptId: number): Promise<SubscriptionPaymentAttemptRecord | null>;
  lockPaymentAttemptByProviderOrderId(
    provider: SubscriptionPaymentProvider,
    providerOrderId: string
  ): Promise<SubscriptionPaymentAttemptRecord | null>;
  listPaymentAttemptsForInvoice(
    subscriptionInvoiceId: number
  ): Promise<SubscriptionPaymentAttemptRecord[]>;
  insertPaymentAttempt(
    values: typeof schema.subscriptionPaymentAttempts.$inferInsert
  ): Promise<SubscriptionPaymentAttemptRecord>;
  updatePaymentAttempt(
    attemptId: number,
    patch: Partial<typeof schema.subscriptionPaymentAttempts.$inferInsert>
  ): Promise<SubscriptionPaymentAttemptRecord>;
  findRefundByIdempotencyKey(
    organizationId: number,
    idempotencyKey: string
  ): Promise<SubscriptionRefundRecord | null>;
  listRefundsForPaymentAttempt(paymentAttemptId: number): Promise<SubscriptionRefundRecord[]>;
  insertRefund(
    values: typeof schema.subscriptionRefunds.$inferInsert
  ): Promise<SubscriptionRefundRecord>;
  findRefundByProviderRefundId(
    provider: SubscriptionPaymentProvider | 'MANUAL_ADMIN',
    providerRefundId: string
  ): Promise<SubscriptionRefundRecord | null>;
  updateRefund(
    refundId: number,
    patch: Partial<typeof schema.subscriptionRefunds.$inferInsert>
  ): Promise<SubscriptionRefundRecord>;
  findWebhookEvent(
    provider: SubscriptionPaymentProvider,
    eventId: string
  ): Promise<PaymentWebhookEventRecord | null>;
  insertWebhookEvent(
    values: typeof schema.paymentWebhookEvents.$inferInsert
  ): Promise<PaymentWebhookEventRecord>;
  updateWebhookEvent(
    id: number,
    patch: Partial<typeof schema.paymentWebhookEvents.$inferInsert>
  ): Promise<PaymentWebhookEventRecord>;
  auditExecutor: AuditTxExecutor;
}

export interface SubscriptionBillingRepository {
  transaction<T>(fn: (tx: SubscriptionBillingTx) => Promise<T>): Promise<T>;
}

export function createDbSubscriptionBillingRepository(
  database: Pick<typeof db, 'transaction'> = db
): SubscriptionBillingRepository {
  return {
    transaction<T>(fn: (tx: SubscriptionBillingTx) => Promise<T>): Promise<T> {
      return database.transaction(async (tx) => {
        const subscriptionTx = createDbSubscriptionTx(tx);
        const settingsTx = createDbPlatformSettingsTx(tx);
        const couponRepo = createDbCouponRepository({
          transaction: (couponFn) => couponFn(tx as never),
        });

        const billingTx: SubscriptionBillingTx = {
          subscriptionTx,
          settingsTx,
          runWithCouponTx(couponFn) {
            return couponRepo.transaction(couponFn);
          },
          async listPublishedPricingRules() {
            const rows = await tx
              .select()
              .from(schema.pricingRules)
              .where(eq(schema.pricingRules.status, 'PUBLISHED'));
            return rows.map(toPricingRuleRecord);
          },
          async listOrganizationPricingAssignments(organizationId) {
            const rows = await tx
              .select()
              .from(schema.organizationPricingAssignments)
              .where(eq(schema.organizationPricingAssignments.organizationId, organizationId));
            return rows.map(toOrgPricingAssignmentRecord);
          },
          async findInvoiceByIdempotencyKey(organizationId, idempotencyKey) {
            const [row] = await tx
              .select()
              .from(schema.subscriptionInvoices)
              .where(
                and(
                  eq(schema.subscriptionInvoices.organizationId, organizationId),
                  eq(schema.subscriptionInvoices.idempotencyKey, idempotencyKey)
                )
              )
              .limit(1);
            return row ? toSubscriptionInvoiceRecord(row) : null;
          },
          async findOutstandingInvoiceForOrganization(organizationId) {
            const [row] = await tx
              .select()
              .from(schema.subscriptionInvoices)
              .where(
                and(
                  eq(schema.subscriptionInvoices.organizationId, organizationId),
                  inArray(schema.subscriptionInvoices.status, ['ISSUED', 'PARTIALLY_PAID', 'PAST_DUE'])
                )
              )
              .orderBy(desc(schema.subscriptionInvoices.issuedAt))
              .limit(1);
            return row ? toSubscriptionInvoiceRecord(row) : null;
          },
          async lockInvoiceById(invoiceId) {
            const [row] = await tx
              .select()
              .from(schema.subscriptionInvoices)
              .where(eq(schema.subscriptionInvoices.id, invoiceId))
              .for('update')
              .limit(1);
            return row ? toSubscriptionInvoiceRecord(row) : null;
          },
          async listInvoiceLineItems(subscriptionInvoiceId) {
            const rows = await tx
              .select()
              .from(schema.subscriptionInvoiceLineItems)
              .where(
                eq(
                  schema.subscriptionInvoiceLineItems.subscriptionInvoiceId,
                  subscriptionInvoiceId
                )
              );
            return rows.map(toSubscriptionInvoiceLineItemRecord);
          },
          async allocateNextInvoiceNumber(now) {
            const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
            await acquireAdvisoryLockIfSupported(tx, 'sub-invoice-seq', ym);
            const prefix = `SUB-${ym}-`;
            const existing = await tx
              .select({ invoiceNumber: schema.subscriptionInvoices.invoiceNumber })
              .from(schema.subscriptionInvoices)
              .where(like(schema.subscriptionInvoices.invoiceNumber, `${prefix}%`))
              .orderBy(desc(schema.subscriptionInvoices.invoiceNumber))
              .limit(1);
            const lastNum = existing[0]?.invoiceNumber;
            const lastSeq = lastNum ? Number(lastNum.slice(prefix.length)) : 0;
            const nextSeq = Number.isFinite(lastSeq) && lastSeq >= 0 ? lastSeq + 1 : 1;
            return formatSubscriptionInvoiceNumber(ym, nextSeq);
          },
          async insertInvoice(values) {
            const [inserted] = await tx
              .insert(schema.subscriptionInvoices)
              .values(values)
              .returning();
            if (!inserted) throw new Error('Failed to insert subscription invoice.');
            return toSubscriptionInvoiceRecord(inserted);
          },
          async updateInvoice(invoiceId, patch) {
            const [updated] = await tx
              .update(schema.subscriptionInvoices)
              .set(patch)
              .where(eq(schema.subscriptionInvoices.id, invoiceId))
              .returning();
            if (!updated) throw new Error('Subscription invoice not found.');
            return toSubscriptionInvoiceRecord(updated);
          },
          async insertInvoiceLineItems(values) {
            if (values.length === 0) return [];
            const rows = await tx
              .insert(schema.subscriptionInvoiceLineItems)
              .values(values)
              .returning();
            return rows.map(toSubscriptionInvoiceLineItemRecord);
          },
          async findPaymentAttemptByIdempotencyKey(organizationId, idempotencyKey) {
            const [row] = await tx
              .select()
              .from(schema.subscriptionPaymentAttempts)
              .where(
                and(
                  eq(schema.subscriptionPaymentAttempts.organizationId, organizationId),
                  eq(schema.subscriptionPaymentAttempts.idempotencyKey, idempotencyKey)
                )
              )
              .limit(1);
            return row ? toSubscriptionPaymentAttemptRecord(row) : null;
          },
          async lockPaymentAttemptById(attemptId) {
            const [row] = await tx
              .select()
              .from(schema.subscriptionPaymentAttempts)
              .where(eq(schema.subscriptionPaymentAttempts.id, attemptId))
              .for('update')
              .limit(1);
            return row ? toSubscriptionPaymentAttemptRecord(row) : null;
          },
          async lockPaymentAttemptByProviderOrderId(provider, providerOrderId) {
            const [row] = await tx
              .select()
              .from(schema.subscriptionPaymentAttempts)
              .where(
                and(
                  eq(schema.subscriptionPaymentAttempts.provider, provider),
                  eq(schema.subscriptionPaymentAttempts.providerOrderId, providerOrderId)
                )
              )
              .for('update')
              .limit(1);
            return row ? toSubscriptionPaymentAttemptRecord(row) : null;
          },
          async listPaymentAttemptsForInvoice(subscriptionInvoiceId) {
            const rows = await tx
              .select()
              .from(schema.subscriptionPaymentAttempts)
              .where(
                eq(
                  schema.subscriptionPaymentAttempts.subscriptionInvoiceId,
                  subscriptionInvoiceId
                )
              )
              .orderBy(desc(schema.subscriptionPaymentAttempts.attemptNumber));
            return rows.map(toSubscriptionPaymentAttemptRecord);
          },
          async insertPaymentAttempt(values) {
            const [inserted] = await tx
              .insert(schema.subscriptionPaymentAttempts)
              .values(values)
              .returning();
            if (!inserted) throw new Error('Failed to insert subscription payment attempt.');
            return toSubscriptionPaymentAttemptRecord(inserted);
          },
          async updatePaymentAttempt(attemptId, patch) {
            const [updated] = await tx
              .update(schema.subscriptionPaymentAttempts)
              .set(patch)
              .where(eq(schema.subscriptionPaymentAttempts.id, attemptId))
              .returning();
            if (!updated) throw new Error('Subscription payment attempt not found.');
            return toSubscriptionPaymentAttemptRecord(updated);
          },
          async findRefundByIdempotencyKey(organizationId, idempotencyKey) {
            const [row] = await tx
              .select()
              .from(schema.subscriptionRefunds)
              .where(
                and(
                  eq(schema.subscriptionRefunds.organizationId, organizationId),
                  eq(schema.subscriptionRefunds.idempotencyKey, idempotencyKey)
                )
              )
              .limit(1);
            return row ? toSubscriptionRefundRecord(row) : null;
          },
          async listRefundsForPaymentAttempt(paymentAttemptId) {
            const rows = await tx.select().from(schema.subscriptionRefunds)
              .where(eq(schema.subscriptionRefunds.paymentAttemptId, paymentAttemptId))
              .for('update');
            return rows.map(toSubscriptionRefundRecord);
          },
          async insertRefund(values) {
            const [inserted] = await tx
              .insert(schema.subscriptionRefunds)
              .values(values)
              .returning();
            if (!inserted) throw new Error('Failed to insert subscription refund.');
            return toSubscriptionRefundRecord(inserted);
          },
          async findRefundByProviderRefundId(provider, providerRefundId) {
            const [row] = await tx
              .select()
              .from(schema.subscriptionRefunds)
              .where(
                and(
                  eq(schema.subscriptionRefunds.provider, provider),
                  eq(schema.subscriptionRefunds.providerRefundId, providerRefundId)
                )
              )
              .for('update')
              .limit(1);
            return row ? toSubscriptionRefundRecord(row) : null;
          },
          async updateRefund(refundId, patch) {
            const [updated] = await tx
              .update(schema.subscriptionRefunds)
              .set(patch)
              .where(eq(schema.subscriptionRefunds.id, refundId))
              .returning();
            if (!updated) throw new Error('Subscription refund not found.');
            return toSubscriptionRefundRecord(updated);
          },
          async findWebhookEvent(provider, eventId) {
            const [row] = await tx
              .select()
              .from(schema.paymentWebhookEvents)
              .where(
                and(
                  eq(schema.paymentWebhookEvents.provider, provider),
                  eq(schema.paymentWebhookEvents.eventId, eventId)
                )
              )
              .limit(1);
            return row ? toPaymentWebhookEventRecord(row) : null;
          },
          async insertWebhookEvent(values) {
            const [inserted] = await tx
              .insert(schema.paymentWebhookEvents)
              .values(values)
              .returning();
            if (!inserted) throw new Error('Failed to insert payment webhook event.');
            return toPaymentWebhookEventRecord(inserted);
          },
          async updateWebhookEvent(id, patch) {
            const [updated] = await tx
              .update(schema.paymentWebhookEvents)
              .set(patch)
              .where(eq(schema.paymentWebhookEvents.id, id))
              .returning();
            if (!updated) throw new Error('Payment webhook event not found.');
            return toPaymentWebhookEventRecord(updated);
          },
          auditExecutor: tx,
        };

        return fn(billingTx);
      });
    },
  };
}

export interface GenerateSubscriptionInvoiceInput {
  organizationId: number;
  subscriptionId?: number;
  periodStart: Date;
  periodEnd: Date;
  dueDate: Date;
  effectiveDate?: string;
  billingPeriod?: BillingPeriod;
  customBillingMonths?: number | null;
  propertyCount: number;
  billableBedCount: number;
  activeTenantCount?: number;
  isNewOrganization?: boolean;
  isRenewal?: boolean;
  isFirstYear?: boolean;
  eligibleOrganizationOrdinal?: number | null;
  cohortPosition?: number | null;
  cohortAssignedPlatformFeePaise?: number | null;
  couponCode?: string | null;
  tax?: TaxConfiguration;
  whatsappUsage?: WhatsAppUsage;
  whatsappRatesPaise?: { utilityPerMessagePaise: number; marketingPerMessagePaise: number };
  pricingRuleOverride?: PricingRuleRecord;
  idempotencyKey: string;
  /** Owner checkout issuance uses these guards while holding the organization row lock. */
  requireConfirmedPricing?: boolean;
  preventOutstandingInvoice?: boolean;
  notes?: string | null;
  actor?: SubscriptionActor;
  requestId?: string;
  now?: Date;
}

export async function generateSubscriptionInvoice(
  params: GenerateSubscriptionInvoiceInput,
  repository: SubscriptionBillingRepository = createDbSubscriptionBillingRepository()
): Promise<{
  invoice: SubscriptionInvoiceRecord;
  lineItems: SubscriptionInvoiceLineItemRecord[];
  quote: SubscriptionQuoteResult | null;
  idempotentReplay: boolean;
}> {
  const idempotencyKey = params.idempotencyKey.trim();
  if (!idempotencyKey) {
    throw new SubscriptionBillingError(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'idempotencyKey is required.'
    );
  }
  const now = params.now ?? new Date();
  const effectiveDate = params.effectiveDate ?? now.toISOString().slice(0, 10);

  return repository.transaction(async (tx) => {
    const org = await tx.subscriptionTx.lockOrganization(params.organizationId);
    if (!org) {
      throw new SubscriptionBillingError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
    }
    if (isPilotOrganization(org)) {
      throw new SubscriptionBillingError(
        409,
        'PILOT_BILLING_DISABLED',
        'Subscription invoices are disabled while your organization is on free pilot access.'
      );
    }

    // Serialize idempotency checks with invoice creation using the organization lock.
    const existing = await tx.findInvoiceByIdempotencyKey(params.organizationId, idempotencyKey);
    if (existing) {
      const lineItems = await tx.listInvoiceLineItems(existing.id);
      return { invoice: existing, lineItems, quote: null, idempotentReplay: true };
    }
    if (params.preventOutstandingInvoice) {
      const outstanding = await tx.findOutstandingInvoiceForOrganization(org.id);
      if (outstanding) {
        throw new SubscriptionBillingError(
          409,
          'OUTSTANDING_INVOICE_EXISTS',
          'Pay or resolve the existing subscription invoice before creating another.'
        );
      }
    }

    let subscription = await tx.subscriptionTx.lockLatestSubscription(org.id);
    if (!subscription) {
      subscription = await tx.subscriptionTx.insertSubscription({
        organizationId: org.id,
        planTier: org.planTier,
        status: org.subscriptionStatus,
        billingPeriod: params.billingPeriod ?? 'MONTHLY',
        trialStartedAt: org.trialStartedAt,
        trialEndsAt: org.trialEndsAt,
        isFirstSubscription: true,
        createdAt: now,
        updatedAt: now,
      });
    }

    const subscriptionId = params.subscriptionId ?? subscription.id;
    const isRenewal = params.isRenewal ?? !subscription.isFirstSubscription;
    const isNewOrganization = params.isNewOrganization ?? subscription.isFirstSubscription;
    const isFirstYear = params.isFirstYear ?? subscription.isFirstSubscription;
    const activeTenantCount = params.activeTenantCount ?? params.billableBedCount;

    let selectedRule: PricingRuleRecord;
    let selectedAssignment: OrganizationPricingAssignmentRecord | null = null;
    let resolutionReason: string;

    if (params.pricingRuleOverride) {
      selectedRule = params.pricingRuleOverride;
      resolutionReason = `Explicit pricing rule "${selectedRule.name}" (${selectedRule.ruleId}).`;
    } else {
      const [rules, assignments] = await Promise.all([
        tx.listPublishedPricingRules(),
        tx.listOrganizationPricingAssignments(org.id),
      ]);
      const resolution = resolveApplicablePricingRule(rules, assignments, {
        organizationId: org.id,
        planTier: org.planTier,
        isNewOrganization,
        isRenewal,
        isFirstYear,
        propertyCount: Math.max(1, params.propertyCount),
        billableBedCount: params.billableBedCount,
        activeTenantCount,
        eligibleOrganizationOrdinal: params.cohortPosition ?? params.eligibleOrganizationOrdinal,
        effectiveDate,
        now,
      });
      selectedRule = resolution.selectedRule;
      selectedAssignment = resolution.selectedAssignment;
      resolutionReason = resolution.reason;
    }

    if (params.cohortAssignedPlatformFeePaise !== undefined && params.cohortAssignedPlatformFeePaise !== null) {
      selectedRule = { ...selectedRule, fixedPlatformChargePaise: params.cohortAssignedPlatformFeePaise };
      if (selectedAssignment) selectedAssignment = { ...selectedAssignment, customFixedPlatformPaise: params.cohortAssignedPlatformFeePaise };
    }

    if (params.requireConfirmedPricing && !selectedRule.commercialRuleConfirmed) {
      throw new SubscriptionBillingError(
        409,
        'PRICING_AWAITING_CONFIRMATION',
        'This subscription price is awaiting platform confirmation and cannot be invoiced yet.'
      );
    }

    const billingPeriod = params.billingPeriod ?? selectedRule.billingPeriod;
    const customBillingMonths =
      params.customBillingMonths ??
      (billingPeriod === 'CUSTOM' ? selectedRule.customBillingMonths : null);

    const preCouponQuote = calculateSubscriptionQuote({
      rule: selectedRule,
      assignment: selectedAssignment,
      propertyCount: Math.max(1, params.propertyCount),
      billableBedCount: params.billableBedCount,
      billingPeriod,
      customBillingMonths,
      effectiveDate,
      tax: params.tax,
      whatsappUsage: params.whatsappUsage,
      whatsappRatesPaise: params.whatsappRatesPaise,
      resolutionReason,
    });

    const invoiceNumber = await tx.allocateNextInvoiceNumber(now);
    const couponCode = params.couponCode?.trim() || null;

    // First evaluate & redeem coupon atomically inside the same transaction if provided
    // Note: coupon_redemptions references subscription_invoices.id, so we insert invoice after
    // calculating totals, or insert invoice first and then redeemCouponTx (rolling back the entire
    // transaction if redeemCouponTx throws). Let's compute quote with coupon preview first, insert
    // invoice, then call redeemCouponTx with subscriptionInvoiceId = invoice.id.
    let finalQuote = preCouponQuote;
    if (couponCode) {
      const couponActor: CouponActor | null =
        params.actor && params.actor.id !== null
          ? {
              id: params.actor.id,
              organizationId: org.id,
              name: params.actor.name,
              role: params.actor.role,
            }
          : null;

      // Preview inside CouponTx via evaluate -> or insert preliminary invoice and redeem atomically.
      // Let's insert preliminary invoice with preCoupon values? No, better: evaluate coupon via CouponTx
      // first inside runWithCouponTx? Wait: lock + evaluate + redeemCouponTx needs subscriptionInvoiceId.
      // If we run a quick pre-evaluation using couponTx, compute finalQuote, insert invoice, then redeemCouponTx
      // in the SAME transaction (with lock held on coupon via lockCouponByCodeForUpdate), both are atomic!
      const previewEval = await tx.runWithCouponTx(async (cTx) => {
        const row = await cTx.lockCouponByCodeForUpdate(couponCode.trim().toUpperCase());
        if (!row) {
          throw new SubscriptionBillingError(400, 'COUPON_NOT_FOUND', 'Invalid coupon code.');
        }
        const { toCouponRecord } = await import('./coupons/couponService.ts');
        const { evaluateCouponEligibility } = await import('./coupons/couponPolicy.ts');
        const coupon = toCouponRecord(row);
        const [orgRedemptionCount, isOrgAssigned] = await Promise.all([
          cTx.countOrganizationRedemptions(coupon.id, org.id),
          cTx.isOrganizationAssignedToCoupon(org.id, coupon.id),
        ]);
        const evaluation = evaluateCouponEligibility(coupon, {
          organizationId: org.id,
          planTier: org.planTier,
          billingPeriod: billingPeriod as CouponBillingPeriod,
          subtotalPaise: preCouponQuote.subscriptionAfterAnnualDiscountPaise,
          billableBedCount: params.billableBedCount,
          activeTenantCount,
          isNewCustomer: isNewOrganization,
          isFirstSubscription: subscription.isFirstSubscription,
          isRenewal,
          orgRedemptionCount,
          isOrgAssigned,
          now,
        });
        if (!evaluation.eligible) {
          throw new SubscriptionBillingError(
            400,
            evaluation.reasonCode ?? 'COUPON_INELIGIBLE',
            evaluation.reason
          );
        }
        return evaluation;
      });

      finalQuote = calculateSubscriptionQuote({
        rule: selectedRule,
        assignment: selectedAssignment,
        propertyCount: Math.max(1, params.propertyCount),
        billableBedCount: params.billableBedCount,
        billingPeriod,
        customBillingMonths,
        effectiveDate,
        tax: params.tax,
        coupon: previewEval,
        whatsappUsage: params.whatsappUsage,
        whatsappRatesPaise: params.whatsappRatesPaise,
        resolutionReason,
      });

      const taxConfigSnapshot = params.tax ?? {
        enabled: selectedRule.gstEnabled,
        rateBasisPoints: selectedRule.gstRateBasisPoints,
        description: selectedRule.gstEnabled
          ? `GST (${(selectedRule.gstRateBasisPoints / 100).toFixed(2).replace(/\.00$/, '')}%)`
          : 'GST disabled',
        effectiveFrom: selectedRule.effectiveFrom,
      };

      const invoice = await tx.insertInvoice({
        organizationId: org.id,
        subscriptionId,
        invoiceNumber,
        billingPeriod,
        periodStart: params.periodStart,
        periodEnd: params.periodEnd,
        dueDate: params.dueDate,
        status: finalQuote.finalPayablePaise === 0 ? 'PAID' : 'ISSUED',
        currency: 'INR',
        billablePropertiesCount: Math.max(1, params.propertyCount),
        billableBedsCount: params.billableBedCount,
        subtotalPaise: BigInt(finalQuote.baseSubscriptionPaise),
        annualDiscountPaise: BigInt(finalQuote.annualDiscountPaise),
        couponDiscountPaise: BigInt(finalQuote.couponDiscountPaise),
        taxableAmountPaise: BigInt(finalQuote.taxableAmountPaise),
        taxPaise: BigInt(finalQuote.taxPaise),
        totalPaise: BigInt(finalQuote.finalPayablePaise),
        paidPaise: 0n,
        pricingSnapshotJson: {
          ...finalQuote.pricingSnapshot,
          ...(params.cohortPosition && params.cohortAssignedPlatformFeePaise !== undefined ? { cohort: { position: params.cohortPosition, assignedPlatformFeePaise: params.cohortAssignedPlatformFeePaise, policyVersion: 'STANDARD_COHORT_V1' } } : {}),
          taxConfigJson: taxConfigSnapshot,
        },
        couponSnapshotJson: finalQuote.pricingSnapshot.couponSnapshot as unknown as Record<
          string,
          unknown
        > | null,
        idempotencyKey,
        issuedAt: now,
        paidAt: finalQuote.finalPayablePaise === 0 ? now : null,
        notes: params.notes ?? null,
        createdAt: now,
        updatedAt: now,
      });

      const lineItems = await tx.insertInvoiceLineItems(
        finalQuote.lineItems.map((item, idx) => ({
          subscriptionInvoiceId: invoice.id,
          lineType: item.type,
          description: item.description,
          quantity: item.quantity,
          unitAmountPaise: BigInt(item.unitAmountPaise),
          amountPaise: BigInt(item.amountPaise),
          sortOrder: idx,
          createdAt: now,
        }))
      );

      await tx.runWithCouponTx((cTx) =>
        redeemCouponTx(cTx, {
          code: couponCode,
          context: {
            organizationId: org.id,
            planTier: org.planTier,
            billingPeriod: billingPeriod as CouponBillingPeriod,
            subtotalPaise: preCouponQuote.subscriptionAfterAnnualDiscountPaise,
            billableBedCount: params.billableBedCount,
            activeTenantCount,
            isNewCustomer: isNewOrganization,
            isFirstSubscription: subscription.isFirstSubscription,
            isRenewal,
            now,
          },
          subscriptionId,
          subscriptionInvoiceId: invoice.id,
          idempotencyKey: `sub-inv-coupon:${idempotencyKey}`,
          actor: couponActor,
          requestId: params.requestId,
        })
      );

      if (finalQuote.finalPayablePaise === 0) {
        if (org.subscriptionStatus === 'ACTIVE') {
          await renewSubscriptionTx(tx.subscriptionTx, {
            organizationId: org.id,
            billingPeriod: billingPeriod as SubscriptionBillingPeriod,
            pricingRuleId: selectedRule.ruleId,
            reason: `Zero-payable invoice ${invoice.invoiceNumber} settled by coupon/discount.`,
            now,
            requestId: params.requestId,
          });
        } else {
          await convertTrialToPaidTx(tx.subscriptionTx, {
            organizationId: org.id,
            billingPeriod: billingPeriod as SubscriptionBillingPeriod,
            pricingRuleId: selectedRule.ruleId,
            reason: `Zero-payable invoice ${invoice.invoiceNumber} activated by coupon/discount.`,
            now,
            requestId: params.requestId,
          });
        }
      }

      await recordAuditTx(tx.auditExecutor, {
        organizationId: org.id,
        actorUserId: params.actor?.id ?? null,
        actorName: params.actor?.name ?? 'System',
        actorRole: params.actor?.role ?? 'SYSTEM',
        action: 'SUBSCRIPTION_INVOICE_GENERATED',
        entityType: 'SUBSCRIPTION_INVOICE',
        entityId: invoice.id,
        metadata: {
          invoiceNumber: invoice.invoiceNumber,
          subscriptionId,
          ruleId: finalQuote.ruleId,
          couponCode,
          totalPaise: invoice.totalPaise,
          idempotencyKey,
          requestId: params.requestId ?? null,
        },
      });

      return { invoice, lineItems, quote: finalQuote, idempotentReplay: false };
    }

    const taxConfigSnapshot = params.tax ?? {
      enabled: selectedRule.gstEnabled,
      rateBasisPoints: selectedRule.gstRateBasisPoints,
      description: selectedRule.gstEnabled
        ? `GST (${(selectedRule.gstRateBasisPoints / 100).toFixed(2).replace(/\.00$/, '')}%)`
        : 'GST disabled',
      effectiveFrom: selectedRule.effectiveFrom,
    };

    const invoice = await tx.insertInvoice({
      organizationId: org.id,
      subscriptionId,
      invoiceNumber,
      billingPeriod,
      periodStart: params.periodStart,
      periodEnd: params.periodEnd,
      dueDate: params.dueDate,
      status: finalQuote.finalPayablePaise === 0 ? 'PAID' : 'ISSUED',
      currency: 'INR',
      billablePropertiesCount: Math.max(1, params.propertyCount),
      billableBedsCount: params.billableBedCount,
      subtotalPaise: BigInt(finalQuote.baseSubscriptionPaise),
      annualDiscountPaise: BigInt(finalQuote.annualDiscountPaise),
      couponDiscountPaise: BigInt(finalQuote.couponDiscountPaise),
      taxableAmountPaise: BigInt(finalQuote.taxableAmountPaise),
      taxPaise: BigInt(finalQuote.taxPaise),
      totalPaise: BigInt(finalQuote.finalPayablePaise),
      paidPaise: 0n,
      pricingSnapshotJson: {
        ...finalQuote.pricingSnapshot,
        ...(params.cohortPosition && params.cohortAssignedPlatformFeePaise !== undefined ? { cohort: { position: params.cohortPosition, assignedPlatformFeePaise: params.cohortAssignedPlatformFeePaise, policyVersion: 'STANDARD_COHORT_V1' } } : {}),
        taxConfigJson: taxConfigSnapshot,
      },
      couponSnapshotJson: null,
      idempotencyKey,
      issuedAt: now,
      paidAt: finalQuote.finalPayablePaise === 0 ? now : null,
      notes: params.notes ?? null,
      createdAt: now,
      updatedAt: now,
    });

    const lineItems = await tx.insertInvoiceLineItems(
      finalQuote.lineItems.map((item, idx) => ({
        subscriptionInvoiceId: invoice.id,
        lineType: item.type,
        description: item.description,
        quantity: item.quantity,
        unitAmountPaise: BigInt(item.unitAmountPaise),
        amountPaise: BigInt(item.amountPaise),
        sortOrder: idx,
        createdAt: now,
      }))
    );

    if (finalQuote.finalPayablePaise === 0) {
      if (org.subscriptionStatus === 'ACTIVE') {
        await renewSubscriptionTx(tx.subscriptionTx, {
          organizationId: org.id,
          billingPeriod: billingPeriod as SubscriptionBillingPeriod,
          pricingRuleId: selectedRule.ruleId,
          reason: `Zero-payable invoice ${invoice.invoiceNumber} settled without charge.`,
          now,
          requestId: params.requestId,
        });
      } else {
        await convertTrialToPaidTx(tx.subscriptionTx, {
          organizationId: org.id,
          billingPeriod: billingPeriod as SubscriptionBillingPeriod,
          pricingRuleId: selectedRule.ruleId,
          reason: `Zero-payable invoice ${invoice.invoiceNumber} activated without charge.`,
          now,
          requestId: params.requestId,
        });
      }
    }

    await recordAuditTx(tx.auditExecutor, {
      organizationId: org.id,
      actorUserId: params.actor?.id ?? null,
      actorName: params.actor?.name ?? 'System',
      actorRole: params.actor?.role ?? 'SYSTEM',
      action: 'SUBSCRIPTION_INVOICE_GENERATED',
      entityType: 'SUBSCRIPTION_INVOICE',
      entityId: invoice.id,
      metadata: {
        invoiceNumber: invoice.invoiceNumber,
        subscriptionId,
        ruleId: finalQuote.ruleId,
        totalPaise: invoice.totalPaise,
        idempotencyKey,
        requestId: params.requestId ?? null,
      },
    });

    return { invoice, lineItems, quote: finalQuote, idempotentReplay: false };
  });
}

export async function initiateSubscriptionPayment(
  params: {
    organizationId: number;
    subscriptionInvoiceId: number;
    provider?: SubscriptionPaymentProvider;
    idempotencyKey: string;
    actor?: SubscriptionActor;
    requestId?: string;
    now?: Date;
  },
  repository: SubscriptionBillingRepository = createDbSubscriptionBillingRepository(),
  adapterOverride?: SubscriptionPaymentAdapter
): Promise<{
  attempt: SubscriptionPaymentAttemptRecord;
  idempotentReplay: boolean;
}> {
  const idempotencyKey = params.idempotencyKey.trim();
  if (!idempotencyKey) {
    throw new SubscriptionBillingError(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'idempotencyKey is required.'
    );
  }
  const provider = params.provider ?? 'SANDBOX';
  const adapter = adapterOverride ?? getSubscriptionPaymentAdapter(provider);
  if (!adapter.isConfigured()) {
    throw new PaymentAdapterError(
      503,
      'PROVIDER_NOT_CONFIGURED',
      `${provider} payment provider is not configured.`
    );
  }
  const now = params.now ?? new Date();
  const reservation = await repository.transaction(async (tx) => {
    const org = await tx.subscriptionTx.lockOrganization(params.organizationId);
    if (org && isPilotOrganization(org)) {
      throw new SubscriptionBillingError(
        409,
        'PILOT_BILLING_DISABLED',
        'Subscription checkout is disabled while your organization is on free pilot access.'
      );
    }

    const existing = await tx.findPaymentAttemptByIdempotencyKey(
      params.organizationId,
      idempotencyKey
    );
    if (existing) {
      if (existing.subscriptionInvoiceId !== params.subscriptionInvoiceId || existing.provider !== provider) {
        throw new SubscriptionBillingError(409, 'IDEMPOTENCY_KEY_REUSED', 'This payment request key is already bound to another invoice or provider.');
      }
      const initiation = existing.metadataJson.orderInitiation as Record<string, unknown> | undefined;
      if (initiation?.state === 'TOKEN_READY') {
        return { attempt: existing, idempotentReplay: true, createInput: null };
      }
      if (existing.status === 'FAILED' && initiation?.state === 'CONFIRMED_NOT_CREATED') {
        throw new SubscriptionBillingError(409, 'PAYMENT_ORDER_NOT_CREATED', 'Paytm confirmed this order was not created. Start a new payment attempt to retry with a new order identity.');
      }
      throw new SubscriptionBillingError(409, 'PAYMENT_ORDER_UNRESOLVED', 'This payment order is unresolved. Reconcile its existing provider order before starting another checkout.');
    }

    const invoice = await tx.lockInvoiceById(params.subscriptionInvoiceId);
    if (!invoice || invoice.organizationId !== params.organizationId) {
      throw new SubscriptionBillingError(
        404,
        'SUBSCRIPTION_INVOICE_NOT_FOUND',
        'Subscription invoice not found.'
      );
    }
    if (invoice.status === 'PAID' || invoice.status === 'VOID' || invoice.status === 'REFUNDED') {
      throw new SubscriptionBillingError(
        409,
        'INVOICE_NOT_PAYABLE',
        `Invoice ${invoice.invoiceNumber} is ${invoice.status} and cannot accept payments.`
      );
    }

    const amountPaise = invoice.totalPaise - invoice.paidPaise;
    if (amountPaise <= 0) {
      throw new SubscriptionBillingError(
        409,
        'INVOICE_ALREADY_SETTLED',
        'Invoice has no remaining balance due.'
      );
    }

    const existingAttempts = await tx.listPaymentAttemptsForInvoice(invoice.id);
    const unresolved = existingAttempts.find((attempt) => attempt.status === 'CREATED' || attempt.status === 'PENDING');
    if (unresolved) {
      throw new SubscriptionBillingError(409, 'PAYMENT_ORDER_UNRESOLVED', 'An existing payment order is still pending or unresolved. Reconcile it before starting another checkout.');
    }
    const settings = await getActivePlatformSettingsTx(tx.settingsTx, now);
    const attemptNumber = existingAttempts.length + 1;
    const maxAttemptsAllowed = Math.max(1, settings.paymentRetryMaxAttempts);
    if (attemptNumber > maxAttemptsAllowed) {
      throw new SubscriptionBillingError(
        409,
        'PAYMENT_RETRY_LIMIT_EXCEEDED',
        `Maximum payment attempts (${maxAttemptsAllowed}) reached for invoice ${invoice.invoiceNumber}.`
      );
    }

    const createInput: CreatePaymentOrderInput = {
      organizationId: invoice.organizationId,
      subscriptionInvoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      amountPaise,
      currency: invoice.currency,
      idempotencyKey,
    };
    if (!adapter.getOrderReference) throw new PaymentAdapterError(503, 'ORDER_REFERENCE_UNAVAILABLE', 'Payment provider cannot create a stable order identity.');
    const providerOrderId = adapter.getOrderReference(createInput);

    const attempt = await tx.insertPaymentAttempt({
      organizationId: invoice.organizationId,
      subscriptionId: invoice.subscriptionId,
      subscriptionInvoiceId: invoice.id,
      provider: adapter.provider,
      providerOrderId,
      amountPaise: BigInt(amountPaise),
      currency: invoice.currency,
      status: 'CREATED',
      attemptNumber,
      idempotencyKey,
      metadataJson: {
        orderInitiation: {
          state: 'REQUESTED',
          requestedAt: now.toISOString(),
          reconciliationAttempts: 0,
          nextReconcileAt: now.toISOString(),
        },
      },
      initiatedByUserId: params.actor?.id ?? null,
      createdAt: now,
      updatedAt: now,
    });

    await recordAuditTx(tx.auditExecutor, {
      organizationId: invoice.organizationId,
      actorUserId: params.actor?.id ?? null,
      actorName: params.actor?.name ?? 'System',
      actorRole: params.actor?.role ?? 'SYSTEM',
      action: 'SUBSCRIPTION_PAYMENT_ORDER_RESERVED',
      entityType: 'SUBSCRIPTION_PAYMENT_ATTEMPT',
      entityId: attempt.id,
      metadata: {
        subscriptionInvoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        provider: adapter.provider,
        providerOrderId,
        amountPaise,
        attemptNumber,
        requestId: params.requestId ?? null,
      },
    });

    return { attempt, idempotentReplay: false, createInput: { ...createInput, providerOrderId } };
  });

  if (reservation.idempotentReplay || !reservation.createInput) return { attempt: reservation.attempt, idempotentReplay: reservation.idempotentReplay };

  let order: Awaited<ReturnType<SubscriptionPaymentAdapter['createOrder']>>;
  try {
    order = await adapter.createOrder(reservation.createInput);
    const orderReferenceMatches = provider === 'RAZORPAY'
      ? order.providerReference === reservation.attempt.providerOrderId && !!order.providerOrderId
      : order.providerOrderId === reservation.attempt.providerOrderId;
    if (order.provider !== provider || !orderReferenceMatches || order.amountPaise !== reservation.attempt.amountPaise || order.currency !== reservation.attempt.currency) {
      throw new PaymentAdapterError(503, 'PAYMENT_ORDER_RESPONSE_MISMATCH', 'Provider order response did not match the persisted payment reservation.');
    }
  } catch (error) {
    const definiteNonCreation = error instanceof PaymentAdapterError && isDefiniteOrderCreationRejection(provider, error.code);
    const failureCode = error instanceof PaymentAdapterError ? error.code : 'PAYMENT_ORDER_OUTCOME_UNKNOWN';
    const failureReason = error instanceof PaymentAdapterError ? error.message : 'Provider order initiation outcome is unknown.';
    const updateAt = new Date();
    const updated = await repository.transaction(async (tx) => {
      const attempt = await tx.lockPaymentAttemptById(reservation.attempt.id);
      if (!attempt) throw new SubscriptionBillingError(404, 'PAYMENT_ATTEMPT_NOT_FOUND', 'Payment order reservation was not found.');
      const oldInitiation = attempt.metadataJson.orderInitiation as Record<string, unknown> | undefined;
      const nextAttempt = await tx.updatePaymentAttempt(attempt.id, {
        ...(definiteNonCreation ? { status: 'FAILED' as const, failureCode, failureReason, completedAt: updateAt } : {}),
        metadataJson: {
          ...attempt.metadataJson,
          orderInitiation: {
            ...oldInitiation,
            state: definiteNonCreation ? 'CONFIRMED_NOT_CREATED' : 'OUTCOME_UNKNOWN',
            lastErrorCode: failureCode,
            lastErrorAt: updateAt.toISOString(),
            reconciliationAttempts: Number(oldInitiation?.reconciliationAttempts ?? 0),
            nextReconcileAt: new Date(updateAt.getTime() + 30_000).toISOString(),
          },
        },
        updatedAt: updateAt,
      });
      await recordAuditTx(tx.auditExecutor, {
        organizationId: attempt.organizationId, actorUserId: params.actor?.id ?? null,
        actorName: params.actor?.name ?? 'Payment Order Worker', actorRole: params.actor?.role ?? 'SYSTEM',
        action: definiteNonCreation ? 'SUBSCRIPTION_PAYMENT_ORDER_REJECTED' : 'SUBSCRIPTION_PAYMENT_ORDER_OUTCOME_UNKNOWN',
        entityType: 'SUBSCRIPTION_PAYMENT_ATTEMPT', entityId: attempt.id,
        metadata: { provider, providerOrderId: attempt.providerOrderId, failureCode, requestId: params.requestId ?? null },
      });
      return nextAttempt;
    });
    if (error instanceof PaymentAdapterError || error instanceof SubscriptionBillingError) throw error;
    throw new PaymentAdapterError(503, 'PAYMENT_ORDER_OUTCOME_UNKNOWN', `Payment order ${updated.providerOrderId} has an unknown provider outcome and must be reconciled before retry.`);
  }

  const finalized = await repository.transaction(async (tx) => {
    const attempt = await tx.lockPaymentAttemptById(reservation.attempt.id);
    const referenceMatches = provider === 'RAZORPAY'
      ? attempt?.providerOrderId === order.providerReference
      : attempt?.providerOrderId === order.providerOrderId;
    if (!attempt || !referenceMatches) throw new SubscriptionBillingError(409, 'PAYMENT_ORDER_RESERVATION_LOST', 'Payment order reservation no longer matches the provider response.');
    const initiation = attempt.metadataJson.orderInitiation as Record<string, unknown> | undefined;
    const updated = await tx.updatePaymentAttempt(attempt.id, {
      ...(provider === 'RAZORPAY' ? { providerOrderId: order.providerOrderId } : {}),
      metadataJson: { ...order.checkoutMetadata, orderInitiation: { ...initiation, state: 'TOKEN_READY', tokenReceivedAt: now.toISOString() } },
      updatedAt: now,
    });
    await recordAuditTx(tx.auditExecutor, {
      organizationId: attempt.organizationId, actorUserId: params.actor?.id ?? null,
      actorName: params.actor?.name ?? 'Payment Order Worker', actorRole: params.actor?.role ?? 'SYSTEM',
      action: 'SUBSCRIPTION_PAYMENT_ORDER_CONFIRMED', entityType: 'SUBSCRIPTION_PAYMENT_ATTEMPT', entityId: attempt.id,
      metadata: { provider, providerOrderId: attempt.providerOrderId, requestId: params.requestId ?? null },
    });
    return updated;
  });
  return { attempt: finalized, idempotentReplay: false };
}

export async function reconcileSubscriptionPaymentOrder(
  params: { organizationId: number; paymentAttemptId: number; actor?: SubscriptionActor; requestId?: string; now?: Date },
  repository: SubscriptionBillingRepository = createDbSubscriptionBillingRepository(),
  adapterOverride?: SubscriptionPaymentAdapter
): Promise<{ state: 'CONFIRMED_CREATED' | 'CONFIRMED_NOT_CREATED' | 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'REFUNDED' | 'CANCELLED' | 'UNKNOWN' | 'RECONCILIATION_IN_PROGRESS' | 'RETRY_BACKOFF'; attempt: SubscriptionPaymentAttemptRecord; retryAt?: string }> {
  const now = params.now ?? new Date();
  const leaseToken = randomUUID();
  const context = await repository.transaction(async (tx) => {
    const attempt = await tx.lockPaymentAttemptById(params.paymentAttemptId);
    if (!attempt || attempt.organizationId !== params.organizationId) throw new SubscriptionBillingError(404, 'PAYMENT_ATTEMPT_NOT_FOUND', 'Subscription payment attempt was not found.');
    if (!attempt.providerOrderId) throw new SubscriptionBillingError(409, 'PAYMENT_ORDER_REFERENCE_REQUIRED', 'Payment order reference is unavailable.');
    if (attempt.status === 'SUCCEEDED' || attempt.status === 'FAILED' || attempt.status === 'REFUNDED' || attempt.status === 'CANCELLED') {
      return { attempt, started: false as const, state: attempt.status as 'SUCCEEDED' | 'FAILED' | 'REFUNDED' | 'CANCELLED' };
    }
    const initiation = attempt.metadataJson.orderInitiation as Record<string, unknown> | undefined;
    const leaseUntil = typeof initiation?.reconciliationLeaseUntil === 'string' ? Date.parse(initiation.reconciliationLeaseUntil) : NaN;
    if (Number.isFinite(leaseUntil) && leaseUntil > now.getTime()) return { attempt, started: false as const, state: 'RECONCILIATION_IN_PROGRESS' as const };
    const retryAt = typeof initiation?.nextReconcileAt === 'string' ? initiation.nextReconcileAt : null;
    if (retryAt && Date.parse(retryAt) > now.getTime()) return { attempt, started: false as const, state: 'RETRY_BACKOFF' as const, retryAt };
    const nextInitiation = {
      ...initiation,
      state: 'RECONCILING',
      reconciliationLeaseToken: leaseToken,
      reconciliationLeaseUntil: new Date(now.getTime() + 60_000).toISOString(),
      reconciliationStartedAt: now.toISOString(),
      reconciliationAttempts: Number(initiation?.reconciliationAttempts ?? 0) + 1,
    };
    const reserved = await tx.updatePaymentAttempt(attempt.id, { metadataJson: { ...attempt.metadataJson, orderInitiation: nextInitiation }, updatedAt: now });
    await recordAuditTx(tx.auditExecutor, {
      organizationId: attempt.organizationId, actorUserId: params.actor?.id ?? null,
      actorName: params.actor?.name ?? 'Payment Reconciliation', actorRole: params.actor?.role ?? 'SYSTEM',
      action: 'SUBSCRIPTION_PAYMENT_RECONCILIATION_STARTED', entityType: 'SUBSCRIPTION_PAYMENT_ATTEMPT', entityId: attempt.id,
      metadata: { provider: attempt.provider, providerOrderId: attempt.providerOrderId, attemptNumber: nextInitiation.reconciliationAttempts, requestId: params.requestId ?? null },
    });
    return { attempt: reserved, started: true as const, initiation: nextInitiation };
  });

  if (!context.started) return { state: context.state, attempt: context.attempt, ...('retryAt' in context && context.retryAt ? { retryAt: context.retryAt } : {}) };
  const adapter = adapterOverride ?? getSubscriptionPaymentAdapter(context.attempt.provider === 'MANUAL_ADMIN' ? 'SANDBOX' : context.attempt.provider);
  const getStatus = adapter.getPaymentOrderStatus;
  let providerStatus: Awaited<ReturnType<NonNullable<SubscriptionPaymentAdapter['getPaymentOrderStatus']>>> | null = null;
  let statusError: unknown = null;
  try {
    if (!adapter.isConfigured() || !getStatus) throw new PaymentAdapterError(503, 'PAYMENT_RECONCILIATION_UNAVAILABLE', 'Provider status reconciliation is unavailable.');
    providerStatus = await getStatus.call(adapter, {
      providerOrderId: context.attempt.providerOrderId!,
      amountPaise: context.attempt.amountPaise,
      currency: context.attempt.currency,
    });
    const referenceMatches = providerStatus.providerOrderId === context.attempt.providerOrderId ||
      (adapter.provider === 'RAZORPAY' && providerStatus.providerReference === context.attempt.providerOrderId && !!providerStatus.resolvedProviderOrderId);
    if (providerStatus.provider !== adapter.provider || !referenceMatches || providerStatus.amountPaise !== context.attempt.amountPaise || providerStatus.currency !== context.attempt.currency) {
      throw new SubscriptionBillingError(409, 'PAYMENT_RECONCILIATION_MISMATCH', 'Provider status identity, amount, or currency does not match the stored payment order.');
    }
    if (adapter.provider === 'RAZORPAY' && providerStatus.resolvedProviderOrderId && providerStatus.resolvedProviderOrderId !== context.attempt.providerOrderId) {
      const actualOrderId = providerStatus.resolvedProviderOrderId;
      await repository.transaction(async (tx) => {
        const attempt = await tx.lockPaymentAttemptById(context.attempt.id);
        const initiation = attempt?.metadataJson.orderInitiation as Record<string, unknown> | undefined;
        if (!attempt || attempt.providerOrderId !== context.attempt.providerOrderId || initiation?.reconciliationLeaseToken !== leaseToken) {
          throw new SubscriptionBillingError(409, 'PAYMENT_ORDER_REFERENCE_CHANGED', 'Payment order reference changed during Razorpay reconciliation.');
        }
        await tx.updatePaymentAttempt(attempt.id, {
          providerOrderId: actualOrderId,
          metadataJson: { ...attempt.metadataJson, orderInitiation: { ...initiation, providerReceipt: providerStatus!.providerReference, gatewayOrderResolvedAt: now.toISOString() } },
          updatedAt: now,
        });
      });
      providerStatus.providerOrderId = actualOrderId;
    }
  } catch (error) {
    statusError = error;
    // A malformed or mismatched provider response must never be processed as a
    // verified success/failure merely because its status field looked terminal.
    providerStatus = null;
  }

  if (providerStatus && (providerStatus.status === 'SUCCEEDED' || providerStatus.status === 'FAILED')) {
    const eventType: SubscriptionWebhookEventType = providerStatus.status === 'SUCCEEDED' ? 'payment.succeeded' : 'payment.failed';
    const eventId = createHash('sha256').update(`${adapter.provider}:${providerStatus.providerOrderId}:${providerStatus.status}:${providerStatus.providerPaymentId ?? ''}`).digest('hex');
    const event: ParsedPaymentWebhookEvent = {
      eventId, eventType, providerOrderId: providerStatus.providerOrderId,
      providerPaymentId: providerStatus.providerPaymentId, providerRefundId: null,
      amountPaise: providerStatus.amountPaise, currency: providerStatus.currency,
      failureCode: providerStatus.status === 'FAILED' ? 'PROVIDER_STATUS_FAILED' : null,
      failureReason: providerStatus.status === 'FAILED' ? 'Paytm transaction status reconciliation confirmed failure.' : null,
      occurredAt: now, rawPayload: { source: 'SERVER_STATUS_RECONCILIATION', orderId: providerStatus.providerOrderId, status: providerStatus.status },
    };
    try {
      await processSubscriptionWebhook({
        provider: adapter.provider, rawBody: Buffer.from(JSON.stringify(event.rawPayload)), requestId: params.requestId, now,
        [TRUSTED_PROVIDER_STATUS_EVENT]: event,
      }, repository, adapter);
    } catch (error) { statusError = error; providerStatus = null; }
  }

  const finishedAt = new Date();
  return repository.transaction(async (tx) => {
    const attempt = await tx.lockPaymentAttemptById(context.attempt.id);
    if (!attempt) throw new SubscriptionBillingError(404, 'PAYMENT_ATTEMPT_NOT_FOUND', 'Subscription payment attempt was not found.');
    const current = attempt.metadataJson.orderInitiation as Record<string, unknown> | undefined;
    if (current?.reconciliationLeaseToken !== leaseToken) {
      return { state: ['SUCCEEDED', 'FAILED', 'REFUNDED', 'CANCELLED'].includes(attempt.status) ? attempt.status as 'SUCCEEDED' | 'FAILED' | 'REFUNDED' | 'CANCELLED' : 'UNKNOWN', attempt };
    }
    const rawStatus = providerStatus?.status ?? 'UNKNOWN';
    const isNotCreated = rawStatus === 'CONFIRMED_NOT_CREATED';
    const isTerminal = rawStatus === 'SUCCEEDED' || rawStatus === 'FAILED' || isNotCreated;
    const attempts = Math.max(1, Number(current.reconciliationAttempts ?? 1));
    const backoffMs = Math.min(30_000 * 2 ** Math.min(attempts - 1, 6), 30 * 60_000);
    const nextInitiation = {
      ...current,
      state: isNotCreated ? 'CONFIRMED_NOT_CREATED' : rawStatus === 'SUCCEEDED' ? 'RECONCILED_SUCCEEDED' : rawStatus === 'FAILED' ? 'RECONCILED_FAILED' : rawStatus === 'PENDING' || rawStatus === 'CONFIRMED_CREATED' ? 'PROVIDER_PENDING' : 'OUTCOME_UNKNOWN',
      lastReconciliationAt: finishedAt.toISOString(),
      lastReconciliationStatus: rawStatus,
      lastReconciliationErrorCode: statusError instanceof PaymentAdapterError || statusError instanceof SubscriptionBillingError ? statusError.code : statusError ? 'PROVIDER_STATUS_UNAVAILABLE' : null,
      reconciliationLeaseToken: null,
      reconciliationLeaseUntil: null,
      nextReconcileAt: isTerminal ? null : new Date(finishedAt.getTime() + backoffMs).toISOString(),
    };
    const patch: Partial<typeof schema.subscriptionPaymentAttempts.$inferInsert> = {
      metadataJson: { ...attempt.metadataJson, orderInitiation: nextInitiation }, updatedAt: finishedAt,
    };
    if (rawStatus === 'PENDING' || rawStatus === 'CONFIRMED_CREATED') patch.status = 'PENDING';
    if (isNotCreated) {
      patch.status = 'FAILED'; patch.failureCode = 'PROVIDER_CONFIRMED_NOT_CREATED';
      patch.failureReason = 'Provider confirmed the reserved order was not created.'; patch.completedAt = finishedAt;
    }
    const updated = await tx.updatePaymentAttempt(attempt.id, patch);
    await recordAuditTx(tx.auditExecutor, {
      organizationId: attempt.organizationId, actorUserId: params.actor?.id ?? null,
      actorName: params.actor?.name ?? 'Payment Reconciliation', actorRole: params.actor?.role ?? 'SYSTEM',
      action: isTerminal ? 'SUBSCRIPTION_PAYMENT_RECONCILIATION_TERMINAL' : 'SUBSCRIPTION_PAYMENT_RECONCILIATION_RESULT',
      entityType: 'SUBSCRIPTION_PAYMENT_ATTEMPT', entityId: attempt.id,
      metadata: { provider: attempt.provider, providerOrderId: attempt.providerOrderId, status: rawStatus, errorCode: nextInitiation.lastReconciliationErrorCode, requestId: params.requestId ?? null },
    });
    const responseState = ['SUCCEEDED', 'FAILED', 'REFUNDED', 'CANCELLED'].includes(updated.status) ? updated.status as 'SUCCEEDED' | 'FAILED' | 'REFUNDED' | 'CANCELLED' : rawStatus;
    return { state: responseState as 'CONFIRMED_CREATED' | 'CONFIRMED_NOT_CREATED' | 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN' | 'REFUNDED' | 'CANCELLED', attempt: updated, ...(!isTerminal ? { retryAt: String(nextInitiation.nextReconcileAt) } : {}) };
  });
}

/** Verify Razorpay's checkout signature, then independently fetch provider state before applying payment effects. */
export async function verifyRazorpayCheckoutAndReconcile(
  params:{organizationId:number;paymentAttemptId:number;providerOrderId:string;providerPaymentId:string;signature:string;actor?:SubscriptionActor;requestId?:string;now?:Date},
  repository:SubscriptionBillingRepository=createDbSubscriptionBillingRepository(),
  adapterOverride?:SubscriptionPaymentAdapter
) {
  const adapter=adapterOverride??getSubscriptionPaymentAdapter('RAZORPAY');
  const attempt=await repository.transaction(async tx=>{
    const row=await tx.lockPaymentAttemptById(params.paymentAttemptId);
    if(!row||row.organizationId!==params.organizationId)throw new SubscriptionBillingError(404,'PAYMENT_ATTEMPT_NOT_FOUND','Subscription payment attempt was not found.');
    if(row.provider!=='RAZORPAY'||!row.providerOrderId||row.providerOrderId!==params.providerOrderId)throw new SubscriptionBillingError(409,'PAYMENT_ORDER_MISMATCH','Razorpay order does not match this organization payment attempt.');
    if(!['CREATED','PENDING'].includes(row.status))throw new SubscriptionBillingError(409,'PAYMENT_NOT_CONFIRMABLE','This payment attempt is no longer awaiting confirmation.');
    return row;
  });
  if(!adapter.isConfigured()||!adapter.verifyCheckoutSignature)throw new PaymentAdapterError(503,'PROVIDER_NOT_CONFIGURED','Razorpay Test Mode checkout verification is not configured.');
  if(!adapter.verifyCheckoutSignature({providerOrderId:attempt.providerOrderId!,providerPaymentId:params.providerPaymentId,signature:params.signature}))throw new SubscriptionBillingError(401,'INVALID_CHECKOUT_SIGNATURE','Razorpay checkout signature is invalid.');
  // The callback signature binds payment and order ids; only the subsequent authenticated API read can confirm capture and amount.
  return reconcileSubscriptionPaymentOrder({organizationId:params.organizationId,paymentAttemptId:params.paymentAttemptId,actor:params.actor,requestId:params.requestId,now:params.now},repository,adapter);
}

export async function cancelRazorpayCheckoutAttempt(
  params: {
    organizationId: number;
    paymentAttemptId: number;
    reason?: string;
    actor?: SubscriptionActor;
    requestId?: string;
    now?: Date;
  },
  repository: SubscriptionBillingRepository = createDbSubscriptionBillingRepository(),
  adapterOverride?: SubscriptionPaymentAdapter
): Promise<{ cancelled: boolean; state: string; attempt: SubscriptionPaymentAttemptRecord }> {
  const adapter = adapterOverride ?? getSubscriptionPaymentAdapter('RAZORPAY');
  const existing = await repository.transaction(async (tx) => {
    const row = await tx.lockPaymentAttemptById(params.paymentAttemptId);
    if (!row || row.organizationId !== params.organizationId) {
      throw new SubscriptionBillingError(404, 'PAYMENT_ATTEMPT_NOT_FOUND', 'Subscription payment attempt was not found.');
    }
    return row;
  });

  if (['SUCCEEDED', 'FAILED', 'REFUNDED', 'CANCELLED'].includes(existing.status)) {
    return { cancelled: existing.status === 'CANCELLED', state: existing.status, attempt: existing };
  }

  if (
    existing.provider === 'RAZORPAY' &&
    existing.providerOrderId &&
    adapter.isConfigured() &&
    adapter.getPaymentOrderStatus
  ) {
    const status = await adapter.getPaymentOrderStatus({
      providerOrderId: existing.providerOrderId,
      amountPaise: existing.amountPaise,
      currency: existing.currency,
    });
    if (status.status === 'SUCCEEDED') {
      const reconciled = await reconcileSubscriptionPaymentOrder(
        {
          organizationId: params.organizationId,
          paymentAttemptId: params.paymentAttemptId,
          actor: params.actor,
          requestId: params.requestId,
          now: params.now,
        },
        repository,
        adapter
      );
      return { cancelled: false, state: reconciled.state, attempt: reconciled.attempt };
    }
  }

  const now = params.now ?? new Date();
  const reason = params.reason?.trim() || 'Checkout modal closed before payment completion.';
  return repository.transaction(async (tx) => {
    const locked = await tx.lockPaymentAttemptById(params.paymentAttemptId);
    if (!locked || locked.organizationId !== params.organizationId) {
      throw new SubscriptionBillingError(404, 'PAYMENT_ATTEMPT_NOT_FOUND', 'Subscription payment attempt was not found.');
    }
    if (['SUCCEEDED', 'FAILED', 'REFUNDED', 'CANCELLED'].includes(locked.status)) {
      return { cancelled: locked.status === 'CANCELLED', state: locked.status, attempt: locked };
    }
    const updated = await tx.updatePaymentAttempt(locked.id, {
      status: 'CANCELLED',
      failureCode: 'CHECKOUT_CANCELLED',
      failureReason: reason,
      completedAt: now,
      updatedAt: now,
    });
    await recordAuditTx(tx.auditExecutor, {
      organizationId: locked.organizationId,
      actorUserId: params.actor?.id ?? null,
      actorName: params.actor?.name ?? 'Owner',
      actorRole: params.actor?.role ?? 'OWNER',
      action: 'SUBSCRIPTION_PAYMENT_CANCELLED',
      entityType: 'SUBSCRIPTION_PAYMENT_ATTEMPT',
      entityId: locked.id,
      metadata: {
        subscriptionInvoiceId: locked.subscriptionInvoiceId,
        provider: locked.provider,
        providerOrderId: locked.providerOrderId,
        reason,
        requestId: params.requestId ?? null,
      },
    });
    return { cancelled: true, state: 'CANCELLED', attempt: updated };
  });
}

export async function processSubscriptionWebhook(
  params: {
    provider: SubscriptionPaymentProvider;
    rawBody: Buffer;
    signatureHeader?: string;
    webhookSecret?: string;
    requestId?: string;
    providerEventId?: string;
    now?: Date;
    [TRUSTED_PROVIDER_STATUS_EVENT]?: ParsedPaymentWebhookEvent;
  },
  repositoryOverride?: SubscriptionBillingRepository,
  adapterOverride?: SubscriptionPaymentAdapter
): Promise<{
  status: 'PROCESSED' | 'IGNORED_REPLAY' | 'IGNORED_UNMATCHED';
  eventId: string;
  eventType: string;
  attemptId?: number;
  invoiceId?: number;
  webhookEventId: number;
}> {
  const repository = repositoryOverride ?? createDbSubscriptionBillingRepository();
  const adapter = adapterOverride ?? getSubscriptionPaymentAdapter(params.provider);
  if (!adapter.isConfigured()) {
    throw new PaymentAdapterError(
      503,
      'PROVIDER_NOT_CONFIGURED',
      `${params.provider} payment webhook provider is not configured.`
    );
  }

  const trustedStatusEvent = params[TRUSTED_PROVIDER_STATUS_EVENT];
  let parsedEvent: ParsedPaymentWebhookEvent | null;
  if (trustedStatusEvent) {
    parsedEvent = trustedStatusEvent;
  } else {
    const verification = adapter.verifyWebhookSignature({
      rawBody: params.rawBody,
      signatureHeader: params.signatureHeader,
      secret: params.webhookSecret,
    });
    if (!verification.valid) {
      throw new SubscriptionBillingError(
        401,
        'INVALID_WEBHOOK_SIGNATURE',
        verification.reason ?? 'Invalid webhook signature.'
      );
    }

    let rawJson: unknown;
    try {
      rawJson = params.provider === 'PAYTM'
        ? Object.fromEntries(new URLSearchParams(params.rawBody.toString('utf8')))
        : JSON.parse(params.rawBody.toString('utf8'));
    } catch {
      throw new SubscriptionBillingError(400, 'INVALID_WEBHOOK_JSON', 'Malformed webhook JSON.');
    }
    if (params.provider === 'RAZORPAY' && params.providerEventId && rawJson && typeof rawJson === 'object' && !Array.isArray(rawJson)) {
      rawJson = { ...rawJson as Record<string, unknown>, _razorpayEventId: params.providerEventId };
    }
    parsedEvent = adapter.parseWebhookEvent(rawJson);
  }
  if (!parsedEvent) {
    throw new SubscriptionBillingError(
      400,
      'INVALID_WEBHOOK_PAYLOAD',
      'Unsupported or invalid payment webhook payload.'
    );
  }

  const confirmedEvent = trustedStatusEvent
    ? trustedStatusEvent
    : adapter.confirmPaymentEvent
      ? await adapter.confirmPaymentEvent(parsedEvent)
      : parsedEvent;
  if (!confirmedEvent) {
    throw new SubscriptionBillingError(
      503,
      'PAYMENT_OUTCOME_UNRESOLVED',
      'Provider payment outcome is pending or unknown and requires reconciliation.'
    );
  }
  if (
    (confirmedEvent.providerOrderId !== parsedEvent.providerOrderId && !(params.provider === 'RAZORPAY' && parsedEvent.eventType.startsWith('refund.') && confirmedEvent.providerRefundId === parsedEvent.providerRefundId)) ||
    confirmedEvent.amountPaise !== parsedEvent.amountPaise ||
    confirmedEvent.currency !== parsedEvent.currency
  ) {
    throw new SubscriptionBillingError(
      409,
      'PAYMENT_CONFIRMATION_MISMATCH',
      'Provider status does not match the signed payment callback.'
    );
  }

  const payloadHash = createHash('sha256').update(params.rawBody).digest('hex');
  const now = params.now ?? new Date();

  const outcome: {
    status: 'PROCESSED' | 'IGNORED_REPLAY' | 'IGNORED_UNMATCHED';
    eventId: string;
    eventType: string;
    attemptId?: number;
    invoiceId?: number;
    wasRenewal?: boolean;
    shouldNotify?: boolean;
    webhookEventId: number;
  } = await repository.transaction(async (tx) => {
    const existingWebhook = await tx.findWebhookEvent(adapter.provider, parsedEvent.eventId);
    if (existingWebhook) {
      if (existingWebhook.payloadHash !== payloadHash) {
        throw new SubscriptionBillingError(
          409,
          'WEBHOOK_PAYLOAD_MISMATCH',
          'Webhook eventId replayed with a different payload.'
        );
      }
      return {
        status: 'IGNORED_REPLAY',
        eventId: parsedEvent.eventId,
        eventType: parsedEvent.eventType,
        webhookEventId: existingWebhook.id,
      };
    }

    const webhookRecord = await tx.insertWebhookEvent({
      provider: adapter.provider,
      eventId: parsedEvent.eventId,
      eventType: parsedEvent.eventType,
      signatureVerified: true,
      processingStatus: 'RECEIVED',
      payloadHash,
      payloadJson: parsedEvent.rawPayload,
      receivedAt: now,
    });

    const attempt = await tx.lockPaymentAttemptByProviderOrderId(
      adapter.provider,
      parsedEvent.providerOrderId
    );
    if (!attempt) {
      await tx.updateWebhookEvent(webhookRecord.id, {
        processingStatus: 'IGNORED',
        errorMessage: `No payment attempt found for providerOrderId=${parsedEvent.providerOrderId}`,
        processedAt: now,
      });
      return {
        status: 'IGNORED_UNMATCHED',
        eventId: parsedEvent.eventId,
        eventType: parsedEvent.eventType,
        webhookEventId: webhookRecord.id,
      };
    }

    const invoice = await tx.lockInvoiceById(attempt.subscriptionInvoiceId);
    if (!invoice) {
      await tx.updateWebhookEvent(webhookRecord.id, {
        processingStatus: 'FAILED',
        errorMessage: 'Referenced subscription invoice not found.',
        processedAt: now,
      });
      throw new SubscriptionBillingError(
        404,
        'SUBSCRIPTION_INVOICE_NOT_FOUND',
        'Subscription invoice not found.'
      );
    }

    const settings = await getActivePlatformSettingsTx(tx.settingsTx, now);

    let wasRenewal = false;
    let shouldNotify = false;
    if (confirmedEvent.eventType === 'payment.succeeded') {
      if (attempt.status !== 'SUCCEEDED' && attempt.status !== 'REFUNDED') {
        shouldNotify = true;
        if (
          confirmedEvent.amountPaise === null ||
          confirmedEvent.amountPaise !== attempt.amountPaise ||
          confirmedEvent.currency !== attempt.currency ||
          invoice.currency !== attempt.currency
        ) {
          throw new SubscriptionBillingError(
            409,
            'PAYMENT_AMOUNT_OR_CURRENCY_MISMATCH',
            'Verified payment amount or currency does not match the invoice attempt.'
          );
        }
        const remainingPaise = invoice.totalPaise - invoice.paidPaise;
        if (confirmedEvent.amountPaise > remainingPaise) {
          throw new SubscriptionBillingError(
            409,
            'PAYMENT_EXCEEDS_INVOICE_BALANCE',
            'Verified payment exceeds the remaining invoice balance and requires reconciliation.'
          );
        }
        if (!confirmedEvent.providerPaymentId) {
          throw new SubscriptionBillingError(
            409,
            'PAYMENT_REFERENCE_REQUIRED',
            'Verified provider payment reference is required.'
          );
        }
        await tx.updatePaymentAttempt(attempt.id, {
          status: 'SUCCEEDED',
          providerPaymentId: confirmedEvent.providerPaymentId,
          completedAt: now,
          updatedAt: now,
        });

        const paidDelta = confirmedEvent.amountPaise;
        const nextPaidPaise = invoice.paidPaise + paidDelta;
        const invoiceSettled = nextPaidPaise >= invoice.totalPaise;

        await tx.updateInvoice(invoice.id, {
          paidPaise: BigInt(nextPaidPaise),
          status: invoiceSettled ? 'PAID' : 'PARTIALLY_PAID',
          paidAt: invoiceSettled ? now : invoice.paidAt,
          updatedAt: now,
        });

        if (invoiceSettled) {
          const org = await tx.subscriptionTx.lockOrganization(invoice.organizationId);
          if (org) {
            if (org.subscriptionStatus === 'ACTIVE') {
              wasRenewal = true;
              await renewSubscriptionTx(tx.subscriptionTx, {
                organizationId: org.id,
                billingPeriod: invoice.billingPeriod as SubscriptionBillingPeriod,
                pricingRuleId: invoicePricingRuleId(invoice),
                reason: `Subscription renewed via invoice ${invoice.invoiceNumber}.`,
                now,
                requestId: params.requestId,
              });
            } else {
              await convertTrialToPaidTx(tx.subscriptionTx, {
                organizationId: org.id,
                billingPeriod: invoice.billingPeriod as SubscriptionBillingPeriod,
                pricingRuleId: invoicePricingRuleId(invoice),
                reason: `Subscription activated via invoice ${invoice.invoiceNumber}.`,
                now,
                requestId: params.requestId,
              });
            }
          }
        }

        await recordAuditTx(tx.auditExecutor, {
          organizationId: invoice.organizationId,
          actorUserId: null,
          actorName: 'Payment Webhook',
          actorRole: 'SYSTEM',
          action: 'SUBSCRIPTION_PAYMENT_SUCCEEDED',
          entityType: 'SUBSCRIPTION_PAYMENT_ATTEMPT',
          entityId: attempt.id,
          metadata: {
            subscriptionInvoiceId: invoice.id,
            invoiceNumber: invoice.invoiceNumber,
            provider: adapter.provider,
            eventId: parsedEvent.eventId,
            paidDeltaPaise: paidDelta,
            requestId: params.requestId ?? null,
          },
        });
      }
    } else if (confirmedEvent.eventType === 'payment.failed') {
      // Provider callbacks can arrive out of order. A confirmed success is terminal for
      // this payment attempt; a late failure must never reverse it or age the invoice.
      if (attempt.status === 'SUCCEEDED' || attempt.status === 'REFUNDED') {
        await tx.updateWebhookEvent(webhookRecord.id, {
          processingStatus: 'PROCESSED',
          errorMessage: 'Ignored late failure callback for a successful payment attempt.',
          processedAt: now,
        });
        return {
          status: 'PROCESSED',
          eventId: parsedEvent.eventId,
          eventType: parsedEvent.eventType,
          attemptId: attempt.id,
          invoiceId: invoice.id,
          webhookEventId: webhookRecord.id,
        };
      }
      if (attempt.status !== 'FAILED') {
        shouldNotify = true;
      }
      const canScheduleRetry = attempt.attemptNumber < settings.paymentRetryMaxAttempts;
      const nextRetryAt = canScheduleRetry
        ? new Date(now.getTime() + settings.paymentRetryBackoffHours * 3_600_000)
        : null;

      await tx.updatePaymentAttempt(attempt.id, {
        status: 'FAILED',
        failureCode: parsedEvent.failureCode ?? 'PAYMENT_FAILED',
        failureReason: parsedEvent.failureReason ?? 'Payment failed at provider.',
        nextRetryAt,
        completedAt: now,
        updatedAt: now,
      });

      if (invoice.status !== 'PAID' && invoice.status !== 'VOID' && invoice.status !== 'REFUNDED') {
        await tx.updateInvoice(invoice.id, {
          status: 'PAST_DUE',
          updatedAt: now,
        });
      }

      const org = await tx.subscriptionTx.lockOrganization(invoice.organizationId);
      if (org) {
        if (org.subscriptionStatus === 'ACTIVE' || org.subscriptionStatus === 'TRIALING') {
          await markSubscriptionPastDueTx(tx.subscriptionTx, {
            organizationId: org.id,
            reason: `Payment attempt #${attempt.attemptNumber} failed for invoice ${invoice.invoiceNumber}.`,
            now,
            requestId: params.requestId,
          });
        } else if (org.subscriptionStatus === 'PAST_DUE' && !canScheduleRetry) {
          await reconcilePastDueGraceExpiryTx(tx.subscriptionTx, {
            organizationId: org.id,
            now,
            requestId: params.requestId,
          });
        }
      }

      await recordAuditTx(tx.auditExecutor, {
        organizationId: invoice.organizationId,
        actorUserId: null,
        actorName: 'Payment Webhook',
        actorRole: 'SYSTEM',
        action: 'SUBSCRIPTION_PAYMENT_FAILED',
        entityType: 'SUBSCRIPTION_PAYMENT_ATTEMPT',
        entityId: attempt.id,
        metadata: {
          subscriptionInvoiceId: invoice.id,
          invoiceNumber: invoice.invoiceNumber,
          provider: adapter.provider,
          eventId: parsedEvent.eventId,
          failureCode: parsedEvent.failureCode,
          nextRetryAt: nextRetryAt?.toISOString() ?? null,
          requestId: params.requestId ?? null,
        },
      });
    } else if (confirmedEvent.eventType === 'refund.succeeded' || confirmedEvent.eventType === 'refund.failed') {
      if (parsedEvent.providerRefundId) {
        const existingRefund = await tx.findRefundByProviderRefundId(
          adapter.provider,
          parsedEvent.providerRefundId
        );
        if (!existingRefund) {
          throw new SubscriptionBillingError(404, 'REFUND_NOT_FOUND', 'Provider refund reference is not associated with a recorded refund.');
        }
        if (confirmedEvent.eventType === 'refund.succeeded' && existingRefund.status === 'PENDING') {
          if (confirmedEvent.amountPaise !== existingRefund.amountPaise || invoice.paidPaise < existingRefund.amountPaise) {
            throw new SubscriptionBillingError(409, 'REFUND_AMOUNT_MISMATCH', 'Confirmed refund amount does not match the pending refund record.');
          }
          const remainingPaid = invoice.paidPaise - existingRefund.amountPaise;
          await tx.updateRefund(existingRefund.id, { status: 'SUCCEEDED', processedAt: now });
          await tx.updateInvoice(invoice.id, {
            paidPaise: BigInt(remainingPaid),
            status: remainingPaid === 0 ? 'REFUNDED' : remainingPaid < invoice.totalPaise ? 'PARTIALLY_PAID' : 'PAID',
            updatedAt: now,
          });
        } else if (confirmedEvent.eventType === 'refund.failed' && existingRefund.status === 'PENDING') {
          await tx.updateRefund(existingRefund.id, { status: 'FAILED', processedAt: now });
        }
      }
    }

    await tx.updateWebhookEvent(webhookRecord.id, {
      processingStatus: 'PROCESSED',
      processedAt: now,
    });

    return {
      status: 'PROCESSED',
      eventId: parsedEvent.eventId,
      eventType: parsedEvent.eventType,
      attemptId: attempt.id,
      invoiceId: invoice.id,
      wasRenewal,
      shouldNotify,
      webhookEventId: webhookRecord.id,
    };
  });

  if (
    !repositoryOverride &&
    outcome.status === 'PROCESSED' &&
    outcome.shouldNotify &&
    outcome.invoiceId &&
    (outcome.eventType === 'payment.succeeded' || outcome.eventType === 'payment.failed')
  ) {
    const [invRow] = await db
      .select({
        id: schema.subscriptionInvoices.id,
        organizationId: schema.subscriptionInvoices.organizationId,
        invoiceNumber: schema.subscriptionInvoices.invoiceNumber,
        totalPaise: schema.subscriptionInvoices.totalPaise,
        billingPeriod: schema.subscriptionInvoices.billingPeriod,
      })
      .from(schema.subscriptionInvoices)
      .where(eq(schema.subscriptionInvoices.id, outcome.invoiceId))
      .limit(1);
    if (invRow) {
      const [orgRow] = await db
        .select({ name: schema.organizations.name })
        .from(schema.organizations)
        .where(eq(schema.organizations.id, invRow.organizationId))
        .limit(1);
      if (orgRow) {
        const amountRupees = `₹${(Number(invRow.totalPaise) / 100).toLocaleString('en-IN', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`;
        await enqueueSubscriptionWhatsAppAlertSafe({
          organizationId: invRow.organizationId,
          organizationName: orgRow.name,
          eventKind:
            outcome.eventType === 'payment.succeeded'
              ? outcome.wasRenewal
                ? 'RENEWAL_CONFIRMATION'
                : 'PAYMENT_RECEIPT'
              : 'PAYMENT_FAILURE',
          idempotencyKey: `sub-event:${outcome.eventId}:${outcome.eventType}:wa`,
          invoiceNumber: invRow.invoiceNumber,
          amountRupees,
          paidDate: new Date().toISOString().slice(0, 10),
          billingPeriod: invRow.billingPeriod,
          reason: parsedEvent.failureReason || 'Payment failed at gateway.',
        });
      }
    }
  }

  return outcome;
}

export async function recordSubscriptionRefund(
  params: {
    organizationId: number;
    subscriptionInvoiceId: number;
    paymentAttemptId: number;
    amountPaise?: number;
    reason: string;
    idempotencyKey: string;
    actor: SubscriptionActor;
    requestId?: string;
    now?: Date;
  },
  repository: SubscriptionBillingRepository = createDbSubscriptionBillingRepository(),
  adapterOverride?: SubscriptionPaymentAdapter
): Promise<{
  refund: SubscriptionRefundRecord;
  invoice: SubscriptionInvoiceRecord;
  idempotentReplay: boolean;
}> {
  const idempotencyKey = params.idempotencyKey.trim();
  if (!idempotencyKey) {
    throw new SubscriptionBillingError(
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
      'idempotencyKey is required.'
    );
  }
  const reason = params.reason.trim();
  if (reason.length < 3) {
    throw new SubscriptionBillingError(
      400,
      'REASON_REQUIRED',
      'A refund reason (at least 3 characters) is required.'
    );
  }
  const now = params.now ?? new Date();

  const reservation = await repository.transaction(async (tx) => {
    const existingRefund = await tx.findRefundByIdempotencyKey(
      params.organizationId,
      idempotencyKey
    );
    if (existingRefund) {
      const invoice = await tx.lockInvoiceById(existingRefund.subscriptionInvoiceId);
      if (!invoice) {
        throw new SubscriptionBillingError(404, 'SUBSCRIPTION_INVOICE_NOT_FOUND', 'Invoice not found.');
      }
      return { refund: existingRefund, invoice, attempt: null, adapter: null, idempotentReplay: true };
    }

    const invoice = await tx.lockInvoiceById(params.subscriptionInvoiceId);
    if (!invoice || invoice.organizationId !== params.organizationId) {
      throw new SubscriptionBillingError(
        404,
        'SUBSCRIPTION_INVOICE_NOT_FOUND',
        'Subscription invoice not found.'
      );
    }

    const attempt = await tx.lockPaymentAttemptById(params.paymentAttemptId);
    if (
      !attempt ||
      attempt.organizationId !== params.organizationId ||
      attempt.subscriptionInvoiceId !== invoice.id
    ) {
      throw new SubscriptionBillingError(
        404,
        'PAYMENT_ATTEMPT_NOT_FOUND',
        'Payment attempt not found for this invoice.'
      );
    }
    if (attempt.status !== 'SUCCEEDED') {
      throw new SubscriptionBillingError(
        409,
        'PAYMENT_NOT_REFUNDABLE',
        'Only succeeded payment attempts can be refunded.'
      );
    }

    const existingRefunds = await tx.listRefundsForPaymentAttempt(attempt.id);
    const alreadyRefunded = existingRefunds
      .filter((refund) => refund.status === 'PENDING' || refund.status === 'SUCCEEDED')
      .reduce((sum, refund) => sum + refund.amountPaise, 0);
    const refundableAmount = Math.min(attempt.amountPaise - alreadyRefunded, invoice.paidPaise);

    const refundAmount = params.amountPaise ?? attempt.amountPaise;
    if (
      !Number.isSafeInteger(refundAmount) ||
      refundAmount <= 0 ||
      refundAmount > refundableAmount
    ) {
      throw new SubscriptionBillingError(
        400,
        'INVALID_REFUND_AMOUNT',
        'Refund amount must be positive and cannot exceed the remaining refundable payment balance.'
      );
    }

    const adapter =
      adapterOverride ??
      getSubscriptionPaymentAdapter(
        attempt.provider === 'MANUAL_ADMIN' ? 'SANDBOX' : attempt.provider
      );
    if (!adapter.isConfigured()) {
      throw new PaymentAdapterError(
        503,
        'PROVIDER_NOT_CONFIGURED',
        `${adapter.provider} refund adapter is not configured.`
      );
    }

    const refundReference = `PGMR${createHash('sha256')
      .update(`${invoice.organizationId}:${invoice.id}:${idempotencyKey}`)
      .digest('hex').slice(0, 30).toUpperCase()}`;

    const refund = await tx.insertRefund({
      organizationId: invoice.organizationId,
      subscriptionInvoiceId: invoice.id,
      paymentAttemptId: attempt.id,
      provider: attempt.provider,
      providerRefundId: refundReference,
      amountPaise: BigInt(refundAmount),
      status: 'PENDING',
      reason,
      idempotencyKey,
      initiatedByUserId: params.actor.id,
      processedAt: null,
      createdAt: now,
    });

    await tx.subscriptionTx.insertSubscriptionEvent({
      subscriptionId: invoice.subscriptionId,
      organizationId: invoice.organizationId,
      eventType: 'SUBSCRIPTION_REFUND_INITIATED',
      fromStatus: null,
      toStatus: 'PENDING',
      actorUserId: params.actor.id,
      reason,
      metadataJson: {
        subscriptionInvoiceId: invoice.id,
        paymentAttemptId: attempt.id,
        refundId: refund.id,
        amountPaise: refundAmount,
      },
    });

    await recordAuditTx(tx.auditExecutor, {
      organizationId: invoice.organizationId,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: 'SUBSCRIPTION_REFUND_INITIATED',
      entityType: 'SUBSCRIPTION_REFUND',
      entityId: refund.id,
      metadata: {
        subscriptionInvoiceId: invoice.id,
        paymentAttemptId: attempt.id,
        amountPaise: refundAmount,
        providerRefundReference: refund.providerRefundId,
        reason,
        requestId: params.requestId ?? null,
      },
    });

    return { refund, invoice, attempt, adapter, idempotentReplay: false };
  });

  if (reservation.idempotentReplay || !reservation.attempt || !reservation.adapter) {
    return { refund: reservation.refund, invoice: reservation.invoice, idempotentReplay: reservation.idempotentReplay };
  }

  // Reserve the refund reference in the database before making the external request.
  // If the connection outcome is ambiguous, the stable reference can be reconciled
  // without creating a second logical refund or prematurely changing paid totals.
  const gatewayRefund = await reservation.adapter.refundPayment({
    organizationId: reservation.invoice.organizationId,
    subscriptionInvoiceId: reservation.invoice.id,
    providerOrderId: reservation.attempt.providerOrderId ?? `order_${reservation.attempt.id}`,
    providerPaymentId: reservation.attempt.providerPaymentId,
    amountPaise: reservation.refund.amountPaise,
    reason,
    idempotencyKey,
    providerRefundReference: reservation.refund.providerRefundId ?? undefined,
  });

  return repository.transaction(async (tx) => {
    const refund = await tx.findRefundByProviderRefundId(reservation.refund.provider, reservation.refund.providerRefundId!);
    if (!refund) throw new SubscriptionBillingError(404, 'REFUND_NOT_FOUND', 'Pending refund reservation was not found.');
    const invoice = await tx.lockInvoiceById(refund.subscriptionInvoiceId);
    if (!invoice) throw new SubscriptionBillingError(404, 'SUBSCRIPTION_INVOICE_NOT_FOUND', 'Invoice not found.');
    const settledRefund = await tx.updateRefund(refund.id, {
      providerRefundId: gatewayRefund.providerRefundId,
      status: gatewayRefund.status,
      processedAt: gatewayRefund.status === 'SUCCEEDED' ? now : null,
    });
    if (gatewayRefund.status !== 'SUCCEEDED') {
      if (gatewayRefund.status === 'FAILED') {
        await tx.subscriptionTx.insertSubscriptionEvent({
          subscriptionId: invoice.subscriptionId, organizationId: invoice.organizationId,
          eventType: 'SUBSCRIPTION_REFUND_FAILED', fromStatus: 'PENDING', toStatus: 'FAILED',
          actorUserId: params.actor.id, reason,
          metadataJson: { subscriptionInvoiceId: invoice.id, paymentAttemptId: reservation.attempt.id, refundId: refund.id },
        });
        await recordAuditTx(tx.auditExecutor, {
          organizationId: invoice.organizationId, actorUserId: params.actor.id, actorName: params.actor.name,
          actorRole: params.actor.role, action: 'SUBSCRIPTION_REFUND_FAILED', entityType: 'SUBSCRIPTION_REFUND', entityId: refund.id,
          metadata: { provider: reservation.attempt.provider, providerRefundId: settledRefund.providerRefundId, amountPaise: refund.amountPaise },
        });
      }
      return { refund: settledRefund, invoice, idempotentReplay: false };
    }
    if (invoice.paidPaise < refund.amountPaise) {
      throw new SubscriptionBillingError(409, 'REFUND_AMOUNT_MISMATCH', 'Confirmed refund exceeds the paid invoice balance.');
    }
    const remainingPaid = invoice.paidPaise - refund.amountPaise;
    const updatedInvoice = await tx.updateInvoice(invoice.id, {
      paidPaise: BigInt(remainingPaid),
      status: remainingPaid === 0 ? 'REFUNDED' : remainingPaid < invoice.totalPaise ? 'PARTIALLY_PAID' : 'PAID',
      updatedAt: now,
    });
    const attempt = await tx.lockPaymentAttemptById(refund.paymentAttemptId);
    if (attempt && refund.amountPaise === attempt.amountPaise) {
      await tx.updatePaymentAttempt(attempt.id, { status: 'REFUNDED', updatedAt: now });
    }
    await tx.subscriptionTx.insertSubscriptionEvent({
      subscriptionId: invoice.subscriptionId, organizationId: invoice.organizationId,
      eventType: 'SUBSCRIPTION_REFUND_SUCCEEDED', fromStatus: 'PENDING', toStatus: 'SUCCEEDED',
      actorUserId: params.actor.id, reason,
      metadataJson: { subscriptionInvoiceId: invoice.id, paymentAttemptId: refund.paymentAttemptId, refundId: refund.id, amountPaise: refund.amountPaise },
    });
    await recordAuditTx(tx.auditExecutor, {
      organizationId: invoice.organizationId, actorUserId: params.actor.id,
      actorName: params.actor.name, actorRole: params.actor.role,
      action: 'SUBSCRIPTION_REFUND_SUCCEEDED', entityType: 'SUBSCRIPTION_REFUND', entityId: refund.id,
      metadata: { subscriptionInvoiceId: invoice.id, providerRefundId: settledRefund.providerRefundId, amountPaise: refund.amountPaise, requestId: params.requestId ?? null },
    });
    return { refund: settledRefund, invoice: updatedInvoice, idempotentReplay: false };
  });
}

export async function reconcileSubscriptionRefundStatus(
  params: { provider: SubscriptionPaymentProvider; providerRefundId: string; now?: Date; requestId?: string; actor?: { id: number; name: string; role: 'ADMIN' | 'SYSTEM' } },
  repository: SubscriptionBillingRepository = createDbSubscriptionBillingRepository(),
  adapterOverride?: SubscriptionPaymentAdapter
): Promise<{ refund: SubscriptionRefundRecord; invoice: SubscriptionInvoiceRecord; changed: boolean }> {
  const providerRefundId = params.providerRefundId.trim();
  if (!providerRefundId) throw new SubscriptionBillingError(400, 'REFUND_REFERENCE_REQUIRED', 'Provider refund reference is required.');
  const adapter = adapterOverride ?? getSubscriptionPaymentAdapter(params.provider);
  const getRefundStatus = adapter.getRefundStatus;
  if (!adapter.isConfigured() || !getRefundStatus) {
    throw new PaymentAdapterError(503, 'REFUND_RECONCILIATION_UNAVAILABLE', 'Refund status reconciliation is not configured.');
  }
  const now = params.now ?? new Date();
  const context = await repository.transaction(async (tx) => {
    const refund = await tx.findRefundByProviderRefundId(params.provider, providerRefundId);
    if (!refund) throw new SubscriptionBillingError(404, 'REFUND_NOT_FOUND', 'Subscription refund was not found.');
    if (refund.provider !== params.provider) throw new SubscriptionBillingError(409, 'REFUND_PROVIDER_MISMATCH', 'Refund provider does not match the requested provider.');
    const invoice = await tx.lockInvoiceById(refund.subscriptionInvoiceId);
    if (!invoice) throw new SubscriptionBillingError(404, 'SUBSCRIPTION_INVOICE_NOT_FOUND', 'Subscription invoice was not found.');
    if (refund.status !== 'PENDING') return { refund, invoice, attempt: null, changed: false };
    const attempt = await tx.lockPaymentAttemptById(refund.paymentAttemptId);
    if (!attempt?.providerOrderId) throw new SubscriptionBillingError(409, 'PAYMENT_REFERENCE_REQUIRED', 'Payment order reference is unavailable for refund reconciliation.');
    return { refund, invoice, attempt, changed: false };
  });
  if (context.changed || !context.attempt) return { refund: context.refund, invoice: context.invoice, changed: false };

  // Never hold database row locks while waiting on the provider network.
  const providerResult = await getRefundStatus.call(adapter, {
    providerOrderId: context.attempt.providerOrderId!,
    providerRefundId,
    amountPaise: context.refund.amountPaise,
  });
  if (providerResult.provider !== params.provider || providerResult.providerRefundId !== providerRefundId || providerResult.amountPaise !== context.refund.amountPaise) {
    throw new SubscriptionBillingError(409, 'REFUND_RECONCILIATION_MISMATCH', 'Provider refund identity or amount does not match the stored refund.');
  }
  if (providerResult.status === 'PENDING') return { refund: context.refund, invoice: context.invoice, changed: false };

  return repository.transaction(async (tx) => {
    const refund = await tx.findRefundByProviderRefundId(params.provider, providerRefundId);
    if (!refund) throw new SubscriptionBillingError(404, 'REFUND_NOT_FOUND', 'Subscription refund was not found.');
    const invoice = await tx.lockInvoiceById(refund.subscriptionInvoiceId);
    if (!invoice) throw new SubscriptionBillingError(404, 'SUBSCRIPTION_INVOICE_NOT_FOUND', 'Subscription invoice was not found.');
    if (refund.status !== 'PENDING') return { refund, invoice, changed: false };
    const attempt = await tx.lockPaymentAttemptById(refund.paymentAttemptId);
    if (!attempt || attempt.providerOrderId !== context.attempt!.providerOrderId) {
      throw new SubscriptionBillingError(409, 'PAYMENT_REFERENCE_CHANGED', 'Payment reference changed during refund reconciliation.');
    }
    if (providerResult.provider !== params.provider || providerResult.providerRefundId !== providerRefundId || providerResult.amountPaise !== refund.amountPaise) {
      throw new SubscriptionBillingError(409, 'REFUND_RECONCILIATION_MISMATCH', 'Provider refund identity or amount does not match the stored refund.');
    }
    if (providerResult.status === 'FAILED') {
      const failedRefund = await tx.updateRefund(refund.id, { status: 'FAILED', processedAt: now });
      await tx.subscriptionTx.insertSubscriptionEvent({
        subscriptionId: invoice.subscriptionId, organizationId: invoice.organizationId,
        eventType: 'SUBSCRIPTION_REFUND_FAILED', fromStatus: 'PENDING', toStatus: 'FAILED',
        actorUserId: params.actor?.id ?? null, reason: 'Provider refund status reconciliation confirmed failure.',
        metadataJson: { refundId: refund.id, providerRefundId },
      });
      await recordAuditTx(tx.auditExecutor, {
        organizationId: invoice.organizationId, actorUserId: params.actor?.id ?? null, actorName: params.actor?.name ?? 'Refund Reconciliation', actorRole: params.actor?.role ?? 'SYSTEM',
        action: 'SUBSCRIPTION_REFUND_FAILED', entityType: 'SUBSCRIPTION_REFUND', entityId: refund.id,
        metadata: { provider: params.provider, providerRefundId, amountPaise: refund.amountPaise, requestId: params.requestId ?? null },
      });
      return { refund: failedRefund, invoice, changed: true };
    }
    if (invoice.paidPaise < refund.amountPaise) throw new SubscriptionBillingError(409, 'REFUND_AMOUNT_MISMATCH', 'Confirmed refund exceeds the paid invoice balance.');
    const succeededRefund = await tx.updateRefund(refund.id, { status: 'SUCCEEDED', processedAt: now });
    const remainingPaid = invoice.paidPaise - refund.amountPaise;
    const updatedInvoice = await tx.updateInvoice(invoice.id, {
      paidPaise: BigInt(remainingPaid),
      status: remainingPaid === 0 ? 'REFUNDED' : remainingPaid < invoice.totalPaise ? 'PARTIALLY_PAID' : 'PAID',
      updatedAt: now,
    });
    const allRefunds = await tx.listRefundsForPaymentAttempt(attempt.id);
    const totalRefunded = allRefunds.filter((item) => item.status === 'SUCCEEDED').reduce((sum, item) => sum + item.amountPaise, 0);
    if (totalRefunded >= attempt.amountPaise) await tx.updatePaymentAttempt(attempt.id, { status: 'REFUNDED', updatedAt: now });
    await tx.subscriptionTx.insertSubscriptionEvent({
      subscriptionId: invoice.subscriptionId, organizationId: invoice.organizationId,
      eventType: 'SUBSCRIPTION_REFUND_SUCCEEDED', fromStatus: 'PENDING', toStatus: 'SUCCEEDED',
        actorUserId: params.actor?.id ?? null, reason: 'Provider refund status reconciliation confirmed success.',
      metadataJson: { refundId: refund.id, providerRefundId, amountPaise: refund.amountPaise },
    });
    await recordAuditTx(tx.auditExecutor, {
      organizationId: invoice.organizationId, actorUserId: params.actor?.id ?? null, actorName: params.actor?.name ?? 'Refund Reconciliation', actorRole: params.actor?.role ?? 'SYSTEM',
      action: 'SUBSCRIPTION_REFUND_SUCCEEDED', entityType: 'SUBSCRIPTION_REFUND', entityId: refund.id,
      metadata: { provider: params.provider, providerRefundId, amountPaise: refund.amountPaise, requestId: params.requestId ?? null },
    });
    return { refund: succeededRefund, invoice: updatedInvoice, changed: true };
  });
}
