import { Router } from 'express';
import { and, asc, count, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { db, schema } from '../../db/index.ts';
import {
  formatBedLabel,
  formatMonthYear,
} from '../../lib/format.ts';
import {
  calculateAdmissionInvoice,
  calculateDepositSettlement,
  checkPlanFeatureAccess,
  checkPlanTenantLimit,
  computeResidentDueBreakdown,
  deriveInvoiceStatus,
  formatYearMonth,
  getMonthDueDateYmd,
  parseYearMonth,
  reconcileInvoiceWithPayments,
  type PastDueItemSummary,
  type ResidentInvoiceDueInput,
} from '../../lib/billing.ts';
import { isSubscriptionsEnabled } from '../../lib/entitlements.ts';
import {
  createTenantSchema,
  moveOutTenantSchema,
  ownerMoveOutReviewSchema,
  swapTenantBedsSchema,
  transferTenantSchema,
  updateTenantProfileSchema,
} from '../../lib/validation.ts';
import {
  AuthRequest,
  canAccessProperty,
  getAllowedPropertyIds,
  requireAuth,
  requireRole,
} from '../../middleware/auth.ts';
import {
  canAssociateTenantDocument,
  canAttachUploadedFileReference,
  isUploadedFileReference,
  parseUploadedFileId,
  resolvePropertyFilter,
} from './authorization.ts';
import { getIstTodayYmd, loadWhatsappReceiptOutboxMap, mapOutboxRowToWhatsappReceipt } from '../paymentReceiptHelpers.ts';
import { logAudit, recordAuditTx } from '../audit.ts';
import { allocateNextFyInvoiceNumber } from '../billingEngine.ts';
import { isLogbookAutomationActive } from '../logbookSetupPolicy.ts';
import { ensureOrgCurrentMonthBillingIfDue } from '../autoBillingCatchup.ts';
import {
  buildHistoricalTenantValues,
  createHistoricalStaySchema,
  isActiveHostelProperty,
  isHistoricalTenantRecord,
  updateHistoricalStaySchema,
} from '../historicalLogbookPolicy.ts';
import { enqueueOutboxNotificationSafe } from '../transactionalOutbox.ts';
import { processNotificationOutbox } from '../notifications.ts';
import { logServerError } from '../safeLogger.ts';
import { findOrgPaymentConflict } from '../paymentDeduplication.ts';
import {
  acquireAdvisoryLockIfSupported,
  buildConflictPayload,
  extractRequestIdempotencyKey,
  isPgUniqueViolation,
  normalizeComparableText,
  normalizePhone10,
  type DuplicateConflictRecord,
} from '../utils/duplicatePrevention.ts';

export class AdmissionHttpError extends Error {
  status: number;
  code?: string;
  conflictRecord?: DuplicateConflictRecord;
  constructor(status: number, message: string, code?: string, conflictRecord?: DuplicateConflictRecord) {
    super(message);
    this.status = status;
    this.code = code;
    this.conflictRecord = conflictRecord;
  }
}

export const tenantsRouter = Router();

export interface EnrichedTenantItem {
  id: number;
  propertyId: number;
  name: string;
  phone: string | null;
  email: string | null;
  userId?: number | null;
  accountLinkStatus?: string;
  recordSource?: string | null;
  historicalRoomNumber?: string | null;
  historicalBedLabel?: string | null;
  propertyName: string;
  propertyRecordStatus?: string;
  bedLabel: string;
  roomNumber: string;
  roomType?: string;
  status: string;
  monthlyRent: number | null;
  securityDeposit: number;
  joinDate: string;
  leaveDate?: string | null;
  occupation: string;
  companyOrCollege: string;
  whatsappNotificationConsent?: boolean;
  whatsappNotificationOptOutAt?: Date | string | null;
  balanceDue: number;
  currentMonthDue?: number;
  currentMonthLabel?: string;
  currentMonthStatus?: string;
  currentMonthDueDate?: string | null;
  currentMonthInvoiceId?: number | null;
  pastMonthsDue?: number;
  pastMonthsCount?: number;
  pastDuesBreakdown?: PastDueItemSummary[];
  paidTotal: number;
  invoiceCount: number;
  rentStatus: 'NO_INVOICE' | 'PAID' | 'PARTIAL' | 'OVERDUE' | 'UNPAID';
  openInvoiceCount: number;
  openInvoices?: Array<{
    invoiceId: number;
    invoiceNumber: string;
    periodYear: number;
    periodMonth: number;
    periodLabel: string;
    totalAmount: number;
    paidAmount: number;
    balanceDue: number;
  }>;
  openInvoice: {
    invoiceId: number;
    invoiceNumber: string;
    periodLabel: string;
    totalAmount: number;
    paidAmount: number;
    balanceDue: number;
  } | null;
  createdAt?: Date | string;
}

export function queryTenantsList(
  allEnriched: EnrichedTenantItem[],
  options: {
    propertyId?: number | null;
    recordSource?: string;
    statusFilter?: string;
    dueOnly?: boolean;
    search?: string;
    sortBy?: string;
    page?: number;
    pageSize?: number;
  }
) {
  const page = Math.max(1, Number(options.page || 1));
  const pageSize = Math.min(100, Math.max(5, Number(options.pageSize || 25)));
  const statusFilter = String(options.statusFilter || 'ALL').toUpperCase();
  const recordSourceFilter = String(options.recordSource || 'ALL').toUpperCase();
  const dueOnly = Boolean(options.dueOnly) || statusFilter === 'DUES';
  const search = String(options.search || '').trim().toLowerCase();
  const sortBy = String(options.sortBy || 'DUE_DESC').toUpperCase();

  let scoped = allEnriched;
  if (options.propertyId) {
    scoped = scoped.filter((t) => t.propertyId === options.propertyId);
  }
  if (recordSourceFilter === 'LIVE' || recordSourceFilter === 'HISTORICAL_IMPORT') {
    scoped = scoped.filter((t) => (t.recordSource ?? 'LIVE') === recordSourceFilter);
  }

  // Summary totals across the hostel/source scope (before Dues/All/Moved-out tab & search)
  const totalOutstanding = scoped.reduce((sum, t) => sum + Math.max(0, t.balanceDue), 0);
  const owingCount = scoped.filter((t) => t.balanceDue > 0).length;
  const counts = {
    dues: owingCount,
    all: scoped.length,
    movedOut: scoped.filter((t) => t.status === 'LEFT').length,
  };

  let filtered = scoped;
  if (statusFilter !== 'ALL' && statusFilter !== 'DUES') {
    filtered = filtered.filter((t) => t.status === statusFilter);
  }
  if (dueOnly) {
    filtered = filtered.filter((t) => t.balanceDue > 0);
  }
  if (search) {
    filtered = filtered.filter(
      (t) =>
        t.name.toLowerCase().includes(search) ||
        (t.phone || '').toLowerCase().includes(search) ||
        t.bedLabel.toLowerCase().includes(search) ||
        (t.roomNumber || '').toLowerCase().includes(search) ||
        (t.companyOrCollege || '').toLowerCase().includes(search) ||
        (t.propertyName || '').toLowerCase().includes(search)
    );
  }

  const sorted = [...filtered].sort((a, b) => {
    if (sortBy === 'NAME_ASC') {
      return a.name.localeCompare(b.name);
    }
    if (sortBy === 'RECENT') {
      const timeA = a.createdAt ? new Date(a.createdAt).getTime() : a.id;
      const timeB = b.createdAt ? new Date(b.createdAt).getTime() : b.id;
      return timeB - timeA;
    }
    // Default DUE_DESC: highest balance due first, then owing status, then active before moved out, then room/name
    if (b.balanceDue !== a.balanceDue) return b.balanceDue - a.balanceDue;
    const statusWeight = (s: string) => (s === 'LEFT' ? 1 : 0);
    if (statusWeight(a.status) !== statusWeight(b.status)) {
      return statusWeight(a.status) - statusWeight(b.status);
    }
    return a.name.localeCompare(b.name);
  });

  const total = sorted.length;
  const start = (page - 1) * pageSize;
  const tenants = sorted.slice(start, start + pageSize);

  return {
    tenants,
    total,
    page,
    pageSize,
    totalOutstanding,
    owingCount,
    counts,
  };
}

tenantsRouter.get('/', requireAuth, requireRole('OWNER', 'MANAGER'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    await ensureOrgCurrentMonthBillingIfDue(user.organizationId);
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(5, Number(req.query.pageSize || 25)));
    const search = String(req.query.search || '').trim();
    const statusFilter = String(req.query.status || 'ALL').toUpperCase();
    const recordSourceFilter = String(req.query.recordSource || 'ALL').toUpperCase();
    const sortBy = String(req.query.sortBy || 'DUE_DESC').toUpperCase();
    const dueOnly = String(req.query.dueOnly || 'false') === 'true';

    const orgProps = await db
      .select()
      .from(schema.properties)
      .where(and(eq(schema.properties.organizationId, user.organizationId), isNull(schema.properties.deletedAt)));

    const allowedIds = getAllowedPropertyIds(user, orgProps.map((p) => p.id));
    const propertyFilter = resolvePropertyFilter(req.query.propertyId, allowedIds);
    if (propertyFilter.kind === 'invalid') {
      return res.status(400).json({ error: 'Invalid propertyId filter' });
    }
    if (propertyFilter.kind === 'forbidden') {
      return res.status(403).json({ error: 'Access denied to this property' });
    }
    const propertyIdFilter = propertyFilter.kind === 'selected' ? propertyFilter.propertyId : null;
    if (allowedIds.length === 0) {
      return res.json({
        tenants: [],
        total: 0,
        page,
        pageSize,
        totalOutstanding: 0,
        owingCount: 0,
        counts: { dues: 0, all: 0, movedOut: 0 },
      });
    }

    const [allTenants, allBeds, allRooms, allInvoices, approvedPayments] = await Promise.all([
      db
        .select()
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.organizationId, user.organizationId),
            inArray(schema.tenants.propertyId, allowedIds),
            isNull(schema.tenants.deletedAt)
          )
        )
        .orderBy(desc(schema.tenants.createdAt)),
      db
        .select()
        .from(schema.beds)
        .where(
          and(
            eq(schema.beds.organizationId, user.organizationId),
            inArray(schema.beds.propertyId, allowedIds)
          )
        ),
      db
        .select()
        .from(schema.rooms)
        .where(
          and(
            eq(schema.rooms.organizationId, user.organizationId),
            inArray(schema.rooms.propertyId, allowedIds)
          )
        ),
      db
        .select()
        .from(schema.invoices)
        .where(
          and(
            eq(schema.invoices.organizationId, user.organizationId),
            inArray(schema.invoices.propertyId, allowedIds)
          )
        ),
      db
        .select()
        .from(schema.payments)
        .where(
          and(
            eq(schema.payments.organizationId, user.organizationId),
            inArray(
              schema.payments.invoiceId,
              db
                .select({ id: schema.invoices.id })
                .from(schema.invoices)
                .where(
                  and(
                    eq(schema.invoices.organizationId, user.organizationId),
                    inArray(schema.invoices.propertyId, allowedIds)
                  )
                )
            ),
            eq(schema.payments.approvalStatus, 'APPROVED')
          )
        ),
    ]);

    const propMap = new Map(orgProps.map((p) => [p.id, p]));
    const bedMap = new Map(allBeds.map((b) => [b.id, b]));
    const roomMap = new Map(allRooms.map((r) => [r.id, r]));

    const paymentsByInvoice = new Map<number, typeof approvedPayments>();
    for (const p of approvedPayments) {
      const arr = paymentsByInvoice.get(p.invoiceId) ?? [];
      arr.push(p);
      paymentsByInvoice.set(p.invoiceId, arr);
    }

    const todayStr = getIstTodayYmd();
    const currentYm = todayStr.slice(0, 7);
    const reconciledInputsByTenant = new Map<number, ResidentInvoiceDueInput[]>();
    const statsByTenant = new Map<
      number,
      {
        balanceDue: number;
        paidTotal: number;
        invoiceCount: number;
        hasOverdue: boolean;
        hasPartial: boolean;
        openInvoices: Array<{
          invoiceId: number;
          invoiceNumber: string;
          periodYear: number;
          periodMonth: number;
          periodLabel: string;
          totalAmount: number;
          paidAmount: number;
          balanceDue: number;
        }>;
      }
    >();

    for (const inv of allInvoices) {
      const reconciled = reconcileInvoiceWithPayments(inv, paymentsByInvoice.get(inv.id) ?? [], todayStr);
      const list = reconciledInputsByTenant.get(inv.tenantId) ?? [];
      list.push({
        id: inv.id,
        invoiceNumber: inv.invoiceNumber,
        periodYear: inv.periodYear,
        periodMonth: inv.periodMonth,
        periodLabel: formatMonthYear(inv.periodMonth, inv.periodYear),
        amount: inv.amount,
        paidAmount: reconciled.paidAmount,
        balanceDue: reconciled.balanceDue,
        status: inv.status === 'PENDING' && reconciled.balanceDue > 0 && todayStr <= inv.dueDate ? 'PENDING' : reconciled.status,
        dueDate: inv.dueDate,
        source: inv.source,
        isHistoricalImport: inv.isHistoricalImport,
        originalRentAmount: inv.originalRentAmount,
        notes: inv.notes,
      });
      reconciledInputsByTenant.set(inv.tenantId, list);

      const prev = statsByTenant.get(inv.tenantId) ?? {
        balanceDue: 0,
        paidTotal: 0,
        invoiceCount: 0,
        hasOverdue: false,
        hasPartial: false,
        openInvoices: [],
      };
      prev.balanceDue += reconciled.balanceDue;
      prev.paidTotal += reconciled.paidAmount;
      prev.invoiceCount += 1;
      if (reconciled.status === 'OVERDUE') prev.hasOverdue = true;
      if (reconciled.status === 'PARTIAL' || (reconciled.balanceDue > 0 && reconciled.paidAmount > 0)) {
        prev.hasPartial = true;
      }
      if (reconciled.balanceDue > 0) {
        prev.openInvoices.push({
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          periodYear: inv.periodYear,
          periodMonth: inv.periodMonth,
          periodLabel: formatMonthYear(inv.periodMonth, inv.periodYear),
          totalAmount: inv.amount,
          paidAmount: reconciled.paidAmount,
          balanceDue: reconciled.balanceDue,
        });
      }
      statsByTenant.set(inv.tenantId, prev);
    }

    const enriched: EnrichedTenantItem[] = allTenants.map((t) => {
      const bed = t.bedId ? bedMap.get(t.bedId) : undefined;
      const room = bed ? roomMap.get(bed.roomId) : undefined;
      const prop = propMap.get(t.propertyId);
      const stats = statsByTenant.get(t.id);
      const dueSplit = computeResidentDueBreakdown(reconciledInputsByTenant.get(t.id) ?? [], currentYm, {
        status: t.status,
        joinDate: t.joinDate,
        billingMode: prop?.billingMode,
        billingDay: prop?.billingDay,
        asOfDate: todayStr,
      });
      const balanceDue = stats?.balanceDue ?? 0;
      const paidTotal = stats?.paidTotal ?? 0;
      const invoiceCount = stats?.invoiceCount ?? 0;

      let rentStatus: 'NO_INVOICE' | 'PAID' | 'PARTIAL' | 'OVERDUE' | 'UNPAID' = 'NO_INVOICE';
      if (invoiceCount > 0) {
        if (balanceDue <= 0) rentStatus = 'PAID';
        else if (stats?.hasOverdue) rentStatus = 'OVERDUE';
        else if (stats?.hasPartial) rentStatus = 'PARTIAL';
        else rentStatus = 'UNPAID';
      }

      const sortedOpen = [...(stats?.openInvoices ?? [])].sort(
        (a, b) => a.periodYear - b.periodYear || a.periodMonth - b.periodMonth || a.invoiceId - b.invoiceId
      );
      const firstOpen = sortedOpen[0]
        ? {
            invoiceId: sortedOpen[0].invoiceId,
            invoiceNumber: sortedOpen[0].invoiceNumber,
            periodLabel: sortedOpen[0].periodLabel,
            totalAmount: sortedOpen[0].totalAmount,
            paidAmount: sortedOpen[0].paidAmount,
            balanceDue: sortedOpen[0].balanceDue,
          }
        : null;

      const isHistorical = isHistoricalTenantRecord(t);
      return {
        ...t,
        propertyName: prop?.name || '',
        propertyRecordStatus: prop?.recordStatus ?? 'ACTIVE',
        bedLabel: isHistorical ? (t.historicalBedLabel || 'Historical') : (bed?.bedLabel || 'Unassigned'),
        roomNumber: isHistorical ? (t.historicalRoomNumber || '') : (room?.roomNumber || ''),
        roomType: room?.roomType || '',
        balanceDue,
        currentMonthDue: dueSplit.currentMonthDue,
        currentMonthLabel: dueSplit.currentMonthLabel,
        currentMonthStatus: dueSplit.currentMonthStatus,
        currentMonthDueDate: dueSplit.currentMonthDueDate,
        currentMonthInvoiceId: dueSplit.currentMonthInvoiceId,
        pastMonthsDue: dueSplit.pastMonthsDue,
        pastMonthsCount: dueSplit.pastMonthsCount,
        pastDuesBreakdown: dueSplit.pastDuesBreakdown,
        paidTotal,
        invoiceCount,
        rentStatus,
        openInvoiceCount: sortedOpen.length,
        openInvoices: sortedOpen,
        openInvoice: firstOpen,
      };
    });

    const result = queryTenantsList(enriched, {
      propertyId: propertyIdFilter,
      recordSource: recordSourceFilter,
      statusFilter,
      dueOnly,
      search,
      sortBy,
      page,
      pageSize,
    });

    return res.json(result);
  } catch (err) {
    logServerError('tenants.list_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to load tenants' });
  }
});

