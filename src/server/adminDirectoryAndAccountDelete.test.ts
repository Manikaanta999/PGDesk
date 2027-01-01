import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { test } from 'node:test';
import express from 'express';
import { PgDialect } from 'drizzle-orm/pg-core';
import { hashPassword } from '../lib/security.ts';
import {
  adminCreateDirectoryHostelSchema,
  confirmDeleteAccountOtpSchema,
  publicHostelClaimRequestSchema,
} from '../lib/validation.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import * as schema from '../db/schema.ts';

const TEST_RESET_OTP_HMAC_KEY = crypto.randomBytes(32).toString('base64url');
const TEST_SESSION_SECRET = crypto.randomBytes(32).toString('base64url');

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'admin_dir_del_test_unused';
process.env.SQL_USER = 'admin_dir_del_test_unused';
process.env.SQL_PASSWORD = 'admin_dir_del_test_unused';

const [{ createMemoryOtpGuardStore }, { createAccountRouter }, { createPlatformDirectoryHostelsRouter }] =
  await Promise.all([
    import('./otpGuard.ts'),
    import('./routes/account.ts'),
    import('./routes/platformDirectoryHostels.ts'),
  ]);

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

test('Validation schemas enforce curated hostel boundaries, claim inputs, and DELETE confirmation phrase', () => {
  const curated = adminCreateDirectoryHostelSchema.safeParse({
    name: 'Sri Sai Boys Hostel',
    locality: 'Vadlamudi',
    city: 'Guntur',
    genderType: 'BOYS',
    nearbyLandmarks: ['Vignan University Gate'],
    indicativeRentMin: 6000,
    isPublic: true,
  });
  assert.equal(curated.success, true);

  const validClaim = publicHostelClaimRequestSchema.safeParse({
    claimantName: 'Ramesh',
    claimantEmail: 'owner@hostel.com',
    claimantPhone: '9848012345',
    requestedAccountTier: 'LISTING_ONLY',
  });
  assert.equal(validClaim.success, true);

  const badDeletePhrase = confirmDeleteAccountOtpSchema.safeParse({
    code: '123456',
    confirmPhrase: 'YES',
  });
  assert.equal(badDeletePhrase.success, false);

  const goodDelete = confirmDeleteAccountOtpSchema.safeParse({
    code: '123456',
    confirmPhrase: 'delete',
  });
  assert.equal(goodDelete.success, true);
});

