import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import test from 'node:test';
import express from 'express';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'bulk_mgmt_rooms_test_unused';
process.env.SQL_USER = 'bulk_mgmt_rooms_test_unused';
process.env.SQL_PASSWORD = 'bulk_mgmt_rooms_test_unused';

const [
  schema,
  {
    applyBrushToCell,
    detectRoomFloorMismatch,
    formatFloorDisplayName,
    formatManagementPurposeLabel,
    generateInitialWizardGrid,
    inferFloorNumberFromRoomNumber,
    paintColumnCells,
    paintFloorCells,
    summarizeWizardGrid,
  },
  {
    bulkCreateRoomsSchema,
    convertRoomCategorySchema,
    createRoomSchema,
    updateRoomSchema,
  },
  { summarizeRoomsByType, mergeRoomPricing },
  {
    createBulkRoomsHandler,
    createRoomAndBedMutationHandlers,
  },
  { VisualBedMapSection },
  { LanguageProvider },
] = await Promise.all([
  import('../db/schema.ts'),
  import('../lib/bulkRoomWizard.ts'),
  import('../lib/validation.ts'),
  import('../lib/geoRanking.ts'),
  import('./routes/properties.ts'),
  import('../components/properties/VisualBedMapSection.tsx'),
  import('../context/LanguageContext.tsx'),
]);

