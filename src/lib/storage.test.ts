import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import {
  decryptBinaryEnvelope,
  encryptBinaryEnvelope,
  generateOrganizationDataKey,
  isEncryptedEnvelopeBuffer,
} from './encryption.ts';
import {
  formatCanonicalStorageLocation,
  getProviderStorageLocation,
  resolveLocalStoragePath,
  resolveStorageProvider,
  validateBufferMagicBytes,
} from './storage.ts';

const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const VALID_WEBP = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x24, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from([0x56, 0x50, 0x38, 0x20]),
]);
const VALID_PDF = Buffer.from('%PDF-1.4\n%mock\n', 'ascii');

test('local storage paths reject traversal and sibling-prefix escapes', () => {
  const root = path.resolve('test-uploads');
  assert.equal(
    resolveLocalStoragePath(root, 'org_7/id-docs/0123456789abcdef01234567.pdf'),
    path.join(root, 'org_7', 'id-docs', '0123456789abcdef01234567.pdf')
  );
  assert.equal(resolveLocalStoragePath(root, '../test-uploads-evil/file.pdf'), null);
  assert.equal(resolveLocalStoragePath(root, 'org_7/../../test-uploads-evil/file.pdf'), null);
  assert.equal(resolveLocalStoragePath(root, 'org_7\\id-docs\\file.pdf'), null);
});

test('Cloudflare R2 resolves as an S3-compatible provider without external access', () => {
  const provider = resolveStorageProvider('r2', { env: {} });
  assert.equal(provider.providerName, 'r2');
  const info = provider.getProviderInfo();
  assert.equal(info.provider, 'r2');
  assert.equal(info.configured, false);
  assert.equal(info.presignSupported, true);
});

test('validateBufferMagicBytes detects genuine headers and rejects spoofed payloads', () => {
  assert.equal(validateBufferMagicBytes(VALID_JPEG, 'image/jpeg'), true);
  assert.equal(validateBufferMagicBytes(VALID_PNG, 'image/png'), true);
  assert.equal(validateBufferMagicBytes(VALID_WEBP, 'image/webp'), true);
  assert.equal(validateBufferMagicBytes(VALID_PDF, 'application/pdf'), true);

  // Spoofed payloads
  assert.equal(validateBufferMagicBytes(Buffer.from('<script>alert(1)</script>'), 'image/jpeg'), false);
  assert.equal(validateBufferMagicBytes(VALID_PDF, 'image/png'), false);
  assert.equal(validateBufferMagicBytes(VALID_JPEG, 'application/pdf'), false);
  assert.equal(validateBufferMagicBytes(Buffer.from('RIFF1234AVI '), 'image/webp'), false);
  assert.equal(validateBufferMagicBytes(Buffer.alloc(0), 'image/jpeg'), false);
});

