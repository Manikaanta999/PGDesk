import { and, desc, eq, gt, inArray, isNull, lte, or } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import type { PlanTier } from '../lib/entitlements.ts';
import {
  addCalendarMonths,
  assertSubscriptionTransition,
  isKnownSubscriptionStatus,
  resolveSubscriptionAccess,
  type SubscriptionStatus,
} from '../lib/subscriptionPolicy.ts';
import { recordAuditTx, type AuditTxExecutor } from './audit.ts';
import { assignedStandardPlatformFeePaise, isEligibleStandardCohortOrganization, STANDARD_COHORT_POLICY_VERSION } from './standardCohortPolicy.ts';
import {
  createDbPlatformSettingsTx,
  getActivePlatformSettingsTx,
  type PlatformSettingsTx,
} from './platformSettings.ts';
import { enqueueSubscriptionWhatsAppAlertSafe } from './subscriptionNotifications.ts';

export type SubscriptionBillingPeriod = 'MONTHLY' | 'QUARTERLY' | 'ANNUAL' | 'CUSTOM';

export interface SubscriptionActor {
  id: number | null;
  organizationId?: number;
  name: string;
  role: string;
}

export type OrganizationSnapshotRow = Pick<
  typeof schema.organizations.$inferSelect,
  | 'id'
  | 'name'
  | 'slug'
  | 'commercialClassification'
  | 'planTier'
  | 'subscriptionStatus'
  | 'trialStartedAt'
  | 'trialEndsAt'
  | 'pilotEntitlement'
  | 'subscriptionUpdatedAt'
  | 'renewalAt'
  | 'graceEndsAt'
  | 'suspendedAt'
>;

export type SubscriptionRow = typeof schema.subscriptions.$inferSelect;
export type SubscriptionEventRow = typeof schema.subscriptionEvents.$inferSelect;

export class SubscriptionLifecycleError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'SubscriptionLifecycleError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

const SYSTEM_ACTOR: SubscriptionActor = {
  id: null,
  name: 'System',
  role: 'SYSTEM',
};

const PLAN_TIER_RANK: Record<PlanTier, number> = {
  FREE: 0,
  STARTER: 1,
  GROWTH: 2,
  ENTERPRISE: 3,
};

function normalizePlanTier(planTier: string | null | undefined): PlanTier {
  const upper = planTier?.trim().toUpperCase();
  if (upper === 'FREE' || upper === 'STARTER' || upper === 'GROWTH' || upper === 'ENTERPRISE') {
    return upper;
  }
  throw new SubscriptionLifecycleError(400, 'INVALID_PLAN_TIER', `Invalid planTier: ${String(planTier)}`);
}

function getBillingPeriodMonths(billingPeriod: SubscriptionBillingPeriod, customMonths = 1): number {
  switch (billingPeriod) {
    case 'MONTHLY':
      return 1;
    case 'QUARTERLY':
      return 3;
    case 'ANNUAL':
      return 12;
    case 'CUSTOM':
      return Math.max(1, Math.floor(customMonths));
  }
}

function assertReason(reason: string | undefined, actionLabel: string): string {
  const trimmed = (reason ?? '').trim();
  if (trimmed.length < 3) {
    throw new SubscriptionLifecycleError(
      400,
      'REASON_REQUIRED',
      `A non-empty reason (at least 3 characters) is required for ${actionLabel}.`
    );
  }
  return trimmed;
}

export interface SubscriptionTx {
  lockOrganization(organizationId: number): Promise<OrganizationSnapshotRow | null>;
  updateOrganization(
    organizationId: number,
    patch: Partial<typeof schema.organizations.$inferInsert>
  ): Promise<OrganizationSnapshotRow>;
  findLatestSubscription(organizationId: number): Promise<SubscriptionRow | null>;
  lockLatestSubscription(organizationId: number): Promise<SubscriptionRow | null>;
  insertSubscription(values: typeof schema.subscriptions.$inferInsert): Promise<SubscriptionRow>;
  updateSubscription(
    subscriptionId: number,
    patch: Partial<typeof schema.subscriptions.$inferInsert>
  ): Promise<SubscriptionRow>;
  findExpiredTrialOrganizations(now: Date): Promise<OrganizationSnapshotRow[]>;
  findExpiredGraceOrganizations(now: Date): Promise<OrganizationSnapshotRow[]>;
  insertSubscriptionEvent(
    values: typeof schema.subscriptionEvents.$inferInsert
  ): Promise<SubscriptionEventRow>;
  allocateStandardCustomerCohort(organizationId: number, assignedAt: Date, assignmentEvent: 'OWNER_ACCOUNT_ACTIVATED' | 'PILOT_CONVERTED_TO_CUSTOMER'): Promise<{ cohortPosition: number; assignedPlatformFeePaise: bigint }>;
  listSubscriptionEvents(organizationId: number, limit?: number): Promise<SubscriptionEventRow[]>;
  settingsTx: Pick<PlatformSettingsTx, 'findActiveSettings'>;
  auditExecutor: AuditTxExecutor;
}

export interface SubscriptionRepository {
  transaction<T>(fn: (tx: SubscriptionTx) => Promise<T>): Promise<T>;
}

