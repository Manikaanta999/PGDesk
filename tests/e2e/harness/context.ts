import '../helpers/safeEnv.ts';
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { AuthenticatedRole } from '../../../src/lib/authRoles.ts';
import { computeSessionCookiePolicy, isEmbeddedAuthRequest } from '../../../src/lib/authRoles.ts';
import { addDaysYmd, reconcileInvoiceWithPayments } from '../../../src/lib/billing.ts';
import { PLATFORM_ORG_SLUG } from '../../../src/lib/platformAuth.ts';
import {
  isSessionRecordActive,
  isTokenVersionCurrent,
  signSessionToken,
  verifySessionToken,
} from '../../../src/lib/security.ts';
import { sanitizeNotificationPrefs } from '../../../src/lib/studentPortalHelpers.ts';
import { resolveSubscriptionAccess } from '../../../src/lib/subscriptionPolicy.ts';
import { SESSION_COOKIE_NAME, type AuthRequest, type AuthUser } from '../../../src/middleware/auth.ts';
import { isLogbookAutomationActive } from '../../../src/server/logbookSetupPolicy.ts';
import {
  createReminderIdempotencyKey,
  getRentReminderKind,
  getRetrySchedule,
  isReminderConsentAllowed,
} from '../../../src/server/notificationPolicy.ts';
import type { FakeClock } from '../helpers/fakeClock.ts';
import {
  MockFirebaseAuthSpy,
  MockR2Server,
  MockRazorpaySpy,
  MockResendSpy,
  MockWhatsAppSpy,
} from './mockProviders.ts';
import type { InMemoryStore } from './store.ts';
import type {
  HarnessFlags,
  NotificationOutboxRecord,
  OutboxChannel,
  OutboxType,
  UserRecord,
} from './types.ts';

export interface HarnessSecrets {
  resendApiKey: string;
  resendFromEmail: string;
  resendFromName: string;
  resendWebhookSecret: string;
  whatsappAccessToken: string;
  whatsappPhoneNumberId: string;
  whatsappVerifyToken: string;
  whatsappAppSecret: string;
  whatsappApiVersion: string;
  razorpayKeyId: string;
  razorpayKeySecret: string;
  razorpayWebhookSecret: string;
  cronSecret: string;
}

export const DEFAULT_HARNESS_SECRETS: HarnessSecrets = {
  resendApiKey: 're_test_e2e_secret_key_999',
  resendFromEmail: 'noreply@pgmantra.test',
  resendFromName: 'PGMantra Test',
  resendWebhookSecret: 'e2e-resend-webhook-signature-fixture',
  whatsappAccessToken: 'EAAG_e2e_whatsapp_secret_token_999',
  whatsappPhoneNumberId: '100000000000001',
  whatsappVerifyToken: 'pgmantra-e2e-wa-verify-token',
  whatsappAppSecret: 'pgmantra-e2e-wa-app-secret',
  whatsappApiVersion: 'v21.0',
  razorpayKeyId: 'rzp_test_e2e_key_id',
  razorpayKeySecret: 'rzp_test_e2e_key_secret_999',
  razorpayWebhookSecret: 'rzp_test_e2e_webhook_secret_999',
  cronSecret: 'pgmantra-e2e-cron-secret-0123456789',
};

export function createDefaultFlags(): HarnessFlags {
  return {
    subscriptionsEnabled: false,
    emailVerificationEnabled: false,
    smsOtpEnabled: false,
    passwordResetEmailEnabled: false,
    demoModeEnabled: true,
    storageProvider: 'local_db',
    razorpayConfigured: false,
    resendConfigured: false,
    whatsappConfigured: false,
    isProductionEnv: false,
    f2MaxAttempts: 5,
    f2CooldownMs: 15 * 60 * 1000,
  };
}

export interface HarnessProviders {
  r2: MockR2Server;
  resend: MockResendSpy;
  whatsapp: MockWhatsAppSpy;
  razorpay: MockRazorpaySpy;
  firebase: MockFirebaseAuthSpy;
}