test('R2 provider configures AWS SDK S3Client with R2_BUCKET_NAME/R2_BUCKET, checksum flags, and never leaks secrets', async () => {
  const capturedConfigs: S3ClientConfig[] = [];
  const storedObjects = new Map<string, { body: Buffer; contentType: string }>();
  const presignCalls: Array<{ commandName: string; key: string; expiresIn: number }> = [];

  const createMockClient = (config: S3ClientConfig) => {
    capturedConfigs.push(config);
    return {
      async send(command: unknown) {
        if (command instanceof PutObjectCommand) {
          const bucket = command.input.Bucket;
          const key = command.input.Key!;
          assert.equal(bucket, 'pgmantra-prod-bucket');
          storedObjects.set(key, {
            body: Buffer.from(command.input.Body as Buffer),
            contentType: command.input.ContentType || 'application/octet-stream',
          });
          return { ETag: '"mock-etag"' };
        }
        if (command instanceof HeadObjectCommand) {
          const item = storedObjects.get(command.input.Key!);
          if (!item) {
            const err = Object.assign(new Error('NotFound'), {
              name: 'NotFound',
              $metadata: { httpStatusCode: 404 },
            });
            throw err;
          }
          return { ContentLength: item.body.length, ContentType: item.contentType };
        }
        if (command instanceof GetObjectCommand) {
          const item = storedObjects.get(command.input.Key!);
          if (!item) {
            const err = Object.assign(new Error('NoSuchKey'), {
              name: 'NoSuchKey',
              $metadata: { httpStatusCode: 404 },
            });
            throw err;
          }
          return {
            Body: {
              async transformToByteArray() {
                return new Uint8Array(item.body);
              },
            },
          };
        }
        if (command instanceof DeleteObjectCommand) {
          const existed = storedObjects.delete(command.input.Key!);
          if (!existed) {
            const err = Object.assign(new Error('NoSuchKey'), {
              name: 'NoSuchKey',
              $metadata: { httpStatusCode: 404 },
            });
            throw err;
          }
          return {};
        }
        throw new Error('Unexpected S3 command');
      },
    };
  };

  const mockPresign = async (
    _client: unknown,
    command: PutObjectCommand | GetObjectCommand,
    options: { expiresIn: number }
  ) => {
    const commandName = command instanceof PutObjectCommand ? 'PutObjectCommand' : 'GetObjectCommand';
    presignCalls.push({
      commandName,
      key: command.input.Key!,
      expiresIn: options.expiresIn,
    });
    return `https://mock-r2.example.invalid/${command.input.Bucket}/${command.input.Key}?sig=mock&exp=${options.expiresIn}`;
  };

  const r2 = resolveStorageProvider('r2', {
    env: {
      R2_ACCOUNT_ID: 'acc-12345',
      R2_BUCKET_NAME: 'pgmantra-prod-bucket',
      R2_BUCKET: 'legacy-ignored-bucket',
      R2_ACCESS_KEY_ID: 'SECRET_ACCESS_KEY_ID_VALUE',
      R2_SECRET_ACCESS_KEY: 'SUPER_SECRET_KEY_VALUE',
      R2_PUBLIC_BASE_URL: 'https://cdn.pgmantra.example/',
    },
    createClient: createMockClient,
    presign: mockPresign,
  });

  const info = r2.getProviderInfo();
  assert.equal(info.configured, true);
  assert.equal(info.presignSupported, true);
  assert.equal(info.bucket, 'pgmantra-prod-bucket');
  assert.equal(info.endpoint, 'https://acc-12345.r2.cloudflarestorage.com');
  assert.equal(info.publicBaseUrl, 'https://cdn.pgmantra.example');
  const serializedInfo = JSON.stringify(info);
  assert.equal(serializedInfo.includes('SECRET_ACCESS_KEY_ID_VALUE'), false);
  assert.equal(serializedInfo.includes('SUPER_SECRET_KEY_VALUE'), false);

  // Magic-byte rejection on server upload
  await assert.rejects(
    () =>
      r2.uploadObject({
        buffer: Buffer.from('<svg></svg>'),
        mimeType: 'image/png',
        fileName: 'bad.png',
        organizationId: 9,
        category: 'PAYMENT_PROOF',
      }),
    /does not match/i
  );

  // Valid upload
  const meta = await r2.uploadObject({
    buffer: VALID_PDF,
    mimeType: 'application/pdf',
    fileName: 'Aadhaar Scan.pdf',
    organizationId: 9,
    category: 'KYC_DOCUMENT',
  });
  assert.match(meta.storageKey, /^org\/9\/kyc_document\/[0-9a-f-]+-Aadhaar_Scan\.pdf$/);
  assert.equal(meta.contentBase64, null);
  assert.equal(meta.externalUrl, `r2://pgmantra-prod-bucket/${meta.storageKey}`);

  // Verify S3Client config
  assert.equal(capturedConfigs.length, 1);
  assert.equal(capturedConfigs[0].region, 'auto');
  assert.equal(capturedConfigs[0].endpoint, 'https://acc-12345.r2.cloudflarestorage.com');
  assert.equal(capturedConfigs[0].forcePathStyle, true);
  assert.equal(capturedConfigs[0].requestChecksumCalculation, 'WHEN_REQUIRED');
  assert.equal(capturedConfigs[0].responseChecksumValidation, 'WHEN_REQUIRED');

  // objectExists, downloadObject, presigned URLs, deleteObject
  const existsYes = await r2.objectExists(meta.storageKey);
  assert.equal(existsYes.exists, true);
  assert.equal(existsYes.sizeBytes, VALID_PDF.length);
  assert.equal(existsYes.contentType, 'application/pdf');

  const downloaded = await r2.downloadObject(meta.storageKey);
  assert.deepEqual(downloaded, VALID_PDF);

  const putUrl = await r2.getPresignedUploadUrl({
    storageKey: meta.storageKey,
    mimeType: 'application/pdf',
    expiresSeconds: 300,
  });
  const getUrl = await r2.getPresignedDownloadUrl(meta.storageKey, 600);
  assert.ok(putUrl?.includes('exp=300'));
  assert.ok(getUrl?.includes('exp=600'));
  assert.deepEqual(
    presignCalls.map((c) => c.commandName),
    ['PutObjectCommand', 'GetObjectCommand']
  );

  assert.equal(await r2.deleteObject(meta.storageKey), true);
  assert.equal(await r2.deleteObject(meta.storageKey), false);
  assert.deepEqual(await r2.objectExists(meta.storageKey), { exists: false });
  assert.equal(await r2.downloadObject(meta.storageKey), null);
});