export interface AdmitTenantTxParams {
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0];
  actor: {
    id: number;
    organizationId: number;
    name: string;
    role: 'ADMIN' | 'OWNER' | 'MANAGER' | 'TENANT';
  };
  data: import('zod').infer<typeof createTenantSchema>;
  suppressNotifications?: boolean;
  auditWriter?: typeof recordAuditTx;
}

export async function admitTenantTx(params: AdmitTenantTxParams) {
  const { tx, actor: user, data } = params;
  const auditWriter = params.auditWriter ?? recordAuditTx;

  const cleanPhone = data.phone.replace(/\D/g, '').slice(-10);
  const emergencyPhone = data.emergencyContactPhone
    ? data.emergencyContactPhone.replace(/\D/g, '').slice(-10)
    : '';
  const emailLower = data.email ? data.email.trim().toLowerCase() : null;
  const todayStr = getIstTodayYmd();
  const currentYm = todayStr.slice(0, 7);
  const resolvedJoinMonth = data.joiningMonth ?? data.joinDate?.slice(0, 7) ?? currentYm;
  const resolvedJoinDate = data.joinDate ?? `${resolvedJoinMonth}-01`;
  const pastDuesList = [...(data.pastDues ?? [])].sort((a, b) =>
    a.periodMonth.localeCompare(b.periodMonth)
  );
  if (pastDuesList.some((entry) => entry.periodMonth >= currentYm)) {
    throw new AdmissionHttpError(400, 'Past due entries must be for months strictly before the current month.');
  }
  if (resolvedJoinMonth === currentYm && pastDuesList.length > 0) {
    throw new AdmissionHttpError(400, 'Residents joining in the current month cannot have past-month dues.');
  }

  const isBookMigration =
    data.admissionType === 'BOOK_MIGRATION' ||
    pastDuesList.length > 0 ||
    resolvedJoinMonth < currentYm;
  const hasUnifiedBilling = Boolean(data.currentMonthBilling) || pastDuesList.length > 0;
  const enableWhatsapp = params.suppressNotifications
    ? false
    : hasUnifiedBilling || isBookMigration
      ? !pastDuesList.length &&
        resolvedJoinMonth >= currentYm &&
        data.currentMonthBilling?.status !== 'PAID' &&
        data.currentMonthBilling?.status !== 'START_NEXT_MONTH' &&
        data.bookBillingOption !== 'DUE_THIS_MONTH' &&
        data.sendWhatsappWelcome === true
      : data.sendWhatsappWelcome !== false;
  const idDocumentFileId = data.idDocumentUrl ? parseUploadedFileId(data.idDocumentUrl) : null;
  if (data.idDocumentUrl && idDocumentFileId === null) {
    throw new AdmissionHttpError(400, 'ID documents must be uploaded before they can be assigned');
  }

  // Serialize admission requests within an organization so the idempotency key,
  // tenant, invoice, and audit record are committed as one logical operation.
  const [lockedOrganization] = await tx
    .select()
    .from(schema.organizations)
    .where(eq(schema.organizations.id, user.organizationId))
    .for('update')
    .limit(1);
  if (!lockedOrganization) throw new AdmissionHttpError(404, 'Organization not found.');

  if (data.idempotencyKey) {
    const [priorAdmission] = await tx
      .select({ entityId: schema.auditLogs.entityId, metadata: schema.auditLogs.metadata })
      .from(schema.auditLogs)
      .where(
        and(
          eq(schema.auditLogs.organizationId, user.organizationId),
          eq(schema.auditLogs.action, 'TENANT_ONBOARDED'),
          eq(schema.auditLogs.entityType, 'TENANT'),
          sql`${schema.auditLogs.metadata}->>'idempotencyKey' = ${data.idempotencyKey}`
        )
      )
      .limit(1);
    if (priorAdmission) {
      const tenantId = Number(priorAdmission.entityId);
      const invoiceId = Number(priorAdmission.metadata.invoiceId);
      const [existingTenant] = await tx
        .select()
        .from(schema.tenants)
        .where(and(eq(schema.tenants.id, tenantId), eq(schema.tenants.organizationId, user.organizationId)))
        .limit(1);
      const [existingBed] = existingTenant?.bedId
        ? await tx.select().from(schema.beds).where(
            and(
              eq(schema.beds.id, existingTenant.bedId),
              eq(schema.beds.organizationId, user.organizationId),
              eq(schema.beds.propertyId, existingTenant.propertyId)
            )
          ).limit(1)
        : [];
      const [existingInvoice] = Number.isSafeInteger(invoiceId) && invoiceId > 0
        ? await tx.select().from(schema.invoices).where(
            and(
              eq(schema.invoices.id, invoiceId),
              eq(schema.invoices.organizationId, user.organizationId),
              eq(schema.invoices.tenantId, tenantId)
            )
          ).limit(1)
        : [];
      if (!existingTenant || !existingBed) {
        throw new AdmissionHttpError(409, 'The original admission result could not be fully recovered. Contact support before retrying.');
      }
      return {
        tenant: existingTenant,
        bed: existingBed,
        invoice: existingInvoice ?? null,
        payment: null,
        idempotentReplay: true,
        enableWhatsapp,
        isBookMigration,
      };
    }
  }

  const [property] = await tx
    .select({
      id: schema.properties.id,
      recordStatus: schema.properties.recordStatus,
      deletedAt: schema.properties.deletedAt,
      billingDay: schema.properties.billingDay,
      billingMode: schema.properties.billingMode,
      automationEnabled: schema.properties.automationEnabled,
      logbookActivatedAt: schema.properties.logbookActivatedAt,
      logbookActivatedByUserId: schema.properties.logbookActivatedByUserId,
    })
    .from(schema.properties)
    .where(
      and(
        eq(schema.properties.id, data.propertyId),
        eq(schema.properties.organizationId, user.organizationId),
        isNull(schema.properties.deletedAt)
      )
    )
    .for('update')
    .limit(1);
  if (!property) throw new AdmissionHttpError(404, 'Property not found.');
  if (!isActiveHostelProperty(property)) {
    throw new AdmissionHttpError(409, 'Archived or closed hostels cannot admit live residents.');
  }

  if (isSubscriptionsEnabled()) {
    const [tenantCountRow] = await tx
      .select({ total: count() })
      .from(schema.tenants)
      .where(
        and(
          eq(schema.tenants.organizationId, user.organizationId),
          eq(schema.tenants.recordSource, 'LIVE'),
          inArray(schema.tenants.status, ['ACTIVE', 'NOTICE']),
          isNull(schema.tenants.deletedAt)
        )
      );
    const studentFeature = checkPlanFeatureAccess({
      feature: 'students',
      planTier: lockedOrganization.planTier,
      subscription: lockedOrganization,
    });
    if (!studentFeature.allowed) {
      throw new AdmissionHttpError(
        studentFeature.subscriptionBlocked ? 402 : 403,
        studentFeature.message || 'Student management is not included in your plan.'
      );
    }
    const tenantLimit = checkPlanTenantLimit({
      planTier: lockedOrganization.planTier,
      currentTenants: tenantCountRow?.total ?? 0,
      tenantsToAdd: 1,
      subscription: lockedOrganization,
    });
    if (!tenantLimit.allowed) {
      throw new AdmissionHttpError(
        tenantLimit.subscriptionBlocked ? 402 : 403,
        tenantLimit.message || 'Resident limit reached.'
      );
    }
  }

  if (idDocumentFileId !== null) {
    const [file] = await tx
      .select()
      .from(schema.uploadedFiles)
      .where(eq(schema.uploadedFiles.id, idDocumentFileId))
      .for('update')
      .limit(1);
    if (
      !file ||
      file.organizationId !== user.organizationId ||
      file.ownerUserId !== user.id ||
      !file.isPrivate ||
      file.status !== 'READY' ||
      file.tenantId !== null
    ) {
      throw new AdmissionHttpError(403, 'Only your own ready unassigned ID document can be linked to a tenant.');
    }
  }

  if (data.idempotencyKey) {
    const [dupPay] = await tx
      .select({ id: schema.payments.id })
      .from(schema.payments)
      .where(
        and(
          eq(schema.payments.organizationId, user.organizationId),
          eq(schema.payments.idempotencyKey, data.idempotencyKey)
        )
      )
      .limit(1);
    if (dupPay) {
      throw new AdmissionHttpError(409, 'Duplicate submission detected. Admission payment already recorded.');
    }
  }

  const [bed] = await tx
    .select()
    .from(schema.beds)
    .where(
      and(
        eq(schema.beds.id, data.bedId),
        eq(schema.beds.propertyId, data.propertyId),
        eq(schema.beds.organizationId, user.organizationId)
      )
    )
    .for('update')
    .limit(1);

  if (!bed) {
    throw new AdmissionHttpError(404, 'Selected bed not found in this property');
  }
  const [bedRoom] = await tx
    .select({
      id: schema.rooms.id,
      roomCategory: schema.rooms.roomCategory,
      roomNumber: schema.rooms.roomNumber,
    })
    .from(schema.rooms)
    .where(and(eq(schema.rooms.id, bed.roomId), eq(schema.rooms.organizationId, user.organizationId)))
    .limit(1);
  if (bedRoom?.roomCategory === 'MANAGEMENT') {
    throw new AdmissionHttpError(
      400,
      `Room ${bedRoom.roomNumber} is a non-billable Management room and cannot be assigned to students.`
    );
  }
  if (bed.status === 'OCCUPIED' || bed.status === 'MAINTENANCE') {
    throw new AdmissionHttpError(
      409,
      `${formatBedLabel(bed.bedLabel)} is currently ${bed.status} and cannot be assigned.`,
      'BED_UNAVAILABLE',
      { entityType: 'BED', id: bed.id, label: bed.bedLabel, viewUrl: `/dashboard/properties?propertyId=${data.propertyId}` }
    );
  }

  if (cleanPhone.length >= 10 && typeof (tx as { execute?: unknown }).execute === 'function') {
    await acquireAdvisoryLockIfSupported(tx, `tenant-phone:${data.propertyId}`, cleanPhone);
    await acquireAdvisoryLockIfSupported(
      tx,
      `tenant-org-name-phone:${user.organizationId}`,
      `${normalizeComparableText(data.name)}:${cleanPhone}`
    );
    const activeOrgTenants = await tx
      .select({
        id: schema.tenants.id,
        propertyId: schema.tenants.propertyId,
        name: schema.tenants.name,
        status: schema.tenants.status,
        phone: schema.tenants.phone,
      })
      .from(schema.tenants)
      .where(
        and(
          eq(schema.tenants.organizationId, user.organizationId),
          isNull(schema.tenants.deletedAt),
          inArray(schema.tenants.status, ['ACTIVE', 'NOTICE'])
        )
      );
    const normIncomingName = normalizeComparableText(data.name);
    const dupPhoneTenant = activeOrgTenants.find((t) => {
      const tPhone = normalizePhone10(t.phone);
      if (t.propertyId === data.propertyId && tPhone === cleanPhone) return true;
      return tPhone === cleanPhone && normalizeComparableText(t.name) === normIncomingName;
    });
    if (dupPhoneTenant) {
      throw new AdmissionHttpError(
        409,
        dupPhoneTenant.propertyId === data.propertyId
          ? `An existing student (${dupPhoneTenant.name}) with this mobile number was found in this hostel. Review the existing record before creating another.`
          : `Duplicate student blocked: ${dupPhoneTenant.name} (${cleanPhone}) is already active in another hostel of this organization.`,
        dupPhoneTenant.propertyId === data.propertyId
          ? 'DUPLICATE_STUDENT_PHONE'
          : 'DUPLICATE_STUDENT_IN_ORG',
        {
          entityType: 'TENANT',
          id: dupPhoneTenant.id,
          label: `${dupPhoneTenant.name} (${cleanPhone})`,
          viewUrl: `/dashboard/tenants/${dupPhoneTenant.id}`,
          editUrl: `/dashboard/tenants/${dupPhoneTenant.id}`,
          status: dupPhoneTenant.status,
        }
      );
    }
  }

  const now = new Date();
  const [tenant] = await tx
    .insert(schema.tenants)
    .values({
      organizationId: user.organizationId,
      propertyId: data.propertyId,
      bedId: bed.id,
      userId: null,
      name: data.name,
      phone: cleanPhone,
      email: emailLower,
      idType: data.idType || 'Aadhaar',
      idNumberMasked: data.idNumberMasked || '',
      idDocumentUrl: data.idDocumentUrl || null,
      occupation: data.occupation || 'Resident',
      companyOrCollege: data.companyOrCollege || '',
      permanentAddress: data.permanentAddress || '',
      emergencyContactName: data.emergencyContactName || '',
      emergencyContactPhone: emergencyPhone,
      joinDate: resolvedJoinDate,
      status: 'ACTIVE',
      monthlyRent: data.monthlyRent,
      securityDeposit: data.securityDeposit,
      depositStatus: 'HELD',
      idempotencyKey: data.idempotencyKey,
      whatsappNotificationConsent: enableWhatsapp,
      whatsappNotificationConsentAt: enableWhatsapp ? now : null,
      whatsappNotificationOptOutAt: null,
    })
    .returning();

  if (idDocumentFileId !== null) {
    const [associatedFile] = await tx
      .update(schema.uploadedFiles)
      .set({ tenantId: tenant.id })
      .where(
        and(
          eq(schema.uploadedFiles.id, idDocumentFileId),
          eq(schema.uploadedFiles.organizationId, tenant.organizationId),
          eq(schema.uploadedFiles.ownerUserId, user.id),
          eq(schema.uploadedFiles.isPrivate, true),
          eq(schema.uploadedFiles.status, 'READY'),
          isNull(schema.uploadedFiles.tenantId)
        )
      )
      .returning({ id: schema.uploadedFiles.id });
    if (!associatedFile) {
      throw new AdmissionHttpError(409, 'ID document association changed while creating the tenant.');
    }
  }

  await tx
    .update(schema.beds)
    .set({ status: 'OCCUPIED', updatedAt: new Date() })
    .where(eq(schema.beds.id, bed.id));

  const [org] = await tx
    .select()
    .from(schema.organizations)
    .where(eq(schema.organizations.id, user.organizationId))
    .limit(1);

  const admissionInv = calculateAdmissionInvoice({
    monthlyRent: data.monthlyRent,
    joinDate: resolvedJoinDate,
    gstRatePct: org?.gstRatePct ?? 0,
    dueDaysAfterInvoice: org?.dueDaysAfterInvoice ?? 5,
    asOfDate: todayStr,
  });

  let createdInvoice: typeof schema.invoices.$inferSelect | null = null;
  let createdPayment: typeof schema.payments.$inferSelect | null = null;

  if (hasUnifiedBilling) {
    const curParsed = parseYearMonth(currentYm)!;
    const defaultDueDay = Math.min(28, Math.max(1, (property.billingDay || 1) + (org?.dueDaysAfterInvoice ?? 4)));

    for (const arrear of pastDuesList) {
      const parsedYm = parseYearMonth(arrear.periodMonth);
      if (!parsedYm) continue;
      const daysInPastMonth = new Date(Date.UTC(parsedYm.year, parsedYm.month, 0)).getUTCDate();
      const periodStart = `${arrear.periodMonth}-01`;
      const periodEnd = `${arrear.periodMonth}-${String(daysInPastMonth).padStart(2, '0')}`;
      const dueDate = getMonthDueDateYmd(parsedYm.year, parsedYm.month, defaultDueDay);
      const invNum = await allocateNextFyInvoiceNumber(
        user.organizationId,
        parsedYm.year,
        parsedYm.month,
        tx
      );
      const [pastInv] = await tx
        .insert(schema.invoices)
        .values({
          organizationId: user.organizationId,
          propertyId: data.propertyId,
          tenantId: tenant.id,
          invoiceNumber: invNum,
          periodMonth: parsedYm.month,
          periodYear: parsedYm.year,
          periodStart,
          periodEnd,
          items: [
            {
              label: arrear.note?.trim()
                ? `Past rent due (${arrear.note.trim()})`
                : 'Past rent due (migrated from register)',
              type: 'RENT',
              amount: arrear.dueAmount,
            },
          ],
          amount: arrear.dueAmount,
          originalRentAmount: arrear.originalRentAmount ?? data.monthlyRent,
          paidAmount: 0,
          source: 'HISTORICAL_ARREAR',
          isHistoricalImport: true,
          dueDate,
          status: 'OVERDUE',
          isProRata: false,
          notes: arrear.note?.trim() || 'Past due balance imported during onboarding.',
        })
        .returning();
      if (!createdInvoice) createdInvoice = pastInv;
    }

    if (data.currentMonthBilling) {
      const daysInCurMonth = new Date(Date.UTC(curParsed.year, curParsed.month, 0)).getUTCDate();
      const curStart = `${currentYm}-01`;
      const curEnd = `${currentYm}-${String(daysInCurMonth).padStart(2, '0')}`;
      const curDueDate =
        data.currentMonthBilling.dueDate ||
        getMonthDueDateYmd(curParsed.year, curParsed.month, defaultDueDay);
      const curInvNum = await allocateNextFyInvoiceNumber(
        user.organizationId,
        curParsed.year,
        curParsed.month,
        tx
      );

      const billingBasis = data.currentMonthBilling.billingBasis ?? 'FULL_MONTH';
      const useProRata =
        billingBasis === 'PRO_RATA' &&
        resolvedJoinMonth >= currentYm &&
        admissionInv.isProRata;
      const basisAmount = useProRata ? admissionInv.amount : data.monthlyRent;

      if (
        data.currentMonthBilling.status === 'UNPAID' ||
        data.currentMonthBilling.status === 'PARTIAL'
      ) {
        const isPartial = data.currentMonthBilling.status === 'PARTIAL';
        const dueAmt = Math.max(
          1,
          data.currentMonthBilling.dueAmount ?? (isPartial ? data.monthlyRent : basisAmount)
        );
        const [curInv] = await tx
          .insert(schema.invoices)
          .values({
            organizationId: user.organizationId,
            propertyId: data.propertyId,
            tenantId: tenant.id,
            invoiceNumber: curInvNum,
            periodMonth: curParsed.month,
            periodYear: curParsed.year,
            periodStart: useProRata && !isPartial ? admissionInv.periodStart : curStart,
            periodEnd: curEnd,
            items: [
              {
                label: isPartial
                  ? 'Current month remaining balance'
                  : useProRata
                    ? `Pro-rata Rent (${admissionInv.billableDays}/${admissionInv.totalDaysInMonth} days)`
                    : 'Monthly Bed Rent (Full Month)',
                type: 'RENT',
                amount: dueAmt,
              },
            ],
            amount: dueAmt,
            originalRentAmount: isPartial ? data.monthlyRent : null,
            paidAmount: 0,
            source: 'NORMAL',
            isHistoricalImport: false,
            dueDate: curDueDate,
            status: todayStr > curDueDate ? 'OVERDUE' : 'PENDING',
            isProRata: isPartial ? false : useProRata,
            notes: isPartial
              ? `Remaining unpaid of ₹${data.monthlyRent.toLocaleString('en-IN')} monthly rent.`
              : useProRata
                ? `Pro-rated for ${admissionInv.billableDays} of ${admissionInv.totalDaysInMonth} days.`
                : 'Full 30-day / monthly rent (not pro-rated).',
          })
          .returning();
        createdInvoice = curInv;
      } else {
        const isPaid = data.currentMonthBilling.status === 'PAID';
        const settledAmt = isPaid ? Math.max(0, basisAmount) : 0;
        const [markerInv] = await tx
          .insert(schema.invoices)
          .values({
            organizationId: user.organizationId,
            propertyId: data.propertyId,
            tenantId: tenant.id,
            invoiceNumber: curInvNum,
            periodMonth: curParsed.month,
            periodYear: curParsed.year,
            periodStart: useProRata && isPaid ? admissionInv.periodStart : curStart,
            periodEnd: curEnd,
            items: [
              {
                label: isPaid
                  ? useProRata
                    ? `Current month paid (Pro-rata ${admissionInv.billableDays}/${admissionInv.totalDaysInMonth} days)`
                    : 'Current month paid (Full Month — not pro-rated)'
                  : 'Monthly billing starts next month',
                type: 'RENT',
                amount: 0,
              },
            ],
            amount: 0,
            originalRentAmount: isPaid ? settledAmt : null,
            paidAmount: 0,
            source: 'NORMAL',
            isHistoricalImport: true,
            dueDate: curDueDate,
            status: 'PAID',
            isProRata: isPaid ? useProRata : false,
            notes: isPaid
              ? useProRata
                ? `Settled at onboarding (Pro-rata ₹${settledAmt.toLocaleString('en-IN')} for ${admissionInv.billableDays}/${admissionInv.totalDaysInMonth} days); auto-billing starts next month.`
                : `Settled at onboarding (Full 30-day / monthly ₹${settledAmt.toLocaleString('en-IN')} — not pro-rated); auto-billing starts next month.`
              : 'Current month skipped; auto-billing starts next month.',
          })
          .returning();
        if (!createdInvoice) createdInvoice = markerInv;
      }
    }
  } else if (isBookMigration && data.bookBillingOption) {
    const periodYear = Number(todayStr.slice(0, 4));
    const periodMonth = Number(todayStr.slice(5, 7));
    const daysInMonth = new Date(Date.UTC(periodYear, periodMonth, 0)).getUTCDate();
    const ymPrefix = todayStr.slice(0, 7);
    const periodStart = `${ymPrefix}-01`;
    const periodEnd = `${ymPrefix}-${String(daysInMonth).padStart(2, '0')}`;
    const invNum = await allocateNextFyInvoiceNumber(
      user.organizationId,
      periodYear,
      periodMonth,
      tx
    );

    if (data.bookBillingOption === 'PAID_THIS_MONTH') {
      const settledAmt =
        data.paidAmountThisMonth && data.paidAmountThisMonth > 0
          ? data.paidAmountThisMonth
          : data.monthlyRent;
      const [inv] = await tx
        .insert(schema.invoices)
        .values({
          organizationId: user.organizationId,
          propertyId: data.propertyId,
          tenantId: tenant.id,
          invoiceNumber: invNum,
          periodMonth,
          periodYear,
          periodStart,
          periodEnd,
          items: [
            {
              label: 'Current month rent (migrated from book — Paid)',
              type: 'RENT',
              amount: settledAmt,
            },
          ],
          amount: settledAmt,
          paidAmount: settledAmt,
          source: 'OPENING_BALANCE',
          dueDate: todayStr,
          status: 'PAID',
          isProRata: false,
          notes: 'Book migration: marked paid for current month.',
        })
        .returning();
      createdInvoice = inv;

      const [pmt] = await tx
        .insert(schema.payments)
        .values({
          organizationId: user.organizationId,
          invoiceId: inv.id,
          tenantId: tenant.id,
          amount: settledAmt,
          source: 'HISTORICAL_IMPORT',
          method: 'CASH',
          reference: `BOOK-${inv.invoiceNumber}`,
          approvalStatus: 'APPROVED',
          paidAt: todayStr,
          recordedByUserId: user.id,
          notes: 'Book migration payment imported on admission.',
        })
        .returning();
      createdPayment = pmt ?? null;
    } else if (data.bookBillingOption === 'DUE_THIS_MONTH') {
      const pendingAmt = Math.max(1, data.pendingAmountThisMonth ?? data.monthlyRent);
      const [inv] = await tx
        .insert(schema.invoices)
        .values({
          organizationId: user.organizationId,
          propertyId: data.propertyId,
          tenantId: tenant.id,
          invoiceNumber: invNum,
          periodMonth,
          periodYear,
          periodStart,
          periodEnd,
          items: [
            {
              label: 'Pending rent due from hostel book (current month)',
              type: 'RENT',
              amount: pendingAmt,
            },
          ],
          amount: pendingAmt,
          paidAmount: 0,
          source: 'OPENING_BALANCE',
          dueDate: todayStr,
          status: 'UNPAID',
          isProRata: false,
          notes: 'Book migration: pending current-month balance from physical register.',
        })
        .returning();
      createdInvoice = inv;
    } else {
      const [inv] = await tx
        .insert(schema.invoices)
        .values({
          organizationId: user.organizationId,
          propertyId: data.propertyId,
          tenantId: tenant.id,
          invoiceNumber: invNum,
          periodMonth,
          periodYear,
          periodStart,
          periodEnd,
          items: [
            {
              label: 'Book migration — monthly billing starts next month',
              type: 'RENT',
              amount: 0,
            },
          ],
          amount: 0,
          paidAmount: 0,
          source: 'OPENING_BALANCE',
          dueDate: todayStr,
          status: 'PAID',
          isProRata: false,
          notes: 'Book migration: current month skipped; billing starts next month.',
        })
        .returning();
      createdInvoice = inv;
    }
  } else if (data.generateJoiningInvoice !== false && admissionInv.amount > 0) {
    const invNum = await allocateNextFyInvoiceNumber(
      user.organizationId,
      admissionInv.periodYear,
      admissionInv.periodMonth,
      tx
    );

    const [inv] = await tx
      .insert(schema.invoices)
      .values({
        organizationId: user.organizationId,
        propertyId: data.propertyId,
        tenantId: tenant.id,
        invoiceNumber: invNum,
        periodMonth: admissionInv.periodMonth,
        periodYear: admissionInv.periodYear,
        periodStart: admissionInv.periodStart,
        periodEnd: admissionInv.periodEnd,
        items: admissionInv.items,
        amount: admissionInv.amount,
        paidAmount: 0,
        dueDate: admissionInv.dueDate,
        status: admissionInv.status,
        isProRata: admissionInv.isProRata,
      })
      .returning();
    createdInvoice = inv;
  }

  if (data.enquiryId) {
    await tx
      .update(schema.enquiries)
      .set({ status: 'CONVERTED_TO_STUDENT', updatedAt: new Date() })
      .where(
        and(
          eq(schema.enquiries.id, data.enquiryId),
          eq(schema.enquiries.organizationId, user.organizationId)
        )
      );
  }

  await auditWriter(tx, {
    organizationId: user.organizationId,
    propertyId: tenant.propertyId,
    actorUserId: user.id,
    actorName: user.name,
    actorRole: user.role,
    action: 'TENANT_ONBOARDED',
    module: 'STUDENT',
    eventCategory: 'CREATE',
    entityType: 'TENANT',
    entityId: tenant.id,
    idempotencyKey: `tenant-onboarded:${tenant.id}`,
    metadata: {
      propertyId: tenant.propertyId,
      bedId: bed.id,
      bedLabel: bed.bedLabel,
      enquiryId: data.enquiryId ?? null,
      invoiceId: createdInvoice?.id ?? null,
      invoiceStatus: createdInvoice?.status ?? null,
      initialPaidAmount: createdPayment?.amount ?? 0,
      ...(isBookMigration || hasUnifiedBilling
        ? {
            admissionType: data.admissionType,
            joiningMonth: resolvedJoinMonth,
            pastDuesCount: pastDuesList.length,
            pastDuesTotal: pastDuesList.reduce((s, item) => s + item.dueAmount, 0),
            ...(data.currentMonthBilling ? { currentMonthBillingStatus: data.currentMonthBilling.status } : {}),
            ...(data.bookBillingOption ? { bookBillingOption: data.bookBillingOption } : {}),
          }
        : {}),
      idempotencyKey: data.idempotencyKey,
    },
  });

  return {
    tenant,
    bed,
    invoice: createdInvoice,
    payment: createdPayment,
    idempotentReplay: false,
    enableWhatsapp,
    isBookMigration,
  };
}

