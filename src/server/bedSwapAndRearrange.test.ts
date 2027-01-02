import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'bed_swap_rearrange_test_unused';
process.env.SQL_USER = 'bed_swap_rearrange_test_unused';
process.env.SQL_PASSWORD = 'bed_swap_rearrange_test_unused';

const [
  { swapTenantBedsSchema, rearrangeRoomBedsSchema, transferTenantSchema },
  { createSwapTenantBedsHandler },
  { createRearrangeRoomBedsHandler },
  { ShiftOrSwapBedModal },
  { RearrangeRoomBedsModal },
  { ToastProvider },
  { LanguageProvider },
] = await Promise.all([
  import('../lib/validation.ts'),
  import('./routes/tenants.ts'),
  import('./routes/properties.ts'),
  import('../components/properties/ShiftOrSwapBedModal.tsx'),
  import('../components/properties/RearrangeRoomBedsModal.tsx'),
  import('../context/ToastContext.tsx'),
  import('../context/LanguageContext.tsx'),
]);

function makeQueryChain(rows: any[]) {
  const result = Promise.resolve(rows);
  const chain: any = {
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    orderBy: () => chain,
    for: () => chain,
    limit: () => Promise.resolve(rows),
    then: result.then.bind(result),
    catch: result.catch.bind(result),
  };
  return chain;
}

async function withServer(app: express.Express, run: (baseUrl: string) => Promise<void>) {
  const server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
    s.once('error', reject);
  });
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Invalid address');
    await run(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test('Validation schemas enforce distinct residents for bed swap and optional monthlyRent on transfer', () => {
  assert.equal(swapTenantBedsSchema.safeParse({ tenantAId: 10, tenantBId: 10 }).success, false);
  assert.equal(
    swapTenantBedsSchema.safeParse({ tenantAId: 10, tenantBId: 11, updateRentToTargetRoom: true }).success,
    true
  );
  assert.equal(
    rearrangeRoomBedsSchema.safeParse({
      assignments: [
        { bedId: 1, tenantId: 10 },
        { bedId: 2, tenantId: null },
      ],
    }).success,
    true
  );
  assert.equal(transferTenantSchema.safeParse({ targetBedId: 5, monthlyRent: 7500 }).success, true);
});

test('POST /api/tenants/swap-beds atomically swaps two residents across rooms, clears bedId first, syncs rent when requested, and audits', async () => {
  const updateCalls: Array<{ values: any }> = [];
  const audits: any[] = [];

  const mockDb: any = {
    transaction: async (cb: any) => {
      const queue = [
        [{ id: 1 }], // lockedOrganization
        [
          {
            id: 101,
            organizationId: 1,
            propertyId: 5,
            bedId: 201,
            name: 'Ravi',
            status: 'ACTIVE',
            recordSource: 'LIVE',
            monthlyRent: 6000,
          },
          {
            id: 102,
            organizationId: 1,
            propertyId: 5,
            bedId: 202,
            name: 'Kiran',
            status: 'ACTIVE',
            recordSource: 'LIVE',
            monthlyRent: 7500,
          },
        ], // lockedTenants
        [{ id: 5, organizationId: 1, recordStatus: 'ACTIVE', deletedAt: null }], // lockedProperties
        [
          { id: 201, organizationId: 1, propertyId: 5, roomId: 301, bedLabel: 'Bed 1', status: 'OCCUPIED', monthlyRentOverride: null },
          { id: 202, organizationId: 1, propertyId: 5, roomId: 302, bedLabel: 'Bed 1', status: 'OCCUPIED', monthlyRentOverride: null },
        ], // lockedBeds
        [
          { id: 301, roomNumber: '101', roomCategory: 'RENTABLE', rentPerBed: 6000 },
          { id: 302, roomNumber: '201', roomCategory: 'RENTABLE', rentPerBed: 7500 },
        ], // roomsList
      ];
      const tx: any = {
        select: () => makeQueryChain(queue.shift() ?? []),
        update: () => ({
          set: (values: any) => {
            updateCalls.push({ values });
            return {
              where: () => ({
                returning: async () => [{ id: updateCalls.length, ...values }],
              }),
            };
          },
        }),
      };
      return cb(tx);
    },
  };

  const app = express();
  app.use(express.json());
  app.post(
    '/api/tenants/swap-beds',
    (req: any, _res, next) => {
      req.user = {
        id: 1,
        organizationId: 1,
        name: 'Owner',
        role: 'OWNER',
        assignedPropertyIds: [5],
        organizationPropertyIds: [5],
      };
      next();
    },
    createSwapTenantBedsHandler({
      database: mockDb,
      auditTxWriter: async (_tx, entry) => {
        audits.push(entry);
      },
    })
  );

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/tenants/swap-beds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantAId: 101, tenantBId: 102, updateRentToTargetRoom: true }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.swap.bedAId, 201);
    assert.equal(body.swap.bedBId, 202);
    assert.equal(body.swap.rentSynced, true);
  });

  // First update must null bedId on tenantA so tenants_active_bed_idx never collides
  assert.equal(updateCalls[0].values.bedId, null);
  assert.equal(updateCalls[1].values.bedId, 201);
  assert.equal(updateCalls[1].values.monthlyRent, 6000);
  assert.equal(updateCalls[2].values.bedId, 202);
  assert.equal(updateCalls[2].values.monthlyRent, 7500);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'TENANT_BEDS_SWAPPED');
});

