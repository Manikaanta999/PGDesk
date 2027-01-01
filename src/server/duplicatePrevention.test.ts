import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { Server } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { AuthRequest, AuthUser } from '../middleware/auth.ts';
import { ApiError } from '../lib/api.ts';
import {
  createClientIdempotencyKey,
  normalizeFrontendPhone10,
  normalizeFrontendText,
  parseDuplicateConflict,
} from '../lib/duplicateProtection.ts';
import { DuplicateConflictBanner } from '../components/ui/DuplicateConflictBanner.tsx';
import {
  acquireAdvisoryLockIfSupported,
  buildConflictPayload,
  extractRequestIdempotencyKey,
  isPgUniqueViolation,
  normalizeComparableText,
  normalizePhone10,
} from './utils/duplicatePrevention.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_PORT = '1';
process.env.SQL_DB_NAME = 'dup_prev_test_unused';
process.env.SQL_USER = 'dup_prev_test_unused';
process.env.SQL_PASSWORD = 'dup_prev_test_unused';

const [
  { createExpenseRecord },
  { createPostExpenseHandler, createPostComplaintHandler },
  { createPropertyWriteHandlers, createRoomAndBedMutationHandlers },
  { createWhatsAppOptOutHandler },
  { expireOrganizationTrials },
] = await Promise.all([
  import('./expenseLedger.ts'),
  import('./routes/operations.ts'),
  import('./routes/properties.ts'),
  import('./whatsappWebhookDatabaseRepository.ts'),
  import('./subscriptions.ts'),
]);

const pgDialect = new PgDialect();

function startServer(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1');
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

function getRepoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..');
}

function makeOwner(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 101,
    organizationId: 10,
    email: 'owner@example.com',
    phone: '9876543210',
    name: 'Hostel Owner',
    role: 'OWNER',
    tokenVersion: 1,
    assignedPropertyIds: [],
    organizationPropertyIds: [1],
    ...overrides,
  };
}

// ---------- 1. Shared Backend & Frontend Normalizers / Helpers ----------

test('backend and frontend duplicate helpers canonicalize phones, text, idempotency keys, and 23505 errors', () => {
  assert.equal(normalizePhone10('+91 98765-43210'), '9876543210');
  assert.equal(normalizePhone10('919876543210'), '9876543210');
  assert.equal(normalizePhone10('09876543210'), '9876543210');
  assert.equal(normalizeFrontendPhone10('+91 98765 43210'), '9876543210');

  assert.equal(normalizeComparableText('  Sri   Sai  Hostel  '), 'sri sai hostel');
  assert.equal(normalizeFrontendText('  Room   101 '), 'room 101');

  const key = createClientIdempotencyKey('exp');
  assert.ok(key.startsWith('exp-') && key.length >= 16);

  const reqWithHeader = {
    header: (name: string) => (name.toLowerCase() === 'idempotency-key' ? 'hdr-key-123456' : undefined),
  } as unknown as Parameters<typeof extractRequestIdempotencyKey>[0];
  assert.deepEqual(extractRequestIdempotencyKey(reqWithHeader, 'body-key-123456'), {
    key: 'hdr-key-123456',
    invalid: false,
  });
  assert.deepEqual(
    extractRequestIdempotencyKey(
      { header: () => undefined } as unknown as Parameters<typeof extractRequestIdempotencyKey>[0],
      'short'
    ),
    { key: null, invalid: true }
  );

  assert.equal(isPgUniqueViolation({ code: '23505', constraint: 'tenants_active_property_phone_unique_idx' }, 'tenants_active_property_phone'), true);
  assert.equal(isPgUniqueViolation({ cause: { code: '23505', message: 'duplicate key tenants_active_property_phone_unique_idx' } }, 'tenants_active_property_phone'), true);
  assert.equal(isPgUniqueViolation({ code: '23503' }), false);

  const payload = buildConflictPayload({
    error: 'Duplicate tenant phone',
    code: 'DUPLICATE_TENANT_PHONE',
    conflictRecord: {
      entityType: 'TENANT',
      id: 42,
      label: 'Rahul · 9876543210',
      viewUrl: '/dashboard/tenants',
    },
  });
  const apiErr = new ApiError(payload.error, 409, payload);
  const parsed = parseDuplicateConflict(apiErr);
  assert.equal(parsed?.code, 'DUPLICATE_TENANT_PHONE');
  assert.equal(parsed?.conflictRecord?.id, 42);
  assert.equal(parseDuplicateConflict(new ApiError('Bad request', 400, payload)), null);
});

