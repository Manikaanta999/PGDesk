# Phased Changes & Verification Ledger (`P0.1b`–`P1.5a`)

**Document:** `docs/security/PHASED_CHANGES_LOG_antigravity.md`  
**Repository:** `d:\PGDESK\PGDesk`  
**Current Phase Completed:** **Phase E — `P1` Confirmed Offline Safe Fixes (`P1.1a`, `P1.2a` offline, `P1.2b`, `P1.2c`, `P1.3a`, `P1.5a`)**

---

## 1. Preserved Safety & Repository Rules

- **No database connections:** Never connected to PostgreSQL, Neon, or `pgmantra_auth_test`; never ran migrations or `npm test` (DB integration tests excluded).
- **No `.env*` secret access:** Zero `.env`, `.env.local`, or `.env.production` files read, opened, printed, or modified (only placeholder templates `.env.example` and `.env.production.example` updated).
- **Immutable prior reference:** `docs/security/PROPOSED_LOGGER_DESIGN.md` preserved completely untouched.
- **Pre-existing worktree preserved:** All pre-existing modified and untracked files in `d:\PGDESK\PGDesk` preserved; zero git reset/clean/commit/push commands run.
- **Browser bundle isolation:** Browser-side exclusions (`src/components/FileUploadField.tsx`, `src/context/AuthContext.tsx`, `src/lib/authRoles.ts`) and CLI scripts (`scripts/*`) preserved untouched; `src/lib/firebase-admin.ts` verified server-only (`src/middleware/auth.ts` + test only), keeping `vite build` clean.

---

## 2. Phase A — Foundation Deliverables (Completed)

### Files Created / Modified

| File | Action | Purpose |
|---|---|---|
| `docs/security/SANITIZED_LOGGER_PLAN_antigravity.md` | Created | Definitive centralized sanitized server logger specification synthesizing `safeLogger` (`AsyncLocalStorage`, `res.locals.requestId`, `sanitizeLogString`/`sanitizeErrorForLog`/`sanitizeLogContext`, `createSafeLogger().child()`, 170-site inventory) with descriptor-only inspection, `TrustedRequestId`, environment-neutral JSON parity, and non-throwing safety from `docs/security/PROPOSED_LOGGER_DESIGN.md`. |
| `src/server/safeLogger.ts` | Created | Pure Node.js + TypeScript sanitized logger (`TrustedRequestId`, `isTrustedRequestId`, `toTrustedRequestId`, `AsyncLocalStorage` `runWithRequestContext`/`getActiveRequestContext`/`getRequestId`, getter-safe `Object.getOwnPropertyDescriptor` reading, full pre-truncation `sanitizeLogString`, `sanitizeErrorForLog`, `sanitizeLogContext`, `logServerError`/`logServerWarn`/`logServerInfo`, `createSafeLogger().child()`, non-throwing `try/catch`, dynamic `console[level]` lookup). |
| `src/middleware/requestId.ts` | Modified | Preserved `REQUEST_ID_HEADER`, `SAFE_REQUEST_ID_PATTERN`, `Express.Request.requestId`, and `resolveRequestId()` backwards-compatibly with `TrustedRequestId`; added `res.locals.requestId = requestId` and `runWithRequestContext({ requestId, method: req.method, path: req.path }, () => next())`. |
| `src/server/safeLogger.test.ts` | Created | 8 offline unit + real Express HTTP (`app.listen(0)` + `fetch()`) tests covering error sanitization, getter-trap protection, pre-truncation redaction, `TrustedRequestId`/`AsyncLocalStorage`/`res.locals.requestId` propagation, `createSafeLogger().child()`, non-throwing sink, and dynamic `console[level]` capture. |
| `package.json` | Modified | Appended `src/server/safeLogger.test.ts` to both `"test"` (`68` files) and `"test:safe"` (`63` files). |
| `docs/security/PHASED_CHANGES_LOG_antigravity.md` | Created | Initialized this phased changes & test verification ledger. |

### Phase A Verification Results (Post-Final-Edit)

