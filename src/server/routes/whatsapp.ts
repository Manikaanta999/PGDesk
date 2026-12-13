import { type RequestHandler, Router } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import { AuthRequest, requireAuth, requireRole } from '../../middleware/auth.ts';
import { recordAuditTx } from '../audit.ts';
import { logServerError } from '../safeLogger.ts';
import { encryptToken, isWhatsAppTokenEncryptionConfigured } from '../utils/tokenCrypto.ts';
import {
  parseMetaGraphError,
  resolveMetaWhatsAppPlatformConfig,
  sendTemplateMessage,
  type OrganizationWhatsAppSenderRecord,
  type SendTemplateMessageParams,
  type SendTemplateMessageResult,
} from '../whatsappCloudApi.ts';

const embeddedSignupCallbackSchema = z.object({
  code: z.string().trim().min(1, 'Authorization code is required').max(4096),
  wabaId: z.string().trim().regex(/^\d{5,40}$/, 'Valid WhatsApp Business Account ID is required'),
  phoneNumberId: z.string().trim().regex(/^\d{5,40}$/, 'Valid WhatsApp Phone Number ID is required'),
  isCoexistence: z.boolean().optional().default(false),
});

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
  usePlatformFallback: z.boolean().optional(),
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
  upsertConnectedConfig: (input: {
    organizationId: number;
    wabaId: string;
    phoneNumberId: string;
    displayPhoneNumber: string;
    verifiedName: string | null;
    encryptedAccessToken: string;
    isCoexistence: boolean;
    qualityRating: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN';
    actorUserId: number;
    actorName: string;
    actorRole: string;
  }) => Promise<OrganizationWhatsAppSenderRecord>;
  disconnectOrganization: (input: {
    organizationId: number;
    actorUserId: number;
    actorName: string;
    actorRole: string;
  }) => Promise<boolean>;
}

export interface WhatsAppRouterDeps {
  authenticate?: RequestHandler;
  repository?: WhatsAppManagementRepository;
  fetchImplementation?: typeof fetch;
  sendTemplate?: (params: SendTemplateMessageParams) => Promise<SendTemplateMessageResult>;
  environment?: NodeJS.ProcessEnv;
}

function normalizeQualityRating(raw: unknown): 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN' {
  const upper = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (upper === 'GREEN' || upper === 'YELLOW' || upper === 'RED') return upper;
  return 'UNKNOWN';
}

const DEFAULT_PGMANTRA_TEMPLATES = [
  {
    name: 'pgmantra_rent_reminder',
    category: 'UTILITY',
    language: 'en',
    components: [
      {
        type: 'BODY',
        text: 'Hello, your rent invoice {{2}} for {{1}} of INR {{3}} is due on {{4}} ({{5}}). Please pay via UPI and upload payment reference in PGMantra.',
        example: {
          body_text: [['Sri Sai Hostel', 'INV-2026-001', '6500', '2026-12-05', 'upcoming']],
        },
      },
    ],
  },
  {
    name: 'pgmantra_payment_receipt',
    category: 'UTILITY',
    language: 'en',
    components: [
      {
        type: 'BODY',
        text: 'Payment confirmed at {{1}}: INR {{2}} received on {{3}}. Receipt number: {{4}}.',
        example: {
          body_text: [['Sri Sai Hostel', '6500', '2026-12-05', 'RCP-001']],
        },
      },
    ],
  },
  {
    name: 'pgmantra_complaint_update',
    category: 'UTILITY',
    language: 'en',
    components: [
      {
        type: 'BODY',
        text: 'Update from {{1}}: Your request "{{2}}" status is now {{3}}.',
        example: {
          body_text: [['Sri Sai Hostel', 'Room 101 Fan Repair', 'Resolved']],
        },
      },
    ],
  },
  {
    name: 'pgmantra_otp',
    category: 'AUTHENTICATION',
    language: 'en',
    components: [
      {
        type: 'BODY',
        add_security_recommendation: true,
      },
      {
        type: 'FOOTER',
        code_expiration_minutes: 10,
      },
      {
        type: 'BUTTONS',
        buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Copy Code' }],
      },
    ],
  },
] as const;