export function createAdmitTenantHandler(deps: HistoricalStayHandlersDeps = {}) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;
  const enqueueOutbox = deps.enqueueOutbox ?? enqueueOutboxNotificationSafe;
  const processOutboxFn = deps.processOutbox ?? processNotificationOutbox;

  return async (req: AuthRequest, res: any) => {
  try {
    const user = req.user!;
    if (
      req.body?.paymentOption === 'PAYMENT_RECEIVED' ||
      (req.body?.initialPaymentAmount !== undefined && Number(req.body.initialPaymentAmount) > 0)
    ) {
      return res.status(400).json({
        error: 'Admission cannot record rent payments. Submit and review rent from the billing workflow after admission.',
      });
    }
    const parsed = createTenantSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid tenant data' });
    }

    const data = parsed.data;
    if (!canAccessProperty(user, data.propertyId)) {
      return res.status(403).json({ error: 'Access denied to this property' });
    }

    const result = await database.transaction((tx) =>
      admitTenantTx({
        tx,
        actor: user,
        data,
        auditWriter,
      })
    );

    const whatsappEnabledForAdmission = result.enableWhatsapp;
    const isBookMigration = result.isBookMigration;
    let whatsappWelcome: {
      enabled: boolean;
      status: 'SENT' | 'QUEUED' | 'FAILED' | 'SKIPPED' | 'NOT_SENT';
      outboxId: number | null;
      reason: string | null;
      canRetry: boolean;
    } = {
      enabled: whatsappEnabledForAdmission,
      status: 'NOT_SENT',
      outboxId: null,
      reason: !whatsappEnabledForAdmission
        ? isBookMigration
          ? 'WhatsApp alerts are skipped during hostel book migration.'
          : 'WhatsApp welcome message was unchecked during admission.'
        : null,
      canRetry: Boolean(result.tenant.phone && !result.tenant.whatsappNotificationOptOutAt),
    };

    if (!result.idempotentReplay && (!deps.database || deps.enqueueOutbox || deps.processOutbox)) {
      const baseKey = `tenant-admit:${result.tenant.id}`;
      const waIdempotencyKey = `${baseKey}:wa`;
      if (whatsappEnabledForAdmission && result.tenant.phone && result.tenant.whatsappNotificationConsent && !result.tenant.whatsappNotificationOptOutAt) {
        let propName = 'Your Hostel';
        let roomLabel = result.bed.bedLabel;
        if (!deps.database) {
          const [[propRow], [roomRow]] = await Promise.all([
            db
              .select({ name: schema.properties.name })
              .from(schema.properties)
              .where(eq(schema.properties.id, result.tenant.propertyId))
              .limit(1),
            db
              .select({ roomNumber: schema.rooms.roomNumber })
              .from(schema.rooms)
              .where(eq(schema.rooms.id, result.bed.roomId))
              .limit(1),
          ]);
          if (propRow?.name) propName = propRow.name;
          if (roomRow?.roomNumber) roomLabel = `Room ${roomRow.roomNumber} · ${result.bed.bedLabel}`;
        }

        const outboxId = await enqueueOutbox({
          organizationId: user.organizationId,
          propertyId: result.tenant.propertyId,
          tenantId: result.tenant.id,
          channel: 'WHATSAPP',
          notificationType: 'TENANT_ADMISSION',
          idempotencyKey: waIdempotencyKey,
          payloadJson: {
            recipient: result.tenant.phone,
            propertyName: propName,
            tenantName: result.tenant.name,
            roomLabel,
            joinDate: result.tenant.joinDate,
          },
        });

        if (outboxId !== null) {
          try {
            await processOutboxFn(undefined, new Date(), 5);
          } catch (dispatchErr) {
            logServerError('tenants.admission_whatsapp_dispatch_failed', dispatchErr, {
              req,
              actorId: user.id,
              organizationId: user.organizationId,
              context: { tenantId: result.tenant.id, outboxId },
            });
          }

          let outboxRow: {
            id: number;
            idempotencyKey: string;
            status: string;
            lastError: string | null;
          } | null = null;
          if (deps.outboxRowLoader) {
            outboxRow = await deps.outboxRowLoader({
              organizationId: user.organizationId,
              idempotencyKey: waIdempotencyKey,
            });
          } else if (!deps.database) {
            const [row] = await db
              .select({
                id: schema.notificationOutbox.id,
                idempotencyKey: schema.notificationOutbox.idempotencyKey,
                status: schema.notificationOutbox.status,
                lastError: schema.notificationOutbox.lastError,
              })
              .from(schema.notificationOutbox)
              .where(
                and(
                  eq(schema.notificationOutbox.organizationId, user.organizationId),
                  eq(schema.notificationOutbox.idempotencyKey, waIdempotencyKey)
                )
              )
              .limit(1);
            outboxRow = row ?? null;
          }

          const rawStatus = (outboxRow?.status ?? 'PENDING').toUpperCase();
          whatsappWelcome = {
            enabled: true,
            status:
              rawStatus === 'SENT' || rawStatus === 'DELIVERED' || rawStatus === 'READ'
                ? 'SENT'
                : rawStatus === 'FAILED'
                  ? 'FAILED'
                  : rawStatus === 'SKIPPED'
                    ? 'SKIPPED'
                    : 'QUEUED',
            outboxId: outboxRow?.id ?? outboxId,
            reason: outboxRow?.lastError ?? null,
            canRetry: rawStatus !== 'SENT' && rawStatus !== 'DELIVERED' && rawStatus !== 'READ',
          };
        }
      }
    }

    return res.status(result.idempotentReplay ? 200 : 201).json({
      tenant: result.tenant,
      invoice: result.invoice,
      payment: result.payment,
      whatsappWelcome,
      idempotentReplay: result.idempotentReplay,
    });
  } catch (err: any) {
    if (err instanceof AdmissionHttpError) {
      return res.status(err.status).json(
        buildConflictPayload({
          error: err.message,
          code: err.code || 'ADMISSION_CONFLICT',
          conflictRecord: err.conflictRecord,
        })
      );
    }
    if (isPgUniqueViolation(err, 'tenants_active_property_phone_unique_idx')) {
      return res.status(409).json(
        buildConflictPayload({
          error: 'An existing active student with this mobile number was found in this hostel.',
          code: 'DUPLICATE_STUDENT_PHONE',
        })
      );
    }
    if (isPgUniqueViolation(err, 'tenants_active_bed_idx')) {
      return res.status(409).json(
        buildConflictPayload({
          error: 'This bed is already assigned to an active student.',
          code: 'BED_ALREADY_OCCUPIED',
        })
      );
    }
    if (isPgUniqueViolation(err)) {
      return res.status(409).json(buildConflictPayload({ error: 'Duplicate submission detected.', code: 'DUPLICATE_SUBMISSION' }));
    }
    logServerError('tenants.create_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to onboard tenant' });
  }
  };
}

