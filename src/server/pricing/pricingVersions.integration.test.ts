import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import type { PoolClient } from 'pg';
import { createAuthTestDatabasePool } from '../../db/authTestConnection.ts';
import { parseAuthTestDatabaseUrl } from '../../db/authTestDatabase.ts';

const testName = 'PostgreSQL pricing versions enforce administrator and lifecycle invariants';
const testDatabaseUrl = process.env.PGDESK_AUTH_TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  test(testName, { skip: 'Set PGDESK_AUTH_TEST_DATABASE_URL to the isolated, migrated pgmantra_auth_test database.' }, () => {});
} else {
  const target = parseAuthTestDatabaseUrl(testDatabaseUrl);
  if (
    !target ||
    target.databaseName !== 'pgmantra_auth_test' ||
    target.username !== 'pgmantra_test_user' ||
    target.port !== 5432 ||
    !['localhost', '127.0.0.1', '::1'].includes(target.host)
  ) {
    throw new Error('Pricing integration tests are restricted to the approved local authentication test database.');
  }

  const pool = createAuthTestDatabasePool();
  after(async () => pool.end());

  async function expectSqlError(
    client: PoolClient,
    query: string,
    parameters: readonly unknown[],
    expectedCode: string
  ): Promise<void> {
    await client.query('SAVEPOINT expected_pricing_failure');
    try {
      const statement =
        parameters.length === 0 ? client.query(query) : client.query(query, [...parameters]);
      await assert.rejects(
        statement,
        (error: unknown) =>
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === expectedCode
      );
    } finally {
      await client.query('ROLLBACK TO SAVEPOINT expected_pricing_failure');
      await client.query('RELEASE SAVEPOINT expected_pricing_failure');
    }
  }

  async function insertPricingVersion(
    client: PoolClient,
    input: {
      versionId: string;
      offer: 'LAUNCH' | 'STANDARD';
      effectiveFrom: string;
      createdBy: number;
      perBedPaise?: bigint;
      utilityPaise?: bigint;
      discountBps?: number;
      inAppPaise?: bigint;
      createdAt?: string;
    }
  ): Promise<void> {
    await client.query(
      `INSERT INTO pricing_versions (
        version_id, offer, effective_from, first_property_monthly_paise,
        additional_property_monthly_paise, per_bed_monthly_paise, minimum_monthly_paise,
        annual_discount_basis_points, trial_duration_days, price_lock_months,
        whatsapp_utility_per_message_paise, whatsapp_marketing_per_message_paise,
        email_free_per_bed_per_month, in_app_per_message_paise, status,
        created_by_user_id, created_at
      ) VALUES (
        $1, $2, $3::date, 5000, 5000, $4, 9900, $5, 30,
        CASE WHEN $2 = 'LAUNCH' THEN 12 ELSE NULL END,
        $6, 135, 10, $7, 'DRAFT', $8, COALESCE($9::timestamp, now())
      )`,
      [
        input.versionId,
        input.offer,
        input.effectiveFrom,
        input.perBedPaise ?? 100n,
        input.discountBps ?? 1000,
        input.utilityPaise ?? 18n,
        input.inAppPaise ?? 0n,
        input.createdBy,
        input.createdAt ?? null,
      ]
    );
  }

  test(testName, async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['m5-2a-pricing-version-integration']);

      const nonce = randomUUID();
      await client.query(
        `INSERT INTO organizations (name, slug)
         VALUES ('Pricing Trigger Test Platform', 'pgdesk-platform')
         ON CONFLICT (slug) DO NOTHING`
      );
      const platformOrganization = await client.query<{ id: number }>(
        `SELECT id FROM organizations WHERE slug = 'pgdesk-platform'`
      );
      assert.equal(platformOrganization.rowCount, 1);
      const platformOrganizationId = platformOrganization.rows[0]!.id;

      const otherOrganization = await client.query<{ id: number }>(
        `INSERT INTO organizations (name, slug)
         VALUES ($1, $2) RETURNING id`,
        [`Pricing Trigger Test ${nonce}`, `pricing-trigger-${nonce}`]
      );
      const otherOrganizationId = otherOrganization.rows[0]!.id;

      const insertUser = async (
        organizationId: number,
        role: 'ADMIN' | 'OWNER',
        isActive: boolean,
        label: string
      ): Promise<number> => {
        const result = await client.query<{ id: number }>(
          `INSERT INTO users (organization_id, name, email, role, is_active)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [organizationId, `Pricing ${label}`, `pricing-${label}-${nonce}@example.test`, role, isActive]
        );
        return result.rows[0]!.id;
      };

      const activePlatformAdmin = await insertUser(platformOrganizationId, 'ADMIN', true, 'admin');
      const inactivePlatformAdmin = await insertUser(platformOrganizationId, 'ADMIN', false, 'inactive');
      const platformOwner = await insertUser(platformOrganizationId, 'OWNER', true, 'owner');
      const otherOrganizationAdmin = await insertUser(otherOrganizationId, 'ADMIN', true, 'other-admin');
      const effectiveDateResult = await client.query<{ effective_date: string }>(
        `SELECT (COALESCE(MAX(effective_from), DATE '2000-01-01') + 1)::text AS effective_date
         FROM pricing_versions WHERE offer = 'LAUNCH'`
      );
      const effectiveDate = effectiveDateResult.rows[0]!.effective_date;

      await expectSqlError(
        client,
        `INSERT INTO pricing_versions (version_id, offer, effective_from, first_property_monthly_paise,
          additional_property_monthly_paise, per_bed_monthly_paise, minimum_monthly_paise,
          annual_discount_basis_points, trial_duration_days, price_lock_months,
          whatsapp_utility_per_message_paise, whatsapp_marketing_per_message_paise,
          email_free_per_bed_per_month, in_app_per_message_paise, status, created_by_user_id)
         VALUES ($1, 'LAUNCH', $2::date, 5000, 5000, 100, 9900, 1000, 30, 12, 18, 135, 10, 0, 'DRAFT', $3)`,
        [`invalid-owner-${nonce}`, effectiveDate, platformOwner],
        '42501'
      );
      await expectSqlError(
        client,
        `INSERT INTO pricing_versions (version_id, offer, effective_from, first_property_monthly_paise,
          additional_property_monthly_paise, per_bed_monthly_paise, minimum_monthly_paise,
          annual_discount_basis_points, trial_duration_days, price_lock_months,
          whatsapp_utility_per_message_paise, whatsapp_marketing_per_message_paise,
          email_free_per_bed_per_month, in_app_per_message_paise, status, created_by_user_id)
         VALUES ($1, 'LAUNCH', $2::date, 5000, 5000, 100, 9900, 1000, 30, 12, 18, 135, 10, 0, 'DRAFT', $3)`,
        [`invalid-inactive-${nonce}`, effectiveDate, inactivePlatformAdmin],
        '42501'
      );
      await expectSqlError(
        client,
        `INSERT INTO pricing_versions (version_id, offer, effective_from, first_property_monthly_paise,
          additional_property_monthly_paise, per_bed_monthly_paise, minimum_monthly_paise,
          annual_discount_basis_points, trial_duration_days, price_lock_months,
          whatsapp_utility_per_message_paise, whatsapp_marketing_per_message_paise,
          email_free_per_bed_per_month, in_app_per_message_paise, status, created_by_user_id)
         VALUES ($1, 'LAUNCH', $2::date, 5000, 5000, 100, 9900, 1000, 30, 12, 18, 135, 10, 0, 'DRAFT', $3)`,
        [`invalid-org-${nonce}`, effectiveDate, otherOrganizationAdmin],
        '42501'
      );

      const draftVersionId = `pricing-draft-${nonce}`;
      await insertPricingVersion(client, {
        versionId: draftVersionId,
        offer: 'LAUNCH',
        effectiveFrom: effectiveDate,
        createdBy: activePlatformAdmin,
        createdAt: '2000-01-01 00:00:00',
      });
      const creatorTimestamp = await client.query<{ database_created_time: boolean }>(
        `SELECT created_at = now() AS database_created_time
         FROM pricing_versions WHERE version_id = $1`,
        [draftVersionId]
      );
      assert.equal(creatorTimestamp.rows[0]!.database_created_time, true);

      await expectSqlError(
        client,
        `UPDATE pricing_versions SET created_at = '2001-01-01 00:00:00'
         WHERE version_id = $1`,
        [draftVersionId],
        '55000'
      );
      await expectSqlError(
        client,
        `UPDATE pricing_versions SET created_by_user_id = $2 WHERE version_id = $1`,
        [draftVersionId, platformOwner],
        '55000'
      );
      await expectSqlError(
        client,
        `UPDATE pricing_versions SET status = 'RETIRED' WHERE version_id = $1`,
        [draftVersionId],
        '55000'
      );
      await client.query(
        `UPDATE pricing_versions SET per_bed_monthly_paise = 125 WHERE version_id = $1 AND status = 'DRAFT'`,
        [draftVersionId]
      );

      await expectSqlError(
        client,
        `INSERT INTO pricing_versions (
          version_id, offer, effective_from, first_property_monthly_paise,
          additional_property_monthly_paise, per_bed_monthly_paise, minimum_monthly_paise,
          annual_discount_basis_points, trial_duration_days, price_lock_months,
          whatsapp_utility_per_message_paise, whatsapp_marketing_per_message_paise,
          email_free_per_bed_per_month, in_app_per_message_paise, status, created_by_user_id
        ) VALUES ($1, 'LAUNCH', $2::date, 5000, 5000, 100, 9900, 1000, 30, 12, 18, 135, 10, 0, 'PUBLISHED', $3)`,
        [`direct-published-insert-${nonce}`, effectiveDate, activePlatformAdmin],
        '55000'
      );

      for (const publisherId of [
        platformOwner,
        inactivePlatformAdmin,
        otherOrganizationAdmin,
      ]) {
        await expectSqlError(
          client,
          `UPDATE pricing_versions
           SET status = 'PUBLISHED', published_by_user_id = $2
           WHERE version_id = $1`,
          [draftVersionId, publisherId],
          '42501'
        );
      }

      await client.query(
        `UPDATE pricing_versions
         SET status = 'PUBLISHED', published_by_user_id = $2
         WHERE version_id = $1`,
        [draftVersionId, activePlatformAdmin]
      );
      const publicationMetadata = await client.query<{
        publisher_is_correct: boolean;
        timestamp_is_database_set: boolean;
      }>(
        `SELECT published_by_user_id = $2 AS publisher_is_correct,
          published_at = now() AS timestamp_is_database_set
         FROM pricing_versions WHERE version_id = $1`,
        [draftVersionId, activePlatformAdmin]
      );
      assert.equal(publicationMetadata.rows[0]!.publisher_is_correct, true);
      assert.equal(publicationMetadata.rows[0]!.timestamp_is_database_set, true);

      await expectSqlError(
        client,
        `UPDATE pricing_versions SET per_bed_monthly_paise = 126 WHERE version_id = $1`,
        [draftVersionId],
        '55000'
      );
      await expectSqlError(
        client,
        `UPDATE pricing_versions SET published_by_user_id = $2 WHERE version_id = $1`,
        [draftVersionId, platformOwner],
        '55000'
      );
      await expectSqlError(
        client,
        `UPDATE pricing_versions SET published_at = '2001-01-01 00:00:00'
         WHERE version_id = $1`,
        [draftVersionId],
        '55000'
      );
      await expectSqlError(
        client,
        `UPDATE pricing_versions SET status = 'DRAFT' WHERE version_id = $1`,
        [draftVersionId],
        '55000'
      );
      await expectSqlError(
        client,
        `DELETE FROM pricing_versions WHERE version_id = $1`,
        [draftVersionId],
        '55000'
      );

      await client.query(
        `UPDATE pricing_versions SET status = 'RETIRED' WHERE version_id = $1`,
        [draftVersionId]
      );
      await expectSqlError(
        client,
        `UPDATE pricing_versions SET minimum_monthly_paise = 10000 WHERE version_id = $1`,
        [draftVersionId],
        '55000'
      );
      await expectSqlError(
        client,
        `UPDATE pricing_versions SET status = 'PUBLISHED' WHERE version_id = $1`,
        [draftVersionId],
        '55000'
      );
      await expectSqlError(
        client,
        `UPDATE pricing_versions SET status = 'DRAFT' WHERE version_id = $1`,
        [draftVersionId],
        '55000'
      );
      await expectSqlError(
        client,
        `DELETE FROM pricing_versions WHERE version_id = $1`,
        [draftVersionId],
        '55000'
      );
      await expectSqlError(client, 'TRUNCATE TABLE pricing_versions', [], '55000');

      const standardVersionId = `pricing-standard-${nonce}`;
      await insertPricingVersion(client, {
        versionId: standardVersionId,
        offer: 'STANDARD',
        effectiveFrom: effectiveDate,
        createdBy: activePlatformAdmin,
      });
      await expectSqlError(
        client,
        `INSERT INTO pricing_versions (version_id, offer, effective_from, first_property_monthly_paise,
          additional_property_monthly_paise, per_bed_monthly_paise, minimum_monthly_paise,
          annual_discount_basis_points, trial_duration_days, price_lock_months,
          whatsapp_utility_per_message_paise, whatsapp_marketing_per_message_paise,
          email_free_per_bed_per_month, in_app_per_message_paise, status, created_by_user_id)
         VALUES ($1, 'LAUNCH', $2::date, 5000, 5000, 100, 9900, 1000, 30, 12, 18, 135, 10, 0, 'DRAFT', $3)`,
        [`duplicate-date-${nonce}`, effectiveDate, activePlatformAdmin],
        '23505'
      );

      await expectSqlError(
        client,
        `INSERT INTO pricing_versions (version_id, offer, effective_from, first_property_monthly_paise,
          additional_property_monthly_paise, per_bed_monthly_paise, minimum_monthly_paise,
          annual_discount_basis_points, trial_duration_days, price_lock_months,
          whatsapp_utility_per_message_paise, whatsapp_marketing_per_message_paise,
          email_free_per_bed_per_month, in_app_per_message_paise, status, created_by_user_id)
         VALUES ($1, 'LAUNCH', ($2::date + 1), 5000, 5000, -1, 9900, 1000, 30, 12, 18, 135, 10, 0, 'DRAFT', $3)`,
        [`negative-money-${nonce}`, effectiveDate, activePlatformAdmin],
        '23514'
      );
      await expectSqlError(
        client,
        `INSERT INTO pricing_versions (version_id, offer, effective_from, first_property_monthly_paise,
          additional_property_monthly_paise, per_bed_monthly_paise, minimum_monthly_paise,
          annual_discount_basis_points, trial_duration_days, price_lock_months,
          whatsapp_utility_per_message_paise, whatsapp_marketing_per_message_paise,
          email_free_per_bed_per_month, in_app_per_message_paise, status, created_by_user_id)
         VALUES ($1, 'LAUNCH', ($2::date + 2), 5000, 5000, 100, 9900, 10001, 30, 12, 18, 135, 10, 0, 'DRAFT', $3)`,
        [`invalid-discount-${nonce}`, effectiveDate, activePlatformAdmin],
        '23514'
      );

      await expectSqlError(
        client,
        `INSERT INTO pricing_versions (version_id, offer, effective_from, first_property_monthly_paise,
          additional_property_monthly_paise, per_bed_monthly_paise, minimum_monthly_paise,
          annual_discount_basis_points, trial_duration_days, price_lock_months,
          whatsapp_utility_per_message_paise, whatsapp_marketing_per_message_paise,
          email_free_per_bed_per_month, in_app_per_message_paise, status, created_by_user_id)
         VALUES ($1, 'LAUNCH', ($2::date + 3), 5000, 5000, 100, 9900, 1000, 30, 12, 18, 135, 10, 1, 'DRAFT', $3)`,
        [`nonzero-inapp-${nonce}`, effectiveDate, activePlatformAdmin],
        '23514'
      );
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
}
