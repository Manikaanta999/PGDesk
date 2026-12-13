# PGMantra Private Document Encryption & Key Management (`SEC-02`)

**Status:** `STAGE_1_IMPLEMENTED_STAGE_2_AWAITING_APPROVAL` (Stage 1 New-Upload Encryption & Static Migration `0021_smooth_moonstone.sql` Implemented — **Migration `0021_*` NOT Executed; Stage 2 Legacy Plaintext Migration NOT APPROVED / PAUSED**)  
**Scope:** Phase 2 Security Hardening (`SEC-02`: Private Document Encryption at Rest)  
**Policy Notice:** Stage 1 encrypts all **new** private uploads (`KYC_DOCUMENT`, `PAYMENT_PROOF`, `OTHER`, and `folder` `'id-docs'`/`'receipts'`) via `PGDENC` v1 (`src/lib/encryption.ts`, `src/lib/storage.ts`, `src/server/fileEncryption.ts`, `src/server/routes/files.ts`) and authors additive static Drizzle migration `0021_smooth_moonstone.sql` (`src/db/schema.ts`). **No database migrations (`0021_*`) have been executed against PostgreSQL, and existing plaintext documents in `uploads/` and `uploaded_files` (`encryption_version = 0`) remain untouched until Stage 2 approval.**

---

## 1. Executive Summary

Stage 1 wires `src/lib/encryption.ts` (AES-256-GCM keyring loading, per-organization 256-bit DEK generation/wrapping/rewrapping, and the new `PGDENC` v1 binary envelope) into `src/lib/storage.ts`, `src/server/fileEncryption.ts`, and `src/server/routes/files.ts`. All newly uploaded private documents (`KYC_DOCUMENT`, `PAYMENT_PROOF`, `OTHER`, and `folder` `'id-docs'`/`'receipts'`) are validated as plaintext, encrypted server-side into `PGDENC` v1 ciphertext bound by AEAD AAD (`pgdesk:file:v1:${organizationId}:${storageKey}:${category}:${keyVersion}`), and stored encrypted across `local_db`, `local`, `r2`/`s3` (`ContentType: 'application/octet-stream'`), and `gcs`.

Private documents never use direct browser presigned `PUT` (`POST /api/files/presign` returns `501` `PRIVATE_FILE_SERVER_UPLOAD_REQUIRED`, `POST /api/files/confirm` rejects `403`) or `302` / signed download URLs (`GET /api/files/:id?format=json` always returns `{ mode: 'stream', url: null }`). Legacy pre-cutover rows (`encryption_version = 0`) remain readable via the controlled legacy path (fail-closed `500` if `PGDENC` magic bytes appear in an `encryption_version = 0` blob) while Stage 2 legacy re-encryption remains **PAUSED / NOT APPROVED**.

---

## 2. Step A — Current Architecture & Plaintext Audit (Verified Current State)

### 2.1 File Categories & Privacy Classification (`src/lib/fileValidation.ts`)
Defined in `FILE_CATEGORIES` (`src/lib/fileValidation.ts:4–11`) and `FILE_CATEGORY_POLICIES` (`:79–122`) with `MAX_FILE_BYTES = 5 * 1024 * 1024` (`5 MB`, `:1`):

| Category | Current `isPrivate` | Allowed MIME Types | Folder Alias | Primary Producers / Consumers |
|---|---|---|---|---|
| `KYC_DOCUMENT` | **`true`** | `image/jpeg`, `image/png`, `image/webp`, `application/pdf` | `id-docs` | `TenantsPage.tsx:800–819`, `TenantDetailPage.tsx:678–691`, `TenantProfileTab.tsx:367–396`, `tenants.ts:251–295, 711–790`, `tenantPortal.ts:420–466` |
| `OTHER` | **`true`** | `image/jpeg`, `image/png`, `image/webp`, `application/pdf` | `id-docs` (fallback) | Default fallback in `folderToCategory` (`fileValidation.ts:125, 130`), `POST /api/files/presign` (`files.ts:440`), and `uploaded_files.category` default (`schema.ts:1004`) |
| `PAYMENT_PROOF` | **`true`** *(Stage 1)* | `image/jpeg`, `image/png`, `image/webp` | `receipts` | `TenantPaymentsTab.tsx` -> `POST /api/tenant/payments` (`tenantPortal.ts`) -> `payments.screenshotUrl` |
| `COMPLAINT_PHOTO` | **`false`** | `image/jpeg`, `image/png`, `image/webp` | `complaints` | `TenantComplaintsTab.tsx`, `tenantPortal.ts`, `operations.ts` -> `complaints.photoUrl` |
| `PROPERTY_IMAGE` | **`false`** | `image/jpeg`, `image/png`, `image/webp` | `properties` | `properties.ts` -> `properties.photos[]` |
| `PROFILE_AVATAR` | **`false`** | `image/jpeg`, `image/png`, `image/webp` | `avatars` | `AccountSettingsPanel.tsx`, `TenantProfileTab.tsx:166–189`, `account.ts`, `tenantPortal.ts`, `tenants.ts:730–755` |

#### Stage 1 Consistency & Access Control Fixes (Implemented)
1. **`/upload` and `/presign` private normalization (`src/server/routes/files.ts`):** Both routes normalize `isPrivate = isPrivateCategory(meta.category) || normalizedFolder === 'id-docs' || normalizedFolder === 'receipts'`.
2. **`PAYMENT_PROOF` `isPrivate: true` (`src/lib/fileValidation.ts`):** `PAYMENT_PROOF` (UPI screenshots) is classified as private so new payment proofs are encrypted at rest with `PGDENC` v1 and streamed through `GET /api/files/:id`. In `defaultFindLinkedAccessRecords` (`src/server/routes/files.ts`), the `payments.screenshotUrl` join still runs when `file.category === 'PAYMENT_PROOF'` even though `file.isPrivate === true`, preserving authorized access for assigned `MANAGER`s and linked `TENANT`s even if `uploaded_files.tenantId` is `null`.
3. **Unused duplicate upload helpers:** `src/components/FileUploadField.tsx` and `src/lib/fileUploadClient.ts` remain unused by application pages (imported only by `src/lib/fileUploadClient.test.ts`).