test('DuplicateConflictBanner renders conflict details, actions, and omits output when null', () => {
  const emptyHtml = renderToStaticMarkup(
    React.createElement(MemoryRouter, null, React.createElement(DuplicateConflictBanner, { conflict: null }))
  );
  assert.equal(emptyHtml, '');

  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(DuplicateConflictBanner, {
        conflict: {
          message: 'An existing student with this phone number was found in this hostel.',
          code: 'DUPLICATE_TENANT_PHONE',
          conflictRecord: {
            entityType: 'TENANT',
            id: 77,
            label: 'Kiran Kumar · 9876543210',
            viewUrl: '/dashboard/tenants',
            editUrl: '/dashboard/tenants?edit=77',
            status: 'ACTIVE',
          },
        },
        onCancel: () => {},
      })
    )
  );
  assert.match(html, /An existing student with this phone number was found in this hostel/);
  assert.match(html, /Kiran Kumar/);
  assert.match(html, /View existing record/);
  assert.match(html, /Edit existing record/);
  assert.match(html, /Cancel creation/);
});

// ---------- 2. DB Schema & Migration Structural Verification ----------

test('migration 0034 and Drizzle schema define scoped unique constraints without blanket name/amount blocks', () => {
  const root = getRepoRoot();
  const migrationSql = fs.readFileSync(
    path.join(root, 'drizzle', '0034_duplicate_prevention_integrity.sql'),
    'utf8'
  );
  const schemaTs = fs.readFileSync(path.join(root, 'src', 'db', 'schema.ts'), 'utf8');

  const requiredIndexes = [
    'users_lower_email_unique_idx',
    'properties_org_active_name_city_unique_idx',
    'properties_active_name_city_locality_unique_idx',
    'floors_property_number_unique_idx',
    'floors_property_name_unique_idx',
    'rooms_property_number_unique_idx',
    'beds_room_norm_label_unique_idx',
    'tenants_active_property_phone_unique_idx',
    'tenants_active_user_unique_idx',
    'invitations_active_org_email_role_unique_idx',
    'invitations_active_tenant_unique_idx',
    'payments_gateway_order_unique_idx',
    'expenses_org_ref_idx',
    'move_out_requests_active_tenant_unique_idx',
    'coupons_lower_code_unique_idx',
    'property_reviews_property_user_unique_idx',
    'hostel_claim_requests_active_email_unique_idx',
  ];

  for (const idx of requiredIndexes) {
    assert.ok(migrationSql.includes(idx), `Expected migration 0034 to contain index ${idx}`);
    assert.ok(schemaTs.includes(idx), `Expected schema.ts to declare index ${idx}`);
  }
  // 0038 replaced single-row opening balance uniqueness with per-(tenant, year, month) monthly uniqueness
  assert.ok(migrationSql.includes('invoices_tenant_opening_balance_unique_idx'));
  assert.ok(schemaTs.includes('invoices_tenant_period_monthly_idx'));

  // Explicitly ensure no global uniqueness on student name or expense amount/date
  assert.doesNotMatch(migrationSql, /CREATE UNIQUE INDEX.*"tenants".*\("name"\)/i);
  assert.doesNotMatch(migrationSql, /CREATE UNIQUE INDEX.*"expenses".*\("amount"/i);
});

// ---------- 3. Transactional Property/Room/Floor, Expense, and Complaint Tests ----------

interface TableState {
  organizations: Array<Record<string, unknown>>;
  properties: Array<Record<string, unknown>>;
  floors: Array<Record<string, unknown>>;
  rooms: Array<Record<string, unknown>>;
  beds: Array<Record<string, unknown>>;
  expenses: Array<Record<string, unknown>>;
  complaints: Array<Record<string, unknown>>;
  tenants: Array<Record<string, unknown>>;
  auditLogs: Array<Record<string, unknown>>;
  [key: string]: Array<Record<string, unknown>>;
}

function createTransactionalTestDb(initial: Partial<TableState>) {
  const state: TableState = {
    organizations: (initial.organizations ?? []).map((r) => ({ ...r })),
    properties: (initial.properties ?? []).map((r) => ({ ...r })),
    floors: (initial.floors ?? []).map((r) => ({ ...r })),
    rooms: (initial.rooms ?? []).map((r) => ({ ...r })),
    beds: (initial.beds ?? []).map((r) => ({ ...r })),
    expenses: (initial.expenses ?? []).map((r) => ({ ...r })),
    complaints: (initial.complaints ?? []).map((r) => ({ ...r })),
    tenants: (initial.tenants ?? []).map((r) => ({ ...r })),
    auditLogs: (initial.auditLogs ?? []).map((r) => ({ ...r })),
  };
  let seqId = 500;
  let txQueue: Promise<unknown> = Promise.resolve();
  const advisoryLocks: string[] = [];

  function tableKey(table: unknown): keyof TableState {
    const rawName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
    if (rawName === 'audit_logs') return 'auditLogs';
    if (rawName in state) return rawName as keyof TableState;
    return rawName as keyof TableState;
  }

  function applySimpleWhere(rows: Array<Record<string, unknown>>, cond: unknown): Array<Record<string, unknown>> {
    if (!cond) return rows;
    const compiled = pgDialect.sqlToQuery(cond as never);
    const sqlText = compiled.sql;
    const params = compiled.params;

    return rows.filter((row) => {
      // Exact param filters based on commonly generated SQL fragments
      let idx = 0;
      const matchesEq = (colPattern: RegExp, prop: string) => {
        const m = colPattern.exec(sqlText);
        if (!m) return true;
        const pIndex = Number(m[1]) - 1;
        return row[prop] === params[pIndex];
      };
      void idx;
      if (!matchesEq(/"organization_id"\s*=\s*\$(\d+)/, 'organizationId')) return false;
      if (!matchesEq(/"property_id"\s*=\s*\$(\d+)/, 'propertyId')) return false;
      if (!matchesEq(/(?:"[a-z_]+"\.)?"id"\s*=\s*\$(\d+)/, 'id')) return false;
      if (!matchesEq(/"expenses"\."idempotency_key"\s*=\s*\$(\d+)/, 'idempotencyKey')) return false;
      if (!matchesEq(/"idempotency_key"\s*=\s*\$(\d+)/, 'idempotencyKey')) return false;
      if (!matchesEq(/"expense_date"\s*=\s*\$(\d+)/, 'expenseDate')) return false;
      if (!matchesEq(/"record_status"\s*=\s*\$(\d+)/, 'recordStatus')) return false;
      if (!matchesEq(/"status"\s*=\s*\$(\d+)/, 'status')) return false;
      if (!matchesEq(/"whatsapp_notification_consent"\s*=\s*\$(\d+)/, 'whatsappNotificationConsent')) return false;
      // Handle IN (...) clauses (used by inArray on phone / id)
      const inMatches = sqlText.matchAll(/"(?:[a-z_]+)"\."?(phone|id)"?\s+in\s*\(([^)]+)\)|"(phone|id)"\s+in\s*\(([^)]+)\)/gi);
      for (const m of inMatches) {
        const col = m[1] || m[3];
        const inside = m[2] || m[4] || '';
        const placeholders = Array.from(inside.matchAll(/\$(\d+)/g)).map((pm) => params[Number(pm[1]) - 1]);
        if (col && placeholders.length > 0 && !placeholders.includes(row[col])) {
          return false;
        }
      }
      if (/"deleted_at"\s+is\s+null/i.test(sqlText) && row.deletedAt != null) return false;
      return true;
    });
  }

  function makeExecutor(s: TableState) {
    return {
      async execute(query: unknown) {
        const q = pgDialect.sqlToQuery(query as never);
        if (q.sql.includes('pg_advisory_xact_lock')) {
          advisoryLocks.push(String(q.params[0] ?? ''));
        }
        return { rows: [] };
      },
      select(cols?: Record<string, unknown>) {
        return {
          from(table: unknown) {
            const key = tableKey(table);
            let whereCond: unknown = undefined;
            let limitCount: number | null = null;
            const chain = {
              where(cond?: unknown) {
                whereCond = cond;
                return chain;
              },
              orderBy() {
                return chain;
              },
              for() {
                return chain;
              },
              limit(n: number) {
                limitCount = n;
                return chain;
              },
              then(onFulfilled: (v: unknown) => unknown, onRejected?: (r: unknown) => unknown) {
                const matched = applySimpleWhere(s[key] ?? [], whereCond);
                const result =
                  cols && Object.keys(cols).includes('total')
                    ? [{ total: matched.length }]
                    : limitCount != null
                      ? matched.slice(0, limitCount)
                      : matched;
                return Promise.resolve(result).then(onFulfilled, onRejected);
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
            const rowsToInsert = (Array.isArray(vals) ? vals : [vals]).map((v) => ({
              id: (v.id as number | undefined) ?? ++seqId,
              createdAt: v.createdAt ?? new Date(),
              updatedAt: v.updatedAt ?? new Date(),
              ...(key === 'properties' ? { recordStatus: 'ACTIVE', deletedAt: null } : {}),
              ...(key === 'complaints' ? { status: 'OPEN' } : {}),
              ...v,
            }));
            const execInsert = () => {
              s[key] = s[key] ?? [];
              s[key].push(...rowsToInsert);
              return rowsToInsert;
            };
            return {
              onConflictDoNothing() {
                return {
                  returning: async () => execInsert(),
                  then(onFulfilled: (v: unknown) => unknown, onRejected?: (r: unknown) => unknown) {
                    return Promise.resolve(execInsert()).then(onFulfilled, onRejected);
                  },
                };
              },
              returning: async () => execInsert(),
              then(onFulfilled: (v: unknown) => unknown, onRejected?: (r: unknown) => unknown) {
                return Promise.resolve(execInsert()).then(onFulfilled, onRejected);
              },
            };
          },
        };
      },
      update(table: unknown) {
        const key = tableKey(table);
        return {
          set(patch: Record<string, unknown>) {
            return {
              where(cond?: unknown) {
                const matched = applySimpleWhere(s[key] ?? [], cond);
                for (const row of matched) {
                  Object.assign(row, patch);
                }
                return {
                  returning: async () => matched,
                  then(onFulfilled: (v: unknown) => unknown, onRejected?: (r: unknown) => unknown) {
                    return Promise.resolve(matched).then(onFulfilled, onRejected);
                  },
                };
              },
            };
          },
        };
      },
    };
  }

  const rootExec = makeExecutor(state);
  const dbMock = {
    ...rootExec,
    async transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      const run = txQueue.then(async () => fn(makeExecutor(state)));
      txQueue = run.catch(() => undefined);
      return run;
    },
  };

  return { db: dbMock as never, state, advisoryLocks };
}

