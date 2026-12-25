import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { db, schema } from '../../db/index.ts';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';
import { logServerError } from '../safeLogger.ts';

export interface OrganizationDirectoryRow {
  id: number; name: string; slug: string; email: string; phone: string;
  planTier: string; subscriptionStatus: string; commercialClassification: string; pilotEntitlement: boolean;
  trialStartedAt: Date | null; trialEndsAt: Date | null; renewalAt: Date | null; createdAt: Date;
  ownerNames: string[]; ownerEmails: string[]; propertyCount: number; bedCount: number;
  occupiedBedCount: number; activeTenantCount: number;
}

export interface OrganizationDirectoryResult {
  organizations: OrganizationDirectoryRow[]; total: number; page: number; limit: number;
}

export type OrganizationDirectoryLoader = (query: {
  search: string; status?: string; plan?: string; page: number; limit: number;
}) => Promise<OrganizationDirectoryResult>;

export function createOrganizationDirectoryHandler(
  load: OrganizationDirectoryLoader = loadOrganizationDirectory
) {
  return async (req: Request, res: Response) => {
    const page = Number(req.query.page ?? 1);
    const limit = Number(req.query.limit ?? 25);
    const status = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : undefined;
    const plan = typeof req.query.plan === 'string' ? req.query.plan.toUpperCase() : undefined;
    const statuses = ['TRIALING', 'PILOT', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'EXPIRED', 'CANCELLED'];
    const plans = ['FREE', 'STARTER', 'GROWTH', 'ENTERPRISE'];
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      (status && !statuses.includes(status)) || (plan && !plans.includes(plan)) ||
      (req.query.search !== undefined && typeof req.query.search !== 'string')) {
      return res.status(400).json({ error: 'Invalid organization directory filters.' });
    }
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 120) : '';
    try {
      const result = await load({ search, status, plan, page, limit });
      return res.json(result);
    } catch (err) {
      logServerError('platform.organization_directory_failed', err, { req, res });
      return res.status(500).json({ error: 'Organization directory is unavailable.' });
    }
  };
}

export function buildOrganizationDirectoryQueries(query: {
  search: string; status?: string; plan?: string; page: number; limit: number;
}) {
  const where = [
    sql`${schema.organizations.slug} <> ${PLATFORM_ORG_SLUG}`,
    // Exclude unclaimed admin-curated directory placeholders (managed in Directory Hostels tab)
    sql`not (${schema.organizations.commercialClassification} = 'UNCLASSIFIED' and exists (select 1 from ${schema.properties} p where p.organization_id = "organizations"."id" and p.listing_origin = 'ADMIN_CURATED' and p.owner_claim_status = 'UNCLAIMED'))`,
  ];
  if (query.status) where.push(eq(schema.organizations.subscriptionStatus, query.status));
  if (query.plan) where.push(eq(schema.organizations.planTier, query.plan));
  if (query.search) {
    const pattern = `%${query.search.replace(/[\\%_]/g, '\\$&')}%`;
    where.push(or(
      ilike(schema.organizations.name, pattern), ilike(schema.organizations.email, pattern),
      ilike(schema.organizations.phone, pattern),
      sql`exists (select 1 from ${schema.users} u where u.organization_id = "organizations"."id" and u.role = 'OWNER' and (u.name ilike ${pattern} or u.email ilike ${pattern} or u.phone ilike ${pattern}))`
    )!);
  }
  const filter = and(...where);
  const countQuery = db.select({ total: sql<number>`count(*)::int` }).from(schema.organizations).where(filter);
  const listQuery = db.select({
    id: schema.organizations.id, name: schema.organizations.name, slug: schema.organizations.slug,
    email: schema.organizations.email, phone: schema.organizations.phone,
    planTier: schema.organizations.planTier, subscriptionStatus: schema.organizations.subscriptionStatus,
    commercialClassification: schema.organizations.commercialClassification,
    pilotEntitlement: schema.organizations.pilotEntitlement,
    trialStartedAt: schema.organizations.trialStartedAt, trialEndsAt: schema.organizations.trialEndsAt,
    renewalAt: schema.organizations.renewalAt, createdAt: schema.organizations.createdAt,
    ownerNames: sql<string[]>`coalesce((select array_agg(u.name order by u.name) from ${schema.users} u where u.organization_id = "organizations"."id" and u.role = 'OWNER' and u.is_active = true), array[]::text[])`,
    ownerEmails: sql<string[]>`coalesce((select array_agg(u.email order by u.email) from ${schema.users} u where u.organization_id = "organizations"."id" and u.role = 'OWNER' and u.is_active = true), array[]::text[])`,
    propertyCount: sql<number>`(select count(*)::int from ${schema.properties} p where p.organization_id = "organizations"."id" and p.deleted_at is null and p.record_status = 'ACTIVE')`,
    bedCount: sql<number>`(select count(*)::int from ${schema.beds} b join ${schema.properties} p on p.id = b.property_id where b.organization_id = "organizations"."id" and p.deleted_at is null and p.record_status = 'ACTIVE')`,
    occupiedBedCount: sql<number>`(select count(*)::int from ${schema.beds} b join ${schema.properties} p on p.id = b.property_id where b.organization_id = "organizations"."id" and b.status = 'OCCUPIED' and p.deleted_at is null and p.record_status = 'ACTIVE')`,
    activeTenantCount: sql<number>`(select count(*)::int from ${schema.tenants} t where t.organization_id = "organizations"."id" and t.deleted_at is null and t.record_source = 'LIVE' and t.status in ('ACTIVE', 'NOTICE'))`,
  }).from(schema.organizations).where(filter).orderBy(desc(schema.organizations.createdAt), desc(schema.organizations.id))
    .limit(query.limit).offset((query.page - 1) * query.limit);
  return { countQuery, listQuery };
}

export async function loadOrganizationDirectory(query: {
  search: string; status?: string; plan?: string; page: number; limit: number;
}): Promise<OrganizationDirectoryResult> {
  const { countQuery, listQuery } = buildOrganizationDirectoryQueries(query);
  const [totalRow] = await countQuery;
  const organizations = await listQuery;
  return { organizations, page: query.page, limit: query.limit, total: totalRow?.total ?? 0 };
}
