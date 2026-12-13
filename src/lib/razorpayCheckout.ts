export interface RazorpayCheckoutFailureSource {
  on(event: 'payment.failed', handler: (response: unknown) => void): void;
}

/** Register the checkout failure event without trusting or rendering its provider-supplied payload. */
export function registerRazorpayPaymentFailure(
  checkout: RazorpayCheckoutFailureSource,
  onFailure: () => void
): void {
  checkout.on('payment.failed', () => onFailure());
}
