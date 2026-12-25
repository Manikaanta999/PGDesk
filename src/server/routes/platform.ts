import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Response, Router } from 'express';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';
import { checkRateLimit } from '../../lib/security.ts';
import {
  listingSettingsUpdateSchema,
  platformOrganizationInvitationSchema,
  platformOwnerInvitationSchema,
} from '../../lib/validation.ts';
import {
  getActivePlatformSettings,
  publishPlatformSettingsVersion,
} from '../platformSettings.ts';
import { resolveLeadMonetizationConfig } from '../../lib/leadMonetization.ts';
import { AuthRequest, requireAuth, requirePlatformAdmin } from '../../middleware/auth.ts';
import {
  createInvitation,
  deliverInvitation,
  InvitationConflictError,
  revokeInvitation,
} from '../invitations.ts';
import type { InvitationRole } from '../../lib/invitationPolicy.ts';
import {
  createPricingPreviewHandler,
  createPricingPublicationChallengeHandler,
  createPricingPublishHandler,
  createPricingRetireHandler,
  createPricingVersionDetailsHandler,
  createPricingVersionDraftHandler,
  createPricingVersionHistoryHandler,
  updatePricingVersionDraftHandler,
} from './platformPricingVersions.ts';
import { createOrganizationDirectoryHandler } from './platformOrganizationDirectory.ts';
import { createOrganizationDetailsHandler } from './platformOrganizationDetails.ts';
import { platformDemoLeadsRouter } from './platformDemoLeads.ts';
import { platformDirectoryHostelsRouter } from './platformDirectoryHostels.ts';
import { platformBusinessRouter } from './platformBusiness.ts';
import { platformCouponsRouter } from './platformCoupons.ts';
import { createOrganizationEditHandler, createOrganizationLifecycleHandler, createOwnerStatusHandler, createPilotConversionHandler } from './platformOrganizationOperations.ts';
import { createPlatformInvitationListHandler } from './platformInvitations.ts';
import { createPlatformNotificationPricingHandlers } from './platformNotificationPricing.ts';
import { createPlatformNotificationCommerceHandlers } from './platformNotificationCommerce.ts';
import { createPlatformNotificationReconciliationHandlers } from './platformNotificationReconciliation.ts';
import { reconcileSubscriptionRefundStatus } from '../subscriptionBilling.ts';
import { getSubscriptionPaymentAdapter } from '../paymentAdapter.ts';
import { NotificationWalletRechargeError, reconcileNotificationWalletRechargeRefund, requestNotificationWalletRechargeRefund } from '../notificationWalletRecharge.ts';
import { validateEmailForAccountFlow } from '../emailValidation.ts';
import { createPlatformIntegrationsHandlers } from './platformIntegrations.ts';
import { logServerError } from '../safeLogger.ts';

export const platformRouter = Router();

