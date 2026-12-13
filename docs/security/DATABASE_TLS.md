# PGMantra PostgreSQL TLS Enforcement (`SEC-03`)

**Status:** `HARDENED` (Phase 3 `SEC-03`)  
**Scope:** Runtime pool (`src/db/connection.ts`, `src/db/index.ts`), Drizzle migrations (`src/db/drizzle.config.ts`), server startup validation (`server.ts`), Docker Compose (`docker-compose.yml`), and environment templates (`.env.example`, `.env.production.example`).

---

## 1. Security Policy Summary

In `NODE_ENV === 'production'`, **all** PostgreSQL connections enforce verified TLS (`{ rejectUnauthorized: true }` or `{ rejectUnauthorized: true, ca }`). There are **zero** production TLS bypasses, **zero** `rejectUnauthorized: false` fallbacks, and **zero** silent plaintext fallbacks for remote or production databases.

### Connection Paths Covered

| Path | Consumer | TLS Policy |
|---|---|---|
| `DATABASE_URL` | `getDatabasePoolConfig()`, `getMigrationDatabaseCredentials()` | Strips `ssl`, `sslmode`, `sslcert`, `sslkey`, `sslrootcert` query parameters from the URL and **always** returns `{ rejectUnauthorized: true }` (+ `ca` if `PG_SSL_CA` or `PG_SSL_CA_FILE` is set). |
| `SQL_HOST` (Production: `NODE_ENV=production`) | `getDatabasePoolConfig()`, `getMigrationDatabaseCredentials()` | **Always** enforces verified TLS (`{ rejectUnauthorized: true }` + optional `ca`). Rejects any attempt to disable TLS. |
| `SQL_HOST` (Remote / non-loopback host in any `NODE_ENV`) | `getDatabasePoolConfig()`, `getMigrationDatabaseCredentials()` | **Always** enforces verified TLS (`{ rejectUnauthorized: true }` + optional `ca`). |
| `SQL_HOST` (Non-production loopback: `localhost`, `localhost.`, `127.0.0.0/8`, `::1`, `[::1]`, `::ffff:127.x.x.x`) | `getDatabasePoolConfig()`, `getMigrationDatabaseCredentials()` | Allows `ssl: false` **only** when `NODE_ENV !== 'production'` AND no CA (`PG_SSL_CA` / `PG_SSL_CA_FILE`) AND no strict SSL mode (`PGSSLMODE` / `SQL_SSL_MODE` / `SQL_SSL`) is set. |
| Isolated auth/DB integration test harness (`PGDESK_AUTH_TEST_DATABASE_URL`) | `src/db/authTestDatabase.ts`, `src/db/authTestConnection.ts`, `src/db/drizzle.auth-test.config.ts` | Kept strictly isolated from runtime/migration config (`DATABASE_URL`/`SQL_*` ignored); enforces `{ rejectUnauthorized: true }` on remote targets and restricts `ssl: false` strictly to the opted-in local `pgmantra_auth_test` target. |

---

## 2. Environment Variables & Validation Rules

### Supported Variables
- `DATABASE_URL`: PostgreSQL URL (`postgres://` or `postgresql://`). Any `ssl*` query params are stripped so query strings (such as `?sslmode=disable` or `?sslmode=no-verify`) cannot downgrade TLS verification. Bracketed IPv6 hostnames (e.g., `[::1]`) are normalized cleanly for `drizzle.config.ts`.
- `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`: Legacy host-based configuration. Runtime accepts `SQL_USER || SQL_ADMIN_USER`; Drizzle migrations (`getMigrationDatabaseCredentials`) strictly require `SQL_ADMIN_USER` and `SQL_ADMIN_PASSWORD`.
- `SQL_PORT`: Optional integer between `1` and `65535` (default `5432`). Invalid values (e.g., `0`, `65536`, non-numeric strings) are rejected synchronously.
- `PG_SSL_CA`: Optional inline PEM-encoded X.509 CA certificate(s). Literal `\n` and `\r\n` sequences are normalized to newlines.
- `PG_SSL_CA_FILE`: Optional path to a readable PEM-encoded X.509 CA certificate file.
  - Setting **both** `PG_SSL_CA` and `PG_SSL_CA_FILE` is rejected.
  - Missing/unreadable files, non-certificate blocks, or malformed PEMs are rejected via `crypto.X509Certificate` and `tls.createSecureContext({ ca })`.