test('R2 provider falls back to R2_BUCKET when R2_BUCKET_NAME is absent and throws clearly when unconfigured', async () => {
  const fallbackR2 = resolveStorageProvider('r2', {
    env: {
      R2_ENDPOINT: 'https://custom.r2.endpoint.example/',
      R2_BUCKET: 'legacy-r2-bucket',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
    },
  });
  const info = fallbackR2.getProviderInfo();
  assert.equal(info.configured, true);
  assert.equal(info.bucket, 'legacy-r2-bucket');
  assert.equal(info.endpoint, 'https://custom.r2.endpoint.example');

  const unconfiguredR2 = resolveStorageProvider('r2', { env: {} });
  await assert.rejects(
    () => unconfiguredR2.objectExists('org/1/kyc_document/test.pdf'),
    /requires R2_ACCOUNT_ID or R2_ENDPOINT/
  );
});

test('local_db and local providers persist, read, check existence, and delete without presigning', async () => {
  const scratchRoot = path.resolve(
    'C:/Users/varsh/.gemini/antigravity/scratch/teamwork_tmp/e717e8e5-34ab-4822-9f32-8f91418916ac/storage-test'
  );
  await fs.rm(scratchRoot, { recursive: true, force: true });

  try {
    const localDb = resolveStorageProvider('local_db', { uploadRoot: scratchRoot });
    assert.equal(localDb.getProviderInfo().presignSupported, false);
    assert.equal(await localDb.getPresignedUploadUrl({ storageKey: 'org/1/other/a.png', mimeType: 'image/png' }), null);
    assert.equal(await localDb.getPresignedDownloadUrl('org/1/other/a.png'), null);

    const savedDb = await localDb.uploadObject({
      buffer: VALID_PNG,
      mimeType: 'image/png',
      fileName: 'avatar.png',
      organizationId: 3,
      category: 'PROFILE_AVATAR',
    });
    assert.ok(savedDb.contentBase64);
    assert.deepEqual(await localDb.objectExists(savedDb.storageKey), {
      exists: true,
      sizeBytes: VALID_PNG.length,
    });
    assert.deepEqual(await localDb.downloadObject(savedDb.storageKey), VALID_PNG);
    assert.equal(await localDb.deleteObject(savedDb.storageKey), true);
    assert.deepEqual(await localDb.objectExists(savedDb.storageKey), { exists: false });
    // local_db falls back to DB base64 if disk copy is deleted
    assert.deepEqual(await localDb.downloadObject(savedDb.storageKey, savedDb.contentBase64), VALID_PNG);

    const localDisk = resolveStorageProvider('local', { uploadRoot: scratchRoot });
    const savedDisk = await localDisk.uploadObject({
      buffer: VALID_WEBP,
      mimeType: 'image/webp',
      fileName: 'room.webp',
      organizationId: 3,
      category: 'PROPERTY_IMAGE',
    });
    assert.equal(savedDisk.contentBase64, null);
    assert.deepEqual(await localDisk.downloadObject(savedDisk.storageKey), VALID_WEBP);
    assert.equal(await localDisk.deleteObject(savedDisk.storageKey), true);
    assert.equal(await localDisk.deleteObject(savedDisk.storageKey), false);
  } finally {
    await fs.rm(scratchRoot, { recursive: true, force: true });
  }
});