test('createExpenseRecord deduplicates idempotent retries, same bill reference, and 30s bursts while allowing legitimate same-date/amount expenses', async () => {
  const { db, state, advisoryLocks } = createTransactionalTestDb({
    properties: [{ id: 1, organizationId: 10, name: 'Sunrise PG', recordStatus: 'ACTIVE', deletedAt: null }],
    expenses: [],
  });
  const actor = makeOwner();

  const first = await createExpenseRecord(
    {
      actor,
      expense: {
        propertyId: 1,
        category: 'ELECTRICITY',
        amount: 2400,
        expenseDate: '2026-12-30',
        vendor: 'APSPDCL',
        note: 'Meter #1 bill',
        reference: 'INV-2026-12',
      },
      idempotencyKey: 'exp-key-0001',
    },
    db
  );
  assert.equal(first.kind, 'created');
  assert.equal(advisoryLocks.length >= 1, true);

  // Replay with same idempotencyKey returns duplicate cleanly without creating a second row
  const replay = await createExpenseRecord(
    {
      actor,
      expense: {
        propertyId: 1,
        category: 'ELECTRICITY',
        amount: 2400,
        expenseDate: '2026-12-30',
        vendor: 'APSPDCL',
        note: 'Meter #1 bill',
        reference: 'INV-2026-12',
      },
      idempotencyKey: 'exp-key-0001',
    },
    db
  );
  assert.equal(replay.kind, 'duplicate');
  assert.equal(state.expenses.length, 1);

  // Different idempotencyKey with normalized matching reference is blocked
  const refDup = await createExpenseRecord(
    {
      actor,
      expense: {
        propertyId: 1,
        category: 'ELECTRICITY',
        amount: 2400,
        expenseDate: '2026-12-30',
        vendor: 'APSPDCL',
        note: 'Meter #1 bill copy',
        reference: '  inv-2026-12  ',
      },
      idempotencyKey: 'exp-key-0002',
    },
    db
  );
  assert.equal(refDup.kind, 'reference-duplicate');

  // Burst duplicate within 30s without reference is blocked unless confirmDuplicate=true
  const burst1 = await createExpenseRecord(
    {
      actor,
      expense: {
        propertyId: 1,
        category: 'FOOD_KITCHEN',
        amount: 1500,
        expenseDate: '2026-12-30',
        vendor: 'Fresh Mart',
        note: 'Vegetables',
      },
      idempotencyKey: 'exp-key-0003',
    },
    db
  );
  assert.equal(burst1.kind, 'created');

  const burstDup = await createExpenseRecord(
    {
      actor,
      expense: {
        propertyId: 1,
        category: 'FOOD_KITCHEN',
        amount: 1500,
        expenseDate: '2026-12-30',
        vendor: 'Fresh Mart',
        note: 'Vegetables',
      },
      idempotencyKey: 'exp-key-0004',
    },
    db
  );
  assert.equal(burstDup.kind, 'recent-duplicate');

  // Owner explicitly confirms a separate legitimate transaction with same amount/date
  const confirmedSecond = await createExpenseRecord(
    {
      actor,
      expense: {
        propertyId: 1,
        category: 'FOOD_KITCHEN',
        amount: 1500,
        expenseDate: '2026-12-30',
        vendor: 'Fresh Mart',
        note: 'Vegetables',
      },
      idempotencyKey: 'exp-key-0004',
      confirmDuplicate: true,
    },
    db
  );
  assert.equal(confirmedSecond.kind, 'created');

  // Distinct vendor/note on the exact same amount & date succeeds immediately
  const distinctSameAmountDate = await createExpenseRecord(
    {
      actor,
      expense: {
        propertyId: 1,
        category: 'FOOD_KITCHEN',
        amount: 1500,
        expenseDate: '2026-12-30',
        vendor: 'Dairy Farm',
        note: 'Milk crates',
      },
      idempotencyKey: 'exp-key-0005',
    },
    db
  );
  assert.equal(distinctSameAmountDate.kind, 'created');
  assert.equal(state.expenses.length, 4);
});