export function createDbSubscriptionTx(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0]
): SubscriptionTx {
  const settingsTx = createDbPlatformSettingsTx(tx);
  return {
    async lockOrganization(organizationId) {
      const [row] = await tx
        .select({
          id: schema.organizations.id,
          name: schema.organizations.name,
          slug: schema.organizations.slug,
          commercialClassification: schema.organizations.commercialClassification,
          planTier: schema.organizations.planTier,
          subscriptionStatus: schema.organizations.subscriptionStatus,
          trialStartedAt: schema.organizations.trialStartedAt,
          trialEndsAt: schema.organizations.trialEndsAt,
          pilotEntitlement: schema.organizations.pilotEntitlement,
          subscriptionUpdatedAt: schema.organizations.subscriptionUpdatedAt,
          renewalAt: schema.organizations.renewalAt,
          graceEndsAt: schema.organizations.graceEndsAt,
          suspendedAt: schema.organizations.suspendedAt,
        })
        .from(schema.organizations)
        .where(eq(schema.organizations.id, organizationId))
        .for('update')
        .limit(1);
      return row ?? null;
    },
    async updateOrganization(organizationId, patch) {
      const [updated] = await tx
        .update(schema.organizations)
        .set(patch)
        .where(eq(schema.organizations.id, organizationId))
        .returning({
          id: schema.organizations.id,
          name: schema.organizations.name,
          slug: schema.organizations.slug,
          commercialClassification: schema.organizations.commercialClassification,
          planTier: schema.organizations.planTier,
          subscriptionStatus: schema.organizations.subscriptionStatus,
          trialStartedAt: schema.organizations.trialStartedAt,
          trialEndsAt: schema.organizations.trialEndsAt,
          pilotEntitlement: schema.organizations.pilotEntitlement,
          subscriptionUpdatedAt: schema.organizations.subscriptionUpdatedAt,
          renewalAt: schema.organizations.renewalAt,
          graceEndsAt: schema.organizations.graceEndsAt,
          suspendedAt: schema.organizations.suspendedAt,
        });
      if (!updated) {
        throw new SubscriptionLifecycleError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
      }
      return updated;
    },
    async findLatestSubscription(organizationId) {
      const [row] = await tx
        .select()
        .from(schema.subscriptions)
        .where(eq(schema.subscriptions.organizationId, organizationId))
        .orderBy(desc(schema.subscriptions.id))
        .limit(1);
      return row ?? null;
    },
    async lockLatestSubscription(organizationId) {
      const [row] = await tx
        .select()
        .from(schema.subscriptions)
        .where(eq(schema.subscriptions.organizationId, organizationId))
        .orderBy(desc(schema.subscriptions.id))
        .for('update')
        .limit(1);
      return row ?? null;
    },
    async insertSubscription(values) {
      const [inserted] = await tx
        .insert(schema.subscriptions)
        .values(values)
        .returning();
      if (!inserted) {
        throw new Error('Failed to create subscription ledger record.');
      }
      return inserted;
    },
    async allocateStandardCustomerCohort(organizationId, assignedAt, assignmentEvent) {
      const [existing] = await tx.select({cohortPosition:schema.organizationStandardCohorts.cohortPosition,assignedPlatformFeePaise:schema.organizationStandardCohorts.assignedPlatformFeePaise})
        .from(schema.organizationStandardCohorts).where(eq(schema.organizationStandardCohorts.organizationId, organizationId)).for('update').limit(1);
      if (existing) return existing;
      await tx.insert(schema.standardCustomerCohortCounters).values({cohortKey:'STANDARD',lastPosition:0,updatedAt:assignedAt}).onConflictDoNothing({target:schema.standardCustomerCohortCounters.cohortKey});
      const [counter] = await tx.select().from(schema.standardCustomerCohortCounters).where(eq(schema.standardCustomerCohortCounters.cohortKey,'STANDARD')).for('update').limit(1);
      if (!counter) throw new SubscriptionLifecycleError(503,'COHORT_COUNTER_UNAVAILABLE','Standard customer cohort allocation is unavailable.');
      const position = counter.lastPosition + 1;
      const fee = assignedStandardPlatformFeePaise(position);
      await tx.update(schema.standardCustomerCohortCounters).set({lastPosition:position,updatedAt:assignedAt}).where(eq(schema.standardCustomerCohortCounters.cohortKey,'STANDARD'));
      const [assignment] = await tx.insert(schema.organizationStandardCohorts).values({organizationId,cohortPosition:position,assignedPlatformFeePaise:fee,assignedAt,assignmentEvent,pricingPolicyVersion:STANDARD_COHORT_POLICY_VERSION}).returning({cohortPosition:schema.organizationStandardCohorts.cohortPosition,assignedPlatformFeePaise:schema.organizationStandardCohorts.assignedPlatformFeePaise});
      if (!assignment) throw new Error('Failed to persist Standard customer cohort assignment.');
      return assignment;
    },
    async updateSubscription(subscriptionId, patch) {
      const [updated] = await tx
        .update(schema.subscriptions)
        .set(patch)
        .where(eq(schema.subscriptions.id, subscriptionId))
        .returning();
      if (!updated) {
        throw new SubscriptionLifecycleError(404, 'SUBSCRIPTION_NOT_FOUND', 'Subscription not found.');
      }
      return updated;
    },
    async findExpiredTrialOrganizations(now) {
      return tx
        .select({
          id: schema.organizations.id,
          name: schema.organizations.name,
          slug: schema.organizations.slug,
          commercialClassification: schema.organizations.commercialClassification,
          planTier: schema.organizations.planTier,
          subscriptionStatus: schema.organizations.subscriptionStatus,
          trialStartedAt: schema.organizations.trialStartedAt,
          trialEndsAt: schema.organizations.trialEndsAt,
          pilotEntitlement: schema.organizations.pilotEntitlement,
          subscriptionUpdatedAt: schema.organizations.subscriptionUpdatedAt,
          renewalAt: schema.organizations.renewalAt,
          graceEndsAt: schema.organizations.graceEndsAt,
          suspendedAt: schema.organizations.suspendedAt,
        })
        .from(schema.organizations)
        .where(
          and(
            eq(schema.organizations.subscriptionStatus, 'TRIALING'),
            lte(schema.organizations.trialEndsAt, now)
          )
        )
        .for('update');
    },
    async findExpiredGraceOrganizations(now) {
      return tx
        .select({
          id: schema.organizations.id,
          name: schema.organizations.name,
          slug: schema.organizations.slug,
          commercialClassification: schema.organizations.commercialClassification,
          planTier: schema.organizations.planTier,
          subscriptionStatus: schema.organizations.subscriptionStatus,
          trialStartedAt: schema.organizations.trialStartedAt,
          trialEndsAt: schema.organizations.trialEndsAt,
          pilotEntitlement: schema.organizations.pilotEntitlement,
          subscriptionUpdatedAt: schema.organizations.subscriptionUpdatedAt,
          renewalAt: schema.organizations.renewalAt,
          graceEndsAt: schema.organizations.graceEndsAt,
          suspendedAt: schema.organizations.suspendedAt,
        })
        .from(schema.organizations)
        .where(
          and(
            eq(schema.organizations.subscriptionStatus, 'PAST_DUE'),
            lte(schema.organizations.graceEndsAt, now)
          )
        )
        .for('update');
    },
    async insertSubscriptionEvent(values) {
      const [inserted] = await tx
        .insert(schema.subscriptionEvents)
        .values(values)
        .returning();
      if (!inserted) {
        throw new Error('Failed to insert subscription event.');
      }
      return inserted;
    },
    async listSubscriptionEvents(organizationId, limit = 50) {
      return tx
        .select()
        .from(schema.subscriptionEvents)
        .where(eq(schema.subscriptionEvents.organizationId, organizationId))
        .orderBy(desc(schema.subscriptionEvents.createdAt), desc(schema.subscriptionEvents.id))
        .limit(limit);
    },
    settingsTx,
    auditExecutor: tx,
  };
}

export function createDbSubscriptionRepository(
  database: Pick<typeof db, 'transaction'> = db
): SubscriptionRepository {
  return {
    transaction<T>(fn: (tx: SubscriptionTx) => Promise<T>): Promise<T> {
      return database.transaction(async (tx) => fn(createDbSubscriptionTx(tx)));
    },
  };
}

async function ensureSubscriptionLedgerTx(
  tx: SubscriptionTx,
  org: OrganizationSnapshotRow,
  now: Date
): Promise<SubscriptionRow> {
  const existing = await tx.lockLatestSubscription(org.id);
  if (existing) {
    return existing;
  }
  const status = isKnownSubscriptionStatus(org.subscriptionStatus)
    ? org.subscriptionStatus
    : 'PILOT';
  return tx.insertSubscription({
    organizationId: org.id,
    planTier: org.planTier,
    status,
    billingPeriod: 'MONTHLY',
    trialStartedAt: org.trialStartedAt,
    trialEndsAt: org.trialEndsAt,
    renewalAt: org.renewalAt,
    graceEndsAt: org.graceEndsAt,
    suspendedAt: org.suspendedAt,
    isFirstSubscription: status === 'PILOT' || status === 'TRIALING',
    createdAt: now,
    updatedAt: now,
  });
}

function getOrgStatus(org: OrganizationSnapshotRow): SubscriptionStatus {
  return isKnownSubscriptionStatus(org.subscriptionStatus)
    ? org.subscriptionStatus
    : 'EXPIRED';
}

