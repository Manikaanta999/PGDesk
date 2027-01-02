import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  CheckCircle2,
  MessageCircle,
  Send,
  Sparkles,
  Wallet,
  X,
} from 'lucide-react';
import { AccessibleModal } from '../ui/AccessibleModal';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';
import {
  AUTOMATION_TRIGGER_OPTIONS,
  DEFAULT_AUTOMATION_TRIGGERS_STATE,
  estimateMonthlyWhatsAppCost,
  formatPaiseToInr,
  type WhatsAppAutomationTriggersState,
} from '../../lib/whatsappTemplates';
import { ManualWhatsAppBuilderModal } from '../whatsapp/ManualWhatsAppBuilderModal';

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
  whatsappUnitPricePaise?: number;
  whatsappAutomationEnabled?: boolean;
  whatsappAutomationTriggers?: Partial<WhatsAppAutomationTriggersState>;
  activeResidentsCount?: number;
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

function normalizeTriggers(
  raw?: Partial<WhatsAppAutomationTriggersState> | null
): WhatsAppAutomationTriggersState {
  return {
    rentReminder: raw?.rentReminder ?? DEFAULT_AUTOMATION_TRIGGERS_STATE.rentReminder,
    paymentReceipt: raw?.paymentReceipt ?? DEFAULT_AUTOMATION_TRIGGERS_STATE.paymentReceipt,
    overdueReminder: raw?.overdueReminder ?? DEFAULT_AUTOMATION_TRIGGERS_STATE.overdueReminder,
    proofRejectedOrReversed:
      raw?.proofRejectedOrReversed ?? DEFAULT_AUTOMATION_TRIGGERS_STATE.proofRejectedOrReversed,
    tenantInvite: raw?.tenantInvite ?? DEFAULT_AUTOMATION_TRIGGERS_STATE.tenantInvite,
  };
}

