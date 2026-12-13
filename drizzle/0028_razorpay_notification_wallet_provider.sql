-- Adds Razorpay for new notification wallet recharge orders while retaining
-- PAYTM and SANDBOX values for historical records and deterministic tests.
ALTER TABLE public.notification_wallet_recharge_orders
  DROP CONSTRAINT notification_wallet_recharge_provider_check;

ALTER TABLE public.notification_wallet_recharge_orders
  ADD CONSTRAINT notification_wallet_recharge_provider_check
  CHECK (provider IN ('PAYTM', 'RAZORPAY', 'SANDBOX'));
