import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import express from 'express';
import { and, eq, inArray } from 'drizzle-orm';
import { createAuthTestDatabasePool } from '../db/authTestConnection.ts';

if (!process.env.PGDESK_AUTH_TEST_DATABASE_URL) {
  test(
    'PostgreSQL invitation lifecycle serializes concurrent acceptance',
    { skip: 'Set PGDESK_AUTH_TEST_DATABASE_URL to an isolated, migrated *_test database.' },
    () => {}
  );
} else {
  const authTestPool = createAuthTestDatabasePool();
  if (!Reflect.set(globalThis, '_postgresPool', authTestPool)) {
    throw new Error('Unable to configure the isolated authentication test database pool.');
  }
  const [
    { db, schema },
    { acceptInvitation, createInvitation },
    { checkRateLimit, createInvitationToken, hashToken },
    { invitationsRouter },
  ] = await Promise.all([
    import('../db/index.ts'),
    import('./invitations.ts'),
    import('../lib/security.ts'),
    import('./routes/invitations.ts'),
  ]);
  const organizationIds: number[] = [];
  let propertyId: number | undefined;
  let floorId: number | undefined;
  let roomId: number | undefined;
  let bedId: number | undefined;
  let tenantId: number | undefined;
  const rateLimitKeyHashes: string[] = [];

  after(async () => {
    try {
      if (organizationIds.length) {
        await db.delete(schema.auditLogs).where(inArray(schema.auditLogs.organizationId, organizationIds));
        await db.delete(schema.invitations).where(inArray(schema.invitations.organizationId, organizationIds));
        if (tenantId) await db.delete(schema.tenants).where(eq(schema.tenants.id, tenantId));
        const users = await db
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(inArray(schema.users.organizationId, organizationIds));
        if (users.length) {
          await db.delete(schema.userSessions).where(
            inArray(schema.userSessions.userId, users.map((user) => user.id))
          );
        }
        await db.delete(schema.users).where(inArray(schema.users.organizationId, organizationIds));
      }
      if (rateLimitKeyHashes.length) {
        await db.delete(schema.rateLimitBuckets).where(
          inArray(schema.rateLimitBuckets.keyHash, rateLimitKeyHashes)
        );
      }
      if (bedId) await db.delete(schema.beds).where(eq(schema.beds.id, bedId));
      if (roomId) await db.delete(schema.rooms).where(eq(schema.rooms.id, roomId));
      if (floorId) await db.delete(schema.floors).where(eq(schema.floors.id, floorId));
      if (propertyId) {
        await db.delete(schema.properties).where(eq(schema.properties.id, propertyId));
      }
      if (organizationIds.length) {
        await db.delete(schema.organizations).where(inArray(schema.organizations.id, organizationIds));
      }
    } finally {
      await db.$client.end();
      Reflect.deleteProperty(globalThis, '_postgresPool');
    }
  });

  test('PostgreSQL invitation lifecycle serializes concurrent acceptance', async () => {
    const nonce = randomUUID();
    const email = `invitation-${nonce}@example.test`;
    const organizations = await db
      .insert(schema.organizations)
      .values([
        { name: `Invitation Test A ${nonce}`, slug: `invitation-test-a-${nonce}` },
        { name: `Invitation Test B ${nonce}`, slug: `invitation-test-b-${nonce}` },
      ])
      .returning({ id: schema.organizations.id });
    organizationIds.push(...organizations.map((organization) => organization.id));
    const [organizationA, organizationB] = organizations;

    const [property] = await db
      .insert(schema.properties)
      .values({
        organizationId: organizationB.id,
        name: `Invitation Test Property ${nonce}`,
        slug: `invitation-test-property-${nonce}`,
        address: 'Test Address',
        city: 'Test City',
        contactPhone: '9999999999',
      })
      .returning({ id: schema.properties.id });
    propertyId = property.id;
    const [floor] = await db
      .insert(schema.floors)
      .values({ organizationId: organizationB.id, propertyId, name: 'Test Floor' })
      .returning({ id: schema.floors.id });
    floorId = floor.id;
    const [room] = await db
      .insert(schema.rooms)
      .values({
        organizationId: organizationB.id,
        propertyId,
        floorId,
        roomNumber: 'TEST-1',
        rentPerBed: 1000,
      })
      .returning({ id: schema.rooms.id });
    roomId = room.id;
    const [bed] = await db
      .insert(schema.beds)
      .values({
        organizationId: organizationB.id,
        propertyId,
        floorId,
        roomId,
        bedLabel: 'A',
      })
      .returning({ id: schema.beds.id });
    bedId = bed.id;
    const [tenant] = await db
      .insert(schema.tenants)
      .values({
        organizationId: organizationB.id,
        propertyId,
        bedId,
        name: 'Invitation Test Resident',
        email,
        joinDate: '2026-01-01',
        monthlyRent: 1000,
      })
      .returning({ id: schema.tenants.id });
    tenantId = tenant.id;

    const now = new Date();
    const [actor] = await db
      .insert(schema.users)
      .values({
        organizationId: organizationB.id,
        name: 'Invitation Test Owner',
        email: `creator-${nonce}@example.test`,
        role: 'OWNER',
      })
      .returning({ id: schema.users.id });
    const activeInvitation = await createInvitation({
      organizationId: organizationB.id,
      createdByUserId: actor.id,
      actorName: 'Invitation Test Owner',
      actorRole: 'OWNER',
      name: 'Concurrent Resident',
      email,
      role: 'TENANT',
      tenantId,
    });
    const [storedInvitation] = await db
      .select({ tokenHash: schema.invitations.tokenHash })
      .from(schema.invitations)
      .where(eq(schema.invitations.id, activeInvitation.invitation.id));
    assert.equal(
      storedInvitation.tokenHash === hashToken(activeInvitation.token) &&
        storedInvitation.tokenHash !== activeInvitation.token,
      true
    );

    const tokens = {
      concurrent: activeInvitation.token,
      expired: createInvitationToken(),
      revoked: createInvitationToken(),
    };
    const invitations = await db
      .insert(schema.invitations)
      .values([
        {
          organizationId: organizationA.id,
          name: 'Expired Owner',
          email: `expired-${nonce}@example.test`,
          role: 'OWNER',
          tokenHash: hashToken(tokens.expired),
          expiresAt: new Date(now.getTime() - 60_000),
        },
        {
          organizationId: organizationA.id,
          name: 'Revoked Owner',
          email: `revoked-${nonce}@example.test`,
          role: 'OWNER',
          tokenHash: hashToken(tokens.revoked),
          expiresAt: new Date(now.getTime() + 60_000),
          revokedAt: now,
        },
      ])
      .returning({ id: schema.invitations.id });

    assert.ok(invitations.length === 2);
    await assert.rejects(() =>
      db
        .insert(schema.invitations)
        .values({
          organizationId: organizationA.id,
          tenantId,
          name: 'Cross-organization Resident',
          email,
          role: 'TENANT',
          tokenHash: hashToken(createInvitationToken()),
          expiresAt: new Date(now.getTime() + 60_000),
        })
        .returning()
    );
    assert.equal(await acceptInvitation('malformed-token', 'not-used'), null);
    assert.equal(await acceptInvitation(tokens.expired, 'not-used'), null);
    assert.equal(await acceptInvitation(tokens.revoked, 'not-used'), null);

    const app = express();
    app.use(express.json());
    app.use('/api/invitations', invitationsRouter);
    const server = app.listen(0);
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Could not start invitation integration server.');

    rateLimitKeyHashes.push(
      hashToken(`invitation-accept-ip:::ffff:127.0.0.1`),
      hashToken(`invitation-accept-ip:127.0.0.1`),
      hashToken(`invitation-accept-token:${tokens.concurrent}`)
    );
    let responses: Response[];
    try {
      responses = await Promise.all([
        fetch(`http://127.0.0.1:${address.port}/api/invitations/accept`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: tokens.concurrent, password: 'valid-test-password' }),
        }),
        fetch(`http://127.0.0.1:${address.port}/api/invitations/accept`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: tokens.concurrent, password: 'valid-test-password' }),
        }),
      ]);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }

    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 400]);
    const failureResponse = responses.find((response) => response.status === 400);
    assert.ok(failureResponse);
    assert.deepEqual(await failureResponse.json(), { error: 'Invitation is invalid or expired.' });
    const successResponse = responses.find((response) => response.status === 200);
    assert.ok(successResponse);
    assert.equal((await successResponse.json()).user.email, email);

    const [acceptedInvitation] = await db
      .select({
        acceptedAt: schema.invitations.acceptedAt,
        revokedAt: schema.invitations.revokedAt,
        expiredAt: schema.invitations.expiredAt,
      })
      .from(schema.invitations)
      .where(eq(schema.invitations.id, activeInvitation.invitation.id));
    assert.ok(acceptedInvitation.acceptedAt);
    assert.equal(acceptedInvitation.revokedAt, null);
    assert.equal(acceptedInvitation.expiredAt, null);
    const acceptedUsers = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.email, email));
    assert.equal(acceptedUsers.length, 1);
    const sessions = await db
      .select({ id: schema.userSessions.id })
      .from(schema.userSessions)
      .where(eq(schema.userSessions.userId, acceptedUsers[0].id));
    assert.equal(sessions.length, 1);
    const [linkedTenant] = await db
      .select({
        userId: schema.tenants.userId,
        accountLinkStatus: schema.tenants.accountLinkStatus,
      })
      .from(schema.tenants)
      .where(eq(schema.tenants.id, tenantId));
    assert.equal(linkedTenant.userId, acceptedUsers[0].id);
    assert.equal(linkedTenant.accountLinkStatus, 'LINKED');
    assert.equal(await acceptInvitation(tokens.concurrent, 'valid-test-password'), null);
    const usersAfterReuse = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.email, email));
    assert.equal(usersAfterReuse.length, 1);
    const [tenantAfterReuse] = await db
      .select({ userId: schema.tenants.userId })
      .from(schema.tenants)
      .where(eq(schema.tenants.id, tenantId));
    assert.equal(tenantAfterReuse.userId, acceptedUsers[0].id);

    const rollbackEmail = `rollback-${nonce}@example.test`;
    const rollbackInvitation = await createInvitation({
      organizationId: organizationB.id,
      createdByUserId: actor.id,
      actorName: 'Invitation Test Owner',
      actorRole: 'OWNER',
      name: 'Rollback Test Owner',
      email: rollbackEmail,
      role: 'OWNER',
    });
    const blocker = await authTestPool.connect();
    let blockerTransactionOpen = false;
    let acceptanceFailed: Promise<boolean> | undefined;
    try {
      await blocker.query('BEGIN');
      blockerTransactionOpen = true;
      await blocker.query(
        'INSERT INTO users (organization_id, name, email, role) VALUES ($1, $2, $3, $4)',
        [organizationB.id, 'Conflicting Test User', rollbackEmail, 'OWNER']
      );

      acceptanceFailed = acceptInvitation(
        rollbackInvitation.token,
        'valid-test-password'
      ).then(
        () => false,
        () => true
      );
      const waitDeadline = Date.now() + 10_000;
      let acceptanceBlockedOnUserInsert = false;
      while (Date.now() < waitDeadline && !acceptanceBlockedOnUserInsert) {
        const { rows } = await authTestPool.query(
          `SELECT 1
           FROM pg_stat_activity
           WHERE datname = current_database()
             AND pid <> pg_backend_pid()
             AND wait_event_type = 'Lock'
             AND query ILIKE '%insert into "users"%'
           LIMIT 1`
        );
        acceptanceBlockedOnUserInsert = rows.length > 0;
        if (!acceptanceBlockedOnUserInsert) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      }
      assert.equal(acceptanceBlockedOnUserInsert, true);

      await blocker.query('COMMIT');
      blockerTransactionOpen = false;
      assert.equal(await acceptanceFailed, true);
    } finally {
      if (blockerTransactionOpen) {
        await blocker.query('ROLLBACK');
        if (acceptanceFailed) await acceptanceFailed;
      }
      blocker.release();
    }

    const [unclaimedInvitation] = await db
      .select({ acceptedAt: schema.invitations.acceptedAt })
      .from(schema.invitations)
      .where(eq(schema.invitations.id, rollbackInvitation.invitation.id));
    assert.equal(unclaimedInvitation.acceptedAt, null);
    const rollbackUsers = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.email, rollbackEmail));
    assert.equal(rollbackUsers.length, 1);
    const acceptedAuditEvents = await db
      .select({ id: schema.auditLogs.id })
      .from(schema.auditLogs)
      .where(
        and(
          eq(schema.auditLogs.entityId, String(rollbackInvitation.invitation.id)),
          eq(schema.auditLogs.action, 'INVITATION_ACCEPTED')
        )
      );
    assert.equal(acceptedAuditEvents.length, 0);

    const sharedRateLimitKey = `integration-rate-limit:${nonce}`;
    rateLimitKeyHashes.push(hashToken(sharedRateLimitKey));
    const rateLimitRequests = [
      { key: sharedRateLimitKey, maxRequests: 1, windowMs: 60_000 },
      { key: sharedRateLimitKey, maxRequests: 1, windowMs: 60_000 },
    ] as const;
    const rateLimitStartedAt = new Date();
    const rateLimitOutcomes = await Promise.all(
      rateLimitRequests.map(({ key, maxRequests, windowMs }) =>
        checkRateLimit(key, maxRequests, windowMs)
      )
    );
    const [rateLimitBucketBeforeAssertion] = await db
      .select({
        count: schema.rateLimitBuckets.count,
        resetAt: schema.rateLimitBuckets.resetAt,
      })
      .from(schema.rateLimitBuckets)
      .where(eq(schema.rateLimitBuckets.keyHash, hashToken(sharedRateLimitKey)));
    assert.equal(rateLimitOutcomes.filter(Boolean).length, 1);
    assert.ok(rateLimitBucketBeforeAssertion);
    assert.equal(rateLimitBucketBeforeAssertion.count, 2);
    assert.ok(rateLimitBucketBeforeAssertion.resetAt > rateLimitStartedAt);

    const repeatedRateLimitOutcomes = await Promise.all([
      checkRateLimit(sharedRateLimitKey, 1, 60_000),
      checkRateLimit(sharedRateLimitKey, 1, 60_000),
      checkRateLimit(sharedRateLimitKey, 1, 60_000),
    ]);
    assert.equal(repeatedRateLimitOutcomes.filter(Boolean).length, 0);
    const [rateLimitBucket] = await db
      .select({
        count: schema.rateLimitBuckets.count,
        resetAt: schema.rateLimitBuckets.resetAt,
      })
      .from(schema.rateLimitBuckets)
      .where(eq(schema.rateLimitBuckets.keyHash, hashToken(sharedRateLimitKey)));
    assert.equal(rateLimitBucket.count, 2);
    assert.equal(rateLimitBucket.resetAt.getTime(), rateLimitBucketBeforeAssertion.resetAt.getTime());

    const sequentialRateLimitKey = `${sharedRateLimitKey}:sequential`;
    rateLimitKeyHashes.push(hashToken(sequentialRateLimitKey));
    const sequentialRateLimitStartedAt = new Date();
    assert.equal(await checkRateLimit(sequentialRateLimitKey, 1, 60_000), true);
    assert.equal(await checkRateLimit(sequentialRateLimitKey, 1, 60_000), false);
    const [sequentialRateLimitBucket] = await db
      .select({
        count: schema.rateLimitBuckets.count,
        resetAt: schema.rateLimitBuckets.resetAt,
      })
      .from(schema.rateLimitBuckets)
      .where(eq(schema.rateLimitBuckets.keyHash, hashToken(sequentialRateLimitKey)));
    assert.equal(sequentialRateLimitBucket.count, 2);
    assert.ok(sequentialRateLimitBucket.resetAt > sequentialRateLimitStartedAt);
  });
}
