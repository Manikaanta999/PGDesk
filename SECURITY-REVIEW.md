# PGMantra Phase 1A Authentication Security Review

**Review date:** 2026-11-25
**Scope:** Read-only source and test review of authentication, authorization, tenant isolation, sessions, invitations, rate limits, and platform administration. No database or external service was accessed.

## 1. Executive summary

**Verdict: NO-GO for production under the intended security guarantees.** Two confirmed medium-severity authentication weaknesses remain:

1. Firebase ID-token authentication does not enforce the application's token-version or session-revocation state.
2. Password-reset OTP attempts are limited by source IP, but not by target account.

The second issue is reduced in the documented Compose deployment because password-reset and email-verification features default to disabled and are not enabled there. Do not enable them until account-level OTP throttling is implemented. No confirmed cross-organization IDOR was identified in the routes reviewed.

This is a repository review, not a penetration test. Database-backed behavior and deployment runtime configuration were not independently verified.

## 2. Findings summary

| ID | Severity | File and lines | Finding | Confidence | Production impact |
|---|---|---|---|---:|---|
| F-1 | MEDIUM | [src/middleware/auth.ts](src/middleware/auth.ts#L231) lines 231–281 | Firebase-authenticated requests bypass application token-version and session-revocation checks. | 9/10 | Blocks claims of immediate session revocation for Google/Firebase-authenticated users. |
| F-2 | MEDIUM | [src/server/routes/auth.ts](src/server/routes/auth.ts#L269) lines 269–303 | Password-reset OTP attempts are limited by IP but not by target account. | 8/10 | Keep password reset and OTP verification disabled until account-level throttling exists. |

## 3. Confirmed vulnerabilities

### F-1 — Firebase ID tokens bypass application revocation controls

**Affected function:** Firebase authentication path in `requireAuth`
**Evidence:** [src/middleware/auth.ts](src/middleware/auth.ts#L231) lines 231–281 verifies Firebase identity and resolves the application user without checking application `tokenVersion` or a server-side session record. Application-session authentication does perform those checks.

Password changes, administrator password resets, and “revoke other sessions” update application token/session state in [src/server/routes/account.ts](src/server/routes/account.ts#L222) and [src/server/routes/adminAuth.ts](src/server/routes/adminAuth.ts#L112). Those changes do not invalidate an already-issued Firebase ID token through the Firebase-authentication path. A holder of a stolen ID token may continue to authenticate until that token expires; an associated refresh token is not revoked by these application operations.

**Impact:** Revocation and password-reset flows do not provide consistent immediate containment for Firebase-authenticated accounts.

**Recommendation:** Route Firebase sign-ins through revocable application sessions, or enforce Firebase revocation and application token-version checks on every Firebase-authenticated request. Include Firebase credentials in session-revocation tests.

**Production status:** Blocks reliance on immediate revocation for Google/Firebase-authenticated users.

### F-2 — Password-reset OTP has no target-account attempt limit

**Affected function:** Password-reset handler
**Evidence:** [src/server/routes/auth.ts](src/server/routes/auth.ts#L269) applies a 15-request limit keyed by source IP; the reset-code verification is in lines 294–303. Codes are six digits and expire after 15 minutes. There is no per-account attempt counter in [src/db/schema.ts](src/db/schema.ts#L154).

An attacker able to distribute attempts across source IPs can make guesses against a known account without exhausting one account-specific budget. The same IP-only design protects OTP verification at [src/server/routes/auth.ts](src/server/routes/auth.ts#L115).

**Impact:** Distributed guessing increases the chance of unauthorized password reset.

**Recommendation:** Add an atomic account-level attempt limit and an account-wide or global OTP guessing control, retaining the existing IP limit. Test lockout, expiry, and single-use behavior through the reset flow.

**Production status:** Do not enable password reset or OTP verification until target-account throttling is added. In the documented Compose setup, these features default to disabled; this reduces exposure but leaves recovery unavailable.

## 4. Potential risks and unverified items

- **CSRF and browser security headers:** No explicit CSRF token or Origin validation, Helmet, CSP, HSTS, or equivalent application response-header policy was found in the reviewed app and Nginx configuration. Normal production cookies are `HttpOnly`, `Secure`, and `SameSite=Lax`; embedded authentication intentionally uses `SameSite=None`. No exploitable cross-origin write was demonstrated. Browser-test embedded flows and configure compatible frame, CSP, `nosniff`, and HSTS policies.
- **Proxy trust is topology-dependent:** The application trusts one proxy hop. This matches the documented Compose topology where Nginx fronts the app and forwards client address/protocol. Revalidate `req.ip` and rate limits if the app is exposed directly or the proxy chain changes.
- **Live identity and database constraints:** No database was accessed. Runtime database identity, applied migration state, and production constraints remain unverified.
- **OTP feature configuration:** The documented Compose service does not pass the email-verification or password-reset feature flags, which default to disabled. Confirm this is intentional before enabling the flows.

The rate-limit UTC-naive timestamp mismatch previously identified has been corrected in the current [src/lib/security.ts](src/lib/security.ts#L151): raw SQL timestamp values are normalized to UTC-naive text, matching the existing `timestamp without time zone` column. A non-UTC timezone regression test is present in [src/lib/security.test.ts](src/lib/security.test.ts#L247). The PostgreSQL-backed rate-limit behavior was not verified during this audit.

## 5. Passed controls

- Public Owner, Manager, and Tenant registration is rejected; account creation is invitation-based.
- Invitation tokens use cryptographically secure randomness, are stored as hashes, expire, and are single-use. Acceptance uses transaction and row-locking protections and does not accept caller-selected role or tenant scope.
- Production demo login is rejected.
- Application HMAC sessions have expiry, server-side session records, revocation checks, and token-version invalidation.
- Password hashing and existing account identifiers are preserved.
- Organization/property authorization helpers require organization scope; manager access is limited to assigned properties. Tenant portal records are derived from the authenticated tenant.
- Platform routes require platform-admin authorization; ordinary organization roles are not granted access to those routes.
- The Super Admin bootstrap is CLI-only, requires explicit confirmation, uses an advisory lock, and checks for an existing platform organization.
- Database queries in reviewed routes use Drizzle parameterization.
- The documented Compose topology isolates PostgreSQL and exposes the app behind Nginx rather than publishing the application port.

These are source-level findings, not proof of deployed runtime behavior.

## 6. Route-by-route authorization review

- **Health/auth:** Health and auth configuration are public by design. Registration rejects requests. Login, OTP, reset, demo, and logout are in [src/server/routes/auth.ts](src/server/routes/auth.ts#L67).
- **Invitations:** Acceptance is public but requires a valid single-use token. Creation and revocation require `OWNER`; the routes are in [src/server/routes/invitations.ts](src/server/routes/invitations.ts#L16). Acceptance binds role, organization, tenant, email, expiry, and invitation state in [src/server/invitations.ts](src/server/invitations.ts#L63).
- **Platform administration:** Platform routes apply authentication and platform-admin checks before organization creation, owner invitations, or revocation in [src/server/routes/platform.ts](src/server/routes/platform.ts#L18).
- **Account/admin:** Account operations require authentication. Administrative user/password operations are owner-gated and organization-scoped in [src/server/routes/account.ts](src/server/routes/account.ts#L54) and [src/server/routes/adminAuth.ts](src/server/routes/adminAuth.ts#L16).
- **Public listing/cron:** Public property listing and enquiries are intentionally public; enquiry eligibility is checked and rate-limited in [src/server/routes/public.ts](src/server/routes/public.ts#L171). Cron routes require the configured bearer secret in [src/server/routes/cron.ts](src/server/routes/cron.ts#L11).
- **Owner/manager workspace:** Property, tenant, billing, and operations routes apply role and organization/property checks in [src/server/routes/properties.ts](src/server/routes/properties.ts#L31), [src/server/routes/tenants.ts](src/server/routes/tenants.ts#L41), [src/server/routes/billing.ts](src/server/routes/billing.ts#L34), and [src/server/routes/operations.ts](src/server/routes/operations.ts#L38).
- **Tenant portal:** Portal routes require `TENANT`, derive records from the authenticated tenant, and check linked invoice/complaint ownership in [src/server/routes/tenantPortal.ts](src/server/routes/tenantPortal.ts#L137).

No confirmed cross-organization IDOR was found in the routes reviewed. This does not establish that every resource operation is safe under all database states.

## 7. Session and invitation review

Application sessions use signed tokens with expiry and a session ID, and middleware checks active-user state, token version, and session revocation. Password reset and application-session revocation update those controls. The Firebase path is the exception described in F-1.

Invitation tokens are high-entropy, stored hashed, placed in the URL fragment, and require a clean HTTPS origin in production. Invitation acceptance checks expiry, revocation, role and tenant scope, and consumes the invitation transactionally.

## 8. Rate-limit review

`checkRateLimit` uses a PostgreSQL upsert with a bounded `maxRequests + 1` sentinel. The current source normalizes raw SQL timestamps to UTC-naive text and preserves the existing timestamp column type. Unit coverage exercises normalization under `Asia/Kolkata`; the isolated PostgreSQL integration test is necessary to verify actual concurrency, reset-window, and cleanup behavior. No rate-limit integration test was run as part of this read-only audit.

Other rate-limit considerations:

- OTP controls are IP-only for target-account guessing (F-2).
- Correct client IP depends on the documented one-proxy topology.
- High-cardinality keys may require operational monitoring and cleanup verification.

## 9. Super Admin review

No public bootstrap route was found. The CLI bootstrap requires explicit confirmation, validates the password, acquires an advisory transaction lock, and refuses to proceed if the platform organization already exists in [scripts/bootstrap-platform-admin.ts](scripts/bootstrap-platform-admin.ts#L7). Platform endpoints are protected by platform-admin checks. Protect access to the bootstrap command and its runtime credentials operationally.

## 10. Test coverage and gaps

The repository includes unit tests for auth policy, roles, Firebase account resolution, property scope, invitations, and security helpers. HTTP tests cover public-registration rejection, unauthenticated route rejection, and malformed invitation input in [src/server/routes/authBoundary.http.test.ts](src/server/routes/authBoundary.http.test.ts#L59).

The database-backed invitation lifecycle test covers invitation concurrency and rate limiting in [src/server/invitations.integration.test.ts](src/server/invitations.integration.test.ts#L60), but skips without the dedicated isolated test database. It was not run during this audit.

Coverage gaps:

1. Firebase token invalidation after password reset and session revocation.
2. Account-level OTP guessing limits, lockout, expiry, and single use.
3. Authenticated cross-organization/property IDOR matrices, including wrong-role access.
4. Tenant access to another tenant's profile, bills, payments, complaints, and files.
5. Session revocation across every authentication method.
6. Browser tests for cookies, CSRF assumptions, embedded sign-in, and response headers.
7. Super Admin bootstrap race and authenticated platform-boundary integration tests.
8. Rate-limit reset/cleanup checks against the isolated PostgreSQL database under a non-UTC process timezone.

The repository test suite was not run specifically for this audit. The latest safe run available in this work session passed 115 tests and skipped one PostgreSQL integration test because the dedicated database URL was unavailable to the test process. The prompt's report of 12 successful database-backed repetitions was not independently verified here.

## 11. Remediation roadmap

### P0

- None confirmed by this review.

### P1

- Resolve the Firebase revocation gap and add authenticated regression tests before relying on password reset or “revoke other sessions” to contain a compromised Google-authenticated account.
- Add per-account OTP attempt controls before enabling password reset or email OTP verification.

### P2

- Add browser-verified CSRF/frame controls and security headers compatible with embedded authentication.
- Keep proxy trust aligned with the actual deployment topology.
- Monitor and verify rate-limit cleanup behavior against the isolated database.
- Explicitly configure and document password recovery in the production deployment after OTP throttling is fixed.

## 12. Production go-live checklist

1. Resolve F-1 or explicitly accept that Firebase credentials are not immediately revoked by application session operations.
2. Keep reset/OTP features disabled until F-2 is fixed and integration-tested.
3. Keep production demo mode disabled, validate the session secret, use HTTPS, and configure invitation email delivery.
4. Restrict PostgreSQL to the application network and preserve the intended reverse-proxy topology.
5. Protect Super Admin bootstrap execution and credentials.
6. Run the skipped isolated-PostgreSQL invitation/rate-limit tests only in the dedicated test environment.
7. Browser-test cookie, embedded-auth, CSRF, and response-header behavior in the actual deployment.
8. Verify migrations, database constraints, secrets, and runtime environment in an authorized deployment-readiness review.

## 13. Final decision

**Is PGMantra's Phase 1A authentication implementation safe enough to proceed to the next development phase?**
**Yes, conditionally for continued development; no for production release under the stated revocation and OTP security expectations until F-1 and F-2 are addressed or the affected features are explicitly kept disabled.**
