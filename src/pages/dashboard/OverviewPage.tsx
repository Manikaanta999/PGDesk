import { Select } from '../../components/ui/Select';
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertCircle,
  ArrowRight,
  Banknote,
  BedDouble,
  Building2,
  CheckCircle2,
  Inbox,
  IndianRupee,
  MessageCircle,
  MessageSquareWarning,
  Search,
  Smartphone,
  UserPlus,
  Wrench,
  X,
} from 'lucide-react';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { AccessibleModal } from '../../components/ui/AccessibleModal';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { ApiError, apiFetch } from '../../lib/api';
import {
  buildBedStatusBreakdown,
  formatComplaintCategory,
  formatInvoiceStatus,
  formatPriorityLabel,
  getTimeOfDayGreeting,
  summarizeAttentionCounts,
  validatePaymentAmount,
} from '../../lib/dashboardHelpers';
import {
  buildWhatsAppReminderUrl,
  formatDateIN,
  formatBedLabel,
  formatIndianPhone,
  formatINR,
  formatLongMonthYear,
  formatTitleCase,
  isExternalMessagingDisabled,
} from '../../lib/format';

interface OverdueTenantItem {
  invoiceId: number;
  invoiceNumber: string;
  tenantId: number;
  tenantName: string;
  tenantPhone: string | null;
  propertyName: string;
  roomNumber?: string;
  bedLabel?: string;
  dueDate: string;
  balanceDue: number;
  status: string;
  periodLabel: string;
}

interface UnresolvedComplaintItem {
  id: number;
  title: string;
  category: string;
  priority: string;
  status: string;
  tenantName: string;
  tenantPhone: string | null;
  propertyName: string;
  roomNumber?: string;
  bedLabel?: string;
  createdAt: string;
}

interface NewEnquiryItem {
  id: number;
  name: string;
  phone: string | null;
  email?: string | null;
  propertyName: string;
  sharingPreference?: string;
  expectedMoveIn?: string | null;
  createdAt: string;
}

interface MaintenanceBedItem {
  bedId: number;
  bedLabel: string;
  roomNumber: string;
  propertyId: number;
  propertyName: string;
  notes: string;
}

interface DashboardResponse {
  periodLabel: string;
  kpis: {
    occupancyPct: number;
    totalBeds: number;
    occupiedBeds: number;
    vacantBeds: number;
    reservedBeds?: number;
    maintenanceBeds?: number;
    totalStudents?: number;
    collectedThisMonth: number;
    pendingThisMonth: number;
    openComplaints: number;
    newLeads: number;
    pendingUpiApprovals: number;
  };

  financialSummary?: {
    periodLabel: string;
    monthlyIncome: number;
    monthlyExpenses: number;
    netProfit: number;
  };
  revenueSeries: Array<{
    label: string;
    billed: number;
    collected: number;
    pending: number;
    expense: number;
  }>;
  overdueTenants: OverdueTenantItem[];
  unpaidInvoices?: OverdueTenantItem[];
  overdueTotalCount?: number;
  upcomingMoveOuts: Array<{
    id: number;
    name: string;
    phone: string | null;
    propertyName: string;
    roomNumber?: string;
    bedLabel?: string;
    leaveDate: string | null;
    noticeRequestedAt: string | null;
    securityDeposit: number;
  }>;
  needsAttention?: {
    overdueInvoices: OverdueTenantItem[];
    partialInvoices: OverdueTenantItem[];
    unresolvedComplaints: UnresolvedComplaintItem[];
    newEnquiries: NewEnquiryItem[];
    maintenanceBeds: MaintenanceBedItem[];
  };
  properties: Array<{ id: number; name: string }>;
}

function formatOverviewPeriod(periodLabel?: string): string {
  const match = /^([A-Za-z]{3})\s+(\d{4})$/.exec(periodLabel?.trim() || '');
  const monthIndex = match
    ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(match[1])
    : -1;

  if (match && monthIndex >= 0) {
    return formatLongMonthYear(monthIndex + 1, Number(match[2]));
  }
  if (periodLabel) return periodLabel;

  const now = new Date();
  return formatLongMonthYear(now.getMonth() + 1, now.getFullYear());
}

