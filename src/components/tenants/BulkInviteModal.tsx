import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  Mail,
  Search,
  Send,
  Users,
  X,
} from 'lucide-react';
import { AccessibleModal } from '../ui/AccessibleModal';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';
import { formatRoomBedText, formatTitleCase } from '../../lib/format';

export interface InvitationQuotaSummary {
  platformLimit: number;
  platformUsed24h: number;
  platformRemaining24h: number;
  platformResetsAt: string | null;
  orgLimit: number;
  orgUsed24h: number;
  orgRemaining24h: number;
  orgResetsAt: string | null;
  effectiveRemaining: number;
}

interface EligibleInviteTenant {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  propertyId: number;
  propertyName: string;
  roomNumber: string;
  bedLabel: string;
  status: 'ACTIVE' | 'NOTICE' | 'LEFT';
  accountLinkStatus: string;
  hasPendingInvite: boolean;
  lastInvitedAt: string | null;
  canInvite: boolean;
  skipReason: string | null;
}

interface BulkResultItem {
  tenantId: number;
  name: string;
  email: string | null;
  phone?: string | null;
  deliveryChannel?: 'WHATSAPP' | 'EMAIL' | 'BOTH';
  status: 'SENT' | 'SKIPPED' | 'FAILED';
  reason?: string;
  invitationUrl?: string;
  whatsappShareUrl?: string;
}

interface BulkInviteResponse {
  message?: string;
  sentCount: number;
  skippedCount: number;
  failedCount: number;
  results: BulkResultItem[];
  quota: InvitationQuotaSummary;
}

type InviteChannel = 'WHATSAPP' | 'EMAIL' | 'BOTH';

interface BulkInviteModalProps {
  propertyId?: number | null;
  propertyName?: string;
  initialSelectedIds?: number[];
  onClose: () => void;
  onComplete?: () => Promise<void> | void;
}

