import { Select } from '../../components/ui/Select';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Plus, Search, X } from 'lucide-react';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { AccessibleModal } from '../../components/ui/AccessibleModal';
import { DuplicateConflictBanner } from '../../components/ui/DuplicateConflictBanner';
import { ErrorRetryCard } from '../../components/ui/ErrorRetryCard';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { ApiError, apiFetch, downloadAuthorizedFile } from '../../lib/api';
import { type DuplicateConflictInfo, parseDuplicateConflict } from '../../lib/duplicateProtection';
import { formatExpenseCategory } from '../../lib/dashboardHelpers';
import { formatDateIN, formatINR } from '../../lib/format';

interface ExpenseRow {
  id: number;
  propertyId: number;
  propertyName: string;
  category: string;
  amount: number;
  expenseDate: string;
  vendor: string;
  note: string;
  originalAmount: number;
  status: 'ACTIVE' | 'REVERSED';
  adjustments: Array<{
    id: number;
    type: string;
    amountDelta: number;
    targetAmount: number | null;
    reason: string;
    createdByUserId: number | null;
    createdAt: string;
  }>;
}

interface PnlRow {
  monthKey: string;
  label: string;
  revenue: number;
  expenses: number;
  netProfit: number;
}

const EXPENSE_CATEGORIES = [
  'ELECTRICITY',
  'WATER',
  'FOOD_KITCHEN',
  'STAFF_SALARY',
  'MAINTENANCE',
  'INTERNET',
  'HOUSEKEEPING',
  'OTHER',
] as const;

