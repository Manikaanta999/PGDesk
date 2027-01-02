import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'self_reg_test_unused';
process.env.SQL_USER = 'self_reg_test_unused';
process.env.SQL_PASSWORD = 'self_reg_test_unused';

const [
  schema,
  {
    verifyJoinCodeSchema,
    publicSelfRegistrationSubmitSchema,
    approveRegistrationSchema,
  },
  { verifyPassword },
  { createPublicSelfRegistrationHandlers },
  { createSelfRegistrationSettingsHandlers, createRegistrationsRouter },
  { ResidentBillingSetupFields },
  { SelfRegistrationLinkModal },
  { PendingRegistrationsPanel },
  { PublicJoinPage },
  { buildJoinWhatsappInviteText },
  { ToastProvider },
  { LanguageProvider },
] = await Promise.all([
  import('../db/schema.ts'),
  import('../lib/validation.ts'),
  import('../lib/security.ts'),
  import('./routes/public.ts'),
  import('./routes/registrations.ts'),
  import('../components/tenants/ResidentBillingSetupFields.tsx'),
  import('../components/tenants/SelfRegistrationLinkModal.tsx'),
  import('../components/tenants/PendingRegistrationsPanel.tsx'),
  import('../pages/PublicJoinPage.tsx'),
  import('../lib/joinBannerImage.ts'),
  import('../context/ToastContext.tsx'),
  import('../context/LanguageContext.tsx'),
]);

