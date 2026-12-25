import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  computeSoftwareBadges,
  extractCoordinatesFromMapUrl,
  formatDistanceLabel,
  haversineDistanceKm,
  lookupCityOrAreaCenter,
  mergeRoomPricing,
  resolvePropertyCoordinates,
  sortPublicListings,
  summarizeRoomsByType,
} from '../lib/geoRanking.ts';
import { geocodeIndianPlace } from './geocoding.ts';
import { MAX_VIDEO_BYTES, validateFileMetadata } from '../lib/fileValidation.ts';
import {
  computePublicListingReadiness,
  mergePhotosAndVideos,
  resolveExternalVideoEmbed,
  splitPropertyMedia,
} from '../lib/propertyMedia.ts';
import { validateBufferMagicBytes } from '../lib/storage.ts';
import {
  listingSettingsUpdateSchema,
  createPropertySchema,
  platformDemoRequestSchema,
  publicPropertyReviewSchema,
} from '../lib/validation.ts';
import {
  buildHostelTelHref,
  buildHostelWhatsAppHref,
  formatPublicBedAvailability,
  normalizeManualVacantBeds,
  normalizeSocialUrl,
  sanitizePropertySocialLinks,
} from '../lib/socialLinks.ts';

test('haversineDistanceKm and resolvePropertyCoordinates calculate accurate proximity around Guntur & Vijayawada', () => {
  const klCoords = resolvePropertyCoordinates({
    locality: 'Vaddeswaram',
    city: 'Guntur',
  });
  assert.equal(klCoords.isExactPin, false);
  assert.ok(klCoords.latitude !== null && klCoords.longitude !== null);

  const exactCoords = resolvePropertyCoordinates({
    latitude: 16.5062,
    longitude: 80.648,
    locality: 'Benz Circle',
    city: 'Vijayawada',
  });
  assert.equal(exactCoords.isExactPin, true);

  const dist = haversineDistanceKm(
    klCoords.latitude!,
    klCoords.longitude!,
    exactCoords.latitude!,
    exactCoords.longitude!
  );
  assert.ok(dist > 4 && dist < 15, `Expected ~7-8km between Vaddeswaram and Vijayawada center, got ${dist}`);
  assert.ok(lookupCityOrAreaCenter('benz circle vijayawada') !== null);
});

test('computeSoftwareBadges distinguishes Listing+Software checkmarks from Listing Only hostels', () => {
  const softwareBadges = computeSoftwareBadges({
    accountTier: 'LISTING_AND_SOFTWARE',
    subscriptionStatus: 'PILOT',
  });
  assert.equal(softwareBadges.isSoftwarePowered, true);
  assert.equal(softwareBadges.hasWhatsappAlerts, true);
  assert.equal(softwareBadges.hasDigitalReceipts, true);
  assert.equal(softwareBadges.hasStudentPortal, true);

  const listingOnlyBadges = computeSoftwareBadges({
    accountTier: 'LISTING_ONLY',
    subscriptionStatus: 'PILOT',
  });
  assert.equal(listingOnlyBadges.isSoftwarePowered, false);
  assert.equal(listingOnlyBadges.hasWhatsappAlerts, false);
  assert.equal(listingOnlyBadges.hasDigitalReceipts, false);
  assert.equal(listingOnlyBadges.hasStudentPortal, false);

  const suspendedBadges = computeSoftwareBadges({
    accountTier: 'LISTING_AND_SOFTWARE',
    subscriptionStatus: 'SUSPENDED',
  });
  assert.equal(suspendedBadges.isSoftwarePowered, false);
});

test('mergeRoomPricing falls back cleanly to owner manual sharing summary for Listing-Only hostels', () => {
  const manualOnly = mergeRoomPricing([], [
    { sharingType: 'DOUBLE', monthlyRent: 7500, acAvailable: true, vacantBeds: 3 },
    { sharingType: 'TRIPLE', monthlyRent: 6000, acAvailable: false, vacantBeds: 5 },
  ]);
  assert.equal(manualOnly.minRent, 6000);
  assert.equal(manualOnly.maxRent, 7500);
  assert.equal(manualOnly.vacantBeds, 8);
  assert.equal(manualOnly.roomSummary.length, 2);
});

