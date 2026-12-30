import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import { PgDialect } from 'drizzle-orm/pg-core';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext, type AuthContextValue } from '../context/AuthContext.tsx';
import { LanguageProvider } from '../context/LanguageContext.tsx';
import { ToastProvider } from '../context/ToastContext.tsx';
import { LogbookActivityPage } from '../pages/dashboard/LogbookActivityPage.tsx';
import { getVisibleMoreMenuItems, MORE_MENU_ITEMS } from '../components/layout/DashboardLayout.tsx';
import type { AuthRequest, AuthUser } from '../middleware/auth.ts';
import { resolveIstDateWindow, resolveLogbookEntityUrl } from './logbookActivity.ts';
import { getTenantsWithExistingBillingCoverage } from './billingEnginePolicy.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_PORT = '1';
process.env.SQL_DB_NAME = 'logbook_activity_test_unused';
process.env.SQL_USER = 'logbook_activity_test_unused';
process.env.SQL_PASSWORD = 'logbook_activity_test_unused';

const [
  {
    formatAuditEventDescription,
    recordAuditTx,
    redactAuditLogForRead,
    resolveAuditModuleAndCategory,
  },
  { createLogbookRouter },
  { createRecordPaymentHandler },
  { createAdmitTenantHandler, createUpdateTenantHandler },
  { createRoomAndBedMutationHandlers },
] = await Promise.all([
  import('./audit.ts'),
  import('./routes/logbook.ts'),
  import('./routes/billing.ts'),
  import('./routes/tenants.ts'),
  import('./routes/properties.ts'),
]);

const pgDialect = new PgDialect();

function startServer(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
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

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 1,
    organizationId: 10,
    email: 'owner@example.com',
    phone: '9876543210',
    name: 'Hostel Owner',
    role: 'OWNER',
    tokenVersion: 1,
    assignedPropertyIds: [],
    organizationPropertyIds: [1, 2],
    ...overrides,
  };
}

// ---------- 1. Unit Tests: Structure, Descriptions, Timezones, Entity Links & Nav ----------

test('resolveAuditModuleAndCategory, formatAuditEventDescription, and redactAuditLogForRead handle all operational modules without leaking PII', () => {
  assert.deepEqual(resolveAuditModuleAndCategory('TENANT_UPDATED', 'TENANT'), {
    module: 'STUDENT',
    eventCategory: 'UPDATE',
  });
  assert.deepEqual(resolveAuditModuleAndCategory('ROOM_CREATED', 'ROOM'), {
    module: 'ROOM',
    eventCategory: 'CREATE',
  });
  assert.deepEqual(resolveAuditModuleAndCategory('PAYMENT_RECORDED', 'PAYMENT'), {
    module: 'PAYMENT',
    eventCategory: 'FINANCIAL',
  });
  assert.deepEqual(resolveAuditModuleAndCategory('COMPLAINT_RESOLVED', 'COMPLAINT'), {
    module: 'COMPLAINT',
    eventCategory: 'STATUS_CHANGE',
  });
  assert.deepEqual(resolveAuditModuleAndCategory('LOGBOOK_ENTRY_CREATED', 'LOGBOOK_ENTRY'), {
    module: 'LOGBOOK',
    eventCategory: 'MANUAL_NOTE',
  });
  assert.deepEqual(resolveAuditModuleAndCategory('PASSWORD_CHANGED', 'USER'), {
    module: 'SECURITY',
    eventCategory: 'SECURITY',
  });

  const desc = formatAuditEventDescription({
    action: 'PAYMENT_RECORDED',
    actorName: 'Rahul Sharma',
    entityType: 'PAYMENT',
    entityId: 55,
    metadata: { invoiceId: 42, amount: 5000, method: 'UPI', isPartialPayment: false },
  });
  assert.equal(desc, 'Rahul Sharma recorded UPI payment of ₹5,000 for Invoice #42.');

  const redacted = redactAuditLogForRead({
    id: 901,
    action: 'TENANT_UPDATED',
    entityType: 'TENANT',
    entityId: '14',
    actorName: 'Manager Kiran',
    propertyId: 2,
    description: 'Manager Kiran updated student #14 (phone 9876543210, email kiran@test.com)',
    previousValue: { monthlyRent: 5500, phone: '9876543210', email: 'old@test.com' },
    newValue: { monthlyRent: 6000, upiId: 'leak@okicici' },
    metadata: { propertyId: 2, changedFields: ['monthlyRent'], phone: '9876543210' },
  });

  assert.equal(redacted.module, 'STUDENT');
  assert.equal(redacted.eventCategory, 'UPDATE');
  assert.doesNotMatch(redacted.description, /9876543210|kiran@test\.com/);
  assert.match(redacted.description, /\[REDACTED_PHONE\]/);
  assert.match(redacted.description, /\[REDACTED_EMAIL\]/);
  assert.deepEqual(redacted.previousValue, { monthlyRent: 5500 });
  assert.deepEqual(redacted.newValue, { monthlyRent: 6000 });
  assert.deepEqual(redacted.metadata, { propertyId: 2, changedFields: ['monthlyRent'] });
});