export async function startTrialForOrganizationTx(
  tx: SubscriptionTx,
  params: {
    organizationId: number;
    activationEvent: 'OWNER_ACCOUNT_ACTIVATED';
    trialDurationDays?: number;
    planTier?: PlanTier;
    billingPeriod?: SubscriptionBillingPeriod;
    actor?: SubscriptionActor;
    reason?: string;
    now?: Date;
    requestId?: string;
  }
): Promise<{ organization: OrganizationSnapshotRow; subscription: SubscriptionRow }> {
  const now = params.now ?? new Date();
  const actor = params.actor ?? SYSTEM_ACTOR;
  const org = await tx.lockOrganization(params.organizationId);
  if (!org) {
    throw new SubscriptionLifecycleError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
  }

  const fromStatus = getOrgStatus(org);
  if (!isEligibleStandardCohortOrganization(org)) {
    throw new SubscriptionLifecycleError(
      409,
      org.trialStartedAt ? 'TRIAL_ALREADY_STARTED' : 'COHORT_NOT_ELIGIBLE',
      org.trialStartedAt
        ? 'Organization trial has already been started.'
        : 'Only explicitly classified, non-pilot customer organizations can start a commercial trial.'
    );
  }
  assertSubscriptionTransition(fromStatus, 'TRIALING');
  const cohortAssignment = await tx.allocateStandardCustomerCohort(org.id, now, 'OWNER_ACCOUNT_ACTIVATED');

  const settings = await getActivePlatformSettingsTx(tx.settingsTx, now);
  const trialDurationDays = params.trialDurationDays ?? settings.trialDurationDays;
  if (!Number.isInteger(trialDurationDays) || trialDurationDays <= 0) {
    throw new SubscriptionLifecycleError(
      400,
      'INVALID_TRIAL_DURATION',
      'trialDurationDays must be a positive integer.'
    );
  }

  const trialStartedAt = now;
  const trialEndsAt = new Date(now.getTime() + trialDurationDays * 86_400_000);
  const planTier = params.planTier ? normalizePlanTier(params.planTier) : (org.planTier as PlanTier);
  const billingPeriod: SubscriptionBillingPeriod = params.billingPeriod ?? 'MONTHLY';

  const existingSub = await tx.lockLatestSubscription(org.id);
  const subscription = existingSub
    ? await tx.updateSubscription(existingSub.id, {
        planTier,
        status: 'TRIALING',
        billingPeriod,
        activationEvent: params.activationEvent,
        activatedAt: now,
        trialStartedAt,
        trialEndsAt,
        graceEndsAt: null,
        suspendedAt: null,
        suspensionReason: null,
        expiredAt: null,
        cancelledAt: null,
        cancellationReason: null,
        updatedAt: now,
      })
    : await tx.insertSubscription({
        organizationId: org.id,
        planTier,
        status: 'TRIALING',
        billingPeriod,
        activationEvent: params.activationEvent,
        activatedAt: now,
        trialStartedAt,
        trialEndsAt,
        isFirstSubscription: true,
        createdByUserId: actor.id,
        createdAt: now,
        updatedAt: now,
      });

  const organization = await tx.updateOrganization(org.id, {
    planTier,
    subscriptionStatus: 'TRIALING',
    trialStartedAt,
    trialEndsAt,
    pilotEntitlement: false,
    graceEndsAt: null,
    suspendedAt: null,
    subscriptionUpdatedAt: now,
    updatedAt: now,
  });

  const reason = params.reason?.trim() || `Trial started (${params.activationEvent}).`;
  await tx.insertSubscriptionEvent({
    subscriptionId: subscription.id,
    organizationId: org.id,
    eventType: 'TRIAL_STARTED',
    fromStatus,
    toStatus: 'TRIALING',
    actorUserId: actor.id,
    reason,
    metadataJson: {
      activationEvent: params.activationEvent,
      trialDurationDays,
      trialStartedAt: trialStartedAt.toISOString(),
      trialEndsAt: trialEndsAt.toISOString(),
      cohortPosition: cohortAssignment.cohortPosition,
      assignedPlatformFeePaise: cohortAssignment.assignedPlatformFeePaise.toString(),
      pricingPolicyVersion: STANDARD_COHORT_POLICY_VERSION,
    },
  });

  await recordAuditTx(tx.auditExecutor, {
    organizationId: org.id,
    actorUserId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'SUBSCRIPTION_TRIAL_STARTED',
    entityType: 'SUBSCRIPTION',
    entityId: subscription.id,
    metadata: {
      fromStatus,
      toStatus: 'TRIALING',
      activationEvent: params.activationEvent,
      trialDurationDays,
      trialStartedAt: trialStartedAt.toISOString(),
      trialEndsAt: trialEndsAt.toISOString(),
      requestId: params.requestId ?? null,
    },
  });

  return { organization, subscription };
}

export async function startTrialForOrganization(
  params: Parameters<typeof startTrialForOrganizationTx>[1],
  repository: SubscriptionRepository = createDbSubscriptionRepository()
) {
  return repository.transaction((tx) => startTrialForOrganizationTx(tx, params));
}

export async function activateOwnerTrialIfEligibleTx(
  tx: SubscriptionTx,
  params: {
    organizationId: number;
    actorUserId: number;
    actorName: string;
    now?: Date;
    requestId?: string;
  }
): Promise<{ activatedTrial: boolean; organization: OrganizationSnapshotRow }> {
  const now = params.now ?? new Date();
  const org = await tx.lockOrganization(params.organizationId);
  if (!org) {
    throw new SubscriptionLifecycleError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
  }

  const actor: SubscriptionActor = {
    id: params.actorUserId,
    organizationId: org.id,
    name: params.actorName,
    role: 'OWNER',
  };

  if (org.subscriptionStatus === 'PILOT' && !org.pilotEntitlement && !org.trialStartedAt) {
    const started = await startTrialForOrganizationTx(tx, {
      organizationId: org.id,
      activationEvent: 'OWNER_ACCOUNT_ACTIVATED',
      trialDurationDays: 30,
      actor,
      reason: 'Owner accepted invitation and activated organization account.',
      now,
      requestId: params.requestId,
    });
    return { activatedTrial: true, organization: started.organization };
  }

  const sub = await ensureSubscriptionLedgerTx(tx, org, now);
  if (!sub.activatedAt) {
    await tx.updateSubscription(sub.id, {
      activationEvent: 'OWNER_ACCOUNT_ACTIVATED',
      activatedAt: now,
      updatedAt: now,
    });
    await tx.insertSubscriptionEvent({
      subscriptionId: sub.id,
      organizationId: org.id,
      eventType: 'OWNER_ACCOUNT_ACTIVATED',
      fromStatus: org.subscriptionStatus,
      toStatus: org.subscriptionStatus,
      actorUserId: params.actorUserId,
      reason: 'Owner activated account via invitation.',
      metadataJson: { pilotEntitlement: org.pilotEntitlement },
    });
  }
  return { activatedTrial: false, organization: org };
}

export async function extendTrial(
  params: {
    organizationId: number;
    additionalDays?: number;
    newTrialEndsAt?: Date;
    reason: string;
    actor: SubscriptionActor;
    now?: Date;
    requestId?: string;
  },
  repository: SubscriptionRepository = createDbSubscriptionRepository()
): Promise<{ organization: OrganizationSnapshotRow; subscription: SubscriptionRow }> {
  const reason = assertReason(params.reason, 'trial extension');
  const now = params.now ?? new Date();

  return repository.transaction(async (tx) => {
    const org = await tx.lockOrganization(params.organizationId);
    if (!org) {
      throw new SubscriptionLifecycleError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
    }

    const fromStatus = getOrgStatus(org);
    if (fromStatus !== 'TRIALING') {
      assertSubscriptionTransition(fromStatus, 'TRIALING');
    }

    const existingSub = await ensureSubscriptionLedgerTx(tx, org, now);
    const trialStartedAt = org.trialStartedAt ?? existingSub.trialStartedAt ?? now;
    const baseEnd =
      org.trialEndsAt && org.trialEndsAt.getTime() > now.getTime()
        ? org.trialEndsAt
        : now;

    let nextTrialEndsAt: Date;
    if (params.newTrialEndsAt) {
      nextTrialEndsAt = params.newTrialEndsAt;
    } else if (
      params.additionalDays !== undefined &&
      Number.isInteger(params.additionalDays) &&
      params.additionalDays > 0
    ) {
      nextTrialEndsAt = new Date(baseEnd.getTime() + params.additionalDays * 86_400_000);
    } else {
      throw new SubscriptionLifecycleError(
        400,
        'INVALID_TRIAL_EXTENSION',
        'Provide a positive additionalDays or a future newTrialEndsAt.'
      );
    }

    if (
      nextTrialEndsAt.getTime() <= trialStartedAt.getTime() ||
      (org.trialEndsAt && nextTrialEndsAt.getTime() <= org.trialEndsAt.getTime())
    ) {
      throw new SubscriptionLifecycleError(
        400,
        'INVALID_TRIAL_EXTENSION',
        'Extended trial end date must be after the current trial window.'
      );
    }

    const subscription = await tx.updateSubscription(existingSub.id, {
      status: 'TRIALING',
      trialStartedAt,
      trialEndsAt: nextTrialEndsAt,
      expiredAt: null,
      updatedAt: now,
    });
    const organization = await tx.updateOrganization(org.id, {
      subscriptionStatus: 'TRIALING',
      trialStartedAt,
      trialEndsAt: nextTrialEndsAt,
      pilotEntitlement: false,
      subscriptionUpdatedAt: now,
      updatedAt: now,
    });

    await tx.insertSubscriptionEvent({
      subscriptionId: subscription.id,
      organizationId: org.id,
      eventType: 'TRIAL_EXTENDED',
      fromStatus,
      toStatus: 'TRIALING',
      actorUserId: params.actor.id,
      reason,
      metadataJson: {
        previousTrialEndsAt: org.trialEndsAt?.toISOString() ?? null,
        newTrialEndsAt: nextTrialEndsAt.toISOString(),
        additionalDays: params.additionalDays ?? null,
      },
    });

    await recordAuditTx(tx.auditExecutor, {
      organizationId: org.id,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: 'SUBSCRIPTION_TRIAL_EXTENDED',
      entityType: 'SUBSCRIPTION',
      entityId: subscription.id,
      metadata: {
        fromStatus,
        toStatus: 'TRIALING',
        previousTrialEndsAt: org.trialEndsAt?.toISOString() ?? null,
        newTrialEndsAt: nextTrialEndsAt.toISOString(),
        reason,
        requestId: params.requestId ?? null,
      },
    });

    return { organization, subscription };
  });
}

