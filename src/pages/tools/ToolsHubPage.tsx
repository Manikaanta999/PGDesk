import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Calculator, MessageCircle, Users, Zap } from 'lucide-react';
import { PublicFooter } from '../../components/public/PublicFooter';
import { PublicNavbar } from '../../components/public/PublicNavbar';
import { SeoHead } from '../../components/seo/SeoHead';
import { buildOrganizationJsonLd, buildSoftwareApplicationJsonLd } from '../../data/seoSchemas';

const TOOL_CARDS = [
  {
    title: 'Hostel Electricity Bill Splitter',
    description:
      'Split room sub-meter units, common hall power charges, and equal or pro-rata mid-month stay days cleanly and send resident shares on WhatsApp.',
    to: '/tools/electricity-bill-splitter',
    icon: Zap,
    tag: 'For Owners & Wardens',
  },
  {
    title: 'WhatsApp Rent Reminder Generator',
    description:
      'Generate polite upcoming, due-today, or overdue hostel rent messages in English, Telugu, or Tenglish with your UPI payment note and 1-click WhatsApp send.',
    to: '/tools/whatsapp-rent-reminder-generator',
    icon: MessageCircle,
    tag: 'English · తెలుగు · Tenglish',
  },
  {
    title: 'Hostel Roommate Expense Splitter',
    description:
      'Calculate who owes whom for shared PG water cans, Wi-Fi bills, groceries, and room expenses with minimal settlement transfers.',
    to: '/tools/roommate-expense-splitter',
    icon: Users,
    tag: 'For Hostel Residents',
  },
] as const;

export function ToolsHubPage() {
  const jsonLd = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/$/, '')
        : 'https://pgmantra.in';
    return [buildOrganizationJsonLd(origin), buildSoftwareApplicationJsonLd(origin)];
  }, []);

  return (
    <div className="min-h-screen bg-[#FAFCFB] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SeoHead
        title="Free Hostel & PG Tools — PGMantra Hostel & PG Management Software"
        description="Zero-login calculators built for Indian hostel owners and PG residents: Electricity Bill Splitter, WhatsApp Rent Reminder Generator in English/Telugu/Tenglish, and Roommate Expense Splitter."
        canonicalPath="/tools"
        jsonLdId="pgmantra-tools-hub-jsonld"
        jsonLd={jsonLd}
      />

      <PublicNavbar primaryCtaLabel="Free 30-Day Pilot" primaryCtaHref="/pilot" />

      <main className="mx-auto max-w-6xl space-y-12 px-4 py-12 sm:px-6 lg:px-8">
        <header className="max-w-3xl space-y-4">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-[#065F46] dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300">
            <Calculator className="h-3.5 w-3.5 text-[#10B981]" />
            <span>100% Free · Zero Login Required</span>
          </span>
          <h1 className="font-display text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
            Free Tools for Hostel &amp; PG Management Software Owners and Residents
          </h1>
          <p className="text-base leading-relaxed text-slate-600 sm:text-lg dark:text-slate-300">
            Save 30+ minutes every week calculating sub-meter electricity splits, drafting Telugu &amp; English rent follow-up messages, or settling shared room expenses. Built by PGMantra for boys and girls hostels across Guntur, Vijayawada, Hyderabad, and all of India.
          </p>
        </header>

        <section className="grid gap-6 md:grid-cols-3">
          {TOOL_CARDS.map((card) => {
            const Icon = card.icon;
            return (
              <Link
                key={card.to}
                to={card.to}
                className="pg-card group flex flex-col justify-between p-6 transition-all hover:border-emerald-500/50"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-[#065F46] dark:bg-emerald-950/60 dark:text-emerald-400">
                      <Icon className="h-5 w-5" />
                    </span>
                    <span className="rounded-full border border-slate-200 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-300">
                      {card.tag}
                    </span>
                  </div>
                  <h2 className="mt-4 font-display text-xl font-bold text-slate-900 group-hover:text-[#065F46] dark:text-white dark:group-hover:text-emerald-400">
                    {card.title}
                  </h2>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                    {card.description}
                  </p>
                </div>
                <span className="mt-6 inline-flex items-center gap-1.5 text-sm font-semibold text-[#065F46] dark:text-emerald-400">
                  <span>Open Free Calculator</span>
                  <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                </span>
              </Link>
            );
          })}
        </section>

        <section className="rounded-2xl border border-emerald-700/20 bg-[#062822] p-6 text-white sm:p-8">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div className="max-w-2xl">
              <h2 className="font-display text-2xl font-bold text-white">
                Want monthly rent bills, UPI receipts &amp; reminders automated?
              </h2>
              <p className="mt-1.5 text-sm text-emerald-100/85">
                Start your 30-day free pilot in Guntur or Vijayawada — our team imports all your tenants in under 30 minutes.
              </p>
            </div>
            <Link
              to="/pilot"
              className="inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-xl bg-[#10B981] px-5 py-2.5 text-sm font-bold text-[#062822] transition-colors hover:bg-emerald-400"
            >
              <span>Join Free 30-Day Pilot</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}
