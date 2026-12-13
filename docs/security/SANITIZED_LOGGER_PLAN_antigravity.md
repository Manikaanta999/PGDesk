# Centralized Sanitized Server Logger Specification (`safeLogger`)

**Document:** `docs/security/SANITIZED_LOGGER_PLAN_antigravity.md`  
**Status:** Approved Phase A Foundation Specification (`P0.1b` Step 1)  
**Target Repository:** `d:\PGDESK\PGDesk`  
**Note on Existing Proposals:** `docs/security/PROPOSED_LOGGER_DESIGN.md` is preserved completely untouched as an immutable reference artifact. This specification synthesizes the operational `safeLogger` architecture with the strongest security hardenings from `docs/security/PROPOSED_LOGGER_DESIGN.md` and resolves its identified gaps.

---

## 1. Executive Summary & Synthesis

A complete repository audit of `d:\PGDESK\PGDesk` identified:

- **170 server-runtime `console.*` call sites** across `server.ts` (5), `src/middleware/` (5), `src/db/` (4), `src/lib/firebase-admin.ts` (1), and `src/server/` (155 across 28 of 84 production `.ts` files):
  - **97** raw-`err` catch blocks (`90` in `src/server/routes/*.ts`, `1` in `src/server/audit.ts:159`, `2` in `server.ts:156,198`, `2` in `src/middleware/auth.ts:364,410`, `2` in `src/middleware/subscription.ts:75,127`)
  - **10** raw `err.message` / fallback sites (`server.ts:111,191`, `src/db/index.ts:20`, `src/server/routes/auth.ts:523,681,815,847,866,924`, `src/server/routes/files.ts:306`)
  - **30** `error.name`-only sites lacking `requestId` and safe diagnostic codes (`account.ts`, `platform*.ts`, `public.ts`, `subscriptionBilling.ts`, `tenantPortal.ts`)
  - **10** safe partial structured objects lacking `requestId` (`src/middleware/auth.ts:318`, `src/lib/firebase-admin.ts:39`, `src/server/routes/auth.ts:220,827`, `src/server/routes/files.ts:491,563,676,940,949`, `src/server/routes/subscriptionWebhook.ts:138`)
  - **6** structured `{ requestId, name }` calls (`src/server/routes/platformPricingVersions.ts:222,286,324,403,465,527`)
  - **17** static / lifecycle status logs (`server.ts:186`, `src/db/seed.ts:51,70,758`, `src/server/mailer.ts:186-196,216`, `src/server/routes/auth.ts:252,411,514,538`, `src/server/routes/whatsappWebhook.ts:148,154`)
- **11 silent 500/503 catch blocks** lacking error telemetry (`server.ts:84`, `platform.ts:62,67`, `platformOrganizationOperations.ts:44,74`, `notificationCampaigns.ts:24,32`, `notificationWallet.ts:24,36,52`, `subscriptionBilling.ts:312`).
- **6 browser-side / isomorphic UI exclusions** that MUST NOT import Node `safeLogger` (`src/components/FileUploadField.tsx:106,115,216,401`, `src/context/AuthContext.tsx:307`, `src/lib/authRoles.ts:191`) because `tsconfig.json` compiles client code via Vite (`node:async_hooks` cannot be bundled into the browser).
- **38 CLI script outputs** (`scripts/*.ts`, `scripts/*.mjs`, `scripts/*.ps1`) and **48 test-runner / console-capture lines** (`tests/e2e/run-e2e.ts`, `src/db/authTestDatabase.test.ts`, `src/server/routes/*.http.test.ts`) that are explicitly excluded from server logger migration.
- **Latent `res.locals.requestId` disconnect:** `src/middleware/requestId.ts` previously populated only `req.requestId` and `X-Request-Id`, leaving `platform.ts:81`, `subscriptionBilling.ts:168,283,310,326`, and `subscriptionWebhook.ts:123` reading `undefined` from `res.locals.requestId`, and leaving non-Express services (`audit.ts`, `mailer.ts`, `deliverOwnerInvitation`) without automatic correlation.

