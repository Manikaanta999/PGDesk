import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  assertValidEnvVarName,
  inspectPgdencFileHeader,
  MANIFEST_VERSION,
  parseCliArgs,
  parseSanitizedDatabaseTarget,
  resolveSafeChildPath,
  sanitizeText,
  sha256File,
  verifyRequiredEncryptionKeyVersions,
} from './backupRestoreLib.mjs';

const execFileAsync = promisify(execFile);

const RESTORE_VALUE_FLAGS = new Set([
  'backup-dir',
  'manifest',
  'target-db-env',
  'allow-db-env',
  'target-storage-dir',
  'confirm-target-db',
]);

const RESTORE_BOOLEAN_FLAGS = new Set([
  'verify-only',
  'check-keys',
  'dry-run',
  'skip-db',
  'skip-storage',
  'i-understand-destructive-restore',
  'json',
  'help',
]);

export function parseRestoreArgs(argv) {
  const args = parseCliArgs(argv, {
    valueFlags: RESTORE_VALUE_FLAGS,
    booleanFlags: RESTORE_BOOLEAN_FLAGS,
  });

  if (args['target-db-env'] && args['allow-db-env'] && args['target-db-env'] !== args['allow-db-env']) {
    throw new Error('Specify either --target-db-env or --allow-db-env, not two different values.');
  }

  const targetDbEnv = args['target-db-env'] ?? args['allow-db-env'];
  if (targetDbEnv !== undefined) {
    assertValidEnvVarName(targetDbEnv, args['target-db-env'] ? '--target-db-env' : '--allow-db-env');
  }

  if (!args['backup-dir'] && !args.manifest && !args.help) {
    throw new Error('Either --backup-dir <dir> or --manifest <manifest.json> is required.');
  }

  return {
    backupDir: args['backup-dir'],
    manifestPath: args.manifest,
    targetDbEnv,
    targetStorageDir: args['target-storage-dir'],
    confirmTargetDb: args['confirm-target-db'],
    iUnderstandDestructiveRestore: Boolean(args['i-understand-destructive-restore']),
    verifyOnly: Boolean(args['verify-only']),
    checkKeys: Boolean(args['check-keys']),
    dryRun: Boolean(args['dry-run']),
    skipDb: Boolean(args['skip-db']),
    skipStorage: Boolean(args['skip-storage']),
    json: Boolean(args.json),
    help: Boolean(args.help),
  };
}

export async function defaultExecPgRestore({ dbUrl, dumpPath, env }) {
  try {
    await execFileAsync(
      'pg_restore',
      ['--exit-on-error', '--no-owner', '--no-acl', '--dbname', dbUrl, dumpPath],
      {
        env,
        shell: false,
        windowsHide: true,
        maxBuffer: 10 * 1024 * 1024,
      },
    );
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'pg_restore failed';
    throw new Error(`pg_restore execution failed: ${sanitizeText(rawMsg, [dbUrl])}`);
  }
}

function validateManifestShape(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('Backup manifest is not a JSON object.');
  }
  if (manifest.manifestVersion !== MANIFEST_VERSION) {
    throw new Error(`Unsupported manifestVersion: ${String(manifest.manifestVersion)}`);
  }
  if (!manifest.database || typeof manifest.database !== 'object') {
    throw new Error('Backup manifest is missing database section.');
  }
  if (!manifest.storage || typeof manifest.storage !== 'object' || !Array.isArray(manifest.storage.blobs)) {
    throw new Error('Backup manifest is missing storage blob inventory.');
  }
  if (!manifest.schemaBaseline || typeof manifest.schemaBaseline.latestMigrationTag !== 'string') {
    throw new Error('Backup manifest is missing schemaBaseline metadata.');
  }
}