function startServer(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0);
    server.once('listening', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Invalid test address'));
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

test('Scenario 1: 5 floors x 13 rooms wizard grid paints 5-Sh columns + 1 Management room accurately (270 beds + 1 Mgmt)', () => {
  const rentBySharing = { 1: 11000, 2: 8500, 3: 7000, 4: 6000, 5: 5500, 6: 5000 };
  let grid = generateInitialWizardGrid({
    startFloor: 1,
    endFloor: 5,
    startRoomNum: 1,
    endRoomNum: 13,
    style: 'STANDARD',
    groundFormat: 'G_PREFIX',
    prefix: '',
    defaultSharing: 4,
    rentBySharing,
    existingRoomNumbers: new Set(),
  });

  assert.equal(grid.length, 65);
  assert.equal(grid[0]?.roomNumber, '101');
  assert.equal(grid[grid.length - 1]?.roomNumber, '513');

  // Paint columns #01, #02, #03 as 5-sharing across all 5 floors (15 rooms)
  grid = paintColumnCells(grid, 0, { kind: 'SHARING', sharing: 5 }, rentBySharing);
  grid = paintColumnCells(grid, 1, { kind: 'SHARING', sharing: 5 }, rentBySharing);
  grid = paintColumnCells(grid, 2, { kind: 'SHARING', sharing: 5 }, rentBySharing);

  // Paint Room 101 as Owner Stay Management Room
  grid = grid.map((cell) =>
    cell.roomNumber === '101'
      ? applyBrushToCell(
          cell,
          { kind: 'MANAGEMENT', purpose: 'OWNER_STAY', note: 'Owner Suite' },
          rentBySharing
        )
      : cell
  );

  const summary = summarizeWizardGrid(grid);
  assert.equal(summary.floorsCount, 5);
  assert.equal(summary.activeNewRoomsCount, 65);
  assert.equal(summary.rentableRoomsCount, 64);
  assert.equal(summary.managementRoomsCount, 1);
  // 50 * 4 + 14 * 5 = 200 + 70 = 270 beds
  assert.equal(summary.totalBedsCount, 270);
  assert.deepEqual(summary.sharingBreakdown, [
    { sharing: 4, rooms: 50, beds: 200 },
    { sharing: 5, rooms: 14, beds: 70 },
  ]);
});

test('Scenario 2: Ground floor numbering (G01-G05), irregular removal, and skipExisting Floor 6 add', () => {
  const rentBySharing = { 4: 6000 };
  let groundGrid = generateInitialWizardGrid({
    startFloor: 0,
    endFloor: 0,
    startRoomNum: 1,
    endRoomNum: 13,
    style: 'STANDARD',
    groundFormat: 'G_PREFIX',
    prefix: '',
    defaultSharing: 4,
    rentBySharing,
    existingRoomNumbers: new Set(),
  });
  assert.equal(formatFloorDisplayName(0), 'Ground Floor');
  assert.equal(groundGrid[0]?.roomNumber, 'G01');
  assert.equal(groundGrid[12]?.roomNumber, 'G13');

  // Remove G06..G13
  groundGrid = groundGrid.map((c) =>
    c.slotIndex >= 5 ? applyBrushToCell(c, { kind: 'REMOVE' }, rentBySharing) : c
  );
  const gSummary = summarizeWizardGrid(groundGrid);
  assert.equal(gSummary.rentableRoomsCount, 5);
  assert.equal(gSummary.totalBedsCount, 20);
  assert.equal(gSummary.removedCount, 8);

  // Adding floors 1..6 when 101..513 already exist locks existing rooms and queues only 601..613
  const existing = new Set<string>();
  for (let f = 1; f <= 5; f++) {
    for (let r = 1; r <= 13; r++) {
      existing.add(`${f}${String(r).padStart(2, '0')}`);
    }
  }
  const expansionGrid = generateInitialWizardGrid({
    startFloor: 1,
    endFloor: 6,
    startRoomNum: 1,
    endRoomNum: 13,
    style: 'STANDARD',
    groundFormat: 'G_PREFIX',
    prefix: '',
    defaultSharing: 4,
    rentBySharing,
    existingRoomNumbers: existing,
  });
  const expSummary = summarizeWizardGrid(expansionGrid);
  assert.equal(expSummary.skippedExistingCount, 65);
  assert.equal(expSummary.floorsCount, 1);
  assert.equal(expSummary.rentableRoomsCount, 13);
  assert.equal(expSummary.totalBedsCount, 52);
});

test('Validation schemas enforce Rentable vs Management rules cleanly', () => {
  const validMgmt = createRoomSchema.safeParse({
    floorId: 1,
    roomNumber: '101',
    roomType: 'SINGLE',
    roomCategory: 'MANAGEMENT',
    managementPurpose: 'WARDEN_STAFF',
    managementNote: 'Ramesh - Warden',
    isAc: false,
    attachedBath: true,
    rentPerBed: 0,
    bedCount: 0,
  });
  assert.equal(validMgmt.success, true);

  const invalidRentableLowRent = createRoomSchema.safeParse({
    floorId: 1,
    roomNumber: '102',
    roomType: 'DOUBLE',
    roomCategory: 'RENTABLE',
    isAc: true,
    attachedBath: true,
    rentPerBed: 500,
    bedCount: 2,
  });
  assert.equal(invalidRentableLowRent.success, false);

  const validBulk = bulkCreateRoomsSchema.safeParse({
    rooms: [
      {
        floorNumber: 1,
        roomNumber: '101',
        roomCategory: 'MANAGEMENT',
        managementPurpose: 'OWNER_STAY',
        sharingCapacity: 0,
        defaultMonthlyRent: 0,
      },
      {
        floorNumber: 1,
        roomNumber: '102',
        roomCategory: 'RENTABLE',
        sharingCapacity: 4,
        defaultMonthlyRent: 6000,
      },
    ],
  });
  assert.equal(validBulk.success, true);

  const invalidMgmtWithBeds = bulkCreateRoomsSchema.safeParse({
    rooms: [
      {
        floorNumber: 1,
        roomNumber: '101',
        roomCategory: 'MANAGEMENT',
        sharingCapacity: 2,
        defaultMonthlyRent: 0,
      },
    ],
  });
  assert.equal(invalidMgmtWithBeds.success, false);

  const invalidConvertRentableWithoutCap = convertRoomCategorySchema.safeParse({
    roomCategory: 'RENTABLE',
    defaultMonthlyRent: 6000,
  });
  assert.equal(invalidConvertRentableWithoutCap.success, false);
});

test('Scenario 3: summarizeRoomsByType & mergeRoomPricing exclude Management rooms from public bed & price summaries', () => {
  const roomsSummary = summarizeRoomsByType(
    [
      { id: 1, roomType: 'SINGLE', roomCategory: 'MANAGEMENT', isAc: false, rentPerBed: 0 },
      { id: 2, roomType: 'DORM', roomCategory: 'RENTABLE', isAc: false, rentPerBed: 6000 },
    ],
    [
      { roomId: 2, status: 'VACANT' },
      { roomId: 2, status: 'OCCUPIED' },
      { roomId: 2, status: 'VACANT' },
      { roomId: 2, status: 'VACANT' },
    ]
  );

  assert.equal(roomsSummary.length, 1);
  assert.equal(roomsSummary[0]?.roomType, 'DORM');
  assert.equal(roomsSummary[0]?.totalBeds, 4);
  assert.equal(roomsSummary[0]?.vacantBeds, 3);

  const merged = mergeRoomPricing(roomsSummary, []);
  assert.equal(merged.totalBeds, 4);
  assert.equal(merged.vacantBeds, 3);
  assert.equal(merged.minRent, 6000);
  assert.equal(merged.roomSummary.length, 1);
});

test('Scenario 4a: POST /:id/rooms/bulk atomically creates floors, rentable beds (0 beds for management) and skips existing rooms', async () => {
  const insertedFloors: any[] = [];
  const insertedRooms: any[] = [];
  const insertedBeds: any[] = [];
  const audits: any[] = [];

  const mockTx: any = {
    execute: async () => {},
    select: () => {
      // inspect stack / call order cleanly via queue
      const next = selectQueue.shift() ?? [];
      return makeQueryChain(next);
    },
    insert: (table: any) => ({
      values: (vals: any) => {
        const arr = Array.isArray(vals) ? vals : [vals];
        if (table === schema.floors) {
          const rows = arr.map((v, i) => ({ id: 10 + i, ...v }));
          insertedFloors.push(...rows);
          return { returning: async () => rows };
        }
        if (table === schema.rooms) {
          const rows = arr.map((v, i) => ({ id: 100 + i, ...v }));
          insertedRooms.push(...rows);
          return { returning: async () => rows };
        }
        if (table === schema.beds) {
          const rows = arr.map((v, i) => ({ id: 1000 + insertedBeds.length + i, ...v }));
          insertedBeds.push(...rows);
          return { returning: async () => rows };
        }
        return { returning: async () => [] };
      },
    }),
  };

  const selectQueue: any[][] = [
    [{ id: 7, recordStatus: 'ACTIVE' }], // prop
    [{ id: 10, propertyId: 7, organizationId: 1, floorNumber: 1, name: '1st Floor' }], // existingFloors
    [{ id: 99, roomNumber: '101' }], // existingRooms (101 already exists -> skip!)
    [{ id: 1, planTier: 'FREE' }], // org
    [{ total: 1 }], // roomCountRow
    [{ total: 4 }], // bedCountRow
  ];

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = {
      id: 1,
      organizationId: 1,
      role: 'OWNER',
      name: 'Owner',
      assignedPropertyIds: [7],
      organizationPropertyIds: [7],
    };
    next();
  });

  const handler = createBulkRoomsHandler({
    database: {
      transaction: async (cb: any) => cb(mockTx),
    } as any,
    auditTxWriter: async (_tx: any, entry: any) => {
      audits.push(entry);
    },
  });
  app.post('/api/properties/:id/rooms/bulk', handler);

  const { server, baseUrl } = await startServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/properties/7/rooms/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        skipExisting: true,
        rooms: [
          {
            floorNumber: 1,
            roomNumber: '101',
            roomCategory: 'RENTABLE',
            sharingCapacity: 4,
            defaultMonthlyRent: 6000,
          },
          {
            floorNumber: 1,
            roomNumber: '102',
            roomCategory: 'MANAGEMENT',
            managementPurpose: 'WARDEN_STAFF',
            managementNote: 'Ramesh - Warden',
            sharingCapacity: 0,
            defaultMonthlyRent: 0,
          },
          {
            floorNumber: 2,
            roomNumber: '201',
            roomCategory: 'RENTABLE',
            sharingCapacity: 4,
            defaultMonthlyRent: 6000,
          },
        ],
      }),
    });

    assert.equal(res.status, 201);
    const body = (await res.json()) as any;
    assert.equal(body.createdFloorsCount, 1); // 2nd Floor auto-created
    assert.equal(body.createdRoomsCount, 2); // 102 + 201 (101 skipped)
    assert.equal(body.createdBedsCount, 4); // only 201's 4 beds
    assert.equal(body.managementRoomsCount, 1); // 102
    assert.deepEqual(body.skippedRoomNumbers, ['101']);
    assert.equal(insertedBeds.every((b) => b.roomId === 101), true);
    assert.equal(audits[0]?.action, 'BULK_ROOMS_CREATED');
  } finally {
    await closeServer(server);
  }
});