export function createDatabaseWhatsAppManagementRepository(): WhatsAppManagementRepository {
  return {
    getByOrganizationId: async (organizationId) => {
      const [row] = await db
        .select()
        .from(schema.organizationWhatsappConfigs)
        .where(eq(schema.organizationWhatsappConfigs.organizationId, organizationId))
        .limit(1);
      return row ?? null;
    },
    upsertConnectedConfig: async (input) => {
      return db.transaction(async (tx) => {
        const [phoneOwner] = await tx
          .select({ organizationId: schema.organizationWhatsappConfigs.organizationId })
          .from(schema.organizationWhatsappConfigs)
          .where(eq(schema.organizationWhatsappConfigs.phoneNumberId, input.phoneNumberId))
          .limit(1);
        if (phoneOwner && phoneOwner.organizationId !== input.organizationId) {
          throw new WhatsAppConfigConflictError();
        }

        const now = new Date();
        const [saved] = await tx
          .insert(schema.organizationWhatsappConfigs)
          .values({
            organizationId: input.organizationId,
            wabaId: input.wabaId,
            phoneNumberId: input.phoneNumberId,
            displayPhoneNumber: input.displayPhoneNumber,
            verifiedName: input.verifiedName,
            encryptedAccessToken: input.encryptedAccessToken,
            isCoexistence: input.isCoexistence,
            usePlatformFallback: true,
            status: 'CONNECTED',
            qualityRating: input.qualityRating,
            connectedAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: schema.organizationWhatsappConfigs.organizationId,
            set: {
              wabaId: input.wabaId,
              phoneNumberId: input.phoneNumberId,
              displayPhoneNumber: input.displayPhoneNumber,
              verifiedName: input.verifiedName,
              encryptedAccessToken: input.encryptedAccessToken,
              isCoexistence: input.isCoexistence,
              status: 'CONNECTED',
              qualityRating: input.qualityRating,
              connectedAt: now,
              updatedAt: now,
            },
          })
          .returning();

        await recordAuditTx(tx, {
          organizationId: input.organizationId,
          actorUserId: input.actorUserId,
          actorName: input.actorName,
          actorRole: input.actorRole,
          action: 'WHATSAPP_EMBEDDED_SIGNUP_CONNECTED',
          entityType: 'ORGANIZATION',
          entityId: input.organizationId,
          metadata: {
            wabaId: input.wabaId,
            phoneNumberId: input.phoneNumberId,
            isCoexistence: input.isCoexistence,
            qualityRating: input.qualityRating,
          },
        });

        return saved;
      });
    },
    disconnectOrganization: async (input) => {
      return db.transaction(async (tx) => {
        const deleted = await tx
          .delete(schema.organizationWhatsappConfigs)
          .where(eq(schema.organizationWhatsappConfigs.organizationId, input.organizationId))
          .returning({
            id: schema.organizationWhatsappConfigs.id,
            phoneNumberId: schema.organizationWhatsappConfigs.phoneNumberId,
          });

        if (deleted.length > 0) {
          await recordAuditTx(tx, {
            organizationId: input.organizationId,
            actorUserId: input.actorUserId,
            actorName: input.actorName,
            actorRole: input.actorRole,
            action: 'WHATSAPP_DISCONNECTED',
            entityType: 'ORGANIZATION',
            entityId: input.organizationId,
            metadata: {
              phoneNumberId: deleted[0]!.phoneNumberId,
            },
          });
        }
        return deleted.length > 0;
      });
    },
  };
}

async function fetchMetaGraphJson(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit
): Promise<{ ok: boolean; status: number; json: Record<string, unknown> | null; rawText: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    const rawText = await response.text().catch(() => '');
    let json: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(rawText);
      if (typeof parsed === 'object' && parsed !== null) {
        json = parsed as Record<string, unknown>;
      }
    } catch {
      json = null;
    }
    return { ok: response.ok, status: response.status, json, rawText };
  } finally {
    clearTimeout(timer);
  }
}