| Command | Exit Code | Result Summary |
|---|---|---|
| `npx tsx --test src/server/safeLogger.test.ts` | `0` | `tests 8`, `pass 8`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0` |
| `npm run lint` (`tsc --noEmit`) | `0` | Passed with `0` TypeScript errors |
| `npm run build` (`vite build`) | `0` | Client production bundle built cleanly (`2232 modules transformed`) |
| `npm run test:safe` | `0` | `tests 550`, `pass 550`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0` (63 safe test files; DB integration tests excluded) |

---

## 3. Phase B — Full Rollout, Startup Config & Template Alignment (Completed)

### Files Created / Modified

| File | Action | Purpose |
|---|---|---|
| `src/server/safeLogger.ts` | Modified | Tightened step 4 redaction for non-Bearer/Basic inline `authorization`, hybrid `cookie: "val"` / `set-cookie: "val"` / `x-api-key: "val"` patterns (preventing `\s*` backtracking past `(?!\s*["'])`); added optional `actorId`/`organizationId` to `LogOptions`. |
| `src/middleware/apiErrorHandler.ts` | Created | Centralized `/api` Express error handler extracting `statusCode` as well as `status`, correlating `req`/`res` (`requestId`), and logging via `logServerError('api.unhandled_error', err, { req, res })` without leaking stack traces or internal errors. |
| `src/server/startupConfig.ts` | Created | Pure `validateProductionStartupConfig(env)` (`SEC-09`): when `NODE_ENV === 'production'`, fails closed with non-secret-leaking errors if `SESSION_SECRET`, `ENABLE_DEMO_MODE`, `PGDESK_ENCRYPTION_KEYS`/`ACTIVE_KEY_VERSION`, `PGDESK_RESET_OTP_HMAC_KEY`/`_KEYS`, `PRICING_OTP_SECRET`, `APP_URL` (clean `https://` origin), or `STORAGE_PROVIDER` (`local_db`/missing/unknown rejected) are invalid. No-op in dev/test. |
| `server.ts` | Modified | Invokes `validateProductionStartupConfig()` on boot; mounts `apiErrorHandler` on `/api`; adds `process.on('unhandledRejection')` & `process.on('uncaughtException')` handlers using `logServerError`; replaces remaining `console.*` sites (`156, 186, 191, 198`) and adds `logServerError('health.check_failed', ...)` to `/api/health` catch. |
| Core Infrastructure (`7` files) | Modified | Migrated all `console.*` sites to `safeLogger`: `src/db/index.ts` (`1`), `src/db/seed.ts` (`3`), `src/lib/firebase-admin.ts` (`1`, verified server-only), `src/server/audit.ts` (`1`), `src/server/mailer.ts` (`7`), `src/middleware/auth.ts` (`3`), `src/middleware/subscription.ts` (`2`). |
| Server Routes (`29` files) | Modified | Migrated all `console.*` sites and all `11` silent 500/503 catch blocks across `account.ts`, `adminAuth.ts`, `auth.ts`, `billing.ts`, `cron.ts`, `dashboard.ts`, `files.ts`, `invitations.ts`, `notificationCampaigns.ts`, `notificationWallet.ts`, `operations.ts`, `platform.ts`, `platformBusiness.ts`, `platformDemoLeads.ts`, `platformInvitations.ts`, `platformNotificationCommerce.ts`, `platformNotificationPricing.ts`, `platformNotificationReconciliation.ts`, `platformOrganizationDetails.ts`, `platformOrganizationDirectory.ts`, `platformOrganizationOperations.ts`, `platformPricingVersions.ts`, `properties.ts`, `public.ts`, `subscriptionBilling.ts`, `subscriptionWebhook.ts`, `tenantPortal.ts`, `tenants.ts`, `whatsappWebhook.ts`. |
| `.env.example`, `.env.production.example` | Modified | Aligned placeholder-only templates (`PRICING_OTP_SECRET`, `GCS_*`, `RAZORPAY_*`, `WHATSAPP_*`, auth/subscription flags, `STORAGE_PROVIDER=local` + R2 placeholders in prod example rejecting `local_db`); flagged unused legacy vars (`ADMIN_RESET_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`). |
| `src/server/safeLogger.test.ts` | Modified | Added 2 tests (`10` total) covering step 4 non-Bearer `authorization` + hybrid `cookie`/`set-cookie`/`x-api-key` scrubbing and `apiErrorHandler` `statusCode`/`requestId`/sanitization behavior. |
| `src/server/startupConfig.test.ts` | Created | Added 3 tests covering `validateProductionStartupConfig` non-prod no-op, valid prod pass, and fail-closed non-secret-leaking checks for all `SEC-09` env vars. |
| `package.json` | Modified | Registered `src/server/startupConfig.test.ts` in both `"test"` (`69` files) and `"test:safe"` (`64` files). |

