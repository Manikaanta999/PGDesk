import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, BookOpen, Calendar, CheckCircle2 } from 'lucide-react';
import { PublicFooter } from '../components/public/PublicFooter';
import { PublicNavbar } from '../components/public/PublicNavbar';
import { SeoHead } from '../components/seo/SeoHead';
import {
  buildArticleJsonLd,
  buildOrganizationJsonLd,
  type FaqEntry,
} from '../data/seoSchemas';

interface GuideArticleConfig {
  slug: string;
  canonicalPath: string;
  metaTitle: string;
  metaDescription: string;
  h1Title: string;
  updatedDate: string;
  answerQuestion: string;
  answerSummary: string;
  tableHeaders: [string, string, string];
  tableRows: Array<[string, string, string]>;
  sections: Array<{ heading: string; body: string }>;
  faqs: readonly FaqEntry[];
}

const GUIDE_REGISTER_VS_SOFTWARE: GuideArticleConfig = {
  slug: 'hostel-register-vs-pg-management-software',
  canonicalPath: '/blog/hostel-register-vs-pg-management-software',
  metaTitle:
    'Paper Hostel Register vs Digital Hostel & PG Management Software — PGMantra Guide',
  metaDescription:
    'Side-by-side comparison of manual hostel notebooks, Excel sheets, and dedicated Hostel & PG Management Software for Indian PG owners in 2026.',
  h1Title:
    'Paper Hostel Register vs Digital Hostel & PG Management Software in India',
  updatedDate: 'December 2026',
  answerQuestion:
    'Should a 30+ bed hostel switch from paper registers and Excel to Hostel & PG Management Software?',
  answerSummary:
    'Yes. Once a hostel crosses 25–30 beds, paper registers and Excel sheets leak 4–8 hours per week in manual rent follow-ups, mid-month pro-rata mistakes, and misplaced student Aadhaar copies. Dedicated Hostel & PG Management Software such as PGMantra cuts billing follow-ups in half for as little as ₹50/hostel plus ₹1/occupied bed per month.',
  tableHeaders: ['Daily Task', 'Paper Register / Excel', 'PGMantra Hostel & PG Software'],
  tableRows: [
    ['Empty bed tracking', 'Manual notebook scan or walking floors', 'Real-time floor & room bed occupancy grid'],
    ['Student Aadhaar & KYC', 'Loose paper folders in warden office', 'Server-encrypted digital upload inside resident profile'],
    ['Monthly rent & UPI proof', 'Manual phone check + hand-written receipt', 'Resident UPI screenshot queue + sequential PDF receipt'],
    ['Rent due reminders', 'Manual WhatsApp copy-paste after 9 PM', 'Automated due & overdue WhatsApp + In-App alerts'],
    ['Past vacated records', 'Overwritten register pages lost every year', 'Dedicated Digital Logbook preserving stay & payment history'],
  ],
  sections: [
    {
      heading: 'Why Paper Registers Break Down After 30 Beds',
      body: 'In smaller 10-bed lodges, remembering who paid cash on the 5th is easy. Once a boys or girls hostel grows across two or three floors, residents pay via multiple UPI apps, join mid-month, shift beds, or leave early. A single missed notebook tick turns into an uncomfortable argument at checkout over deposit adjustments.',
    },
    {
      heading: 'How Digital Logbooks Keep Past & Active Occupants Clean',
      body: 'Many spreadsheet templates mix former tenants with current occupants, inflating active bed counts and revenue summaries. PGMantra stores vacated stays in a separate Digital Logbook so your live occupancy, vacant bed listings, and monthly collections stay 100% accurate.',
    },
  ],
  faqs: [
    {
      q: 'Can non-technical hostel wardens operate Hostel & PG Management Software?',
      a: 'Yes. Wardens only need a standard smartphone browser to view occupied beds, approve UPI screenshots, and assign maintenance tickets.',
    },
    {
      q: 'What happens to old register entries when migrating to PGMantra?',
      a: 'Our Free 30-Day Pilot team imports your current rooms and active residents in 30 minutes, while past vacated residents can be logged cleanly into the Digital Logbook.',
    },
  ],
};

