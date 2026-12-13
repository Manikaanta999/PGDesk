import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export const MANIFEST_VERSION = 1;
export const PGDENC_MAGIC = Buffer.from('PGDENC', 'ascii');
export const PGDENC_HEADER_BYTES = 40;
export const SAFE_LABEL_REGEX = /^[A-Za-z0-9._-]{1,64}$/;
export const SAFE_ENV_VAR_REGEX = /^[A-Z_][A-Z0-9_]*$/;
export const SAFE_KEY_VERSION_REGEX = /^[A-Za-z0-9._-]{1,32}$/;

/**
 * Scrubs database URLs, credentialed HTTP URLs, query secrets, and any caller-supplied
 * sensitive strings before emitting logs, errors, or manifest metadata.
 * @param {unknown} input
 * @param {string[]} [extraSecrets]
 * @returns {string}
 */
export function sanitizeText(input, extraSecrets = []) {
  let output = typeof input === 'string' ? input : String(input ?? '');
  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret.length >= 4 && output.includes(secret)) {
      output = output.split(secret).join('[REDACTED_SECRET]');
    }
  }
  output = output.replace(
    /(?:postgres(?:ql)?|mysql|redis|rediss|amqps?|mongodb(?:\+srv)?):\/\/[^\s"'`<>]+/gi,
    '[REDACTED_DB_URL]',
  );
  output = output.replace(
    /(https?:\/\/)([^:\s/@]+):([^@\s/]+)@/gi,
    '$1[REDACTED_CREDENTIALS]@',
  );
  output = output.replace(
    /([?&](?:token|key|api_key|apikey|secret|password|passwd|signature|sig|x-amz-signature|x-amz-credential|x-amz-security-token)=)[^&\s"'`<>]+/gi,
    '$1[REDACTED]',
  );
  return output;
}

/**
 * Validates an environment variable identifier so CLI flags only accept explicit env names.
 * @param {string | undefined} rawName
 * @param {string} flagName
 * @returns {string}
 */
export function assertValidEnvVarName(rawName, flagName) {
  const trimmed = String(rawName ?? '').trim();
  if (!trimmed || !SAFE_ENV_VAR_REGEX.test(trimmed)) {
    throw new Error(`${flagName} must be a valid uppercase environment variable name.`);
  }
  return trimmed;
}

/**
 * Parses a PostgreSQL connection string into non-secret target metadata only.
 * Never returns username, password, query params, or the raw URL.
 * @param {string} rawUrl
 */
export function parseSanitizedDatabaseTarget(rawUrl) {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) {
    throw new Error('Database URL is empty.');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Database URL is malformed.');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('Database URL must use postgres:// or postgresql://.');
  }
  const host = parsed.hostname.trim().toLowerCase();
  const port = parsed.port ? Number(parsed.port) : 5432;
  const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, '').split('/')[0] || '');
  if (!host || !database || !Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('Database URL must specify a valid host, port, and database name.');
  }
  const isNeon = host === 'neon.tech' || host.endsWith('.neon.tech');
  const isProductionLike =
    isNeon ||
    /(?:^|[._-])prod(?:uction)?(?:$|[._-])/i.test(host) ||
    /(?:^|[._-])prod(?:uction)?(?:$|[._-])/i.test(database);

  return {
    host,
    port,
    database,
    isNeon,
    isProductionLike,
  };
}

/**
 * Reads only key version identifiers from PGDESK_ENCRYPTION_KEYS / PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION.
 * Never returns or logs raw key bytes or JSON secret values.
 * @param {Record<string, string | undefined>} [env]
 */
