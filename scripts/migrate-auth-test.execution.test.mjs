import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APPROVED_MIGRATION_TARGETS } from './auth-test-migration-verification.mjs';
import { executeProgrammaticMigrations } from './migrate-auth-test.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const journal = JSON.parse(readFileSync(path.join(projectRoot, 'drizzle/meta/_journal.json'), 'utf8'));
const allEntries = journal.entries.map((entry, index) => ({ tag: entry.tag, when: entry.when, hash: `hash-${index}` }));
const migrations = {
  entries: allEntries,
  targetEntries: allEntries.slice(0, 32),
  target: APPROVED_MIGRATION_TARGETS['0031_historical_logbook_records'],
  finalSnapshot: '0031_snapshot.json',
};
const migrations0030 = {
  entries: allEntries,
  targetEntries: allEntries.slice(0, 31),
  target: APPROVED_MIGRATION_TARGETS['0030_organization_whatsapp_configs'],
  finalSnapshot: '0030_snapshot.json',
};
const migrations0029 = {
  entries: allEntries,
  targetEntries: allEntries.slice(0, 30),
  target: APPROVED_MIGRATION_TARGETS['0029_uploaded_files_delete_pending'],
  finalSnapshot: '0029_snapshot.json',
};
const migrations0028 = {
  entries: allEntries,
  targetEntries: allEntries.slice(0, 29),
  target: APPROVED_MIGRATION_TARGETS['0028_razorpay_notification_wallet_provider'],
  finalSnapshot: '0028_snapshot.json',
};
const target = {
  host: '127.0.0.1', port: 5432, database: 'pgmantra_auth_test',
  username: 'pgmantra_test_user', password: 'test-password-only',
};
const environment = {
  PGDESK_AUTH_TEST_DATABASE_URL: 'postgresql://pgmantra_test_user:test-password-only@127.0.0.1:5432/pgmantra_auth_test',
  PGDESK_AUTH_TEST_CONNECTION_MODE: 'local-no-tls',
  PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL: 'true',
  PGDESK_AUTH_TEST_MODE: 'true',
  VITE_PGDESK_AUTH_TEST_MODE: 'true',
  NODE_ENV: 'test',
};

function makePoolHarness(options = {}) {
  const state = {
    connectCalls: 0,
    released: 0,
    ended: false,
    historyCalls: 0,
    migrationCalls: 0,
    config: undefined,
    catalog: [],
    capturedFolders: [],
  };
  const activeMigrations = options.migrationSet ?? migrations;
  class FixturePool {
    constructor(config) {
      state.config = config;
      if (options.constructorError) throw options.constructorError;
    }
    async connect() {
      state.connectCalls += 1;
      if (options.connectError) throw options.connectError;
      return {
        query: async (sql) => {
          if (sql.includes('current_database()')) {
            return { rows: [options.identity ?? {
              database: target.database, role: target.username, server_address: target.host, port: target.port,
            }] };
          }
          if (sql.includes('to_regclass')) return { rows: [{ present: options.historyMissing !== true }] };
          if (sql.includes('SELECT hash, created_at')) {
            state.historyCalls += 1;
            if (options.historyRows) return { rows: options.historyRows(state.historyCalls) };
            const count = state.historyCalls === 1
              ? (options.initialHistoryCount ?? 21)
              : activeMigrations.targetEntries.length;
            const rows = activeMigrations.targetEntries.slice(0, count).map((row) => ({ hash: row.hash, created_at: row.when }));
            if (options.historyMismatch && state.historyCalls === 2) rows.at(-1).hash = 'mismatch';
            return { rows };
          }
          return { rows: [] };
        },
        release() { state.released += 1; },
      };
    }
    async end() {
      state.ended = true;
      if (options.endError) throw options.endError;
    }
  }
  const dependencies = {
    environment,
    PoolType: FixturePool,
    drizzleFactory: (pool) => ({ pool }),
    migrateRunner: async (db, config) => {
      state.migrationCalls += 1;
      assert.equal(db.pool instanceof FixturePool, true);
      state.capturedFolders.push(config.migrationsFolder);
      if (options.onMigrate) {
        await options.onMigrate(config);
      } else {
        assert.equal(config.migrationsFolder, path.join(projectRoot, 'drizzle'));
      }
      if (options.migrationError) throw options.migrationError;
    },
    catalogReader: async () => state.catalog,
    schemaVerifier: () => {
      if (options.schemaMismatch) throw new Error('Post-migration schema verification failed for public tables.');
    },
    log: () => {},
  };
  return { state, dependencies };
}

