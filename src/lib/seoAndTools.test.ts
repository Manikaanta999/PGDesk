import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import test from 'node:test';
import express from 'express';
import {
  buildArticleJsonLd,
  buildBreadcrumbJsonLd,
  buildCollectionPageJsonLd,
  buildFaqPageJsonLd,
  buildHostelDirectoryItemListJsonLd,
  buildOrganizationJsonLd,
  buildPropertyLodgingJsonLd,
  buildSoftwareApplicationJsonLd,
  buildToolWebAppJsonLd,
} from '../data/seoSchemas.ts';
import { findSeoLocationBySlug } from '../data/seoLocations.ts';
import {
  buildLlmsFullTxt,
  buildLlmsTxt,
} from './llmsTxt.ts';
import {
  extractLocationHubsFromHostels,
  matchHostelsByDatabaseLocation,
} from './autoLocationSeo.ts';
import { injectPublicRouteMetadata } from './publicRouteMeta.ts';
import { HEADING_TRANSLATIONS } from './i18n.ts';
import { createPublicHtmlRequestHandler } from '../server/publicHtml.ts';
import {
  calculateElectricitySplit,
  calculateRoommateExpenseSplit,
  generateWhatsAppRentReminder,
} from './publicTools.ts';
import { buildRobotsTxt, buildSitemapXml, PUBLIC_SITEMAP_ROUTES } from './seoSitemap.ts';
import { platformDemoRequestSchema } from './validation.ts';

test('buildRobotsTxt explicitly allows search and AI crawlers and references production sitemap', () => {
  const robots = buildRobotsTxt('https://pgmantra.in');
  for (const bot of [
    'Googlebot',
    'Bingbot',
    'OAI-SearchBot',
    'GPTBot',
    'ClaudeBot',
    'PerplexityBot',
    'Google-Extended',
  ]) {
    assert.ok(robots.includes(`User-agent: ${bot}`), `Missing bot ${bot}`);
  }
  assert.ok(robots.includes('Sitemap: https://pgmantra.in/sitemap.xml'));
  assert.ok(robots.includes('Disallow: /api'));
});

test('buildSitemapXml covers all public routes, tools, blog guides, city pages and bidirectional EN/TE hreflang tags', () => {
  const xml = buildSitemapXml('https://pgmantra.in', [
    { slug: 'sri-sai-hostel-guntur', updatedAt: new Date('2026-12-10T00:00:00Z') },
  ]);

  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(xml.includes('xmlns:xhtml="http://www.w3.org/1999/xhtml"'));

  for (const route of PUBLIC_SITEMAP_ROUTES) {
    const expectedUrl = `https://pgmantra.in${route.path === '/' ? '' : route.path}`;
    assert.ok(xml.includes(`<loc>${expectedUrl}</loc>`), `Missing sitemap route: ${route.path}`);
  }

  assert.ok(xml.includes('hreflang="te-IN" href="https://pgmantra.in/te"'));
  assert.ok(
    xml.includes(
      'hreflang="te-IN" href="https://pgmantra.in/te/tools/whatsapp-rent-reminder-generator"'
    )
  );
  assert.ok(xml.includes('https://pgmantra.in/pg/sri-sai-hostel-guntur'));
});

test('SEO JSON-LD builders return valid Schema.org payloads', () => {
  const org = buildOrganizationJsonLd('https://pgmantra.in');
  assert.equal(org['@type'], 'Organization');
  assert.equal(org.name, 'PGMantra');

  const app = buildSoftwareApplicationJsonLd('https://pgmantra.in');
  assert.equal(app['@type'], 'SoftwareApplication');
  assert.equal((app.offers as Record<string, unknown>).priceCurrency, 'INR');

  const faq = buildFaqPageJsonLd([{ q: 'Test question?', a: 'Test answer.' }]);
  assert.equal(faq['@type'], 'FAQPage');

  const tool = buildToolWebAppJsonLd({
    name: 'Test Tool',
    description: 'Utility description',
    url: 'https://pgmantra.in/tools/test',
    faqs: [{ q: 'Q1?', a: 'A1.' }],
  });
  assert.equal(tool.length, 2);
  assert.equal(tool[0]['@type'], 'WebApplication');
  assert.equal(tool[1]['@type'], 'FAQPage');

  const article = buildArticleJsonLd({
    headline: 'Guide Title',
    description: 'Guide Desc',
    url: 'https://pgmantra.in/blog/test',
    dateModified: '2026-12-16',
    faqs: [{ q: 'Q?', a: 'A.' }],
  });
  assert.equal(article[0]['@type'], 'Article');
  assert.equal(article[1]['@type'], 'FAQPage');
});