test('sortPublicListings ranks by nearest distance, price, and default top-rated first with unrated alphabetical A-Z at bottom', () => {
  const items = [
    {
      id: 1,
      name: 'Zeta Residency',
      distanceKm: 6.2,
      avgRating: 4.9,
      reviewCount: 20,
      minRent: 8000,
      vacantBeds: 2,
      softwareFeatures: computeSoftwareBadges({ accountTier: 'LISTING_ONLY', subscriptionStatus: 'PILOT' }),
    },
    {
      id: 2,
      name: 'Beta Mens Hostel',
      distanceKm: 1.1,
      avgRating: 4.3,
      reviewCount: 8,
      minRent: 6500,
      vacantBeds: 4,
      softwareFeatures: computeSoftwareBadges({ accountTier: 'LISTING_AND_SOFTWARE', subscriptionStatus: 'ACTIVE' }),
    },
    {
      id: 3,
      name: 'Mango Girls Hostel',
      distanceKm: 0.5,
      avgRating: null,
      reviewCount: 0,
      minRent: 6000,
      vacantBeds: 10,
      softwareFeatures: computeSoftwareBadges({ accountTier: 'LISTING_AND_SOFTWARE', subscriptionStatus: 'ACTIVE' }),
    },
    {
      id: 4,
      name: 'Alpha Boys Hostel',
      distanceKm: 3.0,
      avgRating: null,
      reviewCount: 0,
      minRent: 5800,
      vacantBeds: 1,
      softwareFeatures: computeSoftwareBadges({ accountTier: 'LISTING_ONLY', subscriptionStatus: 'PILOT' }),
    },
    {
      id: 5,
      name: 'Gamma Budget PG',
      distanceKm: 2.0,
      avgRating: 2.4,
      reviewCount: 3,
      minRent: 5000,
      vacantBeds: 5,
      softwareFeatures: computeSoftwareBadges({ accountTier: 'LISTING_ONLY', subscriptionStatus: 'PILOT' }),
    },
  ];

  // Default browse order ('recommended' and 'rating'):
  // Top rated (4.9) -> lower rated (4.3) -> least rated (2.4) -> unrated in A-Z alphabetical order ('Alpha...' then 'Mango...')
  const defaultBrowse = sortPublicListings(items, 'recommended');
  assert.deepEqual(
    defaultBrowse.map((i) => i.id),
    [1, 2, 5, 4, 3]
  );

  const byRating = sortPublicListings(items, 'rating');
  assert.deepEqual(
    byRating.map((i) => i.id),
    [1, 2, 5, 4, 3]
  );

  const byNearest = sortPublicListings(items, 'nearest');
  assert.equal(byNearest[0].id, 3);

  const byPrice = sortPublicListings(items, 'price_low');
  assert.equal(byPrice[0].id, 5);
});

test('two-tier account request, reviews, and listing pricing settings validate strictly', () => {
  const reqListingOnly = platformDemoRequestSchema.safeParse({
    hostelName: 'Green Park PG',
    contactName: 'Ramesh',
    phone: '9876543210',
    city: 'Guntur',
    requestedAccountTier: 'LISTING_ONLY',
  });
  assert.equal(reqListingOnly.success, true);
  if (reqListingOnly.success) {
    assert.equal(reqListingOnly.data.requestedAccountTier, 'LISTING_ONLY');
  }

  const badReview = publicPropertyReviewSchema.safeParse({
    reviewerName: 'S',
    rating: 6,
    comment: 'short',
  });
  assert.equal(badReview.success, false);

  const okReview = publicPropertyReviewSchema.safeParse({
    reviewerName: 'Suresh Kumar',
    stayDurationLabel: '1 year',
    subRatings: {
      food: 5,
      ambience: 5,
      maintenance: 4,
      cleanliness: 5,
      safety: 5,
      valueForMoney: 5,
    },
  });
  assert.equal(okReview.success, true);

  const okListingSettings = listingSettingsUpdateSchema.safeParse({
    listingMonthlyPricePaise: 29900,
    showListingPricePublicly: false,
    reason: 'Initial pilot listing price configuration',
  });
  assert.equal(okListingSettings.success, true);
});

