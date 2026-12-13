import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  MessageCircle,
  Send,
  ShieldAlert,
  Smartphone,
  Unplug,
  X,
} from 'lucide-react';
import { AccessibleModal } from '../ui/AccessibleModal';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';

declare global {
  interface Window {
    FB?: {
      init: (config: {
        appId: string;
        autoLogAppEvents?: boolean;
        xfbml?: boolean;
        version: string;
      }) => void;
      login: (
        callback: (response: { authResponse?: { code?: string }; status?: string }) => void,
        options: Record<string, unknown>
      ) => void;
    };
    fbAsyncInit?: () => void;
  }
}

interface WhatsAppPublicConfig {
  appId: string;
  embeddedSignupConfigId: string;
  graphApiVersion: string;
  embeddedSignupConfigured: boolean;
  platformFallbackAvailable: boolean;
}

interface WhatsAppStatusResponse {
  connected: boolean;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  wabaId: string | null;
  phoneNumberId: string | null;
  isCoexistence: boolean;
  usePlatformFallback: boolean;
  qualityRating: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN';
  status: 'CONNECTED' | 'DISCONNECTED' | 'RESTRICTED' | 'ERROR';
  connectedAt: string | null;
  updatedAt: string | null;
  platformFallbackAvailable: boolean;
}

function qualityBadgeTone(rating: WhatsAppStatusResponse['qualityRating']): string {
  switch (rating) {
    case 'GREEN':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-900';
    case 'YELLOW':
      return 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-900';
    case 'RED':
      return 'bg-red-50 text-red-800 border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-900';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
  }
}

function loadFacebookSdk(appId: string, version: string): Promise<NonNullable<Window['FB']>> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Facebook SDK is only available in the browser.'));
  }

  if (window.FB) {
    window.FB.init({ appId, autoLogAppEvents: true, xfbml: true, version });
    return Promise.resolve(window.FB);
  }

  return new Promise((resolve, reject) => {
    window.fbAsyncInit = () => {
      if (!window.FB) {
        reject(new Error('Facebook SDK failed to initialize.'));
        return;
      }
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: true, version });
      resolve(window.FB);
    };

    const existing = document.getElementById('facebook-jssdk');
    if (existing) return;

    const script = document.createElement('script');
    script.id = 'facebook-jssdk';
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.async = true;
    script.defer = true;
    script.onerror = () => reject(new Error('Could not load Meta Facebook SDK script.'));
    document.head?.appendChild(script);
  });
}

