import type { RefundPaymentResult } from './paymentAdapter.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createAuthTestDatabasePool } from '../db/authTestConnection.ts';
import { parseAuthTestDatabaseUrl } from '../db/authTestDatabase.ts';

const databaseUrl = process.env.PGDESK_AUTH_TEST_DATABASE_URL;
const databaseName = 'pgmantra_cohort_test';
const secret = 'notification-recharge-integration-secret';

if (!databaseUrl) {
  test('notification wallet recharge PostgreSQL integration', {
    skip: 'Set the approved disposable database URL.',
  }, () => {});
} else {
  const target = parseAuthTestDatabaseUrl(databaseUrl);

  if (
    !target ||
    target.databaseName !== databaseName ||
    process.env.PGDESK_AUTH_TEST_DISPOSABLE_DATABASE !== databaseName ||
    target.username !== 'pgmantra_test_user' ||
    target.host !== '127.0.0.1' ||
    target.port !== 5432 ||
    process.env.NODE_ENV === 'production'
  ) {
    throw new Error('Recharge integration tests require the approved disposable local database.');
  }

  const pool = createAuthTestDatabasePool();
  const previousPool = Reflect.get(globalThis, '_postgresPool');

  if (!Reflect.set(globalThis, '_postgresPool', pool)) {
    throw new Error('Unable to configure isolated recharge test database.');
  }

  const nonce = randomUUID();
  let organizationId: number | undefined;
  let userId: number | undefined;
  const eventIds: string[] = [];

  const [{
    createNotificationWalletRecharge,
    processNotificationWalletRechargeWebhook,
    reconcileNotificationWalletRecharge,
    requestNotificationWalletRechargeRefund,
    reconcileNotificationWalletRechargeRefund,
  }, {
    createSandboxPaymentAdapter,
    buildSignedSandboxWebhookEvent,
  }] = await Promise.all([
    import('./notificationWalletRecharge.ts'),
    import('./paymentAdapter.ts'),
  ]);

  const adapter = createSandboxPaymentAdapter({
    SUBSCRIPTION_SANDBOX_WEBHOOK_SECRET: secret,
  } as NodeJS.ProcessEnv);

  before(async () => {
    const identity = await pool.query(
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
         name, slug, commercial_classification,
         subscription_status, pilot_entitlement
       )
       VALUES ($1, $2, 'TEST', 'PILOT', true)
       RETURNING id`,
      [
        `Recharge Integration ${nonce}`,
        `recharge-it-${nonce}`,
      ]
    );

    organizationId = organization.rows[0]?.id;
    assert.ok(organizationId);

    const user = await pool.query<{ id: number }>(
      `INSERT INTO users (organization_id, name, email, role)
       VALUES ($1, $2, $3, 'OWNER')
       RETURNING id`,
      [
        organizationId,
        `Recharge Test Owner ${nonce}`,
        `recharge-owner-${nonce}@example.test`,
      ]
    );

    userId = user.rows[0]?.id;
    assert.ok(userId);
  });

  after(async () => {
    try {
      if (organizationId !== undefined) {
        await pool.query(
          `DELETE FROM payment_webhook_events
           WHERE provider = 'SANDBOX' AND event_id = ANY($1::text[])`,
          [eventIds]
        );

        await pool.query(
          `DELETE FROM notification_wallet_recharge_orders
           WHERE organization_id = $1`,
          [organizationId]
        );

        await pool.query(
          `DELETE FROM audit_logs WHERE organization_id = $1`,
          [organizationId]
        );

        await pool.query(
          `DELETE FROM wallet_transactions WHERE organization_id = $1`,
          [organizationId]
        );

        await pool.query(
          `DELETE FROM owner_wallets WHERE organization_id = $1`,
          [organizationId]
        );
      }

      if (userId !== undefined) {
        await pool.query(
          `DELETE FROM user_sessions WHERE user_id = $1`,
          [userId]
        );

        await pool.query(
          `DELETE FROM users WHERE id = $1`,
          [userId]
        );
      }

      if (organizationId !== undefined) {
        await pool.query(
          `DELETE FROM organizations WHERE id = $1`,
          [organizationId]
        );
      }
    } finally {
      await pool.end();

      if (previousPool === undefined) {
        Reflect.deleteProperty(globalThis, '_postgresPool');
      } else {
        Reflect.set(globalThis, '_postgresPool', previousPool);
      }
    }
  });

  test('creates recharge, enforces idempotency and credits exactly once from a verified webhook', {
    timeout: 60_000,
  }, async () => {
    const orgId = organizationId;
    const actorId = userId;

    assert.ok(orgId);
    assert.ok(actorId);

    let providerOrderCreations = 0;
    const testAdapter = {
      ...adapter,
      async createOrder(input: Parameters<typeof adapter.createOrder>[0]) {
        providerOrderCreations++;
        return adapter.createOrder(input);
      },
    };

    const idempotencyKey = `recharge-${nonce}`;

    const first = await createNotificationWalletRecharge({
      organizationId: orgId,
      actorUserId: actorId,
      amountPaiseInput: '50000',
      idempotencyKey,
      adapter: testAdapter,
    });

    assert.equal(first.order.status, 'PENDING');
    assert.ok(first.order.providerOrderId);
    assert.ok(first.checkoutMetadata);
    assert.equal(first.idempotentReplay, false);
    assert.equal(providerOrderCreations, 1);

    const repeated = await createNotificationWalletRecharge({
      organizationId: orgId,
      actorUserId: actorId,
      amountPaiseInput: '50000',
      idempotencyKey,
      adapter: testAdapter,
    });

    assert.equal(repeated.order.id, first.order.id);
    assert.equal(repeated.order.status, 'PENDING');
    assert.equal(repeated.idempotentReplay, true);
    assert.equal(providerOrderCreations, 1);

    await assert.rejects(
      () => createNotificationWalletRecharge({
        organizationId: orgId,
        actorUserId: actorId,
        amountPaiseInput: '60000',
        idempotencyKey,
        adapter: testAdapter,
      }),
      (error: { code?: string; statusCode?: number }) =>
        error.code === 'RECHARGE_IDEMPOTENCY_CONFLICT' &&
        error.statusCode === 409
    );

    const orderCount = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM notification_wallet_recharge_orders
       WHERE organization_id = $1`,
      [organizationId]
    );

    assert.equal(orderCount.rows[0]?.count, '1');

    const eventId = `recharge-success-${nonce}`;
    eventIds.push(eventId);

    const webhook = buildSignedSandboxWebhookEvent({
      eventId,
      eventType: 'payment.succeeded',
      providerOrderId: first.order.providerOrderId!,
      providerPaymentId: `payment-${nonce}`,
      amountPaise: 50000,
      currency: 'INR',
      secret,
    });

    await assert.rejects(
      () => processNotificationWalletRechargeWebhook({
        provider: 'SANDBOX',
        rawBody: webhook.rawBody,
        signatureHeader: 'sha256=invalid',
        webhookSecret: secret,
        adapter,
      }),
      (error: { code?: string; statusCode?: number }) =>
        error.code === 'INVALID_WEBHOOK_SIGNATURE' &&
        error.statusCode === 401
    );

    const webhookResults = await Promise.all([
      processNotificationWalletRechargeWebhook({
        provider: 'SANDBOX',
        rawBody: webhook.rawBody,
        signatureHeader: webhook.signatureHeader,
        webhookSecret: secret,
        adapter,
      }),
      processNotificationWalletRechargeWebhook({
        provider: 'SANDBOX',
        rawBody: webhook.rawBody,
        signatureHeader: webhook.signatureHeader,
        webhookSecret: secret,
        adapter,
      }),
    ]);

    assert.deepEqual(webhookResults.map((result) => result.status).sort(), ['IGNORED_REPLAY', 'PROCESSED']);
    assert.equal(webhookResults.filter((result) => result.credited).length, 1);

    const wallet = await pool.query<{
      balance_paise: string;
      reserved_balance_paise: string;
    }>(
      `SELECT balance_paise::text, reserved_balance_paise::text
       FROM owner_wallets
       WHERE organization_id = $1`,
      [organizationId]
    );

    assert.equal(wallet.rows[0]?.balance_paise, '50000');
    assert.equal(wallet.rows[0]?.reserved_balance_paise, '0');

    const credits = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM wallet_transactions
       WHERE organization_id = $1
         AND direction = 'CREDIT'
         AND idempotency_key = $2`,
      [organizationId, `notification-recharge:${first.order.id}:credit`]
    );

    assert.equal(credits.rows[0]?.count, '1');

    const replay = await processNotificationWalletRechargeWebhook({
      provider: 'SANDBOX',
      rawBody: webhook.rawBody,
      signatureHeader: webhook.signatureHeader,
      webhookSecret: secret,
      adapter,
    });
    assert.equal(replay.status, 'IGNORED_REPLAY');
    assert.equal(replay.credited, false);

    const finalWallet = await pool.query<{ balance_paise: string }>(
      `SELECT balance_paise::text
       FROM owner_wallets
       WHERE organization_id = $1`,
      [organizationId]
    );

    assert.equal(finalWallet.rows[0]?.balance_paise, '50000');

    const receipt = await pool.query<{
      signature_verified: boolean;
      processing_status: string;
    }>(
      `SELECT signature_verified, processing_status
       FROM payment_webhook_events
       WHERE provider = 'SANDBOX' AND event_id = $1`,
      [eventId]
    );

    assert.equal(receipt.rows[0]?.signature_verified, true);
    assert.equal(receipt.rows[0]?.processing_status, 'PROCESSED');

    // Successful provider refund: wallet funds are debited exactly once.
    let refundProviderCalls = 0;
    const concurrentRefundAdapter = {
      ...adapter,
      async refundPayment(input: Parameters<typeof adapter.refundPayment>[0]): Promise<RefundPaymentResult> {
        refundProviderCalls++;
        await new Promise((resolve) => setTimeout(resolve, 30));
        return adapter.refundPayment(input);
      },
    };
    const refundRequests = await Promise.all([
      requestNotificationWalletRechargeRefund({
        rechargeId: first.order.id,
        reason: 'Integration test successful refund',
        amountPaiseInput: '50000',
        actorUserId: actorId,
        adapter: concurrentRefundAdapter,
      }),
      requestNotificationWalletRechargeRefund({
        rechargeId: first.order.id,
        reason: 'Integration test concurrent duplicate refund',
        amountPaiseInput: '50000',
        actorUserId: actorId,
        adapter: concurrentRefundAdapter,
      }),
    ]);

    const successfulRefund = refundRequests.find((result) => result.status === 'REFUNDED');
    const refundReplay = refundRequests.find((result) => result.replay);
    assert.ok(successfulRefund);
    assert.ok(refundReplay);
    assert.equal(refundProviderCalls, 1);

    const refundedWallet = await pool.query<{
      balance_paise: string;
      reserved_balance_paise: string;
    }>(
      `SELECT balance_paise::text, reserved_balance_paise::text
       FROM owner_wallets WHERE organization_id = $1`,
      [orgId]
    );

    assert.equal(refundedWallet.rows[0]?.balance_paise, '0');
    assert.equal(refundedWallet.rows[0]?.reserved_balance_paise, '0');

    const refundDebits = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM wallet_transactions
       WHERE organization_id = $1
         AND idempotency_key = $2
         AND transaction_type = 'REFUND'
         AND direction = 'DEBIT'`,
      [orgId, `notification-recharge:${first.order.id}:refund-debit`]
    );

    assert.equal(refundDebits.rows[0]?.count, '1');

    const failedRecharge = await createNotificationWalletRecharge({
      organizationId: orgId,
      actorUserId: actorId,
      amountPaiseInput: '30000',
      idempotencyKey: `failed-refund-${nonce}`,
      adapter,
    });

    assert.equal(failedRecharge.order.status, 'PENDING');

    const failedEventId = `failed-refund-credit-${nonce}`;
    eventIds.push(failedEventId);

    const failedWebhook = buildSignedSandboxWebhookEvent({
      eventId: failedEventId,
      eventType: 'payment.succeeded',
      providerOrderId: failedRecharge.order.providerOrderId!,
      providerPaymentId: `failed-refund-payment-${nonce}`,
      amountPaise: 30000,
      currency: 'INR',
      secret,
    });

    const failedCredit = await processNotificationWalletRechargeWebhook({
      provider: 'SANDBOX',
      rawBody: failedWebhook.rawBody,
      signatureHeader: failedWebhook.signatureHeader,
      webhookSecret: secret,
      adapter,
    });

    assert.equal(failedCredit.credited, true);

    const failedRefundAdapter = {
      ...adapter,
      async refundPayment(input: Parameters<typeof adapter.refundPayment>[0]): Promise<RefundPaymentResult> {
        return {
          provider: 'SANDBOX',
          providerRefundId: input.providerRefundReference!,
          status: 'FAILED',
          amountPaise: input.amountPaise,
        };
      },
    };

    const failedRefund = await requestNotificationWalletRechargeRefund({
      rechargeId: failedRecharge.order.id,
      reason: 'Integration test failed provider refund',
      amountPaiseInput: '30000',
      actorUserId: actorId,
      adapter: failedRefundAdapter,
    });

    assert.equal(failedRefund.status, 'CONFIRMED');

    const afterFailedRefund = await pool.query<{
      balance_paise: string;
      reserved_balance_paise: string;
    }>(
      `SELECT balance_paise::text, reserved_balance_paise::text
       FROM owner_wallets WHERE organization_id = $1`,
      [orgId]
    );

    assert.equal(afterFailedRefund.rows[0]?.balance_paise, '30000');
    assert.equal(afterFailedRefund.rows[0]?.reserved_balance_paise, '0');

    const release = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM wallet_transactions
       WHERE organization_id = $1
         AND idempotency_key = $2
         AND transaction_type = 'RESERVATION_RELEASE'
         AND direction = 'CREDIT'`,
      [orgId, `notification-recharge:${failedRecharge.order.id}:refund-release`]
    );

    assert.equal(release.rows[0]?.count, '1');

    let reconciliationStatus: 'UNKNOWN' | 'SUCCEEDED' = 'UNKNOWN';
    const ambiguousInitiationAdapter = {
      ...adapter,
      async createOrder(): Promise<never> {
        throw new Error('Simulated provider initiation timeout.');
      },
      async getPaymentOrderStatus(input: { providerOrderId: string; amountPaise: number; currency: string }) {
        return {
          provider: 'SANDBOX' as const,
          providerOrderId: input.providerOrderId,
          amountPaise: input.amountPaise,
          currency: input.currency,
          status: reconciliationStatus,
          providerPaymentId: reconciliationStatus === 'SUCCEEDED' ? `reconciled-payment-${nonce}` : null,
        };
      },
    };
    const ambiguousRecharge = await createNotificationWalletRecharge({
      organizationId: orgId,
      actorUserId: actorId,
      amountPaiseInput: '10000',
      idempotencyKey: `unknown-recharge-${nonce}`,
      adapter: ambiguousInitiationAdapter,
    });
    assert.equal(ambiguousRecharge.order.status, 'INITIATION_UNKNOWN');

    const unknownReconciliation = await reconcileNotificationWalletRecharge({
      organizationId: orgId,
      rechargeId: ambiguousRecharge.order.id,
      adapter: ambiguousInitiationAdapter,
    });
    assert.ok(unknownReconciliation.order);
    assert.equal(unknownReconciliation.order.status, 'INITIATION_UNKNOWN');
    assert.equal(unknownReconciliation.order.walletTransactionId, null);

    reconciliationStatus = 'SUCCEEDED';
    const successfulReconciliation = await reconcileNotificationWalletRecharge({
      organizationId: orgId,
      rechargeId: ambiguousRecharge.order.id,
      adapter: ambiguousInitiationAdapter,
    });
    assert.ok(successfulReconciliation.order);
    assert.equal(successfulReconciliation.order.status, 'CONFIRMED');
    assert.ok(successfulReconciliation.order.walletTransactionId);
    const reconciledCredit = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM wallet_transactions
       WHERE organization_id = $1 AND idempotency_key = $2 AND direction = 'CREDIT'`,
      [orgId, `notification-recharge:${ambiguousRecharge.order.id}:credit`]
    );
    assert.equal(reconciledCredit.rows[0]?.count, '1');
    const finalReconciledWallet = await pool.query<{ balance_paise: string; reserved_balance_paise: string }>(
      'SELECT balance_paise::text, reserved_balance_paise::text FROM owner_wallets WHERE organization_id = $1',
      [orgId]
    );
    assert.equal(finalReconciledWallet.rows[0]?.balance_paise, '40000');
    assert.equal(finalReconciledWallet.rows[0]?.reserved_balance_paise, '0');
  });
}
