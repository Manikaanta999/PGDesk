import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import express from 'express';
import type { AuthRequest } from '../../middleware/auth.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'tenant_portal_isolation_test_unused';
process.env.SQL_USER = 'tenant_portal_isolation_test_unused';
process.env.SQL_PASSWORD = 'tenant_portal_isolation_test_unused';

const [{ schema }, { createTenantPortalRouter, fetchScopedComplaintComments }] = await Promise.all([
  import('../../db/index.ts'),
  import('./tenantPortal.ts'),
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

function makeFakeTenantRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 100,
    organizationId: 1,
    propertyId: 10,
    userId: 10,
    bedId: 50,
    name: 'Tenant A',
    email: 'tenanta@example.test',
    phone: '9876543210',
    photoUrl: null,
    status: 'ACTIVE',
    joinDate: '2026-01-01',
    leaveDate: null,
    monthlyRent: 8000,
    securityDeposit: 16000,
    depositStatus: 'HELD',
    depositDeductions: 0,
    depositSettlementNote: null,
    occupation: 'Student',
    companyOrCollege: 'NIT',
    permanentAddress: 'Hyderabad',
    emergencyContactName: 'Parent A',
    emergencyContactRelation: 'Mother',
    emergencyContactPhone: '9876543211',
    idType: 'Aadhaar',
    idNumberMasked: 'XXXX-XXXX-1234',
    idDocumentUrl: null,
    kycVerifiedStatus: 'PENDING',
    dateOfBirth: null,
    noticeRequestedAt: null,
    linkCodeHash: 'secret-hash-must-not-leak',
    deletedAt: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

interface RecordedQuery {
  op: 'select' | 'update' | 'insert';
  table: unknown;
  whereSql: string | null;
  whereParams: unknown[];
}

function createFakePortalDb(fixture: {
  tenants: Array<ReturnType<typeof makeFakeTenantRow>>;
  complaints: Array<Record<string, unknown>>;
  complaintComments: Array<Record<string, unknown>>;
  organizations?: Array<Record<string, unknown>>;
  properties?: Array<Record<string, unknown>>;
  beds?: Array<Record<string, unknown>>;
  rooms?: Array<Record<string, unknown>>;
  invoices?: Array<Record<string, unknown>>;
  payments?: Array<Record<string, unknown>>;
  notices?: Array<Record<string, unknown>>;
  moveOutRequests?: Array<Record<string, unknown>>;
  inAppNotifications?: Array<Record<string, unknown>>;
}) {
  const recordedQueries: RecordedQuery[] = [];
  const organizations = fixture.organizations ?? [
    {
      id: 1,
      name: 'Sunrise PG',
      upiId: 'pg@upi',
      upiPayeeName: 'Sunrise',
      phone: '9000000000',
      email: 'pg@example.test',
      address: 'MG Road',
      noticePeriodDays: 30,
      bankDetails: '',
      paymentInstructions: '',
      gstin: '',
      gstRatePct: 0,
    },
  ];
  const properties = fixture.properties ?? [
    {
      id: 10,
      organizationId: 1,
      name: 'Block A',
      address: '12 Road',
      locality: 'Madhapur',
      city: 'Hyderabad',
      contactName: 'Owner',
      contactPhone: '9000000000',
    },
  ];
  const beds = fixture.beds ?? [{ id: 50, roomId: 500, organizationId: 1, propertyId: 10, bedLabel: 'A-101-1' }];
  const rooms = fixture.rooms ?? [{ id: 500, organizationId: 1, propertyId: 10, roomNumber: '101', roomType: 'DOUBLE' }];
  const invoices = fixture.invoices ?? [];
  const payments = fixture.payments ?? [];
  const notices = fixture.notices ?? [];
  const moveOutRequests = fixture.moveOutRequests ?? [];
  const inAppNotifications = fixture.inAppNotifications ?? [];
  let nextMoveOutId = 900;

  const matchesTenantWhere = (t: ReturnType<typeof makeFakeTenantRow>, compiled: { sql: string; params: unknown[] } | null) => {
    if (!compiled) return true;
    if (compiled.sql.includes('"tenants"."deleted_at" is null') && t.deletedAt !== null) {
      return false;
    }
    if (compiled.sql.includes('"tenants"."user_id" =') && compiled.sql.includes('"tenants"."organization_id" =')) {
      return t.userId === compiled.params[0] && t.organizationId === compiled.params[1];
    }
    if (compiled.sql.includes('"tenants"."user_id" =')) {
      return t.userId === compiled.params[0];
    }
    if (compiled.sql.includes('"tenants"."id" =') && compiled.sql.includes('"tenants"."organization_id" =')) {
      return t.id === compiled.params[0] && t.organizationId === compiled.params[1];
    }
    return compiled.params.includes(t.id);
  };

  const queryExecutor = {
    select() {
      let targetTable: unknown = null;
      let whereExpr: unknown = null;

      const execute = async () => {
        const compiled = whereExpr ? pgDialect.sqlToQuery(whereExpr as never) : null;
        recordedQueries.push({
          op: 'select',
          table: targetTable,
          whereSql: compiled?.sql ?? null,
          whereParams: compiled?.params ?? [],
        });

        if (targetTable === schema.tenants) {
          return fixture.tenants.filter((t) => matchesTenantWhere(t, compiled));
        }
        if (targetTable === schema.organizations) {
          return organizations.filter((o) => (compiled ? compiled.params.includes(o.id) : true));
        }
        if (targetTable === schema.properties) {
          return properties.filter((p) => {
            if (!compiled) return true;
            if (compiled.sql.includes('"properties"."organization_id" =')) {
              return compiled.params.includes(p.id) && compiled.params.includes(p.organizationId);
            }
            return compiled.params.includes(p.id);
          });
        }
        if (targetTable === schema.beds) {
          return beds.filter((b) => {
            if (!compiled) return true;
            if (compiled.sql.includes('"beds"."organization_id" =')) {
              return compiled.params.includes(b.id) && compiled.params.includes(b.organizationId);
            }
            return compiled.params.includes(b.id);
          });
        }
        if (targetTable === schema.rooms) {
          return rooms.filter((r) => {
            if (!compiled) return true;
            if (compiled.sql.includes('"rooms"."organization_id" =')) {
              return compiled.params.includes(r.id) && compiled.params.includes(r.organizationId);
            }
            return compiled.params.includes(r.id);
          });
        }
        if (targetTable === schema.invoices) {
          return invoices.filter((inv) => {
            if (!compiled) return true;
            if (compiled.sql.includes('"invoices"."id" =')) {
              return (
                inv.id === compiled.params[0] &&
                compiled.params.includes(inv.tenantId) &&
                compiled.params.includes(inv.organizationId)
              );
            }
            return inv.tenantId === compiled.params[0] && inv.organizationId === compiled.params[1];
          });
        }
        if (targetTable === schema.payments) {
          return payments.filter((p) => {
            if (!compiled) return true;
            if (compiled.sql.includes('"payments"."invoice_id" =')) {
              return (
                p.invoiceId === compiled.params[0] &&
                p.organizationId === compiled.params[1] &&
                p.tenantId === compiled.params[2] &&
                (!compiled.sql.includes('"payments"."approval_status" =') || p.approvalStatus === compiled.params[3])
              );
            }
            return p.tenantId === compiled.params[0] && p.organizationId === compiled.params[1];
          });
        }
        if (targetTable === schema.notices) {
          return notices.filter((n) => {
            if (!compiled) return true;
            if (compiled.sql.includes('"notices"."archived_at" is null') && n.archivedAt !== null) {
              return false;
            }
            if (n.organizationId !== compiled.params[0]) {
              return false;
            }
            if (compiled.sql.includes('"notices"."property_id" is null')) {
              return n.propertyId === null || n.propertyId === compiled.params[1];
            }
            return true;
          });
        }
        if (targetTable === schema.moveOutRequests) {
          return moveOutRequests.filter((m) => {
            if (!compiled) return true;
            const tenantAndOrgOk = m.tenantId === compiled.params[0] && m.organizationId === compiled.params[1];
            if (compiled.sql.includes('"move_out_requests"."status" in')) {
              return tenantAndOrgOk && compiled.params.slice(2).includes(m.status);
            }
            return tenantAndOrgOk;
          });
        }
        if (targetTable === schema.inAppNotifications) {
          return inAppNotifications.filter((n) => {
            if (!compiled) return true;
            const orgOk = n.organizationId === compiled.params[0];
            const userOk = n.userId === compiled.params[1];
            const tenantIds = compiled.params.slice(2);
            return orgOk && userOk && tenantIds.includes(n.tenantId);
          });
        }
        if (targetTable === schema.complaints) {
          return fixture.complaints.filter((c) => {
            if (!compiled) return true;
            if (compiled.sql.includes('"complaints"."id" =')) {
              return (
                compiled.params.includes(c.id) &&
                compiled.params.includes(c.tenantId) &&
                compiled.params.includes(c.organizationId)
              );
            }
            return compiled.params.includes(c.tenantId) && compiled.params.includes(c.organizationId);
          });
        }
        if (targetTable === schema.complaintComments) {
          return fixture.complaintComments.filter((cm) => {
            if (!compiled) return true;
            const orgOk = compiled.params[0] === cm.organizationId;
            const complaintIdParams = compiled.params.slice(1);
            return orgOk && complaintIdParams.includes(cm.complaintId);
          });
        }
        return [];
      };

      const builder = {
        from(table: unknown) {
          targetTable = table;
          return builder;
        },
        where(expr: unknown) {
          whereExpr = expr;
          return builder;
        },
        orderBy() {
          return builder;
        },
        for() {
          return builder;
        },
        limit() {
          return execute();
        },
        then(resolve: (val: unknown[]) => unknown, reject?: (err: unknown) => unknown) {
          return execute().then(resolve, reject);
        },
      };

      return builder;
    },

    update(table: unknown) {
      let setValues: Record<string, unknown> = {};
      let whereExpr: unknown = null;

      const execute = async () => {
        const compiled = whereExpr ? pgDialect.sqlToQuery(whereExpr as never) : null;
        recordedQueries.push({
          op: 'update',
          table,
          whereSql: compiled?.sql ?? null,
          whereParams: compiled?.params ?? [],
        });

        if (table === schema.inAppNotifications) {
          const updated: Array<Record<string, unknown>> = [];
          for (const n of inAppNotifications) {
            if (
              !compiled ||
              (n.id === compiled.params[0] &&
                n.organizationId === compiled.params[1] &&
                n.userId === compiled.params[2] &&
                compiled.params.slice(3).includes(n.tenantId))
            ) {
              Object.assign(n, setValues);
              updated.push(n);
            }
          }
          return updated;
        }

        if (table === schema.tenants) {
          const updated: Array<Record<string, unknown>> = [];
          for (const t of fixture.tenants) {
            if (matchesTenantWhere(t, compiled)) {
              Object.assign(t, setValues);
              updated.push({ ...t });
            }
          }
          return updated;
        }

        return [];
      };

      const builder = {
        set(vals: Record<string, unknown>) {
          setValues = vals;
          return builder;
        },
        where(expr: unknown) {
          whereExpr = expr;
          return builder;
        },
        returning() {
          return execute();
        },
        then(resolve: (val: unknown[]) => unknown, reject?: (err: unknown) => unknown) {
          return execute().then(resolve, reject);
        },
      };

      return builder;
    },

    insert(table: unknown) {
      let insertValues: Record<string, unknown> = {};

      const execute = async () => {
        recordedQueries.push({
          op: 'insert',
          table,
          whereSql: null,
          whereParams: [],
        });

        if (table === schema.moveOutRequests) {
          const row = {
            id: ++nextMoveOutId,
            ownerNote: '',
            reviewedByUserId: null,
            reviewedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            ...insertValues,
          };
          moveOutRequests.push(row);
          return [row];
        }

        return [{ id: 1, ...insertValues }];
      };

      const builder = {
        values(vals: Record<string, unknown>) {
          insertValues = vals;
          return builder;
        },
        returning() {
          return execute();
        },
        then(resolve: (val: unknown[]) => unknown, reject?: (err: unknown) => unknown) {
          return execute().then(resolve, reject);
        },
      };

      return builder;
    },
  };

  const fakeDb = {
    ...queryExecutor,
    async transaction<T>(fn: (tx: typeof queryExecutor) => Promise<T>): Promise<T> {
      return fn(queryExecutor);
    },
  };

  return { fakeDb, recordedQueries };
}

test('fetchScopedComplaintComments short-circuits on empty complaintIds and scopes DB query by organizationId and complaintId', async () => {
  const { fakeDb, recordedQueries } = createFakePortalDb({
    tenants: [],
    complaints: [],
    complaintComments: [
      { id: 1, organizationId: 1, complaintId: 101, body: 'Tenant A comment 1', createdAt: new Date() },
      { id: 2, organizationId: 1, complaintId: 102, body: 'Tenant A comment 2', createdAt: new Date() },
      { id: 3, organizationId: 1, complaintId: 202, body: 'Tenant B secret comment', createdAt: new Date() },
      { id: 4, organizationId: 2, complaintId: 101, body: 'Other org comment', createdAt: new Date() },
    ],
  });

  // 1. Zero complaints -> zero DB queries executed, zero other-tenant comments returned
  const emptyResult = await fetchScopedComplaintComments(1, [], fakeDb as never);
  assert.deepEqual(emptyResult, []);
  assert.equal(recordedQueries.length, 0);

  // 2. Tenant has complaint [101] -> query filters by organization_id = $1 AND complaint_id in ($2)
  const scopedResult = await fetchScopedComplaintComments(1, [101], fakeDb as never);
  assert.equal(recordedQueries.length, 1);
  const q = recordedQueries[0]!;
  assert.equal(q.table, schema.complaintComments);
  assert.ok(q.whereSql?.includes('"complaint_comments"."organization_id" = $1'));
  assert.ok(q.whereSql?.includes('"complaint_comments"."complaint_id" in ($2)'));
  assert.deepEqual(q.whereParams, [1, 101]);
  assert.equal(scopedResult.length, 1);
  assert.equal(scopedResult[0]?.body, 'Tenant A comment 1');

  // 3. Tenant has multiple complaints [101, 102] -> query filters by organization_id = $1 AND complaint_id in ($2, $3)
  const multiResult = await fetchScopedComplaintComments(1, [101, 102], fakeDb as never);
  assert.equal(recordedQueries.length, 2);
  const q2 = recordedQueries[1]!;
  assert.equal(q2.table, schema.complaintComments);
  assert.ok(q2.whereSql?.includes('"complaint_comments"."organization_id" = $1'));
  assert.ok(q2.whereSql?.includes('"complaint_comments"."complaint_id" in ($2, $3)'));
  assert.deepEqual(q2.whereParams, [1, 101, 102]);
  assert.deepEqual(
    multiResult.map((r) => r.body),
    ['Tenant A comment 1', 'Tenant A comment 2'],
  );
});

test('GET /api/tenant/overview skips complaintComments query when tenant has 0 complaints and never leaks same-org tenant comments', async () => {
  const { fakeDb, recordedQueries } = createFakePortalDb({
    tenants: [makeFakeTenantRow({ id: 100, userId: 10, organizationId: 1 })],
    complaints: [
      { id: 202, organizationId: 1, propertyId: 10, tenantId: 200, title: 'Tenant B issue', status: 'OPEN', createdAt: new Date() },
    ],
    complaintComments: [
      { id: 11, organizationId: 1, complaintId: 202, body: 'Confidential comment for Tenant B', createdAt: new Date() },
    ],
  });

  const app = express();
  app.use(
    '/api/tenant',
    createTenantPortalRouter({
      db: fakeDb as never,
      authenticate: (req: AuthRequest, _res, next) => {
        req.user = {
          id: 10,
          organizationId: 1,
          name: 'Tenant A',
          email: 'tenanta@example.test',
          phone: '9876543210',
          role: 'TENANT',
          assignedPropertyIds: [10],
        };
        next();
      },
    }),
  );

  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/tenant/overview`);
    assert.equal(res.status, 200);
    const bodyText = await res.text();
    assert.ok(!bodyText.includes('Confidential comment for Tenant B'));
    const body = JSON.parse(bodyText) as { complaints: unknown[] };
    assert.deepEqual(body.complaints, []);

    const commentQueries = recordedQueries.filter((q) => q.table === schema.complaintComments);
    assert.equal(commentQueries.length, 0);
  } finally {
    await closeServer(server);
  }
});

test('GET /api/tenant/overview queries only [C1] complaintComments and excludes same-org [C2] comments, while blocking cross-tenant comment post', async () => {
  const { fakeDb, recordedQueries } = createFakePortalDb({
    tenants: [makeFakeTenantRow({ id: 100, userId: 10, organizationId: 1 })],
    complaints: [
      { id: 101, organizationId: 1, propertyId: 10, tenantId: 100, title: 'My leaky tap', status: 'OPEN', createdAt: new Date() },
      { id: 202, organizationId: 1, propertyId: 10, tenantId: 200, title: 'Tenant B complaint', status: 'OPEN', createdAt: new Date() },
    ],
    complaintComments: [
      { id: 1, organizationId: 1, complaintId: 101, body: 'Plumber scheduled for Tenant A', createdAt: new Date() },
      { id: 2, organizationId: 1, complaintId: 202, body: 'Tenant B private room note', createdAt: new Date() },
    ],
  });

  const app = express();
  app.use(express.json());
  app.use(
    '/api/tenant',
    createTenantPortalRouter({
      db: fakeDb as never,
      authenticate: (req: AuthRequest, _res, next) => {
        req.user = {
          id: 10,
          organizationId: 1,
          name: 'Tenant A',
          email: 'tenanta@example.test',
          phone: '9876543210',
          role: 'TENANT',
          assignedPropertyIds: [10],
        };
        next();
      },
    }),
  );

  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/tenant/overview`);
    assert.equal(res.status, 200);
    const bodyText = await res.text();
    assert.ok(bodyText.includes('Plumber scheduled for Tenant A'));
    assert.ok(!bodyText.includes('Tenant B private room note'));
    assert.ok(!bodyText.includes('secret-hash-must-not-leak'));

    const body = JSON.parse(bodyText) as {
      complaints: Array<{ id: number; comments: Array<{ id: number; complaintId: number; body: string }> }>;
    };
    assert.equal(body.complaints.length, 1);
    assert.equal(body.complaints[0]?.id, 101);
    assert.equal(body.complaints[0]?.comments.length, 1);
    assert.equal(body.complaints[0]?.comments[0]?.body, 'Plumber scheduled for Tenant A');

    const commentQueries = recordedQueries.filter((q) => q.table === schema.complaintComments);
    assert.equal(commentQueries.length, 1);
    assert.ok(commentQueries[0]?.whereSql?.includes('"complaint_comments"."organization_id" = $1'));
    assert.ok(commentQueries[0]?.whereSql?.includes('"complaint_comments"."complaint_id" in ($2)'));
    assert.deepEqual(commentQueries[0]?.whereParams, [1, 101]);

    // Posting a comment to Tenant B's complaint 202 is rejected 404
    const crossPost = await fetch(`${baseUrl}/api/tenant/complaints/202/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: 'Attempted cross-tenant comment' }),
    });
    assert.equal(crossPost.status, 404);
  } finally {
    await closeServer(server);
  }
});

function createAuthedTestApp(
  fakeDb: unknown,
  userOverrides: Partial<NonNullable<AuthRequest['user']>> = {},
) {
  const app = express();
  app.use(express.json());
  app.use(
    '/api/tenant',
    createTenantPortalRouter({
      db: fakeDb as never,
      auditLogger: async () => {},
      authenticate: (req: AuthRequest, _res, next) => {
        req.user = {
          id: 10,
          organizationId: 1,
          name: 'Tenant A',
          email: 'tenanta@example.test',
          phone: '9876543210',
          role: 'TENANT',
          assignedPropertyIds: [10],
          ...userOverrides,
        };
        next();
      },
    }),
  );
  return app;
}

test('GET /api/tenant/overview excludes another tenant invoices/payments/moveOutRequests, archived notices, and other-property notices', async () => {
  const { fakeDb, recordedQueries } = createFakePortalDb({
    tenants: [
      makeFakeTenantRow({ id: 100, userId: 10, organizationId: 1, propertyId: 10, bedId: 50 }),
      makeFakeTenantRow({ id: 200, userId: 20, organizationId: 1, propertyId: 20, bedId: 60, name: 'Tenant B' }),
    ],
    complaints: [],
    complaintComments: [],
    invoices: [
      {
        id: 701,
        organizationId: 1,
        propertyId: 10,
        tenantId: 100,
        invoiceNumber: 'INV-A-001',
        periodMonth: 11,
        periodYear: 2026,
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        items: [{ label: 'Monthly Rent', type: 'RENT', amount: 8000 }],
        amount: 8000,
        paidAmount: 8000,
        dueDate: '2026-11-05',
        status: 'PAID',
        createdAt: new Date('2026-11-01T00:00:00Z'),
      },
      {
        id: 702,
        organizationId: 1,
        propertyId: 10,
        tenantId: 200,
        invoiceNumber: 'INV-B-SECRET',
        periodMonth: 11,
        periodYear: 2026,
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        items: [{ label: 'Monthly Rent', type: 'RENT', amount: 9500 }],
        amount: 9500,
        paidAmount: 0,
        dueDate: '2026-11-05',
        status: 'UNPAID',
        createdAt: new Date('2026-11-01T00:00:00Z'),
      },
    ],
    payments: [
      {
        id: 801,
        organizationId: 1,
        invoiceId: 701,
        tenantId: 100,
        amount: 8000,
        method: 'UPI',
        reference: 'UTR-TENANT-A',
        approvalStatus: 'APPROVED',
        paidAt: '2026-11-02',
        createdAt: new Date('2026-11-02T00:00:00Z'),
      },
      {
        id: 802,
        organizationId: 1,
        invoiceId: 702,
        tenantId: 200,
        amount: 9500,
        method: 'UPI',
        reference: 'UTR-TENANT-B-SECRET',
        approvalStatus: 'APPROVED',
        paidAt: '2026-11-02',
        createdAt: new Date('2026-11-02T00:00:00Z'),
      },
    ],
    notices: [
      { id: 301, organizationId: 1, propertyId: null, title: 'Org-wide water maintenance', body: 'All blocks', pinned: true, archivedAt: null, createdAt: new Date() },
      { id: 302, organizationId: 1, propertyId: 10, title: 'Block A gate timing', body: 'Block A only', pinned: false, archivedAt: null, createdAt: new Date() },
      { id: 303, organizationId: 1, propertyId: 20, title: 'Block B private notice', body: 'Other property', pinned: false, archivedAt: null, createdAt: new Date() },
      { id: 304, organizationId: 1, propertyId: 10, title: 'Archived old notice', body: 'Expired', pinned: false, archivedAt: new Date('2026-10-01T00:00:00Z'), createdAt: new Date() },
      { id: 305, organizationId: 2, propertyId: null, title: 'Other org notice', body: 'Org 2', pinned: false, archivedAt: null, createdAt: new Date() },
    ],
    moveOutRequests: [
      { id: 401, organizationId: 1, propertyId: 10, tenantId: 100, requestedLeaveDate: '2026-12-31', reason: 'Graduating', status: 'SUBMITTED', createdAt: new Date() },
      { id: 402, organizationId: 1, propertyId: 10, tenantId: 200, requestedLeaveDate: '2026-12-25', reason: 'Tenant B secret move-out', status: 'SUBMITTED', createdAt: new Date() },
    ],
  });

  const app = createAuthedTestApp(fakeDb);
  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/tenant/overview`);
    assert.equal(res.status, 200);
    const bodyText = await res.text();
    assert.ok(!bodyText.includes('INV-B-SECRET'));
    assert.ok(!bodyText.includes('UTR-TENANT-B-SECRET'));
    assert.ok(!bodyText.includes('Block B private notice'));
    assert.ok(!bodyText.includes('Archived old notice'));
    assert.ok(!bodyText.includes('Other org notice'));
    assert.ok(!bodyText.includes('Tenant B secret move-out'));
    assert.ok(!bodyText.includes('secret-hash-must-not-leak'));

    const body = JSON.parse(bodyText) as {
      invoices: Array<{ invoiceNumber: string }>;
      payments: Array<{ reference: string }>;
      notices: Array<{ title: string }>;
      moveOutRequests: Array<{ reason: string }>;
    };
    assert.deepEqual(body.invoices.map((i) => i.invoiceNumber), ['INV-A-001']);
    assert.deepEqual(body.payments.map((p) => p.reference), ['UTR-TENANT-A']);
    assert.deepEqual(body.notices.map((n) => n.title), ['Org-wide water maintenance', 'Block A gate timing']);
    assert.deepEqual(body.moveOutRequests.map((m) => m.reason), ['Graduating']);

    const propQuery = recordedQueries.find((q) => q.table === schema.properties);
    const bedQuery = recordedQueries.find((q) => q.table === schema.beds);
    const roomQuery = recordedQueries.find((q) => q.table === schema.rooms);
    assert.ok(propQuery?.whereSql?.includes('"properties"."organization_id" ='));
    assert.ok(bedQuery?.whereSql?.includes('"beds"."organization_id" ='));
    assert.ok(roomQuery?.whereSql?.includes('"rooms"."organization_id" ='));
  } finally {
    await closeServer(server);
  }
});

