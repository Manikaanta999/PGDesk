# PGMantra Current-State Audit

**Inspection date:** 2026-11-30  
**Scope:** Repository source, schema definitions, migration files, configuration manifests, and the designated offline-safe test suite. No live database, production service, or external provider was contacted.

## Executive summary

PGMantra is a React/TypeScript single-page application with an Express/TypeScript API and PostgreSQL accessed through Drizzle ORM. Its strongest current product areas are property/bed management, tenant lifecycle, rent invoicing and manual payment reconciliation, complaints/notices, invitations, file handling, and owner/tenant experiences.

The codebase contains subscription fields, access policy, trial expiration, feature entitlement scaffolding, and a versioned pricing catalog. It does **not** contain a subscription billing ledger or a wired subscription-payment integration. Subscription enforcement is disabled by the code default and can be enabled by configuration. The payment gateway order table is present in the schema, but source search found no gateway order creation, verification, webhook, or refund implementation. Existing rent payment flows are manual/UPI-submission based, with owner review.

Platform administration currently provisions organizations and owner invitations and manages pricing versions. The inspected admin UI/API do not expose a general organization list, owner account management, subscription lifecycle controls, payment monitoring, or revenue reporting.

The safe offline suite passed **453 tests**. This verifies those targeted behaviors only; it is not runtime verification of all workflows. No database state, app pages, provider delivery, payment, deployment setup, or migration history was queried. Visual UX assessment is source-based; no browser session was available to this audit.

### Summary matrix

| Area | Implemented | Verified | Partial | Broken | Missing | Blocked |
|---|---|---|---|---|---|---|
| Core app architecture and routes | Yes | Tests pass for selected modules/routes | — | Not found by this review | — | Runtime/deployment topology |
| Public and owner operations | Yes | Targeted unit/API tests pass | Some workflows have limited scope | Not established | Attendance not found | Full end-to-end operation |
| Tenant portal | Yes | Selected auth, upload, and policy tests pass | Payment/reporting remains manual | Not established | Attendance not found | Live account/data behavior |
| Platform admin | Onboarding and pricing catalog | Pricing UI/API test coverage passes | Org management is onboarding-centric | Not established | Organization directory and subscription/payment controls | Live account access |
| Subscriptions | Status policy, trial creation/expiry, pricing catalog | Policy/pricing tests pass | No subscription billing lifecycle | Not established | Payment collection/renewal ledger | Current organization states |
| Rent payments | Manual submission, approval, reversal, receipts | Billing logic tests pass | No integrated collection gateway | Not established | Automated gateway collection/refund | Provider/runtime behavior |
| Communications | Email, WhatsApp, outbox, cron wiring | Provider/outbox/webhook tests pass | Only rent reminders are visibly wired to outbox dispatch | Not established | SMS provider; broad notification producers/UI | Provider configuration and deliveries |
| Database | PostgreSQL schema/migrations in repository | Connection parser and migration tests pass | Live schema not compared | Not established | — | Current DB, migration application state |
| UX/accessibility | Responsive layouts and UI states in source | Some pricing component tests pass | No holistic visual/accessibility run | Not established | — | Browser/device review |

Statuses in this matrix summarize inspected evidence, not exhaustive pass/fail counts. “Verified” means covered by the named offline tests, not validated against live services.

## 1. Technology and runtime architecture

| Concern | Current evidence |
|---|---|
| Frontend | React `^19.0.1`, React DOM `^19.0.1`, React Router `^7.18.5`, Vite `^8.3.0`, TypeScript `^7.0.2`. The app is a client-side SPA with Vite middleware in development and static `dist` serving in production. (`package.json`; `src/App.tsx`; `server.ts`) |
| Backend | Node.js/TypeScript, Express `^4.21.2`; server entry point is `server.ts`. |
| Database | PostgreSQL via `pg` `^8.23.1`, Drizzle ORM `^0.45.4` and Drizzle Kit `^0.31.11`. The app uses a shared `pg.Pool` and Drizzle schema (`src/db/index.ts`, `src/db/connection.ts`). |
| Auth | App-owned password auth and HMAC-signed sessions plus Firebase client/Admin SDK integration. Public registration is rejected; account creation is invitation-driven. |
| Storage | Storage abstraction supports local DB/local disk and S3-compatible storage; the repository includes AWS S3 SDK dependencies and file encryption/key management. Storage configuration and actual provider availability were not tested. (`src/lib/storage.ts`, `src/server/routes/files.ts`, `src/server/fileEncryption.ts`) |
| Email | Resend API and configurable email-webhook transports; delivery is disabled in local auth-test mode. (`src/server/mailer.ts`) |
| WhatsApp | Meta WhatsApp Cloud API template sender and signed callback handler. Local auth-test mode suppresses delivery. (`src/server/whatsappCloudApi.ts`, `src/server/routes/whatsappWebhook.ts`) |
| SMS | Policy flags/gates for OTP exist, but no SMS provider adapter/dependency was found in the inspected source. Availability is therefore not verified and should not be assumed. |
| Payments | No payment SDK dependency found. Local rent collection is represented by manual payment records, including tenant-submitted UPI details and owner approval. A Razorpay-labeled order table exists but no corresponding gateway workflow was found. |
| Jobs | Cron-style authenticated HTTP routes; no in-process scheduler was found. Deployment scheduler configuration was not inspected/verified. |
| Logging | `console` logging with route-level error responses; global Express API error middleware sanitizes 5xx responses. Request ID middleware is mounted. No centralized log/trace integration was found in the inspected manifests. |
| Deployment | Development uses `tsx` + Vite; production serves built assets via Express. Docker-related files exist, but deployment was not run and deployment environment/provider configuration was not inspected. |

