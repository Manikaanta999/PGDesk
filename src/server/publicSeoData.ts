import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { ensureSeeded } from '../db/seed.ts';
import {
  buildBreadcrumbJsonLd,
  buildPropertyLodgingJsonLd,
} from '../data/seoSchemas.ts';
import type { LlmsPropertySummary } from '../lib/llmsTxt.ts';
import { PLATFORM_ORG_SLUG } from '../lib/platformAuth.ts';
import { loadUploadedMediaMetaMap, splitPropertyMedia } from './propertyMediaDb.ts';
import {
  normalizePublicPath,
  type InjectPublicRouteMetadataOptions,
} from '../lib/publicRouteMeta.ts';
import type { SitemapPropertyEntry } from '../lib/seoSitemap.ts';
import { isDemoModeEnabled } from '../lib/security.ts';

function buildVisiblePropertiesWhere(demoEnabled: boolean) {
  return demoEnabled
    ? and(
        eq(schema.properties.isPublic, true),
        eq(schema.properties.recordStatus, 'ACTIVE'),
        isNull(schema.properties.deletedAt),
        ne(schema.organizations.slug, PLATFORM_ORG_SLUG)
      )
    : and(
        eq(schema.properties.isPublic, true),
        eq(schema.properties.recordStatus, 'ACTIVE'),
        isNull(schema.properties.deletedAt),
        ne(schema.organizations.slug, PLATFORM_ORG_SLUG),
        ne(schema.organizations.slug, 'sharma-residency')
      );
}

const SITEMAP_CACHE_TTL_MS = 10 * 60 * 1000;
const SITEMAP_DB_TIMEOUT_MS = 2500;
let cachedSitemapProps: { fetchedAt: number; entries: SitemapPropertyEntry[] } | null = null;

