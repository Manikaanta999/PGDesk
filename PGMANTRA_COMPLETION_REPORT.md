# PGMantra Engineering Delivery Report

**Updated:** 2026-12-01  
**Overall status:** **IN PROGRESS — NOT COMMERCIALLY READY**

## 1. Starting state

The repository already contained substantial uncommitted and untracked work across M1–M5. The implementation preserved that work and extended the existing React/Express/Drizzle application. The current-state audit records 453 offline-safe tests at its inspection point; the current safe suite now contains more tests and is reported below.

M1 pricing/coupon and M2 subscription/payment-sandbox code existed before this session. The audit and current offline tests support parts of those areas, but production database state and full commercial workflows remain unverified. No database was queried in this delivery.

## 2. Implemented in this delivery

- Authenticated platform organization directory API and UI with search, status/plan filters, pagination and aggregate counts.
- Organization detail API and responsive view with owner, operational, subscription/pricing, coupon assignment, subscription invoice/payment status and notification usage summaries.
- Public demo request form and API with validation, honeypot, IP rate limit, hashed duplicate fingerprint and serialized recent duplicate check.
- Platform-admin demo-lead list/search/filter/activity/update/follow-up workflow and lead-to-organization conversion with an owner invitation.
- Invitation creation was made transaction-aware so lead conversion, organization/subscription/invitation/audit records and lead activity can share the same database transaction.
- Explicit safe validation tests for demo request input and HTTP tests for organization directory authorization/validation/response behavior.
- Platform business metrics API/dashboard with 30-day collection/notification measures, outstanding invoices, and current-period paid standard billing MRR. CUSTOM periods are excluded from MRR rather than inferred.
- Searchable cross-organization platform audit API/workspace with read-time metadata sanitization and platform-org events retained.

## 3. Verification

- `npx tsx --test src/server/routes/platformOrganizationDirectory.http.test.ts`: **PASS**, 6/6.
- `npm run test:safe`: **PASS**, 485 tests, 485 passed, 0 failed.
- MRR arithmetic plus organization-directory HTTP targeted tests: **PASS**, 8/8.
- `npm run lint` (`tsc --noEmit`): **PASS**.
- `npm run build`: **PASS**. Existing Vite warnings remain for `__dirname` with native config loading and a minified chunk above 500 kB.
- PostgreSQL integration tests for directory/detail/demo-lead queries: **NOT RUN**. The approved test DB/schema was not configured/used. HTTP directory tests inject a loader and do not execute Drizzle queries.
- Visual browser QA: **NOT RUN**.

## 4. Migrations and external dependencies

- No migration was executed. No migration was authorized.
- `0021_smooth_moonstone.sql` and `0022_skinny_shadow_king.sql` remain unexecuted by this session; actual applied migration state is unknown.
- Demo lead tables used by the new public and admin workflows are defined in migration `0022_skinny_shadow_king.sql`. The workflow requires that schema before database runtime use.
- No real email, WhatsApp, SMS, payment, production database, or external service was contacted. Owner invitation delivery configuration is **NOT VERIFIED**.
- No deployment, commit, or push occurred.

## 5. Remaining work and blockers

- **M3:** Organization edit/suspend/reactivate, owner account/session management, pricing/coupon assignment UI integration, and database integration tests for directory/detail/CRM/metrics/audit.
- **M4:** Verify and complete notification usage charging, wallet atomicity/policies, inbox/read state, owner usage dashboards, and event producers using the existing outbox. Existing provider rates remain unconfigured/unverified.
- **M5:** Verify owner/tenant end-to-end workflows, server-side plan limits, cross-organization access, subscription integration and fake-hostel scenario. Attendance remains deferred until V1 scope is confirmed.
- **Schema blocker:** Applied migration state is unknown; the new demo request workflow cannot be runtime-verified before an approved test schema exists. Do not execute migrations without separate authorization.
- **Payment:** Sandbox architecture exists; live Razorpay integration is not present and must not be claimed.
- **Readiness:** API credentials, approved migration execution, external provider setup and deployment setup are still future authorized steps.

## 6. Delivery matrix