test('migration 0032 SQL and journal integrity checks pass', () => {
  const sql = readFileSync(
    new URL('../../drizzle/0032_listing_tier_near_me_reviews.sql', import.meta.url),
    'utf8'
  );
  assert.match(sql, /CREATE TABLE "property_reviews"/);
  assert.match(sql, /ADD COLUMN "account_tier" text DEFAULT 'LISTING_AND_SOFTWARE' NOT NULL/);
  assert.match(sql, /ADD COLUMN "requested_account_tier" text DEFAULT 'LISTING_AND_SOFTWARE' NOT NULL/);
  assert.match(sql, /ADD COLUMN "listing_monthly_price_paise" integer DEFAULT 0 NOT NULL/);
  assert.match(sql, /ADD COLUMN "show_listing_price_publicly" boolean DEFAULT false NOT NULL/);
  assert.match(sql, /ADD COLUMN "latitude" double precision/);
  assert.match(sql, /ADD COLUMN "longitude" double precision/);

  const journal = JSON.parse(
    readFileSync(new URL('../../drizzle/meta/_journal.json', import.meta.url), 'utf8')
  ) as { entries: Array<{ idx: number; tag: string }> };
  const entry32 = journal.entries.find((e) => e.idx === 32);
  assert.ok(entry32);
  assert.equal(entry32.tag, '0032_listing_tier_near_me_reviews');
});

test('Vadlamudi Vignan and South India sub-locations resolve under 1km instead of falling back to Guntur center', async () => {
  // Real-world owner input from Sri TCH Naidus: address & locality mention Vignan, city says Guntur
  const hostelCoords = resolvePropertyCoordinates({
    address: '2nd lane Vignan',
    locality: 'Opp to main gate vignan',
    city: 'Guntur',
  });
  assert.equal(hostelCoords.coordinateSource, 'SUBLOCATION_MATCH');
  assert.ok(hostelCoords.latitude !== null && hostelCoords.longitude !== null);

  // User physically at Vadlamudi / Vignan main gate
  const distFromVadlamudi = haversineDistanceKm(
    16.2345,
    80.5512,
    hostelCoords.latitude!,
    hostelCoords.longitude!
  );
  assert.ok(
    distFromVadlamudi < 1,
    `Expected < 1 km distance at Vadlamudi Vignan, got ${distFromVadlamudi} km`
  );
  assert.equal(formatDistanceLabel(0.3), '300 m away');
  assert.equal(formatDistanceLabel(0.05), '< 100 m away');
  assert.equal(formatDistanceLabel(2.4), '2.4 km away');

  // Verify Google Maps URL / coordinate extractor
  assert.deepEqual(
    extractCoordinatesFromMapUrl('https://www.google.com/maps/@16.23302,80.54981,17z'),
    { latitude: 16.23302, longitude: 80.54981 }
  );
  assert.deepEqual(
    extractCoordinatesFromMapUrl('https://maps.google.com/?q=16.4419,80.6226'),
    { latitude: 16.4419, longitude: 80.6226 }
  );

  // Verify AP, TS, TN, KA & KL regional sublocations resolve offline even in test mode
  for (const spot of [
    'vadlamudi',
    'chebrolu',
    'tenali',
    'bhimavaram',
    'siddipet',
    'bachupally',
    'hosur',
    'manipal',
    'thrissur',
  ]) {
    const res = await geocodeIndianPlace({ query: spot });
    assert.ok(res !== null, `Expected coordinates for ${spot}`);
  }
});

