import { type Response, Router } from 'express';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { db, schema } from '../../db/index.ts';
import {
  canDownloadInvoiceReceipt,
  compareYearMonth,
  computeApprovedPaidAmount,
  deriveInvoiceStatus,
  getMonthDueDateYmd,
  parseYearMonth,
  planFifoPaymentAllocations,
  reconcileInvoiceWithPayments,
} from '../../lib/billing.ts';
import { formatDateIN, formatMonthYear } from '../../lib/format.ts';
import { resolveOrganizationPaymentMethods } from '../../lib/upiPayment.ts';
import { generateReceiptPdfBytes } from '../../lib/pdfReceipt.ts';
import {
  createPastDueArrearSchema,
  deskSignoffPaymentSchema,
  generateInvoicesSchema,
  recordPaymentSchema,
  recordTenantFifoPaymentSchema,
  resolveDisputePaymentSchema,
  reversePaymentSchema,
  reviewPaymentSchema,
  updatePastDueArrearSchema,
} from '../../lib/validation.ts';
import {
  type AuthRequest,
  canAccessProperty,
  getAllowedPropertyIds,
  requireAuth,
  requireRole,
} from '../../middleware/auth.ts';
import {
  canAttachUploadedFileReference,
  hasConsistentPaymentRelations,
  isUploadedFileReference,
  parseUploadedFileId,
  resolvePropertyFilter,
} from './authorization.ts';
import {
  buildReceiptConfirmationUrl,
  createPaymentConfirmationToken,
  loadSignatureImageBytesForReceipt,
} from '../paymentConfirmation.ts';
import { formatStudentConfirmationLabel } from '../../lib/paymentConfirmation.ts';
import { logAudit, recordAuditTx } from '../audit.ts';
import {
  canonicalizeUtrReference,
  findOrgPaymentConflict,
  normalizePaymentReference,
  normalizePaymentScreenshotRef,
  normalizePaymentScreenshotSha256,
  resolveUploadedScreenshotSha256,
} from '../paymentDeduplication.ts';
import {
  acquireAdvisoryLockIfSupported,
  buildConflictPayload,
  isPgUniqueViolation,
  type DuplicateConflictRecord,
} from '../utils/duplicatePrevention.ts';
import { logServerError } from '../safeLogger.ts';
import { allocateNextFyInvoiceNumber, runBillingCycleForOrg } from '../billingEngine.ts';
import { ensureOrgCurrentMonthBillingIfDue } from '../autoBillingCatchup.ts';
import { requiresPastBillingPeriodConfirmation } from '../billingEnginePolicy.ts';
import { isLogbookAutomationActive } from '../logbookSetupPolicy.ts';
import {
  excludeHistoricalBillingRecords,
  isActiveHostelProperty,
  isHistoricalTenantRecord,
} from '../historicalLogbookPolicy.ts';
import { enqueueOutboxNotificationSafe } from '../transactionalOutbox.ts';
import { processNotificationOutbox } from '../notifications.ts';
import {
  buildPaymentReceiptBreakdown,
  buildPaymentReceiptNotificationContent,
  getIstTodayYmd,
  isReceiptInFlight,
  isReceiptSentOrDelivered,
  loadWhatsappReceiptOutboxMap,
  mapOutboxRowToWhatsappReceipt,
  normalizeReceiptOutboxStatus,
  paymentReceiptOutboxKey,
  type OutboxReceiptRowLike,
  type WhatsappReceiptStatusSummary,
} from '../paymentReceiptHelpers.ts';

class BillingHttpError extends Error {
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

export const billingRouter = Router();

export function createGetBillingInvoicesHandler(deps: { database?: typeof db } = {}) {
  const database = deps.database ?? db;
  return async (req: AuthRequest, res: Response) => {
  try {
    const user = req.user!;
    if (database === db) {
      await ensureOrgCurrentMonthBillingIfDue(user.organizationId);
    }
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(5, Number(req.query.pageSize || 25)));
    const statusFilter = String(req.query.status || 'ALL').toUpperCase();
    const tenantIdFilter = req.query.tenantId ? Number(req.query.tenantId) : null;
    const monthFilter = String(req.query.month || '').trim();
    const search = String(req.query.search || '').trim().toLowerCase();

    const rawOrgProps = await database
      .select()
      .from(schema.properties)
      .where(and(eq(schema.properties.organizationId, user.organizationId), isNull(schema.properties.deletedAt)));
    const orgProps = rawOrgProps.filter(isActiveHostelProperty);

    const allowedIds = getAllowedPropertyIds(user, orgProps.map((p) => p.id));
    const propertyFilter = resolvePropertyFilter(req.query.propertyId, allowedIds);
    if (propertyFilter.kind === 'invalid') {
      return res.status(400).json({ error: 'Invalid propertyId filter' });
    }
    if (propertyFilter.kind === 'forbidden') {
      return res.status(403).json({ error: 'Access denied to this property' });
    }
    const propertyId = propertyFilter.kind === 'selected' ? propertyFilter.propertyId : null;
    if (allowedIds.length === 0) {
      return res.json({
        invoices: [],
        total: 0,
        page,
        pageSize,
        pendingApprovals: [],
        availableMonths: [],
        summary: { totalBilled: 0, totalCollected: 0, totalPending: 0, overdueCount: 0 },
      });
    }

    const [allInvoices, allTenants, allBeds, allRooms, allPayments, orgRows] = await Promise.all([
      database
        .select()
        .from(schema.invoices)
        .where(
          and(
            eq(schema.invoices.organizationId, user.organizationId),
            inArray(schema.invoices.propertyId, allowedIds)
          )
        )
        .orderBy(desc(schema.invoices.periodYear), desc(schema.invoices.periodMonth), desc(schema.invoices.id)),
      database
        .select()
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.organizationId, user.organizationId),
            inArray(schema.tenants.propertyId, allowedIds)
          )
        ),
      database
        .select()
        .from(schema.beds)
        .where(
          and(
            eq(schema.beds.organizationId, user.organizationId),
            inArray(schema.beds.propertyId, allowedIds)
          )
        ),
      database
        .select()
        .from(schema.rooms)
        .where(
          and(
            eq(schema.rooms.organizationId, user.organizationId),
            inArray(schema.rooms.propertyId, allowedIds)
          )
        ),
      database
        .select()
        .from(schema.payments)
        .where(
          and(
            eq(schema.payments.organizationId, user.organizationId),
            inArray(
              schema.payments.invoiceId,
              database
                .select({ id: schema.invoices.id })
                .from(schema.invoices)
                .where(
                  and(
                    eq(schema.invoices.organizationId, user.organizationId),
                    inArray(schema.invoices.propertyId, allowedIds)
                  )
                )
            )
          )
        )
        .orderBy(desc(schema.payments.createdAt)),
      database.select().from(schema.organizations).where(eq(schema.organizations.id, user.organizationId)).limit(1),
    ]);

    const { liveInvoices, livePayments, historicalOpeningPaidByInvoiceId } = excludeHistoricalBillingRecords({
      tenants: allTenants,
      invoices: allInvoices,
      payments: allPayments,
    });

    const tenantMap = new Map(allTenants.map((t) => [t.id, t]));
    const propMap = new Map(orgProps.filter((p) => allowedIds.includes(p.id)).map((p) => [p.id, p]));
    const bedMap = new Map(allBeds.map((b) => [b.id, b]));
    const roomMap = new Map(allRooms.map((r) => [r.id, r]));
    const org = orgRows[0];
    const todayStr = getIstTodayYmd();
    const originalPaymentIds = livePayments.filter((payment) => payment.source !== 'REVERSAL').map((payment) => payment.id);
    const [reversalRows, receiptOutboxMap] = await Promise.all([
      originalPaymentIds.length > 0
        ? database
            .select({ originalPaymentId: schema.paymentReversals.originalPaymentId })
            .from(schema.paymentReversals)
            .where(
              and(
                eq(schema.paymentReversals.organizationId, user.organizationId),
                inArray(schema.paymentReversals.originalPaymentId, originalPaymentIds)
              )
            )
        : Promise.resolve([]),
      loadWhatsappReceiptOutboxMap(database, user.organizationId, originalPaymentIds),
    ]);
    const reversedPaymentIds = new Set(reversalRows.map((row) => row.originalPaymentId));

    const paymentsByInvoice = new Map<number, typeof livePayments>();
    for (const p of livePayments) {
      const arr = paymentsByInvoice.get(p.invoiceId) ?? [];
      arr.push(p);
      paymentsByInvoice.set(p.invoiceId, arr);
    }

    const monthOptionsMap = new Map<string, string>();
    for (const inv of liveInvoices) {
      const key = `${inv.periodYear}-${String(inv.periodMonth).padStart(2, '0')}`;
      if (!monthOptionsMap.has(key)) {
        monthOptionsMap.set(key, formatMonthYear(inv.periodMonth, inv.periodYear));
      }
    }
    const availableMonths = Array.from(monthOptionsMap.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([key, label]) => ({ key, label }));

    let rows = liveInvoices.map((inv) => {
      const tenant = tenantMap.get(inv.tenantId);
      const prop = propMap.get(inv.propertyId);
      const bed = tenant?.bedId ? bedMap.get(tenant.bedId) : undefined;
      const room = bed ? roomMap.get(bed.roomId) : undefined;
      const invPayments = paymentsByInvoice.get(inv.id) ?? [];
      const priorHistoricalPaid = historicalOpeningPaidByInvoiceId.get(inv.id) ?? 0;
      const reconciled = reconcileInvoiceWithPayments(
        inv,
        priorHistoricalPaid > 0
          ? [...invPayments, { amount: priorHistoricalPaid, approvalStatus: 'APPROVED' }]
          : invPayments,
        todayStr
      );
      return {
        ...inv,
        paidAmount: reconciled.paidAmount,
        status: reconciled.status,
        balanceDue: reconciled.balanceDue,
        approvedPaymentCount: reconciled.approvedCount,
        payments: invPayments
          .filter((p) => p.approvalStatus === 'APPROVED')
          .map((payment) => {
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
                tenantPhone: tenant?.phone ?? null,
                whatsappConsent: tenant?.whatsappNotificationConsent ?? false,
                whatsappOptOutAt: tenant?.whatsappNotificationOptOutAt ?? null,
              }),
            };
          }),
        tenantName: tenant?.name || 'Resident',
        tenantPhone: tenant?.phone || '',
        whatsappNotificationConsent: Boolean(tenant?.whatsappNotificationConsent),
        whatsappOptedOut: Boolean(tenant?.whatsappNotificationOptOutAt),
        propertyName: prop?.name || '',
        roomNumber: room?.roomNumber || '',
        bedLabel: bed?.bedLabel || '',
        periodKey: `${inv.periodYear}-${String(inv.periodMonth).padStart(2, '0')}`,
        periodLabel: formatMonthYear(inv.periodMonth, inv.periodYear),
        upiId: org?.upiId || 'pgdesk@okicici',
      };
    });

    if (propertyId) {
      rows = rows.filter((r) => r.propertyId === propertyId);
    }
    if (tenantIdFilter && Number.isFinite(tenantIdFilter)) {
      rows = rows.filter((r) => r.tenantId === tenantIdFilter);
    }
    if (monthFilter) {
      rows = rows.filter((r) => r.periodKey === monthFilter);
    }
    if (statusFilter !== 'ALL') {
      if (statusFilter === 'UNPAID' || statusFilter === 'PENDING') {
        rows = rows.filter((r) => r.status === 'UNPAID' || (r.status as string) === 'PENDING');
      } else if (statusFilter === 'PARTIAL') {
        rows = rows.filter((r) => r.status === 'PARTIAL' || (r.paidAmount > 0 && r.balanceDue > 0));
      } else {
        rows = rows.filter((r) => r.status === statusFilter);
      }
    }
    if (search) {
      rows = rows.filter(
        (r) =>
          r.tenantName.toLowerCase().includes(search) ||
          r.invoiceNumber.toLowerCase().includes(search) ||
          r.tenantPhone.includes(search) ||
          r.roomNumber.toLowerCase().includes(search) ||
          r.bedLabel.toLowerCase().includes(search)
      );
    }

    const currentYm = todayStr.slice(0, 7);
    const tenantsWithNonOpeningCurrent = new Set(
      rows
        .filter((r) => r.source !== 'OPENING_BALANCE' && r.periodKey === currentYm)
        .map((r) => r.tenantId)
    );
    const summary = {
      totalBilled: rows.reduce((s, r) => s + r.amount, 0),
      totalCollected: rows.reduce((s, r) => s + r.paidAmount, 0),
      totalPending: rows.reduce((s, r) => s + r.balanceDue, 0),
      currentMonthPending: rows
        .filter((r) =>
          r.source === 'OPENING_BALANCE'
            ? r.periodKey >= currentYm && !tenantsWithNonOpeningCurrent.has(r.tenantId)
            : r.periodKey === currentYm
        )
        .reduce((s, r) => s + r.balanceDue, 0),
      pastArrearsPending: rows
        .filter((r) =>
          r.source === 'OPENING_BALANCE'
            ? r.periodKey < currentYm || tenantsWithNonOpeningCurrent.has(r.tenantId)
            : r.periodKey < currentYm
        )
        .reduce((s, r) => s + r.balanceDue, 0),
      overdueCount: rows.filter((r) => r.status === 'OVERDUE').length,
    };

    const allowedPropSet = new Set(allowedIds);
    const invMap = new Map(liveInvoices.map((i) => [i.id, i]));
    const pendingApprovals = livePayments
      .filter((p) => {
        if (p.approvalStatus !== 'PENDING_APPROVAL') return false;
        const inv = invMap.get(p.invoiceId);
        return Boolean(inv && allowedPropSet.has(inv.propertyId));
      })
      .map((p) => {
        const tenant = tenantMap.get(p.tenantId);
        const inv = invMap.get(p.invoiceId);
        const bed = tenant?.bedId ? bedMap.get(tenant.bedId) : undefined;
        const room = bed ? roomMap.get(bed.roomId) : undefined;
        return {
          ...p,
          tenantName: tenant?.name || 'Resident',
          invoiceNumber: inv?.invoiceNumber || '',
          propertyName: inv ? propMap.get(inv.propertyId)?.name || '' : '',
          roomNumber: room?.roomNumber || '',
          bedLabel: bed?.bedLabel || '',
        };
      });

    const disputedPayments = livePayments
      .filter((p) => {
        if (
          p.approvalStatus !== 'APPROVED' ||
          p.source === 'REVERSAL' ||
          p.studentConfirmationStatus !== 'DISPUTED' ||
          reversedPaymentIds.has(p.id)
        ) {
          return false;
        }
        const inv = invMap.get(p.invoiceId);
        return Boolean(inv && allowedPropSet.has(inv.propertyId));
      })
      .map((p) => {
        const tenant = tenantMap.get(p.tenantId);
        const inv = invMap.get(p.invoiceId);
        const bed = tenant?.bedId ? bedMap.get(tenant.bedId) : undefined;
        const room = bed ? roomMap.get(bed.roomId) : undefined;
        return {
          ...p,
          tenantName: tenant?.name || 'Resident',
          tenantPhone: tenant?.phone || '',
          invoiceNumber: inv?.invoiceNumber || '',
          periodLabel: inv ? formatMonthYear(inv.periodMonth, inv.periodYear) : '',
          propertyName: inv ? propMap.get(inv.propertyId)?.name || '' : '',
          roomNumber: room?.roomNumber || '',
          bedLabel: bed?.bedLabel || '',
        };
      });

    const total = rows.length;
    const start = (page - 1) * pageSize;
    return res.json({
      invoices: rows.slice(start, start + pageSize),
      total,
      page,
      pageSize,
      pendingApprovals,
      disputedPayments,
      availableMonths,
      summary,
    });
  } catch (err) {
    logServerError('billing.list_invoices_failed', err, {
      req,
      res,
      actorId: req.user?.id,
      organizationId: req.user?.organizationId,
    });
    return res.status(500).json({ error: 'Failed to load invoices' });
  }
  };
}

