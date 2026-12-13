# Proposed Sanitized Server Logger Design

Status: Finalized design for P0.1b review; not approved for implementation
Scope: Server-side operational and error logging  
Security classification: P0.1b

## 1. Problem statement and security objectives

PGDesk has several useful diagnostic logging paths, but current catches and startup/worker failures often pass raw `Error` objects or unfiltered values to `console.error`. The application processes authentication, tenant identity, organization, payment, file, subscription, and notification data. A raw error may therefore disclose SQL parameters, stacks, provider responses, request data, or credentials through application logs.

The goal of this design is to provide a centralized server logger that:

- preserves enough operational context to diagnose failures;
- correlates logs with the existing `X-Request-Id` infrastructure;
- never emits raw `Error` objects or arbitrary caller metadata;
- never emits request or response objects, headers, cookies, request/response bodies, or provider payloads;
- never emits passwords, OTPs, secrets, tokens, authorization values, SQL parameters, or payment credentials;
- uses an explicit metadata allowlist;
- works with Express 4, TypeScript, Node.js, Drizzle, and `tsx --test`; and
- can be introduced in small, independently verifiable stages.

This design addresses server logging only. It does not redesign audit metadata, audit storage, password policy, provider integrations, database migrations, or external log delivery.

## 2. Existing logging architecture and unsafe patterns

### Existing request correlation

`src/middleware/requestId.ts` is the existing request-ID implementation:

- accepts `X-Request-Id` only when it matches `^[A-Za-z0-9._-]{8,64}$`;
- generates `crypto.randomUUID()` for missing or unsafe values;
- stores the value in `req.requestId`; and
- returns the value in the `X-Request-Id` response header.

The middleware is mounted before the API routes in `server.ts`. Several pricing and payment routes already pass a request ID as an audit field, but some route code reads `res.locals.requestId`, even though the middleware currently assigns only `req.requestId`. Some routes also pass `req.get("x-request-id")` directly, bypassing normalized request-ID generation.

The logger should use `req.requestId` as the primary source. A future request-ID compatibility normalization may set `res.locals.requestId` to the same value, but that is separate from replacing route logging.

### Existing log surfaces

Observed patterns include:

- `console.log` for startup and seed status;
- `console.warn` for configuration and security conditions;
- `console.error` in route catch blocks;
- raw `Error` or unknown caught values passed as the second argument;
- structured objects containing only selected fields;
- a few objects that include a best-effort `message` or `code`; and
- test code that temporarily replaces `console.error` to verify local behavior.

Representative unsafe or inconsistent examples are in:

- `server.ts` — startup, sitemap, global `/api` error handling, and pool-adjacent startup failures;
- `src/server/audit.ts` — audit-write catch;
- `src/db/index.ts` — idle PostgreSQL pool client errors;
- `src/middleware/auth.ts` — authentication and platform-admin authorization catches;
- `src/middleware/subscription.ts` — subscription and entitlement catches;
- `src/server/routes/*.ts` — route-level catches across authentication, account, billing, tenant, file, platform, pricing, and notification operations;
- `src/server/mailer.ts` — provider status and delivery outcome logs; and
- `src/server/whatsappCloudApi.ts` and notification worker/services — delivery and reconciliation outcomes.

The raw global API handler already strips some fields from an unknown error, but it still derives `message` and `code` and does not include `req.requestId`. Route catches are the larger inconsistency.

### Why the existing audit sanitizer is not sufficient for logging

`src/server/audit.ts` uses a denylist for audit metadata and has its own prototype-pollution protection. That implementation is useful for audit metadata, but it is not a safe generic logger:

- denylists do not guarantee that future sensitive fields are blocked;
- audit metadata has different requirements from operational logs;
- an audit error object may contain a stack or nested provider/client data;
- audit records can contain PII and are also subject to a separate SEC-04 remediation; and
- reusing audit sanitizer functions as a general logger would couple two different security domains.

The logger should not depend on arbitrary audit metadata. Its own closed interfaces and allowlisted metadata should be the security boundary.

## 3. Proposed logger API and TypeScript interfaces

The implementation should add one server-only module, preferably `src/server/logger.ts`, with no dependencies on Express route state or `req`/`res` objects.

### Public functions

The concrete API should be intentionally narrower in the first implementation:

```ts
export type LogSeverity = 'info' | 'warn' | 'error';

declare const trustedRequestIdBrand: unique symbol;

/**
 * A request ID normalized by the existing request-ID middleware.
 * The TypeScript brand provides compile-time discipline; runtime validation
 * checks only the allowed format. Neither proves authentication or middleware
 * provenance.
 */
export type TrustedRequestId = string & {
  readonly [trustedRequestIdBrand]: true;
};

export type ServerLogEvent =
  | 'api.unhandled_error'
  | 'auth.middleware_failed'
  | 'database.pool_idle_client_error'
  | 'audit.write_failed'
  | 'server.startup_failed'
  | 'server.seed_failed'
  | 'subscription.check_failed'
  | 'provider.operation_failed'
  | 'notification.outbox_dispatch_failed';

// Runtime registry is private to logger.ts. No exported Set or array is mutable.

export type ServerErrorKind =
  | 'VALIDATION'
  | 'AUTHENTICATION'
  | 'AUTHORIZATION'
  | 'CONFIGURATION'
  | 'DATABASE'
  | 'HTTP'
  | 'PROVIDER'
  | 'INTERNAL'
  | 'UNKNOWN';

export type ServerErrorCode =
  | 'INTERNAL_SERVER_ERROR'
  | 'BAD_REQUEST'
  | 'UNAUTHENTICATED'
  | 'UNAUTHORIZED'
  | 'VALIDATION_FAILED'
  | 'CONFIGURATION_ERROR'
  | 'DATABASE_ERROR'
  | 'POOL_CLIENT_ERROR'
  | 'PROVIDER_ERROR'
  | 'PROVIDER_TIMEOUT'
  | 'PROVIDER_STATUS_UNAVAILABLE'
  | 'LOGGER_SERIALIZATION_FAILED';

// Runtime registry is private to logger.ts. No exported Set or array is mutable.

export type ServerLogProvider =
  | 'RAZORPAY'
  | 'PAYTM'
  | 'WHATSAPP'
  | 'RESEND'
  | 'EMAIL_WEBHOOK';

export type ServerLogOutcome =
  | 'ACCEPTED'
  | 'DELIVERED'
  | 'READ'
  | 'FAILED'
  | 'UNKNOWN';

export interface ServerLogMetadata {
  provider?: ServerLogProvider;
  outcome?: ServerLogOutcome;
  statusCode?: number;
  durationMs?: number;
  retryCount?: number;
}

export interface ServerErrorDetail {
  kind: ServerErrorKind;
  code?: ServerErrorCode;
}

export interface ServerLogOptions {
  requestId?: TrustedRequestId;
  metadata?: ServerLogMetadata;
  error?: ServerErrorDetail;
}

export interface ServerLogRecord {
  timestamp: string;
  severity: LogSeverity;
  event: ServerLogEvent;
  requestId?: TrustedRequestId;
  error?: ServerErrorDetail;
  metadata?: ServerLogMetadata;
}

export function logServerInfo(
  event: ServerLogEvent,
  options?: ServerLogOptions
): void;

export function logServerWarn(
  event: ServerLogEvent,
  options?: ServerLogOptions
): void;

export function logServerError(
  event: ServerLogEvent,
  err: unknown,
  options?: ServerLogOptions
): void;
```

This API is deliberately more restrictive than an arbitrary `{ [key: string]: unknown }` logger:

- `err` is accepted but not serialized;
- `error` in `ServerLogOptions` is application classification, not an object recovered from the catch;
- `metadata` is a closed interface and must pass runtime validation;
- event names are private fixed-registry constants, not values read from requests or provider payloads;
- no internal workflow ID, raw provider attempt ID, UTR, UPI, message, file name, or storage key field is allowed.

### Request-ID provenance

The logger must not treat an ordinary `string` as trusted request-ID provenance. The implementation should use an opaque branded type minted only by request-ID middleware:

```ts
declare const trustedRequestIdBrand: unique symbol;

export type TrustedRequestId = string & {
  readonly [trustedRequestIdBrand]: true;
};

export function resolveRequestId(
  rawHeader: string | string[] | undefined
): TrustedRequestId {
  // Existing SAFE_REQUEST_ID_PATTERN and crypto.randomUUID logic live here.
  // The implementation constructs the branded value after normalization.
}

export function isTrustedRequestId(
  value: unknown
): value is TrustedRequestId {
  // Runtime check: SAFE_REQUEST_ID_PATTERN only.
  // It does not authenticate the caller or infer provenance from a raw string.
}
```

In production TypeScript, `req.requestId` should use `TrustedRequestId`. `resolveRequestId` is the documented normalization and creation boundary. The runtime predicate validates the existing 8–64-character format; it does not retain request IDs in memory or prove that middleware authenticated the caller. A permanent provenance set is explicitly prohibited.

A client-provided ID remains only a correlation value: it is not a user, organization, or authentication identity. The brand provides compile-time provenance discipline and the runtime check enforces format. Neither one proves middleware provenance or authentication. Callers should obtain the value from `req.requestId` after middleware; they must not create or pass a raw cast string as if it were trusted.

