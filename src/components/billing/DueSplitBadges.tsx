import { useState } from 'react';
import { Calendar, ChevronDown, ChevronUp, History, PlusCircle, Wallet } from 'lucide-react';
import type { ResidentDueBreakdown } from '../../lib/billing.ts';
import { formatINR } from '../../lib/format.ts';

interface DueSplitBadgesProps {
  dueBreakdown?: ResidentDueBreakdown | null;
  fallbackTotalDue?: number;
  compact?: boolean;
  showZeroPast?: boolean;
  showTotalLine?: boolean;
  onRecordPayment?: (targetInvoiceId?: number) => void;
  onAddPastDue?: () => void;
  className?: string;
}

/**
 * Displays Current Month Due and Past Months Dues as two separate semantic
 * indicators with an expandable month-wise arrears breakdown.
 */
export function DueSplitBadges({
  dueBreakdown,
  fallbackTotalDue = 0,
  compact = false,
  showZeroPast = false,
  showTotalLine = false,
  onRecordPayment,
  onAddPastDue,
  className = '',
}: DueSplitBadgesProps) {
  const [expanded, setExpanded] = useState(false);

  if (!dueBreakdown) {
    if (fallbackTotalDue <= 0) {
      return (
        <span className={`inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 ${className}`}>
          <Calendar className="h-3 w-3 shrink-0" aria-hidden="true" />
          Paid
        </span>
      );
    }
    return (
      <span className={`inline-flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-xs font-semibold tabular-nums text-amber-800 dark:text-amber-300 ${className}`}>
        <Wallet className="h-3 w-3 shrink-0" aria-hidden="true" />
        Due {formatINR(fallbackTotalDue)}
      </span>
    );
  }

  const shortMonth = String(dueBreakdown.currentMonthLabel || '').split(' ')[0] || dueBreakdown.currentMonthLabel || 'Current';
  const pastDuesList = Array.isArray(dueBreakdown.pastDuesBreakdown) ? dueBreakdown.pastDuesBreakdown : [];
  const hasPast = (dueBreakdown.pastMonthsDue ?? 0) > 0 || (dueBreakdown.pastMonthsCount ?? 0) > 0 || pastDuesList.length > 0;

  let currentBadgeClass =
    'border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-300';
  let currentLabel = dueBreakdown.currentMonthNote || `${shortMonth}: Not billed`;

  if (dueBreakdown.currentMonthStatus === 'PAID') {
    currentBadgeClass =
      'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300';
    currentLabel = `${shortMonth}: Paid`;
  } else if (dueBreakdown.currentMonthDue > 0) {
    if (dueBreakdown.currentMonthStatus === 'OVERDUE') {
      currentBadgeClass =
        'border-rose-500/40 bg-rose-500/15 text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300';
      currentLabel = `${shortMonth} Due: ${formatINR(dueBreakdown.currentMonthDue)}`;
    } else if (dueBreakdown.currentMonthStatus === 'PARTIAL') {
      currentBadgeClass =
        'border-amber-500/40 bg-amber-500/15 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300';
      currentLabel = `${shortMonth} Part: ${formatINR(dueBreakdown.currentMonthDue)}`;
    } else {
      currentBadgeClass =
        'border-amber-500/35 bg-amber-500/10 text-amber-900 dark:border-amber-500/35 dark:bg-amber-500/15 dark:text-amber-200';
      currentLabel = `${shortMonth} Due: ${formatINR(dueBreakdown.currentMonthDue)}`;
    }
  }

  return (
    <div className={`min-w-0 space-y-1.5 ${className}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          title={
            dueBreakdown.currentMonthDueDate
              ? `${dueBreakdown.currentMonthLabel} · Due date ${dueBreakdown.currentMonthDueDate}`
              : dueBreakdown.currentMonthLabel
          }
          className={`inline-flex items-center gap-1 rounded-lg border font-medium tabular-nums ${
            compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
          } ${currentBadgeClass}`}
        >
          <Calendar className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{currentLabel}</span>
        </span>

        {hasPast ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((prev) => !prev);
            }}
            aria-expanded={expanded}
            className={`inline-flex items-center gap-1 rounded-lg border border-orange-500/45 bg-orange-500/15 font-semibold tabular-nums text-orange-900 transition hover:bg-orange-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 dark:border-orange-500/45 dark:bg-orange-500/15 dark:text-orange-300 ${
              compact ? 'min-h-[28px] px-2 py-0.5 text-[11px]' : 'min-h-[32px] px-2.5 py-1 text-xs'
            }`}
          >
            <History className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              Past Dues: {formatINR(dueBreakdown.pastMonthsDue)} ({dueBreakdown.pastMonthsCount}{' '}
              {dueBreakdown.pastMonthsCount === 1 ? 'mo' : 'mos'})
            </span>
            {expanded ? (
              <ChevronUp className="h-3 w-3 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
            )}
          </button>
        ) : showZeroPast ? (
          <span
            className={`inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 font-medium tabular-nums text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400 ${
              compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
            }`}
          >
            <History className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Past: ₹0</span>
          </span>
        ) : null}

        {showTotalLine && dueBreakdown.totalDue > 0 && (
          <span className="text-xs font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            Total {formatINR(dueBreakdown.totalDue)}
          </span>
        )}
      </div>

      {expanded && hasPast && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="rounded-xl border border-orange-500/30 bg-orange-50/70 p-2.5 text-xs dark:border-orange-500/30 dark:bg-[#131822]"
        >
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="font-semibold text-orange-900 dark:text-orange-200">
              Past Months Breakdown
            </span>
            <span className="font-mono font-bold text-orange-900 dark:text-orange-200">
              {formatINR(dueBreakdown.pastMonthsDue)}
            </span>
          </div>
          <ul className="space-y-1.5">
            {pastDuesList.map((item) => (
              <li
                key={item.invoiceId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/80 px-2.5 py-1.5 dark:bg-slate-900/80"
              >
                <div className="min-w-0">
                  <p className="font-medium text-slate-900 dark:text-slate-100">
                    {item.isLegacyOpeningBalance ? 'Legacy Opening Balance' : item.periodLabel}
                  </p>
                  {(item.originalRentAmount && item.originalRentAmount > item.balanceDue) || item.note ? (
                    <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                      {item.originalRentAmount && item.originalRentAmount > item.balanceDue
                        ? `${formatINR(item.balanceDue)} remaining of ${formatINR(item.originalRentAmount)}`
                        : ''}
                      {item.originalRentAmount && item.originalRentAmount > item.balanceDue && item.note
                        ? ' · '
                        : ''}
                      {item.note || ''}
                    </p>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="font-mono font-semibold text-rose-700 dark:text-rose-300">
                    {formatINR(item.balanceDue)}
                  </span>
                  {onRecordPayment && (
                    <button
                      type="button"
                      onClick={() => onRecordPayment(item.invoiceId)}
                      className="inline-flex min-h-[28px] items-center rounded-lg bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-emerald-500"
                    >
                      Pay
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {onAddPastDue && (
            <button
              type="button"
              onClick={onAddPastDue}
              className="mt-2 inline-flex min-h-[32px] items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
            >
              <PlusCircle className="h-3.5 w-3.5" aria-hidden="true" />
              Add forgotten past month
            </button>
          )}
        </div>
      )}
    </div>
  );
}