async function withServer(app: express.Express, run: (baseUrl: string) => Promise<void>) {
  const server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
    s.once('error', reject);
  });
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Invalid test server address');
    await run(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

function createStatefulMockDb(seed: {
  organization: any;
  property: any;
  floors: any[];
  rooms: any[];
  beds: any[];
  pendingRegistrations?: any[];
  tenants?: any[];
  users?: any[];
  invoices?: any[];
}) {
  const state = {
    organizations: [seed.organization],
    properties: [seed.property],
    floors: [...seed.floors],
    rooms: [...seed.rooms],
    beds: [...seed.beds],
    pendingRegistrations: [...(seed.pendingRegistrations ?? [])],
    tenants: [...(seed.tenants ?? [])],
    users: [...(seed.users ?? [])],
    invoices: [...(seed.invoices ?? [])],
    auditLogs: [] as any[],
    nextId: 500,
  };

  function rowsForTable(table: any): any[] {
    if (table === schema.organizations) return state.organizations;
    if (table === schema.properties) return state.properties;
    if (table === schema.floors) return state.floors;
    if (table === schema.rooms) return state.rooms;
    if (table === schema.beds) return state.beds;
    if (table === schema.pendingRegistrations) return state.pendingRegistrations;
    if (table === schema.tenants) return state.tenants;
    if (table === schema.users) return state.users;
    if (table === schema.invoices) return state.invoices;
    if (table === schema.auditLogs) return state.auditLogs;
    return [];
  }

  function makeExecutor(opts?: {
    overrideRows?: (table: any, defaultRows: any[], callIndex: number) => any[];
  }) {
    let selectCall = 0;

    const api: any = {
      select: (_cols?: any) => {
        const callIndex = selectCall++;
        let currentTable: any = null;
        let limitCount: number | null = null;
        let whereNode: any = null;
        const collectEqPairs = (node: any, out: Array<{ col: string; val: any }>) => {
          if (!node || typeof node !== 'object') return;
          if (Array.isArray(node.queryChunks)) {
            const chunks = node.queryChunks;
            for (let i = 0; i < chunks.length; i++) {
              const c = chunks[i];
              if (c && typeof c === 'object' && typeof c.name === 'string') {
                // Look ahead for Param chunk in simple eq(col, val)
                for (let j = i + 1; j < Math.min(i + 4, chunks.length); j++) {
                  const p = chunks[j];
                  if (
                    p &&
                    typeof p === 'object' &&
                    'value' in p &&
                    !('queryChunks' in p) &&
                    (typeof p.value === 'number' || typeof p.value === 'string')
                  ) {
                    out.push({ col: c.name, val: p.value });
                    break;
                  }
                }
              } else {
                collectEqPairs(c, out);
              }
            }
          }
        };
        const resolveRows = () => {
          let base = rowsForTable(currentTable);
          if (currentTable === schema.rooms && whereNode) {
            const pairs: Array<{ col: string; val: any }> = [];
            collectEqPairs(whereNode, pairs);
            const idPair = pairs.find((p) => p.col === 'id');
            if (idPair) {
              base = base.filter((r) => r.id === idPair.val);
            }
          }
          if (currentTable === schema.pendingRegistrations && whereNode) {
            const pairs: Array<{ col: string; val: any }> = [];
            collectEqPairs(whereNode, pairs);
            const googlePair = pairs.find((p) => p.col === 'google_uid');
            const phonePair = pairs.find((p) => p.col === 'phone');
            if (googlePair || phonePair) {
              base = base.filter(
                (r) =>
                  (googlePair && r.googleUid === googlePair.val) ||
                  (phonePair && r.phone === phonePair.val)
              );
            }
            base = [...base].sort((a, b) => b.id - a.id);
          }
          const rows = opts?.overrideRows ? opts.overrideRows(currentTable, base, callIndex) : base;
          return limitCount !== null ? rows.slice(0, limitCount) : rows;
        };
        const chain: any = {
          from: (t: any) => {
            currentTable = t;
            return chain;
          },
          innerJoin: () => chain,
          leftJoin: () => chain,
          where: (w: any) => {
            whereNode = w;
            return chain;
          },
          orderBy: () => chain,
          for: () => chain,
          limit: (n: number) => {
            limitCount = n;
            return chain;
          },
          then: (onFulfilled: any, onRejected: any) =>
            Promise.resolve(resolveRows()).then(onFulfilled, onRejected),
          catch: (onRejected: any) => Promise.resolve(resolveRows()).catch(onRejected),
        };
        return chain;
      },
      insert: (table: any) => ({
        values: (vals: any) => {
          const items = (Array.isArray(vals) ? vals : [vals]).map((v) => ({
            id: ++state.nextId,
            createdAt: new Date(),
            updatedAt: new Date(),
            ...v,
          }));
          rowsForTable(table).push(...items);
          return {
            returning: async () => items,
            onConflictDoNothing: async () => items,
            then: (onFulfilled: any, onRejected: any) =>
              Promise.resolve(items).then(onFulfilled, onRejected),
          };
        },
      }),
      update: (table: any) => ({
        set: (vals: any) => ({
          where: () => {
            const list = rowsForTable(table);
            const updated: any[] = [];
            if (list.length > 0) {
              // Update last/matching target cleanly for single-entity test scenarios
              const target =
                table === schema.beds
                  ? list.find((b) => b.status === 'VACANT') ?? list[0]
                  : list[list.length - 1];
              Object.assign(target, vals);
              updated.push(target);
            }
            return {
              returning: async () => updated,
              then: (onFulfilled: any, onRejected: any) =>
                Promise.resolve(updated).then(onFulfilled, onRejected),
            };
          },
        }),
      }),
      execute: async () => ({ rows: [] }),
    };

    return api;
  }

  const dbApi: any = makeExecutor();
  dbApi.transaction = async (cb: any) => cb(makeExecutor());

  return { state, dbApi, makeExecutor };
}

test('Validation schemas enforce 4-digit join code and valid registration approval rules', () => {
  assert.equal(verifyJoinCodeSchema.safeParse({ joinCode: '4821' }).success, true);
  assert.equal(verifyJoinCodeSchema.safeParse({ joinCode: '48a1' }).success, false);
  assert.equal(verifyJoinCodeSchema.safeParse({ joinCode: '482' }).success, false);

  assert.equal(
    publicSelfRegistrationSubmitSchema.safeParse({
      joinCode: '4821',
      name: 'Kiran Kumar',
      phone: '9876543210',
      collegeOrWorkplace: 'JNTU',
      roomId: 10,
      password: 'StrongPassword#2027',
    }).success,
    true
  );

  // Cannot submit without password or Google token
  assert.equal(
    publicSelfRegistrationSubmitSchema.safeParse({
      joinCode: '4821',
      name: 'Kiran Kumar',
      phone: '9876543210',
      collegeOrWorkplace: 'JNTU',
      roomId: 10,
    }).success,
    false
  );

  // Partial billing requires dueAmount > 0
  assert.equal(
    approveRegistrationSchema.safeParse({
      monthlyRent: 6000,
      currentMonthBilling: { status: 'PARTIAL', dueAmount: 0 },
    }).success,
    false
  );
  assert.equal(
    approveRegistrationSchema.safeParse({
      monthlyRent: 6000,
      joiningMonth: '2026-10',
      currentMonthBilling: { status: 'UNPAID' },
      pastDues: [{ periodMonth: '2026-12', dueAmount: 2000 }],
    }).success,
    true
  );
  // Default billingBasis on currentMonthBilling is FULL_MONTH (not pro-rated)
  const parsedPaid = approveRegistrationSchema.parse({
    monthlyRent: 6000,
    joinDate: '2027-01-15',
    currentMonthBilling: { status: 'PAID' },
  });
  assert.equal(parsedPaid.currentMonthBilling?.billingBasis, 'FULL_MONTH');

  const parsedProRata = approveRegistrationSchema.parse({
    monthlyRent: 6000,
    joinDate: '2027-01-15',
    currentMonthBilling: { status: 'UNPAID', billingBasis: 'PRO_RATA' },
  });
  assert.equal(parsedProRata.currentMonthBilling?.billingBasis, 'PRO_RATA');
});

test('Public self-registration supports private hostels, hides MANAGEMENT rooms, and gives clear PENDING/REJECTED/APPROVED feedback', async () => {
  const { state, dbApi } = createStatefulMockDb({
    organization: { id: 1, name: 'Sri Sai Org', monthlyDueDay: 5, invoicePrefix: 'PGD' },
    property: {
      id: 223,
      organizationId: 1,
      name: 'Sri Sai Boys Hostel',
      slug: 'sri-sai-boys-hostel',
      city: 'Guntur',
      locality: 'Brodipet',
      contactName: 'Ramesh Rao',
      contactPhone: '9988776655',
      isPublic: false,
      selfRegistrationEnabled: true,
      joinCode: '4821',
      recordStatus: 'ACTIVE',
      deletedAt: null,
    },
    floors: [{ id: 10, propertyId: 223, floorNumber: 1, name: '1st Floor' }],
    rooms: [
      { id: 101, propertyId: 223, floorId: 10, roomNumber: '101', roomType: 'FOUR_SHARING', isAc: false, roomCategory: 'RENTABLE', rentPerBed: 6000 },
      { id: 102, propertyId: 223, floorId: 10, roomNumber: '102', roomType: 'SINGLE', isAc: false, roomCategory: 'MANAGEMENT', managementLabel: 'WARDEN', rentPerBed: 0 },
    ],
    beds: [
      { id: 1001, organizationId: 1, propertyId: 223, roomId: 101, bedLabel: 'Bed 1', status: 'VACANT' },
    ],
  });

  // Ensure users/tenants conflict check returns [] unless an actual active conflict exists
  const publicHandlers = createPublicSelfRegistrationHandlers({
    database: {
      ...dbApi,
      select: (cols?: any) => {
        const baseChain = dbApi.select(cols);
        const origFrom = baseChain.from;
        let tbl: any = null;
        baseChain.from = (t: any) => {
          tbl = t;
          return origFrom(t);
        };
        const origThen = baseChain.then;
        baseChain.then = (onFulfilled: any, onRejected: any) => {
          if (tbl === schema.users) {
            return Promise.resolve([]).then(onFulfilled, onRejected);
          }
          return origThen(onFulfilled, onRejected);
        };
        return baseChain;
      },
    },
    checkRateLimitFn: async () => true,
    isGoogleAuthAvailable: () => true,
    verifyFirebaseToken: async (tok) => ({
      uid: `uid-${tok}`,
      email: 'student.google@example.com',
      email_verified: true,
    }),
  });

  const app = express();
  app.use(express.json());
  app.get('/api/public/join/:slug/meta', publicHandlers.getMetaHandler);
  app.post('/api/public/join/:slug/verify', publicHandlers.verifyHandler);
  app.post('/api/public/join/:slug/status', publicHandlers.statusHandler);
  app.post('/api/public/join/:slug/submit', publicHandlers.submitHandler);

  await withServer(app, async (baseUrl) => {
    // 1. Private hostel meta works & never leaks joinCode
    const metaRes = await fetch(`${baseUrl}/api/public/join/sri-sai-boys-hostel/meta`);
    assert.equal(metaRes.status, 200);
    const metaBody = (await metaRes.json()) as any;
    assert.equal(metaBody.propertyName, 'Sri Sai Boys Hostel');
    assert.equal(metaBody.selfRegistrationEnabled, true);
    assert.equal(metaBody.joinCode, undefined);

    // 2. Wrong join code rejected
    const badVerify = await fetch(`${baseUrl}/api/public/join/sri-sai-boys-hostel/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ joinCode: '1111' }),
    });
    assert.equal(badVerify.status, 400);

    // 3. Valid join code returns only RENTABLE rooms (never MANAGEMENT room 102)
    const okVerify = await fetch(`${baseUrl}/api/public/join/sri-sai-boys-hostel/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ joinCode: '4821' }),
    });
    assert.equal(okVerify.status, 200);
    const verifyBody = (await okVerify.json()) as any;
    assert.equal(verifyBody.rooms.length, 1);
    assert.equal(verifyBody.rooms[0].roomNumber, '101');
    assert.equal(verifyBody.rooms[0].rentPerBed, undefined);

    // 4. Submitting into MANAGEMENT room 102 is blocked
    const mgmtSubmit = await fetch(`${baseUrl}/api/public/join/sri-sai-boys-hostel/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        joinCode: '4821',
        name: 'Vinay Ch',
        phone: '9876543210',
        collegeOrWorkplace: 'VR Siddhartha',
        roomId: 102,
        password: 'MyHostelPassword#2027',
      }),
    });
    assert.equal(mgmtSubmit.status, 400);

    // 5. Valid submission succeeds with hashed password and PENDING status
    const okSubmit = await fetch(`${baseUrl}/api/public/join/sri-sai-boys-hostel/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        joinCode: '4821',
        name: 'Vinay Ch',
        phone: '9876543210',
        collegeOrWorkplace: 'VR Siddhartha',
        roomId: 101,
        password: 'MyHostelPassword#2027',
      }),
    });
    assert.equal(okSubmit.status, 201);
    assert.equal(state.pendingRegistrations.length, 1);
    assert.equal(verifyPassword('MyHostelPassword#2027', state.pendingRegistrations[0].passwordHash), true);

    // 6. Duplicate submission while PENDING explains waiting for owner approval
    const dupPending = await fetch(`${baseUrl}/api/public/join/sri-sai-boys-hostel/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        joinCode: '4821',
        name: 'Vinay Ch',
        phone: '9876543210',
        collegeOrWorkplace: 'VR Siddhartha',
        roomId: 101,
        password: 'MyHostelPassword#2027',
      }),
    });
    assert.equal(dupPending.status, 409);
    const dupBody = (await dupPending.json()) as any;
    assert.equal(dupBody.code, 'REGISTRATION_ALREADY_PENDING');
    assert.equal(dupBody.ownerContact.phone, '9988776655');

    // 7. Rejection gives clear reason and allows resubmit: true
    state.pendingRegistrations[0].status = 'REJECTED';
    state.pendingRegistrations[0].rejectionReason = 'Entered wrong room number, pick 101.';

    const statusRejected = await fetch(`${baseUrl}/api/public/join/sri-sai-boys-hostel/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ joinCode: '4821', phone: '9876543210' }),
    });
    assert.equal(statusRejected.status, 200);
    const rejBody = (await statusRejected.json()) as any;
    assert.equal(rejBody.status, 'REJECTED');
    assert.match(rejBody.rejectionReason, /wrong room number/i);

    // Blocked without resubmit flag
    const blockedReapply = await fetch(`${baseUrl}/api/public/join/sri-sai-boys-hostel/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        joinCode: '4821',
        name: 'Vinay Ch',
        phone: '9876543210',
        collegeOrWorkplace: 'VR Siddhartha',
        roomId: 101,
        password: 'MyHostelPassword#2027',
      }),
    });
    assert.equal(blockedReapply.status, 409);
    assert.equal(((await blockedReapply.json()) as any).code, 'REGISTRATION_PREVIOUSLY_REJECTED');

    // Blocked even with resubmit: true if nothing changed from the rejected submission
    const unchangedResubmit = await fetch(`${baseUrl}/api/public/join/sri-sai-boys-hostel/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        joinCode: '4821',
        name: 'Vinay Ch',
        phone: '9876543210',
        collegeOrWorkplace: 'VR Siddhartha',
        roomId: 101,
        password: 'MyHostelPassword#2027',
        resubmit: true,
      }),
    });
    assert.equal(unchangedResubmit.status, 409);
    assert.equal(((await unchangedResubmit.json()) as any).code, 'REGISTRATION_UNCHANGED_RESUBMIT');

    // Allowed with resubmit: true (Google auth path)
    const resubmitGoogle = await fetch(`${baseUrl}/api/public/join/sri-sai-boys-hostel/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        joinCode: '4821',
        name: 'Vinay Google',
        phone: '9876543211',
        collegeOrWorkplace: 'KLU',
        roomId: 101,
        firebaseIdToken: 'mock-token-123',
        resubmit: true,
      }),
    });
    assert.equal(resubmitGoogle.status, 201);
    assert.equal(state.pendingRegistrations[1].googleUid, 'uid-mock-token-123');

    // 8. When APPROVED, status returns owner-updated tenant details (name, college, roomNumber, bedLabel)
    state.pendingRegistrations[1].status = 'APPROVED';
    state.pendingRegistrations[1].approvedTenantId = 9001;
    state.tenants.push({
      id: 9001,
      organizationId: 1,
      propertyId: 223,
      bedId: 1001,
      name: 'Vinay Kumar (Owner Verified)',
      phone: '9876543211',
      email: 'student.google@example.com',
      companyOrCollege: 'KL University CSE',
      status: 'ACTIVE',
      deletedAt: null,
    });
    const statusApproved = await fetch(`${baseUrl}/api/public/join/sri-sai-boys-hostel/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ joinCode: '4821', firebaseIdToken: 'mock-token-123' }),
    });
    assert.equal(statusApproved.status, 200);
    const appBody = (await statusApproved.json()) as any;
    assert.equal(appBody.status, 'APPROVED');
    assert.equal(appBody.registration.name, 'Vinay Kumar (Owner Verified)');
    assert.equal(appBody.registration.collegeOrWorkplace, 'KL University CSE');
    assert.equal(appBody.registration.roomNumber, '101');
    assert.equal(appBody.registration.bedLabel, 'Bed 1');
  });
});

