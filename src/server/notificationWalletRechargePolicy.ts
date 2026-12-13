export const MAX_NOTIFICATION_RECHARGE_PAISE = 9_007_199_254_740_991n;
export const MIN_RAZORPAY_RECHARGE_PAISE = 100n;

export function isRechargeAmountAllowedForProvider(amountPaise: bigint, provider: string): boolean {
  return provider !== 'RAZORPAY' || amountPaise >= MIN_RAZORPAY_RECHARGE_PAISE;
}

export type RazorpayRechargeCheckoutFailure = 'PROVIDER_MISMATCH' | 'NOT_CONFIGURED' | 'ORDER_UNAVAILABLE' | 'ORDER_MISMATCH' | 'NOT_PENDING' | 'INVALID_SIGNATURE';

export async function verifyRazorpayRechargeCheckoutThenReconcile<T>(input: {
  provider: string;
  configured: boolean;
  status: string;
  storedOrderId: string | null;
  checkoutOrderId: string;
  paymentId: string;
  signature: string;
  verifySignature: (values: { providerOrderId: string; providerPaymentId: string; signature: string }) => boolean;
  reconcile: () => Promise<T>;
}): Promise<{ ok: true; result: T } | { ok: false; reason: RazorpayRechargeCheckoutFailure }> {
  if (input.provider !== 'RAZORPAY') return { ok: false, reason: 'PROVIDER_MISMATCH' };
  if (!input.configured) return { ok: false, reason: 'NOT_CONFIGURED' };
  if (!input.storedOrderId) return { ok: false, reason: 'ORDER_UNAVAILABLE' };
  if (input.checkoutOrderId !== input.storedOrderId) return { ok: false, reason: 'ORDER_MISMATCH' };
  if (!['PENDING', 'INITIATION_UNKNOWN'].includes(input.status)) return { ok: false, reason: 'NOT_PENDING' };
  if (!input.paymentId || !input.signature || !input.verifySignature({ providerOrderId: input.storedOrderId, providerPaymentId: input.paymentId, signature: input.signature })) {
    return { ok: false, reason: 'INVALID_SIGNATURE' };
  }
  return { ok: true, result: await input.reconcile() };
}

export type RechargeState = 'CREATED' | 'INITIATION_UNKNOWN' | 'PENDING' | 'CONFIRMED' | 'FAILED' | 'EXPIRED' | 'REFUND_PENDING' | 'REFUND_UNKNOWN' | 'REFUNDED';

export function parseRechargeAmountPaise(value: unknown): bigint {
  if (typeof value !== 'string' || !/^[1-9]\d{0,15}$/.test(value)) {
    throw new RangeError('Recharge amount must be a positive integer amount in paise.');
  }
  const amount = BigInt(value);
  if (amount > MAX_NOTIFICATION_RECHARGE_PAISE) throw new RangeError('Recharge amount exceeds supported provider precision.');
  return amount;
}

export function mayInitiateRecharge(state: RechargeState): boolean {
  return state === 'CREATED';
}

export function resolveRechargeProviderOutcome(input: {
  current: RechargeState;
  providerStatus: 'SUCCEEDED' | 'FAILED' | 'PENDING' | 'UNKNOWN';
  amountPaise: bigint;
  expectedAmountPaise: bigint;
  currency: string;
  expectedCurrency: string;
  providerOrderId: string | null;
  expectedProviderOrderId: string | null;
}): { state: RechargeState; shouldCredit: boolean } {
  if (input.amountPaise !== input.expectedAmountPaise || input.currency !== input.expectedCurrency || !input.providerOrderId || input.providerOrderId !== input.expectedProviderOrderId) {
    throw new Error('RECHARGE_PROVIDER_IDENTITY_MISMATCH');
  }
  if (input.current === 'CONFIRMED') return { state: 'CONFIRMED', shouldCredit: false };
  if (input.current === 'REFUND_PENDING' || input.current === 'REFUND_UNKNOWN' || input.current === 'REFUNDED') {
    throw new Error('RECHARGE_REFUND_STATE_CONFLICT');
  }
  if (input.providerStatus === 'SUCCEEDED') return { state: 'CONFIRMED', shouldCredit: true };
  if (input.providerStatus === 'FAILED') return { state: 'FAILED', shouldCredit: false };
  if (input.providerStatus === 'PENDING') return { state: 'PENDING', shouldCredit: false };
  return { state: input.current === 'CREATED' ? 'INITIATION_UNKNOWN' : input.current, shouldCredit: false };
}
