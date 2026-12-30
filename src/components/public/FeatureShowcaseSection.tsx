import { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  BedDouble,
  Check,
  CheckCheck,
  ClipboardList,
  IndianRupee,
  Lock,
  MessageCircle,
  Receipt,
  ShieldCheck,
  Smartphone,
  Users,
  Utensils,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useLanguage } from '../../context/LanguageContext';
import { useRevealOnScroll } from '../../lib/useRevealOnScroll';
import { ImageWithFallback } from '../ui/ImageWithFallback';

export type ShowcaseTabId =
  | 'bed-map'
  | 'upi-queue'
  | 'whatsapp'
  | 'food-staff'
  | 'kyc-receipts'
  | 'resident-portal';

interface ShowcaseMeta {
  id: ShowcaseTabId;
  shortLabel: string;
  label: string;
  icon: typeof BedDouble;
  photoSrc: string;
  photoAlt: string;
  photoCaption: string;
  ownerOutcome: string;
  residentBenefit: string;
}

const SHOWCASE_TABS: ShowcaseMeta[] = [
  {
    id: 'bed-map',
    shortLabel: 'Bed Map',
    label: 'Floor & Bed Map',
    icon: BedDouble,
    photoSrc: '/images/hostels/pg-twin-room.jpg',
    photoAlt: 'Clean two-sharing student hostel room with desks and wardrobes',
    photoCaption: 'Twin-sharing floor room synced live with Bed 101-A & 101-B',
    ownerOutcome: 'Spot vacant and on-notice beds across every floor in 3 seconds — zero paper register flipping.',
    residentBenefit: 'Verified room allocation and accurate bed tariffs before you move in.',
  },
  {
    id: 'upi-queue',
    shortLabel: 'UPI Check',
    label: 'UPI Screenshot Queue',
    icon: IndianRupee,
    photoSrc: '/images/hostels/hostel-desk.jpg',
    photoAlt: 'Hostel manager desk verifying monthly rent payments on laptop and mobile',
    photoCaption: 'Desk check: match UTR numbers before issuing numbered receipts',
    ownerOutcome: 'Match PhonePe/GPay screenshots with UTR numbers in one queue and trigger WhatsApp receipts automatically.',
    residentBenefit: 'Upload any UPI screenshot from your phone and get instant verified confirmation.',
  },
  {
    id: 'whatsapp',
    shortLabel: 'WhatsApp Alerts',
    label: 'WhatsApp Rent Alerts',
    icon: MessageCircle,
    photoSrc: '/images/showcase/whatsapp-alerts.webp',
    photoAlt: 'PGMantra WhatsApp rent reminder screen showing monthly free messages and template options',
    photoCaption: 'Automated due-date & paid receipt messages from PGMantra WhatsApp',
    ownerOutcome: 'Includes 150 free monthly alerts with delivery & read ticks — no awkward 5th-of-month reminder calls.',
    residentBenefit: 'Polite due-date reminders and direct portal links with automatic STOP opt-out respect.',
  },
  {
    id: 'food-staff',
    shortLabel: 'Food & Staff',
    label: 'Mess/Food & Staff Register',
    icon: Utensils,
    photoSrc: '/images/hostels/pg-common-dining.jpg',
    photoAlt: 'Bright hostel dining area where students share daily mess meals',
    photoCaption: 'Common dining & kitchen register tracked beside rent collections',
    ownerOutcome: 'Log kitchen groceries, staff salaries, and daily expenses alongside rent collected for real net profit.',
    residentBenefit: 'Clear daily meal timings & weekly hostel menu visible right inside the portal.',
  },
  {
    id: 'kyc-receipts',
    shortLabel: 'KYC & Receipts',
    label: 'KYC & Receipts',
    icon: ShieldCheck,
    photoSrc: '/images/hostels/pg-single-room.jpg',
    photoAlt: 'Private student room with verified KYC and rent receipt history',
    photoCaption: 'Private AES-256 resident ID vault paired with GST-ready PDF receipts',
    ownerOutcome: 'AES-256 encrypted Aadhaar/ID vault plus sequential GST-ready PDF receipts ready for tax & police verification.',
    residentBenefit: 'Personal ID copies stay private and every paid month has a downloadable PDF receipt.',
  },
  {
    id: 'resident-portal',
    shortLabel: 'Resident Portal',
    label: 'Resident Portal',
    icon: Smartphone,
    photoSrc: '/images/showcase/student-portal.webp',
    photoAlt: 'Resident mobile portal showing room details, rent due, food menu, and repair requests',
    photoCaption: 'Students check rent, receipts, food timings & repair tickets on mobile',
    ownerOutcome: 'Cut repetitive warden phone calls by letting residents view bills, receipts, and repairs themselves.',
    residentBenefit: 'One mobile web app for rent ledger, PDF receipts, hostel notices, and photo repair tickets.',
  },
];