### Server-Runtime `console.*` Grep Verification (Post-Final-Edit)

- Command: `Select-String -Path (Get-ChildItem -Path server.ts, src\middleware\*.ts, src\db\*.ts, src\lib\firebase-admin.ts, src\server\*.ts, src\server\**\*.ts -Exclude *.test.ts | Select-Object -ExpandProperty FullName) -Pattern "console\.(log|warn|error|info|debug)"`
- Result: **3 matches total — all inside `src/server/safeLogger.ts` (`1090: console.info(line)`, `1092: console.warn(line)`, `1094: console.error(line)`)**. Zero raw `console.*` sites remain in `server.ts`, `src/middleware/`, `src/db/`, `src/lib/firebase-admin.ts`, or `src/server/` (excluding `*.test.ts`).

### Phase B Verification Results (Post-Final-Edit)

| Command | Exit Code | Result Summary |
|---|---|---|
| `npx tsx --test src/server/safeLogger.test.ts src/server/startupConfig.test.ts` | `0` | `tests 13`, `pass 13`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0` |
| `npm run lint` (`tsc --noEmit`) | `0` | Passed with `0` TypeScript errors |
| `npm run build` (`vite build`) | `0` | Client production bundle built cleanly (`2232 modules transformed`) |
| `npm run test:safe` | `0` | `tests 555`, `pass 555`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0` (`64` safe test files; DB integration tests excluded) |

---

## 4. Phase C — Offline Backup/Restore Tooling (`P0.2a`), Tenant Portal Isolation (`P0.3a`) & Phase B Minor Fixes (Completed)

### Files Created / Modified

