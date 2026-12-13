# Data protection foundations

## Encryption primitives

`src/lib/encryption.ts` provides AES-256-GCM field encryption and organization data-key wrapping. Ciphertext is authenticated against its organization and field name; wrapped keys are authenticated against their wrapping-key version. `rewrapOrganizationDataKey` is the interface for moving a wrapped data key to the active key version while retaining old versions for reads.

The keyring is loaded from `PGDESK_ENCRYPTION_KEYS` (a JSON object of version-to-base64url 32-byte keys) and `PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION`. Keep these values in a deployment secret manager; never commit them or use a generated development key as a production key.

These primitives are now wired for **new** private uploads (`SEC-02 Stage 1` implemented via `src/lib/encryption.ts`, `src/lib/storage.ts`, `src/server/fileEncryption.ts`, `src/server/routes/files.ts`, and static migration `drizzle/0021_smooth_moonstone.sql` — see `docs/security/ENCRYPTION_AND_KEY_MANAGEMENT.md`): newly uploaded `KYC_DOCUMENT`, `PAYMENT_PROOF`, `OTHER`, and `'id-docs'`/`'receipts'` files are encrypted server-side into `PGDENC` v1 AES-256-GCM envelopes using per-organization DEKs wrapped by `PGDESK_ENCRYPTION_KEYS`. Existing pre-cutover rows (`encryption_version = 0`), database field values, and unexecuted migrations (`0021_*`+) remain untouched until migration execution and `SEC-02 Stage 2` approval. Do not treat Stage 1 alone as proof that legacy persisted documents or database PII columns are encrypted.

## Private object storage

`STORAGE_PROVIDER=r2` uses the existing S3-compatible signed-request implementation with Cloudflare R2's `auto` signing region. Configure `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY` only in the deployment secret manager. `R2_ENDPOINT` is optional for compatible test endpoints. No external storage credentials or requests are used by unit tests.

Cloudflare account configuration, private bucket policy, CORS, lifecycle settings, and signed URL behavior still require verification in an isolated R2 test account before production use.

## Database and uploaded-file recovery

Repository offline backup/restore CLI tooling (`scripts/backup-pgdesk.mjs`, `scripts/restore-pgdesk.mjs`, `scripts/backupRestoreLib.mjs`) and the full split-custody key-escrow and `docker-compose.yml` recovery procedures are documented in `docs/security/BACKUP_AND_RESTORE_RUNBOOK.md`.

These are required operating controls, not evidence that a backup job is currently configured. Before a pilot, the deployment owner must record the backup job, target, retention, last successful run, restore evidence, and named operator. Never test a restore against production or a shared staging database.

### Required policy

- **Recovery targets:** For the initial pilot, agree an RPO of at most 24 hours and an RTO of at most 4 hours with the hostel owners. If those targets are not acceptable, configure PostgreSQL point-in-time recovery/WAL archiving and shorten the snapshot interval before onboarding.
- **PostgreSQL:** Take a daily consistent custom-format `pg_dump`; retain at least 30 daily copies and 12 weekly copies. Store encrypted backups outside the application VM and outside the PostgreSQL host. Restrict restore/decryption credentials to the designated database operator.
- **Uploads:** Back up the `pgdesk_uploads` volume or the complete private object-storage namespace at least daily, with the same retention and off-host protection. For object storage, enable and verify versioning or an equivalent recoverable snapshot. Do not rely on PostgreSQL backups for file bytes.
- **Consistency:** Coordinate the database and file snapshots. A restored database may reference files uploaded after the file snapshot; record snapshot times and reconcile those references before reopening writes.
- **Ownership:** The deployment owner is accountable for scheduling, encryption, retention, alerts, and evidence. A named database operator executes restores; a named application owner reconciles application records and uploaded files. Record names and escalation contacts in the deployment runbook before pilot.
- **Monitoring:** Alert on missed/failed dumps, storage-copy failures, retention failures, and insufficient backup capacity. A success-shaped scheduler response is not proof that a restorable backup exists.

No backup schedule, retention configuration, successful restore, or measured recovery time has been verified by this repository audit.

### Isolated restore verification procedure

1. Obtain explicit operator approval for the specific backup source and a newly provisioned **isolated disposable restore target**. Confirm that it is not production, Neon, or shared staging. Do not use the auth integration database as a restore target unless its owner explicitly designates it for this test.
2. Record the chosen database dump and upload snapshot identifiers, their timestamps, checksums, and sizes. Verify checksums before restoring. Keep credentials in the approved secret manager or PostgreSQL service configuration; do not put them in command arguments, logs, or this document.
3. Start the recovery timer. Provision an empty isolated PostgreSQL target with a compatible PostgreSQL major version. Inspect the dump archive with `pg_restore --list <backup-file>` before restoring.
4. Restore the custom-format dump to that isolated database using the approved operator identity, for example `pg_restore --exit-on-error --no-owner --no-acl --dbname=<isolated-restore-target> <backup-file>`. Do not add a production connection string to the command or shell history.
5. Restore the corresponding upload snapshot into isolated storage. Keep the application in read-only or maintenance mode while validating the pair; do not point production traffic at the restore.
6. Reconcile table counts and representative relationships for organizations, properties, users, tenants, invoices, payments, reversals, expenses, expense adjustments, audit logs, and uploaded-file metadata. Verify that every required file reference resolves and that no cross-organization references were introduced.
7. Run the application’s read-only health and representative workflow checks against the isolated restore. Record missing/corrupt rows, file mismatches, restore errors, and the final elapsed time. Stop the timer only when the dataset and required files are usable.
8. The operator records the exact backup IDs, checksum results, restore target identity, start/end timestamps, RPO achieved, RTO achieved, reconciliation results, and remediation owner. Obtain a second-person review before treating the drill as passed.
9. After evidence is captured, remove only the explicitly named disposable restore resources according to the operator’s approved cleanup procedure. Never use broad volume deletion or database reset commands.

If a dedicated disposable target or explicit authorization is unavailable, do not attempt a restore. Request approval identifying the backup source, isolated target, operator, allowable cleanup, and test window; until then, backup and recovery remain unverified and pilot readiness is blocked.
