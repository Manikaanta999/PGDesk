import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express, { type NextFunction, type Response } from 'express';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import {
  createEncryptionKeyring,
  encryptBinaryEnvelope,
  isEncryptedEnvelopeBuffer,
  type EncryptionKeyring,
} from '../../lib/encryption.ts';
import type { SubscriptionSnapshot } from '../../lib/subscriptionPolicy.ts';
import type { AuthRequest, AuthUser } from '../../middleware/auth.ts';
import { resolveStorageProvider, type StorageProvider } from '../../lib/storage.ts';
import type { LinkedAccessRecord, UploadedFileRecord } from './files.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'files_http_test_unused';
process.env.SQL_USER = 'files_http_test_unused';
process.env.SQL_PASSWORD = 'files_http_test_unused';

const [
  { createRequireActiveSubscription },
  {
    createFilesRouter,
    cleanupExpiredUploads,
    DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY,
    FILE_DELETE_FAST_ATTEMPTS,
    filesRouter,
    findReferencedFileIds,
    getFileDeleteRetrySchedule,
    hasActiveFileReferences,
  },
  { createCronRouter },
  { operationsRouter },
  { createInMemoryOrganizationKeyStore },
  { hashToken },
  {
    assertNoStaleIntegrationFixtures,
    buildIntegrationOrgSlug,
    buildStageBCursorKeyForRun,
    buildStaleBucketLookupCandidates,
    collectRunRateLimitCleanupIdentifiers,
    extractRunNonceFromOrgSlug,
    hashRateLimitBucketKey,
  },
] = await Promise.all([
  import('../../middleware/subscription.ts'),
  import('./files.ts'),
  import('./cron.ts'),
  import('./operations.ts'),
  import('../fileEncryption.ts'),
  import('../../lib/security.ts'),
  import('./filesIntegrationIsolation.ts'),
]);

const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n', 'ascii');
const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const DEFAULT_TEST_R2_LOCATION = 'r2://https://acc-test.r2.cloudflarestorage.com/pgmantra-test';

function startServer(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0);
    server.once('listening', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Invalid test server address'));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
    server.once('error', reject);
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

function wrapStorageProvider(
  base: StorageProvider,
  overrides: Partial<StorageProvider>
): StorageProvider {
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

function createInMemoryR2Provider(): {
  provider: StorageProvider;
  objects: Map<string, { body: Buffer; contentType: string }>;
  deleteCalls: string[];
} {
  const objects = new Map<string, { body: Buffer; contentType: string }>();
  const deleteCalls: string[] = [];

  const provider = resolveStorageProvider('r2', {
    env: {
      R2_ACCOUNT_ID: 'acc-test',
      R2_BUCKET_NAME: 'pgmantra-test',
      R2_ACCESS_KEY_ID: 'test-key-id',
      R2_SECRET_ACCESS_KEY: 'test-secret-key',
      R2_PUBLIC_BASE_URL: 'https://public-cdn.pgmantra.invalid',
    },
    createClient: () => ({
      async send(command: unknown) {
        if (command instanceof PutObjectCommand) {
          objects.set(command.input.Key!, {
            body: Buffer.from(command.input.Body as Buffer),
            contentType: command.input.ContentType || 'application/octet-stream',
          });
          return {};
        }
        if (command instanceof HeadObjectCommand) {
          const item = objects.get(command.input.Key!);
          if (!item) {
            throw Object.assign(new Error('NotFound'), {
              name: 'NotFound',
              $metadata: { httpStatusCode: 404 },
            });
          }
          return { ContentLength: item.body.length, ContentType: item.contentType };
        }
        if (command instanceof GetObjectCommand) {
          const item = objects.get(command.input.Key!);
          if (!item) {
            throw Object.assign(new Error('NoSuchKey'), {
              name: 'NoSuchKey',
              $metadata: { httpStatusCode: 404 },
            });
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
          deleteCalls.push(command.input.Key!);
          const existed = objects.delete(command.input.Key!);
          if (!existed) {
            throw Object.assign(new Error('NoSuchKey'), {
              name: 'NoSuchKey',
              $metadata: { httpStatusCode: 404 },
            });
          }
          return {};
        }
        throw new Error('Unsupported command');
      },
    }),
    presign: async (_client, command, opts) => {
      const op = command instanceof PutObjectCommand ? 'put' : 'get';
      return `https://signed-r2.pgmantra.invalid/${op}/${encodeURIComponent(command.input.Key!)}?expires=${opts.expiresIn}`;
    },
  });

  return { provider, objects, deleteCalls };
}

function makeTestKeyring(versions: string[] = ['k1'], activeVersion = versions[0]): EncryptionKeyring {
  const keys = Object.fromEntries(
    versions.map((v) => [v, crypto.randomBytes(32).toString('base64url')])
  );
  return createEncryptionKeyring(JSON.stringify(keys), activeVersion);
}

function createMemoryFileHarness(initialProvider: StorageProvider) {
  let activeProvider = initialProvider;
  let now = new Date('2026-11-26T12:00:00.000Z');
  let nextId = 1;
  let allowUploads = true;
  let activeKeyring: EncryptionKeyring = makeTestKeyring(['k1'], 'k1');
  let keyringLoader: () => EncryptionKeyring = () => activeKeyring;
  const keyStore = createInMemoryOrganizationKeyStore();
  const files: UploadedFileRecord[] = [];
  const auditLogs: Array<{ action: string; entityId: string | number; userId: number }> = [];
  const linkedMap = new Map<number, LinkedAccessRecord[]>();

  const users = new Map<string, AuthUser>([
    [
      'owner1',
      { id: 10, organizationId: 1, name: 'Owner 1', email: 'o1@test.local', phone: null, role: 'OWNER', assignedPropertyIds: [] },
    ],
    [
      'manager1',
      { id: 11, organizationId: 1, name: 'Mgr 1', email: 'm1@test.local', phone: null, role: 'MANAGER', assignedPropertyIds: [100], organizationPropertyIds: [100, 101] },
    ],
    [
      'manager2',
      { id: 14, organizationId: 1, name: 'Mgr 2', email: 'm2@test.local', phone: null, role: 'MANAGER', assignedPropertyIds: [101], organizationPropertyIds: [100, 101] },
    ],
    [
      'tenant1',
      { id: 12, organizationId: 1, name: 'Tenant 1', email: 't1@test.local', phone: null, role: 'TENANT', assignedPropertyIds: [100] },
    ],
    [
      'tenant2',
      { id: 13, organizationId: 1, name: 'Tenant 2', email: 't2@test.local', phone: null, role: 'TENANT', assignedPropertyIds: [101] },
    ],
    [
      'owner2',
      { id: 20, organizationId: 2, name: 'Owner 2', email: 'o2@test.local', phone: null, role: 'OWNER', assignedPropertyIds: [] },
    ],
  ]);

  let subscriptionsEnabled = false;
  const orgSubs = new Map<number, SubscriptionSnapshot>([
    [1, { subscriptionStatus: 'ACTIVE', trialStartedAt: null, trialEndsAt: null, pilotEntitlement: false }],
    [2, { subscriptionStatus: 'SUSPENDED', trialStartedAt: null, trialEndsAt: null, pilotEntitlement: false }],
  ]);

  const activeSubMiddleware = createRequireActiveSubscription({
    isEnabled: () => subscriptionsEnabled,
    loadOrganization: async (orgId) => orgSubs.get(orgId) ?? null,
  });

  const router = createFilesRouter({
    authMiddleware: (req: AuthRequest, res: Response, next: NextFunction) => {
      const key = String(req.headers['x-test-user'] || '');
      const u = users.get(key);
      if (!u) return res.status(401).json({ error: 'Authentication required' });
      req.user = u;
      return next();
    },
    subscriptionMiddleware: (req: AuthRequest, res: Response, next: NextFunction) => {
      if (req.user?.role === 'TENANT') return next();
      return activeSubMiddleware(req, res, next);
    },
    storage: () => activeProvider,
    now: () => now,
    checkUploadRateLimit: () => allowUploads,
    loadKeyring: () => keyringLoader(),
    keyStore,
    insertUploadedFile: async (values) => {
      const record: UploadedFileRecord = {
        id: nextId++,
        organizationId: values.organizationId,
        ownerUserId: values.ownerUserId ?? null,
        tenantId: values.tenantId ?? null,
        fileName: values.fileName,
        mimeType: values.mimeType,
        sizeBytes: values.sizeBytes,
        storageKey: values.storageKey,
        provider: values.provider ?? 'local_db',
        storageLocation: values.storageLocation ?? null,
        externalUrl: values.externalUrl ?? null,
        contentBase64: values.contentBase64 ?? null,
        isPrivate: values.isPrivate ?? true,
        status: values.status ?? 'READY',
        category: values.category ?? 'OTHER',
        encryptionVersion: values.encryptionVersion ?? 0,
        encryptionKeyVersion: values.encryptionKeyVersion ?? null,
        expiresAt: values.expiresAt ?? null,
        deleteAttempts: values.deleteAttempts ?? 0,
        nextDeleteAttemptAt: values.nextDeleteAttemptAt ?? null,
        lastDeleteError: values.lastDeleteError ?? null,
        deleteClaimToken: values.deleteClaimToken ?? null,
        deleteRequestedAt: values.deleteRequestedAt ?? null,
        deletedAt: values.deletedAt ?? null,
        createdAt: now,
      };
      files.push(record);
      return record;
    },
    findUploadedFileById: async ({ id, organizationId, includeDeleted }) => {
      return (
        files.find(
          (f) =>
            f.id === id &&
            f.organizationId === organizationId &&
            (includeDeleted || f.status === 'PENDING_UPLOAD' || f.status === 'READY')
        ) ?? null
      );
    },
    updateUploadedFile: async ({
      id,
      organizationId,
      expectedStatus,
      expectedClaimToken,
      requireDeletableForTenant,
      set,
    }) => {
      const target = files.find((f) => f.id === id && f.organizationId === organizationId);
      if (!target) return null;
      if (expectedStatus !== undefined && target.status !== expectedStatus) return null;
      if (expectedClaimToken !== undefined) {
        const matches =
          expectedClaimToken === null
            ? target.deleteClaimToken === null
            : target.deleteClaimToken === expectedClaimToken;
        if (!matches) return null;
      }
      if (requireDeletableForTenant && target.tenantId !== null && target.status !== 'PENDING_UPLOAD') {
        return null;
      }
      Object.assign(target, set);
      return target;
    },
    findLinkedAccessRecords: async ({ file }) => linkedMap.get(file.id) ?? [],
    recordAudit: async ({ action, entityId, user }) => {
      auditLogs.push({ action, entityId, userId: user.id });
    },
  });

  return {
    router,
    files,
    auditLogs,
    linkedMap,
    orgSubs,
    keyStore,
    getKeyring() {
      return activeKeyring;
    },
    setKeyring(ring: EncryptionKeyring) {
      activeKeyring = ring;
      keyringLoader = () => activeKeyring;
    },
    setLoadKeyring(fn: () => EncryptionKeyring) {
      keyringLoader = fn;
    },
    setProvider(p: StorageProvider) {
      activeProvider = p;
    },
    setNow(d: Date) {
      now = d;
    },
    setSubscriptionsEnabled(flag: boolean) {
      subscriptionsEnabled = flag;
    },
    setAllowUploads(flag: boolean) {
      allowUploads = flag;
    },
  };
}

test('operationsRouter no longer hosts /files/upload or /files/:id and filesRouter exposes all M2 endpoints', () => {
  const opPaths = operationsRouter.stack
    .filter((l: { route?: { path?: string } }) => Boolean(l.route?.path))
    .map((l: { route?: { path?: string } }) => l.route!.path!);
  assert.equal(opPaths.includes('/files/upload'), false);
  assert.equal(opPaths.includes('/files/:id'), false);

  const fileRoutes = filesRouter.stack
    .filter((l: { route?: { path?: string; methods?: Record<string, boolean> } }) => Boolean(l.route?.path))
    .map((l: { route?: { path?: string; methods?: Record<string, boolean> } }) => ({
      path: l.route!.path!,
      methods: Object.keys(l.route!.methods || {}),
    }));
  assert.ok(fileRoutes.some((r) => r.path === '/upload' && r.methods.includes('post')));
  assert.ok(fileRoutes.some((r) => r.path === '/presign' && r.methods.includes('post')));
  assert.ok(fileRoutes.some((r) => r.path === '/confirm' && r.methods.includes('post')));
  assert.ok(fileRoutes.some((r) => r.path === '/:id' && r.methods.includes('get')));
  assert.ok(fileRoutes.some((r) => r.path === '/:id' && r.methods.includes('delete')));
});

test('unauthenticated requests to real filesRouter return 401 across all endpoints', async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/files', filesRouter);

  const { server, baseUrl } = await startServer(app);
  try {
    const endpoints: Array<{ method: string; path: string; body?: unknown }> = [
      { method: 'POST', path: '/api/files/upload', body: {} },
      { method: 'POST', path: '/api/files/presign', body: {} },
      { method: 'POST', path: '/api/files/confirm', body: { fileId: 1 } },
      { method: 'GET', path: '/api/files/1' },
      { method: 'DELETE', path: '/api/files/1' },
    ];
    for (const ep of endpoints) {
      const res = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: { 'Content-Type': 'application/json' },
        ...(ep.body ? { body: JSON.stringify(ep.body) } : {}),
      });
      assert.equal(res.status, 401, `Expected 401 for ${ep.method} ${ep.path}`);
    }
  } finally {
    await closeServer(server);
  }
});

test('full R2 presign -> PUT -> confirm -> GET (302 / ?format=json / ?stream=1) -> DELETE lifecycle & authorization', async () => {
  const r2 = createInMemoryR2Provider();
  const harness = createMemoryFileHarness(r2.provider);

  const app = express();
  app.use(express.json());
  app.use('/api/files', harness.router);

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Direct upload validation checks: MIME/ext mismatch, magic-byte spoofing, invalid category
    const badExtRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({
        fileName: 'id.png',
        mimeType: 'image/jpeg',
        category: 'KYC_DOCUMENT',
        base64Data: VALID_JPEG.toString('base64'),
      }),
    });
    assert.equal(badExtRes.status, 400);

    const badMagicRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({
        fileName: 'spoof.png',
        mimeType: 'image/png',
        category: 'PAYMENT_PROOF',
        base64Data: Buffer.from('<script>alert(1)</script>').toString('base64'),
      }),
    });
    assert.equal(badMagicRes.status, 400);

    const badCatRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({
        fileName: 'ok.png',
        mimeType: 'image/png',
        category: 'INVALID_CAT',
        base64Data: VALID_PNG.toString('base64'),
      }),
    });
    assert.equal(badCatRes.status, 400);

    // 2. Presign creates PENDING_UPLOAD with org-scoped key (non-private category)
    const presignRes = await fetch(`${baseUrl}/api/files/presign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({
        fileName: 'complaint.png',
        mimeType: 'image/png',
        sizeBytes: VALID_PNG.length,
        category: 'COMPLAINT_PHOTO',
      }),
    });
    assert.equal(presignRes.status, 201);
    const presignBody = await presignRes.json();
    assert.equal(presignBody.method, 'PUT');
    assert.equal(presignBody.headers['Content-Type'], 'image/png');
    assert.match(presignBody.key, /^org\/1\/complaint_photo\/[0-9a-f-]+-complaint\.png$/);
    assert.ok(presignBody.uploadUrl.startsWith('https://signed-r2.pgmantra.invalid/put/'));

    // PENDING_UPLOAD cannot be downloaded via GET /:id
    const pendingGet = await fetch(`${baseUrl}/api/files/${presignBody.fileId}`, {
      headers: { 'x-test-user': 'owner1' },
      redirect: 'manual',
    });
    assert.equal(pendingGet.status, 404);

    // Confirm before uploading object to R2 returns 400
    const confirmMissing = await fetch(`${baseUrl}/api/files/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({ fileId: presignBody.fileId }),
    });
    assert.equal(confirmMissing.status, 400);

    // Simulate direct PUT to R2
    r2.objects.set(presignBody.key, { body: VALID_PNG, contentType: 'image/png' });

    // Non-owner other tenant cannot confirm owner's upload
    const confirmForbidden = await fetch(`${baseUrl}/api/files/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'tenant1' },
      body: JSON.stringify({ fileId: presignBody.fileId }),
    });
    assert.equal(confirmForbidden.status, 403);

    // Confirm succeeds and transitions to READY
    const confirmOk = await fetch(`${baseUrl}/api/files/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({ fileId: presignBody.fileId }),
    });
    assert.equal(confirmOk.status, 200);
    const confirmedJson = await confirmOk.json();
    assert.equal(confirmedJson.file.status, 'READY');
    assert.equal(confirmedJson.file.url, `/api/files/${presignBody.fileId}`);

    // Idempotent confirm returns 200
    const confirmAgain = await fetch(`${baseUrl}/api/files/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({ fileId: presignBody.fileId }),
    });
    assert.equal(confirmAgain.status, 200);

    // Link file to tenant1 on unassigned property 101 first -> manager1 (assigned [100]) gets 403!
    const fileRecord = harness.files.find((f) => f.id === presignBody.fileId)!;
    fileRecord.tenantId = 500;
    harness.linkedMap.set(fileRecord.id, [{ userId: 12, propertyId: 101 }]);

    const mgrUnassignedGet = await fetch(`${baseUrl}/api/files/${fileRecord.id}`, {
      headers: { 'x-test-user': 'manager1' },
      redirect: 'manual',
    });
    assert.equal(mgrUnassignedGet.status, 403);

    // Cross-tenant (tenant2) gets 403; cross-org (owner2) gets 404
    const crossTenantGet = await fetch(`${baseUrl}/api/files/${fileRecord.id}`, {
      headers: { 'x-test-user': 'tenant2' },
      redirect: 'manual',
    });
    assert.equal(crossTenantGet.status, 403);

    const crossOrgGet = await fetch(`${baseUrl}/api/files/${fileRecord.id}`, {
      headers: { 'x-test-user': 'owner2' },
      redirect: 'manual',
    });
    assert.equal(crossOrgGet.status, 404);

    // Owning tenant (tenant1) gets 302 redirect to presigned URL for non-private files (never R2_PUBLIC_BASE_URL!)
    const tenantRedirect = await fetch(`${baseUrl}/api/files/${fileRecord.id}`, {
      headers: { 'x-test-user': 'tenant1' },
      redirect: 'manual',
    });
    assert.equal(tenantRedirect.status, 302);
    const location = tenantRedirect.headers.get('location') || '';
    assert.ok(location.startsWith('https://signed-r2.pgmantra.invalid/get/'));
    assert.equal(location.includes('public-cdn.pgmantra.invalid'), false);

    // ?format=json returns signed URL metadata
    const jsonAccess = await fetch(`${baseUrl}/api/files/${fileRecord.id}?format=json`, {
      headers: { 'x-test-user': 'owner1' },
    });
    assert.equal(jsonAccess.status, 200);
    const jsonAccessBody = await jsonAccess.json();
    assert.equal(jsonAccessBody.mode, 'redirect');
    assert.ok(jsonAccessBody.url.startsWith('https://signed-r2.pgmantra.invalid/get/'));
    assert.equal(jsonAccessBody.mimeType, 'image/png');

    // ?stream=1 streams bytes directly with security headers
    const streamAccess = await fetch(`${baseUrl}/api/files/${fileRecord.id}?stream=1`, {
      headers: { 'x-test-user': 'owner1' },
    });
    assert.equal(streamAccess.status, 200);
    assert.equal(streamAccess.headers.get('content-type'), 'image/png');
    assert.equal(streamAccess.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(streamAccess.headers.get('cache-control'), 'private, max-age=300');
    assert.deepEqual(Buffer.from(await streamAccess.arrayBuffer()), VALID_PNG);

    // DELETE ownership & audit
    const deleteCrossTenant = await fetch(`${baseUrl}/api/files/${fileRecord.id}`, {
      method: 'DELETE',
      headers: { 'x-test-user': 'tenant2' },
    });
    assert.equal(deleteCrossTenant.status, 403);

    const deleteOk = await fetch(`${baseUrl}/api/files/${fileRecord.id}`, {
      method: 'DELETE',
      headers: { 'x-test-user': 'owner1' },
    });
    assert.equal(deleteOk.status, 200);
    assert.equal(r2.objects.has(fileRecord.storageKey), false);
    assert.equal(fileRecord.status, 'DELETED');
    assert.ok(harness.auditLogs.some((a) => a.action === 'FILE_DELETED' && a.entityId === fileRecord.id));

    // Deleted file returns 404 on GET
    const getDeleted = await fetch(`${baseUrl}/api/files/${fileRecord.id}`, {
      headers: { 'x-test-user': 'owner1' },
    });
    assert.equal(getDeleted.status, 404);

    // Rate limit enforcement returns 429 on /upload and /presign
    harness.setAllowUploads(false);
    const rateLimitedUpload = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({
        fileName: 'ok.png',
        mimeType: 'image/png',
        category: 'PAYMENT_PROOF',
        base64Data: VALID_PNG.toString('base64'),
      }),
    });
    assert.equal(rateLimitedUpload.status, 429);

    const rateLimitedPresign = await fetch(`${baseUrl}/api/files/presign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({
        fileName: 'ok.png',
        mimeType: 'image/png',
        sizeBytes: VALID_PNG.length,
        category: 'COMPLAINT_PHOTO',
      }),
    });
    assert.equal(rateLimitedPresign.status, 429);
    harness.setAllowUploads(true);
  } finally {
    await closeServer(server);
  }
});

