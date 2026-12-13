import '../../helpers/safeEnv.ts';
import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import { z } from 'zod';
import {
  calculateGstBreakdown,
  calculateProRataRent,
  checkPlanBedLimit,
  checkPlanPropertyLimit,
  formatFyInvoiceNumber,
  reconcileInvoiceWithPayments,
} from '../../../../src/lib/billing.ts';
import { formatMonthYear } from '../../../../src/lib/format.ts';
import {
  addRoomBedsSchema,
  createFloorSchema,
  createPropertySchema,
  createRoomSchema,
  logbookSetupSchema,
  updateBedStatusSchema,
  updateRoomCapacitySchema,
} from '../../../../src/lib/validation.ts';
import {
  canAccessProperty,
  getAllowedPropertyIds,
  type AuthRequest,
} from '../../../../src/middleware/auth.ts';
import {
  isLogbookAutomationActive,
  requiresExistingRecordReview,
  reviewLogbookSetup,
} from '../../../../src/server/logbookSetupPolicy.ts';
import { bedLabelForNumber, MAX_ROOM_CAPACITY } from '../../../../src/server/roomCapacityPolicy.ts';
import { floorBelongsToProperty, resolvePropertyFilter } from '../../../../src/server/routes/authorization.ts';
import type { HarnessContext } from '../context.ts';
import type { BedRecord, InvoiceLineItem } from '../types.ts';

const dailyLogbookEntrySchema = z.object({
  entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format'),
  shift: z.enum(['MORNING', 'EVENING', 'NIGHT', 'GENERAL']),
  category: z.enum(['CHECK_IN', 'CHECK_OUT', 'VISITOR', 'MAINTENANCE', 'HANDOVER', 'INCIDENT', 'NOTE']),
  summary: z.string().trim().min(2, 'Summary is required').max(240),
  details: z.string().trim().max(2000).optional().nullable(),
  tenantId: z.coerce.number().int().positive().optional().nullable(),
});

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

