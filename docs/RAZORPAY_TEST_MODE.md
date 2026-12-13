# Razorpay Test Mode setup

PGMantra now selects Razorpay for new subscription checkouts and notification wallet recharges. Historical Paytm payment attempts and wallet orders remain readable and continue to use Paytm reconciliation/refund paths.

## Required credentials

In Razorpay Dashboard, switch to **Test Mode** and obtain:

- Test Key ID (`rzp_test_…`)
- Test Key Secret
- Test webhook secret (set while configuring the webhook)

The server accepts these process environment variables only:

```text
RAZORPAY_MODE=test
RAZORPAY_KEY_ID
RAZORPAY_KEY_SECRET
RAZORPAY_WEBHOOK_SECRET
RAZORPAY_API_TIMEOUT_MS=10000
RAZORPAY_LIVE_MODE_APPROVED=false
```

To enter the three values without putting them in chat, command history, tracked files, or output, dot-source this script in the same interactive PowerShell session that launches the backend:

```powershell
. .\scripts\configure-razorpay-test-secrets.ps1
```

Each value is prompted as masked input. The script sets process-local variables and prints only SET states. The variables disappear when that PowerShell process exits. Never run it with `-Debug`, and do not use `VITE_` names.

## Webhook setup

Configure the Razorpay Test Mode webhook URL as:

```text
https://<PGMantra test/staging host>/api/webhooks/subscription-payments/razorpay
```

This is the implemented backend endpoint (`POST /api/webhooks/subscription-payments/:provider`). It reads the raw request bytes and verifies `X-Razorpay-Signature` before parsing. Configure `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`, and `refund.failed`. Razorpay's webhook event identifier header is used for deduplication where present. A webhook is still checked against the server-side order/payment API before accounting changes.

Use a reachable test/staging host when sending dashboard test events; Razorpay cannot deliver webhooks to an inaccessible local-only address.

## Fee policy

The checkout total starts at the stored PGMantra invoice or wallet recharge amount. The default is `MERCHANT_BEARER`; PGMantra does not add an arbitrary percentage. Customer-borne convenience fees remain unavailable unless the Razorpay account feature is explicitly activated and the application-side approval gates are set. Razorpay's feature is account-level and may not apply to every method or flow. Do not enable customer bearer for e-mandate/Paper NACH or wallet recharge without separate product and provider acceptance. The current checkout flow has no independent fee quote, so the safe default remains merchant-borne.

## Test and live mode

Offline adapter tests use mocked fetch responses; they do not contact Razorpay. Test Mode acceptance still requires the owner to configure Test credentials and complete actual Test Mode checkout, webhook, reconciliation, and refund round trips. Live mode requires `RAZORPAY_MODE=live`, live-prefixed credentials, and `RAZORPAY_LIVE_MODE_APPROVED=true`; leave this disabled. Live payment readiness and deployment are not implied by Test Mode code.

## Wallet migration prerequisite

The application schema includes a notification-wallet provider constraint that allows Paytm, Razorpay, and sandbox. Migration `drizzle/0028_razorpay_notification_wallet_provider.sql` replaces the prior Paytm/sandbox-only constraint while retaining historical providers. It is registered in the migration journal and guarded local auth-test workflow, but registering it does not apply it to any database. Wallet recharge on Razorpay requires the approved local migration workflow to complete successfully before use; no production migration or provider readiness is implied.