```mermaid
flowchart LR
  Browser[React SPA / Vite] -->|HTTP API| Express[Express API]
  Express --> Auth[Session / Firebase auth]
  Express --> ORM[Drizzle ORM]
  ORM --> PG[(PostgreSQL)]
  Express --> Storage[Local or S3-compatible file storage]
  Express --> Email[Resend or email webhook]
  Express --> WA[Meta WhatsApp Cloud API]
  Cron[External cron caller] -->|CRON_SECRET-protected routes| Express
  WA -->|Signed delivery-status webhook| Express
```

## 2. Feature inventory and workflow status

### Public site and identity

| Feature | Status | Evidence / limits |
|---|---|---|
| Landing, About, Contact, Privacy, Terms | IMPLEMENTED | Routes in `src/App.tsx`; content in `src/pages/LandingPage.tsx` and `src/pages/InfoPages.tsx`. No visual/browser review in this audit. |
| Public hostel listings and enquiry form | IMPLEMENTED | `/api/public/properties`, `/api/public/properties/:slug`, `/api/public/enquiries` in `src/server/routes/public.ts`; property listing UI in `src/pages/PublicListingPage.tsx`. Enquiries are stored against the property/organization, not a platform-wide lead pipeline. |
| Login, logout, session restore | IMPLEMENTED | `src/pages/LoginPage.tsx`, `src/context/AuthContext.tsx`, `src/server/routes/auth.ts`, `src/middleware/auth.ts`. |
| Public registration | MISSING (intentionally rejected) | `POST /api/auth/register` is handled by `rejectPublicRegistration`; invitation acceptance is the account-creation route. |
| Demo access | IMPLEMENTED but gated | `/api/auth/demo` requires non-production and demo mode; selects preset seeded accounts. Runtime config and database content were not inspected. |
| Demo video | PARTIAL | Marketing config has an empty video URL placeholder; image thumbnail is defined. (`src/config/marketing.ts`) |
| SEO sitemap and robots | IMPLEMENTED | `/sitemap.xml` and `/robots.txt` in `server.ts`; dynamic sitemap reads public listings at request time. Not runtime-tested here. |

### Platform administration

| Feature | Status | Evidence / limits |
|---|---|---|
| Admin role and platform organization boundary | IMPLEMENTED | `ADMIN` is a role; admin resolution requires organization slug `pgdesk-platform` (`src/lib/platformAuth.ts`, `src/middleware/auth.ts`). |
| Organization onboarding and owner invitation | IMPLEMENTED | `POST /api/platform/organizations` creates organization and invitation, assigns PILOT or one-calendar-month TRIALING state, then delivers owner invitation (`src/server/routes/platform.ts`). UI is a create-and-invite form (`src/pages/PlatformAdminPage.tsx`). |
| Existing organization directory, search, details | MISSING in inspected admin UI/API | Platform page renders onboarding and Pricing Catalog only. `platform.ts` exposes no organization-list/read endpoint. |
| Re-invite owner / revoke invitation | IMPLEMENTED | `POST /api/platform/organizations/:organizationId/owner-invitations` and `POST /api/platform/invitations/:invitationId/revoke`. |
| Admin account/owner status management | PARTIAL | Bootstrap script exists outside normal onboarding; platform API has owner invitation but no inspected owner-edit/deactivate endpoint. |
| Subscription management, payment monitoring, revenue reporting | MISSING from inspected platform admin | No such platform endpoint or screen found in `platform.ts` / `PlatformAdminPage.tsx`. |
| Versioned pricing catalog | IMPLEMENTED | Draft, preview, publication challenge, publish, and retire API; email OTP step-up and audit are tested (`src/server/routes/platformPricingVersions.ts`, `src/server/pricing/*`, `src/components/platform/pricing/*`). |
| Audit logs | PARTIAL | Organization-level audit log retrieval is exposed through owner settings; events are recorded by workflows. No platform-wide audit log UI/API was found. |

### Owner/manager operations

