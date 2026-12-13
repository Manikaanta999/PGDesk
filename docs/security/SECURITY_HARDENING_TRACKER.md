# PGMantra Security Hardening Tracker

**Repository:** `d:\PGDESK\PGDesk`  
**Baseline Date:** 2026-11-28  
**Branch / HEAD:** `pgdesk-local-development` @ `37b6177` (`docs: add Phase 1A security review`)  
**Phase Status:** Phase 1 (`SEC-01` Password Reset OTP Security) — **COMPLETE** (`HARDENED_FOR_PASSWORD_RESET`); Phase 2 (`SEC-02` Private Document Encryption) — **`STAGE_1_IMPLEMENTED_STAGE_2_AWAITING_APPROVAL`** (Stage 2 **PAUSED / NOT AUTHORIZED**); Phase 3 (`SEC-03` PostgreSQL TLS Enforcement) — **COMPLETE** (`HARDENED_VERIFIED_TLS`) (Phases 4–9 pending)

> **Safety & Verification Policy:** No database was connected to, no migrations were executed, no `.env` or secret files were read, and no source code files were modified during Phase 0. Claims below distinguish between **Verified (Command Executed)**, **Statically Verified (Source Read)**, and **Not Run / Blocked**.

---

## 1. Repository & Git Baseline

### 1.1 Git & Working-Tree Summary
- **Branch:** `pgdesk-local-development`
- **HEAD:** `37b6177 docs: add Phase 1A security review`
  - Recent commits: `37b6177`, `a0768e6`, `45a0c2f`, `6b2865c`, `f63b86d`
- **Working Tree (`git status --short`):** **189 total entries** (`0` staged, `57` modified tracked files with `8456 insertions(+), 3702 deletions(-)`, `132` untracked entries).
  - Modified files span core backend/frontend/db modules (`.env.example`, `package.json`, `server.ts`, `drizzle/meta/_journal.json`, `src/db/{connection,index,schema,seed}.ts`, `src/lib/{security,validation,authRoles,storage,api,billing,entitlements,firebase-admin}.ts`, `src/middleware/{auth,propertyAccess}.ts`, `src/server/{audit,billingEngine,mailer}.ts`, `src/server/routes/*`, and UI pages/components).
  - Untracked entries include `drizzle/0002`–`0020` + snapshots, `src/lib/{encryption,otpPolicy,invitationPolicy,subscriptionPolicy,fileUpload,fileUploadClient,fileValidation,pricingUi}.ts`, `src/middleware/{requestId,security,subscription}.ts`, `src/server/{otpGuard,invitations,publicRegistration,subscriptions,expenseLedger,logbookSetup*,roomCapacity*,notifications,notificationPolicy,notificationProviders,notificationOutboxWorker,whatsapp*}.ts`, `src/server/pricing/*`, `src/server/routes/{files,invitations,platform,platformPricingVersions,whatsappWebhook}.ts`, `tests/e2e/*`, `docs/{DATA_PROTECTION,FILE_UPLOAD_LIFECYCLE}.md`, and 25+ new test files.
- **Unapplied Drizzle Migrations (`drizzle/`):**
  - `0002_daffy_proteus.sql` through `0020_expense_ledger_integrity.sql` (with `drizzle/meta/0002_snapshot.json`–`0020_snapshot.json`; `drizzle/meta/_journal.json` records `idx 0..20`).
  - None of `0002`–`0020` were executed in this run; target database migration state is unverified and assumed unapplied until explicitly migrated.

### 1.2 Baseline Safe Verification Results (No Database Connection)

| Command | Scope | Exit Code | Result Summary | Warnings / Notes |
|---|---|---:|---|---|
| `npm run lint` (`tsc --noEmit`) | Full TypeScript project | `0` | **PASSED** (0 type errors) | Clean exit |
| `npm run test:safe` | 48 non-DB unit & mocked HTTP test files (`tsx --test`) | `0` | **PASSED**: `417` passed, `0` failed, `0` skipped, `0` cancelled (`11371.23 ms`) | Excludes 5 PostgreSQL `*.integration.test.ts` files |
| `npm run build` (`vite build`) | Production client bundle | `0` | **PASSED**: 2,221 modules transformed in `2.00s` | Warnings: `vite.config.ts:11:27` (`__dirname` native configLoader warning); `dist/assets/index-CNzCYDjA.js` (`1,662.48 kB` > 500 kB chunk warning) |
| `npm run test` (incl. 5 `*.integration.test.ts`) | Live PostgreSQL integration suite (`invitations`, `roomCapacity`, `logbookSetup`, `expenses`, `pricingVersions`) | — | **NOT RUN** | Excluded per safety rule (no DB connections) |
| `tests/e2e/run-e2e.ts` | Isolated E2E harness (`harness.smoke.e2e.test.ts`; `tier1`–`tier4` absent) | — | **NOT RUN** | Not executed in Phase 0 baseline |

---

## 2. Prior Audit Findings Reconciliation (`SECURITY-REVIEW.md`)

Reconciled against current working-tree source code at `pgdesk-local-development` (`HEAD 37b6177` + uncommitted changes):

| Prior Audit ID | Original Finding (`SECURITY-REVIEW.md`) | Current Working-Tree Status | Verified Evidence & Remaining Gap |
|---|---|---|---|
| **F-1 (MEDIUM)** | Firebase ID tokens in `src/middleware/auth.ts` bypass `tokenVersion` & session revocation | **FIXED_IN_WORKING_TREE** | `resolveAuthUser` (`src/middleware/auth.ts:209-266`) accepts only HMAC session tokens verified against `users.tokenVersion` and `user_sessions.revokedAt`. Firebase ID tokens are exchanged at `POST /api/auth/google/session` (`src/server/routes/auth.ts:154-220`) via `resolveFirebaseSessionUser` (`src/middleware/auth.ts:268-324`) for a revocable `user_sessions` record (`am: 'GOOGLE'`). Revocation paths (`auth.ts:600-605, 948-953`, `account.ts:350-358, 952-960, 1024-1029`, `adminAuth.ts:195-203`) call `revokeFirebaseRefreshTokens(uid)` fail-closed (`503`). Covered in `authF2.http.test.ts`. |
| **F-2 (MEDIUM)** | Password-reset & OTP attempts limited by IP only (no per-account throttling) | **PARTIALLY_HARDENED** | Added `src/lib/otpPolicy.ts`, `src/server/otpGuard.ts`, `deriveRateLimitKey` (`src/lib/security.ts:223-232`), lockout columns in `src/db/schema.ts:178-189` (migration `0014`), per-account HMAC rate limits + `SELECT ... FOR UPDATE` progressive cooldown `[0, 0, 30, 120, 900]` + 5-attempt invalidation in `auth.ts:260-654` and `account.ts:424-857`. **Gaps:** (1) 6-digit OTPs still hashed with unkeyed SHA-256 (`hashToken`); (2) migration `0014` unapplied; (3) `AUTH_*_ENABLED` flags default `false` & `email-change`/`phone-change`/`verify-otp` lack email/SMS send; (4) non-unique phone lookup in `otpGuard.ts:46-50, 61-66`. |
| **Risk 1** | Missing CSRF Origin validation & browser security headers | **FIXED_IN_WORKING_TREE** | `src/middleware/security.ts:37-154` mounted in `server.ts:35, 53` (`X-Content-Type-Options: nosniff`, `Referrer-Policy`, `CSP frame-ancestors`, `X-Frame-Options`, prod HTTPS `HSTS`, `createCsrfOriginGuard` on cookie-auth `/api` mutations). Tested in `src/middleware/security.http.test.ts`. |
| **Risk 2** | Proxy trust (`app.set('trust proxy', 1)`) topology-dependent | **OPEN** (Architectural) | `server.ts:33` sets `trust proxy = 1`. Safe behind Nginx (`deploy/nginx/default.conf.template:35-37`) or Render; client IP / `req.protocol` spoofable if port `3000` is exposed directly without a trusted reverse proxy. |
| **Risk 3** | Rate-limit UTC-naive timestamp mismatch | **FIXED_IN_WORKING_TREE** | `toUtcTimestampWithoutTimezone` in `src/lib/security.ts:160-162`, tested in `src/lib/security.test.ts`. PostgreSQL runtime behavior remains unverified until isolated DB integration test runs. |
| **Risk 4** | Unverified live DB constraints & OTP flags disabled by default | **OPEN** | Migrations `0002`–`0020` remain unapplied; `.env.example:55-57` defaults `AUTH_EMAIL_VERIFICATION_ENABLED`, `AUTH_SMS_OTP_ENABLED`, and `AUTH_EMAIL_PASSWORD_RESET_ENABLED` to `"false"`. |
| **Passed Controls (§5)** | Invitation-only onboarding, CLI-only Super Admin bootstrap, parameterized Drizzle queries, org/property isolation, append-only expense ledger | **FIXED_IN_WORKING_TREE** / Preserved | Preserved in working tree; `src/server/expenseLedger.ts` implements append-only `expense_adjustments` (`CORRECTION` / single `REVERSAL`) with `FOR UPDATE`, idempotency keys, and `recordAuditTx`. |

