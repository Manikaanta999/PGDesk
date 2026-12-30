import { Select } from '../components/ui/Select';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  GraduationCap,
  LocateFixed,
  MapPin,
  MessageCircle,
  Phone,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import { PublicFooter } from '../components/public/PublicFooter';
import { PublicNavbar } from '../components/public/PublicNavbar';
import { SeoHead } from '../components/seo/SeoHead';
import { AccessibleModal } from '../components/ui/AccessibleModal';
import { ErrorRetryCard } from '../components/ui/ErrorRetryCard';
import { ImageWithFallback } from '../components/ui/ImageWithFallback';
import { useLanguage } from '../context/LanguageContext';
import {
  buildHostelDirectoryItemListJsonLd,
} from '../data/seoSchemas';
import {
  findSeoLocationBySlug,
  getSeoLocationsByRegion,
  SEO_LOCATIONS,
} from '../data/seoLocations';
import { ApiError, apiFetch } from '../lib/api';
import { formatINR, isExternalMessagingDisabled } from '../lib/format';
import { formatDistanceLabel } from '../lib/geoRanking';
import { resolveHostelPhotoSrc } from '../lib/hostelPhotos';
import {
  buildHostelTelHref,
  buildHostelWhatsAppHref,
  formatPublicBedAvailability,
} from '../lib/socialLinks';
import type { AutoExtractedLocationHub } from '../lib/autoLocationSeo';

interface PublicPropertyCard {
  id: number;
  name: string;
  slug: string;
  address: string;
  locality: string;
  city: string;
  isExactPin?: boolean;
  coordinateSource?: string;
  distanceKm?: number | null;
  nearbyLandmarks?: string[];
  genderType: 'BOYS' | 'GIRLS' | 'COED';
  amenities: string[];
  photos: string[];
  contactPhone?: string;
  socialLinks?: {
    instagramUrl: string;
    facebookUrl: string;
    youtubeUrl: string;
  };
  description: string;
  totalBeds: number;
  vacantBeds: number;
  vacantBedsIsTenPlus?: boolean;
  minRent: number;
  maxRent: number;
  avgRating?: number | null;
  reviewCount?: number;
  bestFeatures?: Array<{
    key: string;
    label: string;
    shortLabel: string;
    score: number;
    count: number;
  }>;
  softwareFeatures?: {
    isSoftwarePowered: boolean;
    hasWhatsappAlerts: boolean;
    hasDigitalReceipts: boolean;
    hasStudentPortal: boolean;
  };
  listingOrigin?: string;
  ownerClaimStatus?: string;
  isOwnerConfigured?: boolean;
}

interface DirectoryFetchErrorState {
  message: string;
  endpoint: string;
  status?: number;
  code?: string;
}

function isDevOrStagingEnvironment(): boolean {
  if (import.meta.env?.DEV) return true;
  if (typeof window === 'undefined') return false;
  const host = (window.location?.hostname || '').toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.includes('staging') ||
    host.endsWith('.onrender.com')
  );
}

function normalizeDirectoryCard(raw: unknown): PublicPropertyCard | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = Number(r.id);
  const slug = typeof r.slug === 'string' ? r.slug.trim() : '';
  const name = typeof r.name === 'string' ? r.name.trim() : '';
  if (!Number.isFinite(id) || !slug || !name) return null;

  const rawGender = typeof r.genderType === 'string' ? r.genderType.toUpperCase() : 'COED';
  const genderType: PublicPropertyCard['genderType'] =
    rawGender === 'BOYS' || rawGender === 'GIRLS' || rawGender === 'COED' ? rawGender : 'COED';

  const bestFeatures = Array.isArray(r.bestFeatures)
    ? r.bestFeatures
        .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
        .map((f) => ({
          key: String(f.key || ''),
          label: String(f.label || f.shortLabel || ''),
          shortLabel: String(f.shortLabel || f.label || ''),
          score: Number.isFinite(Number(f.score)) ? Number(f.score) : 0,
          count: Number.isFinite(Number(f.count)) ? Number(f.count) : 0,
        }))
    : [];

  return {
    id,
    name,
    slug,
    address: typeof r.address === 'string' ? r.address : '',
    locality: typeof r.locality === 'string' ? r.locality : '',
    city: typeof r.city === 'string' ? r.city : '',
    isExactPin: Boolean(r.isExactPin),
    coordinateSource: typeof r.coordinateSource === 'string' ? r.coordinateSource : undefined,
    distanceKm: typeof r.distanceKm === 'number' && Number.isFinite(r.distanceKm) ? r.distanceKm : null,
    nearbyLandmarks: Array.isArray(r.nearbyLandmarks)
      ? r.nearbyLandmarks.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [],
    genderType,
    amenities: Array.isArray(r.amenities)
      ? r.amenities.filter((item): item is string => typeof item === 'string')
      : [],
    photos: Array.isArray(r.photos)
      ? r.photos.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [],
    contactPhone: typeof r.contactPhone === 'string' ? r.contactPhone : undefined,
    socialLinks:
      r.socialLinks && typeof r.socialLinks === 'object'
        ? {
            instagramUrl: String((r.socialLinks as Record<string, unknown>).instagramUrl || ''),
            facebookUrl: String((r.socialLinks as Record<string, unknown>).facebookUrl || ''),
            youtubeUrl: String((r.socialLinks as Record<string, unknown>).youtubeUrl || ''),
          }
        : undefined,
    description: typeof r.description === 'string' ? r.description : '',
    totalBeds: Number.isFinite(Number(r.totalBeds)) ? Number(r.totalBeds) : 0,
    vacantBeds: Number.isFinite(Number(r.vacantBeds)) ? Number(r.vacantBeds) : 0,
    vacantBedsIsTenPlus: Boolean(r.vacantBedsIsTenPlus),
    minRent: Number.isFinite(Number(r.minRent)) ? Number(r.minRent) : 0,
    maxRent: Number.isFinite(Number(r.maxRent)) ? Number(r.maxRent) : 0,
    avgRating: typeof r.avgRating === 'number' && Number.isFinite(r.avgRating) ? r.avgRating : null,
    reviewCount: typeof r.reviewCount === 'number' && Number.isFinite(r.reviewCount) ? r.reviewCount : 0,
    bestFeatures,
    softwareFeatures:
      r.softwareFeatures && typeof r.softwareFeatures === 'object'
        ? {
            isSoftwarePowered: Boolean((r.softwareFeatures as Record<string, unknown>).isSoftwarePowered),
            hasWhatsappAlerts: Boolean((r.softwareFeatures as Record<string, unknown>).hasWhatsappAlerts),
            hasDigitalReceipts: Boolean((r.softwareFeatures as Record<string, unknown>).hasDigitalReceipts),
            hasStudentPortal: Boolean((r.softwareFeatures as Record<string, unknown>).hasStudentPortal),
          }
        : undefined,
    listingOrigin: typeof r.listingOrigin === 'string' ? r.listingOrigin : undefined,
    ownerClaimStatus: typeof r.ownerClaimStatus === 'string' ? r.ownerClaimStatus : undefined,
    isOwnerConfigured: typeof r.isOwnerConfigured === 'boolean' ? r.isOwnerConfigured : undefined,
  };
}

