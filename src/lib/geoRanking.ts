import type { AccountTier, RoomPricingSummaryItem } from '../db/schema.ts';

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

export type CoordinateSource = 'EXACT_PIN' | 'SUBLOCATION_MATCH' | 'CITY_FALLBACK' | 'NONE';

export interface SoftwareTrustBadges {
  isSoftwarePowered: boolean;
  hasWhatsappAlerts: boolean;
  hasDigitalReceipts: boolean;
  hasStudentPortal: boolean;
}

/**
 * Comprehensive fast offline gazetteer covering Andhra Pradesh, Telangana,
 * Tamil Nadu, Karnataka, Kerala & major Indian student/PG belts, mandals,
 * towns, universities, and IT/industrial corridors.
 * Any village or colony beyond this list is resolved dynamically via server geocoding.
 */
export const INDIA_AREA_COORDINATES: Record<string, GeoPoint> = {
  // Guntur, Vadlamudi, Tenali, Palnadu & Bapatla belt (AP)
  vadlamudi: { latitude: 16.233, longitude: 80.5498 },
  vignan: { latitude: 16.233, longitude: 80.5498 },
  'vignan university': { latitude: 16.233, longitude: 80.5498 },
  "vignan's foundation": { latitude: 16.233, longitude: 80.5498 },
  vaddeswaram: { latitude: 16.4419, longitude: 80.6226 },
  'kl university': { latitude: 16.4419, longitude: 80.6226 },
  'klef': { latitude: 16.4419, longitude: 80.6226 },
  'srm ap': { latitude: 16.4648, longitude: 80.5067 },
  'vit ap': { latitude: 16.4956, longitude: 80.4987 },
  amaravati: { latitude: 16.5131, longitude: 80.5162 },
  mangalagiri: { latitude: 16.4307, longitude: 80.5681 },
  tadepalli: { latitude: 16.4673, longitude: 80.601 },
  chebrolu: { latitude: 16.2089, longitude: 80.525 },
  namburu: { latitude: 16.3736, longitude: 80.5276 },
  'nagarjuna nagar': { latitude: 16.3773, longitude: 80.5256 },
  pedakakani: { latitude: 16.3408, longitude: 80.491 },
  gorantla: { latitude: 16.3324, longitude: 80.4272 },
  nallapadu: { latitude: 16.2981, longitude: 80.3806 },
  tadikonda: { latitude: 16.4162, longitude: 80.4573 },
  brodipet: { latitude: 16.3067, longitude: 80.4365 },
  arundelpet: { latitude: 16.3036, longitude: 80.4426 },
  lakshmipuram: { latitude: 16.3105, longitude: 80.4272 },
  vidyanagar: { latitude: 16.3156, longitude: 80.4321 },
  pattabhipuram: { latitude: 16.3132, longitude: 80.4192 },
  tenali: { latitude: 16.2428, longitude: 80.64 },
  ponnur: { latitude: 16.0667, longitude: 80.55 },
  bapatla: { latitude: 15.9044, longitude: 80.4675 },
  chirala: { latitude: 15.824, longitude: 80.3522 },
  repalle: { latitude: 16.0185, longitude: 80.8294 },
  narasaraopet: { latitude: 16.2355, longitude: 80.0496 },
  chilakaluripet: { latitude: 16.0892, longitude: 80.1672 },
  sattenapalle: { latitude: 16.3962, longitude: 80.1514 },
  piduguralla: { latitude: 16.4793, longitude: 79.8878 },
  macherla: { latitude: 16.4765, longitude: 79.4394 },

  // Vijayawada, Krishna, NTR & Godavari belt (AP)
  'benz circle': { latitude: 16.4997, longitude: 80.6561 },
  patamata: { latitude: 16.4958, longitude: 80.6644 },
  gunadala: { latitude: 16.5203, longitude: 80.6673 },
  poranki: { latitude: 16.4735, longitude: 80.7069 },
  kanuru: { latitude: 16.4932, longitude: 80.6884 },
  gollapudi: { latitude: 16.5268, longitude: 80.5887 },
  ibrahimpatnam: { latitude: 16.5888, longitude: 80.5205 },
  gannavaram: { latitude: 16.5416, longitude: 80.8051 },
  nunna: { latitude: 16.5666, longitude: 80.6819 },
  mylavaram: { latitude: 16.7511, longitude: 80.6406 },
  nuzvid: { latitude: 16.788, longitude: 80.8464 },
  gudivada: { latitude: 16.4355, longitude: 80.9936 },
  machilipatnam: { latitude: 16.1875, longitude: 81.1389 },
  bhimavaram: { latitude: 16.5449, longitude: 81.5212 },
  tanuku: { latitude: 16.7567, longitude: 81.6789 },
  tadepalligudem: { latitude: 16.8147, longitude: 81.5272 },
  palakollu: { latitude: 16.5174, longitude: 81.7279 },
  narsapur: { latitude: 16.4357, longitude: 81.7016 },
  amalapuram: { latitude: 16.5787, longitude: 82.0061 },
  samalkot: { latitude: 17.0531, longitude: 82.1695 },
  peddapuram: { latitude: 17.0764, longitude: 82.1389 },
  tuni: { latitude: 17.3589, longitude: 82.5469 },
  mandapeta: { latitude: 16.867, longitude: 81.9288 },

  // Visakhapatnam, Uttarandhra, Tirupati, Nellore & Rayalaseema (AP)
  madhurawada: { latitude: 17.8136, longitude: 83.3504 },
  rushikonda: { latitude: 17.7825, longitude: 83.3851 },
  gitam: { latitude: 17.7815, longitude: 83.3772 },
  'mvp colony': { latitude: 17.7447, longitude: 83.3364 },
  gajuwaka: { latitude: 17.6889, longitude: 83.2089 },
  'nad kotha road': { latitude: 17.7453, longitude: 83.2345 },
  pendurthi: { latitude: 17.8287, longitude: 83.2016 },
  tagarapuvalasa: { latitude: 17.9261, longitude: 83.4215 },
  anakapalle: { latitude: 17.6913, longitude: 83.0039 },
  vizianagaram: { latitude: 18.1067, longitude: 83.3956 },
  srikakulam: { latitude: 18.2949, longitude: 83.8938 },
  etcherla: { latitude: 18.2827, longitude: 83.8168 },
  tirupati: { latitude: 13.6288, longitude: 79.4192 },
  'sv university': { latitude: 13.6291, longitude: 79.3996 },
  renigunta: { latitude: 13.635, longitude: 79.5122 },
  chandragiri: { latitude: 13.5861, longitude: 79.3183 },
  srikalahasti: { latitude: 13.7498, longitude: 79.7037 },
  chittoor: { latitude: 13.2172, longitude: 79.1003 },
  madanapalle: { latitude: 13.5503, longitude: 78.5029 },
  gudur: { latitude: 14.1463, longitude: 79.8504 },
  kavali: { latitude: 14.9132, longitude: 79.9929 },
  kandukur: { latitude: 15.216, longitude: 79.9042 },
  markapur: { latitude: 15.7364, longitude: 79.2699 },
  kadapa: { latitude: 14.4673, longitude: 78.8242 },
  proddatur: { latitude: 14.7502, longitude: 78.5481 },
  pulivendula: { latitude: 14.4215, longitude: 78.2279 },
  rayachoti: { latitude: 14.0584, longitude: 78.7512 },
  nandyal: { latitude: 15.4777, longitude: 78.4873 },
  adoni: { latitude: 15.6279, longitude: 77.275 },
  dharmavaram: { latitude: 14.4142, longitude: 77.7212 },
  hindupur: { latitude: 13.8223, longitude: 77.4926 },
  kadiri: { latitude: 14.1137, longitude: 78.1614 },
  puttaparthi: { latitude: 14.1652, longitude: 77.8112 },

  // Hyderabad & Telangana districts / mandals / student corridors
  madhapur: { latitude: 17.4483, longitude: 78.3915 },
  'hitec city': { latitude: 17.4435, longitude: 78.3772 },
  gachibowli: { latitude: 17.4401, longitude: 78.3489 },
  kondapur: { latitude: 17.4622, longitude: 78.3568 },
  nanakramguda: { latitude: 17.4163, longitude: 78.3422 },
  kukatpally: { latitude: 17.4849, longitude: 78.4138 },
  kphb: { latitude: 17.4933, longitude: 78.3914 },
  miyapur: { latitude: 17.4968, longitude: 78.3614 },
  bachupally: { latitude: 17.5471, longitude: 78.3636 },
  nizampet: { latitude: 17.5162, longitude: 78.3765 },
  'pragathi nagar': { latitude: 17.521, longitude: 78.3935 },
  ameerpet: { latitude: 17.4375, longitude: 78.4483 },
  dilsukhnagar: { latitude: 17.3688, longitude: 78.5247 },
  'lb nagar': { latitude: 17.3457, longitude: 78.5522 },
  uppal: { latitude: 17.3984, longitude: 78.5583 },
  secunderabad: { latitude: 17.4399, longitude: 78.4983 },
  kompally: { latitude: 17.5378, longitude: 78.4856 },
  medchal: { latitude: 17.6297, longitude: 78.4814 },
  gandimaisamma: { latitude: 17.5718, longitude: 78.4188 },
  patancheru: { latitude: 17.5326, longitude: 78.2642 },
  sangareddy: { latitude: 17.614, longitude: 78.0816 },
  ghatkesar: { latitude: 17.4508, longitude: 78.6815 },
  shamshabad: { latitude: 17.2581, longitude: 78.3976 },
  hanamkonda: { latitude: 18.0087, longitude: 79.5583 },
  kazipet: { latitude: 17.9784, longitude: 79.5123 },
  'nit warangal': { latitude: 17.9835, longitude: 79.5308 },
  khammam: { latitude: 17.2473, longitude: 80.1514 },
  nalgonda: { latitude: 17.0575, longitude: 79.2684 },
  suryapet: { latitude: 17.1415, longitude: 79.6236 },
  miryalaguda: { latitude: 16.8722, longitude: 79.566 },
  siddipet: { latitude: 18.1019, longitude: 78.8521 },
  mahbubnagar: { latitude: 16.7488, longitude: 78.0035 },
  jadcherla: { latitude: 16.7623, longitude: 78.1404 },
  mancherial: { latitude: 18.8756, longitude: 79.4591 },
  ramagundam: { latitude: 18.758, longitude: 79.4744 },
  jagtial: { latitude: 18.7945, longitude: 78.9163 },
  kothagudem: { latitude: 17.5515, longitude: 80.6197 },

  // Bengaluru & Karnataka hubs
  koramangala: { latitude: 12.9352, longitude: 77.6245 },
  btm: { latitude: 12.9166, longitude: 77.6101 },
  'hsr layout': { latitude: 12.9121, longitude: 77.6446 },
  indiranagar: { latitude: 12.9784, longitude: 77.6408 },
  whitefield: { latitude: 12.9698, longitude: 77.75 },
  marathahalli: { latitude: 12.9592, longitude: 77.6974 },
  'electronic city': { latitude: 12.8452, longitude: 77.6602 },
  yelahanka: { latitude: 13.1007, longitude: 77.5963 },
  hebbal: { latitude: 13.0358, longitude: 77.597 },
  jayanagar: { latitude: 12.9308, longitude: 77.5838 },
  'jp nagar': { latitude: 12.9063, longitude: 77.5857 },
  manipal: { latitude: 13.3525, longitude: 74.7928 },
  udupi: { latitude: 13.3409, longitude: 74.7421 },
  mangaluru: { latitude: 12.9141, longitude: 74.856 },
  mysuru: { latitude: 12.2958, longitude: 76.6394 },
  hubballi: { latitude: 15.3647, longitude: 75.124 },
  dharwad: { latitude: 15.4589, longitude: 75.0078 },
  belagavi: { latitude: 15.8497, longitude: 74.4977 },
  tumakuru: { latitude: 13.3379, longitude: 77.1173 },
  kalaburagi: { latitude: 17.3297, longitude: 76.8343 },
  ballari: { latitude: 15.1394, longitude: 76.9214 },
  shivamogga: { latitude: 13.9299, longitude: 75.5681 },
  davangere: { latitude: 14.4644, longitude: 75.9218 },

  // Chennai & Tamil Nadu hubs
  omr: { latitude: 12.9165, longitude: 80.227 },
  sholinganallur: { latitude: 12.901, longitude: 80.2279 },
  velachery: { latitude: 12.9815, longitude: 80.218 },
  tambaram: { latitude: 12.9249, longitude: 80.1 },
  kattankulathur: { latitude: 12.823, longitude: 80.0444 },
  srm: { latitude: 12.8231, longitude: 80.0444 },
  guindy: { latitude: 13.0067, longitude: 80.2206 },
  'anna nagar': { latitude: 13.085, longitude: 80.2101 },
  porur: { latitude: 13.0382, longitude: 80.1565 },
  kelambakkam: { latitude: 12.7897, longitude: 80.2216 },
  vellore: { latitude: 12.9165, longitude: 79.1325 },
  katpadi: { latitude: 12.9692, longitude: 79.1559 },
  vit: { latitude: 12.9692, longitude: 79.1559 },
  peelamedu: { latitude: 11.0285, longitude: 77.0029 },
  saravanampatti: { latitude: 11.0764, longitude: 77.0044 },
  hosur: { latitude: 12.7409, longitude: 77.8253 },
  salem: { latitude: 11.6643, longitude: 78.146 },
  erode: { latitude: 11.341, longitude: 77.7172 },
  tiruppur: { latitude: 11.1085, longitude: 77.3411 },
  madurai: { latitude: 9.9252, longitude: 78.1198 },
  trichy: { latitude: 10.7905, longitude: 78.7047 },
  thanjavur: { latitude: 10.787, longitude: 79.1378 },
  tirunelveli: { latitude: 8.7139, longitude: 77.7567 },

  // Kochi & Kerala hubs
  kakkanad: { latitude: 10.0159, longitude: 76.3419 },
  infopark: { latitude: 10.0108, longitude: 76.3647 },
  edappally: { latitude: 10.0261, longitude: 76.3125 },
  technopark: { latitude: 8.5579, longitude: 76.8816 },
  kazhakkoottam: { latitude: 8.5679, longitude: 76.8731 },
  thrissur: { latitude: 10.5276, longitude: 76.2144 },
  kozhikode: { latitude: 11.2588, longitude: 75.7804 },
  kottayam: { latitude: 9.5916, longitude: 76.5222 },
  kollam: { latitude: 8.8932, longitude: 76.6141 },
  palakkad: { latitude: 10.7867, longitude: 76.6548 },
  kannur: { latitude: 11.8745, longitude: 75.3704 },

  // Pune & other West/North hubs
  hinjewadi: { latitude: 18.5913, longitude: 73.7389 },
  wakad: { latitude: 18.5987, longitude: 73.7688 },
  kota: { latitude: 25.2138, longitude: 75.8648 },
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
  coimbatore: { latitude: 11.0168, longitude: 76.9558 },
  kochi: { latitude: 9.9312, longitude: 76.2673 },
  thiruvananthapuram: { latitude: 8.5241, longitude: 76.9366 },
  trivandrum: { latitude: 8.5241, longitude: 76.9366 },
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
  khammam: { latitude: 17.2473, longitude: 80.1514 },
  kadapa: { latitude: 14.4673, longitude: 78.8242 },
  vizianagaram: { latitude: 18.1067, longitude: 83.3956 },
  srikakulam: { latitude: 18.2949, longitude: 83.8938 },
  chittoor: { latitude: 13.2172, longitude: 79.1003 },
  tenali: { latitude: 16.2428, longitude: 80.64 },
  mangalagiri: { latitude: 16.4307, longitude: 80.5681 },
  bhimavaram: { latitude: 16.5449, longitude: 81.5212 },
  bapatla: { latitude: 15.9044, longitude: 80.4675 },
  narasaraopet: { latitude: 16.2355, longitude: 80.0496 },
  nalgonda: { latitude: 17.0575, longitude: 79.2684 },
  mahbubnagar: { latitude: 16.7488, longitude: 78.0035 },
  mysuru: { latitude: 12.2958, longitude: 76.6394 },
  mangaluru: { latitude: 12.9141, longitude: 74.856 },
  madurai: { latitude: 9.9252, longitude: 78.1198 },
  vellore: { latitude: 12.9165, longitude: 79.1325 },
  trichy: { latitude: 10.7905, longitude: 78.7047 },
  salem: { latitude: 11.6643, longitude: 78.146 },
  jaipur: { latitude: 26.9124, longitude: 75.7873 },
  indore: { latitude: 22.7196, longitude: 75.8577 },
  bhubaneswar: { latitude: 20.2961, longitude: 85.8245 },
  ahmedabad: { latitude: 23.0225, longitude: 72.5714 },
  kolkata: { latitude: 22.5726, longitude: 88.3639 },
  lucknow: { latitude: 26.8467, longitude: 80.9462 },
  patna: { latitude: 25.5941, longitude: 85.1376 },
  chandigarh: { latitude: 30.7333, longitude: 76.7794 },
  kota: { latitude: 25.2138, longitude: 75.8648 },
};

