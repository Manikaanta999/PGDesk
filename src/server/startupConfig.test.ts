import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { validateProductionStartupConfig } from './startupConfig.ts';

function b64Url32(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function validProdEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const base: Record<string, string | undefined> = {
    NODE_ENV: 'production',
    SESSION_SECRET: b64Url32(),
    PGDESK_ENCRYPTION_KEYS: JSON.stringify({ k1: b64Url32() }),
    PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION: 'k1',
    PGDESK_RESET_OTP_HMAC_KEY: b64Url32(),
    PRICING_OTP_SECRET: b64Url32(),
    APP_URL: 'https://app.pgdesk.in',
    STORAGE_PROVIDER: 'r2',
    ENABLE_DEMO_MODE: 'false',
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete base[key];
    } else {
      base[key] = value;
    }
  }
  return base as NodeJS.ProcessEnv;
}

test('validateProductionStartupConfig is a no-op outside production to preserve dev/test flows', () => {
  assert.doesNotThrow(() => validateProductionStartupConfig({ NODE_ENV: 'development' }));
  assert.doesNotThrow(() => validateProductionStartupConfig({ NODE_ENV: 'test' }));
  assert.doesNotThrow(() => validateProductionStartupConfig({}));
});

test('validateProductionStartupConfig passes in production when all required security and storage configs are valid', () => {
  assert.doesNotThrow(() => validateProductionStartupConfig(validProdEnv()));
  assert.doesNotThrow(() =>
    validateProductionStartupConfig(validProdEnv({ STORAGE_PROVIDER: 'local' })),
  );
  assert.doesNotThrow(() =>
    validateProductionStartupConfig(validProdEnv({ STORAGE_PROVIDER: 's3' })),
  );
  assert.doesNotThrow(() =>
    validateProductionStartupConfig(validProdEnv({ STORAGE_PROVIDER: 'gcs' })),
  );
});

test('validateProductionStartupConfig fails closed without leaking secret values when production config is missing or invalid', () => {
  const secretLike = 'super_secret_leaked_token_value_1234567890';

  assert.throws(
    () => validateProductionStartupConfig(validProdEnv({ PGDESK_ENCRYPTION_KEYS: undefined })),
    /PGDESK_ENCRYPTION_KEYS/,
  );
  assert.throws(
    () =>
      validateProductionStartupConfig(
        validProdEnv({ PGDESK_ENCRYPTION_KEYS: JSON.stringify({ k1: 'bad-short-key' }) }),
      ),
    (err: unknown) =>
      err instanceof Error && !err.message.includes('bad-short-key'),
  );

  assert.throws(
    () => validateProductionStartupConfig(validProdEnv({ PGDESK_RESET_OTP_HMAC_KEY: undefined })),
    /PGDESK_RESET_OTP_HMAC_KEY/,
  );
  assert.throws(
    () =>
      validateProductionStartupConfig(
        validProdEnv({ PGDESK_RESET_OTP_HMAC_KEY: 'too-short-key' }),
      ),
    (err: unknown) =>
      err instanceof Error &&
      err.message.includes('PGDESK_RESET_OTP_HMAC_KEY') &&
      !err.message.includes('too-short-key'),
  );
  assert.throws(
    () =>
      validateProductionStartupConfig(
        validProdEnv({
          PGDESK_RESET_OTP_HMAC_KEY_ID: 'k1',
          PGDESK_RESET_OTP_HMAC_KEYS: JSON.stringify({ k1: b64Url32() }),
        }),
      ),
    /PGDESK_RESET_OTP_HMAC_KEY/,
  );

  assert.throws(
    () => validateProductionStartupConfig(validProdEnv({ PRICING_OTP_SECRET: '' })),
    /PRICING_OTP_SECRET/,
  );
  assert.throws(
    () => validateProductionStartupConfig(validProdEnv({ PRICING_OTP_SECRET: 'short' })),
    (err: unknown) =>
      err instanceof Error &&
      err.message.includes('PRICING_OTP_SECRET') &&
      !err.message.includes('short'),
  );
  assert.throws(
    () =>
      validateProductionStartupConfig(
        validProdEnv({ PRICING_OTP_SECRET: 'replace-with-32-char-pricing-otp-secret' }),
      ),
    /PRICING_OTP_SECRET/,
  );
  const sharedSecret = b64Url32();
  assert.throws(
    () =>
      validateProductionStartupConfig(
        validProdEnv({ SESSION_SECRET: sharedSecret, PRICING_OTP_SECRET: sharedSecret }),
      ),
    /PRICING_OTP_SECRET must be distinct/,
  );

  assert.throws(
    () => validateProductionStartupConfig(validProdEnv({ APP_URL: undefined })),
    /APP_URL/,
  );
  assert.throws(
    () => validateProductionStartupConfig(validProdEnv({ APP_URL: 'http://app.pgdesk.in' })),
    /APP_URL/,
  );
  assert.throws(
    () => validateProductionStartupConfig(validProdEnv({ APP_URL: 'https://app.pgdesk.in/app' })),
    /APP_URL/,
  );
  assert.throws(
    () =>
      validateProductionStartupConfig(
        validProdEnv({ APP_URL: `https://user:${secretLike}@app.pgdesk.in` }),
      ),
    (err: unknown) =>
      err instanceof Error &&
      err.message.includes('APP_URL') &&
      !err.message.includes(secretLike),
  );
  assert.throws(
    () => validateProductionStartupConfig(validProdEnv({ APP_URL: 'not a valid url' })),
    /APP_URL/,
  );

  assert.throws(
    () => validateProductionStartupConfig(validProdEnv({ STORAGE_PROVIDER: 'local_db' })),
    /STORAGE_PROVIDER/,
  );
  assert.throws(
    () => validateProductionStartupConfig(validProdEnv({ STORAGE_PROVIDER: undefined })),
    /STORAGE_PROVIDER/,
  );
  assert.throws(
    () => validateProductionStartupConfig(validProdEnv({ STORAGE_PROVIDER: 'unknown' })),
    /STORAGE_PROVIDER/,
  );

  assert.throws(
    () => validateProductionStartupConfig(validProdEnv({ ENABLE_DEMO_MODE: 'true' })),
    /ENABLE_DEMO_MODE/,
  );
  assert.throws(
    () => validateProductionStartupConfig(validProdEnv({ SESSION_SECRET: undefined })),
    /SESSION_SECRET/,
  );
});
