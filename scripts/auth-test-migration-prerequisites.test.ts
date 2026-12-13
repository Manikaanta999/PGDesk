import assert from 'node:assert/strict';
import test from 'node:test';
import {
  areAuthTestDdlPrerequisitesReady,
  AUTH_TEST_DDL_REFERENCED_TABLES,
  AUTH_TEST_DDL_TABLE_OWNERS,
  AUTH_TEST_REQUIRED_RUNTIME_TABLES,
  evaluateAuthTestDdlPrerequisites,
  hasRequiredAuthTestTableAccess,
  isExactAuthTestDatabaseIdentity,
} from './auth-test-migration-prerequisites.ts';

interface FixtureInput {
  tableOwners: Array<{ table_name: string; exists: boolean; owner_role: string | null }>;
  publicSchemaCanCreate: boolean;
  references: Array<{ table_name: string; exists: boolean; can_reference: boolean | null }>;
  history: {
    exists: boolean;
    can_select: boolean;
    can_insert: boolean;
    sequence_name: string | null;
    can_use_sequence: boolean | null;
  };
}

function readyInput(): FixtureInput {
  return {
    tableOwners: AUTH_TEST_DDL_TABLE_OWNERS.map((table_name) => ({
      table_name, exists: true, owner_role: 'pgmantra_test_user',
    })),
    publicSchemaCanCreate: true,
    references: AUTH_TEST_DDL_REFERENCED_TABLES.map((table_name) => ({
      table_name, exists: true, can_reference: true,
    })),
    history: {
      exists: true,
      can_select: true,
      can_insert: true,
      sequence_name: 'drizzle.__drizzle_migrations_id_seq',
      can_use_sequence: true,
    },
  };
}

test('requires the exact connected fixture identity', () => {
  const identity = {
    current_database: 'pgmantra_auth_test',
    current_user: 'pgmantra_test_user',
    server_address: '127.0.0.1',
    inet_server_port: 5432,
  };
  assert.equal(isExactAuthTestDatabaseIdentity(identity), true);
  for (const override of [
    { current_database: 'other_test' },
    { current_user: 'postgres' },
    { server_address: '127.0.0.2' },
    { server_address: '::1' },
    { inet_server_port: 5433 },
  ]) {
    assert.equal(isExactAuthTestDatabaseIdentity({ ...identity, ...override }), false);
  }
  assert.equal(isExactAuthTestDatabaseIdentity(undefined), false);
});

test('passes only when every migration DDL prerequisite is present', () => {
  const results = evaluateAuthTestDdlPrerequisites(readyInput());
  assert.equal(results.length, AUTH_TEST_DDL_TABLE_OWNERS.length + 1 + AUTH_TEST_DDL_REFERENCED_TABLES.length + 4);
  assert.equal(results.every((result) => result.status === 'PASS'), true);
  assert.equal(areAuthTestDdlPrerequisitesReady(results), true);
});

test('missing ownership fails for each pre-existing DDL target', () => {
  for (const tableName of AUTH_TEST_DDL_TABLE_OWNERS) {
    const input = readyInput();
    input.tableOwners = input.tableOwners.map((row) => row.table_name === tableName
      ? { ...row, owner_role: 'postgres' }
      : row);
    const results = evaluateAuthTestDdlPrerequisites(input);
    const ownerCheck = results.find((result) => result.name === `DDL owner: public.${tableName}`);
    assert.equal(ownerCheck?.status, 'FAIL');
    assert.equal(areAuthTestDdlPrerequisitesReady(results), false);
  }
});

test('missing required privileges fail closed', () => {
  const cases = [
    (input: FixtureInput) => { input.publicSchemaCanCreate = false; },
    (input: FixtureInput) => { input.references[0].can_reference = false; },
    (input: FixtureInput) => { input.history.can_select = false; },
    (input: FixtureInput) => { input.history.can_insert = false; },
    (input: FixtureInput) => { input.history.can_use_sequence = false; },
    (input: FixtureInput) => { input.history.sequence_name = null; },
  ];
  for (const makeMissing of cases) {
    const input = readyInput();
    makeMissing(input);
    const results = evaluateAuthTestDdlPrerequisites(input);
    assert.equal(results.some((result) => result.status === 'FAIL'), true);
    assert.equal(areAuthTestDdlPrerequisitesReady(results), false);
  }
});

test('payment reversal table preflight requires only SELECT, INSERT, and cleanup DELETE', () => {
  const ready = {
    table_name: 'payment_reversals', table_exists: true,
    can_select: true, can_insert: true, can_update: false, can_delete: true,
  };
  assert.equal(hasRequiredAuthTestTableAccess(ready), true);
  for (const privilege of ['can_select', 'can_insert', 'can_delete'] as const) {
    assert.equal(hasRequiredAuthTestTableAccess({ ...ready, [privilege]: false }), false, `${privilege} is required`);
  }
  assert.equal(hasRequiredAuthTestTableAccess({ ...ready, table_exists: false }), false);
});

test('payment reversal table is part of auth-test DML preflight', () => {
  assert.equal(AUTH_TEST_REQUIRED_RUNTIME_TABLES.includes('payment_reversals'), true);
});

test('missing catalog rows and unavailable privilege results are UNKNOWN and block', () => {
  const missingOwner = readyInput();
  missingOwner.tableOwners = missingOwner.tableOwners.filter((row) => row.table_name !== 'uploaded_files');
  const results = evaluateAuthTestDdlPrerequisites(missingOwner);
  assert.equal(results.find((result) => result.name === 'DDL owner: public.uploaded_files')?.status, 'UNKNOWN');
  assert.equal(areAuthTestDdlPrerequisitesReady(results), false);

  const missingPrivilege = readyInput();
  missingPrivilege.references[0].can_reference = null;
  const unknownResults = evaluateAuthTestDdlPrerequisites(missingPrivilege);
  assert.equal(unknownResults.find((result) => result.name === 'DDL privilege: REFERENCES public.organizations')?.status, 'UNKNOWN');
  assert.equal(areAuthTestDdlPrerequisitesReady(unknownResults), false);
});