---

## 3. Complete Findings Tracker (Phases 1–9)

### SEC-01 (Phase 1): Password Reset & Account OTP Hashing, Dispatch, and Lookup Hardening

1. **Finding:** `SEC-01` — 6-digit password-reset and account OTPs use unkeyed SHA-256 (`hashToken`), incomplete OTP dispatch, and non-deterministic phone lookup
2. **Severity:** `P1 High`
3. **Affected files:**
   - `src/lib/security.ts:215-240` (`generateSixDigitOtp`, `hashToken`, `verifyTokenHash`)
   - `src/server/routes/auth.ts:260-385` (`/verify-otp`), `387-654` (`/forgot-password`, `/reset-password`), `948-978` (`/logout-all`)
   - `src/server/routes/account.ts:424-857` (`/email-change/*`, `/phone-change/*`), `1024-1053`
   - `src/server/otpGuard.ts:46-81` (`withLockedUser` identifier lookup)
   - `src/lib/otpPolicy.ts:1-69`, `src/lib/authPolicy.ts:21-23`
   - `src/db/schema.ts:172-189` (`users` OTP/reset/pending columns)
   - *(Separate, already hardened)* `src/server/pricing/pricingPublicationOtp.ts:276-344` (`computePricingOtpHash`)
4. **Root cause:** `hashToken` (`crypto.createHash('sha256')`) is unsalted and unkeyed; a leaked database dump allows trivial offline precomputation of all `10^6` 6-digit codes. Additionally: (a) `generateSixDigitOtp` uses `crypto.randomInt(100000, 999999)` (excluding `000000`–`099999` and `999999`); (b) `otpGuard.withLockedUser` queries `or(eq(email, ...), eq(phone, ...)).limit(1)` without `ORDER BY`, even though `users.phone` is non-unique (`schema.ts:196`); (c) `account.ts` stores `pendingEmailCodeHash` / `pendingPhoneCodeHash` without sending any email/SMS when flags are `true`, and no route issues `users.otpCodeHash`; (d) `revokeAllUserSessions` at `auth.ts:632` executes outside `withLockedUser` tx.
5. **Proposed remediation:**
   - Introduce a dedicated `PGDESK_RESET_OTP_HMAC_KEY` secret (strictly separate from `SESSION_SECRET`; required in production when reset/OTP features are enabled) and versioned context-bound HMAC-SHA-256 helpers (`hashOtpCode` / `verifyOtpCode` binding `version + purpose + userId + normalizedTarget + otp`) with `timingSafeEqual`.
   - Reject malformed digests and legacy plain SHA-256 digests with **no legacy SHA fallback**; invalidate any in-flight legacy reset codes on cutover (prepared SQL/maintenance plan for review, not executed).
   - Fix `generateSixDigitOtp` to `crypto.randomInt(0, 1_000_000).toString().padStart(6, '0')`.
   - Scope changes to password-reset OTP (`auth.ts`) and explicitly document/harmonize shared `hashToken` usage in `account.ts` (`/email-change`, `/phone-change`) & `/verify-otp` without altering `createInvitationToken` (256-bit), password hashing (`scrypt`), or session tokens (`signSessionToken`).
   - Make `otpGuard.ts` email/phone lookup deterministic (exact email priority or unambiguous single-account rule) and execute `revokeAllUserSessions` inside the transaction in `auth.ts:632`.
   - Wire `sendTransactionalEmail` + rollback on failure in `account.ts` `/email-change/request` (or keep `AUTH_EMAIL_VERIFICATION_ENABLED` / `AUTH_SMS_OTP_ENABLED` disabled until SMS/OTP issuance is complete).
   - **Backward-compatibility note:** Switching to HMAC-SHA-256 invalidates any active 15-min OTP issued before cutover (acceptable; OTP flags currently default to `false`).
6. **Dependencies:**
   - Callers of `hashToken` / `verifyTokenHash`: `auth.ts` (OTP), `account.ts` (email/phone change OTP), `invitations.ts` (high-entropy 256-bit tokens — keep unchanged), `security.ts:187` (`checkRateLimit` bucket key).
   - Env vars: new `PGDESK_RESET_OTP_HMAC_KEY` (and `PRICING_OTP_SECRET` documentation), `AUTH_EMAIL_PASSWORD_RESET_ENABLED`, `AUTH_EMAIL_VERIFICATION_ENABLED`, `AUTH_SMS_OTP_ENABLED`.
   - Migrations: depends on `0014_smiling_carmella_unuscione.sql` being applied on target DBs.
7. **Implementation status:** `HARDENED_FOR_PASSWORD_RESET` (Phase 1 `SEC-01` complete for `/forgot-password`, `/reset-password`, `otpGuard.ts`, `generateSixDigitOtp`, and `docs/security/OTP_SECURITY.md`; `/verify-otp` & `account.ts` email/phone change remain gated off at `"false"`).
   - Implemented in `src/lib/security.ts`: `generateSixDigitOtp()` fixed to full `000000`–`999999` range; `getResetOtpHmacKeyring()`, `hashPasswordResetOtp()`, and `verifyPasswordResetOtp()` using `PGDESK_RESET_OTP_HMAC_KEY` + optional rotation (`PGDESK_RESET_OTP_HMAC_KEY_ID`, `PGDESK_RESET_OTP_HMAC_KEYS`), strictly distinct from `SESSION_SECRET`, domain-separated over `pgdesk:otp:v1\0<keyId>\0<purpose>\0<userId>\0<otp>`, stored as `hmac-sha256:v1:<keyId>:<64-hex>`, verified with `crypto.timingSafeEqual` on 32-byte buffers, with zero legacy SHA-256 fallback.
   - Implemented in `src/server/routes/auth.ts`: `/forgot-password` and `/reset-password` fail closed with `503` on missing/weak/placeholder/`SESSION_SECRET`-colliding keys; `revokeAllUserSessions` executes atomically inside the `withLockedUser` transaction on `/reset-password` and `/logout-all`.
   - Implemented in `src/server/otpGuard.ts`: deterministic `ORDER BY id ASC FOR UPDATE` lookup with `selectOtpGuardUser()` (exact email first, single active user for phone, safe `null` on ambiguous multi-account phone match).
   - Documented in `docs/security/OTP_SECURITY.md` (including flow isolation and unexecuted SQL legacy reset-code invalidation plan) and placeholders added to `.env.example` & `.env.production.example`.
8. **Tests required:**
   - All Phase 1 unit & HTTP tests implemented and passing in `src/lib/security.test.ts` and `src/server/routes/authF2.http.test.ts`: correct OTP, incorrect OTP, wrong `userId`, wrong purpose, expired OTP, replayed OTP, replaced OTP, legacy 64-hex SHA-256 rejection, malformed digest rejection, missing/`SESSION_SECRET`-colliding key `503` fail-closed, key rotation (`k1` -> `k2`) & unknown `keyId` rejection, rate limits & lockout preservation, zero OTP/digest/secret leakage in logs/responses, deterministic duplicate-phone handling, and in-transaction `revokeAllUserSessions` atomicity.