### 2.2 Unused Encryption Utility (`src/lib/encryption.ts`)
- `src/lib/encryption.ts` (`1–194`) exports keyring parsing (`createEncryptionKeyring`, `loadEncryptionKeyring` reading `PGDESK_ENCRYPTION_KEYS` and `PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION`), DEK management (`generateOrganizationDataKey`, `wrapOrganizationDataKey`, `unwrapOrganizationDataKey`, `rewrapOrganizationDataKey`), and field encryption (`encryptSensitiveField`, `decryptSensitiveField`).
- **Callers verified across `src/`:** only `src/lib/encryption.test.ts` (`1–79`). It is not imported or called by `src/lib/storage.ts`, `src/server/routes/files.ts`, `server.ts`, or `src/db/schema.ts`.
- **Environment & Compose templates:** `PGDESK_ENCRYPTION_KEYS` and `PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION` are not yet declared in `.env.example`, `.env.production.example`, or `docker-compose.yml` (`44–61`).
- As recorded in `docs/DATA_PROTECTION.md:9`, existing records remain unencrypted.

### 2.3 End-to-End File Lifecycle & Exact Plaintext Locations

| Stage / Flow | Current Implementation (`file:line`) | Where Plaintext Exists Today |
|---|---|---|
| **Client Upload** | `src/components/ui/FileUploadField.tsx` -> `uploadFileWithProgress` (`src/lib/fileUpload.ts:105–343`) | Calls `POST /api/files/presign` first (`:134`). Falls back to `POST /api/files/upload` with base64 data URL JSON only if `status === 501`, `PRESIGN_UNSUPPORTED`, or `fallback: true` (`:144, 152–156`). Otherwise PUTs raw plaintext bytes directly to presigned R2/S3/GCS URL (`:187–227`) and calls `POST /api/files/confirm` (`:234`). |
| **Temporary Upload Handling** | `server.ts:51` (`express.json({ limit: '8mb' })`), `src/server/routes/files.ts:360` | **No temporary upload directory or temp files on disk.** `/upload` decodes base64 JSON (`~6.67 MB` max for `5 MB` file) in Node.js heap memory (`Buffer.from(cleanedBase64, 'base64')`). |
| **Validation** | `src/server/routes/files.ts:362–374`, `src/lib/storage.ts:106–136, 181–203` | Validates extension, MIME, size (`<= 5 MB`), and plaintext magic bytes (`JPEG`, `PNG`, `WebP`, `PDF`) in both `files.ts` and `storage.uploadObject` (`validateUploadBuffer` -> `validateBufferMagicBytes`). |
| **`local_db` Storage** *(default)* | `LocalDiskAndDbStorageProvider` (`src/lib/storage.ts:270–418, 890`), `src/db/schema.ts:1001` | Plaintext written **both** to local disk at `uploads/org/<orgId>/<category>/<uuid>-<safeFileName>` (`storage.ts:300–301`) **and** as plaintext base64 in PostgreSQL `uploaded_files.content_base64` (`storage.ts:309–312`, `files.ts:397`). |
| **`local` Storage** | `LocalDiskAndDbStorageProvider('local')` (`src/lib/storage.ts:274–315, 896`) | Plaintext written to `uploads/org/<orgId>/<category>/<uuid>-<safeFileName>`; `content_base64` is `null`. |
| **`r2` / `s3` Storage** | `S3CompatibleStorageProvider` (`src/lib/storage.ts:420–700`), `files.ts:414–646` | `/upload` calls `PutObjectCommand` with plaintext bytes (`storage.ts:533–540`). `/presign` -> browser PUT writes plaintext bytes directly to R2; `/confirm` calls `HeadObjectCommand` + `GetObjectCommand` (`Range: bytes=0-15` via `readObjectHeader` at `storage.ts:573–594`) to verify plaintext magic bytes at offset `0` (`files.ts:599`). |
| **`gcs` Storage** | `GcsSignedStorageProvider` (`src/lib/storage.ts:706–883`) | Signed V4 URLs upload/download plaintext via `fetch` (`:790, 813`); no `readObjectHeader`, so `/confirm` falls back to full `downloadObject().subarray(0, 16)` (`files.ts:582`). |
| **Download & Preview** | `GET /api/files/:id` (`src/server/routes/files.ts:648–724`), `AuthorizedImage.tsx:38–89`, `downloadAuthorizedFile` (`src/lib/api.ts:196–279`) | Enforces `requireAuth`, org isolation, `status === 'READY'`, and `canAccessUploadedFile` (`files.ts:656–674`; for `isPrivate: true`, `includeNonPrivateLinks = false` checks `uploaded_files.tenantId` -> `tenants`). For `r2`/`s3`/`gcs`: `?format=json` returns `{ mode: 'redirect', url: signedUrl }` (`600s` TTL) and default `GET` returns `302` redirect (`:682–707`), causing browsers to fetch plaintext directly from R2. Otherwise streams plaintext with `Cache-Control: private, max-age=300` (`:717`). |
| **Delete** | `DELETE /api/files/:id` (`src/server/routes/files.ts:726–787`) | Sets `status = 'DELETED', contentBase64 = null`, calls `storage.deleteObject(file.storageKey)`, logs `FILE_DELETED` (currently includes `storageKey` in audit metadata — Phase 4 scope). Blocks `TENANT` deletion if `tenantId !== null && status === 'READY'`. |
| **Replacement** | `PATCH /api/tenants/:id` (`tenants.ts:758–777`), `PATCH /api/tenant/profile` (`tenantPortal.ts:454–465`) | Unlinks old file (`uploaded_files.tenantId = null`) without deleting the stored plaintext object or DB row. |
| **Cleanup** | `cleanupExpiredUploads` (`files.ts:246–298`), `cron.ts:58–70, 124` | Deletes only `status = 'PENDING_UPLOAD' AND expiresAt < now` (`.limit(100)`). Orphaned `READY` documents remain stored per `docs/FILE_UPLOAD_LIFECYCLE.md` (Phase 6 scope). |
| **Backups** | `docs/DATA_PROTECTION.md:24–25`, `docker-compose.yml:130–132` | `pg_dump` captures plaintext `uploaded_files.content_base64`; `pgdesk_uploads` volume and R2 bucket snapshots capture plaintext files on disk/object storage. |

