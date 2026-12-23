import assert from 'node:assert/strict';
import test from 'node:test';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'm2_subscriptions_test_unused';
process.env.SQL_USER = 'm2_subscriptions_test_unused';
process.env.SQL_PASSWORD = 'm2_subscriptions_test_unused';

import type {
  PersistedPlatformSettingsRow,
  PlatformSettingsRepository,
} from './platformSettings.ts';
import type {
  OrganizationSnapshotRow,
  SubscriptionEventRow,
  SubscriptionRepository,
  SubscriptionRow,
} from './subscriptions.ts';

const [
  {
    ALLOWED_SUBSCRIPTION_TRANSITIONS,
    InvalidSubscriptionTransitionError,
    assertSubscriptionTransition,
    canTransitionSubscriptionStatus,
    resolveSubscriptionAccess,
  },
  {
    getActivePlatformSettings,
    getDefaultPlatformSettings,
    listPlatformSettingsVersions,
    publishPlatformSettingsVersion,
  },
  {
    activateOwnerTrialIfEligibleTx,
    applyAdminSubscriptionOverride,
    cancelSubscription,
    changeSubscriptionPlan,
    convertTrialToPaid,
    expireOrganizationTrials,
    extendTrial,
    getOrganizationSubscriptionSummary,
    markSubscriptionPastDue,
    reactivateSubscription,
    renewSubscription,
    startTrialForOrganization,
    suspendSubscription,
  },
] = await Promise.all([
  import('../lib/subscriptionPolicy.ts'),
  import('./platformSettings.ts'),
  import('./subscriptions.ts'),
]);

interface InMemoryStore {
  settingsRows: PersistedPlatformSettingsRow[];
  orgs: Map<number, OrganizationSnapshotRow>;
  subscriptions: SubscriptionRow[];
  events: SubscriptionEventRow[];
  audits: Array<Record<string, unknown>>;
  cohorts: Map<number, { cohortPosition: number; assignedPlatformFeePaise: bigint; assignmentEvent: 'OWNER_ACCOUNT_ACTIVATED' | 'PILOT_CONVERTED_TO_CUSTOMER' }>;
  cohortCounter: number;
  failAfterCohortAllocation: boolean;
  nextId: number;
}

function createInMemoryStore(): InMemoryStore {
  return {
    settingsRows: [],
    orgs: new Map(),
    subscriptions: [],
    events: [],
    audits: [],
    cohorts: new Map(),
    cohortCounter: 0,
    failAfterCohortAllocation: false,
    nextId: 1,
  };
}

function createInMemorySettingsRepo(store: InMemoryStore): PlatformSettingsRepository {
  return {
    async transaction(fn) {
      const snapshot = structuredClone(store.settingsRows);
      try {
        return await fn({
          async findActiveSettings(now) {
            const active = store.settingsRows.find((r) => r.isActive);
            if (active && active.effectiveFrom.getTime() <= now.getTime()) return active;
            const effective = store.settingsRows
              .filter((r) => r.effectiveFrom.getTime() <= now.getTime())
              .sort((a, b) => b.versionNumber - a.versionNumber);
            return effective[0] ?? null;
          },
          async getMaxVersionNumber() {
            return store.settingsRows.reduce((m, r) => Math.max(m, r.versionNumber), 0);
          },
          async deactivateActiveSettings() {
            for (const row of store.settingsRows) {
              row.isActive = false;
            }
          },
          async insertSettingsVersion(values) {
            const row: PersistedPlatformSettingsRow = {
              id: store.nextId++,
              versionNumber: values.versionNumber,
              trialDurationDays: values.trialDurationDays ?? 30,
              gracePeriodDays: values.gracePeriodDays ?? 7,
              defaultBillingPeriod: values.defaultBillingPeriod ?? 'MONTHLY',
              commercialRuleConfirmed: values.commercialRuleConfirmed ?? false,
              introEligibilityUnit: values.introEligibilityUnit ?? 'NONE',
              introEligibilityThreshold: values.introEligibilityThreshold ?? null,
              paymentRetryMaxAttempts: values.paymentRetryMaxAttempts ?? 3,
              paymentRetryBackoffHours: values.paymentRetryBackoffHours ?? 24,
              expiryBehavior: values.expiryBehavior ?? 'READ_ONLY_GRACE',
              suspensionPolicy: values.suspensionPolicy ?? 'MANUAL_AND_AUTO_PAST_DUE',
              walletLowBalanceThresholdPaise: values.walletLowBalanceThresholdPaise ?? 10000n,
              walletInsufficientBalancePolicy:
                values.walletInsufficientBalancePolicy ?? 'BLOCK_OWNER_FUNDED',
              planEntitlementsJson: (values.planEntitlementsJson ?? {}) as Record<string, unknown>,
              notificationFundingPolicyJson: (values.notificationFundingPolicyJson ?? {}) as Record<
                string,
                unknown
              >,
              commercialDescriptionsJson: (values.commercialDescriptionsJson ?? {}) as Record<
                string,
                unknown
              >,
              listingMonthlyPricePaise: values.listingMonthlyPricePaise ?? 0,
              showListingPricePublicly: values.showListingPricePublicly ?? false,
              createdByUserId: values.createdByUserId,
              reason: values.reason ?? '',
              effectiveFrom: values.effectiveFrom ?? new Date(),
              isActive: values.isActive ?? false,
              createdAt: values.createdAt ?? new Date(),
            };
            store.settingsRows.push(row);
            return row;
          },
          async listVersions() {
            return [...store.settingsRows].sort((a, b) => b.versionNumber - a.versionNumber);
          },
          auditExecutor: {
            insert: () => ({
              values: async (v) => {
                store.audits.push(v as unknown as Record<string, unknown>);
              },
            }),
          },
        });
      } catch (err) {
        store.settingsRows = snapshot;
        throw err;
      }
    },
  };
}

