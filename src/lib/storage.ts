import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  folderToCategory,
  MAX_UPLOAD_BYTES,
  sanitizeUploadFilename,
  validateFileMetadata,
  type FileCategory,
  type UploadFolder,
} from './fileValidation.ts';

export type StorageProviderKind = 'local_db' | 'local' | 'gcs' | 's3' | 'r2';

export const SUPPORTED_STORAGE_PROVIDERS: ReadonlySet<StorageProviderKind> = new Set([
  'local_db',
  'local',
  'gcs',
  's3',
  'r2',
]);

export function isSupportedStorageProvider(provider: string | null | undefined): provider is StorageProviderKind {
  return typeof provider === 'string' && SUPPORTED_STORAGE_PROVIDERS.has(provider as StorageProviderKind);
}

export const STORAGE_REQUEST_TIMEOUT_MS = 15_000;

export function normalizeStorageRoot(uploadRoot: string): string {
  const resolved = path.resolve(uploadRoot).replace(/\\/g, '/');
  if (resolved.length > 1 && !/^[A-Za-z]:\/$/.test(resolved)) {
    return resolved.replace(/\/+$/, '');
  }
  return resolved;
}

export function normalizeStorageEndpoint(endpoint: string): string {
  const trimmed = endpoint.trim();
  const parsed = new URL(trimmed);
  const protocol = parsed.protocol.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();
  const isDefaultPort =
    (protocol === 'https:' && parsed.port === '443') ||
    (protocol === 'http:' && parsed.port === '80');
  const port = parsed.port && !isDefaultPort ? `:${parsed.port}` : '';
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${protocol}//${hostname}${port}${pathname}`;
}

export function formatCanonicalStorageLocation(params: {
  provider: StorageProviderKind;
  uploadRoot?: string | null;
  endpoint?: string | null;
  region?: string | null;
  bucket?: string | null;
}): string | null {
  if (params.provider === 'local' || params.provider === 'local_db') {
    const root = params.uploadRoot?.trim();
    if (!root) return null;
    return `${params.provider}://${normalizeStorageRoot(root)}`;
  }

  const bucket = params.bucket?.trim();
  const endpointRaw = params.endpoint?.trim();
  if (!bucket || !endpointRaw) return null;

  let normalizedEndpoint: string;
  try {
    normalizedEndpoint = normalizeStorageEndpoint(endpointRaw);
  } catch {
    return null;
  }

  if (params.provider === 'r2') {
    return `r2://${normalizedEndpoint}/${bucket}`;
  }
  if (params.provider === 'gcs') {
    return `gcs://${normalizedEndpoint}/${bucket}`;
  }

  const region = params.region?.trim();
  if (!region) return null;
  return `s3://${normalizedEndpoint}/${region}/${bucket}`;
}

export function getProviderStorageLocation(
  provider: Pick<StorageProvider, 'providerName' | 'getProviderInfo'>
): string | null {
  const info = provider.getProviderInfo();
  if (info.location !== undefined) {
    return info.location;
  }
  return null;
}

export interface StoredFileMeta {
  storageKey: string;
  sizeBytes: number;
  mimeType: string;
  fileName: string;
  provider: StorageProviderKind;
  externalUrl?: string | null;
  contentBase64?: string | null;
}

export interface ProviderInfo {
  provider: StorageProviderKind;
  configured: boolean;
  presignSupported: boolean;
  bucket: string | null;
  endpoint: string | null;
  publicBaseUrl: string | null;
  location?: string | null;
}

export interface ObjectExistsResult {
  exists: boolean;
  sizeBytes?: number;
  contentType?: string;
}

export interface UploadBufferTransformContext {
  buffer: Buffer;
  storageKey: string;
  category: FileCategory;
  mimeType: string;
  fileName: string;
  organizationId: number;
}

export interface UploadBufferTransformResult {
  buffer: Buffer;
  contentType?: string;
}

export interface UploadObjectParams {
  key?: string;
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  organizationId: number;
  category?: FileCategory;
  folder?: UploadFolder;
  base64Data?: string;
  transformBuffer?: (
    ctx: UploadBufferTransformContext
  ) => Promise<UploadBufferTransformResult> | UploadBufferTransformResult;
}