test('GET /api/tenant/invoices/:id/receipt.pdf rejects invalid ID with 400 and cross-tenant/cross-org invoices with 404', async () => {
  const { fakeDb } = createFakePortalDb({
    tenants: [
      makeFakeTenantRow({ id: 100, userId: 10, organizationId: 1, propertyId: 10, bedId: 50 }),
      makeFakeTenantRow({ id: 200, userId: 20, organizationId: 1, propertyId: 10, bedId: 51, name: 'Tenant B' }),
    ],
    complaints: [],
    complaintComments: [],
    invoices: [
      {
        id: 701,
        organizationId: 1,
        propertyId: 10,
        tenantId: 100,
        invoiceNumber: 'INV-A-001',
        periodMonth: 11,
        periodYear: 2026,
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        items: [{ label: 'Monthly Rent', type: 'RENT', amount: 8000 }],
        amount: 8000,
        paidAmount: 8000,
        dueDate: '2026-11-05',
        status: 'PAID',
        createdAt: new Date('2026-11-01T00:00:00Z'),
      },
      {
        id: 702,
        organizationId: 1,
        propertyId: 10,
        tenantId: 200,
        invoiceNumber: 'INV-B-001',
        periodMonth: 11,
        periodYear: 2026,
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        items: [{ label: 'Monthly Rent', type: 'RENT', amount: 9000 }],
        amount: 9000,
        paidAmount: 9000,
        dueDate: '2026-11-05',
        status: 'PAID',
        createdAt: new Date('2026-11-01T00:00:00Z'),
      },
      {
        id: 703,
        organizationId: 2,
        propertyId: 10,
        tenantId: 100,
        invoiceNumber: 'INV-ORG2-MISMATCH',
        periodMonth: 11,
        periodYear: 2026,
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        items: [{ label: 'Monthly Rent', type: 'RENT', amount: 7500 }],
        amount: 7500,
        paidAmount: 7500,
        dueDate: '2026-11-05',
        status: 'PAID',
        createdAt: new Date('2026-11-01T00:00:00Z'),
      },
    ],
    payments: [
      {
        id: 801,
        organizationId: 1,
        invoiceId: 701,
        tenantId: 100,
        amount: 8000,
        method: 'UPI',
        reference: 'UTR-A-701',
        approvalStatus: 'APPROVED',
        paidAt: '2026-11-02',
        createdAt: new Date('2026-11-02T00:00:00Z'),
      },
    ],
  });

  const app = createAuthedTestApp(fakeDb);
  const { server, baseUrl } = await startServer(app);
  try {
    const invalidRes = await fetch(`${baseUrl}/api/tenant/invoices/not-an-id/receipt.pdf`);
    assert.equal(invalidRes.status, 400);

    const zeroRes = await fetch(`${baseUrl}/api/tenant/invoices/0/receipt.pdf`);
    assert.equal(zeroRes.status, 400);

    const crossTenantRes = await fetch(`${baseUrl}/api/tenant/invoices/702/receipt.pdf`);
    assert.equal(crossTenantRes.status, 404);

    const crossOrgRes = await fetch(`${baseUrl}/api/tenant/invoices/703/receipt.pdf`);
    assert.equal(crossOrgRes.status, 404);

    const ownRes = await fetch(`${baseUrl}/api/tenant/invoices/701/receipt.pdf`);
    assert.equal(ownRes.status, 200);
    assert.equal(ownRes.headers.get('content-type'), 'application/pdf');
    const pdfBytes = await ownRes.arrayBuffer();
    assert.ok(pdfBytes.byteLength > 100);
  } finally {
    await closeServer(server);
  }
});

