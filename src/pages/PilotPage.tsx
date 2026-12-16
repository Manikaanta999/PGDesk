import { useMemo, useState, type FormEvent } from 'react';
import { CheckCircle2, Clock, MessageCircle, ShieldCheck, Sparkles } from 'lucide-react';
import { PublicFooter } from '../components/public/PublicFooter';
import { PublicNavbar } from '../components/public/PublicNavbar';
import { SeoHead } from '../components/seo/SeoHead';
import { SUPPORT_CONTACT_CONFIG } from '../config/supportContact';
import {
  buildFaqPageJsonLd,
  buildOrganizationJsonLd,
  buildSoftwareApplicationJsonLd,
  type FaqEntry,
} from '../data/seoSchemas';
import { apiFetch } from '../lib/api';
import { formatTitleCase, isExternalMessagingDisabled } from '../lib/format';

const PILOT_FAQS: readonly FaqEntry[] = [
  {
    q: 'What is included in the First 15 Hostels Guntur & Vijayawada Free Pilot?',
    a: 'You receive 30 days free access to PGMantra Hostel & PG Management Software plus done-for-you onboarding: our team imports your floors, rooms, rent structure, and current residents in 30 minutes.',
  },
  {
    q: 'Do I have to enter a credit card or commit long term?',
    a: 'No card or deposit is required. Test live rent receipts, UPI proof approvals, and WhatsApp alerts with your real rooms first.',
  },
  {
    q: 'How does pricing work after the 30-day free pilot?',
    a: 'Launch customers lock in ₹50 per hostel plus ₹1 per occupied bed per month (minimum ₹99/month).',
  },
];