export async function expireOrganizationTrials(
  now: Date = new Date(),
  deps?: { repository?: SubscriptionRepository; actor?: SubscriptionActor; requestId?: string }
): Promise<number> {
  const repository = deps?.repository ?? createDbSubscriptionRepository();
  const actor = deps?.actor ?? SYSTEM_ACTOR;

  return repository.transaction(async (tx) => {
    const expiredOrgs = await tx.findExpiredTrialOrganizations(now);
    let count = 0;

    for (const org of expiredOrgs) {
      const fromStatus = getOrgStatus(org);
      if (fromStatus !== 'TRIALING') continue;
      assertSubscriptionTransition(fromStatus, 'EXPIRED');

      const sub = await ensureSubscriptionLedgerTx(tx, org, now);
      await tx.updateSubscription(sub.id, {
        status: 'EXPIRED',
        expiredAt: now,
        updatedAt: now,
      });
      await tx.updateOrganization(org.id, {
        subscriptionStatus: 'EXPIRED',
        pilotEntitlement: false,
        subscriptionUpdatedAt: now,
        updatedAt: now,
      });

      await tx.insertSubscriptionEvent({
        subscriptionId: sub.id,
        organizationId: org.id,
        eventType: 'TRIAL_EXPIRED',
        fromStatus,
        toStatus: 'EXPIRED',
        actorUserId: actor.id,
        reason: 'Trial period ended without paid conversion.',
        metadataJson: {
          trialEndsAt: org.trialEndsAt?.toISOString() ?? null,
        },
      });

      await recordAuditTx(tx.auditExecutor, {
        organizationId: org.id,
        actorUserId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'SUBSCRIPTION_TRIAL_EXPIRED',
        entityType: 'SUBSCRIPTION',
        entityId: sub.id,
        metadata: {
          fromStatus,
          toStatus: 'EXPIRED',
          trialEndsAt: org.trialEndsAt?.toISOString() ?? null,
          requestId: deps?.requestId ?? null,
        },
      });
      count += 1;
    }

    return count;
  }).then(async (expiredCount) => {
    if (!deps?.repository && expiredCount > 0) {
      const recentlyExpired = await db
        .select({
          id: schema.organizations.id,
          name: schema.organizations.name,
        })
        .from(schema.organizations)
        .where(eq(schema.organizations.subscriptionStatus, 'EXPIRED'));
      const dayStamp = now.toISOString().slice(0, 10);
      for (const orgRow of recentlyExpired) {
        await enqueueSubscriptionWhatsAppAlertSafe({
          organizationId: orgRow.id,
          organizationName: orgRow.name,
          eventKind: 'EXPIRED',
          idempotencyKey: `sub-expired:${orgRow.id}:${dayStamp}:wa`,
          expiredAt: dayStamp,
          now,
        });
      }
    }
    return expiredCount;
  });
}

export async function convertTrialToPaidTx(
  tx: SubscriptionTx,
  params: {
    organizationId: number;
    planTier?: PlanTier;
    billingPeriod?: SubscriptionBillingPeriod;
    customBillingMonths?: number;
    pricingRuleId?: string | null;
    pricingVersionId?: string | null;
    priceLockUntil?: Date | null;
    actor?: SubscriptionActor;
    reason?: string;
    now?: Date;
    requestId?: string;
  }
): Promise<{ organization: OrganizationSnapshotRow; subscription: SubscriptionRow }> {
  const now = params.now ?? new Date();
  const actor = params.actor ?? SYSTEM_ACTOR;
  const org = await tx.lockOrganization(params.organizationId);
  if (!org) {
    throw new SubscriptionLifecycleError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
  }

  const fromStatus = getOrgStatus(org);
  assertSubscriptionTransition(fromStatus, 'ACTIVE');

  const existingSub = await ensureSubscriptionLedgerTx(tx, org, now);
  const planTier = params.planTier
    ? normalizePlanTier(params.planTier)
    : (org.planTier as PlanTier);
  const billingPeriod: SubscriptionBillingPeriod =
    params.billingPeriod ?? (existingSub.billingPeriod as SubscriptionBillingPeriod) ?? 'MONTHLY';
  const months = getBillingPeriodMonths(billingPeriod, params.customBillingMonths);
  const currentPeriodStart = now;
  const currentPeriodEnd = addCalendarMonths(currentPeriodStart, months);

  const subscription = await tx.updateSubscription(existingSub.id, {
    planTier,
    status: 'ACTIVE',
    billingPeriod,
    pricingRuleId:
      params.pricingRuleId !== undefined ? params.pricingRuleId : existingSub.pricingRuleId,
    pricingVersionId:
      params.pricingVersionId !== undefined
        ? params.pricingVersionId
        : existingSub.pricingVersionId,
    priceLockUntil:
      params.priceLockUntil !== undefined ? params.priceLockUntil : existingSub.priceLockUntil,
    activatedAt: existingSub.activatedAt ?? now,
    activationEvent: existingSub.activationEvent ?? 'TRIAL_CONVERTED_TO_PAID',
    currentPeriodStart,
    currentPeriodEnd,
    renewalAt: currentPeriodEnd,
    graceEndsAt: null,
    suspendedAt: null,
    suspensionReason: null,
    expiredAt: null,
    cancelledAt: null,
    cancellationReason: null,
    autoRenew: true,
    updatedAt: now,
  });

  const organization = await tx.updateOrganization(org.id, {
    planTier,
    subscriptionStatus: 'ACTIVE',
    pilotEntitlement: false,
    renewalAt: currentPeriodEnd,
    graceEndsAt: null,
    suspendedAt: null,
    subscriptionUpdatedAt: now,
    updatedAt: now,
  });

  const eventType = fromStatus === 'TRIALING' ? 'TRIAL_CONVERTED' : 'SUBSCRIPTION_ACTIVATED';
  const reason = params.reason?.trim() || 'Converted to active paid subscription.';

  await tx.insertSubscriptionEvent({
    subscriptionId: subscription.id,
    organizationId: org.id,
    eventType,
    fromStatus,
    toStatus: 'ACTIVE',
    actorUserId: actor.id,
    reason,
    metadataJson: {
      planTier,
      billingPeriod,
      currentPeriodStart: currentPeriodStart.toISOString(),
      currentPeriodEnd: currentPeriodEnd.toISOString(),
    },
  });

  await recordAuditTx(tx.auditExecutor, {
    organizationId: org.id,
    actorUserId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'SUBSCRIPTION_ACTIVATED',
    entityType: 'SUBSCRIPTION',
    entityId: subscription.id,
    metadata: {
      fromStatus,
      toStatus: 'ACTIVE',
      planTier,
      billingPeriod,
      renewalAt: currentPeriodEnd.toISOString(),
      reason,
      requestId: params.requestId ?? null,
    },
  });

  return { organization, subscription };
}

export async function convertTrialToPaid(
  params: Parameters<typeof convertTrialToPaidTx>[1],
  repository: SubscriptionRepository = createDbSubscriptionRepository()
) {
  return repository.transaction((tx) => convertTrialToPaidTx(tx, params));
}

