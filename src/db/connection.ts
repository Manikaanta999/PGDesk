import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import { isIP } from 'node:net';
import tls from 'node:tls';
import type { PoolConfig } from 'pg';
import { isLocalAuthTestMode } from '../lib/authTestMode.ts';
import { getLocalAuthTestDatabasePoolConfig } from './authTestConnection.ts';

const SSL_CONNECTION_PARAMETERS = new Set(['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert']);
const DISALLOWED_SSL_MODES = new Set(['disable', 'allow', 'prefer', 'no-verify']);
const STRICT_SSL_MODES = new Set(['require', 'verify-ca', 'verify-full']);
const PEM_CERTIFICATE_BLOCK_PATTERN =
  /-----BEGIN CERTIFICATE-----[\r\n]+[\s\S]*?-----END CERTIFICATE-----/g;

export type VerifiedPostgresTlsOptions = {
  rejectUnauthorized: true;
  ca?: string;
};

export type PostgresTlsOptions = false | VerifiedPostgresTlsOptions;

export interface MigrationDatabaseCredentials {
  host: string;
  port?: number;
  user: string;
  password: string;
  database: string;
  ssl: PostgresTlsOptions;
}

function normalizeHostname(hostname: string): string {
  const trimmed = hostname.trim();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1);
    if (isIP(inner) === 6) {
      return inner;
    }
  }
  return trimmed;
}

export function isLoopbackHost(hostname: string): boolean {
  const normalized = normalizeHostname(hostname).toLowerCase();
  if (!normalized) {
    return false;
  }

  if (normalized === 'localhost' || normalized === 'localhost.') {
    return true;
  }

  if (isIP(normalized) === 4) {
    return normalized.startsWith('127.');
  }

  if (isIP(normalized) === 6) {
    if (normalized === '::1' || normalized === '0:0:0:0:0:0:0:1') {
      return true;
    }
    if (/^(?:::ffff:|0:0:0:0:0:ffff:)127\./i.test(normalized)) {
      return true;
    }
    if (/^(?:::ffff:|0:0:0:0:0:ffff:)7f[0-9a-f]{2}:[0-9a-f]{1,4}$/i.test(normalized)) {
      return true;
    }
  }

  return false;
}

function parsePortNumber(rawPort: string, sourceLabel: string): number {
  const trimmed = rawPort.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${sourceLabel} must be an integer between 1 and 65535.`);
  }
  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${sourceLabel} must be an integer between 1 and 65535.`);
  }
  return port;
}

function parseOptionalSqlPort(rawPort: string | undefined): number {
  if (rawPort === undefined || rawPort.trim() === '') {
    return 5432;
  }
  return parsePortNumber(rawPort, 'SQL_PORT');
}

function validatePemCertificates(pemContent: string, sourceVar: 'PG_SSL_CA' | 'PG_SSL_CA_FILE'): string {
  const normalized = pemContent.replace(/\r\n/g, '\n').trim();
  const blocks = normalized.match(PEM_CERTIFICATE_BLOCK_PATTERN);
  if (!blocks || blocks.length === 0) {
    throw new Error(`${sourceVar} must contain valid PEM-encoded X.509 certificate(s).`);
  }

  const remainder = normalized.replace(PEM_CERTIFICATE_BLOCK_PATTERN, '').trim();
  if (remainder.length > 0) {
    throw new Error(`${sourceVar} must contain only valid PEM-encoded X.509 certificate(s).`);
  }

  try {
    for (const block of blocks) {
      new X509Certificate(block);
    }
    tls.createSecureContext({ ca: normalized });
  } catch {
    throw new Error(`${sourceVar} must contain valid PEM-encoded X.509 certificate(s).`);
  }

  return normalized;
}

function loadCustomSslCa(environment: NodeJS.ProcessEnv): string | undefined {
  const inlineCa = environment.PG_SSL_CA?.trim();
  const caFilePath = environment.PG_SSL_CA_FILE?.trim();

  if (inlineCa && caFilePath) {
    throw new Error('Set either PG_SSL_CA or PG_SSL_CA_FILE, not both.');
  }

  if (inlineCa) {
    const normalizedInline = inlineCa.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n');
    return validatePemCertificates(normalizedInline, 'PG_SSL_CA');
  }

  if (caFilePath) {
    let fileContent: string;
    try {
      fileContent = fs.readFileSync(caFilePath, 'utf8');
    } catch {
      throw new Error('PG_SSL_CA_FILE could not be read.');
    }
    return validatePemCertificates(fileContent, 'PG_SSL_CA_FILE');
  }

  return undefined;
}

function isProductionEnvironment(environment: NodeJS.ProcessEnv): boolean {
  return environment.NODE_ENV?.trim() === 'production';
}