---

## 3. Step B — Proposed Encryption & Key-Management Design (Pre-Approval)

### 3.1 Key Hierarchy & Design Trade-Off Analysis

| Option | Architecture | Security & Operational Analysis | Verdict |
|---|---|---|---|
| **Option 1 (Recommended): External KEKs + Per-Org Wrapped DEKs** | External Key Encryption Keys (KEKs) in `PGDESK_ENCRYPTION_KEYS` + `PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION` wrap per-organization 256-bit Data Encryption Keys (DEKs) stored in a new `organization_encryption_keys` table via `wrapOrganizationDataKey()` (`src/lib/encryption.ts:124`). Private files are encrypted with the org's active DEK. | Reuses existing `src/lib/encryption.ts` primitives directly; **zero raw keys stored in DB or beside ciphertext in R2/disk**; KEK rotation (`k1` -> `k2`) is `O(N_orgs)` DB rewraps via `rewrapOrganizationDataKey()` with **zero R2/disk file re-encryption**; supports per-org DEK rotation, crypto-shredding, and future `encryptSensitiveField()` PII encryption. | **RECOMMENDED** |
| **Option 2: Per-File Wrapped DEKs** | Generate a fresh 32-byte DEK per file, wrap with external KEK, store wrapped DEK in `uploaded_files.wrapped_data_key` (never in R2/disk object). | Avoids `organization_encryption_keys` table/provisioning race and isolates blast radius to a single file, but KEK rotation requires `O(N_files)` DB rewraps and leaves `generateOrganizationDataKey` / `rewrapOrganizationDataKey` / `encryptSensitiveField` unused. | Viable alternative; worse rotation & code reuse |
| **Option 3: Direct KEK / HKDF Derivation** | Derive per-file keys via `HKDF-SHA256(KEK, salt, orgId/storageKey)` without DB key rows. | Minimal DB migration, but rotating or revoking a compromised KEK requires either retaining old KEKs indefinitely or re-encrypting every R2/disk object (`O(N_files)`). Cannot crypto-shred a single tenant org. | Not recommended |

#### Security Invariants (Option 1)
1. **No raw keys or KEKs in PostgreSQL or beside ciphertexts:** `PGDESK_ENCRYPTION_KEYS` exists strictly in the deployment secret manager / runtime environment. Wrapped DEKs reside in PostgreSQL (`organization_encryption_keys`); ciphertexts reside in `uploads/`, R2/S3/GCS, or `uploaded_files.content_base64`.
2. **Compromise separation:**
   - Compromise of R2/S3/GCS or `uploads/` alone yields only AES-256-GCM ciphertext (`PGDENC` blobs) with zero key material.
   - Compromise of a PostgreSQL dump alone yields only KEK-wrapped DEKs (and in `local_db` mode, encrypted `content_base64`), which cannot be decrypted without `PGDESK_ENCRYPTION_KEYS`.
   - **Important `local_db` caveat:** In `local_db` mode, wrapped DEKs and encrypted `content_base64` live in the same PostgreSQL database (`docs/DATA_PROTECTION.md` / `ORIGINAL_REQUEST.md` §5 Step B). Protection still holds strictly against DB dumps and backup readers **only** because the KEK (`PGDESK_ENCRYPTION_KEYS`) is external to PostgreSQL; production deployments should nevertheless prefer `STORAGE_PROVIDER=r2` with external secret management.
3. **Zero plaintext logging or fallback:** Plaintext document buffers, DEKs, and KEKs must never be logged. Encrypted records (`encryption_version >= 1`) must never fall back to returning raw bytes on decryption failure.

### 3.2 Binary Authenticated Envelope Format (`PGDENC` v1)
To avoid ~33% base64 JSON envelope inflation on disk and in R2 while retaining explicit versioning and key metadata, private documents are encoded into a compact binary envelope:

```text
Offset  Size  Field
0       6     Magic Bytes: "PGDENC" (0x50 0x47 0x44 0x45 0x4e 0x43)
6       1     Envelope Version: uint8 (0x01)
7       1     Cipher Suite ID: uint8 (0x01 = AES-256-GCM)
8       4     Org DEK Key Version: uint32BE (>= 1, matches uploaded_files.encryption_key_version)
12      12    IV / Nonce: 12 random bytes via crypto.randomBytes(12)
24      16    GCM Auth Tag: 16 bytes
40      N     AES-256-GCM Ciphertext (N bytes = plaintext.length)
```

