import '../../helpers/safeEnv.ts';
import { Router, type Request, type Response } from 'express';
import Papa from 'papaparse';
import {
  calculateDepositSettlement,
  calculateGstBreakdown,
  reconcileInvoiceWithPayments,
} from '../../../../src/lib/billing.ts';
import { getActiveEntitlement } from '../../../../src/lib/entitlements.ts';
import { formatMonthYear } from '../../../../src/lib/format.ts';
import { PLATFORM_ORG_SLUG } from '../../../../src/lib/platformAuth.ts';
import { createInvitationToken, hashToken } from '../../../../src/lib/security.ts';
import { resolveSubscriptionAccess } from '../../../../src/lib/subscriptionPolicy.ts';
import {
  createComplaintSchema,
  createExpenseSchema,
  createNoticeSchema,
  inviteStaffSchema,
  publicEnquirySchema,
  updateComplaintSchema,
  updateEnquirySchema,
  updateSettingsSchema,
} from '../../../../src/lib/validation.ts';
import {
  canAccessProperty,
  getAllowedPropertyIds,
  type AuthRequest,
} from '../../../../src/middleware/auth.ts';
import {
  canAccessNoticeScope,
  canAccessOrganizationSettings,
  isPublicEnquiryEligible,
  resolvePropertyFilter,
} from '../../../../src/server/routes/authorization.ts';
import type { HarnessContext } from '../context.ts';
import type { AppUserRole } from '../../../../src/lib/authRoles.ts';

function toCsv(columns: string[], rows: Array<Record<string, unknown>>): string {
  return Papa.unparse(
    {
      fields: columns,
      data: rows.map((row) => columns.map((col) => row[col] ?? '')),
    },
    { header: true, newline: '\n' }
  );
}

