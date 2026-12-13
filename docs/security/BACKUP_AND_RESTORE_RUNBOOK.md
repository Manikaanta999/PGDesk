# PGMantra / PGDesk Backup, Restore & Key-Escrow Runbook (`P0.2a`)

**Document:** `docs/security/BACKUP_AND_RESTORE_RUNBOOK.md`  
**Related Docs:** `docs/DATA_PROTECTION.md`, `docs/security/ENCRYPTION_AND_KEY_MANAGEMENT.md`, `docker-compose.yml`  
**Tooling:** `scripts/backup-pgdesk.mjs`, `scripts/restore-pgdesk.mjs`, `scripts/backupRestoreLib.mjs`

> **Operational Status Notice:** Automated backup/restore CLI tooling and offline verification tests are implemented in `scripts/backup-pgdesk.mjs` and `scripts/restore-pgdesk.mjs`. **No live backup schedule, off-site bucket, key-escrow vault, or isolated database restore drill has been executed or verified in this repository run.** Production readiness remains gated on completing the PO Decision Sign-Off (§6) and executing an isolated disposable restore drill (§5).

---

## 1. Recovery Architecture (Three-Pillar Model)

A restorable PGDesk deployment requires **three independent, coordinated pillars** — losing any one pillar renders full recovery impossible:

| Pillar | Source of Truth | Artifact / Tooling | Security Boundary |
|---|---|---|---|
| **1. PostgreSQL Database** | `organizations`, `properties`, `tenants`, `invoices`, `payments`, `organization_encryption_keys` (wrapped org DEKs), `uploaded_files` metadata (and `content_base64` only in `local_db` dev mode) | Custom-format `pg_dump` via `scripts/backup-pgdesk.mjs` (`db/pgdesk.dump`) + SHA-256 checksum in `manifest.json` | Contains **wrapped** org DEKs (`organization_encryption_keys.wrapped_key`) — **zero raw KEKs**. |
| **2. Private & Public Storage Blobs** | `STORAGE_PROVIDER=local` (`uploads/` / `pgdesk_uploads` Docker volume) or `STORAGE_PROVIDER=r2` (Cloudflare R2 private bucket) | Local directory copy + SHA-256 + `PGDENC` v1 header inventory via `scripts/backup-pgdesk.mjs` (`storage/`); or R2 bucket versioning + cross-region / off-account replication | Private documents (`KYC_DOCUMENT`, `PAYMENT_PROOF`, `OTHER`, `'id-docs'`, `'receipts'`) created under `SEC-02 Stage 1` are stored as AES-256-GCM `PGDENC` v1 envelopes (`ContentType: application/octet-stream`). Legacy `encryption_version = 0` blobs remain plaintext until `SEC-02 Stage 2` is approved. |
| **3. External Key & Secret Escrow** | Deployment secret manager / runtime environment | Split-custody offline/vault escrow strictly separated from DB dumps and storage backups | Holds KEKs (`PGDESK_ENCRYPTION_KEYS`), HMAC secrets (`PGDESK_RESET_OTP_HMAC_KEY*`, `SESSION_SECRET`, `PRICING_OTP_SECRET`), and operational credentials. |

### Why All Three Pillars Must Stay Synchronized
1. **RPO Skew Between DB and Storage:** If `pg_dump` runs after a file upload completes, or if storage snapshots lag `pg_dump`, restored `uploaded_files` rows may reference `storage_key` objects not yet in the storage snapshot (or vice versa). Always record snapshot timestamps and reconcile `uploaded_files.status = 'READY'` against storage before reopening writes.
2. **Cryptographic Dependency (`PGDENC` v1):** Restoring PostgreSQL + R2/disk blobs **without** the corresponding KEK version in `PGDESK_ENCRYPTION_KEYS` leaves `organization_encryption_keys.wrapped_key` unwrappable and all `PGDENC` v1 private documents permanently undecryptable (`SEC-02` §6.6).

---

## 2. Key & Secret Escrow Inventory & Split-Custody Procedures

### 2.1 Escrowed Secrets Inventory

