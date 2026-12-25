import { Select } from '../components/ui/Select';
import { useEffect, useMemo, useState } from 'react';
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
  Sparkles,
  Star,
} from 'lucide-react';
import { PublicFooter } from '../components/public/PublicFooter';
import { PublicNavbar } from '../components/public/PublicNavbar';
import { SeoHead } from '../components/seo/SeoHead';
import { ImageWithFallback } from '../components/ui/ImageWithFallback';
import {
  buildHostelDirectoryItemListJsonLd,
} from '../data/seoSchemas';
import {
  findSeoLocationBySlug,
  getSeoLocationsByRegion,
  SEO_LOCATIONS,
} from '../data/seoLocations';
import { apiFetch } from '../lib/api';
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

export function HostelDirectoryPage() {
  const { locationSlug } = useParams<{ locationSlug?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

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
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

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
    apiFetch<{ properties: PublicPropertyCard[]; hubs?: AutoExtractedLocationHub[] }>(
      `/api/public/properties${qs ? `?${qs}` : ''}`
    )
      .then((res) => {
        if (active) {
          setListings(res.properties);
          if (Array.isArray(res.hubs)) {
            setDbHubs(res.hubs);
          }
        }
      })
      .catch((err) => {
        if (active) setFetchError(err instanceof Error ? err.message : 'Unable to load listings.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [activeLocation, gender, query, userCoords, radiusKm, sortBy]);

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

  return (
    <div className="min-h-screen bg-[#FAFCFB] text-slate-900 dark:bg-[#030712] dark:text-slate-100">
      <SeoHead
        title={pageTitle}
        description={pageDescription}
        canonicalPath={canonicalPath}
        jsonLdId="pgmantra-directory-jsonld"
        jsonLd={jsonLd}
      />

      <PublicNavbar primaryCtaLabel="List Your Hostel" primaryCtaHref="/#request-demo" />

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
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

        {/* Location Hero & Search Filter Bar */}
        <section className="pg-card-static mt-4 p-6 sm:p-8">
          <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-3xl">
              <p className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50/80 px-3 py-1 text-xs font-semibold text-[#065F46] dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300">
                <MapPin className="h-3.5 w-3.5 text-[#10B981]" />
                {activeLocation
                  ? `${activeLocation.city}, ${activeLocation.state}`
                  : 'Andhra Pradesh · Telangana · Pan-India'}
              </p>
              <h1 className="mt-3 font-display text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
                {activeLocation
                  ? `Hostels & PGs in ${activeLocation.city}`
                  : 'Search Student Hostels & PGs Across India'}
              </h1>
              <p className="mt-2.5 text-base leading-relaxed text-slate-600 dark:text-slate-300">
                {activeLocation
                  ? activeLocation.tagline
                  : 'Starting across major AP & TS college belts like Guntur, Vijayawada, Visakhapatnam, Tirupati, and Hyderabad — expanding across Bengaluru, Chennai, Pune, Mumbai, Delhi NCR, and beyond.'}
              </p>
            </div>
            {activeLocation && (
              <div className="shrink-0 rounded-2xl border border-slate-200 bg-[#FAFCFB] px-4 py-3 text-sm dark:border-slate-800 dark:bg-slate-950">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Typical Monthly Sharing</p>
                <p className="mt-0.5 font-mono font-bold tabular-nums text-[#065F46] dark:text-emerald-400">
                  {activeLocation.typicalMonthlyRentRange}
                </p>
              </div>
            )}
          </div>

          <div className="mt-6 grid gap-3 md:grid-cols-12">
            <div className="relative md:col-span-5">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={
                  activeLocation
                    ? `Search areas in ${activeLocation.city} (e.g. ${activeLocation.famousAreas[0]})`
                    : 'Search hostel, landmark, college or city'
                }
                aria-label="Search hostels and college areas"
                className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 dark:border-slate-800 dark:bg-[#050A14] dark:text-white"
              />
            </div>

              <div className="flex gap-1.5 md:col-span-2">
                <button
                  type="button"
                  onClick={requestNearMeLocation}
                  disabled={locating}
                  className={`inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                    userCoords
                      ? 'border-emerald-500 bg-emerald-500/10 text-[#065F46] dark:border-emerald-400 dark:text-emerald-300'
                      : 'border-slate-200 bg-[#FAFCFB] text-slate-700 hover:border-emerald-500/50 dark:border-slate-800 dark:bg-[#050A14] dark:text-slate-200'
                  }`}
                >
                  <LocateFixed className="h-3.5 w-3.5 shrink-0" />
                  <span>{locating ? 'Locating…' : userCoords ? `Near ${userCoords.label || 'Me'}` : 'Near Me (GPS)'}</span>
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
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-200 px-2.5 text-xs font-semibold text-slate-500 hover:text-slate-800 dark:border-slate-800 dark:text-slate-400"
                  >
                    ✕
                  </button>
                )}
              </div>

            <div className="md:col-span-2">
              <Select
                aria-label="Select city"
                value={activeLocation?.slug ?? ''}
                onChange={(e) => navigate(e.target.value ? `/hostels/${e.target.value}` : '/hostels')}
                className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 text-sm text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 dark:border-slate-800 dark:bg-[#050A14] dark:text-white"
              >
                <option value="">All Cities (India)</option>
                {SEO_LOCATIONS.map((loc) => (
                  <option key={loc.slug} value={loc.slug}>
                    {loc.city} — {loc.state}
                  </option>
                ))}
              </Select>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 md:col-span-3">
              {(['ALL', 'BOYS', 'GIRLS', 'COED'] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => handleGenderChange(g)}
                  className={`min-h-[40px] flex-1 rounded-full px-2.5 text-xs font-semibold transition-colors ${
                    gender === g
                      ? 'bg-[#065F46] text-white shadow-2xs'
                      : 'border border-slate-200 bg-white text-slate-700 hover:border-emerald-500/40 hover:text-[#065F46] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                  }`}
                >
                  {g === 'ALL' ? 'All' : g === 'BOYS' ? 'Boys' : g === 'GIRLS' ? 'Girls' : 'Co-Ed'}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3.5 text-xs dark:border-slate-800/80">
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                <span>Sort:</span>
                <Select
                  aria-label="Sort hostel listings"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                  className="min-h-[34px] rounded-lg border border-slate-200 bg-[#FAFCFB] px-2.5 text-xs font-semibold dark:border-slate-800 dark:bg-[#050A14]"
                >
                  <option value="recommended">Recommended</option>
                  <option value="nearest">Nearest First</option>
                  <option value="rating">Top Rated</option>
                  <option value="price_low">Lowest Monthly Rent</option>
                </Select>
              </label>
              {query.trim().length >= 2 && (
                <button
                  type="button"
                  onClick={handleUseTypedAreaPin}
                  disabled={locating}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 text-xs font-semibold text-cyan-800 hover:bg-cyan-500/20 dark:text-cyan-300"
                >
                  <MapPin className="h-3 w-3" />
                  <span>Pin "{query.trim()}"</span>
                </button>
              )}
              {userCoords && (
                <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                  <span>Radius:</span>
                  <Select
                    aria-label="Filter distance radius"
                    value={radiusKm}
                    onChange={(e) => setRadiusKm(e.target.value)}
                    className="min-h-[34px] rounded-lg border border-slate-200 bg-[#FAFCFB] px-2.5 text-xs font-semibold dark:border-slate-800 dark:bg-[#050A14]"
                  >
                    <option value="">Any distance</option>
                    <option value="1">Within 1 km</option>
                    <option value="2">Within 2 km</option>
                    <option value="5">Within 5 km</option>
                    <option value="10">Within 10 km</option>
                    <option value="25">Within 25 km</option>
                  </Select>
                </label>
              )}
            </div>
            {locationNotice && (
              <p className="text-xs text-amber-700 dark:text-amber-300">{locationNotice}</p>
            )}
          </div>

          {activeLocation && (
            <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Popular areas in {activeLocation.city}:
              </span>
              {activeLocation.famousAreas.map((area) => (
                <button
                  key={area}
                  type="button"
                  onClick={() => applyAreaFilter(area)}
                  className="rounded-full border border-slate-200 bg-[#FAFCFB] px-3 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-emerald-500/60 hover:text-[#065F46] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
                >
                  {area}
                </button>
              ))}
              {query && (
                <button
                  type="button"
                  onClick={() => applyAreaFilter('')}
                  className="text-xs font-semibold text-[#065F46] hover:underline dark:text-emerald-400"
                >
                  Clear filter
                </button>
              )}
            </div>
          )}

          {dbHubs.length > 0 && (() => {
            const PREVIEW_COUNT = 4;
            const visibleHubs = showAllHubs ? dbHubs : dbHubs.slice(0, PREVIEW_COUNT);
            const hiddenCount = Math.max(0, dbHubs.length - PREVIEW_COUNT);
            return (
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Live Hostel Locations &amp; Colleges:
                </span>
                {visibleHubs.map((hub) => (
                  <Link
                    key={hub.slug}
                    to={`/hostels/${hub.slug}`}
                    className="rounded-full border border-emerald-600/30 bg-emerald-50/70 px-3 py-1 text-xs font-semibold text-[#065F46] transition-colors hover:bg-emerald-100 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300"
                  >
                    {hub.label} ({hub.hostelCount})
                  </Link>
                ))}
                {hiddenCount > 0 && (
                  <button
                    type="button"
                    aria-expanded={showAllHubs}
                    onClick={() => setShowAllHubs((prev) => !prev)}
                    className="rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-700 transition-colors hover:border-emerald-500 hover:text-[#065F46] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-emerald-600 dark:hover:text-emerald-300"
                  >
                    {showAllHubs ? 'Show less' : `+${hiddenCount} more`}
                  </button>
                )}
              </div>
            );
          })()}
        </section>

        {/* Live Search Listings */}
        <section className="mt-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-xl font-bold text-slate-900 dark:text-white">
              {loading
                ? 'Searching verified hostel listings…'
                : `${listings.length} verified ${listings.length === 1 ? 'hostel' : 'hostels'} available`}
            </h2>
            {activeLocation && (
              <Link to="/hostels" className="text-xs font-semibold text-[#065F46] hover:underline dark:text-emerald-400">
                View all cities
              </Link>
            )}
          </div>

          {fetchError && (
            <div role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
              {fetchError}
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
                  <div className="aspect-16/9 w-full overflow-hidden bg-slate-100 dark:bg-slate-800">
                    <ImageWithFallback
                      src={resolveHostelPhotoSrc(pg.photos[0], idx)}
                      alt={`${pg.name} in ${pg.locality}, ${pg.city}`}
                      className="h-full w-full object-cover"
                      fallbackTitle={pg.name}
                    />
                  </div>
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

            <div className="rounded-2xl border border-[#0F3D34] bg-[#062822] p-6 text-white">
              <div className="flex items-center gap-2 text-emerald-300">
                <Sparkles className="h-5 w-5 text-[#10B981]" />
                <h2 className="font-display text-lg font-bold text-white">
                  Run a Hostel in {activeLocation.city}?
                </h2>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-emerald-100/85">
                {activeLocation.ownerHighlight}
              </p>
              <div className="mt-5 flex flex-wrap gap-3">
                <Link
                  to="/#request-demo"
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-full bg-[#10B981] px-4 py-2 text-sm font-bold text-[#062822] hover:bg-emerald-400"
                >
                  <span>Request Free Demo</span>
                  <ArrowRight className="h-4 w-4" />
                </Link>
                <Link
                  to="/"
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-full border border-emerald-400/40 bg-[#065F46]/40 px-4 py-2 text-sm font-semibold text-white hover:bg-[#065F46]"
                >
                  <ShieldCheck className="h-4 w-4 text-emerald-300" />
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