test('POST & PATCH /api/platform/directory-hostels keep phone empty until owner claim and block edits after claim', async () => {
  const insertedProps: Array<Record<string, unknown>> = [];
  const propertyState = {
    id: 50,
    organizationId: 201,
    name: 'Surya Hostel',
    slug: 'surya-hostel-abc',
    locality: 'Vadlamudi',
    city: 'Guntur',
    listingOrigin: 'ADMIN_CURATED',
    ownerClaimStatus: 'UNCLAIMED' as 'UNCLAIMED' | 'CLAIMED' | 'CONFIGURED',
    isPublic: false,
  };

  const fakeDb = {
    transaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        insert: (tbl: unknown) => ({
          values: (vals: Record<string, unknown>) => ({
            returning: async () => {
              if (tbl === schema.organizations) {
                return [{ id: 201, ...vals }];
              }
              if (tbl === schema.properties) {
                insertedProps.push(vals);
                return [{ id: 50, ...vals }];
              }
              return [{ id: 1, ...vals }];
            },
          }),
        }),
        select: () => ({
          from: () => ({
            where: () => ({
              for: () => ({
                limit: async () => [propertyState],
              }),
            }),
          }),
        }),
        update: () => ({
          set: (patch: Record<string, unknown>) => ({
            where: () => ({
              returning: async () => [{ ...propertyState, ...patch }],
            }),
          }),
        }),
      };
      return fn(tx);
    },
  } as unknown as typeof import('../db/index.ts').db;

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as AuthRequest).user = {
      id: 1,
      organizationId: 1,
      name: 'Platform Admin',
      email: 'admin@pgmantra.in',
      phone: null,
      role: 'ADMIN',
      assignedPropertyIds: [],
    };
    next();
  });
  app.use(
    '/api/platform/directory-hostels',
    createPlatformDirectoryHostelsRouter({
      database: fakeDb,
      geocode: async () => ({ latitude: 16.2335, longitude: 80.5509, displayName: 'Vadlamudi', source: 'CITY_FALLBACK' as any }),
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Admin creates directory hostel even if rogue body tries sending contactPhone or socialLinks
    const createRes = await fetch(`${baseUrl}/api/platform/directory-hostels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Vignan Gate Boys Hostel',
        locality: 'Vadlamudi',
        city: 'Guntur',
        contactPhone: '9999999999',
        socialLinks: { instagramUrl: 'https://instagram.com/fake' },
        isPublic: true,
      }),
    });
    assert.equal(createRes.status, 201);
    const createdBody = (await createRes.json()) as { hostel: Record<string, unknown> };
    assert.equal(createdBody.hostel.listingOrigin, 'ADMIN_CURATED');
    assert.equal(createdBody.hostel.ownerClaimStatus, 'UNCLAIMED');
    assert.equal(createdBody.hostel.contactPhone, '');
    assert.equal(createdBody.hostel.isPublic, true);

    // 2. Toggle visibility works while UNCLAIMED
    const toggleRes = await fetch(`${baseUrl}/api/platform/directory-hostels/50`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ isPublic: false }),
    });
    assert.equal(toggleRes.status, 200);
    const toggleBody = (await toggleRes.json()) as { hostel: { isPublic: boolean } };
    assert.equal(toggleBody.hostel.isPublic, false);

    // 3. Once claimed by owner, admin cannot overwrite hostel details (409)
    propertyState.ownerClaimStatus = 'CLAIMED';
    const lockedEditRes = await fetch(`${baseUrl}/api/platform/directory-hostels/50`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Hijacked Name', description: 'Nope' }),
    });
    assert.equal(lockedEditRes.status, 409);
  } finally {
    await closeServer(server);
  }
});

test('Owner & Tenant OTP-verified self-service account deletion verifies password/OTP, revokes sessions, unlinks tenant & unlists sole-owner properties', async () => {
  const sentEmails: Array<{ to: string; subject: string; text: string }> = [];
  const ownerPasswordHash = hashPassword('OwnerSecret!2026');
  const otpGuard = createMemoryOtpGuardStore([
    {
      id: 10,
      organizationId: 500,
      name: 'Ramesh Owner',
      email: 'ramesh@pgmantra.in',
      phone: '9848012345',
      passwordHash: ownerPasswordHash,
      role: 'OWNER',
      isActive: true,
    },
    {
      id: 20,
      organizationId: 500,
      name: 'Karthik Tenant',
      email: 'karthik@student.in',
      phone: '9876543210',
      passwordHash: null,
      uid: 'firebase-tenant-uid-20',
      role: 'TENANT',
      isActive: true,
    },
    {
      id: 99,
      organizationId: 1,
      name: 'Super Admin',
      email: 'admin@pgmantra.in',
      role: 'ADMIN',
      isActive: true,
    },
  ]);

  const txUpdates: Array<{ table: unknown; values: Record<string, unknown> }> = [];
  const remainingOwnersResult: Array<{ id: number }> = [];
  const fakeDb = {
    transaction: async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        update: (tbl: unknown) => ({
          set: (values: Record<string, unknown>) => ({
            where: async () => {
              txUpdates.push({ table: tbl, values });
            },
          }),
        }),
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => remainingOwnersResult,
            }),
          }),
        }),
        insert: () => ({
          values: () => ({
            returning: async () => [{ id: 1 }],
          }),
        }),
      };
      return fn(tx);
    },
  } as unknown as typeof import('../db/index.ts').db;

  const revokedSessionUsers: number[] = [];
  const revokedFirebaseUids: string[] = [];
  let activeActor: AuthRequest['user'] = {
    id: 10,
    organizationId: 500,
    name: 'Ramesh Owner',
    email: 'ramesh@pgmantra.in',
    phone: '9848012345',
    role: 'OWNER',
    assignedPropertyIds: [],
  };

  const env = {
    SESSION_SECRET: TEST_SESSION_SECRET,
    PGDESK_RESET_OTP_HMAC_KEY: TEST_RESET_OTP_HMAC_KEY,
  } as NodeJS.ProcessEnv;

  const app = express();
  app.use(express.json());
  app.use(
    '/api/account',
    createAccountRouter({
      database: fakeDb,
      otpGuard,
      env,
      authMiddleware: (req, _res, next) => {
        (req as AuthRequest).user = activeActor;
        next();
      },
      isEmailConfigured: () => true,
      sendEmail: async (payload) => {
        sentEmails.push({ to: payload.to, subject: payload.subject, text: payload.text });
        return { sent: true, channel: 'console' as const };
      },
      revokeAllUserSessions: async (uid) => {
        revokedSessionUsers.push(uid);
      },
      revokeFirebaseTokens: async (uid) => {
        if (uid) revokedFirebaseUids.push(uid);
        return { ok: true as const };
      },
      recordAudit: async () => undefined,
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Admin cannot self-delete
    activeActor = { ...activeActor, id: 99, organizationId: 1, role: 'ADMIN' };
    const adminRes = await fetch(`${baseUrl}/api/account/delete-account/request-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(adminRes.status, 403);

    // 2. Owner wrong password rejected
    activeActor = {
      id: 10,
      organizationId: 500,
      name: 'Ramesh Owner',
      email: 'ramesh@pgmantra.in',
      phone: '9848012345',
      role: 'OWNER',
      assignedPropertyIds: [],
    };
    const badPwdRes = await fetch(`${baseUrl}/api/account/delete-account/request-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ currentPassword: 'WrongPassword!' }),
    });
    assert.equal(badPwdRes.status, 400);

    // 3. Owner correct password sends OTP email
    const reqOtpRes = await fetch(`${baseUrl}/api/account/delete-account/request-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ currentPassword: 'OwnerSecret!2026' }),
    });
    assert.equal(reqOtpRes.status, 200);
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0]!.to, 'ramesh@pgmantra.in');
    const codeMatch = sentEmails[0]!.text.match(/Verification Code:\s*(\d{6})/);
    assert.ok(codeMatch?.[1], 'Deletion OTP code must appear in delivered email');
    const ownerOtp = codeMatch![1];

    // 4. Wrong OTP rejected
    const wrongOtpRes = await fetch(`${baseUrl}/api/account/delete-account/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '000000', confirmPhrase: 'DELETE' }),
    });
    assert.equal(wrongOtpRes.status, 400);

    // 5. Valid OTP + DELETE phrase deletes sole owner, archives properties & cancels org
    const confirmOwnerRes = await fetch(`${baseUrl}/api/account/delete-account/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: ownerOtp, confirmPhrase: 'DELETE' }),
    });
    assert.equal(confirmOwnerRes.status, 200);
    const confirmOwnerJson = (await confirmOwnerRes.json()) as { deleted: boolean };
    assert.equal(confirmOwnerJson.deleted, true);
    assert.ok(revokedSessionUsers.includes(10));
    assert.ok(
      txUpdates.some(
        (u) => u.table === schema.properties && u.values.isPublic === false && u.values.recordStatus === 'ARCHIVED'
      )
    );
    assert.ok(
      txUpdates.some(
        (u) => u.table === schema.organizations && u.values.subscriptionStatus === 'CANCELLED'
      )
    );

    // 6. Google-only Tenant requests OTP without password and confirms deletion -> unlinks tenant record & revokes Firebase tokens
    txUpdates.length = 0;
    activeActor = {
      id: 20,
      organizationId: 500,
      name: 'Karthik Tenant',
      email: 'karthik@student.in',
      phone: '9876543210',
      role: 'TENANT',
      assignedPropertyIds: [],
    };
    const tenantReqRes = await fetch(`${baseUrl}/api/account/delete-account/request-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(tenantReqRes.status, 200);
    const tenantOtpMatch = sentEmails[1]!.text.match(/Verification Code:\s*(\d{6})/);
    assert.ok(tenantOtpMatch?.[1]);

    const tenantConfirmRes = await fetch(`${baseUrl}/api/account/delete-account/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: tenantOtpMatch![1], confirmPhrase: 'DELETE' }),
    });
    assert.equal(tenantConfirmRes.status, 200);
    assert.ok(revokedSessionUsers.includes(20));
    assert.ok(revokedFirebaseUids.includes('firebase-tenant-uid-20'));
    assert.ok(
      txUpdates.some(
        (u) => u.table === schema.tenants && u.values.userId === null && u.values.accountLinkStatus === 'NO_ACCOUNT'
      )
    );
  } finally {
    await closeServer(server);
  }
});