export interface StorageProvider {
  readonly providerName: StorageProviderKind;
  getProviderInfo(): ProviderInfo;
  uploadObject(params: UploadObjectParams): Promise<StoredFileMeta>;
  downloadObject(storageKey: string, contentBase64?: string | null): Promise<Buffer | null>;
  readObjectHeader?(storageKey: string, maxBytes?: number): Promise<Buffer | null>;
  deleteObject(storageKey: string): Promise<boolean>;
  objectExists(storageKey: string): Promise<ObjectExistsResult>;
  getPresignedUploadUrl(params: {
    storageKey: string;
    mimeType: string;
    sizeBytes?: number;
    expiresSeconds?: number;
  }): Promise<string | null>;
  getPresignedDownloadUrl(storageKey: string, expiresSeconds?: number): Promise<string | null>;
  // Backward-compatible aliases
  saveBase64File(params: {
    fileName: string;
    mimeType: string;
    base64Data: string;
    organizationId: number;
    folder: UploadFolder;
    category?: FileCategory;
  }): Promise<StoredFileMeta>;
  readFileBuffer(storageKey: string, contentBase64?: string | null): Promise<Buffer | null>;
  getSignedDownloadUrl?(storageKey: string, expiresSeconds?: number): Promise<string | null>;
}

export interface S3ClientLike {
  send(command: unknown, options?: { abortSignal?: AbortSignal }): Promise<any>;
}

export interface S3ProviderDeps {
  env?: NodeJS.ProcessEnv;
  requestTimeoutMs?: number;
  createClient?: (config: S3ClientConfig) => S3ClientLike;
  presign?: (
    client: S3ClientLike,
    command: PutObjectCommand | GetObjectCommand,
    options: { expiresIn: number }
  ) => Promise<string>;
}

export interface StorageProviderDeps extends S3ProviderDeps {
  uploadRoot?: string;
}

export function validateBufferMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;
  const normalized = String(mimeType || '').trim().toLowerCase();

  switch (normalized) {
    case 'image/jpeg':
      return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case 'image/png':
      return (
        buffer.length >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
      );
    case 'image/webp':
      return (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    case 'application/pdf':
      return buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-';
    case 'video/mp4':
    case 'video/quicktime':
      // ISO Base Media File Format: box size (4 bytes) + 'ftyp' (bytes 4..8)
      return buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp';
    case 'video/webm':
      // EBML Matroska/WebM magic bytes
      return (
        buffer.length >= 4 &&
        buffer[0] === 0x1a &&
        buffer[1] === 0x45 &&
        buffer[2] === 0xdf &&
        buffer[3] === 0xa3
      );
    default:
      return false;
  }
}

export function buildStorageKey(
  organizationId: number,
  category: FileCategory,
  fileName: string
): string {
  const safeFileName = sanitizeUploadFilename(fileName);
  return `org/${organizationId}/${category.toLowerCase()}/${crypto.randomUUID()}-${safeFileName}`;
}

function parseValidatedUpload(params: {
  fileName: string;
  mimeType: string;
  base64Data: string;
  category?: FileCategory;
  folder?: UploadFolder;
}) {
  const cleanedBase64 = params.base64Data.includes(',')
    ? params.base64Data.split(',')[1] || ''
    : params.base64Data;
  const buffer = Buffer.from(cleanedBase64, 'base64');
  const category = params.category ?? (params.folder ? folderToCategory(params.folder) : 'OTHER');
  const metadata = validateFileMetadata({
    fileName: params.fileName,
    mimeType: params.mimeType,
    sizeBytes: buffer.length,
    category,
  });
  if (!metadata.valid) {
    throw new Error(metadata.error);
  }
  if (!validateBufferMagicBytes(buffer, metadata.mimeType)) {
    throw new Error('File content does not match declared MIME type.');
  }
  return {
    buffer,
    cleanedBase64,
    safeExt: metadata.ext,
    safeFileName: metadata.safeFileName,
    category: metadata.category,
    mimeType: metadata.mimeType,
  };
}

