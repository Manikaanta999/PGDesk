import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import express, { type NextFunction, type Response } from 'express';
import { and, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { getLocalAuthTestDatabasePoolConfig } from '../../db/authTestConnection.ts';
import { parseAuthTestDatabaseUrl } from '../../db/authTestDatabase.ts';
import { isLocalAuthTestMode } from '../../lib/authTestMode.ts';
import { resolveStorageProvider, type StorageProvider } from '../../lib/storage.ts';
import type { AuthRequest } from '../../middleware/auth.ts';
import {
  assertNoStaleIntegrationFixtures,
  buildIntegrationOrgSlug,
  buildIntegrationPropertySlug,
  buildIntegrationUserEmail,
  buildStageBCursorKeyForRun,
  buildStaleBucketLookupCandidates,
  collectRunRateLimitCleanupIdentifiers,
  FILE_INTEGRATION_RUN_PREFIX,
  STAGE_B_CURSOR_SENTINEL_CUTOFF,
} from './filesIntegrationIsolation.ts';

const RUN_NONCE = randomUUID();
const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const FILE_TEST_TIMEOUT_MS = 30_000;
const STAGE_B_TEST_TIMEOUT_MS = 60_000;

function assertAuthTestEnvironmentConfigured() {
  if (process.env.NODE_ENV?.trim().toLowerCase() === 'production') {
    throw new Error('Uploaded-file PostgreSQL integration tests cannot run in NODE_ENV=production.');
  }
  const rawUrl = process.env.PGDESK_AUTH_TEST_DATABASE_URL;
  if (!rawUrl) {
    throw new Error(
      'PGDESK_AUTH_TEST_DATABASE_URL is required; refusing to silently skip PostgreSQL integration tests.'
    );
  }
  if (
    !isLocalAuthTestMode() ||
    process.env.VITE_PGDESK_AUTH_TEST_MODE !== 'true' ||
    process.env.PGDESK_AUTH_TEST_CONNECTION_MODE !== 'local-no-tls' ||
    process.env.PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL !== 'true'
  ) {
    throw new Error(
      'Uploaded-file PostgreSQL integration tests require local auth-test and local-no-tls environment guards.'
    );
  }
  const target = parseAuthTestDatabaseUrl(rawUrl);
  if (
    !target ||
    target.host !== '127.0.0.1' ||
    target.port !== 5432 ||
    target.databaseName !== 'pgmantra_auth_test' ||
    target.username !== 'pgmantra_test_user'
  ) {
    throw new Error(
      'Uploaded-file PostgreSQL integration tests are restricted to 127.0.0.1:5432/pgmantra_auth_test as pgmantra_test_user.'
    );
  }
  return getLocalAuthTestDatabasePoolConfig();
}

const poolBaseConfig = assertAuthTestEnvironmentConfigured();
process.env.NODE_ENV = 'test';
if (!process.env.SESSION_SECRET) {
  process.env.SESSION_SECRET = randomBytes(32).toString('base64url');
}

const poolConfigWithTimeouts = {
  ...poolBaseConfig,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 15_000,
  lock_timeout: 5_000,
  idle_in_transaction_session_timeout: 15_000,
};

const poolA = new Pool({ ...poolConfigWithTimeouts, max: 5 });
const poolB = new Pool({ ...poolConfigWithTimeouts, max: 3 });

if (!Reflect.set(globalThis, '_postgresPool', poolA)) {
  throw new Error('Unable to register isolated _postgresPool for uploaded-file PostgreSQL integration tests.');
}

const [
  { db, schema },
  {
    cleanupExpiredUploads,
    createFilesRouter,
    DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY,
    FILE_DELETE_FAST_ATTEMPTS,
  },
  { createUpdateTenantHandler },
  { createPostComplaintHandler },
  { recordAuditTx },
] = await Promise.all([
  import('../../db/index.ts'),
  import('./files.ts'),
  import('./tenants.ts'),
  import('./operations.ts'),
  import('../audit.ts'),
]);

const dbWorkerB = drizzle(poolB, { schema });

const createdOrgIds: number[] = [];
const createdUserIds: number[] = [];
const createdCursorKeys: string[] = [];
const openServers: Server[] = [];
let scratchRoot = '';
let localTestStorage: StorageProvider;
let prodCursorSnapshot: { exists: boolean; count?: number; resetAtMs?: number } = { exists: false };

function makeCursorKey(label: string): string {
  const key = buildStageBCursorKeyForRun(RUN_NONCE, label);
  createdCursorKeys.push(key);
  return key;
}

function wrapStorageProvider(base: StorageProvider, overrides: Partial<StorageProvider>): StorageProvider {
  return {
    providerName: overrides.providerName ?? base.providerName,
    getProviderInfo: overrides.getProviderInfo ?? (() => base.getProviderInfo()),
    uploadObject: overrides.uploadObject ?? ((p) => base.uploadObject(p)),
    downloadObject: overrides.downloadObject ?? ((k, b) => base.downloadObject(k, b)),
    deleteObject: overrides.deleteObject ?? ((k) => base.deleteObject(k)),
    objectExists: overrides.objectExists ?? ((k) => base.objectExists(k)),
    getPresignedUploadUrl: overrides.getPresignedUploadUrl ?? ((p) => base.getPresignedUploadUrl(p)),
    getPresignedDownloadUrl:
      overrides.getPresignedDownloadUrl ?? ((k, e) => base.getPresignedDownloadUrl(k, e)),
    saveBase64File: overrides.saveBase64File ?? ((p) => base.saveBase64File(p)),
    readFileBuffer: overrides.readFileBuffer ?? ((k, b) => base.readFileBuffer(k, b)),
    ...(overrides.readObjectHeader
      ? { readObjectHeader: overrides.readObjectHeader }
      : base.readObjectHeader
        ? { readObjectHeader: (k: string, m?: number) => base.readObjectHeader!(k, m) }
        : {}),
    ...(overrides.getSignedDownloadUrl
      ? { getSignedDownloadUrl: overrides.getSignedDownloadUrl }
      : base.getSignedDownloadUrl
        ? { getSignedDownloadUrl: (k: string, e?: number) => base.getSignedDownloadUrl!(k, e) }
        : {}),
  };
}

async function startServer(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1');
    server.once('listening', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Invalid Express test server address.'));
        return;
      }
      openServers.push(server);
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
    server.once('error', reject);
  });
}

