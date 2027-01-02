import { type Response, Router } from 'express';
import { and, count, desc, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import { db, schema } from '../../db/index.ts';
import { checkPlanManagerLimit, reconcileInvoiceWithPayments } from '../../lib/billing.ts';
import { getActiveEntitlement, isSubscriptionsEnabled } from '../../lib/entitlements.ts';
import { resolveSubscriptionAccess } from '../../lib/subscriptionPolicy.ts';
import { formatMonthYear } from '../../lib/format.ts';
import { checkRateLimit, verifyPassword } from '../../lib/security.ts';
import {
  createComplaintSchema,
  createExpenseRequestSchema,
  expenseAdjustmentSchema,
  createNoticeSchema,
  inviteStaffSchema,
  updateComplaintSchema,
  updateEnquirySchema,
  updateSettingsSchema,
} from '../../lib/validation.ts';
import {
  AuthRequest,
  canAccessProperty,
  getAllowedPropertyIds,
  requireAuth,
  requireRole,
} from '../../middleware/auth.ts';
import {
  canAccessNoticeScope,
  canAccessOrganizationSettings,
  canAttachUploadedFileReference,
  isUploadedFileReference,
  parseUploadedFileId,
  resolvePropertyFilter,
} from './authorization.ts';
import { logAudit, recordAuditTx, redactAuditLogForRead } from '../audit.ts';
import { createInvitation, deliverInvitation, InvitationConflictError, revokeInvitation } from '../invitations.ts';
import { emailTemplates } from '../emailTemplates.ts';
import { validateEmailForAccountFlow } from '../emailValidation.ts';
import { enqueueOutboxNotificationSafe, formatIstTimestamp } from '../transactionalOutbox.ts';
import { logServerError } from '../safeLogger.ts';
import { adjustExpense, createExpenseRecord, listExpenseLedgerRows } from '../expenseLedger.ts';
import {
  normalizePaymentMethodsList,
  resolveOrganizationPaymentMethods,
  syncLegacyOrgPaymentFields,
} from '../../lib/upiPayment.ts';
import { resolveWhatsAppUnitPricePaise } from '../whatsappBillingConfig.ts';
import { resolveNormalizedAutomationTriggers } from '../notificationOutboxWorker.ts';
import { IMAGE_MIME_TYPES } from '../../lib/fileValidation.ts';
import {
  excludeHistoricalBillingRecords,
  isActiveHostelProperty,
  isHistoricalTenantRecord,
} from '../historicalLogbookPolicy.ts';
import {
  acquireAdvisoryLockIfSupported,
  buildConflictPayload,
  extractRequestIdempotencyKey,
  isPgUniqueViolation,
  normalizeComparableText,
} from '../utils/duplicatePrevention.ts';
import { applyEnquiryMasking, DEFAULT_LEAD_MONETIZATION_CONFIG, type LeadMonetizationConfig } from '../../lib/leadMonetization.ts';
import {
  buildOrgLeadAccessContext,
  confirmLeadPackCheckoutOrder,
  createLeadPackCheckoutOrder,
  LeadCreditError,
  resolveEffectiveLeadConfig,
  unlockEnquiryWithLeadCredit,
} from '../leadCredits.ts';
import { getSubscriptionPaymentAdapter, type SubscriptionPaymentAdapter } from '../paymentAdapter.ts';

export const operationsRouter = Router();

// ---------- COMPLAINTS ----------
operationsRouter.get('/complaints', requireAuth, requireRole('OWNER', 'MANAGER'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const orgProps = await db
      .select()
      .from(schema.properties)
      .where(and(eq(schema.properties.organizationId, user.organizationId), isNull(schema.properties.deletedAt)));
    const allowedIds = getAllowedPropertyIds(user, orgProps.map((p) => p.id));
    if (allowedIds.length === 0) return res.json({ complaints: [], staff: [] });

    const [rows, tenants, beds, rooms, staff, comments] = await Promise.all([
      db
        .select()
        .from(schema.complaints)
        .where(
          and(
            eq(schema.complaints.organizationId, user.organizationId),
            inArray(schema.complaints.propertyId, allowedIds)
          )
        )
        .orderBy(desc(schema.complaints.createdAt)),
      db
        .select()
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.organizationId, user.organizationId),
            inArray(schema.tenants.propertyId, allowedIds),
            isNull(schema.tenants.deletedAt)
          )
        ),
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
        .select({
          id: schema.users.id,
          name: schema.users.name,
          role: schema.users.role,
          assignedPropertyIds: schema.users.assignedPropertyIds,
        })
        .from(schema.users)
        .where(eq(schema.users.organizationId, user.organizationId)),
      db
        .select()
        .from(schema.complaintComments)
        .where(
          and(
            eq(schema.complaintComments.organizationId, user.organizationId),
            inArray(
              schema.complaintComments.complaintId,
              db
                .select({ id: schema.complaints.id })
                .from(schema.complaints)
                .where(
                  and(
                    eq(schema.complaints.organizationId, user.organizationId),
                    inArray(schema.complaints.propertyId, allowedIds)
                  )
                )
            )
          )
        )
        .orderBy(schema.complaintComments.createdAt),
    ]);

    const visibleStaff = staff.filter(
      (member) =>
        user.role === 'OWNER' ||
        member.role === 'OWNER' ||
        member.assignedPropertyIds.some((id) => allowedIds.includes(id))
    );
    const propMap = new Map(orgProps.map((p) => [p.id, p]));
    const tenantMap = new Map(tenants.map((t) => [t.id, t]));
    const bedMap = new Map(beds.map((b) => [b.id, b]));
    const roomMap = new Map(rooms.map((room) => [room.id, room]));
    const staffMap = new Map(visibleStaff.map((member) => [member.id, member]));

    const enriched = rows.map((c) => {
      const tenantCandidate = tenantMap.get(c.tenantId);
      const tenant = tenantCandidate?.propertyId === c.propertyId ? tenantCandidate : undefined;
      const bed = tenant?.bedId ? bedMap.get(tenant.bedId) : undefined;
      const room = bed ? roomMap.get(bed.roomId) : undefined;
      return {
        ...c,
        propertyName: propMap.get(c.propertyId)?.name || '',
        tenantName: tenant?.name || 'Resident',
        tenantPhone: tenant?.phone || '',
        roomNumber: room?.roomNumber || '',
        bedLabel: bed?.bedLabel || '',
        assignedToName: c.assignedToUserId ? staffMap.get(c.assignedToUserId)?.name || null : null,
        comments: comments.filter((cm) => cm.complaintId === c.id),
      };
    });

    return res.json({
      complaints: enriched,
      staff: visibleStaff
        .filter((member) => member.role === 'OWNER' || member.role === 'MANAGER')
        .map(({ id, name, role }) => ({ id, name, role })),
    });
  } catch (err) {
    logServerError('operations.complaints_list_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to load complaints' });
  }
});

export interface OperationsComplaintDeps {
  database?: typeof db;
  auditTxWriter?: typeof recordAuditTx;
}

