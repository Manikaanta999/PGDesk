import { Select } from '../components/ui/Select';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  ArrowLeft,
  ArrowRight,
  Award,
  CheckCircle2,
  ExternalLink,
  Facebook,
  Instagram,
  MapPin,
  MessageCircle,
  Phone,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Star,
  Youtube,
} from 'lucide-react';
import { PublicFooter } from '../components/public/PublicFooter';
import { PublicNavbar } from '../components/public/PublicNavbar';
import { HostelVideoPlayer } from '../components/public/HostelVideoPlayer';
import { AccessibleModal } from '../components/ui/AccessibleModal';
import { DuplicateConflictBanner } from '../components/ui/DuplicateConflictBanner';
import { SeoHead } from '../components/seo/SeoHead';
import { buildPropertyLodgingJsonLd } from '../data/seoSchemas';
import { ImageWithFallback } from '../components/ui/ImageWithFallback';
import { useToast } from '../context/ToastContext';
import { apiFetch } from '../lib/api';
import { type DuplicateConflictInfo, parseDuplicateConflict, useSubmissionLock } from '../lib/duplicateProtection';
import { formatIndianPhone, formatINR, isExternalMessagingDisabled } from '../lib/format';
import { resolveHostelPhotoSrc } from '../lib/hostelPhotos';
import { recordViewedHostelMemory } from '../lib/visitorMemory';
import {
  buildHostelTelHref,
  buildHostelWhatsAppHref,
  formatPublicBedAvailability,
} from '../lib/socialLinks';
import {
  computeOverallScaleRating,
  RATING_FEATURES,
  RATING_SCALE_LABELS,
  type HostelRatingAggregate,
  type RatingFeatureKey,
  type SubFeatureRatings,
} from '../lib/ratingPolicy';

interface RoomSummary {
  roomType: string;
  minRent?: number;
  rentPerBed?: number;
  vacantBeds: number;
  totalBeds: number;
  acAvailable?: boolean;
  isAc?: boolean;
  hasNonAc?: boolean;
}

interface PropertyReviewItem {
  id: number;
  reviewerName: string;
  stayDurationLabel: string;
  rating: number;
  exactOverall?: number;
  subRatings?: SubFeatureRatings | null;
  title: string;
  comment: string;
  isVerifiedStay: boolean;
  createdAt: string;
}

interface PublicPropertyDetail {
  id: number;
  name: string;
  slug: string;
  address: string;
  locality: string;
  city: string;
  latitude?: number | null;
  longitude?: number | null;
  nearbyLandmarks?: string[];
  genderType: 'BOYS' | 'GIRLS' | 'COED';
  amenities: string[];
  photos: string[];
  videos?: string[];
  rules: string[];
  contactName: string;
  contactPhone: string;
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
  roomSummary: RoomSummary[];
  avgRating?: number | null;
  reviewCount?: number;
  ratingSummary?: HostelRatingAggregate;
  softwareFeatures?: {
    isSoftwarePowered: boolean;
    hasWhatsappAlerts: boolean;
    hasDigitalReceipts: boolean;
    hasStudentPortal: boolean;
  };
  listingOrigin?: string;
  ownerClaimStatus?: string;
  isOwnerConfigured?: boolean;
  reviews?: PropertyReviewItem[];
}

const formSchema = z.object({
  name: z.string().trim().min(2, 'Your name is required').max(100),
  phone: z
    .string()
    .trim()
    .refine((val) => {
      const digits = val.replace(/\D/g, '');
      return digits.length === 10 || (digits.length === 12 && digits.startsWith('91'));
    }, 'Enter a valid 10-digit Indian mobile number'),
  email: z.string().trim().email('Invalid email').optional().or(z.literal('')),
  preferredRoomType: z.enum(['SINGLE', 'DOUBLE', 'TRIPLE', 'DORM']),
  moveInDate: z.string().trim().max(32).optional(),
  message: z.string().trim().max(600),
  website: z.string().max(0).optional(),
});
type EnquiryFormValues = z.infer<typeof formSchema>;