test('Properties and rooms reject concurrent or normalized duplicates with 409 conflictRecord while replaying identical Idempotency-Key', async () => {
  const { db, state } = createTransactionalTestDb({
    organizations: [{ id: 10, name: 'Test Org', planTier: 'PRO', subscriptionStatus: 'ACTIVE', pilotEntitlement: false }],
    properties: [{ id: 1, organizationId: 10, name: 'Sunrise Boys Hostel', city: 'Guntur', locality: 'Vadlamudi', recordStatus: 'ACTIVE', deletedAt: null }],
    floors: [{ id: 11, propertyId: 1, organizationId: 10, floorNumber: 1, name: '1st Floor' }],
    rooms: [
      { id: 21, organizationId: 10, propertyId: 1, floorId: 11, roomNumber: '101', roomType: 'DOUBLE', capacity: 2, monthlyRent: 6000 },
      { id: 22, organizationId: 10, propertyId: 1, floorId: 11, roomNumber: '102', roomType: 'DOUBLE', capacity: 2, monthlyRent: 6000 },
    ],
  });

  const propHandlers = createPropertyWriteHandlers({ database: db });
  const roomHandlers = createRoomAndBedMutationHandlers({ database: db });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as AuthRequest).user = makeOwner();
    next();
  });
  app.post('/api/properties', propHandlers.createPropertyHandler as never);
  app.patch('/api/properties/rooms/:roomId', roomHandlers.updateRoomHandler as never);

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Concurrent identical property creation: one succeeds (201), one conflicts (409)
    const propReqBody = {
      name: 'Vignan Executive PG',
      address: 'Main Road, Vadlamudi, Andhra Pradesh',
      city: 'Guntur',
      locality: 'Vadlamudi',
      latitude: 16.233,
      longitude: 80.551,
      genderType: 'BOYS',
      contactName: 'Ramesh Naidu',
      contactPhone: '9876543210',
      description: 'Clean executive student hostel near Vignan campus with Wi-Fi and mess.',
    };
    const [p1, p2] = await Promise.all([
      fetch(`${baseUrl}/api/properties`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'prop-key-aaa1' },
        body: JSON.stringify(propReqBody),
      }),
      fetch(`${baseUrl}/api/properties`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'prop-key-aaa2' },
        body: JSON.stringify({ ...propReqBody, name: '  vignan   executive pg ', city: ' guntur ' }),
      }),
    ]);
    const statuses = [p1.status, p2.status].sort();
    assert.deepEqual(statuses, [201, 409]);

    // 2. Retry same Idempotency-Key replays cleanly without creating another property
    const winningKey = p1.status === 201 ? 'prop-key-aaa1' : 'prop-key-aaa2';
    const replayRes = await fetch(`${baseUrl}/api/properties`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': winningKey },
      body: JSON.stringify(propReqBody),
    });
    assert.ok(replayRes.status === 200 || replayRes.status === 201);
    assert.equal(state.properties.length, 2);

    // 3. Updating room 102 to normalized colliding roomNumber " 101 " returns 409 DUPLICATE_ROOM
    const dupRoom = await fetch(`${baseUrl}/api/properties/rooms/22`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roomNumber: ' 101 ',
        roomType: 'DOUBLE',
        isAc: false,
        attachedBath: true,
        rentPerBed: 6000,
      }),
    });
    assert.equal(dupRoom.status, 409);
    const dupRoomJson = (await dupRoom.json()) as { code: string; conflictRecord?: { entityType: string } };
    assert.equal(dupRoomJson.code, 'DUPLICATE_ROOM');
    assert.equal(dupRoomJson.conflictRecord?.entityType, 'ROOM');
  } finally {
    await closeServer(server);
  }
});