tenantsRouter.post('/', requireAuth, requireRole('OWNER', 'MANAGER'), createAdmitTenantHandler());

export interface HistoricalStayHandlersDeps {
  database?: typeof db;
  auditWriter?: typeof recordAuditTx;
  enqueueOutbox?: typeof enqueueOutboxNotificationSafe;
  processOutbox?: typeof processNotificationOutbox;
  outboxRowLoader?: (params: {
    organizationId: number;
    idempotencyKey: string;
  }) => Promise<{ id: number; idempotencyKey: string; status: string; lastError: string | null } | null>;
}

export function createHistoricalStayHandlers(deps: HistoricalStayHandlersDeps = {}) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;

  const createHistoricalStayHandler = async (req: AuthRequest, res: any) => {
    try {
      const user = req.user!;
      const parsed = createHistoricalStaySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid historical stay details' });
      }
      const d = parsed.data;
      if (!canAccessProperty(user, d.propertyId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }
      const { key: idempotencyKey, invalid: invalidIdempotencyKey } = extractRequestIdempotencyKey(
        req,
        req.body?.idempotencyKey
      );
      if (invalidIdempotencyKey) {
        return res.status(400).json({ error: 'Idempotency-Key must be between 8 and 128 characters.' });
      }

      const result = await database.transaction(async (tx) => {
        await acquireAdvisoryLockIfSupported(tx, 'org-historical-stay', user.organizationId);
        if (idempotencyKey) {
          const [replayTenant] = await tx
            .select()
            .from(schema.tenants)
            .where(
              and(
                eq(schema.tenants.organizationId, user.organizationId),
                eq(schema.tenants.idempotencyKey, idempotencyKey)
              )
            )
            .limit(1);
          if (replayTenant) {
            return { tenant: replayTenant, invoice: null, payments: [], idempotentReplay: true };
          }
        }

        const [property] = await tx
          .select()
          .from(schema.properties)
          .where(
            and(
              eq(schema.properties.id, d.propertyId),
              eq(schema.properties.organizationId, user.organizationId),
              isNull(schema.properties.deletedAt)
            )
          )
          .limit(1);
        if (!property) {
          throw new AdmissionHttpError(404, 'Hostel property not found.');
        }

        if (typeof (tx as { execute?: unknown }).execute === 'function') {
          const cleanHistPhone = normalizePhone10(d.phone);
          const existingHist = await tx
            .select({
              id: schema.tenants.id,
              name: schema.tenants.name,
              phone: schema.tenants.phone,
              joinDate: schema.tenants.joinDate,
              leaveDate: schema.tenants.leaveDate,
            })
            .from(schema.tenants)
            .where(
              and(
                eq(schema.tenants.organizationId, user.organizationId),
                eq(schema.tenants.propertyId, d.propertyId),
                eq(schema.tenants.recordSource, 'HISTORICAL_IMPORT'),
                isNull(schema.tenants.deletedAt)
              )
            );
          const dupHist = existingHist.find(
            (h) =>
              normalizeComparableText(h.name) === normalizeComparableText(d.name) &&
              h.joinDate === d.joinDate &&
              (h.leaveDate ?? '') === d.leaveDate &&
              (!cleanHistPhone || normalizePhone10(h.phone) === cleanHistPhone)
          );
          if (dupHist) {
            throw new AdmissionHttpError(
              409,
              `Previous stay for "${dupHist.name}" (${dupHist.joinDate} to ${dupHist.leaveDate}) has already been recorded.`,
              'DUPLICATE_HISTORICAL_STAY',
              {
                entityType: 'TENANT',
                id: dupHist.id,
                label: dupHist.name,
                viewUrl: `/dashboard/tenants/${dupHist.id}`,
                editUrl: `/dashboard/tenants/${dupHist.id}`,
              }
            );
          }

          for (const paymentEntry of d.historicalPayments) {
            if (paymentEntry.method !== 'CASH' && paymentEntry.reference?.trim()) {
              await acquireAdvisoryLockIfSupported(
                tx,
                `payref:${user.organizationId}`,
                paymentEntry.reference.trim().toLowerCase()
              );
              const payConflict = await findOrgPaymentConflict(tx, {
                organizationId: user.organizationId,
                method: paymentEntry.method,
                reference: paymentEntry.reference,
                approvalStatuses: ['PENDING_APPROVAL', 'APPROVED'],
              });
              if (payConflict?.conflict === 'reference') {
                throw new AdmissionHttpError(
                  409,
                  `Payment reference "${paymentEntry.reference}" is already recorded on an active payment in your organization.`,
                  'DUPLICATE_PAYMENT_REFERENCE'
                );
              }
            }
          }
        }

        const tenantValues = buildHistoricalTenantValues({
          organizationId: user.organizationId,
          propertyId: d.propertyId,
          name: d.name,
          phone: d.phone,
          email: d.email,
          joinDate: d.joinDate,
          leaveDate: d.leaveDate,
          monthlyRent: d.monthlyRent,
          historicalRoomNumber: d.historicalRoomNumber,
          historicalBedLabel: d.historicalBedLabel,
          notes: d.notes,
          historicalPaymentNotes: d.historicalPaymentNotes,
        });

        const [createdTenant] = await tx
          .insert(schema.tenants)
          .values({ ...tenantValues, idempotencyKey })
          .returning();

        let createdInvoice: typeof schema.invoices.$inferSelect | null = null;
        const createdPayments: Array<typeof schema.payments.$inferSelect> = [];
        const historicalTotal = d.historicalPayments.reduce((sum, item) => sum + item.amount, 0);

        if (historicalTotal > 0) {
          const latestPaymentDate = d.historicalPayments.reduce(
            (latest, item) => (item.paidAt > latest ? item.paidAt : latest),
            d.leaveDate
          );
          const [yearText, monthText] = latestPaymentDate.split('-');
          const periodYear = Number(yearText);
          const periodMonth = Number(monthText);
          const invoiceNumber = await allocateNextFyInvoiceNumber(
            user.organizationId,
            periodYear,
            periodMonth,
            tx as never
          );
          const [inv] = await tx
            .insert(schema.invoices)
            .values({
              organizationId: user.organizationId,
              propertyId: d.propertyId,
              tenantId: createdTenant.id,
              invoiceNumber,
              periodMonth,
              periodYear,
              periodStart: d.joinDate,
              periodEnd: d.leaveDate,
              items: [
                {
                  label: 'Historical imported stay payments (not live rent)',
                  type: 'OTHER',
                  amount: historicalTotal,
                },
              ],
              amount: historicalTotal,
              paidAmount: historicalTotal,
              source: 'OPENING_BALANCE',
              dueDate: latestPaymentDate,
              status: 'PAID',
              notes: d.historicalPaymentNotes || 'Imported historical stay payment log (settled).',
            })
            .returning();
          createdInvoice = inv;

          for (const paymentEntry of d.historicalPayments) {
            const [payment] = await tx
              .insert(schema.payments)
              .values({
                organizationId: user.organizationId,
                invoiceId: inv.id,
                tenantId: createdTenant.id,
                amount: paymentEntry.amount,
                source: 'HISTORICAL_IMPORT',
                method: paymentEntry.method,
                reference: paymentEntry.reference,
                approvalStatus: 'APPROVED',
                paidAt: paymentEntry.paidAt,
                recordedByUserId: user.id,
                notes: paymentEntry.notes || 'Historical payment imported with previous stay.',
              })
              .returning();
            createdPayments.push(payment);
          }
        }

        await auditWriter(tx, {
          organizationId: user.organizationId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'HISTORICAL_STAY_CREATED',
          entityType: 'TENANT',
          entityId: createdTenant.id,
          metadata: {
            propertyId: d.propertyId,
            recordSource: 'HISTORICAL_IMPORT',
            historicalPaymentCount: createdPayments.length,
          },
        });

        return { tenant: createdTenant, invoice: createdInvoice, payments: createdPayments, idempotentReplay: false };
      });

      return res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      if (err instanceof AdmissionHttpError) {
        return res.status(err.status).json(
          buildConflictPayload({
            error: err.message,
            code: err.code || 'HISTORICAL_STAY_CONFLICT',
            conflictRecord: err.conflictRecord,
          })
        );
      }
      if (isPgUniqueViolation(err)) {
        return res.status(409).json(
          buildConflictPayload({
            error: 'Duplicate historical stay or invoice detected.',
            code: 'DUPLICATE_HISTORICAL_STAY',
          })
        );
      }
      logServerError('tenants.create_historical_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to save previous stay record' });
    }
  };

  const updateHistoricalStayHandler = async (req: AuthRequest, res: any) => {
    try {
      const user = req.user!;
      const tenantId = Number(req.params.id);
      if (!Number.isSafeInteger(tenantId) || tenantId < 1) {
        return res.status(404).json({ error: 'Historical stay record not found' });
      }
      const parsed = updateHistoricalStaySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid historical stay details' });
      }
      const d = parsed.data;

      const updated = await database.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(schema.tenants)
          .where(
            and(
              eq(schema.tenants.id, tenantId),
              eq(schema.tenants.organizationId, user.organizationId),
              isNull(schema.tenants.deletedAt)
            )
          )
          .for('update')
          .limit(1);
        if (!existing) throw new AdmissionHttpError(404, 'Historical stay record not found');
        if (!canAccessProperty(user, existing.propertyId)) throw new AdmissionHttpError(403, 'Access denied');
        if (!isHistoricalTenantRecord(existing)) {
          throw new AdmissionHttpError(409, 'Only historical logbook stays can be updated via this endpoint.');
        }

        const [saved] = await tx
          .update(schema.tenants)
          .set({
            name: d.name,
            phone: d.phone?.trim() ? d.phone.trim() : null,
            email: d.email?.trim() ? d.email.trim().toLowerCase() : null,
            joinDate: d.joinDate,
            leaveDate: d.leaveDate,
            monthlyRent: d.monthlyRent,
            historicalRoomNumber: d.historicalRoomNumber?.trim() || null,
            historicalBedLabel: d.historicalBedLabel?.trim() || null,
            notes: d.notes?.trim() || null,
            historicalPaymentNotes: d.historicalPaymentNotes?.trim() || null,
            updatedAt: new Date(),
          })
          .where(and(eq(schema.tenants.id, tenantId), eq(schema.tenants.organizationId, user.organizationId)))
          .returning();

        await auditWriter(tx, {
          organizationId: user.organizationId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'HISTORICAL_STAY_UPDATED',
          entityType: 'TENANT',
          entityId: tenantId,
          metadata: { propertyId: existing.propertyId },
        });

        return saved;
      });

      return res.json({ tenant: updated });
    } catch (err) {
      if (err instanceof AdmissionHttpError) {
        return res.status(err.status).json({ error: err.message });
      }
      logServerError('tenants.update_historical_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to update historical stay record' });
    }
  };

  return { createHistoricalStayHandler, updateHistoricalStayHandler };
}

