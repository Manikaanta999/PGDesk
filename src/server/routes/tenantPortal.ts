import { Router } from 'express';
import { and, desc, eq, gt, inArray, isNull, ne, or } from 'drizzle-orm';
import { db, schema } from '../../db/index.ts';
import {
  canDownloadInvoiceReceipt,
  computeApprovedPaidAmount,
  computeResidentDueBreakdown,
  reconcileInvoiceWithPayments,
} from '../../lib/billing.ts';
import { formatDateIN, formatMonthYear } from '../../lib/format.ts';
import { generateReceiptPdfBytes } from '../../lib/pdfReceipt.ts';
import { splitActiveAndPastStays } from '../../lib/studentPortalHelpers.ts';
import { resolveOrganizationPaymentMethods } from '../../lib/upiPayment.ts';
import {
  createComplaintSchema,
  studentDisputePaymentSchema,
  studentMoveOutRequestSchema,
  tenantUpiSubmissionSchema,
  updateTenantProfileSchema,
} from '../../lib/validation.ts';
import { formatStudentConfirmationLabel } from '../../lib/paymentConfirmation.ts';
import { loadSignatureImageBytesForReceipt } from '../paymentConfirmation.ts';
import {
  canAssociateTenantDocument,
  canAttachUploadedFileReference,
  isUploadedFileReference,
  parseUploadedFileId,
} from './authorization.ts';
import { AuthRequest, requireAuth, requireRole } from '../../middleware/auth.ts';
import { ensureOrgCurrentMonthBillingIfDue } from '../autoBillingCatchup.ts';
import { logAudit, recordAuditTx } from '../audit.ts';
import {
  canonicalizeUtrReference,
  findOrgPaymentConflict,
  normalizePaymentReference,
  normalizePaymentScreenshotRef,
  normalizePaymentScreenshotSha256,
  resolveUploadedScreenshotSha256,
} from '../paymentDeduplication.ts';
import { enqueueOutboxNotificationSafe } from '../transactionalOutbox.ts';
import { logServerError } from '../safeLogger.ts';
import {
  acquireAdvisoryLockIfSupported,
  buildConflictPayload,
  extractRequestIdempotencyKey,
  isPgUniqueViolation,
  normalizeComparableText,
} from '../utils/duplicatePrevention.ts';

export async function fetchScopedComplaintComments(
  organizationId: number,
  complaintIds: number[],
  database: Pick<typeof db, 'select'> = db
): Promise<Array<typeof schema.complaintComments.$inferSelect>> {
  if (complaintIds.length === 0) {
    return [];
  }
  return database
    .select()
    .from(schema.complaintComments)
    .where(
      and(
        eq(schema.complaintComments.organizationId, organizationId),
        inArray(schema.complaintComments.complaintId, complaintIds)
      )
    )
    .orderBy(schema.complaintComments.createdAt);
}

function normalizePhone10(raw: string | null | undefined): string {
  const digits = (raw || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  return digits.slice(-10);
}

async function resolveAllTenantStays(
  user: NonNullable<AuthRequest['user']>,
  database: typeof db = db
) {
  // Strictly load ONLY records explicitly linked to this userId (never auto-claim by email or phone)
  const allStays = await database
    .select()
    .from(schema.tenants)
    .where(and(eq(schema.tenants.userId, user.id), isNull(schema.tenants.deletedAt)))
    .orderBy(desc(schema.tenants.createdAt));

  const { activeStay, pastStays } = splitActiveAndPastStays(allStays);

  if (activeStay && activeStay.organizationId !== user.organizationId) {
    await database
      .update(schema.users)
      .set({
        organizationId: activeStay.organizationId,
        assignedPropertyIds: [activeStay.propertyId],
        updatedAt: new Date(),
      })
      .where(eq(schema.users.id, user.id));
  }

  return {
    activeTenant: activeStay,
    pastTenants: pastStays,
    allStays,
  };
}

async function buildPastStaysPayload(
  pastTenants: Array<typeof schema.tenants.$inferSelect>,
  database: typeof db = db
) {
  if (pastTenants.length === 0) return [];

  const pastTenantIds = pastTenants.map((t) => t.id);
  const pastPropIds = Array.from(new Set(pastTenants.map((t) => t.propertyId)));
  const pastBedIds = Array.from(new Set(pastTenants.map((t) => t.bedId).filter((id): id is number => Boolean(id))));

  const [pastProps, pastBeds, pastInvoices, pastPayments] = await Promise.all([
    database.select().from(schema.properties).where(inArray(schema.properties.id, pastPropIds)),
    pastBedIds.length > 0
      ? database.select().from(schema.beds).where(inArray(schema.beds.id, pastBedIds))
      : Promise.resolve([]),
    database
      .select()
      .from(schema.invoices)
      .where(inArray(schema.invoices.tenantId, pastTenantIds))
      .orderBy(desc(schema.invoices.periodYear), desc(schema.invoices.periodMonth)),
    database
      .select()
      .from(schema.payments)
      .where(inArray(schema.payments.tenantId, pastTenantIds))
      .orderBy(desc(schema.payments.createdAt)),
  ]);

  const pastRoomIds = Array.from(new Set(pastBeds.map((b) => b.roomId)));
  const pastRooms =
    pastRoomIds.length > 0
      ? await database.select().from(schema.rooms).where(inArray(schema.rooms.id, pastRoomIds))
      : [];

  const propMap = new Map(pastProps.map((p) => [p.id, p]));
  const bedMap = new Map(pastBeds.map((b) => [b.id, b]));
  const roomMap = new Map(pastRooms.map((r) => [r.id, r]));
  const todayStr = new Date().toISOString().slice(0, 10);

  return pastTenants.map((t) => {
    const prop = propMap.get(t.propertyId);
    const bed = t.bedId ? bedMap.get(t.bedId) : undefined;
    const room = bed ? roomMap.get(bed.roomId) : undefined;
    const stayPayments = pastPayments.filter((p) => p.tenantId === t.id);
    const stayInvoices = pastInvoices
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
      payments: stayPayments,
    };
  });
}

function stripSensitiveTenantFields<T extends { linkCodeHash?: unknown }>(
  tenant: T
): Omit<T, 'linkCodeHash'> {
  const { linkCodeHash: _lch, ...safeTenant } = tenant;
  return safeTenant;
}

export interface TenantPortalDeps {
  db?: typeof db;
  authenticate?: import('express').RequestHandler;
  auditLogger?: typeof logAudit;
}

