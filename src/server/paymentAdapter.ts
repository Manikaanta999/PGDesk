import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

export type SubscriptionPaymentProvider = 'SANDBOX' | 'RAZORPAY' | 'PAYTM';

export type SubscriptionWebhookEventType =
  | 'payment.succeeded'
  | 'payment.failed'
  | 'refund.succeeded'
  | 'refund.failed';

export class PaymentAdapterError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'PaymentAdapterError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const RAZORPAY_MINIMUM_ORDER_AMOUNT_PAISE = 100;

export function isMinimumRazorpayOrderAmountPaise(amountPaise: number | bigint): boolean {
  return amountPaise >= BigInt(RAZORPAY_MINIMUM_ORDER_AMOUNT_PAISE);
}

export function isDefiniteOrderCreationRejection(provider: SubscriptionPaymentProvider, code: string): boolean {
  return (provider === 'PAYTM' && code === 'PAYTM_ORDER_NOT_CREATED') ||
    (provider === 'RAZORPAY' && code === 'RAZORPAY_AUTHENTICATION_FAILED');
}

export interface PaymentAdapterStatus {
  provider: SubscriptionPaymentProvider;
  configured: boolean;
  mode: 'SANDBOX' | 'STAGING' | 'LIVE' | 'UNCONFIGURED';
  message: string;
}

export interface CreatePaymentOrderInput {
  organizationId: number;
  subscriptionInvoiceId?: number;
  paymentPurpose?: 'SUBSCRIPTION' | 'NOTIFICATION_WALLET_RECHARGE';
  referenceId?: string;
  invoiceNumber?: string;
  amountPaise: number;
  currency: string;
  idempotencyKey: string;
  providerOrderId?: string;
}

export type PaymentOrderReconciliation = {
  provider: SubscriptionPaymentProvider;
  providerOrderId: string;
  /** Stable merchant reference used to recover an order when creation response is lost. */
  providerReference?: string;
  /** Actual gateway order id recovered from a stable merchant reference. */
  resolvedProviderOrderId?: string;
  amountPaise: number;
  currency: string;
  status: 'CONFIRMED_CREATED' | 'CONFIRMED_NOT_CREATED' | 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';
  providerPaymentId: string | null;
};

export interface CreatePaymentOrderResult {
  provider: SubscriptionPaymentProvider;
  providerOrderId: string;
  providerReference?: string;
  amountPaise: number;
  currency: string;
  status: 'CREATED';
  checkoutMetadata: Record<string, unknown>;
}

export interface WebhookSignatureVerificationResult {
  valid: boolean;
  reason?: string;
}

export interface ParsedPaymentWebhookEvent {
  eventId: string;
  eventType: SubscriptionWebhookEventType;
  providerOrderId: string;
  providerPaymentId: string | null;
  providerRefundId: string | null;
  amountPaise: number | null;
  currency: string;
  failureCode: string | null;
  failureReason: string | null;
  occurredAt: Date;
  rawPayload: Record<string, unknown>;
}

export interface RefundPaymentInput {
  organizationId: number;
  subscriptionInvoiceId?: number;
  paymentPurpose?: 'SUBSCRIPTION' | 'NOTIFICATION_WALLET_RECHARGE';
  referenceId?: string;
  providerOrderId: string;
  providerPaymentId: string | null;
  amountPaise: number;
  reason: string;
  idempotencyKey: string;
  providerRefundReference?: string;
}

export interface RefundPaymentResult {
  provider: SubscriptionPaymentProvider;
  providerRefundId: string;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  amountPaise: number;
}

export interface SubscriptionPaymentAdapter {
  readonly provider: SubscriptionPaymentProvider;
  isConfigured(): boolean;
  getStatus(): PaymentAdapterStatus;
  createOrder(input: CreatePaymentOrderInput): Promise<CreatePaymentOrderResult>;
  getOrderReference?(input: CreatePaymentOrderInput): string;
  getPaymentOrderStatus?(input: { providerOrderId: string; amountPaise: number; currency: string }): Promise<PaymentOrderReconciliation>;
  verifyCheckoutSignature?(input: { providerOrderId: string; providerPaymentId: string; signature: string }): boolean;
  verifyWebhookSignature(params: {
    rawBody: Buffer;
    signatureHeader?: string;
    secret?: string;
  }): WebhookSignatureVerificationResult;
  parseWebhookEvent(payload: unknown): ParsedPaymentWebhookEvent | null;
  refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult>;
  getRefundStatus?(input: { providerOrderId: string; providerRefundId: string; amountPaise: number }): Promise<RefundPaymentResult>;
  confirmPaymentEvent?(event: ParsedPaymentWebhookEvent): Promise<ParsedPaymentWebhookEvent | null>;
}

const VALID_WEBHOOK_EVENT_TYPES = new Set<SubscriptionWebhookEventType>([
  'payment.succeeded',
  'payment.failed',
  'refund.succeeded',
  'refund.failed',
]);

