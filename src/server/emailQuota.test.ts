import assert from 'node:assert/strict';
import test from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  assertOrgAndPlatformInviteCapacity,
  EmailDailyQuotaExceededError,
  type EmailQuotaDbExecutor,
  finalizePlatformEmailSlot,
  getEmailAndInviteQuotaStatus,
  ORG_TENANT_INVITE_DAILY_LIMIT,
  PLATFORM_EMAIL_DAILY_LIMIT,
  reservePlatformEmailSlot,
} from './emailQuota.ts';
import { sendOutboxEmail } from './mailer.ts';

const pgDialect = new PgDialect();

interface LogRow {
  id: number;
  organizationId: number | null;
  actorUserId: number | null;
  recipientHash: string;
  emailType: string;
  channel: string;
  status: 'RESERVED' | 'SENT' | 'FAILED';
  providerMessageId?: string | null;
  errorCode?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface InviteRow {
  id: number;
  organizationId: number;
  role: string;
  idempotencyKey: string | null;
  createdAt: Date;
}

function createFakeQuotaDb(seed?: { logs?: LogRow[]; invitations?: InviteRow[] }): {
  executor: EmailQuotaDbExecutor;
  logs: LogRow[];
  invitations: InviteRow[];
} {
  let nextLogId = 1;
  const logs: LogRow[] = (seed?.logs ?? []).map((r) => ({ ...r }));
  const invitations: InviteRow[] = (seed?.invitations ?? []).map((r) => ({ ...r }));

  const makeExec = (): EmailQuotaDbExecutor => ({
    select(cols?: Record<string, unknown>) {
      return {
        from(table: unknown) {
          let compiled: { sql: string; params: unknown[] } | null = null;
          const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
          const chain = {
            where(cond?: unknown) {
              if (cond) compiled = pgDialect.sqlToQuery(cond as never);
              return chain;
            },
            then(resolve: (rows: unknown[]) => void) {
              if (tableName === 'email_delivery_logs') {
                const now = new Date();
                const windowStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);
                const staleCutoff = new Date(now.getTime() - 3 * 60 * 1000);
                const active = logs.filter(
                  (r) =>
                    r.createdAt >= windowStart &&
                    (r.status === 'SENT' || (r.status === 'RESERVED' && r.createdAt >= staleCutoff))
                );
                const oldestAt = active.reduce<Date | null>(
                  (minD, r) => (!minD || r.createdAt < minD ? r.createdAt : minD),
                  null
                );
                return resolve([{ used: active.length, oldestAt }]);
              }
              if (tableName === 'invitations') {
                const now = new Date();
                const windowStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);
                const orgId = Number(compiled?.params?.[0] ?? 1);
                const active = invitations.filter(
                  (inv) =>
                    inv.organizationId === orgId &&
                    inv.role === 'TENANT' &&
                    inv.createdAt >= windowStart &&
                    inv.idempotencyKey !== 'delivery-failed'
                );
                const oldestAt = active.reduce<Date | null>(
                  (minD, r) => (!minD || r.createdAt < minD ? r.createdAt : minD),
                  null
                );
                return resolve([{ used: active.length, oldestAt }]);
              }
              void cols;
              return resolve([]);
            },
          };
          return chain;
        },
      };
    },
    insert(table: unknown) {
      return {
        values(val: Record<string, unknown>) {
          const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
          if (tableName === 'email_delivery_logs') {
            const row: LogRow = {
              id: nextLogId++,
              organizationId: (val.organizationId as number | null) ?? null,
              actorUserId: (val.actorUserId as number | null) ?? null,
              recipientHash: String(val.recipientHash ?? ''),
              emailType: String(val.emailType ?? 'OTHER'),
              channel: String(val.channel ?? 'resend'),
              status: (val.status as LogRow['status']) ?? 'RESERVED',
              createdAt: (val.createdAt as Date) ?? new Date(),
              updatedAt: (val.updatedAt as Date) ?? new Date(),
            };
            logs.push(row);
            return { returning: async () => [{ id: row.id }] };
          }
          return { returning: async () => [] };
        },
      };
    },
    update(table: unknown) {
      return {
        set(val: Record<string, unknown>) {
          return {
            where(cond?: unknown) {
              const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
              if (tableName === 'email_delivery_logs') {
                const compiled = cond ? pgDialect.sqlToQuery(cond as never) : null;
                if (compiled?.sql.includes('"email_delivery_logs"."status" =')) {
                  // Expire stale reservations
                  const cutoff = compiled.params?.[1];
                  if (cutoff instanceof Date) {
                    for (const row of logs) {
                      if (row.status === 'RESERVED' && row.createdAt < cutoff) {
                        Object.assign(row, val);
                      }
                    }
                  }
                } else if (compiled?.sql.includes('"email_delivery_logs"."id" =')) {
                  const id = Number(compiled.params?.[0]);
                  for (const row of logs) {
                    if (row.id === id) Object.assign(row, val);
                  }
                }
              }
              return Promise.resolve([]);
            },
          };
        },
      };
    },
    async execute() {
      return { rows: [] } as never;
    },
    async transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      return fn(makeExec());
    },
  } as unknown as EmailQuotaDbExecutor);

  return { executor: makeExec(), logs, invitations };
}

