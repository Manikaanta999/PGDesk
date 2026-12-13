import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { CommerceOutbox } from './notificationCommerce.ts';
import { createAuthTestDatabasePool } from '../db/authTestConnection.ts';
import { parseAuthTestDatabaseUrl } from '../db/authTestDatabase.ts';

const testName = 'notification campaign concurrency, stale quote and settlement PostgreSQL integration';
const databaseUrl = process.env.PGDESK_AUTH_TEST_DATABASE_URL;
const databaseName = 'pgmantra_cohort_test';

if (!databaseUrl) {
  test(testName, { skip: 'Set the explicitly opted-in pgmantra_cohort_test database URL.' }, () => {});
} else {
  const target = parseAuthTestDatabaseUrl(databaseUrl);
  if (
    !target ||
    target.databaseName !== databaseName ||
    process.env.PGDESK_AUTH_TEST_DISPOSABLE_DATABASE !== databaseName ||
    target.host !== '127.0.0.1' ||
    target.port !== 5432 ||
    target.username !== 'pgmantra_test_user' ||
    process.env.PGDESK_AUTH_TEST_CONNECTION_MODE !== 'local-no-tls' ||
    process.env.PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL !== 'true' ||
    process.env.NODE_ENV?.trim().toLowerCase() === 'production'
  ) {
    throw new Error('Campaign settlement integration tests require the explicitly opted-in local cohort test database.');
  }

  const pool = createAuthTestDatabasePool();
  const previousPool = Reflect.get(globalThis, '_postgresPool');
  if (!Reflect.set(globalThis, '_postgresPool', pool)) {
    throw new Error('Unable to configure the isolated campaign settlement test database.');
  }

  const nonce = randomUUID();
  let organizationId: number | undefined;
  let ownerId: number | undefined;
  let propertyId: number | undefined;
  let pricingRuleId: number | undefined;
  const tenantIds: number[] = [];
  const invoiceIds: number[] = [];

  const [{ db, schema }, { previewRentReminderCampaign, confirmRentReminderCampaign }, { finalizeNotificationOutcomeTx }] =
    await Promise.all([
      import('../db/index.ts'),
      import('./notificationCampaignService.ts'),
      import('./notificationCommerce.ts'),
    ]);

  const now = new Date(Date.now() + 60_000);

  function shiftDate(date: Date, days: number): string {
    const shifted = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
    return shifted.toISOString().slice(0, 10);
  }

  before(async () => {
    const identity = await pool.query<{ database: string; username: string; host: string; port: number }>(
      `SELECT current_database() AS database, current_user AS username,
              host(inet_server_addr()) AS host, inet_server_port() AS port`
    );
    assert.deepEqual(identity.rows[0], {
      database: databaseName,
      username: 'pgmantra_test_user',
      host: '127.0.0.1',
      port: 5432,
    });

    const organization = await pool.query<{ id: number }>(
      `INSERT INTO organizations (
         name, slug, commercial_classification, plan_tier,
         subscription_status, pilot_entitlement
       ) VALUES ($1, $2, 'TEST', 'STANDARD', 'ACTIVE', false)
       RETURNING id`,
      [`Campaign Settlement ${nonce}`, `campaign-settlement-${nonce}`]
    );
    organizationId = organization.rows[0]?.id;
    assert.ok(organizationId);

    const owner = await pool.query<{ id: number }>(
      `INSERT INTO users (organization_id, name, email, role)
       VALUES ($1, $2, $3, 'OWNER') RETURNING id`,
      [organizationId, `Campaign Owner ${nonce}`, `campaign-owner-${nonce}@example.test`]
    );
    ownerId = owner.rows[0]?.id;
    assert.ok(ownerId);

    const activationAt = new Date(now.getTime() - 2 * 86_400_000);
    const property = await pool.query<{ id: number }>(
      `INSERT INTO properties (
         organization_id, name, slug, address, city, contact_phone,
         automation_enabled, logbook_activated_at, logbook_activated_by_user_id
       ) VALUES ($1, $2, $3, 'Test address', 'Test city', '9999999999', true, $4, $5)
       RETURNING id`,
      [organizationId, `Campaign Property ${nonce}`, `campaign-property-${nonce}`, activationAt, ownerId]
    );
    propertyId = property.rows[0]?.id;
    assert.ok(propertyId);

    const tenantIdsForInvoices: number[] = [];
    const dueDate = shiftDate(now, 3);
    const invoiceCreatedAt = new Date(now.getTime() - 86_400_000);
    const periodStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-01`;
    const periodEnd = shiftDate(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)), 0);
    for (let index = 0; index < 3; index += 1) {
      const tenant = await pool.query<{ id: number }>(
        `INSERT INTO tenants (
           organization_id, property_id, name, email, email_notification_consent,
           email_notification_consent_at, join_date, monthly_rent
         ) VALUES ($1, $2, $3, $4, true, $5, $6, 18000)
         RETURNING id`,
        [
          organizationId,
          propertyId,
          `Campaign Tenant ${index + 1} ${nonce}`,
          `campaign-tenant-${index + 1}-${nonce}@example.test`,
          activationAt,
          shiftDate(now, -30),
        ]
      );
      const tenantId = tenant.rows[0]?.id;
      assert.ok(tenantId);
      tenantIds.push(tenantId);
      tenantIdsForInvoices.push(tenantId);

      const invoice = await pool.query<{ id: number }>(
        `INSERT INTO invoices (
           organization_id, property_id, tenant_id, invoice_number,
           period_month, period_year, period_start, period_end,
           amount, paid_amount, source, due_date, status, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 18000, 0, 'NORMAL', $9, 'UNPAID', $10, $10)
         RETURNING id`,
        [
          organizationId,
          propertyId,
          tenantId,
          `CAMPAIGN-${index + 1}-${nonce}`,
          now.getUTCMonth() + 1,
          now.getUTCFullYear(),
          periodStart,
          periodEnd,
          dueDate,
          invoiceCreatedAt,
        ]
      );
      const invoiceId = invoice.rows[0]?.id;
      assert.ok(invoiceId);
      invoiceIds.push(invoiceId);
    }
    assert.equal(tenantIdsForInvoices.length, 3);

    const rule = await pool.query<{ id: number }>(
      `INSERT INTO notification_pricing_rules (
         organization_id, provider, channel, message_category, funding_source,
         unit_cost_paise, customer_charge_paise, included_allowance_per_month,
         free_quota_per_bed_per_month, overage_pricing_confirmed, effective_from,
         is_active, created_by_user_id
       ) VALUES ($1, 'RESEND', 'EMAIL', 'RENT_REMINDER', 'OWNER',
                 10, 100, 0, 0, true, $2, true, $3)
       RETURNING id`,
      [organizationId, new Date(now.getTime() - 86_400_000), ownerId]
    );
    pricingRuleId = rule.rows[0]?.id;
    assert.ok(pricingRuleId);

    await pool.query(
      `INSERT INTO owner_wallets (organization_id, balance_paise, reserved_balance_paise, status)
       VALUES ($1, 300, 0, 'ACTIVE')`,
      [organizationId]
    );
  });

  after(async () => {
    try {
      if (organizationId !== undefined) {
        await pool.query(
          `DELETE FROM notification_campaign_recipients
           WHERE campaign_id IN (
             SELECT id FROM notification_campaigns WHERE organization_id = $1
           )`,
          [organizationId]
        );
        await pool.query('DELETE FROM notification_campaigns WHERE organization_id = $1', [organizationId]);
        await pool.query('DELETE FROM notification_delivery_reservations WHERE organization_id = $1', [organizationId]);
        await pool.query('DELETE FROM notification_usage_ledger WHERE organization_id = $1', [organizationId]);
        await pool.query('DELETE FROM wallet_transactions WHERE organization_id = $1', [organizationId]);
        await pool.query('DELETE FROM notification_outbox WHERE organization_id = $1', [organizationId]);
        await pool.query('DELETE FROM notification_pricing_rules WHERE organization_id = $1', [organizationId]);
        await pool.query('DELETE FROM audit_logs WHERE organization_id = $1', [organizationId]);
        await pool.query('DELETE FROM invoices WHERE organization_id = $1', [organizationId]);
        await pool.query('DELETE FROM tenants WHERE organization_id = $1', [organizationId]);
        await pool.query('DELETE FROM owner_wallets WHERE organization_id = $1', [organizationId]);
        await pool.query('DELETE FROM properties WHERE organization_id = $1', [organizationId]);
      }
      if (ownerId !== undefined) {
        await pool.query('DELETE FROM user_sessions WHERE user_id = $1', [ownerId]);
        await pool.query('DELETE FROM users WHERE id = $1', [ownerId]);
      }
      if (organizationId !== undefined) {
        await pool.query('DELETE FROM organizations WHERE id = $1', [organizationId]);
      }
    } finally {
      await pool.end();
      if (previousPool === undefined) Reflect.deleteProperty(globalThis, '_postgresPool');
      else Reflect.set(globalThis, '_postgresPool', previousPool);
    }
  });

  test(testName, { timeout: 90_000 }, async () => {
    assert.ok(organizationId);
    assert.ok(ownerId);
    assert.ok(propertyId);
    assert.ok(pricingRuleId);
    const orgId = organizationId;
    const actorId = ownerId;
    assert.equal(tenantIds.length, 3);
    assert.equal(invoiceIds.length, 3);

    const stalePreview = await previewRentReminderCampaign({
      organizationId,
      actorUserId: ownerId,
      channel: 'EMAIL',
      idempotencyKey: `campaign-stale-${nonce}`,
      now,
    });
    const alteredInvoiceId = invoiceIds[0];
    assert.ok(alteredInvoiceId);
    await pool.query('UPDATE invoices SET amount = amount + 1 WHERE id = $1 AND organization_id = $2', [alteredInvoiceId, organizationId]);
    await assert.rejects(
      () => confirmRentReminderCampaign({
        organizationId: orgId,
        actorUserId: actorId,
        campaignId: stalePreview.campaign.id,
        recipientSnapshotHash: stalePreview.campaign.recipientSnapshotHash,
        now,
      }),
      (error: { code?: string }) => error.code === 'CAMPAIGN_SNAPSHOT_CHANGED'
    );
    await pool.query('UPDATE invoices SET amount = amount - 1 WHERE id = $1 AND organization_id = $2', [alteredInvoiceId, organizationId]);

    const preview = await previewRentReminderCampaign({
      organizationId,
      actorUserId: ownerId,
      channel: 'EMAIL',
      idempotencyKey: `campaign-settlement-${nonce}`,
      now,
    });
    assert.equal(preview.campaign.recipientCount, 3);
    assert.equal(preview.campaign.customerChargePaise, '300');
    assert.equal(preview.campaign.providerCostPaise, '30');

    const competingPreview = await previewRentReminderCampaign({
      organizationId,
      actorUserId: ownerId,
      channel: 'EMAIL',
      idempotencyKey: `campaign-competing-${nonce}`,
      now,
    });
    assert.equal(competingPreview.campaign.customerChargePaise, '300');

    const competingConfirmations = await Promise.allSettled([
      confirmRentReminderCampaign({
        organizationId,
        actorUserId: ownerId,
        campaignId: preview.campaign.id,
        recipientSnapshotHash: preview.campaign.recipientSnapshotHash,
        now,
      }),
      confirmRentReminderCampaign({
        organizationId,
        actorUserId: ownerId,
        campaignId: competingPreview.campaign.id,
        recipientSnapshotHash: competingPreview.campaign.recipientSnapshotHash,
        now,
      }),
    ]);
    const successfulConfirmationIndex = competingConfirmations.findIndex((result) => result.status === 'fulfilled');
    assert.notEqual(successfulConfirmationIndex, -1);
    assert.equal(competingConfirmations.filter((result) => result.status === 'fulfilled').length, 1);
    const rejectedConfirmation = competingConfirmations.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    assert.ok(rejectedConfirmation);
    assert.ok([
      'INSUFFICIENT_WALLET_BALANCE',
      'CAMPAIGN_ALLOWANCE_CHANGED',
      'REMINDER_ALREADY_QUEUED',
    ].includes(rejectedConfirmation.reason?.code));
    const activePreview = successfulConfirmationIndex === 0 ? preview : competingPreview;
    const confirmedResult = competingConfirmations[successfulConfirmationIndex];
    assert.ok(confirmedResult && confirmedResult.status === 'fulfilled');
    const confirmed = confirmedResult.value;
    assert.equal(confirmed.idempotentReplay, false);
    assert.equal(confirmed.campaign.status, 'CONFIRMED');

    const walletAfterConfirm = await pool.query<{ balance: string; reserved: string }>(
      'SELECT balance_paise::text AS balance, reserved_balance_paise::text AS reserved FROM owner_wallets WHERE organization_id = $1',
      [organizationId]
    );
    assert.equal(walletAfterConfirm.rows[0]?.balance, '300');
    assert.equal(walletAfterConfirm.rows[0]?.reserved, '300');

    const [outboxCountBeforeReplay, reservationCountBeforeReplay] = await Promise.all([
      pool.query<{ count: string }>('SELECT count(*)::text AS count FROM notification_outbox WHERE organization_id = $1', [organizationId]),
      pool.query<{ count: string }>('SELECT count(*)::text AS count FROM notification_delivery_reservations WHERE organization_id = $1', [organizationId]),
    ]);
    assert.equal(outboxCountBeforeReplay.rows[0]?.count, '3');
    assert.equal(reservationCountBeforeReplay.rows[0]?.count, '3');

    const confirmationReplay = await confirmRentReminderCampaign({
      organizationId,
      actorUserId: ownerId,
      campaignId: activePreview.campaign.id,
      recipientSnapshotHash: activePreview.campaign.recipientSnapshotHash,
      now,
    });
    assert.equal(confirmationReplay.idempotentReplay, true);
    const [outboxCountAfterReplay, reservationCountAfterReplay] = await Promise.all([
      pool.query<{ count: string }>('SELECT count(*)::text AS count FROM notification_outbox WHERE organization_id = $1', [organizationId]),
      pool.query<{ count: string }>('SELECT count(*)::text AS count FROM notification_delivery_reservations WHERE organization_id = $1', [organizationId]),
    ]);
    assert.equal(outboxCountAfterReplay.rows[0]?.count, '3');
    assert.equal(reservationCountAfterReplay.rows[0]?.count, '3');

    const recipients = await pool.query<{
      outbox_id: number;
      tenant_id: number;
      funding_source: string;
      pricing_rule_id: number | null;
      provider_cost_paise: string;
      customer_charge_paise: string;
      idempotency_key: string;
    }>(
      `SELECT outbox_id, tenant_id, funding_source, pricing_rule_id,
              provider_cost_paise::text, customer_charge_paise::text, idempotency_key
       FROM notification_campaign_recipients
       WHERE campaign_id = $1 ORDER BY id`,
      [activePreview.campaign.id]
    );
    assert.equal(recipients.rows.length, 3);

    const settlementItems = await Promise.all(recipients.rows.map(async (recipient) => {
      const outbox = await pool.query<{
        id: number;
        organization_id: number;
        channel: string;
        idempotency_key: string;
        notification_type: string;
        payload: CommerceOutbox['payload'];
        attempt_count: number;
        status: string;
        updated_at: Date;
      }>(
        `SELECT id, organization_id, channel, idempotency_key, notification_type,
                payload, attempt_count, status, updated_at
         FROM notification_outbox WHERE id = $1`,
        [recipient.outbox_id]
      );
      const row = outbox.rows[0];
      assert.ok(row);
      const item: CommerceOutbox = {
        id: row.id,
        organizationId: row.organization_id,
        channel: row.channel,
        idempotencyKey: row.idempotency_key,
        notificationType: row.notification_type,
        payload: row.payload,
        attemptCount: row.attempt_count,
        status: row.status,
        updatedAt: row.updated_at,
      };
      return { recipient, item };
    }));

    const [sent, failed, unknown] = settlementItems;
    assert.ok(sent && failed && unknown);
    const decision = {
      allowed: true as const,
      fundingSource: 'OWNER' as const,
      pricingRuleId: pricingRuleId,
      providerCostPaise: 10n,
      customerChargePaise: 100n,
      billingStatus: 'DEDUCTED' as const,
    };
    const settlementAt = new Date(now.getTime() + 10_000);
    const settle = async (item: CommerceOutbox, status: 'SENT' | 'FAILED' | 'UNKNOWN') => {
      await db.transaction((tx) => finalizeNotificationOutcomeTx(
        tx,
        item,
        status,
        status === 'SENT' ? decision : undefined,
        settlementAt
      ));
    };

    await settle(sent.item, 'SENT');
    await settle(failed.item, 'FAILED');
    await settle(unknown.item, 'UNKNOWN');

    const sentReservation = await pool.query<{ status: string }>(
      'SELECT status FROM notification_delivery_reservations WHERE outbox_id = $1', [sent.item.id]
    );
    const failedReservation = await pool.query<{ status: string }>(
      'SELECT status FROM notification_delivery_reservations WHERE outbox_id = $1', [failed.item.id]
    );
    const unknownReservation = await pool.query<{ status: string }>(
      'SELECT status FROM notification_delivery_reservations WHERE outbox_id = $1', [unknown.item.id]
    );
    assert.equal(sentReservation.rows[0]?.status, 'CAPTURED');
    assert.equal(failedReservation.rows[0]?.status, 'RELEASED');
    assert.equal(unknownReservation.rows[0]?.status, 'UNKNOWN');

    const sentUsage = await pool.query<{ billing_status: string; delivery_state: string }>(
      'SELECT billing_status, delivery_state FROM notification_usage_ledger WHERE outbox_id = $1', [sent.item.id]
    );
    assert.equal(sentUsage.rows[0]?.billing_status, 'DEDUCTED');
    assert.equal(sentUsage.rows[0]?.delivery_state, 'DELIVERED');

    const walletAfterOutcomes = await pool.query<{ balance: string; reserved: string }>(
      'SELECT balance_paise::text AS balance, reserved_balance_paise::text AS reserved FROM owner_wallets WHERE organization_id = $1',
      [organizationId]
    );
    assert.equal(walletAfterOutcomes.rows[0]?.balance, '200');
    assert.equal(walletAfterOutcomes.rows[0]?.reserved, '100');

    const captureCount = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM wallet_transactions
       WHERE organization_id = $1 AND transaction_type = 'USAGE_DEDUCTION'
         AND idempotency_key = $2`,
      [organizationId, `notification:${sent.item.id}:capture`]
    );
    const releaseCount = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM wallet_transactions
       WHERE organization_id = $1 AND transaction_type = 'RESERVATION_RELEASE'
         AND idempotency_key = $2`,
      [organizationId, `notification:${failed.item.id}:release`]
    );
    const unknownSettlementCount = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM wallet_transactions
       WHERE organization_id = $1 AND idempotency_key IN ($2, $3)`,
      [organizationId, `notification:${unknown.item.id}:capture`, `notification:${unknown.item.id}:release`]
    );
    assert.equal(captureCount.rows[0]?.count, '1');
    assert.equal(releaseCount.rows[0]?.count, '1');
    assert.equal(unknownSettlementCount.rows[0]?.count, '0');

    await settle(sent.item, 'SENT');
    await settle(failed.item, 'FAILED');
    await settle(unknown.item, 'UNKNOWN');

    const transactionsAfterReplay = await pool.query<{ transaction_type: string; count: string }>(
      `SELECT transaction_type, count(*)::text AS count FROM wallet_transactions
       WHERE organization_id = $1 AND transaction_type IN ('USAGE_DEDUCTION', 'RESERVATION_RELEASE')
       GROUP BY transaction_type`,
      [organizationId]
    );
    assert.deepEqual(
      Object.fromEntries(transactionsAfterReplay.rows.map((row) => [row.transaction_type, row.count])),
      { USAGE_DEDUCTION: '1', RESERVATION_RELEASE: '1' }
    );

    const campaign = await pool.query<{
      status: string;
      captured_charge_paise: string;
      released_charge_paise: string;
    }>(
      `SELECT status, captured_charge_paise::text, released_charge_paise::text
       FROM notification_campaigns WHERE id = $1`,
      [activePreview.campaign.id]
    );
    assert.equal(campaign.rows[0]?.status, 'DISPATCHING');
    assert.equal(campaign.rows[0]?.captured_charge_paise, '100');
    assert.equal(campaign.rows[0]?.released_charge_paise, '100');
  });
}
