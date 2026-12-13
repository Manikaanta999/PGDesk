import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  getAuthTestDatabaseTlsOptions,
  parseAuthTestDatabaseUrl,
  requireAuthTestDatabaseUrl,
} from './authTestDatabase.ts';
import { getAuthTestDatabasePoolConfig, getLocalAuthTestDatabasePoolConfig } from './authTestConnection.ts';
import { getDatabasePoolConfig } from './connection.ts';

const validUrl = 'postgresql://test-user:test-password@localhost:5432/pgmantra_auth_test';
const localAuthTestUrl =
  'postgresql://pgmantra_test_user:test-password@localhost:5432/pgmantra_auth_test';
const cohortTestUrl =
  'postgresql://pgmantra_test_user:test-password@127.0.0.1:5432/pgmantra_cohort_test';

test('missing dedicated URL is not resolved from general application database settings', () => {
  assert.equal(parseAuthTestDatabaseUrl(undefined), undefined);
  assert.throws(
    () =>
      requireAuthTestDatabaseUrl({
        DATABASE_URL: validUrl,
      }),
    /PGDESK_AUTH_TEST_DATABASE_URL is required/
  );
});

test('malformed and non-PostgreSQL URLs are rejected', () => {
  for (const value of [
    'not-a-url',
    'mysql://user:pass@localhost/db_test',
    'postgresql://',
    'postgresql://user:pass@/db_test',
    'postgresql://user:pass@bad_host/db_test',
    'postgresql://user:pass@999.999.999.999/db_test',
    'postgresql://user:pass@[:::1]/db_test',
    'postgresql://user:pass@[::1/db_test',
  ]) {
    assert.throws(() => parseAuthTestDatabaseUrl(value));
  }
});

test('valid hostnames, IPv4, and IPv6 are normalized for the PostgreSQL driver', () => {
  assert.equal(parseAuthTestDatabaseUrl(validUrl)?.host, 'localhost');
  assert.equal(
    parseAuthTestDatabaseUrl('postgresql://user:pass@192.0.2.10/db_test')?.host,
    '192.0.2.10'
  );
  assert.equal(parseAuthTestDatabaseUrl('postgresql://user:pass@[::1]/db_test')?.host, '::1');
  assert.equal(
    parseAuthTestDatabaseUrl('postgresql://user:pass@[2001:db8::1]:5432/db_test')?.host,
    '2001:db8::1'
  );
});

test('valid percent-encoded credentials are decoded without changing the database path', () => {
  const target = parseAuthTestDatabaseUrl(
    'postgresql://test%40user:p%3Assword%2Fvalue@db.example.test/pgmantra_auth_test'
  );
  assert.equal(target?.username, 'test@user');
  assert.equal(target?.password, 'p:ssword/value');
  assert.equal(target?.databaseName, 'pgmantra_auth_test');
});

test('only an exact _test database suffix is accepted', () => {
  for (const databaseName of ['pgmantra_auth_testing', 'pgmantra_auth_test_backup', 'pgmantra_auth_TEST']) {
    assert.throws(() =>
      parseAuthTestDatabaseUrl(`postgresql://test-user:test-password@localhost/${databaseName}`)
    );
  }
  assert.equal(parseAuthTestDatabaseUrl(validUrl)?.databaseName, 'pgmantra_auth_test');
  assert.equal(
    parseAuthTestDatabaseUrl('postgresql://test-user:test-password@localhost/_test')?.databaseName,
    '_test'
  );
});

test('ambiguous and encoded database paths are rejected before URL normalization', () => {
  for (const path of [
    '/other/../database_test',
    '/../database_test',
    '/database_test/..',
    '/other/./database_test',
    '/database_test/',
    '//database_test',
    '/database%2Ftest',
    '/database%5Ctest',
  ]) {
    assert.throws(() =>
      parseAuthTestDatabaseUrl(`postgresql://test-user:test-password@localhost${path}`)
    );
  }
});

test('query and fragment components are rejected', () => {
  for (const suffix of ['?sslmode=require', '#other']) {
    assert.throws(() =>
      parseAuthTestDatabaseUrl(`postgresql://test-user:test-password@localhost/database_test${suffix}`)
    );
  }
});

test('validation errors do not include credentials or the supplied connection URL', () => {
  const sensitiveUrl = 'postgresql://private%40user:private%3Apassword@db.example.test/application_db';
  assert.throws(() => parseAuthTestDatabaseUrl(sensitiveUrl), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message.includes(sensitiveUrl), false);
    assert.equal(error.message.includes('private'), false);
    return true;
  });
});

