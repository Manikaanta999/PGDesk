import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUpRight,
  BedDouble,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  IndianRupee,
  Lock,
  MapPin,
  MessageCircle,
  Play,
  Receipt,
  Search,
  ShieldCheck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { DemoRequestForm } from '../components/public/DemoRequestForm';
import { HeroProductPreview } from '../components/public/HeroProductPreview';
import { PublicFooter } from '../components/public/PublicFooter';
import { PublicNavbar } from '../components/public/PublicNavbar';
import { SeoHead } from '../components/seo/SeoHead';
import { ImageWithFallback } from '../components/ui/ImageWithFallback';
import { DEMO_VIDEO_CONFIG, SUPPORT_CONTACT_CONFIG } from '../config/marketing';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { useToast } from '../context/ToastContext';
import { SEO_LOCATIONS } from '../data/seoLocations';
import { apiFetch } from '../lib/api';
import { formatINR } from '../lib/format';
import { parseDemoVideoSource } from '../lib/videoConfig';

interface PublicPropertyCard {
  id: number;
  name: string;
  slug: string;
  address: string;
  locality: string;
  city: string;
  genderType: 'BOYS' | 'GIRLS' | 'COED';
  amenities: string[];
  photos: string[];
  description: string;
  totalBeds: number;
  vacantBeds: number;
  minRent: number;
  maxRent: number;
}

const WALKTHROUGH_STEPS = [
  {
    step: 'Step 1 of 3',
    title: 'Set Up Your Hostel, Floors & Beds',
    description:
      'Create your building, add floors and rooms with per-bed rent, and see empty vs occupied beds live across every floor.',
    previewRows: [
      { left: 'Room 101 · Bed A', right: 'Occupied (Ramesh K.)', tone: 'text-slate-700 dark:text-slate-200' },
      { left: 'Room 101 · Bed B', right: 'Empty Bed', tone: 'text-emerald-600 dark:text-emerald-400' },
      { left: 'Room 102 · Bed A', right: 'On Notice (30 Nov)', tone: 'text-amber-600 dark:text-amber-400' },
    ],
  },
  {
    step: 'Step 2 of 3',
    title: 'Admit Students With Encrypted KYC',
    description:
      'Save student phone numbers, guardian contacts, join dates, and masked Aadhaar/ID proofs securely in one searchable register.',
    previewRows: [
      { left: 'Kiran Kumar · Room 101', right: 'ID Verified · Active', tone: 'text-emerald-600 dark:text-emerald-400' },
      { left: 'Sai Charan · Room 103', right: '98480 44556', tone: 'text-slate-700 dark:text-slate-200' },
      { left: 'Manoj Reddy · Room 104', right: 'Portal Invite Sent', tone: 'text-emerald-700 dark:text-emerald-300' },
    ],
  },
  {
    step: 'Step 3 of 3',
    title: 'Collect Cash/UPI Rent & Send WhatsApp Alerts',
    description:
      'Approve student UPI screenshots, issue sequential PDF rent receipts, track repair complaints, and notify defaulters on WhatsApp.',
    previewRows: [
      { left: 'INV-2026-014 · Kiran', right: 'Paid ₹7,000 (UPI)', tone: 'text-emerald-600 dark:text-emerald-400' },
      { left: 'INV-2026-015 · Suresh', right: 'WhatsApp Reminder Sent', tone: 'text-emerald-700 dark:text-emerald-300' },
      { left: 'Room 102 · Fan Repair', right: 'Resolved', tone: 'text-slate-700 dark:text-slate-300' },
    ],
  },
];

const HOW_TO_START_STEPS = [
  {
    number: '01',
    title: 'Request Onboarding & Activate Account',
    description:
      'Submit the quick demo form below or accept your invitation link to set up your owner workspace in under 2 minutes.',
  },
  {
    number: '02',
    title: 'Add Floors, Rooms & Rent Rules',
    description:
      'Configure single, 2-sharing, 3-sharing, or dorm beds, due dates, UPI instructions, and optional GST receipt settings.',
  },
  {
    number: '03',
    title: 'Admit Residents & Track Daily Work',
    description:
      'Monitor vacant beds, student portal invites, UPI payment proofs, expenses, and WhatsApp rent alerts from phone or laptop.',
  },
];

const PLAN_INCLUDED = [
  'Visual room & bed map across multiple hostels',
  'Encrypted student Aadhaar/ID storage & resident portal',
  'Automated monthly invoices & GST-ready PDF receipts',
  'Cash & UPI proof approval queue + payment reversals audit',
  'Expense ledger, monthly profit summary & CSV exports',
  'Owner & Warden role controls + public /pg hostel listing page',
];

const BENTO_BED_CELLS = [
  { label: '101-A', state: 'OCCUPIED' as const },
  { label: '101-B', state: 'OCCUPIED' as const },
  { label: '102-A', state: 'VACANT' as const },
  { label: '102-B', state: 'VACANT' as const },
  { label: '201-A', state: 'OCCUPIED' as const },
  { label: '201-B', state: 'NOTICE' as const },
  { label: '202-A', state: 'OCCUPIED' as const },
  { label: '202-B', state: 'VACANT' as const },
];