export async function changeSubscriptionPlan(
  params: {
    organizationId: number;
    newPlanTier: PlanTier;
    billingPeriod?: SubscriptionBillingPeriod;
    pricingRuleId?: string | null;
    reason: string;
    actor: SubscriptionActor;
    now?: Date;
    requestId?: string;
    convertPilotToCustomer?: boolean;
  },
  repository: SubscriptionRepository = createDbSubscriptionRepository()
): Promise<{
  organization: OrganizationSnapshotRow;
  subscription: SubscriptionRow;
  changeDirection: 'UPGRADE' | 'DOWNGRADE' | 'SAME_TIER';
}> {
  const reason = assertReason(params.reason, 'plan change');
  const nextPlan = normalizePlanTier(params.newPlanTier);
  const now = params.now ?? new Date();

  return repository.transaction(async (tx) => {
    const org = await tx.lockOrganization(params.organizationId);
    if (!org) {
      throw new SubscriptionLifecycleError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
    }

    const currentStatus = getOrgStatus(org);
    if (currentStatus === 'CANCELLED' || currentStatus === 'EXPIRED' || currentStatus === 'SUSPENDED') {
      throw new SubscriptionLifecycleError(
        409,
        'SUBSCRIPTION_NOT_ELIGIBLE_FOR_PLAN_CHANGE',
        `Cannot change plan while subscription is ${currentStatus}. Reactivate first.`
      );
    }

    const existingSub = await ensureSubscriptionLedgerTx(tx, org, now);
    const previousPlan = (org.planTier as PlanTier) || 'STARTER';
    const changeDirection =
      PLAN_TIER_RANK[nextPlan] > PLAN_TIER_RANK[previousPlan]
        ? 'UPGRADE'
        : PLAN_TIER_RANK[nextPlan] < PLAN_TIER_RANK[previousPlan]
          ? 'DOWNGRADE'
          : 'SAME_TIER';

    const subscription = await tx.updateSubscription(existingSub.id, {
      planTier: nextPlan,
      ...(params.billingPeriod ? { billingPeriod: params.billingPeriod } : {}),
      ...(params.pricingRuleId !== undefined ? { pricingRuleId: params.pricingRuleId } : {}),
      updatedAt: now,
    });
    const organization = await tx.updateOrganization(org.id, {
      planTier: nextPlan,
      subscriptionUpdatedAt: now,
      updatedAt: now,
    });

    const eventType =
      changeDirection === 'UPGRADE'
        ? 'PLAN_UPGRADED'
        : changeDirection === 'DOWNGRADE'
          ? 'PLAN_DOWNGRADED'
          : 'PLAN_UPDATED';

    await tx.insertSubscriptionEvent({
      subscriptionId: subscription.id,
      organizationId: org.id,
      eventType,
      fromStatus: currentStatus,
      toStatus: currentStatus,
      actorUserId: params.actor.id,
      reason,
      metadataJson: {
        previousPlanTier: previousPlan,
        newPlanTier: nextPlan,
        changeDirection,
        billingPeriod: subscription.billingPeriod,
      },
    });

    await recordAuditTx(tx.auditExecutor, {
      organizationId: org.id,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: 'SUBSCRIPTION_PLAN_CHANGED',
      entityType: 'SUBSCRIPTION',
      entityId: subscription.id,
      metadata: {
        previousPlanTier: previousPlan,
        newPlanTier: nextPlan,
        changeDirection,
        reason,
        requestId: params.requestId ?? null,
      },
    });

    return { organization, subscription, changeDirection };
  });
}

export async function renewSubscriptionTx(
  tx: SubscriptionTx,
  params: {
    organizationId: number;
    billingPeriod?: SubscriptionBillingPeriod;
    customBillingMonths?: number;
    pricingRuleId?: string | null;
    actor?: SubscriptionActor;
    reason?: string;
    now?: Date;
    requestId?: string;
  }
): Promise<{ organization: OrganizationSnapshotRow; subscription: SubscriptionRow }> {
  const now = params.now ?? new Date();
  const actor = params.actor ?? SYSTEM_ACTOR;
  const org = await tx.lockOrganization(params.organizationId);
  if (!org) {
    throw new SubscriptionLifecycleError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
  }

  const fromStatus = getOrgStatus(org);
  assertSubscriptionTransition(fromStatus, 'ACTIVE');

  const existingSub = await ensureSubscriptionLedgerTx(tx, org, now);
  const billingPeriod: SubscriptionBillingPeriod =
    params.billingPeriod ?? (existingSub.billingPeriod as SubscriptionBillingPeriod) ?? 'MONTHLY';
  const months = getBillingPeriodMonths(billingPeriod, params.customBillingMonths);

  const periodStart =
    existingSub.currentPeriodEnd && existingSub.currentPeriodEnd.getTime() > now.getTime()
      ? existingSub.currentPeriodEnd
      : now;
  const periodEnd = addCalendarMonths(periodStart, months);

  const subscription = await tx.updateSubscription(existingSub.id, {
    status: 'ACTIVE',
    billingPeriod,
    pricingRuleId:
      params.pricingRuleId !== undefined ? params.pricingRuleId : existingSub.pricingRuleId,
    currentPeriodStart: periodStart,
    currentPeriodEnd: periodEnd,
    renewalAt: periodEnd,
    graceEndsAt: null,
    suspendedAt: null,
    suspensionReason: null,
    expiredAt: null,
    isFirstSubscription: false,
    updatedAt: now,
  });

  const organization = await tx.updateOrganization(org.id, {
    subscriptionStatus: 'ACTIVE',
    pilotEntitlement: false,
    renewalAt: periodEnd,
    graceEndsAt: null,
    suspendedAt: null,
    subscriptionUpdatedAt: now,
    updatedAt: now,
  });

  const reason = params.reason?.trim() || 'Subscription renewed for next billing period.';
  await tx.insertSubscriptionEvent({
    subscriptionId: subscription.id,
    organizationId: org.id,
    eventType: 'SUBSCRIPTION_RENEWED',
    fromStatus,
    toStatus: 'ACTIVE',
    actorUserId: actor.id,
    reason,
    metadataJson: {
      billingPeriod,
      periodStart: periodStart.toISOString(),
      periodEnd: periodEnd.toISOString(),
    },
  });

  await recordAuditTx(tx.auditExecutor, {
    organizationId: org.id,
    actorUserId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'SUBSCRIPTION_RENEWED',
    entityType: 'SUBSCRIPTION',
    entityId: subscription.id,
    metadata: {
      fromStatus,
      toStatus: 'ACTIVE',
      billingPeriod,
      renewalAt: periodEnd.toISOString(),
      reason,
      requestId: params.requestId ?? null,
    },
  });

  return { organization, subscription };
}

export async function renewSubscription(
  params: Parameters<typeof renewSubscriptionTx>[1],
  repository?: SubscriptionRepository
) {
  const repo = repository ?? createDbSubscriptionRepository();
  const result = await repo.transaction((tx) => renewSubscriptionTx(tx, params));
  if (!repository) {
    await enqueueSubscriptionWhatsAppAlertSafe({
      organizationId: result.organization.id,
      organizationName: result.organization.name,
      eventKind: 'RENEWAL_CONFIRMATION',
      idempotencyKey: `sub-renewed:${result.subscription.id}:${result.subscription.renewalAt?.toISOString().slice(0, 10) ?? 'now'}:wa`,
      billingPeriod: result.subscription.billingPeriod,
      expiresAt: result.subscription.renewalAt?.toISOString().slice(0, 10) ?? undefined,
      paidDate: new Date().toISOString().slice(0, 10),
    });
  }
  return result;
}

export async function markSubscriptionPastDueTx(
  tx: SubscriptionTx,
  params: {
    organizationId: number;
    gracePeriodDays?: number;
    reason: string;
    actor?: SubscriptionActor;
    now?: Date;
    requestId?: string;
  }
): Promise<{ organization: OrganizationSnapshotRow; subscription: SubscriptionRow }> {
  const reason = assertReason(params.reason, 'marking past due');
  const now = params.now ?? new Date();
  const actor = params.actor ?? SYSTEM_ACTOR;

  const org = await tx.lockOrganization(params.organizationId);
  if (!org) {
    throw new SubscriptionLifecycleError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
  }

  const fromStatus = getOrgStatus(org);
  assertSubscriptionTransition(fromStatus, 'PAST_DUE');

  const existingSub = await ensureSubscriptionLedgerTx(tx, org, now);
  const settings = await getActivePlatformSettingsTx(tx.settingsTx, now);
  const graceDays = params.gracePeriodDays ?? settings.gracePeriodDays;
  if (!Number.isInteger(graceDays) || graceDays < 0) {
    throw new SubscriptionLifecycleError(
      400,
      'INVALID_GRACE_PERIOD',
      'gracePeriodDays must be a non-negative integer.'
    );
  }
  const graceEndsAt = new Date(now.getTime() + graceDays * 86_400_000);

  const subscription = await tx.updateSubscription(existingSub.id, {
    status: 'PAST_DUE',
    graceEndsAt,
    updatedAt: now,
  });
  const organization = await tx.updateOrganization(org.id, {
    subscriptionStatus: 'PAST_DUE',
    pilotEntitlement: false,
    graceEndsAt,
    subscriptionUpdatedAt: now,
    updatedAt: now,
  });

  await tx.insertSubscriptionEvent({
    subscriptionId: subscription.id,
    organizationId: org.id,
    eventType: 'SUBSCRIPTION_PAST_DUE',
    fromStatus,
    toStatus: 'PAST_DUE',
    actorUserId: actor.id,
    reason,
    metadataJson: {
      gracePeriodDays: graceDays,
      graceEndsAt: graceEndsAt.toISOString(),
    },
  });

  await recordAuditTx(tx.auditExecutor, {
    organizationId: org.id,
    actorUserId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'SUBSCRIPTION_MARKED_PAST_DUE',
    entityType: 'SUBSCRIPTION',
    entityId: subscription.id,
    metadata: {
      fromStatus,
      toStatus: 'PAST_DUE',
      gracePeriodDays: graceDays,
      graceEndsAt: graceEndsAt.toISOString(),
      reason,
      requestId: params.requestId ?? null,
    },
  });

  return { organization, subscription };
}