export function createPostComplaintHandler(deps: OperationsComplaintDeps = {}) {
  const database = deps.database ?? db;
  const auditTxWriter = deps.auditTxWriter ?? recordAuditTx;

  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const parsed = createComplaintSchema.safeParse(req.body);
      if (!parsed.success || !parsed.data.tenantId) {
        return res.status(400).json({ error: 'Valid tenant and complaint details are required' });
      }
      const { key: idempotencyKey, invalid: invalidIdempotencyKey } = extractRequestIdempotencyKey(
        req,
        parsed.data.idempotencyKey
      );
      if (invalidIdempotencyKey) {
        return res.status(400).json({ error: 'Idempotency-Key must be between 8 and 128 characters.' });
      }

      const [tenant] = await database
        .select()
        .from(schema.tenants)
        .where(
          and(eq(schema.tenants.id, parsed.data.tenantId), eq(schema.tenants.organizationId, user.organizationId))
        )
        .limit(1);
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      if (!canAccessProperty(user, tenant.propertyId)) return res.status(403).json({ error: 'Access denied' });
      if (isHistoricalTenantRecord(tenant)) {
        return res.status(409).json({ error: 'Complaints cannot be logged for historical logbook stays.' });
      }
      const [prop] = await database
        .select({ id: schema.properties.id, recordStatus: schema.properties.recordStatus, deletedAt: schema.properties.deletedAt })
        .from(schema.properties)
        .where(and(eq(schema.properties.id, tenant.propertyId), eq(schema.properties.organizationId, user.organizationId)))
        .limit(1);
      if (!prop || !isActiveHostelProperty(prop)) {
        return res.status(409).json({ error: 'Complaints cannot be logged for archived or closed hostels.' });
      }

      let photoFileId: number | null = null;
      if (isUploadedFileReference(parsed.data.photoUrl)) {
        photoFileId = parseUploadedFileId(parsed.data.photoUrl);
        if (photoFileId === null) {
          return res.status(400).json({ error: 'Invalid complaint photo file URL' });
        }
      }

      const txResult = await database.transaction(async (tx) => {
        await acquireAdvisoryLockIfSupported(tx, 'complaint-tenant', tenant.id);

        if (idempotencyKey) {
          const [replayComplaint] = await tx
            .select()
            .from(schema.complaints)
            .where(
              and(
                eq(schema.complaints.organizationId, user.organizationId),
                eq(schema.complaints.idempotencyKey, idempotencyKey)
              )
            )
            .limit(1);
          if (replayComplaint) {
            return { created: replayComplaint, idempotentReplay: true as const };
          }
        }

        if (!parsed.data.confirmDuplicate && typeof (tx as { execute?: unknown }).execute === 'function') {
          const openRows = await tx
            .select()
            .from(schema.complaints)
            .where(
              and(
                eq(schema.complaints.organizationId, user.organizationId),
                eq(schema.complaints.tenantId, tenant.id),
                inArray(schema.complaints.status, ['OPEN', 'IN_PROGRESS'])
              )
            );
          const dupOpen = openRows.find(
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
          const [boundFile] = await tx
            .update(schema.uploadedFiles)
            .set({ tenantId: photoFile.tenantId ?? tenant.id })
            .where(
              and(
                eq(schema.uploadedFiles.id, photoFileId),
                eq(schema.uploadedFiles.organizationId, user.organizationId),
                eq(schema.uploadedFiles.ownerUserId, user.id),
                eq(schema.uploadedFiles.status, 'READY'),
                or(isNull(schema.uploadedFiles.tenantId), eq(schema.uploadedFiles.tenantId, tenant.id))
              )
            )
            .returning({ id: schema.uploadedFiles.id });
          if (!boundFile) {
            return { conflict: true as const };
          }
        }

        const [created] = await tx
          .insert(schema.complaints)
          .values({
            organizationId: user.organizationId,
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

        await auditTxWriter(tx, {
          organizationId: user.organizationId,
          propertyId: tenant.propertyId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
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

        return { created, idempotentReplay: false as const };
      });

      if ('denied' in txResult && txResult.denied) {
        return res.status(403).json({ error: 'You can only attach your own ready uploaded complaint photos' });
      }
      if ('conflict' in txResult && txResult.conflict) {
        return res.status(409).json({ error: 'Complaint photo is no longer available. Please upload again.' });
      }
      if ('duplicateOpen' in txResult && txResult.duplicateOpen) {
        return res.status(409).json(
          buildConflictPayload({
            error: `An open complaint "${txResult.duplicateOpen.title}" (#${txResult.duplicateOpen.id}) already exists for this resident.`,
            code: 'DUPLICATE_COMPLAINT',
            conflictRecord: {
              entityType: 'COMPLAINT',
              id: txResult.duplicateOpen.id,
              label: txResult.duplicateOpen.title,
              viewUrl: '/dashboard/complaints',
              status: txResult.duplicateOpen.status,
            },
          })
        );
      }

      if (!deps.database) {
        const [[tenantAckRow], [propAckRow]] = await Promise.all([
          db
            .select({
              id: schema.tenants.id,
              name: schema.tenants.name,
              email: schema.tenants.email,
              userId: schema.tenants.userId,
              emailNotificationConsent: schema.tenants.emailNotificationConsent,
              emailNotificationOptOutAt: schema.tenants.emailNotificationOptOutAt,
            })
            .from(schema.tenants)
            .where(and(eq(schema.tenants.id, txResult.created.tenantId!), eq(schema.tenants.organizationId, user.organizationId)))
            .limit(1),
          db
            .select({ name: schema.properties.name })
            .from(schema.properties)
            .where(eq(schema.properties.id, txResult.created.propertyId))
            .limit(1),
        ]);
        if (tenantAckRow?.userId) {
          await enqueueOutboxNotificationSafe({
            organizationId: user.organizationId,
            propertyId: txResult.created.propertyId,
            tenantId: tenantAckRow.id,
            userId: tenantAckRow.userId,
            channel: 'IN_APP',
            notificationType: 'COMPLAINT_UPDATE',
            idempotencyKey: `complaint-ack:${txResult.created.id}:in_app`,
            payloadJson: {
              subject: `Complaint #${txResult.created.id} logged`,
              body: `We received your request: ${txResult.created.title}`,
            },
          });
        }
      }

      return res.status(txResult.idempotentReplay ? 200 : 201).json({
        complaint: txResult.created,
        idempotentReplay: txResult.idempotentReplay,
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        return res.status(409).json(
          buildConflictPayload({ error: 'Duplicate complaint submission prevented.', code: 'DUPLICATE_COMPLAINT' })
        );
      }
      logServerError('operations.complaint_create_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
      return res.status(500).json({ error: 'Failed to log complaint' });
    }
  };
}

operationsRouter.post('/complaints', requireAuth, requireRole('OWNER', 'MANAGER'), createPostComplaintHandler());

operationsRouter.patch('/complaints/:id', requireAuth, requireRole('OWNER', 'MANAGER'),  async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Invalid complaint ID' });
    }
    const parsed = updateComplaintSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update' });
    }

    const [existing] = await db
      .select()
      .from(schema.complaints)
      .where(and(eq(schema.complaints.id, id), eq(schema.complaints.organizationId, user.organizationId)))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Complaint not found' });
    if (!canAccessProperty(user, existing.propertyId)) return res.status(403).json({ error: 'Access denied' });

    const updated = await db.transaction(async (tx) => {
      const [saved] = await tx
        .update(schema.complaints)
        .set({
          status: parsed.data.status ?? existing.status,
          priority: parsed.data.priority ?? existing.priority,
          assignedToUserId:
            parsed.data.assignedToUserId !== undefined ? parsed.data.assignedToUserId : existing.assignedToUserId,
          resolvedAt:
            parsed.data.status === 'RESOLVED'
              ? new Date()
              : parsed.data.status
                ? null
                : existing.resolvedAt,
          updatedAt: new Date(),
        })
        .where(eq(schema.complaints.id, id))
        .returning();

      let semanticAction = 'COMPLAINT_UPDATED';
      if (parsed.data.status === 'RESOLVED' && existing.status !== 'RESOLVED') {
        semanticAction = 'COMPLAINT_RESOLVED';
      } else if (existing.status === 'RESOLVED' && parsed.data.status && parsed.data.status !== 'RESOLVED') {
        semanticAction = 'COMPLAINT_REOPENED';
      } else if (
        parsed.data.assignedToUserId !== undefined &&
        parsed.data.assignedToUserId !== existing.assignedToUserId &&
        parsed.data.status === undefined
      ) {
        semanticAction = 'COMPLAINT_ASSIGNED';
      } else if (parsed.data.status && parsed.data.status !== existing.status) {
        semanticAction = 'COMPLAINT_STATUS_CHANGED';
      }

      await recordAuditTx(tx, {
        organizationId: user.organizationId,
        propertyId: existing.propertyId,
        actorUserId: user.id,
        actorName: user.name,
        actorRole: user.role,
        action: semanticAction,
        module: 'COMPLAINT',
        eventCategory: 'STATUS_CHANGE',
        entityType: 'COMPLAINT',
        entityId: id,
        previousValue: {
          status: existing.status,
          priority: existing.priority,
          assignedToUserId: existing.assignedToUserId,
        },
        newValue: {
          status: saved.status,
          priority: saved.priority,
          assignedToUserId: saved.assignedToUserId,
        },
        metadata: {
          propertyId: existing.propertyId,
          status: saved.status,
          priority: saved.priority,
          assignedToUserId: saved.assignedToUserId,
        },
      });
      return saved;
    });

    if (existing.tenantId && parsed.data.status && parsed.data.status !== existing.status) {
      const [[tenantRow], [propRow]] = await Promise.all([
        db
          .select({
            id: schema.tenants.id,
            name: schema.tenants.name,
            email: schema.tenants.email,
            phone: schema.tenants.phone,
            userId: schema.tenants.userId,
            emailNotificationConsent: schema.tenants.emailNotificationConsent,
            emailNotificationOptOutAt: schema.tenants.emailNotificationOptOutAt,
            whatsappNotificationConsent: schema.tenants.whatsappNotificationConsent,
            whatsappNotificationOptOutAt: schema.tenants.whatsappNotificationOptOutAt,
          })
          .from(schema.tenants)
          .where(and(eq(schema.tenants.id, existing.tenantId), eq(schema.tenants.organizationId, user.organizationId)))
          .limit(1),
        db
          .select({ name: schema.properties.name })
          .from(schema.properties)
          .where(eq(schema.properties.id, existing.propertyId))
          .limit(1),
      ]);
      if (tenantRow) {
        const keyBase = `complaint-status:${updated.id}:${updated.status}:${updated.updatedAt.getTime()}`;
        if (tenantRow.userId) {
          await enqueueOutboxNotificationSafe({
            organizationId: user.organizationId,
            propertyId: existing.propertyId,
            tenantId: tenantRow.id,
            userId: tenantRow.userId,
            channel: 'IN_APP',
            notificationType: 'COMPLAINT_UPDATE',
            idempotencyKey: `${keyBase}:in_app`,
            payloadJson: {
              subject: `Complaint updated: ${updated.status}`,
              body: `${updated.title} is now ${updated.status.replaceAll('_', ' ')}.`,
            },
          });
        }
        if (tenantRow.phone && !tenantRow.whatsappNotificationOptOutAt && tenantRow.whatsappNotificationConsent) {
          await enqueueOutboxNotificationSafe({
            organizationId: user.organizationId,
            propertyId: existing.propertyId,
            tenantId: tenantRow.id,
            userId: tenantRow.userId,
            channel: 'WHATSAPP',
            notificationType: 'COMPLAINT_UPDATE',
            idempotencyKey: `${keyBase}:wa`,
            payloadJson: {
              recipient: tenantRow.phone,
              complaintTitle: updated.title,
              status: updated.status,
            },
          });
        }
      }
    }

    return res.json({ complaint: updated });
  } catch (err) {
    logServerError('operations.complaint_update_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to update complaint' });
  }
});