`resolveRequestId` should be exported by `src/middleware/requestId.ts` and used by `createRequestIdMiddleware`. It should not be exported from or re-exported by the logger module as a general-purpose minting helper. Other application modules should accept `TrustedRequestId` in options and never expose a public minting API.

The logger package must remain independent of Express types and must not inspect `Request`, `Response`, or `IncomingHttpHeaders`.

The actual implementation may use overloads or a shared internal function, but it must maintain these constraints:

- no parameter of type `Request`, `Response`, `NextFunction`, or `IncomingHttpHeaders`;
- no `unknown` metadata bag;
- no raw `Error`, stack, cause, SQL parameter, or provider-payload parameter;
- `event` must be an application-defined constant, not user-controlled text;
- all event names must avoid PII and credentials; and
- logger failures must not interfere with route behavior.

Event names are a fixed runtime registry, not a template or regex:

```ts
export type ServerLogEvent =
  | 'api.unhandled_error'
  | 'auth.middleware_failed'
  | 'database.pool_idle_client_error'
  | 'audit.write_failed'
  | 'server.startup_failed'
  | 'server.seed_failed'
  | 'subscription.check_failed'
  | 'provider.operation_failed'
  | 'notification.outbox_dispatch_failed';

function validateEventName(value: unknown): ServerLogEvent | undefined {
  switch (value) {
    case 'api.unhandled_error':
    case 'auth.middleware_failed':
    case 'database.pool_idle_client_error':
    case 'audit.write_failed':
    case 'server.startup_failed':
    case 'server.seed_failed':
    case 'subscription.check_failed':
    case 'provider.operation_failed':
    case 'notification.outbox_dispatch_failed':
      return value;
    default:
      return undefined;
  }
}
```

The registry is private to `logger.ts` and implemented with a switch or frozen private table. It is not exported and has no mutable collection authority. Callers receive compile-time checking through `ServerLogEvent`; runtime validation rejects unknown strings, request-derived values, provider-derived values, and dynamically concatenated values.

### Error extraction

For `logServerError`, `err` is never inspected for user-visible fields. The logger does not read or copy `Error.name`, `Error.message`, `Error.stack`, `Error.cause`, or custom properties.

The caller supplies classified data in `ServerLogOptions.error`:

- `kind`: a closed application category;
- `code`: an optional fixed member of the private error-code registry.

The only emitted error classification is `ServerErrorDetail`, supplied by application code. `err` is accepted only for compatibility with catch clauses and must not change the emitted fields.

Examples:

```ts
logServerError('api.unhandled_error', err, {
  requestId: req.requestId,
  error: { kind: 'INTERNAL', code: 'INTERNAL_SERVER_ERROR' },
  metadata: { statusCode: 500 },
});

logServerError('database.pool_idle_client_error', err, {
  error: { kind: 'DATABASE', code: 'POOL_CLIENT_ERROR' },
});

logServerError('provider.operation_failed', err, {
  requestId: req.requestId,
  error: { kind: 'PROVIDER', code: 'PROVIDER_STATUS_UNAVAILABLE' },
  metadata: {
    provider: 'RAZORPAY',
    outcome: 'FAILED',
  },
});
```

Error-code validation is closed by the private switch-based registry, not by string shape or a regex. The runtime validator rejects values such as an SQL message, HTTP URL, provider response text, or dynamically concatenated string:

```ts
function validateErrorCode(value: unknown): ServerErrorCode | undefined {
  switch (value) {
    case 'INTERNAL_SERVER_ERROR':
    case 'BAD_REQUEST':
    case 'UNAUTHENTICATED':
    case 'UNAUTHORIZED':
    case 'VALIDATION_FAILED':
    case 'CONFIGURATION_ERROR':
    case 'DATABASE_ERROR':
    case 'POOL_CLIENT_ERROR':
    case 'PROVIDER_ERROR':
    case 'PROVIDER_TIMEOUT':
    case 'PROVIDER_STATUS_UNAVAILABLE':
    case 'LOGGER_SERIALIZATION_FAILED':
      return value;
    default:
      return undefined;
  }
}
```

The error-code registry is private to `logger.ts`. No exported collection is used for authority.

The following call is unsafe and must not be supported:

```ts
logServerError('api.unhandled_error', err, {
  requestId: req.requestId,
  metadata: {
    requestBody: req.body,
    authorization: req.headers.authorization,
    providerPayload: response.body,
  } as any,
});
```

## 4. Explicit metadata allowlist

The `ServerLogMetadata` interface is the metadata allowlist. Unknown keys must be stripped or rejected at compile-time and runtime.

Allowed by default:

| Field | Type | Purpose |
|---|---:|---|
| `provider` | enum | named provider type only |
| `outcome` | enum | delivery or reconciliation state |
| `statusCode` | 100–599 integer | HTTP/provider status category |
| `durationMs` | integer from 0 through 86,400,000 | bounded operation timing |
| `retryCount` | integer from 0 through 10 | bounded retry count |

The implementation must bound string fields:

- `ServerErrorDetail.code`: must match one of the private fixed error-code cases; no regex-only validation;
- event names: must match one of the private fixed event cases; no freeform or regex-only event strings;
- request IDs: must be `TrustedRequestId` and match the existing 8–64-character pattern.

The implementation should reject or omit values outside these limits without truncating or escaping them. Numeric fields must be finite, safe integers. If internal IDs are approved later, their rule is a positive safe integer: `Number.isSafeInteger(value) && value > 0`.

Provider identifiers and outcomes must be enums, not freeform strings.

Metadata validation must not read arbitrary getters or traverse objects:

- application code should construct metadata as a normal plain object with literal primitive values;
- the validator should inspect only the fixed property names;
- it must require an own data descriptor for each accepted property via `Object.getOwnPropertyDescriptor` and reject accessor descriptors;
- it must not invoke ordinary property access such as `metadata.provider` for the fixed fields;
- reflection on a proxy can execute traps, so the design does not promise safety against arbitrary hostile proxies;
- it should not use `for...in`, `Object.entries`, `Object.values`, JSON serialization, or recursive reflection;
- it should not invoke user/provider/request objects or their getters;
- if access to a fixed property throws or a proxy trap fails, the metadata object is treated as absent;
- JavaScript proxy behavior is not treated as a promise that hostile objects can be fully inspected safely.

The implementation should use a descriptor-only pattern:

```ts
function readMetadataDataProperty(
  metadata: ServerLogMetadata,
  key: keyof ServerLogMetadata
): unknown | undefined {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(metadata, key);
    if (!descriptor || !('value' in descriptor)) return undefined;
    return descriptor.value;
  } catch {
    return undefined;
  }
}
```

Only the descriptor's `value` is read. The validator must never write `metadata[key]`, because that expression can invoke inherited or Proxy behavior.

The simplest supported boundary is to pass only internally constructed `ServerLogMetadata` objects. Request, provider, Express, and database objects must not be passed as metadata. This also avoids the logger becoming a recursive sanitizer.

The initial allowlist excludes organization, property, tenant, invoice, payment, subscription, campaign, and file IDs. It also excludes external provider order/payment/refund IDs, webhook message IDs, merchant order IDs, user session IDs, invitation IDs, authentication token IDs, actor names, organization/property names, room numbers, tenant names, email, phone, address, IP address, user agent, file name, storage key, and arbitrary URL or route parameter values.

No future field should be added merely because a caller wants to log a full object. New fields require a separate design review and test.

## 5. Sensitive data exclusion and redaction policy

The logger must operate with deny-by-default output.

It must never emit:

- raw request or response objects;
- HTTP headers or authorization/cookie values;
- query strings or route parameters containing personal or payment data;
- request or response bodies;
- form fields;
- provider webhook or API payloads;
- raw provider response objects;
- passwords or password hashes;
- OTPs or OTP hashes;
- Firebase/session/invitation credentials;
- encryption or signing keys;
- API keys or webhook secrets;
- SQL text with bound values;
- SQL parameters;
- database connection strings;
- stack traces or causes;
- full names or addresses;
- email addresses or phone numbers;
- Aadhaar, PAN, or other document values;
- UPI IDs or UTR/payment references;
- GSTIN values;
- file names or storage keys;
- raw file content or uploaded data;
- JWT, cookies, bearer tokens, or session IDs;
- arbitrary objects or arrays;
- full provider error payloads.

The logger should not attempt to recursively sanitize untrusted objects. Recursive sanitization makes it easy to miss future representations or getters and may change behavior. Instead:

1. reject arbitrary caller metadata at the TypeScript boundary;
2. validate runtime metadata keys and values;
3. omit unknown or invalid fields;
4. never read raw caught-value properties or use recursive object serialization; and
5. log only primitive, typed scalar values.

For provider failures, use stable provider classification, bounded status, and outcome enum. Do not log provider raw response bodies or provider webhook signatures.

For database failures, use only the stable application event and, if already classified, a PostgreSQL `code` that is safe to expose. Do not log bound SQL values or connection configuration.

### Safe and unsafe serialization examples

Safe:

```json
{
  "timestamp": "2026-12-06T16:30:00.000Z",
  "severity": "error",
  "event": "api.unhandled_error",
  "requestId": "req-12345678",
  "error": {
    "kind": "INTERNAL",
    "code": "INTERNAL_SERVER_ERROR"
  },
  "metadata": {
    "statusCode": 500
  }
}
```

