import process from 'node:process';
import { Buffer } from 'node:buffer';

/**
 * MUST be the first import in every E2E harness, runner, and test file.
 * Ensures src/db/index.ts stays dormant with zero PostgreSQL / Neon TCP connections
 * and never reads .env.
 */
export function applySafeE2EEnv(): void {
  delete process.env.DATABASE_URL;
  process.env.SQL_HOST = '127.0.0.1';
  process.env.SQL_PORT = '1';
  process.env.SQL_DB_NAME = 'pgmantra_e2e_unused';
  process.env.SQL_USER = 'pgmantra_e2e_unused';
  process.env.SQL_PASSWORD = 'pgmantra_e2e_unused';
  process.env.NODE_ENV = 'test';
  process.env.SESSION_SECRET = Buffer.alloc(32, 7).toString('base64url');
  process.env.PGDESK_RESET_OTP_HMAC_KEY = Buffer.from('pgdesk-e2e-reset-otp-hmac-key-2026').toString('base64url');
  process.env.CRON_SECRET = 'pgmantra-e2e-cron-secret-0123456789';
  process.env.APP_URL = 'http://127.0.0.1:3000';
}

applySafeE2EEnv();
