import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import type {
  WhatsAppAccountStatusEvent,
  WhatsAppOptOutEvent,
  WhatsAppStatusUpdate,
} from './routes/whatsappWebhook.ts';
import {
  createWhatsAppWebhookRepository,
  type WhatsAppOutboxMatch,
  type WhatsAppOutboxStatusPatch,
} from './whatsappWebhookRepository.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = process.env.SQL_HOST || '127.0.0.1';
process.env.SQL_PORT = process.env.SQL_PORT || '1';
process.env.SQL_DB_NAME = process.env.SQL_DB_NAME || 'whatsapp_webhook_test_unused';
process.env.SQL_USER = process.env.SQL_USER || 'whatsapp_webhook_test_unused';
process.env.SQL_PASSWORD = process.env.SQL_PASSWORD || 'whatsapp_webhook_test_unused';

const [
  {
    createWhatsAppWebhookRouter,
    isWhatsAppOptOutText,
    verifyWhatsAppWebhookChallenge,
    verifyWhatsAppWebhookSignature,
  },
  { createWhatsAppOptOutHandler, normalizeWhatsAppPhoneCandidates },
  { sanitizeAuditMetadata },
] = await Promise.all([
  import('./routes/whatsappWebhook.ts'),
  import('./whatsappWebhookDatabaseRepository.ts'),
  import('./audit.ts'),
]);

const secret = 'local-test-app-secret';
const env = {
  WHATSAPP_APP_SECRET: secret,
  WHATSAPP_PHONE_NUMBER_ID: '123456789',
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: 'local-verify-token',
};

function makePayload(status: string, id = 'wamid.test-1') {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: '123456789' },
              statuses: [{ id, status, timestamp: '1775000000' }],
            },
          },
        ],
      },
    ],
  };
}

test('verifies the Meta challenge and raw-body HMAC signature', () => {
  const body = Buffer.from(JSON.stringify(makePayload('sent')));
  const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  assert.equal(verifyWhatsAppWebhookChallenge('subscribe', 'local-verify-token', env.WHATSAPP_WEBHOOK_VERIFY_TOKEN), true);
  assert.equal(verifyWhatsAppWebhookChallenge('subscribe', 'wrong', env.WHATSAPP_WEBHOOK_VERIFY_TOKEN), false);
  assert.equal(verifyWhatsAppWebhookSignature(body, signature, secret), true);
  assert.equal(verifyWhatsAppWebhookSignature(body, 'sha256=bad', secret), false);
});

test('ignores repeated and out-of-order status events while preserving the matched organization', async () => {
  let row: WhatsAppOutboxMatch = {
    id: 8,
    organizationId: 47,
    status: 'SENT',
    providerStatusAt: null,
    deliveredAt: null,
    readAt: null,
  };
  const updates: Array<{
    organizationId: number;
    patch: WhatsAppOutboxStatusPatch;
  }> = [];
  const repository = createWhatsAppWebhookRepository({
    findByProviderMessageId: async () => [row],
    updateMatchingRow: async (input) => {
      updates.push({ organizationId: input.organizationId, patch: input.patch });
      if (
        row.id !== input.id ||
        row.organizationId !== input.organizationId ||
        row.status !== input.currentStatus ||
        !input.allowedStatuses.includes(row.status)
      ) {
        return false;
      }
      row = {
        ...row,
        status: input.patch.status,
        providerStatusAt: input.patch.providerStatusAt,
        deliveredAt: input.patch.deliveredAt ?? row.deliveredAt,
        readAt: input.patch.readAt ?? row.readAt,
      };
      return true;
    },
  });
  const occurredAt = new Date('2026-04-01T00:00:00.000Z');

  assert.equal(
    await repository.applyStatusUpdate({
      messageId: 'wamid.test-1',
      status: 'delivered',
      occurredAt,
    }),
    'applied'
  );
  assert.equal(
    await repository.applyStatusUpdate({
      messageId: 'wamid.test-1',
      status: 'delivered',
      occurredAt,
    }),
    'ignored'
  );
  assert.equal(
    await repository.applyStatusUpdate({
      messageId: 'wamid.test-1',
      status: 'sent',
      occurredAt,
    }),
    'ignored'
  );
  assert.equal(row.status, 'DELIVERED');
  assert.equal(updates[0]?.organizationId, 47);
  assert.equal(updates[0]?.patch.deliveredAt, occurredAt);
});