function inspectSslModes(environment: NodeJS.ProcessEnv): {
  strictSslRequested: boolean;
  disallowedDirectives: string[];
} {
  const disallowedDirectives: string[] = [];
  let strictSslRequested = false;

  for (const [key, rawValue] of Object.entries(environment)) {
    if (/^SQL_ALLOW_INSECURE_/i.test(key) && rawValue !== undefined) {
      const normalized = rawValue.trim().toLowerCase();
      if (normalized !== '' && normalized !== 'false' && normalized !== '0' && normalized !== 'no') {
        throw new Error(`Insecure PostgreSQL TLS override (${key}) is not permitted.`);
      }
    }
  }

  const rawPgSslMode = environment.PGSSLMODE?.trim().toLowerCase();
  if (rawPgSslMode) {
    if (DISALLOWED_SSL_MODES.has(rawPgSslMode)) {
      disallowedDirectives.push(`PGSSLMODE=${rawPgSslMode}`);
    } else if (STRICT_SSL_MODES.has(rawPgSslMode)) {
      strictSslRequested = true;
    } else {
      throw new Error('Unsupported PGSSLMODE value for PostgreSQL TLS.');
    }
  }

  const rawSqlSslMode = environment.SQL_SSL_MODE?.trim().toLowerCase();
  if (rawSqlSslMode) {
    if (
      DISALLOWED_SSL_MODES.has(rawSqlSslMode) ||
      rawSqlSslMode === 'false' ||
      rawSqlSslMode === '0' ||
      rawSqlSslMode === 'off' ||
      rawSqlSslMode === 'no'
    ) {
      disallowedDirectives.push(`SQL_SSL_MODE=${rawSqlSslMode}`);
    } else if (STRICT_SSL_MODES.has(rawSqlSslMode)) {
      strictSslRequested = true;
    } else {
      throw new Error('Unsupported SQL_SSL_MODE value for PostgreSQL TLS.');
    }
  }

  const rawSqlSsl = environment.SQL_SSL?.trim().toLowerCase();
  if (rawSqlSsl) {
    if (
      DISALLOWED_SSL_MODES.has(rawSqlSsl) ||
      rawSqlSsl === 'false' ||
      rawSqlSsl === '0' ||
      rawSqlSsl === 'off' ||
      rawSqlSsl === 'no'
    ) {
      disallowedDirectives.push(`SQL_SSL=${rawSqlSsl}`);
    } else if (
      rawSqlSsl === 'true' ||
      rawSqlSsl === '1' ||
      rawSqlSsl === 'on' ||
      rawSqlSsl === 'yes' ||
      STRICT_SSL_MODES.has(rawSqlSsl)
    ) {
      strictSslRequested = true;
    } else {
      throw new Error('Unsupported SQL_SSL value for PostgreSQL TLS.');
    }
  }

  return { strictSslRequested, disallowedDirectives };
}

function buildVerifiedTlsOptions(ca: string | undefined): VerifiedPostgresTlsOptions {
  return ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: true };
}

function assertPostgresTlsNotBypassed(
  environment: NodeJS.ProcessEnv,
  disallowedDirectives: string[],
  isProduction: boolean,
  isTlsRequired: boolean,
): void {
  if (!isProduction && !isTlsRequired) {
    return;
  }

  if (environment.NODE_TLS_REJECT_UNAUTHORIZED?.trim() === '0') {
    throw new Error('NODE_TLS_REJECT_UNAUTHORIZED=0 is forbidden when PostgreSQL TLS is enforced.');
  }

  if (disallowedDirectives.length > 0) {
    throw new Error(
      `Disabling or weakening PostgreSQL TLS (${disallowedDirectives.join(', ')}) is forbidden.`,
    );
  }
}

function resolveSqlHostTlsOptions(
  host: string,
  ca: string | undefined,
  environment: NodeJS.ProcessEnv,
): PostgresTlsOptions {
  const isProduction = isProductionEnvironment(environment);
  const { strictSslRequested, disallowedDirectives } = inspectSslModes(environment);
  const isTlsRequired =
    isProduction || !isLoopbackHost(host) || ca !== undefined || strictSslRequested;

  assertPostgresTlsNotBypassed(environment, disallowedDirectives, isProduction, isTlsRequired);

  if (!isTlsRequired) {
    return false;
  }

  return buildVerifiedTlsOptions(ca);
}