test('POST /api/complaints blocks duplicate open complaint titles while replaying idempotent retries', async () => {
  const { db, state } = createTransactionalTestDb({
    properties: [{ id: 1, organizationId: 10, name: 'Sunrise PG', recordStatus: 'ACTIVE', deletedAt: null }],
    tenants: [{ id: 5, organizationId: 10, propertyId: 1, name: 'Arjun', status: 'ACTIVE' }],
    complaints: [],
  });
  const postComplaint = createPostComplaintHandler({ database: db });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as AuthRequest).user = makeOwner();
    next();
  });
  app.post('/api/complaints', postComplaint as never);

  const { server, baseUrl } = await startServer(app);
  try {
    const body = {
      propertyId: 1,
      tenantId: 5,
      title: 'Geyser not heating in Room 101',
      category: 'PLUMBING',
      priority: 'HIGH',
      description: 'Cold water since morning',
    };
    const r1 = await fetch(`${baseUrl}/api/complaints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'cmp-key-1111' },
      body: JSON.stringify(body),
    });
    assert.equal(r1.status, 201);

    // Retry with same Idempotency-Key replays cleanly
    const rReplay = await fetch(`${baseUrl}/api/complaints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'cmp-key-1111' },
      body: JSON.stringify(body),
    });
    assert.equal(rReplay.status, 200);

    // Duplicate open complaint without same key returns 409 conflict
    const rDup = await fetch(`${baseUrl}/api/complaints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'cmp-key-2222' },
      body: JSON.stringify({ ...body, title: '  geyser not heating   in room 101 ' }),
    });
    assert.equal(rDup.status, 409);
    const dupJson = (await rDup.json()) as { code: string; conflictRecord?: { id: number } };
    assert.equal(dupJson.code, 'DUPLICATE_COMPLAINT');
    assert.ok(dupJson.conflictRecord?.id);
    assert.equal(state.complaints.length, 1);
  } finally {
    await closeServer(server);
  }
});

test('POST /api/expenses surfaces 409 with confirmDuplicate bypass option on recent duplicate', async () => {
  const { db } = createTransactionalTestDb({
    properties: [{ id: 1, organizationId: 10, name: 'Sunrise PG', recordStatus: 'ACTIVE', deletedAt: null }],
    expenses: [],
  });
  const postExpense = createPostExpenseHandler({ database: db });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as AuthRequest).user = makeOwner();
    next();
  });
  app.post('/api/expenses', postExpense as never);

  const { server, baseUrl } = await startServer(app);
  try {
    const baseBody = {
      propertyId: 1,
      category: 'WATER',
      amount: 900,
      expenseDate: '2026-12-30',
      vendor: 'Tanker',
      note: '2000L water tanker',
      idempotencyKey: '11111111-1111-4111-8111-111111111111',
    };
    const r1 = await fetch(`${baseUrl}/api/expenses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(baseBody),
    });
    assert.equal(r1.status, 201);

    const rDup = await fetch(`${baseUrl}/api/expenses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...baseBody, idempotencyKey: '22222222-2222-4222-8222-222222222222' }),
    });
    assert.equal(rDup.status, 409);
    const dupJson = (await rDup.json()) as { code: string; conflictRecord?: { id: number } };
    assert.equal(dupJson.code, 'DUPLICATE_EXPENSE_RECENT');
    assert.ok(dupJson.conflictRecord?.id);
  } finally {
    await closeServer(server);
  }
});

// ---------- 4. Webhook & Scheduled Job Idempotency Fixes ----------

test('createWhatsAppOptOutHandler ignores already opted-out tenants so webhook retries never duplicate audit logs', async () => {
  const { db, state } = createTransactionalTestDb({
    tenants: [
      { id: 1, organizationId: 10, name: 'Ravi', phone: '9876543210', status: 'ACTIVE', deletedAt: null, whatsappNotificationConsent: true, whatsappNotificationOptOutAt: null },
      { id: 2, organizationId: 10, name: 'Ravi Past', phone: '9876543210', status: 'LEFT', deletedAt: null, whatsappNotificationConsent: false, whatsappNotificationOptOutAt: new Date() },
    ],
    auditLogs: [],
  });
  const handler = createWhatsAppOptOutHandler({ database: db });

  const firstRes = await handler({ from: '+919876543210', messageId: 'wamid.1', text: 'STOP', occurredAt: new Date() } as never);
  assert.equal(firstRes.updatedCount, 1);
  assert.equal(state.auditLogs.length, 1);

  const retryRes = await handler({ from: '+919876543210', messageId: 'wamid.1', text: 'STOP', occurredAt: new Date() } as never);
  assert.equal(retryRes.updatedCount, 0);
  assert.equal(state.auditLogs.length, 1);
});

test('expireOrganizationTrials transitions each expired trial exactly once and skips previously expired organizations', async () => {
  const pastDate = new Date('2026-12-01T00:00:00Z');
  const orgs = [
    { id: 1, name: 'Org One', subscriptionStatus: 'TRIALING', planTier: 'FREE', trialEndsAt: pastDate, pilotEntitlement: true },
    { id: 2, name: 'Org Already Expired', subscriptionStatus: 'EXPIRED', planTier: 'FREE', trialEndsAt: pastDate, pilotEntitlement: false },
  ];
  const events: Array<{ organizationId: number; eventType: string }> = [];

  const mockRepo = {
    async transaction<T>(fn: (tx: never) => Promise<T>): Promise<T> {
      const tx = {
        auditExecutor: {
          insert() {
            return { values: async () => [] };
          },
        },
        async findExpiredTrialOrganizations() {
          return orgs.filter((o) => o.subscriptionStatus === 'TRIALING' && o.trialEndsAt <= new Date());
        },
        async lockLatestSubscription(orgId: number) {
          return {
            id: orgId * 10,
            organizationId: orgId,
            status: 'TRIALING',
            planTier: 'FREE',
            trialStartedAt: new Date('2026-11-01T00:00:00Z'),
            trialEndsAt: pastDate,
          };
        },
        async findSubscriptionByOrganizationId(orgId: number) {
          return {
            id: orgId * 10,
            organizationId: orgId,
            status: 'TRIALING',
            planTier: 'FREE',
            trialStartedAt: new Date('2026-11-01T00:00:00Z'),
            trialEndsAt: pastDate,
          };
        },
        async updateSubscription() {},
        async updateOrganization(orgId: number, patch: Record<string, unknown>) {
          const found = orgs.find((o) => o.id === orgId);
          if (found) Object.assign(found, patch);
        },
        async insertSubscriptionEvent(ev: { organizationId: number; eventType: string }) {
          events.push(ev);
        },
      };
      return fn(tx as never);
    },
  };

  const firstRun = await expireOrganizationTrials(new Date('2026-12-30T00:00:00Z'), { repository: mockRepo as never });
  assert.equal(firstRun, 1);
  assert.equal(events.length, 1);

  const secondRun = await expireOrganizationTrials(new Date('2026-12-30T01:00:00Z'), { repository: mockRepo as never });
  assert.equal(secondRun, 0);
  assert.equal(events.length, 1);
});

test('queryTenantsList handles 220+ residents with server pagination, highest-due ordering, totals, and filters', async () => {
  const { queryTenantsList } = await import('./routes/tenants.ts');
  const dataset = Array.from({ length: 225 }, (_, i) => {
    const id = i + 1;
    const isLeft = id % 15 === 0;
    const due = id === 7 ? 18500 : id % 3 === 0 ? (id % 5) * 1500 + 1000 : 0;
    return {
      id,
      propertyId: id % 2 === 0 ? 2 : 1,
      name: `Resident ${String(id).padStart(3, '0')}`,
      phone: `984800${String(id).padStart(4, '0')}`,
      email: null,
      propertyName: id % 2 === 0 ? 'North Block' : 'South Block',
      bedLabel: `Bed ${(i % 4) + 1}`,
      roomNumber: `${100 + (i % 20)}`,
      status: isLeft ? 'LEFT' : 'ACTIVE',
      monthlyRent: 6500,
      securityDeposit: 5000,
      joinDate: '2026-08-01',
      occupation: 'Student',
      companyOrCollege: 'Vignan',
      balanceDue: due,
      paidTotal: due > 0 ? 1000 : 6500,
      invoiceCount: 1,
      rentStatus: (due > 0 ? 'PARTIAL' : 'PAID') as 'PARTIAL' | 'PAID',
      openInvoiceCount: due > 0 ? 1 : 0,
      openInvoice: due > 0 ? { invoiceId: id, invoiceNumber: `INV-${id}`, periodLabel: 'Dec 2026', totalAmount: due + 1000, paidAmount: 1000, balanceDue: due } : null,
    };
  });

  const page1 = queryTenantsList(dataset, { page: 1, pageSize: 25, sortBy: 'DUE_DESC' });
  assert.equal(page1.total, 225);
  assert.equal(page1.tenants.length, 25);
  assert.equal(page1.tenants[0].id, 7, 'Highest balance due resident appears first');
  assert.equal(page1.tenants[0].balanceDue, 18500);
  assert.equal(page1.counts.all, 225);
  assert.equal(page1.counts.movedOut, 15);
  assert.equal(page1.owingCount, page1.counts.dues);
  assert.ok(page1.totalOutstanding > 18500);

  const page2Dues = queryTenantsList(dataset, { statusFilter: 'DUES', page: 2, pageSize: 25 });
  assert.equal(page2Dues.total, page1.owingCount);
  assert.ok(page2Dues.tenants.every((t) => t.balanceDue > 0));
  assert.ok(page2Dues.tenants[0].balanceDue >= page2Dues.tenants[page2Dues.tenants.length - 1].balanceDue);

  const prop1 = queryTenantsList(dataset, { propertyId: 1, statusFilter: 'LEFT', search: '015' });
  assert.equal(prop1.total, 1);
  assert.equal(prop1.tenants[0].id, 15);
});