export function createTenantPortalRouter(deps: TenantPortalDeps = {}): Router {
  const database = deps.db ?? db;
  const authenticate = deps.authenticate ?? requireAuth;
  const auditLogger = deps.auditLogger ?? logAudit;
  const router = Router();

router.get('/overview', authenticate, requireRole('TENANT'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const { activeTenant, pastTenants } = await resolveAllTenantStays(user, database);
    const pastStays = await buildPastStaysPayload(pastTenants, database);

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

    const effectiveOrgId = activeTenant.organizationId;
    if (database === db) {
      await ensureOrgCurrentMonthBillingIfDue(effectiveOrgId);
    }

    const [
      orgRows,
      propRows,
      bedRows,
      tenantInvoices,
      tenantPayments,
      tenantComplaints,
      tenantNotices,
      tenantMoveOutRequests,
    ] = await Promise.all([
      database.select().from(schema.organizations).where(eq(schema.organizations.id, effectiveOrgId)).limit(1),
      database
        .select()
        .from(schema.properties)
        .where(and(eq(schema.properties.id, activeTenant.propertyId), eq(schema.properties.organizationId, effectiveOrgId)))
        .limit(1),
      activeTenant.bedId
        ? database
            .select()
            .from(schema.beds)
            .where(and(eq(schema.beds.id, activeTenant.bedId), eq(schema.beds.organizationId, effectiveOrgId)))
            .limit(1)
        : Promise.resolve([]),
      database
        .select()
        .from(schema.invoices)
        .where(and(eq(schema.invoices.tenantId, activeTenant.id), eq(schema.invoices.organizationId, effectiveOrgId)))
        .orderBy(desc(schema.invoices.periodYear), desc(schema.invoices.periodMonth)),
      database
        .select()
        .from(schema.payments)
        .where(and(eq(schema.payments.tenantId, activeTenant.id), eq(schema.payments.organizationId, effectiveOrgId)))
        .orderBy(desc(schema.payments.createdAt)),
      database
        .select()
        .from(schema.complaints)
        .where(and(eq(schema.complaints.tenantId, activeTenant.id), eq(schema.complaints.organizationId, effectiveOrgId)))
        .orderBy(desc(schema.complaints.createdAt)),
      database
        .select()
        .from(schema.notices)
        .where(
          and(
            eq(schema.notices.organizationId, effectiveOrgId),
            isNull(schema.notices.archivedAt),
            or(isNull(schema.notices.propertyId), eq(schema.notices.propertyId, activeTenant.propertyId))
          )
        )
        .orderBy(desc(schema.notices.pinned), desc(schema.notices.createdAt)),
      database
        .select()
        .from(schema.moveOutRequests)
        .where(and(eq(schema.moveOutRequests.tenantId, activeTenant.id), eq(schema.moveOutRequests.organizationId, effectiveOrgId)))
        .orderBy(desc(schema.moveOutRequests.createdAt)),
    ]);

    const bed = bedRows[0] || null;
    let room = null;
    if (bed) {
      const rRows = await database
        .select()
        .from(schema.rooms)
        .where(and(eq(schema.rooms.id, bed.roomId), eq(schema.rooms.organizationId, effectiveOrgId)))
        .limit(1);
      room = rRows[0] || null;
    }

    const complaintIds = tenantComplaints.map((c) => c.id);
    const comments = await fetchScopedComplaintComments(effectiveOrgId, complaintIds, database);

    const org = orgRows[0] || null;
    const prop = propRows[0] || null;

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
      tenant: stripSensitiveTenantFields(activeTenant),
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
            paymentMethods: resolveOrganizationPaymentMethods(org, { activeOnly: true }),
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
      ...(() => {
        const todayStr = new Date().toISOString().slice(0, 10);
        const currentYm = todayStr.slice(0, 7);
        const mapped = tenantInvoices.map((i) => {
          const reconciled = reconcileInvoiceWithPayments(
            i,
            tenantPayments.filter((p) => p.invoiceId === i.id),
            todayStr
          );
          const effectiveStatus =
            i.status === 'PENDING' && reconciled.balanceDue > 0 && todayStr <= i.dueDate
              ? 'PENDING'
              : reconciled.status;
          return {
            ...i,
            paidAmount: reconciled.paidAmount,
            status: effectiveStatus,
            balanceDue: reconciled.balanceDue,
            approvedPaymentCount: reconciled.approvedCount,
            periodLabel: formatMonthYear(i.periodMonth, i.periodYear),
          };
        });
        const dueBreakdown = computeResidentDueBreakdown(
          mapped.map((inv) => ({
            id: inv.id,
            invoiceNumber: inv.invoiceNumber,
            periodYear: inv.periodYear,
            periodMonth: inv.periodMonth,
            periodLabel: inv.periodLabel,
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
            status: activeTenant.status,
            joinDate: activeTenant.joinDate,
            billingMode: prop?.billingMode,
            billingDay: prop?.billingDay,
            asOfDate: todayStr,
          }
        );
        return { invoices: mapped, dueBreakdown };
      })(),
      payments: tenantPayments,
      complaints: tenantComplaints.map((c) => ({
        ...c,
        comments: comments.filter((cm) => cm.complaintId === c.id),
      })),
      notices: tenantNotices,
      moveOutRequests: tenantMoveOutRequests,
      pastStays,
    });
  } catch (err) {
    logServerError('tenant_portal.overview_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to load tenant portal' });
  }
});

router.get('/notifications/inbox', authenticate, requireRole('TENANT'), async (req: AuthRequest, res) => {
  const user = req.user!;
  try {
    const tenants = await database
      .select({ id: schema.tenants.id })
      .from(schema.tenants)
      .where(
        and(
          eq(schema.tenants.userId, user.id),
          eq(schema.tenants.organizationId, user.organizationId),
          isNull(schema.tenants.deletedAt)
        )
      );
    const ids = tenants.map((t) => t.id);
    if (!ids.length) return res.json({ notifications: [], unreadCount: 0 });
    const rows = await database
      .select({
        id: schema.inAppNotifications.id,
        type: schema.inAppNotifications.type,
        title: schema.inAppNotifications.title,
        body: schema.inAppNotifications.body,
        status: schema.inAppNotifications.status,
        linkUrl: schema.inAppNotifications.linkUrl,
        createdAt: schema.inAppNotifications.createdAt,
        readAt: schema.inAppNotifications.readAt,
      })
      .from(schema.inAppNotifications)
      .where(
        and(
          eq(schema.inAppNotifications.organizationId, user.organizationId),
          eq(schema.inAppNotifications.userId, user.id),
          inArray(schema.inAppNotifications.tenantId, ids)
        )
      )
      .orderBy(desc(schema.inAppNotifications.createdAt))
      .limit(100);
    return res.json({ notifications: rows, unreadCount: rows.filter((r) => r.status === 'UNREAD').length });
  } catch (error) {
    logServerError('tenant_portal.notifications_inbox_read_failed', error, { req, res, actorId: user.id, organizationId: user.organizationId });
    return res.status(500).json({ error: 'Inbox is unavailable.' });
  }
});

router.patch('/notifications/inbox/:id/read', authenticate, requireRole('TENANT'), async (req: AuthRequest, res) => {
  const user = req.user!;
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid notification reference.' });
  try {
    const tenants = await database
      .select({ id: schema.tenants.id })
      .from(schema.tenants)
      .where(
        and(
          eq(schema.tenants.userId, user.id),
          eq(schema.tenants.organizationId, user.organizationId),
          isNull(schema.tenants.deletedAt)
        )
      );
    const tenantIds = tenants.map((t) => t.id);
    if (!tenantIds.length) return res.status(404).json({ error: 'Inbox notification not found.' });
    const [row] = await database
      .update(schema.inAppNotifications)
      .set({ status: 'READ', readAt: new Date() })
      .where(
        and(
          eq(schema.inAppNotifications.id, id),
          eq(schema.inAppNotifications.organizationId, user.organizationId),
          eq(schema.inAppNotifications.userId, user.id),
          inArray(schema.inAppNotifications.tenantId, tenantIds)
        )
      )
      .returning({ id: schema.inAppNotifications.id });
    if (!row) return res.status(404).json({ error: 'Inbox notification not found.' });
    return res.json({ ok: true });
  } catch (error) {
    logServerError('tenant_portal.notifications_inbox_mark_read_failed', error, { req, res, actorId: user.id, organizationId: user.organizationId });
    return res.status(500).json({ error: 'Notification could not be marked read.' });
  }
});