test('applies SENT, DELIVERED, READ and FAILED updates monotonically', async () => {
  let row: WhatsAppOutboxMatch = {
    id: 8,
    organizationId: 47,
    status: 'UNKNOWN',
    providerStatusAt: null,
    deliveredAt: null,
    readAt: null,
  };
  const patches: WhatsAppOutboxStatusPatch[] = [];
  const repository = createWhatsAppWebhookRepository({
    findByProviderMessageId: async () => [row],
    updateMatchingRow: async (input) => {
      if (row.organizationId !== input.organizationId || row.status !== input.currentStatus) {
        return false;
      }
      patches.push(input.patch);
      row = {
        ...row,
        status: input.patch.status,
        providerStatusAt: input.patch.providerStatusAt,
        deliveredAt: input.patch.deliveredAt ?? row.deliveredAt,
        readAt: input.patch.readAt ?? row.readAt,
      };
      return true;
    },
  });
  const occurredAt = new Date('2026-04-01T00:00:00.000Z');
  const apply = (status: WhatsAppStatusUpdate['status'], secondsAfter = 0) =>
    repository.applyStatusUpdate({
      messageId: 'wamid.test-2',
      status,
      occurredAt: new Date(occurredAt.getTime() + secondsAfter * 1000),
    });

  assert.equal(await apply('sent'), 'applied');
  assert.equal(await apply('delivered', 1), 'applied');
  assert.equal(await apply('read', 2), 'applied');
  assert.equal(await apply('failed', 3), 'ignored');
  assert.equal(await apply('read', 2), 'ignored');
  assert.equal(row.status, 'READ');
  assert.deepEqual(
    patches.map((patch) => patch.status),
    ['SENT', 'DELIVERED', 'READ']
  );
  assert.equal(
    patches[2]?.deliveredAt?.getTime(),
    new Date(occurredAt.getTime() + 1000).getTime()
  );
  assert.equal(patches[2]?.readAt?.getTime(), new Date(occurredAt.getTime() + 2000).getTime());

  row = { ...row, status: 'SENT', providerStatusAt: null };
  assert.equal(await apply('failed'), 'applied');
  assert.equal(row.status, 'FAILED');
  assert.equal(patches[3]?.lastError, 'Meta reported delivery failure.');
});

test('rejects stale events and allows a later successful event to supersede an earlier failure', async () => {
  let row: WhatsAppOutboxMatch = {
    id: 8,
    organizationId: 47,
    status: 'SENT',
    providerStatusAt: new Date('2026-04-01T00:00:00.000Z'),
    deliveredAt: null,
    readAt: null,
  };
  const repository = createWhatsAppWebhookRepository({
    findByProviderMessageId: async () => [row],
    updateMatchingRow: async (input) => {
      if (
        row.organizationId !== input.organizationId ||
        row.status !== input.currentStatus ||
        row.providerStatusAt?.getTime() !== input.currentProviderStatusAt?.getTime()
      ) {
        return false;
      }
      row = {
        ...row,
        status: input.patch.status,
        providerStatusAt: input.patch.providerStatusAt,
        deliveredAt: input.patch.deliveredAt ?? row.deliveredAt,
        readAt: input.patch.readAt ?? row.readAt,
      };
      return true;
    },
  });
  const apply = (status: WhatsAppStatusUpdate['status'], at: string) =>
    repository.applyStatusUpdate({
      messageId: 'wamid.delayed',
      status,
      occurredAt: new Date(at),
    });

  assert.equal(await apply('failed', '2026-04-01T00:00:03.000Z'), 'applied');
  assert.equal(await apply('delivered', '2026-04-01T00:00:02.000Z'), 'ignored');
  assert.equal(row.status, 'FAILED');
  assert.equal(await apply('delivered', '2026-04-01T00:00:04.000Z'), 'applied');
  assert.equal(row.status, 'DELIVERED');
});