| Feature | Status | Evidence / limits |
|---|---|---|
| Dashboard KPIs, occupancy, collections, balances, complaints/leads, expenses | IMPLEMENTED | `/api/dashboard`; `src/pages/dashboard/OverviewPage.tsx`. |
| Property, floor, room, bed management | IMPLEMENTED | `/api/properties` endpoints; property/room/bed tables and `PropertiesPage.tsx`. Property soft deletion exists. |
| Tenant admission, profile/KYC, transfer, move-out/checkout | IMPLEMENTED | `/api/tenants` endpoints; `TenantsPage.tsx`, `TenantDetailPage.tsx`. Move-out review is present in owner flows. |
| Tenant invitation/account linking | IMPLEMENTED | `/api/invitations/tenants/:tenantId`, tokenized invitations and acceptance flow; linking is constrained to matching tenant/org/email records. |
| Rent invoices, pro-rata, late fees, manual payments, approval, reversal, receipt PDFs | IMPLEMENTED | `/api/billing/*`, `src/server/billingEngine.ts`, `src/lib/billing.ts`; tests cover billing calculations and policy. |
| Expenses, adjustments, CSV P&L report | IMPLEMENTED | `/api/expenses`, expense correction/reversal, `/api/reports/pnl.csv`; `expenseLedger.ts`, `operations.ts`. |
| Complaints/comments, notices, enquiries | IMPLEMENTED | `/api/complaints`, `/api/notices`, `/api/enquiries`; owner UI pages present. |
| Staff/manager invitations and property scoping | IMPLEMENTED | `POST /api/staff`; OWNER only, checks assigned properties and invites MANAGER. |
| Daily logbook | PARTIAL/IMPLEMENTED | Logbook setup and daily logbook table/activation gates exist; automation and billing/reminders are limited to activated properties. Full operational UX was not tested. |
| Attendance | MISSING in inspected schema/routes/pages | No attendance table, API route, or page was found in the schema and file inventories. |
| Multiple properties | IMPLEMENTED | Property records are organization-scoped and owners can manage multiple properties; manager access is filtered by assigned property IDs. |

### Tenant/hosteller

| Feature | Status | Evidence / limits |
|---|---|---|
| Tenant sign-in, invitation acceptance, profile | IMPLEMENTED | Shared login; `POST /api/invitations/accept`; `/api/tenant/profile`; tenant route guard. |
| Current/past stays, invoices, payments, receipts | IMPLEMENTED | `/api/tenant/overview`, `/api/tenant/payments`, `/api/tenant/invoices/:id/receipt.pdf`; `TenantPortalPage.tsx` and tab components. |
| UPI payment submission | IMPLEMENTED as manual submission | Tenant sends payment reference/proof; owner reviews it. Not a real-time gateway payment. |
| Complaints and comments | IMPLEMENTED | `/api/tenant/complaints` and `/api/tenant/complaints/:id/comments`. |
| Move-out request | IMPLEMENTED | `/api/tenant/move-out-request`; owner-side review exists. |
| Attendance | MISSING in inspected source | No attendance model, endpoint, or UI found. |
| Link-code/link-request alternative access | NOT IMPLEMENTED at route | `POST /api/tenant/link-code` and `/link-request` return unavailable responses; do not treat as functional account linking. |
| Documents | PARTIAL | Upload/reference/access controls and KYC/payment proof categories exist; comprehensive tenant document vault functionality was not established. |

## 3. Subscription and pricing architecture

**Classification: PARTIAL.** This is not a blank area, but it is not a complete commercial subscription/payment lifecycle.

### Present

- Organization fields: `planTier`, `subscriptionStatus`, `trialStartedAt`, `trialEndsAt`, `pilotEntitlement`, `subscriptionUpdatedAt`, `renewalAt`, `graceEndsAt`, `suspendedAt`. No separate subscription/plan-invoice ledger table is defined. (`src/db/schema.ts`, `organizations`)
- Status policy includes `TRIALING`, `PILOT`, `ACTIVE`, `PAST_DUE`, `SUSPENDED`, `EXPIRED`, `CANCELLED`. `resolveSubscriptionAccess` permits ACTIVE, entitled PILOT, unexpired trial, and PAST_DUE only during grace. (`src/lib/subscriptionPolicy.ts`)
- Platform organization onboarding selects PILOT or starts a one-calendar-month TRIALING period. (`src/server/routes/platform.ts`)
- A cron handler expires trials by changing TRIALING organizations whose `trialEndsAt` has passed to EXPIRED. `POST /api/cron/daily-billing` invokes it. (`src/server/subscriptions.ts`, `src/server/routes/cron.ts`)
- Middleware exists to gate unsafe requests when subscriptions are enabled; safe methods bypass the gate, ADMIN bypasses it, and current code defaults `SUBSCRIPTIONS_ENABLED` to false. (`src/lib/entitlements.ts`, `src/middleware/subscription.ts`)
- `FUTURE_PLAN_ENTITLEMENTS` contains FREE/STARTER/GROWTH/ENTERPRISE prices and limits, but feature flags are all true and the default disabled-subscription path grants the FREE entitlement. These constants should not be mistaken for an active billing catalogue. (`src/lib/entitlements.ts`)
- Platform-managed `pricing_versions` stores launch/standard commercial inputs (monthly price components, annual discount, trial days, message rates/allowance, effective date); publishing is step-up protected. It is a pricing catalogue, not an organization subscription ledger.

### Not found / not verified

- No subscription invoice/charge records, payment attempt ledger, automatic recurring payment, renewal/upgrade/downgrade/cancellation workflow, payment-failure retry mechanism, or webhook-driven subscription activation was found.
- No plan selection/checkout/payment workflow for owners was found.
- `PAST_DUE`, `SUSPENDED`, `CANCELLED`, `renewalAt`, `graceEndsAt`, and `suspendedAt` are represented in data/policy, but no complete mutation/lifecycle management screen or platform API was found.
- No feature-specific enforcement is apparent in the entitlement feature map (all listed features are enabled for every tier); quota helper references exist but not a full feature-matrix enforcement path.
- Scheduled execution of cron routes is a deployment concern and was not verified.

**Launch implication (HIGH):** If paid self-serve subscriptions are part of launch scope, the current evidence does not establish that they can be sold, charged, renewed, or reconciled. Treat this as a launch blocker for that business model, not as evidence that the broader operations product is unusable.