async function closeServer(server: Server): Promise<void> {
  const idx = openServers.indexOf(server);
  if (idx >= 0) openServers.splice(idx, 1);
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

async function verifyPoolIdentityAndMigration0029(targetPool: Pool, label: string): Promise<void> {
  const client = await targetPool.connect();
  let inReadOnlyTx = false;
  try {
    await client.query('BEGIN READ ONLY');
    inReadOnlyTx = true;

    const identityRes = await client.query<{
      database: string;
      role: string;
      host: string | null;
      port: number | null;
    }>(
      `SELECT current_database() AS database,
              current_user AS role,
              host(inet_server_addr()) AS host,
              inet_server_port() AS port`
    );
    const idRow = identityRes.rows[0];
    assert.deepEqual(
      {
        database: idRow?.database,
        role: idRow?.role,
        host: idRow?.host,
        port: Number(idRow?.port),
      },
      {
        database: 'pgmantra_auth_test',
        role: 'pgmantra_test_user',
        host: '127.0.0.1',
        port: 5432,
      },
      `${label} connected identity must match pgmantra_auth_test on 127.0.0.1:5432 as pgmantra_test_user`
    );

    const migTableRes = await client.query<{ present: boolean }>(
      `SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present`
    );
    assert.equal(migTableRes.rows[0]?.present, true, `${label}: drizzle.__drizzle_migrations must exist`);

    const migrationsRes = await client.query<{ hash: string; created_at: string | number }>(
      `SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at ASC, id ASC`
    );
    const journalPath = path.resolve(process.cwd(), 'drizzle', 'meta', '_journal.json');
    const journal = JSON.parse(await fs.readFile(journalPath, 'utf8')) as {
      entries: Array<{ idx: number; tag: string; when: number }>;
    };
    assert.equal(journal.entries.length, 30);
    assert.equal(journal.entries[29]?.tag, '0029_uploaded_files_delete_pending');
    assert.equal(
      migrationsRes.rows.length,
      30,
      `${label}: database must have exactly 30 applied migrations ending at 0029_uploaded_files_delete_pending`
    );
    const sql0029 = await fs.readFile(
      path.resolve(process.cwd(), 'drizzle', '0029_uploaded_files_delete_pending.sql')
    );
    const expectedHash0029 = createHash('sha256').update(sql0029).digest('hex');
    const lastApplied = migrationsRes.rows[29];
    assert.equal(String(lastApplied?.hash).toLowerCase(), expectedHash0029.toLowerCase());
    assert.equal(Number(lastApplied?.created_at), Number(journal.entries[29]?.when));

    const privTables = [
      'rate_limit_buckets',
      'audit_logs',
      'complaints',
      'uploaded_files',
      'tenants',
      'properties',
      'users',
      'organizations',
    ];
    const privRes = await client.query<{
      table_name: string;
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
    }>(
      `SELECT t.table_name,
              has_table_privilege(current_user, format('public.%I', t.table_name), 'SELECT') AS can_select,
              has_table_privilege(current_user, format('public.%I', t.table_name), 'INSERT') AS can_insert,
              has_table_privilege(current_user, format('public.%I', t.table_name), 'UPDATE') AS can_update,
              has_table_privilege(current_user, format('public.%I', t.table_name), 'DELETE') AS can_delete
       FROM unnest($1::text[]) AS t(table_name)`,
      [privTables]
    );
    for (const row of privRes.rows) {
      assert.equal(
        row.can_select && row.can_insert && row.can_update && row.can_delete,
        true,
        `${label}: pgmantra_test_user lacks SELECT/INSERT/UPDATE/DELETE privilege on public.${row.table_name}`
      );
    }

    await client.query('ROLLBACK');
    inReadOnlyTx = false;
  } finally {
    if (inReadOnlyTx) {
      await client.query('ROLLBACK').catch(() => {});
    }
    client.release();
  }
}

async function createTestOrgAndFixture(suffix: string) {
  const [org] = await db
    .insert(schema.organizations)
    .values({
      name: `Files Int ${RUN_NONCE} ${suffix}`,
      slug: buildIntegrationOrgSlug(RUN_NONCE, suffix),
      commercialClassification: 'TEST',
      planTier: 'PRO',
      subscriptionStatus: 'ACTIVE',
      pilotEntitlement: false,
    })
    .returning();
  createdOrgIds.push(org.id);

  const [owner] = await db
    .insert(schema.users)
    .values({
      organizationId: org.id,
      name: `Owner ${suffix}`,
      email: buildIntegrationUserEmail(RUN_NONCE, suffix),
      role: 'OWNER',
      assignedPropertyIds: [],
    })
    .returning();
  createdUserIds.push(owner.id);

  const [property] = await db
    .insert(schema.properties)
    .values({
      organizationId: org.id,
      name: `Property ${suffix}`,
      slug: buildIntegrationPropertySlug(RUN_NONCE, suffix),
      address: '100 Integration Road',
      city: 'Bengaluru',
      genderType: 'COED',
      contactName: owner.name,
      contactPhone: '9876543210',
      isPublic: false,
    })
    .returning();

  const [tenant] = await db
    .insert(schema.tenants)
    .values({
      organizationId: org.id,
      propertyId: property.id,
      name: `Tenant ${suffix}`,
      phone: '9876501111',
      joinDate: '2026-01-01',
      monthlyRent: 10000,
      securityDeposit: 20000,
      status: 'ACTIVE',
    })
    .returning();

  return { org, owner, property, tenant };
}

before(async () => {
  await verifyPoolIdentityAndMigration0029(poolA, 'poolA');
  await verifyPoolIdentityAndMigration0029(poolB, 'poolB');

  // Detect interrupted prior test runs in a read-only transaction and refuse without modifying rows
  const client = await poolA.connect();
  let inReadOnlyTx = false;
  try {
    await client.query('BEGIN READ ONLY');
    inReadOnlyTx = true;

    const staleOrgs = await client.query<{ id: number; slug: string }>(
      `SELECT id, slug FROM public.organizations WHERE slug LIKE $1 ORDER BY id`,
      [`${FILE_INTEGRATION_RUN_PREFIX}-org-%`]
    );

    const staleUsers =
      staleOrgs.rows.length > 0
        ? await client.query<{ id: number }>(
            `SELECT id FROM public.users WHERE organization_id = ANY($1::int[])`,
            [staleOrgs.rows.map((r) => r.id)]
          )
        : { rows: [] as Array<{ id: number }> };

    const candidateHashes = buildStaleBucketLookupCandidates({
      staleOrgSlugs: staleOrgs.rows.map((r) => r.slug),
      staleUserIds: staleUsers.rows.map((u) => u.id),
      productionCursorKey: DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY,
    });
    const matchedBucketsRes =
      candidateHashes.length > 0
        ? await client.query<{ key_hash: string }>(
            `SELECT key_hash FROM public.rate_limit_buckets WHERE key_hash = ANY($1::text[])`,
            [candidateHashes]
          )
        : { rows: [] as Array<{ key_hash: string }> };

    // Detect abandoned Stage B cursor rows by sentinel reset_at (>= 9000-01-01) regardless of hash format
    const sentinelBucketsRes = await client.query<{ key_hash: string; reset_at: Date }>(
      `SELECT key_hash, reset_at FROM public.rate_limit_buckets WHERE reset_at >= $1 ORDER BY key_hash`,
      [STAGE_B_CURSOR_SENTINEL_CUTOFF]
    );

    assertNoStaleIntegrationFixtures({
      staleOrgs: staleOrgs.rows,
      sentinelBuckets: sentinelBucketsRes.rows.map((r) => ({
        keyHash: r.key_hash,
        resetAt: r.reset_at,
      })),
      matchedKeyHashBuckets: matchedBucketsRes.rows.map((r) => ({
        keyHash: r.key_hash,
      })),
      productionCursorKey: DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY,
    });

    const prodCursor = await client.query<{ count: number; reset_at: Date }>(
      `SELECT count, reset_at FROM public.rate_limit_buckets WHERE key_hash = $1 LIMIT 1`,
      [DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY]
    );
    if (prodCursor.rows[0]) {
      prodCursorSnapshot = {
        exists: true,
        count: Number(prodCursor.rows[0].count),
        resetAtMs: new Date(prodCursor.rows[0].reset_at).getTime(),
      };
    }

    await client.query('ROLLBACK');
    inReadOnlyTx = false;
  } finally {
    if (inReadOnlyTx) {
      await client.query('ROLLBACK').catch(() => {});
    }
    client.release();
  }

  scratchRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pgmantra-files-pg-int-'));
  localTestStorage = resolveStorageProvider('local_db', { uploadRoot: scratchRoot });
});

after(async () => {
  const cleanupErrors: Error[] = [];
  const runCleanupStep = async (label: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      const normalized = err instanceof Error ? err : new Error(String(err));
      cleanupErrors.push(new Error(`Cleanup step "${label}" failed: ${normalized.message}`));
    }
  };

  try {
    for (const srv of [...openServers]) {
      await runCleanupStep('closeServer', () => closeServer(srv));
    }

    await runCleanupStep('verify production cursor unchanged', async () => {
      const [prodCursorAfter] = await db
        .select({
          count: schema.rateLimitBuckets.count,
          resetAt: schema.rateLimitBuckets.resetAt,
        })
        .from(schema.rateLimitBuckets)
        .where(eq(schema.rateLimitBuckets.keyHash, DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY))
        .limit(1);

      if (!prodCursorSnapshot.exists) {
        assert.equal(prodCursorAfter, undefined, 'Production Stage B cursor must remain absent.');
      } else {
        assert.ok(prodCursorAfter, 'Pre-existing production Stage B cursor must remain present.');
        assert.equal(prodCursorAfter.count, prodCursorSnapshot.count);
        assert.equal(new Date(prodCursorAfter.resetAt).getTime(), prodCursorSnapshot.resetAtMs);
      }
    });

    const cleanupRateLimitIds = collectRunRateLimitCleanupIdentifiers({
      cursorKeys: createdCursorKeys,
      userIds: createdUserIds,
      productionCursorKey: DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY,
    });
    if (cleanupRateLimitIds.length > 0) {
      await runCleanupStep('delete rate_limit_buckets', async () => {
        await db
          .delete(schema.rateLimitBuckets)
          .where(inArray(schema.rateLimitBuckets.keyHash, cleanupRateLimitIds));
      });
    }

    if (createdOrgIds.length > 0) {
      // Strict child-to-parent FK order for tables written by Cases 1-7 (uploaded_files before tenants; properties before users)
      await runCleanupStep('delete audit_logs', async () => {
        await db.delete(schema.auditLogs).where(inArray(schema.auditLogs.organizationId, createdOrgIds));
      });
      await runCleanupStep('delete complaints', async () => {
        await db.delete(schema.complaints).where(inArray(schema.complaints.organizationId, createdOrgIds));
      });
      await runCleanupStep('delete uploaded_files', async () => {
        await db.delete(schema.uploadedFiles).where(inArray(schema.uploadedFiles.organizationId, createdOrgIds));
      });
      await runCleanupStep('delete tenants', async () => {
        await db.delete(schema.tenants).where(inArray(schema.tenants.organizationId, createdOrgIds));
      });
      await runCleanupStep('delete properties', async () => {
        await db.delete(schema.properties).where(inArray(schema.properties.organizationId, createdOrgIds));
      });
      await runCleanupStep('delete users', async () => {
        await db.delete(schema.users).where(inArray(schema.users.organizationId, createdOrgIds));
      });
      await runCleanupStep('delete organizations', async () => {
        await db.delete(schema.organizations).where(inArray(schema.organizations.id, createdOrgIds));
      });
    }

    if (scratchRoot) {
      await runCleanupStep('remove temp scratch dir', () =>
        fs.rm(scratchRoot, { recursive: true, force: true })
      );
    }
  } finally {
    await runCleanupStep('close poolB', () => poolB.end());
    await runCleanupStep('close poolA', () => poolA.end());
    Reflect.deleteProperty(globalThis, '_postgresPool');
  }

  if (cleanupErrors.length > 0) {
    throw new AggregateError(
      cleanupErrors,
      `Teardown failed for run ${RUN_NONCE} (${cleanupErrors.length} error(s)): ` +
        cleanupErrors.map((e) => e.message).join(' | ')
    );
  }
});

