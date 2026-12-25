import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { AuthenticatedRole } from './authRoles.ts';
import { isLocalAuthTestMode } from './authTestMode.ts';
import { PASSWORD_VERIFY_MAX_LENGTH } from './passwordPolicy.ts';

export { PASSWORD_VERIFY_MAX_LENGTH };

const KNOWN_INSECURE_SESSION_SECRETS = new Set([
  'pgdesk-dev-session-secret-change-in-production-2026',
  'replace-with-32-char-random-secret',
]);

let processLocalSessionSecret: string | null = null;

function validateProductionSessionSecret(secret: string): void {
  if (!secret.trim()) {
    throw new Error('SESSION_SECRET is required in production.');
  }
  if (KNOWN_INSECURE_SESSION_SECRETS.has(secret.trim())) {
    throw new Error('SESSION_SECRET is using a known placeholder value.');
  }

  if (!/^[A-Za-z0-9_-]+$/.test(secret)) {
    throw new Error(
      "SESSION_SECRET must be canonical base64url. Generate it with crypto.randomBytes(32).toString('base64url')."
    );
  }

  const decoded = Buffer.from(secret, 'base64url');
  if (decoded.length !== 32) {
    throw new Error(
      "SESSION_SECRET must decode to exactly 32 bytes. Generate it with crypto.randomBytes(32).toString('base64url')."
    );
  }
  if (decoded.toString('base64url') !== secret) {
    throw new Error(
      "SESSION_SECRET must be canonical base64url. Generate it with crypto.randomBytes(32).toString('base64url')."
    );
  }
}

export function getSessionSecret(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.SESSION_SECRET;
  if (configured?.trim()) {
    if (env.NODE_ENV === 'production') {
      validateProductionSessionSecret(configured);
    }
    return configured.trim();
  }

  if (env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET is required in production.');
  }

  if (!processLocalSessionSecret) {
    processLocalSessionSecret = crypto.randomBytes(32).toString('base64');
  }
  return processLocalSessionSecret;
}

export function validateSessionSecret(env: NodeJS.ProcessEnv = process.env): void {
  getSessionSecret(env);
  if (env.NODE_ENV === 'production' && env.ENABLE_DEMO_MODE?.trim().toLowerCase() === 'true') {
    throw new Error('ENABLE_DEMO_MODE must be disabled in production.');
  }
}

