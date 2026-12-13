import assert from 'node:assert/strict';
import test from 'node:test';
import { isEmailDeliveryConfigured, resolveEmailFromAddress, sendOutboxEmail, sendTransactionalEmail } from './mailer.ts';

const EMAIL_INPUT = {
  to: 'recipient@example.invalid',
  subject: 'Test message',
  text: 'Test body',
};

const EMAIL_ENV_KEYS = [
  'RESEND_API_KEY',
  'EMAIL_FROM',
  'EMAIL_WEBHOOK_URL',
  'EMAIL_WEBHOOK_SECRET',
  'NODE_ENV',
  'PGDESK_AUTH_TEST_MODE',
] as const;

function setEmailEnv(overrides: Record<string, string | undefined>): () => void {
  const previous = new Map<string, string | undefined>();
  for (const key of EMAIL_ENV_KEYS) {
    previous.set(key, process.env[key]);
    const value = overrides[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function configuredEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    RESEND_API_KEY: 'test-resend-key',
    EMAIL_FROM: 'PGMantra <noreply@example.invalid>',
    EMAIL_WEBHOOK_URL: 'https://mail.example.invalid/hook',
    EMAIL_WEBHOOK_SECRET: 'test-webhook-secret',
    NODE_ENV: 'production',
    ...overrides,
  };
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('sends through Resend when it returns a valid accepted message ID', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv());
  t.after(restoreEnv);
  let requestCount = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requestCount += 1;
    return jsonResponse({ id: 're_test_message' });
  });

  assert.deepEqual(await sendTransactionalEmail(EMAIL_INPUT), { sent: true, channel: 'resend' });
  assert.equal(requestCount, 1);
});

test('outbox delivery returns the actual Resend message ID and forwards its idempotency key', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv({ EMAIL_WEBHOOK_URL: undefined }));
  t.after(restoreEnv);
  let requestHeaders: Headers | undefined;
  t.mock.method(globalThis, 'fetch', async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    requestHeaders = new Headers(init?.headers);
    return jsonResponse({ id: 're_outbox_message_123' });
  });

  assert.deepEqual(
    await sendOutboxEmail(EMAIL_INPUT, { idempotencyKey: 'rent-reminder/invoice-123' }),
    { kind: 'accepted', channel: 'resend', messageId: 're_outbox_message_123' }
  );
  assert.equal(requestHeaders?.get('Idempotency-Key'), 'rent-reminder/invoice-123');
});

test('outbox delivery reports a confirmed permanent Resend rejection', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv({ EMAIL_WEBHOOK_URL: undefined }));
  t.after(restoreEnv);
  t.mock.method(globalThis, 'fetch', async () => jsonResponse({ error: 'invalid' }, 422));

  assert.deepEqual(await sendOutboxEmail(EMAIL_INPUT), {
    kind: 'rejected',
    channel: 'resend',
    status: 422,
  });
});

test('outbox delivery reports Resend HTTP 429 as retryable when no safe fallback is configured', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv({ EMAIL_WEBHOOK_URL: undefined }));
  t.after(restoreEnv);
  t.mock.method(globalThis, 'fetch', async () => jsonResponse({ error: 'rate limited' }, 429));

  assert.deepEqual(await sendOutboxEmail(EMAIL_INPUT), {
    kind: 'retryable',
    channel: 'resend',
    status: 429,
  });
});

for (const status of [408, 409, 500, 503]) {
  test(`outbox delivery treats Resend HTTP ${status} as ambiguous without webhook fallback`, async (t) => {
    const restoreEnv = setEmailEnv(configuredEnv());
    t.after(restoreEnv);
    let requestCount = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      requestCount += 1;
      return jsonResponse({ error: 'delivery outcome unknown' }, status);
    });

    assert.deepEqual(await sendOutboxEmail(EMAIL_INPUT), {
      kind: 'ambiguous',
      channel: 'resend',
      reason: 'server',
      status,
    });
    assert.equal(requestCount, 1);
  });
}