test(
  'Case 1: verifies migration 0029 uploaded_files columns, check constraints, and partial index catalog structure',
  { timeout: FILE_TEST_TIMEOUT_MS },
  async () => {
    const client = await poolA.connect();
    let inTx = false;
    try {
      await client.query('BEGIN READ ONLY');
      inTx = true;

      const colsRes = await client.query<{ column_name: string; is_nullable: boolean }>(
        `SELECT a.attname AS column_name, NOT a.attnotnull AS is_nullable
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname = 'uploaded_files'
           AND a.attnum > 0
           AND NOT a.attisdropped`
      );
      const colMap = new Map(colsRes.rows.map((r) => [r.column_name, r.is_nullable]));
      assert.equal(colMap.get('storage_location'), true);
      assert.equal(colMap.get('delete_attempts'), false);
      assert.equal(colMap.get('next_delete_attempt_at'), true);
      assert.equal(colMap.get('last_delete_error'), true);
      assert.equal(colMap.get('delete_claim_token'), true);
      assert.equal(colMap.get('delete_requested_at'), true);
      assert.equal(colMap.get('deleted_at'), true);

      const constraintsRes = await client.query<{ conname: string; def: string }>(
        `SELECT con.conname, pg_get_constraintdef(con.oid) AS def
         FROM pg_constraint con
         JOIN pg_class c ON c.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = 'uploaded_files' AND con.contype = 'c'`
      );
      const statusCheck = constraintsRes.rows.find((c) => c.conname === 'uploaded_files_status_check');
      const attemptsCheck = constraintsRes.rows.find((c) => c.conname === 'uploaded_files_delete_attempts_check');
      assert.ok(statusCheck && statusCheck.def.includes('DELETE_PENDING'));
      assert.ok(attemptsCheck && attemptsCheck.def.includes('delete_attempts >= 0'));

      const idxRes = await client.query<{
        index_name: string;
        is_valid: boolean;
        is_ready: boolean;
        predicate: string | null;
      }>(
        `SELECT i.relname AS index_name,
                x.indisvalid AS is_valid,
                x.indisready AS is_ready,
                pg_get_expr(x.indpred, x.indrelid) AS predicate
         FROM pg_index x
         JOIN pg_class t ON t.oid = x.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_class i ON i.oid = x.indexrelid
         WHERE n.nspname = 'public'
           AND t.relname = 'uploaded_files'
           AND i.relname = 'uploaded_files_delete_pending_idx'`
      );
      assert.equal(idxRes.rows.length, 1);
      assert.equal(idxRes.rows[0]!.is_valid, true);
      assert.equal(idxRes.rows[0]!.is_ready, true);
      assert.match(idxRes.rows[0]!.predicate ?? '', /DELETE_PENDING/);

      await client.query('ROLLBACK');
      inTx = false;
    } finally {
      if (inTx) await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  }
);

test(
  'Case 2: verifies custom Stage B cursor ON CONFLICT DO NOTHING and PostgreSQL CAS affected-row predicate',
  { timeout: FILE_TEST_TIMEOUT_MS },
  async () => {
    const cursorKey = makeCursorKey('cas');
    const resetAt = new Date('9999-12-31T00:00:00.000Z');

    await Promise.all([
      db
        .insert(schema.rateLimitBuckets)
        .values({ keyHash: cursorKey, count: 0, resetAt })
        .onConflictDoNothing({ target: schema.rateLimitBuckets.keyHash }),
      dbWorkerB
        .insert(schema.rateLimitBuckets)
        .values({ keyHash: cursorKey, count: 0, resetAt })
        .onConflictDoNothing({ target: schema.rateLimitBuckets.keyHash }),
    ]);

    const rows = await db
      .select()
      .from(schema.rateLimitBuckets)
      .where(eq(schema.rateLimitBuckets.keyHash, cursorKey));
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.count, 0);

    const [winA, winB] = await Promise.all([
      db
        .update(schema.rateLimitBuckets)
        .set({ count: 5000, resetAt })
        .where(and(eq(schema.rateLimitBuckets.keyHash, cursorKey), eq(schema.rateLimitBuckets.count, 0)))
        .returning({ count: schema.rateLimitBuckets.count }),
      dbWorkerB
        .update(schema.rateLimitBuckets)
        .set({ count: 1234, resetAt })
        .where(and(eq(schema.rateLimitBuckets.keyHash, cursorKey), eq(schema.rateLimitBuckets.count, 0)))
        .returning({ count: schema.rateLimitBuckets.count }),
    ]);

    const wins = [winA.length, winB.length].sort((a, b) => a - b);
    assert.deepEqual(wins, [0, 1]);
    const winnerValue = winA.length === 1 ? 5000 : 1234;

    const staleUpdate = await db
      .update(schema.rateLimitBuckets)
      .set({ count: 99, resetAt })
      .where(and(eq(schema.rateLimitBuckets.keyHash, cursorKey), eq(schema.rateLimitBuckets.count, 0)))
      .returning({ count: schema.rateLimitBuckets.count });
    assert.equal(staleUpdate.length, 0);

    const [finalRow] = await db
      .select()
      .from(schema.rateLimitBuckets)
      .where(eq(schema.rateLimitBuckets.keyHash, cursorKey));
    assert.equal(finalRow?.count, winnerValue);
  }
);

