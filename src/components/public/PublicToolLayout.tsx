import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Calculator, Sparkles } from 'lucide-react';
import { PublicFooter } from './PublicFooter';
import { PublicNavbar } from './PublicNavbar';
import { SeoHead } from '../seo/SeoHead';
import type { FaqEntry } from '../../data/seoSchemas';

interface PublicToolLayoutProps {
  metaTitle: string;
  metaDescription: string;
  canonicalPath: string;
  lang?: 'en' | 'te';
  alternates?: Array<{ hrefLang: 'en-IN' | 'te-IN' | 'x-default'; href: string }>;
  jsonLdId: string;
  jsonLd: Record<string, unknown> | Array<Record<string, unknown>>;
  badgeText: string;
  h1Title: string;
  leadSummary: string;
  calculatorSlot: ReactNode;
  guideHeading: string;
  guideParagraphs: readonly string[];
  faqs: readonly FaqEntry[];
  ctaHeadline: string;
  ctaDescription: string;
  ctaButtonLabel?: string;
  ctaButtonTo?: string;
}

export function PublicToolLayout({
  metaTitle,
  metaDescription,
  canonicalPath,
  lang = 'en',
  alternates,
  jsonLdId,
  jsonLd,
  badgeText,
  h1Title,
  leadSummary,
  calculatorSlot,
  guideHeading,
  guideParagraphs,
  faqs,
  ctaHeadline,
  ctaDescription,
  ctaButtonLabel = 'Claim Free 30-Day Pilot',
  ctaButtonTo = '/pilot',
}: PublicToolLayoutProps) {
  return (
    <div className="min-h-screen bg-[#FAFCFB] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SeoHead
        title={metaTitle}
        description={metaDescription}
        canonicalPath={canonicalPath}
        lang={lang}
        alternates={alternates}
        jsonLdId={jsonLdId}
        jsonLd={jsonLd}
      />

      <PublicNavbar primaryCtaLabel="Free 30-Day Pilot" primaryCtaHref="/pilot" />

      <main className="mx-auto max-w-5xl space-y-10 px-4 py-10 sm:px-6 lg:px-8">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
          <Link to="/" className="hover:text-[#065F46] dark:hover:text-emerald-400">
            Home
          </Link>
          <span>/</span>
          <Link to="/tools" className="hover:text-[#065F46] dark:hover:text-emerald-400">
            Free Tools
          </Link>
          <span>/</span>
          <span className="font-semibold text-slate-800 dark:text-slate-200">{badgeText}</span>
        </nav>

        <header className="space-y-3">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-[#065F46] dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300">
            <Calculator className="h-3.5 w-3.5 text-[#10B981]" />
            <span>{badgeText}</span>
          </span>
          <h1 className="font-display text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
            {h1Title}
          </h1>
          <p className="max-w-3xl text-base leading-relaxed text-slate-600 dark:text-slate-300">
            {leadSummary}
          </p>
        </header>

        <section aria-label="Interactive Tool">{calculatorSlot}</section>

        {/* Soft Contextual Conversion Banner */}
        <section className="overflow-hidden rounded-2xl border border-emerald-700/20 bg-[#062822] p-6 text-white sm:p-8">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div className="max-w-2xl space-y-1.5">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-300">
                <Sparkles className="h-3.5 w-3.5" />
                <span>PGMantra Automation</span>
              </span>
              <h2 className="font-display text-xl font-bold text-white sm:text-2xl">
                {ctaHeadline}
              </h2>
              <p className="text-sm text-emerald-100/85">{ctaDescription}</p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-3">
              <Link
                to={ctaButtonTo}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#10B981] px-5 py-2.5 text-sm font-bold text-[#062822] transition-colors hover:bg-emerald-400"
              >
                <span>{ctaButtonLabel}</span>
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                to="/#request-demo"
                className="inline-flex min-h-[44px] items-center rounded-xl border border-emerald-400/40 bg-[#065F46]/40 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#065F46]"
              >
                Request Demo
              </Link>
            </div>
          </div>
        </section>

        {/* Answer-First Guide */}
        <article className="pg-card-static space-y-4 p-6 sm:p-8">
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            {guideHeading}
          </h2>
          <div className="space-y-4 text-sm leading-relaxed text-slate-700 sm:text-base dark:text-slate-300">
            {guideParagraphs.map((paragraph, idx) => (
              <p key={idx}>{paragraph}</p>
            ))}
          </div>
        </article>

        {/* FAQ Block */}
        <section className="space-y-4">
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            Frequently Asked Questions
          </h2>
          <div className="divide-y divide-slate-200 rounded-2xl border border-slate-200/90 bg-white px-6 dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
            {faqs.map((faq) => (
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