export function createWhatsAppRouter(deps: WhatsAppRouterDeps = {}): Router {
  const router = Router();
  const authenticate = deps.authenticate ?? requireAuth;
  const env = deps.environment ?? process.env;
  const fetchImpl = deps.fetchImplementation ?? fetch;
  const repository = deps.repository ?? createDatabaseWhatsAppManagementRepository();
  const sendTemplate =
    deps.sendTemplate ??
    ((params: SendTemplateMessageParams) =>
      sendTemplateMessage(params, { environment: env, fetchImplementation: fetchImpl }));

  router.get('/config', authenticate, async (_req: AuthRequest, res) => {
    const platform = resolveMetaWhatsAppPlatformConfig(env);
    const appId = env.VITE_META_APP_ID?.trim() || platform.appId;
    const embeddedSignupConfigId =
      env.VITE_META_EMBEDDED_SIGNUP_CONFIG_ID?.trim() || platform.embeddedSignupConfigId;

    return res.json({
      appId,
      embeddedSignupConfigId,
      graphApiVersion: platform.graphApiVersion,
      embeddedSignupConfigured: Boolean(appId && embeddedSignupConfigId),
      platformFallbackAvailable: platform.platformFallbackAvailable,
    });
  });

  router.get('/status', authenticate, requireRole('OWNER'), async (req: AuthRequest, res) => {
    try {
      const orgId = req.user!.organizationId;
      const platform = resolveMetaWhatsAppPlatformConfig(env);
      const row = await repository.getByOrganizationId(orgId);
      if (!row) {
        return res.json({
          connected: false,
          displayPhoneNumber: null,
          verifiedName: null,
          wabaId: null,
          phoneNumberId: null,
          isCoexistence: false,
          usePlatformFallback: true,
          qualityRating: 'UNKNOWN',
          status: 'DISCONNECTED',
          connectedAt: null,
          updatedAt: null,
          platformFallbackAvailable: platform.platformFallbackAvailable,
        });
      }

      return res.json({
        connected: row.status === 'CONNECTED',
        displayPhoneNumber: row.displayPhoneNumber,
        verifiedName: row.verifiedName,
        wabaId: row.wabaId,
        phoneNumberId: row.phoneNumberId,
        isCoexistence: row.isCoexistence,
        usePlatformFallback: row.usePlatformFallback,
        qualityRating: row.qualityRating,
        status: row.status,
        connectedAt: 'connectedAt' in row ? row.connectedAt : null,
        updatedAt: 'updatedAt' in row ? row.updatedAt : null,
        platformFallbackAvailable: platform.platformFallbackAvailable,
      });
    } catch (err) {
      logServerError('whatsapp.status_failed', err, {
        req,
        res,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Unable to load WhatsApp integration status.' });
    }
  });

  router.post(
    '/embedded-signup/callback',
    authenticate,
    requireRole('OWNER'),
    async (req: AuthRequest, res) => {
      const parsed = embeddedSignupCallbackSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid Embedded Signup payload.' });
      }

      const platform = resolveMetaWhatsAppPlatformConfig(env);
      if (!platform.appId || !platform.appSecret || !isWhatsAppTokenEncryptionConfigured(env)) {
        return res.status(503).json({
          error:
            'WhatsApp Embedded Signup server credentials or token encryption key are not configured.',
        });
      }

      const { code, wabaId, phoneNumberId } = parsed.data;
      let isCoexistence = parsed.data.isCoexistence;
      const version = platform.graphApiVersion;
      const orgId = req.user!.organizationId;

      try {
        // 1. Exchange authorization code for access token
        const oauthParams = new URLSearchParams({
          client_id: platform.appId,
          client_secret: platform.appSecret,
          code,
        });
        const oauthRes = await fetchMetaGraphJson(
          fetchImpl,
          `https://graph.facebook.com/${version}/oauth/access_token?${oauthParams.toString()}`,
          { method: 'GET' }
        );
        const accessToken =
          oauthRes.json && typeof oauthRes.json.access_token === 'string'
            ? oauthRes.json.access_token.trim()
            : '';

        if (!oauthRes.ok || !accessToken) {
          const metaErr = parseMetaGraphError(oauthRes.rawText);
          return res.status(502).json({
            error: metaErr.errorMessage || 'Meta OAuth token exchange failed.',
            errorCode: metaErr.errorCode ?? null,
          });
        }

        // 2. Subscribe app to organization's WABA webhooks
        const subRes = await fetchMetaGraphJson(
          fetchImpl,
          `https://graph.facebook.com/${version}/${wabaId}/subscribed_apps`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
          }
        );
        if (!subRes.ok) {
          const metaErr = parseMetaGraphError(subRes.rawText);
          return res.status(502).json({
            error: metaErr.errorMessage || 'Could not subscribe PGMantra app to WhatsApp Business Account.',
            errorCode: metaErr.errorCode ?? null,
          });
        }

        // 3. Fetch phone number metadata (display number, verified name, quality, coexistence platform_type)
        const metaRes = await fetchMetaGraphJson(
          fetchImpl,
          `https://graph.facebook.com/${version}/${phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,platform_type`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${accessToken}` },
          }
        );
        if (!metaRes.ok || !metaRes.json) {
          const metaErr = parseMetaGraphError(metaRes.rawText);
          return res.status(502).json({
            error: metaErr.errorMessage || 'Could not retrieve WhatsApp phone number details from Meta.',
            errorCode: metaErr.errorCode ?? null,
          });
        }

        const displayPhoneNumber =
          typeof metaRes.json.display_phone_number === 'string'
            ? metaRes.json.display_phone_number.trim()
            : '';
        const verifiedName =
          typeof metaRes.json.verified_name === 'string' && metaRes.json.verified_name.trim()
            ? metaRes.json.verified_name.trim()
            : null;
        const qualityRating = normalizeQualityRating(metaRes.json.quality_rating);
        const platformType =
          typeof metaRes.json.platform_type === 'string'
            ? metaRes.json.platform_type.trim().toUpperCase()
            : '';

        if (platformType === 'WHATSAPP_BUSINESS_APP') {
          isCoexistence = true;
        }

        // 4. Register Cloud API phone number ONLY when not in Coexistence mode
        if (!isCoexistence && platformType !== 'CLOUD_API') {
          const regRes = await fetchMetaGraphJson(
            fetchImpl,
            `https://graph.facebook.com/${version}/${phoneNumberId}/register`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ messaging_product: 'whatsapp', pin: '123456' }),
            }
          );
          if (!regRes.ok) {
            const rawLower = regRes.rawText.toLowerCase();
            if (!rawLower.includes('already registered')) {
              const metaErr = parseMetaGraphError(regRes.rawText);
              return res.status(502).json({
                error: metaErr.errorMessage || 'Cloud API phone number registration failed.',
                errorCode: metaErr.errorCode ?? null,
              });
            }
          }
        }

        // 5. Encrypt token and persist configuration scoped to this organization
        const encryptedAccessToken = encryptToken(accessToken, env);
        const saved = await repository.upsertConnectedConfig({
          organizationId: orgId,
          wabaId,
          phoneNumberId,
          displayPhoneNumber,
          verifiedName,
          encryptedAccessToken,
          isCoexistence,
          qualityRating,
          actorUserId: req.user!.id,
          actorName: req.user!.name,
          actorRole: req.user!.role,
        });

        // 6. Best-effort asynchronous creation of standard PGMantra templates (never blocks connection)
        void Promise.allSettled(
          DEFAULT_PGMANTRA_TEMPLATES.map((tpl) =>
            fetchMetaGraphJson(
              fetchImpl,
              `https://graph.facebook.com/${version}/${wabaId}/message_templates`,
              {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${accessToken}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify(tpl),
              }
            )
          )
        ).catch(() => {});

        return res.status(200).json({
          connected: true,
          wabaId: saved.wabaId,
          phoneNumberId: saved.phoneNumberId,
          displayPhoneNumber: saved.displayPhoneNumber,
          verifiedName: saved.verifiedName,
          isCoexistence: saved.isCoexistence,
          qualityRating: saved.qualityRating,
          status: saved.status,
          platformFallbackAvailable: platform.platformFallbackAvailable,
        });
      } catch (err) {
        if (err instanceof WhatsAppConfigConflictError) {
          return res.status(err.status).json({ error: err.message });
        }
        logServerError('whatsapp.embedded_signup_callback_failed', err, {
          req,
          res,
          organizationId: orgId,
        });
        return res.status(500).json({ error: 'Unable to complete WhatsApp Embedded Signup.' });
      }
    }
  );

  router.post('/disconnect', authenticate, requireRole('OWNER'), async (req: AuthRequest, res) => {
    try {
      const disconnected = await repository.disconnectOrganization({
        organizationId: req.user!.organizationId,
        actorUserId: req.user!.id,
        actorName: req.user!.name,
        actorRole: req.user!.role,
      });
      return res.json({ ok: true, disconnected });
    } catch (err) {
      logServerError('whatsapp.disconnect_failed', err, {
        req,
        res,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to disconnect WhatsApp integration.' });
    }
  });

  router.post('/test-message', authenticate, requireRole('OWNER'), async (req: AuthRequest, res) => {
    const parsed = testMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid test message request.' });
    }

    try {
      const result = await sendTemplate({
        organizationId: req.user!.organizationId,
        to: parsed.data.to,
        templateName: parsed.data.templateName,
        languageCode: parsed.data.languageCode,
        allowPlatformFallback: parsed.data.usePlatformFallback ?? true,
        forcePlatformFallback: parsed.data.usePlatformFallback === true,
      });

      if (result.skipped) {
        return res.status(409).json({
          ok: false,
          skipped: true,
          reason: result.reason,
          error: result.errorMessage || 'Connect WhatsApp Business or enable platform fallback first.',
        });
      }

      if (!result.ok) {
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
