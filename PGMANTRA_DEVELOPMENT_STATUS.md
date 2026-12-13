# PGMantra Development Status

Updated: 2026-12-02

## P1 verification addendum — 2026-12-06

The read-only schema gate for the existing disposable cohort fixture is now complete. The two remaining acceptance gates require a separately approved clean fixture and external sandbox credentials.

- Added `npm run verify:cohort-test`, a standalone verifier for the exact cohort fixture. It requires the existing explicit disposable opt-in, checks `127.0.0.1:5432/pgmantra_cohort_test` as `pgmantra_test_user`, compares migration hashes/timestamps with the repository journal, and performs catalog verification in a read-only transaction without importing migration execution code.
- Live verifier result: **PASS** on `127.0.0.1:5432/pgmantra_cohort_test` as `pgmantra_test_user`; read-only transaction established and rolled back; **28** migration entries through `0027_early_sphinx` match repository hashes/timestamps; **170/170** expected public indexes match; tables, columns, constraints, foreign keys, enums, views, policies, sequences, and cohort immutability trigger match. The database was not modified.
- Subscription cohort integration: **2 passed, 0 failed, 2 skipped** on the existing fixture. The concurrency tests require the exact four-assignment immutable baseline, which this database no longer has. Existing cohort assignments were preserved.
- A new database was not created and no migrations were applied. The existing migration wrapper is pinned to `pgmantra_auth_test`; the exact new target and dedicated guarded full-migration procedure are presented for approval before any fixture creation or migration.
- Proposed isolated cohort-concurrency target: `127.0.0.1:5432/pgmantra_cohort_acceptance_test` as `pgmantra_test_user`. Create only if absent, owned by that role, from `template0`; then run all 28 repository migrations (`0000_baseline` through `0027_early_sphinx`) once with a new exact-target wrapper that requires an empty schema/history, validates journal hashes/order and connected identity, and independently verifies the post-migration snapshot. This proposal is not authorization; fixture creation and migration remain pending owner approval.
- In the interactive process, `PAYTM_STAGING_MID`, `PAYTM_STAGING_MERCHANT_KEY`, `PAYTM_STAGING_CALLBACK_URL`, `RESEND_API_KEY`, `EMAIL_WEBHOOK_SECRET`, and the WhatsApp Cloud sandbox variables were all **MISSING**. No external provider requests or messages were sent. Sandbox round-trips remain blocked pending sandbox-specific credentials and a callback/test-recipient setup.
- Verifier regression suite: **64 passed, 0 failed, 0 skipped**. `npm run lint` and TypeScript: **passed**. `npm run build`: **passed** with existing Vite native config-loader and chunk-size warnings.

**P1 status: NOT COMPLETE.** Remaining gates are cohort concurrency on a clean, separately authorized database and Paytm/messaging sandbox round-trips. No production, Neon, real payment, or customer message was accessed or sent.

## Current implementation addendum — Standard cohort and notification wallet

**Status: NOT COMPLETE / NOT DATABASE VERIFIED.** Code and an unapplied Drizzle migration are prepared for the confirmed Standard cohort, notification wallet recharge/refunds, and rent-reminder campaigns. No database was connected, no migration was applied, and no Paytm or messaging provider was contacted.

### Implemented in source

- New eligible `CUSTOMER` organizations receive their immutable cohort position in the existing trial-start transaction. The `STANDARD` counter is locked and incremented transactionally; position 1–100 stores a fixed fee of 5,000 paise and later positions store 10,000 paise. Demo, internal, test, unclassified and pilot-only organizations are excluded. An existing trial is not restarted to create an assignment. Pilot conversion is an explicit audited action and is rejected if that pilot already started a trial.
- Subscription quote and invoice creation resolve the assigned fee from the organization cohort record and snapshot the cohort/fee with the existing versioned bed price. Owner pricing fails closed where classification or assignment is missing. Existing organizations are not classified or assigned by inference; migration default leaves them `UNCLASSIFIED`.
- Notification wallet recharge uses a separate recharge-order table and existing `owner_wallets` / `wallet_transactions`. Stable merchant/provider references are persisted before provider initiation. Verified callbacks or server-side status reconciliation credit once with a ledger link. Unknown initiation/payment outcomes remain unresolved. Platform-admin refund requests reserve wallet funds first; confirmed success debits once, confirmed failure releases the reservation, and uncertain outcomes stay reserved. Refund reconciliation uses the recharge's recorded provider and does not rewrite the order after a potentially concurrent settlement.
- Rent-reminder campaigns preview organization-scoped eligible recipients and configured prices, snapshot/hash the quote, and require owner confirmation. Confirmation locks the campaign and wallet, revalidates eligibility/consent/pricing/usage, reserves owner-funded charges and queues existing outbox items with stable idempotency keys. Existing notification outcome settlement updates campaign recipient/aggregate state. Owners can view campaign estimates, captured/released totals, status and current available wallet balance.
- Owner organization invitation onboarding marks the organization `CUSTOMER`; demo lead conversion marks it `DEMO`. Invitation organization creation supports a supplied idempotency key to prevent duplicate organization rows on retries.

