import { type RequestHandler, Router } from 'express';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { db, schema } from '../../db/index.ts';
import { computeResidentDueBreakdown, formatYearMonth, reconcileInvoiceWithPayments, type ResidentInvoiceDueInput } from '../../lib/billing.ts';
import { formatMonthYear } from '../../lib/format.ts';
import { AuthRequest, getAllowedPropertyIds, requireAuth, requireRole } from '../../middleware/auth.ts';
import { listExpenseLedgerRows } from '../expenseLedger.ts';
import {
  excludeHistoricalBillingRecords,
  isActiveHostelProperty,
  isHistoricalTenantRecord,
} from '../historicalLogbookPolicy.ts';
import { resolvePropertyFilter } from './authorization.ts';
import { ensureOrgCurrentMonthBillingIfDue } from '../autoBillingCatchup.ts';
import { getIstTodayYmd } from '../paymentReceiptHelpers.ts';
import { logServerError } from '../safeLogger.ts';
import { applyEnquiryMasking } from '../../lib/leadMonetization.ts';
import { buildOrgLeadAccessContext, resolveEffectiveLeadConfig } from '../leadCredits.ts';

export interface DashboardRouterDeps {
  database?: typeof db;
  listExpenses?: typeof listExpenseLedgerRows;
  authenticate?: RequestHandler;
}

