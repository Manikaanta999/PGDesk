import dns from 'node:dns';
import { z } from 'zod';
import { isLocalAuthTestMode } from '../lib/authTestMode.ts';
import { logServerInfo } from './safeLogger.ts';

export const DISPOSABLE_EMAIL_DOMAINS = new Set([
  '10minutemail.com',
  '10minutemail.net',
  '20minutemail.com',
  'dispostable.com',
  'emailondeck.com',
  'fakeinbox.com',
  'getnada.com',
  'guerrillamail.biz',
  'guerrillamail.com',
  'guerrillamail.de',
  'guerrillamail.net',
  'guerrillamail.org',
  'maildrop.cc',
  'mailinator.com',
  'mailinator.net',
  'mailnesia.com',
  'mintemail.com',
  'mohmal.com',
  'sharklasers.com',
  'spam4.me',
  'temp-mail.io',
  'temp-mail.org',
  'tempmail.com',
  'tempmail.net',
  'throwawaymail.com',
  'trashmail.com',
  'trashmail.de',
  'yopmail.com',
  'yopmail.fr',
]);

export type MxRecord = { exchange: string; priority: number };
export type ResolveMxFn = (domain: string) => Promise<MxRecord[]>;

export interface ValidateEmailOptions {
  env?: NodeJS.ProcessEnv;
  resolveMx?: ResolveMxFn;
  timeoutMs?: number;
  skipMxCheck?: boolean;
}

export type EmailValidationResult =
  | { ok: true; normalizedEmail: string; domain: string; mxStatus: 'VERIFIED' | 'SKIPPED' | 'TIMEOUT_SOFT_PASS' }
  | { ok: false; code: 'INVALID_SYNTAX' | 'DISPOSABLE_EMAIL' | 'INVALID_DOMAIN'; error: string };

const emailSyntaxSchema = z.string().trim().email().max(254);

export function normalizeEmailAddress(email: string): string {
  return String(email ?? '').trim().toLowerCase();
}

export function isDisposableEmailDomain(domain: string): boolean {
  const normalized = domain.trim().toLowerCase();
  if (!normalized) return false;
  if (DISPOSABLE_EMAIL_DOMAINS.has(normalized)) return true;
  for (const blocked of DISPOSABLE_EMAIL_DOMAINS) {
    if (normalized.endsWith(`.${blocked}`)) {
      return true;
    }
  }
  return false;
}

export function isReservedTestEmailDomain(domain: string): boolean {
  const d = domain.trim().toLowerCase();
  return (
    d === 'example.com' ||
    d === 'example.org' ||
    d === 'example.net' ||
    d === 'example.invalid' ||
    d.endsWith('.example') ||
    d.endsWith('.invalid') ||
    d.endsWith('.test') ||
    d.endsWith('.local')
  );
}

class MxLookupTimeoutError extends Error {
  constructor() {
    super('MX lookup timed out');
    this.name = 'MxLookupTimeoutError';
  }
}

async function resolveMxBounded(
  domain: string,
  resolveMxFn: ResolveMxFn,
  timeoutMs: number
): Promise<MxRecord[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new MxLookupTimeoutError()), timeoutMs);
  });
  try {
    return await Promise.race([resolveMxFn(domain), timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function validateEmailForAccountFlow(
  rawEmail: string,
  options: ValidateEmailOptions = {}
): Promise<EmailValidationResult> {
  const normalizedEmail = normalizeEmailAddress(rawEmail);
  const syntax = emailSyntaxSchema.safeParse(normalizedEmail);
  if (!syntax.success) {
    return { ok: false, code: 'INVALID_SYNTAX', error: 'Enter a valid email address.' };
  }

  const parts = normalizedEmail.split('@');
  if (parts.length !== 2 || !parts[0] || !parts[1] || parts[0].length > 64 || parts[1].includes('..')) {
    return { ok: false, code: 'INVALID_SYNTAX', error: 'Enter a valid email address.' };
  }
  const domain = parts[1];
  if (!domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) {
    return { ok: false, code: 'INVALID_SYNTAX', error: 'Enter a valid email domain.' };
  }

  if (isDisposableEmailDomain(domain)) {
    return {
      ok: false,
      code: 'DISPOSABLE_EMAIL',
      error: 'Disposable or temporary email addresses are not permitted.',
    };
  }

  const env = options.env ?? process.env;
  const shouldSkipMx =
    options.skipMxCheck === true ||
    (!options.resolveMx &&
      (isLocalAuthTestMode() ||
        isLocalAuthTestMode(env) ||
        env.SKIP_EMAIL_MX_CHECK?.trim().toLowerCase() === 'true' ||
        (env.NODE_ENV !== 'production' && isReservedTestEmailDomain(domain))));

  if (shouldSkipMx) {
    return { ok: true, normalizedEmail, domain, mxStatus: 'SKIPPED' };
  }

  const resolveMxFn = options.resolveMx ?? ((d: string) => dns.promises.resolveMx(d));
  const timeoutMs = options.timeoutMs ?? 2000;

  try {
    const records = await resolveMxBounded(domain, resolveMxFn, timeoutMs);
    if (!Array.isArray(records) || !records.some((r) => Boolean(r?.exchange?.trim()))) {
      return {
        ok: false,
        code: 'INVALID_DOMAIN',
        error: 'Email domain does not have active mail servers (no MX records found).',
      };
    }
    return { ok: true, normalizedEmail, domain, mxStatus: 'VERIFIED' };
  } catch (err: unknown) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (code === 'ENOTFOUND' || code === 'ENODATA') {
      return {
        ok: false,
        code: 'INVALID_DOMAIN',
        error: 'Email domain could not be resolved for email delivery.',
      };
    }
    logServerInfo('email_validation.mx_timeout_or_transient', {
      context: { domain, errorCode: code || (err instanceof MxLookupTimeoutError ? 'TIMEOUT' : 'UNKNOWN') },
    });
    return { ok: true, normalizedEmail, domain, mxStatus: 'TIMEOUT_SOFT_PASS' };
  }
}
