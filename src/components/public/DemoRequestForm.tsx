import { useEffect, useState, type FormEvent } from 'react';
import {
  Building2,
  Check,
  CheckCircle2,
  Layers,
  Mail,
  MessageCircle,
  Phone,
  Sparkles,
} from 'lucide-react';
import { SUPPORT_CONTACT_CONFIG } from '../../config/supportContact';
import { apiFetch } from '../../lib/api';
import { formatTitleCase, isExternalMessagingDisabled } from '../../lib/format';

interface DemoRequestFormProps {
  embeddedInSplit?: boolean;
  onSuccessMessage?: string;
}

type AccountTierOption = 'LISTING_ONLY' | 'LISTING_AND_SOFTWARE';

interface PublicListingOffer {
  showListingPricePublicly: boolean;
  listingMonthlyPricePaise: number | null;
}

const CONTACT_OPTIONS = [
  { value: 'WHATSAPP', label: 'WhatsApp', icon: MessageCircle },
  { value: 'PHONE', label: 'Phone', icon: Phone },
  { value: 'EMAIL', label: 'Email', icon: Mail },
] as const;

const BED_SIZE_OPTIONS = [
  { label: '1–30 Beds', value: '25' },
  { label: '31–75 Beds', value: '60' },
  { label: '76–150 Beds', value: '120' },
  { label: '150+ Beds', value: '200' },
] as const;

const LISTING_ONLY_FEATURES = [
  'Appear in "Hostels Near Me" student location searches',
  '2 free student leads/month (all leads free right now during launch)',
  'Extra leads anytime at ₹100 for 5 leads (₹20/lead) with zero lock-in',
  'Publish hostel photos, video, sharing rents, landmarks & reviews',
] as const;

const SOFTWARE_FULL_FEATURES = [
  'Free Hostel Listing & Student Leads (Included Free)',
  'Digital Floor, Room & Vacant Bed Map',
  'Automated WhatsApp Rent Reminders & Receipts (150 free/mo)',
  'UPI Proof Verification, Expenses & Student Portal Badges',
] as const;