function validateUploadBuffer(params: UploadObjectParams) {
  const category = params.category ?? (params.folder ? folderToCategory(params.folder) : 'OTHER');
  const metadata = validateFileMetadata({
    fileName: params.fileName,
    mimeType: params.mimeType,
    sizeBytes: params.buffer.length,
    category,
  });
  if (!metadata.valid) {
    throw new Error(metadata.error);
  }
  if (params.buffer.length === 0 || params.buffer.length > MAX_UPLOAD_BYTES) {
    throw new Error('File must be non-empty and under 5 MB.');
  }
  if (!validateBufferMagicBytes(params.buffer, metadata.mimeType)) {
    throw new Error('File content does not match declared MIME type.');
  }
  return {
    safeFileName: metadata.safeFileName,
    category: metadata.category,
    mimeType: metadata.mimeType,
  };
}

const DEFAULT_UPLOAD_ROOT = path.resolve(process.cwd(), process.env.UPLOAD_DIR || 'uploads');

function validateStorageKey(storageKey: string): string {
  const segments = storageKey.split('/');
  if (
    !storageKey ||
    storageKey.includes('\\') ||
    storageKey.includes('\0') ||
    segments.some((segment) => !segment || segment === '.' || segment === '..' || !/^[\w.-]+$/.test(segment))
  ) {
    throw new Error('Invalid storage key.');
  }
  return segments.join('/');
}

export function resolveLocalStoragePath(storageRoot: string, storageKey: string): string | null {
  try {
    const key = validateStorageKey(storageKey);
    const root = path.resolve(storageRoot);
    const candidate = path.resolve(root, key);
    const relative = path.relative(root, candidate);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      return null;
    }
    return candidate;
  } catch {
    return null;
  }
}

function isS3NotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as {
    name?: string;
    Code?: string;
    code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    anyErr.name === 'NotFound' ||
    anyErr.name === 'NoSuchKey' ||
    anyErr.Code === 'NoSuchKey' ||
    anyErr.code === 'NoSuchKey' ||
    anyErr.$metadata?.httpStatusCode === 404
  );
}

