import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { asc, eq, inArray } from 'drizzle-orm';
import { createAuthTestDatabasePool } from '../db/authTestConnection.ts';

if (!process.env.PGDESK_AUTH_TEST_DATABASE_URL) {
  test(
    'PostgreSQL room capacity serializes concurrent bed changes',
    { skip: 'Set PGDESK_AUTH_TEST_DATABASE_URL to an isolated, migrated *_test database.' },
    () => {}
  );
} else {
  const testPool = createAuthTestDatabasePool();
  if (!Reflect.set(globalThis, '_postgresPool', testPool)) {
    throw new Error('Unable to configure the isolated room capacity test database pool.');
  }
  const [{ db, schema }, { addRoomBeds, RoomCapacityError, setRoomCapacity }] = await Promise.all([
    import('../db/index.ts'),
    import('./roomCapacity.ts'),
  ]);
  const organizationIds: number[] = [];

  after(async () => {
    try {
      if (organizationIds.length) {
        await db.delete(schema.tenants).where(inArray(schema.tenants.organizationId, organizationIds));
        await db.delete(schema.beds).where(inArray(schema.beds.organizationId, organizationIds));
        await db.delete(schema.rooms).where(inArray(schema.rooms.organizationId, organizationIds));
        await db.delete(schema.floors).where(inArray(schema.floors.organizationId, organizationIds));
        await db.delete(schema.properties).where(inArray(schema.properties.organizationId, organizationIds));
        await db.delete(schema.organizations).where(inArray(schema.organizations.id, organizationIds));
      }
    } finally {
      await db.$client.end();
      Reflect.deleteProperty(globalThis, '_postgresPool');
    }
  });

  async function createRoomFixture(capacity: number) {
    const nonce = randomUUID();
    const [organization] = await db
      .insert(schema.organizations)
      .values({ name: `Room Capacity ${nonce}`, slug: `room-capacity-${nonce}` })
      .returning({ id: schema.organizations.id });
    organizationIds.push(organization.id);
    const [property] = await db
      .insert(schema.properties)
      .values({
        organizationId: organization.id,
        name: `Room Capacity Property ${nonce}`,
        slug: `room-capacity-property-${nonce}`,
        address: 'Test Address',
        city: 'Test City',
        contactPhone: '9999999999',
      })
      .returning({ id: schema.properties.id });
    const [floor] = await db
      .insert(schema.floors)
      .values({ organizationId: organization.id, propertyId: property.id, name: 'Test Floor' })
      .returning({ id: schema.floors.id });
    const [room] = await db
      .insert(schema.rooms)
      .values({
        organizationId: organization.id,
        propertyId: property.id,
        floorId: floor.id,
        roomNumber: 'TEST-1',
        rentPerBed: 1000,
      })
      .returning({ id: schema.rooms.id });
    const beds = await db
      .insert(schema.beds)
      .values(
        Array.from({ length: capacity }, (_, index) => ({
          organizationId: organization.id,
          propertyId: property.id,
          floorId: floor.id,
          roomId: room.id,
          bedLabel: `Bed ${index + 1}`,
        }))
      )
      .returning({ id: schema.beds.id });
    return { organizationId: organization.id, propertyId: property.id, roomId: room.id, beds };
  }

  test('concurrent capacity increases add only missing sequential beds', async () => {
    const fixture = await createRoomFixture(1);
    const access = { roomId: fixture.roomId, organizationId: fixture.organizationId, canAccessProperty: () => true };

    await Promise.all([
      addRoomBeds({ ...access, count: 1 }),
      addRoomBeds({ ...access, count: 1 }),
    ]);

    const beds = await db
      .select({ bedLabel: schema.beds.bedLabel })
      .from(schema.beds)
      .where(eq(schema.beds.roomId, fixture.roomId))
      .orderBy(asc(schema.beds.id));
    assert.deepEqual(beds.map((bed) => bed.bedLabel), ['Bed 1', 'Bed 2', 'Bed 3']);

    await Promise.all([
      setRoomCapacity({ ...access, capacity: 8 }),
      setRoomCapacity({ ...access, capacity: 8 }),
    ]);
    const finalBeds = await db
      .select({ bedLabel: schema.beds.bedLabel })
      .from(schema.beds)
      .where(eq(schema.beds.roomId, fixture.roomId))
      .orderBy(asc(schema.beds.id));
    assert.deepEqual(finalBeds.map((bed) => bed.bedLabel), [
      'Bed 1',
      'Bed 2',
      'Bed 3',
      'Bed 4',
      'Bed 5',
      'Bed 6',
      'Bed 7',
      'Bed 8',
    ]);
  });

  test('capacity reductions preserve active tenants and remove only vacant beds', async () => {
    const fixture = await createRoomFixture(3);
    const access = { roomId: fixture.roomId, organizationId: fixture.organizationId, canAccessProperty: () => true };
    const occupiedIds = fixture.beds.slice(0, 2).map((bed) => bed.id);
    await db
      .update(schema.beds)
      .set({ status: 'OCCUPIED' })
      .where(inArray(schema.beds.id, occupiedIds));
    await db.insert(schema.tenants).values(
      occupiedIds.map((bedId, index) => ({
        organizationId: fixture.organizationId,
        propertyId: fixture.propertyId,
        bedId,
        name: `Resident ${index + 1}`,
        joinDate: '2026-01-01',
        monthlyRent: 1000,
      }))
    );

    await assert.rejects(
      () => setRoomCapacity({ ...access, capacity: 1 }),
      (error: unknown) => error instanceof RoomCapacityError && error.status === 409
    );
    const preservedBeds = await db
      .select({ id: schema.beds.id })
      .from(schema.beds)
      .where(eq(schema.beds.roomId, fixture.roomId));
    assert.equal(preservedBeds.length, 3);

    const reduced = await setRoomCapacity({ ...access, capacity: 2 });
    assert.equal(reduced.capacity, 2);
    assert.equal(reduced.occupiedBeds, 2);
    assert.equal(reduced.availableBeds, 0);
    assert.deepEqual(reduced.beds.map((bed) => bed.bedLabel), ['Bed 1', 'Bed 2']);
    assert.deepEqual(new Set(reduced.beds.map((bed) => bed.id)), new Set(occupiedIds));
  });

  test('database prevents two active tenants from sharing a bed', async () => {
    const fixture = await createRoomFixture(1);
    const createResident = (name: string) =>
      db.insert(schema.tenants).values({
        organizationId: fixture.organizationId,
        propertyId: fixture.propertyId,
        bedId: fixture.beds[0].id,
        name,
        joinDate: '2026-01-01',
        monthlyRent: 1000,
      });

    const outcomes = await Promise.allSettled([
      createResident('Concurrent Resident A'),
      createResident('Concurrent Resident B'),
    ]);
    assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
    assert.equal(outcomes.filter((outcome) => outcome.status === 'rejected').length, 1);
  });

  test('capacity reduction preserves beds referenced by past tenants', async () => {
    const fixture = await createRoomFixture(2);
    const historicalBedId = fixture.beds[1].id;
    await db.insert(schema.tenants).values({
      organizationId: fixture.organizationId,
      propertyId: fixture.propertyId,
      bedId: historicalBedId,
      name: 'Past Resident',
      joinDate: '2025-01-01',
      leaveDate: '2025-12-31',
      monthlyRent: 1000,
      status: 'LEFT',
    });

    const result = await setRoomCapacity({
      roomId: fixture.roomId,
      organizationId: fixture.organizationId,
      capacity: 1,
      canAccessProperty: () => true,
    });
    assert.deepEqual(result.beds.map((bed) => bed.id), [historicalBedId]);
    const [pastTenant] = await db
      .select({ bedId: schema.tenants.bedId })
      .from(schema.tenants)
      .where(eq(schema.tenants.organizationId, fixture.organizationId));
    assert.equal(pastTenant.bedId, historicalBedId);
  });

  test('capacity edits reject access outside the caller property scope', async () => {
    const fixture = await createRoomFixture(1);
    await assert.rejects(
      () =>
        setRoomCapacity({
          roomId: fixture.roomId,
          organizationId: fixture.organizationId,
          capacity: 2,
          canAccessProperty: () => false,
        }),
      (error: unknown) => error instanceof RoomCapacityError && error.status === 403
    );
  });
}