const historicalStayHandlers = createHistoricalStayHandlers();
tenantsRouter.post('/historical', requireAuth, requireRole('OWNER', 'MANAGER'), historicalStayHandlers.createHistoricalStayHandler);
tenantsRouter.patch('/historical/:id', requireAuth, requireRole('OWNER', 'MANAGER'), historicalStayHandlers.updateHistoricalStayHandler);

tenantsRouter.get('/:id', requireAuth, requireRole('OWNER', 'MANAGER'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const tenantId = Number(req.params.id);

    const [tenant] = await db
      .select()
      .from(schema.tenants)
      .where(
        and(
          eq(schema.tenants.id, tenantId),
          eq(schema.tenants.organizationId, user.organizationId),
          isNull(schema.tenants.deletedAt)
        )
      )
      .limit(1);

    if (!tenant) {
      return res.status(404).json({ error: 'Tenant not found' });
    }
    if (!canAccessProperty(user, tenant.propertyId)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    await ensureOrgCurrentMonthBillingIfDue(user.organizationId);

    const [propRows, bedRows, tenantInvoices, tenantPayments, tenantComplaints, tenantMoveOutRequests] = await Promise.all([
      db.select().from(schema.properties).where(eq(schema.properties.id, tenant.propertyId)).limit(1),
      tenant.bedId ? db.select().from(schema.beds).where(eq(schema.beds.id, tenant.bedId)).limit(1) : Promise.resolve([]),
      db
        .select()
        .from(schema.invoices)
        .where(eq(schema.invoices.tenantId, tenant.id))
        .orderBy(desc(schema.invoices.periodYear), desc(schema.invoices.periodMonth)),
      db
        .select()
        .from(schema.payments)
        .where(eq(schema.payments.tenantId, tenant.id))
        .orderBy(desc(schema.payments.createdAt)),
      db
        .select()
        .from(schema.complaints)
        .where(eq(schema.complaints.tenantId, tenant.id))
        .orderBy(desc(schema.complaints.createdAt)),
      db
        .select()
        .from(schema.moveOutRequests)
        .where(and(eq(schema.moveOutRequests.tenantId, tenant.id), eq(schema.moveOutRequests.organizationId, user.organizationId)))
        .orderBy(desc(schema.moveOutRequests.createdAt)),
    ]);

    const bed = bedRows[0] || null;
    let room = null;
    if (bed) {
      const rRows = await db.select().from(schema.rooms).where(eq(schema.rooms.id, bed.roomId)).limit(1);
      room = rRows[0] || null;
    }

    const todayStr = getIstTodayYmd();
    const paymentsByInvoice = new Map<number, typeof tenantPayments>();
    for (const p of tenantPayments) {
      if (p.approvalStatus === 'APPROVED') {
        const arr = paymentsByInvoice.get(p.invoiceId) ?? [];
        arr.push(p);
        paymentsByInvoice.set(p.invoiceId, arr);
      }
    }

    const normalPaymentIds = tenantPayments
      .filter((p) => p.source !== 'REVERSAL' && p.approvalStatus === 'APPROVED')
      .map((p) => p.id);
    const [reversalRows, receiptOutboxMap] = await Promise.all([
      normalPaymentIds.length > 0
        ? db
            .select({ originalPaymentId: schema.paymentReversals.originalPaymentId })
            .from(schema.paymentReversals)
            .where(
              and(
                eq(schema.paymentReversals.organizationId, user.organizationId),
                inArray(schema.paymentReversals.originalPaymentId, normalPaymentIds)
              )
            )
        : Promise.resolve([]),
      loadWhatsappReceiptOutboxMap(db, user.organizationId, normalPaymentIds),
    ]);
    const reversedPaymentIds = new Set(reversalRows.map((row) => row.originalPaymentId));
    const enrichedPayments = tenantPayments.map((payment) => {
      const isReversed = reversedPaymentIds.has(payment.id);
      return {
        ...payment,
        isReversed,
        whatsappReceipt: mapOutboxRowToWhatsappReceipt({
          paymentId: payment.id,
          source: payment.source,
          approvalStatus: payment.approvalStatus,
          isReversed,
          outboxRow: receiptOutboxMap.get(payment.id) ?? null,
          tenantPhone: tenant.phone,
          whatsappConsent: tenant.whatsappNotificationConsent,
          whatsappOptOutAt: tenant.whatsappNotificationOptOutAt,
        }),
      };
    });

    const currentYm = todayStr.slice(0, 7);
    const reconciledInvoices = tenantInvoices.map((inv) => {
      const reconciled = reconcileInvoiceWithPayments(inv, paymentsByInvoice.get(inv.id) ?? [], todayStr);
      const effectiveStatus =
        inv.status === 'PENDING' && reconciled.balanceDue > 0 && todayStr <= inv.dueDate
          ? 'PENDING'
          : reconciled.status;
      return {
        ...inv,
        paidAmount: reconciled.paidAmount,
        balanceDue: reconciled.balanceDue,
        status: effectiveStatus,
        approvedPaymentCount: reconciled.approvedCount,
      };
    });

    const dueBreakdown = computeResidentDueBreakdown(
      reconciledInvoices.map((inv) => ({
        id: inv.id,
        invoiceNumber: inv.invoiceNumber,
        periodYear: inv.periodYear,
        periodMonth: inv.periodMonth,
        periodLabel: formatMonthYear(inv.periodMonth, inv.periodYear),
        amount: inv.amount,
        paidAmount: inv.paidAmount,
        balanceDue: inv.balanceDue,
        status: inv.status,
        dueDate: inv.dueDate,
        source: inv.source,
        isHistoricalImport: inv.isHistoricalImport,
        originalRentAmount: inv.originalRentAmount,
        notes: inv.notes,
      })),
      currentYm,
      {
        status: tenant.status,
        joinDate: tenant.joinDate,
        billingMode: propRows[0]?.billingMode,
        billingDay: propRows[0]?.billingDay,
        asOfDate: todayStr,
      }
    );
    const unpaidBalance = reconciledInvoices.reduce((s, inv) => s + inv.balanceDue, 0);

    return res.json({
      tenant,
      property: propRows[0] || null,
      bed,
      room,
      invoices: reconciledInvoices,
      payments: enrichedPayments,
      complaints: tenantComplaints,
      moveOutRequests: tenantMoveOutRequests,
      unpaidBalance,
      dueBreakdown,
      currentMonthDue: dueBreakdown.currentMonthDue,
      currentMonthLabel: dueBreakdown.currentMonthLabel,
      currentMonthStatus: dueBreakdown.currentMonthStatus,
      pastMonthsDue: dueBreakdown.pastMonthsDue,
      pastMonthsCount: dueBreakdown.pastMonthsCount,
      pastDuesBreakdown: dueBreakdown.pastDuesBreakdown,
    });
  } catch (err) {
    logServerError('tenants.get_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to load tenant profile' });
  }
});

tenantsRouter.post('/:id/unlink', requireAuth, requireRole('OWNER'),  async (req: AuthRequest, res) => {
  const user = req.user!;
  const tenantId = Number(req.params.id);
  if (!Number.isSafeInteger(tenantId) || tenantId < 1) {
    return res.status(404).json({ error: 'Tenant record not found.' });
  }

  try {
    const [existingTenant] = await db
      .select({
        id: schema.tenants.id,
        propertyId: schema.tenants.propertyId,
        recordSource: schema.tenants.recordSource,
      })
      .from(schema.tenants)
      .where(
        and(
          eq(schema.tenants.id, tenantId),
          eq(schema.tenants.organizationId, user.organizationId),
          isNull(schema.tenants.deletedAt)
        )
      )
      .limit(1);
    if (!existingTenant) return res.status(404).json({ error: 'Tenant record not found.' });
    if (!canAccessProperty(user, existingTenant.propertyId)) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    if (isHistoricalTenantRecord(existingTenant)) {
      return res.status(409).json({ error: 'Historical logbook stays do not have student portal accounts.' });
    }

    const [tenant] = await db
      .update(schema.tenants)
      .set({
        userId: null,
        accountLinkStatus: 'NO_ACCOUNT',
        linkedAt: null,
        linkCodeHash: null,
        linkCodeExpiresAt: null,
        linkRequestedByUserId: null,
        linkRequestedAt: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(schema.tenants.id, tenantId),
          eq(schema.tenants.organizationId, user.organizationId),
          isNull(schema.tenants.deletedAt)
        )
      )
      .returning({ id: schema.tenants.id, propertyId: schema.tenants.propertyId });
    if (!tenant) return res.status(404).json({ error: 'Tenant record not found.' });

    await logAudit({
      user,
      propertyId: tenant.propertyId,
      action: 'TENANT_ACCOUNT_UNLINKED',
      module: 'STUDENT',
      eventCategory: 'DELETE',
      entityType: 'TENANT',
      entityId: tenant.id,
      metadata: { propertyId: tenant.propertyId },
    });
    return res.status(204).end();
  } catch (err) {
    logServerError('tenants.unlink_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Tenant account could not be unlinked.' });
  }
});

