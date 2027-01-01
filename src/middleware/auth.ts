import crypto from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { isEmailVerificationEnabled } from '../lib/authPolicy.ts';
import {
  AppUserRole,
  AuthenticatedRole,
  computeSessionCookiePolicy,
  isEmbeddedAuthRequest,
  SESSION_COOKIE_NAME,
} from '../lib/authRoles.ts';
import { PLATFORM_ORG_SLUG } from '../lib/platformAuth.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import {
  isSessionRecordActive as isActiveSessionRecord,
  isTokenVersionCurrent,
  signSessionToken,
  verifySessionToken,
} from '../lib/security.ts';
import { resolveFirebaseAccount } from './firebaseAuth.ts';
import { logServerError } from '../server/safeLogger.ts';

export { canAccessProperty, getAllowedPropertyIds } from './propertyAccess.ts';

export interface AuthUser {
  id: number;
  organizationId: number;
  name: string;
  email: string | null;
  phone: string | null;
  photoUrl?: string | null;
  role: AuthenticatedRole;
  assignedPropertyIds: number[];
  organizationPropertyIds?: number[];
  tokenVersion?: number;
}

export interface AuthRequest extends Request {
  user?: AuthUser;
  sessionId?: string;
  authMethod?: 'SESSION' | 'GOOGLE';
}

export { SESSION_COOKIE_NAME };
export const GOOGLE_DEMO_ACCESS_REQUIRED_CODE = 'GOOGLE_DEMO_ACCESS_REQUIRED';
export const GOOGLE_DEMO_ACCESS_REQUIRED_MESSAGE =
  'PGMantra is not yet publicly released. Please contact the administrator to request demo access.';

export type AuthResolutionErrorCode =
  | typeof GOOGLE_DEMO_ACCESS_REQUIRED_CODE
  | 'INVITATION_PENDING'
  | 'ACCOUNT_NOT_FOUND';

interface AuthResolutionError {
  authError: {
    code: AuthResolutionErrorCode;
    message: string;
  };
}

function googleDemoAccessRequired(): AuthResolutionError {
  return {
    authError: {
      code: GOOGLE_DEMO_ACCESS_REQUIRED_CODE,
      message: GOOGLE_DEMO_ACCESS_REQUIRED_MESSAGE,
    },
  };
}

export function isCrossOriginIframeRequest(req: Request): boolean {
  return isEmbeddedAuthRequest(
    req.headers as Record<string, string | string[] | undefined>,
    req.get('host') || ''
  );
}

export function getCookieOptions(req: Request) {
  const isHttps =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    process.env.NODE_ENV === 'production';
  const policy = computeSessionCookiePolicy({
    isProduction: process.env.NODE_ENV === 'production',
    isHttps: Boolean(isHttps),
    isEmbedded: isCrossOriginIframeRequest(req),
  });

  return {
    httpOnly: true,
    sameSite: policy.sameSite,
    secure: policy.secure,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  };
}

export function shouldUseCookieOnlyAuth(req: Request): boolean {
  const isHttps =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    process.env.NODE_ENV === 'production';
  return computeSessionCookiePolicy({
    isProduction: process.env.NODE_ENV === 'production',
    isHttps: Boolean(isHttps),
    isEmbedded: isCrossOriginIframeRequest(req),
  }).cookieOnly;
}

export function setSessionCookie(req: Request, res: Response, token: string) {
  res.cookie(SESSION_COOKIE_NAME, token, getCookieOptions(req));
}

export async function issueUserSession(
  req: Request,
  res: Response,
  user: { id: number; organizationId: number; role: AuthenticatedRole; tokenVersion?: number },
  existingSessionId?: string,
  authMethod: 'SESSION' | 'GOOGLE' = 'SESSION'
): Promise<{ token: string; cookieOnly: boolean; sessionId: string }> {
  const sessionId = existingSessionId || crypto.randomUUID();
  const ua = String(req.headers['user-agent'] || 'Web Browser').slice(0, 220);
  const ip = String(req.ip || '').slice(0, 80);

  if (!existingSessionId) {
    await db.insert(schema.userSessions).values({
      userId: user.id,
      sessionId,
      userAgent: ua,
      ipAddress: ip,
    });
  } else {
    await db
      .update(schema.userSessions)
      .set({ lastSeenAt: new Date(), revokedAt: null })
      .where(and(eq(schema.userSessions.userId, user.id), eq(schema.userSessions.sessionId, sessionId)));
  }

  const token = signSessionToken({
    userId: user.id,
    organizationId: user.organizationId,
    role: user.role,
    tv: user.tokenVersion ?? 1,
    sid: sessionId,
    am: authMethod,
  });
  setSessionCookie(req, res, token);
  const cookieOnly = shouldUseCookieOnlyAuth(req);
  return { token, cookieOnly, sessionId };
}