### Synthesized Security Hardening Model

This specification combines our operational `safeLogger` architecture with the security hardenings from `docs/security/PROPOSED_LOGGER_DESIGN.md`:

1. **Adopted from `docs/security/PROPOSED_LOGGER_DESIGN.md`:**
   - **Own-data-property descriptor inspection (`Object.getOwnPropertyDescriptor`):** Context, metadata, `req`/`res`, and untrusted error fields are read via descriptor inspection checking `'value' in descriptor` so accessor getters and hostile traps are never invoked.
   - **Compile-time `TrustedRequestId` nominal brand:** `TrustedRequestId` (`unique symbol` brand intersecting `string`) returned by `resolveRequestId()`, `toTrustedRequestId()`, and `getRequestId()`, validated against `SAFE_REQUEST_ID_PATTERN` (`/^[A-Za-z0-9._-]{8,64}$/`). Because `TrustedRequestId extends string`, all existing string consumers remain 100% backwards-compatible.
   - **Environment-neutral single-line JSON parity:** Both development and production emit identical single-line JSON records via `console[level](line)`. Stack traces are strictly opt-in (`includeStack: true`) and always suppressed when `NODE_ENV === 'production'`.
   - **Non-throwing outer/inner `try/catch` safety:** Every logger entry point (`logServerInfo`, `logServerWarn`, `logServerError`) and sink dispatch is wrapped in non-throwing `try/catch` so logging or serialization failures never throw, never recursively log, and never alter HTTP control flow.
   - **Non-negotiable raw-object exclusions:** Raw `Error` objects, Express `req`/`res` objects, headers, cookies, bodies, SQL queries/parameters, and provider payloads are never serialized directly.

2. **How This Plan Resolves Gaps in `docs/security/PROPOSED_LOGGER_DESIGN.md`:**
   - **Preserves safe operational root-cause diagnostics:** Extracts `err.name`, `err.code` / `err.Code` (SQLSTATE, Node errno, AWS SDK `Code`, Firebase auth codes, domain `*Error.code`), `err.statusCode` / `err.status`, numeric `httpStatus` (from `err.response?.status` or `err.$metadata?.httpStatusCode` without dumping `response`/`$response`), safe PG structural metadata (`severity`, `schema`, `table`, `column`, `constraint`, `routine`, value-scrubbed `detail`), bounded `cause` chain (depth 3 with circular `WeakSet`), and sanitized `message`.
   - **Defense-in-depth redaction engine (`sanitizeLogString`, `sanitizeErrorForLog`, `sanitizeLogContext`):** Scrubs Drizzle `Failed query:`/`params:`, PEM private keys, in-memory `process.env` secrets and unpacked JSON keyrings (sorted longest-first), DB/credentialed URLs, `Authorization`/`Cookie`/`Set-Cookie`/signature headers, JWTs, provider prefixes (`rzp_test_`, `rzp_live_`, `re_`, `EAA`, `AIza`, `AKIA`, `ASIA`), generic `key=value` secrets, PII (emails, UPIs, Indian/E.164 phones, PAN, Aadhaar), and PG `DETAIL` rows **before** final `maxLength` (`300`) truncation and control-character normalization.
   - **`AsyncLocalStorage<RequestContextStore>` propagation:** `runWithRequestContext` automatically carries `requestId`, `method`, and `path` across `await` boundaries to downstream services (`audit.ts`, `mailer.ts`, `paymentAdapter.ts`, `firebase-admin.ts`) without requiring `req` parameters everywhere.
   - **Immediate `res.locals.requestId` compatibility fix:** `createRequestIdMiddleware()` populates `res.locals.requestId = requestId` immediately alongside `req.requestId` and `X-Request-Id`.
   - **Complete structured log schema & child loggers:** Includes `component`, `method`, normalized `path` (`req.baseUrl + req.route.path` or `req.path`, never `req.originalUrl`), `actorId`, `organizationId`, `createSafeLogger().child()`, and injectable `LogSink` without requiring closed `switch` edits for every new route.
   - **Complete inventory & `package.json` registration:** Accounts for all `170` server-runtime sites, `11` silent catches, `6` browser exclusions, and registers `src/server/safeLogger.test.ts` in both `"test"` and `"test:safe"` in `package.json`.
   - **Planned Phase B `server.ts` hardening:** Documents `req` correlation + `statusCode` extraction in `server.ts:109-121` and process-level `unhandledRejection` / `uncaughtException` handlers for Phase B.