export async function queryPublicPropertiesForSitemap(): Promise<SitemapPropertyEntry[]> {
  const now = Date.now();
  if (cachedSitemapProps && now - cachedSitemapProps.fetchedAt < SITEMAP_CACHE_TTL_MS) {
    return cachedSitemapProps.entries;
  }

  try {
    const entries = await Promise.race<SitemapPropertyEntry[]>([
      (async () => {
        await ensureSeeded();
        const demoEnabled = isDemoModeEnabled();
        return db
          .select({ slug: schema.properties.slug, updatedAt: schema.properties.updatedAt })
          .from(schema.properties)
          .innerJoin(schema.organizations, eq(schema.properties.organizationId, schema.organizations.id))
          .where(buildVisiblePropertiesWhere(demoEnabled));
      })(),
      new Promise<SitemapPropertyEntry[]>((_, reject) => {
        const timer = setTimeout(() => reject(new Error('sitemap_db_timeout')), SITEMAP_DB_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);

    cachedSitemapProps = { fetchedAt: Date.now(), entries };
    return entries;
  } catch {
    // Serve last cached entries or static sitemap immediately rather than stalling/failing crawler fetches
    return cachedSitemapProps?.entries ?? [];
  }
}

export async function queryPublicPropertySummariesForLlms(): Promise<LlmsPropertySummary[]> {
  await ensureSeeded();
  const demoEnabled = isDemoModeEnabled();
  const rows = await db
    .select({
      id: schema.properties.id,
      slug: schema.properties.slug,
      name: schema.properties.name,
      city: schema.properties.city,
      locality: schema.properties.locality,
      genderType: schema.properties.genderType,
    })
    .from(schema.properties)
    .innerJoin(schema.organizations, eq(schema.properties.organizationId, schema.organizations.id))
    .where(buildVisiblePropertiesWhere(demoEnabled))
    .limit(50);

  if (rows.length === 0) return [];
  const propIds = rows.map((r) => r.id);

  const [rooms, beds, reviews] = await Promise.all([
    db
      .select({ propertyId: schema.rooms.propertyId, rentPerBed: schema.rooms.rentPerBed })
      .from(schema.rooms)
      .where(inArray(schema.rooms.propertyId, propIds)),
    db
      .select({ propertyId: schema.beds.propertyId, status: schema.beds.status })
      .from(schema.beds)
      .where(inArray(schema.beds.propertyId, propIds)),
    db
      .select({ propertyId: schema.propertyReviews.propertyId, rating: schema.propertyReviews.rating })
      .from(schema.propertyReviews)
      .where(
        and(
          inArray(schema.propertyReviews.propertyId, propIds),
          eq(schema.propertyReviews.moderationStatus, 'APPROVED')
        )
      ),
  ]);

  return rows.map((row) => {
    const pRooms = rooms.filter((r) => r.propertyId === row.id);
    const minRent =
      pRooms.length > 0 ? Math.min(...pRooms.map((r) => r.rentPerBed)) : null;
    const vacantBeds = beds.filter(
      (b) => b.propertyId === row.id && b.status === 'VACANT'
    ).length;
    const pReviews = reviews.filter((rev) => rev.propertyId === row.id);
    const reviewCount = pReviews.length;
    const averageRating =
      reviewCount > 0
        ? Math.round((pReviews.reduce((s, r) => s + r.rating, 0) / reviewCount) * 10) / 10
        : null;

    return {
      slug: row.slug,
      name: row.name,
      city: row.city,
      locality: row.locality,
      genderType: row.genderType,
      minRent,
      vacantBeds,
      averageRating,
      reviewCount,
    };
  });
}

export async function resolveDynamicPublicRouteSeo(
  requestPath: string,
  baseUrl: string
): Promise<InjectPublicRouteMetadataOptions | null> {
  const normalized = normalizePublicPath(requestPath);
  if (!normalized.startsWith('/pg/')) return null;
  const slug = normalized.slice('/pg/'.length).split('/')[0]?.trim();
  if (!slug) return null;

  await ensureSeeded();
  const demoEnabled = isDemoModeEnabled();
  const [row] = await db
    .select({
      property: schema.properties,
      orgSlug: schema.organizations.slug,
    })
    .from(schema.properties)
    .innerJoin(schema.organizations, eq(schema.properties.organizationId, schema.organizations.id))
    .where(and(eq(schema.properties.slug, slug), buildVisiblePropertiesWhere(demoEnabled)))
    .limit(1);

  if (!row) return null;
  const prop = row.property;

  const [pRooms, pBeds, reviews] = await Promise.all([
    db
      .select({ rentPerBed: schema.rooms.rentPerBed })
      .from(schema.rooms)
      .where(eq(schema.rooms.propertyId, prop.id)),
    db
      .select({ status: schema.beds.status })
      .from(schema.beds)
      .where(eq(schema.beds.propertyId, prop.id)),
    db
      .select({ rating: schema.propertyReviews.rating })
      .from(schema.propertyReviews)
      .where(
        and(
          eq(schema.propertyReviews.propertyId, prop.id),
          eq(schema.propertyReviews.moderationStatus, 'APPROVED')
        )
      ),
  ]);

  const minRent = pRooms.length > 0 ? Math.min(...pRooms.map((r) => r.rentPerBed)) : null;
  const vacantBeds = pBeds.filter((b) => b.status === 'VACANT').length;
  const reviewCount = reviews.length;
  const averageRating =
    reviewCount > 0
      ? Math.round((reviews.reduce((s, r) => s + r.rating, 0) / reviewCount) * 10) / 10
      : null;

  const cleanBase = baseUrl.replace(/\/+$/, '') || 'https://pgmantra.in';
  const canonicalPath = `/pg/${encodeURIComponent(prop.slug)}`;
  const locationLabel = [prop.locality, prop.city].filter(Boolean).join(', ');
  const genderLabel =
    prop.genderType === 'BOYS'
      ? 'Boys PG & Hostel'
      : prop.genderType === 'GIRLS'
        ? 'Girls PG & Hostel'
        : 'Co-Ed Hostel & PG';
  const rentSummary =
    typeof minRent === 'number' && minRent > 0
      ? ` Starting ₹${minRent.toLocaleString('en-IN')}/month.`
      : '';
  const bedsSummary = vacantBeds > 0 ? ` ${vacantBeds} vacant beds available.` : '';
  const title = `${prop.name} — ${genderLabel} in ${locationLabel} | PGMantra`;
  const description =
    (prop.description?.trim() ? `${prop.description.trim()} ` : '') +
    `Verified ${genderLabel} in ${locationLabel}.${rentSummary}${bedsSummary} View amenities, photos, and genuine stay reviews on PGMantra.`;

  const firstPhotoRaw = Array.isArray(prop.photos) ? prop.photos : [];
  const mediaMeta = await loadUploadedMediaMetaMap([firstPhotoRaw]);
  const { photos: cleanImages } = splitPropertyMedia(firstPhotoRaw, mediaMeta, true);
  const firstPhoto = cleanImages.length > 0 ? cleanImages[0] : undefined;

  return {
    overrideMeta: {
      canonicalPath,
      title,
      description,
      ogType: 'website',
      lang: 'en',
      ogImageUrl: firstPhoto,
    },
    jsonLd: [
      buildPropertyLodgingJsonLd({
        baseUrl: cleanBase,
        slug: prop.slug,
        name: prop.name,
        description,
        city: prop.city,
        locality: prop.locality,
        address: prop.address,
        genderType: genderLabel,
        minRent,
        latitude: prop.latitude,
        longitude: prop.longitude,
        amenities: Array.isArray(prop.amenities) ? prop.amenities : [],
        photos: cleanImages,
        reviewCount,
        averageRating,
      }),
      buildBreadcrumbJsonLd([
        { name: 'Home', url: `${cleanBase}/` },
        { name: 'Hostels', url: `${cleanBase}/hostels` },
        { name: prop.city, url: `${cleanBase}/hostels/${prop.city.toLowerCase().replace(/\s+/g, '-')}` },
        { name: prop.name, url: `${cleanBase}${canonicalPath}` },
      ]),
    ],
  };
}
