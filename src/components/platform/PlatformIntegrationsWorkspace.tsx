import { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  Mail,
  MessageSquare,
  RefreshCw,
  Send,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { formatDateTimeIST } from '../../lib/format';
import { useToast } from '../../context/ToastContext';

type IntegrationsHealthResponse = {
  checkedAt: string;
  checkedAtIst: string;
  liveProbeExecuted: boolean;
  localAuthTestMode: boolean;
  email: {
    configured: boolean;
    fromAddress: string;
    fromDomain: string | null;
    apiReachable: boolean;
    domainVerified: boolean | null;
    domainStatus: string;
    webhookSecretConfigured: boolean;
    message: string;
    metrics: {
      queuedOrPending: number;
      sentOrDelivered: number;
      failed: number;
      skipped: number;
      bounced: number;
      complained: number;
      suppressed: number;
      lastSentAt: string | null;
      lastFailedAt: string | null;
      lastError: string | null;
    };
  };
  whatsapp: {
    configured: boolean;
    apiReachable: boolean;
    displayPhoneNumber: string | null;
    verifiedName: string | null;
    qualityRating: string | null;
    configuredTemplates: string[];
    subscriptionTemplates?: Array<{
      eventKind: string;
      envKey: string;
      configuredTemplateName: string | null;
      metaApprovalStatus: 'APPROVED' | 'UNVERIFIED' | 'MISSING' | 'REJECTED' | 'NOT_APPROVED';
      metaCategory: string | null;
      metaLanguage: string | null;
    }>;
    missingSubscriptionTemplateBlockers?: string[];
    metaAppSecretConfigured?: boolean;
    embeddedSignupConfigured: boolean;
    embeddedSignupPartial?: boolean;
    webhookVerifyConfigured: boolean;
    tokenEncryptionConfigured: boolean;
    message: string;
    metrics: {
      connectedOrganizations: number;
      queuedOrPending: number;
      sentOrDelivered: number;
      failed: number;
      lastSentAt: string | null;
      lastError: string | null;
    };
  };
  subscriptionAlerts?: {
    queuedOrPending: number;
    sentOrDelivered: number;
    failed: number;
    platformCostPaise: string;
    lastSentAt: string | null;
    lastError: string | null;
    recentFailures: Array<{
      id: number;
      organizationId: number;
      organizationName: string | null;
      eventKind: string | null;
      status: string;
      attemptCount: number;
      lastError: string | null;
      providerErrorCode: string | null;
      updatedAt: string;
    }>;
  };
  razorpay: {
    configured: boolean;
    mode: 'TEST' | 'LIVE' | 'UNCONFIGURED';
    webhookConfigured: boolean;
    liveModeApproved: boolean;
    apiReachable: boolean;
    message: string;
    metrics: {
      webhookTotal: number;
      webhookProcessed: number;
      webhookFailed: number;
      lastWebhookAt: string | null;
      paymentAttemptsTotal: number;
      paymentSucceeded: number;
      paymentFailed: number;
      lastPaymentAt: string | null;
    };
  };
};

type TestSendFeedback = {
  ok: boolean;
  status: string;
  providerMessageId?: string;
  message: string;
  disclaimer: string;
};

export function PlatformIntegrationsWorkspace() {
  const { showToast } = useToast();
  const [health, setHealth] = useState<IntegrationsHealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [probing, setProbing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [testEmailAddress, setTestEmailAddress] = useState('');
  const [testEmailNote, setTestEmailNote] = useState('');
  const [sendingEmail, setSendingEmail] = useState(false);
  const [emailFeedback, setEmailFeedback] = useState<TestSendFeedback | null>(null);

  const [testPhone, setTestPhone] = useState('');
  const [testTemplateType, setTestTemplateType] = useState<
    'PAYMENT_CONFIRMATION' | 'RENT_REMINDER' | 'TENANT_ADMISSION' | 'COMPLAINT_STATUS'
  >('PAYMENT_CONFIRMATION');
  const [sendingWa, setSendingWa] = useState(false);
  const [waFeedback, setWaFeedback] = useState<TestSendFeedback | null>(null);
  const [retryingAlertId, setRetryingAlertId] = useState<number | null>(null);

  const loadHealth = useCallback(async (checkProviders: boolean) => {
    if (checkProviders) {
      setProbing(true);
    } else {
      setLoading(true);
    }
    try {
      const data = await apiFetch<IntegrationsHealthResponse>(
        `/api/platform/integrations/health${checkProviders ? '?checkProviders=1' : ''}`
      );
      setHealth(data);
      setError(null);
      if (checkProviders) {
        showToast('Live provider connectivity checks completed.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Integration health could not be loaded.');
    } finally {
      setLoading(false);
      setProbing(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadHealth(false);
  }, [loadHealth]);

  const handleTestEmail = async (event: FormEvent) => {
    event.preventDefault();
    setSendingEmail(true);
    setEmailFeedback(null);
    try {
      const result = await apiFetch<TestSendFeedback>('/api/platform/integrations/test-email', {
        method: 'POST',
        body: JSON.stringify({ toEmail: testEmailAddress, note: testEmailNote }),
      });
      setEmailFeedback(result);
      showToast(result.message);
      void loadHealth(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Test email failed.';
      setEmailFeedback({
        ok: false,
        status: 'FAILED',
        message: msg,
        disclaimer: 'Check RESEND_API_KEY, verified sender domain, and webhook logs.',
      });
      showToast(msg, 'error');
    } finally {
      setSendingEmail(false);
    }
  };

  const handleTestWhatsApp = async (event: FormEvent) => {
    event.preventDefault();
    setSendingWa(true);
    setWaFeedback(null);
    try {
      const result = await apiFetch<TestSendFeedback>('/api/platform/integrations/test-whatsapp', {
        method: 'POST',
        body: JSON.stringify({ phone: testPhone, templateType: testTemplateType }),
      });
      setWaFeedback(result);
      showToast(result.message);
      void loadHealth(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Test WhatsApp send failed.';
      setWaFeedback({
        ok: false,
        status: 'FAILED',
        message: msg,
        disclaimer: 'Ensure platform fallback credentials and Meta approved template names are set.',
      });
      showToast(msg, 'error');
    } finally {
      setSendingWa(false);
    }
  };

  const handleRetrySubscriptionAlert = async (outboxId: number) => {
    setRetryingAlertId(outboxId);
    try {
      const result = await apiFetch<{ ok: boolean; message: string }>(
        `/api/platform/integrations/subscription-notifications/${outboxId}/retry`,
        { method: 'POST' }
      );
      showToast(result.message || 'Subscription alert queued for retry.');
      void loadHealth(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Subscription notification retry failed.', 'error');
    } finally {
      setRetryingAlertId(null);
    }
  };

  const cardClass = 'pg-card-static p-5';
  const inputClass =
    'mt-1 w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white';

  const statusPill = (ok: boolean, labelOk: string, labelBad: string) => (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
        ok
          ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200'
          : 'bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
      }`}
    >
      {ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
      <span>{ok ? labelOk : labelBad}</span>
    </span>
  );

  const renderResendPill = (h: IntegrationsHealthResponse) => {
    const verified =
      h.email.configured &&
      h.email.webhookSecretConfigured &&
      !h.localAuthTestMode &&
      h.liveProbeExecuted &&
      h.email.apiReachable &&
      h.email.domainVerified === true;
    if (verified) return statusPill(true, 'Verified & Active', '');
    const label = !h.email.configured
      ? 'Unconfigured'
      : h.localAuthTestMode
        ? 'Disabled (Test Mode)'
        : !h.liveProbeExecuted
          ? 'Keys Set · Check Required'
          : !h.email.apiReachable
            ? 'API Unreachable'
            : h.email.domainVerified !== true
              ? 'Domain Unverified'
              : 'Webhook Secret Missing';
    return statusPill(false, '', label);
  };

  const renderWhatsAppPill = (h: IntegrationsHealthResponse) => {
    const verified =
      h.whatsapp.configured &&
      h.whatsapp.webhookVerifyConfigured &&
      Boolean(h.whatsapp.metaAppSecretConfigured) &&
      h.whatsapp.configuredTemplates.length > 0 &&
      !h.localAuthTestMode &&
      h.liveProbeExecuted &&
      h.whatsapp.apiReachable;
    if (verified) return statusPill(true, 'Verified & Active', '');
    const label = !h.whatsapp.configured
      ? 'Unconfigured'
      : h.localAuthTestMode
        ? 'Disabled (Test Mode)'
        : !h.liveProbeExecuted
          ? 'Keys Set · Check Required'
          : !h.whatsapp.apiReachable
            ? 'API Unreachable'
            : h.whatsapp.configuredTemplates.length === 0
              ? 'Templates Missing'
              : 'Webhook / Secret Incomplete';
    return statusPill(false, '', label);
  };

  const renderRazorpayPill = (h: IntegrationsHealthResponse) => {
    const verified =
      h.razorpay.configured &&
      h.razorpay.webhookConfigured &&
      h.liveProbeExecuted &&
      h.razorpay.apiReachable;
    if (verified) return statusPill(true, `${h.razorpay.mode} · Verified`, '');
    const label = !h.razorpay.configured
      ? 'Unconfigured'
      : !h.razorpay.webhookConfigured
        ? 'Webhook Secret Missing'
        : !h.liveProbeExecuted
          ? `${h.razorpay.mode} · Check Required`
          : 'API Unreachable';
    return statusPill(false, '', label);
  };

  return (
    <div className="space-y-6">
      <section className={cardClass}>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold">Provider &amp; Integration Health</h2>
            <p className="mt-1 text-sm text-slate-500">
              Monitor Resend Email, Meta WhatsApp Cloud API, and Razorpay configuration, outbox delivery counters, and webhooks.
              No secret values are ever exposed here.
            </p>
            {health && (
              <p className="mt-1 text-xs text-slate-500">
                Snapshot: {health.checkedAtIst} IST
                {health.localAuthTestMode ? ' · Local auth test mode active (live external delivery disabled)' : ''}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={probing || loading}
            onClick={() => void loadHealth(true)}
            className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50 sm:w-auto"
          >
            <RefreshCw className={`h-4 w-4 ${probing ? 'animate-spin' : ''}`} />
            <span>{probing ? 'Checking Live APIs…' : 'Check Live Provider Connectivity'}</span>
          </button>
        </div>

        {error && (
          <p role="alert" className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
            {error}
          </p>
        )}
      </section>

      {loading && !health ? (
        <div className={cardClass}>
          <p className="py-8 text-center text-sm text-slate-500">Loading integration health metrics…</p>
        </div>
      ) : health ? (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {/* Resend Email */}
          <section className={`${cardClass} min-w-0`}>
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <Mail className="h-5 w-5 text-emerald-700 dark:text-emerald-400" />
                <h3 className="text-base font-semibold">Resend Email</h3>
              </div>
              {renderResendPill(health)}
            </div>
            <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">{health.email.message}</p>
            <dl className="mt-4 space-y-2 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="shrink-0 text-slate-500">Sender identity</dt>
                <dd className="min-w-0 break-all text-right font-mono">{health.email.fromAddress}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">API reachability</dt>
                <dd className="font-semibold">
                  {health.liveProbeExecuted ? (health.email.apiReachable ? 'Reachable' : 'Unreachable') : 'Not probed'}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Domain status</dt>
                <dd className="font-semibold">{health.email.domainStatus}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Webhook signature secret</dt>
                <dd>{health.email.webhookSecretConfigured ? 'Configured' : 'Missing'}</dd>
              </div>
              <div className="flex justify-between gap-2 border-t pt-2 dark:border-slate-800">
                <dt className="text-slate-500">Outbox sent / delivered</dt>
                <dd className="font-mono font-semibold">{health.email.metrics.sentOrDelivered}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Queued / Pending</dt>
                <dd className="font-mono">{health.email.metrics.queuedOrPending}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Failed / Bounced / Complained / Suppressed</dt>
                <dd className="font-mono">
                  {health.email.metrics.failed} / {health.email.metrics.bounced} / {health.email.metrics.complained} / {health.email.metrics.suppressed}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Last sent</dt>
                <dd>{health.email.metrics.lastSentAt ? formatDateTimeIST(health.email.metrics.lastSentAt) : '—'}</dd>
              </div>
            </dl>
            {health.email.metrics.lastError && (
              <p className="mt-3 rounded-lg bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                Last error: {health.email.metrics.lastError}
              </p>
            )}
          </section>

          {/* Meta WhatsApp */}
          <section className={`${cardClass} min-w-0`}>
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <MessageSquare className="h-5 w-5 text-emerald-700 dark:text-emerald-400" />
                <h3 className="text-base font-semibold">Meta WhatsApp Cloud API</h3>
              </div>
              {renderWhatsAppPill(health)}
            </div>
            <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">{health.whatsapp.message}</p>
            <dl className="mt-4 space-y-2 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">API reachability</dt>
                <dd className="font-semibold">
                  {health.liveProbeExecuted ? (health.whatsapp.apiReachable ? 'Reachable' : 'Unreachable') : 'Not probed'}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Connected customer orgs</dt>
                <dd className="font-mono font-semibold">{health.whatsapp.metrics.connectedOrganizations}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Embedded Signup / Encryption</dt>
                <dd>
                  {health.whatsapp.embeddedSignupConfigured
                    ? 'Ready'
                    : health.whatsapp.embeddedSignupPartial
                      ? 'Partial'
                      : 'Unconfigured'}{' '}
                  / {health.whatsapp.tokenEncryptionConfigured ? 'AES-GCM Ready' : 'Invalid / Missing Key'}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Webhook verify / App secret</dt>
                <dd>
                  {health.whatsapp.webhookVerifyConfigured ? 'Verify Set' : 'Verify Missing'} /{' '}
                  {health.whatsapp.metaAppSecretConfigured ? 'Secret Set' : 'Secret Missing'}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="shrink-0 text-slate-500">Configured templates</dt>
                <dd className="min-w-0 break-all text-right font-mono">
                  {health.whatsapp.configuredTemplates.length ? health.whatsapp.configuredTemplates.join(', ') : 'None'}
                </dd>
              </div>
              {health.whatsapp.displayPhoneNumber && (
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">Sender number</dt>
                  <dd className="font-mono">
                    {health.whatsapp.displayPhoneNumber} ({health.whatsapp.qualityRating || 'UNKNOWN'})
                  </dd>
                </div>
              )}
              <div className="flex justify-between gap-2 border-t pt-2 dark:border-slate-800">
                <dt className="text-slate-500">Outbox sent / delivered</dt>
                <dd className="font-mono font-semibold">{health.whatsapp.metrics.sentOrDelivered}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Queued / Failed</dt>
                <dd className="font-mono">
                  {health.whatsapp.metrics.queuedOrPending} / {health.whatsapp.metrics.failed}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Last sent</dt>
                <dd>{health.whatsapp.metrics.lastSentAt ? formatDateTimeIST(health.whatsapp.metrics.lastSentAt) : '—'}</dd>
              </div>
            </dl>
            {health.whatsapp.metrics.lastError && (
              <p className="mt-3 rounded-lg bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                Last error: {health.whatsapp.metrics.lastError}
              </p>
            )}
          </section>

          {/* Razorpay */}
          <section className={`${cardClass} min-w-0`}>
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <CreditCard className="h-5 w-5 text-emerald-700 dark:text-emerald-400" />
                <h3 className="text-base font-semibold">Razorpay Billing</h3>
              </div>
              {renderRazorpayPill(health)}
            </div>
            <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">{health.razorpay.message}</p>
            <dl className="mt-4 space-y-2 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">API reachability</dt>
                <dd className="font-semibold">
                  {health.liveProbeExecuted ? (health.razorpay.apiReachable ? 'Reachable' : 'Unreachable') : 'Not probed'}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Webhook signature secret</dt>
                <dd>{health.razorpay.webhookConfigured ? 'Configured' : 'Missing'}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Live mode approved</dt>
                <dd>{health.razorpay.liveModeApproved ? 'Yes' : 'No (Test safe)'}</dd>
              </div>
              <div className="flex justify-between gap-2 border-t pt-2 dark:border-slate-800">
                <dt className="text-slate-500">Webhooks processed / failed</dt>
                <dd className="font-mono font-semibold">
                  {health.razorpay.metrics.webhookProcessed} / {health.razorpay.metrics.webhookFailed} (of {health.razorpay.metrics.webhookTotal})
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Last webhook</dt>
                <dd>{health.razorpay.metrics.lastWebhookAt ? formatDateTimeIST(health.razorpay.metrics.lastWebhookAt) : '—'}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Payment attempts succeeded / failed</dt>
                <dd className="font-mono">
                  {health.razorpay.metrics.paymentSucceeded} / {health.razorpay.metrics.paymentFailed} (of {health.razorpay.metrics.paymentAttemptsTotal})
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Last payment attempt</dt>
                <dd>{health.razorpay.metrics.lastPaymentAt ? formatDateTimeIST(health.razorpay.metrics.lastPaymentAt) : '—'}</dd>
              </div>
            </dl>
          </section>
        </div>
      ) : null}

      {/* Platform-to-Owner Subscription WhatsApp Alerts */}
      {health && (
        <section className={cardClass} aria-labelledby="sub-wa-alerts-title">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 id="sub-wa-alerts-title" className="text-base font-semibold">
                Platform Subscription WhatsApp Alerts (PGMantra WABA Only)
              </h3>
              <p className="mt-1 text-xs text-slate-500">
                Payment confirmations, renewal reminders, payment failures, and expiry alerts are routed exclusively via PGMantra&apos;s official WhatsApp Business Account at platform cost (₹0.00 to hostel wallets; never email or owner WABA).
              </p>
            </div>
            {health.subscriptionAlerts && (
              <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                Platform cost: ₹{(Number(health.subscriptionAlerts.platformCostPaise) / 100).toFixed(2)}
              </span>
            )}
          </div>
          {health.whatsapp.missingSubscriptionTemplateBlockers &&
            health.whatsapp.missingSubscriptionTemplateBlockers.length > 0 && (
              <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-100">
                <p className="font-semibold">Meta-approved Utility templates required before live sends:</p>
                <p className="mt-1 font-mono">
                  {health.whatsapp.missingSubscriptionTemplateBlockers.join(', ')}
                </p>
              </div>
            )}
          {health.subscriptionAlerts && (
            <>
              <div className="mt-3 grid gap-3 text-xs sm:grid-cols-3">
                <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
                  <span className="text-slate-500">Sent / delivered</span>
                  <p className="mt-1 font-mono text-base font-semibold">{health.subscriptionAlerts.sentOrDelivered}</p>
                </div>
                <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
                  <span className="text-slate-500">Queued / pending</span>
                  <p className="mt-1 font-mono text-base font-semibold">{health.subscriptionAlerts.queuedOrPending}</p>
                </div>
                <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
                  <span className="text-slate-500">Failed / blocked</span>
                  <p className="mt-1 font-mono text-base font-semibold text-rose-700 dark:text-rose-400">{health.subscriptionAlerts.failed}</p>
                </div>
              </div>
              {health.subscriptionAlerts.recentFailures.length > 0 && (
                <>
                  {/* Mobile Failure Cards */}
                  <div className="mt-3 space-y-2.5 md:hidden">
                    {health.subscriptionAlerts.recentFailures.map((row) => (
                      <article
                        key={row.id}
                        className="rounded-xl border border-slate-200 bg-[#FAFCFB] p-3 text-xs dark:border-slate-800 dark:bg-slate-950/60"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-semibold text-slate-900 dark:text-white">
                            {row.organizationName || `Org #${row.organizationId}`}
                          </span>
                          <span className="shrink-0 rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] dark:bg-slate-800">
                            {row.status}
                          </span>
                        </div>
                        <p className="mt-1 font-mono text-slate-500">
                          {row.eventKind || 'SUBSCRIPTION_ALERT'}
                        </p>
                        <p className="mt-1 break-words text-rose-700 dark:text-rose-400">
                          {row.lastError || '—'}
                        </p>
                        <div className="mt-2.5 flex items-center justify-between gap-2">
                          <span className="text-[11px] text-slate-500 tabular-nums">
                            {formatDateTimeIST(row.updatedAt)}
                          </span>
                          <button
                            type="button"
                            disabled={retryingAlertId === row.id}
                            onClick={() => void handleRetrySubscriptionAlert(row.id)}
                            className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-3 py-1 font-semibold hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900"
                          >
                            {retryingAlertId === row.id ? 'Retrying…' : 'Retry'}
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>

                  {/* Desktop Failure Table */}
                  <div className="mt-3 hidden overflow-x-auto rounded-lg border md:block dark:border-slate-800">
                    <table className="w-full min-w-[680px] text-left text-xs">
                      <thead>
                        <tr className="border-b text-slate-500 dark:border-slate-800">
                          <th className="p-2">Hostel</th>
                          <th className="p-2">Event</th>
                          <th className="p-2">Status</th>
                          <th className="p-2">Failure reason</th>
                          <th className="p-2">Updated</th>
                          <th className="p-2">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {health.subscriptionAlerts.recentFailures.map((row) => (
                          <tr key={row.id} className="border-b dark:border-slate-800">
                            <td className="p-2 font-medium">{row.organizationName || `Org #${row.organizationId}`}</td>
                            <td className="p-2 font-mono">{row.eventKind || 'SUBSCRIPTION_ALERT'}</td>
                            <td className="p-2">{row.status}</td>
                            <td className="p-2 text-rose-700 dark:text-rose-400">{row.lastError || '—'}</td>
                            <td className="p-2">{formatDateTimeIST(row.updatedAt)}</td>
                            <td className="p-2">
                              <button
                                type="button"
                                disabled={retryingAlertId === row.id}
                                onClick={() => void handleRetrySubscriptionAlert(row.id)}
                                className="rounded-lg border px-2.5 py-1 font-semibold hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
                              >
                                {retryingAlertId === row.id ? 'Retrying…' : 'Retry'}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </>
          )}
        </section>
      )}

      {/* Admin Diagnostic Test Dispatch */}
      <div className="grid gap-5 lg:grid-cols-2">
        <section className={cardClass}>
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
            <h3 className="text-base font-semibold">Send Admin Test Email</h3>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Validates email syntax/domain and triggers a live Resend API call when configured outside local test mode.
          </p>
          <form onSubmit={handleTestEmail} className="mt-4 space-y-3">
            <label className="block text-xs font-semibold">
              Recipient Email
              <input
                type="email"
                required
                placeholder="owner-or-admin@gmail.com"
                value={testEmailAddress}
                onChange={(e) => setTestEmailAddress(e.target.value)}
                className={inputClass}
              />
            </label>
            <label className="block text-xs font-semibold">
              Diagnostic Note (optional)
              <input
                maxLength={300}
                placeholder="Post-DNS verification check"
                value={testEmailNote}
                onChange={(e) => setTestEmailNote(e.target.value)}
                className={inputClass}
              />
            </label>
            <button
              type="submit"
              disabled={sendingEmail}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              <span>{sendingEmail ? 'Dispatching…' : 'Send Test Email'}</span>
            </button>
          </form>
          {emailFeedback && (
            <div
              className={`mt-4 rounded-xl border p-3 text-xs ${
                emailFeedback.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200'
                  : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200'
              }`}
            >
              <p className="font-semibold">
                Status: {emailFeedback.status}
                {emailFeedback.providerMessageId ? ` · ID: ${emailFeedback.providerMessageId}` : ''}
              </p>
              <p className="mt-1">{emailFeedback.message}</p>
              <p className="mt-1 opacity-80">{emailFeedback.disclaimer}</p>
            </div>
          )}
        </section>

        <section className={cardClass}>
          <div className="flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
            <h3 className="text-base font-semibold">Send Admin Test WhatsApp</h3>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Sends an approved Meta WhatsApp template using the configured platform fallback credentials.
          </p>
          <form onSubmit={handleTestWhatsApp} className="mt-4 space-y-3">
            <label className="block text-xs font-semibold">
              10-Digit Indian Mobile Number
              <input
                type="tel"
                required
                placeholder="9876543210"
                value={testPhone}
                onChange={(e) => setTestPhone(e.target.value)}
                className={inputClass}
              />
            </label>
            <label className="block text-xs font-semibold">
              Approved Meta Template Type
              <select
                value={testTemplateType}
                onChange={(e) =>
                  setTestTemplateType(
                    e.target.value as
                      | 'PAYMENT_CONFIRMATION'
                      | 'RENT_REMINDER'
                      | 'TENANT_ADMISSION'
                      | 'COMPLAINT_STATUS'
                  )
                }
                className={inputClass}
              >
                <option value="PAYMENT_CONFIRMATION">PAYMENT_CONFIRMATION</option>
                <option value="RENT_REMINDER">RENT_REMINDER</option>
                <option value="TENANT_ADMISSION">TENANT_ADMISSION</option>
                <option value="COMPLAINT_STATUS">COMPLAINT_STATUS</option>
              </select>
            </label>
            <button
              type="submit"
              disabled={sendingWa}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              <span>{sendingWa ? 'Sending…' : 'Send Test WhatsApp'}</span>
            </button>
          </form>
          {waFeedback && (
            <div
              className={`mt-4 rounded-xl border p-3 text-xs ${
                waFeedback.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200'
                  : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200'
              }`}
            >
              <p className="font-semibold">
                Status: {waFeedback.status}
                {waFeedback.providerMessageId ? ` · ID: ${waFeedback.providerMessageId}` : ''}
              </p>
              <p className="mt-1">{waFeedback.message}</p>
              <p className="mt-1 opacity-80">{waFeedback.disclaimer}</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