platformRouter.use(requireAuth, requirePlatformAdmin);
platformRouter.use('/demo-leads', platformDemoLeadsRouter);
platformRouter.use('/directory-hostels', platformDirectoryHostelsRouter);
platformRouter.use('/business', platformBusinessRouter);
platformRouter.use('/coupons', platformCouponsRouter);
platformRouter.get('/pricing-versions', createPricingVersionHistoryHandler());
platformRouter.get('/organizations', createOrganizationDirectoryHandler());
platformRouter.get('/invitations', createPlatformInvitationListHandler());
const integrationsHandlers = createPlatformIntegrationsHandlers();
platformRouter.get('/integrations/health', integrationsHandlers.health);
platformRouter.get('/listing-settings', async (req: AuthRequest, res: Response) => {
  try {
    const active = await getActivePlatformSettings();
    const leadMonetization = resolveLeadMonetizationConfig(active.commercialDescriptionsJson);
    return res.json({
      listingMonthlyPricePaise: active.listingMonthlyPricePaise,
      showListingPricePublicly: active.showListingPricePublicly,
      leadMonetization,
      versionNumber: active.versionNumber,
      reason: active.reason,
      updatedAt: active.createdAt,
    });
  } catch (err) {
    logServerError('platform.listing_settings_get_failed', err, { req, res, actorId: req.user?.id });
    return res.status(500).json({ error: 'Listing settings are unavailable.' });
  }
});
platformRouter.put('/listing-settings', async (req: AuthRequest, res: Response) => {
  const actor = req.user!;
  const parsed = listingSettingsUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid listing settings.' });
  }
  try {
    const current = await getActivePlatformSettings();
    const currentLead = resolveLeadMonetizationConfig(current.commercialDescriptionsJson);
    const nextLead = {
      leadMonetizationEnabled:
        parsed.data.leadMonetizationEnabled ?? currentLead.leadMonetizationEnabled,
      freeLeadsPerMonth: parsed.data.freeLeadsPerMonth ?? currentLead.freeLeadsPerMonth,
      leadPackCredits: parsed.data.leadPackCredits ?? currentLead.leadPackCredits,
      leadPackPricePaise: parsed.data.leadPackPricePaise ?? currentLead.leadPackPricePaise,
    };
    const published = await publishPlatformSettingsVersion({
      input: {
        trialDurationDays: current.trialDurationDays,
        gracePeriodDays: current.gracePeriodDays,
        defaultBillingPeriod: current.defaultBillingPeriod,
        commercialRuleConfirmed: current.commercialRuleConfirmed,
        introEligibilityUnit: current.introEligibilityUnit,
        introEligibilityThreshold: current.introEligibilityThreshold,
        paymentRetryMaxAttempts: current.paymentRetryMaxAttempts,
        paymentRetryBackoffHours: current.paymentRetryBackoffHours,
        expiryBehavior: current.expiryBehavior,
        suspensionPolicy: current.suspensionPolicy,
        walletLowBalanceThresholdPaise: current.walletLowBalanceThresholdPaise,
        walletInsufficientBalancePolicy: current.walletInsufficientBalancePolicy,
        planEntitlementsJson: current.planEntitlementsJson,
        notificationFundingPolicyJson: current.notificationFundingPolicyJson,
        commercialDescriptionsJson: {
          ...current.commercialDescriptionsJson,
          leadMonetization: nextLead,
        },
        listingMonthlyPricePaise: parsed.data.listingMonthlyPricePaise,
        showListingPricePublicly: parsed.data.showListingPricePublicly,
        reason: parsed.data.reason,
      },
      actor: {
        id: actor.id,
        organizationId: actor.organizationId,
        name: actor.name,
        role: actor.role,
      },
    });
    return res.json({
      listingMonthlyPricePaise: published.listingMonthlyPricePaise,
      showListingPricePublicly: published.showListingPricePublicly,
      leadMonetization: resolveLeadMonetizationConfig(published.commercialDescriptionsJson),
      versionNumber: published.versionNumber,
      reason: published.reason,
      updatedAt: published.createdAt,
      message: 'Listing & lead monetization settings updated.',
    });
  } catch (err) {
    logServerError('platform.listing_settings_update_failed', err, { req, res, actorId: actor.id });
    return res.status(500).json({ error: 'Could not update listing settings.' });
  }
});
platformRouter.post('/integrations/test-email', integrationsHandlers.testEmail);
platformRouter.post('/integrations/test-whatsapp', integrationsHandlers.testWhatsApp);
platformRouter.post(
  '/integrations/subscription-notifications/:outboxId/retry',
  integrationsHandlers.retrySubscriptionNotification
);
const notificationPricingHandlers = createPlatformNotificationPricingHandlers();
const notificationCommerceHandlers = createPlatformNotificationCommerceHandlers();
const notificationReconciliationHandlers = createPlatformNotificationReconciliationHandlers();
platformRouter.get('/notification-pricing', notificationPricingHandlers.list);
platformRouter.post('/notification-pricing', notificationPricingHandlers.create);
platformRouter.patch('/notification-pricing/:ruleId/status', notificationPricingHandlers.setActive);
platformRouter.get('/notification-commerce', notificationCommerceHandlers.list);
platformRouter.post('/notification-commerce/wallet-adjustments', notificationCommerceHandlers.adjust);
platformRouter.get('/notification-commerce/reconciliation', notificationReconciliationHandlers.preview);
platformRouter.post('/notification-commerce/reconciliation/actions', notificationReconciliationHandlers.correct);
platformRouter.post('/notification-commerce/recharges/:id/refund', async(req:AuthRequest,res)=>{
  const rechargeId=Number(req.params.id);if(!Number.isSafeInteger(rechargeId)||rechargeId<1)return res.status(400).json({error:'Invalid recharge ID.'});
  try{const [order]=await db.select({provider:schema.notificationWalletRechargeOrders.provider}).from(schema.notificationWalletRechargeOrders).where(eq(schema.notificationWalletRechargeOrders.id,rechargeId)).limit(1);if(!order)return res.status(404).json({error:'Notification wallet recharge not found.'});if(!['PAYTM','RAZORPAY','SANDBOX'].includes(order.provider))return res.status(409).json({error:'Recharge provider is not supported for refunds.'});const result=await requestNotificationWalletRechargeRefund({rechargeId,reason:typeof req.body?.reason==='string'?req.body.reason:'',amountPaiseInput:req.body?.amountPaise,actorUserId:req.user!.id,adapter:getSubscriptionPaymentAdapter(order.provider as 'PAYTM'|'RAZORPAY'|'SANDBOX')});return res.status(result.replay?200:202).json({status:result.status,replay:result.replay});}
  catch(error){if(error instanceof NotificationWalletRechargeError)return res.status(error.statusCode).json({code:error.code,error:error.message});logServerError('platform.notification_wallet_refund_failed',error,{req,res,actorId:req.user?.id,organizationId:req.user?.organizationId,context:{rechargeId}});return res.status(500).json({error:'Notification wallet refund request failed.'});}
});
platformRouter.post('/notification-commerce/recharges/:id/refund/reconcile', async(req:AuthRequest,res)=>{
  const rechargeId=Number(req.params.id);if(!Number.isSafeInteger(rechargeId)||rechargeId<1)return res.status(400).json({error:'Invalid recharge ID.'});
  try{const [recharge]=await db.select({provider:schema.notificationWalletRechargeOrders.provider}).from(schema.notificationWalletRechargeOrders).where(eq(schema.notificationWalletRechargeOrders.id,rechargeId)).limit(1);if(!recharge)return res.status(404).json({error:'Notification wallet recharge not found.'});if(!['PAYTM','RAZORPAY','SANDBOX'].includes(recharge.provider))return res.status(409).json({error:'Recharge provider is not supported for reconciliation.'});const order=await reconcileNotificationWalletRechargeRefund({rechargeId,adapter:getSubscriptionPaymentAdapter(recharge.provider as 'PAYTM'|'RAZORPAY'|'SANDBOX')});return res.json({status:order?.status??'UNKNOWN',refundedAt:order?.refundedAt??null});}
  catch(error){if(error instanceof NotificationWalletRechargeError)return res.status(error.statusCode).json({code:error.code,error:error.message});logServerError('platform.notification_wallet_refund_reconcile_failed',error,{req,res,actorId:req.user?.id,organizationId:req.user?.organizationId,context:{rechargeId}});return res.status(503).json({error:'Notification wallet refund remains unresolved.'});}
});
platformRouter.post('/subscription-refunds/:providerRefundId/reconcile', async (req: AuthRequest, res) => {
  const providerRefundId = String(req.params.providerRefundId ?? '').trim();
  if (!/^[A-Za-z0-9_-]{1,50}$/.test(providerRefundId)) return res.status(400).json({ error: 'Invalid refund reference.' });
  try {
    const [refund] = await db.select({ provider: schema.subscriptionRefunds.provider })
      .from(schema.subscriptionRefunds)
      .where(eq(schema.subscriptionRefunds.providerRefundId, providerRefundId)).limit(1);
    if (!refund || !['SANDBOX', 'RAZORPAY', 'PAYTM'].includes(refund.provider)) return res.status(404).json({ error: 'Subscription refund not found.' });
    const result = await reconcileSubscriptionRefundStatus({
      provider: refund.provider as 'SANDBOX' | 'RAZORPAY' | 'PAYTM',
      providerRefundId,
      actor: { id: req.user!.id, name: req.user!.name, role: 'ADMIN' },
      requestId: typeof res.locals?.requestId === 'string' ? res.locals.requestId : undefined,
    });
    return res.json({ status: result.refund.status, changed: result.changed, invoiceStatus: result.invoice.status, paidPaise: String(result.invoice.paidPaise) });
  } catch (error) {
    if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number') {
      return res.status(error.statusCode).json({ error: error.message });
    }
    logServerError('platform.subscription_refund_reconcile_failed', error, {
      req,
      res,
      actorId: req.user?.id,
      organizationId: req.user?.organizationId,
    });
    return res.status(500).json({ error: 'Refund reconciliation is unavailable.' });
  }
});
platformRouter.get('/organizations/:organizationId', createOrganizationDetailsHandler());
platformRouter.patch('/organizations/:organizationId', createOrganizationEditHandler());
platformRouter.post('/organizations/:organizationId/suspend', createOrganizationLifecycleHandler('suspend'));
platformRouter.post('/organizations/:organizationId/reactivate', createOrganizationLifecycleHandler('reactivate'));
platformRouter.post('/organizations/:organizationId/convert-pilot-to-customer', createPilotConversionHandler());
platformRouter.patch('/organizations/:organizationId/owners/:ownerId', createOwnerStatusHandler());
platformRouter.post('/pricing-versions/preview', createPricingPreviewHandler());
platformRouter.get('/pricing-versions/:versionId', createPricingVersionDetailsHandler());
platformRouter.post('/pricing-versions', createPricingVersionDraftHandler());
platformRouter.patch('/pricing-versions/:versionId', updatePricingVersionDraftHandler());
platformRouter.post(
  '/pricing-versions/:versionId/publication-challenge',
  createPricingPublicationChallengeHandler()
);
platformRouter.post('/pricing-versions/:versionId/publish', createPricingPublishHandler());
platformRouter.post('/pricing-versions/:versionId/retire', createPricingRetireHandler());