export function createDashboardRouter(deps: DashboardRouterDeps = {}) {
  const router = Router();
  const database = deps.database ?? db;
  const listExpenses = deps.listExpenses ?? listExpenseLedgerRows;
  const authenticate = deps.authenticate ?? requireAuth;

  router.get('/', authenticate, requireRole('OWNER', 'MANAGER'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const orgId = user.organizationId;

    if (database === db) {
      await ensureOrgCurrentMonthBillingIfDue(orgId);
    }

    const rawOrgProperties = await database
      .select()
      .from(schema.properties)
      .where(and(eq(schema.properties.organizationId, orgId), isNull(schema.properties.deletedAt)));
    const orgProperties = rawOrgProperties.filter(isActiveHostelProperty);

    const allowedIds = getAllowedPropertyIds(
      user,
      orgProperties.map((p) => p.id)
    );
    const propertyFilter = resolvePropertyFilter(req.query.propertyId, allowedIds);
    if (propertyFilter.kind === 'invalid') {
      return res.status(400).json({ error: 'Invalid propertyId filter' });
    }
    if (propertyFilter.kind === 'forbidden') {
      return res.status(403).json({ error: 'Access denied to this property' });
    }
    const activePropertyIds = propertyFilter.kind === 'selected' ? [propertyFilter.propertyId] : allowedIds;

    if (activePropertyIds.length === 0) {
      return res.json({
        kpis: {
          occupancyPct: 0,
          totalBeds: 0,
          occupiedBeds: 0,
          vacantBeds: 0,
          reservedBeds: 0,
          maintenanceBeds: 0,
          rentableRooms: 0,
          managementRoomsCount: 0,
          totalStudents: 0,
          collectedThisMonth: 0,
          pendingThisMonth: 0,
          currentMonthPending: 0,
          pastArrearsPending: 0,
          openComplaints: 0,
          newLeads: 0,
          pendingUpiApprovals: 0,
          disputedPaymentsCount: 0,
        },
        revenueSeries: [],
        overdueTenants: [],
        unpaidInvoices: [],
        overdueTotalCount: 0,
        upcomingMoveOuts: [],
        financialSummary: {
          periodLabel: formatMonthYear(new Date().getMonth() + 1, new Date().getFullYear()),
          monthlyIncome: 0,
          monthlyExpenses: 0,
          netProfit: 0,
        },
        needsAttention: {
          overdueInvoices: [],
          partialInvoices: [],
          pendingInvoices: [],
          unresolvedComplaints: [],
          newEnquiries: [],
          maintenanceBeds: [],
          disputedPayments: [],
        },
        properties: [],
      });
    }

    const [allBeds, allRooms, allTenants, allInvoices, allExpenses, allComplaints, allEnquiries, allPayments] =
      await Promise.all([
        database
          .select()
          .from(schema.beds)
          .where(and(eq(schema.beds.organizationId, orgId), inArray(schema.beds.propertyId, activePropertyIds))),
        database
          .select()
          .from(schema.rooms)
          .where(and(eq(schema.rooms.organizationId, orgId), inArray(schema.rooms.propertyId, activePropertyIds))),
        database
          .select()
          .from(schema.tenants)
          .where(
            and(
              eq(schema.tenants.organizationId, orgId),
              inArray(schema.tenants.propertyId, activePropertyIds),
              isNull(schema.tenants.deletedAt)
            )
          ),
        database
          .select()
          .from(schema.invoices)
          .where(and(eq(schema.invoices.organizationId, orgId), inArray(schema.invoices.propertyId, activePropertyIds))),
        listExpenses(orgId, activePropertyIds, database),
        database
          .select()
          .from(schema.complaints)
          .where(and(eq(schema.complaints.organizationId, orgId), inArray(schema.complaints.propertyId, activePropertyIds))),
        database
          .select()
          .from(schema.enquiries)
          .where(and(eq(schema.enquiries.organizationId, orgId), inArray(schema.enquiries.propertyId, activePropertyIds))),
        database
          .select()
          .from(schema.payments)
          .where(
            and(
              eq(schema.payments.organizationId, orgId),
              inArray(
                schema.payments.invoiceId,
                database
                  .select({ id: schema.invoices.id })
                  .from(schema.invoices)
                  .where(
                    and(
                      eq(schema.invoices.organizationId, orgId),
                      inArray(schema.invoices.propertyId, activePropertyIds)
                    )
                  )
              )
            )
          )
          .orderBy(desc(schema.payments.createdAt)),
      ]);

    const rentableRoomIds = new Set(
      allRooms.filter((r) => r.roomCategory !== 'MANAGEMENT').map((r) => r.id)
    );
    const rentableRooms = rentableRoomIds.size;
    const managementRoomsCount = allRooms.length - rentableRooms;
    const rentableBeds = allBeds.filter((b) => rentableRoomIds.has(b.roomId));

    const totalBeds = rentableBeds.length;
    const occupiedBeds = rentableBeds.filter((b) => b.status === 'OCCUPIED').length;
    const vacantBeds = rentableBeds.filter((b) => b.status === 'VACANT').length;
    const reservedBeds = rentableBeds.filter((b) => b.status === 'RESERVED').length;
    const maintenanceBeds = rentableBeds.filter((b) => b.status === 'MAINTENANCE').length;
    const occupancyPct = totalBeds > 0 ? Math.round((occupiedBeds / totalBeds) * 100) : 0;
    const totalStudents = allTenants.filter(
      (t) => !isHistoricalTenantRecord(t) && (t.status === 'ACTIVE' || t.status === 'NOTICE')
    ).length;

    const { liveInvoices, livePayments, historicalOpeningPaidByInvoiceId } = excludeHistoricalBillingRecords({
      tenants: allTenants,
      invoices: allInvoices,
      payments: allPayments,
    });

    const todayStr = getIstTodayYmd();
    const paymentsByInvoice = new Map<number, typeof livePayments>();
    for (const p of livePayments) {
      if (p.approvalStatus === 'APPROVED') {
        const arr = paymentsByInvoice.get(p.invoiceId) ?? [];
        arr.push(p);
        paymentsByInvoice.set(p.invoiceId, arr);
      }
    }

    const reconciledInvoices = liveInvoices.map((inv) => {
      const liveApprovedForInv = paymentsByInvoice.get(inv.id) ?? [];
      const priorHistoricalPaid = historicalOpeningPaidByInvoiceId.get(inv.id) ?? 0;
      const balancePayments =
        priorHistoricalPaid > 0
          ? [...liveApprovedForInv, { amount: priorHistoricalPaid, approvalStatus: 'APPROVED' }]
          : liveApprovedForInv;
      const reconciled = reconcileInvoiceWithPayments(inv, balancePayments, todayStr);
      const livePaidAmount = Math.min(
        Math.max(0, Math.round(inv.amount)),
        liveApprovedForInv.reduce((sum, p) => sum + Math.max(0, Math.round(Number(p.amount) || 0)), 0)
      );
      return {
        ...inv,
        reconciledPaidAmount: livePaidAmount,
        reconciledBalanceDue: reconciled.balanceDue,
        reconciledStatus: reconciled.status,
      };
    });

    // Determine current period based on latest invoice period or current calendar date
    const now = new Date();
    const latestPeriod = reconciledInvoices.reduce(
      (acc, inv) => {
        if (inv.periodYear > acc.year || (inv.periodYear === acc.year && inv.periodMonth > acc.month)) {
          return { year: inv.periodYear, month: inv.periodMonth };
        }
        return acc;
      },
      { year: now.getFullYear(), month: now.getMonth() + 1 }
    );

    const currentMonthInvoices = reconciledInvoices.filter(
      (inv) => inv.periodYear === latestPeriod.year && inv.periodMonth === latestPeriod.month
    );
    // Count only genuine APPROVED recorded payments as collected rent
    const collectedThisMonth = currentMonthInvoices.reduce((sum, inv) => sum + inv.reconciledPaidAmount, 0);
    // Include all outstanding unpaid balances split cleanly into current month vs past arrears
    const currentCalendarYm = todayStr.slice(0, 7);
    const tenantsWithNonOpeningCurrent = new Set(
      reconciledInvoices
        .filter((inv) => inv.source !== 'OPENING_BALANCE' && formatYearMonth(inv.periodYear, inv.periodMonth) === currentCalendarYm)
        .map((inv) => inv.tenantId)
    );
    const currentMonthPending = reconciledInvoices
      .filter((inv) => {
        const ym = formatYearMonth(inv.periodYear, inv.periodMonth);
        if (inv.source === 'OPENING_BALANCE') {
          return ym >= currentCalendarYm && !tenantsWithNonOpeningCurrent.has(inv.tenantId);
        }
        return ym === currentCalendarYm;
      })
      .reduce((sum, inv) => sum + inv.reconciledBalanceDue, 0);
    const pastArrearsPending = reconciledInvoices
      .filter((inv) => {
        const ym = formatYearMonth(inv.periodYear, inv.periodMonth);
        if (inv.source === 'OPENING_BALANCE') {
          return ym < currentCalendarYm || tenantsWithNonOpeningCurrent.has(inv.tenantId);
        }
        return ym < currentCalendarYm;
      })
      .reduce((sum, inv) => sum + inv.reconciledBalanceDue, 0);
    const pendingThisMonth = currentMonthPending + pastArrearsPending;

    const activeInvIds = new Set(liveInvoices.map((i) => i.id));
    const openComplaints = allComplaints.filter((c) => c.status !== 'RESOLVED').length;
    const newLeads = allEnquiries.filter((e) => e.status === 'NEW_ENQUIRY').length;
    const pendingUpiApprovals = livePayments.filter(
      (p) => p.approvalStatus === 'PENDING_APPROVAL' && activeInvIds.has(p.invoiceId)
    ).length;

    // 6-month revenue & expense series
    const monthBuckets: Array<{ year: number; month: number }> = [];
    for (let offset = 5; offset >= 0; offset--) {
      const d = new Date(Date.UTC(latestPeriod.year, latestPeriod.month - 1 - offset, 1));
      monthBuckets.push({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 });
    }

    const revenueSeries = monthBuckets.map(({ year, month }) => {
      const mStr = `${year}-${String(month).padStart(2, '0')}`;
      const mInvs = reconciledInvoices.filter((i) => i.periodYear === year && i.periodMonth === month);
      const collected = mInvs.reduce((s, i) => s + i.reconciledPaidAmount, 0);
      const billed = mInvs.reduce((s, i) => s + i.amount, 0);
      const pending = mInvs.reduce((s, i) => s + i.reconciledBalanceDue, 0);
      const expense = allExpenses
        .filter((e) => e.expenseDate.startsWith(mStr))
        .reduce((s, e) => s + e.amount, 0);
      return {
        label: formatMonthYear(month, year),
        billed,
        collected,
        pending,
        expense,
      };
    });

    const tenantMap = new Map(allTenants.map((t) => [t.id, t]));
    const propMap = new Map(orgProperties.map((p) => [p.id, p]));
    const bedMap = new Map(allBeds.map((b) => [b.id, b]));
    const roomMap = new Map(allRooms.map((r) => [r.id, r]));

    const statusOrder: Record<string, number> = { OVERDUE: 0, PARTIAL: 1, UNPAID: 2, PENDING: 2 };
    const unpaidInvoices = reconciledInvoices
      .filter((inv) => inv.reconciledStatus !== 'PAID' && inv.reconciledBalanceDue > 0)
      .map((inv) => {
        const t = tenantMap.get(inv.tenantId);
        const p = propMap.get(inv.propertyId);
        const bed = t?.bedId ? bedMap.get(t.bedId) : undefined;
        const room = bed ? roomMap.get(bed.roomId) : undefined;
        return {
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          tenantId: inv.tenantId,
          tenantName: t?.name || 'Resident',
          tenantPhone: t?.phone || '',
          whatsappNotificationConsent: Boolean(t?.whatsappNotificationConsent),
          whatsappOptedOut: Boolean(t?.whatsappNotificationOptOutAt),
          propertyName: p?.name || '',
          roomNumber: room?.roomNumber || '',
          bedLabel: bed?.bedLabel || '',
          dueDate: inv.dueDate,
          amount: inv.amount,
          paidAmount: inv.reconciledPaidAmount,
          balanceDue: inv.reconciledBalanceDue,
          status: inv.reconciledStatus,
          periodLabel: formatMonthYear(inv.periodMonth, inv.periodYear),
        };
      })
      .sort((a, b) => {
        const sDiff = (statusOrder[a.status] ?? 3) - (statusOrder[b.status] ?? 3);
        return sDiff !== 0 ? sDiff : b.balanceDue - a.balanceDue;
      });

    const upcomingMoveOuts = allTenants
      .filter((t) => !isHistoricalTenantRecord(t) && t.status === 'NOTICE')
      .map((t) => {
        const bed = t.bedId ? bedMap.get(t.bedId) : undefined;
        const room = bed ? roomMap.get(bed.roomId) : undefined;
        return {
          id: t.id,
          name: t.name,
          phone: t.phone,
          propertyName: propMap.get(t.propertyId)?.name || '',
          roomNumber: room?.roomNumber || '',
          bedLabel: bed?.bedLabel || '',
          leaveDate: t.leaveDate,
          noticeRequestedAt: t.noticeRequestedAt,
          securityDeposit: t.securityDeposit,
        };
      });

    const currentMonthPrefix = `${latestPeriod.year}-${String(latestPeriod.month).padStart(2, '0')}`;
    const currentMonthExpenseTotal = allExpenses
      .filter((e) => e.expenseDate.startsWith(currentMonthPrefix))
      .reduce((s, e) => s + e.amount, 0);

    const priorityRank: Record<string, number> = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
    const unresolvedComplaints = allComplaints
      .filter((c) => c.status !== 'RESOLVED')
      .map((c) => {
        const t = c.tenantId ? tenantMap.get(c.tenantId) : undefined;
        const p = propMap.get(c.propertyId);
        const bed = t?.bedId ? bedMap.get(t.bedId) : undefined;
        const room = bed ? roomMap.get(bed.roomId) : undefined;
        return {
          id: c.id,
          title: c.title,
          category: c.category,
          priority: c.priority,
          status: c.status,
          tenantName: t?.name || 'Resident',
          tenantPhone: t?.phone || '',
          propertyName: p?.name || '',
          roomNumber: room?.roomNumber || '',
          bedLabel: bed?.bedLabel || '',
          createdAt: c.createdAt,
        };
      })
      .sort((a, b) => {
        const pDiff = (priorityRank[a.priority] ?? 4) - (priorityRank[b.priority] ?? 4);
        return pDiff !== 0 ? pDiff : new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });

    const rawNewEnquiries = allEnquiries
      .filter((e) => e.status === 'NEW_ENQUIRY')
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    let newEnquiries = rawNewEnquiries.map((e) => ({
      id: e.id,
      name: e.name,
      phone: e.phone,
      propertyName: propMap.get(e.propertyId)?.name || '',
      sharingPreference: e.preferredRoomType,
      expectedMoveIn: e.moveInDate,
      createdAt: e.createdAt,
      isMasked: false,
    }));

    if (rawNewEnquiries.length > 0 && !deps.database) {
      const leadConfig = await resolveEffectiveLeadConfig().catch(() => null);
      if (leadConfig?.leadMonetizationEnabled) {
        const ctx = await buildOrgLeadAccessContext({
          executor: database,
          organizationId: orgId,
          config: leadConfig,
        });
        newEnquiries = rawNewEnquiries.map((e) => {
          const access = ctx.accessByEnquiryId.get(e.id);
          const base = {
            id: e.id,
            name: e.name,
            phone: e.phone,
            propertyName: propMap.get(e.propertyId)?.name || '',
            sharingPreference: e.preferredRoomType,
            expectedMoveIn: e.moveInDate,
            createdAt: e.createdAt,
          };
          if (!access) return { ...base, isMasked: false };
          const masked = applyEnquiryMasking(base, access);
          return { ...base, phone: masked.phone, isMasked: masked.isMasked };
        });
      }
    }

    const maintenanceBedsList = allBeds
      .filter((b) => b.status === 'MAINTENANCE' && rentableRoomIds.has(b.roomId))
      .map((b) => {
        const room = roomMap.get(b.roomId);
        const prop = propMap.get(b.propertyId);
        return {
          bedId: b.id,
          bedLabel: b.bedLabel,
          roomNumber: room?.roomNumber || '',
          propertyId: b.propertyId,
          propertyName: prop?.name || '',
          notes: b.notes || '',
        };
      });

    const invoicesByTenantInput = new Map<number, ResidentInvoiceDueInput[]>();
    for (const inv of reconciledInvoices) {
      const arr = invoicesByTenantInput.get(inv.tenantId) ?? [];
      arr.push({
        id: inv.id,
        invoiceNumber: inv.invoiceNumber,
        periodYear: inv.periodYear,
        periodMonth: inv.periodMonth,
        periodLabel: formatMonthYear(inv.periodMonth, inv.periodYear),
        amount: inv.amount,
        paidAmount: inv.reconciledPaidAmount,
        balanceDue: inv.reconciledBalanceDue,
        status: inv.status === 'PENDING' && inv.reconciledBalanceDue > 0 && todayStr <= inv.dueDate ? 'PENDING' : inv.reconciledStatus,
        dueDate: inv.dueDate,
        source: inv.source,
        isHistoricalImport: inv.isHistoricalImport,
        originalRentAmount: inv.originalRentAmount,
        notes: inv.notes,
      });
      invoicesByTenantInput.set(inv.tenantId, arr);
    }

    const residentDueSplits = Array.from(invoicesByTenantInput.entries())
      .map(([tenantId, list]) => {
        const t = tenantMap.get(tenantId);
        const p = t ? propMap.get(t.propertyId) : undefined;
        const split = computeResidentDueBreakdown(list, currentCalendarYm, {
          status: t?.status,
          joinDate: t?.joinDate,
          billingMode: p?.billingMode,
          billingDay: p?.billingDay,
          asOfDate: todayStr,
        });
        if (split.totalDue <= 0) return null;
        const bed = t?.bedId ? bedMap.get(t.bedId) : undefined;
        const room = bed ? roomMap.get(bed.roomId) : undefined;
        const tenantOpenInvoices = list
          .filter((inv) => inv.balanceDue > 0)
          .sort((a, b) => a.periodYear - b.periodYear || a.periodMonth - b.periodMonth || a.id - b.id)
          .map((inv) => ({
            invoiceId: inv.id,
            invoiceNumber: inv.invoiceNumber,
            periodLabel: inv.periodLabel || formatMonthYear(inv.periodMonth, inv.periodYear),
            periodYear: inv.periodYear,
            periodMonth: inv.periodMonth,
            totalAmount: inv.amount,
            paidAmount: inv.paidAmount,
            balanceDue: inv.balanceDue,
            dueDate: inv.dueDate,
            status: inv.status,
            source: inv.source ?? 'NORMAL',
          }));
        return {
          tenantId,
          tenantName: t?.name || 'Resident',
          tenantPhone: t?.phone || '',
          propertyId: t?.propertyId ?? 0,
          propertyName: p?.name || '',
          roomNumber: room?.roomNumber || '',
          bedLabel: bed?.bedLabel || '',
          ...split,
          dueBreakdown: split,
          openInvoices: tenantOpenInvoices,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => b.totalDue - a.totalDue);

    const invoiceById = new Map(reconciledInvoices.map((inv) => [inv.id, inv]));
    const disputedPaymentsList = livePayments
      .filter(
        (p) =>
          p.approvalStatus === 'APPROVED' &&
          p.source !== 'REVERSAL' &&
          p.studentConfirmationStatus === 'DISPUTED' &&
          invoiceById.has(p.invoiceId)
      )
      .map((p) => {
        const inv = invoiceById.get(p.invoiceId)!;
        const t = tenantMap.get(p.tenantId);
        const prop = propMap.get(inv.propertyId);
        return {
          paymentId: p.id,
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          tenantId: p.tenantId,
          tenantName: t?.name || 'Resident',
          propertyName: prop?.name || '',
          amount: p.amount,
          method: p.method,
          paidAt: p.paidAt,
          reason: p.studentDisputeReason || 'Mismatch flagged by student',
          disputedAt: p.studentDisputedAt,
        };
      });
    const disputedPaymentsCount = disputedPaymentsList.length;

    return res.json({
      periodLabel: formatMonthYear(latestPeriod.month, latestPeriod.year),
      kpis: {
        occupancyPct,
        totalBeds,
        occupiedBeds,
        vacantBeds,
        reservedBeds,
        maintenanceBeds,
        rentableRooms,
        managementRoomsCount,
        totalStudents,
        collectedThisMonth,
        pendingThisMonth,
        currentMonthPending,
        pastArrearsPending,
        openComplaints,
        newLeads,
        pendingUpiApprovals,
        disputedPaymentsCount,
      },
      residentDueSplits,
      financialSummary: {
        periodLabel: formatMonthYear(latestPeriod.month, latestPeriod.year),
        monthlyIncome: collectedThisMonth,
        monthlyExpenses: currentMonthExpenseTotal,
        netProfit: collectedThisMonth - currentMonthExpenseTotal,
      },
      revenueSeries,
      overdueTenants: unpaidInvoices.slice(0, 6),
      unpaidInvoices,
      overdueTotalCount: unpaidInvoices.length,
      upcomingMoveOuts,
      needsAttention: {
        overdueInvoices: unpaidInvoices.filter((i) => i.status === 'OVERDUE'),
        partialInvoices: unpaidInvoices.filter((i) => i.status === 'PARTIAL'),
        pendingInvoices: unpaidInvoices.filter((i) => i.status === 'UNPAID' || (i.status as string) === 'PENDING'),
        unresolvedComplaints,
        newEnquiries,
        maintenanceBeds: maintenanceBedsList,
        disputedPayments: disputedPaymentsList,
      },
      properties: orgProperties.filter((p) => allowedIds.includes(p.id)),
    });
  } catch (err) {
    logServerError('dashboard.get_failed', err, {
      req,
      res,
      actorId: req.user?.id,
      organizationId: req.user?.organizationId,
    });
    return res.status(500).json({ error: 'Failed to load dashboard metrics' });
  }
  });

  return router;
}

export const dashboardRouter = createDashboardRouter();