test('Hostel photos and walkthrough videos (upload + external YouTube/Reel/Drive/MP4) validate and render inline cleanly', () => {
  const validMp4Header = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
  assert.equal(validateBufferMagicBytes(validMp4Header, 'video/mp4'), true);
  assert.equal(validateBufferMagicBytes(Buffer.from('not a video'), 'video/mp4'), false);

  const validWebmHeader = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);
  assert.equal(validateBufferMagicBytes(validWebmHeader, 'video/webm'), true);

  const okVideoMeta = validateFileMetadata({
    fileName: 'hostel-tour.mp4',
    mimeType: 'video/mp4',
    sizeBytes: 12 * 1024 * 1024,
    category: 'PROPERTY_VIDEO',
  });
  assert.equal(okVideoMeta.valid, true);

  const tooBigVideo = validateFileMetadata({
    fileName: 'hostel-tour.mp4',
    mimeType: 'video/mp4',
    sizeBytes: MAX_VIDEO_BYTES + 1,
    category: 'PROPERTY_VIDEO',
  });
  assert.equal(tooBigVideo.valid, false);

  // External & uploaded video embed rendering rules
  const yt = resolveExternalVideoEmbed('https://youtu.be/dQw4w9WgXcQ');
  assert.equal(yt?.kind, 'iframe');
  assert.equal(yt?.embedUrl, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0');

  const shorts = resolveExternalVideoEmbed('https://www.youtube.com/shorts/abc123XYZ');
  assert.equal(shorts?.kind, 'iframe');
  assert.equal(shorts?.isVertical, true);

  const igReel = resolveExternalVideoEmbed('https://www.instagram.com/reel/C8AbCdEf123/');
  assert.equal(igReel?.kind, 'iframe');
  assert.equal(igReel?.embedUrl, 'https://www.instagram.com/reel/C8AbCdEf123/embed/');
  assert.equal(igReel?.isVertical, true);

  const drive = resolveExternalVideoEmbed('https://drive.google.com/file/d/1AbCDefGhIjKlMnOp/view?usp=sharing');
  assert.equal(drive?.kind, 'iframe');
  assert.equal(drive?.embedUrl, 'https://drive.google.com/file/d/1AbCDefGhIjKlMnOp/preview');

  const cdnMp4 = resolveExternalVideoEmbed('https://cdn.pgmantra.in/tours/room-tour.mp4');
  assert.equal(cdnMp4?.kind, 'native_video');

  const uploadedVid = resolveExternalVideoEmbed('/api/public/media/88');
  assert.equal(uploadedVid?.kind, 'native_video');

  assert.equal(resolveExternalVideoEmbed('javascript:alert(1)'), null);

  // Split & public URL rewrite never leaks a video into photos[0]
  const combined = mergePhotosAndVideos(
    ['/api/files/10', '/api/files/11'],
    ['/api/files/45', 'https://youtu.be/dQw4w9WgXcQ']
  );
  const metaMap = new Map([
    [10, { category: 'PROPERTY_IMAGE', mimeType: 'image/jpeg' }],
    [11, { category: 'PROPERTY_IMAGE', mimeType: 'image/png' }],
    [45, { category: 'PROPERTY_VIDEO', mimeType: 'video/mp4' }],
  ]);

  const publicSplit = splitPropertyMedia(combined, metaMap, true);
  assert.deepEqual(publicSplit.photos, ['/api/public/media/10', '/api/public/media/11']);
  assert.deepEqual(publicSplit.videos, ['/api/public/media/45', 'https://youtu.be/dQw4w9WgXcQ']);

  const partialReadiness = computePublicListingReadiness({
    isPublic: true,
    photos: ['/src/assets/images/hero_pg_coliving_1794584162558.jpg'],
    videos: [],
    latitude: null,
    longitude: null,
  });
  assert.equal(partialReadiness.hasRealPhotos, false);
  assert.equal(partialReadiness.hasVideo, false);
  assert.equal(partialReadiness.hasExactPin, false);
  assert.equal(partialReadiness.readyScore, 1);

  const completeReadiness = computePublicListingReadiness({
    isPublic: true,
    photos: ['/api/public/media/10', '/api/public/media/11'],
    videos: ['https://youtu.be/dQw4w9WgXcQ'],
    latitude: 16.233,
    longitude: 80.5498,
  });
  assert.equal(completeReadiness.hasRealPhotos, true);
  assert.equal(completeReadiness.realPhotoCount, 2);
  assert.equal(completeReadiness.hasVideo, true);
  assert.equal(completeReadiness.hasExactPin, true);
  assert.equal(completeReadiness.readyScore, 4);
});