function safeEqualHex(left: string, right: string): boolean {
  const leftDigest = createHash('sha256').update(left).digest();
  const rightDigest = createHash('sha256').update(right).digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

export function signSandboxWebhookPayload(rawBody: Buffer | string, secret: string): string {
  const bodyBuffer = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  const hex = createHmac('sha256', secret).update(bodyBuffer).digest('hex');
  return `sha256=${hex}`;
}

export function buildSignedSandboxWebhookEvent(params: {
  eventId: string;
  eventType: SubscriptionWebhookEventType;
  providerOrderId: string;
  providerPaymentId?: string | null;
  providerRefundId?: string | null;
  amountPaise?: number | null;
  currency?: string;
  failureCode?: string | null;
  failureReason?: string | null;
  occurredAt?: Date;
  secret: string;
}): { rawBody: Buffer; signatureHeader: string; payload: Record<string, unknown> } {
  const payload: Record<string, unknown> = {
    eventId: params.eventId,
    eventType: params.eventType,
    providerOrderId: params.providerOrderId,
    providerPaymentId: params.providerPaymentId ?? null,
    providerRefundId: params.providerRefundId ?? null,
    amountPaise: params.amountPaise ?? null,
    currency: params.currency ?? 'INR',
    failureCode: params.failureCode ?? null,
    failureReason: params.failureReason ?? null,
    occurredAt: (params.occurredAt ?? new Date()).toISOString(),
  };
  const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
  const signatureHeader = signSandboxWebhookPayload(rawBody, params.secret);
  return { rawBody, signatureHeader, payload };
}

export function createSandboxPaymentAdapter(
  env: NodeJS.ProcessEnv = process.env
): SubscriptionPaymentAdapter {
  const resolveSecret = (overrideSecret?: string): string =>
    (overrideSecret ?? env.SUBSCRIPTION_SANDBOX_WEBHOOK_SECRET ?? '').trim();

  return {
    provider: 'SANDBOX',
    isConfigured() {
      return true;
    },
    getStatus() {
      return {
        provider: 'SANDBOX',
        configured: true,
        mode: 'SANDBOX',
        message: 'Deterministic local subscription payment sandbox adapter (no live charges).',
      };
    },
    async createOrder(input) {
      if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0) {
        throw new PaymentAdapterError(400, 'INVALID_AMOUNT', 'Payment amount must be positive.');
      }
      const identity = input.referenceId ?? String(input.subscriptionInvoiceId ?? '');
      if (!identity) throw new PaymentAdapterError(400, 'PAYMENT_REFERENCE_REQUIRED', 'A stable payment reference is required.');
      const keyDigest = createHash('sha256')
        .update(`${input.organizationId}:${input.paymentPurpose ?? 'SUBSCRIPTION'}:${identity}:${input.idempotencyKey}`)
        .digest('hex')
        .slice(0, 12);
      const providerOrderId = input.providerOrderId ?? `sbx_order_${keyDigest}`;
      return {
        provider: 'SANDBOX',
        providerOrderId,
        amountPaise: input.amountPaise,
        currency: input.currency || 'INR',
        status: 'CREATED',
        checkoutMetadata: {
          mode: 'SANDBOX',
          ...(input.invoiceNumber ? { invoiceNumber: input.invoiceNumber } : {}),
          organizationId: input.organizationId,
          paymentPurpose: input.paymentPurpose ?? 'SUBSCRIPTION',
          referenceId: identity,
        },
      };
    },
    getOrderReference(input) {
      const identity = input.referenceId ?? String(input.subscriptionInvoiceId ?? '');
      if (!identity) throw new PaymentAdapterError(400, 'PAYMENT_REFERENCE_REQUIRED', 'A stable payment reference is required.');
      const keyDigest = createHash('sha256').update(`${input.organizationId}:${input.paymentPurpose ?? 'SUBSCRIPTION'}:${identity}:${input.idempotencyKey}`).digest('hex').slice(0, 12);
      return input.paymentPurpose === 'NOTIFICATION_WALLET_RECHARGE'
        ? `PGW${keyDigest}`
        : `sbx_order_${keyDigest}`;
    },
    async getPaymentOrderStatus(input) {
      return { provider: 'SANDBOX', providerOrderId: input.providerOrderId, amountPaise: input.amountPaise, currency: input.currency, status: 'UNKNOWN', providerPaymentId: null };
    },
    verifyWebhookSignature({ rawBody, signatureHeader, secret }) {
      const resolvedSecret = resolveSecret(secret);
      if (!resolvedSecret) {
        return { valid: false, reason: 'Webhook verification secret is not configured.' };
      }
      if (!signatureHeader || !signatureHeader.trim()) {
        return { valid: false, reason: 'Missing webhook signature header.' };
      }
      const trimmed = signatureHeader.trim();
      const match = /^(?:sha256=)?([a-f0-9]{64})$/i.exec(trimmed);
      if (!match) {
        return { valid: false, reason: 'Malformed webhook signature format.' };
      }
      const expected = createHmac('sha256', resolvedSecret).update(rawBody).digest('hex');
      if (!safeEqualHex(match[1].toLowerCase(), expected)) {
        return { valid: false, reason: 'Invalid webhook signature.' };
      }
      return { valid: true };
    },
    parseWebhookEvent(payload) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return null;
      }
      const obj = payload as Record<string, unknown>;
      const eventId = typeof obj.eventId === 'string' ? obj.eventId.trim() : '';
      const eventType = typeof obj.eventType === 'string' ? obj.eventType.trim() : '';
      const providerOrderId =
        typeof obj.providerOrderId === 'string' ? obj.providerOrderId.trim() : '';

      if (
        !eventId ||
        !providerOrderId ||
        !VALID_WEBHOOK_EVENT_TYPES.has(eventType as SubscriptionWebhookEventType)
      ) {
        return null;
      }

      const occurredAt =
        typeof obj.occurredAt === 'string' || typeof obj.occurredAt === 'number'
          ? new Date(obj.occurredAt)
          : new Date();
      if (!Number.isFinite(occurredAt.getTime())) {
        return null;
      }

      const rawAmount = obj.amountPaise;
      const amountPaise =
        rawAmount === null || rawAmount === undefined
          ? null
          : typeof rawAmount === 'number' && Number.isSafeInteger(rawAmount) && rawAmount >= 0
            ? rawAmount
            : null;
      if (rawAmount !== null && rawAmount !== undefined && amountPaise === null) {
        return null;
      }

      return {
        eventId,
        eventType: eventType as SubscriptionWebhookEventType,
        providerOrderId,
        providerPaymentId:
          typeof obj.providerPaymentId === 'string' && obj.providerPaymentId.trim()
            ? obj.providerPaymentId.trim()
            : null,
        providerRefundId:
          typeof obj.providerRefundId === 'string' && obj.providerRefundId.trim()
            ? obj.providerRefundId.trim()
            : null,
        amountPaise,
        currency:
          typeof obj.currency === 'string' && obj.currency.trim()
            ? obj.currency.trim().toUpperCase()
            : 'INR',
        failureCode:
          typeof obj.failureCode === 'string' && obj.failureCode.trim()
            ? obj.failureCode.trim()
            : null,
        failureReason:
          typeof obj.failureReason === 'string' && obj.failureReason.trim()
            ? obj.failureReason.trim()
            : null,
        occurredAt,
        rawPayload: obj,
      };
    },
    async refundPayment(input) {
      if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0) {
        throw new PaymentAdapterError(400, 'INVALID_REFUND_AMOUNT', 'Refund amount must be positive.');
      }
      const keyDigest = createHash('sha256')
        .update(`${input.organizationId}:${input.paymentPurpose ?? 'SUBSCRIPTION'}:${input.referenceId ?? input.subscriptionInvoiceId ?? ''}:${input.idempotencyKey}`)
        .digest('hex')
        .slice(0, 12);
      return {
        provider: 'SANDBOX',
        providerRefundId: input.providerRefundReference ?? `sbx_refund_${input.subscriptionInvoiceId}_${keyDigest || randomUUID().slice(0, 8)}`,
        status: 'SUCCEEDED',
        amountPaise: input.amountPaise,
      };
    },
    async getRefundStatus(input) {
      return { provider: 'SANDBOX', providerRefundId: input.providerRefundId, amountPaise: input.amountPaise, status: 'SUCCEEDED' };
    },
    async confirmPaymentEvent(event) {
      return event;
    },
  };
}

type RazorpayConfig = {
  mode: 'test' | 'live';
  feeBearer: 'MERCHANT_BEARER' | 'CUSTOMER_BEARER' | 'DISABLED';
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  timeoutMs: number;
  fetchImpl: typeof fetch;
};

type RazorpayEntity = Record<string, unknown>;

export function resolveRazorpayFeeBearer(env:NodeJS.ProcessEnv=process.env):RazorpayConfig['feeBearer'] | null {
  const bearer=(env.RAZORPAY_CONVENIENCE_FEE_BEARER?.trim().toUpperCase()||'MERCHANT_BEARER');
  if(bearer==='MERCHANT_BEARER'||bearer==='DISABLED')return bearer;
  if(bearer==='CUSTOMER_BEARER'&&env.RAZORPAY_CUSTOMER_BEARER_APPROVED==='true'&&env.RAZORPAY_CONVENIENCE_FEE_ACTIVE==='true'&&env.RAZORPAY_CUSTOMER_BEARER_CHECKOUT_ACCEPTED==='true')return bearer;
  return null;
}

function resolveRazorpayConfig(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch): RazorpayConfig | null {
  const mode = (env.RAZORPAY_MODE?.trim().toLowerCase() || 'test');
  const keyId = env.RAZORPAY_KEY_ID?.trim() ?? '';
  const keySecret = env.RAZORPAY_KEY_SECRET?.trim() ?? '';
  const webhookSecret = env.RAZORPAY_WEBHOOK_SECRET?.trim() ?? '';
  const timeoutMs = Number(env.RAZORPAY_API_TIMEOUT_MS ?? '10000');
  const feeBearer=resolveRazorpayFeeBearer(env);
  if ((mode !== 'test' && mode !== 'live') || !keyId || !keySecret || !webhookSecret ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30000 || !feeBearer) return null;
  if (mode === 'live' && env.RAZORPAY_LIVE_MODE_APPROVED !== 'true') return null;
  if (mode === 'test' && !keyId.startsWith('rzp_test_')) return null;
  if (mode === 'live' && !keyId.startsWith('rzp_live_')) return null;
  return { mode, feeBearer, keyId, keySecret, webhookSecret, timeoutMs, fetchImpl };
}

