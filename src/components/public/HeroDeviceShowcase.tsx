import { useState } from 'react';
import {
  BarChart3,
  BedDouble,
  Bell,
  Building2,
  CheckCircle2,
  CreditCard,
  Home,
  IndianRupee,
  LayoutDashboard,
  MessageCircle,
  RotateCcw,
  Settings,
  TrendingUp,
  UserPlus,
  Users,
} from 'lucide-react';
import type { HomeRole } from '../../data/landingHomeCopy';
import { PgMantraaLogo } from '../brand/PgMantraaLogo';

type ShowcasePanelTab = 'overview' | 'beds' | 'whatsapp';
type BedStatusFilter = 'ALL' | 'VACANT' | 'NOTICE';

interface SampleBedTile {
  id: string;
  room: string;
  label: string;
  status: 'PAID' | 'VACANT' | 'NOTICE';
}

const SAMPLE_BEDS: readonly SampleBedTile[] = [
  { id: '101A', room: 'Room 101', label: '101-A', status: 'PAID' },
  { id: '101B', room: 'Room 101', label: '101-B', status: 'PAID' },
  { id: '102A', room: 'Room 102', label: '102-A', status: 'PAID' },
  { id: '102B', room: 'Room 102', label: '102-B', status: 'VACANT' },
  { id: '201A', room: 'Room 201', label: '201-A', status: 'PAID' },
  { id: '201B', room: 'Room 201', label: '201-B', status: 'NOTICE' },
  { id: '202A', room: 'Room 202', label: '202-A', status: 'PAID' },
  { id: '202B', room: 'Room 202', label: '202-B', status: 'VACANT' },
];

export interface HeroDeviceShowcaseProps {
  role: HomeRole;
  isReturning?: boolean;
  userName?: string;
}

/**
 * Layered glassmorphic Tablet Dashboard + Floating Phone showcase styled after PGMantra's new visual system.
 */
