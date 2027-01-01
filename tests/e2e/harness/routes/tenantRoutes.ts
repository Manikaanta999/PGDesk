import '../../helpers/safeEnv.ts';
import { Buffer } from 'node:buffer';
import { Router, type Response } from 'express';
import {
  calculateAdmissionInvoice,
  calculateDepositSettlement,
  canDownloadInvoiceReceipt,
  computeApprovedPaidAmount,
  deriveInvoiceStatus,
  formatFyInvoiceNumber,
  reconcileInvoiceWithPayments,
} from '../../../../src/lib/billing.ts';
import { formatDateIN, formatMonthYear } from '../../../../src/lib/format.ts';
import { generateReceiptPdfBytes } from '../../../../src/lib/pdfReceipt.ts';
import { splitActiveAndPastStays } from '../../../../src/lib/studentPortalHelpers.ts';
import {
  createComplaintSchema,
  createTenantSchema,
  moveOutTenantSchema,
  ownerMoveOutReviewSchema,
  studentMoveOutRequestSchema,
  tenantUpiSubmissionSchema,
  transferTenantSchema,
  updateTenantProfileSchema,
} from '../../../../src/lib/validation.ts';
import {
  canAccessProperty,
  getAllowedPropertyIds,
  type AuthRequest,
} from '../../../../src/middleware/auth.ts';
import { isLogbookAutomationActive } from '../../../../src/server/logbookSetupPolicy.ts';
import {
  canAssociateTenantDocument,
  parseUploadedFileId,
  resolvePropertyFilter,
} from '../../../../src/server/routes/authorization.ts';
import type { HarnessContext } from '../context.ts';
import type { InvoiceRecord, PaymentRecord, TenantRecord } from '../types.ts';

