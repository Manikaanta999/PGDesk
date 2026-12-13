# PGMantra Implementation Progress

Updated: 2026-12-01

## Current milestone

M3 — Platform administration. Organization directory/detail, demo CRM, business overview and platform-wide audit UI/API are implemented in code; database-dependent behavior is not verified because required migration state is unknown.

## Completed / verified in this session

- Preserved the pre-existing working tree; it contained many uncommitted/untracked files before this session.
- Read both supplied implementation briefs and `PGMANTRA_CURRENT_STATE_AUDIT.md`.
- Confirmed M1 pricing/coupon, M2 subscription/payment-sandbox, and M4 notification infrastructure already exist. Their full commercial acceptance criteria are not all verified.
- Added an authenticated, platform-admin-only organization directory API with bounded pagination, validated status/plan filters, escaped search across organization and owner fields, and aggregate property/bed/tenant counts. It excludes the platform organization and does not return tenant documents, payment evidence, password data, or raw audit metadata.
- Added an organization directory view with search, status/plan filters, owner contact information, subscription state, and operational counts.
- `npm run test:safe`: PASS, 474 tests, 474 passed, 0 failed (run before and after this batch).
- `npm run lint`: PASS (`tsc --noEmit`).
- `npm run build`: PASS. Vite emitted existing warnings about `__dirname` under the native config loader and a JavaScript chunk over 500 kB.
- Added dedicated safe HTTP tests for the organization directory. They use an injected loader, so no PostgreSQL database is contacted. Coverage includes unauthenticated/OWNER/MANAGER/TENANT rejection, platform-admin access, combined filters, bounded pagination, query validation, response shape, and sanitized loader errors.
- Added a safe HTTP check that the organization detail route rejects non-platform roles and malformed IDs before database access.
- Added `GET /api/platform/organizations/:organizationId`. It returns organization and owner account basics, aggregate operational counts, subscription/pricing summary, coupon assignments, invoice/payment status summaries, and notification usage aggregates. It excludes passwords, auth tokens, bank details, tenant documents, payment evidence, raw webhook bodies, private message bodies, and audit metadata.
- Added an organization detail view with loading, retry/error, empty states, back navigation, responsive stats, owner information, subscription/pricing, coupon assignment, invoice/payment status, and notification usage.
- Directory UI now has previous/next pagination.
- Targeted HTTP tests: PASS, 6 tests, 6 passed.
- Updated `npm run test:safe`: PASS, 480 tests, 480 passed, 0 failed.
- `npm run lint`: PASS (`tsc --noEmit`).
- `npm run build`: PASS; Vite retains the existing `__dirname` config-loader warning and >500 kB chunk warning.
- Added a public demo request form and `POST /api/public/demo-requests`. The handler validates reserved test-compatible contact inputs, rate limits by IP, ignores a filled honeypot with the same safe acknowledgement, hashes a submission fingerprint, and serializes recent duplicate checks with a PostgreSQL advisory transaction lock.
- Added platform-admin lead list/search/status filtering/pagination, activity history, status/internal-note/follow-up updates, and conversion to an organization with owner invitation. Conversion uses `createInvitationTx` so organization, subscription ledger row, invitation, audit entry, lead conversion and lead event are committed together. Email delivery occurs after commit through the existing adapter; local invitation URLs are only returned by existing non-production behavior.
- Added public demo request and platform lead workspace UI with validation feedback, lead statuses, notes, follow-up scheduling, conversion confirmation, invitation-link display, and activity history.
- Added fictional input validation tests: 3 tests pass.
- Safe suite: PASS, 483 tests, 483 passed, 0 failed.
- `npm run lint`: PASS (`tsc --noEmit`).
- `npm run build`: PASS with existing Vite config-loader and large-chunk warnings.
- Added platform business metrics API and dashboard for org/subscription/owner/property/bed/occupancy totals, 30-day net successful collections, outstanding invoices, current-period paid standard billing MRR, coupon assignment counts, demo lead conversion, and 30-day notification usage/cost. MRR uses invoice taxable amounts, rounds in integer paise, and explicitly excludes CUSTOM billing periods.
- Added searchable, organization-filterable cross-organization audit history with actor/org/action/time and read-time sensitive-metadata sanitization. Platform-organization records are retained in the global audit view.
- Added responsive admin navigation and dashboard/audit workspaces with loading, error, empty, pagination, and filter states.
- Added MRR calculation tests: 2 tests pass, including custom-period exclusion and negative-amount rejection.
- Final `npm run test:safe`: PASS, 485 tests, 485 passed, 0 failed.
- Final `npm run lint`: PASS (`tsc --noEmit`).
- Final `npm run build`: PASS; existing Vite `__dirname` config-loader and large-chunk warnings remain.

## In progress / not verified

