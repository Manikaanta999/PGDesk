import { Select } from '../../components/ui/Select';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Copy,
  Download,
  Eye,
  FileText,
  IndianRupee,
  Link2,
  LogOut,
  MessageCircle,
  MoveRight,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import { DueSplitBadges } from '../../components/billing/DueSplitBadges';
import { RecordPaymentModal, type RecordPaymentSubmitPayload } from '../../components/billing/RecordPaymentModal';
import { WhatsappReceiptBadge, type WhatsappReceiptInfo } from '../../components/billing/WhatsappReceiptBadge';
import { SendManualWhatsappModal, type ManualWhatsappTarget } from '../../components/whatsapp/SendManualWhatsappModal';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { ShiftOrSwapBedModal } from '../../components/properties/ShiftOrSwapBedModal';
import { BedPickerModal } from '../../components/properties/BedPickerModal';
import { AccessibleModal } from '../../components/ui/AccessibleModal';
import { AuthorizedImage } from '../../components/ui/AuthorizedImage';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { formatShortOrdinalFloor } from '../../lib/bedMapCopy';
import { getLogbookCopy, type SetupBedInfo } from '../../lib/logbookCopy';
import { ApiError, apiFetch, downloadAuthorizedFile } from '../../lib/api';
import {
  addMonthsToYearMonth,
  calculateDepositSettlement,
  formatYearMonth,
  formatYearMonthLabel,
  listYearMonthsRange,
  validateMaskedIdNumber,
  type ResidentDueBreakdown,
} from '../../lib/billing';
import {
  formatAccountLinkStatus,
  formatComplaintCategory,
  formatComplaintStatus,
  formatInvoiceStatus,
  formatPriorityLabel,
  formatTenantStatus,
} from '../../lib/dashboardHelpers';
import { formatBedLabel, formatDateIN, formatIndianPhone, formatINR, formatMonthYear, formatTitleCase } from '../../lib/format';
import { getKycStatusLabel, getMoveOutRequestLabel } from '../../lib/studentPortalHelpers';

interface TenantDetailResponse {
  tenant: {
    id: number;
    propertyId: number;
    name: string;
    phone: string | null;
    email: string | null;
    userId?: number | null;
    accountLinkStatus?: string;
    linkedAt?: string | null;
    dateOfBirth: string | null;
    idType: string;
    idNumberMasked: string;
    idDocumentUrl: string | null;
    kycVerifiedStatus: string;
    occupation: string;
    companyOrCollege: string;
    permanentAddress: string;
    emergencyContactName: string;
    emergencyContactRelation: string;
    emergencyContactPhone: string;
    joinDate: string;
    leaveDate: string | null;
    status: 'ACTIVE' | 'NOTICE' | 'LEFT';
    recordSource?: 'LIVE' | 'HISTORICAL_IMPORT';
    historicalRoomNumber?: string | null;
    historicalBedLabel?: string | null;
    notes?: string | null;
    historicalPaymentNotes?: string | null;
    monthlyRent: number | null;
    securityDeposit: number;
    depositStatus: string;
    depositDeductions: number;
    depositSettlementNote: string | null;
    whatsappNotificationConsent?: boolean;
    whatsappNotificationOptOutAt?: string | null;
  };
  property: { id: number; name: string } | null;
  bed: { id: number; bedLabel: string } | null;
  room: { id: number; roomNumber: string; roomType: string; isAc: boolean } | null;
  invoices: Array<{
    id: number;
    invoiceNumber: string;
    source?: string;
    isHistoricalImport?: boolean;
    originalRentAmount?: number | null;
    notes?: string | null;
    periodMonth: number;
    periodYear: number;
    amount: number;
    paidAmount: number;
    balanceDue?: number;
    approvedPaymentCount?: number;
    dueDate: string;
    status: string;
  }>;
  payments: Array<{
    id: number;
    amount: number;
    source?: string;
    method: string;
    reference: string;
    screenshotUrl?: string | null;
    paidAt: string;
    approvalStatus: string;
    isReversed?: boolean;
    whatsappReceipt?: WhatsappReceiptInfo | null;
  }>;
  complaints: Array<{
    id: number;
    title: string;
    category: string;
    status: string;
    priority: string;
  }>;
  moveOutRequests?: Array<{
    id: number;
    requestedLeaveDate: string;
    reason: string;
    notes: string;
    status: string;
    ownerNote: string;
    createdAt: string;
  }>;
  unpaidBalance: number;
  dueBreakdown?: ResidentDueBreakdown | null;
}