test('Owner self-registration settings, approve with month-wise dues (silent activation), bulk partial capacity, and reject work end-to-end', async () => {
  const audits: any[] = [];
  const { state, dbApi } = createStatefulMockDb({
    organization: { id: 1, name: 'Sri Sai Org', monthlyDueDay: 5, invoicePrefix: 'PGD' },
    property: {
      id: 223,
      organizationId: 1,
      name: 'Sri Sai Boys Hostel',
      slug: 'sri-sai-boys-hostel',
      selfRegistrationEnabled: false,
      joinCode: null,
      recordStatus: 'ACTIVE',
      deletedAt: null,
    },
    floors: [{ id: 10, propertyId: 223, floorNumber: 1, name: '1st Floor' }],
    rooms: [
      { id: 101, propertyId: 223, floorId: 10, roomNumber: '101', roomType: 'TWO_SHARING', isAc: false, roomCategory: 'RENTABLE', rentPerBed: 6000 },
    ],
    beds: [
      { id: 1001, organizationId: 1, propertyId: 223, roomId: 101, bedLabel: 'Bed 1', status: 'VACANT' },
    ],
    pendingRegistrations: [
      {
        id: 71,
        organizationId: 1,
        propertyId: 223,
        roomId: 101,
        preferredBedId: null,
        name: 'Rahul Sharma',
        phone: '9876543210',
        email: null,
        collegeOrWorkplace: 'JNTU',
        joiningMonth: '2026-10',
        passwordHash: 'scrypt$salt$hash',
        googleUid: null,
        googleEmail: null,
        status: 'PENDING',
        createdAt: new Date(),
      },
      {
        id: 72,
        organizationId: 1,
        propertyId: 223,
        roomId: 101,
        preferredBedId: null,
        name: 'Second Student',
        phone: '9876543219',
        email: null,
        collegeOrWorkplace: 'KLU',
        joiningMonth: '2027-01',
        passwordHash: 'scrypt$salt$hash2',
        googleUid: null,
        googleEmail: null,
        status: 'PENDING',
        createdAt: new Date(),
      },
    ],
  });

  // In this test, prevent empty-conflict lookup inside approve/admitTx from seeing pending/unrelated records:
  // Specifically, beds lookup returns only VACANT beds, tenants/users conflict queries return [] prior to insertion
  let approveTenantInserted = false;
  const mockDbForRegs: any = {
    ...dbApi,
    transaction: async (cb: any) => {
      const txBase = {
        select: (cols?: any) => {
          const chain = dbApi.select(cols);
          const origFrom = chain.from;
          let tbl: any = null;
          let whereClause: any = null;
          chain.from = (t: any) => {
            tbl = t;
            return origFrom(t);
          };
          chain.where = (w: any) => {
            whereClause = w;
            return chain;
          };
          const origThen = chain.then;
          chain.then = (onFulfilled: any, onRejected: any) => {
            if (tbl === schema.beds) {
              const vacant = state.beds.filter((b) => b.status === 'VACANT');
              return Promise.resolve(vacant).then(onFulfilled, onRejected);
            }
            if (tbl === schema.pendingRegistrations) {
              // Return target reg matching id when approve/reject runs
              const pending = state.pendingRegistrations.filter((r) => r.status === 'PENDING');
              const first = pending.length > 0 ? [pending[0]] : state.pendingRegistrations.slice(0, 1);
              return Promise.resolve(first).then(onFulfilled, onRejected);
            }
            if (tbl === schema.tenants && !approveTenantInserted) {
              return Promise.resolve([]).then(onFulfilled, onRejected);
            }
            if (tbl === schema.users) {
              return Promise.resolve([]).then(onFulfilled, onRejected);
            }
            void whereClause;
            return origThen(onFulfilled, onRejected);
          };
          return chain;
        },
        insert: (tbl: any) => {
          const res = dbApi.insert(tbl);
          return {
            values: (vals: any) => {
              if (tbl === schema.tenants) approveTenantInserted = true;
              return res.values(vals);
            },
          };
        },
        update: (tbl: any) => dbApi.update(tbl),
        execute: async () => ({ rows: [] }),
      };
      return cb(txBase);
    },
  };

  const settingsHandlers = createSelfRegistrationSettingsHandlers({
    database: mockDbForRegs,
    auditWriter: async (_tx, entry) => {
      audits.push(entry);
    },
  });

  const router = createRegistrationsRouter({
    database: mockDbForRegs,
    auditWriter: async (_tx, entry) => {
      audits.push(entry);
    },
    authMiddleware: (req: any, _res, next) => {
      req.user = {
        id: 1,
        organizationId: 1,
        name: 'Owner',
        email: 'owner@pgmantra.in',
        phone: '9988776655',
        role: 'OWNER',
        assignedPropertyIds: [223],
        organizationPropertyIds: [223],
      };
      next();
    },
  });

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = {
      id: 1,
      organizationId: 1,
      name: 'Owner',
      email: 'owner@pgmantra.in',
      phone: '9988776655',
      role: 'OWNER',
      assignedPropertyIds: [223],
      organizationPropertyIds: [223],
    };
    next();
  });
  app.patch('/api/properties/:id/self-registration', settingsHandlers.updateSettingsHandler);
  app.use('/api/registrations', router);

  await withServer(app, async (baseUrl) => {
    // 0. GET /api/registrations exposes allBeds per room for floor-grouped BedPickerModal
    const listRes = await fetch(`${baseUrl}/api/registrations?status=PENDING`);
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as any;
    assert.equal(Array.isArray(listBody.rooms[0]?.allBeds), true);
    assert.equal(listBody.rooms[0].allBeds[0].status, 'VACANT');

    // 1. Enabling self-registration auto-generates a 4-digit join code
    const enableRes = await fetch(`${baseUrl}/api/properties/223/self-registration`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selfRegistrationEnabled: true }),
    });
    assert.equal(enableRes.status, 200);
    const enableBody = (await enableRes.json()) as any;
    assert.equal(enableBody.selfRegistrationEnabled, true);
    assert.match(enableBody.joinCode, /^\d{4}$/);

    // 2. Bulk approve 2 students when room only has 1 vacant bed: 1 succeeds with month-wise dues + LINKED user, 1 fails cleanly
    const bulkRes = await fetch(`${baseUrl}/api/registrations/bulk-approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        propertyId: 223,
        defaultJoiningMonth: '2026-10',
        defaultCurrentMonthStatus: 'UNPAID',
        items: [
          {
            registrationId: 71,
            name: 'Rahul S.',
            monthlyRent: 6000,
            joiningMonth: '2026-10',
            currentMonthBilling: { status: 'UNPAID' },
            pastDues: [{ periodMonth: '2026-12', dueAmount: 2000 }],
          },
          {
            registrationId: 72,
            name: 'Second Student',
            monthlyRent: 6000,
          },
        ],
      }),
    });
    assert.equal(bulkRes.status, 200);
    const bulkBody = (await bulkRes.json()) as any;
    assert.equal(bulkBody.approvedCount, 1);
    assert.equal(bulkBody.failedCount, 1);
    assert.match(bulkBody.failures[0].reason, /no vacant beds left/i);

    assert.equal(state.tenants.length, 1);
    assert.equal(state.tenants[0].name, 'Rahul S.');
    assert.equal(state.tenants[0].accountLinkStatus, 'LINKED');
    assert.equal(state.users.length, 1);
    assert.equal(state.users[0].role, 'TENANT');
    assert.equal(state.users[0].passwordHash, 'scrypt$salt$hash');
    assert.equal(state.invoices.length, 2); // 1 past due (Dec 2026) + 1 current month
    assert.equal(audits.some((a) => a.action === 'REGISTRATION_APPROVED'), true);

    // 3. Reject remaining pending student with reason
    approveTenantInserted = false;
    const rejRes = await fetch(`${baseUrl}/api/registrations/72/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Hostel full for this semester' }),
    });
    assert.equal(rejRes.status, 200);
    const rejBody = (await rejRes.json()) as any;
    assert.equal(rejBody.rejected, true);
    assert.equal(audits.some((a) => a.action === 'REGISTRATION_REJECTED'), true);
  });
});

