import { Select } from '../../components/ui/Select';
import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  AlertTriangle,
  ArrowRight,
  BedDouble,
  Bell,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  ImagePlus,
  Inbox,
  IndianRupee,
  Info,
  MapPin,
  MessageCircle,
  MessageSquareWarning,
  Search,
  Sparkles,
  Star,
  UserCheck,
  UserPlus,
  Users,
  Wallet,
  Wrench,
  X,
} from 'lucide-react';
import { DeskSignoffModal, type DeskSignoffTarget } from '../../components/billing/DeskSignoffModal';
import { QuickDeskPayBar } from '../../components/billing/QuickDeskPayBar';
import { RecordPaymentModal, type RecordPaymentSubmitPayload, type RecordPaymentTarget } from '../../components/billing/RecordPaymentModal';
import { DueSplitBadges } from '../../components/billing/DueSplitBadges';
import type { WhatsappReceiptInfo } from '../../components/billing/WhatsappReceiptBadge';
import type { ResidentDueBreakdown } from '../../lib/billing';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { FestivalWishBanner } from '../../components/common/FestivalWishBanner';
import { AccessibleModal } from '../../components/ui/AccessibleModal';
import { ErrorRetryCard } from '../../components/ui/ErrorRetryCard';
import { PageSkeleton } from '../../components/ui/PageSkeleton';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { ApiError, apiFetch } from '../../lib/api';
import { formatCompactRupee } from '../../lib/bedMapCopy';
import {
  formatPriorityLabel,
  summarizeAttentionCounts,
} from '../../lib/dashboardHelpers';
import {
  buildWhatsAppReminderUrl,
  formatBedLabel,
  formatDateIN,
  formatDateTimeIST,
  formatINR,
  formatLongMonthYear,
  formatTitleCase,
  isExternalMessagingDisabled,
} from '../../lib/format';
import {
  buildOverviewNotifications,
  computeDockBadges,
  getOverviewUiCopy,
  resolvePgAssistantResponse,
  selectAlertStripPills,
  summarizeListingReadiness,
  type OverviewNotificationItem,
  type OverviewNotificationTab,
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

interface InboxAlertRow {
  id: number;
  type: string;
  title: string;
  body: string;
  status: 'UNREAD' | 'READ';
  linkUrl: string | null;
  createdAt: string;
  readAt: string | null;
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
    rentableRooms?: number;
    managementRoomsCount?: number;
    totalStudents?: number;
    collectedThisMonth: number;
    pendingThisMonth: number;
    currentMonthPending?: number;
    pastArrearsPending?: number;
    openComplaints: number;
    newLeads: number;
    pendingUpiApprovals: number;
    disputedPaymentsCount?: number;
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
  residentDueSplits?: Array<{
    tenantId: number;
    tenantName: string;
    roomNumber?: string;
    bedLabel?: string;
    propertyName?: string;
    tenantPhone?: string | null;
    totalDue?: number;
    currentMonthYm?: string;
    currentMonthLabel?: string;
    currentMonthDue?: number;
    currentMonthStatus?: ResidentDueBreakdown['currentMonthStatus'];
    currentMonthDueDate?: string | null;
    currentMonthInvoiceId?: number | null;
    pastMonthsDue?: number;
    pastMonthsCount?: number;
    pastDuesBreakdown?: ResidentDueBreakdown['pastDuesBreakdown'];
    dueBreakdown?: ResidentDueBreakdown | null;
    openInvoices?: Array<{
      invoiceId: number;
      invoiceNumber: string;
      periodLabel: string;
      periodYear: number;
      periodMonth: number;
      totalAmount: number;
      paidAmount: number;
      balanceDue: number;
      dueDate: string;
      status: string;
      source?: string;
    }>;
  }>;
  overdueTotalCount?: number;
  upcomingMoveOuts?: Array<{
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
    overdueInvoices?: OverdueTenantItem[];
    partialInvoices?: OverdueTenantItem[];
    pendingInvoices?: OverdueTenantItem[];
    unresolvedComplaints?: UnresolvedComplaintItem[];
    newEnquiries?: NewEnquiryItem[];
    maintenanceBeds?: MaintenanceBedItem[];
  };
  properties?: Array<{
    id: number;
    name: string;
    isPublic?: boolean;
    photos?: string[];
    latitude?: number | null;
    longitude?: number | null;
    automationEnabled?: boolean;
  }>;
}

type ResidentDueSplitRow = NonNullable<DashboardResponse['residentDueSplits']>[number];

function resolveResidentDueBreakdown(row: ResidentDueSplitRow): ResidentDueBreakdown | null {
  if (row?.dueBreakdown && typeof row.dueBreakdown.totalDue === 'number') {
    return {
      ...row.dueBreakdown,
      pastDuesBreakdown: Array.isArray(row.dueBreakdown.pastDuesBreakdown)
        ? row.dueBreakdown.pastDuesBreakdown
        : [],
    };
  }
  if (typeof row?.totalDue === 'number' && typeof row.currentMonthLabel === 'string') {
    return {
      currentMonthYm: row.currentMonthYm || '',
      currentMonthLabel: row.currentMonthLabel,
      currentMonthDue: Number(row.currentMonthDue ?? 0),
      currentMonthStatus: row.currentMonthStatus ?? 'NO_INVOICE',
      currentMonthDueDate: row.currentMonthDueDate ?? null,
      currentMonthInvoiceId: row.currentMonthInvoiceId ?? null,
      pastMonthsDue: Number(row.pastMonthsDue ?? 0),
      pastMonthsCount: Number(row.pastMonthsCount ?? 0),
      pastDuesBreakdown: Array.isArray(row.pastDuesBreakdown) ? row.pastDuesBreakdown : [],
      totalDue: Number(row.totalDue ?? 0),
    };
  }
  return null;
}

function resolveResidentOpenInvoices(
  row: ResidentDueSplitRow,
  unpaidList: ReadonlyArray<OverdueTenantItem>
) {
  if (Array.isArray(row?.openInvoices) && row.openInvoices.length > 0) {
    return row.openInvoices;
  }
  return (unpaidList ?? [])
    .filter((u) => u.tenantId === row.tenantId && u.balanceDue > 0)
    .map((u) => ({
      invoiceId: u.invoiceId,
      invoiceNumber: u.invoiceNumber,
      periodLabel: u.periodLabel,
      periodYear: 0,
      periodMonth: 0,
      totalAmount: u.amount ?? u.balanceDue,
      paidAmount: u.paidAmount ?? Math.max(0, (u.amount ?? u.balanceDue) - u.balanceDue),
      balanceDue: u.balanceDue,
      dueDate: u.dueDate,
      status: u.status,
    }));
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

const READ_ALERTS_STORAGE_KEY = 'pgmantra_read_overview_alerts_v1';

function loadAcknowledgedAlertIds(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(READ_ALERTS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

export function OverviewPage() {
  const { user, organization, refreshSession, logout } = useAuth();
  const { language, tHeading } = useLanguage();
  const isTe = language === 'te';
  const copy = getOverviewUiCopy(language);
  const { showToast } = useToast();
  const initialStaggerDoneRef = useRef(false);
  const [staggerCards, setStaggerCards] = useState(true);

  const [data, setData] = useState<DashboardResponse | null>(null);
  const [inboxAlerts, setInboxAlerts] = useState<InboxAlertRow[]>([]);
  const [pendingRegistrationsCount, setPendingRegistrationsCount] = useState(0);
  const [markingInboxId, setMarkingInboxId] = useState<number | null>(null);
  const [acknowledgedAlertIds, setAcknowledgedAlertIds] = useState<Set<string>>(() =>
    loadAcknowledgedAlertIds()
  );
  const [notifSheetOpen, setNotifSheetOpen] = useState(false);
  const [notifSheetTab, setNotifSheetTab] = useState<OverviewNotificationTab>('all');
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [resolvingAlertId, setResolvingAlertId] = useState<string | null>(null);
  const [selectedPropertyId, setSelectedPropertyId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [payModalOpen, setPayModalOpen] = useState(false);
  const [payTarget, setPayTarget] = useState<OverdueTenantItem | null>(null);
  const [billPickerOpen, setBillPickerOpen] = useState(true);
  const [billSearch, setBillSearch] = useState('');
  const [savingPay, setSavingPay] = useState(false);
  const [signoffTarget, setSignoffTarget] = useState<DeskSignoffTarget | null>(null);
  const [pilotModalOpen, setPilotModalOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [activeAssistantPrompt, setActiveAssistantPrompt] = useState<PgAssistantPromptId | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const qs = selectedPropertyId ? `?propertyId=${selectedPropertyId}` : '';
    const regQs = selectedPropertyId
      ? `?status=PENDING&propertyId=${encodeURIComponent(selectedPropertyId)}`
      : '?status=PENDING';
    try {
      const [res, inboxRes, regRes] = await Promise.all([
        apiFetch<DashboardResponse>(`/api/dashboard${qs}`),
        apiFetch<{ notifications?: InboxAlertRow[] }>('/api/account/notifications/inbox').catch(() => ({
          notifications: [],
        })),
        (user?.role === 'OWNER' || user?.role === 'MANAGER')
          ? apiFetch<{ summary?: { pendingCount?: number } }>(`/api/registrations${regQs}`).catch(() => ({
              summary: { pendingCount: 0 },
            }))
          : Promise.resolve({ summary: { pendingCount: 0 } }),
      ]);
      setData(res);
      setInboxAlerts(Array.isArray(inboxRes.notifications) ? inboxRes.notifications : []);
      setPendingRegistrationsCount(
        typeof regRes?.summary?.pendingCount === 'number' ? regRes.summary.pendingCount : 0
      );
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
    void loadDashboard();
  }, [loadDashboard]);

  // Initial-load-only card stagger guard
  useEffect(() => {
    if (!data || initialStaggerDoneRef.current) return;
    initialStaggerDoneRef.current = true;
    const timer = window.setTimeout(() => setStaggerCards(false), 500);
    return () => window.clearTimeout(timer);
  }, [data]);

  // 100% rentable occupancy calm milestone toast (once per browser session)
  useEffect(() => {
    if (!data || !user || typeof window === 'undefined') return;
    const totalRentable = data.kpis.totalBeds ?? 0;
    const vacant = data.kpis.vacantBeds ?? 0;
    if (totalRentable <= 0 || vacant !== 0) return;

    const scopeKey = `pgmantra_full_house_shown_${user.organizationId}_${selectedPropertyId || 'all'}`;
    try {
      if (window.sessionStorage.getItem(scopeKey) === '1') return;
      window.sessionStorage.setItem(scopeKey, '1');
    } catch {
      return;
    }
    showToast(
      isTe
        ? 'హౌస్ ఫుల్ — అన్ని అద్దె బెడ్‌లు భర్తీ అయ్యాయి.'
        : 'Full house — all rentable beds occupied.',
      'success'
    );
  }, [data, user, selectedPropertyId, isTe, showToast]);

  const acknowledgeAlertIds = useCallback((ids: ReadonlyArray<string>) => {
    if (ids.length === 0) return;
    setAcknowledgedAlertIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(READ_ALERTS_STORAGE_KEY, JSON.stringify(Array.from(next).slice(-200)));
        } catch {
          // Ignore storage quota errors cleanly
        }
      }
      return next;
    });
  }, []);

  const handleMarkNotificationRead = async (id: number) => {
    setMarkingInboxId(id);
    try {
      await apiFetch(`/api/account/notifications/inbox/${id}/read`, { method: 'PATCH' });
      setInboxAlerts((prev) =>
        prev.map((row) => (row.id === id ? { ...row, status: 'READ' } : row))
      );
      acknowledgeAlertIds([`inbox-${id}`]);
    } catch {
      showToast('Could not mark notification read.', 'error');
    } finally {
      setMarkingInboxId(null);
    }
  };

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
    const savedTarget = payTarget;
    try {
      const res =
        payload.useFifo && payload.tenantId
          ? await apiFetch<{
              payment?: { id: number; amount: number; method: string };
              confirmUrl?: string;
              whatsappReceipt?: WhatsappReceiptInfo;
            }>(
              `/api/billing/tenants/${payload.tenantId}/payments`,
              {
                method: 'POST',
                body: JSON.stringify({
                  amount: payload.amount,
                  method: payload.method,
                  reference: payload.reference,
                  paidAt: payload.paidAt,
                  screenshotUrl: payload.screenshotUrl,
                  notes: payload.notes,
                  idempotencyKey: payload.idempotencyKey,
                  sendWhatsappReceipt: payload.sendWhatsappReceipt,
                }),
              }
            )
          : await apiFetch<{
              payment?: { id: number; amount: number; method: string };
              confirmUrl?: string;
              whatsappReceipt?: WhatsappReceiptInfo;
            }>('/api/billing/payments', {
              method: 'POST',
              body: JSON.stringify({
                invoiceId: payload.invoiceId,
                amount: payload.amount,
                method: payload.method,
                reference: payload.reference,
                paidAt: payload.paidAt,
                screenshotUrl: payload.screenshotUrl,
                notes: payload.notes,
                idempotencyKey: payload.idempotencyKey,
                sendWhatsappReceipt: payload.sendWhatsappReceipt,
              }),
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
      if (savedTarget && res.payment?.id) {
        setSignoffTarget({
          paymentId: res.payment.id,
          tenantName: savedTarget.tenantName,
          amount: res.payment.amount,
          method: res.payment.method,
          periodLabel: savedTarget.periodLabel,
          invoiceNumber: savedTarget.invoiceNumber,
          confirmUrl: res.confirmUrl,
        });
      }
      await loadDashboard();
    } catch (err: any) {
      showToast(err.message || 'Failed to record payment', 'error');
    } finally {
      setSavingPay(false);
    }
  };

  const overdueInvoices = data?.needsAttention?.overdueInvoices ?? [];
  const partialInvoices = data?.needsAttention?.partialInvoices ?? [];
  const pendingInvoices = data?.needsAttention?.pendingInvoices ?? [];
  const actionableRentInvoices = (() => {
    const seen = new Set<number>();
    const combined: OverdueTenantItem[] = [];
    for (const inv of [
      ...overdueInvoices,
      ...partialInvoices,
      ...pendingInvoices,
      ...(data?.unpaidInvoices ?? []),
    ]) {
      if (inv.balanceDue <= 0 || seen.has(inv.invoiceId)) continue;
      seen.add(inv.invoiceId);
      combined.push(inv);
    }
    return combined;
  })();
  const unresolvedComplaints = data?.needsAttention?.unresolvedComplaints ?? [];
  const newEnquiries = data?.needsAttention?.newEnquiries ?? [];
  const maintenanceBeds = data?.needsAttention?.maintenanceBeds ?? [];

  const totalAttentionItems = summarizeAttentionCounts({
    overdueRent: actionableRentInvoices.length,
    partialRent: 0,
    unresolvedComplaints: unresolvedComplaints.length,
    newEnquiries: newEnquiries.length,
    maintenanceBeds: maintenanceBeds.length,
  });

  const allTasksClear =
    totalAttentionItems === 0 &&
    (data?.upcomingMoveOuts?.length ?? 0) === 0 &&
    (data?.kpis?.pendingUpiApprovals ?? 0) === 0;

  const overviewPeriod = formatOverviewPeriod(
    data?.financialSummary?.periodLabel || data?.periodLabel
  );

  const monthlyIncome = data?.financialSummary?.monthlyIncome ?? data?.kpis?.collectedThisMonth ?? 0;
  const monthlyExpenses = data?.financialSummary?.monthlyExpenses ?? 0;
  const netProfit = data?.financialSummary?.netProfit ?? monthlyIncome - monthlyExpenses;
  const safeRevenueSeries = Array.isArray(data?.revenueSeries) ? data.revenueSeries : [];
  const safeProperties = Array.isArray(data?.properties) ? data.properties : [];
  const safeUpcomingMoveOuts = Array.isArray(data?.upcomingMoveOuts) ? data.upcomingMoveOuts : [];
  const safeResidentDueSplits = Array.isArray(data?.residentDueSplits) ? data.residentDueSplits : [];
  const sixMonthCollected = safeRevenueSeries.reduce((total, month) => total + (month?.collected ?? 0), 0);
  const isOwnerPilotTester = user?.role === 'OWNER' && isPilotOrganization(organization);
  const studentsCount = data ? (data.kpis?.totalStudents ?? data.kpis?.occupiedBeds ?? 0) : 0;
  const hasZeroStudents = Boolean(data && studentsCount === 0);
  const primaryProperty =
    safeProperties.find((p) => String(p.id) === selectedPropertyId) ?? safeProperties[0];
  const listingReadiness = summarizeListingReadiness(primaryProperty);

  const unreadInboxAlerts = inboxAlerts.filter((row) => row.status === 'UNREAD');
  const visibleInboxRows = unreadInboxAlerts.length > 0 ? unreadInboxAlerts.slice(0, 3) : inboxAlerts.slice(0, 2);
  const totalNotificationCount =
    unreadInboxAlerts.length +
    totalAttentionItems +
    (data?.kpis?.pendingUpiApprovals ?? 0) +
    safeUpcomingMoveOuts.length +
    pendingRegistrationsCount;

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

  const logbookRoute = primaryProperty
    ? `/dashboard/tenants?new=1&propertyId=${primaryProperty.id}`
    : '/dashboard/tenants?new=1';
  const editMediaRoute = primaryProperty
    ? `/dashboard/properties?edit=${primaryProperty.id}`
    : '/dashboard/properties?editPublic=1';

  const notificationItems: OverviewNotificationItem[] = data
    ? buildOverviewNotifications({
        copy,
        hasZeroStudents,
        occupiedBeds: data.kpis.occupiedBeds,
        totalBeds: data.kpis.totalBeds,
        logbookRoute,
        editMediaRoute,
        pendingUpiApprovals: data.kpis.pendingUpiApprovals ?? 0,
        unpaidInvoices: actionableRentInvoices,
        unresolvedComplaints,
        newEnquiries,
        maintenanceBeds,
        upcomingMoveOuts: safeUpcomingMoveOuts,
        inboxAlerts,
        acknowledgedIds: acknowledgedAlertIds,
      })
    : [];

  const unreadNotificationCount = notificationItems.filter((item) => item.unread).length;
  const alertStripPills = selectAlertStripPills(notificationItems, 2);
  const dockBadges = data
    ? computeDockBadges({
        upcomingMoveOutsCount: safeUpcomingMoveOuts.length,
        unpaidInvoicesCount: actionableRentInvoices.length,
        pendingUpiApprovals: data.kpis.pendingUpiApprovals ?? 0,
        openComplaints: data.kpis.openComplaints ?? 0,
        newLeads: data.kpis.newLeads ?? 0,
        unreadInboxCount: unreadInboxAlerts.length,
      })
    : { students: 0, rent: 0, more: 0 };

  const openNotifSheet = (tab: OverviewNotificationTab = 'all') => {
    setNotifSheetTab(tab);
    setNotifSheetOpen(true);
  };

  const handleMarkAllNotificationsRead = async () => {
    if (markingAllRead) return;
    setMarkingAllRead(true);
    try {
      if (unreadInboxAlerts.length > 0) {
        await apiFetch('/api/account/notifications/inbox/read-all', { method: 'PATCH' }).catch(() => null);
        setInboxAlerts((prev) => prev.map((row) => ({ ...row, status: 'READ' })));
      }
      acknowledgeAlertIds(notificationItems.map((item) => item.id));
    } finally {
      setMarkingAllRead(false);
    }
  };

  const handleResolveNotificationItem = async (item: OverviewNotificationItem) => {
    if (item.resolveKind === 'record_pay' && item.invoiceId) {
      const inv = unpaidList.find((u) => u.invoiceId === item.invoiceId);
      acknowledgeAlertIds([item.id]);
      setNotifSheetOpen(false);
      openRecordPay(inv);
      return;
    }
    if (item.resolveKind === 'complaint_resolve' && item.complaintId) {
      setResolvingAlertId(item.id);
      try {
        await apiFetch(`/api/complaints/${item.complaintId}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'RESOLVED' }),
        });
        acknowledgeAlertIds([item.id]);
        showToast('Complaint marked resolved.', 'success');
        await loadDashboard();
      } catch {
        showToast('Could not resolve complaint.', 'error');
      } finally {
        setResolvingAlertId(null);
      }
      return;
    }
    if (item.resolveKind === 'lead_contacted' && item.enquiryId) {
      setResolvingAlertId(item.id);
      try {
        await apiFetch(`/api/enquiries/${item.enquiryId}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'CONTACTED', notes: '' }),
        });
        acknowledgeAlertIds([item.id]);
        showToast('Lead marked contacted.', 'success');
        await loadDashboard();
      } catch {
        showToast('Could not update lead.', 'error');
      } finally {
        setResolvingAlertId(null);
      }
      return;
    }
    if (item.resolveKind === 'inbox_read' && item.inboxId) {
      await handleMarkNotificationRead(item.inboxId);
      return;
    }
    acknowledgeAlertIds([item.id]);
  };

  const hostelFilterControl = (
    <Select
      aria-label="Filter dashboard by hostel"
      value={selectedPropertyId}
      onChange={(e) => setSelectedPropertyId(e.target.value)}
      className="min-h-[40px] w-auto max-w-[220px] rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 focus:border-emerald-500 focus:outline-none sm:min-h-[38px] dark:border-slate-700/80 dark:bg-[#0B1220] dark:text-slate-100"
    >
      <option value="">All Hostels</option>
      {safeProperties.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </Select>
  );

  return (
    <DashboardLayout
      title={tHeading('heading.pageOverview')}
      mobileTitle={copy.mobileTitle}
      breadcrumb={overviewPeriod}
      hideBreadcrumbOnMobile
      notificationUnreadCount={unreadNotificationCount}
      notificationBellAriaLabel={copy.bellAriaLabel(unreadNotificationCount)}
      onNotificationBellClick={() => openNotifSheet('all')}
      studentsBadgeCount={dockBadges.students}
      rentBadgeCount={dockBadges.rent}
      moreBadgeCount={dockBadges.more}
    >
      {loading ? (
        <PageSkeleton variant="dashboard" label="Loading owner dashboard" />
      ) : loadError || !data ? (
        <div className="mx-auto max-w-lg">
          <ErrorRetryCard
            title="Unable to Load Owner Dashboard"
            message={loadError || 'Your session could not be verified. Please sign in again.'}
            onRetry={() => void loadDashboard()}
            secondaryAction={
              <button
                type="button"
                onClick={logout}
                className="pg-btn-secondary min-h-[42px] px-4 py-2 text-sm"
              >
                Sign In Again
              </button>
            }
          />
        </div>
      ) : (
        <div className="space-y-3.5 sm:space-y-4">
          {/* 1. Hostel Selector + Inline Seasonal Pill + Hero KPI Strip (2x2 on mobile, 4-up on desktop) */}
          <section aria-label="Hostel Status Summary">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <FestivalWishBanner
                  variant="owner"
                  hostelName={
                    selectedPropertyId
                      ? safeProperties.find((p) => String(p.id) === selectedPropertyId)?.name
                      : safeProperties.length === 1
                        ? safeProperties[0]?.name
                        : undefined
                  }
                />
              </div>
              <div className="ml-auto shrink-0">{hostelFilterControl}</div>
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
              <Link
                to="/dashboard/tenants"
                title={
                  (data.kpis?.managementRoomsCount ?? 0) > 0
                    ? isTe
                      ? 'మేనేజ్‌మెంట్ గదులు బిల్లింగ్ మరియు ఆక్యుపెన్సీలో లెక్కించబడవు.'
                      : 'Management rooms are excluded from billing & occupancy.'
                    : undefined
                }
                style={staggerCards ? { animationDelay: '0ms' } : undefined}
                className={`pg-card-static ${staggerCards ? 'pg-stagger-item ' : ''}flex min-h-[84px] min-w-0 flex-col items-center justify-center px-3 py-3 text-center transition-colors hover:border-emerald-500/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500`}
              >
                <Users className="h-4.5 w-4.5 text-[#065F46] dark:text-emerald-400" aria-hidden="true" />
                <span className="mt-1.5 font-mono text-base font-bold tabular-nums text-slate-950 sm:text-lg dark:text-white">
                  {data.kpis.occupiedBeds}/{data.kpis.totalBeds}
                </span>
                <span className="mt-0.5 text-xs font-semibold leading-snug text-slate-600 dark:text-slate-300">
                  {copy.students}
                </span>
              </Link>

              <Link
                to="/dashboard/properties?tab=rooms"
                title={
                  (data.kpis?.managementRoomsCount ?? 0) > 0 || data.kpis.vacantBeds === 0
                    ? isTe
                      ? 'మేనేజ్‌మెంట్ గదులు బిల్లింగ్ మరియు ఆక్యుపెన్సీలో లెక్కించబడవు.'
                      : 'Management rooms are excluded from billing & occupancy.'
                    : undefined
                }
                style={staggerCards ? { animationDelay: '45ms' } : undefined}
                className={`${staggerCards ? 'pg-stagger-item ' : ''}flex min-h-[84px] min-w-0 flex-col items-center justify-center rounded-2xl border border-emerald-500/35 bg-emerald-50/75 px-3 py-3 text-center transition-colors hover:border-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-emerald-500/35 dark:bg-emerald-950/35`}
              >
                <BedDouble className="h-4.5 w-4.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                <span className="mt-1.5 font-mono text-base font-bold tabular-nums text-emerald-900 sm:text-lg dark:text-emerald-300">
                  {data.kpis.vacantBeds}
                </span>
                <span className="mt-0.5 text-xs font-semibold leading-snug text-emerald-800 dark:text-emerald-200">
                  {copy.free}
                </span>
                {(data.kpis?.managementRoomsCount ?? 0) > 0 ? (
                  <span
                    className="mt-0.5 inline-flex items-center gap-1 truncate text-[10px] font-medium text-emerald-700/85 dark:text-emerald-300/85"
                    title={
                      isTe
                        ? 'మేనేజ్‌మెంట్ గదులు బిల్లింగ్ మరియు ఆక్యుపెన్సీలో లెక్కించబడవు.'
                        : 'Management rooms are excluded from billing & occupancy.'
                    }
                  >
                    <Info className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                    <span>{data.kpis?.rentableRooms ?? 0} Rentable · {data.kpis?.managementRoomsCount} Mgmt</span>
                  </span>
                ) : data.kpis.vacantBeds === 0 && data.kpis.totalBeds > 0 ? (
                  <span className="mt-0.5 truncate text-[10px] font-semibold text-emerald-800/90 dark:text-emerald-300/90">
                    {isTe ? '100% భర్తీ' : '100% full'}
                  </span>
                ) : null}
              </Link>

              <Link
                to="/dashboard/billing"
                style={staggerCards ? { animationDelay: '90ms' } : undefined}
                className={`${staggerCards ? 'pg-stagger-item ' : ''}flex min-h-[84px] min-w-0 flex-col items-center justify-center rounded-2xl border px-3 py-3 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                  data.kpis.pendingThisMonth > 0
                    ? 'border-rose-400/50 bg-rose-50/75 dark:border-rose-500/35 dark:bg-rose-950/30'
                    : 'pg-card-static'
                }`}
              >
                <IndianRupee
                  className={`h-4.5 w-4.5 ${
                    data.kpis.pendingThisMonth > 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                  aria-hidden="true"
                />
                <span
                  className={`mt-1.5 font-mono text-base font-bold tabular-nums sm:text-lg ${
                    data.kpis.pendingThisMonth > 0
                      ? 'text-rose-700 dark:text-rose-300'
                      : 'text-slate-950 dark:text-white'
                  }`}
                >
                  {formatCompactRupee(data.kpis.pendingThisMonth)}
                </span>
                <span className="mt-0.5 text-xs font-semibold leading-snug text-slate-600 dark:text-slate-300">
                  {copy.due}
                </span>
                {(data.kpis.pastArrearsPending ?? 0) > 0 && (
                  <span className="mt-0.5 truncate text-[10px] font-medium tabular-nums text-orange-700 dark:text-orange-300">
                    Cur {formatCompactRupee(data.kpis.currentMonthPending ?? 0)} · Past {formatCompactRupee(data.kpis.pastArrearsPending ?? 0)}
                  </span>
                )}
              </Link>

              <Link
                to="/dashboard/complaints?status=OPEN"
                style={staggerCards ? { animationDelay: '135ms' } : undefined}
                className={`${staggerCards ? 'pg-stagger-item ' : ''}flex min-h-[84px] min-w-0 flex-col items-center justify-center rounded-2xl border px-3 py-3 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                  data.kpis.openComplaints > 0
                    ? 'border-amber-400/60 bg-amber-50/75 dark:border-amber-500/40 dark:bg-amber-950/30'
                    : 'pg-card-static'
                }`}
              >
                <AlertTriangle
                  className={`h-4.5 w-4.5 ${
                    data.kpis.openComplaints > 0
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                  aria-hidden="true"
                />
                <span className="mt-1.5 font-mono text-base font-bold tabular-nums text-slate-950 sm:text-lg dark:text-white">
                  {data.kpis.openComplaints}
                </span>
                <span className="mt-0.5 text-xs font-semibold leading-snug text-slate-600 dark:text-slate-300">
                  {copy.issues}
                </span>
              </Link>
            </div>
          </section>

          {/* 1-Line Alert Strip (max 1-2 active pills directly under KPI tiles; hidden when empty) */}
          {alertStripPills.length > 0 && (
            <div
              aria-label="Active alerts strip"
              data-testid="overview-alert-strip"
              className="flex items-center gap-1.5 overflow-x-auto no-scrollbar"
            >
              {alertStripPills.map((pill) => {
                const pillToneClass =
                  pill.tone === 'rose'
                    ? 'border-rose-400/55 bg-rose-500/12 text-rose-800 dark:border-rose-500/40 dark:text-rose-200'
                    : pill.tone === 'emerald'
                      ? 'border-emerald-500/50 bg-emerald-500/12 text-emerald-900 dark:border-emerald-400/40 dark:text-emerald-200'
                      : pill.tone === 'cyan'
                        ? 'border-emerald-400/50 bg-emerald-500/12 text-cyan-900 dark:border-emerald-400/40 dark:text-emerald-400'
                        : 'border-amber-400/60 bg-amber-500/14 text-amber-950 dark:border-amber-500/45 dark:text-amber-200';
                const PillIcon =
                  pill.category === 'rent'
                    ? IndianRupee
                    : pill.category === 'leads'
                      ? Inbox
                      : pill.kind === 'complaint'
                        ? MessageSquareWarning
                        : Bell;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => openNotifSheet(pill.category)}
                    className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1 text-xs font-semibold transition-colors hover:opacity-90 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 sm:min-h-[36px] sm:px-3 ${pillToneClass}`}
                  >
                    <PillIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="whitespace-nowrap">{pill.pillLabel}</span>
                    <ArrowRight className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          )}

          {/* 2. Main Action Row: 2 Big Context-Aware Buttons (min-h-[52px]) */}
          <section aria-label="Daily Actions" className="grid grid-cols-2 gap-2.5">
            <Link
              to="/dashboard/tenants?new=1"
              className={`min-h-[52px] rounded-2xl px-3.5 text-sm ${
                hasZeroStudents ? 'pg-btn-primary' : 'pg-btn-secondary'
              }`}
            >
              <UserPlus className="h-4.5 w-4.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{copy.addStudentBtn}</span>
            </Link>

            <button
              type="button"
              onClick={() => openRecordPay()}
              className={`min-h-[52px] rounded-2xl px-3.5 text-sm ${
                !hasZeroStudents ? 'pg-btn-primary' : 'pg-btn-secondary'
              }`}
            >
              <Wallet className="h-4.5 w-4.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{copy.recordRentBtn}</span>
            </button>
          </section>

          {/* 3. Single-Line Status Pill + Collapsed ★ Pilot Free Chip */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {hasZeroStudents ? (
              <Link
                to={logbookRoute}
                className="inline-flex min-h-[38px] items-center gap-2 rounded-full border border-amber-400/60 bg-amber-50/90 px-3 py-1 text-xs font-semibold text-amber-950 hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200"
              >
                <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
                <span>{copy.setupPill(data.kpis.occupiedBeds, data.kpis.totalBeds)}</span>
              </Link>
            ) : allTasksClear ? (
              <span className="inline-flex min-h-[38px] items-center gap-2 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
                <span>{copy.allClearPill}</span>
              </span>
            ) : (
              <a
                href="#home-notifications"
                className="inline-flex min-h-[38px] items-center gap-2 rounded-full border border-rose-400/50 bg-rose-500/10 px-3 py-1 text-xs font-semibold text-rose-800 dark:text-rose-200"
              >
                <span className="h-2 w-2 shrink-0 rounded-full bg-rose-500" aria-hidden="true" />
                <span>{copy.pendingPill(totalAttentionItems)}</span>
              </a>
            )}

            {isOwnerPilotTester && (
              <button
                type="button"
                onClick={() => setPilotModalOpen(true)}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-[#065F46] hover:bg-emerald-500/18 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-emerald-400/35 dark:text-emerald-400"
              >
                <Star className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                <span>{copy.pilotFreeChip.replace(/^★\s*/, '')}</span>
                <span className="sr-only">
                  You&apos;re an Early Pilot Tester. Enjoy free access during the pilot testing period. Your feedback helps us build a better product.
                </span>
              </button>
            )}
          </div>

          {/* 4. Home Screen Notifications Feed (Icon-First & Button-First) */}
          <section
            id="home-notifications"
            aria-label="Notifications"
            className="pg-card-static overflow-hidden"
          >
            <div className="flex items-center justify-between gap-2 border-b border-slate-200/80 px-3.5 py-2.5 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-300">
                  <Bell className="h-4 w-4" aria-hidden="true" />
                </span>
                <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                  {copy.notificationsTitle}
                </h2>
                {totalNotificationCount > 0 && (
                  <span className="rounded-full bg-amber-500/20 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-800 dark:text-amber-300">
                    {totalNotificationCount}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => openNotifSheet('all')}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-xl px-2.5 py-1 text-xs font-semibold text-[#065F46] hover:bg-emerald-500/10 sm:min-h-[34px] dark:text-emerald-400"
              >
                <span>{copy.manageAlertsBtn}</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {/* Disputed Payments Mismatch Alert */}
              {(data.kpis?.disputedPaymentsCount ?? 0) > 0 && (
                <div className="flex items-center justify-between gap-2.5 bg-rose-50/70 px-3.5 py-2.5 dark:bg-rose-950/25">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-300">
                      <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-rose-900 dark:text-rose-100">
                        {data.kpis.disputedPaymentsCount} disputed payment
                        {(data.kpis.disputedPaymentsCount ?? 0) > 1 ? 's' : ''} to review
                      </p>
                      <p className="truncate text-[11px] text-rose-700 dark:text-rose-300">
                        Student flagged a mismatch
                      </p>
                    </div>
                  </div>
                  <Link
                    to="/dashboard/billing"
                    className="inline-flex min-h-[40px] shrink-0 items-center rounded-xl bg-rose-600 px-3 text-xs font-semibold text-white hover:bg-rose-500 sm:min-h-[36px]"
                  >
                    Review
                  </Link>
                </div>
              )}

              {/* Pending Self-Registration Approvals */}
              {pendingRegistrationsCount > 0 && (
                <Link
                  to={
                    selectedPropertyId
                      ? `/dashboard/tenants?tab=pending&propertyId=${selectedPropertyId}`
                      : '/dashboard/tenants?tab=pending'
                  }
                  className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 transition-colors hover:bg-emerald-500/15"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-700 dark:text-emerald-300">
                      <UserCheck className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[var(--pg-text-primary)]">
                        {pendingRegistrationsCount}{' '}
                        {pendingRegistrationsCount === 1
                          ? 'self-registration waiting approval'
                          : 'self-registrations waiting approval'}
                      </p>
                      <p className="truncate text-[11px] text-[var(--pg-text-secondary)]">
                        Verify room, set rent &amp; past dues, and activate Student Portal
                      </p>
                    </div>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1.5 text-[11px] font-bold text-slate-950">
                    Review
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </span>
                </Link>
              )}

              {/* UPI Proofs Waiting Review */}
              {data.kpis.pendingUpiApprovals > 0 && (
                <div className="flex items-center justify-between gap-2.5 px-3.5 py-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-300">
                      <IndianRupee className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-slate-900 dark:text-white">
                        {data.kpis.pendingUpiApprovals} UPI receipts to verify
                      </p>
                      <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                        Student payment proofs waiting
                      </p>
                    </div>
                  </div>
                  <Link
                    to="/dashboard/billing"
                    className="pg-btn-primary min-h-[44px] shrink-0 px-3 text-xs sm:min-h-[36px]"
                  >
                    Verify
                  </Link>
                </div>
              )}

              {/* Resident Dual-Badge Split (when provided) or Individual Bills */}
              {safeResidentDueSplits.length > 0
                ? safeResidentDueSplits.slice(0, 5).map((resItem) => {
                    const openInvoices = resolveResidentOpenInvoices(resItem, unpaidList);
                    const firstInv = openInvoices[0];
                    const dueBreakdown = resolveResidentDueBreakdown(resItem);
                    const matchingUnpaid = firstInv
                      ? unpaidList.find((u) => u.invoiceId === firstInv.invoiceId)
                      : unpaidList.find((u) => u.tenantId === resItem.tenantId);
                    const displayTotalDue =
                      dueBreakdown?.totalDue ?? resItem.totalDue ?? matchingUnpaid?.balanceDue ?? 0;
                    return (
                      <div key={`alert-res-${resItem.tenantId}`} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-xs font-bold text-slate-900 dark:text-white">
                              {formatTitleCase(resItem.tenantName)}
                            </span>
                            <span className="shrink-0 font-mono text-xs font-bold text-rose-700 dark:text-rose-300">
                              {formatINR(displayTotalDue)}
                            </span>
                          </div>
                          <DueSplitBadges
                            dueBreakdown={dueBreakdown}
                            fallbackTotalDue={displayTotalDue}
                            compact
                            onRecordPayment={(invId) => {
                              const byId = invId
                                ? unpaidList.find((u) => u.invoiceId === invId) ??
                                  openInvoices.find((oi) => oi.invoiceId === invId)
                                : undefined;
                              const picked =
                                (byId && 'amount' in byId ? byId : undefined) ??
                                matchingUnpaid ??
                                (firstInv
                                  ? {
                                      invoiceId: firstInv.invoiceId,
                                      tenantId: resItem.tenantId,
                                      invoiceNumber: firstInv.invoiceNumber,
                                      tenantName: resItem.tenantName,
                                      roomNumber: resItem.roomNumber,
                                      bedLabel: resItem.bedLabel,
                                      propertyName: resItem.propertyName || '',
                                      periodLabel: firstInv.periodLabel,
                                      amount: firstInv.totalAmount,
                                      paidAmount: firstInv.paidAmount,
                                      balanceDue: firstInv.balanceDue,
                                      dueDate: firstInv.dueDate,
                                      status: firstInv.status,
                                      tenantPhone: resItem.tenantPhone ?? null,
                                    }
                                  : undefined);
                              if (picked) openRecordPay(picked);
                            }}
                          />
                        </div>
                        {(firstInv || matchingUnpaid) && (
                          <button
                            type="button"
                            onClick={() => {
                              const picked = matchingUnpaid ?? (firstInv
                                ? {
                                    invoiceId: firstInv.invoiceId,
                                    tenantId: resItem.tenantId,
                                    invoiceNumber: firstInv.invoiceNumber,
                                    tenantName: resItem.tenantName,
                                    roomNumber: resItem.roomNumber,
                                    bedLabel: resItem.bedLabel,
                                    propertyName: resItem.propertyName || '',
                                    periodLabel: firstInv.periodLabel,
                                    amount: firstInv.totalAmount,
                                    paidAmount: firstInv.paidAmount,
                                    balanceDue: firstInv.balanceDue,
                                    dueDate: firstInv.dueDate,
                                    status: firstInv.status,
                                    tenantPhone: resItem.tenantPhone ?? null,
                                  }
                                : undefined);
                              if (picked) openRecordPay(picked);
                            }}
                            className="pg-btn-primary min-h-[40px] shrink-0 px-3 text-xs sm:min-h-[36px] sm:px-2.5"
                          >
                            {copy.quickPayBtn}
                          </button>
                        )}
                      </div>
                    );
                  })
                : actionableRentInvoices.slice(0, 5).map((item) => (
                    <div key={`alert-bill-${item.invoiceId}`} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-300">
                          <IndianRupee className="h-4 w-4" aria-hidden="true" />
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-bold text-slate-900 dark:text-white">
                            {formatTitleCase(item.tenantName)} · {formatINR(item.balanceDue)}
                          </p>
                          <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                            {item.roomNumber ? `Room ${item.roomNumber} · ` : ''}
                            {item.periodLabel}
                            {typeof item.paidAmount === 'number' && item.paidAmount > 0
                              ? ` · Part paid (${formatINR(item.paidAmount)} received)`
                              : ''}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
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
                            aria-label={`WhatsApp remind ${item.tenantName}`}
                            className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 text-emerald-700 active:scale-95 hover:bg-emerald-50 sm:h-9 sm:w-9 dark:border-slate-700 dark:text-emerald-300 dark:hover:bg-white/10"
                          >
                            <MessageCircle className="h-4 w-4" aria-hidden="true" />
                          </a>
                        )}
                        <QuickDeskPayBar
                          compact
                          target={{
                            invoiceId: item.invoiceId,
                            tenantId: item.tenantId,
                            tenantName: item.tenantName,
                            invoiceNumber: item.invoiceNumber,
                            periodLabel: item.periodLabel,
                            balanceDue: item.balanceDue,
                          }}
                          onMoreClick={() => openRecordPay(item)}
                          onSaved={async (so) => {
                            setSignoffTarget(so);
                            await loadDashboard();
                          }}
                        />
                      </div>
                    </div>
                  ))}
              {actionableRentInvoices.length > 5 && (
                <button
                  type="button"
                  onClick={() => openNotifSheet('rent')}
                  className="flex min-h-[44px] w-full items-center justify-between px-3.5 py-2 text-xs font-semibold text-[#065F46] hover:bg-emerald-500/8 dark:text-emerald-400 dark:hover:bg-white/5"
                >
                  <span>View all {actionableRentInvoices.length} pending rent bills</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}

              {/* Unresolved Complaints */}
              {unresolvedComplaints.slice(0, 2).map((c) => (
                <div key={`alert-comp-${c.id}`} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-300">
                      <MessageSquareWarning className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-slate-900 dark:text-white">{c.title}</p>
                      <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                        {formatTitleCase(c.tenantName)} · {formatPriorityLabel(c.priority)}
                      </p>
                    </div>
                  </div>
                  <Link
                    to={`/dashboard/complaints?status=${c.status}&id=${c.id}`}
                    className="pg-btn-secondary min-h-[36px] shrink-0 gap-1 px-2.5 text-xs"
                  >
                    <span>Fix</span>
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </Link>
                </div>
              ))}

              {/* New Enquiries */}
              {newEnquiries.slice(0, 2).map((eq) => (
                <div key={`alert-enq-${eq.id}`} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/12 text-[#065F46] dark:bg-emerald-500/20 dark:text-emerald-400">
                      <Inbox className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-slate-900 dark:text-white">
                        {formatTitleCase(eq.name)}
                      </p>
                      <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                        {eq.propertyName}
                        {eq.sharingPreference ? ` · ${eq.sharingPreference}` : ''}
                      </p>
                    </div>
                  </div>
                  <Link
                    to="/dashboard/leads"
                    className="pg-btn-secondary min-h-[36px] shrink-0 gap-1 px-2.5 text-xs"
                  >
                    <span>Lead</span>
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </Link>
                </div>
              ))}

              {/* Maintenance Beds */}
              {maintenanceBeds.slice(0, 1).map((b) => (
                <div key={`alert-maint-${b.bedId}`} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-300">
                      <Wrench className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-slate-900 dark:text-white">
                        Room {b.roomNumber} · {b.bedLabel}
                      </p>
                      <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">Under maintenance</p>
                    </div>
                  </div>
                  <Link
                    to="/dashboard/properties?tab=rooms"
                    className="pg-btn-secondary min-h-[36px] shrink-0 gap-1 px-2.5 text-xs"
                  >
                    <span>Room</span>
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </Link>
                </div>
              ))}

              {/* Move-outs */}
              {safeUpcomingMoveOuts.slice(0, 1).map((m) => (
                <div key={`alert-exit-${m.id}`} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-500/15 text-slate-700 dark:text-slate-300">
                      <Users className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-slate-900 dark:text-white">{m.name}</p>
                      <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                        Leaving {formatDateIN(m.leaveDate)}
                      </p>
                    </div>
                  </div>
                  <Link
                    to={`/dashboard/tenants/${m.id}`}
                    className="pg-btn-secondary min-h-[36px] shrink-0 gap-1 px-2.5 text-xs"
                  >
                    <span>Settle</span>
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </Link>
                </div>
              ))}

              {/* Account / System In-App Notifications */}
              {visibleInboxRows.map((row) => (
                <div key={`inbox-${row.id}`} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                        row.status === 'UNREAD'
                          ? 'bg-emerald-500/12 text-[#065F46] dark:bg-emerald-500/15 dark:text-emerald-400'
                          : 'bg-slate-100 text-slate-500 dark:bg-white/10 dark:text-slate-400'
                      }`}
                    >
                      <Bell className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-slate-900 dark:text-white">{row.title}</p>
                      <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                        {formatDateTimeIST(row.createdAt)}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {row.linkUrl && (
                      <Link
                        to={row.linkUrl}
                        className="pg-btn-secondary min-h-[34px] px-2.5 text-xs"
                      >
                        Open
                      </Link>
                    )}
                    {row.status === 'UNREAD' && (
                      <button
                        type="button"
                        disabled={markingInboxId === row.id}
                        onClick={() => void handleMarkNotificationRead(row.id)}
                        aria-label={`Mark notification ${row.title} read`}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-500/35 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 disabled:opacity-50 dark:text-emerald-300"
                      >
                        <Check className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              ))}

              {/* Empty / First-Run Onboarding Shortcuts */}
              {totalNotificationCount === 0 && visibleInboxRows.length === 0 && (
                hasZeroStudents ? (
                  <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/14 text-cyan-700 dark:text-emerald-400">
                        <Camera className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <span className="truncate text-xs font-semibold text-slate-900 dark:text-white">
                        Add hostel photos &amp; GPS
                      </span>
                    </div>
                    <Link
                      to={editMediaRoute}
                      className="pg-btn-secondary min-h-[36px] shrink-0 gap-1 px-2.5 text-xs"
                    >
                      <span>Upload</span>
                      <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </Link>
                  </div>
                ) : (
                  <div className="flex items-center gap-2.5 px-3.5 py-3 text-xs font-medium text-slate-600 dark:text-slate-300">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" aria-hidden="true" />
                    <span>{copy.noNewAlerts}</span>
                  </div>
                )
              )}
            </div>
          </section>

          {/* 5. Compact Money Tiles (In · Out · Net) */}
          <section
            aria-label="Financial Analysis"
            className="pg-card-static p-3.5"
          >
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                {overviewPeriod}
              </span>
              <div className="flex items-center gap-2 text-xs font-semibold">
                <Link to="/dashboard/expenses" className="inline-flex items-center gap-1 text-[#065F46] hover:underline dark:text-emerald-400">
                  <span>{copy.expensesLink}</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </Link>
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                <Link to="/dashboard/expenses#monthly-pnl" className="inline-flex items-center gap-1 text-[#065F46] hover:underline dark:text-emerald-400">
                  <span>{copy.reportsLink}</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </Link>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/80 px-2.5 py-2 text-center dark:border-slate-800 dark:bg-[#050A14]">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{copy.inLabel}</p>
                <p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-emerald-700 sm:text-base dark:text-emerald-400">
                  {formatCompactRupee(monthlyIncome)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/80 px-2.5 py-2 text-center dark:border-slate-800 dark:bg-[#050A14]">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{copy.outLabel}</p>
                <p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-slate-900 sm:text-base dark:text-white">
                  {formatCompactRupee(monthlyExpenses)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/80 px-2.5 py-2 text-center dark:border-slate-800 dark:bg-[#050A14]">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{copy.netLabel}</p>
                <p
                  className={`mt-0.5 font-mono text-sm font-bold tabular-nums sm:text-base ${
                    netProfit >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {formatCompactRupee(netProfit)}
                </p>
              </div>
            </div>

            {sixMonthCollected > 0 && (
              <div className="mt-4 hidden h-56 w-full min-w-0 sm:block">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={safeRevenueSeries} margin={{ top: 8, right: 12, left: 4, bottom: 8 }}>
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
                      contentStyle={{ borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                    />
                    <Legend verticalAlign="bottom" height={28} wrapperStyle={{ fontSize: '12px' }} />
                    <Bar dataKey="collected" name="Collected" fill="#059669" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                    <Bar dataKey="expense" name="Expenses" fill="#64748B" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </section>

          {/* 6. 1-Row Listing Strip (Listing ON/OFF · Photos · Leads · Directory) */}
          <div className="pg-card-static flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <MapPin
                className={`h-4 w-4 shrink-0 ${
                  listingReadiness.isPublic ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500'
                }`}
                aria-hidden="true"
              />
              <span
                className={
                  listingReadiness.isPublic
                    ? 'text-emerald-800 dark:text-emerald-300'
                    : 'text-slate-700 dark:text-slate-300'
                }
              >
                {listingReadiness.isPublic ? copy.listingOn : copy.listingOff}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <Link
                to={editMediaRoute}
                className="pg-btn-primary min-h-[44px] px-3 text-xs sm:min-h-[36px] sm:px-2.5"
              >
                <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{copy.photosBtn}</span>
              </Link>
              <Link
                to="/dashboard/leads"
                className="pg-btn-secondary min-h-[44px] px-3 text-xs sm:min-h-[36px] sm:px-2.5"
              >
                {copy.leadsBtn(data.kpis.newLeads)}
              </Link>
              <Link
                to="/hostels"
                target="_blank"
                aria-label={copy.directoryBtn}
                className="pg-btn-secondary min-h-[44px] min-w-[44px] px-3 text-xs sm:min-h-[36px] sm:min-w-0 sm:px-2.5"
              >
                <span className="hidden sm:inline">{copy.directoryBtn}</span>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>
          </div>

          {/* 7. Compact PG Assistant Pill Toggle + Expandable Wrapping Drawer */}
          <div>
            <button
              type="button"
              onClick={() => setAssistantOpen((open) => !open)}
              aria-expanded={assistantOpen}
              data-testid="pg-assistant-toggle"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-emerald-500/35 bg-white px-4 py-2 text-xs font-bold text-[#065F46] shadow-xs transition-colors active:scale-95 hover:bg-emerald-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-emerald-400/30 dark:bg-[#0B1220] dark:text-emerald-400 dark:hover:bg-slate-800"
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{copy.assistantLabel}</span>
              <ChevronDown
                className={`h-3.5 w-3.5 shrink-0 transition-transform ${assistantOpen ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
            </button>

            {assistantOpen && (
              <div
                data-testid="pg-assistant-drawer"
                className="pg-card-static mt-2.5 w-full max-w-full overflow-hidden border-emerald-500/30 p-3 dark:border-emerald-400/25"
              >
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      { id: 'unpaid', label: copy.promptUnpaid },
                      { id: 'whatsapp', label: copy.promptWhatsapp },
                      { id: 'leads', label: copy.promptLeads(data.kpis.newLeads) },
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
                        className={`inline-flex min-h-[36px] max-w-full items-center rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                          selected
                            ? 'border-[#065F46] bg-emerald-500/15 text-[#065F46] dark:border-emerald-400 dark:text-emerald-400'
                            : 'border-slate-200 bg-slate-50 text-slate-800 hover:border-emerald-500/50 dark:border-slate-700/80 dark:bg-[#050A14] dark:text-slate-200'
                        }`}
                      >
                        {prompt.label}
                      </button>
                    );
                  })}
                </div>

                {assistantResponse && (
                  <div className="mt-2.5 rounded-xl border border-slate-200 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-[#050A14]">
                    <p className="text-xs font-semibold text-slate-900 dark:text-white">{assistantResponse.summary}</p>
                    {assistantResponse.bullets.length > 0 && (
                      <ul className="mt-1 list-inside list-disc space-y-0.5 text-xs text-slate-600 dark:text-slate-300">
                        {assistantResponse.bullets.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    )}
                    {assistantResponse.draftText && (
                      <div className="mt-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2 text-xs text-slate-800 dark:text-slate-100">
                        <p className="leading-relaxed">{assistantResponse.draftText}</p>
                        <button
                          type="button"
                          onClick={() => {
                            if (typeof navigator !== 'undefined' && navigator.clipboard) {
                              void navigator.clipboard.writeText(assistantResponse.draftText || '');
                              showToast('WhatsApp reminder draft copied.', 'success');
                            }
                          }}
                          className="pg-btn-primary mt-2 min-h-[34px] gap-1.5 px-2.5 py-1 text-[11px]"
                        >
                          <Copy className="h-3 w-3" />
                          <span>Copy</span>
                        </button>
                      </div>
                    )}
                    <div className="mt-2 flex flex-wrap gap-2">
                      {assistantResponse.actions.map((act) => (
                        <Link
                          key={act.to + act.label}
                          to={act.to}
                          target={act.external ? '_blank' : undefined}
                          className={`min-h-[34px] px-2.5 text-xs ${
                            act.primary ? 'pg-btn-primary' : 'pg-btn-secondary'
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
            )}
          </div>
        </div>
      )}

      {/* Notifications Bottom Sheet */}
      {notifSheetOpen && (
        <AccessibleModal
          open
          busy={markingAllRead}
          onClose={() => setNotifSheetOpen(false)}
          ariaLabel={copy.notificationsTitle}
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
        >
          <div className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-t-3xl border-t border-slate-200 bg-white pb-[max(1rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:border sm:pb-4 dark:border-slate-800 dark:bg-[#0B1220]">
            <div className="flex justify-center pt-2.5 sm:hidden">
              <span className="h-1 w-10 rounded-full bg-slate-300 dark:bg-white/20" aria-hidden="true" />
            </div>
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-white/10">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-300">
                  <Bell className="h-4 w-4" aria-hidden="true" />
                </span>
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  {copy.notificationsTitle}
                </h3>
                {unreadNotificationCount > 0 && (
                  <span className="rounded-full bg-rose-500/15 px-2 py-0.5 font-mono text-xs font-bold text-rose-700 dark:text-rose-300">
                    {unreadNotificationCount}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {unreadNotificationCount > 0 && (
                  <button
                    type="button"
                    disabled={markingAllRead}
                    onClick={() => void handleMarkAllNotificationsRead()}
                    className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-500/18 disabled:opacity-50 dark:border-emerald-400/35 dark:text-emerald-400"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{copy.markAllReadBtn}</span>
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Close notifications"
                  onClick={() => setNotifSheetOpen(false)}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/10"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Category Tabs: All, Rent, Leads, Issues */}
            <div
              role="tablist"
              aria-label="Notification categories"
              className="flex items-center gap-1.5 overflow-x-auto border-b border-slate-200 px-4 py-2 no-scrollbar dark:border-white/10"
            >
              {(
                [
                  { id: 'all', label: copy.sheetTabAll, count: notificationItems.length },
                  {
                    id: 'rent',
                    label: copy.sheetTabRent,
                    count: notificationItems.filter((i) => i.category === 'rent').length,
                  },
                  {
                    id: 'leads',
                    label: copy.sheetTabLeads,
                    count: notificationItems.filter((i) => i.category === 'leads').length,
                  },
                  {
                    id: 'issues',
                    label: copy.sheetTabIssues,
                    count: notificationItems.filter((i) => i.category === 'issues').length,
                  },
                ] as const
              ).map((tab) => {
                const selected = notifSheetTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setNotifSheetTab(tab.id)}
                    className={`inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors ${
                      selected
                        ? 'border-[#065F46] bg-emerald-500/12 text-[#065F46] dark:border-emerald-400 dark:text-emerald-400'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:text-slate-900 dark:border-slate-800 dark:bg-[#050A14] dark:text-slate-300'
                    }`}
                  >
                    <span>{tab.label}</span>
                    {tab.count > 0 && (
                      <span className="font-mono text-[11px] opacity-80">{tab.count}</span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="min-h-0 flex-1 divide-y divide-slate-100 overflow-y-auto px-4 py-2 dark:divide-white/10">
              {(() => {
                const sheetRows =
                  notifSheetTab === 'all'
                    ? notificationItems
                    : notificationItems.filter((item) => item.category === notifSheetTab);
                if (sheetRows.length === 0) {
                  return (
                    <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
                      <CheckCircle2 className="h-7 w-7 text-emerald-500" aria-hidden="true" />
                      <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
                        {copy.emptyTabAlerts}
                      </p>
                    </div>
                  );
                }
                return sheetRows.map((item) => {
                  const RowIcon =
                    item.category === 'rent'
                      ? IndianRupee
                      : item.category === 'leads'
                        ? Inbox
                        : item.kind === 'complaint'
                          ? MessageSquareWarning
                          : item.kind === 'maintenance'
                            ? Wrench
                            : item.kind === 'setup'
                              ? UserPlus
                              : Bell;
                  const iconBoxTone =
                    item.tone === 'rose'
                      ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                      : item.tone === 'emerald'
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : item.tone === 'cyan'
                          ? 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300'
                          : 'bg-amber-500/15 text-amber-600 dark:text-amber-300';
                  const resolveLabel =
                    item.resolveKind === 'record_pay'
                      ? copy.payResolveBtn
                      : item.resolveKind === 'inbox_read'
                        ? copy.markReadBtn
                        : copy.resolveActionBtn;
                  return (
                    <div key={`sheet-${item.id}`} className="flex items-center justify-between gap-2.5 py-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={`relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${iconBoxTone}`}
                        >
                          <RowIcon className="h-4 w-4" aria-hidden="true" />
                          {item.unread && (
                            <span
                              aria-hidden="true"
                              className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-rose-500 ring-2 ring-white dark:ring-[#0D1821]"
                            />
                          )}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-bold text-slate-900 dark:text-white">
                            {item.title}
                          </p>
                          <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                            {item.subtitle}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Link
                          to={item.openTo}
                          onClick={() => {
                            acknowledgeAlertIds([item.id]);
                            setNotifSheetOpen(false);
                          }}
                          className="inline-flex min-h-[38px] items-center rounded-lg border border-slate-300 px-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 dark:border-white/20 dark:text-slate-100 dark:hover:bg-white/10"
                        >
                          {copy.openActionBtn}
                        </Link>
                        {item.resolveKind !== 'link' && (
                          <button
                            type="button"
                            disabled={resolvingAlertId === item.id || !item.unread && item.resolveKind === 'inbox_read'}
                            onClick={() => void handleResolveNotificationItem(item)}
                            className="pg-btn-primary min-h-[38px] px-2.5 text-xs"
                          >
                            {resolveLabel}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                });
              })()}
            </div>

            <div className="flex items-center justify-between border-t border-slate-200 px-4 pt-3 dark:border-white/10">
              <Link
                to="/dashboard/inbox"
                onClick={() => setNotifSheetOpen(false)}
                className="inline-flex min-h-[38px] items-center gap-1 text-xs font-semibold text-[#065F46] hover:underline dark:text-emerald-400"
              >
                <span>{copy.viewAllAlerts}</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
              <button
                type="button"
                onClick={() => setNotifSheetOpen(false)}
                className="inline-flex min-h-[38px] items-center rounded-xl border border-slate-300 px-3 text-xs font-semibold text-slate-700 dark:border-white/20 dark:text-slate-200"
              >
                Close
              </button>
            </div>
          </div>
        </AccessibleModal>
      )}

      {/* Pilot Tester Details Modal Sheet */}
      {pilotModalOpen && isOwnerPilotTester && (
        <AccessibleModal
          open
          onClose={() => setPilotModalOpen(false)}
          ariaLabel="Early Pilot Tester status"
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/55 p-0 backdrop-blur-xs sm:items-center sm:p-4"
        >
          <div className="w-full max-w-md rounded-t-3xl border-t border-slate-200 bg-white p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:border sm:pb-5 dark:border-white/15 dark:bg-[#0D1821]">
            <div className="mb-3 flex justify-center sm:hidden">
              <span className="h-1 w-10 rounded-full bg-slate-300 dark:bg-white/20" aria-hidden="true" />
            </div>
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
                  <Star className="h-4 w-4 fill-current" aria-hidden="true" />
                </span>
                <div>
                  <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                    You&apos;re an Early Pilot Tester
                  </h3>
                  <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                    Free Pilot Access
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close pilot info"
                onClick={() => setPilotModalOpen(false)}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              Enjoy free access during the pilot testing period. Your feedback helps us build a better product.
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <Link
                to="/dashboard/subscription-billing"
                onClick={() => setPilotModalOpen(false)}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-[#065F46] px-3.5 text-xs font-semibold text-white dark:bg-emerald-500 dark:text-slate-950"
              >
                Subscription status
              </Link>
              <Link
                to="/dashboard/about"
                onClick={() => setPilotModalOpen(false)}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-300 px-3.5 text-xs font-semibold text-slate-800 dark:border-white/20 dark:text-slate-100"
              >
                <Info className="h-3.5 w-3.5" aria-hidden="true" />
                <span>About PGMantra</span>
              </Link>
            </div>
          </div>
        </AccessibleModal>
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
      {payModalOpen && payTarget && !billPickerOpen && (() => {
        const matchingSplit = safeResidentDueSplits.find(
          (s) =>
            s.tenantId === payTarget.tenantId ||
            (Array.isArray(s.openInvoices) && s.openInvoices.some((oi) => oi.invoiceId === payTarget.invoiceId))
        );
        const resolvedOpen = matchingSplit
          ? resolveResidentOpenInvoices(matchingSplit, unpaidList).filter(
              (oi) => oi.periodYear > 0 && oi.periodMonth > 0
            )
          : [];
        const fifoTargets: RecordPaymentTarget[] | undefined =
          matchingSplit && resolvedOpen.length > 1
            ? resolvedOpen.map((oi) => ({
                invoiceId: oi.invoiceId,
                tenantId: matchingSplit.tenantId,
                invoiceNumber: oi.invoiceNumber,
                tenantName: matchingSplit.tenantName,
                roomNumber: matchingSplit.roomNumber,
                bedLabel: matchingSplit.bedLabel,
                periodLabel: oi.periodLabel,
                periodYear: oi.periodYear,
                periodMonth: oi.periodMonth,
                totalAmount: oi.totalAmount,
                paidAmount: oi.paidAmount,
                balanceDue: oi.balanceDue,
                tenantPhone: matchingSplit.tenantPhone ?? undefined,
              }))
            : undefined;
        return (
          <RecordPaymentModal
            target={{
              invoiceId: payTarget.invoiceId,
              tenantId: matchingSplit?.tenantId,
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
            openInvoicesForTenant={fifoTargets}
            initialFifoMode={Boolean(fifoTargets && fifoTargets.length > 1)}
            onSelectTarget={handleSelectInvoiceForPay}
            busy={savingPay}
            onClose={() => {
              setPayModalOpen(false);
              setPayTarget(null);
            }}
            onConfirm={handleConfirmOverviewPayment}
          />
        );
      })()}

      <DeskSignoffModal
        open={Boolean(signoffTarget)}
        target={signoffTarget}
        onClose={() => setSignoffTarget(null)}
        onCompleted={loadDashboard}
      />
    </DashboardLayout>
  );
}