test('GET /api/tenant/notifications/inbox & PATCH /api/tenant/notifications/inbox/:id/read isolate notifications by user, org, and non-deleted tenant', async () => {
  const { fakeDb, recordedQueries } = createFakePortalDb({
    tenants: [
      makeFakeTenantRow({ id: 100, userId: 10, organizationId: 1, deletedAt: null }),
      makeFakeTenantRow({ id: 105, userId: 10, organizationId: 1, deletedAt: new Date('2026-09-01T00:00:00Z') }),
      makeFakeTenantRow({ id: 200, userId: 20, organizationId: 1, deletedAt: null, name: 'Tenant B' }),
    ],
    complaints: [],
    complaintComments: [],
    inAppNotifications: [
      { id: 501, organizationId: 1, userId: 10, tenantId: 100, type: 'RENT_REMINDER', title: 'Rent due', body: 'Pay Nov rent', status: 'UNREAD', linkUrl: '/tenant', createdAt: new Date(), readAt: null },
      { id: 502, organizationId: 1, userId: 10, tenantId: 105, type: 'RENT_REMINDER', title: 'Deleted stay notice', body: 'Hidden', status: 'UNREAD', linkUrl: '/tenant', createdAt: new Date(), readAt: null },
      { id: 503, organizationId: 1, userId: 20, tenantId: 200, type: 'RENT_REMINDER', title: 'Tenant B secret notice', body: 'Secret', status: 'UNREAD', linkUrl: '/tenant', createdAt: new Date(), readAt: null },
      { id: 504, organizationId: 2, userId: 10, tenantId: 100, type: 'RENT_REMINDER', title: 'Other org notice', body: 'Org 2', status: 'UNREAD', linkUrl: '/tenant', createdAt: new Date(), readAt: null },
    ],
  });

  const app = createAuthedTestApp(fakeDb);
  const { server, baseUrl } = await startServer(app);
  try {
    const inboxRes = await fetch(`${baseUrl}/api/tenant/notifications/inbox`);
    assert.equal(inboxRes.status, 200);
    const inboxText = await inboxRes.text();
    assert.ok(!inboxText.includes('Deleted stay notice'));
    assert.ok(!inboxText.includes('Tenant B secret notice'));
    assert.ok(!inboxText.includes('Other org notice'));
    const inboxBody = JSON.parse(inboxText) as { notifications: Array<{ id: number; title: string }>; unreadCount: number };
    assert.equal(inboxBody.unreadCount, 1);
    assert.deepEqual(inboxBody.notifications.map((n) => n.id), [501]);

    const tenantLookup = recordedQueries.find((q) => q.op === 'select' && q.table === schema.tenants);
    assert.ok(tenantLookup?.whereSql?.includes('"tenants"."deleted_at" is null'));

    const invalidRead = await fetch(`${baseUrl}/api/tenant/notifications/inbox/invalid/read`, { method: 'PATCH' });
    assert.equal(invalidRead.status, 400);

    const otherTenantRead = await fetch(`${baseUrl}/api/tenant/notifications/inbox/503/read`, { method: 'PATCH' });
    assert.equal(otherTenantRead.status, 404);

    const deletedStayRead = await fetch(`${baseUrl}/api/tenant/notifications/inbox/502/read`, { method: 'PATCH' });
    assert.equal(deletedStayRead.status, 404);

    const otherOrgRead = await fetch(`${baseUrl}/api/tenant/notifications/inbox/504/read`, { method: 'PATCH' });
    assert.equal(otherOrgRead.status, 404);

    const ownRead = await fetch(`${baseUrl}/api/tenant/notifications/inbox/501/read`, { method: 'PATCH' });
    assert.equal(ownRead.status, 200);
    assert.deepEqual(await ownRead.json(), { ok: true });
  } finally {
    await closeServer(server);
  }
});