- **Why `PGDENC` magic bytes:** Cannot collide with any allowed plaintext file signature (`FF D8 FF` JPEG, `89 50 4E 47` PNG, `RIFF....WEBP` WebP, or `%PDF-` PDF).
- **Associated Authenticated Data (AAD):**
  ```text
  pgdesk:file:v1:${organizationId}:${storageKey}:${category}:${orgKeyVersion}
  ```
  Encoded as UTF-8 `Buffer`. Because `storageKey` (`org/<orgId>/<category>/<uuid>-<safeFileName>`) is unique, immutable, and generated before upload (`files.ts` / `storage.ts`), binding `(organizationId, storageKey, category, orgKeyVersion)` prevents cross-organization object swaps, cross-file swaps, category tampering, and key-version downgrade attacks without requiring a two-phase DB insert on `POST /api/files/upload`.
- **Storage representation:**
  - Local disk (`uploads/...`): raw binary `PGDENC` envelope bytes.
  - Remote object storage (`r2` / `s3` / `gcs`): raw binary `PGDENC` envelope bytes uploaded with `ContentType: 'application/octet-stream'` (not the plaintext image/PDF MIME type, preventing storage-layer sniffing or direct previewing).
  - PostgreSQL `uploaded_files.content_base64`: base64 of the binary `PGDENC` envelope **only** in `local_db` mode (`null` in `local`, `r2`, `s3`, `gcs`).
  - `uploaded_files.size_bytes`: continues to store **plaintext** byte length (consistent with the `5 MB` upload limit and decrypted `Content-Length`).
- **Planned helpers in `src/lib/encryption.ts`:**
  - `encryptBinaryEnvelope(plaintext: Buffer, dataKey: Buffer, context: { organizationId: number; storageKey: string; category: string; keyVersion: number }): Buffer`
  - `decryptBinaryEnvelope(envelope: Buffer, dataKey: Buffer, context: { organizationId: number; storageKey: string; category: string; expectedKeyVersion?: number }): Buffer`
  - `isEncryptedEnvelopeBuffer(buf: Buffer): boolean` (checks the 6-byte `PGDENC` prefix to guard legacy plaintext reads against misclassified blobs).

### 3.3 Post-Validation Storage Hook (`src/lib/storage.ts`)
Currently, `storage.uploadObject()` (`src/lib/storage.ts:291, 526, 784`) calls `validateUploadBuffer(params)` -> `validateBufferMagicBytes(params.buffer, metadata.mimeType)`. Passing already-encrypted `PGDENC` bytes into `uploadObject` as currently written would fail magic-byte validation.

In the proposed design:
1. `validateUploadBuffer` runs **first** on the plaintext buffer, enforcing size (`<= 5 MB`), extension, MIME type, and plaintext magic bytes (`JPEG`, `PNG`, `WebP`, `PDF`).
2. `storageKey` is resolved/generated (`buildStorageKey`).
3. If an encryption transform is supplied (or handled by a dedicated private-document storage wrapper after plaintext validation), the buffer is encrypted with `encryptBinaryEnvelope` bound to `storageKey` **before** any disk write (`fs.writeFile`), `PutObjectCommand` (`ContentType: 'application/octet-stream'`), or `contentBase64` encoding (`local_db`).

### 3.4 Server-Mediated Endpoint Behavior Matrix (New Uploads & Downloads)

| Endpoint | Private Files (`isPrivate === true`: `KYC_DOCUMENT`, `OTHER`, or `folder === 'id-docs'`) | Non-Private Files (`isPrivate === false`) |
|---|---|---|
| **`POST /api/files/presign`** | **Return HTTP `501`** `{ fallback: true, code: 'PRIVATE_FILE_SERVER_UPLOAD_REQUIRED', error: 'Private documents must be uploaded through the application server.' }` regardless of `STORAGE_PROVIDER`. `src/lib/fileUpload.ts:151–157` automatically falls back to `POST /api/files/upload`. | Unchanged (`201` presigned PUT URL on `r2`/`s3`/`gcs`; `501` `PRESIGN_UNSUPPORTED` on `local_db`/`local`). |
| **`POST /api/files/confirm`** | **Reject (`400`/`403`)** as defense-in-depth — never transition a direct-to-R2 `PENDING_UPLOAD` private record to `READY`. | Unchanged (`HeadObject` + `readObjectHeader` magic-byte check + `READY`). |
| **`POST /api/files/upload`** | 1. Normalize `isPrivate = isPrivateCategory(meta.category) || rawFolder === 'id-docs'`.<br>2. Load `PGDESK_ENCRYPTION_KEYS` (**fail closed `503`** if missing/malformed).<br>3. Get or lazily provision org's active DEK in `organization_encryption_keys`.<br>4. Validate plaintext metadata + magic bytes.<br>5. Encrypt via `encryptBinaryEnvelope` -> write ciphertext to storage.<br>6. Insert `uploaded_files` with `encryptionVersion = 1`, `encryptionKeyVersion = orgKey.keyVersion` (best-effort `storage.deleteObject` if DB insert fails). | Unchanged (`encryptionVersion = 0`, `encryptionKeyVersion = null`). |
| **`GET /api/files/:id?format=json`** | After auth + org + `READY` + `canAccessUploadedFile`: **always** return `200` `{ mode: 'stream', url: null, fileName, mimeType }`. Never return `mode: 'redirect'` or a signed R2 URL. `AuthorizedImage` and `downloadAuthorizedFile` automatically fetch the authenticated stream. | Unchanged (`redirect` with signed URL on remote providers unless `?stream=1`/`?mode=stream`). |
| **`GET /api/files/:id`** | **Never** issue `302` redirect. Fetch object via `storage.downloadObject(file.storageKey, file.contentBase64)`:<br>- If `file.encryptionVersion >= 1`: load keyring -> unwrap org DEK for `(organizationId, file.encryptionKeyVersion)` -> `decryptBinaryEnvelope` -> **fail closed (`500`/`503`)** on any keyring/unwrap/tag/AAD error (zero plaintext fallback).<br>- If `file.encryptionVersion === 0`: controlled legacy read path (reject if `isEncryptedEnvelopeBuffer(buf)`).<br>Respond with decrypted bytes, `Content-Type: file.mimeType`, `X-Content-Type-Options: nosniff`, and **`Cache-Control: private, no-store`**. | Unchanged (`302` on remote providers unless `?stream=1`; `Cache-Control: private, max-age=300`). |
| **`DELETE /api/files/:id`** | Unchanged access guards; marks `status = 'DELETED', contentBase64 = null` and deletes encrypted object from storage (audit cleanup in Phase 4 / delete ordering hardening in Phase 6). | Unchanged. |