test('the standalone Node migration launcher does not load a dedicated URL from dotenv', () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'pgdesk-auth-test-env-'));
  const launcher = fileURLToPath(new URL('../../scripts/migrate-auth-test.mjs', import.meta.url));

  try {
    writeFileSync(
      join(temporaryDirectory, '.env'),
      'PGDESK_AUTH_TEST_DATABASE_URL=not-a-valid-url\n',
      'utf8'
    );
    const environment = { ...process.env };
    delete environment.PGDESK_AUTH_TEST_DATABASE_URL;
    delete environment.DATABASE_URL;

    const result = spawnSync(process.execPath, [launcher, '--target=0029_uploaded_files_delete_pending'], {
      cwd: temporaryDirectory,
      env: environment,
      encoding: 'utf8',
    });
    const output = `${result.stdout}${result.stderr}`;

    assert.equal(result.status, 1);
    assert.match(output, /PGDESK_AUTH_TEST_DATABASE_URL is required/);
    assert.equal(output.includes('not-a-valid-url'), false);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test('local auth test bootstrap runs before dotenv and ignores the working-directory .env', () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'pgdesk-auth-test-bootstrap-'));
  const bootstrapPath = fileURLToPath(new URL('../lib/authTestMode.ts', import.meta.url));
  const tsxLoader = fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url));
  const dotenvConfig = new URL('../../node_modules/dotenv/config.js', import.meta.url).href;
  const childScript = [
    `import ${JSON.stringify(pathToFileURL(bootstrapPath).href)};`,
    `await import(${JSON.stringify(dotenvConfig)});`,
    `process.stdout.write(process.env.PGDESK_AUTH_TEST_SENTINEL ?? 'not-loaded');`,
  ].join('\n');

  try {
    writeFileSync(
      join(temporaryDirectory, '.env'),
      'PGDESK_AUTH_TEST_SENTINEL=dotenv-value\n',
      'utf8'
    );
    const environment: NodeJS.ProcessEnv = { ...process.env, PGDESK_AUTH_TEST_MODE: 'true' };
    delete environment.PGDESK_AUTH_TEST_SENTINEL;

    const result = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(tsxLoader).href, '--input-type=module', '-e', childScript],
      { cwd: temporaryDirectory, env: environment, encoding: 'utf8' }
    );

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'not-loaded');
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test('dotenv cannot enable local auth test mode', () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'pgdesk-auth-test-opt-in-'));
  const bootstrapPath = fileURLToPath(new URL('../lib/authTestMode.ts', import.meta.url));
  const tsxLoader = fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url));
  const dotenvConfig = new URL('../../node_modules/dotenv/config.js', import.meta.url).href;
  const childScript = [
    `import ${JSON.stringify(pathToFileURL(bootstrapPath).href)};`,
    `await import(${JSON.stringify(dotenvConfig)});`,
    `process.stdout.write(process.env.PGDESK_AUTH_TEST_MODE ?? 'unset');`,
  ].join('\n');

  try {
    writeFileSync(join(temporaryDirectory, '.env'), 'PGDESK_AUTH_TEST_MODE=true\n', 'utf8');
    const environment: NodeJS.ProcessEnv = { ...process.env };
    delete environment.PGDESK_AUTH_TEST_MODE;
    delete environment.DOTENV_CONFIG_PATH;

    const result = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(tsxLoader).href, '--input-type=module', '-e', childScript],
      { cwd: temporaryDirectory, env: environment, encoding: 'utf8' }
    );

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'false');
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test('the migration launcher rejects Bun before reading a dotenv-loaded URL', () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'pgdesk-auth-test-bun-env-'));
  const launcher = fileURLToPath(new URL('../../scripts/migrate-auth-test.mjs', import.meta.url));

  try {
    writeFileSync(
      join(temporaryDirectory, '.env'),
      'PGDESK_AUTH_TEST_DATABASE_URL=not-a-valid-url\n',
      'utf8'
    );
    const environment = { ...process.env };
    delete environment.PGDESK_AUTH_TEST_DATABASE_URL;
    delete environment.DATABASE_URL;

    const result = spawnSync('bun', [launcher, '--target=0029_uploaded_files_delete_pending'], {
      cwd: temporaryDirectory,
      env: environment,
      encoding: 'utf8',
    });
    const output = `${result.stdout}${result.stderr}`;

    assert.equal(result.status, 1);
    assert.match(output, /Run this entrypoint directly with Node/);
    assert.equal(output.includes('not-a-valid-url'), false);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test('the migration launcher is not exposed as a Bun package script', () => {
  const packageJsonPath = fileURLToPath(new URL('../../package.json', import.meta.url));
  const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
    scripts: Record<string, string>;
  };
  assert.equal(packageJson.scripts['db:migrate:auth-test'], undefined);
});