export async function markSubscriptionPastDue(
  params: Parameters<typeof markSubscriptionPastDueTx>[1],
  repository: SubscriptionRepository = createDbSubscriptionRepository()
) {
  return repository.transaction((tx) => markSubscriptionPastDueTx(tx, params));
}

export async function suspendSubscriptionTx(
  tx: SubscriptionTx,
  params: {
    organizationId: number;
    reason: string;
    actor: SubscriptionActor;
    now?: Date;
    requestId?: string;
  }
): Promise<{ organization: OrganizationSnapshotRow; subscription: SubscriptionRow }> {
  const reason = assertReason(params.reason, 'subscription suspension');
  const now = params.now ?? new Date();

  const org = await tx.lockOrganization(params.organizationId);
  if (!org) {
    throw new SubscriptionLifecycleError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
  }

  const fromStatus = getOrgStatus(org);
  assertSubscriptionTransition(fromStatus, 'SUSPENDED');

  const existingSub = await ensureSubscriptionLedgerTx(tx, org, now);
  const subscription = await tx.updateSubscription(existingSub.id, {
    status: 'SUSPENDED',
    suspendedAt: now,
    suspensionReason: reason,
    updatedAt: now,
  });
  const organization = await tx.updateOrganization(org.id, {
    subscriptionStatus: 'SUSPENDED',
    pilotEntitlement: false,
    suspendedAt: now,
    subscriptionUpdatedAt: now,
    updatedAt: now,
  });

  await tx.insertSubscriptionEvent({
    subscriptionId: subscription.id,
    organizationId: org.id,
    eventType: 'SUBSCRIPTION_SUSPENDED',
    fromStatus,
    toStatus: 'SUSPENDED',
    actorUserId: params.actor.id,
    reason,
    metadataJson: { suspendedAt: now.toISOString() },
  });

  await recordAuditTx(tx.auditExecutor, {
    organizationId: org.id,
    actorUserId: params.actor.id,
    actorName: params.actor.name,
    actorRole: params.actor.role,
    action: 'SUBSCRIPTION_SUSPENDED',
    entityType: 'SUBSCRIPTION',
    entityId: subscription.id,
    metadata: {
      fromStatus,
      toStatus: 'SUSPENDED',
      reason,
      requestId: params.requestId ?? null,
    },
  });

  return { organization, subscription };
}

export async function suspendSubscription(
  params: Parameters<typeof suspendSubscriptionTx>[1],
  repository: SubscriptionRepository = createDbSubscriptionRepository()
) {
  return repository.transaction((tx) => suspendSubscriptionTx(tx, params));
}

export async function reactivateSubscription(
  params: {
    organizationId: number;
    targetStatus?: 'ACTIVE' | 'TRIALING';
    billingPeriod?: SubscriptionBillingPeriod;
    reason: string;
    actor: SubscriptionActor;
    now?: Date;
    requestId?: string;
  },
  repository: SubscriptionRepository = createDbSubscriptionRepository()
): Promise<{ organization: OrganizationSnapshotRow; subscription: SubscriptionRow }> {
  const reason = assertReason(params.reason, 'subscription reactivation');
  const now = params.now ?? new Date();
  const targetStatus = params.targetStatus ?? 'ACTIVE';

  return repository.transaction(async (tx) => {
    const org = await tx.lockOrganization(params.organizationId);
    if (!org) {
      throw new SubscriptionLifecycleError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
    }

    const fromStatus = getOrgStatus(org);
    assertSubscriptionTransition(fromStatus, targetStatus);

    const existingSub = await ensureSubscriptionLedgerTx(tx, org, now);
    if (targetStatus === 'TRIALING') {
      const settings = await getActivePlatformSettingsTx(tx.settingsTx, now);
      const trialStartedAt = org.trialStartedAt ?? now;
      const trialEndsAt =
        org.trialEndsAt && org.trialEndsAt.getTime() > now.getTime()
          ? org.trialEndsAt
          : new Date(now.getTime() + settings.trialDurationDays * 86_400_000);

      const subscription = await tx.updateSubscription(existingSub.id, {
        status: 'TRIALING',
        trialStartedAt,
        trialEndsAt,
        suspendedAt: null,
        suspensionReason: null,
        cancelledAt: null,
        cancellationReason: null,
        expiredAt: null,
        graceEndsAt: null,
        updatedAt: now,
      });
      const organization = await tx.updateOrganization(org.id, {
        subscriptionStatus: 'TRIALING',
        trialStartedAt,
        trialEndsAt,
        pilotEntitlement: false,
        suspendedAt: null,
        graceEndsAt: null,
        subscriptionUpdatedAt: now,
        updatedAt: now,
      });

      await tx.insertSubscriptionEvent({
        subscriptionId: subscription.id,
        organizationId: org.id,
        eventType: 'SUBSCRIPTION_REACTIVATED',
        fromStatus,
        toStatus: 'TRIALING',
        actorUserId: params.actor.id,
        reason,
        metadataJson: { trialEndsAt: trialEndsAt.toISOString() },
      });
      await recordAuditTx(tx.auditExecutor, {
        organizationId: org.id,
        actorUserId: params.actor.id,
        actorName: params.actor.name,
        actorRole: params.actor.role,
        action: 'SUBSCRIPTION_REACTIVATED',
        entityType: 'SUBSCRIPTION',
        entityId: subscription.id,
        metadata: {
          fromStatus,
          toStatus: 'TRIALING',
          reason,
          requestId: params.requestId ?? null,
        },
      });
      return { organization, subscription };
    }

    const billingPeriod: SubscriptionBillingPeriod =
      params.billingPeriod ?? (existingSub.billingPeriod as SubscriptionBillingPeriod) ?? 'MONTHLY';
    const months = getBillingPeriodMonths(billingPeriod);
    const periodEnd = addCalendarMonths(now, months);

    const subscription = await tx.updateSubscription(existingSub.id, {
      status: 'ACTIVE',
      billingPeriod,
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd,
      renewalAt: periodEnd,
      suspendedAt: null,
      suspensionReason: null,
      cancelledAt: null,
      cancellationReason: null,
      expiredAt: null,
      graceEndsAt: null,
      autoRenew: true,
      updatedAt: now,
    });
    const organization = await tx.updateOrganization(org.id, {
      subscriptionStatus: 'ACTIVE',
      pilotEntitlement: false,
      renewalAt: periodEnd,
      suspendedAt: null,
      graceEndsAt: null,
      subscriptionUpdatedAt: now,
      updatedAt: now,
    });

    await tx.insertSubscriptionEvent({
      subscriptionId: subscription.id,
      organizationId: org.id,
      eventType: 'SUBSCRIPTION_REACTIVATED',
      fromStatus,
      toStatus: 'ACTIVE',
      actorUserId: params.actor.id,
      reason,
      metadataJson: { billingPeriod, renewalAt: periodEnd.toISOString() },
    });
    await recordAuditTx(tx.auditExecutor, {
      organizationId: org.id,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: 'SUBSCRIPTION_REACTIVATED',
      entityType: 'SUBSCRIPTION',
      entityId: subscription.id,
      metadata: {
        fromStatus,
        toStatus: 'ACTIVE',
        reason,
        requestId: params.requestId ?? null,
      },
    });
    return { organization, subscription };
  });
}