export function createUpdateTenantHandler(deps: { database?: typeof db; auditWriter?: typeof recordAuditTx } = {}) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;
  return async (req: AuthRequest, res: any) => {
    try {
      const user = req.user!;
      const tenantId = Number(req.params.id);

      const [tenant] = await database
        .select()
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.id, tenantId),
            eq(schema.tenants.organizationId, user.organizationId),
            isNull(schema.tenants.deletedAt)
          )
        )
        .limit(1);

      if (!tenant) {
        return res.status(404).json({ error: 'Tenant not found' });
      }
      if (!canAccessProperty(user, tenant.propertyId)) {
        return res.status(403).json({ error: 'Access denied' });
      }
      if (isHistoricalTenantRecord(tenant)) {
        return res.status(409).json({
          error: 'Historical logbook stays must be edited from the Previous Stay workflow.',
        });
      }

      const parsed = updateTenantProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid tenant details' });
      }

      const d = parsed.data;
      const documentChangedPre = d.idDocumentUrl !== undefined && d.idDocumentUrl !== tenant.idDocumentUrl;
      if (documentChangedPre && (d.idDocumentUrl || null)) {
        if (parseUploadedFileId(d.idDocumentUrl || null) === null) {
          return res.status(400).json({ error: 'ID documents must be uploaded before they can be assigned' });
        }
      }

      const photoChangedPre = d.photoUrl !== undefined && d.photoUrl !== tenant.photoUrl;
      if (photoChangedPre && isUploadedFileReference(d.photoUrl || null)) {
        if (parseUploadedFileId(d.photoUrl || null) === null) {
          return res.status(400).json({ error: 'Invalid profile photo file URL' });
        }
      }

      const [updated] = await database.transaction(async (tx) => {
        const [lockedTenant] = await tx
          .select()
          .from(schema.tenants)
          .where(
            and(
              eq(schema.tenants.id, tenantId),
              eq(schema.tenants.organizationId, user.organizationId),
              isNull(schema.tenants.deletedAt)
            )
          )
          .for('update')
          .limit(1);

        if (!lockedTenant) {
          throw new AdmissionHttpError(404, 'Tenant not found');
        }
        if (!canAccessProperty(user, lockedTenant.propertyId)) {
          throw new AdmissionHttpError(403, 'Access denied');
        }
        if (isHistoricalTenantRecord(lockedTenant)) {
          throw new AdmissionHttpError(
            409,
            'Historical logbook stays must be edited from the Previous Stay workflow.'
          );
        }

        const nextPhone = d.phone ? d.phone.replace(/\D/g, '').slice(-10) : lockedTenant.phone;
        const nextEmergencyPhone = d.emergencyContactPhone
          ? d.emergencyContactPhone.replace(/\D/g, '').slice(-10)
          : '';
        const documentChanged =
          d.idDocumentUrl !== undefined && d.idDocumentUrl !== lockedTenant.idDocumentUrl;
        const nextDocumentUrl = d.idDocumentUrl || null;
        let nextDocumentFileId: number | null = null;
        if (documentChanged && nextDocumentUrl) {
          nextDocumentFileId = parseUploadedFileId(nextDocumentUrl);
          if (nextDocumentFileId === null) {
            throw new AdmissionHttpError(400, 'ID documents must be uploaded before they can be assigned');
          }
        }

        const photoChanged = d.photoUrl !== undefined && d.photoUrl !== lockedTenant.photoUrl;
        const nextPhotoUrl = d.photoUrl || null;
        let nextPhotoFileId: number | null = null;
        if (photoChanged && isUploadedFileReference(nextPhotoUrl)) {
          nextPhotoFileId = parseUploadedFileId(nextPhotoUrl);
          if (nextPhotoFileId === null) {
            throw new AdmissionHttpError(400, 'Invalid profile photo file URL');
          }
        }

        const previousFileId = documentChanged ? parseUploadedFileId(lockedTenant.idDocumentUrl) : null;
        const previousPhotoFileId = photoChanged ? parseUploadedFileId(lockedTenant.photoUrl) : null;
        const lockFileIds = Array.from(
          new Set(
            [nextDocumentFileId, nextPhotoFileId, previousFileId, previousPhotoFileId].filter(
              (id): id is number => id !== null
            )
          )
        ).sort((a, b) => a - b);

        const lockedFileMap = new Map<
          number,
          {
            organizationId: number;
            ownerUserId: number | null;
            isPrivate: boolean;
            status: string;
            tenantId: number | null;
          }
        >();

        if (lockFileIds.length > 0) {
          const lockedFiles = await tx
            .select({
              id: schema.uploadedFiles.id,
              organizationId: schema.uploadedFiles.organizationId,
              ownerUserId: schema.uploadedFiles.ownerUserId,
              isPrivate: schema.uploadedFiles.isPrivate,
              status: schema.uploadedFiles.status,
              tenantId: schema.uploadedFiles.tenantId,
            })
            .from(schema.uploadedFiles)
            .where(inArray(schema.uploadedFiles.id, lockFileIds))
            .orderBy(asc(schema.uploadedFiles.id))
            .for('update');
          for (const f of lockedFiles) {
            lockedFileMap.set(f.id, f);
          }
        }

        if (nextDocumentFileId !== null) {
          const docFile = lockedFileMap.get(nextDocumentFileId);
          if (!docFile || !canAssociateTenantDocument(user, lockedTenant, docFile)) {
            throw new AdmissionHttpError(
              403,
              'Only your own ready uploaded ID documents can be assigned to a tenant'
            );
          }
        }

        if (nextPhotoFileId !== null) {
          const photoFile = lockedFileMap.get(nextPhotoFileId);
          if (
            !photoFile ||
            !canAttachUploadedFileReference(user, photoFile, { allowedTenantId: lockedTenant.id })
          ) {
            throw new AdmissionHttpError(
              403,
              'Only your own ready uploaded photos can be assigned to a tenant'
            );
          }
        }

        if (documentChanged) {
          const activePhotoFileId = photoChanged
            ? nextPhotoFileId
            : parseUploadedFileId(lockedTenant.photoUrl);
          if (
            previousFileId !== null &&
            previousFileId !== nextDocumentFileId &&
            previousFileId !== activePhotoFileId
          ) {
            await tx
              .update(schema.uploadedFiles)
              .set({ tenantId: null })
              .where(
                and(
                  eq(schema.uploadedFiles.id, previousFileId),
                  eq(schema.uploadedFiles.tenantId, lockedTenant.id)
                )
              );
          }

          if (nextDocumentFileId !== null) {
            const [associatedFile] = await tx
              .update(schema.uploadedFiles)
              .set({ tenantId: lockedTenant.id })
              .where(
                and(
                  eq(schema.uploadedFiles.id, nextDocumentFileId),
                  eq(schema.uploadedFiles.organizationId, lockedTenant.organizationId),
                  eq(schema.uploadedFiles.ownerUserId, user.id),
                  eq(schema.uploadedFiles.isPrivate, true),
                  eq(schema.uploadedFiles.status, 'READY'),
                  or(
                    isNull(schema.uploadedFiles.tenantId),
                    eq(schema.uploadedFiles.tenantId, lockedTenant.id)
                  )
                )
              )
              .returning({ id: schema.uploadedFiles.id });
            if (!associatedFile) {
              throw new AdmissionHttpError(
                409,
                'ID document association changed while updating the tenant.'
              );
            }
          }
        }

        if (photoChanged) {
          const activeDocumentFileId = documentChanged
            ? nextDocumentFileId
            : parseUploadedFileId(lockedTenant.idDocumentUrl);
          if (
            previousPhotoFileId !== null &&
            previousPhotoFileId !== nextPhotoFileId &&
            previousPhotoFileId !== activeDocumentFileId
          ) {
            await tx
              .update(schema.uploadedFiles)
              .set({ tenantId: null })
              .where(
                and(
                  eq(schema.uploadedFiles.id, previousPhotoFileId),
                  eq(schema.uploadedFiles.tenantId, lockedTenant.id)
                )
              );
          }

          if (nextPhotoFileId !== null) {
            const [associatedPhoto] = await tx
              .update(schema.uploadedFiles)
              .set({ tenantId: lockedTenant.id })
              .where(
                and(
                  eq(schema.uploadedFiles.id, nextPhotoFileId),
                  eq(schema.uploadedFiles.organizationId, lockedTenant.organizationId),
                  eq(schema.uploadedFiles.ownerUserId, user.id),
                  eq(schema.uploadedFiles.status, 'READY'),
                  or(
                    isNull(schema.uploadedFiles.tenantId),
                    eq(schema.uploadedFiles.tenantId, lockedTenant.id)
                  )
                )
              )
              .returning({ id: schema.uploadedFiles.id });
            if (!associatedPhoto) {
              throw new AdmissionHttpError(
                409,
                'Profile photo association changed while updating the tenant.'
              );
            }
          }
        }

        const normalizedNextEmail =
          d.email !== undefined ? (d.email.trim().toLowerCase() || null) : undefined;
        if (
          normalizedNextEmail !== undefined &&
          lockedTenant.userId !== null &&
          normalizedNextEmail !== (lockedTenant.email ?? null)?.toLowerCase()
        ) {
          throw new AdmissionHttpError(
            409,
            'Unlink the student portal account before changing their email address.'
          );
        }

        const normNextPhone10 = normalizePhone10(nextPhone);
        const normNextName = normalizeComparableText(d.name);
        if (
          normNextPhone10.length >= 10 &&
          (lockedTenant.status === 'ACTIVE' || lockedTenant.status === 'NOTICE') &&
          typeof (tx as { execute?: unknown }).execute === 'function'
        ) {
          await acquireAdvisoryLockIfSupported(tx, `tenant-phone:${lockedTenant.propertyId}`, normNextPhone10);
          await acquireAdvisoryLockIfSupported(
            tx,
            `tenant-org-name-phone:${lockedTenant.organizationId}`,
            `${normNextName}:${normNextPhone10}`
          );
          const sameOrgActive = await tx
            .select({
              id: schema.tenants.id,
              propertyId: schema.tenants.propertyId,
              name: schema.tenants.name,
              phone: schema.tenants.phone,
              status: schema.tenants.status,
            })
            .from(schema.tenants)
            .where(
              and(
                eq(schema.tenants.organizationId, lockedTenant.organizationId),
                isNull(schema.tenants.deletedAt),
                inArray(schema.tenants.status, ['ACTIVE', 'NOTICE'])
              )
            );
          const dupPhoneOther = sameOrgActive.find((other) => {
            if (other.id === lockedTenant.id) return false;
            const otherPhone = normalizePhone10(other.phone);
            if (other.propertyId === lockedTenant.propertyId && otherPhone === normNextPhone10) {
              return true;
            }
            return otherPhone === normNextPhone10 && normalizeComparableText(other.name) === normNextName;
          });
          if (dupPhoneOther) {
            throw new AdmissionHttpError(
              409,
              dupPhoneOther.propertyId === lockedTenant.propertyId
                ? `Another active resident (${dupPhoneOther.name}) already uses mobile number ${normNextPhone10} in this hostel.`
                : `Duplicate resident blocked: ${dupPhoneOther.name} (${normNextPhone10}) is already active in another hostel.`,
              'DUPLICATE_STUDENT_PHONE',
              {
                entityType: 'TENANT',
                id: dupPhoneOther.id,
                label: dupPhoneOther.name,
                viewUrl: `/dashboard/tenants/${dupPhoneOther.id}`,
                editUrl: `/dashboard/tenants/${dupPhoneOther.id}`,
                status: dupPhoneOther.status,
              }
            );
          }
        }

        const [savedTenant] = await tx
          .update(schema.tenants)
          .set({
            name: d.name,
            phone: nextPhone,
            ...(normalizedNextEmail !== undefined ? { email: normalizedNextEmail } : {}),
            ...(d.monthlyRent !== undefined ? { monthlyRent: d.monthlyRent } : {}),
            ...(d.securityDeposit !== undefined ? { securityDeposit: d.securityDeposit } : {}),
            ...(d.photoUrl !== undefined ? { photoUrl: d.photoUrl || null } : {}),
            ...(d.dateOfBirth !== undefined ? { dateOfBirth: d.dateOfBirth || null } : {}),
            occupation: d.occupation || lockedTenant.occupation,
            companyOrCollege: d.companyOrCollege ?? '',
            permanentAddress: d.permanentAddress ?? '',
            emergencyContactName: d.emergencyContactName ?? '',
            emergencyContactRelation:
              d.emergencyContactRelation ?? lockedTenant.emergencyContactRelation ?? '',
            emergencyContactPhone: nextEmergencyPhone,
            idType: d.idType || lockedTenant.idType,
            idNumberMasked: d.idNumberMasked ?? '',
            idDocumentUrl:
              d.idDocumentUrl !== undefined ? d.idDocumentUrl : lockedTenant.idDocumentUrl,
            updatedAt: new Date(),
          })
          .where(eq(schema.tenants.id, lockedTenant.id))
          .returning();

        const changedFields: string[] = [];
        if (d.name !== lockedTenant.name) changedFields.push('name');
        if (nextPhone !== lockedTenant.phone) changedFields.push('phone');
        if (normalizedNextEmail !== undefined && normalizedNextEmail !== lockedTenant.email) changedFields.push('email');
        if (d.monthlyRent !== undefined && d.monthlyRent !== lockedTenant.monthlyRent) changedFields.push('monthlyRent');
        if (d.securityDeposit !== undefined && d.securityDeposit !== lockedTenant.securityDeposit) changedFields.push('securityDeposit');
        if (savedTenant.occupation !== lockedTenant.occupation) changedFields.push('occupation');
        if (savedTenant.idType !== lockedTenant.idType) changedFields.push('idType');
        if (documentChanged) changedFields.push('idDocument');
        if (photoChanged) changedFields.push('photo');
        if (changedFields.length > 0) {
          await auditWriter(tx, {
            organizationId: user.organizationId,
            propertyId: lockedTenant.propertyId,
            actorUserId: user.id,
            actorName: user.name,
            actorRole: user.role,
            action: 'TENANT_UPDATED',
            module: 'STUDENT',
            eventCategory: 'UPDATE',
            entityType: 'TENANT',
            entityId: lockedTenant.id,
            previousValue: {
              monthlyRent: lockedTenant.monthlyRent,
              securityDeposit: lockedTenant.securityDeposit,
              occupation: lockedTenant.occupation,
              idType: lockedTenant.idType,
            },
            newValue: {
              monthlyRent: savedTenant.monthlyRent,
              securityDeposit: savedTenant.securityDeposit,
              occupation: savedTenant.occupation,
              idType: savedTenant.idType,
            },
            metadata: {
              propertyId: lockedTenant.propertyId,
              changedFields,
            },
          });
        }
        return [savedTenant];
      });

      return res.json({ tenant: updated });
    } catch (err) {
      if (err instanceof AdmissionHttpError) {
        return res.status(err.status).json({ error: err.message });
      }
      logServerError('tenants.update_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to update tenant profile' });
    }
  };
}