function assertOrgDbInvariants(org: OrganizationSnapshotRow) {
  if (org.subscriptionStatus === 'TRIALING') {
    assert.ok(org.trialStartedAt instanceof Date, 'TRIALING requires trialStartedAt');
    assert.ok(org.trialEndsAt instanceof Date, 'TRIALING requires trialEndsAt');
    assert.ok(
      org.trialEndsAt.getTime() > org.trialStartedAt.getTime(),
      'organizations_trial_window_check violated'
    );
  }
  if (org.pilotEntitlement) {
    assert.equal(
      org.subscriptionStatus,
      'PILOT',
      'organizations_pilot_entitlement_check violated'
    );
  }
}

function createInMemorySubscriptionRepo(store: InMemoryStore): SubscriptionRepository {
  return {
    async transaction(fn) {
      const snapshot = structuredClone(store);
      const settingsTx = {
        async findActiveSettings(now: Date) {
          const active = store.settingsRows.find((r) => r.isActive);
          if (active && active.effectiveFrom.getTime() <= now.getTime()) return active;
          return (
            store.settingsRows
              .filter((r) => r.effectiveFrom.getTime() <= now.getTime())
              .sort((a, b) => b.versionNumber - a.versionNumber)[0] ?? null
          );
        },
      };

      try {
      return await fn({
        async lockOrganization(orgId) {
          return store.orgs.get(orgId) ?? null;
        },
        async updateOrganization(orgId, patch) {
          const existing = store.orgs.get(orgId);
          assert.ok(existing, `Org ${orgId} missing`);
          const updated: OrganizationSnapshotRow = { ...existing, ...patch };
          assertOrgDbInvariants(updated);
          store.orgs.set(orgId, updated);
          return updated;
        },
        async findLatestSubscription(orgId) {
          const rows = store.subscriptions
            .filter((s) => s.organizationId === orgId)
            .sort((a, b) => b.id - a.id);
          return rows[0] ?? null;
        },
        async lockLatestSubscription(orgId) {
          const rows = store.subscriptions
            .filter((s) => s.organizationId === orgId)
            .sort((a, b) => b.id - a.id);
          return rows[0] ?? null;
        },
        async insertSubscription(values) {
          const row: SubscriptionRow = {
            id: store.nextId++,
            organizationId: values.organizationId,
            planTier: values.planTier ?? 'STARTER',
            status: values.status ?? 'PILOT',
            billingPeriod: values.billingPeriod ?? 'MONTHLY',
            pricingRuleId: values.pricingRuleId ?? null,
            pricingVersionId: values.pricingVersionId ?? null,
            activationEvent: values.activationEvent ?? null,
            activatedAt: values.activatedAt ?? null,
            trialStartedAt: values.trialStartedAt ?? null,
            trialEndsAt: values.trialEndsAt ?? null,
            currentPeriodStart: values.currentPeriodStart ?? null,
            currentPeriodEnd: values.currentPeriodEnd ?? null,
            renewalAt: values.renewalAt ?? null,
            graceEndsAt: values.graceEndsAt ?? null,
            priceLockUntil: values.priceLockUntil ?? null,
            cancelledAt: values.cancelledAt ?? null,
            cancellationReason: values.cancellationReason ?? null,
            suspendedAt: values.suspendedAt ?? null,
            suspensionReason: values.suspensionReason ?? null,
            expiredAt: values.expiredAt ?? null,
            autoRenew: values.autoRenew ?? true,
            isFirstSubscription: values.isFirstSubscription ?? true,
            createdByUserId: values.createdByUserId ?? null,
            createdAt: values.createdAt ?? new Date(),
            updatedAt: values.updatedAt ?? new Date(),
          };
          store.subscriptions.push(row);
          return row;
        },
        async updateSubscription(subscriptionId, patch) {
          const idx = store.subscriptions.findIndex((s) => s.id === subscriptionId);
          assert.ok(idx >= 0);
          const updated = { ...store.subscriptions[idx], ...patch };
          store.subscriptions[idx] = updated;
          return updated;
        },
        async allocateStandardCustomerCohort(organizationId, assignedAt, assignmentEvent) {
          const prior = store.cohorts.get(organizationId);
          if (prior) return prior;
          const cohortPosition = ++store.cohortCounter;
          const assignment = { cohortPosition, assignedPlatformFeePaise: cohortPosition <= 100 ? 5000n : 10000n, assignmentEvent };
          store.cohorts.set(organizationId, assignment);
          if (store.failAfterCohortAllocation) throw new Error('Injected post-allocation failure.');
          return assignment;
        },
        async findExpiredTrialOrganizations(now) {
          return [...store.orgs.values()].filter(
            (o) =>
              o.subscriptionStatus === 'TRIALING' &&
              o.trialEndsAt !== null &&
              o.trialEndsAt.getTime() <= now.getTime()
          );
        },
        async findExpiredGraceOrganizations(now) {
          return [...store.orgs.values()].filter(
            (o) =>
              o.subscriptionStatus === 'PAST_DUE' &&
              o.graceEndsAt !== null &&
              o.graceEndsAt.getTime() <= now.getTime()
          );
        },
        async insertSubscriptionEvent(values) {
          const row: SubscriptionEventRow = {
            id: store.nextId++,
            subscriptionId: values.subscriptionId,
            organizationId: values.organizationId,
            eventType: values.eventType,
            fromStatus: values.fromStatus ?? null,
            toStatus: values.toStatus,
            actorUserId: values.actorUserId ?? null,
            reason: values.reason ?? null,
            metadataJson: (values.metadataJson ?? {}) as Record<string, unknown>,
            createdAt: values.createdAt ?? new Date(),
          };
          store.events.push(row);
          return row;
        },
        async listSubscriptionEvents(orgId, limit = 50) {
          return store.events
            .filter((e) => e.organizationId === orgId)
            .sort((a, b) => b.id - a.id)
            .slice(0, limit);
        },
        settingsTx,
        auditExecutor: {
          insert: () => ({
            values: async (v) => {
              store.audits.push(v as unknown as Record<string, unknown>);
            },
          }),
        },
      });
      } catch (error) {
        Object.assign(store, snapshot);
        throw error;
      }
    },
  };
}

