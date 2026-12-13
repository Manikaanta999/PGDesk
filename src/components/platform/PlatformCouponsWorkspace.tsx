import { Select } from '../ui/Select';
import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { formatDateDDMMYYYY, formatDateTimeIST, formatINR } from '../../lib/format';
import { useToast } from '../../context/ToastContext';

type CouponItem = {
  id: number;
  code: string;
  name: string;
  description: string;
  discountType: 'PERCENTAGE' | 'FIXED_AMOUNT';
  discountValue: number;
  maxDiscountCapPaise: number | null;
  minInvoiceSubtotalPaise: number;
  startsAt: string;
  expiresAt: string | null;
  isActive: boolean;
  retiredAt: string | null;
  maxTotalRedemptions: number | null;
  maxRedemptionsPerOrg: number | null;
  currentRedemptionsCount: number;
  eligiblePlans: string[];
  allowedBillingPeriods: string[];
  restrictToAssignedOrgs: boolean;
  stackable: boolean;
};

const field =
  'mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';

export function PlatformCouponsWorkspace() {
  const { showToast } = useToast();
  const [coupons, setCoupons] = useState<CouponItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [form, setForm] = useState({
    code: '',
    name: '',
    description: '',
    discountType: 'PERCENTAGE' as 'PERCENTAGE' | 'FIXED_AMOUNT',
    discountInput: '10',
    maxDiscountCapRupees: '',
    minSubtotalRupees: '0',
    startsAt: new Date(Date.now() - 60_000).toISOString().slice(0, 16),
    expiresAt: '',
    maxTotalRedemptions: '',
    maxRedemptionsPerOrg: '1',
    restrictToAssignedOrgs: false,
    stackable: false,
    isActive: true,
  });

  const [assignOrgByCoupon, setAssignOrgByCoupon] = useState<Record<number, string>>({});

  const reload = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ coupons: CouponItem[] }>('/api/platform/coupons');
      setCoupons(res.coupons || []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Coupons are unavailable.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void reload();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericVal = Number(form.discountInput);
    if (!Number.isFinite(numericVal) || numericVal <= 0) {
      showToast('Enter a positive discount value.', 'error');
      return;
    }
    const discountValue =
      form.discountType === 'PERCENTAGE'
        ? Math.round(numericVal * 100) // basis points (10% -> 1000)
        : Math.round(numericVal * 100); // rupees -> paise

    setBusy(true);
    try {
      await apiFetch('/api/platform/coupons', {
        method: 'POST',
        body: JSON.stringify({
          code: form.code.trim().toUpperCase(),
          name: form.name.trim(),
          description: form.description.trim(),
          discountType: form.discountType,
          discountValue,
          maxDiscountCapPaise: form.maxDiscountCapRupees.trim()
            ? Math.round(Number(form.maxDiscountCapRupees) * 100)
            : null,
          minInvoiceSubtotalPaise: form.minSubtotalRupees.trim()
            ? Math.round(Number(form.minSubtotalRupees) * 100)
            : 0,
          startsAt: new Date(form.startsAt).toISOString(),
          expiresAt: form.expiresAt ? new Date(form.expiresAt).toISOString() : null,
          isActive: form.isActive,
          maxTotalRedemptions: form.maxTotalRedemptions.trim()
            ? Number(form.maxTotalRedemptions)
            : null,
          maxRedemptionsPerOrg: form.maxRedemptionsPerOrg.trim()
            ? Number(form.maxRedemptionsPerOrg)
            : null,
          restrictToAssignedOrgs: form.restrictToAssignedOrgs,
          stackable: form.stackable,
        }),
      });
      showToast(`Coupon ${form.code.trim().toUpperCase()} created.`);
      setForm((prev) => ({ ...prev, code: '', name: '', description: '' }));
      await reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Coupon could not be created.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async (coupon: CouponItem) => {
    try {
      await apiFetch(`/api/platform/coupons/${coupon.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !coupon.isActive }),
      });
      showToast(`Coupon ${coupon.code} ${coupon.isActive ? 'paused' : 'activated'}.`);
      await reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Coupon status update failed.', 'error');
    }
  };

  const handleRetire = async (coupon: CouponItem) => {
    const reason = window.prompt(`Reason for permanently retiring coupon ${coupon.code}`);
    if (!reason || reason.trim().length < 2) return;
    try {
      await apiFetch(`/api/platform/coupons/${coupon.id}/retire`, {
        method: 'POST',
        body: JSON.stringify({ reason: reason.trim() }),
      });
      showToast(`Coupon ${coupon.code} retired.`);
      await reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Coupon retirement failed.', 'error');
    }
  };

  const handleAssignOrg = async (couponId: number) => {
    const raw = (assignOrgByCoupon[couponId] || '').trim();
    const organizationId = Number(raw);
    if (!Number.isSafeInteger(organizationId) || organizationId < 1) {
      showToast('Enter a valid Organization ID to assign.', 'error');
      return;
    }
    try {
      await apiFetch(`/api/platform/coupons/${couponId}/assign`, {
        method: 'POST',
        body: JSON.stringify({ organizationId }),
      });
      showToast(`Assigned coupon to Organization #${organizationId}.`);
      setAssignOrgByCoupon((prev) => ({ ...prev, [couponId]: '' }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Assignment failed.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleCreate}
        className="pg-card-static p-5"
      >
        <div className="border-b border-slate-200 pb-3 dark:border-slate-800">
          <h2 className="text-lg font-semibold">Create Promotional or Organization Coupon</h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Coupons integrate directly with the subscription checkout &amp; invoice quote engine. Percentage coupons convert automatically to basis points (10% = 1000 bps).
          </p>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-xs font-medium">
            Coupon Code *
            <input
              required
              minLength={2}
              maxLength={40}
              placeholder="e.g., GUNTUR20"
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
              className={`${field} font-mono uppercase`}
            />
          </label>
          <label className="text-xs font-medium">
            Display Name *
            <input
              required
              minLength={1}
              maxLength={120}
              placeholder="e.g., Launch Promo 20% Off"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className={field}
            />
          </label>
          <label className="text-xs font-medium">
            Discount Type
            <Select
              value={form.discountType}
              onChange={(e) =>
                setForm({ ...form, discountType: e.target.value as 'PERCENTAGE' | 'FIXED_AMOUNT' })
              }
              className={field}
            >
              <option value="PERCENTAGE">Percentage (%)</option>
              <option value="FIXED_AMOUNT">Fixed Amount (₹)</option>
            </Select>
          </label>
          <label className="text-xs font-medium">
            {form.discountType === 'PERCENTAGE' ? 'Discount Percentage (%) *' : 'Discount Amount (₹) *'}
            <input
              type="number"
              required
              min={form.discountType === 'PERCENTAGE' ? 1 : 1}
              max={form.discountType === 'PERCENTAGE' ? 100 : 100000}
              step="0.01"
              value={form.discountInput}
              onChange={(e) => setForm({ ...form, discountInput: e.target.value })}
              className={`${field} font-mono`}
            />
          </label>
          <label className="text-xs font-medium">
            Max Discount Cap (₹, optional)
            <input
              type="number"
              min={0}
              placeholder="e.g., 500"
              value={form.maxDiscountCapRupees}
              onChange={(e) => setForm({ ...form, maxDiscountCapRupees: e.target.value })}
              className={`${field} font-mono`}
            />
          </label>
          <label className="text-xs font-medium">
            Min Invoice Subtotal (₹)
            <input
              type="number"
              min={0}
              value={form.minSubtotalRupees}
              onChange={(e) => setForm({ ...form, minSubtotalRupees: e.target.value })}
              className={`${field} font-mono`}
            />
          </label>
          <label className="text-xs font-medium">
            Starts At *
            <input
              type="datetime-local"
              required
              value={form.startsAt}
              onChange={(e) => setForm({ ...form, startsAt: e.target.value })}
              className={field}
            />
          </label>
          <label className="text-xs font-medium">
            Expires At (optional)
            <input
              type="datetime-local"
              value={form.expiresAt}
              onChange={(e) => setForm({ ...form, expiresAt: e.target.value })}
              className={field}
            />
          </label>
          <label className="text-xs font-medium">
            Max Total Redemptions
            <input
              type="number"
              min={1}
              placeholder="Unlimited"
              value={form.maxTotalRedemptions}
              onChange={(e) => setForm({ ...form, maxTotalRedemptions: e.target.value })}
              className={`${field} font-mono`}
            />
          </label>
          <label className="text-xs font-medium">
            Max Per Organization
            <input
              type="number"
              min={1}
              placeholder="1"
              value={form.maxRedemptionsPerOrg}
              onChange={(e) => setForm({ ...form, maxRedemptionsPerOrg: e.target.value })}
              className={`${field} font-mono`}
            />
          </label>
          <label className="text-xs font-medium sm:col-span-2">
            Description (optional)
            <input
              maxLength={500}
              placeholder="Internal note or campaign purpose"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              className={field}
            />
          </label>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-5 text-xs">
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.restrictToAssignedOrgs}
              onChange={(e) => setForm({ ...form, restrictToAssignedOrgs: e.target.checked })}
            />
            <span>Restrict to explicitly assigned organizations only</span>
          </label>
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.stackable}
              onChange={(e) => setForm({ ...form, stackable: e.target.checked })}
            />
            <span>Stackable with other coupons</span>
          </label>
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.isActive}
              onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
            />
            <span>Active immediately</span>
          </label>
        </div>

        <button
          type="submit"
          disabled={busy}
          className="mt-4 rounded-xl bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50"
        >
          {busy ? 'Creating…' : 'Create Coupon'}
        </button>
      </form>

      <section className="pg-card-static p-5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">Coupons Catalog ({coupons.length})</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Activate, pause, retire, or assign organization-specific discount codes.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void reload()}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium dark:border-slate-700"
          >
            Refresh
          </button>
        </div>

        {error && (
          <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">
            {error}
          </p>
        )}

        {loading ? (
          <p className="py-8 text-center text-sm text-slate-500">Loading coupons…</p>
        ) : coupons.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-500">
            No coupons created yet. Create your first promotional code above.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[960px] text-left text-sm">
              <thead>
                <tr className="border-b text-xs text-slate-500 dark:border-slate-800">
                  <th className="p-2.5">Code / Name</th>
                  <th className="p-2.5">Discount</th>
                  <th className="p-2.5">Validity (IST)</th>
                  <th className="p-2.5">Redemptions</th>
                  <th className="p-2.5">Scope</th>
                  <th className="p-2.5">Assign Org</th>
                  <th className="p-2.5">Actions</th>
                </tr>
              </thead>
              <tbody>
                {coupons.map((c) => (
                  <tr key={c.id} className="border-b dark:border-slate-800">
                    <td className="p-2.5">
                      <span className="font-mono font-bold text-[#065F46] dark:text-emerald-400">{c.code}</span>
                      <div className="text-xs font-medium text-slate-700 dark:text-slate-200">{c.name}</div>
                      {c.description && <div className="text-[11px] text-slate-500">{c.description}</div>}
                    </td>
                    <td className="p-2.5 font-mono text-xs">
                      {c.discountType === 'PERCENTAGE'
                        ? `${(c.discountValue / 100).toFixed(2).replace(/\.00$/, '')}%`
                        : formatINR(Math.round(c.discountValue / 100))}
                      {c.maxDiscountCapPaise !== null && (
                        <div className="text-[11px] text-slate-500">
                          Cap {formatINR(Math.round(c.maxDiscountCapPaise / 100))}
                        </div>
                      )}
                    </td>
                    <td className="p-2.5 text-xs">
                      <div>Start: {formatDateDDMMYYYY(c.startsAt)}</div>
                      <div className="text-slate-500">
                        {c.expiresAt ? `Expires: ${formatDateTimeIST(c.expiresAt)}` : 'No expiry'}
                      </div>
                    </td>
                    <td className="p-2.5 font-mono text-xs">
                      {c.currentRedemptionsCount}
                      {c.maxTotalRedemptions !== null ? ` / ${c.maxTotalRedemptions}` : ' / ∞'}
                    </td>
                    <td className="p-2.5 text-xs">
                      <span
                        className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          c.retiredAt
                            ? 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                            : c.isActive
                              ? 'bg-emerald-50 text-[#065F46] dark:bg-emerald-950/60 dark:text-emerald-300'
                              : 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                        }`}
                      >
                        {c.retiredAt ? 'Retired' : c.isActive ? 'Active' : 'Paused'}
                      </span>
                      <div className="mt-0.5 text-[11px] text-slate-500">
                        {c.restrictToAssignedOrgs ? 'Assigned Orgs Only' : 'All Eligible Orgs'}
                      </div>
                    </td>
                    <td className="p-2.5">
                      {!c.retiredAt && (
                        <div className="flex items-center gap-1">
                          <input
                            inputMode="numeric"
                            placeholder="Org #"
                            value={assignOrgByCoupon[c.id] || ''}
                            onChange={(e) =>
                              setAssignOrgByCoupon((prev) => ({ ...prev, [c.id]: e.target.value }))
                            }
                            className="w-20 rounded border border-slate-200 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                          />
                          <button
                            type="button"
                            onClick={() => void handleAssignOrg(c.id)}
                            className="rounded border border-slate-200 px-2 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            Assign
                          </button>
                        </div>
                      )}
                    </td>
                    <td className="p-2.5">
                      {!c.retiredAt && (
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => void toggleActive(c)}
                            className="rounded border border-slate-200 px-2 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            {c.isActive ? 'Pause' : 'Activate'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRetire(c)}
                            className="rounded border border-rose-200 px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-400"
                          >
                            Retire
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