export function TenantDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();
  const isOwner = user?.role === 'OWNER';
  const { showToast } = useToast();
  const [data, setData] = useState<TenantDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const [moveOutOpen, setMoveOutOpen] = useState(false);
  const [leaveDate, setLeaveDate] = useState(new Date().toISOString().slice(0, 10));
  const [deductions, setDeductions] = useState(0);
  const [note, setNote] = useState('Room inspection completed; keys & biometric tag returned.');
  const [processingMoveOut, setProcessingMoveOut] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferBusy, setTransferBusy] = useState(false);
  const [transferProperties, setTransferProperties] = useState<Array<{ id: number; name: string }>>([]);
  const [transferPropertyId, setTransferPropertyId] = useState('');
  const [transferBedId, setTransferBedId] = useState('');
  const [transferSetupBeds, setTransferSetupBeds] = useState<SetupBedInfo[]>([]);
  const [transferBedPickerOpen, setTransferBedPickerOpen] = useState(false);
  const [transferBedsLoading, setTransferBedsLoading] = useState(false);
  const transferBedsRequestId = useRef(0);
  const { language } = useLanguage();
  const transferPickerCopy = useMemo(() => getLogbookCopy(language), [language]);

  const [editOpen, setEditOpen] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [addPastDueOpen, setAddPastDueOpen] = useState(false);
  const [pastDueMonth, setPastDueMonth] = useState('');
  const [pastDueAmount, setPastDueAmount] = useState<number>(6000);
  const [pastDueNote, setPastDueNote] = useState('');
  const [savingPastDue, setSavingPastDue] = useState(false);
  const [editingPastDue, setEditingPastDue] = useState<{
    id: number;
    label: string;
    dueAmount: number;
    note: string;
  } | null>(null);
  const [deletingPastDueId, setDeletingPastDueId] = useState<number | null>(null);
  const [kycUpdating, setKycUpdating] = useState(false);
  const [reviewingReqId, setReviewingReqId] = useState<number | null>(null);
  const [decidingLink, setDecidingLink] = useState(false);
  const [invitingTenant, setInvitingTenant] = useState(false);
  const [invitationUrl, setInvitationUrl] = useState<string | null>(null);
  const [whatsappShareUrl, setWhatsappShareUrl] = useState<string | null>(null);
  const [inviteChannel, setInviteChannel] = useState<'WHATSAPP' | 'EMAIL' | 'BOTH'>('WHATSAPP');

  const [payInvoiceTarget, setPayInvoiceTarget] = useState<{
    id: number;
    invoiceNumber: string;
    periodLabel: string;
    amount: number;
    paidAmount: number;
    balanceDue: number;
  } | null>(null);
  const [savingPayment, setSavingPayment] = useState(false);
  const [retryingReceiptId, setRetryingReceiptId] = useState<number | null>(null);
  const [whatsappTarget, setWhatsappTarget] = useState<ManualWhatsappTarget | null>(null);
  const [previewPaymentProof, setPreviewPaymentProof] = useState<{
    url: string;
    amount: number;
    reference: string;
    paidAt: string;
  } | null>(null);
  const [editForm, setEditForm] = useState({
    name: '',
    phone: '',
    email: '',
    dateOfBirth: '',
    occupation: '',
    companyOrCollege: '',
    permanentAddress: '',
    emergencyContactName: '',
    emergencyContactRelation: '',
    emergencyContactPhone: '',
    monthlyRent: 6000,
    securityDeposit: 0,
    idType: 'Aadhaar' as 'Aadhaar' | 'PAN' | 'Passport' | 'Driving License' | 'College ID',
    idNumberMasked: '',
  });

  const { refreshSession } = useAuth();
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadDetail = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiFetch<TenantDetailResponse>(`/api/tenants/${id}`);
      setData(res);
    } catch (err: any) {
      const msg = err?.message || 'Failed to load tenant profile';
      setLoadError(msg);
      showToast(msg, 'error');
      if (err instanceof ApiError && err.status === 401) {
        await refreshSession();
      }
    } finally {
      setLoading(false);
    }
  }, [id, refreshSession, showToast]);

  const loadTransferBeds = async (propertyId: number) => {
    const requestId = ++transferBedsRequestId.current;
    setTransferBedsLoading(true);
    setTransferSetupBeds([]);
    try {
      const result = await apiFetch<{
        floors: Array<{
          floorNumber: number;
          name: string;
          rooms: Array<{
            roomNumber: string;
            roomCategory?: string;
            roomType?: string;
            isAc?: boolean;
            rentPerBed?: number;
            beds: Array<{
              id: number;
              bedLabel: string;
              status: 'VACANT' | 'OCCUPIED' | 'RESERVED' | 'MAINTENANCE';
              monthlyRentOverride?: number | null;
              tenant?: { name: string } | null;
            }>;
          }>;
        }>;
      }>(`/api/properties/${propertyId}/bed-map`);
      if (requestId === transferBedsRequestId.current) {
        const mapped: SetupBedInfo[] = [];
        for (const floor of result.floors ?? []) {
          for (const room of floor.rooms ?? []) {
            if (room.roomCategory === 'MANAGEMENT') continue;
            for (const b of room.beds ?? []) {
              mapped.push({
                id: b.id,
                floorNumber: floor.floorNumber,
                floorName: floor.name,
                roomNumber: room.roomNumber,
                roomType: room.roomType,
                isAc: room.isAc,
                rentPerBed: room.rentPerBed,
                monthlyRentOverride: b.monthlyRentOverride,
                bedLabel: b.bedLabel,
                status: b.status,
                tenantName: b.tenant?.name ?? null,
              });
            }
          }
        }
        setTransferSetupBeds(mapped);
      }
    } catch (error: any) {
      if (requestId === transferBedsRequestId.current) {
        showToast(error.message || 'Could not load available beds.', 'error');
      }
    } finally {
      if (requestId === transferBedsRequestId.current) setTransferBedsLoading(false);
    }
  };

  const openTransfer = async () => {
    try {
      const result = await apiFetch<{ properties: Array<{ id: number; name: string }> }>('/api/properties');
      setTransferProperties(result.properties);
      setTransferPropertyId(String(tenant.propertyId));
      setTransferBedId('');
      setTransferOpen(true);
      await loadTransferBeds(tenant.propertyId);
    } catch (error: any) {
      showToast(error.message || 'Could not load transfer options.', 'error');
    }
  };

  const handleTransferSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const targetBedId = Number(transferBedId);
    if (!Number.isSafeInteger(targetBedId) || targetBedId < 1) {
      showToast('Choose an available bed.', 'error');
      return;
    }
    setTransferBusy(true);
    try {
      await apiFetch(`/api/tenants/${tenant.id}/transfer`, {
        method: 'POST',
        body: JSON.stringify({ targetBedId }),
      });
      showToast('Tenant transferred. Existing invoices and payments remain in their original property ledger.');
      setTransferOpen(false);
      await loadDetail();
    } catch (error: any) {
      showToast(error.message || 'Tenant transfer could not be completed.', 'error');
    } finally {
      setTransferBusy(false);
    }
  };

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    if (!data) return;
    if (searchParams.get('moveOut') === '1') {
      if (data.tenant.status !== 'LEFT') {
        setMoveOutOpen(true);
      }
      const next = new URLSearchParams(searchParams);
      next.delete('moveOut');
      setSearchParams(next, { replace: true });
    } else if (searchParams.get('edit') === '1') {
      const t = data.tenant;
      setEditForm({
        name: t.name,
        phone: t.phone || '',
        email: t.email || '',
        dateOfBirth: t.dateOfBirth || '',
        occupation: t.occupation || '',
        companyOrCollege: t.companyOrCollege || '',
        permanentAddress: t.permanentAddress || '',
        emergencyContactName: t.emergencyContactName || '',
        emergencyContactRelation: t.emergencyContactRelation || '',
        emergencyContactPhone: t.emergencyContactPhone || '',
        monthlyRent: t.monthlyRent ?? 6000,
        securityDeposit: t.securityDeposit ?? 0,
        idType: (t.idType as any) || 'Aadhaar',
        idNumberMasked: t.idNumberMasked || '',
      });
      setEditOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete('edit');
      setSearchParams(next, { replace: true });
    }
  }, [data, searchParams, setSearchParams]);

  if (loading) {
    return (
      <DashboardLayout title="Resident Profile" breadcrumb="Dashboard / Tenants">
        <div className="h-64 animate-pulse rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900" />
      </DashboardLayout>
    );
  }

  if (loadError || !data) {
    return (
      <DashboardLayout title="Resident Profile" breadcrumb="Dashboard / Tenants">
        <div className="mx-auto max-w-lg rounded-2xl border border-red-200 bg-white p-6 text-center dark:border-red-900/50 dark:bg-slate-900">
          <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
            Unable to Load Resident Profile
          </h2>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            {loadError || 'Resident details could not be loaded.'}
          </p>
          <div className="mt-5 flex justify-center gap-3">
            <button
              type="button"
              onClick={loadDetail}
              className="inline-flex min-h-[44px] items-center rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B]"
            >
              Try Again
            </button>
            <Link
              to="/dashboard/tenants"
              className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
            >
              Back to Students
            </Link>
          </div>
        </div>
      </DashboardLayout>
    );
  }

  const {
    tenant,
    property,
    bed,
    room,
    invoices,
    payments,
    complaints,
    moveOutRequests = [],
    unpaidBalance,
  } = data;
  const settlement = calculateDepositSettlement({
    securityDeposit: tenant.securityDeposit,
    unpaidInvoicesBalance: unpaidBalance,
    damageOrNoticeDeductions: deductions,
  });

  const openEditModal = () => {
    if (tenant.recordSource === 'HISTORICAL_IMPORT') {
      showToast('Archived logbook imports are read-only.', 'info');
      return;
    }
    setEditForm({
      name: tenant.name,
      phone: tenant.phone || '',
      email: tenant.email || '',
      dateOfBirth: tenant.dateOfBirth || '',
      occupation: tenant.occupation || '',
      companyOrCollege: tenant.companyOrCollege || '',
      permanentAddress: tenant.permanentAddress || '',
      emergencyContactName: tenant.emergencyContactName || '',
      emergencyContactRelation: tenant.emergencyContactRelation || '',
      emergencyContactPhone: tenant.emergencyContactPhone || '',
      monthlyRent: tenant.monthlyRent ?? 6000,
      securityDeposit: tenant.securityDeposit ?? 0,
      idType: (tenant.idType as any) || 'Aadhaar',
      idNumberMasked: tenant.idNumberMasked || '',
    });
    setEditOpen(true);
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (editForm.idNumberMasked.trim().length > 0) {
      const check = validateMaskedIdNumber(editForm.idType, editForm.idNumberMasked);
      if (!check.valid) {
        showToast(check.message || 'Check ID number format', 'error');
        return;
      }
    }
    setSavingEdit(true);
    try {
      await apiFetch(`/api/tenants/${tenant.id}`, {
        method: 'PATCH',
        body: JSON.stringify(editForm),
      });
      showToast('Resident profile & KYC updated');
      setEditOpen(false);
      await loadDetail();
    } catch (err: any) {
      showToast(err.message || 'Failed to update profile', 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleKycStatusChange = async (status: 'VERIFIED' | 'PENDING' | 'REJECTED') => {
    setKycUpdating(true);
    try {
      await apiFetch(`/api/tenants/${tenant.id}/kyc-status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      showToast(`KYC status updated to ${getKycStatusLabel(status)}`);
      await loadDetail();
    } catch (err: any) {
      showToast(err.message || 'Could not update KYC status', 'error');
    } finally {
      setKycUpdating(false);
    }
  };

  const handleMoveOutReview = async (requestId: number, status: 'UNDER_REVIEW' | 'REJECTED') => {
    setReviewingReqId(requestId);
    try {
      await apiFetch(`/api/tenants/${tenant.id}/move-out-requests/${requestId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status,
          ownerNote:
            status === 'UNDER_REVIEW'
              ? 'Move-out request acknowledged and scheduled for room inspection.'
              : 'Request declined; please discuss notice dates with hostel management.',
        }),
      });
      showToast(`Move-out request marked ${getMoveOutRequestLabel(status)}`);
      await loadDetail();
    } catch (err: any) {
      showToast(err.message || 'Could not update request', 'error');
    } finally {
      setReviewingReqId(null);
    }
  };

  const handleInviteTenant = async () => {
    setInvitingTenant(true);
    try {
      const res = await apiFetch<{
        message?: string;
        invitationUrl?: string;
        whatsappShareUrl?: string;
      }>(
        `/api/invitations/tenants/${tenant.id}`,
        {
          method: 'POST',
          body: JSON.stringify({ channel: inviteChannel }),
        }
      );
      showToast(res.message || 'Invitation issued');
      setInvitationUrl(res.invitationUrl ?? null);
      setWhatsappShareUrl(res.whatsappShareUrl ?? null);
    } catch (err: any) {
      showToast(err.message || 'Could not issue portal invitation', 'error');
    } finally {
      setInvitingTenant(false);
    }
  };

  const handleUnlinkTenant = async () => {
    setDecidingLink(true);
    try {
      await apiFetch(`/api/tenants/${tenant.id}/unlink`, {
        method: 'POST',
      });
      showToast('Student portal account unlinked');
      setInvitationUrl(null);
      await loadDetail();
    } catch (err: any) {
      showToast(err.message || 'Could not update link status', 'error');
    } finally {
      setDecidingLink(false);
    }
  };

  const handleCopyInvitationUrl = async () => {
    if (!invitationUrl) return;
    try {
      await navigator.clipboard.writeText(invitationUrl);
      showToast('Invitation link copied');
    } catch {
      showToast('Could not copy invitation link', 'error');
    }
  };

  const handleMoveOutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setProcessingMoveOut(true);
    try {
      await apiFetch(`/api/tenants/${tenant.id}/move-out`, {
        method: 'POST',
        body: JSON.stringify({
          leaveDate,
          depositDeductions: deductions,
          depositStatus: settlement.suggestedStatus,
          depositSettlementNote: note,
        }),
      });
      showToast(`${tenant.name} moved out and bed released.`);
      setMoveOutOpen(false);
      await loadDetail();
    } catch (err: any) {
      showToast(err.message || 'Move-out failed', 'error');
    } finally {
      setProcessingMoveOut(false);
    }
  };

  const openInvoicePayModal = (inv: TenantDetailResponse['invoices'][number]) => {
    const remaining = inv.balanceDue ?? Math.max(0, inv.amount - inv.paidAmount);
    setPayInvoiceTarget({
      id: inv.id,
      invoiceNumber: inv.invoiceNumber,
      periodLabel: formatMonthYear(inv.periodMonth, inv.periodYear),
      amount: inv.amount,
      paidAmount: inv.paidAmount,
      balanceDue: remaining,
    });
  };

  const handleConfirmInvoicePayment = async (payload: RecordPaymentSubmitPayload) => {
    if (savingPayment) return;
    setSavingPayment(true);
    try {
      const res =
        payload.useFifo && payload.tenantId
          ? await apiFetch<{ whatsappReceipt?: WhatsappReceiptInfo }>(
              `/api/billing/tenants/${payload.tenantId}/payments`,
              {
                method: 'POST',
                body: JSON.stringify({
                  amount: payload.amount,
                  method: payload.method,
                  reference: payload.reference,
                  paidAt: payload.paidAt,
                  notes: payload.notes,
                  idempotencyKey: payload.idempotencyKey,
                  sendWhatsappReceipt: payload.sendWhatsappReceipt,
                }),
              }
            )
          : await apiFetch<{ whatsappReceipt?: WhatsappReceiptInfo }>('/api/billing/payments', {
              method: 'POST',
              body: JSON.stringify({
                invoiceId: payload.invoiceId,
                amount: payload.amount,
                method: payload.method,
                reference: payload.reference,
                paidAt: payload.paidAt,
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
        `Payment of ${formatINR(payload.amount)} recorded · ${receiptNote}`,
        receipt?.status === 'FAILED' ? 'error' : 'success'
      );
      setPayInvoiceTarget(null);
      await loadDetail();
    } catch (err: any) {
      showToast(err.message || 'Could not record payment', 'error');
    } finally {
      setSavingPayment(false);
    }
  };

  const handleRetryPaymentReceipt = async (paymentId: number) => {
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
        showToast('WhatsApp payment receipt queued.');
      }
      await loadDetail();
    } catch (err: any) {
      showToast(err.message || 'Could not retry WhatsApp receipt', 'error');
    } finally {
      setRetryingReceiptId(null);
    }
  };

  return (
    <DashboardLayout
      title={formatTitleCase(tenant.name)}
      breadcrumb={`Home / Students / ${formatTitleCase(tenant.name)}`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/dashboard/tenants"
            className="inline-flex min-h-[40px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back</span>
          </Link>
          <button
            type="button"
            onClick={openEditModal}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Pencil className="h-3.5 w-3.5" />
            <span>Edit Student</span>
          </button>
          {tenant.status !== 'LEFT' && tenant.recordSource !== 'HISTORICAL_IMPORT' && (
            <button
              type="button"
              onClick={() =>
                setWhatsappTarget({
                  tenantId: tenant.id,
                  tenantName: tenant.name,
                  phone: tenant.phone,
                  whatsappOptedOut: Boolean(tenant.whatsappNotificationOptOutAt),
                  defaultType: 'RENT_REMINDER',
                })
              }
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <MessageCircle className="h-3.5 w-3.5 text-[#065F46] dark:text-emerald-400" />
              <span>Send WhatsApp</span>
            </button>
          )}
          {tenant.status !== 'LEFT' && tenant.recordSource !== 'HISTORICAL_IMPORT' && (
            <button
              type="button"
              onClick={() => void openTransfer()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <MoveRight className="h-3.5 w-3.5" />
              <span>Shift / Swap Bed</span>
            </button>
          )}
          {tenant.status !== 'LEFT' && tenant.recordSource !== 'HISTORICAL_IMPORT' && (
            <button
              type="button"
              onClick={() => setMoveOutOpen(true)}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-[#065F46] dark:hover:bg-[#064E3B]"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Move-Out &amp; Settle Deposit</span>
            </button>
          )}
        </div>
      }
    >
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Profile Card */}
        <div className="min-w-0 space-y-6 lg:col-span-4">
          <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between">
              <div>
                <h2 className="font-display text-lg font-semibold">{formatTitleCase(tenant.name)}</h2>
                <p className="text-xs text-slate-500">
                  {tenant.occupation} {tenant.companyOrCollege ? `· ${tenant.companyOrCollege}` : ''}
                </p>
              </div>
              <span
                className={`text-xs font-semibold ${
                  tenant.status === 'ACTIVE'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : tenant.status === 'NOTICE'
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {formatTenantStatus(tenant.status)}
              </span>
            </div>

            <dl className="mt-5 space-y-3 border-t border-slate-100 pt-4 text-xs dark:border-slate-800">
              <div className="flex justify-between gap-3">
                <dt className="shrink-0 text-slate-500">Property</dt>
                <dd className="min-w-0 text-right font-medium">{property?.name}</dd>
              </div>
              {tenant.recordSource === 'HISTORICAL_IMPORT' && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                  <strong>Historical Logbook Stay:</strong> Preserved for records only. Does not occupy a bed, trigger
                  invoices, or receive notifications.
                </div>
              )}
              <div className="flex justify-between gap-3">
                <dt className="shrink-0 text-slate-500">Room / Bed</dt>
                <dd className="min-w-0 text-right font-mono font-semibold">
                  {tenant.recordSource === 'HISTORICAL_IMPORT'
                    ? [
                        tenant.historicalRoomNumber ? `Room ${tenant.historicalRoomNumber}` : null,
                        tenant.historicalBedLabel ? tenant.historicalBedLabel : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Not specified (Historical)'
                    : `${room ? `Room ${room.roomNumber} (${room.isAc ? 'AC' : 'Non-AC'}) · ` : ''}${bed ? formatBedLabel(bed.bedLabel) : 'Unassigned'}`}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="shrink-0 text-slate-500">Mobile</dt>
                <dd className="font-mono">{tenant.phone ? formatIndianPhone(tenant.phone) : 'Not provided'}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="shrink-0 text-slate-500">Email</dt>
                <dd className="min-w-0 truncate text-right font-mono">{tenant.email || 'Not provided'}</dd>
              </div>
              {tenant.dateOfBirth && (
                <div className="flex justify-between gap-3">
                  <dt className="shrink-0 text-slate-500">Date of Birth</dt>
                  <dd>{formatDateIN(tenant.dateOfBirth)}</dd>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <dt className="shrink-0 text-slate-500">Join Date</dt>
                <dd>{formatDateIN(tenant.joinDate)}</dd>
              </div>
              {tenant.leaveDate && (
                <div className="flex justify-between gap-3">
                  <dt className="shrink-0 text-slate-500">Leave Date</dt>
                  <dd>{formatDateIN(tenant.leaveDate)}</dd>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <dt className="shrink-0 text-slate-500">Monthly Rent</dt>
                <dd className="font-mono font-semibold tabular-nums">
                  {tenant.monthlyRent !== null && tenant.monthlyRent !== undefined
                    ? formatINR(tenant.monthlyRent)
                    : 'Not recorded'}
                </dd>
              </div>
              {tenant.historicalPaymentNotes && (
                <div>
                  <dt className="text-slate-500">Historical Payment Notes</dt>
                  <dd className="mt-0.5 whitespace-pre-wrap text-slate-800 dark:text-slate-200">
                    {tenant.historicalPaymentNotes}
                  </dd>
                </div>
              )}
              {tenant.notes && (
                <div>
                  <dt className="text-slate-500">Stay Notes</dt>
                  <dd className="mt-0.5 whitespace-pre-wrap text-slate-800 dark:text-slate-200">
                    {tenant.notes}
                  </dd>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <dt className="shrink-0 text-slate-500">Security Deposit</dt>
                <dd className="text-right font-mono font-semibold tabular-nums">
                  {formatINR(tenant.securityDeposit)} ({tenant.depositStatus})
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="shrink-0 text-slate-500">Pending Dues</dt>
                <dd
                  className={`font-mono font-semibold tabular-nums ${
                    unpaidBalance > 0
                      ? 'text-red-600 dark:text-red-400'
                      : invoices.length === 0
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {unpaidBalance > 0
                    ? formatINR(unpaidBalance)
                    : invoices.length === 0
                      ? 'Unpaid (No bill)'
                      : '₹0 (Paid)'}
                </dd>
              </div>
              {data.dueBreakdown && (
                <div className="pt-1">
                  <DueSplitBadges
                    dueBreakdown={data.dueBreakdown}
                    fallbackTotalDue={unpaidBalance}
                    showZeroPast
                    onRecordPayment={(invId) => {
                      const targetInv =
                        invoices.find((i) => i.id === invId) ??
                        invoices.find((i) => (i.balanceDue ?? Math.max(0, i.amount - i.paidAmount)) > 0);
                      if (targetInv) openInvoicePayModal(targetInv);
                    }}
                  />
                </div>
              )}
            </dl>
          </div>

          <div className="pg-card-static p-5">
            <h3 className="font-display text-sm font-semibold">KYC &amp; Emergency Contact</h3>
            <dl className="mt-3 space-y-2.5 text-xs">
              <div>
                <dt className="text-slate-500">ID Document</dt>
                <dd className="mt-0.5 font-medium">
                  {tenant.idNumberMasked ? `${tenant.idType} · ${tenant.idNumberMasked}` : 'Not provided yet'}
                </dd>
                <dd className="mt-1 flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 font-semibold ${
                      tenant.kycVerifiedStatus === 'VERIFIED'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : tenant.kycVerifiedStatus === 'REJECTED'
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>{getKycStatusLabel(tenant.kycVerifiedStatus)}</span>
                  </span>
                </dd>
                {tenant.idDocumentUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      downloadAuthorizedFile(tenant.idDocumentUrl!, `${tenant.name}-kyc`).catch((e) =>
                        showToast(e.message || 'Could not open KYC document', 'error')
                      )
                    }
                    className="mt-1 inline-flex items-center gap-1 text-[#065F46] hover:underline dark:text-emerald-400"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    <span>Open Private KYC Document</span>
                  </button>
                )}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {tenant.kycVerifiedStatus !== 'VERIFIED' && (
                    <button
                      type="button"
                      disabled={kycUpdating}
                      onClick={() => handleKycStatusChange('VERIFIED')}
                      className="rounded-lg bg-[#065F46] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
                    >
                      Mark Verified
                    </button>
                  )}
                  {tenant.kycVerifiedStatus !== 'REJECTED' && (
                    <button
                      type="button"
                      disabled={kycUpdating}
                      onClick={() => handleKycStatusChange('REJECTED')}
                      className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      Request Re-upload
                    </button>
                  )}
                  {tenant.kycVerifiedStatus === 'VERIFIED' && (
                    <button
                      type="button"
                      disabled={kycUpdating}
                      onClick={() => handleKycStatusChange('PENDING')}
                      className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      Unlock KYC
                    </button>
                  )}
                </div>
              </div>
              <div>
                <dt className="text-slate-500">Permanent Address</dt>
                <dd className="mt-0.5">{tenant.permanentAddress || 'Not provided yet'}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Emergency Contact</dt>
                <dd className="mt-0.5">
                  {tenant.emergencyContactName || tenant.emergencyContactPhone
                    ? `${tenant.emergencyContactName || 'Contact'}${
                        tenant.emergencyContactRelation ? ` (${tenant.emergencyContactRelation})` : ''
                      }${tenant.emergencyContactPhone ? ` · ${formatIndianPhone(tenant.emergencyContactPhone)}` : ''}`
                    : 'Not provided yet'}
                </dd>
              </div>
            </dl>
          </div>

          {/* Student Portal Account Link Card */}
          {tenant.recordSource !== 'HISTORICAL_IMPORT' && (
          <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Link2 className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
                <h3 className="font-display text-sm font-semibold">Student Portal Account Link</h3>
              </div>
              <span className="text-xs font-semibold text-[#065F46] dark:text-emerald-400">
                {formatAccountLinkStatus(tenant.accountLinkStatus)}
              </span>
            </div>

            <div className="mt-3 space-y-3 text-xs">
              <p className="text-slate-600 dark:text-slate-400">
                {tenant.userId
                  ? `Linked to a student portal account${tenant.linkedAt ? ` on ${formatDateIN(tenant.linkedAt)}` : ''}.`
                  : tenant.phone || tenant.email
                    ? `Send a 24-hour portal activation link via ${
                        inviteChannel === 'WHATSAPP'
                          ? `WhatsApp (${tenant.phone || 'add mobile'})`
                          : inviteChannel === 'EMAIL'
                            ? `Email (${tenant.email || 'add email'})`
                            : 'WhatsApp & Email'
                      }. Students can activate with a password or Continue with Google.`
                    : 'Add a mobile number or email address to this resident record before sending a portal invitation.'}
              </p>
              {!isOwner && tenant.userId ? (
                <p className="text-slate-500 dark:text-slate-400">
                  Only the hostel owner can unlink linked student accounts.
                </p>
              ) : tenant.userId ? (
                <button
                  type="button"
                  disabled={decidingLink}
                  onClick={handleUnlinkTenant}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950/30"
                >
                  <Unlink className="h-3.5 w-3.5" />
                  <span>{decidingLink ? 'Unlinking...' : 'Unlink Student Account'}</span>
                </button>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { id: 'WHATSAPP', label: 'WhatsApp' },
                        { id: 'EMAIL', label: 'Email' },
                        { id: 'BOTH', label: 'Both' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setInviteChannel(opt.id)}
                        className={`min-h-[30px] rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                          inviteChannel === opt.id
                            ? 'bg-[#065F46] text-white'
                            : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={
                        invitingTenant ||
                        tenant.status === 'LEFT' ||
                        (inviteChannel === 'WHATSAPP' && !tenant.phone) ||
                        (inviteChannel === 'EMAIL' && !tenant.email) ||
                        (inviteChannel === 'BOTH' && !tenant.phone && !tenant.email)
                      }
                      onClick={handleInviteTenant}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#065F46] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
                    >
                      {invitingTenant ? 'Sending...' : 'Create / Send Invite Link'}
                    </button>
                    {inviteChannel === 'EMAIL' && !tenant.email && (
                      <button
                        type="button"
                        onClick={openEditModal}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        <span>Add Email</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
              {invitationUrl && (
                <div className="space-y-2 rounded-lg border border-teal-200 bg-emerald-50 p-3 dark:border-teal-900/60 dark:bg-teal-950/30">
                  <div className="flex gap-2">
                    <input readOnly value={invitationUrl} aria-label="Invitation link" className="min-w-0 flex-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-950" />
                    <button
                      type="button"
                      aria-label="Copy invitation link"
                      onClick={handleCopyInvitationUrl}
                      className="rounded border border-slate-200 px-2 dark:border-slate-700"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {whatsappShareUrl && (
                    <a
                      href={whatsappShareUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[34px] w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-white px-3 py-1 text-[11px] font-semibold text-[#065F46] hover:bg-emerald-50 dark:border-emerald-500/30 dark:bg-slate-900 dark:text-emerald-300"
                    >
                      <span>Share on WhatsApp</span>
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>
          )}
        </div>

        {/* Invoices, Move-Out Requests, Payments & Complaints */}
        <div className="min-w-0 space-y-6 lg:col-span-8">
          {moveOutRequests.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h3 className="font-display text-sm font-semibold">Student Move-Out Requests</h3>
              <div className="mt-3 space-y-3">
                {moveOutRequests.map((req) => (
                  <div
                    key={req.id}
                    className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs sm:flex-row sm:items-center dark:border-slate-800 dark:bg-slate-950"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-900 dark:text-white">
                          Expected Leave: {formatDateIN(req.requestedLeaveDate)}
                        </span>
                        <span className="font-semibold text-amber-700 dark:text-amber-400">
                          · {getMoveOutRequestLabel(req.status)}
                        </span>
                      </div>
                      <p className="text-slate-600 dark:text-slate-400">
                        Reason: {req.reason}
                        {req.notes ? ` — ${req.notes}` : ''}
                      </p>
                      {req.ownerNote && (
                        <p className="text-slate-500 dark:text-slate-400">Management Note: {req.ownerNote}</p>
                      )}
                    </div>
                    {(req.status === 'SUBMITTED' || req.status === 'UNDER_REVIEW') && tenant.status !== 'LEFT' && (
                      <div className="flex shrink-0 flex-wrap gap-2">
                        {req.status === 'SUBMITTED' && (
                          <button
                            type="button"
                            disabled={reviewingReqId === req.id}
                            onClick={() => handleMoveOutReview(req.id, 'UNDER_REVIEW')}
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                          >
                            Mark Under Review
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={reviewingReqId === req.id}
                          onClick={() => handleMoveOutReview(req.id, 'REJECTED')}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-red-600 hover:bg-red-50 dark:border-slate-700 dark:bg-slate-900 dark:text-red-400"
                        >
                          Reject
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setLeaveDate(req.requestedLeaveDate);
                            setMoveOutOpen(true);
                          }}
                          className="rounded-lg bg-[#065F46] px-3 py-1.5 font-semibold text-white hover:bg-[#064E3B]"
                        >
                          Approve &amp; Settle Move-Out
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
              <h3 className="font-display text-base font-semibold">Invoice &amp; Payment History</h3>
              {tenant.recordSource !== 'HISTORICAL_IMPORT' && (() => {
                const now = new Date();
                const currentYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
                const prevYm = addMonthsToYearMonth(currentYm, -1);
                const joinYm = String(tenant.joinDate || currentYm).slice(0, 7);
                const existingYms = new Set(invoices.map((i) => formatYearMonth(i.periodYear, i.periodMonth)));
                const available = listYearMonthsRange(joinYm, prevYm).filter((m) => !existingYms.has(m));
                if (available.length === 0) return null;
                return (
                  <button
                    type="button"
                    onClick={() => {
                      setPastDueMonth(available[available.length - 1]!);
                      setPastDueAmount(tenant.monthlyRent ?? 6000);
                      setPastDueNote('');
                      setAddPastDueOpen(true);
                    }}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-orange-500/40 bg-orange-500/10 px-3 py-1.5 text-xs font-semibold text-orange-800 hover:bg-orange-500/20 dark:border-orange-500/40 dark:text-orange-300"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add Past Due</span>
                  </button>
                );
              })()}
            </div>
            {invoices.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No rent invoices generated yet.
              </div>
            ) : (
              <>
                <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
                  {invoices.map((inv) => {
                    const balance = inv.balanceDue ?? Math.max(0, inv.amount - inv.paidAmount);
                    return (
                      <div key={inv.id} className="space-y-2 p-4 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="font-mono font-semibold text-slate-900 dark:text-white">
                              {inv.invoiceNumber}
                            </p>
                            <p className="text-slate-500 dark:text-slate-400">
                              {formatMonthYear(inv.periodMonth, inv.periodYear)} · Due {formatDateIN(inv.dueDate)}
                            </p>
                            {inv.source === 'HISTORICAL_ARREAR' && (
                              <span className="mt-1 inline-flex rounded-full bg-orange-100 px-2 py-0.5 text-[10px] font-semibold text-orange-800 dark:bg-orange-950 dark:text-orange-200">
                                Past arrear
                              </span>
                            )}
                            {inv.originalRentAmount && inv.originalRentAmount > inv.amount && (
                              <p className="text-[10px] text-slate-500 dark:text-slate-400">
                                {formatINR(inv.amount)} remaining of {formatINR(inv.originalRentAmount)}
                              </p>
                            )}
                          </div>
                          <span
                            className={`font-semibold ${
                              inv.status === 'PAID'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : inv.status === 'OVERDUE'
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            {formatInvoiceStatus(inv.status)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <div className="flex gap-3 tabular-nums">
                            <span>
                              Billed: <strong className="font-mono">{formatINR(inv.amount)}</strong>
                            </span>
                            <span>
                              Paid: <strong className="font-mono text-emerald-700 dark:text-emerald-400">{formatINR(inv.paidAmount)}</strong>
                            </span>
                            <span>
                              Due: <strong className="font-mono text-red-600 dark:text-red-400">{formatINR(balance)}</strong>
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            {tenant.recordSource === 'HISTORICAL_IMPORT' ? (
                              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                Historical log
                              </span>
                            ) : (
                              <>
                                {balance > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => openInvoicePayModal(inv)}
                                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[#065F46] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#064E3B] whitespace-nowrap"
                                  >
                                    <IndianRupee className="h-3 w-3" />
                                    <span>Record Pay</span>
                                  </button>
                                )}
                                {inv.source === 'HISTORICAL_ARREAR' && inv.paidAmount === 0 && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditingPastDue({
                                          id: inv.id,
                                          label: formatMonthYear(inv.periodMonth, inv.periodYear),
                                          dueAmount: inv.amount,
                                          note: inv.notes || '',
                                        })
                                      }
                                      aria-label={`Edit past due ${inv.invoiceNumber}`}
                                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                                    >
                                      <Pencil className="h-3 w-3" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={deletingPastDueId === inv.id}
                                      onClick={async () => {
                                        setDeletingPastDueId(inv.id);
                                        try {
                                          await apiFetch(`/api/billing/past-dues/${inv.id}`, { method: 'DELETE' });
                                          showToast('Past due arrear removed');
                                          await loadDetail();
                                        } catch (err: any) {
                                          showToast(err.message || 'Could not remove past due', 'error');
                                        } finally {
                                          setDeletingPastDueId(null);
                                        }
                                      }}
                                      aria-label={`Remove past due ${inv.invoiceNumber}`}
                                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-rose-200 px-2 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-900/50 dark:text-rose-400"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                    </button>
                                  </>
                                )}
                                {inv.paidAmount > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      downloadAuthorizedFile(
                                        `/api/billing/invoices/${inv.id}/receipt.pdf`,
                                        `${inv.invoiceNumber}.pdf`
                                      ).catch((e) => showToast(e.message || 'Download failed', 'error'))
                                    }
                                    aria-label={`Download PDF receipt for ${inv.invoiceNumber}`}
                                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-[#065F46] hover:bg-slate-50 dark:border-slate-700 dark:text-emerald-400 dark:hover:bg-slate-800"
                                  >
                                    <Download className="h-3.5 w-3.5" />
                                    <span>PDF</span>
                                  </button>
                                ) : (
                                  <span className="text-[11px] text-slate-400">No receipt</span>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950">
                      <tr>
                        <th className="px-4 py-3">Invoice</th>
                        <th className="px-4 py-3">Period &amp; Due Date</th>
                        <th className="px-4 py-3 text-right">Billed</th>
                        <th className="px-4 py-3 text-right">Paid</th>
                        <th className="px-4 py-3 text-right">Balance</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {invoices.map((inv) => {
                        const balance = inv.balanceDue ?? Math.max(0, inv.amount - inv.paidAmount);
                        return (
                          <tr key={inv.id}>
                            <td className="px-4 py-3 font-mono text-xs font-semibold">{inv.invoiceNumber}</td>
                            <td className="px-4 py-3 text-xs">
                              <span>{formatMonthYear(inv.periodMonth, inv.periodYear)}</span>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                Due {formatDateIN(inv.dueDate)}
                              </p>
                            </td>
                            <td className="px-4 py-3 text-right font-mono tabular-nums">{formatINR(inv.amount)}</td>
                            <td className="px-4 py-3 text-right font-mono text-emerald-700 tabular-nums dark:text-emerald-400">
                              {formatINR(inv.paidAmount)}
                            </td>
                            <td
                              className={`px-4 py-3 text-right font-mono font-semibold tabular-nums ${
                                balance > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {formatINR(balance)}
                            </td>
                            <td
                              className={`px-4 py-3 text-xs font-semibold ${
                                inv.status === 'PAID'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : inv.status === 'OVERDUE'
                                    ? 'text-red-600 dark:text-red-400'
                                    : 'text-amber-700 dark:text-amber-400'
                              }`}
                            >
                              {formatInvoiceStatus(inv.status)}
                            </td>
                            <td className="px-4 py-3 text-right">
                              <div className="inline-flex items-center justify-end gap-2 whitespace-nowrap">
                                {tenant.recordSource === 'HISTORICAL_IMPORT' ? (
                                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                    Historical log
                                  </span>
                                ) : (
                                  <>
                                    {balance > 0 && (
                                      <button
                                        type="button"
                                        onClick={() => openInvoicePayModal(inv)}
                                        className="rounded-lg bg-[#065F46] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#064E3B] whitespace-nowrap"
                                      >
                                        Record Pay
                                      </button>
                                    )}
                                    {inv.source === 'HISTORICAL_ARREAR' && inv.paidAmount === 0 && (
                                      <>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setEditingPastDue({
                                              id: inv.id,
                                              label: formatMonthYear(inv.periodMonth, inv.periodYear),
                                              dueAmount: inv.amount,
                                              note: inv.notes || '',
                                            })
                                          }
                                          aria-label={`Edit past due ${inv.invoiceNumber}`}
                                          className="inline-flex items-center rounded-lg border border-slate-200 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                                        >
                                          <Pencil className="h-3 w-3" />
                                        </button>
                                        <button
                                          type="button"
                                          disabled={deletingPastDueId === inv.id}
                                          onClick={async () => {
                                            setDeletingPastDueId(inv.id);
                                            try {
                                              await apiFetch(`/api/billing/past-dues/${inv.id}`, { method: 'DELETE' });
                                              showToast('Past due arrear removed');
                                              await loadDetail();
                                            } catch (err: any) {
                                              showToast(err.message || 'Could not remove past due', 'error');
                                            } finally {
                                              setDeletingPastDueId(null);
                                            }
                                          }}
                                          aria-label={`Remove past due ${inv.invoiceNumber}`}
                                          className="inline-flex items-center rounded-lg border border-rose-200 px-2 py-1 text-xs text-rose-600 hover:bg-rose-50 dark:border-rose-900/50 dark:text-rose-400"
                                        >
                                          <Trash2 className="h-3 w-3" />
                                        </button>
                                      </>
                                    )}
                                    {inv.paidAmount > 0 ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          downloadAuthorizedFile(
                                            `/api/billing/invoices/${inv.id}/receipt.pdf`,
                                            `${inv.invoiceNumber}.pdf`
                                          ).catch((e) => showToast(e.message || 'Download failed', 'error'))
                                        }
                                        aria-label={`Download PDF receipt for ${inv.invoiceNumber}`}
                                        className="inline-flex items-center gap-1 text-xs font-medium text-[#065F46] hover:underline dark:text-emerald-400"
                                      >
                                        <Download className="h-3.5 w-3.5" />
                                        <span>PDF</span>
                                      </button>
                                    ) : (
                                      <span className="text-[11px] text-slate-400">No receipt</span>
                                    )}
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>

          <div className="grid gap-6 md:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h3 className="font-display text-sm font-semibold">Recorded Payments</h3>
              <div className="mt-3 space-y-2.5 text-xs">
                {payments.length === 0 ? (
                  <p className="text-slate-500">No payments recorded yet.</p>
                ) : (
                  payments.map((p) => (
                    <div key={p.id} className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2 dark:border-slate-800">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="font-medium">
                            {p.method === 'UNKNOWN' ? 'Method not recorded' : p.method} · {p.reference || 'N/A'}
                          </p>
                          {p.source === 'HISTORICAL_IMPORT' && (
                            <span className="inline-flex rounded-full border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                              Imported History
                            </span>
                          )}
                        </div>
                        <p className="text-slate-500">
                          {formatDateIN(p.paidAt)} ·{' '}
                          {p.isReversed
                            ? 'Reversed'
                            : p.approvalStatus === 'APPROVED'
                              ? 'Approved'
                              : p.approvalStatus === 'PENDING_APPROVAL'
                                ? 'Pending Check'
                                : 'Rejected'}
                        </p>
                        <WhatsappReceiptBadge
                          receipt={p.whatsappReceipt}
                          isReversed={p.isReversed}
                          retrying={retryingReceiptId === p.id}
                          onRetry={() => void handleRetryPaymentReceipt(p.id)}
                        />
                        {p.screenshotUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewPaymentProof({
                                url: p.screenshotUrl!,
                                amount: p.amount,
                                reference: p.reference,
                                paidAt: p.paidAt,
                              })
                            }
                            className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-[#065F46] hover:underline dark:text-emerald-400"
                          >
                            <Eye className="h-3 w-3" aria-hidden="true" />
                            <span>View Screenshot</span>
                          </button>
                        )}
                      </div>
                      <span className="font-mono font-semibold tabular-nums">{formatINR(p.amount)}</span>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h3 className="font-display text-sm font-semibold">Complaints Raised</h3>
              <div className="mt-3 space-y-2.5 text-xs">
                {complaints.length === 0 ? (
                  <p className="text-slate-500">No complaints logged.</p>
                ) : (
                  complaints.map((c) => (
                    <div key={c.id} className="border-b border-slate-100 pb-2 dark:border-slate-800">
                      <p className="font-medium">{c.title}</p>
                      <p className="text-slate-500">
                        {formatComplaintCategory(c.category)} · {formatPriorityLabel(c.priority)} ·{' '}
                        {formatComplaintStatus(c.status)}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {transferOpen && bed && room ? (
        <ShiftOrSwapBedModal
          open
          onClose={() => setTransferOpen(false)}
          sourcePropertyId={tenant.propertyId}
          allProperties={transferProperties.length > 0 ? transferProperties : property ? [property] : []}
          currentRoom={{
            id: room.id,
            roomNumber: room.roomNumber,
            isAc: room.isAc,
            rentPerBed: tenant.monthlyRent ?? 6000,
          }}
          currentBed={{
            id: bed.id,
            bedLabel: bed.bedLabel,
            effectiveRent: tenant.monthlyRent ?? 6000,
          }}
          sourceTenant={{
            id: tenant.id,
            name: tenant.name,
            monthlyRent: tenant.monthlyRent,
          }}
          onCompleted={loadDetail}
        />
      ) : transferOpen ? (
        <AccessibleModal
          open
          busy={transferBusy}
          onClose={() => setTransferOpen(false)}
          ariaLabel="Transfer Bed / Property"
        >
          <form
            onSubmit={handleTransferSubmit}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between pb-4">
              <h3 className="font-display text-lg font-semibold">Transfer Bed / Property</h3>
              <button type="button" onClick={() => setTransferOpen(false)} aria-label="Close transfer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              The tenant and financial record IDs stay unchanged. Existing invoices and payments remain assigned to the property where they were created.
            </p>
            <label className="block text-xs font-medium">
              Destination property
              <Select
                required
                value={transferPropertyId}
                onChange={(event) => {
                  const propertyId = Number(event.target.value);
                  setTransferPropertyId(event.target.value);
                  setTransferBedId('');
                  if (Number.isSafeInteger(propertyId) && propertyId > 0) void loadTransferBeds(propertyId);
                }}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                {transferProperties.map((property) => (
                  <option key={property.id} value={property.id}>{property.name}</option>
                ))}
              </Select>
            </label>
            <div className="mt-4">
              <span className="block text-xs font-medium">Available destination bed *</span>
              {(() => {
                const chosenBed = transferSetupBeds.find((b) => String(b.id) === transferBedId);
                const vacantCount = transferSetupBeds.filter((b) => b.status === 'VACANT').length;
                return (
                  <button
                    type="button"
                    disabled={transferBedsLoading || vacantCount === 0}
                    onClick={() => setTransferBedPickerOpen(true)}
                    className="mt-1.5 flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-left text-sm transition-colors hover:border-emerald-500 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950"
                  >
                    <span className="truncate font-medium text-slate-900 dark:text-white">
                      {transferBedsLoading
                        ? 'Loading floors & rooms...'
                        : chosenBed
                          ? `${formatShortOrdinalFloor(chosenBed.floorNumber, chosenBed.floorName)} · Room ${chosenBed.roomNumber} · ${chosenBed.bedLabel}`
                          : vacantCount === 0
                            ? 'No vacant beds available'
                            : `Choose Floor, Room & Bed (${vacantCount} free)`}
                    </span>
                    <Search className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  </button>
                );
              })()}
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTransferOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={transferBusy || transferBedsLoading || !transferBedId}
                className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white disabled:opacity-60"
              >
                {transferBusy ? 'Transferring...' : 'Confirm transfer'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      ) : null}

      <BedPickerModal
        open={transferBedPickerOpen}
        beds={transferSetupBeds}
        selectedBedId={transferBedId ? Number(transferBedId) : undefined}
        takenBedToStudentLabel={new Map()}
        copy={transferPickerCopy}
        onSelectBed={(picked) => {
          setTransferBedId(String(picked.id));
          setTransferBedPickerOpen(false);
        }}
        onClose={() => setTransferBedPickerOpen(false)}
      />

      {/* Move-Out & Deposit Settlement Modal */}
      {moveOutOpen && (
        <AccessibleModal
          open
          busy={processingMoveOut}
          onClose={() => setMoveOutOpen(false)}
          ariaLabel="Move-Out and Deposit Settlement"
        >
          <form
            onSubmit={handleMoveOutSubmit}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between pb-4">
              <h3 className="font-display text-lg font-semibold">Move-Out &amp; Deposit Settlement</h3>
              <button type="button" onClick={() => setMoveOutOpen(false)} aria-label="Close modal">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4">
              <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs dark:border-slate-800 dark:bg-slate-950">
                <div className="flex justify-between">
                  <span>Held Security Deposit</span>
                  <span className="font-mono font-semibold">{formatINR(settlement.grossDeposit)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Unpaid Rent Invoices</span>
                  <span className="font-mono text-red-600">- {formatINR(unpaidBalance)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Damage / Painting / Notice Deductions</span>
                  <span className="font-mono text-red-600">- {formatINR(deductions)}</span>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-2 text-sm font-bold dark:border-slate-800">
                  <span>{settlement.netRefundable > 0 ? 'Net Refundable to Tenant' : 'Net Payable by Tenant'}</span>
                  <span className="font-mono text-[#065F46] dark:text-emerald-400">
                    {formatINR(settlement.netRefundable || settlement.netPayableByTenant)}
                  </span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium">Vacating Date</label>
                <input
                  type="date"
                  required
                  value={leaveDate}
                  onChange={(e) => setLeaveDate(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Other Deductions (₹)</label>
                <input
                  type="number"
                  min={0}
                  value={deductions}
                  onChange={(e) => setDeductions(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Settlement Remarks</label>
                <textarea
                  rows={2}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMoveOutOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={processingMoveOut}
                className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
              >
                {processingMoveOut ? 'Finalizing...' : 'Confirm Move-Out & Vacate Bed'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* Edit Profile & KYC Modal */}
      {editOpen && (
        <AccessibleModal
          open
          busy={savingEdit}
          onClose={() => setEditOpen(false)}
          ariaLabel="Edit Resident Details and KYC"
        >
          <form
            onSubmit={handleEditSubmit}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between pb-4">
              <h3 className="font-display text-lg font-semibold">Edit Resident Details &amp; KYC</h3>
              <button type="button" onClick={() => setEditOpen(false)} aria-label="Close edit modal">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium">Full Name *</label>
                <input
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Mobile Number</label>
                <input
                  value={editForm.phone}
                  onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })}
                  placeholder="+91 98765 43210"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium">
                  Student Email {tenant.userId ? '(Unlink portal account before changing)' : '(Used for Portal Invite Link)'}
                </label>
                <input
                  type="email"
                  disabled={Boolean(tenant.userId)}
                  value={editForm.email}
                  onChange={(e) => setEditForm({ ...editForm, email: e.target.value })}
                  placeholder="student@example.com"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Monthly Rent (₹)</label>
                <input
                  type="number"
                  min={1000}
                  max={200000}
                  value={editForm.monthlyRent}
                  onChange={(e) => setEditForm({ ...editForm, monthlyRent: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Security Deposit (₹)</label>
                <input
                  type="number"
                  min={0}
                  max={500000}
                  value={editForm.securityDeposit}
                  onChange={(e) => setEditForm({ ...editForm, securityDeposit: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Date of Birth</label>
                <input
                  type="date"
                  value={editForm.dateOfBirth}
                  onChange={(e) => setEditForm({ ...editForm, dateOfBirth: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Occupation</label>
                <input
                  value={editForm.occupation}
                  onChange={(e) => setEditForm({ ...editForm, occupation: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium">Company / College</label>
                <input
                  value={editForm.companyOrCollege}
                  onChange={(e) => setEditForm({ ...editForm, companyOrCollege: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">ID Document Type</label>
                <Select
                  value={editForm.idType}
                  onChange={(e) => setEditForm({ ...editForm, idType: e.target.value as any })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="Aadhaar">Aadhaar Card</option>
                  <option value="PAN">PAN Card</option>
                  <option value="Passport">Passport</option>
                  <option value="Driving License">Driving License</option>
                  <option value="College ID">College ID</option>
                </Select>
              </div>
              <div>
                <label className="block text-xs font-medium">Masked ID Number</label>
                <input
                  value={editForm.idNumberMasked}
                  onChange={(e) => setEditForm({ ...editForm, idNumberMasked: e.target.value })}
                  placeholder={editForm.idType === 'Aadhaar' ? 'XXXX-XXXX-4512' : 'Optional ID reference'}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium">Permanent Address</label>
                <input
                  value={editForm.permanentAddress}
                  onChange={(e) => setEditForm({ ...editForm, permanentAddress: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Emergency Contact Name</label>
                <input
                  value={editForm.emergencyContactName}
                  onChange={(e) => setEditForm({ ...editForm, emergencyContactName: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Relationship</label>
                <input
                  value={editForm.emergencyContactRelation}
                  onChange={(e) => setEditForm({ ...editForm, emergencyContactRelation: e.target.value })}
                  placeholder="Father / Mother / Guardian"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium">Emergency Contact Phone</label>
                <input
                  value={editForm.emergencyContactPhone}
                  onChange={(e) => setEditForm({ ...editForm, emergencyContactPhone: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
              >
                {savingEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* Record Payment Modal */}
      {payInvoiceTarget && (
        <RecordPaymentModal
          target={{
            invoiceId: payInvoiceTarget.id,
            tenantId: tenant.id,
            invoiceNumber: payInvoiceTarget.invoiceNumber,
            tenantName: tenant.name,
            roomNumber: room?.roomNumber,
            bedLabel: bed?.bedLabel,
            periodLabel: payInvoiceTarget.periodLabel,
            totalAmount: payInvoiceTarget.amount,
            paidAmount: payInvoiceTarget.paidAmount,
            balanceDue: payInvoiceTarget.balanceDue,
            tenantPhone: tenant.phone ?? undefined,
            whatsappNotificationConsent: tenant.whatsappNotificationConsent,
            whatsappOptedOut: Boolean(tenant.whatsappNotificationOptOutAt),
          }}
          openInvoicesForTenant={invoices
            .map((inv) => {
              const bal = inv.balanceDue ?? Math.max(0, inv.amount - inv.paidAmount);
              return {
                invoiceId: inv.id,
                tenantId: tenant.id,
                invoiceNumber: inv.invoiceNumber,
                tenantName: tenant.name,
                roomNumber: room?.roomNumber,
                bedLabel: bed?.bedLabel,
                periodLabel: formatMonthYear(inv.periodMonth, inv.periodYear),
                periodYear: inv.periodYear,
                periodMonth: inv.periodMonth,
                totalAmount: inv.amount,
                paidAmount: inv.paidAmount,
                balanceDue: bal,
                tenantPhone: tenant.phone ?? undefined,
              };
            })
            .filter((i) => i.balanceDue > 0)}
          busy={savingPayment}
          onClose={() => setPayInvoiceTarget(null)}
          onConfirm={handleConfirmInvoicePayment}
        />
      )}

      {/* Add Past Due Arrear Modal */}
      {addPastDueOpen && (() => {
        const now = new Date();
        const currentYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        const prevYm = addMonthsToYearMonth(currentYm, -1);
        const joinYm = String(tenant.joinDate || currentYm).slice(0, 7);
        const existingYms = new Set(invoices.map((i) => formatYearMonth(i.periodYear, i.periodMonth)));
        const availableMonths = listYearMonthsRange(joinYm, prevYm).filter((m) => !existingYms.has(m));
        return (
          <AccessibleModal open busy={savingPastDue} onClose={() => setAddPastDueOpen(false)} ariaLabel="Add Past Due">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (savingPastDue) return;
                setSavingPastDue(true);
                try {
                  await apiFetch(`/api/billing/tenants/${tenant.id}/past-dues`, {
                    method: 'POST',
                    body: JSON.stringify({
                      periodMonth: pastDueMonth,
                      dueAmount: Math.round(pastDueAmount),
                      originalRentAmount: tenant.monthlyRent ?? undefined,
                      note: pastDueNote.trim() || undefined,
                    }),
                  });
                  showToast(`Added past due for ${formatYearMonthLabel(pastDueMonth)} (no alerts sent)`);
                  setAddPastDueOpen(false);
                  await loadDetail();
                } catch (err: any) {
                  showToast(err.message || 'Could not add past due', 'error');
                } finally {
                  setSavingPastDue(false);
                }
              }}
              className="pg-modal-panel w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-white/10 dark:bg-[#0B1220]"
            >
              <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-white/10">
                <h3 className="font-display text-base font-semibold">Add Forgotten Past-Month Due</h3>
                <button type="button" onClick={() => setAddPastDueOpen(false)} className="p-1 text-slate-400">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Month</label>
                <Select
                  value={pastDueMonth}
                  onChange={(e) => setPastDueMonth(e.target.value)}
                  className="mt-1 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  {[...availableMonths].reverse().map((m) => (
                    <option key={m} value={m}>{formatYearMonthLabel(m)}</option>
                  ))}
                </Select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Unpaid Amount (₹)</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={pastDueAmount || ''}
                  onChange={(e) => setPastDueAmount(Number(e.target.value) || 0)}
                  className="mt-1 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Note (optional)</label>
                <input
                  type="text"
                  maxLength={240}
                  value={pastDueNote}
                  onChange={(e) => setPastDueNote(e.target.value)}
                  placeholder="e.g., Partial balance from physical register"
                  className="mt-1 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <p className="rounded-lg bg-slate-50 p-2.5 text-[11px] text-slate-600 dark:bg-slate-950 dark:text-slate-400">
                Creates an overdue arrear entry for {pastDueMonth ? formatYearMonthLabel(pastDueMonth) : ''} without triggering any WhatsApp or email alerts.
              </p>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setAddPastDueOpen(false)} className="pg-btn-secondary min-h-10 px-4 text-xs">
                  Cancel
                </button>
                <button type="submit" disabled={savingPastDue || !pastDueMonth} className="pg-btn-primary min-h-10 px-4 text-xs">
                  {savingPastDue ? 'Saving...' : 'Save Past Due'}
                </button>
              </div>
            </form>
          </AccessibleModal>
        );
      })()}

      {/* Edit Past Due Modal */}
      {editingPastDue && (
        <AccessibleModal open busy={savingPastDue} onClose={() => setEditingPastDue(null)} ariaLabel="Edit Past Due">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (savingPastDue) return;
              setSavingPastDue(true);
              try {
                await apiFetch(`/api/billing/past-dues/${editingPastDue.id}`, {
                  method: 'PATCH',
                  body: JSON.stringify({
                    dueAmount: Math.round(editingPastDue.dueAmount),
                    note: editingPastDue.note.trim() || null,
                  }),
                });
                showToast('Past due updated');
                setEditingPastDue(null);
                await loadDetail();
              } catch (err: any) {
                showToast(err.message || 'Could not update past due', 'error');
              } finally {
                setSavingPastDue(false);
              }
            }}
            className="pg-modal-panel w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-white/10 dark:bg-[#0B1220]"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-white/10">
              <h3 className="font-display text-base font-semibold">Edit Past Due · {editingPastDue.label}</h3>
              <button type="button" onClick={() => setEditingPastDue(null)} className="p-1 text-slate-400">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Unpaid Amount (₹)</label>
              <input
                type="number"
                min={1}
                required
                value={editingPastDue.dueAmount || ''}
                onChange={(e) => setEditingPastDue((prev) => prev ? { ...prev, dueAmount: Number(e.target.value) || 0 } : prev)}
                className="mt-1 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Note</label>
              <input
                type="text"
                maxLength={240}
                value={editingPastDue.note}
                onChange={(e) => setEditingPastDue((prev) => prev ? { ...prev, note: e.target.value } : prev)}
                className="mt-1 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditingPastDue(null)} className="pg-btn-secondary min-h-10 px-4 text-xs">
                Cancel
              </button>
              <button type="submit" disabled={savingPastDue} className="pg-btn-primary min-h-10 px-4 text-xs">
                {savingPastDue ? 'Saving...' : 'Save'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}
      {whatsappTarget && (
        <SendManualWhatsappModal
          target={whatsappTarget}
          onClose={() => setWhatsappTarget(null)}
          onSent={() => void loadDetail()}
        />
      )}
      {previewPaymentProof && (
        <AccessibleModal
          open
          onClose={() => setPreviewPaymentProof(null)}
          ariaLabel="Uploaded Payment Proof Screenshot"
          className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-950/75 p-0 backdrop-blur-md sm:items-center sm:p-4"
        >
          <div className="pg-modal-panel max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-slate-200 bg-white p-5 shadow-2xl sm:rounded-2xl dark:border-white/10 dark:bg-[#0B1220]">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3 dark:border-white/10">
              <div>
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  Uploaded Payment Screenshot
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  {formatTitleCase(tenant.name)} ·{' '}
                  <span className="font-mono font-semibold text-slate-900 dark:text-white">
                    {formatINR(previewPaymentProof.amount)}
                  </span>
                  {previewPaymentProof.reference ? ` · UTR ${previewPaymentProof.reference}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewPaymentProof(null)}
                aria-label="Close screenshot preview"
                className="flex min-h-10 min-w-10 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 overflow-hidden rounded-xl border border-slate-200 bg-slate-950/5 p-2 dark:border-slate-800 dark:bg-slate-950/60">
              <AuthorizedImage
                src={previewPaymentProof.url}
                alt={`Payment proof from ${tenant.name}`}
                className="mx-auto max-h-[65dvh] w-full rounded-lg object-contain"
                fallback={
                  <p className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                    Could not load screenshot preview. Try downloading the image instead.
                  </p>
                }
              />
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() =>
                  downloadAuthorizedFile(
                    previewPaymentProof.url,
                    `payment-proof-${previewPaymentProof.reference || Date.now()}.png`
                  ).catch((e) => showToast(e.message || 'Download failed', 'error'))
                }
                className="pg-btn-secondary min-h-10 px-3.5 py-2 text-xs"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Download</span>
              </button>
              <button
                type="button"
                onClick={() => setPreviewPaymentProof(null)}
                className="pg-btn-primary min-h-10 px-4 py-2 text-xs"
              >
                Close
              </button>
            </div>
          </div>
        </AccessibleModal>
      )}
    </DashboardLayout>
  );
}