Unsafe — never emit this shape:

```json
{
  "severity": "error",
  "event": "api.unhandled_error",
  "error": {
    "message": "duplicate key value violates unique constraint on tenant phone",
    "stack": "Error: duplicate key...",
    "query": "INSERT INTO tenants ...",
    "parameters": ["Student Name", "9876543210", "utm-password"],
    "requestBody": {
      "phone": "9876543210",
      "password": "secret"
    }
  },
  "headers": {
    "authorization": "Bearer secret",
    "cookie": "pgdesk_session=secret"
  }
}
```

The implementation can use a constructor-style serializer rather than JSON serialization of arbitrary values:

```ts
function serializeServerLogRecord(
  record: ServerLogRecord
): string | undefined {
  const event = validateEventName(record.event);
  if (!event) {
    return undefined;
  }
  const severity = validateSeverity(record.severity);
  if (!severity) {
    return undefined;
  }

  const safe: ServerLogRecord = {
    timestamp: new Date().toISOString(),
    severity,
    event,
  };

  if (isTrustedRequestId(record.requestId)) {
    safe.requestId = record.requestId;
  }
  if (record.error) {
    safe.error = validateServerErrorDetail(record.error);
  }
  if (record.metadata) {
    safe.metadata = validateServerLogMetadata(record.metadata);
  }

  return JSON.stringify(safe);
}

function validateSeverity(value: unknown): LogSeverity | undefined {
  return value === 'info' || value === 'warn' || value === 'error'
    ? value
    : undefined;
}
```

`validateEventName`, `validateServerErrorDetail`, and `validateServerLogMetadata` must be closed allowlist functions. They must not recursively walk unknown objects, call getters, or serialize `Error`.

The implementation must isolate all failure modes:

```ts
function emitServerLog(record: ServerLogRecord): void {
  let line: string;

  try {
    const severity = validateSeverity(record.severity);
    if (!severity) return;

    const serialized = serializeServerLogRecord(record);
    if (!serialized) return;
    line = serialized;
    if (severity === 'info') console.log(line);
    else if (severity === 'warn') console.warn(line);
    else console.error(line);
  } catch {
    // Do not recursively log. The original HTTP/application operation continues.
  }
}
```

The optional serialization failure record and `LOGGER_SERIALIZATION_FAILED` code should not trigger a second logging call or recursive sink attempt. In normal operation no fallback log is emitted; the safest behavior is to drop the line and preserve the application. If sink failure is detectable, it may set an internal one-time process flag, but must not recursively call the logger.

The public `logServerInfo`, `logServerWarn`, and `logServerError` functions must also be wrapped so every validation, timestamp, serialization, or sink step is non-throwing:

```ts
export function logServerError(
  event: ServerLogEvent,
  err: unknown,
  options?: ServerLogOptions
): void {
  try {
    emitServerLog({
      timestamp: new Date().toISOString(),
      severity: 'error',
      event,
      requestId: options?.requestId,
      error: validateServerErrorDetail(options?.error),
      metadata: validateServerLogMetadata(options?.metadata),
    });
  } catch {
    // Logging is observability-only. Never affect the caller or HTTP response.
  }
}
```

This outer catch covers validation exceptions, proxies, timestamp generation, and unexpected implementation failures. It must not log the caught logger exception.

## 6. Safe handling of Error, non-Error, circular and unknown values

`logServerError` must accept `unknown`, preserving compatibility with TypeScript catch clauses.

Required behavior:

- `Error`: emit only the caller-provided `ServerErrorDetail`; never copy `message`, `name`, `stack`, `cause`, or custom properties;
- object without `Error` prototype: never inspect it to derive classification;
- string or number: never use the original value or derive classification from it;
- `null` or `undefined`: never derive classification from the caught value;
- circular object: never derive classification or serialize it;
- object with getters or proxy behavior: never inspect arbitrary properties;
- `AggregateError`: emit no nested errors;
- `PostgresError`/database error: caller explicitly supplies a safe code if desired; never copy `detail`, `hint`, `where`, query, or parameters;
- `ZodError`: route validation should log a stable validation event or code, not issues, input fields, or values;
- `Firebase`, payment, storage, or provider errors: log only a fixed event, provider enum, and safe status/code.

Classification is determined exclusively by `ServerLogOptions.error`:

- if it is a valid caller-supplied `ServerErrorDetail`, emit it;
- if it is absent, omit `error` entirely or use a fixed `kind: "UNKNOWN"` default with no code;
- never read or classify `err` based on its prototype, constructor, name, message, properties, or type.

The implementation must not access arbitrary `.message`, `.stack`, `.cause`, or custom properties directly and must not use `err instanceof Error` or any other caught-value inspection to derive classification. Cross-realm and spoofed values are therefore irrelevant to the emitted fields; only `ServerLogOptions.error` determines classification.