| File | Action | Purpose |
|---|---|---|
| `src/middleware/apiErrorHandler.ts` | Modified | Added `if (res.headersSent) { _next(err); return; }` guard before writing JSON error responses (Phase B non-blocking finding). |
| `src/server/safeLogger.ts` | Modified | Tightened unquoted `cookie`/`set-cookie` redaction regex at line `494` to match both `:` and `=` (`/\b(set-cookie|cookie)\s*[:=](?!\s*["'])\s*[^\r\n]+/gi`). |
| `src/server/safeLogger.test.ts` | Modified | Added assertions for `res.headersSent` delegation in `apiErrorHandler` and `=`-delimited unquoted cookie scrubbing (`10` tests). |
| `scripts/backupRestoreLib.mjs` | Created | Offline backup/restore shared helpers: URL/secret sanitizer, env var name validator, KEK keyring metadata inspector, SHA-256 checksums, path traversal guard, `PGDENC` v1 header reader, schema baseline reader, and deterministic storage inventory. |
| `scripts/backup-pgdesk.mjs` | Created | Offline/CLI PostgreSQL custom-format `pg_dump` (`execFile` with `shell: false`) + storage blob copy/verification + sanitized `manifest.json` generator (`--dry-run`, `--skip-db`, `--allow-db-env`, JSDoc `@type` annotation on `storageInventory` for `tsc --noEmit`). |
| `scripts/restore-pgdesk.mjs` | Created | Offline/CLI verification & restore tool (`--verify-only`, `--check-keys`, `--dry-run`, fail-closed `assertSafeRestoreTarget` requiring `--confirm-target-db` + `--i-understand-destructive-restore`, Neon/production warnings). |
| `scripts/backupRestore.test.ts` | Created | 5 offline unit tests covering deterministic manifest creation, zero secret leakage, `--dry-run` + error scrubbing, tamper detection, and fail-closed restore target/key checks. |
| `docs/security/BACKUP_AND_RESTORE_RUNBOOK.md` | Created | Three-pillar recovery model, split-custody KEK escrow procedures, CLI backup/restore workflows, `R2_BUCKET_NAME` / `R2_BUCKET` alignment, `docker-compose.yml` host cron guidance, isolated restore drill, and PO sign-off table. |
| `docs/DATA_PROTECTION.md` | Modified | Synced `SEC-02 Stage 1` status, linked `scripts/*` and `docs/security/BACKUP_AND_RESTORE_RUNBOOK.md`, and preserved unverified-backup notice. |
| `src/server/routes/tenantPortal.ts` | Modified | Added `fetchScopedComplaintComments(organizationId, complaintIds, database)` replacing org-wide comment query; added `stripSensitiveTenantFields` helper (applied to `GET /overview`, `PATCH /profile`, `POST /move-out-request`); added `createTenantPortalRouter(deps)` with injectable `db`/`authenticate`/`auditLogger`; tightened `organizationId` and `isNull(deletedAt)` / `isNull(archivedAt)` predicates across `GET /overview`, `GET`/`PATCH /notifications/inbox`, `PATCH /profile`, `POST /complaints/:id/comments`, `POST /move-out-request`, and `GET /invoices/:id/receipt.pdf`. |
| `src/server/routes/tenantPortalIsolation.test.ts` | Created | 7 offline unit + Express HTTP (`app.listen(0)` + `fetch()`) isolation tests covering `fetchScopedComplaintComments` (`[]`, `[101]`, `[101, 102]`), `GET /overview` scoping (complaints/comments, invoices, payments, moveOutRequests, archived & other-property notices), `GET /invoices/:id/receipt.pdf` (`400`/`404`/`200`), `GET`/`PATCH /notifications/inbox` isolation, and `linkCodeHash` stripping on `PATCH /profile` & `POST /move-out-request`. |
| `package.json` | Modified | Registered `scripts/backupRestore.test.ts` and `src/server/routes/tenantPortalIsolation.test.ts` in both `"test"` (`71` files) and `"test:safe"` (`66` files). |
| `docs/security/PHASED_CHANGES_LOG_antigravity.md` | Modified | Updated `Current Phase Completed` header and added this Phase C ledger section. |

### Phase C Verification Results (Post-Final-Edit)

| Command | Exit Code | Result Summary |
|---|---|---|
| `npx tsx --test src/server/safeLogger.test.ts src/server/startupConfig.test.ts scripts/backupRestore.test.ts src/server/routes/tenantPortalIsolation.test.ts` | `0` | `tests 25`, `pass 25`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0` |
| `npm run lint` (`tsc --noEmit`) | `0` | Passed with `0` TypeScript errors |
| `npm run build` (`vite build`) | `0` | Client production bundle built cleanly (`2232 modules transformed`) |
| `npm run test:safe` | `0` | `tests 567`, `pass 567`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0` (`66` safe test files; DB integration tests excluded) |

---

## 5. Phase D — Audit PII Allowlist/Redaction & Transactional Billing Audits (`P0.3b`) + Password Policy, DoS Bounds & Remaining OTP HMAC (`P0.3c`) (Completed)

> **Product Owner Policy Flag (`P0.3c`):** The `>= 12`-character password hardening rule is implemented **prospectively only** (new invitation acceptances, password resets, password changes, and admin temporary password resets require `12..100` chars + non-triviality/identifier checks; existing accounts including seeded demo credentials continue signing in via `loginSchema` `.min(4).max(256)` until they change or reset their password). Please confirm if forced rotation for existing accounts is ever desired in a future release.

### Files Created / Modified