export function createOperationsAndPublicRouters(
  ctx: HarnessContext,
  deliverInvitationEmailOrUrl: (params: {
    name: string;
    email: string;
    role: AppUserRole;
    token: string;
    organizationId: number;
  }) => Promise<{ invitationUrl?: string }>
) {
  const operationsRouter = Router();
  const publicRouter = Router();

  // ---------- PUBLIC LISTINGS & ENQUIRIES ----------
  publicRouter.get('/properties', (_req: Request, res: Response) => {
    const demoEnabled = ctx.isDemoEnabled();
    const orgMap = new Map(ctx.store.organizations.map((o) => [o.id, o]));
    const props = ctx.store.properties.filter((p) => {
      const org = orgMap.get(p.organizationId);
      if (!org) return false;
      return isPublicEnquiryEligible(p, org.slug, demoEnabled, PLATFORM_ORG_SLUG);
    });

    const payload = props.map((p) => {
      const pRooms = ctx.store.rooms.filter((r) => r.propertyId === p.id);
      const pBeds = ctx.store.beds.filter((b) => b.propertyId === p.id);
      const rents = pRooms.map((r) => r.rentPerBed);
      return {
        id: p.id,
        name: p.name,
        slug: p.slug,
        address: p.address,
        locality: p.locality,
        city: p.city,
        genderType: p.genderType,
        amenities: p.amenities,
        photos: p.photos,
        description: p.description,
        totalBeds: pBeds.length,
        vacantBeds: pBeds.filter((b) => b.status === 'VACANT').length,
        minRent: rents.length ? Math.min(...rents) : 0,
        maxRent: rents.length ? Math.max(...rents) : 0,
      };
    });
    return res.json({ properties: payload });
  });

  publicRouter.get('/properties/:slug', (req: Request, res: Response) => {
    const prop = ctx.store.properties.find(
      (p) => p.slug === req.params.slug && p.isPublic && p.deletedAt === null
    );
    if (!prop) return res.status(404).json({ error: 'Property listing not found' });
    const org = ctx.store.organizations.find((o) => o.id === prop.organizationId);
    if (!org || !isPublicEnquiryEligible(prop, org.slug, ctx.isDemoEnabled(), PLATFORM_ORG_SLUG)) {
      return res.status(404).json({ error: 'Property listing not found' });
    }

    const pRooms = ctx.store.rooms.filter((r) => r.propertyId === prop.id);
    const pBeds = ctx.store.beds.filter((b) => b.propertyId === prop.id);
    const roomTypesMap = new Map<
      string,
      { roomType: string; minRent: number; vacantBeds: number; totalBeds: number; acAvailable: boolean }
    >();
    for (const r of pRooms) {
      const rBeds = pBeds.filter((b) => b.roomId === r.id);
      const rVacant = rBeds.filter((b) => b.status === 'VACANT').length;
      const existing = roomTypesMap.get(r.roomType);
      if (!existing) {
        roomTypesMap.set(r.roomType, {
          roomType: r.roomType,
          minRent: r.rentPerBed,
          vacantBeds: rVacant,
          totalBeds: rBeds.length,
          acAvailable: r.isAc,
        });
      } else {
        existing.minRent = Math.min(existing.minRent, r.rentPerBed);
        existing.vacantBeds += rVacant;
        existing.totalBeds += rBeds.length;
        existing.acAvailable = existing.acAvailable || r.isAc;
      }
    }
    const rents = pRooms.map((r) => r.rentPerBed);

    return res.json({
      property: {
        id: prop.id,
        name: prop.name,
        slug: prop.slug,
        address: prop.address,
        locality: prop.locality,
        city: prop.city,
        genderType: prop.genderType,
        amenities: prop.amenities,
        photos: prop.photos,
        rules: prop.rules,
        contactName: prop.contactName,
        contactPhone: prop.contactPhone,
        description: prop.description,
        totalBeds: pBeds.length,
        vacantBeds: pBeds.filter((b) => b.status === 'VACANT').length,
        minRent: rents.length ? Math.min(...rents) : 0,
        maxRent: rents.length ? Math.max(...rents) : 0,
        roomSummary: Array.from(roomTypesMap.values()),
      },
      organization: {
        name: org.name,
        slug: org.slug,
        phone: org.phone,
        brandColor: org.brandColor,
      },
    });
  });

  publicRouter.post('/enquiries', (req: Request, res: Response) => {
    const ip = ctx.getClientIp(req);
    if (!ctx.store.checkRateLimit(`enquiry:${ip}`, 10, 15 * 60 * 1000, ctx.clock.nowMs())) {
      return res.status(429).json({ error: 'Too many enquiries submitted. Please try again shortly.' });
    }
    const parsed = publicEnquirySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid enquiry data' });
    }
    const prop = ctx.store.properties.find(
      (p) => p.id === parsed.data.propertyId && p.deletedAt === null
    );
    const org = prop ? ctx.store.organizations.find((o) => o.id === prop.organizationId) : undefined;
    if (
      !prop ||
      !org ||
      !isPublicEnquiryEligible(prop, org.slug, ctx.isDemoEnabled(), PLATFORM_ORG_SLUG)
    ) {
      return res.status(404).json({ error: 'Selected property was not found' });
    }

    const digits = (parsed.data.phone || '').replace(/\D/g, '');
    const normalizedPhone =
      digits.length === 12 && digits.startsWith('91')
        ? digits.slice(2)
        : digits.length >= 10
          ? digits.slice(-10)
          : '';

    const now = ctx.clock.now();
    const enquiry = {
      id: ctx.store.nextId('enquiries'),
      organizationId: prop.organizationId,
      propertyId: prop.id,
      name: parsed.data.name,
      phone: normalizedPhone || null,
      email: parsed.data.email ? parsed.data.email.trim().toLowerCase() : null,
      preferredRoomType: parsed.data.preferredRoomType,
      moveInDate: parsed.data.moveInDate || null,
      message: parsed.data.message,
      status: 'NEW_ENQUIRY' as const,
      source: 'PUBLIC_LISTING',
      notes: '',
      createdAt: now,
      updatedAt: now,
    };
    ctx.store.enquiries.push(enquiry);

    return res.status(201).json({
      enquiry: { id: enquiry.id, status: enquiry.status },
      message: 'Enquiry received! Our property manager will reach out on WhatsApp/call shortly.',
    });
  });

  // ---------- COMPLAINTS ----------
  operationsRouter.get(
    '/complaints',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const orgProps = ctx.store.properties.filter(
        (p) => p.organizationId === user.organizationId && p.deletedAt === null
      );
      const allowedIds = getAllowedPropertyIds(user, orgProps.map((p) => p.id));
      const allowedSet = new Set(allowedIds);
      const rows = ctx.store.complaints
        .filter((c) => c.organizationId === user.organizationId && allowedSet.has(c.propertyId))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

      const propMap = new Map(orgProps.map((p) => [p.id, p]));
      const tenantMap = new Map(ctx.store.tenants.map((t) => [t.id, t]));
      const bedMap = new Map(ctx.store.beds.map((b) => [b.id, b]));
      const roomMap = new Map(ctx.store.rooms.map((r) => [r.id, r]));
      const staff = ctx.store.users.filter((u) => u.organizationId === user.organizationId);
      const staffMap = new Map(staff.map((m) => [m.id, m]));

      return res.json({
        complaints: rows.map((c) => {
          const tenant = tenantMap.get(c.tenantId);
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
            comments: ctx.store.complaintComments.filter((cm) => cm.complaintId === c.id),
          };
        }),
        staff: staff
          .filter((m) => m.role === 'OWNER' || m.role === 'MANAGER')
          .map(({ id, name, role }) => ({ id, name, role })),
      });
    }
  );

  operationsRouter.post(
    '/complaints',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const parsed = createComplaintSchema.safeParse(req.body);
      if (!parsed.success || !parsed.data.tenantId) {
        return res.status(400).json({ error: 'Valid tenant and complaint details are required' });
      }
      const tenant = ctx.store.tenants.find(
        (t) => t.id === parsed.data.tenantId && t.organizationId === user.organizationId && t.deletedAt === null
      );
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      if (!canAccessProperty(user, tenant.propertyId)) return res.status(403).json({ error: 'Access denied' });

      const now = ctx.clock.now();
      const created = {
        id: ctx.store.nextId('complaints'),
        organizationId: user.organizationId,
        propertyId: tenant.propertyId,
        tenantId: tenant.id,
        title: parsed.data.title,
        category: parsed.data.category,
        priority: parsed.data.priority,
        description: parsed.data.description,
        photoUrl: parsed.data.photoUrl || null,
        status: 'OPEN' as const,
        assignedToUserId: null,
        resolvedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      ctx.store.complaints.push(created);

      ctx.logAudit({
        user,
        action: 'COMPLAINT_CREATED',
        entityType: 'COMPLAINT',
        entityId: created.id,
        metadata: { propertyId: tenant.propertyId, category: created.category },
      });

      return res.status(201).json({ complaint: created });
    }
  );

  operationsRouter.patch(
    '/complaints/:id',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const id = Number(req.params.id);
      const parsed = updateComplaintSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update' });
      }
      const existing = ctx.store.complaints.find(
        (c) => c.id === id && c.organizationId === user.organizationId
      );
      if (!existing) return res.status(404).json({ error: 'Complaint not found' });
      if (!canAccessProperty(user, existing.propertyId)) return res.status(403).json({ error: 'Access denied' });

      const now = ctx.clock.now();
      if (parsed.data.status !== undefined) existing.status = parsed.data.status;
      if (parsed.data.priority !== undefined) existing.priority = parsed.data.priority;
      if (parsed.data.assignedToUserId !== undefined) existing.assignedToUserId = parsed.data.assignedToUserId;
      if (parsed.data.status === 'RESOLVED') existing.resolvedAt = now;
      existing.updatedAt = now;

      const tenant = ctx.store.tenants.find((t) => t.id === existing.tenantId);
      if (tenant) {
        if (tenant.email) {
          ctx.enqueueNotification({
            organizationId: user.organizationId,
            propertyId: existing.propertyId,
            tenantId: tenant.id,
            channel: 'EMAIL',
            notificationType: 'COMPLAINT_UPDATE',
            idempotencyKey: `complaint-update:${existing.id}:${existing.status}:${now.getTime()}:email`,
            recipient: tenant.email,
            payload: {
              complaintId: existing.id,
              status: existing.status,
              templateName: 'COMPLAINT_UPDATE',
              subject: `Complaint Update: ${existing.title}`,
              html: `<p>Your complaint "${existing.title}" is now ${existing.status}.</p>`,
              text: `Your complaint "${existing.title}" is now ${existing.status}.`,
            },
          });
        }
        if (tenant.userId) {
          ctx.enqueueNotification({
            organizationId: user.organizationId,
            propertyId: existing.propertyId,
            tenantId: tenant.id,
            userId: tenant.userId,
            channel: 'IN_APP',
            notificationType: 'COMPLAINT_UPDATE',
            idempotencyKey: `complaint-update:${existing.id}:${existing.status}:${now.getTime()}:in_app`,
            payload: { complaintId: existing.id, status: existing.status },
            inAppTitle: `Complaint ${existing.status}`,
            inAppBody: `Your complaint "${existing.title}" status updated to ${existing.status}.`,
            linkUrl: '/tenant',
          });
        }
      }

      ctx.logAudit({
        user,
        action: 'COMPLAINT_UPDATED',
        entityType: 'COMPLAINT',
        entityId: id,
        metadata: { status: existing.status, priority: existing.priority },
      });

      return res.json({ complaint: existing });
    }
  );

  operationsRouter.post(
    '/complaints/:id/comments',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const complaintId = Number(req.params.id);
      const body = String(req.body?.body || '').trim();
      if (body.length < 2) return res.status(400).json({ error: 'Comment text is required' });

      const existing = ctx.store.complaints.find(
        (c) => c.id === complaintId && c.organizationId === user.organizationId
      );
      if (!existing) return res.status(404).json({ error: 'Complaint not found' });
      if (!canAccessProperty(user, existing.propertyId)) return res.status(403).json({ error: 'Access denied' });

      const comment = {
        id: ctx.store.nextId('complaintComments'),
        organizationId: user.organizationId,
        complaintId,
        authorUserId: user.id,
        authorName: user.name,
        authorRole: user.role,
        body,
        createdAt: ctx.clock.now(),
      };
      ctx.store.complaintComments.push(comment);
      ctx.logAudit({
        user,
        action: 'COMPLAINT_COMMENT_ADDED',
        entityType: 'COMPLAINT',
        entityId: complaintId,
      });
      return res.status(201).json({ comment });
    }
  );

  // ---------- NOTICES ----------
  operationsRouter.get('/notices', ctx.requireAuth, ctx.requireRole('OWNER', 'MANAGER'), (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const props = ctx.store.properties.filter(
      (p) => p.organizationId === user.organizationId && p.deletedAt === null
    );
    const propMap = new Map(props.map((p) => [p.id, p]));
    const allowedSet = new Set(getAllowedPropertyIds(user, props.map((p) => p.id)));
    const visible = ctx.store.notices
      .filter(
        (n) =>
          n.organizationId === user.organizationId &&
          n.archivedAt === null &&
          (n.propertyId === null || allowedSet.has(n.propertyId))
      )
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.getTime() - a.createdAt.getTime())
      .map((n) => ({
        ...n,
        propertyName: n.propertyId ? propMap.get(n.propertyId)?.name || 'Property' : 'All Properties',
      }));
    return res.json({ notices: visible });
  });

  operationsRouter.post(
    '/notices',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const parsed = createNoticeSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid notice' });
      }
      if (!canAccessNoticeScope(user, parsed.data.propertyId ?? null)) {
        return res.status(403).json({ error: 'Access denied to target property' });
      }
      const now = ctx.clock.now();
      const created = {
        id: ctx.store.nextId('notices'),
        organizationId: user.organizationId,
        propertyId: parsed.data.propertyId ?? null,
        title: parsed.data.title,
        body: parsed.data.body,
        pinned: parsed.data.pinned,
        createdByUserId: user.id,
        createdByName: user.name,
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      ctx.store.notices.push(created);

      // Enqueue NOTICE_BROADCAST outbox + in-app for linked active tenants in scope
      const targetTenants = ctx.store.tenants.filter(
        (t) =>
          t.organizationId === user.organizationId &&
          t.deletedAt === null &&
          (t.status === 'ACTIVE' || t.status === 'NOTICE') &&
          (created.propertyId === null || t.propertyId === created.propertyId)
      );
      for (const tenant of targetTenants) {
        if (tenant.userId) {
          ctx.enqueueNotification({
            organizationId: user.organizationId,
            propertyId: tenant.propertyId,
            tenantId: tenant.id,
            userId: tenant.userId,
            channel: 'IN_APP',
            notificationType: 'NOTICE_BROADCAST',
            idempotencyKey: `notice:${created.id}:tenant:${tenant.id}:in_app`,
            payload: { noticeId: created.id, title: created.title },
            inAppTitle: created.title,
            inAppBody: created.body,
            linkUrl: '/tenant',
          });
        }
        if (tenant.email && tenant.emailNotificationConsent) {
          ctx.enqueueNotification({
            organizationId: user.organizationId,
            propertyId: tenant.propertyId,
            tenantId: tenant.id,
            channel: 'EMAIL',
            notificationType: 'NOTICE_BROADCAST',
            idempotencyKey: `notice:${created.id}:tenant:${tenant.id}:email`,
            recipient: tenant.email,
            payload: {
              noticeId: created.id,
              templateName: 'NOTICE_BROADCAST',
              subject: `Notice: ${created.title}`,
              html: `<p>${created.body}</p>`,
              text: `${created.title}\n\n${created.body}`,
            },
          });
        }
      }

      ctx.logAudit({
        user,
        action: 'NOTICE_PUBLISHED',
        entityType: 'NOTICE',
        entityId: created.id,
        metadata: { propertyId: created.propertyId, pinned: created.pinned },
      });
      return res.status(201).json({ notice: created });
    }
  );

  operationsRouter.patch(
    '/notices/:id',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const id = Number(req.params.id);
      const existing = ctx.store.notices.find(
        (n) => n.id === id && n.organizationId === user.organizationId && n.archivedAt === null
      );
      if (!existing) return res.status(404).json({ error: 'Notice not found' });
      if (!canAccessNoticeScope(user, existing.propertyId)) {
        return res.status(403).json({ error: 'Access denied' });
      }
      const parsed = createNoticeSchema.partial().safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid notice update' });
      }
      const targetPropId = parsed.data.propertyId !== undefined ? parsed.data.propertyId : existing.propertyId;
      if (!canAccessNoticeScope(user, targetPropId)) {
        return res.status(403).json({ error: 'Access denied to target property' });
      }
      Object.assign(existing, parsed.data, { updatedAt: ctx.clock.now() });
      ctx.logAudit({
        user,
        action: 'NOTICE_UPDATED',
        entityType: 'NOTICE',
        entityId: existing.id,
      });
      return res.json({ notice: existing });
    }
  );

  operationsRouter.delete(
    '/notices/:id',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const id = Number(req.params.id);
      const existing = ctx.store.notices.find(
        (n) => n.id === id && n.organizationId === user.organizationId && n.archivedAt === null
      );
      if (!existing) return res.status(404).json({ error: 'Notice not found' });
      if (!canAccessNoticeScope(user, existing.propertyId)) {
        return res.status(403).json({ error: 'Access denied' });
      }
      const now = ctx.clock.now();
      existing.archivedAt = now;
      existing.updatedAt = now;
      ctx.logAudit({
        user,
        action: 'NOTICE_ARCHIVED',
        entityType: 'NOTICE',
        entityId: existing.id,
      });
      return res.json({ ok: true });
    }
  );

  // ---------- ENQUIRIES ----------
  operationsRouter.get('/enquiries', ctx.requireAuth, ctx.requireRole('OWNER', 'MANAGER'), (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const props = ctx.store.properties.filter(
      (p) => p.organizationId === user.organizationId && p.deletedAt === null
    );
    const propMap = new Map(props.map((p) => [p.id, p]));
    const allowedSet = new Set(getAllowedPropertyIds(user, props.map((p) => p.id)));
    const rows = ctx.store.enquiries
      .filter((e) => e.organizationId === user.organizationId && allowedSet.has(e.propertyId))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((e) => ({ ...e, propertyName: propMap.get(e.propertyId)?.name || '' }));
    return res.json({ enquiries: rows });
  });

  operationsRouter.patch(
    '/enquiries/:id',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const id = Number(req.params.id);
      const parsed = updateEnquirySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid enquiry update' });
      }
      const existing = ctx.store.enquiries.find(
        (e) => e.id === id && e.organizationId === user.organizationId
      );
      if (!existing) return res.status(404).json({ error: 'Enquiry not found' });
      if (!canAccessProperty(user, existing.propertyId)) return res.status(403).json({ error: 'Access denied' });

      existing.status = parsed.data.status;
      existing.notes = parsed.data.notes;
      existing.updatedAt = ctx.clock.now();
      return res.json({ enquiry: existing });
    }
  );

  // ---------- EXPENSES & P&L ----------
  function computePnlAndExpenses(user: NonNullable<AuthRequest['user']>, propertyFilterRaw: unknown) {
    const props = ctx.store.properties.filter(
      (p) => p.organizationId === user.organizationId && p.deletedAt === null
    );
    const allowedIds = getAllowedPropertyIds(user, props.map((p) => p.id));
    const propertyFilter = resolvePropertyFilter(propertyFilterRaw, allowedIds);
    if (propertyFilter.kind === 'invalid') return { status: 400 as const, error: 'Invalid propertyId filter' };
    if (propertyFilter.kind === 'forbidden') return { status: 403 as const, error: 'Access denied to this property' };
    const targetIds = propertyFilter.kind === 'selected' ? [propertyFilter.propertyId] : allowedIds;
    const targetSet = new Set(targetIds);

    const expenseRows = ctx.store.expenses
      .filter((e) => e.organizationId === user.organizationId && targetSet.has(e.propertyId))
      .sort((a, b) => b.expenseDate.localeCompare(a.expenseDate));
    const invoiceRows = ctx.store.invoices.filter(
      (i) => i.organizationId === user.organizationId && targetSet.has(i.propertyId)
    );
    const todayStr = ctx.clock.utcYmd();

    const reconciledInvoices = invoiceRows.map((inv) => {
      const payments = ctx.store.payments.filter(
        (p) => p.invoiceId === inv.id && p.organizationId === user.organizationId && p.approvalStatus === 'APPROVED'
      );
      return {
        ...inv,
        reconciledPaidAmount: reconcileInvoiceWithPayments(inv, payments, todayStr).paidAmount,
      };
    });

    const monthSet = new Set<string>();
    for (const inv of reconciledInvoices) {
      monthSet.add(`${inv.periodYear}-${String(inv.periodMonth).padStart(2, '0')}`);
    }
    for (const exp of expenseRows) {
      monthSet.add(exp.expenseDate.slice(0, 7));
    }

    const sortedMonths = Array.from(monthSet).sort();
    const pnl = sortedMonths.map((ym) => {
      const [y, m] = ym.split('-').map(Number);
      const revenue = reconciledInvoices
        .filter((i) => i.periodYear === y && i.periodMonth === m)
        .reduce((s, i) => s + i.reconciledPaidAmount, 0);
      const exp = expenseRows
        .filter((e) => e.expenseDate.startsWith(ym))
        .reduce((s, e) => s + e.amount, 0);
      return {
        monthKey: ym,
        label: formatMonthYear(m!, y!),
        revenue,
        expenses: exp,
        netProfit: revenue - exp,
      };
    });

    const propMap = new Map(props.map((p) => [p.id, p]));
    return {
      status: 200 as const,
      expenses: expenseRows.map((e) => ({ ...e, propertyName: propMap.get(e.propertyId)?.name || '' })),
      pnl: [...pnl].reverse().slice(0, 12),
      pnlAsc: pnl,
    };
  }

  operationsRouter.get('/expenses', ctx.requireAuth, ctx.requireRole('OWNER', 'MANAGER'), (req: AuthRequest, res: Response) => {
    const result = computePnlAndExpenses(req.user!, req.query.propertyId);
    if (result.status !== 200) return res.status(result.status).json({ error: result.error });
    return res.json({ expenses: result.expenses, pnl: result.pnl });
  });

  operationsRouter.post(
    '/expenses',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const parsed = createExpenseSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid expense' });
      }
      if (!canAccessProperty(user, parsed.data.propertyId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }
      const now = ctx.clock.now();
      const created = {
        id: ctx.store.nextId('expenses'),
        organizationId: user.organizationId,
        propertyId: parsed.data.propertyId,
        category: parsed.data.category,
        amount: parsed.data.amount,
        expenseDate: parsed.data.expenseDate,
        vendor: parsed.data.vendor,
        note: parsed.data.note,
        recordedByUserId: user.id,
        createdAt: now,
        updatedAt: now,
      };
      ctx.store.expenses.push(created);
      ctx.logAudit({
        user,
        action: 'EXPENSE_RECORDED',
        entityType: 'EXPENSE',
        entityId: created.id,
        metadata: { propertyId: created.propertyId, category: created.category, amount: created.amount },
      });
      return res.status(201).json({ expense: created });
    }
  );

  operationsRouter.patch(
    '/expenses/:id',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const id = Number(req.params.id);
      const existing = ctx.store.expenses.find(
        (e) => e.id === id && e.organizationId === user.organizationId
      );
      if (!existing) return res.status(404).json({ error: 'Expense not found' });
      if (!canAccessProperty(user, existing.propertyId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }
      const parsed = createExpenseSchema.partial().safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid expense update' });
      }
      if (parsed.data.propertyId !== undefined && !canAccessProperty(user, parsed.data.propertyId)) {
        return res.status(403).json({ error: 'Access denied to target property' });
      }
      Object.assign(existing, parsed.data, { updatedAt: ctx.clock.now() });
      ctx.logAudit({
        user,
        action: 'EXPENSE_UPDATED',
        entityType: 'EXPENSE',
        entityId: existing.id,
        metadata: { amount: existing.amount, category: existing.category },
      });
      return res.json({ expense: existing });
    }
  );

  operationsRouter.delete(
    '/expenses/:id',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const id = Number(req.params.id);
      const idx = ctx.store.expenses.findIndex(
        (e) => e.id === id && e.organizationId === user.organizationId
      );
      if (idx === -1) return res.status(404).json({ error: 'Expense not found' });
      const existing = ctx.store.expenses[idx]!;
      if (!canAccessProperty(user, existing.propertyId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }
      ctx.store.expenses.splice(idx, 1);
      ctx.logAudit({
        user,
        action: 'EXPENSE_DELETED',
        entityType: 'EXPENSE',
        entityId: id,
        metadata: { amount: existing.amount },
      });
      return res.status(204).end();
    }
  );

  // ---------- REPORTS (P&L + 6 SECONDARY REPORTS F13) ----------
  operationsRouter.get('/reports/pnl.csv', ctx.requireAuth, ctx.requireRole('OWNER', 'MANAGER'), (req: AuthRequest, res: Response) => {
    const result = computePnlAndExpenses(req.user!, req.query.propertyId);
    if (result.status !== 200) return res.status(result.status).json({ error: result.error });
    const lines = ['Month,Collected Rent (INR),Total Expenses (INR),Net Operating Profit (INR)'];
    for (const row of result.pnlAsc) {
      lines.push(`${row.label},${row.revenue},${row.expenses},${row.netProfit}`);
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="pgdesk-pnl-report.csv"');
    return res.send(lines.join('\n'));
  });

  function resolveReportScope(req: AuthRequest, res: Response) {
    const user = req.user!;
    const props = ctx.store.properties.filter(
      (p) => p.organizationId === user.organizationId && p.deletedAt === null
    );
    const allowedIds = getAllowedPropertyIds(user, props.map((p) => p.id));
    const filter = resolvePropertyFilter(req.query.propertyId, allowedIds);
    if (filter.kind === 'invalid') {
      res.status(400).json({ error: 'Invalid propertyId filter' });
      return null;
    }
    if (filter.kind === 'forbidden') {
      res.status(403).json({ error: 'Access denied to this property' });
      return null;
    }
    const targetIds = filter.kind === 'selected' ? [filter.propertyId] : allowedIds;
    return { user, props, targetIds, targetSet: new Set(targetIds), wantsCsv: req.query.format === 'csv' };
  }

  operationsRouter.get('/reports/rent-register', ctx.requireAuth, ctx.requireRole('OWNER', 'MANAGER'), (req: AuthRequest, res: Response) => {
    const scope = resolveReportScope(req, res);
    if (!scope) return;
    const todayStr = ctx.clock.utcYmd();
    const tenantMap = new Map(ctx.store.tenants.map((t) => [t.id, t]));
    const propMap = new Map(scope.props.map((p) => [p.id, p]));
    const rows = ctx.store.invoices
      .filter((i) => i.organizationId === scope.user.organizationId && scope.targetSet.has(i.propertyId))
      .map((inv) => {
        const payments = ctx.store.payments.filter(
          (p) => p.invoiceId === inv.id && p.organizationId === scope.user.organizationId && p.approvalStatus === 'APPROVED'
        );
        const rec = reconcileInvoiceWithPayments(inv, payments, todayStr);
        return {
          invoiceNumber: inv.invoiceNumber,
          tenantName: tenantMap.get(inv.tenantId)?.name || 'Resident',
          propertyName: propMap.get(inv.propertyId)?.name || '',
          period: formatMonthYear(inv.periodMonth, inv.periodYear),
          billedAmount: inv.amount,
          paidAmount: rec.paidAmount,
          balanceDue: rec.balanceDue,
          status: rec.status,
          dueDate: inv.dueDate,
        };
      });
    if (scope.wantsCsv) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      return res.send(
        toCsv(
          ['invoiceNumber', 'tenantName', 'propertyName', 'period', 'billedAmount', 'paidAmount', 'balanceDue', 'status', 'dueDate'],
          rows
        )
      );
    }
    return res.json({
      rows,
      summary: {
        totalBilled: rows.reduce((s, r) => s + r.billedAmount, 0),
        totalPaid: rows.reduce((s, r) => s + r.paidAmount, 0),
        totalDue: rows.reduce((s, r) => s + r.balanceDue, 0),
      },
    });
  });

  operationsRouter.get('/reports/overdue', ctx.requireAuth, ctx.requireRole('OWNER', 'MANAGER'), (req: AuthRequest, res: Response) => {
    const scope = resolveReportScope(req, res);
    if (!scope) return;
    const todayStr = ctx.clock.utcYmd();
    const tenantMap = new Map(ctx.store.tenants.map((t) => [t.id, t]));
    const propMap = new Map(scope.props.map((p) => [p.id, p]));
    const rows = ctx.store.invoices
      .filter((i) => i.organizationId === scope.user.organizationId && scope.targetSet.has(i.propertyId))
      .map((inv) => {
        const payments = ctx.store.payments.filter(
          (p) => p.invoiceId === inv.id && p.organizationId === scope.user.organizationId && p.approvalStatus === 'APPROVED'
        );
        const rec = reconcileInvoiceWithPayments(inv, payments, todayStr);
        return { inv, rec };
      })
      .filter(({ rec }) => rec.balanceDue > 0 && rec.status === 'OVERDUE')
      .map(({ inv, rec }) => ({
        invoiceNumber: inv.invoiceNumber,
        tenantName: tenantMap.get(inv.tenantId)?.name || 'Resident',
        propertyName: propMap.get(inv.propertyId)?.name || '',
        dueDate: inv.dueDate,
        balanceDue: rec.balanceDue,
        status: rec.status,
      }));
    if (scope.wantsCsv) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      return res.send(toCsv(['invoiceNumber', 'tenantName', 'propertyName', 'dueDate', 'balanceDue', 'status'], rows));
    }
    return res.json({ rows, totalOverdue: rows.reduce((s, r) => s + r.balanceDue, 0) });
  });

  operationsRouter.get('/reports/expenses', ctx.requireAuth, ctx.requireRole('OWNER', 'MANAGER'), (req: AuthRequest, res: Response) => {
    const scope = resolveReportScope(req, res);
    if (!scope) return;
    const propMap = new Map(scope.props.map((p) => [p.id, p]));
    const rows = ctx.store.expenses
      .filter((e) => e.organizationId === scope.user.organizationId && scope.targetSet.has(e.propertyId))
      .map((e) => ({
        id: e.id,
        propertyName: propMap.get(e.propertyId)?.name || '',
        category: e.category,
        amount: e.amount,
        expenseDate: e.expenseDate,
        vendor: e.vendor,
        note: e.note,
      }));
    if (scope.wantsCsv) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      return res.send(toCsv(['id', 'propertyName', 'category', 'amount', 'expenseDate', 'vendor', 'note'], rows));
    }
    return res.json({ rows, totalExpenses: rows.reduce((s, r) => s + r.amount, 0) });
  });

  operationsRouter.get('/reports/occupancy', ctx.requireAuth, ctx.requireRole('OWNER', 'MANAGER'), (req: AuthRequest, res: Response) => {
    const scope = resolveReportScope(req, res);
    if (!scope) return;
    const rows = scope.props
      .filter((p) => scope.targetSet.has(p.id))
      .map((p) => {
        const beds = ctx.store.beds.filter((b) => b.propertyId === p.id);
        const occupied = beds.filter((b) => b.status === 'OCCUPIED').length;
        const vacant = beds.filter((b) => b.status === 'VACANT').length;
        const maintenance = beds.filter((b) => b.status === 'MAINTENANCE').length;
        const totalBeds = beds.length;
        return {
          propertyId: p.id,
          propertyName: p.name,
          totalBeds,
          occupiedBeds: occupied,
          vacantBeds: vacant,
          maintenanceBeds: maintenance,
          occupancyPct: totalBeds > 0 ? Math.round((occupied / totalBeds) * 100) : 0,
        };
      });
    if (scope.wantsCsv) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      return res.send(
        toCsv(['propertyId', 'propertyName', 'totalBeds', 'occupiedBeds', 'vacantBeds', 'maintenanceBeds', 'occupancyPct'], rows)
      );
    }
    return res.json({ rows });
  });

  operationsRouter.get('/reports/gst-summary', ctx.requireAuth, ctx.requireRole('OWNER', 'MANAGER'), (req: AuthRequest, res: Response) => {
    const scope = resolveReportScope(req, res);
    if (!scope) return;
    const org = ctx.store.organizations.find((o) => o.id === scope.user.organizationId);
    const rows = ctx.store.invoices
      .filter((i) => i.organizationId === scope.user.organizationId && scope.targetSet.has(i.propertyId))
      .map((inv) => {
        const cgst = inv.items.find((it) => it.label.startsWith('CGST'))?.amount ?? 0;
        const sgst = inv.items.find((it) => it.label.startsWith('SGST'))?.amount ?? 0;
        const taxable = inv.amount - cgst - sgst;
        return {
          invoiceNumber: inv.invoiceNumber,
          period: formatMonthYear(inv.periodMonth, inv.periodYear),
          gstin: org?.gstin || '',
          taxableValue: taxable,
          cgstAmount: cgst,
          sgstAmount: sgst,
          totalAmount: inv.amount,
        };
      });
    if (scope.wantsCsv) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      return res.send(toCsv(['invoiceNumber', 'period', 'gstin', 'taxableValue', 'cgstAmount', 'sgstAmount', 'totalAmount'], rows));
    }
    return res.json({
      rows,
      summary: {
        totalTaxable: rows.reduce((s, r) => s + r.taxableValue, 0),
        totalCgst: rows.reduce((s, r) => s + r.cgstAmount, 0),
        totalSgst: rows.reduce((s, r) => s + r.sgstAmount, 0),
        totalWithGst: rows.reduce((s, r) => s + r.totalAmount, 0),
      },
    });
  });

  operationsRouter.get('/reports/deposit-settlement', ctx.requireAuth, ctx.requireRole('OWNER', 'MANAGER'), (req: AuthRequest, res: Response) => {
    const scope = resolveReportScope(req, res);
    if (!scope) return;
    const todayStr = ctx.clock.utcYmd();
    const rows = ctx.store.tenants
      .filter(
        (t) =>
          t.organizationId === scope.user.organizationId &&
          scope.targetSet.has(t.propertyId) &&
          t.deletedAt === null
      )
      .map((t) => {
        const unpaid = ctx.store.invoices
          .filter((i) => i.tenantId === t.id && i.organizationId === scope.user.organizationId)
          .reduce((s, inv) => {
            const payments = ctx.store.payments.filter(
              (p) => p.invoiceId === inv.id && p.approvalStatus === 'APPROVED'
            );
            return s + reconcileInvoiceWithPayments(inv, payments, todayStr).balanceDue;
          }, 0);
        const settlement = calculateDepositSettlement({
          securityDeposit: t.securityDeposit,
          unpaidInvoicesBalance: unpaid,
          damageOrNoticeDeductions: t.depositDeductions,
        });
        return {
          tenantId: t.id,
          tenantName: t.name,
          status: t.status,
          depositStatus: t.depositStatus,
          securityDeposit: t.securityDeposit,
          deductions: t.depositDeductions,
          netRefundable: settlement.netRefundable,
          netPayableByTenant: settlement.netPayableByTenant,
        };
      });
    if (scope.wantsCsv) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      return res.send(
        toCsv(['tenantId', 'tenantName', 'status', 'depositStatus', 'securityDeposit', 'deductions', 'netRefundable', 'netPayableByTenant'], rows)
      );
    }
    return res.json({ rows });
  });

  // ---------- PAGINATED ORG AUDIT LOGS (F10) ----------
  operationsRouter.get('/audit-logs', ctx.requireAuth, ctx.requireRole('OWNER'), (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(5, Number(req.query.pageSize || 20)));
    const action = typeof req.query.action === 'string' ? req.query.action.trim() : '';
    const entityType = typeof req.query.entityType === 'string' ? req.query.entityType.trim() : '';

    let rows = ctx.store.auditLogs
      .filter((l) => l.organizationId === user.organizationId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    if (action) rows = rows.filter((l) => l.action === action);
    if (entityType) rows = rows.filter((l) => l.entityType === entityType);

    const total = rows.length;
    const start = (page - 1) * pageSize;
    return res.json({
      auditLogs: rows.slice(start, start + pageSize),
      total,
      page,
      pageSize,
    });
  });

  // ---------- SETTINGS & STAFF ----------
  operationsRouter.get('/settings', ctx.requireAuth, (req: AuthRequest, res: Response) => {
    const user = req.user!;
    if (!canAccessOrganizationSettings(user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions for this action' });
    }
    const org = ctx.store.organizations.find((o) => o.id === user.organizationId);
    const staff = ctx.store.users
      .filter((u) => u.organizationId === user.organizationId && u.role !== 'TENANT')
      .map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        phone: u.phone,
        role: u.role,
        assignedPropertyIds: u.assignedPropertyIds,
        isActive: u.isActive,
      }));
    const properties = ctx.store.properties
      .filter((p) => p.organizationId === user.organizationId && p.deletedAt === null)
      .map((p) => ({ id: p.id, name: p.name }));
    const bedsCount = ctx.store.beds.filter((b) => b.organizationId === user.organizationId).length;
    const limits = getActiveEntitlement(org?.planTier, ctx.flags.subscriptionsEnabled);

    return res.json({
      organization: org,
      subscription: org ? resolveSubscriptionAccess(org, ctx.clock.now()) : null,
      subscriptionsEnabled: ctx.flags.subscriptionsEnabled,
      quota: {
        propertiesCount: properties.length,
        bedsCount,
        limits,
      },
      properties,
      staff,
      auditLogs: ctx.store.auditLogs
        .filter((l) => l.organizationId === user.organizationId)
        .slice(-20)
        .reverse(),
    });
  });

  operationsRouter.patch(
    '/settings',
    ctx.requireAuth,
    ctx.requireRole('OWNER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const parsed = updateSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings' });
      }
      const org = ctx.store.organizations.find((o) => o.id === user.organizationId);
      if (!org) return res.status(404).json({ error: 'Organization not found' });

      Object.assign(org, parsed.data, { updatedAt: ctx.clock.now() });
      ctx.logAudit({
        user,
        action: 'ORG_SETTINGS_UPDATED',
        entityType: 'ORGANIZATION',
        entityId: org.id,
        metadata: { gstRatePct: org.gstRatePct, planTier: org.planTier },
      });
      return res.json({ organization: org });
    }
  );

  operationsRouter.post(
    '/staff',
    ctx.requireAuth,
    ctx.requireRole('OWNER'),
    ctx.requireActiveSubscription,
    async (req: AuthRequest, res: Response) => {
      const user = req.user!;
      if (!ctx.store.checkRateLimit(`staff-invite:${user.id}`, 20, 15 * 60 * 1000, ctx.clock.nowMs())) {
        return res.status(429).json({ error: 'Too many invitation requests. Please try again later.' });
      }
      const parsed = inviteStaffSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid staff details' });
      }
      const assignedPropertyIds = [...new Set(parsed.data.assignedPropertyIds)];
      if (assignedPropertyIds.some((id) => !user.organizationPropertyIds?.includes(id))) {
        return res.status(400).json({ error: 'One or more assigned properties are unavailable.' });
      }

      const token = createInvitationToken();
      const now = ctx.clock.now();
      const invitation = ctx.store.insertInvitation({
        organizationId: user.organizationId,
        tenantId: null,
        createdByUserId: user.id,
        name: parsed.data.name,
        email: parsed.data.email.trim().toLowerCase(),
        phone: parsed.data.phone?.replace(/\D/g, '').slice(-10) || null,
        role: 'MANAGER',
        assignedPropertyIds,
        tokenHash: hashToken(token),
        expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
        acceptedAt: null,
        revokedAt: null,
        expiredAt: null,
        createdAt: now,
      });

      ctx.logAudit({
        user,
        action: 'INVITATION_CREATED',
        entityType: 'INVITATION',
        entityId: invitation.id,
        metadata: { role: 'MANAGER', assignedPropertyIds },
      });

      try {
        const delivery = await deliverInvitationEmailOrUrl({
          name: parsed.data.name,
          email: parsed.data.email,
          role: 'MANAGER',
          token,
          organizationId: user.organizationId,
        });
        return res.status(202).json({
          invitationId: invitation.id,
          message: 'Manager invitation issued.',
          ...(delivery.invitationUrl ? { invitationUrl: delivery.invitationUrl } : {}),
        });
      } catch {
        invitation.revokedAt = ctx.clock.now();
        return res.status(503).json({ error: 'Invitation delivery is unavailable. Please try again later.' });
      }
    }
  );

  // Staff update (F10 manager property reassignment)
  operationsRouter.patch(
    '/staff/:userId',
    ctx.requireAuth,
    ctx.requireRole('OWNER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const actor = req.user!;
      const userId = Number(req.params.userId);
      const staffUser = ctx.store.users.find(
        (u) => u.id === userId && u.organizationId === actor.organizationId && u.role === 'MANAGER'
      );
      if (!staffUser) return res.status(404).json({ error: 'Staff member not found' });

      if (Array.isArray(req.body?.assignedPropertyIds)) {
        const rawIds = req.body.assignedPropertyIds as unknown[];
        const ids: number[] = [...new Set(rawIds.map((v) => Number(v)))];
        if (ids.some((id) => !Number.isInteger(id) || !actor.organizationPropertyIds?.includes(id))) {
          return res.status(400).json({ error: 'One or more assigned properties are unavailable.' });
        }
        staffUser.assignedPropertyIds = ids;
      }
      if (typeof req.body?.isActive === 'boolean') {
        staffUser.isActive = req.body.isActive;
      }
      staffUser.updatedAt = ctx.clock.now();
      return res.json({ staff: ctx.sanitizeUser(staffUser) });
    }
  );

  void calculateGstBreakdown;
  return { operationsRouter, publicRouter };
}