| Area | Before this delivery | After this delivery | Evidence | Remaining action |
|---|---|---|---|---|
| Organization directory | API/UI implemented, no dedicated HTTP test | HTTP behavior tested; SQL not verified | 6 safe HTTP tests; safe suite | Test Drizzle queries with approved fixture |
| Organization details | Missing from observed admin workflow | API/UI implemented; DB behavior not verified | Typecheck/build; auth and ID checks | Verify queries and response with approved DB |
| Demo acquisition | Schema only; no discovered routes/UI | Public request and admin CRM/conversion implemented in code | 3 input tests; build/typecheck; no DB HTTP test | Apply approved schema later; add safe HTTP/integration coverage |
| Business dashboard/audit | Missing from reviewed platform admin | Metrics and searchable redacted audit UI/API implemented | MRR arithmetic tests; build/typecheck; no DB query verification | Validate aggregation/audit data on approved test DB |
| M1 pricing/coupons | Existing implementation | Preserved | Existing safe test suite | Verify full lifecycle and admin integration |
| M2 subscription/billing | Existing lifecycle/billing implementation | Preserved | Existing safe tests | Runtime DB verification; live provider remains absent |
| M4 notifications/wallet | Existing infrastructure and partial billing code | Preserved | Existing worker/provider/policy tests | Verify usage ledger, wallet and inbox integration |
| M5 owner/tenant | Existing product workflows | Preserved | Existing offline tests | Cross-org and fake-hostel E2E verification |

## 7. Exact next task

Implement M4 notification pricing and wallet services on the existing schema, connect successful outbox deliveries to idempotent usage accounting, and expose owner usage/balance history. Then complete owner/tenant inbox and event producers. Database behavior remains unverified and migrations `0021_smooth_moonstone.sql` and `0022_skinny_shadow_king.sql` remain unauthorized.

## Latest continuation — platform organization operations

Implemented audited organization editing, lifecycle suspension/reactivation through the central subscription service, and owner activation/deactivation with token-version invalidation and session revocation. Controls are available from organization details. Validation passed: lint/typecheck, safe suite 485/485, and production build. Runtime database behavior is not verified. The pending invitation management interface and database integration checks remain unfinished. M4 usage/wallet/inbox and M5 end-to-end workflows remain incomplete. Overall status remains **IN PROGRESS — NOT COMMERCIALLY READY**.

## Latest continuation — owner invitation lifecycle

Implemented searchable platform-wide owner invitation history, status filters, activation visibility, reasoned revocation, and replacement invitations. Replacement creation now serializes by organization and retires existing usable invites with an audit entry; invitations continue to use hashed single-use tokens and expiry. No invitation/email was sent. Typecheck, safe suite (486/486), and build passed. These operations were not database-verified. Notification pricing, wallet accounting, delivery-to-usage integration, owner/tenant inbox, and end-to-end M5 verification remain outstanding. Overall status remains **IN PROGRESS — NOT COMMERCIALLY READY**.
## Latest continuation — notification pricing administration

Added the platform-admin notification pricing workspace and authenticated APIs for creating, reviewing and activating/deactivating global or organization-specific rules. Provider cost and owner charge are explicit paise values, with allowance, overage confirmation, category, effective date and audit reason. In-app rules are required to be free. Typecheck, safe suite (489/489), build and `git diff --check` passed. No DB or external provider was contacted.

This is only the configuration layer: outbox delivery does not yet resolve these rules, and no notification usage or wallet entries are created by delivery. Wallet adjustments, delivery reservations/refunds, reconciliation, owner/tenant inboxes and operational event integration remain outstanding. Overall status: **IN PROGRESS — NOT COMMERCIALLY READY**.

## M4 continuation — notification commerce execution

### Implemented workflows

- Added deterministic central pricing resolution for organization overrides and global fallback, effective dates, active state, provider/channel/category, monthly and per-bed allowance, overage confirmation, in-app free delivery, and fail-closed missing/ambiguous configuration.
- Wired the existing rent-reminder outbox worker to transactional pricing and reservation. Owner-funded messages require an active wallet and sufficient available paise before dispatch. The same logical notification reuses its reservation and pricing snapshot across retries.
- Added transactional reservation capture/release and usage ledger creation. Email is captured on provider acceptance according to the current adapter contract. WhatsApp stays reserved until a signed, correlated provider callback confirms DELIVERED/READ; confirmed FAILED releases the reservation. Unknown outcomes retain the hold. A delayed delivery after release attempts to reserve again; if balance is unavailable, it remains unresolved for manual reconciliation.
- Added owner billing API/page and platform-admin financial API/workspace, including available/reserved balances, ledger entries, provider cost/customer charge snapshots, references, wallet transactions, unresolved holds and a missing-debit discrepancy query. Admin wallet adjustments require a reason and create a wallet transaction plus an audit event in one transaction; credits are range-checked and debits cannot spend reserved balance.
- Added worker/policy regression coverage. A late WhatsApp delivery path now restores the original reservation snapshot into a previously waived provisional ledger row before capture.