router.patch('/profile', authenticate, requireRole('TENANT'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const parsed = updateTenantProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile details' });
    }

    const d = parsed.data;
    const cleanPhone = d.phone ? normalizePhone10(d.phone) : normalizePhone10(user.phone);
    const cleanEmergencyPhone = d.emergencyContactPhone ? normalizePhone10(d.emergencyContactPhone) : '';

    const { activeTenant, pastTenants } = await resolveAllTenantStays(user, database);
    const tenant = activeTenant ?? pastTenants[0] ?? null;

    if (!tenant && d.idDocumentUrl) {
      return res.status(404).json({ error: 'No tenant record is available for this ID document' });
    }

    const documentChanged = Boolean(
      tenant && d.idDocumentUrl !== undefined && d.idDocumentUrl !== tenant.idDocumentUrl
    );
    const nextDocumentUrl = d.idDocumentUrl || null;
    let nextDocumentFileId: number | null = null;
    if (documentChanged && nextDocumentUrl) {
      nextDocumentFileId = parseUploadedFileId(nextDocumentUrl);
      if (nextDocumentFileId === null || !tenant) {
        return res.status(400).json({ error: 'ID documents must be uploaded before they can be assigned' });
      }
    }

    const photoChanged =
      d.photoUrl !== undefined && d.photoUrl !== (tenant?.photoUrl ?? user.photoUrl);
    let nextPhotoFileId: number | null = null;
    if (photoChanged && isUploadedFileReference(d.photoUrl)) {
      nextPhotoFileId = parseUploadedFileId(d.photoUrl);
      if (nextPhotoFileId === null) {
        return res.status(400).json({ error: 'Invalid profile photo file URL' });
      }
    }

    // Protect verified KYC fields from student tampering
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

    if (!tenant) {
      const userUpdateResult = await database.transaction(async (tx) => {
        if (nextPhotoFileId !== null) {
          const [photoFile] = await tx
            .select()
            .from(schema.uploadedFiles)
            .where(eq(schema.uploadedFiles.id, nextPhotoFileId))
            .for('update')
            .limit(1);
          if (
            !photoFile ||
            !canAttachUploadedFileReference(user, photoFile, { allowedTenantId: null })
          ) {
            return { photoDenied: true as const };
          }
        }

        await tx
          .update(schema.users)
          .set({
            name: d.name,
            phone: cleanPhone || user.phone,
            ...(d.photoUrl !== undefined ? { photoUrl: d.photoUrl || null } : {}),
            updatedAt: new Date(),
          })
          .where(eq(schema.users.id, user.id));
        return { photoDenied: false as const };
      });
      if (userUpdateResult.photoDenied) {
        return res.status(403).json({ error: 'You can only assign your own ready uploaded profile photos' });
      }
      return res.json({
        userProfile: {
          name: d.name,
          email: user.email,
          phone: cleanPhone || user.phone || '',
          photoUrl: d.photoUrl !== undefined ? d.photoUrl : user.photoUrl || null,
        },
        tenant: null,
      });
    }

    let nextKycStatus = tenant.kycVerifiedStatus;
    if (
      tenant.kycVerifiedStatus === 'REJECTED' &&
      ((d.idDocumentUrl && d.idDocumentUrl !== tenant.idDocumentUrl) ||
        (d.idNumberMasked && d.idNumberMasked !== tenant.idNumberMasked))
    ) {
      nextKycStatus = 'PENDING';
    }

    const result = await database.transaction(async (tx) => {
      const lockIds = [...new Set([nextDocumentFileId, nextPhotoFileId].filter((fid): fid is number => fid !== null))]
        .sort((a, b) => a - b);
      const lockedFiles = new Map<number, typeof schema.uploadedFiles.$inferSelect>();
      for (const lockId of lockIds) {
        const [lockedFile] = await tx
          .select()
          .from(schema.uploadedFiles)
          .where(eq(schema.uploadedFiles.id, lockId))
          .for('update')
          .limit(1);
        if (lockedFile) {
          lockedFiles.set(lockedFile.id, lockedFile);
        }
      }

      if (nextDocumentFileId !== null) {
        const file = lockedFiles.get(nextDocumentFileId);
        if (!file || !canAssociateTenantDocument(user, tenant, file)) {
          return { denied: true as const, reason: 'doc' as const };
        }
      }
      if (nextPhotoFileId !== null) {
        const photoFile = lockedFiles.get(nextPhotoFileId);
        if (
          !photoFile ||
          !canAttachUploadedFileReference(user, photoFile, { allowedTenantId: tenant.id })
        ) {
          return { denied: true as const, reason: 'photo' as const };
        }
      }

      if (documentChanged) {
        if (nextDocumentFileId !== null) {
          const [associatedFile] = await tx
            .update(schema.uploadedFiles)
            .set({ tenantId: tenant.id })
            .where(
              and(
                eq(schema.uploadedFiles.id, nextDocumentFileId),
                eq(schema.uploadedFiles.organizationId, tenant.organizationId),
                eq(schema.uploadedFiles.ownerUserId, user.id),
                eq(schema.uploadedFiles.isPrivate, true),
                eq(schema.uploadedFiles.status, 'READY'),
                or(isNull(schema.uploadedFiles.tenantId), eq(schema.uploadedFiles.tenantId, tenant.id))
              )
            )
            .returning({ id: schema.uploadedFiles.id });
          if (!associatedFile) {
            return { denied: true as const };
          }
        }

        const previousFileId = parseUploadedFileId(tenant.idDocumentUrl);
        if (previousFileId !== null && previousFileId !== nextDocumentFileId) {
          await tx
            .update(schema.uploadedFiles)
            .set({ tenantId: null })
            .where(
              and(
                eq(schema.uploadedFiles.id, previousFileId),
                eq(schema.uploadedFiles.organizationId, tenant.organizationId),
                eq(schema.uploadedFiles.tenantId, tenant.id)
              )
            );
        }
      }

      await tx
        .update(schema.users)
        .set({
          name: d.name,
          phone: cleanPhone || user.phone,
          ...(d.photoUrl !== undefined ? { photoUrl: d.photoUrl || null } : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.users.id, user.id));

      const [updatedTenant] = await tx
        .update(schema.tenants)
        .set({
          name: d.name,
          phone: cleanPhone || tenant.phone,
          ...(d.photoUrl !== undefined ? { photoUrl: d.photoUrl || null } : {}),
          ...(d.dateOfBirth !== undefined ? { dateOfBirth: d.dateOfBirth || null } : {}),
          occupation: d.occupation || tenant.occupation || 'Resident',
          companyOrCollege: d.companyOrCollege ?? '',
          permanentAddress: d.permanentAddress ?? '',
          emergencyContactName: d.emergencyContactName ?? '',
          emergencyContactRelation: d.emergencyContactRelation ?? '',
          emergencyContactPhone: cleanEmergencyPhone,
          idType: d.idType || tenant.idType || 'Aadhaar',
          idNumberMasked: d.idNumberMasked ?? '',
          idDocumentUrl: d.idDocumentUrl !== undefined ? d.idDocumentUrl : tenant.idDocumentUrl,
          kycVerifiedStatus: nextKycStatus,
          updatedAt: new Date(),
        })
        .where(and(eq(schema.tenants.id, tenant.id), eq(schema.tenants.organizationId, tenant.organizationId)))
        .returning();
      return { denied: false as const, updatedTenant };
    });

    if (result.denied) {
      return res.status(403).json({
        error:
          result.reason === 'photo'
            ? 'You can only assign your own ready uploaded profile photos'
            : 'You can only assign your own uploaded ID documents',
      });
    }

    return res.json({ tenant: stripSensitiveTenantFields(result.updatedTenant) });
  } catch (err) {
    logServerError('tenant_portal.profile_update_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to update resident profile' });
  }
});

