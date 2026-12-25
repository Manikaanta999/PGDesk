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
  maxRent?: number | null;
  vacantBeds?: number | null;
  totalBeds?: number | null;
  vacantBedsIsTenPlus?: boolean;
  contactPhone?: string | null;
  socialLinks?: {
    instagramUrl?: string;
    facebookUrl?: string;
    youtubeUrl?: string;
  };
  nearbyLandmarks?: readonly string[];
  latitude?: number | null;
  longitude?: number | null;
  amenities?: readonly string[];
  photos?: readonly string[];
  bestFeatures?: ReadonlyArray<{
    label: string;
    shortLabel?: string;
    score: number;
  }>;
  reviewCount?: number;
  averageRating?: number | null;
  reviews?: ReadonlyArray<{
    reviewerName: string;
    rating: number;
    comment: string;
    createdAt?: Date | string;
  }>;
}): Record<string, unknown> {
  const cleanBase = (params.baseUrl || 'https://pgmantra.in').replace(/\/$/, '');
  const url = `${cleanBase}/pg/${encodeURIComponent(params.slug)}`;
  const additionalProperty: Array<Record<string, unknown>> = [];

  if (typeof params.vacantBeds === 'number') {
    additionalProperty.push({
      '@type': 'PropertyValue',
      name: 'Free Beds Available',
      value: params.vacantBedsIsTenPlus ? '10+' : String(params.vacantBeds),
    });
  }
  if (typeof params.totalBeds === 'number' && params.totalBeds > 0) {
    additionalProperty.push({
      '@type': 'PropertyValue',
      name: 'Total Beds',
      value: String(params.totalBeds),
    });
  }
  if (params.nearbyLandmarks && params.nearbyLandmarks.length > 0) {
    additionalProperty.push({
      '@type': 'PropertyValue',
      name: 'Nearby Colleges & Landmarks',
      value: params.nearbyLandmarks.join(', '),
    });
  }
  if (params.bestFeatures && params.bestFeatures.length > 0) {
    additionalProperty.push({
      '@type': 'PropertyValue',
      name: 'Top Rated Hostel Features',
      value: params.bestFeatures
        .slice(0, 3)
        .map((f) => `${f.label} (${f.score.toFixed(1)}/5)`)
        .join(', '),
    });
  }

  const sameAs = [
    params.socialLinks?.instagramUrl,
    params.socialLinks?.facebookUrl,
    params.socialLinks?.youtubeUrl,
  ].filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u));

  const cleanDigits = (params.contactPhone ?? '').replace(/\D/g, '').slice(-10);

  const schema: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': ['Hostel', 'LodgingBusiness'],
    '@id': `${url}#hostel`,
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
    ...(cleanDigits.length === 10 ? { telephone: `+91-${cleanDigits}` } : {}),
    ...(sameAs.length > 0 ? { sameAs } : {}),
    ...(additionalProperty.length > 0 ? { additionalProperty } : {}),
  };

  if (params.photos && params.photos.length > 0) {
    schema.image = params.photos.map((src) =>
      /^https?:\/\//i.test(src) ? src : `${cleanBase}${src.startsWith('/') ? src : `/${src}`}`
    );
  } else {
    schema.image = `${cleanBase}/og-pgmantra.png`;
  }

  if (typeof params.minRent === 'number' && params.minRent > 0) {
    const maxR =
      typeof params.maxRent === 'number' && params.maxRent > params.minRent
        ? params.maxRent
        : params.minRent;
    schema.priceRange =
      maxR > params.minRent
        ? `₹${params.minRent.toLocaleString('en-IN')}–₹${maxR.toLocaleString('en-IN')}/month`
        : `₹${params.minRent.toLocaleString('en-IN')}+/month`;
    schema.makesOffer = {
      '@type': 'Offer',
      price: String(params.minRent),
      priceCurrency: 'INR',
      availability:
        typeof params.vacantBeds === 'number' && params.vacantBeds === 0
          ? 'https://schema.org/OutOfStock'
          : 'https://schema.org/InStock',
      url,
    };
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

  if (params.reviews && params.reviews.length > 0) {
    schema.review = params.reviews.slice(0, 5).map((r) => ({
      '@type': 'Review',
      author: {
        '@type': 'Person',
        name: r.reviewerName,
      },
      reviewRating: {
        '@type': 'Rating',
        ratingValue: r.rating,
        bestRating: 5,
        worstRating: 1,
      },
      reviewBody: r.comment || 'Verified sub-feature scale rating',
      ...(r.createdAt
        ? { datePublished: new Date(r.createdAt).toISOString().slice(0, 10) }
        : {}),
    }));
  }

  return schema;
}

export interface DirectoryHostelSchemaItem {
  slug: string;
  name: string;
  city: string;
  locality: string;
  address?: string;
  genderType: string;
  minRent?: number | null;
  vacantBeds?: number;
  totalBeds?: number;
  vacantBedsIsTenPlus?: boolean;
  averageRating?: number | null;
  reviewCount?: number;
  latitude?: number | null;
  longitude?: number | null;
}

export function buildHostelDirectoryItemListJsonLd(params: {
  baseUrl?: string;
  name: string;
  url: string;
  hostels: readonly DirectoryHostelSchemaItem[];
}): Record<string, unknown> {
  const cleanBase = (params.baseUrl || 'https://pgmantra.in').replace(/\/$/, '');
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: params.name,
    url: params.url,
    numberOfItems: params.hostels.length,
    itemListElement: params.hostels.slice(0, 50).map((h, idx) => {
      const hostelUrl = `${cleanBase}/pg/${encodeURIComponent(h.slug)}`;
      const item: Record<string, unknown> = {
        '@type': 'Hostel',
        name: h.name,
        url: hostelUrl,
        address: {
          '@type': 'PostalAddress',
          ...(h.address ? { streetAddress: h.address } : {}),
          addressLocality: h.locality || h.city,
          addressRegion: h.city,
          addressCountry: 'IN',
        },
        additionalProperty: [
          {
            '@type': 'PropertyValue',
            name: 'Free Beds Available',
            value: h.vacantBedsIsTenPlus
              ? '10+'
              : String(Math.max(0, h.vacantBeds ?? 0)),
          },
          ...(typeof h.totalBeds === 'number' && h.totalBeds > 0
            ? [
                {
                  '@type': 'PropertyValue',
                  name: 'Total Beds',
                  value: String(h.totalBeds),
                },
              ]
            : []),
        ],
      };

      if (typeof h.minRent === 'number' && h.minRent > 0) {
        item.priceRange = `₹${h.minRent.toLocaleString('en-IN')}+/month`;
      }
      if (h.reviewCount && h.reviewCount > 0 && h.averageRating) {
        item.aggregateRating = {
          '@type': 'AggregateRating',
          ratingValue: h.averageRating,
          reviewCount: h.reviewCount,
          bestRating: 5,
          worstRating: 1,
        };
      }
      if (typeof h.latitude === 'number' && typeof h.longitude === 'number') {
        item.geo = {
          '@type': 'GeoCoordinates',
          latitude: h.latitude,
          longitude: h.longitude,
        };
      }

      return {
        '@type': 'ListItem',
        position: idx + 1,
        url: hostelUrl,
        name: h.name,
        item,
      };
    }),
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