### Financial decisions and limitations

- All money arithmetic uses integer paise. Provider cost and customer charge are kept separate. The provider cost shown is the configured rule amount; adapters do not report actual per-attempt provider invoice costs, so these are not represented as measured costs.
- Included monthly/per-bed notifications keep the `OWNER` funding source with zero charge and `FREE_QUOTA` status. Explicit platform-funded/free and in-app events do not debit the owner wallet.
- Insufficient balance blocks owner-funded dispatch. No postpaid grace/negative balance is enabled because the existing product schema does not provide an authorized receivable ledger/policy. Unknown provider outcomes are held; no automatic time-based release is implemented.
- Platform reconciliation presently reports unresolved reservations and deducted ledger entries lacking a matching debit. It does not yet perform corrective financial mutations, compare every accounting invariant, or offer a full operator resolution workflow. Corrections must be added as reasoned audited adjustments, not edits to historical rows.

### Files and schema

- Core: `src/server/notificationCommercePolicy.ts`, `src/server/notificationCommerce.ts`, `src/server/notificationOutboxWorker.ts`, `src/server/notifications.ts`, `src/server/whatsappWebhookDatabaseRepository.ts`.
- Owner/admin: `src/server/routes/account.ts`, `src/server/routes/platform.ts`, `src/server/routes/platformNotificationCommerce.ts`, `src/pages/dashboard/NotificationBillingPage.tsx`, `src/components/platform/PlatformNotificationCommerceWorkspace.tsx`, `src/components/layout/DashboardLayout.tsx`, `src/pages/PlatformAdminPage.tsx`, `src/App.tsx`.
- Tests/schema: `src/server/notificationCommercePolicy.test.ts`, `src/server/notificationOutboxWorker.test.ts`, `src/db/schema.ts`, `drizzle/0023_notification_delivery_reservations.sql` and generated metadata.
- Migration 0023 is generated only and has not been executed. Migrations 0021 and 0022 remain unauthorized and unexecuted. Runtime behavior of transaction locking, constraints and aggregate queries remains unverified against PostgreSQL.

### Verification and remaining scope

- `npm run lint` PASS.
- `npm run test:safe` PASS: 495 tests.
- `npm run build` PASS; existing Vite config-loader and large-chunk warnings remain.
- `git diff --check` PASS with line-ending notices only.
- No database, live provider, real email/WhatsApp/SMS, payment or deployment was used.
- Remaining: safe database-backed concurrency/integration verification after explicit schema authorization; full reconciliation workflow and discrepancy coverage; remaining tenant admission/rent/payment/receipt/complaint/notice/move-out/subscription event producers and inbox guarantees; tenant billing separation verification; provider attempt-cost reporting when adapter/provider data supports it; M5 end-to-end workflows.

**Overall status: IN PROGRESS — NOT COMMERCIALLY READY.** Exact next milestone: complete idempotent, audited reconciliation and validate wallet/outbox transactions against an approved non-production PostgreSQL fixture, then wire and verify the remaining operational event producers and owner/tenant inbox paths.

## M4 continuation — audited reconciliation and inbox continuity

### Delivered