function createOrganizationSlug(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'organization';
  return `${base}-${crypto.randomBytes(4).toString('hex')}`;
}

function normalizeOptionalPhone(phone?: string): string {
  return phone?.replace(/\D/g, '').slice(-10) || '';
}

async function deliverOwnerInvitation(
  invitation: Awaited<ReturnType<typeof createInvitation>>,
  name: string,
  email: string,
  res: Response
) {
  try {
    const delivery = await deliverInvitation({
      name,
      email,
      role: 'OWNER',
      token: invitation.token,
      organizationName: invitation.organization.name,
    });
    return delivery;
  } catch (err) {
    await revokeInvitation({
      invitationId: invitation.invitation.id,
      organizationId: invitation.organization.id,
      actorUserId: invitation.invitation.createdByUserId!,
      actorName: 'Platform Super Admin',
      actorRole: 'ADMIN',
    });
    logServerError('platform.owner_invitation_delivery_failed', err, {
      res,
      organizationId: invitation.organization.id,
      context: { invitationId: invitation.invitation.id },
    });
    res.status(503).json({ error: 'Invitation delivery is unavailable. Please try again later.' });
    return null;
  }
}

platformRouter.post('/organizations', async (req: AuthRequest, res: Response) => {
  const actor = req.user!;
  try {
    if (!(await checkRateLimit(`platform-invites:${actor.id}`, 20, 15 * 60 * 1000))) {
      return res.status(429).json({ error: 'Too many invitation requests. Please try again later.' });
    }
    const parsed = platformOrganizationInvitationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid organization invitation.' });
    }
    const ownerEmailCheck = await validateEmailForAccountFlow(parsed.data.ownerEmail);
    if (!ownerEmailCheck.ok) {
      return res.status(400).json({ code: ownerEmailCheck.code, error: ownerEmailCheck.error });
    }
    const onboardingIdempotencyKey = req.header('idempotency-key')?.trim() || null;
    if (onboardingIdempotencyKey && (onboardingIdempotencyKey.length < 8 || onboardingIdempotencyKey.length > 128)) {
      return res.status(400).json({ error: 'Idempotency-Key must contain 8–128 characters.' });
    }

    const organizationName = parsed.data.organizationName.trim();
    const subscriptionStartedAt = new Date();
    const isPilot = parsed.data.pilotEntitlement;
    const invitation = await createInvitation({
      organization: {
        name: organizationName,
        slug: createOrganizationSlug(organizationName),
        commercialClassification: isPilot ? 'PILOT' : 'CUSTOMER',
        onboardingIdempotencyKey,
        upiPayeeName: organizationName,
        planTier: 'STARTER',
        accountTier: req.body?.accountTier === 'LISTING_ONLY' ? 'LISTING_ONLY' : 'LISTING_AND_SOFTWARE',
        phone: normalizeOptionalPhone(parsed.data.ownerPhone),
        email: parsed.data.ownerEmail.trim().toLowerCase(),
        address: '',
        lateFeePerDay: 0,
        subscriptionStatus: 'PILOT',
        trialStartedAt: null,
        trialEndsAt: null,
        pilotEntitlement: isPilot,
        subscriptionUpdatedAt: subscriptionStartedAt,
      },
      createdByUserId: actor.id,
      actorName: actor.name,
      actorRole: 'ADMIN',
      name: parsed.data.ownerName,
      email: parsed.data.ownerEmail,
      phone: parsed.data.ownerPhone,
      role: 'OWNER',
    });
    const delivery = await deliverOwnerInvitation(
      invitation,
      parsed.data.ownerName,
      parsed.data.ownerEmail,
      res
    );
    if (!delivery) return;

    return res.status(201).json({
      organization: {
        id: invitation.organization.id,
        name: invitation.organization.name,
        slug: invitation.organization.slug,
        subscriptionStatus: invitation.organization.subscriptionStatus,
        trialEndsAt: invitation.organization.trialEndsAt,
        pilotEntitlement: invitation.organization.pilotEntitlement,
      },
      message: 'Organization created and its owner invitation issued.',
      ...(delivery.invitationUrl ? { invitationUrl: delivery.invitationUrl } : {}),
    });
  } catch (err) {
    if (err instanceof InvitationConflictError) {
      return res.status(err.status).json({ error: err.message });
    }
    logServerError('platform.organization_create_failed', err, {
      req,
      res,
      actorId: actor.id,
      organizationId: actor.organizationId,
    });
    return res.status(500).json({ error: 'Organization could not be created.' });
  }
});

