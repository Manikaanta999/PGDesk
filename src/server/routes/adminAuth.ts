import { type RequestHandler, Router } from 'express';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { db, schema } from '../../db/index.ts';
import { canAdminResetUserPassword } from '../../lib/authPolicy.ts';
import { checkRateLimit, hashPassword } from '../../lib/security.ts';
import { adminResetPasswordSchema } from '../../lib/validation.ts';
import { AuthRequest, requireAuth, requireRole } from '../../middleware/auth.ts';
import { logAudit } from '../audit.ts';
import { revokeFirebaseRefreshTokens } from '../../lib/firebase-admin.ts';
import { enqueueOutboxNotificationSafe, formatIstTimestamp } from '../transactionalOutbox.ts';
import { logServerError } from '../safeLogger.ts';

export interface AdminAuthUserRecord {
  id: number;
  uid: string | null;
  organizationId: number;
  name: string;
  email: string;
  phone: string | null;
  role: typeof schema.users.$inferSelect['role'];
  isActive: boolean;
  passwordHash: string | null;
  tokenVersion: number | null;
  lastLoginAt: Date | null;
}

export interface AdminAuthRouterDeps {
  authMiddleware?: RequestHandler;
  rateLimitCheck?: (key: string, maxRequests: number, windowMs: number) => Promise<boolean>;
  listResettableUsers?: (organizationId: number) => Promise<AdminAuthUserRecord[]>;
  findTargetUser?: (userId: number, organizationId: number) => Promise<AdminAuthUserRecord | null>;
  revokeFirebaseTokens?: typeof revokeFirebaseRefreshTokens;
  applyPasswordReset?: (params: {
    userId: number;
    organizationId: number;
    passwordHash: string;
    tokenVersion: number;
  }) => Promise<void>;
  recordAudit?: typeof logAudit;
}

export function createAdminAuthRouter(deps: AdminAuthRouterDeps = {}) {
  const router = Router();
  const authMiddleware = deps.authMiddleware ?? requireAuth;
  const rateLimitCheck = deps.rateLimitCheck ?? checkRateLimit;
  const revokeFirebaseTokens = deps.revokeFirebaseTokens ?? revokeFirebaseRefreshTokens;
  const recordAudit = deps.recordAudit ?? logAudit;

  const listResettableUsers =
    deps.listResettableUsers ??
    (async (organizationId: number) => {
      const rows = await db
        .select({
          id: schema.users.id,
          uid: schema.users.uid,
          organizationId: schema.users.organizationId,
          name: schema.users.name,
          email: schema.users.email,
          phone: schema.users.phone,
          role: schema.users.role,
          isActive: schema.users.isActive,
          passwordHash: schema.users.passwordHash,
          tokenVersion: schema.users.tokenVersion,
          lastLoginAt: schema.users.lastLoginAt,
        })
        .from(schema.users)
        .where(
          and(
            eq(schema.users.organizationId, organizationId),
            inArray(schema.users.role, ['MANAGER', 'TENANT'])
          )
        )
        .orderBy(asc(schema.users.role), asc(schema.users.name));
      return rows;
    });

  const findTargetUser =
    deps.findTargetUser ??
    (async (userId: number, organizationId: number) => {
      const [target] = await db
        .select()
        .from(schema.users)
        .where(and(eq(schema.users.id, userId), eq(schema.users.organizationId, organizationId)))
        .limit(1);
      return target ?? null;
    });

  const applyPasswordReset =
    deps.applyPasswordReset ??
    (async ({ userId, organizationId, passwordHash, tokenVersion }) => {
      await db
        .update(schema.users)
        .set({
          passwordHash,
          emailVerified: true,
          otpCodeHash: null,
          otpExpiresAt: null,
          resetTokenHash: null,
          resetTokenExpiresAt: null,
          tokenVersion,
          updatedAt: new Date(),
        })
        .where(and(eq(schema.users.id, userId), eq(schema.users.organizationId, organizationId)));

      await db
        .update(schema.userSessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(schema.userSessions.userId, userId), isNull(schema.userSessions.revokedAt)));
    });

  /**
   * List resettable accounts (MANAGER and TENANT) inside the authenticated OWNER's organization.
   * Never exposes password hashes, reset tokens, or users from other organizations.
   */
  router.get('/users', authMiddleware, requireRole('OWNER'), async (req: AuthRequest, res) => {
    try {
      const actor = req.user!;
      const rows = await listResettableUsers(actor.organizationId);

      return res.json({
        users: rows.map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          phone: u.phone,
          role: u.role,
          isActive: u.isActive,
          hasPassword: Boolean(u.passwordHash),
          lastLoginAt: u.lastLoginAt,
        })),
      });
    } catch (err) {
      logServerError('admin_auth.list_users_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to load organization accounts' });
    }
  });

  /**
   * Organization administrator-only password reset for MANAGER and TENANT accounts
   * within the authenticated OWNER's own organization.
   */
  router.post(
    '/users/:userId/reset-password',
    authMiddleware,
    requireRole('OWNER'),
    async (req: AuthRequest, res) => {
      try {
        const actor = req.user!;
        if (actor.role !== 'OWNER') {
          return res.status(403).json({ error: 'Insufficient permissions for this action' });
        }
        if (!(await rateLimitCheck(`admin-reset:${actor.id}`, 20, 15 * 60 * 1000))) {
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

        const target = await findTargetUser(targetUserId, actor.organizationId);

        if (!target) {
          return res.status(404).json({ error: 'Account not found in your organization' });
        }

        if (target.role === 'ADMIN') {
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
          const firebaseRevocation = await revokeFirebaseTokens(target.uid);
          if (!firebaseRevocation.ok) {
            return res.status(503).json({
              code: 'FIREBASE_REVOCATION_FAILED',
              error: 'Could not revoke Firebase credentials. The password was not reset.',
            });
          }
        }

        const nextVersion = (target.tokenVersion ?? 1) + 1;
        await applyPasswordReset({
          userId: target.id,
          organizationId: actor.organizationId,
          passwordHash: hashPassword(parsed.data.newPassword),
          tokenVersion: nextVersion,
        });

        await recordAudit({
          user: actor,
          action: 'ADMIN_PASSWORD_RESET',
          entityType: 'USER',
          entityId: target.id,
          metadata: {
            targetRole: target.role,
          },
        });

        if (!deps.applyPasswordReset && target.email?.trim()) {
          await enqueueOutboxNotificationSafe({
            organizationId: actor.organizationId,
            userId: target.id,
            channel: 'EMAIL',
            notificationType: 'PASSWORD_RESET',
            idempotencyKey: `admin-pwd-reset:${target.id}:${nextVersion}`,
            payloadJson: {
              recipient: target.email.trim(),
              recipientName: target.name,
              changedAt: formatIstTimestamp(new Date()),
              actionLabelText: 'A temporary password was set by your organization owner',
            },
          });
        }

        return res.json({
          ok: true,
          message: `Temporary password set for ${target.name}. Active sessions for this account have been signed out.`,
        });
      } catch (err) {
        logServerError('admin_auth.reset_password_failed', err, {
          req,
          res,
          actorId: req.user?.id,
          organizationId: req.user?.organizationId,
        });
        return res.status(500).json({ error: 'Failed to reset user password' });
      }
    }
  );

  return router;
}

export const adminAuthRouter = createAdminAuthRouter();
