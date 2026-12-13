import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  assertValidEnvVarName,
  collectStorageInventory,
  inspectEncryptionKeyringMetadata,
  MANIFEST_VERSION,
  parseCliArgs,
  parseSanitizedDatabaseTarget,
  readSchemaBaseline,
  resolveSafeChildPath,
  SAFE_LABEL_REGEX,
  sanitizeText,
  sha256File,
} from './backupRestoreLib.mjs';

const execFileAsync = promisify(execFile);

const BACKUP_VALUE_FLAGS = new Set([
  'out-dir',
  'storage-dir',
  'storage-provider',
  'allow-db-env',
  'database-url-env',
  'label',
  'rpo-hours',
  'rto-hours',
]);

const BACKUP_BOOLEAN_FLAGS = new Set(['dry-run', 'skip-db', 'json', 'help']);

export function parseBackupArgs(argv) {
  const args = parseCliArgs(argv, {
    valueFlags: BACKUP_VALUE_FLAGS,
    booleanFlags: BACKUP_BOOLEAN_FLAGS,
  });

  if (args['allow-db-env'] && args['database-url-env'] && args['allow-db-env'] !== args['database-url-env']) {
    throw new Error('Specify either --allow-db-env or --database-url-env, not two different values.');
  }

  const dbUrlEnv = args['allow-db-env'] ?? args['database-url-env'];
  if (dbUrlEnv !== undefined) {
    assertValidEnvVarName(dbUrlEnv, args['allow-db-env'] ? '--allow-db-env' : '--database-url-env');
  }

  const label = args.label ?? 'manual';
  if (!SAFE_LABEL_REGEX.test(label)) {
    throw new Error('--label must match [A-Za-z0-9._-]{1,64}.');
  }

  const rpoTargetHours = args['rpo-hours'] !== undefined ? Number(args['rpo-hours']) : 24;
  const rtoTargetHours = args['rto-hours'] !== undefined ? Number(args['rto-hours']) : 4;
  if (!Number.isFinite(rpoTargetHours) || rpoTargetHours <= 0 || !Number.isFinite(rtoTargetHours) || rtoTargetHours <= 0) {
    throw new Error('--rpo-hours and --rto-hours must be positive numbers.');
  }

  return {
    outDir: args['out-dir'],
    storageDir: args['storage-dir'],
    storageProvider: args['storage-provider'],
    dryRun: Boolean(args['dry-run']),
    skipDb: Boolean(args['skip-db']),
    dbUrlEnv,
    label,
    rpoTargetHours,
    rtoTargetHours,
    json: Boolean(args.json),
    help: Boolean(args.help),
  };
}

export async function defaultExecPgDump({ dbUrl, dumpPath, env }) {
  await fs.mkdir(path.dirname(dumpPath), { recursive: true });
  try {
    await execFileAsync(
      'pg_dump',
      ['--format=custom', '--no-owner', '--no-acl', '--file', dumpPath, dbUrl],
      {
        env,
        shell: false,
        windowsHide: true,
        maxBuffer: 10 * 1024 * 1024,
      },
    );
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'pg_dump failed';
    throw new Error(`pg_dump execution failed: ${sanitizeText(rawMsg, [dbUrl])}`);
  }
}

function buildBackupId(nowDate, label) {
  const stamp = nowDate.toISOString().replace(/[:.]/g, '-');
  return `pgdesk-${stamp}-${label}`;
}

/**
 * @param {{
 *   outDir?: string;
 *   storageDir?: string;
 *   storageProvider?: string;
 *   dryRun?: boolean;
 *   skipDb?: boolean;
 *   dbUrlEnv?: string;
 *   label?: string;
 *   rpoTargetHours?: number;
 *   rtoTargetHours?: number;
 *   projectRoot?: string;
 *   env?: Record<string, string | undefined>;
 *   now?: () => Date;
 *   execPgDump?: (params: { dbUrl: string; dumpPath: string; env: Record<string, string | undefined> }) => Promise<void>;
 *   log?: (line: string) => void;
 * }} [options]
 */