test('local_db fallback returns 501 on /presign, supports /upload + ?format=json stream, and enforces tenant/subscription rules', async () => {
  const scratchRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pgdesk-files-localdb-'));
  const localProvider = resolveStorageProvider('local_db', { uploadRoot: scratchRoot });

  const harness = createMemoryFileHarness(localProvider);
  const app = express();
  app.use(express.json());
  app.use('/api/files', harness.router);

  const { server, baseUrl } = await startServer(app);
  try {
    // local_db /presign returns 501 fallback: true for non-private categories too
    const presignRes = await fetch(`${baseUrl}/api/files/presign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({
        fileName: 'proof.png',
        mimeType: 'image/png',
        sizeBytes: VALID_PNG.length,
        category: 'COMPLAINT_PHOTO',
      }),
    });
    assert.equal(presignRes.status, 501);
    assert.equal((await presignRes.json()).fallback, true);

    // Tenant uploads unattached READY file -> succeeds even when org is SUSPENDED and SUBSCRIPTIONS_ENABLED=true!
    harness.setSubscriptionsEnabled(true);
    harness.orgSubs.set(1, {
      subscriptionStatus: 'SUSPENDED',
      trialStartedAt: null,
      trialEndsAt: null,
      pilotEntitlement: false,
    });

    const ownerBlockedRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({
        fileName: 'owner.png',
        mimeType: 'image/png',
        category: 'PROFILE_AVATAR',
        base64Data: VALID_PNG.toString('base64'),
      }),
    });
    assert.equal(ownerBlockedRes.status, 402);
    assert.equal((await ownerBlockedRes.json()).code, 'SUBSCRIPTION_REQUIRED');

    const tenantUploadRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'tenant1' },
      body: JSON.stringify({
        fileName: 'kyc.png',
        mimeType: 'image/png',
        category: 'KYC_DOCUMENT',
        base64Data: VALID_PNG.toString('base64'),
      }),
    });
    assert.equal(tenantUploadRes.status, 201);
    const uploaded = (await tenantUploadRes.json()).file;
    assert.equal(uploaded.status, 'READY');

    // ?format=json in local_db returns mode: 'stream', url: null
    const jsonMeta = await fetch(`${baseUrl}/api/files/${uploaded.id}?format=json`, {
      headers: { 'x-test-user': 'tenant1' },
    });
    assert.equal(jsonMeta.status, 200);
    assert.deepEqual(await jsonMeta.json(), {
      mode: 'stream',
      url: null,
      fileName: 'kyc.png',
      mimeType: 'image/png',
    });

    // Once attached to a tenant record, TENANT cannot delete it (403)
    const row = harness.files.find((f) => f.id === uploaded.id)!;
    row.tenantId = 77;
    const deleteAttachedRes = await fetch(`${baseUrl}/api/files/${uploaded.id}`, {
      method: 'DELETE',
      headers: { 'x-test-user': 'tenant1' },
    });
    assert.equal(deleteAttachedRes.status, 403);

    // Unattached READY upload by tenant CAN be deleted by that tenant
    const tenantUpload2Res = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'tenant1' },
      body: JSON.stringify({
        fileName: 'cancel.png',
        mimeType: 'image/png',
        category: 'PAYMENT_PROOF',
        base64Data: VALID_PNG.toString('base64'),
      }),
    });
    assert.equal(tenantUpload2Res.status, 201);
    const uploaded2 = (await tenantUpload2Res.json()).file;
    const deleteUnattachedRes = await fetch(`${baseUrl}/api/files/${uploaded2.id}`, {
      method: 'DELETE',
      headers: { 'x-test-user': 'tenant1' },
    });
    assert.equal(deleteUnattachedRes.status, 200);
  } finally {
    await closeServer(server);
    await fs.rm(scratchRoot, { recursive: true, force: true });
  }
});

test('confirm returns 410 on expired PENDING_UPLOAD and cleanupExpiredUploads / cron endpoint clean only expired pending uploads', async () => {
  const r2 = createInMemoryR2Provider();
  const harness = createMemoryFileHarness(r2.provider);

  const app = express();
  app.use(express.json());
  app.use('/api/files', harness.router);
  app.use(
    '/api/cron',
    createCronRouter({
      verifySecret: (auth) => auth === 'Bearer test-cron-secret',
      cleanupUploads: () =>
        cleanupExpiredUploads({
          storage: r2.provider,
          now: () => new Date('2026-11-26T12:20:00.000Z'),
          findExpiredPendingFiles: async (cutoff) =>
            harness.files.filter(
              (f) => f.status === 'PENDING_UPLOAD' && f.expiresAt !== null && f.expiresAt < cutoff
            ),
          markFileDeleted: async (fileId) => {
            const target = harness.files.find((f) => f.id === fileId);
            if (target) {
              target.status = 'DELETED';
              target.contentBase64 = null;
            }
          },
        }),
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // Presign two non-private files at T=12:00 (expiresAt=12:15)
    const p1 = await (
      await fetch(`${baseUrl}/api/files/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
        body: JSON.stringify({
          fileName: 'expired-confirm.png',
          mimeType: 'image/png',
          sizeBytes: VALID_PNG.length,
          category: 'PROPERTY_IMAGE',
        }),
      })
    ).json();
    r2.objects.set(p1.key, { body: VALID_PNG, contentType: 'image/png' });

    const p2 = await (
      await fetch(`${baseUrl}/api/files/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
        body: JSON.stringify({
          fileName: 'abandoned.png',
          mimeType: 'image/png',
          sizeBytes: VALID_PNG.length,
          category: 'COMPLAINT_PHOTO',
        }),
      })
    ).json();
    r2.objects.set(p2.key, { body: VALID_PNG, contentType: 'image/png' });

    // Advance clock to T=12:16 -> p1 confirm returns 410 and deletes object
    harness.setNow(new Date('2026-11-26T12:16:00.000Z'));
    const expiredConfirm = await fetch(`${baseUrl}/api/files/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({ fileId: p1.fileId }),
    });
    assert.equal(expiredConfirm.status, 410);
    assert.equal(r2.objects.has(p1.key), false);

    // Presign fresh p3 at T=12:16 (expiresAt=12:31) and create a READY file
    const p3 = await (
      await fetch(`${baseUrl}/api/files/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
        body: JSON.stringify({
          fileName: 'fresh-pending.png',
          mimeType: 'image/png',
          sizeBytes: VALID_PNG.length,
          category: 'COMPLAINT_PHOTO',
        }),
      })
    ).json();
    r2.objects.set(p3.key, { body: VALID_PNG, contentType: 'image/png' });

    // Cron requires valid secret
    const unauthCron = await fetch(`${baseUrl}/api/cron/cleanup-uploads`, { method: 'POST' });
    assert.equal(unauthCron.status, 401);

    // At T=12:20, cron cleans p2 (expired at 12:15), preserves p3 (expires at 12:31)
    const okCron = await fetch(`${baseUrl}/api/cron/cleanup-uploads`, {
      method: 'POST',
      headers: { Authorization: 'Bearer test-cron-secret' },
    });
    assert.equal(okCron.status, 200);
    assert.deepEqual(await okCron.json(), {
      ok: true,
      cleanedCount: 1,
      pendingRetryCount: 0,
      stuckCount: 0,
      unknownLocationCount: 0,
      locationMismatchCount: 0,
      providerUnavailableCount: 0,
    });
    assert.equal(harness.files.find((f) => f.id === p2.fileId)?.status, 'DELETED');
    assert.equal(r2.objects.has(p2.key), false);
    assert.equal(harness.files.find((f) => f.id === p3.fileId)?.status, 'PENDING_UPLOAD');
    assert.equal(r2.objects.has(p3.key), true);
  } finally {
    await closeServer(server);
  }
});

test('async checkUploadRateLimit returning Promise<false> blocks /upload and /presign with 429', async () => {
  const r2 = createInMemoryR2Provider();
  const baseHarness = createMemoryFileHarness(r2.provider);
  const asyncRateLimitedRouter = createFilesRouter({
    authMiddleware: (req: AuthRequest, _res: Response, next: NextFunction) => {
      req.user = {
        id: 10,
        organizationId: 1,
        name: 'Owner 1',
        email: 'o1@test.local',
        phone: null,
        role: 'OWNER',
        assignedPropertyIds: [],
      };
      next();
    },
    subscriptionMiddleware: (_req, _res, next) => next(),
    storage: () => r2.provider,
    checkUploadRateLimit: async () => false,
    insertUploadedFile: async (values) => {
      const record: UploadedFileRecord = {
        id: baseHarness.files.length + 1,
        organizationId: values.organizationId,
        ownerUserId: values.ownerUserId ?? null,
        tenantId: values.tenantId ?? null,
        fileName: values.fileName,
        mimeType: values.mimeType,
        sizeBytes: values.sizeBytes,
        storageKey: values.storageKey,
        provider: values.provider ?? 'r2',
        storageLocation: values.storageLocation ?? DEFAULT_TEST_R2_LOCATION,
        externalUrl: values.externalUrl ?? null,
        contentBase64: values.contentBase64 ?? null,
        isPrivate: values.isPrivate ?? true,
        status: values.status ?? 'READY',
        category: values.category ?? 'OTHER',
        encryptionVersion: values.encryptionVersion ?? 0,
        encryptionKeyVersion: values.encryptionKeyVersion ?? null,
        expiresAt: values.expiresAt ?? null,
        deleteAttempts: values.deleteAttempts ?? 0,
        nextDeleteAttemptAt: values.nextDeleteAttemptAt ?? null,
        lastDeleteError: values.lastDeleteError ?? null,
        deleteClaimToken: values.deleteClaimToken ?? null,
        deleteRequestedAt: values.deleteRequestedAt ?? null,
        deletedAt: values.deletedAt ?? null,
        createdAt: new Date(),
      };
      baseHarness.files.push(record);
      return record;
    },
  });

  const app = express();
  app.use(express.json());
  app.use('/api/files', asyncRateLimitedRouter);

  const { server, baseUrl } = await startServer(app);
  try {
    const uploadRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'ok.png',
        mimeType: 'image/png',
        category: 'PAYMENT_PROOF',
        base64Data: VALID_PNG.toString('base64'),
      }),
    });
    assert.equal(uploadRes.status, 429);

    const presignRes = await fetch(`${baseUrl}/api/files/presign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'ok.png',
        mimeType: 'image/png',
        sizeBytes: VALID_PNG.length,
        category: 'COMPLAINT_PHOTO',
      }),
    });
    assert.equal(presignRes.status, 429);
    assert.equal(baseHarness.files.length, 0);
  } finally {
    await closeServer(server);
  }
});

test('POST /confirm rejects mismatched Content-Type and spoofed magic bytes, cleaning up storage and DB', async () => {
  const r2 = createInMemoryR2Provider();
  const harness = createMemoryFileHarness(r2.provider);

  const app = express();
  app.use(express.json());
  app.use('/api/files', harness.router);

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Mismatched Content-Type (text/html uploaded to image/png presign)
    const p1 = await (
      await fetch(`${baseUrl}/api/files/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
        body: JSON.stringify({
          fileName: 'complaint.png',
          mimeType: 'image/png',
          sizeBytes: 25,
          category: 'COMPLAINT_PHOTO',
        }),
      })
    ).json();
    r2.objects.set(p1.key, {
      body: Buffer.from('<script>alert(1)</script>'),
      contentType: 'text/html; charset=utf-8',
    });

    const confirmBadMime = await fetch(`${baseUrl}/api/files/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({ fileId: p1.fileId }),
    });
    assert.equal(confirmBadMime.status, 400);
    assert.equal(r2.objects.has(p1.key), false);
    assert.equal(harness.files.find((f) => f.id === p1.fileId)?.status, 'DELETED');

    // 2. Spoofed payload with matching image/png Content-Type but non-PNG bytes
    const p2 = await (
      await fetch(`${baseUrl}/api/files/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
        body: JSON.stringify({
          fileName: 'spoof.png',
          mimeType: 'image/png',
          sizeBytes: 25,
          category: 'PROPERTY_IMAGE',
        }),
      })
    ).json();
    r2.objects.set(p2.key, {
      body: Buffer.from('<script>alert(1)</script>'),
      contentType: 'image/png',
    });

    const confirmBadMagic = await fetch(`${baseUrl}/api/files/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({ fileId: p2.fileId }),
    });
    assert.equal(confirmBadMagic.status, 400);
    assert.equal(r2.objects.has(p2.key), false);
    assert.equal(harness.files.find((f) => f.id === p2.fileId)?.status, 'DELETED');
  } finally {
    await closeServer(server);
  }
});

test('POST /confirm vs DELETE race returns 409 without resurrecting DELETED row, and tenant DELETE respects atomic attachment guard', async () => {
  const r2 = createInMemoryR2Provider();
  const baseHarness = createMemoryFileHarness(r2.provider);

  let triggerConcurrentDeleteOnExists = false;
  let concurrentDeleteDone = false;
  const racingProvider: StorageProvider = {
    providerName: r2.provider.providerName,
    getProviderInfo: () => r2.provider.getProviderInfo(),
    uploadObject: (params) => r2.provider.uploadObject(params),
    downloadObject: (key, b64) => r2.provider.downloadObject(key, b64),
    readObjectHeader: (key, maxBytes) => r2.provider.readObjectHeader!(key, maxBytes),
    deleteObject: (key) => r2.provider.deleteObject(key),
    getPresignedUploadUrl: (params) => r2.provider.getPresignedUploadUrl(params),
    getPresignedDownloadUrl: (key, exp) => r2.provider.getPresignedDownloadUrl(key, exp),
    saveBase64File: (params) => r2.provider.saveBase64File(params),
    readFileBuffer: (key, b64) => r2.provider.readFileBuffer(key, b64),
    objectExists: async (key) => {
      const head = await r2.provider.objectExists(key);
      if (triggerConcurrentDeleteOnExists && !concurrentDeleteDone) {
        concurrentDeleteDone = true;
        // Simulate DELETE /api/files/:id completing after HeadObject read { exists: true }
        await r2.provider.deleteObject(key);
        const row = baseHarness.files.find((f) => f.storageKey === key);
        if (row) {
          row.status = 'DELETED';
          row.contentBase64 = null;
        }
      }
      return head;
    },
  };
  baseHarness.setProvider(racingProvider);

  const app = express();
  app.use(express.json());
  app.use('/api/files', baseHarness.router);

  const { server, baseUrl } = await startServer(app);
  try {
    const presignRes = await fetch(`${baseUrl}/api/files/presign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({
        fileName: 'race.png',
        mimeType: 'image/png',
        sizeBytes: VALID_PNG.length,
        category: 'COMPLAINT_PHOTO',
      }),
    });
    assert.equal(presignRes.status, 201);
    const presignBody = await presignRes.json();
    r2.objects.set(presignBody.key, { body: VALID_PNG, contentType: 'image/png' });

    triggerConcurrentDeleteOnExists = true;
    const confirmRace = await fetch(`${baseUrl}/api/files/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({ fileId: presignBody.fileId }),
    });
    assert.equal(confirmRace.status, 409);
    assert.equal(baseHarness.files.find((f) => f.id === presignBody.fileId)?.status, 'DELETED');
    assert.equal(r2.objects.has(presignBody.key), false);

    // Concurrent tenant attachment vs DELETE: if tenantId becomes non-null right before atomic UPDATE, DELETE returns 403 and preserves object
    const deleteCallsBefore = r2.deleteCalls.length;
    const tenantUploadRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'tenant1' },
      body: JSON.stringify({
        fileName: 'kyc-race.png',
        mimeType: 'image/png',
        category: 'KYC_DOCUMENT',
        base64Data: VALID_PNG.toString('base64'),
      }),
    });
    assert.equal(tenantUploadRes.status, 201);
    const uploaded = (await tenantUploadRes.json()).file;
    const row = baseHarness.files.find((f) => f.id === uploaded.id)!;

    // Simulate race by attaching tenantId inside a custom router's find->update gap
    const racingDeleteRouter = createFilesRouter({
      authMiddleware: (req: AuthRequest, _res: Response, next: NextFunction) => {
        req.user = {
          id: 12,
          organizationId: 1,
          name: 'Tenant 1',
          email: 't1@test.local',
          phone: null,
          role: 'TENANT',
          assignedPropertyIds: [100],
        };
        next();
      },
      subscriptionMiddleware: (_req, _res, next) => next(),
      storage: () => r2.provider,
      findUploadedFileById: async () => ({ ...row, tenantId: null }),
      updateUploadedFile: async ({ id, organizationId, requireDeletableForTenant, set }) => {
        // Simulate concurrent transaction setting tenantId = 77 before DELETE's atomic WHERE runs
        row.tenantId = 77;
        if (requireDeletableForTenant && row.tenantId !== null && row.status !== 'PENDING_UPLOAD') {
          return null;
        }
        if (row.id !== id || row.organizationId !== organizationId) return null;
        Object.assign(row, set);
        return row;
      },
    });
    const raceApp = express();
    raceApp.use(express.json());
    raceApp.use('/api/files', racingDeleteRouter);
    const raceSrv = await startServer(raceApp);
    try {
      const delRes = await fetch(`${raceSrv.baseUrl}/api/files/${row.id}`, { method: 'DELETE' });
      assert.equal(delRes.status, 403);
      assert.equal(row.status, 'READY');
      assert.equal(r2.deleteCalls.length, deleteCallsBefore);
      assert.equal(r2.objects.has(row.storageKey), true);
    } finally {
      await closeServer(raceSrv.server);
    }
  } finally {
    await closeServer(server);
  }
});

test('case-insensitive /API/FILES/ reference is rejected across caller endpoints (account profile)', async () => {
  const { createAccountRouter } = await import('./account.ts');
  let verifyCalledWith: number | null = null;
  const accountRouter = createAccountRouter({
    authMiddleware: (req: AuthRequest, _res: Response, next: NextFunction) => {
      req.user = {
        id: 10,
        organizationId: 1,
        name: 'Owner 1',
        email: 'o1@test.local',
        phone: null,
        role: 'OWNER',
        assignedPropertyIds: [],
      };
      next();
    },
    verifyUploadedFile: async (fileId) => {
      verifyCalledWith = fileId;
      return false;
    },
  });

  const app = express();
  app.use(express.json());
  app.use('/api/account', accountRouter);

  const { server, baseUrl } = await startServer(app);
  try {
    const uppercaseRes = await fetch(`${baseUrl}/api/account/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Owner One', photoUrl: '/API/FILES/99' }),
    });
    assert.equal(uppercaseRes.status, 400);
    assert.equal(verifyCalledWith, null);

    const lowercaseRes = await fetch(`${baseUrl}/api/account/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Owner One', photoUrl: '/api/files/99' }),
    });
    assert.equal(lowercaseRes.status, 403);
    assert.equal(verifyCalledWith, 99);
  } finally {
    await closeServer(server);
  }
});