## 4. Payments

### Rent collection

- `invoices`, `payments`, `payment_reversals`, and `payment_gateway_orders` tables exist. Payment methods include CASH, UPI, BANK, ONLINE, UNKNOWN; approvals include APPROVED, PENDING_APPROVAL, REJECTED. (`src/db/schema.ts`)
- Tenants submit payment details through `/api/tenant/payments`; owners/managers record/review payments through `/api/billing/payments` and `/api/billing/payments/:id/review`.
- Reconciliation derives paid amount/balance from approved payments; payment reversals create an accounting reversal record and are owner-only (`/api/billing/payments/:id/reverse`). This is not a provider refund.
- UPI details and payment instructions are organization settings; receipt PDFs are generated locally.
- Idempotency keys and unique constraints exist for payment/expense operations; tests cover some financial integrity behaviors.

### Gateway status

- `payment_gateway_orders` has a `RAZORPAY` default and fields for provider order/payment IDs, amount, currency, and state. Search found no provider SDK or source use of this table outside schema relations.
- No gateway order creation, checkout, signature verification, payment webhook, automated refund, card/net-banking implementation, payment reconciliation against a provider, or recurring billing was found.
- Therefore gateway support is **MISSING/NOT VERIFIED**, not an active Razorpay integration. No payment or provider request was made during this audit.

## 5. Notifications and communication

| Channel / purpose | Status | Evidence |
|---|---|---|
| Email delivery | IMPLEMENTED | Resend and email webhook adapters with timeout/result classification; invitation, auth and step-up flows use email transport. Configuration/runtime availability not checked. |
| WhatsApp | IMPLEMENTED, selectively wired | Meta Cloud API template sender supports four typed message shapes; rent reminders are the outbox producer located in `notifications.ts`. Local auth-test mode disables send. |
| WhatsApp callbacks | IMPLEMENTED | GET challenge verification and POST raw-body HMAC signature verification; provider status ordering/correlation is tested. |
| SMS | MISSING / BLOCKED | SMS OTP feature gate exists, but no SMS sending adapter was located. Do not infer SMS delivery is available. |
| In-app notifications | PARTIAL | `in_app_notifications` schema and relations exist, but no server producer/read API was found in source search. |
| Rent reminders | IMPLEMENTED | Cron enqueues before-due/overdue email/WhatsApp reminders subject to consent, preference, activation and balance checks; outbox uses idempotency, claims, retry and ambiguous outcome handling. |
| Receipts, complaints, notices, admissions, auth OTP, subscription alerts | PARTIAL | Outbox enum admits these types and WhatsApp has type definitions, but end-to-end producers were not established for all types. |
| Cost/usage billing | MISSING | Pricing catalogue contains message-rate fields and email allowances, but no usage ledger, wallet, deduction, or customer notification-billing workflow was found. |

**Operational risk (MEDIUM/HIGH depending on launch promises):** Provider configuration and external scheduler operation are unverified. Pricing values without a usage ledger do not demonstrate cost measurement or charging.

## 6. Database and data model

### Tables in `src/db/schema.ts` (29)

| Domain | Tables |
|---|---|
| Tenant/identity | `organizations`, `users`, `user_sessions`, `invitations`, `rate_limit_buckets` |
| Property and occupancy | `properties`, `floors`, `rooms`, `beds`, `tenants`, `move_out_requests`, `daily_logbook_entries` |
| Billing and finance | `invoices`, `payment_gateway_orders`, `payments`, `payment_reversals`, `expenses`, `expense_adjustments` |
| Communications | `notification_outbox`, `in_app_notifications` |
| Operations | `complaints`, `complaint_comments`, `notices`, `enquiries`, `audit_logs` |
| Pricing / security / files | `pricing_versions`, `pricing_publication_challenges`, `organization_encryption_keys`, `uploaded_files` |

### Key relationships and integrity controls

- Most tenant business tables carry `organization_id`; routes commonly scope reads/writes by the authenticated user's organization and, for managers, allowed property IDs (`src/middleware/propertyAccess.ts`, `src/server/routes/*`).
- Core hierarchy: organization → properties → floors/rooms/beds; tenant records link to organization/property/optional bed/user; invoices link organization/property/tenant; payments link organization/invoice/tenant; complaints link organization/property/tenant and comments.
- Invitations have an organization FK and a composite tenant/organization FK. Role-scope check prevents ADMIN invitations and requires a tenant record exactly for TENANT role.
- Unique constraints include organization/property slug, user email, session ID, invitation token hash, invoice number per organization, one normal invoice per tenant-period, bed label per room, active tenant per bed, and scoped payment/expense idempotency keys.
- Expense adjustments use a composite expense/organization FK and enforce correction/reversal shapes; payment reversal rows enforce unique original/reversal payment pair participation.
- Notification outbox has organization-scoped idempotency and unique provider/channel message IDs; uploaded file schema tracks encryption version/key version and object lifecycle.
- Enum types include user roles, property gender, room/bed/tenant/deposit states, billing mode, invoice/payment states, expense/complaint/enquiry classifications.
- Drizzle relations are defined for selected parts of the graph; not every FK has a corresponding ORM relation declaration.

### Schema coverage gaps and limits