test('readObjectHeader fetches ranged bytes in S3/R2 and header slice in local/local_db', async () => {
  const getRanges: Array<string | undefined> = [];
  const storedObjects = new Map<string, Buffer>([
    ['org/1/kyc_document/doc.pdf', Buffer.concat([VALID_PDF, Buffer.alloc(100, 0x41)])],
  ]);

  const r2 = resolveStorageProvider('r2', {
    env: {
      R2_ACCOUNT_ID: 'acc-123',
      R2_BUCKET_NAME: 'bucket-123',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
    },
    createClient: () => ({
      async send(command: unknown) {
        if (command instanceof GetObjectCommand) {
          getRanges.push(command.input.Range);
          const item = storedObjects.get(command.input.Key!);
          if (!item) {
            throw Object.assign(new Error('NoSuchKey'), {
              name: 'NoSuchKey',
              $metadata: { httpStatusCode: 404 },
            });
          }
          const slice = command.input.Range === 'bytes=0-15' ? item.subarray(0, 16) : item;
          return {
            Body: {
              async transformToByteArray() {
                return new Uint8Array(slice);
              },
            },
          };
        }
        throw new Error('Unexpected command');
      },
    }),
  });

  const r2Header = await r2.readObjectHeader?.('org/1/kyc_document/doc.pdf', 16);
  assert.deepEqual(getRanges, ['bytes=0-15']);
  assert.equal(r2Header?.length, 16);
  assert.equal(validateBufferMagicBytes(r2Header!, 'application/pdf'), true);
  assert.equal(await r2.readObjectHeader?.('org/1/kyc_document/missing.pdf', 16), null);

  const scratchRoot = path.resolve(
    'C:/Users/varsh/.gemini/antigravity/scratch/teamwork_tmp/f6a345bf-bd95-44ab-bcc2-3107eca94937/storage-header-test'
  );
  await fs.rm(scratchRoot, { recursive: true, force: true });
  try {
    const localDisk = resolveStorageProvider('local', { uploadRoot: scratchRoot });
    const saved = await localDisk.uploadObject({
      buffer: Buffer.concat([VALID_PNG, Buffer.alloc(64, 0x22)]),
      mimeType: 'image/png',
      fileName: 'large.png',
      organizationId: 1,
      category: 'PAYMENT_PROOF',
    });
    const localHeader = await localDisk.readObjectHeader?.(saved.storageKey, 16);
    assert.equal(localHeader?.length, 16);
    assert.equal(validateBufferMagicBytes(localHeader!, 'image/png'), true);
    assert.equal(await localDisk.readObjectHeader?.('org/1/payment_proof/missing.png', 16), null);
  } finally {
    await fs.rm(scratchRoot, { recursive: true, force: true });
  }
});