export async function verifyBackupManifestBundle({ backupDir, manifestPath }) {
  const resolvedManifestPath = manifestPath
    ? path.resolve(manifestPath)
    : path.resolve(backupDir, 'manifest.json');
  const resolvedBackupDir = backupDir
    ? path.resolve(backupDir)
    : path.dirname(resolvedManifestPath);

  const rawManifest = await fs.readFile(resolvedManifestPath, 'utf8');
  let manifest;
  try {
    manifest = JSON.parse(rawManifest);
  } catch {
    throw new Error('Backup manifest.json is malformed JSON.');
  }
  validateManifestShape(manifest);

  if (manifest.dryRun === true) {
    throw new Error('Cannot verify or restore from a dry-run manifest without backup artifacts.');
  }

  let verifiedDumpPath = null;
  if (manifest.database.included) {
    if (!manifest.database.dumpFile || !manifest.database.sha256 || typeof manifest.database.sizeBytes !== 'number') {
      throw new Error('Backup manifest database entry is missing dumpFile, sizeBytes, or sha256.');
    }
    verifiedDumpPath = resolveSafeChildPath(resolvedBackupDir, manifest.database.dumpFile);
    const dumpStat = await fs.stat(verifiedDumpPath);
    if (dumpStat.size !== manifest.database.sizeBytes) {
      throw new Error(
        `Database dump size mismatch for ${manifest.database.dumpFile}: expected ${manifest.database.sizeBytes}, got ${dumpStat.size}.`,
      );
    }
    const actualDumpSha = await sha256File(verifiedDumpPath);
    if (actualDumpSha !== manifest.database.sha256) {
      throw new Error(`Database dump SHA-256 checksum mismatch for ${manifest.database.dumpFile}.`);
    }
  }

  const verifiedBlobs = [];
  if (manifest.storage.included) {
    const storageRoot = path.join(resolvedBackupDir, 'storage');
    for (const blob of manifest.storage.blobs) {
      if (!blob || typeof blob.relativePath !== 'string' || typeof blob.sha256 !== 'string' || typeof blob.sizeBytes !== 'number') {
        throw new Error('Backup manifest contains a malformed storage blob entry.');
      }
      const absBlobPath = resolveSafeChildPath(storageRoot, blob.relativePath);
      const blobStat = await fs.stat(absBlobPath);
      if (blobStat.size !== blob.sizeBytes) {
        throw new Error(
          `Storage blob size mismatch for ${blob.relativePath}: expected ${blob.sizeBytes}, got ${blobStat.size}.`,
        );
      }
      const actualSha = await sha256File(absBlobPath);
      if (actualSha !== blob.sha256) {
        throw new Error(`Storage blob SHA-256 checksum mismatch for ${blob.relativePath}.`);
      }
      if (blob.isPgdenc) {
        const hdr = await inspectPgdencFileHeader(absBlobPath);
        if (!hdr.isPgdenc) {
          throw new Error(`Encrypted PGDENC header missing in storage blob ${blob.relativePath}.`);
        }
      }
      verifiedBlobs.push({
        relativePath: blob.relativePath,
        absBlobPath,
        sha256: actualSha,
        sizeBytes: blobStat.size,
      });
    }
  }

  return {
    backupDir: resolvedBackupDir,
    manifestPath: resolvedManifestPath,
    manifest,
    verifiedDumpPath,
    verifiedBlobs,
  };
}

function getRequiredKeyVersionsFromManifest(manifest) {
  const fromRequired = Array.isArray(manifest.encryption?.requiredKekVersions)
    ? manifest.encryption.requiredKekVersions
    : [];
  const fromKeys = Array.isArray(manifest.encryption?.keyVersions)
    ? manifest.encryption.keyVersions
    : [];
  const active = manifest.encryption?.activeKeyVersion ? [manifest.encryption.activeKeyVersion] : [];
  return Array.from(new Set([...fromRequired, ...fromKeys, ...active].filter(Boolean))).sort();
}

function assertSafeRestoreTarget({ dbUrl, env, confirmTargetDb, iUnderstandDestructiveRestore }) {
  const target = parseSanitizedDatabaseTarget(dbUrl);
  const isProdEnv = env.NODE_ENV?.trim().toLowerCase() === 'production';

  if (target.isNeon || target.isProductionLike || isProdEnv) {
    if (!iUnderstandDestructiveRestore || !confirmTargetDb || confirmTargetDb !== target.database) {
      throw new Error(
        `Refusing destructive restore into protected target (${target.host}:${target.port}/${target.database}). Pass both --confirm-target-db ${target.database} and --i-understand-destructive-restore to proceed.`,
      );
    }
    return target;
  }

  if (!iUnderstandDestructiveRestore || !confirmTargetDb || confirmTargetDb !== target.database) {
    throw new Error(
      `Refusing destructive restore into ${target.database} without explicit confirmation. Pass --confirm-target-db ${target.database} and --i-understand-destructive-restore.`,
    );
  }

  return target;
}

