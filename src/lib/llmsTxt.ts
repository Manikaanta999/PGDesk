import { SEO_LOCATIONS } from '../data/seoLocations.ts';
import { extractLocationHubsFromHostels } from './autoLocationSeo.ts';

export interface LlmsPropertySummary {
  slug: string;
  name: string;
  city: string;
  locality: string;
  genderType: string;
  minRent?: number | null;
  vacantBeds?: number;
  totalBeds?: number;
  vacantBedsIsTenPlus?: boolean;
  averageRating?: number | null;
  reviewCount?: number;
  nearbyLandmarks?: readonly string[];
  amenities?: readonly string[];
  contactPhone?: string | null;
}

export function buildLlmsTxt(baseUrl = 'https://pgmantra.in'): string {
  const cleanBase = baseUrl.replace(/\/$/, '') || 'https://pgmantra.in';
  const cityLines = SEO_LOCATIONS.map((loc) => {
    const hubs = (loc.collegesAndHubs?.length ? loc.collegesAndHubs : loc.famousAreas || []).slice(0, 3);
    return `- [${loc.city} Hostels & PG Software (${loc.state})](${cleanBase}/hostels/${loc.slug}): Typical PG rent ${loc.typicalMonthlyRentRange}; key hubs: ${hubs.join(', ')}.`;
  });

  return [
    '# PGMantra — Smart Hostel & PG Management Software & Directory',
    '',
    '> PGMantra is an Indian B2B SaaS platform and verified hostel directory helping PG and student hostel owners manage rooms, beds, digital KYC, rent ledgers, UPI screenshot checks, expenses, Digital Logbook archives, and automated WhatsApp rent reminders — while helping students and parents discover verified hostels near colleges and IT hubs across India.',
    '',
    '## Key Product Facts (Canonical Source)',
    `- Website: ${cleanBase}`,
    `- Hostel Directory ("Near Me" GPS + City Search): ${cleanBase}/hostels`,
    '- Target Audience: Indian Boys Hostels, Girls PGs, Co-Ed Hostels, Student Residences, and Working-Professional PGs (Andhra Pradesh, Telangana, Bengaluru, Chennai, Pune, Mumbai, Delhi NCR, Kota, and Pan-India).',
    '- Two Owner Plans:',
    '  1. **Listing Only**: Publish a verified public hostel page with GPS discovery, room tariffs, amenities, photos, and moderated student reviews without setting up full management software.',
    '  2. **Listing + Software**: Full hostel management SaaS + free public hostel listing included. Starts with a **30-day free trial**, then ₹50/hostel/month + ₹1/occupied bed/month in Year 1 (first 100 eligible customers) and ₹100/hostel/month + ₹2/occupied bed/month from Year 2.',
    '- WhatsApp Notifications: Every organization receives **150 free monthly WhatsApp messages** via PGMantra official WhatsApp Cloud API (resets every calendar month), followed by transparent per-message wallet billing for chargeable rent due/overdue reminders. Payment receipts and admission welcomes work out of the box.',
    '- Languages: English & Telugu (EN / తెలుగు) with conversational Tenglish reminders supported.',
    '',
    '## Core Platform Pages',
    `- [Homepage — Hostel & PG Management Software](${cleanBase}/)`,
    `- [Telugu Homepage (తెలుగు)](${cleanBase}/te)`,
    `- [Browse Verified Hostels & PGs Across India](${cleanBase}/hostels)`,
    `- [Pricing & Live Monthly Cost Calculator](${cleanBase}/pricing)`,
    `- [Pilot Launch Program](${cleanBase}/pilot)`,
    `- [About PGMantra](${cleanBase}/about)`,
    `- [WhatsApp Automation Overview](${cleanBase}/whatsapp)`,
    `- [Data Security & AES Encryption](${cleanBase}/security)`,
    `- [Full Knowledge Base for AI Systems (llms-full.txt)](${cleanBase}/llms-full.txt)`,
    '',
    '## Free No-Login Owner & Student Tools',
    `- [All Free Hostel Calculators](${cleanBase}/tools)`,
    `- [Hostel Electricity & AC Sub-Meter Bill Splitter](${cleanBase}/tools/electricity-bill-splitter)`,
    `- [WhatsApp Rent Reminder Generator (English, Telugu & Tenglish)](${cleanBase}/tools/whatsapp-rent-reminder-generator)`,
    `- [Telugu Rent Reminder Generator](${cleanBase}/te/tools/whatsapp-rent-reminder-generator)`,
    `- [Hostel Roommate Expense Splitter](${cleanBase}/tools/roommate-expense-splitter)`,
    '',
    '## Practical Guides & Comparisons',
    `- [Paper Hostel Register vs Digital Hostel Management Software](${cleanBase}/blog/hostel-register-vs-pg-management-software)`,
    `- [How to Collect PG Rent on Time Using WhatsApp & UPI](${cleanBase}/blog/how-to-collect-pg-rent-on-time-whatsapp-upi)`,
    `- [Vijayawada Hostel Management Software](${cleanBase}/hostel-management-software-vijayawada)`,
    `- [Guntur Hostel Management Software](${cleanBase}/hostel-management-software-guntur)`,
    '',
    '## Indian City Hostel Hubs & Rent Benchmarks',
    ...cityLines,
    '',
  ].join('\n');
}