test('SEC-02 Stage 1: private uploads encrypt at rest across local_db, local, and R2 without plaintext leakage and decrypt cleanly on stream GET', async () => {
  const scratchRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pgdesk-sec02-e2e-'));
  const r2 = createInMemoryR2Provider();
  const localDb = resolveStorageProvider('local_db', { uploadRoot: scratchRoot });
  const localDisk = resolveStorageProvider('local', { uploadRoot: scratchRoot });
  const harness = createMemoryFileHarness(localDb);

  const app = express();
  app.use(express.json());
  app.use('/api/files', harness.router);

  const secretPdf = Buffer.concat([VALID_PDF, Buffer.from('%AADHAAR_9988_7766\n', 'ascii')]);
  const secretPng = Buffer.concat([VALID_PNG, Buffer.from('UPI_UTR_1234567890', 'ascii')]);
  const secretJpeg = Buffer.concat([VALID_JPEG, Buffer.from('RECEIPT_SECRET_JPG', 'ascii')]);

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. local_db: KYC_DOCUMENT and PAYMENT_PROOF
    const kycRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'tenant1' },
      body: JSON.stringify({
        fileName: 'aadhaar.pdf',
        mimeType: 'application/pdf',
        category: 'KYC_DOCUMENT',
        base64Data: secretPdf.toString('base64'),
      }),
    });
    assert.equal(kycRes.status, 201);
    const kycFile = (await kycRes.json()).file;
    const kycRow = harness.files.find((f) => f.id === kycFile.id)!;
    assert.equal(kycRow.encryptionVersion, 1);
    assert.equal(kycRow.encryptionKeyVersion, 1);
    assert.equal(kycRow.isPrivate, true);
    assert.equal(kycRow.sizeBytes, secretPdf.length);
    assert.ok(kycRow.contentBase64);
    const dbBlob = Buffer.from(kycRow.contentBase64!, 'base64');
    assert.equal(isEncryptedEnvelopeBuffer(dbBlob), true);
    assert.equal(dbBlob.includes(Buffer.from('AADHAAR_9988_7766')), false);
    const diskBlob = await localDb.downloadObject(kycRow.storageKey);
    assert.ok(diskBlob && isEncryptedEnvelopeBuffer(diskBlob));
    assert.deepEqual(diskBlob, dbBlob);

    // 2. local: OTHER & folder: 'receipts'
    harness.setProvider(localDisk);
    const otherRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({
        fileName: 'other.pdf',
        mimeType: 'application/pdf',
        category: 'OTHER',
        base64Data: secretPdf.toString('base64'),
      }),
    });
    assert.equal(otherRes.status, 201);
    const otherFileId = (await otherRes.json()).file.id;
    const otherRow = harness.files.find((f) => f.id === otherFileId)!;
    assert.equal(otherRow.encryptionVersion, 1);
    assert.equal(otherRow.contentBase64, null);
    const otherDisk = await localDisk.downloadObject(otherRow.storageKey);
    assert.ok(otherDisk && isEncryptedEnvelopeBuffer(otherDisk));
    assert.equal(otherDisk!.includes(Buffer.from('AADHAAR_9988_7766')), false);

    const folderReceiptRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'tenant1' },
      body: JSON.stringify({
        fileName: 'upi.jpg',
        mimeType: 'image/jpeg',
        folder: 'receipts',
        base64Data: secretJpeg.toString('base64'),
      }),
    });
    assert.equal(folderReceiptRes.status, 201);
    const folderReceiptId = (await folderReceiptRes.json()).file.id;
    const folderReceiptRow = harness.files.find((f) => f.id === folderReceiptId)!;
    assert.equal(folderReceiptRow.category, 'PAYMENT_PROOF');
    assert.equal(folderReceiptRow.isPrivate, true);
    assert.equal(folderReceiptRow.encryptionVersion, 1);

    // 3. mocked R2: PAYMENT_PROOF + non-private COMPLAINT_PHOTO control
    harness.setProvider(r2.provider);
    const r2PayRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'tenant1' },
      body: JSON.stringify({
        fileName: 'upi-proof.png',
        mimeType: 'image/png',
        category: 'PAYMENT_PROOF',
        base64Data: secretPng.toString('base64'),
      }),
    });
    assert.equal(r2PayRes.status, 201);
    const r2PayId = (await r2PayRes.json()).file.id;
    const r2PayRow = harness.files.find((f) => f.id === r2PayId)!;
    assert.equal(r2PayRow.encryptionVersion, 1);
    assert.equal(r2PayRow.encryptionKeyVersion, 1);
    assert.equal(r2PayRow.isPrivate, true);
    assert.equal(r2PayRow.contentBase64, null);
    const r2Stored = r2.objects.get(r2PayRow.storageKey)!;
    assert.equal(r2Stored.contentType, 'application/octet-stream');
    assert.equal(isEncryptedEnvelopeBuffer(r2Stored.body), true);
    assert.equal(r2Stored.body.includes(Buffer.from('UPI_UTR_1234567890')), false);

    // Non-private COMPLAINT_PHOTO remains unencrypted (encryptionVersion = 0)
    const complaintRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'tenant1' },
      body: JSON.stringify({
        fileName: 'tap.png',
        mimeType: 'image/png',
        category: 'COMPLAINT_PHOTO',
        base64Data: secretPng.toString('base64'),
      }),
    });
    assert.equal(complaintRes.status, 201);
    const complaintId = (await complaintRes.json()).file.id;
    const complaintRow = harness.files.find((f) => f.id === complaintId)!;
    assert.equal(complaintRow.encryptionVersion, 0);
    assert.equal(complaintRow.encryptionKeyVersion, null);
    assert.equal(complaintRow.isPrivate, false);
    assert.equal(isEncryptedEnvelopeBuffer(r2.objects.get(complaintRow.storageKey)!.body), false);

    // 4. Download & ?format=json on R2 private file: NEVER 302, always stream + no-store
    const jsonMetaRes = await fetch(`${baseUrl}/api/files/${r2PayRow.id}?format=json`, {
      headers: { 'x-test-user': 'tenant1' },
    });
    assert.equal(jsonMetaRes.status, 200);
    assert.deepEqual(await jsonMetaRes.json(), {
      mode: 'stream',
      url: null,
      fileName: 'upi-proof.png',
      mimeType: 'image/png',
    });

    const streamRes = await fetch(`${baseUrl}/api/files/${r2PayRow.id}`, {
      headers: { 'x-test-user': 'tenant1' },
      redirect: 'manual',
    });
    assert.equal(streamRes.status, 200);
    assert.equal(streamRes.headers.get('content-type'), 'image/png');
    assert.equal(streamRes.headers.get('cache-control'), 'private, no-store');
    assert.equal(streamRes.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await streamRes.arrayBuffer()), secretPng);

    // Also verify local_db KYC_DOCUMENT download decrypts cleanly
    harness.setProvider(localDb);
    const kycDownload = await fetch(`${baseUrl}/api/files/${kycRow.id}`, {
      headers: { 'x-test-user': 'owner1' },
      redirect: 'manual',
    });
    assert.equal(kycDownload.status, 200);
    assert.equal(kycDownload.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(Buffer.from(await kycDownload.arrayBuffer()), secretPdf);
  } finally {
    await closeServer(server);
    await fs.rm(scratchRoot, { recursive: true, force: true });
  }
});

test('SEC-02 Stage 1: presign returns 501 PRIVATE_FILE_SERVER_UPLOAD_REQUIRED and /confirm returns 403 for all private categories even on R2', async () => {
  const r2 = createInMemoryR2Provider();
  const harness = createMemoryFileHarness(r2.provider);

  const app = express();
  app.use(express.json());
  app.use('/api/files', harness.router);

  const { server, baseUrl } = await startServer(app);
  try {
    const privatePresigns = [
      { fileName: 'kyc.pdf', mimeType: 'application/pdf', sizeBytes: VALID_PDF.length, category: 'KYC_DOCUMENT' },
      { fileName: 'doc.pdf', mimeType: 'application/pdf', sizeBytes: VALID_PDF.length, category: 'OTHER' },
      { fileName: 'upi.png', mimeType: 'image/png', sizeBytes: VALID_PNG.length, category: 'PAYMENT_PROOF' },
      { fileName: 'id.png', mimeType: 'image/png', sizeBytes: VALID_PNG.length, folder: 'id-docs' },
      { fileName: 'rcpt.png', mimeType: 'image/png', sizeBytes: VALID_PNG.length, folder: 'receipts' },
    ];

    for (const body of privatePresigns) {
      const res = await fetch(`${baseUrl}/api/files/presign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-user': 'tenant1' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 501);
      const json = await res.json();
      assert.equal(json.fallback, true);
      assert.equal(json.code, 'PRIVATE_FILE_SERVER_UPLOAD_REQUIRED');
    }
    assert.equal(harness.files.length, 0);

    // Seed a PENDING_UPLOAD private record and verify /confirm rejects with 403
    harness.files.push({
      id: 901,
      organizationId: 1,
      ownerUserId: 10,
      tenantId: null,
      fileName: 'legacy-pending.png',
      mimeType: 'image/png',
      sizeBytes: VALID_PNG.length,
      storageKey: 'org/1/payment_proof/pending-test.png',
      provider: 'r2',
      storageLocation: DEFAULT_TEST_R2_LOCATION,
      externalUrl: null,
      contentBase64: null,
      isPrivate: true,
      status: 'PENDING_UPLOAD',
      category: 'PAYMENT_PROOF',
      encryptionVersion: 0,
      encryptionKeyVersion: null,
      expiresAt: new Date('2026-11-26T12:15:00.000Z'),
      deleteAttempts: 0,
      nextDeleteAttemptAt: null,
      lastDeleteError: null,
      deleteClaimToken: null,
      deleteRequestedAt: null,
      deletedAt: null,
      createdAt: new Date('2026-11-26T12:00:00.000Z'),
    });
    r2.objects.set('org/1/payment_proof/pending-test.png', {
      body: VALID_PNG,
      contentType: 'image/png',
    });

    const confirmRes = await fetch(`${baseUrl}/api/files/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({ fileId: 901 }),
    });
    assert.equal(confirmRes.status, 403);
    assert.equal(harness.files.find((f) => f.id === 901)?.status, 'PENDING_UPLOAD');
  } finally {
    await closeServer(server);
  }
});