async function bodyToBuffer(body: unknown): Promise<Buffer | null> {
  if (!body) return null;
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (typeof (body as { transformToByteArray?: unknown }).transformToByteArray === 'function') {
    const bytes = await (body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray();
    return Buffer.from(bytes);
  }
  if (Symbol.asyncIterator in (body as object)) {
    const chunks: Buffer[] = [];
    for await (const chunk of body as AsyncIterable<Uint8Array | string>) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  return null;
}

class LocalDiskAndDbStorageProvider implements StorageProvider {
  readonly providerName: StorageProviderKind;
  private readonly uploadRoot: string;

  constructor(mode: 'local_db' | 'local', uploadRoot?: string) {
    this.providerName = mode;
    this.uploadRoot = path.resolve(uploadRoot || DEFAULT_UPLOAD_ROOT);
  }

  getProviderInfo(): ProviderInfo {
    return {
      provider: this.providerName,
      configured: true,
      presignSupported: false,
      bucket: null,
      endpoint: null,
      publicBaseUrl: null,
      location: formatCanonicalStorageLocation({
        provider: this.providerName,
        uploadRoot: this.uploadRoot,
      }),
    };
  }

  async uploadObject(params: UploadObjectParams): Promise<StoredFileMeta> {
    const validated = validateUploadBuffer(params);
    const storageKey = params.key
      ? validateStorageKey(params.key)
      : buildStorageKey(params.organizationId, validated.category, validated.safeFileName);
    const fullPath = resolveLocalStoragePath(this.uploadRoot, storageKey);
    if (!fullPath) {
      throw new Error('Invalid local storage path.');
    }

    const transformed = params.transformBuffer
      ? await params.transformBuffer({
          buffer: params.buffer,
          storageKey,
          category: validated.category,
          mimeType: validated.mimeType,
          fileName: validated.safeFileName,
          organizationId: params.organizationId,
        })
      : null;
    const bufferToStore = transformed ? transformed.buffer : params.buffer;

    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, bufferToStore);

    return {
      storageKey,
      sizeBytes: params.buffer.length,
      mimeType: validated.mimeType,
      fileName: validated.safeFileName,
      provider: this.providerName,
      contentBase64:
        this.providerName === 'local_db'
          ? params.transformBuffer
            ? bufferToStore.toString('base64')
            : (params.base64Data ?? bufferToStore.toString('base64'))
          : null,
      externalUrl: null,
    };
  }

  async downloadObject(storageKey: string, contentBase64?: string | null): Promise<Buffer | null> {
    const fullPath = resolveLocalStoragePath(this.uploadRoot, storageKey);
    if (fullPath) {
      try {
        return await fs.readFile(fullPath);
      } catch {
        // Fall through to DB base64 backup in local_db mode
      }
    }
    if (contentBase64) {
      return Buffer.from(contentBase64, 'base64');
    }
    return null;
  }

  async readObjectHeader(
    storageKey: string,
    maxBytes = 16,
    contentBase64?: string | null
  ): Promise<Buffer | null> {
    const safeMaxBytes = Math.max(1, Math.floor(maxBytes));
    const fullPath = resolveLocalStoragePath(this.uploadRoot, storageKey);
    if (fullPath) {
      try {
        const handle = await fs.open(fullPath, 'r');
        try {
          const buf = Buffer.alloc(safeMaxBytes);
          const { bytesRead } = await handle.read(buf, 0, safeMaxBytes, 0);
          return buf.subarray(0, bytesRead);
        } finally {
          await handle.close();
        }
      } catch {
        // Fall through to DB base64 backup in local_db mode
      }
    }
    if (contentBase64) {
      return Buffer.from(contentBase64, 'base64').subarray(0, safeMaxBytes);
    }
    return null;
  }

  async deleteObject(storageKey: string): Promise<boolean> {
    const safeKey = validateStorageKey(storageKey);
    const fullPath = resolveLocalStoragePath(this.uploadRoot, safeKey);
    if (!fullPath) {
      throw new Error('Invalid local storage path.');
    }
    try {
      await fs.unlink(fullPath);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return false;
      }
      throw err;
    }
  }

  async objectExists(storageKey: string): Promise<ObjectExistsResult> {
    const fullPath = resolveLocalStoragePath(this.uploadRoot, storageKey);
    if (!fullPath) return { exists: false };
    try {
      const stat = await fs.stat(fullPath);
      return { exists: stat.isFile(), sizeBytes: stat.size };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { exists: false };
      }
      throw err;
    }
  }

  async getPresignedUploadUrl(): Promise<string | null> {
    return null;
  }

  async getPresignedDownloadUrl(): Promise<string | null> {
    return null;
  }

  async saveBase64File(params: {
    fileName: string;
    mimeType: string;
    base64Data: string;
    organizationId: number;
    folder: UploadFolder;
    category?: FileCategory;
  }): Promise<StoredFileMeta> {
    const parsed = parseValidatedUpload(params);
    return this.uploadObject({
      buffer: parsed.buffer,
      mimeType: parsed.mimeType,
      fileName: parsed.safeFileName,
      organizationId: params.organizationId,
      category: parsed.category,
      folder: params.folder,
      base64Data: parsed.cleanedBase64,
    });
  }

  async readFileBuffer(storageKey: string, contentBase64?: string | null): Promise<Buffer | null> {
    return this.downloadObject(storageKey, contentBase64);
  }
}

class S3CompatibleStorageProvider implements StorageProvider {
  readonly providerName: 's3' | 'r2';
  private readonly deps: S3ProviderDeps;
  private cachedClient: { cacheKey: string; client: S3ClientLike } | null = null;

  constructor(providerName: 's3' | 'r2' = 's3', deps: S3ProviderDeps = {}) {
    this.providerName = providerName;
    this.deps = deps;
  }

  private resolveConfig() {
    const env = this.deps.env ?? process.env;
    const isR2 = this.providerName === 'r2';
    const accountId = (env.R2_ACCOUNT_ID || '').trim();
    const bucket = ((isR2 ? env.R2_BUCKET_NAME || env.R2_BUCKET : env.S3_BUCKET) || '').trim();
    const region = isR2 ? 'auto' : (env.S3_REGION || 'ap-south-1').trim();
    const endpoint = (
      isR2
        ? env.R2_ENDPOINT || (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '')
        : env.S3_ENDPOINT || `https://s3.${region}.amazonaws.com`
    )
      .trim()
      .replace(/\/$/, '');
    const accessKeyId = ((isR2 ? env.R2_ACCESS_KEY_ID : env.S3_ACCESS_KEY_ID) || '').trim();
    const secretAccessKey = ((isR2 ? env.R2_SECRET_ACCESS_KEY : env.S3_SECRET_ACCESS_KEY) || '').trim();
    const publicBaseUrl =
      ((isR2 ? env.R2_PUBLIC_BASE_URL : env.S3_PUBLIC_BASE_URL) || '').trim().replace(/\/$/, '') || null;

    const configured = Boolean(bucket && endpoint && accessKeyId && secretAccessKey);
    return {
      isR2,
      accountId,
      bucket,
      region,
      endpoint,
      accessKeyId,
      secretAccessKey,
      publicBaseUrl,
      configured,
    };
  }