export function LandingPage() {
  const [listings, setListings] = useState<PublicPropertyCard[]>([]);
  const [videoActive, setVideoActive] = useState(false);
  const [walkthroughIndex, setWalkthroughIndex] = useState(0);
  const [bedMatrixFilter, setBedMatrixFilter] = useState<'ALL' | 'VACANT' | 'NOTICE'>('ALL');
  const [citySearch, setCitySearch] = useState('');
  const [calcOffer, setCalcOffer] = useState<'LAUNCH' | 'STANDARD'>('LAUNCH');
  const [calcBilling, setCalcBilling] = useState<'MONTHLY' | 'ANNUAL'>('MONTHLY');
  const [calcHostels, setCalcHostels] = useState(1);
  const [calcBeds, setCalcBeds] = useState(50);
  const [calcWhatsappMsgs, setCalcWhatsappMsgs] = useState(50);
  const [calcEmailMsgs, setCalcEmailMsgs] = useState(100);

  const pricingEstimate = useMemo(() => {
    const propsCount = Math.max(1, Math.min(25, calcHostels));
    const bedsCount = Math.max(1, Math.min(1000, calcBeds));
    const firstPropRupees = calcOffer === 'LAUNCH' ? 50 : 99;
    const extraPropRupees = 50;
    const perBedRupees = calcOffer === 'LAUNCH' ? 1 : 3;
    const minMonthly = calcOffer === 'LAUNCH' ? 99 : 149;
    const rawMonthly = firstPropRupees + Math.max(0, propsCount - 1) * extraPropRupees + bedsCount * perBedRupees;
    const monthlySubtotal = Math.max(minMonthly, rawMonthly);
    const annualDiscountPct = calcOffer === 'LAUNCH' ? 10 : 15;
    const effectiveMonthlySub =
      calcBilling === 'ANNUAL' ? Math.round(monthlySubtotal * (1 - annualDiscountPct / 100)) : monthlySubtotal;

    const freeEmailsIncluded = bedsCount * 10;
    const billableEmails = Math.max(0, calcEmailMsgs - freeEmailsIncluded);
    const emailWalletRupees = Number((billableEmails * 0.1).toFixed(2));
    const whatsappWalletRupees = Number((Math.max(0, calcWhatsappMsgs) * 0.18).toFixed(2));
    const totalNotificationsRupees = Number((emailWalletRupees + whatsappWalletRupees).toFixed(2));
    const combinedMonthlyRupees = Math.round((effectiveMonthlySub + totalNotificationsRupees) * 100) / 100;
    const perBedEffective = Number((effectiveMonthlySub / bedsCount).toFixed(2));

    return {
      monthlySubtotal,
      effectiveMonthlySub,
      annualDiscountPct,
      freeEmailsIncluded,
      billableEmails,
      emailWalletRupees,
      whatsappWalletRupees,
      totalNotificationsRupees,
      combinedMonthlyRupees,
      perBedEffective,
      firstPropRupees,
      perBedRupees,
      minMonthly,
    };
  }, [calcOffer, calcBilling, calcHostels, calcBeds, calcWhatsappMsgs, calcEmailMsgs]);

  const { logout, user } = useAuth();
  const { tHeading } = useLanguage();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    apiFetch<{ properties: PublicPropertyCard[] }>('/api/public/properties')
      .then((res) => setListings(res.properties))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const scrollToDemo =
      location.hash === '#demo' || new URLSearchParams(location.search).get('scrollTo') === 'demo';
    if (!scrollToDemo) return;

    const frame = window.requestAnimationFrame(() => {
      const demoSection = document.getElementById('demo');
      if (!demoSection) return;

      demoSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
      demoSection
        .querySelector<HTMLInputElement>('form input:not([type="hidden"]):not([tabindex="-1"])')
        ?.focus({ preventScroll: true });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [location.hash, location.search]);

  const parsedVideo = parseDemoVideoSource(DEMO_VIDEO_CONFIG.videoUrl);

  const featuredApTsLocations = useMemo(
    () => SEO_LOCATIONS.filter((loc) => loc.priority <= 2),
    []
  );
  const indiaHubLocations = useMemo(
    () => SEO_LOCATIONS.filter((loc) => loc.priority === 3),
    []
  );

  const filteredIndiaCities = useMemo(() => {
    const q = citySearch.trim().toLowerCase();
    if (!q) return indiaHubLocations;
    return indiaHubLocations.filter(
      (loc) =>
        loc.city.toLowerCase().includes(q) ||
        loc.state.toLowerCase().includes(q) ||
        loc.famousAreas.some((area) => area.toLowerCase().includes(q)) ||
        loc.collegesAndHubs.some((hub) => hub.toLowerCase().includes(q))
    );
  }, [citySearch, indiaHubLocations]);

  const helpAnswer = (() => {
    const parts: string[] = [];
    if (SUPPORT_CONTACT_CONFIG.phone) {
      parts.push(`Call or message us at ${SUPPORT_CONTACT_CONFIG.phone}`);
    }
    if (SUPPORT_CONTACT_CONFIG.email) {
      parts.push(`email ${SUPPORT_CONTACT_CONFIG.email}`);
    }
    if (parts.length > 0) {
      return `You can reach our onboarding desk via ${parts.join(' or ')}, or submit the demo form on this page.`;
    }
    return 'Submit the Request Demo form above or visit our Contact page for onboarding support. Residents can contact their hostel warden directly inside the Student Portal.';
  })();

  const faqs = useMemo(
    () => [
      {
        q: 'How does PGMantra pricing work for new hostels?',
        a: 'Eligible new hostels start with guided onboarding and a free pilot or 30-day free trial so you can set up rooms, add residents, and test daily billing before paying subscription fees. Outbound WhatsApp and Email automation uses a transparent pay-as-you-go Message Wallet.',
      },
      {
        q: 'Do wardens or owners need computer training to use PGMantra?',
        a: 'No. If your warden uses WhatsApp on a smartphone, they can run PGMantra. Screens are clear, mobile-first, and written in plain everyday English (with Telugu headings option).',
      },
      {
        q: 'How do automated WhatsApp rent reminders work?',
        a: 'PGMantra sends templated rent reminders before the due date and for overdue invoices, tracks delivery status (Sent, Delivered, Read), and automatically respects resident STOP opt-out replies.',
      },
      {
        q: 'Can students upload UPI screenshots and download rent receipts?',
        a: 'Yes. Each student can sign in to their Resident Portal to view their room details, upload UPI payment screenshots, download approved PDF rent receipts, raise repair complaints, and read hostel notices.',
      },
      {
        q: 'Are student mobile numbers and Aadhaar/ID copies secure?',
        a: 'Yes. Uploaded ID proofs and payment files are encrypted server-side and isolated inside your hostel organization account. Students can only access their own records.',
      },
      {
        q: 'Who can I contact for onboarding help?',
        a: helpAnswer,
      },
    ],
    [helpAnswer]
  );

  const jsonLd = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/$/, '')
        : 'https://pgmantra.in';
    return [
      {
        '@context': 'https://schema.org',
        '@type': 'SoftwareApplication',
        name: 'PGMantra',
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Web, Android, iOS',
        url: origin,
        description:
          'Digital hostel and PG management software for bed inventory, student KYC, Cash/UPI billing, GST PDF receipts, complaints, expenses, and WhatsApp rent reminders.',
        areaServed: 'IN',
      },
      {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: faqs.map((item) => ({
          '@type': 'Question',
          name: item.q,
          acceptedAnswer: { '@type': 'Answer', text: item.a },
        })),
      },
    ];
  }, [faqs]);

  const activeStep = WALKTHROUGH_STEPS[walkthroughIndex];

  const handleLaunchTour = () => {
    setWalkthroughIndex(0);
    setVideoActive(true);
    const el = document.getElementById('demo-video');
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const handleCityDirectorySearch = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = citySearch.trim();
    navigate(trimmed ? `/hostels?q=${encodeURIComponent(trimmed)}` : '/hostels');
  };

  return (
    <div id="top" className="min-h-screen bg-[#FAFCFB] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SeoHead
        title="PGMantra — Smart Hostel & PG Management Software + Hostel Directory across India"
        description="Manage beds, student KYC, Cash/UPI rent receipts, expenses, complaints, and WhatsApp reminders in one simple app. Built for Boys & Girls hostels in Guntur, Vijayawada, AP, TS & across India."
        canonicalPath="/"
        jsonLdId="pgmantra-home-jsonld"
        jsonLd={jsonLd}
      />

      <PublicNavbar />

      {/* Hero Section: Architectural Alabaster Canvas + Interactive Product Preview */}
      <section className="pg-canvas-grid relative overflow-hidden border-b border-slate-200/80 pt-24 pb-16 lg:pt-28 sm:pb-24 dark:border-slate-800">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-12">
            {/* Left Column (~45%) */}
            <div className="lg:col-span-5">
              <div className="inline-flex items-center gap-2 rounded-full border border-emerald-200/90 bg-white px-3.5 py-1.5 text-xs font-semibold text-[#065F46] shadow-2xs dark:border-emerald-900/70 dark:bg-slate-900 dark:text-emerald-300">
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-[#10B981]" />
                </span>
                <span>Built for Indian Boys, Girls &amp; Co-Ed Hostels</span>
              </div>

              <h1 className="mt-5 font-display text-4xl font-extrabold tracking-[-0.03em] text-slate-900 text-balance sm:text-[2.85rem] sm:leading-[1.12] dark:text-white">
                {tHeading('heading.hero')}.
              </h1>

              <p className="mt-5 text-base leading-relaxed text-slate-600 sm:text-lg dark:text-slate-300">
                See empty beds across floors, store server-encrypted KYC documents, approve student UPI proofs, and send automated WhatsApp rent alerts from one clean dashboard.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                {user ? (
                  <>
                    <button
                      type="button"
                      onClick={() => navigate(user.role === 'TENANT' ? '/tenant' : user.role === 'ADMIN' ? '/platform-admin' : '/dashboard')}
                      className="pg-btn-primary min-h-[48px] px-6 py-3 text-sm sm:text-base"
                    >
                      <span>Open Dashboard</span>
                      <ArrowRight className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await logout();
                        showToast('Logged out successfully');
                      }}
                      className="inline-flex min-h-[48px] items-center rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm font-semibold text-slate-800 shadow-2xs hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      Logout ({user.name})
                    </button>
                  </>
                ) : (
                  <>
                    <a
                      href="#request-demo"
                      className="pg-btn-primary min-h-[48px] px-6 py-3 text-sm sm:text-base"
                    >
                      <span>Request Free Demo</span>
                      <ArrowRight className="h-4 w-4" />
                    </a>
                    <button
                      type="button"
                      onClick={handleLaunchTour}
                      className="pg-btn-secondary min-h-[48px] px-5 py-3 text-sm"
                    >
                      <Play className="h-4 w-4 text-[#10B981]" />
                      <span>Interactive Product Tour</span>
                    </button>
                  </>
                )}
              </div>

              {/* Compact Trust Metric Bar */}
              <div className="mt-8 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-200/80 pt-5 text-xs font-semibold text-slate-600 dark:border-slate-800 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                  Zero Paper Registers
                </span>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <span className="inline-flex items-center gap-1.5">
                  <Lock className="h-3.5 w-3.5 text-[#065F46] dark:text-emerald-400" />
                  Server-Encrypted KYC
                </span>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <span className="inline-flex items-center gap-1.5">
                  <MessageCircle className="h-3.5 w-3.5 text-[#10B981]" />
                  Meta Verified WhatsApp
                </span>
              </div>
            </div>

            {/* Right Column (~55%): Live Interactive Mini-App Widget + Floating Context Chips */}
            <div className="relative lg:col-span-7">
              <div className="pg-float-slow pointer-events-none absolute -top-4 left-4 z-10 hidden items-center gap-2 rounded-full border border-emerald-200/90 bg-white/90 px-3 py-1.5 text-[11px] font-semibold text-[#065F46] shadow-md backdrop-blur-md sm:inline-flex dark:border-emerald-800/70 dark:bg-slate-900/90 dark:text-emerald-300">
                <BedDouble className="h-3.5 w-3.5 text-[#10B981]" />
                <span>Floor &amp; Bed Map Live</span>
              </div>
              <div className="pg-float-reverse pointer-events-none absolute -bottom-4 right-4 z-10 hidden items-center gap-2 rounded-full border border-slate-200/90 bg-white/90 px-3 py-1.5 text-[11px] font-semibold text-slate-800 shadow-md backdrop-blur-md sm:inline-flex dark:border-slate-700 dark:bg-slate-900/90 dark:text-slate-100">
                <Users className="h-3.5 w-3.5 text-[#065F46] dark:text-emerald-400" />
                <span>Owner + Warden + Student Portal</span>
              </div>
              <div className="pg-animate-fade-up">
                <HeroProductPreview />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Bento Grid 2.0: Visual Management Features (Shown FIRST before Pricing) */}
      <section id="features" className="scroll-mt-24 bg-white py-16 sm:py-24 dark:bg-slate-900/40">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div className="max-w-2xl">
              <p className="text-xs font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-400">
                Complete Hostel Operations Suite
              </p>
              <h2 className="mt-2 font-display text-3xl font-bold tracking-tight text-slate-900 text-balance sm:text-4xl dark:text-white">
                {tHeading('heading.featuresSection')}
              </h2>
              <p className="mt-3 text-base text-slate-600 dark:text-slate-400">
                Built around daily hostel workflows — from live bed matrices and encrypted KYC to UPI verification, repairs, and monthly P&amp;L.
              </p>
            </div>
            <Link
              to="/hostels"
              className="inline-flex min-h-[42px] shrink-0 items-center gap-1.5 rounded-full border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-emerald-500/40 hover:text-[#065F46] dark:border-slate-700 dark:text-slate-200"
            >
              <span>Explore Live Listings</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="mt-10 grid gap-5 md:grid-cols-3">
            {/* 1. Large Card (Span 2 cols): Live Bed Map & Vacancy Control */}
            <div className="pg-card flex flex-col justify-between p-6 md:col-span-2">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="max-w-lg">
                  <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-[#065F46] dark:bg-emerald-950/70 dark:text-emerald-400">
                    <BedDouble className="h-5 w-5" />
                  </div>
                  <h3 className="mt-4 font-display text-xl font-bold text-slate-900 dark:text-white">
                    {tHeading('heading.featureRooms')}
                  </h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                    See vacant, occupied, and notice-period beds across floors in seconds instead of flipping through registers.
                  </p>
                </div>

                {/* Interactive Filter Pills inside Bento Card */}
                <div className="inline-flex rounded-full border border-slate-200 bg-[#FAFCFB] p-0.5 text-[11px] font-semibold dark:border-slate-700 dark:bg-slate-950">
                  {(['ALL', 'VACANT', 'NOTICE'] as const).map((filter) => (
                    <button
                      key={filter}
                      type="button"
                      onClick={() => setBedMatrixFilter(filter)}
                      className={`rounded-full px-3 py-1 transition-colors ${
                        bedMatrixFilter === filter
                          ? 'bg-[#065F46] text-white'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                      }`}
                    >
                      {filter === 'ALL' ? 'All Beds' : filter === 'VACANT' ? 'Vacant' : 'Notice'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-6 rounded-2xl border border-slate-200/80 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950">
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {BENTO_BED_CELLS.filter((cell) =>
                    bedMatrixFilter === 'ALL' ? true : cell.state === bedMatrixFilter
                  ).map((cell) => (
                    <div
                      key={cell.label}
                      className={`flex items-center justify-between rounded-xl border px-3 py-2.5 text-xs font-semibold ${
                        cell.state === 'VACANT'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/70 dark:bg-emerald-950/50 dark:text-emerald-300'
                          : cell.state === 'NOTICE'
                            ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/50 dark:text-amber-300'
                            : 'border-slate-200 bg-white text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300'
                      }`}
                    >
                      <span className="font-mono tabular-nums">{cell.label}</span>
                      <span
                        className={`h-2 w-2 rounded-full ${
                          cell.state === 'VACANT'
                            ? 'bg-[#10B981]'
                            : cell.state === 'NOTICE'
                              ? 'bg-amber-500'
                              : 'bg-slate-400'
                        }`}
                      />
                    </div>
                  ))}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-4 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-[#10B981]" /> Vacant
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-amber-500" /> Notice Period
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-slate-400" /> Occupied
                  </span>
                </div>
              </div>
            </div>

            {/* 2. Tall Card (Span 1 col, 2 rows): Monthly Rent, UPI Proofs & GST Receipts */}
            <div className="pg-card flex flex-col justify-between p-6 md:row-span-2">
              <div>
                <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-[#065F46] dark:bg-emerald-950/70 dark:text-emerald-400">
                  <IndianRupee className="h-5 w-5" />
                </div>
                <h3 className="mt-4 font-display text-xl font-bold text-slate-900 dark:text-white">
                  {tHeading('heading.featureRent')}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  Auto-generate monthly rent bills, review student UPI screenshots in one queue, reverse mistakes cleanly with full audit trails, and issue numbered GST PDF receipts.
                </p>
              </div>

              {/* Stacked Receipt + UPI Queue Mock UI */}
              <div className="mt-6 space-y-3">
                <div className="rounded-2xl border border-emerald-200/90 bg-gradient-to-br from-emerald-50/70 to-white p-4 shadow-xs dark:border-emerald-900/60 dark:from-emerald-950/40 dark:to-slate-950">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-bold text-slate-900 tabular-nums dark:text-white">
                      FY-26-27/041
                    </span>
                    <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800 dark:bg-emerald-900/70 dark:text-emerald-300">
                      PAID
                    </span>
                  </div>
                  <p className="mt-2 font-mono text-2xl font-extrabold text-slate-900 tabular-nums dark:text-white">
                    ₹7,000
                  </p>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                    Kiran Kumar · Room 101 · PDF Receipt Ready
                  </p>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-[#FAFCFB] p-3.5 text-xs dark:border-slate-800 dark:bg-slate-950">
                  <p className="font-semibold text-slate-500 uppercase tracking-wide text-[10px] dark:text-slate-400">
                    UPI Verification Queue
                  </p>
                  <div className="mt-2.5 space-y-2 divide-y divide-slate-100 dark:divide-slate-800">
                    <div className="flex items-center justify-between pt-1">
                      <span className="font-medium text-slate-800 dark:text-slate-200">Suresh K. · Room 102</span>
                      <span className="font-mono font-bold text-amber-700 tabular-nums dark:text-amber-400">₹6,500</span>
                    </div>
                    <div className="flex items-center justify-between pt-2">
                      <span className="font-medium text-slate-800 dark:text-slate-200">Manoj R. · Room 103</span>
                      <span className="font-mono font-bold text-rose-700 tabular-nums dark:text-rose-400">Overdue</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* 3. Standard Card (Span 1 col): Encrypted Aadhaar KYC */}
            <div className="pg-card flex flex-col justify-between p-6">
              <div>
                <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-[#065F46] dark:bg-emerald-950/70 dark:text-emerald-400">
                  <Users className="h-5 w-5" />
                </div>
                <h3 className="mt-4 font-display text-xl font-bold text-slate-900 dark:text-white">
                  {tHeading('heading.featureStudents')}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  Store masked Aadhaar/ID proofs with AES-256 encryption, emergency parent contacts, and invite students to their Resident Portal.
                </p>
              </div>
              <div className="mt-5 rounded-xl border border-slate-200 bg-[#FAFCFB] p-3.5 text-xs dark:border-slate-800 dark:bg-slate-950">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
                  <span className="font-mono text-slate-500">XXXX-XXXX-4812</span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                    <Lock className="h-3 w-3" /> AES-256 Encrypted
                  </span>
                </div>
                <div className="flex items-center justify-between pt-2">
                  <span className="font-medium text-slate-700 dark:text-slate-300">Guardian Verified</span>
                  <span className="font-mono text-slate-500 tabular-nums">+91 98480 XXXXX</span>
                </div>
              </div>
            </div>

            {/* 4. Standard Card (Span 1 col): Complaints & Warden Assignment */}
            <div className="pg-card flex flex-col justify-between p-6">
              <div>
                <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-[#065F46] dark:bg-emerald-950/70 dark:text-emerald-400">
                  <ClipboardList className="h-5 w-5" />
                </div>
                <h3 className="mt-4 font-display text-xl font-bold text-slate-900 dark:text-white">
                  {tHeading('heading.featureComplaints')}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  Residents attach repair photos directly in their portal. Assign branch wardens, post reply notes, and broadcast pinned notices.
                </p>
              </div>
              <div className="mt-5 rounded-xl border border-slate-200 bg-[#FAFCFB] p-3.5 text-xs dark:border-slate-800 dark:bg-slate-950">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
                  <span className="font-medium text-slate-900 dark:text-white">Room 203 · Wi-Fi Router</span>
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
                    In Progress
                  </span>
                </div>
                <div className="flex items-center justify-between pt-2">
                  <span className="text-slate-500 dark:text-slate-400">Assigned: Ramesh Warden</span>
                  <span className="font-semibold text-[#065F46] dark:text-emerald-400">Notice Board On</span>
                </div>
              </div>
            </div>

            {/* 5. Wide Card (Span 3 cols on lg or 2+1 cleanly): Income, Expenses & Net Profit + Multi-Hostel Control */}
            <div className="pg-card grid gap-6 p-6 md:col-span-3 lg:grid-cols-12 lg:items-center">
              <div className="lg:col-span-5">
                <div className="flex items-center gap-2.5">
                  <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-[#065F46] dark:bg-emerald-950/70 dark:text-emerald-400">
                    <Receipt className="h-5 w-5" />
                  </div>
                  <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    <ShieldCheck className="h-5 w-5" />
                  </div>
                </div>
                <h3 className="mt-4 font-display text-xl font-bold text-slate-900 dark:text-white">
                  Income, Expenses, Net Profit &amp; Multi-Hostel Roles
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  Track kitchen groceries, electricity, water tankers, and staff salaries alongside rent collected — with strict Owner vs. Branch Warden permissions.
                </p>
              </div>

              <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Rent Collected</p>
                    <p className="mt-0.5 font-mono text-lg font-extrabold text-slate-900 tabular-nums dark:text-white">
                      ₹1,48,500
                    </p>
                    <div className="mt-2 h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800">
                      <div className="h-2 w-[88%] rounded-full bg-[#065F46]" />
                    </div>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Kitchen &amp; Power</p>
                    <p className="mt-0.5 font-mono text-lg font-extrabold text-slate-700 tabular-nums dark:text-slate-200">
                      ₹34,200
                    </p>
                    <div className="mt-2 h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800">
                      <div className="h-2 w-[26%] rounded-full bg-amber-500" />
                    </div>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Net Margin</p>
                    <p className="mt-0.5 font-mono text-lg font-extrabold text-[#10B981] tabular-nums">
                      +₹1,14,300
                    </p>
                    <p className="mt-1.5 text-[11px] font-semibold text-[#065F46] dark:text-emerald-400">
                      Brodipet A · Owner + Warden Scoped
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* High-Contrast Dark Forest WhatsApp Automation Section (#062822) */}
      <section id="whatsapp" className="scroll-mt-24 border-y border-[#0F3D34] bg-[#062822] py-16 text-white sm:py-24">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid items-center gap-10 lg:grid-cols-12">
            <div className="lg:col-span-6">
              <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-950/60 px-3.5 py-1 text-xs font-semibold text-emerald-300">
                <MessageCircle className="h-3.5 w-3.5 text-[#10B981]" />
                <span>WhatsApp Business &amp; Email Automation</span>
              </div>
              <h2 className="mt-4 font-display text-3xl font-bold tracking-tight text-white text-balance sm:text-4xl">
                Send Polite Rent Reminders Automatically — With Delivery Proof
              </h2>
              <p className="mt-3 text-base leading-relaxed text-emerald-100/80">
                No awkward reminder calls on the 5th of every month. Connect your hostel&apos;s own WhatsApp Business number (including Coexistence) or use platform fallback, preview exact Message Wallet credits upfront, and watch live delivery receipts.
              </p>

              <ul className="mt-6 space-y-3.5 text-sm text-emerald-50/90">
                <li className="flex items-start gap-3">
                  <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-[#10B981]">
                    <Check className="h-3.5 w-3.5" />
                  </span>
                  <span>
                    <strong className="text-white">Upfront Cost Preview:</strong> Review exact recipient count and wallet credits before launching any bulk reminder run.
                  </span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-[#10B981]">
                    <Check className="h-3.5 w-3.5" />
                  </span>
                  <span>
                    <strong className="text-white">Live Delivery Ticks:</strong> Track <span className="font-mono text-xs text-emerald-300">Sent → Delivered → Read</span> status for every resident.
                  </span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-[#10B981]">
                    <Check className="h-3.5 w-3.5" />
                  </span>
                  <span>
                    <strong className="text-white">STOP Opt-Out Protection:</strong> Automatic opt-out handling plus Resend Email delivery backup.
                  </span>
                </li>
              </ul>
            </div>

            <div className="lg:col-span-6">
              <div className="rounded-3xl border border-[#0F3D34] bg-[#0B141A] p-5 shadow-2xl sm:p-6">
                <div className="flex items-center justify-between border-b border-slate-800 pb-3.5">
                  <div className="flex items-center gap-3">
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[#10B981] text-[#062822]">
                      <MessageCircle className="h-5 w-5" />
                    </span>
                    <div>
                      <p className="font-display text-sm font-bold text-white">Sri Sai Boys Hostel · Official</p>
                      <p className="text-xs text-emerald-300/80">Meta WhatsApp Cloud API · Verified</p>
                    </div>
                  </div>
                  <span className="rounded-full bg-emerald-500/15 px-3 py-1 text-[11px] font-semibold text-emerald-300">
                    ✓✓ Read Receipt
                  </span>
                </div>

                <div className="mt-4 space-y-3">
                  <div className="max-w-md rounded-2xl rounded-tl-xs border border-slate-800 bg-[#1F2C34] p-4 text-sm">
                    <p className="text-xs font-semibold text-[#10B981]">Sri Sai Boys Hostel · Brodipet</p>
                    <p className="mt-1.5 leading-relaxed text-slate-100">
                      Hello Suresh, your rent invoice <span className="font-mono font-semibold text-white">INV-26-048</span> of{' '}
                      <span className="font-mono font-semibold tabular-nums text-white">₹6,500</span> for Room 102 is due on{' '}
                      <strong>05 Dec 2026</strong>. Pay via UPI and upload your reference inside the Student Portal.
                    </p>
                    <div className="mt-2 flex items-center justify-end gap-1 text-[11px] text-sky-400">
                      <span className="font-mono">09:05 AM</span>
                      <CheckCheck className="h-4 w-4" />
                    </div>
                  </div>

                  <div className="ml-auto max-w-xs rounded-2xl rounded-tr-xs bg-[#005C4B] p-3 text-xs text-emerald-50">
                    Paid ₹6,500 on PhonePe and uploaded screenshot in Resident Portal!
                  </div>
                </div>

                {/* Delivery Status Timeline */}
                <div className="mt-5 grid grid-cols-3 gap-2 border-t border-slate-800 pt-4 text-[11px]">
                  <div className="rounded-xl bg-slate-900/80 px-3 py-2">
                    <p className="font-mono text-slate-400">09:00 AM</p>
                    <p className="mt-0.5 font-semibold text-slate-200">Queued</p>
                  </div>
                  <div className="rounded-xl bg-slate-900/80 px-3 py-2">
                    <p className="font-mono text-slate-400">09:01 AM</p>
                    <p className="mt-0.5 font-semibold text-emerald-300">✓✓ Delivered</p>
                  </div>
                  <div className="rounded-xl bg-slate-900/80 px-3 py-2">
                    <p className="font-mono text-slate-400">09:05 AM</p>
                    <p className="mt-0.5 font-semibold text-sky-400">✓✓ Read by Suresh</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* How It Works + Interactive Walkthrough */}
      <section id="how-it-works" className="scroll-mt-24 bg-white py-16 sm:py-24 dark:bg-slate-900/40">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-400">
              Simple 3-Step Rollout
            </p>
            <h2 className="mt-2 font-display text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
              {tHeading('heading.howItWorksSection')}
            </h2>
            <p className="mt-2 text-base text-slate-600 dark:text-slate-400">
              Three practical steps to replace paper notebooks without disrupting daily hostel work.
            </p>
          </div>

          <div className="mt-10 grid gap-6 md:grid-cols-3">
            {HOW_TO_START_STEPS.map((step) => (
              <div key={step.number} className="pg-card p-6">
                <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#065F46] font-mono text-sm font-bold text-white">
                  {step.number}
                </div>
                <h3 className="mt-4 font-display text-lg font-bold text-slate-900 dark:text-white">
                  {step.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  {step.description}
                </p>
              </div>
            ))}
          </div>

          {/* Interactive Screen Walkthrough */}
          <div id="demo-video" className="mt-16 scroll-mt-28">
            <div className="text-center">
              <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl dark:text-white">
                {tHeading('heading.demoSection')}
              </h2>
              <p className="mt-2 text-base text-slate-600 dark:text-slate-400">
                Click Play to step through rooms, student admissions, rent approvals, and repairs interactively.
              </p>
            </div>

            <div className="mx-auto mt-8 max-w-5xl overflow-hidden rounded-3xl border border-[#0F3D34] bg-[#062822] shadow-xl">
              <div className="relative min-h-[340px] w-full">
                {!videoActive ? (
                  <div className="flex min-h-[340px] flex-col items-center justify-center p-8 text-center text-white">
                    <div className="grid w-full max-w-3xl gap-3 opacity-85 sm:grid-cols-3">
                      <div className="rounded-2xl border border-[#0F3D34] bg-[#0B141A]/70 p-4 text-left">
                        <p className="font-mono text-[11px] text-emerald-300">STEP 01</p>
                        <p className="mt-1 font-display text-sm font-bold">Floors &amp; Vacant Beds</p>
                      </div>
                      <div className="rounded-2xl border border-[#0F3D34] bg-[#0B141A]/70 p-4 text-left">
                        <p className="font-mono text-[11px] text-emerald-300">STEP 02</p>
                        <p className="mt-1 font-display text-sm font-bold">Encrypted Aadhaar KYC</p>
                      </div>
                      <div className="rounded-2xl border border-[#0F3D34] bg-[#0B141A]/70 p-4 text-left">
                        <p className="font-mono text-[11px] text-emerald-300">STEP 03</p>
                        <p className="mt-1 font-display text-sm font-bold">UPI &amp; WhatsApp Receipts</p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setWalkthroughIndex(0);
                        setVideoActive(true);
                      }}
                      aria-label="Play PGMantra demo walkthrough"
                      className="mt-8 inline-flex min-h-[52px] items-center gap-3 rounded-full bg-[#10B981] px-7 py-3 text-base font-bold text-[#062822] shadow-lg transition-transform hover:scale-[1.02] hover:bg-emerald-400"
                    >
                      <Play className="h-5 w-5 fill-current" />
                      <span>Launch Interactive Walkthrough</span>
                    </button>
                    <p className="mt-3 text-xs font-medium text-emerald-100/80 sm:text-sm">
                      Interactive product tour — works offline without video buffering
                    </p>
                  </div>
                ) : parsedVideo.type === 'mp4' ? (
                  <video
                    src={parsedVideo.src}
                    controls
                    autoPlay
                    playsInline
                    className="aspect-16/9 w-full bg-black object-cover"
                  />
                ) : parsedVideo.type === 'embed' ? (
                  <iframe
                    src={parsedVideo.src}
                    title={DEMO_VIDEO_CONFIG.heading}
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                    className="aspect-16/9 w-full border-0"
                  />
                ) : (
                  <div className="flex min-h-[340px] w-full flex-col justify-between p-6 text-white sm:p-8">
                    <div className="flex items-center justify-between gap-4 border-b border-[#0F3D34] pb-4">
                      <div>
                        <p className="font-mono text-xs font-semibold tracking-wide text-[#10B981] uppercase">
                          {activeStep.step}
                        </p>
                        <h3 className="mt-1 font-display text-xl font-bold sm:text-2xl">{activeStep.title}</h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => setVideoActive(false)}
                        aria-label="Close walkthrough"
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-[#0F3D34] px-4 py-1.5 text-xs font-semibold text-emerald-100 hover:bg-[#0B141A]"
                      >
                        <X className="h-4 w-4" />
                        <span>Close</span>
                      </button>
                    </div>

                    <div className="my-6 grid gap-6 md:grid-cols-12 md:items-center">
                      <div className="md:col-span-6">
                        <p className="text-base leading-relaxed text-emerald-100/85">{activeStep.description}</p>
                      </div>
                      <div className="rounded-2xl border border-slate-200 bg-white p-4 text-slate-900 md:col-span-6 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100">
                        <p className="border-b border-slate-200 pb-2 text-[11px] font-bold text-slate-500 uppercase dark:border-slate-800">
                          PGMantra Screen Preview
                        </p>
                        <div className="mt-2 divide-y divide-slate-100 text-sm dark:divide-slate-800">
                          {activeStep.previewRows.map((row) => (
                            <div key={row.left} className="flex items-center justify-between py-2.5">
                              <span className="font-medium">{row.left}</span>
                              <span className={`font-semibold ${row.tone}`}>{row.right}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#0F3D34] pt-4">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={walkthroughIndex === 0}
                          onClick={() => setWalkthroughIndex((i) => Math.max(0, i - 1))}
                          className="inline-flex min-h-[40px] items-center gap-1 rounded-full border border-[#0F3D34] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#0B141A] disabled:opacity-40"
                        >
                          <ChevronLeft className="h-4 w-4" />
                          <span>Previous</span>
                        </button>
                        <button
                          type="button"
                          disabled={walkthroughIndex === WALKTHROUGH_STEPS.length - 1}
                          onClick={() => setWalkthroughIndex((i) => Math.min(WALKTHROUGH_STEPS.length - 1, i + 1))}
                          className="inline-flex min-h-[40px] items-center gap-1 rounded-full bg-[#10B981] px-4 py-1.5 text-xs font-bold text-[#062822] hover:bg-emerald-400 disabled:opacity-40"
                        >
                          <span>Next Step</span>
                          <ChevronRight className="h-4 w-4" />
                        </button>
                      </div>
                      <a
                        href="#request-demo"
                        onClick={() => setVideoActive(false)}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-white px-4 py-1.5 text-xs font-bold text-[#065F46] hover:bg-emerald-50"
                      >
                        <span>Request Demo</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* AP, Telangana & All-India SEO Cities Section */}
      <section id="cities" className="scroll-mt-24 border-t border-slate-200/80 bg-[#F8FAFC] py-16 sm:py-24 dark:border-slate-800 dark:bg-slate-950">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div className="max-w-2xl">
              <p className="text-xs font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-400">
                Andhra Pradesh · Telangana · Pan-India College Belts
              </p>
              <h2 className="mt-2 font-display text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
                Built for Hostels Near Every Major Campus &amp; Coaching Hub
              </h2>
              <p className="mt-2 text-base text-slate-600 dark:text-slate-400">
                Primary Launch Hubs in Guntur, Vijayawada, Visakhapatnam, Tirupati &amp; Hyderabad — plus coaching and IT hubs nationwide.
              </p>
            </div>
            <Link
              to="/hostels"
              className="inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-full border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-800 shadow-2xs transition-colors hover:border-emerald-500/40 hover:text-[#065F46] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <span>Search All Cities</span>
              <ArrowUpRight className="h-4 w-4" />
            </Link>
          </div>

          {/* Primary Launch Hubs */}
          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {featuredApTsLocations.slice(0, 5).map((loc) => (
              <Link
                key={loc.slug}
                to={`/hostels/${loc.slug}`}
                className="pg-card group flex flex-col justify-between p-5 hover:border-emerald-500/50"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] font-bold uppercase tracking-wide text-[#065F46] dark:text-emerald-400">
                      {loc.state}
                    </p>
                    <ArrowUpRight className="h-4 w-4 text-slate-400 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-[#065F46] dark:group-hover:text-emerald-400" />
                  </div>
                  <h3 className="mt-1.5 font-display text-lg font-bold text-slate-900 group-hover:text-[#065F46] dark:text-white dark:group-hover:text-emerald-400">
                    {loc.city}
                  </h3>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {loc.famousAreas.slice(0, 3).map((area) => (
                    <span
                      key={area}
                      className="rounded-full bg-[#FAFCFB] border border-slate-200/80 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-400"
                    >
                      {area.replace(/\s*\([^)]*\)/g, '')}
                    </span>
                  ))}
                </div>
              </Link>
            ))}
          </div>

          {/* Interactive Search Input + Pan-India City Filter Pills */}
          <div className="mt-8 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-2xs dark:border-slate-800 dark:bg-slate-900">
            <form onSubmit={handleCityDirectorySearch} className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={citySearch}
                  onChange={(e) => setCitySearch(e.target.value)}
                  placeholder="Search hostels by city or college..."
                  aria-label="Search hostels by city or college"
                  className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
              </div>
              <button
                type="submit"
                className="pg-btn-primary min-h-[44px] px-5 py-2.5 text-xs sm:text-sm"
              >
                <span>Search Hostels</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Pan-India Directory:</span>
              {filteredIndiaCities.length === 0 ? (
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Press Search Hostels above to search &ldquo;{citySearch}&rdquo; across all listings.
                </span>
              ) : (
                filteredIndiaCities.map((loc) => (
                  <Link
                    key={loc.slug}
                    to={`/hostels/${loc.slug}`}
                    className="rounded-full border border-slate-200 bg-[#FAFCFB] px-3 py-1 text-xs font-semibold text-slate-700 transition-colors hover:border-emerald-500/60 hover:bg-emerald-50/50 hover:text-[#065F46] dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300 dark:hover:text-emerald-400"
                  >
                    {loc.city}
                  </Link>
                ))
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Unified Split Conversion Card: Pricing (Deep Emerald) + Interactive Monthly Calculator + Demo Request Form */}
      <section id="pricing" className="scroll-mt-24 border-t border-slate-200/80 bg-white py-16 sm:py-24 dark:border-slate-800 dark:bg-slate-900/40">
        <div className="mx-auto max-w-6xl space-y-10 px-4 sm:px-6 lg:px-8">
          <p className="rounded-2xl border border-emerald-200 bg-emerald-50 px-5 py-4 text-center text-base font-semibold leading-relaxed text-emerald-900 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-100 sm:text-lg">
            30-Day Free Trial · Then from ₹99/month — Launch pricing is ₹1 per occupied bed, plus ₹50 per hostel.
          </p>
          {/* Transparent Pricing Formula & Per-Month Cost Calculator */}
          <div className="pg-card-static overflow-hidden border border-slate-200/90 p-6 sm:p-8 dark:border-slate-800">
            <div className="flex flex-col justify-between gap-4 border-b border-slate-200/80 pb-6 lg:flex-row lg:items-end dark:border-slate-800">
              <div className="max-w-2xl">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-[#065F46] dark:border-emerald-900/70 dark:bg-emerald-950/50 dark:text-emerald-300">
                  <IndianRupee className="h-3.5 w-3.5" />
                  <span>How PGMantra Charges — Zero Hidden Fees</span>
                </span>
                <h2 className="mt-3 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl dark:text-white">
                  Monthly Software &amp; Notifications Calculator
                </h2>
                <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
                  Start with a <strong className="text-slate-900 dark:text-white">30-Day Free Trial</strong>. Afterwards, pay a simple per-hostel base + per occupied bed fee, plus pay-as-you-go wallet credits only when you send outbound WhatsApp or overage Email reminders.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <div className="inline-flex rounded-xl border border-slate-200 bg-[#FAFCFB] p-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950">
                  <button
                    type="button"
                    onClick={() => setCalcOffer('LAUNCH')}
                    className={`rounded-lg px-3 py-1.5 transition-colors ${calcOffer === 'LAUNCH' ? 'bg-[#065F46] text-white' : 'text-slate-600 dark:text-slate-300'}`}
                  >
                    Launch Offer
                  </button>
                  <button
                    type="button"
                    onClick={() => setCalcOffer('STANDARD')}
                    className={`rounded-lg px-3 py-1.5 transition-colors ${calcOffer === 'STANDARD' ? 'bg-[#065F46] text-white' : 'text-slate-600 dark:text-slate-300'}`}
                  >
                    Standard Plan
                  </button>
                </div>
                <div className="inline-flex rounded-xl border border-slate-200 bg-[#FAFCFB] p-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950">
                  <button
                    type="button"
                    onClick={() => setCalcBilling('MONTHLY')}
                    className={`rounded-lg px-3 py-1.5 transition-colors ${calcBilling === 'MONTHLY' ? 'bg-slate-900 text-white dark:bg-emerald-700' : 'text-slate-600 dark:text-slate-300'}`}
                  >
                    Monthly
                  </button>
                  <button
                    type="button"
                    onClick={() => setCalcBilling('ANNUAL')}
                    className={`rounded-lg px-3 py-1.5 transition-colors ${calcBilling === 'ANNUAL' ? 'bg-slate-900 text-white dark:bg-emerald-700' : 'text-slate-600 dark:text-slate-300'}`}
                  >
                    Annual (-{calcOffer === 'LAUNCH' ? '10%' : '15%'})
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-6 grid gap-8 lg:grid-cols-12">
              {/* Sliders / Inputs */}
              <div className="space-y-5 lg:col-span-7">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="rounded-2xl border border-slate-200/80 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950">
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span className="text-slate-700 dark:text-slate-300">Hostel Properties</span>
                      <span className="font-mono text-sm text-[#065F46] dark:text-emerald-400">{calcHostels}</span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={10}
                      value={calcHostels}
                      onChange={(e) => setCalcHostels(Number(e.target.value))}
                      aria-label="Number of hostel properties"
                      className="mt-3 w-full accent-[#065F46]"
                    />
                    <p className="mt-1 text-[11px] text-slate-500">
                      ₹{pricingEstimate.firstPropRupees}/mo first hostel + ₹50/extra
                    </p>
                  </div>

                  <div className="rounded-2xl border border-slate-200/80 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950">
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span className="text-slate-700 dark:text-slate-300">Occupied Beds</span>
                      <span className="font-mono text-sm text-[#065F46] dark:text-emerald-400">{calcBeds} beds</span>
                    </div>
                    <input
                      type="range"
                      min={10}
                      max={400}
                      step={5}
                      value={calcBeds}
                      onChange={(e) => setCalcBeds(Number(e.target.value))}
                      aria-label="Occupied beds count"
                      className="mt-3 w-full accent-[#065F46]"
                    />
                    <p className="mt-1 text-[11px] text-slate-500">
                      ₹{pricingEstimate.perBedRupees}/occupied bed/mo (Min ₹{pricingEstimate.minMonthly}/mo)
                    </p>
                  </div>

                  <div className="rounded-2xl border border-slate-200/80 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950">
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span className="text-slate-700 dark:text-slate-300">WhatsApp Rent Alerts / mo</span>
                      <span className="font-mono text-sm text-[#065F46] dark:text-emerald-400">{calcWhatsappMsgs} msgs</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={600}
                      step={10}
                      value={calcWhatsappMsgs}
                      onChange={(e) => setCalcWhatsappMsgs(Number(e.target.value))}
                      aria-label="Monthly WhatsApp messages"
                      className="mt-3 w-full accent-[#065F46]"
                    />
                    <p className="mt-1 text-[11px] text-slate-500">
                      Estimated ₹0.18/WhatsApp alert via wallet (In-app notifications free)
                    </p>
                    <p className="mt-1 text-[10px] leading-4 text-amber-700 dark:text-amber-300">
                      This may vary according to Meta&apos;s current WhatsApp policies, pricing, and message category rules.
                    </p>
                  </div>

                  <div className="rounded-2xl border border-slate-200/80 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950">
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span className="text-slate-700 dark:text-slate-300">Email Invoices &amp; Alerts / mo</span>
                      <span className="font-mono text-sm text-[#065F46] dark:text-emerald-400">{calcEmailMsgs} emails</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1000}
                      step={25}
                      value={calcEmailMsgs}
                      onChange={(e) => setCalcEmailMsgs(Number(e.target.value))}
                      aria-label="Monthly Email notifications"
                      className="mt-3 w-full accent-[#065F46]"
                    />
                    <p className="mt-1 text-[11px] text-slate-500">
                      Includes {pricingEstimate.freeEmailsIncluded} free emails/mo (10/bed) · ₹0.10 after
                    </p>
                  </div>
                </div>
              </div>

              {/* Monthly Breakdown Summary Card */}
              <div className="flex flex-col justify-between rounded-2xl bg-[#062822] p-6 text-white lg:col-span-5">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
                    Estimated Monthly Breakdown
                  </p>
                  <div className="mt-4 space-y-3 border-b border-emerald-900/80 pb-4 text-sm">
                    <div className="flex items-center justify-between">
                      <span className="text-emerald-100/80">
                        Software Subscription ({calcOffer === 'LAUNCH' ? 'Launch' : 'Standard'})
                      </span>
                      <span className="font-mono font-semibold text-white">
                        {formatINR(pricingEstimate.effectiveMonthlySub)}/mo
                      </span>
                    </div>
                    {calcBilling === 'ANNUAL' && (
                      <div className="flex items-center justify-between text-xs text-emerald-300">
                        <span>Annual plan savings ({pricingEstimate.annualDiscountPct}% off)</span>
                        <span className="font-mono">
                          -{formatINR(pricingEstimate.monthlySubtotal - pricingEstimate.effectiveMonthlySub)}/mo
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between">
                      <span className="text-emerald-100/80">WhatsApp Wallet ({calcWhatsappMsgs} alerts)</span>
                      <span className="font-mono font-semibold text-white">
                        ₹{pricingEstimate.whatsappWalletRupees.toFixed(2)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-emerald-100/80">
                        Email Overage ({pricingEstimate.billableEmails} billed / {pricingEstimate.freeEmailsIncluded} free)
                      </span>
                      <span className="font-mono font-semibold text-white">
                        ₹{pricingEstimate.emailWalletRupees.toFixed(2)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mt-4">
                  <div className="flex items-baseline justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-emerald-200">
                      Estimated Total / Month
                    </span>
                    <span className="font-mono text-3xl font-extrabold text-white">
                      ₹{pricingEstimate.combinedMonthlyRupees.toLocaleString('en-IN')}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs text-emerald-200/80">
                    Effective software cost: <strong className="text-white">₹{pricingEstimate.perBedEffective}/bed/month</strong> · In-App student alerts are always free.
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="grid overflow-hidden rounded-3xl border border-slate-200/90 shadow-[0_16px_42px_-12px_rgba(6,95,70,0.16)] lg:grid-cols-12 dark:border-slate-800">
            {/* Left Half: Deep Emerald Pilot & Pricing */}
            <div className="flex flex-col justify-between bg-[#065F46] p-7 text-white sm:p-9 lg:col-span-5">
              <div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-emerald-100">
                  Early-Stage Owner Pilot
                </span>
                <h2 className="mt-4 font-display text-3xl font-bold tracking-tight text-white">
                  {tHeading('heading.freeToUseSection')}
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-emerald-100/90">
                  Start with a <strong className="text-white">30-Day Free Trial + Guided Setup</strong>. Digitize your rooms, KYC, and UPI billing before paying subscription fees.
                </p>

                <ul className="mt-6 space-y-3 text-sm text-emerald-50">
                  {PLAN_INCLUDED.map((benefit) => (
                    <li key={benefit} className="flex items-start gap-2.5">
                      <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-400/20 text-emerald-300">
                        <Check className="h-3.5 w-3.5" />
                      </span>
                      <span>{benefit}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-8 rounded-2xl border border-emerald-400/25 bg-[#062822]/70 p-4 text-xs text-emerald-100">
                <div className="flex items-center gap-2 font-semibold text-white">
                  <Wallet className="h-4 w-4 text-[#10B981]" />
                  <span>Transparent Message Wallet</span>
                </div>
                <p className="mt-1 leading-relaxed text-emerald-100/80">
                  Pay only for outbound WhatsApp or Email credits you choose to send — zero forced monthly bulk bundles.
                </p>
                <Link
                  to="/contact"
                  className="mt-3 inline-flex items-center gap-1 font-semibold text-emerald-300 hover:text-white"
                >
                  <span>Questions? Talk to our team</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>

            {/* Right Half: Crisp White Demo Form */}
            <div id="request-demo" className="scroll-mt-24 lg:col-span-7">
              <DemoRequestForm embeddedInSplit />
            </div>
          </div>
        </div>
      </section>

      {/* Public Hostels Directory Preview (shown when live listings exist) */}
      {listings.length > 0 && (
        <section id="listings" className="border-t border-slate-200/80 bg-[#FAFCFB] py-16 dark:border-slate-800 dark:bg-slate-950">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="max-w-2xl">
                <h2 className="font-display text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
                  {tHeading('heading.listingsSection')}
                </h2>
                <p className="mt-2 text-base text-slate-600 dark:text-slate-400">
                  Live hostels and vacant beds published directly by owners on PGMantra.
                </p>
              </div>
              <Link to="/hostels" className="text-sm font-semibold text-[#065F46] hover:underline dark:text-emerald-400">
                Search all listings →
              </Link>
            </div>

            <div className="mt-8 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {listings.slice(0, 6).map((pg) => (
                <div key={pg.id} className="pg-card overflow-hidden">
                  <div className="aspect-16/9 w-full overflow-hidden bg-slate-100 dark:bg-slate-800">
                    <ImageWithFallback
                      src={pg.photos[0]}
                      alt={`${pg.name} in ${pg.locality}, ${pg.city}`}
                      className="h-full w-full object-cover"
                      fallbackTitle={pg.name}
                    />
                  </div>
                  <div className="p-5">
                    <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                      <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[#065F46] dark:bg-emerald-950/60 dark:text-emerald-300">
                        {pg.genderType === 'BOYS' ? 'Boys Hostel' : pg.genderType === 'GIRLS' ? 'Girls Hostel' : 'Co-Ed Hostel'}
                      </span>
                      <span className="font-mono text-emerald-700 tabular-nums dark:text-emerald-400">
                        {pg.vacantBeds} empty beds
                      </span>
                    </div>
                    <h3 className="mt-2 font-display text-lg font-bold text-slate-900 dark:text-white">{pg.name}</h3>
                    <p className="mt-1 flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
                      <MapPin className="h-3.5 w-3.5 shrink-0" />
                      <span>{pg.locality}, {pg.city}</span>
                    </p>
                    <p className="mt-2 line-clamp-2 text-sm text-slate-600 dark:text-slate-400">{pg.description}</p>
                    <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-4 dark:border-slate-800">
                      <div>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">Starting from</span>
                        <p className="font-mono text-base font-bold tabular-nums text-slate-900 dark:text-white">
                          {formatINR(pg.minRent)}/mo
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
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Customer FAQ */}
      <section id="faq" className="border-t border-slate-200/80 bg-[#FAFCFB] py-16 dark:border-slate-800 dark:bg-slate-950">
        <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
          <h2 className="font-display text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            {tHeading('heading.faqSection')}
          </h2>
          <div className="mt-8 divide-y divide-slate-200 rounded-2xl border border-slate-200/90 bg-white px-6 dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
            {faqs.map((item) => (
              <div key={item.q} className="py-5">
                <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">{item.q}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 sm:text-base dark:text-slate-300">{item.a}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Final Call To Action */}
      <section className="border-t border-[#0F3D34] bg-[#062822] py-16 text-white">
        <div className="mx-auto max-w-4xl px-4 text-center sm:px-6 lg:px-8">
          <h2 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">
            {tHeading('heading.finalCtaSection')}
          </h2>
          <p className="mt-3 text-base text-emerald-100/85 sm:text-lg">
            Join PGMantra and manage beds, UPI rent, KYC, complaints, and WhatsApp reminders from one place.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
            <a
              href="#request-demo"
              className="inline-flex min-h-[48px] items-center gap-2 rounded-full bg-[#10B981] px-7 py-3 text-sm font-bold text-[#062822] transition-colors hover:bg-emerald-400"
            >
              <span>Request Demo</span>
              <ArrowRight className="h-4 w-4" />
            </a>
            <Link
              to="/login"
              className="inline-flex min-h-[48px] items-center rounded-full border border-emerald-400/40 bg-[#065F46]/40 px-7 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#065F46]"
            >
              Owner &amp; Resident Login
            </Link>
          </div>
        </div>
      </section>

      <PublicFooter />
    </div>
  );
}
