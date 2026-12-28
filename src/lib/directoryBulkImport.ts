import { haversineDistanceKm } from './geoRanking.ts';

export type InferredGenderType = 'BOYS' | 'GIRLS' | 'COED';

export interface ParsedDirectoryImportRow {
  rowNumber: number;
  name: string;
  address: string;
  locality: string;
  city: string;
  genderType: InferredGenderType;
  latitude: number | null;
  longitude: number | null;
  nearbyLandmarks: string[];
  rawCategory: string;
  rawPhone: string;
  dedupeKey: string;
}

export interface RejectedDirectoryImportRow {
  rowNumber: number;
  name: string;
  reason: 'MISSING_NAME' | 'NON_HOSTEL_JUNK' | 'CLOSED_BUSINESS' | 'DUPLICATE_IN_BATCH' | 'DUPLICATE_IN_DB';
  detail: string;
}

export interface DirectoryImportPreviewResult {
  totalParsed: number;
  accepted: ParsedDirectoryImportRow[];
  rejected: RejectedDirectoryImportRow[];
  stats: {
    acceptedCount: number;
    junkFilteredCount: number;
    closedFilteredCount: number;
    duplicateInBatchCount: number;
    duplicateInDbCount: number;
    invalidCount: number;
  };
}

export interface ExistingDirectoryPropertyRef {
  id: number;
  name: string;
  city: string;
  locality: string;
  latitude: number | null;
  longitude: number | null;
}

const POSITIVE_HOSTEL_RE =
  /\b(hostel|hostels|pg|p\.g\.|paying\s*guest|dormitory|dorm|coliving|co-living|co living|mess|residency\s+for\s+(boys|girls|students))\b/i;

const JUNK_NON_HOSTEL_RE =
  /\b(oyo|hotel|hotels|resort|resorts|motel|lodge|lodges|inn|banquet|function\s*hall|marriage\s*hall|convention|hospital|clinic|restaurant|dhaba|cafe|bakery|coaching|academy|real\s*estate|property\s*dealer|broker)\b/i;

const CLOSED_STATUS_RE = /\b(permanently\s*closed|closed\s*permanently|temporarily\s*closed)\b/i;

/**
 * Parses standard RFC-4180 CSV text (supporting quoted fields, commas inside quotes,
 * CRLF/LF newlines) into an array of header-keyed objects.
 */
export function parseCsvRecords(csvText: string): Array<Record<string, string>> {
  const input = String(csvText || '').replace(/^\uFEFF/, '');
  if (!input.trim()) return [];

  const rows: string[][] = [];
  let currentField = '';
  let currentRow: string[] = [];
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i += 1;
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }
  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  const nonEmptyRows = rows.filter((r) => r.some((cell) => cell.trim() !== ''));
  if (nonEmptyRows.length < 2) return [];

  const headers = nonEmptyRows[0].map((h) => h.trim());
  const out: Array<Record<string, string>> = [];
  for (let r = 1; r < nonEmptyRows.length; r += 1) {
    const values = nonEmptyRows[r];
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      const key = headers[c];
      if (!key) continue;
      obj[key] = (values[c] ?? '').trim();
    }
    out.push(obj);
  }
  return out;
}

function getNormalizedField(row: Record<string, unknown>, candidates: readonly string[]): string {
  const lowered = new Map<string, string>();
  for (const [k, v] of Object.entries(row)) {
    const normKey = k.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (v !== null && v !== undefined && String(v).trim() !== '') {
      lowered.set(normKey, String(v).trim());
    }
  }
  for (const c of candidates) {
    const hit = lowered.get(c.toLowerCase().replace(/[^a-z0-9]/g, ''));
    if (hit !== undefined) return hit;
  }
  return '';
}

function parseCoord(raw: string, min: number, max: number): number | null {
  if (!raw) return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < min || num > max || num === 0) return null;
  return Number(num.toFixed(6));
}

function extractCoordsFromMapsUrl(rawUrl: string): { lat: number | null; lng: number | null } {
  if (!rawUrl) return { lat: null, lng: null };
  const atMatch = rawUrl.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  if (atMatch) {
    return {
      lat: parseCoord(atMatch[1], -90, 90),
      lng: parseCoord(atMatch[2], -180, 180),
    };
  }
  const dMatch = rawUrl.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  if (dMatch) {
    return {
      lat: parseCoord(dMatch[1], -90, 90),
      lng: parseCoord(dMatch[2], -180, 180),
    };
  }
  return { lat: null, lng: null };
}

