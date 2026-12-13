import { and, asc, count, desc, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db, schema } from '../../db/index.ts';
import type { PricingVersionConfigurationRow } from './persistedConfiguration.ts';

export interface PricingVersionHistoryQuery {
  offer?: 'LAUNCH' | 'STANDARD';
  status?: 'DRAFT' | 'PUBLISHED' | 'RETIRED';
  page: number;
  pageSize: number;
}

export interface PricingVersionHistoryRow {
  versionId: string;
  offer: string;
  effectiveFrom: string;
  status: string;
  createdBy: { id: number; name: string };
  createdAt: Date;
  publishedBy: { id: number; name: string } | null;
  publishedAt: Date | null;
}

export interface PricingVersionHistoryResult {
  versions: PricingVersionHistoryRow[];
  total: number;
}

export interface PricingVersionDetailsRow extends PricingVersionConfigurationRow {
  revision: number;
  createdBy: { id: number; name: string };
  createdAt: Date;
  publishedBy: { id: number; name: string } | null;
  publishedAt: Date | null;
}

export function buildPricingVersionHistoryQueries(
  query: PricingVersionHistoryQuery,
  queryDb: Pick<typeof db, 'select'> = db
) {
  const creator = alias(schema.users, 'pricing_version_creator');
  const publisher = alias(schema.users, 'pricing_version_publisher');
  const conditions = [];

  if (query.offer) conditions.push(eq(schema.pricingVersions.offer, query.offer));
  if (query.status) conditions.push(eq(schema.pricingVersions.status, query.status));
  const where = and(...conditions);

  return {
    versions: queryDb
      .select({
        versionId: schema.pricingVersions.versionId,
        offer: schema.pricingVersions.offer,
        effectiveFrom: schema.pricingVersions.effectiveFrom,
        status: schema.pricingVersions.status,
        createdBy: { id: creator.id, name: creator.name },
        createdAt: schema.pricingVersions.createdAt,
        publishedBy: { id: publisher.id, name: publisher.name },
        publishedAt: schema.pricingVersions.publishedAt,
      })
      .from(schema.pricingVersions)
      .innerJoin(creator, eq(schema.pricingVersions.createdByUserId, creator.id))
      .leftJoin(publisher, eq(schema.pricingVersions.publishedByUserId, publisher.id))
      .where(where)
      .orderBy(
        desc(schema.pricingVersions.effectiveFrom),
        desc(schema.pricingVersions.createdAt),
        asc(schema.pricingVersions.versionId)
      )
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize),
    total: queryDb
      .select({ total: count() })
      .from(schema.pricingVersions)
      .where(where),
  };
}

export function buildPricingVersionDetailsQuery(
  versionId: string,
  queryDb: Pick<typeof db, 'select'> = db
) {
  const creator = alias(schema.users, 'pricing_version_detail_creator');
  const publisher = alias(schema.users, 'pricing_version_detail_publisher');

  return queryDb
    .select({
      versionId: schema.pricingVersions.versionId,
      offer: schema.pricingVersions.offer,
      effectiveFrom: schema.pricingVersions.effectiveFrom,
      firstPropertyMonthlyPaise: schema.pricingVersions.firstPropertyMonthlyPaise,
      additionalPropertyMonthlyPaise: schema.pricingVersions.additionalPropertyMonthlyPaise,
      perBedMonthlyPaise: schema.pricingVersions.perBedMonthlyPaise,
      minimumMonthlyPaise: schema.pricingVersions.minimumMonthlyPaise,
      annualDiscountBasisPoints: schema.pricingVersions.annualDiscountBasisPoints,
      trialDurationDays: schema.pricingVersions.trialDurationDays,
      priceLockMonths: schema.pricingVersions.priceLockMonths,
      whatsappUtilityPerMessagePaise: schema.pricingVersions.whatsappUtilityPerMessagePaise,
      whatsappMarketingPerMessagePaise: schema.pricingVersions.whatsappMarketingPerMessagePaise,
      emailFreePerBedPerMonth: schema.pricingVersions.emailFreePerBedPerMonth,
      inAppPerMessagePaise: schema.pricingVersions.inAppPerMessagePaise,
      status: schema.pricingVersions.status,
      revision: schema.pricingVersions.revision,
      createdBy: { id: creator.id, name: creator.name },
      createdAt: schema.pricingVersions.createdAt,
      publishedBy: { id: publisher.id, name: publisher.name },
      publishedAt: schema.pricingVersions.publishedAt,
    })
    .from(schema.pricingVersions)
    .innerJoin(creator, eq(schema.pricingVersions.createdByUserId, creator.id))
    .leftJoin(publisher, eq(schema.pricingVersions.publishedByUserId, publisher.id))
    .where(eq(schema.pricingVersions.versionId, versionId))
    .limit(1);
}

export async function getPricingVersionDetails(versionId: string): Promise<PricingVersionDetailsRow | null> {
  const [version] = await buildPricingVersionDetailsQuery(versionId);
  return version ?? null;
}

export async function listPricingVersionHistory(
  query: PricingVersionHistoryQuery
): Promise<PricingVersionHistoryResult> {
  return db.transaction(
    async (tx) => {
      const queries = buildPricingVersionHistoryQueries(query, tx);
      const [versions, totals] = await Promise.all([queries.versions, queries.total]);
      return { versions, total: totals[0]?.total ?? 0 };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' }
  );
}