billingRouter.get('/invoices', requireAuth, requireRole('OWNER', 'MANAGER'), createGetBillingInvoicesHandler());

export function createGetBillingPaymentMethodsHandler(
  database: Pick<typeof db, 'select'> = db
) {
  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const [org] = await database
        .select({
          upiId: schema.organizations.upiId,
          upiPayeeName: schema.organizations.upiPayeeName,
          bankDetails: schema.organizations.bankDetails,
          paymentMethods: schema.organizations.paymentMethods,
        })
        .from(schema.organizations)
        .where(eq(schema.organizations.id, user.organizationId))
        .limit(1);

      if (!org) {
        return res.status(404).json({ error: 'Organization not found' });
      }

      return res.json({
        upiId: org.upiId,
        upiPayeeName: org.upiPayeeName,
        bankDetails: org.bankDetails || '',
        paymentMethods: resolveOrganizationPaymentMethods(org, { activeOnly: true }),
      });
    } catch (err) {
      logServerError('billing.payment_methods_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to load payment methods' });
    }
  };
}

billingRouter.get('/payment-methods', requireAuth, requireRole('OWNER', 'MANAGER'), createGetBillingPaymentMethodsHandler());

billingRouter.post('/generate', requireAuth, requireRole('OWNER', 'MANAGER'),  async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const parsed = generateInvoicesSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid invoice generation request' });
    }

    const { month, year, propertyId, applyLateFees, confirmPastPeriod } = parsed.data;
    const todayStr = getIstTodayYmd();
    if (requiresPastBillingPeriodConfirmation(year, month, todayStr, confirmPastPeriod)) {
      return res.status(400).json({
        error: 'Confirm that you want to generate invoices for a past period.',
      });
    }
    const [org] = await db
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.id, user.organizationId))
      .limit(1);

    const orgProps = await db
      .select()
      .from(schema.properties)
      .where(and(eq(schema.properties.organizationId, user.organizationId), isNull(schema.properties.deletedAt)));

    const allowedIds = getAllowedPropertyIds(user, orgProps.map((p) => p.id));
    const propertyFilter = resolvePropertyFilter(propertyId ?? undefined, allowedIds);
    if (propertyFilter.kind === 'invalid') {
      return res.status(400).json({ error: 'Invalid propertyId' });
    }
    if (propertyFilter.kind === 'forbidden') {
      return res.status(403).json({ error: 'Access denied to this property' });
    }
    const selectedProperty =
      propertyFilter.kind === 'selected'
        ? orgProps.find((property) => property.id === propertyFilter.propertyId)
        : undefined;
    if (propertyFilter.kind === 'selected' && (!selectedProperty || !isLogbookAutomationActive(selectedProperty))) {
      return res.status(409).json({ error: 'Archived or closed hostels cannot generate invoices.' });
    }
    if (allowedIds.length === 0 || !org) {
      return res.status(400).json({ error: 'No accessible properties found' });
    }
    const targetPropIds =
      propertyFilter.kind === 'selected'
        ? [propertyFilter.propertyId]
        : orgProps
            .filter((property) => isLogbookAutomationActive(property) && allowedIds.includes(property.id))
            .map((property) => property.id);
    if (targetPropIds.length === 0) {
      return res.status(409).json({ error: 'No active hostels found to generate invoices.' });
    }

    const { createdCount, updatedOverdueCount } = await runBillingCycleForOrg({
      org,
      targetPropertyIds: targetPropIds,
      year,
      month,
      asOfDate: todayStr,
      applyLateFees,
      respectBillingDay: false,
    });

    if (createdCount > 0 || updatedOverdueCount > 0) {
      await logAudit({
        user,
        propertyId: targetPropIds.length === 1 ? targetPropIds[0] : null,
        action: 'INVOICES_GENERATED',
        module: 'RENT',
        eventCategory: 'FINANCIAL',
        entityType: 'INVOICE_BATCH',
        entityId: `${year}-${month}`,
        metadata: {
          propertyId: targetPropIds.length === 1 ? targetPropIds[0] : null,
          billingPeriod: `${year}-${String(month).padStart(2, '0')}`,
          createdCount,
          updatedOverdueCount,
        },
      });
    }

    return res.json({ createdCount, updatedOverdueCount });
  } catch (err) {
    logServerError('billing.generate_invoices_failed', err, {
      req,
      res,
      actorId: req.user?.id,
      organizationId: req.user?.organizationId,
    });
    return res.status(500).json({ error: 'Failed to generate monthly invoices' });
  }
});

export interface BillingPaymentMutationDeps {
  database?: Pick<typeof db, 'transaction'>;
  auditWriter?: typeof recordAuditTx;
  enqueueOutbox?: typeof enqueueOutboxNotificationSafe;
  processOutbox?: typeof processNotificationOutbox;
  receiptContextLoader?: (params: {
    organizationId: number;
    tenantId: number;
    propertyId: number;
  }) => Promise<{
    tenant: {
      id: number;
      name: string;
      phone: string | null;
      userId: number | null;
      whatsappNotificationConsent: boolean;
      whatsappNotificationOptOutAt: Date | null;
    } | null;
    propertyName: string | null;
  }>;
  outboxRowLoader?: (params: {
    organizationId: number;
    idempotencyKey: string;
  }) => Promise<OutboxReceiptRowLike | null>;
}