test('programmatic success verifies the final state and closes the pool', async () => {
  const { state, dependencies } = makePoolHarness();
  const result = await executeProgrammaticMigrations(target, migrations, projectRoot, dependencies);
  assert.equal(result, 0);
  assert.equal(state.migrationCalls, 1);
  assert.equal(state.historyCalls, 2);
  assert.equal(state.released, 2);
  assert.equal(state.ended, true);
  assert.deepEqual(
    { host: state.config.host, port: state.config.port, database: state.config.database, user: state.config.user, ssl: state.config.ssl },
    { host: '127.0.0.1', port: 5432, database: 'pgmantra_auth_test', user: 'pgmantra_test_user', ssl: false }
  );
});

test('SQL migration failures surface safe PostgreSQL diagnostics and close without retry', async () => {
  const sqlError = Object.assign(new Error('duplicate key value violates unique constraint'), {
    code: '23505', severity: 'ERROR', schema: 'public', table: 'owner_wallets', constraint: 'owner_wallets_org_idx',
  });
  const { state, dependencies } = makePoolHarness({ migrationError: sqlError });
  await assert.rejects(
    executeProgrammaticMigrations(target, migrations, projectRoot, dependencies),
    (error) => {
      assert.match(error.message, /code=23505/);
      assert.match(error.message, /constraint=owner_wallets_org_idx/);
      assert.doesNotMatch(error.message, /test-password-only/);
      return true;
    }
  );
  assert.equal(state.migrationCalls, 1);
  assert.equal(state.historyCalls, 1);
  assert.equal(state.ended, true);
});

test('connection failures are diagnosable, do not start migration, and still close the pool', async () => {
  const { state, dependencies } = makePoolHarness({
    connectError: Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' }),
  });
  await assert.rejects(executeProgrammaticMigrations(target, migrations, projectRoot, dependencies), /ECONNREFUSED/);
  assert.equal(state.migrationCalls, 0);
  assert.equal(state.ended, true);
});

test('wrong identity, missing history, and mismatched history block before migration', async () => {
  const cases = [
    { identity: { database: 'other_test', role: target.username, server_address: target.host, port: target.port } },
    { historyMissing: true },
    { historyRows: () => [{ hash: 'wrong', created_at: migrations.entries[0].when }] },
  ];
  for (const options of cases) {
    const { state, dependencies } = makePoolHarness(options);
    await assert.rejects(executeProgrammaticMigrations(target, migrations, projectRoot, dependencies));
    assert.equal(state.migrationCalls, 0);
    assert.equal(state.ended, true);
  }
});

test('runs the approved 0026–0029 tail when database history is verified through 0025', async () => {
  const { state, dependencies } = makePoolHarness({ initialHistoryCount: 26 });
  const result = await executeProgrammaticMigrations(target, migrations, projectRoot, dependencies);
  assert.equal(result, 0);
  assert.equal(state.migrationCalls, 1);
  assert.equal(state.historyCalls, 2);
  assert.equal(state.ended, true);
});

test('runs the approved 0027–0029 tail when database history is verified through 0026', async () => {
  const { state, dependencies } = makePoolHarness({ initialHistoryCount: 27 });
  const result = await executeProgrammaticMigrations(target, migrations, projectRoot, dependencies);
  assert.equal(result, 0);
  assert.equal(state.migrationCalls, 1);
  assert.equal(state.historyCalls, 2);
  assert.equal(state.ended, true);
});