---

## 4. Proposed Schema & Migration `0021_*` Explanation (DB Protection Rules — Static Design Only)

> **Migration Status:** Static migration `drizzle/0021_smooth_moonstone.sql` (and `drizzle/meta/0021_snapshot.json` / `drizzle/meta/_journal.json` `idx: 21`) has been **authored and generated offline** via `npm run db:generate`, and **NOT executed** against any PostgreSQL database. Contains strictly additive DDL (`CREATE TABLE`, `ALTER TABLE ... ADD COLUMN ... DEFAULT`, indexes, and `CHECK` constraints) with zero `UPDATE` or `DELETE` statements.

### 4.1 Why the Schema Change Is Necessary
1. **`organization_encryption_keys` table:** Stores each organization's wrapped 256-bit DEKs (`WrappedDataKey` JSON: `{ version: 1, wrappingKeyVersion, iv, authTag, ciphertext }`), key version number, wrapping KEK identifier, and `ACTIVE`/`RETIRED` lifecycle status. Keeping DEKs in PostgreSQL while KEKs stay external (`PGDESK_ENCRYPTION_KEYS`) enables `O(N_orgs)` KEK rotation without touching storage objects.
2. **`uploaded_files` encryption columns:** Explicitly distinguishes legacy plaintext rows (`encryption_version = 0`) from encrypted `PGDENC` v1 rows (`encryption_version = 1`) and records which org DEK `key_version` encrypted each file (`encryption_key_version`), preventing accidental plaintext fallback and enabling keyset-paginated legacy migration.

### 4.2 Proposed Schema Changes (`0021_*`)
1. **New table `organization_encryption_keys`:**
   - `id`: `serial PRIMARY KEY`
   - `organization_id`: `integer NOT NULL REFERENCES organizations(id)`
   - `key_version`: `integer NOT NULL` (`CHECK (key_version >= 1)`)
   - `wrapped_key`: `text NOT NULL` (or `jsonb NOT NULL` storing serialized `WrappedDataKey`)
   - `wrapping_key_version`: `text NOT NULL` (denormalized from `WrappedDataKey.wrappingKeyVersion` for indexed KEK-rotation queries)
   - `status`: `text NOT NULL DEFAULT 'ACTIVE'` (`CHECK (status IN ('ACTIVE', 'RETIRED'))`)
   - `created_at`: `timestamp NOT NULL DEFAULT now()`
   - `rotated_at`: `timestamp` (nullable)
   - **Constraints & Indexes:**
     - `UNIQUE (organization_id, key_version)`
     - Partial `UNIQUE (organization_id) WHERE status = 'ACTIVE'` (guarantees at most one active DEK per organization)
     - `INDEX (wrapping_key_version, status)` (speeds up KEK rotation batches)
   - **Concurrency-safe provisioning:** Lazy creation on an org's first private upload uses a short transaction (`INSERT ... ON CONFLICT DO NOTHING` followed by `SELECT ... FOR UPDATE WHERE organization_id = $1 AND status = 'ACTIVE'`) so concurrent uploads for a new organization safely share `key_version = 1`.
2. **New columns on `uploaded_files` (`src/db/schema.ts:986–1018`):**
   - `encryption_version`: `integer NOT NULL DEFAULT 0` (`CHECK (encryption_version IN (0, 1))`)
   - `encryption_key_version`: `integer` (nullable; `CHECK ((encryption_version = 0 AND encryption_key_version IS NULL) OR (encryption_version >= 1 AND encryption_key_version >= 1))`)
   - **Index:** `(encryption_version, is_private, status)` to drive bounded, resumable legacy migration queries without full table scans.

### 4.3 Backward Compatibility & Existing Records
- **Backward-compatible additive DDL:** Adding `organization_encryption_keys` and nullable/defaulted columns (`encryption_version NOT NULL DEFAULT 0`, `encryption_key_version NULL`) to `uploaded_files` is 100% additive.
- **How existing records are handled:** Every pre-existing row in `uploaded_files` automatically receives `encryption_version = 0` and `encryption_key_version = NULL` without rewriting table data or touching existing files on disk/R2. Existing `uploaded_files` rows remain readable immediately after cutover via the controlled `encryption_version === 0` path.
- **Test fixture note:** `src/server/routes/files.http.test.ts` (`:187–205, 778–795`) constructs `UploadedFileRecord` objects manually; when Stage 1 is implemented, those test fixtures must include `encryptionVersion: 0, encryptionKeyVersion: null` (or defaults).

### 4.4 Rollback & Recovery Limitations
- **Before any encrypted rows exist (`encryption_version = 1` count = 0):** Migration `0021_*` is cleanly reversible by dropping the two columns on `uploaded_files` and dropping `organization_encryption_keys`.
- **Once `encryption_version = 1` rows are written:** Dropping `organization_encryption_keys` or `encryption_key_version` **MUST NOT** be performed without first decrypting/migrating all `encryption_version = 1` objects back under an approved rollback plan — otherwise encrypted blobs in `uploads/` and R2 lose their DEK metadata and become unreadable.
- Because new uploads use `encryption_version = 1` while legacy rows remain `encryption_version = 0`, application rollback to older code that lacks `PGDENC` decryption will fail to render newly encrypted `v1` files (safe failure, no corruption).