| File | Action | Purpose |
|---|---|---|
| `src/server/audit.ts` | Modified | Upgraded `sanitizeAuditMetadata(metadata, options?: { action?: string })` in dual-mode (preserving backward-compatible key omission for `pricing*` tests without `action`, always omitting secret/PII keys except boolean consent/settings flags and scrubbing embedded PII regexes, and enforcing explicit `AUDIT_METADATA_ALLOWLIST` when `action` is supplied); exported `redactAuditLogForRead(row)`; updated `recordAuditTx` and `logAudit` to pass `{ action }`. |
| `src/server/invitations.ts`, `src/server/routes/account.ts`, `src/server/routes/cron.ts`, `src/db/seed.ts`, `scripts/bootstrap-platform-admin.ts` | Modified | Consolidated all `10` direct `schema.auditLogs.insert(...)` sites onto `recordAuditTx` (replacing `replacementEmail` with `replacedInvitationId` in `invitations.ts`; using `actorUserId: null, actorRole: 'SYSTEM'` on `cron.ts` & `seed.ts`). |
| `src/server/routes/platformOrganizationOperations.ts`, `adminAuth.ts`, `auth.ts`, `account.ts`, `billing.ts`, `operations.ts`, `tenants.ts`, `files.ts`, `properties.ts` | Modified | Removed PII (`name`, `ownerName`, `email`, `newEmail`, `targetEmail`, `newPhone`, `upiId`, `gstin`, `reference`, `storageKey`) from all `12` audit callers (keeping `TENANT_ONBOARDED` `idempotencyKey` & `invoiceId`; replacing `upiId`/`gstin` with `upiUpdated`/`gstinUpdated` booleans and `reference` with `hasReference`). |
| `src/server/routes/operations.ts`, `src/server/routes/platformBusiness.ts` | Modified | Added `createGetSettingsHandler` and `createPlatformAuditHandler`; enforced `redactAuditLogForRead` + safe column projection on `GET /api/settings` and `GET /api/platform/business/audit`. |
| `src/server/routes/billing.ts`, `src/server/routes/tenants.ts`, `src/server/routes/properties.ts` | Modified | Moved `PAYMENT_RECORDED`, `UPI_PAYMENT_APPROVED`/`REJECTED`, and `PAYMENT_REVERSED` inside their existing `db.transaction` blocks via `recordAuditTx` (with injectable `createRecordPaymentHandler`, `createReviewPaymentHandler`, `createReversePaymentHandler`); also moved `TENANT_TRANSFERRED`, `TENANT_MOVED_OUT`, and `PROPERTY_DELETED` inside their existing transactions. |
| `src/lib/passwordPolicy.ts` | Created | Shared browser- and server-safe password policy (`PASSWORD_MIN_LENGTH = 12`, `PASSWORD_MAX_LENGTH = 100`, `PASSWORD_VERIFY_MAX_LENGTH = 256`, `validateNewPassword`, `newPasswordZodField`) checking `12..100` bounds, repeated/sequential/common passwords, and identifier containment. |
| `src/lib/security.ts`, `src/lib/validation.ts`, `src/lib/studentPortalHelpers.ts` | Modified | Added `PASSWORD_VERIFY_MAX_LENGTH` (`256`) DoS bounds before `scryptSync` in `hashPassword`/`verifyPassword` and across `loginSchema`/`currentPassword`/`identifier` schemas; applied prospective `>= 12`-char policy to `invitationAcceptSchema`, `resetPasswordSchema`, `changePasswordSchema`, `setOrResetPasswordSchema`, `adminResetPasswordSchema`, and `validatePasswordChangeInput`; added `hashAccountOtp`/`verifyAccountOtp` (`ACCOUNT_OTP_VERIFY_PURPOSE`, `EMAIL_CHANGE_OTP_PURPOSE`, `PHONE_CHANGE_OTP_PURPOSE`). |
| `src/pages/AcceptInvitationPage.tsx`, `src/pages/LoginPage.tsx`, `src/components/account/AccountSettingsPanel.tsx`, `src/pages/dashboard/SettingsPage.tsx` | Modified | Updated UI password validation, `minLength={12}`, labels, and placeholders (leaving `TenantPaymentsTab.tsx:615` UTR `minLength={6}` untouched). |
| `src/server/routes/auth.ts`, `src/server/routes/account.ts`, `tests/e2e/helpers/safeEnv.ts`, `tests/e2e/harness/routes/authRoutes.ts` | Modified | Migrated `/verify-otp`, `/email-change/*`, and `/phone-change/*` (plus E2E harness parity) from unkeyed `hashToken` to domain-separated `PGDESK_RESET_OTP_HMAC_KEY` HMACs failing closed with HTTP `503` when enabled and misconfigured. |
| `src/server/audit.test.ts`, `src/lib/passwordPolicy.test.ts`, `src/lib/security.test.ts`, `src/server/routes/authF2.http.test.ts`, `package.json` | Created / Modified | Added comprehensive offline unit and Express HTTP tests for audit PII stripping/allowlist/read-redaction/transactional billing audits, password policy & `SEC-05` DoS caps, and `SEC-01` OTP HMAC migration/503 fail-closed behavior; registered `audit.test.ts`, `passwordPolicy.test.ts`, and `platformOrganizationOperations.test.ts` in `package.json` `test` (`74` files) & `test:safe` (`69` files). |