---

## 2. Module Location & Browser Isolation

- **Module path:** `src/server/safeLogger.ts`
- **Allowed imports:** `node:async_hooks` (`AsyncLocalStorage`) and type-only `express` (`import type { Request, Response } from 'express'`).
- **Forbidden imports:** ZERO `src/db/` imports, ZERO external logger dependencies, ZERO browser-bundle imports.
- **Browser safety:** Client/shared files in `src/lib/` (`authRoles.ts`) and `src/components/` / `src/context/` never import `src/server/safeLogger.ts`, ensuring `vite build` never pulls `node:async_hooks` into the frontend bundle.

---

## 3. Public TypeScript API (`src/server/safeLogger.ts`)

```ts
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;
export type TrustedRequestId = string & { readonly [trustedRequestIdBrand]: true };
export type LogLevel = 'info' | 'warn' | 'error';

export interface RequestContextStore {
  requestId: TrustedRequestId | string;
  method?: string;
  path?: string;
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
```

### Exported Functions

1. **Request-ID & `AsyncLocalStorage`:**
   - `isTrustedRequestId(value: unknown): value is TrustedRequestId`
   - `toTrustedRequestId(value: unknown): TrustedRequestId | undefined`
   - `runWithRequestContext<T>(context: RequestContextStore, fn: () => T): T`
   - `getActiveRequestContext(): { requestId: TrustedRequestId; method?: string; path?: string } | undefined`
   - `getRequestId(req?: RequestLike | Request | null, res?: ResponseLike | Response | null, explicitRequestId?: string): TrustedRequestId | undefined`
2. **Pure Sanitization Helpers:**
   - `sanitizeLogString(value: string, options?: { maxLength?: number; env?: NodeJS.ProcessEnv }): string`
   - `sanitizeErrorForLog(err: unknown, options?: { includeStack?: boolean; maxCauseDepth?: number; env?: NodeJS.ProcessEnv }): SanitizedErrorLog | undefined`
   - `sanitizeLogContext(context: Record<string, unknown>, options?: { maxDepth?: number; maxKeys?: number; env?: NodeJS.ProcessEnv }): Record<string, unknown>`
3. **Logging Entry Points:**
   - `logServerError(operation: string, err?: unknown, options?: LogOptions): SanitizedLogRecord`
   - `logServerWarn(operation: string, options?: LogOptions): SanitizedLogRecord`
   - `logServerInfo(operation: string, options?: LogOptions): SanitizedLogRecord`
   - `createSafeLogger(defaultOptions?: { component?: string; context?: Record<string, unknown>; sink?: LogSink }): LoggerInstance`

---

## 4. `requestId` Priority Order & Middleware Contract

`getRequestId(req, res, explicitRequestId)` resolves in strict priority order, validating every candidate against `REQUEST_ID_PATTERN` (`/^[A-Za-z0-9._-]{8,64}$/`) and rejecting any control characters (`\r`, `\n`, `\0`):

1. `explicitRequestId`
2. `req?.requestId` (read safely via own-data descriptor)
3. `res?.locals?.requestId` (read safely via own-data descriptor)
4. `X-Request-Id` header on `req.headers['x-request-id']` / `req.get?.('x-request-id')`
5. `getActiveRequestContext()?.requestId` (`AsyncLocalStorage`)
6. `undefined`

