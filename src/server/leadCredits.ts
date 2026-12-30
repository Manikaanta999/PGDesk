import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import {
  applyEnquiryMasking,
  computeLeadEntitlements,
  type LeadMonetizationConfig,
  type LeadMonetizationSummary,
  resolveLeadMonetizationConfig,
} from '../lib/leadMonetization.ts';
import { getActivePlatformSettings } from './platformSettings.ts';
import type { SubscriptionPaymentAdapter } from './paymentAdapter.ts';

export class LeadCreditError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'LeadCreditError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface LeadCreditActor {
  id: number;
  name: string;
  role: string;
}

interface StoredLeadPackOrder {
  merchantOrderId: string;
  provider: string;
  providerOrderId: string;
  packCredits: number;
  amountPaise: number;
  currency: string;
  idempotencyKey: string;
}

export interface LeadCreditLedgerState {
  purchasedCreditsTotal: number;
  usedCreditsCount: number;
  unlockedEnquiryIds: Set<number>;
  ordersByProviderOrderId: Map<string, StoredLeadPackOrder>;
  purchasedOrderIds: Set<string>;
  purchasedPaymentIds: Set<string>;
}

const LEAD_ENTITY_TYPE = 'LEAD_MONETIZATION';
const ACTION_PACK_ORDER_CREATED = 'LEAD_PACK_ORDER_CREATED';
const ACTION_PACK_PURCHASED = 'LEAD_PACK_PURCHASED';
const ACTION_ENQUIRY_UNLOCKED = 'ENQUIRY_LEAD_UNLOCKED';

type DbExecutor = Pick<typeof db, 'select'>;

function toPositiveInt(value: unknown): number {
  const num = Number(value);
  return Number.isSafeInteger(num) && num > 0 ? num : 0;
}

export async function loadLeadCreditLedgerState(
  executor: DbExecutor,
  organizationId: number
): Promise<LeadCreditLedgerState> {
  const rows = await executor
    .select({
      action: schema.auditLogs.action,
      entityId: schema.auditLogs.entityId,
      metadata: schema.auditLogs.metadata,
    })
    .from(schema.auditLogs)
    .where(
      and(
        eq(schema.auditLogs.organizationId, organizationId),
        eq(schema.auditLogs.entityType, LEAD_ENTITY_TYPE),
        inArray(schema.auditLogs.action, [
          ACTION_PACK_ORDER_CREATED,
          ACTION_PACK_PURCHASED,
          ACTION_ENQUIRY_UNLOCKED,
        ])
      )
    )
    .orderBy(asc(schema.auditLogs.id));

  let purchasedCreditsTotal = 0;
  const unlockedEnquiryIds = new Set<number>();
  const ordersByProviderOrderId = new Map<string, StoredLeadPackOrder>();
  const purchasedOrderIds = new Set<string>();
  const purchasedPaymentIds = new Set<string>();

  for (const row of rows) {
    const meta = row.metadata ?? {};
    if (row.action === ACTION_PACK_ORDER_CREATED) {
      const providerOrderId =
        typeof meta.providerOrderId === 'string' ? meta.providerOrderId.trim() : '';
      const packCredits = toPositiveInt(meta.packCredits);
      const amountPaise = toPositiveInt(meta.amountPaise);
      if (providerOrderId && packCredits > 0 && amountPaise > 0) {
        ordersByProviderOrderId.set(providerOrderId, {
          merchantOrderId:
            typeof meta.merchantOrderId === 'string' ? meta.merchantOrderId : row.entityId,
          provider: typeof meta.provider === 'string' ? meta.provider : 'RAZORPAY',
          providerOrderId,
          packCredits,
          amountPaise,
          currency: typeof meta.currency === 'string' ? meta.currency : 'INR',
          idempotencyKey:
            typeof meta.idempotencyKey === 'string' ? meta.idempotencyKey : row.entityId,
        });
      }
      continue;
    }

    if (row.action === ACTION_PACK_PURCHASED) {
      const providerOrderId =
        typeof meta.providerOrderId === 'string' ? meta.providerOrderId.trim() : '';
      const providerPaymentId =
        typeof meta.providerPaymentId === 'string' ? meta.providerPaymentId.trim() : '';
      if (providerOrderId && purchasedOrderIds.has(providerOrderId)) continue;
      if (providerPaymentId && purchasedPaymentIds.has(providerPaymentId)) continue;
      if (providerOrderId) purchasedOrderIds.add(providerOrderId);
      if (providerPaymentId) purchasedPaymentIds.add(providerPaymentId);
      purchasedCreditsTotal += toPositiveInt(meta.creditsAdded);
      continue;
    }

    if (row.action === ACTION_ENQUIRY_UNLOCKED) {
      const enquiryId = toPositiveInt(meta.enquiryId ?? row.entityId);
      if (enquiryId > 0) {
        unlockedEnquiryIds.add(enquiryId);
      }
    }
  }

  return {
    purchasedCreditsTotal,
    usedCreditsCount: unlockedEnquiryIds.size,
    unlockedEnquiryIds,
    ordersByProviderOrderId,
    purchasedOrderIds,
    purchasedPaymentIds,
  };
}

