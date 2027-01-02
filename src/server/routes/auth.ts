import { Request, Response, Router } from 'express';
import { and, desc, eq, isNull, or, sql } from 'drizzle-orm';
import { db, schema } from '../../db/index.ts';
import { ensureSeeded } from '../../db/seed.ts';
import {
  FORGOT_PASSWORD_UNAVAILABLE_MESSAGE,
  getAuthTestingPolicy,
  isEmailVerificationEnabled,
  isPasswordResetEmailEnabled,
  isSmsOtpEnabled,
} from '../../lib/authPolicy.ts';
import {
  AppUserRole,
  AuthenticatedRole,
  normalizeLoginIdentifier,
  normalizeUserRole,
} from '../../lib/authRoles.ts';
import { computeNextOtpFailure, DEFAULT_MAX_OTP_ATTEMPTS, evaluateAccountLockout } from '../../lib/otpPolicy.ts';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';
import {
  ACCOUNT_OTP_VERIFY_PURPOSE,
  checkRateLimit,
  deriveRateLimitKey,
  generateSixDigitOtp,
  getResetOtpHmacKeyring,
  getSessionSecret,
  hashAccountOtp,
  hashPassword,
  hashPasswordResetOtp,
  isDemoModeEnabled,
  type ResetOtpHmacKeyring,
  verifyAccountOtp,
  verifyPassword,
  verifyPasswordResetOtp,
} from '../../lib/security.ts';
import {
  forgotPasswordSchema,
  loginSchema,
  requestOtpSchema,
  resetPasswordSchema,
  verifyOtpSchema,
} from '../../lib/validation.ts';
import {
  getCookieOptions,
  issueUserSession,
  resolveAuthUser,
  resolveFirebaseSessionUser,
  SESSION_COOKIE_NAME,
} from '../../middleware/auth.ts';
import { logServerError } from '../safeLogger.ts';
import { logAudit } from '../audit.ts';
import { rejectPublicRegistration } from '../publicRegistration.ts';
import { isEmailDeliveryConfigured, sendOutboxEmail, sendTransactionalEmail } from '../mailer.ts';
import { emailTemplates } from '../emailTemplates.ts';
import { validateEmailForAccountFlow } from '../emailValidation.ts';
import { enqueueOutboxNotificationSafe, formatIstTimestamp } from '../transactionalOutbox.ts';
import {
  createDbOtpGuardStore,
  formatLockoutResponse,
  type OtpGuardStore,
  type OtpGuardTransaction,
} from '../otpGuard.ts';
import { adminAuth, revokeFirebaseRefreshTokens } from '../../lib/firebase-admin.ts';

export interface AuthRouterDeps {
  otpGuard?: OtpGuardStore;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
  ensureReady?: () => Promise<void>;
  sendEmail?: typeof sendTransactionalEmail;
  sendOutboxEmail?: typeof sendOutboxEmail;
  isEmailConfigured?: (env?: NodeJS.ProcessEnv) => boolean;
  revokeFirebaseTokens?: typeof revokeFirebaseRefreshTokens;
  resolveAuth?: typeof resolveAuthUser;
  issueSession?: typeof issueUserSession;
  revokeSession?: (userId: number, sessionId: string, now: Date) => Promise<void>;
  revokeAllUserSessions?: (userId: number, now: Date, tx?: OtpGuardTransaction) => Promise<void>;
  loadOrganization?: (organizationId: number) => Promise<typeof schema.organizations.$inferSelect | null>;
  markUserLogin?: (userId: number, now: Date) => Promise<void>;
  recordAudit?: typeof logAudit;
  validateEmail?: typeof validateEmailForAccountFlow;
  enqueueSecurityNotification?: typeof enqueueOutboxNotificationSafe;
  findLoginCandidates?: (identifier: string, normalizedPhone: string) => Promise<(typeof schema.users.$inferSelect)[]>;
}

async function defaultEnsureAppReady(): Promise<void> {
  await ensureSeeded();
}

function serializeSessionUser(u: {
  id: number;
  organizationId: number;
  name: string;
  email: string | null;
  phone: string | null;
  photoUrl?: string | null;
  role: AuthenticatedRole;
  assignedPropertyIds: number[];
}) {
  return {
    id: u.id,
    organizationId: u.organizationId,
    name: u.name,
    email: u.email ?? null,
    phone: u.phone,
    photoUrl: u.photoUrl ?? null,
    role: u.role,
    assignedPropertyIds: Array.isArray(u.assignedPropertyIds) ? u.assignedPropertyIds : [],
  };
}