### Phase D Verification Results (Post-Final-Edit)

| Command | Exit Code | Result Summary |
|---|---|---|
| Targeted `npx tsx --test` (`8` Phase D + regression files) | `0` | `tests 72`, `pass 72`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0` |
| `npx tsx tests/e2e/run-e2e.ts --include-smoke` | `0` | `tests 3`, `pass 3`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0` |
| `npm run lint` (`tsc --noEmit`) | `0` | Passed with `0` TypeScript errors |
| `npm run build` (`vite build`) | `0` | Client production bundle built cleanly (`2233 modules transformed`) |
| `npm run test:safe` | `0` | `tests 579`, `pass 579`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0` (`69` safe test files; DB integration tests excluded) |

---

## 6. Phase E — `P1` Confirmed Offline Safe Fixes (`P1.1a`, `P1.2a` Offline, `P1.2b`, `P1.2c`, `P1.3a`, `P1.5a`) (Completed)

### Files Created / Modified

| File | Action | Purpose |
|---|---|---|
| `src/server/routes/dashboard.ts` | Modified | Exported `createDashboardRouter(deps)` (preserving `export const dashboardRouter = createDashboardRouter()`) and replaced raw `schema.expenses` query with `listExpenseLedgerRows(orgId, activePropertyIds, database)` from `src/server/expenseLedger.ts` so `revenueSeries` and `financialSummary` reflect `expenseAdjustments` (`CORRECTION`/`REVERSAL`). |
| `src/lib/billing.ts`, `src/server/paymentDeduplication.ts` | Modified / Created | Exported `normalizePaymentReference` and `normalizePaymentScreenshotRef` in `src/lib/billing.ts` and re-exported with `findOrgPaymentConflict` in `src/server/paymentDeduplication.ts` (org-wide active non-reversed UTR `method !== 'CASH'` + normalized `screenshotUrl` deduplication). |
| `src/server/routes/tenantPortal.ts`, `src/server/routes/billing.ts` | Modified | Enforced org-wide active non-reversed UTR (`409`) and `screenshotUrl` (`409`) deduplication in `tenantPortal.ts` `POST /payments`, `billing.ts` `createRecordPaymentHandler` (`reference`), and `billing.ts` `createReviewPaymentHandler` (`APPROVE`, strictly preserving all 3 `FOR UPDATE` row locks). |
| `src/server/routes/whatsappWebhook.ts`, `src/server/whatsappWebhookRepository.ts`, `src/server/whatsappWebhookDatabaseRepository.ts`, `src/server/audit.ts` | Modified | Made `value.statuses` optional (defaulting to `[]` when omitted while rejecting malformed non-array values so inbound `messages` no longer return `400`); parsed inbound text/button/interactive replies for `STOP`/`STOPALL`/`UNSUBSCRIBE`/`CANCEL`/`END`/`QUIT`/`OPTOUT`/`OPT OUT`; implemented `applyOptOut` (`whatsappNotificationConsent = false`, `whatsappNotificationOptOutAt = occurredAt`, preserving `tenants_whatsapp_notification_consent_check` and leaving email consent untouched) with sanitized `WHATSAPP_OPT_OUT_RECEIVED` audit allowlisted in `src/server/audit.ts` (zero raw phone PII). |
| `src/components/account/AccountSettingsPanel.tsx` | Modified | Replaced stale `"Delivery is currently mock-only; PGDesk does not send real email or WhatsApp messages."` copy (`:1009-1011`) with accurate consent-gated Email/WhatsApp delivery & `STOP` opt-out copy. |
| `src/server/routes/notificationCampaigns.ts`, `src/server/routes/account.ts`, `src/pages/dashboard/NotificationBillingPage.tsx` | Modified | Exported `createNotificationCampaignRouter(deps)` and added `GET /api/notification-campaigns/:id/recipients` (`OWNER` only, org-scoped, joining `tenants`, `invoices`, `notificationOutbox` without raw PII); enriched `GET /api/account/notification-commerce` `usage` (`outboxStatus`, `lastError`) and added `recentDeliveries` (preserving backward-compatible fields); updated `NotificationBillingPage.tsx` with expandable per-campaign recipient delivery details and `Last error / Reason` / `Recent delivery & skip log` visibility. |
| `src/server/routes/files.ts` | Modified | Added `findReferencedFileIds` / `hasActiveFileReferences` scanning all 7 DB columns (`organizations.logoUrl`, `users.photoUrl`, `properties.photos`, `tenants.photoUrl`, `tenants.idDocumentUrl`, `payments.screenshotUrl`, `complaints.photoUrl`); updated `DELETE /api/files/:id` (`409` on active ref, DB-transactional `FOR UPDATE` + storage deletion rollback safety, preserving `files.http.test.ts` race guard); extended `cleanupExpiredUploads` (`cleanedCount` preserved) to reconcile unreferenced `READY` files (`tenantId IS NULL`, older than `readyOrphanRetentionMs` default 24h) with transactional 7-column recheck and retention on storage failure. |
| `src/components/layout/DashboardLayout.tsx`, `src/components/ui/ConfirmDialog.tsx`, `src/components/ui/AccessibleModal.tsx` | Modified / Created | Added `Subscription Billing` (`ownerOnly: true`), `Message Wallet` (`ownerOnly: true`), and `Inbox` to `MORE_MENU_ITEMS` (`getVisibleMoreMenuItems`); wired `useAccessibleDialog` onto the Mobile More Sheet and `ConfirmDialog.tsx`; created `<AccessibleModal>` wrapper wired into all 27 custom modals across 12 dashboard/tenant pages (`BillingPage`, `ExpensesPage`, `NoticesPage`, `OverviewPage`, `PropertiesPage`, `SettingsPage`, `SubscriptionBillingPage`, `TenantDetailPage`, `TenantsPage`, `TenantComplaintsTab`, `TenantPaymentsTab`, `TenantPortalPage`). |
| `src/pages/dashboard/{PropertiesPage,TenantsPage,BillingPage,ExpensesPage,ComplaintsPage,LeadsPage,NoticesPage,SettingsPage,LogbookSetupPage}.tsx` | Modified | Added `loadError` state + inline `<ErrorRetryCard>` retry recovery across all 7 core toast-only dashboard pages plus `SettingsPage` and `LogbookSetupPage`. |
| `src/server/routes/dashboard.http.test.ts`, `src/server/paymentDeduplication.test.ts`, `src/server/routes/notificationCampaignRecipients.http.test.ts`, `src/components/phaseEAccessibility.test.tsx`, `src/server/whatsappWebhook.test.ts`, `src/server/routes/files.http.test.ts`, `package.json` | Created / Modified | Added comprehensive offline tests for `P1.1a`, `P1.2b`, `P1.2c`, `P1.3a`, and `P1.5a`; registered the 5 omitted verified offline tests (`src/lib/format.test.ts`, `src/lib/razorpayCheckout.test.ts`, `src/server/notificationWalletRechargePolicy.test.ts`, `src/server/razorpayMigration.test.ts`, `src/server/standardCohortPolicy.test.ts`) + 4 new Phase E offline test files in both `"test"` (`82` files) and `"test:safe"` (`78` files) while keeping all `*.integration.test.ts` excluded from `"test:safe"`. |

### Phase E Verification Results (Post-Final-Edit)

| Command | Exit Code | Result Summary |
|---|---|---|
| Server runtime `console.*` scan (`server.ts`, `src/middleware/`, `src/db/`, `src/lib/firebase-admin.ts`, `src/server/` excl. `*.test.ts`) | `0` | `3` matches total — all inside `src/server/safeLogger.ts` (`1090`, `1092`, `1094`); zero raw `console.*` sites remain |
| Targeted `npx tsx --test` (`15` Phase E + newly registered + regression files) | `0` | `tests 101`, `pass 101`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0` |
| `npx tsx tests/e2e/run-e2e.ts --include-smoke` | `0` | `tests 3`, `pass 3`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0` |
| `npm run lint` (`tsc --noEmit`) | `0` | Passed with `0` TypeScript errors |
| `npm run build` (`vite build`) | `0` | Client production bundle built cleanly (`2234 modules transformed`) |
| `npm run test:safe` | `0` | `tests 604`, `pass 604`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0` (`78` safe test files; DB integration tests excluded) |