- Directory HTTP behavior is tested with an injected loader; the production Drizzle query (including platform-organization exclusion, SQL search escaping, and aggregates) has not been executed against PostgreSQL.
- Organization detail HTTP behavior has authorization and malformed-ID coverage. Its live Drizzle queries and response mapping remain unverified against PostgreSQL; no database was contacted.
- Demo request, lead CRM, and conversion database operations have not been exercised against PostgreSQL or through end-to-end HTTP tests. Their schema is present in migration `0022_skinny_shadow_king.sql`, which remains unexecuted. Public submissions and lead screens therefore require that migration before runtime use.
- Platform metrics and platform-wide audit queries are typechecked and covered only by pure MRR arithmetic tests; SQL aggregation, records, audit coverage and calculated totals have not been executed against PostgreSQL.
- Invitation delivery depends on configured providers and is not verified; no message was sent during this session.
- Organization edit/suspend/reactivate actions, owner account management, pricing/coupon assignment UI, and subscription administration actions remain incomplete or unverified.
- M1 coupon concurrency/idempotency and complete admin integration require a focused verification pass.
- M2 lifecycle is substantially implemented and has offline tests, but runtime/database migration state is unknown; no real payment provider is integrated.
- M4 wallet/usage accounting and notification inbox integration remain unverified/incomplete.
- M5 cross-organization workflows and fake-hostel E2E readiness remain unverified; attendance scope is deferred pending product confirmation.

## Files modified in this batch

- `src/server/routes/platform.ts`
- `src/server/routes/platformOrganizationDirectory.ts`
- `src/server/routes/platformOrganizationDirectory.http.test.ts`
- `src/server/routes/platformOrganizationDetails.ts`
- `src/server/routes/platformDemoLeads.ts`
- `src/server/routes/platformBusiness.ts`
- `src/server/platformBusiness.test.ts`
- `src/server/routes/public.ts`
- `src/server/invitations.ts` (transaction-aware invitation creation)
- `src/lib/validation.ts`
- `src/server/platformDemoRequest.test.ts`
- `src/components/platform/PlatformDemoLeadsWorkspace.tsx`
- `src/components/public/DemoRequestForm.tsx`
- `src/components/platform/PlatformAdminLayout.tsx`
- `src/components/platform/PlatformBusinessWorkspace.tsx`
- `src/components/platform/pricing/pricingUi.render.test.tsx`
- `src/App.tsx`
- `src/pages/LandingPage.tsx`
- `src/pages/PlatformAdminPage.tsx`
- `package.json` (registers the new safe HTTP test)
- `PGMANTRA_IMPLEMENTATION_PROGRESS.md`

Many unrelated files were already modified/untracked before this batch; they were preserved.

## Migrations and external systems

- No migration was executed; no database connection was made.
- `0021_smooth_moonstone.sql` and `0022_skinny_shadow_king.sql` remain unexecuted. Applied migration state is unknown.
- No deployment, external messaging, real payment, commit, or push occurred.

## Latest implementation batch — organization administration

- Added `PATCH /api/platform/organizations/:organizationId` for validated name, contact email, phone and address changes. It locks the organization row, updates persisted values and writes a sanitized audit record in the same transaction. The platform organization is excluded.
- Added suspension/reactivation actions using the existing subscription lifecycle service, preserving its subscription ledger, transition validation and audit events. A reason is required.
- Added owner activation/deactivation scoped to an organization and OWNER role. Changes require a reason, increment `tokenVersion`, audit the operation, and revoke all active database sessions when deactivating.
- Added edit, suspend/reactivate, and activate/deactivate controls to the existing organization detail view.
- Validation: `npm run lint` PASS; `npm run test:safe` PASS (485/485); `npm run build` PASS with existing Vite config-loader and large chunk warnings. No DB was contacted.

## Latest implementation batch — owner invitation management

- Added a platform-wide owner invitation history endpoint and workspace with search by organization/owner, organization ID and status filters, pagination, creation/expiry dates, and accepted-account activation/last-login state. Token hashes and invitation tokens are never returned.
- Added pending invitation revocation with a required reason and audit metadata.
- Added safe replacement behavior in transactional invitation creation: owner invitations for the same organization/email are serialized, an existing usable invite is revoked and audited before a replacement is created, and an already-existing account prevents duplicate account invitation.
- Added a platform-admin replacement invitation action for pending, expired or revoked records, using the existing hashed token and email adapter path. No invitation was actually issued and no message was sent during this work.
- Added deterministic invitation status policy coverage. `npm run lint` PASS; `npm run test:safe` PASS (486/486); `npm run build` PASS with existing Vite warnings. No database was contacted.
- Files for this batch: `src/server/invitations.ts`, `src/server/platformInvitationPolicy.ts`, `src/server/routes/platformInvitations.ts`, `src/server/routes/platformInvitations.test.ts`, `src/server/routes/platform.ts`, `src/components/platform/PlatformInvitationsWorkspace.tsx`, `src/components/platform/PlatformAdminLayout.tsx`, `src/pages/PlatformAdminPage.tsx`, `src/App.tsx`, and `package.json`.