const ADMIN_ACTOR = { id: 1, organizationId: 1, name: 'Super Admin', role: 'ADMIN' };

test('subscription state machine enforces valid transitions and blocks invalid transitions', () => {
  assert.equal(canTransitionSubscriptionStatus('PILOT', 'TRIALING'), true);
  assert.equal(canTransitionSubscriptionStatus('TRIALING', 'ACTIVE'), true);
  assert.equal(canTransitionSubscriptionStatus('ACTIVE', 'PAST_DUE'), true);
  assert.equal(canTransitionSubscriptionStatus('PAST_DUE', 'SUSPENDED'), true);
  assert.equal(canTransitionSubscriptionStatus('SUSPENDED', 'ACTIVE'), true);
  assert.equal(canTransitionSubscriptionStatus('CANCELLED', 'ACTIVE'), true);

  assert.equal(canTransitionSubscriptionStatus('CANCELLED', 'TRIALING'), false);
  assert.equal(canTransitionSubscriptionStatus('CANCELLED', 'PAST_DUE'), false);
  assert.equal(canTransitionSubscriptionStatus('EXPIRED', 'PAST_DUE'), false);
  assert.equal(canTransitionSubscriptionStatus('TRIALING', 'PILOT'), false);
  assert.equal(canTransitionSubscriptionStatus('ACTIVE', 'PILOT'), false);
  assert.equal(canTransitionSubscriptionStatus('PILOT', 'PAST_DUE'), false);

  assert.throws(
    () => assertSubscriptionTransition('CANCELLED', 'TRIALING'),
    InvalidSubscriptionTransitionError
  );
  assert.ok(Object.keys(ALLOWED_SUBSCRIPTION_TRANSITIONS).includes('PAST_DUE'));
});

