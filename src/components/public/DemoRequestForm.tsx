import { useState, type FormEvent } from 'react';
import { CheckCircle2, Mail, MessageCircle, Phone } from 'lucide-react';
import { SUPPORT_CONTACT_CONFIG } from '../../config/supportContact';
import { apiFetch } from '../../lib/api';
import { formatTitleCase, isExternalMessagingDisabled } from '../../lib/format';

interface DemoRequestFormProps {
  embeddedInSplit?: boolean;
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

export function DemoRequestForm({ embeddedInSplit = false }: DemoRequestFormProps) {
  const [form, setForm] = useState({
    hostelDetails: '',
    contactName: '',
    email: '',
    phone: '',
    estimatedBedCount: '',
    contactPreference: 'WHATSAPP',
    currentManagementMethod: '',
    referralCode: '',
    message: '',
    consent: true,
    website: '',
  });
  const [moreDetailsOpen, setMoreDetailsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [submittedWhatsappText, setSubmittedWhatsappText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const update = (key: keyof typeof form, value: string | boolean) =>
    setForm((current) => ({ ...current, [key]: value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!form.consent) {
      setError('Please agree to allow PGMantra to contact you about onboarding.');
      return;
    }
    const [hostelName, ...cityParts] = form.hostelDetails.split(',').map((part) => part.trim());
    const city = cityParts.join(', ');
    if (hostelName.length < 2 || city.length < 2) {
      setError('Enter both hostel name and city (at least 2 characters each), separated by a comma.');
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
          ...form,
          contactName: formatTitleCase(form.contactName),
          hostelName,
          city: formatTitleCase(city),
          estimatedBedCount: Number(form.estimatedBedCount),
          referralCode: form.referralCode.trim(),
          source: 'PUBLIC_DEMO_FORM',
        }),
      });
      setMessage(response.message);
      const summaryLines = [
        `Hi PGMantra team, I just submitted an onboarding demo request.`,
        `Owner: ${formatTitleCase(form.contactName)}`,
        `Hostel: ${hostelName}, ${formatTitleCase(city)}`,
        form.estimatedBedCount ? `Beds: ${form.estimatedBedCount}` : '',
        form.referralCode.trim() ? `Referral Code: ${form.referralCode.trim()}` : '',
      ].filter(Boolean);
      setSubmittedWhatsappText(summaryLines.join('\n'));
      setForm({
        hostelDetails: '',
        contactName: '',
        email: '',
        phone: '',
        estimatedBedCount: '',
        contactPreference: 'WHATSAPP',
        currentManagementMethod: '',
        referralCode: '',
        message: '',
        consent: true,
        website: '',
      });
      setMoreDetailsOpen(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Request could not be sent. Please try again.'
      );
    } finally {
      setBusy(false);
    }
  };

  const input =
    'mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3.5 py-2.5 text-sm text-slate-900 transition-colors placeholder:text-slate-400 focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white dark:focus:border-emerald-500';