test('outbox delivery reports Resend timeout as ambiguous without webhook fallback', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv());
  t.after(restoreEnv);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let requestCount = 0;
  t.mock.method(
    globalThis,
    'fetch',
    (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      requestCount += 1;
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        assert.ok(signal);
        signal.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true }
        );
      });
    }
  );

  const pending = sendOutboxEmail(EMAIL_INPUT);
  await Promise.resolve();
  t.mock.timers.tick(10_000);

  assert.deepEqual(await pending, {
    kind: 'ambiguous',
    channel: 'resend',
    reason: 'timeout',
  });
  assert.equal(requestCount, 1);
});

test('outbox delivery reports Resend network failure as ambiguous without webhook fallback', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv());
  t.after(restoreEnv);
  let requestCount = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requestCount += 1;
    throw new TypeError('network failure');
  });

  assert.deepEqual(await sendOutboxEmail(EMAIL_INPUT), {
    kind: 'ambiguous',
    channel: 'resend',
    reason: 'network',
  });
  assert.equal(requestCount, 1);
});

test('outbox delivery reports malformed Resend success as ambiguous without webhook fallback', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv());
  t.after(restoreEnv);
  let requestCount = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requestCount += 1;
    return new Response('not-json', { status: 200 });
  });

  assert.deepEqual(await sendOutboxEmail(EMAIL_INPUT), {
    kind: 'ambiguous',
    channel: 'resend',
    reason: 'malformed',
  });
  assert.equal(requestCount, 1);
});

test('outbox delivery treats a successful Resend response without a message ID as ambiguous', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv());
  t.after(restoreEnv);
  let requestCount = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requestCount += 1;
    return jsonResponse({ accepted: true });
  });

  assert.deepEqual(await sendOutboxEmail(EMAIL_INPUT), {
    kind: 'ambiguous',
    channel: 'resend',
    reason: 'malformed',
  });
  assert.equal(requestCount, 1);
});

test('outbox delivery reports unavailable when no provider is configured', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv({
    RESEND_API_KEY: undefined,
    EMAIL_WEBHOOK_URL: undefined,
  }));
  t.after(restoreEnv);
  let requestCount = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requestCount += 1;
    return jsonResponse({ id: 'unexpected' });
  });

  assert.deepEqual(await sendOutboxEmail(EMAIL_INPUT), { kind: 'unavailable', channel: 'none' });
  assert.equal(requestCount, 0);
});

test('local authentication test mode blocks configured email providers', async (t) => {
  const restoreEnv = setEmailEnv({
    ...configuredEnv(),
    PGDESK_AUTH_TEST_MODE: 'true',
  });
  t.after(restoreEnv);
  let requestCount = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requestCount += 1;
    return jsonResponse({ id: 'unexpected' });
  });

  assert.equal(isEmailDeliveryConfigured(), false);
  assert.deepEqual(await sendOutboxEmail(EMAIL_INPUT), { kind: 'unavailable', channel: 'none' });
  assert.deepEqual(await sendTransactionalEmail(EMAIL_INPUT), { sent: false, channel: 'console' });
  assert.equal(requestCount, 0);
});

test('outbox safe webhook fallback reports webhook channel without inventing a message ID', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv());
  t.after(restoreEnv);
  const requestedUrls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: Parameters<typeof fetch>[0]) => {
    requestedUrls.push(String(url));
    if (requestedUrls.length === 1) return jsonResponse({ error: 'invalid' }, 422);
    return new Response(null, { status: 204 });
  });

  assert.deepEqual(await sendOutboxEmail(EMAIL_INPUT), {
    kind: 'accepted',
    channel: 'webhook',
  });
  assert.deepEqual(requestedUrls, [
    'https://api.resend.com/emails',
    'https://mail.example.invalid/hook',
  ]);
});

