import { and, desc, eq, gte, ilike, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { type Request, type Response, Router } from 'express';
import { db, schema } from '../../db/index.ts';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';
import { redactAuditLogForRead } from '../audit.ts';
import { logServerError } from '../safeLogger.ts';

export const platformBusinessRouter = Router();
const DAY_MS = 24 * 60 * 60 * 1000;

export function calculateMonthlyRecurringRevenue(invoices: Array<{ billingPeriod: string; taxableAmountPaise: bigint | number | string }>) {
  let monthlyRecurringPaise = 0n;
  let excludedCustomBillingSubscriptions = 0;
  for (const invoice of invoices) {
    const amount = BigInt(invoice.taxableAmountPaise);
    if (amount < 0n) throw new Error('MRR invoice amount cannot be negative.');
    if (invoice.billingPeriod === 'MONTHLY') monthlyRecurringPaise += amount;
    else if (invoice.billingPeriod === 'QUARTERLY') monthlyRecurringPaise += (amount + 1n) / 3n;
    else if (invoice.billingPeriod === 'ANNUAL') monthlyRecurringPaise += (amount + 6n) / 12n;
    else excludedCustomBillingSubscriptions += 1;
  }
  return { monthlyRecurringPaise: monthlyRecurringPaise.toString(), excludedCustomBillingSubscriptions };
}

export function createPlatformMetricsHandler(deps: { database?: typeof db } = {}) {
  const database = deps.database ?? db;
  return async (req: Request, res: Response) => {
  const now = new Date();
  const periodStart = new Date(now.getTime() - 30 * DAY_MS);
  try {
    const [[orgs], [owners], [properties], [beds], [activeSubs], [payments], [refunds], [outstanding], [coupons], [usage], [leads], paidInvoices] = await Promise.all([
      database.select({ total: sql<number>`count(*)::int`, active: sql<number>`count(*) filter (where ${schema.organizations.subscriptionStatus} = 'ACTIVE')::int`, trialing: sql<number>`count(*) filter (where ${schema.organizations.subscriptionStatus} = 'TRIALING')::int`, expired: sql<number>`count(*) filter (where ${schema.organizations.subscriptionStatus} = 'EXPIRED')::int`, suspended: sql<number>`count(*) filter (where ${schema.organizations.subscriptionStatus} = 'SUSPENDED')::int` }).from(schema.organizations).where(and(ne(schema.organizations.slug, PLATFORM_ORG_SLUG), sql`not (${schema.organizations.commercialClassification} = 'UNCLASSIFIED' and exists (select 1 from ${schema.properties} p where p.organization_id = "organizations"."id" and p.listing_origin = 'ADMIN_CURATED' and p.owner_claim_status = 'UNCLAIMED'))`)),
      database.select({ total: sql<number>`count(*)::int` }).from(schema.users).innerJoin(schema.organizations, eq(schema.users.organizationId, schema.organizations.id)).where(and(eq(schema.users.role, 'OWNER'), eq(schema.users.isActive, true), ne(schema.organizations.slug, PLATFORM_ORG_SLUG))),
      database.select({ total: sql<number>`count(*)::int` }).from(schema.properties).innerJoin(schema.organizations, eq(schema.properties.organizationId, schema.organizations.id)).where(and(isNull(schema.properties.deletedAt), eq(schema.properties.recordStatus, 'ACTIVE'), ne(schema.organizations.slug, PLATFORM_ORG_SLUG))),
      database.select({ total: sql<number>`count(*)::int`, occupied: sql<number>`count(*) filter (where ${schema.beds.status} = 'OCCUPIED')::int` }).from(schema.beds).innerJoin(schema.properties, eq(schema.beds.propertyId, schema.properties.id)).innerJoin(schema.organizations, eq(schema.beds.organizationId, schema.organizations.id)).where(and(isNull(schema.properties.deletedAt), eq(schema.properties.recordStatus, 'ACTIVE'), ne(schema.organizations.slug, PLATFORM_ORG_SLUG))),
      database.select({ total: sql<number>`count(*)::int` }).from(schema.subscriptions).innerJoin(schema.organizations, eq(schema.subscriptions.organizationId, schema.organizations.id)).where(and(eq(schema.subscriptions.status, 'ACTIVE'), ne(schema.organizations.slug, PLATFORM_ORG_SLUG))),
      database.select({ total: sql<string>`coalesce(sum(${schema.subscriptionPaymentAttempts.amountPaise}),0)::text` }).from(schema.subscriptionPaymentAttempts).innerJoin(schema.organizations, eq(schema.subscriptionPaymentAttempts.organizationId, schema.organizations.id)).where(and(eq(schema.subscriptionPaymentAttempts.status, 'SUCCEEDED'), sql`${schema.subscriptionPaymentAttempts.completedAt} >= ${periodStart}`, lte(schema.subscriptionPaymentAttempts.completedAt, now), ne(schema.organizations.slug, PLATFORM_ORG_SLUG))),
      database.select({ total: sql<string>`coalesce(sum(${schema.subscriptionRefunds.amountPaise}),0)::text` }).from(schema.subscriptionRefunds).innerJoin(schema.organizations, eq(schema.subscriptionRefunds.organizationId, schema.organizations.id)).where(and(eq(schema.subscriptionRefunds.status, 'SUCCEEDED'), sql`${schema.subscriptionRefunds.processedAt} >= ${periodStart}`, lte(schema.subscriptionRefunds.processedAt, now), ne(schema.organizations.slug, PLATFORM_ORG_SLUG))),
      database.select({ total: sql<string>`coalesce(sum(greatest(${schema.subscriptionInvoices.totalPaise} - ${schema.subscriptionInvoices.paidPaise}, 0)),0)::text`, count: sql<number>`count(*)::int` }).from(schema.subscriptionInvoices).innerJoin(schema.organizations, eq(schema.subscriptionInvoices.organizationId, schema.organizations.id)).where(and(sql`${schema.subscriptionInvoices.status} in ('ISSUED','PARTIALLY_PAID','PAST_DUE')`, ne(schema.organizations.slug, PLATFORM_ORG_SLUG))),
      database.select({ total: sql<number>`count(distinct ${schema.coupons.id})::int`, assigned: sql<number>`count(distinct ${schema.organizationCouponAssignments.id}) filter (where ${schema.organizationCouponAssignments.isActive})::int` }).from(schema.coupons).leftJoin(schema.organizationCouponAssignments, eq(schema.coupons.id, schema.organizationCouponAssignments.couponId)),
      database.select({ messages: sql<number>`coalesce(sum(${schema.notificationUsageLedger.unitQuantity}),0)::int`, providerCostPaise: sql<string>`coalesce(sum(${schema.notificationUsageLedger.providerCostPaise}),0)::text`, customerChargePaise: sql<string>`coalesce(sum(${schema.notificationUsageLedger.customerChargePaise}),0)::text` }).from(schema.notificationUsageLedger).innerJoin(schema.organizations, eq(schema.notificationUsageLedger.organizationId, schema.organizations.id)).where(and(sql`${schema.notificationUsageLedger.recordedAt} >= ${periodStart}`, ne(schema.organizations.slug, PLATFORM_ORG_SLUG))),
      database.select({ total: sql<number>`count(*)::int`, fresh: sql<number>`count(*) filter (where ${schema.platformDemoLeads.status} = 'NEW' and ${schema.platformDemoLeads.createdAt} >= ${periodStart})::int`, converted: sql<number>`count(*) filter (where ${schema.platformDemoLeads.status} = 'CONVERTED')::int` }).from(schema.platformDemoLeads),
      database.selectDistinctOn([schema.subscriptionInvoices.subscriptionId], { subscriptionId: schema.subscriptionInvoices.subscriptionId, billingPeriod: schema.subscriptionInvoices.billingPeriod, taxableAmountPaise: schema.subscriptionInvoices.taxableAmountPaise })
        .from(schema.subscriptionInvoices).innerJoin(schema.subscriptions, eq(schema.subscriptionInvoices.subscriptionId, schema.subscriptions.id)).innerJoin(schema.organizations, eq(schema.subscriptions.organizationId, schema.organizations.id))
        .where(and(eq(schema.subscriptions.status, 'ACTIVE'), eq(schema.subscriptionInvoices.status, 'PAID'), gte(schema.subscriptionInvoices.periodEnd, now), ne(schema.organizations.slug, PLATFORM_ORG_SLUG)))
        .orderBy(schema.subscriptionInvoices.subscriptionId, desc(schema.subscriptionInvoices.issuedAt), desc(schema.subscriptionInvoices.id)),
    ]);
    const mrr = calculateMonthlyRecurringRevenue(paidInvoices);
    const conversionRateBasisPoints = leads.total ? Math.round((leads.converted * 10000) / leads.total) : 0;
    return res.json({ asOf: now.toISOString(), collectionPeriodStart: periodStart.toISOString(),
      organizations: orgs, activeOwners: owners.total, properties: properties.total,
      beds: { total: beds.total, occupied: beds.occupied, occupancyBasisPoints: beds.total ? Math.round((beds.occupied * 10000) / beds.total) : 0 },
      activeSubscriptions: activeSubs.total,
      subscriptionRevenue: { collected30DaysPaise: (BigInt(payments.total) - BigInt(refunds.total)).toString(), outstandingPaise: outstanding.total, outstandingInvoiceCount: outstanding.count, ...mrr },
      coupons, notifications30Days: usage, demoLeads: { ...leads, conversionRateBasisPoints },
    });
  } catch (err) {
    logServerError('platform.metrics_failed', err, { req, res });
    return res.status(500).json({ error: 'Platform metrics are unavailable.' });
  }
  };
}

platformBusinessRouter.get('/metrics', createPlatformMetricsHandler());

export interface PlatformAuditRow {
  id: number;
  organizationId: number;
  organizationName: string;
  actorUserId: number | null;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata: unknown;
  createdAt: Date;
}

export interface PlatformAuditDeps {
  queryAudit?: (params: {
    page: number;
    limit: number;
    search: string;
    orgId?: number;
  }) => Promise<{ rows: PlatformAuditRow[]; total: number }>;
}

export function createPlatformAuditHandler(deps: PlatformAuditDeps = {}) {
  const queryAudit =
    deps.queryAudit ??
    (async ({ page, limit, search, orgId }) => {
      const filters = [];
      if (orgId !== undefined) filters.push(eq(schema.auditLogs.organizationId, orgId));
      if (search) {
        const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
        filters.push(
          or(
            ilike(schema.organizations.name, pattern),
            ilike(schema.auditLogs.actorName, pattern),
            ilike(schema.auditLogs.action, pattern),
            ilike(schema.auditLogs.entityType, pattern),
            ilike(schema.auditLogs.entityId, pattern)
          )!
        );
      }
      const where = and(...filters);
      const [count] = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(schema.auditLogs)
        .innerJoin(schema.organizations, eq(schema.auditLogs.organizationId, schema.organizations.id))
        .where(where);
      const rows = await db
        .select({
          id: schema.auditLogs.id,
          organizationId: schema.auditLogs.organizationId,
          organizationName: schema.organizations.name,
          actorUserId: schema.auditLogs.actorUserId,
          actorName: schema.auditLogs.actorName,
          actorRole: schema.auditLogs.actorRole,
          action: schema.auditLogs.action,
          entityType: schema.auditLogs.entityType,
          entityId: schema.auditLogs.entityId,
          metadata: schema.auditLogs.metadata,
          createdAt: schema.auditLogs.createdAt,
        })
        .from(schema.auditLogs)
        .innerJoin(schema.organizations, eq(schema.auditLogs.organizationId, schema.organizations.id))
        .where(where)
        .orderBy(desc(schema.auditLogs.createdAt), desc(schema.auditLogs.id))
        .limit(limit)
        .offset((page - 1) * limit);
      return { rows, total: count?.total ?? 0 };
    });

  return async (req: Request, res: Response) => {
    const page = Number(req.query.page ?? 1),
      limit = Number(req.query.limit ?? 50);
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 120) : '';
    const orgId = req.query.organizationId === undefined ? undefined : Number(req.query.organizationId);
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      (req.query.search !== undefined && typeof req.query.search !== 'string') ||
      (orgId !== undefined && (!Number.isSafeInteger(orgId) || orgId < 1))
    ) {
      return res.status(400).json({ error: 'Invalid audit history filters.' });
    }
    try {
      const { rows, total } = await queryAudit({ page, limit, search, orgId });
      return res.json({ events: rows.map(redactAuditLogForRead), total, page, limit });
    } catch (err) {
      logServerError('platform.audit_history_failed', err, { req, res });
      return res.status(500).json({ error: 'Platform audit history is unavailable.' });
    }
  };
}

platformBusinessRouter.get('/audit', createPlatformAuditHandler());