router.post('/payments', authenticate, requireRole('TENANT'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const { activeTenant: tenant } = await resolveAllTenantStays(user, database);
    if (!tenant) return res.status(404).json({ error: 'No active hostel stay found' });

    const parsed = tenantUpiSubmissionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid UPI submission' });
    }

    const d = parsed.data;
    const ocrExtractedAmount = d.ocrExtractedAmount ?? null;
    const ocrConfidence = d.ocrConfidence ?? null;
    const hasAmountDelta =
      ocrExtractedAmount !== null && Math.abs(ocrExtractedAmount - d.amount) >= 1;
    if (hasAmountDelta && ocrConfidence !== 'NONE') {
      return res.status(400).json({
        code: 'AMOUNT_MISMATCH',
        error: `Amount mismatch: Screenshot shows ₹${ocrExtractedAmount}, but you entered ₹${d.amount}. Please enter the exact paid amount or upload the correct screenshot.`,
        ocrExtractedAmount,
        enteredAmount: d.amount,
      });
    }
    const amountMismatchFlag = Boolean(
      hasAmountDelta || (Boolean(d.screenshotUrl) && ocrExtractedAmount === null)
    );
    let screenshotFileId: number | null = null;
    if (isUploadedFileReference(d.screenshotUrl)) {
      screenshotFileId = parseUploadedFileId(d.screenshotUrl);
      if (screenshotFileId === null) {
        return res.status(400).json({ error: 'Invalid payment screenshot file URL' });
      }
    }

    const result = await database.transaction(async (tx) => {
      let attachedScreenshotSha256: string | null = null;
      if (screenshotFileId !== null) {
        const [screenshotFile] = await tx
          .select()
          .from(schema.uploadedFiles)
          .where(eq(schema.uploadedFiles.id, screenshotFileId))
          .for('update')
          .limit(1);
        if (
          !screenshotFile ||
          !canAttachUploadedFileReference(user, screenshotFile, { allowedTenantId: tenant.id })
        ) {
          return {
            errorStatus: 403 as const,
            error: 'You can only attach your own ready uploaded payment proof',
          };
        }
        attachedScreenshotSha256 = normalizePaymentScreenshotSha256(
          (screenshotFile as { contentSha256?: string | null }).contentSha256
        );
      }
      const [dupByKey] = await tx
        .select({ id: schema.payments.id })
        .from(schema.payments)
        .where(
          and(
            eq(schema.payments.organizationId, tenant.organizationId),
            eq(schema.payments.idempotencyKey, d.idempotencyKey)
          )
        )
        .limit(1);
      if (dupByKey) {
        return { errorStatus: 409 as const, error: 'Duplicate payment proof submission detected.' };
      }

      const [invoice] = await tx
        .select()
        .from(schema.invoices)
        .where(
          and(
            eq(schema.invoices.id, d.invoiceId),
            eq(schema.invoices.tenantId, tenant.id),
            eq(schema.invoices.organizationId, tenant.organizationId)
          )
        )
        .for('update')
        .limit(1);

      if (!invoice) {
        return { errorStatus: 404 as const, error: 'Invoice not found for your account' };
      }

      const invPayments = await tx
        .select()
        .from(schema.payments)
        .where(
          and(
            eq(schema.payments.invoiceId, invoice.id),
            eq(schema.payments.organizationId, tenant.organizationId)
          )
        );

      const paidAmount = computeApprovedPaidAmount(invPayments);
      const balanceDue = Math.max(0, invoice.amount - paidAmount);
      if (balanceDue <= 0) {
        return { errorStatus: 400 as const, error: 'This invoice has already been paid in full.' };
      }
      if (d.amount > balanceDue) {
        return {
          errorStatus: 400 as const,
          error: `Submitted amount exceeds remaining balance of ₹${balanceDue.toLocaleString('en-IN')}.`,
        };
      }

      const normRef = canonicalizeUtrReference(d.reference) || normalizePaymentReference(d.reference);
      if (normRef) {
        await acquireAdvisoryLockIfSupported(tx, `payref:${tenant.organizationId}`, normRef);
      }
      const normShot = normalizePaymentScreenshotRef(d.screenshotUrl);
      if (normShot) {
        await acquireAdvisoryLockIfSupported(tx, `payshot:${tenant.organizationId}`, normShot);
      }
      const screenshotSha256 =
        attachedScreenshotSha256 ??
        (await resolveUploadedScreenshotSha256(tx, tenant.organizationId, d.screenshotUrl));
      if (screenshotSha256) {
        await acquireAdvisoryLockIfSupported(tx, `payshot-hash:${tenant.organizationId}`, screenshotSha256);
      }

      const conflict = await findOrgPaymentConflict(tx, {
        organizationId: tenant.organizationId,
        method: 'UPI',
        reference: d.reference,
        screenshotUrl: d.screenshotUrl,
        screenshotSha256,
        approvalStatuses: ['PENDING_APPROVAL', 'APPROVED'],
      });
      if (conflict?.conflict === 'reference') {
        return {
          errorStatus: 409 as const,
          errorCode: 'DUPLICATE_PAYMENT_REFERENCE',
          error:
            'This UPI/UTR number has already been submitted by a resident in your hostel. Duplicate UTR numbers are not allowed.',
        };
      }
      if (conflict?.conflict === 'screenshot') {
        return {
          errorStatus: 409 as const,
          errorCode: 'DUPLICATE_PAYMENT_SCREENSHOT',
          error:
            'This payment screenshot has already been uploaded for another payment. Duplicate screenshots are not allowed.',
        };
      }

      if (screenshotFileId !== null) {
        const [associatedScreenshot] = await tx
          .update(schema.uploadedFiles)
          .set({ tenantId: tenant.id })
          .where(
            and(
              eq(schema.uploadedFiles.id, screenshotFileId),
              eq(schema.uploadedFiles.organizationId, tenant.organizationId),
              eq(schema.uploadedFiles.ownerUserId, user.id),
              eq(schema.uploadedFiles.status, 'READY'),
              or(isNull(schema.uploadedFiles.tenantId), eq(schema.uploadedFiles.tenantId, tenant.id))
            )
          )
          .returning({ id: schema.uploadedFiles.id });
        if (!associatedScreenshot) {
          throw Object.assign(new Error('Payment screenshot is no longer available.'), {
            statusCode: 409,
          });
        }
      }

      // Strictly record as PENDING_APPROVAL: students can never mark their own invoices as PAID
      const [payment] = await tx
        .insert(schema.payments)
        .values({
          organizationId: tenant.organizationId,
          invoiceId: invoice.id,
          tenantId: tenant.id,
          amount: d.amount,
          method: 'UPI',
          reference: d.reference,
          screenshotUrl: d.screenshotUrl || null,
          screenshotSha256: screenshotSha256 || null,
          ocrExtractedAmount,
          ocrConfidence,
          amountMismatchFlag,
          approvalStatus: 'PENDING_APPROVAL',
          paidAt: new Date().toISOString().slice(0, 10),
          idempotencyKey: d.idempotencyKey,
          notes: d.notes || 'Submitted by resident via Student Portal',
        })
        .returning();

      if (!deps.db) {
        await recordAuditTx(tx, {
          organizationId: tenant.organizationId,
          propertyId: tenant.propertyId,
          actorUserId: user.id,
          actorName: tenant.name,
          actorRole: 'TENANT',
          action: 'PAYMENT_SUBMITTED',
          module: 'PAYMENT',
          eventCategory: 'FINANCIAL',
          entityType: 'PAYMENT',
          entityId: payment.id,
          idempotencyKey: `tenant-pay-sub:${payment.id}`,
          metadata: {
            propertyId: tenant.propertyId,
            invoiceId: payment.invoiceId,
            amount: payment.amount,
            method: 'UPI',
            hasReference: Boolean(payment.reference?.trim()),
          },
        });
      }

      return { payment };
    });

    if ('errorStatus' in result && result.errorStatus) {
      if ('errorCode' in result && result.errorCode) {
        return res
          .status(result.errorStatus)
          .json(buildConflictPayload({ error: result.error, code: result.errorCode }));
      }
      return res.status(result.errorStatus).json({ error: result.error });
    }

    if (!deps.db) {
      const owners = await database
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(
          and(
            eq(schema.users.organizationId, tenant.organizationId),
            eq(schema.users.role, 'OWNER'),
            eq(schema.users.isActive, true)
          )
        )
        .limit(10);
      for (const owner of owners) {
        await enqueueOutboxNotificationSafe({
          organizationId: tenant.organizationId,
          propertyId: tenant.propertyId,
          userId: owner.id,
          invoiceId: result.payment.invoiceId,
          channel: 'IN_APP',
          notificationType: 'PAYMENT_RECEIPT',
          idempotencyKey: `tenant-upi-submit:${result.payment.id}:owner:${owner.id}:in_app`,
          payloadJson: {
            subject: `UPI payment proof pending verification`,
            body: `${tenant.name} submitted ₹${result.payment.amount.toLocaleString('en-IN')} for verification.`,
            linkUrl: '/dashboard/billing',
          },
        });
      }
    }

    return res.status(201).json({
      payment: result.payment,
      message: 'UPI payment proof submitted for owner verification.',
    });
  } catch (err: any) {
    if (err?.statusCode === 409) {
      return res.status(409).json({ error: 'Payment screenshot is no longer available. Please upload again.' });
    }
    if (isPgUniqueViolation(err)) {
      const constraint = String(err?.constraint ?? err?.cause?.constraint ?? '');
      if (constraint === 'payments_active_org_screenshot_sha256_unique_idx') {
        return res.status(409).json(
          buildConflictPayload({
            error:
              'This payment screenshot has already been uploaded for another payment. Duplicate screenshots are not allowed.',
            code: 'DUPLICATE_PAYMENT_SCREENSHOT',
          })
        );
      }
      return res.status(409).json({ error: 'Duplicate payment proof submission prevented.' });
    }
    logServerError('tenant_portal.payment_submit_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to submit payment proof' });
  }
});