operationsRouter.post('/complaints/:id/comments', requireAuth, requireRole('OWNER', 'MANAGER'),  async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const complaintId = Number(req.params.id);
    if (!Number.isSafeInteger(complaintId) || complaintId < 1) {
      return res.status(400).json({ error: 'Invalid complaint ID' });
    }
    const body = String(req.body?.body || '').trim();
    if (body.length < 2) return res.status(400).json({ error: 'Comment text is required' });

    const [existing] = await db
      .select()
      .from(schema.complaints)
      .where(and(eq(schema.complaints.id, complaintId), eq(schema.complaints.organizationId, user.organizationId)))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Complaint not found' });
    if (!canAccessProperty(user, existing.propertyId)) return res.status(403).json({ error: 'Access denied' });

    const { key: idempotencyKey, invalid: invalidIdempotencyKey } = extractRequestIdempotencyKey(
      req,
      req.body?.idempotencyKey
    );
    if (invalidIdempotencyKey) {
      return res.status(400).json({ error: 'Idempotency-Key must be between 8 and 128 characters.' });
    }

    const commentResult = await db.transaction(async (tx) => {
      await acquireAdvisoryLockIfSupported(tx, 'complaint-comment', complaintId);
      if (idempotencyKey) {
        const [replay] = await tx
          .select()
          .from(schema.complaintComments)
          .where(
            and(
              eq(schema.complaintComments.organizationId, user.organizationId),
              eq(schema.complaintComments.idempotencyKey, idempotencyKey)
            )
          )
          .limit(1);
        if (replay) return { comment: replay, idempotentReplay: true };
      }

      const [createdComment] = await tx
        .insert(schema.complaintComments)
        .values({
          organizationId: user.organizationId,
          complaintId,
          authorUserId: user.id,
          authorName: user.name,
          authorRole: user.role,
          body,
          idempotencyKey,
        })
        .returning();

      await recordAuditTx(tx, {
        organizationId: user.organizationId,
        propertyId: existing.propertyId,
        actorUserId: user.id,
        actorName: user.name,
        actorRole: user.role,
        action: 'COMPLAINT_COMMENT_ADDED',
        module: 'COMPLAINT',
        eventCategory: 'UPDATE',
        entityType: 'COMPLAINT',
        entityId: complaintId,
        idempotencyKey: `cmp-cmt:${createdComment.id}`,
        metadata: { propertyId: existing.propertyId, complaintId },
      });
      return { comment: createdComment, idempotentReplay: false };
    });

    return res.status(commentResult.idempotentReplay ? 200 : 201).json({
      comment: commentResult.comment,
      idempotentReplay: commentResult.idempotentReplay,
    });
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return res.status(409).json(
        buildConflictPayload({ error: 'Duplicate comment prevented.', code: 'DUPLICATE_COMMENT' })
      );
    }
    logServerError('operations.complaint_comment_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to post comment' });
  }
});

// ---------- NOTICES ----------
operationsRouter.get('/notices', requireAuth, requireRole('OWNER', 'MANAGER'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const [rows, props] = await Promise.all([
      db
        .select()
        .from(schema.notices)
        .where(and(eq(schema.notices.organizationId, user.organizationId), isNull(schema.notices.archivedAt)))
        .orderBy(desc(schema.notices.pinned), desc(schema.notices.createdAt)),
      db
        .select()
        .from(schema.properties)
        .where(and(eq(schema.properties.organizationId, user.organizationId), isNull(schema.properties.deletedAt))),
    ]);

    const propMap = new Map(props.map((p) => [p.id, p]));
    const allowedSet = new Set(getAllowedPropertyIds(user, props.map((p) => p.id)));

    const visible = rows
      .filter((n) => n.propertyId === null || allowedSet.has(n.propertyId))
      .map((n) => ({
        ...n,
        propertyName: n.propertyId ? propMap.get(n.propertyId)?.name || 'Property' : 'All Properties',
      }));

    return res.json({ notices: visible });
  } catch (err) {
    logServerError('operations.notices_list_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to load notices' });
  }
});

operationsRouter.post('/notices', requireAuth, requireRole('OWNER', 'MANAGER'),  async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const parsed = createNoticeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid notice' });
    }
    const { key: idempotencyKey, invalid: invalidIdempotencyKey } = extractRequestIdempotencyKey(
      req,
      parsed.data.idempotencyKey
    );
    if (invalidIdempotencyKey) {
      return res.status(400).json({ error: 'Idempotency-Key must be between 8 and 128 characters.' });
    }
    if (!canAccessNoticeScope(user, parsed.data.propertyId ?? null)) {
      return res.status(403).json({ error: 'Access denied to target property' });
    }

    const noticeTxResult = await db.transaction(async (tx) => {
      await acquireAdvisoryLockIfSupported(tx, 'org-notice', user.organizationId);
      if (idempotencyKey) {
        const [replayNotice] = await tx
          .select()
          .from(schema.notices)
          .where(
            and(
              eq(schema.notices.organizationId, user.organizationId),
              eq(schema.notices.idempotencyKey, idempotencyKey)
            )
          )
          .limit(1);
        if (replayNotice) return { notice: replayNotice, idempotentReplay: true as const };
      }

      const recentNotices = await tx
        .select()
        .from(schema.notices)
        .where(
          and(
            eq(schema.notices.organizationId, user.organizationId),
            isNull(schema.notices.archivedAt)
          )
        );
      const cutoffMs = Date.now() - 30_000;
      const recentDup = recentNotices.find(
        (n) =>
          (n.propertyId ?? null) === (parsed.data.propertyId ?? null) &&
          normalizeComparableText(n.title) === normalizeComparableText(parsed.data.title) &&
          normalizeComparableText(n.body) === normalizeComparableText(parsed.data.body) &&
          new Date(n.createdAt).getTime() >= cutoffMs
      );
      if (recentDup) {
        return { duplicateNotice: recentDup };
      }

      const [inserted] = await tx
        .insert(schema.notices)
        .values({
          organizationId: user.organizationId,
          propertyId: parsed.data.propertyId ?? null,
          title: parsed.data.title,
          body: parsed.data.body,
          pinned: parsed.data.pinned,
          createdByUserId: user.id,
          createdByName: user.name,
          idempotencyKey,
        })
        .returning();
      return { notice: inserted, idempotentReplay: false as const };
    });

    if ('duplicateNotice' in noticeTxResult && noticeTxResult.duplicateNotice) {
      return res.status(409).json(
        buildConflictPayload({
          error: `Notice "${noticeTxResult.duplicateNotice.title}" was just published moments ago.`,
          code: 'DUPLICATE_NOTICE',
          conflictRecord: {
            entityType: 'NOTICE',
            id: noticeTxResult.duplicateNotice.id,
            label: noticeTxResult.duplicateNotice.title,
            viewUrl: '/dashboard/notices',
          },
        })
      );
    }

    const created = noticeTxResult.notice;
    if (noticeTxResult.idempotentReplay) {
      return res.status(200).json({ notice: created, idempotentReplay: true });
    }

    await logAudit({
      user,
      propertyId: created.propertyId,
      action: 'NOTICE_PUBLISHED',
      module: 'NOTICE',
      eventCategory: 'CREATE',
      entityType: 'NOTICE',
      entityId: created.id,
      idempotencyKey: `notice-pub:${created.id}`,
      metadata: { propertyId: created.propertyId, pinned: created.pinned },
    });

    const noticeTenants = await db
      .select({
        id: schema.tenants.id,
        propertyId: schema.tenants.propertyId,
        userId: schema.tenants.userId,
      })
      .from(schema.tenants)
      .where(
        and(
          eq(schema.tenants.organizationId, user.organizationId),
          inArray(schema.tenants.status, ['ACTIVE', 'NOTICE']),
          isNull(schema.tenants.deletedAt),
          ...(created.propertyId ? [eq(schema.tenants.propertyId, created.propertyId)] : [])
        )
      )
      .limit(500);
    for (const nt of noticeTenants) {
      if (nt.userId) {
        await enqueueOutboxNotificationSafe({
          organizationId: user.organizationId,
          propertyId: nt.propertyId,
          tenantId: nt.id,
          userId: nt.userId,
          channel: 'IN_APP',
          notificationType: 'NOTICE_BROADCAST',
          idempotencyKey: `notice:${created.id}:tenant:${nt.id}:in_app`,
          payloadJson: {
            subject: created.title,
            body: created.body.slice(0, 240),
          },
        });
      }
    }

    return res.status(201).json({ notice: created });
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return res.status(409).json(
        buildConflictPayload({ error: 'Duplicate notice submission prevented.', code: 'DUPLICATE_NOTICE' })
      );
    }
    logServerError('operations.notice_create_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to publish notice' });
  }
});

