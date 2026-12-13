import 'dotenv/config';
import { eq, sql } from 'drizzle-orm';
import { db, schema } from '../src/db/index.ts';
import { PLATFORM_ORG_SLUG } from '../src/lib/platformAuth.ts';
import { hashPassword, validateSessionSecret } from '../src/lib/security.ts';
import { recordAuditTx } from '../src/server/audit.ts';

const CONFIRMATION = 'CREATE_FIRST_PLATFORM_SUPER_ADMIN';

async function bootstrapPlatformAdmin(): Promise<void> {
  if (process.env.PLATFORM_ADMIN_BOOTSTRAP_CONFIRM !== CONFIRMATION) {
    throw new Error('Set PLATFORM_ADMIN_BOOTSTRAP_CONFIRM to the required confirmation value.');
  }

  validateSessionSecret();
  const name = process.env.PLATFORM_ADMIN_NAME?.trim();
  const email = process.env.PLATFORM_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.PLATFORM_ADMIN_PASSWORD;
  if (!name || !email || !password) {
    throw new Error('PLATFORM_ADMIN_NAME, PLATFORM_ADMIN_EMAIL, and PLATFORM_ADMIN_PASSWORD are required.');
  }
  if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 12 || password.length > 100) {
    throw new Error('Platform administrator credentials do not meet the required format.');
  }

  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(681029441)`);

    const [existingOrganization] = await tx
      .select({ id: schema.organizations.id })
      .from(schema.organizations)
      .where(eq(schema.organizations.slug, PLATFORM_ORG_SLUG))
      .limit(1);
    if (existingOrganization) {
      throw new Error('Platform organization is already provisioned.');
    }

    const [existingUser] = await tx
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(sql`lower(${schema.users.email}) = ${email}`)
      .limit(1);
    if (existingUser) {
      throw new Error('The configured platform administrator email is already in use.');
    }

    const [organization] = await tx
      .insert(schema.organizations)
      .values({
        name: 'PGMantra Platform',
        slug: PLATFORM_ORG_SLUG,
        email,
        phone: '',
        address: '',
        planTier: 'ENTERPRISE',
      })
      .returning();

    const [user] = await tx
      .insert(schema.users)
      .values({
        organizationId: organization.id,
        name,
        email,
        passwordHash: hashPassword(password),
        role: 'ADMIN',
        isActive: true,
        emailVerified: true,
        phoneVerified: false,
      })
      .returning({ id: schema.users.id, name: schema.users.name, role: schema.users.role });

    await recordAuditTx(tx, {
      organizationId: organization.id,
      actorUserId: user.id,
      actorName: user.name,
      actorRole: user.role,
      action: 'PLATFORM_ADMIN_BOOTSTRAPPED',
      entityType: 'ORGANIZATION',
      entityId: organization.id,
      metadata: {},
    });
  });

  console.log('Platform Super Admin bootstrap completed.');
}

bootstrapPlatformAdmin()
  .catch((err) => {
    console.error('Platform Super Admin bootstrap failed. Verify the required environment configuration and protected logs.');
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$client.end();
  });