tenantsRouter.patch('/:id', requireAuth, requireRole('OWNER', 'MANAGER'), createUpdateTenantHandler());

export function createUpdateTenantKycStatusHandler(deps: HistoricalStayHandlersDeps = {}) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;

  return async (req: AuthRequest, res: any) => {
  try {
    const user = req.user!;
    const tenantId = Number(req.params.id);
    if (!Number.isSafeInteger(tenantId) || tenantId < 1) {
      return res.status(404).json({ error: 'Tenant not found' });
    }
    const status = String(req.body?.status || '').toUpperCase();
    if (!['VERIFIED', 'PENDING', 'REJECTED'].includes(status)) {
      return res.status(400).json({ error: 'Invalid KYC status' });
    }

    const updated = await database.transaction(async (tx) => {
      const [tenant] = await tx
        .select()
        .from(schema.tenants)
        .where(and(eq(schema.tenants.id, tenantId), eq(schema.tenants.organizationId, user.organizationId), isNull(schema.tenants.deletedAt)))
        .for('update')
        .limit(1);

      if (!tenant) throw new AdmissionHttpError(404, 'Tenant not found');
      if (!canAccessProperty(user, tenant.propertyId)) throw new AdmissionHttpError(403, 'Access denied');
      if (isHistoricalTenantRecord(tenant)) {
        throw new AdmissionHttpError(409, 'Historical logbook stays cannot change live KYC verification status.');
      }

      const [saved] = await tx
        .update(schema.tenants)
        .set({ kycVerifiedStatus: status, updatedAt: new Date() })
        .where(
          and(
            eq(schema.tenants.id, tenant.id),
            eq(schema.tenants.organizationId, user.organizationId),
            eq(schema.tenants.recordSource, 'LIVE')
          )
        )
        .returning();

      await auditWriter(tx, {
        organizationId: user.organizationId,
        propertyId: tenant.propertyId,
        actorUserId: user.id,
        actorName: user.name,
        actorRole: user.role,
        action: 'TENANT_KYC_STATUS_UPDATED',
        module: 'STUDENT',
        eventCategory: 'STATUS_CHANGE',
        entityType: 'TENANT',
        entityId: tenant.id,
        previousValue: { kycVerifiedStatus: tenant.kycVerifiedStatus },
        newValue: { kycVerifiedStatus: status },
        metadata: { propertyId: tenant.propertyId, kycVerifiedStatus: status },
      });

      return saved;
    });

    return res.json({ tenant: updated });
  } catch (err) {
    if (err instanceof AdmissionHttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    logServerError('tenants.kyc_status_update_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to update KYC verification status' });
  }
  };
}

tenantsRouter.patch('/:id/kyc-status', requireAuth, requireRole('OWNER', 'MANAGER'), createUpdateTenantKycStatusHandler());

tenantsRouter.patch(
  '/:id/move-out-requests/:requestId',
  requireAuth,
  requireRole('OWNER', 'MANAGER'),
  async (req: AuthRequest, res) => {
    try {
      const user = req.user!;
      const tenantId = Number(req.params.id);
      const requestId = Number(req.params.requestId);
      const parsed = ownerMoveOutReviewSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid review update' });
      }

      const [tenant] = await db
        .select()
        .from(schema.tenants)
        .where(and(eq(schema.tenants.id, tenantId), eq(schema.tenants.organizationId, user.organizationId)))
        .limit(1);
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      if (!canAccessProperty(user, tenant.propertyId)) return res.status(403).json({ error: 'Access denied' });
      if (isHistoricalTenantRecord(tenant)) {
        return res.status(409).json({ error: 'Historical logbook stays cannot have move-out requests.' });
      }

      const [updatedReq] = await db
        .update(schema.moveOutRequests)
        .set({
          status: parsed.data.status,
          ownerNote: parsed.data.ownerNote || '',
          reviewedByUserId: user.id,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.moveOutRequests.id, requestId),
            eq(schema.moveOutRequests.tenantId, tenant.id),
            eq(schema.moveOutRequests.organizationId, user.organizationId)
          )
        )
        .returning();

      if (!updatedReq) return res.status(404).json({ error: 'Move-out request not found' });

      if (parsed.data.status === 'REJECTED' && tenant.status === 'NOTICE') {
        await db
          .update(schema.tenants)
          .set({ status: 'ACTIVE', leaveDate: null, updatedAt: new Date() })
          .where(eq(schema.tenants.id, tenant.id));
      }

      const moveOutKeyBase = `moveout-review:${updatedReq.id}:${updatedReq.status}`;
      if (tenant.userId) {
        await enqueueOutboxNotificationSafe({
          organizationId: user.organizationId,
          propertyId: tenant.propertyId,
          tenantId: tenant.id,
          userId: tenant.userId,
          channel: 'IN_APP',
          notificationType: 'NOTICE_BROADCAST',
          idempotencyKey: `${moveOutKeyBase}:in_app`,
          payloadJson: {
            subject: `Move-out request ${updatedReq.status.toLowerCase()}`,
            body: `Your vacate request for ${updatedReq.requestedLeaveDate} is now ${updatedReq.status}.${updatedReq.ownerNote ? ` Note: ${updatedReq.ownerNote}` : ''}`,
            linkUrl: '/tenant',
          },
        });
      }

      return res.json({ moveOutRequest: updatedReq });
    } catch (err) {
      logServerError('tenants.move_out_request_update_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
      return res.status(500).json({ error: 'Failed to update move-out request' });
    }
  }
);

export interface SwapTenantBedsDeps {
  database?: typeof db;
  auditTxWriter?: typeof recordAuditTx;
}

export function createSwapTenantBedsHandler(deps: SwapTenantBedsDeps = {}) {
  const database = deps.database ?? db;
  const auditTxWriter = deps.auditTxWriter ?? recordAuditTx;

  return async (req: AuthRequest, res: import('express').Response) => {
    try {
      const user = req.user!;
      const parsed = swapTenantBedsSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bed swap details' });
      }

      const { tenantAId, tenantBId, updateRentToTargetRoom } = parsed.data;

      const result = await database.transaction(async (tx) => {
        const [lockedOrganization] = await tx
          .select({ id: schema.organizations.id })
          .from(schema.organizations)
          .where(eq(schema.organizations.id, user.organizationId))
          .for('update')
          .limit(1);
        if (!lockedOrganization) throw new AdmissionHttpError(404, 'Organization not found.');

        const orderedTenantIds = [tenantAId, tenantBId].sort((a, b) => a - b);
        const lockedTenants = await tx
          .select()
          .from(schema.tenants)
          .where(
            and(
              inArray(schema.tenants.id, orderedTenantIds),
              eq(schema.tenants.organizationId, user.organizationId),
              isNull(schema.tenants.deletedAt)
            )
          )
          .orderBy(asc(schema.tenants.id))
          .for('update');

        const tenantA = lockedTenants.find((t) => t.id === tenantAId);
        const tenantB = lockedTenants.find((t) => t.id === tenantBId);
        if (!tenantA || !tenantB) {
          throw new AdmissionHttpError(404, 'One or both residents were not found.');
        }
        if (!canAccessProperty(user, tenantA.propertyId) || !canAccessProperty(user, tenantB.propertyId)) {
          throw new AdmissionHttpError(403, 'Access denied to one of these hostels.');
        }
        if (isHistoricalTenantRecord(tenantA) || isHistoricalTenantRecord(tenantB)) {
          throw new AdmissionHttpError(409, 'Historical logbook stays cannot participate in bed swaps.');
        }
        if (tenantA.status === 'LEFT' || tenantB.status === 'LEFT') {
          throw new AdmissionHttpError(409, 'Checked-out residents cannot participate in bed swaps.');
        }
        if (!tenantA.bedId || !tenantB.bedId) {
          throw new AdmissionHttpError(
            409,
            'Both residents must be assigned to beds before swapping. Use Shift to move an unassigned resident.'
          );
        }
        if (tenantA.bedId === tenantB.bedId) {
          throw new AdmissionHttpError(409, 'Both residents appear to reference the same bed.');
        }

        const propertyIds = [...new Set([tenantA.propertyId, tenantB.propertyId])].sort((a, b) => a - b);
        const lockedProperties = await tx
          .select()
          .from(schema.properties)
          .where(
            and(
              inArray(schema.properties.id, propertyIds),
              eq(schema.properties.organizationId, user.organizationId),
              isNull(schema.properties.deletedAt)
            )
          )
          .orderBy(asc(schema.properties.id))
          .for('update');
        if (lockedProperties.length !== propertyIds.length) {
          throw new AdmissionHttpError(404, 'Property not found.');
        }
        if (lockedProperties.some((p) => !isActiveHostelProperty(p))) {
          throw new AdmissionHttpError(409, 'Archived or closed hostels cannot participate in live bed swaps.');
        }

        const orderedBedIds = [tenantA.bedId, tenantB.bedId].sort((a, b) => a - b);
        const lockedBeds = await tx
          .select()
          .from(schema.beds)
          .where(
            and(
              inArray(schema.beds.id, orderedBedIds),
              eq(schema.beds.organizationId, user.organizationId)
            )
          )
          .orderBy(asc(schema.beds.id))
          .for('update');
        const bedA = lockedBeds.find((b) => b.id === tenantA.bedId);
        const bedB = lockedBeds.find((b) => b.id === tenantB.bedId);
        if (!bedA || !bedB || bedA.propertyId !== tenantA.propertyId || bedB.propertyId !== tenantB.propertyId) {
          throw new AdmissionHttpError(409, 'A bed assignment changed during the swap.');
        }

        const roomIds = [...new Set([bedA.roomId, bedB.roomId])].sort((a, b) => a - b);
        const roomsList = await tx
          .select({
            id: schema.rooms.id,
            roomCategory: schema.rooms.roomCategory,
            roomNumber: schema.rooms.roomNumber,
            rentPerBed: schema.rooms.rentPerBed,
          })
          .from(schema.rooms)
          .where(and(inArray(schema.rooms.id, roomIds), eq(schema.rooms.organizationId, user.organizationId)));
        const roomA = roomsList.find((r) => r.id === bedA.roomId);
        const roomB = roomsList.find((r) => r.id === bedB.roomId);
        if (!roomA || !roomB) {
          throw new AdmissionHttpError(404, 'Room record not found.');
        }
        if (roomA.roomCategory === 'MANAGEMENT' || roomB.roomCategory === 'MANAGEMENT') {
          throw new AdmissionHttpError(400, 'Management rooms cannot participate in resident swaps.');
        }

        const rentForA = updateRentToTargetRoom
          ? (bedB.monthlyRentOverride ?? roomB.rentPerBed)
          : tenantA.monthlyRent;
        const rentForB = updateRentToTargetRoom
          ? (bedA.monthlyRentOverride ?? roomA.rentPerBed)
          : tenantB.monthlyRent;
        const now = new Date();

        // Clear tenantA.bedId first so tenants_active_bed_idx partial unique index never collides
        await tx
          .update(schema.tenants)
          .set({ bedId: null, updatedAt: now })
          .where(and(eq(schema.tenants.id, tenantA.id), eq(schema.tenants.organizationId, user.organizationId)));

        const [updatedTenantB] = await tx
          .update(schema.tenants)
          .set({
            propertyId: bedA.propertyId,
            bedId: bedA.id,
            ...(updateRentToTargetRoom ? { monthlyRent: rentForB } : {}),
            updatedAt: now,
          })
          .where(and(eq(schema.tenants.id, tenantB.id), eq(schema.tenants.organizationId, user.organizationId)))
          .returning();

        const [updatedTenantA] = await tx
          .update(schema.tenants)
          .set({
            propertyId: bedB.propertyId,
            bedId: bedB.id,
            ...(updateRentToTargetRoom ? { monthlyRent: rentForA } : {}),
            updatedAt: now,
          })
          .where(and(eq(schema.tenants.id, tenantA.id), eq(schema.tenants.organizationId, user.organizationId)))
          .returning();

        await tx
          .update(schema.beds)
          .set({ status: 'OCCUPIED', updatedAt: now })
          .where(and(inArray(schema.beds.id, orderedBedIds), eq(schema.beds.organizationId, user.organizationId)));

        await auditTxWriter(tx, {
          organizationId: user.organizationId,
          propertyId: bedB.propertyId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'TENANT_BEDS_SWAPPED',
          module: 'STUDENT',
          eventCategory: 'STATUS_CHANGE',
          entityType: 'TENANT',
          entityId: tenantA.id,
          previousValue: {
            tenantA: { id: tenantA.id, propertyId: tenantA.propertyId, bedId: bedA.id, monthlyRent: tenantA.monthlyRent },
            tenantB: { id: tenantB.id, propertyId: tenantB.propertyId, bedId: bedB.id, monthlyRent: tenantB.monthlyRent },
          },
          newValue: {
            tenantA: { id: tenantA.id, propertyId: bedB.propertyId, bedId: bedB.id, monthlyRent: rentForA },
            tenantB: { id: tenantB.id, propertyId: bedA.propertyId, bedId: bedA.id, monthlyRent: rentForB },
          },
          metadata: {
            propertyId: bedB.propertyId,
            tenantAId: tenantA.id,
            tenantBId: tenantB.id,
            fromBedId: bedA.id,
            toBedId: bedB.id,
            fromPropertyId: tenantA.propertyId,
            toPropertyId: bedB.propertyId,
            rentSynced: updateRentToTargetRoom,
          },
        });

        return {
          tenantA: updatedTenantA,
          tenantB: updatedTenantB,
          swap: {
            tenantAId: tenantA.id,
            tenantBId: tenantB.id,
            bedAId: bedA.id,
            bedBId: bedB.id,
            rentSynced: updateRentToTargetRoom,
          },
        };
      });

      return res.json(result);
    } catch (err) {
      if (err instanceof AdmissionHttpError) {
        return res.status(err.status).json({ error: err.message });
      }
      if (isPgUniqueViolation(err)) {
        return res.status(409).json({ error: 'A bed assignment changed during the swap. Please try again.' });
      }
      logServerError('tenants.swap_beds_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Bed swap could not be completed.' });
    }
  };
}

