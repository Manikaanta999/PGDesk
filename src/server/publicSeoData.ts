import { and, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { ensureSeeded } from '../db/seed.ts';
import { findSeoLocationBySlug, SEO_LOCATIONS } from '../data/seoLocations.ts';
import {
  extractLocationHubsFromHostels,
  matchHostelsByDatabaseLocation,
  toLocationHubSlug,
} from '../lib/autoLocationSeo.ts';
import {
  buildBreadcrumbJsonLd,
  buildCollectionPageJsonLd,
  buildFaqPageJsonLd,
  buildHostelDirectoryItemListJsonLd,
  buildOrganizationJsonLd,
  buildPropertyLodgingJsonLd,
  type FaqEntry,
} from '../data/seoSchemas.ts';
import {
  compareRatedThenAlphabetical,
  mergeRoomPricing,
  resolvePropertyCoordinates,
  summarizeRoomsByType,
  type NormalizedRoomSummaryItem,
} from '../lib/geoRanking.ts';
import type { LlmsPropertySummary } from '../lib/llmsTxt.ts';
import { PLATFORM_ORG_SLUG } from '../lib/platformAuth.ts';
import {
  normalizePublicPath,
  type InjectPublicRouteMetadataOptions,
} from '../lib/publicRouteMeta.ts';
import { isDemoModeEnabled } from '../lib/security.ts';
import type { SitemapPropertyEntry } from '../lib/seoSitemap.ts';
import {
  EMPTY_PROPERTY_PUBLIC_EXTRAS,
  extractIndianDialDigits,
  formatPublicBedAvailability,
  type PropertySocialLinks,
} from '../lib/socialLinks.ts';
import { loadUploadedMediaMetaMap, splitPropertyMedia } from './propertyMediaDb.ts';
import { loadPropertyPublicExtrasMap } from './propertySocialLinks.ts';
import {
  computeHostelRatingAggregate,
  type FeatureScoreSummary,
} from '../lib/ratingPolicy.ts';
import { loadPropertyReviewMetaMap } from './propertyReviewMeta.ts';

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

export interface LiveSeoHostelRecord {
  id: number;
  slug: string;
  name: string;
  address: string;
  locality: string;
  city: string;
  genderType: string;
  description: string;
  contactName: string;
  contactPhone: string;
  latitude: number | null;
  longitude: number | null;
  nearbyLandmarks: string[];
  amenities: string[];
  rules: string[];
  photos: string[];
  roomSummary: NormalizedRoomSummaryItem[];
  minRent: number | null;
  maxRent: number | null;
  vacantBeds: number;
  totalBeds: number;
  vacantBedsIsTenPlus: boolean;
  isSoftwarePowered: boolean;
  averageRating: number | null;
  reviewCount: number;
  bestFeatures: FeatureScoreSummary[];
  reviews: Array<{
    reviewerName: string;
    stayDurationLabel: string;
    rating: number;
    comment: string;
    createdAt: Date;
  }>;
  socialLinks: PropertySocialLinks;
  listingOrigin: string;
  ownerClaimStatus: string;
  isOwnerConfigured: boolean;
  updatedAt: Date;
}

const SEO_CACHE_TTL_MS = 60 * 1000;
const SEO_DB_TIMEOUT_MS = 2500;
let cachedSeoHostels: { fetchedAt: number; items: LiveSeoHostelRecord[] } | null = null;

function escapeSeoHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatTitleCaseHubSlug(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function formatGenderTitle(genderType: string): string {
  if (genderType === 'BOYS') return 'Boys PG & Hostel';
  if (genderType === 'GIRLS') return 'Girls PG & Hostel';
  return 'Co-Ed Hostel & PG';
}

export async function queryAllLivePublicHostelsForSeo(): Promise<LiveSeoHostelRecord[]> {
  const now = Date.now();
  if (cachedSeoHostels && now - cachedSeoHostels.fetchedAt < SEO_CACHE_TTL_MS) {
    return cachedSeoHostels.items;
  }

  try {
    const items = await Promise.race<LiveSeoHostelRecord[]>([
      (async () => {
        await ensureSeeded();
        const demoEnabled = isDemoModeEnabled();
        const rawProps = await db
          .select({
            property: schema.properties,
            accountTier: schema.organizations.accountTier,
          })
          .from(schema.properties)
          .innerJoin(
            schema.organizations,
            eq(schema.properties.organizationId, schema.organizations.id)
          )
          .where(buildVisiblePropertiesWhere(demoEnabled))
          .limit(2500);

        if (rawProps.length === 0) return [];
        const propIds = rawProps.map((r) => r.property.id);

        const [rooms, beds, reviews, mediaMetaMap, extrasMap] = await Promise.all([
          db.select().from(schema.rooms).where(inArray(schema.rooms.propertyId, propIds)),
          db.select().from(schema.beds).where(inArray(schema.beds.propertyId, propIds)),
          db
            .select({
              id: schema.propertyReviews.id,
              propertyId: schema.propertyReviews.propertyId,
              reviewerName: schema.propertyReviews.reviewerName,
              stayDurationLabel: schema.propertyReviews.stayDurationLabel,
              rating: schema.propertyReviews.rating,
              isVerifiedStay: schema.propertyReviews.isVerifiedStay,
              comment: schema.propertyReviews.comment,
              createdAt: schema.propertyReviews.createdAt,
            })
            .from(schema.propertyReviews)
            .where(
              and(
                inArray(schema.propertyReviews.propertyId, propIds),
                eq(schema.propertyReviews.moderationStatus, 'APPROVED')
              )
            )
            .orderBy(desc(schema.propertyReviews.createdAt)),
          loadUploadedMediaMetaMap(
            rawProps.map((r) => (Array.isArray(r.property.photos) ? r.property.photos : []))
          ),
          loadPropertyPublicExtrasMap(db, propIds),
        ]);

        const reviewMetaMap =
          reviews.length > 0
            ? await loadPropertyReviewMetaMap(
                db,
                reviews.map((r) => r.id)
              )
            : new Map();

        return rawProps.map(({ property: p, accountTier }) => {
          const pRooms = rooms.filter((r) => r.propertyId === p.id);
          const pBeds = beds.filter((b) => b.propertyId === p.id);
          const pricing = mergeRoomPricing(
            summarizeRoomsByType(pRooms, pBeds),
            Array.isArray(p.roomPricingSummary) ? p.roomPricingSummary : []
          );
          const extras = extrasMap.get(p.id) ?? EMPTY_PROPERTY_PUBLIC_EXTRAS;
          const useManual =
            accountTier === 'LISTING_ONLY' && extras.manualVacantBeds !== null;
          const vacantBeds = useManual ? extras.manualVacantBeds! : pricing.vacantBeds;
          const totalBeds = useManual ? 0 : pricing.totalBeds;
          const vacantBedsIsTenPlus = useManual && extras.manualVacantBeds! >= 10;

          const pReviews = reviews.filter((rev) => rev.propertyId === p.id);
          const ratingAgg = computeHostelRatingAggregate(
            pReviews.map((rev) => {
              const meta = reviewMetaMap.get(rev.id);
              return {
                rating: rev.rating,
                isVerifiedStay: rev.isVerifiedStay,
                subRatings: meta?.subRatings,
                exactOverall: meta?.exactOverall,
                trustWeight: meta?.trustWeight,
              };
            })
          );
          const reviewCount = ratingAgg.reviewCount;
          const averageRating = ratingAgg.avgRating;

          const resolvedCoords = resolvePropertyCoordinates({
            latitude: p.latitude,
            longitude: p.longitude,
            address: p.address,
            locality: p.locality,
            nearbyLandmarks: Array.isArray(p.nearbyLandmarks) ? p.nearbyLandmarks : [],
            city: p.city,
          });
          const media = splitPropertyMedia(
            Array.isArray(p.photos) ? p.photos : [],
            mediaMetaMap,
            true
          );

          const isOwnerConfigured =
            p.listingOrigin !== 'ADMIN_CURATED' || p.ownerClaimStatus === 'CONFIGURED';

          return {
            id: p.id,
            slug: p.slug,
            name: p.name,
            address: p.address,
            locality: p.locality,
            city: p.city,
            genderType: p.genderType,
            description: p.description,
            contactName: isOwnerConfigured ? p.contactName : 'Pending Owner Verification',
            contactPhone: isOwnerConfigured ? extractIndianDialDigits(p.contactPhone) : '',
            latitude: resolvedCoords.latitude,
            longitude: resolvedCoords.longitude,
            nearbyLandmarks: Array.isArray(p.nearbyLandmarks) ? p.nearbyLandmarks : [],
            amenities: Array.isArray(p.amenities) ? p.amenities : [],
            rules: Array.isArray(p.rules) ? p.rules : [],
            photos: media.photos,
            roomSummary: pricing.roomSummary,
            minRent: pricing.minRent > 0 ? pricing.minRent : null,
            maxRent: pricing.maxRent > 0 ? pricing.maxRent : null,
            vacantBeds: isOwnerConfigured ? vacantBeds : 0,
            totalBeds: isOwnerConfigured ? totalBeds : 0,
            vacantBedsIsTenPlus: isOwnerConfigured && vacantBedsIsTenPlus,
            isSoftwarePowered: isOwnerConfigured && accountTier === 'LISTING_AND_SOFTWARE',
            averageRating,
            reviewCount,
            bestFeatures: ratingAgg.bestFeatures,
            reviews: pReviews.slice(0, 5),
            socialLinks: isOwnerConfigured
              ? {
                  instagramUrl: extras.instagramUrl,
                  facebookUrl: extras.facebookUrl,
                  youtubeUrl: extras.youtubeUrl,
                }
              : { instagramUrl: '', facebookUrl: '', youtubeUrl: '' },
            listingOrigin: p.listingOrigin,
            ownerClaimStatus: p.ownerClaimStatus,
            isOwnerConfigured,
            updatedAt: p.updatedAt,
          };
        });
      })(),
      new Promise<LiveSeoHostelRecord[]>((_, reject) => {
        const timer = setTimeout(() => reject(new Error('seo_db_timeout')), SEO_DB_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);

    cachedSeoHostels = { fetchedAt: Date.now(), items };
    return items;
  } catch {
    return cachedSeoHostels?.items ?? [];
  }
}

export async function queryPublicPropertiesForSitemap(): Promise<SitemapPropertyEntry[]> {
  const hostels = await queryAllLivePublicHostelsForSeo();
  // Exclude thin unconfigured directory stubs from /pg/ sitemap URLs so Google's crawl budget
  // concentrates on claimed/configured hostels and rich /hostels/:location hub pages.
  return hostels
    .filter((h) => h.isOwnerConfigured)
    .map((h) => ({ slug: h.slug, updatedAt: h.updatedAt }));
}

export async function queryPublicHubSlugsForSitemap(): Promise<string[]> {
  const hostels = await queryAllLivePublicHostelsForSeo();
  return extractLocationHubsFromHostels(hostels).map((hub) => hub.slug);
}

export async function queryPublicPropertySummariesForLlms(): Promise<LlmsPropertySummary[]> {
  const hostels = await queryAllLivePublicHostelsForSeo();
  return hostels.map((h) => ({
    slug: h.slug,
    name: h.name,
    city: h.city,
    locality: h.locality,
    genderType: h.genderType,
    minRent: h.minRent,
    vacantBeds: h.vacantBeds,
    totalBeds: h.totalBeds,
    vacantBedsIsTenPlus: h.vacantBedsIsTenPlus,
    averageRating: h.averageRating,
    reviewCount: h.reviewCount,
    nearbyLandmarks: h.nearbyLandmarks,
    amenities: h.amenities,
    contactPhone: h.contactPhone,
  }));
}

function compareHubListings(a: LiveSeoHostelRecord, b: LiveSeoHostelRecord): number {
  const tierDiff = (b.isOwnerConfigured ? 1 : 0) - (a.isOwnerConfigured ? 1 : 0);
  if (tierDiff !== 0) return tierDiff;
  return compareRatedThenAlphabetical(a, b);
}

function filterHostelsForHub(
  hostels: readonly LiveSeoHostelRecord[],
  hubSlug?: string
): {
  matched: LiveSeoHostelRecord[];
  matchedHubLabel: string | null;
} {
  if (!hubSlug) {
    return {
      matched: [...hostels].sort(compareHubListings),
      matchedHubLabel: null,
    };
  }
  const loc = findSeoLocationBySlug(hubSlug);
  const autoHubs = extractLocationHubsFromHostels(hostels);
  const autoHub = autoHubs.find((h) => h.slug === hubSlug) ?? null;

  const queryText = loc ? loc.city : autoHub ? autoHub.label : formatTitleCaseHubSlug(hubSlug);
  const dbMatch = matchHostelsByDatabaseLocation(hostels, {
    queryOrSlug: queryText,
    geoExpansionKm: 10,
  });

  return {
    matched: [...dbMatch.results].sort(compareHubListings),
    matchedHubLabel: autoHub?.label ?? null,
  };
}

function buildPropertySsrHtml(prop: LiveSeoHostelRecord, faqs: readonly FaqEntry[]): string {
  const genderLabel = formatGenderTitle(prop.genderType);
  const bedsLabel = formatPublicBedAvailability({
    vacantBeds: prop.vacantBeds,
    totalBeds: prop.totalBeds,
    vacantBedsIsTenPlus: prop.vacantBedsIsTenPlus,
    isSoftwarePowered: prop.isSoftwarePowered,
    style: 'overview',
  });
  const rentLabel =
    typeof prop.minRent === 'number' && prop.minRent > 0
      ? typeof prop.maxRent === 'number' && prop.maxRent > prop.minRent
        ? `₹${prop.minRent.toLocaleString('en-IN')} – ₹${prop.maxRent.toLocaleString('en-IN')}/month`
        : `From ₹${prop.minRent.toLocaleString('en-IN')}/month`
      : 'Call hostel for monthly tariff';

  const ratingBlock =
    prop.reviewCount > 0 && prop.averageRating
      ? `<p>Rated <strong>${prop.averageRating.toFixed(1)} / 5</strong> based on ${prop.reviewCount} verified reviews.</p>`
      : '';

  const roomRows =
    prop.roomSummary.length > 0
      ? `<ul>${prop.roomSummary
          .map(
            (r) =>
              `<li>${escapeSeoHtml(r.roomType)} Sharing (${r.acAvailable ? 'AC' : 'Non-AC'}) — ₹${Number(
                r.minRent ?? r.rentPerBed ?? 0
              ).toLocaleString('en-IN')}/month · ${r.vacantBeds}/${r.totalBeds} vacant</li>`
          )
          .join('')}</ul>`
      : '';

  const socialItems = [
    prop.socialLinks.instagramUrl
      ? `<a href="${escapeSeoHtml(prop.socialLinks.instagramUrl)}" rel="noopener noreferrer">Instagram</a>`
      : '',
    prop.socialLinks.facebookUrl
      ? `<a href="${escapeSeoHtml(prop.socialLinks.facebookUrl)}" rel="noopener noreferrer">Facebook</a>`
      : '',
    prop.socialLinks.youtubeUrl
      ? `<a href="${escapeSeoHtml(prop.socialLinks.youtubeUrl)}" rel="noopener noreferrer">YouTube</a>`
      : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return `<main data-pgmantra-ssr="true" style="max-width:960px;margin:0 auto;padding:24px;font-family:system-ui,sans-serif">
  <nav aria-label="Breadcrumb"><a href="/">PGMantra</a> / <a href="/hostels">Hostels</a> / ${escapeSeoHtml(prop.city)}</nav>
  <h1>${escapeSeoHtml(prop.name)} — ${escapeSeoHtml(genderLabel)} in ${escapeSeoHtml(prop.locality)}, ${escapeSeoHtml(prop.city)}</h1>
  <p><strong>Availability:</strong> ${escapeSeoHtml(bedsLabel)} · <strong>Monthly Tariff:</strong> ${escapeSeoHtml(rentLabel)}</p>
  ${ratingBlock}
  <p><strong>Address:</strong> ${escapeSeoHtml(prop.address)}, ${escapeSeoHtml(prop.locality)}, ${escapeSeoHtml(prop.city)}</p>
  ${prop.description ? `<p>${escapeSeoHtml(prop.description)}</p>` : ''}
  ${prop.contactPhone ? `<p><strong>Direct Contact &amp; WhatsApp:</strong> +91 ${escapeSeoHtml(prop.contactPhone)}</p>` : ''}
  ${socialItems ? `<p><strong>Social Pages:</strong> ${socialItems}</p>` : ''}
  ${prop.nearbyLandmarks.length > 0 ? `<section><h2>Nearby Colleges &amp; Landmarks</h2><p>${escapeSeoHtml(prop.nearbyLandmarks.join(', '))}</p></section>` : ''}
  ${prop.amenities.length > 0 ? `<section><h2>Included Amenities</h2><ul>${prop.amenities.map((a) => `<li>${escapeSeoHtml(a)}</li>`).join('')}</ul></section>` : ''}
  ${roomRows ? `<section><h2>Room Sharing &amp; Rent Options</h2>${roomRows}</section>` : ''}
  ${prop.rules.length > 0 ? `<section><h2>House Rules</h2><ul>${prop.rules.map((r) => `<li>${escapeSeoHtml(r)}</li>`).join('')}</ul></section>` : ''}
  ${
    prop.reviews.length > 0
      ? `<section><h2>Student Reviews</h2><ul>${prop.reviews
          .map(
            (rev) =>
              `<li><strong>${escapeSeoHtml(rev.reviewerName)}</strong> (${rev.rating}/5): ${escapeSeoHtml(rev.comment)}</li>`
          )
          .join('')}</ul></section>`
      : ''
  }
  <section><h2>Frequently Asked Questions</h2>${faqs
    .map((f) => `<article><h3>${escapeSeoHtml(f.q)}</h3><p>${escapeSeoHtml(f.a)}</p></article>`)
    .join('')}</section>
</main>`;
}

function buildDirectorySsrHtml(params: {
  heading: string;
  description: string;
  hostels: readonly LiveSeoHostelRecord[];
  faqs: readonly FaqEntry[];
}): string {
  const cards = params.hostels
    .map((h) => {
      const bedsText = h.isOwnerConfigured
        ? formatPublicBedAvailability({
            vacantBeds: h.vacantBeds,
            totalBeds: h.totalBeds,
            vacantBedsIsTenPlus: h.vacantBedsIsTenPlus,
            isSoftwarePowered: h.isSoftwarePowered,
            style: 'card',
          })
        : 'Directory Location Listed';
      const rentText =
        h.isOwnerConfigured && typeof h.minRent === 'number' && h.minRent > 0
          ? `Starting ₹${h.minRent.toLocaleString('en-IN')}/month`
          : h.isOwnerConfigured
            ? 'Call for monthly tariff'
            : 'Photos & rent pending owner setup';
      const ratingText =
        h.reviewCount > 0 && h.averageRating
          ? `Rating ${h.averageRating.toFixed(1)}/5 (${h.reviewCount} reviews)`
          : h.isOwnerConfigured
            ? 'Verified Listing'
            : 'Reference Entry';
      return `<article>
  <h2><a href="/pg/${encodeURIComponent(h.slug)}">${escapeSeoHtml(h.name)}</a></h2>
  <p>${escapeSeoHtml(formatGenderTitle(h.genderType))} in ${escapeSeoHtml(h.locality)}, ${escapeSeoHtml(h.city)} · ${escapeSeoHtml(bedsText)} · ${escapeSeoHtml(rentText)} · ${escapeSeoHtml(ratingText)}</p>
  ${h.nearbyLandmarks.length > 0 ? `<p>Near: ${escapeSeoHtml(h.nearbyLandmarks.join(', '))}</p>` : ''}
</article>`;
    })
    .join('\n');

  const hubLinks = SEO_LOCATIONS.slice(0, 12)
    .map(
      (loc) =>
        `<a href="/hostels/${escapeSeoHtml(loc.slug)}">${escapeSeoHtml(loc.city)} Hostels</a>`
    )
    .join(' · ');

  return `<main data-pgmantra-ssr="true" style="max-width:1040px;margin:0 auto;padding:24px;font-family:system-ui,sans-serif">
  <nav aria-label="Breadcrumb"><a href="/">PGMantra</a> / Hostels Directory</nav>
  <h1>${escapeSeoHtml(params.heading)}</h1>
  <p>${escapeSeoHtml(params.description)}</p>
  <section aria-label="Verified Hostels List">${cards || '<p>Browse hostels across AP, Telangana & India on PGMantra.</p>'}</section>
  <section><h2>Popular City &amp; College Hostel Hubs</h2><p>${hubLinks}</p></section>
  <section><h2>Frequently Asked Questions</h2>${params.faqs
    .map((f) => `<article><h3>${escapeSeoHtml(f.q)}</h3><p>${escapeSeoHtml(f.a)}</p></article>`)
    .join('')}</section>
</main>`;
}

export async function resolveDynamicPublicRouteSeo(
  requestPath: string,
  baseUrl: string
): Promise<InjectPublicRouteMetadataOptions | null> {
  const normalized = normalizePublicPath(requestPath);
  const cleanBase = baseUrl.replace(/\/+$/, '') || 'https://pgmantra.in';

  // 1. Directory & campus/city landing pages: /hostels and /hostels/:locationSlug
  if (normalized === '/hostels' || normalized.startsWith('/hostels/')) {
    const slug = normalized.startsWith('/hostels/')
      ? normalized.slice('/hostels/'.length).split('/')[0]?.trim().toLowerCase()
      : '';
    const loc = slug ? findSeoLocationBySlug(slug) : null;
    const allHostels = await queryAllLivePublicHostelsForSeo();
    const { matched: matchedHostels, matchedHubLabel } = filterHostelsForHub(
      allHostels,
      slug || undefined
    );

    const label = loc
      ? loc.city
      : matchedHubLabel
        ? matchedHubLabel
        : slug
          ? formatTitleCaseHubSlug(slug)
          : 'Andhra Pradesh, Telangana & India';
    const canonicalPath = slug ? `/hostels/${slug}` : '/hostels';
    const title = loc
      ? loc.metaTitle
      : slug
        ? `Hostels & PGs in ${label} | Ratings, Free Beds & Monthly Rent — PGMantra`
        : 'Verified Hostels & PGs Directory across India | Ratings & Free Beds — PGMantra';
    const topRatedCount = matchedHostels.filter((h) => h.averageRating).length;
    const description = loc
      ? `${loc.metaDescription} ${matchedHostels.length > 0 ? `(${matchedHostels.length} verified hostels listed with live free beds & ratings.)` : ''}`.trim()
      : slug
        ? `Compare ${matchedHostels.length || 'verified'} Boys, Girls & Co-Ed hostels in ${label} with live vacant beds, monthly tariffs${topRatedCount > 0 ? ', and student ratings' : ''} on PGMantra.`
        : 'Find verified Boys, Girls & Co-Ed hostels with live free beds, ratings & tariffs across Vignan Vadlamudi, Guntur, Vijayawada, Hyderabad & India.';

    const faqs: FaqEntry[] = [
      {
        q: slug
          ? `Which hostels in ${label} currently have free beds available?`
          : 'How do I check live vacant beds and ratings for hostels on PGMantra?',
        a:
          matchedHostels.length > 0
            ? `${matchedHostels
                .slice(0, 5)
                .map((h) => {
                  const beds = formatPublicBedAvailability({
                    vacantBeds: h.vacantBeds,
                    totalBeds: h.totalBeds,
                    vacantBedsIsTenPlus: h.vacantBedsIsTenPlus,
                    isSoftwarePowered: h.isSoftwarePowered,
                    style: 'card',
                  });
                  return `${h.name} (${beds}${h.minRent ? `, from ₹${h.minRent}/mo` : ''})`;
                })
                .join('; ')}.`
            : `Visit PGMantra Hostels Directory to check verified Boys & Girls hostels near ${label} with direct WhatsApp and phone contact.`,
      },
      {
        q: `What is the typical monthly PG rent in ${label}?`,
        a: loc
          ? `Hostels in ${label} typically range from ${loc.typicalMonthlyRentRange} depending on AC/Non-AC sharing and food/mess inclusions.`
          : 'Monthly hostel tariffs vary by sharing type (1, 2, 3, or 4 sharing) and AC availability; check exact live tariffs on each PGMantra hostel page.',
      },
    ];

    const listName = slug ? `Verified Hostels & PGs in ${label}` : 'Verified Hostels & PGs Directory';
    const canonicalUrl = `${cleanBase}${canonicalPath}`;

    return {
      overrideMeta: {
        canonicalPath,
        title,
        description,
        ogType: 'website',
        lang: 'en',
        ogImageUrl: matchedHostels[0]?.photos[0],
      },
      jsonLd: [
        buildOrganizationJsonLd(cleanBase),
        buildCollectionPageJsonLd({
          name: title,
          description,
          url: canonicalUrl,
          items: matchedHostels.slice(0, 30).map((h) => ({
            name: h.name,
            url: `${cleanBase}/pg/${encodeURIComponent(h.slug)}`,
          })),
        }),
        buildHostelDirectoryItemListJsonLd({
          baseUrl: cleanBase,
          name: listName,
          url: canonicalUrl,
          hostels: matchedHostels,
        }),
        buildBreadcrumbJsonLd([
          { name: 'Home', url: `${cleanBase}/` },
          { name: 'Hostels', url: `${cleanBase}/hostels` },
          ...(slug ? [{ name: `${label} Hostels`, url: canonicalUrl }] : []),
        ]),
        buildFaqPageJsonLd(faqs),
      ],
      ssrBodyHtml: buildDirectorySsrHtml({
        heading: listName,
        description,
        hostels: matchedHostels,
        faqs,
      }),
    };
  }

  // 2. Individual Hostel Overview Page: /pg/:slug
  if (!normalized.startsWith('/pg/')) return null;
  const slug = normalized.slice('/pg/'.length).split('/')[0]?.trim();
  if (!slug) return null;

  const allHostels = await queryAllLivePublicHostelsForSeo();
  const prop = allHostels.find((h) => h.slug === slug);
  if (!prop) return null;

  const canonicalPath = `/pg/${encodeURIComponent(prop.slug)}`;
  const locationLabel = [prop.locality, prop.city].filter(Boolean).join(', ');
  const genderLabel = formatGenderTitle(prop.genderType);
  const bedsLabel = formatPublicBedAvailability({
    vacantBeds: prop.vacantBeds,
    totalBeds: prop.totalBeds,
    vacantBedsIsTenPlus: prop.vacantBedsIsTenPlus,
    isSoftwarePowered: prop.isSoftwarePowered,
    style: 'card',
  });
  const rentSummary =
    typeof prop.minRent === 'number' && prop.minRent > 0
      ? ` Starting ₹${prop.minRent.toLocaleString('en-IN')}/month.`
      : '';
  const ratingTitleTag =
    prop.reviewCount > 0 && prop.averageRating ? ` (${prop.averageRating.toFixed(1)}★)` : '';

  const title = `${prop.name} — ${genderLabel} in ${locationLabel}${ratingTitleTag} | ${bedsLabel} | PGMantra`;
  const description =
    (prop.description?.trim() ? `${prop.description.trim()} ` : '') +
    `Verified ${genderLabel} in ${locationLabel}.${rentSummary} ${bedsLabel} available now.${
      prop.nearbyLandmarks.length > 0 ? ` Near ${prop.nearbyLandmarks.slice(0, 3).join(', ')}.` : ''
    } View amenities, photos, and genuine stay reviews on PGMantra.`;

  const faqs: FaqEntry[] = [
    {
      q: `How many vacant beds are free at ${prop.name}?`,
      a: `${prop.name} currently shows ${bedsLabel} in ${locationLabel}.`,
    },
    {
      q: `What is the monthly rent at ${prop.name}?`,
      a:
        typeof prop.minRent === 'number' && prop.minRent > 0
          ? `Monthly rent starts from ₹${prop.minRent.toLocaleString('en-IN')}/month${
              prop.maxRent && prop.maxRent > prop.minRent
                ? ` up to ₹${prop.maxRent.toLocaleString('en-IN')}/month`
                : ''
            }.`
          : `Contact ${prop.name} on PGMantra directly via WhatsApp or phone for current room-sharing tariffs.`,
    },
    {
      q: `Where is ${prop.name} located and how do I contact the hostel?`,
      a: `${prop.name} is located at ${prop.address}, ${locationLabel}${
        prop.nearbyLandmarks.length > 0 ? ` (near ${prop.nearbyLandmarks.join(', ')})` : ''
      }.${prop.contactPhone ? ` Call or WhatsApp +91 ${prop.contactPhone}.` : ''}`,
    },
  ];

  return {
    overrideMeta: {
      canonicalPath,
      title,
      description,
      ogType: 'website',
      lang: 'en',
      ogImageUrl: prop.photos[0],
      robotsMeta: prop.isOwnerConfigured
        ? undefined
        : 'noindex, follow',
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
        minRent: prop.minRent,
        maxRent: prop.maxRent,
        vacantBeds: prop.vacantBeds,
        totalBeds: prop.totalBeds,
        vacantBedsIsTenPlus: prop.vacantBedsIsTenPlus,
        contactPhone: prop.contactPhone,
        socialLinks: prop.socialLinks,
        nearbyLandmarks: prop.nearbyLandmarks,
        latitude: prop.latitude,
        longitude: prop.longitude,
        amenities: prop.amenities,
        photos: prop.photos,
        bestFeatures: prop.bestFeatures,
        reviewCount: prop.reviewCount,
        averageRating: prop.averageRating,
        reviews: prop.reviews,
      }),
      buildBreadcrumbJsonLd([
        { name: 'Home', url: `${cleanBase}/` },
        { name: 'Hostels', url: `${cleanBase}/hostels` },
        { name: prop.city, url: `${cleanBase}/hostels/${toLocationHubSlug(prop.city)}` },
        { name: prop.name, url: `${cleanBase}${canonicalPath}` },
      ]),
      buildFaqPageJsonLd(faqs),
    ],
    ssrBodyHtml: buildPropertySsrHtml(prop, faqs),
  };
}
