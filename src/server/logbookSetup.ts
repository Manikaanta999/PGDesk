import { and, eq, isNull } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import type { logbookSetupSchema } from '../lib/validation.ts';
import { recordAuditTx } from './audit.ts';
import { allocateNextFyInvoiceNumber } from './billingEngine.ts';
import {
  isLogbookAutomationActive,
  requiresExistingRecordReview,
  reviewLogbookSetup,
  type LogbookBed,
  type LogbookIssue,
  type LogbookReview,
} from './logbookSetupPolicy.ts';

type LogbookSetupInput = typeof logbookSetupSchema._output;

export class LogbookSetupError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly issues: LogbookIssue[] = []
  ) {
    super(message);
    this.name = 'LogbookSetupError';
  }
}

function normalizePhone(value: string | null | undefined): string {
  const digits = (value ?? '').replace(/\D/g, '');
  return digits.length === 12 && digits.startsWith('91') ? digits.slice(-10) : digits;
}

function normalizeEmail(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

function bedKey(roomNumber: string, bedLabel: string): string {
  return `${roomNumber.trim().toLowerCase()}\u0000${bedLabel.trim().toLowerCase()}`;
}

export async function activateLogbookSetup(params: {
  organizationId: number;
  propertyId: number;
  userId: number;
  actorName?: string;
  actorRole?: string;
  input: LogbookSetupInput;
  asOfDate: string;
}): Promise<{ activatedAt: Date | null; alreadyActivated: boolean; review: LogbookReview | null }> {
  return db.transaction(async (tx) => {
    const [organization] = await tx
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.id, params.organizationId))
      .for('update')
      .limit(1);
    if (!organization) throw new LogbookSetupError('Organization not found.', 404);

    const [property] = await tx
      .select()
      .from(schema.properties)
      .where(
        and(
          eq(schema.properties.id, params.propertyId),
          eq(schema.properties.organizationId, params.organizationId),
          isNull(schema.properties.deletedAt)
        )
      )
      .for('update')
      .limit(1);
    if (!property) throw new LogbookSetupError('Property not found.', 404);
    if ((property.recordStatus ?? 'ACTIVE') !== 'ACTIVE') {
      throw new LogbookSetupError('Archived or closed hostels cannot activate live billing logbooks.', 409);
    }
    if (isLogbookAutomationActive(property)) {
      return { activatedAt: property.logbookActivatedAt, alreadyActivated: true, review: null };
    }

    const [existingTenantRows, existingInvoiceRows, existingPaymentRows] = await Promise.all([
      tx
        .select({ id: schema.tenants.id })
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.organizationId, params.organizationId),
            eq(schema.tenants.propertyId, params.propertyId)
          )
        )
        .limit(1),
      tx
        .select({ id: schema.invoices.id })
        .from(schema.invoices)
        .where(
          and(
            eq(schema.invoices.organizationId, params.organizationId),
            eq(schema.invoices.propertyId, params.propertyId)
          )
        )
        .limit(1),
      tx
        .select({ id: schema.payments.id })
        .from(schema.payments)
        .innerJoin(schema.invoices, eq(schema.payments.invoiceId, schema.invoices.id))
        .where(
          and(
            eq(schema.payments.organizationId, params.organizationId),
            eq(schema.invoices.organizationId, params.organizationId),
            eq(schema.invoices.propertyId, params.propertyId)
          )
        )
        .limit(1),
    ]);
    const existingRecords = {
      tenantCount: existingTenantRows.length,
      invoiceCount: existingInvoiceRows.length,
      paymentCount: existingPaymentRows.length,
    };

    if (params.input.mode === 'ADOPT_EXISTING') {
      if (!requiresExistingRecordReview(existingRecords)) {
        throw new LogbookSetupError('No existing records were found to adopt. Use the resident import setup instead.', 409);
      }

      const activatedAt = new Date();
      await tx
        .update(schema.properties)
        .set({
          automationEnabled: true,
          logbookActivatedAt: activatedAt,
          logbookActivatedByUserId: params.userId,
          updatedAt: activatedAt,
        })
        .where(eq(schema.properties.id, params.propertyId));

      await recordAuditTx(tx, {
        organizationId: params.organizationId,
        propertyId: params.propertyId,
        actorUserId: params.userId,
        actorName: params.actorName ?? 'Hostel Owner',
        actorRole: params.actorRole ?? 'OWNER',
        action: 'LOGBOOK_SETUP_ACTIVATED',
        module: 'LOGBOOK',
        eventCategory: 'STATUS_CHANGE',
        entityType: 'PROPERTY',
        entityId: params.propertyId,
        idempotencyKey: `logbook-activated:${params.propertyId}`,
        metadata: {
          propertyId: params.propertyId,
          mode: params.input.mode,
          tenantsImportedCount: 0,
          paymentsImportedCount: 0,
        },
      });

      return { activatedAt, alreadyActivated: false, review: null };
    }

    if (requiresExistingRecordReview(existingRecords)) {
      throw new LogbookSetupError(
        'Existing residents or financial records were found. Review and adopt those records instead of importing them again.',
        409
      );
    }

    if (params.input.mode === 'START_EMPTY') {
      const activatedAt = new Date();
      await tx
        .update(schema.properties)
        .set({
          automationEnabled: true,
          logbookActivatedAt: activatedAt,
          logbookActivatedByUserId: params.userId,
          updatedAt: activatedAt,
        })
        .where(eq(schema.properties.id, params.propertyId));

      await recordAuditTx(tx, {
        organizationId: params.organizationId,
        propertyId: params.propertyId,
        actorUserId: params.userId,
        actorName: params.actorName ?? 'Hostel Owner',
        actorRole: params.actorRole ?? 'OWNER',
        action: 'LOGBOOK_SETUP_ACTIVATED',
        module: 'LOGBOOK',
        eventCategory: 'STATUS_CHANGE',
        entityType: 'PROPERTY',
        entityId: params.propertyId,
        idempotencyKey: `logbook-activated:${params.propertyId}`,
        metadata: {
          propertyId: params.propertyId,
          mode: params.input.mode,
          tenantsImportedCount: 0,
          paymentsImportedCount: 0,
        },
      });

      return { activatedAt, alreadyActivated: false, review: null };
    }

    const bedRows = await tx
      .select({
        id: schema.beds.id,
        floorNumber: schema.floors.floorNumber,
        roomNumber: schema.rooms.roomNumber,
        bedLabel: schema.beds.bedLabel,
        status: schema.beds.status,
      })
      .from(schema.beds)
      .innerJoin(schema.rooms, eq(schema.beds.roomId, schema.rooms.id))
      .innerJoin(schema.floors, eq(schema.rooms.floorId, schema.floors.id))
      .where(
        and(
          eq(schema.beds.organizationId, params.organizationId),
          eq(schema.beds.propertyId, params.propertyId)
        )
      )
      .for('update');
    const existingTenants = await tx
      .select({
        id: schema.tenants.id,
        name: schema.tenants.name,
        phone: schema.tenants.phone,
        email: schema.tenants.email,
        bedId: schema.tenants.bedId,
        status: schema.tenants.status,
        deletedAt: schema.tenants.deletedAt,
      })
      .from(schema.tenants)
      .where(
        and(
          eq(schema.tenants.organizationId, params.organizationId),
          eq(schema.tenants.propertyId, params.propertyId)
        )
      );
    const bedContext: LogbookBed[] = bedRows.map((bed) => ({
      ...bed,
      hasActiveTenant: existingTenants.some(
        (tenant) =>
          tenant.deletedAt === null &&
          tenant.bedId === bed.id &&
          (tenant.status === 'ACTIVE' || tenant.status === 'NOTICE')
      ),
    }));
    const review = reviewLogbookSetup(
      params.input,
      bedContext,
      existingTenants.map(({ id, name, phone, email }) => ({ id, name, phone, email })),
      params.asOfDate
    );
    if (review.issues.length) {
      throw new LogbookSetupError('Correct the logbook issues before activation.', 400, review.issues);
    }

    const tenantIdsByKey = new Map<string, number>();
    for (const tenant of params.input.tenants) {
      const bed = bedRows.find(
        (candidate) =>
          bedKey(candidate.roomNumber, candidate.bedLabel) === bedKey(tenant.roomNumber, tenant.bedLabel) &&
          (tenant.floorNumber === undefined || candidate.floorNumber === tenant.floorNumber)
      );
      if (!bed) throw new LogbookSetupError('A selected bed is no longer available.', 409);

      const [createdTenant] = await tx
        .insert(schema.tenants)
        .values({
          organizationId: params.organizationId,
          propertyId: params.propertyId,
          bedId: bed.id,
          name: tenant.name,
          phone: tenant.phone ? normalizePhone(tenant.phone) : null,
          email: tenant.email ? normalizeEmail(tenant.email) : null,
          joinDate: tenant.joinDate,
          monthlyRent: tenant.monthlyRent,
          securityDeposit: 0,
          status: 'ACTIVE',
        })
        .returning({ id: schema.tenants.id });
      tenantIdsByKey.set(tenant.key, createdTenant.id);
      await tx
        .update(schema.beds)
        .set({ status: 'OCCUPIED', updatedAt: new Date() })
        .where(eq(schema.beds.id, bed.id));
    }

    for (const tenant of params.input.tenants) {
      const tenantId = tenantIdsByKey.get(tenant.key);
      if (!tenantId) throw new LogbookSetupError('Tenant import could not be completed.', 500);
      const payments = params.input.payments.filter((payment) => payment.tenantKey === tenant.key);
      const historicalTotal = payments.reduce((total, payment) => total + payment.amount, 0);
      if (!tenant.openingBalance && !historicalTotal) continue;

      const latestPaymentDate = payments.reduce(
        (latest, payment) => (payment.paidAt > latest ? payment.paidAt : latest),
        ''
      );
      const dueDate = tenant.dueDate || latestPaymentDate;
      const [yearText, monthText] = dueDate.split('-');
      const year = Number(yearText);
      const month = Number(monthText);
      const invoiceNumber = await allocateNextFyInvoiceNumber(params.organizationId, year, month, tx);
      const amount = tenant.openingBalance + historicalTotal;
      const items: schema.InvoiceLineItem[] = [];
      if (tenant.openingBalance > 0) {
        items.push({
          label: 'Imported opening outstanding balance',
          type: 'RENT',
          amount: tenant.openingBalance,
        });
      }
      if (historicalTotal > 0) {
        items.push({
          label: 'Imported historical payments',
          type: 'OTHER',
          amount: historicalTotal,
        });
      }
      const [invoice] = await tx
        .insert(schema.invoices)
        .values({
          organizationId: params.organizationId,
          propertyId: params.propertyId,
          tenantId,
          invoiceNumber,
          periodMonth: month,
          periodYear: year,
          periodStart: dueDate,
          periodEnd: dueDate,
          items,
          amount,
          paidAmount: historicalTotal,
          source: 'OPENING_BALANCE',
          dueDate,
          status:
            historicalTotal >= amount
              ? 'PAID'
              : dueDate < params.asOfDate
                ? 'OVERDUE'
                : 'UNPAID',
          notes: 'Imported during owner-confirmed logbook setup.',
        })
        .returning({ id: schema.invoices.id });
      for (const payment of payments) {
        await tx.insert(schema.payments).values({
          organizationId: params.organizationId,
          invoiceId: invoice.id,
          tenantId,
          amount: payment.amount,
          source: 'HISTORICAL_IMPORT',
          method: payment.method,
          reference: payment.reference,
          approvalStatus: 'APPROVED',
          paidAt: payment.paidAt,
          recordedByUserId: params.userId,
          notes: 'Historical payment imported during logbook setup.',
        });
      }
    }

    const activatedAt = new Date();
    await tx
      .update(schema.properties)
      .set({
        automationEnabled: true,
        logbookActivatedAt: activatedAt,
        logbookActivatedByUserId: params.userId,
        updatedAt: activatedAt,
      })
      .where(eq(schema.properties.id, params.propertyId));

    await recordAuditTx(tx, {
      organizationId: params.organizationId,
      propertyId: params.propertyId,
      actorUserId: params.userId,
      actorName: params.actorName ?? 'Hostel Owner',
      actorRole: params.actorRole ?? 'OWNER',
      action: 'LOGBOOK_SETUP_ACTIVATED',
      module: 'LOGBOOK',
      eventCategory: 'STATUS_CHANGE',
      entityType: 'PROPERTY',
      entityId: params.propertyId,
      idempotencyKey: `logbook-activated:${params.propertyId}`,
      metadata: {
        propertyId: params.propertyId,
        mode: params.input.mode,
        tenantsImportedCount: params.input.tenants.length,
        paymentsImportedCount: params.input.payments.length,
      },
    });

    return { activatedAt, alreadyActivated: false, review };
  });
}