  return (
    <section
      id="demo"
      className={
        embeddedInSplit
          ? 'scroll-mt-24 bg-white p-6 sm:p-8 lg:p-10 dark:bg-slate-900'
          : 'scroll-mt-24 rounded-2xl border border-slate-200/90 bg-white p-6 shadow-[0_2px_12px_-2px_rgba(6,95,70,0.06)] sm:p-9 dark:border-slate-800 dark:bg-slate-900'
      }
    >
      <div className={embeddedInSplit ? '' : 'mx-auto max-w-3xl'}>
        <div className={embeddedInSplit ? '' : 'text-center'}>
          <p className="text-xs font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-400">
            Free Onboarding Walkthrough
          </p>
          <h2 className="mt-1.5 font-display text-2xl font-bold text-slate-900 sm:text-3xl dark:text-white">
            Request a PGMantra Demo
          </h2>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            Share your hostel details. We will configure your owner account or give you a quick walkthrough.
          </p>
        </div>

        <form onSubmit={submit} className="mt-6 grid gap-4 sm:grid-cols-2">
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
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
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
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
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
            Hostel Name &amp; City
            <input
              required
              minLength={4}
              maxLength={220}
              placeholder="e.g., Sri Sai Boys Hostel, Guntur"
              value={form.hostelDetails}
              onChange={(e) => update('hostelDetails', e.target.value)}
              className={input}
            />
            <span className="mt-1 block font-normal text-slate-500 dark:text-slate-400">
              Enter hostel name, comma, then city.
            </span>
          </label>
          <div className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
            <span>Hostel Size (Beds / Rooms)</span>
            <div
              role="group"
              aria-label="Hostel beds size selector"
              className="mt-1.5 grid grid-cols-2 gap-2"
            >
              {BED_SIZE_OPTIONS.map((opt) => {
                const active = form.estimatedBedCount === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => update('estimatedBedCount', active ? '' : opt.value)}
                    className={`min-h-[40px] rounded-xl border px-2.5 py-2 text-xs font-semibold transition-all ${
                      active
                        ? 'border-[#065F46] bg-[#065F46] text-white shadow-2xs'
                        : 'border-slate-200 bg-[#FAFCFB] text-slate-700 hover:border-emerald-500/50 hover:text-[#065F46] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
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
              className="text-sm font-semibold text-emerald-800 underline decoration-emerald-300 underline-offset-4 hover:text-emerald-700 dark:text-emerald-300"
            >
              {moreDetailsOpen ? 'Hide optional details' : 'Add more details (optional)'}
            </button>
            <div
              id="demo-optional-details"
              className={`mt-4 gap-4 sm:grid-cols-2 ${moreDetailsOpen ? 'grid' : 'hidden'}`}
            >
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Email address (optional)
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
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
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
                  <span className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Preferred contact method
                  </span>
                  <div
                    role="group"
                    aria-label="Preferred contact method"
                    className="mt-1.5 grid grid-cols-3 gap-2 rounded-xl border border-slate-200 bg-[#F8FAFC] p-1 dark:border-slate-700 dark:bg-slate-950"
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
                          className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-all ${
                            active
                              ? 'bg-emerald-600 text-white shadow-sm'
                              : 'text-slate-600 hover:bg-white hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-900'
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5" />
                          <span>{option.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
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

                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Referral / Vendor Code (optional)
                  <input
                    type="text"
                    maxLength={40}
                    placeholder="e.g., GNT-WIFI-01"
                    value={form.referralCode}
                    onChange={(e) => update('referralCode', e.target.value)}
                    className={input}
                  />
                </label>

                <label className="block text-xs font-semibold text-slate-700 sm:col-span-2 dark:text-slate-200">
                  Message or Requirements
                  <textarea
                    rows={2}
                    maxLength={500}
                    placeholder="Share timing preference, number of hostels, or migration questions..."
                    value={form.message}
                    onChange={(e) => update('message', e.target.value)}
                    className={`${input} min-h-[72px]`}
                  />
                </label>
            </div>
          </div>

          <label className="flex items-start gap-2.5 text-xs text-slate-600 sm:col-span-2 dark:text-slate-300">
            <input
              type="checkbox"
              checked={form.consent}
              onChange={(e) => update('consent', e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
            />
            <span>
              I agree to be contacted by PGMantra regarding hostel onboarding via phone, WhatsApp, or email.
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
              className="pg-btn-primary min-h-[48px] w-full px-5 py-3 text-sm"
            >
              {busy ? 'Sending Request...' : 'Request Free Demo & Onboarding'}
            </button>
          </div>
        </form>

        {message && (
          <div
            role="status"
            className="mt-4 space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
          >
            <p className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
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
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#065F46] px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#064E3B]"
              >
                <MessageCircle className="h-3.5 w-3.5" />
                <span>Confirm on WhatsApp Now</span>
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
