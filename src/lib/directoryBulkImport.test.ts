import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCleanedDirectoryImportPreview } from './directoryBulkImport.ts';
import { computeSoftwareBadges, sortPublicListings } from './geoRanking.ts';
import { injectPublicRouteMetadata } from './publicRouteMeta.ts';

test('buildCleanedDirectoryImportPreview parses scraper CSV, filters junk & closed businesses, infers gender and deduplicates', () => {
  const csvText = [
    'name,address,city,locality,latitude,longitude,category,phone,status',
    '"Sri Venkateswara Boys Hostel","Opp Vignan Gate, Vadlamudi",Guntur,Vadlamudi,16.2335,80.5509,"Student hostel","+91 98480 12345",OPERATIONAL',
    '"Sri Venkateswara Boys Hostel","Opp Vignan Gate, Vadlamudi",Guntur,Vadlamudi,16.2335,80.5509,"Boys hostel","+91 98480 12345",OPERATIONAL',
    '"Green Valley Ladies PG","Kukatpally Phase 3, Hyderabad",Hyderabad,Kukatpally,17.4948,78.3996,"Girls hostel","9848099887",OPERATIONAL',
    '"Grand OYO Hotel & Lodge","Brodipet, Guntur",Guntur,Brodipet,16.3067,80.4365,"Hotel","9988776655",OPERATIONAL',
    '"Old Closed PG","Arundelpet, Guntur",Guntur,Arundelpet,16.3036,80.4426,"Hostel","9123456789",Permanently Closed',
    '"Existing Sai Hostel","Beside Vignan Gate, Vadlamudi",Guntur,Vadlamudi,16.2336,80.5510,"Boys hostel","9848011111",OPERATIONAL',
  ].join('\n');

  const preview = buildCleanedDirectoryImportPreview({
    csvText,
    defaultLandmark: 'Vignan University',
    existingProperties: [
      {
        id: 10,
        name: 'Existing Sai PG',
        city: 'Guntur',
        locality: 'Vadlamudi',
        latitude: 16.2336,
        longitude: 80.5510,
      },
    ],
  });

  assert.equal(preview.stats.acceptedCount, 2);
  assert.equal(preview.stats.duplicateInBatchCount, 1);
  assert.equal(preview.stats.junkFilteredCount, 1);
  assert.equal(preview.stats.closedFilteredCount, 1);
  assert.equal(preview.stats.duplicateInDbCount, 1);

  assert.equal(preview.accepted[0].genderType, 'BOYS');
  assert.equal(preview.accepted[0].nearbyLandmarks.includes('Vignan University'), true);
  assert.equal(preview.accepted[1].genderType, 'GIRLS');
});

test('sortPublicListings ranks configured/claimed hostels above unclaimed directory stubs under recommended and rating sorts', () => {
  const softwareBadges = computeSoftwareBadges({
    accountTier: 'LISTING_AND_SOFTWARE',
    subscriptionStatus: 'ACTIVE',
  });
  const listingBadges = computeSoftwareBadges({
    accountTier: 'LISTING_ONLY',
    subscriptionStatus: 'PILOT',
  });

  const sorted = sortPublicListings(
    [
      {
        id: 1,
        name: 'A Unclaimed Reference Hostel',
        distanceKm: 0.4,
        avgRating: 4.9,
        reviewCount: 5,
        minRent: 0,
        vacantBeds: 0,
        softwareFeatures: listingBadges,
        isOwnerConfigured: false,
      },
      {
        id: 2,
        name: 'Z Claimed Software Hostel',
        distanceKm: 1.8,
        avgRating: null,
        reviewCount: 0,
        minRent: 6500,
        vacantBeds: 4,
        softwareFeatures: softwareBadges,
        isOwnerConfigured: true,
      },
    ],
    'recommended'
  );

  assert.equal(sorted[0].id, 2);
  assert.equal(sorted[1].id, 1);

  // Nearest GPS still prioritizes closer physical pin
  const nearest = sortPublicListings(sorted, 'nearest');
  assert.equal(nearest[0].id, 1);
});

test('injectPublicRouteMetadata supports noindex, follow on thin unclaimed detail pages', () => {
  const template = '<html><head><title>x</title><meta name="robots" content="index" /></head><body><div id="root"></div></body></html>';
  const html = injectPublicRouteMetadata(template, '/pg/unclaimed-stub', 'https://pgmantra.in', {
    overrideMeta: {
      canonicalPath: '/pg/unclaimed-stub',
      title: 'Stub Hostel',
      description: 'Directory reference',
      ogType: 'website',
      lang: 'en',
      robotsMeta: 'noindex, follow',
    },
  });
  assert.ok(html.includes('<meta name="robots" content="noindex, follow" />'));
});