  private getValidatedConfig() {
    const cfg = this.resolveConfig();
    if (cfg.isR2 && !cfg.endpoint) {
      throw new Error('STORAGE_PROVIDER=r2 requires R2_ACCOUNT_ID or R2_ENDPOINT.');
    }
    if (!cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey) {
      throw new Error(
        cfg.isR2
          ? 'STORAGE_PROVIDER=r2 requires R2_BUCKET_NAME (or R2_BUCKET), R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY.'
          : 'STORAGE_PROVIDER=s3 requires S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY.'
      );
    }
    return cfg;
  }

  private getClient(cfg: ReturnType<S3CompatibleStorageProvider['getValidatedConfig']>): S3ClientLike {
    const cacheKey = `${this.providerName}|${cfg.region}|${cfg.endpoint}|${cfg.bucket}|${cfg.accessKeyId}`;
    if (this.cachedClient && this.cachedClient.cacheKey === cacheKey) {
      return this.cachedClient.client;
    }

    const clientConfig: S3ClientConfig = {
      region: cfg.region,
      endpoint: cfg.endpoint,
      forcePathStyle: true,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    };

    const client = this.deps.createClient
      ? this.deps.createClient(clientConfig)
      : new S3Client(clientConfig);
    this.cachedClient = { cacheKey, client };
    return client;
  }

  private async signCommand(
    client: S3ClientLike,
    command: PutObjectCommand | GetObjectCommand,
    expiresIn: number
  ): Promise<string> {
    if (this.deps.presign) {
      return this.deps.presign(client, command, { expiresIn });
    }
    return getSignedUrl(client as S3Client, command, { expiresIn });
  }

  getProviderInfo(): ProviderInfo {
    const cfg = this.resolveConfig();
    return {
      provider: this.providerName,
      configured: cfg.configured,
      presignSupported: true,
      bucket: cfg.bucket || null,
      endpoint: cfg.endpoint || null,
      publicBaseUrl: cfg.publicBaseUrl,
      location: cfg.configured
        ? formatCanonicalStorageLocation({
            provider: this.providerName,
            endpoint: cfg.endpoint,
            region: cfg.region,
            bucket: cfg.bucket,
          })
        : null,
    };
  }

  private getRequestOptions(): { abortSignal: AbortSignal } {
    const timeoutMs = Math.max(100, this.deps.requestTimeoutMs ?? STORAGE_REQUEST_TIMEOUT_MS);
    return { abortSignal: AbortSignal.timeout(timeoutMs) };
  }

  async uploadObject(params: UploadObjectParams): Promise<StoredFileMeta> {
    const validated = validateUploadBuffer(params);
    const cfg = this.getValidatedConfig();
    const client = this.getClient(cfg);
    const storageKey = params.key
      ? validateStorageKey(params.key)
      : buildStorageKey(params.organizationId, validated.category, validated.safeFileName);

    const transformed = params.transformBuffer
      ? await params.transformBuffer({
          buffer: params.buffer,
          storageKey,
          category: validated.category,
          mimeType: validated.mimeType,
          fileName: validated.safeFileName,
          organizationId: params.organizationId,
        })
      : null;
    const bufferToStore = transformed ? transformed.buffer : params.buffer;
    const storedContentType = transformed?.contentType ?? validated.mimeType;

    await client.send(
      new PutObjectCommand({
        Bucket: cfg.bucket,
        Key: storageKey,
        Body: bufferToStore,
        ContentType: storedContentType,
      }),
      this.getRequestOptions()
    );

    return {
      storageKey,
      sizeBytes: params.buffer.length,
      mimeType: validated.mimeType,
      fileName: validated.safeFileName,
      provider: this.providerName,
      contentBase64: null, // Never store binary data in Postgres for remote object storage
      externalUrl: `${this.providerName}://${cfg.bucket}/${storageKey}`,
    };
  }