const SORTED_AREA_ENTRIES = Object.entries(INDIA_AREA_COORDINATES).sort(
  (a, b) => b[0].length - a[0].length
);
const SORTED_CITY_ENTRIES = Object.entries(INDIA_CITY_COORDINATES).sort(
  (a, b) => b[0].length - a[0].length
);

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findBestEntryMatch(
  text: string,
  entries: ReadonlyArray<[string, GeoPoint]>
): GeoPoint | null {
  const normalized = text.trim().toLowerCase().replace(/[^a-z0-9'\s]+/g, ' ');
  if (!normalized) return null;
  // Pass 1: clean word-boundary match (prevents short substrings like 'omr' hitting random words)
  for (const [key, coords] of entries) {
    const boundaryRe = new RegExp(`(?:^|\\s)${escapeRegex(key)}(?:$|\\s)`);
    if (boundaryRe.test(normalized)) {
      return coords;
    }
  }
  // Pass 2: multi-char substring fallback
  for (const [key, coords] of entries) {
    if (key.length >= 4 && normalized.includes(key)) {
      return coords;
    }
  }
  return null;
}

const OLC_ALPHABET = '23456789CFGHJMPQRVWX';
const OLC_SEPARATOR = '+';
const OLC_PAIR_RESOLUTIONS = [20, 1, 0.05, 0.0025, 0.000125] as const;

export interface ExtractedPlusCode {
  code: string;
  isFull: boolean;
  remainderText: string;
}

export function extractPlusCode(rawInput: string): ExtractedPlusCode | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    decoded = trimmed;
  }

  // Matches standard 8+2/3 full codes (e.g. 7M826HP2+55M) or 4-6+2/3 short codes (e.g. 6HP2+55M)
  const re =
    /(?:^|[^A-Z0-9+])([23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3})(?=$|[^A-Z0-9+])/i;
  const match = decoded.match(re);
  if (!match) return null;

  const code = match[1].toUpperCase();
  const plusIdx = code.indexOf(OLC_SEPARATOR);
  if (plusIdx < 4 || plusIdx > 8 || plusIdx % 2 !== 0) return null;

  const idx = decoded.toUpperCase().indexOf(code);
  const before = idx > 0 ? decoded.slice(0, idx) : '';
  const after = idx >= 0 ? decoded.slice(idx + code.length) : '';
  const remainderText = `${after} ${before}`
    .replace(/^[\s,/+_-]+|[\s,/+_-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    code,
    isFull: plusIdx === 8,
    remainderText,
  };
}

function encodePlusCodePrefix(latitude: number, longitude: number, prefixLen: number): string {
  let lat = Math.min(90, Math.max(-90, latitude)) + 90;
  let lng = (((longitude + 180) % 360) + 360) % 360;
  if (lat >= 180) lat = 179.999999;

  let code = '';
  for (let i = 0; i < OLC_PAIR_RESOLUTIONS.length && code.length < prefixLen; i += 1) {
    const res = OLC_PAIR_RESOLUTIONS[i];
    const latDigit = Math.min(19, Math.max(0, Math.floor(lat / res)));
    const lngDigit = Math.min(19, Math.max(0, Math.floor(lng / res)));
    lat -= latDigit * res;
    lng -= lngDigit * res;
    code += OLC_ALPHABET[latDigit] + OLC_ALPHABET[lngDigit];
  }
  return code.slice(0, prefixLen);
}

export function decodeOpenLocationCode(
  rawCode: string,
  reference?: GeoPoint | null
): GeoPoint | null {
  const cleaned = rawCode.trim().toUpperCase();
  const plusIdx = cleaned.indexOf(OLC_SEPARATOR);
  if (plusIdx < 4 || plusIdx > 8 || plusIdx % 2 !== 0) return null;

  let fullCode = cleaned;
  const missingPrefixLen = 8 - plusIdx;
  if (missingPrefixLen > 0) {
    if (!reference || !Number.isFinite(reference.latitude) || !Number.isFinite(reference.longitude)) {
      return null;
    }
    const prefix = encodePlusCodePrefix(reference.latitude, reference.longitude, missingPrefixLen);
    fullCode = `${prefix}${cleaned}`;
  }

  const stripped = fullCode.replace(OLC_SEPARATOR, '');
  if (stripped.length < 10) return null;

  let lat = -90;
  let lng = -180;
  let latRes = 400;
  let lngRes = 400;

  for (let i = 0; i < 10; i += 2) {
    latRes /= 20;
    lngRes /= 20;
    const latIdx = OLC_ALPHABET.indexOf(stripped[i]);
    const lngIdx = OLC_ALPHABET.indexOf(stripped[i + 1]);
    if (latIdx < 0 || lngIdx < 0) return null;
    lat += latIdx * latRes;
    lng += lngIdx * lngRes;
  }

  for (let i = 10; i < Math.min(15, stripped.length); i += 1) {
    const val = OLC_ALPHABET.indexOf(stripped[i]);
    if (val < 0) return null;
    latRes /= 5;
    lngRes /= 4;
    lat += Math.floor(val / 4) * latRes;
    lng += (val % 4) * lngRes;
  }

  let centerLat = lat + latRes / 2;
  let centerLng = lng + lngRes / 2;

  if (missingPrefixLen > 0 && reference) {
    const recoveryResolution = OLC_PAIR_RESOLUTIONS[missingPrefixLen / 2 - 1] ?? 1;
    const half = recoveryResolution / 2;
    if (centerLat - reference.latitude > half) centerLat -= recoveryResolution;
    else if (centerLat - reference.latitude < -half) centerLat += recoveryResolution;

    if (centerLng - reference.longitude > half) centerLng -= recoveryResolution;
    else if (centerLng - reference.longitude < -half) centerLng += recoveryResolution;
  }

  if (
    !Number.isFinite(centerLat) ||
    centerLat < -90 ||
    centerLat > 90 ||
    !Number.isFinite(centerLng) ||
    centerLng < -180 ||
    centerLng > 180
  ) {
    return null;
  }

  return {
    latitude: Math.round(centerLat * 100000) / 100000,
    longitude: Math.round(centerLng * 100000) / 100000,
  };
}

export function extractCoordinatesFromPlusCodeText(
  rawInput: string,
  hint?: { locality?: string | null; city?: string | null; address?: string | null }
): { coords: GeoPoint; code: string } | null {
  const extracted = extractPlusCode(rawInput);
  if (!extracted) return null;

  if (extracted.isFull) {
    const coords = decodeOpenLocationCode(extracted.code);
    return coords ? { coords, code: extracted.code } : null;
  }

  // Short Plus Code (e.g. 6HP2+55M): try reference center from trailing address or provided locality/city
  const refLookup = resolvePropertyCoordinates({
    address: extracted.remainderText || hint?.address,
    locality: hint?.locality,
    city: hint?.city,
  });
  const refPoint =
    refLookup.latitude !== null && refLookup.longitude !== null
      ? { latitude: refLookup.latitude, longitude: refLookup.longitude }
      : lookupCityOrAreaCenter(extracted.remainderText);

  if (!refPoint) return null;
  const coords = decodeOpenLocationCode(extracted.code, refPoint);
  return coords ? { coords, code: extracted.code } : null;
}

export function extractCoordinatesFromMapUrl(
  rawInput: string,
  hint?: { locality?: string | null; city?: string | null; address?: string | null }
): GeoPoint | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const patterns = [
    /@(-?\d{1,2}\.\d{3,}),\s*(-?\d{1,3}\.\d{3,})/,
    /!3d(-?\d{1,2}\.\d{3,})!4d(-?\d{1,3}\.\d{3,})/,
    /[?&](?:q|query|ll|center)=(-?\d{1,2}\.\d{3,}),\s*(-?\d{1,3}\.\d{3,})/,
    /^\s*(-?\d{1,2}\.\d{3,})[,\s]+(-?\d{1,3}\.\d{3,})\s*$/,
  ];

  for (const pattern of patterns) {
    const m = trimmed.match(pattern);
    if (!m) continue;
    const latitude = Number(m[1]);
    const longitude = Number(m[2]);
    if (
      Number.isFinite(latitude) &&
      latitude >= -90 &&
      latitude <= 90 &&
      Number.isFinite(longitude) &&
      longitude >= -180 &&
      longitude <= 180
    ) {
      return {
        latitude: Math.round(latitude * 100000) / 100000,
        longitude: Math.round(longitude * 100000) / 100000,
      };
    }
  }

  const plusResult = extractCoordinatesFromPlusCodeText(trimmed, hint);
  return plusResult?.coords ?? null;
}