export class HarnessContext {
  readonly store: InMemoryStore;
  readonly clock: FakeClock;
  readonly flags: HarnessFlags;
  readonly providers: HarnessProviders;
  readonly secrets: HarnessSecrets;

  constructor(params: {
    store: InMemoryStore;
    clock: FakeClock;
    providers: HarnessProviders;
    flags?: Partial<HarnessFlags>;
    secrets?: Partial<HarnessSecrets>;
  }) {
    this.store = params.store;
    this.clock = params.clock;
    this.providers = params.providers;
    this.flags = { ...createDefaultFlags(), ...params.flags };
    this.secrets = { ...DEFAULT_HARNESS_SECRETS, ...params.secrets };
  }

  resetFlags(): void {
    Object.assign(this.flags, createDefaultFlags());
  }

  isDemoEnabled(): boolean {
    return !this.flags.isProductionEnv && this.flags.demoModeEnabled;
  }

  getAuthPolicy() {
    return {
      emailVerificationEnabled: this.flags.emailVerificationEnabled,
      smsOtpEnabled: this.flags.smsOtpEnabled,
      passwordResetEmailEnabled: this.flags.passwordResetEmailEnabled,
      forgotPasswordMessage: 'Password reset is unavailable during testing. Please contact the administrator.',
    };
  }

  getCookieOptions(req: Request) {
    const isHttps =
      req.secure || req.headers['x-forwarded-proto'] === 'https' || this.flags.isProductionEnv;
    const isEmbedded = isEmbeddedAuthRequest(
      req.headers as Record<string, string | string[] | undefined>,
      req.get('host') || ''
    );
    const policy = computeSessionCookiePolicy({
      isProduction: this.flags.isProductionEnv,
      isHttps: Boolean(isHttps),
      isEmbedded,
    });
    return {
      httpOnly: true,
      sameSite: policy.sameSite,
      secure: policy.secure,
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: '/',
      cookieOnly: policy.cookieOnly,
    };
  }

  issueUserSession(
    req: Request,
    res: Response,
    user: { id: number; organizationId: number; role: AuthenticatedRole; tokenVersion?: number },
    existingSessionId?: string,
    authMethod: 'SESSION' | 'GOOGLE' = 'SESSION'
  ): { token: string; cookieOnly: boolean; sessionId: string } {
    const now = this.clock.now();
    const sessionId = existingSessionId || crypto.randomUUID();
    const ua = String(req.headers['user-agent'] || 'Web Browser').slice(0, 220);
    const ip = String(req.headers['x-forwarded-for'] || req.ip || '').slice(0, 80);

    if (!existingSessionId) {
      this.store.userSessions.push({
        id: this.store.nextId('userSessions'),
        userId: user.id,
        sessionId,
        userAgent: ua,
        ipAddress: ip,
        createdAt: now,
        lastSeenAt: now,
        revokedAt: null,
      });
    } else {
      const existing = this.store.userSessions.find(
        (s) => s.userId === user.id && s.sessionId === sessionId
      );
      if (existing) {
        existing.lastSeenAt = now;
        existing.revokedAt = null;
      }
    }

    const token = signSessionToken({
      userId: user.id,
      organizationId: user.organizationId,
      role: user.role,
      tv: user.tokenVersion ?? 1,
      sid: sessionId,
      am: authMethod,
    });
    const opts = this.getCookieOptions(req);
    res.cookie(SESSION_COOKIE_NAME, token, {
      httpOnly: opts.httpOnly,
      sameSite: opts.sameSite,
      secure: opts.secure,
      maxAge: opts.maxAge,
      path: opts.path,
    });
    return { token, cookieOnly: opts.cookieOnly, sessionId };
  }

