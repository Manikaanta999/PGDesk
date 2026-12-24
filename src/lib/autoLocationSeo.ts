import { haversineDistanceKm } from './geoRanking.ts';

export type AutoLocationHubKind = 'city' | 'locality' | 'landmark';

export interface AutoExtractedLocationHub {
  slug: string;
  label: string;
  city: string;
  kind: AutoLocationHubKind;
  hostelCount: number;
  vacantBedsTotal: number;
  anyTenPlus: boolean;
  minRent: number | null;
  maxRent: number | null;
  averageRating: number | null;
  reviewCount: number;
}

export interface SearchableHostelRecord {
  id: number;
  slug: string;
  name: string;
  address: string;
  locality: string;
  city: string;
  genderType: string;
  description?: string;
  nearbyLandmarks?: readonly string[];
  latitude: number | null;
  longitude: number | null;
  minRent?: number | null;
  maxRent?: number | null;
  vacantBeds?: number;
  vacantBedsIsTenPlus?: boolean;
  avgRating?: number | null;
  averageRating?: number | null;
  reviewCount?: number;
}

const LOCATION_STOPWORDS = new Set([
  'hostel',
  'hostels',
  'pg',
  'pgs',
  'paying',
  'guest',
  'accommodation',
  'room',
  'rooms',
  'stay',
  'stays',
  'living',
  'coliving',
  'in',
  'near',
  'nearby',
  'beside',
  'opp',
  'opposite',
  'behind',
  'around',
  'at',
  'the',
  'for',
  'and',
  'with',
  'to',
  'of',
  'by',
  'boys',
  'girls',
  'ladies',
  'gents',
  'mens',
  'womens',
  'coed',
  'co',
  'ed',
  'student',
  'students',
  'best',
  'top',
  'cheap',
  'budget',
  'verified',
  'free',
  'beds',
]);