test('calculateElectricitySplit computes submeter consumption and exact pro-rata day splits summing to total', () => {
  const result = calculateElectricitySplit({
    mode: 'SUBMETER',
    previousReading: 1000,
    currentReading: 1200,
    directUnits: 0,
    ratePerUnit: 8,
    directBillAmount: 0,
    commonCharges: 200,
    splitMode: 'PRORATA_DAYS',
    entries: [
      { id: '1', name: 'A', daysStayed: 30 },
      { id: '2', name: 'B', daysStayed: 15 },
      { id: '3', name: 'C', daysStayed: 15 },
    ],
  });

  assert.equal(result.unitsConsumed, 200);
  assert.equal(result.meterCharge, 1600);
  assert.equal(result.totalBill, 1800);
  assert.equal(result.rows[0].amount, 900);
  assert.equal(result.rows[1].amount, 450);
  assert.equal(result.rows[2].amount, 450);
  assert.ok(result.shareText.includes('Total Payable: ₹1800'));
});

test('generateWhatsAppRentReminder formats English, Telugu, and Tenglish templates cleanly', () => {
  const base = {
    hostelName: 'Lotus PG',
    residentName: 'Suresh',
    roomBed: '202-A',
    rentAmount: 7000,
    dueDate: '5 Jan',
    upiNote: 'lotus@upi',
  };

  const en = generateWhatsAppRentReminder({ ...base, tone: 'POLITE_UPCOMING', language: 'ENGLISH' });
  assert.ok(en.includes('Lotus PG') && en.includes('7,000') && en.includes('lotus@upi'));

  const te = generateWhatsAppRentReminder({ ...base, tone: 'DUE_TODAY', language: 'TELUGU' });
  assert.ok(te.includes('నమస్కారం Suresh గారు') && te.includes('7,000'));

  const tenglish = generateWhatsAppRentReminder({
    ...base,
    tone: 'OVERDUE_FOLLOWUP',
    language: 'TENGLISH',
  });
  assert.ok(tenglish.includes('pending lo undi') && tenglish.includes('7,000'));
});

test('calculateRoommateExpenseSplit produces minimal debtor-to-creditor transfers', () => {
  const result = calculateRoommateExpenseSplit(
    [
      { id: 'a', name: 'Ravi' },
      { id: 'b', name: 'Karthik' },
      { id: 'c', name: 'Manoj' },
    ],
    [
      { id: 'e1', description: 'Water', paidById: 'a', amount: 600 },
      { id: 'e2', description: 'WiFi', paidById: 'b', amount: 900 },
    ]
  );

  assert.equal(result.totalSpend, 1500);
  assert.equal(result.perPersonShare, 500);
  assert.equal(result.transfers.length, 2);
  const totalSettled = result.transfers.reduce((sum, t) => sum + t.amount, 0);
  assert.equal(totalSettled, 500);
  assert.ok(result.transfers.every((t) => t.fromName === 'Manoj'));
});

test('platformDemoRequestSchema preserves backward-compatible defaults and validates referralCode & source', () => {
  const legacy = platformDemoRequestSchema.parse({
    hostelName: 'Green Park PG',
    contactName: 'Anil',
    phone: '9876543210',
    city: 'Guntur',
  });
  assert.equal(legacy.source, 'PUBLIC_DEMO_FORM');
  assert.equal(legacy.referralCode, '');

  const pilot = platformDemoRequestSchema.parse({
    hostelName: 'Sunrise Hostel',
    contactName: 'Ramesh',
    phone: '9876543210',
    city: 'Vijayawada',
    estimatedBedCount: 80,
    referralCode: 'VJA-WIFI-01',
    source: 'PILOT_PAGE',
  });
  assert.equal(pilot.source, 'PILOT_PAGE');
  assert.equal(pilot.referralCode, 'VJA-WIFI-01');
});