export function createRecordPaymentHandler(deps: BillingPaymentMutationDeps = {}) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;
  const enqueueOutbox = deps.enqueueOutbox ?? enqueueOutboxNotificationSafe;
  const processOutboxFn = deps.processOutbox ?? processNotificationOutbox;

  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const parsed = recordPaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid payment payload' });
      }

      const d = parsed.data;
      const todayStr = getIstTodayYmd();
      let screenshotFileId: number | null = null;
      if (d.screenshotUrl && isUploadedFileReference(d.screenshotUrl)) {
        screenshotFileId = parseUploadedFileId(d.screenshotUrl);
        if (screenshotFileId === null) {
          return res.status(400).json({ error: 'Invalid payment proof file URL' });
        }
      }
      const confirmToken = createPaymentConfirmationToken();
      const confirmUrl = buildReceiptConfirmationUrl(confirmToken.rawToken);

      const result = await database.transaction(async (tx) => {
        let attachedScreenshotSha256: string | null = null;
        if (screenshotFileId !== null) {
          const [screenshotFile] = await tx
            .select()
            .from(schema.uploadedFiles)
            .where(eq(schema.uploadedFiles.id, screenshotFileId))
            .for('update')
            .limit(1);
          if (!screenshotFile || !canAttachUploadedFileReference(user, screenshotFile)) {
            throw new BillingHttpError(403, 'You can only attach your own ready uploaded payment proof.');
          }
          attachedScreenshotSha256 = normalizePaymentScreenshotSha256(
            (screenshotFile as { contentSha256?: string | null }).contentSha256
          );
        }
        const [dupByKey] = await tx
          .select()
          .from(schema.payments)
          .where(
            and(
              eq(schema.payments.organizationId, user.organizationId),
              eq(schema.payments.idempotencyKey, d.idempotencyKey)
            )
          )
          .limit(1);
        if (dupByKey) {
          throw new BillingHttpError(
            409,
            'Duplicate payment submission prevented. This payment was already recorded.',
            'DUPLICATE_PAYMENT_KEY',
            {
              entityType: 'PAYMENT',
              id: dupByKey.id,
              label: `Payment #${dupByKey.id} (₹${dupByKey.amount})`,
              viewUrl: '/dashboard/billing',
            }
          );
        }

        const normRef = d.method !== 'CASH' ? canonicalizeUtrReference(d.reference) || normalizePaymentReference(d.reference) : '';
        if (normRef) {
          await acquireAdvisoryLockIfSupported(tx, `payref:${user.organizationId}`, normRef);
        }

        const [invoice] = await tx
          .select()
          .from(schema.invoices)
          .where(and(eq(schema.invoices.id, d.invoiceId), eq(schema.invoices.organizationId, user.organizationId)))
          .for('update')
          .limit(1);

        if (!invoice) {
          throw new BillingHttpError(404, 'Invoice not found');
        }
        if (!canAccessProperty(user, invoice.propertyId)) {
          throw new BillingHttpError(403, 'Access denied');
        }

        const [invoiceTenant] = await tx
          .select({ id: schema.tenants.id, recordSource: schema.tenants.recordSource })
          .from(schema.tenants)
          .where(and(eq(schema.tenants.id, invoice.tenantId), eq(schema.tenants.organizationId, user.organizationId)))
          .limit(1);
        if (invoiceTenant?.recordSource === 'HISTORICAL_IMPORT') {
          throw new BillingHttpError(
            409,
            'Live billing payments cannot be recorded against historical logbook stays.'
          );
        }

        const existingPayments = await tx
          .select()
          .from(schema.payments)
          .where(
            and(
              eq(schema.payments.invoiceId, invoice.id),
              eq(schema.payments.organizationId, user.organizationId)
            )
          );

        const recentCutoff = new Date(Date.now() - 15_000);
        const hasRecentIdentical = existingPayments.some(
          (p) =>
            p.approvalStatus === 'APPROVED' &&
            p.amount === d.amount &&
            p.method === d.method &&
            p.paidAt === d.paidAt &&
            (p.reference || '') === (d.reference || '') &&
            new Date(p.createdAt) >= recentCutoff
        );
        if (hasRecentIdentical) {
          throw new BillingHttpError(
            409,
            'Duplicate payment submission prevented. Identical payment recorded moments ago.',
            'DUPLICATE_PAYMENT_RECENT',
            { entityType: 'INVOICE', id: invoice.id, label: invoice.invoiceNumber, viewUrl: '/dashboard/billing' }
          );
        }

        const currentPaid = computeApprovedPaidAmount(existingPayments);
        const balanceDue = Math.max(0, invoice.amount - currentPaid);
        if (balanceDue <= 0) {
          throw new BillingHttpError(400, 'This invoice has already been paid in full.');
        }
        if (d.amount > balanceDue) {
          throw new BillingHttpError(
            400,
            `Payment amount exceeds remaining balance of ₹${balanceDue.toLocaleString('en-IN')}.`
          );
        }

        const screenshotSha256 =
          attachedScreenshotSha256 ??
          (d.screenshotUrl ? await resolveUploadedScreenshotSha256(tx, user.organizationId, d.screenshotUrl) : null);
        const conflict = await findOrgPaymentConflict(tx, {
          organizationId: user.organizationId,
          method: d.method,
          reference: d.reference,
          screenshotUrl: d.screenshotUrl || null,
          screenshotSha256,
          approvalStatuses: ['PENDING_APPROVAL', 'APPROVED'],
        });
        if (conflict?.conflict === 'reference') {
          throw new BillingHttpError(
            409,
            'This payment reference / UTR is already used by an active payment in your organization.',
            'DUPLICATE_PAYMENT_REFERENCE'
          );
        }
        if (conflict?.conflict === 'screenshot') {
          throw new BillingHttpError(
            409,
            'This payment proof image is already used by another active payment.',
            'DUPLICATE_PAYMENT_SCREENSHOT'
          );
        }

        const [payment] = await tx
          .insert(schema.payments)
          .values({
            organizationId: user.organizationId,
            invoiceId: invoice.id,
            tenantId: invoice.tenantId,
            amount: d.amount,
            method: d.method,
            reference: d.reference,
            screenshotUrl: d.screenshotUrl || null,
            screenshotSha256: screenshotSha256 || null,
            approvalStatus: 'APPROVED',
            studentConfirmationStatus: 'PENDING',
            confirmationTokenHash: confirmToken.tokenHash,
            confirmationTokenExpiresAt: confirmToken.expiresAt,
            paidAt: d.paidAt,
            recordedByUserId: user.id,
            idempotencyKey: d.idempotencyKey,
            notes: d.notes || null,
          })
          .returning();

        const newPaid = currentPaid + d.amount;
        const nextStatus = deriveInvoiceStatus({
          amount: invoice.amount,
          paidAmount: newPaid,
          dueDate: invoice.dueDate,
          asOfDate: todayStr,
        });

        const [updatedInvoice] = await tx
          .update(schema.invoices)
          .set({ paidAmount: newPaid, status: nextStatus, updatedAt: new Date() })
          .where(eq(schema.invoices.id, invoice.id))
          .returning();

        await auditWriter(tx, {
          organizationId: user.organizationId,
          propertyId: updatedInvoice.propertyId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'PAYMENT_RECORDED',
          module: 'PAYMENT',
          eventCategory: 'FINANCIAL',
          entityType: 'PAYMENT',
          entityId: payment.id,
          idempotencyKey: `billing-pay:${payment.id}`,
          metadata: {
            propertyId: updatedInvoice.propertyId,
            invoiceId: updatedInvoice.id,
            amount: d.amount,
            method: d.method,
            isPartialPayment: newPaid < updatedInvoice.amount,
            remainingBalance: Math.max(0, updatedInvoice.amount - newPaid),
          },
        });

        return {
          payment,
          invoice: updatedInvoice,
          previousPaid: currentPaid,
          remainingBalance: Math.max(0, updatedInvoice.amount - newPaid),
        };
      });

      const receiptNumber = `RCPT-${result.payment.id}`;
      const paidDate = result.payment.paidAt || todayStr;
      let summary = buildPaymentReceiptBreakdown({
        paymentId: result.payment.id,
        invoiceAmount: result.invoice.amount,
        previouslyPaid: result.previousPaid,
        amountReceived: result.payment.amount,
        paidDate,
        paymentMethod: result.payment.method,
        invoiceNumber: result.invoice.invoiceNumber,
      });
      let whatsappReceipt: WhatsappReceiptStatusSummary = {
        enabled: d.sendWhatsappReceipt,
        status: d.sendWhatsappReceipt ? 'PENDING' : 'NOT_SENT',
        receiptNumber,
        outboxId: null,
        reason: d.sendWhatsappReceipt ? null : 'WhatsApp receipt sending was unchecked during payment confirmation.',
        canRetry: false,
      };

      const shouldRunPostCommitOutbox = !deps.database || Boolean(deps.enqueueOutbox || deps.receiptContextLoader);
      if (shouldRunPostCommitOutbox) {
        let tenantRow: {
          id: number;
          name: string;
          phone: string | null;
          userId: number | null;
          whatsappNotificationConsent: boolean;
          whatsappNotificationOptOutAt: Date | null;
        } | null = null;
        let propertyName: string | null = null;

        if (deps.receiptContextLoader) {
          const loaded = await deps.receiptContextLoader({
            organizationId: user.organizationId,
            tenantId: result.payment.tenantId,
            propertyId: result.invoice.propertyId,
          });
          tenantRow = loaded.tenant;
          propertyName = loaded.propertyName;
        } else {
          const [[tRow], [pRow]] = await Promise.all([
            db
              .select({
                id: schema.tenants.id,
                name: schema.tenants.name,
                phone: schema.tenants.phone,
                userId: schema.tenants.userId,
                whatsappNotificationConsent: schema.tenants.whatsappNotificationConsent,
                whatsappNotificationOptOutAt: schema.tenants.whatsappNotificationOptOutAt,
              })
              .from(schema.tenants)
              .where(and(eq(schema.tenants.id, result.payment.tenantId), eq(schema.tenants.organizationId, user.organizationId)))
              .limit(1),
            db
              .select({ name: schema.properties.name })
              .from(schema.properties)
              .where(eq(schema.properties.id, result.invoice.propertyId))
              .limit(1),
          ]);
          tenantRow = tRow ?? null;
          propertyName = pRow?.name ?? null;
        }

        if (tenantRow) {
          summary = buildPaymentReceiptBreakdown({
            paymentId: result.payment.id,
            invoiceAmount: result.invoice.amount,
            previouslyPaid: result.previousPaid,
            amountReceived: result.payment.amount,
            paidDate,
            paymentMethod: result.payment.method,
            tenantName: tenantRow.name,
            propertyName,
            invoiceNumber: result.invoice.invoiceNumber,
          });
          const notificationContent = buildPaymentReceiptNotificationContent(summary);

          if (tenantRow.userId) {
            await enqueueOutbox({
              organizationId: user.organizationId,
              propertyId: result.invoice.propertyId,
              tenantId: tenantRow.id,
              userId: tenantRow.userId,
              invoiceId: result.invoice.id,
              channel: 'IN_APP',
              notificationType: 'PAYMENT_RECEIPT',
              idempotencyKey: paymentReceiptOutboxKey(result.payment.id, 'in_app'),
              payloadJson: {
                subject: notificationContent.subject,
                body: `${notificationContent.body} Confirm or report a mismatch: ${confirmUrl}`,
                receiptNumber: summary.receiptNumber,
                amountPaid: summary.amountReceived,
                totalRent: summary.totalRent,
                previouslyPaid: summary.previouslyPaid,
                remainingBalance: summary.remainingBalance,
                paidDate: summary.paidDate,
                paymentId: result.payment.id,
                confirmUrl,
              },
            });
          }

          const hasPhone = Boolean(tenantRow.phone && tenantRow.phone.trim());
          const hasConsent = Boolean(tenantRow.whatsappNotificationConsent);
          const isOptedOut = Boolean(tenantRow.whatsappNotificationOptOutAt);

          if (!d.sendWhatsappReceipt) {
            whatsappReceipt = {
              enabled: false,
              status: 'NOT_SENT',
              receiptNumber: summary.receiptNumber,
              outboxId: null,
              reason: 'WhatsApp receipt sending was unchecked during payment confirmation.',
              canRetry: hasPhone && hasConsent && !isOptedOut,
            };
          } else if (!hasPhone) {
            whatsappReceipt = {
              enabled: true,
              status: 'SKIPPED',
              receiptNumber: summary.receiptNumber,
              outboxId: null,
              reason: 'Tenant phone number is missing.',
              canRetry: false,
            };
          } else if (isOptedOut || !hasConsent) {
            whatsappReceipt = {
              enabled: true,
              status: 'SKIPPED',
              receiptNumber: summary.receiptNumber,
              outboxId: null,
              reason: isOptedOut
                ? 'Tenant opted out of WhatsApp notifications.'
                : 'Tenant has not given WhatsApp notification consent.',
              canRetry: false,
            };
          } else {
            const waIdempotencyKey = paymentReceiptOutboxKey(result.payment.id, 'wa');
            const outboxId = await enqueueOutbox({
              organizationId: user.organizationId,
              propertyId: result.invoice.propertyId,
              tenantId: tenantRow.id,
              userId: tenantRow.userId,
              invoiceId: result.invoice.id,
              channel: 'WHATSAPP',
              notificationType: 'PAYMENT_RECEIPT',
              idempotencyKey: waIdempotencyKey,
              payloadJson: {
                recipient: tenantRow.phone,
                tenantName: summary.tenantName,
                propertyName: summary.propertyName,
                invoiceNumber: summary.invoiceNumber,
                receiptNumber: summary.receiptNumber,
                amountPaid: summary.amountReceived,
                totalRent: summary.totalRent,
                previouslyPaid: summary.previouslyPaid,
                remainingBalance: summary.remainingBalance,
                paidDate: summary.paidDate,
                paymentMethod: summary.paymentMethod,
                periodLabel: formatMonthYear(result.invoice.periodMonth, result.invoice.periodYear),
                confirmationToken: confirmToken.rawToken,
                confirmUrl,
              },
            });

            if (outboxId !== null) {
              try {
                await processOutboxFn(undefined, new Date(), 5);
              } catch (dispatchErr) {
                logServerError('billing.payment_receipt_dispatch_failed', dispatchErr, {
                  req,
                  actorId: user.id,
                  organizationId: user.organizationId,
                  context: { paymentId: result.payment.id, outboxId },
                });
              }

              let latestOutboxRow: OutboxReceiptRowLike | null = null;
              if (deps.outboxRowLoader) {
                latestOutboxRow = await deps.outboxRowLoader({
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
                    providerErrorCode: schema.notificationOutbox.providerErrorCode,
                  })
                  .from(schema.notificationOutbox)
                  .where(
                    and(
                      eq(schema.notificationOutbox.organizationId, user.organizationId),
                      eq(schema.notificationOutbox.idempotencyKey, waIdempotencyKey)
                    )
                  )
                  .limit(1);
                latestOutboxRow = row ?? null;
              }

              whatsappReceipt = latestOutboxRow
                ? mapOutboxRowToWhatsappReceipt({
                    paymentId: result.payment.id,
                    source: result.payment.source,
                    approvalStatus: result.payment.approvalStatus,
                    isReversed: false,
                    outboxRow: latestOutboxRow,
                    tenantPhone: tenantRow.phone,
                    whatsappConsent: tenantRow.whatsappNotificationConsent,
                    whatsappOptOutAt: tenantRow.whatsappNotificationOptOutAt,
                  })
                : {
                    enabled: true,
                    status: 'PENDING',
                    receiptNumber: summary.receiptNumber,
                    outboxId,
                    reason: null,
                    canRetry: false,
                  };
            } else {
              whatsappReceipt = {
                enabled: true,
                status: 'FAILED',
                receiptNumber: summary.receiptNumber,
                outboxId: null,
                reason: 'Failed to queue WhatsApp receipt; you can retry from payment history.',
                canRetry: true,
              };
            }
          }
        }
      }

      return res.status(201).json({
        payment: result.payment,
        invoice: result.invoice,
        summary,
        whatsappReceipt,
        confirmUrl,
      });
    } catch (err: any) {
      if (err instanceof BillingHttpError) {
        return res.status(err.status).json(
          buildConflictPayload({
            error: err.message,
            code: err.code || 'BILLING_CONFLICT',
            conflictRecord: err.conflictRecord,
          })
        );
      }
      if (isPgUniqueViolation(err)) {
        return res.status(409).json(
          buildConflictPayload({
            error: 'Duplicate payment submission prevented.',
            code: 'DUPLICATE_PAYMENT_KEY',
          })
        );
      }
      logServerError('billing.record_payment_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to record payment' });
    }
  };
}

billingRouter.post('/payments', requireAuth, requireRole('OWNER', 'MANAGER'), createRecordPaymentHandler());