---

## 5. Step C — Legacy Document Compatibility & Resumable Migration Plan

### 5.1 Identifying Legacy Plaintext Records
Legacy private plaintext records are uniquely identified by:
```sql
SELECT id, organization_id, storage_key, provider, category, file_name, mime_type, content_base64
FROM uploaded_files
WHERE is_private = true
  AND status = 'READY'
  AND encryption_version = 0
  AND id > $lastId
ORDER BY id ASC
LIMIT $batchSize;
```
- `PENDING_UPLOAD` rows are excluded because they have not been finalized and are expired by `cleanupExpiredUploads` (`files.ts:246–298`).
- `DELETED` rows are excluded because `content_base64` is already `null` and storage objects are deleted.

### 5.2 Controlled Legacy Reads During Transition
- **New private uploads** always write `encryption_version = 1` and `encryption_key_version >= 1`.
- **Legacy private reads (`file.encryptionVersion === 0`):**
  1. Enforce the exact same `requireAuth`, `organizationId`, `status === 'READY'`, and `canAccessUploadedFile` (`tenants` link) checks as encrypted reads.
  2. Retrieve raw bytes via `storage.downloadObject(file.storageKey, file.contentBase64)`.
  3. **Integrity guard:** Check `!isEncryptedEnvelopeBuffer(buf)`. If a row marked `encryption_version = 0` contains `PGDENC` envelope bytes, **fail closed (`500`)** and alert rather than serving raw ciphertext to the client.
  4. Stream plaintext with `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.
- **Encrypted reads (`file.encryptionVersion >= 1`):** Never fall back to plaintext on missing keyring, missing org DEK, key version mismatch, GCM auth tag failure, or AAD mismatch.

### 5.3 Idempotent, Resumable, Verified Legacy Re-Encryption Design *(Blocked Until Approval Gate)*
To be implemented as an explicit, operator-invoked CLI/maintenance job **only after** Mandatory Approval Gate sign-off:

1. **Keyset-paginated batching:** Process records in bounded batches using `WHERE id > lastId AND is_private = true AND status = 'READY' AND encryption_version = 0 ORDER BY id ASC LIMIT batchSize` (saving `lastId` checkpoint per batch so interrupted runs resume without re-scanning completed rows).
2. **Per-record crash-safe algorithm:**
   1. Ensure the record's `organization_id` has an `ACTIVE` wrapped DEK in `organization_encryption_keys` (unwrap DEK in memory).
   2. Download legacy plaintext via `storage.downloadObject(file.storageKey, file.contentBase64)`. If missing, log `fileId` error (no PII/content) and skip without mutating the DB row.
   3. If `isEncryptedEnvelopeBuffer(plaintext)` is already `true`, abort that record and flag anomaly (never double-encrypt).
   4. Generate a **new** `targetStorageKey = buildStorageKey(file.organizationId, file.category, file.fileName)` so the original legacy object at `oldStorageKey` is **never overwritten in place** prior to DB commit.
   5. Encrypt into `ciphertextEnvelope = encryptBinaryEnvelope(plaintext, orgDek, { organizationId, storageKey: targetStorageKey, category: file.category, keyVersion: orgKey.keyVersion })`.
   6. **Pre-commit in-memory verification:** Decrypt `ciphertextEnvelope` via `decryptBinaryEnvelope(...)` and assert `Buffer.compare(decrypted, plaintext) === 0`.
   7. Write `ciphertextEnvelope` to storage under `targetStorageKey` (R2 `PutObjectCommand` with `application/octet-stream`, or disk write for `local`/`local_db`).
   8. **Post-write read-back verification:** Download `writtenBytes = storage.downloadObject(targetStorageKey, targetB64)` from storage, decrypt `writtenBytes` via `decryptBinaryEnvelope(...)`, and assert `Buffer.compare(readBackPlaintext, plaintext) === 0`.
   9. **Atomic conditional DB update:**
      ```sql
      UPDATE uploaded_files
      SET storage_key = $targetStorageKey,
          external_url = $targetExternalUrl,
          content_base64 = $targetContentBase64OrNull,
          encryption_version = 1,
          encryption_key_version = $orgKeyVersion
      WHERE id = $fileId
        AND organization_id = $orgId
        AND encryption_version = 0
        AND status = 'READY'
      RETURNING id;
      ```
      - If `0` rows are returned (e.g., concurrent `DELETE` or duplicate worker already migrated the row), delete `targetStorageKey` cleanly and continue without error.
   10. **Gated legacy plaintext cleanup:** **Do NOT delete `oldStorageKey` automatically during initial migration unless explicitly authorized at Stage 2 of the Approval Gate.** Once verified encrypted storage and DB recovery have been confirmed, a separate approved sweep (or post-commit step) deletes `oldStorageKey`. If deleting `oldStorageKey` fails, log only `{ fileId, action: 'LEGACY_CLEANUP_RETRY' }` — the DB already serves the verified encrypted object.
3. **Failure guarantees:**
   - Process crash before step 9 leaves `uploaded_files` pointing to intact `oldStorageKey` (`encryption_version = 0`); orphaned `targetStorageKey` can be safely cleaned or ignored.
   - Re-running the job is idempotent because committed rows have `encryption_version = 1` and are excluded by the query predicate and conditional `UPDATE`.

---

## 6. Step D — Key Provisioning, Rotation, Backup, Escrow & Recovery

### 6.1 Initial Key Provisioning
1. Generate a 256-bit (32-byte) canonical base64url KEK outside Git and outside PostgreSQL:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```
2. Configure environment variables in the deployment secret manager:
   - `PGDESK_ENCRYPTION_KEYS='{"k1":"<43-char-base64url-key>"}'`
   - `PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION='k1'`
   - *(Validated at load time by `createEncryptionKeyring` in `src/lib/encryption.ts:37–64` — rejects non-JSON, invalid version IDs, non-canonical base64url, lengths `!= 32`, or missing active version.)*