| Secret / Variable | Purpose | Rotation & Retention Impact |
|---|---|---|
| `PGDESK_ENCRYPTION_KEYS` | JSON map of versioned 32-byte canonical base64url KEKs (`{"k1":"...","k2":"..."}`) wrapping per-org DEKs in `organization_encryption_keys` | **Critical:** Retain **every** historical KEK version referenced by any live DB row **or** any retained PostgreSQL backup within the retention window (e.g., 30 daily / 12 weekly). |
| `PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION` | Active KEK version identifier (e.g., `k1`) | Must match a key present in `PGDESK_ENCRYPTION_KEYS`. |
| `PGDESK_RESET_OTP_HMAC_KEY` / `PGDESK_RESET_OTP_HMAC_KEYS` / `PGDESK_RESET_OTP_HMAC_KEY_ID` | Dedicated HMAC-SHA-256 keyring for password-reset OTP verification (`SEC-09`) | Must be strictly distinct from `SESSION_SECRET`. Retain previous key ID across rotation grace window (`>= 15` minutes) and preserve current key in escrow. |
| `SESSION_SECRET` | HMAC-SHA-256 session cookie signing key (`>= 32` bytes) | Rotating invalidates active user sessions; escrow allows disaster-recovery continuity without locking out all operators if desired, or intentionally rotate on suspected compromise. |
| `PRICING_OTP_SECRET` | Platform pricing publication step-up OTP secret (`>= 32` chars) | Required by `validateProductionStartupConfig` in `NODE_ENV=production`. |
| Operational / Provider Secrets | `CRON_SECRET`, `R2_ACCOUNT_ID`, `R2_BUCKET_NAME` / `R2_BUCKET` (see `docs/DATA_PROTECTION.md` & `src/lib/storage.ts`), `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `RESEND_API_KEY`, `EMAIL_WEBHOOK_SECRET`, `WHATSAPP_*`, `RAZORPAY_*`, `FIREBASE_PROJECT_ID` | Escrowed in deployment secret vault to restore full service functionality in a clean environment. |

### 2.2 Split-Custody Rules
1. **Strict Separation:** Never store `PGDESK_ENCRYPTION_KEYS` (or any `.env` file) inside `pg_dump` artifacts, `manifest.json`, the `pgdesk_uploads` Docker volume, the R2 document bucket, or the backup destination bucket itself.
2. **Split Custody (Two-Person Control):**
   - **Custodian A (Secret Vault / Cloud KMS Administrator):** Holds encrypted access to the KEK & secret escrow vault (encrypted with hardware/MFA-protected key or Shamir/split passphrase).
   - **Custodian B (Database / Backup Operator):** Holds access to off-site PostgreSQL dumps (`db/pgdesk.dump`) and storage backup snapshots (`storage/`).
   - Neither custodian alone can decrypt private tenant KYC/payment proof documents (`Custodian A` has keys without ciphertexts/wrapped DEKs; `Custodian B` has wrapped DEKs and ciphertexts without KEKs).
3. **Key-Escrow Verification on Rotation:** Before deploying a KEK rotation (`k1 -> k2`), verify `k2` is committed to split-custody escrow first, keep `k1` in `PGDESK_ENCRYPTION_KEYS` until `rewrapOrganizationDataKeys` completes, and keep `k1` in **offline escrow** until all backups containing `k1`-wrapped DEKs age out of retention.

---

## 3. CLI Backup & Restore Procedures

Both scripts are standalone Node.js ESM CLIs (`node >= 20`, zero external runtime dependencies) that **never read `.env*` files directly** and **never write database URLs or key values into `manifest.json` or logs**.

### 3.1 Taking a Coordinated Backup (`scripts/backup-pgdesk.mjs`)

1. **Dry-run / preflight inventory check (no DB connection, no files written):**
   ```bash
   node scripts/backup-pgdesk.mjs \
     --dry-run \
     --storage-dir /var/lib/pgdesk/uploads \
     --storage-provider local \
     --allow-db-env BACKUP_DATABASE_URL \
     --label nightly \
     --json
   ```
2. **Full local backup (DB dump + storage blob copy + deterministic `manifest.json`):**
   ```bash
   node scripts/backup-pgdesk.mjs \
     --out-dir /var/backups/pgdesk/2026-12-07-nightly \
     --storage-dir /var/lib/pgdesk/uploads \
     --storage-provider local \
     --allow-db-env BACKUP_DATABASE_URL \
     --label nightly
   ```
3. **Storage-only / DB-skipped backup (e.g., when managed Postgres handles snapshots separately):**
   ```bash
   node scripts/backup-pgdesk.mjs \
     --out-dir /var/backups/pgdesk/2026-12-07-storage \
     --storage-dir /var/lib/pgdesk/uploads \
     --storage-provider local \
     --skip-db \
     --label storage-only
   ```
4. **What `manifest.json` records (and never records):**
   - Records `backupId`, UTC `createdAt`, Drizzle `schemaBaseline` (`drizzle/meta/_journal.json` latest migration tag + `journalSha256`), `database.dumpFile` + `sizeBytes` + `sha256` + sanitized `host`/`port`/`database` (plus env var *name* only), sorted `storage.blobs[]` with `sizeBytes` + `sha256` + `isPgdenc` + `envelopeVersion` + numeric `orgKeyVersion`, and `encryption.activeKeyVersion` / `keyVersions` (version IDs **only**).
   - **Never** records connection URLs, passwords, or raw KEK/DEK values.

### 3.2 Verifying & Restoring a Backup (`scripts/restore-pgdesk.mjs`)

1. **Offline Integrity Verification (`--verify-only` — safe anywhere, touches nothing):**
   ```bash
   node scripts/restore-pgdesk.mjs \
     --backup-dir /var/backups/pgdesk/2026-12-07-nightly \
     --verify-only
   ```
   To also verify that the runtime `PGDESK_ENCRYPTION_KEYS` contains all required KEK version IDs for any `PGDENC` blobs in the backup:
   ```bash
   node scripts/restore-pgdesk.mjs \
     --backup-dir /var/backups/pgdesk/2026-12-07-nightly \
     --verify-only \
     --check-keys
   ```
2. **Restore Preflight (`--dry-run` — verifies checksums, KEK version IDs, and target DB safety guards without running `pg_restore`):**
   ```bash
   node scripts/restore-pgdesk.mjs \
     --backup-dir /var/backups/pgdesk/2026-12-07-nightly \
     --target-db-env RESTORE_DATABASE_URL \
     --confirm-target-db pgdesk_restore_drill \
     --i-understand-destructive-restore \
     --target-storage-dir /var/lib/pgdesk/restore-uploads \
     --dry-run
   ```
3. **Execute Restore to an Approved Isolated Target:**
   ```bash
   node scripts/restore-pgdesk.mjs \
     --backup-dir /var/backups/pgdesk/2026-12-07-nightly \
     --target-db-env RESTORE_DATABASE_URL \
     --confirm-target-db pgdesk_restore_drill \
     --i-understand-destructive-restore \
     --target-storage-dir /var/lib/pgdesk/restore-uploads
   ```
   - **Fail-Closed Target Guard:** `restore-pgdesk.mjs` refuses to execute against any database (and specifically warns on Neon `*.neon.tech`, `NODE_ENV=production`, or production-named hosts/databases) unless `--confirm-target-db <exactDbName>` matches the parsed target DB name **and** `--i-understand-destructive-restore` is passed.

### 3.3 Cloudflare R2 Backup Guidance (`STORAGE_PROVIDER=r2`)
When `STORAGE_PROVIDER=r2` is active in production:
- Enable **Cloudflare R2 Object Versioning** on the private bucket so accidental overwrites or `DELETE /api/files/:id` calls remain recoverable within the retention window.
- Configure an automated off-account / cross-provider encrypted sync (e.g., `rclone sync` with scoped read-only R2 API token to a separate cold backup bucket) immediately paired with the daily `backup-pgdesk.mjs` PostgreSQL dump, recording the R2 sync timestamp alongside `manifest.json`.
- Because private objects are already `PGDENC` v1 encrypted before entering R2, off-site object copies remain protected at rest without trusting backup storage operators with KEKs.

---

## 4. `docker-compose.yml` Backup & Cron Integration Guidance

In `docker-compose.yml`:
- PostgreSQL runs as service `db` (`postgres:16-alpine`) on the internal `database` bridge network with TLS (`PG_SSL_CA_FILE=/etc/postgresql/certs/ca.crt`) and named volume `postgres_data`.
- Uploaded local files live in the named volume `pgdesk_uploads` (mounted at `/app/uploads` inside `app`).

Recommended production backup job pattern (on the host or a dedicated `backup` profile container, **never** storing backups inside `postgres_data` or `pgdesk_uploads`):
1. Run a scheduled host cron / systemd timer (e.g., daily `02:00 UTC`):
   - Export `BACKUP_DATABASE_URL` from the host secret store (using a read-only/backup PostgreSQL role with TLS `sslmode=verify-full&sslrootcert=/path/to/ca.crt`, connecting via internal network/tunnel — never writing `.env` into backup logs).
   - Mount `pgdesk_uploads` **read-only** (`:ro`) if `STORAGE_PROVIDER=local`.
   - Execute `node scripts/backup-pgdesk.mjs --out-dir /var/backups/pgdesk/<stamp> --storage-dir /mnt/pgdesk_uploads_ro --allow-db-env BACKUP_DATABASE_URL --label daily`.
   - Run `node scripts/restore-pgdesk.mjs --backup-dir /var/backups/pgdesk/<stamp> --verify-only` immediately after backup creation.
   - Encrypt/sync `/var/backups/pgdesk/<stamp>` off-host (e.g., dedicated backup bucket with Object Lock / immutability) and prune local staging copies per retention policy.
2. Alert immediately on non-zero exit code, missing daily manifest, checksum failure, or stale backup age (`> 26h`).

---

## 5. Isolated Restore Drill Procedure (Phase 3 Prerequisite)

Before pilot or production launch, execute the full 9-step isolated disposable restore drill defined in `docs/DATA_PROTECTION.md` §"Isolated restore verification procedure", adding:
1. Verify `manifest.json` + all SHA-256 checksums via `restore-pgdesk.mjs --verify-only --check-keys` using **escrowed** KEKs (not live prod `.env`).
2. Restore DB + storage blobs into a **newly provisioned disposable target** (never Neon, never production, never `pgmantra_auth_test` without explicit owner designation).
3. Verify at least one legacy (`encryption_version = 0`) and one `PGDENC` v1 (`encryption_version = 1`) private document decrypt and render identically in read-only maintenance mode.
4. Record elapsed RTO, achieved RPO, reconciliation counts, and second-person review sign-off.

---

## 6. PO Decision Placeholders (Required Before Pilot / Production)

| Decision Item | Proposed Baseline | PO / Owner Sign-Off Value | Status |
|---|---|---|---|
| **Backup Owner (Accountable)** | Engineering / Infra Lead | `[PO TO ASSIGN: Name / Role / Contact]` | `PENDING` |
| **Named Database Restore Operator** | Designated DBA / Ops Operator | `[PO TO ASSIGN: Name / Role / Contact]` | `PENDING` |
| **Named Application Reconciler** | Application Owner | `[PO TO ASSIGN: Name / Role / Contact]` | `PENDING` |
| **Agreed RPO Target** | `<= 24 hours` (daily dump + R2 sync) | `[PO TO CONFIRM: e.g., 24h or PITR/WAL]` | `PENDING` |
| **Agreed RTO Target** | `<= 4 hours` | `[PO TO CONFIRM: e.g., 4h]` | `PENDING` |
| **Off-Site Backup Bucket & Retention** | `30` daily + `12` weekly encrypted off-host copies | `[PO TO SPECIFY: Bucket / Region / Retention]` | `PENDING` |
| **KEK Split-Custody Escrow Location** | Separate secret vault + offline 2-person split custody | `[PO TO SPECIFY: Vault / Custodians A & B]` | `PENDING` |
| **Phase 3 Isolated Restore Drill** | Required pass before onboarding live hostels | `[PO TO SCHEDULE: Target Date & Disposable Env]` | `PENDING` |
