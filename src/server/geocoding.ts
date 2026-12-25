import { eq } from 'drizzle-orm';
import { isLocalAuthTestMode } from '../lib/authTestMode.ts';
import {
  decodeOpenLocationCode,
  extractCoordinatesFromMapUrl,
  extractPlusCode,
  lookupCityOrAreaCenter,
  resolvePropertyCoordinates,
} from '../lib/geoRanking.ts';

export interface GeocodedPlaceResult {
  latitude: number;
  longitude: number;
  displayName: string;
  source: 'DIRECT_COORDS' | 'PLUS_CODE' | 'GAZETTEER' | 'OSM_NOMINATIM' | 'PHOTON';
}

interface CacheEntry {
  expiresAt: number;
  value: GeocodedPlaceResult | null;
}

const CACHE_HIT_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MISS_TTL_MS = 10 * 60 * 1000;
const GEOCODE_TIMEOUT_MS = 2500;
const geocodeCache = new Map<string, CacheEntry>();
const pendingPropertyBackfills = new Set<number>();

function isExternalGeocodeDisabled(): boolean {
  return isLocalAuthTestMode() || process.env.NODE_ENV === 'test';
}

function isInsideIndiaBounds(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= 6 && lat <= 38 && lng >= 67 && lng <= 98;
}

function cleanQuerySegment(value?: string | null): string {
  return (value || '')
    .replace(/\bopp(?:\s+to)?\b/gi, ' ')
    .replace(/\bnear\b/gi, ' ')
    .replace(/[^\p{L}\p{N}\s,.-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isAllowedGoogleMapsShortUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host === 'maps.app.goo.gl') return parsed;
    if (host === 'goo.gl' && parsed.pathname.toLowerCase().startsWith('/maps')) return parsed;
    return null;
  } catch {
    return null;
  }
}

function isAllowedGoogleMapsTargetHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === 'maps.app.goo.gl' ||
    h === 'goo.gl' ||
    h === 'maps.google.com' ||
    h === 'www.google.com' ||
    h === 'google.com' ||
    h === 'maps.google.co.in' ||
    h === 'www.google.co.in'
  );
}

async function resolveGoogleMapsShortLink(rawUrl: string): Promise<string | null> {
  const initial = isAllowedGoogleMapsShortUrl(rawUrl);
  if (!initial || isExternalGeocodeDisabled()) return null;

  let currentUrl = initial.toString();
  for (let hop = 0; hop < 3; hop += 1) {
    try {
      const res = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'User-Agent': 'PGMantra-Geo/1.0 (+https://pgmantra.in)' },
        signal: AbortSignal.timeout(GEOCODE_TIMEOUT_MS),
      });
      const location = res.headers.get('location');
      if (!location) return currentUrl;
      const nextParsed = new URL(location, currentUrl);
      if (!isAllowedGoogleMapsTargetHost(nextParsed.hostname)) {
        return null;
      }
      currentUrl = nextParsed.toString();
      if (extractCoordinatesFromMapUrl(currentUrl)) {
        return currentUrl;
      }
    } catch {
      return null;
    }
  }
  return currentUrl;
}