### Prepared migration

`drizzle/0027_early_sphinx.sql` adds explicit organization classification and onboarding idempotency, the cohort counter and immutable assignment table, recharge-order records, campaign and recipient snapshots, ownership-safe composite foreign keys, unique idempotency/provider/ledger indexes, checks, and the cohort immutability trigger. The journal and `0027_snapshot.json` include this migration. Migration 0027 is **unapplied and requires separate explicit authorization**. Existing organizations remain `UNCLASSIFIED`; no historical cohort backfill is performed.

### Verification for this implementation batch

- Focused offline suite: **37 passed, 0 failed, 0 skipped** (cohort policy, subscription lifecycle/billing, invitations, demo request, recharge policy, notification commerce policy).
- `npm run test:safe`: **524 passed, 0 failed, 0 skipped**.
- `npm run lint` (`tsc --noEmit`): **passed**.
- `npm run build`: **passed**. Existing Vite native config-loader and large-chunk warnings remain.
- No database-backed campaign/recharge/concurrent-cohort integration test was run. Database constraints, trigger behavior and transaction semantics remain **NOT VERIFIED against PostgreSQL**. Paytm remains staging-only and has not been round-tripped; no notifications were sent.

### Remaining P1 blockers

- Review the unapplied 0027 migration and authorize its execution separately before using these features against a database.
- Add/run approved-fixture PostgreSQL integration coverage for concurrent cohort assignment, duplicate onboarding/trial activation, atomic recharge credit/refund, campaign reservation/settlement and organization isolation.
- Exercise Paytm sandbox recharge, callback/reconciliation and refund recovery using approved sandbox credentials; never treat browser redirects as confirmation.
- Confirm provider-backed campaign delivery and failure/unknown reconciliation in a non-production messaging sandbox. Ensure local/test modes continue to suppress external sends.
- Validate operational reconciliation and owner-visible refund/campaign state against real database outcomes before marking P1 complete.

## P1 subscription and notification commerce

**Status: NOT COMPLETE.** The subscription experience is Standard-only, uses server-owned versioned pricing, creates an automatic 30-day trial on eligible owner activation, preserves core hostel operations during unpaid status, and enforces subscription/grace access for chargeable external notification delivery. The owner UI displays subscription/trial information and wallet usage. Notification reminder estimates are read-only and use current configured prices and allowances. Existing outbox delivery performs per-message reservation and outcome settlement.

### Customer cohort migration proposal

**Confirmed trigger:** a legitimate customer organization occupies its cohort position in the same transaction that starts its 30-day trial. The approved terms are ₹50 platform fee for positions 1–100, ₹100 from position 101 onward, and ₹1 per occupied bed. The assigned platform fee is permanent. This confirmation is recorded; do not ask the owner to restate it.

The existing renewal template now carries the unconfirmed existing-customer value ₹50 + ₹1/occupied bed. The rules engine has an optional `eligibleOrganizationOrdinal`, but checkout does not provide an ordinal, and `organizations` has no immutable cohort or explicit classification. The invoice quote path currently fails closed for unconfirmed pricing.

Proposed migration objects (proposal only; no migration file created):

