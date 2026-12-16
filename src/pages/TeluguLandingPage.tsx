import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, MessageCircle, ShieldCheck } from 'lucide-react';
import { PublicFooter } from '../components/public/PublicFooter';
import { PublicNavbar } from '../components/public/PublicNavbar';
import { SeoHead } from '../components/seo/SeoHead';
import {
  buildFaqPageJsonLd,
  buildOrganizationJsonLd,
  buildSoftwareApplicationJsonLd,
  type FaqEntry,
} from '../data/seoSchemas';

const TELUGU_FAQS: readonly FaqEntry[] = [
  {
    q: 'PGMantra ధర ఎంత ఉంటుంది?',
    a: 'ప్రతి కొత్త హాస్టల్‌కు 30 రోజుల ఉచిత ట్రయల్ ఉంటుంది. ఆ తర్వాత లాంచ్ ఆఫర్ కింద నెలకు ₹50/హాస్టల్ + ₹1/ఆక్యుపైడ్ బెడ్ మాత్రమే చెల్లించాలి.',
  },
  {
    q: 'విద్యార్థులకు తెలుగులో WhatsApp అద్దె రిమైండర్లు పంపవచ్చా?',
    a: 'అవును. మీ హాస్టల్ WhatsApp నంబర్ ద్వారా లేదా మా ఉచిత WhatsApp రిమైండర్ టూల్ ఉపయోగించి తెలుగు, తెంగ్లీష్ మరియు ఇంగ్లీష్ లో రిమైండర్లు పంపవచ్చు.',
  },
];

export function TeluguLandingPage() {
  const jsonLd = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/$/, '')
        : 'https://pgmantra.in';
    return [
      buildOrganizationJsonLd(origin),
      buildSoftwareApplicationJsonLd(origin),
      buildFaqPageJsonLd(TELUGU_FAQS),
    ];
  }, []);

  return (
    <div className="min-h-screen bg-[#FAFCFB] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SeoHead
        title="PGMantra తెలుగు — Hostel & PG Management Software (ఆంధ్రప్రదేశ్ & తెలంగాణ)"
        description="గుంటూరు, విజయవాడ, హైదరాబాద్ మరియు తెలుగు రాష్ట్రాల హాస్టల్ & పీజీ ఓనర్ల కోసం సులభమైన బెడ్, అద్దె, KYC మరియు WhatsApp రిమైండర్ యాప్."
        canonicalPath="/te"
        lang="te"
        alternates={[
          { hrefLang: 'en-IN', href: 'https://pgmantra.in/' },
          { hrefLang: 'te-IN', href: 'https://pgmantra.in/te' },
          { hrefLang: 'x-default', href: 'https://pgmantra.in/' },
        ]}
        jsonLdId="pgmantra-telugu-home-jsonld"
        jsonLd={jsonLd}
      />

      <PublicNavbar primaryCtaLabel="ఉచిత పైలట్ పొందండి" primaryCtaHref="/pilot" />

      <main className="mx-auto max-w-5xl space-y-12 px-4 py-12 sm:px-6 lg:px-8">
        <header className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-[#065F46] dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300">
              ఆంధ్రప్రదేశ్ &amp; తెలంగాణ హాస్టల్ ఓనర్ల కోసం
            </span>
            <Link to="/" className="text-xs font-semibold text-[#065F46] underline underline-offset-4 dark:text-emerald-400">
              View in English
            </Link>
          </div>

          <h1 className="font-display text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
            PGMantra Hostel &amp; PG Management Software — తెలుగులో మీ హాస్టల్ నిర్వహణ
          </h1>
          <p className="max-w-3xl text-base leading-relaxed text-slate-600 sm:text-lg dark:text-slate-300">
            నోట్‌బుక్‌లు మరియు ఎక్సెల్ షీట్ల పని లేకుండా మీ బాయ్స్ లేదా గర్ల్స్ హాస్టల్‌లోని ఖాళీ బెడ్‌లు, విద్యార్థుల ఆధార్ KYC, క్యాష్/UPI అద్దె రశీదులు, ఖర్చులు మరియు WhatsApp అద్దె రిమైండర్లను ఫోన్ నుండే సులభంగా నిర్వహించండి.
          </p>

          <div className="flex flex-wrap gap-3 pt-1">
            <Link to="/pilot" className="pg-btn-primary min-h-[44px] px-5 py-2.5 text-sm">
              <span>30 రోజుల ఉచిత పైలట్ ప్రారంభించండి</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              to="/te/tools/whatsapp-rent-reminder-generator"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              <MessageCircle className="h-4 w-4 text-[#10B981]" />
              <span>ఉచిత తెలుగు WhatsApp రిమైండర్ టూల్</span>
            </Link>
          </div>
        </header>

        <section className="grid gap-6 md:grid-cols-3">
          {[
            {
              title: 'లైవ్ ఫ్లోర్ & బెడ్ మ్యాప్',
              body: 'ఏ రూమ్‌లో ఎన్ని బెడ్లు ఖాళీగా ఉన్నాయో, ఎవరు ఖాళీ చేస్తున్నారో ఒక్క చూపులో తెలుసుకోండి.',
            },
            {
              title: 'UPI స్క్రీన్‌షాట్ & PDF రశీదులు',
              body: 'విద్యార్థులు అప్‌లోడ్ చేసిన UPI స్క్రీన్‌షాట్లను అప్రూవ్ చేసి తక్షణమే నంబర్‌తో కూడిన PDF రశీదు ఇవ్వండి.',
            },
            {
              title: 'సురక్షితమైన డేటా & డిజిటల్ లాగ్‌బుక్',
              body: 'పాత విద్యార్థుల వివరాలను డిజిటల్ లాగ్‌బుక్‌లో భద్రంగా దాచండి. ప్రస్తుత బెడ్ లెక్కలు గందరగోళం కావు.',
            },
          ].map((card) => (
            <div key={card.title} className="pg-card-static p-6">
              <CheckCircle2 className="h-6 w-6 text-emerald-600" />
              <h2 className="mt-3 font-display text-lg font-bold text-slate-900 dark:text-white">
                {card.title}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                {card.body}
              </p>
            </div>
          ))}
        </section>

        <section className="rounded-2xl bg-[#062822] p-6 text-white sm:p-8">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-300">
            <ShieldCheck className="h-4 w-4" />
            <span>సరళమైన ధర</span>
          </div>
          <h2 className="mt-2 font-display text-2xl font-bold">
            30 రోజుల ఉచిత ట్రయల్ · ఆపై ₹50/హాస్టల్ + ₹1/బెడ్ మాత్రమే
          </h2>
          <p className="mt-2 max-w-2xl text-sm text-emerald-100/85">
            గుంటూరు మరియు విజయవాడలోని మొదటి 15 హాస్టళ్లకు మా బృందం 30 నిమిషాల్లో ఉచితంగా పూర్తి డేటా సెటప్ చేస్తుంది.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link
              to="/pilot"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#10B981] px-5 py-2.5 text-sm font-bold text-[#062822] hover:bg-emerald-400"
            >
              <span>పైలట్‌లో చేరండి</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              to="/tools"
              className="inline-flex min-h-[44px] items-center rounded-xl border border-emerald-400/40 bg-[#065F46]/40 px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#065F46]"
            >
              ఉచిత టూల్స్ చూడండి
            </Link>
          </div>
        </section>

        <section className="space-y-4">
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            తరచుగా అడిగే ప్రశ్నలు (FAQ)
          </h2>
          <div className="divide-y divide-slate-200 rounded-2xl border border-slate-200/90 bg-white px-6 dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
            {TELUGU_FAQS.map((faq) => (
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