export function ExpensesPage() {
  const { tHeading } = useLanguage();
  const { showToast } = useToast();
  const [expenses, setExpenses] = useState<ExpenseRow[]>([]);
  const [pnl, setPnl] = useState<PnlRow[]>([]);
  const [properties, setProperties] = useState<Array<{ id: number; name: string }>>([]);
  const [propertyFilter, setPropertyFilter] = useState('');
  const [monthFilter, setMonthFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [search, setSearch] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [saving, setSaving] = useState(false);
  const [submissionUncertain, setSubmissionUncertain] = useState(false);
  const [submissionError, setSubmissionError] = useState('');
  const [adjustingExpense, setAdjustingExpense] = useState<ExpenseRow | null>(null);
  const [adjustmentType, setAdjustmentType] = useState<'CORRECTION' | 'REVERSAL'>('CORRECTION');
  const [adjustmentAmount, setAdjustmentAmount] = useState(0);
  const [adjustmentReason, setAdjustmentReason] = useState('');
  const [adjustmentSaving, setAdjustmentSaving] = useState(false);
  const [adjustmentUncertain, setAdjustmentUncertain] = useState(false);
  const [adjustmentError, setAdjustmentError] = useState('');
  const adjustmentRef = useRef<{
    idempotencyKey: string;
    payload: { type: 'CORRECTION' | 'REVERSAL'; targetAmount?: number; reason: string };
  } | null>(null);

  const [form, setForm] = useState({
    propertyId: 0,
    category: 'ELECTRICITY',
    amount: 0,
    expenseDate: new Date().toISOString().slice(0, 10),
    vendor: '',
    reference: '',
    note: '',
  });
  const submissionRef = useRef<{ idempotencyKey: string; form: typeof form } | null>(null);
  const addInFlightRef = useRef(false);
  const adjInFlightRef = useRef(false);
  const [conflictInfo, setConflictInfo] = useState<DuplicateConflictInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoadError(null);
    try {
      const qs = propertyFilter ? `?propertyId=${propertyFilter}` : '';
      const [eRes, pRes] = await Promise.all([
        apiFetch<{ expenses: ExpenseRow[]; pnl: PnlRow[] }>(`/api/expenses${qs}`),
        apiFetch<{ properties: Array<{ id: number; name: string }> }>('/api/properties'),
      ]);
      setExpenses(eRes.expenses);
      setPnl(eRes.pnl);
      setProperties(pRes.properties);
      if (pRes.properties.length > 0) {
        setForm((f) => ({ ...f, propertyId: f.propertyId || pRes.properties[0].id }));
      }
    } catch (err: any) {
      const msg = err.message || 'Failed to load expenses';
      setLoadError(msg);
      showToast(msg, 'error');
    }
  }, [propertyFilter, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const monthOptions = useMemo(() => pnl.map((r) => ({ key: r.monthKey, label: r.label })), [pnl]);

  const filteredPnl = useMemo(
    () => (monthFilter ? pnl.filter((r) => r.monthKey === monthFilter) : pnl),
    [pnl, monthFilter]
  );

  const filteredExpenses = useMemo(() => {
    const q = search.trim().toLowerCase();
    return expenses.filter((exp) => {
      if (monthFilter && !exp.expenseDate.startsWith(monthFilter)) return false;
      if (categoryFilter && exp.category !== categoryFilter) return false;
      if (q) {
        const hay = `${exp.vendor} ${exp.note} ${exp.propertyName} ${formatExpenseCategory(exp.category)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [expenses, monthFilter, categoryFilter, search]);

  const summaryTotals = useMemo(() => {
    const revenue = filteredPnl.reduce((s, r) => s + r.revenue, 0);
    const totalExpenses = filteredPnl.reduce((s, r) => s + r.expenses, 0);
    return {
      revenue,
      expenses: totalExpenses,
      netProfit: revenue - totalExpenses,
    };
  }, [filteredPnl]);

  const submitExpense = async (confirmDuplicate = false) => {
    if (saving || addInFlightRef.current) return;
    addInFlightRef.current = true;
    const attempt =
      !confirmDuplicate && submissionRef.current
        ? submissionRef.current
        : {
            idempotencyKey: crypto.randomUUID(),
            form: { ...form },
          };
    submissionRef.current = attempt;
    setSaving(true);
    setSubmissionError('');
    setConflictInfo(null);
    try {
      await apiFetch('/api/expenses', {
        method: 'POST',
        body: JSON.stringify({
          ...attempt.form,
          reference: attempt.form.reference.trim() || undefined,
          idempotencyKey: attempt.idempotencyKey,
          confirmDuplicate,
        }),
      });
      submissionRef.current = null;
      setSubmissionUncertain(false);
      setConflictInfo(null);
      showToast('Expense logged');
      setShowAdd(false);
      setForm((f) => ({ ...f, amount: 0, vendor: '', reference: '', note: '' }));
      await loadData();
    } catch (err: any) {
      const parsedConflict = parseDuplicateConflict(err);
      if (parsedConflict) {
        submissionRef.current = null;
        setConflictInfo(parsedConflict);
        setSubmissionError(parsedConflict.message);
      } else if (!(err instanceof ApiError) || err.status >= 500) {
        setSubmissionUncertain(true);
        setSubmissionError(
          'We could not confirm whether this expense was saved. Retry safely with the same details; duplicate requests will not create another entry.'
        );
        showToast('Expense outcome is uncertain. Retry safely with the same details.', 'error');
      } else {
        submissionRef.current = null;
        setSubmissionError(err.message || 'Could not log expense');
        showToast(err.message || 'Could not log expense', 'error');
      }
    } finally {
      addInFlightRef.current = false;
      setSaving(false);
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitExpense(false);
  };

  const openAdjustment = (expense: ExpenseRow, type: 'CORRECTION' | 'REVERSAL') => {
    setAdjustingExpense(expense);
    setAdjustmentType(type);
    setAdjustmentAmount(expense.amount);
    setAdjustmentReason('');
    setAdjustmentError('');
    setAdjustmentUncertain(false);
    adjustmentRef.current = null;
  };

  const handleAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustingExpense || adjustmentSaving || adjInFlightRef.current) return;
    adjInFlightRef.current = true;
    const payload = {
      type: adjustmentType,
      ...(adjustmentType === 'CORRECTION' ? { targetAmount: adjustmentAmount } : {}),
      reason: adjustmentReason.trim(),
    };
    const attempt = adjustmentRef.current ?? {
      idempotencyKey: crypto.randomUUID(),
      payload,
    };
    adjustmentRef.current = attempt;
    setAdjustmentSaving(true);
    setAdjustmentError('');
    try {
      await apiFetch(`/api/expenses/${adjustingExpense.id}/adjustments`, {
        method: 'POST',
        body: JSON.stringify({ ...attempt.payload, idempotencyKey: attempt.idempotencyKey }),
      });
      adjustmentRef.current = null;
      setAdjustmentUncertain(false);
      setAdjustingExpense(null);
      showToast(adjustmentType === 'CORRECTION' ? 'Expense corrected' : 'Expense reversed');
      await loadData();
    } catch (err: any) {
      if (!(err instanceof ApiError) || err.status >= 500) {
        setAdjustmentUncertain(true);
        setAdjustmentError(
          'We could not confirm whether this change was saved. Retry safely with the same details.'
        );
        showToast('Adjustment outcome is uncertain. Retry safely with the same details.', 'error');
      } else {
        adjustmentRef.current = null;
        setAdjustmentError(err.message || 'Could not update expense');
        showToast(err.message || 'Could not update expense', 'error');
      }
    } finally {
      adjInFlightRef.current = false;
      setAdjustmentSaving(false);
    }
  };

  const handleExportCsv = () => {
    const qs = propertyFilter ? `?propertyId=${propertyFilter}` : '';
    downloadAuthorizedFile(`/api/reports/pnl.csv${qs}`, 'pgdesk-pnl-report.csv').catch((e) =>
      showToast(e.message || 'Could not export CSV', 'error')
    );
  };

  return (
    <DashboardLayout
      title={tHeading('heading.pageExpenses')}
      breadcrumb="Home / Income and Expenses"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Filter expenses by hostel"
            value={propertyFilter}
            onChange={(e) => setPropertyFilter(e.target.value)}
            className="min-h-[40px] max-w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
          >
            <option value="">All Hostels</option>
            {properties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <button
            type="button"
            onClick={handleExportCsv}
            className="pg-btn-secondary min-h-[40px] px-3 py-2 text-xs"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAdd(true)}
            className="pg-btn-primary min-h-[40px] px-3.5 py-2 text-xs"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Add Expense</span>
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        {loadError && (
          <ErrorRetryCard
            title="Could not load expenses"
            message={loadError}
            onRetry={() => void loadData()}
          />
        )}
        {/* 3 Summary KPI Cards */}
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="pg-card-static p-5">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Rent Collected</p>
            <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
              {formatINR(summaryTotals.revenue)}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {monthFilter
                ? monthOptions.find((m) => m.key === monthFilter)?.label || monthFilter
                : `Across ${filteredPnl.length} months`}
            </p>
          </div>

          <div className="pg-card-static p-5">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Operating Expenses</p>
            <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
              {formatINR(summaryTotals.expenses)}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Electricity, staff, food &amp; repairs
            </p>
          </div>

          <div className="pg-card-static p-5">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Money Left</p>
            <p
              className={`mt-1.5 font-mono text-2xl font-bold tabular-nums ${
                summaryTotals.netProfit >= 0
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-red-600 dark:text-red-400'
              }`}
            >
              {formatINR(summaryTotals.netProfit)}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Rent collected minus expenses</p>
          </div>
        </div>

        {/* Monthly Income & Expense Summary */}
        <div id="monthly-pnl" className="pg-card-static scroll-mt-20 overflow-hidden">
          <div className="flex flex-col justify-between gap-2 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center dark:border-slate-800">
            <h2 className="font-display text-base font-semibold">{tHeading('heading.sectionMonthlyPnl')}</h2>
            <Select
              aria-label="Filter summary by month"
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              className="min-h-[38px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">All Months</option>
              {monthOptions.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label}
                </option>
              ))}
            </Select>
          </div>

          {filteredPnl.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
              No monthly summary records found for this filter.
            </div>
          ) : (
            <>
              <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
                {filteredPnl.map((row) => (
                  <div key={row.monthKey} className="space-y-2 p-4 text-xs">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">{row.label}</p>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <p className="text-slate-500 dark:text-slate-400">Collected</p>
                        <p className="font-mono font-semibold tabular-nums text-[#065F46] dark:text-emerald-400">
                          {formatINR(row.revenue)}
                        </p>
                      </div>
                      <div>
                        <p className="text-slate-500 dark:text-slate-400">Expenses</p>
                        <p className="font-mono font-semibold tabular-nums text-slate-700 dark:text-slate-300">
                          {formatINR(row.expenses)}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-slate-500 dark:text-slate-400">Money Left</p>
                        <p
                          className={`font-mono font-semibold tabular-nums ${
                            row.netProfit >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {formatINR(row.netProfit)}
                        </p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950">
                    <tr>
                      <th className="px-4 py-3">Month</th>
                      <th className="px-4 py-3 text-right">Rent Collected</th>
                      <th className="px-4 py-3 text-right">Operating Expenses</th>
                      <th className="px-4 py-3 text-right">Money Left</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredPnl.map((row) => (
                      <tr key={row.monthKey}>
                        <td className="px-4 py-3 font-medium">{row.label}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-[#065F46] dark:text-emerald-400">
                          {formatINR(row.revenue)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                          {formatINR(row.expenses)}
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-mono font-semibold tabular-nums ${
                            row.netProfit >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {formatINR(row.netProfit)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        {/* Expense Ledger */}
        <div className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 lg:flex-row lg:items-center lg:justify-between dark:border-slate-800">
            <h2 className="font-display text-base font-semibold">{tHeading('heading.sectionExpenseLedger')}</h2>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-56">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search vendor, note, category..."
                  aria-label="Search expenses"
                  className="min-h-[38px] w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <Select
                aria-label="Filter expenses by category"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="min-h-[38px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="">All Categories</option>
                {EXPENSE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {formatExpenseCategory(cat)}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          {filteredExpenses.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
              No expense entries match these filters.
            </div>
          ) : (
            <>
              <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
                {filteredExpenses.map((exp) => (
                  <div key={exp.id} className="space-y-1.5 p-4 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-semibold text-slate-900 dark:text-white">
                          {formatExpenseCategory(exp.category)}
                        </p>
                        <p className="text-slate-500 dark:text-slate-400">
                          {exp.propertyName} · {formatDateIN(exp.expenseDate)}
                        </p>
                      </div>
                      <span className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-white">
                        {formatINR(exp.amount)}
                      </span>
                    </div>
                    {exp.status === 'REVERSED' && <p className="font-semibold text-rose-700">Reversed</p>}
                    {(exp.vendor || exp.note) && (
                      <p className="text-slate-600 dark:text-slate-300">
                        {exp.vendor ? `${exp.vendor}${exp.note ? ' · ' : ''}` : ''}
                        {exp.note}
                      </p>
                    )}
                    {exp.adjustments.map((adjustment) => (
                      <p key={adjustment.id} className="text-slate-500 dark:text-slate-400">
                        {adjustment.type === 'REVERSAL' ? 'Reversed' : 'Corrected'}: {adjustment.reason}
                      </p>
                    ))}
                    {exp.status === 'ACTIVE' && (
                      <div className="flex gap-2 pt-1">
                        <button type="button" onClick={() => openAdjustment(exp, 'CORRECTION')} className="text-[#065F46] underline">
                          Correct
                        </button>
                        <button type="button" onClick={() => openAdjustment(exp, 'REVERSAL')} className="text-rose-700 underline">
                          Reverse
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950">
                    <tr>
                      <th className="px-4 py-3">Date</th>
                      <th className="px-4 py-3">Hostel</th>
                      <th className="px-4 py-3">Category</th>
                      <th className="px-4 py-3">Vendor &amp; Note</th>
                      <th className="px-4 py-3 text-right">Amount</th>
                      <th className="px-4 py-3">Status / action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredExpenses.map((exp) => (
                      <tr key={exp.id}>
                        <td className="px-4 py-3 text-xs tabular-nums">{formatDateIN(exp.expenseDate)}</td>
                        <td className="px-4 py-3 text-xs">{exp.propertyName}</td>
                        <td className="px-4 py-3 text-xs font-medium">{formatExpenseCategory(exp.category)}</td>
                        <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-400">
                          {exp.vendor ? `${exp.vendor}${exp.note ? ' · ' : ''}` : ''}
                          {exp.note}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                          {formatINR(exp.amount)}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          {exp.status === 'REVERSED' ? (
                            <span className="font-semibold text-rose-700">Reversed</span>
                          ) : (
                            <div className="flex gap-2">
                              <button type="button" onClick={() => openAdjustment(exp, 'CORRECTION')} className="text-[#065F46] underline">
                                Correct
                              </button>
                              <button type="button" onClick={() => openAdjustment(exp, 'REVERSAL')} className="text-rose-700 underline">
                                Reverse
                              </button>
                            </div>
                          )}
                          {exp.adjustments.map((adjustment) => (
                            <p key={adjustment.id} className="mt-1 text-slate-500" title={adjustment.reason}>
                              {adjustment.type === 'REVERSAL' ? 'Reversed' : 'Corrected'}: {adjustment.reason}
                            </p>
                          ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>

      {showAdd && (
        <AccessibleModal
          open
          busy={saving || submissionUncertain}
          onClose={() => setShowAdd(false)}
          ariaLabel="Log Hostel Expense"
        >
          <form
            onSubmit={handleAdd}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between pb-4">
              <h3 className="font-display text-lg font-semibold">Log Hostel Expense</h3>
              <button type="button" onClick={() => setShowAdd(false)} aria-label="Close modal" disabled={saving || submissionUncertain}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium">Hostel</label>
                <Select
                  disabled={saving || submissionUncertain}
                  value={form.propertyId}
                  onChange={(e) => setForm({ ...form, propertyId: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  {properties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium">Category</label>
                  <Select
                    disabled={saving || submissionUncertain}
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    {EXPENSE_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {formatExpenseCategory(cat)}
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <label className="block text-xs font-medium">Date</label>
                  <input
                    disabled={saving || submissionUncertain}
                    type="date"
                    required
                    value={form.expenseDate}
                    onChange={(e) => setForm({ ...form, expenseDate: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium">Amount (₹)</label>
                <input
                  disabled={saving || submissionUncertain}
                  type="number"
                  required
                  min={1}
                  value={form.amount || ''}
                  onChange={(e) => setForm({ ...form, amount: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Vendor</label>
                <input
                  disabled={saving || submissionUncertain}
                  value={form.vendor}
                  onChange={(e) => {
                    submissionRef.current = null;
                    setConflictInfo(null);
                    setForm({ ...form, vendor: e.target.value });
                  }}
                  placeholder="e.g., APSPDCL / Plumber"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Bill / Transaction Reference (Optional)</label>
                <input
                  disabled={saving || submissionUncertain}
                  value={form.reference}
                  onChange={(e) => {
                    submissionRef.current = null;
                    setConflictInfo(null);
                    setForm({ ...form, reference: e.target.value });
                  }}
                  placeholder="e.g., INV-4421 / UPI Ref"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Note</label>
                <input
                  disabled={saving || submissionUncertain}
                  value={form.note}
                  onChange={(e) => {
                    submissionRef.current = null;
                    setConflictInfo(null);
                    setForm({ ...form, note: e.target.value });
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>
            {conflictInfo && (
              <div className="mt-4 space-y-2">
                <DuplicateConflictBanner
                  conflict={conflictInfo}
                  onViewExisting={() => setShowAdd(false)}
                  onCancel={() => {
                    setConflictInfo(null);
                    setShowAdd(false);
                  }}
                />
                {conflictInfo.code === 'DUPLICATE_EXPENSE_RECENT' && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void submitExpense(true)}
                    className="w-full rounded-lg border border-amber-400/50 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-500/20 dark:text-amber-200"
                  >
                    Yes, This Is a Separate Expense — Save Anyway
                  </button>
                )}
              </div>
            )}
            {submissionError && !conflictInfo && (
              <p role="alert" className={`mt-4 text-xs ${submissionUncertain ? 'text-amber-700 dark:text-amber-300' : 'text-rose-700 dark:text-rose-300'}`}>
                {submissionError}
              </p>
            )}
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" onClick={() => setShowAdd(false)} disabled={saving || submissionUncertain} className="pg-btn-secondary min-h-10 px-4 py-2 text-xs disabled:opacity-60">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-60">
                {saving ? 'Saving...' : submissionUncertain ? 'Retry safely' : 'Save Expense'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}
      {adjustingExpense && (
        <AccessibleModal
          open
          busy={adjustmentSaving || adjustmentUncertain}
          onClose={() => setAdjustingExpense(null)}
          ariaLabelledBy="expense-adjustment-title"
        >
          <form onSubmit={handleAdjustment} className="pg-modal-panel max-h-[90vh] w-full max-w-md space-y-4 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-white/10 dark:bg-[#0B132B]">
            <div>
              <h3 id="expense-adjustment-title" className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                {adjustmentType === 'CORRECTION' ? 'Correct expense' : 'Reverse expense'}
              </h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Current amount: {formatINR(adjustingExpense.amount)} on {formatDateIN(adjustingExpense.expenseDate)}.
                Corrections are recorded as history and affect that original month in P&amp;L.
              </p>
            </div>
            {adjustmentType === 'CORRECTION' ? (
              <label className="block text-xs font-medium">
                Correct amount (₹)
                <input
                  type="number"
                  required
                  min={1}
                  max={5000000}
                  value={adjustmentAmount || ''}
                  disabled={adjustmentSaving || adjustmentUncertain}
                  onChange={(event) => setAdjustmentAmount(Number(event.target.value))}
                  className="pg-input mt-1 w-full font-mono text-sm"
                />
              </label>
            ) : (
              <p className="rounded-lg bg-rose-50 p-3 text-xs text-rose-800 dark:bg-rose-950/30 dark:text-rose-200">
                This creates a permanent reversal for the current remaining amount. The original entry will remain visible.
              </p>
            )}
            <label className="block text-xs font-medium">
              Reason
              <input
                required
                minLength={3}
                maxLength={300}
                value={adjustmentReason}
                disabled={adjustmentSaving || adjustmentUncertain}
                onChange={(event) => setAdjustmentReason(event.target.value)}
                className="pg-input mt-1 w-full text-sm"
              />
            </label>
            {adjustmentError && (
              <p role="alert" className={`text-xs ${adjustmentUncertain ? 'text-amber-700 dark:text-amber-300' : 'text-rose-700 dark:text-rose-300'}`}>
                {adjustmentError}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={adjustmentSaving || adjustmentUncertain}
                onClick={() => setAdjustingExpense(null)}
                className="pg-btn-secondary min-h-10 px-4 py-2 text-xs disabled:opacity-60"
              >
                Cancel
              </button>
              <button type="submit" disabled={adjustmentSaving} className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-60">
                {adjustmentSaving ? 'Saving...' : adjustmentUncertain ? 'Retry safely' : adjustmentType === 'CORRECTION' ? 'Save correction' : 'Confirm reversal'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}
    </DashboardLayout>
  );
}