test('platformSettings provides safe fallback defaults and publishes versioned audited updates', async () => {
  const store = createInMemoryStore();
  const repo = createInMemorySettingsRepo(store);

  const fallback = getDefaultPlatformSettings(new Date('2026-12-01T00:00:00Z'));
  assert.equal(fallback.trialDurationDays, 30);
  assert.equal(fallback.gracePeriodDays, 7);
  assert.equal(fallback.defaultBillingPeriod, 'MONTHLY');
  assert.equal(fallback.commercialRuleConfirmed, false);
  assert.equal(fallback.introEligibilityUnit, 'NONE');
  assert.equal(fallback.introEligibilityThreshold, 100);
  assert.equal(fallback.paymentRetryMaxAttempts, 3);
  assert.equal(fallback.paymentRetryBackoffHours, 24);
  assert.equal(fallback.walletLowBalanceThresholdPaise, 10000);
  assert.equal(fallback.walletInsufficientBalancePolicy, 'BLOCK_OWNER_FUNDED');

  const unseeded = await getActivePlatformSettings(repo, new Date('2026-12-01T00:00:00Z'));
  assert.equal(unseeded.isDefaultFallback, true);
  assert.equal(unseeded.versionNumber, 0);

  // Missing reason must be rejected
  await assert.rejects(() =>
    publishPlatformSettingsVersion(
      {
        input: { trialDurationDays: 14, reason: '' },
        actor: ADMIN_ACTOR,
      },
      repo
    )
  );

  const v1 = await publishPlatformSettingsVersion(
    {
      input: {
        trialDurationDays: 21,
        gracePeriodDays: 5,
        defaultBillingPeriod: 'MONTHLY',
        commercialRuleConfirmed: true,
        introEligibilityUnit: 'BEDS',
        introEligibilityThreshold: 100,
        paymentRetryMaxAttempts: 4,
        paymentRetryBackoffHours: 12,
        walletLowBalanceThresholdPaise: 15000,
        walletInsufficientBalancePolicy: 'PAUSE_WHATSAPP_CONTINUE_EMAIL_INAPP',
        reason: 'Configure 21-day trial and 5-day grace period.',
      },
      actor: ADMIN_ACTOR,
      now: new Date('2026-12-01T05:00:00Z'),
    },
    repo
  );
  assert.equal(v1.versionNumber, 1);
  assert.equal(v1.isActive, true);
  assert.equal(v1.trialDurationDays, 21);

  const v2 = await publishPlatformSettingsVersion(
    {
      input: {
        trialDurationDays: 45,
        gracePeriodDays: 10,
        reason: 'Extend introductory trial duration to 45 days.',
      },
      actor: ADMIN_ACTOR,
      now: new Date('2026-12-01T06:00:00Z'),
    },
    repo
  );
  assert.equal(v2.versionNumber, 2);
  assert.equal(v2.isActive, true);
  assert.equal(v2.trialDurationDays, 45);

  const active = await getActivePlatformSettings(repo, new Date('2026-12-01T06:05:00Z'));
  assert.equal(active.versionNumber, 2);
  assert.equal(active.trialDurationDays, 45);

  const history = await listPlatformSettingsVersions(repo);
  assert.equal(history.length, 2);
  assert.equal(history[0].versionNumber, 2);
  assert.equal(history[1].isActive, false);
  assert.equal(store.audits.length, 2);
  assert.equal(store.audits[1].action, 'PLATFORM_SETTINGS_PUBLISHED');
});

test('commercial trial activation requires an explicit CUSTOMER classification and a never-started trial', async () => {
  for (const classification of ['PILOT', 'DEMO', 'INTERNAL', 'TEST', 'UNCLASSIFIED'] as const) {
    const store = createInMemoryStore();
    const repo = createInMemorySubscriptionRepo(store);
    store.orgs.set(1, {
      id: 1, name: 'Fictional Org', slug: 'fictional-org', commercialClassification: classification,
      planTier: 'STARTER', subscriptionStatus: 'PILOT', trialStartedAt: null, trialEndsAt: null,
      pilotEntitlement: classification === 'PILOT', subscriptionUpdatedAt: new Date(), renewalAt: null,
      graceEndsAt: null, suspendedAt: null,
    });
    await assert.rejects(() => startTrialForOrganization({ organizationId: 1, activationEvent: 'OWNER_ACCOUNT_ACTIVATED' }, repo),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'COHORT_NOT_ELIGIBLE');
    assert.equal(store.cohortCounter, 0, `${classification} must not consume a position`);
    assert.equal(store.cohorts.size, 0);
    assert.equal(store.subscriptions.length, 0);
    assert.equal(store.events.length, 0);
    assert.equal(store.audits.length, 0);
  }

  const store = createInMemoryStore();
  const repo = createInMemorySubscriptionRepo(store);
  store.orgs.set(1, {
    id: 1, name: 'Previously Trialed Customer', slug: 'previously-trialed', commercialClassification: 'CUSTOMER',
    planTier: 'STARTER', subscriptionStatus: 'EXPIRED', trialStartedAt: new Date('2026-01-01T00:00:00Z'),
    trialEndsAt: new Date('2026-01-31T00:00:00Z'), pilotEntitlement: false,
    subscriptionUpdatedAt: new Date(), renewalAt: null, graceEndsAt: null, suspendedAt: null,
  });
  await assert.rejects(() => startTrialForOrganization({ organizationId: 1, activationEvent: 'OWNER_ACCOUNT_ACTIVATED' }, repo),
    (error: unknown) => error instanceof Error && 'code' in error && error.code === 'TRIAL_ALREADY_STARTED');
  assert.equal(store.cohortCounter, 0);
  assert.equal(store.cohorts.size, 0);
});