test('SSR smoke render: PublicJoinPage, SelfRegistrationLinkModal, PendingRegistrationsPanel, and ResidentBillingSetupFields render cleanly', () => {
  const fieldsHtml = renderToStaticMarkup(
    React.createElement(ResidentBillingSetupFields, {
      value: {
        joiningMonth: '2026-10',
        joinDate: '2026-10-01',
        monthlyRent: 6000,
        securityDeposit: 0,
        currentMonthStatus: 'UNPAID',
        currentMonthPartialDue: 0,
        hasPastDues: true,
        pastDues: [{ periodMonth: '2026-12', dueAmount: 2000, note: '' }],
      },
      onChange: () => {},
      isTe: false,
    })
  );
  assert.match(fieldsHtml, /Joining Month/);
  assert.match(fieldsHtml, /Past Dues/);

  // Verify PAID for current-month joiner defaults to Full 30 Days (Not pro-rated) AND still shows Past Dues option
  const paidCurrentMonthHtml = renderToStaticMarkup(
    React.createElement(ResidentBillingSetupFields, {
      value: {
        joiningMonth: '2027-01',
        joinDate: '2027-01-15',
        monthlyRent: 6000,
        securityDeposit: 0,
        currentMonthStatus: 'PAID',
        billingBasis: 'FULL_MONTH',
        currentMonthPartialDue: 0,
        hasPastDues: false,
        pastDues: [],
      },
      onChange: () => {},
      isTe: false,
    })
  );
  assert.match(paidCurrentMonthHtml, /Full 30 Days \/ Month \(Not pro-rated\)/);
  assert.match(paidCurrentMonthHtml, /Pro-rated/);
  assert.match(paidCurrentMonthHtml, /Any unpaid dues from before/);

  const modalHtml = renderToStaticMarkup(
    React.createElement(
      LanguageProvider,
      null,
      React.createElement(
        ToastProvider,
        null,
        React.createElement(SelfRegistrationLinkModal, {
          open: true,
          onClose: () => {},
          properties: [{ id: 223, name: 'Sri Sai Boys Hostel' }],
          initialPropertyId: 223,
        })
      )
    )
  );
  assert.match(modalHtml, /Hostel Self-Registration Link/);

  const panelHtml = renderToStaticMarkup(
    React.createElement(
      LanguageProvider,
      null,
      React.createElement(
        ToastProvider,
        null,
        React.createElement(PendingRegistrationsPanel, {
          propertyId: 223,
          onApprovedAny: () => {},
          onOpenSelfRegSettings: () => {},
        })
      )
    )
  );
  assert.match(panelHtml, /pending/i);

  const publicJoinHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: ['/join/sri-sai-boys-hostel'] },
      React.createElement(PublicJoinPage)
    )
  );
  const inviteMsg = buildJoinWhatsappInviteText({
    propertyName: 'Sri Sai Boys Hostel',
    joinUrl: 'https://pgmantra.in/join/sri-sai-boys',
    joinCode: '4821',
  });
  assert.match(inviteMsg, /Sri Sai Boys Hostel/);
  assert.match(inviteMsg, /https:\/\/pgmantra\.in\/join\/sri-sai-boys/);
  assert.match(inviteMsg, /4821/);
  assert.match(publicJoinHtml, /PGMantra/);
});