test('resolveIstDateWindow and resolveLogbookEntityUrl compute IST calendar windows and deep links accurately', () => {
  // 2026-12-30T19:00:00Z = 2026-12-31T00:30:00+05:30 (already Dec 31 in IST!)
  const nowUtc = new Date('2026-12-30T19:00:00.000Z');
  const todayWin = resolveIstDateWindow({ preset: 'TODAY', now: nowUtc });
  assert.equal(todayWin.ok, true);
  if (todayWin.ok) {
    assert.equal(todayWin.startYmd, '2026-12-31');
    assert.equal(todayWin.endYmd, '2026-12-31');
    assert.equal(todayWin.startUtc?.toISOString(), '2026-12-30T18:30:00.000Z');
    assert.equal(todayWin.endExclusiveUtc?.toISOString(), '2026-12-31T18:30:00.000Z');
  }

  const badRange = resolveIstDateWindow({ preset: 'CUSTOM', fromDate: '2026-12-20', toDate: '2026-12-10' });
  assert.equal(badRange.ok, false);

  assert.equal(
    resolveLogbookEntityUrl({ action: 'TENANT_UPDATED', entityType: 'TENANT', entityId: 12 }),
    '/dashboard/tenants/12'
  );
  assert.equal(
    resolveLogbookEntityUrl({ action: 'COMPLAINT_RESOLVED', entityType: 'COMPLAINT', entityId: 8 }),
    '/dashboard/complaints?id=8'
  );
  assert.equal(
    resolveLogbookEntityUrl({ action: 'ROOM_UPDATED', entityType: 'ROOM', entityId: 3, propertyId: 5 }),
    '/dashboard/properties?propertyId=5&tab=rooms'
  );
});

test('Dashboard navigation exposes Activity Logbook (/dashboard/logbook) to both OWNER and MANAGER', () => {
  assert.ok(MORE_MENU_ITEMS.some((m) => m.id === 'logbook' && m.to === '/dashboard/logbook'));
  assert.ok(getVisibleMoreMenuItems('OWNER').some((m) => m.id === 'logbook'));
  assert.ok(getVisibleMoreMenuItems('MANAGER').some((m) => m.id === 'logbook'));
});

test('recordAuditTx invokes onConflictDoNothing when idempotencyKey is set on conflict-capable insert builders', async () => {
  let conflictDoNothingCalled = 0;
  let capturedValues: Record<string, unknown> | null = null;

  const mockTx = {
    insert() {
      return {
        values(vals: Record<string, unknown>) {
          capturedValues = vals;
          const p = Promise.resolve([{ id: 1 }]);
          return Object.assign(p, {
            onConflictDoNothing() {
              conflictDoNothingCalled += 1;
              return Promise.resolve([]);
            },
          });
        },
      };
    },
  };

  await recordAuditTx(mockTx as never, {
    organizationId: 10,
    propertyId: 1,
    actorUserId: 2,
    actorName: 'Owner',
    actorRole: 'OWNER',
    action: 'BED_STATUS_UPDATED',
    entityType: 'BED',
    entityId: 9,
    idempotencyKey: 'bed-upd-1234',
    metadata: { propertyId: 1, previousStatus: 'VACANT', newStatus: 'MAINTENANCE' },
  });

  assert.equal(conflictDoNothingCalled, 1);
  assert.equal(capturedValues?.['propertyId'], 1);
  assert.equal(capturedValues?.['module'], 'ROOM');
  assert.equal(capturedValues?.['idempotencyKey'], 'bed-upd-1234');
});

// ---------- 2. Logbook DB / API / Permission / Failure Safety Tests ----------

interface DbState {
  organizations: Array<Record<string, unknown>>;
  properties: Array<Record<string, unknown>>;
  users: Array<Record<string, unknown>>;
  tenants: Array<Record<string, unknown>>;
  rooms: Array<Record<string, unknown>>;
  beds: Array<Record<string, unknown>>;
  invoices: Array<Record<string, unknown>>;
  payments: Array<Record<string, unknown>>;
  auditLogs: Array<Record<string, unknown>>;
  dailyLogbookEntries: Array<Record<string, unknown>>;
  [k: string]: Array<Record<string, unknown>>;
}