export function HeroDeviceShowcase({
  role,
  isReturning = false,
  userName,
}: HeroDeviceShowcaseProps) {
  const [tabletTab, setTabletTab] = useState<ShowcasePanelTab>('overview');
  const [bedFilter, setBedFilter] = useState<BedStatusFilter>('ALL');

  const filteredBeds = SAMPLE_BEDS.filter((b) => {
    if (bedFilter === 'VACANT') return b.status === 'VACANT';
    if (bedFilter === 'NOTICE') return b.status === 'NOTICE';
    return true;
  });

  const firstName = userName?.trim().split(/\s+/)[0] || '';
  const greetingHeading =
    role === 'STUDENT'
      ? firstName
        ? `Welcome Back, ${firstName}!`
        : 'Welcome to Your Hostel Portal'
      : isReturning && firstName
        ? `Welcome Back, ${firstName}!`
        : 'Welcome Back!';

  const tabletSubtitle =
    role === 'STUDENT'
      ? 'Track rent dues, receipts, mess menu & complaints anytime.'
      : "Here's what's happening with your hostel today.";

  return (
    <div className="relative mx-auto w-full max-w-[600px] pb-6 sm:pb-10 lg:pb-8">
      {/* Soft atmospheric emerald-cyan aura & architectural backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-10 -right-8 h-64 w-64 rounded-full bg-emerald-400/20 blur-3xl dark:bg-emerald-500/20"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-6 -left-6 h-56 w-56 rounded-full bg-cyan-400/15 blur-3xl dark:bg-cyan-500/15"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-6 right-0 hidden h-44 w-56 overflow-hidden rounded-3xl border border-white/50 opacity-55 shadow-lg sm:block dark:border-white/10 dark:opacity-25"
      >
        <img
          src="/images/hostels/hostel-desk.jpg"
          alt=""
          className="h-full w-full object-cover blur-[1px]"
        />
      </div>

      {/* Main Glass Tablet Frame */}
      <div className="pg-glass relative z-10 overflow-hidden rounded-[26px] border border-white/85 p-1.5 shadow-[0_24px_60px_-15px_rgba(6,95,70,0.22)] sm:mr-14 dark:border-white/15 dark:shadow-[0_28px_70px_-12px_rgba(0,0,0,0.75)]">
        <div className="flex min-h-[340px] overflow-hidden rounded-[20px] bg-white/85 dark:bg-[#081223]/92">
          {/* Dark Navy Tablet Sidebar */}
          <div className="hidden w-36 shrink-0 flex-col justify-between bg-[#081526] p-3 text-white sm:flex">
            <div>
              <div className="mb-4 px-1">
                <img
                  src="/images/brand/emblem-dark.webp"
                  alt="PGMantra"
                  className="h-8 w-8 object-contain"
                />
              </div>
              <nav aria-label="Dashboard preview navigation" className="space-y-1 text-[11px] font-medium">
                {(
                  [
                    { id: 'overview', label: 'Dashboard', icon: LayoutDashboard },
                    { id: 'beds', label: 'Bed Map', icon: BedDouble },
                    { id: 'whatsapp', label: 'WhatsApp', icon: MessageCircle },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  const active = tabletTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setTabletTab(item.id)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                        active
                          ? 'bg-gradient-to-r from-[#10B981] to-[#059669] font-semibold text-white shadow-sm'
                          : 'text-slate-300 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
                <div className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-slate-400">
                  <Building2 className="h-3.5 w-3.5 shrink-0" />
                  <span>Hostels</span>
                </div>
                <div className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-slate-400">
                  <Users className="h-3.5 w-3.5 shrink-0" />
                  <span>Students</span>
                </div>
                <div className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-slate-400">
                  <CreditCard className="h-3.5 w-3.5 shrink-0" />
                  <span>Billing</span>
                </div>
                <div className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-slate-400">
                  <Settings className="h-3.5 w-3.5 shrink-0" />
                  <span>Settings</span>
                </div>
              </nav>
            </div>
            <span className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-center text-[9px] font-semibold uppercase tracking-wider text-emerald-300">
              Sample hostel
            </span>
          </div>

          {/* Tablet Right Content Surface */}
          <div className="flex min-w-0 flex-1 flex-col p-3.5 sm:p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-display text-sm font-extrabold text-slate-900 sm:text-base dark:text-white">
                  {greetingHeading}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {tabletSubtitle}
                </p>
              </div>
              {/* Mobile tab pills inside tablet on xs screens */}
              <div className="flex gap-1 sm:hidden">
                {(['overview', 'beds', 'whatsapp'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTabletTab(t)}
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold capitalize ${
                      tabletTab === t
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            {tabletTab === 'overview' && (
              <div className="pg-stage-enter mt-3 space-y-3">
                {/* 3 KPI Glass Cards */}
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-xl border border-slate-200/80 bg-white/85 p-2.5 shadow-2xs dark:border-white/10 dark:bg-white/[0.04]">
                    <BedDouble className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
                    <p className="mt-1 font-mono text-sm font-extrabold text-slate-900 sm:text-base dark:text-white">
                      124
                    </p>
                    <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                      Total Beds
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200/80 bg-white/85 p-2.5 shadow-2xs dark:border-white/10 dark:bg-white/[0.04]">
                    <Users className="h-3.5 w-3.5 text-[#065F46] dark:text-emerald-400" />
                    <p className="mt-1 font-mono text-sm font-extrabold text-slate-900 sm:text-base dark:text-white">
                      118
                    </p>
                    <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                      Occupied
                    </p>
                  </div>
                  <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/8 p-2.5 shadow-2xs dark:border-emerald-400/25 dark:bg-emerald-500/15">
                    <TrendingUp className="h-3.5 w-3.5 text-[#065F46] dark:text-emerald-400" aria-hidden="true" />
                    <p className="mt-1 font-mono text-sm font-extrabold text-[#065F46] sm:text-base dark:text-emerald-400">
                      ₹48,750
                    </p>
                    <p className="text-[10px] font-medium text-slate-600 dark:text-slate-300">
                      This Month
                    </p>
                  </div>
                </div>

                {/* Occupancy Trend Smooth Curve */}
                <div className="rounded-xl border border-slate-200/80 bg-white/85 p-2.5 dark:border-white/10 dark:bg-white/[0.04]">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-slate-800 dark:text-slate-200">
                      Occupancy Trend
                    </span>
                    <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 font-mono text-[10px] font-bold text-[#065F46] dark:bg-emerald-500/15 dark:text-emerald-400">
                      92%
                    </span>
                  </div>
                  <svg viewBox="0 0 260 54" className="mt-1.5 h-12 w-full" aria-hidden="true">
                    <defs>
                      <linearGradient id="pg-occ-fill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#10B981" stopOpacity="0.32" />
                        <stop offset="100%" stopColor="#059669" stopOpacity="0" />
                      </linearGradient>
                    </defs>
                    <path
                      d="M4 44 C 36 42, 48 20, 82 28 C 110 34, 136 12, 174 22 C 206 30, 232 24, 256 16 L256 52 L4 52 Z"
                      fill="url(#pg-occ-fill)"
                    />
                    <path
                      d="M4 44 C 36 42, 48 20, 82 28 C 110 34, 136 12, 174 22 C 206 30, 232 24, 256 16"
                      fill="none"
                      stroke="#059669"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                    />
                  </svg>
                </div>

                {/* Recent Activity */}
                <div className="rounded-xl border border-slate-200/80 bg-white/85 p-2.5 dark:border-white/10 dark:bg-white/[0.04]">
                  <p className="text-[11px] font-bold text-slate-800 dark:text-slate-200">
                    Recent Activity
                  </p>
                  <div className="mt-1.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="flex items-center gap-1.5 truncate text-slate-700 dark:text-slate-200">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                        <span className="truncate">Rent received from Kiran · Receipt sent</span>
                      </span>
                      <span className="shrink-0 text-[10px] text-slate-400">2m ago</span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="flex items-center gap-1.5 truncate text-slate-700 dark:text-slate-200">
                        <UserPlus className="h-3.5 w-3.5 shrink-0 text-cyan-500" />
                        <span className="truncate">New resident · Room 102 Bed B</span>
                      </span>
                      <span className="shrink-0 text-[10px] text-slate-400">5m ago</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {tabletTab === 'beds' && (
              <div className="pg-stage-enter mt-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex gap-1.5">
                    {(['ALL', 'VACANT', 'NOTICE'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setBedFilter(f)}
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold transition-colors ${
                          bedFilter === f
                            ? 'bg-[#065F46] text-white'
                            : 'border border-slate-200 bg-white text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-300'
                        }`}
                      >
                        {f === 'ALL' ? 'All Beds' : f === 'VACANT' ? 'Vacant (2)' : 'Notice (1)'}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setBedFilter('ALL')}
                    className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#065F46] dark:text-emerald-400"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Reset</span>
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {filteredBeds.map((bed) => (
                    <div
                      key={bed.id}
                      className={`rounded-xl border p-2.5 ${
                        bed.status === 'VACANT'
                          ? 'border-emerald-400/50 bg-emerald-50/80 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-950/45 dark:text-emerald-300'
                          : bed.status === 'NOTICE'
                            ? 'border-amber-400/50 bg-amber-50/80 text-amber-800 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-300'
                            : 'border-slate-200 bg-white/80 text-slate-800 dark:border-white/10 dark:bg-white/[0.05] dark:text-slate-200'
                      }`}
                    >
                      <p className="text-[10px] opacity-75">{bed.room}</p>
                      <p className="font-display text-xs font-bold">{bed.label}</p>
                      <p className="mt-1 text-[10px] font-extrabold uppercase">{bed.status}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {tabletTab === 'whatsapp' && (
              <div className="pg-stage-enter mt-3 space-y-2.5">
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/8 p-3 dark:border-emerald-400/25 dark:bg-emerald-500/15">
                  <div className="flex items-center justify-between text-[11px] font-bold text-[#065F46] dark:text-emerald-400">
                    <span>Automated Rent Receipt · Central WhatsApp</span>
                    <span>150 Free/Mo</span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-700 dark:text-slate-200">
                    Hello from Sri Sai Residency! Rent of ₹6,500 for Room 102 is confirmed. PDF receipt attached and live ledger updated.
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200/80 bg-white/85 p-3 dark:border-white/10 dark:bg-white/[0.04]">
                  <p className="text-[11px] font-bold text-slate-800 dark:text-slate-200">
                    Upcoming Due Alerts Ready
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Send one-click polite reminders with hostel UPI info before the 5th of every month.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Floating Glass Smartphone Card (Right Overlay) */}
      <div className="pg-float-slow relative z-20 mx-auto -mt-6 w-[210px] rounded-[28px] border-2 border-slate-800/85 bg-[#091526] p-1.5 shadow-[0_24px_50px_rgba(6,24,44,0.45)] sm:absolute sm:right-0 sm:bottom-0 sm:mt-0 sm:w-[196px]">
        <div className="overflow-hidden rounded-[22px] bg-gradient-to-b from-white to-[#ECF7F2] p-3 text-slate-900 dark:from-[#0C182D] dark:to-[#07111E] dark:text-white">
          <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-slate-300 dark:bg-slate-700" />
          <div className="flex flex-col items-center text-center">
            <PgMantraaLogo shape="circle" size="md" />
            <p className="mt-1.5 font-display text-xs font-extrabold">
              {role === 'STUDENT' ? 'Hello, Student!' : 'Hello, Owner!'}
            </p>
            <p className="text-[10px] text-slate-500 dark:text-slate-400">
              {role === 'STUDENT' ? 'Pocket Resident App' : 'Manage your PG easily'}
            </p>
          </div>

          <div className="mt-2.5 grid grid-cols-2 gap-1.5 text-center text-[10px] font-bold">
            {role === 'STUDENT' ? (
              <>
                <div className="rounded-xl border border-emerald-500/20 bg-white/80 p-2 dark:bg-white/[0.06]">
                  <IndianRupee className="mx-auto h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span className="mt-1 block">Pay Rent</span>
                </div>
                <div className="rounded-xl border border-emerald-500/20 bg-white/80 p-2 dark:bg-white/[0.06]">
                  <CreditCard className="mx-auto h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span className="mt-1 block">Receipts</span>
                </div>
                <div className="rounded-xl border border-emerald-500/20 bg-white/80 p-2 dark:bg-white/[0.06]">
                  <BarChart3 className="mx-auto h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span className="mt-1 block">Mess Menu</span>
                </div>
                <div className="rounded-xl border border-emerald-500/20 bg-white/80 p-2 dark:bg-white/[0.06]">
                  <Bell className="mx-auto h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span className="mt-1 block">Alerts</span>
                </div>
              </>
            ) : (
              <>
                <div className="rounded-xl border border-emerald-500/20 bg-white/80 p-2 dark:bg-white/[0.06]">
                  <Users className="mx-auto h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span className="mt-1 block">Students</span>
                </div>
                <div className="rounded-xl border border-emerald-500/20 bg-white/80 p-2 dark:bg-white/[0.06]">
                  <CreditCard className="mx-auto h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span className="mt-1 block">Billing</span>
                </div>
                <div className="rounded-xl border border-emerald-500/20 bg-white/80 p-2 dark:bg-white/[0.06]">
                  <BedDouble className="mx-auto h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span className="mt-1 block">Bed Map</span>
                </div>
                <div className="rounded-xl border border-emerald-500/20 bg-white/80 p-2 dark:bg-white/[0.06]">
                  <MessageCircle className="mx-auto h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span className="mt-1 block">WhatsApp</span>
                </div>
              </>
            )}
          </div>

          <div className="mt-2.5 flex items-center justify-around border-t border-slate-200/80 pt-1.5 text-[9px] font-semibold text-slate-500 dark:border-white/10 dark:text-slate-400">
            <span className="flex flex-col items-center text-emerald-600 dark:text-emerald-400">
              <Home className="h-3 w-3" />
              Home
            </span>
            <span className="flex flex-col items-center">
              <BarChart3 className="h-3 w-3" />
              Reports
            </span>
            <span className="flex flex-col items-center">
              <Settings className="h-3 w-3" />
              Settings
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
