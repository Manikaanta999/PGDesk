import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, FileCheck2, Lock, ShieldCheck, Users } from 'lucide-react';
import { PublicFooter } from '../components/public/PublicFooter';
import { PublicNavbar } from '../components/public/PublicNavbar';
import { SeoHead } from '../components/seo/SeoHead';

const SECURITY_PILLARS = [
  {
    icon: Lock,
    title: 'Your data is private and encrypted',
    body: 'Uploaded Aadhaar/ID copies, resident mobile numbers, and payment proof screenshots are encrypted server-side using AES-256 and delivered strictly via short-lived authorized links.',
  },
  {
    icon: Users,
    title: 'Private per-hostel & per-student isolation',
    body: 'Every hostel organization has its own isolated data workspace. Students see only their own room, rent bills, and receipts — never another resident or another hostel.',
  },
  {
    icon: ShieldCheck,
    title: 'Separate login for your warden',
    body: 'Invite branch wardens or managers under separate role-scoped logins so staff can handle daily beds and maintenance without exposing bank payout or deletion controls.',
  },
  {
    icon: FileCheck2,
    title: 'Consent, STOP opt-outs & audit logs',
    body: 'Residents stay in control of WhatsApp notifications (reply STOP anytime) and every important rent approval, edit, or move-out records an audit timestamp.',
  },
] as const;

export function SecurityPage() {
  return (
    <div className="min-h-screen bg-[#FAFCFB] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SeoHead
        title="Security & Data Privacy — PGMantra Hostel & PG Management Software"
        description="How PGMantra protects student ID proofs, mobile numbers, rent payment proofs, and owner workspaces with server-side AES-256 encryption and role-scoped access."
        canonicalPath="/security"
      />

      <PublicNavbar primaryCtaLabel="List Your Hostel" primaryCtaHref="/#request-demo" />

      <main className="mx-auto max-w-5xl px-4 py-12 sm:px-6 lg:px-8">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#065F46] hover:underline dark:text-emerald-400"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Home</span>
        </Link>

        <header className="mt-6 max-w-3xl">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-[#065F46] dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300">
            <Lock className="h-3.5 w-3.5" />
            <span>Your Data Is Private</span>
          </span>
          <h1 className="mt-3 font-display text-3xl font-extrabold text-slate-900 sm:text-4xl dark:text-white">
            Security, Encryption &amp; Student Privacy on PGMantra
          </h1>
          <p className="mt-3 text-base leading-relaxed text-slate-600 dark:text-slate-300">
            Hostel owners trust PGMantra with student ID details, mobile numbers, and rent ledgers. Here is exactly how your records stay protected.
          </p>
        </header>

        <section className="mt-10 grid gap-6 md:grid-cols-2">
          {SECURITY_PILLARS.map((pillar) => {
            const Icon = pillar.icon;
            return (
              <div key={pillar.title} className="pg-card-static p-6 sm:p-7">
                <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-[#065F46] text-white">
                  <Icon className="h-5 w-5" />
                </span>
                <h2 className="mt-4 font-display text-xl font-bold text-slate-900 dark:text-white">
                  {pillar.title}
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  {pillar.body}
                </p>
              </div>
            );
          })}
        </section>

        <section className="mt-10 rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="font-display text-xl font-bold text-slate-900 dark:text-white">
            Technical Safeguards Summary
          </h2>
          <ul className="mt-4 space-y-2.5 text-sm text-slate-700 dark:text-slate-300">
            <li>• Private KYC documents encrypted at rest (AES-256) with authenticated authorized access.</li>
            <li>• Strict multi-tenant isolation keyed by organization ID across APIs and exports.</li>
            <li>• Account login protection via email OTP / verification and rate-limited password reset.</li>
            <li>• Public hostel pages show only general room details, never private resident details.</li>
          </ul>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link to="/privacy" className="pg-btn-secondary min-h-[48px] px-5 py-2.5 text-sm">
              Read Full Privacy Policy
            </Link>
            <Link to="/#request-demo" className="pg-btn-primary min-h-[48px] px-5 py-2.5 text-sm">
              <span>Request Account</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}