export function toLocationHubSlug(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function cleanLandmarkLabel(rawLandmark: string): string {
  return rawLandmark
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:k?m|mtrs?|meters?|mins?|minutes?)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractLocationSearchTokens(rawInput: string): {
  cleanPhrase: string;
  tokens: string[];
  inferredGender: 'BOYS' | 'GIRLS' | 'COED' | null;
} {
  const lowered = rawInput
    .toLowerCase()
    .replace(/[-_/.,|]+/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!lowered) {
    return { cleanPhrase: '', tokens: [], inferredGender: null };
  }

  const rawWords = lowered.split(' ').filter(Boolean);
  let inferredGender: 'BOYS' | 'GIRLS' | 'COED' | null = null;
  if (rawWords.some((w) => w === 'boys' || w === 'gents' || w === 'mens')) {
    inferredGender = 'BOYS';
  } else if (rawWords.some((w) => w === 'girls' || w === 'ladies' || w === 'womens')) {
    inferredGender = 'GIRLS';
  } else if (rawWords.some((w) => w === 'coed' || w === 'coliving')) {
    inferredGender = 'COED';
  }

  const filtered = rawWords.filter(
    (w) => w.length >= 2 && !LOCATION_STOPWORDS.has(w)
  );
  const tokens = filtered.length > 0 ? filtered : rawWords.filter((w) => w.length >= 2);
  return {
    cleanPhrase: tokens.join(' '),
    tokens: Array.from(new Set(tokens)),
    inferredGender,
  };
}

function damerauLevenshteinBounded(a: string, b: string, maxDist: number): number {
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp: number[][] = Array.from({ length: rows }, () => new Array(cols).fill(0));
  for (let i = 0; i < rows; i++) dp[i][0] = i;
  for (let j = 0; j < cols; j++) dp[0][j] = j;

  for (let i = 1; i < rows; i++) {
    let rowMin = maxDist + 1;
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return dp[a.length][b.length];
}

function scoreTokenAgainstWords(token: string, words: readonly string[]): number {
  let best = 0;
  for (const w of words) {
    if (!w) continue;
    if (w === token) return 30;
    if (token.length >= 3 && (w.startsWith(token) || token.startsWith(w))) {
      best = Math.max(best, 22);
      continue;
    }
    if (token.length >= 4 && w.includes(token)) {
      best = Math.max(best, 18);
      continue;
    }
    if (token.length >= 5) {
      const maxEdits = token.length >= 7 ? 2 : 1;
      const dist = damerauLevenshteinBounded(token, w, maxEdits);
      if (dist <= maxEdits) {
        best = Math.max(best, dist === 1 ? 14 : 10);
      }
    }
  }
  return best;
}

function tokenizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

/**
 * Automatically builds all indexable location hubs (/hostels/<slug>) directly from registered database hostels
 * (city, locality/village, and owner-entered landmarks/colleges) with live bed counts, rents, and ratings.
 */
export function extractLocationHubsFromHostels(
  hostels: readonly SearchableHostelRecord[]
): AutoExtractedLocationHub[] {
  const buckets = new Map<
    string,
    {
      slug: string;
      label: string;
      city: string;
      kind: AutoLocationHubKind;
      hostelIds: Set<number>;
      vacantBedsTotal: number;
      anyTenPlus: boolean;
      minRent: number | null;
      maxRent: number | null;
      ratingWeightedSum: number;
      reviewCount: number;
    }
  >();

  const upsert = (
    rawLabel: string,
    kind: AutoLocationHubKind,
    h: SearchableHostelRecord
  ) => {
    const label = rawLabel.trim();
    const slug = toLocationHubSlug(label);
    if (!label || slug.length < 3) return;
    let bucket = buckets.get(slug);
    if (!bucket) {
      bucket = {
        slug,
        label,
        city: h.city.trim(),
        kind,
        hostelIds: new Set<number>(),
        vacantBedsTotal: 0,
        anyTenPlus: false,
        minRent: null,
        maxRent: null,
        ratingWeightedSum: 0,
        reviewCount: 0,
      };
      buckets.set(slug, bucket);
    } else if (kind === 'city' && bucket.kind !== 'city') {
      bucket.kind = 'city';
      bucket.label = label;
    } else if (kind === 'locality' && bucket.kind === 'landmark') {
      bucket.kind = 'locality';
      bucket.label = label;
    }

    if (bucket.hostelIds.has(h.id)) return;
    bucket.hostelIds.add(h.id);
    bucket.vacantBedsTotal += Math.max(0, h.vacantBeds ?? 0);
    if (h.vacantBedsIsTenPlus) bucket.anyTenPlus = true;
    if (typeof h.minRent === 'number' && h.minRent > 0) {
      bucket.minRent = bucket.minRent === null ? h.minRent : Math.min(bucket.minRent, h.minRent);
    }
    const maxCandidate = h.maxRent ?? h.minRent ?? null;
    if (typeof maxCandidate === 'number' && maxCandidate > 0) {
      bucket.maxRent = bucket.maxRent === null ? maxCandidate : Math.max(bucket.maxRent, maxCandidate);
    }
    const ratingVal = h.avgRating ?? h.averageRating ?? null;
    const revCnt = h.reviewCount ?? 0;
    if (ratingVal && revCnt > 0) {
      bucket.ratingWeightedSum += ratingVal * revCnt;
      bucket.reviewCount += revCnt;
    }
  };

  for (const h of hostels) {
    if (h.city) upsert(h.city, 'city', h);
    if (h.locality) upsert(h.locality, 'locality', h);
    for (const lm of h.nearbyLandmarks ?? []) {
      const cleaned = cleanLandmarkLabel(lm);
      if (cleaned.length >= 3) {
        upsert(cleaned, 'landmark', h);
      }
    }
  }

  const kindRank: Record<AutoLocationHubKind, number> = {
    city: 3,
    locality: 2,
    landmark: 1,
  };

  return Array.from(buckets.values())
    .map((b) => ({
      slug: b.slug,
      label: b.label,
      city: b.city,
      kind: b.kind,
      hostelCount: b.hostelIds.size,
      vacantBedsTotal: b.vacantBedsTotal,
      anyTenPlus: b.anyTenPlus,
      minRent: b.minRent,
      maxRent: b.maxRent,
      averageRating:
        b.reviewCount > 0
          ? Math.round((b.ratingWeightedSum / b.reviewCount) * 10) / 10
          : null,
      reviewCount: b.reviewCount,
    }))
    .sort((a, b) => {
      if (b.hostelCount !== a.hostelCount) return b.hostelCount - a.hostelCount;
      if (kindRank[b.kind] !== kindRank[a.kind]) return kindRank[b.kind] - kindRank[a.kind];
      return a.label.localeCompare(b.label);
    });
}

export function matchHostelsByDatabaseLocation<T extends SearchableHostelRecord>(
  hostels: readonly T[],
  params: {
    queryOrSlug?: string;
    referenceCoords?: { latitude: number; longitude: number } | null;
    geoExpansionKm?: number;
  }
): {
  results: Array<T & { matchScore: number; computedDistanceKm: number | null }>;
  cleanPhrase: string;
  tokens: string[];
  inferredGender: 'BOYS' | 'GIRLS' | 'COED' | null;
  clusterCenter: { latitude: number; longitude: number } | null;
} {
  const { cleanPhrase, tokens, inferredGender } = extractLocationSearchTokens(
    params.queryOrSlug ?? ''
  );
  const geoRadius = params.geoExpansionKm ?? 8;

  if (tokens.length === 0) {
    const center = params.referenceCoords ?? null;
    return {
      results: hostels.map((h) => ({
        ...h,
        matchScore: 0,
        computedDistanceKm:
          center && h.latitude !== null && h.longitude !== null
            ? haversineDistanceKm(center.latitude, center.longitude, h.latitude, h.longitude)
            : null,
      })),
      cleanPhrase,
      tokens,
      inferredGender,
      clusterCenter: center,
    };
  }

  const scoredLexical = hostels.map((h) => {
    const primaryWords = tokenizeWords(
      `${h.name} ${h.locality} ${(h.nearbyLandmarks ?? []).join(' ')}`
    );
    const secondaryWords = tokenizeWords(`${h.city} ${h.address}`);
    const descriptionWords = tokenizeWords(h.description ?? '');
    const fullHaystack = `${h.name} ${h.locality} ${h.city} ${h.address} ${(h.nearbyLandmarks ?? []).join(' ')}`.toLowerCase();

    let totalScore = 0;
    let matchedTokenCount = 0;
    if (cleanPhrase && fullHaystack.includes(cleanPhrase)) {
      totalScore += 100;
    }

    for (const token of tokens) {
      const pScore = scoreTokenAgainstWords(token, primaryWords) * 2;
      const sScore = scoreTokenAgainstWords(token, secondaryWords) * 1.5;
      const dScore = scoreTokenAgainstWords(token, descriptionWords) * 0.5;
      const tokenBest = Math.max(pScore, sScore, dScore);
      if (tokenBest > 0) {
        matchedTokenCount += 1;
        totalScore += tokenBest;
      }
    }

    // Require strong coverage when multiple location words are typed
    const requiredMatches = tokens.length <= 2 ? 1 : Math.ceil(tokens.length * 0.6);
    const isLexicalMatch = matchedTokenCount >= requiredMatches && totalScore >= 20;

    return {
      hostel: h,
      lexicalScore: isLexicalMatch ? totalScore : 0,
    };
  });

  const directMatches = scoredLexical.filter((x) => x.lexicalScore > 0);

  // Derive geographic center either from explicit geocoded coords OR centroid of DB lexical matches
  let clusterCenter = params.referenceCoords ?? null;
  if (!clusterCenter && directMatches.length > 0) {
    const withCoords = directMatches
      .map((x) => x.hostel)
      .filter((h) => typeof h.latitude === 'number' && typeof h.longitude === 'number');
    if (withCoords.length > 0) {
      const latSum = withCoords.reduce((acc, h) => acc + (h.latitude as number), 0);
      const lngSum = withCoords.reduce((acc, h) => acc + (h.longitude as number), 0);
      clusterCenter = {
        latitude: latSum / withCoords.length,
        longitude: lngSum / withCoords.length,
      };
    }
  }

  const combined = scoredLexical
    .map(({ hostel: h, lexicalScore }) => {
      const distKm =
        clusterCenter && h.latitude !== null && h.longitude !== null
          ? haversineDistanceKm(
              clusterCenter.latitude,
              clusterCenter.longitude,
              h.latitude,
              h.longitude
            )
          : null;
      const withinGeoExpansion = distKm !== null && distKm <= geoRadius;
      if (lexicalScore === 0 && !withinGeoExpansion) return null;
      const geoBonus = distKm !== null && distKm <= geoRadius ? Math.max(0, (geoRadius - distKm) * 4) : 0;
      return {
        ...h,
        matchScore: lexicalScore + geoBonus,
        computedDistanceKm: distKm,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => b.matchScore - a.matchScore);

  return {
    results: combined,
    cleanPhrase,
    tokens,
    inferredGender,
    clusterCenter,
  };
}
