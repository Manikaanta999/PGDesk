import { Pool, type PoolConfig } from 'pg';
import {
  getAuthTestDatabaseTlsOptions,
  requireAuthTestDatabaseUrl,
} from './authTestDatabase.ts';

function hasExactLocalAuthTestAuthority(connectionString: string | undefined): boolean {
  if (!connectionString) return false;
  const match = connectionString.match(/^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]+)\/([^?#]*)$/);
  if (!match) return false;
  const authority = match[1];
  const separator = authority.lastIndexOf('@');
  return separator >= 0 && authority.slice(separator + 1) === '127.0.0.1:5432';
}

export function getAuthTestDatabasePoolConfig(
  environment: NodeJS.ProcessEnv = process.env
): PoolConfig {
  const target = requireAuthTestDatabaseUrl(environment);
  const tlsOptions = getAuthTestDatabaseTlsOptions(target, environment);
  return {
    host: target.host,
    port: target.port,
    user: target.username,
    password: target.password,
    database: target.databaseName,
    ssl: tlsOptions.ssl,
  };
}

export function getLocalAuthTestDatabasePoolConfig(
  environment: NodeJS.ProcessEnv = process.env
): PoolConfig {
  if (environment.NODE_ENV?.trim() === 'production') {
    throw new Error('Local authentication test mode cannot run with NODE_ENV=production.');
  }

  const target = requireAuthTestDatabaseUrl(environment);
  if (!hasExactLocalAuthTestAuthority(environment.PGDESK_AUTH_TEST_DATABASE_URL)) {
    throw new Error('Local authentication test mode requires the exact 127.0.0.1:5432 URL authority.');
  }
  if (
    target.host !== '127.0.0.1' ||
    target.port !== 5432 ||
    target.databaseName !== 'pgmantra_auth_test' ||
    target.username !== 'pgmantra_test_user'
  ) {
    throw new Error(
      'Local authentication test mode is restricted to 127.0.0.1:5432/pgmantra_auth_test as pgmantra_test_user.'
    );
  }

  const tlsOptions = getAuthTestDatabaseTlsOptions(target, environment);
  if (tlsOptions.ssl !== false) {
    throw new Error('Local authentication test mode requires the explicit local no-TLS opt-in.');
  }

  return {
    host: target.host,
    port: target.port,
    user: target.username,
    password: target.password,
    database: target.databaseName,
    ssl: false,
  };
}

export function createAuthTestDatabasePool(
  environment: NodeJS.ProcessEnv = process.env
): Pool {
  return new Pool(getAuthTestDatabasePoolConfig(environment));
}
