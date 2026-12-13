import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { test } from 'node:test';
import express from 'express';
import {
  createRequestIdMiddleware,
  REQUEST_ID_HEADER,
  resolveRequestId,
} from '../middleware/requestId.ts';
import { apiErrorHandler } from '../middleware/apiErrorHandler.ts';
import {
  createSafeLogger,
  getActiveRequestContext,
  getRequestId,
  isTrustedRequestId,
  logServerError,
  logServerInfo,
  logServerWarn,
  runWithRequestContext,
  sanitizeErrorForLog,
  sanitizeLogContext,
  sanitizeLogString,
  toTrustedRequestId,
} from './safeLogger.ts';

function startTestServer(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0);
    server.once('listening', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Invalid test server address'));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
    server.once('error', reject);
  });
}

function closeTestServer(server: Server | undefined): Promise<void> {
  if (!server) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

test('sanitizeErrorForLog preserves safe diagnostic codes, status, and scrubbed PG fields', () => {
  const pgErr = Object.assign(new Error('duplicate key value violates unique constraint'), {
    name: 'DatabaseError',
    code: '23505',
    severity: 'ERROR',
    schema: 'public',
    table: 'users',
    column: 'email',
    constraint: 'users_email_unique',
    routine: '_bt_check_unique',
    detail: 'Key (email, org_id)=(alice(1)@example.com, 42) already exists.',
    statusCode: 409,
  });

  const sanitized = sanitizeErrorForLog(pgErr);
  assert.ok(sanitized);
  assert.equal(sanitized.name, 'DatabaseError');
  assert.equal(sanitized.code, '23505');
  assert.equal(sanitized.statusCode, 409);
  assert.deepEqual(sanitized.pg, {
    severity: 'ERROR',
    schema: 'public',
    table: 'users',
    column: 'email',
    constraint: 'users_email_unique',
    routine: '_bt_check_unique',
    detail: 'Key ([REDACTED_COL])=([REDACTED_VAL])',
  });
  assert.ok(!JSON.stringify(sanitized).includes('alice(1)@example.com'));

  const notNullErr = Object.assign(new Error('null value in column violates not-null constraint'), {
    code: '23502',
    detail: 'Failing row contains (12, super-secret-hash, owner@example.com, 9876543210).',
    status: 400,
  });
  const sanitizedNotNull = sanitizeErrorForLog(notNullErr);
  assert.ok(sanitizedNotNull);
  assert.equal(sanitizedNotNull.statusCode, 400);
  assert.equal(sanitizedNotNull.pg?.detail, 'Failing row contains ([REDACTED_ROW])');
  assert.ok(!JSON.stringify(sanitizedNotNull).includes('super-secret-hash'));
  assert.ok(!JSON.stringify(sanitizedNotNull).includes('owner@example.com'));
});

test('sanitizeErrorForLog suppresses Drizzle Failed query/params, strips HTTP/SDK internals, and handles AggregateError/cause/non-Errors', () => {
  const drizzleErr = new Error(
    'Failed query: SELECT "id", "password_hash" FROM "users" WHERE "email" = $1\nparams: ["victim@example.com","mySecret123"]',
  );
  const sanitizedDrizzle = sanitizeErrorForLog(drizzleErr);
  assert.equal(sanitizedDrizzle?.message, '[SQL query & params suppressed]');

  const sdkErr = Object.assign(new Error('Request failed with status 502'), {
    name: 'AxiosError',
    Code: 'AccessDenied',
    config: { headers: { Authorization: 'Bearer topsecret' } },
    request: { rawHeader: 'secret' },
    response: { status: 502, data: { token: 'leak' }, headers: { 'set-cookie': 'sid=123' } },
    $response: { body: 'raw-r2-body' },
    $metadata: { httpStatusCode: 503 },
  });
  const sanitizedSdk = sanitizeErrorForLog(sdkErr);
  assert.ok(sanitizedSdk);
  assert.equal(sanitizedSdk.code, 'AccessDenied');
  assert.equal(sanitizedSdk.httpStatus, 502);
  const sdkJson = JSON.stringify(sanitizedSdk);
  assert.ok(!sdkJson.includes('topsecret'));
  assert.ok(!sdkJson.includes('raw-r2-body'));
  assert.ok(!sdkJson.includes('sid=123'));

  const aggErr = new AggregateError([new Error('nested secret token=abc12345')], 'Multiple failures');
  const sanitizedAgg = sanitizeErrorForLog(aggErr);
  assert.equal(sanitizedAgg?.name, 'AggregateError');
  assert.ok(!JSON.stringify(sanitizedAgg).includes('nested secret'));

  // Cause chain depth limit & circular cause guard
  const c4 = new Error('depth4');
  const c3 = new Error('depth3', { cause: c4 });
  const c2 = new Error('depth2', { cause: c3 });
  const c1 = new Error('depth1', { cause: c2 });
  const root = new Error('root', { cause: c1 });
  const sanitizedChain = sanitizeErrorForLog(root);
  assert.equal(sanitizedChain?.cause?.cause?.cause?.message, 'depth3');
  assert.equal(sanitizedChain?.cause?.cause?.cause?.cause, undefined);

  const circA = new Error('circA') as Error & { cause?: unknown };
  const circB = new Error('circB', { cause: circA });
  circA.cause = circB;
  const sanitizedCirc = sanitizeErrorForLog(circA);
  assert.equal(sanitizedCirc?.cause?.cause?.name, 'CircularCause');

  // undefined & non-Error throws
  assert.equal(sanitizeErrorForLog(undefined), undefined);
  assert.deepEqual(sanitizeErrorForLog('Bearer mytoken1234'), {
    name: 'NonErrorThrown',
    message: 'Bearer [REDACTED]',
  });
  assert.deepEqual(sanitizeErrorForLog(null), {
    name: 'NonErrorThrown',
    message: 'Non-Error value thrown',
  });
  const rawThrownObj = { password: 'secret', token: 'tok123', code: 'ECONNREFUSED' };
  const sanitizedRawObj = sanitizeErrorForLog(rawThrownObj);
  assert.deepEqual(sanitizedRawObj, {
    name: 'NonErrorThrown',
    message: 'Non-Error value thrown',
    code: 'ECONNREFUSED',
  });
  assert.ok(!JSON.stringify(sanitizedRawObj).includes('secret'));
  assert.ok(!JSON.stringify(sanitizedRawObj).includes('tok123'));
});

test('sanitizeErrorForLog handles stack opt-in, production suppression, and getter-trap safety', () => {
  const err = new Error('Failure for alice@example.com');
  assert.equal(sanitizeErrorForLog(err)?.stack, undefined);

  const prodStack = sanitizeErrorForLog(err, {
    includeStack: true,
    env: { NODE_ENV: 'production' } as NodeJS.ProcessEnv,
  });
  assert.equal(prodStack?.stack, undefined);

  const devStack = sanitizeErrorForLog(err, {
    includeStack: true,
    env: { NODE_ENV: 'development' } as NodeJS.ProcessEnv,
  });
  assert.ok(Array.isArray(devStack?.stack));
  assert.ok(devStack.stack.length <= 5);
  assert.ok(!devStack.stack.join('\n').includes('alice@example.com'));

  let getterInvoked = false;
  const trappedErr = new Error('safe error');
  Object.defineProperty(trappedErr, 'code', {
    enumerable: true,
    get() {
      getterInvoked = true;
      throw new Error('should never invoke');
    },
  });
  const sanitizedTrapped = sanitizeErrorForLog(trappedErr);
  assert.equal(getterInvoked, false);
  assert.equal(sanitizedTrapped?.code, undefined);
  assert.equal(sanitizedTrapped?.message, 'safe error');
});

test('sanitizeLogString redacts PEM blocks, env secrets, keyrings, URLs, provider keys, PII, and control chars before truncation', () => {
  const secretValue = 'super_secret_value_crossing_boundary_1234567890';
  const padding = 'x'.repeat(270);
  const testEnv = {
    SESSION_SECRET: secretValue,
    PGDESK_ENCRYPTION_KEYS: JSON.stringify({ '1': 'encKeyBase64UrlSecretValue123456789012345' }),
    PGDESK_RESET_OTP_HMAC_KEYS: JSON.stringify({ v1: 'hmacKeyRingSecretValue987654321' }),
    FIREBASE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG\\n-----END PRIVATE KEY-----',
  } as unknown as NodeJS.ProcessEnv;

  const strWithBoundarySecret = `${padding}${secretValue} trailing`;
  const redactedBoundary = sanitizeLogString(strWithBoundarySecret, { maxLength: 300, env: testEnv });
  assert.ok(redactedBoundary.length <= 300);
  assert.ok(!redactedBoundary.includes('super_secret'));
  assert.ok(redactedBoundary.includes('[REDACTED_SECRET]'));

  const nearEndSecret = `${'x'.repeat(295)}${secretValue}`;
  const redactedNearEnd = sanitizeLogString(nearEndSecret, { maxLength: 300, env: testEnv });
  assert.ok(redactedNearEnd.length <= 300);
  assert.ok(!redactedNearEnd.includes('super_secret'));

  const pemCrossingBoundary = `${padding}-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC\n-----END PRIVATE KEY-----`;
  const redactedPem = sanitizeLogString(pemCrossingBoundary, { maxLength: 300, env: testEnv });
  assert.ok(!redactedPem.includes('MIIEvQIBADAN'));
  assert.ok(redactedPem.includes('[REDACTED_PRIVATE_KEY]'));

  const keyringLeak = sanitizeLogString(
    'Failed using key encKeyBase64UrlSecretValue123456789012345 and hmacKeyRingSecretValue987654321',
    { env: testEnv },
  );
  assert.equal(keyringLeak, 'Failed using key [REDACTED_SECRET] and [REDACTED_SECRET]');

  const urls = sanitizeLogString(
    'db=postgres://admin:pass@db.internal:5432/pgdesk?sslmode=require hook=https://user:pw@hook.test/cb?token=tok123&ok=1',
  );
  assert.ok(!urls.includes('admin:pass'));
  assert.ok(!urls.includes('user:pw'));
  assert.ok(!urls.includes('tok123'));
  assert.ok(urls.includes('[REDACTED_DB_URL]'));
  assert.ok(urls.includes('[REDACTED_CREDENTIALS]'));
  assert.ok(urls.includes('ok=1'));

  const authHeaders = sanitizeLogString(
    'Authorization: Bearer my.secret.token\nCookie: sid=abc; csrf=xyz\nsvix-signature: v1,abc= v1,def=\nJWT eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
  );
  assert.ok(!authHeaders.includes('my.secret.token'));
  assert.ok(!authHeaders.includes('sid=abc'));
  assert.ok(!authHeaders.includes('csrf=xyz'));
  assert.ok(!authHeaders.includes('v1,abc='));
  assert.ok(!authHeaders.includes('eyJhbGci'));
  assert.ok(!authHeaders.includes('\n'));

  const providerKeys = sanitizeLogString(
    'rzp_test_1234567890 rzp_live_abcdef123 re_1234567890abcdef EAABwzLixnjYBO1234567890 AIzaSyDummyKey1234567890123 AKIAIOSFODNN7EXAMPLE password="my secret pass" otp=654321 tokenVersion=3',
  );
  assert.ok(providerKeys.includes('[REDACTED_RAZORPAY_KEY]'));
  assert.ok(providerKeys.includes('[REDACTED_RESEND_KEY]'));
  assert.ok(providerKeys.includes('[REDACTED_WHATSAPP_TOKEN]'));
  assert.ok(providerKeys.includes('[REDACTED_FIREBASE_KEY]'));
  assert.ok(providerKeys.includes('[REDACTED_ACCESS_KEY]'));
  assert.ok(!providerKeys.includes('my secret pass'));
  assert.ok(!providerKeys.includes('654321'));
  assert.ok(providerKeys.includes('tokenVersion=3'));

  const pii = sanitizeLogString(
    'user@example.com owner@okicici +91 9876543210 919876543210 ABCDE1234F 2345 6789 0123',
  );
  assert.equal(
    pii,
    '[REDACTED_EMAIL] [REDACTED_UPI] [REDACTED_PHONE] [REDACTED_PHONE] [REDACTED_PAN] [REDACTED_AADHAAR]',
  );
});

test('sanitizeLogContext guards circular refs, Buffer/Uint8Array, prototype pollution, getters, and sensitive keys', () => {
  const circular: Record<string, unknown> = {
    storageKey: 'org/1/doc.pdf',
    idempotencyKey: 'idem-123',
    tokenVersion: 2,
    emailVerified: true,
    email: 'hidden@example.com',
    phone: '9876543210',
    utr: 'UTR999999',
    bankAccount: '123456789012',
    gstin: '29ABCDE1234F1Z5',
    password: 'pw',
    codeHash: 'hash',
    token: 'tok',
    rawBytes: Buffer.from('secret-key-bytes'),
    u8: new Uint8Array(8),
  };
  circular.self = circular;
  Object.defineProperty(circular, 'getterTrap', {
    enumerable: true,
    get() {
      throw new Error('getter must not run');
    },
  });
  Object.defineProperty(circular, '__proto__', {
    enumerable: true,
    value: { polluted: true },
  });

  const sanitized = sanitizeLogContext(circular);
  assert.equal(sanitized.storageKey, 'org/1/doc.pdf');
  assert.equal(sanitized.idempotencyKey, 'idem-123');
  assert.equal(sanitized.tokenVersion, 2);
  assert.equal(sanitized.emailVerified, true);
  assert.equal(sanitized.email, '[REDACTED]');
  assert.equal(sanitized.phone, '[REDACTED]');
  assert.equal(sanitized.utr, '[REDACTED]');
  assert.equal(sanitized.bankAccount, '[REDACTED]');
  assert.equal(sanitized.gstin, '[REDACTED]');
  assert.equal(sanitized.password, '[REDACTED]');
  assert.equal(sanitized.codeHash, '[REDACTED]');
  assert.equal(sanitized.token, '[REDACTED]');
  assert.equal(sanitized.rawBytes, '[Binary 16 bytes]');
  assert.equal(sanitized.u8, '[Binary 8 bytes]');
  assert.equal(sanitized.self, '[Circular]');
  assert.equal(sanitized.getterTrap, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(sanitized, '__proto__'), false);
});

test('TrustedRequestId and getRequestId enforce validation and priority order', () => {
  assert.equal(isTrustedRequestId('req-12345678'), true);
  assert.equal(isTrustedRequestId('bad\r\nid-1234'), false);
  assert.equal(toTrustedRequestId('short'), undefined);
  assert.equal(toTrustedRequestId('valid_req-1234'), 'valid_req-1234');

  const resolved = resolveRequestId('  req_corr-1234  ');
  assert.equal(resolved, 'req_corr-1234');
  assert.notEqual(resolveRequestId('bad\r\nreq-12345678'), 'bad\r\nreq-12345678');

  runWithRequestContext({ requestId: 'als-request-1', method: 'GET', path: '/api/als' }, () => {
    assert.equal(getActiveRequestContext()?.requestId, 'als-request-1');
    assert.equal(
      getRequestId(
        { requestId: 'req-request-2', headers: { 'x-request-id': 'hdr-request-4' } },
        { locals: { requestId: 'loc-request-3' } },
        'exp-request-0',
      ),
      'exp-request-0',
    );
    assert.equal(
      getRequestId(
        { requestId: 'req-request-2', headers: { 'x-request-id': 'hdr-request-4' } },
        { locals: { requestId: 'loc-request-3' } },
      ),
      'req-request-2',
    );
    assert.equal(
      getRequestId(
        { headers: { 'x-request-id': 'hdr-request-4' } },
        { locals: { requestId: 'loc-request-3' } },
      ),
      'loc-request-3',
    );
    assert.equal(
      getRequestId({ headers: { 'x-request-id': 'hdr-request-4' } }, {}),
      'hdr-request-4',
    );
    assert.equal(
      getRequestId({ headers: { 'x-request-id': 'bad\r\nid-1234' } }, {}),
      'als-request-1',
    );
  });

  assert.equal(getRequestId(null, null), undefined);
});

test('Express HTTP requestId middleware propagates to req.requestId, res.locals.requestId, X-Request-Id, and AsyncLocalStorage across await', async () => {
  const capturedRecords: string[] = [];
  const sink = {
    error: (line: string) => capturedRecords.push(line),
    info: (line: string) => capturedRecords.push(line),
  };

  async function deepServiceWithoutReq() {
    await new Promise((r) => setTimeout(r, 5));
    return logServerError('billing.deep_failure', new Error('failed for alice@example.com'), {
      sink,
    });
  }

  const app = express();
  app.use(createRequestIdMiddleware());
  const billingRouter = express.Router();
  billingRouter.post('/payments/:id', async (req, res) => {
    assert.equal(res.locals.requestId, req.requestId);
    const serviceRecord = await deepServiceWithoutReq();
    const directRecord = logServerInfo('billing.route_ok', {
      req,
      res,
      context: {
        req,
        note: 'checked',
      },
      sink,
    });
    res.json({
      reqId: req.requestId,
      localsId: res.locals.requestId,
      serviceReqId: serviceRecord.requestId,
      directPath: directRecord.path,
    });
  });
  app.use('/api/billing', billingRouter);

  const { server, baseUrl } = await startTestServer(app);
  try {
    const resValid = await fetch(`${baseUrl}/api/billing/payments/42?token=secretQuery123`, {
      method: 'POST',
      headers: {
        'X-Request-Id': 'client-req-123456',
        Authorization: 'Bearer supersecret',
        Cookie: 'session=abc',
      },
    });
    assert.equal(resValid.status, 200);
    assert.equal(resValid.headers.get(REQUEST_ID_HEADER), 'client-req-123456');
    const bodyValid = (await resValid.json()) as Record<string, string>;
    assert.equal(bodyValid.reqId, 'client-req-123456');
    assert.equal(bodyValid.localsId, 'client-req-123456');
    assert.equal(bodyValid.serviceReqId, 'client-req-123456');
    assert.equal(bodyValid.directPath, '/api/billing/payments/:id');

    const resMalformed = await fetch(`${baseUrl}/api/billing/payments/99`, {
      method: 'POST',
      headers: {
        'X-Request-Id': '<script>bad</script>',
      },
    });
    assert.equal(resMalformed.status, 200);
    const generatedId = resMalformed.headers.get(REQUEST_ID_HEADER);
    assert.ok(generatedId && isTrustedRequestId(generatedId));
    assert.notEqual(generatedId, '<script>bad</script>');
    const bodyMalformed = (await resMalformed.json()) as Record<string, string>;
    assert.equal(bodyMalformed.reqId, generatedId);
    assert.equal(bodyMalformed.localsId, generatedId);
    assert.equal(bodyMalformed.serviceReqId, generatedId);

    const allLogs = capturedRecords.join('\n');
    assert.ok(!allLogs.includes('secretQuery123'));
    assert.ok(!allLogs.includes('supersecret'));
    assert.ok(!allLogs.includes('session=abc'));
    assert.ok(!allLogs.includes('alice@example.com'));
  } finally {
    await closeTestServer(server);
  }
});

test('dynamic console[level] capture, createSafeLogger().child(), omitted error on undefined, and non-throwing sink safety', () => {
  const captured: { level: string; line: string }[] = [];
  const origInfo = console.info;
  const origWarn = console.warn;
  const origError = console.error;

  console.info = (line?: unknown) => captured.push({ level: 'info', line: String(line) });
  console.warn = (line?: unknown) => captured.push({ level: 'warn', line: String(line) });
  console.error = (line?: unknown) => captured.push({ level: 'error', line: String(line) });

  try {
    logServerInfo('startup.ready', { context: { port: 3000 } });
    logServerWarn('auth.rate_limited', { context: { attempts: 3 } });
    const noErrRecord = logServerError('audit.notice');
    assert.equal(noErrRecord.error, undefined);

    assert.equal(captured.length, 3);
    assert.equal(captured[0]?.level, 'info');
    assert.equal(captured[1]?.level, 'warn');
    assert.equal(captured[2]?.level, 'error');
    const parsedErr = JSON.parse(captured[2]!.line) as Record<string, unknown>;
    assert.equal('error' in parsedErr, false);
  } finally {
    console.info = origInfo;
    console.warn = origWarn;
    console.error = origError;
  }

  const sinkLines: string[] = [];
  const logger = createSafeLogger({
    component: 'billing',
    context: { service: 'subscriptions' },
    sink: {
      error: (line) => sinkLines.push(line),
      info: (line) => sinkLines.push(line),
    },
  });
  const child = logger.child({ route: 'payments' });
  child.error('payments.confirm_failed', new Error('gateway down for owner@example.com'), {
    context: { attemptId: 7 },
  });

  assert.equal(sinkLines.length, 1);
  const childParsed = JSON.parse(sinkLines[0]!) as Record<string, unknown>;
  assert.equal(childParsed.component, 'billing');
  assert.deepEqual(childParsed.context, {
    service: 'subscriptions',
    route: 'payments',
    attemptId: 7,
  });
  assert.ok(!sinkLines[0]!.includes('owner@example.com'));

  // Throwing sink never throws out of logger
  assert.doesNotThrow(() => {
    logServerError('sink.crash', new Error('boom'), {
      sink: {
        error() {
          throw new Error('sink broken');
        },
      },
    });
  });
});

test('sanitizeLogString step 4 scrubs non-Bearer/Basic authorization and hybrid quoted-value cookie/signature headers', () => {
  const inlineAuth = sanitizeLogString(
    'authorization: customToken123 authorization="quotedCustom456" "authorization": "jsonCustom789" cookie: "sid=abc; csrf=xyz" set-cookie: \'sid=secret; HttpOnly\' x-api-key: "rawApiKey999"',
  );
  assert.ok(!inlineAuth.includes('customToken123'));
  assert.ok(!inlineAuth.includes('quotedCustom456'));
  assert.ok(!inlineAuth.includes('jsonCustom789'));
  assert.ok(!inlineAuth.includes('sid=abc'));
  assert.ok(!inlineAuth.includes('sid=secret'));
  assert.ok(!inlineAuth.includes('rawApiKey999'));
  assert.ok(inlineAuth.includes('authorization: [REDACTED]'));
  assert.ok(inlineAuth.includes('cookie: "[REDACTED]"'));
  assert.ok(inlineAuth.includes("set-cookie: '[REDACTED]'"));
  assert.ok(inlineAuth.includes('x-api-key: "[REDACTED]"'));

  const unquotedCookies = sanitizeLogString(
    'cookie=unquotedSid123; csrf=abc\nset-cookie=session=unquotedSecret456; Path=/',
  );
  assert.ok(!unquotedCookies.includes('unquotedSid123'));
  assert.ok(!unquotedCookies.includes('unquotedSecret456'));
  assert.ok(unquotedCookies.includes('cookie: [REDACTED]'));
  assert.ok(unquotedCookies.includes('set-cookie: [REDACTED]'));
});

test('apiErrorHandler extracts statusCode/status, correlates requestId, and sanitizes error logs', async () => {
  const captured: string[] = [];
  const origError = console.error;
  console.error = (line?: unknown) => captured.push(String(line));

  const app = express();
  app.use(createRequestIdMiddleware());
  app.get('/api/status-code-err', (_req, _res, next) => {
    next(
      Object.assign(new Error('Validation rejected for bob@example.com'), {
        statusCode: 422,
        status: 400,
      }),
    );
  });
  app.get('/api/boom', (_req, _res, next) => {
    next(new Error('DB crash with token=supersecret999 and alice@example.com'));
  });
  app.use('/api', apiErrorHandler);

  const { server, baseUrl } = await startTestServer(app);
  try {
    const res422 = await fetch(`${baseUrl}/api/status-code-err`, {
      headers: { 'X-Request-Id': 'req-err-422-check' },
    });
    assert.equal(res422.status, 422);
    const body422 = (await res422.json()) as { code: string; error: string };
    assert.equal(body422.code, 'BAD_REQUEST');

    const res500 = await fetch(`${baseUrl}/api/boom`, {
      headers: { 'X-Request-Id': 'req-err-500-check' },
    });
    assert.equal(res500.status, 500);
    const body500 = (await res500.json()) as { code: string; error: string };
    assert.equal(body500.code, 'INTERNAL_SERVER_ERROR');
    assert.ok(!body500.error.includes('supersecret999'));

    assert.equal(captured.length, 2);
    const firstLog = JSON.parse(captured[0]!) as Record<string, unknown>;
    const secondLog = JSON.parse(captured[1]!) as Record<string, unknown>;
    assert.equal(firstLog.operation, 'api.unhandled_error');
    assert.equal(firstLog.requestId, 'req-err-422-check');
    assert.equal((firstLog.error as { statusCode?: number }).statusCode, 422);
    assert.equal(secondLog.operation, 'api.unhandled_error');
    assert.equal(secondLog.requestId, 'req-err-500-check');
    assert.ok(!captured[1]!.includes('supersecret999'));
    assert.ok(!captured[1]!.includes('alice@example.com'));
  } finally {
    console.error = origError;
    await closeTestServer(server);
  }

  // When headers have already been sent, apiErrorHandler delegates to next(err) without res.status().json()
  let nextCalledWith: unknown;
  let statusCalled = false;
  const fakeReq = { method: 'GET', path: '/api/stream', headers: {} } as express.Request;
  const fakeRes = {
    headersSent: true,
    locals: { requestId: 'req-headers-sent-1' },
    status() {
      statusCalled = true;
      return this;
    },
    json() {
      return this;
    },
  } as unknown as express.Response;
  const streamedErr = new Error('stream aborted');
  const origErr2 = console.error;
  console.error = () => {};
  try {
    apiErrorHandler(streamedErr, fakeReq, fakeRes, (err?: unknown) => {
      nextCalledWith = err;
    });
  } finally {
    console.error = origErr2;
  }
  assert.equal(statusCalled, false);
  assert.equal(nextCalledWith, streamedErr);
});
