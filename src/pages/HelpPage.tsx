import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, HelpCircle } from 'lucide-react';
import { PublicFooter } from '../components/public/PublicFooter';
import { PublicNavbar } from '../components/public/PublicNavbar';
import { SeoHead } from '../components/seo/SeoHead';
import { SUPPORT_CONTACT_CONFIG } from '../config/supportContact';
import { buildFaqPageJsonLd, type FaqEntry } from '../data/seoSchemas';

const ALL_FAQS: readonly FaqEntry[] = [
  {
    q: 'How does PGMantra pricing work for new hostels?',
    a: 'Eligible new hostels start with a 30-day free trial and guided setup. Launch pricing for the first 100 eligible hostels is ₹50 per hostel plus ₹1 per occupied bed/month (minimum ₹99/month). You never pay for empty beds or old logbook stays.',
  },
  {
    q: 'Do wardens or owners need computer training?',
    a: 'No. If your warden can send a message on WhatsApp, they can run PGMantra on their phone. Screens use plain everyday words with an English / Telugu language switch.',
  },
  {
    q: 'How do automated WhatsApp rent reminders and receipts work?',
    a: 'PGMantra sends due-date reminders and paid receipts automatically from the central PGMantra WhatsApp sender. Each hostel gets 150 free monthly alerts (resetting on the 1st of the month IST), with STOP opt-out protection.',
  },
  {
    q: 'Can students upload UPI screenshots and download rent receipts?',
    a: 'Yes. Each student logs in at /login (resident portal at /tenant) to see their rent due, upload PhonePe/GPay screenshots, download approved PDF rent receipts, view daily food timings, and raise repair tickets.',
  },
  {
    q: 'Do receipts include GST wording?',
    a: 'Yes — if your hostel business is GST-registered and you configure your GST details in Settings, invoices and rent receipts reflect them. Non-GST hostels issue clean standard rent receipts.',
  },
  {
    q: 'Are student phone numbers and ID copies private?',
    a: 'Yes. Student ID copies and payment screenshots are encrypted server-side (AES-256) and strictly isolated per hostel organization.',
  },
  {
    q: 'Can wardens have their own login without seeing owner bank settings?',
    a: 'Yes. You can invite wardens under a separate manager/warden role so they manage day-to-day rooms and rent collections without changing payout settings or deleting hostels.',
  },
  {
    q: 'Who can I contact if I need onboarding help?',
    a: SUPPORT_CONTACT_CONFIG.phone
      ? `Reach our onboarding team on WhatsApp or phone at ${SUPPORT_CONTACT_CONFIG.phone}, or submit the Request Free Demo form on the homepage.`
      : 'Submit the Request Free Demo form on the homepage and our onboarding team will contact you during 9 AM – 8 PM IST.',
  },
];

export function HelpPage() {
  return (
    <div className="min-h-screen bg-[#FAFCFB] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SeoHead
        title="Help & Common Questions — PGMantra Hostel & PG Management Software"
        description="Answers to common questions from Indian hostel owners, branch wardens, and student residents about pricing, WhatsApp reminders, UPI receipts, and privacy."
        canonicalPath="/help"
        jsonLdId="pgmantra-help-jsonld"
        jsonLd={buildFaqPageJsonLd(ALL_FAQS)}
      />

      <PublicNavbar primaryCtaLabel="List Your Hostel" primaryCtaHref="/#request-demo" />

      <main className="mx-auto max-w-4xl px-4 py-12 sm:px-6 lg:px-8">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#065F46] hover:underline dark:text-emerald-400"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Home</span>
        </Link>

        <header className="mt-6">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-[#065F46] dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300">
            <HelpCircle className="h-3.5 w-3.5" />
            <span>Help &amp; FAQ Center</span>
          </span>
          <h1 className="mt-3 font-display text-3xl font-extrabold text-slate-900 sm:text-4xl dark:text-white">
            Common Questions About PGMantra
          </h1>
          <p className="mt-2 text-base text-slate-600 dark:text-slate-300">
            Everything hostel owners, branch wardens, and residents ask before getting started.
          </p>
        </header>

        <div className="mt-8 divide-y divide-slate-200 rounded-2xl border border-slate-200/90 bg-white px-6 dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
          {ALL_FAQS.map((item) => (
            <div key={item.q} className="py-5">
              <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                {item.q}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600 sm:text-base dark:text-slate-300">
                {item.a}
              </p>
            </div>
          ))}
        </div>

        <div className="mt-8 flex flex-wrap gap-3">
          <Link to="/contact" className="pg-btn-secondary min-h-[48px] px-5 py-2.5 text-sm">
            Contact Support
          </Link>
          <Link to="/#request-demo" className="pg-btn-primary min-h-[48px] px-5 py-2.5 text-sm">
            <span>Request Account</span>
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </main>

      <PublicFooter />
    </div>
  );
}
