import { Select } from '../../components/ui/Select';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ColumnDef } from '@tanstack/react-table';
import { Check, Download, Eye, MessageCircle, Plus, Receipt, X } from 'lucide-react';
import { RecordPaymentModal, type RecordPaymentSubmitPayload } from '../../components/billing/RecordPaymentModal';
import { WhatsappReceiptBadge, type WhatsappReceiptInfo } from '../../components/billing/WhatsappReceiptBadge';
import { SendManualWhatsappModal, type ManualWhatsappTarget } from '../../components/whatsapp/SendManualWhatsappModal';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { AccessibleModal } from '../../components/ui/AccessibleModal';
import { AuthorizedImage } from '../../components/ui/AuthorizedImage';
import { DataTable } from '../../components/ui/DataTable';
import { ErrorRetryCard } from '../../components/ui/ErrorRetryCard';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { apiFetch, downloadAuthorizedFile } from '../../lib/api';
import { formatInvoiceStatus } from '../../lib/dashboardHelpers';
import {
  buildWhatsAppReminderUrl,
  formatDateIN,
  formatINR,
  formatTitleCase,
  isExternalMessagingDisabled,
} from '../../lib/format';

interface InvoiceLineItem {
  label: string;
  type: string;
  amount: number;
}

interface PaymentRow {
  id: number;
  amount: number;
  source: 'NORMAL' | 'HISTORICAL_IMPORT' | 'REVERSAL';
  method: string;
  reference: string;
  paidAt: string;
  approvalStatus: string;
  isReversed: boolean;
  whatsappReceipt?: WhatsappReceiptInfo | null;
}

interface InvoiceRow {
  id: number;
  invoiceNumber: string;
  source: 'NORMAL' | 'OPENING_BALANCE' | 'HISTORICAL_ARREAR';
  isHistoricalImport?: boolean;
  originalRentAmount?: number | null;
  tenantId: number;
  tenantName: string;
  tenantPhone: string | null;
  whatsappNotificationConsent?: boolean;
  whatsappOptedOut?: boolean;
  propertyId: number;
  propertyName: string;
  roomNumber?: string;
  bedLabel?: string;
  periodMonth: number;
  periodYear: number;
  periodStart?: string;
  periodEnd?: string;
  periodLabel: string;
  amount: number;
  paidAmount: number;
  balanceDue: number;
  dueDate: string;
  status: 'PAID' | 'PENDING' | 'UNPAID' | 'OVERDUE' | 'PARTIAL';
  isProRata: boolean;
  items?: InvoiceLineItem[];
  notes?: string | null;
  upiId: string;
  approvedPaymentCount?: number;
  payments?: PaymentRow[];
}

interface PendingApproval {
  id: number;
  invoiceId: number;
  invoiceNumber: string;
  tenantName: string;
  propertyName: string;
  amount: number;
  reference: string;
  paidAt: string;
  screenshotUrl?: string | null;
  notes: string | null;
}

interface BillingSummary {
  totalBilled: number;
  totalCollected: number;
  totalPending: number;
  currentMonthPending?: number;
  pastArrearsPending?: number;
  overdueCount: number;
}