export async function resolveEffectiveLeadConfig(
  overrideConfig?: LeadMonetizationConfig
): Promise<LeadMonetizationConfig> {
  if (overrideConfig) return overrideConfig;
  const settings = await getActivePlatformSettings();
  return resolveLeadMonetizationConfig(settings.commercialDescriptionsJson);
}

export async function buildOrgLeadAccessContext(params: {
  executor: DbExecutor;
  organizationId: number;
  config?: LeadMonetizationConfig;
  now?: Date;
}) {
  const [orgRow] = await params.executor
    .select({
      id: schema.organizations.id,
      accountTier: schema.organizations.accountTier,
    })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, params.organizationId))
    .limit(1);

  const accountTier = orgRow?.accountTier ?? 'LISTING_AND_SOFTWARE';
  const config = await resolveEffectiveLeadConfig(params.config);

  const [orgEnquiries, ledger] = await Promise.all([
    params.executor
      .select({
        id: schema.enquiries.id,
        createdAt: schema.enquiries.createdAt,
      })
      .from(schema.enquiries)
      .where(eq(schema.enquiries.organizationId, params.organizationId)),
    loadLeadCreditLedgerState(params.executor, params.organizationId),
  ]);

  const entitlement = computeLeadEntitlements({
    accountTier,
    config,
    enquiries: orgEnquiries,
    purchasedCreditsTotal: ledger.purchasedCreditsTotal,
    usedCreditsCount: ledger.usedCreditsCount,
    unlockedEnquiryIds: ledger.unlockedEnquiryIds,
    now: params.now,
  });

  return {
    accountTier,
    config,
    ledger,
    summary: entitlement.summary,
    accessByEnquiryId: entitlement.accessByEnquiryId,
  };
}

export async function unlockEnquiryWithLeadCredit(params: {
  database?: typeof db;
  organizationId: number;
  enquiryId: number;
  allowedPropertyIds: number[];
  actor: LeadCreditActor;
  config?: LeadMonetizationConfig;
  now?: Date;
}) {
  const database = params.database ?? db;
  const config = await resolveEffectiveLeadConfig(params.config);
  const now = params.now ?? new Date();

  return database.transaction(async (tx) => {
    const [lockedOrg] = await tx
      .select({
        id: schema.organizations.id,
        accountTier: schema.organizations.accountTier,
      })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, params.organizationId))
      .for('update')
      .limit(1);

    if (!lockedOrg) {
      throw new LeadCreditError(404, 'ORG_NOT_FOUND', 'Organization was not found.');
    }

    const [enquiry] = await tx
      .select()
      .from(schema.enquiries)
      .where(
        and(
          eq(schema.enquiries.id, params.enquiryId),
          eq(schema.enquiries.organizationId, params.organizationId)
        )
      )
      .limit(1);

    if (!enquiry) {
      throw new LeadCreditError(404, 'ENQUIRY_NOT_FOUND', 'Enquiry not found.');
    }

    if (!params.allowedPropertyIds.includes(enquiry.propertyId)) {
      throw new LeadCreditError(403, 'FORBIDDEN', 'Access denied to this property enquiry.');
    }

    const ctx = await buildOrgLeadAccessContext({
      executor: tx,
      organizationId: params.organizationId,
      config,
      now,
    });

    const existingAccess = ctx.accessByEnquiryId.get(enquiry.id);
    if (existingAccess?.isUnlocked) {
      return {
        alreadyUnlocked: true,
        enquiry: applyEnquiryMasking(enquiry, existingAccess),
        summary: ctx.summary,
      };
    }

    if (ctx.summary.paidLeadCreditsRemaining < 1) {
      throw new LeadCreditError(
        402,
        'LEAD_CREDITS_REQUIRED',
        `Free monthly limit (${ctx.summary.freeLeadsPerMonth}) reached. Buy a ${ctx.summary.leadPackCredits}-lead pack for ₹${Math.round(
          ctx.summary.leadPackPricePaise / 100
        )} (₹${Math.round(ctx.summary.perLeadPricePaise / 100)}/lead) or upgrade to Listing + Software for unlimited leads.`
      );
    }

    await tx.insert(schema.auditLogs).values({
      organizationId: params.organizationId,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: ACTION_ENQUIRY_UNLOCKED,
      entityType: LEAD_ENTITY_TYPE,
      entityId: String(enquiry.id),
      metadata: {
        enquiryId: enquiry.id,
        creditsUsed: 1,
      },
      createdAt: now,
    });

    const updatedCtx = await buildOrgLeadAccessContext({
      executor: tx,
      organizationId: params.organizationId,
      config,
      now,
    });

    const unlockedAccess = updatedCtx.accessByEnquiryId.get(enquiry.id) ?? {
      enquiryId: enquiry.id,
      monthKey: updatedCtx.summary.monthKey,
      isUnlocked: true,
      isMasked: false,
      accessReason: 'PAID_UNLOCK' as const,
    };

    return {
      alreadyUnlocked: false,
      enquiry: applyEnquiryMasking(enquiry, unlockedAccess),
      summary: updatedCtx.summary,
    };
  });
}

