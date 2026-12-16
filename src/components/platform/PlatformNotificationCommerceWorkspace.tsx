import { useEffect, useState } from 'react';
import { Select } from '../ui/Select';
import { AccessibleModal } from '../ui/AccessibleModal';
import { formatDateTimeIST } from '../../lib/format';
import { apiFetch } from '../../lib/api';
import { useToast } from '../../context/ToastContext';

const box = 'pg-card-static p-4 sm:p-5';
const fieldClass =
  'mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';

type Commerce = {
  wallets: Array<{
    organizationId: number;
    organizationName: string;
    balancePaise: string;
    reservedBalancePaise: string;
    availableBalancePaise: string;
    lowBalanceThresholdPaise: string;
    status: string;
  }>;
  usage: Array<{
    id: number;
    organizationId: number;
    organizationName: string;
    channel: string;
    provider: string;
    messageCategory: string;
    fundingSource: string;
    providerCostPaise: string;
    customerChargePaise: string;
    deliveryState: string;
    billingStatus: string;
    outboxId: number | null;
    retryCount: number;
    pricingRuleId: number | null;
    recordedAt: string;
  }>;
  transactions: Array<{
    id: number;
    organizationId: number;
    organizationName: string;
    transactionType: string;
    direction: string;
    amountPaise: string;
    balanceAfterPaise: string;
    reason: string;
    usageLedgerId: number | null;
    createdAt: string;
  }>;
  unresolved: Array<{
    organizationId: number;
    organizationName: string;
    outboxId: number;
    channel: string;
    outboxStatus: string;
    status: string;
    customerChargePaise: string;
    updatedAt: string;
  }>;
  reconciliation: {
    deductedUsageMissingWalletDebit: Array<{
      id: number;
      organizationId: number;
      outboxId: number | null;
      customerChargePaise: string;
      recordedAt: string;
    }>;
  };
};

type Finding = {
  key: string;
  code: string;
  severity: 'INFO' | 'WARNING' | 'HIGH';
  proposedAction: string;
  explanation: string;
  organizationId: number;
  organizationName: string;
  outboxId: number;
  channel: string;
  outboxStatus: string;
  providerMessageId: string | null;
  reservationId: number | null;
  reservationStatus: string | null;
  fundingSource: string | null;
  customerChargePaise: string;
  usageId: number | null;
  walletTransactionIds: number[];
  evidence: {
    providerReferencePresent: boolean;
    providerOutcome: string;
    usageBillingStatus: string | null;
    matchingCaptureCount: number;
    matchingReleaseCount: number;
    ageMinutes: number;
  };
  createdAt: string;
};

type Reconciliation = {
  thresholdMinutes: number;
  findings: Finding[];
  walletDiscrepancies: Array<{
    walletId: number;
    organizationId: number;
    organizationName: string;
    balancePaise: string;
    ledgerBalancePaise: string;
    reservedBalancePaise: string;
    differencePaise: string;
    severity: 'HIGH';
    proposedAction: string;
  }>;
  history: Array<{
    id: number;
    organizationId: number;
    outboxId: number | null;
    action: string;
    reason: string;
    result: string;
    evidence: Record<string, unknown>;
    beforeAfter: Record<string, unknown>;
    actorName: string | null;
    idempotencyKey: string;
    createdAt: string;
  }>;
};

const paise = (v: string) => `₹${(Number(BigInt(v)) / 100).toFixed(2)}`;