test('failed trial activation rolls back the assignment, counter, subscription and audit state in the transaction fake', async () => {
  const store = createInMemoryStore();
  const repo = createInMemorySubscriptionRepo(store);
  store.orgs.set(1, {
    id: 1, name: 'Rollback Customer', slug: 'rollback-customer', commercialClassification: 'CUSTOMER',
    planTier: 'STARTER', subscriptionStatus: 'PILOT', trialStartedAt: null, trialEndsAt: null,
    pilotEntitlement: false, subscriptionUpdatedAt: new Date(), renewalAt: null, graceEndsAt: null, suspendedAt: null,
  });
  store.failAfterCohortAllocation = true;
  const originalOrg = structuredClone(store.orgs.get(1));
  await assert.rejects(() => repo.transaction((tx) => activateOwnerTrialIfEligibleTx(tx, {
    organizationId: 1, actorUserId: 99, actorName: 'Test Owner',
  })), /Injected post-allocation failure/);
  assert.deepEqual(store.orgs.get(1), originalOrg);
  assert.equal(store.cohortCounter, 0);
  assert.equal(store.cohorts.size, 0);
  assert.equal(store.subscriptions.length, 0);
  assert.equal(store.events.length, 0);
  assert.equal(store.audits.length, 0);
});

test('pilot conversion validates eligibility, records its distinct event and is audited exactly once', async () => {
  const store = createInMemoryStore();
  const repo = createInMemorySubscriptionRepo(store);
  store.orgs.set(1, {
    id: 1, name: 'Pilot Customer', slug: 'pilot-customer', commercialClassification: 'PILOT',
    planTier: 'STARTER', subscriptionStatus: 'PILOT', trialStartedAt: null, trialEndsAt: null,
    pilotEntitlement: true, subscriptionUpdatedAt: new Date(), renewalAt: null, graceEndsAt: null, suspendedAt: null,
  });
  const result = await applyAdminSubscriptionOverride({
    organizationId: 1, toStatus: 'TRIALING', reason: 'Convert approved pilot to customer.',
    actor: ADMIN_ACTOR, convertPilotToCustomer: true,
  }, repo);
  assert.equal(result.organization.commercialClassification, 'CUSTOMER');
  assert.equal(result.organization.subscriptionStatus, 'TRIALING');
  assert.equal(result.organization.pilotEntitlement, false);
  assert.equal(result.organization.trialEndsAt?.getTime()! - result.organization.trialStartedAt?.getTime()!, 30 * 86_400_000);
  assert.equal(store.subscriptions[0].activationEvent, 'PILOT_CONVERTED_TO_CUSTOMER');
  assert.deepEqual(store.cohorts.get(1), {
    cohortPosition: 1, assignedPlatformFeePaise: 5000n, assignmentEvent: 'PILOT_CONVERTED_TO_CUSTOMER',
  });
  assert.equal(store.events.some((event) => event.eventType === 'ADMIN_OVERRIDE' &&
    (event.metadataJson as Record<string, unknown>).pilotConversion === true), true);
  assert.equal(store.audits.some((event) => event.action === 'SUBSCRIPTION_ADMIN_OVERRIDE'), true);
  assert.equal(store.audits.some((event) => event.action === 'ORGANIZATION_PILOT_CONVERTED_TO_CUSTOMER'), true);
  const conversionEvent = store.events.find((event) => event.eventType === 'ADMIN_OVERRIDE');
  assert.equal((conversionEvent?.metadataJson as Record<string, unknown>).cohortPosition, 1);
  assert.equal((conversionEvent?.metadataJson as Record<string, unknown>).pilotConversion, true);
  const conversionAudit = store.audits.find((event) => event.action === 'ORGANIZATION_PILOT_CONVERTED_TO_CUSTOMER');
  assert.equal((conversionAudit?.metadata as Record<string, unknown>).previousClassification, 'PILOT');
  assert.equal((conversionAudit?.metadata as Record<string, unknown>).classification, 'CUSTOMER');
  assert.equal(result.cohortAssignment?.cohortPosition, 1);
  assert.equal(store.cohortCounter, 1);

  const beforeReplay = structuredClone(store);
  await assert.rejects(() => applyAdminSubscriptionOverride({
    organizationId: 1, toStatus: 'TRIALING', reason: 'Repeat conversion attempt.',
    actor: ADMIN_ACTOR, convertPilotToCustomer: true,
  }, repo), /unstarted/i);
  assert.deepEqual(store, beforeReplay);
});

