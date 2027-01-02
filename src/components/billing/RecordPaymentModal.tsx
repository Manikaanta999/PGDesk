import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Copy, MessageSquare, QrCode, X } from 'lucide-react';
import { AccessibleModal } from '../ui/AccessibleModal';
import { AuthorizedImage } from '../ui/AuthorizedImage';
import { FileUploadField, type FileUploadFieldHandle } from '../ui/FileUploadField';
import { Select } from '../ui/Select';
import { UpiQrCode } from './UpiQrCode';
import { useAuth } from '../../context/AuthContext';
import { apiFetch } from '../../lib/api';
import { planFifoPaymentAllocations, type FifoAllocationLine } from '../../lib/billing';
import { formatINR, formatRoomBedText, formatTitleCase } from '../../lib/format';
import { buildUpiShortRemark } from '../../lib/paymentConfirmation';
import {
  buildUpiPaymentUri,
  type OrganizationPaymentMethod,
  resolveOrganizationPaymentMethods,
} from '../../lib/upiPayment';

export type PaymentMethodOption = 'UPI' | 'CASH' | 'BANK' | 'ONLINE';

export interface RecordPaymentTarget {
  invoiceId: number;
  tenantId?: number;
  invoiceNumber: string;
  tenantName: string;
  roomNumber?: string;
  bedLabel?: string;
  periodLabel?: string;
  periodYear?: number;
  periodMonth?: number;
  totalAmount: number;
  paidAmount: number;
  balanceDue: number;
  tenantPhone?: string;
  whatsappNotificationConsent?: boolean;
  whatsappOptedOut?: boolean;
}

export interface RecordPaymentSubmitPayload {
  invoiceId: number;
  tenantId?: number;
  useFifo?: boolean;
  allocations?: FifoAllocationLine[];
  amount: number;
  method: PaymentMethodOption;
  reference: string;
  paidAt: string;
  screenshotUrl?: string | null;
  notes?: string;
  idempotencyKey: string;
  sendWhatsappReceipt: boolean;
}

export function computePaymentModalPreview(target: RecordPaymentTarget, amountInput: number) {
  const safeAmount = Number.isFinite(amountInput) ? Math.max(0, Math.round(amountInput)) : 0;
  const currentBalance = Math.max(0, Math.round(target.balanceDue));
  const remainingAfterPayment = Math.max(0, currentBalance - safeAmount);
  const isValidAmount = safeAmount >= 1 && safeAmount <= currentBalance;

  return {
    totalRentDue: Math.max(0, Math.round(target.totalAmount)),
    previouslyPaid: Math.max(0, Math.round(target.paidAmount)),
    currentBalance,
    newPaymentAmount: safeAmount,
    remainingAfterPayment,
    isPartialPayment: isValidAmount && remainingAfterPayment > 0,
    isFullSettlement: isValidAmount && remainingAfterPayment === 0,
    isValidAmount,
  };
}

function previewOrSafeAmount(amountInput: number, maxBalance: number): number {
  const cap = Math.max(1, Math.round(maxBalance));
  const val = Number.isFinite(amountInput) ? Math.round(amountInput) : cap;
  return Math.min(cap, Math.max(1, val));
}

