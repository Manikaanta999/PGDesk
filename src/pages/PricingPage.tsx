import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Sparkles } from 'lucide-react';
import { PricingCalculatorSection } from '../components/public/PricingCalculatorSection';
import { PublicFooter } from '../components/public/PublicFooter';
import { PublicNavbar } from '../components/public/PublicNavbar';
import { SeoHead } from '../components/seo/SeoHead';
import {
  buildFaqPageJsonLd,
  buildOrganizationJsonLd,
  buildSoftwareApplicationJsonLd,
  type FaqEntry,
} from '../data/seoSchemas';

const PRICING_FAQS: readonly FaqEntry[] = [
  {
    q: 'How much does PGMantra Hostel & PG Management Software cost per month?',
    a: 'Every hostel starts with a 30-day free trial. After the trial, the Launch Offer is ₹50 per hostel plus ₹1 per occupied bed per month (minimum ₹99/month).',
  },
  {
    q: 'Do I pay for empty beds or vacated residents?',
    a: 'No. Bed charges apply only to active occupied beds. Vacated and Digital Logbook historical stays never add to your monthly bed count.',
  },
  {
    q: 'How are WhatsApp rent reminders billed?',
    a: 'Owners who connect their own WhatsApp Business number via Embedded Signup use Meta’s free service allowance where eligible; platform fallback messages use transparent ₹0.118/message wallet rates.',
  },
  {
    q: 'Is guided onboarding available for hostels in Guntur and Vijayawada?',
    a: 'Yes. Join our Free Setup Pilot to have our onboarding team import your rooms and tenants in under 30 minutes.',
  },
];

export function PricingPage() {
  const jsonLd = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/$/, '')
        : 'https://pgmantra.in';
    return [
      buildOrganizationJsonLd(origin),
      buildSoftwareApplicationJsonLd(origin),
      buildFaqPageJsonLd(PRICING_FAQS),
    ];
  }, []);

  return (
    <div className="min-h-screen bg-[#FAFCFB] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SeoHead
        title="PGMantra Pricing — Hostel & PG Management Software (₹1/Bed)"
        description="Transparent Indian hostel & PG management software pricing: 30-day free trial, then ₹50/hostel + ₹1 per occupied bed/month with pay-as-you-go WhatsApp wallet credits."
        canonicalPath="/pricing"
        jsonLdId="pgmantra-pricing-jsonld"
        jsonLd={jsonLd}
      />

      <PublicNavbar primaryCtaLabel="Join Free Pilot" primaryCtaHref="/pilot" />

      <main className="mx-auto max-w-6xl space-y-12 px-4 py-12 sm:px-6 lg:px-8">
        <header className="max-w-3xl space-y-4">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-[#065F46] dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300">
            <Sparkles className="h-3.5 w-3.5 text-[#10B981]" />
            <span>30-Day Free Trial · Pay Per Occupied Bed</span>
          </span>
          <h1 className="font-display text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
            PGMantra Hostel &amp; PG Management Software Pricing
          </h1>
          <p className="text-base leading-relaxed text-slate-600 sm:text-lg dark:text-slate-300">
            Every hostel starts with a 30-day free trial and guided tenant onboarding. Eligible Launch customers pay ₹50 per hostel plus ₹1 per occupied bed per month (minimum ₹99/month) — never for empty beds or historical logbook entries.
          </p>
          <div className="flex flex-wrap gap-3 pt-1">
            <Link
              to="/pilot"
              className="pg-btn-primary min-h-[44px] px-5 py-2.5 text-sm"
            >
              <span>Claim Free 30-Day Pilot</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              to="/tools"
              className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              Try Free Owner Tools
            </Link>
          </div>
        </header>

        <PricingCalculatorSection />

        <section className="grid gap-6 md:grid-cols-2">
          <div className="pg-card-static p-6 sm:p-7">
            <p className="text-xs font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-400">
              First 100 Hostels · Year 1
            </p>
            <h2 className="mt-1 font-display text-2xl font-bold text-slate-900 dark:text-white">
              Launch Offer: ₹50/hostel + ₹1/occupied bed
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              Example: A 60-bed PG in Vijayawada or Guntur pays ₹50 + ₹60 = ₹110/month (less than a cup of tea per room).
            </p>
            <ul className="mt-4 space-y-2 text-sm text-slate-700 dark:text-slate-300">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                <span>30-day free trial + guided tenant migration</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                <span>Unlimited floors, rooms, Digital Logbook &amp; resident portal</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                <span>Extra 10% savings on annual billing</span>
              </li>
            </ul>
          </div>

          <div className="pg-card-static p-6 sm:p-7">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Standard Pricing
            </p>
            <h2 className="mt-1 font-display text-2xl font-bold text-slate-900 dark:text-white">
              Standard Plan: ₹99/hostel + ₹3/occupied bed
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              Designed for multi-branch hostels requiring custom permissions, exports, and multi-property reporting.
            </p>
            <ul className="mt-4 space-y-2 text-sm text-slate-700 dark:text-slate-300">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                <span>Multi-hostel consolidation &amp; branch manager controls</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                <span>GST-ready PDF receipts, expense P&amp;L &amp; CSV exports</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                <span>Extra 15% savings on annual billing</span>
              </li>
            </ul>
          </div>
        </section>

        <section className="space-y-4">
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            Frequently Asked Questions
          </h2>
          <div className="divide-y divide-slate-200 rounded-2xl border border-slate-200/90 bg-white px-6 dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
            {PRICING_FAQS.map((faq) => (
              <div key={faq.q} className="py-5">
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  {faq.q}
                </h3>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  {faq.a}
                </p>
              </div>
            ))}
          </div>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}