router.post('/payments/:id/confirm', authenticate, requireRole('TENANT'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const paymentId = Number(req.params.id);
    if (!Number.isSafeInteger(paymentId) || paymentId < 1) {
      return res.status(400).json({ error: 'Invalid payment ID' });
    }
    const { activeTenant: tenant } = await resolveAllTenantStays(user, database);
    if (!tenant) return res.status(404).json({ error: 'No active hostel stay found' });

    const now = new Date();
    const result = await database.transaction(async (tx) => {
      const [payment] = await tx
        .select()
        .from(schema.payments)
        .where(
          and(
            eq(schema.payments.id, paymentId),
            eq(schema.payments.tenantId, tenant.id),
            eq(schema.payments.organizationId, tenant.organizationId)
          )
        )
        .for('update')
        .limit(1);

      if (!payment || payment.approvalStatus !== 'APPROVED' || payment.source === 'REVERSAL') {
        return { errorStatus: 404 as const, error: 'Approved payment record not found' };
      }
      if (payment.studentConfirmationStatus === 'CONFIRMED') {
        return { payment };
      }
      if (payment.studentConfirmationStatus !== 'PENDING' && payment.studentConfirmationStatus !== 'AUTO_CONFIRMED') {
        return { errorStatus: 409 as const, error: 'Payment confirmation cannot be completed in its current state.' };
      }

      const [updated] = await tx
        .update(schema.payments)
        .set({
          studentConfirmationStatus: 'CONFIRMED',
          studentConfirmedAt: now,
          studentConfirmationMethod: 'IN_APP_TAP',
          confirmationTokenHash: null,
          confirmationTokenExpiresAt: null,
          updatedAt: now,
        })
        .where(eq(schema.payments.id, payment.id))
        .returning();

      if (!deps.db) {
        await recordAuditTx(tx, {
          organizationId: tenant.organizationId,
          propertyId: tenant.propertyId,
          actorUserId: user.id,
          actorName: tenant.name,
          actorRole: 'TENANT',
          action: 'PAYMENT_STUDENT_CONFIRMED',
          module: 'PAYMENT',
          eventCategory: 'FINANCIAL',
          entityType: 'PAYMENT',
          entityId: updated.id,
          idempotencyKey: `tenant-pay-confirm:${updated.id}`,
          metadata: {
            propertyId: tenant.propertyId,
            invoiceId: updated.invoiceId,
            amount: updated.amount,
            method: 'IN_APP_TAP',
          },
        });
      }

      return { payment: updated };
    });

    if ('errorStatus' in result && result.errorStatus) {
      return res.status(result.errorStatus).json({ error: result.error });
    }

    return res.json({
      payment: result.payment,
      message: 'Payment receipt confirmed. Thank you!',
    });
  } catch (err) {
    logServerError('tenant_portal.payment_confirm_failed', err, {
      req,
      res,
      actorId: req.user?.id,
      organizationId: req.user?.organizationId,
    });
    return res.status(500).json({ error: 'Failed to confirm payment receipt' });
  }
});

router.post('/payments/:id/dispute', authenticate, requireRole('TENANT'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const paymentId = Number(req.params.id);
    if (!Number.isSafeInteger(paymentId) || paymentId < 1) {
      return res.status(400).json({ error: 'Invalid payment ID' });
    }
    const parsed = studentDisputePaymentSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Please enter a reason' });
    }

    const { activeTenant: tenant } = await resolveAllTenantStays(user, database);
    if (!tenant) return res.status(404).json({ error: 'No active hostel stay found' });

    const now = new Date();
    const result = await database.transaction(async (tx) => {
      const [payment] = await tx
        .select()
        .from(schema.payments)
        .where(
          and(
            eq(schema.payments.id, paymentId),
            eq(schema.payments.tenantId, tenant.id),
            eq(schema.payments.organizationId, tenant.organizationId)
          )
        )
        .for('update')
        .limit(1);

      if (!payment || payment.approvalStatus !== 'APPROVED' || payment.source === 'REVERSAL') {
        return { errorStatus: 404 as const, error: 'Approved payment record not found' };
      }

      const [updated] = await tx
        .update(schema.payments)
        .set({
          studentConfirmationStatus: 'DISPUTED',
          studentDisputeReason: parsed.data.reason,
          studentDisputedAt: now,
          confirmationTokenHash: null,
          confirmationTokenExpiresAt: null,
          updatedAt: now,
        })
        .where(eq(schema.payments.id, payment.id))
        .returning();

      if (!deps.db) {
        await recordAuditTx(tx, {
          organizationId: tenant.organizationId,
          propertyId: tenant.propertyId,
          actorUserId: user.id,
          actorName: tenant.name,
          actorRole: 'TENANT',
          action: 'PAYMENT_STUDENT_DISPUTED',
          module: 'PAYMENT',
          eventCategory: 'FINANCIAL',
          entityType: 'PAYMENT',
          entityId: updated.id,
          idempotencyKey: `tenant-pay-dispute:${updated.id}:${now.getTime()}`,
          metadata: {
            propertyId: tenant.propertyId,
            invoiceId: updated.invoiceId,
            amount: updated.amount,
            reason: parsed.data.reason,
          },
        });
      }

      return { payment: updated };
    });

    if ('errorStatus' in result && result.errorStatus) {
      return res.status(result.errorStatus).json({ error: result.error });
    }

    if (!deps.db) {
      const owners = await database
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(
          and(
            eq(schema.users.organizationId, tenant.organizationId),
            eq(schema.users.role, 'OWNER'),
            eq(schema.users.isActive, true)
          )
        )
        .limit(10);
      for (const owner of owners) {
        await enqueueOutboxNotificationSafe({
          organizationId: tenant.organizationId,
          propertyId: tenant.propertyId,
          userId: owner.id,
          invoiceId: result.payment.invoiceId,
          channel: 'IN_APP',
          notificationType: 'PAYMENT_RECEIPT',
          idempotencyKey: `tenant-pay-dispute:${result.payment.id}:owner:${owner.id}:in_app`,
          payloadJson: {
            noticeKind: 'DISPUTED',
            subject: `Payment mismatch flagged by ${tenant.name}`,
            body: `${tenant.name} reported a mismatch on ₹${result.payment.amount.toLocaleString('en-IN')}: "${parsed.data.reason}"`,
            linkUrl: '/dashboard/billing?filter=disputed',
          },
        });
      }
    }

    return res.json({
      payment: result.payment,
      message: 'Mismatch flagged. Your hostel owner has been notified to review and correct it.',
    });
  } catch (err) {
    logServerError('tenant_portal.payment_dispute_failed', err, {
      req,
      res,
      actorId: req.user?.id,
      organizationId: req.user?.organizationId,
    });
    return res.status(500).json({ error: 'Failed to submit payment mismatch' });
  }
});