test('concurrent callbacks retry the compare-and-set so READ cannot be lost', async () => {
  let row: WhatsAppOutboxMatch = {
    id: 8,
    organizationId: 47,
    status: 'SENT',
    providerStatusAt: null,
    deliveredAt: null,
    readAt: null,
  };
  let reads = 0;
  let releaseReads!: () => void;
  const bothRead = new Promise<void>((resolve) => {
    releaseReads = resolve;
  });
  const repository = createWhatsAppWebhookRepository({
    findByProviderMessageId: async () => {
      reads += 1;
      if (reads === 2) releaseReads();
      await bothRead;
      return [{ ...row }];
    },
    updateMatchingRow: async (input) => {
      if (
        row.organizationId !== input.organizationId ||
        row.status !== input.currentStatus ||
        (row.providerStatusAt?.getTime() ?? null) !==
          (input.currentProviderStatusAt?.getTime() ?? null)
      ) {
        return false;
      }
      row = {
        ...row,
        status: input.patch.status,
        providerStatusAt: input.patch.providerStatusAt,
        deliveredAt: input.patch.deliveredAt ?? row.deliveredAt,
        readAt: input.patch.readAt ?? row.readAt,
      };
      return true;
    },
  });
  const occurredAt = new Date('2026-04-01T00:00:00.000Z');
  const results = await Promise.all([
    repository.applyStatusUpdate({
      messageId: 'wamid.concurrent',
      status: 'delivered',
      occurredAt,
    }),
    repository.applyStatusUpdate({
      messageId: 'wamid.concurrent',
      status: 'read',
      occurredAt: new Date(occurredAt.getTime() + 1000),
    }),
  ]);
  assert.ok(results.includes('applied'));
  assert.equal(row.status, 'READ');
});

test('same-second callbacks follow delivery rank rather than arrival order', async () => {
  let row: WhatsAppOutboxMatch = {
    id: 8,
    organizationId: 47,
    status: 'SENT',
    providerStatusAt: null,
    deliveredAt: null,
    readAt: null,
  };
  const repository = createWhatsAppWebhookRepository({
    findByProviderMessageId: async () => [{ ...row }],
    updateMatchingRow: async (input) => {
      if (
        row.organizationId !== input.organizationId ||
        row.status !== input.currentStatus ||
        (row.providerStatusAt?.getTime() ?? null) !==
          (input.currentProviderStatusAt?.getTime() ?? null)
      ) {
        return false;
      }
      row = {
        ...row,
        status: input.patch.status,
        providerStatusAt: input.patch.providerStatusAt,
        deliveredAt: input.patch.deliveredAt ?? row.deliveredAt,
        readAt: input.patch.readAt ?? row.readAt,
      };
      return true;
    },
  });
  const occurredAt = new Date('2026-04-01T00:00:00.000Z');
  const apply = (status: WhatsAppStatusUpdate['status']) =>
    repository.applyStatusUpdate({
      messageId: 'wamid.same-second',
      status,
      occurredAt,
    });

  assert.equal(await apply('failed'), 'applied');
  assert.equal(await apply('read'), 'applied');
  assert.equal(await apply('delivered'), 'ignored');
  assert.equal(row.status, 'READ');

  row = { ...row, status: 'SENT', providerStatusAt: null, deliveredAt: null, readAt: null };
  assert.equal(await apply('failed'), 'applied');
  assert.equal(await apply('delivered'), 'applied');
  assert.equal(row.status, 'DELIVERED');

  row = { ...row, status: 'SENT', providerStatusAt: null, deliveredAt: null, readAt: null };
  assert.equal(await apply('delivered'), 'applied');
  assert.equal(await apply('failed'), 'ignored');
  assert.equal(row.status, 'DELIVERED');
  assert.equal(await apply('sent'), 'ignored');
  assert.equal(await apply('read'), 'applied');
  assert.equal(row.status, 'READ');
});

test('does not update ambiguous provider-message matches', async () => {
  let writes = 0;
  const repository = createWhatsAppWebhookRepository({
    findByProviderMessageId: async () => [
      { id: 1, organizationId: 2, status: 'SENT', providerStatusAt: null, deliveredAt: null, readAt: null },
      { id: 3, organizationId: 4, status: 'SENT', providerStatusAt: null, deliveredAt: null, readAt: null },
    ],
    updateMatchingRow: async () => {
      writes += 1;
      return true;
    },
  });
  assert.equal(
    await repository.applyStatusUpdate({
      messageId: 'wamid.ambiguous',
      status: 'delivered',
      occurredAt: new Date(),
    }),
    'ambiguous'
  );
  assert.equal(writes, 0);
});