export function BulkInviteModal({
  propertyId,
  propertyName,
  initialSelectedIds = [],
  onClose,
  onComplete,
}: BulkInviteModalProps) {
  const { language } = useLanguage();
  const isTe = language === 'te';
  const { showToast } = useToast();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [tenants, setTenants] = useState<EligibleInviteTenant[]>([]);
  const [quota, setQuota] = useState<InvitationQuotaSummary | null>(null);
  const [emailConfigured, setEmailConfigured] = useState(true);
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set(initialSelectedIds));
  const [channel, setChannel] = useState<InviteChannel | null>(null);
  const [deliveryReport, setDeliveryReport] = useState<BulkInviteResponse | null>(null);

  const loadEligible = useCallback(async (overrideChannel?: InviteChannel | null) => {
    setLoading(true);
    setLoadError(null);
    try {
      const params = new URLSearchParams();
      if (propertyId) params.set('propertyId', String(propertyId));
      const targetChannel = overrideChannel !== undefined ? overrideChannel : channel;
      if (targetChannel) params.set('channel', targetChannel);
      const qs = params.toString();
      const res = await apiFetch<{
        tenants: EligibleInviteTenant[];
        quota: InvitationQuotaSummary;
        emailConfigured: boolean;
        defaultChannel?: InviteChannel;
        effectiveChannel?: InviteChannel;
      }>(`/api/invitations/tenants/eligible${qs ? `?${qs}` : ''}`);
      setTenants(res.tenants);
      setQuota(res.quota);
      setEmailConfigured(res.emailConfigured);
      if (res.effectiveChannel && channel === null) {
        setChannel(res.effectiveChannel);
      }

      const eligibleIdSet = new Set(res.tenants.filter((t) => t.canInvite).map((t) => t.id));
      setSelectedIds((prev) => {
        const next = new Set<number>();
        const cap = Math.max(0, res.quota.effectiveRemaining);
        for (const id of prev) {
          if (eligibleIdSet.has(id) && next.size < cap) {
            next.add(id);
          }
        }
        return next;
      });
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load students eligible for portal invitations.');
    } finally {
      setLoading(false);
    }
  }, [propertyId, channel]);

  useEffect(() => {
    void loadEligible();
  }, [loadEligible]);

  const filteredTenants = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return tenants;
    return tenants.filter((t) => {
      const haystack = `${t.name} ${t.email ?? ''} ${t.roomNumber} ${t.bedLabel} ${t.propertyName}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [tenants, search]);

  const eligibleFiltered = useMemo(
    () => filteredTenants.filter((t) => t.canInvite),
    [filteredTenants]
  );

  const allEligibleCount = useMemo(
    () => tenants.filter((t) => t.canInvite).length,
    [tenants]
  );

  const effectiveChannel: InviteChannel = channel ?? 'WHATSAPP';
  const maxAllowed =
    effectiveChannel === 'WHATSAPP'
      ? 100
      : quota
        ? Math.max(0, quota.effectiveRemaining)
        : 100;

  const toggleStudent = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
        return next;
      }
      if (next.size >= maxAllowed) {
        showToast(
          maxAllowed === 0
            ? 'Daily 100 email / invitation limit reached. Try again after reset.'
            : `You can select up to ${maxAllowed} students based on the 24-hour quota.`,
          'error'
        );
        return prev;
      }
      next.add(id);
      return next;
    });
  };

  const selectAllEligible = (uninvitedOnly: boolean) => {
    const pool = eligibleFiltered.filter((t) => (uninvitedOnly ? !t.hasPendingInvite : true));
    if (pool.length === 0) {
      showToast(
        uninvitedOnly
          ? 'No uninvited students with valid emails match your current filter.'
          : 'No eligible students match your current filter.',
        'info'
      );
      return;
    }
    if (maxAllowed === 0) {
      showToast('Daily 100 email limit reached. Cannot select more invitations today.', 'error');
      return;
    }
    const capped = pool.slice(0, maxAllowed);
    setSelectedIds(new Set(capped.map((t) => t.id)));
    if (pool.length > maxAllowed) {
      showToast(
        `Selected ${capped.length} of ${pool.length} students (remaining 24-hour limit: ${maxAllowed}).`,
        'info'
      );
    }
  };

  const handleSendBulk = async () => {
    if (submitting || selectedIds.size === 0) return;
    if (selectedIds.size > maxAllowed) {
      showToast(
        `Only ${maxAllowed} invitations remain in your 24-hour quota. Deselect some students first.`,
        'error'
      );
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch<BulkInviteResponse>('/api/invitations/tenants/bulk', {
        method: 'POST',
        body: JSON.stringify({
          tenantIds: Array.from(selectedIds),
          channel: effectiveChannel,
        }),
      });
      setDeliveryReport(res);
      setQuota(res.quota);
      showToast(res.message || `Sent ${res.sentCount} invitations`);
      await onComplete?.();
    } catch (err: any) {
      if (err?.data?.quota) {
        setQuota(err.data.quota as InvitationQuotaSummary);
      }
      showToast(err?.message || 'Could not send bulk invitations.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const usedPercent = quota
    ? Math.min(100, Math.round(((quota.platformLimit - quota.effectiveRemaining) / quota.platformLimit) * 100))
    : 0;

  return (
    <AccessibleModal
      open
      onClose={() => {
        if (!submitting) onClose();
      }}
      ariaLabel={isTe ? 'విద్యార్థులకు బల్క్ ఆహ్వానాలు' : 'Bulk Student Portal Invitations'}
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/75 p-0 backdrop-blur-md sm:items-center sm:p-4"
    >
      <div className="pg-modal-panel flex h-[100dvh] w-full flex-col overflow-hidden bg-white shadow-2xl sm:h-auto sm:max-h-[90dvh] sm:max-w-2xl sm:rounded-2xl sm:border sm:border-slate-200 dark:bg-[#0B1220] dark:sm:border-white/15">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-4 py-3.5 dark:border-white/10">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/12 text-[#065F46] dark:bg-emerald-500/15 dark:text-emerald-400">
                <Mail className="h-4 w-4" aria-hidden="true" />
              </span>
              <h2 className="truncate font-display text-base font-bold text-slate-900 dark:text-white">
                {isTe ? 'బల్క్ పోర్టల్ ఆహ్వానాలు' : 'Invite Students to Portal'}
              </h2>
            </div>
            <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
              {propertyName ? `${propertyName} · ` : ''}
              {isTe
                ? 'రోజుకు గరిష్టంగా 100 ఆహ్వాన ఇమెయిల్‌లు (24 గంటల లిమిట్)'
                : 'Multi-select residents · 100 emails / 24h platform & hostel limit'}
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close bulk invite dialog"
            className="inline-flex h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-300 dark:hover:bg-white/10"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto overscroll-contain px-4 py-4">
          {/* 24-Hour Quota Card */}
          {quota && (
            <div
              data-testid="invite-quota-banner"
              className={`rounded-xl border p-3 text-xs ${
                quota.effectiveRemaining === 0
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-800 dark:border-rose-400/35 dark:bg-rose-500/15 dark:text-rose-200'
                  : quota.effectiveRemaining <= 20
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-900 dark:border-amber-400/35 dark:bg-amber-500/15 dark:text-amber-200'
                    : 'border-emerald-500/30 bg-emerald-500/8 text-slate-800 dark:border-emerald-400/25 dark:bg-emerald-500/10 dark:text-slate-200'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">
                  {isTe ? '24 గంటల ఇమెయిల్ & ఆహ్వాన కోటా' : '24-Hour Email & Invite Quota'}
                </span>
                <span className="font-mono font-bold tabular-nums">
                  {quota.effectiveRemaining} / {quota.platformLimit} left
                </span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80 dark:bg-slate-800">
                <div
                  className={`h-full rounded-full transition-all ${
                    quota.effectiveRemaining === 0
                      ? 'bg-rose-500'
                      : quota.effectiveRemaining <= 20
                        ? 'bg-amber-500'
                        : 'bg-emerald-500'
                  }`}
                  style={{ width: `${usedPercent}%` }}
                />
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] opacity-85">
                <span>
                  Hostel (24h): <strong className="font-mono">{quota.orgUsed24h}/{quota.orgLimit}</strong>
                </span>
                <span>
                  Platform Email Budget (24h):{' '}
                  <strong className="font-mono">{quota.platformUsed24h}/{quota.platformLimit}</strong>
                </span>
                {!emailConfigured && (
                  <span className="font-medium text-amber-700 dark:text-amber-300">
                    Link mode (email sender off)
                  </span>
                )}
              </div>
            </div>
          )}

          {loading ? (
            <div className="flex flex-col items-center justify-center py-12 text-xs text-slate-500 dark:text-slate-400">
              <Loader2 className="h-6 w-6 animate-spin text-emerald-500" aria-hidden="true" />
              <span className="mt-2">Loading eligible residents...</span>
            </div>
          ) : loadError ? (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-4 text-xs text-rose-800 dark:text-rose-200">
              <p className="font-semibold">{loadError}</p>
              <button
                type="button"
                onClick={() => void loadEligible()}
                className="pg-btn-secondary mt-3 min-h-[40px] px-3 text-xs"
              >
                Retry
              </button>
            </div>
          ) : deliveryReport ? (
            <div className="space-y-3" data-testid="bulk-invite-report">
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-center">
                  <p className="font-mono text-xl font-bold text-[#065F46] dark:text-emerald-400">
                    {deliveryReport.sentCount}
                  </p>
                  <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300">Sent</p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-center dark:border-slate-700 dark:bg-slate-900">
                  <p className="font-mono text-xl font-bold text-slate-800 dark:text-slate-200">
                    {deliveryReport.skippedCount}
                  </p>
                  <p className="text-[11px] font-medium text-slate-600 dark:text-slate-400">Skipped</p>
                </div>
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-center">
                  <p className="font-mono text-xl font-bold text-rose-700 dark:text-rose-400">
                    {deliveryReport.failedCount}
                  </p>
                  <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300">Failed</p>
                </div>
              </div>

              <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-white/10 dark:border-white/10">
                {deliveryReport.results.map((r) => (
                  <div key={r.tenantId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-slate-900 dark:text-white">
                        {formatTitleCase(r.name)}
                      </p>
                      <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                        {r.email || (r.phone ? `+91 ${r.phone}` : 'No contact')}
                        {r.reason ? ` · ${r.reason}` : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {r.whatsappShareUrl && (
                        <a
                          href={r.whatsappShareUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="pg-btn-secondary min-h-[34px] px-2.5 text-[11px] text-[#065F46] dark:text-emerald-400"
                        >
                          <span>Share on WhatsApp</span>
                        </a>
                      )}
                      {r.invitationUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(r.invitationUrl!).then(
                              () => showToast('Invitation link copied'),
                              () => showToast('Could not copy link', 'error')
                            );
                          }}
                          className="pg-btn-secondary min-h-[34px] px-2.5 text-[11px]"
                        >
                          <Copy className="h-3 w-3" />
                          <span>Copy link</span>
                        </button>
                      )}
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          r.status === 'SENT'
                            ? 'bg-emerald-500/15 text-[#065F46] dark:text-emerald-300'
                            : r.status === 'FAILED'
                              ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                              : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                        }`}
                      >
                        {r.status === 'SENT' && <CheckCircle2 className="h-3 w-3" />}
                        {r.status === 'FAILED' && <AlertTriangle className="h-3 w-3" />}
                        {r.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : tenants.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-10 text-center text-xs dark:border-white/10 dark:bg-[#050A14]">
              <Users className="mx-auto h-7 w-7 text-slate-400" aria-hidden="true" />
              <p className="mt-2 font-semibold text-slate-900 dark:text-white">
                All active residents already have portal accounts
              </p>
              <p className="mt-1 text-slate-500 dark:text-slate-400">
                Any unlinked active resident will appear here once added.
              </p>
            </div>
          ) : (
            <>
              {/* Search + Bulk Select Controls */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs dark:border-white/10 dark:bg-[#050A14]">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Send via:</span>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { id: 'WHATSAPP', label: 'WhatsApp' },
                        { id: 'EMAIL', label: 'Email' },
                        { id: 'BOTH', label: 'Both' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setChannel(opt.id);
                        }}
                        className={`min-h-[32px] rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                          effectiveChannel === opt.id
                            ? 'bg-[#065F46] text-white'
                            : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={isTe ? 'పేరు, గది లేదా ఇమెయిల్...' : 'Search student name, room, or email...'}
                    className="h-11 min-h-[44px] w-full rounded-xl border border-slate-200 bg-white pl-10 pr-3 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-[#050A14] dark:text-slate-100"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => selectAllEligible(false)}
                      disabled={eligibleFiltered.length === 0 || maxAllowed === 0}
                      className="pg-btn-secondary min-h-[40px] px-3 text-xs disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span>Select All Eligible ({eligibleFiltered.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => selectAllEligible(true)}
                      disabled={eligibleFiltered.length === 0 || maxAllowed === 0}
                      className="pg-btn-secondary min-h-[40px] px-3 text-xs disabled:opacity-50"
                    >
                      <span>Uninvited Only</span>
                    </button>
                    {selectedIds.size > 0 && (
                      <button
                        type="button"
                        onClick={() => setSelectedIds(new Set())}
                        className="min-h-[40px] rounded-xl px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/10"
                      >
                        Clear ({selectedIds.size})
                      </button>
                    )}
                  </div>
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    {allEligibleCount} eligible
                  </span>
                </div>
              </div>

              {/* Resident Selection Checklist */}
              <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 dark:divide-white/10 dark:border-white/10">
                {filteredTenants.map((t) => {
                  const checked = selectedIds.has(t.id);
                  const roomText = formatRoomBedText(t.roomNumber, t.bedLabel);
                  return (
                    <label
                      key={t.id}
                      className={`flex min-h-[56px] cursor-pointer items-center gap-3 px-3.5 py-2.5 transition-colors ${
                        !t.canInvite
                          ? 'cursor-not-allowed bg-slate-50/70 opacity-65 dark:bg-slate-900/40'
                          : checked
                            ? 'bg-emerald-500/8 dark:bg-emerald-500/12'
                            : 'hover:bg-slate-50 dark:hover:bg-white/5'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!t.canInvite || submitting}
                        onChange={() => toggleStudent(t.id)}
                        className="h-5 w-5 shrink-0 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 dark:border-slate-600 dark:bg-slate-900"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                            {formatTitleCase(t.name)}
                          </span>
                          <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            {roomText}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                          {t.phone ? `+91 ${t.phone}` : 'No mobile'}
                          {t.email ? ` · ${t.email}` : ''} · {t.propertyName}
                        </p>
                      </div>
                      <div className="shrink-0">
                        {!t.canInvite ? (
                          <span className="inline-flex rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                            {t.skipReason || 'Unavailable'}
                          </span>
                        ) : t.hasPendingInvite ? (
                          <span className="inline-flex rounded-full bg-sky-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-sky-700 dark:text-sky-300">
                            Pending
                          </span>
                        ) : (
                          <span className="inline-flex rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#065F46] dark:text-emerald-300">
                            Ready
                          </span>
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-200 bg-white/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur dark:border-white/10 dark:bg-[#0B1220]/95">
          {deliveryReport ? (
            <button
              type="button"
              onClick={onClose}
              className="pg-btn-primary min-h-[44px] w-full text-sm"
            >
              Done
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="pg-btn-secondary min-h-[44px] flex-1 px-4 text-sm sm:flex-none"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting || loading || selectedIds.size === 0 || maxAllowed === 0}
                onClick={() => void handleSendBulk()}
                className="pg-btn-primary min-h-[44px] flex-1 px-4 text-sm disabled:opacity-50 sm:flex-none"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>Sending...</span>
                  </>
                ) : (
                  <>
                    <Send className="h-4 w-4" aria-hidden="true" />
                    <span>
                      Send Invitations{selectedIds.size > 0 ? ` (${selectedIds.size})` : ''}
                    </span>
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </div>
    </AccessibleModal>
  );
}