operationsRouter.patch('/notices/:id', requireAuth, requireRole('OWNER', 'MANAGER'),  async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const id = Number(req.params.id);
    const [existing] = await db
      .select()
      .from(schema.notices)
      .where(
        and(
          eq(schema.notices.id, id),
          eq(schema.notices.organizationId, user.organizationId),
          isNull(schema.notices.archivedAt)
        )
      )
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Notice not found' });
    if (!canAccessNoticeScope(user, existing.propertyId)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const parsed = createNoticeSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid notice update' });
    }
    const targetPropertyId = parsed.data.propertyId !== undefined ? parsed.data.propertyId : existing.propertyId;
    if (!canAccessNoticeScope(user, targetPropertyId)) {
      return res.status(403).json({ error: 'Access denied to target property' });
    }

    const [updated] = await db
      .update(schema.notices)
      .set({
        title: parsed.data.title ?? existing.title,
        body: parsed.data.body ?? existing.body,
        propertyId: parsed.data.propertyId !== undefined ? parsed.data.propertyId : existing.propertyId,
        pinned: parsed.data.pinned !== undefined ? parsed.data.pinned : existing.pinned,
        updatedAt: new Date(),
      })
      .where(eq(schema.notices.id, id))
      .returning();

    await logAudit({
      user,
      propertyId: updated.propertyId,
      action: 'NOTICE_UPDATED',
      module: 'NOTICE',
      eventCategory: 'UPDATE',
      entityType: 'NOTICE',
      entityId: id,
      metadata: { propertyId: updated.propertyId, pinned: updated.pinned },
    });

    return res.json({ notice: updated });
  } catch (err) {
    logServerError('operations.notice_update_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to update notice' });
  }
});

operationsRouter.delete('/notices/:id', requireAuth, requireRole('OWNER', 'MANAGER'),  async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const id = Number(req.params.id);
    const [existing] = await db
      .select()
      .from(schema.notices)
      .where(
        and(
          eq(schema.notices.id, id),
          eq(schema.notices.organizationId, user.organizationId),
          isNull(schema.notices.archivedAt)
        )
      )
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Notice not found' });
    if (!canAccessNoticeScope(user, existing.propertyId)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const archivedAt = new Date();
    await db
      .update(schema.notices)
      .set({ archivedAt, updatedAt: archivedAt })
      .where(
        and(
          eq(schema.notices.id, id),
          eq(schema.notices.organizationId, user.organizationId),
          isNull(schema.notices.archivedAt)
        )
      );
    await logAudit({
      user,
      propertyId: existing.propertyId,
      action: 'NOTICE_ARCHIVED',
      module: 'NOTICE',
      eventCategory: 'DELETE',
      entityType: 'NOTICE',
      entityId: id,
      idempotencyKey: `notice-arch:${id}`,
      metadata: { propertyId: existing.propertyId },
    });
    return res.json({ ok: true });
  } catch (err) {
    logServerError('operations.notice_delete_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to delete notice' });
  }
});

// ---------- ENQUIRIES / LEADS ----------
export interface EnquiriesHandlerDeps {
  database?: typeof db;
  paymentAdapter?: SubscriptionPaymentAdapter;
  leadConfig?: LeadMonetizationConfig;
}

export function createGetEnquiriesHandler(deps: EnquiriesHandlerDeps = {}) {
  const database = deps.database ?? db;
  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const [props, ctx] = await Promise.all([
        database
          .select()
          .from(schema.properties)
          .where(and(eq(schema.properties.organizationId, user.organizationId), isNull(schema.properties.deletedAt))),
        buildOrgLeadAccessContext({
          executor: database,
          organizationId: user.organizationId,
          config: deps.leadConfig,
        }),
      ]);
      const allowedIds = getAllowedPropertyIds(user, props.map((p) => p.id));
      if (allowedIds.length === 0) {
        return res.json({ enquiries: [], leadMonetizationSummary: ctx.summary });
      }

      const rows = await database
        .select()
        .from(schema.enquiries)
        .where(
          and(
            eq(schema.enquiries.organizationId, user.organizationId),
            inArray(schema.enquiries.propertyId, allowedIds)
          )
        )
        .orderBy(desc(schema.enquiries.createdAt));

      const propMap = new Map(props.map((p) => [p.id, p]));
      const fallbackConfig = deps.leadConfig ?? DEFAULT_LEAD_MONETIZATION_CONFIG;
      return res.json({
        enquiries: rows.map((e) => {
          const access = ctx.accessByEnquiryId.get(e.id) ?? {
            enquiryId: e.id,
            monthKey: ctx.summary.monthKey,
            isUnlocked: !ctx.summary.leadMonetizationEnabled,
            isMasked: ctx.summary.leadMonetizationEnabled,
            accessReason: ctx.summary.leadMonetizationEnabled ? ('LOCKED' as const) : ('FREE_LAUNCH' as const),
          };
          return applyEnquiryMasking(
            {
              ...e,
              propertyName: propMap.get(e.propertyId)?.name || '',
            },
            access
          );
        }),
        leadMonetizationSummary: {
          ...ctx.summary,
          leadPackCredits: ctx.summary.leadPackCredits ?? fallbackConfig.leadPackCredits,
        },
      });
    } catch (err) {
      logServerError('operations.enquiries_list_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
      return res.status(500).json({ error: 'Failed to load enquiries' });
    }
  };
}

export function createUnlockEnquiryHandler(deps: EnquiriesHandlerDeps = {}) {
  const database = deps.database ?? db;
  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id) || id < 1) {
        return res.status(400).json({ error: 'Invalid enquiry ID' });
      }
      const props = await database
        .select({ id: schema.properties.id, name: schema.properties.name })
        .from(schema.properties)
        .where(and(eq(schema.properties.organizationId, user.organizationId), isNull(schema.properties.deletedAt)));
      const allowedIds = getAllowedPropertyIds(user, props.map((p) => p.id));

      const result = await unlockEnquiryWithLeadCredit({
        database,
        organizationId: user.organizationId,
        enquiryId: id,
        allowedPropertyIds: allowedIds,
        actor: { id: user.id, name: user.name, role: user.role },
        config: deps.leadConfig,
      });

      const propName = props.find((p) => p.id === result.enquiry.propertyId)?.name || '';
      return res.json({
        alreadyUnlocked: result.alreadyUnlocked,
        enquiry: { ...result.enquiry, propertyName: propName },
        leadMonetizationSummary: result.summary,
      });
    } catch (err) {
      if (err instanceof LeadCreditError) {
        const cfg = await resolveEffectiveLeadConfig(deps.leadConfig).catch(
          () => DEFAULT_LEAD_MONETIZATION_CONFIG
        );
        return res.status(err.statusCode).json({
          code: err.code,
          error: err.message,
          leadPackCredits: cfg.leadPackCredits,
          leadPackPricePaise: cfg.leadPackPricePaise,
        });
      }
      logServerError('operations.enquiry_unlock_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
      return res.status(500).json({ error: 'Could not unlock lead contact right now' });
    }
  };
}

export function createLeadPackCheckoutHandler(deps: EnquiriesHandlerDeps = {}) {
  const database = deps.database ?? db;
  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const adapter = deps.paymentAdapter ?? getSubscriptionPaymentAdapter('RAZORPAY');
      const result = await createLeadPackCheckoutOrder({
        database,
        organizationId: user.organizationId,
        actor: { id: user.id, name: user.name, role: user.role },
        idempotencyKey: req.header('idempotency-key') ?? undefined,
        adapter,
        config: deps.leadConfig,
      });
      return res.status(201).json(result);
    } catch (err) {
      if (err instanceof LeadCreditError) {
        return res.status(err.statusCode).json({ code: err.code, error: err.message });
      }
      logServerError('operations.lead_pack_checkout_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
      return res.status(500).json({ error: 'Could not start lead pack checkout' });
    }
  };
}

export function createLeadPackConfirmHandler(deps: EnquiriesHandlerDeps = {}) {
  const database = deps.database ?? db;
  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const providerOrderId =
        typeof req.body?.razorpay_order_id === 'string' ? req.body.razorpay_order_id.trim() : '';
      const providerPaymentId =
        typeof req.body?.razorpay_payment_id === 'string' ? req.body.razorpay_payment_id.trim() : '';
      const signature =
        typeof req.body?.razorpay_signature === 'string' ? req.body.razorpay_signature.trim() : '';
      if (!providerOrderId || !providerPaymentId || !signature) {
        return res.status(400).json({ error: 'Razorpay payment confirmation details are required.' });
      }
      const adapter = deps.paymentAdapter ?? getSubscriptionPaymentAdapter('RAZORPAY');
      const result = await confirmLeadPackCheckoutOrder({
        database,
        organizationId: user.organizationId,
        actor: { id: user.id, name: user.name, role: user.role },
        providerOrderId,
        providerPaymentId,
        signature,
        adapter,
        config: deps.leadConfig,
      });
      return res.json({
        alreadyCredited: result.alreadyCredited,
        creditsAdded: result.creditsAdded,
        amountPaise: result.amountPaise,
        leadMonetizationSummary: result.summary,
        message: result.alreadyCredited
          ? 'Lead pack credits were already added to your account.'
          : `${result.creditsAdded} lead unlock credits added to your account.`,
      });
    } catch (err) {
      if (err instanceof LeadCreditError) {
        return res.status(err.statusCode).json({ code: err.code, error: err.message });
      }
      logServerError('operations.lead_pack_confirm_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
      return res.status(500).json({ error: 'Could not verify lead pack payment' });
    }
  };
}

