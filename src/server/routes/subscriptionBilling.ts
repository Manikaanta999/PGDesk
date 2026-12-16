import { Router } from 'express';
import { and, count, desc, eq, inArray, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { db, schema } from '../../db/index.ts';
import { isPilotOrganization } from '../../lib/subscriptionPolicy.ts';
import { AuthRequest, requireAuth, requireRole } from '../../middleware/auth.ts';
import { getSubscriptionPaymentAdapter, PaymentAdapterError } from '../paymentAdapter.ts';
import {
  buildSubscriptionQuotePreview,
  cancelRazorpayCheckoutAttempt,
  generateSubscriptionInvoice,
  initiateSubscriptionPayment,
  reconcileSubscriptionPaymentOrder,
  verifyRazorpayCheckoutAndReconcile,
  SubscriptionBillingError,
} from '../subscriptionBilling.ts';
import { createDbCouponRepository, toCouponRecord } from '../coupons/couponService.ts';
import { evaluateCouponEligibility, type CouponBillingPeriod, type CouponEvaluationResult } from '../coupons/couponPolicy.ts';
import { toOrgPricingAssignmentRecord, toPricingRuleRecord } from '../pricing/pricingRulesService.ts';
import type { BillingPeriod } from '../pricing/rulesEngine.ts';
import { logServerError } from '../safeLogger.ts';

function paise(value: bigint): string {
  return value.toString();
}

export const subscriptionBillingRouter = Router();

subscriptionBillingRouter.use(requireAuth, requireRole('OWNER'));

const selectableBillingPeriods = ['MONTHLY', 'QUARTERLY', 'ANNUAL'] as const;
type SelectableBillingPeriod = (typeof selectableBillingPeriods)[number];

function parseBillingPeriod(value: unknown): SelectableBillingPeriod | null {
  return typeof value === 'string' && selectableBillingPeriods.includes(value as SelectableBillingPeriod)
    ? value as SelectableBillingPeriod
    : null;
}

function addBillingMonths(date: Date, months: number): Date {
  const result = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
  const desiredDay = date.getUTCDate();
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(desiredDay, lastDay));
  return result;
}

