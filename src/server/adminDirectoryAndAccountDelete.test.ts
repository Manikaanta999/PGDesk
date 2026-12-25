import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { test } from 'node:test';
import express from 'express';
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
