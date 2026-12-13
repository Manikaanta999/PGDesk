# Notification commerce PostgreSQL verification gate

No notification commerce database was used for this implementation. The environment did not identify an explicitly approved disposable fixture, and migrations 0021–0025 remain unauthorized for execution.

## Approval needed before database work

Obtain explicit approval naming a disposable, non-production PostgreSQL database dedicated to PGMantra notification commerce tests. The approval must separately authorize applying migrations 0021, 0022, 0023, 0024 and 0025 to that fixture, since the commerce schema depends on the existing migration chain. Confirm that the database contains no production/customer data and can be used for fictional organizations, users, tenants, outbox messages and wallet balances.

The user has now confirmed the exact approved target as `pgmantra_auth_test`, matching the repository’s guarded fixture. A process-local `PGDESK_AUTH_TEST_DATABASE_URL` must still be configured. The migration wrapper and new notification preflight accept only local `127.0.0.1:5432/pgmantra_auth_test` as `pgmantra_test_user` with the explicit local test-only no-TLS opt-in. Do not fall back to `DATABASE_URL`, dotenv settings, or a guessed database name.

Run `npm run preflight:notification-test` after setting the process-local URL. It opens a read-only transaction, checks PostgreSQL identity and migration journal integrity, accepts the clean history boundary through 0020 or the complete notification-commerce boundary through 0025, and checks schema drift, duplicate inbox keys, outbox types, and uploaded-file values. It never runs migrations. The isolated migration wrapper `node scripts/migrate-auth-test.mjs` accepts only a clean 0020 prefix or (when 0026 is in the repository journal) a complete 0025 prefix, and only applies the exact pending suffix through the journal's approved final migration. The wrapper verifies the connected fixture, runs both read-only preflights, checks migration hashes and timestamps, and verifies the resulting schema snapshot. Any partial, unknown, or already-complete history is rejected.

Migration `0026_paytm_subscription_gateway` is limited to subscription provider checks for payment attempts, webhook events, and subscription refunds. It does not change tenant rent payment tables or gateway constraints. Its expected post-migration schema is checked against `drizzle/meta/0026_snapshot.json`. This documentation update does not authorize executing migration 0026; obtain explicit migration approval before invoking the wrapper.

## Schema preflight after approval

Before migration, inspect applied migration state and run read-only checks for duplicate `in_app_notifications(outbox_id, user_id)` rows, duplicate logical notification usage, duplicate reservations, wallet rows violating `0 <= reserved_balance_paise <= balance_paise`, and provider-message ID ambiguity. Resolve any conflicts through an explicitly approved, audited plan before applying constraints. Do not reset, truncate, delete, or run a broad migration command.

After explicit migration authorization, use a dedicated test-only connection guard and fictional fixture records. Keep test operations transaction-scoped and roll them back where practical. Never point these checks at `DATABASE_URL` or production infrastructure.

## Required database scenarios

- Concurrent owner-funded reservations against a balance that covers only one request; assert one reservation succeeds and available balance never goes negative.
- Reservation transaction rollback after wallet update, wallet transaction insert, reservation insert and outbox fence failure points.
- Duplicate worker claims, retry reuse of the same pricing snapshot, and same-key capture/release replay.
- Concurrent duplicate WhatsApp callbacks, callbacks arriving out of order, callback from a different organization, and delivery arriving after release.
- Captured/released terminal-state behavior, correct wallet paise, correct usage foreign-key linkage, and platform/free/in-app zero-debit behavior.
- Reconciliation preview filters, evidence-gated capture/release, compensating entries, relationship-link repair, repeated idempotency key behavior, audit history and post-action preview.
- Owner and tenant inbox reads/mark-as-read scoped to their authenticated organization and recipient.

Until that approval and fixture exist, transaction guarantees are code-reviewed and offline-tested only; PostgreSQL behavior is unverified.