async function loadOwnerPricingContext(
  organizationId: number,
  billingPeriod: BillingPeriod,
  now = new Date(),
  rawCouponCode?: string | null
) {
  const [organizations, subscriptions, propertyCounts, bedCounts, tenantCounts, rules, assignments, cohorts] = await Promise.all([
    db.select({
      id: schema.organizations.id,
      planTier: schema.organizations.planTier,
      commercialClassification: schema.organizations.commercialClassification,
      subscriptionStatus: schema.organizations.subscriptionStatus,
      pilotEntitlement: schema.organizations.pilotEntitlement,
    })
      .from(schema.organizations).where(eq(schema.organizations.id, organizationId)).limit(1),
    db.select({ id: schema.subscriptions.id, isFirstSubscription: schema.subscriptions.isFirstSubscription, currentPeriodEnd: schema.subscriptions.currentPeriodEnd })
      .from(schema.subscriptions).where(eq(schema.subscriptions.organizationId, organizationId))
      .orderBy(desc(schema.subscriptions.createdAt)).limit(1),
    db.select({ value: count() }).from(schema.properties)
      .where(and(eq(schema.properties.organizationId, organizationId), isNull(schema.properties.deletedAt), eq(schema.properties.recordStatus, 'ACTIVE'))),
    db.select({ value: count() }).from(schema.beds)
      .innerJoin(schema.properties, eq(schema.beds.propertyId, schema.properties.id))
      .where(and(eq(schema.beds.organizationId, organizationId), eq(schema.beds.status, 'OCCUPIED'), isNull(schema.properties.deletedAt), eq(schema.properties.recordStatus, 'ACTIVE'))),
    db.select({ value: count() }).from(schema.tenants)
      .where(and(eq(schema.tenants.organizationId, organizationId), eq(schema.tenants.recordSource, 'LIVE'), inArray(schema.tenants.status, ['ACTIVE', 'NOTICE']), isNull(schema.tenants.deletedAt))),
    db.select().from(schema.pricingRules).where(eq(schema.pricingRules.status, 'PUBLISHED')),
    db.select().from(schema.organizationPricingAssignments).where(eq(schema.organizationPricingAssignments.organizationId, organizationId)),
    db.select({cohortPosition:schema.organizationStandardCohorts.cohortPosition,assignedPlatformFeePaise:schema.organizationStandardCohorts.assignedPlatformFeePaise})
      .from(schema.organizationStandardCohorts).where(eq(schema.organizationStandardCohorts.organizationId, organizationId)).limit(1),
  ]);
  const organization = organizations[0];
  if (!organization) throw new SubscriptionBillingError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
  if (isPilotOrganization(organization)) {
    throw new SubscriptionBillingError(
      409,
      'PILOT_BILLING_DISABLED',
      'Subscription billing is coming soon. Your organization currently has free pilot access.'
    );
  }
  const cohort = cohorts[0] ?? null;
  if (organization.commercialClassification !== 'CUSTOMER' || !cohort) {
    throw new SubscriptionBillingError(409, 'COHORT_ASSIGNMENT_REQUIRED', 'A reviewed customer classification and immutable Standard cohort assignment are required before subscription pricing can be quoted.');
  }
  const subscription = subscriptions[0] ?? null;
  const propertyCount = Number(propertyCounts[0]?.value ?? 0);
  const billableBedCount = Number(bedCounts[0]?.value ?? 0);
  const activeTenantCount = Number(tenantCounts[0]?.value ?? 0);
  const effectiveDate = now.toISOString().slice(0, 10);
  const isNewOrganization = subscription?.isFirstSubscription ?? true;
  const couponCode = rawCouponCode?.trim().toUpperCase() || '';
  let couponEval: CouponEvaluationResult | null = null;
  if (couponCode) {
    const preCoupon = buildSubscriptionQuotePreview({
      organizationId,
      planTier: organization.planTier,
      isNewOrganization,
      isRenewal: !isNewOrganization,
      isFirstYear: isNewOrganization,
      propertyCount,
      billableBedCount,
      activeTenantCount,
      cohortPosition: cohort.cohortPosition,
      cohortAssignedPlatformFeePaise: Number(cohort.assignedPlatformFeePaise),
      billingPeriod,
      effectiveDate,
      now,
      rules: rules.map(toPricingRuleRecord),
      assignments: assignments.map(toOrgPricingAssignmentRecord),
    });
    const couponRepo = createDbCouponRepository();
    couponEval = await couponRepo.transaction(async (cTx) => {
      const couponRow = await cTx.findCouponByCode(couponCode);
      if (!couponRow) {
        throw new SubscriptionBillingError(400, 'COUPON_NOT_FOUND', 'Promo or coupon code was not found.');
      }
      const coupon = toCouponRecord(couponRow);
      const [orgRedemptionCount, isOrgAssigned] = await Promise.all([
        cTx.countOrganizationRedemptions(coupon.id, organizationId),
        cTx.isOrganizationAssignedToCoupon(organizationId, coupon.id),
      ]);
      const evaluation = evaluateCouponEligibility(coupon, {
        organizationId,
        planTier: organization.planTier,
        billingPeriod: billingPeriod as CouponBillingPeriod,
        subtotalPaise: preCoupon.quote.subscriptionAfterAnnualDiscountPaise,
        billableBedCount,
        activeTenantCount,
        isNewCustomer: isNewOrganization,
        isFirstSubscription: isNewOrganization,
        isRenewal: !isNewOrganization,
        orgRedemptionCount,
        isOrgAssigned,
        now,
      });
      if (!evaluation.eligible) {
        throw new SubscriptionBillingError(400, evaluation.reasonCode ?? 'COUPON_INELIGIBLE', evaluation.reason);
      }
      return evaluation;
    });
  }
  const resolved = buildSubscriptionQuotePreview({
    organizationId,
    planTier: organization.planTier,
    isNewOrganization,
    isRenewal: !isNewOrganization,
    isFirstYear: isNewOrganization,
    propertyCount,
    billableBedCount,
    activeTenantCount,
    cohortPosition: cohort.cohortPosition,
    cohortAssignedPlatformFeePaise: Number(cohort.assignedPlatformFeePaise),
    billingPeriod,
    effectiveDate,
    now,
    rules: rules.map(toPricingRuleRecord),
    assignments: assignments.map(toOrgPricingAssignmentRecord),
    coupon: couponEval,
  });
  return { ...resolved, couponCode: couponCode || null, organization, cohort, subscription, propertyCount, billableBedCount, activeTenantCount, effectiveDate, now };
}