9. **Remaining risks:**
   - `users.phone` remains non-unique in schema; multi-account phone sharing fails safely (`null`/generic response) for password reset until a product uniqueness/email-only rule is adopted.
   - `AUTH_SMS_OTP_ENABLED` and `AUTH_EMAIL_VERIFICATION_ENABLED` (`account.ts` `/email-change/*`, `/phone-change/*`, and `auth.ts` `/verify-otp`) still use `hashToken` and lack full email/SMS issuance wiring; they remain `"false"` by default and must not be enabled until upgraded and tested.
   - Pre-existing legacy `users.reset_token_hash` rows in live DBs will fail verification (no fallback); execute the review-only SQL invalidation plan in `docs/security/OTP_SECURITY.md` before enabling `AUTH_EMAIL_PASSWORD_RESET_ENABLED="true"`.
10. **Verification evidence:**
    - **Verified (Command Executed):**
      - `npm run lint` (`tsc --noEmit`) — exit `0` (0 errors).
      - `npx tsx --test src/lib/security.test.ts src/server/routes/authF2.http.test.ts` — exit `0` (`32` passed, `0` failed).
      - `npm run test:safe` — exit `0` (`424` passed, `0` failed, `0` skipped across 48 non-DB test files).
      - `npm run build` (`vite build`) — exit `0` (2,221 modules transformed).
    - **Not run:** Live DB lockout/rate-limit/SQL `FOR UPDATE` integration behavior (no DB connections per safety rules).

---

### SEC-02 (Phase 2): Private Document Encryption at Rest

1. **Finding:** `SEC-02` — Private uploaded documents (`KYC_DOCUMENT`, `PAYMENT_PROOF`, `OTHER`) were stored unencrypted in PostgreSQL (`content_base64`), local disk (`uploads/`), and Cloudflare R2
2. **Severity:** `P1 High`
3. **Affected files:**
   - `src/lib/encryption.ts` (`PGDENC` v1 binary envelope + keyring/wrapping helpers)
   - `src/lib/storage.ts` (post-validation `transformBuffer` hook across `local_db`, `local`, `r2`/`s3`, `gcs`)
   - `src/server/fileEncryption.ts` (per-org DEK provisioning, unwrapping, KEK rewrapping, org DEK rotation)
   - `src/server/routes/files.ts` (`/upload`, `/presign`, `/confirm`, `GET /:id`, `DELETE /:id`, `defaultFindLinkedAccessRecords`)
   - `src/lib/fileValidation.ts` (`PAYMENT_PROOF` `isPrivate: true`)
   - `src/db/schema.ts`, `drizzle/0021_smooth_moonstone.sql`, `drizzle/meta/0021_snapshot.json`, `drizzle/meta/_journal.json`
   - `.env.example`, `.env.production.example`, `docker-compose.yml`
   - `docs/security/ENCRYPTION_AND_KEY_MANAGEMENT.md`, `docs/DATA_PROTECTION.md`
4. **Root cause:** `src/lib/encryption.ts` was built as a standalone string-field primitive and never wired into `storage.ts`, `files.ts`, or `schema.ts`, and `PAYMENT_PROOF` had `isPrivate: false`.
5. **Remediation implemented (Stage 1) & remaining gate (Stage 2):**
   - **Stage 1 (IMPLEMENTED):**
     - Flipped `PAYMENT_PROOF.isPrivate` to `true` (`src/lib/fileValidation.ts`) and fixed `defaultFindLinkedAccessRecords` (`src/server/routes/files.ts`) so `payments.screenshotUrl` still resolves for assigned `MANAGER` / linked `TENANT` access even when `uploaded_files.tenantId` is `null`.
     - Added `PGDENC` v1 binary envelope (`AES-256-GCM`, 12-byte random IV, 16-byte tag, `uint32BE` keyVersion, AAD `pgdesk:file:v1:${organizationId}:${storageKey}:${category}:${keyVersion}`) in `src/lib/encryption.ts`.
     - Added post-validation `transformBuffer` hook in `src/lib/storage.ts` (overriding `contentBase64` with ciphertext in `local_db` and setting `ContentType: 'application/octet-stream'` in S3/R2/GCS while keeping plaintext `sizeBytes` and `mimeType`).
     - Added `organization_encryption_keys` table and `uploaded_files.encryption_version` / `encryption_key_version` columns + CHECKs/indexes in `src/db/schema.ts`, and generated additive static migration `drizzle/0021_smooth_moonstone.sql` via `npm run db:generate` (**NOT executed**).
     - Wired `src/server/fileEncryption.ts` and `src/server/routes/files.ts`: `/presign` returns `501` `PRIVATE_FILE_SERVER_UPLOAD_REQUIRED`, `/confirm` rejects `403`, `/upload` fails closed `503` on missing/invalid keyring and rolls back storage on DB insert error, `GET /:id` streams server-side with `Cache-Control: private, no-store` (never `302`/redirect) and supports controlled legacy `encryptionVersion = 0` reads while rejecting `PGDENC` magic bytes in `encryptionVersion = 0` blobs (`500`).
     - Added `PGDESK_ENCRYPTION_KEYS` and `PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION` placeholders to `.env.example`, `.env.production.example`, and `docker-compose.yml`.
   - **Stage 2 (NOT APPROVED / PAUSED):** Executing migration `0021_smooth_moonstone.sql` against PostgreSQL and running the resumable legacy plaintext re-encryption job (`encryption_version = 0` -> `1`) + gated legacy plaintext cleanup remain blocked pending explicit approval.
6. **Dependencies:**
   - Env vars: `PGDESK_ENCRYPTION_KEYS`, `PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION`.
   - Schema/migration: static `drizzle/0021_smooth_moonstone.sql` (unapplied).
   - Cross-phase: Phase 7 Backup & DR depends on Phase 2 key-recovery & encrypted-document restore design.
7. **Implementation status:** `STAGE_1_IMPLEMENTED_STAGE_2_AWAITING_APPROVAL` (Stage 1 complete; Stage 2 legacy migration & `0021_*` DB execution **NOT APPROVED / PAUSED**).
8. **Tests required:**
   - Stage 1 unit, storage, and mocked HTTP tests implemented and passing in `src/lib/encryption.test.ts`, `src/lib/fileValidation.test.ts`, `src/lib/storage.test.ts`, `src/server/routes/authorization.test.ts`, and `src/server/routes/files.http.test.ts` (43/43 tests pass). Stage 2 migration/resume/idempotency tests remain gated on Stage 2 approval.
9. **Remaining risks:**
   - Existing plaintext files in `uploads/org/1/payment_proof/*.png` and any pre-cutover DB `content_base64` rows remain `encryption_version = 0` until Stage 2 is approved and executed.
   - Migration `0021_smooth_moonstone.sql` and `organization_encryption_keys` PostgreSQL `FOR UPDATE` / `ON CONFLICT DO NOTHING` SQL behavior remain unverified against live PostgreSQL until migration execution is authorized.
   - Key loss permanently renders encrypted documents unrecoverable without off-site key escrow (`SEC-07`).
10. **Verification evidence:**
    - **Verified (Command Executed):**
      - `npm run lint` (`tsc --noEmit`) — exit `0` (0 errors).
      - `npx tsx --test src/lib/encryption.test.ts src/lib/fileValidation.test.ts src/lib/storage.test.ts src/server/routes/authorization.test.ts src/server/routes/files.http.test.ts` — exit `0` (`43` passed, `0` failed).
      - `npm run test:safe` — exit `0` (`434` passed, `0` failed, `0` skipped across 48 non-DB test files).
      - `npm run build` (`vite build`) — exit `0` (2,221 modules transformed).
      - `npm run db:generate` — generated `drizzle/0021_smooth_moonstone.sql` (additive DDL only).
    - **Not run:** `npm run db:migrate`, live PostgreSQL tests (`*.integration.test.ts`), and Stage 2 legacy migration.

---

