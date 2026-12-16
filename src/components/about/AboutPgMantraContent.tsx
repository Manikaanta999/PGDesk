import React from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  BookOpen,
  Building2,
  CheckCircle2,
  CreditCard,
  LayoutDashboard,
  MessageSquare,
  Receipt,
  ShieldCheck,
  Users,
} from 'lucide-react';

export type AboutPgMantraVariant = 'public' | 'owner' | 'tenant' | 'admin';

interface AboutFeatureCard {
  id: string;
  title: string;
  subtitle: string;
  icon: typeof Building2;
  bullets: readonly string[];
}

const ABOUT_FEATURE_CARDS: readonly AboutFeatureCard[] = [
  {
    id: 'hostel-property',
    title: 'Hostel & Property Management',
    subtitle: 'Buildings, floors, rooms & live bed status',
    icon: Building2,
    bullets: [
      'Manage multiple hostels and properties.',
      'Organize floors, rooms and beds.',
      'Track occupancy and availability.',
      'Manage property information.',
    ],
  },
  {
    id: 'tenant-management',
    title: 'Tenant Management',
    subtitle: 'Admissions, stays & resident documentation',
    icon: Users,
    bullets: [
      'Add and onboard tenants.',
      'Assign beds and monthly rent.',
      'Track move-in, stay details and move-out / vacated history.',
      'Store and manage tenant records and documents.',
    ],
  },
  {
    id: 'rent-payments',
    title: 'Rent & Payment Management',
    subtitle: 'Monthly bills, balances & verified receipts',
    icon: CreditCard,
    bullets: [
      'Generate monthly rent bills.',
      'Record full or partial rent payments.',
      'Track pending balances and overdue dues.',
      'Maintain clear payment receipts and payment history.',
    ],
  },
  {
    id: 'digital-logbook',
    title: 'Digital Logbook',
    subtitle: 'Clean separation of past stays & active occupancy',
    icon: BookOpen,
    bullets: [
      'Keep past stay and historical hostel records organized separately from current active occupancy.',
      'Maintain searchable historical reference without distorting active occupancy or live financials.',
    ],
  },
  {
    id: 'expense-management',
    title: 'Expense Management',
    subtitle: 'Hostel bills, maintenance & net P&L clarity',
    icon: Receipt,
    bullets: [
      'Record hostel and operational expenses.',
      'Categorize and track property expenses.',
      'Review financial summaries cleanly.',
    ],
  },
  {
    id: 'whatsapp-notifications',
    title: 'WhatsApp Notifications',
    subtitle: 'Automated reminders, receipts & delivery tracking',
    icon: MessageSquare,
    bullets: [
      'Send rent reminders and payment receipts via WhatsApp.',
      'Track message delivery status.',
      'Use connected hostel WhatsApp Business accounts or platform messaging where configured.',
    ],
  },
  {
    id: 'owner-dashboard',
    title: 'Owner Dashboard',
    subtitle: 'Real-time operational overview across hostels',
    icon: LayoutDashboard,
    bullets: [
      'Overview of properties, rooms, occupied/vacant beds, rent collection and pending dues.',
      'Operational visibility across hostels.',
    ],
  },
  {
    id: 'tenant-portal',
    title: 'Tenant Portal',
    subtitle: 'Self-service resident access for bills & complaints',
    icon: ShieldCheck,
    bullets: [
      'Allow tenants to inspect their room/bed assignment, monthly bills, payment history, receipts, complaints and hostel details.',
    ],
  },
];

interface AboutPgMantraContentProps {
  variant?: AboutPgMantraVariant;
  onTenantNavigate?: (tab: 'dashboard' | 'payments' | 'room') => void;
}

export function AboutPgMantraContent({
  variant = 'public',
  onTenantNavigate,
}: AboutPgMantraContentProps) {
  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-emerald-200/80 bg-gradient-to-br from-emerald-50/90 via-white to-white p-6 sm:p-8 dark:border-emerald-900/60 dark:from-emerald-950/30 dark:via-[#0E1A24] dark:to-[#0E1A24]">
        <div className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-white/90 px-3 py-1 text-xs font-semibold text-[#065F46] dark:border-emerald-800/80 dark:bg-slate-900/80 dark:text-emerald-300">
          <Building2 className="h-3.5 w-3.5" />
          <span>About PGMantra</span>
        </div>

        <h1 className="mt-4 max-w-3xl font-display text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl dark:text-white">
          Hostel &amp; PG Management Software — Everything you need to manage your PG or hostel, in one place.
        </h1>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-slate-600 sm:text-base dark:text-slate-300">
          PGMantra helps hostel and PG owners manage tenants, rooms, rent payments, expenses and daily operations from one simple platform.
        </p>

        {variant === 'public' && (
          <div className="mt-6 flex flex-wrap gap-3">
            <Link
              to="/#request-demo"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#065F46] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#064E3B]"
            >
              <span>Request a Demo</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              to="/hostels"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              <span>Browse Hostels</span>
            </Link>
          </div>
        )}

        {variant === 'owner' && (
          <div className="mt-6 flex flex-wrap gap-2.5">
            <Link
              to="/dashboard/properties"
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#065F46] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#064E3B]"
            >
              <span>Manage Hostels</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <Link
              to="/dashboard/billing"
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              <span>Rent &amp; Payments</span>
            </Link>
            <Link
              to="/dashboard/tenants?tab=logbook"
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              <span>Digital Logbook</span>
            </Link>
          </div>
        )}

        {variant === 'tenant' && onTenantNavigate && (
          <div className="mt-6 flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={() => onTenantNavigate('dashboard')}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#065F46] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#064E3B]"
            >
              <span>Back to Home</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onTenantNavigate('payments')}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              <span>My Rent &amp; Receipts</span>
            </button>
            <button
              type="button"
              onClick={() => onTenantNavigate('room')}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              <span>My Stay</span>
            </button>
          </div>
        )}

        {variant === 'admin' && (
          <div className="mt-6 flex flex-wrap gap-2.5">
            <Link
              to="/platform-admin"
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#065F46] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#064E3B]"
            >
              <span>Organizations Directory</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <Link
              to="/platform-admin/business"
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              <span>Business Overview</span>
            </Link>
          </div>
        )}
      </section>

      <section aria-labelledby="about-features-heading" className="space-y-4">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2
              id="about-features-heading"
              className="font-display text-lg font-bold text-slate-900 sm:text-xl dark:text-white"
            >
              Core platform capabilities
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Built for clear hostel operations, transparent rent ledgers, and reliable resident workflows.
            </p>
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          {ABOUT_FEATURE_CARDS.map((feature) => {
            const Icon = feature.icon;
            return (
              <article
                key={feature.id}
                className="flex flex-col rounded-2xl border border-slate-200/90 bg-white p-5 transition-colors hover:border-emerald-200 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-emerald-900/70"
              >
                <div className="flex items-start gap-3.5">
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-[#065F46] dark:bg-emerald-950/60 dark:text-emerald-300">
                    <Icon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                      {feature.title}
                    </h3>
                    <p className="mt-0.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                      {feature.subtitle}
                    </p>
                  </div>
                </div>

                <ul className="mt-4 space-y-2 text-sm text-slate-600 dark:text-slate-300">
                  {feature.bullets.map((bullet) => (
                    <li key={bullet} className="flex items-start gap-2">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <span>{bullet}</span>
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}