1. Add `organizations.commercial_classification TEXT NOT NULL DEFAULT 'UNCLASSIFIED'`, with check values `CUSTOMER`, `DEMO`, `INTERNAL`, `TEST`, `UNCLASSIFIED`. The default deliberately leaves every existing organization unclassified. Add nullable `organizations.onboarding_idempotency_key TEXT` with a unique partial index for non-null keys so a retry of trusted customer onboarding returns the same organization.
2. Add singleton `standard_customer_cohort_counters(cohort_key TEXT PRIMARY KEY, last_position INTEGER NOT NULL, updated_at TIMESTAMPTZ NOT NULL)`. Constrain `cohort_key = 'STANDARD'` and `last_position >= 0`. Migration seed row is `STANDARD, 0`.
3. Add immutable `organization_standard_cohorts(organization_id INTEGER PRIMARY KEY REFERENCES organizations(id), cohort_position INTEGER NOT NULL UNIQUE, assigned_platform_fee_paise BIGINT NOT NULL, assigned_at TIMESTAMPTZ NOT NULL, assignment_event TEXT NOT NULL, pricing_policy_version TEXT NOT NULL)`. Constrain position > 0, fee to exactly 5000 or 10000, and event to `OWNER_ACCOUNT_ACTIVATED` (trial start). Include a unique assignment idempotency key if assignment records rather than organization key are used. Add an index on `assigned_at` for support lookup. The cohort row is append-only; a database trigger rejects UPDATE/DELETE so grandfathering cannot be silently changed.

Trusted classification writes: the normal platform organization invitation endpoint explicitly creates `CUSTOMER`; demo-lead conversion explicitly creates `DEMO`; platform service organization creates `INTERNAL`; seed/demo data is explicitly `DEMO`; test fixtures explicitly create `TEST`. `UNCLASSIFIED` is not eligible for cohort allocation or paid invoice creation. Any other organization creation path must provide an explicit classification; omission remains unclassified and fails closed.

At trial activation, the existing organization row lock in `activateOwnerTrialIfEligibleTx` is held inside the existing transaction. After confirming `commercial_classification = CUSTOMER` and that this transaction is starting the trial, check for an existing cohort row; if absent, lock the `STANDARD` counter row `FOR UPDATE`, increment it, derive 5000 paise for positions 1–100 or 10000 thereafter, insert the cohort row, start the trial, and write the audit/subscription event before commit. The organization lock plus primary/unique constraints makes retries idempotent; the counter row serializes concurrent starts, and the whole operation rolls back together. Do not allocate for demo, internal, test, unclassified, pilot-only, or already-started trials.

Checkout reads the immutable cohort fee server-side and continues to resolve the occupied-bed charge from the active versioned pricing rule. It must not select the platform fee using `isFirstSubscription` or accept a browser-supplied amount/count. Every issued invoice snapshots the cohort position, assigned fixed fee, bed count/rate, rule ID/revision, and pricing effective date in existing `subscription_invoices.pricing_snapshot_json`; historical invoices remain unchanged. The existing per-bed draft price remains unconfirmed until an admin publishes the matching versioned rule.

Historical plan: migration marks all preexisting organizations `UNCLASSIFIED`, creates no cohort rows for them, and leaves invoice snapshots untouched. A reviewed classification change must be audited. Historical organizations whose trial began before this feature have no trustworthy cohort position in the current schema; do not infer it from IDs, names, email, slug, or timestamps. They remain blocked from confirmed subscription invoicing until a separately approved, audited legacy mapping supplies classification, position, and assigned platform fee. The legacy mapping policy is a remaining owner decision; it is not part of automatic migration backfill.

### Notification-wallet recharge migration proposal

Existing `owner_wallets` and `wallet_transactions` already support integer-paise balances, reservation, credit, debit, and refund transaction types. `subscription_payment_attempts` is invoice-bound and is not reused. Tenant rent invoices/payments stay separate.

Add one `notification_wallet_recharge_orders` table:

- Identity/ownership: `id BIGSERIAL PRIMARY KEY`, `organization_id INTEGER NOT NULL REFERENCES organizations(id)`, `wallet_id INTEGER NOT NULL REFERENCES owner_wallets(id)`, `initiated_by_user_id INTEGER REFERENCES users(id)`, and unique global `merchant_order_id TEXT NOT NULL`.
- Provider identity: `provider TEXT NOT NULL`, nullable `provider_order_id TEXT`, nullable `provider_payment_id TEXT`, nullable `provider_refund_id TEXT`.
- Financial snapshot: `amount_paise BIGINT NOT NULL`, `currency TEXT NOT NULL DEFAULT 'INR'`, `refund_amount_paise BIGINT NOT NULL DEFAULT 0`.
- State/idempotency: `status TEXT NOT NULL` with allowed values `CREATED`, `INITIATION_UNKNOWN`, `PENDING`, `CONFIRMED`, `FAILED`, `EXPIRED`, `REFUND_PENDING`, `REFUND_UNKNOWN`, `REFUNDED`; `idempotency_key TEXT NOT NULL`; `next_reconcile_at TIMESTAMPTZ`; safe `last_error_code TEXT`.
- Immutable ledger links: nullable unique `wallet_transaction_id INTEGER REFERENCES wallet_transactions(id)` for the single recharge credit, and nullable unique `refund_wallet_transaction_id INTEGER REFERENCES wallet_transactions(id)` for a confirmed refund debit.
- Lifecycle: `created_at`, `updated_at`, `confirmed_at`, `expired_at`, `refunded_at` as timestamps.

Constraints/indexes: unique `(organization_id, idempotency_key)`; unique `merchant_order_id`; partial unique `(provider, provider_order_id)` and `(provider, provider_payment_id)` when non-null; unique non-null credit/refund wallet transaction links; checks `amount_paise > 0`, `0 <= refund_amount_paise <= amount_paise`, `currency = 'INR'` until another currency is explicitly supported, and valid status/provider values; indexes `(organization_id, created_at DESC)` and `(status, next_reconcile_at)` for owner history and reconciliation. The transaction links plus the existing per-organization wallet transaction idempotency key prevent duplicate ledger entries. In service code, verify the referenced wallet and transaction belong to the same organization; if composite database enforcement is required, add unique composite keys on `(owner_wallets.id, organization_id)` and `(wallet_transactions.id, organization_id, wallet_id)` and corresponding composite FKs.

Creation commits a stable merchant order and idempotency identity before provider I/O. A timeout stays `INITIATION_UNKNOWN`; retry/reconciliation uses the original merchant order, never a replacement. Only a signature-verified callback or verified server status response matching provider order, merchant order, amount, and currency may confirm. Route the callback by merchant-order namespace before recording the shared `payment_webhook_events` provider/event ID; do not let the subscription handler mark a recharge event ignored first. In one transaction: lock recharge row, lock the organization wallet, insert the stable-key credit transaction, increment `balance_paise`, set `wallet_transaction_id`, and mark `CONFIRMED`. Unique provider references/event IDs and transaction idempotency make repeated/concurrent events no-ops after the first credit. Browser redirects only read order state.

For refunds, require sufficient available wallet balance and reserve the full requested debit before provider I/O. On verified refund success, atomically decrease balance and reservation, write one `REFUND` debit transaction, link it, and set `REFUNDED`. Confirmed failure releases the reservation; timeout/unknown retains it until reconciliation. No provider refund is initiated by a browser. This needs a recharge-specific adapter operation or discriminated order purpose; do not pass a recharge as a subscription invoice.

Backfill: create no recharge rows and do not adjust existing balances. Existing wallet balances and transactions remain byte-for-byte unchanged. Reconcile current wallet ledger integrity before enabling credits. No schema or migration file has been created; approval is required before implementation.

### Notification campaign implementation proposal

Existing reusable components: `enqueueRentReminders` selects due invoices from active logbook properties, active tenants, and approved payments; `notificationOutbox` supplies stable per-org idempotency; the worker revalidates organization/property/invoice/tenant identity, consent and contact; `notificationPricingRules` resolves provider/channel/category prices; `notificationDeliveryReservations` reserves per message; usage and wallet ledgers capture/release; provider outcomes keep unknown reservations for reconciliation. Current scope is rent reminders only. The current quantity estimate is not recipient preview or dispatch authorization.

For the first supported campaign type (`RENT_REMINDER` only), add:

1. `notification_campaigns`: `id`, `organization_id`, `created_by_user_id`, `message_category`, `channel`, `status`, `idempotency_key`, `recipient_snapshot_hash`, `quote_expires_at`, `pricing_snapshot_json`, `recipient_count`, `included_count`, `customer_charge_paise`, `provider_cost_paise`, `captured_charge_paise`, `released_charge_paise`, `confirmed_by_user_id`, `confirmed_at`, `created_at`, `updated_at`. Constrain category to currently supported campaign types, channel to EMAIL/WHATSAPP, amounts/counts nonnegative, and states to `PREVIEWED`, `CONFIRMED`, `DISPATCHING`, `COMPLETED`, `PARTIAL`, `CANCELLED`, `EXPIRED`. Unique `(organization_id, idempotency_key)`; indexes `(organization_id, created_at DESC)` and `(status, updated_at)`.
2. `notification_campaign_recipients`: `id`, `campaign_id REFERENCES notification_campaigns`, `tenant_id`, `invoice_id`, `channel`, `pricing_rule_id REFERENCES notification_pricing_rules`, `funding_source`, `provider_cost_paise`, `customer_charge_paise`, `idempotency_key`, `outbox_id NULL REFERENCES notification_outbox`, `status`, `created_at`, `updated_at`. Unique `(campaign_id, tenant_id, invoice_id, channel)`, unique `idempotency_key`, and unique non-null `outbox_id`; indexes `(campaign_id, status)` and `(tenant_id, invoice_id)`. Check nonnegative prices and allowed funding/channel/status values. Do not persist email/phone; worker resolves current contact after confirming consent. `outbox_id` links each recipient to existing delivery/reservation/usage records without adding campaign fields to tenant rent records.

Preview queries must be organization-scoped and mirror the worker eligibility: active/logbook-enabled property, normal due invoice, active tenant, channel consent/contact, valid invoice balance after approved payments, and no already queued equivalent reminder. Show the owner each recipient's tenant name, invoice number, due balance, and channel, but do not reveal external contact details in this screen. Resolve a confirmed active rule and compute per-recipient provider cost, charge, included allowance, and aggregate required reservation. Persist the exact recipient/invoice/channel set and pricing rule revision/paise snapshot, hash it, and expire the quote quickly. Missing/ambiguous/unconfirmed rates block the campaign.

Owner confirmation supplies campaign ID, snapshot hash, and stable idempotency key. In one transaction lock campaign then wallet, revalidate that the complete recipient set/consent/rule snapshot is unchanged, verify available funds, increment reserved balance, create per-recipient outbox items and `notification_delivery_reservations`, write idempotent reservation wallet transactions, and move campaign to `CONFIRMED`. Until this commits, there are no dispatchable outbox rows. The worker checks campaign confirmation through recipient linkage before dispatch. Retries reuse outbox idempotency keys and existing UNKNOWN quarantine.

Settlement reuses `finalizeNotificationOutcomeTx`: provider-accepted email capture and delivered WhatsApp capture follow existing provider billing policy; confirmed non-billable failure releases the recipient reservation; unknown retains it. Update recipient/campaign aggregates in the same outcome transaction. Final UI reports recipient outcomes, captured provider/customer costs, released holds, and wallet balance. No campaign table, code, or message send has been created.

## Verification

Focused offline suite run for this update:

- `npm exec tsx -- --test src/server/pricing/rulesEngine.test.ts src/server/subscriptionBilling.test.ts src/server/subscriptions.test.ts src/server/notificationCommercePolicy.test.ts src/server/notificationOutboxWorker.test.ts src/server/notificationPricingPolicy.test.ts src/server/notificationReconciliationPolicy.test.ts src/server/routes/subscriptionBilling.authorization.test.ts src/server/routes/m1SubscriptionGaps.http.test.ts`
- Result: **64 passed, 0 failed, 0 skipped**.

This suite uses deterministic fakes and route-level tests. It does not verify Paytm staging, live payment callbacks, real message delivery, campaign dispatch, or a database-backed recharge workflow. No tests were run for this documentation-only proposal update.

- `npm run lint` (`tsc --noEmit`): passed.
- `npm run build`: passed. Vite emitted its existing native config-loader and large-chunk warnings.

### P1 code-readiness addendum — migration 0027

**Status: CODE READY WITH BLOCKERS for manual local migration and database-backed acceptance.** No database connection, migration, or external provider request was made for this code-readiness pass.

Migration `0027_early_sphinx.sql` now creates the composite unique indexes on `owner_wallets` and `wallet_transactions` before adding foreign keys that reference those composite keys. The foreign keys and uniqueness constraints remain present. Organization classification still defaults to `UNCLASSIFIED`; this change does not backfill cohort membership or rewrite invoices.

