import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, BellRing, Check, MessageCircle, ShieldCheck, Wallet } from 'lucide-react';
import { PublicFooter } from '../components/public/PublicFooter';
import { PublicNavbar } from '../components/public/PublicNavbar';
import { SeoHead } from '../components/seo/SeoHead';

const TENANT_TEMPLATES = [
  {
    title: '1. Room Welcome Alert',
    preview:
      'Welcome to Sri Sai Hostel! Room 204 (Bed B) assigned from 01 Dec. Open your Resident Portal anytime to view your bills & menu.',
  },
  {
    title: '2. Polite Rent Reminder',
    preview:
      'Monthly rent invoice INV-26-048 of ₹6,500 is due on 05 Dec (Status: Upcoming). Upload UPI screenshot in portal or reply STOP to opt out.',
  },
  {
    title: '3. Paid & Balance Receipt',
    preview:
      'Payment confirmed: ₹6,500 received for INV-26-048. Remaining balance: ₹0. Download Receipt #RCPT-1042 in your portal.',
  },
  {
    title: '4. Maintenance & Complaint Update',
    preview:
      'Update from Sri Sai Hostel: Your Room 204 Wi-Fi repair request has been marked Resolved.',
  },
] as const;

export function WhatsappInfoPage() {
  return (
    <div className="min-h-screen bg-[#FAFCFB] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SeoHead
        title="Automated WhatsApp Rent Reminders & Receipts — PGMantra"
        description="See how PGMantra sends automated room welcome alerts, polite due-date rent reminders, payment receipts, and complaint updates with 150 free monthly messages per hostel."
        canonicalPath="/whatsapp"
      />

      <PublicNavbar primaryCtaLabel="Start Free" primaryCtaHref="/#request-demo" />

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
            <MessageCircle className="h-3.5 w-3.5" />
            <span>150 Free Monthly Messages · Resets 1st of Month (IST)</span>
          </span>
          <h1 className="mt-3 font-display text-3xl font-extrabold text-slate-900 sm:text-4xl dark:text-white">
            Automated WhatsApp Rent Reminders &amp; Receipts
          </h1>
          <p className="mt-3 text-base leading-relaxed text-slate-600 dark:text-slate-300">
            Stop calling every student one by one on the 5th of every month. PGMantra sends polite, clear WhatsApp alerts from the central PGMantra WhatsApp sender — zero Meta API setup required by you.
          </p>
        </header>

        <section className="mt-10 grid gap-6 md:grid-cols-2">
          {TENANT_TEMPLATES.map((item) => (
            <div key={item.title} className="pg-card-static overflow-hidden">
              <div className="border-b border-slate-100 bg-[#062822] px-5 py-3 text-sm font-bold text-white dark:border-slate-800">
                {item.title}
              </div>
              <div className="p-5">
                <p className="rounded-xl border border-slate-200 bg-[#FAFCFB] p-4 text-sm leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
                  {item.preview}
                </p>
              </div>
            </div>
          ))}
        </section>

        <section className="mt-10 grid gap-6 md:grid-cols-3">
          <div className="pg-card-static p-6">
            <BellRing className="h-6 w-6 text-[#065F46] dark:text-emerald-400" />
            <h2 className="mt-3 font-display text-lg font-bold text-slate-900 dark:text-white">
              150 Free Monthly Alerts
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              Every hostel organization includes 150 free monthly WhatsApp messages resetting on the 1st of each calendar month (IST).
            </p>
          </div>
          <div className="pg-card-static p-6">
            <Wallet className="h-6 w-6 text-[#065F46] dark:text-emerald-400" />
            <h2 className="mt-3 font-display text-lg font-bold text-slate-900 dark:text-white">
              Simple Wallet After 150
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              Extra rent reminder alerts cost about ₹0.118 per message (actual Meta utility rates may apply; preview cost upfront before sending campaigns).
            </p>
          </div>
          <div className="pg-card-static p-6">
            <ShieldCheck className="h-6 w-6 text-[#065F46] dark:text-emerald-400" />
            <h2 className="mt-3 font-display text-lg font-bold text-slate-900 dark:text-white">
              STOP Opt-Out Honored
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              Residents can reply STOP anytime to opt out, and delivery/read ticks stay clearly visible on your Rent &amp; Messages screen.
            </p>
          </div>
        </section>

        <div className="mt-10 flex flex-wrap gap-3">
          <Link to="/tools/whatsapp-rent-reminder-generator" className="pg-btn-secondary min-h-[48px] px-5 py-2.5 text-sm">
            Try Free WhatsApp Reminder Tool
          </Link>
          <Link to="/#request-demo" className="pg-btn-primary min-h-[48px] px-5 py-2.5 text-sm">
            <Check className="h-4 w-4" />
            <span>Start 30-Day Free Trial</span>
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </main>

      <PublicFooter />
    </div>
  );
}