export async function cancelSubscription(
  params: {
    organizationId: number;
    reason: string;
    actor: SubscriptionActor;
    now?: Date;
    requestId?: string;
  },
  repository: SubscriptionRepository = createDbSubscriptionRepository()
): Promise<{ organization: OrganizationSnapshotRow; subscription: SubscriptionRow }> {
  const reason = assertReason(params.reason, 'subscription cancellation');
  const now = params.now ?? new Date();

  return repository.transaction(async (tx) => {
    const org = await tx.lockOrganization(params.organizationId);
    if (!org) {
      throw new SubscriptionLifecycleError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
    }

    const fromStatus = getOrgStatus(org);
    assertSubscriptionTransition(fromStatus, 'CANCELLED');

    const existingSub = await ensureSubscriptionLedgerTx(tx, org, now);
    const subscription = await tx.updateSubscription(existingSub.id, {
      status: 'CANCELLED',
      cancelledAt: now,
      cancellationReason: reason,
      autoRenew: false,
      graceEndsAt: null,
      updatedAt: now,
    });
    const organization = await tx.updateOrganization(org.id, {
      subscriptionStatus: 'CANCELLED',
      pilotEntitlement: false,
      graceEndsAt: null,
      subscriptionUpdatedAt: now,
      updatedAt: now,
    });

    await tx.insertSubscriptionEvent({
      subscriptionId: subscription.id,
      organizationId: org.id,
      eventType: 'SUBSCRIPTION_CANCELLED',
      fromStatus,
      toStatus: 'CANCELLED',
      actorUserId: params.actor.id,
      reason,
      metadataJson: { cancelledAt: now.toISOString() },
    });

    await recordAuditTx(tx.auditExecutor, {
      organizationId: org.id,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: 'SUBSCRIPTION_CANCELLED',
      entityType: 'SUBSCRIPTION',
      entityId: subscription.id,
      metadata: {
        fromStatus,
        toStatus: 'CANCELLED',
        reason,
        requestId: params.requestId ?? null,
      },
    });

    return { organization, subscription };
  });
}

export async function applyAdminSubscriptionOverride(
  params: {
    organizationId: number;
    toStatus: SubscriptionStatus;
    planTier?: PlanTier;
    pilotEntitlement?: boolean;
    trialEndsAt?: Date | null;
    graceEndsAt?: Date | null;
    reason: string;
    actor: SubscriptionActor;
    now?: Date;
    requestId?: string;
    convertPilotToCustomer?: boolean;
  },
  repository: SubscriptionRepository = createDbSubscriptionRepository()
): Promise<{ organization: OrganizationSnapshotRow; subscription: SubscriptionRow; cohortAssignment: { cohortPosition: number; assignedPlatformFeePaise: bigint } | null }> {
  const reason = assertReason(params.reason, 'admin subscription override');
  const now = params.now ?? new Date();
  if (!isKnownSubscriptionStatus(params.toStatus)) {
    throw new SubscriptionLifecycleError(400, 'INVALID_SUBSCRIPTION_STATUS', 'Invalid target status.');
  }
  if (params.actor.role !== 'ADMIN') {
    throw new SubscriptionLifecycleError(403, 'ADMIN_REQUIRED', 'A platform administrator is required for subscription overrides.');
  }
  if (params.convertPilotToCustomer && params.toStatus !== 'TRIALING') {
    throw new SubscriptionLifecycleError(400, 'INVALID_PILOT_CONVERSION', 'Pilot conversion must start the commercial trial.');
  }

  return repository.transaction(async (tx) => {
    const org = await tx.lockOrganization(params.organizationId);
    if (!org) {
      throw new SubscriptionLifecycleError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
    }

    const fromStatus = getOrgStatus(org);
    if (params.toStatus !== fromStatus) {
      assertSubscriptionTransition(fromStatus, params.toStatus);
    }

    const convertingPilot = params.convertPilotToCustomer === true;
    if (convertingPilot && (
      params.actor.role !== 'ADMIN' ||
      params.toStatus !== 'TRIALING' ||
      org.commercialClassification !== 'PILOT' ||
      fromStatus !== 'PILOT' ||
      org.pilotEntitlement !== true ||
      org.trialStartedAt !== null
    )) {
      throw new SubscriptionLifecycleError(409, 'PILOT_CONVERSION_NOT_ELIGIBLE', 'Only an authorized administrator can convert an unstarted, explicitly classified PILOT organization with an active pilot entitlement.');
    }
    if (params.toStatus === 'TRIALING' && !convertingPilot) {
      if (org.commercialClassification === 'PILOT' || fromStatus === 'PILOT' || org.pilotEntitlement) {
        throw new SubscriptionLifecycleError(409, 'PILOT_CONVERSION_REQUIRED', 'A pilot must use the explicit administrator pilot-conversion workflow before starting a commercial trial.');
      }
      throw new SubscriptionLifecycleError(409, 'TRIAL_MUST_START_THROUGH_OWNER_ACTIVATION', 'A commercial trial must start through the eligible owner-activation workflow.');
    }
    const cohortAssignment = convertingPilot
      ? await tx.allocateStandardCustomerCohort(org.id, now, 'PILOT_CONVERTED_TO_CUSTOMER')
      : null;

    const existingSub = await ensureSubscriptionLedgerTx(tx, org, now);
    const planTier = params.planTier
      ? normalizePlanTier(params.planTier)
      : (org.planTier as PlanTier);
    const settings = await getActivePlatformSettingsTx(tx.settingsTx, now);

    let trialStartedAt = org.trialStartedAt;
    let trialEndsAt = params.trialEndsAt !== undefined ? params.trialEndsAt : org.trialEndsAt;
    if (params.toStatus === 'TRIALING') {
      trialStartedAt = trialStartedAt ?? now;
      if (convertingPilot) {
        trialEndsAt = new Date(trialStartedAt.getTime() + 30 * 86_400_000);
      } else if (!trialEndsAt || trialEndsAt.getTime() <= trialStartedAt.getTime()) {
        trialEndsAt = new Date(trialStartedAt.getTime() + settings.trialDurationDays * 86_400_000);
      }
    }

    const pilotEntitlement =
      params.toStatus === 'PILOT' ? (params.pilotEntitlement ?? true) : false;
    const graceEndsAt =
      params.toStatus === 'PAST_DUE'
        ? params.graceEndsAt !== undefined
          ? params.graceEndsAt
          : new Date(now.getTime() + settings.gracePeriodDays * 86_400_000)
        : null;

    const subscription = await tx.updateSubscription(existingSub.id, {
      planTier,
      status: params.toStatus,
      trialStartedAt,
      trialEndsAt,
      ...(convertingPilot ? { activationEvent: 'PILOT_CONVERTED_TO_CUSTOMER', activatedAt: now } : {}),
      graceEndsAt,
      suspendedAt: params.toStatus === 'SUSPENDED' ? now : null,
      suspensionReason: params.toStatus === 'SUSPENDED' ? reason : null,
      cancelledAt: params.toStatus === 'CANCELLED' ? now : null,
      cancellationReason: params.toStatus === 'CANCELLED' ? reason : null,
      expiredAt: params.toStatus === 'EXPIRED' ? now : null,
      updatedAt: now,
    });

    const organization = await tx.updateOrganization(org.id, {
      ...(convertingPilot ? { commercialClassification: 'CUSTOMER' as const } : {}),
      planTier,
      subscriptionStatus: params.toStatus,
      trialStartedAt,
      trialEndsAt,
      pilotEntitlement,
      graceEndsAt,
      suspendedAt: params.toStatus === 'SUSPENDED' ? now : null,
      subscriptionUpdatedAt: now,
      updatedAt: now,
    });

    await tx.insertSubscriptionEvent({
      subscriptionId: subscription.id,
      organizationId: org.id,
      eventType: 'ADMIN_OVERRIDE',
      fromStatus,
      toStatus: params.toStatus,
      actorUserId: params.actor.id,
      reason,
      metadataJson: {
        planTier,
        pilotEntitlement,
        trialEndsAt: trialEndsAt?.toISOString() ?? null,
        graceEndsAt: graceEndsAt?.toISOString() ?? null,
        ...(cohortAssignment ? { cohortPosition: cohortAssignment.cohortPosition, assignedPlatformFeePaise: cohortAssignment.assignedPlatformFeePaise.toString(), pricingPolicyVersion: 'STANDARD_COHORT_V1', assignmentEvent: 'PILOT_CONVERTED_TO_CUSTOMER', pilotConversion: convertingPilot } : {}),
      },
    });

    await recordAuditTx(tx.auditExecutor, {
      organizationId: org.id,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: 'SUBSCRIPTION_ADMIN_OVERRIDE',
      entityType: 'SUBSCRIPTION',
      entityId: subscription.id,
      metadata: {
        fromStatus,
        toStatus: params.toStatus,
        planTier,
        pilotEntitlement,
        ...(cohortAssignment ? { cohortPosition: cohortAssignment.cohortPosition, assignedPlatformFeePaise: cohortAssignment.assignedPlatformFeePaise.toString(), assignmentEvent: 'PILOT_CONVERTED_TO_CUSTOMER', pilotConversion: convertingPilot } : {}),
        reason,
        requestId: params.requestId ?? null,
      },
    });

    if (convertingPilot) {
      await recordAuditTx(tx.auditExecutor, {
        organizationId: org.id,
        actorUserId: params.actor.id,
        actorName: params.actor.name,
        actorRole: params.actor.role,
        action: 'ORGANIZATION_PILOT_CONVERTED_TO_CUSTOMER',
        entityType: 'ORGANIZATION',
        entityId: org.id,
        metadata: { previousClassification: org.commercialClassification, classification: 'CUSTOMER', cohortPosition: cohortAssignment?.cohortPosition ?? null, assignedPlatformFeePaise: cohortAssignment?.assignedPlatformFeePaise.toString() ?? null, assignmentEvent: 'PILOT_CONVERTED_TO_CUSTOMER', reason, requestId: params.requestId ?? null },
      });
    }

    return { organization, subscription, cohortAssignment };
  });
}