/**
 * @param {{
 *   backupDir?: string;
 *   manifestPath?: string;
 *   targetDbEnv?: string;
 *   targetStorageDir?: string;
 *   confirmTargetDb?: string;
 *   iUnderstandDestructiveRestore?: boolean;
 *   verifyOnly?: boolean;
 *   checkKeys?: boolean;
 *   dryRun?: boolean;
 *   skipDb?: boolean;
 *   skipStorage?: boolean;
 *   env?: Record<string, string | undefined>;
 *   execPgRestore?: (params: { dbUrl: string; dumpPath: string; env: Record<string, string | undefined> }) => Promise<void>;
 *   log?: (line: string) => void;
 * }} [options]
 * @returns {Promise<{
 *   exitCode: number;
 *   mode: 'verify-only' | 'dry-run' | 'restore';
 *   verified: boolean;
 *   backupId: string;
 *   schemaBaseline: { latestMigrationTag: string; migrationCount: number };
 *   databaseVerified?: boolean;
 *   verifiedBlobCount?: number;
 *   databaseRestored?: boolean;
 *   wouldRestoreDatabase?: boolean;
 *   targetDatabase?: { host: string; port: number; database: string } | null;
 *   wouldRestoreStorageBlobs?: number;
 *   restoredBlobCount?: number;
 *   keyCheck: { status: string; checkedVersions: string[]; activeKeyVersion?: string | null };
 * }>}
 */
export async function runRestore({
  backupDir,
  manifestPath,
  targetDbEnv,
  targetStorageDir,
  confirmTargetDb,
  iUnderstandDestructiveRestore = false,
  verifyOnly = false,
  checkKeys = false,
  dryRun = false,
  skipDb = false,
  skipStorage = false,
  env = process.env,
  execPgRestore = defaultExecPgRestore,
  log = console.log,
} = {}) {
  const bundle = await verifyBackupManifestBundle({ backupDir, manifestPath });
  const { manifest } = bundle;

  const hasEncryptedBlobs = Number(manifest.storage?.encryptedBlobCount ?? 0) > 0;
  const requiredKeyVersions = getRequiredKeyVersionsFromManifest(manifest);
  let keyCheckResult = { status: 'not_required', checkedVersions: [] };

  if (hasEncryptedBlobs && (!verifyOnly || checkKeys)) {
    const verification = verifyRequiredEncryptionKeyVersions(requiredKeyVersions, env);
    keyCheckResult = {
      status: 'verified',
      checkedVersions: verification.checkedVersions,
      activeKeyVersion: verification.activeKeyVersion,
    };
  } else if (hasEncryptedBlobs && verifyOnly) {
    keyCheckResult = {
      status: 'skipped_verify_only',
      checkedVersions: requiredKeyVersions,
    };
  }

  if (verifyOnly) {
    const report = {
      exitCode: 0,
      mode: 'verify-only',
      verified: true,
      backupId: manifest.backupId,
      schemaBaseline: manifest.schemaBaseline,
      databaseVerified: Boolean(manifest.database.included),
      verifiedBlobCount: bundle.verifiedBlobs.length,
      keyCheck: keyCheckResult,
    };
    log(
      `VERIFIED backup ${manifest.backupId}: schema=${manifest.schemaBaseline.latestMigrationTag}, dbVerified=${report.databaseVerified}, blobs=${report.verifiedBlobCount}, keyCheck=${keyCheckResult.status}`,
    );
    return report;
  }

  let sanitizedTarget = null;
  let resolvedDbUrl = null;
  if (!skipDb && manifest.database.included) {
    if (!targetDbEnv) {
      throw new Error(
        'Database restore requires --target-db-env <ENV_VAR_NAME> (or --allow-db-env <ENV_VAR_NAME>), or pass --skip-db.',
      );
    }
    assertValidEnvVarName(targetDbEnv, '--target-db-env');
    resolvedDbUrl = env[targetDbEnv]?.trim();
    if (!resolvedDbUrl) {
      throw new Error(`Environment variable ${targetDbEnv} is unset or empty.`);
    }
    sanitizedTarget = assertSafeRestoreTarget({
      dbUrl: resolvedDbUrl,
      env,
      confirmTargetDb,
      iUnderstandDestructiveRestore,
    });
  }

  if (dryRun) {
    const report = {
      exitCode: 0,
      mode: 'dry-run',
      verified: true,
      backupId: manifest.backupId,
      schemaBaseline: manifest.schemaBaseline,
      databaseRestored: false,
      wouldRestoreDatabase: Boolean(!skipDb && manifest.database.included),
      targetDatabase: sanitizedTarget
        ? {
            host: sanitizedTarget.host,
            port: sanitizedTarget.port,
            database: sanitizedTarget.database,
          }
        : null,
      wouldRestoreStorageBlobs: !skipStorage && manifest.storage.included ? bundle.verifiedBlobs.length : 0,
      keyCheck: keyCheckResult,
    };
    log(
      sanitizeText(
        `DRY-RUN restore verified for ${manifest.backupId} (wouldRestoreDb=${report.wouldRestoreDatabase}, wouldRestoreBlobs=${report.wouldRestoreStorageBlobs}, keyCheck=${keyCheckResult.status})`,
        resolvedDbUrl ? [resolvedDbUrl] : [],
      ),
    );
    return report;
  }

  let databaseRestored = false;
  if (!skipDb && manifest.database.included) {
    await execPgRestore({
      dbUrl: resolvedDbUrl,
      dumpPath: bundle.verifiedDumpPath,
      env,
    });
    databaseRestored = true;
  }

  let restoredBlobCount = 0;
  if (!skipStorage && manifest.storage.included && bundle.verifiedBlobs.length > 0) {
    if (!targetStorageDir) {
      throw new Error(
        'Storage blobs are present in backup; pass --target-storage-dir <dir> or --skip-storage.',
      );
    }
    const resolvedTargetStorageDir = path.resolve(targetStorageDir);
    await fs.mkdir(resolvedTargetStorageDir, { recursive: true });
    for (const blob of bundle.verifiedBlobs) {
      const destPath = resolveSafeChildPath(resolvedTargetStorageDir, blob.relativePath);
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      await fs.copyFile(blob.absBlobPath, destPath);
      const destSha = await sha256File(destPath);
      if (destSha !== blob.sha256) {
        throw new Error(`Restored storage blob checksum mismatch at ${blob.relativePath}`);
      }
      restoredBlobCount += 1;
    }
  }

  const report = {
    exitCode: 0,
    mode: 'restore',
    verified: true,
    backupId: manifest.backupId,
    schemaBaseline: manifest.schemaBaseline,
    databaseRestored,
    targetDatabase: sanitizedTarget
      ? {
          host: sanitizedTarget.host,
          port: sanitizedTarget.port,
          database: sanitizedTarget.database,
        }
      : null,
    restoredBlobCount,
    keyCheck: keyCheckResult,
  };
  log(
    sanitizeText(
      `RESTORED backup ${manifest.backupId}: databaseRestored=${databaseRestored}, restoredBlobs=${restoredBlobCount}, keyCheck=${keyCheckResult.status}`,
      resolvedDbUrl ? [resolvedDbUrl] : [],
    ),
  );
  return report;
}