platformRouter.post('/organizations/:organizationId/owner-invitations', async (req: AuthRequest, res: Response) => {
  const actor = req.user!;
  try {
    if (!(await checkRateLimit(`platform-invites:${actor.id}`, 20, 15 * 60 * 1000))) {
      return res.status(429).json({ error: 'Too many invitation requests. Please try again later.' });
    }
    const parsed = platformOwnerInvitationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid owner invitation.' });
    }
    const emailCheck = await validateEmailForAccountFlow(parsed.data.email);
    if (!emailCheck.ok) {
      return res.status(400).json({ code: emailCheck.code, error: emailCheck.error });
    }

    const organizationId = Number(req.params.organizationId);
    if (!Number.isSafeInteger(organizationId) || organizationId < 1) {
      return res.status(404).json({ error: 'Organization not found.' });
    }

    const [organization] = await db
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.id, organizationId))
      .limit(1);
    if (!organization || organization.slug === PLATFORM_ORG_SLUG) {
      return res.status(404).json({ error: 'Organization not found.' });
    }

    const invitation = await createInvitation({
      organizationId: organization.id,
      createdByUserId: actor.id,
      actorName: actor.name,
      actorRole: 'ADMIN',
      name: parsed.data.name,
      email: parsed.data.email,
      phone: parsed.data.phone,
      role: 'OWNER',
    });
    const delivery = await deliverOwnerInvitation(invitation, parsed.data.name, parsed.data.email, res);
    if (!delivery) return;

    return res.status(202).json({
      message: 'If eligible, an owner invitation has been sent.',
      ...(delivery.invitationUrl ? { invitationUrl: delivery.invitationUrl } : {}),
    });
  } catch (err) {
    if (err instanceof InvitationConflictError) {
      return res.status(err.status).json({ error: err.message });
    }
    logServerError('platform.owner_invitation_issue_failed', err, {
      req,
      res,
      actorId: actor.id,
      organizationId: actor.organizationId,
    });
    return res.status(500).json({ error: 'Owner invitation could not be issued.' });
  }
});

