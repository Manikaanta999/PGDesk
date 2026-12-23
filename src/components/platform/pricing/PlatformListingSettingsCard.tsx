import { FormEvent, useEffect, useState } from 'react';
import { Eye, EyeOff, MapPin, Save } from 'lucide-react';
import { apiFetch } from '../../../lib/api';
import { useToast } from '../../../context/ToastContext';

interface ListingSettingsState {
  listingMonthlyPricePaise: number;
  showListingPricePublicly: boolean;
  versionNumber: number;
  reason: string;
}

export function PlatformListingSettingsCard() {
  const { showToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [rupeesInput, setRupeesInput] = useState('0');
  const [showPublicly, setShowPublicly] = useState(false);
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
            reason: reason.trim(),
          }),
        }
      );
      setVersionNumber(saved.versionNumber);
      setRupeesInput(String(Math.round((saved.listingMonthlyPricePaise || 0) / 100)));
      setShowPublicly(Boolean(saved.showListingPricePublicly));
      setReason('');
      showToast(saved.message || 'Listing-only tier pricing saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save listing settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="pg-card-static p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-[#065F46] dark:text-emerald-300">
            <MapPin className="h-3.5 w-3.5" />
            Hostel Listing-Only Plan Config (v{versionNumber})
          </span>
          <h3 className="mt-2 font-display text-base font-bold text-slate-900 dark:text-white">
            Listing-Only Tier Pricing &amp; Public Visibility
          </h3>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            Control the monthly fee for owners requesting Listing-Only accounts. Keep public display off until you are ready to announce a public rate (Listing + Software keeps hostel listing free).
          </p>
        </div>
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

      {loading ? (
        <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">Loading listing settings…</p>
      ) : (
        <form onSubmit={handleSave} className="mt-4 grid gap-4 sm:grid-cols-12">
          <label className="block text-xs font-semibold text-slate-700 sm:col-span-3 dark:text-slate-300">
            Monthly Listing Price (INR / hostel)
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
            <span>Display this listing price on public onboarding form</span>
          </label>

          <label className="block text-xs font-semibold text-slate-700 sm:col-span-3 dark:text-slate-300">
            Audit reason *
            <input
              type="text"
              required
              minLength={3}
              maxLength={300}
              placeholder="e.g., Launch listing fee ₹299"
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
              <span>{saving ? 'Saving…' : 'Save Price'}</span>
            </button>
          </div>
          {error && (
            <p role="alert" className="text-xs font-medium text-rose-600 sm:col-span-12 dark:text-rose-400">
              {error}
            </p>
          )}
        </form>
      )}
    </section>
  );
}