tenantsRouter.post('/swap-beds', requireAuth, requireRole('OWNER', 'MANAGER'), createSwapTenantBedsHandler());

tenantsRouter.post('/:id/transfer', requireAuth, requireRole('OWNER', 'MANAGER'),  async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const tenantId = Number(req.params.id);
    const parsed = transferTenantSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid transfer details' });
    }

    const result = await db.transaction(async (tx) => {
      const [lockedOrganization] = await tx
        .select()
        .from(schema.organizations)
        .where(eq(schema.organizations.id, user.organizationId))
        .for('update')
        .limit(1);
      if (!lockedOrganization) throw new AdmissionHttpError(404, 'Organization not found.');

      const [tenant] = await tx
        .select()
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.id, tenantId),
            eq(schema.tenants.organizationId, user.organizationId),
            isNull(schema.tenants.deletedAt)
          )
        )
        .for('update')
        .limit(1);
      if (!tenant) throw new AdmissionHttpError(404, 'Tenant not found.');
      if (!canAccessProperty(user, tenant.propertyId)) throw new AdmissionHttpError(403, 'Access denied.');
      if (isHistoricalTenantRecord(tenant)) throw new AdmissionHttpError(409, 'Historical logbook stays cannot be transferred.');
      if (tenant.status === 'LEFT') throw new AdmissionHttpError(409, 'A checked-out tenant cannot be transferred.');

      const [targetBed] = await tx
        .select({ id: schema.beds.id, propertyId: schema.beds.propertyId })
        .from(schema.beds)
        .where(
          and(
            eq(schema.beds.id, parsed.data.targetBedId),
            eq(schema.beds.organizationId, user.organizationId)
          )
        )
        .limit(1);
      if (!targetBed) throw new AdmissionHttpError(404, 'The target bed was not found.');
      if (!canAccessProperty(user, targetBed.propertyId)) throw new AdmissionHttpError(403, 'Access denied.');
      if (tenant.bedId === targetBed.id) throw new AdmissionHttpError(409, 'Tenant is already assigned to this bed.');

      const propertyIds = [...new Set([tenant.propertyId, targetBed.propertyId])].sort((a, b) => a - b);
      const properties = await tx
        .select()
        .from(schema.properties)
        .where(
          and(
            inArray(schema.properties.id, propertyIds),
            eq(schema.properties.organizationId, user.organizationId),
            isNull(schema.properties.deletedAt)
          )
        )
        .orderBy(asc(schema.properties.id))
        .for('update');
      if (properties.length !== propertyIds.length) throw new AdmissionHttpError(404, 'Property not found.');
      if (properties.some((property) => !isActiveHostelProperty(property))) {
        throw new AdmissionHttpError(409, 'Archived or closed hostels cannot participate in live transfers.');
      }

      const bedIds = [...new Set([tenant.bedId, targetBed.id].filter((id): id is number => id !== null))].sort(
        (a, b) => a - b
      );
      const lockedBeds = await tx
        .select()
        .from(schema.beds)
        .where(
          and(
            inArray(schema.beds.id, bedIds),
            eq(schema.beds.organizationId, user.organizationId)
          )
        )
        .orderBy(asc(schema.beds.id))
        .for('update');
      const target = lockedBeds.find((bed) => bed.id === targetBed.id);
      const source = tenant.bedId ? lockedBeds.find((bed) => bed.id === tenant.bedId) : undefined;
      if (
        !target ||
        (tenant.bedId && (!source || source.propertyId !== tenant.propertyId))
      ) {
        throw new AdmissionHttpError(409, 'A bed assignment changed during transfer.');
      }
      if (target.propertyId !== targetBed.propertyId || target.status !== 'VACANT') {
        throw new AdmissionHttpError(409, 'The target bed is no longer available.');
      }
      const [targetRoom] = await tx
        .select({
          id: schema.rooms.id,
          roomCategory: schema.rooms.roomCategory,
          roomNumber: schema.rooms.roomNumber,
        })
        .from(schema.rooms)
        .where(and(eq(schema.rooms.id, target.roomId), eq(schema.rooms.organizationId, user.organizationId)))
        .limit(1);
      if (targetRoom?.roomCategory === 'MANAGEMENT') {
        throw new AdmissionHttpError(
          400,
          `Room ${targetRoom.roomNumber} is a non-billable Management room and cannot accept student transfers.`
        );
      }

      const [existingOccupant] = await tx
        .select({ id: schema.tenants.id })
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.bedId, target.id),
            ne(schema.tenants.id, tenant.id),
            inArray(schema.tenants.status, ['ACTIVE', 'NOTICE']),
            isNull(schema.tenants.deletedAt)
          )
        )
        .limit(1);
      if (existingOccupant) throw new AdmissionHttpError(409, 'The target bed already has an active resident.');

      const [updatedTenant] = await tx
        .update(schema.tenants)
        .set({
          propertyId: target.propertyId,
          bedId: target.id,
          ...(parsed.data.monthlyRent !== undefined ? { monthlyRent: parsed.data.monthlyRent } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.tenants.id, tenant.id),
            eq(schema.tenants.organizationId, user.organizationId),
            inArray(schema.tenants.status, ['ACTIVE', 'NOTICE']),
            isNull(schema.tenants.deletedAt)
          )
        )
        .returning();
      if (!updatedTenant) throw new AdmissionHttpError(409, 'Tenant transfer could not be completed.');

      if (source?.status === 'OCCUPIED') {
        await tx
          .update(schema.beds)
          .set({ status: 'VACANT', updatedAt: new Date() })
          .where(eq(schema.beds.id, source.id));
      }
      await tx
        .update(schema.beds)
        .set({ status: 'OCCUPIED', updatedAt: new Date() })
        .where(eq(schema.beds.id, target.id));

      await recordAuditTx(tx, {
        organizationId: user.organizationId,
        propertyId: target.propertyId,
        actorUserId: user.id,
        actorName: user.name,
        actorRole: user.role,
        action: 'TENANT_TRANSFERRED',
        module: 'STUDENT',
        eventCategory: 'STATUS_CHANGE',
        entityType: 'TENANT',
        entityId: updatedTenant.id,
        previousValue: {
          propertyId: tenant.propertyId,
          bedId: tenant.bedId,
          monthlyRent: tenant.monthlyRent,
        },
        newValue: {
          propertyId: target.propertyId,
          bedId: target.id,
          monthlyRent: updatedTenant.monthlyRent,
        },
        metadata: {
          propertyId: target.propertyId,
          fromPropertyId: tenant.propertyId,
          fromBedId: tenant.bedId,
          toPropertyId: target.propertyId,
          toBedId: target.id,
          monthlyRentUpdated:
            parsed.data.monthlyRent !== undefined && parsed.data.monthlyRent !== tenant.monthlyRent,
          invoiceAndPaymentRecordsReassigned: false,
        },
      });

      return {
        tenant: updatedTenant,
        fromPropertyId: tenant.propertyId,
        fromBedId: tenant.bedId,
        toPropertyId: target.propertyId,
        toBedId: target.id,
      };
    });

    return res.json({
      tenant: result.tenant,
      transfer: {
        fromPropertyId: result.fromPropertyId,
        fromBedId: result.fromBedId,
        toPropertyId: result.toPropertyId,
        toBedId: result.toBedId,
      },
    });
  } catch (err) {
    if (err instanceof AdmissionHttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
      return res.status(409).json({ error: 'The target bed was assigned by another request.' });
    }
    logServerError('tenants.transfer_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Tenant transfer could not be completed.' });
  }
});

tenantsRouter.post('/:id/move-out', requireAuth, requireRole('OWNER', 'MANAGER'),  async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const tenantId = Number(req.params.id);
    const parsed = moveOutTenantSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid move-out details' });
    }

    const [tenant] = await db
      .select()
      .from(schema.tenants)
      .where(and(eq(schema.tenants.id, tenantId), eq(schema.tenants.organizationId, user.organizationId)))
      .limit(1);

    if (!tenant) {
      return res.status(404).json({ error: 'Tenant not found' });
    }
    if (!canAccessProperty(user, tenant.propertyId)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const result = await db.transaction(async (tx) => {
      const [lockedOrganization] = await tx
        .select()
        .from(schema.organizations)
        .where(eq(schema.organizations.id, user.organizationId))
        .for('update')
        .limit(1);
      if (!lockedOrganization) throw new AdmissionHttpError(404, 'Organization not found.');

      const [lockedTenant] = await tx
        .select()
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.id, tenant.id),
            eq(schema.tenants.organizationId, user.organizationId),
            isNull(schema.tenants.deletedAt)
          )
        )
        .for('update')
        .limit(1);
      if (!lockedTenant) throw new AdmissionHttpError(404, 'Tenant not found');
      if (!canAccessProperty(user, lockedTenant.propertyId)) {
        throw new AdmissionHttpError(403, 'Access denied');
      }
      if (isHistoricalTenantRecord(lockedTenant)) {
        throw new AdmissionHttpError(409, 'Historical logbook stays are already closed records.');
      }
      if (lockedTenant.status === 'LEFT') {
        throw new AdmissionHttpError(409, 'This tenant has already been checked out.');
      }

      const tenantInvoices = await tx
        .select()
        .from(schema.invoices)
        .where(
          and(
            eq(schema.invoices.tenantId, lockedTenant.id),
            eq(schema.invoices.organizationId, user.organizationId)
          )
        )
        .for('update');
      const tenantPayments = tenantInvoices.length
        ? await tx
            .select()
            .from(schema.payments)
            .where(
              and(
                eq(schema.payments.tenantId, lockedTenant.id),
                eq(schema.payments.organizationId, user.organizationId),
                eq(schema.payments.approvalStatus, 'APPROVED')
              )
            )
        : [];
      const todayStr = getIstTodayYmd();
      const paymentsByInvoice = new Map<number, typeof tenantPayments>();
      for (const payment of tenantPayments) {
        const payments = paymentsByInvoice.get(payment.invoiceId) ?? [];
        payments.push(payment);
        paymentsByInvoice.set(payment.invoiceId, payments);
      }
      const unpaidBalance = tenantInvoices.reduce((sum, invoice) => {
        const reconciled = reconcileInvoiceWithPayments(
          invoice,
          paymentsByInvoice.get(invoice.id) ?? [],
          todayStr
        );
        return sum + reconciled.balanceDue;
      }, 0);
      const settlement = calculateDepositSettlement({
        securityDeposit: lockedTenant.securityDeposit,
        unpaidInvoicesBalance: unpaidBalance,
        damageOrNoticeDeductions: parsed.data.depositDeductions,
      });

      const [updated] = await tx
        .update(schema.tenants)
        .set({
          status: 'LEFT',
          leaveDate: parsed.data.leaveDate,
          depositStatus: parsed.data.depositStatus,
          depositDeductions: parsed.data.depositDeductions,
          depositSettlementNote: parsed.data.depositSettlementNote,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.tenants.id, lockedTenant.id),
            inArray(schema.tenants.status, ['ACTIVE', 'NOTICE']),
            isNull(schema.tenants.deletedAt)
          )
        )
        .returning();
      if (!updated) throw new AdmissionHttpError(409, 'Tenant checkout could not be completed.');

      if (lockedTenant.bedId) {
        const [lockedBed] = await tx
          .select({ id: schema.beds.id })
          .from(schema.beds)
          .where(
            and(
              eq(schema.beds.id, lockedTenant.bedId),
              eq(schema.beds.organizationId, user.organizationId),
              eq(schema.beds.propertyId, lockedTenant.propertyId)
            )
          )
          .for('update')
          .limit(1);
        if (!lockedBed) throw new AdmissionHttpError(409, 'The assigned bed is no longer available.');
        await tx
          .update(schema.beds)
          .set({ status: 'VACANT', updatedAt: new Date() })
          .where(
            and(
              eq(schema.beds.id, lockedTenant.bedId),
              eq(schema.beds.organizationId, user.organizationId),
              eq(schema.beds.propertyId, lockedTenant.propertyId),
              eq(schema.beds.status, 'OCCUPIED')
            )
          );
      }

      await tx
        .update(schema.moveOutRequests)
        .set({
          status: 'APPROVED',
          reviewedByUserId: user.id,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.moveOutRequests.tenantId, lockedTenant.id),
            eq(schema.moveOutRequests.organizationId, user.organizationId),
            inArray(schema.moveOutRequests.status, ['SUBMITTED', 'UNDER_REVIEW'])
          )
        );

      await recordAuditTx(tx, {
        organizationId: user.organizationId,
        propertyId: updated.propertyId,
        actorUserId: user.id,
        actorName: user.name,
        actorRole: user.role,
        action: 'TENANT_MOVED_OUT',
        module: 'STUDENT',
        eventCategory: 'STATUS_CHANGE',
        entityType: 'TENANT',
        entityId: updated.id,
        previousValue: { status: lockedTenant.status },
        newValue: { status: 'LEFT', leaveDate: parsed.data.leaveDate },
        metadata: {
          propertyId: updated.propertyId,
          leaveDate: parsed.data.leaveDate,
          netRefundable: settlement.netRefundable,
          depositStatus: parsed.data.depositStatus,
        },
      });

      return { tenant: updated, settlement };
    });

    const settleKeyBase = `moveout-complete:${result.tenant.id}:${parsed.data.leaveDate}`;
    if (result.tenant.userId) {
      await enqueueOutboxNotificationSafe({
        organizationId: user.organizationId,
        propertyId: result.tenant.propertyId,
        tenantId: result.tenant.id,
        userId: result.tenant.userId,
        channel: 'IN_APP',
        notificationType: 'NOTICE_BROADCAST',
        idempotencyKey: `${settleKeyBase}:in_app`,
        payloadJson: {
          subject: 'Move-out & security deposit settled',
          body: `Checked out on ${parsed.data.leaveDate}. Net refundable deposit: ₹${result.settlement.netRefundable.toLocaleString('en-IN')}.`,
          linkUrl: '/tenant',
        },
      });
    }

    return res.json({ tenant: result.tenant, settlement: result.settlement });
  } catch (err) {
    if (err instanceof AdmissionHttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    logServerError('tenants.move_out_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to complete move-out settlement' });
  }
});