export async function createLeadPackCheckoutOrder(params: {
  database?: typeof db;
  organizationId: number;
  actor: LeadCreditActor;
  idempotencyKey?: string;
  adapter: SubscriptionPaymentAdapter;
  config?: LeadMonetizationConfig;
}) {
  const database = params.database ?? db;
  if (!params.adapter.isConfigured()) {
    throw new LeadCreditError(
      503,
      'LEAD_PACK_PAYMENT_UNAVAILABLE',
      'Online Razorpay checkout is not configured yet. Contact PGMantra support or upgrade to Listing + Software for unlimited leads.'
    );
  }

  const config = await resolveEffectiveLeadConfig(params.config);
  const merchantOrderId = `PGLD${randomUUID().replaceAll('-', '').slice(0, 20).toUpperCase()}`;
  const cleanKey = (params.idempotencyKey ?? '').trim();
  const idempotencyKey =
    cleanKey.length >= 8 && cleanKey.length <= 128 ? cleanKey : `lead-pack-${merchantOrderId}`;

  if (cleanKey.length >= 8) {
    const ledger = await loadLeadCreditLedgerState(database, params.organizationId);
    for (const existingOrder of ledger.ordersByProviderOrderId.values()) {
      if (existingOrder.idempotencyKey === idempotencyKey && !ledger.purchasedOrderIds.has(existingOrder.providerOrderId)) {
        return {
          merchantOrderId: existingOrder.merchantOrderId,
          providerOrderId: existingOrder.providerOrderId,
          packCredits: existingOrder.packCredits,
          amountPaise: existingOrder.amountPaise,
          perLeadPricePaise: Math.max(
            100,
            Math.round(existingOrder.amountPaise / Math.max(1, existingOrder.packCredits))
          ),
          currency: existingOrder.currency,
          checkout: null,
          idempotentReplay: true,
        };
      }
    }
  }

  const orderResult = await params.adapter.createOrder({
    organizationId: params.organizationId,
    paymentPurpose: 'NOTIFICATION_WALLET_RECHARGE',
    referenceId: merchantOrderId,
    amountPaise: config.leadPackPricePaise,
    currency: 'INR',
    idempotencyKey,
  });

  await database.insert(schema.auditLogs).values({
    organizationId: params.organizationId,
    actorUserId: params.actor.id,
    actorName: params.actor.name,
    actorRole: params.actor.role,
    action: ACTION_PACK_ORDER_CREATED,
    entityType: LEAD_ENTITY_TYPE,
    entityId: merchantOrderId,
    metadata: {
      merchantOrderId,
      provider: orderResult.provider,
      providerOrderId: orderResult.providerOrderId,
      packCredits: config.leadPackCredits,
      amountPaise: config.leadPackPricePaise,
      currency: 'INR',
      idempotencyKey,
    },
  });

  return {
    merchantOrderId,
    providerOrderId: orderResult.providerOrderId,
    packCredits: config.leadPackCredits,
    amountPaise: config.leadPackPricePaise,
    perLeadPricePaise: Math.max(
      100,
      Math.round(config.leadPackPricePaise / Math.max(1, config.leadPackCredits))
    ),
    currency: 'INR',
    checkout: orderResult.checkoutMetadata,
  };
}