export function PublicListingPage() {
  const { slug } = useParams<{ slug: string }>();
  const [property, setProperty] = useState<PublicPropertyDetail | null>(null);
  const [orgName, setOrgName] = useState('PGMantra Partner');
  const [appOrigin, setAppOrigin] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const [revName, setRevName] = useState('');
  const [revStay, setRevStay] = useState('Resident');
  const [foodNotProvided, setFoodNotProvided] = useState(false);
  const [subRatings, setSubRatings] = useState<SubFeatureRatings>({
    food: 4,
    ambience: 4,
    maintenance: 4,
    cleanliness: 4,
    safety: 5,
    valueForMoney: 4,
  });
  const [revNotice, setRevNotice] = useState<{ held: boolean; message: string } | null>(null);
  const [revBusy, setRevBusy] = useState(false);
  const [clientToken] = useState<string>(() => {
    try {
      const existing = window.localStorage.getItem('pgmantra_rater_id');
      if (existing) return existing;
      const generated =
        typeof window.crypto?.randomUUID === 'function'
          ? window.crypto.randomUUID()
          : `pg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      window.localStorage.setItem('pgmantra_rater_id', generated);
      return generated;
    } catch {
      return '';
    }
  });

  // Owner handover / claim request state for Admin-curated reference listings
  const [claimOpen, setClaimOpen] = useState(false);
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimSubmitted, setClaimSubmitted] = useState(false);
  const [claimConflict, setClaimConflict] = useState<DuplicateConflictInfo | null>(null);
  const [enquiryConflict, setEnquiryConflict] = useState<DuplicateConflictInfo | null>(null);
  const enquiryLock = useSubmissionLock('enq');
  const claimLock = useSubmissionLock('claim');
  const reviewInFlightRef = useRef(false);
  const [claimForm, setClaimForm] = useState({
    claimantName: '',
    claimantEmail: '',
    claimantPhone: '',
    requestedAccountTier: 'LISTING_ONLY' as 'LISTING_ONLY' | 'LISTING_AND_SOFTWARE',
    verificationNote: '',
  });
  const { showToast } = useToast();

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<EnquiryFormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      name: '',
      phone: '',
      email: '',
      preferredRoomType: 'DOUBLE',
      moveInDate: '',
      message: '',
      website: '',
    },
  });

  useEffect(() => {
    if (!slug) return;
    setLoading(true);
    apiFetch<{ property: PublicPropertyDetail; organization: { name: string } | null; appUrl?: string }>(
      `/api/public/properties/${slug}`
    )
      .then((res) => {
        setProperty(res.property);
        recordViewedHostelMemory({
          slug: res.property.slug,
          name: res.property.name,
          city: res.property.city,
        });
        if (res.organization?.name) setOrgName(res.organization.name);
        if (res.appUrl) setAppOrigin(res.appUrl.replace(/\/$/, ''));
      })
      .catch((err) => setError(err.message || 'Listing not found'))
      .finally(() => setLoading(false));
  }, [slug]);

  const onSubmit = async (values: EnquiryFormValues) => {
    if (!property) return;
    await enquiryLock.runLocked(async (idempotencyKey) => {
      setEnquiryConflict(null);
      try {
        await apiFetch('/api/public/enquiries', {
          method: 'POST',
          body: JSON.stringify({ ...values, propertyId: property.id, idempotencyKey }),
        });
        setSubmitted(true);
        reset();
        showToast('Enquiry sent! Manager will contact you shortly.');
      } catch (err: any) {
        const parsed = parseDuplicateConflict(err);
        if (parsed) {
          setEnquiryConflict(parsed);
        } else {
          showToast(err.message || 'Could not submit enquiry', 'error');
        }
      }
    });
  };

  const effectiveSubRatings: SubFeatureRatings = {
    ...subRatings,
    food: foodNotProvided ? null : (subRatings.food ?? 4),
  };
  const liveScalePreview = computeOverallScaleRating(effectiveSubRatings);

  const submitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!property || revBusy || reviewInFlightRef.current) return;
    reviewInFlightRef.current = true;
    setRevBusy(true);
    setRevNotice(null);
    try {
      const res = await apiFetch<{
        review: PropertyReviewItem;
        moderationStatus: string;
        heldForVerification?: boolean;
        ratingSummary?: HostelRatingAggregate;
        message: string;
      }>(`/api/public/properties/${property.slug}/reviews`, {
        method: 'POST',
        body: JSON.stringify({
          reviewerName: revName,
          stayDurationLabel: revStay,
          subRatings: effectiveSubRatings,
          clientToken,
          website: '',
        }),
      });
      if (!res.heldForVerification) {
        setProperty((prev) => {
          if (!prev) return prev;
          const nextReviews = [
            res.review,
            ...(prev.reviews ?? []).filter((r) => r.id !== res.review.id),
          ];
          const nextSummary = res.ratingSummary ?? prev.ratingSummary;
          return {
            ...prev,
            reviews: nextReviews,
            ratingSummary: nextSummary,
            reviewCount: nextSummary?.reviewCount ?? nextReviews.length,
            avgRating: nextSummary?.avgRating ?? prev.avgRating,
          };
        });
      }
      setRevName('');
      setRevNotice({
        held: Boolean(res.heldForVerification),
        message: res.message || 'Rating recorded!',
      });
      showToast(res.message || 'Rating published!');
    } catch (err: any) {
      showToast(err.message || 'Could not publish rating.', 'error');
    } finally {
      reviewInFlightRef.current = false;
      setRevBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-12">
        <div className="h-8 w-64 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
        <div className="mt-6 h-80 w-full animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      </div>
    );
  }

  if (error || !property) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-20 text-center">
        <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
          Listing Unavailable
        </h1>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">{error}</p>
        <Link
          to="/hostels"
          className="mt-6 inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Browse Hostels
        </Link>
      </div>
    );
  }

  const originForSchema =
    appOrigin ||
    (typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin.replace(/\/$/, '')
      : 'https://pgmantra.in');
  const citySlug = property.city.toLowerCase().replace(/[^a-z0-9]+/g, '-');

  return (
    <div className="pg-canvas-grid min-h-screen text-slate-900 dark:text-slate-100">
      <SeoHead
        title={`${property.name} — ${property.locality}, ${property.city} | PGMantra`}
        description={`${property.genderType === 'BOYS' ? 'Boys' : property.genderType === 'GIRLS' ? 'Girls' : 'Co-Ed'} hostel in ${property.locality}, ${property.city}. ${property.vacantBeds} beds available starting from ${formatINR(property.minRent)}/month.`}
        canonicalPath={`/pg/${property.slug}`}
        jsonLdId="pg-listing-jsonld"
        jsonLd={[
          buildPropertyLodgingJsonLd({
            baseUrl: originForSchema,
            slug: property.slug,
            name: property.name,
            description: property.description,
            city: property.city,
            locality: property.locality,
            address: property.address,
            genderType: property.genderType,
            minRent: property.minRent,
            maxRent: property.maxRent,
            vacantBeds: property.vacantBeds,
            totalBeds: property.totalBeds,
            vacantBedsIsTenPlus: property.vacantBedsIsTenPlus,
            contactPhone: property.contactPhone,
            socialLinks: property.socialLinks,
            nearbyLandmarks: property.nearbyLandmarks,
            latitude: property.latitude,
            longitude: property.longitude,
            amenities: property.amenities,
            photos: property.photos,
            reviewCount: property.reviewCount,
            averageRating: property.avgRating,
            reviews: property.reviews,
          }),
          {
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'Home', item: `${originForSchema}/` },
              { '@type': 'ListItem', position: 2, name: 'Hostels', item: `${originForSchema}/hostels` },
              { '@type': 'ListItem', position: 3, name: property.city, item: `${originForSchema}/hostels/${citySlug}` },
              { '@type': 'ListItem', position: 4, name: property.name, item: `${originForSchema}/pg/${property.slug}` },
            ],
          },
        ]}
      />
      <PublicNavbar
        rightMeta={`Managed by ${orgName}`}
        primaryCtaLabel="Schedule Visit"
        primaryCtaHref="#enquire"
      />

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-12">
        <Link
          to="/hostels"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          All Hostels &amp; Cities
        </Link>

        <div className="mt-4 flex flex-col justify-between gap-4 border-b border-slate-200 pb-6 md:flex-row md:items-end dark:border-slate-800">
          <div>
            <p className="text-xs font-semibold text-teal-700 dark:text-teal-400">
              {property.genderType === 'BOYS'
                ? 'Boys PG Residence'
                : property.genderType === 'GIRLS'
                  ? 'Girls PG Residence'
                  : 'Co-Ed Residence'}{' '}
              ·{' '}
              {property.isOwnerConfigured === false
                ? 'Reference Listing · Owner Setup Pending'
                : formatPublicBedAvailability({
                    vacantBeds: property.vacantBeds,
                    totalBeds: property.totalBeds,
                    vacantBedsIsTenPlus: property.vacantBedsIsTenPlus,
                    isSoftwarePowered: property.softwareFeatures?.isSoftwarePowered,
                    style: 'overview',
                  })}
            </p>
            <h1 className="mt-1.5 font-display text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
              {property.name}
            </h1>
            <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
              <MapPin className="h-4 w-4 shrink-0 text-slate-400" />
              <span>
                {property.address}, {property.locality}, {property.city}
              </span>
              {(typeof property.latitude === 'number' && typeof property.longitude === 'number') ||
              property.address ? (
                <a
                  href={
                    typeof property.latitude === 'number' && typeof property.longitude === 'number'
                      ? `https://www.google.com/maps/dir/?api=1&destination=${property.latitude},${property.longitude}`
                      : `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
                          [property.address, property.locality, property.city].filter(Boolean).join(', ')
                        )}`
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-xs font-semibold text-[#065F46] hover:border-emerald-500/50 dark:border-slate-700 dark:bg-slate-900 dark:text-emerald-300"
                >
                  <span>Directions</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              ) : null}
              {typeof property.avgRating === 'number' && (property.reviewCount ?? 0) > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2.5 py-0.5 text-xs font-bold text-amber-700 dark:text-amber-300">
                  <Star className="h-3.5 w-3.5 fill-current" />
                  <span>{property.avgRating.toFixed(1)} · {property.reviewCount} reviews</span>
                </span>
              )}
            </p>
          </div>
          <div className="text-left md:text-right">
            <p className="text-xs text-slate-500 dark:text-slate-400">Monthly Tariff Range</p>
            <p className="font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
              {property.minRent > 0 ? `${formatINR(property.minRent)} – ${formatINR(property.maxRent)}` : 'Call for tariff'}
            </p>
          </div>
        </div>

        {property.isOwnerConfigured === false && (
          <section className="mt-6 rounded-2xl border border-amber-500/40 bg-amber-50/80 p-4 sm:p-5 dark:border-amber-700/50 dark:bg-amber-950/30">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div className="space-y-1">
                <p className="font-display text-sm font-bold text-amber-900 dark:text-amber-200">
                  Reference Listing — Hostel Owner Has Not Configured Account Yet
                </p>
                <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-300/90">
                  PGMantra listed this hostel for student directory reference. Monthly rent, mobile contact, amenities, and vacant beds shown here are for reference only and may change — please ask the owner to configure their account for verified live values.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setClaimSubmitted(false);
                  setClaimOpen(true);
                }}
                className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-700 dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400"
              >
                <span>Own this hostel? Claim &amp; Configure</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </section>
        )}

        {property.softwareFeatures?.isSoftwarePowered && (
          <section className="mt-6 rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-4 sm:p-5 dark:border-emerald-500/25 dark:bg-emerald-950/25">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-[#065F46] dark:text-emerald-400" />
                <span className="font-display text-sm font-bold text-slate-900 dark:text-white">
                  PGMantra Verified Software Residence
                </span>
              </div>
              <div className="flex flex-wrap gap-2 text-xs font-semibold">
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-3 py-1 text-[#065F46] dark:text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Automated WhatsApp Rent Alerts
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-3 py-1 text-[#065F46] dark:text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Instant Digital Payment Receipts
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/15 px-3 py-1 text-cyan-800 dark:text-cyan-300">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Student Portal &amp; Complaint Tracker
                </span>
              </div>
            </div>
          </section>
        )}

        {/* Photo Gallery — Unclaimed location stubs show no generic stock room photos */}
        {property.isOwnerConfigured === false && property.photos.length === 0 ? (
          <div className="pg-card-static mt-6 p-6">
            <div className="flex items-start gap-3">
              <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 text-[#065F46] dark:bg-emerald-500/15 dark:text-emerald-400">
                <MapPin className="h-5 w-5" />
              </span>
              <div>
                <p className="font-display text-base font-bold text-slate-900 dark:text-white">
                  Directory Location Reference · {property.locality}, {property.city}
                </p>
                <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  Owner has not activated their PGMantra listing yet, so room photos, exact monthly tariffs, and WhatsApp direct enquiries are not live here yet.
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-6 grid gap-4 md:grid-cols-4">
            <div className="aspect-16/10 overflow-hidden rounded-xl border border-slate-200 md:col-span-2 md:row-span-2 md:aspect-auto dark:border-slate-800">
              <ImageWithFallback
                src={resolveHostelPhotoSrc(property.photos[0], 0)}
                alt={`${property.name} main view`}
                className="h-full w-full object-cover"
                fallbackTitle={property.name}
              />
            </div>
            {property.photos.slice(1, 5).map((photo, idx) => (
              <div
                key={idx}
                className="aspect-4/3 overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800"
              >
                <ImageWithFallback
                  src={resolveHostelPhotoSrc(photo, idx + 1)}
                  alt={`${property.name} room ${idx + 1}`}
                  className="h-full w-full object-cover"
                />
              </div>
            ))}
          </div>
        )}

        <HostelVideoPlayer
          videos={property.videos ?? []}
          hostelName={property.name}
          posterUrl={resolveHostelPhotoSrc(property.photos[0], 0) ?? undefined}
        />

        {/* Details + Enquiry Split */}
        <div className="mt-10 grid gap-8 lg:grid-cols-12">
          <div className="space-y-8 lg:col-span-7">
            <section>
              <h2 className="font-display text-xl font-semibold text-slate-900 dark:text-white">
                About the Residence
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                {property.description}
              </p>

              {(property.contactPhone ||
                property.socialLinks?.instagramUrl ||
                property.socialLinks?.facebookUrl ||
                property.socialLinks?.youtubeUrl) && (
                <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#080F1E]">
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Direct Contact &amp; Hostel Social Pages
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-2.5">
                    {buildHostelTelHref(property.contactPhone) && (
                      <a
                        href={buildHostelTelHref(property.contactPhone)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-800 active:scale-95 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
                      >
                        <Phone className="h-3.5 w-3.5 text-[#065F46] dark:text-emerald-400" />
                        <span>Call {formatIndianPhone(property.contactPhone)}</span>
                      </a>
                    )}
                    {buildHostelWhatsAppHref(property.contactPhone, property.name) &&
                      !isExternalMessagingDisabled() && (
                        <a
                          href={buildHostelWhatsAppHref(property.contactPhone, property.name)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-emerald-600/35 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-[#065F46] active:scale-95 hover:bg-emerald-100 dark:border-emerald-700/60 dark:bg-emerald-950/50 dark:text-emerald-300"
                        >
                          <MessageCircle className="h-3.5 w-3.5" />
                          <span>WhatsApp Hostel</span>
                        </a>
                      )}
                    {property.socialLinks?.instagramUrl && (
                      <a
                        href={property.socialLinks.instagramUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-pink-500/30 bg-pink-50/70 px-3.5 py-2 text-xs font-semibold text-pink-700 active:scale-95 hover:bg-pink-100/80 dark:border-pink-800/50 dark:bg-pink-950/35 dark:text-pink-300"
                      >
                        <Instagram className="h-3.5 w-3.5" />
                        <span>Instagram</span>
                      </a>
                    )}
                    {property.socialLinks?.facebookUrl && (
                      <a
                        href={property.socialLinks.facebookUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-blue-500/30 bg-blue-50/70 px-3.5 py-2 text-xs font-semibold text-blue-700 active:scale-95 hover:bg-blue-100/80 dark:border-blue-800/50 dark:bg-blue-950/35 dark:text-blue-300"
                      >
                        <Facebook className="h-3.5 w-3.5" />
                        <span>Facebook</span>
                      </a>
                    )}
                    {property.socialLinks?.youtubeUrl && (
                      <a
                        href={property.socialLinks.youtubeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-50/70 px-3.5 py-2 text-xs font-semibold text-rose-700 active:scale-95 hover:bg-rose-100/80 dark:border-rose-800/50 dark:bg-rose-950/35 dark:text-rose-300"
                      >
                        <Youtube className="h-3.5 w-3.5" />
                        <span>YouTube</span>
                      </a>
                    )}
                  </div>
                </div>
              )}
            </section>

            <section>
              <h2 className="font-display text-xl font-semibold text-slate-900 dark:text-white">
                Room Options &amp; Live Availability
              </h2>
              {/* Mobile Cards (no sideways scrolling required) */}
              <div className="mt-3 space-y-2.5 sm:hidden">
                {property.roomSummary.length === 0 ? (
                  <div className="pg-card-static px-4 py-4 text-center text-sm text-slate-500 dark:text-slate-400">
                    Call or send an enquiry to confirm room sharing &amp; current tariff.
                  </div>
                ) : (
                  property.roomSummary.map((r) => {
                    const rowRent = r.minRent ?? r.rentPerBed ?? 0;
                    const hasAc = Boolean(r.acAvailable ?? r.isAc);
                    const hasNonAc = r.hasNonAc ?? !hasAc;
                    const acLabel = hasAc && hasNonAc ? 'AC & Non-AC' : hasAc ? 'AC' : 'Non-AC';
                    return (
                      <div key={`m-${r.roomType}`} className="pg-card-static flex items-center justify-between gap-3 px-4 py-3 text-sm">
                        <div>
                          <p className="font-semibold text-slate-900 dark:text-slate-100">
                            {r.roomType.charAt(0) + r.roomType.slice(1).toLowerCase()} Sharing
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {acLabel} · <span className="font-mono text-[#065F46] dark:text-emerald-400">{r.vacantBeds} / {r.totalBeds} free</span>
                          </p>
                        </div>
                        <span className="shrink-0 font-mono text-sm font-bold tabular-nums text-slate-900 dark:text-white">
                          {rowRent > 0 ? `From ${formatINR(rowRent)}` : 'Call'}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
              <div className="pg-card-static mt-3 hidden overflow-x-auto sm:block">
                <table className="w-full min-w-[520px] text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium uppercase tracking-wide text-slate-500 dark:border-white/10 dark:bg-[#050A14] dark:text-slate-400">
                    <tr>
                      <th className="px-4 py-3">Sharing Type</th>
                      <th className="px-4 py-3">AC / Non-AC</th>
                      <th className="px-4 py-3 text-right">Monthly Rent</th>
                      <th className="px-4 py-3 text-right">Vacant Beds</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {property.roomSummary.length === 0 ? (
                      <tr>
                        <td
                          colSpan={4}
                          className="px-4 py-5 text-center text-sm text-slate-500 dark:text-slate-400"
                        >
                          Call or send an enquiry to confirm room sharing &amp; current tariff.
                        </td>
                      </tr>
                    ) : (
                      property.roomSummary.map((r) => {
                        const rowRent = r.minRent ?? r.rentPerBed ?? 0;
                        const hasAc = Boolean(r.acAvailable ?? r.isAc);
                        const hasNonAc = r.hasNonAc ?? !hasAc;
                        const acLabel = hasAc && hasNonAc ? 'AC & Non-AC' : hasAc ? 'AC' : 'Non-AC';
                        return (
                          <tr key={r.roomType}>
                            <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100">
                              {r.roomType.charAt(0) + r.roomType.slice(1).toLowerCase()} Sharing
                            </td>
                            <td className="px-4 py-3 text-slate-600 dark:text-slate-400">
                              {acLabel}
                            </td>
                            <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                              {rowRent > 0 ? `From ${formatINR(rowRent)}` : 'Call for tariff'}
                            </td>
                            <td className="px-4 py-3 text-right font-mono tabular-nums text-[#065F46] dark:text-emerald-400">
                              {r.vacantBeds} / {r.totalBeds}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            <section>
              <h2 className="font-display text-xl font-semibold text-slate-900 dark:text-white">
                Included Amenities
              </h2>
              {property.amenities.length === 0 ? (
                <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
                  Contact hostel management to confirm included amenities.
                </p>
              ) : (
                <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                  {property.amenities.map((a) => (
                    <div
                      key={a}
                      className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-700 dark:border-slate-800 dark:bg-[#080F1E] dark:text-slate-300"
                    >
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-[#10B981]" />
                      <span>{a}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {Array.isArray(property.nearbyLandmarks) && property.nearbyLandmarks.length > 0 && (
              <section>
                <h2 className="font-display text-xl font-semibold text-slate-900 dark:text-white">
                  Nearby Colleges &amp; Landmarks
                </h2>
                <div className="mt-3 flex flex-wrap gap-2">
                  {property.nearbyLandmarks.map((lm) => (
                    <span
                      key={lm}
                      className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 dark:border-slate-800 dark:bg-[#080F1E] dark:text-slate-200"
                    >
                      <MapPin className="h-3.5 w-3.5 text-[#10B981]" />
                      {lm}
                    </span>
                  ))}
                </div>
              </section>
            )}

            <section>
              <h2 className="font-display text-xl font-semibold text-slate-900 dark:text-white">
                House Rules
              </h2>
              {property.rules.length === 0 ? (
                <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
                  Standard hostel discipline and prior move-out notice terms apply.
                </p>
              ) : (
                <ul className="mt-3 space-y-2 text-sm text-slate-600 dark:text-slate-300">
                  {property.rules.map((rule) => (
                    <li key={rule} className="flex items-start gap-2">
                      <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
                      <span>{rule}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Sub-Feature Scale Ratings & Best Hostel Features */}
            <section id="ratings" className="border-t border-slate-200 pt-8 dark:border-slate-800">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-xl font-semibold text-slate-900 dark:text-white">
                    Hostel Score &amp; Best Features
                  </h2>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Calculated automatically from 1–5 sub-feature scale ratings · Spam &amp; review-bomb protected.
                  </p>
                </div>
                {typeof property.avgRating === 'number' && (property.reviewCount ?? 0) > 0 && (
                  <div className="flex items-center gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2">
                    <Award className="h-5 w-5 text-[#065F46] dark:text-emerald-400" />
                    <div>
                      <div className="flex items-baseline gap-1.5">
                        <span className="font-mono text-lg font-bold text-slate-900 dark:text-white">
                          {property.avgRating.toFixed(1)}
                        </span>
                        <span className="text-xs font-medium text-slate-500 dark:text-slate-400">/ 5</span>
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-300">
                        {property.reviewCount} {property.reviewCount === 1 ? 'rating' : 'ratings'}
                        {(property.ratingSummary?.verifiedCount ?? 0) > 0
                          ? ` · ${property.ratingSummary?.verifiedCount} verified stay`
                          : ''}
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {/* Best Features Ranked Highlights + Sub-Feature Bars */}
              {property.ratingSummary && property.ratingSummary.featureScores.length > 0 && (
                <div className="mt-5 grid gap-4 md:grid-cols-12">
                  {property.ratingSummary.bestFeatures.length > 0 && (
                    <div className="pg-card-static p-4 md:col-span-5">
                      <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-300">
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>Best Features Here</span>
                      </div>
                      <ol className="mt-3 space-y-2.5">
                        {property.ratingSummary.bestFeatures.map((feat, idx) => (
                          <li
                            key={feat.key}
                            className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/20 bg-emerald-50/70 px-3 py-2 dark:bg-emerald-950/30"
                          >
                            <span className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-100">
                              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-emerald-600 text-[10px] font-bold text-white">
                                #{idx + 1}
                              </span>
                              {feat.label}
                            </span>
                            <span className="font-mono text-xs font-bold text-[#065F46] dark:text-emerald-300">
                              {feat.score.toFixed(1)}/5
                            </span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}

                  <div
                    className={`pg-card-static p-4 ${
                      property.ratingSummary.bestFeatures.length > 0
                        ? 'md:col-span-7'
                        : 'md:col-span-12'
                    }`}
                  >
                    <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Category Scale Averages
                    </p>
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      {property.ratingSummary.featureScores.map((feat) => (
                        <div key={feat.key} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium text-slate-700 dark:text-slate-200">
                              {feat.label}
                            </span>
                            <span className="font-mono font-bold text-slate-900 dark:text-white">
                              {feat.score.toFixed(1)}/5
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-cyan-500 transition-all"
                              style={{ width: `${Math.min(100, Math.max(0, (feat.score / 5) * 100))}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {(property.reviews?.length ?? 0) > 0 ? (
                <div className="mt-5 space-y-3">
                  {property.reviews!.map((rev) => (
                    <article key={rev.id} className="pg-card-static p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-display text-sm font-bold text-slate-900 dark:text-white">
                            {rev.reviewerName}
                          </span>
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            {rev.stayDurationLabel}
                          </span>
                          {rev.isVerifiedStay && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-[#065F46] dark:text-emerald-300">
                              <CheckCircle2 className="h-3 w-3" /> Verified Stay
                            </span>
                          )}
                        </div>
                        <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/10 px-2.5 py-0.5 font-mono text-xs font-bold text-[#065F46] dark:text-emerald-300">
                          {(rev.exactOverall ?? rev.rating).toFixed(1)} / 5
                        </span>
                      </div>

                      {rev.subRatings && Object.keys(rev.subRatings).length > 0 ? (
                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {RATING_FEATURES.map((f) => {
                            const val = rev.subRatings?.[f.key];
                            if (typeof val !== 'number') return null;
                            return (
                              <span
                                key={f.key}
                                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-300"
                              >
                                <span>{f.shortLabel}:</span>
                                <span className="font-mono font-bold text-slate-900 dark:text-white">
                                  {val}/5
                                </span>
                              </span>
                            );
                          })}
                        </div>
                      ) : (
                        rev.comment && (
                          <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300">
                            {rev.comment}
                          </p>
                        )
                      )}
                    </article>
                  ))}
                </div>
              ) : (
                <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">
                  No scale ratings yet. Be the first student or parent to rate {property.name}.
                </p>
              )}

              <form onSubmit={submitReview} className="pg-card-static mt-5 space-y-4 p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                      Rate {property.name} by Feature (1–5 Scale)
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      No typing required — tap scales below to auto-calculate overall score.
                    </p>
                  </div>
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-right">
                    <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Live Overall
                    </span>
                    <span className="font-mono text-sm font-bold text-[#065F46] dark:text-emerald-300">
                      {liveScalePreview.exactOverall.toFixed(1)} / 5
                    </span>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <input
                    required
                    minLength={2}
                    maxLength={80}
                    placeholder="Your name"
                    value={revName}
                    onChange={(e) => setRevName(e.target.value)}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-800 dark:bg-[#050A14]"
                  />
                  <input
                    maxLength={60}
                    placeholder="Stay status (e.g. 6 months resident, Visitor)"
                    value={revStay}
                    onChange={(e) => setRevStay(e.target.value)}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-800 dark:bg-[#050A14]"
                  />
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  {RATING_FEATURES.map((feat) => {
                    const isFoodNa = feat.key === 'food' && foodNotProvided;
                    const currentVal = (subRatings[feat.key] ?? 4) as 1 | 2 | 3 | 4 | 5;
                    return (
                      <div
                        key={feat.key}
                        className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-[#050A14]/70"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                            {feat.label}
                          </span>
                          <div className="flex items-center gap-2">
                            {feat.optional && (
                              <button
                                type="button"
                                onClick={() => setFoodNotProvided((prev) => !prev)}
                                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold transition-colors ${
                                  isFoodNa
                                    ? 'bg-slate-700 text-white dark:bg-slate-600'
                                    : 'bg-slate-200 text-slate-700 hover:bg-slate-300 dark:bg-slate-800 dark:text-slate-300'
                                }`}
                              >
                                {isFoodNa ? 'Food: N/A' : 'No Mess?'}
                              </button>
                            )}
                            <span className="font-mono text-[11px] font-bold text-[#065F46] dark:text-emerald-300">
                              {isFoodNa
                                ? 'N/A'
                                : `${currentVal}/5 · ${RATING_SCALE_LABELS[currentVal]}`}
                            </span>
                          </div>
                        </div>

                        {!isFoodNa && (
                          <div
                            className="mt-2 grid grid-cols-5 gap-1.5"
                            role="group"
                            aria-label={`${feat.label} 1 to 5 scale`}
                          >
                            {([1, 2, 3, 4, 5] as const).map((score) => {
                              const active = currentVal === score;
                              return (
                                <button
                                  key={score}
                                  type="button"
                                  aria-pressed={active}
                                  onClick={() =>
                                    setSubRatings((prev) => ({
                                      ...prev,
                                      [feat.key as RatingFeatureKey]: score,
                                    }))
                                  }
                                  className={`rounded-lg border py-1.5 text-center font-mono text-xs font-bold transition-all ${
                                    active
                                      ? 'border-emerald-500 bg-emerald-600 text-white shadow-sm'
                                      : score < currentVal
                                        ? 'border-emerald-500/35 bg-emerald-500/10 text-[#065F46] dark:text-emerald-300'
                                        : 'border-slate-200 bg-white text-slate-600 hover:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                                  }`}
                                >
                                  {score}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {revNotice && (
                  <div
                    role="status"
                    className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                      revNotice.held
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                        : 'border-emerald-500/40 bg-emerald-500/10 text-[#065F46] dark:text-emerald-300'
                    }`}
                  >
                    {revNotice.held ? (
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                    ) : (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                    )}
                    <span>{revNotice.message}</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    1 active rating per person per hostel (editable after 24h, or 14 days for Verified Stays).
                  </span>
                  <button
                    type="submit"
                    disabled={revBusy}
                    className="pg-btn-secondary min-h-[38px] px-4 py-1.5 text-xs"
                  >
                    {revBusy ? 'Submitting…' : 'Submit Scale Rating'}
                  </button>
                </div>
              </form>
            </section>
          </div>

          {/* Enquiry Form */}
          <div id="enquire" className="lg:col-span-5">
            <div className="pg-card-static sticky top-24 p-6">
              <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                Book a Visit or Request Bed Availability
              </h2>
              <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                <Phone className="h-3.5 w-3.5" />
                <span>
                  {property.contactName} · {formatIndianPhone(property.contactPhone)}
                </span>
              </p>
              {(buildHostelTelHref(property.contactPhone) ||
                (buildHostelWhatsAppHref(property.contactPhone, property.name) &&
                  !isExternalMessagingDisabled())) && (
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {buildHostelTelHref(property.contactPhone) && (
                    <a
                      href={buildHostelTelHref(property.contactPhone)}
                      className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
                    >
                      <Phone className="h-3.5 w-3.5 text-[#065F46] dark:text-emerald-400" />
                      <span>Call Now</span>
                    </a>
                  )}
                  {buildHostelWhatsAppHref(property.contactPhone, property.name) &&
                    !isExternalMessagingDisabled() && (
                      <a
                        href={buildHostelWhatsAppHref(property.contactPhone, property.name)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-emerald-600/35 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-100 dark:border-emerald-700/60 dark:bg-emerald-950/50 dark:text-emerald-300"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        <span>WhatsApp</span>
                      </a>
                    )}
                </div>
              )}

              {submitted ? (
                <div className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
                  <p className="font-semibold">Enquiry Submitted Successfully</p>
                  <p className="mt-1 text-xs">
                    Our hostel manager will contact you on your mobile number to confirm a room visit.
                  </p>
                  <button
                    type="button"
                    onClick={() => setSubmitted(false)}
                    className="mt-3 text-xs font-semibold underline"
                  >
                    Submit another enquiry
                  </button>
                </div>
              ) : (
                <form onSubmit={handleSubmit(onSubmit)} className="mt-5 space-y-4">
                  <input type="text" {...register('website')} className="hidden" tabIndex={-1} autoComplete="off" />

                  <div>
                    <label htmlFor="enq-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Full Name
                    </label>
                    <input
                      id="enq-name"
                      type="text"
                      placeholder="e.g., Rahul Sharma"
                      {...register('name')}
                      className="pg-input mt-1 w-full text-sm"
                    />
                    {errors.name && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{errors.name.message}</p>}
                  </div>

                  <div>
                    <label htmlFor="enq-phone" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Mobile Number (WhatsApp)
                    </label>
                    <input
                      id="enq-phone"
                      type="tel"
                      placeholder="9845012345"
                      {...register('phone')}
                      className="pg-input mt-1 w-full text-sm"
                    />
                    {errors.phone && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{errors.phone.message}</p>}
                  </div>

                  <div>
                    <label htmlFor="enq-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Email Address
                    </label>
                    <input
                      id="enq-email"
                      type="email"
                      placeholder="name@example.com"
                      {...register('email')}
                      className="pg-input mt-1 w-full text-sm"
                    />
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      Optional email for visit confirmation details.
                    </p>
                    {errors.email && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{errors.email.message}</p>}
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="enq-room" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Room Preference
                      </label>
                      <Select
                        id="enq-room"
                        {...register('preferredRoomType')}
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-teal-600 focus:bg-white dark:focus:bg-[#050A14] focus:outline-none dark:border-slate-700 dark:bg-[#050A14] dark:text-white"
                      >
                        <option value="SINGLE">Single Room</option>
                        <option value="DOUBLE">Double Sharing</option>
                        <option value="TRIPLE">Triple Sharing</option>
                        <option value="DORM">Dorm</option>
                      </Select>
                    </div>
                    <div>
                      <label htmlFor="enq-date" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Move-in Date
                      </label>
                      <input
                        id="enq-date"
                        type="date"
                        {...register('moveInDate')}
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-teal-600 focus:bg-white dark:focus:bg-[#050A14] focus:outline-none dark:border-slate-700 dark:bg-[#050A14] dark:text-white"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="enq-msg" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Notes or Visit Time
                    </label>
                    <textarea
                      id="enq-msg"
                      rows={3}
                      placeholder="Preferred visit timing or questions..."
                      {...register('message')}
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-teal-600 focus:bg-white dark:focus:bg-[#050A14] focus:outline-none dark:border-slate-700 dark:bg-[#050A14] dark:text-white"
                    />
                  </div>

                  {enquiryConflict && (
                    <DuplicateConflictBanner
                      conflict={enquiryConflict}
                      onDismiss={() => setEnquiryConflict(null)}
                    />
                  )}
                  <button
                    type="submit"
                    disabled={isSubmitting || enquiryLock.submitting}
                    className="pg-btn-primary min-h-[44px] w-full px-4 py-2.5 text-sm"
                  >
                    {isSubmitting || enquiryLock.submitting ? 'Submitting...' : 'Request Visit & Tariff Card'}
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      </main>

      <AccessibleModal
        open={claimOpen}
        busy={claimBusy}
        onClose={() => !claimBusy && setClaimOpen(false)}
        ariaLabel="Request Hostel Handover and Activation"
      >
        <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-4">
            <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
              Request Hostel Handover &amp; Activation
            </h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Claim &ldquo;{property.name}&rdquo; ({property.locality}, {property.city}) to configure your verified mobile, Instagram/YouTube pages, room tariff, and vacant beds.
            </p>
          </div>
        {claimSubmitted ? (
          <div className="space-y-4 py-2 text-center">
            <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600 dark:text-emerald-400" />
            <p className="font-display text-base font-bold text-slate-900 dark:text-white">
              Handover Request Sent to Admin!
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Our platform team will verify your details and send your hostel account activation link directly to your email.
            </p>
            <button
              type="button"
              onClick={() => setClaimOpen(false)}
              className="pg-btn-primary w-full py-2.5 text-xs"
            >
              Done
            </button>
          </div>
        ) : (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (claimBusy) return;
              await claimLock.runLocked(async (idempotencyKey) => {
                setClaimBusy(true);
                setClaimConflict(null);
                try {
                  await apiFetch(`/api/public/properties/${property.slug}/claim`, {
                    method: 'POST',
                    body: JSON.stringify({ ...claimForm, idempotencyKey }),
                  });
                  setClaimSubmitted(true);
                  showToast('Handover request submitted! Watch your email for the activation link.');
                } catch (err: any) {
                  const parsed = parseDuplicateConflict(err);
                  if (parsed) {
                    setClaimConflict(parsed);
                  } else {
                    showToast(err.message || 'Could not submit claim request', 'error');
                  }
                } finally {
                  setClaimBusy(false);
                }
              });
            }}
            className="space-y-3"
          >
            <div>
              <label htmlFor="claim-name" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Owner / Proprietor Name *
              </label>
              <input
                id="claim-name"
                required
                value={claimForm.claimantName}
                onChange={(e) => setClaimForm({ ...claimForm, claimantName: e.target.value })}
                placeholder="Your full name"
                className="pg-input mt-1 w-full text-sm"
              />
            </div>
            <div>
              <label htmlFor="claim-email" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Official Email (for Activation Link) *
              </label>
              <input
                id="claim-email"
                type="email"
                required
                value={claimForm.claimantEmail}
                onChange={(e) => setClaimForm({ ...claimForm, claimantEmail: e.target.value })}
                placeholder="owner@domain.com"
                className="pg-input mt-1 w-full text-sm"
              />
            </div>
            <div>
              <label htmlFor="claim-phone" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                10-Digit Mobile / WhatsApp Number *
              </label>
              <input
                id="claim-phone"
                type="tel"
                required
                value={claimForm.claimantPhone}
                onChange={(e) => setClaimForm({ ...claimForm, claimantPhone: e.target.value })}
                placeholder="10-digit Indian mobile"
                className="pg-input mt-1 w-full text-sm"
              />
            </div>
            <div>
              <label htmlFor="claim-tier" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Preferred Setup *
              </label>
              <Select
                id="claim-tier"
                value={claimForm.requestedAccountTier}
                onChange={(e) =>
                  setClaimForm({
                    ...claimForm,
                    requestedAccountTier: e.target.value as 'LISTING_ONLY' | 'LISTING_AND_SOFTWARE',
                  })
                }
                className="pg-input mt-1 w-full text-sm"
              >
                <option value="LISTING_ONLY">Free Listing Account Only</option>
                <option value="LISTING_AND_SOFTWARE">Listing + Management Software (30-Day Trial)</option>
              </Select>
            </div>
            <div>
              <label htmlFor="claim-note" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Verification Note (optional)
              </label>
              <textarea
                id="claim-note"
                rows={2}
                value={claimForm.verificationNote}
                onChange={(e) => setClaimForm({ ...claimForm, verificationNote: e.target.value })}
                placeholder="e.g. Call me on hostel number or verify via GST / electricity bill"
                className="pg-input mt-1 w-full text-sm"
              />
            </div>
            {claimConflict && (
              <DuplicateConflictBanner
                conflict={claimConflict}
                onDismiss={() => setClaimConflict(null)}
                onCancel={() => {
                  setClaimConflict(null);
                  setClaimOpen(false);
                }}
              />
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={claimBusy}
                onClick={() => setClaimOpen(false)}
                className="pg-btn-secondary min-h-10 px-3.5 py-2 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={claimBusy}
                className="pg-btn-primary px-4 py-2 text-xs"
              >
                {claimBusy ? 'Submitting...' : 'Submit Handover Request'}
              </button>
            </div>
          </form>
        )}
        </div>
      </AccessibleModal>
      <PublicFooter />
    </div>
  );
}