export function createPropertyAndDashboardRouters(ctx: HarnessContext) {
  const propertiesRouter = Router();
  const dashboardRouter = Router();

  function getExistingLogbookData(organizationId: number, propertyId: number) {
    const propTenants = ctx.store.tenants.filter(
      (t) => t.organizationId === organizationId && t.propertyId === propertyId
    );
    const activeTenantCount = propTenants.filter(
      (t) => t.deletedAt === null && (t.status === 'ACTIVE' || t.status === 'NOTICE')
    ).length;
    const propInvoices = ctx.store.invoices.filter(
      (i) => i.organizationId === organizationId && i.propertyId === propertyId
    );
    const propInvIds = new Set(propInvoices.map((i) => i.id));
    const propPayments = ctx.store.payments.filter(
      (p) => p.organizationId === organizationId && propInvIds.has(p.invoiceId)
    );
    const normalInvoiceCount = propInvoices.filter((i) => i.source === 'NORMAL').length;
    const openingBalanceInvoiceCount = propInvoices.filter((i) => i.source === 'OPENING_BALANCE').length;
    const normalPaymentCount = propPayments.filter((p) => p.source === 'NORMAL').length;
    const historicalPaymentCount = propPayments.filter((p) => p.source === 'HISTORICAL_IMPORT').length;

    return {
      tenantCount: propTenants.length,
      activeTenantCount,
      invoiceCount: propInvoices.length,
      normalInvoiceCount,
      openingBalanceInvoiceCount,
      invoiceAmountTotal: propInvoices.reduce((s, i) => s + i.amount, 0),
      invoicePaidAmountTotal: propInvoices.reduce((s, i) => s + i.paidAmount, 0),
      paymentCount: propPayments.length,
      normalPaymentCount,
      historicalPaymentCount,
      paymentAmountTotal: propPayments.reduce((s, p) => s + p.amount, 0),
      historicalPaymentAmount: propPayments
        .filter((p) => p.source === 'HISTORICAL_IMPORT')
        .reduce((s, p) => s + p.amount, 0),
      totalRecords: propTenants.length + propInvoices.length + propPayments.length,
    };
  }

  // ---------- /api/dashboard ----------
  dashboardRouter.get('/', ctx.requireAuth, ctx.requireRole('OWNER', 'MANAGER'), (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const orgId = user.organizationId;
    const orgProperties = ctx.store.properties.filter(
      (p) => p.organizationId === orgId && p.deletedAt === null
    );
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
    const activePropSet = new Set(activePropertyIds);

    const todayStr = ctx.clock.todayYmd();
    const now = ctx.clock.now();

    if (activePropertyIds.length === 0) {
      return res.json({
        kpis: {
          occupancyPct: 0,
          totalBeds: 0,
          occupiedBeds: 0,
          vacantBeds: 0,
          reservedBeds: 0,
          maintenanceBeds: 0,
          totalStudents: 0,
          collectedThisMonth: 0,
          todayCollections: 0,
          pendingThisMonth: 0,
          openComplaints: 0,
          newLeads: 0,
          pendingUpiApprovals: 0,
        },
        revenueSeries: [],
        overdueTenants: [],
        unpaidInvoices: [],
        overdueTotalCount: 0,
        upcomingMoveOuts: [],
        financialSummary: {
          periodLabel: formatMonthYear(now.getMonth() + 1, now.getFullYear()),
          monthlyIncome: 0,
          monthlyExpenses: 0,
          netProfit: 0,
        },
        needsAttention: {
          overdueInvoices: [],
          partialInvoices: [],
          unresolvedComplaints: [],
          newEnquiries: [],
          maintenanceBeds: [],
        },
        properties: [],
      });
    }

    const allBeds = ctx.store.beds.filter(
      (b) => b.organizationId === orgId && activePropSet.has(b.propertyId)
    );
    const allRooms = ctx.store.rooms.filter(
      (r) => r.organizationId === orgId && activePropSet.has(r.propertyId)
    );
    const allTenants = ctx.store.tenants.filter(
      (t) => t.organizationId === orgId && activePropSet.has(t.propertyId) && t.deletedAt === null
    );
    const allInvoices = ctx.store.invoices.filter(
      (i) => i.organizationId === orgId && activePropSet.has(i.propertyId)
    );
    const activeInvIds = new Set(allInvoices.map((i) => i.id));
    const allExpenses = ctx.store.expenses.filter(
      (e) => e.organizationId === orgId && activePropSet.has(e.propertyId)
    );
    const allComplaints = ctx.store.complaints.filter(
      (c) => c.organizationId === orgId && activePropSet.has(c.propertyId)
    );
    const allEnquiries = ctx.store.enquiries.filter(
      (e) => e.organizationId === orgId && activePropSet.has(e.propertyId)
    );
    const allPayments = ctx.store.payments.filter(
      (p) => p.organizationId === orgId && activeInvIds.has(p.invoiceId)
    );

    const totalBeds = allBeds.length;
    const occupiedBeds = allBeds.filter((b) => b.status === 'OCCUPIED').length;
    const vacantBeds = allBeds.filter((b) => b.status === 'VACANT').length;
    const reservedBeds = allBeds.filter((b) => b.status === 'RESERVED').length;
    const maintenanceBeds = allBeds.filter((b) => b.status === 'MAINTENANCE').length;
    const occupancyPct = totalBeds > 0 ? Math.round((occupiedBeds / totalBeds) * 100) : 0;
    const totalStudents = allTenants.filter((t) => t.status === 'ACTIVE' || t.status === 'NOTICE').length;

    const paymentsByInvoice = new Map<number, typeof allPayments>();
    for (const p of allPayments) {
      if (p.approvalStatus === 'APPROVED') {
        const arr = paymentsByInvoice.get(p.invoiceId) ?? [];
        arr.push(p);
        paymentsByInvoice.set(p.invoiceId, arr);
      }
    }

    const reconciledInvoices = allInvoices.map((inv) => {
      const reconciled = reconcileInvoiceWithPayments(inv, paymentsByInvoice.get(inv.id) ?? [], todayStr);
      return {
        ...inv,
        reconciledPaidAmount: reconciled.paidAmount,
        reconciledBalanceDue: reconciled.balanceDue,
        reconciledStatus: reconciled.status,
      };
    });

    const latestPeriod = reconciledInvoices.reduce(
      (acc, inv) => {
        if (inv.periodYear > acc.year || (inv.periodYear === acc.year && inv.periodMonth > acc.month)) {
          return { year: inv.periodYear, month: inv.periodMonth };
        }
        return acc;
      },
      { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 }
    );

    const collectedThisMonth = reconciledInvoices
      .filter((inv) => inv.periodYear === latestPeriod.year && inv.periodMonth === latestPeriod.month)
      .reduce((sum, inv) => sum + inv.reconciledPaidAmount, 0);
    const todayCollections = allPayments
      .filter((p) => p.approvalStatus === 'APPROVED' && p.source !== 'HISTORICAL_IMPORT' && p.paidAt === todayStr)
      .reduce((sum, p) => sum + p.amount, 0);
    const pendingThisMonth = reconciledInvoices.reduce((sum, inv) => sum + inv.reconciledBalanceDue, 0);

    const openComplaints = allComplaints.filter((c) => c.status !== 'RESOLVED').length;
    const newLeads = allEnquiries.filter((e) => e.status === 'NEW_ENQUIRY').length;
    const pendingUpiApprovals = allPayments.filter((p) => p.approvalStatus === 'PENDING_APPROVAL').length;

    const monthBuckets: Array<{ year: number; month: number }> = [];
    for (let offset = 5; offset >= 0; offset--) {
      const d = new Date(Date.UTC(latestPeriod.year, latestPeriod.month - 1 - offset, 1));
      monthBuckets.push({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 });
    }
    const revenueSeries = monthBuckets.map(({ year, month }) => {
      const mStr = `${year}-${String(month).padStart(2, '0')}`;
      const mInvs = reconciledInvoices.filter((i) => i.periodYear === year && i.periodMonth === month);
      return {
        label: formatMonthYear(month, year),
        billed: mInvs.reduce((s, i) => s + i.amount, 0),
        collected: mInvs.reduce((s, i) => s + i.reconciledPaidAmount, 0),
        pending: mInvs.reduce((s, i) => s + i.reconciledBalanceDue, 0),
        expense: allExpenses.filter((e) => e.expenseDate.startsWith(mStr)).reduce((s, e) => s + e.amount, 0),
      };
    });

    const tenantMap = new Map(allTenants.map((t) => [t.id, t]));
    const propMap = new Map(orgProperties.map((p) => [p.id, p]));
    const bedMap = new Map(allBeds.map((b) => [b.id, b]));
    const roomMap = new Map(allRooms.map((r) => [r.id, r]));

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
          propertyName: p?.name || '',
          roomNumber: room?.roomNumber || '',
          bedLabel: bed?.bedLabel || '',
          dueDate: inv.dueDate,
          balanceDue: inv.reconciledBalanceDue,
          status: inv.reconciledStatus,
          periodLabel: formatMonthYear(inv.periodMonth, inv.periodYear),
        };
      });

    const currentMonthPrefix = `${latestPeriod.year}-${String(latestPeriod.month).padStart(2, '0')}`;
    const currentMonthExpenseTotal = allExpenses
      .filter((e) => e.expenseDate.startsWith(currentMonthPrefix))
      .reduce((s, e) => s + e.amount, 0);

    return res.json({
      periodLabel: formatMonthYear(latestPeriod.month, latestPeriod.year),
      kpis: {
        occupancyPct,
        totalBeds,
        occupiedBeds,
        vacantBeds,
        reservedBeds,
        maintenanceBeds,
        totalStudents,
        collectedThisMonth,
        todayCollections,
        pendingThisMonth,
        openComplaints,
        newLeads,
        pendingUpiApprovals,
      },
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
      upcomingMoveOuts: allTenants.filter((t) => t.status === 'NOTICE'),
      needsAttention: {
        overdueInvoices: unpaidInvoices.filter((i) => i.status === 'OVERDUE'),
        partialInvoices: unpaidInvoices.filter((i) => i.status === 'PARTIAL'),
        unresolvedComplaints: allComplaints.filter((c) => c.status !== 'RESOLVED'),
        newEnquiries: allEnquiries.filter((e) => e.status === 'NEW_ENQUIRY'),
        maintenanceBeds: allBeds.filter((b) => b.status === 'MAINTENANCE'),
      },
      properties: orgProperties.filter((p) => allowedIds.includes(p.id)),
    });
  });

  // ---------- /api/properties ----------
  propertiesRouter.get('/', ctx.requireAuth, ctx.requireRole('OWNER', 'MANAGER'), (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const orgProps = ctx.store.properties.filter(
      (p) => p.organizationId === user.organizationId && p.deletedAt === null
    );
    const allowedIds = new Set(getAllowedPropertyIds(user, orgProps.map((p) => p.id)));
    const visibleProps = orgProps.filter((p) => allowedIds.has(p.id));
    const enriched = visibleProps.map((p) => {
      const pBeds = ctx.store.beds.filter((b) => b.organizationId === user.organizationId && b.propertyId === p.id);
      const pRooms = ctx.store.rooms.filter((r) => r.organizationId === user.organizationId && r.propertyId === p.id);
      return {
        ...p,
        stats: {
          totalRooms: pRooms.length,
          totalBeds: pBeds.length,
          occupiedBeds: pBeds.filter((b) => b.status === 'OCCUPIED').length,
          vacantBeds: pBeds.filter((b) => b.status === 'VACANT').length,
          reservedBeds: pBeds.filter((b) => b.status === 'RESERVED').length,
          maintenanceBeds: pBeds.filter((b) => b.status === 'MAINTENANCE').length,
        },
      };
    });
    return res.json({ properties: enriched });
  });

  propertiesRouter.post(
    '/',
    ctx.requireAuth,
    ctx.requireRole('OWNER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const parsed = createPropertySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid property data' });
      }
      const org = ctx.store.organizations.find((o) => o.id === user.organizationId);
      const propCount = ctx.store.properties.filter(
        (p) => p.organizationId === user.organizationId && p.deletedAt === null
      ).length;
      const limit = checkPlanPropertyLimit({
        planTier: org?.planTier,
        currentProperties: propCount,
        enforceSubscriptionLimits: ctx.flags.subscriptionsEnabled,
      });
      if (!limit.allowed) {
        return res.status(403).json({ error: limit.message });
      }

      const now = ctx.clock.now();
      const baseSlug = slugify(parsed.data.name) || 'pg-property';
      const slug = `${baseSlug}-${crypto.randomBytes(2).toString('hex')}`;
      const created = ctx.store.insertProperty({
        organizationId: user.organizationId,
        name: parsed.data.name,
        slug,
        address: parsed.data.address,
        locality: parsed.data.locality,
        city: parsed.data.city,
        genderType: parsed.data.genderType,
        amenities: parsed.data.amenities,
        rules: parsed.data.rules,
        photos: parsed.data.photos.length ? parsed.data.photos : ['/src/assets/images/hero_pg_coliving_1794584162558.jpg'],
        contactName: parsed.data.contactName,
        contactPhone: parsed.data.contactPhone.replace(/\D/g, '').slice(-10),
        description: parsed.data.description,
        isPublic: parsed.data.isPublic,
        billingMode: parsed.data.billingMode,
        billingDay: parsed.data.billingDay,
        automationEnabled: false,
        logbookActivatedAt: null,
        logbookActivatedByUserId: null,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      ctx.store.floors.push({
        id: ctx.store.nextId('floors'),
        organizationId: user.organizationId,
        propertyId: created.id,
        name: '1st Floor',
        floorNumber: 1,
        createdAt: now,
        updatedAt: now,
      });

      ctx.logAudit({
        user,
        action: 'PROPERTY_CREATED',
        entityType: 'PROPERTY',
        entityId: created.id,
        metadata: { name: created.name },
      });

      return res.status(201).json({ property: created });
    }
  );

  propertiesRouter.patch(
    '/:id',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const propId = Number(req.params.id);
      if (!canAccessProperty(user, propId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }
      const parsed = createPropertySchema.partial().safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update payload' });
      }
      const prop = ctx.store.properties.find(
        (p) => p.id === propId && p.organizationId === user.organizationId && p.deletedAt === null
      );
      if (!prop) return res.status(404).json({ error: 'Property not found' });

      Object.assign(prop, parsed.data, {
        ...(parsed.data.contactPhone ? { contactPhone: parsed.data.contactPhone.replace(/\D/g, '').slice(-10) } : {}),
        updatedAt: ctx.clock.now(),
      });
      ctx.logAudit({
        user,
        action: 'PROPERTY_UPDATED',
        entityType: 'PROPERTY',
        entityId: prop.id,
        metadata: { name: prop.name },
      });
      return res.json({ property: prop });
    }
  );

  propertiesRouter.delete(
    '/:id',
    ctx.requireAuth,
    ctx.requireRole('OWNER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const propId = Number(req.params.id);
      const prop = ctx.store.properties.find(
        (p) => p.id === propId && p.organizationId === user.organizationId && p.deletedAt === null
      );
      if (!prop) return res.status(404).json({ error: 'Property not found' });

      const activeTenants = ctx.store.tenants.filter(
        (t) =>
          t.organizationId === user.organizationId &&
          t.propertyId === propId &&
          t.status === 'ACTIVE' &&
          t.deletedAt === null
      );
      if (activeTenants.length > 0) {
        return res.status(409).json({
          error: `Cannot delete property with ${activeTenants.length} active residents. Move out residents first.`,
        });
      }
      prop.deletedAt = ctx.clock.now();
      prop.isPublic = false;
      prop.updatedAt = ctx.clock.now();
      ctx.logAudit({
        user,
        action: 'PROPERTY_DELETED',
        entityType: 'PROPERTY',
        entityId: propId,
        metadata: { name: prop.name },
      });
      return res.json({ ok: true });
    }
  );

  // ---------- LOGBOOK SETUP & ACTIVATION ----------
  propertiesRouter.get('/:id/logbook', ctx.requireAuth, ctx.requireRole('OWNER'), (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const propId = Number(req.params.id);
    const property = ctx.store.properties.find(
      (p) => p.id === propId && p.organizationId === user.organizationId && p.deletedAt === null
    );
    if (!property) return res.status(404).json({ error: 'Property not found.' });

    const roomMap = new Map(ctx.store.rooms.map((r) => [r.id, r]));
    const floorMap = new Map(ctx.store.floors.map((f) => [f.id, f]));
    const beds = ctx.store.beds
      .filter((b) => b.organizationId === user.organizationId && b.propertyId === propId)
      .map((b) => {
        const room = roomMap.get(b.roomId);
        const floor = floorMap.get(b.floorId);
        return {
          id: b.id,
          floorNumber: floor?.floorNumber ?? 1,
          floorName: floor?.name ?? '1st Floor',
          roomNumber: room?.roomNumber ?? '',
          bedLabel: b.bedLabel,
          status: b.status,
        };
      });

    return res.json({
      property: {
        id: property.id,
        name: property.name,
        automationEnabled: property.automationEnabled,
        logbookActivatedAt: property.logbookActivatedAt,
        logbookActivatedByUserId: property.logbookActivatedByUserId,
      },
      beds,
      existingData: getExistingLogbookData(user.organizationId, propId),
    });
  });

  propertiesRouter.post('/:id/logbook/preview', ctx.requireAuth, ctx.requireRole('OWNER'), (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const propId = Number(req.params.id);
    const parsed = logbookSetupSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Some logbook fields are invalid.',
        issues: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }
    const property = ctx.store.properties.find(
      (p) => p.id === propId && p.organizationId === user.organizationId && p.deletedAt === null
    );
    if (!property) return res.status(404).json({ error: 'Property not found.' });
    if (isLogbookAutomationActive(property)) {
      return res.status(409).json({ error: 'Logbook setup has already been activated.' });
    }
    const existingData = getExistingLogbookData(user.organizationId, propId);
    if (parsed.data.mode === 'ADOPT_EXISTING') {
      if (!requiresExistingRecordReview(existingData)) {
        return res.status(409).json({ error: 'No existing records were found. Use resident import setup instead.' });
      }
      return res.json({
        issues: [],
        summary: { tenants: 0, occupiedBeds: 0, outstandingRent: 0, historicalPayments: 0 },
        existingData,
      });
    }
    if (requiresExistingRecordReview(existingData)) {
      return res.status(409).json({
        error: 'Existing records were found. Review and adopt them instead of importing them again.',
      });
    }

    const roomMap = new Map(ctx.store.rooms.map((r) => [r.id, r]));
    const floorMap = new Map(ctx.store.floors.map((f) => [f.id, f]));
    const existingTenants = ctx.store.tenants.filter(
      (t) => t.organizationId === user.organizationId && t.propertyId === propId && t.deletedAt === null
    );
    const beds = ctx.store.beds
      .filter((b) => b.organizationId === user.organizationId && b.propertyId === propId)
      .map((b) => ({
        id: b.id,
        floorNumber: floorMap.get(b.floorId)?.floorNumber ?? 1,
        roomNumber: roomMap.get(b.roomId)?.roomNumber ?? '',
        bedLabel: b.bedLabel,
        status: b.status,
        hasActiveTenant: existingTenants.some(
          (t) => t.bedId === b.id && (t.status === 'ACTIVE' || t.status === 'NOTICE')
        ),
      }));

    const review = reviewLogbookSetup(
      parsed.data,
      beds,
      existingTenants.map((t) => ({ id: t.id, name: t.name, phone: t.phone, email: t.email })),
      ctx.clock.utcYmd()
    );
    return res.json({ ...review, existingData });
  });

  propertiesRouter.post(
    '/:id/logbook/activate',
    ctx.requireAuth,
    ctx.requireRole('OWNER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const propId = Number(req.params.id);
      const parsed = logbookSetupSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: 'Some logbook fields are invalid.',
          issues: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
        });
      }
      if (!parsed.data.confirmation) {
        return res.status(400).json({ error: 'Confirm that the imported setup has been reviewed before activation.' });
      }
      const property = ctx.store.properties.find(
        (p) => p.id === propId && p.organizationId === user.organizationId && p.deletedAt === null
      );
      if (!property) return res.status(404).json({ error: 'Property not found.' });
      if (isLogbookAutomationActive(property)) {
        return res.status(409).json({ error: 'Logbook setup has already been activated.' });
      }
      const org = ctx.store.organizations.find((o) => o.id === user.organizationId);
      const existingData = getExistingLogbookData(user.organizationId, propId);
      const now = ctx.clock.now();
      const asOfDate = ctx.clock.utcYmd();

      if (parsed.data.mode === 'ADOPT_EXISTING') {
        if (!requiresExistingRecordReview(existingData)) {
          return res.status(409).json({ error: 'No existing records were found. Use resident import setup instead.' });
        }
        property.automationEnabled = true;
        property.logbookActivatedAt = now;
        property.logbookActivatedByUserId = user.id;
        property.updatedAt = now;
        ctx.logAudit({
          user,
          action: 'LOGBOOK_ACTIVATED',
          entityType: 'PROPERTY',
          entityId: property.id,
          metadata: { mode: 'ADOPT_EXISTING' },
        });
        return res.json({ property, summary: existingData });
      }

      if (requiresExistingRecordReview(existingData)) {
        return res.status(409).json({
          error: 'Existing records were found. Review and adopt them instead of importing them again.',
        });
      }

      const roomMap = new Map(ctx.store.rooms.map((r) => [r.id, r]));
      const floorMap = new Map(ctx.store.floors.map((f) => [f.id, f]));
      const beds = ctx.store.beds
        .filter((b) => b.organizationId === user.organizationId && b.propertyId === propId)
        .map((b) => ({
          id: b.id,
          floorNumber: floorMap.get(b.floorId)?.floorNumber ?? 1,
          roomNumber: roomMap.get(b.roomId)?.roomNumber ?? '',
          bedLabel: b.bedLabel,
          status: b.status,
          hasActiveTenant: false,
        }));

      const review = reviewLogbookSetup(parsed.data, beds, [], asOfDate);
      if (review.issues.length > 0) {
        return res.status(400).json({ error: review.issues[0]!.message, issues: review.issues });
      }

      const importedTenantByKey = new Map<string, number>();
      for (const row of parsed.data.tenants) {
        const matchedBed = beds.find(
          (b) =>
            b.roomNumber.trim().toLowerCase() === row.roomNumber.trim().toLowerCase() &&
            b.bedLabel.trim().toLowerCase() === row.bedLabel.trim().toLowerCase() &&
            (row.floorNumber === undefined || b.floorNumber === row.floorNumber)
        )!;
        const storeBed = ctx.store.beds.find((b) => b.id === matchedBed.id)!;
        storeBed.status = 'OCCUPIED';
        storeBed.updatedAt = now;

        const cleanPhone = row.phone ? row.phone.replace(/\D/g, '').slice(-10) : null;
        const tenant = ctx.store.insertTenant({
          organizationId: user.organizationId,
          propertyId: propId,
          bedId: storeBed.id,
          userId: null,
          accountLinkStatus: 'NO_ACCOUNT',
          linkCodeHash: null,
          linkCodeExpiresAt: null,
          linkRequestedByUserId: null,
          linkRequestedAt: null,
          linkedAt: null,
          name: row.name,
          phone: cleanPhone || null,
          email: row.email ? row.email.trim().toLowerCase() : null,
          emailNotificationConsent: false,
          emailNotificationConsentAt: null,
          emailNotificationOptOutAt: null,
          whatsappNotificationConsent: false,
          whatsappNotificationConsentAt: null,
          whatsappNotificationOptOutAt: null,
          photoUrl: null,
          dateOfBirth: null,
          idType: 'Aadhaar',
          idNumberMasked: '',
          idDocumentUrl: null,
          kycVerifiedStatus: 'PENDING',
          occupation: 'Resident',
          companyOrCollege: '',
          permanentAddress: '',
          emergencyContactName: '',
          emergencyContactRelation: '',
          emergencyContactPhone: '',
          joinDate: row.joinDate,
          leaveDate: null,
          noticeRequestedAt: null,
          status: 'ACTIVE',
          monthlyRent: row.monthlyRent,
          securityDeposit: 0,
          depositStatus: 'HELD',
          depositDeductions: 0,
          depositSettlementNote: null,
          deletedAt: null,
          createdAt: now,
          updatedAt: now,
        });
        importedTenantByKey.set(row.key, tenant.id);

        const paymentsForRow = parsed.data.payments.filter((p) => p.tenantKey === row.key);
        const histPaid = paymentsForRow.reduce((s, p) => s + p.amount, 0);
        const totalBilled = row.openingBalance + histPaid;
        if (totalBilled > 0 || paymentsForRow.length > 0) {
          const [y, m] = asOfDate.split('-').map(Number);
          const seq = org ? org.invoiceSeq++ : 1;
          const invoiceNumber = formatFyInvoiceNumber(org?.slug.slice(0, 3) || 'PGD', y!, m!, seq);
          const items: InvoiceLineItem[] = [
            { label: 'Opening Balance / Historical Ledger', type: 'RENT', amount: totalBilled },
          ];
          const invoice = ctx.store.insertInvoice({
            organizationId: user.organizationId,
            propertyId: propId,
            tenantId: tenant.id,
            invoiceNumber,
            periodMonth: m!,
            periodYear: y!,
            periodStart: `${y}-${String(m).padStart(2, '0')}-01`,
            periodEnd: asOfDate,
            items,
            amount: totalBilled,
            paidAmount: histPaid,
            source: 'OPENING_BALANCE',
            dueDate: row.dueDate || asOfDate,
            status: row.openingBalance <= 0 ? 'PAID' : asOfDate > (row.dueDate || asOfDate) ? 'OVERDUE' : 'UNPAID',
            isProRata: false,
            notes: 'Imported during logbook activation',
            createdAt: now,
            updatedAt: now,
          });
          for (const p of paymentsForRow) {
            ctx.store.insertPayment({
              organizationId: user.organizationId,
              invoiceId: invoice.id,
              tenantId: tenant.id,
              amount: p.amount,
              source: 'HISTORICAL_IMPORT',
              method: p.method,
              paymentChannelType: 'MANUAL',
              gatewayOrderId: null,
              reference: p.reference || '',
              screenshotUrl: null,
              approvalStatus: 'APPROVED',
              paidAt: p.paidAt,
              recordedByUserId: user.id,
              idempotencyKey: null,
              notes: 'Historical import',
              createdAt: now,
              updatedAt: now,
            });
          }
        }
      }

      property.automationEnabled = true;
      property.logbookActivatedAt = now;
      property.logbookActivatedByUserId = user.id;
      property.updatedAt = now;

      ctx.logAudit({
        user,
        action: 'LOGBOOK_ACTIVATED',
        entityType: 'PROPERTY',
        entityId: property.id,
        metadata: { mode: 'IMPORT', tenantsImported: importedTenantByKey.size },
      });

      return res.json({ property, summary: review.summary });
    }
  );

  // ---------- DAILY LOGBOOK OPERATIONAL ENTRIES (F11) ----------
  propertiesRouter.get(
    '/:id/logbook-entries',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const propId = Number(req.params.id);
      if (!canAccessProperty(user, propId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }
      const dateFilter = typeof req.query.entryDate === 'string' ? req.query.entryDate.trim() : '';
      const shiftFilter = typeof req.query.shift === 'string' ? req.query.shift.trim().toUpperCase() : '';
      const categoryFilter = typeof req.query.category === 'string' ? req.query.category.trim().toUpperCase() : '';

      let entries = ctx.store.dailyLogbookEntries.filter(
        (e) => e.organizationId === user.organizationId && e.propertyId === propId
      );
      if (dateFilter) entries = entries.filter((e) => e.entryDate === dateFilter);
      if (shiftFilter) entries = entries.filter((e) => e.shift === shiftFilter);
      if (categoryFilter) entries = entries.filter((e) => e.category === categoryFilter);
      return res.json({ entries });
    }
  );

  propertiesRouter.post(
    '/:id/logbook-entries',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const propId = Number(req.params.id);
      if (!canAccessProperty(user, propId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }
      const property = ctx.store.properties.find(
        (p) => p.id === propId && p.organizationId === user.organizationId && p.deletedAt === null
      );
      if (!property) return res.status(404).json({ error: 'Property not found.' });
      if (!isLogbookAutomationActive(property)) {
        return res.status(409).json({ error: 'Activate the property logbook before recording daily entries.' });
      }
      const parsed = dailyLogbookEntrySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid logbook entry' });
      }
      const now = ctx.clock.now();
      const entry = {
        id: ctx.store.nextId('dailyLogbookEntries'),
        organizationId: user.organizationId,
        propertyId: propId,
        entryDate: parsed.data.entryDate,
        shift: parsed.data.shift,
        category: parsed.data.category,
        summary: parsed.data.summary,
        details: parsed.data.details ?? null,
        tenantId: parsed.data.tenantId ?? null,
        recordedByUserId: user.id,
        createdAt: now,
        updatedAt: now,
      };
      ctx.store.dailyLogbookEntries.push(entry);
      return res.status(201).json({ entry });
    }
  );

  propertiesRouter.patch(
    '/:id/logbook-entries/:entryId',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const propId = Number(req.params.id);
      const entryId = Number(req.params.entryId);
      if (!canAccessProperty(user, propId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }
      const entry = ctx.store.dailyLogbookEntries.find(
        (e) => e.id === entryId && e.propertyId === propId && e.organizationId === user.organizationId
      );
      if (!entry) return res.status(404).json({ error: 'Logbook entry not found.' });

      const parsed = dailyLogbookEntrySchema.partial().safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid logbook entry' });
      }
      Object.assign(entry, parsed.data, { updatedAt: ctx.clock.now() });
      return res.json({ entry });
    }
  );

  propertiesRouter.delete(
    '/:id/logbook-entries/:entryId',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const propId = Number(req.params.id);
      const entryId = Number(req.params.entryId);
      if (!canAccessProperty(user, propId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }
      const idx = ctx.store.dailyLogbookEntries.findIndex(
        (e) => e.id === entryId && e.propertyId === propId && e.organizationId === user.organizationId
      );
      if (idx === -1) return res.status(404).json({ error: 'Logbook entry not found.' });
      ctx.store.dailyLogbookEntries.splice(idx, 1);
      return res.status(204).end();
    }
  );

  // ---------- BED MAP, FLOORS, ROOMS, BEDS ----------
  propertiesRouter.get(
    '/:id/bed-map',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const propId = Number(req.params.id);
      if (!canAccessProperty(user, propId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }
      const prop = ctx.store.properties.find(
        (p) => p.id === propId && p.organizationId === user.organizationId && p.deletedAt === null
      );
      if (!prop) return res.status(404).json({ error: 'Property not found' });

      const propFloors = ctx.store.floors
        .filter((f) => f.propertyId === propId && f.organizationId === user.organizationId)
        .sort((a, b) => a.floorNumber - b.floorNumber);
      const propRooms = ctx.store.rooms
        .filter((r) => r.propertyId === propId && r.organizationId === user.organizationId)
        .sort((a, b) => a.roomNumber.localeCompare(b.roomNumber));
      const propBeds = ctx.store.beds
        .filter((b) => b.propertyId === propId && b.organizationId === user.organizationId)
        .sort((a, b) => a.bedLabel.localeCompare(b.bedLabel));
      const propTenants = ctx.store.tenants.filter(
        (t) => t.propertyId === propId && t.organizationId === user.organizationId && t.deletedAt === null
      );
      const activeTenantByBed = new Map<number, (typeof propTenants)[number]>();
      for (const t of propTenants) {
        if (t.bedId && (t.status === 'ACTIVE' || t.status === 'NOTICE')) {
          activeTenantByBed.set(t.bedId, t);
        }
      }

      const floorsWithRooms = propFloors.map((floor) => {
        const floorRooms = propRooms
          .filter((r) => r.floorId === floor.id)
          .map((room) => {
            const roomBeds = propBeds
              .filter((b) => b.roomId === room.id)
              .map((bed) => {
                const t = activeTenantByBed.get(bed.id);
                return {
                  ...bed,
                  effectiveRent: bed.monthlyRentOverride ?? room.rentPerBed,
                  tenant: t
                    ? {
                        id: t.id,
                        name: t.name,
                        phone: t.phone,
                        status: t.status,
                        monthlyRent: t.monthlyRent,
                        joinDate: t.joinDate,
                        leaveDate: t.leaveDate,
                      }
                    : null,
                };
              });
            return {
              ...room,
              capacity: roomBeds.length,
              occupiedBeds: roomBeds.filter((b) => Boolean(activeTenantByBed.get(b.id))).length,
              availableBeds: roomBeds.filter((b) => b.status === 'VACANT' && !activeTenantByBed.has(b.id)).length,
              beds: roomBeds,
            };
          });
        return { ...floor, rooms: floorRooms };
      });

      return res.json({ property: prop, floors: floorsWithRooms });
    }
  );

  propertiesRouter.post(
    '/:id/floors',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const propId = Number(req.params.id);
      if (!canAccessProperty(user, propId)) {
        return res.status(403).json({ error: 'Access denied' });
      }
      const parsed = createFloorSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid floor data' });
      }
      const now = ctx.clock.now();
      const created = {
        id: ctx.store.nextId('floors'),
        organizationId: user.organizationId,
        propertyId: propId,
        name: parsed.data.name,
        floorNumber: parsed.data.floorNumber,
        createdAt: now,
        updatedAt: now,
      };
      ctx.store.floors.push(created);
      return res.status(201).json({ floor: created });
    }
  );

  propertiesRouter.post(
    '/:id/rooms',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const propId = Number(req.params.id);
      if (!canAccessProperty(user, propId)) {
        return res.status(403).json({ error: 'Access denied' });
      }
      const parsed = createRoomSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room data' });
      }
      const floor = ctx.store.floors.find(
        (f) => f.id === parsed.data.floorId && f.propertyId === propId && f.organizationId === user.organizationId
      );
      if (!floorBelongsToProperty(floor, user.organizationId, propId)) {
        return res.status(404).json({ error: 'Selected floor not found in this property' });
      }

      const defaultBedCount =
        parsed.data.bedCount ??
        (parsed.data.roomType === 'SINGLE'
          ? 1
          : parsed.data.roomType === 'DOUBLE'
            ? 2
            : parsed.data.roomType === 'TRIPLE'
              ? 3
              : 4);

      const org = ctx.store.organizations.find((o) => o.id === user.organizationId);
      const currentBeds = ctx.store.beds.filter((b) => b.organizationId === user.organizationId).length;
      const bedLimit = checkPlanBedLimit({
        planTier: org?.planTier,
        currentBeds,
        bedsToAdd: defaultBedCount,
        enforceSubscriptionLimits: ctx.flags.subscriptionsEnabled,
      });
      if (!bedLimit.allowed) {
        return res.status(403).json({ error: bedLimit.message || 'Bed limit reached.' });
      }

      const now = ctx.clock.now();
      const room = {
        id: ctx.store.nextId('rooms'),
        organizationId: user.organizationId,
        propertyId: propId,
        floorId: parsed.data.floorId,
        roomNumber: parsed.data.roomNumber,
        roomType: parsed.data.roomType,
        isAc: parsed.data.isAc,
        attachedBath: parsed.data.attachedBath,
        rentPerBed: parsed.data.rentPerBed,
        createdAt: now,
        updatedAt: now,
      };
      ctx.store.rooms.push(room);

      const createdBeds: BedRecord[] = [];
      for (let idx = 0; idx < defaultBedCount; idx++) {
        createdBeds.push(
          ctx.store.insertBed({
            organizationId: user.organizationId,
            propertyId: propId,
            floorId: parsed.data.floorId,
            roomId: room.id,
            bedLabel: bedLabelForNumber(idx + 1),
            status: 'VACANT',
            monthlyRentOverride: null,
            notes: null,
            createdAt: now,
            updatedAt: now,
          })
        );
      }

      return res.status(201).json({ room, beds: createdBeds, capacity: createdBeds.length });
    }
  );

  propertiesRouter.patch(
    '/rooms/:roomId/capacity',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const roomId = Number(req.params.roomId);
      const parsed = updateRoomCapacitySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room capacity' });
      }
      const room = ctx.store.rooms.find(
        (r) => r.id === roomId && r.organizationId === user.organizationId
      );
      if (!room) return res.status(404).json({ error: 'Room not found' });
      if (!canAccessProperty(user, room.propertyId)) {
        return res.status(403).json({ error: 'Access denied' });
      }

      const existingBeds = ctx.store.beds.filter(
        (b) => b.roomId === room.id && b.organizationId === user.organizationId
      );
      const targetCapacity = parsed.data.capacity;
      if (targetCapacity < 1 || targetCapacity > MAX_ROOM_CAPACITY) {
        return res.status(400).json({ error: `Room capacity must be between 1 and ${MAX_ROOM_CAPACITY}` });
      }

      const now = ctx.clock.now();
      if (targetCapacity > existingBeds.length) {
        const toAdd = targetCapacity - existingBeds.length;
        const org = ctx.store.organizations.find((o) => o.id === user.organizationId);
        const totalBeds = ctx.store.beds.filter((b) => b.organizationId === user.organizationId).length;
        const limit = checkPlanBedLimit({
          planTier: org?.planTier,
          currentBeds: totalBeds,
          bedsToAdd: toAdd,
          enforceSubscriptionLimits: ctx.flags.subscriptionsEnabled,
        });
        if (!limit.allowed) {
          return res.status(403).json({ error: limit.message || 'Bed limit reached.' });
        }

        const existingLabels = new Set(existingBeds.map((b) => b.bedLabel));
        let num = 1;
        for (let i = 0; i < toAdd; i++) {
          while (existingLabels.has(bedLabelForNumber(num))) num += 1;
          const label = bedLabelForNumber(num);
          existingLabels.add(label);
          ctx.store.insertBed({
            organizationId: user.organizationId,
            propertyId: room.propertyId,
            floorId: room.floorId,
            roomId: room.id,
            bedLabel: label,
            status: 'VACANT',
            monthlyRentOverride: null,
            notes: null,
            createdAt: now,
            updatedAt: now,
          });
        }
      } else if (targetCapacity < existingBeds.length) {
        const activeBedIds = new Set(
          ctx.store.tenants
            .filter(
              (t) =>
                t.organizationId === user.organizationId &&
                t.deletedAt === null &&
                (t.status === 'ACTIVE' || t.status === 'NOTICE') &&
                t.bedId !== null
            )
            .map((t) => t.bedId!)
        );
        const removable = existingBeds
          .filter((b) => b.status !== 'OCCUPIED' && !activeBedIds.has(b.id))
          .sort((a, b) => b.id - a.id);
        const neededRemovals = existingBeds.length - targetCapacity;
        if (removable.length < neededRemovals) {
          return res.status(409).json({
            error: `Cannot reduce capacity to ${targetCapacity}: occupied beds cannot be removed.`,
          });
        }
        const removeIds = new Set(removable.slice(0, neededRemovals).map((b) => b.id));
        ctx.store.beds = ctx.store.beds.filter((b) => !removeIds.has(b.id));
      }

      const updatedBeds = ctx.store.beds.filter(
        (b) => b.roomId === room.id && b.organizationId === user.organizationId
      );
      return res.json({ room, beds: updatedBeds, capacity: updatedBeds.length });
    }
  );

  propertiesRouter.post(
    '/rooms/:roomId/beds',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const roomId = Number(req.params.roomId);
      const parsed = addRoomBedsSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bed count' });
      }
      const room = ctx.store.rooms.find(
        (r) => r.id === roomId && r.organizationId === user.organizationId
      );
      if (!room) return res.status(404).json({ error: 'Room not found' });
      if (!canAccessProperty(user, room.propertyId)) {
        return res.status(403).json({ error: 'Access denied' });
      }
      const existingBeds = ctx.store.beds.filter(
        (b) => b.roomId === room.id && b.organizationId === user.organizationId
      );
      if (existingBeds.length + parsed.data.count > MAX_ROOM_CAPACITY) {
        return res.status(400).json({ error: `Room cannot exceed ${MAX_ROOM_CAPACITY} beds` });
      }
      const org = ctx.store.organizations.find((o) => o.id === user.organizationId);
      const totalBeds = ctx.store.beds.filter((b) => b.organizationId === user.organizationId).length;
      const limit = checkPlanBedLimit({
        planTier: org?.planTier,
        currentBeds: totalBeds,
        bedsToAdd: parsed.data.count,
        enforceSubscriptionLimits: ctx.flags.subscriptionsEnabled,
      });
      if (!limit.allowed) {
        return res.status(403).json({ error: limit.message || 'Bed limit reached.' });
      }

      const existingLabels = new Set(existingBeds.map((b) => b.bedLabel));
      const addedBeds: BedRecord[] = [];
      const now = ctx.clock.now();
      let num = 1;
      for (let i = 0; i < parsed.data.count; i++) {
        while (existingLabels.has(bedLabelForNumber(num))) num += 1;
        const label = bedLabelForNumber(num);
        existingLabels.add(label);
        addedBeds.push(
          ctx.store.insertBed({
            organizationId: user.organizationId,
            propertyId: room.propertyId,
            floorId: room.floorId,
            roomId: room.id,
            bedLabel: label,
            status: 'VACANT',
            monthlyRentOverride: parsed.data.monthlyRentOverride ?? null,
            notes: null,
            createdAt: now,
            updatedAt: now,
          })
        );
      }

      return res.status(201).json({ beds: addedBeds, capacity: existingBeds.length + addedBeds.length });
    }
  );

  propertiesRouter.patch(
    '/beds/:bedId',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    ctx.requireActiveSubscription,
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const bedId = Number(req.params.bedId);
      const parsed = updateBedStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bed update' });
      }
      const existing = ctx.store.beds.find(
        (b) => b.id === bedId && b.organizationId === user.organizationId
      );
      if (!existing) return res.status(404).json({ error: 'Bed not found' });
      if (!canAccessProperty(user, existing.propertyId)) {
        return res.status(403).json({ error: 'Access denied' });
      }

      if (parsed.data.status !== 'OCCUPIED') {
        const activeResident = ctx.store.tenants.find(
          (t) =>
            t.bedId === bedId &&
            t.organizationId === user.organizationId &&
            (t.status === 'ACTIVE' || t.status === 'NOTICE') &&
            t.deletedAt === null
        );
        if (activeResident) {
          return res.status(409).json({
            error: `Bed is currently assigned to ${activeResident.name}. Complete move-out settlement from the student profile to release this bed.`,
          });
        }
      }

      existing.status = parsed.data.status;
      if (parsed.data.notes !== undefined) existing.notes = parsed.data.notes;
      if (parsed.data.monthlyRentOverride !== undefined) {
        existing.monthlyRentOverride = parsed.data.monthlyRentOverride;
      }
      existing.updatedAt = ctx.clock.now();
      return res.json({ bed: existing });
    }
  );

  // Unused imports check helper for future expansions
  void calculateProRataRent;
  void calculateGstBreakdown;

  return { propertiesRouter, dashboardRouter };
}