export async function confirmLeadPackCheckoutOrder(params: {
  database?: typeof db;
  organizationId: number;
  actor: LeadCreditActor;
  providerOrderId: string;
  providerPaymentId: string;
  signature: string;
  adapter: SubscriptionPaymentAdapter;
  config?: LeadMonetizationConfig;
  now?: Date;
}): Promise<{
  alreadyCredited: boolean;
  creditsAdded: number;
  amountPaise: number;
  summary: LeadMonetizationSummary;
}> {
  const database = params.database ?? db;
  const config = await resolveEffectiveLeadConfig(params.config);
  const now = params.now ?? new Date();

  if (!params.adapter.isConfigured()) {
    throw new LeadCreditError(
      503,
      'LEAD_PACK_PAYMENT_UNAVAILABLE',
      'Online Razorpay checkout is not configured yet.'
    );
  }

  const signatureOk =
    params.adapter.verifyCheckoutSignature?.({
      providerOrderId: params.providerOrderId,
      providerPaymentId: params.providerPaymentId,
      signature: params.signature,
    }) ?? false;

  if (!signatureOk) {
    throw new LeadCreditError(400, 'INVALID_RAZORPAY_SIGNATURE', 'Payment signature verification failed.');
  }

  // Verify order ownership & optional provider capture status before taking a DB row lock.
  const preLedger = await loadLeadCreditLedgerState(database, params.organizationId);
  const preOrder = preLedger.ordersByProviderOrderId.get(params.providerOrderId);
  if (!preOrder) {
    throw new LeadCreditError(404, 'LEAD_PACK_ORDER_NOT_FOUND', 'Lead pack order was not found for this account.');
  }

  if (
    !preLedger.purchasedOrderIds.has(params.providerOrderId) &&
    !preLedger.purchasedPaymentIds.has(params.providerPaymentId) &&
    params.adapter.getPaymentOrderStatus
  ) {
    const providerStatus = await params.adapter.getPaymentOrderStatus({
      providerOrderId: params.providerOrderId,
      amountPaise: preOrder.amountPaise,
      currency: preOrder.currency,
    });
    if (providerStatus.status !== 'SUCCEEDED') {
      throw new LeadCreditError(
        409,
        'PAYMENT_NOT_CAPTURED',
        'Payment is not captured by Razorpay yet. Wait a moment and retry.'
      );
    }
  }

  return database.transaction(async (tx) => {
    const [lockedOrg] = await tx
      .select({ id: schema.organizations.id })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, params.organizationId))
      .for('update')
      .limit(1);

    if (!lockedOrg) {
      throw new LeadCreditError(404, 'ORG_NOT_FOUND', 'Organization was not found.');
    }

    const ledger = await loadLeadCreditLedgerState(tx, params.organizationId);
    const storedOrder = ledger.ordersByProviderOrderId.get(params.providerOrderId);
    if (!storedOrder) {
      throw new LeadCreditError(404, 'LEAD_PACK_ORDER_NOT_FOUND', 'Lead pack order was not found for this account.');
    }

    if (
      ledger.purchasedOrderIds.has(params.providerOrderId) ||
      ledger.purchasedPaymentIds.has(params.providerPaymentId)
    ) {
      const ctx = await buildOrgLeadAccessContext({
        executor: tx,
        organizationId: params.organizationId,
        config,
        now,
      });
      return {
        alreadyCredited: true,
        creditsAdded: 0,
        amountPaise: storedOrder.amountPaise,
        summary: ctx.summary,
      };
    }

    await tx.insert(schema.auditLogs).values({
      organizationId: params.organizationId,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: ACTION_PACK_PURCHASED,
      entityType: LEAD_ENTITY_TYPE,
      entityId: storedOrder.merchantOrderId,
      metadata: {
        merchantOrderId: storedOrder.merchantOrderId,
        provider: storedOrder.provider,
        providerOrderId: params.providerOrderId,
        providerPaymentId: params.providerPaymentId,
        creditsAdded: storedOrder.packCredits,
        amountPaise: storedOrder.amountPaise,
        currency: storedOrder.currency,
        idempotencyKey: storedOrder.idempotencyKey,
      },
      createdAt: now,
    });

    const ctx = await buildOrgLeadAccessContext({
      executor: tx,
      organizationId: params.organizationId,
      config,
      now,
    });

    return {
      alreadyCredited: false,
      creditsAdded: storedOrder.packCredits,
      amountPaise: storedOrder.amountPaise,
      summary: ctx.summary,
    };
  });
}
