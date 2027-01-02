import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, ExternalLink, MessageCircle, Send, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { ApiError, apiFetch } from '../../lib/api';
import { formatIndianPhone, formatINR, formatTitleCase, isExternalMessagingDisabled } from '../../lib/format';
import { buildWhatsAppDirectShareUrl } from '../../lib/whatsappTemplates';
import { AccessibleModal } from '../ui/AccessibleModal';

export type ManualWhatsappMessageType = 'RENT_REMINDER' | 'TENANT_ADMISSION' | 'PAYMENT_RECEIPT';

export interface ManualWhatsappTarget {
  tenantId: number;
  tenantName: string;
  phone?: string | null;
  invoiceId?: number;
  invoiceNumber?: string;
  paymentId?: number;
  balanceDue?: number;
  paidAmount?: number;
  whatsappOptedOut?: boolean;
  defaultType?: ManualWhatsappMessageType;
  waFallbackUrl?: string | null;
}

interface WhatsAppQuotaStatus {
  free_messages_used: number;
  free_messages_remaining: number;
  free_messages_total: number;
  rechargeRequired: boolean;
}

interface ManualSendResponse {
  ok: boolean;
  status: 'SENT' | 'QUEUED' | 'FAILED' | 'SKIPPED' | 'BLOCKED';
  code?: string;
  reason?: string | null;
  error?: string;
  providerMessageId?: string | null;
  outboxId?: number | null;
  rechargeRequired?: boolean;
  free_messages_remaining?: number;
  free_messages_used?: number;
  free_messages_total?: number;
}

const MESSAGE_OPTIONS: Array<{
  value: ManualWhatsappMessageType;
  label: string;
  description: string;
}> = [
  {
    value: 'RENT_REMINDER',
    label: 'Rent Due / Overdue Reminder',
    description: 'Sends approved due or overdue template with balance & due date. Uses monthly free quota or wallet.',
  },
  {
    value: 'TENANT_ADMISSION',
    label: 'Welcome & Joining Confirmation',
    description: 'Re-sends the hostel welcome template with room/bed details and tenant portal instructions.',
  },
  {
    value: 'PAYMENT_RECEIPT',
    label: 'Latest Payment Receipt',
    description: 'Sends the payment receipt template for the most recent active approved payment on this account.',
  },
];