export function createReviewPaymentHandler(deps: BillingPaymentMutationDeps = {}) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;
  const enqueueOutbox = deps.enqueueOutbox ?? enqueueOutboxNotificationSafe;
  const processOutboxFn = deps.processOutbox ?? processNotificationOutbox;

  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const paymentId = Number(req.params.id);
      const parsedReview = reviewPaymentSchema.safeParse(req.body);
      if (!parsedReview.success) {
        return res.status(400).json({ error: parsedReview.error.issues[0]?.message || 'Decision must be APPROVE or REJECT' });
      }
      const decision = parsedReview.data.decision;
      const rejectionNote = (parsedReview.data.reason || parsedReview.data.notes || '').trim();
      const now = new Date();

      const result = await database.transaction(async (tx) => {
        const [payment] = await tx
          .select()
          .from(schema.payments)
          .where(and(eq(schema.payments.id, paymentId), eq(schema.payments.organizationId, user.organizationId)))
          .for('update')
          .limit(1);

        if (!payment || payment.approvalStatus !== 'PENDING_APPROVAL') {
          throw new BillingHttpError(404, 'Pending payment submission not found or already reviewed');
        }

        const [invoice] = await tx
          .select()
          .from(schema.invoices)
          .where(
            and(
              eq(schema.invoices.id, payment.invoiceId),
              eq(schema.invoices.organizationId, payment.organizationId)
            )
          )
          .for('update')
          .limit(1);

        if (!invoice) {
          throw new BillingHttpError(403, 'Access denied');
        }

        const [tenant] = await tx
          .select()
          .from(schema.tenants)
          .where(
            and(
              eq(schema.tenants.id, payment.tenantId),
              eq(schema.tenants.organizationId, payment.organizationId),
              eq(schema.tenants.propertyId, invoice.propertyId),
              isNull(schema.tenants.deletedAt)
            )
          )
          .for('update')
          .limit(1);

        if (
          !tenant ||
          !hasConsistentPaymentRelations(user.organizationId, payment, invoice, tenant) ||
          !canAccessProperty(user, invoice.propertyId)
        ) {
          throw new BillingHttpError(403, 'Access denied');
        }

        if (decision === 'APPROVE') {
          const normReviewRef =
            payment.method !== 'CASH'
              ? canonicalizeUtrReference(payment.reference) || normalizePaymentReference(payment.reference)
              : '';
          if (normReviewRef) {
            await acquireAdvisoryLockIfSupported(tx, `payref:${user.organizationId}`, normReviewRef);
          }
          const normReviewShot = normalizePaymentScreenshotRef(payment.screenshotUrl);
          if (normReviewShot) {
            await acquireAdvisoryLockIfSupported(tx, `payshot:${user.organizationId}`, normReviewShot);
          }
          const reviewShotSha =
            normalizePaymentScreenshotSha256(
              (payment as { screenshotSha256?: string | null }).screenshotSha256
            ) ?? (await resolveUploadedScreenshotSha256(tx, user.organizationId, payment.screenshotUrl));
          if (reviewShotSha) {
            await acquireAdvisoryLockIfSupported(tx, `payshot-hash:${user.organizationId}`, reviewShotSha);
          }
          const conflict = await findOrgPaymentConflict(tx, {
            organizationId: user.organizationId,
            method: payment.method,
            reference: payment.reference,
            screenshotUrl: payment.screenshotUrl,
            screenshotSha256: reviewShotSha,
            excludePaymentId: payment.id,
            approvalStatuses: ['APPROVED'],
          });
          if (conflict?.conflict === 'reference') {
            throw new BillingHttpError(
              409,
              'Cannot approve: this UPI/UTR reference is already used by another approved payment.',
              'DUPLICATE_PAYMENT_REFERENCE'
            );
          }
          if (conflict?.conflict === 'screenshot') {
            throw new BillingHttpError(
              409,
              'Cannot approve: this payment screenshot is already used by another approved payment.',
              'DUPLICATE_PAYMENT_SCREENSHOT'
            );
          }
        }

        const newApprovalStatus = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
        const [updatedPayment] = await tx
          .update(schema.payments)
          .set({
            approvalStatus: newApprovalStatus,
            recordedByUserId: user.id,
            ...(decision === 'APPROVE'
              ? {
                  studentConfirmationStatus: 'CONFIRMED',
                  studentConfirmedAt: now,
                  studentConfirmationMethod: 'AUTO_STUDENT_SUBMITTED',
                  rejectionReason: null,
                }
              : {
                  rejectionReason: rejectionNote || 'Payment proof could not be verified.',
                }),
            updatedAt: now,
          })
          .where(
            and(
              eq(schema.payments.id, payment.id),
              eq(schema.payments.organizationId, user.organizationId),
              eq(schema.payments.invoiceId, invoice.id),
              eq(schema.payments.tenantId, tenant.id),
              eq(schema.payments.approvalStatus, 'PENDING_APPROVAL')
            )
          )
          .returning();

        if (!updatedPayment) {
          throw new BillingHttpError(409, 'Payment was already reviewed.');
        }

        let approvedPaidBeforeThis = 0;
        let approvedPaidAfterThis = 0;
        if (decision === 'APPROVE') {
          const invPayments = await tx
            .select()
            .from(schema.payments)
            .where(
              and(
                eq(schema.payments.invoiceId, invoice.id),
                eq(schema.payments.organizationId, user.organizationId),
                eq(schema.payments.approvalStatus, 'APPROVED')
              )
            );
          const newPaid = computeApprovedPaidAmount(invPayments);
          approvedPaidAfterThis = newPaid;
          approvedPaidBeforeThis = Math.max(0, newPaid - updatedPayment.amount);
          if (newPaid > invoice.amount) {
            throw new BillingHttpError(
              400,
              `Approving ₹${payment.amount.toLocaleString('en-IN')} exceeds invoice remaining balance.`
            );
          }
          const nextStatus = deriveInvoiceStatus({
            amount: invoice.amount,
            paidAmount: newPaid,
            dueDate: invoice.dueDate,
            asOfDate: getIstTodayYmd(),
          });
          await tx
            .update(schema.invoices)
            .set({ paidAmount: newPaid, status: nextStatus, updatedAt: new Date() })
            .where(
              and(
                eq(schema.invoices.id, invoice.id),
                eq(schema.invoices.organizationId, user.organizationId)
              )
            );
        }

        await auditWriter(tx, {
          organizationId: user.organizationId,
          propertyId: invoice.propertyId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: `UPI_PAYMENT_${decision}D`,
          module: 'PAYMENT',
          eventCategory: 'FINANCIAL',
          entityType: 'PAYMENT',
          entityId: updatedPayment.id,
          idempotencyKey: `upi-rev:${updatedPayment.id}:${newApprovalStatus}`,
          metadata: {
            propertyId: invoice.propertyId,
            invoiceId: updatedPayment.invoiceId,
            amount: updatedPayment.amount,
            method: updatedPayment.method,
            hasReference: Boolean(updatedPayment.reference?.trim()),
            ...(decision === 'APPROVE'
              ? { isPartialPayment: approvedPaidAfterThis < invoice.amount }
              : {}),
          },
        });

        return {
          payment: updatedPayment,
          newApprovalStatus,
          invoice,
          tenant,
          approvedPaidBeforeThis,
          approvedPaidAfterThis,
        };
      });

      if (!deps.database && result.newApprovalStatus === 'APPROVED') {
        const [propRow] = await db
          .select({ name: schema.properties.name })
          .from(schema.properties)
          .where(eq(schema.properties.id, result.invoice.propertyId))
          .limit(1);
        const paidDate = result.payment.paidAt || getIstTodayYmd();
        const summary = buildPaymentReceiptBreakdown({
          paymentId: result.payment.id,
          invoiceAmount: result.invoice.amount,
          previouslyPaid: result.approvedPaidBeforeThis,
          amountReceived: result.payment.amount,
          paidDate,
          paymentMethod: result.payment.method,
          tenantName: result.tenant.name,
          propertyName: propRow?.name ?? null,
          invoiceNumber: result.invoice.invoiceNumber,
        });
        const notificationContent = buildPaymentReceiptNotificationContent(summary);
        if (result.tenant.userId) {
          await enqueueOutboxNotificationSafe({
            organizationId: user.organizationId,
            propertyId: result.invoice.propertyId,
            tenantId: result.tenant.id,
            userId: result.tenant.userId,
            invoiceId: result.invoice.id,
            channel: 'IN_APP',
            notificationType: 'PAYMENT_RECEIPT',
            idempotencyKey: paymentReceiptOutboxKey(result.payment.id, 'in_app'),
            payloadJson: {
              subject: notificationContent.subject,
              body: notificationContent.body,
              receiptNumber: summary.receiptNumber,
              amountPaid: summary.amountReceived,
              totalRent: summary.totalRent,
              previouslyPaid: summary.previouslyPaid,
              remainingBalance: summary.remainingBalance,
              paidDate: summary.paidDate,
            },
          });
        }
        if (result.tenant.phone && result.tenant.whatsappNotificationConsent && !result.tenant.whatsappNotificationOptOutAt) {
          const waOutboxId = await enqueueOutbox({
            organizationId: user.organizationId,
            propertyId: result.invoice.propertyId,
            tenantId: result.tenant.id,
            userId: result.tenant.userId,
            invoiceId: result.invoice.id,
            channel: 'WHATSAPP',
            notificationType: 'PAYMENT_RECEIPT',
            idempotencyKey: paymentReceiptOutboxKey(result.payment.id, 'wa'),
            payloadJson: {
              recipient: result.tenant.phone,
              tenantName: summary.tenantName,
              propertyName: summary.propertyName,
              invoiceNumber: summary.invoiceNumber,
              receiptNumber: summary.receiptNumber,
              amountPaid: summary.amountReceived,
              totalRent: summary.totalRent,
              previouslyPaid: summary.previouslyPaid,
              remainingBalance: summary.remainingBalance,
              paidDate: summary.paidDate,
              paymentMethod: summary.paymentMethod,
            },
          });
          if (waOutboxId !== null) {
            try {
              await processOutboxFn(undefined, new Date(), 5);
            } catch (dispatchErr) {
              logServerError('billing.upi_approval_receipt_dispatch_failed', dispatchErr, {
                req,
                actorId: user.id,
                organizationId: user.organizationId,
                context: { paymentId: result.payment.id, outboxId: waOutboxId },
              });
            }
          }
        }
      } else if (!deps.database && result.newApprovalStatus === 'REJECTED') {
        const keyBase = `payment-rejected:${result.payment.id}:${Date.now()}`;
        const finalRejectionReason =
          result.payment.rejectionReason ||
          rejectionNote ||
          'Payment proof could not be verified.';
        if (result.tenant.userId) {
          await enqueueOutboxNotificationSafe({
            organizationId: user.organizationId,
            propertyId: result.invoice.propertyId,
            tenantId: result.tenant.id,
            userId: result.tenant.userId,
            invoiceId: result.invoice.id,
            channel: 'IN_APP',
            notificationType: 'PAYMENT_RECEIPT',
            idempotencyKey: `${keyBase}:in_app`,
            payloadJson: {
              noticeKind: 'REJECTED',
              reason: finalRejectionReason,
              subject: `Payment proof rejected for ${result.invoice.invoiceNumber}`,
              body: `Your payment proof of ₹${result.payment.amount.toLocaleString('en-IN')} was rejected (${finalRejectionReason}). Please upload a clearer proof or check your UTR.`,
            },
          });
        }
        if (
          result.tenant.phone &&
          result.tenant.whatsappNotificationConsent &&
          !result.tenant.whatsappNotificationOptOutAt
        ) {
          const waRejectedId = await enqueueOutbox({
            organizationId: user.organizationId,
            propertyId: result.invoice.propertyId,
            tenantId: result.tenant.id,
            userId: result.tenant.userId,
            invoiceId: result.invoice.id,
            channel: 'WHATSAPP',
            notificationType: 'PAYMENT_RECEIPT',
            idempotencyKey: `${keyBase}:wa`,
            payloadJson: {
              noticeKind: 'REJECTED',
              recipient: result.tenant.phone,
              reason: finalRejectionReason,
              subject: `Payment proof rejected (${result.invoice.invoiceNumber})`,
              amountPaid: result.payment.amount,
            },
          });
          if (waRejectedId !== null) {
            await processOutboxFn(undefined, new Date(), 5).catch(() => {});
          }
        }
      }

      return res.json({
        ok: true,
        payment: result.payment,
        approvalStatus: result.newApprovalStatus,
      });
    } catch (err: any) {
      if (err instanceof BillingHttpError) {
        return res.status(err.status).json(
          buildConflictPayload({
            error: err.message,
            code: err.code || 'BILLING_REVIEW_CONFLICT',
            conflictRecord: err.conflictRecord,
          })
        );
      }
      if (isPgUniqueViolation(err)) {
        return res.status(409).json(
          buildConflictPayload({
            error: 'Payment was already reviewed or duplicate reference exists.',
            code: 'DUPLICATE_PAYMENT_REFERENCE',
          })
        );
      }
      logServerError('billing.review_payment_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to review UPI payment' });
    }
  };
}

billingRouter.post('/payments/:id/review', requireAuth, requireRole('OWNER', 'MANAGER'), createReviewPaymentHandler());