- Subscription fields reside on `organizations`; there are no subscription events, subscription invoices, provider charge records, message-usage ledger, attendance, or SMS delivery tables in the current schema.
- `payment_gateway_orders` appears schema-only in application source search. `in_app_notifications` has a table/relations but no located producer or API.
- Whether any schema tables are unused in a live database, whether indexes are actually installed, and whether current DB schema equals checked-in schema are **BLOCKED**: this audit did not connect to any database.
- Repository migration journal contains `0000_baseline` through `0021_smooth_moonstone` (22 journal entries). The latest checked-in migration adds organization encryption-key storage and file encryption version fields/constraints. Applied migration state is **BLOCKED**; no migration was executed.

```mermaid
erDiagram
  ORGANIZATIONS ||--o{ USERS : owns
  ORGANIZATIONS ||--o{ PROPERTIES : owns
  PROPERTIES ||--o{ FLOORS : contains
  PROPERTIES ||--o{ ROOMS : contains
  FLOORS ||--o{ ROOMS : contains
  ROOMS ||--o{ BEDS : contains
  TENANTS }o--|| PROPERTIES : occupies
  TENANTS }o--o| BEDS : assigned
  TENANTS }o--o| USERS : linked_account
  TENANTS ||--o{ INVOICES : billed
  INVOICES ||--o{ PAYMENTS : settled_by
  PAYMENTS ||--o{ PAYMENT_REVERSALS : reversed_by
  ORGANIZATIONS ||--o{ INVITATIONS : scopes
  ORGANIZATIONS ||--o{ EXPENSES : scopes
  ORGANIZATIONS ||--o{ COMPLAINTS : scopes
  ORGANIZATIONS ||--o{ NOTIFICATION_OUTBOX : scopes
  ORGANIZATIONS ||--o{ UPLOADED_FILES : scopes
```

Diagram shows principal relationships only; it is not an exhaustive FK listing.

## 7. Authentication and security controls

### Controls found

- Password hashes use Node `scrypt`; session tokens use HMAC signing and include user, organization, role, token version, session ID, auth method, and expiry. `user_sessions` supports revocation and last-seen tracking. (`src/lib/security.ts`, `src/middleware/auth.ts`)
- Session cookie is HttpOnly, path `/`, seven-day max-age, and SameSite/Secure policy varies by production/HTTPS/embedded context. Production non-embedded flow is cookie-only; bearer flow is also supported.
- Auth middleware checks user activity, role, platform-admin organization slug, token version, and active/revoked DB session. `logout-all` increments token version and revokes sessions.
- Password reset/OTP code paths include throttling, lockout policy, single-use/expiry checks, session revocation and audit entries. Email/password/phone changes require authentication and verification flows. Public registration is rejected.
- Invitation tokens are hashed at rest, expire after 24 hours, are locked/claimed transactionally, and are one-use; tenant invite acceptance verifies tenant/org/email linkage.
- Role checks and organization/property scopes are used throughout major route groups; platform routes apply `requireAuth` plus `requirePlatformAdmin`.
- CSRF origin guard applies to unsafe cookie-authenticated requests, with cron/webhook path exemptions; webhook handlers have separate authentication/signature checks. Security headers include content-type/referrer and frame restrictions; HSTS is applied for production HTTPS.
- Upload handling has file category/size/type validation, magic-byte validation, organization/tenant access checks, private-file encryption paths, rate limiting, and authenticated access. Specific provider/storage configuration remains unverified.

### Findings / caveats

- Admin role is a special `ADMIN` attached to one magic platform slug; no fine-grained platform-admin permission model or separate admin-identity store was found.
- Platform organization/admin record presence and actual account login readiness are **BLOCKED** because no live DB query or credential test was performed.
- `GET /api/tenant/overview` calls `resolveAllTenantStays`, which can update the user organization/property assignment if the linked active stay is in a different organization. This is a state mutation on a GET and merits explicit review/testing; it was not exercised here. (`src/server/routes/tenantPortal.ts`)
- `resolveAuthUser` throttles session `lastSeenAt` updates asynchronously and suppresses update errors; this is observability/session activity bookkeeping, not a sign-in failure path. (`src/middleware/auth.ts`)
- Production secrets, allowed origins, Firebase configuration, TLS certificates, storage, and cron deployment configuration were not read or tested. No values were printed.
- No claim is made that this was a formal penetration test. No attack requests were sent.

## 8. Frontend and UX review

- SPA route guards redirect anonymous users to `/login` and enforce role-specific routes in `src/App.tsx`.
- Owner navigation includes dashboard, properties/rooms, students, billing, expenses/reports, complaints, enquiries, notices, settings/help; mobile bottom navigation is separately rendered in `DashboardLayout`.
- Tenant portal has desktop and mobile navigation and tabs for home/rent/complaints/account, plus past stays and move-out workflows.
- Platform admin navigation is limited to Organizations onboarding and Pricing Catalog.
- Source contains responsive breakpoints, loading/error/empty states, validation, toasts, semantic navigation labels, focus-visible styles, and pricing modal focus handling tests. Pricing draft flow protects unsaved changes.
- This was a source review only. No desktop/mobile browser test, screen-reader run, visual regression, runtime console check, or keyboard-only walkthrough was performed. Therefore UX is **IMPLEMENTED / NOT RUN**, not PASS.
- No comprehensive page-by-page audit of every button/interaction was performed; see “Inspection limits”.

## 9. API inventory

