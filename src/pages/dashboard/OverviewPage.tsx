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
  BedDouble,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  ImagePlus,
  Inbox,
  IndianRupee,
  MessageCircle,
  MessageSquareWarning,
  Search,
  Sparkles,
  UserPlus,
  Wrench,
  X,
} from 'lucide-react';
import { RecordPaymentModal, type RecordPaymentSubmitPayload } from '../../components/billing/RecordPaymentModal';
import type { WhatsappReceiptInfo } from '../../components/billing/WhatsappReceiptBadge';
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
import {
  buildHostelSetupChecklist,
  resolvePgAssistantResponse,
  summarizeListingReadiness,
  type PgAssistantPromptId,
} from '../../lib/overviewAssistant';
import { isPilotOrganization } from '../../lib/subscriptionPolicy';

interface OverdueTenantItem {
  invoiceId: number;
  invoiceNumber: string;
  tenantId: number;
  tenantName: string;
  tenantPhone: string | null;
  whatsappNotificationConsent?: boolean;
  whatsappOptedOut?: boolean;
  propertyName: string;
  roomNumber?: string;
  bedLabel?: string;
  dueDate: string;
  amount?: number;
  paidAmount?: number;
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
  isMasked?: boolean;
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
  properties: Array<{
    id: number;
    name: string;
    isPublic?: boolean;
    photos?: string[];
    latitude?: number | null;
    longitude?: number | null;
    automationEnabled?: boolean;
  }>;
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
  const [savingPay, setSavingPay] = useState(false);
  const [pilotDismissed, setPilotDismissed] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem('pgdesk_pilot_banner_dismissed') === '1';
    } catch {
      return false;
    }
  });
  const [activeAssistantPrompt, setActiveAssistantPrompt] = useState<PgAssistantPromptId | null>(null);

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
    setPayModalOpen(true);
  };

  const handleSelectInvoiceForPay = (invoiceId: number) => {
    const found = unpaidList.find((inv) => inv.invoiceId === invoiceId) || null;
    setPayTarget(found);
    setBillPickerOpen(false);
    setBillSearch('');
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

  const handleConfirmOverviewPayment = async (payload: RecordPaymentSubmitPayload) => {
    if (!payTarget || savingPay) return;
    setSavingPay(true);
    try {
      const res = await apiFetch<{ whatsappReceipt?: WhatsappReceiptInfo }>('/api/billing/payments', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const receipt = res.whatsappReceipt;
      const receiptNote =
        receipt?.status === 'SENT' || receipt?.status === 'DELIVERED' || receipt?.status === 'READ'
          ? 'WhatsApp receipt sent.'
          : receipt?.status === 'PENDING' || receipt?.status === 'QUEUED' || receipt?.status === 'PROCESSING'
            ? 'WhatsApp receipt queued.'
            : receipt?.status === 'FAILED'
              ? `WhatsApp receipt failed${receipt.reason ? ': ' + receipt.reason : '.'}`
              : receipt?.status === 'SKIPPED'
                ? `WhatsApp receipt skipped${receipt.reason ? ' (' + receipt.reason + ')' : '.'}`
                : 'WhatsApp receipt not sent.';
      showToast(
        `Recorded ${formatINR(payload.amount)} from ${payTarget.tenantName} · ${receiptNote}`,
        receipt?.status === 'FAILED' ? 'error' : 'success'
      );
      setPayModalOpen(false);
      setPayTarget(null);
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
  const isOwnerPilotTester = user?.role === 'OWNER' && isPilotOrganization(organization);
  const studentsCount = data ? (data.kpis.totalStudents ?? data.kpis.occupiedBeds) : 0;
  const hasZeroStudents = Boolean(data && studentsCount === 0);
  const primaryProperty =
    data?.properties.find((p) => String(p.id) === selectedPropertyId) ?? data?.properties[0];
  const listingReadiness = summarizeListingReadiness(primaryProperty);
  const setupChecklist = data
    ? buildHostelSetupChecklist({
        totalBeds: data.kpis.totalBeds,
        studentsCount,
        primaryPropertyId: primaryProperty?.id,
        readiness: listingReadiness,
      })
    : null;
  const assistantResponse =
    data && activeAssistantPrompt
      ? resolvePgAssistantResponse({
          promptId: activeAssistantPrompt,
          studentsCount,
          unpaidItems: unpaidList,
          newLeads: data.kpis.newLeads,
          readiness: listingReadiness,
          primaryPropertyId: primaryProperty?.id,
          primaryPropertyName: primaryProperty?.name,
          upiId: organization?.upiId,
        })
      : null;

  const dismissPilotBanner = () => {
    setPilotDismissed(true);
    try {
      window.localStorage.setItem('pgdesk_pilot_banner_dismissed', '1');
    } catch {
      // Ignore storage failures in private browsing
    }
  };

  const hostelFilterControl = (
    <Select
      aria-label="Filter dashboard by hostel"
      value={selectedPropertyId}
      onChange={(e) => setSelectedPropertyId(e.target.value)}
      className="min-h-[44px] max-w-[116px] rounded-xl border border-slate-300 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-800 focus:border-emerald-600 focus:outline-none sm:min-h-[38px] sm:max-w-[180px] sm:px-3 sm:text-xs dark:border-white/20 dark:bg-slate-900 dark:text-slate-100"
    >
      <option value="">All Hostels</option>
      {data?.properties.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </Select>
  );

  return (
    <DashboardLayout
      title={tHeading('heading.pageOverview')}
      mobileTitle={tHeading('heading.dashboardOverview')}
      breadcrumb={overviewPeriod}
      inlineHeaderControl={hostelFilterControl}
      moreBadgeCount={(data?.kpis.openComplaints ?? 0) + (data?.kpis.newLeads ?? 0)}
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
        <div className="space-y-5">
          {/* Greeting Header */}
          <div className="flex flex-col gap-2.5 rounded-2xl border border-slate-200/80 bg-gradient-to-r from-emerald-50/80 via-white to-white px-4 py-3.5 dark:border-slate-800 dark:from-emerald-950/30 dark:via-[#0E1A24] dark:to-[#0E1A24] sm:flex-row sm:items-center sm:justify-between sm:px-5 sm:py-4">
            <div className="min-w-0">
              <p className="font-display text-base font-bold text-slate-900 sm:text-xl dark:text-white">
                {greeting}, {formatTitleCase(user?.name || 'Owner')}
              </p>
              <p className="mt-0.5 text-xs text-slate-600 sm:text-sm dark:text-slate-300">
                {hasZeroStudents
                  ? `${data.kpis.vacantBeds} empty beds ready · Finish quick setup to start tracking rent.`
                  : "Here's what needs your attention today."}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {isOwnerPilotTester && pilotDismissed && (
                <Link
                  to="/dashboard/subscription-billing"
                  className="inline-flex items-center rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-[#065F46] dark:text-emerald-300"
                >
                  Free Pilot
                </Link>
              )}
              <span className="inline-flex w-fit items-center rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300">
                {overviewPeriod} · {tHeading('heading.dashboardActive')}
              </span>
            </div>
          </div>

          {/* Compact Dismissible Pilot Banner (collapses to 1-line badge after dismissal) */}
          {isOwnerPilotTester && !pilotDismissed && (
            <section
              aria-label="Early Pilot Tester status"
              className="flex items-start justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2 sm:items-center dark:border-emerald-500/30 dark:bg-emerald-950/35"
            >
              <div className="min-w-0 text-xs leading-snug">
                <span className="font-semibold text-[#065F46] dark:text-emerald-300">
                  You&apos;re an Early Pilot Tester
                </span>{' '}
                <span className="text-slate-700 dark:text-slate-200">
                  · Enjoy free access during the pilot testing period. Your feedback helps us build a better product.{' '}
                </span>
                <Link
                  to="/dashboard/subscription-billing"
                  className="font-semibold text-[#065F46] underline underline-offset-2 dark:text-emerald-300"
                >
                  Plan status
                </Link>
              </div>
              <button
                type="button"
                aria-label="Dismiss pilot notice"
                onClick={dismissPilotBanner}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-emerald-500/20 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </section>
          )}

          {/* Section 1: Context-Aware Quick Daily Actions */}
          <section aria-label="Daily Actions">
            <h2 className="mb-2.5 font-display text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Quick Daily Actions
            </h2>
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
              {hasZeroStudents ? (
                <>
                  <Link
                    to={
                      data.kpis.totalBeds > 0 && primaryProperty
                        ? `/dashboard/properties/${primaryProperty.id}/logbook`
                        : '/dashboard/tenants?new=1'
                    }
                    className="flex min-h-[78px] items-center gap-2 rounded-2xl bg-emerald-600 p-3 text-left text-white shadow-sm shadow-emerald-600/20 transition-colors hover:bg-emerald-700 sm:gap-3 sm:p-4"
                  >
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white/15 sm:h-9 sm:w-9">
                      <UserPlus className="h-4 w-4" />
                    </span>
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-[13px] leading-tight font-bold sm:text-sm">
                        {data.kpis.totalBeds > 0 ? 'Assign Students' : 'Add Student'}
                      </span>
                      <span className="truncate text-[11px] text-emerald-50 sm:text-xs">
                        {data.kpis.totalBeds > 0 ? 'Import PG sheet' : 'Room & bed'}
                      </span>
                    </span>
                  </Link>

                  <button
                    type="button"
                    onClick={() => openRecordPay()}
                    className="flex min-h-[78px] items-center gap-2 rounded-2xl border border-slate-200/80 bg-white p-3 text-left transition-all hover:border-emerald-500/40 hover:shadow-md sm:gap-3 sm:p-4 dark:border-slate-800 dark:bg-[#0E1A24]"
                  >
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 sm:h-9 sm:w-9 dark:bg-emerald-500/15 dark:text-emerald-400">
                      <IndianRupee className="h-4 w-4" />
                    </span>
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-[13px] leading-tight font-bold text-slate-900 sm:text-sm dark:text-white">
                        Record Rent
                      </span>
                      <span className="truncate text-[11px] text-slate-500 sm:text-xs dark:text-slate-400">
                        {unpaidList.length > 0 ? `${unpaidList.length} pending bills` : 'Cash or UPI'}
                      </span>
                    </span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => openRecordPay()}
                    className="flex min-h-[78px] items-center gap-2 rounded-2xl bg-emerald-600 p-3 text-left text-white shadow-sm shadow-emerald-600/20 transition-colors hover:bg-emerald-700 sm:gap-3 sm:p-4"
                  >
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white/15 sm:h-9 sm:w-9">
                      <IndianRupee className="h-4 w-4" />
                    </span>
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-[13px] leading-tight font-bold sm:text-sm">Record Rent</span>
                      <span className="truncate text-[11px] text-emerald-50 sm:text-xs">
                        {unpaidList.length > 0 ? `${unpaidList.length} pending bills` : 'Cash or UPI'}
                      </span>
                    </span>
                  </button>

                  <Link
                    to="/dashboard/tenants?new=1"
                    className="flex min-h-[78px] items-center gap-2 rounded-2xl border border-slate-200/80 bg-white p-3 text-left transition-all hover:border-emerald-500/40 hover:shadow-md sm:gap-3 sm:p-4 dark:border-slate-800 dark:bg-[#0E1A24]"
                  >
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600 sm:h-9 sm:w-9 dark:bg-blue-500/15 dark:text-blue-400">
                      <UserPlus className="h-4 w-4" />
                    </span>
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-[13px] leading-tight font-bold text-slate-900 sm:text-sm dark:text-white">
                        Add Student
                      </span>
                      <span className="truncate text-[11px] text-slate-500 sm:text-xs dark:text-slate-400">
                        Room &amp; bed
                      </span>
                    </span>
                  </Link>
                </>
              )}

              <Link
                to="/dashboard/complaints?status=OPEN"
                className="flex min-h-[78px] items-center gap-2 rounded-2xl border border-slate-200/80 bg-white p-3 text-left transition-all hover:border-emerald-500/40 hover:shadow-md sm:gap-3 sm:p-4 dark:border-slate-800 dark:bg-[#0E1A24]"
              >
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600 sm:h-9 sm:w-9 dark:bg-amber-500/15 dark:text-amber-400">
                  <MessageSquareWarning className="h-4 w-4" />
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-[13px] leading-tight font-bold text-slate-900 sm:text-sm dark:text-white">
                    Complaints
                  </span>
                  <span className="truncate text-[11px] text-slate-500 sm:text-xs dark:text-slate-400">
                    {data.kpis.openComplaints > 0 ? `${data.kpis.openComplaints} open` : 'Water, Wi-Fi'}
                  </span>
                </span>
              </Link>

              <Link
                to="/dashboard/properties?tab=rooms"
                className="flex min-h-[78px] items-center gap-2 rounded-2xl border border-slate-200/80 bg-white p-3 text-left transition-all hover:border-emerald-500/40 hover:shadow-md sm:gap-3 sm:p-4 dark:border-slate-800 dark:bg-[#0E1A24]"
              >
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 sm:h-9 sm:w-9 dark:bg-indigo-500/15 dark:text-indigo-400">
                  <BedDouble className="h-4 w-4" />
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-[13px] leading-tight font-bold text-slate-900 sm:text-sm dark:text-white">
                    Manage Rooms
                  </span>
                  <span className="truncate text-[11px] text-slate-500 sm:text-xs dark:text-slate-400">
                    {data.kpis.vacantBeds} empty beds
                  </span>
                </span>
              </Link>
            </div>

            {/* Lightweight PG Assistant Strip */}
            <div className="mt-3 rounded-2xl border border-cyan-500/30 bg-gradient-to-r from-cyan-500/8 via-white to-emerald-500/8 p-3.5 dark:border-cyan-400/25 dark:from-[#0B1F2C] dark:via-[#0E1A24] dark:to-[#0C1D24]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-700 dark:text-cyan-300">
                    <Sparkles className="h-4 w-4" />
                  </span>
                  <span className="font-display text-sm font-bold text-slate-900 dark:text-white">
                    PG Assistant
                  </span>
                </div>
                <Link
                  to={
                    primaryProperty
                      ? `/dashboard/properties?edit=${primaryProperty.id}`
                      : '/dashboard/properties?editPublic=1'
                  }
                  className="inline-flex items-center gap-1 rounded-full border border-cyan-500/35 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-800 hover:bg-cyan-500/20 dark:text-cyan-200"
                >
                  <span>Listing Score {listingReadiness.readyScore}/4</span>
                  {listingReadiness.readyScore < 4 && <span>· Fix media/GPS</span>}
                </Link>
              </div>

              <div className="mt-2.5 flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
                {(
                  [
                    { id: 'unpaid', label: "Who hasn't paid?" },
                    { id: 'whatsapp', label: 'Draft WhatsApp reminder' },
                    { id: 'leads', label: `Why ${data.kpis.newLeads} leads?` },
                  ] as const
                ).map((prompt) => {
                  const selected = activeAssistantPrompt === prompt.id;
                  return (
                    <button
                      key={prompt.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() =>
                        setActiveAssistantPrompt((cur) => (cur === prompt.id ? null : prompt.id))
                      }
                      className={`inline-flex min-h-[40px] shrink-0 items-center rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                        selected
                          ? 'border-cyan-500 bg-cyan-500/20 text-cyan-950 dark:border-cyan-400 dark:text-cyan-100'
                          : 'border-slate-300 bg-white text-slate-800 hover:border-cyan-500/50 dark:border-white/15 dark:bg-slate-900/90 dark:text-slate-200'
                      }`}
                    >
                      {prompt.label}
                    </button>
                  );
                })}
              </div>

              {assistantResponse && (
                <div className="mt-3 rounded-xl border border-slate-200 bg-white/95 p-3 dark:border-white/10 dark:bg-slate-950/75">
                  <p className="text-xs font-semibold text-slate-900 dark:text-white">
                    {assistantResponse.summary}
                  </p>
                  {assistantResponse.bullets.length > 0 && (
                    <ul className="mt-1.5 list-inside list-disc space-y-1 text-xs text-slate-600 dark:text-slate-300">
                      {assistantResponse.bullets.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  )}
                  {assistantResponse.draftText && (
                    <div className="mt-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-slate-800 dark:text-slate-100">
                      <p className="leading-relaxed">{assistantResponse.draftText}</p>
                      <button
                        type="button"
                        onClick={() => {
                          if (typeof navigator !== 'undefined' && navigator.clipboard) {
                            void navigator.clipboard.writeText(assistantResponse.draftText || '');
                            showToast('WhatsApp reminder draft copied.', 'success');
                          }
                        }}
                        className="mt-2 inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-[#065F46] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#064E3B]"
                      >
                        <Copy className="h-3 w-3" />
                        <span>Copy reminder</span>
                      </button>
                    </div>
                  )}
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {assistantResponse.actions.map((act) => (
                      <Link
                        key={act.to + act.label}
                        to={act.to}
                        target={act.external ? '_blank' : undefined}
                        className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                          act.primary
                            ? 'bg-[#065F46] text-white hover:bg-[#064E3B] dark:bg-emerald-500 dark:text-slate-950'
                            : 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 dark:border-white/15 dark:bg-slate-900 dark:text-slate-200'
                        }`}
                      >
                        <span>{act.label}</span>
                        {act.external && <ExternalLink className="h-3 w-3" />}
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* 1-Click Public Listing, Photos, Video & Student Leads Card */}
            <div className="mt-3 flex flex-col justify-between gap-3 rounded-2xl border border-emerald-200/80 bg-gradient-to-r from-emerald-50/80 via-white to-cyan-50/60 p-4 sm:flex-row sm:items-center dark:border-emerald-900/50 dark:from-emerald-950/30 dark:via-[#0E1A24] dark:to-cyan-950/20">
              <div className="flex min-w-0 items-start gap-3">
                <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-600/15 text-[#065F46] dark:bg-emerald-500/20 dark:text-emerald-300">
                  <ImagePlus className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <p className="font-display text-sm font-bold text-slate-900 dark:text-white">
                    Public Hostel Listing, Photos, Walkthrough Video &amp; Near-Me Pin
                  </p>
                  <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
                    Update real hostel photos, YouTube/Reel/MP4 walkthrough videos, and exact GPS location so students near your PG find and enquire with you directly.
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Link
                  to={
                    selectedPropertyId
                      ? `/dashboard/properties?edit=${encodeURIComponent(selectedPropertyId)}`
                      : '/dashboard/properties?editPublic=1'
                  }
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#065F46] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#064E3B]"
                >
                  <ImagePlus className="h-3.5 w-3.5" />
                  <span>Edit Listing &amp; Media</span>
                </Link>
                <Link
                  to="/dashboard/leads"
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <span>Student Leads ({data.kpis.newLeads})</span>
                </Link>
                <Link
                  to="/hostels"
                  target="_blank"
                  className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <span>Near-Me Directory</span>
                  <ExternalLink className="h-3 w-3" />
                </Link>
              </div>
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
                  {hasZeroStudents ? 'Hostel Setup Checklist' : tHeading('heading.sectionNeedsAttention')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {totalAttentionItems > 0
                    ? `${totalAttentionItems} items need follow-up across rent, complaints, enquiries, and rooms`
                    : hasZeroStudents
                      ? 'Complete these quick steps to activate rent tracking and Near-Me student leads'
                      : 'All daily hostel tasks are currently clear'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {hasZeroStudents ? (
                  <span className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-amber-300/70 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300">
                    <AlertCircle className="h-4 w-4" />
                    Setup {setupChecklist?.completedCount ?? 0}/{setupChecklist?.totalCount ?? 3} done
                  </span>
                ) : allTasksClear ? (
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
              hasZeroStudents && setupChecklist ? (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {setupChecklist.steps.map((step, idx) => (
                    <div
                      key={step.id}
                      className="flex flex-col justify-between gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:px-5"
                    >
                      <div className="flex min-w-0 items-start gap-3">
                        <span
                          className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                            step.completed
                              ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                              : 'border border-amber-400/60 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                          }`}
                        >
                          {step.completed ? <Check className="h-3.5 w-3.5" /> : idx + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 dark:text-white">
                            {step.title}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
                            {step.subtitle}
                          </p>
                        </div>
                      </div>
                      <Link
                        to={step.to}
                        className={`inline-flex min-h-[40px] shrink-0 items-center justify-center rounded-xl px-3.5 py-2 text-xs font-semibold ${
                          step.completed
                            ? 'border border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/5'
                            : 'bg-[#065F46] text-white hover:bg-[#064E3B] dark:bg-emerald-500 dark:text-slate-950'
                        }`}
                      >
                        {step.ctaLabel} →
                      </Link>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="flex items-center gap-3 px-5 py-8 text-sm text-slate-600 dark:text-slate-400">
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400">
                      <CheckCircle2 className="h-5 w-5" />
                  </span>
                  <span>Everything is up to date — no overdue rent, open complaints, new enquiries, or maintenance rooms.</span>
                </div>
              )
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
                        {eq.isMasked
                          ? `${eq.phone || 'Contact locked'} (Unlock in Room Enquiries)`
                          : eq.phone
                            ? formatIndianPhone(eq.phone)
                            : eq.email || 'Contact on file'}{' '}
                        · {eq.propertyName}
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
      {payModalOpen && (!payTarget || billPickerOpen) && (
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
            <div className="flex max-h-[88vh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-[#0E1A24]">
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
                <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Select Pending Bill</h3>
                <button
                  type="button"
                  onClick={() => setPayModalOpen(false)}
                  aria-label="Close payment modal"
                  className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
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
            </div>
          )}
        </AccessibleModal>
      )}
      {payModalOpen && payTarget && !billPickerOpen && (
        <RecordPaymentModal
          target={{
            invoiceId: payTarget.invoiceId,
            invoiceNumber: payTarget.invoiceNumber,
            tenantName: payTarget.tenantName,
            roomNumber: payTarget.roomNumber,
            bedLabel: payTarget.bedLabel,
            periodLabel: payTarget.periodLabel,
            totalAmount: payTarget.amount ?? payTarget.balanceDue,
            paidAmount: payTarget.paidAmount ?? Math.max(0, (payTarget.amount ?? payTarget.balanceDue) - payTarget.balanceDue),
            balanceDue: payTarget.balanceDue,
            tenantPhone: payTarget.tenantPhone ?? undefined,
            whatsappNotificationConsent: payTarget.whatsappNotificationConsent,
            whatsappOptedOut: payTarget.whatsappOptedOut,
          }}
          targets={unpaidList.map((inv) => ({
            invoiceId: inv.invoiceId,
            invoiceNumber: inv.invoiceNumber,
            tenantName: inv.tenantName,
            roomNumber: inv.roomNumber,
            bedLabel: inv.bedLabel,
            periodLabel: inv.periodLabel,
            totalAmount: inv.amount ?? inv.balanceDue,
            paidAmount: inv.paidAmount ?? Math.max(0, (inv.amount ?? inv.balanceDue) - inv.balanceDue),
            balanceDue: inv.balanceDue,
            tenantPhone: inv.tenantPhone ?? undefined,
            whatsappNotificationConsent: inv.whatsappNotificationConsent,
            whatsappOptedOut: inv.whatsappOptedOut,
          }))}
          onSelectTarget={handleSelectInvoiceForPay}
          busy={savingPay}
          onClose={() => {
            setPayModalOpen(false);
            setPayTarget(null);
          }}
          onConfirm={handleConfirmOverviewPayment}
        />
      )}
    </DashboardLayout>
  );
}
