import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { parseAuthTestDatabaseUrl } from '../../db/authTestDatabase.ts';

const configuredUrl = process.env.PGDESK_AUTH_TEST_DATABASE_URL;
const target = parseAuthTestDatabaseUrl(configuredUrl);

if (!configuredUrl) {
  test('owner-to-tenant rent workflow uses only the approved local PostgreSQL fixture', {
    skip: 'Set the dedicated local PGMantra auth-test environment before running this integration test.',
  }, () => {});
} else {
  if (
    !target || target.host !== '127.0.0.1' || target.port !== 5432 ||
    target.databaseName !== 'pgmantra_auth_test' || target.username !== 'pgmantra_test_user'
  ) {
    throw new Error('Owner-to-tenant integration tests require the exact approved local fixture.');
  }
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.PGDESK_AUTH_TEST_MODE !== 'true' ||
    process.env.VITE_PGDESK_AUTH_TEST_MODE !== 'true' ||
    process.env.PGDESK_AUTH_TEST_CONNECTION_MODE !== 'local-no-tls' ||
    process.env.PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL !== 'true'
  ) {
    throw new Error('Owner-to-tenant integration tests require all local auth-test and no-TLS safeguards.');
  }

  process.env.NODE_ENV = 'test';
  process.env.SESSION_SECRET = randomUUID() + randomUUID();
  process.env.SUBSCRIPTIONS_ENABLED = 'false';

  const { createAuthTestDatabasePool } = await import('../../db/authTestConnection.ts');
  const testPool = createAuthTestDatabasePool();
  if (!Reflect.set(globalThis, '_postgresPool', testPool)) {
    throw new Error('Unable to configure the approved local workflow test pool.');
  }

  const [{ signSessionToken, hashToken }, { createInvitation }, { db, schema }, { propertiesRouter }, { tenantsRouter }, { invitationsRouter }, { billingRouter }, { tenantPortalRouter }] = await Promise.all([
    import('../../lib/security.ts'),
    import('../invitations.ts'),
    import('../../db/index.ts'),
    import('./properties.ts'),
    import('./tenants.ts'),
    import('./invitations.ts'),
    import('./billing.ts'),
    import('./tenantPortal.ts'),
  ]);

  const organizationIds: number[] = [];
  const fixtureUsers: number[] = [];
  const invitationRateLimitHashes: string[] = [];
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/properties', propertiesRouter);
  app.use('/api/tenants', tenantsRouter);
  app.use('/api/invitations', invitationsRouter);
  app.use('/api/billing', billingRouter);
  app.use('/api/tenant', tenantPortalRouter);

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not start workflow integration server.');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  async function createFixtureUser(organizationId: number, role: 'OWNER' | 'TENANT', name: string, email: string) {
    const [user] = await db.insert(schema.users).values({
      organizationId, name, email, role, assignedPropertyIds: [],
    }).returning();
    fixtureUsers.push(user.id);
    const sessionId = randomUUID();
    await db.insert(schema.userSessions).values({ userId: user.id, sessionId, ipAddress: '127.0.0.1' });
    return signSessionToken({
      userId: user.id, organizationId, role, tv: user.tokenVersion, sid: sessionId, am: 'SESSION',
    });
  }

  async function request(path: string, token: string | undefined, method = 'GET', body?: unknown) {
    return fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  after(async () => {
    try {
      if (organizationIds.length) {
        await db.delete(schema.auditLogs).where(inArray(schema.auditLogs.organizationId, organizationIds));
        await db.delete(schema.invitations).where(inArray(schema.invitations.organizationId, organizationIds));
        await db.delete(schema.paymentReversals).where(inArray(schema.paymentReversals.organizationId, organizationIds));
        await db.delete(schema.payments).where(inArray(schema.payments.organizationId, organizationIds));
        await db.delete(schema.invoices).where(inArray(schema.invoices.organizationId, organizationIds));
        await db.delete(schema.tenants).where(inArray(schema.tenants.organizationId, organizationIds));
        await db.delete(schema.beds).where(inArray(schema.beds.organizationId, organizationIds));
        await db.delete(schema.rooms).where(inArray(schema.rooms.organizationId, organizationIds));
        await db.delete(schema.floors).where(inArray(schema.floors.organizationId, organizationIds));
        await db.delete(schema.properties).where(inArray(schema.properties.organizationId, organizationIds));
      }
      if (fixtureUsers.length) {
        await db.delete(schema.userSessions).where(inArray(schema.userSessions.userId, fixtureUsers));
        await db.delete(schema.users).where(inArray(schema.users.id, fixtureUsers));
      }
      if (organizationIds.length) await db.delete(schema.organizations).where(inArray(schema.organizations.id, organizationIds));
      if (invitationRateLimitHashes.length) {
        await db.delete(schema.rateLimitBuckets).where(inArray(schema.rateLimitBuckets.keyHash, invitationRateLimitHashes));
      }
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await db.$client.end();
      Reflect.deleteProperty(globalThis, '_postgresPool');
    }
  });

  test('owner-to-tenant admission, invoice, payment review, reversal, isolation, and receipt workflow', async () => {
    // Refuse fixture writes unless the connected PostgreSQL identity is still exact.
    const identity = await db.execute(sql`SELECT host(inet_server_addr()) AS host,
      inet_server_port() AS port, current_database() AS database, current_user AS role`);
    const identityRow = identity.rows[0] as Record<string, unknown>;
    assert.deepEqual(identityRow, {
      host: '127.0.0.1', port: 5432, database: 'pgmantra_auth_test', role: 'pgmantra_test_user',
    });

    const reversalAccess = await db.execute(sql`SELECT
      has_table_privilege(current_user, 'public.payment_reversals', 'SELECT') AS can_select,
      has_table_privilege(current_user, 'public.payment_reversals', 'INSERT') AS can_insert,
      has_table_privilege(current_user, 'public.payment_reversals', 'DELETE') AS can_delete,
      has_sequence_privilege(current_user, 'public.payment_reversals_id_seq', 'USAGE') AS can_use_sequence`);
    assert.deepEqual(reversalAccess.rows[0], {
      can_select: true, can_insert: true, can_delete: true, can_use_sequence: true,
    }, 'fixture role must have payment reversal access before the test creates fixture data');

    const migrationResult = await db.execute(sql`SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations`);
    assert.equal(Number((migrationResult.rows[0] as { count: number }).count), 27, 'fixture must already be at migration 0026');

    const nonce = randomUUID();
    const organizations = await db.insert(schema.organizations).values([
      { name: `Workflow A ${nonce}`, slug: `workflow-a-${nonce}` },
      { name: `Workflow B ${nonce}`, slug: `workflow-b-${nonce}` },
    ]).returning({ id: schema.organizations.id });
    organizationIds.push(...organizations.map((row) => row.id));
    const [organizationA, organizationB] = organizations;
    const ownerToken = await createFixtureUser(organizationA.id, 'OWNER', 'Workflow Owner', `owner-${nonce}@example.test`);
    const otherOwnerToken = await createFixtureUser(organizationB.id, 'OWNER', 'Other Owner', `other-owner-${nonce}@example.test`);

    // Exercise the owner property/floor/room/bed APIs. A new-property logbook activation
    // is a precondition to tenant admission; mark the test property active as fixture setup.
    const propertyResponse = await request('/api/properties', ownerToken, 'POST', {
      name: `Workflow Property ${nonce}`, address: '100 Test Street', locality: 'Test Block', city: 'Test City',
      genderType: 'COED', contactName: 'Workflow Owner', contactPhone: '9876543210', isPublic: false,
    });
    assert.equal(propertyResponse.status, 201);
    const property = (await propertyResponse.json() as { property: { id: number } }).property;
    const floorResponse = await request(`/api/properties/${property.id}/floors`, ownerToken, 'POST', { name: 'Second Floor', floorNumber: 2 });
    assert.equal(floorResponse.status, 201);
    const floor = (await floorResponse.json() as { floor: { id: number } }).floor;
    const roomResponse = await request(`/api/properties/${property.id}/rooms`, ownerToken, 'POST', {
      floorId: floor.id, roomNumber: '201', roomType: 'DOUBLE', isAc: false, attachedBath: true, rentPerBed: 12000, bedCount: 2,
    });
    assert.equal(roomResponse.status, 201);
    const room = await roomResponse.json() as { room: { id: number }; beds: Array<{ id: number }> };
    assert.equal(room.beds.length, 2);
    const badCapacity = await request(`/api/properties/${property.id}/rooms`, ownerToken, 'POST', {
      floorId: floor.id, roomNumber: 'BAD', roomType: 'DOUBLE', isAc: false, attachedBath: false, rentPerBed: 12000, bedCount: 9,
    });
    assert.equal(badCapacity.status, 400);
    await db.update(schema.properties).set({ automationEnabled: true, logbookActivatedAt: new Date(), logbookActivatedByUserId: fixtureUsers[0] })
      .where(and(eq(schema.properties.id, property.id), eq(schema.properties.organizationId, organizationA.id)));

    const admissionBody = {
      name: 'Fictional Resident', phone: '9876501234', email: `resident-${nonce}@example.test`,
      propertyId: property.id, bedId: room.beds[0].id, joinDate: new Date().toISOString().slice(0, 10),
      monthlyRent: 12000, securityDeposit: 24000, idempotencyKey: `admit-${nonce}`,
    };
    const invalidAdmission = await request('/api/tenants', ownerToken, 'POST', { ...admissionBody, bedId: 99999999 });
    assert.equal(invalidAdmission.status, 404);
    const legacyPaidAdmission = await request('/api/tenants', ownerToken, 'POST', {
      ...admissionBody, paymentOption: 'PAYMENT_RECEIVED', initialPaymentAmount: 5000,
    });
    assert.equal(legacyPaidAdmission.status, 400);

    const [admissionA, admissionB] = await Promise.all([
      request('/api/tenants', ownerToken, 'POST', admissionBody),
      request('/api/tenants', ownerToken, 'POST', admissionBody),
    ]);
    assert.deepEqual([admissionA.status, admissionB.status].sort(), [200, 201]);
    const admissionBodies = await Promise.all([admissionA.json(), admissionB.json()]) as Array<{
      tenant: { id: number; bedId: number }; invoice: { id: number; invoiceNumber: string; amount: number; paidAmount: number; status: string } | null;
      payment: unknown; idempotentReplay: boolean;
    }>;
    assert.equal(admissionBodies[0].tenant.id, admissionBodies[1].tenant.id);
    assert.equal(admissionBodies[0].invoice?.paidAmount, 0);
    assert.equal(admissionBodies[0].invoice?.status, 'UNPAID');
    assert.equal(admissionBodies[0].payment, null);
    const tenant = admissionBodies[0].tenant;
    const admissionInvoice = admissionBodies[0].invoice!;
    const [billingSettings] = await db.select({
      gstRatePct: schema.organizations.gstRatePct,
      dueDaysAfterInvoice: schema.organizations.dueDaysAfterInvoice,
    }).from(schema.organizations).where(eq(schema.organizations.id, organizationA.id));
    const { calculateAdmissionInvoice } = await import('../../lib/billing.ts');
    const expectedAdmissionInvoice = calculateAdmissionInvoice({
      monthlyRent: admissionBody.monthlyRent,
      joinDate: admissionBody.joinDate,
      gstRatePct: billingSettings.gstRatePct ?? 0,
      dueDaysAfterInvoice: billingSettings.dueDaysAfterInvoice ?? 5,
      asOfDate: new Date().toISOString().slice(0, 10),
    });
    assert.equal(admissionInvoice.amount, expectedAdmissionInvoice.amount);
    assert.equal(admissionInvoice.invoiceNumber.length > 0, true);
    const occupiedBedDuplicate = await request('/api/tenants', ownerToken, 'POST', {
      ...admissionBody, name: 'Duplicate Resident', idempotencyKey: `other-${nonce}`,
    });
    assert.equal(occupiedBedDuplicate.status, 409);

    // Generate the next billing period through the existing idempotent monthly engine.
    const today = new Date();
    const nextMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1));
    const billingPeriod = { year: nextMonth.getUTCFullYear(), month: nextMonth.getUTCMonth() + 1 };
    const generateBody = { ...billingPeriod, propertyId: property.id, applyLateFees: false };
    const generated = await request('/api/billing/generate', ownerToken, 'POST', generateBody);
    assert.equal(generated.status, 200);
    assert.equal((await generated.json() as { createdCount: number }).createdCount, 1);
    const generatedAgain = await request('/api/billing/generate', ownerToken, 'POST', generateBody);
    assert.equal(generatedAgain.status, 200);
    assert.equal((await generatedAgain.json() as { createdCount: number }).createdCount, 0);
    const invoiceList = await db.select().from(schema.invoices)
      .where(and(eq(schema.invoices.organizationId, organizationA.id), eq(schema.invoices.tenantId, tenant.id)));
    const monthlyInvoice = invoiceList.find((invoice) => invoice.periodYear === billingPeriod.year && invoice.periodMonth === billingPeriod.month)!;
    assert.ok(monthlyInvoice);
    assert.equal(monthlyInvoice.paidAmount, 0);
    assert.equal(admissionInvoice.amount > 0, true);

    // Issue and accept a tenant invitation without calling an email provider.
    const invite = await createInvitation({
      organizationId: organizationA.id, createdByUserId: fixtureUsers[0], actorName: 'Workflow Owner', actorRole: 'OWNER',
      name: 'Fictional Resident', email: admissionBody.email, phone: admissionBody.phone, role: 'TENANT',
      tenantId: tenant.id, assignedPropertyIds: [property.id],
    });
    const accepted = await request('/api/invitations/accept', undefined, 'POST', { token: invite.token, password: 'fictional-test-password' });
    assert.equal(accepted.status, 200);
    const acceptedBody = await accepted.json() as { token?: string; cookieOnly: boolean; user: { id: number; role: string } };
    assert.equal(acceptedBody.user.role, 'TENANT');
    fixtureUsers.push(acceptedBody.user.id);
    const cookieValue = accepted.headers.get('set-cookie')?.split(';')[0]?.replace(/^pgdesk_session=/, '');
    const bearerTenantToken = acceptedBody.token ?? cookieValue;
    assert.ok(bearerTenantToken, 'invitation acceptance must establish a session');

    const wrongAmount = await request('/api/tenant/payments', bearerTenantToken, 'POST', {
      invoiceId: monthlyInvoice.id, amount: monthlyInvoice.amount + 1, reference: `BAD-${nonce}`.slice(0, 6), idempotencyKey: `wrong-${nonce}`,
    });
    assert.equal(wrongAmount.status, 400);
    for (const [label, amount] of [['negative', -1], ['zero', 0], ['fractional', 100.5], ['malformed', 'not-a-number']] as const) {
      const invalidPayment = await request('/api/tenant/payments', bearerTenantToken, 'POST', {
        invoiceId: monthlyInvoice.id, amount, reference: `${label}-${nonce}`.slice(0, 20), idempotencyKey: `${label}-${nonce}`,
      });
      assert.equal(invalidPayment.status, 400, `${label} rent payment must be rejected`);
    }
    const receiptBeforeApproval = await request(`/api/tenant/invoices/${monthlyInvoice.id}/receipt.pdf`, bearerTenantToken);
    assert.equal(receiptBeforeApproval.status, 400);
    const paymentBody = {
      invoiceId: monthlyInvoice.id, amount: Math.max(1, Math.floor(monthlyInvoice.amount / 2)),
      reference: `UTR-${nonce}`, idempotencyKey: `pay-${nonce}`,
    };
    const submitted = await request('/api/tenant/payments', bearerTenantToken, 'POST', paymentBody);
    assert.equal(submitted.status, 201);
    const paymentId = (await submitted.json() as { payment: { id: number; approvalStatus: string } }).payment.id;
    const [pendingPayment] = await db.select().from(schema.payments).where(eq(schema.payments.id, paymentId));
    assert.equal(pendingPayment.approvalStatus, 'PENDING_APPROVAL');
    const duplicateSubmission = await request('/api/tenant/payments', bearerTenantToken, 'POST', paymentBody);
    assert.equal(duplicateSubmission.status, 409);

    const foreignReview = await request(`/api/billing/payments/${paymentId}/review`, otherOwnerToken, 'POST', { decision: 'APPROVE' });
    assert.equal(foreignReview.status, 404);
    const unauthenticatedReceipt = await request(`/api/tenant/invoices/${monthlyInvoice.id}/receipt.pdf`, undefined);
    assert.equal(unauthenticatedReceipt.status, 401);

    // Concurrent duplicate approvals are serialized by row locks and the pending-state CAS.
    const concurrentReviews = await Promise.all([
      request(`/api/billing/payments/${paymentId}/review`, ownerToken, 'POST', { decision: 'APPROVE' }),
      request(`/api/billing/payments/${paymentId}/review`, ownerToken, 'POST', { decision: 'APPROVE' }),
    ]);
    assert.deepEqual(concurrentReviews.map((response) => response.status).sort(), [200, 404]);
    const [approvedInvoice] = await db.select().from(schema.invoices).where(eq(schema.invoices.id, monthlyInvoice.id));
    assert.equal(approvedInvoice.paidAmount, paymentBody.amount);
    const ownerReceipt = await request(`/api/billing/invoices/${monthlyInvoice.id}/receipt.pdf`, ownerToken);
    const tenantReceipt = await request(`/api/tenant/invoices/${monthlyInvoice.id}/receipt.pdf`, bearerTenantToken);
    assert.equal(ownerReceipt.status, 200);
    assert.equal(ownerReceipt.headers.get('content-type'), 'application/pdf');
    assert.equal(tenantReceipt.status, 200);

    const rejectedSubmission = await request('/api/tenant/payments', bearerTenantToken, 'POST', {
      invoiceId: monthlyInvoice.id, amount: 1000, reference: `REJ-${nonce}`, idempotencyKey: `reject-${nonce}`,
    });
    assert.equal(rejectedSubmission.status, 201);
    const rejectedPaymentId = (await rejectedSubmission.json() as { payment: { id: number } }).payment.id;
    const rejected = await request(`/api/billing/payments/${rejectedPaymentId}/review`, ownerToken, 'POST', { decision: 'REJECT' });
    assert.equal(rejected.status, 200);
    const [rejectedPayment] = await db.select().from(schema.payments).where(eq(schema.payments.id, rejectedPaymentId));
    assert.equal(rejectedPayment.approvalStatus, 'REJECTED');
    const [unchangedInvoice] = await db.select().from(schema.invoices).where(eq(schema.invoices.id, monthlyInvoice.id));
    assert.equal(unchangedInvoice.paidAmount, paymentBody.amount);

    const reversal = await request(`/api/billing/payments/${paymentId}/reverse`, ownerToken, 'POST', {
      reason: 'Test reversal', idempotencyKey: `reverse-${nonce}`,
    });
    assert.equal(reversal.status, 201);
    const [reversedInvoice] = await db.select().from(schema.invoices).where(eq(schema.invoices.id, monthlyInvoice.id));
    assert.equal(reversedInvoice.paidAmount, 0);
    const [reversalRow] = await db.select().from(schema.paymentReversals).where(eq(schema.paymentReversals.organizationId, organizationA.id));
    assert.ok(reversalRow);
    const [originalAfterReversal] = await db.select().from(schema.payments).where(eq(schema.payments.id, paymentId));
    const [reversalPayment] = await db.select().from(schema.payments).where(eq(schema.payments.id, reversalRow.reversalPaymentId));
    assert.equal(originalAfterReversal.source, 'NORMAL');
    assert.equal(originalAfterReversal.approvalStatus, 'APPROVED');
    assert.equal(originalAfterReversal.amount, paymentBody.amount, 'reversal must preserve the original payment record');
    assert.equal(reversalPayment.source, 'REVERSAL');
    assert.equal(reversalPayment.approvalStatus, 'APPROVED');
    assert.equal(reversalPayment.amount, -paymentBody.amount);
    assert.equal(reversalRow.originalPaymentId, paymentId);
    const duplicateReversal = await request(`/api/billing/payments/${paymentId}/reverse`, ownerToken, 'POST', {
      reason: 'Test reversal', idempotencyKey: `reverse-again-${nonce}`,
    });
    assert.equal(duplicateReversal.status, 409);
    const receiptAfterReversal = await request(`/api/tenant/invoices/${monthlyInvoice.id}/receipt.pdf`, bearerTenantToken);
    assert.equal(receiptAfterReversal.status, 400);

    // Tenant access is scoped to its organization and linked tenant record.
    const otherOrganizationInvoiceId = await (async () => {
      const [otherProperty] = await db.insert(schema.properties).values({
        organizationId: organizationB.id, name: `Other Property ${nonce}`, slug: `other-property-${nonce}`,
        address: '200 Test Street', city: 'Other City', contactPhone: '9876500000', automationEnabled: false,
      }).returning();
      const [otherTenant] = await db.insert(schema.tenants).values({
        organizationId: organizationB.id, propertyId: otherProperty.id, name: 'Other Fictional Resident',
        email: `other-resident-${nonce}@example.test`, joinDate: new Date().toISOString().slice(0, 10), monthlyRent: 12000,
      }).returning();
      const [otherInvoice] = await db.insert(schema.invoices).values({
        organizationId: organizationB.id, propertyId: otherProperty.id, tenantId: otherTenant.id,
        invoiceNumber: `TEST-${nonce}`, periodMonth: today.getUTCMonth() + 1, periodYear: today.getUTCFullYear(),
        periodStart: new Date().toISOString().slice(0, 10), periodEnd: new Date().toISOString().slice(0, 10),
        items: [], amount: 12000, paidAmount: 0, dueDate: new Date().toISOString().slice(0, 10), status: 'UNPAID',
      }).returning({ id: schema.invoices.id });
      return otherInvoice.id;
    })();
    const crossOrganizationSubmission = await request('/api/tenant/payments', bearerTenantToken, 'POST', {
      invoiceId: otherOrganizationInvoiceId, amount: 1000, reference: `FOREIGN-${nonce}`.slice(0, 20), idempotencyKey: `foreign-pay-${nonce}`,
    });
    assert.equal(crossOrganizationSubmission.status, 404);
    const crossOrganizationReceipt = await request(`/api/tenant/invoices/${otherOrganizationInvoiceId}/receipt.pdf`, bearerTenantToken);
    assert.equal(crossOrganizationReceipt.status, 404);
    const crossOrganizationOwnerReceipt = await request(`/api/billing/invoices/${monthlyInvoice.id}/receipt.pdf`, otherOwnerToken);
    assert.equal(crossOrganizationOwnerReceipt.status, 404);
    const foreignAdmission = await request('/api/tenants', ownerToken, 'POST', {
      ...admissionBody, propertyId: 99999999, bedId: 99999999, idempotencyKey: `foreign-${nonce}`,
    });
    assert.equal(foreignAdmission.status, 403);

    // Two distinct partial submissions may arrive concurrently. Neither is settlement
    // until owner approval; serialized approvals must reconcile to the exact invoice total.
    const admissionFirstPart = Math.floor(admissionInvoice.amount / 2);
    const admissionSecondPart = admissionInvoice.amount - admissionFirstPart;
    const [partOneResponse, partTwoResponse] = await Promise.all([
      request('/api/tenant/payments', bearerTenantToken, 'POST', {
        invoiceId: admissionInvoice.id, amount: admissionFirstPart, reference: `PART1-${nonce}`, idempotencyKey: `part1-${nonce}`,
      }),
      request('/api/tenant/payments', bearerTenantToken, 'POST', {
        invoiceId: admissionInvoice.id, amount: admissionSecondPart, reference: `PART2-${nonce}`, idempotencyKey: `part2-${nonce}`,
      }),
    ]);
    assert.deepEqual([partOneResponse.status, partTwoResponse.status], [201, 201]);
    const [partOne, partTwo] = await Promise.all([
      partOneResponse.json() as Promise<{ payment: { id: number; approvalStatus: string } }>,
      partTwoResponse.json() as Promise<{ payment: { id: number; approvalStatus: string } }>,
    ]);
    assert.equal(partOne.payment.approvalStatus, 'PENDING_APPROVAL');
    assert.equal(partTwo.payment.approvalStatus, 'PENDING_APPROVAL');
    const [beforeAdmissionApproval] = await db.select().from(schema.invoices).where(eq(schema.invoices.id, admissionInvoice.id));
    assert.equal(beforeAdmissionApproval.paidAmount, 0, 'pending submissions must not mark rent as paid');
    const [admissionDashboardBefore] = await Promise.all([
      request(`/api/billing/invoices?propertyId=${property.id}`, ownerToken).then(async (response) => {
        assert.equal(response.status, 200);
        return response.json() as Promise<{ pendingApprovals: Array<{ id: number }>; summary: { totalBilled: number; totalCollected: number; totalPending: number } }>;
      }),
    ]);
    assert.equal(admissionDashboardBefore.pendingApprovals.filter(({ id }) => [partOne.payment.id, partTwo.payment.id].includes(id)).length, 2);
    const tenantOverviewResponse = await request('/api/tenant/overview', bearerTenantToken);
    assert.equal(tenantOverviewResponse.status, 200);
    const tenantOverview = await tenantOverviewResponse.json() as { invoices: Array<{ id: number; paidAmount: number }>; payments: Array<{ tenantId: number; organizationId: number }> };
    assert.ok(tenantOverview.invoices.some(({ id, paidAmount }) => id === admissionInvoice.id && paidAmount === 0));
    assert.ok(tenantOverview.payments.every(({ tenantId, organizationId }) => tenantId === tenant.id && organizationId === organizationA.id));
    const admissionApprovals = await Promise.all([
      request(`/api/billing/payments/${partOne.payment.id}/review`, ownerToken, 'POST', { decision: 'APPROVE' }),
      request(`/api/billing/payments/${partTwo.payment.id}/review`, ownerToken, 'POST', { decision: 'APPROVE' }),
    ]);
    assert.deepEqual(admissionApprovals.map(({ status }) => status), [200, 200]);
    const [settledAdmission] = await db.select().from(schema.invoices).where(eq(schema.invoices.id, admissionInvoice.id));
    assert.equal(settledAdmission.paidAmount, admissionInvoice.amount);
    assert.equal(settledAdmission.status, 'PAID');
    const ownerBillingResponse = await request(`/api/billing/invoices?propertyId=${property.id}`, ownerToken);
    assert.equal(ownerBillingResponse.status, 200);
    const ownerBilling = await ownerBillingResponse.json() as { summary: { totalBilled: number; totalCollected: number; totalPending: number } };
    assert.equal(ownerBilling.summary.totalBilled, admissionInvoice.amount + monthlyInvoice.amount);
    assert.equal(ownerBilling.summary.totalCollected, admissionInvoice.amount, 'dashboard collections must reconcile to approved source payments');
    assert.equal(ownerBilling.summary.totalPending, monthlyInvoice.amount, 'reversed payments must restore outstanding rent');

    invitationRateLimitHashes.push(
      hashToken('invitation-accept-ip:::ffff:127.0.0.1'),
      hashToken('invitation-accept-ip:127.0.0.1'),
      hashToken(`invitation-accept-token:${invite.token}`),
    );
  });
}