export function OverviewPage() {
  const { user, organization, refreshSession, logout } = useAuth();
  const { tHeading } = useLanguage();
  const { showToast } = useToast();
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [selectedPropertyId, setSelectedPropertyId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [payModalOpen, setPayModalOpen] = useState(false);
  const [payTarget, setPayTarget] = useState<OverdueTenantItem | null>(null);
  const [billPickerOpen, setBillPickerOpen] = useState(true);
  const [billSearch, setBillSearch] = useState('');
  const [payForm, setPayForm] = useState({
    amount: 0,
    method: 'UPI' as 'UPI' | 'CASH' | 'BANK',
    reference: '',
    paidAt: new Date().toISOString().slice(0, 10),
  });
  const [payIdempotencyKey, setPayIdempotencyKey] = useState('');
  const [savingPay, setSavingPay] = useState(false);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const qs = selectedPropertyId ? `?propertyId=${selectedPropertyId}` : '';
    try {
      const res = await apiFetch<DashboardResponse>(`/api/dashboard${qs}`);
      setData(res);
    } catch (err: any) {
      const msg = err?.message || 'Could not load owner dashboard';
      setLoadError(msg);
      showToast(msg, 'error');
      if (err instanceof ApiError && err.status === 401) {
        await refreshSession();
      }
    } finally {
      setLoading(false);
    }
  }, [refreshSession, selectedPropertyId, showToast]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const unpaidList = data?.unpaidInvoices ?? data?.overdueTenants ?? [];

  const openRecordPay = (item?: OverdueTenantItem) => {
    const chosen = item || null;
    setPayTarget(chosen);
    setBillPickerOpen(!chosen);
    setBillSearch('');
    setPayForm({
      amount: chosen ? chosen.balanceDue : 0,
      method: 'UPI',
      reference: '',
      paidAt: new Date().toISOString().slice(0, 10),
    });
    setPayIdempotencyKey(
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `ov-${chosen?.invoiceId || 0}-${Date.now()}`
    );
    setPayModalOpen(true);
  };

  const handleSelectInvoiceForPay = (invoiceId: number) => {
    const found = unpaidList.find((inv) => inv.invoiceId === invoiceId) || null;
    setPayTarget(found);
    setBillPickerOpen(false);
    setBillSearch('');
    setPayForm((f) => ({
      ...f,
      amount: found ? found.balanceDue : 0,
      reference: '',
    }));
    setPayIdempotencyKey(
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `ov-${found?.invoiceId || 0}-${Date.now()}`
    );
  };

  const filteredUnpaidList = unpaidList.filter((invoice) => {
    const query = billSearch.trim().toLowerCase();
    if (!query) return true;
    return [
      invoice.tenantName,
      invoice.roomNumber,
      invoice.bedLabel,
      invoice.tenantPhone,
      invoice.periodLabel,
      invoice.invoiceNumber,
      invoice.propertyName,
    ].some((value) => value?.toLowerCase().includes(query));
  });

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payTarget || billPickerOpen || savingPay) return;
    const check = validatePaymentAmount(payForm.amount, payTarget.balanceDue);
    if (!check.valid) {
      showToast(check.error || 'Enter a valid payment amount', 'error');
      return;
    }
    setSavingPay(true);
    try {
      await apiFetch('/api/billing/payments', {
        method: 'POST',
        body: JSON.stringify({
          invoiceId: payTarget.invoiceId,
          amount: payForm.amount,
          method: payForm.method,
          reference: payForm.reference,
          paidAt: payForm.paidAt,
          idempotencyKey: payIdempotencyKey || undefined,
        }),
      });
      showToast(`Recorded ${formatINR(payForm.amount)} from ${payTarget.tenantName}`);
      setPayModalOpen(false);
      setPayTarget(null);
      setPayIdempotencyKey('');
      await loadDashboard();
    } catch (err: any) {
      showToast(err.message || 'Failed to record payment', 'error');
    } finally {
      setSavingPay(false);
    }
  };

  const bedSummary = data
    ? buildBedStatusBreakdown({
        totalBeds: data.kpis.totalBeds,
        occupiedBeds: data.kpis.occupiedBeds,
        vacantBeds: data.kpis.vacantBeds,
        reservedBeds: data.kpis.reservedBeds ?? 0,
        maintenanceBeds: data.kpis.maintenanceBeds ?? 0,
      })
    : null;

  const greeting = getTimeOfDayGreeting(new Date().getHours());
  const overdueInvoices = data?.needsAttention?.overdueInvoices ?? [];
  const partialInvoices = data?.needsAttention?.partialInvoices ?? [];
  const unresolvedComplaints = data?.needsAttention?.unresolvedComplaints ?? [];
  const newEnquiries = data?.needsAttention?.newEnquiries ?? [];
  const maintenanceBeds = data?.needsAttention?.maintenanceBeds ?? [];

  const totalAttentionItems = summarizeAttentionCounts({
    overdueRent: overdueInvoices.length,
    partialRent: partialInvoices.length,
    unresolvedComplaints: unresolvedComplaints.length,
    newEnquiries: newEnquiries.length,
    maintenanceBeds: maintenanceBeds.length,
  });
  const allTasksClear =
    totalAttentionItems === 0 &&
    data?.upcomingMoveOuts.length === 0 &&
    data?.kpis.pendingUpiApprovals === 0;
  const overviewPeriod = formatOverviewPeriod(
    data?.financialSummary?.periodLabel || data?.periodLabel
  );
  const occupancyPercentage = Math.min(100, Math.max(0, data?.kpis.occupancyPct ?? 0));

  const monthlyIncome = data?.financialSummary?.monthlyIncome ?? data?.kpis.collectedThisMonth ?? 0;
  const monthlyExpenses = data?.financialSummary?.monthlyExpenses ?? 0;
  const netProfit = data?.financialSummary?.netProfit ?? monthlyIncome - monthlyExpenses;
  const sixMonthCollected = data?.revenueSeries.reduce((total, month) => total + month.collected, 0) ?? 0;

  return (
    <DashboardLayout
      title={tHeading('heading.pageOverview')}
      breadcrumb={`${overviewPeriod} · ${tHeading('heading.dashboardOverview')}`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Filter dashboard by hostel"
            value={selectedPropertyId}
            onChange={(e) => setSelectedPropertyId(e.target.value)}
            className="min-h-[44px] rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 focus:border-emerald-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <option value="">All Hostels</option>
            {data?.properties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </div>
      }
    >
      {loading ? (
        <div className="space-y-4">
          <div className="h-20 animate-pulse rounded-2xl border border-slate-200/80 bg-white dark:border-slate-800 dark:bg-[#0E1A24]" />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-24 animate-pulse rounded-2xl border border-slate-200/80 bg-white dark:border-slate-800 dark:bg-[#0E1A24]" />
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-28 animate-pulse rounded-2xl border border-slate-200/80 bg-white dark:border-slate-800 dark:bg-[#0E1A24]" />
            ))}
          </div>
        </div>
      ) : loadError || !data ? (
        <div className="mx-auto max-w-lg rounded-2xl border border-red-200 bg-white p-6 text-center dark:border-red-900/50 dark:bg-[#0E1A24]">
          <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            Unable to Load Owner Dashboard
          </h2>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            {loadError || 'Your session could not be verified. Please sign in again.'}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={loadDashboard}
              className="inline-flex min-h-[44px] items-center rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B]"
            >
              Try Again
            </button>
            <button
              type="button"
              onClick={logout}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              Sign In Again
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Greeting Header */}
          <div className="flex flex-col gap-3 rounded-2xl border border-slate-200/80 bg-gradient-to-r from-emerald-50/80 via-white to-white px-5 py-4 dark:border-slate-800 dark:from-emerald-950/30 dark:via-[#0E1A24] dark:to-[#0E1A24] sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-display text-lg font-bold text-slate-900 sm:text-xl dark:text-white">
                {greeting}, {formatTitleCase(user?.name || 'Owner')}
              </p>
              <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">
                Here&apos;s what needs your attention today.
              </p>
            </div>
            <span className="inline-flex w-fit items-center rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300">
              {overviewPeriod} · {tHeading('heading.dashboardActive')}
            </span>
          </div>

          {/* Section 1: Four Primary Actions */}
          <section aria-label="Daily Actions">
            <h2 className="mb-3 font-display text-sm font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Quick Daily Actions
            </h2>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <button
                type="button"
                onClick={() => openRecordPay()}
                className="flex min-h-[84px] items-center gap-3 rounded-2xl bg-emerald-600 p-4 text-left text-white shadow-sm shadow-emerald-600/20 transition-colors hover:bg-emerald-700"
              >
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15">
                  <IndianRupee className="h-4 w-4" />
                </span>
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="text-sm font-bold">Record Rent</span>
                  <span className="text-xs text-emerald-50">
                    {unpaidList.length > 0 ? `${unpaidList.length} pending bills` : 'Mark Cash or UPI paid'}
                  </span>
                </span>
              </button>

              <Link
                to="/dashboard/tenants?new=1"
                className="flex min-h-[84px] items-center gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 text-left transition-all hover:border-emerald-500/40 hover:shadow-md dark:border-slate-800 dark:bg-[#0E1A24]"
              >
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
                  <UserPlus className="h-4 w-4" />
                </span>
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="text-sm font-bold text-slate-900 dark:text-white">Add Student</span>
                  <span className="text-xs text-slate-500 dark:text-slate-400">Assign room &amp; bed</span>
                </span>
              </Link>

              <Link
                to="/dashboard/complaints?status=OPEN"
                className="flex min-h-[84px] items-center gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 text-left transition-all hover:border-emerald-500/40 hover:shadow-md dark:border-slate-800 dark:bg-[#0E1A24]"
              >
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-400">
                  <MessageSquareWarning className="h-4 w-4" />
                </span>
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="text-sm font-bold text-slate-900 dark:text-white">Check Complaints</span>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {tHeading('heading.dashboardComplaintsHint')}
                  </span>
                </span>
              </Link>

              <Link
                to="/dashboard/properties?tab=rooms"
                className="flex min-h-[84px] items-center gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 text-left transition-all hover:border-emerald-500/40 hover:shadow-md dark:border-slate-800 dark:bg-[#0E1A24]"
              >
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400">
                  <BedDouble className="h-4 w-4" />
                </span>
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="text-sm font-bold text-slate-900 dark:text-white">Manage Rooms</span>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {tHeading('heading.dashboardManageRoomsHint')}
                  </span>
                </span>
              </Link>
            </div>
          </section>

          {/* Section 2: Important Hostel Status (4 Compact Summary Cards) */}
          <section aria-label="Hostel Status Summary">
            <h2 className="mb-3 font-display text-sm font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Hostel Status
            </h2>
            <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
              <Link
                to="/dashboard/tenants"
                className="group rounded-2xl border border-slate-200/80 bg-white p-4 transition-all hover:border-emerald-500/40 hover:shadow-md dark:border-slate-800 dark:bg-[#0E1A24]"
              >
                <div className="flex items-center justify-between gap-1">
                  <p className="text-xs font-medium text-slate-600 dark:text-slate-400">Students currently staying</p>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400 group-hover:text-[#065F46]" />
                </div>
                <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 sm:text-3xl dark:text-white">
                  {data.kpis.totalStudents ?? data.kpis.occupiedBeds}
                </p>
                <p className="mt-1 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                  {data.kpis.occupiedBeds} / {data.kpis.totalBeds} beds · {occupancyPercentage}%
                </p>
                <div
                  className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"
                  role="progressbar"
                  aria-label="Bed occupancy"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={occupancyPercentage}
                >
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-[width]"
                    style={{ width: `${occupancyPercentage}%` }}
                  />
                </div>
              </Link>

              <Link
                to="/dashboard/properties?tab=rooms"
                className="group rounded-2xl border border-slate-200/80 bg-white p-4 transition-all hover:border-emerald-500/40 hover:shadow-md dark:border-slate-800 dark:bg-[#0E1A24]"
              >
                <div className="flex items-center justify-between gap-1">
                  <p className="text-xs font-medium text-slate-600 dark:text-slate-400">Empty Beds</p>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400 group-hover:text-[#065F46]" />
                </div>
                <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-emerald-700 sm:text-3xl dark:text-emerald-400">
                  {data.kpis.vacantBeds}
                </p>
                <p className="mt-1 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                  {bedSummary?.summaryText}
                </p>
              </Link>

              <Link
                to="/dashboard/billing"
                className="group rounded-2xl border border-slate-200/80 bg-white p-4 transition-all hover:border-emerald-500/40 hover:shadow-md dark:border-slate-800 dark:bg-[#0E1A24]"
              >
                <div className="flex items-center justify-between gap-1">
                  <p className="text-xs font-medium text-slate-600 dark:text-slate-400">Rent Pending</p>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400 group-hover:text-[#065F46]" />
                </div>
                <p
                  className={`mt-2 font-mono text-2xl font-bold tabular-nums sm:text-3xl ${
                    data.kpis.pendingThisMonth > 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {formatINR(data.kpis.pendingThisMonth)}
                </p>
                <p className="mt-1 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                  {unpaidList.length} unpaid {unpaidList.length === 1 ? 'bill' : 'bills'}
                </p>
              </Link>

              <Link
                to="/dashboard/complaints?status=OPEN"
                className="group rounded-2xl border border-slate-200/80 bg-white p-4 transition-all hover:border-emerald-500/40 hover:shadow-md dark:border-slate-800 dark:bg-[#0E1A24]"
              >
                <div className="flex items-center justify-between gap-1">
                  <p className="text-xs font-medium text-slate-600 dark:text-slate-400">Open Complaints</p>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400 group-hover:text-[#065F46]" />
                </div>
                <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 sm:text-3xl dark:text-white">
                  {data.kpis.openComplaints}
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {data.kpis.openComplaints === 0 ? 'All issues resolved' : 'Tap to resolve issues'}
                </p>
              </Link>
            </div>
          </section>

          {/* Section 3: Needs Attention */}
          <section
            aria-label="Needs Attention"
            className="rounded-2xl border border-slate-200/80 bg-white dark:border-slate-800 dark:bg-[#0E1A24]"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-4 dark:border-slate-800">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                  {tHeading('heading.sectionNeedsAttention')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {totalAttentionItems > 0
                    ? `${totalAttentionItems} items need follow-up across rent, complaints, enquiries, and rooms`
                    : 'All daily hostel tasks are currently clear'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {allTasksClear ? (
                  <span className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-500/15 dark:text-emerald-400">
                    <CheckCircle2 className="h-4 w-4" />
                    All clear
                  </span>
                ) : overdueInvoices.length > 0 ? (
                  <span className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-3 py-1 text-xs font-semibold text-rose-700 dark:border-rose-900/70 dark:bg-rose-500/15 dark:text-rose-400">
                    <AlertCircle className="h-4 w-4" />
                    Rent overdue
                  </span>
                ) : unresolvedComplaints.length > 0 ? (
                  <span className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800 dark:border-amber-900/70 dark:bg-amber-500/15 dark:text-amber-400">
                    <AlertCircle className="h-4 w-4" />
                    Check complaints
                  </span>
                ) : (
                  <span className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800 dark:border-amber-900/70 dark:bg-amber-500/15 dark:text-amber-400">
                    <AlertCircle className="h-4 w-4" />
                    Follow-up needed
                  </span>
                )}
                {data.kpis.pendingUpiApprovals > 0 && (
                    <Link
                      to="/dashboard/billing"
                      className="inline-flex min-h-[38px] items-center rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                    >
                      {data.kpis.pendingUpiApprovals} UPI receipts to verify →
                    </Link>
                )}
              </div>
            </div>

            {totalAttentionItems === 0 &&
            data.upcomingMoveOuts.length === 0 &&
            data.kpis.pendingUpiApprovals === 0 ? (
              <div className="flex items-center gap-3 px-5 py-8 text-sm text-slate-600 dark:text-slate-400">
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400">
                    <CheckCircle2 className="h-5 w-5" />
                </span>
                <span>Everything is up to date — no overdue rent, open complaints, new enquiries, or maintenance rooms.</span>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {/* 1. Overdue Rent */}
                {overdueInvoices.map((item) => (
                  <div
                    key={`overdue-${item.invoiceId}`}
                    className="flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-red-600 dark:text-red-400">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        <span>Overdue rent · Due {formatDateIN(item.dueDate)}</span>
                      </p>
                      <Link
                        to={`/dashboard/tenants/${item.tenantId}`}
                        className="mt-0.5 block font-semibold text-slate-900 hover:text-[#065F46] dark:text-slate-100 dark:hover:text-teal-400"
                      >
                        {formatTitleCase(item.tenantName)}
                      </Link>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {item.propertyName}
                        {item.roomNumber ? ` · Room ${item.roomNumber}` : ''}
                        {item.bedLabel ? ` (${item.bedLabel})` : ''} · {item.periodLabel}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-end">
                      <span className="font-mono text-sm font-bold tabular-nums text-red-600 dark:text-red-400">
                        {formatINR(item.balanceDue)}
                      </span>
                      <button
                        type="button"
                        onClick={() => openRecordPay(item)}
                        className="inline-flex min-h-[44px] items-center gap-1 rounded-lg bg-[#065F46] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] whitespace-nowrap"
                      >
                        <IndianRupee className="h-3.5 w-3.5" />
                        <span>Record Rent</span>
                      </button>
                      {item.tenantPhone && !isExternalMessagingDisabled() && (
                        <a
                          href={buildWhatsAppReminderUrl({
                            phone: item.tenantPhone,
                            tenantName: item.tenantName,
                            propertyName: item.propertyName,
                            invoiceNumber: item.invoiceNumber,
                            periodLabel: item.periodLabel,
                            balanceDue: item.balanceDue,
                            dueDate: item.dueDate,
                            upiId: organization?.upiId,
                          })}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`Send WhatsApp reminder to ${item.tenantName}`}
                          className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          <MessageCircle className="h-3.5 w-3.5 text-[#065F46] dark:text-emerald-400" />
                          <span>Remind</span>
                        </a>
                      )}
                    </div>
                  </div>
                ))}

                {/* 2. Partially Paid Rent */}
                {partialInvoices.map((item) => (
                  <div
                    key={`partial-${item.invoiceId}`}
                    className="flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">
                        Partially paid rent · {formatInvoiceStatus(item.status)}
                      </p>
                      <Link
                        to={`/dashboard/tenants/${item.tenantId}`}
                        className="mt-0.5 block font-semibold text-slate-900 hover:text-[#065F46] dark:text-slate-100 dark:hover:text-teal-400"
                      >
                        {formatTitleCase(item.tenantName)}
                      </Link>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {item.propertyName}
                        {item.roomNumber ? ` · Room ${item.roomNumber}` : ''}
                        {item.bedLabel ? ` (${item.bedLabel})` : ''} · {item.periodLabel}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-end">
                      <span className="font-mono text-sm font-bold tabular-nums text-amber-700 dark:text-amber-400">
                        {formatINR(item.balanceDue)} left
                      </span>
                      <button
                        type="button"
                        onClick={() => openRecordPay(item)}
                        className="inline-flex min-h-[44px] items-center gap-1 rounded-lg bg-[#065F46] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] whitespace-nowrap"
                      >
                        <IndianRupee className="h-3.5 w-3.5" />
                        <span>Collect Balance</span>
                      </button>
                    </div>
                  </div>
                ))}

                {/* 3. Unresolved Complaints */}
                {unresolvedComplaints.map((c) => (
                  <div
                    key={`complaint-${c.id}`}
                    className="flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                        <MessageSquareWarning className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                        <span>
                          Unresolved complaint · {formatComplaintCategory(c.category)} · {formatPriorityLabel(c.priority)}
                        </span>
                      </p>
                      <p className="mt-0.5 font-semibold text-slate-900 dark:text-white">{c.title}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {formatTitleCase(c.tenantName)}
                        {c.roomNumber ? ` · Room ${c.roomNumber}` : ''} · {c.propertyName}
                      </p>
                    </div>
                    <Link
                      to={`/dashboard/complaints?status=${c.status}&id=${c.id}`}
                      className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-[#065F46] hover:bg-slate-50 dark:border-slate-700 dark:text-emerald-400 dark:hover:bg-slate-800"
                    >
                      Resolve Complaint →
                    </Link>
                  </div>
                ))}

                {/* 4. New Room Enquiries */}
                {newEnquiries.map((eq) => (
                  <div
                    key={`enquiry-${eq.id}`}
                    className="flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-[#065F46] dark:text-emerald-400">
                        <Inbox className="h-3.5 w-3.5 shrink-0" />
                        <span>New room enquiry</span>
                      </p>
                      <p className="mt-0.5 font-semibold text-slate-900 dark:text-white">{formatTitleCase(eq.name)}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {eq.phone ? formatIndianPhone(eq.phone) : eq.email || 'Contact on file'} · {eq.propertyName}
                        {eq.sharingPreference ? ` · ${eq.sharingPreference}` : ''}
                      </p>
                    </div>
                    <Link
                      to="/dashboard/leads"
                      className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-[#065F46] hover:bg-slate-50 dark:border-slate-700 dark:text-emerald-400 dark:hover:bg-slate-800"
                    >
                      Open Enquiries →
                    </Link>
                  </div>
                ))}

                {/* 5. Rooms Needing Maintenance */}
                {maintenanceBeds.map((b) => (
                  <div
                    key={`maint-${b.bedId}`}
                    className="flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400">
                        <Wrench className="h-3.5 w-3.5 shrink-0" />
                        <span>Room / bed under maintenance</span>
                      </p>
                      <p className="mt-0.5 font-semibold text-slate-900 dark:text-white">
                        Room {b.roomNumber || '—'} · Bed {b.bedLabel}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {b.propertyName}
                        {b.notes ? ` · ${b.notes}` : ''}
                      </p>
                    </div>
                    <Link
                      to="/dashboard/properties?tab=rooms"
                      className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-[#065F46] hover:bg-slate-50 dark:border-slate-700 dark:text-emerald-400 dark:hover:bg-slate-800"
                    >
                      Manage Room →
                    </Link>
                  </div>
                ))}

                {/* 6. Upcoming Move-Outs (On Notice) */}
                {data.upcomingMoveOuts.map((m) => (
                  <div
                    key={`moveout-${m.id}`}
                    className="flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                        Upcoming move-out · Leaving {formatDateIN(m.leaveDate)}
                      </p>
                      <Link
                        to={`/dashboard/tenants/${m.id}`}
                        className="mt-0.5 block font-semibold text-slate-900 hover:text-[#065F46] dark:text-slate-100 dark:hover:text-teal-400"
                      >
                        {m.name}
                      </Link>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {m.propertyName}
                        {m.roomNumber ? ` · Room ${m.roomNumber}` : ''} · Deposit {formatINR(m.securityDeposit)}
                      </p>
                    </div>
                    <Link
                      to={`/dashboard/tenants/${m.id}`}
                      className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-[#065F46] hover:bg-slate-50 dark:border-slate-700 dark:text-emerald-400 dark:hover:bg-slate-800"
                    >
                      Settle Exit →
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Section 4: Financial Analysis (Below Operational Sections) */}
          <section
            aria-label="Financial Analysis"
            className="rounded-2xl border border-slate-200/80 bg-white p-5 dark:border-slate-800 dark:bg-[#0E1A24]"
          >
            <div className="flex flex-col justify-between gap-2 border-b border-slate-200 pb-4 sm:flex-row sm:items-center dark:border-slate-800">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                  {tHeading('heading.sectionFinancialSummary')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {data.financialSummary?.periodLabel || data.periodLabel} income, expenses, and 6-month trend
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs font-semibold">
                <Link to="/dashboard/expenses" className="text-[#065F46] hover:underline dark:text-emerald-400">
                  Detailed Expenses
                </Link>
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                <Link to="/dashboard/expenses#monthly-pnl" className="text-[#065F46] hover:underline dark:text-emerald-400">
                  Monthly Reports
                </Link>
              </div>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <div className="rounded-2xl border border-slate-200/80 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {tHeading('heading.dashboardRentCollected')}
                </p>
                <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-[#065F46] dark:text-emerald-400">
                  {formatINR(monthlyIncome)}
                </p>
              </div>
              <div className="rounded-2xl border border-slate-200/80 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {tHeading('heading.dashboardHostelExpenses')}
                </p>
                <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                  {formatINR(monthlyExpenses)}
                </p>
              </div>
              <div className="rounded-2xl border border-slate-200/80 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {tHeading('heading.dashboardNetProfit')}
                </p>
                <p
                  className={`mt-1 font-mono text-2xl font-bold tabular-nums ${
                    netProfit >= 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {formatINR(netProfit)}
                </p>
              </div>
            </div>

            <div className="mt-6">
              <h3 className="mb-3 font-display text-sm font-semibold text-slate-800 dark:text-slate-200">
                {tHeading('heading.sectionIncomeExpenses')}
              </h3>
              {sixMonthCollected === 0 ? (
                <div className="flex min-h-40 items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-5 text-center dark:border-slate-700 dark:bg-slate-950">
                  <p className="max-w-sm text-sm font-medium text-slate-600 dark:text-slate-300">
                    Record your first rent payment to see monthly trends.
                  </p>
                </div>
              ) : (
                <div className="h-64 w-full min-w-0 sm:h-72">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.revenueSeries} margin={{ top: 8, right: 12, left: 4, bottom: 16 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#64748b' }} tickMargin={8} />
                      <YAxis
                        width={56}
                        tick={{ fontSize: 11, fill: '#64748b' }}
                        tickFormatter={(value) =>
                          value >= 1000 ? `₹${Math.round(value / 1000)}k` : formatINR(Number(value))
                        }
                      />
                      <Tooltip
                        formatter={(val: any, name: any) => [formatINR(Number(val)), String(name)]}
                        contentStyle={{
                          borderRadius: '8px',
                          border: '1px solid #cbd5e1',
                          fontSize: '12px',
                        }}
                      />
                      <Legend verticalAlign="bottom" height={32} wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                      <Bar
                        dataKey="collected"
                        name="Collected Rent"
                        fill="#0F766E"
                        radius={[4, 4, 0, 0]}
                        isAnimationActive={false}
                      />
                      <Bar
                        dataKey="expense"
                        name="Expenses"
                        fill="#64748B"
                        radius={[4, 4, 0, 0]}
                        isAnimationActive={false}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* Record Rent Modal */}
      {payModalOpen && (
        <AccessibleModal
          open
          busy={savingPay}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          onClose={() => setPayModalOpen(false)}
          ariaLabel="Record Rent"
        >
          {unpaidList.length === 0 ? (
            <div className="flex max-h-[88vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-[#0E1A24]">
              <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
                <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Record Rent</h3>
                <button
                  type="button"
                  onClick={() => setPayModalOpen(false)}
                  aria-label="Close payment modal"
                  className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto px-5 py-4">
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  All rent bills are currently paid. You can still review past receipts or generate new monthly bills from
                  Rent Overview.
                </p>
              </div>
              <div className="mt-auto flex shrink-0 justify-end gap-2 border-t border-slate-200 bg-white px-5 py-4 dark:border-slate-800 dark:bg-[#0E1A24]">
                <button
                  type="button"
                  onClick={() => setPayModalOpen(false)}
                  className="min-h-[44px] rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium dark:border-slate-700"
                >
                  Close
                </button>
                <Link
                  to="/dashboard/billing"
                  onClick={() => setPayModalOpen(false)}
                  className="inline-flex min-h-[44px] items-center rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 dark:bg-emerald-500 dark:text-slate-950 dark:hover:bg-emerald-400"
                >
                  Open Rent Overview
                </Link>
              </div>
            </div>
          ) : (
            <form
              onSubmit={handleRecordPayment}
              className="flex max-h-[88vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-[#0E1A24]"
            >
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
                <div>
                  <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Record Rent</h3>
                  {payTarget && !billPickerOpen && (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Receipt #{payTarget.invoiceNumber.split('/').pop() || String(payTarget.invoiceId).padStart(4, '0')}
                      {' · '}Balance Due {formatINR(payTarget.balanceDue)}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setPayModalOpen(false)}
                  aria-label="Close payment modal"
                  className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
                {billPickerOpen ? (
                  <div className="space-y-3">
                    <label htmlFor="home-record-rent-search" className="block text-xs font-medium">
                      Search student or pending bill
                    </label>
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500 dark:text-slate-400" />
                      <input
                        id="home-record-rent-search"
                        type="search"
                        autoFocus
                        value={billSearch}
                        onChange={(e) => setBillSearch(e.target.value)}
                        placeholder="Name, room number, or mobile..."
                        className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white pl-9 pr-10 text-sm text-slate-900 placeholder:text-slate-500 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 dark:border-slate-700 dark:bg-[#09121B] dark:text-slate-100 dark:placeholder:text-slate-400"
                      />
                      {billSearch && (
                        <button
                          type="button"
                          aria-label="Clear student search"
                          onClick={() => setBillSearch('')}
                          className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                    <div className="space-y-2">
                      {filteredUnpaidList.length === 0 ? (
                        <p className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                          No pending bills match that search.
                        </p>
                      ) : (
                        filteredUnpaidList.map((invoice) => (
                          <button
                            key={invoice.invoiceId}
                            type="button"
                            onClick={() => handleSelectInvoiceForPay(invoice.invoiceId)}
                            className="w-full rounded-xl border border-slate-200 bg-white p-3 text-left transition-colors hover:border-emerald-500 hover:bg-emerald-50/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-slate-800 dark:bg-[#09121B] dark:hover:bg-emerald-950/20"
                          >
                            <span className="flex items-start justify-between gap-2">
                              <span className="min-w-0">
                                <span className="block truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                                  {formatTitleCase(invoice.tenantName)}
                                </span>
                                <span className="mt-1 inline-flex max-w-full rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                                  {invoice.roomNumber
                                    ? `Room ${invoice.roomNumber}${invoice.bedLabel ? ` · ${formatBedLabel(invoice.bedLabel)}` : ''}`
                                    : invoice.propertyName}
                                </span>
                                <span className="mt-1 block text-[11px] text-slate-600 dark:text-slate-400">
                                  Bill: {invoice.periodLabel}
                                </span>
                              </span>
                              <span className="shrink-0 text-right">
                                <span className="block font-mono text-sm font-bold tabular-nums text-amber-700 dark:text-amber-300">
                                  {formatINR(invoice.balanceDue)}
                                </span>
                              </span>
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                ) : payTarget ? (
                  <>
                    <div className="rounded-xl border border-emerald-300 bg-emerald-50/70 p-3 dark:border-emerald-800 dark:bg-emerald-950/25">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-start gap-2">
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                              {formatTitleCase(payTarget.tenantName)}
                            </p>
                            <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                              {payTarget.roomNumber
                                ? `Room ${payTarget.roomNumber}${payTarget.bedLabel ? ` · ${formatBedLabel(payTarget.bedLabel)}` : ''}`
                                : payTarget.propertyName}
                              {' · '}{payTarget.periodLabel}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setBillPickerOpen(true);
                            setBillSearch('');
                          }}
                          className="min-h-[36px] shrink-0 rounded-lg px-2.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 dark:text-emerald-300 dark:hover:bg-emerald-900/40"
                        >
                          Change
                        </button>
                      </div>
                    </div>

                    <div>
                      <label htmlFor="home-record-rent-amount" className="block text-xs font-medium">
                        Amount Received (₹)
                      </label>
                      <input
                        id="home-record-rent-amount"
                        type="number"
                        required
                        min={1}
                        max={payTarget.balanceDue || 999999}
                        value={payForm.amount}
                        onChange={(e) => setPayForm((prev) => ({ ...prev, amount: Number(e.target.value) }))}
                        className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 dark:border-slate-700 dark:bg-[#09121B] dark:text-slate-100"
                      />
                      {payForm.amount > 0 && payForm.amount < payTarget.balanceDue && (
                        <button
                          type="button"
                          onClick={() => setPayForm((prev) => ({ ...prev, amount: payTarget.balanceDue }))}
                          className="mt-2 min-h-[32px] rounded-full border border-emerald-200 bg-emerald-50 px-3 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300 dark:hover:bg-emerald-950"
                        >
                          Full: {formatINR(payTarget.balanceDue)}
                        </button>
                      )}
                    </div>

                    <fieldset>
                      <legend className="mb-2 text-xs font-medium">Payment Mode</legend>
                      <div className="grid grid-cols-3 gap-2">
                        {[
                          { value: 'UPI' as const, label: 'UPI', icon: <Smartphone className="h-4 w-4" /> },
                          { value: 'CASH' as const, label: 'Cash', icon: <Banknote className="h-4 w-4" /> },
                          { value: 'BANK' as const, label: 'Bank', icon: <Building2 className="h-4 w-4" /> },
                        ].map((mode) => (
                          <button
                            key={mode.value}
                            type="button"
                            aria-pressed={payForm.method === mode.value}
                            onClick={() =>
                              setPayForm((prev) => ({
                                ...prev,
                                method: mode.value,
                                reference: mode.value === 'CASH' ? '' : prev.reference,
                              }))
                            }
                            className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border px-2 text-xs font-semibold transition-colors ${
                              payForm.method === mode.value
                                ? 'border-emerald-600 bg-emerald-600 text-white shadow-sm dark:border-emerald-500 dark:bg-emerald-500 dark:text-slate-950'
                                : 'border-slate-300 bg-white text-slate-700 hover:border-emerald-500 dark:border-slate-700 dark:bg-[#09121B] dark:text-slate-200'
                            }`}
                          >
                            {mode.icon}
                            {mode.label}
                          </button>
                        ))}
                      </div>
                    </fieldset>

                    <div>
                      <label htmlFor="home-record-rent-date" className="block text-xs font-medium">
                        Payment Date
                      </label>
                      <input
                        id="home-record-rent-date"
                        type="date"
                        required
                        value={payForm.paidAt}
                        onChange={(e) => setPayForm((prev) => ({ ...prev, paidAt: e.target.value }))}
                        className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-[#09121B] dark:text-slate-100"
                      />
                    </div>
                    {payForm.method !== 'CASH' && (
                      <div>
                        <label htmlFor="home-record-rent-ref" className="block text-xs font-medium">
                          UTR / Reference No. (Optional)
                        </label>
                        <input
                          id="home-record-rent-ref"
                          value={payForm.reference}
                          onChange={(e) => setPayForm((prev) => ({ ...prev, reference: e.target.value }))}
                          placeholder="Enter UTR or reference number"
                          className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-[#09121B] dark:text-slate-100"
                        />
                      </div>
                    )}
                  </>
                ) : null}
              </div>
              <div className="mt-auto flex shrink-0 justify-end gap-2 border-t border-slate-200 bg-white px-5 py-4 dark:border-slate-800 dark:bg-[#0E1A24]">
                <button
                  type="button"
                  onClick={() => setPayModalOpen(false)}
                  className="min-h-[44px] rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium dark:border-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingPay || !payTarget || billPickerOpen}
                  className="min-h-[44px] rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 dark:bg-emerald-500 dark:text-slate-950 dark:hover:bg-emerald-400"
                >
                  {savingPay ? 'Recording...' : 'Confirm Payment'}
                </button>
              </div>
            </form>
          )}
        </AccessibleModal>
      )}
    </DashboardLayout>
  );
}
