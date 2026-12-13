import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { createAuthTestDatabasePool } from '../db/authTestConnection.ts';
import { parseAuthTestDatabaseUrl } from '../db/authTestDatabase.ts';
import type { SubscriptionRepository } from './subscriptions.ts';

const testName = 'PostgreSQL subscription STANDARD cohort allocation';
const databaseUrl = process.env.PGDESK_AUTH_TEST_DATABASE_URL;
const cohortDatabaseName = 'pgmantra_cohort_test';
const authDatabaseName = 'pgmantra_auth_test';

if (!databaseUrl) {
  test(testName, { skip: 'Set PGDESK_AUTH_TEST_DATABASE_URL to an approved, migrated local auth-test database.' }, () => {});
} else {
  const target = parseAuthTestDatabaseUrl(databaseUrl);
  if (
    !target ||
    !(
      (target.databaseName === authDatabaseName && process.env.PGDESK_AUTH_TEST_DISPOSABLE_DATABASE === undefined) ||
      (target.databaseName === cohortDatabaseName &&
        process.env.PGDESK_AUTH_TEST_DISPOSABLE_DATABASE === cohortDatabaseName)
    ) ||
    target.username !== 'pgmantra_test_user' ||
    target.port !== 5432 ||
    !['localhost', '127.0.0.1', '::1'].includes(target.host)
  ) {
    throw new Error('Subscription integration tests require the approved local auth-test database target.');
  }
  if (process.env.NODE_ENV?.trim() === 'production') {
    throw new Error('Subscription integration tests cannot run with NODE_ENV=production.');
  }

  const pool = createAuthTestDatabasePool();
  const previousPool = Reflect.get(globalThis, '_postgresPool');
  if (!Reflect.set(globalThis, '_postgresPool', pool)) {
    throw new Error('Unable to configure the isolated authentication test database pool.');
  }

  const organizationIds: number[] = [];
  const userIds: number[] = [];
  const nonce = randomUUID();
  let canRunPersistentConcurrencyCases = false;
  let concurrencySkipReason = '';
  let sameOrganizationConcurrencyPassed = false;

  const [{ db, schema }, { createDbSubscriptionTx, startTrialForOrganization, applyAdminSubscriptionOverride }] =
    await Promise.all([import('../db/index.ts'), import('./subscriptions.ts')]);

  const rollbackSentinel = Symbol('rollback cohort integration transaction');

  async function runAndRollback<T>(
    operation: (repository: SubscriptionRepository) => Promise<T>,
    inspect: (transaction: Parameters<Parameters<typeof db.transaction>[0]>[0], result: T) => Promise<void>
  ): Promise<T> {
    let result: T | undefined;
    let rolledBack = false;
    try {
      await db.transaction(async (transaction) => {
        const repository: SubscriptionRepository = {
          transaction: (callback) => callback(createDbSubscriptionTx(transaction)),
        };
        result = await operation(repository);
        await inspect(transaction, result);
        throw rollbackSentinel;
      });
    } catch (error) {
      if (error !== rollbackSentinel) throw error;
      rolledBack = true;
    }
    assert.equal(rolledBack, true, 'test transaction must be rolled back after assertions');
    assert.notEqual(result, undefined);
    return result as T;
  }

  async function createOrganization(label: string, classification: 'CUSTOMER' | 'PILOT'): Promise<number> {
    const result = await pool.query<{ id: number }>(
      `INSERT INTO organizations (
         name, slug, commercial_classification, subscription_status, pilot_entitlement
       ) VALUES ($1, $2, $3, 'PILOT', $4)
       RETURNING id`,
      [
        `Cohort Integration ${label} ${nonce}`,
        `cohort-it-${label.toLowerCase()}-${nonce}`,
        classification,
        classification === 'PILOT',
      ]
    );
    const id = result.rows[0]?.id;
    assert.ok(id, 'fixture organization should be created');
    organizationIds.push(id);
    return id;
  }

  async function currentCounter(): Promise<number | null> {
    const result = await pool.query<{ last_position: number }>(
      `SELECT last_position FROM standard_customer_cohort_counters WHERE cohort_key = 'STANDARD'`
    );
    return result.rows[0]?.last_position ?? null;
  }

  async function cohortFor(organizationId: number) {
    const result = await pool.query<{
      cohort_position: number;
      assigned_platform_fee_paise: string;
      assignment_event: string;
      pricing_policy_version: string;
    }>(
      `SELECT cohort_position, assigned_platform_fee_paise::text, assignment_event, pricing_policy_version
       FROM organization_standard_cohorts WHERE organization_id = $1`,
      [organizationId]
    );
    return result.rows;
  }

  async function countFor(table: 'subscriptions' | 'subscription_events' | 'audit_logs', organizationId: number, condition?: string) {
    const result = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM ${table} WHERE organization_id = $1${condition ? ` AND ${condition}` : ''}`,
      [organizationId]
    );
    return result.rows[0]!.count;
  }

  before(async () => {
    const identity = await pool.query<{
      host: string | null;
      port: number | null;
      database: string;
      role: string;
    }>(
      `SELECT host(inet_server_addr()) AS host, inet_server_port() AS port,
              current_database() AS database, current_user AS role`
    );
    const connected = identity.rows[0];
    assert.ok(connected, 'database identity query should return a row');
    assert.ok(['127.0.0.1', '::1'].includes(connected.host ?? ''), 'connected server must be loopback');
    assert.equal(connected.port, 5432);
    assert.equal(connected.database, target.databaseName);
    assert.equal(connected.role, 'pgmantra_test_user');

    const baseline = await pool.query<{
      fixture_assignment_organization_count: number;
      assignment_count: number;
      counter_position: number | null;
      baseline_assignments: Array<{
        organizationId: number;
        organizationName: string;
        cohortPosition: number | null;
        assignmentEvent: string | null;
        feePaise: string | null;
      }>;
    }>(
      `SELECT
         (SELECT count(*)::int
          FROM public.organizations o
          JOIN public.organization_standard_cohorts c ON c.organization_id = o.id
          WHERE o.name LIKE 'Cohort Integration %') AS fixture_assignment_organization_count,
         (SELECT count(*)::int FROM public.organization_standard_cohorts) AS assignment_count,
         (SELECT last_position FROM public.standard_customer_cohort_counters WHERE cohort_key = 'STANDARD') AS counter_position,
         COALESCE((
           SELECT json_agg(json_build_object(
             'organizationId', o.id,
             'organizationName', o.name,
             'cohortPosition', c.cohort_position,
             'assignmentEvent', c.assignment_event,
             'feePaise', c.assigned_platform_fee_paise::text
           ) ORDER BY c.cohort_position)
           FROM public.organizations o
           JOIN public.organization_standard_cohorts c ON c.organization_id = o.id
           WHERE o.name LIKE 'Cohort Integration %'
         ), '[]'::json) AS baseline_assignments`
    );
    const cohortBaseline = baseline.rows[0];
    const baselineAssignments = cohortBaseline?.baseline_assignments ?? [];
    const assignmentEventCounts = baselineAssignments.reduce(
      (counts, assignment) => {
        if (assignment.assignmentEvent === 'OWNER_ACCOUNT_ACTIVATED') counts.ownerActivated += 1;
        if (assignment.assignmentEvent === 'PILOT_CONVERTED_TO_CUSTOMER') counts.pilotConverted += 1;
        return counts;
      },
      { ownerActivated: 0, pilotConverted: 0 }
    );
    const matchesKnownBaseline = Boolean(
      cohortBaseline &&
      cohortBaseline.fixture_assignment_organization_count === 4 &&
      cohortBaseline.assignment_count === 4 &&
      cohortBaseline.counter_position === 4 &&
      baselineAssignments.length === 4 &&
      baselineAssignments.every((assignment, index) =>
        assignment.cohortPosition === index + 1 &&
        assignment.feePaise === '5000'
      ) &&
      assignmentEventCounts.ownerActivated === 3 &&
      assignmentEventCounts.pilotConverted === 1 &&
      baselineAssignments.every((assignment) => assignment.organizationId > 0 && assignment.organizationName.startsWith('Cohort Integration '))
    );
    canRunPersistentConcurrencyCases = target.databaseName === cohortDatabaseName && matchesKnownBaseline;
    concurrencySkipReason = target.databaseName !== cohortDatabaseName
      ? 'Run only on the separately opted-in pgmantra_cohort_test disposable database.'
      : 'The immutable cohort baseline must contain exactly four Cohort Integration organizations at positions 1–4, the expected assignment events, 5000 paise fees, and counter position 4.';
  });

  after(async () => {
    try {
      const assigned = organizationIds.length
        ? await pool.query<{ organization_id: number }>(
            'SELECT organization_id FROM organization_standard_cohorts WHERE organization_id = ANY($1::int[])',
            [organizationIds]
          )
        : { rows: [] };
      const immutableOrganizationIds = new Set(assigned.rows.map((row) => row.organization_id));
      const cleanupOrganizationIds = organizationIds.filter((id) => !immutableOrganizationIds.has(id));
      if (cleanupOrganizationIds.length) {
        await pool.query('DELETE FROM audit_logs WHERE organization_id = ANY($1::int[])', [cleanupOrganizationIds]);
        await pool.query('DELETE FROM subscription_events WHERE organization_id = ANY($1::int[])', [cleanupOrganizationIds]);
        await pool.query('DELETE FROM subscriptions WHERE organization_id = ANY($1::int[])', [cleanupOrganizationIds]);
      }
      if (userIds.length) {
        await pool.query('DELETE FROM user_sessions WHERE user_id = ANY($1::int[])', [userIds]);
        await pool.query('DELETE FROM users WHERE id = ANY($1::int[])', [userIds]);
      }
      if (cleanupOrganizationIds.length) {
        await pool.query('DELETE FROM organizations WHERE id = ANY($1::int[])', [cleanupOrganizationIds]);
      }
    } finally {
      await pool.end();
      if (previousPool === undefined) Reflect.deleteProperty(globalThis, '_postgresPool');
      else Reflect.set(globalThis, '_postgresPool', previousPool);
    }
  });

  test(
    'concurrent activation of the same organization creates one trial and cohort assignment',
    { timeout: 60_000 },
    async (context) => {
      if (!canRunPersistentConcurrencyCases) {
        context.skip(concurrencySkipReason);
        return;
      }
      const organizationId = await createOrganization('same-org', 'CUSTOMER');
      const now = new Date('2026-11-15T12:00:00.000Z');
      const results = await Promise.allSettled([
        startTrialForOrganization({ organizationId, activationEvent: 'OWNER_ACCOUNT_ACTIVATED', now }),
        startTrialForOrganization({ organizationId, activationEvent: 'OWNER_ACCOUNT_ACTIVATED', now }),
      ]);
      assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
      const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      assert.ok(rejected);
      assert.ok(['TRIAL_ALREADY_STARTED', 'COHORT_NOT_ELIGIBLE'].includes(rejected.reason?.code));
      assert.equal((await cohortFor(organizationId)).length, 1);
      assert.equal(await countFor('subscriptions', organizationId), 1);
      assert.equal(await countFor('subscription_events', organizationId, "event_type = 'TRIAL_STARTED'"), 1);
      assert.equal(await countFor('audit_logs', organizationId, "action = 'SUBSCRIPTION_TRIAL_STARTED'"), 1);
      const organization = await pool.query<{ trial_started_at: Date | null }>(
        'SELECT trial_started_at FROM organizations WHERE id = $1', [organizationId]
      );
      assert.ok(organization.rows[0]?.trial_started_at);
      sameOrganizationConcurrencyPassed = true;
    }
  );

  test(
    'concurrent separate organizations receive distinct sequential cohort positions and correct fees',
    { timeout: 60_000 },
    async (context) => {
      if (!canRunPersistentConcurrencyCases) {
        context.skip(concurrencySkipReason);
        return;
      }
      if (!sameOrganizationConcurrencyPassed) {
        context.skip('The same-organization concurrency scenario must pass first in this baseline run.');
        return;
      }
      const organizationA = await createOrganization('parallel-a', 'CUSTOMER');
      const organizationB = await createOrganization('parallel-b', 'CUSTOMER');
      const startingCounter = await currentCounter();
      const startingPosition = startingCounter ?? 0;
      const now = new Date('2026-11-16T12:00:00.000Z');
      await Promise.all([
        startTrialForOrganization({ organizationId: organizationA, activationEvent: 'OWNER_ACCOUNT_ACTIVATED', now }),
        startTrialForOrganization({ organizationId: organizationB, activationEvent: 'OWNER_ACCOUNT_ACTIVATED', now }),
      ]);
      const assignmentsA = await cohortFor(organizationA);
      const assignmentsB = await cohortFor(organizationB);
      assert.equal(assignmentsA.length, 1);
      assert.equal(assignmentsB.length, 1);
      const [assignmentA] = assignmentsA;
      const [assignmentB] = assignmentsB;
      assert.notEqual(assignmentA!.cohort_position, assignmentB!.cohort_position);
      assert.deepEqual(
        [assignmentA!.cohort_position, assignmentB!.cohort_position].sort((a, b) => a - b),
        [startingPosition + 1, startingPosition + 2]
      );
      for (const assignment of [assignmentA!, assignmentB!]) {
        assert.equal(assignment.assigned_platform_fee_paise, assignment.cohort_position <= 100 ? '5000' : '10000');
        assert.equal(assignment.assignment_event, 'OWNER_ACCOUNT_ACTIVATED');
        assert.equal(assignment.pricing_policy_version, 'STANDARD_COHORT_V1');
      }
      assert.equal(await currentCounter(), startingPosition + 2);
      for (const organizationId of [organizationA, organizationB]) {
        assert.equal(await countFor('subscriptions', organizationId), 1);
        assert.equal(await countFor('subscription_events', organizationId, "event_type = 'TRIAL_STARTED'"), 1);
      }
    }
  );

  test('a transaction failure after cohort allocation rolls back the assignment and counter increment', { timeout: 60_000 }, async () => {
    const organizationId = await createOrganization('rollback', 'CUSTOMER');
    const counterBefore = await currentCounter();
    const beforePosition = counterBefore ?? 0;

    await assert.rejects(
      () => startTrialForOrganization({
        organizationId,
        activationEvent: 'OWNER_ACCOUNT_ACTIVATED',
        planTier: 'INVALID_TEST_PLAN' as never,
        now: new Date('2026-11-17T12:00:00.000Z'),
      }),
      (error: { code?: string }) => error.code === 'INVALID_PLAN_TIER'
    );

    assert.equal((await cohortFor(organizationId)).length, 0);
    assert.equal(await currentCounter(), counterBefore === null ? null : beforePosition);
    assert.equal(await countFor('subscriptions', organizationId), 0);
    assert.equal(await countFor('subscription_events', organizationId), 0);
    assert.equal(await countFor('audit_logs', organizationId), 0);
    const organization = await pool.query<{ subscription_status: string; trial_started_at: Date | null }>(
      'SELECT subscription_status, trial_started_at FROM organizations WHERE id = $1', [organizationId]
    );
    assert.equal(organization.rows[0]?.subscription_status, 'PILOT');
    assert.equal(organization.rows[0]?.trial_started_at, null);
  });

  test('pilot conversion is audited, receives a 30-day trial and rejects replay', { timeout: 60_000 }, async () => {
    const organizationId = await createOrganization('pilot-conversion', 'PILOT');
    const admin = await pool.query<{ id: number }>(
      `INSERT INTO users (organization_id, name, email, role)
       VALUES ($1, $2, $3, 'ADMIN') RETURNING id`,
      [organizationId, `Cohort Test Admin ${nonce}`, `cohort-admin-${nonce}@example.test`]
    );
    const adminId = admin.rows[0]?.id;
    assert.ok(adminId);
    userIds.push(adminId);
    const now = new Date('2026-11-18T12:00:00.000Z');
    const params = {
      organizationId,
      toStatus: 'TRIALING' as const,
      convertPilotToCustomer: true,
      reason: 'Integration test pilot conversion',
      actor: { id: adminId, name: 'Cohort Integration Admin', role: 'ADMIN' },
      now,
      requestId: `cohort-replay-${nonce}`,
    };
    const counterBefore = await currentCounter();
    const converted = await runAndRollback(
      async (repository) => {
        const result = await applyAdminSubscriptionOverride(params, repository);
        assert.equal(result.organization.commercialClassification, 'CUSTOMER');
        assert.equal(result.organization.subscriptionStatus, 'TRIALING');
        assert.equal(result.organization.pilotEntitlement, false);
        assert.ok(result.organization.trialStartedAt);
        assert.ok(result.organization.trialEndsAt);
        assert.ok(result.cohortAssignment);
        await assert.rejects(
          () => applyAdminSubscriptionOverride(params, repository),
          (error: { code?: string }) => error.code === 'PILOT_CONVERSION_NOT_ELIGIBLE'
        );
        return result;
      },
      async (transaction, result) => {
        const [organization] = await transaction
          .select({ classification: schema.organizations.commercialClassification, status: schema.organizations.subscriptionStatus, pilotEntitlement: schema.organizations.pilotEntitlement })
          .from(schema.organizations)
          .where(eq(schema.organizations.id, organizationId));
        assert.equal(organization?.classification, 'CUSTOMER');
        assert.equal(organization?.status, 'TRIALING');
        assert.equal(organization?.pilotEntitlement, false);

        const [trialWindow] = await transaction
          .select({ exactlyThirtyDays: sql<boolean>`trial_ends_at - trial_started_at = interval '30 days'` })
          .from(schema.organizations)
          .where(eq(schema.organizations.id, organizationId));
        assert.equal(trialWindow?.exactlyThirtyDays, true);

        const assignments = await transaction
          .select()
          .from(schema.organizationStandardCohorts)
          .where(eq(schema.organizationStandardCohorts.organizationId, organizationId));
        assert.equal(assignments.length, 1);
        const assignment = assignments[0]!;
        assert.equal(assignment.cohortPosition, result.cohortAssignment!.cohortPosition);
        assert.equal(assignment.assignedPlatformFeePaise, result.cohortAssignment!.cohortPosition <= 100 ? 5000n : 10000n);
        assert.equal(assignment.assignmentEvent, 'PILOT_CONVERTED_TO_CUSTOMER');
        assert.equal(assignment.pricingPolicyVersion, 'STANDARD_COHORT_V1');

        const events = await transaction
          .select()
          .from(schema.subscriptionEvents)
          .where(and(eq(schema.subscriptionEvents.organizationId, organizationId), eq(schema.subscriptionEvents.eventType, 'ADMIN_OVERRIDE')));
        assert.equal(events.length, 1);
        const audits = await transaction
          .select({ action: schema.auditLogs.action })
          .from(schema.auditLogs)
          .where(and(eq(schema.auditLogs.organizationId, organizationId), inArray(schema.auditLogs.action, ['SUBSCRIPTION_ADMIN_OVERRIDE', 'ORGANIZATION_PILOT_CONVERTED_TO_CUSTOMER'])));
        assert.deepEqual(audits.map((audit) => audit.action).sort(), [
          'ORGANIZATION_PILOT_CONVERTED_TO_CUSTOMER',
          'SUBSCRIPTION_ADMIN_OVERRIDE',
        ]);
      }
    );
    assert.ok(converted.cohortAssignment);

    const organizationAfterRollback = await pool.query<{ commercial_classification: string; subscription_status: string; trial_started_at: Date | null }>(
      'SELECT commercial_classification, subscription_status, trial_started_at FROM organizations WHERE id = $1', [organizationId]
    );
    assert.equal(organizationAfterRollback.rows[0]?.commercial_classification, 'PILOT');
    assert.equal(organizationAfterRollback.rows[0]?.subscription_status, 'PILOT');
    assert.equal(organizationAfterRollback.rows[0]?.trial_started_at, null);
    assert.equal((await cohortFor(organizationId)).length, 0);
    assert.equal(await countFor('subscriptions', organizationId), 0);
    assert.equal(await countFor('subscription_events', organizationId), 0);
    assert.equal(await countFor('audit_logs', organizationId), 0);
    assert.equal(await currentCounter(), counterBefore);
  });
}
