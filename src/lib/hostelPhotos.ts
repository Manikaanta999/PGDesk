export const HOSTEL_DIRECTORY_FALLBACK_PHOTOS = [
  '/images/hostels/pg-twin-room.jpg',
  '/images/hostels/pg-common-dining.jpg',
  '/images/hostels/pg-single-room.jpg',
] as const;

const LEGACY_ASSET_PHOTO_MAP: Record<string, string> = {
  '/src/assets/images/hero_pg_coliving_1794584162558.jpg': '',
  '/images/hostels/hostel-coliving.jpg': '',
  '/src/assets/images/pg_twin_room_1794584163926.jpg': '/images/hostels/pg-twin-room.jpg',
  '/src/assets/images/pg_common_dining_1794584165816.jpg': '/images/hostels/pg-common-dining.jpg',
  '/src/assets/images/pg_single_room_1794584163204.jpg': '/images/hostels/pg-single-room.jpg',
  '/src/assets/images/hero_hostel_devices_1794744350651.jpg': '/images/hostels/hostel-desk.jpg',
};

/**
 * Resolves a real hostel photograph path from uploaded listing photos.
 * If no real photo exists (or if the legacy lounge image is referenced),
 * returns null so ImageWithFallback displays an honest plain placeholder.
 */
export function resolveHostelPhotoSrc(rawSrc?: string | null, _fallbackIndex = 0): string | null {
  const trimmed = typeof rawSrc === 'string' ? rawSrc.trim() : '';
  if (!trimmed) {
    return null;
  }
  const mapped = LEGACY_ASSET_PHOTO_MAP[trimmed];
  if (mapped !== undefined) {
    return mapped || null;
  }
  return trimmed;
}