const GUIDE_WHATSAPP_UPI: GuideArticleConfig = {
  slug: 'how-to-collect-pg-rent-on-time-whatsapp-upi',
  canonicalPath: '/blog/how-to-collect-pg-rent-on-time-whatsapp-upi',
  metaTitle:
    'How to Collect PG Rent on Time with WhatsApp & UPI — Hostel & PG Management Software Guide',
  metaDescription:
    'A practical workflow for Indian hostel and PG owners to automate rent reminders, verify UPI screenshots, and issue instant PDF receipts without chasing tenants.',
  h1Title:
    'How to Collect PG Rent on Time Using WhatsApp & UPI (Hostel & PG Management Software Playbook)',
  updatedDate: 'December 2026',
  answerQuestion:
    'What is the fastest way for Indian PG owners to collect hostel rent on time via UPI and WhatsApp?',
  answerSummary:
    'Send a polite pre-due WhatsApp reminder 3 days before due date with your exact room rent and UPI handle, collect payment screenshots in one self-service portal, and send a sequential PDF receipt immediately upon approval. Standardizing these three steps reduces late rent payments after the 7th by over 60%.',
  tableHeaders: ['Collection Stage', 'Unstructured WhatsApp Chat', 'PGMantra Structured Workflow'],
  tableRows: [
    ['Before due date (2–3 days)', 'Often forgotten until rent is late', 'Scheduled upcoming reminder with exact ₹ amount'],
    ['Student UPI payment', 'Mixed inside family & vendor WhatsApp chats', 'Resident uploads screenshot inside Tenant Portal'],
    ['Receipt confirmation', 'Word-of-mouth "received" reply', 'Downloadable PDF receipt with sequential receipt number'],
    ['Partial payment tracking', 'Forgotten balance written on sticky notes', 'Automatic remaining due badge & balance calculation'],
  ],
  sections: [
    {
      heading: 'Step 1: Set Clear 3-Stage Reminder Timing',
      body: 'Start with a friendly pre-due reminder 2–3 days early in English, Telugu, or Tenglish using our free WhatsApp Rent Reminder Generator. Follow up once on the due morning with the exact UPI note, and keep overdue messages calm and factual.',
    },
    {
      heading: 'Step 2: Separate Payment Screenshots from Personal Chats',
      body: 'Owners receive dozens of unrelated messages every hour, making personal WhatsApp an unreliable receipt archive. Letting residents submit their UPI reference or screenshot directly inside PGMantra keeps every payment attached to its exact monthly invoice.',
    },
  ],
  faqs: [
    {
      q: 'Can owners connect their own existing WhatsApp Business number?',
      a: 'Yes. PGMantra supports Meta WhatsApp Embedded Signup so your hostel sends rent alerts from your verified hostel number while preserving WhatsApp Business App coexistence.',
    },
    {
      q: 'Does recording a partial payment update the pending balance automatically?',
      a: 'Yes. Partial payments immediately show the exact paid amount and remaining balance due on the invoice.',
    },
  ],
};