test('POST /api/properties/:id/rooms/:roomId/rearrange-beds rearranges occupants within a room and blocks maintenance beds', async () => {
  const updateCalls: Array<{ values: any }> = [];
  const audits: any[] = [];

  const createMockDb = (bedsList: any[]) => ({
    transaction: async (cb: any) => {
      const queue = [
        [{ id: 5, recordStatus: 'ACTIVE', deletedAt: null }], // prop
        [{ id: 301, propertyId: 5, organizationId: 1, roomNumber: '101', roomCategory: 'RENTABLE' }], // room
        bedsList, // roomBeds
        [
          { id: 101, organizationId: 1, bedId: 201, status: 'ACTIVE' },
          { id: 102, organizationId: 1, bedId: 202, status: 'ACTIVE' },
        ], // roomTenants
        bedsList, // updatedBeds
      ];
      return cb({
        select: () => makeQueryChain(queue.shift() ?? []),
        update: () => ({
          set: (values: any) => {
            updateCalls.push({ values });
            return {
              where: () => Promise.resolve(),
            };
          },
        }),
      });
    },
  });

  const app = express();
  app.use(express.json());
  app.post(
    '/api/properties/:id/rooms/:roomId/rearrange-beds',
    (req: any, _res, next) => {
      req.user = {
        id: 1,
        organizationId: 1,
        name: 'Owner',
        role: 'OWNER',
        assignedPropertyIds: [5],
        organizationPropertyIds: [5],
      };
      next();
    },
    createRearrangeRoomBedsHandler({
      database: createMockDb([
        { id: 201, roomId: 301, organizationId: 1, bedLabel: 'Bed 1', status: 'OCCUPIED' },
        { id: 202, roomId: 301, organizationId: 1, bedLabel: 'Bed 2', status: 'OCCUPIED' },
        { id: 203, roomId: 301, organizationId: 1, bedLabel: 'Bed 3', status: 'VACANT' },
        { id: 204, roomId: 301, organizationId: 1, bedLabel: 'Bed 4', status: 'MAINTENANCE' },
      ]) as any,
      auditTxWriter: async (_tx, entry) => {
        audits.push(entry);
      },
    })
  );

  await withServer(app, async (baseUrl) => {
    // Trying to move a resident into Bed 4 (MAINTENANCE) fails cleanly
    const blocked = await fetch(`${baseUrl}/api/properties/5/rooms/301/rearrange-beds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignments: [
          { bedId: 201, tenantId: null },
          { bedId: 202, tenantId: 102 },
          { bedId: 203, tenantId: null },
          { bedId: 204, tenantId: 101 },
        ],
      }),
    });
    assert.equal(blocked.status, 400);

    // Moving tenant 101 -> Bed 3 and tenant 102 -> Bed 1 succeeds cleanly
    const ok = await fetch(`${baseUrl}/api/properties/5/rooms/301/rearrange-beds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignments: [
          { bedId: 201, tenantId: 102 },
          { bedId: 202, tenantId: null },
          { bedId: 203, tenantId: 101 },
          { bedId: 204, tenantId: null },
        ],
      }),
    });
    assert.equal(ok.status, 200);
    const json = (await ok.json()) as any;
    assert.equal(json.movedCount, 2);
  });

  assert.equal(updateCalls[0].values.bedId, null);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'ROOM_BEDS_REARRANGED');
  assert.equal(audits[0].metadata.movedCount, 2);
});