export function SendManualWhatsappModal({
  target,
  onClose,
  onSent,
}: {
  target: ManualWhatsappTarget;
  onClose: () => void;
  onSent?: (result: ManualSendResponse) => void;
}) {
  const { user, organization } = useAuth();
  const { showToast } = useToast();
  const automationEnabled = Boolean(organization?.whatsappAutomationEnabled);
  const [messageType, setMessageType] = useState<ManualWhatsappMessageType>(
    target.defaultType || (target.balanceDue && target.balanceDue > 0 ? 'RENT_REMINDER' : 'TENANT_ADMISSION')
  );
  const [quota, setQuota] = useState<WhatsAppQuotaStatus | null>(null);
  const [sending, setSending] = useState(false);
  const [resultError, setResultError] = useState<string | null>(null);
  const [rechargeNeeded, setRechargeNeeded] = useState(false);
  const [sentInfo, setSentInfo] = useState<string | null>(null);

  useEffect(() => {
    setMessageType(
      target.defaultType || (target.balanceDue && target.balanceDue > 0 ? 'RENT_REMINDER' : 'TENANT_ADMISSION')
    );
    setResultError(null);
    setRechargeNeeded(false);
    setSentInfo(null);
  }, [target]);

  useEffect(() => {
    if (user?.role !== 'OWNER') return;
    let live = true;
    apiFetch<WhatsAppQuotaStatus>('/api/whatsapp/status')
      .then((res) => {
        if (live) {
          setQuota(res);
          if (res.rechargeRequired && messageType === 'RENT_REMINDER') {
            setRechargeNeeded(true);
          }
        }
      })
      .catch(() => {
        // Non-blocking quota preview
      });
    return () => {
      live = false;
    };
  }, [user?.role, messageType]);

  const missingPhone = !target.phone || !target.phone.trim();
  const optedOut = Boolean(target.whatsappOptedOut);
  const canSendOfficial = automationEnabled && !missingPhone && !optedOut;
  const fallbackDirectHref =
    target.waFallbackUrl ||
    (!missingPhone && !isExternalMessagingDisabled()
      ? buildWhatsAppDirectShareUrl(
          target.phone,
          target.balanceDue && target.balanceDue > 0
            ? `Hi ${formatTitleCase(target.tenantName)}, friendly reminder from ${organization?.name || 'our hostel'}: your pending rent balance is ${formatINR(target.balanceDue)}.`
            : `Hi ${formatTitleCase(target.tenantName)}, update from ${organization?.name || 'our hostel'} regarding your hostel account.`
        )
      : null);

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canSendOfficial || sending) return;
    setSending(true);
    setResultError(null);
    setRechargeNeeded(false);
    setSentInfo(null);

    try {
      const response = await apiFetch<ManualSendResponse>('/api/whatsapp/send-tenant-message', {
        method: 'POST',
        body: JSON.stringify({
          tenantId: target.tenantId,
          messageType,
          ...(target.invoiceId ? { invoiceId: target.invoiceId } : {}),
          ...(target.paymentId ? { paymentId: target.paymentId } : {}),
        }),
      });
      if (typeof response.free_messages_remaining === 'number' && typeof response.free_messages_total === 'number') {
        setQuota((prev) => ({
          free_messages_used: response.free_messages_used ?? prev?.free_messages_used ?? 0,
          free_messages_remaining: response.free_messages_remaining!,
          free_messages_total: response.free_messages_total!,
          rechargeRequired: Boolean(response.rechargeRequired),
        }));
      }
      const msg =
        response.status === 'SENT'
          ? `WhatsApp message delivered to ${formatTitleCase(target.tenantName)}.`
          : `WhatsApp message queued for ${formatTitleCase(target.tenantName)}.`;
      setSentInfo(msg);
      showToast(msg);
      onSent?.(response);
    } catch (err) {
      if (err instanceof ApiError) {
        const data = err.data as ManualSendResponse | undefined;
        if (err.status === 402 || data?.rechargeRequired) {
          setRechargeNeeded(true);
        }
        if (typeof data?.free_messages_remaining === 'number' && typeof data?.free_messages_total === 'number') {
          setQuota((prev) => ({
            free_messages_used: data.free_messages_used ?? prev?.free_messages_used ?? 0,
            free_messages_remaining: data.free_messages_remaining!,
            free_messages_total: data.free_messages_total!,
            rechargeRequired: Boolean(data.rechargeRequired),
          }));
        }
        setResultError(err.message || 'Could not send WhatsApp message.');
      } else {
        setResultError(err instanceof Error ? err.message : 'Could not send WhatsApp message.');
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <AccessibleModal
      open
      onClose={onClose}
      ariaLabelledBy="manual-whatsapp-modal-title"
      busy={sending}
    >
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-6 shadow-2xl sm:rounded-2xl dark:border dark:border-slate-800 dark:bg-[#0B1220]">
      <div className="mb-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/10 text-[#065F46] dark:bg-emerald-500/20 dark:text-emerald-400">
            <MessageCircle className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 id="manual-whatsapp-modal-title" className="font-display text-base font-bold text-slate-900 dark:text-white">
              Send WhatsApp Message
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Official PGMantra WhatsApp Business delivery
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close WhatsApp modal"
          className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <form onSubmit={handleSend} className="space-y-4">
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-950">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-semibold text-slate-900 dark:text-white">
                {formatTitleCase(target.tenantName)}
              </p>
              <p className="mt-0.5 text-slate-500 dark:text-slate-400">
                {missingPhone ? 'No phone number on file' : formatIndianPhone(target.phone)}
              </p>
            </div>
            {(target.invoiceNumber || typeof target.balanceDue === 'number') && (
              <div className="text-right">
                {target.invoiceNumber && (
                  <p className="font-mono font-medium text-slate-700 dark:text-slate-300">{target.invoiceNumber}</p>
                )}
                {typeof target.balanceDue === 'number' && (
                  <p className="font-mono font-semibold text-rose-700 dark:text-rose-400">
                    Due: {formatINR(target.balanceDue)}
                  </p>
                )}
              </div>
            )}
          </div>
          {quota && quota.free_messages_total > 0 && (
            <div className="mt-2.5 flex items-center justify-between border-t border-slate-200 pt-2 text-[11px] text-slate-600 dark:border-slate-800 dark:text-slate-300">
              <span>Monthly WhatsApp allowance</span>
              <span className="font-semibold">
                {quota.free_messages_remaining} / {quota.free_messages_total} free left this month
              </span>
            </div>
          )}
          {!automationEnabled && (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2 text-[11px] text-emerald-800 dark:border-slate-800 dark:text-emerald-300">
              <span>Automation is OFF — open personal WhatsApp for free (₹0)</span>
              <Link to="/dashboard/settings" onClick={onClose} className="font-semibold underline">
                Enable in Settings
              </Link>
            </div>
          )}
        </div>

        {missingPhone && (
          <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/30 dark:text-amber-200">
            Add a valid mobile number to {formatTitleCase(target.tenantName)}&apos;s profile before sending an official WhatsApp message.
          </div>
        )}

        {optedOut && (
          <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-800/70 dark:bg-rose-950/30 dark:text-rose-200">
            This student opted out of WhatsApp messages (STOP). Official WhatsApp sending is paused to respect resident consent.
          </div>
        )}

        <fieldset className="space-y-2">
          <legend className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Choose Template Message
          </legend>
          {MESSAGE_OPTIONS.map((opt) => {
            const active = messageType === opt.value;
            return (
              <label
                key={opt.value}
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition ${
                  active
                    ? 'border-[#065F46] bg-emerald-50/70 dark:border-emerald-500 dark:bg-emerald-950/30'
                    : 'border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700'
                }`}
              >
                <input
                  type="radio"
                  name="manualWhatsappMessageType"
                  value={opt.value}
                  checked={active}
                  onChange={() => {
                    setMessageType(opt.value);
                    setResultError(null);
                    setSentInfo(null);
                  }}
                  className="mt-0.5 accent-[#065F46]"
                />
                <span>
                  <span className="block font-semibold text-slate-900 dark:text-white">{opt.label}</span>
                  <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                    {opt.description}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>

        {resultError && (
          <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-800/70 dark:bg-rose-950/30 dark:text-rose-200">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="space-y-1.5">
                <p>{resultError}</p>
                {rechargeNeeded && user?.role === 'OWNER' && (
                  <Link
                    to="/dashboard/notification-billing"
                    onClick={onClose}
                    className="inline-flex items-center rounded-md bg-rose-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-800"
                  >
                    Recharge Notification Wallet
                  </Link>
                )}
              </div>
            </div>
          </div>
        )}

        {sentInfo && (
          <div role="status" className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-medium text-emerald-900 dark:border-emerald-800/70 dark:bg-emerald-950/30 dark:text-emerald-200">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{sentInfo}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-20 pt-3 dark:border-slate-800">
          <div>
            {fallbackDirectHref && !isExternalMessagingDisabled() && (
              <a
                href={fallbackDirectHref}
                target="_blank"
                rel="noreferrer"
                className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
                  !automationEnabled || rechargeNeeded
                    ? 'bg-[#10B981] text-slate-950 hover:bg-emerald-400'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                }`}
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>Open in WhatsApp (Free — ₹0)</span>
              </a>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={!canSendOfficial || sending}
              title={
                !automationEnabled
                  ? 'Turn on WhatsApp Automation in Settings to send via official Cloud API'
                  : undefined
              }
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              <span>{sending ? 'Sending...' : 'Send via PGMantra WhatsApp'}</span>
            </button>
          </div>
        </div>
      </form>
      </div>
    </AccessibleModal>
  );
}
