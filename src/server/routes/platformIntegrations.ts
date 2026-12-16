import crypto from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { Response } from 'express';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import { isLocalAuthTestMode } from '../../lib/authTestMode.ts';
import { checkRateLimit } from '../../lib/security.ts';
import { indianPhoneSchema } from '../../lib/validation.ts';
import { AuthRequest } from '../../middleware/auth.ts';
import { recordAuditTx } from '../audit.ts';
import { validateEmailForAccountFlow } from '../emailValidation.ts';
import { emailTemplates } from '../emailTemplates.ts';
import {
  checkResendDomainHealth,
  extractEmailDomain,
  resolveEmailFromAddress,
  sendOutboxEmail,
  type OutboxEmailResult,
  type ResendDomainHealth,
} from '../mailer.ts';
import { processNotificationOutbox } from '../notifications.ts';
import { checkRazorpayApiHealth, type RazorpayHealthStatus } from '../paymentAdapter.ts';
import { logServerError } from '../safeLogger.ts';
import { formatIstTimestamp } from '../transactionalOutbox.ts';
import { isWhatsAppTokenEncryptionConfigured } from '../utils/tokenCrypto.ts';
import {
  checkWhatsAppPlatformHealth,
  inspectConfiguredSubscriptionTemplates,
  resolveMetaWhatsAppPlatformConfig,
  sendWhatsAppCloudMessage,
  type WhatsAppPlatformHealth,
  type WhatsAppProviderResult,
} from '../whatsappCloudApi.ts';

const testEmailSchema = z.object({
  toEmail: z.string().trim().min(3).max(254),
  note: z.string().trim().max(300).optional().default(''),
});

const testWhatsAppSchema = z.object({
  phone: indianPhoneSchema,
  templateType: z
    .enum([
      'PAYMENT_CONFIRMATION',
      'RENT_REMINDER',
      'TENANT_ADMISSION',
      'COMPLAINT_STATUS',
      'SUBSCRIPTION_ALERT',
    ])
    .optional(),
});

export interface PlatformIntegrationsMetricsSnapshot {
  email: {
    queuedOrPending: number;
    sentOrDelivered: number;
    failed: number;
    skipped: number;
    bounced: number;
    complained: number;
    suppressed: number;
    lastSentAt: string | null;
    lastFailedAt: string | null;
    lastError: string | null;
  };
  whatsapp: {
    connectedOrganizations: number;
    queuedOrPending: number;
    sentOrDelivered: number;
    failed: number;
    lastSentAt: string | null;
    lastError: string | null;
  };
  subscriptionAlerts?: {
    queuedOrPending: number;
    sentOrDelivered: number;
    failed: number;
    platformCostPaise: string;
    lastSentAt: string | null;
    lastError: string | null;
    recentFailures: Array<{
      id: number;
      organizationId: number;
      organizationName: string | null;
      eventKind: string | null;
      status: string;
      attemptCount: number;
      lastError: string | null;
      providerErrorCode: string | null;
      updatedAt: string;
    }>;
  };
  razorpay: {
    webhookTotal: number;
    webhookProcessed: number;
    webhookFailed: number;
    lastWebhookAt: string | null;
    paymentAttemptsTotal: number;
    paymentSucceeded: number;
    paymentFailed: number;
    lastPaymentAt: string | null;
  };
}

export interface PlatformIntegrationsDeps {
  env?: NodeJS.ProcessEnv;
  loadMetrics?: () => Promise<PlatformIntegrationsMetricsSnapshot>;
  probeResend?: (env: NodeJS.ProcessEnv) => Promise<ResendDomainHealth>;
  probeWhatsApp?: (env: NodeJS.ProcessEnv) => Promise<WhatsAppPlatformHealth>;
  probeRazorpay?: (env: NodeJS.ProcessEnv) => Promise<RazorpayHealthStatus>;
  validateEmail?: typeof validateEmailForAccountFlow;
  sendTestEmail?: typeof sendOutboxEmail;
  sendTestWhatsApp?: typeof sendWhatsAppCloudMessage;
  rateLimitCheck?: typeof checkRateLimit;
  retrySubscriptionAlert?: (params: {
    outboxId: number;
    actorUserId: number;
    actorName: string;
    now: Date;
  }) => Promise<{ kind: 'RETRIED' | 'NOT_FOUND' | 'NOT_RETRYABLE'; status?: string }>;
  processOutbox?: typeof processNotificationOutbox;
}