test('runs the approved 0028–0029 tail when database history is verified through 0027', async () => {
  const { state, dependencies } = makePoolHarness({ initialHistoryCount: 28 });
  const result = await executeProgrammaticMigrations(target, migrations, projectRoot, dependencies);
  assert.equal(result, 0);
  assert.equal(state.migrationCalls, 1);
  assert.equal(state.historyCalls, 2);
  assert.equal(state.ended, true);
});

test('runs only migration 0029 when database history is verified through 0028', async () => {
  const { state, dependencies } = makePoolHarness({ initialHistoryCount: 29 });
  const result = await executeProgrammaticMigrations(target, migrations, projectRoot, dependencies);
  assert.equal(result, 0);
  assert.equal(state.migrationCalls, 1);
  assert.equal(state.historyCalls, 2);
  assert.equal(state.ended, true);
});

test('post-migration history and schema mismatches never report success', async () => {
  for (const options of [{ historyMismatch: true }, { schemaMismatch: true }]) {
    const { state, dependencies } = makePoolHarness(options);
    await assert.rejects(executeProgrammaticMigrations(target, migrations, projectRoot, dependencies), (error) => {
      assert.equal(error.name, 'MigrationOutcomeUnverifiedError');
      assert.match(error.message, /Do not retry until read-only inspection/);
      return true;
    });
    assert.equal(state.migrationCalls, 1);
    assert.equal(state.historyCalls, 2);
    assert.equal(state.ended, true);
  }
});

test('pool closure failure prevents success reporting', async () => {
  const { state, dependencies } = makePoolHarness({ endError: new Error('close failed') });
  await assert.rejects(executeProgrammaticMigrations(target, migrations, projectRoot, dependencies), /did not close cleanly/);
  assert.equal(state.ended, true);
});

test('execution entry rejects an unvalidated target before constructing a pool', async () => {
  const { state, dependencies } = makePoolHarness();
  await assert.rejects(
    executeProgrammaticMigrations({ ...target, database: 'another_test' }, migrations, projectRoot, dependencies),
    /target does not match the validated local fixture/
  );
  assert.equal(state.config, undefined);
  assert.equal(state.ended, false);
});

test('missing or invalid migration target fails before constructing a PostgreSQL pool', async () => {
  for (const badMigrations of [
    { entries: allEntries },
    { entries: allEntries, target: { tag: '0027_early_sphinx' } },
    { entries: allEntries, target: { tag: '0031_other' } },
  ]) {
    const { state, dependencies } = makePoolHarness();
    await assert.rejects(
      executeProgrammaticMigrations(target, badMigrations, projectRoot, dependencies),
      /(Explicit migration target is required|Unsupported migration target)/
    );
    assert.equal(state.config, undefined);
    assert.equal(state.connectCalls, 0);
  }
});

test('runs only migration 0030 when database history is verified through 0029', async () => {
  const { state, dependencies } = makePoolHarness({ initialHistoryCount: 30 });
  const result = await executeProgrammaticMigrations(target, migrations, projectRoot, dependencies);
  assert.equal(result, 0);
  assert.equal(state.migrationCalls, 1);
  assert.equal(state.historyCalls, 2);
  assert.equal(state.ended, true);
});