export function PilotPage() {
  const [contactName, setContactName] = useState('');
  const [phone, setPhone] = useState('');
  const [hostelName, setHostelName] = useState('');
  const [city, setCity] = useState('Vijayawada');
  const [estimatedBedCount, setEstimatedBedCount] = useState('60');
  const [referralCode, setReferralCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [whatsappConfirmText, setWhatsappConfirmText] = useState<string | null>(null);

  const jsonLd = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/$/, '')
        : 'https://pgmantra.in';
    return [
      buildOrganizationJsonLd(origin),
      buildSoftwareApplicationJsonLd(origin),
      buildFaqPageJsonLd(PILOT_FAQS),
    ];
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    setWhatsappConfirmText(null);
    try {
      const cleanName = formatTitleCase(contactName);
      const cleanHostel = hostelName.trim();
      const cleanCity = formatTitleCase(city);
      const cleanRef = referralCode.trim();
      const response = await apiFetch<{ message: string }>('/api/public/demo-requests', {
        method: 'POST',
        body: JSON.stringify({
          contactName: cleanName,
          phone,
          hostelName: cleanHostel,
          city: cleanCity,
          estimatedBedCount: Number(estimatedBedCount) || 0,
          contactPreference: 'WHATSAPP',
          referralCode: cleanRef,
          source: 'PILOT_PAGE',
          consent: true,
        }),
      });
      setSuccessMsg(response.message);
      setWhatsappConfirmText(
        [
          `Hi PGMantra Team, I applied for the Free Setup + 30-Day Pilot.`,
          `Owner: ${cleanName}`,
          `Hostel: ${cleanHostel} (${cleanCity})`,
          `Beds: ${estimatedBedCount || 'N/A'}`,
          cleanRef ? `Referral Code: ${cleanRef}` : '',
        ]
          .filter(Boolean)
          .join('\n')
      );
      setContactName('');
      setPhone('');
      setHostelName('');
      setReferralCode('');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to submit pilot application right now.'
      );
    } finally {
      setBusy(false);
    }
  };

  const inputClass =
    'mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white';

  return (
    <div className="min-h-screen bg-[#FAFCFB] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SeoHead
        title="Free 30-Day Pilot — PGMantra Hostel & PG Management Software"
        description="Free Setup + 30-Day Pilot for the First 15 Hostels in Guntur & Vijayawada. We import all your tenants and rooms in 30 minutes."
        canonicalPath="/pilot"
        jsonLdId="pgmantra-pilot-jsonld"
        jsonLd={jsonLd}
      />

      <PublicNavbar primaryCtaLabel="Tools Hub" primaryCtaHref="/tools" />

      <main className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="grid gap-10 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-6">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-[#065F46] dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300">
              <Sparkles className="h-3.5 w-3.5 text-[#10B981]" />
              <span>Limited Priority Cohort · First 15 Hostels</span>
            </span>

            <h1 className="font-display text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
              Free Setup + 30-Day Pilot for the First 15 Hostels in Guntur &amp; Vijayawada — Hostel &amp; PG Management Software
            </h1>

            <p className="text-base leading-relaxed text-slate-600 sm:text-lg dark:text-slate-300">
              <strong className="text-slate-900 dark:text-white">
                We Import All Your Tenants in 30 Minutes.
              </strong>{' '}
              Share your existing room notebook or spreadsheet — our team sets up your floors, bed rents, UPI instructions, and WhatsApp reminder templates so your hostel goes digital on day one.
            </p>

            <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              {[
                { icon: Clock, text: 'Full room & tenant data migration done in 30 minutes' },
                { icon: ShieldCheck, text: 'Server-encrypted KYC storage & isolated hostel data' },
                { icon: CheckCircle2, text: 'Lock Launch pricing of ₹50/hostel + ₹1/bed after trial' },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <div key={item.text} className="flex items-center gap-3 text-sm font-medium text-slate-800 dark:text-slate-200">
                    <Icon className="h-5 w-5 shrink-0 text-[#10B981]" />
                    <span>{item.text}</span>
                  </div>
                );
              })}
            </div>

            <div className="space-y-3 pt-2">
              <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                Pilot Program Questions
              </h2>
              <div className="divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white px-5 dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
                {PILOT_FAQS.map((faq) => (
                  <div key={faq.q} className="py-3.5">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">{faq.q}</h3>
                    <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                      {faq.a}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="lg:col-span-6">
            <section className="pg-card-static p-6 sm:p-8">
              <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
                Claim Your 30-Day Free Setup Slot
              </h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                Takes 30 seconds. We call or message you on WhatsApp to start onboarding.
              </p>

              <form onSubmit={handleSubmit} className="mt-6 space-y-4">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Owner Name
                  <input
                    required
                    minLength={2}
                    maxLength={100}
                    placeholder="e.g., Srinivasa Rao"
                    value={contactName}
                    onChange={(e) => setContactName(e.target.value)}
                    className={inputClass}
                  />
                </label>

                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  10-Digit WhatsApp Number
                  <input
                    required
                    type="tel"
                    inputMode="numeric"
                    pattern="[0-9]{10}"
                    maxLength={10}
                    placeholder="9876543210"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className={inputClass}
                  />
                </label>

                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Hostel / PG Name
                  <input
                    required
                    minLength={2}
                    maxLength={120}
                    placeholder="e.g., Sri Venkateswara Boys Hostel"
                    value={hostelName}
                    onChange={(e) => setHostelName(e.target.value)}
                    className={inputClass}
                  />
                </label>

                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    City
                    <input
                      required
                      minLength={2}
                      maxLength={100}
                      placeholder="Guntur or Vijayawada"
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className={inputClass}
                    />
                  </label>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Total Beds
                    <input
                      required
                      type="number"
                      min={1}
                      max={10000}
                      placeholder="60"
                      value={estimatedBedCount}
                      onChange={(e) => setEstimatedBedCount(e.target.value)}
                      className={inputClass}
                    />
                  </label>
                </div>

                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Referral / Vendor Code (Optional)
                  <input
                    type="text"
                    maxLength={40}
                    placeholder="e.g., GNT-WIFI-01"
                    value={referralCode}
                    onChange={(e) => setReferralCode(e.target.value)}
                    className={inputClass}
                  />
                </label>

                <button
                  type="submit"
                  disabled={busy}
                  className="pg-btn-primary min-h-[48px] w-full px-5 py-3 text-sm"
                >
                  {busy ? 'Reserving Slot...' : 'Book Free 30-Minute Tenant Import'}
                </button>
              </form>

              {successMsg && (
                <div
                  role="status"
                  className="mt-4 space-y-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-medium text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
                >
                  <p className="flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                    <span>{successMsg}</span>
                  </p>
                  {whatsappConfirmText && !isExternalMessagingDisabled() && (
                    <a
                      href={
                        SUPPORT_CONTACT_CONFIG.phone.replace(/\D/g, '').length >= 10
                          ? `https://wa.me/91${SUPPORT_CONTACT_CONFIG.phone.replace(/\D/g, '').slice(-10)}?text=${encodeURIComponent(whatsappConfirmText)}`
                          : `https://wa.me/?text=${encodeURIComponent(whatsappConfirmText)}`
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B]"
                    >
                      <MessageCircle className="h-4 w-4" />
                      <span>Confirm Slot on WhatsApp</span>
                    </a>
                  )}
                </div>
              )}

              {error && (
                <p
                  role="alert"
                  className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200"
                >
                  {error}
                </p>
              )}
            </section>
          </div>
        </div>
      </main>

      <PublicFooter />
    </div>
  );
}
