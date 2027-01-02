import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Link2,
  MessageCircle,
  QrCode,
  RefreshCw,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import { AccessibleModal } from '../ui/AccessibleModal';
import { Select } from '../ui/Select';
import { apiFetch } from '../../lib/api';
import { useToast } from '../../context/ToastContext';

interface SelfRegistrationState {
  propertyId: number;
  propertyName: string;
  slug: string;
  selfRegistrationEnabled: boolean;
  joinCode: string | null;
  joinUrl: string;
}

export interface SelfRegistrationLinkModalProps {
  open: boolean;
  onClose: () => void;
  properties: ReadonlyArray<{ id: number; name: string }>;
  initialPropertyId?: number;
}

export function SelfRegistrationLinkModal({
  open,
  onClose,
  properties,
  initialPropertyId,
}: SelfRegistrationLinkModalProps) {
  const { showToast } = useToast();
  const [selectedPropertyId, setSelectedPropertyId] = useState<number>(
    initialPropertyId || properties[0]?.id || 0
  );
  const [settings, setSettings] = useState<SelfRegistrationState | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedField, setCopiedField] = useState<'link' | 'code' | null>(null);

  useEffect(() => {
    if (!open) return;
    if (initialPropertyId) {
      setSelectedPropertyId(initialPropertyId);
    } else if (!selectedPropertyId && properties[0]?.id) {
      setSelectedPropertyId(properties[0].id);
    }
  }, [open, initialPropertyId, properties, selectedPropertyId]);

  const loadSettings = useCallback(
    async (propId: number) => {
      if (!propId) return;
      setLoading(true);
      try {
        const res = await apiFetch<SelfRegistrationState>(
          `/api/properties/${propId}/self-registration`
        );
        setSettings(res);
      } catch (err: any) {
        showToast(err?.message || 'Could not load self-registration link', 'error');
      } finally {
        setLoading(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    if (open && selectedPropertyId) {
      void loadSettings(selectedPropertyId);
    }
  }, [open, selectedPropertyId, loadSettings]);

  useEffect(() => {
    if (!settings?.joinUrl || !settings.selfRegistrationEnabled) {
      setQrDataUrl('');
      return;
    }
    let active = true;
    QRCode.toDataURL(settings.joinUrl, {
      width: 240,
      margin: 2,
      color: { dark: '#052E16', light: '#FFFFFF' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [settings?.joinUrl, settings?.selfRegistrationEnabled]);

  const updateSettings = async (payload: {
    selfRegistrationEnabled?: boolean;
    regenerateCode?: boolean;
  }) => {
    if (!selectedPropertyId || saving) return;
    setSaving(true);
    try {
      const res = await apiFetch<SelfRegistrationState>(
        `/api/properties/${selectedPropertyId}/self-registration`,
        {
          method: 'PATCH',
          body: JSON.stringify(payload),
        }
      );
      setSettings(res);
      if (payload.regenerateCode) {
        showToast(`New 4-digit Join Code generated: ${res.joinCode}`);
      } else {
        showToast(
          res.selfRegistrationEnabled
            ? 'Self-registration link is now ON.'
            : 'Self-registration link turned OFF.'
        );
      }
    } catch (err: any) {
      showToast(err?.message || 'Could not update settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = (val: string, field: 'link' | 'code') => {
    navigator.clipboard?.writeText(val).then(
      () => {
        setCopiedField(field);
        showToast(field === 'link' ? 'Registration link copied!' : 'Join code copied!');
        setTimeout(() => setCopiedField(null), 1800);
      },
      () => showToast(val, 'info')
    );
  };

  const whatsappMessage = settings?.selfRegistrationEnabled
    ? `Hi everyone! Please submit your details for ${settings.propertyName} on PGMantra:\n\n1. Open link: ${settings.joinUrl}\n2. Enter Join Code: ${settings.joinCode || ''}\n3. Fill your name, mobile, college/workplace, room #, and create your login.\n\nOnce submitted, I will verify and activate your student portal.`
    : '';

  if (!open) return null;

  return (
    <AccessibleModal
      open={open}
      onClose={onClose}
      ariaLabel="Hostel Self-Registration Link & QR"
      className="fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/65 p-0 backdrop-blur-md sm:items-center sm:p-4"
    >
      <div className="pg-modal-panel flex max-h-[92dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:rounded-2xl dark:border-slate-800 dark:bg-[#0B1220]">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-white/10">
          <div className="min-w-0">
            <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
              Self-Registration Link &amp; QR
            </h3>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Share one link + 4-digit code in your hostel WhatsApp group so students enter their own details.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close self-registration modal"
            className="flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {properties.length > 1 && (
            <div>
              <label htmlFor="self-reg-hostel" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Select Hostel
              </label>
              <Select
                id="self-reg-hostel"
                value={String(selectedPropertyId)}
                onChange={(e) => setSelectedPropertyId(Number(e.target.value))}
                className="mt-1 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                {properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </div>
          )}

          {loading ? (
            <p className="py-8 text-center text-xs text-slate-500">Loading settings...</p>
          ) : settings ? (
            <>
              <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900 dark:text-white">
                    Enable Self-Registration Link
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    {settings.selfRegistrationEnabled
                      ? 'Active — residents can submit details with the 4-digit code.'
                      : 'Paused — turn ON to share link with residents.'}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.selfRegistrationEnabled}
                  disabled={saving}
                  onClick={() =>
                    void updateSettings({
                      selfRegistrationEnabled: !settings.selfRegistrationEnabled,
                    })
                  }
                  className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                    settings.selfRegistrationEnabled
                      ? 'bg-emerald-600'
                      : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                      settings.selfRegistrationEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              {settings.selfRegistrationEnabled && (
                <>
                  {/* 4-Digit Join Code Card */}
                  <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5 dark:border-emerald-500/30 dark:bg-emerald-950/25">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-[#065F46] dark:text-emerald-300">
                          4-Digit Join Code
                        </p>
                        <p className="mt-0.5 font-mono text-2xl font-bold tracking-[0.3em] text-slate-900 dark:text-white">
                          {settings.joinCode || '----'}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {settings.joinCode && (
                          <button
                            type="button"
                            onClick={() => handleCopy(settings.joinCode!, 'code')}
                            className="pg-btn-secondary min-h-10 px-3 py-1.5 text-xs"
                          >
                            {copiedField === 'code' ? (
                              <Check className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            <span>Copy</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void updateSettings({ regenerateCode: true })}
                          title="Generate a new 4-digit code"
                          className="inline-flex min-h-10 items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${saving ? 'animate-spin' : ''}`} />
                          <span>Rotate</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Registration Link */}
                  <div>
                    <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Registration Link
                    </p>
                    <div className="mt-1.5 flex gap-2">
                      <div className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200">
                        <Link2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        <span className="truncate font-mono">{settings.joinUrl}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(settings.joinUrl, 'link')}
                        className="pg-btn-secondary min-h-10 shrink-0 px-3 text-xs"
                      >
                        {copiedField === 'link' ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        <span>Copy</span>
                      </button>
                    </div>
                  </div>

                  {/* Share on WhatsApp */}
                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(whatsappMessage)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="pg-btn-primary inline-flex min-h-11 w-full items-center justify-center gap-2 px-4 py-2 text-xs font-semibold"
                  >
                    <MessageCircle className="h-4 w-4" />
                    <span>Share Link &amp; Code on WhatsApp</span>
                  </a>

                  {/* QR Code */}
                  {qrDataUrl && (
                    <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4 text-center dark:border-slate-800 dark:bg-slate-950/60">
                      <div className="flex items-center justify-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                        <QrCode className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                        <span>Hostel Noticeboard QR Code</span>
                      </div>
                      <img
                        src={qrDataUrl}
                        alt={`QR code for ${settings.propertyName} self-registration`}
                        className="mx-auto h-44 w-44 rounded-xl border border-slate-200 bg-white p-2"
                      />
                      <p className="font-mono text-xs font-bold text-slate-700 dark:text-slate-300">
                        Code: {settings.joinCode}
                      </p>
                      <a
                        href={qrDataUrl}
                        download={`pgmantra-join-${settings.slug}.png`}
                        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Download QR</span>
                      </a>
                    </div>
                  )}
                </>
              )}
            </>
          ) : null}
        </div>

        <div className="flex justify-end border-t border-slate-200 px-5 py-3 dark:border-white/10">
          <button
            type="button"
            onClick={onClose}
            className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
          >
            Done
          </button>
        </div>
      </div>
    </AccessibleModal>
  );
}
