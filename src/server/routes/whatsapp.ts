import crypto from 'node:crypto';
import { type RequestHandler, Router } from 'express';
import { and, count, desc, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import { reconcileInvoiceWithPayments } from '../../lib/billing.ts';
import { updateWhatsAppAutomationSchema } from '../../lib/validation.ts';
import { AuthRequest, canAccessProperty, requireAuth, requireRole } from '../../middleware/auth.ts';
import { recordAuditTx } from '../audit.ts';
import { isActiveHostelProperty, isHistoricalTenantRecord } from '../historicalLogbookPolicy.ts';
import {
  countOrgWhatsAppMonthlyUsage,
  grantSignupWhatsAppTrialCreditIfEligibleTx,
} from '../notificationCommerce.ts';
import { resolveNormalizedAutomationTriggers } from '../notificationOutboxWorker.ts';
import {
  resolveNotificationPricing,
  type NotificationPricingCandidate,
} from '../notificationCommercePolicy.ts';
import { processNotificationOutbox } from '../notifications.ts';
import { buildPaymentReceiptBreakdown, getIstTodayYmd } from '../paymentReceiptHelpers.ts';
import { logServerError } from '../safeLogger.ts';
import { enqueueOutboxNotificationSafe } from '../transactionalOutbox.ts';
import {
  buildFreeMessagesStatus,
  DEFAULT_META_UTILITY_COST_PAISE,
  FREE_QUOTA_EXHAUSTED_MESSAGE,
  getMonthlyQuotaWindow,
  resolveWhatsAppBillingConfig,
  resolveWhatsAppTrialCredits,
  resolveWhatsAppUnitPricePaise,
} from '../whatsappBillingConfig.ts';
import {
  resolveMetaWhatsAppPlatformConfig,
  sendTemplateMessage,
  type OrganizationWhatsAppSenderRecord,
  type SendTemplateMessageParams,
  type SendTemplateMessageResult,
} from '../whatsappCloudApi.ts';

const testMessageSchema = z.object({
  to: z.string().trim().min(8, 'Valid recipient phone number is required').max(32),
  templateName: z
    .string()
    .trim()
    .regex(/^[a-z0-9_]{1,512}$/, 'Invalid template name')
    .optional()
    .default('hello_world'),
  languageCode: z
    .string()
    .trim()
    .regex(/^[a-z]{2,3}(?:_[A-Z]{2})?$/, 'Invalid template language code')
    .optional(),
});

export class WhatsAppConfigConflictError extends Error {
  readonly status = 409;
  constructor(message = 'This WhatsApp Phone Number is already connected to another hostel organization.') {
    super(message);
    this.name = 'WhatsAppConfigConflictError';
  }
}

export interface WhatsAppManagementRepository {
  getByOrganizationId: (organizationId: number) => Promise<OrganizationWhatsAppSenderRecord | null>;
  upsertConnectedConfig?: (input: unknown) => Promise<OrganizationWhatsAppSenderRecord>;
  disconnectOrganization: (input: {
    organizationId: number;
    actorUserId: number;
    actorName: string;
    actorRole: string;
  }) => Promise<boolean>;
}

export interface WhatsAppQuotaSnapshot {
  freeMessagesTotal: number;
  freeMessagesUsed: number;
  freeMessagesRemaining: number;
  walletAvailablePaise: bigint;
  perMessageCostPaise: bigint;
}

export type WhatsAppTestConsumeResult =
  | {
      allowed: true;
      billingMode: 'FREE_QUOTA' | 'WALLET_DEBIT';
      chargedPaise: bigint;
      snapshot: WhatsAppQuotaSnapshot;
      rollbackOnFailure: () => Promise<void>;
    }
  | {
      allowed: false;
      reason: 'FREE_QUOTA_EXHAUSTED_RECHARGE_REQUIRED';
      snapshot: WhatsAppQuotaSnapshot;
    };

const manualTenantMessageSchema = z.object({
  tenantId: z.coerce.number().int().positive('Select a resident.'),
  messageType: z.enum(['RENT_REMINDER', 'TENANT_ADMISSION', 'PAYMENT_RECEIPT']),
  invoiceId: z.coerce.number().int().positive().optional(),
  paymentId: z.coerce.number().int().positive().optional(),
});

export interface ManualTenantMessageParams {
  organizationId: number;
  actorUser: NonNullable<AuthRequest['user']>;
  tenantId: number;
  messageType: 'RENT_REMINDER' | 'TENANT_ADMISSION' | 'PAYMENT_RECEIPT';
  invoiceId?: number;
  paymentId?: number;
  env: NodeJS.ProcessEnv;
  now: Date;
}

export interface ManualTenantMessageResult {
  httpStatus: number;
  ok: boolean;
  status: 'SENT' | 'QUEUED' | 'FAILED' | 'SKIPPED' | 'BLOCKED';
  code?: string;
  reason?: string | null;
  error?: string;
  providerMessageId?: string | null;
  outboxId?: number | null;
  rechargeRequired?: boolean;
  free_messages_total?: number;
  free_messages_used?: number;
  free_messages_remaining?: number;
  free_quota_period?: string;
  free_quota_timezone?: string;
  free_quota_resets_at?: string;
  walletAvailablePaise?: string;
}

export interface WhatsAppAutomationState {
  whatsappAutomationEnabled: boolean;
  whatsappAutomationTriggers: ReturnType<typeof resolveNormalizedAutomationTriggers>;
  activeResidentsCount: number;
}

export interface ManualTemplatesContextData {
  organizationName: string;
  upiId: string;
  upiPayeeName: string;
  selectedPropertyId: number | null;
  properties: Array<{
    id: number;
    name: string;
    slug: string;
    joinCode: string | null;
    selfRegistrationEnabled: boolean;
    activeResidentsCount: number;
    pendingAmount: number;
    pendingResidentsCount: number;
  }>;
  roomsWithDue: Array<{
    roomId: number;
    roomNumber: string;
    floorNumber: number;
    propertyId: number;
    propertyName: string;
    pendingCount: number;
    pendingAmount: number;
    tenants: Array<{
      id: number;
      name: string;
      phone: string | null;
      balanceDue: number;
      earliestDueDate: string | null;
    }>;
  }>;
  pendingStudents: Array<{
    id: number;
    name: string;
    phone: string | null;
    roomNumber: string | null;
    floorNumber: number | null;
    propertyId: number;
    propertyName: string;
    balanceDue: number;
    dueInvoicesCount: number;
  }>;
  allActiveStudentsCount: number;
}

export interface WhatsAppRouterDeps {
  authenticate?: RequestHandler;
  repository?: WhatsAppManagementRepository;
  fetchImplementation?: typeof fetch;
  sendTemplate?: (params: SendTemplateMessageParams) => Promise<SendTemplateMessageResult>;
  environment?: NodeJS.ProcessEnv;
  now?: () => Date;
  getQuotaSnapshot?: (
    organizationId: number,
    env: NodeJS.ProcessEnv,
    at?: Date
  ) => Promise<WhatsAppQuotaSnapshot>;
  consumeTestMessageQuota?: (
    organizationId: number,
    env: NodeJS.ProcessEnv,
    at?: Date
  ) => Promise<WhatsAppTestConsumeResult>;
  sendManualTenantMessage?: (
    params: ManualTenantMessageParams
  ) => Promise<ManualTenantMessageResult>;
  getAutomationState?: (organizationId: number) => Promise<WhatsAppAutomationState>;
  updateAutomationState?: (
    organizationId: number,
    patch: z.infer<typeof updateWhatsAppAutomationSchema>,
    actor: NonNullable<AuthRequest['user']>
  ) => Promise<WhatsAppAutomationState>;
  getManualTemplatesContext?: (
    organizationId: number,
    user: NonNullable<AuthRequest['user']>,
    propertyId: number | null
  ) => Promise<ManualTemplatesContextData>;
}

function hasDatabaseEnv(): boolean {
  return Boolean(
    process.env.DATABASE_URL?.trim() ||
      (process.env.SQL_HOST?.trim() &&
        process.env.SQL_DB_NAME?.trim() &&
        (process.env.SQL_USER?.trim() || process.env.SQL_ADMIN_USER?.trim()) &&
        (process.env.SQL_PASSWORD || process.env.SQL_ADMIN_PASSWORD))
  );
}

async function resolvePerMessageCostPaiseTx(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  organizationId: number,
  now: Date,
  env: NodeJS.ProcessEnv
): Promise<{ pricingRuleId: number | null; providerCostPaise: bigint; customerChargePaise: bigint }> {
  const runtime = resolveWhatsAppBillingConfig(env);
  const rules = await tx
    .select()
    .from(schema.notificationPricingRules)
    .where(
      and(
        eq(schema.notificationPricingRules.provider, 'META_WHATSAPP'),
        eq(schema.notificationPricingRules.channel, 'WHATSAPP'),
        inArray(schema.notificationPricingRules.messageCategory, [
          'RENT_DUE_REMINDER',
          'RENT_REMINDER',
        ]),
        eq(schema.notificationPricingRules.isActive, true),
        lte(schema.notificationPricingRules.effectiveFrom, now),
        or(
          eq(schema.notificationPricingRules.organizationId, organizationId),
          isNull(schema.notificationPricingRules.organizationId)
        )
      )
    );
  const resolution = resolveNotificationPricing({
    rules: rules as NotificationPricingCandidate[],
    organizationId,
    provider: 'META_WHATSAPP',
    channel: 'WHATSAPP',
    messageCategory: 'RENT_DUE_REMINDER',
    at: now,
  });
  if (resolution.kind === 'RULE') {
    const charge =
      resolution.rule.customerChargePaise > 0n
        ? resolution.rule.customerChargePaise
        : runtime.metaUtilityCostPaise + runtime.platformServiceMarginPaise;
    return {
      pricingRuleId: resolution.rule.id,
      providerCostPaise: resolution.rule.unitCostPaise,
      customerChargePaise: charge,
    };
  }
  return {
    pricingRuleId: null,
    providerCostPaise: runtime.metaUtilityCostPaise ?? DEFAULT_META_UTILITY_COST_PAISE,
    customerChargePaise: runtime.metaUtilityCostPaise + runtime.platformServiceMarginPaise,
  };
}

export async function defaultGetQuotaSnapshot(
  organizationId: number,
  env: NodeJS.ProcessEnv,
  at: Date = new Date()
): Promise<WhatsAppQuotaSnapshot> {
  const runtime = resolveWhatsAppBillingConfig(env);
  if (!hasDatabaseEnv()) {
    return {
      freeMessagesTotal: runtime.freeMessagesTotal,
      freeMessagesUsed: 0,
      freeMessagesRemaining: runtime.freeMessagesTotal,
      walletAvailablePaise: 0n,
      perMessageCostPaise: runtime.metaUtilityCostPaise + runtime.platformServiceMarginPaise,
    };
  }
  if (resolveWhatsAppTrialCredits(env) > 0) {
    await db.transaction(async (tx) => {
      await grantSignupWhatsAppTrialCreditIfEligibleTx(tx, organizationId, at, env);
    });
  }
  const [walletRows, usedCount, pricing] = await Promise.all([
    db
      .select({
        balancePaise: schema.ownerWallets.balancePaise,
        reservedBalancePaise: schema.ownerWallets.reservedBalancePaise,
        status: schema.ownerWallets.status,
      })
      .from(schema.ownerWallets)
      .where(eq(schema.ownerWallets.organizationId, organizationId))
      .limit(1),
    countOrgWhatsAppMonthlyUsage(db, organizationId, at),
    resolvePerMessageCostPaiseTx(db as unknown as Parameters<Parameters<typeof db.transaction>[0]>[0], organizationId, at, env),
  ]);

  const free = buildFreeMessagesStatus(usedCount, runtime.freeMessagesTotal, at);
  const wallet = walletRows[0];
  const available =
    wallet && wallet.status === 'ACTIVE'
      ? wallet.balancePaise - wallet.reservedBalancePaise
      : 0n;

  return {
    freeMessagesTotal: free.freeMessagesTotal,
    freeMessagesUsed: free.freeMessagesUsed,
    freeMessagesRemaining: free.freeMessagesRemaining,
    walletAvailablePaise: available > 0n ? available : 0n,
    perMessageCostPaise: pricing.customerChargePaise,
  };
}

export async function defaultConsumeTestMessageQuota(
  organizationId: number,
  env: NodeJS.ProcessEnv,
  now: Date = new Date()
): Promise<WhatsAppTestConsumeResult> {
  const runtime = resolveWhatsAppBillingConfig(env);
  if (!hasDatabaseEnv()) {
    return {
      allowed: true,
      billingMode: 'FREE_QUOTA',
      chargedPaise: 0n,
      snapshot: {
        freeMessagesTotal: runtime.freeMessagesTotal,
        freeMessagesUsed: 1,
        freeMessagesRemaining: Math.max(0, runtime.freeMessagesTotal - 1),
        walletAvailablePaise: 0n,
        perMessageCostPaise: runtime.metaUtilityCostPaise + runtime.platformServiceMarginPaise,
      },
      rollbackOnFailure: async () => undefined,
    };
  }

  const attemptKey = `test-wa:${organizationId}:${crypto.randomUUID()}`;
  return db.transaction(async (tx) => {
    await tx
      .insert(schema.ownerWallets)
      .values({ organizationId, updatedAt: now })
      .onConflictDoNothing({ target: schema.ownerWallets.organizationId });

    const [wallet] = await tx
      .select()
      .from(schema.ownerWallets)
      .where(eq(schema.ownerWallets.organizationId, organizationId))
      .for('update')
      .limit(1);

    const [usedCount, pricing] = await Promise.all([
      countOrgWhatsAppMonthlyUsage(tx, organizationId, now),
      resolvePerMessageCostPaiseTx(tx, organizationId, now, env),
    ]);

    const available =
      wallet && wallet.status === 'ACTIVE'
        ? wallet.balancePaise - wallet.reservedBalancePaise
        : 0n;
    const freeBefore = buildFreeMessagesStatus(usedCount, runtime.freeMessagesTotal, now);

    if (freeBefore.freeMessagesRemaining > 0) {
      const [usageRow] = await tx
        .insert(schema.notificationUsageLedger)
        .values({
          organizationId,
          outboxId: null,
          pricingRuleId: pricing.pricingRuleId,
          channel: 'WHATSAPP',
          provider: 'META_WHATSAPP',
          messageCategory: 'TEST_MESSAGE',
          fundingSource: 'OWNER',
          unitQuantity: 1,
          providerCostPaise: pricing.providerCostPaise,
          customerChargePaise: 0n,
          deliveryState: 'SENT',
          retryCount: 0,
          billingStatus: 'FREE_QUOTA',
          idempotencyKey: attemptKey,
          recordedAt: now,
        })
        .returning({ id: schema.notificationUsageLedger.id });

      const freeAfter = buildFreeMessagesStatus(usedCount + 1, runtime.freeMessagesTotal, now);
      return {
        allowed: true,
        billingMode: 'FREE_QUOTA',
        chargedPaise: 0n,
        snapshot: {
          freeMessagesTotal: freeAfter.freeMessagesTotal,
          freeMessagesUsed: freeAfter.freeMessagesUsed,
          freeMessagesRemaining: freeAfter.freeMessagesRemaining,
          walletAvailablePaise: available > 0n ? available : 0n,
          perMessageCostPaise: pricing.customerChargePaise,
        },
        rollbackOnFailure: async () => {
          if (!usageRow?.id) return;
          await db
            .update(schema.notificationUsageLedger)
            .set({ deliveryState: 'FAILED', billingStatus: 'WAIVED', customerChargePaise: 0n })
            .where(eq(schema.notificationUsageLedger.id, usageRow.id));
        },
      };
    }

    if (!wallet || wallet.status !== 'ACTIVE' || available < pricing.customerChargePaise || available <= 0n) {
      return {
        allowed: false,
        reason: 'FREE_QUOTA_EXHAUSTED_RECHARGE_REQUIRED',
        snapshot: {
          freeMessagesTotal: freeBefore.freeMessagesTotal,
          freeMessagesUsed: freeBefore.freeMessagesUsed,
          freeMessagesRemaining: 0,
          walletAvailablePaise: available > 0n ? available : 0n,
          perMessageCostPaise: pricing.customerChargePaise,
        },
      };
    }

    const nextBalance = wallet.balancePaise - pricing.customerChargePaise;
    await tx
      .update(schema.ownerWallets)
      .set({ balancePaise: nextBalance, updatedAt: now })
      .where(eq(schema.ownerWallets.id, wallet.id));

    const [usageRow] = await tx
      .insert(schema.notificationUsageLedger)
      .values({
        organizationId,
        outboxId: null,
        pricingRuleId: pricing.pricingRuleId,
        channel: 'WHATSAPP',
        provider: 'META_WHATSAPP',
        messageCategory: 'TEST_MESSAGE',
        fundingSource: 'OWNER',
        unitQuantity: 1,
        providerCostPaise: pricing.providerCostPaise,
        customerChargePaise: pricing.customerChargePaise,
        deliveryState: 'SENT',
        retryCount: 0,
        billingStatus: 'DEDUCTED',
        idempotencyKey: attemptKey,
        recordedAt: now,
      })
      .returning({ id: schema.notificationUsageLedger.id });

    await tx.insert(schema.walletTransactions).values({
      walletId: wallet.id,
      organizationId,
      transactionType: 'USAGE_DEDUCTION',
      direction: 'DEBIT',
      amountPaise: pricing.customerChargePaise,
      balanceAfterPaise: nextBalance,
      reason: `WhatsApp test message ${attemptKey}`,
      usageLedgerId: usageRow?.id ?? null,
      idempotencyKey: `${attemptKey}:debit`,
      actorUserId: null,
      createdAt: now,
    });

    const nextAvailable = nextBalance - wallet.reservedBalancePaise;
    return {
      allowed: true,
      billingMode: 'WALLET_DEBIT',
      chargedPaise: pricing.customerChargePaise,
      snapshot: {
        freeMessagesTotal: freeBefore.freeMessagesTotal,
        freeMessagesUsed: freeBefore.freeMessagesUsed,
        freeMessagesRemaining: 0,
        walletAvailablePaise: nextAvailable > 0n ? nextAvailable : 0n,
        perMessageCostPaise: pricing.customerChargePaise,
      },
      rollbackOnFailure: async () => {
        await db.transaction(async (refundTx) => {
          const [locked] = await refundTx
            .select()
            .from(schema.ownerWallets)
            .where(eq(schema.ownerWallets.id, wallet.id))
            .for('update')
            .limit(1);
          if (locked) {
            const refunded = locked.balancePaise + pricing.customerChargePaise;
            await refundTx
              .update(schema.ownerWallets)
              .set({ balancePaise: refunded, updatedAt: new Date() })
              .where(eq(schema.ownerWallets.id, wallet.id));
            await refundTx.insert(schema.walletTransactions).values({
              walletId: wallet.id,
              organizationId,
              transactionType: 'RESERVATION_RELEASE',
              direction: 'CREDIT',
              amountPaise: pricing.customerChargePaise,
              balanceAfterPaise: refunded,
              reason: `Refund failed WhatsApp test message ${attemptKey}`,
              usageLedgerId: usageRow?.id ?? null,
              idempotencyKey: `${attemptKey}:refund`,
              actorUserId: null,
              createdAt: new Date(),
            });
          }
          if (usageRow?.id) {
            await refundTx
              .update(schema.notificationUsageLedger)
              .set({ deliveryState: 'FAILED', billingStatus: 'WAIVED', customerChargePaise: 0n })
              .where(eq(schema.notificationUsageLedger.id, usageRow.id));
          }
        });
      },
    };
  });
}

async function defaultSendManualTenantMessage(
  params: ManualTenantMessageParams
): Promise<ManualTenantMessageResult> {
  if (!hasDatabaseEnv()) {
    return {
      httpStatus: 503,
      ok: false,
      status: 'FAILED',
      error: 'Database is not configured for manual WhatsApp delivery.',
    };
  }
  const { organizationId, actorUser, tenantId, messageType, env, now } = params;
  const [tenant] = await db
    .select()
    .from(schema.tenants)
    .where(and(eq(schema.tenants.id, tenantId), eq(schema.tenants.organizationId, organizationId)))
    .limit(1);

  if (!tenant || tenant.deletedAt) {
    return { httpStatus: 404, ok: false, status: 'FAILED', error: 'Resident not found.' };
  }
  if (!canAccessProperty(actorUser, tenant.propertyId)) {
    return { httpStatus: 403, ok: false, status: 'FAILED', error: 'Access denied to this hostel.' };
  }
  if (isHistoricalTenantRecord(tenant) || tenant.status === 'LEFT') {
    return {
      httpStatus: 409,
      ok: false,
      status: 'SKIPPED',
      error: 'Moved-out and historical stays cannot receive WhatsApp messages.',
    };
  }
  const [property] = await db
    .select()
    .from(schema.properties)
    .where(and(eq(schema.properties.id, tenant.propertyId), eq(schema.properties.organizationId, organizationId)))
    .limit(1);
  if (!property || property.deletedAt || !isActiveHostelProperty(property)) {
    return {
      httpStatus: 409,
      ok: false,
      status: 'SKIPPED',
      error: 'Archived or deleted hostels cannot send WhatsApp messages.',
    };
  }
  if (!tenant.phone?.trim()) {
    return { httpStatus: 400, ok: false, status: 'SKIPPED', error: 'Resident mobile number is missing.' };
  }
  if (tenant.whatsappNotificationOptOutAt) {
    return {
      httpStatus: 409,
      ok: false,
      status: 'SKIPPED',
      error: 'Resident opted out of WhatsApp messages (STOP).',
    };
  }

  // Allow explicit manual owner send to activate consent for existing pre-update residents who have not opted out.
  if (!tenant.whatsappNotificationConsent) {
    await db
      .update(schema.tenants)
      .set({ whatsappNotificationConsent: true, whatsappNotificationConsentAt: now })
      .where(and(eq(schema.tenants.id, tenant.id), eq(schema.tenants.organizationId, organizationId)));
  }

  const todayIst = getIstTodayYmd(now);
  let outboxId: number | null = null;
  const idempotencyKey = `manual-wa:${messageType.toLowerCase()}:${tenant.id}:${crypto.randomUUID()}`;

  if (messageType === 'TENANT_ADMISSION') {
    let roomLabel = 'Assigned bed';
    if (tenant.bedId) {
      const [bedRow] = await db
        .select({ bedLabel: schema.beds.bedLabel, roomId: schema.beds.roomId })
        .from(schema.beds)
        .where(eq(schema.beds.id, tenant.bedId))
        .limit(1);
      if (bedRow) {
        const [roomRow] = await db
          .select({ roomNumber: schema.rooms.roomNumber })
          .from(schema.rooms)
          .where(eq(schema.rooms.id, bedRow.roomId))
          .limit(1);
        roomLabel = roomRow?.roomNumber ? `Room ${roomRow.roomNumber} · ${bedRow.bedLabel}` : bedRow.bedLabel;
      }
    }
    outboxId = await enqueueOutboxNotificationSafe({
      organizationId,
      propertyId: property.id,
      tenantId: tenant.id,
      userId: tenant.userId,
      channel: 'WHATSAPP',
      notificationType: 'TENANT_ADMISSION',
      idempotencyKey,
      payloadJson: {
        recipient: tenant.phone.trim(),
        propertyName: property.name,
        tenantName: tenant.name,
        roomLabel,
        joinDate: tenant.joinDate,
      },
      now,
    });
  } else if (messageType === 'RENT_REMINDER') {
    const invoiceRows = await db
      .select()
      .from(schema.invoices)
      .where(
        and(
          eq(schema.invoices.organizationId, organizationId),
          eq(schema.invoices.tenantId, tenant.id),
          eq(schema.invoices.source, 'NORMAL'),
          ...(params.invoiceId ? [eq(schema.invoices.id, params.invoiceId)] : [])
        )
      )
      .orderBy(desc(schema.invoices.dueDate), desc(schema.invoices.id));
    if (!invoiceRows.length) {
      return { httpStatus: 404, ok: false, status: 'SKIPPED', error: 'No active rent invoice found for this resident.' };
    }
    const payments = await db
      .select()
      .from(schema.payments)
      .where(
        and(
          eq(schema.payments.organizationId, organizationId),
          inArray(schema.payments.invoiceId, invoiceRows.map((i) => i.id)),
          eq(schema.payments.approvalStatus, 'APPROVED')
        )
      );
    const paymentsByInv = new Map<number, typeof payments>();
    for (const p of payments) {
      const list = paymentsByInv.get(p.invoiceId) ?? [];
      list.push(p);
      paymentsByInv.set(p.invoiceId, list);
    }
    const targetInvoice = invoiceRows.find(
      (inv) => reconcileInvoiceWithPayments(inv, paymentsByInv.get(inv.id) ?? [], todayIst).balanceDue > 0
    );
    if (!targetInvoice) {
      return { httpStatus: 409, ok: false, status: 'SKIPPED', error: 'No pending rent balance is due for this resident.' };
    }
    const reminderKind = targetInvoice.dueDate < todayIst ? 'OVERDUE' : 'BEFORE_DUE';
    const [inserted] = await db
      .insert(schema.notificationOutbox)
      .values({
        organizationId,
        propertyId: property.id,
        tenantId: tenant.id,
        userId: tenant.userId,
        invoiceId: targetInvoice.id,
        channel: 'WHATSAPP',
        notificationType: 'RENT_REMINDER',
        idempotencyKey,
        payload: { invoiceId: targetInvoice.id, reminderKind },
        payloadJson: { recipient: tenant.phone.trim(), propertyName: property.name },
        status: 'PENDING',
        attemptCount: 0,
        nextAttemptAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: schema.notificationOutbox.id });
    outboxId = inserted?.id ?? null;
  } else {
    const approvedPayments = await db
      .select()
      .from(schema.payments)
      .where(
        and(
          eq(schema.payments.organizationId, organizationId),
          eq(schema.payments.tenantId, tenant.id),
          eq(schema.payments.approvalStatus, 'APPROVED'),
          eq(schema.payments.source, 'NORMAL'),
          ...(params.paymentId ? [eq(schema.payments.id, params.paymentId)] : []),
          ...(params.invoiceId ? [eq(schema.payments.invoiceId, params.invoiceId)] : [])
        )
      )
      .orderBy(desc(schema.payments.id));
    const positivePayments = approvedPayments.filter((p) => p.amount > 0);
    const reversedRows =
      positivePayments.length > 0
        ? await db
            .select({ originalPaymentId: schema.paymentReversals.originalPaymentId })
            .from(schema.paymentReversals)
            .where(
              and(
                eq(schema.paymentReversals.organizationId, organizationId),
                inArray(
                  schema.paymentReversals.originalPaymentId,
                  positivePayments.map((p) => p.id)
                )
              )
            )
        : [];
    const reversedIds = new Set(reversedRows.map((r) => r.originalPaymentId));
    const payment = positivePayments.find((p) => !reversedIds.has(p.id));
    if (!payment) {
      return {
        httpStatus: 404,
        ok: false,
        status: 'SKIPPED',
        error: positivePayments.length
          ? 'This payment has been reversed and cannot receive a receipt.'
          : 'No approved payment found to send a receipt for.',
      };
    }
    const [[invoice], invoicePayments] = await Promise.all([
      db.select().from(schema.invoices).where(eq(schema.invoices.id, payment.invoiceId)).limit(1),
      db
        .select()
        .from(schema.payments)
        .where(
          and(
            eq(schema.payments.invoiceId, payment.invoiceId),
            eq(schema.payments.organizationId, organizationId),
            eq(schema.payments.approvalStatus, 'APPROVED')
          )
        ),
    ]);
    if (!invoice) {
      return { httpStatus: 404, ok: false, status: 'SKIPPED', error: 'Invoice not found for payment.' };
    }
    const previouslyPaid = invoicePayments
      .filter((p) => p.id !== payment.id)
      .reduce((sum, p) => sum + p.amount, 0);
    const summary = buildPaymentReceiptBreakdown({
      paymentId: payment.id,
      invoiceAmount: invoice.amount,
      previouslyPaid,
      amountReceived: payment.amount,
      paidDate: payment.paidAt || todayIst,
      paymentMethod: payment.method,
      tenantName: tenant.name,
      propertyName: property.name,
      invoiceNumber: invoice.invoiceNumber,
    });
    outboxId = await enqueueOutboxNotificationSafe({
      organizationId,
      propertyId: property.id,
      tenantId: tenant.id,
      userId: tenant.userId,
      invoiceId: invoice.id,
      channel: 'WHATSAPP',
      notificationType: 'PAYMENT_RECEIPT',
      idempotencyKey,
      payloadJson: {
        recipient: tenant.phone.trim(),
        tenantName: summary.tenantName,
        propertyName: summary.propertyName,
        invoiceNumber: summary.invoiceNumber,
        receiptNumber: summary.receiptNumber,
        amountPaid: summary.amountReceived,
        totalRent: summary.totalRent,
        previouslyPaid: summary.previouslyPaid,
        remainingBalance: summary.remainingBalance,
        paidDate: summary.paidDate,
        paymentMethod: summary.paymentMethod,
      },
      now,
    });
  }

  if (outboxId !== null) {
    await processNotificationOutbox(undefined, now, 5);
  }

  const [outboxRow, quota] = await Promise.all([
    outboxId !== null
      ? db
          .select()
          .from(schema.notificationOutbox)
          .where(eq(schema.notificationOutbox.id, outboxId))
          .limit(1)
          .then((rows) => rows[0] ?? null)
      : Promise.resolve(null),
    defaultGetQuotaSnapshot(organizationId, env, now),
  ]);

  const freeStatus = buildFreeMessagesStatus(quota.freeMessagesUsed, quota.freeMessagesTotal, now);
  const rechargeRequired =
    freeStatus.freeQuotaExhausted &&
    (quota.walletAvailablePaise < quota.perMessageCostPaise || quota.walletAvailablePaise <= 0n);

  const rawStatus = (outboxRow?.status ?? 'PENDING').toUpperCase();
  if (rawStatus === 'SKIPPED' && outboxRow?.lastError === FREE_QUOTA_EXHAUSTED_MESSAGE) {
    return {
      httpStatus: 402,
      ok: false,
      status: 'BLOCKED',
      code: 'FREE_QUOTA_EXHAUSTED_RECHARGE_REQUIRED',
      error: FREE_QUOTA_EXHAUSTED_MESSAGE,
      outboxId,
      rechargeRequired: true,
      ...freeStatus,
      walletAvailablePaise: String(quota.walletAvailablePaise),
    };
  }
  if (rawStatus === 'SKIPPED') {
    const isAutomationOff = outboxRow?.lastError === 'WHATSAPP_AUTOMATION_OFF';
    const isTriggerDisabled = outboxRow?.lastError === 'WHATSAPP_AUTOMATION_TRIGGER_DISABLED';
    return {
      httpStatus: 409,
      ok: false,
      status: 'SKIPPED',
      ...(isAutomationOff ? { code: 'WHATSAPP_AUTOMATION_OFF' } : {}),
      reason: outboxRow?.lastError ?? null,
      error: isAutomationOff
        ? 'WhatsApp automation is OFF. Use "Open in WhatsApp (Free)" below or enable Automation in Settings.'
        : isTriggerDisabled
          ? 'This WhatsApp automation trigger is disabled in Settings. Use "Open in WhatsApp (Free)" below.'
          : outboxRow?.lastError ?? 'WhatsApp message was skipped before dispatch.',
      outboxId,
      rechargeRequired,
      ...freeStatus,
    };
  }
  if (rawStatus === 'FAILED') {
    return {
      httpStatus: 422,
      ok: false,
      status: 'FAILED',
      reason: outboxRow?.lastError ?? null,
      error: outboxRow?.lastError ?? 'WhatsApp delivery failed.',
      outboxId,
      rechargeRequired,
      ...freeStatus,
    };
  }

  return {
    httpStatus: 200,
    ok: true,
    status: rawStatus === 'SENT' || rawStatus === 'DELIVERED' || rawStatus === 'READ' ? 'SENT' : 'QUEUED',
    providerMessageId: outboxRow?.providerMessageId ?? null,
    outboxId,
    rechargeRequired,
    ...freeStatus,
    walletAvailablePaise: String(quota.walletAvailablePaise),
  };
}

export function createDatabaseWhatsAppManagementRepository(): WhatsAppManagementRepository {
  return {
    getByOrganizationId: async () => null,
    disconnectOrganization: async () => false,
  };
}

export function createWhatsAppRouter(deps: WhatsAppRouterDeps = {}): Router {
  const router = Router();
  const authenticate = deps.authenticate ?? requireAuth;
  const env = deps.environment ?? process.env;
  const fetchImpl = deps.fetchImplementation ?? fetch;
  const sendTemplate =
    deps.sendTemplate ??
    ((params: SendTemplateMessageParams) =>
      sendTemplateMessage(params, { environment: env, fetchImplementation: fetchImpl }));
  const getNow = deps.now ?? (() => new Date());
  const getQuotaSnapshot = deps.getQuotaSnapshot ?? defaultGetQuotaSnapshot;
  const consumeTestMessageQuota = deps.consumeTestMessageQuota ?? defaultConsumeTestMessageQuota;
  const sendManualTenantMessage = deps.sendManualTenantMessage ?? defaultSendManualTenantMessage;

  const getAutomationState =
    deps.getAutomationState ??
    (async (organizationId: number): Promise<WhatsAppAutomationState> => {
      if (
        !hasDatabaseEnv() ||
        (process.env.SQL_HOST === '127.0.0.1' && process.env.SQL_PORT === '1')
      ) {
        return {
          whatsappAutomationEnabled: false,
          whatsappAutomationTriggers: resolveNormalizedAutomationTriggers(),
          activeResidentsCount: 0,
        };
      }
      const [[orgRow], [residentCountRow]] = await Promise.all([
        db
          .select({
            whatsappAutomationEnabled: schema.organizations.whatsappAutomationEnabled,
            whatsappAutomationTriggers: schema.organizations.whatsappAutomationTriggers,
          })
          .from(schema.organizations)
          .where(eq(schema.organizations.id, organizationId))
          .limit(1),
        db
          .select({ total: count() })
          .from(schema.tenants)
          .where(
            and(
              eq(schema.tenants.organizationId, organizationId),
              isNull(schema.tenants.deletedAt),
              inArray(schema.tenants.status, ['ACTIVE', 'NOTICE'])
            )
          ),
      ]);
      return {
        whatsappAutomationEnabled: Boolean(orgRow?.whatsappAutomationEnabled),
        whatsappAutomationTriggers: resolveNormalizedAutomationTriggers(orgRow?.whatsappAutomationTriggers),
        activeResidentsCount: residentCountRow?.total ?? 0,
      };
    });

  const updateAutomationState =
    deps.updateAutomationState ??
    (async (
      organizationId: number,
      patch: z.infer<typeof updateWhatsAppAutomationSchema>,
      actor: NonNullable<AuthRequest['user']>
    ): Promise<WhatsAppAutomationState> => {
      const current = await getAutomationState(organizationId);
      const nextEnabled =
        patch.whatsappAutomationEnabled !== undefined
          ? patch.whatsappAutomationEnabled
          : current.whatsappAutomationEnabled;
      const nextTriggers = resolveNormalizedAutomationTriggers({
        ...current.whatsappAutomationTriggers,
        ...(patch.whatsappAutomationTriggers ?? {}),
      });
      await db.transaction(async (tx) => {
        await tx
          .update(schema.organizations)
          .set({
            whatsappAutomationEnabled: nextEnabled,
            whatsappAutomationTriggers: nextTriggers,
            updatedAt: getNow(),
          })
          .where(eq(schema.organizations.id, organizationId));
        await recordAuditTx(tx, {
          organizationId,
          actorUserId: actor.id,
          actorName: actor.name,
          actorRole: actor.role,
          action: 'WHATSAPP_AUTOMATION_UPDATED',
          module: 'SYSTEM',
          eventCategory: 'UPDATE',
          entityType: 'ORGANIZATION',
          entityId: String(organizationId),
          metadata: {
            whatsappAutomationEnabled: nextEnabled,
            whatsappAutomationTriggers: nextTriggers,
          },
        });
      });
      return {
        whatsappAutomationEnabled: nextEnabled,
        whatsappAutomationTriggers: nextTriggers,
        activeResidentsCount: current.activeResidentsCount,
      };
    });

  const getManualTemplatesContext =
    deps.getManualTemplatesContext ??
    (async (
      organizationId: number,
      user: NonNullable<AuthRequest['user']>,
      requestedPropertyId: number | null
    ): Promise<ManualTemplatesContextData> => {
      const todayYmd = getIstTodayYmd(getNow());
      const [[orgRow], allPropertyRows] = await Promise.all([
        db
          .select({
            name: schema.organizations.name,
            upiId: schema.organizations.upiId,
            upiPayeeName: schema.organizations.upiPayeeName,
          })
          .from(schema.organizations)
          .where(eq(schema.organizations.id, organizationId))
          .limit(1),
        db
          .select({
            id: schema.properties.id,
            name: schema.properties.name,
            slug: schema.properties.slug,
            joinCode: schema.properties.joinCode,
            selfRegistrationEnabled: schema.properties.selfRegistrationEnabled,
          })
          .from(schema.properties)
          .where(
            and(
              eq(schema.properties.organizationId, organizationId),
              isNull(schema.properties.deletedAt)
            )
          ),
      ]);
      const propertyRows = allPropertyRows.filter((p) => canAccessProperty(user, p.id));
      const validPropertyIds = new Set(propertyRows.map((p) => p.id));
      const selectedPropertyId =
        requestedPropertyId !== null && validPropertyIds.has(requestedPropertyId)
          ? requestedPropertyId
          : propertyRows.length === 1
            ? propertyRows[0]!.id
            : null;

      if (propertyRows.length === 0) {
        return {
          organizationName: orgRow?.name ?? 'Hostel',
          upiId: orgRow?.upiId ?? '',
          upiPayeeName: orgRow?.upiPayeeName ?? orgRow?.name ?? 'Hostel',
          selectedPropertyId: null,
          properties: [],
          roomsWithDue: [],
          pendingStudents: [],
          allActiveStudentsCount: 0,
        };
      }

      const scopePropertyIds =
        selectedPropertyId !== null ? [selectedPropertyId] : propertyRows.map((p) => p.id);

      const [floorRows, roomRows, bedRows, tenantRows, invoiceRows] = await Promise.all([
        db
          .select({
            id: schema.floors.id,
            floorNumber: schema.floors.floorNumber,
          })
          .from(schema.floors)
          .where(
            and(
              eq(schema.floors.organizationId, organizationId),
              inArray(schema.floors.propertyId, scopePropertyIds)
            )
          ),
        db
          .select({
            id: schema.rooms.id,
            propertyId: schema.rooms.propertyId,
            floorId: schema.rooms.floorId,
            roomNumber: schema.rooms.roomNumber,
            roomCategory: schema.rooms.roomCategory,
          })
          .from(schema.rooms)
          .where(
            and(
              eq(schema.rooms.organizationId, organizationId),
              inArray(schema.rooms.propertyId, scopePropertyIds)
            )
          ),
        db
          .select({
            id: schema.beds.id,
            roomId: schema.beds.roomId,
          })
          .from(schema.beds)
          .where(
            and(
              eq(schema.beds.organizationId, organizationId),
              inArray(schema.beds.propertyId, scopePropertyIds)
            )
          ),
        db
          .select({
            id: schema.tenants.id,
            propertyId: schema.tenants.propertyId,
            bedId: schema.tenants.bedId,
            name: schema.tenants.name,
            phone: schema.tenants.phone,
          })
          .from(schema.tenants)
          .where(
            and(
              eq(schema.tenants.organizationId, organizationId),
              inArray(schema.tenants.propertyId, scopePropertyIds),
              isNull(schema.tenants.deletedAt),
              inArray(schema.tenants.status, ['ACTIVE', 'NOTICE'])
            )
          ),
        db
          .select()
          .from(schema.invoices)
          .where(
            and(
              eq(schema.invoices.organizationId, organizationId),
              inArray(schema.invoices.propertyId, scopePropertyIds),
              inArray(schema.invoices.status, ['PENDING', 'PARTIAL', 'OVERDUE'])
            )
          ),
      ]);

      const invoiceIds = invoiceRows.map((i) => i.id);
      const approvedPayments =
        invoiceIds.length > 0
          ? await db
              .select({
                invoiceId: schema.payments.invoiceId,
                organizationId: schema.payments.organizationId,
                approvalStatus: schema.payments.approvalStatus,
                amount: schema.payments.amount,
              })
              .from(schema.payments)
              .where(
                and(
                  eq(schema.payments.organizationId, organizationId),
                  inArray(schema.payments.invoiceId, invoiceIds),
                  eq(schema.payments.approvalStatus, 'APPROVED')
                )
              )
          : [];

      const paymentsByInvoice = new Map<number, typeof approvedPayments>();
      for (const p of approvedPayments) {
        const list = paymentsByInvoice.get(p.invoiceId) ?? [];
        list.push(p);
        paymentsByInvoice.set(p.invoiceId, list);
      }

      const propertyById = new Map(propertyRows.map((p) => [p.id, p]));
      const floorNumberById = new Map(floorRows.map((f) => [f.id, f.floorNumber]));
      const roomById = new Map(
        roomRows
          .filter((r) => (r.roomCategory ?? 'RENTABLE') !== 'MANAGEMENT')
          .map((r) => [
            r.id,
            {
              id: r.id,
              propertyId: r.propertyId,
              roomNumber: r.roomNumber,
              floorNumber: floorNumberById.get(r.floorId) ?? 1,
            },
          ])
      );
      const allRoomsSet = new Set(roomRows.map((r) => r.id));
      const roomIdByBedId = new Map(bedRows.map((b) => [b.id, b.roomId]));
      const resolveTenantRoom = (bedId: number | null) => {
        if (bedId === null) return undefined;
        const roomId = roomIdByBedId.get(bedId);
        if (roomId === undefined) return undefined;
        return { roomId, rentableRoom: roomById.get(roomId), isKnownRoom: allRoomsSet.has(roomId) };
      };
      const tenantById = new Map(tenantRows.map((t) => [t.id, t]));

      const dueByTenant = new Map<
        number,
        { balanceDue: number; dueInvoicesCount: number; earliestDueDate: string | null }
      >();
      for (const inv of invoiceRows) {
        const tenant = tenantById.get(inv.tenantId);
        if (!tenant) continue;
        const resolvedRoom = resolveTenantRoom(tenant.bedId);
        if (resolvedRoom?.isKnownRoom && !resolvedRoom.rentableRoom) continue;
        const reconciled = reconcileInvoiceWithPayments(
          inv,
          paymentsByInvoice.get(inv.id) ?? [],
          todayYmd
        );
        if (reconciled.balanceDue <= 0) continue;
        const cur = dueByTenant.get(tenant.id) ?? {
          balanceDue: 0,
          dueInvoicesCount: 0,
          earliestDueDate: null,
        };
        cur.balanceDue += reconciled.balanceDue;
        cur.dueInvoicesCount += 1;
        if (!cur.earliestDueDate || (inv.dueDate && inv.dueDate < cur.earliestDueDate)) {
          cur.earliestDueDate = inv.dueDate ?? cur.earliestDueDate;
        }
        dueByTenant.set(tenant.id, cur);
      }

      const roomsMap = new Map<
        number,
        ManualTemplatesContextData['roomsWithDue'][number]
      >();
      const pendingStudents: ManualTemplatesContextData['pendingStudents'] = [];
      const activeCountByProp = new Map<number, number>();
      const pendingAmountByProp = new Map<number, number>();
      const pendingCountByProp = new Map<number, number>();
      let allActiveStudentsCount = 0;

      for (const tenant of tenantRows) {
        const resolvedRoom = resolveTenantRoom(tenant.bedId);
        if (resolvedRoom?.isKnownRoom && !resolvedRoom.rentableRoom) continue;
        allActiveStudentsCount += 1;
        activeCountByProp.set(tenant.propertyId, (activeCountByProp.get(tenant.propertyId) ?? 0) + 1);
        const due = dueByTenant.get(tenant.id);
        if (!due || due.balanceDue <= 0) continue;

        const prop = propertyById.get(tenant.propertyId);
        const room = resolvedRoom?.rentableRoom;
        pendingAmountByProp.set(
          tenant.propertyId,
          (pendingAmountByProp.get(tenant.propertyId) ?? 0) + due.balanceDue
        );
        pendingCountByProp.set(tenant.propertyId, (pendingCountByProp.get(tenant.propertyId) ?? 0) + 1);

        pendingStudents.push({
          id: tenant.id,
          name: tenant.name,
          phone: tenant.phone ?? null,
          roomNumber: room?.roomNumber ?? null,
          floorNumber: room?.floorNumber ?? null,
          propertyId: tenant.propertyId,
          propertyName: prop?.name ?? 'Hostel',
          balanceDue: due.balanceDue,
          dueInvoicesCount: due.dueInvoicesCount,
        });

        if (room) {
          const entry = roomsMap.get(room.id) ?? {
            roomId: room.id,
            roomNumber: room.roomNumber,
            floorNumber: room.floorNumber,
            propertyId: room.propertyId,
            propertyName: prop?.name ?? 'Hostel',
            pendingCount: 0,
            pendingAmount: 0,
            tenants: [],
          };
          entry.pendingCount += 1;
          entry.pendingAmount += due.balanceDue;
          entry.tenants.push({
            id: tenant.id,
            name: tenant.name,
            phone: tenant.phone ?? null,
            balanceDue: due.balanceDue,
            earliestDueDate: due.earliestDueDate,
          });
          roomsMap.set(room.id, entry);
        }
      }

      pendingStudents.sort((a, b) => b.balanceDue - a.balanceDue || a.name.localeCompare(b.name));
      const roomsWithDue = Array.from(roomsMap.values()).sort((a, b) =>
        a.floorNumber !== b.floorNumber
          ? a.floorNumber - b.floorNumber
          : a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true })
      );

      return {
        organizationName: orgRow?.name ?? 'Hostel',
        upiId: orgRow?.upiId ?? '',
        upiPayeeName: orgRow?.upiPayeeName ?? orgRow?.name ?? 'Hostel',
        selectedPropertyId,
        properties: propertyRows.map((p) => ({
          id: p.id,
          name: p.name,
          slug: p.slug,
          joinCode: p.joinCode ?? null,
          selfRegistrationEnabled: Boolean(p.selfRegistrationEnabled),
          activeResidentsCount: activeCountByProp.get(p.id) ?? 0,
          pendingAmount: pendingAmountByProp.get(p.id) ?? 0,
          pendingResidentsCount: pendingCountByProp.get(p.id) ?? 0,
        })),
        roomsWithDue,
        pendingStudents,
        allActiveStudentsCount,
      };
    });

  router.get('/config', authenticate, async (_req: AuthRequest, res) => {
    const platform = resolveMetaWhatsAppPlatformConfig(env);
    const billingCfg = resolveWhatsAppBillingConfig(env);
    const window = getMonthlyQuotaWindow(getNow());

    return res.json({
      centralSenderActive: platform.platformFallbackAvailable,
      platformFallbackAvailable: platform.platformFallbackAvailable,
      graphApiVersion: platform.graphApiVersion,
      embeddedSignupDisabled: true,
      embeddedSignupConfigured: false,
      freeMessagesTotal: billingCfg.freeMessagesTotal,
      freeQuotaCadence: 'MONTHLY',
      freeQuotaPeriod: window.periodKey,
      freeQuotaTimezone: window.timezone,
      freeQuotaResetsAt: window.nextResetAt.toISOString(),
    });
  });

  router.get('/status', authenticate, requireRole('OWNER'), async (req: AuthRequest, res) => {
    try {
      const orgId = req.user!.organizationId;
      const now = getNow();
      const platform = resolveMetaWhatsAppPlatformConfig(env);
      const [quota, automationState] = await Promise.all([
        getQuotaSnapshot(orgId, env, now),
        getAutomationState(orgId),
      ]);
      const freeStatus = buildFreeMessagesStatus(quota.freeMessagesUsed, quota.freeMessagesTotal, now);
      const rechargeRequired =
        freeStatus.freeQuotaExhausted &&
        (quota.walletAvailablePaise < quota.perMessageCostPaise || quota.walletAvailablePaise <= 0n);

      return res.json({
        connected: platform.platformFallbackAvailable,
        centralSender: true,
        mode: 'CENTRAL_PGMANTRA',
        displayPhoneNumber: platform.platformFallbackAvailable ? 'PGMantra Official WhatsApp' : null,
        verifiedName: 'PGMantra',
        wabaId: null,
        phoneNumberId: platform.platformFallbackAvailable ? platform.platformPhoneNumberId : null,
        isCoexistence: false,
        usePlatformFallback: true,
        qualityRating: 'GREEN',
        status: platform.platformFallbackAvailable ? 'CONNECTED' : 'DISCONNECTED',
        connectedAt: null,
        updatedAt: null,
        platformFallbackAvailable: platform.platformFallbackAvailable,
        freeQuotaCadence: 'MONTHLY',
        ...freeStatus,
        walletAvailablePaise: String(quota.walletAvailablePaise),
        perMessageCostPaise: String(quota.perMessageCostPaise),
        whatsappUnitPricePaise: resolveWhatsAppUnitPricePaise(env),
        whatsappAutomationEnabled: automationState.whatsappAutomationEnabled,
        whatsappAutomationTriggers: automationState.whatsappAutomationTriggers,
        activeResidentsCount: automationState.activeResidentsCount,
        rechargeRequired,
      });
    } catch (err) {
      logServerError('whatsapp.status_failed', err, {
        req,
        res,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Unable to load WhatsApp notification status.' });
    }
  });

  router.post(
    '/embedded-signup/callback',
    authenticate,
    requireRole('OWNER'),
    (_req: AuthRequest, res) => {
      return res.status(410).json({
        code: 'EMBEDDED_SIGNUP_RETIRED',
        error:
          'Per-owner WhatsApp Embedded Signup has been retired. PGMantra sends all hostel alerts centrally with 150 monthly free messages included.',
      });
    }
  );

  router.post('/disconnect', authenticate, requireRole('OWNER'), (_req: AuthRequest, res) => {
    return res.json({
      ok: true,
      disconnected: false,
      centralSender: true,
    });
  });

  router.post('/test-message', authenticate, requireRole('OWNER'), async (req: AuthRequest, res) => {
    const parsed = testMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid test message request.',
      });
    }

    try {
      const orgId = req.user!.organizationId;
      const now = getNow();
      const freeWindow = getMonthlyQuotaWindow(now);
      const quotaResult = await consumeTestMessageQuota(orgId, env, now);
      if (!quotaResult.allowed) {
        return res.status(402).json({
          ok: false,
          skipped: true,
          code: 'FREE_QUOTA_EXHAUSTED_RECHARGE_REQUIRED',
          reason: 'FREE_QUOTA_EXHAUSTED_RECHARGE_REQUIRED',
          error: FREE_QUOTA_EXHAUSTED_MESSAGE,
          rechargeRequired: true,
          free_messages_total: quotaResult.snapshot.freeMessagesTotal,
          free_messages_used: quotaResult.snapshot.freeMessagesUsed,
          free_messages_remaining: 0,
          free_quota_period: freeWindow.periodKey,
          free_quota_timezone: freeWindow.timezone,
          free_quota_resets_at: freeWindow.nextResetAt.toISOString(),
          walletAvailablePaise: String(quotaResult.snapshot.walletAvailablePaise),
        });
      }

      const result = await sendTemplate({
        organizationId: orgId,
        to: parsed.data.to,
        templateName: parsed.data.templateName,
        languageCode: parsed.data.languageCode,
        allowPlatformFallback: true,
        forcePlatformFallback: true,
      });

      if (result.skipped) {
        await quotaResult.rollbackOnFailure();
        return res.status(409).json({
          ok: false,
          skipped: true,
          reason: result.reason,
          error: result.errorMessage || 'Central PGMantra WhatsApp sender is not configured yet.',
        });
      }

      if (!result.ok) {
        await quotaResult.rollbackOnFailure();
        return res.status(422).json({
          ok: false,
          skipped: false,
          errorCode: result.errorCode ?? null,
          error: result.errorMessage || 'Meta declined the test WhatsApp message.',
          retryable: Boolean(result.retryable),
        });
      }

      return res.json({
        ok: true,
        skipped: false,
        source: result.source,
        phoneNumberId: result.phoneNumberId,
        providerMessageId: result.providerMessageId,
        billingMode: quotaResult.billingMode,
        chargedPaise: String(quotaResult.chargedPaise),
        free_messages_total: quotaResult.snapshot.freeMessagesTotal,
        free_messages_used: quotaResult.snapshot.freeMessagesUsed,
        free_messages_remaining: quotaResult.snapshot.freeMessagesRemaining,
        free_quota_period: freeWindow.periodKey,
        free_quota_timezone: freeWindow.timezone,
        free_quota_resets_at: freeWindow.nextResetAt.toISOString(),
      });
    } catch (err) {
      logServerError('whatsapp.test_message_failed', err, {
        req,
        res,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to send test WhatsApp message.' });
    }
  });

  router.patch('/automation', authenticate, requireRole('OWNER'), async (req: AuthRequest, res) => {
    const parsed = updateWhatsAppAutomationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid WhatsApp automation settings.',
      });
    }
    try {
      const updated = await updateAutomationState(req.user!.organizationId, parsed.data, req.user!);
      return res.json({
        ok: true,
        whatsappUnitPricePaise: resolveWhatsAppUnitPricePaise(env),
        ...updated,
      });
    } catch (err) {
      logServerError('whatsapp.automation_update_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Unable to update WhatsApp automation settings.' });
    }
  });

  router.get(
    '/manual-templates/context',
    authenticate,
    requireRole('OWNER', 'MANAGER'),
    async (req: AuthRequest, res) => {
      try {
        const rawProp = req.query.propertyId;
        const parsedProp =
          typeof rawProp === 'string' && rawProp.trim() && /^\d+$/.test(rawProp.trim())
            ? Number(rawProp.trim())
            : null;
        if (parsedProp !== null && !canAccessProperty(req.user!, parsedProp)) {
          return res.status(403).json({ error: 'Insufficient permissions for this hostel' });
        }
        const context = await getManualTemplatesContext(
          req.user!.organizationId,
          req.user!,
          parsedProp
        );
        return res.json(context);
      } catch (err) {
        logServerError('whatsapp.manual_templates_context_failed', err, {
          req,
          res,
          actorId: req.user?.id,
          organizationId: req.user?.organizationId,
        });
        return res.status(500).json({ error: 'Unable to load WhatsApp group message context.' });
      }
    }
  );

  router.post(
    '/send-tenant-message',
    authenticate,
    requireRole('OWNER', 'MANAGER'),
    async (req: AuthRequest, res) => {
      const parsed = manualTenantMessageSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid WhatsApp message request.',
        });
      }
      try {
        const result = await sendManualTenantMessage({
          organizationId: req.user!.organizationId,
          actorUser: req.user!,
          tenantId: parsed.data.tenantId,
          messageType: parsed.data.messageType,
          ...(parsed.data.invoiceId !== undefined ? { invoiceId: parsed.data.invoiceId } : {}),
          ...(parsed.data.paymentId !== undefined ? { paymentId: parsed.data.paymentId } : {}),
          env,
          now: getNow(),
        });
        return res.status(result.httpStatus).json(result);
      } catch (err) {
        logServerError('whatsapp.manual_tenant_message_failed', err, {
          req,
          res,
          actorId: req.user?.id,
          organizationId: req.user?.organizationId,
        });
        return res.status(500).json({ error: 'Failed to send manual WhatsApp message.' });
      }
    }
  );

  return router;
}
