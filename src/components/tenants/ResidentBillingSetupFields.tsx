import React, { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { Select } from '../ui/Select';
import {
  addMonthsToYearMonth,
  calculateAdmissionInvoice,
  compareYearMonth,
  formatYearMonthLabel,
  listYearMonthsRange,
} from '../../lib/billing';
import { formatDateIN, formatINR } from '../../lib/format';

export type CurrentMonthBillingStatus = 'UNPAID' | 'PARTIAL' | 'PAID' | 'START_NEXT_MONTH';

export interface PastDueDraftItem {
  periodMonth: string;
  dueAmount: number;
  note: string;
}

export type BillingBasisChoice = 'FULL_MONTH' | 'PRO_RATA';

export interface ResidentBillingSetupValue {
  joiningMonth: string;
  joinDate: string;
  monthlyRent: number;
  securityDeposit?: number;
  currentMonthStatus: CurrentMonthBillingStatus;
  billingBasis?: BillingBasisChoice;
  currentMonthPartialDue: number;
  hasPastDues: boolean;
  pastDues: PastDueDraftItem[];
}

interface ResidentBillingSetupFieldsProps {
  value: ResidentBillingSetupValue;
  onChange: (updater: (prev: ResidentBillingSetupValue) => ResidentBillingSetupValue) => void;
  showDeposit?: boolean;
  isTe?: boolean;
  joiningMonthInputId?: string;
}

export function ResidentBillingSetupFields({
  value,
  onChange,
  showDeposit = true,
  isTe = false,
  joiningMonthInputId = 'billing-joining-month',
}: ResidentBillingSetupFieldsProps) {
  const todayStr = useMemo(() => {
    const now = new Date();
    const ist = new Date(now.getTime() + 330 * 60_000);
    return ist.toISOString().slice(0, 10);
  }, []);
  const currentYm = todayStr.slice(0, 7);
  const previousYm = useMemo(() => addMonthsToYearMonth(currentYm, -1), [currentYm]);

  const [showExactJoinDate, setShowExactJoinDate] = useState(false);
  const [specificPastMonth, setSpecificPastMonth] = useState('');
  const [pastDueRangeOpen, setPastDueRangeOpen] = useState(false);
  const [pastDueRangeFrom, setPastDueRangeFrom] = useState('');
  const [pastDueRangeTo, setPastDueRangeTo] = useState('');

  const isPriorJoining = compareYearMonth(value.joiningMonth, currentYm) < 0;
  const billingBasis: BillingBasisChoice = value.billingBasis ?? 'FULL_MONTH';

  const fallbackPastStartYm = useMemo(() => addMonthsToYearMonth(currentYm, -24), [currentYm]);

  const eligiblePastMonths = useMemo(() => {
    const startYm = isPriorJoining ? value.joiningMonth : fallbackPastStartYm;
    return listYearMonthsRange(startYm, previousYm);
  }, [isPriorJoining, value.joiningMonth, fallbackPastStartYm, previousYm]);

  const unaddedPastMonths = useMemo(() => {
    const added = new Set(value.pastDues.map((p) => p.periodMonth));
    return eligiblePastMonths.filter((m) => !added.has(m));
  }, [eligiblePastMonths, value.pastDues]);

  const admissionPreview = useMemo(() => {
    return calculateAdmissionInvoice({
      monthlyRent: Math.max(0, Number(value.monthlyRent) || 0),
      joinDate: value.joinDate || todayStr,
      gstRatePct: 0,
      dueDaysAfterInvoice: 5,
      asOfDate: todayStr,
    });
  }, [value.monthlyRent, value.joinDate, todayStr]);

  const currentMonthChargeAmount = useMemo(() => {
    if (!isPriorJoining && billingBasis === 'PRO_RATA') {
      return admissionPreview.amount;
    }
    return Math.max(0, Number(value.monthlyRent) || 0);
  }, [isPriorJoining, billingBasis, admissionPreview.amount, value.monthlyRent]);

  const currentMonthDuePreview = useMemo(() => {
    if (value.currentMonthStatus === 'PAID' || value.currentMonthStatus === 'START_NEXT_MONTH') return 0;
    if (value.currentMonthStatus === 'PARTIAL') {
      return Math.max(0, Math.round(value.currentMonthPartialDue || 0));
    }
    return currentMonthChargeAmount;
  }, [
    value.currentMonthStatus,
    value.currentMonthPartialDue,
    currentMonthChargeAmount,
  ]);

  const pastDuesTotal = useMemo(() => {
    if (!value.hasPastDues) return 0;
    return value.pastDues.reduce((sum, item) => sum + Math.max(0, Math.round(item.dueAmount || 0)), 0);
  }, [value.hasPastDues, value.pastDues]);

  const totalCombinedDue = currentMonthDuePreview + pastDuesTotal;

  return (
    <div className="space-y-4">
      <div className={`grid grid-cols-1 gap-3 ${showDeposit ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
        <div className="min-w-0">
          <label
            htmlFor={joiningMonthInputId}
            className="block text-xs font-medium text-slate-700 dark:text-slate-300"
          >
            {isTe ? 'చేరిన నెల & సంవత్సరం *' : 'Joining Month & Year *'}
          </label>
          <input
            id={joiningMonthInputId}
            type="month"
            max={currentYm}
            value={value.joiningMonth}
            onChange={(e) => {
              const nextYm = e.target.value || currentYm;
              const clampedYm = compareYearMonth(nextYm, currentYm) > 0 ? currentYm : nextYm;
              onChange((prev) => ({
                ...prev,
                joiningMonth: clampedYm,
                joinDate: clampedYm === currentYm ? todayStr : `${clampedYm}-01`,
                pastDues: prev.pastDues.filter(
                  (p) =>
                    compareYearMonth(p.periodMonth, clampedYm) >= 0 &&
                    compareYearMonth(p.periodMonth, previousYm) <= 0
                ),
                hasPastDues:
                  compareYearMonth(clampedYm, currentYm) < 0 ? prev.hasPastDues : false,
              }));
            }}
            className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
          <button
            type="button"
            onClick={() => setShowExactJoinDate((v) => !v)}
            className="mt-1 text-[11px] font-medium text-emerald-700 hover:underline dark:text-emerald-400"
          >
            {showExactJoinDate ? 'Hide exact move-in date' : `Exact date: ${value.joinDate}`}
          </button>
        </div>

        <div className="min-w-0">
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Monthly Rent (₹) *
          </label>
          <input
            type="number"
            inputMode="numeric"
            min={1000}
            value={value.monthlyRent || ''}
            onChange={(e) => {
              const nextRent = Number(e.target.value);
              onChange((prev) => ({
                ...prev,
                monthlyRent: nextRent,
                currentMonthPartialDue:
                  prev.currentMonthStatus === 'PARTIAL' && prev.currentMonthPartialDue === 0
                    ? Math.max(0, nextRent)
                    : prev.currentMonthPartialDue,
              }));
            }}
            className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 font-mono text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
        </div>

        {showDeposit && (
          <div className="min-w-0">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Security Deposit (₹)
            </label>
            <input
              type="number"
              inputMode="numeric"
              min={0}
              value={value.securityDeposit ?? 0}
              onChange={(e) =>
                onChange((prev) => ({ ...prev, securityDeposit: Number(e.target.value) || 0 }))
              }
              className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 font-mono text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
        )}
      </div>

      {showExactJoinDate && (
        <div className="min-w-0">
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Exact Move-In Date
          </label>
          <input
            type="date"
            value={value.joinDate}
            onChange={(e) => {
              const val = e.target.value || todayStr;
              onChange((prev) => ({
                ...prev,
                joinDate: val,
                joiningMonth: val.slice(0, 7),
              }));
            }}
            className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
        </div>
      )}

      {/* Current Month Billing Status */}
      <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
        <div>
          <p className="text-xs font-bold text-slate-900 dark:text-white">
            {isTe
              ? `${formatYearMonthLabel(currentYm)} అద్దె స్థితి`
              : `Current Month (${formatYearMonthLabel(currentYm)})`}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {isPriorJoining
              ? `Existing resident status for ${formatYearMonthLabel(currentYm)} — auto-bills from next month.`
              : `Due date: ${formatDateIN(admissionPreview.dueDate)} (${
                  billingBasis === 'PRO_RATA' && admissionPreview.isProRata
                    ? `Pro-rata ${admissionPreview.billableDays}/${admissionPreview.totalDaysInMonth}d`
                    : 'Full 30-day / monthly'
                }).`}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2">
          {(
            [
              {
                id: 'UNPAID',
                title: isTe ? 'చెల్లించలేదు (Unpaid)' : 'Unpaid',
                sub: formatINR(currentMonthChargeAmount),
              },
              {
                id: 'PARTIAL',
                title: isTe ? 'పాక్షిక బాకీ' : 'Partially Paid',
                sub: 'Enter balance due',
              },
              {
                id: 'PAID',
                title: isTe ? 'చెల్లించారు (Paid)' : 'Paid',
                sub: `${formatINR(currentMonthChargeAmount)} settled · ₹0 due`,
              },
              {
                id: 'START_NEXT_MONTH',
                title: isTe ? 'వచ్చే నెల నుండి' : 'Start Next Month',
                sub: 'Skip this month',
              },
            ] as const
          ).map((opt) => {
            const active = value.currentMonthStatus === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  onChange((prev) => ({
                    ...prev,
                    currentMonthStatus: opt.id,
                    billingBasis: opt.id === 'PAID' ? 'FULL_MONTH' : prev.billingBasis ?? 'FULL_MONTH',
                    currentMonthPartialDue:
                      opt.id === 'PARTIAL' && prev.currentMonthPartialDue <= 0
                        ? Math.max(1, Math.round((prev.monthlyRent || 6000) / 2))
                        : prev.currentMonthPartialDue,
                  }))
                }
                className={`flex min-h-[48px] flex-col items-start justify-center rounded-xl border px-3 py-2 text-left transition-colors ${
                  active
                    ? 'border-[#065F46] bg-emerald-500/12 text-[#065F46] dark:border-emerald-400 dark:bg-emerald-500/15 dark:text-emerald-300'
                    : 'border-slate-200 bg-white text-slate-800 hover:border-emerald-500/40 dark:border-slate-800 dark:bg-[#0B1220] dark:text-slate-200'
                }`}
              >
                <span className="text-xs font-semibold">{opt.title}</span>
                <span className="text-[11px] opacity-80">{opt.sub}</span>
              </button>
            );
          })}
        </div>

        {!isPriorJoining &&
          (value.currentMonthStatus === 'PAID' || value.currentMonthStatus === 'UNPAID') && (
            <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-[#0B1220]">
              <p className="text-[11px] font-semibold text-slate-800 dark:text-slate-200">
                {value.currentMonthStatus === 'PAID'
                  ? 'Paid for Full 30 Days (Not pro-rated) or Pro-rated?'
                  : 'Charge Full 30 Days (Not pro-rated) or Pro-rated by move-in date?'}
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  aria-pressed={billingBasis === 'FULL_MONTH'}
                  onClick={() =>
                    onChange((prev) => ({
                      ...prev,
                      billingBasis: 'FULL_MONTH',
                    }))
                  }
                  className={`flex min-h-[44px] flex-col items-start justify-center rounded-xl border px-3 py-2 text-left transition-colors ${
                    billingBasis === 'FULL_MONTH'
                      ? 'border-[#065F46] bg-emerald-500/12 text-[#065F46] dark:border-emerald-400 dark:bg-emerald-500/15 dark:text-emerald-300'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-emerald-500/40 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300'
                  }`}
                >
                  <span className="text-xs font-semibold">
                    Full 30 Days / Month (Not pro-rated)
                  </span>
                  <span className="font-mono text-[11px] opacity-85">
                    {formatINR(value.monthlyRent || 0)}
                  </span>
                </button>
                <button
                  type="button"
                  aria-pressed={billingBasis === 'PRO_RATA'}
                  onClick={() =>
                    onChange((prev) => ({
                      ...prev,
                      billingBasis: 'PRO_RATA',
                    }))
                  }
                  className={`flex min-h-[44px] flex-col items-start justify-center rounded-xl border px-3 py-2 text-left transition-colors ${
                    billingBasis === 'PRO_RATA'
                      ? 'border-[#065F46] bg-emerald-500/12 text-[#065F46] dark:border-emerald-400 dark:bg-emerald-500/15 dark:text-emerald-300'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-emerald-500/40 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300'
                  }`}
                >
                  <span className="text-xs font-semibold">
                    Pro-rated ({admissionPreview.billableDays}/{admissionPreview.totalDaysInMonth} days)
                  </span>
                  <span className="font-mono text-[11px] opacity-85">
                    {formatINR(admissionPreview.amount)} (from {formatDateIN(value.joinDate)})
                  </span>
                </button>
              </div>
            </div>
          )}

        {value.currentMonthStatus === 'PARTIAL' && (
          <div className="min-w-0 pt-1">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Remaining Unpaid Balance for {formatYearMonthLabel(currentYm)} (₹) *
            </label>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              value={value.currentMonthPartialDue || ''}
              onChange={(e) =>
                onChange((prev) => ({
                  ...prev,
                  currentMonthPartialDue: Math.max(0, Number(e.target.value) || 0),
                }))
              }
              placeholder="e.g., 2000"
              className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 font-mono text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-[#050A14] dark:text-slate-100"
            />
          </div>
        )}
      </div>

      {/* Exception-Based Past Months Dues (Always available to toggle on) */}
      <div className="space-y-3 rounded-xl border border-orange-500/30 bg-orange-50/50 p-3.5 dark:border-orange-500/30 dark:bg-[#131822]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-bold text-slate-900 dark:text-white">
              Any unpaid dues from before {formatYearMonthLabel(currentYm)}?
            </p>
            <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">
              {value.hasPastDues
                ? 'Add only months with unpaid balances. All other past months stay paid.'
                : 'Default: All past months assumed paid (₹0 due).'}
            </p>
          </div>
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-900">
            <button
              type="button"
              onClick={() => onChange((prev) => ({ ...prev, hasPastDues: false }))}
              className={`min-h-[32px] rounded-md px-3 py-1 ${
                !value.hasPastDues ? 'bg-emerald-600 text-white' : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              No (All Paid)
            </button>
            <button
              type="button"
              onClick={() =>
                onChange((prev) => {
                  const needsRollBack = compareYearMonth(prev.joiningMonth, currentYm) >= 0;
                  return {
                    ...prev,
                    hasPastDues: true,
                    ...(needsRollBack
                      ? { joiningMonth: previousYm, joinDate: `${previousYm}-01` }
                      : {}),
                  };
                })
              }
              className={`min-h-[32px] rounded-md px-3 py-1 ${
                value.hasPastDues ? 'bg-orange-600 text-white' : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              Yes, Add Dues
            </button>
          </div>
        </div>

        {value.hasPastDues && (
          <div className="space-y-3 pt-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {[1, 2, 3].map((count) => {
                const available = eligiblePastMonths.slice(-count);
                if (available.length === 0) return null;
                return (
                  <button
                    key={count}
                    type="button"
                    onClick={() => {
                      const existingSet = new Set(value.pastDues.map((p) => p.periodMonth));
                      const additions = available
                        .filter((m) => !existingSet.has(m))
                        .map((m) => ({
                          periodMonth: m,
                          dueAmount: Math.max(1000, value.monthlyRent || 6000),
                          note: '',
                        }));
                      if (additions.length === 0) return;
                      onChange((prev) => {
                        const nextList = [...prev.pastDues, ...additions].sort((a, b) =>
                          compareYearMonth(a.periodMonth, b.periodMonth)
                        );
                        const earliestYm = nextList[0]?.periodMonth;
                        const widenJoin =
                          earliestYm && compareYearMonth(earliestYm, prev.joiningMonth) < 0;
                        return {
                          ...prev,
                          ...(widenJoin
                            ? { joiningMonth: earliestYm, joinDate: `${earliestYm}-01` }
                            : {}),
                          pastDues: nextList,
                        };
                      });
                    }}
                    className="inline-flex min-h-[34px] items-center rounded-lg border border-orange-500/40 bg-white px-2.5 py-1 text-xs font-semibold text-orange-800 hover:bg-orange-500/10 dark:border-orange-500/40 dark:bg-slate-900 dark:text-orange-300"
                  >
                    + Last {count} {count === 1 ? 'month' : 'months'}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setPastDueRangeOpen((v) => !v)}
                className="inline-flex min-h-[34px] items-center rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              >
                Bulk range
              </button>
            </div>

            {unaddedPastMonths.length > 0 && (
              <div className="flex flex-wrap gap-2">
                <Select
                  aria-label="Select specific past month"
                  value={specificPastMonth}
                  onChange={(e) => {
                    const ym = e.target.value;
                    if (!ym) return;
                    onChange((prev) => {
                      const widenJoin = compareYearMonth(ym, prev.joiningMonth) < 0;
                      return {
                        ...prev,
                        ...(widenJoin ? { joiningMonth: ym, joinDate: `${ym}-01` } : {}),
                        pastDues: [
                          ...prev.pastDues,
                          {
                            periodMonth: ym,
                            dueAmount: Math.max(1000, prev.monthlyRent || 6000),
                            note: '',
                          },
                        ].sort((a, b) => compareYearMonth(a.periodMonth, b.periodMonth)),
                      };
                    });
                    setSpecificPastMonth('');
                  }}
                  className="min-h-[40px] min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  <option value="">+ Add specific month...</option>
                  {[...unaddedPastMonths].reverse().map((m) => (
                    <option key={m} value={m}>
                      {formatYearMonthLabel(m)}
                    </option>
                  ))}
                </Select>
              </div>
            )}

            {pastDueRangeOpen && eligiblePastMonths.length > 0 && (
              <div className="flex flex-wrap items-end gap-2 rounded-xl border border-slate-200 bg-white/80 p-2.5 text-xs dark:border-slate-700 dark:bg-slate-900/80">
                <div className="min-w-[110px] flex-1">
                  <label className="block text-[11px] text-slate-500">From</label>
                  <Select
                    value={pastDueRangeFrom || eligiblePastMonths[0] || ''}
                    onChange={(e) => setPastDueRangeFrom(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    {eligiblePastMonths.map((m) => (
                      <option key={m} value={m}>
                        {formatYearMonthLabel(m)}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="min-w-[110px] flex-1">
                  <label className="block text-[11px] text-slate-500">To</label>
                  <Select
                    value={pastDueRangeTo || previousYm}
                    onChange={(e) => setPastDueRangeTo(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    {eligiblePastMonths.map((m) => (
                      <option key={m} value={m}>
                        {formatYearMonthLabel(m)}
                      </option>
                    ))}
                  </Select>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const fromYm = pastDueRangeFrom || eligiblePastMonths[0]!;
                    const toYm = pastDueRangeTo || previousYm;
                    const monthsInRange = listYearMonthsRange(fromYm, toYm).filter((m) =>
                      eligiblePastMonths.includes(m)
                    );
                    const existingSet = new Set(value.pastDues.map((p) => p.periodMonth));
                    const additions = monthsInRange
                      .filter((m) => !existingSet.has(m))
                      .map((m) => ({
                        periodMonth: m,
                        dueAmount: Math.max(1000, value.monthlyRent || 6000),
                        note: '',
                      }));
                    onChange((prev) => {
                      const nextList = [...prev.pastDues, ...additions].sort((a, b) =>
                        compareYearMonth(a.periodMonth, b.periodMonth)
                      );
                      const earliestYm = nextList[0]?.periodMonth;
                      const widenJoin =
                        earliestYm && compareYearMonth(earliestYm, prev.joiningMonth) < 0;
                      return {
                        ...prev,
                        ...(widenJoin
                          ? { joiningMonth: earliestYm, joinDate: `${earliestYm}-01` }
                          : {}),
                        pastDues: nextList,
                      };
                    });
                    setPastDueRangeOpen(false);
                  }}
                  className="inline-flex h-9 items-center rounded-lg bg-orange-600 px-3 font-semibold text-white hover:bg-orange-500"
                >
                  Add Range
                </button>
              </div>
            )}

            {value.pastDues.length > 0 && (
              <div className="space-y-2">
                {value.pastDues.map((item) => (
                  <div
                    key={item.periodMonth}
                    className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-2.5 dark:border-slate-800 dark:bg-[#0B1220]"
                  >
                    <span className="min-w-[82px] text-xs font-semibold text-slate-900 dark:text-white">
                      {formatYearMonthLabel(item.periodMonth)}
                    </span>
                    <div className="flex min-w-[110px] flex-1 items-center gap-1">
                      <span className="text-xs text-slate-500">₹</span>
                      <input
                        type="number"
                        inputMode="numeric"
                        min={1}
                        value={item.dueAmount || ''}
                        aria-label={`Due amount for ${formatYearMonthLabel(item.periodMonth)}`}
                        onChange={(e) => {
                          const val = Math.max(0, Number(e.target.value) || 0);
                          onChange((prev) => ({
                            ...prev,
                            pastDues: prev.pastDues.map((p) =>
                              p.periodMonth === item.periodMonth ? { ...p, dueAmount: val } : p
                            ),
                          }));
                        }}
                        className="h-9 w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      />
                    </div>
                    <input
                      type="text"
                      placeholder="Note (opt)"
                      value={item.note}
                      onChange={(e) => {
                        const noteVal = e.target.value;
                        onChange((prev) => ({
                          ...prev,
                          pastDues: prev.pastDues.map((p) =>
                            p.periodMonth === item.periodMonth ? { ...p, note: noteVal } : p
                          ),
                        }));
                      }}
                      className="h-9 min-w-[100px] flex-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    />
                    <button
                      type="button"
                      aria-label={`Remove ${formatYearMonthLabel(item.periodMonth)}`}
                      onClick={() =>
                        onChange((prev) => ({
                          ...prev,
                          pastDues: prev.pastDues.filter((p) => p.periodMonth !== item.periodMonth),
                        }))
                      }
                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-500/10 hover:text-rose-500"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Live Summary Strip */}
      <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs dark:border-emerald-500/30 dark:bg-emerald-950/25">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-slate-900 dark:text-white">
            Billing Summary on Save:
          </span>
          <span className="font-mono text-sm font-bold text-emerald-800 dark:text-emerald-300">
            Total Due: {formatINR(totalCombinedDue)}
          </span>
        </div>
        <p className="mt-1 text-[11px] text-slate-700 dark:text-slate-300">
          {formatYearMonthLabel(currentYm)}: {formatINR(currentMonthDuePreview)}
          {value.currentMonthStatus === 'PAID'
            ? ` (Paid ${billingBasis === 'PRO_RATA' && !isPriorJoining ? 'pro-rated' : 'full 30d'} ${formatINR(currentMonthChargeAmount)})`
            : ''}
          {value.hasPastDues && value.pastDues.length > 0
            ? ` + Past Dues (${value.pastDues.length} mo): ${formatINR(pastDuesTotal)}`
            : ''}
        </p>
      </div>
    </div>
  );
}
