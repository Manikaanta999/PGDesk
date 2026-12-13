export const DEFAULT_MAX_OTP_ATTEMPTS = 5;

/**
 * Progressive cooldown schedule (in seconds) indexed by (attemptNumber - 1):
 * - Attempt 1: 0s
 * - Attempt 2: 0s
 * - Attempt 3: 30s cooldown
 * - Attempt 4: 120s cooldown
 * - Attempt 5+: 900s (15 min) lockout + code invalidation
 */
export const OTP_COOLDOWN_SCHEDULE_SECONDS = [0, 0, 30, 120, 900] as const;

export interface AccountLockoutEvaluation {
  locked: boolean;
  retryAfterSeconds: number;
  lockedUntil: Date | null;
}

export interface NextOtpFailureOutcome {
  failedAttempts: number;
  lockedUntil: Date | null;
  retryAfterSeconds: number;
  invalidateCode: boolean;
}

export function evaluateAccountLockout(params: {
  failedAttempts: number | null | undefined;
  lockedUntil: Date | null | undefined;
  now?: Date;
}): AccountLockoutEvaluation {
  const now = params.now ?? new Date();
  const lockedUntil = params.lockedUntil ?? null;
  if (!lockedUntil) {
    return { locked: false, retryAfterSeconds: 0, lockedUntil: null };
  }
  const remainingMs = lockedUntil.getTime() - now.getTime();
  if (remainingMs <= 0) {
    return { locked: false, retryAfterSeconds: 0, lockedUntil: null };
  }
  return {
    locked: true,
    retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
    lockedUntil,
  };
}

export function computeNextOtpFailure(params: {
  failedAttempts: number | null | undefined;
  now?: Date;
  maxAttempts?: number;
}): NextOtpFailureOutcome {
  const now = params.now ?? new Date();
  const maxAttempts = params.maxAttempts ?? DEFAULT_MAX_OTP_ATTEMPTS;
  const currentAttempts = Math.max(0, Math.floor(params.failedAttempts ?? 0));
  const nextAttempts = currentAttempts + 1;
  const invalidateCode = nextAttempts >= maxAttempts;

  const scheduleIndex = Math.min(nextAttempts - 1, OTP_COOLDOWN_SCHEDULE_SECONDS.length - 1);
  const retryAfterSeconds = OTP_COOLDOWN_SCHEDULE_SECONDS[scheduleIndex] ?? 900;
  const lockedUntil =
    retryAfterSeconds > 0 ? new Date(now.getTime() + retryAfterSeconds * 1000) : null;

  return {
    failedAttempts: nextAttempts,
    lockedUntil,
    retryAfterSeconds,
    invalidateCode,
  };
}

export interface RateLimiter {
  checkRateLimit(key: string, maxRequests: number, windowMs: number, now?: Date): Promise<boolean>;
}

export function createInMemoryRateLimiter(): RateLimiter {
  const buckets = new Map<string, { count: number; resetAtMs: number }>();

  return {
    async checkRateLimit(
      key: string,
      maxRequests: number,
      windowMs: number,
      now: Date = new Date()
    ): Promise<boolean> {
      const nowMs = now.getTime();
      if (buckets.size > 5000) {
        for (const [k, entry] of buckets.entries()) {
          if (entry.resetAtMs <= nowMs) {
            buckets.delete(k);
          }
        }
      }

      const existing = buckets.get(key);
      if (!existing || existing.resetAtMs <= nowMs) {
        buckets.set(key, { count: 1, resetAtMs: nowMs + windowMs });
        return 1 <= maxRequests;
      }

      if (existing.count < maxRequests) {
        existing.count += 1;
        return true;
      }

      existing.count = maxRequests + 1;
      return false;
    },
  };
}