platformRouter.post('/invitations/:invitationId/revoke', async (req: AuthRequest, res: Response) => {
  const actor = req.user!;
  const parsedReason = z.object({ reason: z.string().trim().min(3).max(500) }).strict().safeParse(req.body);
  if (!parsedReason.success) return res.status(400).json({ error: 'A revocation reason of at least 3 characters is required.' });
  const invitationId = Number(req.params.invitationId);
  if (!Number.isSafeInteger(invitationId) || invitationId < 1) {
    return res.status(404).json({ error: 'Invitation not found.' });
  }

  try {
    const [invitation] = await db
      .select({ id: schema.invitations.id, organizationId: schema.invitations.organizationId })
      .from(schema.invitations)
      .where(eq(schema.invitations.id, invitationId))
      .limit(1);
    if (!invitation) return res.status(404).json({ error: 'Invitation not found.' });

    const revoked = await revokeInvitation({
      invitationId,
      organizationId: invitation.organizationId,
      actorUserId: actor.id,
      actorName: actor.name,
      actorRole: 'ADMIN',
      reason: parsedReason.data.reason,
    });
    if (!revoked) return res.status(404).json({ error: 'Invitation not found.' });
    return res.status(204).end();
  } catch (err) {
    logServerError('platform.invitation_revoke_failed', err, {
      req,
      res,
      actorId: actor.id,
      organizationId: actor.organizationId,
      context: { invitationId },
    });
    return res.status(500).json({ error: 'Invitation could not be revoked.' });
  }
});

