import '../../helpers/safeEnv.ts';
import { Router, type Request, type Response } from 'express';
import {
  canAdminResetUserPassword,
  FORGOT_PASSWORD_UNAVAILABLE_MESSAGE,
  shouldRequireCurrentPasswordOnUpdate,
} from '../../../../src/lib/authPolicy.ts';
import { normalizeLoginIdentifier, normalizeUserRole, type AppUserRole, type AuthenticatedRole } from '../../../../src/lib/authRoles.ts';
import {
  canLinkTenantAccount,
  isInvitationActive,
  matchesInvitationTarget,
  normalizeInvitationEmail,
} from '../../../../src/lib/invitationPolicy.ts';
import { PLATFORM_ORG_SLUG } from '../../../../src/lib/platformAuth.ts';
import {
  ACCOUNT_OTP_VERIFY_PURPOSE,
  createInvitationToken,
  EMAIL_CHANGE_OTP_PURPOSE,
  generateSixDigitOtp,
  hashAccountOtp,
  hashPassword,
  hashPasswordResetOtp,
  hashToken,
  PHONE_CHANGE_OTP_PURPOSE,
  verifyAccountOtp,
  verifyPassword,
  verifyPasswordResetOtp,
} from '../../../../src/lib/security.ts';
import { sanitizeNotificationPrefs } from '../../../../src/lib/studentPortalHelpers.ts';
import {
  adminResetPasswordSchema,
  changePasswordSchema,
  confirmCodeSchema,
  forgotPasswordSchema,
  invitationAcceptSchema,
  loginSchema,
  requestEmailChangeSchema,
  requestPhoneChangeSchema,
  resetPasswordSchema,
  setOrResetPasswordSchema,
  updateAccountProfileSchema,
  updateNotificationPrefsSchema,
  updateRentReminderConsentSchema,
  verifyOtpSchema,
} from '../../../../src/lib/validation.ts';
import {
  GOOGLE_DEMO_ACCESS_REQUIRED_CODE,
  GOOGLE_DEMO_ACCESS_REQUIRED_MESSAGE,
  SESSION_COOKIE_NAME,
  type AuthRequest,
} from '../../../../src/middleware/auth.ts';
import { isLogbookAutomationActive } from '../../../../src/server/logbookSetupPolicy.ts';
import { rejectPublicRegistration } from '../../../../src/server/publicRegistration.ts';
import type { HarnessContext } from '../context.ts';

function normalizePhone10(raw: string | null | undefined): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  return digits.slice(-10);
}