test('pilot conversion rejects missing authorization, wrong classification/status/entitlement, prior trial and reason without mutation', async () => {
  const invalidCases = [
    { classification: 'PILOT', status: 'PILOT', entitlement: true, trialStarted: null, role: 'OWNER', reason: 'Valid conversion reason.' },
    { classification: 'DEMO', status: 'PILOT', entitlement: true, trialStarted: null, role: 'ADMIN', reason: 'Valid conversion reason.' },
    { classification: 'INTERNAL', status: 'PILOT', entitlement: true, trialStarted: null, role: 'ADMIN', reason: 'Valid conversion reason.' },
    { classification: 'TEST', status: 'PILOT', entitlement: true, trialStarted: null, role: 'ADMIN', reason: 'Valid conversion reason.' },
    { classification: 'UNCLASSIFIED', status: 'PILOT', entitlement: true, trialStarted: null, role: 'ADMIN', reason: 'Valid conversion reason.' },
    { classification: 'PILOT', status: 'ACTIVE', entitlement: true, trialStarted: null, role: 'ADMIN', reason: 'Valid conversion reason.' },
    { classification: 'PILOT', status: 'PILOT', entitlement: false, trialStarted: null, role: 'ADMIN', reason: 'Valid conversion reason.' },
    { classification: 'PILOT', status: 'PILOT', entitlement: true, trialStarted: new Date('2026-01-01T00:00:00Z'), role: 'ADMIN', reason: 'Valid conversion reason.' },
    { classification: 'PILOT', status: 'PILOT', entitlement: true, trialStarted: null, role: 'ADMIN', reason: '  ' },
  ] as const;
  for (const [index, invalid] of invalidCases.entries()) {
    const store = createInMemoryStore();
    const repo = createInMemorySubscriptionRepo(store);
    store.orgs.set(1, {
      id: 1, name: 'Conversion Test', slug: `conversion-${index}`, commercialClassification: invalid.classification,
      planTier: 'STARTER', subscriptionStatus: invalid.status, trialStartedAt: invalid.trialStarted,
      trialEndsAt: invalid.trialStarted ? new Date(invalid.trialStarted.getTime() + 86_400_000) : null,
      pilotEntitlement: invalid.entitlement, subscriptionUpdatedAt: new Date(), renewalAt: null,
      graceEndsAt: null, suspendedAt: null,
    });
    const before = structuredClone(store);
    await assert.rejects(() => applyAdminSubscriptionOverride({
    organizationId: 1, toStatus: 'TRIALING', reason: invalid.reason,
      actor: { ...ADMIN_ACTOR, role: invalid.role }, convertPilotToCustomer: true,
    }, repo));
    assert.deepEqual(store, before, `invalid conversion case ${index} must be side-effect free`);
  }
  const store = createInMemoryStore();
  store.orgs.set(1, {
    id: 1, name: 'Pilot', slug: 'pilot', commercialClassification: 'PILOT', planTier: 'STARTER',
    subscriptionStatus: 'PILOT', trialStartedAt: null, trialEndsAt: null, pilotEntitlement: true,
    subscriptionUpdatedAt: new Date(), renewalAt: null, graceEndsAt: null, suspendedAt: null,
  });
  await assert.rejects(() => applyAdminSubscriptionOverride({
    organizationId: 1, toStatus: 'TRIALING', reason: '  ', actor: ADMIN_ACTOR, convertPilotToCustomer: true,
  }, createInMemorySubscriptionRepo(store)));
  assert.equal(store.cohortCounter, 0);
  assert.equal(store.cohorts.size, 0);
});

test('pilot status cannot start a customer trial without the explicit conversion flag', async () => {
  const store = createInMemoryStore();
  store.orgs.set(1, {
    id: 1, name: 'Pilot', slug: 'pilot-no-flag', commercialClassification: 'PILOT', planTier: 'STARTER',
    subscriptionStatus: 'PILOT', trialStartedAt: null, trialEndsAt: null, pilotEntitlement: true,
    subscriptionUpdatedAt: new Date(), renewalAt: null, graceEndsAt: null, suspendedAt: null,
  });
  const before = structuredClone(store);
  await assert.rejects(() => applyAdminSubscriptionOverride({
    organizationId: 1, toStatus: 'TRIALING', reason: 'Attempt without conversion flag.', actor: ADMIN_ACTOR,
  }, createInMemorySubscriptionRepo(store)), /pilot-conversion workflow/i);
  assert.deepEqual(store, before);
});