platformRouter.post('/invitations/:invitationId/resend', async (req: AuthRequest, res: Response) => {
  const actor = req.user!;
  if (!(await checkRateLimit(`platform-invites:${actor.id}`, 20, 15 * 60 * 1000))) {
    return res.status(429).json({ error: 'Too many invitation requests. Please try again later.' });
  }
  const invitationId = Number(req.params.invitationId);
  if (!Number.isSafeInteger(invitationId) || invitationId < 1) {
    return res.status(404).json({ error: 'Invitation not found.' });
  }

  try {
    const [existing] = await db
      .select()
      .from(schema.invitations)
      .where(eq(schema.invitations.id, invitationId))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Invitation not found.' });
    if (existing.acceptedAt) {
      return res.status(409).json({ error: 'Accepted invitations cannot be resent.' });
    }
    const role = existing.role as InvitationRole;
    if (role !== 'OWNER' && role !== 'MANAGER' && role !== 'TENANT') {
      return res.status(400).json({ error: 'Unsupported invitation role.' });
    }

    const created = await createInvitation({
      organizationId: existing.organizationId,
      createdByUserId: actor.id,
      actorName: actor.name,
      actorRole: 'ADMIN',
      name: existing.name,
      email: existing.email,
      phone: existing.phone,
      role,
      tenantId: existing.tenantId,
      assignedPropertyIds: existing.assignedPropertyIds,
    });

    try {
      const delivery = await deliverInvitation({
        name: existing.name,
        email: existing.email,
        role,
        token: created.token,
        organizationName: created.organization.name,
      });
      return res.status(202).json({
        message: 'Replacement invitation issued with a fresh 24-hour token.',
        ...(delivery.invitationUrl ? { invitationUrl: delivery.invitationUrl } : {}),
      });
    } catch (deliveryError) {
      await revokeInvitation({
        invitationId: created.invitation.id,
        organizationId: created.organization.id,
        actorUserId: actor.id,
        actorName: actor.name,
        actorRole: 'ADMIN',
        reason: 'Resend email delivery failed',
      });
      logServerError('platform.invitation_resend_delivery_failed', deliveryError, {
        req,
        res,
        actorId: actor.id,
        organizationId: created.organization.id,
        context: { invitationId: created.invitation.id },
      });
      return res.status(503).json({ error: 'Invitation email delivery failed. Please try again.' });
    }
  } catch (err) {
    if (err instanceof InvitationConflictError) {
      return res.status(409).json({ error: err.message });
    }
    logServerError('platform.invitation_resend_failed', err, {
      req,
      res,
      actorId: actor.id,
      organizationId: actor.organizationId,
      context: { invitationId },
    });
    return res.status(500).json({ error: 'Invitation could not be resent.' });
  }
});