function printUsage() {
  console.log(
    [
      'Usage: node scripts/restore-pgdesk.mjs [options]',
      '  --backup-dir <dir>                     Backup bundle directory containing manifest.json',
      '  --manifest <path>                      Explicit path to manifest.json',
      '  --verify-only                          Verify manifest & SHA-256 checksums without restoring',
      '  --check-keys                           Also verify PGDESK_ENCRYPTION_KEYS versions in --verify-only mode',
      '  --dry-run                              Run all integrity, key, and target-DB safety checks without restoring',
      '  --target-db-env <VAR>                  Env var holding target PostgreSQL URL (never reads .env*)',
      '  --confirm-target-db <dbName>           Required exact target DB name confirmation',
      '  --i-understand-destructive-restore     Explicit confirmation required for destructive restore',
      '  --target-storage-dir <dir>             Destination directory for restored storage blobs',
      '  --skip-db                              Skip PostgreSQL restore',
      '  --skip-storage                         Skip storage blob restore',
      '  --json                                 Print JSON report to stdout',
    ].join('\n'),
  );
}

const isDirectExecution =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  try {
    const parsed = parseRestoreArgs(process.argv.slice(2));
    if (parsed.help) {
      printUsage();
      process.exitCode = 0;
    } else {
      const result = await runRestore({
        ...parsed,
        log: parsed.json ? () => {} : console.log,
      });
      if (parsed.json) {
        console.log(JSON.stringify(result, null, 2));
      }
      process.exitCode = result.exitCode;
    }
  } catch (err) {
    console.error(`RESTORE ERROR: ${sanitizeText(err instanceof Error ? err.message : String(err))}`);
    process.exitCode = 1;
  }
}
