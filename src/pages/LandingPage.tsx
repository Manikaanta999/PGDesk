import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUpRight,
  BedDouble,
  Building2,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Lock,
  MapPin,
  MessageCircle,
  Play,
  Search,
  ShieldCheck,
  Smartphone,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { DemoRequestForm } from '../components/public/DemoRequestForm';
import { FeatureShowcaseSection } from '../components/public/FeatureShowcaseSection';
import { HeroProductPreview } from '../components/public/HeroProductPreview';
import { PricingCalculatorSection } from '../components/public/PricingCalculatorSection';
import { PublicFooter } from '../components/public/PublicFooter';
import { PublicNavbar } from '../components/public/PublicNavbar';
import { SeoHead } from '../components/seo/SeoHead';
import { ImageWithFallback } from '../components/ui/ImageWithFallback';
import { DEMO_VIDEO_SOURCE_CONFIG, SUPPORT_CONTACT_CONFIG } from '../config/supportContact';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { useToast } from '../context/ToastContext';
import { SEO_LOCATIONS } from '../data/seoLocations';
import {
  buildFaqPageJsonLd,
  buildOrganizationJsonLd,
  buildSoftwareApplicationJsonLd,
} from '../data/seoSchemas';
import { apiFetch } from '../lib/api';
import { formatINR } from '../lib/format';
import { useRevealOnScroll } from '../lib/useRevealOnScroll';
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

type AudienceMode = 'OWNER' | 'RESIDENT';

const AUDIENCE_HERO_COPY: Record<
  AudienceMode,
  {
    subtitle: string;
    bullets: string[];
  }
> = {
  OWNER: {
    subtitle:
      'Manage vacant beds, UPI payment checks, WhatsApp rent alerts, food menus, and PDF receipts from one simple dashboard.',
    bullets: [
      'Spot empty & on-notice beds across every floor in seconds',
      'Check student PhonePe/GPay screenshots & issue PDF receipts',
      'Includes 150 free monthly WhatsApp reminders per hostel',
    ],
  },
  RESIDENT: {
    subtitle:
      'Students and parents get live rent status, downloadable PDF receipts, weekly food menus, and photo repair tracking on mobile.',
    bullets: [
      'Upload UPI rent screenshots in 10 seconds — no warden follow-ups',
      'Download official PDF rent receipts & check due dates anytime',
      'Raise Wi-Fi or room repair tickets & read pinned hostel notices',
    ],
  },
};

const WALKTHROUGH_STEPS = [
  {
    step: 'Step 1 of 3',
    title: 'Set Up Floors, Rooms & Beds',
    description:
      'Add your building, floors, and per-bed rent tariffs, and view Vacant, Occupied, and Notice beds live across every room.',
    previewRows: [
      { left: 'Room 101 · Bed A', right: 'Occupied (Ramesh K.)', tone: 'text-slate-700 dark:text-slate-200' },
      { left: 'Room 101 · Bed B', right: 'Vacant', tone: 'text-emerald-600 dark:text-emerald-400' },
      { left: 'Room 102 · Bed A', right: 'On Notice (31 Dec)', tone: 'text-amber-600 dark:text-amber-400' },
    ],
  },
  {
    step: 'Step 2 of 3',
    title: 'Admit Students With Encrypted KYC',
    description:
      'Save student phone numbers, guardian contacts, join dates, and masked Aadhaar/ID proofs securely in one searchable register.',
    previewRows: [
      { left: 'Kiran Kumar · Room 101', right: 'KYC Encrypted', tone: 'text-emerald-600 dark:text-emerald-400' },
      { left: 'Sai Charan · Room 103', right: '98480 44556', tone: 'text-slate-700 dark:text-slate-200' },
      { left: 'Manoj Reddy · Room 104', right: 'Portal Invite Sent', tone: 'text-emerald-700 dark:text-emerald-300' },
    ],
  },
  {
    step: 'Step 3 of 3',
    title: 'Verify UPI Rent & Send WhatsApp Receipts',
    description:
      'Approve student UPI screenshots in one queue, issue numbered PDF rent receipts, track repairs, and notify dues on WhatsApp.',
    previewRows: [
      { left: 'INV-2026-014 · Kiran', right: 'Paid ₹7,000 (UPI)', tone: 'text-emerald-600 dark:text-emerald-400' },
      { left: 'INV-2026-015 · Suresh', right: 'WhatsApp Sent', tone: 'text-emerald-700 dark:text-emerald-300' },
      { left: 'Room 102 · Fan Repair', right: 'Resolved', tone: 'text-slate-700 dark:text-slate-300' },
    ],
  },
];