### SEC-03 (Phase 3): PostgreSQL TLS Enforcement

1. **Finding:** `SEC-03` — Legacy `SQL_HOST` connection path hardcodes `ssl: false` in runtime and migration configs
2. **Severity:** `P2 Medium`
3. **Affected files:**
   - `src/db/connection.ts` (`parseDatabaseUrl`, `getDatabasePoolConfig`, `getMigrationDatabaseCredentials`, `validateDatabaseTlsConfiguration`, `isLoopbackHost`)
   - `src/db/index.ts` (`createPool`, sanitized `pool.on('error', ...)` logging)
   - `src/db/drizzle.config.ts` (delegated `dbCredentials` to `getMigrationDatabaseCredentials`)
   - `server.ts` (`validateDatabaseTlsConfiguration()` in `startServer()`)
   - `docker-compose.yml` (`db` TLS `-c ssl=on`, `./deploy/postgres/certs` mount; `app` and `migrate` `PG_SSL_CA_FILE` + `ca.crt` `:ro` mount)
   - `.env.example`, `.env.production.example`, `docs/DEPLOYMENT_ORACLE_CLOUD.md`, `docs/security/DATABASE_TLS.md`
   - `src/db/connection.test.ts`, `package.json`
   - *(Already hardened reference)* `src/db/authTestDatabase.ts:109-138`
4. **Root cause:** While `DATABASE_URL` strips `ssl*` query params and enforces `ssl: { rejectUnauthorized: true }`, the `else` branch for `SQL_HOST` in `connection.ts:64` and `drizzle.config.ts:36` unconditionally set `ssl: false` regardless of `NODE_ENV` or whether `SQL_HOST` was remote, and `docker-compose.yml` ran PostgreSQL without TLS.
5. **Remediation implemented:**
   - **Zero insecure production bypasses (`src/db/connection.ts`):** When `NODE_ENV === 'production'`, all PostgreSQL connections (`DATABASE_URL` and `SQL_HOST`) enforce verified TLS (`{ rejectUnauthorized: true }` or `{ rejectUnauthorized: true, ca }`). Rejects `PGSSLMODE` (`disable`/`allow`/`prefer`/`no-verify`), `NODE_TLS_REJECT_UNAUTHORIZED=0`, `SQL_SSL`/`SQL_SSL_MODE` disable values, and any truthy `SQL_ALLOW_INSECURE_*` override without leaking credentials or PEM bytes.
   - **`DATABASE_URL` & `SQL_HOST` parity:** `parseDatabaseUrl` continues stripping `ssl*` query params (`ssl`, `sslmode`, `sslcert`, `sslkey`, `sslrootcert`); IPv6 bracketed hostnames (`[::1]`) normalize cleanly for `drizzle.config.ts`. `SQL_HOST` supports optional `SQL_PORT` (`1..65535`, default `5432`) and enforces verified TLS whenever `NODE_ENV === 'production'`, `!isLoopbackHost(host)`, `PG_SSL_CA`/`PG_SSL_CA_FILE` is set, or strict SSL mode (`verify-full`/`require`) is requested. Non-production loopback hosts (`localhost`, `localhost.`, `127.0.0.0/8`, `::1`, `[::1]`, `::ffff:127.x.x.x`) retain `ssl: false` only when no CA or strict SSL mode is configured.
   - **Custom CA support:** Supports inline `PG_SSL_CA` (normalizing `\n`) or `PG_SSL_CA_FILE`, validating PEM X.509 certificates via `X509Certificate` and `tls.createSecureContext({ ca })` and rejecting simultaneous configuration, unreadable files, or invalid PEMs.
   - **Migration & pool parity (`src/db/drizzle.config.ts`, `src/db/index.ts`, `server.ts`):** `drizzle.config.ts` delegates to `getMigrationDatabaseCredentials(process.env)` preserving strict `SQL_ADMIN_USER`/`SQL_ADMIN_PASSWORD` requirements; `src/db/index.ts` sanitizes idle pool error logs (`{ name, code, message }`); `server.ts` executes `validateDatabaseTlsConfiguration()` inside `startServer()`.
   - **Docker Compose & documentation:** `docker-compose.yml` configures PostgreSQL `ssl=on` (`./deploy/postgres/certs:/etc/postgresql/certs:ro`) and passes `PG_SSL_CA_FILE=/etc/postgresql/certs/ca.crt` (mounting only `ca.crt:ro`) to `app` and `migrate`. Documented in `docs/DEPLOYMENT_ORACLE_CLOUD.md` and `docs/security/DATABASE_TLS.md` with placeholders in `.env.example` and `.env.production.example`.
6. **Dependencies:**
   - Callers: `src/db/index.ts`, `src/db/drizzle.config.ts`, `server.ts`, `src/db/authTestDatabase.test.ts`, `docker-compose.yml`.
7. **Implementation status:** `HARDENED_VERIFIED_TLS` (Phase 3 `SEC-03` complete).
8. **Tests implemented:**
   - `src/db/connection.test.ts` (registered in `package.json` `test` and `test:safe`): `DATABASE_URL` param stripping & verified TLS, remote/production `SQL_HOST` TLS enforcement, non-prod loopback compatibility, `SQL_PORT` validation, `PG_SSL_CA`/`PG_SSL_CA_FILE` validation, production bypass rejections, `getMigrationDatabaseCredentials` + `drizzle.config.ts` parity, secret redaction, and 4 real `pg.Pool` TLS handshake tests against an ephemeral in-process Node `net` + `tls` PostgreSQL wire-protocol mock server (`'N'` plaintext fail-closed, untrusted self-signed cert rejection, SAN mismatch rejection, and trusted CA `PG_SSL_CA`/`PG_SSL_CA_FILE` handshake + `StartupMessage`).
9. **Remaining risks:**
   - Docker Compose TLS runtime startup (`docker compose up`) was not executed in this environment because Docker is not installed/configured here; VM operators must provision `./deploy/postgres/certs/` per `docs/DEPLOYMENT_ORACLE_CLOUD.md` before boot.
   - Eager pool creation in `src/db/index.ts` remains a coupling point for unit tests.
10. **Verification evidence:**
    - **Verified (Command Executed):**
      - `npm run lint` (`tsc --noEmit`) — exit `0` (0 errors).
      - `npx tsx --test src/db/connection.test.ts src/db/authTestDatabase.test.ts` — exit `0` (`29` passed, `0` failed).
      - `npm run test:safe` — exit `0` (`446` passed, `0` failed, `0` skipped across 49 non-DB test files).
      - `npx tsx tests/e2e/run-e2e.ts --include-smoke` — exit `0` (`2` passed, `0` failed).
      - `npm run build` (`vite build`) — exit `0` (2,221 modules transformed).
    - **Not run:** `npm run db:migrate`, live PostgreSQL integration tests (`*.integration.test.ts`), Docker Compose runtime, and Phase 2 Stage 2 (`PAUSED / NOT AUTHORIZED`).

---

### SEC-04 (Phase 4): Audit Metadata PII Redaction & Error Log Sanitization

1. **Finding:** `SEC-04` — Audit metadata retains cleartext PII/payment identifiers, 5 code paths bypass `sanitizeAuditMetadata`, and ~90 catch blocks log raw `Error` objects
2. **Severity:** `P2 Medium`
3. **Affected files:**
   - `src/server/audit.ts:21-161` (`sanitizeAuditMetadata`, `recordAuditTx`, `logAudit`)
   - Direct `schema.auditLogs` inserts bypassing `sanitizeAuditMetadata`: `src/server/invitations.ts:76-85, 115-124, 274-283, 316-325, 350-359`, `src/server/routes/account.ts:921-934`, `src/server/routes/cron.ts:105-117`, `scripts/bootstrap-platform-admin.ts:72-81`, `src/db/seed.ts:745-754`
   - PII/payment leaks in callers: `adminAuth.ts:213-222` (`targetEmail`), `auth.ts:358-364, 637-643` (`email`), `account.ts:510-516, 630-636, 725-731, 844-850` (`newEmail`, `newPhone`), `billing.ts:597-603` (`reference`), `operations.ts:965-976` (`upiId`, `gstin`), `tenants.ts:490-503` (`name`), `files.ts:771-780` (`storageKey`), `properties.ts:300-306, 375-381, 423-429` (`name`)
   - Audit API read: `src/server/routes/operations.ts:866-874, 909` (`GET /api/settings` returns raw `auditLogs`)
   - Raw `console.error(..., err)` sites (~90 catch blocks across `src/server/routes/*.ts`, `src/server/audit.ts:159`, `src/db/index.ts:19`)
   - `src/db/schema.ts:857-877` (`audit_logs` stores `actorName`, `metadata`)
