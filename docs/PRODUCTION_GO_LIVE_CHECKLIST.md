# PGMantra Production Go-Live Checklist

This runbook separates application code already implemented in the repository from external DNS, provider dashboard, credential, and post-deployment acceptance verification tasks required before launching PGMantra in production.

---

## Section A — Completed in Code (Repository Implementation)

- **Centralized Email Templates (`src/server/emailTemplates.ts`)**: Responsive HTML + plain-text templates with HTML escaping and safe HTTP/HTTPS CTA URL sanitization for OTP verification, password reset, login alert, email-change confirmation, owner/manager/student invitations, admission confirmation, tenant welcome, rent reminder, payment receipt, complaint acknowledgement & status updates, subscription receipts/failures/renewals/expiry, security alerts, demo request confirmation, and admin lead alerts.
- **Strict Email Validation (`src/server/emailValidation.ts`)**: Syntax validation, lowercase normalization, disposable-domain blocking, and bounded MX lookup (`resolveMxBounded`, `2000ms` timeout with safe offline skip in local auth test mode).
- **Resend Integration & Webhook Tracking (`src/server/mailer.ts`, `src/server/routes/resendWebhook.ts`)**: Uses `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `RESEND_FROM_NAME`, `RESEND_WEBHOOK_SECRET`, Svix webhook signature verification, and monotonic status/bounce/complaint/suppression/delay updates into `notification_outbox` (`checkResendDomainHealth` probes `GET https://api.resend.com/domains`).
- **Verification & Security Gates (`src/server/routes/auth.ts`, `src/server/routes/account.ts`, `src/server/routes/adminAuth.ts`, `src/server/routes/operations.ts`)**:
  - 30-second OTP resend cooldown, verification required before `OWNER`/`MANAGER`/`TENANT` login (`EMAIL_NOT_VERIFIED`), unverified emails blocked from `/api/auth/forgot-password`.
  - Email change sends verification link and notifies the previous email address.
  - Password change/reset triggers security alert emails.
  - Payout/bank/GSTIN changes in Settings require current password confirmation and emit payout security alerts.
- **Invitations & Student Onboarding (`src/server/invitations.ts`, `src/server/routes/invitations.ts`, `src/server/routes/platform.ts`)**: 24-hour single-use hashed tokens, revoke/reissue atomic locking, manager-scoped student invites, tenant welcome email on acceptance, and `POST /api/platform/invitations/:invitationId/resend`.
- **Transactional Outbox & Providers (`src/server/transactionalOutbox.ts`, `src/server/notificationProviders.ts`, `src/server/notificationOutboxWorker.ts`)**: Idempotent enqueuing (`IN_APP`, `EMAIL`, `WHATSAPP`), automatic suppression of non-security emails to bounced/complained/suppressed addresses, and WhatsApp consent/opt-out checks.
- **Meta WhatsApp Cloud API (`src/server/whatsappCloudApi.ts`, `src/server/routes/whatsappWebhook.ts`)**: Per-organization AES-256-GCM encrypted token storage, platform fallback support, health probe (`checkWhatsAppPlatformHealth`), webhook verify/signature check, and template dispatching (`RENT_REMINDER`, `PAYMENT_CONFIRMATION`, `TENANT_ADMISSION`, `COMPLAINT_STATUS`).
- **Razorpay Billing (`src/server/paymentAdapter.ts`, `src/server/subscriptionBilling.ts`)**: HMAC-verified checkout and webhook reconciliation, `checkRazorpayApiHealth`, preserved introductory owner pricing (`₹1/occupied bed + ₹50 base` year 1, `₹2/bed + ₹100 base` year 2+), and subscription alert notifications.
- **Public Lead Capture & Platform CRM (`src/components/public/DemoRequestForm.tsx`, `src/server/routes/public.ts`, `src/components/platform/PlatformDemoLeadsWorkspace.tsx`, `src/server/routes/platformDemoLeads.ts`)**: Optional management method, notes, consent validation, requester confirmation + admin alert emails, lead status (`NEW`, `CONTACTED`, `DEMO_SCHEDULED`, `CONVERTED`, `REJECTED`, `LOST`), demo-completed tracking, and conversion to org + owner invite.
- **Admin Integration Health Workspace (`src/components/platform/PlatformIntegrationsWorkspace.tsx`, `src/server/routes/platformIntegrations.ts`)**: Read-only secret-free status & delivery metrics plus explicit live provider checks (`?checkProviders=1`) and diagnostic test dispatches.