test(
  'Case 3: verifies Stage B scanning >5,000 PostgreSQL referenced READY rows, cursor wraparound, and behind-cursor orphan discovery',
  { timeout: STAGE_B_TEST_TIMEOUT_MS },
  async () => {
    const { org, owner, property, tenant } = await createTestOrgAndFixture('stage-b');
    const cursorKey = makeCursorKey('stage-b-5k');
    const storageLoc = localTestStorage.getProviderInfo().location!;
    const oldCreatedAt = new Date('2026-10-01T00:00:00.000Z');
    const sweepClock = new Date('2026-12-01T10:00:00.000Z');

    const insertedFileIds: number[] = [];
    for (let offset = 0; offset < 5200; offset += 500) {
      const batchSize = Math.min(500, 5200 - offset);
      const inserted = await db
        .insert(schema.uploadedFiles)
        .values(
          Array.from({ length: batchSize }, (_, i) => ({
            organizationId: org.id,
            ownerUserId: owner.id,
            tenantId: null,
            fileName: `ref-${offset + i + 1}.png`,
            mimeType: 'image/png',
            sizeBytes: VALID_PNG.length,
            storageKey: `org/${org.id}/complaint_photo/ref-${offset + i + 1}.png`,
            provider: 'local_db',
            storageLocation: storageLoc,
            contentBase64: VALID_PNG.toString('base64'),
            isPrivate: false,
            status: 'READY',
            category: 'COMPLAINT_PHOTO',
            encryptionVersion: 0,
            encryptionKeyVersion: null,
            createdAt: oldCreatedAt,
          }))
        )
        .returning({ id: schema.uploadedFiles.id });
      insertedFileIds.push(...inserted.map((r) => r.id));
    }
    insertedFileIds.sort((a, b) => a - b);
    assert.equal(insertedFileIds.length, 5200);

    const complaintIds: number[] = [];
    for (let offset = 0; offset < insertedFileIds.length; offset += 500) {
      const chunkIds = insertedFileIds.slice(offset, offset + 500);
      const insertedComplaints = await db
        .insert(schema.complaints)
        .values(
          chunkIds.map((fileId, idx) => ({
            organizationId: org.id,
            propertyId: property.id,
            tenantId: tenant.id,
            title: `Complaint ${offset + idx + 1}`,
            category: 'OTHER' as const,
            priority: 'LOW' as const,
            description: 'Attached complaint photo',
            photoUrl: `/api/files/${fileId}`,
            status: 'OPEN' as const,
          }))
        )
        .returning({ id: schema.complaints.id });
      complaintIds.push(...insertedComplaints.map((c) => c.id));
    }

    const savedOrphan = await localTestStorage.uploadObject({
      buffer: VALID_PNG,
      mimeType: 'image/png',
      fileName: 'orphan-5201.png',
      organizationId: org.id,
      category: 'COMPLAINT_PHOTO',
    });
    const [orphanTail] = await db
      .insert(schema.uploadedFiles)
      .values({
        organizationId: org.id,
        ownerUserId: owner.id,
        tenantId: null,
        fileName: savedOrphan.fileName,
        mimeType: savedOrphan.mimeType,
        sizeBytes: savedOrphan.sizeBytes,
        storageKey: savedOrphan.storageKey,
        provider: savedOrphan.provider,
        storageLocation: storageLoc,
        contentBase64: savedOrphan.contentBase64,
        isPrivate: false,
        status: 'READY',
        category: 'COMPLAINT_PHOTO',
        encryptionVersion: 0,
        encryptionKeyVersion: null,
        createdAt: oldCreatedAt,
      })
      .returning();

    const fileId42 = insertedFileIds[41]!;
    const complaint42Id = complaintIds[41]!;
    const fileId77 = insertedFileIds[76]!;
    const complaint77Id = complaintIds[76]!;
    const expected5000Cursor = insertedFileIds[4999]!;

    const readCursor = async () => {
      const [row] = await db
        .select({ count: schema.rateLimitBuckets.count })
        .from(schema.rateLimitBuckets)
        .where(eq(schema.rateLimitBuckets.keyHash, cursorKey));
      return row?.count ?? null;
    };

    // Sweep 1: Bounded 5,000-row scan stops at 5,000th row before reaching orphanTail
    const sweep1 = await cleanupExpiredUploads({
      database: db,
      storage: () => localTestStorage,
      now: () => sweepClock,
      scopeOrganizationIds: [org.id],
      stageBCursorKey: cursorKey,
    });
    assert.equal(sweep1.cleanedCount, 0);
    assert.equal(await readCursor(), expected5000Cursor);

    // Detach complaint42 so fileId42 becomes eligible behind the persisted cursor
    await db
      .update(schema.complaints)
      .set({ photoUrl: null })
      .where(and(eq(schema.complaints.id, complaint42Id), eq(schema.complaints.organizationId, org.id)));

    // Sweep 2: Resumes > 5000th row, deletes orphanTail using real PostgreSQL findReferencedFileIds, and resets cursor to 0
    const sweep2 = await cleanupExpiredUploads({
      database: db,
      storage: () => localTestStorage,
      now: () => new Date(sweepClock.getTime() + 60_000),
      scopeOrganizationIds: [org.id],
      stageBCursorKey: cursorKey,
    });
    assert.equal(sweep2.cleanedCount, 1);
    assert.equal(await readCursor(), 0);
    const [orphanAfter2] = await db
      .select()
      .from(schema.uploadedFiles)
      .where(eq(schema.uploadedFiles.id, orphanTail.id));
    assert.equal(orphanAfter2?.status, 'DELETED');
    assert.equal((await localTestStorage.objectExists(savedOrphan.storageKey)).exists, false);

    // Sweep 3: Restarts from reset cursor 0 and discovers behind-cursor orphan fileId42
    const sweep3 = await cleanupExpiredUploads({
      database: db,
      storage: () => localTestStorage,
      now: () => new Date(sweepClock.getTime() + 120_000),
      scopeOrganizationIds: [org.id],
      stageBCursorKey: cursorKey,
    });
    assert.equal(sweep3.cleanedCount, 1);
    assert.equal(await readCursor(), expected5000Cursor);
    const [file42After] = await db
      .select()
      .from(schema.uploadedFiles)
      .where(eq(schema.uploadedFiles.id, fileId42));
    assert.equal(file42After?.status, 'DELETED');

    // Empty-tail wrap boundary: advance cursor past max existing ID, detach fileId77, verify single sweep wraps & cleans fileId77
    const maxFileId = Math.max(orphanTail.id, insertedFileIds[5199]!);
    await db
      .update(schema.rateLimitBuckets)
      .set({ count: maxFileId })
      .where(eq(schema.rateLimitBuckets.keyHash, cursorKey));
    await db
      .update(schema.complaints)
      .set({ photoUrl: null })
      .where(and(eq(schema.complaints.id, complaint77Id), eq(schema.complaints.organizationId, org.id)));

    const wrapSweep = await cleanupExpiredUploads({
      database: db,
      storage: () => localTestStorage,
      now: () => new Date(sweepClock.getTime() + 180_000),
      scopeOrganizationIds: [org.id],
      stageBCursorKey: cursorKey,
    });
    assert.equal(wrapSweep.cleanedCount, 1);
    const [file77After] = await db
      .select()
      .from(schema.uploadedFiles)
      .where(eq(schema.uploadedFiles.id, fileId77));
    assert.equal(file77After?.status, 'DELETED');
  }
);