export function createTenantRouters(ctx: HarnessContext) {
  const tenantsRouter = Router();
  const tenantPortalRouter = Router();
  const admissionResults = new Map<string, { tenantId: number; invoiceId: number | null }>();

  function resolveAllTenantStays(user: NonNullable<AuthRequest['user']>) {
    const allStays = ctx.store.tenants
      .filter((t) => t.userId === user.id && t.deletedAt === null)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const { activeStay, pastStays } = splitActiveAndPastStays(allStays);
    return { activeTenant: activeStay, pastTenants: pastStays, allStays };
  }

  // ---------- OWNER/MANAGER /api/tenants ----------
  tenantsRouter.get('/', ctx.requireAuth, ctx.requireRole('OWNER', 'MANAGER'), (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(5, Number(req.query.pageSize || 20)));
    const search = String(req.query.search || '').trim().toLowerCase();
    const statusFilter = String(req.query.status || 'ALL').toUpperCase();
    const dueOnly = String(req.query.dueOnly || 'false') === 'true';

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
    const propertyIdFilter = propertyFilter.kind === 'selected' ? propertyFilter.propertyId : null;
    if (allowedIds.length === 0) {
      return res.json({ tenants: [], total: 0, page, pageSize });
    }

    const allowedSet = new Set(allowedIds);
    const allTenants = ctx.store.tenants
      .filter((t) => t.organizationId === user.organizationId && allowedSet.has(t.propertyId) && t.deletedAt === null)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const bedMap = new Map(ctx.store.beds.map((b) => [b.id, b]));
    const roomMap = new Map(ctx.store.rooms.map((r) => [r.id, r]));
    const propMap = new Map(orgProps.map((p) => [p.id, p]));
    const todayStr = ctx.clock.utcYmd();

    const statsByTenant = new Map<
      number,
      { balanceDue: number; paidTotal: number; invoiceCount: number; hasOverdue: boolean; hasPartial: boolean }
    >();
    for (const inv of ctx.store.invoices) {
      if (inv.organizationId !== user.organizationId || !allowedSet.has(inv.propertyId)) continue;
      const payments = ctx.store.payments.filter(
        (p) => p.invoiceId === inv.id && p.organizationId === user.organizationId && p.approvalStatus === 'APPROVED'
      );
      const reconciled = reconcileInvoiceWithPayments(inv, payments, todayStr);
      const prev = statsByTenant.get(inv.tenantId) ?? {
        balanceDue: 0,
        paidTotal: 0,
        invoiceCount: 0,
        hasOverdue: false,
        hasPartial: false,
      };
      prev.balanceDue += reconciled.balanceDue;
      prev.paidTotal += reconciled.paidAmount;
      prev.invoiceCount += 1;
      if (reconciled.status === 'OVERDUE') prev.hasOverdue = true;
      if (reconciled.status === 'PARTIAL' || (reconciled.balanceDue > 0 && reconciled.paidAmount > 0)) {
        prev.hasPartial = true;
      }
      statsByTenant.set(inv.tenantId, prev);
    }

    let enriched = allTenants.map((t) => {
      const bed = t.bedId ? bedMap.get(t.bedId) : undefined;
      const room = bed ? roomMap.get(bed.roomId) : undefined;
      const prop = propMap.get(t.propertyId);
      const stats = statsByTenant.get(t.id);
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
      return {
        ...t,
        propertyName: prop?.name || '',
        bedLabel: bed?.bedLabel || 'Unassigned',
        roomNumber: room?.roomNumber || '',
        roomType: room?.roomType || '',
        balanceDue,
        paidTotal,
        invoiceCount,
        rentStatus,
      };
    });

    if (propertyIdFilter) enriched = enriched.filter((t) => t.propertyId === propertyIdFilter);
    if (statusFilter !== 'ALL') enriched = enriched.filter((t) => t.status === statusFilter);
    if (dueOnly) enriched = enriched.filter((t) => t.balanceDue > 0 || t.invoiceCount === 0);
    if (search) {
      enriched = enriched.filter(
        (t) =>
          t.name.toLowerCase().includes(search) ||
          (t.phone || '').includes(search) ||
          t.bedLabel.toLowerCase().includes(search) ||
          t.roomNumber.toLowerCase().includes(search) ||
          t.companyOrCollege.toLowerCase().includes(search)
      );
    }

    const total = enriched.length;
    const start = (page - 1) * pageSize;
    return res.json({ tenants: enriched.slice(start, start + pageSize), total, page, pageSize });
  });

  tenantsRouter.post(
    '/',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      if (
        req.body?.paymentOption === 'PAYMENT_RECEIVED' ||
        (req.body?.initialPaymentAmount !== undefined && Number(req.body.initialPaymentAmount) > 0)
      ) {
        return res.status(400).json({ error: 'Admission cannot record rent payments. Record rent through the billing workflow after admission.' });
      }
      const parsed = createTenantSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid tenant data' });
      }
      const data = parsed.data;
      const admissionKey = `${user.organizationId}:${data.idempotencyKey}`;
      const priorAdmission = admissionResults.get(admissionKey);
      if (priorAdmission) {
        const tenant = ctx.store.tenants.find((row) => row.id === priorAdmission.tenantId && row.organizationId === user.organizationId);
        const invoice = priorAdmission.invoiceId === null
          ? null
          : ctx.store.invoices.find((row) => row.id === priorAdmission.invoiceId && row.organizationId === user.organizationId) ?? null;
        if (!tenant) return res.status(409).json({ error: 'The original admission could not be recovered.' });
        return res.status(200).json({ tenant, invoice, payment: null, idempotentReplay: true });
      }
      if (!canAccessProperty(user, data.propertyId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }
      const idDocumentFileId = data.idDocumentUrl ? parseUploadedFileId(data.idDocumentUrl) : null;
      if (data.idDocumentUrl && idDocumentFileId === null) {
        return res.status(400).json({ error: 'ID documents must be uploaded before they can be assigned' });
      }
      const property = ctx.store.properties.find(
        (p) => p.id === data.propertyId && p.organizationId === user.organizationId && p.deletedAt === null
      );
      if (!property) return res.status(404).json({ error: 'Property not found.' });
      if (!isLogbookAutomationActive(property)) {
        return res.status(409).json({ error: 'Complete and activate the property logbook before adding residents.' });
      }

      if (idDocumentFileId !== null) {
        const file = ctx.store.uploadedFiles.find((f) => f.id === idDocumentFileId);
        if (
          !file ||
          file.organizationId !== user.organizationId ||
          file.ownerUserId !== user.id ||
          !file.isPrivate ||
          file.tenantId !== null
        ) {
          return res.status(403).json({ error: 'Only your own unassigned ID document can be linked to a tenant.' });
        }
      }

      if (data.idempotencyKey) {
        const dupPayment = ctx.store.payments.find(
          (p) => p.organizationId === user.organizationId && p.idempotencyKey === data.idempotencyKey
        );
        if (dupPayment) {
          return res.status(409).json({ error: 'Duplicate submission detected.' });
        }
      }

      const bed = ctx.store.beds.find(
        (b) =>
          b.id === data.bedId &&
          b.propertyId === data.propertyId &&
          b.organizationId === user.organizationId
      );
      if (!bed) return res.status(404).json({ error: 'Selected bed not found in this property.' });
      if (bed.status !== 'VACANT') {
        return res.status(409).json({
          error: `Bed ${bed.bedLabel} is currently ${bed.status} and cannot be assigned.`,
        });
      }
      const activeOccupant = ctx.store.tenants.find(
        (t) => t.bedId === bed.id && t.deletedAt === null && (t.status === 'ACTIVE' || t.status === 'NOTICE')
      );
      if (activeOccupant) {
        return res.status(409).json({ error: `Bed ${bed.bedLabel} is currently OCCUPIED and cannot be assigned.` });
      }

      const org = ctx.store.organizations.find((o) => o.id === user.organizationId)!;
      const todayStr = ctx.clock.utcYmd();
      const resolvedJoinDate = data.joinDate || (data.joiningMonth ? `${data.joiningMonth}-01` : todayStr);
      const admissionCalc = calculateAdmissionInvoice({
        monthlyRent: data.monthlyRent,
        joinDate: resolvedJoinDate,
        gstRatePct: org.gstRatePct,
        dueDaysAfterInvoice: org.dueDaysAfterInvoice,
        asOfDate: todayStr,
      });

      const now = ctx.clock.now();
      const cleanPhone = data.phone.replace(/\D/g, '').slice(-10);
      const emergencyPhone = data.emergencyContactPhone ? data.emergencyContactPhone.replace(/\D/g, '').slice(-10) : '';
      const emailLower = data.email ? data.email.trim().toLowerCase() : null;

      bed.status = 'OCCUPIED';
      bed.updatedAt = now;

      const tenant = ctx.store.insertTenant({
        organizationId: user.organizationId,
        propertyId: data.propertyId,
        bedId: bed.id,
        userId: null,
        accountLinkStatus: 'NO_ACCOUNT',
        linkCodeHash: null,
        linkCodeExpiresAt: null,
        linkRequestedByUserId: null,
        linkRequestedAt: null,
        linkedAt: null,
        name: data.name,
        phone: cleanPhone,
        email: emailLower,
        emailNotificationConsent: false,
        emailNotificationConsentAt: null,
        emailNotificationOptOutAt: null,
        whatsappNotificationConsent: false,
        whatsappNotificationConsentAt: null,
        whatsappNotificationOptOutAt: null,
        photoUrl: null,
        dateOfBirth: null,
        idType: data.idType,
        idNumberMasked: data.idNumberMasked,
        idDocumentUrl: data.idDocumentUrl ?? null,
        kycVerifiedStatus: 'PENDING',
        occupation: data.occupation,
        companyOrCollege: data.companyOrCollege,
        permanentAddress: data.permanentAddress,
        emergencyContactName: data.emergencyContactName,
        emergencyContactRelation: '',
        emergencyContactPhone: emergencyPhone,
        joinDate: resolvedJoinDate,
        leaveDate: null,
        noticeRequestedAt: null,
        status: 'ACTIVE',
        monthlyRent: data.monthlyRent,
        securityDeposit: data.securityDeposit,
        depositStatus: 'HELD',
        depositDeductions: 0,
        depositSettlementNote: null,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      if (idDocumentFileId !== null) {
        const file = ctx.store.uploadedFiles.find((f) => f.id === idDocumentFileId);
        if (file) file.tenantId = tenant.id;
      }

      let invoice: InvoiceRecord | null = null;
      let payment: PaymentRecord | null = null;

      if (data.generateJoiningInvoice && admissionCalc.amount > 0) {
        const seq = org.invoiceSeq++;
        const invoiceNumber = formatFyInvoiceNumber(
          org.slug.slice(0, 3) || 'PGD',
          admissionCalc.periodYear,
          admissionCalc.periodMonth,
          seq
        );
        const derivedStatus = deriveInvoiceStatus({
          amount: admissionCalc.amount,
          paidAmount: 0,
          dueDate: admissionCalc.dueDate,
          asOfDate: todayStr,
        });
        invoice = ctx.store.insertInvoice({
          organizationId: user.organizationId,
          propertyId: data.propertyId,
          tenantId: tenant.id,
          invoiceNumber,
          periodMonth: admissionCalc.periodMonth,
          periodYear: admissionCalc.periodYear,
          periodStart: admissionCalc.periodStart,
          periodEnd: admissionCalc.periodEnd,
          items: admissionCalc.items,
          amount: admissionCalc.amount,
          paidAmount: 0,
          source: 'NORMAL',
          dueDate: admissionCalc.dueDate,
          status: derivedStatus,
          isProRata: admissionCalc.isProRata,
          notes: 'Joining admission invoice',
          createdAt: now,
          updatedAt: now,
        });

      }

      admissionResults.set(admissionKey, { tenantId: tenant.id, invoiceId: invoice?.id ?? null });

      ctx.logAudit({
        user,
        action: 'TENANT_ONBOARDED',
        entityType: 'TENANT',
        entityId: tenant.id,
        metadata: { propertyId: tenant.propertyId, bedId: tenant.bedId },
      });

      return res.status(201).json({ tenant, invoice, payment });
    }
  );

  tenantsRouter.get('/:id', ctx.requireAuth, ctx.requireRole('OWNER', 'MANAGER'), (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const tenantId = Number(req.params.id);
    const tenant = ctx.store.tenants.find(
      (t) => t.id === tenantId && t.organizationId === user.organizationId && t.deletedAt === null
    );
    if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
    if (!canAccessProperty(user, tenant.propertyId)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const prop = ctx.store.properties.find((p) => p.id === tenant.propertyId) || null;
    const bed = tenant.bedId ? ctx.store.beds.find((b) => b.id === tenant.bedId) || null : null;
    const room = bed ? ctx.store.rooms.find((r) => r.id === bed.roomId) || null : null;
    const tenantInvoices = ctx.store.invoices.filter((i) => i.tenantId === tenant.id);
    const tenantPayments = ctx.store.payments.filter((p) => p.tenantId === tenant.id);
    const todayStr = ctx.clock.utcYmd();

    const reconciledInvoices = tenantInvoices.map((inv) => {
      const reconciled = reconcileInvoiceWithPayments(
        inv,
        tenantPayments.filter((p) => p.invoiceId === inv.id && p.approvalStatus === 'APPROVED'),
        todayStr
      );
      return {
        ...inv,
        paidAmount: reconciled.paidAmount,
        balanceDue: reconciled.balanceDue,
        status: reconciled.status,
        approvedPaymentCount: reconciled.approvedCount,
      };
    });

    return res.json({
      tenant,
      property: prop,
      bed,
      room,
      invoices: reconciledInvoices,
      payments: tenantPayments,
      complaints: ctx.store.complaints.filter((c) => c.tenantId === tenant.id),
      moveOutRequests: ctx.store.moveOutRequests.filter(
        (m) => m.tenantId === tenant.id && m.organizationId === user.organizationId
      ),
      unpaidBalance: reconciledInvoices.reduce((s, inv) => s + inv.balanceDue, 0),
    });
  });

  tenantsRouter.post(
    '/:id/unlink',
    ctx.requireAuth,
    ctx.requireRole('OWNER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const tenantId = Number(req.params.id);
      const tenant = ctx.store.tenants.find(
        (t) => t.id === tenantId && t.organizationId === user.organizationId && t.deletedAt === null
      );
      if (!tenant) return res.status(404).json({ error: 'Tenant record not found.' });
      if (!canAccessProperty(user, tenant.propertyId)) {
        return res.status(403).json({ error: 'Access denied.' });
      }
      tenant.userId = null;
      tenant.accountLinkStatus = 'NO_ACCOUNT';
      tenant.linkedAt = null;
      tenant.linkCodeHash = null;
      tenant.linkCodeExpiresAt = null;
      tenant.linkRequestedByUserId = null;
      tenant.linkRequestedAt = null;
      tenant.updatedAt = ctx.clock.now();

      ctx.logAudit({
        user,
        action: 'TENANT_ACCOUNT_UNLINKED',
        entityType: 'TENANT',
        entityId: tenant.id,
      });
      return res.status(204).end();
    }
  );

  tenantsRouter.patch(
    '/:id',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const tenantId = Number(req.params.id);
      const tenant = ctx.store.tenants.find(
        (t) => t.id === tenantId && t.organizationId === user.organizationId && t.deletedAt === null
      );
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      if (!canAccessProperty(user, tenant.propertyId)) return res.status(403).json({ error: 'Access denied' });

      const parsed = updateTenantProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid tenant details' });
      }
      const d = parsed.data;
      const documentChanged = d.idDocumentUrl !== undefined && d.idDocumentUrl !== tenant.idDocumentUrl;
      const nextDocumentUrl = d.idDocumentUrl || null;
      let nextDocumentFileId: number | null = null;
      if (documentChanged && nextDocumentUrl) {
        nextDocumentFileId = parseUploadedFileId(nextDocumentUrl);
        if (nextDocumentFileId === null) {
          return res.status(400).json({ error: 'ID documents must be uploaded before they can be assigned' });
        }
        const file = ctx.store.uploadedFiles.find((f) => f.id === nextDocumentFileId);
        if (!file || !canAssociateTenantDocument(user, tenant, file)) {
          return res.status(403).json({ error: 'Only your own uploaded ID documents can be assigned to a tenant' });
        }
      }

      if (documentChanged) {
        const prevId = parseUploadedFileId(tenant.idDocumentUrl);
        if (prevId !== null) {
          const prevFile = ctx.store.uploadedFiles.find((f) => f.id === prevId && f.tenantId === tenant.id);
          if (prevFile) prevFile.tenantId = null;
        }
        if (nextDocumentFileId !== null) {
          const nextFile = ctx.store.uploadedFiles.find((f) => f.id === nextDocumentFileId);
          if (nextFile) nextFile.tenantId = tenant.id;
        }
      }

      tenant.name = d.name;
      if (d.phone) tenant.phone = d.phone.replace(/\D/g, '').slice(-10);
      if (d.photoUrl !== undefined) tenant.photoUrl = d.photoUrl || null;
      if (d.dateOfBirth !== undefined) tenant.dateOfBirth = d.dateOfBirth || null;
      tenant.occupation = d.occupation || tenant.occupation;
      tenant.companyOrCollege = d.companyOrCollege ?? '';
      tenant.permanentAddress = d.permanentAddress ?? '';
      tenant.emergencyContactName = d.emergencyContactName ?? '';
      tenant.emergencyContactRelation = d.emergencyContactRelation ?? tenant.emergencyContactRelation;
      tenant.emergencyContactPhone = d.emergencyContactPhone
        ? d.emergencyContactPhone.replace(/\D/g, '').slice(-10)
        : '';
      tenant.idType = d.idType || tenant.idType;
      tenant.idNumberMasked = d.idNumberMasked ?? '';
      if (d.idDocumentUrl !== undefined) tenant.idDocumentUrl = d.idDocumentUrl;
      tenant.updatedAt = ctx.clock.now();

      return res.json({ tenant });
    }
  );

  tenantsRouter.patch(
    '/:id/kyc-status',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const tenantId = Number(req.params.id);
      const status = String(req.body?.status || '').toUpperCase();
      if (!['VERIFIED', 'PENDING', 'REJECTED'].includes(status)) {
        return res.status(400).json({ error: 'Invalid KYC status' });
      }
      const tenant = ctx.store.tenants.find(
        (t) => t.id === tenantId && t.organizationId === user.organizationId && t.deletedAt === null
      );
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      if (!canAccessProperty(user, tenant.propertyId)) return res.status(403).json({ error: 'Access denied' });

      tenant.kycVerifiedStatus = status;
      tenant.updatedAt = ctx.clock.now();
      ctx.logAudit({
        user,
        action: 'TENANT_KYC_STATUS_UPDATED',
        entityType: 'TENANT',
        entityId: tenant.id,
        metadata: { kycVerifiedStatus: status },
      });
      return res.json({ tenant });
    }
  );

  tenantsRouter.patch(
    '/:id/move-out-requests/:requestId',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const tenantId = Number(req.params.id);
      const requestId = Number(req.params.requestId);
      const parsed = ownerMoveOutReviewSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid review update' });
      }
      const tenant = ctx.store.tenants.find(
        (t) => t.id === tenantId && t.organizationId === user.organizationId
      );
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      if (!canAccessProperty(user, tenant.propertyId)) return res.status(403).json({ error: 'Access denied' });

      const moveOutReq = ctx.store.moveOutRequests.find(
        (m) => m.id === requestId && m.tenantId === tenant.id && m.organizationId === user.organizationId
      );
      if (!moveOutReq) return res.status(404).json({ error: 'Move-out request not found' });

      const now = ctx.clock.now();
      moveOutReq.status = parsed.data.status;
      moveOutReq.ownerNote = parsed.data.ownerNote || '';
      moveOutReq.reviewedByUserId = user.id;
      moveOutReq.reviewedAt = now;
      moveOutReq.updatedAt = now;

      if (parsed.data.status === 'REJECTED' && tenant.status === 'NOTICE') {
        tenant.status = 'ACTIVE';
        tenant.leaveDate = null;
        tenant.updatedAt = now;
      }
      return res.json({ moveOutRequest: moveOutReq });
    }
  );

  tenantsRouter.post(
    '/:id/transfer',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const tenantId = Number(req.params.id);
      const parsed = transferTenantSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid transfer details' });
      }
      const tenant = ctx.store.tenants.find(
        (t) => t.id === tenantId && t.organizationId === user.organizationId && t.deletedAt === null
      );
      if (!tenant) return res.status(404).json({ error: 'Tenant not found.' });
      if (!canAccessProperty(user, tenant.propertyId)) return res.status(403).json({ error: 'Access denied.' });
      if (tenant.status === 'LEFT') return res.status(409).json({ error: 'A checked-out tenant cannot be transferred.' });

      const targetBed = ctx.store.beds.find(
        (b) => b.id === parsed.data.targetBedId && b.organizationId === user.organizationId
      );
      if (!targetBed) return res.status(404).json({ error: 'The target bed was not found.' });
      if (!canAccessProperty(user, targetBed.propertyId)) return res.status(403).json({ error: 'Access denied.' });
      if (tenant.bedId === targetBed.id) return res.status(409).json({ error: 'Tenant is already assigned to this bed.' });

      const sourceProp = ctx.store.properties.find((p) => p.id === tenant.propertyId && p.deletedAt === null);
      const targetProp = ctx.store.properties.find((p) => p.id === targetBed.propertyId && p.deletedAt === null);
      if (!sourceProp || !targetProp) return res.status(404).json({ error: 'Property not found.' });
      if (!isLogbookAutomationActive(sourceProp) || !isLogbookAutomationActive(targetProp)) {
        return res.status(409).json({ error: 'Activate both property logbooks before transferring a tenant.' });
      }
      if (targetBed.status !== 'VACANT') {
        return res.status(409).json({ error: 'The target bed is no longer available.' });
      }

      const fromPropertyId = tenant.propertyId;
      const fromBedId = tenant.bedId;
      const now = ctx.clock.now();
      const sourceBed = fromBedId ? ctx.store.beds.find((b) => b.id === fromBedId) : undefined;

      ctx.store.updateTenantBed(tenant.id, targetBed.propertyId, targetBed.id, now);
      if (sourceBed && sourceBed.status === 'OCCUPIED') {
        sourceBed.status = 'VACANT';
        sourceBed.updatedAt = now;
      }
      targetBed.status = 'OCCUPIED';
      targetBed.updatedAt = now;

      ctx.logAudit({
        user,
        action: 'TENANT_TRANSFERRED',
        entityType: 'TENANT',
        entityId: tenant.id,
        metadata: {
          fromPropertyId,
          fromBedId,
          toPropertyId: targetBed.propertyId,
          toBedId: targetBed.id,
          invoiceAndPaymentRecordsReassigned: false,
        },
      });

      return res.json({
        tenant,
        transfer: {
          fromPropertyId,
          fromBedId,
          toPropertyId: targetBed.propertyId,
          toBedId: targetBed.id,
        },
      });
    }
  );

  tenantsRouter.post(
    '/:id/move-out',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const tenantId = Number(req.params.id);
      const parsed = moveOutTenantSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid move-out details' });
      }
      const tenant = ctx.store.tenants.find(
        (t) => t.id === tenantId && t.organizationId === user.organizationId && t.deletedAt === null
      );
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      if (!canAccessProperty(user, tenant.propertyId)) return res.status(403).json({ error: 'Access denied' });
      if (tenant.status === 'LEFT') {
        return res.status(409).json({ error: 'This tenant has already been checked out.' });
      }

      const todayStr = ctx.clock.utcYmd();
      const tenantInvoices = ctx.store.invoices.filter(
        (i) => i.tenantId === tenant.id && i.organizationId === user.organizationId
      );
      const unpaidBalance = tenantInvoices.reduce((sum, inv) => {
        const payments = ctx.store.payments.filter(
          (p) => p.invoiceId === inv.id && p.organizationId === user.organizationId && p.approvalStatus === 'APPROVED'
        );
        return sum + reconcileInvoiceWithPayments(inv, payments, todayStr).balanceDue;
      }, 0);

      const settlement = calculateDepositSettlement({
        securityDeposit: tenant.securityDeposit,
        unpaidInvoicesBalance: unpaidBalance,
        damageOrNoticeDeductions: parsed.data.depositDeductions,
      });

      const now = ctx.clock.now();
      tenant.status = 'LEFT';
      tenant.leaveDate = parsed.data.leaveDate;
      tenant.depositStatus = parsed.data.depositStatus;
      tenant.depositDeductions = parsed.data.depositDeductions;
      tenant.depositSettlementNote = parsed.data.depositSettlementNote;
      tenant.updatedAt = now;

      if (tenant.bedId) {
        const bed = ctx.store.beds.find((b) => b.id === tenant.bedId && b.organizationId === user.organizationId);
        if (bed && bed.status === 'OCCUPIED') {
          bed.status = 'VACANT';
          bed.updatedAt = now;
        }
      }

      for (const reqItem of ctx.store.moveOutRequests) {
        if (
          reqItem.tenantId === tenant.id &&
          reqItem.organizationId === user.organizationId &&
          (reqItem.status === 'SUBMITTED' || reqItem.status === 'UNDER_REVIEW')
        ) {
          reqItem.status = 'APPROVED';
          reqItem.reviewedByUserId = user.id;
          reqItem.reviewedAt = now;
          reqItem.updatedAt = now;
        }
      }

      ctx.logAudit({
        user,
        action: 'TENANT_MOVED_OUT',
        entityType: 'TENANT',
        entityId: tenant.id,
        metadata: {
          leaveDate: parsed.data.leaveDate,
          netRefundable: settlement.netRefundable,
          depositStatus: parsed.data.depositStatus,
        },
      });

      return res.json({ tenant, settlement });
    }
  );

  // ---------- TENANT PORTAL /api/tenant ----------
  function buildPastStaysPayload(pastTenants: TenantRecord[]) {
    const todayStr = ctx.clock.utcYmd();
    return pastTenants.map((t) => {
      const prop = ctx.store.properties.find((p) => p.id === t.propertyId);
      const bed = t.bedId ? ctx.store.beds.find((b) => b.id === t.bedId) : undefined;
      const room = bed ? ctx.store.rooms.find((r) => r.id === bed.roomId) : undefined;
      const stayPayments = ctx.store.payments.filter((p) => p.tenantId === t.id);
      const reversedIds = new Set(ctx.store.paymentReversals.map((r) => r.originalPaymentId));
      const stayInvoices = ctx.store.invoices
        .filter((i) => i.tenantId === t.id)
        .map((i) => {
          const reconciled = reconcileInvoiceWithPayments(
            i,
            stayPayments.filter((p) => p.invoiceId === i.id),
            todayStr
          );
          return {
            ...i,
            paidAmount: reconciled.paidAmount,
            status: reconciled.status,
            balanceDue: reconciled.balanceDue,
            approvedPaymentCount: reconciled.approvedCount,
            periodLabel: formatMonthYear(i.periodMonth, i.periodYear),
          };
        });
      return {
        stayId: t.id,
        status: t.status,
        joinDate: t.joinDate,
        leaveDate: t.leaveDate,
        monthlyRent: t.monthlyRent,
        securityDeposit: t.securityDeposit,
        depositStatus: t.depositStatus,
        depositDeductions: t.depositDeductions,
        depositSettlementNote: t.depositSettlementNote,
        propertyName: prop?.name || 'Previous Hostel',
        propertyAddress: prop ? `${prop.address}, ${prop.locality}, ${prop.city}` : '',
        roomNumber: room?.roomNumber || '',
        roomType: room?.roomType || '',
        bedLabel: bed?.bedLabel || '',
        invoices: stayInvoices,
        payments: stayPayments.map((p) => ({ ...p, isReversed: reversedIds.has(p.id) })),
      };
    });
  }

  tenantPortalRouter.get('/overview', ctx.requireAuth, ctx.requireRole('TENANT'), (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const { activeTenant, pastTenants } = resolveAllTenantStays(user);
    const pastStays = buildPastStaysPayload(pastTenants);

    if (!activeTenant) {
      const latestAny = pastTenants[0] || null;
      return res.json({
        hasActiveStay: false,
        unassigned: pastTenants.length === 0,
        isPastStay: pastTenants.length > 0,
        userProfile: {
          name: user.name,
          email: user.email,
          phone: user.phone || '',
          photoUrl: user.photoUrl || latestAny?.photoUrl || null,
        },
        tenant: null,
        organization: null,
        property: null,
        bed: null,
        room: null,
        invoices: [],
        payments: [],
        complaints: [],
        notices: [],
        moveOutRequests: [],
        pastStays,
      });
    }

    const org = ctx.store.organizations.find((o) => o.id === activeTenant.organizationId) || null;
    const prop = ctx.store.properties.find((p) => p.id === activeTenant.propertyId) || null;
    const bed = activeTenant.bedId ? ctx.store.beds.find((b) => b.id === activeTenant.bedId) || null : null;
    const room = bed ? ctx.store.rooms.find((r) => r.id === bed.roomId) || null : null;
    const tenantInvoices = ctx.store.invoices.filter(
      (i) => i.tenantId === activeTenant.id && i.organizationId === activeTenant.organizationId
    );
    const tenantPayments = ctx.store.payments.filter(
      (p) => p.tenantId === activeTenant.id && p.organizationId === activeTenant.organizationId
    );
    const reversedIds = new Set(
      ctx.store.paymentReversals
        .filter((r) => r.organizationId === activeTenant.organizationId)
        .map((r) => r.originalPaymentId)
    );
    const tenantComplaints = ctx.store.complaints.filter(
      (c) => c.tenantId === activeTenant.id && c.organizationId === activeTenant.organizationId
    );
    const tenantComplaintIds = new Set(tenantComplaints.map((c) => c.id));
    // Strictly scoped complaint comments (F12)
    const comments = ctx.store.complaintComments.filter(
      (cm) => cm.organizationId === activeTenant.organizationId && tenantComplaintIds.has(cm.complaintId)
    );
    const tenantNotices = ctx.store.notices
      .filter(
        (n) =>
          n.organizationId === activeTenant.organizationId &&
          n.archivedAt === null &&
          (n.propertyId === null || n.propertyId === activeTenant.propertyId)
      )
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.getTime() - a.createdAt.getTime());

    const todayStr = ctx.clock.utcYmd();
    const { linkCodeHash: _lch, ...safeActiveTenant } = activeTenant;
    void _lch;

    return res.json({
      hasActiveStay: true,
      unassigned: false,
      isPastStay: false,
      userProfile: {
        name: user.name,
        email: user.email,
        phone: user.phone || '',
        photoUrl: user.photoUrl || activeTenant.photoUrl || null,
      },
      tenant: safeActiveTenant,
      organization: org
        ? {
            name: org.name,
            upiId: org.upiId,
            upiPayeeName: org.upiPayeeName,
            phone: org.phone,
            email: org.email,
            address: org.address,
            noticePeriodDays: org.noticePeriodDays,
            bankDetails: org.bankDetails || '',
            paymentInstructions: org.paymentInstructions || '',
          }
        : null,
      property: prop
        ? {
            id: prop.id,
            name: prop.name,
            address: prop.address,
            locality: prop.locality,
            city: prop.city,
            contactName: prop.contactName,
            contactPhone: prop.contactPhone,
          }
        : null,
      bed,
      room,
      invoices: tenantInvoices.map((i) => {
        const reconciled = reconcileInvoiceWithPayments(
          i,
          tenantPayments.filter((p) => p.invoiceId === i.id),
          todayStr
        );
        return {
          ...i,
          paidAmount: reconciled.paidAmount,
          status: reconciled.status,
          balanceDue: reconciled.balanceDue,
          approvedPaymentCount: reconciled.approvedCount,
          periodLabel: formatMonthYear(i.periodMonth, i.periodYear),
        };
      }),
      payments: tenantPayments.map((p) => ({ ...p, isReversed: reversedIds.has(p.id) })),
      complaints: tenantComplaints.map((c) => ({
        ...c,
        comments: comments.filter((cm) => cm.complaintId === c.id),
      })),
      notices: tenantNotices,
      moveOutRequests: ctx.store.moveOutRequests.filter(
        (m) => m.tenantId === activeTenant.id && m.organizationId === activeTenant.organizationId
      ),
      pastStays,
    });
  });

  tenantPortalRouter.patch('/profile', ctx.requireAuth, ctx.requireRole('TENANT'), (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const parsed = updateTenantProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile details' });
    }
    const d = parsed.data;
    const { activeTenant, pastTenants } = resolveAllTenantStays(user);
    const tenant = activeTenant ?? pastTenants[0] ?? null;

    if (!tenant && d.idDocumentUrl) {
      return res.status(404).json({ error: 'No tenant record is available for this ID document' });
    }

    const documentChanged = Boolean(tenant && d.idDocumentUrl !== undefined && d.idDocumentUrl !== tenant.idDocumentUrl);
    const nextDocumentUrl = d.idDocumentUrl || null;
    let nextDocumentFileId: number | null = null;
    if (documentChanged && nextDocumentUrl) {
      nextDocumentFileId = parseUploadedFileId(nextDocumentUrl);
      if (nextDocumentFileId === null || !tenant) {
        return res.status(400).json({ error: 'ID documents must be uploaded before they can be assigned' });
      }
      const file = ctx.store.uploadedFiles.find((f) => f.id === nextDocumentFileId);
      if (!file || !canAssociateTenantDocument(user, tenant, file)) {
        return res.status(403).json({ error: 'You can only assign your own uploaded ID documents' });
      }
    }

    if (tenant && tenant.kycVerifiedStatus === 'VERIFIED') {
      const idTypeChanged = d.idType && d.idType !== tenant.idType;
      const idNumberChanged = (d.idNumberMasked ?? '') !== (tenant.idNumberMasked ?? '');
      const idDocChanged = d.idDocumentUrl !== undefined && d.idDocumentUrl !== tenant.idDocumentUrl;
      if (idTypeChanged || idNumberChanged || idDocChanged) {
        return res.status(403).json({
          error: 'Your KYC verification is already marked Verified. Contact your hostel owner to update verified ID details.',
        });
      }
    }

    const now = ctx.clock.now();
    const dbUser = ctx.store.users.find((u) => u.id === user.id)!;
    const cleanPhone = d.phone ? d.phone.replace(/\D/g, '').slice(-10) : dbUser.phone;
    dbUser.name = d.name;
    if (cleanPhone) dbUser.phone = cleanPhone;
    if (d.photoUrl !== undefined) dbUser.photoUrl = d.photoUrl || null;
    dbUser.updatedAt = now;

    if (!tenant) {
      return res.json({
        userProfile: {
          name: dbUser.name,
          email: dbUser.email,
          phone: dbUser.phone || '',
          photoUrl: dbUser.photoUrl,
        },
        tenant: null,
      });
    }

    if (
      tenant.kycVerifiedStatus === 'REJECTED' &&
      ((d.idDocumentUrl && d.idDocumentUrl !== tenant.idDocumentUrl) ||
        (d.idNumberMasked && d.idNumberMasked !== tenant.idNumberMasked))
    ) {
      tenant.kycVerifiedStatus = 'PENDING';
    }

    if (documentChanged) {
      const prevId = parseUploadedFileId(tenant.idDocumentUrl);
      if (prevId !== null) {
        const prevFile = ctx.store.uploadedFiles.find((f) => f.id === prevId && f.tenantId === tenant.id);
        if (prevFile) prevFile.tenantId = null;
      }
      if (nextDocumentFileId !== null) {
        const nextFile = ctx.store.uploadedFiles.find((f) => f.id === nextDocumentFileId);
        if (nextFile) nextFile.tenantId = tenant.id;
      }
    }

    tenant.name = d.name;
    if (cleanPhone) tenant.phone = cleanPhone;
    if (d.photoUrl !== undefined) tenant.photoUrl = d.photoUrl || null;
    if (d.dateOfBirth !== undefined) tenant.dateOfBirth = d.dateOfBirth || null;
    tenant.occupation = d.occupation || tenant.occupation || 'Resident';
    tenant.companyOrCollege = d.companyOrCollege ?? '';
    tenant.permanentAddress = d.permanentAddress ?? '';
    tenant.emergencyContactName = d.emergencyContactName ?? '';
    tenant.emergencyContactRelation = d.emergencyContactRelation ?? '';
    tenant.emergencyContactPhone = d.emergencyContactPhone
      ? d.emergencyContactPhone.replace(/\D/g, '').slice(-10)
      : '';
    tenant.idType = d.idType || tenant.idType || 'Aadhaar';
    tenant.idNumberMasked = d.idNumberMasked ?? '';
    if (d.idDocumentUrl !== undefined) tenant.idDocumentUrl = d.idDocumentUrl;
    tenant.updatedAt = now;

    return res.json({ tenant });
  });

  tenantPortalRouter.post(
    '/payments',
    ctx.requireAuth,
    ctx.requireRole('TENANT'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const { activeTenant: tenant } = resolveAllTenantStays(user);
      if (!tenant) return res.status(404).json({ error: 'No active hostel stay found' });

      const parsed = tenantUpiSubmissionSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid UPI submission' });
      }
      const d = parsed.data;
      const dupKey = ctx.store.payments.find(
        (p) => p.organizationId === tenant.organizationId && p.idempotencyKey === d.idempotencyKey
      );
      if (dupKey) {
        return res.status(409).json({ error: 'Duplicate payment proof submission detected.' });
      }

      const invoice = ctx.store.invoices.find(
        (i) =>
          i.id === d.invoiceId &&
          i.tenantId === tenant.id &&
          i.organizationId === tenant.organizationId
      );
      if (!invoice) return res.status(404).json({ error: 'Invoice not found for your account' });

      const invPayments = ctx.store.payments.filter(
        (p) => p.invoiceId === invoice.id && p.organizationId === tenant.organizationId
      );
      const paidAmount = computeApprovedPaidAmount(invPayments);
      const balanceDue = Math.max(0, invoice.amount - paidAmount);
      if (balanceDue <= 0) {
        return res.status(400).json({ error: 'This invoice has already been paid in full.' });
      }
      if (d.amount > balanceDue) {
        return res.status(400).json({
          error: `Submitted amount exceeds remaining balance of ₹${balanceDue.toLocaleString('en-IN')}.`,
        });
      }

      const normalizedRef = d.reference.trim().toLowerCase();
      const dupUtr = invPayments.some(
        (p) =>
          (p.approvalStatus === 'PENDING_APPROVAL' || p.approvalStatus === 'APPROVED') &&
          p.reference.trim().toLowerCase() === normalizedRef
      );
      if (dupUtr) {
        return res.status(409).json({
          error: 'This UPI/UTR reference has already been submitted for this invoice.',
        });
      }

      const now = ctx.clock.now();
      const payment = ctx.store.insertPayment({
        organizationId: tenant.organizationId,
        invoiceId: invoice.id,
        tenantId: tenant.id,
        amount: d.amount,
        source: 'NORMAL',
        method: 'UPI',
        paymentChannelType: 'MANUAL',
        gatewayOrderId: null,
        reference: d.reference,
        screenshotUrl: d.screenshotUrl || null,
        approvalStatus: 'PENDING_APPROVAL',
        paidAt: ctx.clock.utcYmd(),
        recordedByUserId: null,
        idempotencyKey: d.idempotencyKey,
        notes: d.notes || 'Submitted by resident via Student Portal',
        createdAt: now,
        updatedAt: now,
      });

      return res.status(201).json({
        payment,
        message: 'UPI payment proof submitted for owner verification.',
      });
    }
  );

  tenantPortalRouter.post(
    '/complaints',
    ctx.requireAuth,
    ctx.requireRole('TENANT'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const { activeTenant: tenant } = resolveAllTenantStays(user);
      if (!tenant) return res.status(404).json({ error: 'No active hostel stay found' });
      const parsed = createComplaintSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid complaint' });
      }
      const now = ctx.clock.now();
      const complaint = {
        id: ctx.store.nextId('complaints'),
        organizationId: tenant.organizationId,
        propertyId: tenant.propertyId,
        tenantId: tenant.id,
        title: parsed.data.title,
        category: parsed.data.category,
        description: parsed.data.description,
        photoUrl: parsed.data.photoUrl || null,
        priority: parsed.data.priority,
        status: 'OPEN' as const,
        assignedToUserId: null,
        resolvedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      ctx.store.complaints.push(complaint);
      return res.status(201).json({ complaint });
    }
  );

  tenantPortalRouter.post(
    '/complaints/:id/comments',
    ctx.requireAuth,
    ctx.requireRole('TENANT'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const { activeTenant: tenant } = resolveAllTenantStays(user);
      if (!tenant) return res.status(404).json({ error: 'No active hostel stay found' });

      const complaintId = Number(req.params.id);
      const body = String(req.body?.body || '').trim();
      if (body.length < 2) return res.status(400).json({ error: 'Comment text is required' });

      const complaint = ctx.store.complaints.find(
        (c) => c.id === complaintId && c.tenantId === tenant.id
      );
      if (!complaint) return res.status(404).json({ error: 'Complaint not found' });
      if (complaint.status === 'RESOLVED') {
        return res.status(400).json({
          error: 'This complaint is already resolved. Please raise a new complaint if you still need assistance.',
        });
      }

      const comment = {
        id: ctx.store.nextId('complaintComments'),
        organizationId: tenant.organizationId,
        complaintId,
        authorUserId: user.id,
        authorName: tenant.name,
        authorRole: 'TENANT',
        body,
        createdAt: ctx.clock.now(),
      };
      ctx.store.complaintComments.push(comment);
      return res.status(201).json({ comment });
    }
  );

  tenantPortalRouter.post(
    '/move-out-request',
    ctx.requireAuth,
    ctx.requireRole('TENANT'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const { activeTenant: tenant } = resolveAllTenantStays(user);
      if (!tenant) return res.status(404).json({ error: 'No active hostel stay found' });
      if (tenant.status === 'LEFT') {
        return res.status(400).json({ error: 'You have already moved out of this stay.' });
      }
      const parsed = studentMoveOutRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid move-out request' });
      }
      const existingPending = ctx.store.moveOutRequests.find(
        (m) => m.tenantId === tenant.id && (m.status === 'SUBMITTED' || m.status === 'UNDER_REVIEW')
      );
      if (existingPending) {
        return res.status(409).json({
          error: 'You already have an active move-out request under review by your hostel owner.',
        });
      }

      const now = ctx.clock.now();
      const createdRequest = {
        id: ctx.store.nextId('moveOutRequests'),
        organizationId: tenant.organizationId,
        propertyId: tenant.propertyId,
        tenantId: tenant.id,
        requestedLeaveDate: parsed.data.requestedLeaveDate,
        reason: parsed.data.reason,
        notes: parsed.data.notes || '',
        status: 'SUBMITTED' as const,
        ownerNote: '',
        reviewedByUserId: null,
        reviewedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      ctx.store.moveOutRequests.push(createdRequest);

      if (tenant.status === 'ACTIVE') tenant.status = 'NOTICE';
      tenant.leaveDate = parsed.data.requestedLeaveDate;
      tenant.noticeRequestedAt = ctx.clock.utcYmd();
      tenant.updatedAt = now;

      ctx.logAudit({
        user,
        action: 'STUDENT_MOVE_OUT_REQUESTED',
        entityType: 'TENANT',
        entityId: tenant.id,
        metadata: { requestId: createdRequest.id, requestedLeaveDate: parsed.data.requestedLeaveDate },
      });

      return res.status(201).json({
        moveOutRequest: createdRequest,
        tenant,
        message: 'Move-out request submitted for owner review. Your bed remains assigned until move-out is finalized.',
      });
    }
  );

  tenantPortalRouter.get(
    '/invoices/:id/receipt.pdf',
    ctx.requireAuth,
    ctx.requireRole('TENANT'),
    async (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const { allStays } = resolveAllTenantStays(user);
      if (allStays.length === 0) return res.status(404).json({ error: 'Tenant profile not found' });

      const invoiceId = Number(req.params.id);
      const stayIds = new Set(allStays.map((s) => s.id));
      const invoice = ctx.store.invoices.find(
        (i) => i.id === invoiceId && stayIds.has(i.tenantId)
      );
      if (!invoice) return res.status(404).json({ error: 'Invoice not found' });

      const stayTenant = allStays.find((s) => s.id === invoice.tenantId) || allStays[0]!;
      const org = ctx.store.organizations.find((o) => o.id === stayTenant.organizationId);
      const prop = ctx.store.properties.find((p) => p.id === invoice.propertyId);
      const invPayments = ctx.store.payments.filter(
        (p) => p.invoiceId === invoice.id && p.approvalStatus === 'APPROVED'
      );
      const todayStr = ctx.clock.utcYmd();
      const reconciled = reconcileInvoiceWithPayments(invoice, invPayments, todayStr);
      if (!canDownloadInvoiceReceipt({ paidAmount: reconciled.paidAmount, approvedCount: reconciled.approvedCount })) {
        return res.status(400).json({
          error: 'Receipt cannot be downloaded because no verified payment has been recorded for this invoice yet.',
        });
      }

      const bed = stayTenant.bedId ? ctx.store.beds.find((b) => b.id === stayTenant.bedId) : undefined;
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
        tenantName: stayTenant.name,
        tenantPhone: stayTenant.phone || stayTenant.email || 'Not provided',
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

  // Tenant in-app notifications (F9 / F12)
  tenantPortalRouter.get(
    '/notifications',
    ctx.requireAuth,
    ctx.requireRole('TENANT'),
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const items = ctx.store.inAppNotifications
        .filter((n) => n.userId === user.id && n.organizationId === user.organizationId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const unreadCount = items.filter((n) => n.status === 'UNREAD').length;
      return res.json({ notifications: items, unreadCount });
    }
  );

  tenantPortalRouter.patch(
    '/notifications/:id/read',
    ctx.requireAuth,
    ctx.requireRole('TENANT'),
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const id = Number(req.params.id);
      const item = ctx.store.inAppNotifications.find(
        (n) => n.id === id && n.userId === user.id && n.organizationId === user.organizationId
      );
      if (!item) return res.status(404).json({ error: 'Notification not found' });
      const now = ctx.clock.now();
      item.status = 'READ';
      item.readAt = now;
      if (item.outboxId) {
        const outbox = ctx.store.notificationOutbox.find((o) => o.id === item.outboxId);
        if (outbox) {
          outbox.status = 'READ';
          outbox.readAt = now;
          outbox.updatedAt = now;
        }
      }
      return res.json({ notification: item });
    }
  );

  tenantPortalRouter.post(
    '/notifications/read-all',
    ctx.requireAuth,
    ctx.requireRole('TENANT'),
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const now = ctx.clock.now();
      let updatedCount = 0;
      for (const item of ctx.store.inAppNotifications) {
        if (item.userId === user.id && item.organizationId === user.organizationId && item.status === 'UNREAD') {
          item.status = 'READ';
          item.readAt = now;
          updatedCount += 1;
        }
      }
      return res.json({ ok: true, updatedCount });
    }
  );

  tenantPortalRouter.post('/link-code', ctx.requireAuth, ctx.requireRole('TENANT'), (_req, res) =>
    res.status(410).json({ error: 'Tenant record linking now requires an email invitation from the organization.' })
  );

  tenantPortalRouter.post('/link-request', ctx.requireAuth, ctx.requireRole('TENANT'), (_req, res) =>
    res.status(410).json({ error: 'Tenant record linking now requires an email invitation from the organization.' })
  );

  return { tenantsRouter, tenantPortalRouter };
}