export function inferHostelGenderFromText(
  name: string,
  category = '',
  explicitGender = ''
): InferredGenderType {
  const upper = explicitGender.trim().toUpperCase();
  if (upper === 'BOYS' || upper === 'GIRLS' || upper === 'COED') {
    return upper;
  }
  const combined = `${name} ${category}`.toLowerCase();
  if (/\b(girls|girl|ladies|lady|women|womens|woman|female|working women)\b/i.test(combined)) {
    return 'GIRLS';
  }
  if (/\b(boys|boy|mens|men|gents|gent|male|executive men)\b/i.test(combined)) {
    return 'BOYS';
  }
  return 'COED';
}

export function normalizeIndianPhoneDigits(rawPhone: string): string {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) return digits;
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]\d{9}$/.test(digits.slice(2))) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('0') && /^[6-9]\d{9}$/.test(digits.slice(1))) {
    return digits.slice(1);
  }
  return '';
}

export function normalizeHostelDedupeName(name: string): string {
  return String(name || '')
    .toLowerCase()
    .replace(/\b(boys|girls|ladies|gents|mens|womens|co-ed|coed|hostel|hostels|pg|paying guest|residency|homes|home)\b/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function deriveCityAndLocalityFromAddress(
  rawAddress: string,
  explicitCity: string,
  explicitLocality: string,
  defaultCity: string,
  defaultLocality: string
): { city: string; locality: string } {
  const parts = String(rawAddress || '')
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !/^(india|andhra pradesh|telangana|ap|ts|\d{6})$/i.test(p));

  const city =
    explicitCity ||
    (parts.length >= 2 ? parts[parts.length - 1].replace(/\s*\d{6}$/, '').trim() : '') ||
    defaultCity.trim() ||
    'Guntur';

  const locality =
    explicitLocality ||
    (parts.length >= 3 ? parts[parts.length - 2] : parts.length >= 1 ? parts[0] : '') ||
    defaultLocality.trim() ||
    city;

  return {
    city: city.slice(0, 80),
    locality: locality.slice(0, 80),
  };
}

/**
 * Cleans and filters raw bulk CSV/JSON rows (such as google-maps-scraper-kit exports)
 * into lean, duplicate-free directory entries with ZERO stock images or scraped bloat.
 */
export function buildCleanedDirectoryImportPreview(params: {
  csvText?: string;
  rows?: Array<Record<string, unknown>>;
  existingProperties: readonly ExistingDirectoryPropertyRef[];
  defaultCity?: string;
  defaultLocality?: string;
  defaultLandmark?: string;
  skipJunkFilter?: boolean;
}): DirectoryImportPreviewResult {
  const rawRecords: Array<Record<string, unknown>> =
    Array.isArray(params.rows) && params.rows.length > 0
      ? params.rows
      : parseCsvRecords(params.csvText || '');

  const accepted: ParsedDirectoryImportRow[] = [];
  const rejected: RejectedDirectoryImportRow[] = [];
  let junkFilteredCount = 0;
  let closedFilteredCount = 0;
  let duplicateInBatchCount = 0;
  let duplicateInDbCount = 0;
  let invalidCount = 0;

  const seenBatchKeys = new Set<string>();
  const existingKeys = new Set<string>();
  for (const ex of params.existingProperties) {
    const k = `${normalizeHostelDedupeName(ex.name)}::${ex.city.trim().toLowerCase()}`;
    if (k.length > 4) existingKeys.add(k);
  }

  rawRecords.forEach((row, index) => {
    const rowNumber = index + 1;
    const name = getNormalizedField(row, ['name', 'title', 'businessName', 'hostelName']);
    if (!name || name.length < 2) {
      invalidCount += 1;
      rejected.push({ rowNumber, name: '(empty)', reason: 'MISSING_NAME', detail: 'Missing hostel name' });
      return;
    }

    const rawCategory = getNormalizedField(row, ['category', 'categories', 'type', 'businessCategory']);
    const rawStatus = getNormalizedField(row, ['status', 'businessStatus', 'operationalStatus']);
    if (CLOSED_STATUS_RE.test(rawStatus) || CLOSED_STATUS_RE.test(name)) {
      closedFilteredCount += 1;
      rejected.push({
        rowNumber,
        name,
        reason: 'CLOSED_BUSINESS',
        detail: 'Marked closed in source data',
      });
      return;
    }

    if (
      !params.skipJunkFilter &&
      JUNK_NON_HOSTEL_RE.test(`${name} ${rawCategory}`) &&
      !POSITIVE_HOSTEL_RE.test(`${name} ${rawCategory}`)
    ) {
      junkFilteredCount += 1;
      rejected.push({
        rowNumber,
        name,
        reason: 'NON_HOSTEL_JUNK',
        detail: `Filtered non-hostel category (${rawCategory || 'Hotel/Lodge/Other'})`,
      });
      return;
    }

    const address =
      getNormalizedField(row, ['address', 'fullAddress', 'street', 'formattedAddress']) ||
      [params.defaultLocality, params.defaultCity].filter(Boolean).join(', ');
    const explicitCity = getNormalizedField(row, ['city', 'town', 'district']);
    const explicitLocality = getNormalizedField(row, ['locality', 'neighborhood', 'area', 'sublocality']);
    const { city, locality } = deriveCityAndLocalityFromAddress(
      address,
      explicitCity,
      explicitLocality,
      params.defaultCity || '',
      params.defaultLocality || ''
    );

    const urlCoords = extractCoordsFromMapsUrl(
      getNormalizedField(row, ['url', 'googleMapsUrl', 'mapsUrl', 'link'])
    );
    const latitude =
      parseCoord(getNormalizedField(row, ['latitude', 'lat']), -90, 90) ?? urlCoords.lat;
    const longitude =
      parseCoord(getNormalizedField(row, ['longitude', 'lng', 'lon']), -180, 180) ?? urlCoords.lng;

    const explicitGender = getNormalizedField(row, ['genderType', 'gender']);
    const genderType = inferHostelGenderFromText(name, rawCategory, explicitGender);
    const rawPhone = normalizeIndianPhoneDigits(
      getNormalizedField(row, ['phone', 'phoneNumber', 'mobile', 'contactPhone'])
    );

    const dedupeKey = `${normalizeHostelDedupeName(name)}::${city.toLowerCase()}`;
    if (seenBatchKeys.has(dedupeKey)) {
      duplicateInBatchCount += 1;
      rejected.push({
        rowNumber,
        name,
        reason: 'DUPLICATE_IN_BATCH',
        detail: 'Duplicate hostel within uploaded CSV/JSON batch',
      });
      return;
    }

    const isExactDbKeyDup = existingKeys.has(dedupeKey);
    const isProximityDup =
      latitude !== null &&
      longitude !== null &&
      params.existingProperties.some((ex) => {
        if (ex.latitude === null || ex.longitude === null) return false;
        const dist = haversineDistanceKm(latitude, longitude, ex.latitude, ex.longitude);
        if (dist > 0.05) return false;
        const nA = normalizeHostelDedupeName(name);
        const nB = normalizeHostelDedupeName(ex.name);
        return nA.length > 2 && nB.length > 2 && (nA.includes(nB) || nB.includes(nA));
      });

    if (isExactDbKeyDup || isProximityDup) {
      duplicateInDbCount += 1;
      rejected.push({
        rowNumber,
        name,
        reason: 'DUPLICATE_IN_DB',
        detail: 'Already exists in PGMantra directory',
      });
      return;
    }

    seenBatchKeys.add(dedupeKey);

    const landmarksRaw = getNormalizedField(row, ['nearbyLandmarks', 'landmarks', 'landmark']);
    const nearbyLandmarks = Array.from(
      new Set(
        [
          ...landmarksRaw
            .split(/[,;|]/)
            .map((s) => s.trim())
            .filter(Boolean),
          ...(params.defaultLandmark ? [params.defaultLandmark.trim()] : []),
          ...(locality && locality.toLowerCase() !== city.toLowerCase() ? [locality] : []),
        ].filter(Boolean)
      )
    ).slice(0, 6);

    accepted.push({
      rowNumber,
      name: name.slice(0, 120),
      address: (address || `${locality}, ${city}`).slice(0, 260),
      locality,
      city,
      genderType,
      latitude,
      longitude,
      nearbyLandmarks,
      rawCategory,
      rawPhone,
      dedupeKey,
    });
  });

  return {
    totalParsed: rawRecords.length,
    accepted,
    rejected,
    stats: {
      acceptedCount: accepted.length,
      junkFilteredCount,
      closedFilteredCount,
      duplicateInBatchCount,
      duplicateInDbCount,
      invalidCount,
    },
  };
}
