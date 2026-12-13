import express, { type Request, type Response, Router } from 'express';
import {
  getSubscriptionPaymentAdapter,
  PaymentAdapterError,
  type SubscriptionPaymentAdapter,
  type SubscriptionPaymentProvider,
} from '../paymentAdapter.ts';
import {
  createDbSubscriptionBillingRepository,
  processSubscriptionWebhook,
  SubscriptionBillingError,
  type SubscriptionBillingRepository,
} from '../subscriptionBilling.ts';
import { findNotificationWalletRechargeByProviderOrder, findNotificationWalletRechargeByRefundReference, processNotificationWalletRechargeRefundWebhook, processNotificationWalletRechargeWebhook } from '../notificationWalletRecharge.ts';
import { logServerError } from '../safeLogger.ts';

export interface SubscriptionWebhookRouterDeps {
  repository?: SubscriptionBillingRepository;
  getAdapter?: (provider: SubscriptionPaymentProvider) => SubscriptionPaymentAdapter;
  environment?: NodeJS.ProcessEnv;
  now?: () => Date;
}

function normalizeProvider(raw: string | undefined): SubscriptionPaymentProvider | null {
  const upper = (raw ?? '').trim().toUpperCase();
  if (upper === 'SANDBOX' || upper === 'RAZORPAY' || upper === 'PAYTM') {
    return upper;
  }
  return null;
}

export function createSubscriptionWebhookRouter(
  deps: SubscriptionWebhookRouterDeps = {}
): Router {
  const router = Router();
  const environment = deps.environment ?? process.env;
  const getAdapter =
    deps.getAdapter ?? ((provider) => getSubscriptionPaymentAdapter(provider, environment));
  const repository = deps.repository ?? createDbSubscriptionBillingRepository();
  const getNow = deps.now ?? (() => new Date());

  router.post(
    '/:provider',
    express.raw({ type: ['application/json', 'application/x-www-form-urlencoded'], limit: '1mb' }),
    async (req: Request, res: Response) => {
      const provider = normalizeProvider(req.params.provider);
      if (!provider) {
        return res.status(404).json({
          code: 'UNSUPPORTED_PAYMENT_PROVIDER',
          error: 'Unsupported subscription payment webhook provider.',
        });
      }

      const contentType = String(req.header('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (!Buffer.isBuffer(req.body) || !['application/json', 'application/x-www-form-urlencoded'].includes(contentType)) {
        return res.status(400).json({
          code: 'INVALID_WEBHOOK_BODY',
          error: 'Raw JSON webhook payload is required.',
        });
      }

      const adapter = getAdapter(provider);
      if (!adapter.isConfigured()) {
        return res.status(503).json({
          code: 'PROVIDER_NOT_CONFIGURED',
          error: `${provider} subscription payment webhook is not configured.`,
        });
      }

      const paytmFields = provider === 'PAYTM'
        ? Object.fromEntries(new URLSearchParams(req.body.toString('utf8')))
        : null;
      const signatureHeader =
        provider === 'PAYTM'
          ? paytmFields?.CHECKSUMHASH
          : provider === 'SANDBOX'
          ? req.header('x-sandbox-signature') ?? req.header('x-webhook-signature')
          : req.header('x-razorpay-signature');

      try {
        if (provider === 'PAYTM' && paytmFields?.ORDERID?.startsWith('PGW')) {
          const recharge = await processNotificationWalletRechargeWebhook({
            provider,
            rawBody: req.body,
            signatureHeader,
            webhookSecret: environment.PAYTM_STAGING_MERCHANT_KEY,
            adapter,
            now: getNow(),
          });
          return res.status(200).json(recharge);
        }
        if (provider === 'RAZORPAY') {
          // Verify the exact raw bytes before parsing any provider fields for routing.
          const preliminary = adapter.verifyWebhookSignature({ rawBody: req.body, signatureHeader, secret: environment.RAZORPAY_WEBHOOK_SECRET });
          if (!preliminary.valid) return res.status(401).json({ code: 'INVALID_WEBHOOK_SIGNATURE', error: 'Payment webhook signature is invalid.' });
          let razorpayPayload: unknown;
          try { razorpayPayload = JSON.parse(req.body.toString('utf8')); }
          catch { return res.status(400).json({ code: 'INVALID_WEBHOOK_BODY', error: 'Payment webhook body is malformed.' }); }
          if (razorpayPayload && typeof razorpayPayload === 'object' && !Array.isArray(razorpayPayload)) {
            razorpayPayload = { ...razorpayPayload as Record<string, unknown>, _razorpayEventId: req.header('x-razorpay-event-id') ?? '' };
          }
          const event = adapter.parseWebhookEvent(razorpayPayload);
          if (!event) return res.status(200).json({ status: 'IGNORED_UNSUPPORTED_EVENT' });
          if (event.eventType.startsWith('refund.') && event.providerRefundId && await findNotificationWalletRechargeByRefundReference(provider, event.providerRefundId)) {
            const result = await processNotificationWalletRechargeRefundWebhook({ provider, rawBody: req.body, signatureHeader, webhookSecret: environment.RAZORPAY_WEBHOOK_SECRET, adapter, eventId: req.header('x-razorpay-event-id') ?? undefined, now: getNow() });
            return res.status(200).json(result);
          }
          if (event.providerOrderId && await findNotificationWalletRechargeByProviderOrder(provider, event.providerOrderId)) {
            const result = await processNotificationWalletRechargeWebhook({ provider, rawBody: req.body, signatureHeader, webhookSecret: environment.RAZORPAY_WEBHOOK_SECRET, adapter, eventId: req.header('x-razorpay-event-id') ?? undefined, now: getNow() });
            return res.status(200).json(result);
          }
        }
        const result = await processSubscriptionWebhook(
          {
            provider,
            rawBody: req.body,
            signatureHeader,
            webhookSecret:
              provider === 'SANDBOX'
                ? environment.SUBSCRIPTION_SANDBOX_WEBHOOK_SECRET
                : provider === 'PAYTM'
                  ? environment.PAYTM_STAGING_MERCHANT_KEY
                  : environment.RAZORPAY_WEBHOOK_SECRET,
            requestId: typeof res.locals?.requestId === 'string' ? res.locals.requestId : undefined,
            providerEventId: provider === 'RAZORPAY' ? req.header('x-razorpay-event-id') ?? undefined : undefined,
            now: getNow(),
          },
          repository,
          adapter
        );
        return res.status(200).json(result);
      } catch (err) {
        if (err instanceof PaymentAdapterError || err instanceof SubscriptionBillingError) {
          return res.status(err.statusCode).json({
            code: err.code,
            error: err.message,
          });
        }
        logServerError('subscription_webhook.processing_failed', err, {
          req,
          res,
          context: { provider },
        });
        return res.status(500).json({
          code: 'INTERNAL_SERVER_ERROR',
          error: 'Subscription payment webhook processing failed.',
        });
      }
    }
  );

  return router;
}