Base API routes are mounted in `server.ts`. Route groups below include main implemented endpoints; grouped entries share auth/scope described in the final column. Validation is generally through Zod schemas; error handling is per route and the app has a final sanitized API error middleware.

| Base / endpoints | Purpose and access/scope |
|---|---|
| `/api/health` GET | Database health probe; not invoked in this audit. |
| `/api/auth/config` GET; `/me` GET; `/login` POST; `/google/session` POST; `/verify-otp` POST; `/forgot-password` POST; `/reset-password` POST; `/register` POST; `/demo` POST; `/logout` POST; `/logout-all` POST | Auth/session/config, password and OTP, Google session exchange, demo, registration rejection, logout. Auth-specific policies and rate limits apply; public endpoints do not require a session. |
| `/api/invitations/accept` POST | Public single-use invitation acceptance; creates user/session. |
| `/api/invitations/tenants/:tenantId` POST; `/:invitationId/revoke` POST | OWNER-scoped tenant invitation/revocation, subscription middleware; organization and property scoped. |
| `/api/platform/organizations` POST; `/organizations/:organizationId/owner-invitations` POST; `/invitations/:invitationId/revoke` POST | Authenticated platform admin onboarding/invitation operations. |
| `/api/platform/pricing-versions` GET/POST; `/pricing-versions/preview` POST; `/:versionId` GET/PATCH; `/:versionId/publication-challenge` POST; `/:versionId/publish` POST; `/:versionId/retire` POST | Platform-admin pricing catalogue, preview and OTP step-up publication. |
| `/api/account` GET; `/profile` PATCH; `/change-password` POST; `/email-change/request|confirm` POST; `/phone-change/request|confirm` POST; `/notifications` PATCH; `/rent-reminder-consent` PATCH; `/sessions/revoke-others|revoke-all` POST | Authenticated self-service profile/security/preferences/sessions. |
| `/api/admin/users` GET; `/users/:userId/reset-password` POST | Despite `/admin` prefix, OWNER-only reset of manager/tenant accounts inside the owner's organization; no platform admin reset endpoint. |
| `/api/public/properties` GET; `/properties/:slug` GET; `/enquiries` POST | Public listing and enquiry submission; enquiry writes to the selected property organization. |
| `/api/dashboard` GET | OWNER/MANAGER, organization and allowed-property scoped analytics. |
| `/api/properties` GET/POST; `/:id` PATCH/DELETE; `/:id/logbook` GET; `/:id/logbook/preview|activate` POST; `/:id/bed-map` GET; `/:id/floors` POST; `/:id/rooms` POST; `/rooms/:roomId/capacity` PATCH; `/rooms/:roomId/beds` POST; `/beds/:bedId` PATCH | Property and occupancy administration; OWNER/MANAGER roles vary by endpoint; mutations generally subscription-gated and organization/property scoped. |
| `/api/tenants` GET/POST; `/:id` GET/PATCH; `/:id/unlink` POST; `/:id/kyc-status` PATCH; `/:id/transfer` POST; `/:id/move-out` POST; owner move-out review route | Tenant lifecycle and KYC; OWNER/MANAGER, organization/property scope; mutations subscription-gated. |
| `/api/billing/invoices` GET; `/generate` POST; `/payments` POST; `/payments/:id/review` POST; `/payments/:id/reverse` POST; `/invoices/:id/receipt.pdf` GET | OWNER/MANAGER for most operations, OWNER for reversal; invoice/property organization scoping; mutations subscription-gated. |
| `/api/tenant/overview` GET; `/profile` PATCH; `/payments` POST; `/complaints` POST; `/complaints/:id/comments` POST; `/move-out-request` POST; `/invoices/:id/receipt.pdf` GET; `/link-code` and `/link-request` POST | TENANT-only linked-stay operations; organization/tenant linkage checks. Link-code routes return unavailable responses. |
| `/api/complaints` GET/POST; `/complaints/:id` PATCH; `/complaints/:id/comments` POST; `/notices` GET/POST; `/notices/:id` PATCH/DELETE; `/enquiries` GET; `/enquiries/:id` PATCH; `/expenses` GET/POST; expense adjustment route; `/reports/pnl.csv` GET; `/settings` GET/PATCH; `/staff` POST | OWNER/MANAGER operations with OWNER-only sensitive actions and organization/property scopes. Mutations generally subscription-gated. |
| `/api/files/upload|presign|confirm` POST; `/:id` GET/DELETE | Authenticated; subscription checks on writes except tenant writes use the specific helper; category/access/encryption checks. |
| `/api/cron/expire-invitations|cleanup-uploads|daily-billing` POST | CRON_SECRET protected; invokes state-changing cleanup/billing/outbox/trial-expiry. Not called during audit. |
| `/api/webhooks/whatsapp` GET/POST | Meta verify challenge and raw-body HMAC verification; applies delivery status only. |

### API coverage caveats

- The route inventory documents implementation from source, not a live API contract test for every endpoint.
- Platform admin lacks organization GET/list/management endpoints in the inspected router.
- No subscriptions/checkout API or gateway-payment API was found.
- Exact per-endpoint response schemas are not repeated here; individual handlers and Zod definitions are the source of truth.

## 10. Tests and reliability

### Executed