function GuideDetailView({ article }: { article: GuideArticleConfig }) {
  const jsonLd = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/$/, '')
        : 'https://pgmantra.in';
    return buildArticleJsonLd({
      headline: article.h1Title,
      description: article.metaDescription,
      url: `${origin}${article.canonicalPath}`,
      dateModified: '2026-12-16',
      faqs: article.faqs,
    });
  }, [article]);

  return (
    <div className="min-h-screen bg-[#FAFCFB] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SeoHead
        title={article.metaTitle}
        description={article.metaDescription}
        canonicalPath={article.canonicalPath}
        ogType="article"
        jsonLdId={`pgmantra-guide-${article.slug}`}
        jsonLd={jsonLd}
      />

      <PublicNavbar primaryCtaLabel="Free 30-Day Pilot" primaryCtaHref="/pilot" />

      <main className="mx-auto max-w-4xl space-y-8 px-4 py-12 sm:px-6 lg:px-8">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
          <Link to="/" className="hover:text-[#065F46] dark:hover:text-emerald-400">Home</Link>
          <span>/</span>
          <Link to="/blog" className="hover:text-[#065F46] dark:hover:text-emerald-400">Owner Guides</Link>
          <span>/</span>
          <span className="font-semibold text-slate-800 dark:text-slate-200">{article.updatedDate}</span>
        </nav>

        <header className="space-y-3">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-[#065F46] dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300">
            <Calendar className="h-3.5 w-3.5" />
            <span>Updated: {article.updatedDate}</span>
          </span>
          <h1 className="font-display text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
            {article.h1Title}
          </h1>
        </header>

        {/* Answer-First Summary Box */}
        <section className="rounded-2xl border border-emerald-200 bg-emerald-50/80 p-6 dark:border-emerald-900/60 dark:bg-emerald-950/40">
          <h2 className="font-display text-lg font-bold text-[#065F46] dark:text-emerald-300">
            {article.answerQuestion}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-800 sm:text-base dark:text-slate-200">
            {article.answerSummary}
          </p>
        </section>

        {/* Comparison Table */}
        <section className="pg-card-static overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm dark:divide-slate-800">
              <thead className="bg-slate-50 dark:bg-slate-900">
                <tr>
                  {article.tableHeaders.map((head) => (
                    <th key={head} className="px-4 py-3 font-semibold text-slate-900 dark:text-white">
                      {head}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {article.tableRows.map((row) => (
                  <tr key={row[0]}>
                    <td className="px-4 py-3 font-medium text-slate-900 dark:text-white">{row[0]}</td>
                    <td className="px-4 py-3 text-slate-600 dark:text-slate-400">{row[1]}</td>
                    <td className="px-4 py-3 text-[#065F46] dark:text-emerald-400">{row[2]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <article className="pg-card-static space-y-6 p-6 sm:p-8">
          {article.sections.map((section) => (
            <div key={section.heading}>
              <h2 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                {section.heading}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-700 sm:text-base dark:text-slate-300">
                {section.body}
              </p>
            </div>
          ))}
        </article>

        <section className="space-y-4">
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            Frequently Asked Questions
          </h2>
          <div className="divide-y divide-slate-200 rounded-2xl border border-slate-200/90 bg-white px-6 dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
            {article.faqs.map((faq) => (
              <div key={faq.q} className="py-4">
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  {faq.q}
                </h3>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{faq.a}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-2xl bg-[#062822] p-6 text-white sm:p-8">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div>
              <h2 className="font-display text-xl font-bold">
                Ready to switch your hostel off paper registers?
              </h2>
              <p className="mt-1 text-sm text-emerald-100/85">
                Start our 30-day free pilot in Guntur or Vijayawada — guided setup in 30 minutes.
              </p>
            </div>
            <Link
              to="/pilot"
              className="inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-xl bg-[#10B981] px-5 py-2.5 text-sm font-bold text-[#062822] hover:bg-emerald-400"
            >
              <span>Claim Free Pilot</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}

export function BlogIndexPage() {
  const articles = [GUIDE_REGISTER_VS_SOFTWARE, GUIDE_WHATSAPP_UPI];
  const jsonLd = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/$/, '')
        : 'https://pgmantra.in';
    return [buildOrganizationJsonLd(origin)];
  }, []);

  return (
    <div className="min-h-screen bg-[#FAFCFB] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SeoHead
        title="Hostel & PG Management Software Guides — PGMantra Owner Playbooks"
        description="Practical guides for Indian PG and hostel owners: replacing paper registers, automating WhatsApp & UPI rent collection, electricity splits, and GST receipts."
        canonicalPath="/blog"
        jsonLdId="pgmantra-blog-index-jsonld"
        jsonLd={jsonLd}
      />

      <PublicNavbar primaryCtaLabel="Free 30-Day Pilot" primaryCtaHref="/pilot" />

      <main className="mx-auto max-w-5xl space-y-10 px-4 py-12 sm:px-6 lg:px-8">
        <header className="max-w-3xl space-y-3">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-[#065F46] dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300">
            <BookOpen className="h-3.5 w-3.5 text-[#10B981]" />
            <span>Answer-First Guides · Updated December 2026</span>
          </span>
          <h1 className="font-display text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
            PGMantra Hostel &amp; PG Management Software Playbooks
          </h1>
          <p className="text-base text-slate-600 dark:text-slate-300">
            Straightforward operational playbooks written for Indian boys, girls, and working-professional hostel owners.
          </p>
        </header>

        <div className="grid gap-6 md:grid-cols-2">
          {articles.map((article) => (
            <Link
              key={article.slug}
              to={article.canonicalPath}
              className="pg-card flex flex-col justify-between p-6 hover:border-emerald-500/50"
            >
              <div>
                <p className="text-xs font-semibold text-[#065F46] dark:text-emerald-400">
                  Updated {article.updatedDate}
                </p>
                <h2 className="mt-2 font-display text-xl font-bold text-slate-900 dark:text-white">
                  {article.h1Title}
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                  {article.answerSummary}
                </p>
              </div>
              <span className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-[#065F46] dark:text-emerald-400">
                <span>Read Guide</span>
                <ArrowRight className="h-4 w-4" />
              </span>
            </Link>
          ))}
        </div>

        <section className="pg-card-static p-6 sm:p-7">
          <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            Popular Free Hostel Owner Calculators
          </h2>
          <div className="mt-3 flex flex-wrap gap-3">
            <Link to="/tools/electricity-bill-splitter" className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold hover:border-emerald-500 dark:border-slate-700">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
              <span>Electricity Bill Splitter</span>
            </Link>
            <Link to="/tools/whatsapp-rent-reminder-generator" className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold hover:border-emerald-500 dark:border-slate-700">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
              <span>WhatsApp Rent Reminder Generator</span>
            </Link>
            <Link to="/tools/roommate-expense-splitter" className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold hover:border-emerald-500 dark:border-slate-700">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
              <span>Roommate Expense Splitter</span>
            </Link>
          </div>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}

export function RegisterVsSoftwareGuidePage() {
  return <GuideDetailView article={GUIDE_REGISTER_VS_SOFTWARE} />;
}

export function CollectRentWhatsappUpiGuidePage() {
  return <GuideDetailView article={GUIDE_WHATSAPP_UPI} />;
}