test('uploadObject runs plaintext magic-byte check before transformBuffer and stores encrypted bytes in local_db, local, and R2 without plaintext leakage', async () => {
  const scratchRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pgdesk-storage-transform-'));
  const dataKey = generateOrganizationDataKey();
  const plaintextPdf = Buffer.from('%PDF-1.4\n%SECRET_KYC_DOCUMENT_CONTENT\n', 'ascii');
  const plaintextPng = Buffer.concat([VALID_PNG, Buffer.from('SECRET_UPI_RECEIPT_DATA', 'ascii')]);

  try {
    // 1. local_db: even if plaintext base64Data is passed, transformBuffer output overrides contentBase64 and disk bytes
    const localDb = resolveStorageProvider('local_db', { uploadRoot: scratchRoot });
    let transformCalledOnSpoof = false;
    await assert.rejects(
      () =>
        localDb.uploadObject({
          buffer: Buffer.from('<svg>not-a-pdf</svg>'),
          mimeType: 'application/pdf',
          fileName: 'spoof.pdf',
          organizationId: 5,
          category: 'KYC_DOCUMENT',
          transformBuffer: () => {
            transformCalledOnSpoof = true;
            return { buffer: Buffer.from('x') };
          },
        }),
      /does not match/i
    );
    assert.equal(transformCalledOnSpoof, false);

    const savedDb = await localDb.uploadObject({
      buffer: plaintextPdf,
      mimeType: 'application/pdf',
      fileName: 'aadhaar.pdf',
      organizationId: 5,
      category: 'KYC_DOCUMENT',
      base64Data: plaintextPdf.toString('base64'),
      transformBuffer: ({ buffer, storageKey, category }) => ({
        buffer: encryptBinaryEnvelope(buffer, dataKey, {
          organizationId: 5,
          storageKey,
          category,
          keyVersion: 1,
        }),
        contentType: 'application/octet-stream',
      }),
    });

    assert.equal(savedDb.sizeBytes, plaintextPdf.length);
    assert.equal(savedDb.mimeType, 'application/pdf');
    assert.ok(savedDb.contentBase64);
    assert.notEqual(savedDb.contentBase64, plaintextPdf.toString('base64'));
    const dbDecoded = Buffer.from(savedDb.contentBase64!, 'base64');
    assert.equal(isEncryptedEnvelopeBuffer(dbDecoded), true);
    assert.equal(dbDecoded.includes(Buffer.from('SECRET_KYC_DOCUMENT_CONTENT')), false);
    const diskBytes = await localDb.downloadObject(savedDb.storageKey);
    assert.ok(diskBytes);
    assert.deepEqual(diskBytes, dbDecoded);
    assert.deepEqual(
      decryptBinaryEnvelope(diskBytes!, dataKey, {
        organizationId: 5,
        storageKey: savedDb.storageKey,
        category: 'KYC_DOCUMENT',
        expectedKeyVersion: 1,
      }),
      plaintextPdf
    );

    // 2. local: writes ciphertext on disk with contentBase64 = null
    const localDisk = resolveStorageProvider('local', { uploadRoot: scratchRoot });
    const savedDisk = await localDisk.uploadObject({
      buffer: plaintextPng,
      mimeType: 'image/png',
      fileName: 'upi.png',
      organizationId: 5,
      category: 'PAYMENT_PROOF',
      transformBuffer: ({ buffer, storageKey, category }) => ({
        buffer: encryptBinaryEnvelope(buffer, dataKey, {
          organizationId: 5,
          storageKey,
          category,
          keyVersion: 1,
        }),
        contentType: 'application/octet-stream',
      }),
    });
    assert.equal(savedDisk.contentBase64, null);
    assert.equal(savedDisk.sizeBytes, plaintextPng.length);
    const diskOnlyBytes = await localDisk.downloadObject(savedDisk.storageKey);
    assert.ok(diskOnlyBytes && isEncryptedEnvelopeBuffer(diskOnlyBytes));
    assert.equal(diskOnlyBytes!.includes(Buffer.from('SECRET_UPI_RECEIPT_DATA')), false);

    // 3. mocked R2: PutObjectCommand receives ciphertext Body and ContentType: application/octet-stream
    const putCommands: Array<{ key: string; body: Buffer; contentType: string | undefined }> = [];
    const r2 = resolveStorageProvider('r2', {
      env: {
        R2_ACCOUNT_ID: 'acc-1',
        R2_BUCKET_NAME: 'bucket-1',
        R2_ACCESS_KEY_ID: 'k',
        R2_SECRET_ACCESS_KEY: 's',
      },
      createClient: () => ({
        async send(command: unknown) {
          if (command instanceof PutObjectCommand) {
            putCommands.push({
              key: command.input.Key!,
              body: Buffer.from(command.input.Body as Buffer),
              contentType: command.input.ContentType,
            });
            return {};
          }
          throw new Error('Unexpected command');
        },
      }),
    });

    const savedR2 = await r2.uploadObject({
      buffer: plaintextPdf,
      mimeType: 'application/pdf',
      fileName: 'passport.pdf',
      organizationId: 5,
      category: 'KYC_DOCUMENT',
      transformBuffer: ({ buffer, storageKey, category }) => ({
        buffer: encryptBinaryEnvelope(buffer, dataKey, {
          organizationId: 5,
          storageKey,
          category,
          keyVersion: 1,
        }),
        contentType: 'application/octet-stream',
      }),
    });

    assert.equal(putCommands.length, 1);
    assert.equal(putCommands[0].key, savedR2.storageKey);
    assert.equal(putCommands[0].contentType, 'application/octet-stream');
    assert.equal(isEncryptedEnvelopeBuffer(putCommands[0].body), true);
    assert.equal(putCommands[0].body.includes(Buffer.from('SECRET_KYC_DOCUMENT_CONTENT')), false);
    assert.equal(savedR2.mimeType, 'application/pdf');
    assert.equal(savedR2.sizeBytes, plaintextPdf.length);
  } finally {
    await fs.rm(scratchRoot, { recursive: true, force: true });
  }
});