export function WhatsAppIntegrationCard() {
  const { showToast } = useToast();
  const [config, setConfig] = useState<WhatsAppPublicConfig | null>(null);
  const [status, setStatus] = useState<WhatsAppStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [onboardingMode, setOnboardingMode] = useState<'COEXISTENCE' | 'CLOUD_API'>('COEXISTENCE');

  const [testModalOpen, setTestModalOpen] = useState(false);
  const [testPhone, setTestPhone] = useState('');
  const [testTemplate, setTestTemplate] = useState('hello_world');
  const [useFallbackSender, setUseFallbackSender] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);

  const pendingSessionRef = useRef<{
    wabaId?: string;
    phoneNumberId?: string;
    isCoexistence?: boolean;
    code?: string;
    completed?: boolean;
  }>({});

  const loadIntegrationState = useCallback(async () => {
    setLoading(true);
    try {
      const [cfgRes, statusRes] = await Promise.all([
        apiFetch<WhatsAppPublicConfig>('/api/whatsapp/config'),
        apiFetch<WhatsAppStatusResponse>('/api/whatsapp/status'),
      ]);
      setConfig(cfgRes);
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

  const tryCompleteEmbeddedSignup = useCallback(async () => {
    const pending = pendingSessionRef.current;
    if (pending.completed || !pending.code || !pending.wabaId || !pending.phoneNumberId) {
      return;
    }
    pending.completed = true;
    setConnecting(true);
    try {
      await apiFetch('/api/whatsapp/embedded-signup/callback', {
        method: 'POST',
        body: JSON.stringify({
          code: pending.code,
          wabaId: pending.wabaId,
          phoneNumberId: pending.phoneNumberId,
          isCoexistence: Boolean(pending.isCoexistence),
        }),
      });
      showToast('WhatsApp Business connected successfully.');
      pendingSessionRef.current = {};
      await loadIntegrationState();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to finish WhatsApp Embedded Signup.',
        'error'
      );
    } finally {
      setConnecting(false);
    }
  }, [loadIntegrationState, showToast]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== 'https://www.facebook.com' && event.origin !== 'https://web.facebook.com') {
        return;
      }

      let payload: unknown = event.data;
      if (typeof payload === 'string') {
        try {
          payload = JSON.parse(payload);
        } catch {
          return;
        }
      }
      if (typeof payload !== 'object' || payload === null) return;
      const record = payload as {
        type?: unknown;
        event?: unknown;
        data?: { waba_id?: unknown; phone_number_id?: unknown; is_coexistence?: unknown };
      };
      if (record.type !== 'WA_EMBEDDED_SIGNUP') return;

      if (
        record.event === 'FINISH' ||
        record.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING'
      ) {
        const wabaId = typeof record.data?.waba_id === 'string' ? record.data.waba_id.trim() : '';
        const phoneNumberId =
          typeof record.data?.phone_number_id === 'string' ? record.data.phone_number_id.trim() : '';
        const isCoexistence =
          record.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' ||
          Boolean(record.data?.is_coexistence);

        if (wabaId && phoneNumberId) {
          pendingSessionRef.current = {
            ...pendingSessionRef.current,
            wabaId,
            phoneNumberId,
            isCoexistence,
          };
          void tryCompleteEmbeddedSignup();
        }
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [tryCompleteEmbeddedSignup]);

  const metaEnv = (import.meta as { env?: Record<string, string | undefined> }).env;
  const effectiveAppId = metaEnv?.VITE_META_APP_ID?.trim() || config?.appId || '';
  const effectiveConfigId =
    metaEnv?.VITE_META_EMBEDDED_SIGNUP_CONFIG_ID?.trim() ||
    config?.embeddedSignupConfigId ||
    '';
  const graphApiVersion = config?.graphApiVersion || 'v22.0';

  const handleConnectWhatsApp = async () => {
    if (!effectiveAppId || !effectiveConfigId) {
      showToast(
        'Meta Embedded Signup is not configured yet. Set META_APP_ID and META_EMBEDDED_SIGNUP_CONFIG_ID.',
        'error'
      );
      return;
    }

    pendingSessionRef.current = {};
    setConnecting(true);
    try {
      const fb = await loadFacebookSdk(effectiveAppId, graphApiVersion);
      fb.login(
        (response) => {
          const code = response.authResponse?.code?.trim();
          if (code) {
            pendingSessionRef.current = { ...pendingSessionRef.current, code };
            void tryCompleteEmbeddedSignup();
          } else {
            setConnecting(false);
            showToast('WhatsApp connection was cancelled before authorization.', 'error');
          }
        },
        {
          config_id: effectiveConfigId,
          response_type: 'code',
          override_default_response_type: true,
          extras: {
            setup: {},
            ...(onboardingMode === 'COEXISTENCE'
              ? { featureType: 'whatsapp_business_app_onboarding' }
              : {}),
            sessionInfoVersion: '3',
          },
        }
      );
    } catch (err) {
      setConnecting(false);
      showToast(
        err instanceof Error ? err.message : 'Unable to launch Meta WhatsApp signup.',
        'error'
      );
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    try {
      await apiFetch('/api/whatsapp/disconnect', { method: 'POST', body: JSON.stringify({}) });
      showToast('WhatsApp Business disconnected.');
      setDisconnectOpen(false);
      await loadIntegrationState();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to disconnect WhatsApp integration.',
        'error'
      );
    } finally {
      setDisconnecting(false);
    }
  };

  const handleSendTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sendingTest) return;
    setSendingTest(true);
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
          usePlatformFallback: useFallbackSender,
        }),
      });
      showToast(
        `Test WhatsApp message sent (${res.source ?? 'ORGANIZATION'} · ${res.providerMessageId ?? 'queued'}).`
      );
      setTestModalOpen(false);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Could not deliver test WhatsApp message.',
        'error'
      );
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
              WhatsApp Business Integration (Embedded Signup &amp; Coexistence)
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Connect your hostel&apos;s own +91 WhatsApp Business number via Cloud API or WhatsApp Business App Coexistence to send rent reminders and receipts directly from your number.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(status?.connected || status?.platformFallbackAvailable) && (
            <button
              type="button"
              onClick={() => {
                setUseFallbackSender(!status?.connected && Boolean(status?.platformFallbackAvailable));
                setTestModalOpen(true);
              }}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <Send className="h-3.5 w-3.5 text-[#065F46] dark:text-emerald-400" />
              <span>Send Test Message</span>
            </button>
          )}
          {status?.connected && (
            <button
              type="button"
              onClick={() => setDisconnectOpen(true)}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300"
            >
              <Unplug className="h-3.5 w-3.5" />
              <span>Disconnect</span>
            </button>
          )}
          <button
            type="button"
            disabled={loading || connecting}
            onClick={() => void handleConnectWhatsApp()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
          >
            <Smartphone className="h-3.5 w-3.5" />
            <span>
              {connecting
                ? 'Connecting...'
                : status?.connected
                  ? 'Reconnect WhatsApp'
                  : onboardingMode === 'COEXISTENCE'
                    ? 'Connect via Coexistence'
                    : 'Connect Cloud API Number'}
            </span>
          </button>
        </div>
      </div>

      <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
        <p className="text-xs font-semibold text-slate-900 dark:text-white">Onboarding Mode (Meta Embedded Signup)</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <label className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-xs ${onboardingMode === 'COEXISTENCE' ? 'border-emerald-500 bg-emerald-50/70 dark:border-emerald-700 dark:bg-emerald-950/30' : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'}`}>
            <input
              type="radio"
              name="whatsappOnboardingMode"
              checked={onboardingMode === 'COEXISTENCE'}
              onChange={() => setOnboardingMode('COEXISTENCE')}
              className="mt-0.5"
            />
            <span>
              <strong className="block text-slate-900 dark:text-white">WhatsApp Business App Coexistence</strong>
              <span className="text-slate-600 dark:text-slate-400">Keep using the WhatsApp Business mobile app on the same number alongside PGMantra automation (subject to Meta eligibility).</span>
            </span>
          </label>
          <label className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-xs ${onboardingMode === 'CLOUD_API' ? 'border-emerald-500 bg-emerald-50/70 dark:border-emerald-700 dark:bg-emerald-950/30' : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'}`}>
            <input
              type="radio"
              name="whatsappOnboardingMode"
              checked={onboardingMode === 'CLOUD_API'}
              onChange={() => setOnboardingMode('CLOUD_API')}
              className="mt-0.5"
            />
            <span>
              <strong className="block text-slate-900 dark:text-white">Dedicated Cloud API Number (API-Only)</strong>
              <span className="text-slate-600 dark:text-slate-400">Connect a dedicated Cloud API number if Coexistence is unavailable for your WhatsApp number or Meta account.</span>
            </span>
          </label>
        </div>
        <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
          When WhatsApp is disconnected or unavailable, PGMantra automatically records in-app notifications in the resident portal without charging your wallet.
        </p>
      </div>

      {loading ? (
        <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">Loading WhatsApp integration status…</p>
      ) : status?.connected ? (
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Connected Phone</p>
            <p className="mt-1 font-mono text-sm font-semibold text-slate-900 dark:text-white">
              {status.displayPhoneNumber || status.phoneNumberId}
            </p>
            {status.verifiedName && (
              <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">{status.verifiedName}</p>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">WABA ID</p>
            <p className="mt-1 font-mono text-xs font-semibold text-slate-800 dark:text-slate-200">
              {status.wabaId}
            </p>
            <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{status.status}</span>
            </p>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Connection Mode</p>
            <span
              className={`mt-1.5 inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                status.isCoexistence
                  ? 'bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:text-emerald-300'
                  : 'bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200'
              }`}
            >
              {status.isCoexistence ? 'WhatsApp Business App Coexistence' : 'Cloud API'}
            </span>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Meta Quality Rating</p>
            <span
              className={`mt-1.5 inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${qualityBadgeTone(
                status.qualityRating
              )}`}
            >
              {status.qualityRating}
            </span>
          </div>
        </div>
      ) : (
        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
          <p className="font-semibold text-slate-900 dark:text-white">No dedicated hostel WhatsApp connected yet</p>
          <p className="mt-1">
            {status?.platformFallbackAvailable
              ? 'Rent reminders can currently use the PGMantra platform fallback sender, or you can connect your own hostel +91 number using the Connect WhatsApp button above.'
              : 'Click Connect WhatsApp above to onboard your WhatsApp Business Account via Meta Embedded Signup.'}
          </p>
          {!effectiveAppId || !effectiveConfigId ? (
            <p className="mt-2 inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              <span>Set META_APP_ID / VITE_META_APP_ID and META_EMBEDDED_SIGNUP_CONFIG_ID to enable Embedded Signup.</span>
            </p>
          ) : null}
        </div>
      )}

      <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-amber-200/80 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
        <span>
          <strong>Meta Billing Reminder:</strong> Make sure a payment method is added in{' '}
          <strong>Meta Business Suite → Billing &amp; Payments</strong> for your WhatsApp Business Account so outbound rent reminders do not fail with Meta error <span className="font-mono">131042</span>.
        </span>
      </div>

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
              Send a live template message (such as Meta&apos;s <code className="font-mono">hello_world</code>) to verify WABA connectivity.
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
              {status?.platformFallbackAvailable && status?.connected && (
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={useFallbackSender}
                    onChange={(e) => setUseFallbackSender(e.target.checked)}
                  />
                  <span>Force test using PGMantra platform fallback number instead of connected WABA</span>
                </label>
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
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                <Send className="h-3.5 w-3.5" />
                <span>{sendingTest ? 'Sending...' : 'Send Test'}</span>
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      <ConfirmDialog
        open={disconnectOpen}
        title="Disconnect WhatsApp Business?"
        description="Your hostel's connected WABA token will be removed. Outbound rent reminders will revert to platform fallback (if configured) or stay in-app until reconnected."
        confirmLabel={disconnecting ? 'Disconnecting...' : 'Disconnect'}
        destructive
        loading={disconnecting}
        onConfirm={() => void handleDisconnect()}
        onCancel={() => setDisconnectOpen(false)}
      />
    </section>
  );
}