async function loadUserById(
  userId: number,
  expectedTokenVersion?: number,
  options: { skipEmailVerificationCheck?: boolean } = {}
): Promise<AuthUser | null> {
  const rows = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .limit(1);
  const u = rows[0];
  if (!u || !u.isActive) return null;
  if (u.role !== 'OWNER' && u.role !== 'MANAGER' && u.role !== 'TENANT' && u.role !== 'ADMIN') return null;
  if (u.role === 'ADMIN') {
    const [organization] = await db
      .select({ slug: schema.organizations.slug })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, u.organizationId))
      .limit(1);
    if (organization?.slug !== PLATFORM_ORG_SLUG) return null;
  }
  if (
    !options.skipEmailVerificationCheck &&
    isEmailVerificationEnabled() &&
    (u.role === 'OWNER' || u.role === 'MANAGER' || u.role === 'TENANT') &&
    u.email !== null &&
    u.emailVerified === false
  ) {
    return null;
  }
  const currentTokenVersion = u.tokenVersion;
  if (
    !Number.isSafeInteger(currentTokenVersion) ||
    currentTokenVersion < 1 ||
    !isTokenVersionCurrent(expectedTokenVersion, currentTokenVersion)
  ) {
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
    assignedPropertyIds: Array.isArray(u.assignedPropertyIds) ? u.assignedPropertyIds : [],
    tokenVersion: currentTokenVersion,
  };
}

async function isSessionRecordActive(userId: number, sessionId: string): Promise<boolean> {
  const rows = await db
    .select({ id: schema.userSessions.id, revokedAt: schema.userSessions.revokedAt, lastSeenAt: schema.userSessions.lastSeenAt })
    .from(schema.userSessions)
    .where(and(eq(schema.userSessions.userId, userId), eq(schema.userSessions.sessionId, sessionId)))
    .limit(1);

  if (!isActiveSessionRecord(rows[0])) return false;

  // Throttle lastSeenAt updates to every 5 minutes
  if (Date.now() - rows[0].lastSeenAt.getTime() > 5 * 60 * 1000) {
    db.update(schema.userSessions)
      .set({ lastSeenAt: new Date() })
      .where(and(eq(schema.userSessions.id, rows[0].id), isNull(schema.userSessions.revokedAt)))
      .catch(() => {});
  }
  return true;
}

export interface ResolveAuthUserDeps {
  loadUser?: (userId: number, expectedTokenVersion?: number) => Promise<AuthUser | null>;
  isSessionActive?: (userId: number, sessionId: string) => Promise<boolean>;
}

export async function resolveAuthUser(
  req: Request,
  deps: ResolveAuthUserDeps = {}
): Promise<
  { user: AuthUser; sessionId?: string; authMethod: 'SESSION' | 'GOOGLE' } | AuthResolutionError | null
> {
  const loadUser = deps.loadUser ?? loadUserById;
  const checkSessionActive = deps.isSessionActive ?? isSessionRecordActive;

  // 1. Check Authorization: Bearer <token> (works across iframes & blocked 3P cookies)
  // If an Authorization: Bearer header is present, never fall back to the session cookie.
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && /^Bearer(?:\s|$)/i.test(authHeader)) {
    const bearerToken = authHeader.replace(/^Bearer\s*/i, '').trim();
    if (!bearerToken) {
      return null;
    }
    const hmacSession = verifySessionToken(bearerToken);
    if (!hmacSession) {
      return null;
    }
    const user = await loadUser(hmacSession.userId, hmacSession.tv);
    if (
      !user ||
      !Number.isSafeInteger(user.tokenVersion) ||
      user.tokenVersion !== hmacSession.tv ||
      !(await checkSessionActive(user.id, hmacSession.sid))
    ) {
      return null;
    }
    return {
      user,
      sessionId: hmacSession.sid,
      authMethod: hmacSession.am === 'GOOGLE' ? 'GOOGLE' : 'SESSION',
    };
  }

  // 2. Check signed HttpOnly session cookie (Email/Phone + Password or Demo login)
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = verifySessionToken(cookieToken);
  if (session) {
    const user = await loadUser(session.userId, session.tv);
    if (
      user &&
      Number.isSafeInteger(user.tokenVersion) &&
      user.tokenVersion === session.tv &&
      (await checkSessionActive(user.id, session.sid))
    ) {
      return {
        user,
        sessionId: session.sid,
        authMethod: session.am === 'GOOGLE' ? 'GOOGLE' : 'SESSION',
      };
    }
  }

  return null;
}