router.post('/complaints', authenticate, requireRole('TENANT'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const { activeTenant: tenant } = await resolveAllTenantStays(user, database);
    if (!tenant) return res.status(404).json({ error: 'No active hostel stay found' });

    const parsed = createComplaintSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid complaint' });
    }
    const { key: idempotencyKey, invalid: invalidIdempotencyKey } = extractRequestIdempotencyKey(
      req,
      parsed.data.idempotencyKey
    );
    if (invalidIdempotencyKey) {
      return res.status(400).json({ error: 'Idempotency-Key must be between 8 and 128 characters.' });
    }

    let photoFileId: number | null = null;
    if (isUploadedFileReference(parsed.data.photoUrl)) {
      photoFileId = parseUploadedFileId(parsed.data.photoUrl);
      if (photoFileId === null) {
        return res.status(400).json({ error: 'Invalid complaint photo file URL' });
      }
    }

    const complaintTxResult = await database.transaction(async (tx) => {
      await acquireAdvisoryLockIfSupported(tx, 'complaint-tenant', tenant.id);

      if (idempotencyKey) {
        const [replayComplaint] = await tx
          .select()
          .from(schema.complaints)
          .where(
            and(
              eq(schema.complaints.organizationId, tenant.organizationId),
              eq(schema.complaints.idempotencyKey, idempotencyKey)
            )
          )
          .limit(1);
        if (replayComplaint) {
          return { created: replayComplaint, idempotentReplay: true as const };
        }
      }

      if (!parsed.data.confirmDuplicate && typeof (tx as { execute?: unknown }).execute === 'function') {
        const existingOpenComplaints = await tx
          .select()
          .from(schema.complaints)
          .where(
            and(
              eq(schema.complaints.organizationId, tenant.organizationId),
              eq(schema.complaints.tenantId, tenant.id),
              inArray(schema.complaints.status, ['OPEN', 'IN_PROGRESS'])
            )
          );
        const dupOpen = existingOpenComplaints.find(
          (c) =>
            c.category === parsed.data.category &&
            normalizeComparableText(c.title) === normalizeComparableText(parsed.data.title)
        );
        if (dupOpen) {
          return { duplicateOpen: dupOpen };
        }
      }

      if (photoFileId !== null) {
        const [photoFile] = await tx
          .select()
          .from(schema.uploadedFiles)
          .where(eq(schema.uploadedFiles.id, photoFileId))
          .for('update')
          .limit(1);
        if (
          !photoFile ||
          !canAttachUploadedFileReference(user, photoFile, { allowedTenantId: tenant.id })
        ) {
          return { denied: true as const };
        }

        const [associatedPhoto] = await tx
          .update(schema.uploadedFiles)
          .set({ tenantId: tenant.id })
          .where(
            and(
              eq(schema.uploadedFiles.id, photoFileId),
              eq(schema.uploadedFiles.organizationId, tenant.organizationId),
              eq(schema.uploadedFiles.ownerUserId, user.id),
              eq(schema.uploadedFiles.status, 'READY'),
              or(isNull(schema.uploadedFiles.tenantId), eq(schema.uploadedFiles.tenantId, tenant.id))
            )
          )
          .returning({ id: schema.uploadedFiles.id });
        if (!associatedPhoto) {
          return { conflict: true as const };
        }
      }

      const [created] = await tx
        .insert(schema.complaints)
        .values({
          organizationId: tenant.organizationId,
          propertyId: tenant.propertyId,
          tenantId: tenant.id,
          title: parsed.data.title,
          category: parsed.data.category,
          priority: parsed.data.priority,
          description: parsed.data.description,
          photoUrl: parsed.data.photoUrl || null,
          idempotencyKey,
          status: 'OPEN',
        })
        .returning();

      if (!deps.db) {
        await recordAuditTx(tx, {
          organizationId: tenant.organizationId,
          propertyId: tenant.propertyId,
          actorUserId: user.id,
          actorName: tenant.name,
          actorRole: 'TENANT',
          action: 'COMPLAINT_CREATED',
          module: 'COMPLAINT',
          eventCategory: 'CREATE',
          entityType: 'COMPLAINT',
          entityId: created.id,
          idempotencyKey: `cmp-created:${created.id}`,
          metadata: {
            propertyId: tenant.propertyId,
            category: created.category,
            priority: created.priority,
            tenantId: tenant.id,
          },
        });
      }

      return { created, idempotentReplay: false as const };
    });

    if ('denied' in complaintTxResult && complaintTxResult.denied) {
      return res.status(403).json({ error: 'You can only attach your own ready uploaded complaint photos' });
    }
    if ('conflict' in complaintTxResult && complaintTxResult.conflict) {
      return res.status(409).json({ error: 'Complaint photo is no longer available. Please upload again.' });
    }
    if ('duplicateOpen' in complaintTxResult && complaintTxResult.duplicateOpen) {
      return res.status(409).json(
        buildConflictPayload({
          error: `You already have an active complaint "${complaintTxResult.duplicateOpen.title}" (#${complaintTxResult.duplicateOpen.id}) under review.`,
          code: 'DUPLICATE_COMPLAINT',
          conflictRecord: {
            entityType: 'COMPLAINT',
            id: complaintTxResult.duplicateOpen.id,
            label: complaintTxResult.duplicateOpen.title,
            viewUrl: '/tenant',
            status: complaintTxResult.duplicateOpen.status,
          },
        })
      );
    }

    if (!deps.db) {
      const [propRow] = await database
        .select({ name: schema.properties.name })
        .from(schema.properties)
        .where(eq(schema.properties.id, tenant.propertyId))
        .limit(1);
      await enqueueOutboxNotificationSafe({
        organizationId: tenant.organizationId,
        propertyId: tenant.propertyId,
        tenantId: tenant.id,
        userId: user.id,
        channel: 'IN_APP',
        notificationType: 'COMPLAINT_UPDATE',
        idempotencyKey: `complaint-ack:${complaintTxResult.created.id}:in_app`,
        payloadJson: {
          subject: `Complaint #${complaintTxResult.created.id} received`,
          body: `Your maintenance request "${complaintTxResult.created.title}" is now OPEN.`,
        },
      });
      const owners = await database
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(
          and(
            eq(schema.users.organizationId, tenant.organizationId),
            eq(schema.users.role, 'OWNER'),
            eq(schema.users.isActive, true)
          )
        )
        .limit(10);
      for (const owner of owners) {
        await enqueueOutboxNotificationSafe({
          organizationId: tenant.organizationId,
          propertyId: tenant.propertyId,
          userId: owner.id,
          channel: 'IN_APP',
          notificationType: 'COMPLAINT_UPDATE',
          idempotencyKey: `complaint-new:${complaintTxResult.created.id}:owner:${owner.id}:in_app`,
          payloadJson: {
            subject: `New complaint: ${complaintTxResult.created.title}`,
            body: `${tenant.name} logged a ${complaintTxResult.created.priority} complaint (#${complaintTxResult.created.id}).`,
            linkUrl: '/dashboard/complaints',
          },
        });
      }
    }

    return res.status(complaintTxResult.idempotentReplay ? 200 : 201).json({
      complaint: complaintTxResult.created,
      idempotentReplay: complaintTxResult.idempotentReplay,
    });
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return res.status(409).json(
        buildConflictPayload({ error: 'Duplicate complaint submission prevented.', code: 'DUPLICATE_COMPLAINT' })
      );
    }
    logServerError('tenant_portal.complaint_create_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to submit complaint' });
  }
});