test('Admin directory media endpoints scope uploads to hostel organizationId while UNCLAIMED and lock with 409 once CLAIMED', async () => {
  const pngHeaderBase64 = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]).toString('base64');

  const storedBlobs = new Map<string, Buffer>();
  const uploadedFileRows: Array<Record<string, any>> = [
    {
      id: 999,
      organizationId: 888, // different org (must be rejected on PATCH)
      ownerUserId: 1,
      isPrivate: false,
      status: 'READY',
      category: 'PROPERTY_IMAGE',
      mimeType: 'image/png',
    },
  ];
  let nextFileId = 700;

  const propertyRow: Record<string, any> = {
    id: 55,
    organizationId: 305,
    name: 'Vignan Residency',
    slug: 'vignan-residency-xyz',
    locality: 'Vadlamudi',
    city: 'Guntur',
    listingOrigin: 'ADMIN_CURATED',
    ownerClaimStatus: 'UNCLAIMED',
    isPublic: false,
    photos: ['/src/assets/images/hero_pg_coliving_1794584162558.jpg'],
  };

  const fakeStorage = {
    providerName: 's3' as const,
    getProviderInfo: () => ({
      provider: 's3' as const,
      configured: true,
      presignSupported: true,
      bucket: 'pgmantra-test',
      endpoint: 'https://s3.ap-south-1.amazonaws.com',
      publicBaseUrl: null,
      location: 's3://https://s3.ap-south-1.amazonaws.com/ap-south-1/pgmantra-test',
    }),
    uploadObject: async (params: any) => {
      const storageKey = params.key || `org-${params.organizationId}/properties/${params.fileName}`;
      storedBlobs.set(storageKey, params.buffer);
      return {
        storageKey,
        sizeBytes: params.buffer.length,
        mimeType: params.mimeType,
        fileName: params.fileName,
        provider: 's3' as const,
        contentBase64: null,
        externalUrl: `s3://pgmantra-test/${storageKey}`,
      };
    },
    downloadObject: async (storageKey: string) => storedBlobs.get(storageKey) ?? null,
    readObjectHeader: async (storageKey: string, maxBytes = 16) =>
      storedBlobs.get(storageKey)?.subarray(0, maxBytes) ?? null,
    deleteObject: async (storageKey: string) => storedBlobs.delete(storageKey),
    objectExists: async (storageKey: string) => {
      const buf = storedBlobs.get(storageKey);
      return buf ? { exists: true, sizeBytes: buf.length, contentType: 'image/png' } : { exists: false };
    },
    getPresignedUploadUrl: async ({ storageKey }: { storageKey: string }) => {
      storedBlobs.set(storageKey, Buffer.from(pngHeaderBase64, 'base64'));
      return `https://s3.ap-south-1.amazonaws.com/pgmantra-test/${storageKey}?X-Amz-Signature=test`;
    },
    getPresignedDownloadUrl: async (storageKey: string) =>
      `https://s3.ap-south-1.amazonaws.com/pgmantra-test/${storageKey}?X-Amz-Signature=read`,
    saveBase64File: async () => {
      throw new Error('unused');
    },
    readFileBuffer: async () => null,
  };

  function makeQueryChain(tbl: unknown) {
    const chain: any = {
      where: () => chain,
      orderBy: () => chain,
      for: () => chain,
      limit: async () => {
        if (tbl === schema.properties) return [propertyRow];
        if (tbl === schema.uploadedFiles) {
          return uploadedFileRows.filter((r) => r.organizationId === propertyRow.organizationId);
        }
        return [];
      },
      then: (resolve: (rows: any[]) => void) => {
        if (tbl === schema.uploadedFiles) {
          resolve(uploadedFileRows);
        } else {
          resolve([]);
        }
      },
    };
    return chain;
  }

  const fakeDb = {
    select: () => ({
      from: (tbl: unknown) => makeQueryChain(tbl),
    }),
    insert: (tbl: unknown) => ({
      values: (vals: Record<string, any>) => ({
        returning: async () => {
          if (tbl === schema.uploadedFiles) {
            const row = { id: ++nextFileId, deletedAt: null, ...vals };
            uploadedFileRows.push(row);
            return [row];
          }
          return [{ id: 1, ...vals }];
        },
      }),
    }),
    update: (tbl: unknown) => ({
      set: (patch: Record<string, any>) => ({
        where: () => ({
          returning: async () => {
            if (tbl === schema.properties) {
              Object.assign(propertyRow, patch);
              return [propertyRow];
            }
            if (tbl === schema.uploadedFiles) {
              const target = uploadedFileRows.find((r) => r.organizationId === propertyRow.organizationId);
              if (target) Object.assign(target, patch);
              return target ? [target] : [];
            }
            return [];
          },
        }),
      }),
    }),
    transaction: async (fn: (tx: any) => Promise<any>) => fn(fakeDb),
  } as unknown as typeof import('../db/index.ts').db;

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as AuthRequest).user = {
      id: 1,
      organizationId: 1, // Platform org ID != 305!
      name: 'Platform Admin',
      email: 'admin@pgmantra.in',
      phone: null,
      role: 'ADMIN',
      assignedPropertyIds: [],
    };
    next();
  });
  app.use(
    '/api/platform/directory-hostels',
    createPlatformDirectoryHostelsRouter({
      database: fakeDb,
      resolveStorage: () => fakeStorage,
      resolveStorageByProvider: () => fakeStorage,
      checkUploadRateLimit: async () => true,
    })
  );

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. Admin cannot upload KYC documents to directory hostel
    const kycRejectRes = await fetch(`${baseUrl}/api/platform/directory-hostels/55/media/upload`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fileName: 'id.png',
        mimeType: 'image/png',
        category: 'KYC_DOCUMENT',
        base64Data: `data:image/png;base64,${pngHeaderBase64}`,
      }),
    });
    assert.equal(kycRejectRes.status, 403);

    // 2. Admin uploads PROPERTY_IMAGE -> lands directly under curated hostel organizationId (305), not Platform Admin org (1)
    const uploadRes = await fetch(`${baseUrl}/api/platform/directory-hostels/55/media/upload`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fileName: 'front-gate.png',
        mimeType: 'image/png',
        category: 'PROPERTY_IMAGE',
        base64Data: `data:image/png;base64,${pngHeaderBase64}`,
      }),
    });
    assert.equal(uploadRes.status, 201);
    const uploadJson = (await uploadRes.json()) as { file: { id: number; url: string } };
    const createdFile = uploadedFileRows.find((r) => r.id === uploadJson.file.id);
    assert.ok(createdFile);
    assert.equal(createdFile!.organizationId, 305);
    assert.equal(createdFile!.isPrivate, false);
    assert.equal(createdFile!.status, 'READY');
    assert.ok(String(createdFile!.storageKey).startsWith('org/305/property_image/'));

    // 2b. Presign + confirm flow also scopes directly to org 305 and previews for admin even while isPublic=false
    const presignRes = await fetch(`${baseUrl}/api/platform/directory-hostels/55/media/presign`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fileName: 'corridor.png',
        mimeType: 'image/png',
        sizeBytes: 16,
        category: 'PROPERTY_IMAGE',
      }),
    });
    assert.equal(presignRes.status, 201);
    const presignJson = (await presignRes.json()) as { fileId: number; key: string };
    assert.ok(presignJson.key.startsWith('org/305/property_image/'));

    const confirmRes = await fetch(`${baseUrl}/api/platform/directory-hostels/55/media/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileId: presignJson.fileId }),
    });
    assert.equal(confirmRes.status, 200);
    const confirmJson = (await confirmRes.json()) as { file: { status: string; url: string } };
    assert.equal(confirmJson.file.status, 'READY');

    // Admin can preview draft image before publishing publicly (redirects 302 to S3 presigned URL)
    const adminPreviewRes = await fetch(
      `${baseUrl}/api/platform/directory-hostels/55/media/${presignJson.fileId}`,
      { redirect: 'manual' }
    );
    assert.equal(adminPreviewRes.status, 302);
    assert.ok(adminPreviewRes.headers.get('location')?.includes('org/305/property_image/'));

    // 3. Cross-org file (/api/files/999 in org 888) cannot be attached
    const crossOrgPatch = await fetch(`${baseUrl}/api/platform/directory-hostels/55`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ photos: ['/api/files/999'] }),
    });
    assert.equal(crossOrgPatch.status, 403);

    // 4. Attaching the org-305 uploaded file succeeds while UNCLAIMED
    const goodPatch = await fetch(`${baseUrl}/api/platform/directory-hostels/55`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ photos: [uploadJson.file.url], isPublic: false }),
    });
    assert.equal(goodPatch.status, 200);
    assert.deepEqual(propertyRow.photos, [uploadJson.file.url]);

    // 5. Once owner claims the hostel, admin media uploads and photo updates lock with 409
    propertyRow.ownerClaimStatus = 'CLAIMED';
    const lockedPresign = await fetch(`${baseUrl}/api/platform/directory-hostels/55/media/presign`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fileName: 'late.png',
        mimeType: 'image/png',
        sizeBytes: 16,
        category: 'PROPERTY_IMAGE',
      }),
    });
    assert.equal(lockedPresign.status, 409);

    const lockedUpload = await fetch(`${baseUrl}/api/platform/directory-hostels/55/media/upload`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fileName: 'late.png',
        mimeType: 'image/png',
        category: 'PROPERTY_IMAGE',
        base64Data: `data:image/png;base64,${pngHeaderBase64}`,
      }),
    });
    assert.equal(lockedUpload.status, 409);

    const lockedMediaPatch = await fetch(`${baseUrl}/api/platform/directory-hostels/55`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ photos: ['/src/assets/images/hero_pg_coliving_1794584162558.jpg'] }),
    });
    assert.equal(lockedMediaPatch.status, 409);
  } finally {
    await closeServer(server);
  }
});

test('GET /api/platform/directory-hostels compiles enum filters and ::text ILIKE without 42883 or unawaited pool.on(connect) queries', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const dbIndexSource = fs.readFileSync(path.resolve(process.cwd(), 'src/db/index.ts'), 'utf8');
  assert.doesNotMatch(
    dbIndexSource,
    /\.on\(\s*['"]connect['"][\s\S]*?client\.query\(/,
    'Pool must not fire overlapping client.query() inside synchronous connect listener'
  );
  assert.match(dbIndexSource, /verify:\s*\(client,\s*done\)\s*=>/, 'Pool must initialize session timezone sequentially in verify hook');

  const pgDialect = new PgDialect();
  const capturedWhereSql: Array<{ sql: string; params: unknown[] }> = [];

  const sampleRow = {
    property: {
      id: 91,
      organizationId: 301,
      name: 'Vignan Boys Hostel',
      slug: 'vignan-boys-hostel',
      address: 'Vadlamudi Main Rd',
      locality: 'Vadlamudi',
      city: 'Guntur',
      genderType: 'BOYS',
      nearbyLandmarks: ['Vignan University'],
      amenities: ['WiFi'],
      photos: [],
      description: 'Boys PG near Vignan',
      roomPricingSummary: [],
      latitude: 16.23,
      longitude: 80.55,
      contactPhone: '',
      isPublic: true,
      listingOrigin: 'ADMIN_CURATED',
      ownerClaimStatus: 'UNCLAIMED',
      ownerConfiguredAt: null,
      createdAt: new Date('2027-01-01T00:00:00Z'),
    },
    organizationName: 'Vignan Curated Org',
    accountTier: 'LISTING_ONLY',
    subscriptionStatus: 'ACTIVE',
  };

  const makeSelectChain = (captureWhere = false) => {
    const chain: any = {
      from: (tbl: unknown) => {
        chain._tbl = tbl;
        return chain;
      },
      innerJoin: () => chain,
      where: (expr: any) => {
        if (captureWhere && expr && chain._tbl === schema.properties) {
          capturedWhereSql.push(pgDialect.sqlToQuery(expr));
        }
        return chain;
      },
      orderBy: () => chain,
      limit: async () => {
        if (chain._tbl === schema.properties) return [sampleRow];
        return [];
      },
      then: (resolve: (val: any) => void, reject: (err: any) => void) => {
        const rows = chain._selectCount ? [{ total: 1 }] : chain._tbl === schema.properties ? [sampleRow] : [];
        return Promise.resolve(rows).then(resolve, reject);
      },
    };
    return chain;
  };

  const fakeDb = {
    select: (fields: any) => {
      const hasCount = Boolean(fields && 'total' in fields);
      const chain = makeSelectChain(!hasCount);
      chain._selectCount = hasCount;
      return chain;
    },
  } as unknown as typeof import('../db/index.ts').db;

  const app = express();
  app.use((req, _res, next) => {
    (req as AuthRequest).user = {
      id: 1,
      organizationId: 1,
      name: 'Platform Admin',
      email: 'admin@pgmantra.in',
      phone: null,
      role: 'ADMIN',
      assignedPropertyIds: [],
    };
    next();
  });
  app.use('/api/platform/directory-hostels', createPlatformDirectoryHostelsRouter({ database: fakeDb }));

  const { server, baseUrl } = await startServer(app);
  try {
    // 1. No params
    capturedWhereSql.length = 0;
    const noParams = await fetch(`${baseUrl}/api/platform/directory-hostels/`);
    assert.equal(noParams.status, 200);
    const noParamsBody = (await noParams.json()) as { hostels: Array<{ name: string }> };
    assert.equal(noParamsBody.hostels.length, 1);
    assert.doesNotMatch(capturedWhereSql[0]?.sql || '', /ilike|~~\*/i);

    // 2. Valid gender filters (single + comma-separated)
    capturedWhereSql.length = 0;
    const boysRes = await fetch(`${baseUrl}/api/platform/directory-hostels/?gender=boys`);
    assert.equal(boysRes.status, 200);
    assert.match(capturedWhereSql[0]?.sql || '', /"properties"\."gender_type"\s*=/);
    assert.ok(capturedWhereSql[0]?.params.includes('BOYS'));
    assert.doesNotMatch(capturedWhereSql[0]?.sql || '', /"properties"\."gender_type"\s+ilike/i);

    capturedWhereSql.length = 0;
    const multiGenderRes = await fetch(`${baseUrl}/api/platform/directory-hostels/?gender=GIRLS,COED`);
    assert.equal(multiGenderRes.status, 200);
    assert.match(capturedWhereSql[0]?.sql || '', /"properties"\."gender_type"\s+in/i);

    // 3. Empty & ALL gender filters skip cleanly without querying invalid enum
    capturedWhereSql.length = 0;
    const emptyGenderRes = await fetch(`${baseUrl}/api/platform/directory-hostels/?gender=`);
    assert.equal(emptyGenderRes.status, 200);
    assert.doesNotMatch(capturedWhereSql[0]?.sql || '', /"properties"\."gender_type"/);

    capturedWhereSql.length = 0;
    const allGenderRes = await fetch(`${baseUrl}/api/platform/directory-hostels/?gender=ALL`);
    assert.equal(allGenderRes.status, 200);
    assert.doesNotMatch(capturedWhereSql[0]?.sql || '', /"properties"\."gender_type"/);

    // 4. Invalid gender filter returns 400 and never queries DB
    capturedWhereSql.length = 0;
    const invalidGenderRes = await fetch(`${baseUrl}/api/platform/directory-hostels/?gender=INVALID_VALUE`);
    assert.equal(invalidGenderRes.status, 400);
    assert.equal(capturedWhereSql.length, 0);

    // 5. Search query casts gender_type enum column explicitly to ::text before ILIKE
    capturedWhereSql.length = 0;
    const searchRes = await fetch(`${baseUrl}/api/platform/directory-hostels/?q=boys%20vadlamudi`);
    assert.equal(searchRes.status, 200);
    const searchSql = capturedWhereSql[0]?.sql || '';
    assert.match(searchSql, /"properties"\."gender_type"::text\s+ILIKE/i);
    assert.doesNotMatch(searchSql, /"properties"\."gender_type"\s+ilike/i);
  } finally {
    await closeServer(server);
  }
});