export function RecordPaymentModal({
  target,
  targets,
  openInvoicesForTenant,
  initialFifoMode = false,
  onSelectTarget,
  paymentMethods: propPaymentMethods,
  busy = false,
  onClose,
  onConfirm,
}: {
  target: RecordPaymentTarget;
  targets?: RecordPaymentTarget[];
  openInvoicesForTenant?: RecordPaymentTarget[];
  initialFifoMode?: boolean;
  onSelectTarget?: (invoiceId: number) => void;
  paymentMethods?: OrganizationPaymentMethod[];
  busy?: boolean;
  onClose: () => void;
  onConfirm: (payload: RecordPaymentSubmitPayload) => Promise<void> | void;
}) {
  const fifoInvoices = useMemo(
    () =>
      (openInvoicesForTenant ?? [])
        .filter((inv) => inv.balanceDue > 0 && inv.periodYear && inv.periodMonth)
        .sort((a, b) => (a.periodYear || 0) - (b.periodYear || 0) || (a.periodMonth || 0) - (b.periodMonth || 0) || a.invoiceId - b.invoiceId),
    [openInvoicesForTenant]
  );
  const canUseFifo = fifoInvoices.length > 1 && Boolean(target.tenantId || fifoInvoices[0]?.tenantId);
  const [allocationMode, setAllocationMode] = useState<'FIFO' | 'SINGLE'>(() =>
    initialFifoMode && canUseFifo ? 'FIFO' : 'SINGLE'
  );
  const activeFifoTotalDue = useMemo(
    () => fifoInvoices.reduce((s, inv) => s + Math.max(0, inv.balanceDue), 0),
    [fifoInvoices]
  );
  const effectiveTarget = useMemo<RecordPaymentTarget>(() => {
    if (allocationMode === 'FIFO' && canUseFifo) {
      const totalRent = fifoInvoices.reduce((s, inv) => s + inv.totalAmount, 0);
      const totalPaid = fifoInvoices.reduce((s, inv) => s + inv.paidAmount, 0);
      return {
        ...target,
        invoiceId: fifoInvoices[0]!.invoiceId,
        tenantId: target.tenantId ?? fifoInvoices[0]!.tenantId,
        invoiceNumber: `${fifoInvoices.length} open months`,
        periodLabel: `${fifoInvoices.length} unpaid months (Oldest First)`,
        totalAmount: totalRent,
        paidAmount: totalPaid,
        balanceDue: activeFifoTotalDue,
      };
    }
    return target;
  }, [allocationMode, canUseFifo, fifoInvoices, activeFifoTotalDue, target]);

  const { organization } = useAuth();
  const whatsappAutomationEnabled = Boolean(organization?.whatsappAutomationEnabled);
  const [step, setStep] = useState<'FORM' | 'QR' | 'CONFIRM'>('FORM');
  const [amount, setAmount] = useState<number>(Math.max(1, effectiveTarget.balanceDue));
  const [method, setMethod] = useState<PaymentMethodOption>('UPI');
  const [reference, setReference] = useState('');
  const [paidAt, setPaidAt] = useState(() => {
    const now = new Date();
    const ist = new Date(now.getTime() + 330 * 60_000);
    return ist.toISOString().slice(0, 10);
  });
  const [notes, setNotes] = useState('');
  const [screenshotUrl, setScreenshotUrl] = useState('');
  const [uploadingScreenshot, setUploadingScreenshot] = useState(false);
  const screenshotRef = React.useRef<FileUploadFieldHandle | null>(null);
  const [sendWhatsappReceipt, setSendWhatsappReceipt] = useState(whatsappAutomationEnabled);
  const [formError, setFormError] = useState<string | null>(null);
  const [orgPaymentMethods, setOrgPaymentMethods] = useState<OrganizationPaymentMethod[]>(() =>
    propPaymentMethods ? resolveOrganizationPaymentMethods({ paymentMethods: propPaymentMethods }, { activeOnly: true }) : []
  );
  const [selectedQrAccountId, setSelectedQrAccountId] = useState<string>('');
  const [copiedQrText, setCopiedQrText] = useState<string | null>(null);
  const [submissionKey, setSubmissionKey] = useState(() =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `pay-${target.invoiceId}-${crypto.randomUUID()}`
      : `pay-${target.invoiceId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  );

  useEffect(() => {
    const nextMode: 'FIFO' | 'SINGLE' = initialFifoMode && canUseFifo ? 'FIFO' : 'SINGLE';
    setAllocationMode(nextMode);
    setStep('FORM');
    setAmount(Math.max(1, nextMode === 'FIFO' && canUseFifo ? activeFifoTotalDue : target.balanceDue));
    setMethod('UPI');
    setReference('');
    setNotes('');
    setScreenshotUrl('');
    setSendWhatsappReceipt(whatsappAutomationEnabled);
    setFormError(null);
    setSubmissionKey(
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `pay-${target.invoiceId}-${crypto.randomUUID()}`
        : `pay-${target.invoiceId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    );
  }, [target.invoiceId, target.balanceDue, initialFifoMode, canUseFifo, activeFifoTotalDue, whatsappAutomationEnabled]);

  useEffect(() => {
    if (propPaymentMethods) {
      const normalized = resolveOrganizationPaymentMethods({ paymentMethods: propPaymentMethods }, { activeOnly: true });
      setOrgPaymentMethods(normalized);
      return;
    }
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;
    let active = true;
    apiFetch<{
      upiId?: string;
      upiPayeeName?: string;
      bankDetails?: string;
      paymentMethods?: OrganizationPaymentMethod[];
    }>('/api/billing/payment-methods')
      .then((res) => {
        if (!active) return;
        const resolved = resolveOrganizationPaymentMethods(
          {
            upiId: res.upiId,
            upiPayeeName: res.upiPayeeName,
            bankDetails: res.bankDetails,
            paymentMethods: res.paymentMethods,
          },
          { activeOnly: true }
        );
        setOrgPaymentMethods(resolved);
      })
      .catch(() => {
        // Non-blocking fallback when offline or in isolated render tests
      });
    return () => {
      active = false;
    };
  }, [propPaymentMethods]);

  const selectedQrAccount = useMemo(() => {
    if (orgPaymentMethods.length === 0) return null;
    return (
      orgPaymentMethods.find((m) => m.id === selectedQrAccountId) ??
      orgPaymentMethods.find((m) => m.isDefault) ??
      orgPaymentMethods[0]
    );
  }, [orgPaymentMethods, selectedQrAccountId]);

  const qrAmount = previewOrSafeAmount(amount, effectiveTarget.balanceDue);
  const dynamicQrUri = useMemo(() => {
    if (!selectedQrAccount?.upiId) return null;
    const remark = buildUpiShortRemark({
      roomNumber: effectiveTarget.roomNumber,
      periodLabel: effectiveTarget.periodLabel,
      invoiceNumber: effectiveTarget.invoiceNumber,
    });
    return buildUpiPaymentUri({
      upiId: selectedQrAccount.upiId,
      payeeName: selectedQrAccount.payeeName || selectedQrAccount.label,
      amount: qrAmount,
      note: `${remark} ${effectiveTarget.tenantName}`,
    });
  }, [
    selectedQrAccount,
    qrAmount,
    effectiveTarget.roomNumber,
    effectiveTarget.periodLabel,
    effectiveTarget.invoiceNumber,
    effectiveTarget.tenantName,
  ]);

  const preview = useMemo(() => computePaymentModalPreview(effectiveTarget, amount), [effectiveTarget, amount]);

  const fifoPreview = useMemo(() => {
    if (allocationMode !== 'FIFO' || !canUseFifo) return null;
    return planFifoPaymentAllocations(
      fifoInvoices.map((inv) => ({
        id: inv.invoiceId,
        invoiceNumber: inv.invoiceNumber,
        periodYear: inv.periodYear!,
        periodMonth: inv.periodMonth!,
        balanceDue: inv.balanceDue,
      })),
      preview.newPaymentAmount
    );
  }, [allocationMode, canUseFifo, fifoInvoices, preview.newPaymentAmount]);

  const roomBedText = useMemo(() => {
    if (!target.roomNumber && !target.bedLabel) return 'Assigned bed';
    return formatRoomBedText(target.roomNumber, target.bedLabel);
  }, [target.roomNumber, target.bedLabel]);

  const whatsappNotice = useMemo(() => {
    if (!whatsappAutomationEnabled) {
      return 'WhatsApp Automation is OFF (Free Manual Mode) — save payment, then tap "Share Receipt on WhatsApp (Free)" on the next step.';
    }
    if (!target.tenantPhone?.trim()) {
      return 'No mobile number on file — WhatsApp receipt will be marked skipped until phone is added.';
    }
    if (target.whatsappOptedOut) {
      return 'Resident has opted out of WhatsApp messages — receipt will be marked skipped.';
    }
    if (target.whatsappNotificationConsent === false) {
      return 'Resident has not enabled WhatsApp consent — receipt will be skipped and saved in-app/PDF.';
    }
    return `Receipt will include paid amount ${formatINR(preview.newPaymentAmount)} and remaining balance ${formatINR(preview.remainingAfterPayment)}.`;
  }, [
    whatsappAutomationEnabled,
    target.tenantPhone,
    target.whatsappOptedOut,
    target.whatsappNotificationConsent,
    preview.newPaymentAmount,
    preview.remainingAfterPayment,
  ]);

  function handleReviewSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!preview.isValidAmount) {
      setFormError(`Enter an amount between ₹1 and ${formatINR(preview.currentBalance)}.`);
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidAt)) {
      setFormError('Select a valid payment date.');
      return;
    }
    setFormError(null);
    setStep('CONFIRM');
  }

  async function handleFinalConfirm() {
    if (busy || !preview.isValidAmount) return;
    await onConfirm({
      invoiceId: effectiveTarget.invoiceId,
      tenantId: effectiveTarget.tenantId,
      useFifo: allocationMode === 'FIFO' && canUseFifo,
      allocations: fifoPreview?.allocations,
      amount: preview.newPaymentAmount,
      method,
      reference: reference.trim(),
      paidAt,
      screenshotUrl: screenshotUrl || null,
      notes: notes.trim() || undefined,
      idempotencyKey: submissionKey,
      sendWhatsappReceipt,
    });
    screenshotRef.current?.markCommitted();
  }

  return (
    <AccessibleModal
      open
      busy={busy}
      onClose={onClose}
      ariaLabel={step === 'CONFIRM' ? 'Confirm Payment' : step === 'QR' ? 'Collect Rent via QR' : 'Record Payment'}
    >
      <div className="pg-modal-panel flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:rounded-2xl dark:border-slate-800 dark:bg-[#0B1220]">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-100 px-4 py-3.5 sm:px-6 sm:py-4 dark:border-slate-800">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-[#065F46] dark:text-emerald-400">
              {step === 'CONFIRM'
                ? 'Step 2 of 2 · Confirm Payment'
                : step === 'QR'
                  ? 'Scan & Collect · Show QR to Resident'
                  : 'Step 1 of 2 · Payment Details'}
            </p>
            <h3 className="mt-0.5 font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
              {step === 'CONFIRM' ? 'Confirm Rent Payment' : step === 'QR' ? 'Generate Payment QR' : 'Record Payment'}
            </h3>
            <p className="truncate text-xs text-slate-500 dark:text-slate-400">
              {formatTitleCase(effectiveTarget.tenantName)} · {roomBedText} · {effectiveTarget.periodLabel || effectiveTarget.invoiceNumber}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close modal"
            className="inline-flex h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {step === 'FORM' ? (
          <form onSubmit={handleReviewSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
            {canUseFifo && (
              <div className="space-y-2 rounded-xl border border-emerald-500/30 bg-emerald-50/70 p-3 dark:border-emerald-500/30 dark:bg-emerald-950/25">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                    Payment Allocation ({fifoInvoices.length} unpaid months)
                  </span>
                  <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-[11px] font-semibold dark:border-slate-700 dark:bg-slate-900">
                    <button
                      type="button"
                      onClick={() => {
                        setAllocationMode('FIFO');
                        setAmount(activeFifoTotalDue);
                        setFormError(null);
                      }}
                      className={`min-h-[30px] rounded-md px-2.5 py-1 transition ${
                        allocationMode === 'FIFO'
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                      }`}
                    >
                      Oldest First (Auto)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAllocationMode('SINGLE');
                        setAmount(target.balanceDue);
                        setFormError(null);
                      }}
                      className={`min-h-[30px] rounded-md px-2.5 py-1 transition ${
                        allocationMode === 'SINGLE'
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                      }`}
                    >
                      Pick Single Month
                    </button>
                  </div>
                </div>
                {allocationMode === 'FIFO' && fifoPreview && fifoPreview.allocations.length > 0 && (
                  <div className="space-y-1 text-[11px]">
                    <p className="font-medium text-slate-600 dark:text-slate-300">Auto-applies to oldest dues first:</p>
                    <div className="space-y-1">
                      {fifoPreview.allocations.map((line) => (
                        <div
                          key={line.invoiceId}
                          className="flex items-center justify-between gap-2 rounded-lg bg-white/80 px-2.5 py-1 dark:bg-slate-900/80"
                        >
                          <span className="font-medium text-slate-800 dark:text-slate-200">{line.periodLabel}</span>
                          <span className="font-mono text-slate-700 dark:text-slate-200">
                            {formatINR(line.appliedAmount)}{' '}
                            <span
                              className={
                                line.remainingAfter === 0
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-amber-700 dark:text-amber-300'
                              }
                            >
                              {line.remainingAfter === 0 ? '→ Cleared' : `→ ${formatINR(line.remainingAfter)} left`}
                            </span>
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {targets && targets.length > 1 && onSelectTarget && (allocationMode === 'SINGLE' || !canUseFifo) && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Resident Invoice</label>
                <Select
                  value={String(target.invoiceId)}
                  onChange={(e) => onSelectTarget(Number(e.target.value))}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-base text-slate-900 md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  {targets.map((opt) => (
                    <option key={opt.invoiceId} value={opt.invoiceId}>
                      {formatTitleCase(opt.tenantName)} · {opt.periodLabel || opt.invoiceNumber} · Due{' '}
                      {formatINR(opt.balanceDue)}
                    </option>
                  ))}
                </Select>
              </div>
            )}

            <div className="grid grid-cols-3 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-950">
              <div className="min-w-0">
                <p className="text-slate-500 dark:text-slate-400">Total Rent Due</p>
                <p className="mt-0.5 truncate font-mono font-semibold text-slate-900 dark:text-slate-100">
                  {formatINR(preview.totalRentDue)}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-slate-500 dark:text-slate-400">Previously Paid</p>
                <p className="mt-0.5 truncate font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                  {formatINR(preview.previouslyPaid)}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-slate-500 dark:text-slate-400">Current Balance</p>
                <p className="mt-0.5 truncate font-mono font-semibold text-red-600 dark:text-red-400">
                  {formatINR(preview.currentBalance)}
                </p>
              </div>
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="record-payment-amount" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Amount Received (₹)
                </label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (!selectedQrAccountId && orgPaymentMethods[0]) {
                        const def = orgPaymentMethods.find((m) => m.isDefault) ?? orgPaymentMethods[0];
                        setSelectedQrAccountId(def.id);
                      }
                      setStep('QR');
                    }}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-[#065F46] hover:bg-emerald-500/20 dark:border-emerald-400/40 dark:bg-emerald-500/15 dark:text-emerald-300"
                  >
                    <QrCode className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Generate QR</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setAmount(preview.currentBalance)}
                    className="inline-flex min-h-[36px] items-center rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    Full ({formatINR(preview.currentBalance)})
                  </button>
                </div>
              </div>
              <input
                id="record-payment-amount"
                type="number"
                inputMode="numeric"
                pattern="[0-9]*"
                required
                min={1}
                max={preview.currentBalance}
                value={amount || ''}
                onChange={(e) => {
                  setAmount(Number(e.target.value));
                  setFormError(null);
                }}
                className="mt-1.5 h-12 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 font-mono text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:h-11 md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
              <div className="mt-1.5 flex items-center justify-between gap-2 text-xs">
                <span className="text-slate-500 dark:text-slate-400">Remaining balance after payment</span>
                <span
                  className={`font-mono font-semibold ${
                    preview.remainingAfterPayment === 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {formatINR(preview.remainingAfterPayment)}
                  {preview.isFullSettlement ? ' (Paid in full)' : preview.isPartialPayment ? ' (Partial)' : ''}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <label htmlFor="record-payment-method" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Payment Mode
                </label>
                <Select
                  id="record-payment-method"
                  value={method}
                  onChange={(e) => setMethod(e.target.value as PaymentMethodOption)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-base text-slate-900 md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="UPI">UPI</option>
                  <option value="CASH">Cash</option>
                  <option value="BANK">Bank / IMPS</option>
                  <option value="ONLINE">Online</option>
                </Select>
              </div>
              <div className="min-w-0">
                <label htmlFor="record-payment-date" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Payment Date
                </label>
                <input
                  id="record-payment-date"
                  type="date"
                  required
                  value={paidAt}
                  onChange={(e) => setPaidAt(e.target.value)}
                  className="mt-1 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2 text-base text-slate-900 md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>

            <div>
              <label htmlFor="record-payment-reference" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                UTR / Receipt Reference
              </label>
              <input
                id="record-payment-reference"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder="e.g., UTR63119884210 (optional)"
                className="mt-1 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-base text-slate-900 md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div>
              <FileUploadField
                ref={screenshotRef}
                label="Payment Proof Photo (optional)"
                category="PAYMENT_PROOF"
                value={screenshotUrl || null}
                onChange={(url) => setScreenshotUrl(url || '')}
                onBusyChange={setUploadingScreenshot}
                disabled={busy}
                helperText="Optional: Attach UPI/bank screenshot or receipt photo."
                allowRemove
              />
            </div>

            <div>
              <label htmlFor="record-payment-notes" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Notes (optional)
              </label>
              <input
                id="record-payment-notes"
                maxLength={240}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g., Paid in 2 parts"
                className="mt-1 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-base text-slate-900 md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <label className="flex min-h-[44px] items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/60">
              <input
                type="checkbox"
                checked={sendWhatsappReceipt}
                onChange={(e) => setSendWhatsappReceipt(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
              />
              <span className="min-w-0 space-y-0.5">
                <span className="flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-200">
                  <MessageSquare className="h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
                  Send payment receipt through WhatsApp
                </span>
                <span className="block text-xs text-slate-500 dark:text-slate-400">{whatsappNotice}</span>
              </span>
            </label>

            {formError && <p className="text-xs font-medium text-red-600 dark:text-red-400">{formError}</p>}
            </div>

            <div className="flex shrink-0 items-center gap-2.5 border-t border-slate-200 bg-white/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:justify-end sm:px-6 sm:py-4 dark:border-slate-800 dark:bg-[#0B1220]/95">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 sm:flex-none dark:border-slate-700 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={uploadingScreenshot}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50 sm:flex-none"
              >
                {uploadingScreenshot ? 'Uploading proof…' : 'Review Payment'}
              </button>
            </div>
          </form>
        ) : step === 'QR' ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
              {orgPaymentMethods.length === 0 ? (
                <div className="rounded-xl border border-amber-300/60 bg-amber-50 p-4 text-xs text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-200">
                  No UPI ID or payment account is configured yet. Add your UPI ID, bank account, or uploaded QR under Settings → Hostel &amp; Rent Settings.
                </div>
              ) : (
                <>
                  <div>
                    <label htmlFor="record-qr-account" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Select Saved UPI ID / Bank / QR Account
                    </label>
                    <Select
                      id="record-qr-account"
                      aria-label="Select saved payment account"
                      value={selectedQrAccount?.id || ''}
                      onChange={(e) => {
                        setSelectedQrAccountId(e.target.value);
                        setCopiedQrText(null);
                      }}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-base text-slate-900 md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    >
                      {orgPaymentMethods.map((pm) => (
                        <option key={pm.id} value={pm.id}>
                          {pm.label}
                          {pm.isDefault ? ' (Default)' : ''}
                          {pm.upiId ? ` · ${pm.upiId}` : pm.bankName ? ` · ${pm.bankName}` : ''}
                        </option>
                      ))}
                    </Select>
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="record-qr-amount" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Amount to Collect (₹)
                      </label>
                      <button
                        type="button"
                        onClick={() => setAmount(preview.currentBalance)}
                        className="inline-flex min-h-[32px] items-center rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        Full ({formatINR(preview.currentBalance)})
                      </button>
                    </div>
                    <input
                      id="record-qr-amount"
                      type="number"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      min={1}
                      max={preview.currentBalance}
                      value={amount || ''}
                      onChange={(e) => setAmount(Number(e.target.value))}
                      className="mt-1 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 font-mono text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>

                  {selectedQrAccount && (
                    <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-center dark:border-slate-800 dark:bg-slate-950/70">
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        {selectedQrAccount.label} ·{' '}
                        <span className="font-mono text-[#065F46] dark:text-emerald-400">{formatINR(qrAmount)}</span>
                      </p>

                      {dynamicQrUri && (
                        <div className="flex flex-col items-center gap-2">
                          <UpiQrCode
                            value={dynamicQrUri}
                            size={188}
                            label={`UPI QR for ${selectedQrAccount.label} ${formatINR(qrAmount)}`}
                          />
                          <div className="flex flex-wrap items-center justify-center gap-2 text-xs">
                            <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                              {selectedQrAccount.upiId}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                if (!selectedQrAccount.upiId) return;
                                navigator.clipboard?.writeText(selectedQrAccount.upiId);
                                setCopiedQrText(selectedQrAccount.upiId);
                              }}
                              className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                            >
                              <Copy className="h-3 w-3" aria-hidden="true" />
                              <span>{copiedQrText === selectedQrAccount.upiId ? 'Copied' : 'Copy UPI ID'}</span>
                            </button>
                          </div>
                        </div>
                      )}

                      {selectedQrAccount.qrImageUrl && (
                        <div className="space-y-1.5 pt-1">
                          {dynamicQrUri && (
                            <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
                              Uploaded Static QR
                            </p>
                          )}
                          <AuthorizedImage
                            src={selectedQrAccount.qrImageUrl}
                            alt={`${selectedQrAccount.label} QR`}
                            className="mx-auto max-h-52 w-auto rounded-xl border border-slate-200 bg-white p-2 object-contain"
                            fallback={<p className="text-xs text-slate-500">Uploaded QR image unavailable.</p>}
                          />
                        </div>
                      )}

                      {(selectedQrAccount.bankName || selectedQrAccount.accountNumber || selectedQrAccount.ifsc) && (
                        <div className="rounded-xl border border-slate-200 bg-white p-3 text-left text-xs dark:border-slate-800 dark:bg-slate-900">
                          <p className="font-semibold text-slate-800 dark:text-slate-100">
                            {selectedQrAccount.bankName || 'Bank Transfer Details'}
                          </p>
                          {selectedQrAccount.payeeName && (
                            <p className="mt-0.5 text-slate-600 dark:text-slate-300">A/C Name: {selectedQrAccount.payeeName}</p>
                          )}
                          {selectedQrAccount.accountNumber && (
                            <p className="mt-0.5 font-mono text-slate-700 dark:text-slate-200">
                              A/C: {selectedQrAccount.accountNumber}
                            </p>
                          )}
                          {selectedQrAccount.ifsc && (
                            <p className="mt-0.5 font-mono text-slate-700 dark:text-slate-200">
                              IFSC: {selectedQrAccount.ifsc}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2.5 border-t border-slate-200 bg-white/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:justify-end sm:px-6 sm:py-4 dark:border-slate-800 dark:bg-[#0B1220]/95">
              <button
                type="button"
                onClick={() => setStep('FORM')}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 sm:flex-none dark:border-slate-700 dark:text-slate-300"
              >
                Back
              </button>
              <button
                type="button"
                disabled={!selectedQrAccount}
                onClick={() => {
                  if (selectedQrAccount) {
                    setAmount(qrAmount);
                    setMethod(selectedQrAccount.kind === 'BANK' && !selectedQrAccount.upiId ? 'BANK' : 'UPI');
                    if (!notes.trim()) {
                      setNotes(`Collected via ${selectedQrAccount.label}`);
                    }
                  }
                  setStep('FORM');
                }}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50 sm:flex-none"
              >
                Payment Received · Fill UTR
              </button>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm sm:text-xs dark:border-slate-800 dark:bg-slate-950">
              <dl className="space-y-2">
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">Tenant</dt>
                  <dd className="min-w-0 truncate font-semibold text-slate-900 dark:text-slate-100">
                    {formatTitleCase(target.tenantName)}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">Room / Bed</dt>
                  <dd className="font-medium text-slate-800 dark:text-slate-200">{roomBedText}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">Rent Month / Invoice</dt>
                  <dd className="font-medium text-slate-800 dark:text-slate-200">
                    {effectiveTarget.periodLabel
                      ? allocationMode === 'FIFO' && canUseFifo
                        ? effectiveTarget.periodLabel
                        : `${effectiveTarget.periodLabel} (${effectiveTarget.invoiceNumber})`
                      : effectiveTarget.invoiceNumber}
                  </dd>
                </div>
                {allocationMode === 'FIFO' && fifoPreview && fifoPreview.allocations.length > 0 && (
                  <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 p-2 text-[11px]">
                    <p className="mb-1 font-semibold text-emerald-900 dark:text-emerald-200">
                      FIFO Split Across Months
                    </p>
                    {fifoPreview.allocations.map((line) => (
                      <div key={line.invoiceId} className="flex justify-between gap-2 py-0.5">
                        <span className="text-slate-700 dark:text-slate-300">{line.periodLabel}</span>
                        <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                          {formatINR(line.appliedAmount)}{' '}
                          ({line.remainingAfter === 0 ? 'Cleared' : `${formatINR(line.remainingAfter)} left`})
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                <div className="border-t border-slate-200 pt-2 dark:border-slate-800" />
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">Total Rent Due</dt>
                  <dd className="font-mono font-medium text-slate-900 dark:text-slate-100">
                    {formatINR(preview.totalRentDue)}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">Previously Paid</dt>
                  <dd className="font-mono font-medium text-emerald-700 dark:text-emerald-400">
                    {formatINR(preview.previouslyPaid)}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">Current Balance</dt>
                  <dd className="font-mono font-medium text-slate-900 dark:text-slate-100">
                    {formatINR(preview.currentBalance)}
                  </dd>
                </div>
                <div className="flex justify-between gap-4 rounded-lg bg-emerald-50 px-2.5 py-2 dark:bg-emerald-950/40">
                  <dt className="font-semibold text-emerald-900 dark:text-emerald-200">New Payment Amount</dt>
                  <dd className="font-mono text-sm font-bold text-emerald-700 dark:text-emerald-300">
                    {formatINR(preview.newPaymentAmount)}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="font-medium text-slate-700 dark:text-slate-300">Remaining Balance</dt>
                  <dd
                    className={`font-mono font-semibold ${
                      preview.remainingAfterPayment === 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    {formatINR(preview.remainingAfterPayment)}
                  </dd>
                </div>
                <div className="border-t border-slate-200 pt-2 dark:border-slate-800" />
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">Method & Date</dt>
                  <dd className="font-medium text-slate-800 dark:text-slate-200">
                    {method} · {paidAt}
                    {reference.trim() ? ` · ${reference.trim()}` : ''}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">Send WhatsApp payment receipt</dt>
                  <dd className="font-semibold text-slate-900 dark:text-slate-100">
                    {sendWhatsappReceipt ? 'Yes' : 'No'}
                  </dd>
                </div>
              </dl>
            </div>
            </div>

            <div className="flex shrink-0 items-center gap-2.5 border-t border-slate-200 bg-white/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:justify-end sm:px-6 sm:py-4 dark:border-slate-800 dark:bg-[#0B1220]/95">
              <button
                type="button"
                disabled={busy}
                onClick={() => setStep('FORM')}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 sm:flex-none dark:border-slate-700 dark:text-slate-300"
              >
                Back to Edit
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleFinalConfirm()}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60 sm:flex-none"
              >
                <CheckCircle2 className="h-4 w-4" />
                {busy ? 'Recording Payment...' : 'Save Payment'}
              </button>
            </div>
          </div>
        )}
      </div>
    </AccessibleModal>
  );
}
