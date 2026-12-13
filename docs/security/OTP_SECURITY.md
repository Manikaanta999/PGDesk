# PGMantra Password-Reset & OTP Security (`SEC-01`)

**Status:** Implemented for Password Reset (`POST /api/auth/forgot-password`, `POST /api/auth/reset-password`)  
**Scope:** Phase 1 Security Hardening (`SEC-01`)

---

## 1. Password-Reset OTP HMAC-SHA-256 Design

Six-digit OTP codes have only `10^6` possible values (`000000`–`999999`), which makes unkeyed/unsalted SHA-256 hashes trivially reversible via offline dictionary or rainbow-table precomputation if database backups or `users` rows are exposed.

Password-reset OTPs in `src/lib/security.ts` and `src/server/routes/auth.ts` now use a dedicated, domain-separated, versioned **HMAC-SHA-256** scheme:

### 1.1 OTP Generation
- `generateSixDigitOtp()` (`src/lib/security.ts`) uses:
  `crypto.randomInt(0, 1_000_000).toString().padStart(6, '0')`
- Full uniform `000000`–`999999` (`1,000,000` possible codes), fixing the prior `100000`–`999998` range restriction.

### 1.2 Dedicated Secret & Fail-Closed Configuration
- **Active Key:** `PGDESK_RESET_OTP_HMAC_KEY`
  - Must be at least 32 bytes UTF-8 with sufficient character diversity (`>= 8` distinct characters).
  - Must NOT use known placeholder strings (`replace-with-...`, `change_me`, etc.).
  - Must be **strictly distinct** from `SESSION_SECRET` (rejected if equal to `SESSION_SECRET`).
  - **No fallback to `SESSION_SECRET`** and **no ephemeral auto-generation** in any environment.
- **Active Key ID (optional):** `PGDESK_RESET_OTP_HMAC_KEY_ID` (defaults to `k1`; matches `/^[A-Za-z0-9._-]{1,32}$/`).
- **Rotation Keyring (optional):** `PGDESK_RESET_OTP_HMAC_KEYS` (JSON object `{ "<keyId>": "<secret>" }`).
  - Every key in `PGDESK_RESET_OTP_HMAC_KEYS` is validated with the same strength, placeholder, and `!== SESSION_SECRET` checks.
  - If `PGDESK_RESET_OTP_HMAC_KEY_ID` is also present inside `PGDESK_RESET_OTP_HMAC_KEYS`, its secret must match `PGDESK_RESET_OTP_HMAC_KEY`.
- **Fail-Closed HTTP Behavior:** When `AUTH_EMAIL_PASSWORD_RESET_ENABLED="true"` and email delivery is configured, a missing, weak, placeholder, malformed, or `SESSION_SECRET`-colliding `PGDESK_RESET_OTP_HMAC_KEY` causes both `POST /api/auth/forgot-password` and `POST /api/auth/reset-password` to fail closed with **HTTP 503** without leaking key state, OTP values, or digests.
- **Feature Flag Default:** `AUTH_EMAIL_PASSWORD_RESET_ENABLED`, `AUTH_EMAIL_VERIFICATION_ENABLED`, and `AUTH_SMS_OTP_ENABLED` all remain `"false"` by default in `.env.example`.

### 1.3 Domain Separation & Stored Digest Format
Each reset OTP digest is bound to canonical context fields using null-byte (`\0`) framing so no field can collide with another:

```text
HMAC-SHA-256(
  key = keyring[activeKeyId],
  message = "pgdesk:otp:v1\0" + keyId + "\0" + purpose + "\0" + String(userId) + "\0" + normalizedOtp
)
```

Where:
- `version`: `"v1"`
- `keyId`: active key identifier (e.g., `"k1"`)
- `purpose`: `"password_reset"` (`PASSWORD_RESET_OTP_PURPOSE`)
- `userId`: canonical immutable positive integer `users.id` (resolved inside `otpGuard.withLockedUser` for both generation and verification, allowing email or `+91` phone lookup for the same account)
- `normalizedOtp`: trimmed 6-digit numeric string (`/^\d{6}$/`)

Stored in `users.reset_token_hash` (`text`):

```text
hmac-sha256:v1:<keyId>:<64-hex-hmac-digest>
```

### 1.4 Constant-Time Verification & Legacy Digest Rejection
`verifyPasswordResetOtp()` (`src/lib/security.ts`):
1. Requires valid keyring configuration (fails closed on missing/invalid keys).
2. Validates `userId` (`> 0` safe integer), `purpose` (`/^[a-z0-9_-]{1,64}$/`), and `otp` (`/^\d{6}$/`).
3. Strictly parses `storedHash` as `hmac-sha256:v1:<keyId>:<64-hex>` and rejects:
   - Legacy 64-char hex SHA-256 digests (`hashToken(...)`)
   - Empty, truncated, non-hex, or malformed strings
   - Unknown or retired `keyId` values not present in the active keyring
4. Computes the expected 32-byte raw HMAC digest and compares using `crypto.timingSafeEqual` on fixed 32-byte buffers.
5. **No legacy SHA-256 fallback** exists for password reset.

---

## 2. Key Rotation Procedure

1. Generate a new 32-byte key (`crypto.randomBytes(32).toString('base64url')`).
2. Keep the previous key in `PGDESK_RESET_OTP_HMAC_KEYS` under its existing keyId (`"k1"`), and set the new key as active:
   - `PGDESK_RESET_OTP_HMAC_KEY="<new-key>"`
   - `PGDESK_RESET_OTP_HMAC_KEY_ID="k2"`
   - `PGDESK_RESET_OTP_HMAC_KEYS='{"k1":"<old-key>"}'`
