import type { AccountTier, RoomPricingSummaryItem } from '../db/schema.ts';

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

export interface SoftwareTrustBadges {
  isSoftwarePowered: boolean;
  hasWhatsappAlerts: boolean;
  hasDigitalReceipts: boolean;
  hasStudentPortal: boolean;
}

export const INDIA_AREA_COORDINATES: Record<string, GeoPoint> = {
  vaddeswaram: { latitude: 16.4419, longitude: 80.6226 },
  brodipet: { latitude: 16.3067, longitude: 80.4365 },
  arundelpet: { latitude: 16.3036, longitude: 80.4426 },
  lakshmipuram: { latitude: 16.3105, longitude: 80.4272 },
  vidyanagar: { latitude: 16.3156, longitude: 80.4321 },
  'nagarjuna nagar': { latitude: 16.3773, longitude: 80.5256 },
  'benz circle': { latitude: 16.4997, longitude: 80.6561 },
  patamata: { latitude: 16.4958, longitude: 80.6644 },
  gunadala: { latitude: 16.5203, longitude: 80.6673 },
  poranki: { latitude: 16.4735, longitude: 80.7069 },
  mangalagiri: { latitude: 16.4307, longitude: 80.5681 },
  amaravati: { latitude: 16.5131, longitude: 80.5162 },
  madhurawada: { latitude: 17.8136, longitude: 83.3504 },
  rushikonda: { latitude: 17.7825, longitude: 83.3851 },
  'mvp colony': { latitude: 17.7447, longitude: 83.3364 },
  tirupati: { latitude: 13.6288, longitude: 79.4192 },
  madhapur: { latitude: 17.4483, longitude: 78.3915 },
  kphb: { latitude: 17.4933, longitude: 78.3914 },
  ameerpet: { latitude: 17.4375, longitude: 78.4483 },
  gachibowli: { latitude: 17.4401, longitude: 78.3489 },
  koramangala: { latitude: 12.9352, longitude: 77.6245 },
  btm: { latitude: 12.9166, longitude: 77.6101 },
  indiranagar: { latitude: 12.9784, longitude: 77.6408 },
  whitefield: { latitude: 12.9698, longitude: 77.75 },
  hinjewadi: { latitude: 18.5913, longitude: 73.7389 },
  wakad: { latitude: 18.5987, longitude: 73.7688 },
  omr: { latitude: 12.9165, longitude: 80.227 },
};

export const INDIA_CITY_COORDINATES: Record<string, GeoPoint> = {
  guntur: { latitude: 16.3067, longitude: 80.4365 },
  vijayawada: { latitude: 16.5062, longitude: 80.648 },
  visakhapatnam: { latitude: 17.6868, longitude: 83.2185 },
  vizag: { latitude: 17.6868, longitude: 83.2185 },
  tirupati: { latitude: 13.6288, longitude: 79.4192 },
  hyderabad: { latitude: 17.385, longitude: 78.4867 },
  bengaluru: { latitude: 12.9716, longitude: 77.5946 },
  bangalore: { latitude: 12.9716, longitude: 77.5946 },
  chennai: { latitude: 13.0827, longitude: 80.2707 },
  pune: { latitude: 18.5204, longitude: 73.8567 },
  mumbai: { latitude: 19.076, longitude: 72.8777 },
  delhi: { latitude: 28.6139, longitude: 77.209 },
  'delhi ncr': { latitude: 28.6139, longitude: 77.209 },
  noida: { latitude: 28.5355, longitude: 77.391 },
  gurugram: { latitude: 28.4595, longitude: 77.0266 },
  kakinada: { latitude: 16.9891, longitude: 82.2475 },
  rajahmundry: { latitude: 17.0005, longitude: 81.804 },
  nellore: { latitude: 14.4426, longitude: 79.9865 },
  kurnool: { latitude: 15.8281, longitude: 78.0373 },
  warangal: { latitude: 17.9689, longitude: 79.5941 },
  ongole: { latitude: 15.5057, longitude: 80.0499 },
  eluru: { latitude: 16.7107, longitude: 81.0952 },
  anantapur: { latitude: 14.6819, longitude: 77.6006 },
  nizamabad: { latitude: 18.6725, longitude: 78.0941 },
  karimnagar: { latitude: 18.4386, longitude: 79.1288 },
};

export function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineDistanceKm(
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number
): number {
  const R = 6371;
  const dLat = toRadians(bLat - aLat);
  const dLng = toRadians(bLng - aLng);
  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLng = Math.sin(dLng / 2);
  const h =
    sinHalfLat * sinHalfLat +
    Math.cos(toRadians(aLat)) * Math.cos(toRadians(bLat)) * sinHalfLng * sinHalfLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return Math.round(R * c * 10) / 10;
}

export function resolvePropertyCoordinates(input: {
  latitude?: number | null;
  longitude?: number | null;
  locality?: string | null;
  city?: string | null;
}): { latitude: number | null; longitude: number | null; isExactPin: boolean } {
  if (
    typeof input.latitude === 'number' &&
    Number.isFinite(input.latitude) &&
    typeof input.longitude === 'number' &&
    Number.isFinite(input.longitude)
  ) {
    return {
      latitude: input.latitude,
      longitude: input.longitude,
      isExactPin: true,
    };
  }

  const localityKey = (input.locality || '').trim().toLowerCase();
  if (localityKey) {
    for (const [key, coords] of Object.entries(INDIA_AREA_COORDINATES)) {
      if (localityKey.includes(key) || key.includes(localityKey)) {
        return { ...coords, isExactPin: false };
      }
    }
  }

  const cityKey = (input.city || '').trim().toLowerCase();
  if (cityKey) {
    for (const [key, coords] of Object.entries(INDIA_CITY_COORDINATES)) {
      if (cityKey.includes(key) || key.includes(cityKey)) {
        return { ...coords, isExactPin: false };
      }
    }
  }

  return { latitude: null, longitude: null, isExactPin: false };
}

