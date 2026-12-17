import crypto from 'node:crypto';
import { type RequestHandler, Router } from 'express';
import { and, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import { AuthRequest, requireAuth, requireRole } from '../../middleware/auth.ts';
import { recordAuditTx } from '../audit.ts';
import { countOrgWhatsAppMonthlyUsage } from '../notificationCommerce.ts';
import {
  resolveNotificationPricing,
  type NotificationPricingCandidate,
} from '../notificationCommercePolicy.ts';
import { logServerError } from '../safeLogger.ts';
import {
  buildFreeMessagesStatus,
  DEFAULT_META_UTILITY_COST_PAISE,
  FREE_QUOTA_EXHAUSTED_MESSAGE,
  getMonthlyQuotaWindow,
  resolveWhatsAppBillingConfig,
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
      const quota = await getQuotaSnapshot(orgId, env, now);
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

  return router;
}