test('Scenario 4b: PATCH /rooms/:roomId/type blocks occupied Rentable -> Management and cleanly converts vacant rooms', async () => {
  const { convertRoomCategoryHandler } = createRoomAndBedMutationHandlers({
    database: {
      transaction: async (cb: any) => cb(activeMockTx),
    } as any,
    auditTxWriter: async () => {},
  });

  let activeMockTx: any;
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = {
      id: 1,
      organizationId: 1,
      role: 'OWNER',
      name: 'Owner',
      assignedPropertyIds: [7],
      organizationPropertyIds: [7],
    };
    next();
  });
  app.patch('/api/properties/rooms/:roomId/type', convertRoomCategoryHandler);

  const { server, baseUrl } = await startServer(app);
  try {
    // Case 1: Occupied room -> blocked with 400
    const occupiedQueue = [
      [{ id: 50, propertyId: 7, floorId: 10, organizationId: 1, roomNumber: '101', roomCategory: 'RENTABLE', rentPerBed: 6000 }],
      [{ id: 7, recordStatus: 'ACTIVE', deletedAt: null }],
      [{ id: 501, roomId: 50, status: 'OCCUPIED' }],
      [{ id: 901 }], // active tenant
    ];
    activeMockTx = {
      execute: async () => {},
      select: () => makeQueryChain(occupiedQueue.shift() ?? []),
    };
    const blockedRes = await fetch(`${baseUrl}/api/properties/rooms/50/type`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomCategory: 'MANAGEMENT', managementPurpose: 'OWNER_STAY' }),
    });
    assert.equal(blockedRes.status, 400);

    // Case 2: Vacant room -> detaches old LEFT tenants, deletes beds, marks MANAGEMENT with rentPerBed = 0
    const deletedBedCalls: number[] = [];
    const detachedTenantCalls: number[] = [];
    const vacantQueue = [
      [{ id: 51, propertyId: 7, floorId: 10, organizationId: 1, roomNumber: '102', roomCategory: 'RENTABLE', rentPerBed: 6000 }],
      [{ id: 7, recordStatus: 'ACTIVE', deletedAt: null }],
      [{ id: 502, roomId: 51, status: 'VACANT' }],
      [], // no active tenants
    ];
    activeMockTx = {
      execute: async () => {},
      select: () => makeQueryChain(vacantQueue.shift() ?? []),
      update: (table: any) => ({
        set: (vals: any) => ({
          where: () => {
            if (table === schema.tenants) {
              detachedTenantCalls.push(1);
              return Promise.resolve();
            }
            return {
              returning: async () => [{ id: 51, roomNumber: '102', ...vals }],
            };
          },
        }),
      }),
      delete: (table: any) => ({
        where: () => {
          if (table === schema.beds) deletedBedCalls.push(1);
          return Promise.resolve();
        },
      }),
    };
    const convertedRes = await fetch(`${baseUrl}/api/properties/rooms/51/type`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roomCategory: 'MANAGEMENT',
        managementPurpose: 'OFFICE',
        managementNote: 'Reception Desk',
      }),
    });
    assert.equal(convertedRes.status, 200);
    const convertedBody = (await convertedRes.json()) as any;
    assert.equal(convertedBody.room.roomCategory, 'MANAGEMENT');
    assert.equal(convertedBody.room.rentPerBed, 0);
    assert.equal(detachedTenantCalls.length, 1);
    assert.equal(deletedBedCalls.length, 1);

    // Case 3: Management -> Rentable creates beds
    const mgmtToRentableQueue = [
      [{ id: 51, propertyId: 7, floorId: 10, organizationId: 1, roomNumber: '102', roomCategory: 'MANAGEMENT', rentPerBed: 0 }],
      [{ id: 7, recordStatus: 'ACTIVE', deletedAt: null }],
      [], // currently 0 beds
      [{ id: 1, planTier: 'FREE' }],
      [{ total: 0 }],
    ];
    activeMockTx = {
      execute: async () => {},
      select: () => makeQueryChain(mgmtToRentableQueue.shift() ?? []),
      update: () => ({
        set: (vals: any) => ({
          where: () => ({
            returning: async () => [{ id: 51, roomNumber: '102', ...vals }],
          }),
        }),
      }),
      insert: () => ({
        values: (vals: any) => ({
          returning: async () => vals.map((v: any, idx: number) => ({ id: 800 + idx, ...v })),
        }),
      }),
    };
    const backRes = await fetch(`${baseUrl}/api/properties/rooms/51/type`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roomCategory: 'RENTABLE',
        sharingCapacity: 3,
        defaultMonthlyRent: 7000,
      }),
    });
    assert.equal(backRes.status, 200);
    const backBody = (await backRes.json()) as any;
    assert.equal(backBody.room.roomCategory, 'RENTABLE');
    assert.equal(backBody.room.roomType, 'TRIPLE');
    assert.equal(backBody.beds.length, 3);
  } finally {
    await closeServer(server);
  }
});