3. Per-organization DEKs (`key_version = 1`) are lazily generated via `generateOrganizationDataKey()`, wrapped with `wrapOrganizationDataKey(dek, keyring)`, and persisted in `organization_encryption_keys` on the organization's first private upload or legacy migration run.

### 6.2 Key Storage & Separation
- **KEKs (`PGDESK_ENCRYPTION_KEYS`):** Stored **only** in the deployment platform secret manager / container runtime environment (never committed to Git, never stored in PostgreSQL, never written to `uploads/`, R2 metadata, or application logs).
- **Wrapped Org DEKs (`organization_encryption_keys.wrapped_key`):** Stored in PostgreSQL encrypted under the KEK (`pgdesk:wrapped-data-key:v1:<wrappingKeyVersion>`).
- **Document Ciphertexts:** Stored in `uploads/`, R2/S3/GCS, or `uploaded_files.content_base64` (`local_db`), encrypted under the org DEK (`pgdesk:file:v1:...`).

### 6.3 Key Backup & Off-Site Escrow
- Back up the full `PGDESK_ENCRYPTION_KEYS` JSON map (retaining **all** historical KEK versions still referenced by live rows or retained database backups, plus `PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION`) in an encrypted, access-controlled secret vault / offline split-custody escrow **strictly separate** from both PostgreSQL dumps (`pg_dump`) and R2/`pgdesk_uploads` backups.
- Coordinate key-escrow verification with Phase 7 (`docs/security/BACKUP_AND_RESTORE.md` and `docs/DATA_PROTECTION.md:32–44`) so isolated restore drills explicitly prove that escrowed keys + restored DB + restored storage decrypt private documents end-to-end.

### 6.4 Key Rotation & Previous-Key Compatibility

#### A. KEK Rotation (`k1` -> `k2`) — Zero File Re-Encryption
1. Generate `k2` (`32` random bytes, canonical base64url) and add it alongside `k1` in `PGDESK_ENCRYPTION_KEYS`:
   - `PGDESK_ENCRYPTION_KEYS='{"k1":"<old-key>","k2":"<new-key>"}'`
   - `PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION='k2'`
2. Deploy updated keyring. Existing `k1`-wrapped DEKs remain readable via `unwrapOrganizationDataKey()`, while new org DEKs use `k2`.
3. Run the KEK rewrap maintenance job (`O(N_orgs)`): for every row in `organization_encryption_keys` where `wrapping_key_version != 'k2'`, call `rewrapOrganizationDataKey(row.wrappedKey, keyring, 'k2')` (`src/lib/encryption.ts:181–194`) and update `wrapped_key`, `wrapping_key_version = 'k2'`, and `rotated_at = now()`. **Zero R2/disk document blobs are touched.**
4. Confirm zero rows remain with `wrapping_key_version = 'k1'` before retiring `k1` from the runtime environment. **Retain `k1` in offline escrow** for as long as historical PostgreSQL backups (containing `k1`-wrapped DEKs) remain within the backup retention window (e.g., 30 daily / 12 weekly per `docs/DATA_PROTECTION.md:24`).

#### B. Organization DEK Rotation (`key_version` `1` -> `2`)
1. Inside a transaction on `organization_encryption_keys`:
   - Update the current `ACTIVE` row (`key_version = 1`) to `status = 'RETIRED', rotated_at = now()`.
   - Insert `key_version = 2, status = 'ACTIVE'` with a fresh `generateOrganizationDataKey()` wrapped under `keyring.activeVersion`.
2. **Previous-key compatibility:** New private uploads immediately encrypt with `key_version = 2` (`uploaded_files.encryption_key_version = 2`). Existing documents with `encryption_key_version = 1` remain decryptable seamlessly because `GET /api/files/:id` looks up `(organization_id, file.encryptionKeyVersion)` regardless of whether that DEK row is `ACTIVE` or `RETIRED`.
3. Optionally, an operator can run a background re-encryption pass targeting `WHERE organization_id = $orgId AND encryption_version = 1 AND encryption_key_version < $targetKeyVersion` using the same crash-safe write-verify-flip pattern as Step C.

### 6.5 Compromised-Key Response
- **Suspected KEK Compromise (`k1` exposed):**
  1. Immediately provision `k_new`, add alongside `k1` in `PGDESK_ENCRYPTION_KEYS`, and set `PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION='k_new'`.
  2. Rewrap all `organization_encryption_keys` rows to `k_new`.
  3. **Rotate every organization's DEK** (`key_version` `N -> N+1`) and re-encrypt all private `uploaded_files` across organizations (because an attacker holding both old `k1` and a historical DB dump could unwrap old org DEKs).
  4. Verify zero files remain on old `key_version`, delete old wrapped DEK rows/objects per retention policy, and remove `k1` from runtime `PGDESK_ENCRYPTION_KEYS`.
- **Suspected Single-Org DEK Compromise (`orgId`, `key_version = v`):**
  1. Rotate that organization's DEK (`v -> v+1`).
  2. Re-encrypt that organization's `uploaded_files` from `encryption_key_version = v` to `v+1` with read-back verification.
  3. Once verified, retire/purge `key_version = v` for that organization and delete superseded storage objects.