test(
  'Case 4: verifies real PostgreSQL FOR UPDATE SKIP LOCKED across two independent connections',
  { timeout: FILE_TEST_TIMEOUT_MS },
  async () => {
    const { org, owner } = await createTestOrgAndFixture('skip-locked');
    const cursorKey = makeCursorKey('skip-locked');
    const storageLoc = localTestStorage.getProviderInfo().location!;
    const nowTime = new Date('2026-12-01T12:00:00.000Z');

    const objX = await localTestStorage.uploadObject({
      buffer: VALID_PNG,
      mimeType: 'image/png',
      fileName: 'skip-x.png',
      organizationId: org.id,
      category: 'COMPLAINT_PHOTO',
    });
    const objY = await localTestStorage.uploadObject({
      buffer: VALID_PNG,
      mimeType: 'image/png',
      fileName: 'skip-y.png',
      organizationId: org.id,
      category: 'COMPLAINT_PHOTO',
    });

    const [rowX, rowY] = await db
      .insert(schema.uploadedFiles)
      .values([
        {
          organizationId: org.id,
          ownerUserId: owner.id,
          tenantId: null,
          fileName: objX.fileName,
          mimeType: objX.mimeType,
          sizeBytes: objX.sizeBytes,
          storageKey: objX.storageKey,
          provider: objX.provider,
          storageLocation: storageLoc,
          contentBase64: objX.contentBase64,
          isPrivate: false,
          status: 'DELETE_PENDING',
          category: 'COMPLAINT_PHOTO',
          encryptionVersion: 0,
          encryptionKeyVersion: null,
          deleteRequestedAt: new Date(nowTime.getTime() - 60_000),
          nextDeleteAttemptAt: new Date(nowTime.getTime() - 30_000),
        },
        {
          organizationId: org.id,
          ownerUserId: owner.id,
          tenantId: null,
          fileName: objY.fileName,
          mimeType: objY.mimeType,
          sizeBytes: objY.sizeBytes,
          storageKey: objY.storageKey,
          provider: objY.provider,
          storageLocation: storageLoc,
          contentBase64: objY.contentBase64,
          isPrivate: false,
          status: 'DELETE_PENDING',
          category: 'COMPLAINT_PHOTO',
          encryptionVersion: 0,
          encryptionKeyVersion: null,
          deleteRequestedAt: new Date(nowTime.getTime() - 60_000),
          nextDeleteAttemptAt: new Date(nowTime.getTime() - 30_000),
        },
      ])
      .returning();

    const clientA = await poolA.connect();
    let txAOpen = false;
    try {
      await clientA.query('BEGIN');
      txAOpen = true;
      await clientA.query(`SELECT id FROM public.uploaded_files WHERE id = $1 FOR UPDATE`, [rowX.id]);

      const startedAt = Date.now();
      const workerBResult = await Promise.race([
        cleanupExpiredUploads({
          database: dbWorkerB,
          storage: () => localTestStorage,
          now: () => nowTime,
          scopeOrganizationIds: [org.id],
          stageBCursorKey: cursorKey,
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('SKIP LOCKED verification timed out waiting on lock')), 5_000)
        ),
      ]);
      const elapsedMs = Date.now() - startedAt;

      assert.ok(elapsedMs < 4_000);
      assert.equal(workerBResult.cleanedCount, 1);

      const [afterY] = await dbWorkerB
        .select()
        .from(schema.uploadedFiles)
        .where(eq(schema.uploadedFiles.id, rowY.id));
      assert.equal(afterY?.status, 'DELETED');

      const [afterX] = await dbWorkerB
        .select()
        .from(schema.uploadedFiles)
        .where(eq(schema.uploadedFiles.id, rowX.id));
      assert.equal(afterX?.status, 'DELETE_PENDING');
      assert.equal(afterX?.deleteClaimToken, null);

      await clientA.query('ROLLBACK');
      txAOpen = false;
    } finally {
      if (txAOpen) await clientA.query('ROLLBACK').catch(() => {});
      clientA.release();
    }

    const followUp = await cleanupExpiredUploads({
      database: dbWorkerB,
      storage: () => localTestStorage,
      now: () => nowTime,
      scopeOrganizationIds: [org.id],
      stageBCursorKey: cursorKey,
    });
    assert.equal(followUp.cleanedCount, 1);
    const [finalX] = await db.select().from(schema.uploadedFiles).where(eq(schema.uploadedFiles.id, rowX.id));
    assert.equal(finalX?.status, 'DELETED');
  }
);

