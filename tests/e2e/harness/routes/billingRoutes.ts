import '../../helpers/safeEnv.ts';
import { Buffer } from 'node:buffer';
import { Router, type Response } from 'express';
import { z } from 'zod';
import {
  addDaysYmd,
  calculateGstBreakdown,
  calculateProRataRent,
  canDownloadInvoiceReceipt,
  computeApprovedPaidAmount,
  computeLateFee,
  deriveInvoiceStatus,
  formatFyInvoiceNumber,
  getDaysInMonth,
  reconcileInvoiceWithPayments,
} from '../../../../src/lib/billing.ts';
import { formatDateIN, formatMonthYear } from '../../../../src/lib/format.ts';
import { generateReceiptPdfBytes } from '../../../../src/lib/pdfReceipt.ts';
import {
  generateInvoicesSchema,
  recordPaymentSchema,
  reversePaymentSchema,
} from '../../../../src/lib/validation.ts';
import {
  canAccessProperty,
  getAllowedPropertyIds,
  type AuthRequest,
} from '../../../../src/middleware/auth.ts';
import {
  getTenantsWithExistingBillingCoverage,
  requiresPastBillingPeriodConfirmation,
} from '../../../../src/server/billingEnginePolicy.ts';
import { isLogbookAutomationActive } from '../../../../src/server/logbookSetupPolicy.ts';
import { hasConsistentPaymentRelations, resolvePropertyFilter } from '../../../../src/server/routes/authorization.ts';
import { gatewayPaiseToRentRupees, rentRupeesToGatewayPaise } from '../currency.ts';
import type { HarnessContext } from '../context.ts';
import type { InvoiceLineItem, OrganizationRecord } from '../types.ts';

const gatewayCreateOrderSchema = z.object({
  invoiceId: z.coerce.number().int().positive(),
});

const gatewayVerifySchema = z.object({
  razorpay_order_id: z.string().trim().min(1),
  razorpay_payment_id: z.string().trim().min(1),
  razorpay_signature: z.string().trim().min(1),
});