test('rejects invalid signatures and acknowledges a valid webhook once', async (t) => {
  const applied: WhatsAppStatusUpdate[] = [];
  const app = express();
  app.use(
    '/webhook',
    createWhatsAppWebhookRouter(
      { applyStatusUpdate: async (update) => (applied.push(update), 'applied') },
      env
    )
  );
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/webhook`;
  const rawBody = Buffer.from(JSON.stringify(makePayload('sent')));
  const validSignature = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;

  const invalid = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=bad' },
    body: rawBody,
  });
  assert.equal(invalid.status, 403);
  assert.equal(applied.length, 0);

  const previousTimezone = process.env.TZ;
  process.env.TZ = 'Pacific/Honolulu';
  try {
    const valid = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': validSignature },
      body: rawBody,
    });
    assert.equal(valid.status, 200);
    assert.equal(applied.length, 1);
    assert.equal(applied[0]?.messageId, 'wamid.test-1');
    assert.equal(applied[0]?.occurredAt.toISOString(), '2026-03-31T23:33:20.000Z');
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }

  const challenge = await fetch(
    `${url}?hub.mode=subscribe&hub.verify_token=local-verify-token&hub.challenge=challenge-value`
  );
  assert.equal(challenge.status, 200);
  assert.equal(await challenge.text(), 'challenge-value');
});

test('rejects webhook events from a different configured sender number', async (t) => {
  const app = express();
  const applied: WhatsAppStatusUpdate[] = [];
  app.use(
    '/webhook',
    createWhatsAppWebhookRouter(
      { applyStatusUpdate: async (update) => (applied.push(update), 'applied') },
      env
    )
  );
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/webhook`;
  const payload = makePayload('delivered');
  payload.entry[0]!.changes[0]!.value.metadata.phone_number_id = '999999999';
  const rawBody = Buffer.from(JSON.stringify(payload));
  const signature = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
    body: rawBody,
  });
  assert.equal(response.status, 400);
  assert.equal(applied.length, 0);
});

test('asks Meta to retry a signed callback that arrives before its provider ID is stored', async (t) => {
  const app = express();
  app.use(
    '/webhook',
    createWhatsAppWebhookRouter({ applyStatusUpdate: async () => 'not_found' }, env)
  );
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/webhook`;
  const rawBody = Buffer.from(JSON.stringify(makePayload('sent')));
  const signature = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
    body: rawBody,
  });
  assert.equal(response.status, 503);
});

test('migration adds provider status ordering and uniqueness without deleting data', async () => {
  const { readFile } = await import('node:fs/promises');
  const migration = await readFile(
    new URL('../../drizzle/0016_lonely_scream.sql', import.meta.url),
    'utf8'
  );
  assert.match(migration, /ADD COLUMN "provider_status_at" timestamp/);
  assert.match(migration, /GROUP BY "channel", "provider_message_id"/);
  assert.match(migration, /CREATE UNIQUE INDEX "notification_outbox_channel_provider_msg_unique_idx"/);
  assert.doesNotMatch(migration, /\b(DROP|DELETE|TRUNCATE)\b/i);
  const timezoneMigration = await readFile(
    new URL('../../drizzle/0017_fancy_queen_noir.sql', import.meta.url),
    'utf8'
  );
  assert.match(
    timezoneMigration,
    /IF EXISTS \([\s\S]*WHERE "provider_status_at" IS NOT NULL[\s\S]*\) THEN[\s\S]*RAISE EXCEPTION 'Cannot safely convert notification_outbox\.provider_status_at/
  );
  assert.ok(
    timezoneMigration.indexOf('RAISE EXCEPTION') <
      timezoneMigration.indexOf('ALTER COLUMN "provider_status_at"')
  );
  assert.match(timezoneMigration, /timestamp with time zone/);
  assert.match(timezoneMigration, /AT TIME ZONE 'UTC'/);
});

test('inbound messages without statuses return 200, handle STOP/UNSUBSCRIBE opt-outs, and ignore normal messages', async (t) => {
  const optOuts: WhatsAppOptOutEvent[] = [];
  const app = express();
  app.use(
    '/webhook',
    createWhatsAppWebhookRouter(
      {
        applyStatusUpdate: async () => 'applied',
        applyOptOut: async (event) => {
          optOuts.push(event);
          return { updatedCount: 1 };
        },
      },
      env
    )
  );
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/webhook`;

  const sendSigned = async (payload: unknown) => {
    const rawBody = Buffer.from(JSON.stringify(payload));
    const signature = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
    return fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
      body: rawBody,
    });
  };

  assert.equal(isWhatsAppOptOutText(' stop! '), 'STOP');
  assert.equal(isWhatsAppOptOutText('Unsubscribe.'), 'UNSUBSCRIBE');
  assert.equal(isWhatsAppOptOutText('opt   out'), 'OPT OUT');
  assert.equal(isWhatsAppOptOutText('Paid rent'), null);

  // 1. Normal text reply without statuses -> 200 and no opt-out
  const normalReply = await sendSigned({
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: '123456789' },
              messages: [
                {
                  id: 'wamid.in-1',
                  from: '919876543210',
                  timestamp: '1775000000',
                  type: 'text',
                  text: { body: 'Paid' },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  assert.equal(normalReply.status, 200);
  assert.equal(optOuts.length, 0);

  // 2. STOP text and interactive button OPT OUT without statuses -> 200 and recorded opt-outs
  const optOutReply = await sendSigned({
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: '123456789' },
              messages: [
                {
                  id: 'wamid.in-2',
                  from: '919876543210',
                  timestamp: '1775000010',
                  type: 'text',
                  text: { body: 'stop!' },
                },
                {
                  id: 'wamid.in-3',
                  from: '919876500000',
                  timestamp: '1775000020',
                  type: 'interactive',
                  interactive: { button_reply: { id: 'opt_out_btn', title: 'Opt Out' } },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  assert.equal(optOutReply.status, 200);
  assert.equal(optOuts.length, 2);
  assert.equal(optOuts[0]?.keyword, 'STOP');
  assert.equal(optOuts[0]?.from, '919876543210');
  assert.equal(optOuts[1]?.keyword, 'OPT OUT');

  // 3. Malformed non-array statuses still returns 400
  const malformedStatuses = await sendSigned({
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: '123456789' },
              statuses: 'invalid',
            },
          },
        ],
      },
    ],
  });
  assert.equal(malformedStatuses.status, 400);
});