The output should never include `[object Object]`, raw JSON, serialized caught values, error messages, stack traces, or circular placeholders.

## 7. Request-ID propagation and validation

The existing [request-ID middleware](/D:/PGDESK/PGDesk/src/middleware/requestId.ts) remains the source of truth.

The logger implementation must:

- use `req.requestId` when an Express route is logging;
- pass `req.requestId` into `logServerError` through `ServerLogOptions`;
- reuse the same value in the global API error log and the existing `X-Request-Id` response header;
- validate the request ID again before emitting it;
- use no request ID if it does not match `SAFE_REQUEST_ID_PATTERN`;
- never read `X-Request-Id` directly inside the logger;
- never accept a request ID as trustworthy solely because another service or route supplied the raw header value.

Existing middleware behavior is the fallback authority:

```ts
resolveRequestId(rawHeader) // returns a validated header value or crypto.randomUUID()
```

The logger must not generate a fallback itself. It should accept a request ID only if it already came from `req.requestId` or an explicit service function that normalized the value through `resolveRequestId`. The global API handler should therefore call:

```ts
app.use('/api', (
  err: unknown,
  req: express.Request,
  res: express.Response,
  _next: express.NextFunction
) => {
  const status = ...; // preserve current 400–599 classification
  logServerError('api.unhandled_error', err, {
    requestId: req.requestId,
    error: {
      kind: status >= 500 ? 'INTERNAL' : 'HTTP',
      code: status >= 500
        ? 'INTERNAL_SERVER_ERROR'
        : 'BAD_REQUEST',
    },
    metadata: { statusCode: status },
  });

  return res.status(status).json({
    code: status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'BAD_REQUEST',
    error: status >= 500
      ? 'Internal server error. Please try again.'
      : 'Invalid request',
  });
});
```

The actual status and public response wording must remain an implementation decision, preserving existing application behavior. The logger must not derive a public message from the caught error.

Trusted propagation and fallback behavior:

1. Normal HTTP/API request: `resolveRequestId` supplies or validates `req.requestId`; the middleware adds `X-Request-Id`; the logger emits that same value.
2. Missing or unsafe client header: middleware generates `crypto.randomUUID()`; the logger emits the generated value.
3. Route unit test or direct service call: if no middleware-normalized request ID exists, the logger emits no `requestId` rather than generating or trusting an arbitrary string.
4. Startup, database pool, cron, or worker process: no request ID is emitted unless an existing audited operation passed a validated ID into the call.
5. `res.locals.requestId` must not be read by the logger. If future compatibility is added, it must be written only from validated `req.requestId`.

A request ID is correlation metadata, not authentication or authorization. It must not be used as a security principal and must not grant access to logs or records.

The global API error middleware in `server.ts` should use `req.requestId` rather than a raw header. Startup, database pool, cron, and process-level logs are outside a request and may omit `requestId`.

Existing service functions should not require Express types. Their caller may pass `requestId` as an option if it is relevant. Existing audit and subscription records already use request IDs in some flows; server logs can use the same value without coupling the logger to audit or database code.

If `res.locals.requestId` compatibility is added, it must be assigned from the already validated `req.requestId`. It must not replace `req.requestId` as the primary source.

## 8. Structured log format and severity conventions

The implementation should output one sanitized JSON object per log line, without multi-argument raw error objects.

Example:

```json
{
  "timestamp": "2026-12-06T16:30:00.000Z",
  "severity": "error",
  "event": "api.unhandled_error",
  "requestId": "ddae7db3-0a63-4d58-b1fb-2df0b59cf7d2",
  "error": {
    "kind": "INTERNAL",
    "code": "INTERNAL_SERVER_ERROR"
  },
  "metadata": {
    "statusCode": 500
  }
}
```

Severity conventions:

- `info`: successful startup, configured fallback, completed reconciliation, or completed expected lifecycle events;
- `warn`: recoverable configuration, timeout, unknown provider outcome, stale data, or rate-limit condition;
- `error`: unexpected application failure, database failure, audit write failure, or unhandled API failure.

The logger should not change application behavior or HTTP responses.

### Development and production behavior

The recommended first implementation is intentionally environment-neutral:

- both development and production emit the same JSON-shaped record;
- development does not print `Error.message`, `Error.stack`, request values, or arbitrary objects;
- a future human-readable terminal renderer is optional and must consume only `ServerLogRecord`, never the original catch value;
- `console.log` or `console.warn` may be the sink for `info`/`warn`, and `console.error` may be the sink for `error`;
- `console.log(JSON.stringify(record))` must never receive raw `err`;
- environment variables must not control inclusion of raw errors or `metadata` additions;
- `NODE_ENV=production` must not weaken the validator or enable debug payloads;
- development must not be more permissive than production.

