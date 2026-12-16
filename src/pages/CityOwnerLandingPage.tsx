import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Calendar, CheckCircle2, MapPin } from 'lucide-react';
import { PublicFooter } from '../components/public/PublicFooter';
import { PublicNavbar } from '../components/public/PublicNavbar';
import { SeoHead } from '../components/seo/SeoHead';
import {
  buildFaqPageJsonLd,
  buildOrganizationJsonLd,
  buildSoftwareApplicationJsonLd,
  type FaqEntry,
} from '../data/seoSchemas';

interface CityOwnerPageConfig {
  city: 'Vijayawada' | 'Guntur';
  canonicalPath: string;
  hubs: string[];
  metaTitle: string;
  metaDescription: string;
  h1Title: string;
  answerQuestion: string;
  answerSummary: string;
  faqs: readonly FaqEntry[];
}

const CITY_CONFIGS: Record<'vijayawada' | 'guntur', CityOwnerPageConfig> = {
  vijayawada: {
    city: 'Vijayawada',
    canonicalPath: '/hostel-management-software-vijayawada',
    hubs: ['Benz Circle', 'Moghalrajpuram', 'Patamata', 'Poranki / KL University Corridor', 'Governorpet'],
    metaTitle: 'Hostel & PG Management Software in Vijayawada — PGMantra',
    metaDescription:
      'Built for Vijayawada boys and girls hostel owners near Benz Circle, Patamata, and Moghalrajpuram. Digitize beds, UPI rent proofs, KYC & WhatsApp reminders.',
    h1Title: 'Hostel & PG Management Software in Vijayawada — PGMantra',
    answerQuestion:
      'Which Hostel & PG Management Software works best for Vijayawada hostel owners?',
    answerSummary:
      'PGMantra is purpose-built for boys, girls, and coaching-hub hostels across Vijayawada (Benz Circle, Moghalrajpuram, Patamata, and Poranki). Owners get live floor-by-floor bed tracking, Telugu & English WhatsApp rent alerts, UPI screenshot verification, and Launch pricing of ₹50/hostel + ₹1/occupied bed per month after a 30-day free pilot.',
    faqs: [
      {
        q: 'Do you offer on-site or guided tenant import in Vijayawada?',
        a: 'Yes. First 15 hostels joining the Guntur & Vijayawada Pilot get guided tenant and room import completed in under 30 minutes at zero setup fee.',
      },
      {
        q: 'Can my Vijayawada hostel warden use PGMantra on an Android phone?',
        a: 'Yes. Owners and wardens manage bed allocation, UPI approvals, and repair tickets cleanly from any mobile browser.',
      },
    ],
  },
  guntur: {
    city: 'Guntur',
    canonicalPath: '/hostel-management-software-guntur',
    hubs: ['Brodipet', 'Lakshmipuram', 'Arundelpet', 'Acharya Nagarjuna University Road', 'RVRJC / Chowdavaram'],
    metaTitle: 'Hostel & PG Management Software in Guntur — PGMantra',
    metaDescription:
      'Digital Hostel & PG Management Software for Guntur boys and girls hostels in Brodipet, Arundelpet & Lakshmipuram. Free 30-day pilot with full setup.',
    h1Title: 'Hostel & PG Management Software in Guntur — PGMantra',
    answerQuestion:
      'How can hostel owners in Guntur replace paper rent notebooks with PGMantra?',
    answerSummary:
      'Hostel owners in Brodipet, Lakshmipuram, Arundelpet, and near ANU/Chowdavaram can move their entire room register, student KYC, and monthly UPI rent tracking to PGMantra in 30 minutes. After a 30-day free trial, Launch pricing is ₹50/hostel + ₹1/occupied bed per month.',
    faqs: [
      {
        q: 'Does PGMantra support Telugu rent reminders for Guntur hostels?',
        a: 'Yes. PGMantra supports Telugu headings in the app and lets wardens send English, Telugu, or Tenglish WhatsApp reminders cleanly.',
      },
      {
        q: 'How is previous stay history stored when Guntur college batches graduate?',
        a: 'Graduated or vacated students move cleanly to your Digital Logbook without occupying active beds or distorting live rent collections.',
      },
    ],
  },
};