function quoteResponse(context: Awaited<ReturnType<typeof loadOwnerPricingContext>>) {
  const { rule, quote, propertyCount, billableBedCount, activeTenantCount, effectiveDate } = context;
  return {
    plan: 'STANDARD' as const,
    pricingRule: { ruleId: rule.ruleId, name: rule.name, revision: rule.revision, effectiveDate },
    confirmationStatus: quote.confirmationStatus,
    billingPeriod: quote.billingPeriod,
    propertyCount,
    billableBedCount,
    activeTenantCount,
    lineItems: quote.lineItems.map((item) => ({
      type: item.type,
      description: item.description,
      quantity: item.quantity,
      unitAmountPaise: String(item.unitAmountPaise),
      amountPaise: String(item.amountPaise),
    })),
    subtotalPaise: String(quote.baseSubscriptionPaise),
    discountPaise: String(quote.annualDiscountPaise + quote.couponDiscountPaise),
    taxPaise: String(quote.taxPaise),
    totalPaise: String(quote.finalPayablePaise),
  };
}

subscriptionBillingRouter.get('/quote', async (req: AuthRequest, res) => {
  const billingPeriod = parseBillingPeriod(req.query.billingPeriod ?? 'MONTHLY');
  if (!billingPeriod) return res.status(400).json({ error: 'Choose monthly, quarterly, or annual billing.' });
  const couponCode = typeof req.query.couponCode === 'string' ? req.query.couponCode.trim() : undefined;
  try {
    const context = await loadOwnerPricingContext(req.user!.organizationId, billingPeriod, new Date(), couponCode);
    return res.json({ ...quoteResponse(context), appliedCouponCode: context.couponCode });
  } catch (error) {
    if (error instanceof SubscriptionBillingError) return res.status(error.statusCode).json({ code: error.code, error: error.message });
    logServerError('subscription_billing.quote_failed', error, {
      req,
      res,
      actorId: req.user?.id,
      organizationId: req.user?.organizationId,
    });
    return res.status(500).json({ error: 'Subscription pricing is temporarily unavailable.' });
  }
});

subscriptionBillingRouter.post('/invoices', async (req: AuthRequest, res) => {
  const billingPeriod = parseBillingPeriod(req.body?.billingPeriod);
  if (!billingPeriod) return res.status(400).json({ error: 'Choose monthly, quarterly, or annual billing.' });
  const couponCode = typeof req.body?.couponCode === 'string' ? req.body.couponCode.trim() : undefined;
  const organizationId = req.user!.organizationId;
  const actor = { id: req.user!.id, name: req.user!.name, role: req.user!.role };
  try {
    const context = await loadOwnerPricingContext(organizationId, billingPeriod, new Date(), couponCode);
    if (!context.rule.commercialRuleConfirmed) {
      throw new SubscriptionBillingError(409, 'PRICING_AWAITING_CONFIRMATION', 'This subscription price is awaiting platform confirmation and cannot be invoiced yet.');
    }
    const periodStart = context.subscription?.currentPeriodEnd && context.subscription.currentPeriodEnd > context.now
      ? context.subscription.currentPeriodEnd
      : new Date(Date.UTC(context.now.getUTCFullYear(), context.now.getUTCMonth(), context.now.getUTCDate()));
    const months = billingPeriod === 'ANNUAL' ? 12 : billingPeriod === 'QUARTERLY' ? 3 : 1;
    const periodEnd = addBillingMonths(periodStart, months);
    const idempotencyKey = `owner-subscription:${organizationId}:${periodStart.toISOString().slice(0, 10)}:${billingPeriod}`;
    const result = await generateSubscriptionInvoice({
      organizationId,
      subscriptionId: context.subscription?.id,
      periodStart,
      periodEnd,
      dueDate: periodStart,
      effectiveDate: context.effectiveDate,
      billingPeriod,
      propertyCount: context.propertyCount,
      billableBedCount: context.billableBedCount,
      activeTenantCount: context.activeTenantCount,
      cohortPosition: context.cohort.cohortPosition,
      cohortAssignedPlatformFeePaise: Number(context.cohort.assignedPlatformFeePaise),
      isNewOrganization: context.subscription?.isFirstSubscription ?? true,
      isRenewal: !(context.subscription?.isFirstSubscription ?? true),
      isFirstYear: context.subscription?.isFirstSubscription ?? true,
      couponCode: couponCode || null,
      idempotencyKey,
      requireConfirmedPricing: true,
      preventOutstandingInvoice: true,
      actor,
      requestId: typeof res.locals?.requestId === 'string' ? res.locals.requestId : undefined,
    });
    return res.status(result.idempotentReplay ? 200 : 201).json({
      invoice: {
        id: result.invoice.id,
        invoiceNumber: result.invoice.invoiceNumber,
        billingPeriod: result.invoice.billingPeriod,
        status: result.invoice.status,
        currency: result.invoice.currency,
        periodStart: result.invoice.periodStart,
        periodEnd: result.invoice.periodEnd,
        dueDate: result.invoice.dueDate,
        totalPaise: String(result.invoice.totalPaise),
        paidPaise: String(result.invoice.paidPaise),
      },
      lineItems: result.lineItems.map((item) => ({ description: item.description, quantity: item.quantity, amountPaise: String(item.amountPaise) })),
      idempotentReplay: result.idempotentReplay,
    });
  } catch (error) {
    if (error instanceof SubscriptionBillingError) return res.status(error.statusCode).json({ code: error.code, error: error.message });
    logServerError('subscription_billing.invoice_create_failed', error, {
      req,
      res,
      actorId: actor.id,
      organizationId,
    });
    return res.status(500).json({ error: 'Subscription invoice could not be created.' });
  }
});