  async downloadObject(storageKey: string): Promise<Buffer | null> {
    const safeKey = validateStorageKey(storageKey);
    const cfg = this.getValidatedConfig();
    const client = this.getClient(cfg);
    try {
      const response = await client.send(
        new GetObjectCommand({
          Bucket: cfg.bucket,
          Key: safeKey,
        }),
        this.getRequestOptions()
      );
      return await bodyToBuffer(response?.Body);
    } catch (err) {
      if (isS3NotFoundError(err)) {
        return null;
      }
      throw err;
    }
  }

  async readObjectHeader(storageKey: string, maxBytes = 16): Promise<Buffer | null> {
    const safeKey = validateStorageKey(storageKey);
    const safeMaxBytes = Math.max(1, Math.floor(maxBytes));
    const cfg = this.getValidatedConfig();
    const client = this.getClient(cfg);
    try {
      const response = await client.send(
        new GetObjectCommand({
          Bucket: cfg.bucket,
          Key: safeKey,
          Range: `bytes=0-${safeMaxBytes - 1}`,
        }),
        this.getRequestOptions()
      );
      const buf = await bodyToBuffer(response?.Body);
      return buf ? buf.subarray(0, safeMaxBytes) : null;
    } catch (err) {
      if (isS3NotFoundError(err)) {
        return null;
      }
      throw err;
    }
  }

  async deleteObject(storageKey: string): Promise<boolean> {
    const safeKey = validateStorageKey(storageKey);
    const cfg = this.getValidatedConfig();
    const client = this.getClient(cfg);
    try {
      await client.send(
        new DeleteObjectCommand({
          Bucket: cfg.bucket,
          Key: safeKey,
        }),
        this.getRequestOptions()
      );
      return true;
    } catch (err) {
      if (isS3NotFoundError(err)) {
        return false;
      }
      throw err;
    }
  }

  async objectExists(storageKey: string): Promise<ObjectExistsResult> {
    const safeKey = validateStorageKey(storageKey);
    const cfg = this.getValidatedConfig();
    const client = this.getClient(cfg);
    try {
      const response = await client.send(
        new HeadObjectCommand({
          Bucket: cfg.bucket,
          Key: safeKey,
        }),
        this.getRequestOptions()
      );
      return {
        exists: true,
        sizeBytes: typeof response?.ContentLength === 'number' ? response.ContentLength : undefined,
        contentType: typeof response?.ContentType === 'string' ? response.ContentType : undefined,
      };
    } catch (err) {
      if (isS3NotFoundError(err)) {
        return { exists: false };
      }
      throw err;
    }
  }

  async getPresignedUploadUrl(params: {
    storageKey: string;
    mimeType: string;
    sizeBytes?: number;
    expiresSeconds?: number;
  }): Promise<string | null> {
    const safeKey = validateStorageKey(params.storageKey);
    const cfg = this.getValidatedConfig();
    const client = this.getClient(cfg);
    return this.signCommand(
      client,
      new PutObjectCommand({
        Bucket: cfg.bucket,
        Key: safeKey,
        ContentType: params.mimeType,
      }),
      params.expiresSeconds ?? 300
    );
  }

  async getPresignedDownloadUrl(storageKey: string, expiresSeconds = 600): Promise<string | null> {
    const safeKey = validateStorageKey(storageKey);
    const cfg = this.getValidatedConfig();
    const client = this.getClient(cfg);
    return this.signCommand(
      client,
      new GetObjectCommand({
        Bucket: cfg.bucket,
        Key: safeKey,
      }),
      expiresSeconds
    );
  }

  async saveBase64File(params: {
    fileName: string;
    mimeType: string;
    base64Data: string;
    organizationId: number;
    folder: UploadFolder;
    category?: FileCategory;
  }): Promise<StoredFileMeta> {
    const parsed = parseValidatedUpload(params);
    return this.uploadObject({
      buffer: parsed.buffer,
      mimeType: parsed.mimeType,
      fileName: parsed.safeFileName,
      organizationId: params.organizationId,
      category: parsed.category,
      folder: params.folder,
    });
  }