test('platform email quota strictly enforces 100 emails per 24 hours across all emails', async () => {
  const { executor, logs } = createFakeQuotaDb();
  const now = new Date();

  for (let i = 0; i < PLATFORM_EMAIL_DAILY_LIMIT; i += 1) {
    const slot = await reservePlatformEmailSlot({
      recipientEmail: `resident${i}@example.com`,
      emailType: 'TENANT_INVITATION',
      organizationId: (i % 3) + 1,
      database: executor,
      now,
    });
    assert.equal(slot.allowed, true);
    if (slot.allowed) {
      await finalizePlatformEmailSlot({
        reservationId: slot.reservationId,
        status: 'SENT',
        providerMessageId: `re_${i}`,
        database: executor,
        now,
      });
    }
  }

  // 101st email across ANY organization must be rejected
  const blocked = await reservePlatformEmailSlot({
    recipientEmail: 'extra@example.com',
    emailType: 'AUTH_OTP',
    organizationId: 99,
    database: executor,
    now,
  });
  assert.equal(blocked.allowed, false);
  if (!blocked.allowed) {
    assert.equal(blocked.limit, 100);
    assert.equal(blocked.used, 100);
    assert.equal(blocked.remaining, 0);
  }

  // Failed delivery frees its slot so quota isn't wasted by upstream outages
  logs[0].status = 'FAILED';
  const freedSlot = await reservePlatformEmailSlot({
    recipientEmail: 'retry@example.com',
    emailType: 'TENANT_INVITATION',
    organizationId: 1,
    database: executor,
    now,
  });
  assert.equal(freedSlot.allowed, true);
});

test('emails older than 24 hours roll off platform email and org invitation quotas', async () => {
  const now = new Date();
  const twentyFiveHoursAgo = new Date(now.getTime() - 25 * 60 * 60 * 1000);
  const oldLogs: LogRow[] = Array.from({ length: 100 }, (_, i) => ({
    id: i + 1,
    organizationId: 1,
    actorUserId: 1,
    recipientHash: `hash-${i}`,
    emailType: 'TENANT_INVITATION',
    channel: 'resend',
    status: 'SENT',
    createdAt: twentyFiveHoursAgo,
    updatedAt: twentyFiveHoursAgo,
  }));
  const oldInvites: InviteRow[] = Array.from({ length: 100 }, (_, i) => ({
    id: i + 1,
    organizationId: 1,
    role: 'TENANT',
    idempotencyKey: null,
    createdAt: twentyFiveHoursAgo,
  }));

  const { executor } = createFakeQuotaDb({ logs: oldLogs, invitations: oldInvites });
  const status = await getEmailAndInviteQuotaStatus({
    organizationId: 1,
    database: executor,
    now,
    emailDeliveryActive: true,
  });
  assert.equal(status.platformUsed24h, 0);
  assert.equal(status.platformRemaining24h, 100);
  assert.equal(status.orgUsed24h, 0);
  assert.equal(status.orgRemaining24h, 100);
  assert.equal(status.effectiveRemaining, 100);
});