test('SEC-02 Stage 1: missing/invalid keyring fails closed 503 with zero secret leakage while non-private uploads still succeed', async () => {
  const r2 = createInMemoryR2Provider();
  const harness = createMemoryFileHarness(r2.provider);

  const app = express();
  app.use(express.json());
  app.use('/api/files', harness.router);

  const { server, baseUrl } = await startServer(app);
  try {
    // Upload an encrypted private file while keyring is valid
    const upRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({
        fileName: 'kyc.pdf',
        mimeType: 'application/pdf',
        category: 'KYC_DOCUMENT',
        base64Data: VALID_PDF.toString('base64'),
      }),
    });
    assert.equal(upRes.status, 201);
    const existingId = (await upRes.json()).file.id;
    const filesCountBefore = harness.files.length;
    const r2CountBefore = r2.objects.size;

    // Simulate missing/invalid PGDESK_ENCRYPTION_KEYS (with a sentinel secret that must NEVER leak)
    const SENTINEL = 'SUPER_SECRET_KEK_MATERIAL_DO_NOT_LEAK';
    harness.setLoadKeyring(() => {
      throw new Error(`Invalid PGDESK_ENCRYPTION_KEYS: ${SENTINEL}`);
    });

    for (const category of ['KYC_DOCUMENT', 'PAYMENT_PROOF', 'OTHER'] as const) {
      const mimeType = category === 'PAYMENT_PROOF' ? 'image/png' : 'application/pdf';
      const payload = category === 'PAYMENT_PROOF' ? VALID_PNG : VALID_PDF;
      const failUp = await fetch(`${baseUrl}/api/files/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
        body: JSON.stringify({
          fileName: category === 'PAYMENT_PROOF' ? 'p.png' : 'd.pdf',
          mimeType,
          category,
          base64Data: payload.toString('base64'),
        }),
      });
      assert.equal(failUp.status, 503);
      const text = await failUp.text();
      assert.equal(text.includes(SENTINEL), false);
      assert.equal(text.includes('PGDESK_ENCRYPTION_KEYS'), false);
    }
    // Nothing written to storage or DB
    assert.equal(harness.files.length, filesCountBefore);
    assert.equal(r2.objects.size, r2CountBefore);

    // Existing encrypted download also fails closed 503 without secret or plaintext leakage
    const failGet = await fetch(`${baseUrl}/api/files/${existingId}`, {
      headers: { 'x-test-user': 'owner1' },
    });
    assert.equal(failGet.status, 503);
    const getBody = await failGet.text();
    assert.equal(getBody.includes(SENTINEL), false);
    assert.equal(getBody.includes('%PDF-'), false);

    // Non-private upload still succeeds
    const nonPrivRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({
        fileName: 'photo.png',
        mimeType: 'image/png',
        category: 'COMPLAINT_PHOTO',
        base64Data: VALID_PNG.toString('base64'),
      }),
    });
    assert.equal(nonPrivRes.status, 201);
  } finally {
    await closeServer(server);
  }
});

test('SEC-02 Stage 1: wrong key, tampered tag, corrupted ciphertext, AAD swap, and keyVersion mismatch fail closed', async () => {
  const r2 = createInMemoryR2Provider();
  const harness = createMemoryFileHarness(r2.provider);

  const app = express();
  app.use(express.json());
  app.use('/api/files', harness.router);

  const { server, baseUrl } = await startServer(app);
  try {
    const res1 = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({
        fileName: 'org1.pdf',
        mimeType: 'application/pdf',
        category: 'KYC_DOCUMENT',
        base64Data: VALID_PDF.toString('base64'),
      }),
    });
    assert.equal(res1.status, 201);
    const file1Id = (await res1.json()).file.id;
    const file1 = harness.files.find((f) => f.id === file1Id)!;
    const origBlob = Buffer.from(r2.objects.get(file1.storageKey)!.body);

    const res2 = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner2' },
      body: JSON.stringify({
        fileName: 'org2.pdf',
        mimeType: 'application/pdf',
        category: 'KYC_DOCUMENT',
        base64Data: VALID_PDF.toString('base64'),
      }),
    });
    assert.equal(res2.status, 201);
    const file2Id = (await res2.json()).file.id;
    const file2 = harness.files.find((f) => f.id === file2Id)!;

    // 1. Tampered GCM auth tag
    const badTag = Buffer.from(origBlob);
    badTag[24] ^= 0xff;
    r2.objects.set(file1.storageKey, { body: badTag, contentType: 'application/octet-stream' });
    const tagRes = await fetch(`${baseUrl}/api/files/${file1.id}`, {
      headers: { 'x-test-user': 'owner1' },
    });
    assert.equal(tagRes.status, 500);
    assert.equal((await tagRes.text()).includes('%PDF-'), false);

    // 2. Corrupted / truncated ciphertext
    r2.objects.set(file1.storageKey, {
      body: origBlob.subarray(0, 20),
      contentType: 'application/octet-stream',
    });
    const truncRes = await fetch(`${baseUrl}/api/files/${file1.id}`, {
      headers: { 'x-test-user': 'owner1' },
    });
    assert.equal(truncRes.status, 500);

    // 3. Cross-org AAD swap (org2 blob placed at org1 key)
    r2.objects.set(file1.storageKey, {
      body: Buffer.from(r2.objects.get(file2.storageKey)!.body),
      contentType: 'application/octet-stream',
    });
    const swapRes = await fetch(`${baseUrl}/api/files/${file1.id}`, {
      headers: { 'x-test-user': 'owner1' },
    });
    assert.equal(swapRes.status, 500);

    // 4. Category swap / keyVersion mismatch
    r2.objects.set(file1.storageKey, { body: origBlob, contentType: 'application/octet-stream' });
    file1.encryptionKeyVersion = 99;
    const verMismatch = await fetch(`${baseUrl}/api/files/${file1.id}`, {
      headers: { 'x-test-user': 'owner1' },
    });
    assert.equal(verMismatch.status, 500);
    file1.encryptionKeyVersion = 1;

    // 5. Wrong KEK in keyring -> 503
    const savedRing = harness.getKeyring();
    harness.setKeyring(makeTestKeyring(['k2'], 'k2'));
    const wrongKekRes = await fetch(`${baseUrl}/api/files/${file1.id}`, {
      headers: { 'x-test-user': 'owner1' },
    });
    assert.equal(wrongKekRes.status, 503);

    // Restore valid keyring -> 200 again
    harness.setKeyring(savedRing);
    const okRes = await fetch(`${baseUrl}/api/files/${file1.id}`, {
      headers: { 'x-test-user': 'owner1' },
    });
    assert.equal(okRes.status, 200);
    assert.deepEqual(Buffer.from(await okRes.arrayBuffer()), VALID_PDF);
  } finally {
    await closeServer(server);
  }
});

test('SEC-02 Stage 1: KEK rotation (k1 -> k2) and org DEK rotation (1 -> 2) preserve historical document decryption', async () => {
  const r2 = createInMemoryR2Provider();
  const harness = createMemoryFileHarness(r2.provider);

  const app = express();
  app.use(express.json());
  app.use('/api/files', harness.router);

  const v1Plaintext = Buffer.concat([VALID_PDF, Buffer.from('%V1_DOC\n', 'ascii')]);
  const v2Plaintext = Buffer.concat([VALID_PNG, Buffer.from('V2_RECEIPT', 'ascii')]);

  const { server, baseUrl } = await startServer(app);
  try {
    // Upload v1 under k1 / DEK v1
    const up1 = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'owner1' },
      body: JSON.stringify({
        fileName: 'v1.pdf',
        mimeType: 'application/pdf',
        category: 'KYC_DOCUMENT',
        base64Data: v1Plaintext.toString('base64'),
      }),
    });
    assert.equal(up1.status, 201);
    const file1Id = (await up1.json()).file.id;
    const file1 = harness.files.find((f) => f.id === file1Id)!;
    assert.equal(file1.encryptionKeyVersion, 1);

    // KEK rotation: k1 -> k2 (zero storage re-encryption!)
    const k1B64 = harness.getKeyring().keys.get('k1')!.toString('base64url');
    const k2B64 = crypto.randomBytes(32).toString('base64url');
    const dualRing = createEncryptionKeyring(JSON.stringify({ k1: k1B64, k2: k2B64 }), 'k2');
    const rewrapResult = await harness.keyStore.rewrapOrganizationDataKeys(dualRing, 'k2');
    assert.equal(rewrapResult.updatedCount, 1);

    // Drop k1 completely from runtime keyring
    const k2OnlyRing = createEncryptionKeyring(JSON.stringify({ k2: k2B64 }), 'k2');
    harness.setKeyring(k2OnlyRing);

    const readV1AfterKek = await fetch(`${baseUrl}/api/files/${file1.id}`, {
      headers: { 'x-test-user': 'owner1' },
    });
    assert.equal(readV1AfterKek.status, 200);
    assert.deepEqual(Buffer.from(await readV1AfterKek.arrayBuffer()), v1Plaintext);

    // Org DEK rotation: 1 -> 2
    const rotatedDek = await harness.keyStore.rotateOrganizationDataKey(1, k2OnlyRing);
    assert.equal(rotatedDek.keyVersion, 2);

    const up2 = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'tenant1' },
      body: JSON.stringify({
        fileName: 'v2.png',
        mimeType: 'image/png',
        category: 'PAYMENT_PROOF',
        base64Data: v2Plaintext.toString('base64'),
      }),
    });
    assert.equal(up2.status, 201);
    const file2Id = (await up2.json()).file.id;
    const file2 = harness.files.find((f) => f.id === file2Id)!;
    assert.equal(file2.encryptionKeyVersion, 2);

    // Both v1 (RETIRED DEK) and v2 (ACTIVE DEK) decrypt cleanly
    const readV1AfterDek = await fetch(`${baseUrl}/api/files/${file1.id}`, {
      headers: { 'x-test-user': 'owner1' },
    });
    assert.equal(readV1AfterDek.status, 200);
    assert.deepEqual(Buffer.from(await readV1AfterDek.arrayBuffer()), v1Plaintext);

    const readV2 = await fetch(`${baseUrl}/api/files/${file2.id}`, {
      headers: { 'x-test-user': 'owner1' },
    });
    assert.equal(readV2.status, 200);
    assert.deepEqual(Buffer.from(await readV2.arrayBuffer()), v2Plaintext);
  } finally {
    await closeServer(server);
  }
});

test('SEC-02 Stage 1: legacy encryptionVersion=0 private files read safely and reject misclassified PGDENC blobs fail-closed', async () => {
  const r2 = createInMemoryR2Provider();
  const harness = createMemoryFileHarness(r2.provider);

  const app = express();
  app.use(express.json());
  app.use('/api/files', harness.router);

  const { server, baseUrl } = await startServer(app);
  try {
    // Legacy KYC_DOCUMENT (encryptionVersion = 0)
    r2.objects.set('org/1/kyc_document/legacy-kyc.pdf', {
      body: VALID_PDF,
      contentType: 'application/pdf',
    });
    harness.files.push({
      id: 501,
      organizationId: 1,
      ownerUserId: 12,
      tenantId: 77,
      fileName: 'legacy-kyc.pdf',
      mimeType: 'application/pdf',
      sizeBytes: VALID_PDF.length,
      storageKey: 'org/1/kyc_document/legacy-kyc.pdf',
      provider: 'r2',
      storageLocation: DEFAULT_TEST_R2_LOCATION,
      externalUrl: null,
      contentBase64: null,
      isPrivate: true,
      status: 'READY',
      category: 'KYC_DOCUMENT',
      encryptionVersion: 0,
      encryptionKeyVersion: null,
      expiresAt: null,
      deleteAttempts: 0,
      nextDeleteAttemptAt: null,
      lastDeleteError: null,
      deleteClaimToken: null,
      deleteRequestedAt: null,
      deletedAt: null,
      createdAt: new Date('2026-11-26T12:00:00.000Z'),
    });

    // Legacy PAYMENT_PROOF (encryptionVersion = 0, tenantId = null, linked via payment)
    r2.objects.set('org/1/payment_proof/legacy-upi.png', {
      body: VALID_PNG,
      contentType: 'image/png',
    });
    harness.files.push({
      id: 502,
      organizationId: 1,
      ownerUserId: 12,
      tenantId: null,
      fileName: 'legacy-upi.png',
      mimeType: 'image/png',
      sizeBytes: VALID_PNG.length,
      storageKey: 'org/1/payment_proof/legacy-upi.png',
      provider: 'r2',
      storageLocation: DEFAULT_TEST_R2_LOCATION,
      externalUrl: null,
      contentBase64: null,
      isPrivate: true,
      status: 'READY',
      category: 'PAYMENT_PROOF',
      encryptionVersion: 0,
      encryptionKeyVersion: null,
      expiresAt: null,
      deleteAttempts: 0,
      nextDeleteAttemptAt: null,
      lastDeleteError: null,
      deleteClaimToken: null,
      deleteRequestedAt: null,
      deletedAt: null,
      createdAt: new Date('2026-11-26T12:00:00.000Z'),
    });
    harness.linkedMap.set(502, [{ userId: 12, propertyId: 100 }]);

    // Legacy ?format=json NEVER redirects
    const jsonLegacy = await fetch(`${baseUrl}/api/files/501?format=json`, {
      headers: { 'x-test-user': 'owner1' },
    });
    assert.equal(jsonLegacy.status, 200);
    assert.deepEqual(await jsonLegacy.json(), {
      mode: 'stream',
      url: null,
      fileName: 'legacy-kyc.pdf',
      mimeType: 'application/pdf',
    });

    // Legacy KYC & PAYMENT_PROOF stream plaintext with no-store
    const getKyc = await fetch(`${baseUrl}/api/files/501`, {
      headers: { 'x-test-user': 'tenant1' },
      redirect: 'manual',
    });
    assert.equal(getKyc.status, 200);
    assert.equal(getKyc.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(Buffer.from(await getKyc.arrayBuffer()), VALID_PDF);

    const getLegacyPayMgr = await fetch(`${baseUrl}/api/files/502`, {
      headers: { 'x-test-user': 'manager1' },
      redirect: 'manual',
    });
    assert.equal(getLegacyPayMgr.status, 200);
    assert.deepEqual(Buffer.from(await getLegacyPayMgr.arrayBuffer()), VALID_PNG);

    // Misclassified encryptionVersion=0 row containing PGDENC magic bytes MUST fail closed 500
    const encryptedFakeKey = crypto.randomBytes(32);
    const encryptedBlob = encryptBinaryEnvelope(VALID_PNG, encryptedFakeKey, {
      organizationId: 1,
      storageKey: 'org/1/payment_proof/misclassified.png',
      category: 'PAYMENT_PROOF',
      keyVersion: 1,
    });
    r2.objects.set('org/1/payment_proof/misclassified.png', {
      body: encryptedBlob,
      contentType: 'application/octet-stream',
    });
    harness.files.push({
      id: 503,
      organizationId: 1,
      ownerUserId: 10,
      tenantId: null,
      fileName: 'misclassified.png',
      mimeType: 'image/png',
      sizeBytes: VALID_PNG.length,
      storageKey: 'org/1/payment_proof/misclassified.png',
      provider: 'r2',
      storageLocation: DEFAULT_TEST_R2_LOCATION,
      externalUrl: null,
      contentBase64: null,
      isPrivate: true,
      status: 'READY',
      category: 'PAYMENT_PROOF',
      encryptionVersion: 0,
      encryptionKeyVersion: null,
      expiresAt: null,
      deleteAttempts: 0,
      nextDeleteAttemptAt: null,
      lastDeleteError: null,
      deleteClaimToken: null,
      deleteRequestedAt: null,
      deletedAt: null,
      createdAt: new Date('2026-11-26T12:00:00.000Z'),
    });

    const misclassifiedRes = await fetch(`${baseUrl}/api/files/503`, {
      headers: { 'x-test-user': 'owner1' },
    });
    assert.equal(misclassifiedRes.status, 500);
    assert.equal(isEncryptedEnvelopeBuffer(Buffer.from(await misclassifiedRes.arrayBuffer())), false);
  } finally {
    await closeServer(server);
  }
});

test('SEC-02 Stage 1: PAYMENT_PROOF RBAC, org isolation, DELETE encrypted cleanup, and DB insert rollback', async () => {
  const r2 = createInMemoryR2Provider();
  const harness = createMemoryFileHarness(r2.provider);

  const app = express();
  app.use(express.json());
  app.use('/api/files', harness.router);

  const { server, baseUrl } = await startServer(app);
  try {
    // Payer tenant1 uploads encrypted PAYMENT_PROOF
    const upRes = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'tenant1' },
      body: JSON.stringify({
        fileName: 'upi.png',
        mimeType: 'image/png',
        category: 'PAYMENT_PROOF',
        base64Data: VALID_PNG.toString('base64'),
      }),
    });
    assert.equal(upRes.status, 201);
    const fileId = (await upRes.json()).file.id;
    const row = harness.files.find((f) => f.id === fileId)!;

    // Simulate payment link via payments.screenshotUrl with uploaded_files.tenantId STILL null
    harness.linkedMap.set(fileId, [{ userId: 12, propertyId: 100 }]);
    assert.equal(row.tenantId, null);

    // RBAC matrix
    assert.equal((await fetch(`${baseUrl}/api/files/${fileId}`)).status, 401);
    assert.equal(
      (await fetch(`${baseUrl}/api/files/${fileId}`, { headers: { 'x-test-user': 'owner1' } })).status,
      200
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/files/${fileId}`, { headers: { 'x-test-user': 'manager1' } })).status,
      200
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/files/${fileId}`, { headers: { 'x-test-user': 'manager2' } })).status,
      403
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/files/${fileId}`, { headers: { 'x-test-user': 'tenant1' } })).status,
      200
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/files/${fileId}`, { headers: { 'x-test-user': 'tenant2' } })).status,
      403
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/files/${fileId}`, { headers: { 'x-test-user': 'owner2' } })).status,
      404
    );

    // Attached-file TENANT delete guard + authorized DELETE cleanup
    row.tenantId = 77;
    assert.equal(
      (
        await fetch(`${baseUrl}/api/files/${fileId}`, {
          method: 'DELETE',
          headers: { 'x-test-user': 'tenant1' },
        })
      ).status,
      403
    );
    assert.equal(r2.objects.has(row.storageKey), true);

    assert.equal(
      (
        await fetch(`${baseUrl}/api/files/${fileId}`, {
          method: 'DELETE',
          headers: { 'x-test-user': 'owner1' },
        })
      ).status,
      200
    );
    assert.equal(r2.objects.has(row.storageKey), false);
    assert.equal(row.status, 'DELETED');
    assert.equal(row.contentBase64, null);
  } finally {
    await closeServer(server);
  }

  // Pre-upload PENDING_UPLOAD insert failure leaves storage untouched; post-upload promote failure transitions PENDING_UPLOAD -> DELETE_PENDING -> DELETED
  const rollbackR2 = createInMemoryR2Provider();
  const rollbackRing = makeTestKeyring(['k1'], 'k1');
  let failMode: 'insert' | 'promote' = 'insert';
  const rollbackRows: UploadedFileRecord[] = [];
  const rollbackRouter = createFilesRouter({
    authMiddleware: (req: AuthRequest, _res: Response, next: NextFunction) => {
      req.user = {
        id: 10,
        organizationId: 1,
        name: 'Owner 1',
        email: 'o1@test.local',
        phone: null,
        role: 'OWNER',
        assignedPropertyIds: [],
      };
      next();
    },
    subscriptionMiddleware: (_req, _res, next) => next(),
    storage: () => rollbackR2.provider,
    checkUploadRateLimit: () => true,
    loadKeyring: () => rollbackRing,
    keyStore: createInMemoryOrganizationKeyStore(),
    insertUploadedFile: async (values) => {
      if (failMode === 'insert') {
        throw new Error('simulated DB insert failure');
      }
      const rec: UploadedFileRecord = {
        id: rollbackRows.length + 1,
        organizationId: values.organizationId,
        ownerUserId: values.ownerUserId ?? null,
        tenantId: values.tenantId ?? null,
        fileName: values.fileName,
        mimeType: values.mimeType,
        sizeBytes: values.sizeBytes,
        storageKey: values.storageKey,
        provider: values.provider ?? 'r2',
        storageLocation: values.storageLocation ?? null,
        externalUrl: values.externalUrl ?? null,
        contentBase64: values.contentBase64 ?? null,
        isPrivate: values.isPrivate ?? true,
        status: values.status ?? 'PENDING_UPLOAD',
        category: values.category ?? 'OTHER',
        encryptionVersion: values.encryptionVersion ?? 0,
        encryptionKeyVersion: values.encryptionKeyVersion ?? null,
        expiresAt: values.expiresAt ?? null,
        deleteAttempts: 0,
        nextDeleteAttemptAt: null,
        lastDeleteError: null,
        deleteClaimToken: null,
        deleteRequestedAt: null,
        deletedAt: null,
        createdAt: new Date(),
      };
      rollbackRows.push(rec);
      return rec;
    },
    updateUploadedFile: async ({ id, organizationId, expectedStatus, expectedClaimToken, set }) => {
      const target = rollbackRows.find((r) => r.id === id && r.organizationId === organizationId);
      if (!target) return null;
      if (expectedStatus === 'PENDING_UPLOAD' && set.status === 'READY' && failMode === 'promote') {
        throw new Error('simulated DB promote failure');
      }
      if (expectedStatus !== undefined && target.status !== expectedStatus) return null;
      if (expectedClaimToken !== undefined && target.deleteClaimToken !== expectedClaimToken) return null;
      Object.assign(target, set);
      return target;
    },
  });
  const rollbackApp = express();
  rollbackApp.use(express.json());
  rollbackApp.use('/api/files', rollbackRouter);
  const rollbackSrv = await startServer(rollbackApp);
  try {
    const failRes = await fetch(`${rollbackSrv.baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'kyc.pdf',
        mimeType: 'application/pdf',
        category: 'KYC_DOCUMENT',
        base64Data: VALID_PDF.toString('base64'),
      }),
    });
    assert.equal(failRes.status, 500);
    assert.equal(rollbackR2.objects.size, 0);
    assert.equal(rollbackR2.deleteCalls.length, 0);

    failMode = 'promote';
    const promoteFailRes = await fetch(`${rollbackSrv.baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'kyc2.pdf',
        mimeType: 'application/pdf',
        category: 'KYC_DOCUMENT',
        base64Data: VALID_PDF.toString('base64'),
      }),
    });
    assert.equal(promoteFailRes.status, 500);
    assert.equal(rollbackR2.objects.size, 0);
    assert.equal(rollbackR2.deleteCalls.length, 1);
    assert.equal(rollbackRows[0]!.status, 'DELETED');
  } finally {
    await closeServer(rollbackSrv.server);
  }
});

test('SEC-06: findReferencedFileIds scans all 7 columns, DELETE returns 409 when referenced and rolls back on storage failure, and cleanupExpiredUploads reconciles orphan READY files', async () => {
  // 1. Verify all 7 DB reference columns are detected by findReferencedFileIds
  const mockSelectExecutor = {
    select() {
      return {
        from(table: unknown) {
          const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
          const chain = {
            where() {
              return chain;
            },
            then(resolve: (rows: unknown[]) => void) {
              if (tableName === 'organizations') return resolve([{ logoUrl: '/api/files/101' }]);
              if (tableName === 'users') return resolve([{ photoUrl: '/api/files/102' }]);
              if (tableName === 'properties') return resolve([{ photos: ['/api/files/103', 'https://cdn.example/ext.png'] }]);
              if (tableName === 'tenants') {
                return resolve([
                  { photoUrl: '/api/files/104', idDocumentUrl: '/api/files/105?download=1' },
                ]);
              }
              if (tableName === 'payments') return resolve([{ screenshotUrl: '/api/files/106' }]);
              if (tableName === 'complaints') return resolve([{ photoUrl: '/api/files/107' }]);
              resolve([]);
            },
          };
          return chain;
        },
      };
    },
  };

  const refSet = await findReferencedFileIds(
    1,
    [101, 102, 103, 104, 105, 106, 107, 108],
    mockSelectExecutor as never
  );
  for (const id of [101, 102, 103, 104, 105, 106, 107]) {
    assert.equal(refSet.has(id), true, `Expected file ${id} to be detected as referenced`);
  }
  assert.equal(refSet.has(108), false, 'Unreferenced file 108 must not be in refSet');
  assert.equal(
    await hasActiveFileReferences({ fileId: 103, organizationId: 1 }, mockSelectExecutor as never),
    true
  );
  assert.equal(
    await hasActiveFileReferences({ fileId: 108, organizationId: 1 }, mockSelectExecutor as never),
    false
  );

  // 2. DB-transactional DELETE /api/files/:id: 409 when referenced; transitions to DELETE_PENDING for async retry when storage.deleteObject fails
  const r2 = createInMemoryR2Provider();
  let failStorageDelete = false;
  const wrappedProvider = wrapStorageProvider(r2.provider, {
    async deleteObject(key: string) {
      if (failStorageDelete) {
        throw new Error('Transient R2 delete failure');
      }
      return r2.provider.deleteObject(key);
    },
  });

  const fileRows: UploadedFileRecord[] = [
    {
      id: 101, // referenced by organizations.logoUrl
      organizationId: 1,
      ownerUserId: 10,
      tenantId: null,
      fileName: 'logo.png',
      mimeType: 'image/png',
      sizeBytes: VALID_PNG.length,
      storageKey: 'org/1/logo.png',
      provider: 'r2',
      storageLocation: DEFAULT_TEST_R2_LOCATION,
      externalUrl: null,
      contentBase64: null,
      isPrivate: false,
      status: 'READY',
      category: 'OTHER',
      encryptionVersion: 0,
      encryptionKeyVersion: null,
      expiresAt: null,
      deleteAttempts: 0,
      nextDeleteAttemptAt: null,
      lastDeleteError: null,
      deleteClaimToken: null,
      deleteRequestedAt: null,
      deletedAt: null,
      createdAt: new Date('2026-11-20T00:00:00.000Z'),
    },
    {
      id: 108, // unreferenced READY older than 24h
      organizationId: 1,
      ownerUserId: 10,
      tenantId: null,
      fileName: 'orphan-old.png',
      mimeType: 'image/png',
      sizeBytes: VALID_PNG.length,
      storageKey: 'org/1/orphan-old.png',
      provider: 'r2',
      storageLocation: DEFAULT_TEST_R2_LOCATION,
      externalUrl: null,
      contentBase64: null,
      isPrivate: false,
      status: 'READY',
      category: 'COMPLAINT_PHOTO',
      encryptionVersion: 0,
      encryptionKeyVersion: null,
      expiresAt: null,
      deleteAttempts: 0,
      nextDeleteAttemptAt: null,
      lastDeleteError: null,
      deleteClaimToken: null,
      deleteRequestedAt: null,
      deletedAt: null,
      createdAt: new Date('2026-11-20T00:00:00.000Z'),
    },
    {
      id: 109, // unreferenced READY newer than 24h
      organizationId: 1,
      ownerUserId: 10,
      tenantId: null,
      fileName: 'fresh-ready.png',
      mimeType: 'image/png',
      sizeBytes: VALID_PNG.length,
      storageKey: 'org/1/fresh-ready.png',
      provider: 'r2',
      storageLocation: DEFAULT_TEST_R2_LOCATION,
      externalUrl: null,
      contentBase64: null,
      isPrivate: false,
      status: 'READY',
      category: 'COMPLAINT_PHOTO',
      encryptionVersion: 0,
      encryptionKeyVersion: null,
      expiresAt: null,
      deleteAttempts: 0,
      nextDeleteAttemptAt: null,
      lastDeleteError: null,
      deleteClaimToken: null,
      deleteRequestedAt: null,
      deletedAt: null,
      createdAt: new Date('2026-11-26T10:00:00.000Z'),
    },
  ];
  for (const row of fileRows) {
    r2.objects.set(row.storageKey, { body: VALID_PNG, contentType: 'image/png' });
  }

  let requestedId = 101;
  const makeTxDb = (committedRows: UploadedFileRecord[]) => {
    const buildOps = (rows: UploadedFileRecord[]) => ({
      select() {
        return {
          from(table: unknown) {
            const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
            const chain = {
              where() {
                return chain;
              },
              for() {
                return chain;
              },
              limit() {
                return chain;
              },
              then(resolve: (res: unknown[]) => void) {
                if (tableName === 'uploaded_files') {
                  return resolve(rows.filter((r) => r.id === requestedId && r.status !== 'DELETED'));
                }
                if (tableName === 'organizations') return resolve([{ logoUrl: '/api/files/101' }]);
                return resolve([]);
              },
            };
            return chain;
          },
        };
      },
      update() {
        return {
          set(patch: Partial<UploadedFileRecord>) {
            return {
              where() {
                const target = rows.find((r) => r.id === requestedId);
                if (target) Object.assign(target, patch);
                return { returning: async () => (target ? [target] : []) };
              },
            };
          },
        };
      },
    });
    return {
      ...buildOps(committedRows),
      async transaction<T>(fn: (tx: never) => Promise<T>): Promise<T> {
        const staged = committedRows.map((r) => ({ ...r }));
        const result = await fn(buildOps(staged) as never);
        committedRows.splice(0, committedRows.length, ...staged);
        return result;
      },
    };
  };

  const txDb = makeTxDb(fileRows);
  const filesApp = express();
  filesApp.use(express.json());
  filesApp.use(
    '/api/files',
    createFilesRouter({
      database: txDb as never,
      storage: () => wrappedProvider,
      authMiddleware: (req: AuthRequest, _res: Response, next: NextFunction) => {
        req.user = {
          id: 10,
          organizationId: 1,
          name: 'Owner 1',
          email: 'o1@test.local',
          phone: null,
          role: 'OWNER',
          assignedPropertyIds: [],
        };
        next();
      },
      subscriptionMiddleware: (_req, _res, next) => next(),
      findUploadedFileById: async ({ id }) => {
        requestedId = id;
        return fileRows.find((r) => r.id === id && r.status !== 'DELETED') ?? null;
      },
      recordAudit: async () => {},
    })
  );

  const srv = await startServer(filesApp);
  try {
    // Referenced file 101 -> 409 Conflict, DB and storage untouched
    const deletesBefore = r2.deleteCalls.length;
    const refRes = await fetch(`${srv.baseUrl}/api/files/101`, { method: 'DELETE' });
    assert.equal(refRes.status, 409);
    assert.equal(fileRows[0]!.status, 'READY');
    assert.equal(r2.objects.has('org/1/logo.png'), true);
    assert.equal(r2.deleteCalls.length, deletesBefore);

    // Unreferenced file 108 with storage failure -> 200 queued in DELETE_PENDING with retry metadata and storage retained
    failStorageDelete = true;
    const failRes = await fetch(`${srv.baseUrl}/api/files/108`, { method: 'DELETE' });
    assert.equal(failRes.status, 200);
    assert.deepEqual(await failRes.json(), { ok: true, storageCleanupPending: true });
    assert.equal(fileRows[1]!.status, 'DELETE_PENDING');
    assert.equal(fileRows[1]!.deleteAttempts, 1);
    assert.ok(fileRows[1]!.nextDeleteAttemptAt instanceof Date);
    assert.equal(fileRows[1]!.deleteClaimToken, null);
    assert.equal(r2.objects.has('org/1/orphan-old.png'), true);
    // Restore fileRows[1] to READY for cleanupExpiredUploads part 3 below
    fileRows[1]!.status = 'READY';
    fileRows[1]!.deleteAttempts = 0;
    fileRows[1]!.nextDeleteAttemptAt = null;
    fileRows[1]!.lastDeleteError = null;
    fileRows[1]!.deleteRequestedAt = null;
  } finally {
    await closeServer(srv.server);
  }

  // 3. cleanupExpiredUploads reconciles unreferenced old READY files while retaining referenced & fresh files, and retains on storage error
  const now = new Date('2026-11-26T12:00:00.000Z');
  // First pass with storage failing -> retains file 108 as READY
  const failedSweep = await cleanupExpiredUploads({
    storage: wrappedProvider,
    now: () => now,
    findExpiredPendingFiles: async () => [],
    findUnattachedReadyFiles: async (cutoff) =>
      fileRows.filter((f) => f.status === 'READY' && f.tenantId === null && f.createdAt < cutoff),
    findReferencedFileIds: async () => new Set([101]),
    markFileDeleted: async (id) => {
      const target = fileRows.find((f) => f.id === id);
      if (target) target.status = 'DELETED';
    },
  });
  assert.equal(failedSweep.cleanedCount, 0);
  assert.equal(fileRows[1]!.status, 'READY');

  // Second pass with storage healthy -> deletes 108 only (retains referenced 101 and fresh 109)
  failStorageDelete = false;
  const okSweep = await cleanupExpiredUploads({
    storage: wrappedProvider,
    now: () => now,
    findExpiredPendingFiles: async () => [],
    findUnattachedReadyFiles: async (cutoff) =>
      fileRows.filter((f) => f.status === 'READY' && f.tenantId === null && f.createdAt < cutoff),
    findReferencedFileIds: async () => new Set([101]),
    markFileDeleted: async (id) => {
      const target = fileRows.find((f) => f.id === id);
      if (target) target.status = 'DELETED';
    },
  });
  assert.equal(okSweep.cleanedCount, 1);
  assert.equal(fileRows[0]!.status, 'READY');
  assert.equal(fileRows[1]!.status, 'DELETED');
  assert.equal(fileRows[2]!.status, 'READY');
  assert.equal(r2.objects.has('org/1/logo.png'), true);
  assert.equal(r2.objects.has('org/1/orphan-old.png'), false);
  assert.equal(r2.objects.has('org/1/fresh-ready.png'), true);
});