test('summarizeRoomsByType + mergeRoomPricing prevent From ₹0 bug and distinguish AC vs Non-AC vs AC & Non-AC', () => {
  // Exact Room 101 DORM scenario at ₹6,000 (2 vacant / 4 total, Non-AC)
  const dormSummary = summarizeRoomsByType(
    [{ id: 101, roomType: 'DORM', rentPerBed: 6000, isAc: false }],
    [
      { roomId: 101, status: 'OCCUPIED' },
      { roomId: 101, status: 'OCCUPIED' },
      { roomId: 101, status: 'VACANT' },
      { roomId: 101, status: 'VACANT' },
    ]
  );
  const dormMerged = mergeRoomPricing(dormSummary, []);
  assert.equal(dormMerged.minRent, 6000);
  assert.equal(dormMerged.roomSummary.length, 1);
  assert.equal(dormMerged.roomSummary[0].minRent, 6000);
  assert.equal(dormMerged.roomSummary[0].rentPerBed, 6000);
  assert.equal(dormMerged.roomSummary[0].acAvailable, false);
  assert.equal(dormMerged.roomSummary[0].hasNonAc, true);
  assert.equal(dormMerged.roomSummary[0].vacantBeds, 2);
  assert.equal(dormMerged.roomSummary[0].totalBeds, 4);

  // AC-only Single + Mixed AC/Non-AC Double
  const mixedSummary = summarizeRoomsByType(
    [
      { id: 1, roomType: 'SINGLE', rentPerBed: 9000, isAc: true },
      { id: 2, roomType: 'DOUBLE', rentPerBed: 8500, isAc: true },
      { id: 3, roomType: 'DOUBLE', rentPerBed: 7000, isAc: false },
    ],
    [
      { roomId: 1, status: 'VACANT' },
      { roomId: 2, status: 'OCCUPIED' },
      { roomId: 3, status: 'VACANT' },
    ]
  );
  const mixedMerged = mergeRoomPricing(mixedSummary, []);
  const singleRow = mixedMerged.roomSummary.find((r) => r.roomType === 'SINGLE');
  const doubleRow = mixedMerged.roomSummary.find((r) => r.roomType === 'DOUBLE');
  assert.equal(singleRow?.minRent, 9000);
  assert.equal(singleRow?.acAvailable, true);
  assert.equal(singleRow?.hasNonAc, false);
  assert.equal(doubleRow?.minRent, 7000);
  assert.equal(doubleRow?.acAvailable, true);
  assert.equal(doubleRow?.hasNonAc, true);
});

test('socialLinks helpers normalize handles/URLs safely, reject unsafe links, and format tel/WhatsApp hrefs', () => {
  assert.equal(normalizeSocialUrl('instagram', '@srisaihostel'), 'https://www.instagram.com/srisaihostel');
  assert.equal(normalizeSocialUrl('facebook', 'facebook.com/srisai.pg'), 'https://facebook.com/srisai.pg');
  assert.equal(normalizeSocialUrl('youtube', '@srisaitours'), 'https://www.youtube.com/@srisaitours');
  assert.equal(normalizeSocialUrl('youtube', 'https://youtu.be/dQw4w9WgXcQ'), 'https://youtu.be/dQw4w9WgXcQ');
  assert.equal(normalizeSocialUrl('instagram', 'javascript:alert(1)'), null);
  assert.equal(normalizeSocialUrl('facebook', 'https://evil.example/page'), null);

  const cleaned = sanitizePropertySocialLinks({
    instagramUrl: '@pgmantra',
    facebookUrl: 'https://evil.example/phish',
    youtubeUrl: 'https://youtube.com/@pgmantra',
  });
  assert.equal(cleaned.instagramUrl, 'https://www.instagram.com/pgmantra');
  assert.equal(cleaned.facebookUrl, '');
  assert.equal(cleaned.youtubeUrl, 'https://youtube.com/@pgmantra');

  assert.equal(buildHostelTelHref('+91 98480-12345'), 'tel:+919848012345');
  assert.ok(buildHostelWhatsAppHref('9848012345', 'Sri Sai PG').startsWith('https://wa.me/919848012345?text='));

  const toggleOff = createPropertySchema.partial().safeParse({ isPublic: false });
  assert.equal(toggleOff.success, true);

  const validSocial = createPropertySchema.partial().safeParse({
    socialLinks: {
      instagramUrl: '@srisai_pg',
      facebookUrl: 'https://facebook.com/srisai',
      youtubeUrl: 'https://youtube.com/@srisai',
    },
  });
  assert.equal(validSocial.success, true);

  const badSocial = createPropertySchema.partial().safeParse({
    socialLinks: { instagramUrl: 'https://evil.com/fake' },
  });
  assert.equal(badSocial.success, false);
});