test('does not report success for a definite Resend rejection', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv({ EMAIL_WEBHOOK_URL: undefined }));
  t.after(restoreEnv);
  t.mock.method(globalThis, 'fetch', async () => jsonResponse({ error: 'invalid' }, 422));

  assert.deepEqual(await sendTransactionalEmail(EMAIL_INPUT), { sent: false, channel: 'console' });
});

test('times out Resend requests and does not fall back to the webhook', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv());
  t.after(restoreEnv);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let requestAborted = false;
  let requestCount = 0;
  t.mock.method(
    globalThis,
    'fetch',
    (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      requestCount += 1;
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        assert.ok(signal);
        signal.addEventListener(
          'abort',
          () => {
            requestAborted = true;
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true }
        );
      });
    }
  );

  const pending = sendTransactionalEmail(EMAIL_INPUT);
  await Promise.resolve();
  t.mock.timers.tick(10_000);

  assert.deepEqual(await pending, { sent: false, channel: 'console' });
  assert.equal(requestAborted, true);
  assert.equal(requestCount, 1);
});

test('does not fall back after a Resend network failure', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv());
  t.after(restoreEnv);
  let requestCount = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requestCount += 1;
    throw new TypeError('network failure');
  });

  assert.deepEqual(await sendTransactionalEmail(EMAIL_INPUT), { sent: false, channel: 'console' });
  assert.equal(requestCount, 1);
});

test('does not fall back after an ambiguous Resend server error', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv());
  t.after(restoreEnv);
  let requestCount = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requestCount += 1;
    return jsonResponse({ error: 'temporarily unavailable' }, 500);
  });

  assert.deepEqual(await sendTransactionalEmail(EMAIL_INPUT), { sent: false, channel: 'console' });
  assert.equal(requestCount, 1);
});

test('does not fall back after a Resend HTTP 408 response', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv());
  t.after(restoreEnv);
  let requestCount = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requestCount += 1;
    return jsonResponse({ error: 'request timeout' }, 408);
  });

  assert.deepEqual(await sendTransactionalEmail(EMAIL_INPUT), { sent: false, channel: 'console' });
  assert.equal(requestCount, 1);
});

test('does not fall back after a Resend HTTP 409 response', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv());
  t.after(restoreEnv);
  let requestCount = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requestCount += 1;
    return jsonResponse({ error: 'conflict' }, 409);
  });

  assert.deepEqual(await sendTransactionalEmail(EMAIL_INPUT), { sent: false, channel: 'console' });
  assert.equal(requestCount, 1);
});

test('uses the webhook after a Resend HTTP 429 confirmed rejection', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv());
  t.after(restoreEnv);
  const requestedUrls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: Parameters<typeof fetch>[0]) => {
    requestedUrls.push(String(url));
    if (requestedUrls.length === 1) return jsonResponse({ error: 'rate limited' }, 429);
    return new Response(null, { status: 204 });
  });

  assert.deepEqual(await sendTransactionalEmail(EMAIL_INPUT), { sent: true, channel: 'webhook' });
  assert.deepEqual(requestedUrls, [
    'https://api.resend.com/emails',
    'https://mail.example.invalid/hook',
  ]);
});

test('uses the webhook after a confirmed Resend rejection', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv());
  t.after(restoreEnv);
  const requestedUrls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: Parameters<typeof fetch>[0]) => {
    requestedUrls.push(String(url));
    if (requestedUrls.length === 1) return jsonResponse({ error: 'invalid' }, 422);
    return new Response(null, { status: 204 });
  });

  assert.deepEqual(await sendTransactionalEmail(EMAIL_INPUT), { sent: true, channel: 'webhook' });
  assert.deepEqual(requestedUrls, [
    'https://api.resend.com/emails',
    'https://mail.example.invalid/hook',
  ]);
});

