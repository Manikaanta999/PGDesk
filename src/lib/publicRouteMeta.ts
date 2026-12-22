import { findSeoLocationBySlug } from '../data/seoLocations.ts';

export interface PublicRouteMeta {
  canonicalPath: string;
  title: string;
  description: string;
  ogType: 'website' | 'article';
  lang: 'en' | 'te';
}

const STATIC_PUBLIC_ROUTE_META: Record<string, PublicRouteMeta> = {
  '/': {
    canonicalPath: '/',
    title: 'PGMantra — Smart Hostel & PG Management Software + Hostel Directory across India',
    description:
      'Manage beds, student KYC, Cash/UPI rent receipts, expenses, complaints, and WhatsApp reminders in one simple app. Built for Boys & Girls hostels in Guntur, Vijayawada, AP, TS & across India.',
    ogType: 'website',
    lang: 'en',
  },
  '/tools': {
    canonicalPath: '/tools',
    title:
      'Free Hostel & PG Tools — Electricity Splitter, Rent Reminder & Roommate Calculator | PGMantra',
    description:
      'Zero-login tools for hostel owners and PG residents: Electricity & AC Bill Splitter, English & Telugu WhatsApp Rent Reminder Generator, and Roommate Expense Splitter.',
    ogType: 'website',
    lang: 'en',
  },
  '/tools/electricity-bill-splitter': {
    canonicalPath: '/tools/electricity-bill-splitter',
    title:
      'Hostel Electricity & AC Bill Splitter Calculator — Free Sub-Meter Split Tool | PGMantra',
    description:
      'Free Hostel Electricity Bill Splitter calculator to split room sub-meter units, AC and common power charges, equal or pro-rata stay days, and share itemized bills on WhatsApp.',
    ogType: 'website',
    lang: 'en',
  },
  '/tools/whatsapp-rent-reminder-generator': {
    canonicalPath: '/tools/whatsapp-rent-reminder-generator',
    title: 'WhatsApp PG & Hostel Rent Reminder Generator (English & Telugu) | PGMantra',
    description:
      'Generate ready-to-send WhatsApp PG and hostel rent reminders in English, Telugu, and Tenglish for upcoming, due-today, and overdue payments with your UPI note.',
    ogType: 'website',
    lang: 'en',
  },
  '/te/tools/whatsapp-rent-reminder-generator': {
    canonicalPath: '/te/tools/whatsapp-rent-reminder-generator',
    title: 'WhatsApp PG & Hostel Rent Reminder Generator (English & Telugu) | PGMantra',
    description:
      'Generate ready-to-send WhatsApp PG and hostel rent reminders in English, Telugu, and Tenglish for upcoming, due-today, and overdue payments with your UPI note.',
    ogType: 'website',
    lang: 'te',
  },
  '/tools/roommate-expense-splitter': {
    canonicalPath: '/tools/roommate-expense-splitter',
    title: 'Hostel & PG Roommate Expense Splitter Calculator — Who Owes Whom | PGMantra',
    description:
      'Split hostel roommate expenses, water cans, Wi-Fi, and shared groceries fairly. Calculate minimal who-owes-whom UPI transfers and share directly on WhatsApp.',
    ogType: 'website',
    lang: 'en',
  },
  '/pricing': {
    canonicalPath: '/pricing',
    title: 'PGMantra Pricing — Hostel & PG Management Software (₹1/Bed) | PGMantra',
    description:
      'Transparent Indian hostel & PG management software pricing: 30-day free trial, then ₹50/hostel + ₹1 per occupied bed/month with pay-as-you-go WhatsApp wallet credits.',
    ogType: 'website',
    lang: 'en',
  },
  '/pilot': {
    canonicalPath: '/pilot',
    title: 'Free 30-Day Pilot — PGMantra Hostel & PG Management Software',
    description:
      'Free Setup + 30-Day Pilot for the First 15 Hostels in Guntur & Vijayawada. Our onboarding team imports all your tenants and rooms in 30 minutes.',
    ogType: 'website',
    lang: 'en',
  },
  '/partners': {
    canonicalPath: '/partners',
    title: 'Local Vendor Referral Program — PGMantra Hostel & PG Management Software',
    description:
      'Wi-Fi providers, RO water suppliers, CCTV installers, mattress dealers, and catering vendors across AP & TS: partner with PGMantra Hostel & PG Management Software.',
    ogType: 'website',
    lang: 'en',
  },
  '/about': {
    canonicalPath: '/about',
    title: 'About PGMantra — Hostel & PG Management Software',
    description:
      'PGMantra helps hostel and PG owners manage tenants, rooms, rent payments, expenses and daily operations from one simple platform.',
    ogType: 'website',
    lang: 'en',
  },
  '/security': {
    canonicalPath: '/security',
    title: 'Security & Data Privacy — PGMantra Hostel & PG Management Software',
    description:
      'How PGMantra keeps student ID proofs, mobile numbers, rent payment proofs, and owner workspaces private with server-side encryption and isolated hostel access.',
    ogType: 'website',
    lang: 'en',
  },
  '/whatsapp': {
    canonicalPath: '/whatsapp',
    title: 'Automated WhatsApp Rent Reminders & Receipts — PGMantra',
    description:
      'Learn how PGMantra sends automated room welcome alerts, polite rent reminders, and payment receipts with 150 free monthly messages per hostel.',
    ogType: 'website',
    lang: 'en',
  },
  '/help': {
    canonicalPath: '/help',
    title: 'Help & Common Questions — PGMantra Hostel & PG Management Software',
    description:
      'Answers to common questions from hostel owners, branch wardens, and residents about PGMantra pricing, WhatsApp alerts, UPI receipts, and privacy.',
    ogType: 'website',
    lang: 'en',
  },
  '/blog': {
    canonicalPath: '/blog',
    title: 'Hostel & PG Management Software Guides — PGMantra Owner Playbooks',
    description:
      'Practical guides for Indian PG and hostel owners: replacing paper registers, automating WhatsApp & UPI rent collection, electricity splits, and GST receipts.',
    ogType: 'website',
    lang: 'en',
  },
  '/blog/hostel-register-vs-pg-management-software': {
    canonicalPath: '/blog/hostel-register-vs-pg-management-software',
    title: 'Paper Hostel Register vs Digital Hostel & PG Management Software — PGMantra Guide',
    description:
      'Side-by-side comparison of manual hostel notebooks, Excel sheets, and dedicated Hostel & PG Management Software for Indian PG owners in 2026.',
    ogType: 'article',
    lang: 'en',
  },
  '/blog/how-to-collect-pg-rent-on-time-whatsapp-upi': {
    canonicalPath: '/blog/how-to-collect-pg-rent-on-time-whatsapp-upi',
    title:
      'How to Collect PG Rent on Time with WhatsApp & UPI — Hostel & PG Management Software Guide',
    description:
      'A practical workflow for Indian hostel and PG owners to automate rent reminders, verify UPI screenshots, and issue instant PDF receipts without chasing tenants.',
    ogType: 'article',
    lang: 'en',
  },
  '/hostel-management-software-vijayawada': {
    canonicalPath: '/hostel-management-software-vijayawada',
    title: 'Hostel & PG Management Software in Vijayawada — PGMantra',
    description:
      'Built for Vijayawada boys and girls hostel owners near Benz Circle, Patamata, and Moghalrajpuram. Digitize beds, UPI rent proofs, KYC & WhatsApp reminders.',
    ogType: 'website',
    lang: 'en',
  },
  '/hostel-management-software-guntur': {
    canonicalPath: '/hostel-management-software-guntur',
    title: 'Hostel & PG Management Software in Guntur — PGMantra',
    description:
      'Digital Hostel & PG Management Software for Guntur boys and girls hostels in Brodipet, Arundelpet & Lakshmipuram. Free 30-day pilot with full setup.',
    ogType: 'website',
    lang: 'en',
  },
  '/te': {
    canonicalPath: '/te',
    title: 'PGMantra తెలుగు — Hostel & PG Management Software (ఆంధ్రప్రదేశ్ & తెలంగాణ)',
    description:
      'గుంటూరు, విజయవాడ, హైదరాబాద్ మరియు తెలుగు రాష్ట్రాల హాస్టల్ & పీజీ ఓనర్ల కోసం సులభమైన బెడ్, అద్దె, KYC మరియు WhatsApp రిమైండర్ యాప్.',
    ogType: 'website',
    lang: 'te',
  },
  '/hostels': {
    canonicalPath: '/hostels',
    title: 'Verified Hostels & PGs Directory across India — PGMantra',
    description:
      'Find verified Boys, Girls & Co-Ed hostels with live vacant beds across Guntur, Vijayawada, Vizag, Tirupati, Hyderabad, Bengaluru, Pune & Delhi NCR.',
    ogType: 'website',
    lang: 'en',
  },
  '/contact': {
    canonicalPath: '/contact',
    title: 'Contact PGMantra — Support & Hostel Onboarding',
    description:
      'Contact the PGMantra support team or request a guided onboarding demo for your PG or student hostel.',
    ogType: 'website',
    lang: 'en',
  },
  '/privacy': {
    canonicalPath: '/privacy',
    title: 'Privacy Policy — PGMantra',
    description:
      'Read how PGMantra secures student KYC documents, resident details, and hostel financial data.',
    ogType: 'website',
    lang: 'en',
  },
  '/terms': {
    canonicalPath: '/terms',
    title: 'Terms & Conditions — PGMantra',
    description: 'Terms of use for PGMantra hostel management portal and resident services.',
    ogType: 'website',
    lang: 'en',
  },
};