test('canonical ProviderInfo.location distinguishes destinations across local, local_db, r2, s3, and gcs', async () => {
  const scratchRootA = await fs.mkdtemp(path.join(os.tmpdir(), 'pgdesk-loc-a-'));
  const scratchRootB = await fs.mkdtemp(path.join(os.tmpdir(), 'pgdesk-loc-b-'));
  const prevGcsBucket = process.env.GCS_BUCKET;
  const prevGcsEndpoint = process.env.GCS_ENDPOINT;
  const prevGcsEmail = process.env.GCS_CLIENT_EMAIL;
  const prevGcsKey = process.env.GCS_PRIVATE_KEY;

  try {
    // local vs local_db and distinct upload roots
    const localA = resolveStorageProvider('local', { uploadRoot: `${scratchRootA}${path.sep}` });
    const localB = resolveStorageProvider('local', { uploadRoot: scratchRootB });
    const localDbA = resolveStorageProvider('local_db', { uploadRoot: scratchRootA });
    assert.notEqual(getProviderStorageLocation(localA), null);
    assert.notEqual(getProviderStorageLocation(localA), getProviderStorageLocation(localB));
    assert.notEqual(getProviderStorageLocation(localA), getProviderStorageLocation(localDbA));
    assert.equal(localA.getProviderInfo().location, getProviderStorageLocation(localA));

    // r2 normalizes endpoint trailing slash & default port 443, and distinguishes buckets & accounts
    const r2a = resolveStorageProvider('r2', {
      env: {
        R2_ENDPOINT: 'https://ACC-1.r2.cloudflarestorage.com:443/',
        R2_BUCKET_NAME: 'media-bucket',
        R2_ACCESS_KEY_ID: 'k',
        R2_SECRET_ACCESS_KEY: 's',
      },
    });
    const r2aNormalized = resolveStorageProvider('r2', {
      env: {
        R2_ENDPOINT: 'https://acc-1.r2.cloudflarestorage.com',
        R2_BUCKET_NAME: 'media-bucket',
        R2_ACCESS_KEY_ID: 'k',
        R2_SECRET_ACCESS_KEY: 's',
      },
    });
    const r2DifferentBucket = resolveStorageProvider('r2', {
      env: {
        R2_ENDPOINT: 'https://acc-1.r2.cloudflarestorage.com',
        R2_BUCKET_NAME: 'other-bucket',
        R2_ACCESS_KEY_ID: 'k',
        R2_SECRET_ACCESS_KEY: 's',
      },
    });
    assert.equal(
      getProviderStorageLocation(r2a),
      'r2://https://acc-1.r2.cloudflarestorage.com/media-bucket'
    );
    assert.equal(getProviderStorageLocation(r2a), getProviderStorageLocation(r2aNormalized));
    assert.notEqual(getProviderStorageLocation(r2a), getProviderStorageLocation(r2DifferentBucket));

    // s3 includes endpoint, region, and bucket
    const s3Ap = resolveStorageProvider('s3', {
      env: {
        S3_BUCKET: 'pg-files',
        S3_REGION: 'ap-south-1',
        S3_ACCESS_KEY_ID: 'k',
        S3_SECRET_ACCESS_KEY: 's',
      },
    });
    const s3Us = resolveStorageProvider('s3', {
      env: {
        S3_BUCKET: 'pg-files',
        S3_REGION: 'us-east-1',
        S3_ACCESS_KEY_ID: 'k',
        S3_SECRET_ACCESS_KEY: 's',
      },
    });
    assert.equal(
      getProviderStorageLocation(s3Ap),
      's3://https://s3.ap-south-1.amazonaws.com/ap-south-1/pg-files'
    );
    assert.notEqual(getProviderStorageLocation(s3Ap), getProviderStorageLocation(s3Us));

    // gcs includes endpoint and bucket
    process.env.GCS_BUCKET = 'pg-gcs-1';
    process.env.GCS_ENDPOINT = 'https://storage.googleapis.com:443/';
    process.env.GCS_CLIENT_EMAIL = 'svc@example.iam.gserviceaccount.com';
    process.env.GCS_PRIVATE_KEY = 'dummy-key';
    const gcs = resolveStorageProvider('gcs');
    assert.equal(
      getProviderStorageLocation(gcs),
      'gcs://https://storage.googleapis.com/pg-gcs-1'
    );
    assert.notEqual(
      formatCanonicalStorageLocation({
        provider: 'gcs',
        endpoint: 'https://storage.googleapis.com',
        bucket: 'pg-gcs-1',
      }),
      formatCanonicalStorageLocation({
        provider: 'gcs',
        endpoint: 'https://storage.googleapis.com',
        bucket: 'pg-gcs-2',
      })
    );
  } finally {
    if (prevGcsBucket === undefined) delete process.env.GCS_BUCKET;
    else process.env.GCS_BUCKET = prevGcsBucket;
    if (prevGcsEndpoint === undefined) delete process.env.GCS_ENDPOINT;
    else process.env.GCS_ENDPOINT = prevGcsEndpoint;
    if (prevGcsEmail === undefined) delete process.env.GCS_CLIENT_EMAIL;
    else process.env.GCS_CLIENT_EMAIL = prevGcsEmail;
    if (prevGcsKey === undefined) delete process.env.GCS_PRIVATE_KEY;
    else process.env.GCS_PRIVATE_KEY = prevGcsKey;
    await fs.rm(scratchRootA, { recursive: true, force: true });
    await fs.rm(scratchRootB, { recursive: true, force: true });
  }
});