test('does not fall back after a malformed Resend success response', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv());
  t.after(restoreEnv);
  let requestCount = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requestCount += 1;
    return requestCount === 1
      ? new Response('not-json', { status: 200 })
      : jsonResponse({ accepted: true });
  });

  assert.deepEqual(await sendTransactionalEmail(EMAIL_INPUT), { sent: false, channel: 'console' });
  assert.deepEqual(await sendTransactionalEmail(EMAIL_INPUT), { sent: false, channel: 'console' });
  assert.equal(requestCount, 2);
});

test('returns failure without making a request when no provider is configured', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv({
    RESEND_API_KEY: undefined,
    EMAIL_WEBHOOK_URL: undefined,
  }));
  t.after(restoreEnv);
  let requestCount = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requestCount += 1;
    return jsonResponse({ id: 'unexpected' });
  });

  assert.deepEqual(await sendTransactionalEmail(EMAIL_INPUT), { sent: false, channel: 'console' });
  assert.equal(requestCount, 0);
});

test('webhook timeout returns a bounded failure and clears completed request timers', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv({ RESEND_API_KEY: undefined }));
  t.after(restoreEnv);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requestSignals: AbortSignal[] = [];
  let requestCount = 0;
  t.mock.method(
    globalThis,
    'fetch',
    (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      requestCount += 1;
      const signal = init?.signal;
      assert.ok(signal);
      requestSignals.push(signal);
      if (requestCount > 1) return Promise.resolve(new Response(null, { status: 204 }));
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true }
        );
      });
    }
  );

  const pending = sendTransactionalEmail(EMAIL_INPUT);
  await Promise.resolve();
  t.mock.timers.tick(10_000);

  assert.deepEqual(await pending, { sent: false, channel: 'console' });
  assert.equal(requestSignals[0]?.aborted, true);

  assert.deepEqual(await sendTransactionalEmail(EMAIL_INPUT), { sent: true, channel: 'webhook' });
  t.mock.timers.tick(10_000);

  assert.equal(requestSignals[1]?.aborted, false);
  assert.equal(requestCount, 2);
});

test('resolveEmailFromAddress supports RESEND_FROM_EMAIL and RESEND_FROM_NAME while preserving EMAIL_FROM precedence', () => {
  assert.equal(
    resolveEmailFromAddress({
      EMAIL_FROM: 'Custom <custom@example.invalid>',
      RESEND_FROM_EMAIL: 'ignored@example.invalid',
      RESEND_FROM_NAME: 'Ignored',
    }),
    'Custom <custom@example.invalid>'
  );
  assert.equal(
    resolveEmailFromAddress({
      RESEND_FROM_EMAIL: 'noreply@pgmantra.in',
      RESEND_FROM_NAME: 'PGMantra',
    }),
    'PGMantra <noreply@pgmantra.in>'
  );
  assert.equal(
    resolveEmailFromAddress({
      RESEND_FROM_EMAIL: 'noreply@pgmantra.in',
    }),
    'noreply@pgmantra.in'
  );
});

test('sendOutboxEmail forwards Idempotency-Key on both Resend and webhook fallback', async (t) => {
  const restoreEnv = setEmailEnv(configuredEnv());
  t.after(restoreEnv);
  const headersSeen: Array<Record<string, string>> = [];
  let attempt = 0;
  t.mock.method(globalThis, 'fetch', async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    attempt += 1;
    headersSeen.push((init?.headers ?? {}) as Record<string, string>);
    if (attempt === 1) return jsonResponse({ error: 'invalid' }, 422);
    return new Response(null, { status: 204 });
  });

  const result = await sendOutboxEmail(EMAIL_INPUT, { idempotencyKey: 'rent-reminder:99:overdue:email' });
  assert.deepEqual(result, { kind: 'accepted', channel: 'webhook' });
  assert.equal(headersSeen[0]?.['Idempotency-Key'], 'rent-reminder:99:overdue:email');
  assert.equal(headersSeen[1]?.['Idempotency-Key'], 'rent-reminder:99:overdue:email');
});