export function normalizePublicPath(requestPath: string): string {
  const cleanPath = new URL(requestPath || '/', 'https://pgmantra.in').pathname;
  if (cleanPath === '/' || cleanPath === '') return '/';
  return cleanPath.replace(/\/+$/, '') || '/';
}

export function getPublicRouteMeta(requestPath: string): PublicRouteMeta | null {
  const normalized = normalizePublicPath(requestPath);
  if (Object.prototype.hasOwnProperty.call(STATIC_PUBLIC_ROUTE_META, normalized)) {
    return STATIC_PUBLIC_ROUTE_META[normalized];
  }

  if (normalized.startsWith('/blog/')) {
    return {
      canonicalPath: normalized,
      title: 'Hostel & PG Management Software Guide | PGMantra',
      description:
        'Practical playbooks for Indian hostel & PG owners covering digital bed registers, UPI rent receipts, electricity splits, and WhatsApp reminders.',
      ogType: 'article',
      lang: 'en',
    };
  }

  if (normalized.startsWith('/hostels/')) {
    const slug = normalized.slice('/hostels/'.length).split('/')[0];
    const location = findSeoLocationBySlug(slug);
    if (location) {
      return {
        canonicalPath: `/hostels/${location.slug}`,
        title: location.metaTitle,
        description: location.metaDescription,
        ogType: 'website',
        lang: 'en',
      };
    }
  }

  return null;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function upsertHeadTag(
  headHtml: string,
  pattern: RegExp,
  replacementTag: string
): string {
  if (pattern.test(headHtml)) {
    return headHtml.replace(pattern, () => replacementTag);
  }
  return headHtml.replace(/<\/head>/i, `  ${replacementTag}\n  </head>`);
}

export function injectPublicRouteMetadata(
  htmlTemplate: string,
  requestPath: string,
  baseUrl = 'https://pgmantra.in'
): string {
  const meta = getPublicRouteMeta(requestPath);
  if (!meta) return htmlTemplate;

  const cleanBase = baseUrl.replace(/\/+$/, '') || 'https://pgmantra.in';
  const canonicalUrl = `${cleanBase}${meta.canonicalPath === '/' ? '/' : meta.canonicalPath}`;
  const safeTitle = escapeHtml(meta.title);
  const safeDescription = escapeHtml(meta.description);
  const safeCanonicalUrl = escapeHtml(canonicalUrl);
  const safeOgType = escapeHtml(meta.ogType);

  let updatedHtml = htmlTemplate.replace(
    /<html\b([^>]*)\blang="[^"]*"([^>]*)>/i,
    `<html$1lang="${meta.lang}"$2>`
  );

  updatedHtml = upsertHeadTag(
    updatedHtml,
    /<title>[\s\S]*?<\/title>/i,
    `<title>${safeTitle}</title>`
  );
  updatedHtml = upsertHeadTag(
    updatedHtml,
    /<meta\b[^>]*\bname=["']description["'][^>]*\/?>/i,
    `<meta name="description" content="${safeDescription}" />`
  );
  updatedHtml = upsertHeadTag(
    updatedHtml,
    /<link\b[^>]*\brel=["']canonical["'][^>]*\/?>/i,
    `<link rel="canonical" href="${safeCanonicalUrl}" />`
  );
  updatedHtml = upsertHeadTag(
    updatedHtml,
    /<meta\b[^>]*\bproperty=["']og:site_name["'][^>]*\/?>/i,
    `<meta property="og:site_name" content="PGMantra" />`
  );
  updatedHtml = upsertHeadTag(
    updatedHtml,
    /<meta\b[^>]*\bproperty=["']og:title["'][^>]*\/?>/i,
    `<meta property="og:title" content="${safeTitle}" />`
  );
  updatedHtml = upsertHeadTag(
    updatedHtml,
    /<meta\b[^>]*\bproperty=["']og:description["'][^>]*\/?>/i,
    `<meta property="og:description" content="${safeDescription}" />`
  );
  updatedHtml = upsertHeadTag(
    updatedHtml,
    /<meta\b[^>]*\bproperty=["']og:type["'][^>]*\/?>/i,
    `<meta property="og:type" content="${safeOgType}" />`
  );
  updatedHtml = upsertHeadTag(
    updatedHtml,
    /<meta\b[^>]*\bproperty=["']og:url["'][^>]*\/?>/i,
    `<meta property="og:url" content="${safeCanonicalUrl}" />`
  );
  updatedHtml = upsertHeadTag(
    updatedHtml,
    /<meta\b[^>]*\bname=["']twitter:card["'][^>]*\/?>/i,
    `<meta name="twitter:card" content="summary_large_image" />`
  );
  updatedHtml = upsertHeadTag(
    updatedHtml,
    /<meta\b[^>]*\bname=["']twitter:title["'][^>]*\/?>/i,
    `<meta name="twitter:title" content="${safeTitle}" />`
  );
  updatedHtml = upsertHeadTag(
    updatedHtml,
    /<meta\b[^>]*\bname=["']twitter:description["'][^>]*\/?>/i,
    `<meta name="twitter:description" content="${safeDescription}" />`
  );

  return updatedHtml;
}