  loadAuthUserById(userId: number, expectedTokenVersion?: number): AuthUser | null {
    const u = this.store.users.find((row) => row.id === userId);
    if (!u || !u.isActive) return null;
    if (u.role !== 'OWNER' && u.role !== 'MANAGER' && u.role !== 'TENANT' && u.role !== 'ADMIN') return null;
    if (u.role === 'ADMIN') {
      const org = this.store.organizations.find((o) => o.id === u.organizationId);
      if (org?.slug !== PLATFORM_ORG_SLUG) return null;
    }
    if (this.flags.emailVerificationEnabled && u.role === 'TENANT' && u.emailVerified === false) {
      return null;
    }
    if (!isTokenVersionCurrent(expectedTokenVersion, u.tokenVersion ?? 1)) {
      return null;
    }
    return {
      id: u.id,
      organizationId: u.organizationId,
      name: u.name,
      email: u.email,
      phone: u.phone,
      photoUrl: u.photoUrl,
      role: u.role,
      assignedPropertyIds: Array.isArray(u.assignedPropertyIds) ? [...u.assignedPropertyIds] : [],
      tokenVersion: u.tokenVersion ?? 1,
    };
  }

  isSessionActive(userId: number, sessionId: string): boolean {
    const record = this.store.userSessions.find(
      (s) => s.userId === userId && s.sessionId === sessionId
    );
    return isSessionRecordActive(record);
  }

  resolveAuthUser(req: Request): {
    user: AuthUser;
    sessionId?: string;
    authMethod: 'SESSION' | 'GOOGLE';
  } | null {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const bearerToken = authHeader.slice(7).trim();
      if (bearerToken) {
        const hmacSession = verifySessionToken(bearerToken);
        if (hmacSession) {
          const user = this.loadAuthUserById(hmacSession.userId, hmacSession.tv);
          if (user && this.isSessionActive(user.id, hmacSession.sid)) {
            return {
              user,
              sessionId: hmacSession.sid,
              authMethod: hmacSession.am === 'GOOGLE' ? 'GOOGLE' : 'SESSION',
            };
          }
        }
      }
    }