export async function geocodeIndianPlace(input: {
  query?: string | null;
  address?: string | null;
  locality?: string | null;
  landmarks?: readonly string[] | null;
  city?: string | null;
}): Promise<GeocodedPlaceResult | null> {
  const rawQuery = (input.query || '').trim();
  const rawAddress = (input.address || '').trim();

  // 0A. Expand allowlisted Google Maps short share links (maps.app.goo.gl / goo.gl/maps) first
  for (const rawCandidate of [rawQuery, rawAddress]) {
    if (!rawCandidate) continue;
    const urlMatch = rawCandidate.match(/https?:\/\/\S+/i);
    if (urlMatch && isAllowedGoogleMapsShortUrl(urlMatch[0])) {
      const expanded = await resolveGoogleMapsShortLink(urlMatch[0]);
      if (expanded) {
        const expandedCoords = extractCoordinatesFromMapUrl(expanded, input);
        if (expandedCoords && isInsideIndiaBounds(expandedCoords.latitude, expandedCoords.longitude)) {
          const hasPlus = Boolean(extractPlusCode(expanded));
          return {
            latitude: expandedCoords.latitude,
            longitude: expandedCoords.longitude,
            displayName: rawCandidate,
            source: hasPlus ? 'PLUS_CODE' : 'DIRECT_COORDS',
          };
        }
      }
    }
  }

  // 0B. Direct @lat,lng / lat,lng / Full or Gazetteer-recoverable Plus Code (e.g. 6HP2+55M, Vadlamudi)
  for (const rawCandidate of [rawQuery, rawAddress]) {
    if (!rawCandidate) continue;
    const plusMeta = extractPlusCode(rawCandidate);
    const direct = extractCoordinatesFromMapUrl(rawCandidate, input);
    if (direct && isInsideIndiaBounds(direct.latitude, direct.longitude)) {
      return {
        latitude: direct.latitude,
        longitude: direct.longitude,
        displayName: plusMeta ? `${plusMeta.code} (${plusMeta.remainderText || input.locality || input.city || 'Exact Block'})` : rawCandidate,
        source: plusMeta ? 'PLUS_CODE' : 'DIRECT_COORDS',
      };
    }

    // 0C. Short Plus Code whose locality is not in offline Gazetteer: look up reference area via Nominatim/Photon
    if (plusMeta && !plusMeta.isFull && !isExternalGeocodeDisabled()) {
      const refQuery =
        cleanQuerySegment(plusMeta.remainderText) ||
        [cleanQuerySegment(input.locality), cleanQuerySegment(input.city)].filter(Boolean).join(', ');
      if (refQuery.length >= 3) {
        const refGeo = await fetchIndiaCoordinatesFromProviders(`${refQuery}, India`);
        if (refGeo) {
          const decoded = decodeOpenLocationCode(plusMeta.code, {
            latitude: refGeo.latitude,
            longitude: refGeo.longitude,
          });
          if (decoded && isInsideIndiaBounds(decoded.latitude, decoded.longitude)) {
            return {
              latitude: decoded.latitude,
              longitude: decoded.longitude,
              displayName: `${plusMeta.code} (${plusMeta.remainderText || refGeo.displayName})`,
              source: 'PLUS_CODE',
            };
          }
        }
      }
    }
  }

  // 1. Build clean search candidates for specific street/block addresses (Nominatim / Photon) BEFORE broad area fallback
  const localityClean = cleanQuerySegment(input.locality);
  const addressClean = cleanQuerySegment(input.address);
  const landmarkClean = cleanQuerySegment(input.landmarks?.[0]);
  const cityClean = cleanQuerySegment(input.city);
  const hasSpecificStreetAddress =
    Boolean(addressClean) &&
    addressClean.toLowerCase() !== localityClean.toLowerCase() &&
    addressClean.toLowerCase() !== `${localityClean}, ${cityClean}`.toLowerCase();

  if (hasSpecificStreetAddress && !isExternalGeocodeDisabled()) {
    const streetCandidate = [addressClean, localityClean, cityClean].filter(Boolean).join(', ');
    const cacheKey = `street:${streetCandidate.toLowerCase()}`;
    const cached = geocodeCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      if (cached.value) return cached.value;
    } else {
      const streetResult = await fetchIndiaCoordinatesFromProviders(streetCandidate);
      geocodeCache.set(cacheKey, {
        value: streetResult,
        expiresAt: Date.now() + (streetResult ? CACHE_HIT_TTL_MS : CACHE_MISS_TTL_MS),
      });
      if (streetResult) return streetResult;
    }
  }

  // 2. Check fast offline South India / Pan-India Gazetteer (matches sublocations/towns)
  if (input.locality || input.address || input.landmarks?.length || input.city) {
    const resolved = resolvePropertyCoordinates({
      address: input.address,
      locality: input.locality,
      nearbyLandmarks: input.landmarks,
      city: input.city,
    });
    if (
      resolved.latitude !== null &&
      resolved.longitude !== null &&
      resolved.coordinateSource === 'SUBLOCATION_MATCH'
    ) {
      const label = [input.locality, input.city].filter(Boolean).join(', ') || 'Matched area';
      return {
        latitude: resolved.latitude,
        longitude: resolved.longitude,
        displayName: label,
        source: 'GAZETTEER',
      };
    }
  }

  if (rawQuery) {
    const areaCenter = lookupCityOrAreaCenter(rawQuery);
    if (areaCenter) {
      return {
        latitude: areaCenter.latitude,
        longitude: areaCenter.longitude,
        displayName: rawQuery,
        source: 'GAZETTEER',
      };
    }
  }

  const candidates = Array.from(
    new Set(
      [
        rawQuery ? `${cleanQuerySegment(rawQuery)}, India` : '',
        [localityClean, cityClean].filter(Boolean).join(', '),
        [addressClean, cityClean].filter(Boolean).join(', '),
        [landmarkClean, cityClean].filter(Boolean).join(', '),
      ]
        .map((c) => c.trim())
        .filter((c) => c.length >= 3)
    )
  );

  if (candidates.length === 0) return null;

  if (!isExternalGeocodeDisabled()) {
    for (const candidate of candidates) {
      const cacheKey = candidate.toLowerCase();
      const cached = geocodeCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        if (cached.value) return cached.value;
        continue;
      }

      const result = await fetchIndiaCoordinatesFromProviders(candidate);
      geocodeCache.set(cacheKey, {
        value: result,
        expiresAt: Date.now() + (result ? CACHE_HIT_TTL_MS : CACHE_MISS_TTL_MS),
      });
      if (result) return result;
    }
  }

  // 3. Final offline fallback to city center if available
  if (input.city) {
    const cityFallback = resolvePropertyCoordinates({ city: input.city });
    if (cityFallback.latitude !== null && cityFallback.longitude !== null) {
      return {
        latitude: cityFallback.latitude,
        longitude: cityFallback.longitude,
        displayName: input.city,
        source: 'GAZETTEER',
      };
    }
  }

  return null;
}