export function BillingPage() {
  const [searchParams] = useSearchParams();
  const { tHeading } = useLanguage();
  const { showToast } = useToast();
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>([]);
  const [properties, setProperties] = useState<Array<{ id: number; name: string }>>([]);
  const [availableMonths, setAvailableMonths] = useState<Array<{ key: string; label: string }>>([]);
  const [summary, setSummary] = useState<BillingSummary>({
    totalBilled: 0,
    totalCollected: 0,
    totalPending: 0,
    overdueCount: 0,
  });
  const [reviewingUpiId, setReviewingUpiId] = useState<number | null>(null);
  const upiReviewLockRef = useRef(false);

  const initialStatus = String(searchParams.get('status') || 'ALL').toUpperCase();
  const [statusFilter, setStatusFilter] = useState(
    ['ALL', 'OVERDUE', 'UNPAID', 'PENDING', 'PARTIAL', 'PAID'].includes(initialStatus) ? initialStatus : 'ALL'
  );
  const [propertyFilter, setPropertyFilter] = useState('');
  const [monthFilter, setMonthFilter] = useState('');
  const [search, setSearch] = useState('');

  // Generate Modal
  const [showGenerate, setShowGenerate] = useState(false);
  const [genMonth, setGenMonth] = useState(new Date().getMonth() + 1);
  const [genYear, setGenYear] = useState(new Date().getFullYear());
  const [genLateFees, setGenLateFees] = useState(true);
  const [confirmPastPeriod, setConfirmPastPeriod] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [currentYear, currentMonthNumber] = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7).split('-').map(Number);
  const isPastGenerationPeriod =
    genYear < currentYear || (genYear === currentYear && genMonth < currentMonthNumber);

  // Payment Modal
  const [payTarget, setPayTarget] = useState<InvoiceRow | null>(null);
  const [recording, setRecording] = useState(false);
  const [retryingReceiptId, setRetryingReceiptId] = useState<number | null>(null);
  const [reversalTarget, setReversalTarget] = useState<PaymentRow | null>(null);
  const [reversalReason, setReversalReason] = useState('');
  const [reversing, setReversing] = useState(false);

  // Invoice Detail Modal
  const [viewTarget, setViewTarget] = useState<InvoiceRow | null>(null);
  const [whatsappTarget, setWhatsappTarget] = useState<ManualWhatsappTarget | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { user } = useAuth();

  const loadBilling = useCallback(async () => {
    const params = new URLSearchParams({ pageSize: '100' });
    if (statusFilter !== 'ALL') params.set('status', statusFilter);
    if (propertyFilter) params.set('propertyId', propertyFilter);
    if (monthFilter) params.set('month', monthFilter);
    if (search.trim()) params.set('search', search.trim());

    setLoadError(null);
    try {
      const [bRes, pRes] = await Promise.all([
        apiFetch<{
          invoices: InvoiceRow[];
          pendingApprovals: PendingApproval[];
          availableMonths?: Array<{ key: string; label: string }>;
          summary?: BillingSummary;
        }>(`/api/billing/invoices?${params.toString()}`),
        apiFetch<{ properties: Array<{ id: number; name: string }> }>('/api/properties'),
      ]);
      setInvoices(bRes.invoices);
      setPendingApprovals(bRes.pendingApprovals);
      setAvailableMonths(bRes.availableMonths || []);
      if (bRes.summary) {
        setSummary(bRes.summary);
      }
      setProperties(pRes.properties);
    } catch (err: any) {
      const msg = err.message || 'Failed to load billing records';
      setLoadError(msg);
      showToast(msg, 'error');
    }
  }, [statusFilter, propertyFilter, monthFilter, search, showToast]);

  useEffect(() => {
    loadBilling();
  }, [loadBilling]);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (generating) return;
    setGenerating(true);
    try {
      const res = await apiFetch<{ createdCount: number; updatedOverdueCount: number }>('/api/billing/generate', {
        method: 'POST',
        body: JSON.stringify({
          month: genMonth,
          year: genYear,
          propertyId: propertyFilter ? Number(propertyFilter) : undefined,
          applyLateFees: genLateFees,
          confirmPastPeriod,
        }),
      });
      showToast(`Generated ${res.createdCount} invoices · updated ${res.updatedOverdueCount} overdue`);
      setShowGenerate(false);
      await loadBilling();
    } catch (err: any) {
      showToast(err.message || 'Invoice generation failed', 'error');
    } finally {
      setGenerating(false);
    }
  };

  const handleReversePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reversalTarget || reversing || !reversalReason.trim()) return;
    setReversing(true);
    try {
      const idempotencyKey =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `reversal-${reversalTarget.id}-${Date.now()}`;
      await apiFetch(`/api/billing/payments/${reversalTarget.id}/reverse`, {
        method: 'POST',
        body: JSON.stringify({ reason: reversalReason.trim(), idempotencyKey }),
      });
      showToast('Payment reversed. The original transaction remains in the ledger.');
      setReversalTarget(null);
      setReversalReason('');
      setViewTarget(null);
      await loadBilling();
    } catch (err: any) {
      showToast(err.message || 'Could not reverse payment', 'error');
    } finally {
      setReversing(false);
    }
  };

  const openPayModal = (inv: InvoiceRow) => {
    setPayTarget(inv);
  };

  const handleConfirmRecordPayment = async (payload: RecordPaymentSubmitPayload) => {
    if (recording) return;
    setRecording(true);
    try {
      const response = await apiFetch<{
        payment: { id: number; amount: number };
        whatsappReceipt?: WhatsappReceiptInfo;
      }>('/api/billing/payments', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const receipt = response.whatsappReceipt;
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
        `Payment of ${formatINR(payload.amount)} recorded · ${receiptNote}`,
        receipt?.status === 'FAILED' ? 'error' : 'success'
      );
      setPayTarget(null);
      await loadBilling();
    } catch (err: any) {
      showToast(err.message || 'Payment entry failed', 'error');
    } finally {
      setRecording(false);
    }
  };

  const handleRetryWhatsappReceipt = useCallback(async (paymentId: number) => {
    if (retryingReceiptId !== null) return;
    setRetryingReceiptId(paymentId);
    try {
      const res = await apiFetch<{ ok: boolean; whatsappReceipt: WhatsappReceiptInfo }>(
        `/api/billing/payments/${paymentId}/receipt/retry`,
        { method: 'POST' }
      );
      const next = res.whatsappReceipt;
      if (next.status === 'FAILED') {
        showToast(next.reason || 'WhatsApp receipt retry failed', 'error');
      } else if (next.status === 'SENT' || next.status === 'DELIVERED' || next.status === 'READ') {
        showToast('WhatsApp payment receipt sent.');
      } else {
        showToast('WhatsApp payment receipt queued for delivery.');
      }
      setViewTarget((prev) =>
        prev
          ? {
              ...prev,
              payments: prev.payments?.map((p) => (p.id === paymentId ? { ...p, whatsappReceipt: next } : p)),
            }
          : null
      );
      await loadBilling();
    } catch (err: any) {
      showToast(err.message || 'Could not retry WhatsApp receipt', 'error');
    } finally {
      setRetryingReceiptId(null);
    }
  }, [retryingReceiptId, showToast, loadBilling]);

  const handleReviewUpi = async (paymentId: number, decision: 'APPROVE' | 'REJECT') => {
    if (upiReviewLockRef.current || reviewingUpiId === paymentId) return;
    upiReviewLockRef.current = true;
    setReviewingUpiId(paymentId);
    try {
      await apiFetch(`/api/billing/payments/${paymentId}/review`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      showToast(decision === 'APPROVE' ? 'UPI payment approved & ledger updated' : 'UPI submission rejected');
      await loadBilling();
    } catch (err: any) {
      showToast(err.message || 'Review action failed', 'error');
    } finally {
      upiReviewLockRef.current = false;
      setReviewingUpiId(null);
    }
  };

  const handleDownloadPdf = (inv: InvoiceRow) => {
    downloadAuthorizedFile(`/api/billing/invoices/${inv.id}/receipt.pdf`, `${inv.invoiceNumber}.pdf`).catch((e) =>
      showToast(e.message || 'Download failed', 'error')
    );
  };

  const columns = useMemo<ColumnDef<InvoiceRow>[]>(
    () => [
      {
        accessorKey: 'invoiceNumber',
        header: 'Invoice',
        cell: ({ row }) => (
          <div className="whitespace-nowrap">
            <p className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
              {row.original.invoiceNumber}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {row.original.periodLabel} {row.original.isProRata ? '· Pro-rata' : ''}
            </p>
            {row.original.source === 'OPENING_BALANCE' && (
              <span className="mt-1 inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                Legacy opening balance
              </span>
            )}
            {(row.original.source === 'HISTORICAL_ARREAR' || row.original.isHistoricalImport) &&
              row.original.source !== 'OPENING_BALANCE' && (
                <span className="mt-1 inline-flex rounded-full bg-orange-100 px-2 py-0.5 text-[10px] font-semibold text-orange-800 dark:bg-orange-950 dark:text-orange-200">
                  Past arrear
                </span>
              )}
            {row.original.originalRentAmount && row.original.originalRentAmount > row.original.amount && (
              <p className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                {formatINR(row.original.amount)} remaining of {formatINR(row.original.originalRentAmount)}
              </p>
            )}
          </div>
        ),
      },
      {
        accessorKey: 'tenantName',
        header: 'Student & Bed',
        cell: ({ row }) => (
          <div className="min-w-[160px]">
            <p className="font-medium text-slate-900 dark:text-slate-100">{formatTitleCase(row.original.tenantName)}</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {row.original.propertyName}
              {row.original.roomNumber ? ` · Room ${row.original.roomNumber}` : ''}
              {row.original.bedLabel ? ` (${row.original.bedLabel})` : ''}
            </p>
          </div>
        ),
      },
      {
        accessorKey: 'amount',
        header: 'Billed / Paid',
        cell: ({ row }) => (
          <div className="font-mono text-xs tabular-nums">
            <p className="font-semibold text-slate-900 dark:text-white">{formatINR(row.original.amount)}</p>
            <p className="text-slate-500 dark:text-slate-400">Paid {formatINR(row.original.paidAmount)}</p>
          </div>
        ),
      },
      {
        accessorKey: 'balanceDue',
        header: 'Balance Due',
        cell: ({ row }) => (
          <span
            className={`font-mono text-sm font-semibold tabular-nums ${
              row.original.balanceDue > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'
            }`}
          >
            {row.original.balanceDue > 0 ? formatINR(row.original.balanceDue) : '₹0'}
          </span>
        ),
      },
      {
        accessorKey: 'status',
        header: 'Status',
        cell: ({ row }) => {
          const s = row.original.status;
          const color =
            s === 'PAID'
              ? 'text-emerald-700 dark:text-emerald-400'
              : s === 'OVERDUE'
                ? 'text-red-600 dark:text-red-400'
                : s === 'PARTIAL'
                  ? 'text-amber-700 dark:text-amber-400'
                  : 'text-slate-600 dark:text-slate-300';
          const latestNormalPayment = row.original.payments?.find(
            (p) => p.source === 'NORMAL' && p.approvalStatus === 'APPROVED' && !p.isReversed && p.amount > 0
          );
          return (
            <div>
              <span className={`text-xs font-semibold whitespace-nowrap ${color}`}>{formatInvoiceStatus(s)}</span>
              {latestNormalPayment?.whatsappReceipt && (
                <WhatsappReceiptBadge
                  receipt={latestNormalPayment.whatsappReceipt}
                  isReversed={latestNormalPayment.isReversed}
                  retrying={retryingReceiptId === latestNormalPayment.id}
                  onRetry={() => void handleRetryWhatsappReceipt(latestNormalPayment.id)}
                />
              )}
            </div>
          );
        },
      },
      {
        id: 'actions',
        header: 'Actions',
        meta: { stickyRight: true },
        cell: ({ row }) => {
          const inv = row.original;
          return (
            <div className="flex shrink-0 items-center justify-end gap-2 whitespace-nowrap">
              <button
                type="button"
                onClick={() => setViewTarget(inv)}
                aria-label={`View invoice details for ${inv.invoiceNumber}`}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <Eye className="h-3.5 w-3.5" />
                <span>View</span>
              </button>
              {inv.balanceDue > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => openPayModal(inv)}
                    className="rounded-lg bg-[#065F46] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#064E3B] whitespace-nowrap"
                  >
                    Record Pay
                  </button>
                </>
              )}
              {inv.tenantPhone && (
                <button
                  type="button"
                  onClick={() =>
                    setWhatsappTarget({
                      tenantId: inv.tenantId,
                      tenantName: inv.tenantName,
                      phone: inv.tenantPhone,
                      invoiceId: inv.id,
                      invoiceNumber: inv.invoiceNumber,
                      balanceDue: inv.balanceDue,
                      paidAmount: inv.paidAmount,
                      whatsappOptedOut: inv.whatsappOptedOut,
                      defaultType: inv.balanceDue > 0 ? 'RENT_REMINDER' : 'PAYMENT_RECEIPT',
                      waFallbackUrl:
                        inv.balanceDue > 0 && !isExternalMessagingDisabled()
                          ? buildWhatsAppReminderUrl({
                              phone: inv.tenantPhone,
                              tenantName: inv.tenantName,
                              propertyName: inv.propertyName,
                              invoiceNumber: inv.invoiceNumber,
                              periodLabel: inv.periodLabel,
                              balanceDue: inv.balanceDue,
                              dueDate: inv.dueDate,
                              upiId: inv.upiId,
                            })
                          : null,
                    })
                  }
                  aria-label={`Send WhatsApp message for ${inv.invoiceNumber}`}
                  title="Send WhatsApp Reminder or Receipt"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <MessageCircle className="h-3.5 w-3.5 text-[#065F46] dark:text-emerald-400" />
                  <span>WhatsApp</span>
                </button>
              )}
              {inv.paidAmount > 0 ? (
                <button
                  type="button"
                  onClick={() => handleDownloadPdf(inv)}
                  aria-label={`Download PDF receipt for ${inv.invoiceNumber}`}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>PDF</span>
                </button>
              ) : (
                <span className="px-1.5 text-[11px] text-slate-400">No receipt</span>
              )}
            </div>
          );
        },
      },
    ],
    [retryingReceiptId, handleRetryWhatsappReceipt]
  );

  return (
    <DashboardLayout
      title={tHeading('heading.pageRent')}
      breadcrumb="Home / Rent & Payments"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {user?.role === 'OWNER' && (
            <Link
              to="/dashboard/notification-billing#campaign-preview-title"
              className="pg-btn-secondary min-h-[40px] px-3.5 py-2 text-xs whitespace-nowrap"
            >
              <MessageCircle className="h-3.5 w-3.5 text-[#065F46] dark:text-emerald-400" />
              <span>Bulk WhatsApp</span>
            </Link>
          )}
          <button
            type="button"
            onClick={() => setShowGenerate(true)}
            className="pg-btn-primary min-h-[40px] px-3.5 py-2 text-xs whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Create Monthly Rent List</span>
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        {loadError && (
          <ErrorRetryCard
            title="Could not load billing records"
            message={loadError}
            onRetry={() => void loadBilling()}
          />
        )}
        {/* 4 Summary Cards */}
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="pg-card-static p-4">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Total Rent Billed</p>
            <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
              {formatINR(summary.totalBilled)}
            </p>
            <p className="mt-1 text-xs text-slate-500 tabular-nums dark:text-slate-400">
              {invoices.length} {invoices.length === 1 ? 'invoice' : 'invoices'} in view
            </p>
          </div>
          <div className="pg-card-static p-4">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Rent Collected</p>
            <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
              {formatINR(summary.totalCollected)}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Approved &amp; received</p>
          </div>
          <div className="pg-card-static p-4">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Pending Rent</p>
            <p
              className={`mt-1.5 font-mono text-2xl font-bold tabular-nums ${
                summary.totalPending > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'
              }`}
            >
              {formatINR(summary.totalPending)}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {(summary.pastArrearsPending ?? 0) > 0
                ? `This month ${formatINR(summary.currentMonthPending ?? 0)} · Past dues ${formatINR(summary.pastArrearsPending ?? 0)}`
                : 'Remaining to collect'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setStatusFilter((prev) => (prev === 'OVERDUE' ? 'ALL' : 'OVERDUE'))}
            className={`rounded-2xl border p-4 text-left transition-colors ${
              statusFilter === 'OVERDUE'
                ? 'border-red-500 bg-red-50/40 dark:border-red-700 dark:bg-red-950/20'
                : 'border-slate-200/80 bg-white hover:border-slate-300 dark:border-white/10 dark:bg-[#0B1220]'
            }`}
          >
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Overdue Invoices</p>
            <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-red-600 dark:text-red-400">
              {summary.overdueCount}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {statusFilter === 'OVERDUE' ? 'Click to show all' : 'Tap to filter overdue'}
            </p>
          </button>
        </div>

        {/* Pending UPI Approval Queue */}
        {pendingApprovals.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-5 dark:border-amber-900/60 dark:bg-amber-950/20">
            <div className="flex items-center gap-2">
              <Receipt className="h-4 w-4 text-amber-700 dark:text-amber-400" />
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                Student UPI Payment Checks ({pendingApprovals.length})
              </h2>
            </div>
            <div className="mt-3 divide-y divide-amber-200/70 dark:divide-amber-900/50">
              {pendingApprovals.map((pa) => (
                <div
                  key={pa.id}
                  className="flex flex-col justify-between gap-3 py-3 sm:flex-row sm:items-center"
                >
                  <div className="flex items-start gap-3 text-xs">
                    {pa.screenshotUrl && (
                      <AuthorizedImage
                        src={pa.screenshotUrl}
                        alt={`UPI payment proof for ${pa.tenantName}`}
                        className="h-14 w-14 shrink-0 rounded-lg border border-amber-200 object-cover dark:border-amber-800"
                      />
                    )}
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white">
                        {formatTitleCase(pa.tenantName)} · {formatINR(pa.amount)} ({pa.invoiceNumber})
                      </p>
                      <p className="text-slate-600 dark:text-slate-400">
                        {pa.propertyName} · UTR: <span className="font-mono font-medium">{pa.reference}</span> ·{' '}
                        {formatDateIN(pa.paidAt)}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={reviewingUpiId === pa.id}
                      onClick={() => handleReviewUpi(pa.id, 'APPROVE')}
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white active:scale-95 hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>{reviewingUpiId === pa.id ? 'Processing...' : 'Approve'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={reviewingUpiId === pa.id}
                      onClick={() => handleReviewUpi(pa.id, 'REJECT')}
                      className="min-h-[44px] rounded-xl border border-red-200 bg-white px-3.5 py-2 text-xs font-medium text-red-700 active:scale-95 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:bg-slate-900 dark:text-red-400"
                    >
                      Reject
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <DataTable
          data={invoices}
          columns={columns}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="Search by student, invoice #, room, or mobile..."
          emptyTitle="No rent records match these filters"
          emptyDescription="Clear filters or create the monthly rent list for this period."
          renderMobileCard={(inv) => (
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-semibold text-slate-900 dark:text-white">{formatTitleCase(inv.tenantName)}</p>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    {inv.propertyName}
                    {inv.roomNumber ? ` · Room ${inv.roomNumber}` : ''}
                    {inv.bedLabel ? ` (${inv.bedLabel})` : ''}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {inv.invoiceNumber} · {inv.periodLabel}
                  </p>
                  {inv.source === 'OPENING_BALANCE' && (
                    <span className="mt-1 inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950 dark:text-amber-200">
                      Legacy opening balance
                    </span>
                  )}
                  {(inv.source === 'HISTORICAL_ARREAR' || inv.isHistoricalImport) &&
                    inv.source !== 'OPENING_BALANCE' && (
                      <span className="mt-1 inline-flex rounded-full bg-orange-100 px-2 py-0.5 text-[10px] font-semibold text-orange-800 dark:bg-orange-950 dark:text-orange-200">
                        Past arrear
                      </span>
                    )}
                  {inv.originalRentAmount && inv.originalRentAmount > inv.amount && (
                    <p className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                      {formatINR(inv.amount)} remaining of {formatINR(inv.originalRentAmount)}
                    </p>
                  )}
                </div>
                <span
                  className={`shrink-0 text-xs font-semibold ${
                    inv.status === 'PAID'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : inv.status === 'OVERDUE'
                        ? 'text-red-600 dark:text-red-400'
                        : inv.status === 'PARTIAL'
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {formatInvoiceStatus(inv.status)}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 rounded-lg bg-slate-50 p-2.5 text-xs dark:bg-slate-950">
                <div>
                  <p className="text-slate-500 dark:text-slate-400">Billed</p>
                  <p className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                    {formatINR(inv.amount)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500 dark:text-slate-400">Paid</p>
                  <p className="mt-0.5 font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                    {formatINR(inv.paidAmount)}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-slate-500 dark:text-slate-400">Balance</p>
                  <p
                    className={`mt-0.5 font-mono font-semibold tabular-nums ${
                      inv.balanceDue > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                  >
                    {inv.balanceDue > 0 ? formatINR(inv.balanceDue) : '₹0'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setViewTarget(inv)}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-200 px-3.5 py-1.5 text-xs font-medium text-slate-700 active:scale-95 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span>View</span>
                </button>
                {inv.balanceDue > 0 && (
                  <button
                    type="button"
                    onClick={() => openPayModal(inv)}
                    className="pg-btn-primary min-h-[44px] px-3.5 py-1.5 text-xs"
                  >
                    Record Pay
                  </button>
                )}
                {inv.tenantPhone && (
                  <button
                    type="button"
                    onClick={() =>
                      setWhatsappTarget({
                        tenantId: inv.tenantId,
                        tenantName: inv.tenantName,
                        phone: inv.tenantPhone,
                        invoiceId: inv.id,
                        invoiceNumber: inv.invoiceNumber,
                        balanceDue: inv.balanceDue,
                        paidAmount: inv.paidAmount,
                        whatsappOptedOut: inv.whatsappOptedOut,
                        defaultType: inv.balanceDue > 0 ? 'RENT_REMINDER' : 'PAYMENT_RECEIPT',
                        waFallbackUrl:
                          inv.balanceDue > 0 && !isExternalMessagingDisabled()
                            ? buildWhatsAppReminderUrl({
                                phone: inv.tenantPhone,
                                tenantName: inv.tenantName,
                                propertyName: inv.propertyName,
                                invoiceNumber: inv.invoiceNumber,
                                periodLabel: inv.periodLabel,
                                balanceDue: inv.balanceDue,
                                dueDate: inv.dueDate,
                                upiId: inv.upiId,
                              })
                            : null,
                      })
                    }
                    className="pg-btn-secondary min-h-[38px] px-3 py-1.5 text-xs"
                  >
                    <MessageCircle className="h-3.5 w-3.5 text-[#065F46] dark:text-emerald-400" />
                    <span>WhatsApp</span>
                  </button>
                )}
                {inv.paidAmount > 0 ? (
                  <button
                    type="button"
                    onClick={() => handleDownloadPdf(inv)}
                    className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>PDF</span>
                  </button>
                ) : (
                  <span className="px-2 text-[11px] text-slate-400">No receipt</span>
                )}
              </div>
            </div>
          )}
          toolbarExtra={
            <>
              <Select
                aria-label="Filter invoices by month"
                value={monthFilter}
                onChange={(e) => setMonthFilter(e.target.value)}
                className="min-h-[40px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="">All Months</option>
                {availableMonths.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label}
                  </option>
                ))}
              </Select>
              <Select
                aria-label="Filter invoices by hostel"
                value={propertyFilter}
                onChange={(e) => setPropertyFilter(e.target.value)}
                className="min-h-[40px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="">All Hostels</option>
                {properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
              <Select
                aria-label="Filter invoices by status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="min-h-[40px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="ALL">All Statuses</option>
                <option value="OVERDUE">Overdue</option>
                <option value="UNPAID">Unpaid</option>
                <option value="PARTIAL">Partially Paid</option>
                <option value="PAID">Paid</option>
              </Select>
            </>
          }
        />
      </div>

      {/* View Invoice Itemized Modal */}
      {reversalTarget && (
        <AccessibleModal
          open
          busy={reversing}
          onClose={() => setReversalTarget(null)}
          ariaLabel="Reverse payment"
        >
          <form
            onSubmit={handleReversePayment}
            className="pg-modal-panel max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-white/10 dark:bg-[#0B1220]"
          >
            <h3 className="font-display text-lg font-semibold">Reverse payment</h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              This appends an immutable reversal entry and recalculates the invoice. The original payment will remain
              unchanged.
            </p>
            <label className="mt-4 block text-xs font-medium">
              Reason
              <textarea
                required
                minLength={5}
                maxLength={240}
                value={reversalReason}
                onChange={(event) => setReversalReason(event.target.value)}
                className="mt-1 min-h-24 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </label>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReversalTarget(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={reversing || reversalReason.trim().length < 5}
                className="rounded-lg bg-red-700 px-4 py-2 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-60"
              >
                {reversing ? 'Reversing...' : 'Confirm reversal'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {viewTarget && (
        <AccessibleModal
          open
          onClose={() => setViewTarget(null)}
          ariaLabel={`Invoice details for ${viewTarget.invoiceNumber}`}
        >
          <div className="pg-modal-panel max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-white/10 dark:bg-[#0B1220]">
            {(viewTarget.source === 'OPENING_BALANCE' || viewTarget.source === 'HISTORICAL_ARREAR' || viewTarget.isHistoricalImport) && (
              <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
                {viewTarget.source === 'OPENING_BALANCE'
                  ? 'This is a legacy opening ledger item, separate from regular monthly bills.'
                  : 'This is a migrated past-month arrear entry recorded without sending automatic alerts.'}
              </p>
            )}
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-4 dark:border-white/10">
              <div>
                <p className="font-mono text-xs font-semibold text-[#065F46] dark:text-emerald-400">
                  {viewTarget.invoiceNumber} · {formatInvoiceStatus(viewTarget.status)}
                </p>
                <h3 className="mt-1 font-display text-lg font-semibold text-slate-900 dark:text-white">
                  {formatTitleCase(viewTarget.tenantName)}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {viewTarget.propertyName}
                  {viewTarget.roomNumber ? ` · Room ${viewTarget.roomNumber}` : ''}
                  {viewTarget.bedLabel ? ` (${viewTarget.bedLabel})` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewTarget(null)}
                aria-label="Close invoice details"
                className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
              <div>
                <p className="text-slate-500 dark:text-slate-400">Billing Period</p>
                <p className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">
                  {viewTarget.periodLabel}
                  {viewTarget.periodStart && viewTarget.periodEnd
                    ? ` (${formatDateIN(viewTarget.periodStart)} – ${formatDateIN(viewTarget.periodEnd)})`
                    : ''}
                </p>
              </div>
              <div className="text-right">
                <p className="text-slate-500 dark:text-slate-400">Due Date</p>
                <p className="mt-0.5 font-medium tabular-nums text-slate-900 dark:text-slate-100">
                  {formatDateIN(viewTarget.dueDate)}
                </p>
              </div>
            </div>

            <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">Charges Breakdown</p>
              <div className="mt-2.5 space-y-2 text-xs">
                {viewTarget.items && viewTarget.items.length > 0 ? (
                  viewTarget.items.map((item, idx) => (
                    <div key={idx} className="flex items-center justify-between gap-2">
                      <span className="text-slate-700 dark:text-slate-300">{item.label}</span>
                      <span className="font-mono font-medium tabular-nums text-slate-900 dark:text-white">
                        {formatINR(item.amount)}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-700 dark:text-slate-300">Monthly Hostel Rent</span>
                    <span className="font-mono font-medium tabular-nums text-slate-900 dark:text-white">
                      {formatINR(viewTarget.amount)}
                    </span>
                  </div>
                )}
              </div>

              <div className="mt-3 space-y-1.5 border-t border-slate-200 pt-3 text-xs dark:border-slate-800">
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Total Billed</span>
                  <span className="font-mono font-semibold tabular-nums">{formatINR(viewTarget.amount)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Paid So Far</span>
                  <span className="font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                    {formatINR(viewTarget.paidAmount)}
                  </span>
                </div>
                <div className="flex justify-between text-sm font-bold">
                  <span>Balance Due</span>
                  <span
                    className={`font-mono tabular-nums ${
                      viewTarget.balanceDue > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                  >
                    {formatINR(viewTarget.balanceDue)}
                  </span>
                </div>
              </div>
            </div>

            {viewTarget.notes && (
              <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">Note: {viewTarget.notes}</p>
            )}

            {viewTarget.payments && viewTarget.payments.length > 0 && (
              <div className="mt-4 rounded-lg border border-slate-200 p-3.5 text-xs dark:border-slate-800">
                <p className="font-semibold text-slate-700 dark:text-slate-300">Approved Payment Transactions</p>
                <div className="mt-2 space-y-2.5">
                  {viewTarget.payments.map((p) => (
                    <div key={p.id} className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2 last:border-b-0 last:pb-0 dark:border-slate-800">
                      <div>
                        <span className="text-slate-600 dark:text-slate-400">
                          {formatDateIN(p.paidAt)} · {p.method === 'UNKNOWN' ? 'Method not recorded' : p.method}
                          {p.source === 'HISTORICAL_IMPORT' ? ' · Imported history' : ''}
                          {p.source === 'REVERSAL' ? ' · Reversal entry' : ''}
                          {p.reference ? ` · ${p.reference}` : ''}
                        </span>
                        <WhatsappReceiptBadge
                          receipt={p.whatsappReceipt}
                          isReversed={p.isReversed}
                          retrying={retryingReceiptId === p.id}
                          onRetry={() => void handleRetryWhatsappReceipt(p.id)}
                        />
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {user?.role === 'OWNER' && p.source !== 'REVERSAL' && p.approvalStatus === 'APPROVED' && (
                          p.isReversed ? (
                            <span className="text-[11px] text-slate-500">Reversed</span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setReversalTarget(p);
                                setReversalReason('');
                              }}
                              className="text-[11px] font-medium text-red-600 hover:underline dark:text-red-400"
                            >
                              Reverse
                            </button>
                          )
                        )}
                        <span
                          className={`font-mono font-semibold tabular-nums ${
                            p.amount < 0
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {formatINR(p.amount)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
              {viewTarget.paidAmount > 0 ? (
                <button
                  type="button"
                  onClick={() => handleDownloadPdf(viewTarget)}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Download Receipt PDF</span>
                </button>
              ) : (
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Receipt available after payment is recorded.
                </span>
              )}
              {viewTarget.balanceDue > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const target = viewTarget;
                    setViewTarget(null);
                    openPayModal(target);
                  }}
                  className="pg-btn-primary min-h-[40px] px-4 py-2 text-xs"
                >
                  Record Payment
                </button>
              )}
            </div>
          </div>
        </AccessibleModal>
      )}

      {/* Run Monthly Billing Modal */}
      {showGenerate && (
        <AccessibleModal
          open
          busy={generating}
          onClose={() => setShowGenerate(false)}
          ariaLabel="Generate Monthly Rent Invoices"
        >
          <form
            onSubmit={handleGenerate}
            className="pg-modal-panel max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-white/10 dark:bg-[#0B1220]"
          >
            <div className="flex items-center justify-between pb-4">
              <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Generate Monthly Rent Invoices</h3>
              <button
                type="button"
                onClick={() => setShowGenerate(false)}
                aria-label="Close modal"
                className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium">Month (1-12)</label>
                <input
                  type="number"
                  min={1}
                  max={12}
                  value={genMonth}
                  onChange={(e) => setGenMonth(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Year</label>
                <input
                  type="number"
                  min={2024}
                  max={2035}
                  value={genYear}
                  onChange={(e) => setGenYear(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>
            <label className="mt-4 flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={genLateFees}
                onChange={(e) => setGenLateFees(e.target.checked)}
              />
              <span>Auto-flag overdue invoices &amp; apply configured late fee after grace days</span>
            </label>
            {isPastGenerationPeriod && (
              <label className="mt-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
                <input
                  type="checkbox"
                  checked={confirmPastPeriod}
                  onChange={(e) => setConfirmPastPeriod(e.target.checked)}
                  required
                />
                <span>
                  I confirm this is a past-period invoice run. Existing invoices and opening balances will be checked to
                  avoid duplicate billing.
                </span>
              </label>
            )}
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" onClick={() => setShowGenerate(false)} className="pg-btn-secondary min-h-10 px-4 py-2 text-xs">
                Cancel
              </button>
              <button type="submit" disabled={generating} className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-60">
                {generating ? 'Generating...' : 'Generate Invoices'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* Record Payment Modal */}
      {payTarget && (
        <RecordPaymentModal
          target={{
            invoiceId: payTarget.id,
            invoiceNumber: payTarget.invoiceNumber,
            tenantName: payTarget.tenantName,
            roomNumber: payTarget.roomNumber,
            bedLabel: payTarget.bedLabel,
            periodLabel: payTarget.periodLabel,
            totalAmount: payTarget.amount,
            paidAmount: payTarget.paidAmount,
            balanceDue: payTarget.balanceDue,
            tenantPhone: payTarget.tenantPhone ?? undefined,
            whatsappNotificationConsent: payTarget.whatsappNotificationConsent,
            whatsappOptedOut: payTarget.whatsappOptedOut,
          }}
          busy={recording}
          onClose={() => setPayTarget(null)}
          onConfirm={handleConfirmRecordPayment}
        />
      )}

      {whatsappTarget && (
        <SendManualWhatsappModal
          target={whatsappTarget}
          onClose={() => setWhatsappTarget(null)}
          onSent={() => void loadBilling()}
        />
      )}
    </DashboardLayout>
  );
}

