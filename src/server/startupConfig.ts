import { loadEncryptionKeyring } from '../lib/encryption.ts';
import { getResetOtpHmacKeyring, validateSessionSecret } from '../lib/security.ts';

const ALLOWED_PRODUCTION_STORAGE_PROVIDERS = new Set(['local', 'r2', 's3', 'gcs']);

/**
 * Validates critical security and infrastructure environment variables before
 * starting the HTTP server in production. Fails closed with descriptive error
 * messages that name only env var keys and never leak secret values.
 *
 * Non-production (`NODE_ENV !== 'production'`) preserves local development and
 * offline test flows.
 */
export function validateProductionStartupConfig(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV?.trim() !== 'production') {
    return;
  }

  validateSessionSecret(env);

  // 1. Private document envelope encryption keyring (PGDESK_ENCRYPTION_KEYS + active version)
  loadEncryptionKeyring(env);

  // 2. Password-reset OTP HMAC keyring (PGDESK_RESET_OTP_HMAC_KEY + optional PGDESK_RESET_OTP_HMAC_KEYS)
  getResetOtpHmacKeyring(env);

  // 3. Platform pricing publication step-up OTP secret
  const pricingOtpSecret = env.PRICING_OTP_SECRET?.trim() ?? '';
  if (!pricingOtpSecret) {
    throw new Error('PRICING_OTP_SECRET is required in production.');
  }
  if (
    pricingOtpSecret.length < 32 ||
    /^(replace[-_]?with[-_]|change[-_]?me|placeholder)/i.test(pricingOtpSecret)
  ) {
    throw new Error(
      'PRICING_OTP_SECRET must be a non-placeholder secret of at least 32 characters in production.',
    );
  }
  if (
    pricingOtpSecret === env.SESSION_SECRET?.trim() ||
    pricingOtpSecret === env.PGDESK_RESET_OTP_HMAC_KEY?.trim()
  ) {
    throw new Error(
      'PRICING_OTP_SECRET must be distinct from SESSION_SECRET and PGDESK_RESET_OTP_HMAC_KEY in production.',
    );
  }

  // 4. Public APP_URL must be a clean HTTPS origin
  const rawAppUrl = env.APP_URL?.trim() ?? '';
  if (!rawAppUrl) {
    throw new Error('APP_URL is required in production.');
  }
  let parsedAppUrl: URL;
  try {
    parsedAppUrl = new URL(rawAppUrl);
  } catch {
    throw new Error('APP_URL must be a valid HTTPS origin in production.');
  }
  if (
    parsedAppUrl.protocol !== 'https:' ||
    parsedAppUrl.username ||
    parsedAppUrl.password ||
    parsedAppUrl.pathname !== '/' ||
    parsedAppUrl.search ||
    parsedAppUrl.hash
  ) {
    throw new Error('APP_URL must be a clean HTTPS origin in production.');
  }

  // 5. Reject local_db storage (and unset/unknown providers that fall back to local_db)
  const configuredStorage = (env.STORAGE_PROVIDER ?? env.STORAGE_DRIVER ?? '')
    .trim()
    .toLowerCase();
  if (configuredStorage === 'local_db') {
    throw new Error(
      'STORAGE_PROVIDER=local_db is not permitted in production. Configure r2, s3, gcs, or local.',
    );
  }
  if (!configuredStorage || !ALLOWED_PRODUCTION_STORAGE_PROVIDERS.has(configuredStorage)) {
    throw new Error(
      'STORAGE_PROVIDER must be explicitly set to r2, s3, gcs, or local in production.',
    );
  }
}