subscriptionBillingRouter.get('/', async (req: AuthRequest, res) => {
  const organizationId = req.user!.organizationId;
  try {
    const [organizations, subscriptions, invoices, attempts, refunds] = await Promise.all([
      db.select({
        id: schema.organizations.id,
        subscriptionStatus: schema.organizations.subscriptionStatus,
        commercialClassification: schema.organizations.commercialClassification,
        pilotEntitlement: schema.organizations.pilotEntitlement,
        trialStartedAt: schema.organizations.trialStartedAt,
        trialEndsAt: schema.organizations.trialEndsAt,
      })
        .from(schema.organizations)
        .where(eq(schema.organizations.id, organizationId))
        .limit(1),
      db.select({
        id: schema.subscriptions.id,
        planTier: schema.subscriptions.planTier,
        status: schema.subscriptions.status,
        billingPeriod: schema.subscriptions.billingPeriod,
        isFirstSubscription: schema.subscriptions.isFirstSubscription,
        trialStartedAt: schema.subscriptions.trialStartedAt,
        trialEndsAt: schema.subscriptions.trialEndsAt,
        currentPeriodStart: schema.subscriptions.currentPeriodStart,
        currentPeriodEnd: schema.subscriptions.currentPeriodEnd,
        renewalAt: schema.subscriptions.renewalAt,
      }).from(schema.subscriptions)
        .where(eq(schema.subscriptions.organizationId, organizationId))
        .orderBy(desc(schema.subscriptions.createdAt)).limit(1),
      db.select().from(schema.subscriptionInvoices)
        .where(eq(schema.subscriptionInvoices.organizationId, organizationId))
        .orderBy(desc(schema.subscriptionInvoices.issuedAt)).limit(50),
      db.select().from(schema.subscriptionPaymentAttempts)
        .where(eq(schema.subscriptionPaymentAttempts.organizationId, organizationId))
        .orderBy(desc(schema.subscriptionPaymentAttempts.createdAt)).limit(100),
      db.select().from(schema.subscriptionRefunds)
        .where(eq(schema.subscriptionRefunds.organizationId, organizationId))
        .orderBy(desc(schema.subscriptionRefunds.createdAt)).limit(100),
    ]);
    const invoiceLines = invoices.length
      ? await db.select().from(schema.subscriptionInvoiceLineItems)
          .where(inArray(schema.subscriptionInvoiceLineItems.subscriptionInvoiceId, invoices.map((invoice) => invoice.id)))
          .orderBy(schema.subscriptionInvoiceLineItems.sortOrder)
      : [];
    const org = organizations[0] ?? null;
    const isPilot = isPilotOrganization(org);
    return res.json({
      organization: org
        ? {
            id: org.id,
            subscriptionStatus: org.subscriptionStatus,
            commercialClassification: org.commercialClassification,
            pilotEntitlement: org.pilotEntitlement,
            isPilot,
            billingDisabledReason: isPilot ? 'COMING_SOON' : null,
            trialStartedAt: org.trialStartedAt,
            trialEndsAt: org.trialEndsAt,
          }
        : null,
      subscription: subscriptions[0] ? {
        ...subscriptions[0],
        trialDaysRemaining: subscriptions[0].trialEndsAt && subscriptions[0].status === 'TRIALING'
          ? Math.max(0, Math.ceil((subscriptions[0].trialEndsAt.getTime() - Date.now()) / 86_400_000))
          : null,
      } : null,
      invoices: invoices.map((invoice) => ({
        id: invoice.id, invoiceNumber: invoice.invoiceNumber, billingPeriod: invoice.billingPeriod,
        status: invoice.status, currency: invoice.currency, periodStart: invoice.periodStart,
        periodEnd: invoice.periodEnd, dueDate: invoice.dueDate, totalPaise: paise(invoice.totalPaise),
        paidPaise: paise(invoice.paidPaise), issuedAt: invoice.issuedAt,
        lineItems: invoiceLines.filter((item) => item.subscriptionInvoiceId === invoice.id).map((item) => ({
          description: item.description,
          quantity: item.quantity,
          amountPaise: paise(item.amountPaise),
        })),
      })),
      payments: attempts.map((attempt) => ({
        id: attempt.id, subscriptionInvoiceId: attempt.subscriptionInvoiceId,
        provider: attempt.provider, providerOrderId: attempt.providerOrderId,
        providerPaymentId: attempt.providerPaymentId, amountPaise: paise(attempt.amountPaise),
        currency: attempt.currency, status: attempt.status, attemptNumber: attempt.attemptNumber,
        failureReason: attempt.failureReason, createdAt: attempt.createdAt,
        completedAt: attempt.completedAt,
      })),
      refunds: refunds.map((refund) => ({
        id: refund.id, subscriptionInvoiceId: refund.subscriptionInvoiceId,
        paymentAttemptId: refund.paymentAttemptId, provider: refund.provider,
        providerRefundId: refund.providerRefundId, amountPaise: paise(refund.amountPaise),
        status: refund.status, reason: refund.reason, createdAt: refund.createdAt,
        processedAt: refund.processedAt,
      })),
    });
  } catch (error) {
    logServerError('subscription_billing.read_failed', error, {
      req,
      res,
      actorId: req.user?.id,
      organizationId,
    });
    return res.status(500).json({ error: 'Subscription billing is temporarily unavailable.' });
  }
});