operationsRouter.get('/enquiries', requireAuth, requireRole('OWNER', 'MANAGER'), createGetEnquiriesHandler());
operationsRouter.post('/enquiries/lead-pack/checkout', requireAuth, requireRole('OWNER'), createLeadPackCheckoutHandler());
operationsRouter.post('/enquiries/lead-pack/confirm', requireAuth, requireRole('OWNER'), createLeadPackConfirmHandler());
operationsRouter.post('/enquiries/:id/unlock', requireAuth, requireRole('OWNER', 'MANAGER'), createUnlockEnquiryHandler());

operationsRouter.patch('/enquiries/:id', requireAuth, requireRole('OWNER', 'MANAGER'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid enquiry ID' });
    const parsed = updateEnquirySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid enquiry update' });
    }

    const [existing] = await db
      .select()
      .from(schema.enquiries)
      .where(and(eq(schema.enquiries.id, id), eq(schema.enquiries.organizationId, user.organizationId)))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Enquiry not found' });
    if (!canAccessProperty(user, existing.propertyId)) return res.status(403).json({ error: 'Access denied' });

    const [updated] = await db
      .update(schema.enquiries)
      .set({
        status: parsed.data.status,
        notes: parsed.data.notes,
        updatedAt: new Date(),
      })
      .where(eq(schema.enquiries.id, id))
      .returning();

    const ctx = await buildOrgLeadAccessContext({
      executor: db,
      organizationId: user.organizationId,
    });
    const access = ctx.accessByEnquiryId.get(updated.id) ?? {
      enquiryId: updated.id,
      monthKey: ctx.summary.monthKey,
      isUnlocked: !ctx.summary.leadMonetizationEnabled,
      isMasked: ctx.summary.leadMonetizationEnabled,
      accessReason: ctx.summary.leadMonetizationEnabled ? ('LOCKED' as const) : ('FREE_LAUNCH' as const),
    };

    return res.json({ enquiry: applyEnquiryMasking(updated, access) });
  } catch (err) {
    logServerError('operations.enquiry_update_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to update enquiry' });
  }
});

// ---------- EXPENSES & P&L REPORT ----------
export interface OperationsExpensesDeps {
  database?: typeof db;
  listExpenses?: typeof listExpenseLedgerRows;
}

export function createGetExpensesHandler(deps: OperationsExpensesDeps = {}) {
  const database = deps.database ?? db;
  const listExpenses = deps.listExpenses ?? listExpenseLedgerRows;

  return async (req: AuthRequest, res: Response) => {
  try {
    const user = req.user!;
    const rawProps = await database
      .select()
      .from(schema.properties)
      .where(and(eq(schema.properties.organizationId, user.organizationId), isNull(schema.properties.deletedAt)));
    const activeProps = rawProps.filter(isActiveHostelProperty);
    const allowedIds = getAllowedPropertyIds(user, activeProps.map((p) => p.id));

    if (req.query.propertyId !== undefined) {
      const rawParam = typeof req.query.propertyId === 'string' ? req.query.propertyId : String(req.query.propertyId);
      if (/^\d+$/.test(rawParam)) {
        const requestedId = Number(rawParam);
        const rawMatch = rawProps.find((p) => p.id === requestedId);
        if (rawMatch && !isActiveHostelProperty(rawMatch)) {
          if (!canAccessProperty(user, requestedId)) {
            return res.status(403).json({ error: 'Access denied to this property' });
          }
          return res.status(409).json({ error: 'Archived or closed hostels are excluded from active expenses and P&L reporting.' });
        }
      }
    }

    const propertyFilter = resolvePropertyFilter(req.query.propertyId, allowedIds);
    if (propertyFilter.kind === 'invalid') {
      return res.status(400).json({ error: 'Invalid propertyId filter' });
    }
    if (propertyFilter.kind === 'forbidden') {
      return res.status(403).json({ error: 'Access denied to this property' });
    }
    const targetIds = propertyFilter.kind === 'selected' ? [propertyFilter.propertyId] : allowedIds;
    if (targetIds.length === 0) return res.json({ expenses: [], pnl: [] });

    const [expenseRows, invoiceRows, approvedPaymentRows, tenantRows] = await Promise.all([
      listExpenses(user.organizationId, targetIds, database),
      database
        .select()
        .from(schema.invoices)
        .where(
          and(
            eq(schema.invoices.organizationId, user.organizationId),
            inArray(schema.invoices.propertyId, targetIds)
          )
        ),
      database
        .select()
        .from(schema.payments)
        .where(
          and(
            eq(schema.payments.organizationId, user.organizationId),
            eq(schema.payments.approvalStatus, 'APPROVED')
          )
        ),
      database
        .select({
          id: schema.tenants.id,
          recordSource: schema.tenants.recordSource,
        })
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.organizationId, user.organizationId),
            inArray(schema.tenants.propertyId, targetIds)
          )
        ),
    ]);

    const { liveInvoices, livePayments } = excludeHistoricalBillingRecords({
      tenants: tenantRows,
      invoices: invoiceRows,
      payments: approvedPaymentRows,
    });

    const todayStr = new Date().toISOString().slice(0, 10);
    const paymentsByInvoice = new Map<number, typeof livePayments>();
    for (const p of livePayments) {
      const arr = paymentsByInvoice.get(p.invoiceId) ?? [];
      arr.push(p);
      paymentsByInvoice.set(p.invoiceId, arr);
    }

    const reconciledInvoices = liveInvoices.map((inv) => ({
      ...inv,
      reconciledPaidAmount: reconcileInvoiceWithPayments(inv, paymentsByInvoice.get(inv.id) ?? [], todayStr)
        .paidAmount,
    }));

    const propMap = new Map(activeProps.map((p) => [p.id, p]));
    const monthSet = new Set<string>();
    for (const inv of reconciledInvoices) {
      monthSet.add(`${inv.periodYear}-${String(inv.periodMonth).padStart(2, '0')}`);
    }
    for (const exp of expenseRows) {
      monthSet.add(exp.expenseDate.slice(0, 7));
    }

    const sortedMonths = Array.from(monthSet).sort().reverse().slice(0, 12);
    const pnl = sortedMonths.map((ym) => {
      const [y, m] = ym.split('-').map(Number);
      const rev = reconciledInvoices
        .filter((i) => i.periodYear === y && i.periodMonth === m)
        .reduce((s, i) => s + i.reconciledPaidAmount, 0);
      const exp = expenseRows
        .filter((e) => e.expenseDate.startsWith(ym))
        .reduce((s, e) => s + e.amount, 0);
      return {
        monthKey: ym,
        label: formatMonthYear(m, y),
        revenue: rev,
        expenses: exp,
        netProfit: rev - exp,
      };
    });

    return res.json({
      expenses: expenseRows.map((e) => ({
        ...e,
        propertyName: propMap.get(e.propertyId)?.name || '',
      })),
      pnl,
    });
  } catch (err) {
    logServerError('operations.expenses_list_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to load expenses and P&L' });
  }
  };
}

operationsRouter.get('/expenses', requireAuth, requireRole('OWNER', 'MANAGER'), createGetExpensesHandler());

export interface OperationsPostExpenseDeps {
  database?: typeof db;
  createExpense?: typeof createExpenseRecord;
}

export function createPostExpenseHandler(deps: OperationsPostExpenseDeps = {}) {
  const database = deps.database ?? db;
  const createExpense = deps.createExpense ?? createExpenseRecord;

  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const parsed = createExpenseRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid expense' });
      }
      if (!canAccessProperty(user, parsed.data.propertyId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }

      const { key: expenseIdempotencyKey } = extractRequestIdempotencyKey(req, parsed.data.idempotencyKey);
      const result = await createExpense(
        {
          actor: user,
          expense: parsed.data,
          idempotencyKey: expenseIdempotencyKey ?? parsed.data.idempotencyKey,
          confirmDuplicate: parsed.data.confirmDuplicate,
        },
        database
      );
      if (result.kind === 'property-not-found') {
        return res.status(403).json({ error: 'Access denied to this property' });
      }
      if (result.kind === 'property-archived') {
        return res.status(409).json({
          error: 'Archived or deleted hostels cannot record new expenses.',
        });
      }
      if (result.kind === 'idempotency-conflict') {
        return res.status(409).json({ error: 'This expense request key was already used with different details.' });
      }
      if (result.kind === 'reference-duplicate') {
        return res.status(409).json(
          buildConflictPayload({
            error: `An expense with bill/transaction reference "${result.existingExpense.reference}" (₹${result.existingExpense.amount}) already exists.`,
            code: 'DUPLICATE_EXPENSE_REFERENCE',
            conflictRecord: {
              entityType: 'EXPENSE',
              id: result.existingExpense.id,
              label: `${result.existingExpense.category} · ₹${result.existingExpense.amount} (${result.existingExpense.expenseDate})`,
              viewUrl: '/dashboard/expenses',
            },
          })
        );
      }
      if (result.kind === 'recent-duplicate') {
        return res.status(409).json(
          buildConflictPayload({
            error: `An identical expense of ₹${result.existingExpense.amount} on ${result.existingExpense.expenseDate} was recorded moments ago.`,
            code: 'DUPLICATE_EXPENSE_RECENT',
            conflictRecord: {
              entityType: 'EXPENSE',
              id: result.existingExpense.id,
              label: `${result.existingExpense.category} · ₹${result.existingExpense.amount}`,
              viewUrl: '/dashboard/expenses',
            },
          })
        );
      }

      const expense = result.expense;
      return res.status(result.kind === 'created' ? 201 : 200).json({
        expense: {
          id: expense.id,
          organizationId: expense.organizationId,
          propertyId: expense.propertyId,
          category: expense.category,
          amount: expense.amount,
          expenseDate: expense.expenseDate,
          vendor: expense.vendor,
          note: expense.note,
          reference: expense.reference ?? '',
          recordedByUserId: expense.recordedByUserId,
          createdAt: expense.createdAt,
          updatedAt: expense.updatedAt,
        },
        duplicate: result.kind === 'duplicate',
      });
    } catch (err) {
      logServerError('operations.expense_create_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
      return res.status(500).json({ error: 'Expense outcome may be uncertain. Retry with the same idempotency key.' });
    }
  };
}