### Remaining Blocked / PO-Action Items (Out of Scope for Offline Phase E)

1. **Product Owner Manual Actions & Infrastructure Targets:**
   - **`P0.1a`**: Rotate the previously chat-exposed Razorpay Test Key Secret in the Razorpay Dashboard.
   - **`P0.2b`**: Approve an isolated disposable restore target, backup destination/bucket, and KEK escrow policy, then execute an end-to-end backup & encrypted-file restore drill.
   - **Migration `0028` (`drizzle/0028_razorpay_notification_wallet_provider.sql`)**: Unjournalled and missing `0028_snapshot.json`; requires explicit approval to journal/generate snapshot/update `0027`-pinned migration scripts and apply to a disposable DB.
2. **Database Integration & Concurrency Acceptance (`Requires DB Approval`):**
   - **`P1.6a`**: Re-run `src/server/notificationWalletLedger.integration.test.ts` on `pgmantra_cohort_test` to verify the line-197 timestamp fix against live PostgreSQL.
   - **`P1.6b`**: Approve creation/migration of a clean disposable `pgmantra_cohort_acceptance_test` DB with the 4-row `'Cohort Integration %'` baseline to run the 2 skipped cohort concurrency cases in `src/server/subscriptions.integration.test.ts`.
   - **`P1.6c`**: Author and run live PostgreSQL concurrency tests for payment `/review`, `/reverse`, and `runBillingCycleForOrg`.
   - **Other omitted DB integration tests (`P1.2a` DB half)**: `notificationCampaignSettlement.integration.test.ts`, `notificationWalletRecharge.integration.test.ts`, `ownerTenantWorkflow.integration.test.ts`, `propertySoftDelete.integration.test.ts`, `subscriptions.integration.test.ts`, `notificationWalletLedger.integration.test.ts`.