4. **Root cause:** `sanitizeAuditMetadata` uses a secret/auth-key denylist (`SENSITIVE_KEY_EXACT`, `isSensitiveAuditKey`) rather than an allowlist + PII redaction/masking policy. Five callers insert directly into `schema.auditLogs`, and route `catch` handlers pass raw `err` objects (which can contain SQL bound parameters, stack traces, or payload snippets) directly to `console.error`.
5. **Proposed remediation:**
   - Replace/augment denylist in `src/server/audit.ts` with an **explicit action/field allowlist** + recursive PII/payment redaction/masking/tokenization (emails, phones, UPI IDs, UTRs/references, GSTINs, personal names, filenames/storage keys) while strictly preserving financial amounts (`amount`, `amountDelta`, `targetAmount`, `invoiceId`, `adjustmentId`, `originalPaymentId`, `method`, `gstRatePct`).
   - Route all 5 direct `schema.auditLogs` insert sites through `recordAuditTx` / `sanitizeAuditMetadata`.
   - Update callers (`adminAuth.ts`, `auth.ts`, `account.ts`, `billing.ts`, `operations.ts`, `tenants.ts`, `files.ts`, `properties.ts`) to emit safe IDs/masked/tokenized metadata and sanitize `GET /api/settings` `auditLogs` responses (including legacy rows on read).
   - Introduce a centralized `logServerError(context, err, requestId?)` helper (matching `server.ts:94-100` sanitized `{ requestId, name, code }` format) and replace raw `console.error(..., err)` calls across routes and DB pool error listeners.
   - **Backward-compatibility note:** Existing `audit_logs` rows in PostgreSQL already hold cleartext PII in `metadata` and `actorName`; redacting on read in `GET /api/settings` protects API consumers without mutating historical accounting records (any historical DB scrub requires a separate approved maintenance plan).
6. **Dependencies:**
   - Callers: all 14+ route files, `expenseLedger.ts`, `pricingVersionDrafts.ts`, `pricingPublicationOtp.ts`, `invitations.ts`, `bootstrap-platform-admin.ts`, `seed.ts`.
   - Frontend: `SettingsPage.tsx:79, 634-644` (consumes `GET /api/settings` `auditLogs` — renders `action`, `actorName`, `actorRole`, `entityType`, `createdAt`).
7. **Implementation status:** `PARTIALLY_HARDENED` (Secret denylist and prototype-pollution protection exist; PII/payment allowlist, direct-insert consolidation, and error-logger sanitization are `OPEN`).
8. **Tests required:**
   - Email, phone, UPI ID, UTR/payment reference, GSTIN, nested object/array redaction; unexpected metadata key stripping; preservation of accounting amounts (`amount`, `amountDelta`, `targetAmount`); all 5 former direct-insert paths covered; sanitized error logger output (no stack/bound params/secrets); `GET /api/settings` response redaction.
9. **Remaining risks:**
   - `audit_logs.actorName` is a dedicated schema column populated with user display names (`SettingsPage.tsx` displays it); scrubbing historical DB rows requires explicit maintenance approval.
   - `GET /api/account` returns `userAgent` and `ipAddress` from `user_sessions` (`account.ts:230-238`) intentionally for session management UI.
10. **Verification evidence:**
    - **Statically verified:** Directly read `src/server/audit.ts:1-161` and `server.ts:94-106`; route callers & ~90 `console.error` sites traced in `teamwork_explorer_p0_2`.

---

### SEC-05 (Phase 5): Password Policy Hardening

1. **Finding:** `SEC-05` — Password creation/reset/admin-reset allows 6-character weak passwords and `loginSchema`/`currentPassword` lack upper length bounds before `scryptSync`
2. **Severity:** `P2 Medium`
3. **Affected files:**
   - `src/lib/validation.ts:12-15` (`loginSchema`: `min(4)`, no `.max()`), `380-383` (`invitationAcceptSchema`: `min(6).max(100)`), `408-412` (`resetPasswordSchema`: `min(6).max(100)`), `430-468` (`changePasswordSchema`, `setOrResetPasswordSchema`, `requestEmailChangeSchema`, `requestPhoneChangeSchema`: `min(6).max(100)` and `currentPassword` without `.max()`), `481-483` (`adminResetPasswordSchema`: `min(6).max(100)`)
   - `src/lib/security.ts:65-83` (`hashPassword`, `verifyPassword` using `scryptSync`)
   - `src/lib/studentPortalHelpers.ts:194-216` (`validatePasswordChangeInput`: `6..100`)
   - Frontend forms: `src/pages/LoginPage.tsx:68-81, 315-333, 482-500`, `src/pages/AcceptInvitationPage.tsx:22-29, 78-103`, `src/components/account/AccountSettingsPanel.tsx:289-327, 817-868`, `src/pages/dashboard/SettingsPage.tsx:179-206, 835-866`
   - `scripts/bootstrap-platform-admin.ts:21` (already `12..100`)
   - `src/db/seed.ts:91` (demo password `'demo1234'`)
4. **Root cause:** All application password-creation/update schemas enforce only `min(6).max(100)` with no common-password screening, and `loginSchema` / `currentPassword` fields omit `.max()`, allowing up to 8 MB JSON payloads to hit synchronous `crypto.scryptSync`.
5. **Proposed remediation:**
   - Create a shared `src/lib/passwordPolicy.ts` module enforcing **minimum 12 characters** (or documented compatibility-analyzed minimum >= 12 per §8), max **100** (or **128**) characters, Unicode-safe handling, and screening against common/compromised passwords and account identifiers (email/phone) without arbitrary composition rules.
   - Apply the new policy across ALL password creation/change/reset schemas (`invitationAcceptSchema`, `resetPasswordSchema`, `changePasswordSchema`, `setOrResetPasswordSchema`, `adminResetPasswordSchema`), `validatePasswordChangeInput`, and UI forms (`AcceptInvitationPage.tsx`, `LoginPage.tsx`, `AccountSettingsPanel.tsx`, `SettingsPage.tsx`).
   - Add a generous `.max(128)` (or `.max(256)`) DoS bound to `loginSchema.password` and all `currentPassword` fields **without** applying the new min-length/common-password rules to `loginSchema` or `verifyPassword`.
   - Preserve salted `scrypt` hashing in `hashPassword` / `verifyPassword` (and if `scrypt` cost is upgraded, keep `verifyPassword` backward-compatible with legacy `${salt}:${hex}` hashes).
   - **Backward-compatibility note:** Existing users (including accounts created under `min(6)` and demo `'demo1234'`) continue to authenticate seamlessly; the hardened policy applies to new accounts, password resets, admin resets, and password changes (documented explicitly).
6. **Dependencies:**
   - Shared across backend (`validation.ts`, `auth.ts`, `account.ts`, `adminAuth.ts`, `invitations.ts`) and frontend (`LoginPage`, `AcceptInvitationPage`, `AccountSettingsPanel`, `SettingsPage`, `studentPortalHelpers.ts`).
   - Independent of Phase 1/2/3/4; follow §15 order (after Phase 4).
7. **Implementation status:** `OPEN`
8. **Tests required:**
   - Minimum length (>= 12), maximum length (DoS payload rejection on login & change), common password rejection, Unicode passphrases, invitation accept, reset password, change password, admin reset, legacy `min(6)` / `'demo1234'` login compatibility, `scrypt` hash/verify round-trip and timing-safe check.