async function fetchIndiaCoordinatesFromProviders(
  query: string
): Promise<GeocodedPlaceResult | null> {
  // Provider A: OpenStreetMap Nominatim (India countrycodes=in)
  try {
    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('countrycodes', 'in');
    url.searchParams.set('limit', '3');
    url.searchParams.set('q', query);

    const res = await fetch(url.toString(), {
      headers: {
        'User-Agent': 'PGMantra-Geo/1.0 (+https://pgmantra.in)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(GEOCODE_TIMEOUT_MS),
    });

    if (res.ok) {
      const rows = (await res.json()) as Array<{
        lat?: string;
        lon?: string;
        display_name?: string;
      }>;
      const first = Array.isArray(rows) ? rows[0] : undefined;
      const lat = first?.lat ? Number(first.lat) : NaN;
      const lng = first?.lon ? Number(first.lon) : NaN;
      if (isInsideIndiaBounds(lat, lng)) {
        return {
          latitude: Math.round(lat * 100000) / 100000,
          longitude: Math.round(lng * 100000) / 100000,
          displayName: first?.display_name || query,
          source: 'OSM_NOMINATIM',
        };
      }
    }
  } catch {
    // Fall through to Photon
  }

  // Provider B: Komoot Photon (OpenStreetMap fast geocoder with India bbox)
  try {
    const url = new URL('https://photon.komoot.io/api/');
    url.searchParams.set('q', query);
    url.searchParams.set('limit', '3');
    url.searchParams.set('bbox', '68.0,6.5,97.5,37.5');

    const res = await fetch(url.toString(), {
      headers: {
        'User-Agent': 'PGMantra-Geo/1.0 (+https://pgmantra.in)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(GEOCODE_TIMEOUT_MS),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        features?: Array<{
          geometry?: { coordinates?: [number, number] };
          properties?: { name?: string; city?: string; state?: string };
        }>;
      };
      const feat = data.features?.[0];
      const coords = feat?.geometry?.coordinates;
      const lng = Array.isArray(coords) ? Number(coords[0]) : NaN;
      const lat = Array.isArray(coords) ? Number(coords[1]) : NaN;
      if (isInsideIndiaBounds(lat, lng)) {
        const label = [feat?.properties?.name, feat?.properties?.city, feat?.properties?.state]
          .filter(Boolean)
          .join(', ');
        return {
          latitude: Math.round(lat * 100000) / 100000,
          longitude: Math.round(lng * 100000) / 100000,
          displayName: label || query,
          source: 'PHOTON',
        };
      }
    }
  } catch {
    // Ignore external geocoder network failures
  }

  return null;
}

/**
 * Resolves exact sub-location coordinates for an existing property with null coordinates
 * and persists them safely in PostgreSQL so future Near-Me queries match immediately.
 */
export function schedulePropertyCoordinateBackfill(property: {
  id: number;
  address: string;
  locality: string;
  city: string;
  nearbyLandmarks?: string[] | null;
}): void {
  if (isExternalGeocodeDisabled() || pendingPropertyBackfills.has(property.id)) return;
  pendingPropertyBackfills.add(property.id);

  void (async () => {
    try {
      const geocoded = await geocodeIndianPlace({
        address: property.address,
        locality: property.locality,
        landmarks: property.nearbyLandmarks,
        city: property.city,
      });
      if (!geocoded) return;
      const { db, schema } = await import('../db/index.ts');
      await db
        .update(schema.properties)
        .set({
          latitude: geocoded.latitude,
          longitude: geocoded.longitude,
        })
        .where(eq(schema.properties.id, property.id));
    } catch {
      // Non-fatal background enrichment
    }
  })();
}