## Exact next task

Implement the M4 notification pricing and wallet service using the existing `notification_pricing_rules`, `notification_usage_ledger`, `owner_wallets`, and `wallet_transactions` schema. Add audited admin pricing versions and wallet adjustments, then connect outbox delivery to idempotent usage recording and owner billing visibility. Follow with owner/tenant inbox and event producer integration. Use safe test seams; do not execute migrations `0021_smooth_moonstone.sql` or `0022_skinny_shadow_king.sql`. M3/M4/M5 completion and runtime database behavior remain unverified.

## Latest implementation batch — notification pricing administration

- Added platform-admin pricing history and rule creation for global and organization-specific scopes, provider/channel/category, explicit provider cost and customer charge in integer paise, monthly and per-bed allowances, overage confirmation, and effective date.
- Added auditable activate/deactivate actions with a required reason. Pricing versions are retained; values are not edited in place. In-app rules are enforced as FREE with zero cost/charge. Provider/channel combinations and funding/charge consistency are validated server-side.
- Added the Notification Pricing section to platform administration and pure validation tests. `npm run lint` PASS; `npm run test:safe` PASS (489/489); `npm run build` PASS with existing Vite config-loader and large chunk warnings. No database was contacted.
- Files: `src/server/routes/platformNotificationPricing.ts`, `src/server/notificationPricingPolicy.ts`, `src/server/notificationPricingPolicy.test.ts`, `src/components/platform/PlatformNotificationPricingWorkspace.tsx`, plus platform route/navigation/page and `package.json`.

## Exact next task

Connect the outbox worker to a centralized effective-date pricing resolver and transactional usage/wallet accounting. Gate owner-funded delivery on configured pricing and sufficient balance; reserve/debit idempotently before dispatch and refund on confirmed failure. Snapshot selected rule and amounts in usage history (add a migration if required, but do not execute it). Add pricing resolution, retry, concurrent worker, wallet, insufficient-balance and reconciliation tests. Then add owner notification usage/wallet pages, tenant/owner inbox and transactional operational event producers. Current pricing administration is not yet wired into delivery and M4 remains incomplete. Migrations `0021_smooth_moonstone.sql` and `0022_skinny_shadow_king.sql` remain unauthorized for execution.

## M4 continuation — pricing, delivery reservations, wallet accounting and visibility

- Added `src/server/notificationCommercePolicy.ts` as the shared deterministic pricing resolver/policy. It filters active effective rules, prefers an organization rule over global fallback, rejects same-scope/effective-time ambiguity, enforces included monthly/per-bed quantities and overage confirmation, treats in-app as free, and fails closed when configuration or funds are missing.
- Connected the existing outbox worker to transactional preparation/finalization in `src/server/notificationCommerce.ts` and `src/server/notifications.ts`. Owner charges are reserved in integer paise before provider dispatch. Stable notification operation keys guard reservations, usage and captures. Retry preserves the existing snapshot. Confirmed failure releases a hold; unknown outcomes retain it; email acceptance captures under current adapter semantics; WhatsApp remains held until a confirmed delivery/read callback, and confirmed failure releases it. Late delivery after release attempts to re-reserve and preserves an unresolved state if funds are no longer available.
- Usage stores the pricing rule and configured provider/customer amounts as a historical snapshot. The configured provider cost is a pricing value, not a provider invoice or per-attempt measured cost. In-app and platform-funded events do not debit owner wallets. Monthly allowance consumption preserves owner funding while recording zero charge.
- Extended the existing wallet with reserved balance and created reservation records. Generated `drizzle/0023_notification_delivery_reservations.sql` and its Drizzle snapshot/journal metadata only; it was not executed. It must be reviewed/applied only through an authorized migration process, and deployment also depends on the existing schema/migration state (including unauthorized 0021 and 0022).
- Added owner-scoped `GET /api/account/notification-commerce` and a Message Wallet page with balances, low-balance notice, usage and transaction references. Added platform-admin wallet/usage/transaction/unresolved-reservation visibility and reasoned, audited wallet credit/debit adjustments. Owner endpoints are scoped to the authenticated organization; admin APIs remain behind platform-admin authorization.
- Added policy and worker regression coverage, including insufficient-balance dispatch gating and the pricing decision handoff. `npm run lint` PASS; `npm run test:safe` PASS (495/495); `npm run build` PASS with existing Vite config-loader and large-chunk warnings; `git diff --check` PASS (line-ending notices only). No PostgreSQL runtime verification, migration execution, real provider, message, payment or deployment was used.
- Remaining M4 work: reconciliation is currently a read-only discrepancy/unresolved view, not a full corrective reconciliation workflow; provider callback correlation with no stored provider reference remains unresolved; no provider-reported attempt costs are available; only the existing rent-reminder producer is connected to this billing path; operational-event coverage, inbox delivery guarantees and automated tests against transactional database repositories remain incomplete. No postpaid overdraft/grace is enabled because no existing authorized receivables policy was found.