test(
  'Case 5: verifies competing Stage C workers, claim tokens, 5m lease expiry, and stale success/failure CAS rejection',
  { timeout: FILE_TEST_TIMEOUT_MS },
  async () => {
    const { org, owner } = await createTestOrgAndFixture('stage-c-cas');
    const cursorKey = makeCursorKey('stage-c-cas');
    const storageLoc = localTestStorage.getProviderInfo().location!;
    let clock = new Date('2026-12-01T14:00:00.000Z');

    const objSuccess = await localTestStorage.uploadObject({
      buffer: VALID_PNG,
      mimeType: 'image/png',
      fileName: 'cas-success.png',
      organizationId: org.id,
      category: 'COMPLAINT_PHOTO',
    });
    const objFail = await localTestStorage.uploadObject({
      buffer: VALID_PNG,
      mimeType: 'image/png',
      fileName: 'cas-fail.png',
      organizationId: org.id,
      category: 'COMPLAINT_PHOTO',
    });

    const [rowSuccess, rowFail] = await db
      .insert(schema.uploadedFiles)
      .values([
        {
          organizationId: org.id,
          ownerUserId: owner.id,
          tenantId: null,
          fileName: objSuccess.fileName,
          mimeType: objSuccess.mimeType,
          sizeBytes: objSuccess.sizeBytes,
          storageKey: objSuccess.storageKey,
          provider: objSuccess.provider,
          storageLocation: storageLoc,
          contentBase64: objSuccess.contentBase64,
          isPrivate: false,
          status: 'DELETE_PENDING',
          category: 'COMPLAINT_PHOTO',
          encryptionVersion: 0,
          encryptionKeyVersion: null,
          deleteRequestedAt: new Date(clock.getTime() - 60_000),
          nextDeleteAttemptAt: new Date(clock.getTime() - 30_000),
        },
        {
          organizationId: org.id,
          ownerUserId: owner.id,
          tenantId: null,
          fileName: objFail.fileName,
          mimeType: objFail.mimeType,
          sizeBytes: objFail.sizeBytes,
          storageKey: objFail.storageKey,
          provider: objFail.provider,
          storageLocation: storageLoc,
          contentBase64: objFail.contentBase64,
          isPrivate: false,
          status: 'DELETE_PENDING',
          category: 'COMPLAINT_PHOTO',
          encryptionVersion: 0,
          encryptionKeyVersion: null,
          deleteRequestedAt: new Date(clock.getTime() - 60_000),
          nextDeleteAttemptAt: new Date(clock.getTime() - 30_000),
        },
      ])
      .returning();

    let unblockSuccess!: () => void;
    let unblockFail!: () => void;
    let signalSuccessEntered!: () => void;
    let signalFailEntered!: () => void;
    const successEntered = new Promise<void>((r) => {
      signalSuccessEntered = r;
    });
    const failEntered = new Promise<void>((r) => {
      signalFailEntered = r;
    });
    let pausedSuccess = false;
    let pausedFail = false;

    const worker1Storage = wrapStorageProvider(localTestStorage, {
      async deleteObject(key: string) {
        if (key === objSuccess.storageKey && !pausedSuccess) {
          pausedSuccess = true;
          signalSuccessEntered();
          await new Promise<void>((r) => {
            unblockSuccess = r;
          });
          return localTestStorage.deleteObject(key);
        }
        if (key === objFail.storageKey && !pausedFail) {
          pausedFail = true;
          signalFailEntered();
          await new Promise<void>((r) => {
            unblockFail = r;
          });
          throw Object.assign(new Error('Simulated slow Worker 1 EACCES failure'), { code: 'EACCES' });
        }
        return localTestStorage.deleteObject(key);
      },
    });

    const worker1Promise = cleanupExpiredUploads({
      database: db,
      storage: () => worker1Storage,
      now: () => clock,
      scopeOrganizationIds: [org.id],
      stageBCursorKey: cursorKey,
    });
    await successEntered;

    const [claimed1] = await db
      .select()
      .from(schema.uploadedFiles)
      .where(eq(schema.uploadedFiles.id, rowSuccess.id));
    const token1 = claimed1?.deleteClaimToken;
    assert.ok(typeof token1 === 'string' && token1.length > 0);
    assert.equal(claimed1?.nextDeleteAttemptAt?.getTime(), clock.getTime() + 5 * 60_000);

    // Worker 2 runs inside 5m lease -> cannot reclaim rowSuccess or rowFail (unblockSuccess runs first sequentially)
    clock = new Date('2026-12-01T14:02:00.000Z');
    const insideLease = await cleanupExpiredUploads({
      database: dbWorkerB,
      storage: () => localTestStorage,
      now: () => clock,
      scopeOrganizationIds: [org.id],
      stageBCursorKey: cursorKey,
    });
    assert.equal(insideLease.cleanedCount, 0);

    // Advance past 5m lease -> Worker 2 reclaims rowSuccess AND claims+deletes rowFail before Worker 1 enters fail
    const worker2FinishTime = new Date('2026-12-01T14:06:00.000Z');
    clock = worker2FinishTime;
    const worker2Sweep = await cleanupExpiredUploads({
      database: dbWorkerB,
      storage: () => localTestStorage,
      now: () => clock,
      scopeOrganizationIds: [org.id],
      stageBCursorKey: cursorKey,
    });
    assert.equal(worker2Sweep.cleanedCount, 2);

    const [afterWorker2Success] = await db
      .select()
      .from(schema.uploadedFiles)
      .where(eq(schema.uploadedFiles.id, rowSuccess.id));
    assert.equal(afterWorker2Success?.status, 'DELETED');
    assert.equal(afterWorker2Success?.deletedAt?.getTime(), worker2FinishTime.getTime());

    // Now unblock Worker 1: rowSuccess finishes idempotently, rowFail finishes throwing EACCES after claim was already finalized
    clock = new Date('2026-12-01T14:07:00.000Z');
    unblockSuccess();
    await failEntered;
    unblockFail();

    const worker1Result = await worker1Promise;
    assert.equal(worker1Result.cleanedCount, 0);
    assert.equal(worker1Result.pendingRetryCount, 0);

    const [finalSuccess, finalFail] = await db
      .select()
      .from(schema.uploadedFiles)
      .where(inArray(schema.uploadedFiles.id, [rowSuccess.id, rowFail.id]));
    assert.equal(finalSuccess?.status, 'DELETED');
    assert.equal(finalSuccess?.deletedAt?.getTime(), worker2FinishTime.getTime());
    assert.equal(finalFail?.status, 'DELETED');
    assert.equal(finalFail?.deleteAttempts, 0);
    assert.equal(finalFail?.lastDeleteError, null);
  }
);

