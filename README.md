# PGDesk — Paying Guest & Co-Living Management SaaS

Production-grade multi-tenant SaaS for Indian PG and Co-living operators, built with React, TypeScript, Tailwind CSS, Express, Drizzle ORM, Cloud SQL (PostgreSQL), and Firebase Authentication.

Demo login is opt-in for non-production environments through `ENABLE_DEMO_MODE=true`.
It is always disabled in production.

## Key Features
- **Public Marketing & PG Listings (`/`, `/pg/:slug`)**: SEO metadata, `LodgingBusiness` JSON-LD, `/sitemap.xml`, live vacant bed count, tariff breakdown, and honeypot + rate-limited enquiry form.
- **Owner & Manager Dashboard (`/dashboard`)**: Occupancy KPIs, 6-month revenue vs. expenses chart (Recharts), overdue dues with one-click `wa.me` WhatsApp payment reminders, and upcoming move-out notices.
- **Visual Bed-Map (`/dashboard/properties`)**: Property -> Floor -> Room -> Bed grid color- and text-coded (`VACANT`, `OCCUPIED`, `RESERVED`, `MAINTENANCE`) with one-click tenant assignment.
- **Tenant Lifecycle (`/dashboard/tenants`, `/dashboard/tenants/:id`)**: Searchable/sortable TanStack Table, 4-step onboarding wizard with private KYC upload, and move-out deposit settlement calculator.
- **Rent & Billing (`/dashboard/billing`)**: Monthly & pro-rata invoice generation (`FIXED_1ST` or `JOIN_DATE` per property), late fee computation, cash/UPI/bank payment recording, tenant UPI UTR approval queue, and downloadable `pdf-lib` PDF receipts.
- **Complaints, Notices, Leads, Expenses & P&L CSV**: Full operational suite + Owner settings & Audit Logs.
- **Tenant Portal (`/tenant`)**: Room & bed card, invoices & PDF receipts, UPI payment instructions + UTR submission, complaints thread, notices, and move-out notice request.

## Local Development & Verification

```bash
npm install
npm run test     # Runs billing pro-rata, late fee, and settlement unit tests
npm run lint     # TypeScript typecheck
npm run build    # Production frontend bundle
npm run dev      # Starts Express + Vite on http://localhost:3000
```

## Environment Variables
See `.env.example` for PostgreSQL (`DATABASE_URL`, or the legacy `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`, `SQL_ADMIN_USER`, and `SQL_ADMIN_PASSWORD` settings), `SESSION_SECRET`, `APP_URL`, and `STORAGE_DRIVER`.

## Isolated Authentication Test Database
Set `PGDESK_AUTH_TEST_DATABASE_URL` explicitly in the process environment. The migration wrapper accepts only `127.0.0.1:5432/pgmantra_auth_test` as `pgmantra_test_user`; do not put the URL in a dotenv file. Invoke the isolated migration with Node directly; Node does not automatically load `.env` files, unlike Bun:

```bash
node scripts/migrate-auth-test.mjs
```

The command fails if the dedicated variable is absent or invalid; it does not use `DATABASE_URL` or `SQL_*`. It validates migration hashes and timestamps, accepts only an exact history prefix through 0020 or (with migration 0026 in the journal) through 0025, and rejects partial, complete, or unknown history. It applies only the remaining suffix from the approved journal ending at 0025 or 0026, then verifies the matching schema snapshot. The entrypoint also refuses to run under Bun. Do not invoke it through Bun, including `bun run`. Applying migrations still requires separate explicit authorization.

For the local PostgreSQL authentication test database only, SSL may be disabled by setting both `PGDESK_AUTH_TEST_CONNECTION_MODE=local-no-tls` and `PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL=true`. The migration wrapper additionally requires non-production mode and both auth-test suppression flags. Never set these opt-ins for production, demo, or remote databases.

### Browser-based local authentication testing

Run the Windows launcher from the repository root:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-auth-test.ps1
```

It prompts for the existing `pgmantra_test_user` password without echoing it, creates only process-local connection settings, and runs `npm run dev` only after the read-only preflight succeeds. The test mode accepts only `127.0.0.1:5432/pgmantra_auth_test` as `pgmantra_test_user`; it ignores `DATABASE_URL` and `SQL_*`, does not load dotenv files in Express or Vite, disables demo seeding, email/WhatsApp delivery, and browser email/WhatsApp links, and binds Express to `127.0.0.1`. It generates an ephemeral session secret for that server process. The preflight uses read-only SQL, does not create test data, and never runs migrations.

To run the preflight by itself, set the same process-local test variables first, then run `npm run preflight:auth-test`. It will not read `.env` or fall back to `DATABASE_URL`.

## Authentication
- Public Owner, Manager, and Tenant registration is disabled. New accounts require single-use, organization-bound invitations.
- Platform Super Admins use `/platform-admin` to create organizations and invite Owners; Owners invite Managers and existing residents in their organization.
- Tenant invitations are bound to an active resident record and require control of its invited email address.
- Production requires a strong `SESSION_SECRET`, HTTPS `APP_URL`, and a configured email delivery provider for invitations. Demo login is rejected in production.
- The first Platform Super Admin is bootstrapped only through the protected `bun run bootstrap:platform-admin` command. Review deployment and environment configuration before using it.
