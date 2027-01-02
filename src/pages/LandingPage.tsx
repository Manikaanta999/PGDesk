import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  BedDouble,
  Bell,
  Building2,
  Check,
  CheckCircle2,
  CreditCard,
  LayoutDashboard,
  Lock,
  MapPin,
  Maximize2,
  MessageCircle,
  MoveHorizontal,
  Pause,
  Play,
  Receipt,
  RotateCcw,
  Search,
  Smartphone,
  Sparkles,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import { DemoRequestForm } from '../components/public/DemoRequestForm';
import { FestivalAmbientLayer } from '../components/common/FestivalAmbientLayer';
import { FestivalWishBanner } from '../components/common/FestivalWishBanner';
import { HeroDeviceShowcase } from '../components/public/HeroDeviceShowcase';
import { PublicFooter } from '../components/public/PublicFooter';
import { PublicNavbar } from '../components/public/PublicNavbar';
import { SeoHead } from '../components/seo/SeoHead';
import { AccessibleModal } from '../components/ui/AccessibleModal';
import { ImageWithFallback } from '../components/ui/ImageWithFallback';
import { DEMO_VIDEO_SOURCE_CONFIG, SUPPORT_CONTACT_CONFIG } from '../config/supportContact';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { LANDING_HOME_COPY, type HomeRole } from '../data/landingHomeCopy';
import {
  buildFaqPageJsonLd,
  buildOrganizationJsonLd,
  buildSoftwareApplicationJsonLd,
} from '../data/seoSchemas';
import { apiFetch } from '../lib/api';
import { formatINR, isExternalMessagingDisabled } from '../lib/format';
import { resolveHostelPhotoSrc } from '../lib/hostelPhotos';
import {
  recordHomeVisit,
  updateVisitorRolePreference,
  type VisitorMemory,
} from '../lib/visitorMemory';

interface PublicPropertyCard {
  id: number;
  name: string;
  slug: string;
  locality: string;
  city: string;
  genderType: 'BOYS' | 'GIRLS' | 'COED';
  photos: string[];
  totalBeds: number;
  vacantBeds: number;
  minRent: number;
}

