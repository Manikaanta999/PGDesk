import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { CommerceOutbox } from './notificationCommerce.ts';
import { createAuthTestDatabasePool } from '../db/authTestConnection.ts';
import { parseAuthTestDatabaseUrl } from '../db/authTestDatabase.ts';

const testName = 'notification wallet ledger concurrency PostgreSQL integration';
const databaseName = 'pgmantra_cohort_test';
const databaseUrl = process.env.PGDESK_AUTH_TEST_DATABASE_URL;
const webhookSecret = 'wallet-ledger-integration-secret';

if (!databaseUrl) {
  test(testName, { skip: 'Set the explicitly opted-in pgmantra_cohort_test database URL.' }, () => {});
} else {
  const target = parseAuthTestDatabaseUrl(databaseUrl);
  if (
    !target ||
    target.databaseName !== databaseName ||
    target.host !== '127.0.0.1' ||
    target.port !== 5432 ||
    target.username !== 'pgmantra_test_user' ||
    process.env.PGDESK_AUTH_TEST_DISPOSABLE_DATABASE !== databaseName ||
    process.env.PGDESK_AUTH_TEST_CONNECTION_MODE !== 'local-no-tls' ||
    process.env.PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL !== 'true' ||
    process.env.NODE_ENV?.trim().toLowerCase() === 'production'
  ) {
    throw new Error('Wallet ledger integration requires the explicitly opted-in local cohort test database.');
  }

  const pool = createAuthTestDatabasePool();
  const previousPool = Reflect.get(globalThis, '_postgresPool');
  if (!Reflect.set(globalThis, '_postgresPool', pool)) {
    throw new Error('Unable to configure the isolated wallet ledger test database.');
  }

  const nonce = randomUUID();
  const eventIds: string[] = [];
  const outboxIds: number[] = [];
  let organizationId: number | undefined;
  let ownerId: number | undefined;
  let walletId: number | undefined;

  const [
    { db },
    { prepareNotificationDispatchTx, finalizeNotificationOutcomeTx, captureReservation },
    { createNotificationWalletRecharge, processNotificationWalletRechargeWebhook },
    { createSandboxPaymentAdapter, buildSignedSandboxWebhookEvent },
  ] = await Promise.all([
    import('../db/index.ts'),
    import('./notificationCommerce.ts'),
    import('./notificationWalletRecharge.ts'),
    import('./paymentAdapter.ts'),
  ]);

  const adapter = createSandboxPaymentAdapter({
    SUBSCRIPTION_SANDBOX_WEBHOOK_SECRET: webhookSecret,
  } as NodeJS.ProcessEnv);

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
      [`Wallet Ledger ${nonce}`, `wallet-ledger-${nonce}`]
    );
    organizationId = organization.rows[0]?.id;
    assert.ok(organizationId);

    const owner = await pool.query<{ id: number }>(
      `INSERT INTO users (organization_id, name, email, role)
       VALUES ($1, $2, $3, 'OWNER') RETURNING id`,
      [organizationId, `Wallet Ledger Owner ${nonce}`, `wallet-ledger-${nonce}@example.test`]
    );
    ownerId = owner.rows[0]?.id;
    assert.ok(ownerId);

    const wallet = await pool.query<{ id: number }>(
      `INSERT INTO owner_wallets (
         organization_id, balance_paise, reserved_balance_paise, status
       ) VALUES ($1, 150, 0, 'ACTIVE') RETURNING id`,
      [organizationId]
    );
    walletId = wallet.rows[0]?.id;
    assert.ok(walletId);

    await pool.query(
      `INSERT INTO wallet_transactions (
         wallet_id, organization_id, transaction_type, direction,
         amount_paise, balance_after_paise, reason, idempotency_key, actor_user_id
       ) VALUES ($1, $2, 'CREDIT', 'CREDIT', 150, 150, 'Integration fixture opening balance', $3, $4)`,
      [walletId, organizationId, `fixture:${nonce}:opening-credit`, ownerId]
    );

    await pool.query(
      `INSERT INTO notification_pricing_rules (
         organization_id, provider, channel, message_category, funding_source,
         unit_cost_paise, customer_charge_paise, included_allowance_per_month,
         free_quota_per_bed_per_month, overage_pricing_confirmed, effective_from,
         is_active, created_by_user_id
       ) VALUES ($1, 'RESEND', 'EMAIL', 'RENT_REMINDER', 'OWNER',
                 10, 100, 0, 0, true, now() - interval '1 day', true, $2)`,
      [organizationId, ownerId]
    );
  });

  after(async () => {
    try {
      if (organizationId !== undefined) {
        await pool.query(
          `DELETE FROM notification_wallet_recharge_orders WHERE organization_id = $1`,
          [organizationId]
        );
        await pool.query(
          `DELETE FROM notification_delivery_reservations WHERE organization_id = $1`,
          [organizationId]
        );
        await pool.query(
          `DELETE FROM notification_usage_ledger WHERE organization_id = $1`,
          [organizationId]
        );
        await pool.query(
          `DELETE FROM wallet_transactions WHERE organization_id = $1`,
          [organizationId]
        );
        await pool.query(
          `DELETE FROM notification_outbox WHERE organization_id = $1`,
          [organizationId]
        );
        await pool.query(
          `DELETE FROM notification_pricing_rules WHERE organization_id = $1`,
          [organizationId]
        );
        await pool.query(`DELETE FROM audit_logs WHERE organization_id = $1`, [organizationId]);
        await pool.query(`DELETE FROM owner_wallets WHERE organization_id = $1`, [organizationId]);
      }
      if (eventIds.length) {
        await pool.query(
          `DELETE FROM payment_webhook_events WHERE provider = 'SANDBOX' AND event_id = ANY($1::text[])`,
          [eventIds]
        );
      }
      if (ownerId !== undefined) {
        await pool.query(`DELETE FROM user_sessions WHERE user_id = $1`, [ownerId]);
        await pool.query(`DELETE FROM users WHERE id = $1`, [ownerId]);
      }
      if (organizationId !== undefined) {
        await pool.query(`DELETE FROM organizations WHERE id = $1`, [organizationId]);
      }
    } finally {
      await pool.end();
      if (previousPool === undefined) Reflect.deleteProperty(globalThis, '_postgresPool');
      else Reflect.set(globalThis, '_postgresPool', previousPool);
    }
  });

  test(testName, { timeout: 90_000 }, async () => {
    const orgId = organizationId;
    const actorId = ownerId;
    const testWalletId = walletId;
    assert.ok(orgId);
    assert.ok(actorId);
    assert.ok(testWalletId);

    const at = new Date();
    const createDispatch = async (key: string): Promise<CommerceOutbox> => {
      const result = await pool.query<{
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
        `INSERT INTO notification_outbox (
           organization_id, channel, notification_type, idempotency_key,
           payload, status, attempt_count, next_attempt_at, created_at, updated_at
         ) VALUES ($1, 'EMAIL', 'RENT_REMINDER', $2, $3, 'PROCESSING', 0, $4, $4, $5)
         RETURNING id, organization_id, channel, idempotency_key, notification_type,
                   payload, attempt_count, status, updated_at`,
        [organizationId, key, { invoiceId: 1, reminderKind: 'BEFORE_DUE' }, at, at.toISOString()]
      );
      const row = result.rows[0];
      assert.ok(row);
      outboxIds.push(row.id);
      return {
        id: row.id,
        organizationId: row.organization_id,
        channel: row.channel,
        idempotencyKey: row.idempotency_key,
        notificationType: row.notification_type,
        payload: row.payload,
        attemptCount: row.attempt_count,
        status: row.status,
        updatedAt: at,
      };
    };

    const prepare = async (item: CommerceOutbox) => db.transaction((tx) =>
      prepareNotificationDispatchTx(tx, item, at)
    );
    const capture = async (
      item: CommerceOutbox,
      decision: Extract<NonNullable<Awaited<ReturnType<typeof prepare>>>, { allowed: true }>
    ) =>
      db.transaction((tx) => finalizeNotificationOutcomeTx(tx, item, 'SENT', decision, at));
    const createRecharge = (key: string, amount: number) => createNotificationWalletRecharge({
      organizationId: orgId,
      actorUserId: actorId,
      amountPaiseInput: String(amount),
      idempotencyKey: key,
      adapter,
      now: at,
    });
    const confirmRecharge = async (order: { providerOrderId: string | null; amountPaise: bigint }, eventId: string) => {
      assert.ok(order.providerOrderId);
      eventIds.push(eventId);
      const event = buildSignedSandboxWebhookEvent({
        eventId,
        eventType: 'payment.succeeded',
        providerOrderId: order.providerOrderId,
        providerPaymentId: `payment-${eventId}`,
        amountPaise: Number(order.amountPaise),
        currency: 'INR',
        secret: webhookSecret,
      });
      return processNotificationWalletRechargeWebhook({
        provider: 'SANDBOX',
        rawBody: event.rawBody,
        signatureHeader: event.signatureHeader,
        webhookSecret,
        adapter,
        now: at,
      });
    };
    const walletBalances = async () => {
      const result = await pool.query<{ balance: string; reserved: string }>(
        `SELECT balance_paise::text AS balance, reserved_balance_paise::text AS reserved
         FROM owner_wallets WHERE id = $1`,
        [walletId]
      );
      assert.ok(result.rows[0]);
      return { balance: BigInt(result.rows[0].balance), reserved: BigInt(result.rows[0].reserved) };
    };

    // Two independently committed dispatch reservations race for 150 paise.
    // Only one 100-paise debit may be reserved and captured.
    const [debitOne, debitTwo] = await Promise.all([
      createDispatch(`wallet-ledger:${nonce}:debit-one`),
      createDispatch(`wallet-ledger:${nonce}:debit-two`),
    ]);
    const debitResults = await Promise.all([prepare(debitOne), prepare(debitTwo)]);
    assert.equal(debitResults.filter((result) => result?.allowed).length, 1);
    assert.equal(debitResults.filter((result) => result === null).length, 1);
    const winningIndex = debitResults.findIndex((result) => result?.allowed);
    const winningItem = winningIndex === 0 ? debitOne : debitTwo;
    const winningDecision = debitResults[winningIndex];
    assert.ok(winningDecision?.allowed);
    await capture(winningItem, winningDecision);
    assert.deepEqual(await walletBalances(), { balance: 50n, reserved: 0n });

    // Concurrent requests with one idempotency key resolve to one recharge;
    // reusing the key with a different amount is rejected.
    const rechargeKey = `wallet-ledger:${nonce}:same-key`;
    const [replayA, replayB] = await Promise.all([
      createRecharge(rechargeKey, 100),
      createRecharge(rechargeKey, 100),
    ]);
    assert.equal(replayA.order.id, replayB.order.id);
    await assert.rejects(
      () => createRecharge(rechargeKey, 101),
      (error: { code?: string }) => error.code === 'RECHARGE_IDEMPOTENCY_CONFLICT'
    );
    const repeatedCreditId = `wallet-ledger:${nonce}:credit-replay`;
    const firstCredit = await confirmRecharge(replayA.order, repeatedCreditId);
    assert.equal(firstCredit.credited, true);
    const replayEvent = await confirmRecharge(replayA.order, repeatedCreditId);
    assert.equal(replayEvent.credited, false);
    const firstCreditCount = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM wallet_transactions
       WHERE organization_id = $1 AND idempotency_key = $2`,
      [organizationId, `notification-recharge:${replayA.order.id}:credit`]
    );
    assert.equal(firstCreditCount.rows[0]?.count, '1');

    // Two distinct, confirmed recharge credits execute concurrently and both
    // must be retained exactly once.
    const [creditOrderA, creditOrderB] = await Promise.all([
      createRecharge(`wallet-ledger:${nonce}:credit-a`, 50),
      createRecharge(`wallet-ledger:${nonce}:credit-b`, 50),
    ]);
    const [creditResultA, creditResultB] = await Promise.all([
      confirmRecharge(creditOrderA.order, `wallet-ledger:${nonce}:event-a`),
      confirmRecharge(creditOrderB.order, `wallet-ledger:${nonce}:event-b`),
    ]);
    assert.equal(creditResultA.credited, true);
    assert.equal(creditResultB.credited, true);
    assert.deepEqual(await walletBalances(), { balance: 250n, reserved: 0n });

    // Race a real captured notification debit with a separate confirmed
    // recharge credit. Wallet row locks must preserve both operations.
    const concurrentItem = await createDispatch(`wallet-ledger:${nonce}:mixed-debit`);
    const concurrentDecision = await prepare(concurrentItem);
    assert.ok(concurrentDecision?.allowed);
    const mixedCredit = await createRecharge(`wallet-ledger:${nonce}:mixed-credit`, 75);
    const [captureResult, creditResult] = await Promise.all([
      capture(concurrentItem, concurrentDecision),
      confirmRecharge(mixedCredit.order, `wallet-ledger:${nonce}:event-mixed`),
    ]);
    assert.equal(captureResult, undefined);
    assert.equal(creditResult.credited, true);
    assert.deepEqual(await walletBalances(), { balance: 225n, reserved: 0n });

    // Prove a transaction that fails after capture work rolls back wallet,
    // usage, reservation and ledger mutations together; then replay release.
    const rollbackItem = await createDispatch(`wallet-ledger:${nonce}:rollback`);
    const rollbackDecision = await prepare(rollbackItem);
    assert.ok(rollbackDecision?.allowed);
    const beforeRollback = await walletBalances();
    await assert.rejects(
      () => db.transaction(async (tx) => {
        await captureReservation(tx, rollbackItem, at);
        throw new Error('intentional wallet ledger rollback');
      }),
      /intentional wallet ledger rollback/
    );
    assert.deepEqual(await walletBalances(), beforeRollback);
    const rollbackState = await pool.query<{
      reservation_status: string;
      usage_count: string;
      capture_count: string;
    }>(
      `SELECT r.status AS reservation_status,
              (SELECT count(*) FROM notification_usage_ledger u WHERE u.outbox_id = $2)::text AS usage_count,
              (SELECT count(*) FROM wallet_transactions w WHERE w.organization_id = $1 AND w.idempotency_key = $3)::text AS capture_count
       FROM notification_delivery_reservations r WHERE r.outbox_id = $2`,
      [organizationId, rollbackItem.id, `notification:${rollbackItem.id}:capture`]
    );
    assert.equal(rollbackState.rows[0]?.reservation_status, 'RESERVED');
    assert.equal(rollbackState.rows[0]?.usage_count, '0');
    assert.equal(rollbackState.rows[0]?.capture_count, '0');

    await db.transaction((tx) => finalizeNotificationOutcomeTx(tx, rollbackItem, 'FAILED', undefined, at));
    await db.transaction((tx) => finalizeNotificationOutcomeTx(tx, rollbackItem, 'FAILED', undefined, at));
    const releaseCount = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM wallet_transactions
       WHERE organization_id = $1 AND idempotency_key = $2`,
      [organizationId, `notification:${rollbackItem.id}:release`]
    );
    assert.equal(releaseCount.rows[0]?.count, '1');
    assert.deepEqual(await walletBalances(), { balance: 225n, reserved: 0n });

    const [ledger, activeReservations] = await Promise.all([
      pool.query<{ balance: string }>(
        `SELECT coalesce(sum(CASE WHEN direction = 'CREDIT' THEN amount_paise ELSE -amount_paise END), 0)::text AS balance
         FROM wallet_transactions WHERE wallet_id = $1
           AND transaction_type NOT IN ('RESERVATION', 'RESERVATION_RELEASE')`,
        [walletId]
      ),
      pool.query<{ reserved: string }>(
        `SELECT coalesce(sum(customer_charge_paise), 0)::text AS reserved
         FROM notification_delivery_reservations
         WHERE wallet_id = $1 AND funding_source = 'OWNER' AND status IN ('RESERVED', 'UNKNOWN')`,
        [walletId]
      ),
    ]);
    const finalWallet = await walletBalances();
    assert.equal(BigInt(ledger.rows[0]?.balance ?? '0'), finalWallet.balance);
    assert.equal(BigInt(activeReservations.rows[0]?.reserved ?? '0'), finalWallet.reserved);
    assert.ok(finalWallet.balance >= 0n);
    assert.ok(finalWallet.reserved >= 0n && finalWallet.reserved <= finalWallet.balance);

    const duplicateIds = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM (
         SELECT idempotency_key FROM wallet_transactions WHERE organization_id = $1
         GROUP BY idempotency_key HAVING count(*) > 1
       ) duplicates`,
      [organizationId]
    );
    assert.equal(duplicateIds.rows[0]?.count, '0');
  });
}