router.post('/complaints/:id/comments', authenticate, requireRole('TENANT'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const { activeTenant: tenant } = await resolveAllTenantStays(user, database);
    if (!tenant) return res.status(404).json({ error: 'No active hostel stay found' });

    const complaintId = Number(req.params.id);
    if (!Number.isSafeInteger(complaintId) || complaintId < 1) {
      return res.status(400).json({ error: 'Invalid complaint ID' });
    }
    const body = String(req.body?.body || '').trim();
    if (body.length < 2) return res.status(400).json({ error: 'Comment text is required' });

    const [complaint] = await database
      .select()
      .from(schema.complaints)
      .where(
        and(
          eq(schema.complaints.id, complaintId),
          eq(schema.complaints.tenantId, tenant.id),
          eq(schema.complaints.organizationId, tenant.organizationId)
        )
      )
      .limit(1);
    if (!complaint) return res.status(404).json({ error: 'Complaint not found' });

    if (complaint.status === 'RESOLVED') {
      return res.status(400).json({
        error: 'This complaint is already resolved. Please raise a new complaint if you still need assistance.',
      });
    }

    const { key: idempotencyKey, invalid: invalidIdempotencyKey } = extractRequestIdempotencyKey(
      req,
      req.body?.idempotencyKey
    );
    if (invalidIdempotencyKey) {
      return res.status(400).json({ error: 'Idempotency-Key must be between 8 and 128 characters.' });
    }

    const commentTxResult = await database.transaction(async (tx) => {
      await acquireAdvisoryLockIfSupported(tx, 'complaint-comment', complaintId);
      if (idempotencyKey) {
        const [replay] = await tx
          .select()
          .from(schema.complaintComments)
          .where(
            and(
              eq(schema.complaintComments.organizationId, tenant.organizationId),
              eq(schema.complaintComments.idempotencyKey, idempotencyKey)
            )
          )
          .limit(1);
        if (replay) return { comment: replay, idempotentReplay: true };
      }

      const [created] = await tx
        .insert(schema.complaintComments)
        .values({
          organizationId: tenant.organizationId,
          complaintId,
          authorUserId: user.id,
          authorName: tenant.name,
          authorRole: 'TENANT',
          body,
          idempotencyKey,
        })
        .returning();

      if (!deps.db) {
        await recordAuditTx(tx, {
          organizationId: tenant.organizationId,
          propertyId: tenant.propertyId,
          actorUserId: user.id,
          actorName: tenant.name,
          actorRole: 'TENANT',
          action: 'COMPLAINT_COMMENT_ADDED',
          module: 'COMPLAINT',
          eventCategory: 'UPDATE',
          entityType: 'COMPLAINT',
          entityId: complaintId,
          idempotencyKey: `cmp-cmt:${created.id}`,
          metadata: { propertyId: tenant.propertyId, complaintId },
        });
      }
      return { comment: created, idempotentReplay: false };
    });

    return res.status(commentTxResult.idempotentReplay ? 200 : 201).json({
      comment: commentTxResult.comment,
      idempotentReplay: commentTxResult.idempotentReplay,
    });
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return res.status(409).json(
        buildConflictPayload({ error: 'Duplicate comment prevented.', code: 'DUPLICATE_COMMENT' })
      );
    }
    logServerError('tenant_portal.complaint_comment_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to post comment' });
  }
});