export function parseDatabaseUrl(environment: NodeJS.ProcessEnv = process.env): URL | undefined {
  const connectionString = environment.DATABASE_URL?.trim();
  if (!connectionString) {
    return undefined;
  }

  let databaseUrl: URL;
  try {
    databaseUrl = new URL(connectionString);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }

  if (
    !['postgres:', 'postgresql:'].includes(databaseUrl.protocol) ||
    !databaseUrl.hostname ||
    !databaseUrl.pathname.slice(1) ||
    !databaseUrl.username ||
    !databaseUrl.password
  ) {
    throw new Error('DATABASE_URL must include a PostgreSQL host, database, username, and password.');
  }

  try {
    decodeURIComponent(databaseUrl.username);
    decodeURIComponent(databaseUrl.password);
    decodeURIComponent(databaseUrl.pathname.slice(1));
  } catch {
    throw new Error('DATABASE_URL contains invalid percent-encoding.');
  }

  if (databaseUrl.port !== '') {
    parsePortNumber(databaseUrl.port, 'DATABASE_URL port');
  }

  for (const parameter of [...databaseUrl.searchParams.keys()]) {
    if (SSL_CONNECTION_PARAMETERS.has(parameter.toLowerCase())) {
      databaseUrl.searchParams.delete(parameter);
    }
  }

  return databaseUrl;
}

export function getDatabasePoolConfig(environment: NodeJS.ProcessEnv = process.env): PoolConfig {
  if (isLocalAuthTestMode(environment)) {
    return getLocalAuthTestDatabasePoolConfig(environment);
  }

  const isProduction = isProductionEnvironment(environment);
  const databaseUrl = parseDatabaseUrl(environment);
  if (databaseUrl) {
    const ca = loadCustomSslCa(environment);
    const { disallowedDirectives } = inspectSslModes(environment);
    assertPostgresTlsNotBypassed(environment, disallowedDirectives, isProduction, true);
    return {
      connectionString: databaseUrl.toString(),
      ssl: buildVerifiedTlsOptions(ca),
    };
  }

  const rawHost = environment.SQL_HOST?.trim();
  const user = environment.SQL_USER?.trim() || environment.SQL_ADMIN_USER?.trim();
  const password = environment.SQL_PASSWORD || environment.SQL_ADMIN_PASSWORD;
  const database = environment.SQL_DB_NAME?.trim();
  if (!rawHost || !user || !password || !database) {
    throw new Error(
      'Database configuration is missing. Set DATABASE_URL or SQL_HOST, SQL_DB_NAME, and SQL_USER/SQL_PASSWORD.',
    );
  }

  const host = normalizeHostname(rawHost);
  const port = parseOptionalSqlPort(environment.SQL_PORT);
  const ca = loadCustomSslCa(environment);
  const ssl = resolveSqlHostTlsOptions(host, ca, environment);

  return { host, port, user, password, database, ssl };
}

export function getMigrationDatabaseCredentials(
  environment: NodeJS.ProcessEnv = process.env,
): MigrationDatabaseCredentials {
  if (isLocalAuthTestMode(environment)) {
    throw new Error('Database migrations are disabled in local authentication test mode.');
  }

  const isProduction = isProductionEnvironment(environment);
  const databaseUrl = parseDatabaseUrl(environment);
  if (databaseUrl) {
    const ca = loadCustomSslCa(environment);
    const { disallowedDirectives } = inspectSslModes(environment);
    assertPostgresTlsNotBypassed(environment, disallowedDirectives, isProduction, true);
    return {
      host: normalizeHostname(databaseUrl.hostname),
      port: databaseUrl.port ? parsePortNumber(databaseUrl.port, 'DATABASE_URL port') : undefined,
      user: decodeURIComponent(databaseUrl.username),
      password: decodeURIComponent(databaseUrl.password),
      database: decodeURIComponent(databaseUrl.pathname.slice(1)),
      ssl: buildVerifiedTlsOptions(ca),
    };
  }

  const rawHost = environment.SQL_HOST?.trim();
  const database = environment.SQL_DB_NAME?.trim();
  const user = environment.SQL_ADMIN_USER?.trim();
  const password = environment.SQL_ADMIN_PASSWORD;

  if (!rawHost || !database || !user || !password) {
    throw new Error(
      'Migration database configuration is missing. Set DATABASE_URL or SQL_HOST, SQL_DB_NAME, SQL_ADMIN_USER, and SQL_ADMIN_PASSWORD.',
    );
  }

  const host = normalizeHostname(rawHost);
  const port = parseOptionalSqlPort(environment.SQL_PORT);
  const ca = loadCustomSslCa(environment);
  const ssl = resolveSqlHostTlsOptions(host, ca, environment);

  return {
    host,
    port,
    user,
    password,
    database,
    ssl,
  };
}

export function validateDatabaseTlsConfiguration(environment: NodeJS.ProcessEnv = process.env): void {
  getDatabasePoolConfig(environment);
}