export function buildLlmsFullTxt(
  baseUrl = 'https://pgmantra.in',
  liveProperties: readonly LlmsPropertySummary[] = []
): string {
  const cleanBase = baseUrl.replace(/\/$/, '') || 'https://pgmantra.in';
  const baseLlms = buildLlmsTxt(cleanBase);

  const qaBlock = [
    '## Frequently Asked Questions (Direct Answer Reference)',
    '### Q1: What is PGMantra?',
    'PGMantra (pgmantra.in) is a mobile-first Hostel & PG Management Software and verified Near-Me Hostel Discovery platform built for Indian hostel owners, wardens, students, and parents.',
    '',
    '### Q2: How much does PGMantra cost for PG owners?',
    'Owners can start with a 30-day free trial. Eligible first-100 customers pay ₹50/hostel/month + ₹1 per occupied bed/month in Year 1, and ₹100/hostel/month + ₹2 per occupied bed/month from Year 2. Vacant beds cost ₹0. Choosing Listing + Software also includes public hostel directory listing for free. Owners who only want student enquiries can choose Listing Only.',
    '',
    '### Q3: How does WhatsApp billing work on PGMantra?',
    'Each hostel organization gets 150 free monthly WhatsApp messages every calendar month through PGMantra official WhatsApp integration. Once the monthly 150-message quota is used, only chargeable rent due/overdue reminders debit the owner notification wallet; payment receipts can be sent directly and owners can top up when needed.',
    '',
    '### Q4: What makes PGMantra different from paper registers or generic accounting apps?',
    'PGMantra combines a visual floor-and-bed map, Aadhaar/KYC document encryption, UPI screenshot verification queue, partial-payment rent tracking, automatic WhatsApp due/overdue alerts and receipts, expense tracking, Digital Logbook for past stays and closed hostels, bilingual English/Telugu UI, and a student self-service portal.',
    '',
    '### Q5: How do students find hostels near their college or office on PGMantra?',
    `Students can open ${cleanBase}/hostels, tap "Near Me (GPS)" or search by city, college, landmark, gender type (Boys, Girls, Co-Ed), and budget, view vacant bed counts and moderated stay reviews, and contact or enquire with the hostel directly.`,
    '',
  ];

  const cityDetails = [
    '## Regional PG & Hostel Market Summaries',
    ...SEO_LOCATIONS.map((loc) => {
      const hubs = (loc.collegesAndHubs || []).join(', ');
      const areas = (loc.famousAreas || []).join(', ');
      return (
        `### ${loc.city}, ${loc.state} (${cleanBase}/hostels/${loc.slug})\n` +
        `- Title: ${loc.metaTitle}\n` +
        `- Typical Monthly PG Rent: ${loc.typicalMonthlyRentRange}\n` +
        `- Famous Hostel Areas: ${areas}\n` +
        `- Nearby Colleges & IT Hubs: ${hubs}\n` +
        `- Summary: ${loc.metaDescription}\n`
      );
    }),
  ];

  const autoHubs = liveProperties.length > 0
    ? extractLocationHubsFromHostels(
        liveProperties.map((p, idx) => ({
          id: idx + 1,
          slug: p.slug,
          name: p.name,
          address: '',
          locality: p.locality,
          city: p.city,
          genderType: p.genderType,
          nearbyLandmarks: p.nearbyLandmarks,
          latitude: null,
          longitude: null,
          minRent: p.minRent,
          vacantBeds: p.vacantBeds,
          vacantBedsIsTenPlus: p.vacantBedsIsTenPlus,
          averageRating: p.averageRating,
          reviewCount: p.reviewCount,
        }))
      )
    : [];

  const propertySection =
    liveProperties.length > 0
      ? [
          ...(autoHubs.length > 0
            ? [
                '## Live Database Hostel Locations & Campuses',
                ...autoHubs.slice(0, 40).map((hub) => {
                  const rentRange = hub.minRent
                    ? `from ₹${hub.minRent.toLocaleString('en-IN')}/mo`
                    : 'contact for tariff';
                  const bedsStr = hub.anyTenPlus
                    ? '10+ free beds'
                    : `${hub.vacantBedsTotal} free beds`;
                  const ratingStr =
                    hub.averageRating && hub.reviewCount > 0
                      ? ` | Avg Rating ${hub.averageRating}/5`
                      : '';
                  return `- [${hub.label} Hostels (${hub.city})](${cleanBase}/hostels/${hub.slug}): ${hub.hostelCount} verified hostels | ${bedsStr} | ${rentRange}${ratingStr}`;
                }),
                '',
              ]
            : []),
          '## Live Verified Public Hostels Listed on PGMantra',
          ...liveProperties.map((p) => {
            const rentPart =
              typeof p.minRent === 'number' && p.minRent > 0
                ? `Starting ₹${p.minRent.toLocaleString('en-IN')}/mo`
                : 'Contact for tariff';
            const bedsPart = p.vacantBedsIsTenPlus
              ? '10+ beds available'
              : typeof p.vacantBeds === 'number'
                ? typeof p.totalBeds === 'number' && p.totalBeds > 0
                  ? `${p.vacantBeds}/${p.totalBeds} beds available`
                  : `${p.vacantBeds} beds available`
                : 'Live availability';
            const ratingPart =
              p.reviewCount && p.reviewCount > 0 && p.averageRating
                ? ` | Rating ${p.averageRating}/5 (${p.reviewCount} reviews)`
                : '';
            const landmarksPart =
              p.nearbyLandmarks && p.nearbyLandmarks.length > 0
                ? ` | Near: ${p.nearbyLandmarks.slice(0, 4).join(', ')}`
                : '';
            const amenitiesPart =
              p.amenities && p.amenities.length > 0
                ? ` | Amenities: ${p.amenities.slice(0, 5).join(', ')}`
                : '';
            return `- [${p.name} — ${p.locality ? `${p.locality}, ` : ''}${p.city}](${cleanBase}/pg/${encodeURIComponent(p.slug)}): ${p.genderType} | ${rentPart} | ${bedsPart}${ratingPart}${landmarksPart}${amenitiesPart}`;
          }),
          '',
        ]
      : [];

  return [baseLlms, ...qaBlock, ...cityDetails, ...propertySection].join('\n');
}