export function createBillingRouters(ctx: HarnessContext) {
  const billingRouter = Router();
  const gatewayRouter = Router();

  function runBillingCycleForOrg(params: {
    org: OrganizationRecord;
    targetPropertyIds?: number[];
    year: number;
    month: number;
    asOfDate: string;
    applyLateFees: boolean;
    respectBillingDay: boolean;
  }): { createdCount: number; updatedOverdueCount: number } {
    const { org, year, month, asOfDate, applyLateFees, respectBillingDay } = params;
    const now = ctx.clock.now();

    const activeProps = ctx.store.properties.filter(
      (p) =>
        p.organizationId === org.id &&
        p.deletedAt === null &&
        isLogbookAutomationActive(p) &&
        (!params.targetPropertyIds || params.targetPropertyIds.includes(p.id))
    );
    if (activeProps.length === 0) {
      return { createdCount: 0, updatedOverdueCount: 0 };
    }
    const activePropMap = new Map(activeProps.map((p) => [p.id, p]));
    const activePropIds = new Set(activeProps.map((p) => p.id));

    const activeTenants = ctx.store.tenants.filter(
      (t) =>
        t.organizationId === org.id &&
        activePropIds.has(t.propertyId) &&
        t.deletedAt === null &&
        (t.status === 'ACTIVE' || t.status === 'NOTICE')
    );

    const existingInvoices = ctx.store.invoices.filter((i) => i.organizationId === org.id);
    const coveredTenants = getTenantsWithExistingBillingCoverage(existingInvoices, year, month);
    const currentDay = Number(asOfDate.slice(8, 10));

    let createdCount = 0;
    for (const tenant of activeTenants) {
      if (coveredTenants.has(tenant.id)) continue;
      const prop = activePropMap.get(tenant.propertyId);
      if (!prop) continue;

      const billingDay = prop.billingDay || org.billingDayDefault || 1;
      if (respectBillingDay && currentDay < billingDay) continue;

      const calc = calculateProRataRent({
        monthlyRent: tenant.monthlyRent,
        year,
        month,
        joinDate: tenant.joinDate,
        leaveDate: tenant.leaveDate,
      });
      if (calc.amount <= 0) continue;

      const gst = calculateGstBreakdown(calc.amount, org.gstRatePct);
      const items: InvoiceLineItem[] = [
        {
          label: calc.isProRata
            ? `Pro-rata Rent (${calc.billableDays}/${calc.totalDaysInMonth} days)`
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

      const daysInMonth = getDaysInMonth(year, month);
      const safeDueDay = Math.min(daysInMonth, billingDay + org.dueDaysAfterInvoice);
      const dueDate = `${year}-${String(month).padStart(2, '0')}-${String(safeDueDay).padStart(2, '0')}`;
      const seq = org.invoiceSeq++;
      const invoiceNumber = formatFyInvoiceNumber(org.slug.slice(0, 3) || 'PGD', year, month, seq);

      const invoice = ctx.store.insertInvoice({
        organizationId: org.id,
        propertyId: prop.id,
        tenantId: tenant.id,
        invoiceNumber,
        periodMonth: month,
        periodYear: year,
        periodStart: calc.periodStart,
        periodEnd: calc.periodEnd,
        items,
        amount: gst.totalWithGst,
        paidAmount: 0,
        source: 'NORMAL',
        dueDate,
        status: deriveInvoiceStatus({
          amount: gst.totalWithGst,
          paidAmount: 0,
          dueDate,
          asOfDate,
        }),
        isProRata: calc.isProRata,
        notes: null,
        createdAt: now,
        updatedAt: now,
      });

      createdCount += 1;

      if (tenant.email && tenant.emailNotificationConsent) {
        ctx.enqueueNotification({
          organizationId: org.id,
          propertyId: prop.id,
          tenantId: tenant.id,
          invoiceId: invoice.id,
          channel: 'EMAIL',
          notificationType: 'INVOICE_ISSUED',
          idempotencyKey: `invoice-issued:${invoice.id}:email`,
          recipient: tenant.email,
          payload: {
            invoiceId: invoice.id,
            invoiceNumber: invoice.invoiceNumber,
            amount: invoice.amount,
            dueDate: invoice.dueDate,
            templateName: 'INVOICE_ISSUED',
            subject: `Rent Invoice ${invoice.invoiceNumber} Issued`,
            html: `<p>Invoice ${invoice.invoiceNumber} for ₹${invoice.amount} is due on ${invoice.dueDate}.</p>`,
            text: `Invoice ${invoice.invoiceNumber} for Rs. ${invoice.amount} is due on ${invoice.dueDate}.`,
          },
        });
      }
    }

    let updatedOverdueCount = 0;
    for (const inv of ctx.store.invoices) {
      if (inv.organizationId !== org.id || !activePropIds.has(inv.propertyId)) continue;
      const payments = ctx.store.payments.filter(
        (p) => p.invoiceId === inv.id && p.organizationId === org.id && p.approvalStatus === 'APPROVED'
      );
      const reconciled = reconcileInvoiceWithPayments(inv, payments, asOfDate);
      let nextAmount = inv.amount;
      let nextItems = [...inv.items];
      let nextStatus = reconciled.status;

      if (applyLateFees && reconciled.balanceDue > 0 && asOfDate > inv.dueDate && org.lateFeePerDay > 0) {
        const fee = computeLateFee({
          dueDate: inv.dueDate,
          asOfDate,
          graceDays: org.graceDays,
          lateFeePerDay: org.lateFeePerDay,
          balanceDue: reconciled.balanceDue,
        });
        const existingFeeItem = nextItems.find((it) => it.type === 'LATE_FEE');
        const prevFee = existingFeeItem?.amount ?? 0;
        if (fee > prevFee) {
          const delta = fee - prevFee;
          if (existingFeeItem) {
            existingFeeItem.amount = fee;
          } else {
            nextItems.push({ label: 'Late Payment Fee', type: 'LATE_FEE', amount: fee });
          }
          nextAmount += delta;
          nextStatus = deriveInvoiceStatus({
            amount: nextAmount,
            paidAmount: reconciled.paidAmount,
            dueDate: inv.dueDate,
            asOfDate,
          });
        }
      }

      if (
        nextAmount !== inv.amount ||
        nextStatus !== inv.status ||
        reconciled.paidAmount !== inv.paidAmount
      ) {
        inv.amount = nextAmount;
        inv.items = nextItems;
        inv.paidAmount = reconciled.paidAmount;
        inv.status = nextStatus;
        inv.updatedAt = now;
        if (nextStatus === 'OVERDUE') updatedOverdueCount += 1;
      }
    }

    return { createdCount, updatedOverdueCount };
  }

  // ---------- /api/billing ----------
  billingRouter.get('/invoices', ctx.requireAuth, ctx.requireRole('OWNER', 'MANAGER'), (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(5, Number(req.query.pageSize || 25)));
    const statusFilter = String(req.query.status || 'ALL').toUpperCase();
    const monthFilter = String(req.query.month || '').trim();
    const search = String(req.query.search || '').trim().toLowerCase();

    const orgProps = ctx.store.properties.filter(
      (p) => p.organizationId === user.organizationId && p.deletedAt === null
    );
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

    const allowedSet = new Set(allowedIds);
    const allInvoices = ctx.store.invoices
      .filter((i) => i.organizationId === user.organizationId && allowedSet.has(i.propertyId))
      .sort((a, b) => b.periodYear - a.periodYear || b.periodMonth - a.periodMonth || b.id - a.id);

    const tenantMap = new Map(ctx.store.tenants.map((t) => [t.id, t]));
    const propMap = new Map(orgProps.map((p) => [p.id, p]));
    const bedMap = new Map(ctx.store.beds.map((b) => [b.id, b]));
    const roomMap = new Map(ctx.store.rooms.map((r) => [r.id, r]));
    const org = ctx.store.organizations.find((o) => o.id === user.organizationId);
    const todayStr = ctx.clock.utcYmd();

    const reversedPaymentIds = new Set(
      ctx.store.paymentReversals
        .filter((r) => r.organizationId === user.organizationId)
        .map((r) => r.originalPaymentId)
    );

    const monthOptionsMap = new Map<string, string>();
    for (const inv of allInvoices) {
      const key = `${inv.periodYear}-${String(inv.periodMonth).padStart(2, '0')}`;
      if (!monthOptionsMap.has(key)) {
        monthOptionsMap.set(key, formatMonthYear(inv.periodMonth, inv.periodYear));
      }
    }
    const availableMonths = Array.from(monthOptionsMap.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([key, label]) => ({ key, label }));

    let rows = allInvoices.map((inv) => {
      const tenant = tenantMap.get(inv.tenantId);
      const prop = propMap.get(inv.propertyId);
      const bed = tenant?.bedId ? bedMap.get(tenant.bedId) : undefined;
      const room = bed ? roomMap.get(bed.roomId) : undefined;
      const invPayments = ctx.store.payments.filter(
        (p) => p.invoiceId === inv.id && p.organizationId === user.organizationId
      );
      const reconciled = reconcileInvoiceWithPayments(inv, invPayments, todayStr);
      return {
        ...inv,
        paidAmount: reconciled.paidAmount,
        status: reconciled.status,
        balanceDue: reconciled.balanceDue,
        approvedPaymentCount: reconciled.approvedCount,
        payments: invPayments
          .filter((p) => p.approvalStatus === 'APPROVED')
          .map((p) => ({ ...p, isReversed: reversedPaymentIds.has(p.id) })),
        tenantName: tenant?.name || 'Resident',
        tenantPhone: tenant?.phone || '',
        propertyName: prop?.name || '',
        roomNumber: room?.roomNumber || '',
        bedLabel: bed?.bedLabel || '',
        periodKey: `${inv.periodYear}-${String(inv.periodMonth).padStart(2, '0')}`,
        periodLabel: formatMonthYear(inv.periodMonth, inv.periodYear),
        upiId: org?.upiId || 'pgdesk@okicici',
      };
    });

    if (propertyId) rows = rows.filter((r) => r.propertyId === propertyId);
    if (monthFilter) rows = rows.filter((r) => r.periodKey === monthFilter);
    if (statusFilter !== 'ALL') {
      if (statusFilter === 'UNPAID' || statusFilter === 'PENDING') {
        rows = rows.filter((r) => r.status === 'UNPAID' || (r.status as string) === 'PENDING');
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

    const summary = {
      totalBilled: rows.reduce((s, r) => s + r.amount, 0),
      totalCollected: rows.reduce((s, r) => s + r.paidAmount, 0),
      totalPending: rows.reduce((s, r) => s + r.balanceDue, 0),
      overdueCount: rows.filter((r) => r.status === 'OVERDUE').length,
    };

    const invMap = new Map(allInvoices.map((i) => [i.id, i]));
    const pendingApprovals = ctx.store.payments
      .filter((p) => {
        if (p.organizationId !== user.organizationId || p.approvalStatus !== 'PENDING_APPROVAL') return false;
        const inv = invMap.get(p.invoiceId);
        return Boolean(inv && allowedSet.has(inv.propertyId));
      })
      .map((p) => {
        const tenant = tenantMap.get(p.tenantId);
        const inv = invMap.get(p.invoiceId);
        return {
          ...p,
          tenantName: tenant?.name || 'Resident',
          invoiceNumber: inv?.invoiceNumber || '',
          propertyName: inv ? propMap.get(inv.propertyId)?.name || '' : '',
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
      availableMonths,
      summary,
    });
  });

  billingRouter.post(
    '/generate',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const parsed = generateInvoicesSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid invoice generation request' });
      }
      const { month, year, propertyId, applyLateFees, confirmPastPeriod } = parsed.data;
      const todayStr = ctx.clock.utcYmd();
      if (requiresPastBillingPeriodConfirmation(year, month, todayStr, confirmPastPeriod)) {
        return res.status(400).json({
          error: 'Confirm that you want to generate invoices for a past period.',
        });
      }

      const org = ctx.store.organizations.find((o) => o.id === user.organizationId);
      const orgProps = ctx.store.properties.filter(
        (p) => p.organizationId === user.organizationId && p.deletedAt === null
      );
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
          ? orgProps.find((p) => p.id === propertyFilter.propertyId)
          : undefined;
      if (propertyFilter.kind === 'selected' && (!selectedProperty || !isLogbookAutomationActive(selectedProperty))) {
        return res.status(409).json({ error: 'Complete and activate the property logbook before generating invoices.' });
      }
      if (allowedIds.length === 0 || !org) {
        return res.status(400).json({ error: 'No accessible properties found' });
      }

      const targetPropIds =
        propertyFilter.kind === 'selected'
          ? [propertyFilter.propertyId]
          : orgProps
              .filter((p) => isLogbookAutomationActive(p) && allowedIds.includes(p.id))
              .map((p) => p.id);
      if (targetPropIds.length === 0) {
        return res.status(409).json({ error: 'Complete and activate a property logbook before generating invoices.' });
      }

      const { createdCount, updatedOverdueCount } = runBillingCycleForOrg({
        org,
        targetPropertyIds: targetPropIds,
        year,
        month,
        asOfDate: todayStr,
        applyLateFees,
        respectBillingDay: false,
      });

      ctx.logAudit({
        user,
        action: 'INVOICES_GENERATED',
        entityType: 'INVOICE_BATCH',
        entityId: `${year}-${month}`,
        metadata: { createdCount, updatedOverdueCount },
      });

      return res.json({ createdCount, updatedOverdueCount });
    }
  );

  billingRouter.post(
    '/payments',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const parsed = recordPaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid payment payload' });
      }
      const d = parsed.data;
      const dupKey = ctx.store.payments.find(
        (p) => p.organizationId === user.organizationId && p.idempotencyKey === d.idempotencyKey
      );
      if (dupKey) {
        return res.status(409).json({ error: 'Duplicate payment submission prevented. This payment was already recorded.' });
      }

      const invoice = ctx.store.invoices.find(
        (i) => i.id === d.invoiceId && i.organizationId === user.organizationId
      );
      if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
      if (!canAccessProperty(user, invoice.propertyId)) return res.status(403).json({ error: 'Access denied' });

      const existingPayments = ctx.store.payments.filter(
        (p) => p.invoiceId === invoice.id && p.organizationId === user.organizationId
      );
      const recentCutoffMs = ctx.clock.nowMs() - 15_000;
      const hasRecentIdentical = existingPayments.some(
        (p) =>
          p.approvalStatus === 'APPROVED' &&
          p.amount === d.amount &&
          p.method === d.method &&
          p.paidAt === d.paidAt &&
          (p.reference || '') === (d.reference || '') &&
          p.createdAt.getTime() >= recentCutoffMs
      );
      if (hasRecentIdentical) {
        return res.status(409).json({
          error: 'Duplicate payment submission prevented. Identical payment recorded moments ago.',
        });
      }

      const currentPaid = computeApprovedPaidAmount(existingPayments);
      const balanceDue = Math.max(0, invoice.amount - currentPaid);
      if (balanceDue <= 0) {
        return res.status(400).json({ error: 'This invoice has already been paid in full.' });
      }
      if (d.amount > balanceDue) {
        return res.status(400).json({
          error: `Payment amount exceeds remaining balance of ₹${balanceDue.toLocaleString('en-IN')}.`,
        });
      }

      const now = ctx.clock.now();
      const todayStr = ctx.clock.utcYmd();
      const payment = ctx.store.insertPayment({
        organizationId: user.organizationId,
        invoiceId: invoice.id,
        tenantId: invoice.tenantId,
        amount: d.amount,
        source: 'NORMAL',
        method: d.method,
        paymentChannelType: 'MANUAL',
        gatewayOrderId: null,
        reference: d.reference,
        screenshotUrl: null,
        approvalStatus: 'APPROVED',
        paidAt: d.paidAt,
        recordedByUserId: user.id,
        idempotencyKey: d.idempotencyKey,
        notes: d.notes || null,
        createdAt: now,
        updatedAt: now,
      });

      const newPaid = currentPaid + d.amount;
      invoice.paidAmount = newPaid;
      invoice.status = deriveInvoiceStatus({
        amount: invoice.amount,
        paidAmount: newPaid,
        dueDate: invoice.dueDate,
        asOfDate: todayStr,
      });
      invoice.updatedAt = now;

      const tenant = ctx.store.tenants.find((t) => t.id === invoice.tenantId);
      if (tenant) {
        if (tenant.email) {
          ctx.enqueueNotification({
            organizationId: user.organizationId,
            propertyId: invoice.propertyId,
            tenantId: tenant.id,
            invoiceId: invoice.id,
            channel: 'EMAIL',
            notificationType: 'PAYMENT_RECEIPT',
            idempotencyKey: `payment-receipt:${payment.id}:email`,
            recipient: tenant.email,
            payload: {
              paymentId: payment.id,
              invoiceId: invoice.id,
              invoiceNumber: invoice.invoiceNumber,
              amount: payment.amount,
              templateName: 'PAYMENT_RECEIPT',
              subject: `Payment Receipt for ${invoice.invoiceNumber}`,
              html: `<p>Received ₹${payment.amount} for ${invoice.invoiceNumber}.</p>`,
              text: `Received Rs. ${payment.amount} for ${invoice.invoiceNumber}.`,
            },
          });
        }
        if (tenant.userId) {
          ctx.enqueueNotification({
            organizationId: user.organizationId,
            propertyId: invoice.propertyId,
            tenantId: tenant.id,
            invoiceId: invoice.id,
            userId: tenant.userId,
            channel: 'IN_APP',
            notificationType: 'PAYMENT_RECEIPT',
            idempotencyKey: `payment-receipt:${payment.id}:in_app`,
            payload: { paymentId: payment.id, invoiceId: invoice.id, amount: payment.amount },
            inAppTitle: 'Payment Recorded',
            inAppBody: `Payment of ₹${payment.amount.toLocaleString('en-IN')} recorded for ${invoice.invoiceNumber}.`,
            linkUrl: '/tenant',
          });
        }
      }

      ctx.logAudit({
        user,
        action: 'PAYMENT_RECORDED',
        entityType: 'PAYMENT',
        entityId: payment.id,
        metadata: { invoiceId: invoice.id, amount: d.amount, method: d.method },
      });

      return res.status(201).json({ payment, invoice });
    }
  );

  billingRouter.post(
    '/payments/:id/review',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const paymentId = Number(req.params.id);
      const decision = String(req.body?.decision || '').toUpperCase();
      if (decision !== 'APPROVE' && decision !== 'REJECT') {
        return res.status(400).json({ error: 'Decision must be APPROVE or REJECT' });
      }
      const payment = ctx.store.payments.find(
        (p) => p.id === paymentId && p.organizationId === user.organizationId
      );
      if (!payment || payment.approvalStatus !== 'PENDING_APPROVAL') {
        return res.status(404).json({ error: 'Pending payment submission not found or already reviewed' });
      }
      const invoice = ctx.store.invoices.find(
        (i) => i.id === payment.invoiceId && i.organizationId === payment.organizationId
      );
      const tenant = ctx.store.tenants.find(
        (t) =>
          t.id === payment.tenantId &&
          t.organizationId === payment.organizationId &&
          t.deletedAt === null
      );
      if (
        !invoice ||
        !tenant ||
        !hasConsistentPaymentRelations(user.organizationId, payment, invoice, tenant) ||
        !canAccessProperty(user, invoice.propertyId)
      ) {
        return res.status(403).json({ error: 'Access denied' });
      }

      if (decision === 'APPROVE') {
        const approvedPayments = ctx.store.payments.filter(
          (p) => p.invoiceId === invoice.id && p.organizationId === user.organizationId && p.approvalStatus === 'APPROVED'
        );
        const newPaid = computeApprovedPaidAmount(approvedPayments) + payment.amount;
        if (newPaid > invoice.amount) {
          return res.status(400).json({
            error: `Approving ₹${payment.amount.toLocaleString('en-IN')} exceeds invoice remaining balance.`,
          });
        }
        payment.approvalStatus = 'APPROVED';
        payment.recordedByUserId = user.id;
        payment.updatedAt = ctx.clock.now();

        invoice.paidAmount = newPaid;
        invoice.status = deriveInvoiceStatus({
          amount: invoice.amount,
          paidAmount: newPaid,
          dueDate: invoice.dueDate,
          asOfDate: ctx.clock.utcYmd(),
        });
        invoice.updatedAt = ctx.clock.now();
      } else {
        payment.approvalStatus = 'REJECTED';
        payment.recordedByUserId = user.id;
        payment.updatedAt = ctx.clock.now();
      }

      ctx.logAudit({
        user,
        action: `UPI_PAYMENT_${decision}D`,
        entityType: 'PAYMENT',
        entityId: payment.id,
        metadata: { amount: payment.amount, reference: payment.reference },
      });

      return res.json({ ok: true, approvalStatus: payment.approvalStatus });
    }
  );

  billingRouter.post(
    '/payments/:id/reverse',
    ctx.requireAuth,
    ctx.requireRole('OWNER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const paymentId = Number(req.params.id);
      const parsed = reversePaymentSchema.safeParse(req.body);
      if (!Number.isSafeInteger(paymentId) || paymentId <= 0 || !parsed.success) {
        return res.status(400).json({
          error: parsed.success ? 'Invalid payment ID' : parsed.error.issues[0]?.message,
        });
      }

      const dupKey = ctx.store.payments.find(
        (p) => p.organizationId === user.organizationId && p.idempotencyKey === parsed.data.idempotencyKey
      );
      if (dupKey) {
        return res.status(409).json({ error: 'Duplicate reversal submission prevented.' });
      }

      const original = ctx.store.payments.find(
        (p) => p.id === paymentId && p.organizationId === user.organizationId
      );
      if (
        !original ||
        original.source === 'REVERSAL' ||
        original.approvalStatus !== 'APPROVED' ||
        original.amount <= 0
      ) {
        return res.status(404).json({ error: 'Approved payment not found' });
      }

      const invoice = ctx.store.invoices.find(
        (i) => i.id === original.invoiceId && i.organizationId === user.organizationId
      );
      const tenant = ctx.store.tenants.find(
        (t) => t.id === original.tenantId && t.organizationId === user.organizationId
      );
      if (
        !invoice ||
        !tenant ||
        !hasConsistentPaymentRelations(user.organizationId, original, invoice, tenant) ||
        !canAccessProperty(user, invoice.propertyId)
      ) {
        return res.status(403).json({ error: 'Access denied' });
      }

      const existingReversal = ctx.store.paymentReversals.find(
        (r) => r.organizationId === user.organizationId && r.originalPaymentId === original.id
      );
      if (existingReversal) {
        return res.status(409).json({ error: 'This payment has already been reversed.' });
      }

      const now = ctx.clock.now();
      const todayStr = ctx.clock.utcYmd();
      const reversal = ctx.store.insertPayment({
        organizationId: user.organizationId,
        invoiceId: invoice.id,
        tenantId: tenant.id,
        amount: -original.amount,
        source: 'REVERSAL',
        method: original.method,
        paymentChannelType: original.paymentChannelType,
        gatewayOrderId: original.gatewayOrderId,
        reference: `REVERSAL-${original.id}`,
        screenshotUrl: null,
        approvalStatus: 'APPROVED',
        paidAt: todayStr,
        recordedByUserId: user.id,
        idempotencyKey: parsed.data.idempotencyKey,
        notes: parsed.data.reason,
        createdAt: now,
        updatedAt: now,
      });

      ctx.store.insertPaymentReversal({
        organizationId: user.organizationId,
        originalPaymentId: original.id,
        reversalPaymentId: reversal.id,
        reason: parsed.data.reason,
        createdByUserId: user.id,
        createdAt: now,
      });

      const invPayments = ctx.store.payments.filter(
        (p) => p.invoiceId === invoice.id && p.organizationId === user.organizationId
      );
      const paidAmount = computeApprovedPaidAmount(invPayments);
      invoice.paidAmount = paidAmount;
      invoice.status = deriveInvoiceStatus({
        amount: invoice.amount,
        paidAmount,
        dueDate: invoice.dueDate,
        asOfDate: todayStr,
      });
      invoice.updatedAt = now;

      ctx.logAudit({
        user,
        action: 'PAYMENT_REVERSED',
        entityType: 'PAYMENT',
        entityId: reversal.id,
        metadata: { originalPaymentId: original.id, invoiceId: invoice.id },
      });

      return res.status(201).json({ reversal, invoice, originalPaymentId: original.id });
    }
  );

  billingRouter.get(
    '/invoices/:id/receipt.pdf',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    async (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const invoiceId = Number(req.params.id);
      const invoice = ctx.store.invoices.find(
        (i) => i.id === invoiceId && i.organizationId === user.organizationId
      );
      if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
      if (!canAccessProperty(user, invoice.propertyId)) return res.status(403).json({ error: 'Access denied' });

      const invPayments = ctx.store.payments.filter(
        (p) => p.invoiceId === invoice.id && p.approvalStatus === 'APPROVED'
      );
      const reconciled = reconcileInvoiceWithPayments(invoice, invPayments, ctx.clock.utcYmd());
      if (!canDownloadInvoiceReceipt({ paidAmount: reconciled.paidAmount, approvedCount: reconciled.approvedCount })) {
        return res.status(400).json({
          error: 'Receipt cannot be generated for an unpaid invoice. Record a payment first.',
        });
      }

      const org = ctx.store.organizations.find((o) => o.id === user.organizationId);
      const prop = ctx.store.properties.find((p) => p.id === invoice.propertyId);
      const tenant = ctx.store.tenants.find((t) => t.id === invoice.tenantId);
      const bed = tenant?.bedId ? ctx.store.beds.find((b) => b.id === tenant.bedId) : undefined;

      const pdfBytes = await generateReceiptPdfBytes({
        organizationName: org?.name || 'PGDesk Residence',
        organizationAddress: org?.address || '',
        organizationPhone: org?.phone || '',
        gstin: org?.gstin || undefined,
        gstRatePct: org?.gstRatePct ?? 0,
        upiId: org?.upiId || 'pgdesk@okicici',
        propertyName: prop?.name || 'PG Residence',
        propertyAddress: prop?.address || '',
        invoiceNumber: invoice.invoiceNumber,
        periodLabel: formatMonthYear(invoice.periodMonth, invoice.periodYear),
        issuedDate: formatDateIN(invoice.createdAt),
        dueDate: formatDateIN(invoice.dueDate),
        status: reconciled.status,
        tenantName: tenant?.name || 'Resident',
        tenantPhone: tenant?.phone || '',
        roomBedLabel: bed?.bedLabel || 'Assigned Bed',
        items: invoice.items,
        totalAmount: invoice.amount,
        paidAmount: reconciled.paidAmount,
        payments: invPayments.map((p) => ({
          paidAt: formatDateIN(p.paidAt),
          method: p.method,
          reference: p.reference,
          amount: p.amount,
        })),
      });

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="Receipt-${invoice.invoiceNumber}.pdf"`);
      return res.send(Buffer.from(pdfBytes));
    }
  );

  // ---------- /api/payments/gateway (Razorpay Abstraction F14) ----------
  gatewayRouter.get('/status', ctx.requireAuth, (_req: AuthRequest, res: Response) => {
    return res.json({
      gateway: 'RAZORPAY',
      configured: ctx.flags.razorpayConfigured,
      liveMode: false,
      keyId: ctx.flags.razorpayConfigured ? ctx.secrets.razorpayKeyId : null,
    });
  });

  gatewayRouter.post(
    '/orders',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER', 'TENANT'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      if (!ctx.flags.razorpayConfigured) {
        return res.status(503).json({
          code: 'GATEWAY_NOT_CONFIGURED',
          error: 'Online payment gateway is not configured in this environment.',
        });
      }
      const user = req.user!;
      const parsed = gatewayCreateOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid gateway order request' });
      }
      const invoice = ctx.store.invoices.find(
        (i) => i.id === parsed.data.invoiceId && i.organizationId === user.organizationId
      );
      if (!invoice) return res.status(404).json({ error: 'Invoice not found' });

      if (user.role === 'TENANT') {
        const tenant = ctx.store.tenants.find((t) => t.id === invoice.tenantId && t.userId === user.id);
        if (!tenant) return res.status(403).json({ error: 'Access denied' });
      } else if (!canAccessProperty(user, invoice.propertyId)) {
        return res.status(403).json({ error: 'Access denied' });
      }

      const invPayments = ctx.store.payments.filter(
        (p) => p.invoiceId === invoice.id && p.organizationId === user.organizationId && p.approvalStatus === 'APPROVED'
      );
      const balanceDue = Math.max(0, invoice.amount - computeApprovedPaidAmount(invPayments));
      if (balanceDue <= 0) {
        return res.status(400).json({ error: 'Invoice is already paid in full.' });
      }

      let amountInPaise: number;
      try {
        amountInPaise = rentRupeesToGatewayPaise(balanceDue);
      } catch {
        return res.status(409).json({ error: 'Rent balance cannot be represented safely by the gateway.' });
      }
      const rzOrder = ctx.providers.razorpay.createOrder({
        amountInPaise,
        currency: 'INR',
        receipt: invoice.invoiceNumber,
      });

      const now = ctx.clock.now();
      const orderRecord = {
        id: ctx.store.nextId('paymentGatewayOrders'),
        organizationId: user.organizationId,
        invoiceId: invoice.id,
        tenantId: invoice.tenantId,
        gateway: 'RAZORPAY' as const,
        gatewayOrderId: rzOrder.gatewayOrderId,
        gatewayPaymentId: null,
        amountInPaise,
        currency: 'INR' as const,
        status: 'CREATED' as const,
        createdAt: now,
        updatedAt: now,
      };
      ctx.store.paymentGatewayOrders.push(orderRecord);

      return res.status(201).json({
        order: orderRecord,
        keyId: ctx.secrets.razorpayKeyId,
      });
    }
  );

  gatewayRouter.post(
    '/verify',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER', 'TENANT'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      if (!ctx.flags.razorpayConfigured) {
        return res.status(503).json({
          code: 'GATEWAY_NOT_CONFIGURED',
          error: 'Online payment gateway is not configured in this environment.',
        });
      }
      const user = req.user!;
      const parsed = gatewayVerifySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid verification payload' });
      }

      const order = ctx.store.paymentGatewayOrders.find(
        (o) =>
          o.gatewayOrderId === parsed.data.razorpay_order_id &&
          o.organizationId === user.organizationId
      );
      if (!order) return res.status(404).json({ error: 'Payment gateway order not found' });

      let amountInRupees: number;
      try {
        amountInRupees = gatewayPaiseToRentRupees(order.amountInPaise);
      } catch {
        return res.status(409).json({ error: 'Gateway amount does not match the whole-rupee rent contract.' });
      }

      const validSig = ctx.providers.razorpay.verifyPaymentSignature({
        orderId: parsed.data.razorpay_order_id,
        paymentId: parsed.data.razorpay_payment_id,
        signature: parsed.data.razorpay_signature,
        keySecret: ctx.secrets.razorpayKeySecret,
      });
      if (!validSig) {
        return res.status(400).json({ error: 'Invalid payment gateway signature' });
      }

      if (order.status === 'PAID') {
        const existingPayment = ctx.store.payments.find((p) => p.gatewayOrderId === order.id);
        const invoice = ctx.store.invoices.find((i) => i.id === order.invoiceId);
        return res.json({ ok: true, order, payment: existingPayment, invoice });
      }

      const invoice = ctx.store.invoices.find((i) => i.id === order.invoiceId)!;
      const now = ctx.clock.now();
      const todayStr = ctx.clock.utcYmd();

      order.status = 'PAID';
      order.gatewayPaymentId = parsed.data.razorpay_payment_id;
      order.updatedAt = now;

      const payment = ctx.store.insertPayment({
        organizationId: user.organizationId,
        invoiceId: invoice.id,
        tenantId: invoice.tenantId,
        amount: amountInRupees,
        source: 'NORMAL',
        method: 'ONLINE',
        paymentChannelType: 'GATEWAY_CONFIRMED',
        gatewayOrderId: order.id,
        reference: parsed.data.razorpay_payment_id,
        screenshotUrl: null,
        approvalStatus: 'APPROVED',
        paidAt: todayStr,
        recordedByUserId: user.id,
        idempotencyKey: `rzp:${order.gatewayOrderId}`,
        notes: 'Verified via Razorpay payment gateway',
        createdAt: now,
        updatedAt: now,
      });

      const invPayments = ctx.store.payments.filter(
        (p) => p.invoiceId === invoice.id && p.organizationId === user.organizationId
      );
      const newPaid = computeApprovedPaidAmount(invPayments);
      invoice.paidAmount = newPaid;
      invoice.status = deriveInvoiceStatus({
        amount: invoice.amount,
        paidAmount: newPaid,
        dueDate: invoice.dueDate,
        asOfDate: todayStr,
      });
      invoice.updatedAt = now;

      ctx.logAudit({
        user,
        action: 'GATEWAY_PAYMENT_VERIFIED',
        entityType: 'PAYMENT',
        entityId: payment.id,
        metadata: { gatewayOrderId: order.gatewayOrderId, amount: amountInRupees },
      });

      return res.json({ ok: true, order, payment, invoice });
    }
  );

  void addDaysYmd;
  return { billingRouter, gatewayRouter, runBillingCycleForOrg };
}