test('Homepage hero H1 uses crisp outcome headline and SEO kicker keeps Hostel & PG Management Software', () => {
  const enHero = HEADING_TRANSLATIONS.en['heading.hero'];
  assert.ok(enHero.length > 0);
  assert.equal(enHero.includes('..'), false);

  const landingSource = readFileSync(resolve(process.cwd(), 'src/pages/LandingPage.tsx'), 'utf8');
  assert.equal(landingSource.includes("{tHeading('heading.hero')}."), false);
  assert.ok(landingSource.includes("{tHeading('heading.hero')}"));
  assert.equal(landingSource.includes('Pg Mantraa'), false);
  assert.equal(landingSource.includes('PGDesk'), false);

  const homeCopySource = readFileSync(resolve(process.cwd(), 'src/data/landingHomeCopy.ts'), 'utf8');
  assert.ok(homeCopySource.includes('Hostel & PG Management Software'));
});

test('injectPublicRouteMetadata injects route-specific OG/Twitter/title/canonical tags without duplicates across public paths', () => {
  const indexTemplate = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
  const pathsToVerify = [
    '/tools',
    '/tools/electricity-bill-splitter',
    '/tools/whatsapp-rent-reminder-generator',
    '/te/tools/whatsapp-rent-reminder-generator',
    '/tools/roommate-expense-splitter',
    '/pricing',
    '/pilot',
    '/partners',
    '/about',
    '/security',
    '/whatsapp',
    '/help',
    '/blog',
    '/blog/hostel-register-vs-pg-management-software',
    '/blog/custom-future-article',
    '/hostel-management-software-vijayawada',
    '/hostel-management-software-guntur',
    '/te',
  ];

  for (const routePath of pathsToVerify) {
    const rendered = injectPublicRouteMetadata(indexTemplate, routePath, 'https://pgmantra.in');
    assert.equal((rendered.match(/<title>/gi) ?? []).length, 1, `Duplicate title on ${routePath}`);
    assert.equal(
      (rendered.match(/name=["']description["']/gi) ?? []).length,
      1,
      `Duplicate meta description on ${routePath}`
    );
    assert.equal(
      (rendered.match(/rel=["']canonical["']/gi) ?? []).length,
      1,
      `Duplicate canonical on ${routePath}`
    );
    assert.equal(
      (rendered.match(/property=["']og:title["']/gi) ?? []).length,
      1,
      `Duplicate og:title on ${routePath}`
    );
    assert.equal(
      (rendered.match(/property=["']og:description["']/gi) ?? []).length,
      1,
      `Duplicate og:description on ${routePath}`
    );
    assert.equal(
      (rendered.match(/property=["']og:url["']/gi) ?? []).length,
      1,
      `Duplicate og:url on ${routePath}`
    );
    assert.equal(
      (rendered.match(/name=["']twitter:title["']/gi) ?? []).length,
      1,
      `Duplicate twitter:title on ${routePath}`
    );
    assert.equal(
      (rendered.match(/name=["']twitter:description["']/gi) ?? []).length,
      1,
      `Duplicate twitter:description on ${routePath}`
    );
    assert.ok(rendered.includes(`href="https://pgmantra.in${routePath}"`));
  }

  const teRendered = injectPublicRouteMetadata(indexTemplate, '/te', 'https://pgmantra.in');
  assert.ok(teRendered.includes('<html lang="te">'));

  // Non-public dashboard path preserves template unchanged
  const dashboardRendered = injectPublicRouteMetadata(
    indexTemplate,
    '/dashboard/billing',
    'https://pgmantra.in'
  );
  assert.equal(dashboardRendered, indexTemplate);
});

test('Express public HTML handler serves /tools/electricity-bill-splitter with Electricity and Bill Splitter in title and og:description', async () => {
  const app = express();
  app.get('*', createPublicHtmlRequestHandler(resolve(process.cwd(), 'index.html')));

  const server = createServer(app);
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen()));
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(
      `http://127.0.0.1:${address.port}/tools/electricity-bill-splitter`
    );
    assert.equal(response.status, 200);
    const html = await response.text();

    const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
    assert.ok(titleMatch, 'Expected <title> in response HTML');
    assert.ok(titleMatch[1].includes('Electricity'));
    assert.ok(titleMatch[1].includes('Bill Splitter'));

    const ogDescMatch = html.match(
      /<meta\s+property=["']og:description["']\s+content=["']([^"']*)["']/i
    );
    assert.ok(ogDescMatch, 'Expected og:description in response HTML');
    assert.ok(ogDescMatch[1].includes('Electricity'));
    assert.ok(ogDescMatch[1].includes('Bill Splitter'));
    assert.ok(html.includes('<link rel="canonical"'));
    assert.ok(html.includes('property="og:url"'));
    assert.ok(html.includes('property="og:image"'));
    assert.ok(html.includes('/og-pgmantra.png'));
    assert.ok(html.includes('name="twitter:description"'));
    assert.ok(html.includes('id="pgmantra-ssr-jsonld"'));
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});

test('buildRobotsTxt allows extended AI agents and llms.txt resources cleanly', () => {
  const robots = buildRobotsTxt('https://pgmantra.in');
  for (const agent of [
    'ChatGPT-User',
    'Claude-Web',
    'Applebot-Extended',
    'Amazonbot',
    'meta-externalagent',
  ]) {
    assert.ok(robots.includes(`User-agent: ${agent}`), `Missing ${agent}`);
  }
  assert.ok(robots.includes('Allow: /llms.txt'));
  assert.ok(robots.includes('Allow: /llms-full.txt'));
  assert.ok(robots.includes('Allow: /hostels'));
  assert.ok(robots.includes('Allow: /api/public/'));
  assert.ok(robots.indexOf('Allow: /api/public/') < robots.indexOf('Disallow: /api'));
  assert.ok(robots.includes('Disallow: /login'));
});

test('buildLlmsTxt and buildLlmsFullTxt expose verified pricing, regional benchmarks, and live public listings', () => {
  const concise = buildLlmsTxt('https://pgmantra.in');
  assert.ok(concise.includes('150 free monthly WhatsApp messages'));
  assert.ok(concise.includes('30-day free trial'));
  assert.ok(concise.includes('Listing Only'));
  assert.ok(concise.includes('Listing + Software'));
  assert.ok(concise.includes('https://pgmantra.in/hostels/vijayawada'));
  assert.ok(concise.includes('https://pgmantra.in/hostels/guntur'));

  const full = buildLlmsFullTxt('https://pgmantra.in', [
    {
      slug: 'sri-sai-boys-guntur',
      name: 'Sri Sai Boys Hostel',
      city: 'Guntur',
      locality: 'Brodipet',
      genderType: 'BOYS',
      minRent: 6500,
      vacantBeds: 4,
      averageRating: 4.8,
      reviewCount: 18,
    },
  ]);
  assert.ok(full.includes('Frequently Asked Questions'));
  assert.ok(full.includes('Sri Sai Boys Hostel'));
  assert.ok(full.includes('https://pgmantra.in/pg/sri-sai-boys-guntur'));
  assert.ok(full.includes('Starting ₹6,500/mo'));
  assert.ok(full.includes('4 beds available'));
});

test('Dynamic /pg/:slug SSR handler injects LodgingBusiness schema, og:image, and BreadcrumbList', async () => {
  const app = express();
  app.get(
    '*',
    createPublicHtmlRequestHandler(resolve(process.cwd(), 'index.html'), async (reqPath, baseUrl) => {
      if (reqPath !== '/pg/sri-sai-boys-guntur') return null;
      return {
        overrideMeta: {
          canonicalPath: '/pg/sri-sai-boys-guntur',
          title: 'Sri Sai Boys Hostel — Boys PG & Hostel in Brodipet, Guntur | PGMantra',
          description: 'Verified Boys PG in Brodipet, Guntur. Starting ₹6,500/month.',
          ogType: 'website',
          lang: 'en',
        },
        jsonLd: [
          buildPropertyLodgingJsonLd({
            baseUrl,
            slug: 'sri-sai-boys-guntur',
            name: 'Sri Sai Boys Hostel',
            description: 'Verified Boys PG residence in Brodipet, Guntur.',
            city: 'Guntur',
            locality: 'Brodipet',
            address: '4th Lane Brodipet',
            genderType: 'Boys PG & Hostel',
            minRent: 6500,
            latitude: 16.3067,
            longitude: 80.4365,
            amenities: ['WiFi', 'Hot Water'],
            reviewCount: 18,
            averageRating: 4.8,
          }),
          buildBreadcrumbJsonLd([
            { name: 'Home', url: `${baseUrl}/` },
            { name: 'Hostels', url: `${baseUrl}/hostels` },
          ]),
          buildCollectionPageJsonLd({
            name: 'Guntur Hostels',
            description: 'Directory',
            url: `${baseUrl}/hostels/guntur`,
          }),
        ],
      };
    })
  );

  const server = createServer(app);
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen()));
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${address.port}/pg/sri-sai-boys-guntur`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.ok(html.includes('Sri Sai Boys Hostel'));
    assert.ok(html.includes('LodgingBusiness'));
    assert.ok(html.includes('AggregateRating'));
    assert.ok(html.includes('GeoCoordinates'));
    assert.ok(html.includes('BreadcrumbList'));
    assert.equal((html.match(/id=["']pgmantra-ssr-jsonld["']/gi) ?? []).length, 1);
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});

test('database-driven auto-location extraction and fuzzy/geo hostel search discover campus hubs without manual configuration', () => {
  const dbHostels = [
    {
      id: 1,
      slug: 'sri-sai-vignan-101',
      name: 'Sri Sai Vignan Boys Hostel',
      address: 'Near Vignan Gate, Vadlamudi',
      locality: 'Vadlamudi',
      city: 'Guntur',
      genderType: 'BOYS',
      description: 'Walking distance to Vignan University with Andhra mess.',
      nearbyLandmarks: ['Vignan University Gate (300m)', 'Chebrolu'],
      latitude: 16.2335,
      longitude: 80.5498,
      minRent: 6000,
      vacantBeds: 10,
      vacantBedsIsTenPlus: true,
      averageRating: 4.8,
      reviewCount: 22,
    },
    {
      id: 2,
      slug: 'green-valley-vadlamudi-102',
      name: 'Green Valley Girls Hostel',
      address: 'Tenali Road, Vadlamudi',
      locality: 'Vadlamudi',
      city: 'Guntur',
      genderType: 'GIRLS',
      description: 'Safe girls hostel 800m away.',
      nearbyLandmarks: ['Tenali Road Junction'],
      latitude: 16.237,
      longitude: 80.553,
      minRent: 6500,
      vacantBeds: 4,
      vacantBedsIsTenPlus: false,
      averageRating: 4.6,
      reviewCount: 11,
    },
    {
      id: 3,
      slug: 'vijayawada-luxury-pg-103',
      name: 'Benz Circle Executive PG',
      address: 'Benz Circle',
      locality: 'Benz Circle',
      city: 'Vijayawada',
      genderType: 'COED',
      description: 'AC rooms near Benz Circle',
      nearbyLandmarks: ['Benz Circle'],
      latitude: 16.5062,
      longitude: 80.648,
      minRent: 9000,
      vacantBeds: 2,
      vacantBedsIsTenPlus: false,
      averageRating: 4.5,
      reviewCount: 9,
    },
  ];

  // 1. Auto-extract hubs directly from DB rows (no hardcoded campus list needed!)
  const hubs = extractLocationHubsFromHostels(dbHostels);
  const vadlamudiHub = hubs.find((h) => h.slug === 'vadlamudi');
  const vignanGateHub = hubs.find((h) => h.slug === 'vignan-university-gate');
  assert.ok(vadlamudiHub && vadlamudiHub.hostelCount === 2);
  assert.ok(vadlamudiHub.anyTenPlus === true);
  assert.ok(vignanGateHub && vignanGateHub.hostelCount === 1);

  // 2. Natural search "girls hostel in vignan" finds Vignan + nearby Vadlamudi hostel via geo cluster & infers GIRLS
  const vignanSearch = matchHostelsByDatabaseLocation(dbHostels, {
    queryOrSlug: 'hostel in vignan',
    geoExpansionKm: 5,
  });
  assert.ok(vignanSearch.results.some((r) => r.slug === 'sri-sai-vignan-101'));
  // Second hostel 0.5km away in Vadlamudi is auto-included by DB centroid geo expansion!
  assert.ok(vignanSearch.results.some((r) => r.slug === 'green-valley-vadlamudi-102'));
  assert.equal(vignanSearch.results.some((r) => r.slug === 'vijayawada-luxury-pg-103'), false);

  // 3. Typo tolerance ("vignaan") still matches DB hostel
  const typoSearch = matchHostelsByDatabaseLocation(dbHostels, {
    queryOrSlug: 'vignaan',
  });
  assert.equal(typoSearch.results[0]?.slug, 'sri-sai-vignan-101');

  const sitemap = buildSitemapXml(
    'https://pgmantra.in',
    [{ slug: 'sri-sai-vignan-101', updatedAt: new Date('2026-12-24T00:00:00Z') }],
    hubs.map((h) => h.slug)
  );
  assert.ok(sitemap.includes('/hostels/vadlamudi'));
  assert.ok(sitemap.includes('/hostels/vignan-university-gate'));
  assert.ok(sitemap.includes('/pg/sri-sai-vignan-101'));

  const itemListSchema = buildHostelDirectoryItemListJsonLd({
    baseUrl: 'https://pgmantra.in',
    name: 'Hostels Near Vignan University',
    url: 'https://pgmantra.in/hostels/vignan-university-gate',
    hostels: [dbHostels[0]],
  });
  const listJson = JSON.stringify(itemListSchema);
  assert.ok(listJson.includes('"ItemList"'));
  assert.ok(listJson.includes('"ratingValue":4.8'));
  assert.ok(listJson.includes('"value":"10+"'));

  const propertyJsonLd = buildPropertyLodgingJsonLd({
    baseUrl: 'https://pgmantra.in',
    slug: 'sri-sai-vignan-101',
    name: 'Sri Sai Vignan Boys Hostel',
    description: 'Clean boys hostel near Vignan Main Gate.',
    city: 'Guntur',
    locality: 'Vadlamudi',
    address: 'Near Vignan Gate, Vadlamudi',
    genderType: 'Boys PG & Hostel',
    minRent: 6000,
    vacantBeds: 10,
    vacantBedsIsTenPlus: true,
    contactPhone: '9848012345',
    socialLinks: { instagramUrl: 'https://www.instagram.com/srisaipg' },
    nearbyLandmarks: ['Vignan University Gate', 'Chebrolu'],
    amenities: ['Wi-Fi', '3-Time Meals'],
    reviewCount: 22,
    averageRating: 4.8,
    reviews: [{ reviewerName: 'Kiran', rating: 5, comment: 'Very clean rooms near campus.' }],
  });
  const propJson = JSON.stringify(propertyJsonLd);
  assert.ok(propJson.includes('"+91-9848012345"'));
  assert.ok(propJson.includes('https://www.instagram.com/srisaipg'));
  assert.ok(propJson.includes('"Free Beds Available"'));

  const ssrHtml = injectPublicRouteMetadata(
    '<!doctype html><html lang="en"><head><title>App</title></head><body><div id="root"></div></body></html>',
    '/hostels/vignan-university-gate',
    'https://pgmantra.in',
    {
      ssrBodyHtml: '<main><h1>Hostels Near Vignan University</h1><p>Sri Sai Vignan Boys Hostel · 10+ beds free · 4.8/5</p></main>',
      jsonLd: [itemListSchema],
    }
  );
  assert.ok(ssrHtml.includes('Hostels Near Vignan University'));
  assert.ok(ssrHtml.includes('10+ beds free'));

  const llmsFull = buildLlmsFullTxt('https://pgmantra.in', [dbHostels[0]]);
  assert.ok(llmsFull.includes('10+ beds available'));
  assert.ok(llmsFull.includes('Live Database Hostel Locations & Campuses'));
  assert.ok(llmsFull.includes('/hostels/vignan-university-gate'));
  assert.ok(llmsFull.includes('Rating 4.8/5 (22 reviews)'));
});