test('Scenario 5: VisualBedMapSection renders Management room placeholder and empty floor states without crashing', () => {
  const prop = {
    id: 7,
    name: 'Sri Sai Boys Hostel',
    stats: {
      totalRooms: 2,
      rentableRooms: 1,
      managementRoomsCount: 1,
      totalBeds: 4,
      occupiedBeds: 0,
      vacantBeds: 4,
      reservedBeds: 0,
      maintenanceBeds: 0,
    },
  };

  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(
        LanguageProvider,
        null,
        React.createElement(VisualBedMapSection, {
          activeProperty: prop,
          allProperties: [prop],
          floors: [
            {
              id: 1,
              name: '1st Floor',
              floorNumber: 1,
              rooms: [
                {
                  id: 101,
                  roomNumber: '101',
                  roomType: 'SINGLE',
                  roomCategory: 'MANAGEMENT',
                  managementPurpose: 'WARDEN_STAFF',
                  managementNote: 'Ramesh – Warden',
                  isAc: false,
                  attachedBath: true,
                  rentPerBed: 0,
                  capacity: 0,
                  occupiedBeds: 0,
                  availableBeds: 0,
                  beds: [],
                },
                {
                  id: 102,
                  roomNumber: '102',
                  roomType: 'DORM',
                  roomCategory: 'RENTABLE',
                  isAc: false,
                  attachedBath: true,
                  rentPerBed: 6000,
                  capacity: 4,
                  occupiedBeds: 0,
                  availableBeds: 4,
                  beds: [
                    {
                      id: 1,
                      roomId: 102,
                      bedLabel: 'Bed 1',
                      status: 'VACANT',
                      effectiveRent: 6000,
                      monthlyRentOverride: null,
                      notes: null,
                      tenant: null,
                    },
                  ],
                },
              ],
            },
          ],
          canManageHostel: true,
          onSelectProperty: () => {},
          onOpenEditHostel: () => {},
          onOpenAddFloor: () => {},
          onOpenAddRoom: () => {},
          onOpenBulkAddRooms: () => {},
          onOpenEditRoom: () => {},
          onOpenRoomCapacity: () => {},
          onOpenConvertRoomType: () => {},
          onSelectBed: () => {},
        })
      )
    )
  );

  assert.match(html, /Room 101/);
  assert.match(html, /Warden \/ Staff/);
  assert.match(html, /Ramesh – Warden/);
  assert.match(html, /Non-billable internal room/);
  assert.match(html, /Bulk Add Floors \/ Rooms/);

  // Empty floors defensive check
  const emptyHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(
        LanguageProvider,
        null,
        React.createElement(VisualBedMapSection, {
          activeProperty: prop,
          allProperties: [],
          floors: [],
          canManageHostel: false,
          onSelectProperty: () => {},
          onOpenEditHostel: () => {},
          onOpenAddFloor: () => {},
          onOpenAddRoom: () => {},
          onOpenEditRoom: () => {},
          onOpenRoomCapacity: () => {},
          onSelectBed: () => {},
        })
      )
    )
  );
  assert.match(emptyHtml, /Rooms &amp; Beds/);
  assert.equal(formatManagementPurposeLabel('STORE'), 'Store / Utility');
});