function razorpayReceipt(input: CreatePaymentOrderInput): string {
  const identity = input.referenceId ?? String(input.subscriptionInvoiceId ?? '');
  if (!identity) throw new PaymentAdapterError(400, 'PAYMENT_REFERENCE_REQUIRED', 'A stable payment reference is required.');
  const digest = createHash('sha256')
    .update(`${input.organizationId}:${input.paymentPurpose ?? 'SUBSCRIPTION'}:${identity}:${input.idempotencyKey}`)
    .digest('hex').slice(0, 32).toUpperCase();
  return `PGMRZP${digest}`; // Razorpay receipt maximum is 40 characters.
}

function razorpayHexEqual(left: string, right: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) return false;
  return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

export function verifyRazorpayCheckoutSignature(input: {
  orderId: string; paymentId: string; signature: string; keySecret: string;
}): boolean {
  if (!input.orderId || !input.paymentId || !input.keySecret) return false;
  const expected = createHmac('sha256', input.keySecret).update(`${input.orderId}|${input.paymentId}`).digest('hex');
  return razorpayHexEqual(input.signature, expected);
}

function razorpayPaise(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function razorpayEntity(value: unknown): RazorpayEntity | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RazorpayEntity : null;
}

export function createRazorpayPaymentAdapter(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch
): SubscriptionPaymentAdapter {
  const config = resolveRazorpayConfig(env, fetchImpl);
  const configured = !!config;
  const notConfigured = () => new PaymentAdapterError(503, 'PROVIDER_NOT_CONFIGURED', 'Razorpay Test Mode credentials are not configured or are invalid.');

  const api = async (path: string, method: 'GET' | 'POST', body?: Record<string, unknown>, extraHeaders: Record<string, string> = {}): Promise<RazorpayEntity> => {
    if (!config) throw notConfigured();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    try {
      const response = await config.fetchImpl(`https://api.razorpay.com/v1${path}`, {
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${config.keyId}:${config.keySecret}`).toString('base64')}`,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...extraHeaders,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
      let parsed: unknown;
      try { parsed = await response.json(); } catch { parsed = null; }
      const entity = razorpayEntity(parsed);
      if (response.status === 401 || response.status === 403) {
        throw new PaymentAdapterError(503, 'RAZORPAY_AUTHENTICATION_FAILED', 'Razorpay rejected the configured server credentials. Verify the Test Mode Key ID and Key Secret.');
      }
      if (!response.ok || !entity) {
        // Never echo Razorpay response text, headers, credentials, or request bodies.
        throw new PaymentAdapterError(503, 'RAZORPAY_OUTCOME_UNKNOWN', 'Razorpay request could not be confirmed; retain the same reference and reconcile before retrying.');
      }
      return entity;
    } catch (error) {
      if (error instanceof PaymentAdapterError) throw error;
      throw new PaymentAdapterError(503, 'RAZORPAY_OUTCOME_UNKNOWN', 'Razorpay request timed out or could not be confirmed; retain the same reference and reconcile before retrying.');
    } finally { clearTimeout(timer); }
  };

  const verifyOrder = (order: RazorpayEntity, input: { amountPaise: number; currency: string; receipt?: string }): boolean =>
    typeof order.id === 'string' && !!order.id &&
    razorpayPaise(order.amount) === input.amountPaise &&
    order.currency === input.currency &&
    (!input.receipt || order.receipt === input.receipt);

  const paymentsFor = async (orderId: string): Promise<RazorpayEntity[]> => {
    const result = await api(`/orders/${encodeURIComponent(orderId)}/payments?count=100`, 'GET');
    return Array.isArray(result.items) ? result.items.map(razorpayEntity).filter((item): item is RazorpayEntity => !!item) : [];
  };

  const resolveOrderStatus = async (order: RazorpayEntity, expected: { amountPaise: number; currency: string; receipt?: string }): Promise<PaymentOrderReconciliation> => {
    const orderId = typeof order.id === 'string' ? order.id : '';
    if (!orderId || !verifyOrder(order, expected)) throw new PaymentAdapterError(409, 'RAZORPAY_ORDER_MISMATCH', 'Razorpay order identity, amount, currency, or receipt does not match the stored payment.');
    const receipt = expected.receipt ?? (typeof order.receipt === 'string' ? order.receipt : undefined);
    const base = { provider: 'RAZORPAY' as const, providerOrderId: expected.receipt ?? orderId, resolvedProviderOrderId: orderId, providerReference: receipt, amountPaise: expected.amountPaise, currency: expected.currency };
    if (order.status === 'paid') {
      const payments = await paymentsFor(orderId);
      const captured = payments.filter(payment => payment.status === 'captured' && payment.captured === true);
      if (captured.length !== 1) return { ...base, status: 'UNKNOWN', providerPaymentId: null };
      const payment = captured[0]!;
      if (razorpayPaise(payment.amount) !== expected.amountPaise || payment.currency !== expected.currency || payment.order_id !== orderId) {
        throw new PaymentAdapterError(409, 'RAZORPAY_PAYMENT_MISMATCH', 'Razorpay captured payment does not match the stored order.');
      }
      return { ...base, status: 'SUCCEEDED', providerPaymentId: typeof payment.id === 'string' ? payment.id : null };
    }
    if (order.status === 'created' && order.attempts === 0) return { ...base, status: 'CONFIRMED_CREATED', providerPaymentId: null };
    const payments = await paymentsFor(orderId);
    const captured = payments.filter((payment) => payment.status === 'captured' && payment.captured === true);
    if (captured.length === 1) {
      const payment = captured[0]!;
      if (razorpayPaise(payment.amount) === expected.amountPaise && payment.currency === expected.currency && payment.order_id === orderId) {
        return { ...base, status: 'SUCCEEDED', providerPaymentId: typeof payment.id === 'string' ? payment.id : null };
      }
    }
    if (payments.length > 0 && payments.every((payment) => payment.status === 'failed')) {
      const latestFailed = payments[payments.length - 1]!;
      return {
        ...base,
        status: 'FAILED',
        providerPaymentId: typeof latestFailed.id === 'string' ? latestFailed.id : null,
      };
    }
    return { ...base, status: 'PENDING', providerPaymentId: null };
  };

  return {
    provider: 'RAZORPAY',
    isConfigured: () => configured,
    getStatus: () => ({ provider: 'RAZORPAY', configured, mode: configured ? (config!.mode === 'test' ? 'SANDBOX' : 'LIVE') : 'UNCONFIGURED', message: configured ? `Razorpay ${config!.mode} payment gateway is configured.` : 'Razorpay Test Mode credentials are missing or invalid.' }),
    getOrderReference: (input) => razorpayReceipt(input),
    async createOrder(input) {
      if (!config) throw notConfigured();
      if (!Number.isSafeInteger(input.amountPaise) || !isMinimumRazorpayOrderAmountPaise(input.amountPaise) || input.currency !== 'INR') throw new PaymentAdapterError(400, 'INVALID_PAYMENT_AMOUNT', 'Razorpay requires an order amount of at least 100 paise and INR currency.');
      const receipt = razorpayReceipt(input);
      if (input.providerOrderId && input.providerOrderId !== receipt) throw new PaymentAdapterError(409, 'RAZORPAY_RECEIPT_MISMATCH', 'Razorpay receipt does not match the persisted idempotency identity.');
      const order = await api('/orders', 'POST', {
        amount: input.amountPaise,
        currency: input.currency,
        receipt,
        notes: {
          pgmantra_organization_id: String(input.organizationId),
          pgmantra_payment_purpose: input.paymentPurpose ?? 'SUBSCRIPTION',
          pgmantra_reference_id: input.referenceId ?? String(input.subscriptionInvoiceId ?? ''),
        },
      });
      if (!verifyOrder(order, { amountPaise: input.amountPaise, currency: input.currency, receipt })) throw new PaymentAdapterError(503, 'RAZORPAY_ORDER_RESPONSE_MISMATCH', 'Razorpay order response did not match the stored payment request.');
      return {
        provider: 'RAZORPAY', providerOrderId: String(order.id), providerReference: receipt, amountPaise: input.amountPaise, currency: input.currency, status: 'CREATED',
        checkoutMetadata: {
          provider: 'RAZORPAY', environment: config.mode.toUpperCase(), keyId: config.keyId,
          feeBearerPolicy: config.feeBearer, orderId: String(order.id), receipt, amount: input.amountPaise, currency: input.currency,
          checkoutScriptUrl: 'https://checkout.razorpay.com/v1/checkout.js',
        },
      };
    },
    async getPaymentOrderStatus(input) {
      if (!config) throw notConfigured();
      if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0 || input.currency !== 'INR') throw new PaymentAdapterError(400, 'RAZORPAY_REFERENCE_INVALID', 'Razorpay order reconciliation reference is invalid.');
      let order: RazorpayEntity;
      if (input.providerOrderId.startsWith('PGMRZP')) {
        const list = await api(`/orders?receipt=${encodeURIComponent(input.providerOrderId)}&count=100`, 'GET');
        const items = Array.isArray(list.items) ? list.items.map(razorpayEntity).filter((item): item is RazorpayEntity => !!item) : [];
        const matches = items.filter(item => item.receipt === input.providerOrderId);
        if (matches.length === 0) return { provider: 'RAZORPAY', providerOrderId: input.providerOrderId, providerReference: input.providerOrderId, amountPaise: input.amountPaise, currency: input.currency, status: 'UNKNOWN', providerPaymentId: null };
        if (matches.length !== 1) throw new PaymentAdapterError(409, 'RAZORPAY_RECEIPT_AMBIGUOUS', 'Razorpay returned multiple orders for one stable receipt.');
        order = matches[0]!;
      } else {
        order = await api(`/orders/${encodeURIComponent(input.providerOrderId)}`, 'GET');
      }
      return resolveOrderStatus(order, { amountPaise: input.amountPaise, currency: input.currency, receipt: input.providerOrderId.startsWith('PGMRZP') ? input.providerOrderId : undefined });
    },
    verifyCheckoutSignature: ({ providerOrderId, providerPaymentId, signature }) => !!config && verifyRazorpayCheckoutSignature({ orderId: providerOrderId, paymentId: providerPaymentId, signature, keySecret: config.keySecret }),
    verifyWebhookSignature({ rawBody, signatureHeader, secret }) {
      const webhookSecret = secret?.trim() || config?.webhookSecret;
      if (!webhookSecret) return { valid: false, reason: 'PROVIDER_NOT_CONFIGURED' };
      const signature = signatureHeader?.trim() ?? '';
      if (!/^[a-f0-9]{64}$/i.test(signature)) return { valid: false, reason: 'Malformed Razorpay signature.' };
      const expected = createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
      return { valid: razorpayHexEqual(signature, expected), reason: 'Invalid Razorpay webhook signature.' };
    },
    parseWebhookEvent(payload) {
      const root = razorpayEntity(payload);
      if (!root || typeof root.event !== 'string') return null;
      const eventName = root.event;
      const eventType: SubscriptionWebhookEventType | null =
        eventName === 'payment.captured' || eventName === 'order.paid' ? 'payment.succeeded' :
        eventName === 'payment.failed' ? 'payment.failed' :
        eventName === 'refund.processed' ? 'refund.succeeded' :
        eventName === 'refund.failed' ? 'refund.failed' : null;
      if (!eventType) return null;
      const payloadRoot = razorpayEntity(root.payload);
      const entityName = eventType.startsWith('refund.') ? 'refund' : eventName === 'order.paid' ? 'order' : 'payment';
      const entityWrap = razorpayEntity(payloadRoot?.[entityName]);
      const entity = razorpayEntity(entityWrap?.entity);
      if (!entity) return null;
      const id = typeof entity.id === 'string' ? entity.id : '';
      const orderId = typeof entity.order_id === 'string' ? entity.order_id : '';
      const paymentId = eventType.startsWith('refund.') ? (typeof entity.payment_id === 'string' ? entity.payment_id : null) : (eventName === 'order.paid' ? null : id || null);
      const refundId = eventType.startsWith('refund.') && typeof entity.receipt === 'string' && entity.receipt ? entity.receipt : eventType.startsWith('refund.') ? id || null : null;
      const amountPaise = razorpayPaise(entity.amount);
      if ((!orderId && eventName !== 'order.paid' && !eventType.startsWith('refund.')) || (eventName === 'order.paid' && !id) || !amountPaise || !paymentId && eventType.startsWith('refund.')) return null;
      const headerEventId = typeof root._razorpayEventId === 'string' ? root._razorpayEventId.trim() : '';
      const eventId = headerEventId || createHash('sha256').update(JSON.stringify(root)).digest('hex');
      return {
        eventId, eventType, providerOrderId: orderId || id, providerPaymentId: paymentId, providerRefundId: refundId,
        amountPaise, currency: typeof entity.currency === 'string' ? entity.currency.toUpperCase() : 'INR',
        failureCode: typeof entity.error_code === 'string' ? entity.error_code : null,
        failureReason: typeof entity.error_description === 'string' ? entity.error_description : null,
        occurredAt: typeof root.created_at === 'number' ? new Date(root.created_at * 1000) : new Date(), rawPayload: root,
      };
    },
    async confirmPaymentEvent(event) {
      if (!config) throw notConfigured();
      if (event.eventType.startsWith('refund.')) {
        const id = typeof event.rawPayload.payload === 'object' ? razorpayEntity(razorpayEntity(event.rawPayload.payload)?.refund) : null;
        const refundEntity = razorpayEntity(id?.entity);
        const refundId = typeof refundEntity?.id === 'string' ? refundEntity.id : '';
        const paymentId = typeof refundEntity?.payment_id === 'string' ? refundEntity.payment_id : '';
        if (!refundId || !paymentId) throw new PaymentAdapterError(409, 'RAZORPAY_REFUND_IDENTITY_MISMATCH', 'Razorpay refund callback identity is incomplete.');
        const actual = await api(`/payments/${encodeURIComponent(paymentId)}/refunds/${encodeURIComponent(refundId)}`, 'GET');
        if (actual.payment_id !== paymentId || razorpayPaise(actual.amount) !== event.amountPaise || actual.currency !== event.currency) throw new PaymentAdapterError(409, 'RAZORPAY_REFUND_MISMATCH', 'Razorpay refund status does not match the signed event.');
        const receipt = typeof actual.receipt === 'string' ? actual.receipt : '';
        if (!receipt) throw new PaymentAdapterError(409, 'RAZORPAY_REFUND_REFERENCE_MISSING', 'Razorpay refund has no recorded merchant reference.');
        const payment = await api(`/payments/${encodeURIComponent(paymentId)}`, 'GET');
        if (typeof payment.order_id !== 'string') throw new PaymentAdapterError(409, 'RAZORPAY_REFUND_ORDER_MISSING', 'Razorpay refund payment has no associated order.');
        const mappedType = actual.status === 'processed' ? 'refund.succeeded' : actual.status === 'failed' ? 'refund.failed' : null;
        if (!mappedType) return null;
        return { ...event, eventType: mappedType, providerOrderId: payment.order_id, providerRefundId: receipt, providerPaymentId: paymentId, amountPaise: Number(actual.amount), currency: String(actual.currency).toUpperCase() };
      }
      if (event.rawPayload.event === 'order.paid') {
        const rawOrder=razorpayEntity(razorpayEntity(razorpayEntity(event.rawPayload.payload)?.order)?.entity);
        const orderId=typeof rawOrder?.id==='string'?rawOrder.id:'';
        if(!orderId)throw new PaymentAdapterError(409,'RAZORPAY_ORDER_IDENTITY_MISMATCH','Razorpay paid-order event has no order identity.');
        const order=await api(`/orders/${encodeURIComponent(orderId)}`,'GET');
        if(order.id!==orderId||razorpayPaise(order.amount)!==event.amountPaise||order.currency!==event.currency)throw new PaymentAdapterError(409,'RAZORPAY_ORDER_MISMATCH','Razorpay paid order does not match the signed event.');
        const captured=(await paymentsFor(orderId)).filter(payment=>payment.status==='captured'&&payment.captured===true);
        if(captured.length!==1)return null;
        const payment=captured[0]!;
        if(razorpayPaise(payment.amount)!==event.amountPaise||payment.currency!==event.currency||payment.order_id!==orderId)throw new PaymentAdapterError(409,'RAZORPAY_PAYMENT_MISMATCH','Razorpay captured payment does not match its paid order.');
        return {...event,eventType:'payment.succeeded',providerOrderId:orderId,providerPaymentId:String(payment.id),amountPaise:Number(payment.amount),currency:String(payment.currency).toUpperCase()};
      }
      const candidate = typeof event.rawPayload.payload === 'object' ? razorpayEntity(razorpayEntity(event.rawPayload.payload)?.payment) : null;
      const paymentEntity = razorpayEntity(candidate?.entity);
      if (!paymentEntity || typeof paymentEntity.id !== 'string' || typeof paymentEntity.order_id !== 'string') throw new PaymentAdapterError(409, 'RAZORPAY_PAYMENT_IDENTITY_MISMATCH', 'Razorpay payment callback identity is incomplete.');
      const payment = await api(`/payments/${encodeURIComponent(paymentEntity.id)}`, 'GET');
      if (payment.id !== paymentEntity.id || payment.order_id !== paymentEntity.order_id || razorpayPaise(payment.amount) !== event.amountPaise || payment.currency !== event.currency) throw new PaymentAdapterError(409, 'RAZORPAY_PAYMENT_MISMATCH', 'Razorpay payment status does not match the signed event.');
      const order = await api(`/orders/${encodeURIComponent(String(payment.order_id))}`, 'GET');
      if (order.id !== payment.order_id || razorpayPaise(order.amount) !== event.amountPaise || order.currency !== event.currency) throw new PaymentAdapterError(409, 'RAZORPAY_ORDER_MISMATCH', 'Razorpay order does not match the signed payment event.');
      if (payment.status === 'captured' && payment.captured === true) return { ...event, eventType: 'payment.succeeded', providerOrderId: String(order.id), providerPaymentId: String(payment.id), amountPaise: Number(payment.amount), currency: String(payment.currency).toUpperCase() };
      if (payment.status === 'failed') return { ...event, eventType: 'payment.failed', providerOrderId: String(order.id), providerPaymentId: String(payment.id), amountPaise: Number(payment.amount), currency: String(payment.currency).toUpperCase() };
      return null;
    },
    async refundPayment(input) {
      if (!config) throw notConfigured();
      if (!input.providerPaymentId || !Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0) throw new PaymentAdapterError(400, 'INVALID_REFUND_REFERENCE', 'Razorpay refunds require a confirmed payment reference and positive amount.');
      const receipt = input.providerRefundReference ?? `PGMR${createHash('sha256').update(`${input.organizationId}:${input.paymentPurpose ?? 'SUBSCRIPTION'}:${input.referenceId ?? input.subscriptionInvoiceId ?? ''}:${input.idempotencyKey}`).digest('hex').slice(0, 28).toUpperCase()}`;
      const idempotency = receipt.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 36);
      if (idempotency.length < 10) throw new PaymentAdapterError(400, 'INVALID_REFUND_REFERENCE', 'Razorpay refund reference is invalid.');
      const refund = await api(`/payments/${encodeURIComponent(input.providerPaymentId)}/refund`, 'POST', { amount: input.amountPaise, receipt, notes: { pgmantra_order_id: input.providerOrderId, reason: input.reason.slice(0, 240) } }, { 'X-Refund-Idempotency': idempotency });
      if (refund.payment_id !== input.providerPaymentId || refund.receipt !== receipt || razorpayPaise(refund.amount) !== input.amountPaise || refund.currency !== 'INR') throw new PaymentAdapterError(409, 'RAZORPAY_REFUND_MISMATCH', 'Razorpay refund response does not match the reserved refund.');
      const status = refund.status === 'processed' ? 'SUCCEEDED' : refund.status === 'failed' ? 'FAILED' : refund.status === 'pending' ? 'PENDING' : null;
      if (!status) throw new PaymentAdapterError(503, 'RAZORPAY_REFUND_OUTCOME_UNKNOWN', 'Razorpay refund outcome remains unresolved and must be reconciled.');
      // The internal receipt is the stable domain reference; the real gateway refund id is kept in safe metadata by the caller/UI when available.
      return { provider: 'RAZORPAY', providerRefundId: receipt, status, amountPaise: input.amountPaise };
    },
    async getRefundStatus(input) {
      if (!config) throw notConfigured();
      const order = input.providerOrderId.startsWith('PGMRZP')
        ? null
        : await api(`/orders/${encodeURIComponent(input.providerOrderId)}`, 'GET');
      if (!order) return { provider: 'RAZORPAY', providerRefundId: input.providerRefundId, amountPaise: input.amountPaise, status: 'PENDING' };
      const payments = await paymentsFor(input.providerOrderId);
      const candidates = payments.filter(payment => typeof payment.id === 'string' && payment.status === 'captured' && payment.captured === true);
      if (candidates.length !== 1) return { provider: 'RAZORPAY', providerRefundId: input.providerRefundId, amountPaise: input.amountPaise, status: 'PENDING' };
      const payment = candidates[0]!;
      const list = await api(`/payments/${encodeURIComponent(String(payment.id))}/refunds?count=100`, 'GET');
      const refunds = Array.isArray(list.items) ? list.items.map(razorpayEntity).filter((item): item is RazorpayEntity => !!item) : [];
      const matches = refunds.filter(refund => refund.receipt === input.providerRefundId);
      if (matches.length !== 1) return { provider: 'RAZORPAY', providerRefundId: input.providerRefundId, amountPaise: input.amountPaise, status: 'PENDING' };
      const refund = matches[0]!;
      if (refund.payment_id !== payment.id || razorpayPaise(refund.amount) !== input.amountPaise || refund.currency !== 'INR') throw new PaymentAdapterError(409, 'RAZORPAY_REFUND_MISMATCH', 'Razorpay refund does not match the recorded payment and amount.');
      const status = refund.status === 'processed' ? 'SUCCEEDED' : refund.status === 'failed' ? 'FAILED' : 'PENDING';
      return { provider: 'RAZORPAY', providerRefundId: input.providerRefundId, amountPaise: input.amountPaise, status };
    },
  };
}