test('assertOrgAndPlatformInviteCapacity rejects batches exceeding org or platform 100/24h limits', async () => {
  const now = new Date();
  const { executor } = createFakeQuotaDb({
    logs: Array.from({ length: 92 }, (_, i) => ({
      id: i + 1,
      organizationId: 2,
      actorUserId: 2,
      recipientHash: `other-${i}`,
      emailType: 'TENANT_INVITATION',
      channel: 'resend',
      status: 'SENT',
      createdAt: now,
      updatedAt: now,
    })),
    invitations: Array.from({ length: 5 }, (_, i) => ({
      id: i + 1,
      organizationId: 1,
      role: 'TENANT',
      idempotencyKey: null,
      createdAt: now,
    })),
  });

  // Org 1 has 95 org invites left, but platform only has 8 global emails left!
  const within = await assertOrgAndPlatformInviteCapacity({
    organizationId: 1,
    requestedCount: 8,
    emailDeliveryActive: true,
    database: executor,
    now,
  });
  assert.equal(within.effectiveRemaining, 8);
  assert.equal(within.orgRemaining24h, ORG_TENANT_INVITE_DAILY_LIMIT - 5);

  await assert.rejects(
    () =>
      assertOrgAndPlatformInviteCapacity({
        organizationId: 1,
        requestedCount: 9,
        emailDeliveryActive: true,
        database: executor,
        now,
      }),
    (err: unknown) => {
      assert.ok(err instanceof EmailDailyQuotaExceededError);
      assert.equal(err.status, 429);
      assert.equal(err.scope, 'PLATFORM');
      assert.equal(err.remaining, 8);
      return true;
    }
  );
});

test('sendOutboxEmail blocks outbound Resend calls before HTTP fetch once 100/24h limit is reached', async (t) => {
  const prevResend = process.env.RESEND_API_KEY;
  const prevNodeEnv = process.env.NODE_ENV;
  const prevTestMode = process.env.PGDESK_AUTH_TEST_MODE;
  process.env.RESEND_API_KEY = 're_quota_test';
  process.env.NODE_ENV = 'production';
  delete process.env.PGDESK_AUTH_TEST_MODE;
  t.after(() => {
    if (prevResend === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = prevResend;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevTestMode === undefined) delete process.env.PGDESK_AUTH_TEST_MODE;
    else process.env.PGDESK_AUTH_TEST_MODE = prevTestMode;
  });

  const now = new Date();
  const { executor } = createFakeQuotaDb({
    logs: Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      organizationId: 1,
      actorUserId: 1,
      recipientHash: `sent-${i}`,
      emailType: 'TENANT_INVITATION',
      channel: 'resend',
      status: 'SENT',
      createdAt: now,
      updatedAt: now,
    })),
  });

  let fetchCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ id: 're_unexpected' }), { status: 200 });
  });

  const res = await sendOutboxEmail(
    { to: 'student@example.com', subject: 'Invite', text: 'Join portal' },
    { emailType: 'TENANT_INVITATION', organizationId: 1, quotaDatabase: executor }
  );
  assert.equal(fetchCalls, 0);
  assert.deepEqual(res, {
    kind: 'rejected',
    channel: 'resend',
    status: 429,
    reason: 'PLATFORM_EMAIL_DAILY_LIMIT_REACHED',
  });
});