function makeUploadedFileRow(overrides: Partial<UploadedFileRecord> & { id: number }): UploadedFileRecord {
  return {
    organizationId: 1,
    ownerUserId: 10,
    tenantId: null,
    fileName: `file-${overrides.id}.png`,
    mimeType: 'image/png',
    sizeBytes: VALID_PNG.length,
    storageKey: `org/1/complaint_photo/file-${overrides.id}.png`,
    provider: 'r2',
    storageLocation: DEFAULT_TEST_R2_LOCATION,
    externalUrl: null,
    contentBase64: null,
    isPrivate: false,
    status: 'READY',
    category: 'COMPLAINT_PHOTO',
    encryptionVersion: 0,
    encryptionKeyVersion: null,
    expiresAt: null,
    deleteAttempts: 0,
    nextDeleteAttemptAt: null,
    lastDeleteError: null,
    deleteClaimToken: null,
    deleteRequestedAt: null,
    deletedAt: null,
    createdAt: new Date('2026-11-20T00:00:00.000Z'),
    ...overrides,
  };
}

function createInMemoryTransactionalDb(initial: {
  uploadedFiles?: UploadedFileRecord[];
  organizations?: Array<Record<string, unknown>>;
  users?: Array<Record<string, unknown>>;
  properties?: Array<Record<string, unknown>>;
  tenants?: Array<Record<string, unknown>>;
  payments?: Array<Record<string, unknown>>;
  invoices?: Array<Record<string, unknown>>;
  complaints?: Array<Record<string, unknown>>;
  auditLogs?: Array<Record<string, unknown>>;
  rateLimitBuckets?: Array<Record<string, unknown>>;
  failUpdateWhen?: (tableName: string, setPatch: Record<string, unknown>) => boolean;
}) {
  const dialect = new PgDialect();
  const committed: Record<string, Array<Record<string, unknown>>> = {
    uploaded_files: (initial.uploadedFiles ?? []).map((r) => ({ ...r })),
    organizations: (initial.organizations ?? []).map((r) => ({ ...r })),
    users: (initial.users ?? []).map((r) => ({ ...r })),
    properties: (initial.properties ?? []).map((r) => ({ ...r })),
    tenants: (initial.tenants ?? []).map((r) => ({ ...r })),
    payments: (initial.payments ?? []).map((r) => ({ ...r })),
    invoices: (initial.invoices ?? []).map((r) => ({ ...r })),
    complaints: (initial.complaints ?? []).map((r) => ({ ...r })),
    audit_logs: (initial.auditLogs ?? []).map((r) => ({ ...r })),
    rate_limit_buckets: (initial.rateLimitBuckets ?? []).map((r) => ({ ...r })),
  };
  let nextInsertId = 10000;
  let txChain = Promise.resolve();
  const activeLocks = new Map<string, Set<unknown>>();
  const lockWaiters = new Map<string, Array<() => void>>();

  const snakeToCamel = (s: string) => s.replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
  const toComparable = (v: unknown) => {
    if (v instanceof Date) return v.getTime();
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) {
      const parsed = Date.parse(v);
      if (!Number.isNaN(parsed)) return parsed;
    }
    return v;
  };

  type Token =
    | { type: 'lparen' }
    | { type: 'rparen' }
    | { type: 'comma' }
    | { type: 'and' }
    | { type: 'or' }
    | { type: 'is' }
    | { type: 'not' }
    | { type: 'null' }
    | { type: 'in' }
    | { type: 'op'; value: '=' | '<>' | '!=' | '<' | '<=' | '>' | '>=' }
    | { type: 'ident'; value: string }
    | { type: 'param'; index: number };

  const tokenizeSql = (sqlText: string): Token[] => {
    const tokens: Token[] = [];
    let i = 0;
    while (i < sqlText.length) {
      const ch = sqlText[i]!;
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (ch === '(') {
        tokens.push({ type: 'lparen' });
        i += 1;
        continue;
      }
      if (ch === ')') {
        tokens.push({ type: 'rparen' });
        i += 1;
        continue;
      }
      if (ch === ',') {
        tokens.push({ type: 'comma' });
        i += 1;
        continue;
      }
      if (ch === '$') {
        const match = /^\$(\d+)/.exec(sqlText.slice(i));
        if (match) {
          tokens.push({ type: 'param', index: Number(match[1]) - 1 });
          i += match[0].length;
          continue;
        }
      }
      if (ch === '"') {
        const end = sqlText.indexOf('"', i + 1);
        const name = sqlText.slice(i + 1, end);
        i = end + 1;
        if (sqlText[i] === '.' && sqlText[i + 1] === '"') {
          const endCol = sqlText.indexOf('"', i + 2);
          const colName = sqlText.slice(i + 2, endCol);
          tokens.push({ type: 'ident', value: snakeToCamel(colName) });
          i = endCol + 1;
        } else {
          tokens.push({ type: 'ident', value: snakeToCamel(name) });
        }
        continue;
      }
      if (sqlText.startsWith('<=', i) || sqlText.startsWith('>=', i) || sqlText.startsWith('<>', i) || sqlText.startsWith('!=', i)) {
        tokens.push({ type: 'op', value: sqlText.slice(i, i + 2) as '<=' | '>=' | '<>' | '!=' });
        i += 2;
        continue;
      }
      if (ch === '=' || ch === '<' || ch === '>') {
        tokens.push({ type: 'op', value: ch });
        i += 1;
        continue;
      }
      const wordMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sqlText.slice(i));
      if (wordMatch) {
        const kw = wordMatch[0].toLowerCase();
        i += wordMatch[0].length;
        if (kw === 'and') tokens.push({ type: 'and' });
        else if (kw === 'or') tokens.push({ type: 'or' });
        else if (kw === 'is') tokens.push({ type: 'is' });
        else if (kw === 'not') tokens.push({ type: 'not' });
        else if (kw === 'null') tokens.push({ type: 'null' });
        else if (kw === 'in') tokens.push({ type: 'in' });
        else tokens.push({ type: 'ident', value: snakeToCamel(kw) });
        continue;
      }
      i += 1;
    }
    return tokens;
  };

  const buildPredicate = (whereSql: SQL | undefined): ((row: Record<string, unknown>) => boolean) => {
    if (!whereSql) return () => true;
    const { sql: sqlText, params } = dialect.sqlToQuery(whereSql);
    const tokens = tokenizeSql(sqlText);
    let pos = 0;

    const parseOr = (): ((row: Record<string, unknown>) => boolean) => {
      let left = parseAnd();
      while (tokens[pos]?.type === 'or') {
        pos += 1;
        const right = parseAnd();
        const prev = left;
        left = (row) => prev(row) || right(row);
      }
      return left;
    };

    const parseAnd = (): ((row: Record<string, unknown>) => boolean) => {
      let left = parseAtom();
      while (tokens[pos]?.type === 'and') {
        pos += 1;
        const right = parseAtom();
        const prev = left;
        left = (row) => prev(row) && right(row);
      }
      return left;
    };

    const parseAtom = (): ((row: Record<string, unknown>) => boolean) => {
      const tok = tokens[pos];
      if (!tok) return () => true;
      if (tok.type === 'lparen') {
        pos += 1;
        const inner = parseOr();
        if (tokens[pos]?.type === 'rparen') pos += 1;
        return inner;
      }
      if (tok.type === 'ident') {
        const field = tok.value;
        pos += 1;
        const next = tokens[pos];
        if (next?.type === 'is') {
          pos += 1;
          if (tokens[pos]?.type === 'not') {
            pos += 2; // not null
            return (row) => row[field] !== null && row[field] !== undefined;
          }
          pos += 1; // null
          return (row) => row[field] === null || row[field] === undefined;
        }
        if (next?.type === 'in') {
          pos += 2; // in (
          const listVals: unknown[] = [];
          while (tokens[pos] && tokens[pos]!.type !== 'rparen') {
            const pTok = tokens[pos]!;
            if (pTok.type === 'param') listVals.push(params[pTok.index]);
            pos += 1;
          }
          if (tokens[pos]?.type === 'rparen') pos += 1;
          return (row) => listVals.includes(row[field]);
        }
        if (next?.type === 'op') {
          const op = next.value;
          pos += 1;
          const pTok = tokens[pos];
          pos += 1;
          const rawVal = pTok?.type === 'param' ? params[pTok.index] : undefined;
          return (row) => {
            const rowVal = row[field];
            if (rowVal === null || rowVal === undefined) return false;
            const a = toComparable(rowVal);
            const b = toComparable(rawVal);
            if (op === '=') return a === b;
            if (op === '<>' || op === '!=') return a !== b;
            if (typeof a === 'number' && typeof b === 'number') {
              if (op === '<') return a < b;
              if (op === '<=') return a <= b;
              if (op === '>') return a > b;
              if (op === '>=') return a >= b;
            }
            return String(a) === String(b);
          };
        }
      }
      pos += 1;
      return () => true;
    };

    return parseOr();
  };

  const lockRow = async (tableName: string, rowId: unknown, skipLocked: boolean, txHeld: Map<string, Set<unknown>>): Promise<boolean> => {
    let lockedSet = activeLocks.get(tableName);
    if (!lockedSet) {
      lockedSet = new Set();
      activeLocks.set(tableName, lockedSet);
    }
    let txSet = txHeld.get(tableName);
    if (!txSet) {
      txSet = new Set();
      txHeld.set(tableName, txSet);
    }
    if (txSet.has(rowId)) return true;
    while (lockedSet.has(rowId)) {
      if (skipLocked) return false;
      await new Promise<void>((resolve) => {
        const q = lockWaiters.get(tableName) ?? [];
        q.push(resolve);
        lockWaiters.set(tableName, q);
      });
    }
    lockedSet.add(rowId);
    txSet.add(rowId);
    return true;
  };

  const releaseTxLocks = (txHeld: Map<string, Set<unknown>>) => {
    for (const [tableName, ids] of txHeld.entries()) {
      const lockedSet = activeLocks.get(tableName);
      if (lockedSet) {
        for (const id of ids) lockedSet.delete(id);
      }
      const waiters = lockWaiters.get(tableName);
      if (waiters && waiters.length > 0) {
        lockWaiters.set(tableName, []);
        for (const w of waiters) w();
      }
    }
  };

  const buildOps = (
    store: Record<string, Array<Record<string, unknown>>>,
    txHeld: Map<string, Set<unknown>> | null
  ) => ({
    select(fields?: Record<string, unknown>) {
      return {
        from(table: unknown) {
          const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
          let whereSql: SQL | undefined;
          let orderBySqls: unknown[] = [];
          let limitVal: number | undefined;
          let lockMode: { strength: string; skipLocked: boolean } | null = null;

          const run = async (): Promise<unknown[]> => {
            const rows = store[tableName] ?? [];
            const pred = buildPredicate(whereSql);
            let matched = rows.filter(pred);

            if (fields && 'totalBytes' in fields) {
              const sum = matched.reduce((acc, r) => acc + Number(r.sizeBytes ?? 0), 0);
              return [{ totalBytes: String(sum) }];
            }
            if (fields && 'total' in fields) {
              return [{ total: matched.length }];
            }

            if (orderBySqls.length > 0) {
              const orderText = orderBySqls
                .map((o) => {
                  try {
                    return dialect.sqlToQuery(o as SQL).sql;
                  } catch {
                    return '';
                  }
                })
                .join(' ');
              matched = [...matched].sort((a, b) => {
                if (orderText.includes('next_delete_attempt_at')) {
                  const ta = a.nextDeleteAttemptAt ? toComparable(a.nextDeleteAttemptAt) : Number.MAX_SAFE_INTEGER;
                  const tb = b.nextDeleteAttemptAt ? toComparable(b.nextDeleteAttemptAt) : Number.MAX_SAFE_INTEGER;
                  if (ta !== tb) return (ta as number) - (tb as number);
                }
                return Number(a.id ?? 0) - Number(b.id ?? 0);
              });
            }

            if (lockMode && txHeld) {
              const acquired: Array<Record<string, unknown>> = [];
              for (const candidate of matched) {
                if (limitVal !== undefined && acquired.length >= limitVal) break;
                const ok = await lockRow(tableName, candidate.id, lockMode.skipLocked, txHeld);
                if (ok) {
                  // Re-read latest committed/staged version in case we waited for an earlier tx
                  const latest = (store[tableName] ?? []).find((r) => r.id === candidate.id);
                  if (latest && pred(latest)) {
                    acquired.push(latest);
                  }
                }
              }
              matched = acquired;
            } else if (limitVal !== undefined) {
              matched = matched.slice(0, limitVal);
            }

            if (!fields) return matched.map((r) => ({ ...r }));
            return matched.map((r) => {
              const out: Record<string, unknown> = {};
              for (const k of Object.keys(fields)) out[k] = r[k];
              return out;
            });
          };

          const chain = {
            innerJoin() {
              return chain;
            },
            where(sqlObj: SQL) {
              whereSql = sqlObj;
              return chain;
            },
            orderBy(...cols: unknown[]) {
              orderBySqls = cols;
              return chain;
            },
            limit(n: number) {
              limitVal = n;
              return chain;
            },
            for(strength: string, cfg?: { skipLocked?: boolean }) {
              lockMode = { strength, skipLocked: Boolean(cfg?.skipLocked) };
              return chain;
            },
            then(resolve: (res: unknown[]) => void, reject?: (err: unknown) => void) {
              return run().then(resolve, reject);
            },
          };
          return chain;
        },
      };
    },
    insert(table: unknown) {
      const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
      return {
        values(vals: Record<string, unknown>) {
          const doInsert = (ignoreConflict = false) => {
            const arr = store[tableName] ?? (store[tableName] = []);
            if (
              ignoreConflict &&
              tableName === 'rate_limit_buckets' &&
              arr.some((existing) => existing.keyHash === vals.keyHash)
            ) {
              return [];
            }
            const row: Record<string, unknown> = {
              ...(tableName === 'rate_limit_buckets'
                ? {}
                : { id: vals.id ?? nextInsertId++, deleteAttempts: 0, createdAt: new Date() }),
              ...vals,
            };
            arr.push(row);
            return [{ ...row }];
          };
          const buildInsertChain = (ignoreConflict: boolean) => ({
            onConflictDoNothing(_opts?: { target?: unknown }) {
              return buildInsertChain(true);
            },
            returning() {
              return Promise.resolve(doInsert(ignoreConflict));
            },
            then(resolve: (v: unknown) => void, reject?: (e: unknown) => void) {
              return Promise.resolve(doInsert(ignoreConflict)).then(resolve, reject);
            },
          });
          return buildInsertChain(false);
        },
      };
    },
    update(table: unknown) {
      const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
      return {
        set(patch: Record<string, unknown>) {
          let whereSql: SQL | undefined;
          const doUpdate = () => {
            if (initial.failUpdateWhen?.(tableName, patch)) {
              throw new Error(`Simulated DB update failure on ${tableName}`);
            }
            const arr = store[tableName] ?? [];
            const pred = buildPredicate(whereSql);
            const updated: Array<Record<string, unknown>> = [];
            for (const row of arr) {
              if (pred(row)) {
                Object.assign(row, patch);
                updated.push({ ...row });
              }
            }
            return updated;
          };
          const chain = {
            where(sqlObj: SQL) {
              whereSql = sqlObj;
              return chain;
            },
            returning() {
              return Promise.resolve(doUpdate());
            },
            then(resolve: (v: unknown[]) => void, reject?: (e: unknown) => void) {
              return Promise.resolve(doUpdate()).then(resolve, reject);
            },
          };
          return chain;
        },
      };
    },
  });

  return {
    ...buildOps(committed, null),
    committed,
    async transaction<T>(fn: (tx: ReturnType<typeof buildOps>) => Promise<T>): Promise<T> {
      const txHeld = new Map<string, Set<unknown>>();
      const staged: Record<string, Array<Record<string, unknown>>> = Object.fromEntries(
        Object.entries(committed).map(([k, arr]) => [k, arr.map((r) => ({ ...r }))])
      );
      try {
        const result = await fn(buildOps(staged, txHeld));
        const commitBarrier = txChain.then(() => {
          for (const key of Object.keys(committed)) {
            const committedById = new Map((committed[key] ?? []).map((r) => [r.id, r]));
            for (const stagedRow of staged[key] ?? []) {
              const prev = committedById.get(stagedRow.id);
              if (!prev) {
                committed[key]!.push({ ...stagedRow });
              } else if (txHeld.get(key)?.has(stagedRow.id) || JSON.stringify(prev) !== JSON.stringify(stagedRow)) {
                Object.assign(prev, stagedRow);
              }
            }
          }
        });
        txChain = commitBarrier.catch(() => {});
        await commitBarrier;
        return result;
      } finally {
        releaseTxLocks(txHeld);
      }
    },
  };
}