export function getSubscriptionPaymentAdapter(
  provider: SubscriptionPaymentProvider = 'SANDBOX',
  env: NodeJS.ProcessEnv = process.env
): SubscriptionPaymentAdapter {
  if (provider === 'SANDBOX') {
    return createSandboxPaymentAdapter(env);
  }
  if (provider === 'RAZORPAY') {
    return createRazorpayPaymentAdapter(env);
  }
  if (provider === 'PAYTM') {
    return createPaytmPaymentAdapter(env);
  }
  throw new PaymentAdapterError(
    400,
    'UNSUPPORTED_PAYMENT_PROVIDER',
    `Unsupported payment provider: ${String(provider)}`
  );
}

function paytmChecksum(data: string, key: string, salt?: string): string {
  if (Buffer.byteLength(key, 'utf8') !== 16 || Buffer.byteLength(key, 'utf8') !== key.length) {
    throw new PaymentAdapterError(503, 'PAYTM_CONFIGURATION_INVALID', 'Paytm staging merchant key is invalid.');
  }
  const resolvedSalt = salt ?? randomBytes(3).toString('base64');
  const hash = createHash('sha256').update(`${data}|${resolvedSalt}`).digest('hex');
  const cipher = createCipheriv('aes-128-cbc', Buffer.from(key, 'utf8'), Buffer.from('@@@@&&&&####$$$$'));
  return Buffer.concat([cipher.update(`${hash}${resolvedSalt}`, 'utf8'), cipher.final()]).toString('base64');
}

