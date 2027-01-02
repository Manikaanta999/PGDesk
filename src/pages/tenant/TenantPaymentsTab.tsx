import React, { useMemo, useRef, useState } from 'react';
import { AlertTriangle, Banknote, CheckCircle2, Copy, Download, ExternalLink, Eye, Landmark, Loader2, QrCode, ScanText, Smartphone, X } from 'lucide-react';
import { FileUploadField, type FileUploadFieldHandle } from '../../components/ui/FileUploadField';
import { AccessibleModal } from '../../components/ui/AccessibleModal';
import { DueSplitBadges } from '../../components/billing/DueSplitBadges';
import { AuthorizedImage } from '../../components/ui/AuthorizedImage';
import { DuplicateConflictBanner } from '../../components/ui/DuplicateConflictBanner';
import { EmptyState } from '../../components/ui/EmptyState';
import { UpiQrCode } from '../../components/billing/UpiQrCode';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { apiFetch, downloadAuthorizedFile } from '../../lib/api';
import { validateUpiTransactionReference } from '../../lib/billing';
import {
  buildUpiShortRemark,
  formatStudentConfirmationLabel,
} from '../../lib/paymentConfirmation';
import { type AmountConfidence, extractPaymentProofFromImageFile } from '../../lib/upiOcr';
import { createClientIdempotencyKey, type DuplicateConflictInfo, parseDuplicateConflict } from '../../lib/duplicateProtection';
import { formatDateIN, formatINR } from '../../lib/format';
import {
  buildUpiAppIntentUrls,
  resolveOrganizationPaymentMethods,
} from '../../lib/upiPayment';
import {
  formatPaymentApprovalLabel,
  formatStudentInvoiceStatus,
} from '../../lib/studentPortalHelpers';
import { TenantInvoiceRow, TenantOverviewResponse, TenantPaymentRow } from './types';

interface TenantPaymentsTabProps {
  data: TenantOverviewResponse;
  onRefresh: () => Promise<void>;
}