test('dedicated URL takes precedence and general application URL is never selected', () => {
  const target = requireAuthTestDatabaseUrl({
    PGDESK_AUTH_TEST_DATABASE_URL: validUrl,
    DATABASE_URL: 'postgresql://app-user:app-password@production.example/app_database',
  });
  assert.equal(target.databaseName, 'pgmantra_auth_test');
  assert.equal(target.host, 'localhost');
});

test('only the two explicitly approved auth-test database names are accepted by the connection guard', () => {
  const authTarget = requireAuthTestDatabaseUrl({ PGDESK_AUTH_TEST_DATABASE_URL: localAuthTestUrl });
  assert.equal(authTarget.databaseName, 'pgmantra_auth_test');
  assert.throws(
    () => requireAuthTestDatabaseUrl({
      PGDESK_AUTH_TEST_DATABASE_URL: 'postgresql://pgmantra_test_user:test-password@localhost:5432/another_test',
    }),
    /Only the approved auth-test database/
  );
});

test('cohort test database requires exact opt-in, local identity, no-TLS flags, and non-production mode', () => {
  const environment = {
    NODE_ENV: 'test',
    PGDESK_AUTH_TEST_DATABASE_URL: cohortTestUrl,
    PGDESK_AUTH_TEST_DISPOSABLE_DATABASE: 'pgmantra_cohort_test',
    PGDESK_AUTH_TEST_CONNECTION_MODE: 'local-no-tls',
    PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL: 'true',
  };
  const target = requireAuthTestDatabaseUrl(environment);
  assert.equal(target.databaseName, 'pgmantra_cohort_test');
  assert.deepEqual(getAuthTestDatabaseTlsOptions(target, environment), { ssl: false });
  const poolConfig = getAuthTestDatabasePoolConfig(environment);
  assert.equal(poolConfig.host, '127.0.0.1');
  assert.equal(poolConfig.port, 5432);
  assert.equal(poolConfig.database, 'pgmantra_cohort_test');
  assert.equal(poolConfig.user, 'pgmantra_test_user');
  assert.equal(poolConfig.ssl, false);

  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    const loopbackConfig = getAuthTestDatabasePoolConfig({
      ...environment,
      PGDESK_AUTH_TEST_DATABASE_URL:
        `postgresql://pgmantra_test_user:test-password@${host}:5432/pgmantra_cohort_test`,
    });
    assert.equal(loopbackConfig.port, 5432);
    assert.equal(loopbackConfig.database, 'pgmantra_cohort_test');
    assert.equal(loopbackConfig.ssl, false);
  }

  for (const invalid of [
    { ...environment, PGDESK_AUTH_TEST_DISPOSABLE_DATABASE: undefined },
    { ...environment, PGDESK_AUTH_TEST_DISPOSABLE_DATABASE: 'pgmantra_auth_test' },
    { ...environment, PGDESK_AUTH_TEST_CONNECTION_MODE: undefined },
    { ...environment, PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL: undefined },
    { ...environment, NODE_ENV: 'production' },
    { ...environment, PGDESK_AUTH_TEST_DATABASE_URL: 'postgresql://pgmantra_test_user:test-password@remote.example:5432/pgmantra_cohort_test' },
    { ...environment, PGDESK_AUTH_TEST_DATABASE_URL: 'postgresql://pgmantra_test_user:test-password@localhost:5433/pgmantra_cohort_test' },
    { ...environment, PGDESK_AUTH_TEST_DATABASE_URL: 'postgresql://other-user:test-password@localhost:5432/pgmantra_cohort_test' },
    { ...environment, PGDESK_AUTH_TEST_DATABASE_URL: localAuthTestUrl },
  ]) {
    assert.throws(() => getAuthTestDatabasePoolConfig(invalid));
  }
  assert.throws(
    () => getLocalAuthTestDatabasePoolConfig(environment),
    /restricted to 127\.0\.0\.1:5432\/pgmantra_auth_test/
  );
});

test('the cohort disposable opt-in accepts no other value and cannot be applied to auth-test', () => {
  for (const value of ['', 'true', 'pgmantra_auth_test', 'another_test']) {
    assert.throws(() => requireAuthTestDatabaseUrl({
      PGDESK_AUTH_TEST_DATABASE_URL: cohortTestUrl,
      PGDESK_AUTH_TEST_DISPOSABLE_DATABASE: value,
    }));
  }
  assert.throws(() => requireAuthTestDatabaseUrl({
    PGDESK_AUTH_TEST_DATABASE_URL: localAuthTestUrl,
    PGDESK_AUTH_TEST_DISPOSABLE_DATABASE: 'pgmantra_cohort_test',
  }), /requires PGDESK_AUTH_TEST_DATABASE_URL to target/);
});