function createLogbookDb(initial: Partial<DbState>) {
  const state: DbState = {
    organizations: (initial.organizations ?? []).map((r) => ({ ...r })),
    properties: (initial.properties ?? []).map((r) => ({ ...r })),
    users: (initial.users ?? []).map((r) => ({ ...r })),
    tenants: (initial.tenants ?? []).map((r) => ({ ...r })),
    rooms: (initial.rooms ?? []).map((r) => ({ ...r })),
    beds: (initial.beds ?? []).map((r) => ({ ...r })),
    invoices: (initial.invoices ?? []).map((r) => ({ ...r })),
    payments: (initial.payments ?? []).map((r) => ({ ...r })),
    auditLogs: (initial.auditLogs ?? []).map((r) => ({ ...r })),
    dailyLogbookEntries: (initial.dailyLogbookEntries ?? []).map((r) => ({ ...r })),
  };
  let nextId = 800;

  function tableKey(table: unknown): keyof DbState {
    const raw = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
    if (raw === 'audit_logs') return 'auditLogs';
    if (raw === 'daily_logbook_entries') return 'dailyLogbookEntries';
    return raw as keyof DbState;
  }

  function filterRows(rows: Array<Record<string, unknown>>, cond: unknown): Array<Record<string, unknown>> {
    if (!cond) return rows;
    const compiled = pgDialect.sqlToQuery(cond as never);
    const sqlText = compiled.sql;
    const params = compiled.params;

    return rows.filter((row) => {
      const checkEq = (pat: RegExp, prop: string) => {
        const m = pat.exec(sqlText);
        if (!m) return true;
        return row[prop] === params[Number(m[1]) - 1];
      };
      if (!checkEq(/"organization_id"\s*=\s*\$(\d+)/, 'organizationId')) return false;
      if (!checkEq(/"property_id"\s*=\s*\$(\d+)/, 'propertyId')) return false;
      if (!checkEq(/(?:"[a-z_]+"\.)?"id"\s*=\s*\$(\d+)/, 'id')) return false;
      const neIdMatch = /(?:"[a-z_]+"\.)?"id"\s*(?:<>|!=)\s*\$(\d+)/.exec(sqlText);
      if (neIdMatch && row.id === params[Number(neIdMatch[1]) - 1]) return false;
      if (!checkEq(/"bed_id"\s*=\s*\$(\d+)/, 'bedId')) return false;
      if (!checkEq(/"room_id"\s*=\s*\$(\d+)/, 'roomId')) return false;
      if (!checkEq(/"invoice_id"\s*=\s*\$(\d+)/, 'invoiceId')) return false;
      if (!checkEq(/"tenant_id"\s*=\s*\$(\d+)/, 'tenantId')) return false;
      if (!checkEq(/"module"\s*=\s*\$(\d+)/, 'module')) return false;
      if (!checkEq(/"event_category"\s*=\s*\$(\d+)/, 'eventCategory')) return false;
      if (!checkEq(/"actor_user_id"\s*=\s*\$(\d+)/, 'actorUserId')) return false;
      if (!checkEq(/"entry_status"\s*=\s*\$(\d+)/, 'entryStatus')) return false;
      if (!checkEq(/"shift"\s*=\s*\$(\d+)/, 'shift')) return false;
      if (!checkEq(/"category"\s*=\s*\$(\d+)/, 'category')) return false;
      if (!checkEq(/"idempotency_key"\s*=\s*\$(\d+)/, 'idempotencyKey')) return false;
      if (/"deleted_at"\s+is\s+null/i.test(sqlText) && row.deletedAt != null) return false;
      if (/"actor_user_id"\s+is\s+null/i.test(sqlText) && row.actorUserId != null) return false;
      const jsonIdemp = /->>'idempotencyKey'\s*=\s*\$(\d+)/i.exec(sqlText);
      if (jsonIdemp) {
        const meta = row.metadata as Record<string, unknown> | undefined;
        if (meta?.idempotencyKey !== params[Number(jsonIdemp[1]) - 1]) return false;
      }

      // Date comparisons
      const gteCreated = /"created_at"\s*>=\s*\$(\d+)/i.exec(sqlText);
      if (gteCreated && new Date(String(row.createdAt)).getTime() < new Date(String(params[Number(gteCreated[1]) - 1])).getTime()) {
        return false;
      }
      const ltCreated = /"created_at"\s*<\s*\$(\d+)/i.exec(sqlText);
      if (ltCreated && new Date(String(row.createdAt)).getTime() >= new Date(String(params[Number(ltCreated[1]) - 1])).getTime()) {
        return false;
      }

      // inArray checks
      const inProperty = /"property_id"\s+in\s*\(([^)]+)\)/i.exec(sqlText);
      if (inProperty) {
        const vals = Array.from(inProperty[1].matchAll(/\$(\d+)/g)).map((m) => params[Number(m[1]) - 1]);
        if (vals.length > 0 && !vals.includes(row.propertyId)) return false;
      }
      const inRole = /"role"\s+in\s*\(([^)]+)\)/i.exec(sqlText);
      if (inRole) {
        const vals = Array.from(inRole[1].matchAll(/\$(\d+)/g)).map((m) => params[Number(m[1]) - 1]);
        if (vals.length > 0 && !vals.includes(row.role)) return false;
      }
      const inStatus = /"status"\s+in\s*\(([^)]+)\)/i.exec(sqlText);
      if (inStatus) {
        const vals = Array.from(inStatus[1].matchAll(/\$(\d+)/g)).map((m) => params[Number(m[1]) - 1]);
        if (vals.length > 0 && !vals.includes(row.status)) return false;
      }

      // ILIKE OR search
      if (/\bilike\b/i.test(sqlText)) {
        const ilikeParamMatch = /\bilike\s+\$(\d+)/i.exec(sqlText);
        if (ilikeParamMatch) {
          const needle = String(params[Number(ilikeParamMatch[1]) - 1] ?? '')
            .replace(/^%|%$/g, '')
            .toLowerCase();
          const haystack = `${row.description ?? ''} ${row.action ?? ''} ${row.actorName ?? ''} ${row.entityType ?? ''} ${row.entityId ?? ''} ${row.summary ?? ''} ${row.details ?? ''}`.toLowerCase();
          if (needle && !haystack.includes(needle)) return false;
        }
      }

      return true;
    });
  }

  function makeExecutor(targetState: DbState) {
    return {
      async execute() {
        return { rows: [] };
      },
      select(cols?: Record<string, unknown>) {
        return {
          from(table: unknown) {
            const key = tableKey(table);
            let whereCond: unknown = undefined;
            let limitNum: number | null = null;
            let offsetNum = 0;
            let hasOrder = false;
            const chain = {
              where(cond?: unknown) {
                whereCond = cond;
                return chain;
              },
              orderBy() {
                hasOrder = true;
                return chain;
              },
              for() {
                return chain;
              },
              limit(n: number) {
                limitNum = n;
                return chain;
              },
              offset(n: number) {
                offsetNum = n;
                return chain;
              },
              then(onFulfilled: (v: unknown) => unknown, onRejected?: (r: unknown) => unknown) {
                let matched = filterRows(targetState[key] ?? [], whereCond);
                if (hasOrder) {
                  matched = [...matched].sort(
                    (a, b) =>
                      new Date(String(b.createdAt ?? 0)).getTime() - new Date(String(a.createdAt ?? 0)).getTime() ||
                      Number(b.id ?? 0) - Number(a.id ?? 0)
                  );
                }
                const out =
                  cols && Object.keys(cols).includes('total')
                    ? [{ total: matched.length }]
                    : matched.slice(offsetNum, limitNum != null ? offsetNum + limitNum : undefined).map((r) => ({ ...r }));
                return Promise.resolve(out).then(onFulfilled, onRejected);
              },
            };
            return chain;
          },
        };
      },
      insert(table: unknown) {
        const key = tableKey(table);
        return {
          values(vals: Record<string, unknown> | Array<Record<string, unknown>>) {
            const rows: Array<Record<string, unknown>> = (Array.isArray(vals) ? vals : [vals]).map((v) => ({
              id: (v.id as number | undefined) ?? ++nextId,
              createdAt: v.createdAt ?? new Date(),
              updatedAt: v.updatedAt ?? new Date(),
              ...(key === 'dailyLogbookEntries' ? { entryStatus: 'ACTIVE' } : {}),
              ...v,
            }));
            const commitInsert = () => {
              targetState[key] = targetState[key] ?? [];
              targetState[key].push(...rows);
              return rows;
            };
            let committed = false;
            const ensureCommitted = () => {
              if (!committed) {
                committed = true;
                return commitInsert();
              }
              return rows;
            };
            const p = Promise.resolve().then(() => ensureCommitted());
            return Object.assign(p, {
              onConflictDoNothing() {
                if (key === 'auditLogs') {
                  const first = rows[0];
                  if (
                    first?.idempotencyKey &&
                    (targetState[key] ?? []).some(
                      (existing) =>
                        existing.organizationId === first.organizationId &&
                        existing.idempotencyKey === first.idempotencyKey
                    )
                  ) {
                    committed = true;
                    return Promise.resolve([]);
                  }
                }
                return Promise.resolve(ensureCommitted());
              },
              returning: async () => ensureCommitted(),
            });
          },
        };
      },
      update(table: unknown) {
        const key = tableKey(table);
        return {
          set(patch: Record<string, unknown>) {
            return {
              where(cond?: unknown) {
                const matched = filterRows(targetState[key] ?? [], cond);
                for (const row of matched) {
                  for (const [col, val] of Object.entries(patch)) {
                    if (col === 'invoiceSeq' && val && typeof val === 'object' && 'queryChunks' in val) {
                      row.invoiceSeq = Number(row.invoiceSeq ?? 0) + 1;
                    } else {
                      row[col] = val;
                    }
                  }
                }
                const p = Promise.resolve(matched.map((r) => ({ ...r })));
                return Object.assign(p, {
                  returning: async () => matched.map((r) => ({ ...r })),
                });
              },
            };
          },
        };
      },
    };
  }

  const root = makeExecutor(state);
  const dbMock = {
    ...root,
    async transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      const snapshot: DbState = JSON.parse(JSON.stringify(state));
      // Restore Date objects in snapshot
      for (const arr of Object.values(snapshot)) {
        for (const r of arr) {
          if (typeof r.createdAt === 'string') r.createdAt = new Date(r.createdAt);
          if (typeof r.updatedAt === 'string') r.updatedAt = new Date(r.updatedAt);
        }
      }
      const txExec = makeExecutor(snapshot);
      const res = await fn(txExec);
      Object.assign(state, snapshot);
      return res;
    },
  };

  return { db: dbMock as never, state };
}

