import { RefreshCw } from 'lucide-react';

export type WhatsappReceiptStatus =
  | 'NOT_SENT'
  | 'PENDING'
  | 'QUEUED'
  | 'PROCESSING'
  | 'UNKNOWN'
  | 'SENT'
  | 'DELIVERED'
  | 'READ'
  | 'FAILED'
  | 'SKIPPED';

export interface WhatsappReceiptInfo {
  enabled: boolean;
  status: WhatsappReceiptStatus;
  receiptNumber: string;
  outboxId: number | null;
  reason: string | null;
  canRetry: boolean;
}

export function describeWhatsappReceiptStatus(info: WhatsappReceiptInfo): {
  label: string;
  toneClass: string;
} {
  switch (info.status) {
    case 'READ':
      return {
        label: 'WhatsApp Read',
        toneClass: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
      };
    case 'DELIVERED':
      return {
        label: 'WhatsApp Delivered',
        toneClass: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
      };
    case 'SENT':
      return {
        label: 'WhatsApp Sent',
        toneClass: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
      };
    case 'PENDING':
    case 'QUEUED':
    case 'PROCESSING':
    case 'UNKNOWN':
      return {
        label: 'Receipt Queued',
        toneClass: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
      };
    case 'FAILED':
      return {
        label: 'WhatsApp Failed',
        toneClass: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800',
      };
    case 'SKIPPED':
      return {
        label: 'Receipt Skipped',
        toneClass: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
      };
    default:
      return {
        label: 'Receipt Not Sent',
        toneClass: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700',
      };
  }
}

export function WhatsappReceiptBadge({
  receipt,
  isReversed = false,
  retrying = false,
  onRetry,
}: {
  receipt?: WhatsappReceiptInfo | null;
  isReversed?: boolean;
  retrying?: boolean;
  onRetry?: () => void;
}) {
  if (!receipt || isReversed) return null;

  const { label, toneClass } = describeWhatsappReceiptStatus(receipt);
  const actionLabel = receipt.status === 'NOT_SENT' ? 'Send WhatsApp' : 'Retry Receipt';

  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5">
      <span
        title={receipt.reason || undefined}
        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${toneClass}`}
      >
        {label}
      </span>
      {receipt.canRetry && onRetry && (
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-60 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300 dark:hover:bg-emerald-950/40"
        >
          <RefreshCw className={`h-2.5 w-2.5 ${retrying ? 'animate-spin' : ''}`} />
          {retrying ? 'Sending...' : actionLabel}
        </button>
      )}
      {receipt.reason && (receipt.status === 'FAILED' || receipt.status === 'SKIPPED') && (
        <span className="text-[10px] text-slate-500 dark:text-slate-400">{receipt.reason}</span>
      )}
    </div>
  );
}