export function createReversePaymentHandler(deps: BillingPaymentMutationDeps = {}) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;
  const enqueueOutbox = deps.enqueueOutbox ?? enqueueOutboxNotificationSafe;
  const processOutboxFn = deps.processOutbox ?? processNotificationOutbox;

  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const paymentId = Number(req.params.id);
      const parsed = reversePaymentSchema.safeParse(req.body);
      if (!Number.isSafeInteger(paymentId) || paymentId <= 0 || !parsed.success) {
        return res.status(400).json({ error: parsed.success ? 'Invalid payment ID' : parsed.error.issues[0]?.message });
      }

      const todayStr = getIstTodayYmd();
      const result = await database.transaction(async (tx) => {
        const [duplicateKey] = await tx
          .select({ id: schema.payments.id })
          .from(schema.payments)
          .where(
            and(
              eq(schema.payments.organizationId, user.organizationId),
              eq(schema.payments.idempotencyKey, parsed.data.idempotencyKey)
            )
          )
          .limit(1);
        if (duplicateKey) throw new BillingHttpError(409, 'Duplicate reversal submission prevented.');

        const [original] = await tx
          .select()
          .from(schema.payments)
          .where(and(eq(schema.payments.id, paymentId), eq(schema.payments.organizationId, user.organizationId)))
          .for('update')
          .limit(1);
        if (
          !original ||
          original.source === 'REVERSAL' ||
          original.approvalStatus !== 'APPROVED' ||
          original.amount <= 0
        ) {
          throw new BillingHttpError(404, 'Approved payment not found');
        }

        const [invoice] = await tx
          .select()
          .from(schema.invoices)
          .where(and(eq(schema.invoices.id, original.invoiceId), eq(schema.invoices.organizationId, user.organizationId)))
          .for('update')
          .limit(1);
        const [tenant] = await tx
          .select()
          .from(schema.tenants)
          .where(
            and(
              eq(schema.tenants.id, original.tenantId),
              eq(schema.tenants.organizationId, user.organizationId)
            )
          )
          .limit(1);

        if (
          !invoice ||
          !tenant ||
          !hasConsistentPaymentRelations(user.organizationId, original, invoice, tenant) ||
          !canAccessProperty(user, invoice.propertyId)
        ) {
          throw new BillingHttpError(403, 'Access denied');
        }

        if (original.source === 'HISTORICAL_IMPORT' || isHistoricalTenantRecord(tenant)) {
          throw new BillingHttpError(409, 'Imported historical payments cannot be reversed through live billing.');
        }

        const [existingReversal] = await tx
          .select({ id: schema.paymentReversals.id })
          .from(schema.paymentReversals)
          .where(
            and(
              eq(schema.paymentReversals.organizationId, user.organizationId),
              eq(schema.paymentReversals.originalPaymentId, original.id)
            )
          )
          .limit(1);
        if (existingReversal) throw new BillingHttpError(409, 'This payment has already been reversed.');

        const [reversal] = await tx
          .insert(schema.payments)
          .values({
            organizationId: user.organizationId,
            invoiceId: invoice.id,
            tenantId: tenant.id,
            amount: -original.amount,
            source: 'REVERSAL',
            method: original.method,
            reference: `REVERSAL-${original.id}`,
            approvalStatus: 'APPROVED',
            paidAt: todayStr,
            recordedByUserId: user.id,
            idempotencyKey: parsed.data.idempotencyKey,
            notes: parsed.data.reason,
          })
          .returning();

        await tx.insert(schema.paymentReversals).values({
          organizationId: user.organizationId,
          originalPaymentId: original.id,
          reversalPaymentId: reversal.id,
          reason: parsed.data.reason,
          createdByUserId: user.id,
        });

        const invoicePayments = await tx
          .select()
          .from(schema.payments)
          .where(and(eq(schema.payments.invoiceId, invoice.id), eq(schema.payments.organizationId, user.organizationId)));
        const paidAmount = computeApprovedPaidAmount(invoicePayments);
        const status = deriveInvoiceStatus({
          amount: invoice.amount,
          paidAmount,
          dueDate: invoice.dueDate,
          asOfDate: todayStr,
        });
        const [updatedInvoice] = await tx
          .update(schema.invoices)
          .set({ paidAmount, status, updatedAt: new Date() })
          .where(eq(schema.invoices.id, invoice.id))
          .returning();

        await auditWriter(tx, {
          organizationId: user.organizationId,
          propertyId: updatedInvoice.propertyId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'PAYMENT_REVERSED',
          module: 'PAYMENT',
          eventCategory: 'FINANCIAL',
          entityType: 'PAYMENT',
          entityId: reversal.id,
          idempotencyKey: `pay-rev:${reversal.id}`,
          metadata: {
            propertyId: updatedInvoice.propertyId,
            originalPaymentId: original.id,
            invoiceId: updatedInvoice.id,
            amount: original.amount,
            reason: parsed.data.reason,
          },
        });

        return { reversal, invoice: updatedInvoice, originalPaymentId: original.id, original, tenant };
      });

      const shouldNotifyReversal = !deps.database || Boolean(deps.enqueueOutbox);
      if (shouldNotifyReversal && result.tenant) {
        const keyBase = `payment-reversed:${result.reversal.id}`;
        if (result.tenant.userId) {
          await enqueueOutbox({
            organizationId: user.organizationId,
            propertyId: result.invoice.propertyId,
            tenantId: result.tenant.id,
            userId: result.tenant.userId,
            invoiceId: result.invoice.id,
            channel: 'IN_APP',
            notificationType: 'PAYMENT_RECEIPT',
            idempotencyKey: `${keyBase}:in_app`,
            payloadJson: {
              noticeKind: 'REVERSED',
              reason: parsed.data.reason,
              subject: `Payment of ₹${result.original.amount.toLocaleString('en-IN')} reversed (${result.invoice.invoiceNumber})`,
              body: `A payment of ₹${result.original.amount.toLocaleString('en-IN')} (${result.original.method}) on ${result.invoice.invoiceNumber} was reversed by the hostel owner. Reason: ${parsed.data.reason}.`,
            },
          });
        }
        if (
          result.tenant.phone &&
          result.tenant.whatsappNotificationConsent &&
          !result.tenant.whatsappNotificationOptOutAt
        ) {
          const waRevId = await enqueueOutbox({
            organizationId: user.organizationId,
            propertyId: result.invoice.propertyId,
            tenantId: result.tenant.id,
            userId: result.tenant.userId,
            invoiceId: result.invoice.id,
            channel: 'WHATSAPP',
            notificationType: 'PAYMENT_RECEIPT',
            idempotencyKey: `${keyBase}:wa`,
            payloadJson: {
              noticeKind: 'REVERSED',
              recipient: result.tenant.phone,
              reason: parsed.data.reason,
              subject: `Payment ₹${result.original.amount.toLocaleString('en-IN')} reversed`,
              amountPaid: result.original.amount,
            },
          });
          if (waRevId !== null) {
            await processOutboxFn(undefined, new Date(), 5).catch(() => {});
          }
        }
      }

      return res.status(201).json({
        reversal: result.reversal,
        invoice: result.invoice,
        originalPaymentId: result.originalPaymentId,
      });
    } catch (err: any) {
      if (err instanceof BillingHttpError) {
        return res.status(err.status).json({ error: err.message });
      }
      if (err?.code === '23505' || err?.cause?.code === '23505') {
        return res.status(409).json({ error: 'This payment has already been reversed.' });
      }
      logServerError('billing.reverse_payment_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to reverse payment' });
    }
  };
}

billingRouter.post('/payments/:id/reverse', requireAuth, requireRole('OWNER'), createReversePaymentHandler());

export function createDeskSignoffPaymentHandler(deps: BillingPaymentMutationDeps = {}) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;

  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const paymentId = Number(req.params.id);
      if (!Number.isSafeInteger(paymentId) || paymentId < 1) {
        return res.status(400).json({ error: 'Invalid payment ID' });
      }
      const parsed = deskSignoffPaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid sign-off payload' });
      }

      let signatureFileId: number | null = null;
      if (parsed.data.signatureFileUrl && isUploadedFileReference(parsed.data.signatureFileUrl)) {
        signatureFileId = parseUploadedFileId(parsed.data.signatureFileUrl);
        if (signatureFileId === null) {
          return res.status(400).json({ error: 'Invalid signature file URL' });
        }
      }

      const now = new Date();
      const updated = await database.transaction(async (tx) => {
        const [payment] = await tx
          .select()
          .from(schema.payments)
          .where(and(eq(schema.payments.id, paymentId), eq(schema.payments.organizationId, user.organizationId)))
          .for('update')
          .limit(1);

        if (!payment || payment.approvalStatus !== 'APPROVED' || payment.source === 'REVERSAL') {
          throw new BillingHttpError(404, 'Approved payment not found');
        }

        const [invoice] = await tx
          .select()
          .from(schema.invoices)
          .where(and(eq(schema.invoices.id, payment.invoiceId), eq(schema.invoices.organizationId, user.organizationId)))
          .limit(1);
        if (!invoice || !canAccessProperty(user, invoice.propertyId)) {
          throw new BillingHttpError(403, 'Access denied');
        }

        if (signatureFileId !== null) {
          const [sigFile] = await tx
            .select()
            .from(schema.uploadedFiles)
            .where(eq(schema.uploadedFiles.id, signatureFileId))
            .limit(1);
          if (!sigFile || !canAttachUploadedFileReference(user, sigFile)) {
            throw new BillingHttpError(403, 'You can only attach your own ready signature image.');
          }
        }

        const [saved] = await tx
          .update(schema.payments)
          .set({
            studentConfirmationStatus: 'CONFIRMED',
            studentConfirmedAt: now,
            studentConfirmationMethod: 'DESK_SIGNATURE',
            studentSignatureUrl: parsed.data.signatureFileUrl || payment.studentSignatureUrl || null,
            confirmationTokenHash: null,
            confirmationTokenExpiresAt: null,
            updatedAt: now,
          })
          .where(and(eq(schema.payments.id, payment.id), eq(schema.payments.organizationId, user.organizationId)))
          .returning();

        await auditWriter(tx, {
          organizationId: user.organizationId,
          propertyId: invoice.propertyId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'PAYMENT_DESK_SIGNOFF',
          module: 'PAYMENT',
          eventCategory: 'FINANCIAL',
          entityType: 'PAYMENT',
          entityId: saved.id,
          idempotencyKey: `desk-signoff:${saved.id}:${now.getTime()}`,
          metadata: {
            propertyId: invoice.propertyId,
            invoiceId: invoice.id,
            confirmedByName: parsed.data.confirmedByName,
            hasSignatureImage: Boolean(parsed.data.signatureFileUrl),
          },
        });

        return saved;
      });

      return res.json({ payment: updated });
    } catch (err: any) {
      if (err instanceof BillingHttpError) {
        return res.status(err.status).json({ error: err.message });
      }
      logServerError('billing.desk_signoff_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to save student sign-off' });
    }
  };
}

billingRouter.post(
  '/payments/:id/desk-signoff',
  requireAuth,
  requireRole('OWNER', 'MANAGER'),
  createDeskSignoffPaymentHandler()
);

export function createResolveDisputePaymentHandler(deps: BillingPaymentMutationDeps = {}) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;

  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const paymentId = Number(req.params.id);
      if (!Number.isSafeInteger(paymentId) || paymentId < 1) {
        return res.status(400).json({ error: 'Invalid payment ID' });
      }
      const parsed = resolveDisputePaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid resolution note' });
      }

      const now = new Date();
      const updated = await database.transaction(async (tx) => {
        const [payment] = await tx
          .select()
          .from(schema.payments)
          .where(and(eq(schema.payments.id, paymentId), eq(schema.payments.organizationId, user.organizationId)))
          .for('update')
          .limit(1);
        if (!payment || payment.studentConfirmationStatus !== 'DISPUTED') {
          throw new BillingHttpError(404, 'Disputed payment not found');
        }
        const [invoice] = await tx
          .select()
          .from(schema.invoices)
          .where(and(eq(schema.invoices.id, payment.invoiceId), eq(schema.invoices.organizationId, user.organizationId)))
          .limit(1);
        if (!invoice || !canAccessProperty(user, invoice.propertyId)) {
          throw new BillingHttpError(403, 'Access denied');
        }

        const mergedNotes = [payment.notes, `Dispute resolved: ${parsed.data.resolutionNote}`]
          .filter(Boolean)
          .join(' · ')
          .slice(0, 240);

        const [saved] = await tx
          .update(schema.payments)
          .set({
            studentConfirmationStatus: 'CONFIRMED',
            studentConfirmedAt: now,
            studentConfirmationMethod: 'OWNER_RESOLVED',
            notes: mergedNotes,
            confirmationTokenHash: null,
            confirmationTokenExpiresAt: null,
            updatedAt: now,
          })
          .where(and(eq(schema.payments.id, payment.id), eq(schema.payments.organizationId, user.organizationId)))
          .returning();

        await auditWriter(tx, {
          organizationId: user.organizationId,
          propertyId: invoice.propertyId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'PAYMENT_DISPUTE_RESOLVED',
          module: 'PAYMENT',
          eventCategory: 'FINANCIAL',
          entityType: 'PAYMENT',
          entityId: saved.id,
          idempotencyKey: `dispute-resolved:${saved.id}:${now.getTime()}`,
          metadata: {
            propertyId: invoice.propertyId,
            invoiceId: invoice.id,
            resolutionNote: parsed.data.resolutionNote,
          },
        });

        return saved;
      });

      return res.json({ payment: updated });
    } catch (err: any) {
      if (err instanceof BillingHttpError) {
        return res.status(err.status).json({ error: err.message });
      }
      logServerError('billing.resolve_dispute_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to resolve payment dispute' });
    }
  };
}

billingRouter.post(
  '/payments/:id/resolve-dispute',
  requireAuth,
  requireRole('OWNER', 'MANAGER'),
  createResolveDisputePaymentHandler()
);