function verifyPaytmChecksum(data: string, key: string, checksum: string): boolean {
  try {
    if (Buffer.byteLength(key, 'utf8') !== 16 || Buffer.byteLength(key, 'utf8') !== key.length) return false;
    const decipher = createDecipheriv('aes-128-cbc', Buffer.from(key, 'utf8'), Buffer.from('@@@@&&&&####$$$$'));
    const decoded = Buffer.concat([decipher.update(checksum, 'base64'), decipher.final()]).toString('utf8');
    const salt = decoded.slice(-4);
    const expected = createHash('sha256').update(`${data}|${salt}`).digest('hex');
    const actual = decoded.slice(0, -4);
    return /^[A-Za-z0-9+/=]+$/.test(checksum) && actual.length === expected.length && timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
  } catch {
    return false;
  }
}

function paiseToPaytmAmount(amountPaise: number): string {
  return `${Math.floor(amountPaise / 100)}.${String(amountPaise % 100).padStart(2, '0')}`;
}

function paytmAmountToPaise(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const parsed = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function paytmOrderReference(input: CreatePaymentOrderInput): string {
  const identity = input.referenceId ?? String(input.subscriptionInvoiceId ?? '');
  if (!identity) throw new PaymentAdapterError(400, 'PAYMENT_REFERENCE_REQUIRED', 'A stable payment reference is required.');
  const stable = createHash('sha256').update(`${input.organizationId}:${input.paymentPurpose ?? 'SUBSCRIPTION'}:${identity}:${input.idempotencyKey}`).digest('hex').slice(0, 32).toUpperCase();
  return `${input.paymentPurpose === 'NOTIFICATION_WALLET_RECHARGE' ? 'PGW' : 'PGM'}${stable}`;
}

type PaytmConfig = {
  mid: string;
  key: string;
  website: string;
  callbackUrl: string;
  timeoutMs: number;
  fetchImpl: typeof fetch;
};

function resolvePaytmConfig(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch = fetch): PaytmConfig | null {
  const mid = env.PAYTM_STAGING_MID?.trim() ?? '';
  const key = env.PAYTM_STAGING_MERCHANT_KEY?.trim() ?? '';
  const website = env.PAYTM_STAGING_WEBSITE_NAME?.trim() || 'WEBSTAGING';
  const callbackUrl = env.PAYTM_STAGING_CALLBACK_URL?.trim() ?? '';
  const timeoutMs = Number(env.PAYTM_API_TIMEOUT_MS ?? '10000');
  if (!mid || !key || !callbackUrl || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30000) return null;
  let url: URL;
  try { url = new URL(callbackUrl); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  return { mid, key, website, callbackUrl, timeoutMs, fetchImpl };
}

function paytmWebhookBody(rawBody: Buffer): Record<string, string> | null {
  const params = new URLSearchParams(rawBody.toString('utf8'));
  const record: Record<string, string> = {};
  for (const [key, value] of params) {
    if (Object.hasOwn(record, key)) return null;
    record[key] = value;
  }
  return Object.keys(record).length ? record : null;
}

function paytmCallbackChecksumData(fields: Record<string, string>): string {
  return Object.keys(fields)
    .filter((key) => key !== 'CHECKSUMHASH')
    .sort()
    .map((key) => fields[key] ?? '')
    .join('|');
}

export function createPaytmPaymentAdapter(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch
): SubscriptionPaymentAdapter {
  const config = resolvePaytmConfig(env, fetchImpl);
  const configured = !!config;
  const failConfig = () => new PaymentAdapterError(503, 'PROVIDER_NOT_CONFIGURED', 'Paytm staging gateway is not configured.');
  const callApi = async (base: string, path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (!config) throw failConfig();
    const signature = paytmChecksum(JSON.stringify(body), config.key);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    try {
      const response = await config.fetchImpl(`${base}${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body, head: { signature } }), signal: controller.signal,
      });
      const json: unknown = await response.json();
      if (!response.ok || !json || typeof json !== 'object' || Array.isArray(json)) {
        throw new PaymentAdapterError(502, 'PAYTM_API_FAILED', 'Paytm staging API request failed.');
      }
      const result = json as Record<string, unknown>;
      const responseBody = result.body;
      const head = result.head;
      if (!responseBody || typeof responseBody !== 'object' || Array.isArray(responseBody) || !head || typeof head !== 'object' || typeof (head as Record<string, unknown>).signature !== 'string') {
        throw new PaymentAdapterError(502, 'PAYTM_RESPONSE_INVALID', 'Paytm returned an unverifiable response.');
      }
      if (!verifyPaytmChecksum(JSON.stringify(responseBody), config.key, (head as Record<string, unknown>).signature as string)) {
        throw new PaymentAdapterError(502, 'PAYTM_RESPONSE_SIGNATURE_INVALID', 'Paytm response signature could not be verified.');
      }
      return responseBody as Record<string, unknown>;
    } catch (error) {
      if (error instanceof PaymentAdapterError) throw error;
      throw new PaymentAdapterError(503, 'PAYTM_OUTCOME_UNKNOWN', 'Paytm staging request timed out or could not be confirmed; reconcile the stable order reference before retrying.');
    } finally { clearTimeout(timer); }
  };
  return {
    provider: 'PAYTM',
    isConfigured: () => configured,
    getStatus: () => ({ provider: 'PAYTM', configured, mode: configured ? 'STAGING' : 'UNCONFIGURED', message: configured ? 'Paytm staging payment gateway is configured.' : 'Paytm staging credentials and callback URL are not configured.' }),
    async createOrder(input) {
      if (!config) throw failConfig();
      if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0 || input.currency !== 'INR') throw new PaymentAdapterError(400, 'INVALID_PAYMENT_AMOUNT', 'Paytm subscription payments require a positive paise amount and INR currency.');
      const providerOrderId = paytmOrderReference(input);
      if (input.providerOrderId && input.providerOrderId !== providerOrderId) throw new PaymentAdapterError(409, 'PAYTM_ORDER_REFERENCE_MISMATCH', 'Paytm order reference does not match the persisted idempotency identity.');
      const body = {
        requestType: 'Payment', mid: config.mid, websiteName: config.website,
        orderId: providerOrderId, txnAmount: { value: paiseToPaytmAmount(input.amountPaise), currency: 'INR' },
        userInfo: { custId: `ORG${input.organizationId}` }, callbackUrl: config.callbackUrl,
      };
       const response = await callApi('https://securestage.paytmpayments.com', `/theia/api/v1/initiateTransaction?mid=${encodeURIComponent(config.mid)}&orderId=${encodeURIComponent(providerOrderId)}`, body);
      const info = response.resultInfo as Record<string, unknown> | undefined;
      const txnToken = typeof response.txnToken === 'string' ? response.txnToken : '';
       const resultStatus = String(info?.resultStatus ?? '').toUpperCase();
      const resultCode = String(info?.resultCode ?? '');
      // Only deterministic request-validation rejections are definitive non-creation.
      // Paytm documents 2023 as "Repeat Request Inconsistent"; an earlier identical
      // order may already exist, so that response must remain unresolved.
      const confirmedNonCreationCodes = new Set(['1007', '1008', '1011', '1012', '2004', '2005', '2007', '2013', '2014']);
      if (resultStatus === 'F' && confirmedNonCreationCodes.has(resultCode)) {
        throw new PaymentAdapterError(502, 'PAYTM_ORDER_NOT_CREATED', 'Paytm rejected the order request before creating an order.');
      }
      if (resultStatus !== 'S' || !txnToken) throw new PaymentAdapterError(503, 'PAYTM_ORDER_OUTCOME_UNKNOWN', 'Paytm order initiation was not conclusively confirmed; reconcile the persisted order reference before retrying.');
      return { provider: 'PAYTM', providerOrderId, amountPaise: input.amountPaise, currency: 'INR', status: 'CREATED', checkoutMetadata: { environment: 'STAGING', merchantId: config.mid, orderId: providerOrderId, txnToken, amount: paiseToPaytmAmount(input.amountPaise), checkoutScriptUrl: `https://securestage.paytmpayments.com/merchantpgpui/checkoutjs/merchants/${encodeURIComponent(config.mid)}.js` } };
    },
    getOrderReference(input) { return paytmOrderReference(input); },
    async getPaymentOrderStatus(input) {
      if (!config) throw failConfig();
      if (!input.providerOrderId || !Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0 || input.currency !== 'INR') throw new PaymentAdapterError(400, 'PAYTM_ORDER_REFERENCE_INVALID', 'Paytm reconciliation reference is invalid.');
      const response = await callApi('https://securegw-stage.paytmpayments.in', '/v3/order/status', { mid: config.mid, orderId: input.providerOrderId });
      const info = response.resultInfo as Record<string, unknown> | undefined;
      if (response.mid !== config.mid || response.orderId !== input.providerOrderId) throw new PaymentAdapterError(409, 'PAYTM_TRANSACTION_IDENTITY_MISMATCH', 'Paytm status response does not match the persisted merchant and order.');
      const status = String(info?.resultStatus ?? '').toUpperCase();
      if (status === 'NO_RECORD_FOUND') return { provider: 'PAYTM', providerOrderId: input.providerOrderId, amountPaise: input.amountPaise, currency: 'INR', status: 'UNKNOWN', providerPaymentId: null };
      const reportedCurrency = response.currency ?? response.txnCurrency;
      if (reportedCurrency !== undefined && reportedCurrency !== 'INR') throw new PaymentAdapterError(409, 'PAYTM_TRANSACTION_CURRENCY_MISMATCH', 'Paytm status currency does not match the INR subscription order.');
      if (paytmAmountToPaise(response.txnAmount) !== input.amountPaise) throw new PaymentAdapterError(409, 'PAYTM_TRANSACTION_AMOUNT_MISMATCH', 'Paytm status amount does not match the persisted order.');
      if (status === 'PENDING') {
        return { provider: 'PAYTM', providerOrderId: input.providerOrderId, amountPaise: input.amountPaise, currency: 'INR', status: 'PENDING', providerPaymentId: typeof response.txnId === 'string' ? response.txnId : null };
      }
      if (status !== 'TXN_SUCCESS' && status !== 'TXN_FAILURE') return { provider: 'PAYTM', providerOrderId: input.providerOrderId, amountPaise: input.amountPaise, currency: 'INR', status: 'UNKNOWN', providerPaymentId: null };
      return { provider: 'PAYTM', providerOrderId: input.providerOrderId, amountPaise: input.amountPaise, currency: 'INR', status: status === 'TXN_SUCCESS' ? 'SUCCEEDED' : 'FAILED', providerPaymentId: typeof response.txnId === 'string' ? response.txnId : null };
    },
    verifyWebhookSignature({ rawBody, signatureHeader }) {
      if (!config) return { valid: false, reason: 'PROVIDER_NOT_CONFIGURED' };
      const fields = paytmWebhookBody(rawBody);
      const signature = signatureHeader?.trim() ?? '';
      if (!fields || !signature || fields.CHECKSUMHASH !== signature) return { valid: false, reason: 'Missing or invalid Paytm checksum.' };
      return { valid: verifyPaytmChecksum(paytmCallbackChecksumData(fields), config.key, signature), reason: 'Invalid Paytm callback checksum.' };
    },
    parseWebhookEvent(payload) {
      if (!config || !payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
      const p = payload as Record<string, unknown>;
      if (String(p.MID ?? '') !== config.mid || typeof p.ORDERID !== 'string') return null;
      const status = String(p.STATUS ?? '').toUpperCase();
      const eventType = status === 'TXN_SUCCESS' ? 'payment.succeeded' : status === 'TXN_FAILURE' ? 'payment.failed' : null;
      if (!eventType) return null;
      const amountPaise = paytmAmountToPaise(p.TXNAMOUNT);
      if (amountPaise === null) return null;
      const providerPaymentId = typeof p.TXNID === 'string' && p.TXNID ? p.TXNID : null;
      const eventId = createHash('sha256').update(`${p.ORDERID}:${status}:${providerPaymentId ?? ''}`).digest('hex');
      return { eventId, eventType, providerOrderId: p.ORDERID, providerPaymentId, providerRefundId: null, amountPaise, currency: 'INR', failureCode: eventType === 'payment.failed' ? String(p.RESPCODE ?? 'PAYMENT_FAILED') : null, failureReason: eventType === 'payment.failed' ? String(p.RESPMSG ?? 'Payment failed at Paytm.') : null, occurredAt: new Date(), rawPayload: p };
    },
    async confirmPaymentEvent(event) {
      if (!config) throw failConfig();
      if (event.rawPayload.MID !== config.mid || event.rawPayload.ORDERID !== event.providerOrderId) throw new PaymentAdapterError(409, 'PAYTM_IDENTITY_MISMATCH', 'Paytm callback does not match the configured merchant and order.');
      const response = await callApi('https://securegw-stage.paytmpayments.in', '/v3/order/status', { mid: config.mid, orderId: event.providerOrderId });
      const info = response.resultInfo as Record<string, unknown> | undefined;
      const status = String(info?.resultStatus ?? '').toUpperCase();
      if (status === 'PENDING' || status === 'NO_RECORD_FOUND') return null;
      if (status !== 'TXN_SUCCESS' && status !== 'TXN_FAILURE') throw new PaymentAdapterError(502, 'PAYTM_STATUS_UNKNOWN', 'Paytm transaction status is unresolved.');
      if (response.mid !== config.mid || response.orderId !== event.providerOrderId || paytmAmountToPaise(response.txnAmount) !== event.amountPaise) throw new PaymentAdapterError(409, 'PAYTM_TRANSACTION_MISMATCH', 'Paytm transaction identity or amount does not match the callback.');
      const eventType = status === 'TXN_SUCCESS' ? 'payment.succeeded' : 'payment.failed';
      return { ...event, eventType, providerPaymentId: typeof response.txnId === 'string' ? response.txnId : null, amountPaise: event.amountPaise, currency: 'INR' };
    },
    async refundPayment(input) {
      if (!config) throw failConfig();
      if (!input.providerPaymentId || !input.providerOrderId || !Number.isSafeInteger(input.amountPaise) || input.amountPaise <= 0) throw new PaymentAdapterError(400, 'INVALID_REFUND_REFERENCE', 'Paytm refunds require a confirmed transaction reference and positive amount.');
      const refId = input.providerRefundReference ?? `PGMR${createHash('sha256').update(`${input.organizationId}:${input.paymentPurpose ?? 'SUBSCRIPTION'}:${input.referenceId ?? input.subscriptionInvoiceId ?? ''}:${input.idempotencyKey}`).digest('hex').slice(0, 30).toUpperCase()}`;
      const response = await callApi('https://securegw-stage.paytmpayments.in', '/refund/apply', { mid: config.mid, txnType: 'REFUND', orderId: input.providerOrderId, txnId: input.providerPaymentId, refId, refundAmount: paiseToPaytmAmount(input.amountPaise), comments: input.reason.slice(0, 500) });
      const info = response.resultInfo as Record<string, unknown> | undefined;
      if (response.mid !== config.mid || response.orderId !== input.providerOrderId || response.refId !== refId) {
        throw new PaymentAdapterError(409, 'PAYTM_REFUND_IDENTITY_MISMATCH', 'Paytm refund response does not match the requested merchant, order, and refund reference.');
      }
      const resultStatus = String(info?.resultStatus ?? '').toUpperCase();
      if (!['PENDING', 'TXN_SUCCESS', 'TXN_FAILURE'].includes(resultStatus)) throw new PaymentAdapterError(502, 'PAYTM_REFUND_UNCONFIRMED', 'Paytm refund request outcome is not confirmed.');
      return { provider: 'PAYTM', providerRefundId: refId, status: resultStatus === 'TXN_SUCCESS' ? 'SUCCEEDED' : resultStatus === 'TXN_FAILURE' ? 'FAILED' : 'PENDING', amountPaise: input.amountPaise };
    },
    async getRefundStatus(input) {
      if (!config) throw failConfig();
      const response = await callApi('https://securegw-stage.paytmpayments.in', '/v2/refund/status', { mid: config.mid, orderId: input.providerOrderId, refId: input.providerRefundId });
      const info = response.resultInfo as Record<string, unknown> | undefined;
      if (response.mid !== config.mid || response.orderId !== input.providerOrderId || response.refId !== input.providerRefundId) {
        throw new PaymentAdapterError(409, 'PAYTM_REFUND_IDENTITY_MISMATCH', 'Paytm refund status does not match the requested merchant, order, and refund reference.');
      }
      const status = String(info?.resultStatus ?? '').toUpperCase();
      if (status === 'PENDING' || status === 'NO_RECORD_FOUND') return { provider: 'PAYTM', providerRefundId: input.providerRefundId, amountPaise: input.amountPaise, status: 'PENDING' };
      if (status !== 'TXN_SUCCESS' && status !== 'TXN_FAILURE') throw new PaymentAdapterError(502, 'PAYTM_REFUND_STATUS_UNKNOWN', 'Paytm refund outcome is unresolved.');
      const amountPaise = paytmAmountToPaise(response.refundAmount);
      if (amountPaise !== input.amountPaise) throw new PaymentAdapterError(409, 'PAYTM_REFUND_AMOUNT_MISMATCH', 'Paytm refund amount does not match the recorded refund.');
      return { provider: 'PAYTM', providerRefundId: input.providerRefundId, amountPaise, status: status === 'TXN_SUCCESS' ? 'SUCCEEDED' : status === 'TXN_FAILURE' ? 'FAILED' : 'PENDING' };
    },
  };
}

export function createPaytmSignatureForTesting(data: string, key: string, salt: string): string {
  return paytmChecksum(data, key, salt);
}

export function createPaytmCallbackSignatureForTesting(fields: Record<string, string>, key: string, salt: string): string {
  return paytmChecksum(paytmCallbackChecksumData(fields), key, salt);
}

export interface RazorpayHealthStatus {
  configured: boolean;
  mode: 'TEST' | 'LIVE' | 'UNCONFIGURED';
  webhookConfigured: boolean;
  apiReachable: boolean;
  message: string;
}

export async function checkRazorpayApiHealth(
  environment: Record<string, string | undefined> = process.env,
  fetchFn: typeof fetch = fetch
): Promise<RazorpayHealthStatus> {
  const rawMode = (environment.RAZORPAY_MODE ?? 'test').trim().toLowerCase();
  const mode: 'TEST' | 'LIVE' | 'UNCONFIGURED' =
    rawMode === 'live' ? 'LIVE' : rawMode === 'test' ? 'TEST' : 'UNCONFIGURED';
  const keyId = environment.RAZORPAY_KEY_ID?.trim() || '';
  const keySecret = environment.RAZORPAY_KEY_SECRET?.trim() || '';
  const webhookConfigured = Boolean(environment.RAZORPAY_WEBHOOK_SECRET?.trim());
  const expectedPrefix = rawMode === 'live' ? 'rzp_live_' : 'rzp_test_';
  const liveApproved =
    rawMode !== 'live' ||
    environment.RAZORPAY_LIVE_MODE_APPROVED?.trim().toLowerCase() === 'true';

  if (!keyId || !keySecret || !keyId.startsWith(expectedPrefix) || !liveApproved) {
    return {
      configured: false,
      mode: 'UNCONFIGURED',
      webhookConfigured,
      apiReachable: false,
      message: 'Razorpay credentials are not configured or live approval flag is disabled.',
    };
  }
  if (
    environment.PGDESK_AUTH_TEST_MODE?.trim().toLowerCase() === 'true' ||
    environment.NODE_ENV?.trim().toLowerCase() === 'test'
  ) {
    return {
      configured: true,
      mode,
      webhookConfigured,
      apiReachable: false,
      message: `Razorpay ${mode} mode configured (live API calls disabled in test mode).`,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetchFn('https://api.razorpay.com/v1/orders?count=1', {
      method: 'GET',
      headers: {
        Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    await res.body?.cancel();
    if (res.status === 401 || res.status === 403) {
      return {
        configured: true,
        mode,
        webhookConfigured,
        apiReachable: false,
        message: 'Razorpay API rejected the configured Key ID / Key Secret.',
      };
    }
    return {
      configured: true,
      mode,
      webhookConfigured,
      apiReachable: res.ok,
      message: res.ok
        ? `Razorpay ${mode} API connectivity verified.`
        : `Razorpay API returned HTTP ${res.status}.`,
    };
  } catch {
    return {
      configured: true,
      mode,
      webhookConfigured,
      apiReachable: false,
      message: 'Razorpay API health check timed out or failed.',
    };
  } finally {
    clearTimeout(timer);
  }
}
