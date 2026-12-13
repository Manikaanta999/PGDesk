import type { NextFunction, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { isFeatureAvailable, isSubscriptionsEnabled, type FeatureKey } from '../lib/entitlements.ts';
import { resolveSubscriptionAccess, type SubscriptionSnapshot } from '../lib/subscriptionPolicy.ts';
import type { AuthRequest } from './auth.ts';
import { logServerError } from '../server/safeLogger.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface OrganizationSubscriptionSnapshot extends SubscriptionSnapshot {
  planTier?: string | null;
}

export interface SubscriptionMiddlewareDeps {
  isEnabled?: () => boolean;
  loadOrganization?: (organizationId: number) => Promise<OrganizationSubscriptionSnapshot | null>;
  now?: () => Date;
}

async function defaultLoadOrganization(organizationId: number): Promise<OrganizationSubscriptionSnapshot | null> {
  const [org] = await db
    .select({
      planTier: schema.organizations.planTier,
      subscriptionStatus: schema.organizations.subscriptionStatus,
      trialStartedAt: schema.organizations.trialStartedAt,
      trialEndsAt: schema.organizations.trialEndsAt,
      pilotEntitlement: schema.organizations.pilotEntitlement,
      graceEndsAt: schema.organizations.graceEndsAt,
    })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, organizationId))
    .limit(1);
  return org ?? null;
}

export function createRequireActiveSubscription(deps: SubscriptionMiddlewareDeps = {}) {
  const isEnabled = deps.isEnabled ?? (() => isSubscriptionsEnabled());
  const loadOrganization = deps.loadOrganization ?? defaultLoadOrganization;
  const getNow = deps.now ?? (() => new Date());

  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    if (SAFE_METHODS.has(req.method.toUpperCase())) {
      return next();
    }

    if (!isEnabled()) {
      return next();
    }

    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (req.user.role === 'ADMIN') {
      return next();
    }

    try {
      const org = await loadOrganization(req.user.organizationId);
      if (!org) {
        return res.status(403).json({ error: 'Organization not found' });
      }

      const access = resolveSubscriptionAccess(org, getNow());
      if (!access.accessAllowed) {
        return res.status(402).json({
          error: 'Active subscription required to perform this action.',
          code: 'SUBSCRIPTION_REQUIRED',
          subscriptionStatus: access.status,
        });
      }

      return next();
    } catch (err) {
      logServerError('subscription.check_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to verify subscription status' });
    }
  };
}

export function createRequirePlanFeature(
  feature: FeatureKey,
  deps: SubscriptionMiddlewareDeps = {}
) {
  const isEnabled = deps.isEnabled ?? (() => isSubscriptionsEnabled());
  const loadOrganization = deps.loadOrganization ?? defaultLoadOrganization;
  const getNow = deps.now ?? (() => new Date());

  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!isEnabled()) {
      return next();
    }

    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (req.user.role === 'ADMIN') {
      return next();
    }

    try {
      const org = await loadOrganization(req.user.organizationId);
      if (!org) {
        return res.status(403).json({ error: 'Organization not found' });
      }

      const access = resolveSubscriptionAccess(org, getNow());
      if (!access.accessAllowed) {
        return res.status(402).json({
          error: 'Active subscription required to use this feature.',
          code: 'SUBSCRIPTION_REQUIRED',
          subscriptionStatus: access.status,
        });
      }

      if (!isFeatureAvailable(feature, org.planTier, true)) {
        return res.status(403).json({
          error: `Your current plan does not include the "${feature}" feature.`,
          code: 'FEATURE_NOT_ENTITLED',
          feature,
        });
      }

      return next();
    } catch (err) {
      logServerError('subscription.feature_entitlement_check_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
        context: { feature },
      });
      return res.status(500).json({ error: 'Failed to verify feature entitlement' });
    }
  };
}

export const requireActiveSubscription = createRequireActiveSubscription();

export function requirePlanFeature(feature: FeatureKey) {
  return createRequirePlanFeature(feature);
}
