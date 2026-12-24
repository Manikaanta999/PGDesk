import { eq } from 'drizzle-orm';
import { isLocalAuthTestMode } from '../lib/authTestMode.ts';
import {
  extractCoordinatesFromMapUrl,
  lookupCityOrAreaCenter,
  resolvePropertyCoordinates,
} from '../lib/geoRanking.ts';

export interface GeocodedPlaceResult {
  latitude: number;
  longitude: number;
  displayName: string;
  source: 'DIRECT_COORDS' | 'GAZETTEER' | 'OSM_NOMINATIM' | 'PHOTON';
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

export async function geocodeIndianPlace(input: {
  query?: string | null;
  address?: string | null;
  locality?: string | null;
  landmarks?: readonly string[] | null;
  city?: string | null;
}): Promise<GeocodedPlaceResult | null> {
  const rawQuery = (input.query || '').trim();
  if (rawQuery) {
    const direct = extractCoordinatesFromMapUrl(rawQuery);
    if (direct) {
      return {
        latitude: direct.latitude,
        longitude: direct.longitude,
        displayName: rawQuery,
        source: 'DIRECT_COORDS',
      };
    }
  }

  // 1. Check fast offline South India / Pan-India Gazetteer first (matches sublocations before city center)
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

  // 2. Build clean search candidates for OpenStreetMap Nominatim / Photon (covers all Indian villages & mandals)
  const localityClean = cleanQuerySegment(input.locality);
  const addressClean = cleanQuerySegment(input.address);
  const landmarkClean = cleanQuerySegment(input.landmarks?.[0]);
  const cityClean = cleanQuerySegment(input.city);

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