9. **Remaining risks:**
   - Existing accounts with weak 6-character passwords remain valid until those users change or reset their passwords (unless an optional forced-reset flag is later introduced).
   - `crypto.scryptSync` remains synchronous on the event loop; bounding input length + existing rate limits mitigates CPU DoS.
10. **Verification evidence:**
    - **Statically verified:** Directly read `src/lib/security.ts:65-83` and traced validation/UI callers via `teamwork_explorer_p0_1`.
    - **Verified (Command Executed):** Existing `studentPortalHelpers.test.ts` and `security.test.ts` pass in `npm run test:safe`.

---

### SEC-06 (Phase 6): Upload Lifecycle & Orphaned `READY` File Cleanup

1. **Finding:** `SEC-06` — Orphaned `READY` uploads accumulate indefinitely, several upload flows omit `tenantId` linking, and storage delete failures still mark DB rows `DELETED`
2. **Severity:** `P3 Low`
3. **Affected files:**
   - `src/server/routes/files.ts:246-298` (`cleanupExpiredUploads`), `387-498`, `500-646`, `726-787` (`DELETE /:id`)
   - `src/server/routes/cron.ts:58-70, 124` (`cleanup-uploads`, `daily-billing`)
   - `src/server/routes/account.ts:260-291` (`PATCH /account/profile` — `photoUrl`, no link)
   - `src/server/routes/tenantPortal.ts:349-376, 454-465` (`PATCH /tenant/profile` — `photoUrl` unlinked; replacement clears `tenantId = null`)
   - `src/server/routes/operations.ts:182-204` (`POST /complaints` — `photoUrl`, no `tenantId` link)
   - `src/server/routes/properties.ts:233-238, 344-349` (`POST/PATCH /properties` — `photos[]`, no FK on `uploaded_files`)
   - `src/server/routes/tenants.ts:758-839` (`PATCH /tenants/:id` — replacement clears `tenantId = null` without deleting)
   - `src/db/schema.ts:986-1018` (`uploaded_files`)
   - `docs/FILE_UPLOAD_LIFECYCLE.md:1-7`
   - Duplicate dead upload code: `src/components/FileUploadField.tsx`, `src/lib/fileUploadClient.ts`
4. **Root cause:** `cleanupExpiredUploads` only queries `status = 'PENDING_UPLOAD'` with `expiresAt < now` (`.limit(100)`). Ambiguous save failures and replaced attachments leave `READY` rows unreferenced (`tenantId = null`), while `users.photoUrl`, `properties.photos[]`, `operations.ts` complaints, and `tenantPortal.ts` avatars legitimately have `uploaded_files.tenantId = null`. Furthermore, `DELETE /api/files/:id` and `cleanupExpiredUploads` set `status = 'DELETED'` even if `storage.deleteObject` throws, stranding objects in R2/disk.
5. **Proposed remediation:**
   - Implement a canonical organization-scoped reference scanner across ALL attachment columns: `tenants.idDocumentUrl`, `tenants.photoUrl`, `users.photoUrl`, `complaints.photoUrl`, `payments.screenshotUrl`, `properties.photos`, and `organizations.logoUrl`.
   - Fix `DELETE /api/files/:id` and `cleanupExpiredUploads` so DB deletion (`status = 'DELETED'`) only finalizes after confirmed storage deletion (or tracks `DELETE_PENDING` for retry), remove the 100-row stall via bounded batching, and guard `DELETE /api/files/:id` against deleting actively referenced `READY` files.
   - Add conservative, idempotent `reconcileOrphanedReadyUploads` (organization-scoped, age > conservative grace period e.g. 24–72h, immediate pre-delete reference & ownership recheck in transaction/lock, zero private file data in cleanup logs).
   - Link `tenantId` on `tenantPortal.ts` `photoUrl` / `operations.ts` complaint photos where applicable, and clean up or align unused duplicate `src/components/FileUploadField.tsx` / `src/lib/fileUploadClient.ts`.
   - **Backward-compatibility note (CRITICAL):** Naive cleanup checking only `uploaded_files.tenantId IS NULL` would **destroy live user avatars, property photos, and owner-created complaint photos**. Multi-table URL/ID scanning + grace period is mandatory.
6. **Dependencies:**
   - Depends on Phase 2 if private-file metadata/storage behavior changes in `files.ts` / `storage.ts`.
   - Triggered by `POST /api/cron/cleanup-uploads` and `POST /api/cron/daily-billing` (`src/server/routes/cron.ts`).
7. **Implementation status:** `OPEN`
8. **Tests required:**
   - Expired `PENDING_UPLOAD` (>100 rows); orphaned `READY` cleanup after grace window; retention of `READY` files referenced by `users.photoUrl`, `properties.photos`, `complaints.photoUrl`, `payments.screenshotUrl`, `tenants.idDocumentUrl`/`photoUrl`, `organizations.logoUrl`; concurrent attach-vs-cleanup race; repeated/idempotent runs; org isolation; storage delete failure retry; DB failure rollback.
9. **Remaining risks:**
   - If a future feature adds a new file-URL column without registering it in the canonical reference scanner, orphan cleanup could delete files for that feature. Enforce a single centralized reference registry.
10. **Verification evidence:**
    - **Statically verified:** Directly read `docs/FILE_UPLOAD_LIFECYCLE.md:1-7`; lifecycle/callers traced in `teamwork_explorer_p0_2`.
    - **Verified (Command Executed):** `files.http.test.ts`, `fileUpload.test.ts`, `fileUploadClient.test.ts` pass in `npm run test:safe`.

---

### SEC-07 (Phase 7): Backup, Key Recovery & Disaster Recovery

1. **Finding:** `SEC-07` — No executable backup/restore tooling, off-site encrypted backup pipeline, key-escrow runbook, or verified restore drill exists
2. **Severity:** `Release Gate` (Mandatory production release gate)
3. **Affected files:**
   - `docs/DATA_PROTECTION.md:17-44` (policy & manual procedure only)
   - `docs/DEPLOYMENT_ORACLE_CLOUD.md`
   - `docker-compose.yml:1-132` (`postgres_data`, `pgdesk_uploads` volumes without backup service/mount)
   - `package.json`, `scripts/`, `deploy/` (no backup/restore scripts present)
4. **Root cause:** Recovery procedures were documented in markdown (`docs/DATA_PROTECTION.md`) without implementing automated backup scripts, encryption/checksum manifests, off-site replication, monitoring/alerting hooks, key-recovery documentation (`PGDESK_ENCRYPTION_KEYS`, `PGDESK_RESET_OTP_HMAC_KEY`, `SESSION_SECRET`), or an isolated restore drill.
5. **Proposed remediation:**
   - Implement reproducible, non-destructive backup and restore-verification scripts (refusing to target production/Neon, producing custom-format encrypted `pg_dump` + checksums + coordinated upload/R2 snapshot manifests).
   - Create `docs/security/BACKUP_AND_RESTORE.md` (consolidating `docs/DATA_PROTECTION.md` recovery policy) defining realistic RPO/RTO, retention, monitoring/alerting, key-recovery procedure, and DB/document consistency reconciliation.
   - **Restore Drill Gate:** Execute an isolated restore drill ONLY when an explicitly approved disposable target and backup infrastructure are available; otherwise keep the drill explicitly marked **`BLOCKED`** with exact missing prerequisites.
6. **Dependencies:**
   - Depends on Phase 1 (`PGDESK_RESET_OTP_HMAC_KEY`) and Phase 2 (`PGDESK_ENCRYPTION_KEYS`, encrypted file format) so key recovery and decrypted-document verification are covered end-to-end.
7. **Implementation status:** `OPEN` (Live restore drill is `BLOCKED` pending authorized disposable DB/storage target & backup infrastructure).
8. **Tests required:**
   - Backup/restore script validation tests (refusal to run against prod/Neon, checksum verification, non-empty archive check, dry-run validation) + isolated restore drill evidence (DB, uploads, key recovery, decryption, org/tenant/financial consistency, app boot).