`src/middleware/requestId.ts`:
- Preserves `REQUEST_ID_HEADER = 'X-Request-Id'`, `SAFE_REQUEST_ID_PATTERN`, `Express.Request.requestId`, and `resolveRequestId(rawHeader)`.
- Brands validated/generated IDs as `TrustedRequestId` (assignable to `string`).
- Sets `req.requestId = requestId`, `res.locals.requestId = requestId`, and `res.setHeader(REQUEST_ID_HEADER, requestId)`.
- Wraps `next()` inside `runWithRequestContext({ requestId, method: req.method, path: req.path }, () => next())`.

---

## 5. Sanitization & Redaction Pipeline

### 5.1 `sanitizeLogString` Execution Order (Pre-Truncation Redaction)

All string redactions run **before** final `maxLength` (`300`) truncation so secrets straddling index `300` cannot leak prefixes:

1. **Drizzle SQL & params suppression + regex pre-cap:** Replace `\bFailed query:[\s\S]*` and `\bparams:\s*\[[\s\S]*` with `'[SQL query & params suppressed]'`; then cap working buffer at `16_384` chars.
2. **PEM private keys & in-memory `process.env` secrets + JSON keyrings:** Replace `-----BEGIN ... PRIVATE KEY-----...` (even if unclosed) with `'[REDACTED_PRIVATE_KEY]'`. Collect all explicit secret env vars (`SESSION_SECRET`, `PGDESK_RESET_OTP_HMAC_KEY`, `PGDESK_RESET_OTP_HMAC_KEYS`, `PRICING_OTP_SECRET`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `PAYTM_STAGING_MERCHANT_KEY`, `PAYTM_MERCHANT_KEY`, `SUBSCRIPTION_SANDBOX_WEBHOOK_SECRET`, `RESEND_API_KEY`, `EMAIL_WEBHOOK_SECRET`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `PGDESK_ENCRYPTION_KEYS`, `CRON_SECRET`, `DATABASE_URL`, `PGDESK_AUTH_TEST_DATABASE_URL`, `SQL_PASSWORD`, `FIREBASE_PRIVATE_KEY`) plus pattern-matched secret env vars and unpacked JSON keyring string values (`>= 8` chars, handling `\n` escapes), sort longest-first, and replace every literal match with `'[REDACTED_SECRET]'`.
3. **Database & credentialed URLs:** Scrub `postgres://`, `postgresql://`, `mysql://`, `redis://`, `rediss://`, `amqp://`, `amqps://`, `mongodb://`, `mongodb+srv://`, `https://user:pass@`, and sensitive URL query params (`token`, `key`, `api_key`, `apikey`, `secret`, `password`, `passwd`, `signature`, `sig`, `code`, `otp`, `x-amz-signature`, `x-amz-credential`, `x-amz-security-token`).
4. **Auth headers, cookies & tokens:** Scrub `Authorization`/`Bearer`/`Basic`, `Cookie:`/`Set-Cookie:` (both header-line `;`-delimited and JSON-quoted), `x-api-key`, `x-cron-secret`, `x-razorpay-signature`, `x-hub-signature-256`, `svix-signature`, and JWTs (`eyJ...`).
5. **Known provider prefixes & generic `key=value`:** Scrub `rzp_test_*`, `rzp_live_*`, `re_*`, `EAA*`, `AIza*`, `AKIA*`/`ASIA*`, and `key=value`/`key: value`/`"key": "value"` pairs (preserving `tokenVersion`, `storageKey`, `idempotencyKey`, `keyVersion`).
6. **Personal & financial PII:** Scrub UPI IDs (`handle@psp`), email addresses, Indian & E.164 phone numbers (`+91`, `91`, 10-digit mobile, `+E.164`), PAN (`[A-Z]{5}\d{4}[A-Z]`), and spaced/hyphenated Aadhaar (`[2-9]\d{3}[\s-]\d{4}[\s-]\d{4}`).
7. **PostgreSQL `DETAIL` scrubbing:** Scrub `Key (...)=...` (`23505`/`23503`) and `Failing row contains (...)` (`23502`/`23514`).
8. **Control-character normalization & final truncation (LAST step):** Collapse `[\r\n\t\u0000-\u001f\u007f]+` to a single space `' '` and cap to `maxLength` (default `300`, appending `'...[truncated]'`).