test('Scenario 6: AC & Non-AC paint brushes update single room, column, and floor cells accurately', () => {
  const rentBySharing = { 4: 6000 };
  let grid = generateInitialWizardGrid({
    startFloor: 1,
    endFloor: 3,
    startRoomNum: 1,
    endRoomNum: 4,
    style: 'STANDARD',
    groundFormat: 'G_PREFIX',
    prefix: '',
    defaultSharing: 4,
    rentBySharing,
    existingRoomNumbers: new Set(),
  });

  // All 12 start Non-AC
  assert.equal(summarizeWizardGrid(grid).acRoomsCount, 0);
  assert.equal(summarizeWizardGrid(grid).nonAcRoomsCount, 12);

  // Paint column #01 AC across all 3 floors (101, 201, 301)
  grid = paintColumnCells(grid, 0, { kind: 'AC' }, rentBySharing);
  assert.equal(summarizeWizardGrid(grid).acRoomsCount, 3);

  // Paint entire 3rd floor AC (301..304) -> total AC = 101, 201, 301, 302, 303, 304 (6 rooms)
  grid = paintFloorCells(grid, 3, { kind: 'AC' }, rentBySharing);
  assert.equal(summarizeWizardGrid(grid).acRoomsCount, 6);

  // Flip specific room 302 back to Non-AC -> 5 AC, 7 Non-AC
  grid = grid.map((c) =>
    c.roomNumber === '302' ? applyBrushToCell(c, { kind: 'NON_AC' }, rentBySharing) : c
  );
  const summary = summarizeWizardGrid(grid);
  assert.equal(summary.acRoomsCount, 5);
  assert.equal(summary.nonAcRoomsCount, 7);
});

