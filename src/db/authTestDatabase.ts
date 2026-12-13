import { isIP } from 'node:net';

export interface AuthTestDatabaseTarget {
  connectionString: string;
  databaseName: string;
  host: string;
  port?: number;
  username: string;
  password: string;
}

export type AuthTestDatabaseTlsOptions =
  | { ssl: false }
  | { ssl: { rejectUnauthorized: true } };

const DATABASE_NAME_PATTERN = /^[A-Za-z0-9_-]*_test$/;
const RAW_URL_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]+(\/[^?#]*)$/;
const DNS_LABEL_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const AUTH_TEST_DATABASE = 'pgmantra_auth_test';
const COHORT_TEST_DATABASE = 'pgmantra_cohort_test';
const COHORT_DATABASE_OPT_IN = 'PGDESK_AUTH_TEST_DISPOSABLE_DATABASE';
const LOCAL_TEST_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function assertCohortTestTarget(target: AuthTestDatabaseTarget, environment: NodeJS.ProcessEnv): void {
  if (environment[COHORT_DATABASE_OPT_IN] !== COHORT_TEST_DATABASE) {
    throw new Error(`${COHORT_DATABASE_OPT_IN} must equal ${COHORT_TEST_DATABASE} to use the disposable cohort database.`);
  }
  if (environment.NODE_ENV?.trim().toLowerCase() === 'production') {
    throw new Error('The disposable cohort database cannot be used with NODE_ENV=production.');
  }
  if (
    !LOCAL_TEST_HOSTS.has(target.host) ||
    target.port !== 5432 ||
    target.username !== 'pgmantra_test_user'
  ) {
    throw new Error('The disposable cohort database requires a loopback host, port 5432, and pgmantra_test_user.');
  }
}

function getValidatedHost(hostname: string): string {
  if (hostname.startsWith('[') || hostname.endsWith(']')) {
    const ipv6Host = hostname.slice(1, -1);
    if (hostname[0] !== '[' || hostname[hostname.length - 1] !== ']' || isIP(ipv6Host) !== 6) {
      throw new Error('PGDESK_AUTH_TEST_DATABASE_URL contains an invalid PostgreSQL host.');
    }
    return ipv6Host;
  }

  if (isIP(hostname) === 4) return hostname;
  if (/^[0-9.]+$/.test(hostname)) {
    throw new Error('PGDESK_AUTH_TEST_DATABASE_URL contains an invalid PostgreSQL host.');
  }

  const dnsName = hostname.endsWith('.') ? hostname.slice(0, -1) : hostname;
  const labels = dnsName.split('.');
  if (
    !dnsName ||
    dnsName.length > 253 ||
    labels.some((label) => label.length > 63 || !DNS_LABEL_PATTERN.test(label))
  ) {
    throw new Error('PGDESK_AUTH_TEST_DATABASE_URL contains an invalid PostgreSQL host.');
  }
  return hostname;
}

export function parseAuthTestDatabaseUrl(connectionString: string | undefined): AuthTestDatabaseTarget | undefined {
  if (connectionString === undefined || connectionString === '') return undefined;
  if (connectionString !== connectionString.trim() || connectionString.includes('?') || connectionString.includes('#')) {
    throw new Error('PGDESK_AUTH_TEST_DATABASE_URL must be an unambiguous PostgreSQL URL without query or fragment.');
  }

  const rawUrlMatch = connectionString.match(RAW_URL_PATTERN);
  const rawPath = rawUrlMatch?.[1];
  if (!rawPath || !/^\/[A-Za-z0-9_-]*_test$/.test(rawPath)) {
    throw new Error('PGDESK_AUTH_TEST_DATABASE_URL must contain exactly one unambiguous database path ending in _test.');
  }

  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error('PGDESK_AUTH_TEST_DATABASE_URL must be a valid PostgreSQL URL.');
  }

  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username || !url.password) {
    throw new Error('PGDESK_AUTH_TEST_DATABASE_URL must include a PostgreSQL host, username, and password.');
  }

  let username: string;
  let password: string;
  try {
    username = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  } catch {
    throw new Error('PGDESK_AUTH_TEST_DATABASE_URL contains invalid percent-encoding.');
  }

  const databaseName = rawPath.slice(1);
  if (
    !username ||
    !password ||
    url.pathname !== rawPath ||
    !DATABASE_NAME_PATTERN.test(databaseName) ||
    (url.port !== '' && Number(url.port) === 0)
  ) {
    throw new Error('PGDESK_AUTH_TEST_DATABASE_URL must target a database whose name ends exactly in _test.');
  }

  return {
    connectionString: url.toString(),
    databaseName,
    host: getValidatedHost(url.hostname),
    port: url.port ? Number(url.port) : undefined,
    username,
    password,
  };
}