test('applies opt-out events before returning 503 when a status update in the same batch requires retry', async (t) => {
  const optOuts: WhatsAppOptOutEvent[] = [];
  const app = express();
  app.use(
    '/webhook',
    createWhatsAppWebhookRouter(
      {
        applyStatusUpdate: async () => 'retry',
        applyOptOut: async (event) => {
          optOuts.push(event);
          return { updatedCount: 1 };
        },
      },
      env
    )
  );
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const rawBody = Buffer.from(
    JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: '123456789' },
                statuses: [
                  {
                    id: 'wamid.retry-1',
                    status: 'sent',
                    timestamp: '1775000030',
                  },
                ],
                messages: [
                  {
                    id: 'wamid.in-retry-stop',
                    from: '919876543210',
                    timestamp: '1775000031',
                    type: 'text',
                    text: { body: 'STOP' },
                  },
                ],
              },
            },
          ],
        },
      ],
    })
  );
  const signature = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const res = await fetch(`http://127.0.0.1:${address.port}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
    body: rawBody,
  });
  assert.equal(res.status, 503);
  assert.equal(optOuts.length, 1);
  assert.equal(optOuts[0]?.keyword, 'STOP');
});

test('createWhatsAppOptOutHandler disables WhatsApp consent only, preserves email consent, and logs sanitized audit', async () => {
  assert.deepEqual(normalizeWhatsAppPhoneCandidates('+91 98765-43210'), [
    '9876543210',
    '919876543210',
    '+919876543210',
    '09876543210',
  ]);

  const tenants = [
    {
      id: 11,
      organizationId: 7,
      phone: '9876543210',
      deletedAt: null,
      emailNotificationConsent: true,
      whatsappNotificationConsent: true,
      whatsappNotificationConsentAt: new Date('2026-01-01T00:00:00.000Z'),
      whatsappNotificationOptOutAt: null as Date | null,
    },
    {
      id: 12,
      organizationId: 7,
      phone: '9876543210',
      deletedAt: new Date('2026-02-01T00:00:00.000Z'), // deleted tenant must stay untouched
      emailNotificationConsent: true,
      whatsappNotificationConsent: true,
      whatsappNotificationConsentAt: new Date('2026-01-01T00:00:00.000Z'),
      whatsappNotificationOptOutAt: null as Date | null,
    },
  ];
  const audits: Array<{ action: string; metadata: Record<string, unknown> }> = [];

  const fakeDb = {
    async transaction<T>(fn: (tx: never) => Promise<T>): Promise<T> {
      const tx = {
        select() {
          return {
            from() {
              const chain = {
                where() {
                  return chain;
                },
                then(resolve: (rows: unknown[]) => void) {
                  resolve(tenants.filter((t) => t.deletedAt === null));
                },
              };
              return chain;
            },
          };
        },
        update() {
          return {
            set(patch: Record<string, unknown>) {
              return {
                where() {
                  for (const t of tenants) {
                    if (t.deletedAt === null) {
                      Object.assign(t, patch);
                    }
                  }
                  return Promise.resolve([]);
                },
              };
            },
          };
        },
      };
      return fn(tx as never);
    },
  };

  const handler = createWhatsAppOptOutHandler({
    database: fakeDb as never,
    auditWriter: async (_tx, params) => {
      const clean = sanitizeAuditMetadata(params.metadata, { action: params.action });
      audits.push({ action: params.action, metadata: clean });
    },
  });

  const optOutTime = new Date('2026-04-02T10:00:00.000Z');
  const res = await handler({
    messageId: 'wamid.stop-1',
    from: '919876543210',
    keyword: 'STOP',
    occurredAt: optOutTime,
  });

  assert.equal(res.updatedCount, 1);
  assert.equal(tenants[0]!.whatsappNotificationConsent, false);
  assert.equal(tenants[0]!.whatsappNotificationOptOutAt?.toISOString(), optOutTime.toISOString());
  assert.equal(tenants[0]!.emailNotificationConsent, true);
  assert.equal(tenants[1]!.whatsappNotificationConsent, true);
  assert.equal(audits.length, 1);
  assert.equal(audits[0]!.action, 'WHATSAPP_OPT_OUT_RECEIVED');
  assert.deepEqual(audits[0]!.metadata, {
    keyword: 'STOP',
    matchedTenantCount: 1,
    channel: 'WHATSAPP',
  });
  assert.doesNotMatch(JSON.stringify(audits[0]), /9876543210/);
});

test('multi-tenant webhook routes phone_number_id to matching organization, records error codes, scopes opt-outs, and processes quality/account events', async (t) => {
  const statusUpdates: WhatsAppStatusUpdate[] = [];
  const optOuts: WhatsAppOptOutEvent[] = [];
  const accountEvents: WhatsAppAccountStatusEvent[] = [];
  const multiEnv = {
    META_APP_SECRET: secret,
    META_WEBHOOK_VERIFY_TOKEN: 'meta-verify-tok',
  };

  const app = express();
  app.use(
    '/webhook',
    createWhatsAppWebhookRouter(
      {
        resolveOrganizationByPhoneNumberId: async (phoneId) =>
          phoneId === '555000111' ? { organizationId: 42, phoneNumberId: phoneId } : null,
        applyStatusUpdate: async (update) => {
          statusUpdates.push(update);
          return 'applied';
        },
        applyOptOut: async (opt) => {
          optOuts.push(opt);
          return { updatedCount: 1 };
        },
        applyAccountEvent: async (evt) => {
          accountEvents.push(evt);
        },
      },
      multiEnv
    )
  );
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');

  const rawBody = Buffer.from(
    JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: '111222333',
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: '555000111' },
                statuses: [
                  {
                    id: 'wamid.fail-1',
                    status: 'failed',
                    timestamp: '1775000040',
                    errors: [{ code: 131042, message: 'Business eligibility payment issue' }],
                  },
                ],
                messages: [
                  {
                    id: 'wamid.in-mt-1',
                    from: '919876543210',
                    timestamp: '1775000041',
                    type: 'text',
                    text: { body: 'STOP' },
                  },
                ],
              },
            },
            {
              field: 'phone_number_quality_update',
              value: { display_phone_number: '+91 98480 12345', current_limit: 'YELLOW' },
            },
            {
              field: 'account_update',
              value: { event: 'DISABLED_UPDATE' },
            },
          ],
        },
      ],
    })
  );
  const sig = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const res = await fetch(`http://127.0.0.1:${address.port}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig },
    body: rawBody,
  });
  assert.equal(res.status, 200);
  assert.equal(statusUpdates.length, 1);
  assert.equal(statusUpdates[0]?.organizationId, 42);
  assert.equal(statusUpdates[0]?.errorCode, '131042');
  assert.equal(optOuts[0]?.organizationId, 42);
  assert.equal(accountEvents.length, 2);
  assert.equal(accountEvents[0]?.qualityRating, 'YELLOW');
  assert.equal(accountEvents[1]?.status, 'RESTRICTED');
});