test('PATCH /api/tenant/profile and POST /api/tenant/move-out-request omit linkCodeHash from JSON responses and enforce organizationId predicates', async () => {
  const { fakeDb, recordedQueries } = createFakePortalDb({
    tenants: [makeFakeTenantRow({ id: 100, userId: 10, organizationId: 1, linkCodeHash: 'secret-hash-must-not-leak' })],
    complaints: [],
    complaintComments: [],
  });

  const app = createAuthedTestApp(fakeDb);
  const { server, baseUrl } = await startServer(app);
  try {
    const patchRes = await fetch(`${baseUrl}/api/tenant/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Tenant A Updated',
        phone: '9876543210',
        occupation: 'Engineer',
        companyOrCollege: 'PGDesk Labs',
        permanentAddress: 'Hyderabad',
        emergencyContactName: 'Parent A',
        emergencyContactRelation: 'Mother',
        emergencyContactPhone: '9876543211',
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchText = await patchRes.text();
    assert.ok(!patchText.includes('secret-hash-must-not-leak'));
    const patchJson = JSON.parse(patchText) as { tenant: Record<string, unknown> };
    assert.equal('linkCodeHash' in patchJson.tenant, false);
    assert.equal(patchJson.tenant.name, 'Tenant A Updated');

    const moveOutRes = await fetch(`${baseUrl}/api/tenant/move-out-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestedLeaveDate: '2027-01-31',
        reason: 'Relocating for new job',
        notes: 'Will hand over keys cleanly',
      }),
    });
    assert.equal(moveOutRes.status, 201);
    const moveOutText = await moveOutRes.text();
    assert.ok(!moveOutText.includes('secret-hash-must-not-leak'));
    const moveOutJson = JSON.parse(moveOutText) as { tenant: Record<string, unknown>; moveOutRequest: { id: number } };
    assert.equal('linkCodeHash' in moveOutJson.tenant, false);
    assert.ok(moveOutJson.moveOutRequest.id > 0);

    const tenantUpdates = recordedQueries.filter((q) => q.op === 'update' && q.table === schema.tenants);
    assert.equal(tenantUpdates.length, 2);
    for (const u of tenantUpdates) {
      assert.ok(u.whereSql?.includes('"tenants"."organization_id" ='));
    }

    const moveOutCheck = recordedQueries.find((q) => q.op === 'select' && q.table === schema.moveOutRequests);
    assert.ok(moveOutCheck?.whereSql?.includes('"move_out_requests"."organization_id" ='));
  } finally {
    await closeServer(server);
  }
});
