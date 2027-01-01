import { type Request, type RequestHandler, type Response, Router } from 'express';
import { and, count, desc, eq, gte, inArray, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import { normalizePhone10 } from '../../lib/authRoles.ts';
import {
  getAuthTestingPolicy,
  isEmailVerificationEnabled,
  isSmsOtpEnabled,
  shouldRequireCurrentPasswordOnUpdate,
} from '../../lib/authPolicy.ts';
import { computeNextOtpFailure, DEFAULT_MAX_OTP_ATTEMPTS, evaluateAccountLockout } from '../../lib/otpPolicy.ts';
import {
  ACCOUNT_DELETE_OTP_PURPOSE,
  checkRateLimit,
  EMAIL_CHANGE_OTP_PURPOSE,
  generateSixDigitOtp,
  getResetOtpHmacKeyring,
  hashAccountOtp,
  hashPassword,
  PHONE_CHANGE_OTP_PURPOSE,
  type ResetOtpHmacKeyring,
  verifyAccountOtp,
  verifyPassword,
} from '../../lib/security.ts';
import { sanitizeNotificationPrefs } from '../../lib/studentPortalHelpers.ts';
import {
  changePasswordSchema,
  confirmCodeSchema,
  confirmDeleteAccountOtpSchema,
  linkGoogleAccountSchema,
  requestDeleteAccountOtpSchema,
  requestEmailChangeSchema,
  requestPhoneChangeSchema,
  setOrResetPasswordSchema,
  updateAccountProfileSchema,
  updateNotificationPrefsSchema,
  updateRentReminderConsentSchema,
} from '../../lib/validation.ts';
import { adminAuth, revokeFirebaseRefreshTokens } from '../../lib/firebase-admin.ts';
import {
  AuthRequest,
  getCookieOptions,
  issueUserSession,
  requireAuth,
  SESSION_COOKIE_NAME,
} from '../../middleware/auth.ts';
import { logAudit, recordAuditTx } from '../audit.ts';
import { isEmailDeliveryConfigured, sendTransactionalEmail } from '../mailer.ts';
import { emailTemplates } from '../emailTemplates.ts';
import { validateEmailForAccountFlow } from '../emailValidation.ts';
import { enqueueOutboxNotificationSafe, formatIstTimestamp } from '../transactionalOutbox.ts';
import { logServerError } from '../safeLogger.ts';
import { activateOwnerTrialIfEligibleTx, createDbSubscriptionTx } from '../subscriptions.ts';
import { countOrgWhatsAppMonthlyUsage } from '../notificationCommerce.ts';
import { estimateNotificationCampaign, getCandidatePricingCategories, isChargeableHostelCategory, resolveNotificationPricing, subscriptionAllowsPaidNotificationCharge, type NotificationPricingCandidate } from '../notificationCommercePolicy.ts';
import { isEmailChannelAllowedForCategory } from '../notificationPolicy.ts';
import { buildFreeMessagesStatus, calculateWhatsAppBillingBreakdown, getMonthlyQuotaWindow, META_WHATSAPP_ALLOWANCE_FACT, RESEND_FREE_TIER_LIMITS, resolveWhatsAppBillingConfig, resolveWhatsAppSendingRoute } from '../whatsappBillingConfig.ts';
import { createDbOtpGuardStore, formatLockoutResponse, type OtpGuardStore } from '../otpGuard.ts';
import {
  canAttachUploadedFileReference,
  isUploadedFileReference,
  parseUploadedFileId,
} from './authorization.ts';

export interface AccountRouterDeps {
  otpGuard?: OtpGuardStore;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
  authMiddleware?: RequestHandler;
  sendEmail?: typeof sendTransactionalEmail;
  isEmailConfigured?: (env?: NodeJS.ProcessEnv) => boolean;
  sendSmsOtp?: (params: { phone: string; code: string }) => Promise<{ sent: boolean }>;
  revokeFirebaseTokens?: typeof revokeFirebaseRefreshTokens;
  revokeAllUserSessions?: (userId: number, now: Date) => Promise<void>;
  issueSession?: typeof issueUserSession;
  checkEmailConflict?: (email: string, excludeUserId: number) => Promise<boolean>;
  syncTenantContact?: (params: { userId: number; email?: string; phone?: string; now: Date }) => Promise<void>;
  verifyUploadedFile?: (fileId: number, user: NonNullable<AuthRequest['user']>) => Promise<boolean>;
  recordAudit?: typeof logAudit;
  database?: typeof db;
  validateEmail?: typeof validateEmailForAccountFlow;
  enqueueSecurityNotification?: typeof enqueueOutboxNotificationSafe;
  verifyFirebaseToken?: (
    idToken: string
  ) => Promise<{ uid: string; email?: string; email_verified?: boolean }>;
}

const SECURITY_LOG_ACTIONS = [
  'PASSWORD_SET',
  'PASSWORD_CHANGED',
  'PASSWORD_RESET',
  'ADMIN_PASSWORD_RESET',
  'EMAIL_CHANGED',
  'PHONE_CHANGED',
  'GOOGLE_ACCOUNT_LINKED',
  'OTHER_SESSIONS_REVOKED',
  'ALL_SESSIONS_REVOKED',
  'ACCOUNT_PROFILE_UPDATED',
  'OWNER_REGISTERED',
  'TENANT_OTP_VERIFIED',
  'NOTIFICATION_PREFS_UPDATED',
  'RENT_REMINDER_CONSENT_UPDATED',
  'STUDENT_MOVE_OUT_REQUESTED',
  'ACCOUNT_DELETE_OTP_REQUESTED',
  'ACCOUNT_DELETED',
];

export function createAccountRouter(deps: AccountRouterDeps = {}) {
  const router = Router();
  const database = deps.database ?? db;
  const otpGuard = deps.otpGuard ?? createDbOtpGuardStore();
  const getNow = deps.now ?? (() => new Date());
  const getEnv = () => deps.env ?? process.env;
  const authMiddleware = deps.authMiddleware ?? requireAuth;
  const sendEmail = deps.sendEmail ?? sendTransactionalEmail;
  const checkEmailConfigured = deps.isEmailConfigured ?? isEmailDeliveryConfigured;
  const revokeFirebaseTokens = deps.revokeFirebaseTokens ?? revokeFirebaseRefreshTokens;
  const revokeAllUserSessions =
    deps.revokeAllUserSessions ??
    (async (userId: number, now: Date) => {
      await db
        .update(schema.userSessions)
        .set({ revokedAt: now })
        .where(and(eq(schema.userSessions.userId, userId), isNull(schema.userSessions.revokedAt)));
    });
  const issueSession = deps.issueSession ?? issueUserSession;
  const checkEmailConflict =
    deps.checkEmailConflict ??
    (async (email: string, excludeUserId: number) => {
      const [conflict] = await db
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(and(eq(schema.users.email, email), ne(schema.users.id, excludeUserId)))
        .limit(1);
      return Boolean(conflict);
    });
  const syncTenantContact =
    deps.syncTenantContact ??
    (async ({ userId, email, phone, now }) => {
      await db
        .update(schema.tenants)
        .set({
          ...(email !== undefined ? { email } : {}),
          ...(phone !== undefined ? { phone } : {}),
          updatedAt: now,
        })
        .where(and(eq(schema.tenants.userId, userId), isNull(schema.tenants.deletedAt)));
    });
  const verifyUploadedFile =
    deps.verifyUploadedFile ??
    (async (fileId: number, user: NonNullable<AuthRequest['user']>) => {
      const [file] = await db
        .select({
          organizationId: schema.uploadedFiles.organizationId,
          ownerUserId: schema.uploadedFiles.ownerUserId,
          isPrivate: schema.uploadedFiles.isPrivate,
          status: schema.uploadedFiles.status,
          tenantId: schema.uploadedFiles.tenantId,
        })
        .from(schema.uploadedFiles)
        .where(eq(schema.uploadedFiles.id, fileId))
        .limit(1);
      return Boolean(file && canAttachUploadedFileReference(user, file));
    });
  const recordAudit = deps.recordAudit ?? logAudit;
  const validateEmail = deps.validateEmail ?? validateEmailForAccountFlow;
  const enqueueSecurityNotification =
    deps.enqueueSecurityNotification ??
    (deps.otpGuard ? async () => null : enqueueOutboxNotificationSafe);

  const clearSessionCookie = (req: Request, res: Response) => {
    const opts = getCookieOptions(req);
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: opts.httpOnly,
      sameSite: opts.sameSite,
      secure: opts.secure,
      path: '/',
    });
  };

  router.get('/', authMiddleware, async (req: AuthRequest, res) => {
    try {
      const authUser = req.user!;
      const [dbUser] = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, authUser.id))
        .limit(1);

      if (!dbUser) {
        return res.status(404).json({ error: 'Account not found' });
      }

      const [sessions, securityLogs, reminderConsentRows] = await Promise.all([
        db
          .select()
          .from(schema.userSessions)
          .where(and(eq(schema.userSessions.userId, dbUser.id), isNull(schema.userSessions.revokedAt)))
          .orderBy(desc(schema.userSessions.lastSeenAt))
          .limit(15),
        db
          .select()
          .from(schema.auditLogs)
          .where(
            and(
              eq(schema.auditLogs.organizationId, dbUser.organizationId),
              inArray(schema.auditLogs.action, SECURITY_LOG_ACTIONS),
              or(
                eq(schema.auditLogs.actorUserId, dbUser.id),
                and(eq(schema.auditLogs.entityType, 'USER'), eq(schema.auditLogs.entityId, String(dbUser.id)))
              )
            )
          )
          .orderBy(desc(schema.auditLogs.createdAt))
          .limit(15),
        dbUser.role === 'TENANT'
          ? db
              .select({
                email: schema.tenants.emailNotificationConsent,
                whatsapp: schema.tenants.whatsappNotificationConsent,
              })
              .from(schema.tenants)
              .where(
                and(
                  eq(schema.tenants.userId, dbUser.id),
                  eq(schema.tenants.organizationId, dbUser.organizationId),
                  inArray(schema.tenants.status, ['ACTIVE', 'NOTICE']),
                  isNull(schema.tenants.deletedAt)
                )
              )
              .orderBy(desc(schema.tenants.updatedAt))
              .limit(1)
          : Promise.resolve([]),
      ]);

      return res.json({
        profile: {
          id: dbUser.id,
          name: dbUser.name,
          email: dbUser.email,
          phone: dbUser.phone || '',
          photoUrl: dbUser.photoUrl || null,
          role: dbUser.role,
          emailVerified: dbUser.emailVerified,
          phoneVerified: Boolean(dbUser.phoneVerified),
          lastLoginAt: dbUser.lastLoginAt,
          notificationPrefs: sanitizeNotificationPrefs(dbUser.notificationPrefs),
          rentReminderConsent:
            reminderConsentRows.length > 0
              ? reminderConsentRows[0]
              : { email: false, whatsapp: false },
          pendingEmail: dbUser.pendingEmail || null,
          pendingPhone: dbUser.pendingPhone || null,
          hasPassword: Boolean(dbUser.passwordHash),
          hasGoogleAuth: Boolean(dbUser.uid),
          signedInWithGoogle: req.authMethod === 'GOOGLE',
          canResetWithoutCurrentPassword: !shouldRequireCurrentPasswordOnUpdate({
            hasPassword: Boolean(dbUser.passwordHash),
            authMethod: req.authMethod,
          }),
        },
        authPolicy: getAuthTestingPolicy(getEnv()),
        sessions: sessions.map((s) => ({
          id: s.id,
          sessionId: s.sessionId,
          userAgent: s.userAgent,
          ipAddress: s.ipAddress,
          createdAt: s.createdAt,
          lastSeenAt: s.lastSeenAt,
          isCurrent: Boolean(req.sessionId && s.sessionId === req.sessionId),
        })),
        securityLogs: securityLogs.map((l) => ({
          id: l.id,
          action: l.action,
          entityType: l.entityType,
          createdAt: l.createdAt,
        })),
      });
    } catch (err) {
      logServerError('account.get_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to load account settings' });
    }
  });

  router.patch('/profile', authMiddleware, async (req: AuthRequest, res) => {
    try {
      const authUser = req.user!;
      const parsed = updateAccountProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile data' });
      }

      let photoFileId: number | null = null;
      if (isUploadedFileReference(parsed.data.photoUrl)) {
        photoFileId = parseUploadedFileId(parsed.data.photoUrl);
        if (photoFileId === null) {
          return res.status(400).json({ error: 'Invalid profile photo file URL' });
        }
        if (deps.verifyUploadedFile) {
          const allowed = await verifyUploadedFile(photoFileId, authUser);
          if (!allowed) {
            return res.status(403).json({ error: 'You can only assign your own ready uploaded profile photos' });
          }
        }
      }

      const txResult = await database.transaction(async (tx) => {
        if (photoFileId !== null && !deps.verifyUploadedFile) {
          const [photoFile] = await tx
            .select()
            .from(schema.uploadedFiles)
            .where(eq(schema.uploadedFiles.id, photoFileId))
            .for('update')
            .limit(1);
          if (!photoFile || !canAttachUploadedFileReference(authUser, photoFile)) {
            return { denied: true as const };
          }
        }

        const [updated] = await tx
          .update(schema.users)
          .set({
            name: parsed.data.name,
            ...(parsed.data.photoUrl !== undefined ? { photoUrl: parsed.data.photoUrl || null } : {}),
            updatedAt: getNow(),
          })
          .where(eq(schema.users.id, authUser.id))
          .returning();

        if (!updated) {
          return { notFound: true as const };
        }

        if (authUser.role === 'TENANT') {
          await tx
            .update(schema.tenants)
            .set({
              name: parsed.data.name,
              ...(parsed.data.photoUrl !== undefined ? { photoUrl: parsed.data.photoUrl || null } : {}),
              updatedAt: getNow(),
            })
            .where(and(eq(schema.tenants.userId, authUser.id), isNull(schema.tenants.deletedAt)));
        }

        if (deps.recordAudit) {
          await recordAudit({
            user: authUser,
            action: 'ACCOUNT_PROFILE_UPDATED',
            entityType: 'USER',
            entityId: authUser.id,
          });
        } else {
          await recordAuditTx(tx, {
            organizationId: authUser.organizationId,
            actorUserId: authUser.id,
            actorName: authUser.name,
            actorRole: authUser.role,
            action: 'ACCOUNT_PROFILE_UPDATED',
            entityType: 'USER',
            entityId: authUser.id,
          });
        }

        return { updated };
      });

      if ('denied' in txResult && txResult.denied) {
        return res.status(403).json({ error: 'You can only assign your own ready uploaded profile photos' });
      }
      if ('notFound' in txResult && txResult.notFound) {
        return res.status(404).json({ error: 'Account not found' });
      }
      const { updated } = txResult;

      return res.json({
        profile: {
          id: updated.id,
          name: updated.name,
          email: updated.email,
          phone: updated.phone || '',
          photoUrl: updated.photoUrl || null,
          role: updated.role,
        },
      });
    } catch (err) {
      logServerError('account.profile_update_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to update personal profile' });
    }
  });

  router.post('/change-password', authMiddleware, async (req: AuthRequest, res) => {
    try {
      const authUser = req.user!;
      if (!(await checkRateLimit(`chg-pwd:${authUser.id}`, 10, 15 * 60 * 1000))) {
        return res.status(429).json({ error: 'Too many password change attempts. Please wait a few minutes.' });
      }

      const [dbUser] = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, authUser.id))
        .limit(1);

      if (!dbUser) {
        return res.status(404).json({ error: 'Account not found' });
      }

      const requireCurrentPassword = shouldRequireCurrentPasswordOnUpdate({
        hasPassword: Boolean(dbUser.passwordHash),
        authMethod: req.authMethod,
      });
      const parsed = requireCurrentPassword
        ? changePasswordSchema.safeParse(req.body)
        : setOrResetPasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password input' });
      }

      if (requireCurrentPassword) {
        if (!dbUser.passwordHash || !verifyPassword(parsed.data.currentPassword || '', dbUser.passwordHash)) {
          return res.status(400).json({ error: 'Current password is incorrect' });
        }
      }

      const hadPassword = Boolean(dbUser.passwordHash);
      if (dbUser.uid) {
        const firebaseRevocation = await revokeFirebaseTokens(dbUser.uid);
        if (!firebaseRevocation.ok) {
          return res.status(503).json({
            code: 'FIREBASE_REVOCATION_FAILED',
            error: 'Could not revoke Firebase credentials. The password was not changed.',
          });
        }
      }

      const nextVersion = (dbUser.tokenVersion ?? 1) + 1;
      const [updatedUser] = await db
        .update(schema.users)
        .set({
          passwordHash: hashPassword(parsed.data.newPassword),
          emailVerified: true,
          resetTokenHash: null,
          resetTokenExpiresAt: null,
          tokenVersion: nextVersion,
          updatedAt: getNow(),
        })
        .where(eq(schema.users.id, dbUser.id))
        .returning();

      // Revoke all other active sessions while keeping the current session signed in
      if (req.sessionId) {
        await db
          .update(schema.userSessions)
          .set({ revokedAt: getNow() })
          .where(
            and(
              eq(schema.userSessions.userId, dbUser.id),
              ne(schema.userSessions.sessionId, req.sessionId),
              isNull(schema.userSessions.revokedAt)
            )
          );
      } else {
        await revokeAllUserSessions(dbUser.id, getNow());
      }

      const sessionResult = await issueSession(
        req,
        res,
        {
          id: updatedUser.id,
          organizationId: updatedUser.organizationId,
          role: authUser.role,
          tokenVersion: updatedUser.tokenVersion ?? 1,
        },
        req.sessionId,
        req.authMethod
      );

      await recordAudit({
        user: authUser,
        action: !hadPassword ? 'PASSWORD_SET' : req.authMethod === 'GOOGLE' ? 'PASSWORD_RESET' : 'PASSWORD_CHANGED',
        entityType: 'USER',
        entityId: dbUser.id,
      });

      if (updatedUser.email) {
        await enqueueSecurityNotification({
          organizationId: updatedUser.organizationId,
          userId: updatedUser.id,
          channel: 'EMAIL',
          notificationType: 'PASSWORD_RESET',
          idempotencyKey: `pwd-change-alert:${updatedUser.id}:${updatedUser.tokenVersion ?? 1}`,
          payloadJson: {
            recipient: updatedUser.email,
            recipientName: updatedUser.name,
            changedAt: formatIstTimestamp(getNow()),
            actionLabelText: !hadPassword
              ? 'An account password was created'
              : 'Your PGMantra password was changed',
          },
          now: getNow(),
        });
      }

      return res.json({
        ok: true,
        message: !hadPassword
          ? 'Account password created. You can now sign in with Google or your password.'
          : 'Password updated and other devices have been logged out.',
        token: sessionResult.cookieOnly ? undefined : sessionResult.token,
        cookieOnly: sessionResult.cookieOnly,
      });
    } catch (err) {
      logServerError('account.change_password_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to change password' });
    }
  });

  router.post('/email-change/request', authMiddleware, async (req: AuthRequest, res) => {
    try {
      const authUser = req.user!;
      if (!(await otpGuard.checkRateLimit(`chg-email:${authUser.id}`, 8, 15 * 60 * 1000))) {
        res.setHeader('Retry-After', '900');
        return res.status(429).json({
          code: 'RATE_LIMITED',
          error: 'Too many email change requests. Try again shortly.',
          retryAfterSeconds: 900,
        });
      }

      const parsed = requestEmailChangeSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid email request' });
      }

      const env = getEnv();
      const emailCheck = await validateEmail(parsed.data.newEmail, { env });
      if (!emailCheck.ok) {
        return res.status(400).json({ code: emailCheck.code, error: emailCheck.error });
      }
      const nextEmail = emailCheck.normalizedEmail;
      const emailVerificationEnabled = isEmailVerificationEnabled(env);
      let otpKeyring: ResetOtpHmacKeyring | undefined;
      if (emailVerificationEnabled) {
        try {
          otpKeyring = getResetOtpHmacKeyring(env);
        } catch (err) {
          logServerError('account.email_change_otp_config_invalid', err, {
            req,
            res,
            actorId: authUser.id,
            organizationId: authUser.organizationId,
          });
          return res.status(503).json({ error: 'Email verification is temporarily unavailable. Please contact support.' });
        }
        if (!deps.sendEmail && !checkEmailConfigured(env)) {
          return res.status(503).json({ error: 'Verification email delivery is unavailable. Please contact support.' });
        }
      }
      const currentNow = getNow();
      const conflictExists = await checkEmailConflict(nextEmail, authUser.id);

      const outcome = await otpGuard.withLockedUser({ kind: 'id', userId: authUser.id }, async (dbUser, updateUser) => {
        if (!dbUser) return { kind: 'NOT_FOUND' as const };

        if (dbUser.passwordHash && !verifyPassword(parsed.data.currentPassword || '', dbUser.passwordHash)) {
          return { kind: 'BAD_PASSWORD' as const };
        }
        if (nextEmail === (dbUser.email ?? '').toLowerCase()) {
          return { kind: 'SAME_EMAIL' as const };
        }
        if (conflictExists) {
          return { kind: 'CONFLICT' as const };
        }

        if (!emailVerificationEnabled) {
          await updateUser({
            email: nextEmail,
            emailVerified: true,
            pendingEmail: null,
            pendingEmailCodeHash: null,
            pendingEmailExpiresAt: null,
            pendingEmailFailedAttempts: 0,
            pendingEmailLockedUntil: null,
          });
          return { kind: 'DIRECT_UPDATED' as const, role: dbUser.role, userId: dbUser.id };
        }

        const lockout = evaluateAccountLockout({
          failedAttempts: dbUser.pendingEmailFailedAttempts,
          lockedUntil: dbUser.pendingEmailLockedUntil,
          now: currentNow,
        });
        if (lockout.locked) {
          return { kind: 'LOCKED' as const, retryAfterSeconds: lockout.retryAfterSeconds };
        }

        const code = generateSixDigitOtp();
        const codeHash = hashAccountOtp(
          { userId: dbUser.id, otp: code, purpose: EMAIL_CHANGE_OTP_PURPOSE },
          otpKeyring!
        );
        await updateUser({
          pendingEmail: nextEmail,
          pendingEmailCodeHash: codeHash,
          pendingEmailExpiresAt: new Date(currentNow.getTime() + 15 * 60 * 1000),
          pendingEmailFailedAttempts: 0,
          pendingEmailLockedUntil: null,
        });
        return { kind: 'PENDING_SENT' as const, userId: dbUser.id, code, codeHash };
      });

      if (outcome.kind === 'NOT_FOUND') return res.status(404).json({ error: 'Account not found' });
      if (outcome.kind === 'BAD_PASSWORD') return res.status(400).json({ error: 'Current password is incorrect' });
      if (outcome.kind === 'SAME_EMAIL') return res.status(400).json({ error: 'New email is the same as your current email' });
      if (outcome.kind === 'CONFLICT') {
        return res.status(409).json({ error: 'That email address is already registered to another account' });
      }
      if (outcome.kind === 'LOCKED') {
        return formatLockoutResponse(
          res,
          outcome.retryAfterSeconds,
          'Too many failed email verification attempts. Please wait before requesting a new code.'
        );
      }

      if (outcome.kind === 'DIRECT_UPDATED') {
        if (outcome.role === 'TENANT') {
          await syncTenantContact({ userId: outcome.userId, email: nextEmail, now: currentNow });
        }
        await recordAudit({
          user: authUser,
          action: 'EMAIL_CHANGED',
          entityType: 'USER',
          entityId: outcome.userId,
          metadata: { method: 'direct' },
        });
        return res.json({
          ok: true,
          directUpdate: true,
          email: nextEmail,
          message: 'Email address updated.',
        });
      }

      const rendered = emailTemplates.emailChangeVerification({
        code: outcome.code,
        newEmail: nextEmail,
        expiresMinutes: 15,
      });
      const delivery = await sendEmail({
        to: nextEmail,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
      });
      if (!delivery.sent) {
        await otpGuard.withLockedUser({ kind: 'id', userId: outcome.userId }, async (u, updateUser) => {
          if (u && u.pendingEmailCodeHash === outcome.codeHash) {
            await updateUser({
              pendingEmail: null,
              pendingEmailCodeHash: null,
              pendingEmailExpiresAt: null,
            });
          }
        });
        logServerError('account.email_change_delivery_failed', undefined, {
          req,
          res,
          actorId: authUser.id,
          organizationId: authUser.organizationId,
        });
        return res.status(503).json({
          error: 'Verification email could not be delivered right now. Please try again later.',
        });
      }

      return res.json({
        ok: true,
        pendingEmail: nextEmail,
        message: `A 6-digit verification code has been sent to ${nextEmail}. Enter it below to confirm your new email.`,
      });
    } catch (err) {
      logServerError('account.email_change_request_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to update email address' });
    }
  });

  router.post('/email-change/confirm', authMiddleware, async (req: AuthRequest, res) => {
    try {
      const env = getEnv();
      if (!isEmailVerificationEnabled(env)) {
        return res.status(410).json({ error: 'Email verification is disabled during testing.' });
      }
      const authUser = req.user!;
      let otpKeyring: ResetOtpHmacKeyring;
      try {
        otpKeyring = getResetOtpHmacKeyring(env);
      } catch (err) {
        logServerError('account.email_change_confirm_otp_config_invalid', err, {
          req,
          res,
          actorId: authUser.id,
          organizationId: authUser.organizationId,
        });
        return res.status(503).json({ error: 'Email verification is temporarily unavailable. Please contact support.' });
      }
      if (!(await otpGuard.checkRateLimit(`confirm-email-acct:${authUser.id}`, 10, 15 * 60 * 1000))) {
        return formatLockoutResponse(
          res,
          900,
          'Too many email verification attempts. Please wait before trying again.'
        );
      }

      const parsed = confirmCodeSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter the 6-digit code' });
      }

      const currentNow = getNow();
      const outcome = await otpGuard.withLockedUser({ kind: 'id', userId: authUser.id }, async (dbUser, updateUser) => {
        if (!dbUser) {
          return { kind: 'INVALID' as const };
        }

        const lockout = evaluateAccountLockout({
          failedAttempts: dbUser.pendingEmailFailedAttempts,
          lockedUntil: dbUser.pendingEmailLockedUntil,
          now: currentNow,
        });
        if (lockout.locked) {
          return { kind: 'LOCKED' as const, retryAfterSeconds: lockout.retryAfterSeconds };
        }

        if (
          (!dbUser.pendingEmailCodeHash || !dbUser.pendingEmail) &&
          (dbUser.pendingEmailFailedAttempts ?? 0) >= DEFAULT_MAX_OTP_ATTEMPTS
        ) {
          return { kind: 'INVALID' as const };
        }

        const isCodeValid = Boolean(
          dbUser.pendingEmail &&
            dbUser.pendingEmailCodeHash &&
            dbUser.pendingEmailExpiresAt &&
            dbUser.pendingEmailExpiresAt.getTime() >= currentNow.getTime() &&
            verifyAccountOtp(
              {
                userId: dbUser.id,
                otp: parsed.data.code,
                storedHash: dbUser.pendingEmailCodeHash,
                purpose: EMAIL_CHANGE_OTP_PURPOSE,
              },
              otpKeyring
            )
        );
        if (!isCodeValid) {
          const failure = computeNextOtpFailure({
            failedAttempts: dbUser.pendingEmailFailedAttempts,
            now: currentNow,
          });
          await updateUser({
            pendingEmailFailedAttempts: failure.failedAttempts,
            pendingEmailLockedUntil: failure.lockedUntil,
            ...(failure.invalidateCode
              ? { pendingEmail: null, pendingEmailCodeHash: null, pendingEmailExpiresAt: null }
              : {}),
          });
          if (failure.retryAfterSeconds > 0) {
            return { kind: 'LOCKED' as const, retryAfterSeconds: failure.retryAfterSeconds };
          }
          return { kind: 'INVALID' as const };
        }

        const previousEmail = dbUser.email;
        const newEmail = dbUser.pendingEmail!;
        await updateUser({
          email: newEmail,
          emailVerified: true,
          pendingEmail: null,
          pendingEmailCodeHash: null,
          pendingEmailExpiresAt: null,
          pendingEmailFailedAttempts: 0,
          pendingEmailLockedUntil: null,
        });
        return {
          kind: 'SUCCESS' as const,
          previousEmail,
          newEmail,
          recipientName: dbUser.name,
          organizationId: dbUser.organizationId,
          role: dbUser.role,
          userId: dbUser.id,
        };
      });

      if (outcome.kind === 'LOCKED') {
        return formatLockoutResponse(
          res,
          outcome.retryAfterSeconds,
          'Too many incorrect verification attempts. Please wait before trying again.'
        );
      }
      if (outcome.kind === 'INVALID') {
        return res.status(400).json({ error: 'Invalid or expired verification code' });
      }

      if (outcome.role === 'TENANT') {
        await syncTenantContact({ userId: outcome.userId, email: outcome.newEmail, now: currentNow });
      }

      await recordAudit({
        user: authUser,
        action: 'EMAIL_CHANGED',
        entityType: 'USER',
        entityId: outcome.userId,
        metadata: { method: 'otp' },
      });

      if (outcome.previousEmail && outcome.previousEmail.toLowerCase() !== outcome.newEmail.toLowerCase()) {
        const alertEmail = emailTemplates.supportNotification({
          subject: 'Security alert: Your PGMantra login email was changed',
          heading: 'Your PGMantra login email was updated',
          intro: `Hello ${outcome.recipientName}, the login email on your PGMantra account was changed from ${outcome.previousEmail} to ${outcome.newEmail}.`,
          details: [{ label: 'Updated at (IST)', value: formatIstTimestamp(currentNow) }],
          bodyLines: [
            'If you did not authorize this email change, contact PGMantra support immediately.',
          ],
        });
        await enqueueSecurityNotification({
          organizationId: outcome.organizationId,
          userId: outcome.userId,
          channel: 'EMAIL',
          notificationType: 'AUTH_OTP',
          idempotencyKey: `email-change-prev-alert:${outcome.userId}:${currentNow.getTime()}`,
          payloadJson: {
            recipient: outcome.previousEmail,
            subject: alertEmail.subject,
            text: alertEmail.text,
            html: alertEmail.html,
          },
          now: currentNow,
        });
      }

      return res.json({ ok: true, email: outcome.newEmail, message: 'Email address verified and updated.' });
    } catch (err) {
      logServerError('account.email_change_confirm_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to verify new email address' });
    }
  });

  router.post('/phone-change/request', authMiddleware, async (req: AuthRequest, res) => {
    try {
      const authUser = req.user!;
      if (!(await otpGuard.checkRateLimit(`chg-phone:${authUser.id}`, 8, 15 * 60 * 1000))) {
        res.setHeader('Retry-After', '900');
        return res.status(429).json({
          code: 'RATE_LIMITED',
          error: 'Too many mobile change requests. Try again shortly.',
          retryAfterSeconds: 900,
        });
      }

      const parsed = requestPhoneChangeSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid mobile number' });
      }

      const nextPhone = normalizePhone10(parsed.data.newPhone);
      if (nextPhone.length !== 10) {
        return res.status(400).json({ error: 'Enter a valid 10-digit Indian mobile number' });
      }
      if (!deps.otpGuard) {
        const [phoneConflict] = await database
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(
            and(
              eq(schema.users.phone, nextPhone),
              eq(schema.users.isActive, true),
              ne(schema.users.id, authUser.id)
            )
          )
          .limit(1);
        if (phoneConflict) {
          return res.status(409).json({
            code: 'MOBILE_ALREADY_IN_USE',
            error: 'That mobile number is already registered to another active account.',
          });
        }
      }
      const env = getEnv();
      const smsOtpEnabled = isSmsOtpEnabled(env);
      let otpKeyring: ResetOtpHmacKeyring | undefined;
      if (smsOtpEnabled) {
        try {
          otpKeyring = getResetOtpHmacKeyring(env);
        } catch (err) {
          logServerError('account.phone_change_otp_config_invalid', err, {
            req,
            res,
            actorId: authUser.id,
            organizationId: authUser.organizationId,
          });
          return res.status(503).json({ error: 'SMS OTP verification is temporarily unavailable. Please contact support.' });
        }
        if (env.NODE_ENV === 'production' && !deps.sendSmsOtp) {
          return res.status(503).json({
            error: 'SMS OTP verification delivery is not configured. Please contact support.',
          });
        }
      }
      const currentNow = getNow();

      const outcome = await otpGuard.withLockedUser({ kind: 'id', userId: authUser.id }, async (dbUser, updateUser) => {
        if (!dbUser) return { kind: 'NOT_FOUND' as const };

        if (dbUser.passwordHash && !verifyPassword(parsed.data.currentPassword || '', dbUser.passwordHash)) {
          return { kind: 'BAD_PASSWORD' as const };
        }
        if (nextPhone === normalizePhone10(dbUser.phone || '')) {
          return { kind: 'SAME_PHONE' as const };
        }

        if (!smsOtpEnabled) {
          await updateUser({
            phone: nextPhone,
            pendingPhone: null,
            pendingPhoneCodeHash: null,
            pendingPhoneExpiresAt: null,
            pendingPhoneFailedAttempts: 0,
            pendingPhoneLockedUntil: null,
          });
          return { kind: 'DIRECT_UPDATED' as const, role: dbUser.role, userId: dbUser.id };
        }

        const lockout = evaluateAccountLockout({
          failedAttempts: dbUser.pendingPhoneFailedAttempts,
          lockedUntil: dbUser.pendingPhoneLockedUntil,
          now: currentNow,
        });
        if (lockout.locked) {
          return { kind: 'LOCKED' as const, retryAfterSeconds: lockout.retryAfterSeconds };
        }

        const code = generateSixDigitOtp();
        const codeHash = hashAccountOtp(
          { userId: dbUser.id, otp: code, purpose: PHONE_CHANGE_OTP_PURPOSE },
          otpKeyring!
        );
        await updateUser({
          pendingPhone: nextPhone,
          pendingPhoneCodeHash: codeHash,
          pendingPhoneExpiresAt: new Date(currentNow.getTime() + 15 * 60 * 1000),
          pendingPhoneFailedAttempts: 0,
          pendingPhoneLockedUntil: null,
        });
        return { kind: 'PENDING_SENT' as const, userId: dbUser.id, code, codeHash };
      });

      if (outcome.kind === 'NOT_FOUND') return res.status(404).json({ error: 'Account not found' });
      if (outcome.kind === 'BAD_PASSWORD') return res.status(400).json({ error: 'Current password is incorrect' });
      if (outcome.kind === 'SAME_PHONE') {
        return res.status(400).json({ error: 'New mobile number is the same as your current number' });
      }
      if (outcome.kind === 'LOCKED') {
        return formatLockoutResponse(
          res,
          outcome.retryAfterSeconds,
          'Too many failed SMS verification attempts. Please wait before requesting a new code.'
        );
      }

      if (outcome.kind === 'DIRECT_UPDATED') {
        if (outcome.role === 'TENANT') {
          await syncTenantContact({ userId: outcome.userId, phone: nextPhone, now: currentNow });
        }
        await recordAudit({
          user: authUser,
          action: 'PHONE_CHANGED',
          entityType: 'USER',
          entityId: outcome.userId,
          metadata: { method: 'direct' },
        });
        return res.json({
          ok: true,
          directUpdate: true,
          phone: nextPhone,
          message: 'Mobile number updated.',
        });
      }

      if (deps.sendSmsOtp || env.NODE_ENV === 'production') {
        const delivery = deps.sendSmsOtp
          ? await deps.sendSmsOtp({ phone: nextPhone, code: outcome.code })
          : { sent: false };
        if (!delivery.sent) {
          await otpGuard.withLockedUser({ kind: 'id', userId: outcome.userId }, async (u, updateUser) => {
            if (u && u.pendingPhoneCodeHash === outcome.codeHash) {
              await updateUser({
                pendingPhone: null,
                pendingPhoneCodeHash: null,
                pendingPhoneExpiresAt: null,
              });
            }
          });
          return res.status(503).json({
            error: 'SMS verification code could not be delivered right now. Please try again later.',
          });
        }
      }

      return res.json({
        ok: true,
        pendingPhone: nextPhone,
        message: `A 6-digit verification code has been sent to +91 ${nextPhone}. Enter it below to confirm your new number.`,
      });
    } catch (err) {
      logServerError('account.phone_change_request_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to update mobile number' });
    }
  });

  router.post('/phone-change/confirm', authMiddleware, async (req: AuthRequest, res) => {
    try {
      const env = getEnv();
      if (!isSmsOtpEnabled(env)) {
        return res.status(410).json({ error: 'SMS OTP verification is disabled during testing.' });
      }
      const authUser = req.user!;
      let otpKeyring: ResetOtpHmacKeyring;
      try {
        otpKeyring = getResetOtpHmacKeyring(env);
      } catch (err) {
        logServerError('account.phone_change_confirm_otp_config_invalid', err, {
          req,
          res,
          actorId: authUser.id,
          organizationId: authUser.organizationId,
        });
        return res.status(503).json({ error: 'SMS OTP verification is temporarily unavailable. Please contact support.' });
      }
      if (!(await otpGuard.checkRateLimit(`confirm-phone-acct:${authUser.id}`, 10, 15 * 60 * 1000))) {
        return formatLockoutResponse(
          res,
          900,
          'Too many SMS verification attempts. Please wait before trying again.'
        );
      }

      const parsed = confirmCodeSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter the 6-digit code' });
      }

      const currentNow = getNow();
      const outcome = await otpGuard.withLockedUser({ kind: 'id', userId: authUser.id }, async (dbUser, updateUser) => {
        if (!dbUser) {
          return { kind: 'INVALID' as const };
        }

        const lockout = evaluateAccountLockout({
          failedAttempts: dbUser.pendingPhoneFailedAttempts,
          lockedUntil: dbUser.pendingPhoneLockedUntil,
          now: currentNow,
        });
        if (lockout.locked) {
          return { kind: 'LOCKED' as const, retryAfterSeconds: lockout.retryAfterSeconds };
        }

        if (
          (!dbUser.pendingPhoneCodeHash || !dbUser.pendingPhone) &&
          (dbUser.pendingPhoneFailedAttempts ?? 0) >= DEFAULT_MAX_OTP_ATTEMPTS
        ) {
          return { kind: 'INVALID' as const };
        }

        const isCodeValid = Boolean(
          dbUser.pendingPhone &&
            dbUser.pendingPhoneCodeHash &&
            dbUser.pendingPhoneExpiresAt &&
            dbUser.pendingPhoneExpiresAt.getTime() >= currentNow.getTime() &&
            verifyAccountOtp(
              {
                userId: dbUser.id,
                otp: parsed.data.code,
                storedHash: dbUser.pendingPhoneCodeHash,
                purpose: PHONE_CHANGE_OTP_PURPOSE,
              },
              otpKeyring
            )
        );
        if (!isCodeValid) {
          const failure = computeNextOtpFailure({
            failedAttempts: dbUser.pendingPhoneFailedAttempts,
            now: currentNow,
          });
          await updateUser({
            pendingPhoneFailedAttempts: failure.failedAttempts,
            pendingPhoneLockedUntil: failure.lockedUntil,
            ...(failure.invalidateCode
              ? { pendingPhone: null, pendingPhoneCodeHash: null, pendingPhoneExpiresAt: null }
              : {}),
          });
          if (failure.retryAfterSeconds > 0) {
            return { kind: 'LOCKED' as const, retryAfterSeconds: failure.retryAfterSeconds };
          }
          return { kind: 'INVALID' as const };
        }

        const newPhone = dbUser.pendingPhone!;
        await updateUser({
          phone: newPhone,
          pendingPhone: null,
          pendingPhoneCodeHash: null,
          pendingPhoneExpiresAt: null,
          pendingPhoneFailedAttempts: 0,
          pendingPhoneLockedUntil: null,
        });
        return { kind: 'SUCCESS' as const, newPhone, role: dbUser.role, userId: dbUser.id };
      });

      if (outcome.kind === 'LOCKED') {
        return formatLockoutResponse(
          res,
          outcome.retryAfterSeconds,
          'Too many incorrect verification attempts. Please wait before trying again.'
        );
      }
      if (outcome.kind === 'INVALID') {
        return res.status(400).json({ error: 'Invalid or expired verification code' });
      }

      if (outcome.role === 'TENANT') {
        await syncTenantContact({ userId: outcome.userId, phone: outcome.newPhone, now: currentNow });
      }

      await recordAudit({
        user: authUser,
        action: 'PHONE_CHANGED',
        entityType: 'USER',
        entityId: outcome.userId,
        metadata: { method: 'otp' },
      });

      return res.json({ ok: true, phone: outcome.newPhone, message: 'Mobile number verified and updated.' });
    } catch (err) {
      logServerError('account.phone_change_confirm_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to verify new mobile number' });
    }
  });

  router.get('/notification-commerce', authMiddleware, async (req: AuthRequest, res) => {
    const authUser = req.user!;
    if (authUser.role !== 'OWNER') {
      return res.status(403).json({ error: 'Notification billing is available to organization owners only.' });
    }
    try {
      const [wallet] = await database
        .select({
          id: schema.ownerWallets.id,
          balancePaise: schema.ownerWallets.balancePaise,
          reservedBalancePaise: schema.ownerWallets.reservedBalancePaise,
          lowBalanceThresholdPaise: schema.ownerWallets.lowBalanceThresholdPaise,
          status: schema.ownerWallets.status,
          currency: schema.ownerWallets.currency,
        })
        .from(schema.ownerWallets)
        .where(eq(schema.ownerWallets.organizationId, authUser.organizationId))
        .limit(1);
      const now = getNow();
      const whatsappRuntime = resolveWhatsAppBillingConfig();
      const whatsappCategories = ['RENT_DUE_REMINDER', 'RENT_OVERDUE_REMINDER', 'RENT_REMINDER'];
      const [usage, transactions, recentDeliveries, waPricingRules, waUsed, bedRows] = await Promise.all([
        database
          .select({
            id: schema.notificationUsageLedger.id,
            outboxId: schema.notificationUsageLedger.outboxId,
            channel: schema.notificationUsageLedger.channel,
            provider: schema.notificationUsageLedger.provider,
            messageCategory: schema.notificationUsageLedger.messageCategory,
            fundingSource: schema.notificationUsageLedger.fundingSource,
            providerCostPaise: schema.notificationUsageLedger.providerCostPaise,
            customerChargePaise: schema.notificationUsageLedger.customerChargePaise,
            deliveryState: schema.notificationUsageLedger.deliveryState,
            billingStatus: schema.notificationUsageLedger.billingStatus,
            retryCount: schema.notificationUsageLedger.retryCount,
            pricingRuleId: schema.notificationUsageLedger.pricingRuleId,
            recordedAt: schema.notificationUsageLedger.recordedAt,
            outboxStatus: schema.notificationOutbox.status,
            lastError: schema.notificationOutbox.lastError,
          })
          .from(schema.notificationUsageLedger)
          .leftJoin(
            schema.notificationOutbox,
            eq(schema.notificationUsageLedger.outboxId, schema.notificationOutbox.id)
          )
          .where(
            and(
              eq(schema.notificationUsageLedger.organizationId, authUser.organizationId),
              ne(schema.notificationUsageLedger.messageCategory, 'SUBSCRIPTION_ALERT')
            )
          )
          .orderBy(desc(schema.notificationUsageLedger.recordedAt))
          .limit(100),
        database
          .select({
            id: schema.walletTransactions.id,
            transactionType: schema.walletTransactions.transactionType,
            direction: schema.walletTransactions.direction,
            amountPaise: schema.walletTransactions.amountPaise,
            balanceAfterPaise: schema.walletTransactions.balanceAfterPaise,
            reason: schema.walletTransactions.reason,
            usageLedgerId: schema.walletTransactions.usageLedgerId,
            createdAt: schema.walletTransactions.createdAt,
          })
          .from(schema.walletTransactions)
          .where(eq(schema.walletTransactions.organizationId, authUser.organizationId))
          .orderBy(desc(schema.walletTransactions.createdAt))
          .limit(100),
        database
          .select({
            id: schema.notificationOutbox.id,
            channel: schema.notificationOutbox.channel,
            notificationType: schema.notificationOutbox.notificationType,
            status: schema.notificationOutbox.status,
            attemptCount: schema.notificationOutbox.attemptCount,
            tenantId: schema.notificationOutbox.tenantId,
            tenantName: schema.tenants.name,
            invoiceId: schema.notificationOutbox.invoiceId,
            invoiceNumber: schema.invoices.invoiceNumber,
            deliveredAt: schema.notificationOutbox.deliveredAt,
            readAt: schema.notificationOutbox.readAt,
            lastError: schema.notificationOutbox.lastError,
            createdAt: schema.notificationOutbox.createdAt,
            updatedAt: schema.notificationOutbox.updatedAt,
          })
          .from(schema.notificationOutbox)
          .leftJoin(schema.tenants, eq(schema.notificationOutbox.tenantId, schema.tenants.id))
          .leftJoin(schema.invoices, eq(schema.notificationOutbox.invoiceId, schema.invoices.id))
          .where(
            and(
              eq(schema.notificationOutbox.organizationId, authUser.organizationId),
              ne(schema.notificationOutbox.notificationType, 'SUBSCRIPTION_ALERT')
            )
          )
          .orderBy(desc(schema.notificationOutbox.updatedAt))
          .limit(50),
        database
          .select()
          .from(schema.notificationPricingRules)
          .where(
            and(
              eq(schema.notificationPricingRules.provider, 'META_WHATSAPP'),
              eq(schema.notificationPricingRules.channel, 'WHATSAPP'),
              inArray(schema.notificationPricingRules.messageCategory, whatsappCategories),
              eq(schema.notificationPricingRules.isActive, true),
              lte(schema.notificationPricingRules.effectiveFrom, now),
              or(
                eq(schema.notificationPricingRules.organizationId, authUser.organizationId),
                isNull(schema.notificationPricingRules.organizationId)
              )
            )
          ),
        countOrgWhatsAppMonthlyUsage(database, authUser.organizationId, now),
        database
          .select({ quantity: count() })
          .from(schema.beds)
          .where(eq(schema.beds.organizationId, authUser.organizationId)),
      ]);
      const whatsappRoute = resolveWhatsAppSendingRoute({
        platformFallbackAvailable: whatsappRuntime.platformFallbackAvailable,
      });
      const waResolution = resolveNotificationPricing({
        rules: waPricingRules as NotificationPricingCandidate[],
        organizationId: authUser.organizationId,
        provider: 'META_WHATSAPP',
        channel: 'WHATSAPP',
        messageCategory: 'RENT_DUE_REMINDER',
        at: now,
      });
      const freeStatus = buildFreeMessagesStatus(waUsed, whatsappRuntime.freeMessagesTotal, now);
      const waBreakdown = calculateWhatsAppBillingBreakdown({
        route: whatsappRoute,
        chargeableCategory: true,
        quantity: 0,
        usedThisMonth: waUsed,
        bedCount: Number(bedRows[0]?.quantity ?? 0),
        resolution: waResolution,
        runtimeConfig: whatsappRuntime,
      });
      const balance = wallet?.balancePaise ?? 0n;
      const reserved = wallet?.reservedBalancePaise ?? 0n;
      const available = balance - reserved;
      const threshold = wallet?.lowBalanceThresholdPaise ?? 10000n;
      const unitChargePaise = BigInt(waBreakdown.customerUnitChargePaise || String(whatsappRuntime.metaUtilityCostPaise + whatsappRuntime.platformServiceMarginPaise));
      const rechargeRequired = freeStatus.freeQuotaExhausted && (available < unitChargePaise || available <= 0n || (wallet?.status ?? 'ACTIVE') !== 'ACTIVE');
      return res.json({
        wallet: {
          currency: wallet?.currency ?? 'INR',
          balancePaise: String(balance),
          reservedBalancePaise: String(reserved),
          availableBalancePaise: String(available),
          lowBalanceThresholdPaise: String(threshold),
          isLowBalance: available <= threshold,
          status: wallet?.status ?? 'ACTIVE',
          ...freeStatus,
          rechargeRequired,
        },
        ...freeStatus,
        rechargeRequired,
        whatsappBilling: {
          sendingRoute: whatsappRoute,
          metaBillingOwner: waBreakdown.metaBillingOwner,
          centralSender: true,
          whatsappStatus: whatsappRuntime.platformFallbackAvailable ? 'CONNECTED' : 'DISCONNECTED',
          connectedPhoneNumber: whatsappRuntime.platformFallbackAvailable ? 'PGMantra Official WhatsApp' : null,
          verifiedName: 'PGMantra',
          usePlatformFallback: true,
          breakdown: waBreakdown,
          metaAllowanceFact: META_WHATSAPP_ALLOWANCE_FACT,
          ...freeStatus,
          rechargeRequired,
        },
        emailPolicy: {
          monthlyCap: RESEND_FREE_TIER_LIMITS.monthlyCap,
          dailyCapUtc: RESEND_FREE_TIER_LIMITS.dailyCapUtc,
          scopeNote: RESEND_FREE_TIER_LIMITS.scopeNote,
          allowedCategories: ['AUTH_OTP', 'PASSWORD_RESET', 'OWNER_INVITATION', 'TENANT_INVITATION'],
        },
        usage: usage.map((row) => ({
          ...row,
          providerCostPaise: String(row.providerCostPaise),
          customerChargePaise: String(row.customerChargePaise),
          outboxStatus: row.outboxStatus ?? null,
          lastError: row.lastError ?? null,
        })),
        transactions: transactions.map((row) => ({
          ...row,
          amountPaise: String(row.amountPaise),
          balanceAfterPaise: String(row.balanceAfterPaise),
        })),
        recentDeliveries: recentDeliveries.map((row) => ({
          id: row.id,
          channel: row.channel,
          notificationType: row.notificationType,
          status: row.status,
          attemptCount: row.attemptCount,
          tenantId: row.tenantId ?? null,
          tenantName: row.tenantName ?? null,
          invoiceId: row.invoiceId ?? null,
          invoiceNumber: row.invoiceNumber ?? null,
          deliveredAt: row.deliveredAt ?? null,
          readAt: row.readAt ?? null,
          skipReason: row.status === 'SKIPPED' ? (row.lastError ?? 'Skipped before dispatch') : null,
          lastError: row.lastError ?? null,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        })),
      });
    } catch (error) {
      logServerError('account.notification_commerce_failed', error, {
        req,
        res,
        actorId: authUser.id,
        organizationId: authUser.organizationId,
      });
      return res.status(500).json({ error: 'Notification billing details are unavailable.' });
    }
  });

  router.post('/notification-commerce/estimate', authMiddleware, async (req: AuthRequest, res) => {
    const owner = req.user!;
    if (owner.role !== 'OWNER') return res.status(403).json({ error: 'Notification estimates are available to organization owners only.' });
    const parsed = z.object({
      channel: z.enum(['EMAIL', 'WHATSAPP']),
      messageCategory: z.enum([
        'RENT_REMINDER',
        'RENT_DUE_REMINDER',
        'RENT_OVERDUE_REMINDER',
        'AUTH_OTP',
        'PASSWORD_RESET',
        'OWNER_INVITATION',
        'TENANT_INVITATION',
        'SUBSCRIPTION_ALERT',
        'PAYMENT_CONFIRMATION',
        'PAYMENT_STATUS',
        'COMPLAINT_STATUS',
        'TENANT_ADMISSION',
        'INFORMATIONAL',
        'SEASONAL',
      ]),
      quantity: z.number().int().min(1).max(10_000),
    }).strict().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Choose email or WhatsApp notification category and a quantity from 1 to 10000.' });
    if (!isEmailChannelAllowedForCategory(parsed.data.channel, parsed.data.messageCategory)) {
      return res.status(400).json({
        code: 'EMAIL_CATEGORY_NOT_ALLOWED',
        error:
          'Email is reserved strictly for essential authentication, invitation, password-reset, and subscription notices. Use WhatsApp for rent reminders and hostel alerts.',
      });
    }
    const at = getNow();
    const provider = parsed.data.channel === 'EMAIL' ? 'RESEND' : 'META_WHATSAPP';
    const { monthStart, nextResetAt } = getMonthlyQuotaWindow(at);
    const candidateCategories = getCandidatePricingCategories(parsed.data.messageCategory);
    const usageCategories =
      parsed.data.messageCategory === 'RENT_REMINDER' ||
      parsed.data.messageCategory === 'RENT_DUE_REMINDER' ||
      parsed.data.messageCategory === 'RENT_OVERDUE_REMINDER'
        ? ['RENT_DUE_REMINDER', 'RENT_OVERDUE_REMINDER', 'RENT_REMINDER']
        : candidateCategories;
    try {
      const whatsappRuntime = resolveWhatsAppBillingConfig();
      const [walletRows, rules, usedThisMonth, bedRows, organizationRows] = await Promise.all([
        database.select({ balancePaise: schema.ownerWallets.balancePaise, reservedBalancePaise: schema.ownerWallets.reservedBalancePaise, status: schema.ownerWallets.status })
          .from(schema.ownerWallets).where(eq(schema.ownerWallets.organizationId, owner.organizationId)).limit(1),
        database.select().from(schema.notificationPricingRules).where(and(
          eq(schema.notificationPricingRules.provider, provider),
          eq(schema.notificationPricingRules.channel, parsed.data.channel),
          inArray(schema.notificationPricingRules.messageCategory, candidateCategories),
          eq(schema.notificationPricingRules.isActive, true),
          lte(schema.notificationPricingRules.effectiveFrom, at),
          or(eq(schema.notificationPricingRules.organizationId, owner.organizationId), isNull(schema.notificationPricingRules.organizationId))
        )),
        parsed.data.channel === 'WHATSAPP'
          ? countOrgWhatsAppMonthlyUsage(database, owner.organizationId, at)
          : Promise.all([
              database.select({ quantity: sql<number>`coalesce(sum(${schema.notificationUsageLedger.unitQuantity}),0)::int` })
                .from(schema.notificationUsageLedger).where(and(
                  eq(schema.notificationUsageLedger.organizationId, owner.organizationId),
                  eq(schema.notificationUsageLedger.channel, parsed.data.channel),
                  inArray(schema.notificationUsageLedger.messageCategory, usageCategories),
                  gte(schema.notificationUsageLedger.recordedAt, monthStart),
                  lt(schema.notificationUsageLedger.recordedAt, nextResetAt),
                  sql`${schema.notificationUsageLedger.billingStatus} <> 'WAIVED'`,
                  sql`${schema.notificationUsageLedger.fundingSource} <> 'FREE'`
                )),
              database.select({ quantity: count() }).from(schema.notificationDeliveryReservations)
                .innerJoin(schema.notificationOutbox, eq(schema.notificationDeliveryReservations.outboxId, schema.notificationOutbox.id))
                .leftJoin(schema.notificationUsageLedger, eq(schema.notificationDeliveryReservations.outboxId, schema.notificationUsageLedger.outboxId))
                .where(and(
                  eq(schema.notificationDeliveryReservations.organizationId, owner.organizationId),
                  eq(schema.notificationOutbox.channel, parsed.data.channel),
                  inArray(schema.notificationDeliveryReservations.status, ['RESERVED', 'UNKNOWN']),
                  sql`${schema.notificationDeliveryReservations.fundingSource} <> 'FREE'`,
                  gte(schema.notificationDeliveryReservations.createdAt, monthStart),
                  lt(schema.notificationDeliveryReservations.createdAt, nextResetAt),
                  isNull(schema.notificationUsageLedger.id)
                )),
            ]).then(([uRows, rRows]) => Number(uRows[0]?.quantity ?? 0) + Number(rRows[0]?.quantity ?? 0)),
        database.select({ quantity: count() }).from(schema.beds).where(eq(schema.beds.organizationId, owner.organizationId)),
        database.select({subscriptionStatus:schema.organizations.subscriptionStatus,trialStartedAt:schema.organizations.trialStartedAt,trialEndsAt:schema.organizations.trialEndsAt,pilotEntitlement:schema.organizations.pilotEntitlement,graceEndsAt:schema.organizations.graceEndsAt}).from(schema.organizations).where(eq(schema.organizations.id,owner.organizationId)).limit(1),
      ]);
      const resolution = resolveNotificationPricing({
        rules: rules as NotificationPricingCandidate[],
        organizationId: owner.organizationId,
        provider,
        channel: parsed.data.channel,
        messageCategory: parsed.data.messageCategory,
        at,
      });
      const whatsappRoute = parsed.data.channel === 'WHATSAPP'
        ? resolveWhatsAppSendingRoute({
            platformFallbackAvailable: whatsappRuntime.platformFallbackAvailable,
          })
        : undefined;
      const bedCount = Number(bedRows[0]?.quantity ?? 0);
      const breakdown = parsed.data.channel === 'WHATSAPP'
        ? calculateWhatsAppBillingBreakdown({
            route: whatsappRoute!,
            chargeableCategory: isChargeableHostelCategory(parsed.data.channel, parsed.data.messageCategory),
            quantity: parsed.data.quantity,
            usedThisMonth,
            bedCount,
            resolution,
            runtimeConfig: whatsappRuntime,
          })
        : null;
      const wallet = walletRows[0];
      const availablePaise = wallet ? wallet.balancePaise - wallet.reservedBalancePaise : 0n;
      const estimate = estimateNotificationCampaign({
        resolution,
        channel: parsed.data.channel,
        messageCategory: parsed.data.messageCategory,
        quantity: parsed.data.quantity,
        usedThisMonth,
        bedCount,
        availablePaise,
        whatsappRoute,
        envVerifiedAllowancePerMonth: whatsappRuntime.verifiedFreeAllowancePerMonth,
      });
      if (estimate.kind === 'BLOCKED') {
        const message = estimate.reason === 'WHATSAPP_NOT_CONNECTED'
          ? 'WhatsApp is not connected for this hostel and platform fallback is unavailable or disabled.'
          : estimate.reason === 'EMAIL_CATEGORY_NOT_ALLOWED'
            ? 'This category is not eligible for Email under M1 policy.'
            : 'A confirmed price is not available for this reminder channel.';
        return res.status(409).json({
          code: estimate.reason,
          error: message,
          ...(breakdown ? { breakdown } : {}),
        });
      }
      const subscriptionAccessAllowed = subscriptionAllowsPaidNotificationCharge(estimate.estimatedWalletDeductionPaise,organizationRows[0]??null,at);
      const canProceed = estimate.canProceed && (!wallet || wallet.status === 'ACTIVE') && subscriptionAccessAllowed;
      return res.json({
        messageCategory: parsed.data.messageCategory,
        channel: parsed.data.channel,
        quantity: parsed.data.quantity,
        estimatedWalletDeductionPaise: String(estimate.estimatedWalletDeductionPaise),
        availableBalancePaise: String(availablePaise),
        remainingAfterPaise: String(estimate.remainingAfterPaise),
        includedQuantity: estimate.includedQuantity,
        canProceed,
        subscriptionAccessAllowed,
        walletStatus: wallet?.status ?? 'ACTIVE',
        ...(breakdown ? { breakdown } : {}),
        previewOnly: true,
      });
    } catch (error) {
      logServerError('account.notification_campaign_estimate_failed', error, {
        req,
        res,
        actorId: owner.id,
        organizationId: owner.organizationId,
      });
      return res.status(500).json({ error: 'Notification estimate is temporarily unavailable.' });
    }
  });

  router.get('/notifications/inbox',authMiddleware,async(req:AuthRequest,res)=>{
    const user=req.user!;if(user.role!=='OWNER'&&user.role!=='MANAGER')return res.status(403).json({error:'This inbox is available to organization staff.'});
    try{const rows=await db.select({id:schema.inAppNotifications.id,type:schema.inAppNotifications.type,title:schema.inAppNotifications.title,body:schema.inAppNotifications.body,status:schema.inAppNotifications.status,linkUrl:schema.inAppNotifications.linkUrl,createdAt:schema.inAppNotifications.createdAt,readAt:schema.inAppNotifications.readAt}).from(schema.inAppNotifications).where(and(eq(schema.inAppNotifications.organizationId,user.organizationId),eq(schema.inAppNotifications.userId,user.id),isNull(schema.inAppNotifications.tenantId))).orderBy(desc(schema.inAppNotifications.createdAt)).limit(100);return res.json({notifications:rows,unreadCount:rows.filter(r=>r.status==='UNREAD').length});}catch(error){logServerError('account.notifications_inbox_read_failed',error,{req,res,actorId:user.id,organizationId:user.organizationId});return res.status(500).json({error:'Inbox is unavailable.'});}
  });
  router.patch('/notifications/inbox/read-all',authMiddleware,async(req:AuthRequest,res)=>{
    const user=req.user!;if(user.role!=='OWNER'&&user.role!=='MANAGER')return res.status(403).json({error:'This inbox is available to organization staff.'});
    try{const updated=await db.update(schema.inAppNotifications).set({status:'READ',readAt:new Date()}).where(and(eq(schema.inAppNotifications.organizationId,user.organizationId),eq(schema.inAppNotifications.userId,user.id),isNull(schema.inAppNotifications.tenantId),eq(schema.inAppNotifications.status,'UNREAD'))).returning({id:schema.inAppNotifications.id});return res.json({ok:true,updatedCount:updated.length});}catch(error){logServerError('account.notifications_inbox_mark_all_read_failed',error,{req,res,actorId:user.id,organizationId:user.organizationId});return res.status(500).json({error:'Notifications could not be marked read.'});}
  });
  router.patch('/notifications/inbox/:id/read',authMiddleware,async(req:AuthRequest,res)=>{
    const user=req.user!;if(user.role!=='OWNER'&&user.role!=='MANAGER')return res.status(403).json({error:'This inbox is available to organization staff.'});const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'Invalid notification reference.'});
    try{const [row]=await db.update(schema.inAppNotifications).set({status:'READ',readAt:new Date()}).where(and(eq(schema.inAppNotifications.id,id),eq(schema.inAppNotifications.organizationId,user.organizationId),eq(schema.inAppNotifications.userId,user.id),isNull(schema.inAppNotifications.tenantId))).returning({id:schema.inAppNotifications.id});if(!row)return res.status(404).json({error:'Inbox notification not found.'});return res.json({ok:true});}catch(error){logServerError('account.notifications_inbox_mark_read_failed',error,{req,res,actorId:user.id,organizationId:user.organizationId});return res.status(500).json({error:'Notification could not be marked read.'});}
  });

  router.patch('/notifications', authMiddleware, async (req: AuthRequest, res) => {
    try {
      const authUser = req.user!;
      const parsed = updateNotificationPrefsSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid notification preferences' });
      }

      const sanitized = sanitizeNotificationPrefs(parsed.data);
      await db
        .update(schema.users)
        .set({ notificationPrefs: sanitized, updatedAt: getNow() })
        .where(eq(schema.users.id, authUser.id));

      return res.json({ notificationPrefs: sanitized });
    } catch (err) {
      logServerError('account.notifications_update_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to update notification preferences' });
    }
  });

  router.patch('/rent-reminder-consent', authMiddleware, async (req: AuthRequest, res) => {
    const authUser = req.user!;
    if (authUser.role !== 'TENANT') {
      return res.status(403).json({ error: 'Only residents can manage rent reminder consent.' });
    }
    const parsed = updateRentReminderConsentSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Choose valid email and WhatsApp consent settings.' });
    }

    try {
      const now = getNow();
      const updated = await db.transaction(async (tx) => {
        const activeTenants = await tx
          .select({ id: schema.tenants.id })
          .from(schema.tenants)
          .where(
            and(
              eq(schema.tenants.userId, authUser.id),
              eq(schema.tenants.organizationId, authUser.organizationId),
              inArray(schema.tenants.status, ['ACTIVE', 'NOTICE']),
              isNull(schema.tenants.deletedAt)
            )
          );
        if (!activeTenants.length) return [];

        const tenantIds = activeTenants.map((tenant) => tenant.id);
        await tx
          .update(schema.tenants)
          .set({
            emailNotificationConsent: parsed.data.email,
            emailNotificationConsentAt: parsed.data.email ? now : null,
            emailNotificationOptOutAt: parsed.data.email ? null : now,
            whatsappNotificationConsent: parsed.data.whatsapp,
            whatsappNotificationConsentAt: parsed.data.whatsapp ? now : null,
            whatsappNotificationOptOutAt: parsed.data.whatsapp ? null : now,
            updatedAt: now,
          })
          .where(inArray(schema.tenants.id, tenantIds));

        for (const tenantId of tenantIds) {
          await recordAuditTx(tx, {
            organizationId: authUser.organizationId,
            actorUserId: authUser.id,
            actorName: authUser.name,
            actorRole: authUser.role,
            action: 'RENT_REMINDER_CONSENT_UPDATED',
            entityType: 'TENANT',
            entityId: tenantId,
            metadata: {
              email: parsed.data.email,
              whatsapp: parsed.data.whatsapp,
            },
          });
        }
        return tenantIds;
      });

      if (!updated.length) return res.status(404).json({ error: 'No active resident stay was found.' });
      return res.json({ rentReminderConsent: parsed.data });
    } catch (err) {
      logServerError('account.rent_reminder_consent_failed', err, {
        req,
        res,
        actorId: authUser.id,
        organizationId: authUser.organizationId,
      });
      return res.status(500).json({ error: 'Could not update rent reminder consent.' });
    }
  });

  router.post('/sessions/revoke-others', authMiddleware, async (req: AuthRequest, res) => {
    try {
      const authUser = req.user!;
      const [dbUser] = await db.select().from(schema.users).where(eq(schema.users.id, authUser.id)).limit(1);
      if (!dbUser) return res.status(404).json({ error: 'Account not found' });

      if (dbUser.uid) {
        const firebaseRevocation = await revokeFirebaseTokens(dbUser.uid);
        if (!firebaseRevocation.ok) {
          return res.status(503).json({
            code: 'FIREBASE_REVOCATION_FAILED',
            error: 'Could not revoke Firebase credentials. Other sessions were not revoked.',
          });
        }
      }

      const nextVersion = (dbUser.tokenVersion ?? 1) + 1;
      const [updatedUser] = await db
        .update(schema.users)
        .set({ tokenVersion: nextVersion, updatedAt: getNow() })
        .where(eq(schema.users.id, dbUser.id))
        .returning();

      if (req.sessionId) {
        await db
          .update(schema.userSessions)
          .set({ revokedAt: getNow() })
          .where(
            and(
              eq(schema.userSessions.userId, dbUser.id),
              ne(schema.userSessions.sessionId, req.sessionId),
              isNull(schema.userSessions.revokedAt)
            )
          );
      } else {
        await revokeAllUserSessions(dbUser.id, getNow());
      }

      const sessionResult = await issueSession(
        req,
        res,
        {
          id: updatedUser.id,
          organizationId: updatedUser.organizationId,
          role: authUser.role,
          tokenVersion: updatedUser.tokenVersion ?? 1,
        },
        req.sessionId,
        req.authMethod
      );

      await recordAudit({
        user: authUser,
        action: 'OTHER_SESSIONS_REVOKED',
        entityType: 'USER',
        entityId: dbUser.id,
      });

      return res.json({
        ok: true,
        message: 'All other active sessions have been logged out.',
        token: sessionResult.cookieOnly ? undefined : sessionResult.token,
        cookieOnly: sessionResult.cookieOnly,
      });
    } catch (err) {
      logServerError('account.sessions_revoke_others_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to revoke other sessions' });
    }
  });

  router.post('/sessions/revoke-all', authMiddleware, async (req: AuthRequest, res) => {
    try {
      const authUser = req.user!;
      const currentNow = getNow();
      const outcome = await otpGuard.withLockedUser({ kind: 'id', userId: authUser.id }, async (dbUser, updateUser) => {
        if (!dbUser) {
          return { kind: 'NOT_FOUND' as const };
        }
        if (dbUser.uid) {
          const firebaseRevocation = await revokeFirebaseTokens(dbUser.uid);
          if (!firebaseRevocation.ok) {
            return { kind: 'FIREBASE_FAILED' as const };
          }
        }
        const nextVersion = (dbUser.tokenVersion ?? 1) + 1;
        await updateUser({ tokenVersion: nextVersion });
        return { kind: 'SUCCESS' as const, userId: dbUser.id };
      });

      if (outcome.kind === 'NOT_FOUND') {
        return res.status(404).json({ error: 'Account not found' });
      }
      if (outcome.kind === 'FIREBASE_FAILED') {
        return res.status(503).json({
          code: 'FIREBASE_REVOCATION_FAILED',
          error: 'Could not revoke Firebase credentials. Sessions were not revoked.',
        });
      }

      await revokeAllUserSessions(outcome.userId, currentNow);
      clearSessionCookie(req, res);

      await recordAudit({
        user: authUser,
        action: 'ALL_SESSIONS_REVOKED',
        entityType: 'USER',
        entityId: outcome.userId,
      });

      return res.json({
        ok: true,
        message: 'All active sessions have been logged out.',
      });
    } catch (err) {
      logServerError('account.sessions_revoke_all_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to revoke all sessions' });
    }
  });

  router.post('/upgrade-to-software', authMiddleware, async (req: AuthRequest, res) => {
    try {
      const authUser = req.user!;
      if (authUser.role !== 'OWNER') {
        return res.status(403).json({ error: 'Only the hostel owner can upgrade the organization tier.' });
      }
      const now = getNow();
      const result = await database.transaction(async (tx) => {
        const [lockedOrg] = await tx
          .select()
          .from(schema.organizations)
          .where(eq(schema.organizations.id, authUser.organizationId))
          .for('update')
          .limit(1);
        if (!lockedOrg) return null;

        if (lockedOrg.accountTier === 'LISTING_AND_SOFTWARE') {
          return { organization: lockedOrg, alreadyUpgraded: true as const };
        }

        const [updatedOrg] = await tx
          .update(schema.organizations)
          .set({
            accountTier: 'LISTING_AND_SOFTWARE',
            updatedAt: now,
          })
          .where(eq(schema.organizations.id, authUser.organizationId))
          .returning();

        let finalOrg = updatedOrg;
        if (updatedOrg) {
          try {
            const activation = await activateOwnerTrialIfEligibleTx(createDbSubscriptionTx(tx), {
              organizationId: updatedOrg.id,
              actorUserId: authUser.id,
              actorName: authUser.name,
              now,
            });
            finalOrg = { ...updatedOrg, ...activation.organization };
          } catch {
            // Preserve PILOT / DEMO commercial state if not eligible for standard trial transition
          }
        }

        await recordAuditTx(tx, {
          organizationId: authUser.organizationId,
          actorUserId: authUser.id,
          actorName: authUser.name,
          actorRole: authUser.role,
          action: 'ACCOUNT_TIER_UPGRADED',
          entityType: 'ORGANIZATION',
          entityId: authUser.organizationId,
          metadata: { fromTier: 'LISTING_ONLY', toTier: 'LISTING_AND_SOFTWARE' },
        });

        return { organization: finalOrg, alreadyUpgraded: false as const };
      });

      if (!result) {
        return res.status(404).json({ error: 'Organization not found.' });
      }

      return res.json({
        ok: true,
        alreadyUpgraded: result.alreadyUpgraded,
        organization: result.organization,
        message: result.alreadyUpgraded
          ? 'Your organization already has full Listing + Software access.'
          : 'Upgraded to Listing + Software! Your hostel listing remains free with full software features unlocked.',
      });
    } catch (err) {
      logServerError('account.upgrade_to_software_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Could not upgrade account right now.' });
    }
  });

  router.post('/delete-account/request-otp', authMiddleware, async (req: AuthRequest, res) => {
    try {
      const authUser = req.user!;
      if (authUser.role === 'ADMIN') {
        return res.status(403).json({ error: 'Platform administrator accounts cannot be self-deleted.' });
      }
      if (!(await otpGuard.checkRateLimit(`del-acct:${authUser.id}`, 5, 15 * 60 * 1000))) {
        res.setHeader('Retry-After', '900');
        return res.status(429).json({
          code: 'RATE_LIMITED',
          error: 'Too many account deletion verification requests. Please wait before trying again.',
          retryAfterSeconds: 900,
        });
      }

      const parsed = requestDeleteAccountOtpSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid request' });
      }

      const env = getEnv();
      let otpKeyring: ResetOtpHmacKeyring;
      try {
        otpKeyring = getResetOtpHmacKeyring(env);
      } catch (err) {
        logServerError('account.delete_account_otp_config_invalid', err, {
          req,
          res,
          actorId: authUser.id,
          organizationId: authUser.organizationId,
        });
        return res.status(503).json({ error: 'OTP verification is temporarily unavailable. Please contact support.' });
      }
      if (!deps.sendEmail && !checkEmailConfigured(env)) {
        return res.status(503).json({
          error: 'Verification email delivery is unavailable. Please contact support to delete your account.',
        });
      }

      const currentNow = getNow();
      const outcome = await otpGuard.withLockedUser({ kind: 'id', userId: authUser.id }, async (dbUser, updateUser) => {
        if (!dbUser || !dbUser.isActive) return { kind: 'NOT_FOUND' as const };
        if (!dbUser.email) return { kind: 'NO_EMAIL' as const };
        if (dbUser.passwordHash && !verifyPassword(parsed.data.currentPassword || '', dbUser.passwordHash)) {
          return { kind: 'BAD_PASSWORD' as const };
        }
        const lockout = evaluateAccountLockout({
          failedAttempts: dbUser.deleteAccountFailedAttempts ?? 0,
          lockedUntil: dbUser.deleteAccountLockedUntil ?? null,
          now: currentNow,
        });
        if (lockout.locked) {
          return { kind: 'LOCKED' as const, retryAfterSeconds: lockout.retryAfterSeconds };
        }

        const code = generateSixDigitOtp();
        const codeHash = hashAccountOtp(
          { userId: dbUser.id, otp: code, purpose: ACCOUNT_DELETE_OTP_PURPOSE },
          otpKeyring
        );
        await updateUser({
          deleteAccountCodeHash: codeHash,
          deleteAccountExpiresAt: new Date(currentNow.getTime() + 15 * 60 * 1000),
          deleteAccountFailedAttempts: 0,
          deleteAccountLockedUntil: null,
        });

        return {
          kind: 'SENT' as const,
          userId: dbUser.id,
          email: dbUser.email,
          name: dbUser.name,
          role: dbUser.role,
          code,
        };
      });

      if (outcome.kind === 'NOT_FOUND') return res.status(404).json({ error: 'Account not found' });
      if (outcome.kind === 'NO_EMAIL') {
        return res.status(400).json({
          error: 'Add an email address in Personal Profile first before requesting an account deletion code.',
        });
      }
      if (outcome.kind === 'BAD_PASSWORD') return res.status(400).json({ error: 'Current password is incorrect' });
      if (outcome.kind === 'LOCKED') {
        return formatLockoutResponse(
          res,
          outcome.retryAfterSeconds,
          'Too many failed deletion attempts. Please wait before requesting a new code.'
        );
      }

      const emailPayload = emailTemplates.accountDeletionOtp({
        recipientName: outcome.name,
        email: outcome.email,
        role: outcome.role,
        code: outcome.code,
        expiresMinutes: 15,
      });
      const mailResult = await sendEmail({
        to: outcome.email,
        subject: emailPayload.subject,
        text: emailPayload.text,
        html: emailPayload.html,
      });
      if (!mailResult.sent) {
        await otpGuard.withLockedUser({ kind: 'id', userId: outcome.userId }, async (_dbUser, updateUser) => {
          await updateUser({
            deleteAccountCodeHash: null,
            deleteAccountExpiresAt: null,
          });
        });
        return res.status(503).json({ error: 'Could not send deletion verification email. Please try again.' });
      }

      await recordAudit({
        user: authUser,
        action: 'ACCOUNT_DELETE_OTP_REQUESTED',
        entityType: 'USER',
        entityId: outcome.userId,
      });

      return res.json({
        ok: true,
        otpSent: true,
        deliveryEmail: outcome.email,
        message: `A 6-digit verification code has been sent to ${outcome.email}.`,
      });
    } catch (err) {
      logServerError('account.delete_account_request_otp_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Could not start account deletion verification.' });
    }
  });

  router.post('/delete-account/confirm', authMiddleware, async (req: AuthRequest, res) => {
    try {
      const authUser = req.user!;
      if (authUser.role === 'ADMIN') {
        return res.status(403).json({ error: 'Platform administrator accounts cannot be self-deleted.' });
      }
      if (!(await otpGuard.checkRateLimit(`del-acct-confirm:${authUser.id}`, 10, 15 * 60 * 1000))) {
        return formatLockoutResponse(res, 900, 'Too many deletion verification attempts. Wait before trying again.');
      }

      const env = getEnv();
      let otpKeyring: ResetOtpHmacKeyring;
      try {
        otpKeyring = getResetOtpHmacKeyring(env);
      } catch (err) {
        logServerError('account.delete_account_confirm_otp_config_invalid', err, {
          req,
          res,
          actorId: authUser.id,
          organizationId: authUser.organizationId,
        });
        return res.status(503).json({ error: 'OTP verification is temporarily unavailable.' });
      }

      const parsed = confirmDeleteAccountOtpSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter the 6-digit code and type DELETE' });
      }

      const currentNow = getNow();
      const verification = await otpGuard.withLockedUser({ kind: 'id', userId: authUser.id }, async (dbUser, updateUser) => {
        if (!dbUser || !dbUser.isActive) return { kind: 'INVALID' as const };
        const lockout = evaluateAccountLockout({
          failedAttempts: dbUser.deleteAccountFailedAttempts ?? 0,
          lockedUntil: dbUser.deleteAccountLockedUntil ?? null,
          now: currentNow,
        });
        if (lockout.locked) {
          return { kind: 'LOCKED' as const, retryAfterSeconds: lockout.retryAfterSeconds };
        }

        const isValid = Boolean(
          dbUser.deleteAccountCodeHash &&
            dbUser.deleteAccountExpiresAt &&
            dbUser.deleteAccountExpiresAt.getTime() >= currentNow.getTime() &&
            verifyAccountOtp(
              {
                userId: dbUser.id,
                otp: parsed.data.code,
                storedHash: dbUser.deleteAccountCodeHash,
                purpose: ACCOUNT_DELETE_OTP_PURPOSE,
              },
              otpKeyring
            )
        );
        if (!isValid) {
          const failure = computeNextOtpFailure({
            failedAttempts: dbUser.deleteAccountFailedAttempts ?? 0,
            now: currentNow,
          });
          await updateUser({
            deleteAccountFailedAttempts: failure.failedAttempts,
            deleteAccountLockedUntil: failure.lockedUntil,
            ...(failure.invalidateCode
              ? { deleteAccountCodeHash: null, deleteAccountExpiresAt: null }
              : {}),
          });
          if (failure.retryAfterSeconds > 0) {
            return { kind: 'LOCKED' as const, retryAfterSeconds: failure.retryAfterSeconds };
          }
          return { kind: 'INVALID' as const };
        }

        // Consume OTP and wipe user login in transaction
        return {
          kind: 'VERIFIED' as const,
          userId: dbUser.id,
          organizationId: dbUser.organizationId,
          role: dbUser.role,
          uid: dbUser.uid,
          tokenVersion: dbUser.tokenVersion,
        };
      });

      if (verification.kind === 'LOCKED') {
        return formatLockoutResponse(
          res,
          verification.retryAfterSeconds,
          'Too many incorrect verification attempts. Please wait before trying again.'
        );
      }
      if (verification.kind === 'INVALID') {
        return res.status(400).json({ error: 'Invalid or expired verification code' });
      }

      const deletedEmail = `deleted+${verification.userId}+${currentNow.getTime()}@deleted.local`;
      await database.transaction(async (tx) => {
        await tx
          .update(schema.users)
          .set({
            isActive: false,
            email: deletedEmail,
            uid: null,
            phone: null,
            photoUrl: null,
            passwordHash: null,
            pendingEmail: null,
            pendingEmailCodeHash: null,
            pendingEmailExpiresAt: null,
            pendingPhone: null,
            pendingPhoneCodeHash: null,
            pendingPhoneExpiresAt: null,
            otpCodeHash: null,
            otpExpiresAt: null,
            resetTokenHash: null,
            resetTokenExpiresAt: null,
            deleteAccountCodeHash: null,
            deleteAccountExpiresAt: null,
            deleteAccountFailedAttempts: 0,
            deleteAccountLockedUntil: null,
            tokenVersion: (verification.tokenVersion ?? 1) + 1,
            updatedAt: currentNow,
          })
          .where(eq(schema.users.id, verification.userId));

        await tx
          .update(schema.userSessions)
          .set({ revokedAt: currentNow })
          .where(and(eq(schema.userSessions.userId, verification.userId), isNull(schema.userSessions.revokedAt)));

        if (verification.role === 'TENANT') {
          await tx
            .update(schema.tenants)
            .set({
              userId: null,
              accountLinkStatus: 'NO_ACCOUNT',
              updatedAt: currentNow,
            })
            .where(eq(schema.tenants.userId, verification.userId));
        } else if (verification.role === 'OWNER') {
          const remainingOwners = await tx
            .select({ id: schema.users.id })
            .from(schema.users)
            .where(
              and(
                eq(schema.users.organizationId, verification.organizationId),
                eq(schema.users.role, 'OWNER'),
                eq(schema.users.isActive, true),
                ne(schema.users.id, verification.userId)
              )
            )
            .limit(1);

          if (remainingOwners.length === 0) {
            await tx
              .update(schema.properties)
              .set({
                isPublic: false,
                recordStatus: 'ARCHIVED',
                deletedAt: currentNow,
                updatedAt: currentNow,
              })
              .where(
                and(
                  eq(schema.properties.organizationId, verification.organizationId),
                  isNull(schema.properties.deletedAt)
                )
              );

            await tx
              .update(schema.invitations)
              .set({ revokedAt: currentNow })
              .where(
                and(
                  eq(schema.invitations.organizationId, verification.organizationId),
                  isNull(schema.invitations.acceptedAt),
                  isNull(schema.invitations.revokedAt)
                )
              );

            await tx
              .update(schema.organizations)
              .set({
                subscriptionStatus: 'CANCELLED',
                suspendedAt: currentNow,
                pilotEntitlement: false,
                updatedAt: currentNow,
              })
              .where(eq(schema.organizations.id, verification.organizationId));
          }
        }

        await recordAuditTx(tx, {
          organizationId: verification.organizationId,
          actorUserId: verification.userId,
          actorName: authUser.name,
          actorRole: verification.role,
          action: 'ACCOUNT_DELETED',
          entityType: 'USER',
          entityId: verification.userId,
          metadata: { role: verification.role, deletedAt: currentNow.toISOString() },
        });
      });

      await revokeAllUserSessions(verification.userId, currentNow);
      if (verification.uid) {
        try {
          await revokeFirebaseTokens(verification.uid);
        } catch {
          // Best effort when Firebase isn't configured locally
        }
      }
      clearSessionCookie(req, res);

      return res.json({
        ok: true,
        deleted: true,
        message: 'Your account has been permanently deleted.',
      });
    } catch (err) {
      logServerError('account.delete_account_confirm_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Could not delete account right now.' });
    }
  });

  router.post('/link-google', authMiddleware, async (req: AuthRequest, res) => {
    try {
      const authUser = req.user!;
      if (authUser.role === 'ADMIN') {
        return res.status(403).json({ error: 'Google linking is not supported for administrator accounts.' });
      }
      if (!(await otpGuard.checkRateLimit(`link-google:${authUser.id}`, 10, 15 * 60 * 1000))) {
        return res.status(429).json({ error: 'Too many Google linking attempts. Please wait a few minutes.' });
      }

      const parsed = linkGoogleAccountSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Valid Firebase Google token is required.' });
      }

      let decoded: { uid: string; email?: string; email_verified?: boolean };
      try {
        if (deps.verifyFirebaseToken) {
          decoded = await deps.verifyFirebaseToken(parsed.data.firebaseIdToken);
        } else {
          if (!adminAuth) {
            return res.status(503).json({
              code: 'GOOGLE_AUTH_UNAVAILABLE',
              error: 'Google Sign-In is not configured on this server.',
            });
          }
          decoded = await adminAuth.verifyIdToken(parsed.data.firebaseIdToken, true);
        }
      } catch {
        return res.status(401).json({
          code: 'GOOGLE_TOKEN_INVALID',
          error: 'Google verification failed or expired. Please try again.',
        });
      }

      const googleEmail = String(decoded.email || '').trim().toLowerCase();
      if (decoded.email_verified !== true || !decoded.uid || !googleEmail) {
        return res.status(400).json({
          error: 'Your Google account must have a verified email address.',
        });
      }

      const now = getNow();
      const txOutcome = await database.transaction(async (tx) => {
        const [dbUser] = await tx
          .select()
          .from(schema.users)
          .where(eq(schema.users.id, authUser.id))
          .for('update')
          .limit(1);
        if (!dbUser || !dbUser.isActive) {
          return { kind: 'NOT_FOUND' as const };
        }
        if (dbUser.uid && dbUser.uid !== decoded.uid) {
          return { kind: 'ALREADY_LINKED_OTHER' as const };
        }

        const [uidConflict] = await tx
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(and(eq(schema.users.uid, decoded.uid), ne(schema.users.id, dbUser.id)))
          .limit(1);
        if (uidConflict) {
          return { kind: 'GOOGLE_TAKEN' as const };
        }

        let nextEmail = dbUser.email;
        let emailUpdated = false;
        if (!nextEmail) {
          const [emailConflict] = await tx
            .select({ id: schema.users.id })
            .from(schema.users)
            .where(and(sql`lower(${schema.users.email}) = ${googleEmail}`, ne(schema.users.id, dbUser.id)))
            .limit(1);
          if (emailConflict) {
            return { kind: 'EMAIL_TAKEN' as const };
          }
          nextEmail = googleEmail;
          emailUpdated = true;
        }

        const [updatedUser] = await tx
          .update(schema.users)
          .set({
            uid: decoded.uid,
            email: nextEmail,
            emailVerified: emailUpdated ? true : dbUser.emailVerified,
            updatedAt: now,
          })
          .where(eq(schema.users.id, dbUser.id))
          .returning();

        if (emailUpdated && dbUser.role === 'TENANT') {
          await tx
            .update(schema.tenants)
            .set({ email: googleEmail, updatedAt: now })
            .where(
              and(
                eq(schema.tenants.userId, dbUser.id),
                isNull(schema.tenants.deletedAt),
                or(isNull(schema.tenants.email), eq(schema.tenants.email, ''))
              )
            );
        }

        return {
          kind: 'LINKED' as const,
          user: updatedUser,
          googleEmail,
          emailUpdated,
        };
      });

      if (txOutcome.kind === 'NOT_FOUND') return res.status(404).json({ error: 'Account not found.' });
      if (txOutcome.kind === 'ALREADY_LINKED_OTHER') {
        return res.status(409).json({
          error: 'A different Google account is already linked to this user.',
        });
      }
      if (txOutcome.kind === 'GOOGLE_TAKEN') {
        return res.status(409).json({
          error: 'This Google account is already linked to another PGMantra user.',
        });
      }
      if (txOutcome.kind === 'EMAIL_TAKEN') {
        return res.status(409).json({
          error: 'This Google email already belongs to another PGMantra account.',
        });
      }

      await recordAudit({
        user: authUser,
        action: 'GOOGLE_ACCOUNT_LINKED',
        entityType: 'USER',
        entityId: authUser.id,
        metadata: { emailUpdated: txOutcome.emailUpdated },
      });

      return res.json({
        ok: true,
        hasGoogleAuth: true,
        email: txOutcome.user.email,
        message: 'Google account linked! You can now sign in with Continue with Google anytime.',
      });
    } catch (err) {
      logServerError('account.link_google_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Could not link Google account right now.' });
    }
  });

  return router;
}

export const accountRouter = createAccountRouter();