export async function reconcilePastDueGraceExpiryTx(
  tx: SubscriptionTx,
  params: { organizationId: number; now?: Date; requestId?: string }
): Promise<{ transitionedTo: SubscriptionStatus | null }> {
  const now = params.now ?? new Date();
  const org = await tx.lockOrganization(params.organizationId);
  if (!org || org.subscriptionStatus !== 'PAST_DUE') {
    return { transitionedTo: null };
  }
  if (org.graceEndsAt && org.graceEndsAt.getTime() > now.getTime()) {
    return { transitionedTo: null };
  }

  const settings = await getActivePlatformSettingsTx(tx.settingsTx, now);
  const targetStatus: SubscriptionStatus =
    settings.suspensionPolicy === 'MANUAL_AND_AUTO_PAST_DUE' ? 'SUSPENDED' : 'EXPIRED';

  if (targetStatus === 'SUSPENDED') {
    await suspendSubscriptionTx(tx, {
      organizationId: org.id,
      reason: 'Past-due grace period expired.',
      actor: SYSTEM_ACTOR,
      now,
      requestId: params.requestId,
    });
    return { transitionedTo: 'SUSPENDED' };
  }

  assertSubscriptionTransition('PAST_DUE', 'EXPIRED');
  const sub = await ensureSubscriptionLedgerTx(tx, org, now);
  await tx.updateSubscription(sub.id, {
    status: 'EXPIRED',
    expiredAt: now,
    graceEndsAt: null,
    updatedAt: now,
  });
  await tx.updateOrganization(org.id, {
    subscriptionStatus: 'EXPIRED',
    pilotEntitlement: false,
    graceEndsAt: null,
    subscriptionUpdatedAt: now,
    updatedAt: now,
  });
  await tx.insertSubscriptionEvent({
    subscriptionId: sub.id,
    organizationId: org.id,
    eventType: 'PAST_DUE_EXPIRED',
    fromStatus: 'PAST_DUE',
    toStatus: 'EXPIRED',
    actorUserId: null,
    reason: 'Past-due grace period expired.',
    metadataJson: {},
  });
  await recordAuditTx(tx.auditExecutor, {
    organizationId: org.id,
    actorUserId: null,
    actorName: SYSTEM_ACTOR.name,
    actorRole: SYSTEM_ACTOR.role,
    action: 'SUBSCRIPTION_PAST_DUE_EXPIRED',
    entityType: 'SUBSCRIPTION',
    entityId: sub.id,
    metadata: { fromStatus: 'PAST_DUE', toStatus: 'EXPIRED', requestId: params.requestId ?? null },
  });
  return { transitionedTo: 'EXPIRED' };
}

export async function reconcileExpiredPastDueOrganizations(
  now: Date = new Date(),
  deps?: { repository?: SubscriptionRepository; requestId?: string }
): Promise<number> {
  const repository = deps?.repository ?? createDbSubscriptionRepository();
  const candidates = await db
    .select({ id: schema.organizations.id })
    .from(schema.organizations)
    .where(
      and(
        eq(schema.organizations.subscriptionStatus, 'PAST_DUE'),
        or(isNull(schema.organizations.graceEndsAt), lte(schema.organizations.graceEndsAt, now))
      )
    );

  let transitionedCount = 0;
  for (const org of candidates) {
    const res = await repository.transaction((tx) =>
      reconcilePastDueGraceExpiryTx(tx, {
        organizationId: org.id,
        now,
        requestId: deps?.requestId,
      })
    );
    if (res.transitionedTo !== null) {
      transitionedCount += 1;
      if (!deps?.repository) {
        const [orgRow] = await db
          .select({ id: schema.organizations.id, name: schema.organizations.name })
          .from(schema.organizations)
          .where(eq(schema.organizations.id, org.id))
          .limit(1);
        if (orgRow) {
          const dayStamp = now.toISOString().slice(0, 10);
          await enqueueSubscriptionWhatsAppAlertSafe({
            organizationId: orgRow.id,
            organizationName: orgRow.name,
            eventKind: 'EXPIRED',
            idempotencyKey: `sub-grace-expired:${orgRow.id}:${dayStamp}:wa`,
            expiredAt: dayStamp,
            now,
          });
        }
      }
    }
  }
  return transitionedCount;
}

export async function sendUpcomingSubscriptionRenewalReminders(now: Date = new Date()): Promise<number> {
  const reminderCutoff = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
  const candidates = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      email: schema.organizations.email,
      subscriptionStatus: schema.organizations.subscriptionStatus,
      trialEndsAt: schema.organizations.trialEndsAt,
      renewalAt: schema.organizations.renewalAt,
    })
    .from(schema.organizations)
    .where(
      or(
        and(
          eq(schema.organizations.subscriptionStatus, 'TRIALING'),
          gt(schema.organizations.trialEndsAt, now),
          lte(schema.organizations.trialEndsAt, reminderCutoff)
        ),
        and(
          eq(schema.organizations.subscriptionStatus, 'ACTIVE'),
          gt(schema.organizations.renewalAt, now),
          lte(schema.organizations.renewalAt, reminderCutoff)
        )
      )
    );

  let sentCount = 0;
  const dayStamp = now.toISOString().slice(0, 10);
  for (const org of candidates) {
    const expiryDate = org.subscriptionStatus === 'TRIALING' ? org.trialEndsAt : org.renewalAt;
    if (!expiryDate) continue;
    const daysLeft = Math.max(1, Math.ceil((expiryDate.getTime() - now.getTime()) / (24 * 60 * 60 * 1000)));
    const expiresAtLabel = expiryDate.toISOString().slice(0, 10);
    const outboxId = await enqueueSubscriptionWhatsAppAlertSafe({
      organizationId: org.id,
      organizationName: org.name,
      eventKind: org.subscriptionStatus === 'TRIALING' ? 'EXPIRY_WARNING' : 'RENEWAL_REMINDER',
      idempotencyKey: `sub-renewal-reminder:${org.id}:${org.subscriptionStatus}:${expiresAtLabel}:${dayStamp}:wa`,
      expiresAt: expiresAtLabel,
      daysLeft,
      now,
    });
    if (outboxId !== null) sentCount += 1;
  }
  return sentCount;
}

export async function getOrganizationSubscriptionSummary(
  organizationId: number,
  repository: SubscriptionRepository = createDbSubscriptionRepository(),
  now: Date = new Date()
) {
  return repository.transaction(async (tx) => {
    const org = await tx.lockOrganization(organizationId);
    if (!org) {
      throw new SubscriptionLifecycleError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
    }
    const subscription = await tx.findLatestSubscription(organizationId);
    const recentEvents = await tx.listSubscriptionEvents(organizationId, 50);
    const access = resolveSubscriptionAccess(org, now);
    return {
      organization: org,
      subscription,
      access,
      recentEvents,
    };
  });
}
