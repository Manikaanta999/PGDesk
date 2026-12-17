import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  MessageCircle,
  Send,
  Wallet,
  X,
} from 'lucide-react';
import { AccessibleModal } from '../ui/AccessibleModal';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';

interface WhatsAppStatusResponse {
  connected: boolean;
  centralSender?: boolean;
  mode?: string;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  platformFallbackAvailable: boolean;
  free_messages_total?: number;
  free_messages_used?: number;
  free_messages_remaining?: number;
  free_quota_period?: string;
  free_quota_timezone?: string;
  free_quota_resets_at?: string;
  freeMessagesTotal?: number;
  freeMessagesUsed?: number;
  freeMessagesRemaining?: number;
  freeQuotaExhausted?: boolean;
  freeQuotaPeriod?: string;
  freeQuotaTimezone?: string;
  freeQuotaResetsAt?: string;
  walletAvailablePaise?: string;
  perMessageCostPaise?: string;
  rechargeRequired?: boolean;
}

function formatResetDateIst(isoString: string | undefined): string {
  if (!isoString) return '1st of next month (IST)';
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return '1st of next month (IST)';
  return `${new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(parsed)} (IST)`;
}

function formatPaiseAsInr(paiseRaw: string | undefined): string {
  const num = Number(BigInt(paiseRaw || '0')) / 100;
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(num);
}