export function inspectEncryptionKeyringMetadata(env = process.env) {
  const rawKeys = env.PGDESK_ENCRYPTION_KEYS;
  const rawActive = env.PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION?.trim() || null;

  if (!rawKeys || !rawKeys.trim()) {
    return {
      configured: false,
      activeKeyVersion: rawActive,
      keyVersions: [],
      validFormat: false,
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(rawKeys);
  } catch {
    throw new Error('PGDESK_ENCRYPTION_KEYS must be a JSON object of versioned keys.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('PGDESK_ENCRYPTION_KEYS must be a JSON object of versioned keys.');
  }

  const entries = Object.entries(parsed);
  if (entries.length === 0) {
    throw new Error('PGDESK_ENCRYPTION_KEYS must define at least one key version.');
  }

  const keyVersions = [];
  for (const [version, value] of entries) {
    if (!SAFE_KEY_VERSION_REGEX.test(version)) {
      throw new Error('PGDESK_ENCRYPTION_KEYS contains an invalid key version identifier.');
    }
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) {
      throw new Error(`Encryption key version "${version}" must be a canonical 32-byte base64url key.`);
    }
    const decoded = Buffer.from(value, 'base64url');
    if (decoded.length !== 32 || decoded.toString('base64url') !== value) {
      throw new Error(`Encryption key version "${version}" must be a canonical 32-byte base64url key.`);
    }
    keyVersions.push(version);
  }

  keyVersions.sort();
  if (rawActive && !keyVersions.includes(rawActive)) {
    throw new Error(`Active encryption key version "${rawActive}" is not present in PGDESK_ENCRYPTION_KEYS.`);
  }

  return {
    configured: true,
    activeKeyVersion: rawActive,
    keyVersions,
    validFormat: true,
  };
}

/**
 * Verifies that PGDESK_ENCRYPTION_KEYS contains every required key version ID from a manifest.
 * Never prints or exposes key material.
 * @param {string[]} requiredVersions
 * @param {Record<string, string | undefined>} [env]
 */
export function verifyRequiredEncryptionKeyVersions(requiredVersions, env = process.env) {
  const uniqueRequired = Array.from(new Set(requiredVersions.filter(Boolean))).sort();
  const meta = inspectEncryptionKeyringMetadata(env);
  if (!meta.configured) {
    throw new Error(
      `PGDESK_ENCRYPTION_KEYS is required to restore encrypted PGDENC artifacts (missing versions: ${uniqueRequired.join(', ') || 'active key'}).`,
    );
  }
  const missing = uniqueRequired.filter((v) => !meta.keyVersions.includes(v));
  if (missing.length > 0) {
    throw new Error(
      `PGDESK_ENCRYPTION_KEYS is missing required key version(s): ${missing.join(', ')}.`,
    );
  }
  return {
    verified: true,
    checkedVersions: uniqueRequired,
    configuredVersions: meta.keyVersions,
    activeKeyVersion: meta.activeKeyVersion,
  };
}

/**
 * Computes SHA-256 hex digest of a Buffer.
 * @param {Buffer} buffer
 * @returns {string}
 */
export function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Streams a file to compute its SHA-256 hex digest without loading large dumps into memory.
 * @param {string} filePath
 * @returns {Promise<string>}
 */
export function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

/**
 * Resolves a relative POSIX path safely inside a root directory, preventing path traversal.
 * @param {string} rootDir
 * @param {string} relativePosixPath
 * @returns {string}
 */
export function resolveSafeChildPath(rootDir, relativePosixPath) {
  const raw = String(relativePosixPath ?? '');
  if (!raw || raw.includes('\\') || raw.includes('\0') || path.isAbsolute(raw)) {
    throw new Error(`Unsafe relative artifact path: "${raw}"`);
  }
  const segments = raw.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new Error(`Unsafe relative artifact path: "${raw}"`);
  }
  const resolvedRoot = path.resolve(rootDir);
  const candidate = path.resolve(resolvedRoot, ...segments);
  const rel = path.relative(resolvedRoot, candidate);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`Artifact path escapes root directory: "${raw}"`);
  }
  return candidate;
}

/**
 * Reads the first 40 bytes of a file or buffer to inspect whether it is a PGDENC v1 blob.
 * @param {Buffer} headerBuf
 */
export function inspectPgdencHeader(headerBuf) {
  if (!Buffer.isBuffer(headerBuf) || headerBuf.length < PGDENC_HEADER_BYTES) {
    return {
      isPgdenc: false,
      envelopeVersion: null,
      cipherId: null,
      orgKeyVersion: null,
    };
  }
  if (!headerBuf.subarray(0, PGDENC_MAGIC.length).equals(PGDENC_MAGIC)) {
    return {
      isPgdenc: false,
      envelopeVersion: null,
      cipherId: null,
      orgKeyVersion: null,
    };
  }
  return {
    isPgdenc: true,
    envelopeVersion: headerBuf.readUInt8(6),
    cipherId: headerBuf.readUInt8(7),
    orgKeyVersion: headerBuf.readUInt32BE(8),
  };
}

/**
 * Reads up to PGDENC_HEADER_BYTES from the start of a file on disk.
 * @param {string} filePath
 */
