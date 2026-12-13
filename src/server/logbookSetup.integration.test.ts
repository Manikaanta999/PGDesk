import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { eq, inArray } from 'drizzle-orm';
import { createAuthTestDatabasePool } from '../db/authTestConnection.ts';
import { logbookSetupSchema } from '../lib/validation.ts';

if (!process.env.PGDESK_AUTH_TEST_DATABASE_URL) {
  test(
    'PostgreSQL logbook activation imports and gates billing atomically',
    { skip: 'Set PGDESK_AUTH_TEST_DATABASE_URL to an isolated, migrated *_test database.' },
    () => {}
  );
} else {
  const testPool = createAuthTestDatabasePool();
  if (!Reflect.set(globalThis, '_postgresPool', testPool)) {
    throw new Error('Unable to configure the isolated logbook setup test database pool.');
  }
  const [{ db, schema }, { activateLogbookSetup, LogbookSetupError }, { runBillingCycleForOrg }] =
    await Promise.all([
      import('../db/index.ts'),
      import('./logbookSetup.ts'),
      import('./billingEngine.ts'),
    ]);
  const organizationIds: number[] = [];

  after(async () => {
    try {
      if (organizationIds.length) {
        await db.delete(schema.payments).where(inArray(schema.payments.organizationId, organizationIds));
        await db.delete(schema.invoices).where(inArray(schema.invoices.organizationId, organizationIds));
        await db.delete(schema.tenants).where(inArray(schema.tenants.organizationId, organizationIds));
        await db.delete(schema.beds).where(inArray(schema.beds.organizationId, organizationIds));
        await db.delete(schema.rooms).where(inArray(schema.rooms.organizationId, organizationIds));
        await db.delete(schema.floors).where(inArray(schema.floors.organizationId, organizationIds));
        await db.delete(schema.properties).where(inArray(schema.properties.organizationId, organizationIds));
        await db.delete(schema.users).where(inArray(schema.users.organizationId, organizationIds));
        await db.delete(schema.organizations).where(inArray(schema.organizations.id, organizationIds));
      }
    } finally {
      await db.$client.end();
      Reflect.deleteProperty(globalThis, '_postgresPool');
    }
  });

  test('inactive properties block billing, and activation imports history exactly once', async () => {
    const nonce = randomUUID();
    const [organization] = await db
      .insert(schema.organizations)
      .values({ name: `Logbook ${nonce}`, slug: `logbook-${nonce}` })
      .returning({ id: schema.organizations.id });
    organizationIds.push(organization.id);
    const [owner] = await db
      .insert(schema.users)
      .values({
        organizationId: organization.id,
        name: 'Logbook Owner',
        email: `logbook-${nonce}@example.test`,
      })
      .returning({ id: schema.users.id });
    const [property] = await db
      .insert(schema.properties)
      .values({
        organizationId: organization.id,
        name: `Logbook Property ${nonce}`,
        slug: `logbook-property-${nonce}`,
        address: 'Test Address',
        city: 'Test City',
        contactPhone: '9999999999',
        automationEnabled: false,
      })
      .returning({ id: schema.properties.id });
    const [floor] = await db
      .insert(schema.floors)
      .values({ organizationId: organization.id, propertyId: property.id, name: 'Test Floor' })
      .returning({ id: schema.floors.id });
    const [room] = await db
      .insert(schema.rooms)
      .values({
        organizationId: organization.id,
        propertyId: property.id,
        floorId: floor.id,
        roomNumber: '101',
        rentPerBed: 18000,
      })
      .returning({ id: schema.rooms.id });
    const [bed] = await db
      .insert(schema.beds)
      .values({
        organizationId: organization.id,
        propertyId: property.id,
        floorId: floor.id,
        roomId: room.id,
        bedLabel: 'Bed 1',
      })
      .returning({ id: schema.beds.id });

    const [org] = await db
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.id, organization.id))
      .limit(1);
    const initialBilling = await runBillingCycleForOrg({
      org,
      targetPropertyIds: [property.id],
      year: 2026,
      month: 11,
      asOfDate: '2026-11-25',
      applyLateFees: false,
      respectBillingDay: false,
    });
    assert.equal(initialBilling.createdCount, 0);

    const data = logbookSetupSchema.parse({
      confirmation: true,
      tenants: [
        {
          key: 'resident-1',
          name: 'Existing Resident',
          phone: '9876543210',
          email: '',
          roomNumber: '101',
          bedLabel: 'Bed 1',
          joinDate: '2025-01-01',
          monthlyRent: 18000,
          dueDate: '2026-10-05',
          openingBalance: 1200,
        },
      ],
      payments: [
        {
          tenantKey: 'resident-1',
          amount: 500,
          paidAt: '2026-09-10',
          method: 'UNKNOWN',
          reference: '',
        },
      ],
    });
    const invalidData = {
      ...data,
      tenants: data.tenants.map((tenant) => ({ ...tenant, bedLabel: 'Bed 9' })),
    };
    await assert.rejects(
      () =>
        activateLogbookSetup({
          organizationId: organization.id,
          propertyId: property.id,
          userId: owner.id,
          input: invalidData,
          asOfDate: '2026-11-25',
        }),
      (error: unknown) =>
        error instanceof LogbookSetupError &&
        error.statusCode === 400 &&
        error.issues.some((issue) => issue.field === 'bedLabel')
    );
    const [stillInactive] = await db
      .select({ automationEnabled: schema.properties.automationEnabled })
      .from(schema.properties)
      .where(eq(schema.properties.id, property.id))
      .limit(1);
    const rejectedTenants = await db
      .select({ id: schema.tenants.id })
      .from(schema.tenants)
      .where(eq(schema.tenants.propertyId, property.id));
    assert.equal(stillInactive.automationEnabled, false);
    assert.equal(rejectedTenants.length, 0);

    const activations = await Promise.all([
      activateLogbookSetup({
        organizationId: organization.id,
        propertyId: property.id,
        userId: owner.id,
        input: data,
        asOfDate: '2026-11-25',
      }),
      activateLogbookSetup({
        organizationId: organization.id,
        propertyId: property.id,
        userId: owner.id,
        input: data,
        asOfDate: '2026-11-25',
      }),
    ]);
    assert.equal(activations.filter((activation) => activation.alreadyActivated).length, 1);
    assert.equal(activations.filter((activation) => !activation.alreadyActivated).length, 1);

    const [activatedProperty] = await db
      .select()
      .from(schema.properties)
      .where(eq(schema.properties.id, property.id))
      .limit(1);
    assert.equal(activatedProperty.automationEnabled, true);
    assert.equal(activatedProperty.logbookActivatedByUserId, owner.id);
    assert.ok(activatedProperty.logbookActivatedAt);

    const tenants = await db.select().from(schema.tenants).where(eq(schema.tenants.propertyId, property.id));
    assert.equal(tenants.length, 1);
    assert.equal(tenants[0].bedId, bed.id);
    const invoices = await db.select().from(schema.invoices).where(eq(schema.invoices.propertyId, property.id));
    assert.equal(invoices.length, 1);
    assert.equal(invoices[0].source, 'OPENING_BALANCE');
    assert.equal(invoices[0].amount, 1700);
    assert.equal(invoices[0].paidAmount, 500);
    const payments = await db.select().from(schema.payments).where(eq(schema.payments.organizationId, organization.id));
    assert.equal(payments.length, 1);
    assert.equal(payments[0].source, 'HISTORICAL_IMPORT');
    assert.equal(payments[0].method, 'UNKNOWN');

    const activeBilling = await runBillingCycleForOrg({
      org,
      targetPropertyIds: [property.id],
      year: 2026,
      month: 11,
      asOfDate: '2026-11-25',
      applyLateFees: false,
      respectBillingDay: false,
    });
    assert.equal(activeBilling.createdCount, 1);
    const finalInvoices = await db.select().from(schema.invoices).where(eq(schema.invoices.propertyId, property.id));
    assert.equal(finalInvoices.filter((invoice) => invoice.source === 'NORMAL').length, 1);

    const repeatedActivation = await activateLogbookSetup({
      organizationId: organization.id,
      propertyId: property.id,
      userId: owner.id,
      input: data,
      asOfDate: '2026-11-25',
    });
    assert.equal(repeatedActivation.alreadyActivated, true);
    const finalTenants = await db.select().from(schema.tenants).where(eq(schema.tenants.propertyId, property.id));
    assert.equal(finalTenants.length, 1);
  });

  test('legacy invoices are preserved and billing requires explicit ledger adoption', async () => {
    const nonce = randomUUID();
    const [organization] = await db
      .insert(schema.organizations)
      .values({ name: `Legacy Logbook ${nonce}`, slug: `legacy-logbook-${nonce}` })
      .returning({ id: schema.organizations.id });
    organizationIds.push(organization.id);
    const [owner] = await db
      .insert(schema.users)
      .values({
        organizationId: organization.id,
        name: 'Legacy Logbook Owner',
        email: `legacy-logbook-${nonce}@example.test`,
      })
      .returning({ id: schema.users.id });
    const [property] = await db
      .insert(schema.properties)
      .values({
        organizationId: organization.id,
        name: `Legacy Property ${nonce}`,
        slug: `legacy-property-${nonce}`,
        address: 'Legacy Test Address',
        city: 'Test City',
        contactPhone: '9999999999',
        automationEnabled: true,
      })
      .returning({ id: schema.properties.id });
    const [tenant] = await db
      .insert(schema.tenants)
      .values({
        organizationId: organization.id,
        propertyId: property.id,
        name: 'Current Resident',
        joinDate: '2025-01-01',
        monthlyRent: 18000,
      })
      .returning({ id: schema.tenants.id });
    const [invoice] = await db
      .insert(schema.invoices)
      .values({
        organizationId: organization.id,
        propertyId: property.id,
        tenantId: tenant.id,
        invoiceNumber: `LEGACY-${nonce}`,
        periodMonth: 10,
        periodYear: 2026,
        periodStart: '2026-10-01',
        periodEnd: '2026-10-31',
        items: [{ label: 'Monthly Rent', type: 'RENT', amount: 18000 }],
        amount: 18000,
        paidAmount: 9000,
        dueDate: '2026-10-05',
        status: 'PARTIAL',
      })
      .returning({ id: schema.invoices.id });
    const [payment] = await db
      .insert(schema.payments)
      .values({
        organizationId: organization.id,
        invoiceId: invoice.id,
        tenantId: tenant.id,
        amount: 9000,
        method: 'BANK',
        paidAt: '2026-10-04',
        recordedByUserId: owner.id,
      })
      .returning({ id: schema.payments.id });
    const [org] = await db
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.id, organization.id))
      .limit(1);

    const blockedBilling = await runBillingCycleForOrg({
      org,
      targetPropertyIds: [property.id],
      year: 2026,
      month: 11,
      asOfDate: '2026-11-25',
      applyLateFees: false,
      respectBillingDay: false,
    });
    assert.equal(blockedBilling.createdCount, 0);

    const adoptionData = logbookSetupSchema.parse({
      mode: 'ADOPT_EXISTING',
      tenants: [],
      payments: [],
      confirmation: true,
    });
    const adoption = await activateLogbookSetup({
      organizationId: organization.id,
      propertyId: property.id,
      userId: owner.id,
      input: adoptionData,
      asOfDate: '2026-11-25',
    });
    assert.equal(adoption.alreadyActivated, false);

    const [preservedInvoice] = await db
      .select()
      .from(schema.invoices)
      .where(eq(schema.invoices.id, invoice.id))
      .limit(1);
    const [preservedPayment] = await db
      .select()
      .from(schema.payments)
      .where(eq(schema.payments.id, payment.id))
      .limit(1);
    assert.equal(preservedInvoice.amount, 18000);
    assert.equal(preservedInvoice.paidAmount, 9000);
    assert.equal(preservedInvoice.status, 'PARTIAL');
    assert.equal(preservedInvoice.source, 'NORMAL');
    assert.equal(preservedPayment.amount, 9000);
    assert.equal(preservedPayment.source, 'NORMAL');
    assert.equal(preservedPayment.invoiceId, invoice.id);
    assert.equal(preservedPayment.tenantId, tenant.id);

    const activeBilling = await runBillingCycleForOrg({
      org,
      targetPropertyIds: [property.id],
      year: 2026,
      month: 11,
      asOfDate: '2026-11-25',
      applyLateFees: false,
      respectBillingDay: false,
    });
    assert.equal(activeBilling.createdCount, 1);
    const [invoiceAfterBilling] = await db
      .select()
      .from(schema.invoices)
      .where(eq(schema.invoices.id, invoice.id))
      .limit(1);
    assert.equal(invoiceAfterBilling.amount, 18000);
    assert.equal(invoiceAfterBilling.paidAmount, 9000);
    assert.equal(invoiceAfterBilling.status, 'PARTIAL');

    const repeatedActivation = await activateLogbookSetup({
      organizationId: organization.id,
      propertyId: property.id,
      userId: owner.id,
      input: adoptionData,
      asOfDate: '2026-11-25',
    });
    assert.equal(repeatedActivation.alreadyActivated, true);
    const repeatedBilling = await runBillingCycleForOrg({
      org,
      targetPropertyIds: [property.id],
      year: 2026,
      month: 11,
      asOfDate: '2026-11-25',
      applyLateFees: false,
      respectBillingDay: false,
    });
    assert.equal(repeatedBilling.createdCount, 0);
    assert.equal(
      (await db.select().from(schema.invoices).where(eq(schema.invoices.propertyId, property.id))).length,
      2
    );
    assert.equal(
      (await db.select().from(schema.payments).where(eq(schema.payments.organizationId, organization.id))).length,
      1
    );
  });
}