export function requireAuthTestDatabaseUrl(
  environment: NodeJS.ProcessEnv = process.env
): AuthTestDatabaseTarget {
  const target = parseAuthTestDatabaseUrl(environment.PGDESK_AUTH_TEST_DATABASE_URL);
  if (!target) {
    throw new Error('PGDESK_AUTH_TEST_DATABASE_URL is required; general database settings are not accepted.');
  }

  const cohortOptIn = environment[COHORT_DATABASE_OPT_IN];
  if (cohortOptIn !== undefined && cohortOptIn !== COHORT_TEST_DATABASE) {
    throw new Error(`${COHORT_DATABASE_OPT_IN} accepts only ${COHORT_TEST_DATABASE}.`);
  }
  if (target.databaseName === COHORT_TEST_DATABASE) {
    assertCohortTestTarget(target, environment);
  } else if (target.databaseName !== AUTH_TEST_DATABASE) {
    throw new Error('Only the approved auth-test database and explicitly opted-in cohort-test database are allowed.');
  } else if (cohortOptIn !== undefined) {
    throw new Error(`${COHORT_DATABASE_OPT_IN} requires PGDESK_AUTH_TEST_DATABASE_URL to target ${COHORT_TEST_DATABASE}.`);
  }
  return target;
}

export function getAuthTestDatabaseTlsOptions(
  target: AuthTestDatabaseTarget,
  environment: NodeJS.ProcessEnv = process.env
): AuthTestDatabaseTlsOptions {
  if (target.databaseName === COHORT_TEST_DATABASE) {
    assertCohortTestTarget(target, environment);
    if (
      environment.PGDESK_AUTH_TEST_CONNECTION_MODE !== 'local-no-tls' ||
      environment.PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL !== 'true'
    ) {
      throw new Error('The disposable cohort database requires explicit local-no-tls and insecure-local SSL opt-ins.');
    }
  }
  const mode = environment.PGDESK_AUTH_TEST_CONNECTION_MODE;
  const localSslOptIn = environment.PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL;
  const localHost = ['localhost', '127.0.0.1', '::1'].includes(target.host);

  if (mode === undefined && localSslOptIn === undefined) {
    if (localHost) {
      throw new Error('Local auth test database connections require the explicit local no-TLS opt-in.');
    }
    return { ssl: { rejectUnauthorized: true } };
  }

  if (mode !== 'local-no-tls' || localSslOptIn !== 'true') {
    throw new Error('Local no-TLS mode requires its explicit test-only opt-in.');
  }

  if (
    (target.databaseName !== AUTH_TEST_DATABASE && target.databaseName !== COHORT_TEST_DATABASE) ||
    target.username !== 'pgmantra_test_user' ||
    !localHost ||
    target.port !== 5432
  ) {
    throw new Error('Local no-TLS mode is restricted to the approved local authentication test database.');
  }
  if (target.databaseName === COHORT_TEST_DATABASE) assertCohortTestTarget(target, environment);

  return { ssl: false };
}