test('manual free beds (0-9 and 10+) and software auto total/free bed formatters behave accurately', () => {
  assert.equal(normalizeManualVacantBeds(4), 4);
  assert.equal(normalizeManualVacantBeds(10), 10);
  assert.equal(normalizeManualVacantBeds(25), 10);
  assert.equal(normalizeManualVacantBeds(-1), null);
  assert.equal(normalizeManualVacantBeds(null), null);

  // Software-powered accounts automatically display both free and total beds
  assert.equal(
    formatPublicBedAvailability({
      vacantBeds: 5,
      totalBeds: 32,
      isSoftwarePowered: true,
      style: 'card',
    }),
    '5 / 32 beds free'
  );
  assert.equal(
    formatPublicBedAvailability({
      vacantBeds: 5,
      totalBeds: 32,
      isSoftwarePowered: true,
      style: 'overview',
    }),
    '5 of 32 beds available now'
  );

  // Non-software LISTING_ONLY accounts show manual 0-9 or 10+
  assert.equal(
    formatPublicBedAvailability({
      vacantBeds: 3,
      totalBeds: 0,
      vacantBedsIsTenPlus: false,
      isSoftwarePowered: false,
      style: 'card',
    }),
    '3 beds free'
  );
  assert.equal(
    formatPublicBedAvailability({
      vacantBeds: 10,
      totalBeds: 0,
      vacantBedsIsTenPlus: true,
      isSoftwarePowered: false,
      style: 'card',
    }),
    '10+ beds free'
  );
  assert.equal(
    formatPublicBedAvailability({
      vacantBeds: 10,
      totalBeds: 0,
      vacantBedsIsTenPlus: true,
      isSoftwarePowered: false,
      style: 'overview',
    }),
    '10+ beds available now'
  );

  assert.equal(createPropertySchema.partial().safeParse({ manualVacantBeds: 7 }).success, true);
  assert.equal(createPropertySchema.partial().safeParse({ manualVacantBeds: 10 }).success, true);
  assert.equal(createPropertySchema.partial().safeParse({ manualVacantBeds: 11 }).success, false);
});

test('Google Plus Codes (6HP2+55M & full 7M826HP2+55M) resolve exact hostel block rather than Vignan College center', async () => {
  // Full 11-char OLC code decodes globally without needing any hint
  const fullCoords = extractCoordinatesFromMapUrl('7M826HP2+55M');
  assert.deepEqual(fullCoords, { latitude: 16.23546, longitude: 80.55042 });

  // Short Plus Code copied directly from Google Maps recovers exact block using locality context
  const shortText = '6HP2+55M, Vignan University Main Rd, Vadlamudi, Andhra Pradesh 522213';
  const shortCoords = extractCoordinatesFromMapUrl(shortText);
  assert.deepEqual(shortCoords, { latitude: 16.23546, longitude: 80.55042 });

  // Geocoding prioritizes Plus Code in address instead of snapping to Vignan University center (16.2335, 80.5509)
  const resolved = await geocodeIndianPlace({
    address: shortText,
    locality: 'Vadlamudi',
    landmarks: ['Vignan University'],
    city: 'Guntur',
  });
  assert.ok(resolved !== null);
  assert.equal(resolved!.source, 'PLUS_CODE');
  assert.equal(resolved!.latitude, 16.23546);
  assert.equal(resolved!.longitude, 80.55042);
});