### 6.6 Lost-Key Recovery Limitations
- AES-256-GCM provides **no backdoor**: if a KEK version is permanently lost from both runtime secrets and off-site key escrow while `organization_encryption_keys` rows (live or in backups) still depend on it, all private documents wrapped by that KEK are **cryptographically unrecoverable**.
- Mitigations:
  1. Mandatory startup keyring validation in production (Phase 9 `SEC-09`) so missing/malformed keys fail closed at boot before serving traffic.
  2. Dual-custody off-site key escrow separated from DB and R2 backups.
  3. Isolated restore drills (Phase 7 `SEC-07`) verifying key-escrow recovery and document decryption prior to production launch.

---

## 7. Step E — Required Test Matrix & Mandatory Approval Gate

### 7.1 Required Test Scenarios (15 Mandatory Cases)
Implementation must add unit, storage, and HTTP tests (mocked R2 + `local_db` + `local`, zero live DB/network calls) covering all 15 scenarios below, plus updating `src/server/routes/files.http.test.ts` fixtures and `KYC_DOCUMENT` presign/redirect expectations:

1. **Upload & encrypted storage (`local_db`, `local`, mocked R2):** Private upload (`KYC_DOCUMENT`, `OTHER`, `folder: 'id-docs'`) stores `PGDENC` envelope bytes on disk / in `content_base64` / in R2 (`ContentType: 'application/octet-stream'`) and never stores plaintext bytes (`encryptionVersion = 1, encryptionKeyVersion = 1`).
2. **Successful download & decryption:** Authenticated authorized download via `GET /api/files/:id` (and `?format=json` returning `{ mode: 'stream', url: null }`) decrypts `PGDENC` bytes identically to the original plaintext with `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.
3. **Wrong key:** Decrypting with a mismatched DEK or wrong KEK version fails closed (`500`/`503`) with zero plaintext fallback.
4. **Invalid authentication tag:** Flipping any bit in the 16-byte GCM auth tag fails decryption closed.
5. **Corrupted ciphertext / tampered AAD:** Truncated envelope, malformed header, or cross-organization / cross-storageKey / category AAD swap fails decryption closed.
6. **Missing keyring fail-closed:** Missing or invalid `PGDESK_ENCRYPTION_KEYS` / `PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION` returns `503` on private upload and encrypted download without exposing key details.
7. **Key rotation (KEK & org DEK) + previous-key read:** Rotating KEK (`k1 -> k2` via `rewrapOrganizationDataKey`) and rotating org DEK (`key_version 1 -> 2`) keeps older `encryption_key_version = 1` documents readable while new uploads use `key_version = 2`.
8. **Legacy document download (`encryption_version = 0`):** Pre-cutover plaintext rows remain readable via the controlled legacy path, while `encryption_version = 0` rows containing `PGDENC` magic bytes are rejected fail-closed.
9. **Legacy-to-encrypted migration:** Migrating `encryption_version = 0` private records encrypts into `targetStorageKey`, passes pre-commit and post-write read-back decryption verification, and atomically updates DB to `encryption_version = 1`.
10. **Interrupted migration:** Simulating failure after storage write (before DB commit) or mid-batch leaves original legacy plaintext intact and resumes cleanly via keyset pagination.
11. **Duplicate / concurrent migration:** Running the migration twice or concurrently skips already-migrated rows (`WHERE encryption_version = 0`) and cleans up unused `targetStorageKey` without corrupting data.
12. **Organization isolation:** Cross-organization `GET /api/files/:id` or `DELETE /api/files/:id` returns `404`; cross-org AAD cannot decrypt swapped objects.
13. **Unauthorized download & RBAC:** Unauthenticated (`401`), unassigned `MANAGER` (`403`), and other `TENANT` (`403`) requests are denied on both encrypted and legacy private files.
14. **File deletion:** `DELETE /api/files/:id` removes encrypted storage objects and clears DB state while preserving existing `TENANT` attached-document guards.
15. **R2 and local storage parity + presign/redirect rejection:** `POST /api/files/presign` returns `501` (`fallback: true`) for private files even when `STORAGE_PROVIDER=r2`; `POST /api/files/confirm` rejects private `PENDING_UPLOAD` records; `GET /api/files/:id` never issues `302` or signed R2 URLs for private files; non-private categories preserve R2 presigned PUT and `302`/redirect behavior.

### 7.2 Mandatory Approval Gate Checklist

Per `ORIGINAL_REQUEST.md` §5 ("Mandatory approval gate"):
- **Stage 1 — New-Upload Encryption & Static Migration `0021_*` (APPROVED & IMPLEMENTED):**
  - [x] Approved Option 1 key hierarchy (external KEKs in `PGDESK_ENCRYPTION_KEYS` + per-org wrapped DEKs in `organization_encryption_keys`) and `PGDENC` v1 binary envelope format.
  - [x] Confirmed Policy Decision #1: Flipped `PAYMENT_PROOF` to `isPrivate: true` (`KYC_DOCUMENT`, `PAYMENT_PROOF`, `OTHER`, and `folder` `'id-docs'`/`'receipts'`).
  - [x] Confirmed Policy Decision #2: Added `PGDESK_ENCRYPTION_KEYS` and `PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION` placeholders + local dev generation instructions to `.env.example`, `.env.production.example`, and `docker-compose.yml` (fail closed `503` when unset).
  - [x] Implemented Stage 1 code + tests + static Drizzle migration `0021_smooth_moonstone.sql` (offline `db:generate` only; **no** DB connection or migration execution).
- **Stage 2 — Legacy Plaintext Migration & Cleanup (NOT APPROVED / PAUSED):**
  - [ ] Explicitly approve executing migration `0021_*` against a target database and running the resumable legacy re-encryption job (`encryption_version = 0` -> `1`).
  - [ ] Explicitly approve deleting verified legacy plaintext objects (`oldStorageKey`) only after post-write read-back decryption verification and recovery checks succeed.