test('getFileDeleteRetrySchedule computes exponential 1..128m fast attempts and 24h long-term schedule from attempt 9', () => {
  assert.equal(FILE_DELETE_FAST_ATTEMPTS, 8);
  const base = new Date('2026-12-01T00:00:00.000Z');
  const checks = [
    { attempt: 1, expectedMin: 1, expectedStuck: false },
    { attempt: 7, expectedMin: 64, expectedStuck: false },
    { attempt: 8, expectedMin: 128, expectedStuck: false },
    { attempt: 9, expectedMin: 1440, expectedStuck: true },
    { attempt: 25, expectedMin: 1440, expectedStuck: true },
  ];
  for (const c of checks) {
    const sched = getFileDeleteRetrySchedule(c.attempt, base);
    assert.equal(sched.delayMinutes, c.expectedMin);
    assert.equal(sched.isStuck, c.expectedStuck);
    assert.equal(sched.nextAttemptAt.getTime(), base.getTime() + c.expectedMin * 60_000);
  }
});

test('two-phase DELETE rolls back READY on audit failure, recovers when post-commit DB finalize fails, and preserves local_db contentBase64 until physical absence', async () => {
  const scratchRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pgdesk-stage4-lifecycle-'));
  try {
    // 1. Audit failure inside Phase 1 tx rolls back to READY without calling deleteObject
    const r2 = createInMemoryR2Provider();
    r2.objects.set('org/1/audit-fail.png', { body: VALID_PNG, contentType: 'image/png' });
    const auditDb = createInMemoryTransactionalDb({
      uploadedFiles: [
        makeUploadedFileRow({
          id: 201,
          storageKey: 'org/1/audit-fail.png',
          status: 'READY',
        }),
      ],
    });
    const auditRouter = createFilesRouter({
      database: auditDb as never,
      storage: () => r2.provider,
      authMiddleware: (req: AuthRequest, _res: Response, next: NextFunction) => {
        req.user = { id: 10, organizationId: 1, name: 'O1', email: 'o1@t.local', phone: null, role: 'OWNER', assignedPropertyIds: [] };
        next();
      },
      subscriptionMiddleware: (_req, _res, next) => next(),
      recordAuditTx: async () => {
        throw new Error('Audit write failure');
      },
    });
    const auditApp = express();
    auditApp.use(express.json());
    auditApp.use('/api/files', auditRouter);
    const auditSrv = await startServer(auditApp);
    try {
      const res = await fetch(`${auditSrv.baseUrl}/api/files/201`, { method: 'DELETE' });
      assert.equal(res.status, 500);
      assert.equal(auditDb.committed.uploaded_files[0]!.status, 'READY');
      assert.equal(r2.deleteCalls.length, 0);
      assert.equal(r2.objects.has('org/1/audit-fail.png'), true);
    } finally {
      await closeServer(auditSrv.server);
    }

    // 2. Post-commit DB finalize fails after R2 delete succeeds -> stays DELETE_PENDING -> cleanup finalizes DELETED
    let clock = new Date('2026-12-01T10:00:00.000Z');
    let failFinalize = true;
    const r2Finalize = createInMemoryR2Provider();
    r2Finalize.objects.set('org/1/finalize-fail.png', { body: VALID_PNG, contentType: 'image/png' });
    const finalizeDb = createInMemoryTransactionalDb({
      uploadedFiles: [
        makeUploadedFileRow({
          id: 202,
          storageKey: 'org/1/finalize-fail.png',
          status: 'READY',
        }),
      ],
      failUpdateWhen: (table, patch) =>
        failFinalize && table === 'uploaded_files' && patch.status === 'DELETED',
    });
    const finRouter = createFilesRouter({
      database: finalizeDb as never,
      storage: () => r2Finalize.provider,
      now: () => clock,
      authMiddleware: (req: AuthRequest, _res: Response, next: NextFunction) => {
        req.user = { id: 10, organizationId: 1, name: 'O1', email: 'o1@t.local', phone: null, role: 'OWNER', assignedPropertyIds: [] };
        next();
      },
      subscriptionMiddleware: (_req, _res, next) => next(),
      recordAuditTx: async () => {},
    });
    const finApp = express();
    finApp.use(express.json());
    finApp.use('/api/files', finRouter);
    const finSrv = await startServer(finApp);
    try {
      const delRes = await fetch(`${finSrv.baseUrl}/api/files/202`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      assert.deepEqual(await delRes.json(), { ok: true, storageCleanupPending: true });
      assert.equal(r2Finalize.objects.has('org/1/finalize-fail.png'), false);
      assert.equal(finalizeDb.committed.uploaded_files[0]!.status, 'DELETE_PENDING');

      failFinalize = false;
      clock = new Date('2026-12-01T10:06:00.000Z'); // past 5m lease
      const sweep = await cleanupExpiredUploads({
        database: finalizeDb as never,
        storage: () => r2Finalize.provider,
        now: () => clock,
      });
      assert.equal(sweep.cleanedCount, 1);
      assert.equal(sweep.pendingRetryCount, 0);
      assert.equal(finalizeDb.committed.uploaded_files[0]!.status, 'DELETED');
      assert.ok(finalizeDb.committed.uploaded_files[0]!.deletedAt instanceof Date);
    } finally {
      await closeServer(finSrv.server);
    }

    // 3. local_db preserves contentBase64 on EACCES failure and clears contentBase64 on ENOENT missing disk file
    const localDbProv = resolveStorageProvider('local_db', { uploadRoot: scratchRoot });
    const localDbLoc = localDbProv.getProviderInfo().location!;
    let denyDiskDelete = true;
    const flakeyLocalDb = wrapStorageProvider(localDbProv, {
      async deleteObject(key: string) {
        if (denyDiskDelete) {
          throw Object.assign(new Error('EACCES permission denied'), { code: 'EACCES' });
        }
        return localDbProv.deleteObject(key);
      },
    });
    const localDbState = createInMemoryTransactionalDb({
      uploadedFiles: [
        makeUploadedFileRow({
          id: 203,
          provider: 'local_db',
          storageLocation: localDbLoc,
          storageKey: 'org/1/complaint_photo/missing-on-disk.png',
          contentBase64: VALID_PNG.toString('base64'),
          status: 'READY',
        }),
      ],
    });
    const localRouter = createFilesRouter({
      database: localDbState as never,
      storage: () => flakeyLocalDb,
      now: () => clock,
      authMiddleware: (req: AuthRequest, _res: Response, next: NextFunction) => {
        req.user = { id: 10, organizationId: 1, name: 'O1', email: 'o1@t.local', phone: null, role: 'OWNER', assignedPropertyIds: [] };
        next();
      },
      subscriptionMiddleware: (_req, _res, next) => next(),
      recordAuditTx: async () => {},
    });
    const localApp = express();
    localApp.use(express.json());
    localApp.use('/api/files', localRouter);
    const localSrv = await startServer(localApp);
    try {
      const res = await fetch(`${localSrv.baseUrl}/api/files/203`, { method: 'DELETE' });
      assert.equal(res.status, 200);
      assert.equal(localDbState.committed.uploaded_files[0]!.status, 'DELETE_PENDING');
      assert.equal(localDbState.committed.uploaded_files[0]!.contentBase64, VALID_PNG.toString('base64'));

      // Now allow disk call: disk file never existed (ENOENT -> false), transitions to DELETED & clears contentBase64
      denyDiskDelete = false;
      clock = new Date(clock.getTime() + 2 * 60_000); // past 1m retry schedule
      const sweep = await cleanupExpiredUploads({
        database: localDbState as never,
        storage: () => flakeyLocalDb,
        now: () => clock,
      });
      assert.equal(sweep.cleanedCount, 1);
      assert.equal(localDbState.committed.uploaded_files[0]!.status, 'DELETED');
      assert.equal(localDbState.committed.uploaded_files[0]!.contentBase64, null);
    } finally {
      await closeServer(localSrv.server);
    }
  } finally {
    await fs.rm(scratchRoot, { recursive: true, force: true });
  }
});

test('multi-worker DELETE_PENDING claims enforce lease exclusion, deleteClaimToken CAS, and fail-closed storage_location guards', async () => {
  let clock = new Date('2026-12-01T12:00:00.000Z');
  const r2 = createInMemoryR2Provider();
  r2.objects.set('org/1/slow-race.png', { body: VALID_PNG, contentType: 'image/png' });
  r2.objects.set('org/1/no-ext-url.png', { body: VALID_PNG, contentType: 'image/png' });
  r2.objects.set('org/1/null-loc.png', { body: VALID_PNG, contentType: 'image/png' });

  let pauseDeleteResolve: (() => void) | null = null;
  let worker1EnteredDelete = false;
  let worker1Signal!: () => void;
  const worker1AtDelete = new Promise<void>((resolve) => {
    worker1Signal = resolve;
  });

  let deleteAttemptCount = 0;
  const raceProvider = wrapStorageProvider(r2.provider, {
    async deleteObject(key: string) {
      deleteAttemptCount += 1;
      if (key === 'org/1/slow-race.png' && !worker1EnteredDelete) {
        worker1EnteredDelete = true;
        worker1Signal();
        await new Promise<void>((resolve) => {
          pauseDeleteResolve = resolve;
        });
        throw new Error('Worker 1 timed out after lease expired');
      }
      return r2.provider.deleteObject(key);
    },
  });

  // 1. Multi-worker lease + stale claimToken CAS protection
  const raceDb = createInMemoryTransactionalDb({
    uploadedFiles: [
      makeUploadedFileRow({
        id: 301,
        storageKey: 'org/1/slow-race.png',
        status: 'DELETE_PENDING',
        nextDeleteAttemptAt: new Date('2026-12-01T11:59:00.000Z'),
      }),
    ],
  });

  const worker1Promise = cleanupExpiredUploads({
    database: raceDb as never,
    storage: () => raceProvider,
    now: () => clock,
  });
  await worker1AtDelete;
  const firstToken = raceDb.committed.uploaded_files[0]!.deleteClaimToken;
  assert.ok(typeof firstToken === 'string' && firstToken.length > 0);

  // Worker 2 runs 1 minute later (before 5m lease expires) -> skips row
  clock = new Date('2026-12-01T12:01:00.000Z');
  const beforeLeaseSweep = await cleanupExpiredUploads({
    database: raceDb as never,
    storage: () => raceProvider,
    now: () => clock,
  });
  assert.equal(beforeLeaseSweep.cleanedCount, 0);
  assert.equal(deleteAttemptCount, 1);

  // Advance clock 6 minutes (lease expired) -> Worker 2 reclaims with new token and marks DELETED
  clock = new Date('2026-12-01T12:06:00.000Z');
  const afterLeaseSweep = await cleanupExpiredUploads({
    database: raceDb as never,
    storage: () => raceProvider,
    now: () => clock,
  });
  assert.equal(afterLeaseSweep.cleanedCount, 1);
  assert.equal(raceDb.committed.uploaded_files[0]!.status, 'DELETED');

  // Now unblock slow Worker 1 -> its stale deleteClaimToken must NOT overwrite Worker 2's DELETED row
  pauseDeleteResolve!();
  await worker1Promise;
  assert.equal(raceDb.committed.uploaded_files[0]!.status, 'DELETED');

  // 2. Historical null storageLocation, destination mismatch, provider unavailable, externalUrl: null with valid location, and location restoration
  const otherBucketR2 = resolveStorageProvider('r2', {
    env: {
      R2_ACCOUNT_ID: 'acc-test',
      R2_BUCKET_NAME: 'pgmantra-NEW-BUCKET',
      R2_ACCESS_KEY_ID: 'k',
      R2_SECRET_ACCESS_KEY: 's',
    },
  });
  let unconfiguredProviderCalls = 0;
  const unconfiguredGcs: StorageProvider = {
    providerName: 'gcs',
    getProviderInfo: () => ({
      provider: 'gcs',
      configured: false,
      presignSupported: false,
      bucket: null,
      endpoint: null,
      publicBaseUrl: null,
      location: null,
    }),
    uploadObject: () => {
      throw new Error('nope');
    },
    downloadObject: async () => null,
    async deleteObject() {
      unconfiguredProviderCalls += 1;
      return true;
    },
    objectExists: async () => ({ exists: false }),
    getPresignedUploadUrl: async () => null,
    getPresignedDownloadUrl: async () => null,
    saveBase64File: () => {
      throw new Error('nope');
    },
    getSignedDownloadUrl: async () => null,
    readFileBuffer: async () => null,
  };

  let deleteCallsBeforeLocTests = r2.deleteCalls.length;
  const locDb = createInMemoryTransactionalDb({
    uploadedFiles: [
      makeUploadedFileRow({
        id: 401, // externalUrl: null with valid matching storageLocation -> should succeed
        storageKey: 'org/1/no-ext-url.png',
        externalUrl: null,
        storageLocation: otherBucketR2.getProviderInfo().location!,
        status: 'DELETE_PENDING',
        nextDeleteAttemptAt: new Date('2026-12-01T11:00:00.000Z'),
      }),
      makeUploadedFileRow({
        id: 402, // NULL storage_location -> UNKNOWN_STORAGE_LOCATION (0 deleteObject calls, contentBase64 preserved)
        storageKey: 'org/1/null-loc.png',
        storageLocation: null,
        contentBase64: VALID_PNG.toString('base64'),
        status: 'DELETE_PENDING',
        nextDeleteAttemptAt: new Date('2026-12-01T11:00:00.000Z'),
      }),
      makeUploadedFileRow({
        id: 403, // bucket mismatch -> STORAGE_LOCATION_MISMATCH
        storageKey: 'org/1/mismatch.png',
        storageLocation: 'r2://https://acc-test.r2.cloudflarestorage.com/pgmantra-OLD-BUCKET',
        status: 'DELETE_PENDING',
        nextDeleteAttemptAt: new Date('2026-12-01T11:00:00.000Z'),
      }),
      makeUploadedFileRow({
        id: 404, // unconfigured provider -> PROVIDER_UNAVAILABLE
        provider: 'gcs',
        storageKey: 'org/1/unavail.png',
        storageLocation: 'gcs://https://storage.googleapis.com/pg-gcs',
        status: 'DELETE_PENDING',
        nextDeleteAttemptAt: new Date('2026-12-01T11:00:00.000Z'),
      }),
    ],
  });

  let activeR2ForMismatch = otherBucketR2;
  let mismatchDeleteAttempted = false;
  const spyOtherR2 = wrapStorageProvider(otherBucketR2, {
    getProviderInfo: () => activeR2ForMismatch.getProviderInfo(),
    uploadObject: (p) => activeR2ForMismatch.uploadObject(p),
    downloadObject: (k, b) => activeR2ForMismatch.downloadObject(k, b),
    objectExists: (k) => activeR2ForMismatch.objectExists(k),
    getPresignedUploadUrl: (p) => activeR2ForMismatch.getPresignedUploadUrl(p),
    getPresignedDownloadUrl: (k, e) => activeR2ForMismatch.getPresignedDownloadUrl(k, e),
    saveBase64File: (p) => activeR2ForMismatch.saveBase64File(p),
    async deleteObject(key: string) {
      if (key === 'org/1/mismatch.png' && activeR2ForMismatch === otherBucketR2) {
        mismatchDeleteAttempted = true;
      }
      if (key === 'org/1/null-loc.png') {
        throw new Error('deleteObject must never be called for null storageLocation');
      }
      return false;
    },
  });

  clock = new Date('2026-12-01T12:10:00.000Z');
  const locSweep = await cleanupExpiredUploads({
    database: locDb as never,
    storage: () => spyOtherR2,
    resolveStorageByProvider: (kind) => (kind === 'gcs' ? unconfiguredGcs : spyOtherR2),
    now: () => clock,
  });
  assert.equal(locSweep.cleanedCount, 1); // only 401 deleted
  assert.equal(locSweep.pendingRetryCount, 3);
  assert.equal(locSweep.stuckCount, 2); // 402 + 403
  assert.equal(locSweep.unknownLocationCount, 1);
  assert.equal(locSweep.locationMismatchCount, 1);
  assert.equal(locSweep.providerUnavailableCount, 1);
  assert.equal(mismatchDeleteAttempted, false);
  assert.equal(unconfiguredProviderCalls, 0);
  assert.equal(r2.deleteCalls.length, deleteCallsBeforeLocTests);
  assert.equal(locDb.committed.uploaded_files[1]!.contentBase64, VALID_PNG.toString('base64'));
  assert.equal(locDb.committed.uploaded_files[1]!.status, 'DELETE_PENDING');

  // Restore matching bucket for 403 and advance 24h -> 403 cleans cleanly
  activeR2ForMismatch = resolveStorageProvider('r2', {
    env: {
      R2_ACCOUNT_ID: 'acc-test',
      R2_BUCKET_NAME: 'pgmantra-OLD-BUCKET',
      R2_ACCESS_KEY_ID: 'k',
      R2_SECRET_ACCESS_KEY: 's',
    },
  });
  clock = new Date('2026-12-02T12:11:00.000Z');
  const restoredSweep = await cleanupExpiredUploads({
    database: locDb as never,
    storage: () => spyOtherR2,
    resolveStorageByProvider: (kind) => (kind === 'gcs' ? unconfiguredGcs : spyOtherR2),
    now: () => clock,
  });
  assert.equal(restoredSweep.cleanedCount, 1); // 403 reconciled once matching bucket restored
  assert.equal(locDb.committed.uploaded_files[2]!.status, 'DELETED');
});

test('concurrent POST /upload serializes quota reservation, /confirm fails closed on missing/over-quota size, and cleanup avoids READY >100 starvation', async () => {
  // 1. Concurrent POST /upload serialization with tight 15-byte STARTER/FREE limit
  const r2 = createInMemoryR2Provider();
  const prevSubs = process.env.ENABLE_SUBSCRIPTIONS;
  process.env.ENABLE_SUBSCRIPTIONS = 'true';
  try {
    let usedQuotaBytes = 0;
    const maxAllowedBytes = VALID_PNG.length + 2; // enough for 1 upload, NOT 2
    const quotaDb = createInMemoryTransactionalDb({
      organizations: [
        {
          id: 1,
          planTier: 'FREE',
          subscriptionStatus: 'ACTIVE',
          trialEndsAt: null,
          currentPeriodEnd: null,
        },
      ],
      uploadedFiles: [],
    });
    const concurrentRouter = createFilesRouter({
      database: quotaDb as never,
      storage: () => r2.provider,
      checkUploadRateLimit: () => true,
      checkStorageQuota: async ({ bytesToAdd }) => {
        if (usedQuotaBytes + bytesToAdd > maxAllowedBytes) {
          return { allowed: false, status: 403, code: 'PLAN_LIMIT_EXCEEDED', message: 'Quota exceeded' };
        }
        usedQuotaBytes += bytesToAdd;
        return { allowed: true };
      },
      authMiddleware: (req: AuthRequest, _res: Response, next: NextFunction) => {
        req.user = { id: 10, organizationId: 1, name: 'O1', email: 'o1@t.local', phone: null, role: 'OWNER', assignedPropertyIds: [] };
        next();
      },
      subscriptionMiddleware: (_req, _res, next) => next(),
    });
    const app = express();
    app.use(express.json());
    app.use('/api/files', concurrentRouter);
    const srv = await startServer(app);
    try {
      const [resA, resB] = await Promise.all([
        fetch(`${srv.baseUrl}/api/files/upload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileName: 'c1.png',
            mimeType: 'image/png',
            category: 'COMPLAINT_PHOTO',
            base64Data: VALID_PNG.toString('base64'),
          }),
        }),
        fetch(`${srv.baseUrl}/api/files/upload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileName: 'c2.png',
            mimeType: 'image/png',
            category: 'COMPLAINT_PHOTO',
            base64Data: VALID_PNG.toString('base64'),
          }),
        }),
      ]);
      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [201, 403]);
      assert.equal(quotaDb.committed.uploaded_files.filter((r) => r.status === 'READY').length, 1);
    } finally {
      await closeServer(srv.server);
    }
  } finally {
    if (prevSubs === undefined) delete process.env.ENABLE_SUBSCRIPTIONS;
    else process.env.ENABLE_SUBSCRIPTIONS = prevSubs;
  }

  // 2. /confirm fails closed when head.sizeBytes === undefined OR actual size exceeds quota delta
  const confirmR2 = createInMemoryR2Provider();
  const missingSizeProvider = wrapStorageProvider(confirmR2.provider, {
    objectExists: async () => ({ exists: true, contentType: 'image/png', sizeBytes: undefined }),
  });
  confirmR2.objects.set('org/1/complaint_photo/no-size.png', { body: VALID_PNG, contentType: 'image/png' });
  confirmR2.objects.set('org/1/complaint_photo/delta-too-big.png', {
    body: Buffer.concat([VALID_PNG, Buffer.alloc(64, 0xaa)]),
    contentType: 'image/png',
  });
  let useMissingSize = true;
  const confirmDb = createInMemoryTransactionalDb({
    uploadedFiles: [
      makeUploadedFileRow({
        id: 501,
        storageKey: 'org/1/complaint_photo/no-size.png',
        status: 'PENDING_UPLOAD',
        sizeBytes: VALID_PNG.length,
        expiresAt: new Date('2026-12-01T13:00:00.000Z'),
      }),
      makeUploadedFileRow({
        id: 502,
        storageKey: 'org/1/complaint_photo/delta-too-big.png',
        status: 'PENDING_UPLOAD',
        sizeBytes: VALID_PNG.length,
        expiresAt: new Date('2026-12-01T13:00:00.000Z'),
      }),
    ],
  });
  const confirmRouter = createFilesRouter({
    database: confirmDb as never,
    storage: () => (useMissingSize ? missingSizeProvider : confirmR2.provider),
    now: () => new Date('2026-12-01T12:00:00.000Z'),
    checkStorageQuota: async ({ bytesToAdd }) =>
      bytesToAdd > 20
        ? { allowed: false, status: 403, code: 'PLAN_LIMIT_EXCEEDED', message: 'Delta over quota' }
        : { allowed: true },
    authMiddleware: (req: AuthRequest, _res: Response, next: NextFunction) => {
      req.user = { id: 10, organizationId: 1, name: 'O1', email: 'o1@t.local', phone: null, role: 'OWNER', assignedPropertyIds: [] };
      next();
    },
    subscriptionMiddleware: (_req, _res, next) => next(),
  });
  const confirmApp = express();
  confirmApp.use(express.json());
  confirmApp.use('/api/files', confirmRouter);
  const confirmSrv = await startServer(confirmApp);
  try {
    const res501 = await fetch(`${confirmSrv.baseUrl}/api/files/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: 501 }),
    });
    assert.equal(res501.status, 400);
    assert.equal(confirmDb.committed.uploaded_files[0]!.status, 'DELETED');
    assert.equal(confirmR2.objects.has('org/1/complaint_photo/no-size.png'), false);

    useMissingSize = false;
    const res502 = await fetch(`${confirmSrv.baseUrl}/api/files/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: 502 }),
    });
    assert.equal(res502.status, 403);
    assert.equal(confirmDb.committed.uploaded_files[1]!.status, 'DELETED');
    assert.equal(confirmR2.objects.has('org/1/complaint_photo/delta-too-big.png'), false);
  } finally {
    await closeServer(confirmSrv.server);
  }

  // 3. cleanupExpiredUploads non-starvation across >100 referenced READY rows
  const starvationR2 = createInMemoryR2Provider();
  const starvationRows: UploadedFileRecord[] = [];
  const referencedIds = new Set<number>();
  for (let i = 1; i <= 120; i += 1) {
    referencedIds.add(i);
    starvationR2.objects.set(`org/1/ref-${i}.png`, { body: VALID_PNG, contentType: 'image/png' });
    starvationRows.push(
      makeUploadedFileRow({
        id: i,
        storageKey: `org/1/ref-${i}.png`,
        status: 'READY',
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      })
    );
  }
  for (let j = 121; j <= 122; j += 1) {
    starvationR2.objects.set(`org/1/orphan-${j}.png`, { body: VALID_PNG, contentType: 'image/png' });
    starvationRows.push(
      makeUploadedFileRow({
        id: j,
        storageKey: `org/1/orphan-${j}.png`,
        status: 'READY',
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      })
    );
  }
  const starvationDb = createInMemoryTransactionalDb({ uploadedFiles: starvationRows });
  const starvationSweep = await cleanupExpiredUploads({
    database: starvationDb as never,
    storage: () => starvationR2.provider,
    now: () => new Date('2026-12-01T00:00:00.000Z'),
    findReferencedFileIds: async (_orgId, ids) => new Set(ids.filter((id) => referencedIds.has(id))),
  });
  assert.equal(starvationSweep.cleanedCount, 2);
  assert.equal(starvationDb.committed.uploaded_files.find((r) => r.id === 121)!.status, 'DELETED');
  assert.equal(starvationDb.committed.uploaded_files.find((r) => r.id === 122)!.status, 'DELETED');
  assert.equal(starvationDb.committed.uploaded_files.find((r) => r.id === 1)!.status, 'READY');
});