3. Deploy. Newly issued OTPs are signed with `k2` (`hmac-sha256:v1:k2:...`), while unconsumed OTPs issued before the rotation (`hmac-sha256:v1:k1:...`) still verify during their 15-minute TTL.
4. After at least 15 minutes (the maximum password-reset OTP TTL), remove `"k1"` from `PGDESK_RESET_OTP_HMAC_KEYS`.

---

## 3. Preserved Controls & Related Hardening Fixes

- **TTL & Single-Use Consumption:** 15-minute expiry (`resetTokenExpiresAt`); cleared atomically on successful reset (`resetTokenHash = null`, `resetTokenExpiresAt = null`).
- **Rate Limits & Lockout:** Preserves IP limits (`10/15m` forgot, `15/15m` reset), HMAC-keyed per-account identifier & per-user limits (`3/15m` forgot, `10/15m` reset), progressive cooldown `[0, 0, 30, 120, 900]` seconds, and 5-attempt invalidation via `otpGuard.withLockedUser` (`SELECT ... FOR UPDATE`).
- **Delivery Rollback:** If `sendEmail` fails during `/forgot-password`, `resetTokenHash` and `resetTokenExpiresAt` are cleared if unchanged (`u.resetTokenHash === prepared.codeHash`).
- **No OTP / Digest Leakage:** Neither plaintext OTPs nor HMAC digests nor key configuration details are returned in API responses or written to `console.*` logs.
- **Deterministic Non-Unique Phone Lookup (`src/server/otpGuard.ts`):** `users.phone` has a non-unique index (`users_phone_idx`). `otpGuard.withLockedUser` now locks all matching rows deterministically (`ORDER BY id ASC FOR UPDATE`) and uses `selectOtpGuardUser`:
  - Exact email match always resolves uniquely.
  - Phone lookup selects the single active user if exactly one active user matches, and **fails safely (`null`)** if multiple active accounts share a phone number (never selecting an arbitrary row).
- **Atomic Session & Firebase Revocation (`src/server/routes/auth.ts`):** On `/reset-password` (and `/logout-all`), Firebase refresh tokens are revoked fail-closed (`503` on failure) and `revokeAllUserSessions(updatedUser.id, currentNow, tx)` executes **inside** the `withLockedUser` database transaction alongside the `tokenVersion` increment and password hash update.

---

## 4. Flow Isolation & Scope Boundaries

| Flow / Module | Mechanism | Isolated from `SEC-01`? | Notes |
|---|---|---|---|
| **Password Reset (`/forgot-password`, `/reset-password`)** | `hashPasswordResetOtp` / `verifyPasswordResetOtp` (`PGDESK_RESET_OTP_HMAC_KEY`) | Target of `SEC-01` | Hardened in Phase 1. |
| **Invitations (`src/server/invitations.ts`)** | 256-bit random token (`createInvitationToken`) + `hashToken` (SHA-256) | Yes | High-entropy 256-bit tokens are not vulnerable to low-entropy precomputation; unchanged. |
| **Rate Limit Bucket Keys (`src/lib/security.ts`)** | `checkRateLimit` (`hashToken(key)`) + `deriveRateLimitKey` | Yes | Unchanged. |
| **Pricing Publication Step-Up OTP (`src/server/pricing/pricingPublicationOtp.ts`)** | Separate `computePricingOtpHash` / `verifyPricingOtpHash` (`PRICING_OTP_SECRET`) + `pricing_publication_challenges` table | Yes | Independent hardened HMAC implementation; unchanged. |
| **Account Verification & Contact Change (`/api/auth/verify-otp`, `/api/account/email-change/*`, `/api/account/phone-change/*`)** | Still uses `hashToken` / `verifyTokenHash` (`AUTH_EMAIL_VERIFICATION_ENABLED="false"`, `AUTH_SMS_OTP_ENABLED="false"`) | Yes (deferred) | Must remain disabled (`false`) until upgraded to context-bound HMAC and wired with real email/SMS delivery. |
| **Password Hashing & Session Tokens (`hashPassword`, `signSessionToken`)** | `scryptSync` + `SESSION_SECRET` HMAC | Yes | Unchanged in Phase 1 (`SEC-05` covers password policy). |

---

## 5. Safe Legacy Reset-Code Invalidation Plan (Review Only — Not Executed)

Because `verifyPasswordResetOtp()` rejects legacy 64-character hex SHA-256 digests with **no fallback**, any pre-existing unconsumed `users.reset_token_hash` values will already fail verification. Before enabling `AUTH_EMAIL_PASSWORD_RESET_ENABLED="true"` on any environment that previously issued legacy reset tokens, operators should inspect and clear non-`v1` values using the following transactional maintenance SQL:

```sql
-- Step 1: Preview legacy/non-v1 reset tokens (read-only)
SELECT COUNT(*) AS legacy_reset_token_count
FROM users
WHERE reset_token_hash IS NOT NULL
  AND reset_token_hash NOT LIKE 'hmac-sha256:v1:%';

-- Step 2: Transactionally clear legacy reset tokens (does not touch passwords, sessions, or lockout counters)
BEGIN;

UPDATE users
SET reset_token_hash = NULL,
    reset_token_expires_at = NULL,
    updated_at = NOW()
WHERE reset_token_hash IS NOT NULL
  AND reset_token_hash NOT LIKE 'hmac-sha256:v1:%';

COMMIT;
```

**Notes:**
- No automatic migration was executed against any database during Phase 1.
- The `UPDATE` only clears `reset_token_hash` and `reset_token_expires_at` for non-`hmac-sha256:v1:%` rows; active `v1` HMAC tokens, `password_hash`, `token_version`, and lockout state are preserved.