const BED_STAGE_ROOMS = [
  { bed: '101-A', floor: 'Floor 1', tenant: 'Kiran Kumar', status: 'OCCUPIED' as const, badge: 'Paid' },
  { bed: '101-B', floor: 'Floor 1', tenant: 'Empty Bed', status: 'VACANT' as const, badge: 'Vacant' },
  { bed: '102-A', floor: 'Floor 1', tenant: 'Suresh K.', status: 'OCCUPIED' as const, badge: 'Pending' },
  { bed: '102-B', floor: 'Floor 1', tenant: 'Ramesh Babu', status: 'NOTICE' as const, badge: 'Notice' },
  { bed: '201-A', floor: 'Floor 2', tenant: 'Manoj Reddy', status: 'OCCUPIED' as const, badge: 'Overdue' },
  { bed: '201-B', floor: 'Floor 2', tenant: 'Empty Bed', status: 'VACANT' as const, badge: 'Vacant' },
];

export function FeatureShowcaseSection() {
  const { tHeading } = useLanguage();
  const [activeTab, setActiveTab] = useState<ShowcaseTabId>('bed-map');
  const [bedFilter, setBedFilter] = useState<'ALL' | 'VACANT' | 'NOTICE'>('ALL');
  const [upiApproved, setUpiApproved] = useState(false);
  const [upiTick, setUpiTick] = useState<0 | 1 | 2>(0);
  const [waKind, setWaKind] = useState<'BEFORE_DUE' | 'OVERDUE'>('BEFORE_DUE');
  const [mealDay, setMealDay] = useState<'MON' | 'WED' | 'SUN'>('MON');
  const { ref, revealClassName } = useRevealOnScroll<HTMLElement>();

  const activeIndex = SHOWCASE_TABS.findIndex((t) => t.id === activeTab);
  const activeMeta = SHOWCASE_TABS[activeIndex] ?? SHOWCASE_TABS[0];

  useEffect(() => {
    if (!upiApproved) {
      setUpiTick(0);
      return;
    }
    setUpiTick(1);
    const id = setTimeout(() => setUpiTick(2), 280);
    return () => clearTimeout(id);
  }, [upiApproved]);

  return (
    <section
      id="features"
      ref={ref}
      className={`scroll-mt-24 bg-white py-16 sm:py-24 dark:bg-slate-900/40 ${revealClassName}`}
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
          <div className="max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-400">
              Plain Labels · Built for Daily Hostel Operations
            </p>
            <h2 className="mt-2 font-display text-3xl font-bold tracking-tight text-slate-900 text-balance sm:text-4xl dark:text-white">
              {tHeading('heading.featuresSection')}
            </h2>
            <p className="mt-2 text-base text-slate-600 dark:text-slate-400">
              Pick any workflow below to inspect how Beds, UPI Check, WhatsApp Alerts, Food Menu, Staff, and Receipts work together.
            </p>
          </div>
          <Link
            to="/hostels"
            className="inline-flex min-h-[42px] shrink-0 items-center gap-1.5 rounded-full border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-emerald-500/40 hover:text-[#065F46] dark:border-white/10 dark:text-slate-200 dark:hover:text-emerald-400"
          >
            <span>Browse Live Hostels</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        {/* Interactive Segmented Tab Bar with Shared-Element Active Indicator */}
        <div className="mt-8">
          <div
            role="tablist"
            aria-label="PGMantra feature workflows"
            className="relative grid grid-cols-2 gap-1.5 rounded-2xl border border-slate-200/90 bg-slate-50 p-1.5 sm:grid-cols-3 lg:flex lg:items-center lg:gap-1 dark:border-white/10 dark:bg-[#050A14]"
          >
            {SHOWCASE_TABS.map((tab) => {
              const Icon = tab.icon;
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  aria-label={tab.label}
                  onClick={() => setActiveTab(tab.id)}
                  className={`relative z-10 flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-semibold whitespace-nowrap transition-all duration-200 ${
                    isSelected
                      ? 'bg-[#065F46] text-white shadow-sm'
                      : 'text-slate-600 hover:bg-white hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/5 dark:hover:text-white'
                  }`}
                >
                  <Icon className={`h-4 w-4 shrink-0 ${isSelected ? 'text-emerald-400' : 'text-[#065F46] dark:text-emerald-400'}`} />
                  <span>{tab.shortLabel}</span>
                  {tab.shortLabel !== tab.label && <span className="sr-only"> ({tab.label})</span>}
                </button>
              );
            })}
          </div>
        </div>

        {/* Animated Interactive Stage */}
        <div className="mt-5 overflow-hidden rounded-3xl border border-slate-200/90 bg-slate-50 shadow-[0_12px_36px_-12px_rgba(8,123,250,0.12)] dark:border-white/10 dark:bg-[#0B1220]">
          <div key={activeTab} className="pg-stage-enter p-5 sm:p-8">
            {activeTab === 'bed-map' && (
              <div className="grid gap-6 lg:grid-cols-12 lg:items-center">
                <div className="lg:col-span-5">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-[#065F46] dark:bg-emerald-500/15 dark:text-emerald-400">
                    <BedDouble className="h-3.5 w-3.5" />
                    <span>Beds · Rooms · Floors</span>
                  </span>
                  <h3 className="mt-3 font-display text-2xl font-bold text-slate-900 dark:text-white">
                    {tHeading('heading.featureRooms')}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                    Filter empty, occupied, or notice-period beds across floors in seconds. Never promise an already-booked bed again.
                  </p>
                  <div className="mt-5 inline-flex rounded-full border border-slate-200 bg-white p-1 text-xs font-semibold dark:border-white/10 dark:bg-[#050A14]">
                    {(['ALL', 'VACANT', 'NOTICE'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setBedFilter(f)}
                        className={`rounded-full px-3.5 py-1.5 transition-colors ${
                          bedFilter === f
                            ? 'bg-[#065F46] text-white'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                        }`}
                      >
                        {f === 'ALL' ? 'All Beds (6)' : f === 'VACANT' ? 'Vacant (2)' : 'Notice (1)'}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:col-span-7">
                  {BED_STAGE_ROOMS.filter((cell) =>
                    bedFilter === 'ALL' ? true : cell.status === bedFilter
                  ).map((cell) => (
                    <div
                      key={cell.bed}
                      className={`rounded-2xl border p-4 transition-transform duration-150 hover:-translate-y-0.5 ${
                        cell.status === 'VACANT'
                          ? 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/70 dark:bg-emerald-950/40'
                          : cell.status === 'NOTICE'
                            ? 'border-amber-200 bg-amber-50/70 dark:border-amber-900/70 dark:bg-amber-950/30'
                            : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-sm font-bold text-slate-900 tabular-nums dark:text-white">
                          {cell.bed}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            cell.badge === 'Vacant' || cell.badge === 'Paid'
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/70 dark:text-emerald-300'
                              : cell.badge === 'Overdue'
                                ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-300'
                                : 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                          }`}
                        >
                          {cell.badge}
                        </span>
                      </div>
                      <p className="mt-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
                        {cell.tenant}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">{cell.floor}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {activeTab === 'upi-queue' && (
              <div className="grid gap-6 lg:grid-cols-12 lg:items-center">
                <div className="lg:col-span-5">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-[#065F46] dark:bg-emerald-950/70 dark:text-emerald-300">
                    <IndianRupee className="h-3.5 w-3.5" />
                    <span>UPI Check · PDF Receipt</span>
                  </span>
                  <h3 className="mt-3 font-display text-2xl font-bold text-slate-900 dark:text-white">
                    {tHeading('heading.featureRent')}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                    Stop scrolling through WhatsApp chats to match PhonePe screenshots. Review UTR numbers cleanly and approve in 1 click.
                  </p>
                  <div className="mt-5 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setUpiApproved((prev) => !prev)}
                      className="pg-btn-primary min-h-[42px] px-4 py-2 text-xs sm:text-sm"
                    >
                      <Check className="h-4 w-4" />
                      <span>{upiApproved ? 'Reset Demo Queue' : 'Simulate 1-Click Approve'}</span>
                    </button>
                  </div>
                </div>
                <div className="space-y-3 lg:col-span-7">
                  <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 dark:border-slate-800">
                      <div>
                        <p className="font-mono text-xs font-semibold text-slate-500">UTR #482910742 · PhonePe</p>
                        <p className="mt-0.5 font-display text-base font-bold text-slate-900 dark:text-white">
                          Suresh Kumar · Room 102
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-mono text-xl font-extrabold text-slate-900 tabular-nums dark:text-white">
                          ₹6,500
                        </p>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                            upiApproved
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/70 dark:text-emerald-300'
                              : 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                          }`}
                        >
                          {upiApproved ? 'Paid' : 'Pending'}
                        </span>
                      </div>
                    </div>
                    <div className="mt-4 grid grid-cols-3 gap-2">
                      {(['Queued', 'UPI Verified', 'Receipt Sent'] as const).map((step, i) => (
                        <div
                          key={step}
                          className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition-all duration-200 ${
                            upiTick >= i
                              ? 'border-emerald-200 bg-emerald-50 text-[#065F46] dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                              : 'border-slate-200 bg-[#FAFCFB] text-slate-400 dark:border-slate-800 dark:bg-slate-950'
                          }`}
                        >
                          <Check className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate">{step}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'whatsapp' && (
              <div className="grid gap-6 lg:grid-cols-12 lg:items-center">
                <div className="lg:col-span-5">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-[#065F46] dark:bg-emerald-950/70 dark:text-emerald-300">
                    <MessageCircle className="h-3.5 w-3.5" />
                    <span>WhatsApp Alerts · 150 Free / Month</span>
                  </span>
                  <h3 className="mt-3 font-display text-2xl font-bold text-slate-900 dark:text-white">
                    Automated Due Reminders &amp; Paid Receipts
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                    Every hostel gets 150 free WhatsApp messages every month via PGMantra&apos;s central official sender — zero Meta Business API setup needed.
                  </p>
                  <div className="mt-5 inline-flex rounded-full border border-slate-200 bg-white p-1 text-xs font-semibold dark:border-white/10 dark:bg-[#050A14]">
                    <button
                      type="button"
                      onClick={() => setWaKind('BEFORE_DUE')}
                      className={`rounded-full px-3.5 py-1.5 transition-colors ${
                        waKind === 'BEFORE_DUE' ? 'bg-[#065F46] text-white' : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      3 Days Before Due
                    </button>
                    <button
                      type="button"
                      onClick={() => setWaKind('OVERDUE')}
                      className={`rounded-full px-3.5 py-1.5 transition-colors ${
                        waKind === 'OVERDUE' ? 'bg-rose-700 text-white' : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      Overdue Alert
                    </button>
                  </div>
                </div>
                <div className="lg:col-span-7">
                  <div className="rounded-2xl border border-emerald-500/30 bg-slate-950 p-5 text-white shadow-lg">
                    <div className="flex items-center justify-between text-xs text-emerald-400">
                      <span>PGMantra Central WhatsApp</span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2.5 py-0.5 font-semibold text-emerald-300">
                        <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Read Receipt Tracked</span>
                      </span>
                    </div>
                    <div className="mt-3 rounded-xl border border-white/10 bg-[#0B1220] p-4 text-sm leading-relaxed text-slate-100">
                      <p className="text-xs font-semibold text-emerald-400">Sri Sai Residency · Guntur</p>
                      <p className="mt-1.5">
                        {waKind === 'BEFORE_DUE'
                          ? 'Invoice INV-2026-1201: ₹6,500 due on 05 Dec (upcoming). Open Resident Portal to pay & upload UPI screenshot.'
                          : 'Invoice INV-2026-1201: ₹6,500 is overdue. Kindly clear your pending hostel balance today via Resident Portal.'}
                      </p>
                      <div className="mt-2 flex items-center justify-end gap-1 text-[11px] text-emerald-400">
                        <span>09:05 AM</span>
                        <CheckCheck className="h-4 w-4" />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'food-staff' && (
              <div className="grid gap-6 lg:grid-cols-12 lg:items-center">
                <div className="lg:col-span-5">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-[#065F46] dark:bg-emerald-950/70 dark:text-emerald-300">
                    <Utensils className="h-3.5 w-3.5" />
                    <span>Food Menu · Staff · Expenses</span>
                  </span>
                  <h3 className="mt-3 font-display text-2xl font-bold text-slate-900 dark:text-white">
                    Mess Menu, Staff Register &amp; Hostel P&amp;L
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                    Publish daily hostel meal updates, assign wardens per branch, and track groceries, EB bills, and staff salaries against rent collected.
                  </p>
                  <div className="mt-5 inline-flex rounded-full border border-slate-200 bg-white p-1 text-xs font-semibold dark:border-slate-800 dark:bg-slate-900">
                    {(['MON', 'WED', 'SUN'] as const).map((day) => (
                      <button
                        key={day}
                        type="button"
                        onClick={() => setMealDay(day)}
                        className={`rounded-full px-3.5 py-1.5 transition-colors ${
                          mealDay === day ? 'bg-[#065F46] text-white' : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {day === 'MON' ? 'Monday' : day === 'WED' ? 'Wednesday' : 'Sunday Special'}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:col-span-7">
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <p className="text-xs font-bold uppercase tracking-wide text-[#065F46] dark:text-emerald-400">
                      Mess Menu · {mealDay === 'MON' ? 'Monday' : mealDay === 'WED' ? 'Wednesday' : 'Sunday'}
                    </p>
                    <ul className="mt-3 space-y-2 text-xs text-slate-700 dark:text-slate-300">
                      <li>
                        <strong>Breakfast:</strong>{' '}
                        {mealDay === 'MON' ? 'Idli, Sambar & Peanut Chutney' : mealDay === 'WED' ? 'Pesarattu & Upma' : 'Masala Dosa & Vada'}
                      </li>
                      <li>
                        <strong>Lunch:</strong>{' '}
                        {mealDay === 'MON' ? 'Rice, Dal Tadka, Fry & Curd' : mealDay === 'WED' ? 'Sambar Rice, Egg Curry & Veg' : 'Chicken / Paneer Biryani'}
                      </li>
                      <li>
                        <strong>Dinner:</strong>{' '}
                        {mealDay === 'MON' ? 'Chapati, Veg Kurma & Rice' : mealDay === 'WED' ? 'Phulka, Tomato Dal & Rasam' : 'Bagara Rice & Dalcha'}
                      </li>
                    </ul>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <p className="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      Monthly Staff &amp; Expense Summary
                    </p>
                    <div className="mt-3 space-y-2 text-xs">
                      <div className="flex justify-between">
                        <span className="text-slate-600 dark:text-slate-400">Warden &amp; Cook Salaries</span>
                        <span className="font-mono font-bold text-slate-900 dark:text-white">₹28,000</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-600 dark:text-slate-400">Groceries &amp; Vegetables</span>
                        <span className="font-mono font-bold text-slate-900 dark:text-white">₹34,200</span>
                      </div>
                      <div className="flex justify-between border-t border-slate-100 pt-2 dark:border-slate-800">
                        <span className="font-semibold text-[#065F46] dark:text-emerald-400">Net In Hand</span>
                        <span className="font-mono font-extrabold text-[#10B981]">+₹1,14,300</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'kyc-receipts' && (
              <div className="grid gap-6 lg:grid-cols-12 lg:items-center">
                <div className="lg:col-span-5">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-[#065F46] dark:bg-emerald-950/70 dark:text-emerald-300">
                    <Lock className="h-3.5 w-3.5" />
                    <span>Encrypted KYC · GST PDF Receipts</span>
                  </span>
                  <h3 className="mt-3 font-display text-2xl font-bold text-slate-900 dark:text-white">
                    {tHeading('heading.featureStudents')}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                    Aadhaar &amp; college ID uploads are server-encrypted with AES-256-GCM. Only authorized owners/wardens view masked records, while every paid bill gets a sequential PDF receipt.
                  </p>
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:col-span-7">
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
                      <span className="font-mono text-xs font-semibold text-slate-700 dark:text-slate-300">XXXX-XXXX-4812</span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                        <Lock className="h-3 w-3" /> AES-256
                      </span>
                    </div>
                    <p className="mt-3 text-xs font-semibold text-slate-900 dark:text-white">Kiran Kumar · B.Tech ECE</p>
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">Parent Phone: +91 98480 XXXXX</p>
                  </div>
                  <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 dark:border-emerald-900/60 dark:bg-emerald-950/30">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">FY-26-27/041</span>
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800 dark:bg-emerald-900/70 dark:text-emerald-300">
                        Paid · PDF
                      </span>
                    </div>
                    <p className="mt-2 font-mono text-2xl font-extrabold text-slate-900 tabular-nums dark:text-white">₹7,000</p>
                    <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">Sequential tax-ready hostel receipt</p>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'resident-portal' && (
              <div className="grid gap-6 lg:grid-cols-12 lg:items-center">
                <div className="lg:col-span-5">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-[#065F46] dark:bg-emerald-950/70 dark:text-emerald-300">
                    <Users className="h-3.5 w-3.5" />
                    <span>Student &amp; Parent Portal (/tenant)</span>
                  </span>
                  <h3 className="mt-3 font-display text-2xl font-bold text-slate-900 dark:text-white">
                    {tHeading('heading.featureComplaints')}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                    Residents log in from their phone to check rent invoices, upload UPI proofs, download PDF receipts, view notices, and track repair complaints.
                  </p>
                </div>
                <div className="grid gap-3 sm:grid-cols-3 lg:col-span-7">
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <Receipt className="h-5 w-5 text-[#065F46] dark:text-emerald-400" />
                    <p className="mt-2 text-xs font-bold text-slate-900 dark:text-white">Rent &amp; PDF Receipts</p>
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">Download paid history anytime</p>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <ClipboardList className="h-5 w-5 text-[#065F46] dark:text-emerald-400" />
                    <p className="mt-2 text-xs font-bold text-slate-900 dark:text-white">Photo Repair Tickets</p>
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">Wi-Fi, Fan &amp; Plumbing status</p>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <ShieldCheck className="h-5 w-5 text-[#065F46] dark:text-emerald-400" />
                    <p className="mt-2 text-xs font-bold text-slate-900 dark:text-white">100% Private Profile</p>
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">Only your room &amp; invoices</p>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Compact Real-Photo Strip + Outcome Footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/70 bg-white/60 px-5 py-3 sm:px-8 dark:border-slate-800 dark:bg-slate-900/50">
            <div className="flex items-center gap-3 min-w-0">
              <div className="h-11 w-16 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100 dark:border-slate-700 dark:bg-slate-800">
                <ImageWithFallback
                  src={activeMeta.photoSrc}
                  alt={activeMeta.photoAlt}
                  className="h-full w-full object-cover"
                  fallbackTitle={activeMeta.shortLabel}
                />
              </div>
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-400">
                  Real Hostel Context
                </p>
                <p className="truncate text-xs font-medium text-slate-700 dark:text-slate-200">
                  {activeMeta.photoCaption}
                </p>
              </div>
            </div>
            <Link
              to="/hostels"
              className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-[#065F46] hover:underline dark:text-emerald-400"
            >
              <span>Browse Live Hostels</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          {/* Outcome + Resident Benefit Footer Strip */}
          <div className="grid gap-3 border-t border-slate-200/80 bg-white/80 px-5 py-4 text-xs sm:grid-cols-2 sm:px-8 dark:border-slate-800 dark:bg-slate-900/70">
            <div className="flex items-start gap-2">
              <span className="mt-0.5 inline-flex shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase text-[#065F46] dark:bg-emerald-950 dark:text-emerald-300">
                For Owners
              </span>
              <p className="text-slate-700 dark:text-slate-300">{activeMeta.ownerOutcome}</p>
            </div>
            <div className="flex items-start gap-2">
              <span className="mt-0.5 inline-flex shrink-0 rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                For Residents
              </span>
              <p className="text-slate-700 dark:text-slate-300">{activeMeta.residentBenefit}</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