- `npm run test:safe` — **PASS**, exit code 0; Node test summary: 453 tests, 453 pass, 0 fail, 0 skipped/cancelled/todo (duration shown by runner: ~11.3 seconds).
- Suite includes unit and HTTP/component tests for billing, auth policy/roles, invitation policy, security, database URL/TLS parsing, file validation/encryption/storage, subscription policy/middleware, pricing, notifications, WhatsApp, file routes, and selected authorization routes.
- Integration tests that may require external DB state are excluded from `test:safe`; no test in this audit was intended to touch a live DB or external provider.

### Not run

- No `npm test` full suite, build, type-check/lint, e2e browser suite, live DB test, visual check, real email/WhatsApp delivery, payment/gateway request, cron call, or migration was run.
- Tests establish only the behavior covered by their assertions; features without tests remain IMPLEMENTED/NOT RUN or BLOCKED.

## 11. Business workflow reconstruction

| Workflow | Current implementation | Missing / dependency / status |
|---|---|---|
| Owner discovers product | Landing, feature/pricing marketing content, login/contact/legal pages | Demo video URL placeholder; browser visual check NOT RUN. |
| Owner requests demo or submits enquiry | Public property enquiry saves property-level enquiry | No identified platform-admin demo-request review workflow. A contact page exists; actual contact delivery was not verified. |
| Platform provisions organization | Admin submits organization and owner details; organization and invitation created transactionally | Admin access and email transport required; no organization directory. Implemented, runtime BLOCKED. |
| Owner accepts invite | Hashed one-use 24-hour token, password creation and session issue | Email delivery/secure link availability depends on provider config; not tested live. |
| Owner configures property | Property/floor/room/bed APIs and UI | Entitlement checks depend on subscription enablement; DB state NOT RUN. |
| Owner admits resident | Tenant creation, bed assignment, invoice and lifecycle operations | Implementation exists; not exercised against live DB. |
| Routine operations | Dashboard, rent, expenses, complaints, notices, leads, logbook | Attendance not found. Workflows independently tested only in part. |
| Tenant accesses portal | Account invitation/linking, overview, payment submission, complaints, profile, move-out | Requires linked tenant; no account or record was created/tested. |
| Owner collects rent | Invoices and manual cash/bank/UPI records, tenant UPI submission/review, reversal and PDF receipt | No integrated gateway charge/refund. |
| Owner starts/renews/cancels subscription | Admin onboarding can create PILOT or trial state; trial expiry by cron | No owner checkout, payment, renewal or cancellation lifecycle located. |
| Admin manages customer org/subscription | Onboarding and invitations; pricing versions | Existing-org list, owner management dashboard, payment monitoring, and subscription state controls missing from inspected UI/API. |

## 12. Gaps, risks and launch readiness

These are evidence-based scope gaps, not proof of exploitability. Rank is conditional on the intended launch scope.

| Rank | Finding | Evidence / impact |
|---|---|---|
| HIGH (if subscription revenue is launch-critical) | Subscription billing lifecycle is incomplete | Organization status/trial fields and pricing catalogue exist, but no subscription payment/renewal ledger, checkout, gateway, retry, or owner self-service flow was found. |
| HIGH (if online rent collection is promised) | Payment gateway integration is absent in runtime source | Gateway order schema is not used by application source; available payment screens are manual submissions/approval. |
| MEDIUM | Platform operations are onboarding-centric | Admin can create orgs/invite owners and manage pricing but cannot browse organizations or manage subscription/payment lifecycle from inspected UI/API. |
| MEDIUM (cost control) | Message pricing is not matched by usage accounting | Pricing versions store message prices/allowances; no message-usage ledger or deductions were found. |
| MEDIUM | SMS OTP delivery not established | SMS policy flag exists but no sender adapter was found; do not enable SMS-dependent auth until delivery path is verified. |
| MEDIUM | Cron execution depends on external operational setup | Routes exist and are secret-protected; no scheduler/deployment invocation was verified. Billing, invitation expiry, trial expiry, reminders and cleanup depend on it. |
| MEDIUM | Some data models lack visible product/API use | In-app notifications and Razorpay order records are present in schema but no consumer/producer was found (gateway table search was source-wide). This invites schema/product drift. |
| LOW/MEDIUM | GET tenant overview includes conditional account updates | `resolveAllTenantStays` may update user organization/property assignment while resolving a GET. Review idempotence/semantics and cover with a focused test. |
| BLOCKED | Current local platform admin/org status unknown | No local database query was made; previous conversations and environment state were intentionally not used as evidence. |
| BLOCKED | Production/provider/deployment configuration unknown | No environment values were read; no provider credentials, external calls, live services, or deployment scheduler were examined. |
| NOT RUN | Holistic UX/accessibility and end-to-end readiness | No browser/device or assistive-technology review was performed. |

### Future remediation ordering (recommendations only; not implemented)

1. Confirm launch scope and which flows are required on day one (manual rent records vs gateway payments; pilot/trial vs paid subscriptions; SMS vs email/WhatsApp).
2. Resolve and verify organization/admin provisioning safely in the approved environment; do not infer database content from repository code.
3. If paid plans are in scope, specify and implement the subscription lifecycle only after this current-state report is accepted; include accounting/webhook/idempotency and access enforcement tests.
4. If online payments are in scope, select and formally configure a gateway, then implement order/verification/webhook/refund and reconciliation flows; keep manual payment paths distinct.
5. Establish notification producer/consent/cost boundaries and operational delivery monitoring; verify cron scheduler and provider status without sending messages during this audit.
6. Conduct separate browser, mobile, accessibility, end-to-end, deployment, and database migration-state reviews before commercial launch.