subscriptionBillingRouter.post('/invoices/:invoiceId/checkout', async (req: AuthRequest, res) => {
  const subscriptionInvoiceId = Number(req.params.invoiceId);
  if (!Number.isSafeInteger(subscriptionInvoiceId) || subscriptionInvoiceId < 1) {
    return res.status(400).json({ error: 'Invalid subscription invoice reference.' });
  }
  const requestedKey = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : '';
  const idempotencyKey = requestedKey || randomUUID();
  if (idempotencyKey.length > 128) return res.status(400).json({ error: 'Payment request reference is too long.' });
  try {
    const [org] = await db
      .select({
        subscriptionStatus: schema.organizations.subscriptionStatus,
        commercialClassification: schema.organizations.commercialClassification,
        pilotEntitlement: schema.organizations.pilotEntitlement,
      })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, req.user!.organizationId))
      .limit(1);
    if (org && isPilotOrganization(org)) {
      return res.status(409).json({
        code: 'PILOT_BILLING_DISABLED',
        error: 'Subscription checkout is disabled while your organization is on free pilot access.',
      });
    }
    const adapter = getSubscriptionPaymentAdapter('RAZORPAY');
    if (!adapter.isConfigured()) return res.status(503).json({ error: 'Razorpay Test Mode checkout is not configured.' });
    const result = await initiateSubscriptionPayment({
      organizationId: req.user!.organizationId,
      subscriptionInvoiceId,
      provider: 'RAZORPAY',
      idempotencyKey,
      actor: { id: req.user!.id, name: req.user!.name, role: req.user!.role },
      requestId: typeof res.locals?.requestId === 'string' ? res.locals.requestId : undefined,
    });
    if (result.attempt.provider !== 'RAZORPAY') throw new SubscriptionBillingError(409, 'PROVIDER_MISMATCH', 'Payment attempt provider does not match Razorpay.');
    return res.status(result.idempotentReplay ? 200 : 201).json({
      attempt: {
        id: result.attempt.id, status: result.attempt.status, amountPaise: String(result.attempt.amountPaise),
        currency: result.attempt.currency, providerOrderId: result.attempt.providerOrderId,
      },
      checkout: result.attempt.metadataJson,
      idempotentReplay: result.idempotentReplay,
    });
  } catch (error) {
    if (error instanceof SubscriptionBillingError || error instanceof PaymentAdapterError) {
      return res.status(error.statusCode).json({ code: error.code, error: error.message });
    }
    logServerError('subscription_billing.razorpay_checkout_failed', error, {
      req,
      res,
      actorId: req.user?.id,
      organizationId: req.user?.organizationId,
      context: { subscriptionInvoiceId },
    });
    return res.status(500).json({ error: 'Razorpay checkout could not be started.' });
  }
});