test('Stage 2 attachment routes reject non-READY / lost-race uploaded_files atomically inside transactions', async () => {
  const [
    { createUpdateTenantHandler },
    { createTenantPortalRouter },
    { createPostComplaintHandler },
    { createAccountRouter },
    { createPropertyWriteHandlers },
  ] = await Promise.all([
    import('./tenants.ts'),
    import('./tenantPortal.ts'),
    import('./operations.ts'),
    import('./account.ts'),
    import('./properties.ts'),
  ]);

  // 1. PATCH /api/tenants/:id rejects DELETE_PENDING KYC doc inside tx
  const tenantDb = createInMemoryTransactionalDb({
    tenants: [
      {
        id: 1,
        organizationId: 1,
        propertyId: 100,
        name: 'T1',
        phone: '9876543210',
        photoUrl: null,
        occupation: 'Resident',
        idType: 'Aadhaar',
        idDocumentUrl: null,
        deletedAt: null,
      },
    ],
    uploadedFiles: [
      makeUploadedFileRow({
        id: 701,
        organizationId: 1,
        ownerUserId: 10,
        isPrivate: true,
        status: 'DELETE_PENDING',
        tenantId: null,
      }),
    ],
  });
  const tenantApp = express();
  tenantApp.use(express.json());
  tenantApp.patch(
    '/api/tenants/:id',
    (req: AuthRequest, _res, next) => {
      req.user = { id: 10, organizationId: 1, name: 'O1', email: 'o1@t.local', phone: null, role: 'OWNER', assignedPropertyIds: [] };
      next();
    },
    createUpdateTenantHandler({ database: tenantDb as never })
  );
  const tenantSrv = await startServer(tenantApp);
  try {
    const res = await fetch(`${tenantSrv.baseUrl}/api/tenants/1`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Renamed', idDocumentUrl: '/api/files/701' }),
    });
    assert.equal(res.status, 403);
    assert.equal(tenantDb.committed.tenants[0]!.name, 'T1');
  } finally {
    await closeServer(tenantSrv.server);
  }

  // 2. PATCH /api/tenant/profile & POST /api/tenant/payments & POST /api/tenant/complaints
  const portalDb = createInMemoryTransactionalDb({
    tenants: [
      {
        id: 2,
        organizationId: 1,
        propertyId: 100,
        userId: 12,
        name: 'Resident',
        phone: '9876543210',
        photoUrl: null,
        status: 'ACTIVE',
        kycVerifiedStatus: 'PENDING',
        idType: 'Aadhaar',
        idDocumentUrl: null,
        deletedAt: null,
      },
    ],
    invoices: [
      {
        id: 50,
        organizationId: 1,
        tenantId: 2,
        propertyId: 100,
        amount: 5000,
      },
    ],
    payments: [],
    uploadedFiles: [
      makeUploadedFileRow({
        id: 702,
        organizationId: 1,
        ownerUserId: 12,
        isPrivate: false,
        status: 'DELETE_PENDING',
        tenantId: null,
      }),
      makeUploadedFileRow({
        id: 703,
        organizationId: 1,
        ownerUserId: 12,
        isPrivate: true,
        status: 'READY',
        category: 'PAYMENT_PROOF',
        tenantId: null,
      }),
    ],
  });
  // Simulate concurrent loss right on uploadedFiles update during POST /payments
  const portalDbWithPayLoss = {
    ...portalDb,
    async transaction<T>(fn: (tx: never) => Promise<T>): Promise<T> {
      return portalDb.transaction(async (tx) => {
        const origUpdate = tx.update;
        const wrappedTx = {
          ...tx,
          update(table: unknown) {
            const tableName = String((table as Record<symbol, unknown>)?.[Symbol.for('drizzle:Name')] ?? '');
            const chain = origUpdate(table);
            if (tableName === 'uploaded_files') {
              return {
                set(patch: Record<string, unknown>) {
                  const inner = chain.set(patch);
                  return {
                    where(w: unknown) {
                      inner.where(w as SQL);
                      return { returning: async () => [] }; // lose CAS returning check!
                    },
                  };
                },
              };
            }
            return chain;
          },
        };
        return fn(wrappedTx as never);
      });
    },
  };
  const portalApp = express();
  portalApp.use(express.json());
  portalApp.use(
    '/api/tenant',
    createTenantPortalRouter({
      db: portalDbWithPayLoss as never,
      authenticate: (req: AuthRequest, _res, next) => {
        req.user = { id: 12, organizationId: 1, name: 'T1', email: 't1@t.local', phone: '9876543210', role: 'TENANT', assignedPropertyIds: [100] };
        next();
      },
    })
  );
  const portalSrv = await startServer(portalApp);
  try {
    const profRes = await fetch(`${portalSrv.baseUrl}/api/tenant/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Student New', photoUrl: '/api/files/702' }),
    });
    assert.equal(profRes.status, 403);
    assert.equal(portalDb.committed.tenants[0]!.name, 'Resident');

    const compRes = await fetch(`${portalSrv.baseUrl}/api/tenant/complaints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Tap leak',
        description: 'Bathroom tap leak',
        category: 'PLUMBING',
        photoUrl: '/api/files/702',
      }),
    });
    assert.equal(compRes.status, 403);
    assert.equal(portalDb.committed.complaints.length, 0);

    const payRes = await fetch(`${portalSrv.baseUrl}/api/tenant/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invoiceId: 50,
        amount: 5000,
        reference: 'UTR123456',
        screenshotUrl: '/api/files/703',
        idempotencyKey: 'idem-pay-race-1',
      }),
    });
    assert.equal(payRes.status, 409);
    assert.equal(portalDb.committed.payments.length, 0);
  } finally {
    await closeServer(portalSrv.server);
  }

  // 3. POST /api/complaints (operations) rejects non-READY photo inside tx
  const opsDb = createInMemoryTransactionalDb({
    tenants: [{ id: 1, organizationId: 1, propertyId: 100 }],
    uploadedFiles: [
      makeUploadedFileRow({ id: 704, organizationId: 1, ownerUserId: 10, status: 'DELETE_PENDING' }),
    ],
  });
  const opsApp = express();
  opsApp.use(express.json());
  opsApp.post(
    '/api/complaints',
    (req: AuthRequest, _res, next) => {
      req.user = { id: 10, organizationId: 1, name: 'O1', email: 'o1@t.local', phone: null, role: 'OWNER', assignedPropertyIds: [] };
      next();
    },
    createPostComplaintHandler({ database: opsDb as never, auditTxWriter: async () => {} })
  );
  const opsSrv = await startServer(opsApp);
  try {
    const res = await fetch(`${opsSrv.baseUrl}/api/complaints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: 1,
        title: 'Tap Leak',
        description: 'Bathroom tap leak',
        category: 'PLUMBING',
        photoUrl: '/api/files/704',
      }),
    });
    assert.equal(res.status, 403);
    assert.equal(opsDb.committed.complaints.length, 0);
  } finally {
    await closeServer(opsSrv.server);
  }

  // 4. PATCH /api/account/profile & POST/PATCH /api/properties reject non-READY files inside tx
  const accPropDb = createInMemoryTransactionalDb({
    users: [{ id: 10, organizationId: 1, name: 'Owner', email: 'o1@t.local', photoUrl: null }],
    organizations: [{ id: 1, planTier: 'PRO', subscriptionStatus: 'ACTIVE', trialEndsAt: null, currentPeriodEnd: null }],
    properties: [{ id: 9, organizationId: 1, name: 'Hostel A', photos: [], deletedAt: null }],
    uploadedFiles: [
      makeUploadedFileRow({ id: 705, organizationId: 1, ownerUserId: 10, status: 'DELETE_PENDING' }),
    ],
  });
  const { createPropertyHandler, updatePropertyHandler } = createPropertyWriteHandlers({
    database: accPropDb as never,
    auditTxWriter: async () => {},
  });
  const accPropApp = express();
  accPropApp.use(express.json());
  accPropApp.use(
    '/api/account',
    createAccountRouter({
      database: accPropDb as never,
      authMiddleware: (req: AuthRequest, _res, next) => {
        req.user = { id: 10, organizationId: 1, name: 'Owner', email: 'o1@t.local', phone: null, role: 'OWNER', assignedPropertyIds: [] };
        next();
      },
      recordAudit: async () => {},
    })
  );
  accPropApp.post(
    '/api/properties',
    (req: AuthRequest, _res, next) => {
      req.user = { id: 10, organizationId: 1, name: 'Owner', email: 'o1@t.local', phone: null, role: 'OWNER', assignedPropertyIds: [] };
      next();
    },
    createPropertyHandler
  );
  accPropApp.patch(
    '/api/properties/:id',
    (req: AuthRequest, _res, next) => {
      req.user = { id: 10, organizationId: 1, name: 'Owner', email: 'o1@t.local', phone: null, role: 'OWNER', assignedPropertyIds: [] };
      next();
    },
    updatePropertyHandler
  );
  const accPropSrv = await startServer(accPropApp);
  try {
    const accRes = await fetch(`${accPropSrv.baseUrl}/api/account/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Changed', photoUrl: '/api/files/705' }),
    });
    assert.equal(accRes.status, 403);
    assert.equal(accPropDb.committed.users[0]!.name, 'Owner');

    const createPropRes = await fetch(`${accPropSrv.baseUrl}/api/properties`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'New Hostel',
        address: '123 Main Street',
        city: 'Bengaluru',
        locality: 'HSR Layout',
        genderType: 'COED',
        contactName: 'Owner 1',
        contactPhone: '9876543210',
        photos: ['/api/files/705'],
      }),
    });
    assert.equal(createPropRes.status, 403);
    assert.equal(accPropDb.committed.properties.length, 1);

    const patchPropRes = await fetch(`${accPropSrv.baseUrl}/api/properties/9`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Updated Hostel A',
        address: '123 Main',
        city: 'Bengaluru',
        locality: 'HSR',
        genderType: 'COED',
        photos: ['/api/files/705'],
      }),
    });
    assert.equal(patchPropRes.status, 403);
    assert.equal(accPropDb.committed.properties[0]!.name, 'Hostel A');
  } finally {
    await closeServer(accPropSrv.server);
  }
});

test('stale-worker successful deletion after lease loss returns claim_lost and never double-counts cleanedCount', async () => {
  let clock = new Date('2026-12-01T14:00:00.000Z');
  const r2 = createInMemoryR2Provider();
  r2.objects.set('org/1/stale-success.png', { body: VALID_PNG, contentType: 'image/png' });

  let unblockWorker1Delete!: () => void;
  let signalWorker1Entered!: () => void;
  const worker1Entered = new Promise<void>((resolve) => {
    signalWorker1Entered = resolve;
  });
  let worker1Paused = false;

  const provider = wrapStorageProvider(r2.provider, {
    async deleteObject(key: string) {
      if (key === 'org/1/stale-success.png' && !worker1Paused) {
        worker1Paused = true;
        signalWorker1Entered();
        await new Promise<void>((resolve) => {
          unblockWorker1Delete = resolve;
        });
        // Even though the remote object is already gone/deleted, physical delete reports idempotent success/false
        return r2.provider.deleteObject(key);
      }
      return r2.provider.deleteObject(key);
    },
  });

  const dbState = createInMemoryTransactionalDb({
    uploadedFiles: [
      makeUploadedFileRow({
        id: 801,
        storageKey: 'org/1/stale-success.png',
        status: 'DELETE_PENDING',
        nextDeleteAttemptAt: new Date('2026-12-01T13:59:00.000Z'),
      }),
    ],
  });

  const worker1Promise = cleanupExpiredUploads({
    database: dbState as never,
    storage: () => provider,
    now: () => clock,
  });
  await worker1Entered;

  // Worker 2 waits until 5m lease expires, reclaims row 801, deletes storage object, and finalizes DELETED
  const worker2Time = new Date('2026-12-01T14:06:00.000Z');
  clock = worker2Time;
  const worker2Result = await cleanupExpiredUploads({
    database: dbState as never,
    storage: () => provider,
    now: () => clock,
  });
  assert.equal(worker2Result.cleanedCount, 1);
  assert.equal(worker2Result.pendingRetryCount, 0);
  assert.equal(dbState.committed.uploaded_files[0]!.status, 'DELETED');
  assert.equal((dbState.committed.uploaded_files[0]!.deletedAt as Date).getTime(), worker2Time.getTime());

  // Now Worker 1 resumes at a later time and completes its storage deletion without error
  clock = new Date('2026-12-01T14:07:00.000Z');
  unblockWorker1Delete();
  const worker1Result = await worker1Promise;
  assert.equal(worker1Result.cleanedCount, 0);
  assert.equal(worker1Result.pendingRetryCount, 0);
  assert.equal(dbState.committed.uploaded_files[0]!.status, 'DELETED');
  assert.equal((dbState.committed.uploaded_files[0]!.deletedAt as Date).getTime(), worker2Time.getTime());
});

test('Stage B orphan cleanup persists cursor across runs beyond 5,000 rows, resets at end of scan, and discovers behind-cursor orphans', async () => {
  const r2 = createInMemoryR2Provider();
  const rows: UploadedFileRecord[] = [];
  const referencedIds = new Set<number>();

  for (let id = 1; id <= 5200; id += 1) {
    referencedIds.add(id);
    rows.push(
      makeUploadedFileRow({
        id,
        storageKey: `org/1/ref-${id}.png`,
        status: 'READY',
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      })
    );
  }
  r2.objects.set('org/1/ref-42.png', { body: VALID_PNG, contentType: 'image/png' });
  r2.objects.set('org/1/orphan-5201.png', { body: VALID_PNG, contentType: 'image/png' });
  rows.push(
    makeUploadedFileRow({
      id: 5201,
      storageKey: 'org/1/orphan-5201.png',
      status: 'READY',
      createdAt: new Date('2026-11-01T00:00:00.000Z'),
    })
  );

  const dbState = createInMemoryTransactionalDb({ uploadedFiles: rows });
  let clock = new Date('2026-12-01T00:00:00.000Z');
  const getCursor = () =>
    Number(
      dbState.committed.rate_limit_buckets.find(
        (b) => b.keyHash === 'cron:cleanup-uploads:stage-b-cursor:v1'
      )?.count ?? -1
    );

  // Run 1: Bounded scan covers 1..5000 and persists cursor=5000 without touching 5201
  const sweep1 = await cleanupExpiredUploads({
    database: dbState as never,
    storage: () => r2.provider,
    now: () => clock,
    findReferencedFileIds: async (_orgId, ids) => new Set(ids.filter((id) => referencedIds.has(id))),
  });
  assert.equal(sweep1.cleanedCount, 0);
  assert.equal(getCursor(), 5000);
  assert.equal(dbState.committed.uploaded_files.find((r) => r.id === 5201)!.status, 'READY');

  // Make id=42 behind the cursor newly eligible while cursor sits at 5000
  referencedIds.delete(42);

  // Run 2: Continues from cursor 5000 -> cleans 5201, reaches end of scan, and resets cursor to 0
  clock = new Date('2026-12-01T01:00:00.000Z');
  const sweep2 = await cleanupExpiredUploads({
    database: dbState as never,
    storage: () => r2.provider,
    now: () => clock,
    findReferencedFileIds: async (_orgId, ids) => new Set(ids.filter((id) => referencedIds.has(id))),
  });
  assert.equal(sweep2.cleanedCount, 1);
  assert.equal(getCursor(), 0);
  assert.equal(dbState.committed.uploaded_files.find((r) => r.id === 5201)!.status, 'DELETED');
  assert.equal(dbState.committed.uploaded_files.find((r) => r.id === 42)!.status, 'READY');

  // Run 3: Restarts from reset cursor 0 and discovers behind-cursor orphan 42
  clock = new Date('2026-12-01T02:00:00.000Z');
  const sweep3 = await cleanupExpiredUploads({
    database: dbState as never,
    storage: () => r2.provider,
    now: () => clock,
    findReferencedFileIds: async (_orgId, ids) => new Set(ids.filter((id) => referencedIds.has(id))),
  });
  assert.equal(sweep3.cleanedCount, 1);
  assert.equal(getCursor(), 5000);
  assert.equal(dbState.committed.uploaded_files.find((r) => r.id === 42)!.status, 'DELETED');
  assert.equal(dbState.committed.uploaded_files.find((r) => r.id === 1)!.status, 'READY');
  assert.equal(dbState.committed.uploaded_files.find((r) => r.id === 5200)!.status, 'READY');

  // Edge case: exact boundary cursor=5200 with no rows above 5200 wraps to 0 within same run and discovers new behind-cursor orphan
  const bucketRow = dbState.committed.rate_limit_buckets.find(
    (b) => b.keyHash === 'cron:cleanup-uploads:stage-b-cursor:v1'
  )!;
  bucketRow.count = 5200;
  r2.objects.set('org/1/ref-77.png', { body: VALID_PNG, contentType: 'image/png' });
  referencedIds.delete(77);

  clock = new Date('2026-12-01T03:00:00.000Z');
  const wrapSweep = await cleanupExpiredUploads({
    database: dbState as never,
    storage: () => r2.provider,
    now: () => clock,
    findReferencedFileIds: async (_orgId, ids) => new Set(ids.filter((id) => referencedIds.has(id))),
  });
  assert.equal(wrapSweep.cleanedCount, 1);
  assert.equal(dbState.committed.uploaded_files.find((r) => r.id === 77)!.status, 'DELETED');
});

test('cleanupExpiredUploads preserves global behavior and production cursor key when optional scoping dependencies are omitted', async () => {
  const clock = new Date('2026-12-01T15:00:00.000Z');
  const r2 = createInMemoryR2Provider();
  for (const key of [
    'org/1/exp.png',
    'org/1/orphan.png',
    'org/1/dp.png',
    'org/2/exp.png',
    'org/2/orphan.png',
    'org/2/dp.png',
  ]) {
    r2.objects.set(key, { body: VALID_PNG, contentType: 'image/png' });
  }

  const dbState = createInMemoryTransactionalDb({
    uploadedFiles: [
      makeUploadedFileRow({ id: 1, organizationId: 1, storageKey: 'org/1/exp.png', status: 'PENDING_UPLOAD', expiresAt: new Date('2026-12-01T14:00:00.000Z') }),
      makeUploadedFileRow({ id: 2, organizationId: 1, storageKey: 'org/1/orphan.png', status: 'READY', createdAt: new Date('2026-11-01T00:00:00.000Z') }),
      makeUploadedFileRow({ id: 3, organizationId: 1, storageKey: 'org/1/dp.png', status: 'DELETE_PENDING', nextDeleteAttemptAt: new Date('2026-12-01T14:30:00.000Z') }),
      makeUploadedFileRow({ id: 4, organizationId: 2, storageKey: 'org/2/exp.png', status: 'PENDING_UPLOAD', expiresAt: new Date('2026-12-01T14:00:00.000Z') }),
      makeUploadedFileRow({ id: 5, organizationId: 2, storageKey: 'org/2/orphan.png', status: 'READY', createdAt: new Date('2026-11-01T00:00:00.000Z') }),
      makeUploadedFileRow({ id: 6, organizationId: 2, storageKey: 'org/2/dp.png', status: 'DELETE_PENDING', nextDeleteAttemptAt: new Date('2026-12-01T14:30:00.000Z') }),
    ],
  });

  const sweep = await cleanupExpiredUploads({
    database: dbState as never,
    storage: () => r2.provider,
    now: () => clock,
  });

  assert.equal(sweep.cleanedCount, 6);
  assert.equal(dbState.committed.uploaded_files.every((r) => r.status === 'DELETED'), true);
  const prodCursor = dbState.committed.rate_limit_buckets.find(
    (b) => b.keyHash === DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY
  );
  assert.ok(prodCursor);
  assert.equal(prodCursor.count, 0);
});

test('cleanupExpiredUploads with scopeOrganizationIds and stageBCursorKey never selects or mutates another organization rows', async () => {
  const clock = new Date('2026-12-01T15:00:00.000Z');
  const r2 = createInMemoryR2Provider();
  for (const key of [
    'org/1/exp.png',
    'org/1/orphan.png',
    'org/1/dp.png',
    'org/2/exp.png',
    'org/2/orphan.png',
    'org/2/dp.png',
    'org/2/stuck.png',
  ]) {
    r2.objects.set(key, { body: VALID_PNG, contentType: 'image/png' });
  }

  const dbState = createInMemoryTransactionalDb({
    uploadedFiles: [
      makeUploadedFileRow({ id: 11, organizationId: 1, storageKey: 'org/1/exp.png', status: 'PENDING_UPLOAD', expiresAt: new Date('2026-12-01T14:00:00.000Z') }),
      makeUploadedFileRow({ id: 12, organizationId: 1, storageKey: 'org/1/orphan.png', status: 'READY', createdAt: new Date('2026-11-01T00:00:00.000Z') }),
      makeUploadedFileRow({ id: 13, organizationId: 1, storageKey: 'org/1/dp.png', status: 'DELETE_PENDING', nextDeleteAttemptAt: new Date('2026-12-01T14:30:00.000Z') }),
      makeUploadedFileRow({
        id: 14,
        organizationId: 1,
        storageKey: 'org/1/stuck.png',
        storageLocation: null,
        status: 'DELETE_PENDING',
        deleteAttempts: 9,
        nextDeleteAttemptAt: new Date('2026-12-02T15:00:00.000Z'),
        lastDeleteError: 'UNKNOWN_STORAGE_LOCATION: missing',
      }),
      makeUploadedFileRow({ id: 21, organizationId: 2, storageKey: 'org/2/exp.png', status: 'PENDING_UPLOAD', expiresAt: new Date('2026-12-01T14:00:00.000Z') }),
      makeUploadedFileRow({ id: 22, organizationId: 2, storageKey: 'org/2/orphan.png', status: 'READY', createdAt: new Date('2026-11-01T00:00:00.000Z') }),
      makeUploadedFileRow({ id: 23, organizationId: 2, storageKey: 'org/2/dp.png', status: 'DELETE_PENDING', nextDeleteAttemptAt: new Date('2026-12-01T14:30:00.000Z') }),
      makeUploadedFileRow({
        id: 24,
        organizationId: 2,
        storageKey: 'org/2/stuck.png',
        storageLocation: null,
        status: 'DELETE_PENDING',
        deleteAttempts: 9,
        nextDeleteAttemptAt: new Date('2026-12-02T15:00:00.000Z'),
        lastDeleteError: 'UNKNOWN_STORAGE_LOCATION: missing',
      }),
    ],
  });

  const sweep = await cleanupExpiredUploads({
    database: dbState as never,
    storage: () => r2.provider,
    now: () => clock,
    scopeOrganizationIds: [1],
    stageBCursorKey: 'cron:cleanup-uploads:stage-b-cursor:test:org1-only',
  });

  assert.equal(sweep.cleanedCount, 3);
  assert.equal(sweep.pendingRetryCount, 1);
  assert.equal(sweep.stuckCount, 1);
  assert.equal(sweep.unknownLocationCount, 1);
  assert.equal(dbState.committed.uploaded_files.find((r) => r.id === 11)!.status, 'DELETED');
  assert.equal(dbState.committed.uploaded_files.find((r) => r.id === 12)!.status, 'DELETED');
  assert.equal(dbState.committed.uploaded_files.find((r) => r.id === 13)!.status, 'DELETED');
  assert.equal(dbState.committed.uploaded_files.find((r) => r.id === 21)!.status, 'PENDING_UPLOAD');
  assert.equal(dbState.committed.uploaded_files.find((r) => r.id === 22)!.status, 'READY');
  assert.equal(dbState.committed.uploaded_files.find((r) => r.id === 23)!.status, 'DELETE_PENDING');
  assert.equal(dbState.committed.uploaded_files.find((r) => r.id === 23)!.deleteClaimToken, null);
  assert.equal(r2.objects.has('org/2/exp.png'), true);
  assert.equal(r2.objects.has('org/2/orphan.png'), true);
  assert.equal(r2.objects.has('org/2/dp.png'), true);
});

test('cleanupExpiredUploads fails closed on empty or invalid scopeOrganizationIds and invalid or missing stageBCursorKey', async () => {
  const r2 = createInMemoryR2Provider();
  r2.objects.set('org/1/orphan.png', { body: VALID_PNG, contentType: 'image/png' });
  const dbState = createInMemoryTransactionalDb({
    uploadedFiles: [
      makeUploadedFileRow({ id: 1, organizationId: 1, storageKey: 'org/1/orphan.png', status: 'READY', createdAt: new Date('2026-11-01T00:00:00.000Z') }),
    ],
  });
  let dbCalls = 0;
  const spyDb = {
    select(...args: unknown[]) {
      dbCalls += 1;
      return dbState.select(...(args as []));
    },
    insert(table: unknown) {
      dbCalls += 1;
      return dbState.insert(table);
    },
    update(table: unknown) {
      dbCalls += 1;
      return dbState.update(table);
    },
    transaction<T>(fn: (tx: never) => Promise<T>) {
      dbCalls += 1;
      return dbState.transaction(fn as never);
    },
  };

  for (const invalidDeps of [
    { scopeOrganizationIds: [], stageBCursorKey: 'cron:cleanup-uploads:stage-b-cursor:test:empty' },
    { scopeOrganizationIds: [] },
    { scopeOrganizationIds: [0], stageBCursorKey: 'cron:cleanup-uploads:stage-b-cursor:test:zero' },
    { scopeOrganizationIds: [-3], stageBCursorKey: 'cron:cleanup-uploads:stage-b-cursor:test:neg' },
    { scopeOrganizationIds: [1] },
    { scopeOrganizationIds: [1], stageBCursorKey: DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY },
    { scopeOrganizationIds: [1], stageBCursorKey: '   ' },
    { scopeOrganizationIds: [1], stageBCursorKey: 'bad key with spaces' },
    { scopeOrganizationIds: [1], stageBCursorKey: 'a'.repeat(64) },
  ]) {
    await assert.rejects(() =>
      cleanupExpiredUploads({
        database: spyDb as never,
        storage: () => r2.provider,
        now: () => new Date('2026-12-01T15:00:00.000Z'),
        ...invalidDeps,
      })
    );
  }

  assert.equal(dbCalls, 0);
  assert.equal(r2.objects.has('org/1/orphan.png'), true);
  assert.equal(dbState.committed.uploaded_files[0]!.status, 'READY');
  assert.equal(dbState.committed.rate_limit_buckets.length, 0);
});

test('cleanupExpiredUploads with custom stageBCursorKey never reads or modifies the production cursor', async () => {
  const clock = new Date('2026-12-01T15:00:00.000Z');
  const prodResetAt = new Date('2035-01-01T00:00:00.000Z');
  const r2 = createInMemoryR2Provider();
  r2.objects.set('org/1/early-orphan.png', { body: VALID_PNG, contentType: 'image/png' });

  const dbState = createInMemoryTransactionalDb({
    uploadedFiles: [
      makeUploadedFileRow({
        id: 10,
        organizationId: 1,
        storageKey: 'org/1/early-orphan.png',
        status: 'READY',
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      }),
    ],
    rateLimitBuckets: [
      {
        keyHash: DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY,
        count: 4321,
        resetAt: prodResetAt,
      },
    ],
  });

  const sweep = await cleanupExpiredUploads({
    database: dbState as never,
    storage: () => r2.provider,
    now: () => clock,
    scopeOrganizationIds: [1],
    stageBCursorKey: 'cron:cleanup-uploads:stage-b-cursor:test:isolated-cursor',
  });

  assert.equal(sweep.cleanedCount, 1);
  assert.equal(dbState.committed.uploaded_files[0]!.status, 'DELETED');
  const prodRow = dbState.committed.rate_limit_buckets.find(
    (b) => b.keyHash === DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY
  );
  const customRow = dbState.committed.rate_limit_buckets.find(
    (b) => b.keyHash === 'cron:cleanup-uploads:stage-b-cursor:test:isolated-cursor'
  );
  assert.equal(prodRow?.count, 4321);
  assert.equal((prodRow?.resetAt as Date).getTime(), prodResetAt.getTime());
  assert.equal(customRow?.count, 0);
});

test('cleanupExpiredUploads stale cursor update cannot overwrite a newer cursor value', async () => {
  const clock = new Date('2026-12-01T15:00:00.000Z');
  const r2 = createInMemoryR2Provider();
  const rows: UploadedFileRecord[] = [];
  const referencedIds = new Set<number>();
  for (let id = 1; id <= 5150; id += 1) {
    referencedIds.add(id);
    rows.push(
      makeUploadedFileRow({
        id,
        organizationId: 1,
        storageKey: `org/1/ref-${id}.png`,
        status: 'READY',
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      })
    );
  }

  const cursorKey = 'cron:cleanup-uploads:stage-b-cursor:test:stale-cas';
  const dbState = createInMemoryTransactionalDb({
    uploadedFiles: rows,
    rateLimitBuckets: [
      {
        keyHash: cursorKey,
        count: 0,
        resetAt: new Date('9999-12-31T00:00:00.000Z'),
      },
    ],
  });

  let simulatedConcurrentAdvance = false;
  const sweep = await cleanupExpiredUploads({
    database: dbState as never,
    storage: () => r2.provider,
    now: () => clock,
    scopeOrganizationIds: [1],
    stageBCursorKey: cursorKey,
    findReferencedFileIds: async (_orgId, ids) => {
      if (!simulatedConcurrentAdvance && ids.includes(5000)) {
        simulatedConcurrentAdvance = true;
        // Simulate another worker advancing the cursor to 5100 before Worker A commits nextCursor=5000
        dbState.committed.rate_limit_buckets.find((b) => b.keyHash === cursorKey)!.count = 5100;
      }
      return new Set(ids.filter((id) => referencedIds.has(id)));
    },
  });

  assert.equal(simulatedConcurrentAdvance, true);
  assert.equal(sweep.cleanedCount, 0);
  assert.equal(
    dbState.committed.rate_limit_buckets.find((b) => b.keyHash === cursorKey)!.count,
    5100
  );
});

test('stale-run isolation helper derives matching SHA-256 hashes, detects orphaned cursors without LIKE, and preserves production cursor', () => {
  const priorNonce = '12345678-9abc-4def-8123-456789abcdef';
  const orgSlug = buildIntegrationOrgSlug(priorNonce, 'stage-b');
  assert.equal(extractRunNonceFromOrgSlug(orgSlug), priorNonce);
  assert.equal(extractRunNonceFromOrgSlug('unrelated-org-slug'), null);

  const expectedCursorKey = buildStageBCursorKeyForRun(priorNonce, 'cas');
  const expectedCursorHash = hashRateLimitBucketKey(expectedCursorKey);
  assert.equal(expectedCursorHash, hashToken(expectedCursorKey));

  const lookupCandidates = buildStaleBucketLookupCandidates({
    staleOrgSlugs: [orgSlug],
    staleUserIds: [901],
    productionCursorKey: DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY,
  });
  assert.equal(lookupCandidates.includes(expectedCursorKey), true);
  assert.equal(lookupCandidates.includes(expectedCursorHash), true);
  assert.equal(lookupCandidates.includes(hashToken('file-upload:901')), true);
  assert.equal(lookupCandidates.includes(DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY), false);

  // Clean state with only production cursor (raw or hashed) + normal short-lived rate limit buckets passes
  assert.doesNotThrow(() =>
    assertNoStaleIntegrationFixtures({
      staleOrgs: [],
      sentinelBuckets: [
        { keyHash: DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY, resetAt: new Date('9999-12-31T00:00:00.000Z') },
        { keyHash: hashToken(DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY), resetAt: new Date('9999-12-31T00:00:00.000Z') },
        { keyHash: hashToken('login:user@example.test'), resetAt: new Date('2026-12-10T00:00:00.000Z') },
      ],
      matchedKeyHashBuckets: [],
      productionCursorKey: DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY,
    })
  );

  // Interrupted run detected via SHA-256 hashed sentinel cursor even with zero stale org rows (no LIKE required)
  assert.throws(
    () =>
      assertNoStaleIntegrationFixtures({
        staleOrgs: [],
        sentinelBuckets: [
          { keyHash: DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY, resetAt: new Date('9999-12-31T00:00:00.000Z') },
          { keyHash: expectedCursorHash, resetAt: new Date('9999-12-31T00:00:00.000Z') },
        ],
        matchedKeyHashBuckets: [],
        productionCursorKey: DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY,
      }),
    new RegExp(`rate_limit_buckets=\\[${expectedCursorHash}\\]`)
  );

  // Interrupted run detected when stale org or hashed user rate-limit bucket matches
  assert.throws(
    () =>
      assertNoStaleIntegrationFixtures({
        staleOrgs: [{ id: 55, slug: orgSlug }],
        sentinelBuckets: [],
        matchedKeyHashBuckets: [{ keyHash: hashToken('file-upload:901') }],
        productionCursorKey: DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY,
      }),
    /organizations=\[55:pg-files-lifecycle-int-org-/
  );

  // Current-run cleanup list includes exact SHA-256 hashes + cursor keys while blocking production cursor
  const runCleanupIds = collectRunRateLimitCleanupIdentifiers({
    cursorKeys: [expectedCursorKey, DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY],
    userIds: [901],
    productionCursorKey: DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY,
  });
  assert.equal(runCleanupIds.includes(expectedCursorHash), true);
  assert.equal(runCleanupIds.includes(expectedCursorKey), true);
  assert.equal(runCleanupIds.includes(hashToken('file-upload:901')), true);
  assert.equal(runCleanupIds.includes(DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY), false);
  assert.equal(runCleanupIds.includes(hashToken(DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY)), false);
});