3. **External Provider Sandboxes (`P1.2d` — `Requires DB/Provider Approval`):**
   - Live round-trip acceptance for Razorpay Test Mode (after key rotation + `0028`), Resend verified domain, Meta WhatsApp Business verification & approved templates, and optional R2 CORS/bucket.
4. **Pending Product Owner Business-Rule Decisions (`P1.1b–f`, `P1.3b/c`, `P1.4a`, `P2.x`):**
   - **`P1.1b–f`**: Mid-month move-out proration/credit-note rules & unbilled `LEFT` tenants (`P1.1b`), security deposit ledger/offset vs unpaid dues (`P1.1c`), owner-entered variable charges (`P1.1d`), advance payment/credit balance scope (`P1.1e`), and `paymentGatewayOrders` live Razorpay rent checkout scope (`P1.1f`).
   - **`P1.3b/c`**: Legacy `encryption_version=0 -> 1` re-encryption / DB PII backfill (`P1.3b`), and `.xlsx` vs CSV-only itemized/full-org financial export format (`P1.3c`).
   - **`P1.4a`**: Replace stale `"currently free to use"` copy in `InfoPages.tsx`, `LandingPage.tsx`, and `SettingsPage.tsx` once PO supplies refund/cancellation policy, real support contact (`VITE_SUPPORT_*`), `/faq` preference, and convenience-fee policy.
   - **Prospective Password Policy Confirmation (`P0.3c`)**: Confirm whether `>= 12`-char password hardening remains prospective-only or requires forced rotation in a future release.