The auth-test migration wrapper now recognizes the exact repository journal through 0027 and permits only these starting histories: the clean 21-row prefix through 0020, 26 rows through 0025, or 27 rows through 0026. It validates all existing hashes and timestamps, rejects partial or complete histories, and selects only the remaining approved suffix. The package `db:migrate` entry routes to this hard-pinned wrapper. Preflights and the standalone verifier recognize the 28-row 0027 schema boundary. The standalone verifier now also enforces the cohort immutability trigger it already queried; an offline regression test covers missing, disabled, and weakened triggers.

P1 implementation review found existing code for transactional cohort allocation/trial activation, separate notification recharge orders and wallet ledger credit/refund handling, campaign preview/confirmation, and outbox delivery settlement. Offline tests cover cohort policy and trial allocation, recharge policy, campaign estimates, outbox wallet reservation/settlement, Paytm reconciliation, and wrapper/verifier boundaries. The transactional recharge and campaign services still need approved database-backed acceptance for concurrent requests, callback replay, refund settlement, campaign revalidation, and recipient outcome aggregation; these checks are not established by policy tests alone.

Code-only verification on this pass:

- Focused migration, verifier, DDL preflight, cohort, recharge, campaign policy, subscription and notification tests: **107 passed, 0 failed, 0 skipped**.
- `npm run test:safe`: **524 passed, 0 failed, 0 skipped**.
- `npm run lint`: passed (`tsc --noEmit`).
- `npm run build`: passed. Vite reported the existing native config-loader and large-chunk warnings.
- `git diff --check`: **failed** on existing trailing whitespace in `src/server/routes/operations.ts` (lines 704, 987) and `src/server/routes/tenants.ts` (line 966). Those files were already dirty and were not changed to avoid touching unrelated user work.

Before P1 can be marked complete, manually apply 0027 only to the approved disposable local fixture using the guarded auth-test wrapper, run both preflights and the read-only verifier, then run database-backed cohort/recharge/campaign workflow tests. Complete applicable Paytm and notification-provider sandbox checks. This addendum does not authorize or perform those steps.

## P1 production-readiness audit update — 2026-12-02

**Status: BLOCKED; P1 is not complete.** This audit corrected confirmed code defects but could not perform the required isolated PostgreSQL verification or reach the migration approval gate.

### Cohort and pilot-conversion corrections

- The cohort allocator now takes an explicit supported assignment event. Normal trial activation records `OWNER_ACCOUNT_ACTIVATED`; pilot conversion records `PILOT_CONVERTED_TO_CUSTOMER`.
- Commercial trial start rejects ineligible classifications and any organization with a previous trial start. The helper no longer accepts a caller-provided cohort assignment that could bypass allocation.
- `PILOT` is now an allowed classification in the Drizzle schema, pending migration 0027 SQL, and 0027 snapshot. Existing organizations still receive only the `UNCLASSIFIED` default; no historical classification or cohort data is inferred or backfilled.
- Platform onboarding now creates pilot-entitled organizations as `PILOT` and normal customer organizations as `CUSTOMER`. Demo seed data is explicitly `DEMO`.
- Pilot conversion now requires a platform admin, the explicit conversion flag, `PILOT` classification and subscription status, active pilot entitlement, no prior trial, and a reason. It runs transactionally, starts a 30-day trial, changes classification to `CUSTOMER`, assigns the conversion event, and records both subscription-override and organization-conversion audits. Added an admin-protected route at `/api/platform/organizations/:organizationId/convert-pilot-to-customer`.
- `0027_early_sphinx.sql` now permits exactly the two supported cohort assignment events. Its existing composite unique indexes still precede the foreign keys that reference them. Migration 0027 remains unapplied by this workflow.

### Added regression coverage

The subscription in-memory repository now snapshots/restores its state on transaction failure and records assignment events. Added tests for all non-customer classifications, prior-trial rejection, rollback after cohort allocation, valid and repeated pilot conversion, event/audit metadata, admin/reason/eligibility rejection, and trial start without the explicit conversion flag. Added route tests for conversion request forwarding and rejected role/reason inputs. Migration tests assert the 0027 classification/event constraints alongside composite-key ordering.

These unit tests model rollback but **do not prove PostgreSQL row locking, sequence behavior, concurrency, or trigger enforcement**. No dedicated disposable cohort database was configured. Recharge and campaign service logic exists, but this repository has policy/worker tests rather than database-backed end-to-end tests for recharge callback/refund idempotency and campaign reservation/settlement.

### Evidence and blockers