The first implementation should not add pretty-printing, ANSI formatting, log sampling, log shipping, Pino/Winston, Sentry, or environment-specific payload fields. This keeps behavior predictable and avoids a dependency decision outside P0.1b.

No source field should include:

- rendered HTML;
- arbitrary JavaScript objects;
- request URLs containing personal identifiers;
- webhook query strings;
- provider callback bodies;
- complete database rows.

## 9. First implementation scope

The first implementation is a foundation task, not a 85–90-call-site migration.

Phase P0.1b-1 should change only:

1. Add `src/server/logger.ts`.
2. Add `src/server/logger.test.ts`.
3. Update `server.ts` to:
   - use the logger in the global `/api` error middleware;
   - include `req.requestId`;
   - preserve the existing public API response behavior;
   - replace raw startup or sitemap errors only if they can be migrated without changing application behavior.
4. Optionally update `src/middleware/requestId.ts` only to expose a shared validator or normalize `res.locals.requestId`.

The smallest first behavior should prove that:

- invalid request IDs become absent or a server-generated valid ID;
- caught `Error` values emit only caller-provided error kind/code and never name, message, stack, cause, or custom properties;
- unknown and circular values never derive classification from the caught value; the caller-provided classification is emitted, or omitted when none is supplied;
- metadata is allowlisted and bounded;
- sensitive keys and values never reach serialized output;
- the global API handler preserves HTTP status and response shape; and
- logger output cannot contain headers, bodies, credentials, stack traces, or provider payloads.

No route call-site migration is required in P0.1b-1.

## 10. Deferred call-site migration plan

Migrating all call sites should be phased by blast radius:

### Phase 2: infrastructure and audit

- `src/db/index.ts`
- `src/server/audit.ts`
- startup and fatal catches in `server.ts`

Goal: remove direct database/pool/audit raw error logging.

### Phase 3: authentication and authorization

- `src/middleware/auth.ts`
- `src/middleware/subscription.ts`
- `src/server/routes/auth.ts`
- `src/server/routes/account.ts`
- `src/server/routes/adminAuth.ts`

Goal: preserve safe login, OTP, reset, session, role, and organization failure diagnostics without identifiers or credentials.

### Phase 4: financial, tenant, and file workflows

- `src/server/routes/billing.ts`
- `src/server/routes/tenantPortal.ts`
- `src/server/routes/tenants.ts`
- `src/server/routes/properties.ts`
- `src/server/routes/expenses` and operations routes
- `src/server/routes/files.ts`

Goal: log workflow events without names, numbers, IDs, UTR, UPI, GSTIN, document, or file-content values.

### Phase 5: platform, pricing, subscription, and notification commerce

- `src/server/routes/platform*.ts`
- `src/server/pricing/*.ts`
- `src/server/subscriptions.ts`
- `src/server/subscriptionBilling.ts`
- `src/server/paymentAdapter.ts`
- `src/server/notification*.ts`
- `src/server/routes/notification*.ts`
- `src/server/mailer.ts`
- `src/server/whatsappCloudApi.ts`
- `src/server/routes/whatsappWebhook.ts`

Goal: use stable workflow events, provider enum, status, and outcome. Never log provider payloads or payment secrets.

### Phase 6: console cleanup

Review remaining `console.log`, `console.warn`, and `console.error` calls after migration batches:

- preserve intentional startup and operational lifecycle messages;
- convert error/warn messages to structured logger calls;
- leave test-only console interception untouched unless a test explicitly validates the logger;
- remove duplicate logs for the same caught failure;
- do not convert client-side React `console.error` calls merely to satisfy a server logging audit.

Each migration phase should use targeted tests and should not bundle unrelated behavioral changes.

## 11. Focused test cases to be written during implementation

The implementation task should add unit and HTTP tests, not database or provider test suites.

### Core utility tests

- valid `X-Request-Id` correlation passes through unchanged;
- missing or unsafe request ID is normalized by middleware and emitted as the trusted generated value;
- malformed request IDs are omitted or rejected;
- `Error` never emits name, message, stack, cause, or custom properties;
- string, number, `null`, `undefined`, circular value, and proxy-like value never derive classification; only a caller-provided classification is emitted, or the error field is omitted;
- `AggregateError` emits no nested errors;
- database-style objects emit no `detail`, `hint`, `where`, `query`, or parameters;
- safe numeric metadata remains present;
- invalid and unsafe metadata values are omitted;
- unknown metadata keys are stripped or rejected;
- prototype-pollution keys are not emitted;
- circular metadata is handled without traversal;
- getter-bearing metadata is treated as absent and is never invoked;
- proxy traps in metadata do not affect application behavior;
- private event-name and error-code registries reject unknown values;
- invalid event names cause the record to be dropped;
- invalid error codes are omitted rather than serialized;
- invalid severity values cause the record to be dropped;
- `durationMs` and `retryCount` reject invalid or unsafe integers;
- no output contains passwords, OTPs, tokens, cookies, authorization values, SQL parameters, or payment identifiers.