test('Scenario 7: detectRoomFloorMismatch flags 5th-floor rooms accidentally placed on 4th floor', () => {
  const floors = [
    { id: 10, name: 'Ground Floor', floorNumber: 0 },
    { id: 14, name: '4th Floor', floorNumber: 4 },
    { id: 15, name: '5th Floor', floorNumber: 5 },
  ];

  // Room 501 selected on 4th Floor -> suggests 5th Floor
  const mismatch = detectRoomFloorMismatch({
    roomNumber: '501',
    selectedFloorId: 14,
    floors,
  });
  assert.ok(mismatch);
  assert.equal(mismatch.inferredFloorNumber, 5);
  assert.equal(mismatch.suggestedFloor?.id, 15);
  assert.match(mismatch.message, /5th Floor/);

  // Ground floor G01 on 4th Floor -> suggests Ground Floor
  const gMismatch = detectRoomFloorMismatch({
    roomNumber: 'G01',
    selectedFloorId: 14,
    floors,
  });
  assert.ok(gMismatch);
  assert.equal(gMismatch.suggestedFloor?.id, 10);

  // Matching floor clears warning
  assert.equal(
    detectRoomFloorMismatch({ roomNumber: '501', selectedFloorId: 15, floors }),
    null
  );

  // Sequential numbers (1..65) do not trigger false warnings
  assert.equal(inferFloorNumberFromRoomNumber('14'), null);
  assert.equal(detectRoomFloorMismatch({ roomNumber: '14', selectedFloorId: 14, floors }), null);
});

