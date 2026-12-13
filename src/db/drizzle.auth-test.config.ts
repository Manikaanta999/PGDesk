import { defineConfig } from 'drizzle-kit';
import { getLocalAuthTestDatabasePoolConfig } from './authTestConnection.ts';

if (!['development', 'test'].includes(process.env.NODE_ENV?.trim().toLowerCase() ?? '')) {
  throw new Error('Auth-test migrations require NODE_ENV=development or test.');
}
if (process.env.PGDESK_AUTH_TEST_MODE !== 'true') {
  throw new Error('PGDESK_AUTH_TEST_MODE=true is required for auth-test migrations.');
}
if (process.env.VITE_PGDESK_AUTH_TEST_MODE !== 'true') {
  throw new Error('VITE_PGDESK_AUTH_TEST_MODE=true is required for auth-test migrations.');
}
if (process.env.PGDESK_AUTH_TEST_CONNECTION_MODE !== 'local-no-tls') {
  throw new Error('PGDESK_AUTH_TEST_CONNECTION_MODE=local-no-tls is required.');
}
if (process.env.PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL !== 'true') {
  throw new Error('PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL=true is required.');
}

const poolConfig = getLocalAuthTestDatabasePoolConfig();
const { host, port, user, password, database, ssl } = poolConfig;
if (!host || port === undefined || !user || typeof password !== 'string' || !database || ssl !== false) {
  throw new Error('The approved local auth-test connection configuration is incomplete.');
}
const dbCredentials = { host, port, user, password, database, ssl: false };

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials,
  verbose: true,
});
