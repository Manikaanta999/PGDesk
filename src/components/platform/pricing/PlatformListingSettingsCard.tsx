import { FormEvent, useEffect, useState } from 'react';
import { Eye, EyeOff, Lock, MapPin, Save, Unlock } from 'lucide-react';
import { apiFetch } from '../../../lib/api';
import { useToast } from '../../../context/ToastContext';

interface LeadMonetizationState {
  leadMonetizationEnabled: boolean;
  freeLeadsPerMonth: number;
  leadPackCredits: number;
  leadPackPricePaise: number;
}

interface ListingSettingsState {
  listingMonthlyPricePaise: number;
  showListingPricePublicly: boolean;
  leadMonetization?: LeadMonetizationState;
  versionNumber: number;
  reason: string;
}

export function PlatformListingSettingsCard() {
  const { showToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [rupeesInput, setRupeesInput] = useState('0');
  const [showPublicly, setShowPublicly] = useState(false);
  const [leadMonetizationEnabled, setLeadMonetizationEnabled] = useState(false);
  const [freeLeadsPerMonth, setFreeLeadsPerMonth] = useState('2');
  const [leadPackCredits, setLeadPackCredits] = useState('5');
  const [leadPackPriceRupees, setLeadPackPriceRupees] = useState('100');
  const [reason, setReason] = useState('');
  const [versionNumber, setVersionNumber] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiFetch<ListingSettingsState>('/api/platform/listing-settings')
      .then((res) => {
        if (!active) return;
        setRupeesInput(String(Math.round((res.listingMonthlyPricePaise || 0) / 100)));
        setShowPublicly(Boolean(res.showListingPricePublicly));
        if (res.leadMonetization) {
          setLeadMonetizationEnabled(Boolean(res.leadMonetization.leadMonetizationEnabled));
          setFreeLeadsPerMonth(String(res.leadMonetization.freeLeadsPerMonth ?? 2));
          setLeadPackCredits(String(res.leadMonetization.leadPackCredits ?? 5));
          setLeadPackPriceRupees(String(Math.round((res.leadMonetization.leadPackPricePaise ?? 10000) / 100)));
        }
        setVersionNumber(res.versionNumber || 0);
      })
      .catch(() => {
        if (active) setError('Could not load listing-tier pricing settings.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const cleanRupees = Math.max(0, Math.round(Number(rupeesInput) || 0));
    const cleanFreeLeads = Math.min(100, Math.max(0, Math.round(Number(freeLeadsPerMonth) || 0)));
    const cleanPackCredits = Math.min(200, Math.max(1, Math.round(Number(leadPackCredits) || 5)));
    const cleanPackPriceRupees = Math.min(5000, Math.max(1, Math.round(Number(leadPackPriceRupees) || 100)));
    if (reason.trim().length < 3) {
      setError('Enter a brief audit reason (min 3 characters) before saving.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await apiFetch<ListingSettingsState & { message?: string }>(
        '/api/platform/listing-settings',
        {
          method: 'PUT',
          body: JSON.stringify({
            listingMonthlyPricePaise: cleanRupees * 100,
            showListingPricePublicly: showPublicly,
            leadMonetizationEnabled,
            freeLeadsPerMonth: cleanFreeLeads,
            leadPackCredits: cleanPackCredits,
            leadPackPricePaise: cleanPackPriceRupees * 100,
            reason: reason.trim(),
          }),
        }
      );
      setVersionNumber(saved.versionNumber);
      setRupeesInput(String(Math.round((saved.listingMonthlyPricePaise || 0) / 100)));
      setShowPublicly(Boolean(saved.showListingPricePublicly));
      if (saved.leadMonetization) {
        setLeadMonetizationEnabled(Boolean(saved.leadMonetization.leadMonetizationEnabled));
        setFreeLeadsPerMonth(String(saved.leadMonetization.freeLeadsPerMonth ?? 2));
        setLeadPackCredits(String(saved.leadMonetization.leadPackCredits ?? 5));
        setLeadPackPriceRupees(String(Math.round((saved.leadMonetization.leadPackPricePaise ?? 10000) / 100)));
      }
      setReason('');
      showToast(saved.message || 'Listing & lead monetization settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save listing settings.');
    } finally {
      setSaving(false);
    }
  };

  const perLeadApprox = Math.round(
    (Math.max(1, Number(leadPackPriceRupees) || 100) / Math.max(1, Number(leadPackCredits) || 5)) * 100
  ) / 100;

  return (
    <section className="pg-card-static p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-[#065F46] dark:text-emerald-300">
            <MapPin className="h-3.5 w-3.5" />
            Hostel Listing-Only Plan &amp; Lead Monetization (v{versionNumber})
          </span>
          <h3 className="mt-2 font-display text-base font-bold text-slate-900 dark:text-white">
            Listing-Only Pricing &amp; Monthly Lead Quota
          </h3>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            Listing-Only accounts get {freeLeadsPerMonth} free student leads per month and unlock extra leads via ₹{leadPackPriceRupees} for {leadPackCredits} leads (₹{perLeadApprox}/lead). Keep enforcement OFF during launch/pilot so all leads stay free for everyone.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${
              leadMonetizationEnabled
                ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                : 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
            }`}
          >
            {leadMonetizationEnabled ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
            {leadMonetizationEnabled ? 'Lead Paywall Active' : 'Free for All (Launch Mode)'}
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${
              showPublicly
                ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            {showPublicly ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            {showPublicly ? 'Price Visible Publicly' : 'Price Hidden Publicly'}
          </span>
        </div>
      </div>

      {loading ? (
        <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">Loading listing settings…</p>
      ) : (
        <form onSubmit={handleSave} className="mt-4 space-y-4">
          <div className="grid gap-4 sm:grid-cols-12">
            <label className="block text-xs font-semibold text-slate-700 sm:col-span-3 dark:text-slate-300">
              Monthly Listing Fee (INR / hostel)
              <input
                type="number"
                min={0}
                max={50000}
                value={rupeesInput}
                onChange={(e) => setRupeesInput(e.target.value)}
                className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 bg-[#FAFCFB] px-3.5 py-2.5 text-xs font-semibold text-slate-800 sm:col-span-4 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200">
              <input
                type="checkbox"
                checked={showPublicly}
                onChange={(e) => setShowPublicly(e.target.checked)}
                className="h-4 w-4 rounded border-slate-400 text-[#065F46]"
              />
              <span>Display listing fee on public onboarding form</span>
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-amber-300/70 bg-amber-50/50 px-3.5 py-2.5 text-xs font-semibold text-slate-900 sm:col-span-5 dark:border-amber-700/50 dark:bg-amber-950/30 dark:text-amber-100">
              <input
                type="checkbox"
                checked={leadMonetizationEnabled}
                onChange={(e) => setLeadMonetizationEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-amber-500 text-[#065F46]"
              />
              <span>Enforce Lead Monetization (2 free/mo + paid packs — turn ON after Pilot Testing ends)</span>
            </label>
          </div>

          <div className="grid gap-4 sm:grid-cols-12">
            <label className="block text-xs font-semibold text-slate-700 sm:col-span-3 dark:text-slate-300">
              Free Leads / Month (Listing-Only)
              <input
                type="number"
                min={0}
                max={100}
                value={freeLeadsPerMonth}
                onChange={(e) => setFreeLeadsPerMonth(e.target.value)}
                className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </label>

            <label className="block text-xs font-semibold text-slate-700 sm:col-span-2 dark:text-slate-300">
              Pack Credits
              <input
                type="number"
                min={1}
                max={200}
                value={leadPackCredits}
                onChange={(e) => setLeadPackCredits(e.target.value)}
                className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </label>

            <label className="block text-xs font-semibold text-slate-700 sm:col-span-2 dark:text-slate-300">
              Pack Price (INR)
              <input
                type="number"
                min={1}
                max={5000}
                value={leadPackPriceRupees}
                onChange={(e) => setLeadPackPriceRupees(e.target.value)}
                className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </label>

            <label className="block text-xs font-semibold text-slate-700 sm:col-span-3 dark:text-slate-300">
              Audit reason *
              <input
                type="text"
                required
                minLength={3}
                maxLength={300}
                placeholder="e.g., Enable 2 free + ₹100/5 leads"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </label>

            <div className="flex items-end sm:col-span-2">
              <button
                type="submit"
                disabled={saving}
                className="pg-btn-primary min-h-[40px] w-full px-4 py-2 text-xs"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{saving ? 'Saving…' : 'Save Settings'}</span>
              </button>
            </div>
          </div>
          {error && (
            <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-400">
              {error}
            </p>
          )}
        </form>
      )}
    </section>
  );
}
