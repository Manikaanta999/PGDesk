import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { db, schema } from '../../db/index.ts';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';
import { logServerError } from '../safeLogger.ts';

export function createOrganizationDetailsHandler() {
  return async (req: Request, res: Response) => {
    const id = Number(req.params.organizationId);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid organization ID.' });
    try {
      const [organization] = await db.select({
        id: schema.organizations.id, name: schema.organizations.name, slug: schema.organizations.slug,
        email: schema.organizations.email, phone: schema.organizations.phone, address: schema.organizations.address,
        createdAt: schema.organizations.createdAt, updatedAt: schema.organizations.updatedAt,
        planTier: schema.organizations.planTier, subscriptionStatus: schema.organizations.subscriptionStatus,
        commercialClassification: schema.organizations.commercialClassification,
        pilotEntitlement: schema.organizations.pilotEntitlement,
        trialStartedAt: schema.organizations.trialStartedAt, trialEndsAt: schema.organizations.trialEndsAt,
        renewalAt: schema.organizations.renewalAt, graceEndsAt: schema.organizations.graceEndsAt,
      }).from(schema.organizations).where(eq(schema.organizations.id, id)).limit(1);
      if (!organization || organization.slug === PLATFORM_ORG_SLUG) return res.status(404).json({ error: 'Organization not found.' });

      const [owners, propertyCount, roomCount, beds, tenantCount, subscription, pricing, coupons, invoices, payments, refunds, usage] = await Promise.all([
        db.select({ id: schema.users.id, name: schema.users.name, email: schema.users.email, phone: schema.users.phone, isActive: schema.users.isActive, lastLoginAt: schema.users.lastLoginAt })
          .from(schema.users).where(and(eq(schema.users.organizationId, id), eq(schema.users.role, 'OWNER'))).orderBy(desc(schema.users.isActive), schema.users.name),
        db.select({ count: sql<number>`count(*)::int` }).from(schema.properties).where(and(eq(schema.properties.organizationId, id), isNull(schema.properties.deletedAt), eq(schema.properties.recordStatus, 'ACTIVE'))),
        db.select({ count: sql<number>`count(*)::int` }).from(schema.rooms).innerJoin(schema.properties, eq(schema.rooms.propertyId, schema.properties.id)).where(and(eq(schema.rooms.organizationId, id), isNull(schema.properties.deletedAt), eq(schema.properties.recordStatus, 'ACTIVE'))),
        db.select({ total: sql<number>`count(*)::int`, occupied: sql<number>`count(*) filter (where ${schema.beds.status} = 'OCCUPIED')::int`, vacant: sql<number>`count(*) filter (where ${schema.beds.status} = 'VACANT')::int` })
          .from(schema.beds).innerJoin(schema.properties, eq(schema.beds.propertyId, schema.properties.id)).where(and(eq(schema.beds.organizationId, id), isNull(schema.properties.deletedAt), eq(schema.properties.recordStatus, 'ACTIVE'))),
        db.select({ count: sql<number>`count(*)::int` }).from(schema.tenants).where(and(eq(schema.tenants.organizationId, id), isNull(schema.tenants.deletedAt), eq(schema.tenants.recordSource, 'LIVE'), sql`${schema.tenants.status} in ('ACTIVE','NOTICE')`)),
        db.select({ id: schema.subscriptions.id, planTier: schema.subscriptions.planTier, status: schema.subscriptions.status, billingPeriod: schema.subscriptions.billingPeriod, activatedAt: schema.subscriptions.activatedAt, renewalAt: schema.subscriptions.renewalAt, trialStartedAt: schema.subscriptions.trialStartedAt, trialEndsAt: schema.subscriptions.trialEndsAt, pricingRuleId: schema.subscriptions.pricingRuleId, pricingVersionId: schema.subscriptions.pricingVersionId })
          .from(schema.subscriptions).where(eq(schema.subscriptions.organizationId, id)).orderBy(desc(schema.subscriptions.id)).limit(1),
        db.select({ assignmentType: schema.organizationPricingAssignments.assignmentType, ruleId: schema.organizationPricingAssignments.ruleId, ruleName: schema.pricingRules.name, pricingModel: schema.pricingRules.pricingModel, perBedPaise: sql<string>`coalesce(${schema.organizationPricingAssignments.customPerBedPaise}, ${schema.pricingRules.perBedChargePaise})::text`, fixedPlatformPaise: sql<string>`coalesce(${schema.organizationPricingAssignments.customFixedPlatformPaise}, ${schema.pricingRules.fixedPlatformChargePaise})::text`, effectiveFrom: schema.organizationPricingAssignments.effectiveFrom, effectiveTo: schema.organizationPricingAssignments.effectiveTo })
          .from(schema.organizationPricingAssignments).innerJoin(schema.pricingRules, eq(schema.organizationPricingAssignments.ruleId, schema.pricingRules.ruleId))
          .where(and(eq(schema.organizationPricingAssignments.organizationId, id), eq(schema.organizationPricingAssignments.isActive, true))).orderBy(desc(schema.organizationPricingAssignments.effectiveFrom)).limit(1),
        db.select({ name: schema.coupons.name, isActive: schema.organizationCouponAssignments.isActive, createdAt: schema.organizationCouponAssignments.createdAt })
          .from(schema.organizationCouponAssignments).innerJoin(schema.coupons, eq(schema.organizationCouponAssignments.couponId, schema.coupons.id))
          .where(eq(schema.organizationCouponAssignments.organizationId, id)).orderBy(desc(schema.organizationCouponAssignments.createdAt)).limit(20),
        db.select({ invoiceNumber: schema.subscriptionInvoices.invoiceNumber, status: schema.subscriptionInvoices.status, totalPaise: schema.subscriptionInvoices.totalPaise, paidPaise: schema.subscriptionInvoices.paidPaise, currency: schema.subscriptionInvoices.currency, dueDate: schema.subscriptionInvoices.dueDate, issuedAt: schema.subscriptionInvoices.issuedAt })
          .from(schema.subscriptionInvoices).where(eq(schema.subscriptionInvoices.organizationId, id)).orderBy(desc(schema.subscriptionInvoices.issuedAt)).limit(20),
        db.select({ status: schema.subscriptionPaymentAttempts.status, provider: schema.subscriptionPaymentAttempts.provider, amountPaise: schema.subscriptionPaymentAttempts.amountPaise, createdAt: schema.subscriptionPaymentAttempts.createdAt, completedAt: schema.subscriptionPaymentAttempts.completedAt })
          .from(schema.subscriptionPaymentAttempts).where(eq(schema.subscriptionPaymentAttempts.organizationId, id)).orderBy(desc(schema.subscriptionPaymentAttempts.createdAt)).limit(20),
        db.select({ id: schema.subscriptionRefunds.id, provider: schema.subscriptionRefunds.provider, providerRefundId: schema.subscriptionRefunds.providerRefundId, amountPaise: schema.subscriptionRefunds.amountPaise, status: schema.subscriptionRefunds.status, reason: schema.subscriptionRefunds.reason, createdAt: schema.subscriptionRefunds.createdAt, processedAt: schema.subscriptionRefunds.processedAt })
          .from(schema.subscriptionRefunds).where(eq(schema.subscriptionRefunds.organizationId, id)).orderBy(desc(schema.subscriptionRefunds.createdAt)).limit(50),
        db.select({ channel: schema.notificationUsageLedger.channel, messages: sql<number>`coalesce(sum(${schema.notificationUsageLedger.unitQuantity}),0)::int`, providerCostPaise: sql<string>`coalesce(sum(${schema.notificationUsageLedger.providerCostPaise}),0)::text`, customerChargePaise: sql<string>`coalesce(sum(${schema.notificationUsageLedger.customerChargePaise}),0)::text` })
          .from(schema.notificationUsageLedger).where(eq(schema.notificationUsageLedger.organizationId, id)).groupBy(schema.notificationUsageLedger.channel),
      ]);
      const appliedRule = !pricing[0] && subscription[0]?.pricingRuleId
        ? await db.select({ assignmentType: schema.pricingRules.scope, ruleId: schema.pricingRules.ruleId, ruleName: schema.pricingRules.name, pricingModel: schema.pricingRules.pricingModel, perBedPaise: sql<string>`${schema.pricingRules.perBedChargePaise}::text`, fixedPlatformPaise: sql<string>`${schema.pricingRules.fixedPlatformChargePaise}::text`, effectiveFrom: schema.pricingRules.effectiveFrom, effectiveTo: schema.pricingRules.effectiveTo })
          .from(schema.pricingRules).where(eq(schema.pricingRules.ruleId, subscription[0].pricingRuleId)).limit(1)
        : [];
      const pricingSummary = pricing[0] ?? appliedRule[0] ?? null;
      return res.json({ organization, owners, operations: {
        propertyCount: propertyCount[0]?.count ?? 0, roomCount: roomCount[0]?.count ?? 0,
        bedCount: beds[0]?.total ?? 0, occupiedBedCount: beds[0]?.occupied ?? 0,
        vacantBedCount: beds[0]?.vacant ?? 0, activeTenantCount: tenantCount[0]?.count ?? 0,
      }, subscription: subscription[0] ?? null, pricing: pricingSummary, couponAssignments: coupons,
      invoices: invoices.map(row => ({ ...row, totalPaise: String(row.totalPaise), paidPaise: String(row.paidPaise) })),
      paymentAttempts: payments.map(row => ({ status: row.status, provider: row.provider, amountPaise: String(row.amountPaise), createdAt: row.createdAt, completedAt: row.completedAt })),
      subscriptionRefunds: refunds.map(row => ({ ...row, amountPaise: String(row.amountPaise) })),
      notificationUsage: usage });
    } catch (err) {
      logServerError('platform.organization_details_failed', err, { req, res, context: { targetOrganizationId: id } });
      return res.status(500).json({ error: 'Organization details are unavailable.' });
    }
  };
}
