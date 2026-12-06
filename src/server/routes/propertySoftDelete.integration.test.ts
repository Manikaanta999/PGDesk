import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { after, before, test } from 'node:test';
import express from 'express';
import { inArray } from 'drizzle-orm';
import { createAuthTestDatabasePool } from '../../db/authTestConnection.ts';
import { parseAuthTestDatabaseUrl } from '../../db/authTestDatabase.ts';

const databaseName = 'pgmantra_cohort_test';
const databaseUrl = process.env.PGDESK_AUTH_TEST_DATABASE_URL;
const priorNodeEnv = process.env.NODE_ENV;
const priorSessionSecret = process.env.SESSION_SECRET;

if (!databaseUrl) {
  test('property soft-delete locking uses only the explicitly opted-in cohort database', {
    skip: 'Set the explicitly opted-in pgmantra_cohort_test database URL.',
  }, () => {});
} else {
  const target = parseAuthTestDatabaseUrl(databaseUrl);
  if (
    !target || target.databaseName !== databaseName || target.host !== '127.0.0.1' || target.port !== 5432 ||
    target.username !== 'pgmantra_test_user' ||
    process.env.PGDESK_AUTH_TEST_DISPOSABLE_DATABASE !== databaseName ||
    process.env.PGDESK_AUTH_TEST_CONNECTION_MODE !== 'local-no-tls' ||
    process.env.PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL !== 'true' ||
    process.env.NODE_ENV?.trim().toLowerCase() === 'production'
  ) {
    throw new Error('Property soft-delete integration tests require the explicitly opted-in local cohort database.');
  }

  process.env.NODE_ENV = 'test';
  process.env.SESSION_SECRET = randomBytes(32).toString('base64url');

  const pool = createAuthTestDatabasePool();
  const previousPool = Reflect.get(globalThis, '_postgresPool');
  if (!Reflect.set(globalThis, '_postgresPool', pool)) {
    throw new Error('Unable to configure the isolated property deletion test database.');
  }

  const nonce = randomUUID();
  const organizationIds: number[] = [];
  const userIds: number[] = [];
  const sessionIds: string[] = [];
  const propertyIds: number[] = [];
  const floorIds: number[] = [];
  const roomIds: number[] = [];
  const bedIds: number[] = [];
  const tenantIds: number[] = [];
  let server: Server | undefined;
  let baseUrl: string | undefined;
  let ownerToken: string | undefined;

  const [{ db, schema }, { signSessionToken }, { propertiesRouter }] = await Promise.all([
    import('../../db/index.ts'),
    import('../../lib/security.ts'),
    import('./properties.ts'),
  ]);

  const app = express();
  app.use(express.json());
  app.use('/api/properties', propertiesRouter);

  async function createProperty(organizationId: number, label: string): Promise<number> {
    const [property] = await db.insert(schema.properties).values({
      organizationId,
      name: `${label} ${nonce}`,
      slug: `${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${nonce}`,
      address: 'Test address',
      city: 'Test city',
      contactPhone: '9999999999',
    }).returning({ id: schema.properties.id });
    propertyIds.push(property.id);
    return property.id;
  }

  async function createOccupiedBed(organizationId: number, propertyId: number, label: string): Promise<number> {
    const [floor] = await db.insert(schema.floors).values({
      organizationId, propertyId, name: `${label} floor`, floorNumber: 1,
    }).returning({ id: schema.floors.id });
    floorIds.push(floor.id);
    const [room] = await db.insert(schema.rooms).values({
      organizationId, propertyId, floorId: floor.id, roomNumber: `${label}-${nonce}`, rentPerBed: 1000,
    }).returning({ id: schema.rooms.id });
    roomIds.push(room.id);
    const [bed] = await db.insert(schema.beds).values({
      organizationId, propertyId, floorId: floor.id, roomId: room.id,
      bedLabel: `Bed-${label}-${nonce}`, status: 'OCCUPIED',
    }).returning({ id: schema.beds.id });
    bedIds.push(bed.id);
    return bed.id;
  }

  async function createTenant(
    organizationId: number,
    propertyId: number,
    status: 'ACTIVE' | 'NOTICE',
    bedId: number | null = null
  ): Promise<number> {
    const [tenant] = await db.insert(schema.tenants).values({
      organizationId,
      propertyId,
      bedId,
      name: `Soft-delete ${status} tenant ${nonce}`,
      email: `${status.toLowerCase()}-${nonce}-${tenantIds.length}@example.test`,
      phone: '9999999999',
      joinDate: '2026-01-01',
      monthlyRent: 1000,
      status,
    }).returning({ id: schema.tenants.id });
    tenantIds.push(tenant.id);
    return tenant.id;
  }

  async function deleteProperty(propertyId: number): Promise<Response> {
    assert.ok(baseUrl);
    assert.ok(ownerToken);
    return fetch(`${baseUrl}/api/properties/${propertyId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
  }

  before(async () => {
    const identity = await pool.query<{ database: string; username: string; host: string; port: number }>(
      `SELECT current_database() AS database, current_user AS username,
              host(inet_server_addr()) AS host, inet_server_port() AS port`
    );
    assert.deepEqual(identity.rows[0], {
      database: databaseName,
      username: 'pgmantra_test_user',
      host: '127.0.0.1',
      port: 5432,
    });

    const [organization] = await db.insert(schema.organizations).values({
      name: `Soft Delete ${nonce}`,
      slug: `soft-delete-${nonce}`,
      commercialClassification: 'TEST',
      planTier: 'STANDARD',
      subscriptionStatus: 'ACTIVE',
      pilotEntitlement: false,
    }).returning({ id: schema.organizations.id });
    organizationIds.push(organization.id);

    const [otherOrganization] = await db.insert(schema.organizations).values({
      name: `Soft Delete Other ${nonce}`,
      slug: `soft-delete-other-${nonce}`,
      commercialClassification: 'TEST',
      planTier: 'STANDARD',
      subscriptionStatus: 'ACTIVE',
      pilotEntitlement: false,
    }).returning({ id: schema.organizations.id });
    organizationIds.push(otherOrganization.id);

    const [owner] = await db.insert(schema.users).values({
      organizationId: organization.id,
      name: `Soft Delete Owner ${nonce}`,
      email: `soft-delete-owner-${nonce}@example.test`,
      role: 'OWNER',
      assignedPropertyIds: [],
    }).returning({ id: schema.users.id, tokenVersion: schema.users.tokenVersion });
    userIds.push(owner.id);

    const sessionId = randomUUID();
    sessionIds.push(sessionId);
    await db.insert(schema.userSessions).values({ userId: owner.id, sessionId, ipAddress: '127.0.0.1' });
    ownerToken = signSessionToken({
      userId: owner.id, organizationId: organization.id, role: 'OWNER',
      tv: owner.tokenVersion, sid: sessionId, am: 'SESSION',
    });

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      server!.once('listening', resolve);
      server!.once('error', reject);
    });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    try {
      if (tenantIds.length) await db.delete(schema.tenants).where(inArray(schema.tenants.id, tenantIds));
      if (bedIds.length) await db.delete(schema.beds).where(inArray(schema.beds.id, bedIds));
      if (roomIds.length) await db.delete(schema.rooms).where(inArray(schema.rooms.id, roomIds));
      if (floorIds.length) await db.delete(schema.floors).where(inArray(schema.floors.id, floorIds));
      if (propertyIds.length) await db.delete(schema.properties).where(inArray(schema.properties.id, propertyIds));
      if (organizationIds.length) {
        await db.delete(schema.auditLogs).where(inArray(schema.auditLogs.organizationId, organizationIds));
      }
      if (sessionIds.length) await db.delete(schema.userSessions).where(inArray(schema.userSessions.sessionId, sessionIds));
      if (userIds.length) await db.delete(schema.users).where(inArray(schema.users.id, userIds));
      if (organizationIds.length) await db.delete(schema.organizations).where(inArray(schema.organizations.id, organizationIds));
    } finally {
      if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
      await pool.end();
      if (previousPool === undefined) Reflect.deleteProperty(globalThis, '_postgresPool');
      else Reflect.set(globalThis, '_postgresPool', previousPool);
      if (priorNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = priorNodeEnv;
      if (priorSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = priorSessionSecret;
    }
  });

  test('property deletion serializes billable occupancy and preserves ACTIVE/NOTICE rules', { timeout: 45_000 }, async () => {
    assert.ok(organizationIds[0] && organizationIds[1]);
    const organizationId = organizationIds[0];
    const otherOrganizationId = organizationIds[1];

    const emptyPropertyId = await createProperty(organizationId, 'Empty');
    const success = await deleteProperty(emptyPropertyId);
    assert.equal(success.status, 200);
    const deletedProperty = await pool.query<{ deleted: boolean }>(
      `SELECT deleted_at IS NOT NULL AS deleted FROM properties WHERE id = $1`, [emptyPropertyId]
    );
    assert.equal(deletedProperty.rows[0]?.deleted, true);

    const missing = await deleteProperty(2_000_000_000);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'Property not found' });

    const otherPropertyId = await createProperty(otherOrganizationId, 'Other');
    const crossOrganization = await deleteProperty(otherPropertyId);
    assert.equal(crossOrganization.status, 404);
    assert.deepEqual(await crossOrganization.json(), { error: 'Property not found' });

    const activePropertyId = await createProperty(organizationId, 'Active');
    await createTenant(organizationId, activePropertyId, 'ACTIVE');
    const activeBlocked = await deleteProperty(activePropertyId);
    assert.equal(activeBlocked.status, 409);
    assert.deepEqual(await activeBlocked.json(), {
      error: 'Cannot delete property with 1 active residents. Move out residents first.',
    });

    const noticePropertyId = await createProperty(organizationId, 'Notice');
    const noticeBedId = await createOccupiedBed(organizationId, noticePropertyId, 'Notice');
    await createTenant(organizationId, noticePropertyId, 'NOTICE', noticeBedId);
    const noticeDelete = await deleteProperty(noticePropertyId);
    assert.equal(noticeDelete.status, 200);
    const occupiedBedsUnderActiveProperties = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM beds b JOIN properties p ON p.id = b.property_id
       WHERE b.organization_id = $1 AND b.status = 'OCCUPIED' AND p.deleted_at IS NULL`,
      [organizationId]
    );
    assert.equal(occupiedBedsUnderActiveProperties.rows[0]?.count, '0');

    // Call the real route handler with a missing organization identity. A
    // normal authenticated user cannot reference one because of the user FK.
    const deleteLayer = propertiesRouter.stack.find((layer: {
      route?: { path?: string; methods?: Record<string, boolean>; stack?: Array<{ handle: unknown }> };
    }) => layer.route?.path === '/:id' && layer.route.methods?.delete);
    assert.ok(deleteLayer?.route?.stack?.length);
    const handler = deleteLayer.route.stack.at(-1)?.handle as (
      req: unknown, res: { status: (code: number) => unknown; json: (body: unknown) => unknown }
    ) => Promise<unknown>;
    let missingOrganizationStatus = 200;
    let missingOrganizationBody: unknown;
    await handler({
      params: { id: String(emptyPropertyId) },
      user: { id: userIds[0], organizationId: 2_000_000_000, role: 'OWNER' },
    }, {
      status(code: number) { missingOrganizationStatus = code; return this; },
      json(body: unknown) { missingOrganizationBody = body; return this; },
    });
    assert.equal(missingOrganizationStatus, 404);
    assert.deepEqual(missingOrganizationBody, { error: 'Organization not found' });

    // Hold the shared organization lock while an occupancy-changing transaction
    // inserts an ACTIVE tenant. The real DELETE handler must wait and recheck.
    const racePropertyId = await createProperty(organizationId, 'Race');
    const blocker = await pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM organizations WHERE id = $1 FOR UPDATE', [organizationId]);
      await blocker.query(
        `INSERT INTO tenants (organization_id, property_id, name, email, phone, join_date, monthly_rent, status)
         VALUES ($1, $2, $3, $4, '9999999999', '2026-01-01', 1000, 'ACTIVE')`,
        [organizationId, racePropertyId, `Concurrent active ${nonce}`, `race-${nonce}@example.test`]
      );
      const raceTenant = await blocker.query<{ id: number }>(
        `SELECT id FROM tenants WHERE organization_id = $1 AND property_id = $2 AND email = $3`,
        [organizationId, racePropertyId, `race-${nonce}@example.test`]
      );
      assert.ok(raceTenant.rows[0]?.id);
      tenantIds.push(raceTenant.rows[0].id);

      let requestSettled = false;
      const pendingDelete = deleteProperty(racePropertyId).then((response) => {
        requestSettled = true;
        return response;
      });
      let isWaitingOnOrganizationLock = false;
      for (let attempt = 0; attempt < 100 && !isWaitingOnOrganizationLock; attempt += 1) {
        const waiting = await pool.query<{ waiting: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM pg_stat_activity
             WHERE datname = current_database()
               AND usename = current_user
               AND pid <> pg_backend_pid()
               AND wait_event_type = 'Lock'
               AND query ILIKE '%organizations%'
           ) AS waiting`
        );
        isWaitingOnOrganizationLock = waiting.rows[0]?.waiting === true;
        if (!isWaitingOnOrganizationLock) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(isWaitingOnOrganizationLock, true, 'DELETE must block while waiting for the organization row lock');
      assert.equal(requestSettled, false, 'DELETE must wait for the organization occupancy lock');
      const beforeCommit = await pool.query<{ deleted: boolean }>(
        `SELECT deleted_at IS NOT NULL AS deleted FROM properties WHERE id = $1`, [racePropertyId]
      );
      assert.equal(beforeCommit.rows[0]?.deleted, false);
      await blocker.query('COMMIT');
      const raceResult = await pendingDelete;
      assert.equal(raceResult.status, 409);
      assert.deepEqual(await raceResult.json(), {
        error: 'Cannot delete property with 1 active residents. Move out residents first.',
      });
    } catch (error) {
      await blocker.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      blocker.release();
    }
  });
}