export function PlatformNotificationCommerceWorkspace() {
  const { showToast } = useToast();
  const [data, setData] = useState<Commerce | null>(null);
  const [reconciliation, setReconciliation] = useState<Reconciliation | null>(null);
  const [org, setOrg] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [channel, setChannel] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [adjust, setAdjust] = useState({
    organizationId: '',
    direction: 'CREDIT',
    amountPaise: '',
    reason: '',
  });
  const [confirmAdjustOpen, setConfirmAdjustOpen] = useState(false);
  const [correction, setCorrection] = useState<{
    finding: Finding;
    reason: string;
    amountPaise: string;
  } | null>(null);

  useEffect(() => {
    let live = true;
    const q = new URLSearchParams();
    if (org) q.set('organizationId', org);
    if (from) q.set('from', new Date(from).toISOString());
    if (to) q.set('to', new Date(to).toISOString());
    if (channel) q.set('channel', channel);
    const rq = new URLSearchParams();
    if (org) rq.set('organizationId', org);
    if (from) rq.set('from', new Date(from).toISOString());
    if (to) rq.set('to', new Date(to).toISOString());
    setLoading(true);
    Promise.all([
      apiFetch<Commerce>(`/api/platform/notification-commerce?${q}`),
      apiFetch<Reconciliation>(`/api/platform/notification-commerce/reconciliation?${rq}`),
    ])
      .then(([c, r]) => {
        if (live) {
          setData(c);
          setReconciliation(r);
          setError(null);
        }
      })
      .catch((e) => {
        if (live) {
          setError(
            e instanceof Error ? e.message : 'Notification commerce records are unavailable.'
          );
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [org, from, to, channel, reload]);

  const requestAdjustmentConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !Number.isSafeInteger(Number(adjust.organizationId)) ||
      Number(adjust.organizationId) < 1
    ) {
      showToast('Enter a valid organization ID.', 'error');
      return;
    }
    setConfirmAdjustOpen(true);
  };

  const applyConfirmedAdjustment = async () => {
    setBusy(true);
    try {
      await apiFetch('/api/platform/notification-commerce/wallet-adjustments', {
        method: 'POST',
        body: JSON.stringify({
          ...adjust,
          organizationId: Number(adjust.organizationId),
          idempotencyKey,
        }),
      });
      showToast('Wallet adjustment applied and audited.');
      setConfirmAdjustOpen(false);
      setAdjust({ organizationId: '', direction: 'CREDIT', amountPaise: '', reason: '' });
      setIdempotencyKey(crypto.randomUUID());
      setReload((n) => n + 1);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Wallet adjustment failed.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const applyCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!correction || correction.reason.trim().length < 5) return;
    const { finding, reason, amountPaise } = correction;
    setBusy(true);
    try {
      await apiFetch('/api/platform/notification-commerce/reconciliation/actions', {
        method: 'POST',
        body: JSON.stringify({
          organizationId: finding.organizationId,
          outboxId: finding.outboxId,
          action: finding.proposedAction,
          reason: reason.trim(),
          ...(finding.proposedAction === 'COMPENSATING_DEBIT' ||
          finding.proposedAction === 'COMPENSATING_CREDIT'
            ? { amountPaise: amountPaise || finding.customerChargePaise }
            : {}),
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      showToast('Reconciliation action applied. Preview refreshed.');
      setCorrection(null);
      setReload((n) => n + 1);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Reconciliation action failed.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <section className={box}>
        <h2 className="font-display text-lg font-bold">Notification commerce controls</h2>
        <form
          onSubmit={requestAdjustmentConfirm}
          className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5"
        >
          <label className="text-xs font-medium">
            Organization ID
            <input
              className={fieldClass}
              value={adjust.organizationId}
              onChange={(e) => setAdjust((a) => ({ ...a, organizationId: e.target.value }))}
              inputMode="numeric"
              required
            />
          </label>
          <label className="text-xs font-medium">
            Adjustment
            <Select
              className={fieldClass}
              value={adjust.direction}
              onChange={(e) => setAdjust((a) => ({ ...a, direction: e.target.value }))}
            >
              <option value="CREDIT">Credit</option>
              <option value="DEBIT">Debit</option>
            </Select>
          </label>
          <label className="text-xs font-medium">
            Amount (paise)
            <input
              className={`${fieldClass} font-mono`}
              value={adjust.amountPaise}
              onChange={(e) => setAdjust((a) => ({ ...a, amountPaise: e.target.value }))}
              inputMode="numeric"
              required
            />
          </label>
          <label className="text-xs font-medium sm:col-span-2">
            Reason
            <input
              className={fieldClass}
              value={adjust.reason}
              onChange={(e) => setAdjust((a) => ({ ...a, reason: e.target.value }))}
              minLength={3}
              required
            />
          </label>
          <div className="sm:col-span-2 lg:col-span-5">
            <button
              type="submit"
              disabled={busy}
              className="min-h-[42px] w-full rounded-xl bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50 sm:w-auto"
            >
              {busy ? 'Applying…' : 'Apply adjustment'}
            </button>
          </div>
        </form>
        <p className="mt-2 text-xs text-slate-500">
          Debits cannot use reserved funds. Each adjustment requires a reason and writes an audit
          event.
        </p>
      </section>

      <section className={box}>
        <div className="flex flex-col gap-3 border-b border-slate-200/80 pb-4 lg:flex-row lg:items-end lg:justify-between dark:border-slate-800">
          <div>
            <h2 className="font-display text-lg font-bold">Organization wallets</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Available funds exclude reservations for in-flight delivery.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center">
            <input
              aria-label="Filter organization"
              placeholder="Organization ID"
              value={org}
              onChange={(e) => setOrg(e.target.value)}
              className={`${fieldClass} mt-0 sm:w-32`}
            />
            <div className="grid grid-cols-2 gap-2 sm:flex">
              <input
                aria-label="Usage from date"
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                className={`${fieldClass} mt-0 sm:w-36`}
              />
              <input
                aria-label="Usage to date"
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                className={`${fieldClass} mt-0 sm:w-36`}
              />
            </div>
            <div className="grid grid-cols-2 gap-2 sm:flex">
              <Select
                aria-label="Filter channel"
                value={channel}
                onChange={(e) => setChannel(e.target.value)}
                className={`${fieldClass} mt-0 sm:w-36`}
              >
                <option value="">All channels</option>
                <option>EMAIL</option>
                <option>WHATSAPP</option>
                <option>IN_APP</option>
              </Select>
              <button
                type="button"
                onClick={() => setReload((n) => n + 1)}
                className="min-h-[40px] rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium dark:border-slate-700"
              >
                Refresh
              </button>
            </div>
          </div>
        </div>

        {error && (
          <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">
            {error}
          </p>
        )}

        {loading ? (
          <p className="py-6 text-center text-sm text-slate-500">Loading commerce records…</p>
        ) : !data?.wallets.length ? (
          <p className="py-6 text-center text-sm text-slate-500">
            No wallets have been created by a priced delivery or adjustment.
          </p>
        ) : (
          <>
            {/* Mobile Wallet Cards */}
            <div className="mt-4 space-y-3 md:hidden">
              {data.wallets.map((w) => {
                const isLow = BigInt(w.availableBalancePaise) <= BigInt(w.lowBalanceThresholdPaise);
                return (
                  <article
                    key={w.organizationId}
                    className="rounded-xl border border-slate-200/90 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950/60"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-semibold text-slate-900 dark:text-white">
                        {w.organizationName} · #{w.organizationId}
                      </p>
                      <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                        {w.status}
                        {isLow ? ' · Low' : ''}
                      </span>
                    </div>
                    <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
                      <div>
                        <dt className="text-slate-500">Available</dt>
                        <dd className="font-mono font-semibold tabular-nums">
                          {paise(w.availableBalancePaise)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Reserved</dt>
                        <dd className="font-mono tabular-nums">
                          {paise(w.reservedBalancePaise)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Balance</dt>
                        <dd className="font-mono tabular-nums">{paise(w.balancePaise)}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Low Threshold</dt>
                        <dd className="font-mono tabular-nums">
                          {paise(w.lowBalanceThresholdPaise)}
                        </dd>
                      </div>
                    </dl>
                  </article>
                );
              })}
            </div>

            {/* Desktop Wallet Table */}
            <div className="mt-3 hidden overflow-x-auto md:block">
              <table className="w-full min-w-[680px] text-left text-sm">
                <thead>
                  <tr className="border-b text-xs text-slate-500 dark:border-slate-800">
                    <th className="p-2.5">Organization</th>
                    <th className="p-2.5">Available</th>
                    <th className="p-2.5">Reserved</th>
                    <th className="p-2.5">Balance</th>
                    <th className="p-2.5">Threshold</th>
                    <th className="p-2.5">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.wallets.map((w) => (
                    <tr key={w.organizationId} className="border-b dark:border-slate-800">
                      <td className="p-2.5">
                        {w.organizationName} · #{w.organizationId}
                      </td>
                      <td className="p-2.5 font-mono tabular-nums">
                        {paise(w.availableBalancePaise)}
                      </td>
                      <td className="p-2.5 font-mono tabular-nums">
                        {paise(w.reservedBalancePaise)}
                      </td>
                      <td className="p-2.5 font-mono tabular-nums">{paise(w.balancePaise)}</td>
                      <td className="p-2.5 font-mono tabular-nums">
                        {paise(w.lowBalanceThresholdPaise)}
                      </td>
                      <td className="p-2.5">
                        {w.status}
                        {BigInt(w.availableBalancePaise) <= BigInt(w.lowBalanceThresholdPaise)
                          ? ' · Low'
                          : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {(reconciliation?.walletDiscrepancies?.length ?? 0) > 0 && (
        <section className={box}>
          <h2 className="font-display text-lg font-bold">Wallet balance reconciliation</h2>
          <p className="text-sm text-slate-500">
            Compares current balance with immutable credits and debits. Reservation and release
            entries affect reserved funds only. Review evidence before applying a reasoned
            adjustment.
          </p>
          <div className="mt-3 space-y-2">
            {reconciliation?.walletDiscrepancies.map((w) => (
              <article
                key={w.walletId}
                className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm dark:border-red-900/50 dark:bg-red-950/30"
              >
                <p className="break-words">
                  <b>
                    {w.organizationName} · Wallet #{w.walletId}
                  </b>{' '}
                  · current {paise(w.balancePaise)} · transaction total{' '}
                  {paise(w.ledgerBalancePaise)} · difference {paise(w.differencePaise)} ·{' '}
                  {w.severity}
                </p>
                <button
                  type="button"
                  className="mt-2 min-h-[36px] rounded-lg border border-red-700 px-3 py-1.5 text-xs font-semibold"
                  onClick={() =>
                    setAdjust({
                      organizationId: String(w.organizationId),
                      direction: BigInt(w.differencePaise) > 0n ? 'DEBIT' : 'CREDIT',
                      amountPaise: String(
                        BigInt(w.differencePaise) > 0n
                          ? BigInt(w.differencePaise)
                          : -BigInt(w.differencePaise)
                      ),
                      reason: `Reconciliation for wallet ${w.walletId}: `,
                    })
                  }
                >
                  Review reasoned adjustment
                </button>
              </article>
            ))}
          </div>
        </section>
      )}

      <section className={box}>
        <h2 className="font-display text-lg font-bold">Reconciliation preview</h2>
        <p className="text-sm text-slate-500">
          Preview is read-only. Unknown outcomes remain held. Financial actions require provider
          evidence, a reason and confirmation.
        </p>
        {loading ? (
          <p className="py-5 text-center text-sm text-slate-500">Building discrepancy preview…</p>
        ) : (
          <div className="mt-3 space-y-3">
            {reconciliation?.findings.map((f) => (
              <article
                key={f.key}
                className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm dark:border-amber-900/50 dark:bg-amber-950/20"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <strong>{f.code.replaceAll('_', ' ')}</strong>
                  <span className="rounded bg-white px-2 py-0.5 text-xs font-semibold dark:bg-slate-900">
                    {f.severity}
                  </span>
                  <span className="break-words text-slate-600 dark:text-slate-300">
                    {f.organizationName} · #{f.organizationId} · Message #{f.outboxId}
                  </span>
                </div>
                <p className="mt-2 break-words">{f.explanation}</p>
                <p className="mt-1 break-words text-xs text-slate-600 dark:text-slate-400">
                  Evidence: provider state {f.outboxStatus}; provider reference{' '}
                  {f.evidence.providerReferencePresent ? 'present' : 'missing'}; reservation{' '}
                  {f.reservationStatus ?? 'missing'}; usage {f.usageId ?? 'missing'}; wallet
                  transactions {f.walletTransactionIds.length}.
                </p>
                <p className="mt-1 text-xs">
                  Proposed action: <b>{f.proposedAction.replaceAll('_', ' ')}</b>
                  {f.proposedAction.includes('DEBIT') ? ` · ${paise(f.customerChargePaise)}` : ''}
                </p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    setCorrection({ finding: f, reason: '', amountPaise: f.customerChargePaise })
                  }
                  className="mt-3 min-h-[38px] rounded-xl border border-amber-700 px-3 py-1.5 text-xs font-semibold"
                >
                  Review proposed action
                </button>
              </article>
            ))}
            {!reconciliation?.findings.length && (
              <p className="py-6 text-center text-sm text-slate-500">
                No discrepancies found for these filters.
              </p>
            )}
          </div>
        )}
      </section>

      <section className={box}>
        <h2 className="font-display text-lg font-bold">Unresolved reservations</h2>
        <p className="text-sm text-slate-500">
          Unknown provider outcomes retain funds pending provider evidence or an audited decision.
        </p>
        <div className="mt-3 space-y-2">
          {data?.unresolved.map((r) => (
            <p
              key={`${r.organizationId}-${r.outboxId}`}
              className="break-words rounded-xl bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950/30 dark:text-amber-100"
            >
              {r.organizationName} · Message #{r.outboxId} · {r.channel} · {r.status}/
              {r.outboxStatus} · held {paise(r.customerChargePaise)} · {formatDateTimeIST(r.updatedAt)}
            </p>
          ))}
          {!data?.unresolved.length && (
            <p className="py-5 text-center text-sm text-slate-500">No held reservations.</p>
          )}
        </div>
      </section>

      <section className={box}>
        <h2 className="font-display text-lg font-bold">Usage ledger</h2>
        {!data?.usage.length ? (
          <p className="py-6 text-center text-sm text-slate-500">
            No usage records for these filters.
          </p>
        ) : (
          <>
            {/* Mobile Usage Cards */}
            <div className="mt-3 space-y-3 md:hidden">
              {data.usage.map((u) => (
                <article
                  key={u.id}
                  className="rounded-xl border border-slate-200/90 bg-[#FAFCFB] p-4 dark:border-slate-800 dark:bg-slate-950/60"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-900 dark:text-white">
                        {u.organizationName} · #{u.organizationId}
                      </p>
                      <p className="text-xs text-slate-500">{formatDateTimeIST(u.recordedAt)}</p>
                    </div>
                    <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      {u.channel}
                    </span>
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <dt className="text-slate-500">Category</dt>
                      <dd className="break-all font-medium">{u.messageCategory}</dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Funding</dt>
                      <dd className="font-medium">{u.fundingSource}</dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Provider cost</dt>
                      <dd className="font-mono">{paise(u.providerCostPaise)}</dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Customer charge</dt>
                      <dd className="font-mono font-semibold">{paise(u.customerChargePaise)}</dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="text-slate-500">Delivery / Billing</dt>
                      <dd>
                        {u.deliveryState} / {u.billingStatus}
                        {u.retryCount ? ` · ${u.retryCount} retries` : ''} · Message #{u.outboxId} ·
                        Rule #{u.pricingRuleId ?? '—'}
                      </dd>
                    </div>
                  </dl>
                </article>
              ))}
            </div>

            {/* Desktop Usage Table */}
            <div className="mt-3 hidden overflow-x-auto md:block">
              <table className="w-full min-w-[1000px] text-left text-sm">
                <thead>
                  <tr className="border-b text-xs text-slate-500 dark:border-slate-800">
                    <th className="p-2.5">Organization/date</th>
                    <th className="p-2.5">Category/channel</th>
                    <th className="p-2.5">Funding</th>
                    <th className="p-2.5">Delivery / billing</th>
                    <th className="p-2.5">Provider cost estimate</th>
                    <th className="p-2.5">Customer charge</th>
                    <th className="p-2.5">Reference</th>
                  </tr>
                </thead>
                <tbody>
                  {data.usage.map((u) => (
                    <tr key={u.id} className="border-b dark:border-slate-800">
                      <td className="p-2.5">
                        {u.organizationName} · #{u.organizationId}
                        <div className="text-xs text-slate-500">
                          {formatDateTimeIST(u.recordedAt)}
                        </div>
                      </td>
                      <td className="p-2.5">
                        {u.messageCategory} / {u.channel}
                      </td>
                      <td className="p-2.5">{u.fundingSource}</td>
                      <td className="p-2.5">
                        {u.deliveryState} / {u.billingStatus}
                        {u.retryCount ? ` · ${u.retryCount} retries` : ''}
                      </td>
                      <td className="p-2.5 font-mono">{paise(u.providerCostPaise)}</td>
                      <td className="p-2.5 font-mono">{paise(u.customerChargePaise)}</td>
                      <td className="p-2.5">
                        Message #{u.outboxId} · Rule #{u.pricingRuleId ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <section className={box}>
        <h2 className="font-display text-lg font-bold">Reconciliation action history</h2>
        <div className="mt-3 space-y-2">
          {reconciliation?.history.map((h) => (
            <article key={h.id} className="rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-800">
              <p className="break-words">
                <b>{h.action.replaceAll('_', ' ')}</b> · {h.result} · Org #{h.organizationId}
                {h.outboxId ? ` · Message #${h.outboxId}` : ''} · {formatDateTimeIST(h.createdAt)}
              </p>
              <p className="mt-0.5 break-all text-xs text-slate-500">
                {h.actorName ?? 'Platform admin'} · {h.reason} · {h.idempotencyKey}
              </p>
              <p className="mt-1 text-xs">
                Evidence and before/after values are retained with the audit entry.
              </p>
            </article>
          ))}
          {!reconciliation?.history.length && (
            <p className="py-5 text-center text-sm text-slate-500">
              No reconciliation actions recorded.
            </p>
          )}
        </div>
      </section>

      {/* Wallet Adjustment Confirm Modal */}
      <AccessibleModal
        open={confirmAdjustOpen}
        busy={busy}
        onClose={() => setConfirmAdjustOpen(false)}
        ariaLabel="Confirm wallet adjustment"
        className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      >
        <div className="w-full max-w-md rounded-t-2xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:p-6 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            Confirm wallet {adjust.direction === 'CREDIT' ? 'credit' : 'debit'}
          </h3>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
            {adjust.direction === 'CREDIT' ? 'Credit' : 'Debit'} {adjust.amountPaise} paise for
            Organization #{adjust.organizationId}? This updates the wallet balance and writes an
            immutable audit record.
          </p>
          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmAdjustOpen(false)}
              className="min-h-[42px] rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium dark:border-slate-700"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void applyConfirmedAdjustment()}
              className="min-h-[42px] rounded-xl bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50"
            >
              {busy ? 'Applying…' : 'Confirm adjustment'}
            </button>
          </div>
        </div>
      </AccessibleModal>

      {/* Reconciliation Action Modal */}
      <AccessibleModal
        open={correction !== null}
        busy={busy}
        onClose={() => setCorrection(null)}
        ariaLabel="Confirm reconciliation correction"
        className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      >
        {correction && (
          <div className="w-full max-w-md rounded-t-2xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:p-6 dark:border-slate-800 dark:bg-slate-900">
            <h3 id="recon-dialog-title" className="font-display text-lg font-bold">
              Confirm {correction.finding.proposedAction.replaceAll('_', ' ').toLowerCase()}
            </h3>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
              {correction.finding.organizationName} · Message #{correction.finding.outboxId} ·{' '}
              {correction.finding.outboxStatus} · Reservation{' '}
              {correction.finding.reservationStatus ?? 'missing'}
            </p>
            <form onSubmit={applyCorrection} className="mt-4 space-y-3">
              {(correction.finding.proposedAction === 'COMPENSATING_CREDIT' ||
                correction.finding.proposedAction === 'COMPENSATING_DEBIT') && (
                <label className="block text-xs font-semibold">
                  Amount (paise)
                  <input
                    className={fieldClass}
                    value={correction.amountPaise}
                    onChange={(e) =>
                      setCorrection((c) => (c ? { ...c, amountPaise: e.target.value } : c))
                    }
                    inputMode="numeric"
                  />
                </label>
              )}
              <label className="block text-xs font-semibold">
                Mandatory reason (min 5 characters)
                <textarea
                  className={fieldClass}
                  value={correction.reason}
                  onChange={(e) =>
                    setCorrection((c) => (c ? { ...c, reason: e.target.value } : c))
                  }
                  minLength={5}
                  maxLength={500}
                  rows={3}
                  required
                />
              </label>
              <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setCorrection(null)}
                  className="min-h-[42px] rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium dark:border-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy || correction.reason.trim().length < 5}
                  className="min-h-[42px] rounded-xl bg-amber-700 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                >
                  {busy ? 'Applying…' : 'Confirm correction'}
                </button>
              </div>
            </form>
          </div>
        )}
      </AccessibleModal>
    </div>
  );
}