function toIsoOrNull(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toInt(value: unknown): number {
  const num = Number(value ?? 0);
  return Number.isFinite(num) ? num : 0;
}

async function defaultLoadMetrics(): Promise<PlatformIntegrationsMetricsSnapshot> {
  const [emailAgg] = await db
    .select({
      queuedOrPending: sql<number>`count(*) filter (where ${schema.notificationOutbox.status} in ('QUEUED','PENDING','PROCESSING'))`,
      sentOrDelivered: sql<number>`count(*) filter (where ${schema.notificationOutbox.status} in ('SENT','DELIVERED','READ'))`,
      failed: sql<number>`count(*) filter (where ${schema.notificationOutbox.status} = 'FAILED')`,
      skipped: sql<number>`count(*) filter (where ${schema.notificationOutbox.status} = 'SKIPPED')`,
      bounced: sql<number>`count(*) filter (where ${schema.notificationOutbox.providerErrorCode} = 'BOUNCED')`,
      complained: sql<number>`count(*) filter (where ${schema.notificationOutbox.providerErrorCode} = 'COMPLAINED')`,
      suppressed: sql<number>`count(*) filter (where ${schema.notificationOutbox.providerErrorCode} = 'SUPPRESSED')`,
      lastSentAt: sql<Date | null>`max(coalesce(${schema.notificationOutbox.deliveredAt}, ${schema.notificationOutbox.providerStatusAt}, ${schema.notificationOutbox.updatedAt})) filter (where ${schema.notificationOutbox.status} in ('SENT','DELIVERED','READ'))`,
      lastFailedAt: sql<Date | null>`max(${schema.notificationOutbox.updatedAt}) filter (where ${schema.notificationOutbox.status} = 'FAILED')`,
    })
    .from(schema.notificationOutbox)
    .where(eq(schema.notificationOutbox.channel, 'EMAIL'));

  const [lastEmailFailure] = await db
    .select({ lastError: schema.notificationOutbox.lastError })
    .from(schema.notificationOutbox)
    .where(
      sql`${schema.notificationOutbox.channel} = 'EMAIL' and ${schema.notificationOutbox.status} = 'FAILED' and ${schema.notificationOutbox.lastError} is not null`
    )
    .orderBy(desc(schema.notificationOutbox.updatedAt))
    .limit(1);

  const [waAgg] = await db
    .select({
      queuedOrPending: sql<number>`count(*) filter (where ${schema.notificationOutbox.status} in ('QUEUED','PENDING','PROCESSING'))`,
      sentOrDelivered: sql<number>`count(*) filter (where ${schema.notificationOutbox.status} in ('SENT','DELIVERED','READ'))`,
      failed: sql<number>`count(*) filter (where ${schema.notificationOutbox.status} = 'FAILED')`,
      lastSentAt: sql<Date | null>`max(coalesce(${schema.notificationOutbox.deliveredAt}, ${schema.notificationOutbox.providerStatusAt}, ${schema.notificationOutbox.updatedAt})) filter (where ${schema.notificationOutbox.status} in ('SENT','DELIVERED','READ'))`,
    })
    .from(schema.notificationOutbox)
    .where(eq(schema.notificationOutbox.channel, 'WHATSAPP'));

  const [lastWaFailure] = await db
    .select({ lastError: schema.notificationOutbox.lastError })
    .from(schema.notificationOutbox)
    .where(
      sql`${schema.notificationOutbox.channel} = 'WHATSAPP' and ${schema.notificationOutbox.status} = 'FAILED' and ${schema.notificationOutbox.lastError} is not null`
    )
    .orderBy(desc(schema.notificationOutbox.updatedAt))
    .limit(1);

  const [waOrgAgg] = await db
    .select({
      connectedOrganizations: sql<number>`count(*) filter (where ${schema.organizationWhatsappConfigs.status} = 'CONNECTED')`,
    })
    .from(schema.organizationWhatsappConfigs);

  const [subAgg] = await db
    .select({
      queuedOrPending: sql<number>`count(*) filter (where ${schema.notificationOutbox.status} in ('QUEUED','PENDING','PROCESSING'))`,
      sentOrDelivered: sql<number>`count(*) filter (where ${schema.notificationOutbox.status} in ('SENT','DELIVERED','READ'))`,
      failed: sql<number>`count(*) filter (where ${schema.notificationOutbox.status} in ('FAILED','SKIPPED'))`,
      lastSentAt: sql<Date | null>`max(coalesce(${schema.notificationOutbox.deliveredAt}, ${schema.notificationOutbox.providerStatusAt}, ${schema.notificationOutbox.updatedAt})) filter (where ${schema.notificationOutbox.status} in ('SENT','DELIVERED','READ'))`,
    })
    .from(schema.notificationOutbox)
    .where(
      sql`${schema.notificationOutbox.notificationType} = 'SUBSCRIPTION_ALERT' and ${schema.notificationOutbox.channel} = 'WHATSAPP'`
    );

  const [subCostAgg] = await db
    .select({
      platformCostPaise: sql<string>`coalesce(sum(${schema.notificationUsageLedger.providerCostPaise}), 0)::text`,
    })
    .from(schema.notificationUsageLedger)
    .where(
      sql`${schema.notificationUsageLedger.messageCategory} = 'SUBSCRIPTION_ALERT' and ${schema.notificationUsageLedger.fundingSource} = 'PLATFORM' and ${schema.notificationUsageLedger.billingStatus} <> 'WAIVED'`
    );

  const recentSubFailures = await db
    .select({
      id: schema.notificationOutbox.id,
      organizationId: schema.notificationOutbox.organizationId,
      organizationName: schema.organizations.name,
      payloadJson: schema.notificationOutbox.payloadJson,
      status: schema.notificationOutbox.status,
      attemptCount: schema.notificationOutbox.attemptCount,
      lastError: schema.notificationOutbox.lastError,
      providerErrorCode: schema.notificationOutbox.providerErrorCode,
      updatedAt: schema.notificationOutbox.updatedAt,
    })
    .from(schema.notificationOutbox)
    .leftJoin(schema.organizations, eq(schema.notificationOutbox.organizationId, schema.organizations.id))
    .where(
      sql`${schema.notificationOutbox.notificationType} = 'SUBSCRIPTION_ALERT' and ${schema.notificationOutbox.channel} = 'WHATSAPP' and ${schema.notificationOutbox.status} in ('FAILED','SKIPPED')`
    )
    .orderBy(desc(schema.notificationOutbox.updatedAt))
    .limit(20);

  const [webhookAgg] = await db
    .select({
      webhookTotal: sql<number>`count(*)`,
      webhookProcessed: sql<number>`count(*) filter (where ${schema.paymentWebhookEvents.processingStatus} = 'PROCESSED')`,
      webhookFailed: sql<number>`count(*) filter (where ${schema.paymentWebhookEvents.processingStatus} = 'FAILED')`,
      lastWebhookAt: sql<Date | null>`max(${schema.paymentWebhookEvents.receivedAt})`,
    })
    .from(schema.paymentWebhookEvents)
    .where(eq(schema.paymentWebhookEvents.provider, 'RAZORPAY'));

  const [paymentAgg] = await db
    .select({
      paymentAttemptsTotal: sql<number>`count(*)`,
      paymentSucceeded: sql<number>`count(*) filter (where ${schema.subscriptionPaymentAttempts.status} = 'SUCCEEDED')`,
      paymentFailed: sql<number>`count(*) filter (where ${schema.subscriptionPaymentAttempts.status} = 'FAILED')`,
      lastPaymentAt: sql<Date | null>`max(${schema.subscriptionPaymentAttempts.createdAt})`,
    })
    .from(schema.subscriptionPaymentAttempts)
    .where(eq(schema.subscriptionPaymentAttempts.provider, 'RAZORPAY'));

  return {
    email: {
      queuedOrPending: toInt(emailAgg?.queuedOrPending),
      sentOrDelivered: toInt(emailAgg?.sentOrDelivered),
      failed: toInt(emailAgg?.failed),
      skipped: toInt(emailAgg?.skipped),
      bounced: toInt(emailAgg?.bounced),
      complained: toInt(emailAgg?.complained),
      suppressed: toInt(emailAgg?.suppressed),
      lastSentAt: toIsoOrNull(emailAgg?.lastSentAt),
      lastFailedAt: toIsoOrNull(emailAgg?.lastFailedAt),
      lastError: lastEmailFailure?.lastError ?? null,
    },
    whatsapp: {
      connectedOrganizations: toInt(waOrgAgg?.connectedOrganizations),
      queuedOrPending: toInt(waAgg?.queuedOrPending),
      sentOrDelivered: toInt(waAgg?.sentOrDelivered),
      failed: toInt(waAgg?.failed),
      lastSentAt: toIsoOrNull(waAgg?.lastSentAt),
      lastError: lastWaFailure?.lastError ?? null,
    },
    subscriptionAlerts: {
      queuedOrPending: toInt(subAgg?.queuedOrPending),
      sentOrDelivered: toInt(subAgg?.sentOrDelivered),
      failed: toInt(subAgg?.failed),
      platformCostPaise: subCostAgg?.platformCostPaise ?? '0',
      lastSentAt: toIsoOrNull(subAgg?.lastSentAt),
      lastError: recentSubFailures[0]?.lastError ?? null,
      recentFailures: recentSubFailures.map((row) => ({
        id: row.id,
        organizationId: row.organizationId,
        organizationName: row.organizationName ?? null,
        eventKind:
          row.payloadJson && typeof row.payloadJson.eventKind === 'string'
            ? row.payloadJson.eventKind
            : null,
        status: row.status,
        attemptCount: row.attemptCount,
        lastError: row.lastError ?? null,
        providerErrorCode: row.providerErrorCode ?? null,
        updatedAt: toIsoOrNull(row.updatedAt) ?? new Date().toISOString(),
      })),
    },
    razorpay: {
      webhookTotal: toInt(webhookAgg?.webhookTotal),
      webhookProcessed: toInt(webhookAgg?.webhookProcessed),
      webhookFailed: toInt(webhookAgg?.webhookFailed),
      lastWebhookAt: toIsoOrNull(webhookAgg?.lastWebhookAt),
      paymentAttemptsTotal: toInt(paymentAgg?.paymentAttemptsTotal),
      paymentSucceeded: toInt(paymentAgg?.paymentSucceeded),
      paymentFailed: toInt(paymentAgg?.paymentFailed),
      lastPaymentAt: toIsoOrNull(paymentAgg?.lastPaymentAt),
    },
  };
}

function buildStaticResendStatus(env: NodeJS.ProcessEnv): ResendDomainHealth {
  const fromAddress = resolveEmailFromAddress(env);
  const fromDomain = extractEmailDomain(fromAddress);
  const configured = Boolean(env.RESEND_API_KEY?.trim());
  return {
    configured,
    fromAddress,
    fromDomain,
    apiReachable: false,
    domainVerified: null,
    domainStatus: configured ? 'UNKNOWN' : 'UNCONFIGURED',
    message: configured
      ? 'Resend API key is set. Click "Check Live Provider Connectivity" to verify Resend API and domain status.'
      : 'RESEND_API_KEY is not configured.',
  };
}

function buildStaticWhatsAppStatus(env: NodeJS.ProcessEnv): WhatsAppPlatformHealth {
  const cfg = resolveMetaWhatsAppPlatformConfig(env);
  const configuredTemplates: string[] = (
    [
      ['RENT_REMINDER', env.WHATSAPP_TEMPLATE_RENT_REMINDER],
      ['PAYMENT_CONFIRMATION', env.WHATSAPP_TEMPLATE_PAYMENT_CONFIRMATION],
      ['TENANT_ADMISSION', env.WHATSAPP_TEMPLATE_TENANT_ADMISSION],
      ['COMPLAINT_STATUS', env.WHATSAPP_TEMPLATE_COMPLAINT_STATUS],
      ['SUBSCRIPTION_ALERT', env.WHATSAPP_TEMPLATE_SUBSCRIPTION_ALERT],
    ] as Array<[string, string | undefined]>
  )
    .filter(([, value]) => Boolean(value?.trim()))
    .map(([name]) => name);
  const subscriptionTemplateInspect = inspectConfiguredSubscriptionTemplates(env);

  return {
    configured: cfg.platformFallbackAvailable,
    apiReachable: false,
    displayPhoneNumber: null,
    verifiedName: null,
    qualityRating: null,
    configuredTemplates,
    subscriptionTemplates: subscriptionTemplateInspect.templates,
    missingSubscriptionTemplateBlockers: subscriptionTemplateInspect.missingSubscriptionTemplateBlockers,
    message: cfg.platformFallbackAvailable
      ? 'Meta WhatsApp platform credentials are configured. Click "Check Live Provider Connectivity" to query Graph API.'
      : 'Platform WhatsApp fallback credentials are not configured.',
  };
}

function buildStaticRazorpayStatus(env: NodeJS.ProcessEnv): RazorpayHealthStatus {
  const rawMode = (env.RAZORPAY_MODE ?? 'test').trim().toLowerCase();
  const mode: 'TEST' | 'LIVE' | 'UNCONFIGURED' =
    rawMode === 'live' ? 'LIVE' : rawMode === 'test' ? 'TEST' : 'UNCONFIGURED';
  const keyId = env.RAZORPAY_KEY_ID?.trim() || '';
  const keySecret = env.RAZORPAY_KEY_SECRET?.trim() || '';
  const webhookConfigured = Boolean(env.RAZORPAY_WEBHOOK_SECRET?.trim());
  const expectedPrefix = rawMode === 'live' ? 'rzp_live_' : 'rzp_test_';
  const liveApproved =
    rawMode !== 'live' || env.RAZORPAY_LIVE_MODE_APPROVED?.trim().toLowerCase() === 'true';
  const configured = Boolean(keyId && keySecret && keyId.startsWith(expectedPrefix) && liveApproved);
  return {
    configured,
    mode: configured ? mode : 'UNCONFIGURED',
    webhookConfigured,
    apiReachable: false,
    message: configured
      ? `Razorpay ${mode} credentials are set. Click "Check Live Provider Connectivity" to verify API reachability.`
      : 'Razorpay credentials are not configured or live approval flag is disabled.',
  };
}

export function createPlatformIntegrationsHandlers(deps: PlatformIntegrationsDeps = {}) {
  const getEnv = () => deps.env ?? process.env;
  const loadMetrics = deps.loadMetrics ?? defaultLoadMetrics;
  const probeResend = deps.probeResend ?? ((env) => checkResendDomainHealth(env));
  const probeWhatsApp = deps.probeWhatsApp ?? ((env) => checkWhatsAppPlatformHealth(env));
  const probeRazorpay = deps.probeRazorpay ?? ((env) => checkRazorpayApiHealth(env));
  const validateEmail = deps.validateEmail ?? validateEmailForAccountFlow;
  const sendTestEmail = deps.sendTestEmail ?? sendOutboxEmail;
  const sendTestWhatsApp = deps.sendTestWhatsApp ?? sendWhatsAppCloudMessage;
  const rateLimitCheck = deps.rateLimitCheck ?? checkRateLimit;

  return {
    health: async (req: AuthRequest, res: Response) => {
      try {
        const env = getEnv();
        const checkProviders = String(req.query?.checkProviders ?? '').trim() === '1';
        const [resend, whatsapp, razorpay, metrics] = await Promise.all([
          checkProviders ? probeResend(env) : Promise.resolve(buildStaticResendStatus(env)),
          checkProviders ? probeWhatsApp(env) : Promise.resolve(buildStaticWhatsAppStatus(env)),
          checkProviders ? probeRazorpay(env) : Promise.resolve(buildStaticRazorpayStatus(env)),
          loadMetrics(),
        ]);

        return res.json({
          checkedAt: new Date().toISOString(),
          checkedAtIst: formatIstTimestamp(),
          liveProbeExecuted: checkProviders,
          localAuthTestMode: isLocalAuthTestMode(env),
          email: {
            ...resend,
            webhookSecretConfigured: Boolean(env.RESEND_WEBHOOK_SECRET?.trim()),
            metrics: metrics.email,
          },
          whatsapp: {
            ...whatsapp,
            metaAppSecretConfigured: Boolean(
              env.META_APP_SECRET?.trim() || env.WHATSAPP_APP_SECRET?.trim()
            ),
            embeddedSignupConfigured: Boolean(
              (env.META_APP_ID?.trim() || env.WHATSAPP_APP_ID?.trim()) &&
                (env.META_APP_SECRET?.trim() || env.WHATSAPP_APP_SECRET?.trim()) &&
                env.META_EMBEDDED_SIGNUP_CONFIG_ID?.trim()
            ),
            embeddedSignupPartial: Boolean(
              env.META_APP_ID?.trim() ||
                env.WHATSAPP_APP_ID?.trim() ||
                env.META_EMBEDDED_SIGNUP_CONFIG_ID?.trim()
            ),
            webhookVerifyConfigured: Boolean(
              env.META_WEBHOOK_VERIFY_TOKEN?.trim() ||
                env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim() ||
                env.WHATSAPP_VERIFY_TOKEN?.trim()
            ),
            tokenEncryptionConfigured: isWhatsAppTokenEncryptionConfigured(env),
            metrics: metrics.whatsapp,
          },
          ...(metrics.subscriptionAlerts ? { subscriptionAlerts: metrics.subscriptionAlerts } : {}),
          razorpay: {
            ...razorpay,
            liveModeApproved: env.RAZORPAY_LIVE_MODE_APPROVED?.trim().toLowerCase() === 'true',
            metrics: metrics.razorpay,
          },
        });
      } catch (err) {
        logServerError('platform.integrations_health_failed', err, {
          req,
          res,
          actorId: req.user?.id,
          organizationId: req.user?.organizationId,
        });
        return res.status(500).json({ error: 'Integration health could not be inspected.' });
      }
    },

    testEmail: async (req: AuthRequest, res: Response) => {
      const actor = req.user!;
      if (!(await rateLimitCheck(`platform-test-email:${actor.id}`, 10, 15 * 60 * 1000))) {
        return res.status(429).json({ error: 'Too many test emails sent. Wait 15 minutes before retrying.' });
      }

      const parsed = testEmailSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Valid destination email is required.' });
      }

      const env = getEnv();
      const emailCheck = await validateEmail(parsed.data.toEmail, { env });
      if (!emailCheck.ok) {
        return res.status(400).json({ code: emailCheck.code, error: emailCheck.error });
      }

      try {
        const rendered = emailTemplates.supportNotification({
          subject: 'PGMantra Admin Email Health Test',
          heading: 'Admin Integration Diagnostic Email',
          intro: `Hello ${actor.name || 'Platform Admin'}, this diagnostic email was triggered at ${formatIstTimestamp()} IST by ${actor.email}.`,
          details: [
            { label: 'Channel', value: 'Resend Transactional API' },
            { label: 'Triggered By', value: actor.email },
            ...(parsed.data.note ? [{ label: 'Note', value: parsed.data.note }] : []),
          ],
        });
        const idempotencyKey = `admin-test-email:${actor.id}:${crypto.randomUUID()}`;
        const result: OutboxEmailResult = await sendTestEmail(
          {
            to: emailCheck.normalizedEmail,
            subject: rendered.subject,
            text: rendered.text,
            html: rendered.html,
          },
          { idempotencyKey }
        );

        const disclaimer =
          'Provider API acceptance confirms queueing only; verify inbox arrival and Resend webhook delivery events for end-to-end delivery.';

        if (result.kind === 'accepted') {
          if (result.messageId && !isLocalAuthTestMode(env) && deps.sendTestEmail === undefined) {
            try {
              await db
                .insert(schema.notificationOutbox)
                .values({
                  organizationId: actor.organizationId,
                  userId: actor.id,
                  channel: 'EMAIL',
                  notificationType: 'NOTICE_BROADCAST',
                  idempotencyKey,
                  status: 'SENT',
                  attemptCount: 1,
                  providerMessageId: result.messageId,
                  providerStatusAt: new Date(),
                  payloadJson: {
                    recipient: emailCheck.normalizedEmail,
                    subject: rendered.subject,
                    diagnosticTest: true,
                  },
                })
                .onConflictDoNothing();
            } catch {
              // Best-effort outbox correlation record for webhook tracking
            }
          }
          return res.json({
            ok: true,
            status: 'ACCEPTED_BY_PROVIDER',
            provider: result.channel,
            providerMessageId: result.messageId,
            message: `Accepted by ${result.channel} for ${emailCheck.normalizedEmail}.`,
            disclaimer,
          });
        }
        if (result.kind === 'unavailable') {
          return res.status(503).json({
            ok: false,
            status: 'UNAVAILABLE',
            error: 'Email delivery is unavailable (RESEND_API_KEY missing or local auth test mode active).',
            disclaimer,
          });
        }
        return res.status(502).json({
          ok: false,
          status: result.kind.toUpperCase(),
          error:
            ('reason' in result && result.reason) ||
            'Email provider rejected or failed the diagnostic send.',
          disclaimer,
        });
      } catch (err) {
        logServerError('platform.integrations_test_email_failed', err, {
          req,
          res,
          actorId: actor.id,
        });
        return res.status(500).json({ error: 'Test email could not be dispatched.' });
      }
    },

    testWhatsApp: async (req: AuthRequest, res: Response) => {
      const actor = req.user!;
      if (!(await rateLimitCheck(`platform-test-wa:${actor.id}`, 10, 15 * 60 * 1000))) {
        return res.status(429).json({ error: 'Too many WhatsApp test requests. Wait 15 minutes before retrying.' });
      }

      const parsed = testWhatsAppSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Valid 10-digit Indian phone number is required.' });
      }

      const env = getEnv();
      const requestedType =
        parsed.data.templateType ??
        (env.WHATSAPP_TEMPLATE_PAYMENT_CONFIRMATION?.trim()
          ? 'PAYMENT_CONFIRMATION'
          : env.WHATSAPP_TEMPLATE_RENT_REMINDER?.trim()
            ? 'RENT_REMINDER'
            : env.WHATSAPP_TEMPLATE_TENANT_ADMISSION?.trim()
              ? 'TENANT_ADMISSION'
              : env.WHATSAPP_TEMPLATE_COMPLAINT_STATUS?.trim()
                ? 'COMPLAINT_STATUS'
                : 'PAYMENT_CONFIRMATION');

      try {
        let result: WhatsAppProviderResult;
        if (requestedType === 'RENT_REMINDER') {
          result = await sendTestWhatsApp(
            {
              type: 'RENT_REMINDER',
              recipient: parsed.data.phone,
              propertyName: 'PGMantra Health Test',
              invoiceNumber: 'TEST-INV-001',
              amountDue: 1,
              dueDate: formatIstTimestamp(),
              reminderKind: 'BEFORE_DUE',
            },
            { environment: env }
          );
        } else if (requestedType === 'TENANT_ADMISSION') {
          result = await sendTestWhatsApp(
            {
              type: 'TENANT_ADMISSION',
              recipient: parsed.data.phone,
              propertyName: 'PGMantra Health Test',
              tenantName: actor.name || 'Admin Test',
              roomLabel: 'TEST-101',
              joinDate: formatIstTimestamp(),
            },
            { environment: env }
          );
        } else if (requestedType === 'COMPLAINT_STATUS') {
          result = await sendTestWhatsApp(
            {
              type: 'COMPLAINT_STATUS',
              recipient: parsed.data.phone,
              propertyName: 'PGMantra Health Test',
              complaintTitle: 'Admin Connectivity Test',
              status: 'RESOLVED',
            },
            { environment: env }
          );
        } else if (requestedType === 'SUBSCRIPTION_ALERT') {
          result = await sendTestWhatsApp(
            {
              type: 'SUBSCRIPTION_ALERT',
              recipient: parsed.data.phone,
              propertyName: 'PGMantra Health Test',
              eventKind: 'BILLING_ALERT',
              summaryLine: 'PGMantra subscription alert connectivity test',
              referenceValue: 'SUB-TEST-001',
              actionDate: formatIstTimestamp(),
            },
            { environment: env, routePolicy: 'PLATFORM_ONLY' }
          );
        } else {
          result = await sendTestWhatsApp(
            {
              type: 'PAYMENT_CONFIRMATION',
              recipient: parsed.data.phone,
              propertyName: 'PGMantra Health Test',
              amountPaid: 1,
              paidDate: formatIstTimestamp(),
              receiptNumber: 'TEST-RCPT-001',
            },
            { environment: env }
          );
        }

        const disclaimer =
          'Meta Cloud API acceptance confirms template dispatch only; confirm handset delivery via WhatsApp webhooks.';

        if (result.kind === 'accepted') {
          if (result.messageId && !isLocalAuthTestMode(env) && deps.sendTestWhatsApp === undefined) {
            try {
              await db
                .insert(schema.notificationOutbox)
                .values({
                  organizationId: actor.organizationId,
                  userId: actor.id,
                  channel: 'WHATSAPP',
                  notificationType: 'NOTICE_BROADCAST',
                  idempotencyKey: `admin-test-wa:${actor.id}:${crypto.randomUUID()}`,
                  status: 'SENT',
                  attemptCount: 1,
                  providerMessageId: result.messageId,
                  providerStatusAt: new Date(),
                  payloadJson: {
                    recipient: parsed.data.phone,
                    templateType: requestedType,
                    diagnosticTest: true,
                  },
                })
                .onConflictDoNothing();
            } catch {
              // Best-effort outbox correlation record for webhook tracking
            }
          }
          return res.json({
            ok: true,
            status: 'ACCEPTED_BY_PROVIDER',
            templateType: requestedType,
            providerMessageId: result.messageId,
            message: `Accepted by Meta WhatsApp Cloud API (${requestedType}).`,
            disclaimer,
          });
        }
        if (result.kind === 'unavailable') {
          return res.status(503).json({
            ok: false,
            status: 'UNAVAILABLE',
            templateType: requestedType,
            error: result.reason,
            disclaimer,
          });
        }
        return res.status(502).json({
          ok: false,
          status: result.kind.toUpperCase(),
          templateType: requestedType,
          error: 'reason' in result ? result.reason : `Meta WhatsApp API returned ${result.kind}`,
          disclaimer,
        });
      } catch (err) {
        logServerError('platform.integrations_test_whatsapp_failed', err, {
          req,
          res,
          actorId: actor.id,
        });
        return res.status(500).json({ error: 'Test WhatsApp dispatch failed.' });
      }
    },

    retrySubscriptionNotification: async (req: AuthRequest, res: Response) => {
      const actor = req.user!;
      const outboxId = Number(req.params.outboxId);
      if (!Number.isSafeInteger(outboxId) || outboxId < 1) {
        return res.status(400).json({ error: 'Invalid subscription notification ID.' });
      }
      const now = new Date();
      try {
        const retryFn =
          deps.retrySubscriptionAlert ??
          (async ({ outboxId: targetId, actorUserId, actorName, now: at }) => {
            return db.transaction(async (tx) => {
              const [existing] = await tx
                .select({
                  id: schema.notificationOutbox.id,
                  organizationId: schema.notificationOutbox.organizationId,
                  status: schema.notificationOutbox.status,
                  notificationType: schema.notificationOutbox.notificationType,
                  channel: schema.notificationOutbox.channel,
                })
                .from(schema.notificationOutbox)
                .where(
                  and(
                    eq(schema.notificationOutbox.id, targetId),
                    eq(schema.notificationOutbox.notificationType, 'SUBSCRIPTION_ALERT'),
                    eq(schema.notificationOutbox.channel, 'WHATSAPP')
                  )
                )
                .for('update')
                .limit(1);
              if (!existing) return { kind: 'NOT_FOUND' as const };
              if (existing.status !== 'FAILED' && existing.status !== 'SKIPPED') {
                return { kind: 'NOT_RETRYABLE' as const, status: existing.status };
              }
              await tx
                .update(schema.notificationOutbox)
                .set({
                  status: 'PENDING',
                  attemptCount: 0,
                  nextAttemptAt: at,
                  lastError: null,
                  providerErrorCode: null,
                  updatedAt: at,
                })
                .where(eq(schema.notificationOutbox.id, existing.id));

              await recordAuditTx(tx, {
                organizationId: existing.organizationId,
                actorUserId,
                actorName,
                actorRole: 'ADMIN',
                action: 'SUBSCRIPTION_NOTIFICATION_RETRY_REQUESTED',
                entityType: 'NOTIFICATION_OUTBOX',
                entityId: existing.id,
                metadata: { priorStatus: existing.status },
              });
              return { kind: 'RETRIED' as const, status: 'PENDING' };
            });
          });

        const outcome = await retryFn({
          outboxId,
          actorUserId: actor.id,
          actorName: actor.name,
          now,
        });
        if (outcome.kind === 'NOT_FOUND') {
          return res.status(404).json({ error: 'Subscription WhatsApp notification not found.' });
        }
        if (outcome.kind === 'NOT_RETRYABLE') {
          return res.status(409).json({
            error: `Only FAILED or SKIPPED subscription notifications can be retried (current status: ${outcome.status}).`,
          });
        }

        const runOutbox = deps.processOutbox ?? processNotificationOutbox;
        const dispatchSummary = await runOutbox(undefined, now, 25).catch(() => null);
        return res.json({
          ok: true,
          outboxId,
          status: 'PENDING',
          dispatchSummary,
          message: 'Subscription WhatsApp notification re-queued for delivery via PGMantra platform WABA.',
        });
      } catch (err) {
        logServerError('platform.subscription_notification_retry_failed', err, {
          req,
          res,
          actorId: actor.id,
          context: { outboxId },
        });
        return res.status(500).json({ error: 'Subscription notification retry failed.' });
      }
    },
  };
}
