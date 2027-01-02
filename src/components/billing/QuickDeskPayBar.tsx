import React, { useState } from 'react';
import { Banknote, Check, QrCode } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { formatINR } from '../../lib/format';
import { useToast } from '../../context/ToastContext';
import type { DeskSignoffTarget } from './DeskSignoffModal';

export interface QuickPayInvoiceTarget {
  invoiceId: number;
  tenantId?: number;
  tenantName: string;
  tenantPhone?: string | null;
  propertyName?: string | null;
  invoiceNumber: string;
  periodLabel?: string;
  balanceDue: number;
}

interface QuickDeskPayBarProps {
  target: QuickPayInvoiceTarget;
  useFifoTenantEndpoint?: boolean;
  compact?: boolean;
  onMoreClick: () => void;
  onSaved: (signoffTarget: DeskSignoffTarget) => Promise<void> | void;
}

function getTodayIst(): string {
  const now = new Date();
  const ist = new Date(now.getTime() + 330 * 60_000);
  return ist.toISOString().slice(0, 10);
}

export function QuickDeskPayBar({
  target,
  useFifoTenantEndpoint = false,
  compact = false,
  onMoreClick,
  onSaved,
}: QuickDeskPayBarProps) {
  const { showToast } = useToast();
  const [confirmMethod, setConfirmMethod] = useState<'CASH' | 'UPI' | null>(null);
  const [saving, setSaving] = useState(false);

  if (target.balanceDue <= 0) return null;

  const handleQuickSave = async (method: 'CASH' | 'UPI') => {
    if (saving) return;
    setSaving(true);
    try {
      const idempotencyKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `qpay-${target.invoiceId}-${crypto.randomUUID()}`
          : `qpay-${target.invoiceId}-${Date.now()}`;

      const bodyPayload = {
        ...(useFifoTenantEndpoint ? {} : { invoiceId: target.invoiceId }),
        amount: Math.round(target.balanceDue),
        method,
        reference: '',
        paidAt: getTodayIst(),
        notes: `Quick ${method} desk entry`,
        idempotencyKey,
        sendWhatsappReceipt: true,
      };

      const endpoint =
        useFifoTenantEndpoint && target.tenantId
          ? `/api/billing/tenants/${target.tenantId}/payments`
          : '/api/billing/payments';

      const res = await apiFetch<{
        payment: { id: number; amount: number; method: string };
        confirmUrl?: string;
      }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(bodyPayload),
      });

      showToast(`Saved ${formatINR(target.balanceDue)} (${method})`, 'success');
      setConfirmMethod(null);
      await onSaved({
        paymentId: res.payment.id,
        tenantName: target.tenantName,
        tenantPhone: target.tenantPhone ?? null,
        propertyName: target.propertyName ?? null,
        amount: res.payment.amount,
        method: res.payment.method,
        periodLabel: target.periodLabel,
        invoiceNumber: target.invoiceNumber,
        remainingBalance: Math.max(0, Math.round(target.balanceDue) - Math.round(res.payment.amount)),
        confirmUrl: res.confirmUrl,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Quick payment failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (confirmMethod) {
    return (
      <div className="inline-flex flex-wrap items-center gap-1.5 rounded-xl border border-emerald-500/45 bg-emerald-50/90 px-2 py-1 dark:border-emerald-500/40 dark:bg-emerald-950/40">
        <span className="text-[11px] font-semibold text-emerald-950 dark:text-emerald-100">
          Save {formatINR(target.balanceDue)} {confirmMethod}?
        </span>
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleQuickSave(confirmMethod)}
          className="inline-flex min-h-[30px] items-center gap-1 rounded-lg bg-[#065F46] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50"
        >
          <Check className="h-3 w-3" />
          {saving ? 'Saving...' : 'Save'}
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={() => setConfirmMethod(null)}
          className="min-h-[30px] rounded-lg px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-white/60 dark:text-slate-300"
        >
          Cancel
        </button>
      </div>
    );
  }

  return (
    <div className="inline-flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={() => setConfirmMethod('CASH')}
        title={`Mark full ${formatINR(target.balanceDue)} received in Cash`}
        className={`inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 font-semibold text-[#065F46] transition-colors hover:bg-emerald-500/20 dark:border-emerald-400/35 dark:bg-emerald-500/15 dark:text-emerald-300 ${
          compact ? 'min-h-[36px] px-2 py-1 text-[11px]' : 'min-h-[34px] px-2.5 py-1 text-xs'
        }`}
      >
        <Banknote className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>Cash {formatINR(target.balanceDue)}</span>
      </button>
      <button
        type="button"
        onClick={() => setConfirmMethod('UPI')}
        title={`Mark full ${formatINR(target.balanceDue)} received in UPI`}
        className={`inline-flex items-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/10 font-semibold text-sky-900 transition-colors hover:bg-sky-500/20 dark:border-sky-400/35 dark:bg-sky-500/15 dark:text-sky-200 ${
          compact ? 'min-h-[36px] px-2 py-1 text-[11px]' : 'min-h-[34px] px-2.5 py-1 text-xs'
        }`}
      >
        <QrCode className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>UPI</span>
      </button>
      <button
        type="button"
        onClick={onMoreClick}
        className={`rounded-lg bg-[#065F46] font-semibold text-white hover:bg-[#064E3B] whitespace-nowrap ${
          compact ? 'min-h-[36px] px-2.5 py-1 text-[11px]' : 'min-h-[34px] px-2.5 py-1.5 text-xs'
        }`}
      >
        More…
      </button>
    </div>
  );
}