export async function resolveFirebaseSessionUser(
  idToken: string
): Promise<{ user: AuthUser } | AuthResolutionError | null> {
  if (!adminAuth || !idToken) return null;

  try {
    const decoded = await adminAuth.verifyIdToken(idToken, true);
    const firebaseAccount = await resolveFirebaseAccount(
      {
        uid: decoded.uid,
        email: decoded.email,
        emailVerified: decoded.email_verified,
      },
      {
        async findByUid(uid) {
          const [user] = await db.select().from(schema.users).where(eq(schema.users.uid, uid)).limit(1);
          return user ?? null;
        },
        async findByEmail(email) {
          const [user] = await db.select().from(schema.users).where(eq(schema.users.email, email)).limit(1);
          return user ?? null;
        },
        async linkUnlinkedAccount(userId, email, uid) {
          const [user] = await db
            .update(schema.users)
            .set({ uid, updatedAt: new Date() })
            .where(
              and(
                eq(schema.users.id, userId),
                eq(schema.users.email, email),
                isNull(schema.users.uid),
                eq(schema.users.isActive, true),
                inArray(schema.users.role, ['OWNER', 'MANAGER', 'TENANT'])
              )
            )
            .returning();
          return user ?? null;
        },
      }
    );

    if (firebaseAccount.kind === 'REJECTED') {
      const normalizedEmail = decoded.email?.trim().toLowerCase();
      if (decoded.email_verified === true && normalizedEmail) {
        const [pendingInvite] = await db
          .select({ id: schema.invitations.id })
          .from(schema.invitations)
          .where(
            and(
              sql`lower(trim(${schema.invitations.email})) = ${normalizedEmail}`,
              isNull(schema.invitations.acceptedAt),
              isNull(schema.invitations.revokedAt),
              isNull(schema.invitations.expiredAt),
              gt(schema.invitations.expiresAt, new Date())
            )
          )
          .limit(1);
        if (pendingInvite) {
          return {
            authError: {
              code: 'INVITATION_PENDING',
              message:
                'You have a pending invite — please open your invite link from WhatsApp or Email to activate your account with Google.',
            },
          };
        }

        const [existingByEmail] = await db
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(sql`lower(trim(${schema.users.email})) = ${normalizedEmail}`)
          .limit(1);
        if (!existingByEmail) {
          return {
            authError: {
              code: 'ACCOUNT_NOT_FOUND',
              message:
                'No PGMantra account is linked to this Google email yet. Sign in with your phone/email and password first, then link Google in Account Settings.',
            },
          };
        }
      }
      return googleDemoAccessRequired();
    }

    const user = await loadUserById(
      firebaseAccount.account.id,
      firebaseAccount.account.tokenVersion ?? 1,
      { skipEmailVerificationCheck: Boolean(decoded.email_verified) }
    );
    return user ? { user } : googleDemoAccessRequired();
  } catch (err) {
    logServerError('auth.firebase_token_verification_failed', err);
    return null;
  }
}

export function createRequireAuth(resolveUser = resolveAuthUser) {
  return async function requireAuthMiddleware(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const resolved = await resolveUser(req);
      if (!resolved) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      if ('authError' in resolved) {
        return res.status(403).json({
          code: resolved.authError.code,
          error: resolved.authError.message,
        });
      }
      if (
        resolved.user.role === 'ADMIN' &&
        req.baseUrl !== '/api/platform' &&
        req.baseUrl !== '/api/account'
      ) {
        return res.status(403).json({ error: 'Insufficient permissions for this action' });
      }
      const organizationPropertyIds =
        resolved.user.role === 'OWNER' || resolved.user.role === 'MANAGER'
          ? await db
              .select({ id: schema.properties.id })
              .from(schema.properties)
              .where(
                and(
                  eq(schema.properties.organizationId, resolved.user.organizationId),
                  isNull(schema.properties.deletedAt)
                )
              )
              .then((properties) => properties.map((property) => property.id))
          : [];
      req.user = { ...resolved.user, organizationPropertyIds };
      req.sessionId = resolved.sessionId;
      req.authMethod = resolved.authMethod;
      next();
    } catch (err) {
      logServerError('auth.require_auth_failed', err, { req, res });
      return res.status(500).json({ error: 'Authentication check failed' });
    }
  };
}

export const requireAuth = createRequireAuth();

export function requireRole(...allowedRoles: AuthenticatedRole[]) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions for this action' });
    }
    next();
  };
}

export function createRequirePlatformAdmin(
  getOrganizationSlug: (organizationId: number) => Promise<string | null> = async (organizationId) => {
    const [organization] = await db
      .select({ slug: schema.organizations.slug })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, organizationId))
      .limit(1);
    return organization?.slug ?? null;
  }
) {
  return function requirePlatformAdminMiddleware(req: AuthRequest, res: Response, next: NextFunction) {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Insufficient permissions for this action' });
    }

    getOrganizationSlug(req.user.organizationId)
      .then((organizationSlug) => {
        if (organizationSlug !== PLATFORM_ORG_SLUG) {
          return res.status(403).json({ error: 'Insufficient permissions for this action' });
        }
        next();
      })
      .catch((err) => {
        logServerError('auth.require_platform_admin_failed', err, {
          req,
          res,
          actorId: req.user?.id,
          organizationId: req.user?.organizationId,
        });
        res.status(500).json({ error: 'Authorization check failed' });
      });
  };
}

export const requirePlatformAdmin = createRequirePlatformAdmin();