router.post('/move-out-request', authenticate, requireRole('TENANT'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const { activeTenant: tenant } = await resolveAllTenantStays(user, database);
    if (!tenant) return res.status(404).json({ error: 'No active hostel stay found' });

    if (tenant.status === 'LEFT') {
      return res.status(400).json({ error: 'You have already moved out of this stay.' });
    }

    const parsed = studentMoveOutRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid move-out request' });
    }
    const { key: idempotencyKey, invalid: invalidIdempotencyKey } = extractRequestIdempotencyKey(
      req,
      parsed.data.idempotencyKey
    );
    if (invalidIdempotencyKey) {
      return res.status(400).json({ error: 'Idempotency-Key must be between 8 and 128 characters.' });
    }

    const moveOutTx = await database.transaction(async (tx) => {
      await acquireAdvisoryLockIfSupported(tx, 'move-out-tenant', tenant.id);

      if (idempotencyKey) {
        const [replayReq] = await tx
          .select()
          .from(schema.moveOutRequests)
          .where(
            and(
              eq(schema.moveOutRequests.organizationId, tenant.organizationId),
              eq(schema.moveOutRequests.idempotencyKey, idempotencyKey)
            )
          )
          .limit(1);
        if (replayReq) {
          return { createdRequest: replayReq, updatedTenant: tenant, idempotentReplay: true as const };
        }
      }

      const [existingPending] = await tx
        .select({ id: schema.moveOutRequests.id, status: schema.moveOutRequests.status })
        .from(schema.moveOutRequests)
        .where(
          and(
            eq(schema.moveOutRequests.tenantId, tenant.id),
            eq(schema.moveOutRequests.organizationId, tenant.organizationId),
            inArray(schema.moveOutRequests.status, ['SUBMITTED', 'UNDER_REVIEW'])
          )
        )
        .limit(1);

      if (existingPending) {
        return { existingPending };
      }

      const [createdRequest] = await tx
        .insert(schema.moveOutRequests)
        .values({
          organizationId: tenant.organizationId,
          propertyId: tenant.propertyId,
          tenantId: tenant.id,
          requestedLeaveDate: parsed.data.requestedLeaveDate,
          reason: parsed.data.reason,
          notes: parsed.data.notes || '',
          idempotencyKey,
          status: 'SUBMITTED',
        })
        .returning();

      // Update tentative notice metadata without releasing bed or marking LEFT
      const [updatedTenant] = await tx
        .update(schema.tenants)
        .set({
          status: tenant.status === 'ACTIVE' ? 'NOTICE' : tenant.status,
          leaveDate: parsed.data.requestedLeaveDate,
          noticeRequestedAt: new Date().toISOString().slice(0, 10),
          updatedAt: new Date(),
        })
        .where(and(eq(schema.tenants.id, tenant.id), eq(schema.tenants.organizationId, tenant.organizationId)))
        .returning();

      return { createdRequest, updatedTenant, idempotentReplay: false as const };
    });

    if ('existingPending' in moveOutTx && moveOutTx.existingPending) {
      return res.status(409).json(
        buildConflictPayload({
          error: 'You already have an active move-out request under review by your hostel owner.',
          code: 'DUPLICATE_MOVE_OUT_REQUEST',
          conflictRecord: {
            entityType: 'MOVE_OUT_REQUEST',
            id: moveOutTx.existingPending.id,
            label: `Move-out request #${moveOutTx.existingPending.id}`,
            viewUrl: '/tenant',
            status: moveOutTx.existingPending.status,
          },
        })
      );
    }

    const { createdRequest, updatedTenant } = moveOutTx;
    if (moveOutTx.idempotentReplay) {
      return res.status(200).json({
        moveOutRequest: createdRequest,
        tenant: stripSensitiveTenantFields(updatedTenant),
        idempotentReplay: true,
        message: 'Move-out request submitted for owner review. Your bed remains assigned until move-out is finalized.',
      });
    }

    await auditLogger({
      user,
      propertyId: tenant.propertyId,
      action: 'STUDENT_MOVE_OUT_REQUESTED',
      module: 'STUDENT',
      eventCategory: 'STATUS_CHANGE',
      entityType: 'TENANT',
      entityId: tenant.id,
      idempotencyKey: `moveout-req:${createdRequest.id}`,
      metadata: {
        propertyId: tenant.propertyId,
        requestId: createdRequest.id,
        requestedLeaveDate: parsed.data.requestedLeaveDate,
      },
    });

    if (!deps.db) {
      await enqueueOutboxNotificationSafe({
        organizationId: tenant.organizationId,
        propertyId: tenant.propertyId,
        tenantId: tenant.id,
        userId: user.id,
        channel: 'IN_APP',
        notificationType: 'NOTICE_BROADCAST',
        idempotencyKey: `moveout-req:${createdRequest.id}:tenant:in_app`,
        payloadJson: {
          subject: 'Move-out request received',
          body: `Your vacate request for ${parsed.data.requestedLeaveDate} has been submitted for owner review.`,
          linkUrl: '/tenant',
        },
      });
      const owners = await database
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(
          and(
            eq(schema.users.organizationId, tenant.organizationId),
            eq(schema.users.role, 'OWNER'),
            eq(schema.users.isActive, true)
          )
        )
        .limit(10);
      for (const owner of owners) {
        await enqueueOutboxNotificationSafe({
          organizationId: tenant.organizationId,
          propertyId: tenant.propertyId,
          userId: owner.id,
          channel: 'IN_APP',
          notificationType: 'NOTICE_BROADCAST',
          idempotencyKey: `moveout-req:${createdRequest.id}:owner:${owner.id}:in_app`,
          payloadJson: {
            subject: `Move-out request from ${tenant.name}`,
            body: `Requested leave date: ${parsed.data.requestedLeaveDate}.`,
            linkUrl: `/dashboard/tenants/${tenant.id}`,
          },
        });
      }
    }

    return res.status(201).json({
      moveOutRequest: createdRequest,
      tenant: stripSensitiveTenantFields(updatedTenant),
      message: 'Move-out request submitted for owner review. Your bed remains assigned until move-out is finalized.',
    });
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return res.status(409).json(
        buildConflictPayload({
          error: 'You already have an active move-out request under review.',
          code: 'DUPLICATE_MOVE_OUT_REQUEST',
        })
      );
    }
    logServerError('tenant_portal.move_out_request_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to submit move-out request' });
  }
});

router.get('/invoices/:id/receipt.pdf', authenticate, requireRole('TENANT'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const { allStays } = await resolveAllTenantStays(user, database);
    if (allStays.length === 0) return res.status(404).json({ error: 'Tenant profile not found' });

    const invoiceId = Number(req.params.id);
    if (!Number.isSafeInteger(invoiceId) || invoiceId < 1) {
      return res.status(400).json({ error: 'Invalid invoice ID' });
    }
    const allStayIds = allStays.map((s) => s.id);
    const allOrgIds = Array.from(new Set(allStays.map((s) => s.organizationId)));
    const [invoice] = await database
      .select()
      .from(schema.invoices)
      .where(
        and(
          eq(schema.invoices.id, invoiceId),
          inArray(schema.invoices.tenantId, allStayIds),
          inArray(schema.invoices.organizationId, allOrgIds)
        )
      )
      .limit(1);

    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });

    const stayTenant = allStays.find(
      (s) => s.id === invoice.tenantId && s.organizationId === invoice.organizationId
    );
    if (!stayTenant) return res.status(404).json({ error: 'Invoice not found' });
    const effectiveOrgId = stayTenant.organizationId;
    const [orgRows, propRows, invPayments] = await Promise.all([
      database.select().from(schema.organizations).where(eq(schema.organizations.id, effectiveOrgId)).limit(1),
      database.select().from(schema.properties).where(and(
        eq(schema.properties.id, invoice.propertyId),
        eq(schema.properties.organizationId, effectiveOrgId)
      )).limit(1),
      database
        .select()
        .from(schema.payments)
        .where(and(
          eq(schema.payments.invoiceId, invoice.id),
          eq(schema.payments.organizationId, effectiveOrgId),
          eq(schema.payments.tenantId, stayTenant.id),
          eq(schema.payments.approvalStatus, 'APPROVED')
        )),
    ]);

    const todayStr = new Date().toISOString().slice(0, 10);
    const reconciled = reconcileInvoiceWithPayments(invoice, invPayments, todayStr);
    if (!canDownloadInvoiceReceipt({ paidAmount: reconciled.paidAmount, approvedCount: reconciled.approvedCount })) {
      return res.status(400).json({
        error: 'Receipt cannot be downloaded because no verified payment has been recorded for this invoice yet.',
      });
    }

    const org = orgRows[0];
    const prop = propRows[0];
    let roomBedLabel = 'Assigned Bed';
    if (stayTenant.bedId) {
      const [bed] = await database.select().from(schema.beds).where(and(
        eq(schema.beds.id, stayTenant.bedId),
        eq(schema.beds.organizationId, effectiveOrgId),
        eq(schema.beds.propertyId, stayTenant.propertyId)
      )).limit(1);
      if (bed) roomBedLabel = bed.bedLabel;
    }

    const latestSigned = [...invPayments].reverse().find((p) => Boolean(p.studentSignatureUrl));
    const signatureImage =
      latestSigned?.studentSignatureUrl && !deps.db
        ? await loadSignatureImageBytesForReceipt(
            database,
            effectiveOrgId,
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
      tenantName: stayTenant.name,
      tenantPhone: stayTenant.phone || stayTenant.email || 'Not provided',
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
    logServerError('tenant_portal.receipt_pdf_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to generate receipt' });
  }
});

router.post('/link-code', authenticate, requireRole('TENANT'), (_req, res) =>
  res.status(410).json({ error: 'Tenant record linking now requires an email invitation from the organization.' })
);

router.post('/link-request', authenticate, requireRole('TENANT'), (_req, res) =>
  res.status(410).json({ error: 'Tenant record linking now requires an email invitation from the organization.' })
);

  return router;
}

export const tenantPortalRouter = createTenantPortalRouter();