export function createRetryPaymentReceiptHandler(deps: BillingPaymentMutationDeps = {}) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;
  const processOutboxFn = deps.processOutbox ?? processNotificationOutbox;

  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const paymentId = Number(req.params.id);
      if (!Number.isSafeInteger(paymentId) || paymentId < 1) {
        return res.status(400).json({ error: 'Invalid payment ID' });
      }

      const idempotencyKey = paymentReceiptOutboxKey(paymentId, 'wa');
      const now = new Date();
      const txResult = await database.transaction(async (tx) => {
        const [payment] = await tx
          .select()
          .from(schema.payments)
          .where(and(eq(schema.payments.id, paymentId), eq(schema.payments.organizationId, user.organizationId)))
          .for('update')
          .limit(1);

        if (!payment) {
          throw new BillingHttpError(404, 'Payment not found');
        }

        const [invoice] = await tx
          .select()
          .from(schema.invoices)
          .where(and(eq(schema.invoices.id, payment.invoiceId), eq(schema.invoices.organizationId, user.organizationId)))
          .limit(1);

        if (!invoice) {
          throw new BillingHttpError(404, 'Invoice not found');
        }
        if (!canAccessProperty(user, invoice.propertyId)) {
          throw new BillingHttpError(403, 'Access denied');
        }
        if (payment.source !== 'NORMAL' || payment.approvalStatus !== 'APPROVED' || payment.amount <= 0) {
          throw new BillingHttpError(400, 'Receipts can only be sent for approved normal payments.');
        }

        const [reversalRow] = await tx
          .select({ id: schema.paymentReversals.id })
          .from(schema.paymentReversals)
          .where(
            and(
              eq(schema.paymentReversals.organizationId, user.organizationId),
              eq(schema.paymentReversals.originalPaymentId, payment.id)
            )
          )
          .limit(1);
        if (reversalRow) {
          throw new BillingHttpError(409, 'Cannot send or retry a receipt for a reversed payment.');
        }

        const [[tenant], [prop], invoicePayments, [existingOutbox]] = await Promise.all([
          tx
            .select()
            .from(schema.tenants)
            .where(and(eq(schema.tenants.id, payment.tenantId), eq(schema.tenants.organizationId, user.organizationId)))
            .limit(1),
          tx
            .select({ name: schema.properties.name })
            .from(schema.properties)
            .where(eq(schema.properties.id, invoice.propertyId))
            .limit(1),
          tx
            .select()
            .from(schema.payments)
            .where(
              and(
                eq(schema.payments.invoiceId, invoice.id),
                eq(schema.payments.organizationId, user.organizationId),
                eq(schema.payments.approvalStatus, 'APPROVED')
              )
            ),
          tx
            .select({
              id: schema.notificationOutbox.id,
              idempotencyKey: schema.notificationOutbox.idempotencyKey,
              status: schema.notificationOutbox.status,
              lastError: schema.notificationOutbox.lastError,
              providerErrorCode: schema.notificationOutbox.providerErrorCode,
            })
            .from(schema.notificationOutbox)
            .where(
              and(
                eq(schema.notificationOutbox.organizationId, user.organizationId),
                eq(schema.notificationOutbox.idempotencyKey, idempotencyKey)
              )
            )
            .for('update')
            .limit(1),
        ]);

        if (!tenant) {
          throw new BillingHttpError(404, 'Tenant not found');
        }
        if (!tenant.phone?.trim()) {
          throw new BillingHttpError(400, 'Tenant phone number is required to send a WhatsApp receipt.');
        }
        if (!tenant.whatsappNotificationConsent || tenant.whatsappNotificationOptOutAt) {
          throw new BillingHttpError(400, 'Tenant has not consented to or has opted out of WhatsApp notifications.');
        }

        if (existingOutbox) {
          const existingStatus = normalizeReceiptOutboxStatus(existingOutbox.status);
          if (isReceiptSentOrDelivered(existingStatus)) {
            throw new BillingHttpError(409, 'WhatsApp payment receipt has already been sent for this payment.');
          }
          if (isReceiptInFlight(existingStatus)) {
            return {
              alreadyInFlight: true,
              outboxRow: existingOutbox,
              payment,
              tenant,
            };
          }
        }

        const previouslyPaid = invoicePayments
          .filter((item) => item.id !== payment.id && item.id < payment.id && item.amount > 0)
          .reduce((sum, item) => sum + item.amount, 0);
        const totalPaidNow = computeApprovedPaidAmount(invoicePayments);
        const summary = buildPaymentReceiptBreakdown({
          paymentId: payment.id,
          invoiceAmount: invoice.amount,
          previouslyPaid,
          amountReceived: payment.amount,
          paidDate: payment.paidAt || getIstTodayYmd(),
          paymentMethod: payment.method,
          tenantName: tenant.name,
          propertyName: prop?.name ?? null,
          invoiceNumber: invoice.invoiceNumber,
        });
        const remainingBalanceNow = Math.max(0, invoice.amount - totalPaidNow);
        const payloadJson = {
          recipient: tenant.phone,
          tenantName: summary.tenantName,
          propertyName: summary.propertyName,
          invoiceNumber: summary.invoiceNumber,
          receiptNumber: summary.receiptNumber,
          amountPaid: summary.amountReceived,
          totalRent: summary.totalRent,
          previouslyPaid: summary.previouslyPaid,
          remainingBalance: remainingBalanceNow,
          paidDate: summary.paidDate,
          paymentMethod: summary.paymentMethod,
        };

        let outboxRow: OutboxReceiptRowLike | null = null;
        if (existingOutbox) {
          const [updated] = await tx
            .update(schema.notificationOutbox)
            .set({
              status: 'PENDING',
              nextAttemptAt: now,
              lastError: null,
              providerErrorCode: null,
              payloadJson,
              updatedAt: now,
            })
            .where(
              and(
                eq(schema.notificationOutbox.id, existingOutbox.id),
                eq(schema.notificationOutbox.organizationId, user.organizationId)
              )
            )
            .returning({
              id: schema.notificationOutbox.id,
              idempotencyKey: schema.notificationOutbox.idempotencyKey,
              status: schema.notificationOutbox.status,
              lastError: schema.notificationOutbox.lastError,
              providerErrorCode: schema.notificationOutbox.providerErrorCode,
            });
          outboxRow = updated ?? null;
        } else {
          const [inserted] = await tx
            .insert(schema.notificationOutbox)
            .values({
              organizationId: user.organizationId,
              propertyId: invoice.propertyId,
              tenantId: tenant.id,
              userId: tenant.userId ?? null,
              invoiceId: invoice.id,
              channel: 'WHATSAPP',
              notificationType: 'PAYMENT_RECEIPT',
              idempotencyKey,
              payload: null,
              payloadJson,
              status: 'PENDING',
              attemptCount: 0,
              nextAttemptAt: now,
              createdAt: now,
              updatedAt: now,
            })
            .onConflictDoNothing({
              target: [schema.notificationOutbox.organizationId, schema.notificationOutbox.idempotencyKey],
            })
            .returning({
              id: schema.notificationOutbox.id,
              idempotencyKey: schema.notificationOutbox.idempotencyKey,
              status: schema.notificationOutbox.status,
              lastError: schema.notificationOutbox.lastError,
              providerErrorCode: schema.notificationOutbox.providerErrorCode,
            });
          outboxRow = inserted ?? null;
        }

        await auditWriter(tx, {
          organizationId: user.organizationId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'PAYMENT_RECEIPT_RETRY_REQUESTED',
          entityType: 'PAYMENT',
          entityId: payment.id,
          metadata: {
            invoiceId: invoice.id,
            outboxId: outboxRow?.id ?? null,
          },
        });

        return {
          alreadyInFlight: false,
          outboxRow,
          payment,
          tenant,
        };
      });

      if (!txResult.alreadyInFlight) {
        try {
          await processOutboxFn(undefined, new Date(), 5);
        } catch (dispatchErr) {
          logServerError('billing.payment_receipt_retry_dispatch_failed', dispatchErr, {
            req,
            actorId: user.id,
            organizationId: user.organizationId,
            context: { paymentId },
          });
        }
      }

      let finalOutboxRow = txResult.outboxRow;
      if (deps.outboxRowLoader) {
        finalOutboxRow = (await deps.outboxRowLoader({ organizationId: user.organizationId, idempotencyKey })) ?? finalOutboxRow;
      } else if (!deps.database) {
        const [reloaded] = await db
          .select({
            id: schema.notificationOutbox.id,
            idempotencyKey: schema.notificationOutbox.idempotencyKey,
            status: schema.notificationOutbox.status,
            lastError: schema.notificationOutbox.lastError,
            providerErrorCode: schema.notificationOutbox.providerErrorCode,
          })
          .from(schema.notificationOutbox)
          .where(
            and(
              eq(schema.notificationOutbox.organizationId, user.organizationId),
              eq(schema.notificationOutbox.idempotencyKey, idempotencyKey)
            )
          )
          .limit(1);
        if (reloaded) {
          finalOutboxRow = reloaded;
        }
      }

      const whatsappReceipt = mapOutboxRowToWhatsappReceipt({
        paymentId: txResult.payment.id,
        source: txResult.payment.source,
        approvalStatus: txResult.payment.approvalStatus,
        isReversed: false,
        outboxRow: finalOutboxRow,
        tenantPhone: txResult.tenant.phone,
        whatsappConsent: txResult.tenant.whatsappNotificationConsent,
        whatsappOptOutAt: txResult.tenant.whatsappNotificationOptOutAt,
      });

      return res.status(200).json({ ok: true, whatsappReceipt });
    } catch (err: any) {
      if (err instanceof BillingHttpError) {
        return res.status(err.status).json({ error: err.message });
      }
      logServerError('billing.retry_payment_receipt_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to retry payment receipt' });
    }
  };
}

billingRouter.post('/payments/:id/receipt/retry', requireAuth, requireRole('OWNER', 'MANAGER'), createRetryPaymentReceiptHandler());

