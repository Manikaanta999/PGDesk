import { AsyncLocalStorage } from 'node:async_hooks';
import type { Request, Response } from 'express';

export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

declare const trustedRequestIdBrand: unique symbol;

export type TrustedRequestId = string & {
  readonly [trustedRequestIdBrand]: true;
};

export type LogLevel = 'info' | 'warn' | 'error';

export interface RequestContextStore {
  requestId: TrustedRequestId | string;
  method?: string;
  path?: string;
}

export interface ActiveRequestContext {
  requestId: TrustedRequestId;
  method?: string;
  path?: string;
}

export interface RequestLike {
  requestId?: TrustedRequestId | string;
  method?: string;
  baseUrl?: string;
  path?: string;
  route?: { path?: unknown } | null;
  headers?: Record<string, string | string[] | undefined>;
  get?: (name: string) => string | undefined;
  user?: { id?: string | number; organizationId?: string | number; role?: string } | null;
}

export interface ResponseLike {
  locals?: Record<string, unknown>;
}

export interface SanitizedPgErrorFields {
  severity?: string;
  schema?: string;
  table?: string;
  column?: string;
  constraint?: string;
  routine?: string;
  detail?: string;
}

export interface SanitizedErrorLog {
  name: string;
  message: string;
  code?: string;
  statusCode?: number;
  httpStatus?: number;
  pg?: SanitizedPgErrorFields;
  cause?: SanitizedErrorLog;
  stack?: string[];
}

export interface SanitizedLogRecord {
  timestamp: string;
  level: LogLevel;
  operation: string;
  component?: string;
  requestId?: TrustedRequestId;
  method?: string;
  path?: string;
  actorId?: string | number;
  organizationId?: string | number;
  context?: Record<string, unknown>;
  error?: SanitizedErrorLog;
}

export interface LogSink {
  info?: (line: string) => void;
  warn?: (line: string) => void;
  error?: (line: string) => void;
}

export interface LogOptions {
  req?: RequestLike | Request | null;
  res?: ResponseLike | Response | null;
  requestId?: TrustedRequestId | string;
  actorId?: string | number;
  organizationId?: string | number;
  component?: string;
  context?: Record<string, unknown>;
  includeStack?: boolean;
  sink?: LogSink;
  env?: NodeJS.ProcessEnv;
}

export interface LoggerInstance {
  info(operation: string, options?: LogOptions): SanitizedLogRecord;
  warn(operation: string, options?: LogOptions): SanitizedLogRecord;
  error(operation: string, err?: unknown, options?: LogOptions): SanitizedLogRecord;
  child(defaultContext: { component?: string; [key: string]: unknown }): LoggerInstance;
}

const requestContextStorage = new AsyncLocalStorage<ActiveRequestContext>();

const DEFAULT_MAX_STRING_LENGTH = 300;
const REGEX_PRE_CAP = 16_384;
const DEFAULT_MAX_CONTEXT_DEPTH = 4;
const DEFAULT_MAX_CONTEXT_KEYS = 30;
const DEFAULT_MAX_ARRAY_ITEMS = 20;
const DEFAULT_MAX_CAUSE_DEPTH = 3;
const MAX_STACK_FRAMES = 5;
const MAX_PROTOTYPE_HOPS = 8;

const EXPLICIT_SECRET_ENV_KEYS = [
  'SESSION_SECRET',
  'PGDESK_RESET_OTP_HMAC_KEY',
  'PGDESK_RESET_OTP_HMAC_KEYS',
  'PRICING_OTP_SECRET',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
  'PAYTM_STAGING_MERCHANT_KEY',
  'PAYTM_MERCHANT_KEY',
  'SUBSCRIPTION_SANDBOX_WEBHOOK_SECRET',
  'RESEND_API_KEY',
  'RESEND_WEBHOOK_SECRET',
  'EMAIL_WEBHOOK_SECRET',
  'WHATSAPP_ACCESS_TOKEN',
  'WHATSAPP_APP_SECRET',
  'WHATSAPP_VERIFY_TOKEN',
  'META_APP_SECRET',
  'META_WEBHOOK_VERIFY_TOKEN',
  'WHATSAPP_TOKEN_ENCRYPTION_KEY',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'PGDESK_ENCRYPTION_KEYS',
  'CRON_SECRET',
  'DATABASE_URL',
  'PGDESK_AUTH_TEST_DATABASE_URL',
  'SQL_PASSWORD',
  'FIREBASE_PRIVATE_KEY',
] as const;

const SECRET_ENV_NAME_PATTERN =
  /(?:SECRET|PASSWORD|PRIVATE_KEY|ACCESS_KEY|API_KEY|HMAC_KEY|HMAC_KEYS|ENCRYPTION_KEYS|MERCHANT_KEY|ACCESS_TOKEN|VERIFY_TOKEN|DATABASE_URL)$/i;

const DANGEROUS_PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const BLOCKED_INTERNAL_KEYS = new Set([
  'config',
  'request',
  'response',
  '$response',
  'res',
  'headers',
  'cookies',
  'body',
  'rawbody',
  'payload',
  'params',
  'query',
  'sql',
]);