export function TenantPaymentsTab({ data, onRefresh }: TenantPaymentsTabProps) {
  const { tHeading } = useLanguage();
  const { showToast } = useToast();

  const [selectedInvoice, setSelectedInvoice] = useState<TenantInvoiceRow | null>(null);
  const [upiInv, setUpiInv] = useState<TenantInvoiceRow | null>(null);
  const [selectedMethodId, setSelectedMethodId] = useState<string>('');
  const [upiAmount, setUpiAmount] = useState(0);
  const [utrRef, setUtrRef] = useState('');
  const [upiNotes, setUpiNotes] = useState('');
  const [upiScreenshotUrl, setUpiScreenshotUrl] = useState('');
  const [uploadingScreenshot, setUploadingScreenshot] = useState(false);
  const [submittingUpi, setSubmittingUpi] = useState(false);
  const upiInFlightRef = useRef(false);
  const [ocrStatus, setOcrStatus] = useState<'idle' | 'scanning' | 'detected' | 'not_found'>('idle');
  const [ocrAutoFilled, setOcrAutoFilled] = useState(false);
  const [ocrAmount, setOcrAmount] = useState<number | null>(null);
  const [ocrAmountConfidence, setOcrAmountConfidence] = useState<AmountConfidence>('NONE');
  const [ocrRawCandidates, setOcrRawCandidates] = useState<number[]>([]);
  const ocrJobIdRef = useRef(0);
  const utrEditedManuallyRef = useRef(false);
  const [upiConflict, setUpiConflict] = useState<DuplicateConflictInfo | null>(null);
  const screenshotUploadRef = useRef<FileUploadFieldHandle | null>(null);
  const [upiIdempotencyKey, setUpiIdempotencyKey] = useState('');
  const [previewScreenshotUrl, setPreviewScreenshotUrl] = useState<string | null>(null);
  const [confirmingPaymentId, setConfirmingPaymentId] = useState<number | null>(null);
  const [disputeTarget, setDisputeTarget] = useState<TenantPaymentRow | null>(null);
  const [disputeReason, setDisputeReason] = useState('');
  const [submittingDispute, setSubmittingDispute] = useState(false);

  const paymentMethods = useMemo(
    () => resolveOrganizationPaymentMethods(data.organization, { activeOnly: true }),
    [data.organization]
  );

  const activePaymentMethod = useMemo(() => {
    if (paymentMethods.length === 0) return null;
    return (
      paymentMethods.find((m) => m.id === selectedMethodId) ??
      paymentMethods.find((m) => m.isDefault) ??
      paymentMethods[0]
    );
  }, [paymentMethods, selectedMethodId]);

  const effectiveQrAmount = useMemo(() => {
    if (!upiInv) return 0;
    const raw = Number.isFinite(upiAmount) ? Math.round(upiAmount) : upiInv.balanceDue;
    return Math.min(upiInv.balanceDue, Math.max(1, raw));
  }, [upiAmount, upiInv]);

  const intentUrls = useMemo(() => {
    if (!upiInv || !activePaymentMethod?.upiId) return null;
    const shortRemark = buildUpiShortRemark({
      roomNumber: data.room?.roomNumber,
      periodLabel: upiInv.periodLabel,
      invoiceNumber: upiInv.invoiceNumber,
    });
    return buildUpiAppIntentUrls({
      upiId: activePaymentMethod.upiId,
      payeeName: activePaymentMethod.payeeName || data.organization?.upiPayeeName || data.organization?.name,
      amount: effectiveQrAmount,
      note: shortRemark,
    });
  }, [upiInv, activePaymentMethod, data.organization, data.room?.roomNumber, effectiveQrAmount]);

  const openPayModal = (inv: TenantInvoiceRow) => {
    setUpiInv(inv);
    if (!selectedMethodId && paymentMethods.length > 0) {
      const def = paymentMethods.find((m) => m.isDefault) ?? paymentMethods[0];
      setSelectedMethodId(def.id);
    }
    setUpiAmount(inv.balanceDue);
    setUtrRef('');
    setUpiNotes('');
    setUpiScreenshotUrl('');
    setOcrStatus('idle');
    setOcrAutoFilled(false);
    setOcrAmount(null);
    setOcrAmountConfidence('NONE');
    setOcrRawCandidates([]);
    ocrJobIdRef.current += 1;
    utrEditedManuallyRef.current = false;
    setUpiConflict(null);
    setUpiIdempotencyKey(createClientIdempotencyKey(`tu-${inv.id}`));
  };

  const closePayModal = () => {
    if (submittingUpi) return;
    ocrJobIdRef.current += 1;
    screenshotUploadRef.current?.cancel();
    setUpiInv(null);
    setUpiScreenshotUrl('');
    setOcrStatus('idle');
    setOcrAutoFilled(false);
    setOcrAmount(null);
    setOcrAmountConfidence('NONE');
    setOcrRawCandidates([]);
    utrEditedManuallyRef.current = false;
  };

  const enteredRoundedAmount = Math.round(Number(upiAmount) || 0);
  const hasOcrAmountMismatch = Boolean(
    ocrAmount !== null &&
      ocrAmountConfidence !== 'NONE' &&
      Math.abs(ocrAmount - enteredRoundedAmount) >= 1 &&
      !(ocrAmountConfidence === 'LOW' && ocrRawCandidates.includes(enteredRoundedAmount))
  );

  const handleScreenshotSelected = async (file: File) => {
    const jobId = ++ocrJobIdRef.current;
    setOcrStatus('scanning');
    setOcrAmount(null);
    setOcrAmountConfidence('NONE');
    setOcrRawCandidates([]);
    const result = await extractPaymentProofFromImageFile(file);
    if (ocrJobIdRef.current !== jobId) return;

    setOcrRawCandidates(result.rawCandidates);
    if (result.amount !== null && result.amountConfidence !== 'NONE') {
      setOcrAmount(result.amount);
      setOcrAmountConfidence(result.amountConfidence);
    }

    const currentEntered = Math.round(Number(upiAmount) || 0);
    const detectedMismatch = Boolean(
      result.amount !== null &&
        result.amountConfidence !== 'NONE' &&
        Math.abs(result.amount - currentEntered) >= 1 &&
        !(result.amountConfidence === 'LOW' && result.rawCandidates.includes(currentEntered))
    );

    if (result.utr) {
      setOcrStatus('detected');
      setUtrRef((prev) => {
        if (!utrEditedManuallyRef.current || prev.length < 12) {
          setOcrAutoFilled(true);
          setUpiConflict(null);
          return result.utr!;
        }
        return prev;
      });
      if (detectedMismatch && result.amount !== null) {
        showToast(
          `Amount mismatch: Screenshot shows ${formatINR(result.amount)}, but you entered ${formatINR(currentEntered)}.`,
          'error'
        );
      } else {
        showToast(`12-digit UTR (${result.utr}) captured from screenshot. Please verify.`);
      }
    } else {
      setOcrStatus('not_found');
      if (detectedMismatch && result.amount !== null) {
        showToast(
          `Amount mismatch: Screenshot shows ${formatINR(result.amount)}, but you entered ${formatINR(currentEntered)}.`,
          'error'
        );
      }
    }
  };

  const handleCopyUpi = (vpa?: string | null) => {
    const targetVpa = vpa || activePaymentMethod?.upiId || data.organization?.upiId;
    if (!targetVpa) return;
    navigator.clipboard?.writeText(targetVpa).then(
      () => showToast('UPI ID copied to clipboard'),
      () => showToast(`UPI ID: ${targetVpa}`, 'info')
    );
  };

  const handleSubmitUpi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!upiInv || submittingUpi || uploadingScreenshot || upiInFlightRef.current) return;
    if (ocrStatus === 'scanning') {
      showToast('Please wait a moment while we verify the amount on your screenshot.', 'info');
      return;
    }
    const numericAmount = Math.round(Number(upiAmount));
    if (!Number.isFinite(numericAmount) || numericAmount < 1 || numericAmount > upiInv.balanceDue) {
      showToast(`Enter an amount between ₹1 and ${formatINR(upiInv.balanceDue)}.`, 'error');
      return;
    }
    if (!/^\d{12}$/.test(utrRef)) {
      showToast('Enter the exact 12-digit UPI UTR number (numbers only).', 'error');
      return;
    }
    const utrCheck = validateUpiTransactionReference(utrRef);
    if (!utrCheck.valid) {
      showToast(utrCheck.error || 'Enter a valid 12-digit UTR / UPI reference.', 'error');
      return;
    }
    if (!upiScreenshotUrl.trim()) {
      showToast('Please upload your UPI payment screenshot before submitting.', 'error');
      return;
    }
    if (hasOcrAmountMismatch && ocrAmount !== null) {
      showToast(
        `Amount mismatch: Screenshot shows ${formatINR(ocrAmount)}, but you entered ${formatINR(numericAmount)}.`,
        'error'
      );
      return;
    }
    upiInFlightRef.current = true;
    setSubmittingUpi(true);
    setUpiConflict(null);
    try {
      await apiFetch('/api/tenant/payments', {
        method: 'POST',
        body: JSON.stringify({
          invoiceId: upiInv.id,
          amount: numericAmount,
          reference: utrRef.trim(),
          screenshotUrl: upiScreenshotUrl || null,
          ...(ocrAmount !== null
            ? { ocrExtractedAmount: ocrAmount, ocrConfidence: ocrAmountConfidence }
            : { ocrExtractedAmount: null, ocrConfidence: 'NONE' }),
          notes: upiNotes.trim() || undefined,
          idempotencyKey: upiIdempotencyKey || undefined,
        }),
      });
      screenshotUploadRef.current?.markCommitted();
      showToast('Payment proof submitted. It stays pending until your hostel owner verifies it.');
      setUpiInv(null);
      setUtrRef('');
      setUpiNotes('');
      setUpiScreenshotUrl('');
      setUpiConflict(null);
      setUpiIdempotencyKey('');
      await onRefresh();
    } catch (err: any) {
      const parsed = parseDuplicateConflict(err);
      if (parsed) {
        setUpiConflict(parsed);
        setUpiIdempotencyKey(createClientIdempotencyKey(`tu-${upiInv.id}`));
      } else {
        showToast(err.message || 'Submission failed', 'error');
      }
    } finally {
      upiInFlightRef.current = false;
      setSubmittingUpi(false);
    }
  };

  const invoicePayments = (invoiceId: number): TenantPaymentRow[] =>
    data.payments.filter((p) => p.invoiceId === invoiceId);

  const unpaidInvoices = data.invoices.filter((inv) => inv.balanceDue > 0);
  const pendingApprovalPayments = data.payments.filter((p) => p.approvalStatus === 'PENDING_APPROVAL');
  const pendingStudentConfirmations = data.payments.filter(
    (p) =>
      p.approvalStatus === 'APPROVED' &&
      p.source !== 'REVERSAL' &&
      p.amount > 0 &&
      p.studentConfirmationStatus === 'PENDING'
  );

  const handleConfirmPaymentReceipt = async (paymentId: number) => {
    if (confirmingPaymentId !== null) return;
    setConfirmingPaymentId(paymentId);
    try {
      await apiFetch(`/api/tenant/payments/${paymentId}/confirm`, { method: 'POST' });
      showToast('Payment receipt confirmed! Thank you.');
      await onRefresh();
    } catch (err: any) {
      showToast(err.message || 'Could not confirm payment', 'error');
    } finally {
      setConfirmingPaymentId(null);
    }
  };

  const handleSubmitDispute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disputeTarget || submittingDispute) return;
    if (disputeReason.trim().length < 5) {
      showToast('Please enter at least 5 characters explaining the mismatch.', 'error');
      return;
    }
    setSubmittingDispute(true);
    try {
      await apiFetch(`/api/tenant/payments/${disputeTarget.id}/dispute`, {
        method: 'POST',
        body: JSON.stringify({ reason: disputeReason.trim() }),
      });
      showToast('Mismatch reported. Your hostel owner has been notified.');
      setDisputeTarget(null);
      setDisputeReason('');
      await onRefresh();
    } catch (err: any) {
      showToast(err.message || 'Could not submit mismatch', 'error');
    } finally {
      setSubmittingDispute(false);
    }
  };

  const inputClass =
    'mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            {tHeading('heading.pageTenantPayments')}
          </h1>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Review monthly bills, submit paid request / UTR proof for verification, and download PDF receipts.
          </p>
        </div>
      </div>

      {/* Pinned Digital Sign-Off Card for Owner-Recorded Payments */}
      {pendingStudentConfirmations.length > 0 && (
        <div className="space-y-2.5 rounded-2xl border border-amber-400/50 bg-amber-50/75 p-4 dark:border-amber-500/40 dark:bg-amber-950/25">
          <div className="flex items-center gap-2 text-xs font-bold text-amber-900 dark:text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              Confirm Receipt ({pendingStudentConfirmations.length} payment
              {pendingStudentConfirmations.length > 1 ? 's' : ''} recorded by owner)
            </span>
          </div>
          <div className="space-y-2">
            {pendingStudentConfirmations.map((p) => (
              <div
                key={`confirm-${p.id}`}
                className="flex flex-col justify-between gap-2.5 rounded-xl border border-amber-300/60 bg-white/90 p-3 text-xs sm:flex-row sm:items-center dark:border-amber-700/40 dark:bg-slate-900/80"
              >
                <div>
                  <p className="font-semibold text-slate-900 dark:text-white">
                    Owner recorded{' '}
                    <span className="font-mono text-[#065F46] dark:text-emerald-400">
                      {formatINR(p.amount)}
                    </span>{' '}
                    ({p.method}) on {formatDateIN(p.paidAt)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    {p.reference ? `Ref: ${p.reference} · ` : ''}Please verify this amount matches what you paid (auto-confirms in 72h).
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={confirmingPaymentId === p.id}
                    onClick={() => void handleConfirmPaymentReceipt(p.id)}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#065F46] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>{confirmingPaymentId === p.id ? 'Confirming…' : 'Confirm Receipt'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDisputeTarget(p);
                      setDisputeReason('');
                    }}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-amber-400/70 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-50 dark:border-amber-600/60 dark:bg-slate-950 dark:text-amber-200"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                    <span>Report Mismatch</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Quick Payment Verification Request Banner */}
      <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-4 dark:border-emerald-400/25 dark:bg-emerald-500/5">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div>
            <p className="text-xs font-semibold text-[#065F46] dark:text-emerald-400">
              Already paid via UPI, PhonePe, GPay, or Bank Transfer?
            </p>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
              {unpaidInvoices.length > 0
                ? `You have ${unpaidInvoices.length} unpaid rent bill${unpaidInvoices.length > 1 ? 's' : ''} (${formatINR(unpaidInvoices[0].balanceDue)} currently due). Submit your UTR reference & payment screenshot so the owner can approve it.`
                : pendingApprovalPayments.length > 0
                  ? `You have ${pendingApprovalPayments.length} submitted payment request${pendingApprovalPayments.length > 1 ? 's' : ''} awaiting hostel owner verification below.`
                  : data.invoices.length === 0
                    ? 'No monthly rent bill has been generated by your owner yet. Once an invoice is generated, you can submit your payment paid request here.'
                    : 'All generated rent bills are settled.'}
            </p>
            {data.dueBreakdown && (
              <div className="mt-2.5">
                <DueSplitBadges dueBreakdown={data.dueBreakdown} showTotalLine />
              </div>
            )}
          </div>
          {unpaidInvoices.length > 0 && (
            <button
              type="button"
              onClick={() => openPayModal(unpaidInvoices[0])}
              className="pg-btn-primary min-h-[42px] shrink-0 px-4 py-2 text-xs"
            >
              <QrCode className="h-3.5 w-3.5" />
              <span>I Have Paid — Send Request</span>
            </button>
          )}
        </div>
      </div>

      {/* Payment Instructions Card */}
      {data.organization && (
        <div className="grid gap-4 md:grid-cols-3">
          <div className="pg-card-static p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#065F46] dark:text-emerald-400">
                <QrCode className="h-4 w-4" />
                <span>UPI Payment</span>
              </div>
              <button
                type="button"
                onClick={() => handleCopyUpi(data.organization?.upiId)}
                className="pg-btn-secondary px-2 py-1 text-[11px]"
              >
                <Copy className="h-3 w-3" />
                <span>Copy</span>
              </button>
            </div>
            <p className="mt-2 font-mono text-sm font-bold text-slate-900 dark:text-white">
              {activePaymentMethod?.upiId || data.organization.upiId}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Payee: {activePaymentMethod?.payeeName || data.organization.upiPayeeName} (GPay, PhonePe, Paytm)
              {paymentMethods.length > 1 ? ` · ${paymentMethods.length} saved accounts available` : ''}
            </p>
          </div>

          <div className="pg-card-static p-5">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
              <Landmark className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
              <span>Bank Transfer</span>
            </div>
            <p className="mt-2 whitespace-pre-line text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              {data.organization.bankDetails?.trim()
                ? data.organization.bankDetails
                : 'Contact hostel owner for NEFT/IMPS bank account details if paying by bank transfer.'}
            </p>
          </div>

          <div className="pg-card-static p-5">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
              <Banknote className="h-4 w-4 text-[#065F46] dark:text-emerald-400" />
              <span>Cash &amp; Office Timing</span>
            </div>
            <p className="mt-2 whitespace-pre-line text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              {data.organization.paymentInstructions?.trim()
                ? data.organization.paymentInstructions
                : 'Always submit your 12-digit UTR number after UPI transfer, or collect a receipt when paying cash at the hostel office.'}
            </p>
          </div>
        </div>
      )}

      {/* Rent Invoices Table / Cards */}
      <div className="pg-card-static overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-4 dark:border-white/10">
          <h2 className="font-display text-base font-semibold">{tHeading('heading.sectionTenantInvoices')}</h2>
        </div>

        {data.invoices.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title="No rent bills generated yet"
              description="Your monthly bills will appear here automatically."
            />
          </div>
        ) : (
          <>
            {/* Mobile Card List */}
            <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
              {data.invoices.map((inv) => (
                <div key={inv.id} className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                        {inv.invoiceNumber}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        {inv.periodLabel} · Due {formatDateIN(inv.dueDate)}
                      </p>
                    </div>
                    <span
                      className={`text-xs font-semibold ${
                        inv.status === 'PAID'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : inv.status === 'OVERDUE'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {formatStudentInvoiceStatus(inv.status)}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-xs tabular-nums">
                    <div>
                      <p className="text-slate-500 dark:text-slate-400">Billed</p>
                      <p className="font-mono font-medium">{formatINR(inv.amount)}</p>
                    </div>
                    <div>
                      <p className="text-slate-500 dark:text-slate-400">Paid</p>
                      <p className="font-mono font-medium text-emerald-700 dark:text-emerald-400">
                        {formatINR(inv.paidAmount)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500 dark:text-slate-400">Pending</p>
                      <p className="font-mono font-semibold text-slate-900 dark:text-white">
                        {formatINR(inv.balanceDue)}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => setSelectedInvoice(inv)}
                      className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      <span>Details</span>
                    </button>
                    {inv.balanceDue > 0 && (
                      <button
                        type="button"
                        onClick={() => openPayModal(inv)}
                        className="pg-btn-primary min-h-[38px] flex-1 px-3 py-1.5 text-xs"
                      >
                        <QrCode className="h-3.5 w-3.5" />
                        <span>Submit Paid Request</span>
                      </button>
                    )}
                    {inv.paidAmount > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          downloadAuthorizedFile(
                            `/api/tenant/invoices/${inv.id}/receipt.pdf`,
                            `${inv.invoiceNumber}.pdf`
                          ).catch((e) => showToast(e.message || 'Download failed', 'error'))
                        }
                        className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Receipt</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:border-white/10 dark:bg-[#050A14] dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Invoice</th>
                    <th className="px-4 py-3">Billing Period</th>
                    <th className="px-4 py-3">Due Date</th>
                    <th className="px-4 py-3 text-right">Billed</th>
                    <th className="px-4 py-3 text-right">Paid</th>
                    <th className="px-4 py-3 text-right">Pending</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.invoices.map((inv) => (
                    <tr key={inv.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-950/40">
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold">
                        {inv.invoiceNumber}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs">
                        {inv.periodLabel}
                        {inv.isProRata && (
                          <span className="ml-1.5 text-[11px] text-slate-500 dark:text-slate-400">(Pro-rata)</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs">{formatDateIN(inv.dueDate)}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-right font-mono tabular-nums">
                        {formatINR(inv.amount)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right font-mono text-emerald-700 tabular-nums dark:text-emerald-400">
                        {formatINR(inv.paidAmount)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right font-mono font-semibold tabular-nums">
                        {formatINR(inv.balanceDue)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs font-semibold">
                        <span
                          className={
                            inv.status === 'PAID'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : inv.status === 'OVERDUE'
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-amber-700 dark:text-amber-400'
                          }
                        >
                          {formatStudentInvoiceStatus(inv.status)}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedInvoice(inv)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>Details</span>
                          </button>
                          {inv.balanceDue > 0 && (
                            <button
                              type="button"
                              onClick={() => openPayModal(inv)}
                              className="pg-btn-primary px-2.5 py-1.5 text-xs"
                            >
                              <QrCode className="h-3.5 w-3.5" />
                              <span>Submit Paid Request</span>
                            </button>
                          )}
                          {inv.paidAmount > 0 ? (
                            <button
                              type="button"
                              onClick={() =>
                                downloadAuthorizedFile(
                                  `/api/tenant/invoices/${inv.id}/receipt.pdf`,
                                  `${inv.invoiceNumber}.pdf`
                                ).catch((e) => showToast(e.message || 'Download failed', 'error'))
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                            >
                              <Download className="h-3.5 w-3.5" />
                              <span>Receipt</span>
                            </button>
                          ) : (
                            <span className="px-1.5 text-[11px] text-slate-400">No receipt</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Payment History & Verification Log */}
      <div className="pg-card-static overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-4 dark:border-white/10">
          <h2 className="font-display text-base font-semibold">Payment Submissions &amp; Verification History</h2>
        </div>
        {data.payments.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title="No payments recorded yet"
              description="Submit your UTR reference after paying an invoice."
            />
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-white/5">
            {data.payments.map((p) => {
              const confirmBadge =
                p.approvalStatus === 'APPROVED' && p.source !== 'REVERSAL' && p.amount > 0
                  ? formatStudentConfirmationLabel(
                      p.studentConfirmationStatus,
                      p.studentConfirmationMethod
                    )
                  : null;
              return (
              <div
                key={p.id}
                className="flex flex-col justify-between gap-2 px-5 py-3.5 text-xs sm:flex-row sm:items-center"
              >
                <div>
                  <p className="font-semibold text-slate-900 dark:text-white">
                    {p.source === 'REVERSAL' ? 'Payment reversal' : p.method} · {p.reference || 'Hostel Receipt'}
                  </p>
                  <p className="mt-0.5 text-slate-500 dark:text-slate-400">
                    Date: {formatDateIN(p.paidAt)}
                    {p.source === 'HISTORICAL_IMPORT' ? ' · Imported history' : ''}
                    {p.notes ? ` · ${p.notes}` : ''}
                  </p>
                  {p.approvalStatus === 'REJECTED' && p.rejectionReason && (
                    <p className="mt-0.5 text-[11px] font-medium text-rose-600 dark:text-rose-400">
                      Rejection reason: {p.rejectionReason}
                    </p>
                  )}
                  {p.studentConfirmationStatus === 'DISPUTED' && p.studentDisputeReason && (
                    <p className="mt-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                      Your mismatch note: {p.studentDisputeReason}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  {p.screenshotUrl && (
                    <button
                      type="button"
                      onClick={() => setPreviewScreenshotUrl(p.screenshotUrl!)}
                      className="text-xs font-medium text-[#065F46] hover:underline dark:text-emerald-400"
                    >
                      View Screenshot
                    </button>
                  )}
                  {confirmBadge && (
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        confirmBadge.tone === 'emerald'
                          ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'
                          : confirmBadge.tone === 'rose'
                            ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                            : confirmBadge.tone === 'amber'
                              ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                              : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      {confirmBadge.label}
                    </span>
                  )}
                  <span
                    className={`font-semibold ${
                      p.approvalStatus === 'APPROVED'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : p.approvalStatus === 'REJECTED'
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {formatPaymentApprovalLabel(p.approvalStatus)}
                  </span>
                  <span
                    className={`font-mono text-sm font-bold tabular-nums ${
                      p.amount < 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-white'
                    }`}
                  >
                    {formatINR(p.amount)}
                  </span>
                </div>
              </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Itemized Invoice Details Modal */}
      {selectedInvoice && (
        <AccessibleModal
          open
          onClose={() => setSelectedInvoice(null)}
          ariaLabel={`${selectedInvoice.periodLabel} Rent Bill`}
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/65 p-0 backdrop-blur-md sm:items-center sm:p-4"
        >
          <div className="pg-modal-panel max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-slate-200 bg-white p-6 shadow-xl sm:rounded-2xl dark:border-white/10 dark:bg-[#0B1220]">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-4 dark:border-white/10">
              <div>
                <p className="font-mono text-xs font-semibold text-[#065F46] dark:text-emerald-400">
                  {selectedInvoice.invoiceNumber}
                </p>
                <h3 className="mt-0.5 font-display text-lg font-bold text-slate-900 dark:text-white">
                  {selectedInvoice.periodLabel} Rent Bill
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Billing cycle: {formatDateIN(selectedInvoice.periodStart)} to{' '}
                  {formatDateIN(selectedInvoice.periodEnd)} · Due {formatDateIN(selectedInvoice.dueDate)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedInvoice(null)}
                aria-label="Close invoice details"
                className="flex min-h-10 min-w-10 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Itemized Charges
                </h4>
                <div className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-slate-50 px-3.5 text-xs dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-950">
                  {selectedInvoice.items && selectedInvoice.items.length > 0 ? (
                    selectedInvoice.items.map((item, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-3 py-2.5">
                        <span className="font-medium text-slate-800 dark:text-slate-200">{item.label}</span>
                        <span className="font-mono font-semibold tabular-nums">{formatINR(item.amount)}</span>
                      </div>
                    ))
                  ) : (
                    <div className="flex items-center justify-between gap-3 py-2.5">
                      <span className="font-medium text-slate-800 dark:text-slate-200">Monthly Bed Rent</span>
                      <span className="font-mono font-semibold tabular-nums">
                        {formatINR(selectedInvoice.amount)}
                      </span>
                    </div>
                  )}
                </div>
                {selectedInvoice.isProRata && (
                  <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                    Pro-rata calculation applies when joining mid-month so you only pay for days stayed.
                  </p>
                )}
              </div>

              <div className="space-y-1.5 rounded-lg border border-slate-200 p-3.5 text-xs dark:border-slate-800">
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Total Billed</span>
                  <span className="font-mono font-semibold tabular-nums">{formatINR(selectedInvoice.amount)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Approved Payments Received</span>
                  <span className="font-mono font-semibold text-emerald-700 tabular-nums dark:text-emerald-400">
                    {formatINR(selectedInvoice.paidAmount)}
                  </span>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-2 text-sm font-bold dark:border-slate-800">
                  <span>Remaining Balance</span>
                  <span className="font-mono tabular-nums">{formatINR(selectedInvoice.balanceDue)}</span>
                </div>
              </div>

              {invoicePayments(selectedInvoice.id).length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Linked Payments
                  </h4>
                  <div className="mt-2 space-y-2 text-xs">
                    {invoicePayments(selectedInvoice.id).map((p) => (
                      <div
                        key={p.id}
                        className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-800"
                      >
                        <div>
                          <p className="font-medium">
                            {p.method} · {p.reference || 'Receipt'}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {formatDateIN(p.paidAt)} · {formatPaymentApprovalLabel(p.approvalStatus)}
                          </p>
                        </div>
                        <span className="font-mono font-semibold tabular-nums">{formatINR(p.amount)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="mt-6 flex flex-wrap justify-end gap-2">
              {selectedInvoice.paidAmount > 0 ? (
                <button
                  type="button"
                  onClick={() =>
                    downloadAuthorizedFile(
                      `/api/tenant/invoices/${selectedInvoice.id}/receipt.pdf`,
                      `${selectedInvoice.invoiceNumber}.pdf`
                    ).catch((e) => showToast(e.message || 'Download failed', 'error'))
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium dark:border-slate-700"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Download Receipt PDF</span>
                </button>
              ) : (
                <span className="self-center text-xs text-slate-500 dark:text-slate-400">
                  Receipt is generated only after an approved payment.
                </span>
              )}
              {selectedInvoice.balanceDue > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const inv = selectedInvoice;
                    setSelectedInvoice(null);
                    openPayModal(inv);
                  }}
                  className="pg-btn-primary min-h-10 px-4 py-2 text-xs"
                >
                  <QrCode className="h-3.5 w-3.5" />
                  <span>Submit Paid Request</span>
                </button>
              )}
            </div>
          </div>
        </AccessibleModal>
      )}

      {/* UPI Instructions & Submit UTR Modal */}
      {upiInv && data.organization && (
        <AccessibleModal
          open
          busy={submittingUpi}
          onClose={closePayModal}
          ariaLabel="Pay via UPI"
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/65 p-0 backdrop-blur-md sm:items-center sm:p-4"
        >
          <form
            onSubmit={handleSubmitUpi}
            className="pg-modal-panel max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-slate-200 bg-white p-6 shadow-xl sm:rounded-2xl dark:border-white/10 dark:bg-[#0B1220]"
          >
            <div className="flex items-center justify-between pb-4">
              <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Pay via UPI</h3>
              <button
                type="button"
                onClick={closePayModal}
                disabled={submittingUpi}
                aria-label="Close UPI modal"
                className="flex min-h-10 min-w-10 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              {paymentMethods.length > 1 && (
                <div>
                  <p className="mb-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                    Choose Hostel Payment Account (Backup Available)
                  </p>
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label="Select hostel payment account">
                    {paymentMethods.map((pm) => {
                      const isSelected = activePaymentMethod?.id === pm.id;
                      return (
                        <button
                          key={pm.id}
                          type="button"
                          onClick={() => setSelectedMethodId(pm.id)}
                          aria-pressed={isSelected}
                          className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                            isSelected
                              ? 'border-[#065F46] bg-emerald-500/12 text-[#065F46] dark:border-emerald-400 dark:bg-emerald-500/15 dark:text-emerald-300'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-[#050A14] dark:text-slate-300'
                          }`}
                        >
                          <span>{pm.label}</span>
                          {pm.isDefault && <span className="text-[10px] opacity-75">(Default)</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="tenant-upi-amount" className="block text-xs font-medium">
                    Amount to Pay (₹) *
                  </label>
                  <button
                    type="button"
                    onClick={() => setUpiAmount(upiInv.balanceDue)}
                    className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                  >
                    Full ({formatINR(upiInv.balanceDue)})
                  </button>
                </div>
                <input
                  id="tenant-upi-amount"
                  type="number"
                  inputMode="numeric"
                  required
                  min={1}
                  max={upiInv.balanceDue}
                  value={upiAmount || ''}
                  onChange={(e) => setUpiAmount(Number(e.target.value))}
                  className={`${inputClass} font-mono text-base md:text-sm`}
                />
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Edit amount above for partial rent (e.g., ₹3,000 of {formatINR(upiInv.balanceDue)}). QR &amp; app link update automatically.
                </p>
              </div>

              <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-center text-xs dark:border-white/10 dark:bg-[#050A14]">
                <div className="flex flex-wrap items-center justify-between gap-2 text-left">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 dark:text-white">
                      {activePaymentMethod?.label || 'UPI Payment'} ·{' '}
                      <span className="font-mono text-[#065F46] dark:text-emerald-400">{formatINR(effectiveQrAmount)}</span>
                    </p>
                    {activePaymentMethod?.upiId && (
                      <p className="truncate font-mono text-xs font-bold text-[#065F46] dark:text-emerald-400">
                        {activePaymentMethod.upiId}
                      </p>
                    )}
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Payee: {activePaymentMethod?.payeeName || data.organization.upiPayeeName} · ₹0 gateway fee
                    </p>
                  </div>
                  {(activePaymentMethod?.upiId || data.organization.upiId) && (
                    <button
                      type="button"
                      onClick={() => handleCopyUpi(activePaymentMethod?.upiId || data.organization?.upiId)}
                      className="pg-btn-secondary min-h-[34px] shrink-0 px-2.5 py-1 text-[11px]"
                    >
                      <Copy className="h-3 w-3" aria-hidden="true" />
                      <span>Copy UPI ID</span>
                    </button>
                  )}
                </div>

                {intentUrls && (
                  <div className="space-y-2.5 pt-1">
                    <div className="flex justify-center">
                      <UpiQrCode
                        value={intentUrls.upiUri}
                        size={172}
                        label={`Dynamic UPI QR for ${formatINR(effectiveQrAmount)}`}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <a
                        href={intentUrls.upiUri}
                        className="pg-btn-primary inline-flex min-h-[42px] w-full items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold"
                      >
                        <Smartphone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>Pay {formatINR(effectiveQrAmount)} via UPI App</span>
                        <ExternalLink className="h-3 w-3 shrink-0 opacity-80" aria-hidden="true" />
                      </a>
                      <div className="grid grid-cols-3 gap-1.5">
                        <a
                          href={intentUrls.gpayUri}
                          className="inline-flex min-h-[36px] items-center justify-center rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          GPay
                        </a>
                        <a
                          href={intentUrls.phonepeUri}
                          className="inline-flex min-h-[36px] items-center justify-center rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          PhonePe
                        </a>
                        <a
                          href={intentUrls.paytmUri}
                          className="inline-flex min-h-[36px] items-center justify-center rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          Paytm
                        </a>
                      </div>
                    </div>
                  </div>
                )}

                {activePaymentMethod?.qrImageUrl && (
                  <div className="space-y-1.5 pt-1">
                    {intentUrls && (
                      <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        Owner&apos;s Uploaded QR
                      </p>
                    )}
                    <AuthorizedImage
                      src={activePaymentMethod.qrImageUrl}
                      alt={`${activePaymentMethod.label} QR`}
                      className="mx-auto max-h-48 w-auto rounded-xl border border-slate-200 bg-white p-1.5 object-contain"
                      fallback={<p className="text-xs text-slate-500">Uploaded QR unavailable.</p>}
                    />
                  </div>
                )}

                {(activePaymentMethod?.bankName || activePaymentMethod?.accountNumber || activePaymentMethod?.ifsc) && (
                  <div className="rounded-lg border border-slate-200 bg-white p-2.5 text-left text-[11px] dark:border-slate-800 dark:bg-slate-900">
                    <p className="font-semibold text-slate-800 dark:text-slate-200">
                      {activePaymentMethod.bankName || 'Bank Transfer'}
                    </p>
                    {activePaymentMethod.accountNumber && (
                      <p className="font-mono text-slate-700 dark:text-slate-300">A/C: {activePaymentMethod.accountNumber}</p>
                    )}
                    {activePaymentMethod.ifsc && (
                      <p className="font-mono text-slate-700 dark:text-slate-300">IFSC: {activePaymentMethod.ifsc}</p>
                    )}
                  </div>
                )}

                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  After paying <span className="font-mono font-semibold">{formatINR(effectiveQrAmount)}</span>, upload the payment screenshot below. The 12-digit UTR will auto-fill when readable; each UTR and screenshot can only be used once.
                </p>
              </div>
            </div>
            <div className="mt-4 space-y-3">
              <div>
                <FileUploadField
                  ref={screenshotUploadRef}
                  label="Payment Screenshot *"
                  category="PAYMENT_PROOF"
                  value={upiScreenshotUrl || null}
                  onFileSelected={(file) => {
                    void handleScreenshotSelected(file);
                  }}
                  onChange={(url) => {
                    setUpiConflict(null);
                    setUpiScreenshotUrl(url || '');
                    if (!url) {
                      ocrJobIdRef.current += 1;
                      setOcrStatus('idle');
                      setOcrAutoFilled(false);
                      setOcrAmount(null);
                      setOcrAmountConfidence('NONE');
                      setOcrRawCandidates([]);
                    }
                  }}
                  onBusyChange={setUploadingScreenshot}
                  disabled={submittingUpi}
                  helperText="Required: Upload your UPI receipt screenshot. Amount & 12-digit UTR are checked automatically."
                  allowRemove
                />
              </div>
              {ocrStatus === 'scanning' && (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
                  <span>Checking amount &amp; 12-digit UTR on your screenshot...</span>
                </div>
              )}
              {ocrStatus !== 'scanning' && hasOcrAmountMismatch && ocrAmount !== null && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-500/45 bg-rose-500/10 p-3 text-xs text-rose-900 dark:border-rose-400/40 dark:bg-rose-950/35 dark:text-rose-200"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">
                        Amount mismatch: Screenshot shows {formatINR(ocrAmount)}, but you entered{' '}
                        {formatINR(enteredRoundedAmount)}.
                      </p>
                      <p className="mt-0.5 text-[11px] opacity-90">
                        {ocrAmount > upiInv.balanceDue
                          ? `The screenshot amount (${formatINR(ocrAmount)}) exceeds your remaining balance (${formatINR(upiInv.balanceDue)}). Please upload the correct payment screenshot.`
                          : 'You can only submit the exact amount shown on your uploaded payment screenshot.'}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {ocrAmount >= 1 && ocrAmount <= upiInv.balanceDue && (
                          <button
                            type="button"
                            onClick={() => setUpiAmount(ocrAmount)}
                            className="inline-flex min-h-[34px] items-center rounded-lg bg-rose-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-rose-500"
                          >
                            Use {formatINR(ocrAmount)} from screenshot
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            screenshotUploadRef.current?.cancel();
                            ocrJobIdRef.current += 1;
                            setUpiScreenshotUrl('');
                            setOcrStatus('idle');
                            setOcrAutoFilled(false);
                            setOcrAmount(null);
                            setOcrAmountConfidence('NONE');
                            setOcrRawCandidates([]);
                          }}
                          className="inline-flex min-h-[34px] items-center rounded-lg border border-rose-300 bg-white px-3 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-700 dark:bg-slate-900 dark:text-rose-200"
                        >
                          Clear Screenshot
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
              {ocrStatus !== 'scanning' &&
                !hasOcrAmountMismatch &&
                ocrAmount !== null &&
                ocrAmountConfidence !== 'NONE' && (
                  <p className="flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Screenshot amount verified: {formatINR(ocrAmount)}</span>
                  </p>
                )}
              {ocrStatus !== 'scanning' &&
                upiScreenshotUrl &&
                ocrAmount === null &&
                ocrStatus !== 'idle' && (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] text-amber-900 dark:border-amber-400/35 dark:bg-amber-950/30 dark:text-amber-200">
                    Could not auto-read the ₹ amount from this screenshot — your hostel owner will verify the screenshot manually before approving.
                  </div>
                )}
              <div>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="tenant-upi-utr" className="block text-xs font-medium">
                    12-Digit UPI UTR Number *
                  </label>
                  <span
                    className={`font-mono text-[11px] font-semibold tabular-nums ${
                      utrRef.length === 12
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {utrRef.length}/12 digits
                  </span>
                </div>
                <input
                  id="tenant-upi-utr"
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  required
                  minLength={12}
                  maxLength={12}
                  pattern="[0-9]{12}"
                  value={utrRef}
                  onChange={(e) => {
                    utrEditedManuallyRef.current = true;
                    setOcrAutoFilled(false);
                    setUpiConflict(null);
                    setUtrRef(e.target.value.replace(/\D/g, '').slice(0, 12));
                  }}
                  placeholder="Enter 12-digit UTR (e.g., 631198442019)"
                  className={`${inputClass} font-mono tracking-wider text-base md:text-sm`}
                />
                {ocrStatus === 'scanning' && (
                  <p className="mt-1 flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                    <span>Reading 12-digit UTR from screenshot...</span>
                  </p>
                )}
                {ocrStatus === 'detected' && ocrAutoFilled && (
                  <p className="mt-1 flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>Auto-captured from screenshot — verify the 12 digits match your receipt.</span>
                  </p>
                )}
                {ocrStatus === 'not_found' && (
                  <p className="mt-1 flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                    <ScanText className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>Could not auto-read UTR from screenshot — please type the 12-digit UTR manually.</span>
                  </p>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium">Notes (Optional)</label>
                <input
                  value={upiNotes}
                  onChange={(e) => setUpiNotes(e.target.value)}
                  placeholder="e.g., Paid from PhonePe"
                  className={inputClass}
                />
              </div>
            </div>
            {upiConflict && (
              <div className="mt-4">
                <DuplicateConflictBanner
                  conflict={upiConflict}
                  onDismiss={() => setUpiConflict(null)}
                  onCancel={closePayModal}
                />
              </div>
            )}
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={closePayModal}
                disabled={submittingUpi}
                className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  submittingUpi ||
                  uploadingScreenshot ||
                  ocrStatus === 'scanning' ||
                  hasOcrAmountMismatch
                }
                className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-60"
              >
                {submittingUpi
                  ? 'Submitting...'
                  : ocrStatus === 'scanning'
                    ? 'Checking screenshot...'
                    : 'Submit UTR for Owner Check'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* Report Mismatch Modal */}
      {disputeTarget && (
        <AccessibleModal
          open
          busy={submittingDispute}
          onClose={() => setDisputeTarget(null)}
          ariaLabel="Report Payment Mismatch"
        >
          <form
            onSubmit={handleSubmitDispute}
            className="pg-modal-panel w-full max-w-md space-y-4 rounded-t-2xl border border-slate-200 bg-white p-5 shadow-xl sm:rounded-2xl dark:border-white/10 dark:bg-[#0B1220]"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                Report Payment Mismatch
              </h3>
              <button
                type="button"
                onClick={() => setDisputeTarget(null)}
                aria-label="Close modal"
                className="flex min-h-10 min-w-10 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Owner recorded <strong className="font-mono">{formatINR(disputeTarget.amount)}</strong> ({disputeTarget.method}) on {formatDateIN(disputeTarget.paidAt)}. Explain what looks wrong:
            </p>
            <textarea
              required
              minLength={5}
              maxLength={240}
              rows={3}
              value={disputeReason}
              onChange={(e) => setDisputeReason(e.target.value)}
              placeholder="e.g., I paid ₹6,000 in Cash at desk, recorded as ₹4,000"
              className="w-full rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={submittingDispute}
                onClick={() => setDisputeTarget(null)}
                className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingDispute}
                className="min-h-10 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-60"
              >
                {submittingDispute ? 'Submitting…' : 'Send Mismatch to Owner'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* Payment Screenshot Preview Modal */}
      {previewScreenshotUrl && (
        <AccessibleModal
          open
          onClose={() => setPreviewScreenshotUrl(null)}
          ariaLabel="Uploaded Payment Proof"
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/70 p-0 backdrop-blur-md sm:items-center sm:p-4"
        >
          <div className="pg-modal-panel max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-slate-200 bg-white p-4 sm:rounded-2xl dark:border-white/10 dark:bg-[#0B1220]">
            <div className="flex items-center justify-between pb-3">
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">Uploaded Payment Proof</h3>
              <button
                type="button"
                onClick={() => setPreviewScreenshotUrl(null)}
                aria-label="Close preview"
                className="flex min-h-10 min-w-10 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <AuthorizedImage
              src={previewScreenshotUrl}
              alt="Payment proof"
              className="max-h-[70vh] w-full rounded-lg object-contain"
              fallback={<p className="py-8 text-center text-xs text-slate-500">Preview unavailable.</p>}
            />
          </div>
        </AccessibleModal>
      )}
    </div>
  );
}