test('Logbook API enforces OWNER/MANAGER role and property isolation, supports multi-filter search & pagination, and keeps shift notes immutable with explicit voiding', async () => {
  const { db, state } = createLogbookDb({
    properties: [
      { id: 1, organizationId: 10, name: 'Vignan Boys Hostel', recordStatus: 'ACTIVE', deletedAt: null },
      { id: 2, organizationId: 10, name: 'Guntur Girls Hostel', recordStatus: 'ACTIVE', deletedAt: null },
    ],
    users: [
      { id: 1, organizationId: 10, name: 'Owner Chaitanya', role: 'OWNER' },
      { id: 2, organizationId: 10, name: 'Manager Kiran', role: 'MANAGER' },
    ],
    auditLogs: [
      {
        id: 1,
        organizationId: 10,
        propertyId: 1,
        actorUserId: 1,
        actorName: 'Owner Chaitanya',
        actorRole: 'OWNER',
        action: 'PAYMENT_RECORDED',
        module: 'PAYMENT',
        eventCategory: 'FINANCIAL',
        entityType: 'PAYMENT',
        entityId: '101',
        description: 'Owner Chaitanya recorded UPI payment of ₹6,000 for Invoice #12.',
        metadata: { propertyId: 1, invoiceId: 12, amount: 6000, method: 'UPI' },
        createdAt: new Date(),
      },
      {
        id: 2,
        organizationId: 10,
        propertyId: 2,
        actorUserId: 1,
        actorName: 'Owner Chaitanya',
        actorRole: 'OWNER',
        action: 'COMPLAINT_RESOLVED',
        module: 'COMPLAINT',
        eventCategory: 'STATUS_CHANGE',
        entityType: 'COMPLAINT',
        entityId: '88',
        description: 'Owner Chaitanya marked complaint #88 as RESOLVED.',
        metadata: { propertyId: 2, status: 'RESOLVED' },
        createdAt: new Date(),
      },
      {
        id: 3,
        organizationId: 10,
        propertyId: null,
        actorUserId: 1,
        actorName: 'Owner Chaitanya',
        actorRole: 'OWNER',
        action: 'ORG_SETTINGS_UPDATED',
        module: 'SECURITY',
        eventCategory: 'SECURITY',
        entityType: 'ORGANIZATION',
        entityId: '10',
        description: 'Owner Chaitanya updated hostel billing & payout settings.',
        metadata: { upiUpdated: true },
        createdAt: new Date(),
      },
    ],
    dailyLogbookEntries: [],
  });

  let activeUser = makeUser();
  const app = express();
  app.use(express.json());
  app.use(
    '/api/logbook',
    createLogbookRouter({
      database: db,
      authMiddleware: (req, _res, next) => {
        (req as AuthRequest).user = activeUser;
        next();
      },
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. TENANT blocked from /api/logbook/*
    activeUser = makeUser({ id: 50, role: 'TENANT', assignedPropertyIds: [1] });
    const tenantRes = await fetch(`${baseUrl}/api/logbook/events`);
    assert.equal(tenantRes.status, 403);

    // 2. Property-scoped MANAGER (only propertyId=1) only sees property 1 events & gets 403 for propertyId=2
    activeUser = makeUser({ id: 2, role: 'MANAGER', name: 'Manager Kiran', assignedPropertyIds: [1] });
    const mgrEventsRes = await fetch(`${baseUrl}/api/logbook/events`);
    assert.equal(mgrEventsRes.status, 200);
    const mgrEvents = (await mgrEventsRes.json()) as { events: Array<{ id: number; propertyId: number }>; total: number };
    assert.equal(mgrEvents.total, 1);
    assert.equal(mgrEvents.events[0].propertyId, 1);

    const mgrCrossHostel = await fetch(`${baseUrl}/api/logbook/events?propertyId=2`);
    assert.equal(mgrCrossHostel.status, 403);

    const mgrCreateProp2 = await fetch(`${baseUrl}/api/logbook/entries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        propertyId: 2,
        entryDate: '2026-12-30',
        shift: 'MORNING',
        category: 'NOTE',
        summary: 'Unauthorized hostel write',
      }),
    });
    assert.equal(mgrCreateProp2.status, 403);

    // 3. OWNER sees all 3 org events & filters by module=PAYMENT + search
    activeUser = makeUser({ id: 1, role: 'OWNER', organizationPropertyIds: [1, 2] });
    const ownerAll = await fetch(`${baseUrl}/api/logbook/events`);
    const ownerAllJson = (await ownerAll.json()) as { total: number; events: Array<{ id: number }> };
    assert.equal(ownerAllJson.total, 3);

    const ownerFiltered = await fetch(`${baseUrl}/api/logbook/events?module=PAYMENT&search=6,000`);
    const ownerFilteredJson = (await ownerFiltered.json()) as { total: number; events: Array<{ action: string }> };
    assert.equal(ownerFilteredJson.total, 1);
    assert.equal(ownerFilteredJson.events[0].action, 'PAYMENT_RECORDED');

    // 4. Create shift log entry with Idempotency-Key -> creates 1 entry + 1 correlated audit log; retry replays without duplicate
    const entryBody = {
      propertyId: 1,
      entryDate: '2026-12-30',
      shift: 'NIGHT',
      category: 'VISITOR',
      summary: 'Parent visited Room 101 resident until 8 PM',
      details: 'Signed gate register at reception',
      idempotencyKey: 'logentry-key-0001',
    };
    const c1 = await fetch(`${baseUrl}/api/logbook/entries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'logentry-key-0001' },
      body: JSON.stringify(entryBody),
    });
    assert.equal(c1.status, 201);
    const c1Json = (await c1.json()) as { entry: { id: number }; idempotentReplay: boolean };
    assert.equal(c1Json.idempotentReplay, false);

    const cReplay = await fetch(`${baseUrl}/api/logbook/entries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'logentry-key-0001' },
      body: JSON.stringify(entryBody),
    });
    assert.equal(cReplay.status, 200);
    const cReplayJson = (await cReplay.json()) as { idempotentReplay: boolean };
    assert.equal(cReplayJson.idempotentReplay, true);
    assert.equal(state.dailyLogbookEntries.length, 1);
    assert.equal(state.auditLogs.filter((a) => a.action === 'LOGBOOK_ENTRY_CREATED').length, 1);

    // 5. Immutable voiding requires reason, logs LOGBOOK_ENTRY_VOIDED, and rejects double void
    const badVoid = await fetch(`${baseUrl}/api/logbook/entries/${c1Json.entry.id}/void`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: '' }),
    });
    assert.equal(badVoid.status, 400);

    const v1 = await fetch(`${baseUrl}/api/logbook/entries/${c1Json.entry.id}/void`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Entered under wrong property shift' }),
    });
    assert.equal(v1.status, 200);

    const vDup = await fetch(`${baseUrl}/api/logbook/entries/${c1Json.entry.id}/void`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Second attempt' }),
    });
    assert.equal(vDup.status, 409);
    assert.equal(state.auditLogs.filter((a) => a.action === 'LOGBOOK_ENTRY_VOIDED').length, 1);

    // 6. Direct DELETE on logbook records is unsupported (returns 404)
    const delTry = await fetch(`${baseUrl}/api/logbook/entries/${c1Json.entry.id}`, { method: 'DELETE' });
    assert.equal(delTry.status, 404);
  } finally {
    await closeServer(server);
  }
});

test('Failed payment generates zero false success logs, whereas valid update operations generate atomic scoped audit events', async () => {
  const { db, state } = createLogbookDb({
    organizations: [{ id: 10, name: 'Sunrise Org' }],
    properties: [{ id: 1, organizationId: 10, name: 'Sunrise PG', recordStatus: 'ACTIVE', deletedAt: null }],
    rooms: [{ id: 21, organizationId: 10, propertyId: 1, roomNumber: '101', roomType: 'DOUBLE', isAc: false, attachedBath: true, rentPerBed: 6000 }],
    beds: [
      { id: 31, organizationId: 10, propertyId: 1, roomId: 21, bedLabel: 'Bed 1', status: 'OCCUPIED', notes: null, monthlyRentOverride: null },
      { id: 32, organizationId: 10, propertyId: 1, roomId: 21, bedLabel: 'Bed 2', status: 'VACANT', notes: null, monthlyRentOverride: null },
    ],
    tenants: [
      {
        id: 11,
        organizationId: 10,
        propertyId: 1,
        userId: null,
        bedId: 31,
        name: 'Suresh',
        phone: '9876543210',
        email: null,
        monthlyRent: 6000,
        securityDeposit: 5000,
        status: 'ACTIVE',
        recordSource: 'LIVE',
        occupation: 'Student',
        companyOrCollege: '',
        permanentAddress: '',
        emergencyContactName: '',
        emergencyContactRelation: '',
        emergencyContactPhone: '',
        idType: 'Aadhaar',
        idNumberMasked: '',
        idDocumentUrl: null,
        photoUrl: null,
        dateOfBirth: null,
        deletedAt: null,
      },
    ],
    invoices: [
      { id: 71, organizationId: 10, propertyId: 1, tenantId: 11, invoiceNumber: 'PGD-2026-01', amount: 6000, paidAmount: 0, status: 'UNPAID', dueDate: '2026-12-05', recordSource: 'LIVE', items: [] },
    ],
    payments: [],
    auditLogs: [],
  });

  const payHandler = createRecordPaymentHandler({ database: db });
  const tenantUpdateHandler = createUpdateTenantHandler({ database: db });
  const roomHandlers = createRoomAndBedMutationHandlers({ database: db });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as AuthRequest).user = makeUser({ organizationPropertyIds: [1] });
    next();
  });
  app.post('/api/billing/payments', payHandler as never);
  app.patch('/api/tenants/:id', tenantUpdateHandler as never);
  app.patch('/api/properties/beds/:bedId', roomHandlers.updateBedHandler as never);

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Overpayment failure (amount 9000 > balance 6000) -> 400 & ZERO audit logs created
    const failPay = await fetch(`${baseUrl}/api/billing/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 71,
        amount: 9000,
        method: 'CASH',
        reference: '',
        paidAt: '2026-12-30',
        idempotencyKey: 'pay-over-0001',
      }),
    });
    assert.equal(failPay.status, 400);
    assert.equal(state.auditLogs.length, 0);

    // 2. Partial payment succeeds -> records PAYMENT_RECORDED with propertyId & isPartialPayment=true
    const okPay = await fetch(`${baseUrl}/api/billing/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 71,
        amount: 3000,
        method: 'CASH',
        reference: '',
        paidAt: '2026-12-30',
        idempotencyKey: 'pay-ok-0001',
      }),
    });
    assert.equal(okPay.status, 201);
    assert.equal(state.auditLogs.length, 1);
    assert.equal(state.auditLogs[0].action, 'PAYMENT_RECORDED');
    assert.equal(state.auditLogs[0].propertyId, 1);
    assert.equal((state.auditLogs[0].metadata as Record<string, unknown>).isPartialPayment, true);

    // 3. Updating student profile -> records TENANT_UPDATED with diff
    const updTenant = await fetch(`${baseUrl}/api/tenants/11`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Suresh Reddy',
        phone: '9876543210',
        monthlyRent: 6500,
        securityDeposit: 5000,
        occupation: 'Student',
        idType: 'Aadhaar',
      }),
    });
    assert.equal(updTenant.status, 200);
    const tenantAudit = state.auditLogs.find((a) => a.action === 'TENANT_UPDATED');
    assert.ok(tenantAudit);
    assert.equal(tenantAudit.propertyId, 1);
    assert.deepEqual(tenantAudit.previousValue, {
      monthlyRent: 6000,
      securityDeposit: 5000,
      occupation: 'Student',
      idType: 'Aadhaar',
    });
    assert.deepEqual(tenantAudit.newValue, {
      monthlyRent: 6500,
      securityDeposit: 5000,
      occupation: 'Student',
      idType: 'Aadhaar',
    });

    // 4. Updating bed status on occupied bed 31 fails (409, 0 logs); updating vacant bed 32 -> records BED_STATUS_UPDATED
    const failBed = await fetch(`${baseUrl}/api/properties/beds/31`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'MAINTENANCE', notes: 'Occupied guard' }),
    });
    assert.equal(failBed.status, 409);
    assert.equal(state.auditLogs.filter((a) => a.action === 'BED_STATUS_UPDATED').length, 0);

    const updBed = await fetch(`${baseUrl}/api/properties/beds/32`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'MAINTENANCE', notes: 'Repainting' }),
    });
    assert.equal(updBed.status, 200);
    const bedAudit = state.auditLogs.find((a) => a.action === 'BED_STATUS_UPDATED');
    assert.ok(bedAudit);
    assert.equal(bedAudit.propertyId, 1);
    assert.deepEqual(bedAudit.previousValue, { status: 'VACANT', monthlyRentOverride: null });
    assert.deepEqual(bedAudit.newValue, { status: 'MAINTENANCE', monthlyRentOverride: null });
  } finally {
    await closeServer(server);
  }
});

test('LogbookActivityPage renders Activity & Audit Trail, Daily Shift Log, and filter controls cleanly', () => {
  const authVal: AuthContextValue = {
    user: {
      id: 1,
      organizationId: 10,
      name: 'Owner Chaitanya',
      email: 'owner@example.com',
      phone: '9876543210',
      role: 'OWNER',
      assignedPropertyIds: [1],
    },
    organization: {
      id: 10,
      name: 'Sunrise PG',
      slug: 'sunrise-pg',
      brandColor: '#0F766E',
      planTier: 'STARTER',
      upiId: 'sunrise@okicici',
      upiPayeeName: 'Sunrise PG',
      billingDayDefault: 1,
      dueDaysAfterInvoice: 5,
      lateFeePerDay: 50,
      graceDays: 3,
      noticePeriodDays: 30,
      phone: '9876543210',
      email: 'owner@example.com',
      address: '12 MG Road',
    },
    demoModeEnabled: false,
    googleAuthEnabled: false,
    authPolicy: {
      emailVerificationEnabled: false,
      smsOtpEnabled: false,
      passwordResetEmailEnabled: false,
      forgotPasswordMessage: '',
    },
    loading: false,
    darkMode: false,
    toggleDarkMode: () => {},
    refreshSession: async () => null,
    applySessionToken: () => {},
    loginWithCredentials: async () => {
      throw new Error('unused');
    },
    acceptInvitation: async () => {
      throw new Error('unused');
    },
    verifyTenantOtp: async () => {
      throw new Error('unused');
    },
    forgotPassword: async () => ({ ok: false, message: '' }),
    resetPassword: async () => ({ ok: false, message: '' }),
    loginDemo: async () => {
      throw new Error('unused');
    },
    loginWithGoogle: async () => null,
    logout: async () => {},
    logoutAll: async () => {},
  };

  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: ['/dashboard/logbook'] },
      React.createElement(
        ToastProvider,
        null,
        React.createElement(
          LanguageProvider,
          null,
          React.createElement(
            AuthContext.Provider,
            { value: authVal },
            React.createElement(LogbookActivityPage)
          )
        )
      )
    )
  );

  assert.match(html, /Activity Logbook/);
  assert.match(html, /Append-only hostel activity &amp; shift log/);
  assert.match(html, /Activity &amp; Audit Trail/);
  assert.match(html, /Daily Shift &amp; Visitor Log/);
  assert.match(html, /Log Shift Note/);
});

test('Book Migration (Already Staying) supports PAID_THIS_MONTH, DUE_THIS_MONTH, and START_NEXT_MONTH without double-billing or WhatsApp alerts', async () => {
  const { db, state } = createLogbookDb({
    organizations: [{ id: 10, name: 'Sunrise Org', invoiceSeq: 1, gstRatePct: 0, dueDaysAfterInvoice: 5, billingDayDefault: 1 }],
    properties: [
      {
        id: 1,
        organizationId: 10,
        name: 'Sunrise PG',
        recordStatus: 'ACTIVE',
        deletedAt: null,
        automationEnabled: true,
        logbookActivatedAt: new Date('2026-12-01T00:00:00.000Z'),
        logbookActivatedByUserId: 1,
      },
    ],
    rooms: [{ id: 21, organizationId: 10, propertyId: 1, roomNumber: '101', roomType: 'TRIPLE', isAc: false, attachedBath: true, rentPerBed: 6000 }],
    beds: [
      { id: 41, organizationId: 10, propertyId: 1, roomId: 21, bedLabel: 'Bed 1', status: 'VACANT' },
      { id: 42, organizationId: 10, propertyId: 1, roomId: 21, bedLabel: 'Bed 2', status: 'VACANT' },
      { id: 43, organizationId: 10, propertyId: 1, roomId: 21, bedLabel: 'Bed 3', status: 'VACANT' },
    ],
    tenants: [],
    invoices: [],
    payments: [],
    auditLogs: [],
  });

  const waCalls: Array<Record<string, unknown>> = [];
  const admitHandler = createAdmitTenantHandler({
    database: db,
    enqueueOutbox: async (payload) => {
      waCalls.push(payload as unknown as Record<string, unknown>);
      return 1;
    },
    processOutbox: async () => 0 as never,
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as AuthRequest).user = makeUser({ organizationPropertyIds: [1] });
    next();
  });
  app.post('/api/tenants', admitHandler as never);

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Paid for this month -> PAID OPENING_BALANCE + approved HISTORICAL_IMPORT payment
    const paidRes = await fetch(`${baseUrl}/api/tenants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Ravi Kumar',
        phone: '9876500001',
        propertyId: 1,
        bedId: 41,
        joinDate: '2026-09-01',
        monthlyRent: 6000,
        securityDeposit: 5000,
        admissionType: 'BOOK_MIGRATION',
        bookBillingOption: 'PAID_THIS_MONTH',
        sendWhatsappWelcome: false,
        idempotencyKey: 'book-paid-0001',
      }),
    });
    assert.equal(paidRes.status, 201);
    const paidJson = (await paidRes.json()) as {
      tenant: { id: number; status: string };
      invoice: { periodYear: number; periodMonth: number; source: string; amount: number; paidAmount: number; status: string };
      payment: { amount: number; source: string; approvalStatus: string };
      whatsappWelcome: { enabled: boolean };
    };
    assert.equal(paidJson.tenant.status, 'ACTIVE');
    assert.equal(paidJson.invoice.source, 'OPENING_BALANCE');
    assert.equal(paidJson.invoice.status, 'PAID');
    assert.equal(paidJson.invoice.amount, 6000);
    assert.equal(paidJson.invoice.paidAmount, 6000);
    assert.equal(paidJson.payment.source, 'HISTORICAL_IMPORT');
    assert.equal(paidJson.payment.approvalStatus, 'APPROVED');
    assert.equal(paidJson.whatsappWelcome.enabled, false);

    // 2. Due / Pending this month -> single UNPAID OPENING_BALANCE invoice, no WhatsApp blast even if sendWhatsappWelcome=true
    const dueRes = await fetch(`${baseUrl}/api/tenants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Kiran Sai',
        phone: '9876500002',
        propertyId: 1,
        bedId: 42,
        joinDate: '2026-10-01',
        monthlyRent: 6000,
        securityDeposit: 5000,
        admissionType: 'BOOK_MIGRATION',
        bookBillingOption: 'DUE_THIS_MONTH',
        pendingAmountThisMonth: 2500,
        sendWhatsappWelcome: true,
        idempotencyKey: 'book-due-0001',
      }),
    });
    assert.equal(dueRes.status, 201);
    const dueJson = (await dueRes.json()) as {
      tenant: { id: number };
      invoice: { source: string; amount: number; paidAmount: number; status: string };
      payment: unknown;
      whatsappWelcome: { enabled: boolean };
    };
    assert.equal(dueJson.invoice.source, 'OPENING_BALANCE');
    assert.equal(dueJson.invoice.amount, 2500);
    assert.equal(dueJson.invoice.paidAmount, 0);
    assert.equal(dueJson.invoice.status, 'UNPAID');
    assert.equal(dueJson.payment, null);
    assert.equal(dueJson.whatsappWelcome.enabled, false);

    // 3. Start billing next month -> Bed OCCUPIED, ₹0 settled coverage marker so current month skipped and next month auto-bills
    const nextRes = await fetch(`${baseUrl}/api/tenants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Manoj Babu',
        phone: '9876500003',
        propertyId: 1,
        bedId: 43,
        joinDate: '2026-11-15',
        monthlyRent: 6000,
        securityDeposit: 5000,
        admissionType: 'BOOK_MIGRATION',
        bookBillingOption: 'START_NEXT_MONTH',
        sendWhatsappWelcome: false,
        idempotencyKey: 'book-next-0001',
      }),
    });
    assert.equal(nextRes.status, 201);
    const nextJson = (await nextRes.json()) as {
      tenant: { id: number; status: string };
      invoice: { source: string; amount: number; paidAmount: number; status: string };
    };
    assert.equal(nextJson.tenant.status, 'ACTIVE');
    assert.equal(state.beds.find((b) => b.id === 43)?.status, 'OCCUPIED');
    assert.equal(nextJson.invoice.source, 'OPENING_BALANCE');
    assert.equal(nextJson.invoice.amount, 0);
    assert.equal(nextJson.invoice.status, 'PAID');
    assert.equal(waCalls.length, 0);

    // Verify billingEnginePolicy covers current month (no double billing) and unlocks next month
    const curYear = paidJson.invoice.periodYear;
    const curMonth = paidJson.invoice.periodMonth;
    const nextMonth = curMonth === 12 ? 1 : curMonth + 1;
    const nextYear = curMonth === 12 ? curYear + 1 : curYear;
    const policyInvoices = state.invoices.map((inv) => ({
      tenantId: Number(inv.tenantId),
      periodYear: Number(inv.periodYear),
      periodMonth: Number(inv.periodMonth),
      source: String(inv.source),
    }));
    const curCovered = getTenantsWithExistingBillingCoverage(policyInvoices, curYear, curMonth);
    assert.equal(curCovered.has(paidJson.tenant.id), true);
    assert.equal(curCovered.has(dueJson.tenant.id), true);
    assert.equal(curCovered.has(nextJson.tenant.id), true);

    const nextCovered = getTenantsWithExistingBillingCoverage(policyInvoices, nextYear, nextMonth);
    assert.equal(nextCovered.size, 0);
  } finally {
    await closeServer(server);
  }
});