test('ShiftOrSwapBedModal and RearrangeRoomBedsModal render SSR markup cleanly', () => {
  const shiftHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(
        LanguageProvider,
        null,
        React.createElement(
          ToastProvider,
          null,
          React.createElement(ShiftOrSwapBedModal, {
            open: true,
            onClose: () => {},
            sourcePropertyId: 5,
            allProperties: [{ id: 5, name: 'Sri Sai Hostel' }],
            currentRoom: { id: 301, roomNumber: '101', isAc: false, rentPerBed: 6000 },
            currentBed: { id: 201, bedLabel: 'Bed 1', effectiveRent: 6000 },
            sourceTenant: { id: 101, name: 'Rahul Kumar', monthlyRent: 6000 },
            onCompleted: () => {},
          })
        )
      )
    )
  );
  assert.match(shiftHtml, /Shift \/ Swap Bed/);
  assert.match(shiftHtml, /Move to Empty Bed/);
  assert.match(shiftHtml, /Swap with Resident/);

  const rearrangeHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(
        LanguageProvider,
        null,
        React.createElement(
          ToastProvider,
          null,
          React.createElement(RearrangeRoomBedsModal, {
            open: true,
            onClose: () => {},
            propertyId: 5,
            room: {
              id: 301,
              roomNumber: '101',
              roomType: 'DORM',
              isAc: false,
              attachedBath: true,
              rentPerBed: 6000,
              capacity: 2,
              occupiedBeds: 2,
              availableBeds: 0,
              beds: [
                {
                  id: 201,
                  roomId: 301,
                  bedLabel: 'Bed 1',
                  status: 'OCCUPIED',
                  effectiveRent: 6000,
                  monthlyRentOverride: null,
                  notes: null,
                  tenant: {
                    id: 101,
                    name: 'Rahul',
                    phone: '9876543210',
                    status: 'ACTIVE',
                    monthlyRent: 6000,
                    joinDate: '2026-10-01',
                    leaveDate: null,
                  },
                },
                {
                  id: 202,
                  roomId: 301,
                  bedLabel: 'Bed 2',
                  status: 'OCCUPIED',
                  effectiveRent: 6000,
                  monthlyRentOverride: null,
                  notes: null,
                  tenant: {
                    id: 102,
                    name: 'Kiran',
                    phone: '9876543211',
                    status: 'ACTIVE',
                    monthlyRent: 6000,
                    joinDate: '2026-10-01',
                    leaveDate: null,
                  },
                },
              ],
            },
            onSaved: () => {},
          })
        )
      )
    )
  );
  assert.match(rearrangeHtml, /Rearrange Beds · Room 101/);
  assert.match(rearrangeHtml, /Rahul/);
  assert.match(rearrangeHtml, /Kiran/);
});