  async getSignedDownloadUrl(storageKey: string, expiresSeconds = 600): Promise<string | null> {
    return this.getPresignedDownloadUrl(storageKey, expiresSeconds);
  }

  async readFileBuffer(storageKey: string): Promise<Buffer | null> {
    return this.downloadObject(storageKey);
  }
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

class GcsSignedStorageProvider implements StorageProvider {
  readonly providerName: StorageProviderKind = 'gcs';

  private resolveConfig() {
    const bucket = (process.env.GCS_BUCKET || '').trim();
    const clientEmail = (process.env.GCS_CLIENT_EMAIL || '').trim();
    const privateKey = (process.env.GCS_PRIVATE_KEY || '').replace(/\\n/g, '\n');
    const endpoint = (process.env.GCS_ENDPOINT || 'https://storage.googleapis.com').replace(/\/$/, '');
    return {
      bucket,
      clientEmail,
      privateKey,
      endpoint,
      configured: Boolean(bucket && clientEmail && privateKey),
    };
  }

  private getConfig() {
    const cfg = this.resolveConfig();
    if (!cfg.configured) {
      throw new Error('STORAGE_PROVIDER=gcs requires GCS_BUCKET, GCS_CLIENT_EMAIL, and GCS_PRIVATE_KEY.');
    }
    return cfg;
  }

  getProviderInfo(): ProviderInfo {
    const cfg = this.resolveConfig();
    return {
      provider: 'gcs',
      configured: cfg.configured,
      presignSupported: true,
      bucket: cfg.bucket || null,
      endpoint: cfg.endpoint || null,
      publicBaseUrl: null,
      location: cfg.configured
        ? formatCanonicalStorageLocation({
            provider: 'gcs',
            endpoint: cfg.endpoint,
            bucket: cfg.bucket,
          })
        : null,
    };
  }