### Forbidden Bypass Rejection
Whenever `NODE_ENV === 'production'` or TLS is required (`DATABASE_URL`, non-loopback `SQL_HOST`, CA configured, or strict SSL mode requested), the following are explicitly rejected with a secret-free error:
- `NODE_TLS_REJECT_UNAUTHORIZED=0`
- `PGSSLMODE` set to `disable`, `allow`, `prefer`, or `no-verify`
- `SQL_SSL` or `SQL_SSL_MODE` set to `disable`, `allow`, `prefer`, `no-verify`, `false`, `0`, `off`, or `no`
- Any `SQL_ALLOW_INSECURE_*` flag set to a truthy/non-disabled value (rejected in all environments)

---

## 3. Migration TLS Parity & Startup Enforcement

1. **Migration parity (`src/db/drizzle.config.ts`)**: Delegates `dbCredentials` directly to `getMigrationDatabaseCredentials(process.env)` in `src/db/connection.ts`, ensuring `npm run db:migrate` enforces the exact same verified TLS, `SQL_PORT`, custom CA, and bypass-rejection rules as the Express runtime.
2. **Pool & startup validation (`src/db/index.ts`, `server.ts`)**:
   - `createPool()` in `src/db/index.ts` applies `getDatabasePoolConfig()` to `new Pool(...)` and sanitizes idle client errors (`{ name, code, message }`) without logging raw error/connection objects.
   - `startServer()` in `server.ts` invokes `validateDatabaseTlsConfiguration()` alongside `validateSessionSecret()` so invalid TLS configurations fail closed at server startup.

---

## 4. Docker Compose TLS Configuration (`docker-compose.yml`)

Because `app` runs with `NODE_ENV=production` and `migrate` runs in the `node:22-bookworm-slim` production runtime image (`ENV NODE_ENV=production` in `Dockerfile`), `docker-compose.yml` configures end-to-end verified TLS between `app`/`migrate` and `db`:
- `db` runs PostgreSQL with:
  `-c ssl=on -c ssl_cert_file=/etc/postgresql/certs/server.crt -c ssl_key_file=/etc/postgresql/certs/server.key -c ssl_ca_file=/etc/postgresql/certs/ca.crt`
  mounting `./deploy/postgres/certs:/etc/postgresql/certs:ro`.
- `app` and `migrate` mount **only** `./deploy/postgres/certs/ca.crt:/etc/postgresql/certs/ca.crt:ro` and set `PG_SSL_CA_FILE: ${PG_SSL_CA_FILE:-/etc/postgresql/certs/ca.crt}`.
- Private keys (`server.key`, `ca.key`) and certificates (`server.crt`, `ca.crt`) must be provisioned on the host VM (with `DNS:db` SAN on `server.crt` and `chown 70:70` + `chmod 600` on `server.key`) and must **never** be committed to Git.

---

## 5. Error Handling & Secret Redaction

Validation errors in `src/db/connection.ts` and idle pool error logs in `src/db/index.ts` never include `DATABASE_URL`, database passwords, or PEM certificate bytes.

---

## 6. Verification

Verified without connecting to any external/live PostgreSQL instance or running migrations:
- Unit & configuration parity tests for `getDatabasePoolConfig`, `getMigrationDatabaseCredentials`, `validateDatabaseTlsConfiguration`, `parseDatabaseUrl`, `SQL_PORT`, `PG_SSL_CA`, `PG_SSL_CA_FILE`, production bypass rejections, and secret redaction in `src/db/connection.test.ts`.
- Ephemeral in-process Node `net` + `tls` PostgreSQL wire-protocol mock handshake tests in `src/db/connection.test.ts` verifying real `pg.Pool` fail-closed rejection on plaintext `'N'`, untrusted self-signed certificates, SAN/hostname mismatch, and successful TLS `StartupMessage` delivery with `PG_SSL_CA` and `PG_SSL_CA_FILE`.