### Output and sink tests

- `info`, `warn`, and `error` produce the expected severity;
- JSON contains only documented top-level fields;
- the sink may call `console.*`, but serialized arguments contain no raw error objects;
- metadata is a scalar allowlisted object only;
- output timestamp is ISO format;
- logger failure or sink failure cannot throw or alter application behavior.
- invalid severity values are dropped;
- public logger entry points swallow validation, timestamp, serialization, and sink exceptions.

### HTTP integration tests

- global API 500 middleware logs `req.requestId`;
- public API 500 response remains unchanged;
- a status-bearing caught error retains the existing HTTP status behavior;
- missing `req.requestId` does not break the middleware;
- invalid client request IDs are not accepted;
- response header `X-Request-Id` remains consistent with the log request ID.

The exact test file should follow the existing `tsx --test` convention, likely `src/server/logger.test.ts`.

## 12. Manual verification instructions

After the implementation is approved, the user should manually verify:

1. Run `npm run lint`.
2. Run `npm run test:safe`.
3. Start the application in local development.
4. Send a normal API request and confirm `X-Request-Id` is present in the response.
5. Repeat with an unsafe `X-Request-Id` and confirm a generated or valid value is returned.
6. Trigger one controlled API error.
7. Inspect terminal logs and confirm:
   - event name is fixed and readable;
   - request ID matches the response header;
   - severity is appropriate;
   - error kind/code is present only when safe;
   - no raw error, stack, message, SQL, or provider payload is printed.
8. Trigger authentication, subscription, billing, and database-style failures separately if safe local seams exist.
9. Confirm no password, OTP, session, invitation, cookie, authorization, UPI, UTR, GSTIN, phone, email, or file-content value appears.
10. Confirm application HTTP behavior is unchanged.

No database migration or provider operation is needed for first-phase verification.

## 13. Risks, limitations and unresolved decisions

### Risks

- over-redaction could remove useful diagnosis;
- under-redaction could leak PII or secrets;
- migrating only some catch blocks could leave inconsistent coverage;
- request IDs can correlate sensitive operations if retained without access controls;
- provider-specific status information may need later classification;
- structured JSON in terminal logs may reveal too much if operational metadata grows over time;
- arbitrary `error.message` values are especially unsafe and should remain forbidden.

### Limitations

- The logger does not prevent an application route from writing its own secrets directly through `console.log`;
- it does not scrub historical audit or application logs;
- it does not provide log retention, encryption, alerting, or SIEM integration;
- it does not change audit PII handling;
- it does not validate provider callback authenticity;
- it does not replace database/provider reconciliation;
- it does not guarantee that every third-party library obeys the application logger.

### Unresolved decisions

The following require owner approval before implementation beyond the foundation:

- whether any organization, property, tenant, invoice, payment, subscription, campaign, or file ID should be added later after a concrete diagnostic need is established;
- whether the project needs log sampling, log levels by environment, or log retention;
- whether to add an external log/alerting provider;
- whether to migrate test and seed console output;
- whether provider status codes can be mapped to stable application error codes.

## 14. Approval checkpoints and implementation phases

### Checkpoint A: design approval

The design is ready for review once the owner approves:

- P0.1a: the previously exposed Razorpay test secret has been rotated (the secret itself must not be recorded in the repository or chat);
- JSON structured record shape;
- deny-by-default metadata allowlist;
- no raw `Error`, message, stack, or provider payload;
- use of existing request-ID middleware; and
- JSON behavior in both development and production;
- caller-provided error kind/code classification instead of error-object extraction; and
- the first implementation scope.

### Phase P0.1b-1: foundation only

Allowed after approval:

- logger module;
- logger tests;
- global API handler integration;
- no broad call-site migration.

### Phase P0.1b-2: infrastructure migration

Allowed only after P0.1b-1 verification:

- database pool;
- audit catch;
- server startup catches;
- request-ID normalization.

### Phase P0.1b-3+: route migration

Each route family should be a separate approval or independently reviewable task:

1. auth and account;
2. billing and tenants;
3. platform and pricing;
4. notifications and providers;
5. remaining call-site cleanup.

No source file, test, migration, configuration, provider call, database operation, build, lint, or deployment should be changed outside the separately approved implementation task.