export function createGetInvoiceReceiptPdfHandler(deps: { database?: typeof db } = {}) {
  const database = deps.database ?? db;
  return async (req: AuthRequest, res: Response) => {
  try {
    const user = req.user!;
    const invoiceId = Number(req.params.id);
    if (!Number.isSafeInteger(invoiceId) || invoiceId < 1) {
      return res.status(400).json({ error: 'Invalid invoice ID' });
    }

    const [invoice] = await database
      .select()
      .from(schema.invoices)
      .where(and(eq(schema.invoices.id, invoiceId), eq(schema.invoices.organizationId, user.organizationId)))
      .limit(1);

    if (!invoice) {
      return res.status(404).json({ error: 'Invoice not found' });
    }
    if (!canAccessProperty(user, invoice.propertyId)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const [orgRows, propRows, tenantRows, invPayments] = await Promise.all([
      database.select().from(schema.organizations).where(eq(schema.organizations.id, user.organizationId)).limit(1),
      database.select().from(schema.properties).where(and(
        eq(schema.properties.id, invoice.propertyId),
        eq(schema.properties.organizationId, user.organizationId)
      )).limit(1),
      database.select().from(schema.tenants).where(and(
        eq(schema.tenants.id, invoice.tenantId),
        eq(schema.tenants.organizationId, user.organizationId)
      )).limit(1),
      database
        .select()
        .from(schema.payments)
        .where(and(
          eq(schema.payments.invoiceId, invoice.id),
          eq(schema.payments.organizationId, user.organizationId),
          eq(schema.payments.approvalStatus, 'APPROVED')
        )),
    ]);

    const org = orgRows[0];
    const prop = propRows[0];
    const tenant = tenantRows[0];
    const isHistoricalOnly =
      (tenant && isHistoricalTenantRecord(tenant)) ||
      (invPayments.length > 0 && invPayments.every((payment) => payment.source === 'HISTORICAL_IMPORT'));
    if (isHistoricalOnly) {
      return res.status(409).json({
        error: 'Official rent receipts are not issued for imported historical logbook records.',
      });
    }

    const todayStr = getIstTodayYmd();
    const reconciled = reconcileInvoiceWithPayments(invoice, invPayments, todayStr);
    if (!canDownloadInvoiceReceipt({ paidAmount: reconciled.paidAmount, approvedCount: reconciled.approvedCount })) {
      return res.status(400).json({
        error: 'Receipt cannot be generated for an unpaid invoice. Record a payment first.',
      });
    }

    let roomBedLabel = 'Bed not recorded';
    if (tenant?.bedId) {
      const [bed] = await database.select().from(schema.beds).where(eq(schema.beds.id, tenant.bedId)).limit(1);
      if (bed) roomBedLabel = bed.bedLabel;
    }

    const latestSigned = [...invPayments]
      .reverse()
      .find((p) => Boolean(p.studentSignatureUrl));
    const signatureImage =
      latestSigned?.studentSignatureUrl && !deps.database
        ? await loadSignatureImageBytesForReceipt(
            database,
            user.organizationId,
            latestSigned.studentSignatureUrl
          )
        : null;
    const latestConfirmed = [...invPayments]
      .reverse()
      .find((p) => p.studentConfirmationStatus === 'CONFIRMED' || p.studentConfirmationStatus === 'AUTO_CONFIRMED');
    const latestDisputed = invPayments.some((p) => p.studentConfirmationStatus === 'DISPUTED');
    const verificationSummaryLine = latestDisputed
      ? 'Verified by Owner • Mismatch flagged by Student (under review)'
      : latestConfirmed
        ? `Verified by Owner • ${
            formatStudentConfirmationLabel(
              latestConfirmed.studentConfirmationStatus,
              latestConfirmed.studentConfirmationMethod
            ).label
          }${latestConfirmed.studentConfirmedAt ? ` (${formatDateIN(latestConfirmed.studentConfirmedAt)})` : ''}`
        : 'Verified by Owner • Pending Student Confirmation';

    const baseAppUrl = (process.env.APP_URL || '').replace(/\/$/, '');
    const pdfBytes = await generateReceiptPdfBytes({
      organizationName: org?.name || 'PGMantra Residence',
      organizationAddress: org?.address || '',
      organizationPhone: org?.phone || '',
      gstin: org?.gstin || undefined,
      gstRatePct: org?.gstRatePct ?? 0,
      upiId: org?.upiId || 'pgmantra@okicici',
      propertyName: prop?.name || 'PG Residence',
      propertyAddress: prop?.address || '',
      invoiceNumber: invoice.invoiceNumber,
      periodLabel: formatMonthYear(invoice.periodMonth, invoice.periodYear),
      issuedDate: formatDateIN(invoice.createdAt),
      dueDate: formatDateIN(invoice.dueDate),
      status: reconciled.status,
      tenantName: tenant?.name || 'Resident',
      tenantPhone: tenant?.phone || '',
      roomBedLabel,
      items: invoice.items,
      totalAmount: invoice.amount,
      paidAmount: reconciled.paidAmount,
      payments: invPayments.map((p) => ({
        paidAt: formatDateIN(p.paidAt),
        method: p.method,
        reference: p.reference,
        amount: p.amount,
        confirmationStamp: formatStudentConfirmationLabel(
          p.studentConfirmationStatus,
          p.studentConfirmationMethod
        ).label,
      })),
      signatureImage,
      verificationSummaryLine,
      verificationUrl: baseAppUrl ? `${baseAppUrl}/tenant` : undefined,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Receipt-${invoice.invoiceNumber}.pdf"`);
    return res.send(Buffer.from(pdfBytes));
  } catch (err) {
    logServerError('billing.receipt_pdf_failed', err, {
      req,
      res,
      actorId: req.user?.id,
      organizationId: req.user?.organizationId,
    });
    return res.status(500).json({ error: 'Failed to generate PDF receipt' });
  }
  };
}

billingRouter.get('/invoices/:id/receipt.pdf', requireAuth, requireRole('OWNER', 'MANAGER'), createGetInvoiceReceiptPdfHandler());

export function createRecordTenantFifoPaymentHandler(deps: BillingPaymentMutationDeps = {}) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;
  const enqueueOutbox = deps.enqueueOutbox ?? enqueueOutboxNotificationSafe;
  const processOutboxFn = deps.processOutbox ?? processNotificationOutbox;

  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const tenantId = Number(req.params.tenantId);
      if (!Number.isInteger(tenantId) || tenantId <= 0) {
        return res.status(400).json({ error: 'Invalid resident ID' });
      }

      const parsed = recordTenantFifoPaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid payment payload' });
      }

      const d = parsed.data;
      const todayStr = getIstTodayYmd();
      let screenshotFileId: number | null = null;
      if (d.screenshotUrl && isUploadedFileReference(d.screenshotUrl)) {
        screenshotFileId = parseUploadedFileId(d.screenshotUrl);
        if (screenshotFileId === null) {
          return res.status(400).json({ error: 'Invalid payment proof file URL' });
        }
      }
      const confirmToken = createPaymentConfirmationToken();
      const confirmUrl = buildReceiptConfirmationUrl(confirmToken.rawToken);

      const result = await database.transaction(async (tx) => {
        let attachedScreenshotSha256: string | null = null;
        if (screenshotFileId !== null) {
          const [screenshotFile] = await tx
            .select()
            .from(schema.uploadedFiles)
            .where(eq(schema.uploadedFiles.id, screenshotFileId))
            .for('update')
            .limit(1);
          if (!screenshotFile || !canAttachUploadedFileReference(user, screenshotFile)) {
            throw new BillingHttpError(403, 'You can only attach your own ready uploaded payment proof.');
          }
          attachedScreenshotSha256 = normalizePaymentScreenshotSha256(
            (screenshotFile as { contentSha256?: string | null }).contentSha256
          );
        }
        const [dupByKey] = await tx
          .select()
          .from(schema.payments)
          .where(
            and(
              eq(schema.payments.organizationId, user.organizationId),
              eq(schema.payments.idempotencyKey, d.idempotencyKey)
            )
          )
          .limit(1);
        if (dupByKey) {
          throw new BillingHttpError(
            409,
            'Duplicate payment submission prevented. This payment was already recorded.',
            'DUPLICATE_PAYMENT_KEY',
            {
              entityType: 'PAYMENT',
              id: dupByKey.id,
              label: `Payment #${dupByKey.id} (₹${dupByKey.amount})`,
              viewUrl: '/dashboard/billing',
            }
          );
        }

        const normRef = d.method !== 'CASH' ? canonicalizeUtrReference(d.reference) || normalizePaymentReference(d.reference) : '';
        if (normRef) {
          await acquireAdvisoryLockIfSupported(tx, `payref:${user.organizationId}`, normRef);
        }

        const [tenant] = await tx
          .select()
          .from(schema.tenants)
          .where(and(eq(schema.tenants.id, tenantId), eq(schema.tenants.organizationId, user.organizationId)))
          .limit(1);
        if (!tenant) {
          throw new BillingHttpError(404, 'Resident not found');
        }
        if (!canAccessProperty(user, tenant.propertyId)) {
          throw new BillingHttpError(403, 'Access denied');
        }
        if (tenant.recordSource === 'HISTORICAL_IMPORT') {
          throw new BillingHttpError(409, 'Live billing payments cannot be recorded against archived logbook imports.');
        }

        const screenshotSha256 =
          attachedScreenshotSha256 ??
          (d.screenshotUrl ? await resolveUploadedScreenshotSha256(tx, user.organizationId, d.screenshotUrl) : null);
        const conflict = await findOrgPaymentConflict(tx, {
          organizationId: user.organizationId,
          method: d.method,
          reference: d.reference,
          screenshotUrl: d.screenshotUrl || null,
          screenshotSha256,
          approvalStatuses: ['PENDING_APPROVAL', 'APPROVED'],
        });
        if (conflict?.conflict === 'reference') {
          throw new BillingHttpError(
            409,
            'This payment reference / UTR is already used by an active payment in your organization.',
            'DUPLICATE_PAYMENT_REFERENCE'
          );
        }
        if (conflict?.conflict === 'screenshot') {
          throw new BillingHttpError(
            409,
            'This payment proof image is already used by another active payment.',
            'DUPLICATE_PAYMENT_SCREENSHOT'
          );
        }

        const tenantInvoices = await tx
          .select()
          .from(schema.invoices)
          .where(
            and(
              eq(schema.invoices.organizationId, user.organizationId),
              eq(schema.invoices.tenantId, tenant.id)
            )
          )
          .for('update');

        if (tenantInvoices.length === 0) {
          throw new BillingHttpError(400, 'This resident has no unpaid invoices.');
        }

        const invIds = tenantInvoices.map((i) => i.id);
        const existingPayments = await tx
          .select()
          .from(schema.payments)
          .where(
            and(
              eq(schema.payments.organizationId, user.organizationId),
              inArray(schema.payments.invoiceId, invIds)
            )
          );

        const paymentsByInv = new Map<number, typeof existingPayments>();
        for (const p of existingPayments) {
          const list = paymentsByInv.get(p.invoiceId) ?? [];
          list.push(p);
          paymentsByInv.set(p.invoiceId, list);
        }

        const reconciledInvoices = tenantInvoices
          .map((inv) => {
            const invPayments = paymentsByInv.get(inv.id) ?? [];
            const reconciled = reconcileInvoiceWithPayments(inv, invPayments, todayStr);
            return {
              invoice: inv,
              paidAmount: reconciled.paidAmount,
              balanceDue: reconciled.balanceDue,
            };
          })
          .filter((row) => row.balanceDue > 0);

        if (reconciledInvoices.length === 0) {
          throw new BillingHttpError(400, 'All invoices for this resident are already paid in full.');
        }

        let allocations: Array<{
          invoiceId: number;
          periodYear: number;
          periodMonth: number;
          source: string;
          previousPaid: number;
          balanceBefore: number;
          amountAllocated: number;
          remainingAfter: number;
        }>;

        if (d.invoiceId) {
          const target = reconciledInvoices.find((row) => row.invoice.id === d.invoiceId);
          if (!target) {
            throw new BillingHttpError(400, 'Selected invoice is not unpaid or does not belong to this resident.');
          }
          if (d.amount > target.balanceDue) {
            throw new BillingHttpError(
              400,
              `Payment amount exceeds remaining balance of ₹${target.balanceDue.toLocaleString('en-IN')} on ${target.invoice.invoiceNumber}.`
            );
          }
          allocations = [
            {
              invoiceId: target.invoice.id,
              periodYear: target.invoice.periodYear,
              periodMonth: target.invoice.periodMonth,
              source: target.invoice.source,
              previousPaid: target.paidAmount,
              balanceBefore: target.balanceDue,
              amountAllocated: d.amount,
              remainingAfter: target.balanceDue - d.amount,
            },
          ];
        } else {
          const totalOpenBalance = reconciledInvoices.reduce((s, r) => s + r.balanceDue, 0);
          if (d.amount > totalOpenBalance) {
            throw new BillingHttpError(
              400,
              `Payment amount exceeds total pending balance of ₹${totalOpenBalance.toLocaleString('en-IN')}.`
            );
          }
          const plan = planFifoPaymentAllocations(
            reconciledInvoices.map((r) => ({
              id: r.invoice.id,
              invoiceNumber: r.invoice.invoiceNumber,
              periodYear: r.invoice.periodYear,
              periodMonth: r.invoice.periodMonth,
              balanceDue: r.balanceDue,
            })),
            d.amount
          );
          const recMap = new Map(reconciledInvoices.map((r) => [r.invoice.id, r]));
          allocations = plan.allocations.map((line) => {
            const rec = recMap.get(line.invoiceId)!;
            return {
              invoiceId: line.invoiceId,
              periodYear: rec.invoice.periodYear,
              periodMonth: rec.invoice.periodMonth,
              source: rec.invoice.source,
              previousPaid: rec.paidAmount,
              balanceBefore: line.previousBalance,
              amountAllocated: line.appliedAmount,
              remainingAfter: line.remainingAfter,
            };
          });
        }

        const invMap = new Map(reconciledInvoices.map((r) => [r.invoice.id, r.invoice]));
        const createdPayments: (typeof schema.payments.$inferSelect)[] = [];
        const updatedInvoices: (typeof schema.invoices.$inferSelect)[] = [];

        for (let idx = 0; idx < allocations.length; idx++) {
          const alloc = allocations[idx]!;
          const invoice = invMap.get(alloc.invoiceId)!;
          const rowIdempotencyKey = idx === 0 ? d.idempotencyKey : `${d.idempotencyKey}:${invoice.id}`;

          const [payment] = await tx
            .insert(schema.payments)
            .values({
              organizationId: user.organizationId,
              invoiceId: invoice.id,
              tenantId: tenant.id,
              amount: alloc.amountAllocated,
              method: d.method,
              reference: d.reference,
              screenshotUrl: d.screenshotUrl || null,
              screenshotSha256: idx === 0 ? screenshotSha256 || null : null,
              approvalStatus: 'APPROVED',
              studentConfirmationStatus: 'PENDING',
              confirmationTokenHash: idx === 0 ? confirmToken.tokenHash : null,
              confirmationTokenExpiresAt: idx === 0 ? confirmToken.expiresAt : null,
              paidAt: d.paidAt,
              recordedByUserId: user.id,
              idempotencyKey: rowIdempotencyKey,
              notes: d.notes || null,
            })
            .returning();

          const newPaid = alloc.previousPaid + alloc.amountAllocated;
          const nextStatus = deriveInvoiceStatus({
            amount: invoice.amount,
            paidAmount: newPaid,
            dueDate: invoice.dueDate,
            asOfDate: todayStr,
          });

          const [updatedInvoice] = await tx
            .update(schema.invoices)
            .set({ paidAmount: newPaid, status: nextStatus, updatedAt: new Date() })
            .where(eq(schema.invoices.id, invoice.id))
            .returning();

          await auditWriter(tx, {
            organizationId: user.organizationId,
            propertyId: updatedInvoice.propertyId,
            actorUserId: user.id,
            actorName: user.name,
            actorRole: user.role,
            action: 'PAYMENT_RECORDED',
            module: 'PAYMENT',
            eventCategory: 'FINANCIAL',
            entityType: 'PAYMENT',
            entityId: payment.id,
            idempotencyKey: `billing-pay:${payment.id}`,
            metadata: {
              propertyId: updatedInvoice.propertyId,
              invoiceId: updatedInvoice.id,
              amount: alloc.amountAllocated,
              method: d.method,
              fifoAllocated: !d.invoiceId,
              totalSubmittedAmount: d.amount,
              isPartialPayment: newPaid < updatedInvoice.amount,
              remainingBalance: Math.max(0, updatedInvoice.amount - newPaid),
            },
          });

          createdPayments.push(payment);
          updatedInvoices.push(updatedInvoice);
        }

        const totalRemainingAfter =
          reconciledInvoices.reduce((s, r) => s + r.balanceDue, 0) - d.amount;

        return {
          tenant,
          payments: createdPayments,
          updatedInvoices,
          allocations,
          totalRemainingAfter: Math.max(0, totalRemainingAfter),
        };
      });

      const primaryPayment = result.payments[0]!;
      const primaryInvoice = result.updatedInvoices[0]!;
      const primaryAlloc = result.allocations[0]!;
      const summary = buildPaymentReceiptBreakdown({
        paymentId: primaryPayment.id,
        invoiceAmount: primaryInvoice.amount,
        previouslyPaid: primaryAlloc.previousPaid,
        amountReceived: d.amount,
        paidDate: primaryPayment.paidAt || todayStr,
        paymentMethod: primaryPayment.method,
        tenantName: result.tenant.name,
        invoiceNumber:
          result.updatedInvoices.length > 1
            ? result.updatedInvoices.map((inv) => inv.invoiceNumber).join(', ')
            : primaryInvoice.invoiceNumber,
      });

      let whatsappReceipt: WhatsappReceiptStatusSummary = {
        enabled: d.sendWhatsappReceipt,
        status: d.sendWhatsappReceipt ? 'PENDING' : 'NOT_SENT',
        receiptNumber: summary.receiptNumber,
        outboxId: null,
        reason: d.sendWhatsappReceipt ? null : 'WhatsApp receipt sending was unchecked during payment confirmation.',
        canRetry: false,
      };

      const shouldRunPostCommitOutbox = !deps.database || Boolean(deps.enqueueOutbox || deps.receiptContextLoader);
      if (shouldRunPostCommitOutbox && result.tenant) {
        const hasPhone = Boolean(result.tenant.phone && result.tenant.phone.trim());
        const hasConsent = Boolean(result.tenant.whatsappNotificationConsent);
        const isOptedOut = Boolean(result.tenant.whatsappNotificationOptOutAt);
        const notificationContent = buildPaymentReceiptNotificationContent(summary);

        if (result.tenant.userId) {
          await enqueueOutbox({
            organizationId: user.organizationId,
            propertyId: result.tenant.propertyId,
            tenantId: result.tenant.id,
            userId: result.tenant.userId,
            invoiceId: primaryInvoice.id,
            channel: 'IN_APP',
            notificationType: 'PAYMENT_RECEIPT',
            idempotencyKey: paymentReceiptOutboxKey(primaryPayment.id, 'in_app'),
            payloadJson: {
              subject: notificationContent.subject,
              body: `${notificationContent.body} Confirm or report a mismatch: ${confirmUrl}`,
              receiptNumber: summary.receiptNumber,
              amountPaid: d.amount,
              totalRent: summary.totalRent,
              previouslyPaid: summary.previouslyPaid,
              remainingBalance: result.totalRemainingAfter,
              paidDate: summary.paidDate,
              paymentId: primaryPayment.id,
              confirmUrl,
            },
          });
        }

        if (d.sendWhatsappReceipt && hasPhone && hasConsent && !isOptedOut) {
          const [pRow] = await db
            .select({ name: schema.properties.name })
            .from(schema.properties)
            .where(eq(schema.properties.id, result.tenant.propertyId))
            .limit(1);
          const waIdempotencyKey = paymentReceiptOutboxKey(primaryPayment.id, 'wa');
          const outboxId = await enqueueOutbox({
            organizationId: user.organizationId,
            propertyId: result.tenant.propertyId,
            tenantId: result.tenant.id,
            userId: result.tenant.userId,
            invoiceId: primaryInvoice.id,
            channel: 'WHATSAPP',
            notificationType: 'PAYMENT_RECEIPT',
            idempotencyKey: waIdempotencyKey,
            payloadJson: {
              recipient: result.tenant.phone,
              tenantName: result.tenant.name,
              propertyName: pRow?.name ?? null,
              invoiceNumber: summary.invoiceNumber,
              receiptNumber: summary.receiptNumber,
              amountPaid: d.amount,
              totalRent: summary.totalRent,
              previouslyPaid: summary.previouslyPaid,
              remainingBalance: result.totalRemainingAfter,
              paidDate: summary.paidDate,
              paymentMethod: primaryPayment.method,
              periodLabel: formatMonthYear(primaryInvoice.periodMonth, primaryInvoice.periodYear),
              confirmationToken: confirmToken.rawToken,
              confirmUrl,
            },
          });
          if (outboxId !== null) {
            try {
              await processOutboxFn(undefined, new Date(), 5);
            } catch {
              // ignore immediate dispatch errors; outbox retries automatically
            }
            whatsappReceipt = {
              enabled: true,
              status: 'PENDING',
              receiptNumber: summary.receiptNumber,
              outboxId,
              reason: null,
              canRetry: false,
            };
          }
        } else if (d.sendWhatsappReceipt) {
          whatsappReceipt = {
            enabled: true,
            status: 'SKIPPED',
            receiptNumber: summary.receiptNumber,
            outboxId: null,
            reason: !hasPhone
              ? 'Tenant phone number is missing.'
              : isOptedOut
                ? 'Tenant opted out of WhatsApp notifications.'
                : 'Tenant has not given WhatsApp notification consent.',
            canRetry: false,
          };
        }
      }

      return res.status(201).json({
        payment: primaryPayment,
        payments: result.payments,
        updatedInvoices: result.updatedInvoices,
        allocations: result.allocations,
        totalRemainingAfter: result.totalRemainingAfter,
        summary,
        whatsappReceipt,
        confirmUrl,
      });
    } catch (err: any) {
      if (err instanceof BillingHttpError) {
        return res.status(err.status).json(
          buildConflictPayload({
            error: err.message,
            code: err.code || 'BILLING_CONFLICT',
            conflictRecord: err.conflictRecord,
          })
        );
      }
      if (isPgUniqueViolation(err)) {
        return res.status(409).json(
          buildConflictPayload({
            error: 'Duplicate payment submission prevented.',
            code: 'DUPLICATE_PAYMENT_KEY',
          })
        );
      }
      logServerError('billing.record_tenant_fifo_payment_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to record resident payment' });
    }
  };
}