test('webhook enforces org isolation, ignores duplicate delivered callbacks, and transitions failed delivery without charging delivered', async () => {
  const rows: WhatsAppOutboxMatch[] = [
    {
      id: 101,
      organizationId: 10,
      status: 'SENT',
      providerStatusAt: null,
      deliveredAt: null,
      readAt: null,
    },
    {
      id: 102,
      organizationId: 20,
      status: 'SENT',
      providerStatusAt: null,
      deliveredAt: null,
      readAt: null,
    },
  ];
  const billingSettlements: Array<{ id: number; organizationId: number; status: string }> = [];

  const repository = createWhatsAppWebhookRepository({
    findByProviderMessageId: async (messageId, orgId) => {
      if (messageId === 'wamid.org10-due') {
        return rows.filter((r) => r.id === 101 && (orgId === undefined || r.organizationId === orgId));
      }
      if (messageId === 'wamid.org20-fail') {
        return rows.filter((r) => r.id === 102 && (orgId === undefined || r.organizationId === orgId));
      }
      return [];
    },
    updateMatchingRow: async (input) => {
      const target = rows.find(
        (r) =>
          r.id === input.id &&
          r.organizationId === input.organizationId &&
          r.status === input.currentStatus &&
          input.allowedStatuses.includes(r.status)
      );
      if (!target) return false;
      target.status = input.patch.status;
      target.providerStatusAt = input.patch.providerStatusAt;
      target.deliveredAt = input.patch.deliveredAt ?? target.deliveredAt;
      target.readAt = input.patch.readAt ?? target.readAt;
      billingSettlements.push({
        id: target.id,
        organizationId: target.organizationId,
        status: target.status,
      });
      return true;
    },
  });

  // Wrong organization cannot touch org 10 row
  assert.equal(
    await repository.applyStatusUpdate({
      organizationId: 99,
      messageId: 'wamid.org10-due',
      status: 'delivered',
      occurredAt: new Date('2026-04-02T00:00:00Z'),
    }),
    'not_found'
  );
  assert.equal(billingSettlements.length, 0);

  // First delivered settles org 10 once; duplicate delivered replay with same timestamp is ignored with no second settlement
  const deliveredAt = new Date('2026-04-02T00:00:01Z');
  assert.equal(
    await repository.applyStatusUpdate({
      organizationId: 10,
      messageId: 'wamid.org10-due',
      status: 'delivered',
      occurredAt: deliveredAt,
    }),
    'applied'
  );
  assert.equal(
    await repository.applyStatusUpdate({
      organizationId: 10,
      messageId: 'wamid.org10-due',
      status: 'delivered',
      occurredAt: deliveredAt,
    }),
    'ignored'
  );
  assert.deepEqual(billingSettlements, [{ id: 101, organizationId: 10, status: 'DELIVERED' }]);

  // Subsequent READ transition preserves initial deliveredAt
  assert.equal(
    await repository.applyStatusUpdate({
      organizationId: 10,
      messageId: 'wamid.org10-due',
      status: 'read',
      occurredAt: new Date('2026-04-02T00:00:05Z'),
    }),
    'applied'
  );
  assert.equal(rows[0]?.status, 'READ');
  assert.equal(rows[0]?.deliveredAt?.toISOString(), deliveredAt.toISOString());

  // Failed delivery settles as FAILED without ever being marked DELIVERED
  assert.equal(
    await repository.applyStatusUpdate({
      organizationId: 20,
      messageId: 'wamid.org20-fail',
      status: 'failed',
      occurredAt: new Date('2026-04-02T00:00:03Z'),
      errorCode: '131042',
    }),
    'applied'
  );
  assert.equal(rows[1]?.status, 'FAILED');
  assert.equal(rows[1]?.deliveredAt, null);
});