  private signV4Url(method: 'GET' | 'PUT' | 'DELETE' | 'HEAD', storageKey: string, expiresSeconds = 900): string {
    const { bucket, clientEmail, privateKey } = this.getConfig();
    const safeKey = validateStorageKey(storageKey);
    const host = 'storage.googleapis.com';
    const canonicalUri = `/${bucket}/${safeKey.split('/').map(encodeURIComponent).join('/')}`;
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const credentialScope = `${dateStamp}/auto/storage/goog4_request`;

    const queryParams = new URLSearchParams({
      'X-Goog-Algorithm': 'GOOG4-RSA-SHA256',
      'X-Goog-Credential': `${clientEmail}/${credentialScope}`,
      'X-Goog-Date': amzDate,
      'X-Goog-Expires': String(expiresSeconds),
      'X-Goog-SignedHeaders': 'host',
    });

    const canonicalQuery = Array.from(queryParams.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');

    const canonicalRequest = [
      method,
      canonicalUri,
      canonicalQuery,
      `host:${host}\n`,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');

    const stringToSign = ['GOOG4-RSA-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(stringToSign);
    const signature = signer.sign(privateKey, 'hex');

    return `https://${host}${canonicalUri}?${canonicalQuery}&X-Goog-Signature=${signature}`;
  }

  async uploadObject(params: UploadObjectParams): Promise<StoredFileMeta> {
    const validated = validateUploadBuffer(params);
    const storageKey = params.key
      ? validateStorageKey(params.key)
      : buildStorageKey(params.organizationId, validated.category, validated.safeFileName);
    const putUrl = this.signV4Url('PUT', storageKey, 300);

    const transformed = params.transformBuffer
      ? await params.transformBuffer({
          buffer: params.buffer,
          storageKey,
          category: validated.category,
          mimeType: validated.mimeType,
          fileName: validated.safeFileName,
          organizationId: params.organizationId,
        })
      : null;
    const bufferToStore = transformed ? transformed.buffer : params.buffer;
    const storedContentType = transformed?.contentType ?? validated.mimeType;

    const res = await fetch(putUrl, {
      method: 'PUT',
      headers: { 'Content-Type': storedContentType },
      body: new Uint8Array(bufferToStore),
      signal: AbortSignal.timeout(STORAGE_REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`GCS upload failed (${res.status})`);
    }

    return {
      storageKey,
      sizeBytes: params.buffer.length,
      mimeType: validated.mimeType,
      fileName: validated.safeFileName,
      provider: 'gcs',
      contentBase64: null, // Never store binary data in Postgres in GCS mode
      externalUrl: `gs://${process.env.GCS_BUCKET}/${storageKey}`,
    };
  }

  async downloadObject(storageKey: string): Promise<Buffer | null> {
    const signedUrl = await this.getPresignedDownloadUrl(storageKey, 300);
    if (!signedUrl) return null;
    const res = await fetch(signedUrl, { signal: AbortSignal.timeout(STORAGE_REQUEST_TIMEOUT_MS) });
    if (!res.ok) return null;
    const arr = await res.arrayBuffer();
    return Buffer.from(arr);
  }

  async deleteObject(storageKey: string): Promise<boolean> {
    const deleteUrl = this.signV4Url('DELETE', storageKey, 120);
    const res = await fetch(deleteUrl, {
      method: 'DELETE',
      signal: AbortSignal.timeout(STORAGE_REQUEST_TIMEOUT_MS),
    });
    if (res.status === 404) return false;
    if (!res.ok) {
      throw new Error(`GCS delete failed (${res.status})`);
    }
    return true;
  }

  async objectExists(storageKey: string): Promise<ObjectExistsResult> {
    const headUrl = this.signV4Url('HEAD', storageKey, 120);
    const res = await fetch(headUrl, {
      method: 'HEAD',
      signal: AbortSignal.timeout(STORAGE_REQUEST_TIMEOUT_MS),
    });
    if (res.status === 404) return { exists: false };
    if (!res.ok) {
      throw new Error(`GCS head failed (${res.status})`);
    }
    const contentLength = res.headers.get('content-length');
    return {
      exists: true,
      sizeBytes: contentLength ? Number(contentLength) : undefined,
      contentType: res.headers.get('content-type') || undefined,
    };
  }

  async getPresignedUploadUrl(params: {
    storageKey: string;
    mimeType: string;
    sizeBytes?: number;
    expiresSeconds?: number;
  }): Promise<string | null> {
    return this.signV4Url('PUT', params.storageKey, params.expiresSeconds ?? 300);
  }

  async getPresignedDownloadUrl(storageKey: string, expiresSeconds = 600): Promise<string | null> {
    return this.signV4Url('GET', storageKey, expiresSeconds);
  }

  async saveBase64File(params: {
    fileName: string;
    mimeType: string;
    base64Data: string;
    organizationId: number;
    folder: UploadFolder;
    category?: FileCategory;
  }): Promise<StoredFileMeta> {
    const parsed = parseValidatedUpload(params);
    return this.uploadObject({
      buffer: parsed.buffer,
      mimeType: parsed.mimeType,
      fileName: parsed.safeFileName,
      organizationId: params.organizationId,
      category: parsed.category,
      folder: params.folder,
    });
  }

  async getSignedDownloadUrl(storageKey: string, expiresSeconds = 600): Promise<string | null> {
    return this.getPresignedDownloadUrl(storageKey, expiresSeconds);
  }

  async readFileBuffer(storageKey: string): Promise<Buffer | null> {
    return this.downloadObject(storageKey);
  }
}

export function resolveStorageProvider(
  providerEnv?: string,
  deps?: StorageProviderDeps
): StorageProvider {
  const env = deps?.env ?? process.env;
  const kind = (providerEnv || env.STORAGE_PROVIDER || env.STORAGE_DRIVER || 'local_db')
    .trim()
    .toLowerCase();
  if (kind === 's3') return new S3CompatibleStorageProvider('s3', deps);
  if (kind === 'r2') return new S3CompatibleStorageProvider('r2', deps);
  if (kind === 'gcs') return new GcsSignedStorageProvider();
  if (kind === 'local') return new LocalDiskAndDbStorageProvider('local', deps?.uploadRoot);
  return new LocalDiskAndDbStorageProvider('local_db', deps?.uploadRoot);
}

export const storageService: StorageProvider = resolveStorageProvider();
