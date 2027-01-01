import { and, eq, gte, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import {
  addDaysYmd,
  calculateGstBreakdown,
  calculateProRataRent,
  computeLateFee,
  formatFyInvoiceNumber,
  reconcileInvoiceWithPayments,
} from '../lib/billing.ts';
import { isLogbookAutomationActive } from './logbookSetupPolicy.ts';
import { recordAuditTx } from './audit.ts';
import { isActiveHostelProperty } from './historicalLogbookPolicy.ts';
import { getTenantsWithExistingBillingCoverage } from './billingEnginePolicy.ts';

type DbExecutor = Pick<typeof db, 'select' | 'insert' | 'update'>;

export async function allocateNextFyInvoiceNumber(
  organizationId: number,
  year: number,
  month: number,
  executor: DbExecutor = db
): Promise<string> {
  const [updated] = await executor
    .update(schema.organizations)
    .set({
      invoiceSeq: sql`${schema.organizations.invoiceSeq} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(schema.organizations.id, organizationId))
    .returning({ invoiceSeq: schema.organizations.invoiceSeq });

  const seq = updated?.invoiceSeq ?? Math.floor(Date.now() % 10000);
  return formatFyInvoiceNumber('PGD', year, month, seq);
}

export interface RunBillingCycleParams {
  org: typeof schema.organizations.$inferSelect;
  targetPropertyIds?: number[];
  year: number;
  month: number;
  asOfDate: string; // YYYY-MM-DD
  applyLateFees: boolean;
  respectBillingDay: boolean;
}

export interface RunBillingCycleResult {
  createdCount: number;
  updatedOverdueCount: number;
}

export async function runBillingCycleForOrg(
  params: RunBillingCycleParams
): Promise<RunBillingCycleResult> {
  const { org, year, month, asOfDate, applyLateFees, respectBillingDay } = params;

  const orgProps = await db
    .select()
    .from(schema.properties)
    .where(and(eq(schema.properties.organizationId, org.id), isNull(schema.properties.deletedAt)));

  const allowedIds = params.targetPropertyIds
    ? orgProps
        .filter((p) => isActiveHostelProperty(p) && isLogbookAutomationActive(p) && params.targetPropertyIds!.includes(p.id))
        .map((p) => p.id)
    : orgProps.filter((p) => isActiveHostelProperty(p) && isLogbookAutomationActive(p)).map((p) => p.id);

  if (allowedIds.length === 0) {
    return { createdCount: 0, updatedOverdueCount: 0 };
  }

  const propMap = new Map(orgProps.map((p) => [p.id, p]));
  const [activeTenants, existingPeriodInvoices, openInvoices, orgApprovedPayments] = await Promise.all([
    db
      .select()
      .from(schema.tenants)
      .where(
        and(
          eq(schema.tenants.organizationId, org.id),
          inArray(schema.tenants.propertyId, allowedIds),
          eq(schema.tenants.recordSource, 'LIVE'),
          isNull(schema.tenants.deletedAt)
        )
      ),
    db
      .select()
      .from(schema.invoices)
      .where(
        and(
          eq(schema.invoices.organizationId, org.id),
          inArray(schema.invoices.propertyId, allowedIds),
          or(
            and(
              eq(schema.invoices.periodMonth, month),
              eq(schema.invoices.periodYear, year)
            ),
            and(
              eq(schema.invoices.source, 'OPENING_BALANCE'),
              or(
                gt(schema.invoices.periodYear, year),
                and(
                  eq(schema.invoices.periodYear, year),
                  gte(schema.invoices.periodMonth, month)
                )
              )
            )
          )
        )
      ),
    db
      .select()
      .from(schema.invoices)
      .where(
        and(
          eq(schema.invoices.organizationId, org.id),
          inArray(schema.invoices.propertyId, allowedIds),
          eq(schema.invoices.source, 'NORMAL')
        )
      ),
    db
      .select()
      .from(schema.payments)
      .where(
        and(
          eq(schema.payments.organizationId, org.id),
          eq(schema.payments.approvalStatus, 'APPROVED')
        )
      ),
  ]);

  const approvedByInvoice = new Map<number, typeof orgApprovedPayments>();
  for (const p of orgApprovedPayments) {
    const arr = approvedByInvoice.get(p.invoiceId) ?? [];
    arr.push(p);
    approvedByInvoice.set(p.invoiceId, arr);
  }

  let updatedOverdueCount = 0;
  const overdueUpdates: Array<{
    id: number;
    status: 'PAID' | 'PENDING' | 'UNPAID' | 'OVERDUE' | 'PARTIAL';
    paidAmount: number;
    items: schema.InvoiceLineItem[];
    amount: number;
  }> = [];
  for (const inv of openInvoices) {
    const property = propMap.get(inv.propertyId);
    if (!property || !isActiveHostelProperty(property)) continue;

    const invPayments = approvedByInvoice.get(inv.id) ?? [];
    const reconciled = reconcileInvoiceWithPayments(inv, invPayments, asOfDate);

    const items = [...inv.items];
    let nextAmount = inv.amount;
    if (applyLateFees && reconciled.status === 'OVERDUE' && !items.some((it) => it.type === 'LATE_FEE')) {
      const fee = computeLateFee({
        dueDate: inv.dueDate,
        asOfDate,
        graceDays: org.graceDays,
        lateFeePerDay: org.lateFeePerDay,
        balanceDue: reconciled.balanceDue,
      });
      if (fee > 0) {
        items.push({ label: 'Late Payment Fee', type: 'LATE_FEE', amount: fee });
        nextAmount += fee;
      }
    }

    const finalReconciled =
      nextAmount !== inv.amount
        ? reconcileInvoiceWithPayments({ amount: nextAmount, dueDate: inv.dueDate }, invPayments, asOfDate)
        : reconciled;

    if (
      finalReconciled.status !== inv.status ||
      finalReconciled.paidAmount !== inv.paidAmount ||
      nextAmount !== inv.amount
    ) {
      overdueUpdates.push({
        id: inv.id,
        status: finalReconciled.status,
        paidAmount: finalReconciled.paidAmount,
        items,
        amount: nextAmount,
      });
    }
  }
  if (overdueUpdates.length > 0) {
    await db.transaction(async (tx) => {
      const now = new Date();
      for (const candidate of overdueUpdates) {
        const [lockedInv] = await tx
          .select()
          .from(schema.invoices)
          .where(eq(schema.invoices.id, candidate.id))
          .for('update')
          .limit(1);
        if (!lockedInv) continue;

        const property = propMap.get(lockedInv.propertyId);
        if (!property || !isActiveHostelProperty(property)) continue;

        const lockedPayments = await tx
          .select()
          .from(schema.payments)
          .where(
            and(
              eq(schema.payments.invoiceId, lockedInv.id),
              eq(schema.payments.organizationId, org.id),
              eq(schema.payments.approvalStatus, 'APPROVED')
            )
          );
        const currentRec = reconcileInvoiceWithPayments(lockedInv, lockedPayments, asOfDate);
        const liveItems = [...lockedInv.items];
        let liveAmount = lockedInv.amount;
        if (applyLateFees && currentRec.status === 'OVERDUE' && !liveItems.some((it) => it.type === 'LATE_FEE')) {
          const fee = computeLateFee({
            dueDate: lockedInv.dueDate,
            asOfDate,
            graceDays: org.graceDays,
            lateFeePerDay: org.lateFeePerDay,
            balanceDue: currentRec.balanceDue,
          });
          if (fee > 0) {
            liveItems.push({ label: 'Late Payment Fee', type: 'LATE_FEE', amount: fee });
            liveAmount += fee;
          }
        }
        const liveFinal =
          liveAmount !== lockedInv.amount
            ? reconcileInvoiceWithPayments({ amount: liveAmount, dueDate: lockedInv.dueDate }, lockedPayments, asOfDate)
            : currentRec;

        if (
          liveFinal.status !== lockedInv.status ||
          liveFinal.paidAmount !== lockedInv.paidAmount ||
          liveAmount !== lockedInv.amount
        ) {
          await tx
            .update(schema.invoices)
            .set({
              status: liveFinal.status,
              paidAmount: liveFinal.paidAmount,
              items: liveItems,
              amount: liveAmount,
              updatedAt: now,
            })
            .where(eq(schema.invoices.id, lockedInv.id));
          if (liveFinal.status === 'OVERDUE' && lockedInv.status !== 'OVERDUE') {
            await recordAuditTx(tx, {
              organizationId: org.id,
              propertyId: lockedInv.propertyId,
              actorUserId: null,
              actorName: 'Billing Engine',
              actorRole: 'SYSTEM',
              action: 'RENT_MARKED_OVERDUE',
              module: 'RENT',
              eventCategory: 'STATUS_CHANGE',
              entityType: 'INVOICE',
              entityId: lockedInv.id,
              previousValue: { status: lockedInv.status, amount: lockedInv.amount },
              newValue: { status: liveFinal.status, amount: liveAmount },
              idempotencyKey: `inv-overdue:${lockedInv.id}:${asOfDate}`,
              metadata: {
                propertyId: lockedInv.propertyId,
                updatedOverdueCount: 1,
                asOfDate,
              },
            });
          }
          updatedOverdueCount += 1;
        }
      }
    });
  }

  const existingTenantIds = getTenantsWithExistingBillingCoverage(existingPeriodInvoices, year, month);
  const mStr = String(month).padStart(2, '0');
  const dayOfMonth = Number(asOfDate.split('-')[2] || 1);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  let createdCount = 0;

  const managementRooms = await db
    .select({ id: schema.rooms.id })
    .from(schema.rooms)
    .where(
      and(
        eq(schema.rooms.organizationId, org.id),
        inArray(schema.rooms.propertyId, allowedIds),
        eq(schema.rooms.roomCategory, 'MANAGEMENT')
      )
    );
  const managementBedIds = new Set<number>(
    managementRooms.length > 0
      ? (
          await db
            .select({ id: schema.beds.id })
            .from(schema.beds)
            .where(
              and(
                eq(schema.beds.organizationId, org.id),
                inArray(schema.beds.roomId, managementRooms.map((r) => r.id))
              )
            )
        ).map((b) => b.id)
      : []
  );

  for (const tenant of activeTenants) {
    if (
      tenant.status === 'LEFT' ||
      tenant.monthlyRent === null ||
      existingTenantIds.has(tenant.id) ||
      (tenant.bedId !== null && managementBedIds.has(tenant.bedId))
    ) {
      continue;
    }

    const prop = propMap.get(tenant.propertyId);
    if (!prop) continue;

    const jDay = Number(tenant.joinDate.split('-')[2] || 1);
    const billingTriggerDay =
      prop.billingMode === 'JOIN_DATE'
        ? Math.min(daysInMonth, jDay)
        : Math.min(daysInMonth, prop.billingDay || org.billingDayDefault || 1);

    if (respectBillingDay && dayOfMonth < billingTriggerDay) {
      continue;
    }

    const calc = calculateProRataRent({
      monthlyRent: tenant.monthlyRent,
      year,
      month,
      joinDate: tenant.joinDate,
      leaveDate: tenant.leaveDate,
    });

    if (calc.amount <= 0) continue;

    const billingDate = `${year}-${mStr}-${String(billingTriggerDay).padStart(2, '0')}`;
    const dueDate = addDaysYmd(billingDate, org.dueDaysAfterInvoice ?? 5);
    const gst = calculateGstBreakdown(calc.amount, org.gstRatePct ?? 0);
    const items: schema.InvoiceLineItem[] = [
      {
        label: calc.isProRata
          ? `Pro-rata Bed Rent (${calc.billableDays}/${calc.totalDaysInMonth} days)`
          : 'Monthly Bed Rent',
        type: 'RENT',
        amount: gst.taxableValue,
      },
    ];
    if (gst.gstRatePct > 0) {
      items.push(
        { label: `CGST (${gst.cgstRatePct}%)`, type: 'OTHER', amount: gst.cgstAmount },
        { label: `SGST (${gst.sgstRatePct}%)`, type: 'OTHER', amount: gst.sgstAmount }
      );
    }

    // Allocate invoiceSeq inside the same transaction as insert so conflicts never leak sequence numbers
    class InvoiceConflictRollback extends Error {}
    try {
      const created = await db.transaction(async (tx) => {
        const [existingMonthly] = await tx
          .select({ id: schema.invoices.id })
          .from(schema.invoices)
          .where(
            and(
              eq(schema.invoices.tenantId, tenant.id),
              eq(schema.invoices.periodYear, year),
              eq(schema.invoices.periodMonth, month),
              inArray(schema.invoices.source, ['NORMAL', 'HISTORICAL_ARREAR'])
            )
          )
          .limit(1);
        if (existingMonthly) return false;

        const invNum = await allocateNextFyInvoiceNumber(org.id, year, month, tx);
        const inserted = await tx
          .insert(schema.invoices)
          .values({
            organizationId: org.id,
            propertyId: tenant.propertyId,
            tenantId: tenant.id,
            invoiceNumber: invNum,
            periodMonth: month,
            periodYear: year,
            periodStart: calc.periodStart,
            periodEnd: calc.periodEnd,
            items,
            amount: gst.totalWithGst,
            paidAmount: 0,
            dueDate,
            status: asOfDate > dueDate ? 'OVERDUE' : 'UNPAID',
            isProRata: calc.isProRata,
          })
          .onConflictDoNothing({
            target: [schema.invoices.tenantId, schema.invoices.periodYear, schema.invoices.periodMonth],
            where: sql`${schema.invoices.source} IN ('NORMAL', 'HISTORICAL_ARREAR')`,
          })
          .returning({ id: schema.invoices.id });
        if (inserted.length === 0) {
          throw new InvoiceConflictRollback();
        }
        return true;
      });
      if (created) createdCount += 1;
    } catch (err) {
      if (!(err instanceof InvoiceConflictRollback)) {
        throw err;
      }
    }
  }

  return { createdCount, updatedOverdueCount };
}