Status remains **IN PROGRESS — NOT COMMERCIALLY READY**. The next milestone is to finish safe, idempotent reconciliation actions and database-backed concurrency/integration verification on an explicitly approved non-production fixture, then connect the remaining existing operational event producers/inboxes without creating duplicate engines.

## M4 continuation — audited reconciliation and tenant inbox reliability

- Replaced the single read-only missing-debit flag with an admin reconciliation preview/API that applies organization/date filters and classifies accepted-but-unaccounted events, missing capture relationships, duplicate/amount-mismatched captures, capture/release status mismatches, confirmed failures with held funds, stale reservations, unknown provider outcomes, and wallet balances that differ from transaction net totals. Preview includes references, status evidence and recommended action.
- Added transactional, reason-required correction actions behind platform-admin authorization: capture only from provider-accepted email or delivered/read WhatsApp evidence; release only from `FAILED`; link a matching, already-existing capture transaction to its deducted usage row; create compensating wallet entries for evidence-supported late delivery/failure corrections; and mark a case for investigation. Every action requires confirmation in the admin UI, an idempotency key and an immutable reconciliation action plus audit event containing references and before/after wallet/reservation values. The workspace refreshes the preview after a correction.
- Hardened reservation terminal states: a `RELEASED` reservation cannot be captured later. A late confirmed WhatsApp delivery after release is now a reconciliation discrepancy requiring a compensating operation, rather than silently reopening the original reservation. Duplicate callbacks remain authenticated by the existing Meta HMAC and sender-number checks, correlated by unique provider message reference, status-ranked and transactionally coupled to accounting.
- Added an in-app `IN_APP` outbox path for eligible rent reminders and persist the tenant inbox row in the same transaction as outbox insertion, independent of external channel consent or delivery success. Added recipient/org-scoped owner/manager and tenant inbox read endpoints, safe mark-as-read endpoints and inbox views. Current producers still only populate tenant rent-reminder inbox items; other domain event producers and owner notifications are not yet connected.
- Added action audit schema and inbox deduplication constraints in generated migrations `0024_notification_reconciliation_audit.sql` and `0025_notification_capture_link_reconciliation.sql`. They depend on the prior notification commerce schema. No migrations 0021–0025 were executed.
- PostgreSQL verification was not performed. Repository test setup has an isolated authentication fixture guard, but it is not approved for notification commerce. Added `docs/NOTIFICATION_COMMERCE_POSTGRES_VERIFICATION.md` with the explicit approval needed, safe preflight and required concurrency/callback/reconciliation/inbox scenarios. No database variable was read for connection, and no database was contacted.
- Verification: `npm run lint` PASS after the final TypeScript fixes; `npm run test:safe` PASS (503/503); `npm run build` PASS with existing Vite config-loader and large-chunk warnings; `git diff --check` PASS with line-ending notices. Targeted notification pricing/worker/reconciliation/webhook tests also pass. Database transaction behavior and production provider behavior remain unverified.

Overall M4 is **IN PROGRESS — NOT COMMERCIALLY READY**. Next milestone: obtain explicit approval for a fictional-data, disposable PostgreSQL fixture and separate approval to apply migrations 0021–0025 there; run transaction and concurrency scenarios; then integrate and verify the existing admission, invoice, payment, receipt, complaint, notice, move-out, subscription and onboarding event producers without duplicating workflows.

## PostgreSQL fixture authorization checkpoint

- The user explicitly approved the exact database `pgmantra_auth_test` as disposable/non-production and authorized migrations 0021–0025 after read-only preflight. No permission was granted for any other database or external service.
- The execution process does not currently have `PGDESK_AUTH_TEST_DATABASE_URL` configured. The database was not contacted and no migration was run.
- Added `scripts/preflight-notification-commerce-test.ts` and `npm run preflight:notification-test`. The preflight is read-only, checks the exact loopback fixture identity, migration history boundary, migration-created schema drift, duplicate in-app outbox/user pairs, incompatible outbox types and invalid upload encryption state. It refuses to migrate and does not use `DATABASE_URL`.
- Next action: configure `PGDESK_AUTH_TEST_DATABASE_URL` and the explicit local test-only TLS opt-ins in the process environment, then rerun the preflight. Migration execution remains pending that preflight and will use only the isolated auth-test migration wrapper if the history is exactly through 0020.