9. **Remaining risks:**
   - Until an isolated restore drill succeeds against real backups, RPO/RTO targets (`<= 24h` / `<= 4h`) remain unverified operational goals.
10. **Verification evidence:**
    - **Statically verified:** Directly read `docs/DATA_PROTECTION.md:17-44` and `docker-compose.yml:130-132` confirming no automated backup job or verified restore exists.

---

### SEC-08 (Phase 8): Security Regression & Integration Testing Coverage

1. **Finding:** `SEC-08` — Database integration tests are unexecuted in this environment, E2E security tiers `tier1`–`tier4` do not exist, and `billing.ts` uses best-effort `logAudit` outside payment transactions
2. **Severity:** `Release Gate` (Mandatory)
3. **Affected files:**
   - `package.json:16-17` (`test` vs `test:safe`)
   - 5 excluded DB integration tests: `src/server/invitations.integration.test.ts`, `src/server/roomCapacity.integration.test.ts`, `src/server/logbookSetup.integration.test.ts`, `src/server/routes/expenses.integration.test.ts`, `src/server/pricing/pricingVersions.integration.test.ts`
   - `tests/e2e/run-e2e.ts`, `tests/e2e/harness/harness.smoke.e2e.test.ts` (only smoke test exists; `tier1`–`tier4` absent)
   - `src/server/routes/billing.ts:331-337, 456-462, 597-603, 737-743` (uses best-effort `logAudit` outside tx rather than `recordAuditTx` inside payment tx)
   - `src/server/expenseLedger.ts` (already uses `recordAuditTx` + `FOR UPDATE` + idempotency)
   - `src/middleware/subscription.ts`, `src/lib/entitlements.ts:1` (`SUBSCRIPTIONS_ENABLED = false`)
4. **Root cause:** Safe-mode unit/HTTP tests run with mocked/stubbed DBs; the 5 PostgreSQL integration tests require `PGDESK_AUTH_TEST_DATABASE_URL` and applied migrations `0002`–`0020`, and several security regression matrices (cross-org IDOR, post-hardening OTP/encryption/TLS/PII/password/cleanup end-to-end flows) need verification after Phases 1–7. Additionally, `billing.ts` records payment/reversal audit entries best-effort after commit instead of transactionally via `recordAuditTx`.
5. **Proposed remediation:**
   - Execute full safe suite + phase-specific security regression tests after Phases 1–7, evaluate converting `billing.ts` `logAudit` calls to `recordAuditTx` inside payment transactions (without altering financial amounts or append-only expense logic), and build/run non-DB E2E security coverage where appropriate.
   - Report the 5 PostgreSQL integration tests honestly as `NOT RUN` (or run only against a verified isolated `*_test` database with explicit authorization).
6. **Dependencies:**
   - Must run after Phases 1–7 are implemented.
   - DB integration tests depend on an explicitly authorized isolated `pgmantra_auth_test` DB with migrations `0002`–`0020` applied.
7. **Implementation status:** `PARTIALLY_HARDENED` (`417` safe tests pass at baseline; DB integration tests `NOT RUN`; post-hardening regression suites `OPEN`).
8. **Tests required:**
   - All existing `test:safe` tests + Phase 1–7 unit/HTTP tests + cross-org/role/tenant IDOR regression matrix + financial integrity & `recordAuditTx` tests + TypeScript/build + isolated DB integration tests (when authorized).
9. **Remaining risks:**
   - SQL constraints, triggers, row-level `FOR UPDATE` concurrency, `rate_limit_buckets` UTC behavior, and Drizzle migrations `0002`–`0020` remain unverified against live PostgreSQL until the isolated test DB stage is authorized and run.
10. **Verification evidence:**
    - **Verified (Command Executed):** `npm run test:safe` (`417` passed, `0` failed, `0` skipped across 48 files); `npm run lint` (`0` errors); `npm run build` (`vite build` succeeded).
    - **Not run:** 5 `*.integration.test.ts` files and `tests/e2e/run-e2e.ts`.

---

### SEC-09 (Phase 9): Deployment & Environment Configuration Hardening

1. **Finding:** `SEC-09` — Production startup lacks fail-closed validation for security secrets/URLs/storage mode, and `.env*.example` omits critical hardening variables
2. **Severity:** `Release Gate` (Mandatory)
3. **Affected files:**
   - `server.ts:29-54` (`startServer` startup validation)
   - `src/lib/security.ts:39-63` (`validateSessionSecret` checks `SESSION_SECRET` and `ENABLE_DEMO_MODE` only)
   - `src/lib/storage.ts:890` (`local_db` default storage provider)
   - `docker-compose.yml:2-132`, `Dockerfile:1-36`, `deploy/nginx/default.conf.template:1-42`
   - `.env.example:1-96`, `.env.production.example:1-34`
4. **Root cause:** `server.ts` only calls `validateSessionSecret()` and checks `PORT` at boot. Missing or invalid `PGDESK_RESET_OTP_HMAC_KEY`, `PGDESK_ENCRYPTION_KEYS` / `PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION`, `PRICING_OTP_SECRET`, `APP_URL` (HTTPS requirement in prod), or accidental `STORAGE_PROVIDER=local_db` in production fail lazily at request time (or allow plaintext DB storage in prod) instead of failing closed at startup. `.env.example` and `.env.production.example` omit `PRICING_OTP_SECRET`, `PGDESK_ENCRYPTION_KEYS`, `PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION`, and `PGDESK_RESET_OTP_HMAC_KEY`, while `.env.example:87-89` still lists unused `ADMIN_RESET_SECRET` / `SUPABASE_*` comments.
5. **Proposed remediation:**
   - Add structured production startup validation in `server.ts` (preserving local dev/test usability): validate `SESSION_SECRET`, `ENABLE_DEMO_MODE !== 'true'`, database TLS posture (Phase 3), `APP_URL` HTTPS origin, `PGDESK_ENCRYPTION_KEYS` + active key version (Phase 2), `PGDESK_RESET_OTP_HMAC_KEY` when reset/OTP enabled (Phase 1), `PRICING_OTP_SECRET` (>= 32 chars in prod), and warn/block unsafe `STORAGE_PROVIDER=local_db` production fallback per policy.
   - Update `.env.example` and `.env.production.example` with placeholder variable names only, update `docker-compose.yml` environment wiring cleanly, and create `docs/security/PRODUCTION_SECURITY_CHECKLIST.md` + `docs/security/SECURITY_ARCHITECTURE.md`.
   - Also validate proxy topology assumptions (`trust proxy = 1` in `server.ts:33`) and document Nginx/Render requirements.
6. **Dependencies:**
   - Depends on Phases 1, 2, 3, and 7 so all final env var names and startup invariants are settled before finalizing startup checks and checklists.
7. **Implementation status:** `PARTIALLY_HARDENED` (`validateSessionSecret`, `PORT`, `trust proxy = 1`, Docker non-root/read-only/cap_drop exist; remaining startup guards and env templates are `OPEN`).
8. **Tests required:**
   - Startup configuration unit tests: missing/placeholder `SESSION_SECRET`, `ENABLE_DEMO_MODE=true` in prod, missing `PGDESK_ENCRYPTION_KEYS` / `PGDESK_RESET_OTP_HMAC_KEY` / `PRICING_OTP_SECRET`, insecure `SQL_HOST` in prod, insecure `APP_URL` in prod, dev/test fallback preservation, zero secret printing on startup errors.
9. **Remaining risks:**
   - `server.ts:33` (`trust proxy = 1`) still trusts 1 hop; direct exposure of port 3000 without Nginx/Render allows `X-Forwarded-For` spoofing.
   - `PRICING_OTP_SECRET` falls back to `getSessionSecret` in `pricingPublicationOtp.ts` if unset; should be separated/enforced in production.
10. **Verification evidence:**
    - **Statically verified:** Directly read `server.ts:29-54`, `.env.example:1-96`, `.env.production.example:1-34`, `docker-compose.yml:1-132`, `src/lib/security.ts:12-63`.

---

## 4. Dependency Map & Backward-Compatibility Risks