    const cookieToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = verifySessionToken(cookieToken);
    if (session) {
      const user = this.loadAuthUserById(session.userId, session.tv);
      if (user && this.isSessionActive(user.id, session.sid)) {
        return {
          user,
          sessionId: session.sid,
          authMethod: session.am === 'GOOGLE' ? 'GOOGLE' : 'SESSION',
        };
      }
    }
    return null;
  }

  logAudit(params: {
    user?: { id?: number | null; organizationId: number; name: string; role: string } | null;
    organizationId?: number;
    actorUserId?: number | null;
    actorName?: string;
    actorRole?: string;
    action: string;
    entityType: string;
    entityId: string | number;
    metadata?: Record<string, unknown>;
  }): void {
    const organizationId = params.organizationId ?? params.user?.organizationId;
    if (!organizationId) return;
    this.store.auditLogs.push({
      id: this.store.nextId('auditLogs'),
      organizationId,
      actorUserId: params.actorUserId ?? params.user?.id ?? null,
      actorName: params.actorName ?? params.user?.name ?? 'System',
      actorRole: params.actorRole ?? params.user?.role ?? 'SYSTEM',
      action: params.action,
      entityType: params.entityType,
      entityId: String(params.entityId),
      metadata: params.metadata ?? {},
      createdAt: this.clock.now(),
    });
  }

  securityHeadersMiddleware = (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    const isHttps =
      req.secure || req.headers['x-forwarded-proto'] === 'https' || this.flags.isProductionEnv;
    if (isHttps) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };

  csrfOriginGuard = (req: Request, res: Response, next: NextFunction): void => {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      next();
      return;
    }
    if (req.path.startsWith('/api/webhooks/') || req.path.startsWith('/api/cron/')) {
      next();
      return;
    }

    const hasSessionCookie = Boolean(req.cookies?.[SESSION_COOKIE_NAME]);
    const hasBearer = Boolean(req.headers.authorization?.startsWith('Bearer '));
    if (!hasSessionCookie || hasBearer) {
      next();
      return;
    }

    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    const refererHeader = typeof req.headers.referer === 'string' ? req.headers.referer.trim() : '';
    const sourceUrl = originHeader || refererHeader;
    if (!sourceUrl) {
      res.status(403).json({
        code: 'CSRF_ORIGIN_MISSING',
        error: 'CSRF protection: missing Origin or Referer header on cookie-authenticated write.',
      });
      return;
    }

    const host = (req.get('host') || '').trim().toLowerCase();
    try {
      const parsed = new URL(sourceUrl);
      if (parsed.host.toLowerCase() !== host) {
        res.status(403).json({
          code: 'CSRF_ORIGIN_MISMATCH',
          error: 'CSRF protection: Origin header does not match server host.',
        });
        return;
      }
    } catch {
      res.status(403).json({
        code: 'CSRF_ORIGIN_INVALID',
        error: 'CSRF protection: malformed Origin header.',
      });
      return;
    }

    next();
  };

  requireAuth = (req: AuthRequest, res: Response, next: NextFunction): void => {
    const resolved = this.resolveAuthUser(req);
    if (!resolved) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (
      resolved.user.role === 'ADMIN' &&
      !req.baseUrl.startsWith('/api/platform') &&
      !req.baseUrl.startsWith('/api/account')
    ) {
      res.status(403).json({ error: 'Insufficient permissions for this action' });
      return;
    }

    const organizationPropertyIds =
      resolved.user.role === 'OWNER' || resolved.user.role === 'MANAGER'
        ? this.store.properties
            .filter((p) => p.organizationId === resolved.user.organizationId && p.deletedAt === null)
            .map((p) => p.id)
        : [];

    req.user = { ...resolved.user, organizationPropertyIds };
    req.sessionId = resolved.sessionId;
    req.authMethod = resolved.authMethod;
    next();
  };

  requireRole = (...allowedRoles: AuthenticatedRole[]) => {
    return (req: AuthRequest, res: Response, next: NextFunction): void => {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      if (!allowedRoles.includes(req.user.role)) {
        res.status(403).json({ error: 'Insufficient permissions for this action' });
        return;
      }
      next();
    };
  };

  requirePlatformAdmin = (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (req.user.role !== 'ADMIN') {
      res.status(403).json({ error: 'Insufficient permissions for this action' });
      return;
    }
    const org = this.store.organizations.find((o) => o.id === req.user!.organizationId);
    if (org?.slug !== PLATFORM_ORG_SLUG) {
      res.status(403).json({ error: 'Insufficient permissions for this action' });
      return;
    }
    next();
  };

  requireActiveSubscription = (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!this.flags.subscriptionsEnabled) {
      next();
      return;
    }
    if (!req.user || req.user.role === 'ADMIN') {
      next();
      return;
    }

    const org = this.store.organizations.find((o) => o.id === req.user!.organizationId);
    if (!org) {
      res.status(402).json({
        code: 'SUBSCRIPTION_REQUIRED',
        subscriptionStatus: 'EXPIRED',
        error: 'Organization subscription not found.',
      });
      return;
    }

    if (org.subscriptionStatus === 'SUSPENDED') {
      res.status(402).json({
        code: 'SUBSCRIPTION_REQUIRED',
        subscriptionStatus: 'SUSPENDED',
        error: 'Your organization subscription is suspended. Please contact support.',
      });
      return;
    }

    const now = this.clock.now();
    const access = resolveSubscriptionAccess(org, now);

    if (access.status === 'PAST_DUE') {
      const withinGrace = org.graceEndsAt !== null && org.graceEndsAt.getTime() > now.getTime();
      if (withinGrace) {
        next();
        return;
      }
      res.status(402).json({
        code: 'SUBSCRIPTION_REQUIRED',
        subscriptionStatus: 'PAST_DUE',
        error: 'Your subscription is past due and the grace period has expired.',
      });
      return;
    }

    if (!access.accessAllowed) {
      res.status(402).json({
        code: 'SUBSCRIPTION_REQUIRED',
        subscriptionStatus: access.status,
        error: `Active subscription required (current status: ${access.status}).`,
      });
      return;
    }

    next();
  };

  getClientIp(req: Request): string {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      return xff.split(',')[0]!.trim();
    }
    return req.ip || '127.0.0.1';
  }

  sanitizeUser(u: UserRecord) {
    return {
      id: u.id,
      organizationId: u.organizationId,
      name: u.name,
      email: u.email,
      phone: u.phone,
      photoUrl: u.photoUrl ?? null,
      role: u.role,
      assignedPropertyIds: Array.isArray(u.assignedPropertyIds) ? [...u.assignedPropertyIds] : [],
    };
  }

  enqueueNotification(params: {
    organizationId: number;
    propertyId?: number | null;
    tenantId?: number | null;
    invoiceId?: number | null;
    userId?: number | null;
    channel: OutboxChannel;
    notificationType: OutboxType;
    idempotencyKey: string;
    recipient?: string | null;
    payload: Record<string, unknown>;
    inAppTitle?: string;
    inAppBody?: string;
    linkUrl?: string | null;
  }): { outbox: NotificationOutboxRecord | null } {
    const now = this.clock.now();
    const outbox = this.store.insertOutboxIdempotent({
      organizationId: params.organizationId,
      propertyId: params.propertyId ?? null,
      tenantId: params.tenantId ?? null,
      invoiceId: params.invoiceId ?? null,
      channel: params.channel,
      notificationType: params.notificationType,
      idempotencyKey: params.idempotencyKey,
      recipient: params.recipient ?? null,
      payload: params.payload,
      payloadJson: params.payload,
      status: params.channel === 'IN_APP' ? 'SENT' : 'PENDING',
      attemptCount: params.channel === 'IN_APP' ? 1 : 0,
      nextAttemptAt: now,
      providerMessageId: null,
      sentAt: params.channel === 'IN_APP' ? now : null,
      deliveredAt: null,
      readAt: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    });

    if (outbox && params.channel === 'IN_APP' && params.userId) {
      this.store.inAppNotifications.push({
        id: this.store.nextId('inAppNotifications'),
        organizationId: params.organizationId,
        userId: params.userId,
        tenantId: params.tenantId ?? null,
        outboxId: outbox.id,
        type: params.notificationType,
        title: params.inAppTitle || params.notificationType,
        body: params.inAppBody || '',
        status: 'UNREAD',
        linkUrl: params.linkUrl ?? null,
        createdAt: now,
        readAt: null,
      });
    }

    return { outbox };
  }

  enqueueRentReminders(asOfDate: string): number {
    const activeProperties = this.store.properties.filter(
      (p) => p.deletedAt === null && isLogbookAutomationActive(p)
    );
    if (!activeProperties.length) return 0;

    const propertyById = new Map(activeProperties.map((p) => [p.id, p]));
    const candidateDueDates = new Set([addDaysYmd(asOfDate, 3), addDaysYmd(asOfDate, -1)]);
    const invoices = this.store.invoices.filter(
      (inv) =>
        propertyById.has(inv.propertyId) &&
        candidateDueDates.has(inv.dueDate) &&
        inv.source === 'NORMAL'
    );

    let inserted = 0;
    const now = this.clock.now();

    for (const invoice of invoices) {
      const property = propertyById.get(invoice.propertyId);
      const tenant = this.store.tenants.find(
        (t) => t.id === invoice.tenantId && t.deletedAt === null && t.organizationId === invoice.organizationId
      );
      if (!property?.logbookActivatedAt || !tenant || tenant.status === 'LEFT') continue;

      const approvedPayments = this.store.payments.filter(
        (p) =>
          p.invoiceId === invoice.id &&
          p.organizationId === invoice.organizationId &&
          p.approvalStatus === 'APPROVED'
      );
      const reconciled = reconcileInvoiceWithPayments(invoice, approvedPayments, asOfDate);
      const kind = getRentReminderKind({
        dueDate: invoice.dueDate,
        asOfDate,
        balanceDue: reconciled.balanceDue,
        invoiceCreatedAt: invoice.createdAt,
        activatedAt: property.logbookActivatedAt,
        automationActive: isLogbookAutomationActive(property),
      });
      if (!kind) continue;

      const tenantUser = tenant.userId
        ? this.store.users.find((u) => u.id === tenant.userId && u.organizationId === tenant.organizationId)
        : undefined;
      const rentRemindersEnabled = sanitizeNotificationPrefs(tenantUser?.notificationPrefs).rentReminders;

      for (const channel of ['EMAIL', 'WHATSAPP'] as const) {
        const allowed = isReminderConsentAllowed({
          channel,
          emailConsent: tenant.emailNotificationConsent,
          emailConsentAt: tenant.emailNotificationConsentAt,
          emailOptOutAt: tenant.emailNotificationOptOutAt,
          whatsappConsent: tenant.whatsappNotificationConsent,
          whatsappConsentAt: tenant.whatsappNotificationConsentAt,
          whatsappOptOutAt: tenant.whatsappNotificationOptOutAt,
          rentRemindersEnabled,
        });
        if (!allowed) continue;

        const res = this.enqueueNotification({
          organizationId: invoice.organizationId,
          propertyId: property.id,
          tenantId: tenant.id,
          invoiceId: invoice.id,
          channel,
          notificationType: 'RENT_REMINDER',
          idempotencyKey: createReminderIdempotencyKey(invoice.id, kind, channel),
          recipient: channel === 'EMAIL' ? tenant.email : tenant.phone,
          payload: {
            invoiceId: invoice.id,
            invoiceNumber: invoice.invoiceNumber,
            amountDue: reconciled.balanceDue,
            dueDate: invoice.dueDate,
            reminderKind: kind,
          },
        });
        if (res.outbox) inserted += 1;
      }

      if (tenant.userId && rentRemindersEnabled) {
        const inAppRes = this.enqueueNotification({
          organizationId: invoice.organizationId,
          propertyId: property.id,
          tenantId: tenant.id,
          invoiceId: invoice.id,
          userId: tenant.userId,
          channel: 'IN_APP',
          notificationType: 'RENT_REMINDER',
          idempotencyKey: `rent-reminder:${invoice.id}:${kind.toLowerCase()}:in_app`,
          payload: { invoiceId: invoice.id, reminderKind: kind, amountDue: reconciled.balanceDue },
          inAppTitle: kind === 'OVERDUE' ? 'Rent Payment Overdue' : 'Upcoming Rent Due',
          inAppBody: `Invoice ${invoice.invoiceNumber} has ₹${reconciled.balanceDue.toLocaleString('en-IN')} due on ${invoice.dueDate}.`,
          linkUrl: '/tenant',
        });
        if (inAppRes.outbox) inserted += 1;
      }
    }

    void now;
    return inserted;
  }

  async processNotificationOutbox(limit = 50): Promise<{
    processedCount: number;
    sentCount: number;
    deliveredCount: number;
    failedCount: number;
    skippedCount: number;
  }> {
    const now = this.clock.now();
    const candidates = this.store.notificationOutbox
      .filter(
        (n) =>
          (n.status === 'PENDING' || n.status === 'QUEUED') &&
          n.nextAttemptAt.getTime() <= now.getTime()
      )
      .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime() || a.id - b.id)
      .slice(0, Math.max(1, Math.min(100, limit)));

    let processedCount = 0;
    let sentCount = 0;
    let deliveredCount = 0;
    let failedCount = 0;
    let skippedCount = 0;

    for (const item of candidates) {
      processedCount += 1;
      item.status = 'PROCESSING';
      item.attemptCount += 1;
      item.updatedAt = now;

      const markSkipped = (reason: string) => {
        item.status = 'SKIPPED';
        item.lastError = reason;
        item.updatedAt = now;
        skippedCount += 1;
      };

      if (item.notificationType === 'RENT_REMINDER') {
        const property = item.propertyId
          ? this.store.properties.find(
              (p) => p.id === item.propertyId && p.organizationId === item.organizationId && p.deletedAt === null
            )
          : undefined;
        const invoice =
          item.invoiceId && item.tenantId
            ? this.store.invoices.find(
                (i) =>
                  i.id === item.invoiceId &&
                  i.organizationId === item.organizationId &&
                  i.tenantId === item.tenantId
              )
            : undefined;
        const tenant = item.tenantId
          ? this.store.tenants.find(
              (t) => t.id === item.tenantId && t.organizationId === item.organizationId && t.deletedAt === null
            )
          : undefined;

        if (
          !property ||
          !invoice ||
          !tenant ||
          tenant.status === 'LEFT' ||
          !isLogbookAutomationActive(property) ||
          !property.logbookActivatedAt ||
          invoice.createdAt.getTime() < property.logbookActivatedAt.getTime()
        ) {
          markSkipped('Activation or record eligibility changed before delivery.');
          continue;
        }

        const approvedPayments = this.store.payments.filter(
          (p) =>
            p.invoiceId === invoice.id &&
            p.organizationId === item.organizationId &&
            p.approvalStatus === 'APPROVED'
        );
        const reconciled = reconcileInvoiceWithPayments(invoice, approvedPayments, this.clock.utcYmd());
        const tenantUser = tenant.userId
          ? this.store.users.find((u) => u.id === tenant.userId && u.organizationId === tenant.organizationId)
          : undefined;

        if (item.channel !== 'EMAIL' && item.channel !== 'WHATSAPP') {
          markSkipped('Notification channel is not supported.');
          continue;
        }
        const optedIn = isReminderConsentAllowed({
          channel: item.channel,
          emailConsent: tenant.emailNotificationConsent,
          emailConsentAt: tenant.emailNotificationConsentAt,
          emailOptOutAt: tenant.emailNotificationOptOutAt,
          whatsappConsent: tenant.whatsappNotificationConsent,
          whatsappConsentAt: tenant.whatsappNotificationConsentAt,
          whatsappOptOutAt: tenant.whatsappNotificationOptOutAt,
          rentRemindersEnabled: sanitizeNotificationPrefs(tenantUser?.notificationPrefs).rentReminders,
        });
        if (!optedIn || reconciled.balanceDue <= 0) {
          markSkipped('Recipient opted out or invoice is no longer due.');
          continue;
        }
      }

      const recipient = item.recipient;
      if (!recipient) {
        markSkipped('No contact method available for channel.');
        continue;
      }

      try {
        if (item.channel === 'EMAIL') {
          if (!this.flags.resendConfigured) {
            throw new Error('Resend email provider is not configured.');
          }
          const subject = String(item.payload.subject || `PGMantra: ${item.notificationType}`);
          const html = String(item.payload.html || `<p>${String(item.payload.body || item.notificationType)}</p>`);
          const text = String(item.payload.text || item.payload.body || item.notificationType);
          const sent = await this.providers.resend.send({
            to: recipient,
            from: `${this.secrets.resendFromName} <${this.secrets.resendFromEmail}>`,
            subject,
            html,
            text,
            templateName: typeof item.payload.templateName === 'string' ? item.payload.templateName : item.notificationType,
            idempotencyKey: item.idempotencyKey,
            now,
          });
          item.providerMessageId = sent.messageId;
          item.status = 'SENT';
          item.sentAt = now;
          item.lastError = null;
          item.updatedAt = now;
          sentCount += 1;
        } else if (item.channel === 'WHATSAPP') {
          if (!this.flags.whatsappConfigured) {
            throw new Error('WhatsApp provider is not configured.');
          }
          const sent = await this.providers.whatsapp.send({
            to: recipient,
            type: 'template',
            templateName: String(item.payload.templateName || item.notificationType.toLowerCase()),
            variables: Array.isArray(item.payload.variables) ? item.payload.variables.map(String) : [],
            apiVersion: this.secrets.whatsappApiVersion,
            phoneNumberId: this.secrets.whatsappPhoneNumberId,
            now,
          });
          item.providerMessageId = sent.messageId;
          item.status = 'SENT';
          item.sentAt = now;
          item.lastError = null;
          item.updatedAt = now;
          sentCount += 1;
        } else {
          item.status = 'DELIVERED';
          item.deliveredAt = now;
          item.updatedAt = now;
          deliveredCount += 1;
        }
      } catch (err) {
        const retry = getRetrySchedule(item.attemptCount, now);
        item.status = retry.status;
        item.nextAttemptAt = retry.nextAttemptAt;
        item.lastError = err instanceof Error ? err.message : 'Provider delivery failed.';
        item.updatedAt = now;
        failedCount += 1;
      }
    }

    return { processedCount, sentCount, deliveredCount, failedCount, skippedCount };
  }
}
