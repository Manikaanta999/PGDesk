import { useMemo, useState, type FormEvent } from 'react';
import { CheckCircle2, Handshake, MessageCircle, Wifi } from 'lucide-react';
import { PublicFooter } from '../components/public/PublicFooter';
import { PublicNavbar } from '../components/public/PublicNavbar';
import { SeoHead } from '../components/seo/SeoHead';
import { SUPPORT_CONTACT_CONFIG } from '../config/supportContact';
import { buildOrganizationJsonLd } from '../data/seoSchemas';
import { apiFetch } from '../lib/api';
import { formatTitleCase, isExternalMessagingDisabled } from '../lib/format';

export function PartnersPage() {
  const [partnerName, setPartnerName] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [serviceCategory, setServiceCategory] = useState('Wi-Fi / Broadband ISP');
  const [phone, setPhone] = useState('');
  const [city, setCity] = useState('Vijayawada');
  const [referralCode, setReferralCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [whatsappText, setWhatsappText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const jsonLd = useMemo(() => {
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/$/, '')
        : 'https://pgmantra.in';
    return [buildOrganizationJsonLd(origin)];
  }, []);

  const submitPartner = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    setWhatsappText(null);
    try {
      const cleanName = formatTitleCase(partnerName);
      const cleanBiz = businessName.trim();
      const cleanCity = formatTitleCase(city);
      const cleanRef = referralCode.trim();
      const res = await apiFetch<{ message: string }>('/api/public/demo-requests', {
        method: 'POST',
        body: JSON.stringify({
          contactName: cleanName,
          hostelName: `${cleanBiz} (${serviceCategory})`,
          city: cleanCity,
          phone,
          estimatedBedCount: 0,
          contactPreference: 'WHATSAPP',
          referralCode: cleanRef,
          message: `Vendor Partner category: ${serviceCategory}`,
          source: 'PARTNER_REFERRAL',
          consent: true,
        }),
      });
      setSuccessMsg(res.message);
      setWhatsappText(
        [
          `Hi PGMantra Partner Desk, I registered as a Vendor Partner.`,
          `Name: ${cleanName}`,
          `Business: ${cleanBiz} (${serviceCategory})`,
          `City: ${cleanCity}`,
          cleanRef ? `Preferred Vendor Code: ${cleanRef}` : '',
        ]
          .filter(Boolean)
          .join('\n')
      );
      setPartnerName('');
      setBusinessName('');
      setPhone('');
      setReferralCode('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to register partner inquiry.');
    } finally {
      setBusy(false);
    }
  };

  const inputClass =
    'mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white';

  return (
    <div className="min-h-screen bg-[#FAFCFB] text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <SeoHead
        title="Local Vendor Referral Program — PGMantra Hostel & PG Management Software"
        description="Wi-Fi providers, RO water suppliers, CCTV installers, mattress dealers, and catering vendors across AP & TS: partner with PGMantra Hostel & PG Management Software."
        canonicalPath="/partners"
        jsonLdId="pgmantra-partners-jsonld"
        jsonLd={jsonLd}
      />

      <PublicNavbar primaryCtaLabel="Free 30-Day Pilot" primaryCtaHref="/pilot" />

      <main className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="grid gap-10 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-6">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-[#065F46] dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300">
              <Handshake className="h-3.5 w-3.5 text-[#10B981]" />
              <span>AP &amp; Telangana Hostel Supplier Network</span>
            </span>

            <h1 className="font-display text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
              Vendor Referral Program for PGMantra Hostel &amp; PG Management Software
            </h1>

            <p className="text-base leading-relaxed text-slate-600 sm:text-lg dark:text-slate-300">
              Already servicing boys and girls hostels with commercial Wi-Fi, RO drinking water plants, CCTV cameras, hostel mattresses, or catering? Introduce PGMantra using your custom Referral / Vendor Code and earn recurring referral rewards when your hostel clients onboard.
            </p>

            <div className="grid gap-3 sm:grid-cols-2">
              {[
                'Wi-Fi & Fiber ISPs',
                'RO Water & Solar Suppliers',
                'CCTV & Biometric Installers',
                'Hostel Mattress & Catering Vendors',
              ].map((cat) => (
                <div key={cat} className="pg-card-static flex items-center gap-2.5 p-4 text-sm font-semibold">
                  <Wifi className="h-4 w-4 shrink-0 text-[#10B981]" />
                  <span>{cat}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-6">
            <section className="pg-card-static p-6 sm:p-8">
              <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
                Register as a Local Vendor Partner
              </h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                Get your personalized referral code for Guntur, Vijayawada, Tirupati, or Hyderabad hostels.
              </p>

              <form onSubmit={submitPartner} className="mt-6 space-y-4">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Your Full Name
                  <input
                    required
                    minLength={2}
                    maxLength={100}
                    placeholder="e.g., Ramesh Babu"
                    value={partnerName}
                    onChange={(e) => setPartnerName(e.target.value)}
                    className={inputClass}
                  />
                </label>

                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Business / Service Name
                  <input
                    required
                    minLength={2}
                    maxLength={100}
                    placeholder="e.g., Krishna Fiber & CCTV"
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    className={inputClass}
                  />
                </label>

                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Service Category
                    <select
                      value={serviceCategory}
                      onChange={(e) => setServiceCategory(e.target.value)}
                      className={inputClass}
                    >
                      <option value="Wi-Fi / Broadband ISP">Wi-Fi / Broadband ISP</option>
                      <option value="RO Water Supplier">RO Water Supplier</option>
                      <option value="CCTV & Security">CCTV &amp; Security</option>
                      <option value="Mattress & Furniture">Mattress &amp; Furniture</option>
                      <option value="Hostel Catering">Hostel Catering</option>
                      <option value="Other Hostel Vendor">Other Hostel Vendor</option>
                    </select>
                  </label>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Primary City
                    <input
                      required
                      minLength={2}
                      maxLength={100}
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className={inputClass}
                    />
                  </label>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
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
                    Preferred Referral Code (Optional)
                    <input
                      type="text"
                      maxLength={40}
                      placeholder="e.g., VJA-WIFI-07"
                      value={referralCode}
                      onChange={(e) => setReferralCode(e.target.value)}
                      className={inputClass}
                    />
                  </label>
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="pg-btn-primary min-h-[48px] w-full px-5 py-3 text-sm"
                >
                  {busy ? 'Submitting...' : 'Request Partner Referral Code'}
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
                  {whatsappText && !isExternalMessagingDisabled() && (
                    <a
                      href={
                        SUPPORT_CONTACT_CONFIG.phone.replace(/\D/g, '').length >= 10
                          ? `https://wa.me/91${SUPPORT_CONTACT_CONFIG.phone.replace(/\D/g, '').slice(-10)}?text=${encodeURIComponent(whatsappText)}`
                          : `https://wa.me/?text=${encodeURIComponent(whatsappText)}`
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B]"
                    >
                      <MessageCircle className="h-4 w-4" />
                      <span>Confirm Partner Request on WhatsApp</span>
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