export function LandingPage() {
  const { user } = useAuth();
  const [role, setRole] = useState<HomeRole>(() =>
    user?.role === 'TENANT' ? 'STUDENT' : 'OWNER'
  );
  const [heroMode, setHeroMode] = useState<'STANDARD' | 'RETURNING'>(() =>
    user ? 'RETURNING' : 'STANDARD'
  );
  const [visitorInfo, setVisitorInfo] = useState<VisitorMemory | null>(null);
  const [canShowReturningToggle, setCanShowReturningToggle] = useState<boolean>(false);
  const [promiseIndex, setPromiseIndex] = useState<number>(0);
  const [goodDayPaidCount, setGoodDayPaidCount] = useState<number>(38);
  const [sliderPct, setSliderPct] = useState<number>(58);
  const [activePhone, setActivePhone] = useState<HomeRole>('OWNER');
  const [studentQuery, setStudentQuery] = useState('');
  const [videoModalOpen, setVideoModalOpen] = useState(false);
  const [zoomedImage, setZoomedImage] = useState<{ src: string; alt: string; title: string } | null>(null);
  const [voicePlaying, setVoicePlaying] = useState(false);
  const [listings, setListings] = useState<PublicPropertyCard[]>([]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const initialStaggerPlayedRef = useRef(false);
  const [staggerOnMount, setStaggerOnMount] = useState(true);
  const { language, tHeading } = useLanguage();
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (initialStaggerPlayedRef.current) return;
    initialStaggerPlayedRef.current = true;
    const timer = window.setTimeout(() => setStaggerOnMount(false), 600);
    return () => window.clearTimeout(timer);
  }, []);

  const copy = LANDING_HOME_COPY[language] ?? LANDING_HOME_COPY.en;

  useEffect(() => {
    const { memory, isReturningVisitor } = recordHomeVisit();
    setVisitorInfo(memory);
    setCanShowReturningToggle(Boolean(user) || isReturningVisitor);
    if (user) {
      setRole(user.role === 'TENANT' ? 'STUDENT' : 'OWNER');
      setHeroMode('RETURNING');
    } else if (isReturningVisitor) {
      setRole(memory.lastRole);
      setHeroMode('RETURNING');
    }
  }, [user]);

  useEffect(() => {
    setActivePhone(role);
  }, [role]);

  useEffect(() => {
    apiFetch<{ properties: PublicPropertyCard[] }>('/api/public/properties')
      .then((res) => setListings(res.properties))
      .catch(() => {});
  }, []);

  // 1st-of-month rent collection story tick
  const replayGoodDay = () => {
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      setGoodDayPaidCount(38);
      return;
    }
    setGoodDayPaidCount(12);
  };

  useEffect(() => {
    if (goodDayPaidCount >= 38) return;
    const id = window.setTimeout(() => {
      setGoodDayPaidCount((prev) => Math.min(38, prev + 3));
    }, 110);
    return () => window.clearTimeout(id);
  }, [goodDayPaidCount]);

  useEffect(() => {
    const scrollToDemo =
      location.hash === '#demo' ||
      location.hash === '#request-demo' ||
      new URLSearchParams(location.search).get('scrollTo') === 'demo';
    if (!scrollToDemo) return;

    const frame = window.requestAnimationFrame(() => {
      const demoSection = document.getElementById('demo') ?? document.getElementById('request-demo');
      if (!demoSection) return;
      demoSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [location.hash, location.search]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
      }
    };
  }, []);

  const toggleTeluguVoice = () => {
    if (!audioRef.current) {
      const audio = new Audio('/media/pgmantra-intro-15s-te.mp3');
      audio.onended = () => setVoicePlaying(false);
      audio.onerror = () => setVoicePlaying(false);
      audioRef.current = audio;
    }
    if (voicePlaying) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      setVoicePlaying(false);
    } else {
      audioRef.current
        .play()
        .then(() => setVoicePlaying(true))
        .catch(() => setVoicePlaying(false));
    }
  };

  const handleStudentSearch = (e: FormEvent) => {
    e.preventDefault();
    const q = studentQuery.trim();
    navigate(q ? `/hostels?q=${encodeURIComponent(q)}` : '/hostels');
  };

  const selectHomeRole = (nextRole: HomeRole) => {
    setRole(nextRole);
    setPromiseIndex(0);
    updateVisitorRolePreference(nextRole);
  };

  const jsonLd = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/$/, '')
        : 'https://pgmantra.in';
    return [
      buildOrganizationJsonLd(origin),
      buildSoftwareApplicationJsonLd(origin),
      buildFaqPageJsonLd(copy.faq.items),
    ];
  }, [copy.faq.items]);

  const portalHref = user
    ? user.role === 'TENANT'
      ? '/tenant'
      : user.role === 'ADMIN'
        ? '/platform-admin'
        : '/dashboard'
    : '/login';

  const whatsappHref =
    SUPPORT_CONTACT_CONFIG.phone.replace(/\D/g, '').length >= 10 && !isExternalMessagingDisabled()
      ? `https://wa.me/91${SUPPORT_CONTACT_CONFIG.phone.replace(/\D/g, '').slice(-10)}?text=${encodeURIComponent('Hi PGMantra team, I want a demo for my hostel.')}`
      : '#request-demo';

  const promises = role === 'OWNER' ? copy.promises.ownerCards : copy.promises.studentCards;
  const returningFirstName = user?.name?.trim().split(/\s+/)[0] || '';

  return (
    <div
      id="top"
      lang={language === 'te' ? 'te' : 'en'}
      className="pg-canvas-grid min-h-screen pb-28 text-slate-900 md:pb-0 dark:text-slate-100"
    >
      <SeoHead
        title="PGMantra — Hostel & PG Management Software + Hostel Directory across India"
        description="Run your hostel from your phone. See empty beds, track paid and pending rent, send WhatsApp reminders, and give students a pocket hostel portal."
        canonicalPath="/"
        alternates={[
          { hrefLang: 'en-IN', href: 'https://pgmantra.in/' },
          { hrefLang: 'te-IN', href: 'https://pgmantra.in/te' },
          { hrefLang: 'x-default', href: 'https://pgmantra.in/' },
        ]}
        jsonLdId="pgmantra-home-jsonld"
        jsonLd={jsonLd}
      />

      <PublicNavbar primaryCtaLabel="Request Demo" primaryCtaHref="#request-demo" />

      {/* SCREEN 1: GLASSMORPHIC HERO (FIRST-TIME & RETURNING EXPERIENCE) */}
      <section className="relative overflow-hidden border-b border-white/60 py-7 sm:py-12 dark:border-white/10">
        <div className="pointer-events-none absolute inset-x-0 top-0 h-32 sm:h-40 overflow-hidden">
          <FestivalAmbientLayer />
        </div>
        <div className="relative z-10 mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          {/* Top Switchers: Role Pill + Returning/Overview Mode Toggle + Inline Seasonal Pill + Telugu Voice */}
          <div className="mb-6 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <div
                role="tablist"
                aria-label={copy.roleSwitch.ariaLabel}
                className="pg-glass grid w-full grid-cols-2 rounded-2xl p-1 text-xs font-bold sm:inline-flex sm:w-auto sm:rounded-full sm:text-sm"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={role === 'OWNER'}
                  onClick={() => selectHomeRole('OWNER')}
                  className={`inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl px-3 py-1.5 text-center leading-tight transition-all sm:min-h-[44px] sm:rounded-full sm:px-4 ${
                    role === 'OWNER'
                      ? 'bg-gradient-to-r from-[#10B981] to-[#059669] text-white shadow-sm'
                      : 'text-slate-700 hover:text-[#065F46] dark:text-slate-200 dark:hover:text-emerald-300'
                  }`}
                >
                  <Building2 className="h-4 w-4 shrink-0" />
                  <span>{copy.roleSwitch.owner}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={role === 'STUDENT'}
                  onClick={() => selectHomeRole('STUDENT')}
                  className={`inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl px-3 py-1.5 text-center leading-tight transition-all sm:min-h-[44px] sm:rounded-full sm:px-4 ${
                    role === 'STUDENT'
                      ? 'bg-gradient-to-r from-[#10B981] to-[#059669] text-white shadow-sm'
                      : 'text-slate-700 hover:text-[#065F46] dark:text-slate-200 dark:hover:text-emerald-300'
                  }`}
                >
                  <Users className="h-4 w-4 shrink-0" />
                  <span>{copy.roleSwitch.student}</span>
                </button>
              </div>

              {canShowReturningToggle && (
                <div className="pg-glass inline-flex items-center rounded-full p-1 text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setHeroMode('RETURNING')}
                    className={`rounded-full px-3 py-1.5 transition-colors ${
                      heroMode === 'RETURNING'
                        ? 'bg-[#0B1628] text-white dark:bg-emerald-500/25 dark:text-emerald-200'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                    }`}
                  >
                    Welcome Back View
                  </button>
                  <button
                    type="button"
                    onClick={() => setHeroMode('STANDARD')}
                    className={`rounded-full px-3 py-1.5 transition-colors ${
                      heroMode === 'STANDARD'
                        ? 'bg-[#0B1628] text-white dark:bg-emerald-500/25 dark:text-emerald-200'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                    }`}
                  >
                    Product Overview
                  </button>
                </div>
              )}
              <FestivalWishBanner variant="landing" />
            </div>

            <button
              type="button"
              onClick={toggleTeluguVoice}
              className="pg-btn-secondary hidden min-h-[42px] rounded-full px-4 py-1.5 text-xs font-semibold sm:inline-flex"
            >
              {voicePlaying ? (
                <Pause className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
              ) : (
                <Volume2 className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
              )}
              <span>{voicePlaying ? copy.hero.owner.voiceBtnStop : copy.hero.owner.voiceBtnPlay}</span>
            </button>
          </div>

          <div className="grid items-center gap-8 lg:grid-cols-12 lg:gap-10">
            {/* Hero Left Column */}
            <div className="lg:col-span-6">
              {heroMode === 'RETURNING' ? (
                <div className={`${staggerOnMount ? 'pg-stage-enter' : ''} space-y-5`}>
                  <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-1 text-xs font-semibold text-[#065F46] backdrop-blur-md dark:text-emerald-300">
                    <Sparkles className="h-3.5 w-3.5 text-emerald-500" />
                    <span>
                      Welcome Back · {copy.searchKicker}
                    </span>
                  </div>

                  <div>
                    <h1 className="font-display text-[2rem] leading-[1.12] font-extrabold tracking-tight text-[#0B1628] sm:text-[2.75rem] dark:text-white">
                      {returningFirstName ? (
                        <>
                          Welcome Back,{' '}
                          <span className="bg-gradient-to-r from-[#059669] to-[#10B981] bg-clip-text text-transparent dark:from-[#10B981] dark:to-[#34D399]">
                            {returningFirstName}
                          </span>
                        </>
                      ) : role === 'STUDENT' ? (
                        <>
                          Pick Up Your{' '}
                          <span className="bg-gradient-to-r from-[#059669] to-[#10B981] bg-clip-text text-transparent dark:from-[#10B981] dark:to-[#34D399]">
                            Hostel Search
                          </span>
                        </>
                      ) : (
                        <>
                          Continue Managing{' '}
                          <span className="bg-gradient-to-r from-[#059669] to-[#10B981] bg-clip-text text-transparent dark:from-[#10B981] dark:to-[#34D399]">
                            Smarter
                          </span>
                        </>
                      )}
                    </h1>
                    <p className="mt-3 text-base leading-relaxed text-slate-600 sm:text-lg dark:text-slate-300">
                      {user?.role === 'TENANT'
                        ? 'PGMantra Resident Portal keeps your rent receipts, UPI payment proofs, today’s mess menu, and repairs in one place.'
                        : user
                          ? 'PGMantra gives your team instant control over beds, rent collection, encrypted KYC, and 150 monthly WhatsApp alerts.'
                          : role === 'STUDENT'
                            ? 'PGMantra lets you compare verified Boys & Girls hostels near your college, check free beds, and access your resident portal.'
                            : 'PGMantra helps hostel owners replace paper registers with live Bed Maps, WhatsApp rent reminders, and free student leads.'}
                    </p>
                  </div>

                  {/* Quick-Launch Returning Grid (Clear at a glance for any visitor) */}
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {user?.role === 'TENANT' ? (
                      <>
                        <Link to="/tenant" className="pg-card flex items-center justify-between gap-2 p-3.5">
                          <div>
                            <p className="font-display text-sm font-bold text-slate-900 dark:text-white">Open Resident Portal</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">Rent, UPI Proof &amp; Mess Menu</p>
                          </div>
                          <ArrowRight className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                        </Link>
                        <Link to="/hostels" className="pg-card flex items-center justify-between gap-2 p-3.5">
                          <div>
                            <p className="font-display text-sm font-bold text-slate-900 dark:text-white">Browse Verified Hostels</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">Ratings, photos &amp; free beds</p>
                          </div>
                          <Search className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                        </Link>
                      </>
                    ) : user ? (
                      <>
                        <button type="button" onClick={() => navigate(portalHref)} className="pg-card flex items-center justify-between gap-2 p-3.5 text-left">
                          <div>
                            <p className="font-display text-sm font-bold text-slate-900 dark:text-white">Open Workspace</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">{user.role === 'ADMIN' ? 'Platform Admin' : 'Dashboard & Overview'}</p>
                          </div>
                          <LayoutDashboard className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                        </button>
                        <Link to="/dashboard/properties?tab=rooms" className="pg-card flex items-center justify-between gap-2 p-3.5">
                          <div>
                            <p className="font-display text-sm font-bold text-slate-900 dark:text-white">Bed Map &amp; Listing</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">Vacant beds &amp; public page</p>
                          </div>
                          <BedDouble className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                        </Link>
                        <Link to="/dashboard/billing" className="pg-card flex items-center justify-between gap-2 p-3.5">
                          <div>
                            <p className="font-display text-sm font-bold text-slate-900 dark:text-white">Rent &amp; WhatsApp</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">Verify UPI &amp; send alerts</p>
                          </div>
                          <MessageCircle className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                        </Link>
                        <Link to="/dashboard/tenants" className="pg-card flex items-center justify-between gap-2 p-3.5">
                          <div>
                            <p className="font-display text-sm font-bold text-slate-900 dark:text-white">Residents &amp; KYC</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">Check-ins &amp; move-outs</p>
                          </div>
                          <Users className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                        </Link>
                      </>
                    ) : (
                      <>
                        <Link
                          to={role === 'STUDENT' ? '/login?role=tenant' : '/login'}
                          className="pg-card flex items-center justify-between gap-2 p-3.5"
                        >
                          <div>
                            <p className="font-display text-sm font-bold text-slate-900 dark:text-white">
                              {role === 'STUDENT' ? 'Resident Portal Login' : 'Owner / Warden Sign In'}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">Continue to your live account</p>
                          </div>
                          <ArrowRight className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                        </Link>
                        <Link
                          to={
                            visitorInfo?.lastHostelSlug
                              ? `/pg/${visitorInfo.lastHostelSlug}`
                              : visitorInfo?.lastCity
                                ? `/hostels?q=${encodeURIComponent(visitorInfo.lastCity)}`
                                : '/hostels'
                          }
                          className="pg-card flex items-center justify-between gap-2 p-3.5"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-display text-sm font-bold text-slate-900 dark:text-white">
                              {visitorInfo?.lastHostelName
                                ? `Resume: ${visitorInfo.lastHostelName}`
                                : visitorInfo?.lastCity
                                  ? `Hostels in ${visitorInfo.lastCity}`
                                  : 'Browse Verified Hostels'}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">Live beds, ratings &amp; photos</p>
                          </div>
                          <MapPin className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        </Link>
                        <Link to="/tools" className="pg-card flex items-center justify-between gap-2 p-3.5">
                          <div>
                            <p className="font-display text-sm font-bold text-slate-900 dark:text-white">Free Owner Tools</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">EB splitter &amp; WhatsApp tool</p>
                          </div>
                          <Receipt className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                        </Link>
                        <a href="#request-demo" className="pg-card flex items-center justify-between gap-2 p-3.5">
                          <div>
                            <p className="font-display text-sm font-bold text-slate-900 dark:text-white">List Your Hostel Free</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">30-day pilot &amp; free setup</p>
                          </div>
                          <Building2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                        </a>
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <button
                      type="button"
                      onClick={() => setHeroMode('STANDARD')}
                      className="inline-flex items-center gap-1 font-semibold text-[#065F46] hover:underline dark:text-emerald-400"
                    >
                      <span>New to PGMantra? View full product overview</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ) : role === 'OWNER' ? (
                <div className={staggerOnMount ? 'pg-stage-enter' : undefined}>
                  <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-1 text-xs font-semibold text-[#065F46] backdrop-blur-md dark:border-emerald-400/30 dark:text-emerald-400">
                    <span className="h-2 w-2 rounded-full bg-[#065F46] dark:bg-emerald-500" />
                    <span>{copy.searchKicker} · India</span>
                  </div>

                  <h1 className="mt-3 font-display text-[2.15rem] leading-[1.08] font-extrabold tracking-tight text-[#0B1628] sm:text-[3.1rem] dark:text-white">
                    {tHeading('heading.hero')}
                  </h1>
                  <svg
                    viewBox="0 0 240 12"
                    className="mt-1 h-3 w-48 text-[#065F46] dark:text-emerald-400"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path
                      d="M3 9 C 68 2, 165 2, 237 8"
                      stroke="currentColor"
                      strokeWidth="3.5"
                      strokeLinecap="round"
                    />
                  </svg>

                  <p className="mt-3 max-w-xl text-base leading-relaxed text-slate-600 sm:text-lg dark:text-slate-300">
                    {copy.hero.owner.subline} Streamline room beds, automate WhatsApp rent &amp; UPI receipts, and attract direct student admissions.
                  </p>

                  <div className="mt-6 flex flex-wrap items-center gap-3">
                    {user ? (
                      <button
                        type="button"
                        onClick={() => navigate(portalHref)}
                        className="pg-btn-primary min-h-[50px] rounded-full px-6 py-3 text-sm font-bold text-white"
                      >
                        <span>Open Dashboard</span>
                        <ArrowRight className="h-4 w-4" />
                      </button>
                    ) : (
                      <a
                        href="#request-demo"
                        className="pg-btn-primary min-h-[50px] rounded-full px-6 py-3 text-sm font-bold text-white"
                      >
                        <span>Get Started Free</span>
                        <ArrowRight className="h-4 w-4" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => setVideoModalOpen(true)}
                      className="pg-btn-secondary min-h-[50px] rounded-full px-5 py-3 text-sm font-semibold"
                    >
                      <Play className="h-4 w-4 fill-current text-[#065F46] dark:text-emerald-400" />
                      <span>{copy.hero.owner.secondaryCta}</span>
                    </button>
                    <button
                      type="button"
                      onClick={toggleTeluguVoice}
                      className="pg-btn-secondary min-h-[46px] rounded-full px-3.5 py-2 text-xs font-semibold sm:hidden"
                    >
                      {voicePlaying ? (
                        <Pause className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
                      ) : (
                        <Volume2 className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
                      )}
                      <span>{voicePlaying ? copy.hero.owner.voiceBtnStop : copy.hero.owner.voiceBtnPlay}</span>
                    </button>
                  </div>

                  {/* 4 Crisp Feature Micro-Cards matching reference mockup */}
                  <div className="mt-7 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    {[
                      { icon: CreditCard, label: 'Automated Billing' },
                      { icon: Users, label: 'Tenant Records' },
                      { icon: BedDouble, label: 'Visual Bed Map' },
                      { icon: Bell, label: 'WhatsApp Alerts' },
                    ].map((feat) => {
                      const Icon = feat.icon;
                      return (
                        <div
                          key={feat.label}
                          className="pg-glass flex flex-col items-start gap-1.5 rounded-2xl px-3 py-2.5"
                        >
                          <Icon className="h-4 w-4 text-[#059669] dark:text-emerald-400" />
                          <span className="text-xs font-semibold leading-tight text-slate-800 dark:text-slate-100">
                            {feat.label}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className={staggerOnMount ? 'pg-stage-enter' : undefined}>
                  <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-1 text-xs font-semibold text-[#065F46] backdrop-blur-md dark:text-emerald-300">
                    <span className="h-2 w-2 rounded-full bg-emerald-500" />
                    <span>Verified Hostels &amp; Resident Portal · India</span>
                  </div>

                  <h1 className="mt-3 font-display text-[2.1rem] leading-[1.1] font-extrabold tracking-tight text-[#0B1628] sm:text-[3rem] dark:text-white">
                    {copy.hero.student.headline}
                  </h1>
                  <p className="mt-3 text-base leading-relaxed text-slate-600 sm:text-lg dark:text-slate-300">
                    {copy.hero.student.subline} Search verified hostels near your college with live free beds and honest scale ratings.
                  </p>

                  <form onSubmit={handleStudentSearch} className="mt-5 flex flex-col gap-2 sm:flex-row">
                    <div className="relative min-w-0 flex-1">
                      <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                        <input
                          type="search"
                          value={studentQuery}
                          onChange={(e) => setStudentQuery(e.target.value)}
                          placeholder={copy.hero.student.searchPlaceholder}
                          aria-label={copy.hero.student.searchPlaceholder}
                          className="pg-glass min-h-[48px] w-full rounded-full pl-10 pr-4 text-base text-slate-900 focus:border-[#065F46] focus:outline-none focus:ring-2 focus:ring-emerald-500/20 md:text-sm dark:text-white"
                        />
                    </div>
                    <button type="submit" aria-label={copy.hero.student.searchBtn} className="pg-btn-secondary min-h-[48px] shrink-0 rounded-full px-5 py-2 text-sm font-semibold">
                      <Search className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
                      <span>{copy.hero.student.searchBtn}</span>
                    </button>
                  </form>

                  <div className="mt-4 flex flex-wrap items-center gap-3">
                    <Link
                      to={user ? portalHref : '/login?role=tenant'}
                      className="pg-btn-primary min-h-[50px] rounded-full px-6 py-3 text-sm font-bold text-white"
                    >
                      <span>{copy.hero.student.primaryCta}</span>
                      <ArrowRight className="h-4 w-4" />
                    </Link>
                    <Link to="/hostels" className="pg-btn-secondary min-h-[50px] rounded-full px-5 py-3 text-sm font-semibold">
                      <span>{copy.hero.student.secondaryCta}</span>
                    </Link>
                  </div>
                </div>
              )}
              <FestivalWishBanner variant="landing" />
            </div>

            {/* Hero Right Column: Layered Glassmorphic Tablet & Floating Mobile Preview */}
            <div className="lg:col-span-6">
              <HeroDeviceShowcase
                role={role}
                isReturning={heroMode === 'RETURNING'}
                userName={user?.name}
              />
            </div>
          </div>

          {/* Honest Glassmorphic Trust Bar matching reference layout */}
          <div className="pg-glass mt-8 flex flex-wrap items-center justify-between gap-3 rounded-2xl px-5 py-3 text-xs font-semibold text-slate-700 dark:text-slate-200">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>Built for Hostels &amp; PGs across Andhra Pradesh, Telangana &amp; India</span>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-slate-600 dark:text-slate-300">
              <span>Simple</span>
              <span aria-hidden="true">•</span>
              <span>Secure AES KYC</span>
              <span aria-hidden="true">•</span>
              <span>30-Day Free Trial</span>
              <span aria-hidden="true">•</span>
              <span>150 Free Monthly WhatsApp Alerts</span>
            </div>
          </div>
        </div>
      </section>

      {/* SCREEN 2: THREE PROMISES + REAL SCREENSHOTS + REGISTER BEFORE/AFTER SLIDER */}
      <section className="py-8 sm:py-14">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-400">
              {copy.promises.eyebrow}
            </p>
            <h2 className="mt-1.5 font-display text-2xl font-bold text-slate-900 sm:text-4xl dark:text-white">
              {copy.promises.title}
            </h2>
          </div>

          {/* Mobile: Interactive 3-promise switcher + full-width readable preview */}
          <div className="mt-5 md:hidden">
            <div className="grid grid-cols-1 gap-1.5 rounded-xl border border-slate-200 bg-white p-1 sm:grid-cols-3 dark:border-white/10 dark:bg-[#0B1220]">
              {promises.map((card, idx) => (
                <button
                  key={card.title}
                  type="button"
                  onClick={() => setPromiseIndex(idx)}
                  className={`min-h-[44px] rounded-lg px-2.5 py-2 text-center text-xs leading-tight font-bold transition-colors ${
                    promiseIndex === idx
                      ? 'bg-[#065F46] text-white'
                      : 'text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {card.title}
                </button>
              ))}
            </div>
            {promises[promiseIndex] && (() => {
              const activeCard = promises[promiseIndex];
              const isPortraitPhoneShot =
                activeCard.imgSrc.includes('whatsapp-alerts') ||
                activeCard.imgSrc.includes('student-portal');
              return (
                <div className="pg-card-static mt-3 overflow-hidden">
                  <button
                    type="button"
                    onClick={() =>
                      setZoomedImage({
                        src: activeCard.imgSrc,
                        alt: activeCard.imgAlt,
                        title: activeCard.title,
                      })
                    }
                    aria-label={`Enlarge ${activeCard.title} screen`}
                    className="group relative block w-full overflow-hidden border-b border-slate-200 bg-[#F4F7F6] text-left dark:border-slate-800 dark:bg-slate-950"
                  >
                    {isPortraitPhoneShot ? (
                      <div className="flex justify-center bg-[#ECF4F1] py-4 dark:bg-slate-900/80">
                        <img
                          src={activeCard.imgSrc}
                          alt={activeCard.imgAlt}
                          className="max-h-[440px] w-auto rounded-2xl border border-slate-200 object-contain shadow-md dark:border-slate-700"
                        />
                      </div>
                    ) : (
                      <div className="aspect-[920/595] w-full">
                        <img
                          src={activeCard.imgSrc}
                          alt={activeCard.imgAlt}
                          className="h-full w-full object-cover object-top"
                        />
                      </div>
                    )}
                    <span className="absolute right-2.5 bottom-2.5 inline-flex items-center gap-1 rounded-full bg-slate-900/80 px-2.5 py-1 text-[11px] font-bold text-white shadow-sm backdrop-blur-xs">
                      <Maximize2 className="h-3 w-3" />
                      <span>Tap to zoom</span>
                    </span>
                  </button>
                  <div className="p-4">
                    <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                      {activeCard.title}
                    </h3>
                    <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                      {activeCard.line}
                    </p>
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Desktop/Tablet: 3 selector cards + 1 LARGE crisp interactive system UI stage */}
          <div className="mt-7 hidden gap-6 md:grid md:grid-cols-12 md:items-stretch">
            <div className="flex flex-col justify-between gap-3 md:col-span-4">
              {promises.map((card, idx) => {
                const selected = promiseIndex === idx;
                return (
                  <button
                    key={card.title}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setPromiseIndex(idx)}
                    className={`pg-card-static flex w-full flex-1 flex-col justify-center p-5 text-left transition-all ${
                      selected
                        ? 'border-2 border-[#065F46] bg-emerald-500/5 shadow-[0_8px_24px_-8px_rgba(8,123,250,0.2)] dark:border-emerald-400 dark:bg-emerald-500/10'
                        : 'hover:border-emerald-500/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[#065F46] text-xs font-extrabold text-white">
                        {idx + 1}
                      </span>
                      <span
                        className={`text-xs font-bold ${
                          selected ? 'text-[#065F46] dark:text-emerald-400' : 'text-slate-400'
                        }`}
                      >
                        {selected ? (
                          'Showing'
                        ) : (
                          <span className="inline-flex items-center gap-1">
                            <span>View</span>
                            <ArrowRight className="h-3 w-3" aria-hidden="true" />
                          </span>
                        )}
                      </span>
                    </div>
                    <h3 className="mt-2.5 font-display text-lg font-bold text-slate-900 dark:text-white">
                      {card.title}
                    </h3>
                    <p className="mt-1 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                      {card.line}
                    </p>
                  </button>
                );
              })}
            </div>

            {promises[promiseIndex] && (() => {
              const activeCard = promises[promiseIndex];
              const isPortraitPhoneShot =
                activeCard.imgSrc.includes('whatsapp-alerts') ||
                activeCard.imgSrc.includes('student-portal');
              return (
                <div className="pg-card-static overflow-hidden md:col-span-8">
                  <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3 dark:border-slate-800">
                    <div>
                      <p className="font-display text-sm font-bold text-slate-900 dark:text-white">
                        {activeCard.title}
                      </p>
                      <p className="text-xs text-slate-600 dark:text-slate-300">{activeCard.line}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setZoomedImage({
                          src: activeCard.imgSrc,
                          alt: activeCard.imgAlt,
                          title: activeCard.title,
                        })
                      }
                      className="pg-btn-secondary min-h-[40px] shrink-0 px-3 py-1.5 text-xs font-bold"
                    >
                      <Maximize2 className="h-3.5 w-3.5 text-[#065F46] dark:text-emerald-400" />
                      <span>Full screen</span>
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setZoomedImage({
                        src: activeCard.imgSrc,
                        alt: activeCard.imgAlt,
                        title: activeCard.title,
                      })
                    }
                    aria-label={`Open full view of ${activeCard.title}`}
                    className="block w-full bg-[#F4F7F6] text-left dark:bg-slate-950"
                  >
                    {isPortraitPhoneShot ? (
                      <div className="flex aspect-[920/595] w-full items-center justify-center bg-[#ECF4F1] p-4 dark:bg-slate-900/90">
                        <img
                          src={activeCard.imgSrc}
                          alt={activeCard.imgAlt}
                          className="h-full max-h-[470px] w-auto rounded-2xl border border-slate-200 object-contain shadow-lg dark:border-slate-700"
                        />
                      </div>
                    ) : (
                      <div className="aspect-[920/595] w-full overflow-hidden">
                        <img
                          src={activeCard.imgSrc}
                          alt={activeCard.imgAlt}
                          className="h-full w-full object-cover object-top"
                        />
                      </div>
                    )}
                  </button>
                </div>
              );
            })()}
          </div>

          {/* Interactive Before vs After Slider (edge-to-edge full card width, pixel-exact clipPath) */}
          <div className="pg-card-static mt-6 overflow-hidden sm:mt-8">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4 pb-3 sm:px-6 sm:pt-5">
              <p className="font-display text-sm font-bold text-slate-900 sm:text-base dark:text-white">
                {copy.promises.beforeAfterLabel}
              </p>
              <div className="flex items-center gap-2 text-xs font-bold">
                <span className="text-rose-700 dark:text-rose-400">{copy.promises.beforeTitle}</span>
                <span className="text-slate-400">/</span>
                <span className="text-[#065F46] dark:text-emerald-400">{copy.promises.afterTitle}</span>
              </div>
            </div>
            <div className="relative aspect-[920/595] w-full overflow-hidden border-y border-slate-200 bg-white dark:border-white/10 dark:bg-[#030712]">
              <img
                src="/images/showcase/owner-dashboard.webp"
                alt="PGMantra organised owner overview screen"
                className="h-full w-full object-cover object-top"
              />
              <img
                src="/images/showcase/paper-register.webp"
                alt="Traditional crossed-out paper rent register"
                className="absolute inset-0 h-full w-full object-cover object-[50%_55%]"
                style={{ clipPath: `inset(0 ${100 - sliderPct}% 0 0)` }}
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 -translate-x-1/2 w-1 bg-[#065F46] shadow-[0_0_8px_rgba(8,123,250,0.45)]"
                style={{ left: `${sliderPct}%` }}
              >
                <span className="absolute top-1/2 left-1/2 inline-flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-[#065F46] text-white shadow-md">
                  <MoveHorizontal className="h-4 w-4" aria-hidden="true" />
                </span>
              </div>
            </div>
            <div className="px-4 py-3 sm:px-6 sm:py-4">
              <input
                type="range"
                min={10}
                max={90}
                value={sliderPct}
                onChange={(e) => setSliderPct(Number(e.target.value))}
                aria-label={copy.promises.beforeAfterLabel}
                className="h-4 w-full cursor-pointer accent-[#065F46]"
              />
            </div>
          </div>
        </div>
      </section>

      {/* SCREEN 3: A GOOD DAY + TELUGU DEMO VIDEO */}
      <section className="border-y border-white/10 bg-slate-950 py-8 text-white sm:py-14">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="grid items-center gap-8 lg:grid-cols-12">
            <div className="space-y-5 lg:col-span-7">
              {role === 'OWNER' ? (
                <>
                  <p className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                    {copy.goodDay.ownerEyebrow}
                  </p>
                  <h2 className="font-display text-3xl font-bold text-white sm:text-4xl">
                    {copy.goodDay.ownerTitle}
                  </h2>

                  <div className="rounded-2xl border border-emerald-500/30 bg-[#0B1220] p-5 sm:p-6">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="font-display text-2xl font-extrabold text-white tabular-nums">
                        {copy.goodDay.ownerCounterPrefix}{' '}
                        <span className="text-emerald-400">
                          {goodDayPaidCount} {copy.goodDay.ownerCounterSuffix}
                        </span>
                      </p>
                      <button
                        type="button"
                        onClick={replayGoodDay}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-emerald-400/40 px-3 py-1 text-xs font-semibold text-emerald-400 hover:bg-white/10"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Replay</span>
                      </button>
                    </div>

                    <div className="mt-4 inline-flex items-center gap-2 rounded-full bg-emerald-500/20 px-3.5 py-1.5 text-xs font-bold text-emerald-300">
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                      <span>{copy.goodDay.ownerPaidTick}</span>
                    </div>

                    <div className="mt-4 rounded-xl border border-white/10 bg-[#050A14] p-4 text-sm text-slate-100">
                      <p className="text-xs font-bold text-emerald-400">PGMantra WhatsApp</p>
                      <p className="mt-1 leading-relaxed">{copy.goodDay.ownerWhatsappBubble}</p>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                    {copy.goodDay.studentEyebrow}
                  </p>
                  <h2 className="font-display text-3xl font-bold text-white sm:text-4xl">
                    {copy.goodDay.studentTitle}
                  </h2>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="rounded-2xl border border-emerald-500/30 bg-[#0B1220] p-5">
                      <div className="inline-flex items-center gap-2 rounded-full bg-emerald-500/20 px-3 py-1 text-xs font-bold text-emerald-300">
                        <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                        <span>Paid</span>
                      </div>
                      <p className="mt-3 text-sm font-semibold leading-relaxed text-white">
                        {copy.goodDay.studentPaidText}
                      </p>
                    </div>
                    <div className="overflow-hidden rounded-2xl border border-emerald-500/30 bg-[#0B1220]">
                      <img
                        src="/images/hostels/pg-common-dining.jpg"
                        alt="Hostel common dining and meals"
                        loading="lazy"
                        className="h-28 w-full object-cover"
                      />
                      <div className="p-4">
                        <p className="text-xs font-bold text-[#10B981]">{copy.goodDay.studentMenuTitle}</p>
                        <p className="mt-1 text-xs leading-relaxed text-slate-200">
                          {copy.goodDay.studentMenuText}
                        </p>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Telugu Walkthrough Video Card */}
            <div className="lg:col-span-5">
              <div className="rounded-2xl border border-emerald-500/35 bg-[#0B141A] p-4 sm:p-5">
                <div className="flex items-start gap-3 sm:gap-4">
                  <button
                    type="button"
                    onClick={() => setVideoModalOpen(true)}
                    aria-label={copy.goodDay.videoBtn}
                    className="group relative w-28 shrink-0 overflow-hidden rounded-xl border border-emerald-500/40 sm:w-32"
                  >
                    <img
                      src={DEMO_VIDEO_SOURCE_CONFIG.posterUrl}
                      alt="PGMantra Telugu promo video thumbnail"
                      loading="lazy"
                      className="aspect-9/16 w-full object-cover"
                    />
                    <span className="absolute inset-0 flex items-center justify-center bg-black/35 transition-colors group-hover:bg-black/20">
                      <span className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-[#10B981] text-[#062822] shadow-lg">
                        <Play className="h-5 w-5 fill-current" />
                      </span>
                    </span>
                  </button>

                  <div className="min-w-0 flex-1">
                    <span className="inline-block rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-xs font-bold text-emerald-200">
                      {copy.goodDay.videoBadge}
                    </span>
                    <h3 className="mt-2 font-display text-lg font-bold text-white">
                      {copy.goodDay.videoTitle}
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-200">
                      {copy.goodDay.videoSub}
                    </p>
                    <button
                      type="button"
                      onClick={() => setVideoModalOpen(true)}
                      className="mt-4 inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-[#10B981] px-4 py-2.5 text-xs font-extrabold text-[#062822] transition-colors hover:bg-emerald-300"
                    >
                      <Play className="h-4 w-4 fill-current" />
                      <span>{copy.goodDay.videoBtn}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SCREEN 4: TWO PHONES */}
      <section className="py-8 sm:py-14">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-400">
                {copy.twoPhones.eyebrow}
              </p>
              <h2 className="mt-1.5 font-display text-2xl font-bold text-slate-900 sm:text-4xl dark:text-white">
                {copy.twoPhones.title}
              </h2>
              <p className="mt-1 text-sm text-slate-600 sm:text-base dark:text-slate-300">
                {copy.twoPhones.subtitle}
              </p>
            </div>

            {/* Mobile toggle for Owner vs Student phone (keeps 1 phone shown cleanly on mobile) */}
            <div className="inline-flex rounded-full border border-slate-200 bg-white p-1 md:hidden dark:border-slate-800 dark:bg-slate-900">
              <button
                type="button"
                aria-pressed={activePhone === 'OWNER'}
                onClick={() => setActivePhone('OWNER')}
                className={`min-h-[40px] rounded-full px-3.5 py-1 text-xs font-bold ${
                  activePhone === 'OWNER' ? 'bg-[#065F46] text-white' : 'text-slate-700 dark:text-slate-200'
                }`}
              >
                {copy.twoPhones.ownerPhoneLabel}
              </button>
              <button
                type="button"
                aria-pressed={activePhone === 'STUDENT'}
                onClick={() => setActivePhone('STUDENT')}
                className={`min-h-[40px] rounded-full px-3.5 py-1 text-xs font-bold ${
                  activePhone === 'STUDENT' ? 'bg-[#065F46] text-white' : 'text-slate-700 dark:text-slate-200'
                }`}
              >
                {copy.twoPhones.studentPhoneLabel}
              </button>
            </div>
          </div>

          <div className="mt-5 grid gap-6 md:grid-cols-2">
            {(
              [
                {
                  id: 'OWNER' as const,
                  title: copy.twoPhones.ownerPhoneLabel,
                  items: copy.twoPhones.ownerItems,
                  orderCls: role === 'STUDENT' ? 'md:order-2' : 'md:order-1',
                },
                {
                  id: 'STUDENT' as const,
                  title: copy.twoPhones.studentPhoneLabel,
                  items: copy.twoPhones.studentItems,
                  orderCls: role === 'STUDENT' ? 'md:order-1' : 'md:order-2',
                },
              ] as const
            ).map((phone) => {
              const isFront = activePhone === phone.id;
              return (
                <button
                  key={phone.id}
                  type="button"
                  aria-pressed={isFront}
                  onClick={() => setActivePhone(phone.id)}
                  className={`pg-card-static w-full p-5 text-left transition-all sm:p-6 ${phone.orderCls} ${
                    isFront ? 'block' : 'hidden md:block'
                  } ${
                    isFront
                      ? 'border-2 border-[#065F46] shadow-[0_12px_32px_-8px_rgba(6,95,70,0.2)] dark:border-emerald-500'
                      : 'border-slate-200 hover:border-emerald-400 dark:border-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between border-b border-slate-100 pb-3 dark:border-slate-800">
                    <span className="inline-flex items-center gap-2 font-display text-base font-bold text-slate-900 sm:text-lg dark:text-white">
                      <Smartphone className="h-5 w-5 text-[#065F46] dark:text-emerald-400" />
                      <span>{phone.title}</span>
                    </span>
                    <span
                      className={`rounded-full px-3 py-1 text-xs font-bold ${
                        isFront
                          ? 'bg-[#065F46] text-white'
                          : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200'
                      }`}
                    >
                      {isFront ? 'Selected' : copy.twoPhones.tapHint}
                    </span>
                  </div>

                  <div className="mt-3.5 space-y-2.5">
                    {phone.items.map((row) => (
                      <div
                        key={row.title}
                        className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-[#FAFCFB] px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950"
                      >
                        <div>
                          <p className="text-sm font-bold text-slate-900 dark:text-white">{row.title}</p>
                          <p className="text-xs text-slate-600 dark:text-slate-300">{row.detail}</p>
                        </div>
                        <span className="shrink-0 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-[#065F46] dark:bg-emerald-950/70 dark:text-emerald-300">
                          {row.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* SCREEN 4.5: HOW IT WORKS IN 3 SIMPLE STEPS */}
      <section className="border-t border-slate-200/80 py-10 sm:py-14 dark:border-slate-800">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-400">
                30-Second Onboarding
              </p>
              <h2 className="mt-1.5 font-display text-2xl font-bold text-slate-900 sm:text-3xl dark:text-white">
                How Hostel Owners Go Digital in 3 Steps
              </h2>
            </div>
            <img
              src="/images/hostels/hostel-owner-reception.jpg"
              alt="Indian hostel owner managing rooms on smartphone"
              loading="lazy"
              className="hidden h-14 w-24 rounded-xl border border-emerald-500/30 object-cover sm:block"
            />
          </div>

          <div className="mt-6 grid gap-5 md:grid-cols-3">
            {[
              {
                step: 'Step 1',
                title: 'Paint Floors & Rooms in 30s',
                desc: 'Create 5 floors of rooms at once, mark AC/Non-AC, and separate Owner/Warden Stay rooms from student beds.',
                img: '/images/illustrations/step1-bulk-rooms.jpg',
                alt: 'Bulk floor and room setup grid on tablet',
              },
              {
                step: 'Step 2',
                title: 'Share 1 QR Link in WhatsApp',
                desc: 'Students enter their own Name, Mobile, Room, and Login with a 4-digit Join Code — you set Rent & Past Dues in one tap.',
                img: '/images/illustrations/step2-qr-registration.jpg',
                alt: 'Hostel QR self-registration and owner approval',
              },
              {
                step: 'Step 3',
                title: 'Collect Rent & Confirm Two-Way',
                desc: 'Approve UPI screenshots with OCR checks, collect digital student sign-offs, and choose Free Group or ₹0.14 Auto WhatsApp.',
                img: '/images/illustrations/step3-upi-signoff.jpg',
                alt: 'UPI rent collection, receipt, and WhatsApp confirmation',
              },
            ].map((card) => (
              <div key={card.step} className="pg-card-static overflow-hidden">
                <div className="aspect-4/3 w-full overflow-hidden bg-[#091120]">
                  <img
                    src={card.img}
                    alt={card.alt}
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                </div>
                <div className="p-4 sm:p-5">
                  <span className="inline-block rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-bold text-[#065F46] dark:text-emerald-300">
                    {card.step}
                  </span>
                  <h3 className="mt-2 font-display text-base font-bold text-slate-900 dark:text-white">
                    {card.title}
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                    {card.desc}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* SCREEN 5: ONE PRICE CARD + TRUST + DEMO FORM */}
      <section
        id="price-trust"
        className="scroll-mt-24 border-t border-slate-200/80 bg-white py-8 sm:py-14 dark:border-slate-800 dark:bg-slate-900/40"
      >
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <div className="grid overflow-hidden rounded-3xl border border-slate-200 shadow-sm lg:grid-cols-12 dark:border-slate-800">
            <div className="flex flex-col justify-between bg-[#065F46] p-6 text-white sm:p-8 lg:col-span-5">
              {role === 'OWNER' ? (
                <div>
                  <span className="inline-block rounded-full bg-white/15 px-3 py-1 text-xs font-bold text-white">
                    {copy.priceTrust.ownerPlanBadge}
                  </span>
                  <h2 className="mt-4 font-display text-2xl font-bold sm:text-3xl">
                    {copy.priceTrust.ownerPriceHeadline}
                  </h2>
                  <p className="mt-2 text-sm leading-relaxed text-emerald-50">
                    {copy.priceTrust.ownerPriceSub}
                  </p>

                  <ul className="mt-5 space-y-2.5 text-sm text-white">
                    {copy.priceTrust.ownerPoints.map((pt) => (
                      <li key={pt} className="flex items-start gap-2.5">
                        <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
                        <span>{pt}</span>
                      </li>
                    ))}
                  </ul>

                  <div className="mt-5 flex flex-col gap-2 text-xs font-semibold">
                    <Link to="/pricing" className="text-emerald-100 underline underline-offset-4 hover:text-white">
                      {copy.priceTrust.calculatorLink}
                    </Link>
                    <Link to="/whatsapp" className="text-emerald-100 underline underline-offset-4 hover:text-white">
                      {copy.priceTrust.whatsappLinkLabel}
                    </Link>
                  </div>
                </div>
              ) : (
                <div>
                  <span className="inline-block rounded-full bg-white/15 px-3 py-1 text-xs font-bold text-white">
                    Resident Access
                  </span>
                  <h2 className="mt-4 font-display text-2xl font-bold sm:text-3xl">
                    {copy.priceTrust.studentFreeTitle}
                  </h2>
                  <p className="mt-3 text-sm leading-relaxed text-emerald-50">
                    {copy.priceTrust.studentFreeBody}
                  </p>
                  <div className="mt-6 flex flex-wrap gap-3">
                    <Link
                      to="/login?role=tenant"
                      className="inline-flex min-h-[48px] items-center rounded-xl bg-white px-5 py-2.5 text-sm font-bold text-[#065F46] hover:bg-emerald-50"
                    >
                      {copy.priceTrust.studentOpenBtn}
                    </Link>
                    <Link
                      to="/hostels"
                      className="inline-flex min-h-[48px] items-center rounded-xl border border-white/40 px-5 py-2.5 text-sm font-bold text-white hover:bg-white/10"
                    >
                      {copy.priceTrust.studentFindBtn}
                    </Link>
                  </div>
                </div>
              )}

              <div className="mt-8 space-y-3 rounded-2xl border border-white/15 bg-[#062822] p-4">
                <p className="font-display text-sm font-bold text-white">{copy.priceTrust.trustTitle}</p>
                <p className="text-xs leading-relaxed text-emerald-100">{copy.priceTrust.trustSub}</p>
                <Link
                  to="/security"
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-300 hover:text-white"
                >
                  <Lock className="h-3.5 w-3.5" />
                  <span>{copy.priceTrust.privacyPill} →</span>
                </Link>
              </div>
            </div>

            <div id="request-demo" className="scroll-mt-24 lg:col-span-7">
              <DemoRequestForm embeddedInSplit />
            </div>
          </div>
        </div>
      </section>

      {/* Public Listings (rendered ONLY when real published hostels exist) */}
      {listings.length > 0 && (
        <section id="listings" className="border-t border-slate-200/80 py-14 dark:border-slate-800">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <h2 className="font-display text-2xl font-bold text-slate-900 sm:text-3xl dark:text-white">
                {tHeading('heading.listingsSection')}
              </h2>
              <Link to="/hostels" className="text-sm font-bold text-[#065F46] hover:underline dark:text-emerald-400">
                Browse all hostels →
              </Link>
            </div>
            <div className="mt-6 grid gap-6 md:grid-cols-3">
              {listings.slice(0, 3).map((pg, idx) => (
                <div key={pg.id} className="pg-card overflow-hidden">
                  <div className="aspect-16/9 w-full overflow-hidden bg-slate-100 dark:bg-slate-800">
                    <ImageWithFallback
                      src={resolveHostelPhotoSrc(pg.photos[0], idx)}
                      alt={`${pg.name} in ${pg.locality}, ${pg.city}`}
                      className="h-full w-full object-cover"
                      fallbackTitle={pg.name}
                    />
                  </div>
                  <div className="p-5">
                    <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">{pg.name}</h3>
                    <p className="mt-1 flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
                      <MapPin className="h-3.5 w-3.5 shrink-0" />
                      <span>{pg.locality}, {pg.city} · {pg.vacantBeds} vacant</span>
                    </p>
                    <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 dark:border-slate-800">
                      <p className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                        From {formatINR(pg.minRent)}/mo
                      </p>
                      <Link to={`/pg/${pg.slug}`} className="pg-btn-primary min-h-[40px] px-3.5 py-2 text-xs text-white">
                        View Hostel
                      </Link>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* SCREEN 6: 4 SHORT QUESTIONS + 3 FREE TOOLS ROW */}
      <section id="faq" className="border-t border-slate-200/80 py-8 sm:py-14 dark:border-slate-800">
        <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 className="font-display text-2xl font-bold text-slate-900 sm:text-3xl dark:text-white">
              {copy.faq.title}
            </h2>
            <Link to="/help" className="text-sm font-bold text-[#065F46] hover:underline dark:text-emerald-400">
              {copy.faq.moreLink}
            </Link>
          </div>

          <div className="mt-5 grid gap-3 sm:mt-6 sm:gap-4 md:grid-cols-2">
            {copy.faq.items.map((item) => (
              <div key={item.q} className="pg-card-static p-4 sm:p-5">
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">{item.q}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{item.a}</p>
              </div>
            ))}
          </div>

          {/* Single Row of 3 Free Tool Tiles */}
          <div className="mt-8 sm:mt-10">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h2 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                {copy.toolsRow.title}
              </h2>
              <Link to="/tools" className="text-sm font-bold text-[#065F46] hover:underline dark:text-emerald-400">
                {copy.toolsRow.allLink}
              </Link>
            </div>
            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              {copy.toolsRow.items.map((tool) => (
                <Link
                  key={tool.to}
                  to={tool.to}
                  className="pg-card flex flex-col justify-between p-5 hover:border-[#065F46]"
                >
                  <div>
                    <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                      {tool.title}
                    </h3>
                    <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-300">{tool.desc}</p>
                  </div>
                  <span className="mt-4 inline-flex items-center gap-1 text-xs font-bold text-[#065F46] dark:text-emerald-400">
                    <span>Open tool</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </span>
                </Link>
              ))}
            </div>
          </div>
        </div>
      </section>

      <PublicFooter />

      {/* Sticky Mobile Bottom Bar */}
      <div
        className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200/90 bg-white/95 px-4 py-2.5 shadow-[0_-6px_20px_rgba(15,23,42,0.06)] md:hidden dark:border-white/10 dark:bg-[#050C1A]/95"
        style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom))' }}
      >
        <div className="mx-auto grid max-w-md grid-cols-2 gap-2.5">
          {whatsappHref.startsWith('http') ? (
            <a
              href={whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="pg-btn-secondary min-h-[48px] px-4 py-2.5 text-sm font-bold"
            >
              <MessageCircle className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
              <span>{copy.mobileBar.whatsapp}</span>
            </a>
          ) : (
            <a href="#request-demo" className="pg-btn-secondary min-h-[48px] px-4 py-2.5 text-sm font-bold">
              <MessageCircle className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
              <span>{copy.mobileBar.whatsapp}</span>
            </a>
          )}
          <a href="#request-demo" className="pg-btn-primary min-h-[48px] px-4 py-2.5 text-sm font-bold text-white">
            <span>{copy.mobileBar.callOrDemo}</span>
            <ArrowRight className="h-4 w-4" />
          </a>
        </div>
      </div>

      {/* Telugu Demo Video Modal (streams only when clicked) */}
      <AccessibleModal
        open={videoModalOpen}
        onClose={() => setVideoModalOpen(false)}
        ariaLabel={DEMO_VIDEO_SOURCE_CONFIG.heading}
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-md"
      >
        <div className="pg-modal-panel relative w-full max-w-sm overflow-hidden rounded-3xl border border-emerald-500/40 bg-slate-950 shadow-2xl">
          <div className="flex items-center justify-between border-b border-white/10 px-4 py-3 text-white">
            <p className="font-display text-sm font-bold">{DEMO_VIDEO_SOURCE_CONFIG.heading}</p>
            <button
              type="button"
              aria-label="Close demo video"
              onClick={() => setVideoModalOpen(false)}
              className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <video
            src={DEMO_VIDEO_SOURCE_CONFIG.videoUrl}
            poster={DEMO_VIDEO_SOURCE_CONFIG.posterUrl}
            controls
            autoPlay
            playsInline
            preload="none"
            className="aspect-9/16 max-h-[75vh] w-full bg-black object-contain"
          >
            <track
              kind="captions"
              src={DEMO_VIDEO_SOURCE_CONFIG.captionsUrl}
              srcLang="te"
              label="Telugu (Tenglish)"
              default
            />
          </video>
        </div>
      </AccessibleModal>

      {/* Full-size System UI Image Zoom Modal */}
      {zoomedImage && (
        <AccessibleModal
          open
          onClose={() => setZoomedImage(null)}
          ariaLabel={zoomedImage.title}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-3 backdrop-blur-md sm:p-6"
        >
          <div className="pg-modal-panel relative max-h-[90vh] w-full max-w-5xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/15 dark:bg-[#0B1220]">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-white/10">
              <p className="font-display text-sm font-bold text-slate-900 dark:text-white">
                {zoomedImage.title}
              </p>
              <button
                type="button"
                aria-label="Close image preview"
                onClick={() => setZoomedImage(null)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-slate-200 text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="max-h-[calc(90vh-4rem)] overflow-auto bg-slate-50 p-3 sm:p-5 dark:bg-[#030712]">
              <img
                src={zoomedImage.src}
                alt={zoomedImage.alt}
                className="mx-auto max-h-[78vh] w-auto max-w-full rounded-xl object-contain shadow-md"
              />
            </div>
          </div>
        </AccessibleModal>
      )}
    </div>
  );
}