```
Phase 1 (OTP HMAC: PGDESK_RESET_OTP_HMAC_KEY)
  └─ security.ts (new hashOtpCode/verifyOtpCode) -> auth.ts (/forgot-password, /reset-password, /verify-otp), account.ts (/email-change, /phone-change)
  └─ Leaves untouched: invitations.ts (256-bit tokens), password scrypt, session tokens, pricingPublicationOtp.ts (already HMAC)

Phase 2 (Private Document Encryption: PGDESK_ENCRYPTION_KEYS) [STAGE 1 IMPLEMENTED / STAGE 2 GATED]
  └─ encryption.ts (PGDENC v1 AEAD) + schema.ts/0021_smooth_moonstone.sql -> storage.ts + fileEncryption.ts + files.ts
  └─ Disables direct R2 presigned PUT/GET redirects for isPrivate=true (KYC_DOCUMENT, PAYMENT_PROOF, OTHER)
  └─ Feeds Phase 6 (upload lifecycle/cleanup) & Phase 7 (key backup + encrypted restore)

Phase 3 (PostgreSQL TLS)
  └─ connection.ts + drizzle.config.ts <-> docker-compose.yml (app & migrate using SQL_HOST: db) & authTestDatabase.ts

Phase 4 (Audit PII Redaction & Error Logging)
  └─ audit.ts (allowlist + PII masking) -> 14+ route modules, expenseLedger.ts, pricing*, invitations.ts, cron.ts, seed.ts, bootstrap-platform-admin.ts
  └─ logServerError -> server.ts + ~90 catch blocks across routes

Phase 5 (Password Policy Hardening)
  └─ passwordPolicy.ts -> validation.ts (create/reset/change schemas + login/currentPassword .max()) -> UI forms

Phase 6 (Upload Lifecycle & Orphan Cleanup)
  └─ Canonical ref scanner (tenants, users, complaints, payments, properties, organizations) -> files.ts + cron.ts

Phase 7 (Backup & DR) -> depends on Phases 1 & 2 keys + Phase 6 consistency
Phase 8 (Regression Testing) -> depends on Phases 1–7
Phase 9 (Deployment & Config) -> depends on Phases 1–7 env/TLS/storage contracts
Phase 10 (Independent Security Review) -> inspects actual final code after Phases 1–9
```

### Key Backward-Compatibility Risks (Do Not Break)
1. **Unapplied Migrations (`0002`–`0020`):** Code expects columns/tables added in `0002`–`0020` (e.g., `users.*FailedAttempts`/`*LockedUntil` from `0014`, `pricing_publication_challenges` from `0019`, `expense_adjustments` from `0020`). Target DBs without these migrations will fail at runtime until explicitly migrated.
2. **Docker Compose `SQL_HOST: db` (`ssl: false`):** `docker-compose.yml` runs `postgres:16-alpine` without TLS over `internal: true` network `database`. Enforcing TLS blindly on all `SQL_HOST` hosts without an explicit internal-network opt-in or Postgres TLS certs will break `docker compose up` and `docker compose run --rm migrate`.
3. **Legacy `scrypt` Password Hashes & Weak/Demo Passwords:** Existing accounts (and non-prod demo `'demo1234'`) use `${salt}:${derived}` hashes created under `min(6)`. Strong password policy (`>= 12` chars, common-password screening) must apply ONLY to creation/change/reset flows — never to `loginSchema` min-length or `verifyPassword` (add `.max()` DoS bound only).
4. **Legacy Plaintext Documents (`local_db`, `local`, `r2`):** Pre-cutover `uploaded_files` rows lack encryption version/IV/tag metadata and may store plaintext in `content_base64`, `uploads/`, or R2. Downloads must support explicit legacy plaintext reads (for pre-cutover rows only, never on decryption failure of encrypted records) until an approved, verified, resumable migration completes.
5. **R2 Presigned Upload/Download Architecture:** `POST /api/files/confirm` currently validates magic bytes via `Range: bytes=0-15`, and `GET /api/files/:id` issues 302/JSON presigned R2 URLs. Private encrypted files cannot use plaintext byte-0 checks or direct browser R2 fetches; private files must be encrypted/decrypted server-side.
6. **`READY` Uploads With `tenantId = null`:** `users.photoUrl` (`account.ts`, `tenantPortal.ts`), `properties.photos[]` (`properties.ts`), `complaints.photoUrl` (`operations.ts`), and `organizations.logoUrl` point to `READY` `uploaded_files` rows whose `tenantId` is `null`. Orphan cleanup MUST scan all referencing tables and apply a retention grace period.
7. **Legacy `audit_logs` Rows:** Historical `audit_logs` rows contain cleartext emails, phones, `upiId`, `gstin`, `reference`, `name`, and `actorName`. Redact/project safely on read (`GET /api/settings`) without corrupting accounting fields.
8. **In-Flight OTPs on Phase 1 Cutover:** Moving from `hashToken` to keyed HMAC-SHA-256 invalidates any unconsumed 15-min reset OTPs issued prior to deployment (safe because TTL is 15 min and flags default `false`).

---

## 5. Phase Execution Order Checklist (§15)

| Order | Phase | Priority | Tracker ID | Status | Gate / Dependency Notes |
|---:|---|---|---|---|---|
| **0** | Repository and audit reassessment | Mandatory | — | **COMPLETE** | Baseline `lint` (0), `test:safe` (417/417), `build` (0) recorded; tracker created. |
| **1** | Password reset OTP HMAC (`PGDESK_RESET_OTP_HMAC_KEY`) | P1 | `SEC-01` | `HARDENED_FOR_PASSWORD_RESET` | Phase 1 complete (`/forgot-password`, `/reset-password`, `otpGuard.ts`, `docs/security/OTP_SECURITY.md`); `/verify-otp` & `account.ts` contact-change flags remain `"false"`. |
| **2** | Private document encryption architecture & implementation | P1 | `SEC-02` | `STAGE_1_IMPLEMENTED_STAGE_2_AWAITING_APPROVAL` | Stage 1 new-upload encryption (`KYC_DOCUMENT`, `PAYMENT_PROOF`, `OTHER`), env/docker placeholders, tests (43/43), and static `drizzle/0021_smooth_moonstone.sql` complete. **Stage 2 NOT APPROVED / PAUSED:** DB migration execution & legacy plaintext re-encryption/cleanup remain gated. |
| **3** | PostgreSQL TLS enforcement (`connection.ts`, `drizzle.config.ts`) | P2 | `SEC-03` | `HARDENED_VERIFIED_TLS` | Zero prod bypasses; `docker-compose.yml` `db` TLS + `PG_SSL_CA_FILE`, `docs/security/DATABASE_TLS.md`, `connection.test.ts` (446/446 safe tests pass). |
| **4** | Audit metadata PII redaction & error log sanitization | P2 | `SEC-04` | `OPEN` (`PARTIALLY_HARDENED` denylist) | Preserve all accounting amounts (`expenseLedger.ts`, `billing.ts`). |
| **5** | Password policy hardening (`>= 12` chars, `.max()` DoS cap) | P2 | `SEC-05` | `OPEN` | Preserve existing user & demo logins. |
| **6** | Upload lifecycle & orphan `READY` cleanup | P3 | `SEC-06` | `OPEN` | Must scan all 7 referencing columns/tables + grace period. |
| **7** | Backup and disaster recovery | Release Gate | `SEC-07` | `OPEN` (Drill `BLOCKED`) | Restore drill requires authorized disposable target & backup infra. |
| **8** | Security regression & integration testing | Mandatory | `SEC-08` | `OPEN` (`PARTIALLY_HARDENED`) | Run after Phases 1–7; DB integration tests require authorized isolated test DB. |
| **9** | Deployment & environment configuration review | Mandatory | `SEC-09` | `OPEN` (`PARTIALLY_HARDENED`) | Startup validation, `.env*.example`, `PRODUCTION_SECURITY_CHECKLIST.md`. |
| **10** | Independent security review | Mandatory | — | `OPEN` | Fresh code-level audit of final implementation (no self-rubber-stamp). |