test(
  'Case 6: verifies historical NULL storage_location deletion fails closed, preserves contentBase64, and rolls back on audit failure',
  { timeout: FILE_TEST_TIMEOUT_MS },
  async () => {
    const { org, owner } = await createTestOrgAndFixture('null-loc');
    const saved = await localTestStorage.uploadObject({
      buffer: VALID_PNG,
      mimeType: 'image/png',
      fileName: 'legacy-doc.png',
      organizationId: org.id,
      category: 'COMPLAINT_PHOTO',
    });

    const [histGood, histAuditFail] = await db
      .insert(schema.uploadedFiles)
      .values([
        {
          organizationId: org.id,
          ownerUserId: owner.id,
          tenantId: null,
          fileName: saved.fileName,
          mimeType: saved.mimeType,
          sizeBytes: saved.sizeBytes,
          storageKey: saved.storageKey,
          provider: 'local_db',
          storageLocation: null,
          contentBase64: VALID_PNG.toString('base64'),
          isPrivate: false,
          status: 'READY',
          category: 'COMPLAINT_PHOTO',
          encryptionVersion: 0,
          encryptionKeyVersion: null,
        },
        {
          organizationId: org.id,
          ownerUserId: owner.id,
          tenantId: null,
          fileName: 'legacy-audit-fail.png',
          mimeType: 'image/png',
          sizeBytes: VALID_PNG.length,
          storageKey: `org/${org.id}/complaint_photo/legacy-audit-fail.png`,
          provider: 'local_db',
          storageLocation: null,
          contentBase64: VALID_PNG.toString('base64'),
          isPrivate: false,
          status: 'READY',
          category: 'COMPLAINT_PHOTO',
          encryptionVersion: 0,
          encryptionKeyVersion: null,
        },
      ])
      .returning();

    let deleteCalls = 0;
    const spyStorage = wrapStorageProvider(localTestStorage, {
      async deleteObject(key: string) {
        deleteCalls += 1;
        return localTestStorage.deleteObject(key);
      },
    });

    const app = express();
    app.use(express.json());
    app.use(
      '/api/files',
      createFilesRouter({
        database: db,
        storage: () => spyStorage,
        authMiddleware: (req: AuthRequest, _res: Response, next: NextFunction) => {
          req.user = {
            id: owner.id,
            organizationId: org.id,
            name: owner.name,
            email: owner.email,
            phone: null,
            role: 'OWNER',
            assignedPropertyIds: [],
          };
          next();
        },
        subscriptionMiddleware: (_req, _res, next) => next(),
      })
    );
    const srv = await startServer(app);
    try {
      const delRes = await fetch(`${srv.baseUrl}/api/files/${histGood.id}`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      assert.deepEqual(await delRes.json(), { ok: true, storageCleanupPending: true });
      assert.equal(deleteCalls, 0);

      const [afterDel] = await db
        .select()
        .from(schema.uploadedFiles)
        .where(eq(schema.uploadedFiles.id, histGood.id));
      assert.equal(afterDel?.status, 'DELETE_PENDING');
      assert.equal(afterDel?.contentBase64, VALID_PNG.toString('base64'));
      assert.equal(afterDel?.deleteAttempts, FILE_DELETE_FAST_ATTEMPTS + 1);
      assert.match(afterDel?.lastDeleteError ?? '', /^UNKNOWN_STORAGE_LOCATION:/);
      assert.equal((await localTestStorage.objectExists(saved.storageKey)).exists, true);

      const audits = await db
        .select()
        .from(schema.auditLogs)
        .where(
          and(
            eq(schema.auditLogs.organizationId, org.id),
            eq(schema.auditLogs.action, 'FILE_DELETED'),
            eq(schema.auditLogs.entityType, 'UPLOADED_FILE'),
            eq(schema.auditLogs.entityId, String(histGood.id))
          )
        );
      assert.equal(audits.length, 1);
    } finally {
      await closeServer(srv.server);
    }

    // Broken audit inside Phase 1 tx rolls back DELETE_PENDING cleanly back to READY
    const failAuditApp = express();
    failAuditApp.use(express.json());
    failAuditApp.use(
      '/api/files',
      createFilesRouter({
        database: db,
        storage: () => spyStorage,
        recordAuditTx: async () => {
          throw new Error('Simulated PostgreSQL audit failure');
        },
        authMiddleware: (req: AuthRequest, _res: Response, next: NextFunction) => {
          req.user = {
            id: owner.id,
            organizationId: org.id,
            name: owner.name,
            email: owner.email,
            phone: null,
            role: 'OWNER',
            assignedPropertyIds: [],
          };
          next();
        },
        subscriptionMiddleware: (_req, _res, next) => next(),
      })
    );
    const failSrv = await startServer(failAuditApp);
    try {
      const failRes = await fetch(`${failSrv.baseUrl}/api/files/${histAuditFail.id}`, { method: 'DELETE' });
      assert.equal(failRes.status, 500);
      assert.equal(deleteCalls, 0);

      const [stillReady] = await db
        .select()
        .from(schema.uploadedFiles)
        .where(eq(schema.uploadedFiles.id, histAuditFail.id));
      assert.equal(stillReady?.status, 'READY');
      assert.equal(stillReady?.contentBase64, VALID_PNG.toString('base64'));
    } finally {
      await closeServer(failSrv.server);
    }
  }
);

test(
  'Case 7: verifies attachment validation versus deletion races in both PostgreSQL row-lock orders',
  { timeout: FILE_TEST_TIMEOUT_MS },
  async () => {
    const { org, owner, property, tenant } = await createTestOrgAndFixture('attach-race');
    const storageLoc = localTestStorage.getProviderInfo().location!;

    const objA = await localTestStorage.uploadObject({
      buffer: VALID_PNG,
      mimeType: 'image/png',
      fileName: 'race-complaint.png',
      organizationId: org.id,
      category: 'COMPLAINT_PHOTO',
    });
    const objB = await localTestStorage.uploadObject({
      buffer: VALID_PNG,
      mimeType: 'image/png',
      fileName: 'race-kyc.png',
      organizationId: org.id,
      category: 'KYC_DOCUMENT',
    });

    const [fileA, fileB] = await db
      .insert(schema.uploadedFiles)
      .values([
        {
          organizationId: org.id,
          ownerUserId: owner.id,
          tenantId: null,
          fileName: objA.fileName,
          mimeType: objA.mimeType,
          sizeBytes: objA.sizeBytes,
          storageKey: objA.storageKey,
          provider: objA.provider,
          storageLocation: storageLoc,
          contentBase64: objA.contentBase64,
          isPrivate: false,
          status: 'READY',
          category: 'COMPLAINT_PHOTO',
          encryptionVersion: 0,
          encryptionKeyVersion: null,
        },
        {
          organizationId: org.id,
          ownerUserId: owner.id,
          tenantId: null,
          fileName: objB.fileName,
          mimeType: objB.mimeType,
          sizeBytes: objB.sizeBytes,
          storageKey: objB.storageKey,
          provider: objB.provider,
          storageLocation: storageLoc,
          contentBase64: objB.contentBase64,
          isPrivate: true,
          status: 'READY',
          category: 'KYC_DOCUMENT',
          encryptionVersion: 0,
          encryptionKeyVersion: null,
        },
      ])
      .returning();

    // Order 1: POST /api/complaints holds FOR UPDATE on fileA (poolA) -> DELETE /api/files/:id (poolB) waits then returns 409
    let signalComplaintLocked!: () => void;
    let releaseComplaintCommit!: () => void;
    const complaintLocked = new Promise<void>((r) => {
      signalComplaintLocked = r;
    });
    let deleteACalls = 0;
    const spyStorageA = wrapStorageProvider(localTestStorage, {
      async deleteObject(key: string) {
        deleteACalls += 1;
        return localTestStorage.deleteObject(key);
      },
    });

    const appOrder1 = express();
    appOrder1.use(express.json());
    appOrder1.use((req: AuthRequest, _res, next) => {
      req.user = {
        id: owner.id,
        organizationId: org.id,
        name: owner.name,
        email: owner.email,
        phone: null,
        role: 'OWNER',
        assignedPropertyIds: [property.id],
        organizationPropertyIds: [property.id],
      };
      next();
    });
    appOrder1.post(
      '/api/complaints',
      createPostComplaintHandler({
        database: db,
        auditTxWriter: async (tx, params) => {
          signalComplaintLocked();
          await new Promise<void>((r) => {
            releaseComplaintCommit = r;
          });
          await recordAuditTx(tx, params);
        },
      })
    );
    appOrder1.use(
      '/api/files',
      createFilesRouter({
        database: dbWorkerB,
        storage: () => spyStorageA,
        authMiddleware: (_req, _res, next) => next(),
        subscriptionMiddleware: (_req, _res, next) => next(),
      })
    );

    const srv1 = await startServer(appOrder1);
    try {
      const complaintPromise = fetch(`${srv1.baseUrl}/api/complaints`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenantId: tenant.id,
          title: 'Pipe leak',
          description: 'Water leaking near sink',
          category: 'PLUMBING',
          photoUrl: `/api/files/${fileA.id}`,
        }),
      });
      await complaintLocked;

      let deleteSettled = false;
      const deletePromise = fetch(`${srv1.baseUrl}/api/files/${fileA.id}`, {
        method: 'DELETE',
      }).then((res) => {
        deleteSettled = true;
        return res;
      });

      await new Promise((r) => setTimeout(r, 150));
      assert.equal(deleteSettled, false, 'DELETE must block on PostgreSQL FOR UPDATE lock held by attachment tx');

      releaseComplaintCommit();
      const [complaintRes, deleteRes] = await Promise.all([complaintPromise, deletePromise]);
      assert.equal(complaintRes.status, 201);
      assert.equal(deleteRes.status, 409);
      assert.equal(deleteACalls, 0);

      const [afterFileA] = await db
        .select()
        .from(schema.uploadedFiles)
        .where(eq(schema.uploadedFiles.id, fileA.id));
      assert.equal(afterFileA?.status, 'READY');
      assert.equal(afterFileA?.tenantId, tenant.id);
    } finally {
      await closeServer(srv1.server);
    }

    // Order 2: DELETE /api/files/:id holds FOR UPDATE on fileB (poolA) -> PATCH /api/tenants/:id (poolB) waits then fails 403
    let signalDeleteLocked!: () => void;
    let releaseDeleteCommit!: () => void;
    const deleteLocked = new Promise<void>((r) => {
      signalDeleteLocked = r;
    });

    const appOrder2 = express();
    appOrder2.use(express.json());
    appOrder2.use((req: AuthRequest, _res, next) => {
      req.user = {
        id: owner.id,
        organizationId: org.id,
        name: owner.name,
        email: owner.email,
        phone: null,
        role: 'OWNER',
        assignedPropertyIds: [property.id],
        organizationPropertyIds: [property.id],
      };
      next();
    });
    appOrder2.use(
      '/api/files',
      createFilesRouter({
        database: db,
        storage: () => localTestStorage,
        authMiddleware: (_req, _res, next) => next(),
        subscriptionMiddleware: (_req, _res, next) => next(),
        recordAuditTx: async (tx, params) => {
          signalDeleteLocked();
          await new Promise<void>((r) => {
            releaseDeleteCommit = r;
          });
          await recordAuditTx(tx, params);
        },
      })
    );
    appOrder2.patch('/api/tenants/:id', createUpdateTenantHandler({ database: dbWorkerB }));

    const srv2 = await startServer(appOrder2);
    try {
      const deletePromise = fetch(`${srv2.baseUrl}/api/files/${fileB.id}`, {
        method: 'DELETE',
      });
      await deleteLocked;

      let patchSettled = false;
      const patchPromise = fetch(`${srv2.baseUrl}/api/tenants/${tenant.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Blocked Concurrent Attach',
          idDocumentUrl: `/api/files/${fileB.id}`,
        }),
      }).then((res) => {
        patchSettled = true;
        return res;
      });

      await new Promise((r) => setTimeout(r, 150));
      assert.equal(patchSettled, false, 'PATCH /api/tenants/:id must wait on PostgreSQL FOR UPDATE lock held by DELETE tx');

      releaseDeleteCommit();
      const [deleteRes, patchRes] = await Promise.all([deletePromise, patchPromise]);
      assert.equal(deleteRes.status, 200);
      assert.equal(patchRes.status, 403);

      const [afterTenant, afterFileB] = await Promise.all([
        db.select().from(schema.tenants).where(eq(schema.tenants.id, tenant.id)).then((r) => r[0]),
        db.select().from(schema.uploadedFiles).where(eq(schema.uploadedFiles.id, fileB.id)).then((r) => r[0]),
      ]);
      assert.equal(afterTenant?.name, tenant.name);
      assert.equal(afterTenant?.idDocumentUrl, null);
      assert.equal(afterFileB?.status, 'DELETED');
    } finally {
      await closeServer(srv2.server);
    }
  }
);