const SENSITIVE_KEY_EXACT = new Set([
  'otp',
  'otphash',
  'otpcode',
  'otpcodehash',
  'resetcode',
  'codehash',
  'hmackey',
  'masterkey',
  'encryptionkey',
  'secret',
  'password',
  'passwd',
  'passwordhash',
  'authorization',
  'cookie',
  'setcookie',
  'apikey',
  'privatekey',
  'accesskey',
  'credential',
  'credentials',
  'sessionid',
  'session',
  'sessionsecret',
  'signature',
  'connectionstring',
  'databaseurl',
  'dsn',
  'vpa',
  'pan',
  'ifsc',
  'utr',
  'gstin',
  'cvv',
  'dob',
  'dateofbirth',
]);

const SAFE_OPERATIONAL_KEY_EXCEPTIONS = new Set([
  'tokenversion',
  'storagekey',
  'idempotencykey',
  'keyversion',
]);

export function isTrustedRequestId(value: unknown): value is TrustedRequestId {
  return typeof value === 'string' && REQUEST_ID_PATTERN.test(value);
}

export function toTrustedRequestId(value: unknown): TrustedRequestId | undefined {
  if (typeof value !== 'string') return undefined;
  return REQUEST_ID_PATTERN.test(value) ? (value as TrustedRequestId) : undefined;
}

function readOwnDataProperty(obj: unknown, key: PropertyKey): unknown {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) {
    return undefined;
  }
  try {
    const descriptor = Object.getOwnPropertyDescriptor(obj, key);
    if (!descriptor || !('value' in descriptor)) {
      return undefined;
    }
    return descriptor.value;
  } catch {
    return undefined;
  }
}

function readDataPropertySafe(obj: unknown, key: PropertyKey): unknown {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) {
    return undefined;
  }
  try {
    let current: object | null = obj as object;
    let hops = 0;
    while (current && current !== Object.prototype && hops < MAX_PROTOTYPE_HOPS) {
      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (descriptor) {
        return 'value' in descriptor ? descriptor.value : undefined;
      }
      current = Object.getPrototypeOf(current);
      hops += 1;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function isErrorLike(value: unknown): value is Error {
  if (!value || typeof value !== 'object') return false;
  try {
    if (value instanceof Error) return true;
    return Object.prototype.toString.call(value) === '[object Error]';
  } catch {
    return false;
  }
}

function normalizeMethod(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().toUpperCase();
  return /^[A-Z]{3,12}$/.test(trimmed) ? trimmed : undefined;
}

function normalizePath(value: unknown, env?: NodeJS.ProcessEnv): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const queryStripped = value.split('?')[0] ?? '';
  const cleaned = sanitizeLogString(queryStripped, { maxLength: 200, env });
  return cleaned || undefined;
}

export function runWithRequestContext<T>(context: RequestContextStore, fn: () => T): T {
  const requestId = toTrustedRequestId(readOwnDataProperty(context, 'requestId'));
  if (!requestId) {
    return fn();
  }
  const method = normalizeMethod(readOwnDataProperty(context, 'method'));
  const path = normalizePath(readOwnDataProperty(context, 'path'));
  const store: ActiveRequestContext = { requestId };
  if (method) store.method = method;
  if (path) store.path = path;
  return requestContextStorage.run(store, fn);
}

export function getActiveRequestContext(): ActiveRequestContext | undefined {
  const store = requestContextStorage.getStore();
  if (!store) return undefined;
  const requestId = toTrustedRequestId(store.requestId);
  if (!requestId) return undefined;
  return {
    requestId,
    method: store.method,
    path: store.path,
  };
}

function readHeaderRequestId(req: RequestLike | Request): TrustedRequestId | undefined {
  let rawHeader: unknown;
  const headers = readOwnDataProperty(req, 'headers');
  if (headers && typeof headers === 'object') {
    rawHeader = readOwnDataProperty(headers, 'x-request-id');
  }
  if (rawHeader === undefined) {
    const getter = readDataPropertySafe(req, 'get');
    if (typeof getter === 'function') {
      try {
        rawHeader = (getter as (name: string) => unknown).call(req, 'x-request-id');
      } catch {
        rawHeader = undefined;
      }
    }
  }
  if (typeof rawHeader !== 'string') return undefined;
  if (/[\r\n\u0000-\u001f\u007f]/.test(rawHeader)) return undefined;
  return toTrustedRequestId(rawHeader.trim());
}

export function getRequestId(
  req?: RequestLike | Request | null,
  res?: ResponseLike | Response | null,
  explicitRequestId?: TrustedRequestId | string,
): TrustedRequestId | undefined {
  const fromExplicit = toTrustedRequestId(explicitRequestId);
  if (fromExplicit) return fromExplicit;

  if (req && typeof req === 'object') {
    const fromReq = toTrustedRequestId(readOwnDataProperty(req, 'requestId'));
    if (fromReq) return fromReq;
  }

  if (res && typeof res === 'object') {
    const locals = readOwnDataProperty(res, 'locals');
    if (locals && typeof locals === 'object') {
      const fromLocals = toTrustedRequestId(readOwnDataProperty(locals, 'requestId'));
      if (fromLocals) return fromLocals;
    }
  }

  if (req && typeof req === 'object') {
    const fromHeader = readHeaderRequestId(req);
    if (fromHeader) return fromHeader;
  }

  return getActiveRequestContext()?.requestId;
}

function addSecretCandidate(target: Set<string>, raw: string): void {
  if (raw.length >= 8) {
    target.add(raw);
  }
  if (raw.includes('\\n')) {
    const unescaped = raw.replace(/\\n/g, '\n');
    if (unescaped.length >= 8) {
      target.add(unescaped);
    }
  }
}

function extractStringsFromJsonValue(value: unknown, target: Set<string>, depth: number): void {
  if (depth > 4 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    addSecretCandidate(target, value);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < Math.min(value.length, 30); i += 1) {
      extractStringsFromJsonValue(value[i], target, depth + 1);
    }
    return;
  }
  if (typeof value === 'object') {
    let keys: string[];
    try {
      keys = Object.keys(value);
    } catch {
      return;
    }
    for (let i = 0; i < Math.min(keys.length, 30); i += 1) {
      const k = keys[i];
      if (!k || DANGEROUS_PROTOTYPE_KEYS.has(k)) continue;
      extractStringsFromJsonValue(readOwnDataProperty(value, k), target, depth + 1);
    }
  }
}