- Added a platform-admin reconciliation preview with organization/date filters, severity, evidence references and proposed actions. It identifies accepted outbox events missing usage/reservations, stale or unknown holds, confirmed failures with unreleased holds, capture/release state mismatches, duplicate or incorrectly sized capture transactions, missing usage-to-capture links, delivered-after-release cases, and wallet balances that differ from the net immutable wallet transaction history. Reservation and usage uniqueness is also enforced in schema.
- Added reasoned, idempotent reconciliation actions in a single database transaction with separate immutable reconciliation history and audit events. The supported actions are evidence-confirmed capture, confirmed-failure release, repair of a missing usage foreign-key link to an existing matching capture, compensating credit/debit for a verified late delivery or failure case, and mark-for-investigation. Capture requires accepted email or delivered/read WhatsApp evidence. Release requires `FAILED`. Unknown outcomes cannot be captured/released. Wallet mismatches route through the existing audited wallet adjustment flow with the suggested difference prefilled and explicit confirmation.
- Changed `RELEASED` to a terminal reservation state. A later WhatsApp delivery callback no longer reopens the old hold; reconciliation shows the event and can apply a compensating debit only after delivery evidence, reason and admin confirmation.
- Verified the existing webhook path in code: Meta HMAC signature and configured sender number are checked, provider message IDs are unique and correlated to an organization, callback updates use status rank/timestamp compare-and-set, and the outbox update and wallet accounting run in one transaction. Duplicate/out-of-order callback policy tests pass.
- Added a free `IN_APP` outbox event for each eligible rent reminder with a linked tenant inbox row committed in the same transaction. External delivery failure cannot erase this record. Added tenant and owner/manager inbox APIs with recipient and organization scoping and mark-as-read, plus inbox screens. Only tenant rent reminders currently have an event producer; owner inbox and other domain-event producers remain unpopulated.

### Files and schema

- Reconciliation core/API/policy: `src/server/notificationReconciliationPolicy.ts`, `src/server/notificationReconciliationPolicy.test.ts`, `src/server/routes/platformNotificationReconciliation.ts`, `src/server/routes/platform.ts`, `src/server/notificationCommerce.ts`.
- Admin workspace: `src/components/platform/PlatformNotificationCommerceWorkspace.tsx`.
- Inbox producer/API/UI: `src/server/notifications.ts`, `src/server/routes/account.ts`, `src/server/routes/tenantPortal.ts`, `src/components/notifications/NotificationInbox.tsx`, `src/pages/dashboard/NotificationInboxPage.tsx`, `src/components/layout/DashboardLayout.tsx`, `src/pages/tenant/TenantPortalPage.tsx`, `src/App.tsx`.
- Schema/migrations/docs: `src/db/schema.ts`, generated `drizzle/0024_notification_reconciliation_audit.sql`, `drizzle/0025_notification_capture_link_reconciliation.sql`, Drizzle metadata/journal, `docs/NOTIFICATION_COMMERCE_POSTGRES_VERIFICATION.md`, progress report.

### Verification and remaining work

- `npm run lint` PASS; `npm run test:safe` PASS (503 tests); `npm run build` PASS with existing Vite config-loader and large-chunk warnings; `git diff --check` PASS with line-ending notices. Targeted pricing, worker, reconciliation policy and webhook tests pass offline.
- No database connection was made. The existing isolated authentication test DB is not approved for commerce use. Migrations 0021, 0022, 0023, 0024 and 0025 remain unexecuted; explicit approval must name a disposable fictional-data PostgreSQL fixture and separately authorize the migration set. Required runtime test scenarios and preflight checks are recorded in `docs/NOTIFICATION_COMMERCE_POSTGRES_VERIFICATION.md`.
- Still outstanding: PostgreSQL concurrency/rollback and organization-isolation verification; full balance-history discrepancy correction workflow testing; operational producers for tenant admission, invoices, payments, receipts, complaints, notices, move-out, subscription and owner onboarding; owner inbox producers; and complete M5 verification. No live provider, real message, payment or deployment was used.

**M4 remains IN PROGRESS — NOT COMMERCIALLY READY.** Exact next milestone: obtain fixture and migration approval, execute and verify the listed PostgreSQL scenarios on fictional test data, then wire the remaining existing domain-event producers to the durable inbox/outbox lifecycle.

## Database authorization checkpoint

The user explicitly approved `pgmantra_auth_test` and migrations 0021–0025 after read-only preflight. The current agent process has no `PGDESK_AUTH_TEST_DATABASE_URL`; therefore no database query, migration or fixture write was performed. Added the guarded read-only preflight command `npm run preflight:notification-test`, which rejects any target except the exact local fixture and verifies migration history/schema/data checks. Resume by configuring the dedicated process environment, run preflight, and only if history is exactly through 0020 and every check passes, apply the authorized pending migration range using `node scripts/migrate-auth-test.mjs`. PostgreSQL scenarios remain unverified.