export function HostelDirectoryPage() {
  const { locationSlug } = useParams<{ locationSlug?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { language } = useLanguage();
  const isTe = language === 'te';

  const activeLocation = useMemo(
    () => findSeoLocationBySlug(locationSlug),
    [locationSlug]
  );

  const [query, setQuery] = useState(searchParams.get('q') || '');
  const [gender, setGender] = useState<'ALL' | 'BOYS' | 'GIRLS' | 'COED'>(() => {
    const raw = (searchParams.get('gender') || '').toUpperCase();
    return raw === 'BOYS' || raw === 'GIRLS' || raw === 'COED' ? raw : 'ALL';
  });
  const [sortBy, setSortBy] = useState<'recommended' | 'nearest' | 'rating' | 'price_low'>('recommended');
  const [radiusKm, setRadiusKm] = useState<string>('');
  const [userCoords, setUserCoords] = useState<{ lat: number; lng: number; label?: string } | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationNotice, setLocationNotice] = useState<string | null>(null);
  const [listings, setListings] = useState<PublicPropertyCard[]>([]);
  const [dbHubs, setDbHubs] = useState<AutoExtractedLocationHub[]>([]);
  const [showAllHubs, setShowAllHubs] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  const filterPopoverRef = useRef<HTMLDivElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<DirectoryFetchErrorState | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncViewport = () => setIsMobileViewport(window.innerWidth < 768);
    syncViewport();
    window.addEventListener('resize', syncViewport);
    return () => window.removeEventListener('resize', syncViewport);
  }, []);

  useEffect(() => {
    if (!filtersOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFiltersOpen(false);
    };
    const handleMouseDown = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('[data-pg-popover-layer="true"]')) {
        return;
      }
      if (
        filterPopoverRef.current &&
        !filterPopoverRef.current.contains(e.target as Node) &&
        window.innerWidth >= 768
      ) {
        setFiltersOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handleMouseDown);
    document.addEventListener('mousedown', handleMouseDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handleMouseDown);
      document.removeEventListener('mousedown', handleMouseDown);
    };
  }, [filtersOpen]);

  useEffect(() => {
    setQuery(searchParams.get('q') || '');
  }, [locationSlug, searchParams]);

  const applyGpsCoords = (pos: GeolocationPosition) => {
    const lat = Math.round(pos.coords.latitude * 100000) / 100000;
    const lng = Math.round(pos.coords.longitude * 100000) / 100000;
    setUserCoords({ lat, lng, label: 'GPS' });
    setSortBy('nearest');
    if (pos.coords.accuracy > 1500) {
      setLocationNotice(
        `Browser location is approximate (±${Math.round(pos.coords.accuracy / 1000)} km via network). Type your village or college and tap "Use Area Pin" for exact <1 km distance.`
      );
    } else {
      setLocationNotice(null);
    }
    setLocating(false);
  };

  const requestNearMeLocation = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocationNotice('Location access is not available in this browser. Type your village, mandal, or college below.');
      return;
    }
    setLocating(true);
    setLocationNotice(null);
    navigator.geolocation.getCurrentPosition(
      applyGpsCoords,
      () => {
        navigator.geolocation.getCurrentPosition(
          applyGpsCoords,
          () => {
            setLocationNotice('Could not read GPS coordinates. Type your village, mandal, or college and tap "Use Area Pin".');
            setLocating(false);
          },
          { enableHighAccuracy: false, timeout: 6000, maximumAge: 60000 }
        );
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  const handleUseTypedAreaPin = async () => {
    const areaQuery = query.trim();
    if (areaQuery.length < 2) {
      setLocationNotice('Type a village, mandal, college, or town first (e.g., Vadlamudi, Vignan, Tenali).');
      return;
    }
    setLocating(true);
    setLocationNotice(null);
    try {
      const geo = await apiFetch<{ latitude: number; longitude: number; displayName: string }>(
        `/api/public/geocode?q=${encodeURIComponent(areaQuery)}`
      );
      setUserCoords({ lat: geo.latitude, lng: geo.longitude, label: areaQuery });
      setSortBy('nearest');
    } catch {
      setLocationNotice(`Could not pinpoint "${areaQuery}" automatically. Try adding the district or zilla name.`);
    } finally {
      setLocating(false);
    }
  };

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setFetchError(null);
    const params = new URLSearchParams();
    if (activeLocation) {
      params.set('city', activeLocation.city);
    } else if (locationSlug) {
      params.set('terms', locationSlug.replace(/-/g, ' '));
    }
    if (gender !== 'ALL') params.set('gender', gender);
    if (query.trim()) params.set('q', query.trim());
    if (userCoords) {
      params.set('lat', String(userCoords.lat));
      params.set('lng', String(userCoords.lng));
      if (radiusKm) params.set('radiusKm', radiusKm);
    }
    if (sortBy) params.set('sort', sortBy);

    const qs = params.toString();
    const endpoint = `/api/public/properties${qs ? `?${qs}` : ''}`;
    apiFetch<{ properties?: PublicPropertyCard[]; hubs?: AutoExtractedLocationHub[] }>(endpoint, {
      signal: controller.signal,
    })
      .then((res) => {
        if (!active) return;
        if (!res || !Array.isArray(res.properties)) {
          throw new ApiError(
            'Hostel directory returned an unexpected response format.',
            502,
            { code: 'INVALID_DIRECTORY_PAYLOAD' }
          );
        }
        const safeCards = res.properties
          .map(normalizeDirectoryCard)
          .filter((card): card is PublicPropertyCard => card !== null);
        setListings(safeCards);
        if (Array.isArray(res.hubs)) {
          setDbHubs(res.hubs);
        }
      })
      .catch((err) => {
        if (!active || controller.signal.aborted) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        const status = err instanceof ApiError ? err.status : undefined;
        const code =
          err instanceof ApiError && err.data && typeof err.data.code === 'string'
            ? err.data.code
            : undefined;
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Unable to load verified hostel listings right now.';
        if (isDevOrStagingEnvironment()) {
          console.warn('[PGMantra Directory] Failed to load hostel listings', {
            endpoint,
            status,
            code,
            message,
          });
        }
        setFetchError({ message, endpoint, status, code });
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [activeLocation, locationSlug, gender, query, userCoords, radiusKm, sortBy, retryNonce]);

  const groupedRegions = useMemo(() => getSeoLocationsByRegion(), []);

  const fallbackHubLabel = locationSlug
    ? locationSlug
        .split('-')
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ')
    : '';

  const pageTitle = activeLocation
    ? activeLocation.metaTitle
    : fallbackHubLabel
      ? `Hostels & PGs in ${fallbackHubLabel} | Ratings, Free Beds & Rent — PGMantra`
      : 'Search Hostels & PGs across Andhra Pradesh, Telangana & India | PGMantra';
  const pageDescription = activeLocation
    ? activeLocation.metaDescription
    : fallbackHubLabel
      ? `Compare Boys, Girls & Co-Ed hostels in ${fallbackHubLabel} with live vacant beds, monthly tariffs, and student ratings on PGMantra.`
      : 'Explore Boys, Girls, and Co-Ed hostels near colleges and IT hubs in Guntur, Vijayawada, Visakhapatnam, Tirupati, Hyderabad, Bengaluru, Pune, Delhi NCR & across India on PGMantra.';
  const canonicalPath = activeLocation
    ? `/hostels/${activeLocation.slug}`
    : locationSlug
      ? `/hostels/${locationSlug}`
      : '/hostels';

  const jsonLd = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/$/, '')
        : 'https://pgmantra.in';
    const currentUrl = `${origin}${canonicalPath}`;
    return [
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${origin}/` },
          { '@type': 'ListItem', position: 2, name: 'Hostels', item: `${origin}/hostels` },
          ...(activeLocation || fallbackHubLabel
            ? [
                {
                  '@type': 'ListItem',
                  position: 3,
                  name: `${activeLocation ? activeLocation.city : fallbackHubLabel} Hostels & PGs`,
                  item: currentUrl,
                },
              ]
            : []),
        ],
      },
      {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: pageTitle,
        description: pageDescription,
        url: currentUrl,
        about: activeLocation
          ? `${activeLocation.city}, ${activeLocation.state} student hostels and PGs`
          : fallbackHubLabel
            ? `${fallbackHubLabel} student hostels and paying guest accommodations`
            : 'Indian student hostels and paying guest accommodations',
      },
      ...(listings.length > 0
        ? [
            buildHostelDirectoryItemListJsonLd({
              baseUrl: origin,
              name: pageTitle,
              url: currentUrl,
              hostels: listings.map((pg) => ({
                slug: pg.slug,
                name: pg.name,
                city: pg.city,
                locality: pg.locality,
                address: pg.address,
                genderType: pg.genderType,
                minRent: pg.minRent,
                vacantBeds: pg.vacantBeds,
                totalBeds: pg.totalBeds,
                vacantBedsIsTenPlus: pg.vacantBedsIsTenPlus,
                averageRating: pg.avgRating,
                reviewCount: pg.reviewCount,
              })),
            }),
          ]
        : []),
    ];
  }, [activeLocation, canonicalPath, fallbackHubLabel, listings, pageDescription, pageTitle]);

  const applyAreaFilter = (area: string) => {
    const cleaned = area.replace(/\s*\([^)]*\)/g, '').trim();
    setQuery(cleaned);
    const next = new URLSearchParams(searchParams);
    if (cleaned) next.set('q', cleaned);
    else next.delete('q');
    setSearchParams(next, { replace: true });
  };

  const handleGenderChange = (nextGender: 'ALL' | 'BOYS' | 'GIRLS' | 'COED') => {
    setGender(nextGender);
    const next = new URLSearchParams(searchParams);
    if (nextGender === 'ALL') next.delete('gender');
    else next.set('gender', nextGender);
    setSearchParams(next, { replace: true });
  };

  const activeFilterCount =
    (activeLocation ? 1 : 0) +
    (gender !== 'ALL' ? 1 : 0) +
    (sortBy !== 'recommended' ? 1 : 0) +
    (radiusKm !== '' ? 1 : 0);

  const resetAllFilters = () => {
    setGender('ALL');
    setSortBy('recommended');
    setRadiusKm('');
    const next = new URLSearchParams(searchParams);
    next.delete('gender');
    setSearchParams(next, { replace: true });
    if (activeLocation) {
      navigate('/hostels');
    }
  };

  const renderFilterControls = () => (
    <div className="space-y-4">
      <div>
        <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          City
        </label>
        <Select
          aria-label="Select city"
          value={activeLocation?.slug ?? ''}
          onChange={(e) => {
            navigate(e.target.value ? `/hostels/${e.target.value}` : '/hostels');
          }}
          className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 text-sm text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 dark:border-slate-700 dark:bg-[#050A14] dark:text-white"
        >
          <option value="">All Cities (India)</option>
          {SEO_LOCATIONS.map((loc) => (
            <option key={loc.slug} value={loc.slug}>
              {loc.city} — {loc.state}
            </option>
          ))}
        </Select>
      </div>

      <div>
        <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          Category
        </span>
        <div className="grid grid-cols-4 gap-1.5">
          {(['ALL', 'BOYS', 'GIRLS', 'COED'] as const).map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => handleGenderChange(g)}
              className={`min-h-[38px] rounded-xl px-2 text-xs font-semibold transition-colors ${
                gender === g
                  ? 'bg-[#065F46] text-white shadow-2xs'
                  : 'border border-slate-200 bg-white text-slate-700 hover:border-emerald-500/40 hover:text-[#065F46] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
              }`}
            >
              {g === 'ALL' ? 'All' : g === 'BOYS' ? 'Boys' : g === 'GIRLS' ? 'Girls' : 'Co-Ed'}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Sort By
          </label>
          <Select
            aria-label="Sort hostel listings"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
            className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 text-xs font-semibold dark:border-slate-700 dark:bg-[#050A14] dark:text-white"
          >
            <option value="recommended">Top Rated &amp; A–Z</option>
            <option value="nearest">Nearest First</option>
            <option value="rating">Top Rated</option>
            <option value="price_low">Lowest Monthly Rent</option>
          </Select>
        </div>

        <div>
          <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Radius
          </label>
          <Select
            aria-label="Filter distance radius"
            value={radiusKm}
            disabled={!userCoords}
            onChange={(e) => setRadiusKm(e.target.value)}
            className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 text-xs font-semibold disabled:opacity-50 dark:border-slate-700 dark:bg-[#050A14] dark:text-white"
          >
            <option value="">{userCoords ? 'Any distance' : 'Use GPS first'}</option>
            <option value="1">Within 1 km</option>
            <option value="2">Within 2 km</option>
            <option value="5">Within 5 km</option>
            <option value="10">Within 10 km</option>
            <option value="25">Within 25 km</option>
          </Select>
        </div>
      </div>

      <div className="flex items-center justify-between border-t border-slate-100 pt-3 dark:border-slate-800">
        <button
          type="button"
          onClick={resetAllFilters}
          disabled={activeFilterCount === 0}
          className="text-xs font-semibold text-slate-500 hover:text-slate-800 disabled:opacity-40 dark:text-slate-400 dark:hover:text-slate-200"
        >
          Reset filters
        </button>
        <button
          type="button"
          onClick={() => setFiltersOpen(false)}
          className="rounded-xl bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B]"
        >
          Show {listings.length} {listings.length === 1 ? 'hostel' : 'hostels'}
        </button>
      </div>
    </div>
  );

  return (
    <div className="pg-canvas-grid min-h-dvh opacity-100 text-slate-900 dark:text-slate-100">
      <SeoHead
        title={pageTitle}
        description={pageDescription}
        canonicalPath={canonicalPath}
        jsonLdId="pgmantra-directory-jsonld"
        jsonLd={jsonLd}
      />

      <PublicNavbar primaryCtaLabel="List Your Hostel" primaryCtaHref="/#request-demo" />

      {/* Compact Unboxed Hero (Scrolls Away Naturally) */}
      <section className="mx-auto max-w-7xl px-4 pt-5 pb-4 sm:px-6 lg:px-8">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
          <Link to="/" className="hover:text-[#065F46] dark:hover:text-emerald-400">Home</Link>
          <span>/</span>
          <Link to="/hostels" className="hover:text-[#065F46] dark:hover:text-emerald-400">Hostels</Link>
          {activeLocation && (
            <>
              <span>/</span>
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                {activeLocation.city} ({activeLocation.state})
              </span>
            </>
          )}
        </nav>

        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/20 bg-emerald-500/5 px-2.5 py-0.5 text-[11px] font-medium text-[#065F46] dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300">
              <MapPin className="h-3 w-3 text-[#10B981]" />
              {activeLocation
                ? `${activeLocation.city}, ${activeLocation.state}`
                : 'Andhra Pradesh · Telangana · Pan-India'}
            </p>
            <h1 className="mt-2 font-display text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl dark:text-white">
              {activeLocation
                ? `Hostels & PGs in ${activeLocation.city}`
                : 'Find Student Hostels & PGs'}
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              {activeLocation
                ? activeLocation.tagline
                : 'Verified stays near colleges in AP, TS & major Indian cities.'}
            </p>
          </div>
          {activeLocation && (
            <div className="inline-flex shrink-0 items-center gap-2 self-start rounded-xl border border-slate-200/80 bg-white/80 px-3 py-1.5 text-xs sm:self-auto dark:border-slate-800 dark:bg-slate-900/70">
              <span className="text-slate-500 dark:text-slate-400">Sharing:</span>
              <span className="font-mono font-semibold tabular-nums text-[#065F46] dark:text-emerald-400">
                {activeLocation.typicalMonthlyRentRange}
              </span>
            </div>
          )}
        </div>
      </section>

      {/* Dedicated Single-Row Sticky Search Bar */}
      <div className="sticky top-[57px] z-40 border-y border-white/75 bg-white/95 py-2.5 shadow-2xs md:bg-white/80 md:backdrop-blur-lg transition-shadow dark:border-white/10 dark:bg-[#050C1A]/95 dark:md:bg-[#050C1A]/82">
        <div className="mx-auto max-w-7xl px-3 sm:px-6 lg:px-8">
          <div ref={filterPopoverRef} className="relative flex items-center gap-2">
            {/* Main Search Input */}
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={
                  activeLocation
                    ? `Search ${activeLocation.city}…`
                    : 'Search college, area or PG…'
                }
                aria-label="Search hostels and college areas"
                className={`h-11 min-h-[44px] w-full rounded-xl border border-slate-200/90 bg-white pl-9 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 md:text-sm dark:border-slate-800 dark:bg-[#070D19] dark:text-white ${
                  query.trim().length >= 2 ? 'pr-14' : 'pr-3'
                }`}
              />
              {query.trim().length >= 2 && (
                <button
                  type="button"
                  onClick={handleUseTypedAreaPin}
                  disabled={locating}
                  title={`Pin "${query.trim()}" for exact distance`}
                  className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 rounded-lg border border-cyan-500/35 bg-cyan-500/10 px-2 py-1 text-[11px] font-semibold text-cyan-700 hover:bg-cyan-500/20 dark:text-cyan-300"
                >
                  <MapPin className="h-3 w-3" />
                  <span className="hidden sm:inline">Pin</span>
                </button>
              )}
            </div>

            {/* Compact Near GPS Button + inline reset when active */}
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={requestNearMeLocation}
                disabled={locating}
                aria-label="Find hostels near my current GPS location"
                className={`inline-flex h-[42px] items-center justify-center gap-1.5 rounded-xl border px-2.5 sm:px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                  userCoords
                    ? 'border-emerald-500 bg-emerald-500/12 text-[#065F46] dark:border-emerald-400/70 dark:text-emerald-300'
                    : 'border-slate-200/90 bg-white/95 text-slate-700 hover:border-emerald-500/50 dark:border-slate-800 dark:bg-[#070D19]/95 dark:text-slate-200'
                }`}
              >
                <LocateFixed className="h-3.5 w-3.5 shrink-0" />
                {locating ? (
                  <span>Locating…</span>
                ) : userCoords ? (
                  <span>{userCoords.label || 'GPS'}</span>
                ) : (
                  <span>
                    <span className="hidden sm:inline">Near </span>GPS
                  </span>
                )}
              </button>
              {userCoords && (
                <button
                  type="button"
                  aria-label="Clear location filter"
                  onClick={() => {
                    setUserCoords(null);
                    setRadiusKm('');
                    setLocationNotice(null);
                  }}
                  className="inline-flex h-[42px] w-10 items-center justify-center rounded-xl border border-slate-200/90 bg-white/95 text-slate-500 hover:text-slate-900 dark:border-white/10 dark:bg-[#0B1220]/95 dark:text-slate-400 dark:hover:text-white"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            {/* Compact Filters Button + Active Count Badge */}
            <button
              type="button"
              aria-expanded={filtersOpen}
              aria-haspopup="dialog"
              onClick={() => setFiltersOpen((prev) => !prev)}
              className={`inline-flex h-[42px] shrink-0 items-center justify-center gap-1.5 rounded-xl border px-2.5 sm:px-3.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                filtersOpen || activeFilterCount > 0
                  ? 'border-emerald-500/50 bg-emerald-500/10 text-[#065F46] dark:border-emerald-400/50 dark:bg-emerald-500/10 dark:text-emerald-400'
                  : 'border-slate-200/90 bg-white/95 text-slate-700 hover:border-emerald-500/50 dark:border-white/10 dark:bg-[#0B1220]/95 dark:text-slate-200'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
              <span>Filters</span>
              {activeFilterCount > 0 && (
                <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#065F46] px-1 text-[10px] font-bold text-white">
                  {activeFilterCount}
                </span>
              )}
            </button>

            {/* Desktop Filters Popover */}
            {filtersOpen && (
              <div
                role="dialog"
                aria-label="Hostel search filters"
                className="pointer-events-auto hidden md:block absolute right-0 top-[calc(100%+10px)] z-[60] w-[390px] rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-white/10 dark:bg-[#0B1220]"
              >
                <div className="mb-3 flex items-center justify-between">
                  <span className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                    Filter Hostels
                  </span>
                  <button
                    type="button"
                    aria-label="Close filters"
                    onClick={() => setFiltersOpen(false)}
                    className="flex min-h-9 min-w-9 items-center justify-center rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                {renderFilterControls()}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Mobile Bottom Sheet for Filters */}
      <AccessibleModal
        open={filtersOpen && isMobileViewport}
        onClose={() => setFiltersOpen(false)}
        ariaLabel="Hostel search filters"
        className="md:hidden fixed inset-0 z-[70] flex items-end justify-center bg-slate-950/65 p-0 backdrop-blur-md"
      >
        <div className="pg-modal-panel relative w-full max-h-[85vh] overflow-y-auto rounded-t-3xl border-t border-slate-200 bg-white px-5 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl dark:border-white/10 dark:bg-[#0B1220]">
          <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-slate-300 dark:bg-slate-700" />
          <div className="mb-4 flex items-center justify-between">
            <span className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Filter Hostels
            </span>
            <button
              type="button"
              aria-label="Close filters"
              onClick={() => setFiltersOpen(false)}
              className="flex min-h-10 min-w-10 items-center justify-center rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {renderFilterControls()}
        </div>
      </AccessibleModal>

      <main className="mx-auto max-w-7xl px-4 pt-5 pb-10 sm:px-6 lg:px-8">
        {locationNotice && (
          <p className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-800 dark:text-amber-300">
            {locationNotice}
          </p>
        )}

        {/* Scroll-Away Horizontal Chip Strips */}
        {activeLocation && (
          <div className="mb-3 flex items-center gap-2 overflow-x-auto no-scrollbar whitespace-nowrap pb-1">
            <span className="shrink-0 text-xs font-medium text-slate-500 dark:text-slate-400">
              Popular in {activeLocation.city}:
            </span>
            {activeLocation.famousAreas.map((area) => (
              <button
                key={area}
                type="button"
                onClick={() => applyAreaFilter(area)}
                className="shrink-0 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-emerald-500/60 hover:text-[#065F46] dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-300"
              >
                {area}
              </button>
            ))}
            {query && (
              <button
                type="button"
                onClick={() => applyAreaFilter('')}
                className="shrink-0 text-xs font-semibold text-[#065F46] hover:underline dark:text-emerald-400"
              >
                Clear
              </button>
            )}
          </div>
        )}

        {dbHubs.length > 0 && (() => {
          const PREVIEW_COUNT = 4;
          const visibleHubs = showAllHubs ? dbHubs : dbHubs.slice(0, PREVIEW_COUNT);
          const hiddenCount = Math.max(0, dbHubs.length - PREVIEW_COUNT);
          return (
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar whitespace-nowrap pb-1">
              <span className="shrink-0 text-xs font-medium text-slate-500 dark:text-slate-400">
                Live Hostel Locations &amp; Colleges:
              </span>
              {visibleHubs.map((hub) => (
                <Link
                  key={hub.slug}
                  to={`/hostels/${hub.slug}`}
                  className="shrink-0 rounded-full border border-emerald-500/25 bg-emerald-500/8 px-3 py-1 text-xs font-medium text-[#065F46] transition-colors hover:bg-emerald-500/15 dark:border-emerald-400/25 dark:bg-emerald-500/10 dark:text-emerald-400"
                >
                  {hub.label} ({hub.hostelCount})
                </Link>
              ))}
              {hiddenCount > 0 && (
                <button
                  type="button"
                  aria-expanded={showAllHubs}
                  onClick={() => setShowAllHubs((prev) => !prev)}
                  className="shrink-0 rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-700 transition-colors hover:border-emerald-500 hover:text-[#065F46] dark:border-white/15 dark:bg-[#0B1220] dark:text-slate-200 dark:hover:border-emerald-400 dark:hover:text-emerald-400"
                >
                  {showAllHubs ? 'Show less' : `+${hiddenCount} more`}
                </button>
              )}
            </div>
          );
        })()}

        {/* Live Search Listings */}
        <section className="mt-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-xl font-bold text-slate-900 dark:text-white">
              {loading
                ? isTe
                  ? 'ధృవీకరించిన హాస్టళ్లను శోధిస్తోంది…'
                  : 'Searching verified hostel listings…'
                : fetchError
                  ? isTe
                    ? 'హాస్టల్ జాబితా లోడ్ కాలేదు'
                    : 'Could not load hostel directory'
                  : `${listings.length} verified ${listings.length === 1 ? 'hostel' : 'hostels'} available`}
            </h2>
            {activeLocation && (
              <Link to="/hostels" className="text-xs font-semibold text-[#065F46] hover:underline dark:text-emerald-400">
                View all cities
              </Link>
            )}
          </div>

          {fetchError && (
            <div className="mt-4">
              <ErrorRetryCard
                title={isTe ? 'హాస్టళ్లను లోడ్ చేయలేకపోయాము' : 'Unable to load hostel listings'}
                message={
                  isDevOrStagingEnvironment()
                    ? `${fetchError.message} (Endpoint: ${fetchError.endpoint}${
                        fetchError.status !== undefined ? ` · Status: ${fetchError.status}` : ''
                      }${fetchError.code ? ` · Code: ${fetchError.code}` : ''})`
                    : fetchError.message
                }
                onRetry={() => setRetryNonce((n) => n + 1)}
                retryLabel={isTe ? 'మళ్లీ ప్రయత్నించండి' : 'Retry'}
                secondaryAction={
                  activeLocation || query || gender !== 'ALL' ? (
                    <button
                      type="button"
                      onClick={() => {
                        setQuery('');
                        resetAllFilters();
                      }}
                      className="pg-btn-secondary min-h-[42px] px-4 py-2 text-sm"
                    >
                      {isTe ? 'ఫిల్టర్లు క్లియర్ చేయండి' : 'Reset filters'}
                    </button>
                  ) : undefined
                }
              />
            </div>
          )}

          {loading && !fetchError && listings.length === 0 && (
            <div
              role="status"
              aria-busy="true"
              aria-label="Loading hostel listings"
              data-testid="directory-loading-skeleton"
              className="mt-5 grid gap-6 md:grid-cols-2 lg:grid-cols-3"
            >
              {[1, 2, 3, 4, 5, 6].map((idx) => (
                <div
                  key={idx}
                  className="pg-card-static overflow-hidden"
                >
                  <div className="aspect-16/9 w-full animate-pulse bg-slate-200/80 dark:bg-slate-800/70" />
                  <div className="space-y-3 p-5">
                    <div className="flex justify-between gap-2">
                      <div className="h-5 w-24 animate-pulse rounded-full bg-slate-200/80 dark:bg-slate-800" />
                      <div className="h-5 w-16 animate-pulse rounded-full bg-slate-200/80 dark:bg-slate-800" />
                    </div>
                    <div className="h-6 w-3/4 animate-pulse rounded-lg bg-slate-200/80 dark:bg-slate-800" />
                    <div className="h-4 w-1/2 animate-pulse rounded-md bg-slate-100 dark:bg-slate-800/60" />
                    <div className="h-10 w-full animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800/60" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {!loading && !fetchError && listings.length === 0 && (
            <div className="pg-card-static mt-4 p-8 text-center">
              <Building2 className="mx-auto h-10 w-10 text-[#065F46]/70 dark:text-emerald-400/70" />
              <h3 className="mt-3 font-display text-lg font-bold text-slate-900 dark:text-white">
                {activeLocation
                  ? `Be the first hostel in ${activeLocation.city}`
                  : 'Be the first hostel in this area'}
              </h3>
              <p className="mx-auto mt-2 max-w-xl text-sm text-slate-600 dark:text-slate-400">
                {activeLocation
                  ? `Own a Boys, Girls, or Co-Ed hostel near ${activeLocation.famousAreas.slice(0, 3).join(', ')}? Publish your room availability and manage beds, payments, and WhatsApp reminders on PGMantra.`
                  : 'No published hostels match this filter yet. If you run a hostel or PG here, request a free walkthrough to list your beds.'}
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-3">
                <Link
                  to="/#request-demo"
                  className="pg-btn-primary min-h-[48px] px-5 py-2.5 text-sm"
                >
                  <span>List Your Hostel Free</span>
                  <ArrowRight className="h-4 w-4" />
                </Link>
                {query && (
                  <button
                    type="button"
                    onClick={() => applyAreaFilter('')}
                    className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
                  >
                    Clear Search
                  </button>
                )}
              </div>
            </div>
          )}

          {listings.length > 0 && (
            <div className="mt-5 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {listings.map((pg, idx) => (
                <article key={pg.id} className="pg-card flex flex-col overflow-hidden">
                  {pg.isOwnerConfigured === false && pg.photos.length === 0 ? (
                    <div className="flex aspect-16/9 w-full flex-col justify-between border-b border-slate-200/70 bg-gradient-to-br from-slate-100/90 via-slate-50 to-emerald-50/50 p-4 dark:border-slate-800 dark:from-slate-900 dark:via-slate-900/95 dark:to-emerald-950/30">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-white/85 px-2.5 py-1 text-[11px] font-semibold text-slate-700 shadow-xs dark:bg-slate-800/90 dark:text-slate-200">
                          <MapPin className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                          Location Listed
                        </span>
                        <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                          No Photos Uploaded
                        </span>
                      </div>
                      <div>
                        <p className="font-display text-base font-bold text-slate-800 line-clamp-1 dark:text-slate-100">
                          {pg.locality}, {pg.city}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          Photos &amp; exact sharing tariffs unlock once the hostel owner claims this listing.
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="aspect-16/9 w-full overflow-hidden bg-slate-100 dark:bg-slate-800">
                      <ImageWithFallback
                        src={resolveHostelPhotoSrc(pg.photos[0], idx)}
                        alt={`${pg.name} in ${pg.locality}, ${pg.city}`}
                        className="h-full w-full object-cover"
                        fallbackTitle={pg.name}
                      />
                    </div>
                  )}
                  <div className="flex flex-1 flex-col justify-between p-5">
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold">
                        <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[#065F46] dark:bg-emerald-950/60 dark:text-emerald-300">
                          {pg.genderType === 'BOYS' ? 'Boys Hostel' : pg.genderType === 'GIRLS' ? 'Girls Hostel' : 'Co-Ed Hostel'}
                        </span>
                        <div className="flex items-center gap-2">
                          {typeof pg.distanceKm === 'number' && (
                            <span
                              title={
                                pg.coordinateSource === 'CITY_FALLBACK'
                                  ? 'Approximate distance from city center (owner has not set exact pin yet)'
                                  : 'Distance from your selected location'
                              }
                              className="rounded-full bg-cyan-500/10 px-2 py-0.5 font-mono text-[11px] font-bold text-cyan-700 dark:text-cyan-300"
                            >
                              {pg.coordinateSource === 'CITY_FALLBACK' ? '~' : ''}
                              {formatDistanceLabel(pg.distanceKm)}
                            </span>
                          )}
                          {pg.isOwnerConfigured === false ? (
                            <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold text-amber-700 dark:text-amber-300">
                              Reference Listing
                            </span>
                          ) : (
                            <span className="font-mono text-emerald-700 tabular-nums dark:text-emerald-400">
                              {formatPublicBedAvailability({
                                vacantBeds: pg.vacantBeds,
                                totalBeds: pg.totalBeds,
                                vacantBedsIsTenPlus: pg.vacantBedsIsTenPlus,
                                isSoftwarePowered: pg.softwareFeatures?.isSoftwarePowered,
                                style: 'card',
                              })}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="mt-2.5 flex items-start justify-between gap-2">
                        <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                          {pg.name}
                        </h3>
                        {typeof pg.avgRating === 'number' && (pg.reviewCount ?? 0) > 0 && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-amber-500/10 px-2 py-0.5 text-xs font-bold text-amber-700 dark:text-amber-300">
                            <Star className="h-3 w-3 fill-current" />
                            <span>{pg.avgRating.toFixed(1)}</span>
                            <span className="font-normal opacity-75">({pg.reviewCount})</span>
                          </span>
                        )}
                      </div>
                      <p className="mt-1 flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
                        <MapPin className="h-3.5 w-3.5 shrink-0" />
                        <span>{pg.locality}, {pg.city}</span>
                      </p>
                      {Array.isArray(pg.nearbyLandmarks) && pg.nearbyLandmarks.length > 0 && (
                        <p className="mt-1.5 truncate text-[11px] font-medium text-emerald-700 dark:text-emerald-300/90">
                          Near: {pg.nearbyLandmarks.slice(0, 2).join(' · ')}
                        </p>
                      )}
                      <p className="mt-2 line-clamp-2 text-sm text-slate-600 dark:text-slate-300">
                        {pg.description}
                      </p>

                      {pg.isOwnerConfigured === false && (
                        <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-50/70 px-2.5 py-1.5 text-[11px] font-medium text-amber-800 dark:border-amber-800/40 dark:bg-amber-950/30 dark:text-amber-300">
                          Owner has not configured this account yet — shown for reference; confirm exact tariff &amp; beds with owner.
                        </p>
                      )}

                      {Array.isArray(pg.bestFeatures) && pg.bestFeatures.length > 0 && (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                            Best:
                          </span>
                          {pg.bestFeatures.slice(0, 2).map((feat) => (
                            <span
                              key={feat.key}
                              className="inline-flex items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-[#065F46] dark:text-emerald-300"
                            >
                              <span>{feat.shortLabel}</span>
                              <span className="font-mono font-bold">{feat.score.toFixed(1)}</span>
                            </span>
                          ))}
                        </div>
                      )}
                      {pg.softwareFeatures?.isSoftwarePowered && (
                        <div className="mt-3 flex flex-wrap gap-1.5 border-t border-slate-100 pt-2.5 dark:border-slate-800/80">
                          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-[#065F46] dark:text-emerald-300">
                            <CheckCircle2 className="h-3 w-3" /> WhatsApp Alerts
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-[#065F46] dark:text-emerald-300">
                            <CheckCircle2 className="h-3 w-3" /> Digital Receipts
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-md bg-cyan-500/10 px-2 py-0.5 text-[10px] font-semibold text-cyan-800 dark:text-cyan-300">
                            <CheckCircle2 className="h-3 w-3" /> Student Portal
                          </span>
                        </div>
                      )}
                    </div>
                    <div className="mt-4 space-y-3 border-t border-slate-100 pt-4 dark:border-slate-800">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">Starting from</span>
                          <p className="font-mono text-base font-bold tabular-nums text-slate-900 dark:text-white">
                            {pg.minRent > 0 ? `${formatINR(pg.minRent)}/mo` : 'Call for tariff'}
                          </p>
                        </div>
                        <Link
                          to={`/pg/${pg.slug}`}
                          className="pg-btn-primary min-h-[38px] rounded-xl px-3.5 py-2 text-xs"
                        >
                          <span>View Hostel</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </Link>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {buildHostelWhatsAppHref(pg.contactPhone, pg.name) && !isExternalMessagingDisabled() ? (
                          <a
                            href={buildHostelWhatsAppHref(pg.contactPhone, pg.name)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-xl border border-emerald-600/35 bg-emerald-50/70 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-100/80 dark:border-emerald-700/60 dark:bg-emerald-950/40 dark:text-emerald-300"
                          >
                            <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                            <span>WhatsApp</span>
                          </a>
                        ) : (
                          <Link
                            to={`/pg/${pg.slug}#enquire`}
                            className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-xl border border-emerald-600/35 bg-emerald-50/70 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-100/80 dark:border-emerald-700/60 dark:bg-emerald-950/40 dark:text-emerald-300"
                          >
                            <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                            <span>Enquire</span>
                          </Link>
                        )}
                        {buildHostelTelHref(pg.contactPhone) ? (
                          <a
                            href={buildHostelTelHref(pg.contactPhone)}
                            className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                          >
                            <Phone className="h-3.5 w-3.5 shrink-0" />
                            <span>Contact</span>
                          </a>
                        ) : (
                          <Link
                            to={`/pg/${pg.slug}#enquire`}
                            className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                          >
                            <Phone className="h-3.5 w-3.5 shrink-0" />
                            <span>Contact</span>
                          </Link>
                        )}
                      </div>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        {/* City-Specific Local College & Owner Context */}
        {activeLocation && (
          <section className="mt-10 grid gap-6 lg:grid-cols-2">
            <div className="pg-card-static p-6">
              <div className="flex items-center gap-2 text-[#065F46] dark:text-emerald-400">
                <GraduationCap className="h-5 w-5" />
                <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                  Colleges &amp; Student Hubs Covered in {activeLocation.city}
                </h2>
              </div>
              <ul className="mt-4 grid gap-2 sm:grid-cols-2">
                {activeLocation.collegesAndHubs.map((hub) => (
                  <li key={hub} className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#10B981]" />
                    <span>{hub}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-sm text-slate-600 dark:text-slate-400">
                {activeLocation.seekerHighlight}
              </p>
            </div>

            <div className="rounded-2xl border border-emerald-500/25 bg-slate-950 p-6 text-white">
              <div className="flex items-center gap-2 text-emerald-400">
                <Sparkles className="h-5 w-5" />
                <h2 className="font-display text-lg font-bold text-white">
                  Run a Hostel in {activeLocation.city}?
                </h2>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-slate-300">
                {activeLocation.ownerHighlight}
              </p>
              <div className="mt-5 flex flex-wrap gap-3">
                <Link
                  to="/#request-demo"
                  className="pg-btn-primary inline-flex min-h-[42px] items-center gap-2 rounded-full px-4 py-2 text-sm font-bold"
                >
                  <span>Request Free Demo</span>
                  <ArrowRight className="h-4 w-4" />
                </Link>
                <Link
                  to="/"
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-full border border-white/20 bg-white/10 px-4 py-2 text-sm font-semibold text-white hover:bg-white/20"
                >
                  <ShieldCheck className="h-4 w-4 text-emerald-400" />
                  <span>See Owner Features</span>
                </Link>
              </div>
            </div>
          </section>
        )}

        {/* Regional India Coverage Index (AP First -> TS -> Pan-India) */}
        <section className="pg-card-static mt-12 p-6 sm:p-8">
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            Explore Hostels &amp; PG Hubs Across India
          </h2>
          <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
            Focused across Andhra Pradesh &amp; Telangana college belts and major university &amp; IT corridors nationwide.
          </p>

          <div className="mt-6 space-y-6">
            {groupedRegions.map(({ region, items }) => (
              <div key={region}>
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-400">
                  {region}
                </h3>
                <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                  {items.map((loc) => {
                    const selected = activeLocation?.slug === loc.slug;
                    return (
                      <Link
                        key={loc.slug}
                        to={`/hostels/${loc.slug}`}
                        className={`rounded-xl border p-3.5 transition-colors ${
                          selected
                            ? 'border-emerald-600 bg-emerald-50/70 dark:border-emerald-500 dark:bg-emerald-950/40'
                            : 'border-slate-200 bg-[#FAFCFB] hover:border-emerald-500/50 hover:bg-white dark:border-slate-800 dark:bg-slate-950 dark:hover:bg-slate-900'
                        }`}
                      >
                        <p className="font-display text-sm font-bold text-slate-900 dark:text-white">
                          {loc.city}
                          <span className="ml-1.5 text-xs font-normal text-slate-500 dark:text-slate-400">
                            {loc.state}
                          </span>
                        </p>
                        <p className="mt-1 line-clamp-1 text-xs text-slate-600 dark:text-slate-400">
                          {loc.famousAreas.slice(0, 3).join(' · ')}
                        </p>
                      </Link>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}
