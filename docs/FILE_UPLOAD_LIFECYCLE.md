# File upload lifecycle

## Reservation and attachment

Parent-form saves reserve confirmed uploads before sending their API request. A clearly rejected request may clean up its new, unreferenced uploads. Network failures, aborts, timeouts, and server errors have an ambiguous outcome: the server may have committed the parent record before the response was lost. Those uploads are retained and are not deleted by component-unmount cleanup. A later successful save can commit the retained upload and safely clean up replaced attachments.

Every attachment endpoint validates file ownership and `READY` status inside the same database transaction as the parent write using `FOR UPDATE` row locks (ordered ascending by `uploaded_files.id` when attaching multiple files) and conditional `.returning()` verification, preventing dangling references during concurrent deletion.

## Two-phase deletion & immutable storage location

`uploaded_files.status` follows a four-state lifecycle:

1. `PENDING_UPLOAD`: Upload reservation (`expires_at` set, excluded from `GET` and attachments, counted in organization storage quota). Immutable `storage_location` is persisted at reservation time (`local://<root>`, `local_db://<root>`, `r2://<endpoint>/<bucket>`, `s3://<endpoint>/<region>/<bucket>`, `gcs://<endpoint>/<bucket>`).
2. `READY`: Upload confirmed and available for download and attachment.
3. `DELETE_PENDING`: Logically deleted (`FILE_DELETED` audited inside the Phase 1 DB transaction via `recordAuditTx`), invisible to `GET`, unattachable, and excluded from storage quota. All storage metadata (`storage_key`, `provider`, `storage_location`, `external_url`, `content_base64`) is preserved intact until physical deletion is confirmed.
4. `DELETED`: Terminal state entered only after `deleteObject()` confirms deletion (`true`) or verified absence (`false`) at the exact matching `storage_location`. Only on this transition are `content_base64` cleared (`null`) and `deleted_at` recorded.

## Multi-worker retries and stuck deletion handling

Cleanup workers claim due `DELETE_PENDING` rows via `FOR UPDATE SKIP LOCKED` with a bounded 5-minute lease (`next_delete_attempt_at`) and `delete_claim_token`, releasing/updating via compare-and-set. Failed transient deletions use bounded exponential backoff:
- Attempts `1..8`: `1, 2, 4, 8, 16, 32, 64, 128` minutes.
- Attempt `9+`: `1440` minutes (`24` hours), flagged as stuck (`delete_attempts > 8`).

`/api/cron/cleanup-uploads` and `/api/cron/daily-billing` surface `pendingRetryCount`, `stuckCount`, `unknownLocationCount`, `locationMismatchCount`, and `providerUnavailableCount` using sanitized error summaries without secrets or credentials.

## Manual recovery for historical records (`storage_location IS NULL`)

Historical rows created before migration `0029` have `storage_location = NULL`. Because `external_url` or current environment settings cannot guarantee the original bucket, endpoint, or local directory—and remote `DeleteObject` / `ENOENT` return non-error responses against a wrong destination—**the application never calls `deleteObject()` on rows where `storage_location IS NULL`**.

When logically deleted or swept as an orphan, a historical row remains in `DELETE_PENDING` (inaccessible to users and excluded from quota) with `last_delete_error` marked `UNKNOWN_STORAGE_LOCATION` and all storage fields (`content_base64`, `storage_key`, `provider`, `external_url`) preserved.

### Safe operator reconciliation procedure

1. **Inspect stuck `DELETE_PENDING` rows (read-only):**
   Query `uploaded_files` where `status = 'DELETE_PENDING'` and `last_delete_error LIKE 'UNKNOWN_STORAGE_LOCATION%'` (inspecting `id`, `organization_id`, `provider`, `storage_key`, `external_url`, `content_base64 IS NOT NULL AS has_db_copy`, `delete_requested_at`).
2. **For `local_db` rows where `content_base64` is present:**
   - First verify whether retention/compliance or accidental deletion recovery requires exporting `content_base64` (note: private files with `encryption_version >= 1` store encrypted `PGDENC` envelopes that require the organization's active/historical key version to decrypt). Do **not** discard `content_base64` until verified no longer needed.
   - Check the active and any historical `UPLOAD_DIR` folders on the host for `<storage_key>` and remove the disk copy manually if present.
3. **For `local`, `r2`, `s3`, or `gcs` historical rows:**
   - Confirm the exact historical bucket/endpoint/directory from deployment history (`external_url` is only an advisory hint, not proof of endpoint/account).
   - Delete `<storage_key>` directly in the verified bucket/directory (or populate `storage_location` with the verified canonical descriptor and reset `next_delete_attempt_at = now()` so the cleanup worker deletes it safely).
4. **Finalize in database only after verified physical cleanup:**
   Once physical bytes are confirmed removed (and no recovery export is needed), update the reconciled row(s) to `status = 'DELETED'`, `content_base64 = NULL`, `deleted_at = now()`, `next_delete_attempt_at = NULL`, `last_delete_error = NULL`, `delete_claim_token = NULL`.