- Focused offline P1, migration, verifier, preflight-helper, onboarding, subscription and notification suite: **143 passed, 0 failed, 0 skipped**.
- `npm run test:safe`: **529 passed, 0 failed, 0 skipped**.
- `npm run lint` (`tsc --noEmit`): passed.
- `npm run build`: passed with the existing Vite config-loader and bundle-size warnings.
- Required process settings were checked without values: all six were missing (`PGDESK_AUTH_TEST_DATABASE_URL`, `PGDESK_AUTH_TEST_MODE`, `VITE_PGDESK_AUTH_TEST_MODE`, `PGDESK_AUTH_TEST_CONNECTION_MODE`, `PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL`, `NODE_ENV`). Therefore database integration tests, `npm run preflight:auth-test`, and `npm run preflight:notification-test` were **not run**. No connected database identity or current migration history was observed.
- Current repository migration journal contains 28 entries. The reviewed final entry is `0027_early_sphinx`, timestamp `1796204844935`, current SQL SHA-256 `eb6c106ae847e0a8ba0fc447265220b52eebdcfe0cf897266a9672776b5f131e`. The wrapper recalculates the hash from the SQL file when run; no database hash comparison was possible.
- `git diff --check` remains nonzero because of pre-existing trailing whitespace in already-dirty `src/server/routes/operations.ts` (lines 704 and 987) and `src/server/routes/tenants.ts` (line 966). Those unrelated files were not edited.

Next, configure the dedicated local test settings in the intended PowerShell process, rerun the guarded preflights and database-backed tests, then review the exact database identity/history and present the migration approval report. Do not apply 0027 until the owner explicitly approves after that report. After approval, use only the guarded auth-test wrapper, then run the read-only verifier and provider sandbox checks. Until these steps pass, P1 remains **BLOCKED**.

## Razorpay Test Mode implementation update — 2026-12-06

**Status: CODE IMPLEMENTED; OFFLINE TESTS/LINT/BUILD PASSED; RAZORPAY TEST MODE NOT VERIFIED; PRODUCTION NOT READY.** New subscription checkouts and notification wallet recharge routes now select Razorpay. Historical Paytm records, webhook endpoint, and provider-specific reconciliation/refund behavior are retained. No Razorpay API request, payment, refund, database connection, or migration execution was performed.

### Implemented code

- Replaced the Razorpay unconfigured stub with a server-side REST adapter using injected `fetch`, Basic authentication, bounded timeouts, sanitized errors, strict Test/Live key-prefix checks, order amount/currency checks, webhook HMAC verification on raw bytes, checkout signature verification, status reconciliation, and refund/status APIs.
- Razorpay order creation uses a stable server-generated receipt (under the documented 40-character limit). If order creation is ambiguous, the same receipt is queried through Razorpay's documented orders list filter; an absent or ambiguous match remains `UNKNOWN`, and the service keeps the original attempt blocking a replacement. On a matching order, its actual Razorpay order ID is persisted only after receipt/amount/currency verification.
- Subscription checkout callbacks verify `razorpay_order_id|razorpay_payment_id` on the server, then perform a separate provider status read before accounting or activation. Raw webhooks use the existing `/api/webhooks/subscription-payments/razorpay` endpoint and provider/event deduplication. Subscription invoice snapshots/pricing and tenant rent accounting were not changed.
- Notification recharge uses the same stable receipt and settlement lifecycle. Refund calls use Razorpay's refund idempotency header and stable receipt; ambiguous outcomes retain reservations, with status and verified-webhook settlement paths. The Drizzle model accepts RAZORPAY, but the applied 0027 database constraint does not.
- Test Mode is the default. Missing/inconsistent credentials disable provider operations. Live mode additionally requires `RAZORPAY_MODE=live`, a live-prefixed Key ID, and `RAZORPAY_LIVE_MODE_APPROVED=true`; only the public Key ID reaches checkout. Fee bearer defaults to `MERCHANT_BEARER`, and PGMantra adds no surcharge.
- Added a masked-input PowerShell helper at `scripts/configure-razorpay-test-secrets.ps1`. Dot-source it in the same backend PowerShell session; it sets process-local values and prints only SET state.
- Updated subscription and notification billing checkout buttons to Razorpay Checkout. Browser callbacks only request server verification/reconciliation; they do not credit wallets or activate subscriptions directly.