export function CityOwnerLandingPage({ cityKey }: { cityKey: 'vijayawada' | 'guntur' }) {
  const cfg = CITY_CONFIGS[cityKey];
  const jsonLd = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/$/, '')
        : 'https://pgmantra.in';
    return [
      buildOrganizationJsonLd(origin),
      buildSoftwareApplicationJsonLd(origin),
      buildFaqPageJsonLd(cfg.faqs),
    ];
  }, [cfg.faqs]);

  return (
    <div className="min-h-screen bg-[#FAFCFB] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SeoHead
        title={cfg.metaTitle}
        description={cfg.metaDescription}
        canonicalPath={cfg.canonicalPath}
        jsonLdId={`pgmantra-city-owner-${cityKey}`}
        jsonLd={jsonLd}
      />

      <PublicNavbar primaryCtaLabel="Claim Free 30-Day Pilot" primaryCtaHref="/pilot" />

      <main className="mx-auto max-w-5xl space-y-10 px-4 py-12 sm:px-6 lg:px-8">
        <header className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-[#065F46] dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300">
              <MapPin className="h-3.5 w-3.5 text-[#10B981]" />
              <span>{cfg.city}, Andhra Pradesh</span>
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
              <Calendar className="h-3.5 w-3.5" />
              <span>Updated: December 2026</span>
            </span>
          </div>

          <h1 className="font-display text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
            {cfg.h1Title}
          </h1>

          <p className="max-w-3xl text-base leading-relaxed text-slate-600 sm:text-lg dark:text-slate-300">
            Serving hostel owners across {cfg.hubs.join(', ')}. Digitize room occupancy, student Aadhaar KYC, Cash/UPI rent receipts, and automated WhatsApp follow-ups.
          </p>

          <div className="flex flex-wrap gap-3 pt-1">
            <Link to="/pilot" className="pg-btn-primary min-h-[44px] px-5 py-2.5 text-sm">
              <span>Join {cfg.city} Free 30-Day Pilot</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              to="/tools"
              className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              Try Free Owner Calculators
            </Link>
          </div>
        </header>

        <section className="rounded-2xl border border-emerald-200 bg-emerald-50/80 p-6 dark:border-emerald-900/60 dark:bg-emerald-950/40">
          <h2 className="font-display text-lg font-bold text-[#065F46] dark:text-emerald-300">
            {cfg.answerQuestion}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-800 sm:text-base dark:text-slate-200">
            {cfg.answerSummary}
          </p>
        </section>

        <section className="pg-card-static overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm dark:divide-slate-800">
              <thead className="bg-slate-50 dark:bg-slate-900">
                <tr>
                  <th className="px-4 py-3 font-semibold text-slate-900 dark:text-white">Hostel Workflow</th>
                  <th className="px-4 py-3 font-semibold text-slate-900 dark:text-white">Manual Register</th>
                  <th className="px-4 py-3 font-semibold text-slate-900 dark:text-white">PGMantra in {cfg.city}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                <tr>
                  <td className="px-4 py-3 font-medium">Vacant bed inquiry calls</td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-400">Call warden on another floor</td>
                  <td className="px-4 py-3 text-[#065F46] dark:text-emerald-400">Instant bed availability &amp; public /pg link</td>
                </tr>
                <tr>
                  <td className="px-4 py-3 font-medium">Monthly rent collection</td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-400">Manual WhatsApp &amp; notebook tick</td>
                  <td className="px-4 py-3 text-[#065F46] dark:text-emerald-400">UPI proof approval + sequential PDF receipt</td>
                </tr>
                <tr>
                  <td className="px-4 py-3 font-medium">Student Aadhaar KYC</td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-400">Paper photocopies in drawer</td>
                  <td className="px-4 py-3 text-[#065F46] dark:text-emerald-400">Server-encrypted KYC storage per resident</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section className="grid gap-4 sm:grid-cols-2">
          {[
            'Floor & room visual bed grid (Single, 2-sharing, 3-sharing, Dorm)',
            'WhatsApp Rent Reminders with Meta Coexistence (+91 WABA)',
            'Digital Logbook for previous stays & archived hostels',
            'Expense ledger & monthly profit summary in INR',
          ].map((point) => (
            <div key={point} className="pg-card-static flex items-center gap-3 p-4 text-sm font-medium">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
              <span>{point}</span>
            </div>
          ))}
        </section>

        <section className="space-y-4">
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            Frequently Asked Questions ({cfg.city})
          </h2>
          <div className="divide-y divide-slate-200 rounded-2xl border border-slate-200/90 bg-white px-6 dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
            {cfg.faqs.map((faq) => (
              <div key={faq.q} className="py-4">
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">{faq.q}</h3>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{faq.a}</p>
              </div>
            ))}
          </div>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}