test('LocalDiskAndDbStorageProvider.deleteObject rejects unsafe keys, handles missing ENOENT as false, and S3 deleteObject attaches an AbortSignal', async () => {
  const scratchRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pgdesk-del-safety-'));
  try {
    const localDb = resolveStorageProvider('local_db', { uploadRoot: scratchRoot });
    await assert.rejects(() => localDb.deleteObject('../outside.png'), /Invalid storage key/i);
    await assert.rejects(() => localDb.deleteObject(''), /Invalid storage key/i);
    assert.equal(await localDb.deleteObject('org/1/missing.png'), false);

    const saved = await localDb.uploadObject({
      buffer: VALID_PNG,
      mimeType: 'image/png',
      fileName: 'present.png',
      organizationId: 1,
      category: 'COMPLAINT_PHOTO',
    });
    assert.equal(await localDb.deleteObject(saved.storageKey), true);
    assert.equal(await localDb.deleteObject(saved.storageKey), false);

    let receivedSignal: AbortSignal | undefined;
    const s3 = resolveStorageProvider('s3', {
      env: {
        S3_BUCKET: 'pg-files',
        S3_REGION: 'ap-south-1',
        S3_ACCESS_KEY_ID: 'k',
        S3_SECRET_ACCESS_KEY: 's',
      },
      createClient: () => ({
        async send(command: unknown, options?: { abortSignal?: AbortSignal }) {
          if (command instanceof DeleteObjectCommand) {
            receivedSignal = options?.abortSignal;
            return {};
          }
          throw new Error('Unexpected command');
        },
      }),
    });
    assert.equal(await s3.deleteObject('org/1/other/item.png'), true);
    assert.ok(receivedSignal instanceof AbortSignal);
  } finally {
    await fs.rm(scratchRoot, { recursive: true, force: true });
  }
});