test('strict local migration pool requires the literal approved loopback authority', () => {
  const environment = {
    NODE_ENV: 'development',
    PGDESK_AUTH_TEST_CONNECTION_MODE: 'local-no-tls',
    PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL: 'true',
    PGDESK_AUTH_TEST_DATABASE_URL:
      'postgresql://pgmantra_test_user:test-password@127.0.0.1:5432/pgmantra_auth_test',
  };
  const config = getLocalAuthTestDatabasePoolConfig(environment);
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 5432);
  assert.equal(config.database, 'pgmantra_auth_test');
  assert.equal(config.user, 'pgmantra_test_user');
  assert.equal(config.ssl, false);

  for (const host of ['localhost', '[::1]', 'db.example.test', '127.1']) {
    assert.throws(() => getLocalAuthTestDatabasePoolConfig({
      ...environment,
      PGDESK_AUTH_TEST_DATABASE_URL:
        `postgresql://pgmantra_test_user:test-password@${host}:5432/pgmantra_auth_test`,
    }));
  }
});

test('local no-TLS mode is permitted only for the explicitly opted-in local test target', () => {
  const optIn = {
    PGDESK_AUTH_TEST_CONNECTION_MODE: 'local-no-tls',
    PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL: 'true',
    PGDESK_AUTH_TEST_DATABASE_URL: localAuthTestUrl,
  };
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    const target = parseAuthTestDatabaseUrl(
      `postgresql://pgmantra_test_user:test-password@${host}:5432/pgmantra_auth_test`
    );
    assert.ok(target);
    assert.deepEqual(getAuthTestDatabaseTlsOptions(target, optIn), { ssl: false });
  }

  const poolConfig = getAuthTestDatabasePoolConfig(optIn);
  assert.equal(poolConfig.host, 'localhost');
  assert.equal(poolConfig.port, 5432);
  assert.equal(poolConfig.user, 'pgmantra_test_user');
  assert.equal(poolConfig.database, 'pgmantra_auth_test');
  assert.equal(poolConfig.ssl, false);
});

test('local no-TLS mode rejects wrong user, database, remote host, and non-5432 port', () => {
  const optIn = {
    PGDESK_AUTH_TEST_CONNECTION_MODE: 'local-no-tls',
    PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL: 'true',
  };
  const disallowedUrls = [
    'postgresql://another-user:test-password@localhost:5432/pgmantra_auth_test',
    'postgresql://test-user:test-password@db.example.test:5432/pgmantra_auth_test',
    'postgresql://test-user:test-password@localhost:5432/another_test',
    'postgresql://test-user:test-password@localhost:5433/pgmantra_auth_test',
  ];

  for (const url of disallowedUrls) {
    const target = parseAuthTestDatabaseUrl(url);
    assert.ok(target);
    assert.throws(() => getAuthTestDatabaseTlsOptions(target, optIn));
  }
});

test('local no-TLS pool configuration rejects a missing opt-in', () => {
  assert.throws(() =>
    getAuthTestDatabasePoolConfig({
      PGDESK_AUTH_TEST_DATABASE_URL: validUrl,
    }),
    /explicit local no-TLS opt-in/
  );
});

test('local no-TLS mode requires both explicit mode and opt-in', () => {
  const target = parseAuthTestDatabaseUrl(localAuthTestUrl);
  assert.ok(target);
  assert.throws(() =>
    getAuthTestDatabaseTlsOptions(target, {
      PGDESK_AUTH_TEST_CONNECTION_MODE: 'local-no-tls',
    })
  );
  assert.throws(() =>
    getAuthTestDatabaseTlsOptions(target, {
      PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL: 'true',
    })
  );
});

test('normal application database connections retain verified TLS and ignore test settings', () => {
  const connectionModule = new URL('./connection.ts', import.meta.url).href;
  const tsxLoader = fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url));
  const childScript = [
    `const { getDatabasePoolConfig } = await import(${JSON.stringify(connectionModule)});`,
    `const config = getDatabasePoolConfig({
      DATABASE_URL: 'postgresql://app-user:app-password@application.example/app_database',
      PGDESK_AUTH_TEST_DATABASE_URL: ${JSON.stringify(validUrl)},
      PGDESK_AUTH_TEST_CONNECTION_MODE: 'local-no-tls',
      PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL: 'true',
    });`,
    `process.stdout.write(JSON.stringify({ ssl: config.ssl, connectionString: config.connectionString }));`,
  ].join('\n');

  const environment = { ...process.env, PGDESK_AUTH_TEST_MODE: 'false' };
  const result = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(tsxLoader).href, '--input-type=module', '-e', childScript],
    { env: environment, encoding: 'utf8' }
  );

  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout) as {
    ssl: unknown;
    connectionString?: string;
  };
  assert.deepEqual(config.ssl, { rejectUnauthorized: true });
  assert.equal(config.connectionString?.includes('application.example'), true);
  assert.equal(config.connectionString?.includes('pgmantra_auth_test'), false);
});