export async function inspectPgdencFileHeader(filePath) {
  const handle = await fs.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(PGDENC_HEADER_BYTES);
    const { bytesRead } = await handle.read(buf, 0, PGDENC_HEADER_BYTES, 0);
    return inspectPgdencHeader(buf.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

/**
 * Reads Drizzle migration baseline metadata from drizzle/meta/_journal.json.
 * @param {string} projectRoot
 */
export async function readSchemaBaseline(projectRoot) {
  const journalRelPath = 'drizzle/meta/_journal.json';
  const journalAbsPath = path.resolve(projectRoot, 'drizzle', 'meta', '_journal.json');
  const rawBytes = await fs.readFile(journalAbsPath);
  const journal = JSON.parse(rawBytes.toString('utf8'));
  if (!Array.isArray(journal.entries) || journal.entries.length === 0) {
    throw new Error('drizzle/meta/_journal.json has no migration entries.');
  }
  const latest = journal.entries[journal.entries.length - 1];
  return {
    journalPath: journalRelPath,
    migrationCount: journal.entries.length,
    latestMigrationTag: String(latest.tag),
    latestMigrationWhen: Number(latest.when),
    journalSha256: sha256Buffer(rawBytes),
  };
}

/**
 * @typedef {{
 *   relativePath: string;
 *   storageKey: string;
 *   sizeBytes: number;
 *   sha256: string;
 *   isPgdenc: boolean;
 *   envelopeVersion: number | null;
 *   orgKeyVersion: number | null;
 * }} StorageBlobEntry
 */

/**
 * Walks a storage directory deterministically and records file sizes, SHA-256 checksums,
 * and PGDENC v1 header metadata.
 * @param {string} storageDir
 * @returns {Promise<{
 *   blobs: StorageBlobEntry[];
 *   blobCount: number;
 *   totalBytes: number;
 *   encryptedBlobCount: number;
 *   pgdencKeyVersions: number[];
 * }>}
 */
export async function collectStorageInventory(storageDir) {
  const resolvedRoot = path.resolve(storageDir);
  const relativeFiles = [];

  async function walk(currentDir, prefixSegments) {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        throw new Error(`Refusing symbolic link in storage directory: ${entry.name}`);
      }
      const nextSegments = [...prefixSegments, entry.name];
      const absPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(absPath, nextSegments);
      } else if (entry.isFile()) {
        relativeFiles.push({
          relativePath: nextSegments.join('/'),
          absPath,
        });
      }
    }
  }

  await walk(resolvedRoot, []);
  relativeFiles.sort((a, b) =>
    a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0,
  );

  const blobs = [];
  let totalBytes = 0;
  let encryptedBlobCount = 0;
  const pgdencKeyVersionSet = new Set();

  for (const item of relativeFiles) {
    const stat = await fs.stat(item.absPath);
    const sha256 = await sha256File(item.absPath);
    const header = await inspectPgdencFileHeader(item.absPath);
    if (header.isPgdenc) {
      encryptedBlobCount += 1;
      if (Number.isSafeInteger(header.orgKeyVersion) && header.orgKeyVersion >= 1) {
        pgdencKeyVersionSet.add(header.orgKeyVersion);
      }
    }
    totalBytes += stat.size;
    blobs.push({
      relativePath: item.relativePath,
      storageKey: item.relativePath,
      sizeBytes: stat.size,
      sha256,
      isPgdenc: header.isPgdenc,
      envelopeVersion: header.envelopeVersion,
      orgKeyVersion: header.orgKeyVersion,
    });
  }

  return {
    blobs,
    blobCount: blobs.length,
    totalBytes,
    encryptedBlobCount,
    pgdencKeyVersions: Array.from(pgdencKeyVersionSet).sort((a, b) => a - b),
  };
}

/**
 * Parses CLI flags cleanly into a key/value map without shell expansion.
 * @param {string[]} argv
 * @param {{ valueFlags?: Set<string>; booleanFlags?: Set<string> }} spec
 */
export function parseCliArgs(argv, { valueFlags = new Set(), booleanFlags = new Set() } = {}) {
  const parsed = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
    const eqIdx = arg.indexOf('=');
    const flag = eqIdx === -1 ? arg.slice(2) : arg.slice(2, eqIdx);
    const inlineValue = eqIdx === -1 ? undefined : arg.slice(eqIdx + 1);

    if (booleanFlags.has(flag)) {
      if (inlineValue !== undefined) {
        if (inlineValue !== 'true' && inlineValue !== 'false') {
          throw new Error(`Invalid boolean value for --${flag}`);
        }
        parsed[flag] = inlineValue === 'true';
      } else {
        parsed[flag] = true;
      }
      continue;
    }

    if (valueFlags.has(flag)) {
      const value = inlineValue !== undefined ? inlineValue : argv[++i];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`Missing value for --${flag}`);
      }
      parsed[flag] = value;
      continue;
    }

    throw new Error(`Unknown option: --${flag}`);
  }
  return parsed;
}