### 5.2 Object, Getter-Safety & Error Rules

- **Getter-trap protection:** All context/metadata/error reads use `Object.getOwnPropertyDescriptor` checking `'value' in descriptor`. Accessor getters on untrusted objects are never invoked.
- **Blocked HTTP/SDK internals:** `config`, `request`, `response`, `$response`, `res`, `headers`, `cookies`, `body`, `rawBody`, `payload`, `params`, `query`, `sql` are replaced with `'[REDACTED]'` without traversal (only numeric `httpStatus` from `err.response?.status` / `err.$metadata?.httpStatusCode` and `{ method, path, requestId }` from `req` are extracted).
- **Prototype-pollution protection:** `__proto__`, `constructor`, `prototype` are dropped; output objects populate properties via `Object.defineProperty`.
- **Structural bounds:** `WeakSet` circular detection (`'[Circular]'`), max depth `4`, max keys `30`, max array items `20`, `Buffer`/`Uint8Array` summarized as `'[Binary N bytes]'`.
- **`err === undefined` & non-Error throws:** `logServerError(op)` with `err === undefined` omits `error`. Non-Error throws emit `name: 'NonErrorThrown'` with sanitized message (for strings) or `'Non-Error value thrown'` + safe `code` (for objects, never dumping arbitrary object keys).
- **Console compatibility:** Emits single-line JSON via dynamic `console[level](line)` lookup at call time (or `options.sink[level](line)`), preserving existing `console.*` capture tests.

---

## 6. Phased Rollout Roadmap

- **Phase A (This Milestone — Foundation Only):** `docs/security/SANITIZED_LOGGER_PLAN_antigravity.md`, `src/server/safeLogger.ts`, `src/middleware/requestId.ts`, `src/server/safeLogger.test.ts`, `package.json` (`"test"` & `"test:safe"`), `docs/security/PHASED_CHANGES_LOG_antigravity.md`. Zero edits to `server.ts` or existing 170 call sites.
- **Phase B (Core Infrastructure & High-Exposure Auth):** `server.ts` (fix `/api` error handler `req` + `statusCode`, sitemap/startup errors, add `unhandledRejection` & `uncaughtException`), `src/db/index.ts`, `src/db/seed.ts`, `src/lib/firebase-admin.ts`, `src/server/audit.ts`, `src/middleware/auth.ts`, `src/middleware/subscription.ts`, `src/server/routes/auth.ts`, `src/server/routes/account.ts`, `src/server/routes/adminAuth.ts`.
- **Phase C (Financial, Files, Invitations & Tenant/Owner Routes):** `billing.ts`, `files.ts`, `invitations.ts`, `operations.ts`, `properties.ts`, `tenants.ts`, `tenantPortal.ts`, `public.ts`, `cron.ts`, `dashboard.ts`.
- **Phase D (Platform, Billing/Webhooks, Notifications & Mailer):** `platform*.ts`, `subscriptionBilling.ts`, `subscriptionWebhook.ts`, `whatsappWebhook.ts`, `mailer.ts`.
- **Phase E (Silent Catches & Final Verification):** Add `logServerError` to the 11 silent 500/503 catch blocks, verify `npm run lint`, `npm run build`, `npm run test:safe`, and finalize `PHASED_CHANGES_LOG_antigravity.md`.