export async function runBackup({
  outDir,
  storageDir,
  storageProvider,
  dryRun = false,
  skipDb = false,
  dbUrlEnv,
  label = 'manual',
  rpoTargetHours = 24,
  rtoTargetHours = 4,
  projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  env = process.env,
  now = () => new Date(),
  execPgDump = defaultExecPgDump,
  log = console.log,
} = {}) {
  if (!SAFE_LABEL_REGEX.test(label)) {
    throw new Error('label must match [A-Za-z0-9._-]{1,64}.');
  }

  const nowDate = now();
  const backupId = buildBackupId(nowDate, label);
  const resolvedOutDir = path.resolve(outDir || path.join(projectRoot, 'backups', backupId));
  const effectiveStorageProvider = String(
    storageProvider || env.STORAGE_PROVIDER || env.STORAGE_DRIVER || 'local_db',
  )
    .trim()
    .toLowerCase();

  let sanitizedDbTarget = null;
  let resolvedDbUrl = null;
  if (!skipDb) {
    if (dbUrlEnv !== undefined) {
      assertValidEnvVarName(dbUrlEnv, '--allow-db-env');
      const rawUrl = env[dbUrlEnv]?.trim();
      if (!rawUrl) {
        if (!dryRun) {
          throw new Error(`Environment variable ${dbUrlEnv} is unset or empty.`);
        }
      } else {
        resolvedDbUrl = rawUrl;
        sanitizedDbTarget = parseSanitizedDatabaseTarget(rawUrl);
      }
    } else if (!dryRun) {
      throw new Error(
        'Database backup requires --allow-db-env <ENV_VAR_NAME> (or --database-url-env <ENV_VAR_NAME>), or pass --skip-db / --dry-run.',
      );
    }
  }

  const schemaBaseline = await readSchemaBaseline(projectRoot);
  const keyringMeta = inspectEncryptionKeyringMetadata(env);

  /** @type {Awaited<ReturnType<typeof collectStorageInventory>>} */
  let storageInventory = {
    blobs: [],
    blobCount: 0,
    totalBytes: 0,
    encryptedBlobCount: 0,
    pgdencKeyVersions: [],
  };
  const storageIncluded = Boolean(storageDir);
  const resolvedStorageDir = storageDir ? path.resolve(storageDir) : null;
  if (resolvedStorageDir) {
    storageInventory = await collectStorageInventory(resolvedStorageDir);
  }

  const dbRelativePath = 'db/pgdesk.dump';
  let databaseSection;

  if (skipDb) {
    databaseSection = {
      included: false,
      skipped: true,
      reason: '--skip-db',
      format: null,
      dumpFile: null,
      sizeBytes: null,
      sha256: null,
      sourceEnvVar: dbUrlEnv ?? null,
      target: null,
    };
  } else if (dryRun) {
    databaseSection = {
      included: true,
      skipped: false,
      dryRunPlanned: true,
      format: 'pg_dump_custom',
      dumpFile: dbRelativePath,
      sizeBytes: null,
      sha256: null,
      sourceEnvVar: dbUrlEnv ?? null,
      target: sanitizedDbTarget
        ? {
            host: sanitizedDbTarget.host,
            port: sanitizedDbTarget.port,
            database: sanitizedDbTarget.database,
          }
        : null,
    };
  } else {
    const dumpAbsPath = resolveSafeChildPath(resolvedOutDir, dbRelativePath);
    await execPgDump({
      dbUrl: resolvedDbUrl,
      dumpPath: dumpAbsPath,
      env,
    });
    const dumpStat = await fs.stat(dumpAbsPath);
    const dumpSha256 = await sha256File(dumpAbsPath);
    databaseSection = {
      included: true,
      skipped: false,
      format: 'pg_dump_custom',
      dumpFile: dbRelativePath,
      sizeBytes: dumpStat.size,
      sha256: dumpSha256,
      sourceEnvVar: dbUrlEnv ?? null,
      target: sanitizedDbTarget
        ? {
            host: sanitizedDbTarget.host,
            port: sanitizedDbTarget.port,
            database: sanitizedDbTarget.database,
          }
        : null,
    };
  }

  if (!dryRun && resolvedStorageDir) {
    const destStorageRoot = path.join(resolvedOutDir, 'storage');
    await fs.mkdir(destStorageRoot, { recursive: true });
    for (const blob of storageInventory.blobs) {
      const srcPath = resolveSafeChildPath(resolvedStorageDir, blob.relativePath);
      const destPath = resolveSafeChildPath(destStorageRoot, blob.relativePath);
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      await fs.copyFile(srcPath, destPath);
      const copiedSha = await sha256File(destPath);
      if (copiedSha !== blob.sha256) {
        throw new Error(`Copied storage blob checksum mismatch for ${blob.relativePath}`);
      }
    }
  }

  const manifest = {
    manifestVersion: MANIFEST_VERSION,
    backupId,
    createdAt: nowDate.toISOString(),
    label,
    dryRun,
    schemaBaseline,
    database: databaseSection,
    storage: {
      provider: effectiveStorageProvider,
      included: storageIncluded,
      sourceDirName: resolvedStorageDir ? path.basename(resolvedStorageDir) : null,
      blobCount: storageInventory.blobCount,
      totalBytes: storageInventory.totalBytes,
      encryptedBlobCount: storageInventory.encryptedBlobCount,
      pgdencKeyVersions: storageInventory.pgdencKeyVersions,
      blobs: storageInventory.blobs,
    },
    encryption: {
      activeKeyVersion: keyringMeta.activeKeyVersion,
      keyVersions: keyringMeta.keyVersions,
      requiredKekVersions:
        storageInventory.encryptedBlobCount > 0
          ? keyringMeta.keyVersions.length > 0
            ? keyringMeta.keyVersions
            : keyringMeta.activeKeyVersion
              ? [keyringMeta.activeKeyVersion]
              : []
          : [],
    },
    recoveryMetadata: {
      rpoTargetHours,
      rtoTargetHours,
      requiresKeyEscrow:
        storageInventory.encryptedBlobCount > 0 || Boolean(keyringMeta.activeKeyVersion),
      restoreOrder: [
        'verify-manifest-checksums',
        'verify-key-escrow',
        'restore-postgres',
        'restore-storage-blobs',
        'reconcile-and-smoke-test',
      ],
    },
  };

  let manifestPath = null;
  if (!dryRun) {
    await fs.mkdir(resolvedOutDir, { recursive: true });
    manifestPath = path.join(resolvedOutDir, 'manifest.json');
    await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  }

  const summary = sanitizeText(
    dryRun
      ? `DRY-RUN backup manifest prepared for ${backupId} (schema=${schemaBaseline.latestMigrationTag}, blobs=${storageInventory.blobCount}, encrypted=${storageInventory.encryptedBlobCount})`
      : `Backup ${backupId} completed at ${resolvedOutDir} (schema=${schemaBaseline.latestMigrationTag}, dbIncluded=${databaseSection.included}, blobs=${storageInventory.blobCount}, encrypted=${storageInventory.encryptedBlobCount})`,
    resolvedDbUrl ? [resolvedDbUrl] : [],
  );
  log(summary);

  return {
    exitCode: 0,
    outDir: resolvedOutDir,
    manifestPath,
    manifest,
  };
}

