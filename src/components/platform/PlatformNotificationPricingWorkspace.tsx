import { useEffect, useState } from 'react';
import { Select } from '../ui/Select';
import { AccessibleModal } from '../ui/AccessibleModal';
import { formatDateTimeIST } from '../../lib/format';
import { apiFetch } from '../../lib/api';
import { useToast } from '../../context/ToastContext';

type Rule = {
  id: number;
  organizationId: number | null;
  organizationName: string | null;
  provider: string;
  channel: string;
  messageCategory: string;
  fundingSource: string;
  unitCostPaise: string;
  customerChargePaise: string;
  includedAllowancePerMonth: number;
  freeQuotaPerBedPerMonth: number;
  overagePricingConfirmed: boolean;
  effectiveFrom: string;
  isActive: boolean;
};

const field =
  'min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';

export function PlatformNotificationPricingWorkspace() {
  const { showToast } = useToast();
  const [rules, setRules] = useState<Rule[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [form, setForm] = useState({
    organizationId: '',
    provider: 'META_WHATSAPP',
    channel: 'WHATSAPP',
    messageCategory: 'RENT_DUE_REMINDER',
    fundingSource: 'OWNER',
    unitCostPaise: '14',
    customerChargePaise: '14',
    includedAllowancePerMonth: '0',
    freeQuotaPerBedPerMonth: '0',
    overagePricingConfirmed: false,
    effectiveFrom: new Date().toISOString().slice(0, 16),
    reason: '',
  });

  const [toggleTarget, setToggleTarget] = useState<Rule | null>(null);
  const [toggleReason, setToggleReason] = useState('');
  const [toggleError, setToggleError] = useState<string | null>(null);

  const reload = () => {
    setLoading(true);
    apiFetch<{ rules: Rule[] }>('/api/platform/notification-pricing')
      .then((r) => {
        setRules(r.rules);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Pricing configuration unavailable.'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    reload();
  }, []);

  const seedDefaultRates = async () => {
    setBusy(true);
    try {
      const nowIso = new Date(Date.now() - 60_000).toISOString();
      await apiFetch('/api/platform/notification-pricing', {
        method: 'POST',
        body: JSON.stringify({
          organizationId: null,
          provider: 'META_WHATSAPP',
          channel: 'WHATSAPP',
          messageCategory: 'RENT_DUE_REMINDER',
          fundingSource: 'OWNER',
          unitCostPaise: '14',
          customerChargePaise: '14',
          includedAllowancePerMonth: 0,
          freeQuotaPerBedPerMonth: 0,
          overagePricingConfirmed: true,
          effectiveFrom: nowIso,
          reason:
            'Starter global Platform Fallback WhatsApp rent due reminder rate (Meta India Utility cost basis)',
        }),
      });
      await apiFetch('/api/platform/notification-pricing', {
        method: 'POST',
        body: JSON.stringify({
          organizationId: null,
          provider: 'META_WHATSAPP',
          channel: 'WHATSAPP',
          messageCategory: 'RENT_OVERDUE_REMINDER',
          fundingSource: 'OWNER',
          unitCostPaise: '14',
          customerChargePaise: '14',
          includedAllowancePerMonth: 0,
          freeQuotaPerBedPerMonth: 0,
          overagePricingConfirmed: true,
          effectiveFrom: nowIso,
          reason:
            'Starter global Platform Fallback WhatsApp rent overdue reminder rate (Meta India Utility cost basis)',
        }),
      });
      showToast('Published starter global WhatsApp Rent Due & Overdue reminder pricing rules.');
      reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not publish starter rules.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      form.organizationId &&
      (!Number.isSafeInteger(Number(form.organizationId)) || Number(form.organizationId) < 1)
    ) {
      showToast('Organization ID must be a positive integer.', 'error');
      return;
    }
    setBusy(true);
    try {
      await apiFetch('/api/platform/notification-pricing', {
        method: 'POST',
        body: JSON.stringify({
          organizationId: form.organizationId ? Number(form.organizationId) : null,
          provider: form.provider,
          channel: form.channel,
          messageCategory: form.messageCategory,
          fundingSource: form.channel === 'IN_APP' ? 'FREE' : form.fundingSource,
          unitCostPaise: form.channel === 'IN_APP' ? '0' : form.unitCostPaise,
          customerChargePaise: form.channel === 'IN_APP' ? '0' : form.customerChargePaise,
          includedAllowancePerMonth: Number(form.includedAllowancePerMonth),
          freeQuotaPerBedPerMonth: Number(form.freeQuotaPerBedPerMonth),
          overagePricingConfirmed: form.overagePricingConfirmed,
          effectiveFrom: new Date(form.effectiveFrom).toISOString(),
          reason: form.reason,
        }),
      });
      showToast('Notification pricing version created.');
      reload();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Pricing rule could not be saved.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const confirmToggle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!toggleTarget) return;
    if (!toggleReason.trim()) {
      setToggleError('A reason is required.');
      return;
    }
    setBusy(true);
    setToggleError(null);
    try {
      await apiFetch(`/api/platform/notification-pricing/${toggleTarget.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !toggleTarget.isActive, reason: toggleReason.trim() }),
      });
      showToast('Pricing rule status updated.');
      setToggleTarget(null);
      setToggleReason('');
      reload();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Pricing rule status could not be changed.';
      setToggleError(msg);
      showToast(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  const set = (key: keyof typeof form, value: string | boolean) =>
    setForm((f) => ({ ...f, [key]: value }));

  return (
    <div className="space-y-5">
      {!loading && rules.length === 0 && (
        <div className="flex flex-col gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-sm sm:flex-row sm:items-center sm:justify-between dark:border-emerald-900/60 dark:bg-emerald-950/30">
          <div className="min-w-0">
            <p className="font-semibold text-[#065F46] dark:text-emerald-300">
              No global notification pricing rules published yet
            </p>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
              Publish starter global WhatsApp Platform Fallback rates for Rent Due &amp; Overdue
              Utility reminders (Meta cost basis ₹0.14/msg + configurable margin). Hostels with
              their own connected WABA pay ₹0.00 to PGMantra. Essential Email (OTP, invitations,
              password reset) and non-rent WhatsApp alerts stay ₹0.00 to hostels.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void seedDefaultRates()}
            className="min-h-[40px] w-full shrink-0 rounded-xl bg-[#065F46] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50 sm:w-auto"
          >
            {busy ? 'Publishing…' : 'Publish Starter Global Rates'}
          </button>
        </div>
      )}

      <form onSubmit={submit} className="pg-card-static p-4 sm:p-5">
        <h2 className="font-display text-lg font-bold">Create notification pricing version</h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Rates are stored in integer paise. A blank organization ID creates a platform-wide rule;
          exact organization rules override it.
        </p>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-xs font-medium">
            Organization ID (blank = global)
            <input
              className={`${field} mt-1`}
              inputMode="numeric"
              value={form.organizationId}
              onChange={(e) => set('organizationId', e.target.value)}
            />
          </label>
          <label className="text-xs font-medium">
            Category
            <input
              className={`${field} mt-1`}
              value={form.messageCategory}
              onChange={(e) => set('messageCategory', e.target.value.toUpperCase())}
              required
            />
          </label>
          <label className="text-xs font-medium">
            Channel
            <Select
              className={`${field} mt-1`}
              value={form.channel}
              onChange={(e) => {
                const channel = e.target.value;
                setForm((f) => ({
                  ...f,
                  channel,
                  provider:
                    channel === 'EMAIL'
                      ? 'RESEND'
                      : channel === 'WHATSAPP'
                        ? 'META_WHATSAPP'
                        : 'IN_APP',
                  fundingSource: channel === 'IN_APP' ? 'FREE' : f.fundingSource,
                }));
              }}
            >
              <option>EMAIL</option>
              <option>WHATSAPP</option>
              <option>IN_APP</option>
            </Select>
          </label>
          <label className="text-xs font-medium">
            Funding source
            <Select
              className={`${field} mt-1`}
              disabled={form.channel === 'IN_APP'}
              value={form.fundingSource}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  fundingSource: e.target.value,
                  customerChargePaise: e.target.value === 'OWNER' ? f.customerChargePaise : '0',
                }))
              }
            >
              <option>PLATFORM</option>
              <option>OWNER</option>
              <option>FREE</option>
            </Select>
          </label>
          <label className="text-xs font-medium">
            Provider cost (paise)
            <input
              className={`${field} mt-1 font-mono`}
              value={form.unitCostPaise}
              onChange={(e) => set('unitCostPaise', e.target.value)}
              disabled={form.channel === 'IN_APP'}
              inputMode="numeric"
              required
            />
          </label>
          <label className="text-xs font-medium">
            Customer charge (paise)
            <input
              className={`${field} mt-1 font-mono`}
              value={form.customerChargePaise}
              onChange={(e) => set('customerChargePaise', e.target.value)}
              disabled={form.channel === 'IN_APP' || form.fundingSource !== 'OWNER'}
              inputMode="numeric"
              required
            />
          </label>
          <label className="text-xs font-medium">
            Included messages per month
            <input
              className={`${field} mt-1 font-mono`}
              value={form.includedAllowancePerMonth}
              onChange={(e) => set('includedAllowancePerMonth', e.target.value)}
              inputMode="numeric"
            />
          </label>
          <label className="text-xs font-medium">
            Free quota per bed/month
            <input
              className={`${field} mt-1 font-mono`}
              value={form.freeQuotaPerBedPerMonth}
              onChange={(e) => set('freeQuotaPerBedPerMonth', e.target.value)}
              inputMode="numeric"
            />
          </label>
          <label className="text-xs font-medium">
            Effective from
            <input
              type="datetime-local"
              className={`${field} mt-1`}
              value={form.effectiveFrom}
              onChange={(e) => set('effectiveFrom', e.target.value)}
              required
            />
          </label>
          <label className="text-xs font-medium sm:col-span-2 lg:col-span-3">
            Reason for this pricing version
            <input
              className={`${field} mt-1`}
              value={form.reason}
              onChange={(e) => set('reason', e.target.value)}
              required
              minLength={3}
            />
          </label>
        </div>

        <label className="mt-3 flex min-h-[36px] items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={form.overagePricingConfirmed}
            onChange={(e) => set('overagePricingConfirmed', e.target.checked)}
            className="h-4 w-4 accent-teal-700"
          />
          <span>Confirm overage may use the configured customer charge after included quota</span>
        </label>

        <button
          type="submit"
          disabled={busy}
          className="mt-4 min-h-[42px] w-full rounded-xl bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50 sm:w-auto"
        >
          {busy ? 'Saving…' : 'Create version'}
        </button>
      </form>

      <section className="pg-card-static p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-lg font-bold">Pricing history</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Active rules take effect at or after their effective timestamp when dispatching
              notifications.
            </p>
          </div>
          <button
            type="button"
            onClick={reload}
            className="min-h-[38px] rounded-xl border border-slate-200 px-3 py-1.5 text-sm font-medium dark:border-slate-700"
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
          <p className="py-8 text-center text-sm text-slate-500">Loading pricing…</p>
        ) : !rules.length ? (
          <p className="py-8 text-center text-sm text-slate-500">
            No notification pricing rules configured yet.
          </p>
        ) : (
          <>
            {/* Mobile Cards */}
            <div className="mt-4 space-y-3 md:hidden">
              {rules.map((r) => (
                <article
                  key={r.id}
                  className="rounded-xl border border-slate-200/90 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950/60"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-slate-900 dark:text-white">
                        {r.organizationName ?? 'Global'}
                        {r.organizationId ? ` (#${r.organizationId})` : ''}
                      </p>
                      <p className="break-all font-mono text-xs text-slate-500">
                        {r.messageCategory}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        r.isActive
                          ? 'bg-emerald-50 text-[#065F46] dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      {r.isActive ? 'Active' : 'Inactive'}
                    </span>
                  </div>

                  <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <dt className="text-slate-500">Provider / Channel</dt>
                      <dd className="font-medium">
                        {r.provider} / {r.channel}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Funding</dt>
                      <dd className="font-medium">{r.fundingSource}</dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Provider Cost</dt>
                      <dd className="font-mono">{r.unitCostPaise} paise</dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Customer Charge</dt>
                      <dd className="font-mono">{r.customerChargePaise} paise</dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Allowance</dt>
                      <dd>
                        {r.includedAllowancePerMonth} + {r.freeQuotaPerBedPerMonth}/bed
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Effective</dt>
                      <dd className="tabular-nums">{formatDateTimeIST(r.effectiveFrom)}</dd>
                    </div>
                  </dl>

                  <button
                    type="button"
                    onClick={() => {
                      setToggleError(null);
                      setToggleReason('');
                      setToggleTarget(r);
                    }}
                    className="mt-3 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900"
                  >
                    {r.isActive ? 'Deactivate' : 'Activate'}
                  </button>
                </article>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="mt-3 hidden overflow-x-auto md:block">
              <table className="w-full min-w-[1000px] text-left text-sm">
                <thead>
                  <tr className="border-b text-xs text-slate-500 dark:border-slate-800">
                    <th className="p-2.5">Scope/category</th>
                    <th className="p-2.5">Provider/channel</th>
                    <th className="p-2.5">Funding</th>
                    <th className="p-2.5">Provider cost</th>
                    <th className="p-2.5">Customer charge</th>
                    <th className="p-2.5">Allowance</th>
                    <th className="p-2.5">Effective</th>
                    <th className="p-2.5">Status</th>
                    <th className="p-2.5">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {rules.map((r) => (
                    <tr key={r.id} className="border-b dark:border-slate-800">
                      <td className="p-2.5">
                        {r.organizationName ?? 'Global'}
                        {r.organizationId ? ` (#${r.organizationId})` : ''}
                        <div className="text-xs text-slate-500">{r.messageCategory}</div>
                      </td>
                      <td className="p-2.5 text-xs">
                        {r.provider} / {r.channel}
                      </td>
                      <td className="p-2.5 text-xs">{r.fundingSource}</td>
                      <td className="p-2.5 font-mono text-xs tabular-nums">
                        {r.unitCostPaise} paise
                      </td>
                      <td className="p-2.5 font-mono text-xs tabular-nums">
                        {r.customerChargePaise} paise
                      </td>
                      <td className="p-2.5 text-xs">
                        {r.includedAllowancePerMonth} + {r.freeQuotaPerBedPerMonth}/bed
                      </td>
                      <td className="p-2.5 text-xs tabular-nums">
                        {formatDateTimeIST(r.effectiveFrom)}
                      </td>
                      <td className="p-2.5 text-xs font-semibold">
                        {r.isActive ? 'Active' : 'Inactive'}
                      </td>
                      <td className="p-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            setToggleError(null);
                            setToggleReason('');
                            setToggleTarget(r);
                          }}
                          className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium dark:border-slate-700"
                        >
                          {r.isActive ? 'Deactivate' : 'Activate'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Rule Toggle Reason Modal */}
      <AccessibleModal
        open={toggleTarget !== null}
        busy={busy}
        onClose={() => setToggleTarget(null)}
        ariaLabel="Update notification pricing rule status"
        className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      >
        <div className="w-full max-w-md rounded-t-2xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:p-6 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            {toggleTarget?.isActive ? 'Deactivate' : 'Activate'} pricing rule #{toggleTarget?.id}?
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {toggleTarget?.messageCategory} · {toggleTarget?.channel}
          </p>
          <form onSubmit={confirmToggle} className="mt-4 space-y-3">
            <label className="block text-xs font-semibold">
              Reason
              <textarea
                required
                minLength={2}
                rows={3}
                value={toggleReason}
                onChange={(e) => setToggleReason(e.target.value)}
                className={`${field} mt-1`}
              />
            </label>
            {toggleError && (
              <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-400">
                {toggleError}
              </p>
            )}
            <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                disabled={busy}
                onClick={() => setToggleTarget(null)}
                className="min-h-[42px] rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="min-h-[42px] rounded-xl bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50"
              >
                {busy ? 'Updating…' : 'Confirm status'}
              </button>
            </div>
          </form>
        </div>
      </AccessibleModal>
    </div>
  );
}