test('targeting 0029 stages exactly 30 entries, excludes 0030 SQL, passes staged dir to migrator, and cleans up in finally', async () => {
  let stagedDirDuringMigrate = null;
  const { state, dependencies } = makePoolHarness({
    initialHistoryCount: 29,
    migrationSet: migrations0029,
    onMigrate: async (config) => {
      stagedDirDuringMigrate = config.migrationsFolder;
      assert.notEqual(stagedDirDuringMigrate, path.join(projectRoot, 'drizzle'));
      const stagedJournal = JSON.parse(readFileSync(path.join(stagedDirDuringMigrate, 'meta', '_journal.json'), 'utf8'));
      assert.equal(stagedJournal.entries.length, 30);
      assert.equal(stagedJournal.entries.at(-1).tag, '0029_uploaded_files_delete_pending');
      assert.equal(existsSync(path.join(stagedDirDuringMigrate, '0029_uploaded_files_delete_pending.sql')), true);
      assert.equal(existsSync(path.join(stagedDirDuringMigrate, '0030_organization_whatsapp_configs.sql')), false);
    },
  });

  const result = await executeProgrammaticMigrations(target, migrations0029, projectRoot, dependencies);
  assert.equal(result, 0);
  assert.equal(state.migrationCalls, 1);
  assert.equal(state.historyCalls, 2);
  assert.equal(state.ended, true);
  assert.ok(stagedDirDuringMigrate);
  assert.equal(existsSync(stagedDirDuringMigrate), false);
});

test('targeting 0028 stages exactly 29 entries, excludes 0029 SQL, passes staged dir to migrator, and cleans up in finally', async () => {
  let stagedDirDuringMigrate = null;
  const { state, dependencies } = makePoolHarness({
    initialHistoryCount: 28,
    migrationSet: migrations0028,
    onMigrate: async (config) => {
      stagedDirDuringMigrate = config.migrationsFolder;
      assert.notEqual(stagedDirDuringMigrate, path.join(projectRoot, 'drizzle'));
      const stagedJournal = JSON.parse(readFileSync(path.join(stagedDirDuringMigrate, 'meta', '_journal.json'), 'utf8'));
      assert.equal(stagedJournal.entries.length, 29);
      assert.equal(stagedJournal.entries.at(-1).tag, '0028_razorpay_notification_wallet_provider');
      assert.equal(existsSync(path.join(stagedDirDuringMigrate, '0028_razorpay_notification_wallet_provider.sql')), true);
      assert.equal(existsSync(path.join(stagedDirDuringMigrate, '0029_uploaded_files_delete_pending.sql')), false);
    },
  });

  const result = await executeProgrammaticMigrations(target, migrations0028, projectRoot, dependencies);
  assert.equal(result, 0);
  assert.equal(state.migrationCalls, 1);
  assert.equal(state.historyCalls, 2);
  assert.equal(state.ended, true);
  assert.ok(stagedDirDuringMigrate);
  assert.equal(existsSync(stagedDirDuringMigrate), false);
});

test('targeting 0028 cleans up staged directory in finally even when migrator throws and rejects DB already at 29 rows', async () => {
  let stagedDirOnFailure = null;
  const { state: failState, dependencies: failDeps } = makePoolHarness({
    initialHistoryCount: 28,
    migrationSet: migrations0028,
    migrationError: Object.assign(new Error('SQL syntax error'), { code: '42601' }),
    onMigrate: async (config) => {
      stagedDirOnFailure = config.migrationsFolder;
      assert.equal(existsSync(path.join(stagedDirOnFailure, '0029_uploaded_files_delete_pending.sql')), false);
    },
  });
  await assert.rejects(
    executeProgrammaticMigrations(target, migrations0028, projectRoot, failDeps),
    /Programmatic migration failed/
  );
  assert.equal(failState.migrationCalls, 1);
  assert.equal(failState.ended, true);
  assert.ok(stagedDirOnFailure);
  assert.equal(existsSync(stagedDirOnFailure), false);

  const { state: alreadyAppliedState, dependencies: alreadyAppliedDeps } = makePoolHarness({
    initialHistoryCount: 29,
    migrationSet: migrations0028,
  });
  await assert.rejects(
    executeProgrammaticMigrations(target, migrations0028, projectRoot, alreadyAppliedDeps),
    /All approved migrations through 0028_razorpay_notification_wallet_provider are already applied/
  );
  assert.equal(alreadyAppliedState.migrationCalls, 0);
  assert.equal(alreadyAppliedState.ended, true);
});