test('Scenario 8: PATCH /rooms/:roomId allows moving a room and its beds to another floor and rejects invalid floorId', async () => {
  const parsedWithFloor = updateRoomSchema.safeParse({
    floorId: 15,
    roomNumber: '501',
    roomType: 'DORM',
    isAc: true,
    attachedBath: true,
    rentPerBed: 6000,
  });
  assert.equal(parsedWithFloor.success, true);

  let activeMockTx: any;
  const { updateRoomHandler } = createRoomAndBedMutationHandlers({
    database: {
      transaction: async (cb: any) => cb(activeMockTx),
    } as any,
    auditTxWriter: async () => {},
  });

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.user = {
      id: 1,
      organizationId: 1,
      role: 'OWNER',
      name: 'Owner',
      assignedPropertyIds: [7],
      organizationPropertyIds: [7],
    };
    next();
  });
  app.patch('/api/properties/rooms/:roomId', updateRoomHandler);

  const { server, baseUrl } = await startServer(app);
  try {
    const updatedTables: string[] = [];
    const moveQueue = [
      [{ id: 88, organizationId: 1, propertyId: 7, floorId: 14, roomNumber: '501', roomType: 'DORM', roomCategory: 'RENTABLE', isAc: false, attachedBath: true, rentPerBed: 6000 }],
      [{ id: 7, recordStatus: 'ACTIVE', deletedAt: null }],
      [{ id: 88, roomNumber: '501' }],
      [{ id: 15, organizationId: 1, propertyId: 7, floorNumber: 5, name: '5th Floor' }],
    ];
    activeMockTx = {
      execute: async () => {},
      select: () => makeQueryChain(moveQueue.shift() ?? []),
      update: (table: any) => ({
        set: (vals: any) => ({
          where: () => {
            if (table === schema.rooms) {
              updatedTables.push(`rooms:${vals.floorId}`);
              return {
                returning: async () => [{ id: 88, propertyId: 7, ...vals }],
              };
            }
            if (table === schema.beds) {
              updatedTables.push(`beds:${vals.floorId}`);
              return Promise.resolve();
            }
            return Promise.resolve();
          },
        }),
      }),
    };

    const moveRes = await fetch(`${baseUrl}/api/properties/rooms/88`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        floorId: 15,
        roomNumber: '501',
        roomType: 'DORM',
        isAc: true,
        attachedBath: true,
        rentPerBed: 6000,
      }),
    });
    assert.equal(moveRes.status, 200);
    const body = (await moveRes.json()) as any;
    assert.equal(body.room.floorId, 15);
    assert.deepEqual(updatedTables, ['rooms:15', 'beds:15']);

    // Invalid floor belonging to another property -> 404
    const badFloorQueue = [
      [{ id: 88, organizationId: 1, propertyId: 7, floorId: 14, roomNumber: '501', roomType: 'DORM', roomCategory: 'RENTABLE', isAc: false, attachedBath: true, rentPerBed: 6000 }],
      [{ id: 7, recordStatus: 'ACTIVE', deletedAt: null }],
      [{ id: 88, roomNumber: '501' }],
      [], // floor 999 not found in property 7
    ];
    activeMockTx = {
      execute: async () => {},
      select: () => makeQueryChain(badFloorQueue.shift() ?? []),
    };
    const badRes = await fetch(`${baseUrl}/api/properties/rooms/88`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        floorId: 999,
        roomNumber: '501',
        roomType: 'DORM',
        isAc: true,
        attachedBath: true,
        rentPerBed: 6000,
      }),
    });
    assert.equal(badRes.status, 404);
  } finally {
    await closeServer(server);
  }
});
