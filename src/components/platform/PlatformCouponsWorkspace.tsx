import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Select } from '../ui/Select';
import { AccessibleModal } from '../ui/AccessibleModal';
import { DuplicateConflictBanner } from '../ui/DuplicateConflictBanner';
import { apiFetch } from '../../lib/api';
import { createClientIdempotencyKey, type DuplicateConflictInfo, parseDuplicateConflict } from '../../lib/duplicateProtection';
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
  'mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';

export function PlatformCouponsWorkspace() {
  const { showToast } = useToast();
  const [coupons, setCoupons] = useState<CouponItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [togglingCouponId, setTogglingCouponId] = useState<number | null>(null);
  const [assigningCouponId, setAssigningCouponId] = useState<number | null>(null);
  const [createConflict, setCreateConflict] = useState<DuplicateConflictInfo | null>(null);
  const createInFlightRef = useRef(false);
  const createKeyRef = useRef<string | null>(null);
  const toggleInFlightRef = useRef<number | null>(null);
  const assignInFlightRef = useRef<number | null>(null);
  const retireInFlightRef = useRef(false);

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
  const [retireTarget, setRetireTarget] = useState<CouponItem | null>(null);
  const [retireReason, setRetireReason] = useState('');
  const [retireError, setRetireError] = useState<string | null>(null);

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
    if (busy || createInFlightRef.current) return;
    const numericVal = Number(form.discountInput);
    if (!Number.isFinite(numericVal) || numericVal <= 0) {
      showToast('Enter a positive discount value.', 'error');
      return;
    }
    const discountValue = Math.round(numericVal * 100);
    createInFlightRef.current = true;
    const idempotencyKey = createKeyRef.current ?? createClientIdempotencyKey('coupon');
    createKeyRef.current = idempotencyKey;

    setBusy(true);
    setCreateConflict(null);
    try {
      await apiFetch('/api/platform/coupons', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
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
      createKeyRef.current = null;
      showToast(`Coupon ${form.code.trim().toUpperCase()} created.`);
      setForm((prev) => ({ ...prev, code: '', name: '', description: '' }));
      await reload();
    } catch (err) {
      const parsed = parseDuplicateConflict(err);
      if (parsed) {
        createKeyRef.current = null;
        setCreateConflict(parsed);
      } else {
        showToast(err instanceof Error ? err.message : 'Coupon could not be created.', 'error');
      }
    } finally {
      createInFlightRef.current = false;
      setBusy(false);
    }
  };

  const toggleActive = async (coupon: CouponItem) => {
    if (toggleInFlightRef.current === coupon.id || togglingCouponId === coupon.id) return;
    toggleInFlightRef.current = coupon.id;
    setTogglingCouponId(coupon.id);
    try {
      await apiFetch(`/api/platform/coupons/${coupon.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !coupon.isActive }),
      });
      showToast(`Coupon ${coupon.code} ${coupon.isActive ? 'paused' : 'activated'}.`);
      await reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Coupon status update failed.', 'error');
    } finally {
      toggleInFlightRef.current = null;
      setTogglingCouponId(null);
    }
  };

  const confirmRetire = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!retireTarget || busy || retireInFlightRef.current) return;
    if (retireReason.trim().length < 2) {
      setRetireError('Enter a reason (at least 2 characters).');
      return;
    }
    retireInFlightRef.current = true;
    setBusy(true);
    setRetireError(null);
    try {
      await apiFetch(`/api/platform/coupons/${retireTarget.id}/retire`, {
        method: 'POST',
        body: JSON.stringify({ reason: retireReason.trim() }),
      });
      showToast(`Coupon ${retireTarget.code} retired.`);
      setRetireTarget(null);
      setRetireReason('');
      await reload();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Coupon retirement failed.';
      setRetireError(msg);
      showToast(msg, 'error');
    } finally {
      retireInFlightRef.current = false;
      setBusy(false);
    }
  };

  const handleAssignOrg = async (couponId: number) => {
    if (assignInFlightRef.current === couponId || assigningCouponId === couponId) return;
    const raw = (assignOrgByCoupon[couponId] || '').trim();
    const organizationId = Number(raw);
    if (!Number.isSafeInteger(organizationId) || organizationId < 1) {
      showToast('Enter a valid Organization ID to assign.', 'error');
      return;
    }
    assignInFlightRef.current = couponId;
    setAssigningCouponId(couponId);
    try {
      await apiFetch(`/api/platform/coupons/${couponId}/assign`, {
        method: 'POST',
        body: JSON.stringify({ organizationId }),
      });
      showToast(`Assigned coupon to Organization #${organizationId}.`);
      setAssignOrgByCoupon((prev) => ({ ...prev, [couponId]: '' }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Assignment failed.', 'error');
    } finally {
      assignInFlightRef.current = null;
      setAssigningCouponId(null);
    }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={handleCreate} className="pg-card-static p-4 sm:p-5">
        {createConflict && (
          <div className="mb-3">
            <DuplicateConflictBanner
              conflict={createConflict}
              onDismiss={() => setCreateConflict(null)}
            />
          </div>
        )}
        <div className="border-b border-slate-200 pb-3 dark:border-slate-800">
          <h2 className="font-display text-lg font-bold">
            Create Promotional or Organization Coupon
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Coupons integrate directly with the subscription checkout &amp; invoice quote engine.
            Percentage coupons convert automatically to basis points (10% = 1000 bps).
          </p>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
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
            {form.discountType === 'PERCENTAGE'
              ? 'Discount Percentage (%) *'
              : 'Discount Amount (₹) *'}
            <input
              type="number"
              required
              min={1}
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

        <div className="mt-4 flex flex-col gap-2.5 text-xs sm:flex-row sm:flex-wrap sm:items-center sm:gap-5">
          <label className="inline-flex min-h-[36px] items-center gap-2">
            <input
              type="checkbox"
              checked={form.restrictToAssignedOrgs}
              onChange={(e) => setForm({ ...form, restrictToAssignedOrgs: e.target.checked })}
              className="h-4 w-4 accent-teal-700"
            />
            <span>Restrict to explicitly assigned organizations only</span>
          </label>
          <label className="inline-flex min-h-[36px] items-center gap-2">
            <input
              type="checkbox"
              checked={form.stackable}
              onChange={(e) => setForm({ ...form, stackable: e.target.checked })}
              className="h-4 w-4 accent-teal-700"
            />
            <span>Stackable with other coupons</span>
          </label>
          <label className="inline-flex min-h-[36px] items-center gap-2">
            <input
              type="checkbox"
              checked={form.isActive}
              onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
              className="h-4 w-4 accent-teal-700"
            />
            <span>Active immediately</span>
          </label>
        </div>

        <button
          type="submit"
          disabled={busy}
          className="mt-4 min-h-[42px] w-full rounded-xl bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50 sm:w-auto"
        >
          {busy ? 'Creating…' : 'Create Coupon'}
        </button>
      </form>

      <section className="pg-card-static p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-lg font-bold">Coupons Catalog ({coupons.length})</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Activate, pause, retire, or assign organization-specific discount codes.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void reload()}
            className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold dark:border-slate-700"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Refresh</span>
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
          <>
            {/* Mobile Cards */}
            <div className="mt-4 space-y-3 md:hidden">
              {coupons.map((c) => (
                <article
                  key={c.id}
                  className="rounded-xl border border-slate-200/90 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950/60"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-mono text-sm font-bold text-[#065F46] dark:text-emerald-400">
                        {c.code}
                      </span>
                      <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                        {c.name}
                      </p>
                      {c.description && (
                        <p className="mt-0.5 break-words text-xs text-slate-500">{c.description}</p>
                      )}
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        c.retiredAt
                          ? 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                          : c.isActive
                            ? 'bg-emerald-50 text-[#065F46] dark:bg-emerald-950/60 dark:text-emerald-300'
                            : 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                      }`}
                    >
                      {c.retiredAt ? 'Retired' : c.isActive ? 'Active' : 'Paused'}
                    </span>
                  </div>

                  <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <dt className="text-slate-500">Discount</dt>
                      <dd className="font-mono font-semibold">
                        {c.discountType === 'PERCENTAGE'
                          ? `${(c.discountValue / 100).toFixed(2).replace(/\.00$/, '')}%`
                          : formatINR(Math.round(c.discountValue / 100))}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Redemptions</dt>
                      <dd className="font-mono">
                        {c.currentRedemptionsCount}
                        {c.maxTotalRedemptions !== null ? ` / ${c.maxTotalRedemptions}` : ' / ∞'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Start</dt>
                      <dd>{formatDateDDMMYYYY(c.startsAt)}</dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Scope</dt>
                      <dd>{c.restrictToAssignedOrgs ? 'Assigned Orgs' : 'All Eligible'}</dd>
                    </div>
                  </dl>

                  {!c.retiredAt && (
                    <div className="mt-3 space-y-2 border-t border-slate-200/80 pt-3 dark:border-slate-800">
                      <div className="flex items-center gap-2">
                        <input
                          inputMode="numeric"
                          placeholder="Org ID"
                          aria-label={`Organization ID for coupon ${c.code}`}
                          value={assignOrgByCoupon[c.id] || ''}
                          onChange={(e) =>
                            setAssignOrgByCoupon((prev) => ({ ...prev, [c.id]: e.target.value }))
                          }
                          className="min-h-[38px] flex-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                        <button
                          type="button"
                          disabled={assigningCouponId === c.id}
                          onClick={() => void handleAssignOrg(c.id)}
                          className="min-h-[38px] rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900"
                        >
                          {assigningCouponId === c.id ? 'Assigning...' : 'Assign'}
                        </button>
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={togglingCouponId === c.id}
                          onClick={() => void toggleActive(c)}
                          className="min-h-[38px] flex-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900"
                        >
                          {c.isActive ? 'Pause' : 'Activate'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRetireError(null);
                            setRetireReason('');
                            setRetireTarget(c);
                          }}
                          className="min-h-[38px] flex-1 rounded-xl border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-400"
                        >
                          Retire
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="mt-4 hidden overflow-x-auto md:block">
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
                        <span className="font-mono font-bold text-[#065F46] dark:text-emerald-400">
                          {c.code}
                        </span>
                        <div className="text-xs font-medium text-slate-700 dark:text-slate-200">
                          {c.name}
                        </div>
                        {c.description && (
                          <div className="text-[11px] text-slate-500">{c.description}</div>
                        )}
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
                                setAssignOrgByCoupon((prev) => ({
                                  ...prev,
                                  [c.id]: e.target.value,
                                }))
                              }
                              className="w-20 rounded border border-slate-200 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                            />
                            <button
                              type="button"
                              disabled={assigningCouponId === c.id}
                              onClick={() => void handleAssignOrg(c.id)}
                              className="rounded border border-slate-200 px-2 py-1 text-xs font-medium hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:hover:bg-slate-800"
                            >
                              {assigningCouponId === c.id ? '...' : 'Assign'}
                            </button>
                          </div>
                        )}
                      </td>
                      <td className="p-2.5">
                        {!c.retiredAt && (
                          <div className="flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              disabled={togglingCouponId === c.id}
                              onClick={() => void toggleActive(c)}
                              className="rounded border border-slate-200 px-2 py-1 text-xs font-medium hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:hover:bg-slate-800"
                            >
                              {c.isActive ? 'Pause' : 'Activate'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRetireError(null);
                                setRetireReason('');
                                setRetireTarget(c);
                              }}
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
          </>
        )}
      </section>

      {/* Retire Coupon Reason Modal */}
      <AccessibleModal
        open={retireTarget !== null}
        busy={busy}
        onClose={() => setRetireTarget(null)}
        ariaLabel="Retire promotional coupon"
        className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      >
        <div className="w-full max-w-md rounded-t-2xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:p-6 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            Permanently retire {retireTarget?.code}?
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Retired coupons cannot be reactivated. Existing redemptions remain intact.
          </p>
          <form onSubmit={confirmRetire} className="mt-4 space-y-3">
            <label className="block text-xs font-semibold">
              Reason for retiring
              <textarea
                required
                minLength={2}
                rows={3}
                value={retireReason}
                onChange={(e) => setRetireReason(e.target.value)}
                className={field}
              />
            </label>
            {retireError && (
              <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-400">
                {retireError}
              </p>
            )}
            <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                disabled={busy}
                onClick={() => setRetireTarget(null)}
                className="min-h-[42px] rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="min-h-[42px] rounded-xl bg-rose-700 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
              >
                {busy ? 'Retiring…' : 'Confirm retire'}
              </button>
            </div>
          </form>
        </div>
      </AccessibleModal>
    </div>
  );
}