## 13. Exact files inspected

This list covers files read directly or queried for this report; search results also informed inventories. It is not a claim that every file in the repository was read line-by-line.

- Root: `package.json`, `server.ts`
- App/navigation/UI: `src/App.tsx`, `src/pages/PlatformAdminPage.tsx`, `src/components/layout/DashboardLayout.tsx`, `src/components/platform/PlatformAdminLayout.tsx`
- Database: `src/db/schema.ts`, `src/db/index.ts`, `src/db/connection.ts`, `src/db/seed.ts`
- Migrations: `drizzle/meta/_journal.json`, `drizzle/0021_smooth_moonstone.sql`; migration file names inventoried through `0021`
- Auth/security: `src/lib/authRoles.ts`, `src/lib/platformAuth.ts`, `src/lib/authPolicy.ts`, `src/lib/security.ts`, `src/lib/entitlements.ts`, `src/lib/subscriptionPolicy.ts`, `src/middleware/auth.ts`, `src/middleware/security.ts`, `src/middleware/subscription.ts`
- Routes: `src/server/routes/auth.ts`, `account.ts`, `adminAuth.ts`, `billing.ts`, `cron.ts`, `dashboard.ts`, `files.ts`, `invitations.ts`, `operations.ts`, `platform.ts`, `properties.ts`, `public.ts`, `tenantPortal.ts`, `tenants.ts`, `whatsappWebhook.ts`
- Services: `src/server/subscriptions.ts`, `src/server/billingEngine.ts`, `src/server/invitations.ts`, `src/server/notifications.ts`, `src/server/notificationOutboxWorker.ts`, `src/server/notificationProviders.ts`, `src/server/mailer.ts`, `src/server/whatsappCloudApi.ts`
- Core libraries: `src/lib/billing.ts`, `src/lib/storage.ts`
- UI page inventory: `src/pages/`, `src/pages/dashboard/`, `src/pages/tenant/` filenames inventoried; representative route/layout/platform page sources read.
- Tests: package `test:safe` command inventory and its executed output; individual tests were not all read line-by-line.

### Key evidence references

- `server.ts:1-210` — startup, security middleware, route mounting, health check, SPA/deployment serving.
- `src/App.tsx:1-195` — client routes and role route guards.
- `src/db/schema.ts:20-40,95-220,221-454,465-688,689-880,880-1125` — enums and table definitions.
- `src/lib/entitlements.ts:1-72`, `src/lib/subscriptionPolicy.ts:1-65`, `src/middleware/subscription.ts:1-76` — entitlement defaults/access checks.
- `src/server/routes/platform.ts:1-225`, `src/pages/PlatformAdminPage.tsx:1-250` — actual admin endpoints and UI scope.
- `src/server/routes/billing.ts:37,267,346,477,615,758` — rent billing endpoints and authorization.
- `src/server/routes/cron.ts:44-138`, `src/server/subscriptions.ts:1-18` — cron and trial expiry.
- `src/server/routes/auth.ts:155-267,686-874,875-1024`, `src/middleware/auth.ts:1-230` — auth/login and session controls.
- `src/server/notifications.ts`, `src/server/notificationOutboxWorker.ts`, `src/server/mailer.ts`, `src/server/whatsappCloudApi.ts`, `src/server/routes/whatsappWebhook.ts` — provider/outbox behavior.
- `drizzle/meta/_journal.json` — checked-in migration tags; `drizzle/0021_smooth_moonstone.sql` — latest migration contents.

## 14. Inspection limits and integrity statement

- Database access was intentionally not attempted. The organization/admin records, current schema, grants, data counts, and applied migration history are **BLOCKED**.
- No migration, seed, bootstrap, payment, cron, auth login, provider delivery, or state-changing API was invoked.
- No secrets, tokens, password hashes, personal records, or environment-variable values were read into this report.
- `npm run test:safe` was the only command executed that runs tests; it completed successfully and did not connect to the approved live local database or external providers.
- No application source/configuration files or database records were modified. This audit report is the only requested deliverable created by the audit.
- Uncommitted repository changes pre-existed the report; they were preserved.

## 15. Later M4 continuation update

This audit predates the latest implementation and its statements that no source/configuration files changed are historical. Reconciliation now has a platform-admin preview, severity/evidence, idempotent transactional actions and audit history. Capture/release require provider-backed outbox evidence; unknown outcomes stay unresolved; released reservations are terminal; matching capture-to-usage links can be repaired. Wallet transaction net totals are compared to stored balances. Tenant rent reminder inbox items are committed with their IN_APP outbox records, and owner/tenant inbox reads are recipient/org scoped.

This work remains offline-only. Migrations 0021–0025 are generated or present but unexecuted; an explicitly approved notification commerce PostgreSQL fixture was not found. The auth-test database is not implicitly approved. Event integration beyond tenant rent reminders and database-backed transaction/concurrency/isolation verification remain outstanding. M4 and M5 remain **IN PROGRESS — NOT COMMERCIALLY READY**. See `docs/NOTIFICATION_COMMERCE_POSTGRES_VERIFICATION.md` for approval and test requirements.