subscriptionBillingRouter.post('/attempts/:attemptId/confirm', async (req: AuthRequest, res) => {
  const paymentAttemptId=Number(req.params.attemptId);
  const providerOrderId=typeof req.body?.razorpay_order_id==='string'?req.body.razorpay_order_id.trim():'';
  const providerPaymentId=typeof req.body?.razorpay_payment_id==='string'?req.body.razorpay_payment_id.trim():'';
  const signature=typeof req.body?.razorpay_signature==='string'?req.body.razorpay_signature.trim():'';
  if(!Number.isSafeInteger(paymentAttemptId)||paymentAttemptId<1||!providerOrderId||!providerPaymentId||!signature)return res.status(400).json({error:'Razorpay confirmation fields are invalid.'});
  try{
    const result=await verifyRazorpayCheckoutAndReconcile({organizationId:req.user!.organizationId,paymentAttemptId,providerOrderId,providerPaymentId,signature,actor:{id:req.user!.id,name:req.user!.name,role:req.user!.role},requestId:typeof res.locals?.requestId==='string'?res.locals.requestId:undefined});
    return res.json({state:result.state,attempt:{id:result.attempt.id,status:result.attempt.status}});
  }catch(error){
    if(error instanceof SubscriptionBillingError||error instanceof PaymentAdapterError)return res.status(error.statusCode).json({code:error.code,error:error.message});
    logServerError('subscription_billing.razorpay_confirm_failed',error,{req,res,actorId:req.user?.id,organizationId:req.user?.organizationId,context:{paymentAttemptId}});
    return res.status(503).json({error:'Razorpay payment status remains unresolved.'});
  }
});

subscriptionBillingRouter.post('/attempts/:attemptId/reconcile', async (req: AuthRequest, res) => {
  const paymentAttemptId = Number(req.params.attemptId);
  if (!Number.isSafeInteger(paymentAttemptId) || paymentAttemptId < 1) return res.status(400).json({ error: 'Invalid payment attempt reference.' });
  try {
    const result = await reconcileSubscriptionPaymentOrder({
      organizationId: req.user!.organizationId,
      paymentAttemptId,
      actor: { id: req.user!.id, name: req.user!.name, role: req.user!.role },
      requestId: typeof res.locals?.requestId === 'string' ? res.locals.requestId : undefined,
    });
    return res.json({
      state: result.state,
      retryAt: result.retryAt ?? null,
      attempt: { id: result.attempt.id, status: result.attempt.status, amountPaise: String(result.attempt.amountPaise), currency: result.attempt.currency },
    });
  } catch (error) {
    if (error instanceof SubscriptionBillingError || error instanceof PaymentAdapterError) return res.status(error.statusCode).json({ code: error.code, error: error.message });
    logServerError('subscription_billing.payment_reconcile_failed', error, {
      req,
      res,
      actorId: req.user?.id,
      organizationId: req.user?.organizationId,
      context: { paymentAttemptId },
    });
    return res.status(500).json({ error: 'Payment status reconciliation is temporarily unavailable.' });
  }
});

subscriptionBillingRouter.post('/attempts/:attemptId/cancel', async (req: AuthRequest, res) => {
  const paymentAttemptId = Number(req.params.attemptId);
  if (!Number.isSafeInteger(paymentAttemptId) || paymentAttemptId < 1) {
    return res.status(400).json({ error: 'Invalid payment attempt reference.' });
  }
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) : undefined;
  try {
    const result = await cancelRazorpayCheckoutAttempt({
      organizationId: req.user!.organizationId,
      paymentAttemptId,
      reason,
      actor: { id: req.user!.id, name: req.user!.name, role: req.user!.role },
      requestId: typeof res.locals?.requestId === 'string' ? res.locals.requestId : undefined,
    });
    return res.json({
      cancelled: result.cancelled,
      state: result.state,
      attempt: { id: result.attempt.id, status: result.attempt.status },
    });
  } catch (error) {
    if (error instanceof SubscriptionBillingError || error instanceof PaymentAdapterError) {
      return res.status(error.statusCode).json({ code: error.code, error: error.message });
    }
    logServerError('subscription_billing.razorpay_cancel_failed', error, {
      req,
      res,
      actorId: req.user?.id,
      organizationId: req.user?.organizationId,
      context: { paymentAttemptId },
    });
    return res.status(503).json({ error: 'Checkout cancellation could not be verified.' });
  }
});