test('full subscription lifecycle: pre-activation -> OWNER_ACCOUNT_ACTIVATED trial -> extend -> expire -> convert -> plan change -> renew -> past due -> suspend -> reactivate -> cancel -> override', async () => {
  const store = createInMemoryStore();
  const settingsRepo = createInMemorySettingsRepo(store);
  const subRepo = createInMemorySubscriptionRepo(store);

  await publishPlatformSettingsVersion(
    {
      input: {
        trialDurationDays: 14,
        gracePeriodDays: 7,
        reason: 'Set 14-day trial and 7-day grace window.',
      },
      actor: ADMIN_ACTOR,
      now: new Date('2026-12-01T00:00:00Z'),
    },
    settingsRepo
  );

  // Org 10: pre-activation (invitation created, owner has not activated yet)
  store.orgs.set(10, {
    id: 10,
    name: 'Sunrise Hostel',
    slug: 'sunrise-hostel',
    commercialClassification: 'CUSTOMER',
    planTier: 'STARTER',
    subscriptionStatus: 'PILOT',
    trialStartedAt: null,
    trialEndsAt: null,
    pilotEntitlement: false,
    subscriptionUpdatedAt: new Date('2026-12-01T00:00:00Z'),
    renewalAt: null,
    graceEndsAt: null,
    suspendedAt: null,
  });

  // Org 11: explicit pilot entitlement
  store.orgs.set(11, {
    id: 11,
    name: 'Pilot Hostel',
    slug: 'pilot-hostel',
    commercialClassification: 'PILOT',
    planTier: 'GROWTH',
    subscriptionStatus: 'PILOT',
    trialStartedAt: null,
    trialEndsAt: null,
    pilotEntitlement: true,
    subscriptionUpdatedAt: new Date('2026-12-01T00:00:00Z'),
    renewalAt: null,
    graceEndsAt: null,
    suspendedAt: null,
  });

  // Pre-activation org does not have active access yet
  assert.equal(
    resolveSubscriptionAccess(store.orgs.get(10)!, new Date('2026-12-01T01:00:00Z')).accessAllowed,
    false
  );

  // Owner accepts invitation -> receives the fixed 30-day commercial trial.
  const t0 = new Date('2026-12-01T10:00:00Z');
  const activation10 = await subRepo.transaction((tx) =>
    activateOwnerTrialIfEligibleTx(tx, {
      organizationId: 10,
      actorUserId: 101,
      actorName: 'Sunrise Owner',
      now: t0,
    })
  );
  assert.equal(activation10.activatedTrial, true);
  assert.equal(activation10.organization.subscriptionStatus, 'TRIALING');
  assert.equal(
    activation10.organization.trialEndsAt?.toISOString(),
    '2026-12-31T10:00:00.000Z'
  );
  assert.deepEqual(store.cohorts.get(10), { cohortPosition: 1, assignedPlatformFeePaise: 5000n, assignmentEvent: 'OWNER_ACCOUNT_ACTIVATED' });
  const repeatedActivation = await subRepo.transaction((tx) => activateOwnerTrialIfEligibleTx(tx, {
    organizationId: 10, actorUserId: 101, actorName: 'Sunrise Owner', now: t0,
  }));
  assert.equal(repeatedActivation.activatedTrial, false);
  assert.equal(store.cohortCounter, 1);
  assert.equal(store.cohorts.size, 1);

  // Pilot org stays PILOT on owner activation
  const activation11 = await subRepo.transaction((tx) =>
    activateOwnerTrialIfEligibleTx(tx, {
      organizationId: 11,
      actorUserId: 102,
      actorName: 'Pilot Owner',
      now: t0,
    })
  );
  assert.equal(activation11.activatedTrial, false);
  assert.equal(activation11.organization.subscriptionStatus, 'PILOT');
  assert.equal(activation11.organization.pilotEntitlement, true);
  assert.equal(store.cohorts.has(11), false);

  // Extend trial by 7 days
  const extended = await extendTrial(
    {
      organizationId: 10,
      additionalDays: 7,
      reason: 'Customer requested extra setup week.',
      actor: ADMIN_ACTOR,
      now: new Date('2026-12-10T10:00:00Z'),
    },
    subRepo
  );
  assert.equal(extended.organization.trialEndsAt?.toISOString(), '2027-01-07T10:00:00.000Z');

  // Expire trials after the fixed trial plus approved administrative extension.
  const expiredCount = await expireOrganizationTrials(new Date('2027-01-08T00:00:00Z'), {
    repository: subRepo,
  });
  assert.equal(expiredCount, 1);
  assert.equal(store.orgs.get(10)!.subscriptionStatus, 'EXPIRED');
  assert.equal(
    resolveSubscriptionAccess(store.orgs.get(10)!, new Date('2027-01-08T00:00:00Z')).accessAllowed,
    false
  );

  // Convert expired trial to paid ACTIVE subscription
  const converted = await convertTrialToPaid(
    {
      organizationId: 10,
      planTier: 'STARTER',
      billingPeriod: 'MONTHLY',
      actor: ADMIN_ACTOR,
      reason: 'Paid initial monthly invoice.',
      now: new Date('2027-01-09T00:00:00Z'),
    },
    subRepo
  );
  assert.equal(converted.organization.subscriptionStatus, 'ACTIVE');
  assert.equal(converted.subscription.currentPeriodEnd?.toISOString(), '2027-02-09T00:00:00.000Z');

  // Plan upgrade STARTER -> GROWTH
  const upgraded = await changeSubscriptionPlan(
    {
      organizationId: 10,
      newPlanTier: 'GROWTH',
      reason: 'Added second property.',
      actor: ADMIN_ACTOR,
      now: new Date('2027-01-10T00:00:00Z'),
    },
    subRepo
  );
  assert.equal(upgraded.changeDirection, 'UPGRADE');
  assert.equal(upgraded.organization.planTier, 'GROWTH');

  // Renew advances from currentPeriodEnd
  const renewed = await renewSubscription(
    {
      organizationId: 10,
      billingPeriod: 'MONTHLY',
      actor: ADMIN_ACTOR,
      now: new Date('2027-02-05T00:00:00Z'),
    },
    subRepo
  );
  assert.equal(renewed.subscription.isFirstSubscription, false);
  assert.equal(renewed.subscription.currentPeriodEnd?.toISOString(), '2027-03-09T00:00:00.000Z');

  // Mark past due -> grants 7 day grace window from active settings
  const pastDue = await markSubscriptionPastDue(
    {
      organizationId: 10,
      reason: 'Renewal payment failed.',
      now: new Date('2027-03-10T00:00:00Z'),
    },
    subRepo
  );
  assert.equal(pastDue.organization.subscriptionStatus, 'PAST_DUE');
  assert.equal(pastDue.organization.graceEndsAt?.toISOString(), '2027-03-17T00:00:00.000Z');
  assert.equal(
    resolveSubscriptionAccess(pastDue.organization, new Date('2027-03-14T00:00:00Z')).accessAllowed,
    true
  );
  assert.equal(
    resolveSubscriptionAccess(pastDue.organization, new Date('2027-03-18T00:00:00Z')).accessAllowed,
    false
  );

  // Suspend -> blocks access and blocks plan changes
  const suspended = await suspendSubscription(
    {
      organizationId: 10,
      reason: 'Grace period expired without settlement.',
      actor: ADMIN_ACTOR,
      now: new Date('2027-03-18T00:00:00Z'),
    },
    subRepo
  );
  assert.equal(suspended.organization.subscriptionStatus, 'SUSPENDED');
  await assert.rejects(() =>
    changeSubscriptionPlan(
      {
        organizationId: 10,
        newPlanTier: 'ENTERPRISE',
        reason: 'Attempt upgrade while suspended',
        actor: ADMIN_ACTOR,
      },
      subRepo
    )
  );

  // Reactivate -> ACTIVE
  const reactivated = await reactivateSubscription(
    {
      organizationId: 10,
      reason: 'Payment settled manually.',
      actor: ADMIN_ACTOR,
      now: new Date('2027-03-19T00:00:00Z'),
    },
    subRepo
  );
  assert.equal(reactivated.organization.subscriptionStatus, 'ACTIVE');

  // Cancel -> CANCELLED, and invalid CANCELLED -> TRIALING is rejected
  const cancelled = await cancelSubscription(
    {
      organizationId: 10,
      reason: 'Customer closed hostel.',
      actor: ADMIN_ACTOR,
      now: new Date('2027-03-10T00:00:00Z'),
    },
    subRepo
  );
  assert.equal(cancelled.organization.subscriptionStatus, 'CANCELLED');

  await assert.rejects(
    () =>
      applyAdminSubscriptionOverride(
        {
          organizationId: 10,
          toStatus: 'TRIALING',
          reason: 'Invalid revert to trial after cancel',
          actor: ADMIN_ACTOR,
        },
        subRepo
      ),
    InvalidSubscriptionTransitionError
  );

  // Mandatory reason check on override
  await assert.rejects(() =>
    applyAdminSubscriptionOverride(
      {
        organizationId: 10,
        toStatus: 'ACTIVE',
        reason: ' ',
        actor: ADMIN_ACTOR,
      },
      subRepo
    )
  );

  // Valid admin override CANCELLED -> ACTIVE with mandatory reason
  const overridden = await applyAdminSubscriptionOverride(
    {
      organizationId: 10,
      toStatus: 'ACTIVE',
      planTier: 'ENTERPRISE',
      reason: 'Customer reopened and signed enterprise annual contract.',
      actor: ADMIN_ACTOR,
      now: new Date('2027-03-11T00:00:00Z'),
    },
    subRepo
  );
  assert.equal(overridden.organization.subscriptionStatus, 'ACTIVE');
  assert.equal(overridden.organization.planTier, 'ENTERPRISE');

  const summary = await getOrganizationSubscriptionSummary(10, subRepo, new Date('2027-03-11T00:00:00Z'));
  assert.equal(summary.access.accessAllowed, true);
  assert.ok(summary.recentEvents.length >= 9);

  // Verify startTrialForOrganization rejects restarting trial on an ACTIVE org
  await assert.rejects(
    () =>
      startTrialForOrganization(
        {
          organizationId: 10,
          activationEvent: 'OWNER_ACCOUNT_ACTIVATED',
        },
        subRepo
      ),
    /trial has already been started/i
  );
});
