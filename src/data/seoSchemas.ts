export interface FaqEntry {
  q: string;
  a: string;
}

export interface BreadcrumbItem {
  name: string;
  url: string;
}

export function buildOrganizationJsonLd(baseUrl = 'https://pgmantra.in'): Record<string, unknown> {
  const cleanBase = baseUrl.replace(/\/$/, '');
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'PGMantra',
    alternateName: 'PGMantra Hostel & PG Management Software',
    url: cleanBase,
    logo: `${cleanBase}/icon.svg`,
    image: `${cleanBase}/og-pgmantra.png`,
    slogan: 'Run your hostel from your phone. Fill empty beds faster.',
    areaServed: 'India',
    knowsLanguage: ['en-IN', 'te-IN'],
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
    image: `${cleanBase}/og-pgmantra.png`,
    inLanguage: ['en-IN', 'te-IN'],
    description:
      'PGMantra Hostel & PG Management Software and Verified Hostel Directory for bed inventory, digital KYC, Cash/UPI rent receipts, expenses, digital logbook, 150 free monthly WhatsApp alerts, and student self-service portal across India.',
    areaServed: 'India',
    offers: {
      '@type': 'Offer',
      price: '50',
      priceCurrency: 'INR',
      description: '₹50/hostel + ₹1/occupied bed/month (Year 1) with 30-day free trial and free public hostel listing included',
    },
    featureList: [
      'Live room & floor bed availability map',
      'Encrypted student KYC & tenant onboarding',
      'Monthly rent invoicing, partial payments & sequential PDF receipts',
      'UPI payment proof verification & reversal audit',
      '150 free monthly WhatsApp rent reminders & payment receipts per hostel organization',
      'Verified Near-Me Hostel & PG Listing Directory with GPS distance and moderated student reviews',
      'Digital Logbook for historical stays & archived hostels',
      'Hostel expense ledger & monthly profit summary',
      'Dedicated bilingual (English & Telugu) student self-service portal',
    ],
    speakable: {
      '@type': 'SpeakableSpecification',
      cssSelector: ['h1', '[data-aeo-summary]'],
    },
  };
}

export function buildBreadcrumbJsonLd(items: readonly BreadcrumbItem[]): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: item.name,
      item: item.url,
    })),
  };
}

export function buildCollectionPageJsonLd(params: {
  name: string;
  description: string;
  url: string;
  items?: readonly BreadcrumbItem[];
}): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: params.name,
    description: params.description,
    url: params.url,
    isPartOf: {
      '@type': 'WebSite',
      name: 'PGMantra',
      url: 'https://pgmantra.in',
    },
    ...(params.items && params.items.length > 0
      ? {
          mainEntity: {
            '@type': 'ItemList',
            itemListElement: params.items.map((item, idx) => ({
              '@type': 'ListItem',
              position: idx + 1,
              name: item.name,
              url: item.url,
            })),
          },
        }
      : {}),
  };
}

export function buildPropertyLodgingJsonLd(params: {
  baseUrl?: string;
  slug: string;
  name: string;
  description: string;
  city: string;
  locality: string;
  address: string;
  genderType: string;
  minRent?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  amenities?: readonly string[];
  photos?: readonly string[];
  reviewCount?: number;
  averageRating?: number | null;
}): Record<string, unknown> {
  const cleanBase = (params.baseUrl || 'https://pgmantra.in').replace(/\/$/, '');
  const url = `${cleanBase}/pg/${encodeURIComponent(params.slug)}`;
  const schema: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'LodgingBusiness',
    name: params.name,
    description: params.description,
    url,
    address: {
      '@type': 'PostalAddress',
      streetAddress: params.address,
      addressLocality: params.locality || params.city,
      addressRegion: params.city,
      addressCountry: 'IN',
    },
    audience: {
      '@type': 'Audience',
      audienceType: params.genderType,
    },
  };

  if (params.photos && params.photos.length > 0) {
    schema.image = params.photos.map((src) =>
      /^https?:\/\//i.test(src) ? src : `${cleanBase}${src.startsWith('/') ? src : `/${src}`}`
    );
  } else {
    schema.image = `${cleanBase}/og-pgmantra.png`;
  }

  if (typeof params.minRent === 'number' && params.minRent > 0) {
    schema.priceRange = `₹${params.minRent.toLocaleString('en-IN')}+/month`;
  }

  if (
    typeof params.latitude === 'number' &&
    typeof params.longitude === 'number' &&
    Number.isFinite(params.latitude) &&
    Number.isFinite(params.longitude)
  ) {
    schema.geo = {
      '@type': 'GeoCoordinates',
      latitude: params.latitude,
      longitude: params.longitude,
    };
  }

  if (params.amenities && params.amenities.length > 0) {
    schema.amenityFeature = params.amenities.map((a) => ({
      '@type': 'LocationFeatureSpecification',
      name: a,
      value: true,
    }));
  }

  if (params.reviewCount && params.reviewCount > 0 && params.averageRating) {
    schema.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: params.averageRating,
      reviewCount: params.reviewCount,
      bestRating: 5,
      worstRating: 1,
    };
  }

  return schema;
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