const PLAN_INCLUDED = [
  'Visual room & bed map across multiple hostels',
  'Encrypted student Aadhaar/ID storage & Resident Portal',
  'Monthly rent bills, UPI check queue & GST PDF receipts',
  'Mess food menu, staff register & monthly P&L ledger',
  '150 free monthly WhatsApp alerts via PGMantra sender',
  'Owner & Warden role controls + public /pg listing page',
];

const WHATSAPP_PROGRESS_STEPS = [
  { label: 'Queued', sub: '09:00 AM', color: 'text-slate-200', dot: 'bg-slate-400' },
  { label: 'UPI Verified', sub: '09:02 AM', color: 'text-emerald-300', dot: 'bg-[#10B981]' },
  { label: 'Receipt Sent', sub: '09:03 AM', color: 'text-sky-400', dot: 'bg-sky-400' },
] as const;

export function LandingPage() {
  const [listings, setListings] = useState<PublicPropertyCard[]>([]);
  const [audience, setAudience] = useState<AudienceMode>('OWNER');
  const [videoActive, setVideoActive] = useState(false);
  const [walkthroughIndex, setWalkthroughIndex] = useState(0);
  const [waStageIndex, setWaStageIndex] = useState(2);
  const [citySearch, setCitySearch] = useState('');

  const proofReveal = useRevealOnScroll<HTMLElement>();
  const citiesReveal = useRevealOnScroll<HTMLElement>();
  const pricingReveal = useRevealOnScroll<HTMLElement>();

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
    const id = setInterval(() => {
      setWaStageIndex((prev) => (prev + 1) % WHATSAPP_PROGRESS_STEPS.length);
    }, 2200);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const scrollToDemo =
      location.hash === '#demo' ||
      location.hash === '#request-demo' ||
      new URLSearchParams(location.search).get('scrollTo') === 'demo';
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

  const parsedVideo = parseDemoVideoSource(DEMO_VIDEO_SOURCE_CONFIG.videoUrl);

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
        a: 'Eligible new hostels start with a 30-day free trial and guided setup. Afterwards, Launch pricing is ₹50 per hostel plus ₹1 per occupied bed/month (min ₹99/mo), and includes 150 free monthly WhatsApp messages.',
      },
      {
        q: 'Do wardens or owners need computer training to use PGMantra?',
        a: 'No. If your warden uses WhatsApp on a smartphone, they can run PGMantra. Screens use plain labels (Beds, UPI Check, Food Menu, Staff, Receipts) with an optional Telugu headings switch.',
      },
      {
        q: 'How do automated WhatsApp rent reminders and receipts work?',
        a: 'PGMantra sends due-date reminders and paid receipts automatically from PGMantra’s official WhatsApp sender (150 free monthly alerts included per hostel), tracks delivery & read ticks, and honors STOP opt-outs.',
      },
      {
        q: 'Can students upload UPI screenshots and download rent receipts?',
        a: 'Yes. Each resident signs in to /tenant to view their room & food menu, upload UPI screenshots, download approved PDF receipts, raise repair complaints, and read notices.',
      },
      {
        q: 'Are student mobile numbers and Aadhaar/ID copies secure?',
        a: 'Yes. Uploaded ID proofs and payment files are AES-256 encrypted server-side and strictly isolated inside each hostel organization.',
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
      buildOrganizationJsonLd(origin),
      buildSoftwareApplicationJsonLd(origin),
      buildFaqPageJsonLd(faqs),
    ];
  }, [faqs]);

  const activeStep = WALKTHROUGH_STEPS[walkthroughIndex];
  const audienceContent = AUDIENCE_HERO_COPY[audience];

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
        title="PGMantra — Hostel & PG Management Software + Hostel Directory across India"
        description="Manage beds, UPI payment checks, student KYC, food menus, staff, and automated WhatsApp rent alerts in one simple app. Built for Indian Boys & Girls hostels."
        canonicalPath="/"
        alternates={[
          { hrefLang: 'en-IN', href: 'https://pgmantra.in/' },
          { hrefLang: 'te-IN', href: 'https://pgmantra.in/te' },
          { hrefLang: 'x-default', href: 'https://pgmantra.in/' },
        ]}
        jsonLdId="pgmantra-home-jsonld"
        jsonLd={jsonLd}
      />

      <PublicNavbar primaryCtaLabel="Start Free" primaryCtaHref="#request-demo" />

      {/* 1. Balanced 2-Column Hero */}
      <section className="pg-canvas-grid relative overflow-hidden border-b border-slate-200/80 pt-10 pb-14 sm:pt-14 sm:pb-20 dark:border-slate-800">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-12">
            {/* Left Column (~45%) */}
            <div className="lg:col-span-5">
              {/* Audience Switcher Pills */}
              <div
                role="tablist"
                aria-label="Choose your PGMantra perspective"
                className="inline-flex rounded-full border border-emerald-200/90 bg-white p-1 text-xs font-semibold shadow-2xs dark:border-emerald-900/70 dark:bg-slate-900"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={audience === 'OWNER'}
                  onClick={() => setAudience('OWNER')}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 transition-all duration-200 ${
                    audience === 'OWNER'
                      ? 'bg-[#065F46] text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                  }`}
                >
                  <Building2 className="h-3.5 w-3.5" />
                  <span>Hostel Owners</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={audience === 'RESIDENT'}
                  onClick={() => setAudience('RESIDENT')}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 transition-all duration-200 ${
                    audience === 'RESIDENT'
                      ? 'bg-[#065F46] text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                  }`}
                >
                  <Users className="h-3.5 w-3.5" />
                  <span>Students &amp; Parents</span>
                </button>
              </div>

              {/* Tight 2-Line H1 */}
              <h1 className="mt-4 font-display text-3xl font-extrabold tracking-[-0.03em] text-slate-900 text-balance sm:text-[2.5rem] sm:leading-[1.13] dark:text-white">
                {tHeading('heading.hero')}
              </h1>

              {/* Tailored 1-Sentence Value Prop + 3 Crisp Bullets */}
              <div key={audience} className="pg-stage-enter mt-4">
                <p className="text-base leading-relaxed text-slate-600 dark:text-slate-300">
                  {audienceContent.subtitle}
                </p>

                <ul className="mt-4 space-y-2 text-xs font-medium text-slate-700 sm:text-sm dark:text-slate-300">
                  {audienceContent.bullets.map((line) => (
                    <li key={line} className="flex items-start gap-2">
                      <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-[#065F46] dark:bg-emerald-950/70 dark:text-emerald-400">
                        <Check className="h-3 w-3" />
                      </span>
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Primary & Secondary CTAs */}
              <div className="mt-7 flex flex-wrap items-center gap-3">
                {user ? (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        navigate(
                          user.role === 'TENANT'
                            ? '/tenant'
                            : user.role === 'ADMIN'
                              ? '/platform-admin'
                              : '/dashboard'
                        )
                      }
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
                      className="pg-btn-secondary min-h-[48px] px-5 py-3 text-sm"
                    >
                      Logout ({user.name})
                    </button>
                  </>
                ) : audience === 'RESIDENT' ? (
                  <>
                    <Link to="/login" className="pg-btn-primary min-h-[48px] px-6 py-3 text-sm sm:text-base">
                      <span>Open Student Portal</span>
                      <ArrowRight className="h-4 w-4" />
                    </Link>
                    <Link to="/hostels" className="pg-btn-secondary min-h-[48px] px-5 py-3 text-sm">
                      <Search className="h-4 w-4 text-[#10B981]" />
                      <span>Browse Verified Hostels</span>
                    </Link>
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
                      <span>Interactive Tour</span>
                    </button>
                  </>
                )}
              </div>

              {/* Trust Micro-Pills */}
              <div className="mt-6 flex flex-wrap items-center gap-2 text-xs font-semibold">
                <Link
                  to="/pilot"
                  className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50/90 px-3 py-1 text-[#065F46] hover:bg-emerald-100 dark:border-emerald-900/60 dark:bg-emerald-950/60 dark:text-emerald-300"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                  <span>30-Day Free Trial</span>
                </Link>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                  <Lock className="h-3.5 w-3.5 text-[#065F46] dark:text-emerald-400" />
                  <span>Zero Paper Registers</span>
                </span>
                <Link
                  to="/te"
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-slate-700 hover:border-emerald-500/40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                >
                  <span>Telugu Ready · తెలుగు</span>
                </Link>
              </div>
            </div>

            {/* Right Column (~55%): Live Hostel Snapshot */}
            <div className="relative lg:col-span-7">
              <div className="pg-float-slow pointer-events-none absolute -top-3.5 left-4 z-10 hidden items-center gap-2 rounded-full border border-emerald-200/90 bg-white/95 px-3 py-1.5 text-[11px] font-semibold text-[#065F46] shadow-md backdrop-blur-md sm:inline-flex dark:border-emerald-800/70 dark:bg-slate-900/90 dark:text-emerald-300">
                <BedDouble className="h-3.5 w-3.5 text-[#10B981]" />
                <span>Live Bed Map &amp; UPI Check</span>
              </div>
              <div className="pg-float-reverse pointer-events-none absolute -bottom-3.5 right-4 z-10 hidden items-center gap-2 rounded-full border border-slate-200/90 bg-white/95 px-3 py-1.5 text-[11px] font-semibold text-slate-800 shadow-md backdrop-blur-md sm:inline-flex dark:border-slate-700 dark:bg-slate-900/90 dark:text-slate-100">
                <Smartphone className="h-3.5 w-3.5 text-[#065F46] dark:text-emerald-400" />
                <span>Owner + Warden + Resident Portal</span>
              </div>
              <div className="pg-animate-fade-up">
                <HeroProductPreview />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Interactive 6-Workflow Feature Showcase */}
      <FeatureShowcaseSection />

      {/* 3. Dual-Audience Proof Band: Built for Owners vs Built for Residents & Parents */}
      <section
        id="who-it-helps"
        ref={proofReveal.ref}
        className={`border-t border-slate-200/80 bg-[#F8FAFC] py-16 sm:py-20 dark:border-slate-800 dark:bg-slate-950 ${proofReveal.revealClassName}`}
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-2xl text-center">
            <p className="text-xs font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-400">
              One Connected System · Two Tailored Portals
            </p>
            <h2 className="mt-2 font-display text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
              Built for Hostel Owners &amp; Trusted by Residents
            </h2>
            <p className="mt-2 text-sm text-slate-600 sm:text-base dark:text-slate-400">
              Every payment, bed status, and repair request stays synced between your hostel desk and your residents&apos; phones.
            </p>
          </div>

          <div className="mt-10 grid gap-6 lg:grid-cols-2">
            {/* Built for Owners */}
            <div className="pg-card flex flex-col justify-between p-6 sm:p-8">
              <div>
                <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-4 dark:border-slate-800">
                  <div className="flex items-center gap-3">
                    <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-[#065F46] text-white">
                      <Building2 className="h-5 w-5" />
                    </span>
                    <div>
                      <h3 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                        Built for Owners &amp; Wardens
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Control beds, UPI collections, staff &amp; profit
                      </p>
                    </div>
                  </div>
                  <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-[11px] font-bold text-[#065F46] dark:bg-emerald-950/70 dark:text-emerald-300">
                    Owner Desk
                  </span>
                </div>

                <ul className="mt-5 space-y-3 text-sm text-slate-700 dark:text-slate-300">
                  <li className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-[#FAFCFB] px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950">
                    <span className="font-medium">Live Room &amp; Bed Availability</span>
                    <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800 dark:bg-emerald-900/70 dark:text-emerald-300">
                      Vacant
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-[#FAFCFB] px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950">
                    <span className="font-medium">UPI Screenshot Check Queue</span>
                    <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
                      Pending
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-[#FAFCFB] px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950">
                    <span className="font-medium">Automated WhatsApp Overdue Follow-ups</span>
                    <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-[11px] font-bold text-rose-800 dark:bg-rose-950/70 dark:text-rose-300">
                      Overdue
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-[#FAFCFB] px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950">
                    <span className="font-medium">Numbered GST Receipts &amp; Monthly P&amp;L</span>
                    <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800 dark:bg-emerald-900/70 dark:text-emerald-300">
                      Paid
                    </span>
                  </li>
                </ul>
              </div>

              <div className="mt-6 flex items-center justify-between border-t border-slate-100 pt-4 text-xs dark:border-slate-800">
                <span className="text-slate-500 dark:text-slate-400">Role-scoped Branch Warden login included</span>
                <a href="#request-demo" className="font-bold text-[#065F46] hover:underline dark:text-emerald-400">
                  Start 30-Day Free Trial →
                </a>
              </div>
            </div>

            {/* Built for Residents & Parents */}
            <div className="pg-card flex flex-col justify-between p-6 sm:p-8">
              <div>
                <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-4 dark:border-slate-800">
                  <div className="flex items-center gap-3">
                    <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-slate-900 text-white dark:bg-slate-800">
                      <Users className="h-5 w-5 text-[#10B981]" />
                    </span>
                    <div>
                      <h3 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                        Built for Residents &amp; Parents
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Clear rent ledger, receipts &amp; support from any phone
                      </p>
                    </div>
                  </div>
                  <span className="rounded-full bg-slate-200 px-2.5 py-1 text-[11px] font-bold text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                    Resident Portal
                  </span>
                </div>

                <ul className="mt-5 space-y-3 text-sm text-slate-700 dark:text-slate-300">
                  <li className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-[#FAFCFB] px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950">
                    <span className="font-medium">Download Approved Rent PDF Receipts</span>
                    <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800 dark:bg-emerald-900/70 dark:text-emerald-300">
                      Paid
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-[#FAFCFB] px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950">
                    <span className="font-medium">Upload PhonePe / GPay UPI Proof</span>
                    <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
                      Pending
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-[#FAFCFB] px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950">
                    <span className="font-medium">Transparent Due Date &amp; Late Fee Alerts</span>
                    <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-[11px] font-bold text-rose-800 dark:bg-rose-950/70 dark:text-rose-300">
                      Overdue
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-[#FAFCFB] px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950">
                    <span className="font-medium">Weekly Mess Menu, Notices &amp; Repairs</span>
                    <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800 dark:bg-emerald-900/70 dark:text-emerald-300">
                      Verified
                    </span>
                  </li>
                </ul>
              </div>

              <div className="mt-6 flex items-center justify-between border-t border-slate-100 pt-4 text-xs dark:border-slate-800">
                <span className="text-slate-500 dark:text-slate-400">Encrypted Aadhaar KYC &amp; zero cross-student leaks</span>
                <Link to="/login" className="font-bold text-[#065F46] hover:underline dark:text-emerald-400">
                  Open Resident Portal →
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 4. Dark Forest WhatsApp Automation + Animated Status-Tick Progression */}
      <section id="whatsapp" className="scroll-mt-24 border-y border-[#0F3D34] bg-[#062822] py-16 text-white sm:py-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid items-center gap-10 lg:grid-cols-12">
            <div className="lg:col-span-6">
              <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-950/60 px-3.5 py-1 text-xs font-semibold text-emerald-300">
                <MessageCircle className="h-3.5 w-3.5 text-[#10B981]" />
                <span>Central PGMantra WhatsApp · 150 Free / Month</span>
              </div>
              <h2 className="mt-4 font-display text-3xl font-bold tracking-tight text-white text-balance sm:text-4xl">
                Automated Rent Reminders &amp; Instant Paid Receipts
              </h2>
              <p className="mt-3 text-base leading-relaxed text-emerald-100/80">
                Every hostel gets 150 free monthly WhatsApp messages sent from PGMantra&apos;s verified business number — zero Meta API setup required, with live delivery tracking and STOP opt-out protection.
              </p>

              <ul className="mt-6 space-y-3 text-sm text-emerald-50/90">
                <li className="flex items-start gap-3">
                  <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-[#10B981]">
                    <Check className="h-3.5 w-3.5" />
                  </span>
                  <span>
                    <strong className="text-white">3-Day Due &amp; Overdue Alerts:</strong> Polite reminders with direct Resident Portal link.
                  </span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-[#10B981]">
                    <Check className="h-3.5 w-3.5" />
                  </span>
                  <span>
                    <strong className="text-white">Live Status-Tick Progression:</strong> Track <span className="font-mono text-xs text-emerald-300">Queued → UPI Verified → Receipt Sent</span> cleanly.
                  </span>
                </li>
                <li className="flex items-start gap-3">
                  <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-[#10B981]">
                    <Check className="h-3.5 w-3.5" />
                  </span>
                  <span>
                    <strong className="text-white">Resets Monthly (IST):</strong> 150 fresh free messages on the 1st of every month, plus simple Razorpay wallet top-up if you need more.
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
                      <p className="text-xs text-emerald-300/80">PGMantra Verified Sender</p>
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
                      Rent invoice <span className="font-mono font-semibold text-white">INV-26-048</span> of{' '}
                      <span className="font-mono font-semibold tabular-nums text-white">₹6,500</span> for Room 102 is verified. Receipt <span className="font-mono text-white">RCPT-1042</span> is ready in your Resident Portal.
                    </p>
                    <div className="mt-2 flex items-center justify-end gap-1 text-[11px] text-sky-400">
                      <span className="font-mono">09:03 AM</span>
                      <CheckCheck className="h-4 w-4" />
                    </div>
                  </div>

                  <div className="ml-auto max-w-xs rounded-2xl rounded-tr-xs bg-[#005C4B] p-3 text-xs text-emerald-50">
                    Received PDF receipt! Thank you sir.
                  </div>
                </div>

                {/* Animated Status-Tick Progression */}
                <div className="mt-5 grid grid-cols-3 gap-2 border-t border-slate-800 pt-4 text-[11px]">
                  {WHATSAPP_PROGRESS_STEPS.map((tick, idx) => {
                    const active = idx <= waStageIndex;
                    return (
                      <button
                        key={tick.label}
                        type="button"
                        onClick={() => setWaStageIndex(idx)}
                        className={`rounded-xl border px-3 py-2 text-left transition-all duration-200 ${
                          active
                            ? 'border-emerald-500/40 bg-slate-900 text-white'
                            : 'border-slate-800/80 bg-slate-900/40 text-slate-500'
                        }`}
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`h-2 w-2 rounded-full transition-colors ${
                              active ? tick.dot : 'bg-slate-600'
                            }`}
                          />
                          <span className="font-mono">{tick.sub}</span>
                        </div>
                        <p className={`mt-0.5 font-semibold ${active ? tick.color : 'text-slate-500'}`}>
                          {tick.label}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 5. Interactive Walkthrough Section (Launchable via Hero "Interactive Tour") */}
      <section id="demo-video" className="scroll-mt-24 bg-white py-14 sm:py-18 dark:bg-slate-900/40">
        <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
          <div className="text-center">
            <p className="text-xs font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-400">
              Guided 3-Step Setup
            </p>
            <h2 className="mt-2 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl dark:text-white">
              {tHeading('heading.demoSection')}
            </h2>
            <p className="mt-1.5 text-sm text-slate-600 sm:text-base dark:text-slate-400">
              Step through floors, encrypted KYC admissions, and UPI rent receipts interactively — zero video buffering.
            </p>
          </div>

          <div className="mt-8 overflow-hidden rounded-3xl border border-[#0F3D34] bg-[#062822] shadow-xl">
            <div className="relative min-h-[300px] w-full">
              {!videoActive ? (
                <div className="flex min-h-[300px] flex-col items-center justify-center p-6 text-center text-white sm:p-8">
                  <div className="grid w-full max-w-3xl gap-3 sm:grid-cols-3">
                    {WALKTHROUGH_STEPS.map((item, idx) => (
                      <button
                        key={item.step}
                        type="button"
                        onClick={() => {
                          setWalkthroughIndex(idx);
                          setVideoActive(true);
                        }}
                        className="rounded-2xl border border-[#0F3D34] bg-[#0B141A]/80 p-4 text-left transition-transform hover:-translate-y-0.5 hover:border-emerald-500/60"
                      >
                        <p className="font-mono text-[11px] text-emerald-300">STEP 0{idx + 1}</p>
                        <p className="mt-1 font-display text-sm font-bold text-white">{item.title}</p>
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setWalkthroughIndex(0);
                      setVideoActive(true);
                    }}
                    aria-label="Play PGMantra demo walkthrough"
                    className="mt-7 inline-flex min-h-[48px] items-center gap-2.5 rounded-full bg-[#10B981] px-7 py-2.5 text-sm font-bold text-[#062822] shadow-lg transition-transform hover:scale-[1.02] hover:bg-emerald-400"
                  >
                    <Play className="h-4 w-4 fill-current" />
                    <span>Launch Interactive Walkthrough</span>
                  </button>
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
                  title={DEMO_VIDEO_SOURCE_CONFIG.heading}
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                  className="aspect-16/9 w-full border-0"
                />
              ) : (
                <div className="pg-stage-enter flex min-h-[300px] w-full flex-col justify-between p-6 text-white sm:p-8">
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

                  <div className="my-5 grid gap-6 md:grid-cols-12 md:items-center">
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
      </section>

      {/* 6. Local Hubs + Browse Hostels Search */}
      <section
        id="cities"
        ref={citiesReveal.ref}
        className={`scroll-mt-24 border-t border-slate-200/80 bg-[#F8FAFC] py-16 sm:py-20 dark:border-slate-800 dark:bg-slate-950 ${citiesReveal.revealClassName}`}
      >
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
              <span>Browse Hostels</span>
              <ArrowUpRight className="h-4 w-4" />
            </Link>
          </div>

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
                      className="rounded-full border border-slate-200/80 bg-[#FAFCFB] px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-400"
                    >
                      {area.replace(/\s*\([^)]*\)/g, '')}
                    </span>
                  ))}
                </div>
              </Link>
            ))}
          </div>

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

      {/* 7. Pricing Calculator + Compact Bottom Conversion Split Card */}
      <section
        id="pricing"
        ref={pricingReveal.ref}
        className={`scroll-mt-24 border-t border-slate-200/80 bg-white py-16 sm:py-24 dark:border-slate-800 dark:bg-slate-900/40 ${pricingReveal.revealClassName}`}
      >
        <div className="mx-auto max-w-6xl space-y-10 px-4 sm:px-6 lg:px-8">
          <PricingCalculatorSection />

          <div className="grid overflow-hidden rounded-3xl border border-slate-200/90 shadow-[0_16px_42px_-12px_rgba(6,95,70,0.16)] lg:grid-cols-12 dark:border-slate-800">
            <div className="flex flex-col justify-between bg-[#065F46] p-7 text-white sm:p-9 lg:col-span-5">
              <div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-emerald-100">
                  30-Day Free Trial · Guided Setup
                </span>
                <h2 className="mt-4 font-display text-3xl font-bold tracking-tight text-white">
                  {tHeading('heading.freeToUseSection')}
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-emerald-100/90">
                  Start with a <strong className="text-white">30-Day Free Trial</strong>. Digitize your beds, UPI billing, and KYC before paying subscription fees.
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
                  Includes 150 free monthly WhatsApp messages — top up your wallet anytime only if you send more.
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

      {/* FAQ */}
      <section id="faq" className="border-t border-slate-200/80 bg-[#FAFCFB] py-14 dark:border-slate-800 dark:bg-slate-950">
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

      {/* Final CTA */}
      <section className="border-t border-[#0F3D34] bg-[#062822] py-16 text-white">
        <div className="mx-auto max-w-4xl px-4 text-center sm:px-6 lg:px-8">
          <h2 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">
            {tHeading('heading.finalCtaSection')}
          </h2>
          <p className="mt-3 text-base text-emerald-100/85 sm:text-lg">
            Start your 30-day free trial and manage beds, UPI rent, KYC, food menus, and WhatsApp reminders from one place.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
            <a
              href="#request-demo"
              className="inline-flex min-h-[48px] items-center gap-2 rounded-full bg-[#10B981] px-7 py-3 text-sm font-bold text-[#062822] transition-colors hover:bg-emerald-400"
            >
              <span>Start Free Trial</span>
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