export function WhatsAppIntegrationCard() {
  const { showToast } = useToast();
  const { refreshSession } = useAuth();
  const [status, setStatus] = useState<WhatsAppStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingAutomation, setSavingAutomation] = useState(false);

  const [automationEnabled, setAutomationEnabled] = useState(false);
  const [triggers, setTriggers] = useState<WhatsAppAutomationTriggersState>(
    DEFAULT_AUTOMATION_TRIGGERS_STATE
  );
  const [estimatorResidents, setEstimatorResidents] = useState(0);

  const [testModalOpen, setTestModalOpen] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [testPhone, setTestPhone] = useState('');
  const [testTemplate, setTestTemplate] = useState('hello_world');
  const [sendingTest, setSendingTest] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);

  const loadIntegrationState = useCallback(async () => {
    setLoading(true);
    try {
      const statusRes = await apiFetch<WhatsAppStatusResponse>('/api/whatsapp/status');
      setStatus(statusRes);
      setAutomationEnabled(Boolean(statusRes.whatsappAutomationEnabled));
      setTriggers(normalizeTriggers(statusRes.whatsappAutomationTriggers));
      setEstimatorResidents(Math.max(0, statusRes.activeResidentsCount ?? 0));
    } catch {
      // Keep non-fatal inline state so other Settings panels stay responsive.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadIntegrationState();
  }, [loadIntegrationState]);

  const unitPricePaise =
    status?.whatsappUnitPricePaise ??
    (status?.perMessageCostPaise ? Number(status.perMessageCostPaise) : 14);
  const freeTotal = status?.freeMessagesTotal ?? status?.free_messages_total ?? 0;
  const freeUsed = status?.freeMessagesUsed ?? status?.free_messages_used ?? 0;
  const freeRemaining =
    status?.freeMessagesRemaining ??
    status?.free_messages_remaining ??
    Math.max(0, freeTotal - freeUsed);
  const freeQuotaExhausted = Boolean(status?.freeQuotaExhausted ?? freeRemaining === 0);
  const rechargeRequired = Boolean(status?.rechargeRequired);
  const usedPct = freeTotal > 0 ? Math.min(100, Math.round((freeUsed / freeTotal) * 100)) : 0;

  const estimate = estimateMonthlyWhatsAppCost({
    residentCount: estimatorResidents,
    triggers,
    unitPricePaise,
  });

  const persistAutomationChange = async (
    nextEnabled: boolean,
    nextTriggers: WhatsAppAutomationTriggersState
  ) => {
    setSavingAutomation(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        whatsappAutomationEnabled: boolean;
        whatsappAutomationTriggers: WhatsAppAutomationTriggersState;
      }>('/api/whatsapp/automation', {
        method: 'PATCH',
        body: JSON.stringify({
          whatsappAutomationEnabled: nextEnabled,
          whatsappAutomationTriggers: nextTriggers,
        }),
      });
      setAutomationEnabled(res.whatsappAutomationEnabled);
      setTriggers(normalizeTriggers(res.whatsappAutomationTriggers));
      await refreshSession();
      showToast(
        res.whatsappAutomationEnabled
          ? 'WhatsApp Automation turned ON.'
          : 'Switched to Free Manual WhatsApp Mode (₹0).',
        'success'
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to save WhatsApp automation setting.',
        'error'
      );
      await loadIntegrationState();
    } finally {
      setSavingAutomation(false);
    }
  };

  const handleToggleAutomation = (next: boolean) => {
    setAutomationEnabled(next);
    void persistAutomationChange(next, triggers);
  };

  const handleToggleTrigger = (key: keyof WhatsAppAutomationTriggersState) => {
    const nextTriggers = { ...triggers, [key]: !triggers[key] };
    setTriggers(nextTriggers);
    void persistAutomationChange(automationEnabled, nextTriggers);
  };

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

  const walletAvailablePaise = Number(BigInt(status?.walletAvailablePaise || '0'));

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4 dark:border-slate-800">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <MessageCircle className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              WhatsApp Notifications &amp; Cost Control
            </h2>
            <span
              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                automationEnabled
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-200/80 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              {automationEnabled ? 'Automation ON' : 'OFF · Free Manual Mode (₹0)'}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Turn ON automated Cloud API delivery at{' '}
            <strong className="text-slate-800 dark:text-slate-200">
              {formatPaiseToInr(unitPricePaise, true)}/message
            </strong>
            , or keep it OFF to send free group notices &amp; 1-tap WhatsApp links at ₹0 cost.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setBuilderOpen(true)}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-500/20 dark:text-emerald-300"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>WhatsApp Group Message (Free)</span>
          </button>
          <Link
            to="/dashboard/notification-billing"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <Wallet className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>Wallet ({formatPaiseToInr(walletAvailablePaise, true)})</span>
          </Link>
        </div>
      </div>

      {loading ? (
        <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
          Loading WhatsApp automation &amp; cost settings…
        </p>
      ) : (
        <div className="mt-4 space-y-5">
          {/* Master Mode Switch */}
          <div className="grid gap-3 sm:grid-cols-2">
            <button
              type="button"
              disabled={savingAutomation}
              onClick={() => handleToggleAutomation(false)}
              aria-pressed={!automationEnabled}
              className={`min-h-[68px] rounded-xl border p-3.5 text-left transition ${
                !automationEnabled
                  ? 'border-[#10B981] bg-emerald-50/80 ring-1 ring-[#10B981]/40 dark:bg-emerald-950/30'
                  : 'border-slate-200 bg-slate-50/60 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/60'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900 dark:text-white">
                  Free Manual Mode (OFF)
                </span>
                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                  ₹0 / month
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                Zero automatic Cloud API charges. Use Universal Group Builder &amp; 1-tap student WhatsApp links.
              </p>
            </button>

            <button
              type="button"
              disabled={savingAutomation}
              onClick={() => handleToggleAutomation(true)}
              aria-pressed={automationEnabled}
              className={`min-h-[68px] rounded-xl border p-3.5 text-left transition ${
                automationEnabled
                  ? 'border-[#10B981] bg-emerald-50/80 ring-1 ring-[#10B981]/40 dark:bg-emerald-950/30'
                  : 'border-slate-200 bg-slate-50/60 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/60'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900 dark:text-white">
                  WhatsApp Automation (ON)
                </span>
                <span className="rounded-full bg-slate-200 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                  {formatPaiseToInr(unitPricePaise, true)} / msg
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                Auto-sends official reminders &amp; receipts from PGMantra Wallet when wallet balance covers triggers.
              </p>
            </button>
          </div>

          {!automationEnabled && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-950 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200">
              <div className="min-w-0 flex-1">
                <p className="font-semibold">
                  Manual Mode Active — No automatic Cloud API WhatsApp charges
                </p>
                <p className="mt-0.5 text-emerald-800 dark:text-emerald-300">
                  Open the Universal Hostel Group Message Builder to copy or share live dues &amp; join links in your hostel WhatsApp group for free.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBuilderOpen(true)}
                className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg bg-[#065F46] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#064E3B]"
              >
                <MessageCircle className="h-3.5 w-3.5" />
                <span>Open Group Builder</span>
              </button>
            </div>
          )}

          {automationEnabled && freeQuotaExhausted && rechargeRequired && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                <div>
                  <p className="font-semibold">
                    Wallet balance is empty — automated WhatsApp sends are paused (manual WhatsApp still works for free).
                  </p>
                  <p className="mt-0.5">
                    Recharge your Notification Wallet to resume automatic messages at {formatPaiseToInr(unitPricePaise, true)}/msg, or switch to Free Manual Mode above.
                  </p>
                </div>
              </div>
              <Link
                to="/dashboard/notification-billing"
                className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg bg-rose-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-800"
              >
                <span>Recharge Wallet</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          )}

          {/* Live Cost Estimator */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/70">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Calculator className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Live Monthly Cost Estimator
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Active residents in your hostel: <strong>{status?.activeResidentsCount ?? 0}</strong> · Rate: <strong>{formatPaiseToInr(unitPricePaise, true)}/msg</strong>
                  </p>
                </div>
              </div>
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-right">
                <p className="text-[11px] font-medium text-emerald-800 dark:text-emerald-300">
                  {estimate.residentCount} residents × {estimate.enabledTriggerCount} triggers ={' '}
                  <strong>{estimate.estimatedMessagesPerMonth} msgs/mo</strong>
                </p>
                <p className="font-mono text-base font-bold text-[#065F46] dark:text-emerald-300">
                  ~{estimate.formattedMonthlyInr}/month
                </p>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-3">
              <label htmlFor="wa-estimator-residents" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Residents count preview:
              </label>
              <input
                id="wa-estimator-residents"
                type="number"
                min={0}
                max={5000}
                value={estimatorResidents}
                onChange={(e) => setEstimatorResidents(Math.max(0, Number(e.target.value) || 0))}
                className="h-9 w-24 rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
              {(status?.activeResidentsCount ?? 0) !== estimatorResidents && (
                <button
                  type="button"
                  onClick={() => setEstimatorResidents(status?.activeResidentsCount ?? 0)}
                  className="text-xs font-medium text-emerald-700 hover:underline dark:text-emerald-400"
                >
                  Use actual ({status?.activeResidentsCount ?? 0})
                </button>
              )}
            </div>

            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {AUTOMATION_TRIGGER_OPTIONS.map((opt) => {
                const checked = triggers[opt.key];
                return (
                  <label
                    key={opt.key}
                    className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-xs transition ${
                      checked
                        ? 'border-emerald-500/40 bg-white dark:bg-slate-900'
                        : 'border-slate-200 bg-white/60 opacity-80 dark:border-slate-800 dark:bg-slate-900/50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={savingAutomation}
                      onChange={() => handleToggleTrigger(opt.key)}
                      className="mt-0.5 h-4 w-4 accent-[#065F46]"
                    />
                    <span className="min-w-0">
                      <span className="block font-semibold text-slate-900 dark:text-white">
                        {opt.label}
                      </span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                        {opt.description}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className={`grid gap-4 sm:grid-cols-2 ${freeTotal > 0 ? 'lg:grid-cols-3' : ''}`}>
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
                    ? 'PGMantra Official Sender Ready'
                    : 'Server WhatsApp Pending Config'}
                </span>
              </p>
            </div>

            {freeTotal > 0 && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Included Allowance Used
                </p>
                <p className="mt-1 font-mono text-sm font-semibold text-slate-900 dark:text-white">
                  {freeUsed} / {freeTotal} ({freeRemaining} left)
                </p>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                  <div
                    className={`h-full rounded-full ${
                      freeQuotaExhausted ? 'bg-amber-500' : 'bg-emerald-600'
                    }`}
                    style={{ width: `${usedPct}%` }}
                  />
                </div>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Resets {formatResetDateIst(status?.freeQuotaResetsAt ?? status?.free_quota_resets_at)}
                </p>
              </div>
            )}

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Notification Wallet Balance
              </p>
              <div className="mt-1 flex items-center justify-between gap-2">
                <p className="font-mono text-sm font-semibold text-slate-900 dark:text-white">
                  {formatPaiseToInr(walletAvailablePaise, true)}
                </p>
                {status?.platformFallbackAvailable && automationEnabled && (
                  <button
                    type="button"
                    disabled={freeQuotaExhausted && rechargeRequired}
                    onClick={() => {
                      setTestError(null);
                      setTestModalOpen(true);
                    }}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[#065F46] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50"
                  >
                    <Send className="h-3 w-3" />
                    <span>Send Test</span>
                  </button>
                )}
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                Rate: {formatPaiseToInr(unitPricePaise, true)}/msg when Automation is ON
              </p>
            </div>
          </div>
        </div>
      )}

      <ManualWhatsAppBuilderModal
        open={builderOpen}
        onClose={() => setBuilderOpen(false)}
      />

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
              Send a template message (such as Meta&apos;s <code className="font-mono">hello_world</code>) through PGMantra&apos;s central WhatsApp sender ({formatPaiseToInr(unitPricePaise, true)}/msg from wallet when free credits are zero).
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