operationsRouter.post('/expenses', requireAuth, requireRole('OWNER', 'MANAGER'), createPostExpenseHandler());

operationsRouter.post(
  '/expenses/:id/adjustments',
  requireAuth,
  requireRole('OWNER', 'MANAGER'),
  async (req: AuthRequest, res) => {
    try {
      const user = req.user!;
      const expenseId = Number(req.params.id);
      if (!Number.isSafeInteger(expenseId) || expenseId < 1) {
        return res.status(404).json({ error: 'Expense not found.' });
      }

      const parsed = expenseAdjustmentSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid expense adjustment.' });
      }

      const allowedPropertyIds = getAllowedPropertyIds(user, user.organizationPropertyIds ?? []);
      const result = await adjustExpense({
        actor: user,
        expenseId,
        allowedPropertyIds,
        adjustment: parsed.data,
      });
      if (result.kind === 'not-found') {
        return res.status(404).json({ error: 'Expense not found.' });
      }
      if (result.kind !== 'created' && result.kind !== 'duplicate') {
        const messages = {
          'idempotency-conflict': 'This adjustment request key was already used with different details.',
          'already-reversed': 'This expense has already been reversed.',
          'no-change': 'The corrected amount must differ from the current amount.',
          'no-balance': 'This expense has no remaining amount to reverse.',
        } as const;
        return res.status(409).json({ error: messages[result.kind] });
      }

      const adjustment = result.adjustment;
      return res.status(result.kind === 'created' ? 201 : 200).json({
        adjustment: {
          id: adjustment.id,
          expenseId: adjustment.expenseId,
          type: adjustment.adjustmentType,
          amountDelta: adjustment.amountDelta,
          targetAmount: adjustment.targetAmount,
          reason: adjustment.reason,
          createdByUserId: adjustment.createdByUserId,
          createdAt: adjustment.createdAt,
        },
        currentAmount: result.currentAmount,
        duplicate: result.kind === 'duplicate',
      });
    } catch (err) {
      logServerError('operations.expense_adjustment_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
      return res.status(500).json({ error: 'Could not adjust expense. Retry the same request safely.' });
    }
  }
);

operationsRouter.get('/reports/pnl.csv', requireAuth, requireRole('OWNER', 'MANAGER'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const props = await db
      .select()
      .from(schema.properties)
      .where(and(eq(schema.properties.organizationId, user.organizationId), isNull(schema.properties.deletedAt)));
    const allowedIds = getAllowedPropertyIds(user, props.map((p) => p.id));
    const propertyFilter = resolvePropertyFilter(req.query.propertyId, allowedIds);
    if (propertyFilter.kind === 'invalid') {
      return res.status(400).json({ error: 'Invalid propertyId filter' });
    }
    if (propertyFilter.kind === 'forbidden') {
      return res.status(403).json({ error: 'Access denied to this property' });
    }
    const targetIds = propertyFilter.kind === 'selected' ? [propertyFilter.propertyId] : allowedIds;

    if (targetIds.length === 0) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="pgdesk-pnl-report.csv"');
      return res.send('Month,Collected Rent (INR),Total Expenses (INR),Net Operating Profit (INR)');
    }

    const [expenseRows, invoiceRows, approvedPaymentRows] = await Promise.all([
      listExpenseLedgerRows(user.organizationId, targetIds),
      db
        .select()
        .from(schema.invoices)
        .where(and(eq(schema.invoices.organizationId, user.organizationId), inArray(schema.invoices.propertyId, targetIds))),
      db
        .select()
        .from(schema.payments)
        .where(and(eq(schema.payments.organizationId, user.organizationId), eq(schema.payments.approvalStatus, 'APPROVED'))),
    ]);

    const todayStr = new Date().toISOString().slice(0, 10);
    const paymentsByInvoice = new Map<number, typeof approvedPaymentRows>();
    for (const p of approvedPaymentRows) {
      const arr = paymentsByInvoice.get(p.invoiceId) ?? [];
      arr.push(p);
      paymentsByInvoice.set(p.invoiceId, arr);
    }

    const reconciledInvoices = invoiceRows.map((inv) => ({
      ...inv,
      reconciledPaidAmount: reconcileInvoiceWithPayments(inv, paymentsByInvoice.get(inv.id) ?? [], todayStr)
        .paidAmount,
    }));

    const monthSet = new Set<string>();
    reconciledInvoices.forEach((i) => monthSet.add(`${i.periodYear}-${String(i.periodMonth).padStart(2, '0')}`));
    expenseRows.forEach((e) => monthSet.add(e.expenseDate.slice(0, 7)));

    const lines = ['Month,Collected Rent (INR),Total Expenses (INR),Net Operating Profit (INR)'];
    for (const ym of Array.from(monthSet).sort()) {
      const [y, m] = ym.split('-').map(Number);
      const rev = reconciledInvoices
        .filter((i) => i.periodYear === y && i.periodMonth === m)
        .reduce((s, i) => s + i.reconciledPaidAmount, 0);
      const exp = expenseRows
        .filter((e) => e.expenseDate.startsWith(ym))
        .reduce((s, e) => s + e.amount, 0);
      lines.push(`${formatMonthYear(m, y)},${rev},${exp},${rev - exp}`);
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="pgdesk-pnl-report.csv"');
    return res.send(lines.join('\n'));
  } catch (err) {
    logServerError('operations.pnl_csv_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to export P&L CSV' });
  }
});

// ---------- SETTINGS & STAFF (OWNER ONLY FOR SENSITIVE CHANGES) ----------
export interface SettingsGetDeps {
  loadOrganization?: (organizationId: number) => Promise<typeof schema.organizations.$inferSelect | undefined>;
  loadStaff?: (organizationId: number) => Promise<Array<{
    id: number;
    name: string;
    email: string;
    phone: string | null;
    role: string;
    assignedPropertyIds: number[] | null;
    isActive: boolean;
  }>>;
  loadAuditLogs?: (organizationId: number) => Promise<Array<{
    id: number;
    propertyId?: number | null;
    actorName: string;
    actorRole: string;
    action: string;
    module?: string | null;
    eventCategory?: string | null;
    entityType: string;
    entityId: string;
    description?: string | null;
    previousValue?: Record<string, unknown> | null;
    newValue?: Record<string, unknown> | null;
    correlationId?: string | null;
    metadata: unknown;
    createdAt: Date;
  }>>;
  loadProperties?: (organizationId: number) => Promise<Array<{ id: number; name: string }>>;
  loadCounts?: (organizationId: number) => Promise<{
    propertiesCount: number;
    bedsCount: number;
    activeResidentsCount?: number;
  }>;
}

