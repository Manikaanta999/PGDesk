export interface FaqEntry {
  q: string;
  a: string;
}

export function buildOrganizationJsonLd(baseUrl = 'https://pgmantra.in'): Record<string, unknown> {
  const cleanBase = baseUrl.replace(/\/$/, '');
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'PGMantra',
    url: cleanBase,
    logo: `${cleanBase}/icon.svg`,
    areaServed: 'India',
    contactPoint: {
      '@type': 'ContactPoint',
      contactType: 'customer support',
      areaServed: 'IN',
      availableLanguage: ['English', 'Telugu'],
      url: `${cleanBase}/contact`,
    },
  };
}

export function buildSoftwareApplicationJsonLd(
  baseUrl = 'https://pgmantra.in'
): Record<string, unknown> {
  const cleanBase = baseUrl.replace(/\/$/, '');
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'PGMantra',
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web, Android, iOS',
    url: cleanBase,
    description:
      'PGMantra Hostel & PG Management Software for bed inventory, digital KYC, Cash/UPI rent receipts, expenses, digital logbook, complaints, and WhatsApp rent reminders across India.',
    areaServed: 'India',
    offers: {
      '@type': 'Offer',
      price: '50',
      priceCurrency: 'INR',
      description: '₹50/hostel + ₹1/occupied bed/month with 30-day free trial',
    },
    featureList: [
      'Live room & floor bed availability map',
      'Encrypted student KYC & tenant onboarding',
      'Monthly rent invoicing, partial payments & sequential PDF receipts',
      'UPI payment proof verification & reversal audit',
      'Automated WhatsApp & email rent reminders',
      'Digital Logbook for historical stays & archived hostels',
      'Hostel expense ledger & monthly profit summary',
      'Dedicated student self-service portal',
    ],
  };
}

export function buildFaqPageJsonLd(faqs: readonly FaqEntry[]): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.a,
      },
    })),
  };
}

export function buildToolWebAppJsonLd(params: {
  name: string;
  description: string;
  url: string;
  faqs: readonly FaqEntry[];
}): Array<Record<string, unknown>> {
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'WebApplication',
      name: params.name,
      applicationCategory: 'UtilityApplication',
      operatingSystem: 'Web, Android, iOS',
      url: params.url,
      description: params.description,
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'INR',
      },
    },
    buildFaqPageJsonLd(params.faqs),
  ];
}

export function buildArticleJsonLd(params: {
  headline: string;
  description: string;
  url: string;
  dateModified: string;
  faqs: readonly FaqEntry[];
}): Array<Record<string, unknown>> {
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: params.headline,
      description: params.description,
      url: params.url,
      dateModified: params.dateModified,
      author: {
        '@type': 'Organization',
        name: 'PGMantra',
        url: 'https://pgmantra.in',
      },
      publisher: {
        '@type': 'Organization',
        name: 'PGMantra',
        url: 'https://pgmantra.in',
      },
    },
    buildFaqPageJsonLd(params.faqs),
  ];
}