function printUsage() {
  console.log(
    [
      'Usage: node scripts/backup-pgdesk.mjs [options]',
      '  --out-dir <dir>              Destination backup directory (default: ./backups/<backupId>)',
      '  --storage-dir <dir>          Local uploads/storage directory to inventory and back up',
      '  --storage-provider <name>    Storage provider label (defaults to STORAGE_PROVIDER env)',
      '  --allow-db-env <VAR>         Env var containing PostgreSQL URL (never reads .env* files)',
      '  --database-url-env <VAR>     Alias for --allow-db-env',
      '  --skip-db                    Skip pg_dump (storage/metadata backup only)',
      '  --dry-run                    Build sanitized manifest & inventory without running pg_dump or writing files',
      '  --label <name>               Safe backup label ([A-Za-z0-9._-]{1,64})',
      '  --rpo-hours <n>              RPO target hours metadata (default: 24)',
      '  --rto-hours <n>              RTO target hours metadata (default: 4)',
      '  --json                       Print JSON manifest to stdout',
    ].join('\n'),
  );
}

const isDirectExecution =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  try {
    const parsed = parseBackupArgs(process.argv.slice(2));
    if (parsed.help) {
      printUsage();
      process.exitCode = 0;
    } else {
      const result = await runBackup({
        ...parsed,
        log: parsed.json ? () => {} : console.log,
      });
      if (parsed.json) {
        console.log(JSON.stringify(result.manifest, null, 2));
      }
      process.exitCode = result.exitCode;
    }
  } catch (err) {
    console.error(`BACKUP ERROR: ${sanitizeText(err instanceof Error ? err.message : String(err))}`);
    process.exitCode = 1;
  }
}