export function formatDistanceLabel(distanceKm: number): string {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) return '';
  if (distanceKm < 0.1) return '< 100 m away';
  if (distanceKm < 1) return `${Math.round(distanceKm * 1000)} m away`;
  const rounded = Math.round(distanceKm * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} km away`;
}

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
  address?: string | null;
  locality?: string | null;
  nearbyLandmarks?: readonly string[] | null;
  city?: string | null;
}): {
  latitude: number | null;
  longitude: number | null;
  isExactPin: boolean;
  coordinateSource: CoordinateSource;
} {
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
      coordinateSource: 'EXACT_PIN',
    };
  }

  // Check specific sub-locations across locality, street address, and landmarks BEFORE city center
  const fineText = [
    input.locality || '',
    input.address || '',
    ...(Array.isArray(input.nearbyLandmarks) ? input.nearbyLandmarks : []),
  ]
    .filter(Boolean)
    .join(' ');
  const fineMatch = findBestEntryMatch(fineText, SORTED_AREA_ENTRIES);
  if (fineMatch) {
    return {
      ...fineMatch,
      isExactPin: false,
      coordinateSource: 'SUBLOCATION_MATCH',
    };
  }

  const cityKey = (input.city || '').trim();
  if (cityKey) {
    const cityAreaMatch = findBestEntryMatch(cityKey, SORTED_AREA_ENTRIES);
    if (cityAreaMatch) {
      return {
        ...cityAreaMatch,
        isExactPin: false,
        coordinateSource: 'SUBLOCATION_MATCH',
      };
    }
    const cityMatch = findBestEntryMatch(cityKey, SORTED_CITY_ENTRIES);
    if (cityMatch) {
      return {
        ...cityMatch,
        isExactPin: false,
        coordinateSource: 'CITY_FALLBACK',
      };
    }
  }

  return {
    latitude: null,
    longitude: null,
    isExactPin: false,
    coordinateSource: 'NONE',
  };
}

export function lookupCityOrAreaCenter(query: string): GeoPoint | null {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return null;
  return (
    findBestEntryMatch(normalized, SORTED_AREA_ENTRIES) ??
    findBestEntryMatch(normalized, SORTED_CITY_ENTRIES)
  );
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

export interface NormalizedRoomSummaryItem {
  roomType: string;
  minRent: number;
  rentPerBed: number;
  acAvailable: boolean;
  isAc: boolean;
  hasNonAc: boolean;
  vacantBeds: number;
  totalBeds: number;
}

export function summarizeRoomsByType(
  rooms: ReadonlyArray<{
    id: number;
    roomType: string;
    roomCategory?: string | null;
    rentPerBed: number;
    isAc: boolean;
  }>,
  beds: ReadonlyArray<{
    roomId: number;
    status: string;
  }>
): Array<{
  roomType: string;
  rentPerBed: number;
  isAc: boolean;
  hasNonAc: boolean;
  vacantBeds: number;
  totalBeds: number;
}> {
  const byType = new Map<
    string,
    {
      roomType: string;
      rentPerBed: number;
      isAc: boolean;
      hasNonAc: boolean;
      vacantBeds: number;
      totalBeds: number;
    }
  >();

  for (const r of rooms) {
    if (r.roomCategory === 'MANAGEMENT') continue;
    const rBeds = beds.filter((b) => b.roomId === r.id);
    const rVacant = rBeds.filter((b) => b.status === 'VACANT').length;
    const prev = byType.get(r.roomType);
    if (!prev) {
      byType.set(r.roomType, {
        roomType: r.roomType,
        rentPerBed: r.rentPerBed,
        isAc: Boolean(r.isAc),
        hasNonAc: !r.isAc,
        vacantBeds: rVacant,
        totalBeds: rBeds.length,
      });
    } else {
      prev.rentPerBed = Math.min(prev.rentPerBed, r.rentPerBed);
      prev.isAc = prev.isAc || Boolean(r.isAc);
      prev.hasNonAc = prev.hasNonAc || !r.isAc;
      prev.vacantBeds += rVacant;
      prev.totalBeds += rBeds.length;
    }
  }

  return Array.from(byType.values());
}

export function mergeRoomPricing(
  inventoryRooms: ReadonlyArray<{
    roomType: string;
    rentPerBed: number;
    isAc: boolean;
    hasNonAc?: boolean;
    vacantBeds: number;
    totalBeds: number;
  }>,
  manualPricingSummary: ReadonlyArray<RoomPricingSummaryItem> = []
) {
  if (inventoryRooms.length > 0) {
    const normalizedInventory: NormalizedRoomSummaryItem[] = inventoryRooms.map((r) => {
      const rent = Math.max(0, Math.round(r.rentPerBed));
      const ac = Boolean(r.isAc);
      return {
        roomType: r.roomType,
        minRent: rent,
        rentPerBed: rent,
        acAvailable: ac,
        isAc: ac,
        hasNonAc: r.hasNonAc ?? !ac,
        vacantBeds: r.vacantBeds,
        totalBeds: r.totalBeds,
      };
    });
    const rents = normalizedInventory.map((r) => r.minRent).filter((r) => r > 0);
    return {
      minRent: rents.length ? Math.min(...rents) : 0,
      maxRent: rents.length ? Math.max(...rents) : 0,
      totalBeds: normalizedInventory.reduce((acc, r) => acc + r.totalBeds, 0),
      vacantBeds: normalizedInventory.reduce((acc, r) => acc + r.vacantBeds, 0),
      roomSummary: normalizedInventory,
    };
  }

  const normalizedManual: NormalizedRoomSummaryItem[] = manualPricingSummary
    .filter((item) => Number.isFinite(item.monthlyRent) && item.monthlyRent > 0)
    .map((item) => {
      const rent = Math.round(item.monthlyRent);
      const ac = Boolean(item.acAvailable);
      const bedsCount = Math.max(0, Math.round(item.vacantBeds ?? 0));
      return {
        roomType: item.sharingType,
        minRent: rent,
        rentPerBed: rent,
        acAvailable: ac,
        isAc: ac,
        hasNonAc: !ac,
        vacantBeds: bedsCount,
        totalBeds: bedsCount,
      };
    });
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

/**
 * Orders hostels with ratings first (highest score to lowest, then review count),
 * followed by unrated hostels in case-insensitive alphabetical order (A-Z).
 */
export function compareRatedThenAlphabetical<
  T extends {
    name?: string;
    avgRating?: number | null;
    averageRating?: number | null;
    reviewCount: number;
  },
>(a: T, b: T): number {
  const scoreA = a.avgRating ?? a.averageRating ?? null;
  const scoreB = b.avgRating ?? b.averageRating ?? null;
  const hasA = typeof scoreA === 'number' && scoreA > 0 && a.reviewCount > 0;
  const hasB = typeof scoreB === 'number' && scoreB > 0 && b.reviewCount > 0;

  if (hasA !== hasB) {
    return hasA ? -1 : 1;
  }

  if (hasA && hasB) {
    const diff = (scoreB as number) - (scoreA as number);
    if (diff !== 0) return diff;
    if (a.reviewCount !== b.reviewCount) return b.reviewCount - a.reviewCount;
  }

  return (a.name ?? '').localeCompare(b.name ?? '', 'en', { sensitivity: 'base' });
}

export function sortPublicListings<
  T extends {
    name?: string;
    distanceKm: number | null;
    avgRating: number | null;
    reviewCount: number;
    minRent: number;
    softwareFeatures: SoftwareTrustBadges;
    vacantBeds: number;
    isOwnerConfigured?: boolean;
  },
>(items: readonly T[], sortMode: DirectorySortMode): T[] {
  const copy = [...items];
  copy.sort((a, b) => {
    const aConfigured = a.isOwnerConfigured === false ? 0 : 1;
    const bConfigured = b.isOwnerConfigured === false ? 0 : 1;

    if (sortMode === 'nearest') {
      const distA = a.distanceKm ?? Number.POSITIVE_INFINITY;
      const distB = b.distanceKm ?? Number.POSITIVE_INFINITY;
      if (distA !== distB) return distA - distB;
      if (aConfigured !== bConfigured) return bConfigured - aConfigured;
    } else if (sortMode === 'price_low') {
      if (aConfigured !== bConfigured) return bConfigured - aConfigured;
      const pA = a.minRent > 0 ? a.minRent : Number.POSITIVE_INFINITY;
      const pB = b.minRent > 0 ? b.minRent : Number.POSITIVE_INFINITY;
      if (pA !== pB) return pA - pB;
    } else if (aConfigured !== bConfigured) {
      // For 'recommended' and 'rating', active/claimed PGMantra hostels always appear above unconfigured stubs.
      return bConfigured - aConfigured;
    }

    // Within configured vs unclaimed tiers, sort top-rated -> least-rated, then unrated A-Z;
    return compareRatedThenAlphabetical(a, b);
  });
  return copy;
}
