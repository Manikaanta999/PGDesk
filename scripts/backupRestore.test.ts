import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { encryptBinaryEnvelope } from '../src/lib/encryption.ts';
import { parseBackupArgs, runBackup } from './backup-pgdesk.mjs';
import { parseRestoreArgs, runRestore } from './restore-pgdesk.mjs';
import { resolveSafeChildPath, sanitizeText } from './backupRestoreLib.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTestKeyBase64Url(): string {
  return crypto.randomBytes(32).toString('base64url');
}

async function createSampleStorageDir(baseDir: string): Promise<{
  storageDir: string;
  encryptedRelPath: string;
  plaintextRelPath: string;
}> {
  const storageDir = path.join(baseDir, 'uploads');
  const encryptedRelPath = 'org/1/kyc_document/sample-kyc.pdf';
  const plaintextRelPath = 'org/1/property_image/sample-photo.png';

  const encAbs = path.join(storageDir, ...encryptedRelPath.split('/'));
  const plainAbs = path.join(storageDir, ...plaintextRelPath.split('/'));
  await fs.mkdir(path.dirname(encAbs), { recursive: true });
  await fs.mkdir(path.dirname(plainAbs), { recursive: true });

  const orgDek = crypto.randomBytes(32);
  const pgdencBytes = encryptBinaryEnvelope(
    Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n', 'ascii'),
    orgDek,
    {
      organizationId: 1,
      storageKey: encryptedRelPath,
      category: 'KYC_DOCUMENT',
      keyVersion: 2,
    },
  );
  await fs.writeFile(encAbs, pgdencBytes);
  await fs.writeFile(plainAbs, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  return { storageDir, encryptedRelPath, plaintextRelPath };
}

test('backup-pgdesk creates deterministic manifest, inventories PGDENC blobs, and never leaks URLs or keys', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pgdesk-backup-restore-'));
  try {
    const { storageDir, encryptedRelPath } = await createSampleStorageDir(tempRoot);
    const outDir = path.join(tempRoot, 'backup-out');
    const secretKek = makeTestKeyBase64Url();
    const secretDbPass = 'UltraSecretDbPass_9988';
    const fakeDbUrl = `postgresql://backup_user:${secretDbPass}@db.internal.local:5432/pgdesk_staging?sslmode=verify-full`;
    const logs: string[] = [];

    const result = await runBackup({
      outDir,
      storageDir,
      storageProvider: 'local',
      dbUrlEnv: 'BACKUP_TEST_DB_URL',
      label: 'nightly',
      projectRoot,
      env: {
        BACKUP_TEST_DB_URL: fakeDbUrl,
        PGDESK_ENCRYPTION_KEYS: JSON.stringify({ k1: secretKek }),
        PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION: 'k1',
      },
      now: () => new Date('2026-12-07T14:00:00.000Z'),
      execPgDump: async ({ dumpPath }) => {
        await fs.mkdir(path.dirname(dumpPath), { recursive: true });
        await fs.writeFile(dumpPath, Buffer.from('PGDMP-OFFLINE-FAKE-CUSTOM-DUMP-V1'));
      },
      log: (line) => logs.push(line),
    });

    assert.equal(result.exitCode, 0);
    assert.ok(result.manifestPath);
    const rawManifest = await fs.readFile(result.manifestPath, 'utf8');
    assert.ok(!rawManifest.includes(secretKek));
    assert.ok(!rawManifest.includes(secretDbPass));
    assert.ok(!rawManifest.includes('backup_user'));
    assert.ok(!rawManifest.includes('postgresql://'));
    assert.ok(!logs.join('\n').includes(secretKek));
    assert.ok(!logs.join('\n').includes(secretDbPass));

    const manifest = result.manifest;
    assert.equal(manifest.manifestVersion, 1);
    assert.equal(manifest.backupId, 'pgdesk-2026-12-07T14-00-00-000Z-nightly');
    assert.equal(manifest.schemaBaseline.latestMigrationTag, '0033_admin_curated_directory_and_account_deletion');
    assert.equal(manifest.schemaBaseline.migrationCount, 34);
    assert.equal(manifest.database.included, true);
    assert.equal(manifest.database.sourceEnvVar, 'BACKUP_TEST_DB_URL');
    assert.deepEqual(manifest.database.target, {
      host: 'db.internal.local',
      port: 5432,
      database: 'pgdesk_staging',
    });
    assert.equal(manifest.storage.blobCount, 2);
    assert.equal(manifest.storage.encryptedBlobCount, 1);
    assert.deepEqual(manifest.storage.pgdencKeyVersions, [2]);
    const encEntry = manifest.storage.blobs.find((b) => b.relativePath === encryptedRelPath);
    assert.ok(encEntry);
    assert.equal(encEntry.isPgdenc, true);
    assert.equal(encEntry.envelopeVersion, 1);
    assert.equal(encEntry.orgKeyVersion, 2);
    assert.equal(manifest.encryption.activeKeyVersion, 'k1');
    assert.deepEqual(manifest.encryption.keyVersions, ['k1']);
    assert.deepEqual(manifest.encryption.requiredKekVersions, ['k1']);
    assert.equal(manifest.recoveryMetadata.requiresKeyEscrow, true);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test('backup-pgdesk --dry-run writes no artifacts and sanitizes pg_dump errors', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pgdesk-backup-dryrun-'));
  try {
    const { storageDir } = await createSampleStorageDir(tempRoot);
    const outDir = path.join(tempRoot, 'should-not-exist');
    const secretDbUrl = 'postgres://admin:SuperSecretPw123@pg.internal:5432/pgdesk';

    const dryRes = await runBackup({
      outDir,
      storageDir,
      dryRun: true,
      dbUrlEnv: 'DRY_DB_URL',
      projectRoot,
      env: { DRY_DB_URL: secretDbUrl },
      execPgDump: async () => {
        throw new Error('execPgDump must not run in --dry-run');
      },
      log: () => {},
    });

    assert.equal(dryRes.exitCode, 0);
    assert.equal(dryRes.manifestPath, null);
    assert.equal(dryRes.manifest.dryRun, true);
    assert.equal(dryRes.manifest.storage.blobCount, 2);
    await assert.rejects(() => fs.access(outDir));

    // Verify sanitizeText strips credentialed DB URLs from error strings
    const scrubbed = sanitizeText(`pg_dump failed connecting to ${secretDbUrl}`, [secretDbUrl]);
    assert.ok(!scrubbed.includes('SuperSecretPw123'));
    assert.ok(!scrubbed.includes('admin'));
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test('restore-pgdesk --verify-only validates checksums and detects tampered dump or storage blobs', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pgdesk-restore-verify-'));
  try {
    const { storageDir, encryptedRelPath } = await createSampleStorageDir(tempRoot);
    const backupDir = path.join(tempRoot, 'bundle');
    const kek = makeTestKeyBase64Url();

    await runBackup({
      outDir: backupDir,
      storageDir,
      dbUrlEnv: 'SRC_DB_URL',
      projectRoot,
      env: {
        SRC_DB_URL: 'postgresql://user:pw@127.0.0.1:5432/pgdesk_src',
        PGDESK_ENCRYPTION_KEYS: JSON.stringify({ k1: kek }),
        PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION: 'k1',
      },
      execPgDump: async ({ dumpPath }) => {
        await fs.mkdir(path.dirname(dumpPath), { recursive: true });
        await fs.writeFile(dumpPath, Buffer.from('CUSTOM-DUMP-BYTES-12345'));
      },
      log: () => {},
    });

    // Clean verify-only passes without needing key in env by default
    const cleanVerify = await runRestore({
      backupDir,
      verifyOnly: true,
      log: () => {},
    });
    assert.equal(cleanVerify.verified, true);
    assert.equal(cleanVerify.databaseVerified, true);
    assert.equal(cleanVerify.verifiedBlobCount, 2);
    assert.equal(cleanVerify.keyCheck.status, 'skipped_verify_only');

    // --verify-only --check-keys fails closed if key version is missing without leaking secret
    await assert.rejects(
      () =>
        runRestore({
          backupDir,
          verifyOnly: true,
          checkKeys: true,
          env: { PGDESK_ENCRYPTION_KEYS: JSON.stringify({ k2: makeTestKeyBase64Url() }) },
          log: () => {},
        }),
      /missing required key version\(s\): k1/,
    );

    // Tamper storage blob (same length, flipped byte) -> SHA-256 mismatch detected
    const backedUpEncBlob = path.join(backupDir, 'storage', ...encryptedRelPath.split('/'));
    const originalBlob = await fs.readFile(backedUpEncBlob);
    const tamperedBlob = Buffer.from(originalBlob);
    tamperedBlob[tamperedBlob.length - 1] ^= 0xff;
    await fs.writeFile(backedUpEncBlob, tamperedBlob);

    await assert.rejects(
      () => runRestore({ backupDir, verifyOnly: true, log: () => {} }),
      /SHA-256 checksum mismatch/,
    );

    // Restore blob and tamper DB dump -> SHA-256 mismatch detected
    await fs.writeFile(backedUpEncBlob, originalBlob);
    const dumpPath = path.join(backupDir, 'db', 'pgdesk.dump');
    await fs.writeFile(dumpPath, Buffer.from('TAMPERED-DUMP-BYTES-123'));
    await assert.rejects(
      () => runRestore({ backupDir, verifyOnly: true, log: () => {} }),
      /Database dump SHA-256 checksum mismatch/,
    );
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test('restore-pgdesk enforces Neon/production target refusal, key-version checks, and supports dry-run and offline restore', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pgdesk-restore-guards-'));
  try {
    const { storageDir, encryptedRelPath } = await createSampleStorageDir(tempRoot);
    const backupDir = path.join(tempRoot, 'bundle');
    const restoredStorageDir = path.join(tempRoot, 'restored-uploads');
    const kek = makeTestKeyBase64Url();

    await runBackup({
      outDir: backupDir,
      storageDir,
      dbUrlEnv: 'SRC_DB',
      projectRoot,
      env: {
        SRC_DB: 'postgresql://u:p@127.0.0.1:5432/pgdesk_src',
        PGDESK_ENCRYPTION_KEYS: JSON.stringify({ k1: kek }),
        PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION: 'k1',
      },
      execPgDump: async ({ dumpPath }) => {
        await fs.mkdir(path.dirname(dumpPath), { recursive: true });
        await fs.writeFile(dumpPath, Buffer.from('PGDMP-RESTORE-TEST'));
      },
      log: () => {},
    });

    const neonUrl = 'postgresql://neondb_owner:secretNeonPass@ep-quiet-hall-123.us-east-2.aws.neon.tech/neondb?sslmode=require';
    const validKeyEnv = {
      TARGET_DB: neonUrl,
      PGDESK_ENCRYPTION_KEYS: JSON.stringify({ k1: kek }),
      PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION: 'k1',
    };

    // Refuses Neon target without explicit confirmation flags and never leaks password
    await assert.rejects(
      async () => {
        try {
          await runRestore({
            backupDir,
            targetDbEnv: 'TARGET_DB',
            env: validKeyEnv,
            execPgRestore: async () => {
              throw new Error('execPgRestore must not run when refused');
            },
            log: () => {},
          });
        } catch (err) {
          assert.ok(!(err instanceof Error && err.message.includes('secretNeonPass')));
          throw err;
        }
      },
      /Refusing destructive restore into protected target/,
    );

    // Refuses mismatched --confirm-target-db even with --i-understand-destructive-restore
    await assert.rejects(
      () =>
        runRestore({
          backupDir,
          targetDbEnv: 'TARGET_DB',
          confirmTargetDb: 'wrong_db',
          iUnderstandDestructiveRestore: true,
          env: { ...validKeyEnv, NODE_ENV: 'production' },
          execPgRestore: async () => {
            throw new Error('must not run');
          },
          log: () => {},
        }),
      /Refusing destructive restore/,
    );

    // Refuses when encrypted PGDENC files exist and PGDESK_ENCRYPTION_KEYS lacks k1 (and never prints kek)
    await assert.rejects(
      async () => {
        try {
          await runRestore({
            backupDir,
            targetDbEnv: 'TARGET_DB',
            confirmTargetDb: 'neondb',
            iUnderstandDestructiveRestore: true,
            dryRun: true,
            env: { TARGET_DB: neonUrl },
            log: () => {},
          });
        } catch (err) {
          assert.ok(!(err instanceof Error && err.message.includes(kek)));
          throw err;
        }
      },
      /PGDESK_ENCRYPTION_KEYS is required/,
    );

    // Dry-run succeeds when confirmations + key version match, without calling execPgRestore
    let restoreInvoked = false;
    const dryReport = await runRestore({
      backupDir,
      targetDbEnv: 'TARGET_DB',
      confirmTargetDb: 'neondb',
      iUnderstandDestructiveRestore: true,
      dryRun: true,
      env: validKeyEnv,
      execPgRestore: async () => {
        restoreInvoked = true;
      },
      log: () => {},
    });
    assert.equal(restoreInvoked, false);
    assert.equal(dryReport.mode, 'dry-run');
    assert.equal(dryReport.wouldRestoreDatabase, true);
    assert.equal(dryReport.wouldRestoreStorageBlobs, 2);
    assert.equal(dryReport.keyCheck.status, 'verified');

    // Full offline restore with injected execPgRestore + local targetStorageDir
    const localTargetUrl = 'postgresql://restore_op:opPass@127.0.0.1:5432/pgdesk_disposable';
    const restoreCalls: string[] = [];
    const restoreReport = await runRestore({
      backupDir,
      targetDbEnv: 'TARGET_DB',
      confirmTargetDb: 'pgdesk_disposable',
      iUnderstandDestructiveRestore: true,
      targetStorageDir: restoredStorageDir,
      env: {
        TARGET_DB: localTargetUrl,
        PGDESK_ENCRYPTION_KEYS: JSON.stringify({ k1: kek }),
        PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION: 'k1',
      },
      execPgRestore: async ({ dumpPath }) => {
        restoreCalls.push(dumpPath);
      },
      log: () => {},
    });
    assert.equal(restoreReport.mode, 'restore');
    assert.equal(restoreReport.databaseRestored, true);
    assert.equal(restoreReport.restoredBlobCount, 2);
    assert.equal(restoreCalls.length, 1);
    const restoredEncBytes = await fs.readFile(
      path.join(restoredStorageDir, ...encryptedRelPath.split('/')),
    );
    assert.equal(restoredEncBytes.subarray(0, 6).toString('ascii'), 'PGDENC');
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test('CLI arg parsers and path traversal guard reject invalid inputs cleanly', () => {
  const bArgs = parseBackupArgs([
    '--out-dir=/tmp/out',
    '--database-url-env',
    'CUSTOM_DB_URL',
    '--dry-run',
    '--skip-db',
    '--label=pre-release',
  ]);
  assert.equal(bArgs.dbUrlEnv, 'CUSTOM_DB_URL');
  assert.equal(bArgs.dryRun, true);
  assert.equal(bArgs.skipDb, true);
  assert.equal(bArgs.label, 'pre-release');

  assert.throws(() => parseBackupArgs(['--allow-db-env', 'lowercase_bad']), /uppercase/);
  assert.throws(() => parseRestoreArgs(['--backup-dir', './b', '--confirm-target-db']), /Missing value/);
  assert.throws(() => resolveSafeChildPath('/safe/root', '../escape.dump'), /Unsafe relative/);
  assert.throws(() => resolveSafeChildPath('/safe/root', 'sub\\win.dump'), /Unsafe relative/);
});