export function createGetSettingsHandler(deps: SettingsGetDeps = {}) {
  const loadOrganization =
    deps.loadOrganization ??
    (async (organizationId: number) => {
      const [org] = await db
        .select()
        .from(schema.organizations)
        .where(eq(schema.organizations.id, organizationId))
        .limit(1);
      return org;
    });

  const loadStaff =
    deps.loadStaff ??
    (async (organizationId: number) =>
      db
        .select({
          id: schema.users.id,
          name: schema.users.name,
          email: schema.users.email,
          phone: schema.users.phone,
          role: schema.users.role,
          assignedPropertyIds: schema.users.assignedPropertyIds,
          isActive: schema.users.isActive,
        })
        .from(schema.users)
        .where(eq(schema.users.organizationId, organizationId)));

  const loadAuditLogs =
    deps.loadAuditLogs ??
    (async (organizationId: number) =>
      db
        .select({
          id: schema.auditLogs.id,
          propertyId: schema.auditLogs.propertyId,
          actorName: schema.auditLogs.actorName,
          actorRole: schema.auditLogs.actorRole,
          action: schema.auditLogs.action,
          module: schema.auditLogs.module,
          eventCategory: schema.auditLogs.eventCategory,
          entityType: schema.auditLogs.entityType,
          entityId: schema.auditLogs.entityId,
          description: schema.auditLogs.description,
          previousValue: schema.auditLogs.previousValue,
          newValue: schema.auditLogs.newValue,
          correlationId: schema.auditLogs.correlationId,
          metadata: schema.auditLogs.metadata,
          createdAt: schema.auditLogs.createdAt,
        })
        .from(schema.auditLogs)
        .where(eq(schema.auditLogs.organizationId, organizationId))
        .orderBy(desc(schema.auditLogs.createdAt), desc(schema.auditLogs.id))
        .limit(20));

  const loadProperties =
    deps.loadProperties ??
    (async (organizationId: number) =>
      db
        .select({ id: schema.properties.id, name: schema.properties.name })
        .from(schema.properties)
        .where(
          and(
            eq(schema.properties.organizationId, organizationId),
            isNull(schema.properties.deletedAt)
          )
        ));

  const loadCounts =
    deps.loadCounts ??
    (async (organizationId: number) => {
      const [[propCountRow], [bedCountRow], [residentCountRow]] = await Promise.all([
        db
          .select({ total: count() })
          .from(schema.properties)
          .where(and(eq(schema.properties.organizationId, organizationId), isNull(schema.properties.deletedAt))),
        db.select({ total: count() }).from(schema.beds).where(eq(schema.beds.organizationId, organizationId)),
        db
          .select({ total: count() })
          .from(schema.tenants)
          .where(
            and(
              eq(schema.tenants.organizationId, organizationId),
              isNull(schema.tenants.deletedAt),
              inArray(schema.tenants.status, ['ACTIVE', 'NOTICE'])
            )
          ),
      ]);
      return {
        propertiesCount: propCountRow?.total ?? 0,
        bedsCount: bedCountRow?.total ?? 0,
        activeResidentsCount: residentCountRow?.total ?? 0,
      };
    });

  return async (req: AuthRequest, res: Response) => {
    const user = req.user!;
    if (!canAccessOrganizationSettings(user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions for this action' });
    }

    try {
      const org = await loadOrganization(user.organizationId);
      const staff = user.role === 'OWNER' ? await loadStaff(user.organizationId) : [];
      const rawAuditLogs = user.role === 'OWNER' ? await loadAuditLogs(user.organizationId) : [];
      const auditLogs = rawAuditLogs.map((row) =>
        redactAuditLogForRead({
          id: row.id,
          propertyId: row.propertyId ?? null,
          actorName: row.actorName,
          actorRole: row.actorRole,
          action: row.action,
          module: row.module ?? undefined,
          eventCategory: row.eventCategory ?? undefined,
          entityType: row.entityType,
          entityId: row.entityId,
          description: row.description ?? undefined,
          previousValue: row.previousValue ?? null,
          newValue: row.newValue ?? null,
          correlationId: row.correlationId ?? null,
          metadata: row.metadata,
          createdAt: row.createdAt,
        })
      );

      const [properties, counts, pendingInvitations] = await Promise.all([
        user.role === 'OWNER' ? loadProperties(user.organizationId) : Promise.resolve([]),
        loadCounts(user.organizationId),
        user.role === 'OWNER' && !deps.loadStaff
          ? db
              .select({
                id: schema.invitations.id,
                name: schema.invitations.name,
                email: schema.invitations.email,
                role: schema.invitations.role,
                expiresAt: schema.invitations.expiresAt,
                createdAt: schema.invitations.createdAt,
              })
              .from(schema.invitations)
              .where(
                and(
                  eq(schema.invitations.organizationId, user.organizationId),
                  eq(schema.invitations.role, 'MANAGER'),
                  isNull(schema.invitations.acceptedAt),
                  isNull(schema.invitations.revokedAt),
                  isNull(schema.invitations.expiredAt),
                  gt(schema.invitations.expiresAt, new Date())
                )
              )
          : Promise.resolve([]),
      ]);

      const subscriptionsEnabled = isSubscriptionsEnabled();
      const limits = getActiveEntitlement(org?.planTier, subscriptionsEnabled);

      return res.json({
        organization: org
          ? {
              ...org,
              paymentMethods: resolveOrganizationPaymentMethods(org),
            }
          : org,
        subscription: org ? resolveSubscriptionAccess(org) : null,
        subscriptionsEnabled,
        quota: {
          propertiesCount: counts.propertiesCount,
          bedsCount: counts.bedsCount,
          limits,
        },
        activeResidentsCount: counts.activeResidentsCount ?? 0,
        whatsappUnitPricePaise: resolveWhatsAppUnitPricePaise(process.env),
        properties,
        staff: staff.filter((s) => s.role !== 'TENANT'),
        pendingInvitations,
        auditLogs,
      });
    } catch (err) {
      logServerError('operations.settings_get_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
      return res.status(500).json({ error: 'Failed to load settings' });
    }
  };
}

operationsRouter.get('/settings', requireAuth, createGetSettingsHandler());

export interface SettingsPatchDeps {
  updateOrganization?: (
    organizationId: number,
    values: Record<string, unknown>
  ) => Promise<typeof schema.organizations.$inferSelect | undefined>;
  loadUploadedFilesByIds?: (
    organizationId: number,
    fileIds: number[]
  ) => Promise<
    Array<{
      id: number;
      organizationId: number;
      ownerUserId: number | null;
      isPrivate: boolean;
      status: string;
      category: string;
      mimeType: string;
    }>
  >;
  recordAudit?: typeof logAudit;
}

export function createPatchSettingsHandler(deps: SettingsPatchDeps = {}) {
  const updateOrganization =
    deps.updateOrganization ??
    (async (organizationId: number, values: Record<string, unknown>) => {
      const [updated] = await db
        .update(schema.organizations)
        .set(values)
        .where(eq(schema.organizations.id, organizationId))
        .returning();
      return updated;
    });
  const recordAudit = deps.recordAudit ?? logAudit;

  return async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      if (
        req.body &&
        typeof req.body === 'object' &&
        Object.prototype.hasOwnProperty.call(req.body, 'planTier') &&
        (req.body as Record<string, unknown>).planTier !== undefined
      ) {
        return res.status(403).json({
          error: 'Subscription plan tier can only be updated by platform administration.',
        });
      }

      const parsed = updateSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings' });
      }

      let changedSensitiveFields: string[] = [];
      let previousOrgEmail: string | null = null;
      const incomingPaymentMethods =
        parsed.data.paymentMethods !== undefined
          ? normalizePaymentMethodsList(parsed.data.paymentMethods)
          : undefined;
      const syncedFields =
        incomingPaymentMethods && incomingPaymentMethods.length > 0
          ? syncLegacyOrgPaymentFields(incomingPaymentMethods, {
              upiId: parsed.data.upiId,
              upiPayeeName: parsed.data.upiPayeeName,
              bankDetails: parsed.data.bankDetails,
            })
          : {
              upiId: parsed.data.upiId,
              upiPayeeName: parsed.data.upiPayeeName,
              bankDetails: parsed.data.bankDetails,
            };

      const qrFileIds = (incomingPaymentMethods ?? [])
        .map((m) => parseUploadedFileId(m.qrImageUrl))
        .filter((id): id is number => id !== null);
      if (qrFileIds.length > 0 && (!deps.updateOrganization || deps.loadUploadedFilesByIds)) {
        const loadedFiles = deps.loadUploadedFilesByIds
          ? await deps.loadUploadedFilesByIds(user.organizationId, qrFileIds)
          : await db
              .select({
                id: schema.uploadedFiles.id,
                organizationId: schema.uploadedFiles.organizationId,
                ownerUserId: schema.uploadedFiles.ownerUserId,
                isPrivate: schema.uploadedFiles.isPrivate,
                status: schema.uploadedFiles.status,
                category: schema.uploadedFiles.category,
                mimeType: schema.uploadedFiles.mimeType,
              })
              .from(schema.uploadedFiles)
              .where(
                and(
                  eq(schema.uploadedFiles.organizationId, user.organizationId),
                  inArray(schema.uploadedFiles.id, qrFileIds)
                )
              );
        const byId = new Map(loadedFiles.map((f) => [f.id, f]));
        for (const pm of incomingPaymentMethods ?? []) {
          if (!pm.qrImageUrl) continue;
          const fileId = parseUploadedFileId(pm.qrImageUrl);
          const file = fileId !== null ? byId.get(fileId) : undefined;
          const mimeOk = file ? (IMAGE_MIME_TYPES as readonly string[]).includes(file.mimeType) : false;
          if (!file || !canAttachUploadedFileReference(user, file) || file.category !== 'PAYMENT_QR' || !mimeOk) {
            return res.status(403).json({
              error: 'Uploaded QR codes must be verified PNG/JPG/WebP payment QR images owned by your organization.',
            });
          }
        }
      }

      if (!deps.updateOrganization) {
        const [[existingOrg], [actorRow]] = await Promise.all([
          db
            .select()
            .from(schema.organizations)
            .where(eq(schema.organizations.id, user.organizationId))
            .limit(1),
          db
            .select({ passwordHash: schema.users.passwordHash })
            .from(schema.users)
            .where(eq(schema.users.id, user.id))
            .limit(1),
        ]);
        if (!existingOrg) {
          return res.status(404).json({ error: 'Organization not found' });
        }
        previousOrgEmail = existingOrg.email;
        const existingPaymentMethods = resolveOrganizationPaymentMethods(existingOrg);
        const paymentMethodsChanged =
          incomingPaymentMethods !== undefined &&
          JSON.stringify(incomingPaymentMethods) !== JSON.stringify(existingPaymentMethods);
        const payoutChanged =
          syncedFields.upiId !== existingOrg.upiId ||
          syncedFields.upiPayeeName !== existingOrg.upiPayeeName ||
          (parsed.data.gstin ?? '') !== (existingOrg.gstin ?? '') ||
          (syncedFields.bankDetails ?? '') !== (existingOrg.bankDetails ?? '') ||
          paymentMethodsChanged;
        if (payoutChanged) {
          changedSensitiveFields.push('Payout / GSTIN details');
          if (actorRow?.passwordHash && req.authMethod !== 'GOOGLE') {
            const suppliedPassword =
              req.body && typeof req.body === 'object' && typeof (req.body as Record<string, unknown>).currentPassword === 'string'
                ? String((req.body as Record<string, unknown>).currentPassword)
                : '';
            if (!suppliedPassword || !verifyPassword(suppliedPassword, actorRow.passwordHash)) {
              return res.status(400).json({
                code: 'CURRENT_PASSWORD_REQUIRED',
                error: 'Confirm your current password to update UPI ID, Payee Name, Payment Accounts, GSTIN, or Bank Details.',
              });
            }
          }
        }
        if (parsed.data.email.toLowerCase() !== existingOrg.email.toLowerCase()) {
          changedSensitiveFields.push('Organization email');
        }
        if (parsed.data.phone !== existingOrg.phone) {
          changedSensitiveFields.push('Organization phone');
        }
      }

      let mergedAutomationTriggers = undefined as
        | ReturnType<typeof resolveNormalizedAutomationTriggers>
        | undefined;
      if (parsed.data.whatsappAutomationTriggers && !deps.updateOrganization) {
        const [curOrg] = await db
          .select({ whatsappAutomationTriggers: schema.organizations.whatsappAutomationTriggers })
          .from(schema.organizations)
          .where(eq(schema.organizations.id, user.organizationId))
          .limit(1);
        mergedAutomationTriggers = resolveNormalizedAutomationTriggers({
          ...(curOrg?.whatsappAutomationTriggers ?? {}),
          ...parsed.data.whatsappAutomationTriggers,
        });
      } else if (parsed.data.whatsappAutomationTriggers) {
        mergedAutomationTriggers = resolveNormalizedAutomationTriggers(
          parsed.data.whatsappAutomationTriggers
        );
      }

      const updated = await updateOrganization(user.organizationId, {
        ...parsed.data,
        ...(mergedAutomationTriggers
          ? { whatsappAutomationTriggers: mergedAutomationTriggers }
          : {}),
        upiId: syncedFields.upiId,
        upiPayeeName: syncedFields.upiPayeeName,
        bankDetails: syncedFields.bankDetails,
        ...(incomingPaymentMethods !== undefined ? { paymentMethods: incomingPaymentMethods } : {}),
        updatedAt: new Date(),
      });
      if (!updated) {
        return res.status(404).json({ error: 'Organization not found' });
      }

      await recordAudit({
        user,
        action: 'ORG_SETTINGS_UPDATED',
        entityType: 'ORGANIZATION',
        entityId: user.organizationId,
        metadata: {
          upiUpdated: Boolean(parsed.data.upiId?.trim()),
          gstinUpdated: Boolean(parsed.data.gstin?.trim()),
          lateFeePerDay: parsed.data.lateFeePerDay,
          gstRatePct: parsed.data.gstRatePct,
          ...(parsed.data.defaultTenantInviteChannel
            ? { defaultTenantInviteChannel: parsed.data.defaultTenantInviteChannel }
            : {}),
        },
      });

      if (changedSensitiveFields.length > 0 && !deps.updateOrganization) {
        const recipients = [...new Set([user.email, previousOrgEmail, updated.email].filter((e): e is string => Boolean(e && e.trim())))];
        const alertEmail = emailTemplates.payoutSettingsSecurityAlert({
          organizationName: updated.name,
          changedFields: changedSensitiveFields,
          changedAt: formatIstTimestamp(new Date()),
          actorName: user.name,
        });
        for (const addr of recipients) {
          await enqueueOutboxNotificationSafe({
            organizationId: user.organizationId,
            userId: user.id,
            channel: 'EMAIL',
            notificationType: 'AUTH_OTP',
            idempotencyKey: `org-sec-alert:${user.organizationId}:${updated.updatedAt.getTime()}:${addr.toLowerCase()}`,
            payloadJson: {
              recipient: addr,
              subject: alertEmail.subject,
              text: alertEmail.text,
              html: alertEmail.html,
            },
          });
        }
      }

      return res.json({ organization: updated });
    } catch (err) {
      logServerError('operations.settings_update_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
      return res.status(500).json({ error: 'Failed to update organization settings' });
    }
  };
}