export function WhatsAppIntegrationCard() {
  const { showToast } = useToast();
  const [status, setStatus] = useState<WhatsAppStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const [testModalOpen, setTestModalOpen] = useState(false);
  const [testPhone, setTestPhone] = useState('');
  const [testTemplate, setTestTemplate] = useState('hello_world');
  const [sendingTest, setSendingTest] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);

  const loadIntegrationState = useCallback(async () => {
    setLoading(true);
    try {
      const statusRes = await apiFetch<WhatsAppStatusResponse>('/api/whatsapp/status');
      setStatus(statusRes);
    } catch {
      // Keep non-fatal inline state so other Settings panels stay responsive.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadIntegrationState();
  }, [loadIntegrationState]);

  const freeTotal = status?.freeMessagesTotal ?? status?.free_messages_total ?? 150;
  const freeUsed = status?.freeMessagesUsed ?? status?.free_messages_used ?? 0;
  const freeRemaining =
    status?.freeMessagesRemaining ?? status?.free_messages_remaining ?? Math.max(0, freeTotal - freeUsed);
  const freeQuotaExhausted = Boolean(status?.freeQuotaExhausted ?? freeRemaining === 0);
  const rechargeRequired = Boolean(status?.rechargeRequired);
  const usedPct = freeTotal > 0 ? Math.min(100, Math.round((freeUsed / freeTotal) * 100)) : 0;

  const handleSendTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sendingTest) return;
    setSendingTest(true);
    setTestError(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        source?: string;
        providerMessageId?: string | null;
      }>('/api/whatsapp/test-message', {
        method: 'POST',
        body: JSON.stringify({
          to: testPhone,
          templateName: testTemplate.trim() || 'hello_world',
        }),
      });
      showToast(
        `Test WhatsApp message sent via PGMantra (${res.providerMessageId ?? 'queued'}).`
      );
      setTestModalOpen(false);
      await loadIntegrationState();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Could not deliver test WhatsApp message.';
      setTestError(message);
      showToast(message, 'error');
    } finally {
      setSendingTest(false);
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4 dark:border-slate-800">
        <div>
          <div className="flex items-center gap-2">
            <MessageCircle className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              PGMantra Central WhatsApp Notifications
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Rent reminders, payment receipts, tenant alerts, and subscription notices are sent automatically from PGMantra&apos;s official WhatsApp sender with your hostel name — includes 150 free messages every calendar month (resets on the 1st, IST).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/dashboard/notification-billing"
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-[#065F46] hover:bg-emerald-100 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300"
          >
            <Wallet className="h-3.5 w-3.5" />
            <span>Notification Wallet</span>
          </Link>
          {status?.platformFallbackAvailable && (
            <button
              type="button"
              disabled={freeQuotaExhausted && rechargeRequired}
              onClick={() => {
                setTestError(null);
                setTestModalOpen(true);
              }}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#065F46] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              <span>Send Test Message</span>
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
          Loading WhatsApp sender and free allowance status…
        </p>
      ) : (
        <div className="mt-4 space-y-4">
          {freeQuotaExhausted && rechargeRequired && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                <div>
                  <p className="font-semibold">
                    Your 150 monthly free WhatsApp messages limit is over.
                  </p>
                  <p className="mt-0.5">
                    Outgoing WhatsApp messages are paused for this month because your monthly free quota is exhausted and wallet balance is insufficient. Recharge your wallet to send immediately, or wait until reset on {formatResetDateIst(status?.freeQuotaResetsAt ?? status?.free_quota_resets_at)}.
                  </p>
                </div>
              </div>
              <Link
                to="/dashboard/notification-billing"
                className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg bg-rose-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-800"
              >
                <span>Recharge Wallet</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Sender Status
              </p>
              <p className="mt-1 inline-flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-white">
                <CheckCircle2
                  className={`h-4 w-4 ${
                    status?.platformFallbackAvailable
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-500'
                  }`}
                />
                <span>
                  {status?.platformFallbackAvailable
                    ? 'PGMantra Central Sender Ready'
                    : 'Server WhatsApp Pending Config'}
                </span>
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Monthly Free Allowance Used
              </p>
              <p className="mt-1 font-mono text-sm font-semibold text-slate-900 dark:text-white">
                {freeUsed} / {freeTotal} / month
              </p>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                <div
                  className={`h-full rounded-full ${
                    freeQuotaExhausted ? 'bg-amber-500' : 'bg-emerald-600'
                  }`}
                  style={{ width: `${usedPct}%` }}
                />
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Monthly Free Remaining
              </p>
              <p className="mt-1 font-mono text-sm font-semibold text-[#065F46] dark:text-emerald-400">
                {freeRemaining} remaining
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                Resets {formatResetDateIst(status?.freeQuotaResetsAt ?? status?.free_quota_resets_at)}
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Notification Wallet Balance
              </p>
              <p className="mt-1 font-mono text-sm font-semibold text-slate-900 dark:text-white">
                {formatPaiseAsInr(status?.walletAvailablePaise)}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                Rate after 150/mo free: {formatPaiseAsInr(status?.perMessageCostPaise || '14')}/msg
              </p>
            </div>
          </div>
        </div>
      )}

      {testModalOpen && (
        <AccessibleModal
          open
          busy={sendingTest}
          onClose={() => setTestModalOpen(false)}
          ariaLabel="Send Test WhatsApp Message"
        >
          <form
            onSubmit={handleSendTest}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between pb-3">
              <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                Send Test WhatsApp Message
              </h3>
              <button
                type="button"
                onClick={() => setTestModalOpen(false)}
                aria-label="Close test message modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Send a template message (such as Meta&apos;s <code className="font-mono">hello_world</code>) through PGMantra&apos;s central WhatsApp sender. Counts against your 150 monthly free allowance or wallet balance.
            </p>
            <div className="mt-4 space-y-3">
              <div>
                <label htmlFor="wa-test-phone" className="block text-xs font-medium">
                  Recipient Mobile Number (+91 or 10 digits) *
                </label>
                <input
                  id="wa-test-phone"
                  required
                  type="tel"
                  placeholder="9848012345"
                  value={testPhone}
                  onChange={(e) => setTestPhone(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="wa-test-template" className="block text-xs font-medium">
                  Template Name
                </label>
                <input
                  id="wa-test-template"
                  required
                  value={testTemplate}
                  onChange={(e) => setTestTemplate(e.target.value)}
                  placeholder="hello_world"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-emerald-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              {testError && (
                <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                  <p>{testError}</p>
                  {testError.toLowerCase().includes('recharge') && (
                    <Link
                      to="/dashboard/notification-billing"
                      className="mt-1.5 inline-block font-semibold underline"
                    >
                      Go to Notification Wallet →
                    </Link>
                  )}
                </div>
              )}
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTestModalOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={sendingTest}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
              >
                <Send className="h-3.5 w-3.5" />
                <span>{sendingTest ? 'Sending...' : 'Send Test'}</span>
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}
    </section>
  );
}