export function hashPassword(password: string): string {
  if (typeof password !== 'string' || password.length === 0 || password.length > PASSWORD_VERIFY_MAX_LENGTH) {
    throw new Error(`Password length must be between 1 and ${PASSWORD_VERIFY_MAX_LENGTH} characters.`);
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string | null | undefined): boolean {
  if (
    typeof password !== 'string' ||
    !password ||
    password.length > PASSWORD_VERIFY_MAX_LENGTH ||
    !storedHash ||
    !storedHash.includes(':')
  ) {
    return false;
  }
  try {
    const [salt, keyHex] = storedHash.split(':');
    if (!salt || !keyHex || keyHex.length % 2 !== 0) return false;
    const derived = crypto.scryptSync(password, salt, 64);
    const keyBuf = Buffer.from(keyHex, 'hex');
    if (derived.length === 0 || derived.length !== keyBuf.length) return false;
    return crypto.timingSafeEqual(derived, keyBuf);
  } catch {
    return false;
  }
}

export interface SessionPayload {
  userId: number;
  organizationId: number;
  role: AuthenticatedRole;
  tv?: number;
  sid: string;
  am?: 'SESSION' | 'GOOGLE';
  exp: number;
}

const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidSessionId(sessionId: unknown): sessionId is string {
  return typeof sessionId === 'string' && UUID_V4_PATTERN.test(sessionId);
}

export function signSessionToken(payload: Omit<SessionPayload, 'exp'>, ttlSeconds = 60 * 60 * 24 * 7): string {
  if (!isValidSessionId(payload.sid)) {
    throw new Error('A valid UUID session ID is required.');
  }
  const tv = payload.tv ?? 1;
  if (!Number.isInteger(tv) || tv < 1) {
    throw new Error('A valid positive integer token version is required.');
  }
  const full: SessionPayload = {
    ...payload,
    tv,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const body = Buffer.from(JSON.stringify(full)).toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifySessionToken(token: string | undefined | null): SessionPayload | null {
  if (!token || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    if (!isValidSessionId(parsed.sid)) return null;
    if (
      parsed.role !== 'OWNER' &&
      parsed.role !== 'MANAGER' &&
      parsed.role !== 'TENANT' &&
      parsed.role !== 'ADMIN'
    ) return null;
    if (!Number.isInteger(parsed.userId) || parsed.userId <= 0) return null;
    if (!Number.isInteger(parsed.organizationId) || parsed.organizationId <= 0) return null;
    if (typeof parsed.tv !== 'number' || !Number.isInteger(parsed.tv) || parsed.tv < 1) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isTokenVersionCurrent(expected: number | undefined, current: number): boolean {
  if (expected === undefined) return true;
  return Number.isInteger(expected) && expected >= 1 && expected === current;
}

export function isSessionRecordActive(record: { revokedAt: Date | null } | undefined): boolean {
  return Boolean(record && record.revokedAt === null);
}

let nextRateLimitSweepAt = 0;

export function toUtcTimestampWithoutTimezone(value: Date): string {
  return value.toISOString().slice(0, -1);
}

export async function checkRateLimit(key: string, maxRequests: number, windowMs: number): Promise<boolean> {
  const now = new Date();
  const resetAt = new Date(now.getTime() + windowMs);
  const nowTimestamp = toUtcTimestampWithoutTimezone(now);
  const resetAtTimestamp = toUtcTimestampWithoutTimezone(resetAt);
  const { db, schema } = await import('../db/index.ts');

  if (now.getTime() >= nextRateLimitSweepAt) {
    nextRateLimitSweepAt = now.getTime() + 60_000;
    await db.execute(sql`
      WITH expired AS (
        SELECT key_hash
        FROM ${schema.rateLimitBuckets}
        WHERE ${schema.rateLimitBuckets.resetAt} <= ${nowTimestamp}
        LIMIT 1000
      )
      DELETE FROM ${schema.rateLimitBuckets}
      WHERE ${schema.rateLimitBuckets.keyHash} IN (SELECT key_hash FROM expired)
    `);
  }

  const [bucket] = await db
    .insert(schema.rateLimitBuckets)
    .values({ keyHash: hashToken(key), count: 1, resetAt })
    .onConflictDoUpdate({
      target: schema.rateLimitBuckets.keyHash,
      set: {
        count: sql`CASE
          WHEN ${schema.rateLimitBuckets.resetAt} <= ${nowTimestamp} THEN 1
          WHEN ${schema.rateLimitBuckets.count} < ${maxRequests} THEN ${schema.rateLimitBuckets.count} + 1
          ELSE ${maxRequests + 1}
        END`,
        resetAt: sql`CASE
          WHEN ${schema.rateLimitBuckets.resetAt} <= ${nowTimestamp} THEN ${resetAtTimestamp}
          ELSE ${schema.rateLimitBuckets.resetAt}
        END`,
      },
    })
    .returning({ count: schema.rateLimitBuckets.count });

  return Boolean(bucket && bucket.count <= maxRequests);
}

export function isDemoModeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (isLocalAuthTestMode(env)) return false;
  return env.NODE_ENV !== 'production' && env.ENABLE_DEMO_MODE?.trim().toLowerCase() === 'true';
}

export function createInvitationToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function generateSixDigitOtp(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export const PASSWORD_RESET_OTP_PURPOSE = 'password_reset' as const;
export const ACCOUNT_OTP_VERIFY_PURPOSE = 'account_otp_verify' as const;
export const EMAIL_CHANGE_OTP_PURPOSE = 'email_change' as const;
export const PHONE_CHANGE_OTP_PURPOSE = 'phone_change' as const;
export const ACCOUNT_DELETE_OTP_PURPOSE = 'account_delete' as const;
export type AccountOtpPurpose =
  | typeof ACCOUNT_OTP_VERIFY_PURPOSE
  | typeof EMAIL_CHANGE_OTP_PURPOSE
  | typeof PHONE_CHANGE_OTP_PURPOSE
  | typeof ACCOUNT_DELETE_OTP_PURPOSE;
export const RESET_OTP_DIGEST_SCHEME = 'hmac-sha256' as const;
export const RESET_OTP_DIGEST_VERSION = 'v1' as const;
const DEFAULT_RESET_OTP_KEY_ID = 'k1';
const RESET_OTP_KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;
const RESET_OTP_PURPOSE_PATTERN = /^[a-z0-9_-]{1,64}$/;
const SIX_DIGIT_OTP_PATTERN = /^\d{6}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;

const KNOWN_INSECURE_RESET_OTP_KEYS = new Set([
  'pgdesk-dev-session-secret-change-in-production-2026',
  'replace-with-32-char-random-secret',
  'replace-with-32-char-reset-otp-hmac-key',
  'replace_with_32_byte_base64url_reset_otp_hmac_key',
  'replace_with_32_byte_base64url_secret',
  'change_me',
  'changeme',
]);

export class ResetOtpConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResetOtpConfigError';
  }
}

export interface ResetOtpHmacKeyring {
  activeKeyId: string;
  keys: ReadonlyMap<string, Buffer>;
}

function validateResetOtpKeyMaterial(
  rawKey: unknown,
  label: string,
  sessionSecret: string | undefined
): Buffer {
  if (typeof rawKey !== 'string') {
    throw new ResetOtpConfigError(`${label} must be a non-empty string.`);
  }
  const trimmed = rawKey.trim();
  if (!trimmed) {
    throw new ResetOtpConfigError(`${label} is required.`);
  }
  const lower = trimmed.toLowerCase();
  if (
    KNOWN_INSECURE_RESET_OTP_KEYS.has(lower) ||
    /^(replace[-_]?with[-_]|change[-_]?me|placeholder)/i.test(trimmed)
  ) {
    throw new ResetOtpConfigError(`${label} must not use a placeholder value.`);
  }
  if (Buffer.byteLength(trimmed, 'utf8') < 32) {
    throw new ResetOtpConfigError(`${label} must be at least 32 bytes.`);
  }
  if (new Set(trimmed).size < 8) {
    throw new ResetOtpConfigError(`${label} lacks sufficient character diversity.`);
  }
  if (sessionSecret && trimmed === sessionSecret) {
    throw new ResetOtpConfigError(`${label} must be distinct from SESSION_SECRET.`);
  }
  return Buffer.from(trimmed, 'utf8');
}

export function getResetOtpHmacKeyring(env: NodeJS.ProcessEnv = process.env): ResetOtpHmacKeyring {
  const sessionSecret = env.SESSION_SECRET?.trim() || undefined;
  const activeKeyId = env.PGDESK_RESET_OTP_HMAC_KEY_ID?.trim() || DEFAULT_RESET_OTP_KEY_ID;
  if (!RESET_OTP_KEY_ID_PATTERN.test(activeKeyId)) {
    throw new ResetOtpConfigError('PGDESK_RESET_OTP_HMAC_KEY_ID is invalid.');
  }

  const activeKeyBuf = validateResetOtpKeyMaterial(
    env.PGDESK_RESET_OTP_HMAC_KEY,
    'PGDESK_RESET_OTP_HMAC_KEY',
    sessionSecret
  );

  const keys = new Map<string, Buffer>();
  const serializedKeyring = env.PGDESK_RESET_OTP_HMAC_KEYS?.trim();
  if (serializedKeyring) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(serializedKeyring);
    } catch {
      throw new ResetOtpConfigError('PGDESK_RESET_OTP_HMAC_KEYS must be a JSON object of versioned keys.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ResetOtpConfigError('PGDESK_RESET_OTP_HMAC_KEYS must be a JSON object of versioned keys.');
    }
    for (const [keyId, secret] of Object.entries(parsed)) {
      if (!RESET_OTP_KEY_ID_PATTERN.test(keyId)) {
        throw new ResetOtpConfigError(`Invalid key identifier "${keyId}" in PGDESK_RESET_OTP_HMAC_KEYS.`);
      }
      const keyBuf = validateResetOtpKeyMaterial(
        secret,
        `PGDESK_RESET_OTP_HMAC_KEYS[${keyId}]`,
        sessionSecret
      );
      keys.set(keyId, keyBuf);
    }
    const existingActive = keys.get(activeKeyId);
    if (existingActive && !crypto.timingSafeEqual(existingActive, activeKeyBuf)) {
      throw new ResetOtpConfigError(
        `PGDESK_RESET_OTP_HMAC_KEY does not match key "${activeKeyId}" in PGDESK_RESET_OTP_HMAC_KEYS.`
      );
    }
  }

  keys.set(activeKeyId, activeKeyBuf);
  return { activeKeyId, keys };
}

function resolveResetOtpKeyring(
  envOrKeyring: NodeJS.ProcessEnv | ResetOtpHmacKeyring = process.env
): ResetOtpHmacKeyring {
  if (
    envOrKeyring &&
    typeof envOrKeyring === 'object' &&
    'activeKeyId' in envOrKeyring &&
    'keys' in envOrKeyring &&
    envOrKeyring.keys instanceof Map
  ) {
    return envOrKeyring as ResetOtpHmacKeyring;
  }
  return getResetOtpHmacKeyring(envOrKeyring as NodeJS.ProcessEnv);
}

function computeResetOtpHmacDigest(params: {
  key: Buffer;
  keyId: string;
  purpose: string;
  userId: number;
  otp: string;
}): Buffer {
  return crypto
    .createHmac('sha256', params.key)
    .update('pgdesk:otp:v1\0')
    .update(params.keyId)
    .update('\0')
    .update(params.purpose)
    .update('\0')
    .update(String(params.userId))
    .update('\0')
    .update(params.otp)
    .digest();
}

export function hashPasswordResetOtp(
  params: {
    userId: number;
    otp: string;
    purpose?: string;
  },
  envOrKeyring: NodeJS.ProcessEnv | ResetOtpHmacKeyring = process.env
): string {
  const keyring = resolveResetOtpKeyring(envOrKeyring);
  const purpose = params.purpose ?? PASSWORD_RESET_OTP_PURPOSE;
  if (!RESET_OTP_PURPOSE_PATTERN.test(purpose)) {
    throw new Error('Invalid OTP purpose.');
  }
  if (!Number.isSafeInteger(params.userId) || params.userId <= 0) {
    throw new Error('A valid positive integer userId is required.');
  }
  const normalizedOtp = params.otp.trim();
  if (!SIX_DIGIT_OTP_PATTERN.test(normalizedOtp)) {
    throw new Error('OTP must be a 6-digit numeric string.');
  }
  const key = keyring.keys.get(keyring.activeKeyId);
  if (!key) {
    throw new ResetOtpConfigError('Active reset OTP HMAC key is unavailable.');
  }
  const digestHex = computeResetOtpHmacDigest({
    key,
    keyId: keyring.activeKeyId,
    purpose,
    userId: params.userId,
    otp: normalizedOtp,
  }).toString('hex');
  return `${RESET_OTP_DIGEST_SCHEME}:${RESET_OTP_DIGEST_VERSION}:${keyring.activeKeyId}:${digestHex}`;
}

export function verifyPasswordResetOtp(
  params: {
    userId: number;
    otp: string | null | undefined;
    storedHash: string | null | undefined;
    purpose?: string;
  },
  envOrKeyring: NodeJS.ProcessEnv | ResetOtpHmacKeyring = process.env
): boolean {
  const keyring = resolveResetOtpKeyring(envOrKeyring);
  const purpose = params.purpose ?? PASSWORD_RESET_OTP_PURPOSE;
  if (!RESET_OTP_PURPOSE_PATTERN.test(purpose)) return false;
  if (!Number.isSafeInteger(params.userId) || params.userId <= 0) return false;
  if (typeof params.otp !== 'string' || typeof params.storedHash !== 'string') return false;

  const normalizedOtp = params.otp.trim();
  if (!SIX_DIGIT_OTP_PATTERN.test(normalizedOtp)) return false;

  const parts = params.storedHash.split(':');
  if (parts.length !== 4) return false;
  const [scheme, version, keyId, digestHex] = parts;
  if (scheme !== RESET_OTP_DIGEST_SCHEME || version !== RESET_OTP_DIGEST_VERSION) return false;
  if (!RESET_OTP_KEY_ID_PATTERN.test(keyId) || !SHA256_HEX_PATTERN.test(digestHex)) return false;

  const key = keyring.keys.get(keyId);
  if (!key) return false;

  const candidate = computeResetOtpHmacDigest({
    key,
    keyId,
    purpose,
    userId: params.userId,
    otp: normalizedOtp,
  });
  const expected = Buffer.from(digestHex, 'hex');
  if (candidate.length !== 32 || expected.length !== 32) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

export function hashAccountOtp(
  params: {
    userId: number;
    otp: string;
    purpose: AccountOtpPurpose;
  },
  envOrKeyring: NodeJS.ProcessEnv | ResetOtpHmacKeyring = process.env
): string {
  return hashPasswordResetOtp(params, envOrKeyring);
}

export function verifyAccountOtp(
  params: {
    userId: number;
    otp: string | null | undefined;
    storedHash: string | null | undefined;
    purpose: AccountOtpPurpose;
  },
  envOrKeyring: NodeJS.ProcessEnv | ResetOtpHmacKeyring = process.env
): boolean {
  return verifyPasswordResetOtp(params, envOrKeyring);
}

export function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw.trim()).digest('hex');
}

export function deriveRateLimitKey(scope: string, identifier: string, secret = getSessionSecret()): string {
  const digest = crypto
    .createHmac('sha256', secret)
    .update('rate-limit:v1\0')
    .update(scope)
    .update('\0')
    .update(identifier)
    .digest('hex');
  return `${scope}:hmac:${digest}`;
}

export function verifyTokenHash(raw: string | null | undefined, storedHash: string | null | undefined): boolean {
  if (!raw || !storedHash) return false;
  const candidate = Buffer.from(hashToken(raw), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  if (candidate.length === 0 || candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

export function verifyCronSecret(authHeader: string | undefined, expectedSecret: string | undefined = process.env.CRON_SECRET): boolean {
  if (!expectedSecret || expectedSecret.trim().length < 8) return false;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const provided = authHeader.slice(7).trim();
  const a = Buffer.from(provided);
  const b = Buffer.from(expectedSecret.trim());
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