export function lookupCityOrAreaCenter(query: string): GeoPoint | null {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return null;
  for (const [key, coords] of Object.entries(INDIA_AREA_COORDINATES)) {
    if (normalized.includes(key)) return coords;
  }
  for (const [key, coords] of Object.entries(INDIA_CITY_COORDINATES)) {
    if (normalized.includes(key)) return coords;
  }
  return null;
}

export function computeSoftwareBadges(org?: {
  accountTier?: string | null;
  subscriptionStatus?: string | null;
} | null): SoftwareTrustBadges {
  const tier: AccountTier =
    org?.accountTier === 'LISTING_ONLY' ? 'LISTING_ONLY' : 'LISTING_AND_SOFTWARE';
  const statusActive = ['ACTIVE', 'TRIALING', 'PILOT'].includes(
    (org?.subscriptionStatus || '').toUpperCase()
  );
  const powered = tier === 'LISTING_AND_SOFTWARE' && statusActive;
  return {
    isSoftwarePowered: powered,
    hasWhatsappAlerts: powered,
    hasDigitalReceipts: powered,
    hasStudentPortal: powered,
  };
}

export function mergeRoomPricing(
  inventoryRooms: ReadonlyArray<{
    roomType: string;
    rentPerBed: number;
    isAc: boolean;
    vacantBeds: number;
    totalBeds: number;
  }>,
  manualPricingSummary: ReadonlyArray<RoomPricingSummaryItem> = []
) {
  if (inventoryRooms.length > 0) {
    const rents = inventoryRooms.map((r) => r.rentPerBed).filter((r) => r > 0);
    return {
      minRent: rents.length ? Math.min(...rents) : 0,
      maxRent: rents.length ? Math.max(...rents) : 0,
      totalBeds: inventoryRooms.reduce((acc, r) => acc + r.totalBeds, 0),
      vacantBeds: inventoryRooms.reduce((acc, r) => acc + r.vacantBeds, 0),
      roomSummary: inventoryRooms,
    };
  }

  const normalizedManual = manualPricingSummary
    .filter((item) => Number.isFinite(item.monthlyRent) && item.monthlyRent > 0)
    .map((item) => ({
      roomType: item.sharingType,
      minRent: Math.round(item.monthlyRent),
      vacantBeds: Math.max(0, Math.round(item.vacantBeds ?? 0)),
      totalBeds: Math.max(0, Math.round(item.vacantBeds ?? 0)),
      acAvailable: Boolean(item.acAvailable),
    }));
  const rents = normalizedManual.map((item) => item.minRent);
  return {
    minRent: rents.length ? Math.min(...rents) : 0,
    maxRent: rents.length ? Math.max(...rents) : 0,
    totalBeds: normalizedManual.reduce((acc, r) => acc + r.totalBeds, 0),
    vacantBeds: normalizedManual.reduce((acc, r) => acc + r.vacantBeds, 0),
    roomSummary: normalizedManual,
  };
}

export type DirectorySortMode = 'nearest' | 'rating' | 'price_low' | 'recommended';

export function sortPublicListings<
  T extends {
    distanceKm: number | null;
    avgRating: number | null;
    reviewCount: number;
    minRent: number;
    softwareFeatures: SoftwareTrustBadges;
    vacantBeds: number;
  },
>(items: readonly T[], sortMode: DirectorySortMode): T[] {
  const copy = [...items];
  copy.sort((a, b) => {
    if (sortMode === 'nearest') {
      const distA = a.distanceKm ?? Number.POSITIVE_INFINITY;
      const distB = b.distanceKm ?? Number.POSITIVE_INFINITY;
      if (distA !== distB) return distA - distB;
    } else if (sortMode === 'rating') {
      const rA = a.avgRating ?? 0;
      const rB = b.avgRating ?? 0;
      if (rA !== rB) return rB - rA;
      if (a.reviewCount !== b.reviewCount) return b.reviewCount - a.reviewCount;
    } else if (sortMode === 'price_low') {
      const pA = a.minRent > 0 ? a.minRent : Number.POSITIVE_INFINITY;
      const pB = b.minRent > 0 ? b.minRent : Number.POSITIVE_INFINITY;
      if (pA !== pB) return pA - pB;
    } else {
      // recommended: combine proximity if available + software-verified trust + rating
      if (a.distanceKm !== null && b.distanceKm !== null && Math.abs(a.distanceKm - b.distanceKm) > 1.5) {
        return a.distanceKm - b.distanceKm;
      }
    }

    // Tie-breakers prioritize verified software properties and higher ratings
    if (a.softwareFeatures.isSoftwarePowered !== b.softwareFeatures.isSoftwarePowered) {
      return a.softwareFeatures.isSoftwarePowered ? -1 : 1;
    }
    const avgDiff = (b.avgRating ?? 0) - (a.avgRating ?? 0);
    if (avgDiff !== 0) return avgDiff;
    return b.vacantBeds - a.vacantBeds;
  });
  return copy;
}
