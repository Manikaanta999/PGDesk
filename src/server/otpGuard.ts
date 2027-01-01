import type { Response } from 'express';
import { asc, eq, or } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { createInMemoryRateLimiter } from '../lib/otpPolicy.ts';
import { checkRateLimit as dbCheckRateLimit } from '../lib/security.ts';

export type OtpGuardUserRecord = typeof schema.users.$inferSelect;
export type OtpGuardTransaction = Pick<typeof db, 'select' | 'update' | 'insert' | 'delete'>;

export type OtpGuardUserLookup =
  | { kind: 'id'; userId: number }
  | { kind: 'email'; email: string }
  | { kind: 'identifier'; identifier: string; normalizedPhone: string };

export interface OtpGuardStore {
  checkRateLimit(key: string, maxRequests: number, windowMs: number): Promise<boolean>;
  withLockedUser<T>(
    lookup: OtpGuardUserLookup,
    fn: (
      user: OtpGuardUserRecord | null,
      updateUser: (patch: Partial<typeof schema.users.$inferInsert>) => Promise<OtpGuardUserRecord>,
      tx?: OtpGuardTransaction
    ) => Promise<T>
  ): Promise<T>;
}

export function formatLockoutResponse(
  res: Response,
  retryAfterSeconds: number,
  message = 'Too many failed verification attempts. Please wait before trying again.'
) {
  const safeRetryAfter = Math.max(1, Math.ceil(retryAfterSeconds));
  res.setHeader('Retry-After', String(safeRetryAfter));
  return res.status(429).json({
    code: 'ACCOUNT_OTP_LOCKED',
    error: message,
    retryAfterSeconds: safeRetryAfter,
  });
}

function buildLookupCondition(lookup: OtpGuardUserLookup) {
  if (lookup.kind === 'id') {
    return eq(schema.users.id, lookup.userId);
  }
  if (lookup.kind === 'email') {
    return eq(schema.users.email, lookup.email.trim().toLowerCase());
  }
  const identifier = lookup.identifier.trim().toLowerCase();
  if (!identifier.includes('@') && lookup.normalizedPhone.length === 10) {
    return or(eq(schema.users.email, identifier), eq(schema.users.phone, lookup.normalizedPhone));
  }
  return eq(schema.users.email, identifier);
}

export function selectOtpGuardUser(
  candidates: OtpGuardUserRecord[],
  lookup: OtpGuardUserLookup
): OtpGuardUserRecord | null {
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort((a, b) => a.id - b.id);
  if (lookup.kind === 'id' || lookup.kind === 'email') {
    return sorted[0] ?? null;
  }

  const identifierLower = lookup.identifier.trim().toLowerCase();
  const exactEmailMatch = sorted.find((u) => (u.email ?? '').toLowerCase() === identifierLower);
  if (exactEmailMatch) {
    return exactEmailMatch;
  }

  // Phone numbers are non-unique in schema.users. Never pick arbitrarily across multiple active accounts.
  const activeMatches = sorted.filter((u) => u.isActive);
  if (activeMatches.length === 1) {
    return activeMatches[0];
  }
  if (activeMatches.length > 1) {
    return null;
  }
  return sorted.length === 1 ? sorted[0] : null;
}

export function createDbOtpGuardStore(): OtpGuardStore {
  return {
    checkRateLimit(key, maxRequests, windowMs) {
      return dbCheckRateLimit(key, maxRequests, windowMs);
    },
    async withLockedUser(lookup, fn) {
      return db.transaction(async (tx) => {
        const condition = buildLookupCondition(lookup);
        const rows = await tx
          .select()
          .from(schema.users)
          .where(condition)
          .orderBy(asc(schema.users.id))
          .for('update');
        const user = selectOtpGuardUser(rows, lookup);
        const updateUser = async (patch: Partial<typeof schema.users.$inferInsert>) => {
          if (!user) {
            throw new Error('Cannot update nonexistent user in withLockedUser');
          }
          const [updated] = await tx
            .update(schema.users)
            .set({ ...patch, updatedAt: new Date() })
            .where(eq(schema.users.id, user.id))
            .returning();
          return updated;
        };
        return fn(user, updateUser, tx);
      });
    },
  };
}

export function createMemoryOtpGuardStore(
  initialUsers: Array<Partial<OtpGuardUserRecord> & { id: number; email: string }>,
  nowProvider: () => Date = () => new Date()
): OtpGuardStore & { getUsers(): OtpGuardUserRecord[] } {
  const rateLimiter = createInMemoryRateLimiter();
  const users: OtpGuardUserRecord[] = initialUsers.map((u) => ({
    uid: null,
    organizationId: 1,
    name: 'Test User',
    phone: null,
    photoUrl: null,
    passwordHash: null,
    role: 'TENANT',
    assignedPropertyIds: [],
    isActive: true,
    emailVerified: true,
    phoneVerified: false,
    emailVerificationTokenHash: null,
    emailVerificationExpiresAt: null,
    tokenVersion: 1,
    lastLoginAt: null,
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
    deleteAccountCodeHash: null,
    deleteAccountExpiresAt: null,
    deleteAccountFailedAttempts: 0,
    deleteAccountLockedUntil: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...u,
  }));

  let mutex = Promise.resolve();

  function matchesLookup(u: OtpGuardUserRecord, lookup: OtpGuardUserLookup): boolean {
    if (lookup.kind === 'id') return u.id === lookup.userId;
    if (lookup.kind === 'email') return (u.email ?? '').toLowerCase() === lookup.email.trim().toLowerCase();
    const idLower = lookup.identifier.trim().toLowerCase();
    if ((u.email ?? '').toLowerCase() === idLower) return true;
    if (!idLower.includes('@') && lookup.normalizedPhone.length === 10 && u.phone === lookup.normalizedPhone) return true;
    return false;
  }

  return {
    checkRateLimit(key, maxRequests, windowMs) {
      return rateLimiter.checkRateLimit(key, maxRequests, windowMs, nowProvider());
    },
    async withLockedUser(lookup, fn) {
      let release!: () => void;
      const prev = mutex;
      mutex = new Promise<void>((resolve) => {
        release = resolve;
      });
      await prev;
      try {
        const matched = users.filter((u) => matchesLookup(u, lookup));
        const selected = selectOtpGuardUser(matched, lookup);
        const index = selected ? users.findIndex((u) => u.id === selected.id) : -1;
        const user = index >= 0 ? { ...users[index] } : null;
        const updateUser = async (patch: Partial<typeof schema.users.$inferInsert>) => {
          if (index < 0) {
            throw new Error('Cannot update nonexistent user in memory OtpGuardStore');
          }
          const updated: OtpGuardUserRecord = {
            ...users[index],
            ...patch,
            updatedAt: nowProvider(),
          } as OtpGuardUserRecord;
          users[index] = updated;
          return { ...updated };
        };
        return await fn(user, updateUser);
      } finally {
        release();
      }
    },
    getUsers() {
      return users.map((u) => ({ ...u }));
    },
  };
}
