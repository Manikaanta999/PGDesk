import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import express from 'express';
import { and, eq, inArray } from 'drizzle-orm';
import { createAuthTestDatabasePool } from '../../db/authTestConnection.ts';
import { parseAuthTestDatabaseUrl } from '../../db/authTestDatabase.ts';

const configuredTestUrl = process.env.PGDESK_AUTH_TEST_DATABASE_URL;

if (!configuredTestUrl) {
  test(
    'PostgreSQL expense ledger protects retries, corrections, reversals, authorization, P&L, and rollback',
    { skip: 'Set PGDESK_AUTH_TEST_DATABASE_URL to the dedicated local pgmantra_auth_test database.' },
    () => {}
  );
} else {
  const target = parseAuthTestDatabaseUrl(configuredTestUrl);
  if (
    !target ||
    target.databaseName !== 'pgmantra_auth_test' ||
    target.username !== 'pgmantra_test_user' ||
    !['localhost', '127.0.0.1', '::1'].includes(target.host) ||
    target.port !== 5432
  ) {
    throw new Error('Expense integration tests are restricted to the dedicated local pgmantra_auth_test database.');
  }

  process.env.NODE_ENV = 'test';
  process.env.SESSION_SECRET = randomBytes(32).toString('base64url');
  const authTestPool = createAuthTestDatabasePool();
  if (!Reflect.set(globalThis, '_postgresPool', authTestPool)) {
    throw new Error('Unable to configure the isolated expense test database pool.');
  }

  const [
    { db, schema },
    { operationsRouter },
    { issueUserSession },
    { createExpenseRecord, adjustExpense },
  ] = await Promise.all([
    import('../../db/index.ts'),
    import('./operations.ts'),
    import('../../middleware/auth.ts'),
    import('../expenseLedger.ts'),
  ]);
  const organizationIds: number[] = [];
  const server = express();
  let listeningServer: ReturnType<typeof server.listen> | undefined;

  after(async () => {
    try {
      if (organizationIds.length) {
        await db.delete(schema.auditLogs).where(inArray(schema.auditLogs.organizationId, organizationIds));
        await db
          .delete(schema.expenseAdjustments)
          .where(inArray(schema.expenseAdjustments.organizationId, organizationIds));
        await db.delete(schema.expenses).where(inArray(schema.expenses.organizationId, organizationIds));
        const users = await db
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(inArray(schema.users.organizationId, organizationIds));
        if (users.length) {
          await db.delete(schema.userSessions).where(inArray(schema.userSessions.userId, users.map((user) => user.id)));
        }
        await db.delete(schema.users).where(inArray(schema.users.organizationId, organizationIds));
        await db.delete(schema.properties).where(inArray(schema.properties.organizationId, organizationIds));
        await db.delete(schema.organizations).where(inArray(schema.organizations.id, organizationIds));
      }
    } finally {
      if (listeningServer) {
        await new Promise<void>((resolve, reject) =>
          listeningServer!.close((error) => (error ? reject(error) : resolve()))
        );
      }
      await db.$client.end();
      Reflect.deleteProperty(globalThis, '_postgresPool');
    }
  });

  test(
    'PostgreSQL expense ledger protects retries, corrections, reversals, authorization, P&L, and rollback',
    async () => {
      const nonce = randomUUID();
      const organizations = await db
        .insert(schema.organizations)
        .values([
          { name: `Expense Test A ${nonce}`, slug: `expense-test-a-${nonce}` },
          { name: `Expense Test B ${nonce}`, slug: `expense-test-b-${nonce}` },
        ])
        .returning({ id: schema.organizations.id });
      organizationIds.push(...organizations.map((organization) => organization.id));
      const [organizationA, organizationB] = organizations;

      const properties = await db
        .insert(schema.properties)
        .values([
          {
            organizationId: organizationA.id,
            name: 'Expense Test Property A1',
            slug: `expense-test-a1-${nonce}`,
            address: 'Test address',
            city: 'Test city',
            contactPhone: '9999999991',
          },
          {
            organizationId: organizationA.id,
            name: 'Expense Test Property A2',
            slug: `expense-test-a2-${nonce}`,
            address: 'Test address',
            city: 'Test city',
            contactPhone: '9999999992',
          },
          {
            organizationId: organizationB.id,
            name: 'Expense Test Property B',
            slug: `expense-test-b-${nonce}`,
            address: 'Test address',
            city: 'Test city',
            contactPhone: '9999999993',
          },
        ])
        .returning({ id: schema.properties.id, organizationId: schema.properties.organizationId });
      const propertyA1 = properties.find((property) => property.organizationId === organizationA.id)!;
      const propertyA2 = properties.filter((property) => property.organizationId === organizationA.id)[1];
      const propertyB = properties.find((property) => property.organizationId === organizationB.id)!;

      const users = await db
        .insert(schema.users)
        .values([
          {
            organizationId: organizationA.id,
            name: 'Expense Test Owner A',
            email: `expense-owner-a-${nonce}@example.test`,
            role: 'OWNER',
          },
          {
            organizationId: organizationA.id,
            name: 'Expense Test Manager A',
            email: `expense-manager-a-${nonce}@example.test`,
            role: 'MANAGER',
            assignedPropertyIds: [propertyA1.id],
          },
          {
            organizationId: organizationB.id,
            name: 'Expense Test Owner B',
            email: `expense-owner-b-${nonce}@example.test`,
            role: 'OWNER',
          },
        ])
        .returning({
          id: schema.users.id,
          organizationId: schema.users.organizationId,
          name: schema.users.name,
          email: schema.users.email,
          phone: schema.users.phone,
          role: schema.users.role,
          assignedPropertyIds: schema.users.assignedPropertyIds,
          tokenVersion: schema.users.tokenVersion,
        });
      const [ownerA, managerA, ownerB] = users;

      server.use(express.json());
      server.use('/api', (req, res, next) => {
        if (req.method === 'POST' && req.path === '/expenses' && req.header('x-expense-test-delay') === 'true') {
          const sendJson = res.json.bind(res);
          res.json = (...args: Parameters<typeof res.json>) => {
            setTimeout(() => sendJson(...args), 300);
            return res;
          };
        }
        next();
      });
      server.post('/test/session/:userId', async (req, res) => {
        const user = users.find((candidate) => candidate.id === Number(req.params.userId));
        if (!user) return res.sendStatus(404);
        const issued = await issueUserSession(req, res, {
          id: user.id,
          organizationId: user.organizationId,
          role: user.role,
          tokenVersion: user.tokenVersion,
        });
        return res.json({ token: issued.token });
      });
      server.use('/api', operationsRouter);
      listeningServer = server.listen(0);
      await new Promise<void>((resolve, reject) => {
        listeningServer!.once('listening', resolve);
        listeningServer!.once('error', reject);
      });
      const address = listeningServer.address();
      if (!address || typeof address === 'string') throw new Error('Expense test server did not start.');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      async function tokenFor(userId: number): Promise<string> {
        const response = await fetch(`${baseUrl}/test/session/${userId}`, { method: 'POST' });
        assert.equal(response.status, 200);
        return (await response.json()).token;
      }
      async function postExpense(
        token: string,
        expense: { propertyId: number; amount: number; note: string },
        idempotencyKey: string,
        options: { signal?: AbortSignal; delayResponse?: boolean } = {}
      ): Promise<Response> {
        return fetch(`${baseUrl}/api/expenses`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            ...(options.delayResponse ? { 'x-expense-test-delay': 'true' } : {}),
          },
          signal: options.signal,
          body: JSON.stringify({
            propertyId: expense.propertyId,
            category: 'MAINTENANCE',
            amount: expense.amount,
            expenseDate: '2026-01-15',
            vendor: 'Test vendor',
            note: expense.note,
            idempotencyKey,
          }),
        });
      }
      async function postAdjustment(
        token: string,
        expenseId: number,
        payload: Record<string, unknown>
      ): Promise<Response> {
        return fetch(`${baseUrl}/api/expenses/${expenseId}/adjustments`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }

      const ownerAToken = await tokenFor(ownerA.id);
      const managerAToken = await tokenFor(managerA.id);
      const ownerBToken = await tokenFor(ownerB.id);
      const createKey = randomUUID();
      const createPayload = { propertyId: propertyA1.id, amount: 500, note: 'Concurrent repair' };
      const concurrentResponses = await Promise.all([
        postExpense(ownerAToken, createPayload, createKey),
        postExpense(ownerAToken, createPayload, createKey),
      ]);
      assert.deepEqual(
        concurrentResponses.map((response) => response.status).sort(),
        [200, 201]
      );
      const createdBodies = await Promise.all(concurrentResponses.map((response) => response.json()));
      assert.equal(createdBodies[0].expense.id, createdBodies[1].expense.id);
      assert.equal(createdBodies.filter((body) => body.duplicate).length, 1);
      const createdExpenses = await db
        .select()
        .from(schema.expenses)
        .where(
          and(
            eq(schema.expenses.organizationId, organizationA.id),
            eq(schema.expenses.idempotencyKey, createKey)
          )
        );
      assert.equal(createdExpenses.length, 1);
      const [createdExpense] = createdExpenses;
      assert.ok(createdExpense);
      const createAudits = await db
        .select({ id: schema.auditLogs.id })
        .from(schema.auditLogs)
        .where(
          and(
            eq(schema.auditLogs.organizationId, organizationA.id),
            eq(schema.auditLogs.entityId, String(createdExpense.id)),
            eq(schema.auditLogs.action, 'EXPENSE_RECORDED')
          )
        );
      assert.equal(createAudits.length, 1);

      const retryKey = randomUUID();
      const retryPayload = { propertyId: propertyA1.id, amount: 300, note: 'Timeout retry' };
      const abortController = new AbortController();
      const timeoutRequest = postExpense(ownerAToken, retryPayload, retryKey, {
        signal: abortController.signal,
        delayResponse: true,
      });
      setTimeout(() => abortController.abort(), 50);
      await assert.rejects(timeoutRequest, { name: 'AbortError' });
      let timeoutCommittedExpense: { id: number } | undefined;
      const commitDeadline = Date.now() + 10_000;
      while (!timeoutCommittedExpense && Date.now() < commitDeadline) {
        [timeoutCommittedExpense] = await db
          .select({ id: schema.expenses.id })
          .from(schema.expenses)
          .where(
            and(
              eq(schema.expenses.organizationId, organizationA.id),
              eq(schema.expenses.idempotencyKey, retryKey)
            )
          );
        if (!timeoutCommittedExpense) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.ok(timeoutCommittedExpense, 'Expected the timed-out request to commit before its response was dropped.');
      const retryResponse = await postExpense(ownerAToken, retryPayload, retryKey);
      assert.equal(retryResponse.status, 200);
      assert.equal((await retryResponse.json()).duplicate, true);

      const differentExpenseResponse = await postExpense(
        ownerAToken,
        { propertyId: propertyA1.id, amount: 250, note: 'Separate item' },
        randomUUID()
      );
      assert.equal(differentExpenseResponse.status, 201);
      const differentExpense = (await differentExpenseResponse.json()).expense;

      const conflictingPayload = await postExpense(
        ownerAToken,
        { ...createPayload, amount: 501 },
        createKey
      );
      assert.equal(conflictingPayload.status, 409);

      const correctionKey = randomUUID();
      const correctionBody = {
        type: 'CORRECTION',
        targetAmount: 750,
        reason: 'Corrected receipt total',
        idempotencyKey: correctionKey,
      };
      const correctionResponse = await postAdjustment(ownerAToken, createdExpense.id, correctionBody);
      assert.equal(correctionResponse.status, 201);
      assert.equal((await correctionResponse.json()).currentAmount, 750);
      const repeatedCorrection = await postAdjustment(ownerAToken, createdExpense.id, correctionBody);
      assert.equal(repeatedCorrection.status, 200);
      assert.equal((await repeatedCorrection.json()).duplicate, true);
      const correctionRows = await db
        .select({ id: schema.expenseAdjustments.id })
        .from(schema.expenseAdjustments)
        .where(
          and(
            eq(schema.expenseAdjustments.organizationId, organizationA.id),
            eq(schema.expenseAdjustments.idempotencyKey, correctionKey)
          )
        );
      assert.equal(correctionRows.length, 1);
      const correctionAudits = await db
        .select({ id: schema.auditLogs.id })
        .from(schema.auditLogs)
        .where(
          and(
            eq(schema.auditLogs.organizationId, organizationA.id),
            eq(schema.auditLogs.entityId, String(createdExpense.id)),
            eq(schema.auditLogs.action, 'EXPENSE_CORRECTED')
          )
        );
      assert.equal(correctionAudits.length, 1);

      const reversalBody = {
        type: 'REVERSAL',
        reason: 'Duplicate purchase',
        idempotencyKey: randomUUID(),
      };
      const reversalResponse = await postAdjustment(ownerAToken, differentExpense.id, reversalBody);
      assert.equal(reversalResponse.status, 201);
      assert.equal((await reversalResponse.json()).currentAmount, 0);
      const reversalAudits = await db
        .select({ id: schema.auditLogs.id })
        .from(schema.auditLogs)
        .where(
          and(
            eq(schema.auditLogs.organizationId, organizationA.id),
            eq(schema.auditLogs.entityId, String(differentExpense.id)),
            eq(schema.auditLogs.action, 'EXPENSE_REVERSED')
          )
        );
      assert.equal(reversalAudits.length, 1);

      const crossOrganizationExpenseResponse = await postExpense(
        ownerBToken,
        { propertyId: propertyB.id, amount: 900, note: 'Other organization' },
        randomUUID()
      );
      assert.equal(crossOrganizationExpenseResponse.status, 201);
      const crossOrganizationExpense = (await crossOrganizationExpenseResponse.json()).expense;
      const crossOrganizationAdjustment = await postAdjustment(ownerAToken, crossOrganizationExpense.id, {
        type: 'REVERSAL',
        reason: 'Unauthorized attempt',
        idempotencyKey: randomUUID(),
      });
      assert.equal(crossOrganizationAdjustment.status, 404);

      const crossPropertyExpenseResponse = await postExpense(
        ownerAToken,
        { propertyId: propertyA2.id, amount: 100, note: 'Restricted property' },
        randomUUID()
      );
      assert.equal(crossPropertyExpenseResponse.status, 201);
      const crossPropertyExpense = (await crossPropertyExpenseResponse.json()).expense;
      const crossPropertyAdjustment = await postAdjustment(managerAToken, crossPropertyExpense.id, {
        type: 'REVERSAL',
        reason: 'Unauthorized property attempt',
        idempotencyKey: randomUUID(),
      });
      assert.equal(crossPropertyAdjustment.status, 404);

      const ledgerResponse = await fetch(`${baseUrl}/api/expenses`, {
        headers: { Authorization: `Bearer ${ownerAToken}` },
      });
      assert.equal(ledgerResponse.status, 200);
      const ledger = await ledgerResponse.json();
      const correctedLedgerRow = ledger.expenses.find((expense: { id: number }) => expense.id === createdExpense.id);
      const reversedLedgerRow = ledger.expenses.find((expense: { id: number }) => expense.id === differentExpense.id);
      assert.equal(correctedLedgerRow.amount, 750);
      assert.equal(correctedLedgerRow.originalAmount, 500);
      assert.equal(correctedLedgerRow.adjustments.length, 1);
      assert.equal(correctedLedgerRow.adjustments[0].reason, 'Corrected receipt total');
      assert.equal(reversedLedgerRow.amount, 0);
      assert.equal(reversedLedgerRow.status, 'REVERSED');
      assert.equal(ledger.pnl.find((row: { monthKey: string }) => row.monthKey === '2026-01').expenses, 1150);

      const csvResponse = await fetch(`${baseUrl}/api/reports/pnl.csv`, {
        headers: { Authorization: `Bearer ${ownerAToken}` },
      });
      assert.equal(csvResponse.status, 200);
      assert.match(await csvResponse.text(), /,1150,-1150(?:\r?\n|$)/);

      const rollbackKey = randomUUID();
      const auditEventsBeforeRollback = await db
        .select({ id: schema.auditLogs.id })
        .from(schema.auditLogs)
        .where(
          and(
            eq(schema.auditLogs.organizationId, organizationA.id),
            eq(schema.auditLogs.action, 'EXPENSE_RECORDED')
          )
        );
      const actor = {
        id: ownerA.id,
        organizationId: ownerA.organizationId,
        name: ownerA.name,
        email: ownerA.email,
        phone: ownerA.phone,
        role: ownerA.role,
        assignedPropertyIds: ownerA.assignedPropertyIds,
        organizationPropertyIds: [propertyA1.id, propertyA2.id],
        tokenVersion: ownerA.tokenVersion,
      };
      const failAudit = async () => {
        throw new Error('Expected test audit failure');
      };
      await assert.rejects(
        createExpenseRecord(
          {
            actor,
            expense: {
              propertyId: propertyA1.id,
              category: 'MAINTENANCE',
              amount: 125,
              expenseDate: '2026-01-15',
              vendor: 'Test vendor',
              note: 'Rollback check',
            },
            idempotencyKey: rollbackKey,
          },
          db,
          failAudit
        ),
        /Expected test audit failure/
      );
      const rolledBackExpenses = await db
        .select({ id: schema.expenses.id })
        .from(schema.expenses)
        .where(
          and(
            eq(schema.expenses.organizationId, organizationA.id),
            eq(schema.expenses.idempotencyKey, rollbackKey)
          )
        );
      assert.equal(rolledBackExpenses.length, 0);
      const auditEventsAfterRollback = await db
        .select({ id: schema.auditLogs.id })
        .from(schema.auditLogs)
        .where(
          and(
            eq(schema.auditLogs.organizationId, organizationA.id),
            eq(schema.auditLogs.action, 'EXPENSE_RECORDED')
          )
        );
      assert.equal(auditEventsAfterRollback.length, auditEventsBeforeRollback.length);

      const rollbackAdjustmentKey = randomUUID();
      await assert.rejects(
        adjustExpense(
          {
            actor,
            expenseId: createdExpense.id,
            allowedPropertyIds: [propertyA1.id, propertyA2.id],
            adjustment: {
              type: 'CORRECTION',
              targetAmount: 800,
              reason: 'Rollback adjustment',
              idempotencyKey: rollbackAdjustmentKey,
            },
          },
          db,
          failAudit
        ),
        /Expected test audit failure/
      );
      const rolledBackAdjustments = await db
        .select({ id: schema.expenseAdjustments.id })
        .from(schema.expenseAdjustments)
        .where(
          and(
            eq(schema.expenseAdjustments.organizationId, organizationA.id),
            eq(schema.expenseAdjustments.idempotencyKey, rollbackAdjustmentKey)
          )
        );
      assert.equal(rolledBackAdjustments.length, 0);
      const finalLedgerResponse = await fetch(`${baseUrl}/api/expenses`, {
        headers: { Authorization: `Bearer ${ownerAToken}` },
      });
      const finalLedger = await finalLedgerResponse.json();
      assert.equal(
        finalLedger.expenses.find((expense: { id: number }) => expense.id === createdExpense.id).amount,
        750
      );
    }
  );
}