export function DemoRequestForm({ embeddedInSplit = false }: DemoRequestFormProps) {
  const [accountTier, setAccountTier] = useState<AccountTierOption>('LISTING_AND_SOFTWARE');
  const [listingOffer, setListingOffer] = useState<PublicListingOffer>({
    showListingPricePublicly: false,
    listingMonthlyPricePaise: null,
  });
  const [form, setForm] = useState({
    phone: '',
    contactName: '',
    hostelName: '',
    city: '',
    email: '',
    estimatedBedCount: '',
    contactPreference: 'WHATSAPP',
    currentManagementMethod: '',
    referralCode: '',
    message: '',
    consent: false,
    website: '',
  });
  const [moreDetailsOpen, setMoreDetailsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [submittedWhatsappText, setSubmittedWhatsappText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiFetch<PublicListingOffer>('/api/public/listing-offer')
      .then((res) => {
        if (active && res && typeof res.showListingPricePublicly === 'boolean') {
          setListingOffer({
            showListingPricePublicly: res.showListingPricePublicly,
            listingMonthlyPricePaise:
              typeof res.listingMonthlyPricePaise === 'number'
                ? res.listingMonthlyPricePaise
                : null,
          });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const update = (key: keyof typeof form, value: string | boolean) =>
    setForm((current) => ({ ...current, [key]: value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!form.consent) {
      setError('Please tick the box to allow PGMantra to send your account activation link.');
      return;
    }
    const cleanHostel = form.hostelName.trim();
    const cleanCity = form.city.trim();
    if (cleanHostel.length < 2 || cleanCity.length < 2) {
      setError('Please enter both your hostel name and city (at least 2 characters each).');
      return;
    }
    setBusy(true);
    setMessage(null);
    setSubmittedWhatsappText(null);
    setError(null);
    try {
      const response = await apiFetch<{ message: string }>('/api/public/demo-requests', {
        method: 'POST',
        body: JSON.stringify({
          phone: form.phone,
          contactName: formatTitleCase(form.contactName),
          hostelName: cleanHostel,
          city: formatTitleCase(cleanCity),
          email: form.email,
          contactPreference: form.contactPreference,
          currentManagementMethod: form.currentManagementMethod,
          message: form.message,
          estimatedBedCount: Number(form.estimatedBedCount || 0),
          referralCode: form.referralCode.trim(),
          requestedAccountTier: accountTier,
          website: form.website,
          source: 'PUBLIC_DEMO_FORM',
        }),
      });
      setMessage(
        response.message ||
          'Account request received! Once approved, you will receive your email activation link and WhatsApp confirmation.'
      );
      const summaryLines = [
        `Hi PGMantra team, I submitted a ${accountTier === 'LISTING_ONLY' ? 'Hostel Listing Only' : 'Listing + Full Software'} account request.`,
        `Owner: ${formatTitleCase(form.contactName)}`,
        `Hostel: ${cleanHostel}, ${formatTitleCase(cleanCity)}`,
        form.estimatedBedCount ? `Beds: ${form.estimatedBedCount}` : '',
        form.referralCode.trim() ? `Referral Code: ${form.referralCode.trim()}` : '',
      ].filter(Boolean);
      setSubmittedWhatsappText(summaryLines.join('\n'));
      setForm({
        phone: '',
        contactName: '',
        hostelName: '',
        city: '',
        email: '',
        estimatedBedCount: '',
        contactPreference: 'WHATSAPP',
        currentManagementMethod: '',
        referralCode: '',
        message: '',
        consent: false,
        website: '',
      });
      setMoreDetailsOpen(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Account request could not be sent. Please try again.'
      );
    } finally {
      setBusy(false);
    }
  };

  const input =
    'mt-1.5 min-h-[46px] w-full rounded-xl border border-slate-300 bg-[#FAFCFB] px-3.5 py-2.5 text-sm text-slate-900 transition-colors placeholder:text-slate-400 focus:border-[#065F46] focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 dark:border-slate-800 dark:bg-[#050A14] dark:text-white dark:focus:border-emerald-500';

  const listingPriceFormatted =
    listingOffer.showListingPricePublicly &&
    listingOffer.listingMonthlyPricePaise !== null &&
    listingOffer.listingMonthlyPricePaise > 0
      ? `₹${Math.round(listingOffer.listingMonthlyPricePaise / 100)}/mo`
      : null;

  return (
    <section
      id="demo"
      className={
        embeddedInSplit
          ? 'scroll-mt-24 bg-white p-6 sm:p-8 lg:p-10 dark:bg-[#080F1E]'
          : 'scroll-mt-24 rounded-2xl border border-slate-200/90 bg-white p-6 shadow-[0_2px_12px_-2px_rgba(6,95,70,0.06)] sm:p-9 dark:border-slate-800/90 dark:bg-[#080F1E]'
      }
    >
      <div className={embeddedInSplit ? '' : 'mx-auto max-w-3xl'}>
        <div className={embeddedInSplit ? '' : 'text-center'}>
          <p className="text-xs font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-400">
            Owner Onboarding · Fast Approval
          </p>
          <h2 className="mt-1 font-display text-2xl font-bold text-slate-900 sm:text-3xl dark:text-white">
            Request Account &amp; List Your Hostel
          </h2>
          <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-300">
            Start by getting student leads or launch the complete hostel software—your listing is{' '}
            <strong className="font-semibold text-[#065F46] dark:text-emerald-300">included free</strong> with Software.
          </p>
        </div>

        <form onSubmit={submit} className="mt-5 grid gap-3.5 sm:grid-cols-2">
          <label className="block text-xs font-semibold text-slate-800 dark:text-slate-200">
            Hostel Name
            <input
              required
              minLength={2}
              maxLength={120}
              placeholder="e.g., Sri Sai Boys Hostel"
              value={form.hostelName}
              onChange={(e) => update('hostelName', e.target.value)}
              className={input}
            />
          </label>
          <label className="block text-xs font-semibold text-slate-800 dark:text-slate-200">
            City
            <input
              required
              minLength={2}
              maxLength={100}
              placeholder="e.g., Guntur or Vijayawada"
              value={form.city}
              onChange={(e) => update('city', e.target.value)}
              className={input}
            />
          </label>
          <label className="block text-xs font-semibold text-slate-800 dark:text-slate-200">
            Owner / Manager Name
            <input
              required
              minLength={2}
              maxLength={100}
              autoComplete="name"
              placeholder="Full name"
              value={form.contactName}
              onChange={(e) => update('contactName', e.target.value)}
              className={input}
            />
          </label>
          <label className="block text-xs font-semibold text-slate-800 dark:text-slate-200">
            10-digit WhatsApp mobile number
            <input
              required
              type="tel"
              inputMode="numeric"
              autoComplete="tel"
              pattern="[0-9]{10}"
              maxLength={10}
              value={form.phone}
              onChange={(e) => update('phone', e.target.value)}
              className={input}
              placeholder="9876543210"
            />
          </label>

          {/* Two-Tier Interactive Account Selection */}
          <div className="sm:col-span-2 pt-1">
            <span className="block text-xs font-semibold text-slate-800 dark:text-slate-200">
              Choose Your Account Plan
            </span>
            <div
              role="group"
              aria-label="Account plan tier"
              className="mt-2 grid gap-3 sm:grid-cols-2"
            >
              <button
                type="button"
                aria-pressed={accountTier === 'LISTING_ONLY'}
                onClick={() => setAccountTier('LISTING_ONLY')}
                className={`flex flex-col items-start rounded-2xl border p-4 text-left transition-all ${
                  accountTier === 'LISTING_ONLY'
                    ? 'border-[#065F46] bg-emerald-50/70 ring-2 ring-[#065F46]/25 dark:border-emerald-400 dark:bg-emerald-950/35 dark:ring-emerald-400/20'
                    : 'border-slate-200 bg-[#FAFCFB] hover:border-slate-300 dark:border-slate-800 dark:bg-[#050A14] dark:hover:border-slate-700'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-display text-sm font-bold text-slate-900 dark:text-white">
                    <Building2 className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
                    <span>Listing Only</span>
                  </span>
                  {listingPriceFormatted ? (
                    <span className="rounded-full bg-slate-200/80 px-2.5 py-0.5 font-mono text-[11px] font-bold text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                      {listingPriceFormatted}
                    </span>
                  ) : (
                    <span className="rounded-full bg-slate-200/80 px-2 py-0.5 text-[10px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      Lead Generation
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                  Best if you just want student enquiries without management tools yet.
                </p>
                {accountTier === 'LISTING_ONLY' && (
                  <ul className="mt-3 space-y-1.5 border-t border-emerald-200/70 pt-2.5 text-[11px] font-medium text-slate-700 dark:border-emerald-900/50 dark:text-slate-200">
                    {LISTING_ONLY_FEATURES.map((feat) => (
                      <li key={feat} className="flex items-start gap-1.5">
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#065F46] dark:text-emerald-400" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </button>

              <button
                type="button"
                aria-pressed={accountTier === 'LISTING_AND_SOFTWARE'}
                onClick={() => setAccountTier('LISTING_AND_SOFTWARE')}
                className={`flex flex-col items-start rounded-2xl border p-4 text-left transition-all ${
                  accountTier === 'LISTING_AND_SOFTWARE'
                    ? 'border-[#065F46] bg-emerald-50/80 ring-2 ring-[#065F46]/25 dark:border-emerald-400 dark:bg-emerald-950/45 dark:ring-emerald-400/20'
                    : 'border-slate-200 bg-[#FAFCFB] hover:border-slate-300 dark:border-slate-800 dark:bg-[#050A14] dark:hover:border-slate-700'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-display text-sm font-bold text-slate-900 dark:text-white">
                    <Layers className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
                    <span>Listing + Software</span>
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#065F46] px-2.5 py-0.5 text-[10px] font-bold text-white dark:bg-emerald-500 dark:text-slate-950">
                    <Sparkles className="h-3 w-3" />
                    Best Value
                  </span>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                  30-Day Free Trial, then ₹50/hostel + ₹1/occupied bed (Hostel Listing included free).
                </p>
                {accountTier === 'LISTING_AND_SOFTWARE' && (
                  <ul className="mt-3 space-y-1.5 border-t border-emerald-200/70 pt-2.5 text-[11px] font-medium text-slate-800 dark:border-emerald-900/50 dark:text-emerald-100">
                    {SOFTWARE_FULL_FEATURES.map((feat) => (
                      <li key={feat} className="flex items-start gap-1.5">
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#065F46] dark:text-emerald-400" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </button>
            </div>
          </div>

          <div className="block text-xs font-semibold text-slate-800 sm:col-span-2 dark:text-slate-200">
            <span>Hostel Size (Beds)</span>
            <div
              role="group"
              aria-label="Hostel beds size selector"
              className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-4"
            >
              {BED_SIZE_OPTIONS.map((opt) => {
                const active = form.estimatedBedCount === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => update('estimatedBedCount', active ? '' : opt.value)}
                    className={`min-h-[44px] rounded-xl border px-2.5 py-2 text-xs font-semibold transition-colors ${
                      active
                        ? 'border-[#065F46] bg-[#065F46] text-white'
                        : 'border-slate-300 bg-[#FAFCFB] text-slate-700 hover:border-[#065F46] hover:text-[#065F46] dark:border-slate-800 dark:bg-[#050A14] dark:text-slate-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="sm:col-span-2">
            <button
              type="button"
              aria-expanded={moreDetailsOpen}
              aria-controls="demo-optional-details"
              onClick={() => setMoreDetailsOpen((open) => !open)}
              className="min-h-[40px] text-sm font-semibold text-[#065F46] underline decoration-emerald-400 underline-offset-4 hover:text-[#064E3B] dark:text-emerald-300"
            >
              {moreDetailsOpen ? 'Hide optional details' : 'Add more details (optional)'}
            </button>
            <div
              id="demo-optional-details"
              className={`mt-4 gap-4 sm:grid-cols-2 ${moreDetailsOpen ? 'grid' : 'hidden'}`}
            >
              <label className="block text-xs font-semibold text-slate-800 dark:text-slate-200">
                Email address (for activation link)
                <input
                  type="email"
                  maxLength={254}
                  autoComplete="email"
                  placeholder="owner@example.com"
                  value={form.email}
                  onChange={(e) => update('email', e.target.value)}
                  className={input}
                />
              </label>
              <label className="block text-xs font-semibold text-slate-800 dark:text-slate-200">
                Approximate number of beds
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={100000}
                  step={1}
                  placeholder="e.g., 60"
                  value={form.estimatedBedCount}
                  onChange={(e) => update('estimatedBedCount', e.target.value)}
                  className={input}
                />
              </label>
              <div className="sm:col-span-2">
                <span className="block text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Preferred contact method
                </span>
                <div
                  role="group"
                  aria-label="Preferred contact method"
                  className="mt-1.5 grid grid-cols-3 gap-2 rounded-xl border border-slate-200 bg-[#F8FAFC] p-1 dark:border-slate-800 dark:bg-[#050A14]"
                >
                  {CONTACT_OPTIONS.map((option) => {
                    const Icon = option.icon;
                    const active = form.contactPreference === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => update('contactPreference', option.value)}
                        className={`inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors ${
                          active
                            ? 'bg-[#065F46] text-white'
                            : 'text-slate-700 hover:bg-white hover:text-slate-900 dark:text-slate-200 dark:hover:bg-slate-900'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        <span>{option.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className="block text-xs font-semibold text-slate-800 dark:text-slate-200">
                Current Management Method
                <select
                  value={form.currentManagementMethod}
                  onChange={(e) => update('currentManagementMethod', e.target.value)}
                  className={input}
                >
                  <option value="">Select current method (optional)</option>
                  <option value="Registers / Notebooks">Registers / Notebooks</option>
                  <option value="Excel / Google Sheets">Excel / Google Sheets</option>
                  <option value="WhatsApp + Manual UPI">WhatsApp + Manual UPI</option>
                  <option value="Another Software">Another Software</option>
                  <option value="New Hostel">Launching a New Hostel</option>
                </select>
              </label>

              <label className="block text-xs font-semibold text-slate-800 dark:text-slate-200">
                Referral / Partner Code (optional)
                <input
                  type="text"
                  maxLength={40}
                  placeholder="e.g., GNT-WIFI-01"
                  value={form.referralCode}
                  onChange={(e) => update('referralCode', e.target.value)}
                  className={input}
                />
              </label>

              <label className="block text-xs font-semibold text-slate-800 sm:col-span-2 dark:text-slate-200">
                Message or Questions
                <textarea
                  rows={2}
                  maxLength={500}
                  placeholder="Share preferred call time or hostel details..."
                  value={form.message}
                  onChange={(e) => update('message', e.target.value)}
                  className={`${input} min-h-[72px]`}
                />
              </label>
            </div>
          </div>

          <label className="flex cursor-pointer items-start gap-3 text-xs leading-relaxed text-slate-700 sm:col-span-2 dark:text-slate-200">
            <input
              type="checkbox"
              checked={form.consent}
              onChange={(e) => update('consent', e.target.checked)}
              className="mt-0.5 h-5 w-5 shrink-0 rounded border-slate-400 text-[#065F46] focus:ring-[#065F46]"
            />
            <span>
              I agree to be contacted by PGMantra regarding account activation and hostel listing setup.
            </span>
          </label>

          <input
            tabIndex={-1}
            autoComplete="off"
            aria-hidden="true"
            value={form.website}
            onChange={(e) => update('website', e.target.value)}
            className="absolute -left-[10000px] h-px w-px"
          />

          <div className="sm:col-span-2 pt-1">
            <button
              type="submit"
              disabled={busy}
              className="pg-btn-primary min-h-[52px] w-full px-5 py-3 text-sm font-bold text-white"
            >
              {busy
                ? 'Sending Account Request...'
                : accountTier === 'LISTING_ONLY'
                  ? 'Request Listing Account'
                  : 'Request Listing + Software Account'}
            </button>
            <p className="mt-2 text-center text-xs text-slate-600 dark:text-slate-400">
              Admin reviews &amp; sends your email activation link · WhatsApp support 9 AM – 8 PM IST.
            </p>
          </div>
        </form>

        {message && (
          <div
            role="status"
            className="mt-4 space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-950 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
          >
            <p className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[#065F46] dark:text-emerald-400" />
              <span>{message}</span>
            </p>
            {submittedWhatsappText && !isExternalMessagingDisabled() && (
              <a
                href={
                  SUPPORT_CONTACT_CONFIG.phone.replace(/\D/g, '').length >= 10
                    ? `https://wa.me/91${SUPPORT_CONTACT_CONFIG.phone.replace(/\D/g, '').slice(-10)}?text=${encodeURIComponent(submittedWhatsappText)}`
                    : `https://wa.me/?text=${encodeURIComponent(submittedWhatsappText)}`
                }
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#064E3B]"
              >
                <MessageCircle className="h-3.5 w-3.5" />
                <span>Message Us on WhatsApp Now</span>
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
      </div>
    </section>
  );
}

export const RequestAccountForm = DemoRequestForm;
