import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import type { AuthRequest } from '../../middleware/auth.ts';
import type { ExpenseLedgerRow } from '../expenseLedger.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_PORT = '1';
process.env.SQL_DB_NAME = 'dashboard_http_test_unused';
process.env.SQL_USER = 'dashboard_http_test_unused';
process.env.SQL_PASSWORD = 'dashboard_http_test_unused';

const [{ createDashboardRouter }] = await Promise.all([
  import('./dashboard.ts'),
]);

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

function createFakeDashboardDb() {
  const properties = [
    { id: 1, organizationId: 10, name: 'Sunrise Block A', deletedAt: null },
    { id: 2, organizationId: 10, name: 'Sunrise Block B', deletedAt: null },
  ];
  const beds = [
    { id: 10, organizationId: 10, propertyId: 1, roomId: 100, bedLabel: '101-A', status: 'OCCUPIED', notes: '' },
    { id: 11, organizationId: 10, propertyId: 1, roomId: 100, bedLabel: '101-B', status: 'VACANT', notes: '' },
  ];
  const rooms = [
    { id: 100, organizationId: 10, propertyId: 1, roomNumber: '101' },
  ];
  const tenants = [
    {
      id: 50,
      organizationId: 10,
      propertyId: 1,
      bedId: 10,
      name: 'Ravi Kumar',
      phone: '9876543210',
      status: 'ACTIVE',
      leaveDate: null,
      noticeRequestedAt: null,
      securityDeposit: 10000,
      deletedAt: null,
    },
  ];
  const invoices = [
    {
      id: 200,
      organizationId: 10,
      propertyId: 1,
      tenantId: 50,
      invoiceNumber: 'PGD/2026-27/0001',
      periodYear: 2026,
      periodMonth: 12,
      amount: 10000,
      paidAmount: 8000,
      dueDate: '2026-12-05',
      status: 'PARTIAL',
    },
  ];
  const payments = [
    {
      id: 300,
      organizationId: 10,
      invoiceId: 200,
      tenantId: 50,
      amount: 8000,
      approvalStatus: 'APPROVED',
      createdAt: new Date('2026-12-02T00:00:00Z'),
    },
  ];

  const select = () => ({
    from(table: unknown) {
      const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
      const chain = {
        where() {
          return chain;
        },
        orderBy() {
          return chain;
        },
        then(resolve: (rows: unknown[]) => void) {
          if (tableName === 'properties') return resolve(properties);
          if (tableName === 'beds') return resolve(beds);
          if (tableName === 'rooms') return resolve(rooms);
          if (tableName === 'tenants') return resolve(tenants);
          if (tableName === 'invoices') return resolve(invoices);
          if (tableName === 'payments') return resolve(payments);
          if (tableName === 'complaints' || tableName === 'enquiries') return resolve([]);
          if (tableName === 'expenses') {
            throw new Error('dashboardRouter must NOT query raw schema.expenses directly');
          }
          resolve([]);
        },
      };
      return chain;
    },
  });

  return { select };
}

test('GET /api/dashboard reconciles financialSummary and revenueSeries through listExpenseLedgerRows', async () => {
  const calls: Array<{ orgId: number; propertyIds: number[] }> = [];
  const ledgerRows: ExpenseLedgerRow[] = [
    {
      id: 1,
      organizationId: 10,
      propertyId: 1,
      category: 'ELECTRICITY',
      amount: 1800, // corrected down from original 2500
      originalAmount: 2500,
      expenseDate: '2026-12-03',
      vendor: 'BESCOM',
      note: 'Corrected reading',
      recordedByUserId: 1,
      createdAt: new Date('2026-12-03T00:00:00Z'),
      updatedAt: new Date('2026-12-04T00:00:00Z'),
      status: 'ACTIVE',
      adjustments: [],
    },
    {
      id: 2,
      organizationId: 10,
      propertyId: 1,
      category: 'WATER',
      amount: 0, // reversed from original 1200
      originalAmount: 1200,
      expenseDate: '2026-12-04',
      vendor: 'Tanker',
      note: 'Reversed duplicate',
      recordedByUserId: 1,
      createdAt: new Date('2026-12-04T00:00:00Z'),
      updatedAt: new Date('2026-12-04T00:00:00Z'),
      status: 'REVERSED',
      adjustments: [],
    },
    {
      id: 3,
      organizationId: 10,
      propertyId: 2,
      category: 'INTERNET',
      amount: 900,
      originalAmount: 900,
      expenseDate: '2026-11-15',
      vendor: 'ACT',
      note: 'Nov broadband',
      recordedByUserId: 1,
      createdAt: new Date('2026-11-15T00:00:00Z'),
      updatedAt: new Date('2026-11-15T00:00:00Z'),
      status: 'ACTIVE',
      adjustments: [],
    },
  ];

  const router = createDashboardRouter({
    database: createFakeDashboardDb() as never,
    listExpenses: async (orgId, propertyIds) => {
      calls.push({ orgId, propertyIds });
      const propSet = new Set(propertyIds);
      return ledgerRows.filter((row) => propSet.has(row.propertyId));
    },
    authenticate: (req, _res, next) => {
      (req as AuthRequest).user = {
        id: 1,
        organizationId: 10,
        name: 'Owner',
        email: 'owner@example.com',
        phone: '9876543210',
        role: 'OWNER',
        assignedPropertyIds: [],
        organizationPropertyIds: [1, 2],
      };
      next();
    },
  });

  const app = express();
  app.use('/api/dashboard', router);

  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/dashboard`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      financialSummary: { monthlyIncome: number; monthlyExpenses: number; netProfit: number };
      revenueSeries: Array<{ label: string; expense: number }>;
    };

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { orgId: 10, propertyIds: [1, 2] });

    // Dec 2026 expenses = 1800 (corrected) + 0 (reversed) = 1800 (NOT raw 2500 + 1200 = 3700)
    assert.equal(body.financialSummary.monthlyIncome, 8000);
    assert.equal(body.financialSummary.monthlyExpenses, 1800);
    assert.equal(body.financialSummary.netProfit, 6200);

    const decBucket = body.revenueSeries[body.revenueSeries.length - 1];
    const novBucket = body.revenueSeries[body.revenueSeries.length - 2];
    assert.equal(decBucket.expense, 1800);
    assert.equal(novBucket.expense, 900);

    // Selected property filter passes [1] only
    const filteredRes = await fetch(`${baseUrl}/api/dashboard?propertyId=1`);
    assert.equal(filteredRes.status, 200);
    assert.deepEqual(calls[1], { orgId: 10, propertyIds: [1] });

    // Invalid property filter rejected
    const badFilter = await fetch(`${baseUrl}/api/dashboard?propertyId=abc`);
    assert.equal(badFilter.status, 400);

    // Forbidden property filter rejected
    const forbiddenFilter = await fetch(`${baseUrl}/api/dashboard?propertyId=999`);
    assert.equal(forbiddenFilter.status, 403);
  } finally {
    await closeServer(server);
  }
});