### Offline verification

- `npx tsx --test src/server/subscriptionBilling.test.ts src/server/razorpayMigration.test.ts`: **24 passed, 0 failed, 0 skipped**. Added a service-level lost-order-response test that uses the real Razorpay adapter with a deterministic fake HTTP transport, recovers the exact persisted receipt, confirms captured payment through provider status, and proves replay does not pay/activate twice. Added pending/processed/mismatch refund-status coverage. The in-memory billing repository now models persisted provider-order-ID updates.
- `npm run test:safe`: **540 passed, 0 failed, 0 skipped**.
- `npm run lint` (`tsc --noEmit`): **passed**.
- `npm run build`: **passed**. Existing warnings remain for Vite's `__dirname` use with native config loading and a client chunk above 500 kB.
- No PostgreSQL integration, Razorpay API, webhook delivery, or payment/refund was exercised. The tests above use fake provider responses only.

### Database prerequisite

Migration `drizzle/0028_razorpay_notification_wallet_provider.sql` only expands the existing `notification_wallet_recharge_provider_check` to include RAZORPAY while retaining PAYTM and SANDBOX. It is prepared but intentionally **not added to the migration journal and not applied**. Separate approval is required to register it with the guarded migration/verifier workflow and later apply it to the approved disposable local fixture. Until then, new Razorpay wallet recharge inserts will fail closed at PostgreSQL; wallet recharge is not operational.

### Credentials and webhook setup

When ready, obtain a Razorpay Test Key ID, Test Key Secret, and Test webhook secret from Razorpay Dashboard Test Mode. Configure them only through the masked PowerShell helper or another secure process environment. The webhook is `POST /api/webhooks/subscription-payments/razorpay`; configure `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`, and `refund.failed` on a reachable test/staging host. Details are in `docs/RAZORPAY_TEST_MODE.md`.

### Fee, provider deprecation, and acceptance gates

- Razorpay account-level customer-borne convenience fee: **not approved/activated or sandbox-verified**. Merchant-borne is the only default. Customer bearer fails closed unless explicit approval, account activation, and application checkout acceptance gates are present; no fee percentage is invented.
- Paytm remains for historical attempts, refunds, callbacks, and wallet rows. New checkout/recharge routes choose Razorpay; full Paytm code/data removal remains a separate post-acceptance task.
- No Test Mode credentials were collected, and no actual Razorpay request was sent. Offline tests do not constitute provider acceptance. Remaining gates: register migration 0028 in the guarded migration journal/verifier workflow only after separate review/approval; apply it only after separate explicit authorization to the disposable local fixture; verify schema/preflight; run Razorpay Test Mode subscription/recharge/callback/reconciliation/refund round trips; verify convenience-fee activation if customer bearer is pursued. Production/live enablement and deployment remain unapproved.

## Razorpay approved corrections — 2026-12-06

Implemented the four approved checkout corrections. Razorpay order creation now rejects amounts below 100 paise both in the adapter and before a wallet recharge is persisted; non-Razorpay recharge amount behavior is unchanged. The owner-scoped wallet confirmation endpoint verifies the submitted order ID against the stored recharge and verifies the Checkout HMAC using that stored order ID, then invokes the existing independent Razorpay status reconciliation before any wallet credit. Subscription and wallet Checkout now show explicit payment-failure and dismissal feedback without rendering provider-supplied error details. Razorpay HTTP 401/403 responses are classified as a sanitized credential rejection and a confirmed order non-creation; transport errors, throttling, server errors, and other unresolved outcomes remain unknown. Paytm's existing confirmed-non-creation classification remains intact.

Verification after these changes:

- Focused payment/recharge/Checkout tests: **31 passed, 0 failed, 0 skipped**.
- `npm run test:safe`: **542 passed, 0 failed, 0 skipped**.
- `npm run lint` (`tsc --noEmit`): **passed**.
- `npm run build`: **passed**, with existing Vite native-config `__dirname` and large-chunk warnings.
- Tests use fake transports and test data. No database connection, migration, Razorpay request, payment, refund, webhook delivery, or real message occurred.

Migration 0028 remains unjournalled and unapplied. The recharge database constraint prerequisite and schema verification remain outstanding. Razorpay Test Mode checkout, webhook, reconciliation, and refund acceptance remain unverified; Live Mode remains unused and unapproved.