---

## Section B — External Provider Dashboard Configurations

1. **Resend (`resend.com`)**
   - Add and verify the sending domain (recommended: `pgmantra.in` or `mail.pgmantra.in`).
   - Create an API key restricted to Sending access (or Domain Read + Sending if using live domain status health check in Admin).
   - Add Webhook endpoint: `https://<YOUR_PUBLIC_DOMAIN>/api/webhooks/resend`
   - Subscribe webhook events:
     - `email.sent`
     - `email.delivered`
     - `email.opened`
     - `email.delivery_delayed`
     - `email.bounced`
     - `email.complained`
     - `email.suppressed`
     - `email.failed`
   - Copy the `whsec_...` signing secret for `RESEND_WEBHOOK_SECRET`.

2. **Meta Developer Portal & WhatsApp Business Platform**
   - In Meta App Dashboard -> WhatsApp -> Configuration:
     - Webhook Callback URL: `https://<YOUR_PUBLIC_DOMAIN>/api/webhooks/whatsapp`
     - Verify Token: match `META_WEBHOOK_VERIFY_TOKEN` (or `WHATSAPP_VERIFY_TOKEN`).
     - Subscribe fields: `messages`, `message_template_status_update`.
   - Ensure Embedded Signup configuration ID (`META_EMBEDDED_SIGNUP_CONFIG_ID`) and OAuth redirect URI match `<APP_BASE_URL>`.
   - Obtain a permanent System User access token (`WHATSAPP_ACCESS_TOKEN`) for platform fallback sending.

3. **Razorpay Dashboard**
   - Create Live API keys after KYC approval (`rzp_live_...`).
   - Add Webhook endpoint: `https://<YOUR_PUBLIC_DOMAIN>/api/webhooks/subscription-payments/razorpay` (and wallet recharge webhook URL configured in your deployment routes).
   - Enable webhook events for `order.paid`, `payment.captured`, `payment.failed`, `refund.processed`, `refund.failed`.
   - Record webhook secret in `RAZORPAY_WEBHOOK_SECRET`.

---

## Section C — Domain & DNS Verification

Configure the DNS records issued by Resend on your DNS provider before switching `AUTH_EMAIL_VERIFICATION_ENABLED="true"`:

1. **SPF (`TXT`)**: Authorize Resend's mail servers on the sending subdomain/root as instructed by Resend.
2. **DKIM (`TXT` / `CNAME`)**: Publish all Resend DKIM public key records and wait for status = `Verified`.
3. **DMARC (`TXT` at `_dmarc.pgmantra.in`)**: Start with `v=DMARC1; p=quarantine; rua=mailto:dmarc@pgmantra.in` (or `p=none` briefly during initial monitoring, then enforce `p=quarantine` / `p=reject`).
4. Verify in PGMantra Platform Admin -> **Integrations health** -> **Check Live Provider Connectivity** that Resend reports `Domain Verified`.

---

## Section D — Business, Legal & Meta Template Approval

1. **Meta Business Verification**: Complete Meta Business Manager verification for the legal entity operating PGMantra so messaging tier limits and Embedded Signup onboarding work without sandbox number caps.
2. **Approved Meta WhatsApp Utility Templates**: Create and get Meta approval for these exact 4 templates (matching positional variables `{{1}}..{{n}}` in `src/server/whatsappCloudApi.ts`):
   - `WHATSAPP_TEMPLATE_RENT_REMINDER` (5 vars): `{{1}}` Property name, `{{2}}` Invoice number, `{{3}}` Amount due, `{{4}}` Due date, `{{5}}` Reminder kind (`upcoming` / `overdue`)
   - `WHATSAPP_TEMPLATE_PAYMENT_CONFIRMATION` (4 vars): `{{1}}` Property name, `{{2}}` Amount paid, `{{3}}` Paid date, `{{4}}` Receipt reference
   - `WHATSAPP_TEMPLATE_TENANT_ADMISSION` (4 vars): `{{1}}` Property name, `{{2}}` Tenant name, `{{3}}` Room/Bed label, `{{4}}` Join date
   - `WHATSAPP_TEMPLATE_COMPLAINT_STATUS` (3 vars): `{{1}}` Property name, `{{2}}` Complaint title, `{{3}}` New status