export function createAuthRouters(ctx: HarnessContext) {
  const authRouter = Router();
  const accountRouter = Router();
  const adminRouter = Router();
  const invitationsRouter = Router();

  function buildInvitationUrl(token: string): string {
    return `http://127.0.0.1:3000/accept-invitation#${new URLSearchParams({ token }).toString()}`;
  }

  async function deliverInvitationEmailOrUrl(params: {
    name: string;
    email: string;
    role: AppUserRole;
    token: string;
    organizationId: number;
  }): Promise<{ invitationUrl?: string }> {
    const url = buildInvitationUrl(params.token);
    if (!ctx.flags.resendConfigured) {
      return { invitationUrl: url };
    }
    const now = ctx.clock.now();
    const subject = 'Your PGDesk invitation';
    const html = `<p>Hello ${params.name},</p><p>You have been invited as ${params.role}.</p><p><a href="${url}">Accept invitation</a></p>`;
    const text = `Hello ${params.name}, accept your ${params.role} invitation: ${url}`;
    const sent = await ctx.providers.resend.send({
      to: params.email,
      from: `${ctx.secrets.resendFromName} <${ctx.secrets.resendFromEmail}>`,
      subject,
      html,
      text,
      templateName: params.role === 'OWNER' ? 'OWNER_INVITATION' : 'TENANT_INVITATION',
      idempotencyKey: `invite:${hashToken(params.token)}`,
      now,
    });
    ctx.store.insertOutboxIdempotent({
      organizationId: params.organizationId,
      propertyId: null,
      tenantId: null,
      invoiceId: null,
      channel: 'EMAIL',
      notificationType: params.role === 'OWNER' ? 'OWNER_INVITATION' : 'TENANT_INVITATION',
      idempotencyKey: `invite:${hashToken(params.token)}`,
      recipient: params.email,
      payload: { subject, templateName: params.role === 'OWNER' ? 'OWNER_INVITATION' : 'TENANT_INVITATION' },
      payloadJson: { subject },
      status: 'SENT',
      attemptCount: 1,
      nextAttemptAt: now,
      providerMessageId: sent.messageId,
      sentAt: now,
      deliveredAt: null,
      readAt: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    });
    return { invitationUrl: url };
  }

  // ---------- /api/auth ----------
  authRouter.get('/config', (_req, res) => {
    return res.json({
      demoModeEnabled: ctx.isDemoEnabled(),
      authPolicy: ctx.getAuthPolicy(),
    });
  });

  authRouter.post('/register', rejectPublicRegistration);

  authRouter.post('/google/session', async (req: Request, res: Response) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const idToken = authHeader.slice(7).trim();
    if (!idToken) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const resolution = await ctx.providers.firebase.resolveAccount(idToken, {
      async findByUid(uid) {
        return ctx.store.users.find((u) => u.uid === uid) ?? null;
      },
      async findByEmail(email) {
        return ctx.store.users.find((u) => u.email.toLowerCase() === email.toLowerCase()) ?? null;
      },
      async linkUnlinkedAccount(userId, email, uid) {
        const user = ctx.store.users.find(
          (u) =>
            u.id === userId &&
            u.email.toLowerCase() === email.toLowerCase() &&
            u.uid === null &&
            u.isActive &&
            (u.role === 'OWNER' || u.role === 'MANAGER' || u.role === 'TENANT')
        );
        if (!user) return null;
        user.uid = uid;
        user.updatedAt = ctx.clock.now();
        return user;
      },
    });

    if (!resolution) {
      return res.status(401).json({ error: 'Invalid Firebase authentication' });
    }
    if (resolution.kind === 'REJECTED') {
      return res.status(403).json({
        code: GOOGLE_DEMO_ACCESS_REQUIRED_CODE,
        error: GOOGLE_DEMO_ACCESS_REQUIRED_MESSAGE,
      });
    }

    const account = resolution.account;
    const dbUser = ctx.store.users.find((u) => u.id === account.id);
    if (!dbUser || !dbUser.isActive) {
      return res.status(403).json({
        code: GOOGLE_DEMO_ACCESS_REQUIRED_CODE,
        error: GOOGLE_DEMO_ACCESS_REQUIRED_MESSAGE,
      });
    }
    if (ctx.flags.emailVerificationEnabled && dbUser.role === 'TENANT' && !dbUser.emailVerified) {
      return res.status(403).json({
        code: GOOGLE_DEMO_ACCESS_REQUIRED_CODE,
        error: GOOGLE_DEMO_ACCESS_REQUIRED_MESSAGE,
      });
    }

    dbUser.lastLoginAt = ctx.clock.now();
    dbUser.updatedAt = ctx.clock.now();
    const org = ctx.store.organizations.find((o) => o.id === dbUser.organizationId);
    if (!org) {
      return res.status(500).json({
        code: 'PROFILE_LOAD_FAILED',
        error: 'Account organization could not be loaded',
      });
    }

    const sessionResult = ctx.issueUserSession(
      req,
      res,
      {
        id: dbUser.id,
        organizationId: dbUser.organizationId,
        role: dbUser.role,
        tokenVersion: dbUser.tokenVersion,
      },
      undefined,
      'GOOGLE'
    );

    return res.json({
      token: sessionResult.cookieOnly ? undefined : sessionResult.token,
      cookieOnly: sessionResult.cookieOnly,
      user: ctx.sanitizeUser(dbUser),
      organization: org,
    });
  });

  authRouter.get('/me', (req: Request, res: Response) => {
    const demoModeEnabled = ctx.isDemoEnabled();
    const authPolicy = ctx.getAuthPolicy();
    const resolved = ctx.resolveAuthUser(req);
    if (!resolved) {
      return res.json({ user: null, demoModeEnabled, authPolicy });
    }
    const org = ctx.store.organizations.find((o) => o.id === resolved.user.organizationId);
    if (!org) {
      return res.status(500).json({
        code: 'PROFILE_LOAD_FAILED',
        error: 'Login successful, but your account profile could not be loaded. Please contact support.',
        demoModeEnabled,
        authPolicy,
      });
    }
    return res.json({
      user: {
        id: resolved.user.id,
        organizationId: resolved.user.organizationId,
        name: resolved.user.name,
        email: resolved.user.email,
        phone: resolved.user.phone,
        photoUrl: resolved.user.photoUrl ?? null,
        role: resolved.user.role,
        assignedPropertyIds: resolved.user.assignedPropertyIds,
      },
      organization: org,
      demoModeEnabled,
      authPolicy,
    });
  });

  authRouter.post('/verify-otp', (req: Request, res: Response) => {
    if (!ctx.flags.smsOtpEnabled && !ctx.flags.emailVerificationEnabled) {
      return res.status(410).json({ error: 'OTP verification is disabled during testing.' });
    }
    const ip = ctx.getClientIp(req);
    if (!ctx.store.checkRateLimit(`verify-otp:${ip}`, 50, 10 * 60 * 1000, ctx.clock.nowMs())) {
      return res.status(429).json({ error: 'Too many OTP attempts. Please wait a few minutes.' });
    }

    const parsed = verifyOtpSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid OTP request' });
    }

    const emailLower = parsed.data.email.trim().toLowerCase();
    const user = ctx.store.users.find((u) => u.email.toLowerCase() === emailLower);
    const now = ctx.clock.now();

    if (user?.otpLockedUntil && user.otpLockedUntil.getTime() > now.getTime()) {
      return res.status(429).json({
        code: 'ACCOUNT_LOCKED',
        error: 'Too many failed verification attempts. Please wait before requesting a new code.',
      });
    }
    if (user?.otpLockedUntil && user.otpLockedUntil.getTime() <= now.getTime()) {
      user.otpLockedUntil = null;
      user.otpFailedAttempts = 0;
    }

    if (!user || !user.otpCodeHash || !user.otpExpiresAt) {
      return res.status(400).json({ error: 'Invalid or expired verification code' });
    }

    if (
      user.otpExpiresAt.getTime() < now.getTime() ||
      !verifyAccountOtp({
        userId: user.id,
        otp: parsed.data.otp,
        storedHash: user.otpCodeHash,
        purpose: ACCOUNT_OTP_VERIFY_PURPOSE,
      })
    ) {
      user.otpFailedAttempts += 1;
      user.updatedAt = now;
      if (user.otpFailedAttempts >= ctx.flags.f2MaxAttempts) {
        user.otpLockedUntil = new Date(now.getTime() + ctx.flags.f2CooldownMs);
        user.otpCodeHash = null;
        user.otpExpiresAt = null;
        ctx.logAudit({
          user,
          action: 'OTP_LOCKOUT',
          entityType: 'USER',
          entityId: user.id,
        });
        return res.status(429).json({
          code: 'ACCOUNT_LOCKED',
          error: 'Maximum OTP attempts exceeded. Verification code invalidated and account temporarily locked.',
        });
      }
      return res.status(400).json({ error: 'Invalid or expired 6-digit verification code' });
    }

    user.emailVerified = true;
    user.otpCodeHash = null;
    user.otpExpiresAt = null;
    user.otpFailedAttempts = 0;
    user.otpLockedUntil = null;
    user.lastLoginAt = now;
    user.updatedAt = now;

    ctx.logAudit({
      user,
      action: 'TENANT_OTP_VERIFIED',
      entityType: 'USER',
      entityId: user.id,
    });

    const org = ctx.store.organizations.find((o) => o.id === user.organizationId) || null;
    const { token, cookieOnly } = ctx.issueUserSession(req, res, {
      id: user.id,
      organizationId: user.organizationId,
      role: user.role,
      tokenVersion: user.tokenVersion,
    });

    return res.json({
      token: cookieOnly ? undefined : token,
      cookieOnly,
      user: ctx.sanitizeUser(user),
      organization: org,
    });
  });

  authRouter.post('/forgot-password', async (req: Request, res: Response) => {
    if (!ctx.flags.passwordResetEmailEnabled) {
      return res.status(503).json({
        ok: false,
        unavailable: true,
        error: FORGOT_PASSWORD_UNAVAILABLE_MESSAGE,
      });
    }
    const ip = ctx.getClientIp(req);
    if (!ctx.store.checkRateLimit(`forgot-pwd:${ip}`, 30, 15 * 60 * 1000, ctx.clock.nowMs())) {
      return res.status(429).json({ error: 'Too many reset requests. Please try again later.' });
    }

    const parsed = forgotPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid identifier' });
    }

    const { identifier, normalizedPhone } = normalizeLoginIdentifier(parsed.data.identifier);
    const user = ctx.store.users.find(
      (u) =>
        u.email.toLowerCase() === identifier ||
        (normalizedPhone.length === 10 && normalizePhone10(u.phone) === normalizedPhone)
    );
    const now = ctx.clock.now();

    if (user && user.isActive) {
      if (user.resetLockedUntil && user.resetLockedUntil.getTime() > now.getTime()) {
        return res.status(429).json({
          code: 'ACCOUNT_LOCKED',
          error: 'Password reset is temporarily locked due to repeated failed attempts.',
        });
      }
      if (user.resetLockedUntil && user.resetLockedUntil.getTime() <= now.getTime()) {
        user.resetLockedUntil = null;
        user.resetFailedAttempts = 0;
      }

      const code = generateSixDigitOtp();
      const codeHash = hashPasswordResetOtp({ userId: user.id, otp: code });
      user.resetTokenHash = codeHash;
      user.resetTokenExpiresAt = new Date(now.getTime() + 15 * 60 * 1000);
      user.resetFailedAttempts = 0;
      user.updatedAt = now;

      if (ctx.flags.resendConfigured) {
        try {
          await ctx.providers.resend.send({
            to: user.email,
            from: `${ctx.secrets.resendFromName} <${ctx.secrets.resendFromEmail}>`,
            subject: 'Reset your PGDesk password',
            text: `Your password reset code is ${code}. It expires in 15 minutes.`,
            html: `<p>Your PGDesk password reset code is <strong>${code}</strong>.</p><p>It expires in 15 minutes.</p>`,
            templateName: 'PASSWORD_RESET',
            now,
          });
        } catch {
          user.resetTokenHash = null;
          user.resetTokenExpiresAt = null;
        }
      }
    }

    return res.json({
      ok: true,
      message: 'If an account matches that email or mobile number, a 6-digit reset code has been sent.',
    });
  });

  authRouter.post('/reset-password', async (req: Request, res: Response) => {
    if (!ctx.flags.passwordResetEmailEnabled) {
      return res.status(503).json({ error: FORGOT_PASSWORD_UNAVAILABLE_MESSAGE });
    }
    const ip = ctx.getClientIp(req);
    if (!ctx.store.checkRateLimit(`reset-pwd:${ip}`, 100, 15 * 60 * 1000, ctx.clock.nowMs())) {
      return res.status(429).json({ error: 'Too many reset attempts. Please try again shortly.' });
    }

    const parsed = resetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid reset request' });
    }

    const { identifier, normalizedPhone } = normalizeLoginIdentifier(parsed.data.identifier);
    const user = ctx.store.users.find(
      (u) =>
        u.email.toLowerCase() === identifier ||
        (normalizedPhone.length === 10 && normalizePhone10(u.phone) === normalizedPhone)
    );
    const now = ctx.clock.now();

    if (user?.resetLockedUntil && user.resetLockedUntil.getTime() > now.getTime()) {
      return res.status(429).json({
        code: 'ACCOUNT_LOCKED',
        error: 'Account password reset is temporarily locked due to too many failed attempts.',
      });
    }
    if (user?.resetLockedUntil && user.resetLockedUntil.getTime() <= now.getTime()) {
      user.resetLockedUntil = null;
      user.resetFailedAttempts = 0;
    }

    if (
      !user ||
      !user.isActive ||
      !user.resetTokenHash ||
      !user.resetTokenExpiresAt ||
      user.resetTokenExpiresAt.getTime() < now.getTime() ||
      !verifyPasswordResetOtp({ userId: user.id, otp: parsed.data.code, storedHash: user.resetTokenHash })
    ) {
      if (user && user.isActive && user.resetTokenHash) {
        user.resetFailedAttempts += 1;
        user.updatedAt = now;
        if (user.resetFailedAttempts >= ctx.flags.f2MaxAttempts) {
          user.resetLockedUntil = new Date(now.getTime() + ctx.flags.f2CooldownMs);
          user.resetTokenHash = null;
          user.resetTokenExpiresAt = null;
          ctx.logAudit({
            user,
            action: 'PASSWORD_RESET_LOCKOUT',
            entityType: 'USER',
            entityId: user.id,
          });
          return res.status(429).json({
            code: 'ACCOUNT_LOCKED',
            error: 'Too many invalid reset attempts. The reset code has been invalidated and reset is temporarily locked.',
          });
        }
      }
      return res.status(400).json({ error: 'Invalid or expired reset code' });
    }

    if (user.uid) {
      const rev = await ctx.providers.firebase.revokeRefreshTokens(user.uid);
      if (!rev.ok) {
        return res.status(503).json({
          code: 'FIREBASE_REVOCATION_FAILED',
          error: 'Could not revoke Firebase credentials. The password was not reset.',
        });
      }
    }

    user.passwordHash = hashPassword(parsed.data.newPassword);
    user.resetTokenHash = null;
    user.resetTokenExpiresAt = null;
    user.resetFailedAttempts = 0;
    user.resetLockedUntil = null;
    user.emailVerified = true;
    user.tokenVersion += 1;
    user.updatedAt = now;

    for (const s of ctx.store.userSessions) {
      if (s.userId === user.id && s.revokedAt === null) {
        s.revokedAt = now;
      }
    }

    if (normalizeUserRole(user.role)) {
      ctx.logAudit({
        user,
        action: 'PASSWORD_RESET',
        entityType: 'USER',
        entityId: user.id,
        metadata: { email: user.email },
      });
    }

    return res.json({
      ok: true,
      message: 'Password updated successfully. You can now sign in with your new password.',
    });
  });

  authRouter.post('/login', (req: Request, res: Response) => {
    const ip = ctx.getClientIp(req);
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        code: 'INVALID_INPUT',
        error: parsed.error.issues[0]?.message || 'Invalid credentials format',
      });
    }

    const { identifier, normalizedPhone } = normalizeLoginIdentifier(parsed.data.identifier);
    if (
      !ctx.store.checkRateLimit(`login:${ip}:${identifier}`, 25, 10 * 60 * 1000, ctx.clock.nowMs()) ||
      !ctx.store.checkRateLimit(`login-ip:${ip}`, 150, 10 * 60 * 1000, ctx.clock.nowMs())
    ) {
      return res.status(429).json({
        code: 'RATE_LIMITED',
        error: 'Too many login attempts. Please wait a few minutes.',
      });
    }

    const candidates = ctx.store.users.filter(
      (u) =>
        u.email.toLowerCase() === identifier ||
        (normalizedPhone.length === 10 && normalizePhone10(u.phone) === normalizedPhone)
    );

    if (candidates.length === 0) {
      return res.status(401).json({
        code: 'INVALID_CREDENTIALS',
        error: 'Invalid email/mobile number or password',
      });
    }

    const sortedCandidates = [...candidates].sort((a, b) => {
      const aExact = a.email.toLowerCase() === identifier ? 0 : 1;
      const bExact = b.email.toLowerCase() === identifier ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
      return a.id - b.id;
    });

    const passwordMatchedUser = sortedCandidates.find((u) =>
      verifyPassword(parsed.data.password, u.passwordHash)
    );
    if (!passwordMatchedUser) {
      if (sortedCandidates.every((u) => !u.isActive)) {
        return res.status(403).json({
          code: 'ACCOUNT_DISABLED',
          error: 'This account has been deactivated. Please contact your administrator.',
        });
      }
      if (sortedCandidates.every((u) => !u.passwordHash)) {
        return res.status(403).json({
          code: 'PASSWORD_NOT_SET',
          error: 'No password is set on this account yet.',
        });
      }
      return res.status(401).json({
        code: 'INVALID_CREDENTIALS',
        error: 'Invalid email/mobile number or password',
      });
    }

    const matchedRole: AuthenticatedRole = passwordMatchedUser.role;
    if (matchedRole === 'ADMIN') {
      const org = ctx.store.organizations.find((o) => o.id === passwordMatchedUser.organizationId);
      if (org?.slug !== PLATFORM_ORG_SLUG) {
        return res.status(401).json({
          code: 'INVALID_CREDENTIALS',
          error: 'Invalid email/mobile number or password',
        });
      }
    }

    if (!passwordMatchedUser.isActive) {
      return res.status(403).json({
        code: 'ACCOUNT_DISABLED',
        error: 'This account has been deactivated. Please contact your administrator.',
      });
    }

    if (
      ctx.flags.emailVerificationEnabled &&
      matchedRole === 'TENANT' &&
      passwordMatchedUser.emailVerified === false
    ) {
      return res.status(403).json({
        code: 'EMAIL_NOT_VERIFIED',
        error: 'Please verify your email address before accessing your resident portal.',
        requiresOtp: true,
        email: passwordMatchedUser.email,
      });
    }

    passwordMatchedUser.lastLoginAt = ctx.clock.now();
    passwordMatchedUser.updatedAt = ctx.clock.now();

    const org = ctx.store.organizations.find((o) => o.id === passwordMatchedUser.organizationId);
    if (!org) {
      return res.status(500).json({
        code: 'PROFILE_LOAD_FAILED',
        error: 'Login successful, but your account profile could not be loaded.',
      });
    }

    const sessionResult = ctx.issueUserSession(req, res, {
      id: passwordMatchedUser.id,
      organizationId: passwordMatchedUser.organizationId,
      role: matchedRole,
      tokenVersion: passwordMatchedUser.tokenVersion,
    });

    return res.json({
      token: sessionResult.cookieOnly ? undefined : sessionResult.token,
      cookieOnly: sessionResult.cookieOnly,
      user: ctx.sanitizeUser(passwordMatchedUser),
      organization: org,
    });
  });

  authRouter.post('/demo', (req: Request, res: Response) => {
    if (!ctx.isDemoEnabled()) {
      return res.status(403).json({ error: 'Demo mode is disabled in this environment.' });
    }
    const requestedRole = String(req.body?.role || 'OWNER').toUpperCase();
    const targetRole: AppUserRole =
      requestedRole === 'TENANT' ? 'TENANT' : requestedRole === 'MANAGER' ? 'MANAGER' : 'OWNER';
    const user =
      ctx.store.users.find((u) => u.role === targetRole && u.isActive) ||
      ctx.store.users.find((u) => u.email === 'owner@pgdesk.in');
    if (!user) {
      return res.status(404).json({ error: 'Demo account not found' });
    }

    user.lastLoginAt = ctx.clock.now();
    user.updatedAt = ctx.clock.now();
    const org = ctx.store.organizations.find((o) => o.id === user.organizationId) || null;
    const { token, cookieOnly } = ctx.issueUserSession(req, res, {
      id: user.id,
      organizationId: user.organizationId,
      role: user.role,
      tokenVersion: user.tokenVersion,
    });

    return res.json({
      token: cookieOnly ? undefined : token,
      cookieOnly,
      user: ctx.sanitizeUser(user),
      organization: org,
    });
  });

  authRouter.post('/logout', (req: Request, res: Response) => {
    const opts = ctx.getCookieOptions(req);
    const clearCookie = () =>
      res.clearCookie(SESSION_COOKIE_NAME, {
        httpOnly: opts.httpOnly,
        sameSite: opts.sameSite,
        secure: opts.secure,
        path: '/',
      });

    const hasCred = Boolean(
      req.headers.authorization?.startsWith('Bearer ') ||
        req.headers.cookie?.includes(`${SESSION_COOKIE_NAME}=`)
    );
    const resolved = ctx.resolveAuthUser(req);
    if (hasCred && !resolved) {
      clearCookie();
      return res.json({
        ok: true,
        code: 'SESSION_NOT_FOUND',
        error: 'The application session is invalid or has already been revoked.',
      });
    }
    if (resolved?.sessionId) {
      const sess = ctx.store.userSessions.find(
        (s) => s.userId === resolved.user.id && s.sessionId === resolved.sessionId
      );
      if (sess) sess.revokedAt = ctx.clock.now();
    }
    clearCookie();
    return res.json({ ok: true });
  });

  authRouter.post('/logout-all', ctx.requireAuth, async (req: AuthRequest, res: Response) => {
    const authUser = req.user!;
    const dbUser = ctx.store.users.find((u) => u.id === authUser.id);
    if (!dbUser) {
      return res.status(404).json({ error: 'Account not found' });
    }
    if (dbUser.uid) {
      const rev = await ctx.providers.firebase.revokeRefreshTokens(dbUser.uid);
      if (!rev.ok) {
        return res.status(503).json({
          code: 'FIREBASE_REVOCATION_FAILED',
          error: 'Could not revoke Firebase credentials.',
        });
      }
    }
    const now = ctx.clock.now();
    dbUser.tokenVersion += 1;
    dbUser.updatedAt = now;
    for (const s of ctx.store.userSessions) {
      if (s.userId === dbUser.id && s.revokedAt === null) {
        s.revokedAt = now;
      }
    }

    ctx.logAudit({
      user: authUser,
      action: 'ALL_SESSIONS_REVOKED',
      entityType: 'USER',
      entityId: dbUser.id,
    });

    const opts = ctx.getCookieOptions(req);
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: opts.httpOnly,
      sameSite: opts.sameSite,
      secure: opts.secure,
      path: '/',
    });
    return res.json({ ok: true, message: 'All active sessions have been signed out.' });
  });

  // ---------- /api/account ----------
  accountRouter.get('/', ctx.requireAuth, (req: AuthRequest, res: Response) => {
    const authUser = req.user!;
    const dbUser = ctx.store.users.find((u) => u.id === authUser.id);
    if (!dbUser) return res.status(404).json({ error: 'Account not found' });

    const sessions = ctx.store.userSessions
      .filter((s) => s.userId === dbUser.id && s.revokedAt === null)
      .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime())
      .slice(0, 15);

    const activeTenant =
      dbUser.role === 'TENANT'
        ? ctx.store.tenants.find(
            (t) =>
              t.userId === dbUser.id &&
              t.organizationId === dbUser.organizationId &&
              (t.status === 'ACTIVE' || t.status === 'NOTICE') &&
              t.deletedAt === null
          )
        : undefined;

    return res.json({
      profile: {
        id: dbUser.id,
        name: dbUser.name,
        email: dbUser.email,
        phone: dbUser.phone || '',
        photoUrl: dbUser.photoUrl || null,
        role: dbUser.role,
        emailVerified: dbUser.emailVerified,
        lastLoginAt: dbUser.lastLoginAt,
        notificationPrefs: sanitizeNotificationPrefs(dbUser.notificationPrefs),
        rentReminderConsent: activeTenant
          ? {
              email: activeTenant.emailNotificationConsent,
              whatsapp: activeTenant.whatsappNotificationConsent,
            }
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
      authPolicy: ctx.getAuthPolicy(),
      sessions: sessions.map((s) => ({
        id: s.id,
        sessionId: s.sessionId,
        userAgent: s.userAgent,
        ipAddress: s.ipAddress,
        createdAt: s.createdAt,
        lastSeenAt: s.lastSeenAt,
        isCurrent: Boolean(req.sessionId && s.sessionId === req.sessionId),
      })),
      securityLogs: ctx.store.auditLogs
        .filter((l) => l.organizationId === dbUser.organizationId && l.actorUserId === dbUser.id)
        .slice(-15)
        .reverse(),
    });
  });

  accountRouter.patch('/profile', ctx.requireAuth, (req: AuthRequest, res: Response) => {
    const authUser = req.user!;
    const parsed = updateAccountProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile data' });
    }
    const dbUser = ctx.store.users.find((u) => u.id === authUser.id);
    if (!dbUser) return res.status(404).json({ error: 'Account not found' });

    dbUser.name = parsed.data.name;
    if (parsed.data.photoUrl !== undefined) {
      dbUser.photoUrl = parsed.data.photoUrl || null;
    }
    dbUser.updatedAt = ctx.clock.now();

    if (authUser.role === 'TENANT') {
      for (const t of ctx.store.tenants) {
        if (t.userId === authUser.id && t.deletedAt === null) {
          t.name = parsed.data.name;
          if (parsed.data.photoUrl !== undefined) t.photoUrl = parsed.data.photoUrl || null;
          t.updatedAt = ctx.clock.now();
        }
      }
    }

    ctx.logAudit({
      user: authUser,
      action: 'ACCOUNT_PROFILE_UPDATED',
      entityType: 'USER',
      entityId: authUser.id,
    });

    return res.json({
      profile: {
        id: dbUser.id,
        name: dbUser.name,
        email: dbUser.email,
        phone: dbUser.phone || '',
        photoUrl: dbUser.photoUrl || null,
        role: dbUser.role,
      },
    });
  });

  accountRouter.post('/change-password', ctx.requireAuth, async (req: AuthRequest, res: Response) => {
    const authUser = req.user!;
    if (!ctx.store.checkRateLimit(`chg-pwd:${authUser.id}`, 10, 15 * 60 * 1000, ctx.clock.nowMs())) {
      return res.status(429).json({ error: 'Too many password change attempts. Please wait a few minutes.' });
    }
    const dbUser = ctx.store.users.find((u) => u.id === authUser.id);
    if (!dbUser) return res.status(404).json({ error: 'Account not found' });

    const requireCurrent = shouldRequireCurrentPasswordOnUpdate({
      hasPassword: Boolean(dbUser.passwordHash),
      authMethod: req.authMethod,
    });
    const parsed = requireCurrent
      ? changePasswordSchema.safeParse(req.body)
      : setOrResetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password input' });
    }
    if (requireCurrent && !verifyPassword(parsed.data.currentPassword || '', dbUser.passwordHash)) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }

    const hadPassword = Boolean(dbUser.passwordHash);
    if (dbUser.uid) {
      const rev = await ctx.providers.firebase.revokeRefreshTokens(dbUser.uid);
      if (!rev.ok) {
        return res.status(503).json({
          code: 'FIREBASE_REVOCATION_FAILED',
          error: 'Could not revoke Firebase credentials.',
        });
      }
    }

    const now = ctx.clock.now();
    dbUser.passwordHash = hashPassword(parsed.data.newPassword);
    dbUser.tokenVersion += 1;
    dbUser.updatedAt = now;

    for (const s of ctx.store.userSessions) {
      if (s.userId === dbUser.id && s.revokedAt === null && s.sessionId !== req.sessionId) {
        s.revokedAt = now;
      }
    }

    const sessionResult = ctx.issueUserSession(
      req,
      res,
      {
        id: dbUser.id,
        organizationId: dbUser.organizationId,
        role: dbUser.role,
        tokenVersion: dbUser.tokenVersion,
      },
      req.sessionId,
      req.authMethod
    );

    ctx.logAudit({
      user: authUser,
      action: hadPassword ? 'PASSWORD_CHANGED' : 'PASSWORD_SET',
      entityType: 'USER',
      entityId: dbUser.id,
    });

    return res.json({
      ok: true,
      message: 'Password updated.',
      token: sessionResult.cookieOnly ? undefined : sessionResult.token,
      cookieOnly: sessionResult.cookieOnly,
    });
  });

  accountRouter.post('/email-change/request', ctx.requireAuth, (req: AuthRequest, res: Response) => {
    const authUser = req.user!;
    const parsed = requestEmailChangeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid email' });
    }
    const dbUser = ctx.store.users.find((u) => u.id === authUser.id);
    if (!dbUser) return res.status(404).json({ error: 'Account not found' });
    if (dbUser.passwordHash && !verifyPassword(parsed.data.currentPassword || '', dbUser.passwordHash)) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }
    const nextEmail = parsed.data.newEmail.trim().toLowerCase();
    if (nextEmail === dbUser.email.toLowerCase()) {
      return res.status(400).json({ error: 'New email is the same as your current email' });
    }
    if (ctx.store.users.some((u) => u.id !== dbUser.id && u.email.toLowerCase() === nextEmail)) {
      return res.status(409).json({ error: 'Email is already in use' });
    }

    const now = ctx.clock.now();
    if (!ctx.flags.emailVerificationEnabled) {
      dbUser.email = nextEmail;
      dbUser.pendingEmail = null;
      dbUser.pendingEmailCodeHash = null;
      dbUser.pendingEmailExpiresAt = null;
      dbUser.updatedAt = now;
      ctx.logAudit({ user: authUser, action: 'EMAIL_CHANGED', entityType: 'USER', entityId: dbUser.id });
      return res.json({ ok: true, directUpdate: true, email: nextEmail, message: 'Email updated.' });
    }

    const code = generateSixDigitOtp();
    dbUser.pendingEmail = nextEmail;
    dbUser.pendingEmailCodeHash = hashAccountOtp({
      userId: dbUser.id,
      otp: code,
      purpose: EMAIL_CHANGE_OTP_PURPOSE,
    });
    dbUser.pendingEmailExpiresAt = new Date(now.getTime() + 15 * 60 * 1000);
    dbUser.pendingEmailFailedAttempts = 0;
    dbUser.updatedAt = now;
    return res.json({ ok: true, pendingEmail: nextEmail, message: 'Verification code sent to new email.' });
  });

  accountRouter.post('/email-change/confirm', ctx.requireAuth, (req: AuthRequest, res: Response) => {
    if (!ctx.flags.emailVerificationEnabled) {
      return res.status(410).json({ error: 'Email verification is disabled during testing.' });
    }
    const authUser = req.user!;
    const parsed = confirmCodeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter the 6-digit code' });
    }
    const dbUser = ctx.store.users.find((u) => u.id === authUser.id);
    const now = ctx.clock.now();
    if (!dbUser) return res.status(404).json({ error: 'Account not found' });

    if (dbUser.pendingEmailLockedUntil && dbUser.pendingEmailLockedUntil.getTime() > now.getTime()) {
      return res.status(429).json({
        code: 'ACCOUNT_LOCKED',
        error: 'Email verification is temporarily locked due to too many failed attempts.',
      });
    }
    if (dbUser.pendingEmailLockedUntil && dbUser.pendingEmailLockedUntil.getTime() <= now.getTime()) {
      dbUser.pendingEmailLockedUntil = null;
      dbUser.pendingEmailFailedAttempts = 0;
    }

    if (
      !dbUser.pendingEmail ||
      !dbUser.pendingEmailCodeHash ||
      !dbUser.pendingEmailExpiresAt ||
      dbUser.pendingEmailExpiresAt.getTime() < now.getTime() ||
      !verifyAccountOtp({
        userId: dbUser.id,
        otp: parsed.data.code,
        storedHash: dbUser.pendingEmailCodeHash,
        purpose: EMAIL_CHANGE_OTP_PURPOSE,
      })
    ) {
      dbUser.pendingEmailFailedAttempts += 1;
      dbUser.updatedAt = now;
      if (dbUser.pendingEmailFailedAttempts >= ctx.flags.f2MaxAttempts) {
        dbUser.pendingEmailLockedUntil = new Date(now.getTime() + ctx.flags.f2CooldownMs);
        dbUser.pendingEmailCodeHash = null;
        dbUser.pendingEmailExpiresAt = null;
        return res.status(429).json({
          code: 'ACCOUNT_LOCKED',
          error: 'Too many invalid attempts. Pending email code invalidated and temporarily locked.',
        });
      }
      return res.status(400).json({ error: 'Invalid or expired verification code' });
    }

    const newEmail = dbUser.pendingEmail;
    dbUser.email = newEmail;
    dbUser.pendingEmail = null;
    dbUser.pendingEmailCodeHash = null;
    dbUser.pendingEmailExpiresAt = null;
    dbUser.pendingEmailFailedAttempts = 0;
    dbUser.pendingEmailLockedUntil = null;
    dbUser.updatedAt = now;

    if (dbUser.role === 'TENANT') {
      for (const t of ctx.store.tenants) {
        if (t.userId === dbUser.id && t.deletedAt === null) {
          t.email = newEmail;
          t.updatedAt = now;
        }
      }
    }
    ctx.logAudit({ user: authUser, action: 'EMAIL_CHANGED', entityType: 'USER', entityId: dbUser.id });
    return res.json({ ok: true, email: newEmail, message: 'Email address verified and updated.' });
  });

  accountRouter.post('/phone-change/request', ctx.requireAuth, (req: AuthRequest, res: Response) => {
    const authUser = req.user!;
    const parsed = requestPhoneChangeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid mobile number' });
    }
    const dbUser = ctx.store.users.find((u) => u.id === authUser.id);
    if (!dbUser) return res.status(404).json({ error: 'Account not found' });
    if (dbUser.passwordHash && !verifyPassword(parsed.data.currentPassword || '', dbUser.passwordHash)) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }
    const nextPhone = normalizePhone10(parsed.data.newPhone);
    if (nextPhone === normalizePhone10(dbUser.phone)) {
      return res.status(400).json({ error: 'New mobile number is the same as your current number' });
    }

    const now = ctx.clock.now();
    if (!ctx.flags.smsOtpEnabled) {
      dbUser.phone = nextPhone;
      dbUser.pendingPhone = null;
      dbUser.pendingPhoneCodeHash = null;
      dbUser.pendingPhoneExpiresAt = null;
      dbUser.updatedAt = now;
      ctx.logAudit({ user: authUser, action: 'PHONE_CHANGED', entityType: 'USER', entityId: dbUser.id });
      return res.json({ ok: true, directUpdate: true, phone: nextPhone, message: 'Mobile number updated.' });
    }

    const code = generateSixDigitOtp();
    dbUser.pendingPhone = nextPhone;
    dbUser.pendingPhoneCodeHash = hashAccountOtp({
      userId: dbUser.id,
      otp: code,
      purpose: PHONE_CHANGE_OTP_PURPOSE,
    });
    dbUser.pendingPhoneExpiresAt = new Date(now.getTime() + 15 * 60 * 1000);
    dbUser.pendingPhoneFailedAttempts = 0;
    dbUser.updatedAt = now;
    return res.json({
      ok: true,
      pendingPhone: nextPhone,
      message: `A 6-digit verification code has been sent to +91 ${nextPhone}.`,
    });
  });

  accountRouter.post('/phone-change/confirm', ctx.requireAuth, (req: AuthRequest, res: Response) => {
    if (!ctx.flags.smsOtpEnabled) {
      return res.status(410).json({ error: 'SMS OTP verification is disabled during testing.' });
    }
    const authUser = req.user!;
    const parsed = confirmCodeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter the 6-digit code' });
    }
    const dbUser = ctx.store.users.find((u) => u.id === authUser.id);
    const now = ctx.clock.now();
    if (!dbUser) return res.status(404).json({ error: 'Account not found' });

    if (dbUser.pendingPhoneLockedUntil && dbUser.pendingPhoneLockedUntil.getTime() > now.getTime()) {
      return res.status(429).json({
        code: 'ACCOUNT_LOCKED',
        error: 'Phone verification is temporarily locked due to too many failed attempts.',
      });
    }
    if (dbUser.pendingPhoneLockedUntil && dbUser.pendingPhoneLockedUntil.getTime() <= now.getTime()) {
      dbUser.pendingPhoneLockedUntil = null;
      dbUser.pendingPhoneFailedAttempts = 0;
    }

    if (
      !dbUser.pendingPhone ||
      !dbUser.pendingPhoneCodeHash ||
      !dbUser.pendingPhoneExpiresAt ||
      dbUser.pendingPhoneExpiresAt.getTime() < now.getTime() ||
      !verifyAccountOtp({
        userId: dbUser.id,
        otp: parsed.data.code,
        storedHash: dbUser.pendingPhoneCodeHash,
        purpose: PHONE_CHANGE_OTP_PURPOSE,
      })
    ) {
      dbUser.pendingPhoneFailedAttempts += 1;
      dbUser.updatedAt = now;
      if (dbUser.pendingPhoneFailedAttempts >= ctx.flags.f2MaxAttempts) {
        dbUser.pendingPhoneLockedUntil = new Date(now.getTime() + ctx.flags.f2CooldownMs);
        dbUser.pendingPhoneCodeHash = null;
        dbUser.pendingPhoneExpiresAt = null;
        return res.status(429).json({
          code: 'ACCOUNT_LOCKED',
          error: 'Too many invalid attempts. Pending phone code invalidated and temporarily locked.',
        });
      }
      return res.status(400).json({ error: 'Invalid or expired verification code' });
    }

    const newPhone = dbUser.pendingPhone;
    dbUser.phone = newPhone;
    dbUser.pendingPhone = null;
    dbUser.pendingPhoneCodeHash = null;
    dbUser.pendingPhoneExpiresAt = null;
    dbUser.pendingPhoneFailedAttempts = 0;
    dbUser.pendingPhoneLockedUntil = null;
    dbUser.updatedAt = now;

    if (dbUser.role === 'TENANT') {
      for (const t of ctx.store.tenants) {
        if (t.userId === dbUser.id && t.deletedAt === null) {
          t.phone = newPhone;
          t.updatedAt = now;
        }
      }
    }
    ctx.logAudit({ user: authUser, action: 'PHONE_CHANGED', entityType: 'USER', entityId: dbUser.id });
    return res.json({ ok: true, phone: newPhone, message: 'Mobile number verified and updated.' });
  });

  accountRouter.patch('/notifications', ctx.requireAuth, (req: AuthRequest, res: Response) => {
    const authUser = req.user!;
    const parsed = updateNotificationPrefsSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid notification preferences' });
    }
    const dbUser = ctx.store.users.find((u) => u.id === authUser.id);
    if (!dbUser) return res.status(404).json({ error: 'Account not found' });

    const sanitized = sanitizeNotificationPrefs(parsed.data);
    dbUser.notificationPrefs = sanitized;
    dbUser.updatedAt = ctx.clock.now();
    ctx.logAudit({
      user: authUser,
      action: 'NOTIFICATION_PREFS_UPDATED',
      entityType: 'USER',
      entityId: dbUser.id,
    });
    return res.json({ notificationPrefs: sanitized });
  });

  accountRouter.patch('/rent-reminder-consent', ctx.requireAuth, (req: AuthRequest, res: Response) => {
    const authUser = req.user!;
    if (authUser.role !== 'TENANT') {
      return res.status(403).json({ error: 'Only residents can manage rent reminder consent.' });
    }
    const parsed = updateRentReminderConsentSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Choose valid email and WhatsApp consent settings.' });
    }
    const now = ctx.clock.now();
    const activeTenants = ctx.store.tenants.filter(
      (t) =>
        t.userId === authUser.id &&
        t.organizationId === authUser.organizationId &&
        (t.status === 'ACTIVE' || t.status === 'NOTICE') &&
        t.deletedAt === null
    );
    if (!activeTenants.length) {
      return res.status(404).json({ error: 'No active resident stay was found.' });
    }
    for (const t of activeTenants) {
      t.emailNotificationConsent = parsed.data.email;
      t.emailNotificationConsentAt = parsed.data.email ? now : null;
      t.emailNotificationOptOutAt = parsed.data.email ? null : now;
      t.whatsappNotificationConsent = parsed.data.whatsapp;
      t.whatsappNotificationConsentAt = parsed.data.whatsapp ? now : null;
      t.whatsappNotificationOptOutAt = parsed.data.whatsapp ? null : now;
      t.updatedAt = now;
      ctx.logAudit({
        user: authUser,
        action: 'RENT_REMINDER_CONSENT_UPDATED',
        entityType: 'TENANT',
        entityId: t.id,
        metadata: { email: parsed.data.email, whatsapp: parsed.data.whatsapp },
      });
    }
    return res.json({ rentReminderConsent: parsed.data });
  });

  accountRouter.post('/sessions/revoke-others', ctx.requireAuth, async (req: AuthRequest, res: Response) => {
    const authUser = req.user!;
    const dbUser = ctx.store.users.find((u) => u.id === authUser.id);
    if (!dbUser) return res.status(404).json({ error: 'Account not found' });
    if (dbUser.uid) {
      const rev = await ctx.providers.firebase.revokeRefreshTokens(dbUser.uid);
      if (!rev.ok) {
        return res.status(503).json({
          code: 'FIREBASE_REVOCATION_FAILED',
          error: 'Could not revoke Firebase credentials. Other sessions were not revoked.',
        });
      }
    }
    const now = ctx.clock.now();
    dbUser.tokenVersion += 1;
    dbUser.updatedAt = now;
    for (const s of ctx.store.userSessions) {
      if (s.userId === dbUser.id && s.revokedAt === null && s.sessionId !== req.sessionId) {
        s.revokedAt = now;
      }
    }
    const sessionResult = ctx.issueUserSession(
      req,
      res,
      {
        id: dbUser.id,
        organizationId: dbUser.organizationId,
        role: dbUser.role,
        tokenVersion: dbUser.tokenVersion,
      },
      req.sessionId,
      req.authMethod
    );
    ctx.logAudit({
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
  });

  // ---------- /api/admin ----------
  adminRouter.get('/users', ctx.requireAuth, ctx.requireRole('OWNER'), (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    const rows = ctx.store.users
      .filter((u) => u.organizationId === actor.organizationId && (u.role === 'MANAGER' || u.role === 'TENANT'))
      .map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        phone: u.phone,
        role: u.role,
        isActive: u.isActive,
        hasPassword: Boolean(u.passwordHash),
        lastLoginAt: u.lastLoginAt,
      }));
    return res.json({ users: rows });
  });

  adminRouter.post(
    '/users/:userId/reset-password',
    ctx.requireAuth,
    ctx.requireRole('OWNER'),
    async (req: AuthRequest, res: Response) => {
      const actor = req.user!;
      if (!ctx.store.checkRateLimit(`admin-reset:${actor.id}`, 20, 15 * 60 * 1000, ctx.clock.nowMs())) {
        return res.status(429).json({ error: 'Too many admin reset requests. Please try again shortly.' });
      }
      const targetUserId = Number(req.params.userId);
      if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
        return res.status(400).json({ error: 'Invalid user ID' });
      }
      const parsed = adminResetPasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password' });
      }
      const target = ctx.store.users.find(
        (u) => u.id === targetUserId && u.organizationId === actor.organizationId
      );
      if (!target) {
        return res.status(404).json({ error: 'Account not found in your organization' });
      }
      if (target.role === 'ADMIN' || actor.role === 'ADMIN') {
        return res.status(403).json({
          error: 'Administrators can only reset passwords for Managers and Residents within their own organization.',
        });
      }
      const allowed = canAdminResetUserPassword({
        actorRole: actor.role,
        actorOrgId: actor.organizationId,
        actorUserId: actor.id,
        targetRole: target.role,
        targetOrgId: target.organizationId,
        targetUserId: target.id,
      });
      if (!allowed) {
        return res.status(403).json({
          error: 'Administrators can only reset passwords for Managers and Residents within their own organization.',
        });
      }
      if (target.uid) {
        const rev = await ctx.providers.firebase.revokeRefreshTokens(target.uid);
        if (!rev.ok) {
          return res.status(503).json({
            code: 'FIREBASE_REVOCATION_FAILED',
            error: 'Could not revoke Firebase credentials. The password was not reset.',
          });
        }
      }
      const now = ctx.clock.now();
      target.passwordHash = hashPassword(parsed.data.newPassword);
      target.emailVerified = true;
      target.otpCodeHash = null;
      target.otpExpiresAt = null;
      target.resetTokenHash = null;
      target.resetTokenExpiresAt = null;
      target.tokenVersion += 1;
      target.updatedAt = now;

      for (const s of ctx.store.userSessions) {
        if (s.userId === target.id && s.revokedAt === null) {
          s.revokedAt = now;
        }
      }

      ctx.logAudit({
        user: actor,
        action: 'ADMIN_PASSWORD_RESET',
        entityType: 'USER',
        entityId: target.id,
        metadata: { targetEmail: target.email, targetRole: target.role },
      });

      return res.json({
        ok: true,
        message: `Temporary password set for ${target.name}. Active sessions for this account have been signed out.`,
      });
    }
  );

  // ---------- /api/invitations ----------
  invitationsRouter.post('/accept', (req: Request, res: Response) => {
    const parsed = invitationAcceptSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invitation is invalid or expired.' });
    }
    const ip = ctx.getClientIp(req);
    const tokenHash = hashToken(parsed.data.token);
    if (
      !ctx.store.checkRateLimit(`invitation-accept-ip:${ip}`, 30, 15 * 60 * 1000, ctx.clock.nowMs()) ||
      !ctx.store.checkRateLimit(`invitation-accept-token:${tokenHash}`, 8, 15 * 60 * 1000, ctx.clock.nowMs())
    ) {
      return res.status(429).json({ error: 'Too many invitation attempts. Please try again later.' });
    }

    const now = ctx.clock.now();
    const invitation = ctx.store.invitations.find((inv) => inv.tokenHash === tokenHash);
    if (!invitation) {
      return res.status(400).json({ error: 'Invitation is invalid or expired.' });
    }
    if (!isInvitationActive(invitation, now)) {
      if (
        invitation.acceptedAt === null &&
        invitation.revokedAt === null &&
        invitation.expiredAt === null &&
        invitation.expiresAt.getTime() <= now.getTime()
      ) {
        invitation.expiredAt = now;
        ctx.logAudit({
          organizationId: invitation.organizationId,
          actorUserId: null,
          actorName: 'System',
          actorRole: 'SYSTEM',
          action: 'INVITATION_EXPIRED',
          entityType: 'INVITATION',
          entityId: invitation.id,
          metadata: { role: invitation.role },
        });
      }
      return res.status(400).json({ error: 'Invitation is invalid or expired.' });
    }

    const org = ctx.store.organizations.find((o) => o.id === invitation.organizationId);
    if (!org || org.slug === PLATFORM_ORG_SLUG) {
      return res.status(400).json({ error: 'Invitation is invalid or expired.' });
    }

    const existingUser = ctx.store.users.find(
      (u) => u.email.toLowerCase() === invitation.email.toLowerCase()
    );
    let tenant = invitation.tenantId
      ? ctx.store.tenants.find(
          (t) =>
            t.id === invitation.tenantId &&
            t.organizationId === invitation.organizationId &&
            t.deletedAt === null &&
            (t.email || '').trim().toLowerCase() === invitation.email.toLowerCase() &&
            t.userId === null
        )
      : undefined;

    if (invitation.role === 'TENANT') {
      if (
        !tenant ||
        !matchesInvitationTarget(invitation, {
          organizationId: tenant.organizationId,
          role: 'TENANT',
          tenantId: tenant.id,
        }) ||
        !canLinkTenantAccount({
          invitationRole: invitation.role,
          invitationOrganizationId: invitation.organizationId,
          invitationTenantId: invitation.tenantId,
          tenantOrganizationId: tenant.organizationId,
          tenantId: tenant.id,
          tenantEmail: tenant.email,
          invitationEmail: invitation.email,
          emailOwnershipVerified: true,
          proofMethod: 'INVITATION_EMAIL',
        })
      ) {
        return res.status(400).json({ error: 'Invitation is invalid or expired.' });
      }
    } else if (invitation.tenantId !== null) {
      return res.status(400).json({ error: 'Invitation is invalid or expired.' });
    }

    if (
      existingUser &&
      (invitation.role !== 'TENANT' ||
        existingUser.organizationId !== invitation.organizationId ||
        existingUser.role !== 'TENANT' ||
        !existingUser.isActive)
    ) {
      return res.status(400).json({ error: 'Invitation is invalid or expired.' });
    }

    invitation.acceptedAt = now;
    let user = existingUser;
    if (user) {
      user.emailVerified = true;
      user.passwordHash = hashPassword(parsed.data.password);
      user.updatedAt = now;
    } else {
      user = ctx.store.insertUser({
        uid: null,
        organizationId: invitation.organizationId,
        name: invitation.name,
        email: invitation.email,
        phone: invitation.phone,
        photoUrl: null,
        passwordHash: hashPassword(parsed.data.password),
        role: invitation.role,
        assignedPropertyIds:
          invitation.role === 'TENANT' && tenant
            ? [tenant.propertyId]
            : [...invitation.assignedPropertyIds],
        isActive: true,
        emailVerified: true,
        phoneVerified: false,
        emailVerificationTokenHash: null,
        emailVerificationExpiresAt: null,
        tokenVersion: 1,
        lastLoginAt: now,
        notificationPrefs: {
          hostelNotices: true,
          rentReminders: true,
          complaintUpdates: true,
          securityAlerts: true,
        },
        pendingEmail: null,
        pendingEmailCodeHash: null,
        pendingEmailExpiresAt: null,
        pendingEmailFailedAttempts: 0,
        pendingEmailLockedUntil: null,
        pendingPhone: null,
        pendingPhoneCodeHash: null,
        pendingPhoneExpiresAt: null,
        pendingPhoneFailedAttempts: 0,
        pendingPhoneLockedUntil: null,
        otpCodeHash: null,
        otpExpiresAt: null,
        otpFailedAttempts: 0,
        otpLockedUntil: null,
        resetTokenHash: null,
        resetTokenExpiresAt: null,
        resetFailedAttempts: 0,
        resetLockedUntil: null,
        createdAt: now,
        updatedAt: now,
      });
    }

    if (tenant) {
      tenant.userId = user.id;
      tenant.accountLinkStatus = 'LINKED';
      tenant.linkedAt = now;
      tenant.linkCodeHash = null;
      tenant.linkCodeExpiresAt = null;
      tenant.linkRequestedByUserId = null;
      tenant.linkRequestedAt = null;
      tenant.updatedAt = now;
    }

    ctx.logAudit({
      user,
      action: 'INVITATION_ACCEPTED',
      entityType: 'INVITATION',
      entityId: invitation.id,
      metadata: { role: invitation.role, tenantId: invitation.tenantId },
    });

    const { token, cookieOnly } = ctx.issueUserSession(req, res, {
      id: user.id,
      organizationId: user.organizationId,
      role: user.role,
      tokenVersion: user.tokenVersion,
    });

    return res.json({
      token: cookieOnly ? undefined : token,
      cookieOnly,
      user: ctx.sanitizeUser(user),
      organization: org,
    });
  });

  invitationsRouter.post(
    '/tenants/:tenantId',
    ctx.requireAuth,
    ctx.requireRole('OWNER'),
    ctx.requireActiveSubscription,
    async (req: AuthRequest, res: Response) => {
      const actor = req.user!;
      const tenantId = Number(req.params.tenantId);
      if (!Number.isSafeInteger(tenantId) || tenantId < 1) {
        return res.status(404).json({ error: 'Tenant invitation could not be issued.' });
      }
      if (!ctx.store.checkRateLimit(`tenant-invite:${actor.id}`, 20, 15 * 60 * 1000, ctx.clock.nowMs())) {
        return res.status(429).json({ error: 'Too many invitation attempts. Please try again later.' });
      }

      const tenant = ctx.store.tenants.find(
        (t) =>
          t.id === tenantId &&
          t.organizationId === actor.organizationId &&
          t.deletedAt === null
      );
      const property = tenant
        ? ctx.store.properties.find(
            (p) =>
              p.id === tenant.propertyId &&
              p.organizationId === actor.organizationId &&
              p.deletedAt === null
          )
        : undefined;

      if (
        !tenant ||
        !property ||
        !isLogbookAutomationActive(property) ||
        !tenant.email?.trim() ||
        tenant.userId !== null ||
        (tenant.status !== 'ACTIVE' && tenant.status !== 'NOTICE') ||
        !actor.organizationPropertyIds?.includes(tenant.propertyId)
      ) {
        return res.status(202).json({
          message: 'If this resident record is eligible, an invitation will be sent to its email address.',
        });
      }

      const token = createInvitationToken();
      const now = ctx.clock.now();
      const invitation = ctx.store.insertInvitation({
        organizationId: actor.organizationId,
        tenantId: tenant.id,
        createdByUserId: actor.id,
        name: tenant.name.trim(),
        email: normalizeInvitationEmail(tenant.email),
        phone: tenant.phone,
        role: 'TENANT',
        assignedPropertyIds: [tenant.propertyId],
        tokenHash: hashToken(token),
        expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
        acceptedAt: null,
        revokedAt: null,
        expiredAt: null,
        createdAt: now,
      });

      ctx.logAudit({
        user: actor,
        action: 'INVITATION_CREATED',
        entityType: 'INVITATION',
        entityId: invitation.id,
        metadata: { role: 'TENANT', tenantId: tenant.id },
      });

      try {
        const delivery = await deliverInvitationEmailOrUrl({
          name: tenant.name,
          email: tenant.email,
          role: 'TENANT',
          token,
          organizationId: actor.organizationId,
        });
        return res.status(202).json({
          invitationId: invitation.id,
          message: 'If this resident record is eligible, an invitation will be sent to its email address.',
          ...(delivery.invitationUrl ? { invitationUrl: delivery.invitationUrl } : {}),
        });
      } catch {
        invitation.revokedAt = ctx.clock.now();
        return res.status(503).json({ error: 'Invitation delivery is unavailable. Please try again later.' });
      }
    }
  );

  invitationsRouter.post(
    '/:invitationId/revoke',
    ctx.requireAuth,
    ctx.requireRole('OWNER'),
    (req: AuthRequest, res: Response) => {
      const actor = req.user!;
      const invitationId = Number(req.params.invitationId);
      const now = ctx.clock.now();
      const invitation = ctx.store.invitations.find(
        (i) => i.id === invitationId && i.organizationId === actor.organizationId
      );
      if (!invitation || !isInvitationActive(invitation, now)) {
        return res.status(404).json({ error: 'Invitation not found.' });
      }
      invitation.revokedAt = now;
      ctx.logAudit({
        user: actor,
        action: 'INVITATION_REVOKED',
        entityType: 'INVITATION',
        entityId: invitation.id,
        metadata: { role: invitation.role },
      });
      return res.status(204).end();
    }
  );

  return { authRouter, accountRouter, adminRouter, invitationsRouter, deliverInvitationEmailOrUrl };
}
