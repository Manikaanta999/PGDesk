import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Image as ImageIcon,
  Link2,
  MessageCircle,
  QrCode,
  RefreshCw,
  Share2,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import { AccessibleModal } from '../ui/AccessibleModal';
import { Select } from '../ui/Select';
import { apiFetch } from '../../lib/api';
import {
  buildJoinWhatsappInviteText,
  dataUrlToPngFile,
  renderShareableJoinBanner,
  type JoinBannerVariant,
} from '../../lib/joinBannerImage';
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
  const [bannerStyle, setBannerStyle] = useState<JoinBannerVariant>('WHATSAPP_SQUARE');
  const [bannerPreviewUrl, setBannerPreviewUrl] = useState<string>('');
  const [generatingBanner, setGeneratingBanner] = useState(false);
  const [sharingBanner, setSharingBanner] = useState(false);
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

  useEffect(() => {
    if (!settings?.joinUrl || !settings.selfRegistrationEnabled || !qrDataUrl) {
      setBannerPreviewUrl('');
      return;
    }
    let active = true;
    setGeneratingBanner(true);
    renderShareableJoinBanner({
      propertyName: settings.propertyName,
      slug: settings.slug,
      joinUrl: settings.joinUrl,
      joinCode: settings.joinCode,
      qrDataUrl,
      variant: bannerStyle,
    })
      .then((url) => {
        if (active) setBannerPreviewUrl(url);
      })
      .catch(() => {
        if (active) setBannerPreviewUrl('');
      })
      .finally(() => {
        if (active) setGeneratingBanner(false);
      });
    return () => {
      active = false;
    };
  }, [
    settings?.propertyName,
    settings?.slug,
    settings?.joinUrl,
    settings?.joinCode,
    settings?.selfRegistrationEnabled,
    qrDataUrl,
    bannerStyle,
  ]);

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
    ? buildJoinWhatsappInviteText({
        propertyName: settings.propertyName,
        joinUrl: settings.joinUrl,
        joinCode: settings.joinCode,
      })
    : '';

  const bannerFilename = settings
    ? bannerStyle === 'POSTER_A4'
      ? `pgmantra-poster-${settings.slug}.png`
      : `pgmantra-admission-banner-${settings.slug}.png`
    : 'pgmantra-admission-banner.png';

  const handleDownloadBanner = async () => {
    if (!settings || !qrDataUrl) return;
    try {
      const url =
        bannerPreviewUrl ||
        (await renderShareableJoinBanner({
          propertyName: settings.propertyName,
          slug: settings.slug,
          joinUrl: settings.joinUrl,
          joinCode: settings.joinCode,
          qrDataUrl,
          variant: bannerStyle,
        }));
      const link = document.createElement('a');
      link.href = url;
      link.download = bannerFilename;
      link.click();
      showToast(
        bannerStyle === 'POSTER_A4'
          ? 'Printable A4 poster downloaded!'
          : 'WhatsApp share banner image downloaded!'
      );
    } catch {
      showToast('Could not generate banner image. Use Download QR instead.', 'error');
    }
  };

  const handleShareBannerAndLink = async () => {
    if (!settings || !qrDataUrl || sharingBanner) return;
    setSharingBanner(true);
    try {
      const url =
        bannerPreviewUrl ||
        (await renderShareableJoinBanner({
          propertyName: settings.propertyName,
          slug: settings.slug,
          joinUrl: settings.joinUrl,
          joinCode: settings.joinCode,
          qrDataUrl,
          variant: bannerStyle,
        }));
      const file = await dataUrlToPngFile(url, bannerFilename);
      const nav = typeof navigator !== 'undefined' ? navigator : undefined;
      if (nav?.share && (!nav.canShare || nav.canShare({ files: [file] }))) {
        await nav.share({
          title: `${settings.propertyName} — PGMantra Admission`,
          text: whatsappMessage,
          files: [file],
        });
        showToast('Shared admission banner & invite link!');
        return;
      }

      // Desktop fallback: download banner image + copy invite text + open WhatsApp
      const link = document.createElement('a');
      link.href = url;
      link.download = bannerFilename;
      link.click();
      await navigator.clipboard?.writeText(whatsappMessage).catch(() => undefined);
      window.open(
        `https://wa.me/?text=${encodeURIComponent(whatsappMessage)}`,
        '_blank',
        'noopener,noreferrer'
      );
      showToast('Banner downloaded & invite link copied — attach the PNG in WhatsApp!');
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        showToast('Could not open share sheet. Use Download Image + WhatsApp below.', 'error');
      }
    } finally {
      setSharingBanner(false);
    }
  };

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

                  {/* Shareable PGMantra Hostel Admission Banner + QR */}
                  {qrDataUrl && (
                    <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950/60">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                          <ImageIcon className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                          <span>PGMantra Admission Banner &amp; QR</span>
                        </div>
                        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-[11px] font-semibold dark:border-slate-700 dark:bg-slate-900">
                          <button
                            type="button"
                            onClick={() => setBannerStyle('WHATSAPP_SQUARE')}
                            className={`rounded-md px-2.5 py-1 transition ${
                              bannerStyle === 'WHATSAPP_SQUARE'
                                ? 'bg-[#065F46] text-white'
                                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                            }`}
                          >
                            WhatsApp Banner (1:1)
                          </button>
                          <button
                            type="button"
                            onClick={() => setBannerStyle('POSTER_A4')}
                            className={`rounded-md px-2.5 py-1 transition ${
                              bannerStyle === 'POSTER_A4'
                                ? 'bg-[#065F46] text-white'
                                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                            }`}
                          >
                            Wall Poster (A4)
                          </button>
                        </div>
                      </div>

                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Custom-generated for <strong>{settings.propertyName}</strong> with your admission form link, QR code, and join code.
                      </p>

                      <div className="flex items-center justify-center rounded-xl border border-slate-200 bg-white p-2 dark:border-slate-800 dark:bg-[#050A14]">
                        {bannerPreviewUrl ? (
                          <img
                            src={bannerPreviewUrl}
                            alt={`${settings.propertyName} PGMantra admission QR banner`}
                            className={`mx-auto rounded-lg object-contain ${
                              bannerStyle === 'POSTER_A4' ? 'max-h-72 w-auto' : 'max-h-64 w-auto'
                            }`}
                          />
                        ) : (
                          <div className="flex flex-col items-center gap-2 py-8 text-xs text-slate-500">
                            <img
                              src={qrDataUrl}
                              alt={`QR code for ${settings.propertyName} self-registration`}
                              className="h-36 w-36 rounded-xl border border-slate-200 bg-white p-2"
                            />
                            <span>{generatingBanner ? 'Creating hostel banner image...' : `Code: ${settings.joinCode}`}</span>
                          </div>
                        )}
                      </div>

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <button
                          type="button"
                          disabled={sharingBanner || generatingBanner}
                          onClick={() => void handleShareBannerAndLink()}
                          className="pg-btn-primary inline-flex min-h-10 items-center justify-center gap-1.5 px-3 py-2 text-xs disabled:opacity-60"
                        >
                          <Share2 className="h-3.5 w-3.5" />
                          <span>{sharingBanner ? 'Preparing...' : 'Share Image + Link'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={generatingBanner}
                          onClick={() => void handleDownloadBanner()}
                          className="pg-btn-secondary inline-flex min-h-10 items-center justify-center gap-1.5 px-3 py-2 text-xs disabled:opacity-60"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>
                            {bannerStyle === 'POSTER_A4' ? 'Download Poster' : 'Download Banner'}
                          </span>
                        </button>
                      </div>

                      <div className="flex items-center justify-between border-t border-slate-200 pt-2 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
                        <span>Need only the plain QR?</span>
                        <a
                          href={qrDataUrl}
                          download={`pgmantra-join-${settings.slug}.png`}
                          className="inline-flex items-center gap-1 font-semibold text-[#065F46] hover:underline dark:text-emerald-400"
                        >
                          <QrCode className="h-3 w-3" />
                          <span>Download Plain QR</span>
                        </a>
                      </div>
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