function collectEnvSecrets(env: NodeJS.ProcessEnv | undefined): string[] {
  if (!env || typeof env !== 'object') return [];
  const candidates = new Set<string>();
  const keysToInspect = new Set<string>(EXPLICIT_SECRET_ENV_KEYS);

  try {
    for (const key of Object.keys(env)) {
      if (SECRET_ENV_NAME_PATTERN.test(key)) {
        keysToInspect.add(key);
      }
    }
  } catch {
    // Ignore errors enumerating env keys
  }

  for (const key of keysToInspect) {
    const raw = readOwnDataProperty(env, key);
    if (typeof raw !== 'string' || !raw) continue;
    addSecretCandidate(candidates, raw);
    const trimmed = raw.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        extractStringsFromJsonValue(parsed, candidates, 0);
      } catch {
        // Not valid JSON; literal string was already added
      }
    }
  }

  return Array.from(candidates).sort((a, b) => b.length - a.length);
}

export function sanitizeLogString(
  value: string,
  options?: { maxLength?: number; env?: NodeJS.ProcessEnv },
): string {
  if (typeof value !== 'string') return '';

  const env = options?.env ?? process.env;
  const maxLength =
    typeof options?.maxLength === 'number' &&
    Number.isFinite(options.maxLength) &&
    options.maxLength > 0
      ? Math.floor(options.maxLength)
      : DEFAULT_MAX_STRING_LENGTH;

  let output = value;

  // 1. Drizzle / SQL query suppression & ReDoS pre-cap
  output = output.replace(/\bFailed query:[\s\S]*/i, '[SQL query & params suppressed]');
  output = output.replace(/\bparams:\s*\[[\s\S]*/i, '[SQL query & params suppressed]');
  if (output.length > REGEX_PRE_CAP) {
    output = output.slice(0, REGEX_PRE_CAP);
  }

  // 2. Multi-line PEM blocks & configured process.env / JSON keyring secrets (before newline collapsing)
  output = output.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
    '[REDACTED_PRIVATE_KEY]',
  );

  const envSecrets = collectEnvSecrets(env);
  for (const secret of envSecrets) {
    if (output.includes(secret)) {
      output = output.split(secret).join('[REDACTED_SECRET]');
    }
  }

  // 3. Database & credentialed URLs + sensitive query params
  output = output.replace(
    /(?:postgres(?:ql)?|mysql|redis|rediss|amqps?|mongodb(?:\+srv)?):\/\/[^\s"'`<>]+/gi,
    '[REDACTED_DB_URL]',
  );
  output = output.replace(
    /(https?:\/\/)([^:\s/@]+):([^@\s/]+)@/gi,
    '$1[REDACTED_CREDENTIALS]@',
  );
  output = output.replace(
    /([?&](?:token|key|api_key|apikey|secret|password|passwd|signature|sig|code|otp|x-amz-signature|x-amz-credential|x-amz-security-token)=)[^&\s"'`<>]+/gi,
    '$1[REDACTED]',
  );

  // 4. Auth headers, cookies, webhook signatures & JWTs
  output = output.replace(
    /(\bauthorization\s*[:=]\s*["']?(?:Bearer|Basic)\s+)[^\s"',;}\r\n]+/gi,
    '$1[REDACTED]',
  );
  output = output.replace(
    /((?:["'])?\bauthorization(?:["'])?\s*[:=]\s*)(["'])(?!(?:Bearer|Basic)\s)(?:\\.|[^\\\r\n])*?\2/gi,
    '$1$2[REDACTED]$2',
  );
  output = output.replace(
    /(\bauthorization\s*[:=]\s*)(?!(?:Bearer|Basic)\s|["'])[^\s"',;}\r\n]+/gi,
    '$1[REDACTED]',
  );
  output = output.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/g, '$1 [REDACTED]');
  output = output.replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [REDACTED]');

  output = output.replace(
    /(["'])(set-cookie|cookie)\1\s*:\s*(["'])[^"'\r\n]*\3/gi,
    '$1$2$1: $3[REDACTED]$3',
  );
  output = output.replace(
    /\b(set-cookie|cookie)\s*[:=]\s*(["'])(?:\\.|[^\\\r\n])*?\2/gi,
    '$1: $2[REDACTED]$2',
  );
  output = output.replace(/\b(set-cookie|cookie)\s*[:=](?!\s*["'])\s*[^\r\n]+/gi, '$1: [REDACTED]');

  output = output.replace(
    /(["'])(x-api-key|x-cron-secret|x-razorpay-signature|x-hub-signature-256|svix-signature)\1\s*:\s*(["'])[^"'\r\n]*\3/gi,
    '$1$2$1: $3[REDACTED]$3',
  );
  output = output.replace(
    /\b(x-api-key|x-cron-secret|x-razorpay-signature|x-hub-signature-256|svix-signature)\s*[:=]\s*(["'])(?:\\.|[^\\\r\n])*?\2/gi,
    '$1: $2[REDACTED]$2',
  );
  output = output.replace(
    /\b(x-api-key|x-cron-secret|x-razorpay-signature|x-hub-signature-256|svix-signature)\s*[:=](?!\s*["'])\s*[^\r\n]+/gi,
    '$1: [REDACTED]',
  );

  output = output.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g,
    '[REDACTED_JWT]',
  );

  // 5. Known provider key/token prefixes & generic key=value secrets
  output = output.replace(/\brzp_(?:test|live)_[A-Za-z0-9]+\b/g, '[REDACTED_RAZORPAY_KEY]');
  output = output.replace(/\bre_[A-Za-z0-9_]{12,}\b/g, '[REDACTED_RESEND_KEY]');
  output = output.replace(/\bEAA[A-Za-z0-9]{20,}\b/g, '[REDACTED_WHATSAPP_TOKEN]');
  output = output.replace(/\bAIza[0-9A-Za-z\-_]{20,}\b/g, '[REDACTED_FIREBASE_KEY]');
  output = output.replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED_ACCESS_KEY]');

  output = output.replace(
    /(["'])(password|passwd|secret|token|otp|api_key|apikey|access_key|accesskey|secret_key|secretkey|cron_secret|session_secret|merchant_key|app_secret|verify_token|signature)\1\s*[:=]\s*(["'])(?:\\.|[^\\])*?\3/gi,
    '$1$2$1: $3[REDACTED]$3',
  );
  output = output.replace(
    /\b(password|passwd|secret|token|otp|api_key|apikey|access_key|accesskey|secret_key|secretkey|cron_secret|session_secret|merchant_key|app_secret|verify_token|signature)\s*[:=]\s*(["'])(?:\\.|[^\\])*?\2/gi,
    '$1=[REDACTED]',
  );
  output = output.replace(
    /\b(password|passwd|secret|token|otp|api_key|apikey|access_key|accesskey|secret_key|secretkey|cron_secret|session_secret|merchant_key|app_secret|verify_token|signature)\s*[:=]\s*[^\s,;}\]"']+/gi,
    '$1=[REDACTED]',
  );

  // 6. Personal & financial PII (UPI before email)
  output = output.replace(
    /\b[A-Za-z0-9._-]{2,}@(?:ok[a-z]+|ybl|ibl|axl|paytm|upi|sbi|icici|hdfcbank|kotak|axisbank|indus|airtel|jio|apl|freecharge|slice|jupiteraxis|fbl|federal|cnrb|barodampay|hsbc|citi|sc|dbs|rbl|yesbank|pnb|boi|ubi|indianbank|kvb|tmb|cub|idbi|aubank|equitas|ujjivan|bandhan|postbank|payu|razorpay|fam|sliceaxis|waicici|wahdfcbank|wasbi|waaxis)\b/gi,
    '[REDACTED_UPI]',
  );
  output = output.replace(
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    '[REDACTED_EMAIL]',
  );
  output = output.replace(
    /(?:\+91[\s-]?[6-9]\d{4}[\s-]?\d{5}\b|\b91[\s-]?[6-9]\d{4}[\s-]?\d{5}\b|\b[6-9]\d{9}\b|\+\d{10,15}\b)/g,
    '[REDACTED_PHONE]',
  );
  output = output.replace(/\b[A-Z]{5}\d{4}[A-Z]\b/g, '[REDACTED_PAN]');
  output = output.replace(/\b[2-9]\d{3}[\s-]\d{4}[\s-]\d{4}\b/g, '[REDACTED_AADHAAR]');

  // 7. PostgreSQL DETAIL value & row scrubbing
  output = output.replace(
    /Key\s*\([^)]+\)\s*=\s*\([\s\S]*/gi,
    'Key ([REDACTED_COL])=([REDACTED_VAL])',
  );
  output = output.replace(
    /Failing row contains\s*\([\s\S]*/gi,
    'Failing row contains ([REDACTED_ROW])',
  );

  // 8. Control-character normalization & final truncation (LAST step)
  output = output.replace(/[\r\n\t\u0000-\u001f\u007f]+/g, ' ');

  if (output.length > maxLength) {
    const suffix = '...[truncated]';
    if (maxLength <= suffix.length) {
      output = output.slice(0, maxLength);
    } else {
      output = output.slice(0, maxLength - suffix.length) + suffix;
    }
  }

  return output;
}

function isSensitiveContextKey(normalizedKey: string, value: unknown): boolean {
  if (!normalizedKey) return false;
  if (SAFE_OPERATIONAL_KEY_EXCEPTIONS.has(normalizedKey)) return false;
  if (normalizedKey === 'emailverified' && typeof value === 'boolean') return false;

  if (SENSITIVE_KEY_EXACT.has(normalizedKey)) return true;

  if (
    normalizedKey.startsWith('otp') ||
    normalizedKey.startsWith('emergencycontact') ||
    normalizedKey.startsWith('card') ||
    normalizedKey.includes('password') ||
    normalizedKey.includes('passwd') ||
    normalizedKey.includes('secret') ||
    normalizedKey.includes('authorization') ||
    normalizedKey.includes('cookie') ||
    normalizedKey.includes('otpcode') ||
    normalizedKey.includes('resetcode') ||
    normalizedKey.includes('codehash') ||
    normalizedKey.includes('hmackey') ||
    normalizedKey.includes('masterkey') ||
    normalizedKey.includes('encryptionkey') ||
    normalizedKey.includes('sessionid') ||
    normalizedKey.includes('session') ||
    normalizedKey.includes('privatekey') ||
    normalizedKey.includes('apikey') ||
    normalizedKey.includes('accesskey') ||
    normalizedKey.includes('credential') ||
    normalizedKey.includes('signature') ||
    normalizedKey.includes('connectionstring') ||
    normalizedKey.includes('databaseurl') ||
    normalizedKey.includes('dsn') ||
    normalizedKey.includes('email') ||
    normalizedKey.includes('phone') ||
    normalizedKey.includes('mobile') ||
    normalizedKey.includes('upi') ||
    normalizedKey.includes('aadhaar') ||
    normalizedKey.includes('aadhar') ||
    normalizedKey.includes('idnumber') ||
    normalizedKey.includes('bankaccount') ||
    normalizedKey.includes('accountnumber') ||
    normalizedKey.includes('address')
  ) {
    return true;
  }

  if (normalizedKey.includes('token') && normalizedKey !== 'tokenversion') {
    return true;
  }

  return false;
}

function extractSafeReqSummary(reqObj: object, env?: NodeJS.ProcessEnv): Record<string, unknown> {
  const summary: Record<string, unknown> = {};
  const method = normalizeMethod(readDataPropertySafe(reqObj, 'method'));
  const requestId = getRequestId(reqObj as RequestLike);
  const baseUrl = readDataPropertySafe(reqObj, 'baseUrl');
  const route = readDataPropertySafe(reqObj, 'route');
  const routePath =
    route && typeof route === 'object' ? readDataPropertySafe(route, 'path') : undefined;
  const rawPath =
    typeof routePath === 'string'
      ? `${typeof baseUrl === 'string' ? baseUrl : ''}${routePath}`
      : readDataPropertySafe(reqObj, 'path');
  const path = normalizePath(rawPath, env);

  if (method) summary.method = method;
  if (path) summary.path = path;
  if (requestId) summary.requestId = requestId;
  return summary;
}

function sanitizeContextValue(
  value: unknown,
  depth: number,
  maxDepth: number,
  maxKeys: number,
  seen: WeakSet<object>,
  env?: NodeJS.ProcessEnv,
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeLogString(value, { env });
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function') return '[Function]';
  if (typeof value === 'symbol') return '[Symbol]';
  if (typeof value !== 'object') return '[Unsupported]';

  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array || ArrayBuffer.isView(value)) {
    return `[Binary ${value.byteLength} bytes]`;
  }
  if (isErrorLike(value)) {
    return sanitizeErrorForLog(value, { includeStack: false, env });
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  if (depth >= maxDepth) {
    return '[MaxDepth]';
  }

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const limit = Math.min(value.length, DEFAULT_MAX_ARRAY_ITEMS);
      const out: unknown[] = [];
      for (let i = 0; i < limit; i += 1) {
        const sanitized = sanitizeContextValue(value[i], depth + 1, maxDepth, maxKeys, seen, env);
        out.push(sanitized === undefined ? null : sanitized);
      }
      return out;
    }

    let keys: string[];
    try {
      keys = Object.keys(value);
    } catch {
      return {};
    }

    const sanitizedObj: Record<string, unknown> = {};
    const limit = Math.min(keys.length, maxKeys);
    for (let i = 0; i < limit; i += 1) {
      const key = keys[i];
      if (!key || DANGEROUS_PROTOTYPE_KEYS.has(key)) continue;

      const rawEntry = readOwnDataProperty(value, key);
      if (rawEntry === undefined) continue;

      const normalized = key.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
      let sanitizedEntry: unknown;

      if (normalized === 'req') {
        sanitizedEntry =
          rawEntry && typeof rawEntry === 'object'
            ? extractSafeReqSummary(rawEntry, env)
            : '[REDACTED]';
      } else if (BLOCKED_INTERNAL_KEYS.has(normalized) || isSensitiveContextKey(normalized, rawEntry)) {
        sanitizedEntry = '[REDACTED]';
      } else {
        sanitizedEntry = sanitizeContextValue(rawEntry, depth + 1, maxDepth, maxKeys, seen, env);
      }

      if (sanitizedEntry !== undefined) {
        Object.defineProperty(sanitizedObj, key, {
          value: sanitizedEntry,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }

    return sanitizedObj;
  } finally {
    seen.delete(value);
  }
}

export function sanitizeLogContext(
  context: Record<string, unknown>,
  options?: { maxDepth?: number; maxKeys?: number; env?: NodeJS.ProcessEnv },
): Record<string, unknown> {
  if (!context || typeof context !== 'object' || Array.isArray(context)) {
    return {};
  }
  const maxDepth =
    typeof options?.maxDepth === 'number' && Number.isInteger(options.maxDepth) && options.maxDepth > 0
      ? options.maxDepth
      : DEFAULT_MAX_CONTEXT_DEPTH;
  const maxKeys =
    typeof options?.maxKeys === 'number' && Number.isInteger(options.maxKeys) && options.maxKeys > 0
      ? options.maxKeys
      : DEFAULT_MAX_CONTEXT_KEYS;

  const result = sanitizeContextValue(
    context,
    0,
    maxDepth,
    maxKeys,
    new WeakSet<object>(),
    options?.env,
  );
  return result && typeof result === 'object' && !Array.isArray(result)
    ? (result as Record<string, unknown>)
    : {};
}

function readSafeCode(obj: unknown, env?: NodeJS.ProcessEnv): string | undefined {
  const rawCode = readDataPropertySafe(obj, 'code') ?? readDataPropertySafe(obj, 'Code');
  if (typeof rawCode === 'string' && rawCode.trim()) {
    return sanitizeLogString(rawCode.trim(), { maxLength: 64, env });
  }
  if (typeof rawCode === 'number' && Number.isInteger(rawCode)) {
    return String(rawCode);
  }
  return undefined;
}

function readHttpStatusFromError(err: unknown): number | undefined {
  const response = readDataPropertySafe(err, 'response');
  if (response && typeof response === 'object') {
    const status = readDataPropertySafe(response, 'status');
    if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) {
      return status;
    }
  }
  const metadata = readDataPropertySafe(err, '$metadata');
  if (metadata && typeof metadata === 'object') {
    const httpStatusCode = readDataPropertySafe(metadata, 'httpStatusCode');
    if (
      typeof httpStatusCode === 'number' &&
      Number.isInteger(httpStatusCode) &&
      httpStatusCode >= 100 &&
      httpStatusCode <= 599
    ) {
      return httpStatusCode;
    }
  }
  return undefined;
}

function extractPgFields(err: unknown, env?: NodeJS.ProcessEnv): SanitizedPgErrorFields | undefined {
  const pg: SanitizedPgErrorFields = {};
  const stringKeys = ['severity', 'schema', 'table', 'column', 'constraint', 'routine'] as const;
  let hasField = false;

  for (const field of stringKeys) {
    const val = readDataPropertySafe(err, field);
    if (typeof val === 'string' && val.trim()) {
      pg[field] = sanitizeLogString(val.trim(), { maxLength: 100, env });
      hasField = true;
    }
  }

  const detail = readDataPropertySafe(err, 'detail');
  if (typeof detail === 'string' && detail.trim()) {
    pg.detail = sanitizeLogString(detail, { env });
    hasField = true;
  }

  return hasField ? pg : undefined;
}

function sanitizeErrorInternal(
  err: unknown,
  causeDepth: number,
  maxCauseDepth: number,
  includeStack: boolean,
  seen: WeakSet<object>,
  env?: NodeJS.ProcessEnv,
): SanitizedErrorLog | undefined {
  if (err === undefined) return undefined;

  if (typeof err === 'string') {
    return {
      name: 'NonErrorThrown',
      message: sanitizeLogString(err, { env }),
    };
  }

  if (err === null || typeof err !== 'object') {
    return {
      name: 'NonErrorThrown',
      message: 'Non-Error value thrown',
    };
  }

  if (seen.has(err)) {
    return {
      name: 'CircularCause',
      message: '[Circular]',
    };
  }

  if (!isErrorLike(err)) {
    const safeCode = readSafeCode(err, env);
    const nonErrorLog: SanitizedErrorLog = {
      name: 'NonErrorThrown',
      message: 'Non-Error value thrown',
    };
    if (safeCode) nonErrorLog.code = safeCode;
    return nonErrorLog;
  }

  seen.add(err);
  try {
    const rawName = readDataPropertySafe(err, 'name');
    const name =
      typeof rawName === 'string' && rawName.trim()
        ? sanitizeLogString(rawName.trim(), { maxLength: 80, env })
        : 'Error';

    const rawMessage = readDataPropertySafe(err, 'message');
    const message =
      typeof rawMessage === 'string' ? sanitizeLogString(rawMessage, { env }) : '';

    const sanitized: SanitizedErrorLog = {
      name,
      message,
    };

    const code = readSafeCode(err, env);
    if (code) sanitized.code = code;

    const rawStatusCode =
      readDataPropertySafe(err, 'statusCode') ?? readDataPropertySafe(err, 'status');
    if (
      typeof rawStatusCode === 'number' &&
      Number.isInteger(rawStatusCode) &&
      rawStatusCode >= 400 &&
      rawStatusCode <= 599
    ) {
      sanitized.statusCode = rawStatusCode;
    }

    const httpStatus = readHttpStatusFromError(err);
    if (httpStatus !== undefined) {
      sanitized.httpStatus = httpStatus;
    }

    const pg = extractPgFields(err, env);
    if (pg) {
      sanitized.pg = pg;
    }

    if (causeDepth < maxCauseDepth) {
      const cause = readDataPropertySafe(err, 'cause');
      if (cause !== undefined) {
        const sanitizedCause = sanitizeErrorInternal(
          cause,
          causeDepth + 1,
          maxCauseDepth,
          false,
          seen,
          env,
        );
        if (sanitizedCause) {
          sanitized.cause = sanitizedCause;
        }
      }
    }

    const nodeEnv = readOwnDataProperty(env ?? process.env, 'NODE_ENV');
    if (includeStack && nodeEnv !== 'production') {
      try {
        const rawStack = err.stack;
        if (typeof rawStack === 'string' && rawStack.trim()) {
          sanitized.stack = rawStack
            .split(/\r?\n/)
            .slice(0, MAX_STACK_FRAMES)
            .map((frame) => sanitizeLogString(frame, { env }));
        }
      } catch {
        // Ignore getter errors reading stack
      }
    }

    return sanitized;
  } finally {
    seen.delete(err);
  }
}

export function sanitizeErrorForLog(
  err: unknown,
  options?: { includeStack?: boolean; maxCauseDepth?: number; env?: NodeJS.ProcessEnv },
): SanitizedErrorLog | undefined {
  if (err === undefined) return undefined;
  const maxCauseDepth =
    typeof options?.maxCauseDepth === 'number' &&
    Number.isInteger(options.maxCauseDepth) &&
    options.maxCauseDepth >= 0
      ? options.maxCauseDepth
      : DEFAULT_MAX_CAUSE_DEPTH;

  return sanitizeErrorInternal(
    err,
    0,
    maxCauseDepth,
    options?.includeStack === true,
    new WeakSet<object>(),
    options?.env,
  );
}

function resolvePathFromReq(
  req: RequestLike | Request | null | undefined,
  activeContext: ActiveRequestContext | undefined,
  env?: NodeJS.ProcessEnv,
): string | undefined {
  if (req && typeof req === 'object') {
    const baseUrl = readDataPropertySafe(req, 'baseUrl');
    const route = readDataPropertySafe(req, 'route');
    const routePath =
      route && typeof route === 'object' ? readDataPropertySafe(route, 'path') : undefined;
    if (typeof routePath === 'string') {
      return normalizePath(`${typeof baseUrl === 'string' ? baseUrl : ''}${routePath}`, env);
    }
    const reqPath = readDataPropertySafe(req, 'path');
    if (typeof reqPath === 'string') {
      return normalizePath(reqPath, env);
    }
  }
  return activeContext?.path ? normalizePath(activeContext.path, env) : undefined;
}

function readSafeId(value: unknown): string | number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(value.trim())) {
    return value.trim();
  }
  return undefined;
}

function emitSanitizedLog(
  level: LogLevel,
  operation: string,
  err: unknown,
  hasErrorArg: boolean,
  options?: LogOptions,
): SanitizedLogRecord {
  const env = options?.env ?? process.env;
  let timestamp: string;
  try {
    timestamp = new Date().toISOString();
  } catch {
    timestamp = '';
  }

  try {
    const req = options?.req;
    const res = options?.res;
    const activeContext = getActiveRequestContext();

    const record: SanitizedLogRecord = {
      timestamp,
      level,
      operation: sanitizeLogString(typeof operation === 'string' ? operation : 'unknown', {
        maxLength: 160,
        env,
      }),
    };

    if (typeof options?.component === 'string' && options.component.trim()) {
      record.component = sanitizeLogString(options.component.trim(), { maxLength: 80, env });
    }

    const requestId = getRequestId(req, res, options?.requestId);
    if (requestId) {
      record.requestId = requestId;
    }

    const method =
      normalizeMethod(req ? readDataPropertySafe(req, 'method') : undefined) ??
      activeContext?.method;
    if (method) {
      record.method = method;
    }

    const path = resolvePathFromReq(req, activeContext, env);
    if (path) {
      record.path = path;
    }

    const explicitActorId = readSafeId(options?.actorId);
    const explicitOrgId = readSafeId(options?.organizationId);
    if (explicitActorId !== undefined) record.actorId = explicitActorId;
    if (explicitOrgId !== undefined) record.organizationId = explicitOrgId;

    if (req && typeof req === 'object') {
      const user = readDataPropertySafe(req, 'user');
      if (user && typeof user === 'object') {
        if (record.actorId === undefined) {
          const actorId = readSafeId(readOwnDataProperty(user, 'id'));
          if (actorId !== undefined) record.actorId = actorId;
        }
        if (record.organizationId === undefined) {
          const organizationId = readSafeId(readOwnDataProperty(user, 'organizationId'));
          if (organizationId !== undefined) record.organizationId = organizationId;
        }
      }
    }

    if (options?.context && typeof options.context === 'object' && !Array.isArray(options.context)) {
      const sanitizedContext = sanitizeLogContext(options.context, { env });
      if (Object.keys(sanitizedContext).length > 0) {
        record.context = sanitizedContext;
      }
    }

    if (hasErrorArg && err !== undefined) {
      const sanitizedError = sanitizeErrorForLog(err, {
        includeStack: options?.includeStack === true,
        env,
      });
      if (sanitizedError) {
        record.error = sanitizedError;
      }
    }

    try {
      const line = JSON.stringify(record);
      const customSink = options?.sink?.[level];
      if (typeof customSink === 'function') {
        customSink(line);
      } else if (level === 'info') {
        console.info(line);
      } else if (level === 'warn') {
        console.warn(line);
      } else {
        console.error(line);
      }
    } catch {
      // Never recursively log or break caller control flow if sink/serialization fails
    }

    return record;
  } catch {
    return {
      timestamp,
      level,
      operation: 'logger.fallback',
    };
  }
}

export function logServerError(
  operation: string,
  err?: unknown,
  options?: LogOptions,
): SanitizedLogRecord {
  return emitSanitizedLog('error', operation, err, err !== undefined, options);
}

export function logServerWarn(operation: string, options?: LogOptions): SanitizedLogRecord {
  return emitSanitizedLog('warn', operation, undefined, false, options);
}

export function logServerInfo(operation: string, options?: LogOptions): SanitizedLogRecord {
  return emitSanitizedLog('info', operation, undefined, false, options);
}

function cloneOwnDataProperties(obj: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return out;
  }
  let keys: string[];
  try {
    keys = Object.keys(obj);
  } catch {
    return out;
  }
  for (const key of keys) {
    if (DANGEROUS_PROTOTYPE_KEYS.has(key)) continue;
    const val = readOwnDataProperty(obj, key);
    if (val !== undefined) {
      Object.defineProperty(out, key, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return out;
}

export function createSafeLogger(defaultOptions?: {
  component?: string;
  context?: Record<string, unknown>;
  sink?: LogSink;
}): LoggerInstance {
  const baseComponent = defaultOptions?.component;
  const baseContext =
    defaultOptions?.context &&
    typeof defaultOptions.context === 'object' &&
    !Array.isArray(defaultOptions.context)
      ? cloneOwnDataProperties(defaultOptions.context)
      : undefined;
  const baseSink = defaultOptions?.sink;

  function mergeOptions(options?: LogOptions): LogOptions {
    const mergedContext =
      baseContext || options?.context
        ? Object.assign(
            Object.create(null) as Record<string, unknown>,
            baseContext ?? {},
            cloneOwnDataProperties(options?.context),
          )
        : undefined;

    return {
      ...options,
      component: options?.component ?? baseComponent,
      context: mergedContext,
      sink: options?.sink ?? baseSink,
    };
  }

  return {
    info(operation: string, options?: LogOptions): SanitizedLogRecord {
      return logServerInfo(operation, mergeOptions(options));
    },
    warn(operation: string, options?: LogOptions): SanitizedLogRecord {
      return logServerWarn(operation, mergeOptions(options));
    },
    error(operation: string, err?: unknown, options?: LogOptions): SanitizedLogRecord {
      return logServerError(operation, err, mergeOptions(options));
    },
    child(defaultContext: { component?: string; [key: string]: unknown }): LoggerInstance {
      const rawComponent = readOwnDataProperty(defaultContext, 'component');
      const childComponent = typeof rawComponent === 'string' ? rawComponent : baseComponent;

      const extraContext = cloneOwnDataProperties(defaultContext);
      delete extraContext.component;

      return createSafeLogger({
        component: childComponent,
        context: Object.assign(
          Object.create(null) as Record<string, unknown>,
          baseContext ?? {},
          extraContext,
        ),
        sink: baseSink,
      });
    },
  };
}