export function createAuthRouter(deps: AuthRouterDeps = {}) {
  const router = Router();
  const otpGuard = deps.otpGuard ?? createDbOtpGuardStore();
  const getNow = deps.now ?? (() => new Date());
  const getEnv = () => deps.env ?? process.env;
  const ensureReady = deps.ensureReady ?? defaultEnsureAppReady;
  const sendEmail = deps.sendEmail;
  const dispatchOutboxEmail = deps.sendOutboxEmail ?? sendOutboxEmail;
  const isEmailConfigured = deps.isEmailConfigured ?? isEmailDeliveryConfigured;
  const revokeFirebaseTokens = deps.revokeFirebaseTokens ?? revokeFirebaseRefreshTokens;
  const resolveAuth = deps.resolveAuth ?? resolveAuthUser;
  const issueSession = deps.issueSession ?? issueUserSession;
  const revokeSession =
    deps.revokeSession ??
    (async (userId: number, sessionId: string, now: Date) => {
      await db
        .update(schema.userSessions)
        .set({ revokedAt: now })
        .where(
          and(
            eq(schema.userSessions.userId, userId),
            eq(schema.userSessions.sessionId, sessionId)
          )
        );
    });
  const revokeAllUserSessions =
    deps.revokeAllUserSessions ??
    (async (userId: number, now: Date, tx?: OtpGuardTransaction) => {
      const executor = tx ?? db;
      await executor
        .update(schema.userSessions)
        .set({ revokedAt: now })
        .where(and(eq(schema.userSessions.userId, userId), isNull(schema.userSessions.revokedAt)));
    });
  const loadOrganization =
    deps.loadOrganization ??
    (async (organizationId: number) => {
      const [org] = await db
        .select()
        .from(schema.organizations)
        .where(eq(schema.organizations.id, organizationId))
        .limit(1);
      return org ?? null;
    });
  const markUserLogin =
    deps.markUserLogin ??
    (async (userId: number, now: Date) => {
      await db
        .update(schema.users)
        .set({ lastLoginAt: now, updatedAt: now })
        .where(eq(schema.users.id, userId));
    });
  const recordAudit = deps.recordAudit ?? logAudit;
  const validateEmail = deps.validateEmail ?? validateEmailForAccountFlow;
  const findLoginCandidates =
    deps.findLoginCandidates ??
    (async (identifier: string, normalizedPhone: string) =>
      db
        .select()
        .from(schema.users)
        .where(
          normalizedPhone.length === 10
            ? or(eq(schema.users.email, identifier), eq(schema.users.phone, normalizedPhone))
            : eq(schema.users.email, identifier)
        ));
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

  router.get('/config', (_req, res) => {
    const env = getEnv();
    return res.json({
      demoModeEnabled: isDemoModeEnabled(env),
      authPolicy: getAuthTestingPolicy(env),
    });
  });

  router.post('/google/session', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const idToken = authHeader.slice(7).trim();
    if (!idToken) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    try {
      const resolved = await resolveFirebaseSessionUser(idToken);
      if (!resolved) {
        if (adminAuth) {
          try {
            const decoded = await adminAuth.verifyIdToken(idToken, true);
            if (decoded?.uid) {
              const regRows = await db
                .select({
                  status: schema.pendingRegistrations.status,
                  rejectionReason: schema.pendingRegistrations.rejectionReason,
                  propertyId: schema.pendingRegistrations.propertyId,
                })
                .from(schema.pendingRegistrations)
                .where(eq(schema.pendingRegistrations.googleUid, decoded.uid))
                .orderBy(desc(schema.pendingRegistrations.createdAt))
                .limit(1);
              const pendingReg = regRows[0];
              if (pendingReg) {
                const [propRow] = await db
                  .select({ name: schema.properties.name })
                  .from(schema.properties)
                  .where(eq(schema.properties.id, pendingReg.propertyId))
                  .limit(1);
                const hostelLabel = propRow?.name || 'your hostel';
                if (pendingReg.status === 'PENDING') {
                  return res.status(403).json({
                    code: 'REGISTRATION_PENDING',
                    error: `Your self-registration for ${hostelLabel} has not been verified by the hostel owner yet. Please contact your hostel owner to approve it.`,
                  });
                }
                if (pendingReg.status === 'REJECTED') {
                  return res.status(403).json({
                    code: 'REGISTRATION_REJECTED',
                    error: `Your self-registration for ${hostelLabel} was declined${pendingReg.rejectionReason ? `: ${pendingReg.rejectionReason}` : '.'}`,
                  });
                }
              }
            }
          } catch {
            // Fall through to standard 401 when token invalid
          }
        }
        return res.status(401).json({ error: 'Invalid Firebase authentication' });
      }
      if ('authError' in resolved) {
        return res.status(403).json({
          code: resolved.authError.code,
          error: resolved.authError.message,
        });
      }

      await db
        .update(schema.users)
        .set({ lastLoginAt: getNow(), emailVerified: true, updatedAt: getNow() })
        .where(eq(schema.users.id, resolved.user.id));

      const org = await loadOrganization(resolved.user.organizationId);
      if (!org) {
        return res.status(500).json({
          code: 'PROFILE_LOAD_FAILED',
          error: 'Account organization could not be loaded',
        });
      }

      const sessionResult = await issueSession(
        req,
        res,
        {
          id: resolved.user.id,
          organizationId: resolved.user.organizationId,
          role: resolved.user.role,
          tokenVersion: resolved.user.tokenVersion ?? 1,
        },
        undefined,
        'GOOGLE'
      );

      if (resolved.user.email) {
        const loginEmail = emailTemplates.loginSecurityNotification({
          recipientName: resolved.user.name,
          method: 'GOOGLE',
          occurredAt: formatIstTimestamp(getNow()),
          ipAddress: req.ip,
        });
        await enqueueSecurityNotification({
          organizationId: resolved.user.organizationId,
          userId: resolved.user.id,
          channel: 'EMAIL',
          notificationType: 'AUTH_OTP',
          idempotencyKey: `login-sec:${resolved.user.id}:${sessionResult.sessionId}`,
          payloadJson: {
            recipient: resolved.user.email,
            subject: loginEmail.subject,
            text: loginEmail.text,
            html: loginEmail.html,
          },
          now: getNow(),
        });
      }

      return res.json({
        token: sessionResult.cookieOnly ? undefined : sessionResult.token,
        cookieOnly: sessionResult.cookieOnly,
        user: serializeSessionUser(resolved.user),
        organization: org,
      });
    } catch (err) {
      logServerError('auth.google_session_failed', err, { req, res });
      return res.status(500).json({
        code: 'SESSION_CREATE_FAILED',
        error: 'Could not create the Google authentication session',
      });
    }
  });

  router.get('/me', async (req, res) => {
    try {
      await ensureReady();
      const env = getEnv();
      const demoModeEnabled = isDemoModeEnabled(env);
      const authPolicy = getAuthTestingPolicy(env);
      const resolved = await resolveAuth(req);
      if (resolved && 'authError' in resolved) {
        return res.status(403).json({
          code: resolved.authError.code,
          error: resolved.authError.message,
          demoModeEnabled,
          authPolicy,
        });
      }
      const user = resolved?.user ?? null;
      if (!user) {
        return res.json({ user: null, demoModeEnabled, authPolicy });
      }
      const org = await loadOrganization(user.organizationId);
      if (!org) {
        logServerError('auth.me_missing_organization', undefined, {
          req,
          res,
          actorId: user.id,
          organizationId: user.organizationId,
        });
        return res.status(500).json({
          code: 'PROFILE_LOAD_FAILED',
          error: 'Login successful, but your account profile could not be loaded. Please contact support.',
          demoModeEnabled,
          authPolicy,
        });
      }
      return res.json({ user: serializeSessionUser(user), organization: org, demoModeEnabled, authPolicy });
    } catch (err) {
      logServerError('auth.me_failed', err, { req, res });
      return res.status(500).json({ code: 'PROFILE_LOAD_FAILED', error: 'Failed to resolve session' });
    }
  });

  router.post('/register', rejectPublicRegistration);

  router.post('/request-otp', async (req, res) => {
    try {
      const env = getEnv();
      if (!isEmailVerificationEnabled(env)) {
        return res.status(410).json({ error: 'OTP verification is disabled during testing.' });
      }
      let otpKeyring: ResetOtpHmacKeyring;
      try {
        otpKeyring = getResetOtpHmacKeyring(env);
      } catch (err) {
        logServerError('auth.request_otp_config_invalid', err, { req, res });
        return res.status(503).json({ error: 'Verification is temporarily unavailable. Please contact support.' });
      }
      if (!sendEmail && !deps.sendOutboxEmail && !isEmailConfigured(env)) {
        return res.status(503).json({ error: 'Verification email delivery is unavailable. Please contact support.' });
      }

      const ip = req.ip || 'unknown';
      if (!(await otpGuard.checkRateLimit(`request-otp:${ip}`, 10, 15 * 60 * 1000))) {
        res.setHeader('Retry-After', '900');
        return res.status(429).json({
          code: 'RATE_LIMITED',
          error: 'Too many verification code requests. Please wait before trying again.',
          retryAfterSeconds: 900,
        });
      }

      const parsed = requestOtpSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Valid email is required' });
      }

      const emailCheck = await validateEmail(parsed.data.email, { env });
      if (!emailCheck.ok) {
        return res.status(400).json({ code: emailCheck.code, error: emailCheck.error });
      }
      const emailLower = emailCheck.normalizedEmail;
      if (!(await otpGuard.checkRateLimit(`request-otp-acct:${emailLower}`, 5, 15 * 60 * 1000))) {
        return res.json({
          ok: true,
          message: 'If an eligible account matches that email, a 6-digit verification code has been sent.',
        });
      }

      const currentNow = getNow();
      const outcome = await otpGuard.withLockedUser({ kind: 'email', email: emailLower }, async (user, updateUser) => {
        if (!user || !user.isActive) {
          return { kind: 'NOOP' as const };
        }
        if (!(await otpGuard.checkRateLimit(`request-otp-cooldown:user:${user.id}`, 1, 30 * 1000))) {
          return { kind: 'NOOP' as const };
        }
        if (!(await otpGuard.checkRateLimit(`request-otp-acct:user:${user.id}`, 5, 15 * 60 * 1000))) {
          return { kind: 'NOOP' as const };
        }
        const lockout = evaluateAccountLockout({
          failedAttempts: user.otpFailedAttempts,
          lockedUntil: user.otpLockedUntil,
          now: currentNow,
        });
        if (lockout.locked) {
          return { kind: 'NOOP' as const };
        }
        const code = generateSixDigitOtp();
        const codeHash = hashAccountOtp(
          { userId: user.id, otp: code, purpose: ACCOUNT_OTP_VERIFY_PURPOSE },
          otpKeyring
        );
        const otpLockoutExpired =
          (user.otpFailedAttempts ?? 0) >= DEFAULT_MAX_OTP_ATTEMPTS &&
          (!user.otpLockedUntil || user.otpLockedUntil.getTime() <= currentNow.getTime());
        await updateUser({
          otpCodeHash: codeHash,
          otpExpiresAt: new Date(currentNow.getTime() + 15 * 60 * 1000),
          ...(otpLockoutExpired ? { otpFailedAttempts: 0, otpLockedUntil: null } : {}),
        });
        return { kind: 'PREPARED' as const, userId: user.id, name: user.name, email: user.email, code, codeHash };
      });

      if (outcome.kind === 'PREPARED') {
        const rendered = emailTemplates.accountVerificationOtp({
          code: outcome.code,
          recipientName: outcome.name,
          expiresMinutes: 15,
        });
        const emailPayload = {
          to: outcome.email!,
          subject: rendered.subject,
          text: rendered.text,
          html: rendered.html,
        };
        const outboxResult = sendEmail
          ? null
          : await dispatchOutboxEmail(emailPayload);
        const deliverySent = sendEmail
          ? (await sendEmail(emailPayload)).sent
          : outboxResult?.kind === 'accepted';
        if (!deliverySent) {
          await otpGuard.withLockedUser({ kind: 'id', userId: outcome.userId }, async (u, updateUser) => {
            if (u && u.otpCodeHash === outcome.codeHash) {
              await updateUser({ otpCodeHash: null, otpExpiresAt: null });
            }
          });
          logServerError('auth.request_otp_email_delivery_failed', undefined, {
            req,
            res,
            actorId: outcome.userId,
            context: outboxResult ? { outcome: outboxResult.kind } : undefined,
          });
          if (outboxResult) {
            return res.status(503).json({
              code: outboxResult.kind === 'rejected' ? 'EMAIL_DELIVERY_REJECTED' : 'EMAIL_DELIVERY_FAILED',
              error:
                outboxResult.kind === 'rejected'
                  ? 'Verification email was rejected by the mail provider. Please verify email sender configuration or try again later.'
                  : 'Verification email could not be delivered right now. Please try again later.',
            });
          }
        }
      }

      return res.json({
        ok: true,
        message: 'If an eligible account matches that email, a 6-digit verification code has been sent.',
      });
    } catch (err) {
      logServerError('auth.request_otp_failed', err, { req, res });
      return res.status(500).json({ error: 'Failed to send verification code' });
    }
  });

  router.post('/verify-otp', async (req, res) => {
    try {
      const env = getEnv();
      if (!isSmsOtpEnabled(env) && !isEmailVerificationEnabled(env)) {
        return res.status(410).json({ error: 'OTP verification is disabled during testing.' });
      }
      let otpKeyring: ResetOtpHmacKeyring;
      try {
        otpKeyring = getResetOtpHmacKeyring(env);
      } catch (err) {
        logServerError('auth.verify_otp_config_invalid', err, { req, res });
        return res.status(503).json({ error: 'Verification is temporarily unavailable. Please contact support.' });
      }
      const ip = req.ip || 'unknown';
      if (!(await otpGuard.checkRateLimit(`verify-otp:${ip}`, 15, 10 * 60 * 1000))) {
        res.setHeader('Retry-After', '600');
        return res.status(429).json({
          code: 'RATE_LIMITED',
          error: 'Too many OTP attempts. Please wait a few minutes.',
          retryAfterSeconds: 600,
        });
      }

      const parsed = verifyOtpSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid OTP request' });
      }

      const emailLower = parsed.data.email.trim().toLowerCase();
      if (!(await otpGuard.checkRateLimit(`verify-otp-acct:${emailLower}`, 10, 15 * 60 * 1000))) {
        return formatLockoutResponse(res, 900, 'Too many OTP attempts for this account. Please wait and try again.');
      }

      const currentNow = getNow();
      const outcome = await otpGuard.withLockedUser({ kind: 'email', email: emailLower }, async (user, updateUser) => {
        if (!user) {
          return { kind: 'INVALID' as const };
        }
        if (!user.isActive) {
          return { kind: 'DISABLED' as const };
        }
        if (!(await otpGuard.checkRateLimit(`verify-otp-acct:user:${user.id}`, 10, 15 * 60 * 1000))) {
          return { kind: 'RATE_LIMITED' as const };
        }

        const lockout = evaluateAccountLockout({
          failedAttempts: user.otpFailedAttempts,
          lockedUntil: user.otpLockedUntil,
          now: currentNow,
        });
        if (lockout.locked) {
          return { kind: 'LOCKED' as const, retryAfterSeconds: lockout.retryAfterSeconds };
        }

        if (!user.otpCodeHash && (user.otpFailedAttempts ?? 0) >= DEFAULT_MAX_OTP_ATTEMPTS) {
          return { kind: 'INVALID' as const };
        }

        const isCodeValid = Boolean(
          user.otpCodeHash &&
            user.otpExpiresAt &&
            user.otpExpiresAt.getTime() >= currentNow.getTime() &&
            verifyAccountOtp(
              {
                userId: user.id,
                otp: parsed.data.otp,
                storedHash: user.otpCodeHash,
                purpose: ACCOUNT_OTP_VERIFY_PURPOSE,
              },
              otpKeyring
            )
        );
        if (!isCodeValid) {
          const failure = computeNextOtpFailure({
            failedAttempts: user.otpFailedAttempts,
            now: currentNow,
          });
          await updateUser({
            otpFailedAttempts: failure.failedAttempts,
            otpLockedUntil: failure.lockedUntil,
            ...(failure.invalidateCode ? { otpCodeHash: null, otpExpiresAt: null } : {}),
          });
          if (failure.retryAfterSeconds > 0) {
            return { kind: 'LOCKED' as const, retryAfterSeconds: failure.retryAfterSeconds };
          }
          return { kind: 'INVALID' as const };
        }

        const verifiedUser = await updateUser({
          emailVerified: true,
          otpCodeHash: null,
          otpExpiresAt: null,
          otpFailedAttempts: 0,
          otpLockedUntil: null,
          lastLoginAt: currentNow,
        });
        return { kind: 'SUCCESS' as const, user: verifiedUser };
      });

      if (outcome.kind === 'RATE_LIMITED') {
        return formatLockoutResponse(res, 900, 'Too many OTP attempts for this account. Please wait and try again.');
      }
      if (outcome.kind === 'DISABLED') {
        return res.status(403).json({
          code: 'ACCOUNT_DISABLED',
          error: 'This account has been deactivated. Please contact your administrator.',
        });
      }
      if (outcome.kind === 'LOCKED') {
        return formatLockoutResponse(
          res,
          outcome.retryAfterSeconds,
          'Too many incorrect verification attempts. Please wait before trying again.'
        );
      }
      if (outcome.kind === 'INVALID') {
        return res.status(400).json({ error: 'Invalid or expired 6-digit verification code' });
      }

      const verifiedUser = outcome.user;
      const verifiedRole: AppUserRole = normalizeUserRole(verifiedUser.role) ?? 'TENANT';

      await recordAudit({
        user: serializeSessionUser({ ...verifiedUser, role: verifiedRole }),
        action: 'TENANT_OTP_VERIFIED',
        entityType: 'USER',
        entityId: verifiedUser.id,
      });

      const org = await loadOrganization(verifiedUser.organizationId);

      const { token, cookieOnly } = await issueSession(req, res, {
        id: verifiedUser.id,
        organizationId: verifiedUser.organizationId,
        role: verifiedRole,
        tokenVersion: verifiedUser.tokenVersion ?? 1,
      });

      return res.json({
        token: cookieOnly ? undefined : token,
        cookieOnly,
        user: serializeSessionUser({ ...verifiedUser, role: verifiedRole }),
        organization: org || null,
      });
    } catch (err) {
      logServerError('auth.verify_otp_failed', err, { req, res });
      return res.status(500).json({ error: 'OTP verification failed' });
    }
  });

  router.post('/forgot-password', async (req, res) => {
    try {
      await ensureReady();
      const env = getEnv();
      if (!isPasswordResetEmailEnabled(env) || !isEmailConfigured(env)) {
        return res.status(503).json({
          ok: false,
          unavailable: true,
          error: FORGOT_PASSWORD_UNAVAILABLE_MESSAGE,
        });
      }
      let resetOtpKeyring: ResetOtpHmacKeyring;
      try {
        resetOtpKeyring = getResetOtpHmacKeyring(env);
      } catch (err) {
        logServerError('auth.forgot_password_otp_config_invalid', err, { req, res });
        return res.status(503).json({
          ok: false,
          unavailable: true,
          error: FORGOT_PASSWORD_UNAVAILABLE_MESSAGE,
        });
      }
      const ip = req.ip || 'unknown';
      if (!(await otpGuard.checkRateLimit(`forgot-pwd:${ip}`, 10, 15 * 60 * 1000))) {
        res.setHeader('Retry-After', '900');
        return res.status(429).json({
          code: 'RATE_LIMITED',
          error: 'Too many reset requests. Please try again later.',
          retryAfterSeconds: 900,
        });
      }

      const parsed = forgotPasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid identifier' });
      }

      const { identifier, normalizedPhone } = normalizeLoginIdentifier(parsed.data.identifier);
      const accountIdentifier = identifier.includes('@')
        ? `email:${identifier}`
        : normalizedPhone.length === 10
          ? `phone:${normalizedPhone}`
          : `identifier:${identifier}`;
      const genericAccepted = () =>
        res.json({
          ok: true,
          message: 'If an account matches that email or mobile number, a 6-digit reset code has been sent.',
        });
      if (
        !(await otpGuard.checkRateLimit(
          deriveRateLimitKey('forgot-password-account', accountIdentifier, getSessionSecret(env)),
          3,
          15 * 60 * 1000
        ))
      ) {
        return genericAccepted();
      }

      const currentNow = getNow();
      const outcome = await otpGuard.withLockedUser(
        { kind: 'identifier', identifier, normalizedPhone },
        async (user, updateUser) => {
          if (!user) {
            return { kind: 'NOOP' as const };
          }
          if (
            !(await otpGuard.checkRateLimit(
              deriveRateLimitKey('forgot-password-user', String(user.id), getSessionSecret(env)),
              3,
              15 * 60 * 1000
            ))
          ) {
            return { kind: 'NOOP' as const };
          }
          if (!user.isActive) {
            return { kind: 'NOOP' as const };
          }
          if (!user.email) {
            return { kind: 'PHONE_ONLY_NO_EMAIL' as const };
          }
          if (user.emailVerified === false) {
            return { kind: 'NOOP' as const };
          }

          // Preserve active reset lockout without leaking account existence or clearing attempts
          const lockout = evaluateAccountLockout({
            failedAttempts: user.resetFailedAttempts,
            lockedUntil: user.resetLockedUntil,
            now: currentNow,
          });
          if (lockout.locked) {
            return { kind: 'NOOP' as const };
          }

          const code = generateSixDigitOtp();
          const codeHash = hashPasswordResetOtp({ userId: user.id, otp: code }, resetOtpKeyring);
          const resetLockoutExpired =
            (user.resetFailedAttempts ?? 0) >= DEFAULT_MAX_OTP_ATTEMPTS &&
            (!user.resetLockedUntil || user.resetLockedUntil.getTime() <= currentNow.getTime());
          await updateUser({
            resetTokenHash: codeHash,
            resetTokenExpiresAt: new Date(currentNow.getTime() + 15 * 60 * 1000),
            ...(resetLockoutExpired
              ? { resetFailedAttempts: 0, resetLockedUntil: null }
              : {}),
          });
          return { kind: 'PREPARED' as const, userId: user.id, name: user.name, email: user.email, code, codeHash };
        }
      );

      if (outcome.kind === 'PHONE_ONLY_NO_EMAIL') {
        return res.status(400).json({
          code: 'PHONE_ONLY_RESET_HELP',
          error:
            'This account uses a mobile number without a verified email on file. Please ask your hostel owner to reset your password from Settings.',
        });
      }

      if (outcome.kind === 'PREPARED') {
        const prepared = outcome;
        const rendered = emailTemplates.passwordResetOtp({
          code: prepared.code,
          recipientName: prepared.name,
          expiresMinutes: 15,
        });
        const emailPayload = {
          to: prepared.email!,
          subject: rendered.subject,
          text: rendered.text,
          html: rendered.html,
        };
        const outboxResult = sendEmail
          ? null
          : await dispatchOutboxEmail(emailPayload);
        const deliverySent = sendEmail
          ? (await sendEmail(emailPayload)).sent
          : outboxResult?.kind === 'accepted';
        if (!deliverySent) {
          await otpGuard.withLockedUser({ kind: 'id', userId: prepared.userId }, async (u, updateUser) => {
            if (u && u.resetTokenHash === prepared.codeHash) {
              await updateUser({ resetTokenHash: null, resetTokenExpiresAt: null });
            }
          });
          logServerError('auth.forgot_password_email_delivery_failed', undefined, {
            req,
            res,
            actorId: prepared.userId,
            context: outboxResult ? { outcome: outboxResult.kind } : undefined,
          });
          if (outboxResult) {
            return res.status(503).json({
              code: outboxResult.kind === 'rejected' ? 'EMAIL_DELIVERY_REJECTED' : 'EMAIL_DELIVERY_FAILED',
              error:
                outboxResult.kind === 'rejected'
                  ? 'Password reset email was rejected by the mail provider. Please verify email sender configuration or try again later.'
                  : 'Password reset email could not be delivered right now. Please try again later.',
            });
          }
        }
      }

      return res.json({
        ok: true,
        message: 'If an account matches that email or mobile number, a 6-digit reset code has been sent.',
      });
    } catch (err) {
      logServerError('auth.forgot_password_failed', err, { req, res });
      return res.status(500).json({ error: 'Failed to initiate password reset' });
    }
  });

  router.post('/reset-password', async (req, res) => {
    try {
      const env = getEnv();
      if (!isPasswordResetEmailEnabled(env) || !isEmailConfigured(env)) {
        return res.status(503).json({ error: FORGOT_PASSWORD_UNAVAILABLE_MESSAGE });
      }
      let resetOtpKeyring: ResetOtpHmacKeyring;
      try {
        resetOtpKeyring = getResetOtpHmacKeyring(env);
      } catch (err) {
        logServerError('auth.reset_password_otp_config_invalid', err, { req, res });
        return res.status(503).json({ error: FORGOT_PASSWORD_UNAVAILABLE_MESSAGE });
      }
      const ip = req.ip || 'unknown';
      if (!(await otpGuard.checkRateLimit(`reset-pwd:${ip}`, 15, 15 * 60 * 1000))) {
        res.setHeader('Retry-After', '900');
        return res.status(429).json({
          code: 'RATE_LIMITED',
          error: 'Too many reset attempts. Please try again shortly.',
          retryAfterSeconds: 900,
        });
      }

      const parsed = resetPasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid reset request' });
      }

      const { identifier, normalizedPhone } = normalizeLoginIdentifier(parsed.data.identifier);
      const accountIdentifier = identifier.includes('@')
        ? `email:${identifier}`
        : normalizedPhone.length === 10
          ? `phone:${normalizedPhone}`
          : `identifier:${identifier}`;
      if (
        !(await otpGuard.checkRateLimit(
          deriveRateLimitKey('reset-password-account', accountIdentifier, getSessionSecret(env)),
          10,
          15 * 60 * 1000
        ))
      ) {
        return res.status(400).json({ error: 'Invalid or expired reset code' });
      }

      const currentNow = getNow();
      const outcome = await otpGuard.withLockedUser(
        { kind: 'identifier', identifier, normalizedPhone },
        async (user, updateUser, tx) => {
          if (!user) {
            return { kind: 'INVALID' as const };
          }
          if (
            !(await otpGuard.checkRateLimit(
              deriveRateLimitKey('reset-password-user', String(user.id), getSessionSecret(env)),
              10,
              15 * 60 * 1000
            ))
          ) {
            return { kind: 'INVALID' as const };
          }
          if (!user.isActive) {
            return { kind: 'INVALID' as const };
          }

          const lockout = evaluateAccountLockout({
            failedAttempts: user.resetFailedAttempts,
            lockedUntil: user.resetLockedUntil,
            now: currentNow,
          });
          if (lockout.locked) {
            return { kind: 'INVALID' as const };
          }

          if (!user.resetTokenHash && (user.resetFailedAttempts ?? 0) >= DEFAULT_MAX_OTP_ATTEMPTS) {
            return { kind: 'INVALID' as const };
          }

          const isCodeValid = Boolean(
            user.resetTokenHash &&
              user.resetTokenExpiresAt &&
              user.resetTokenExpiresAt.getTime() >= currentNow.getTime() &&
              verifyPasswordResetOtp(
                { userId: user.id, otp: parsed.data.code, storedHash: user.resetTokenHash },
                resetOtpKeyring
              )
          );
          if (!isCodeValid) {
            const failure = computeNextOtpFailure({
              failedAttempts: user.resetFailedAttempts,
              now: currentNow,
            });
            await updateUser({
              resetFailedAttempts: failure.failedAttempts,
              resetLockedUntil: failure.lockedUntil,
              ...(failure.invalidateCode ? { resetTokenHash: null, resetTokenExpiresAt: null } : {}),
            });
            if (failure.retryAfterSeconds > 0) {
              return { kind: 'INVALID' as const };
            }
            return { kind: 'INVALID' as const };
          }

          if (user.uid) {
            const firebaseRevocation = await revokeFirebaseTokens(user.uid);
            if (!firebaseRevocation.ok) {
              return { kind: 'FIREBASE_FAILED' as const };
            }
          }

          const nextVersion = (user.tokenVersion ?? 1) + 1;
          const updatedUser = await updateUser({
            passwordHash: hashPassword(parsed.data.newPassword),
            resetTokenHash: null,
            resetTokenExpiresAt: null,
            resetFailedAttempts: 0,
            resetLockedUntil: null,
            emailVerified: true,
            tokenVersion: nextVersion,
          });
          await revokeAllUserSessions(updatedUser.id, currentNow, tx);
          return { kind: 'SUCCESS' as const, user: updatedUser };
        }
      );

      if (outcome.kind === 'INVALID') {
        return res.status(400).json({ error: 'Invalid or expired reset code' });
      }
      if (outcome.kind === 'FIREBASE_FAILED') {
        return res.status(503).json({
          code: 'FIREBASE_REVOCATION_FAILED',
          error: 'Could not revoke Firebase credentials. The password was not reset.',
        });
      }

      const resetUser = outcome.user;

      const resetRole = (normalizeUserRole(resetUser.role) ??
        (resetUser.role === 'ADMIN' ? 'ADMIN' : null)) as AuthenticatedRole | null;
      if (resetRole) {
        await recordAudit({
          user: serializeSessionUser({ ...resetUser, role: resetRole }),
          action: 'PASSWORD_RESET',
          entityType: 'USER',
          entityId: resetUser.id,
        });
      }

      if (resetUser.email) {
        await enqueueSecurityNotification({
          organizationId: resetUser.organizationId,
          userId: resetUser.id,
          channel: 'EMAIL',
          notificationType: 'PASSWORD_RESET',
          idempotencyKey: `pwd-reset-alert:${resetUser.id}:${resetUser.tokenVersion ?? 1}`,
          payloadJson: {
            recipient: resetUser.email,
            recipientName: resetUser.name,
            changedAt: formatIstTimestamp(currentNow),
            actionLabelText: 'Your PGMantra password was reset',
          },
          now: currentNow,
        });
      }

      return res.json({
        ok: true,
        message: 'Password updated successfully. You can now sign in with your new password.',
      });
    } catch (err) {
      logServerError('auth.reset_password_failed', err, { req, res });
      return res.status(500).json({ error: 'Failed to reset password' });
    }
  });

  router.post('/login', async (req, res) => {
    try {
      await ensureReady();
      const ip = req.ip || 'unknown';

      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          code: 'INVALID_INPUT',
          error: parsed.error.issues[0]?.message || 'Invalid credentials format',
        });
      }

      const { identifier, normalizedPhone } = normalizeLoginIdentifier(parsed.data.identifier);
      if (
        !(await otpGuard.checkRateLimit(`login:${ip}:${identifier}`, 25, 10 * 60 * 1000)) ||
        !(await otpGuard.checkRateLimit(`login-ip:${ip}`, 150, 10 * 60 * 1000))
      ) {
        return res.status(429).json({
          code: 'RATE_LIMITED',
          error: 'Too many login attempts. Please wait a few minutes.',
        });
      }

      const candidates = await findLoginCandidates(identifier, normalizedPhone);

      if (candidates.length === 0) {
        if (!deps.findLoginCandidates) {
          const regMatches = await db
            .select({
              id: schema.pendingRegistrations.id,
              status: schema.pendingRegistrations.status,
              passwordHash: schema.pendingRegistrations.passwordHash,
              rejectionReason: schema.pendingRegistrations.rejectionReason,
              propertyId: schema.pendingRegistrations.propertyId,
            })
            .from(schema.pendingRegistrations)
            .where(
              normalizedPhone.length === 10
                ? or(
                    eq(schema.pendingRegistrations.phone, normalizedPhone),
                    sql`lower(trim(${schema.pendingRegistrations.email})) = ${identifier}`
                  )
                : sql`lower(trim(${schema.pendingRegistrations.email})) = ${identifier}`
            )
            .orderBy(desc(schema.pendingRegistrations.createdAt))
            .limit(5);

          const matchedReg = regMatches.find(
            (r) => r.passwordHash && verifyPassword(parsed.data.password, r.passwordHash)
          );
          if (matchedReg) {
            const [propRow] = await db
              .select({ name: schema.properties.name })
              .from(schema.properties)
              .where(eq(schema.properties.id, matchedReg.propertyId))
              .limit(1);
            const hostelLabel = propRow?.name || 'your hostel';
            if (matchedReg.status === 'PENDING') {
              return res.status(403).json({
                code: 'REGISTRATION_PENDING',
                error: `Your registration for ${hostelLabel} has not been verified by the hostel owner yet. Please contact your hostel owner to approve it.`,
              });
            }
            if (matchedReg.status === 'REJECTED') {
              return res.status(403).json({
                code: 'REGISTRATION_REJECTED',
                error: `Your registration for ${hostelLabel} was declined${matchedReg.rejectionReason ? `: ${matchedReg.rejectionReason}` : '.'}`,
              });
            }
          }
        }
        return res.status(401).json({
          code: 'INVALID_CREDENTIALS',
          error: 'Invalid email/mobile number or password',
        });
      }

      // Prioritize exact email match before phone matches, and active accounts before inactive ones
      const sortedCandidates = [...candidates].sort((a, b) => {
        const aExactEmail = (a.email ?? '').toLowerCase() === identifier ? 0 : 1;
        const bExactEmail = (b.email ?? '').toLowerCase() === identifier ? 0 : 1;
        if (aExactEmail !== bExactEmail) return aExactEmail - bExactEmail;
        if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
        return a.id - b.id;
      });

      const passwordMatchedUser = sortedCandidates.find((u) => verifyPassword(parsed.data.password, u.passwordHash));

      if (!passwordMatchedUser) {
        const primaryCandidate = sortedCandidates[0];
        if (sortedCandidates.every((u) => !u.isActive)) {
          return res.status(403).json({
            code: 'ACCOUNT_DISABLED',
            error: 'This account has been deactivated. Please contact your administrator.',
          });
        }
        if (primaryCandidate && !primaryCandidate.passwordHash && sortedCandidates.every((u) => !u.passwordHash)) {
          return res.status(403).json({
            code: 'PASSWORD_NOT_SET',
            error:
              'No password is set on this account yet. Sign in with Google or ask your administrator to set a temporary password.',
          });
        }
        return res.status(401).json({
          code: 'INVALID_CREDENTIALS',
          error: 'Invalid email/mobile number or password',
        });
      }

      if (
        passwordMatchedUser.role !== 'OWNER' &&
        passwordMatchedUser.role !== 'MANAGER' &&
        passwordMatchedUser.role !== 'TENANT' &&
        passwordMatchedUser.role !== 'ADMIN'
      ) {
        return res.status(403).json({
          code: 'ADMIN_DISABLED',
          error: 'Invalid email/mobile number or password',
        });
      }

      const matchedRole: AuthenticatedRole = passwordMatchedUser.role;

      if (matchedRole === 'ADMIN') {
        const [platformOrganization] = await db
          .select({ slug: schema.organizations.slug })
          .from(schema.organizations)
          .where(eq(schema.organizations.id, passwordMatchedUser.organizationId))
          .limit(1);
        if (platformOrganization?.slug !== PLATFORM_ORG_SLUG) {
          return res.status(401).json({ code: 'INVALID_CREDENTIALS', error: 'Invalid email/mobile number or password' });
        }
      }

      if (!passwordMatchedUser.isActive) {
        return res.status(403).json({
          code: 'ACCOUNT_DISABLED',
          error: 'This account has been deactivated. Please contact your administrator.',
        });
      }

      if (
        isEmailVerificationEnabled(getEnv()) &&
        (matchedRole === 'OWNER' || matchedRole === 'MANAGER' || matchedRole === 'TENANT') &&
        passwordMatchedUser.email !== null &&
        passwordMatchedUser.emailVerified === false
      ) {
        return res.status(403).json({
          code: 'EMAIL_NOT_VERIFIED',
          error: 'Please verify your email address before accessing your account.',
          requiresOtp: true,
          email: passwordMatchedUser.email,
        });
      }

      // Authentication succeeded; load profile/workspace separately so profile failures
      // are never misreported as invalid credentials.
      let org: typeof schema.organizations.$inferSelect | null = null;
      try {
        await markUserLogin(passwordMatchedUser.id, getNow());

        org = await loadOrganization(passwordMatchedUser.organizationId);
      } catch (profileErr) {
        logServerError('auth.login_profile_load_failed', profileErr, {
          req,
          res,
          actorId: passwordMatchedUser.id,
          organizationId: passwordMatchedUser.organizationId,
        });
        return res.status(500).json({
          code: 'PROFILE_LOAD_FAILED',
          error: 'Login successful, but your account profile could not be loaded. Please contact support.',
        });
      }

      if (!org) {
        logServerError('auth.login_missing_organization', undefined, {
          req,
          res,
          actorId: passwordMatchedUser.id,
          organizationId: passwordMatchedUser.organizationId,
        });
        return res.status(500).json({
          code: 'PROFILE_LOAD_FAILED',
          error: 'Login successful, but your account profile could not be loaded. Please contact support.',
        });
      }

      let sessionResult: { token: string; cookieOnly: boolean; sessionId: string };
      try {
        sessionResult = await issueSession(req, res, {
          id: passwordMatchedUser.id,
          organizationId: passwordMatchedUser.organizationId,
          role: matchedRole,
          tokenVersion: passwordMatchedUser.tokenVersion ?? 1,
        });
      } catch (sessionErr) {
        logServerError('auth.login_session_create_failed', sessionErr, {
          req,
          res,
          actorId: passwordMatchedUser.id,
          organizationId: passwordMatchedUser.organizationId,
        });
        return res.status(500).json({
          code: 'SESSION_CREATE_FAILED',
          error: 'Could not start your session due to a server database error. Please try again.',
        });
      }

      return res.json({
        token: sessionResult.cookieOnly ? undefined : sessionResult.token,
        cookieOnly: sessionResult.cookieOnly,
        user: serializeSessionUser({ ...passwordMatchedUser, role: matchedRole }),
        organization: org,
      });
    } catch (err) {
      logServerError('auth.login_failed', err, { req, res });
      return res.status(500).json({ code: 'AUTH_SERVER_ERROR', error: 'Login failed due to a server error' });
    }
  });

  router.post('/demo', async (req, res) => {
    try {
      const env = getEnv();
      if (env.NODE_ENV === 'production' || !isDemoModeEnabled(env)) {
        return res.status(403).json({ error: 'Demo mode is disabled in this environment.' });
      }
      await ensureReady();
      const requestedRole = String(req.body?.role || 'OWNER').toUpperCase();
      const targetEmail =
        requestedRole === 'TENANT'
          ? 'aarav.k@pgdesk.in'
          : requestedRole === 'MANAGER'
            ? 'manager@pgdesk.in'
            : 'owner@pgdesk.in';

      const found = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.email, targetEmail))
        .limit(1);

      const user = found[0];
      if (!user) {
        return res.status(404).json({ error: 'Demo account not found' });
      }

      await db
        .update(schema.users)
        .set({ lastLoginAt: getNow(), updatedAt: getNow() })
        .where(eq(schema.users.id, user.id));

      const org = await loadOrganization(user.organizationId);

      const demoRole: AppUserRole =
        user.role === 'MANAGER' || user.role === 'TENANT' ? user.role : 'OWNER';
      const { token, cookieOnly } = await issueSession(req, res, {
        id: user.id,
        organizationId: user.organizationId,
        role: demoRole,
        tokenVersion: user.tokenVersion ?? 1,
      });

      return res.json({
        token: cookieOnly ? undefined : token,
        cookieOnly,
        user: serializeSessionUser({ ...user, role: demoRole }),
        organization: org || null,
      });
    } catch (err) {
      logServerError('auth.demo_failed', err, { req, res });
      return res.status(500).json({ error: 'Failed to start demo session' });
    }
  });

  router.post('/logout', async (req: Request, res: Response) => {
    try {
      const hasLogoutCredential =
        Boolean(
          req.headers.authorization?.startsWith('Bearer ') ||
            req.headers.cookie?.includes(`${SESSION_COOKIE_NAME}=`)
        );
      const resolved = await resolveAuth(req);
      if (hasLogoutCredential && !resolved) {
        clearSessionCookie(req, res);
        return res.json({
          ok: true,
          code: 'SESSION_NOT_FOUND',
          error: 'The application session is invalid or has already been revoked.',
        });
      }
      if (resolved && !('authError' in resolved) && resolved.sessionId) {
        await revokeSession(resolved.user.id, resolved.sessionId, getNow());
      }
    } catch (err) {
      logServerError('auth.logout_failed', err, { req, res });
      clearSessionCookie(req, res);
      return res.status(500).json({ error: 'Session revocation failed. Please retry logout.' });
    }

    clearSessionCookie(req, res);
    return res.json({ ok: true });
  });

  router.post('/logout-all', async (req: Request, res: Response) => {
    try {
      const resolved = await resolveAuth(req);
      if (!resolved) {
        clearSessionCookie(req, res);
        return res.status(401).json({ error: 'Authentication required' });
      }
      if ('authError' in resolved) {
        clearSessionCookie(req, res);
        return res.status(403).json({
          code: resolved.authError.code,
          error: resolved.authError.message,
        });
      }

      const currentNow = getNow();
      const outcome = await otpGuard.withLockedUser({ kind: 'id', userId: resolved.user.id }, async (dbUser, updateUser, tx) => {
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
        await revokeAllUserSessions(dbUser.id, currentNow, tx);
        return { kind: 'SUCCESS' as const, userId: dbUser.id };
      });

      if (outcome.kind === 'NOT_FOUND') {
        clearSessionCookie(req, res);
        return res.status(401).json({ error: 'Authentication required' });
      }
      if (outcome.kind === 'FIREBASE_FAILED') {
        return res.status(503).json({
          code: 'FIREBASE_REVOCATION_FAILED',
          error: 'Could not revoke Firebase credentials. Sessions were not revoked.',
        });
      }

      clearSessionCookie(req, res);

      await recordAudit({
        user: resolved.user,
        action: 'ALL_SESSIONS_REVOKED',
        entityType: 'USER',
        entityId: outcome.userId,
      });

      return res.json({
        ok: true,
        message: 'All active sessions have been logged out.',
      });
    } catch (err) {
      logServerError('auth.logout_all_failed', err, { req, res });
      return res.status(500).json({ error: 'Failed to log out all sessions' });
    }
  });

  return router;
}

export const authRouter = createAuthRouter();