billingRouter.post(
  '/tenants/:tenantId/payments',
  requireAuth,
  requireRole('OWNER', 'MANAGER'),
  createRecordTenantFifoPaymentHandler()
);

export function createPastDueArrearHandler(deps: { database?: typeof db; auditWriter?: typeof recordAuditTx } = {}) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;

  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const tenantId = Number(req.params.tenantId);
      if (!Number.isInteger(tenantId) || tenantId <= 0) {
        return res.status(400).json({ error: 'Invalid resident ID' });
      }

      const parsed = createPastDueArrearSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid past due payload' });
      }

      const d = parsed.data;
      const todayStr = getIstTodayYmd();
      const currentYm = todayStr.slice(0, 7);
      if (compareYearMonth(d.periodMonth, currentYm) >= 0) {
        return res.status(400).json({
          error: 'Past due arrears can only be added for months before the current month.',
        });
      }

      const created = await database.transaction(async (tx) => {
        const [tenant] = await tx
          .select()
          .from(schema.tenants)
          .where(and(eq(schema.tenants.id, tenantId), eq(schema.tenants.organizationId, user.organizationId)))
          .limit(1);
        if (!tenant) {
          throw new BillingHttpError(404, 'Resident not found');
        }
        if (!canAccessProperty(user, tenant.propertyId)) {
          throw new BillingHttpError(403, 'Access denied');
        }
        if (tenant.recordSource === 'HISTORICAL_IMPORT') {
          throw new BillingHttpError(409, 'Cannot add past dues to archived logbook imports.');
        }

        const joiningYm = String(tenant.joinDate || todayStr).slice(0, 7);
        if (compareYearMonth(d.periodMonth, joiningYm) < 0) {
          throw new BillingHttpError(
            400,
            `Past due month (${d.periodMonth}) cannot be before resident joining month (${joiningYm}).`
          );
        }

        const parsedYm = parseYearMonth(d.periodMonth);
        if (!parsedYm) {
          throw new BillingHttpError(400, 'Invalid month format. Expected YYYY-MM.');
        }

        const [existingInv] = await tx
          .select()
          .from(schema.invoices)
          .where(
            and(
              eq(schema.invoices.organizationId, user.organizationId),
              eq(schema.invoices.tenantId, tenant.id),
              eq(schema.invoices.periodYear, parsedYm.year),
              eq(schema.invoices.periodMonth, parsedYm.month)
            )
          )
          .limit(1);

        if (existingInv && (existingInv.source === 'NORMAL' || existingInv.source === 'HISTORICAL_ARREAR')) {
          throw new BillingHttpError(
            409,
            `An invoice already exists for ${formatMonthYear(parsedYm.month, parsedYm.year)} (${existingInv.invoiceNumber}). Edit or collect on that invoice instead.`,
            'DUPLICATE_PAST_DUE_MONTH',
            {
              entityType: 'INVOICE',
              id: existingInv.id,
              label: existingInv.invoiceNumber,
              viewUrl: `/dashboard/tenants/${tenant.id}`,
            }
          );
        }

        const [prop] = await tx
          .select()
          .from(schema.properties)
          .where(eq(schema.properties.id, tenant.propertyId))
          .limit(1);

        const invoiceNumber = await allocateNextFyInvoiceNumber(
          user.organizationId,
          parsedYm.year,
          parsedYm.month,
          tx
        );
        const dueDate = getMonthDueDateYmd(parsedYm.year, parsedYm.month, prop?.billingDay ?? 5);
        const daysInMonth = new Date(Date.UTC(parsedYm.year, parsedYm.month, 0)).getUTCDate();
        const periodStart = `${d.periodMonth}-01`;
        const periodEnd = `${d.periodMonth}-${String(daysInMonth).padStart(2, '0')}`;
        const label = formatMonthYear(parsedYm.month, parsedYm.year);

        const [invoice] = await tx
          .insert(schema.invoices)
          .values({
            organizationId: user.organizationId,
            propertyId: tenant.propertyId,
            tenantId: tenant.id,
            invoiceNumber,
            periodMonth: parsedYm.month,
            periodYear: parsedYm.year,
            periodStart,
            periodEnd,
            amount: d.dueAmount,
            originalRentAmount: d.originalRentAmount ?? null,
            paidAmount: 0,
            dueDate,
            status: 'OVERDUE',
            source: 'HISTORICAL_ARREAR',
            isHistoricalImport: true,
            items: [{ label: `Past Due Arrears (${label})`, type: 'RENT', amount: d.dueAmount }],
            notes: d.note?.trim() || 'Post-admission historical arrear',
          })
          .returning();

        await auditWriter(tx, {
          organizationId: user.organizationId,
          propertyId: tenant.propertyId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'PAST_DUE_ADDED',
          module: 'RENT',
          eventCategory: 'FINANCIAL',
          entityType: 'INVOICE',
          entityId: invoice.id,
          idempotencyKey: `past-due-add:${invoice.id}`,
          metadata: {
            tenantId: tenant.id,
            periodMonth: d.periodMonth,
            dueAmount: d.dueAmount,
            originalRentAmount: d.originalRentAmount ?? null,
          },
        });

        return invoice;
      });

      return res.status(201).json({ invoice: created });
    } catch (err: any) {
      if (err instanceof BillingHttpError) {
        return res.status(err.status).json(
          buildConflictPayload({
            error: err.message,
            code: err.code || 'BILLING_CONFLICT',
            conflictRecord: err.conflictRecord,
          })
        );
      }
      if (isPgUniqueViolation(err)) {
        return res.status(409).json(
          buildConflictPayload({
            error: 'An invoice for this month already exists for the resident.',
            code: 'DUPLICATE_PAST_DUE_MONTH',
          })
        );
      }
      logServerError('billing.create_past_due_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to add past due arrear' });
    }
  };
}

billingRouter.post(
  '/tenants/:tenantId/past-dues',
  requireAuth,
  requireRole('OWNER', 'MANAGER'),
  createPastDueArrearHandler()
);

export function createUpdatePastDueArrearHandler(deps: { database?: typeof db; auditWriter?: typeof recordAuditTx } = {}) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;

  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const invoiceId = Number(req.params.invoiceId);
      if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
        return res.status(400).json({ error: 'Invalid invoice ID' });
      }

      const parsed = updatePastDueArrearSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update payload' });
      }

      const d = parsed.data;
      const updated = await database.transaction(async (tx) => {
        const [invoice] = await tx
          .select()
          .from(schema.invoices)
          .where(and(eq(schema.invoices.id, invoiceId), eq(schema.invoices.organizationId, user.organizationId)))
          .for('update')
          .limit(1);

        if (!invoice) {
          throw new BillingHttpError(404, 'Invoice not found');
        }
        if (!canAccessProperty(user, invoice.propertyId)) {
          throw new BillingHttpError(403, 'Access denied');
        }
        const invYm = `${invoice.periodYear}-${String(invoice.periodMonth).padStart(2, '0')}`;
        const isEditablePastArrear =
          invoice.source === 'HISTORICAL_ARREAR' ||
          invoice.source === 'OPENING_BALANCE' ||
          (invoice.isHistoricalImport && invYm < getIstTodayYmd().slice(0, 7));
        if (!isEditablePastArrear) {
          throw new BillingHttpError(400, 'Only historical past-due arrears can be edited here.');
        }

        const existingPayments = await tx
          .select()
          .from(schema.payments)
          .where(
            and(
              eq(schema.payments.organizationId, user.organizationId),
              eq(schema.payments.invoiceId, invoice.id)
            )
          );
        const approvedPaid = computeApprovedPaidAmount(existingPayments);
        if (approvedPaid > 0 || invoice.paidAmount > 0) {
          throw new BillingHttpError(
            409,
            'Cannot edit a past-due arrear after payments have been recorded against it.'
          );
        }

        const label = formatMonthYear(invoice.periodMonth, invoice.periodYear);
        const [nextInv] = await tx
          .update(schema.invoices)
          .set({
            amount: d.dueAmount,
            originalRentAmount:
              d.originalRentAmount !== undefined ? d.originalRentAmount : invoice.originalRentAmount,
            items: [{ label: `Past Due Arrears (${label})`, type: 'RENT', amount: d.dueAmount }],
            notes: d.note !== undefined ? d.note?.trim() || null : invoice.notes,
            updatedAt: new Date(),
          })
          .where(eq(schema.invoices.id, invoice.id))
          .returning();

        await auditWriter(tx, {
          organizationId: user.organizationId,
          propertyId: invoice.propertyId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'PAST_DUE_UPDATED',
          module: 'RENT',
          eventCategory: 'FINANCIAL',
          entityType: 'INVOICE',
          entityId: invoice.id,
          metadata: {
            previousAmount: invoice.amount,
            nextAmount: d.dueAmount,
          },
        });

        return nextInv;
      });

      return res.json({ invoice: updated });
    } catch (err: any) {
      if (err instanceof BillingHttpError) {
        return res.status(err.status).json(
          buildConflictPayload({
            error: err.message,
            code: err.code || 'BILLING_CONFLICT',
            conflictRecord: err.conflictRecord,
          })
        );
      }
      logServerError('billing.update_past_due_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to update past due arrear' });
    }
  };
}

billingRouter.patch(
  '/past-dues/:invoiceId',
  requireAuth,
  requireRole('OWNER', 'MANAGER'),
  createUpdatePastDueArrearHandler()
);

export function createDeletePastDueArrearHandler(deps: { database?: typeof db; auditWriter?: typeof recordAuditTx } = {}) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;

  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const invoiceId = Number(req.params.invoiceId);
      if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
        return res.status(400).json({ error: 'Invalid invoice ID' });
      }

      await database.transaction(async (tx) => {
        const [invoice] = await tx
          .select()
          .from(schema.invoices)
          .where(and(eq(schema.invoices.id, invoiceId), eq(schema.invoices.organizationId, user.organizationId)))
          .for('update')
          .limit(1);

        if (!invoice) {
          throw new BillingHttpError(404, 'Invoice not found');
        }
        if (!canAccessProperty(user, invoice.propertyId)) {
          throw new BillingHttpError(403, 'Access denied');
        }
        const invYm = `${invoice.periodYear}-${String(invoice.periodMonth).padStart(2, '0')}`;
        const isRemovablePastArrear =
          invoice.source === 'HISTORICAL_ARREAR' ||
          invoice.source === 'OPENING_BALANCE' ||
          (invoice.isHistoricalImport && invYm < getIstTodayYmd().slice(0, 7));
        if (!isRemovablePastArrear) {
          throw new BillingHttpError(400, 'Only historical past-due arrears can be removed here.');
        }

        const existingPayments = await tx
          .select()
          .from(schema.payments)
          .where(
            and(
              eq(schema.payments.organizationId, user.organizationId),
              eq(schema.payments.invoiceId, invoice.id)
            )
          );
        if (existingPayments.length > 0 || invoice.paidAmount > 0) {
          throw new BillingHttpError(
            409,
            'Cannot remove a past-due arrear that already has payment history.'
          );
        }

        await tx.delete(schema.invoices).where(eq(schema.invoices.id, invoice.id));

        await auditWriter(tx, {
          organizationId: user.organizationId,
          propertyId: invoice.propertyId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'PAST_DUE_REMOVED',
          module: 'RENT',
          eventCategory: 'FINANCIAL',
          entityType: 'INVOICE',
          entityId: invoice.id,
          metadata: {
            tenantId: invoice.tenantId,
            invoiceNumber: invoice.invoiceNumber,
            amount: invoice.amount,
          },
        });
      });

      return res.json({ ok: true });
    } catch (err: any) {
      if (err instanceof BillingHttpError) {
        return res.status(err.status).json(
          buildConflictPayload({
            error: err.message,
            code: err.code || 'BILLING_CONFLICT',
            conflictRecord: err.conflictRecord,
          })
        );
      }
      logServerError('billing.delete_past_due_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to remove past due arrear' });
    }
  };
}

billingRouter.delete(
  '/past-dues/:invoiceId',
  requireAuth,
  requireRole('OWNER', 'MANAGER'),
  createDeletePastDueArrearHandler()
);