3. **Razorpay Live Activation**: Confirm bank settlement account, GST details, and KYC completion before enabling `RAZORPAY_MODE="live"` and `RAZORPAY_LIVE_MODE_APPROVED="true"`.

---

## Section E — Production Environment Variables (Render / Server Secret Manager)

Never commit real secrets to Git and never prefix server secrets with `VITE_`:

```env
NODE_ENV="production"
PGDESK_AUTH_TEST_MODE="false"
APP_URL="https://pgmantra.in"
APP_BASE_URL="https://pgmantra.in"

# Resend Email
RESEND_API_KEY="re_..."
RESEND_FROM_EMAIL="noreply@pgmantra.in"
RESEND_FROM_NAME="PGMantra"
RESEND_WEBHOOK_SECRET="whsec_..."
AUTH_EMAIL_VERIFICATION_ENABLED="true"
AUTH_EMAIL_PASSWORD_RESET_ENABLED="true"
SKIP_EMAIL_MX_CHECK="false"

# Meta WhatsApp
META_APP_ID="..."
META_APP_SECRET="..."
META_EMBEDDED_SIGNUP_CONFIG_ID="..."
META_WEBHOOK_VERIFY_TOKEN="..."
META_GRAPH_API_VERSION="v22.0"
WHATSAPP_TOKEN_ENCRYPTION_KEY="<32-byte-secret>"
WHATSAPP_ACCESS_TOKEN="..."
WHATSAPP_PHONE_NUMBER_ID="..."
WHATSAPP_BUSINESS_ACCOUNT_ID="..."
WHATSAPP_TEMPLATE_LANGUAGE_CODE="en"
WHATSAPP_DEFAULT_COUNTRY_CODE="91"
WHATSAPP_TEMPLATE_RENT_REMINDER="..."
WHATSAPP_TEMPLATE_PAYMENT_CONFIRMATION="..."
WHATSAPP_TEMPLATE_TENANT_ADMISSION="..."
WHATSAPP_TEMPLATE_COMPLAINT_STATUS="..."
VITE_META_APP_ID="..."
VITE_META_EMBEDDED_SIGNUP_CONFIG_ID="..."

# Razorpay
SUBSCRIPTIONS_ENABLED="true"
RAZORPAY_MODE="live"
RAZORPAY_LIVE_MODE_APPROVED="true"
RAZORPAY_KEY_ID="rzp_live_..."
RAZORPAY_KEY_SECRET="..."
RAZORPAY_WEBHOOK_SECRET="..."
```

---

## Section F — Post-Deploy Real-World Acceptance Runbook

Execute these live sanity checks immediately after deploying to production (or staging with real test keys):

1. **Integrations Health Check**: Sign in as Super Admin -> **Integrations health** -> click **Check Live Provider Connectivity** -> confirm Resend domain Verified, WhatsApp sender quality rating visible, and Razorpay API reachable.
2. **Admin Test Dispatches**: Send a diagnostic email to an external Gmail/Outlook inbox and a diagnostic WhatsApp message (`PAYMENT_CONFIRMATION`) to a test mobile number; confirm arrival and verify Resend webhook updates outbox status to `DELIVERED`.
3. **Public Demo Request -> Owner Conversion**: Submit `/#demo`, verify requester confirmation email + admin alert arrive, open Platform Admin -> **Demo requests**, mark demo completed, convert lead -> accept owner invite email (within 24h) -> verify email OTP -> sign in as Owner.
4. **Property Setup & Tenant Lifecycle**: Create hostel, room/bed, admit tenant -> verify admission email & WhatsApp (if consented) -> generate invoice & test payment -> confirm rent payment receipt email/WhatsApp -> invite student & accept invite -> verify tenant welcome email -> submit complaint & resolve -> verify complaint emails.
5. **Security Flows**: Test password reset OTP (`forgot-password` must reject unverified emails), email change (previous email must receive security alert), and bank/payout settings update (must require current password and email owner).
6. **Razorpay Payment & Webhook**: Complete a small-value subscription or notification wallet payment in Razorpay Test/Live mode -> confirm invoice/subscription activates strictly after verified server/webhook confirmation, never from frontend redirect alone.