operationsRouter.patch(
  '/settings',
  requireAuth,
  requireRole('OWNER'),
  createPatchSettingsHandler()
);

operationsRouter.post('/staff', requireAuth, requireRole('OWNER'),  async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    if (!(await checkRateLimit(`staff-invite:${user.id}`, 20, 15 * 60 * 1000))) {
      return res.status(429).json({ error: 'Too many invitation requests. Please try again later.' });
    }
    const parsed = inviteStaffSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid staff details' });
    }
    const staffEmailCheck = await validateEmailForAccountFlow(parsed.data.email);
    if (!staffEmailCheck.ok) {
      return res.status(400).json({ code: staffEmailCheck.code, error: staffEmailCheck.error });
    }

    const assignedPropertyIds = [...new Set(parsed.data.assignedPropertyIds)];
    if (assignedPropertyIds.some((id) => !user.organizationPropertyIds?.includes(id))) {
      return res.status(400).json({ error: 'One or more assigned properties are unavailable.' });
    }

    if (isSubscriptionsEnabled()) {
      const now = new Date();
      const [[org], [activeManagerCountRow], [pendingManagerInviteCountRow]] = await Promise.all([
        db
          .select()
          .from(schema.organizations)
          .where(eq(schema.organizations.id, user.organizationId))
          .limit(1),
        db
          .select({ total: count() })
          .from(schema.users)
          .where(
            and(
              eq(schema.users.organizationId, user.organizationId),
              eq(schema.users.role, 'MANAGER'),
              eq(schema.users.isActive, true)
            )
          ),
        db
          .select({ total: count() })
          .from(schema.invitations)
          .where(
            and(
              eq(schema.invitations.organizationId, user.organizationId),
              eq(schema.invitations.role, 'MANAGER'),
              isNull(schema.invitations.acceptedAt),
              isNull(schema.invitations.revokedAt),
              isNull(schema.invitations.expiredAt),
              gt(schema.invitations.expiresAt, now)
            )
          ),
      ]);
      const managerLimit = checkPlanManagerLimit({
        planTier: org?.planTier,
        currentManagers:
          (activeManagerCountRow?.total ?? 0) + (pendingManagerInviteCountRow?.total ?? 0),
        managersToAdd: 1,
        subscription: org ?? null,
        now,
      });
      if (!managerLimit.allowed) {
        return res.status(managerLimit.subscriptionBlocked ? 402 : 403).json({
          error: managerLimit.message,
          ...(managerLimit.subscriptionBlocked
            ? { code: 'SUBSCRIPTION_REQUIRED', subscriptionStatus: managerLimit.subscriptionStatus }
            : { code: 'PLAN_LIMIT_EXCEEDED' }),
        });
      }
    }

    const { key: inviteIdempotencyKey } = extractRequestIdempotencyKey(req, (req.body as { idempotencyKey?: string } | undefined)?.idempotencyKey);
    const created = await createInvitation({
      organizationId: user.organizationId,
      createdByUserId: user.id,
      actorName: user.name,
      actorRole: user.role,
      name: parsed.data.name,
      email: staffEmailCheck.normalizedEmail,
      phone: parsed.data.phone?.replace(/\D/g, '').slice(-10) || null,
      role: 'MANAGER',
      assignedPropertyIds,
      idempotencyKey: inviteIdempotencyKey,
    });

    try {
      const delivery = await deliverInvitation({
        name: parsed.data.name,
        email: staffEmailCheck.normalizedEmail,
        role: 'MANAGER',
        token: created.token,
        organizationName: created.organization.name,
      });
      return res.status(202).json({
        invitationId: created.invitation.id,
        message: 'Manager invitation issued.',
        ...(delivery.invitationUrl ? { invitationUrl: delivery.invitationUrl } : {}),
      });
    } catch (deliveryError) {
      await revokeInvitation({
        invitationId: created.invitation.id,
        organizationId: user.organizationId,
        actorUserId: user.id,
        actorName: user.name,
        actorRole: user.role,
      });
      logServerError('operations.staff_invitation_delivery_failed', deliveryError, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
      return res.status(503).json({ error: 'Invitation delivery is unavailable. Please try again later.' });
    }
  } catch (err) {
    if (err instanceof InvitationConflictError) {
      return res.status(err.status).json({ error: err.message });
    }
    logServerError('operations.staff_invite_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to issue staff invitation' });
  }
});
