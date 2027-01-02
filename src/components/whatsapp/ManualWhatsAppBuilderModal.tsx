import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  MessageCircle,
  Shield,
  Users,
  X,
} from 'lucide-react';
import { AccessibleModal } from '../ui/AccessibleModal';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';
import {
  buildUniversalGroupTemplateText,
  buildWhatsAppDirectShareUrl,
  buildWhatsAppGroupShareUrl,
  type ManualTemplatesContextPayload,
  type PendingPrivacyMode,
  type UniversalGroupTemplateId,
} from '../../lib/whatsappTemplates';

interface ManualWhatsAppBuilderModalProps {
  open: boolean;
  onClose: () => void;
  defaultTemplate?: UniversalGroupTemplateId;
  propertyId?: number | null;
}

const TEMPLATE_TABS: Array<{ id: UniversalGroupTemplateId; label: string; badge?: string }> = [
  { id: 'MONTHLY_RENT_NOTICE', label: 'Monthly Rent Notice' },
  { id: 'PENDING_FOLLOWUP', label: 'Pending Rent Follow-Up' },
  { id: 'SELF_REGISTRATION', label: 'Join / Self-Registration' },
  { id: 'RECEIPT_CONFIRMATION', label: 'Confirm Receipt' },
  { id: 'CUSTOM_ANNOUNCEMENT', label: 'Custom Notice' },
];

const PRIVACY_MODES: Array<{ id: PendingPrivacyMode; label: string; hint: string }> = [
  { id: 'GENERAL', label: 'General (Private)', hint: 'No names or room numbers' },
  { id: 'ROOMS_ONLY', label: 'Rooms Only (No Names)', hint: 'Lists Room # & pending ₹' },
  { id: 'NAMES_AND_ROOMS', label: 'Names + Rooms', hint: 'Lists resident names & ₹' },
];

export function ManualWhatsAppBuilderModal({
  open,
  onClose,
  defaultTemplate = 'MONTHLY_RENT_NOTICE',
  propertyId = null,
}: ManualWhatsAppBuilderModalProps) {
  const { showToast } = useToast();
  const [context, setContext] = useState<ManualTemplatesContextPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedPropertyId, setSelectedPropertyId] = useState<number | null>(propertyId);
  const [templateId, setTemplateId] = useState<UniversalGroupTemplateId>(defaultTemplate);
  const [privacyMode, setPrivacyMode] = useState<PendingPrivacyMode>('ROOMS_ONLY');
  const [draftText, setDraftText] = useState('');
  const [copied, setCopied] = useState(false);

  const loadContext = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const qs = selectedPropertyId ? `?propertyId=${selectedPropertyId}` : '';
      const data = await apiFetch<ManualTemplatesContextPayload>(
        `/api/whatsapp/manual-templates/context${qs}`
      );
      setContext(data);
      if (selectedPropertyId === null && data.selectedPropertyId !== null) {
        setSelectedPropertyId(data.selectedPropertyId);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load hostel WhatsApp templates.');
    } finally {
      setLoading(false);
    }
  }, [selectedPropertyId]);

  useEffect(() => {
    if (!open) return;
    setTemplateId(defaultTemplate);
    if (propertyId !== null) {
      setSelectedPropertyId(propertyId);
    }
  }, [open, defaultTemplate, propertyId]);

  useEffect(() => {
    if (!open) return;
    void loadContext();
  }, [open, loadContext]);

  const appOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://pgmantra.in';

  useEffect(() => {
    if (!context) return;
    const generated = buildUniversalGroupTemplateText({
      templateId,
      privacyMode,
      context,
      propertyId: selectedPropertyId,
      appOrigin,
    });
    setDraftText(generated);
    setCopied(false);
  }, [context, templateId, privacyMode, selectedPropertyId, appOrigin]);

  const groupShareUrl = useMemo(() => buildWhatsAppGroupShareUrl(draftText), [draftText]);

  const handleCopy = async () => {
    if (!draftText.trim()) return;
    try {
      await navigator.clipboard.writeText(draftText);
      setCopied(true);
      showToast('WhatsApp message copied to clipboard.', 'success');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      showToast('Could not copy automatically. Please copy from the text box.', 'error');
    }
  };

  if (!open) return null;

  const activeProp =
    context?.properties.find((p) => p.id === selectedPropertyId) ?? context?.properties[0] ?? null;

  return (
    <AccessibleModal
      open={open}
      onClose={onClose}
      ariaLabel="Free Manual WhatsApp Group Message Builder"
    >
      <div className="flex max-h-[90dvh] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <MessageCircle className="h-5 w-5 shrink-0 text-[#10B981]" />
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                WhatsApp Group Message Builder
              </h2>
              <span className="inline-flex items-center rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                100% Free · ₹0/msg
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Share one ready-made message directly into your Hostel WhatsApp Group or tap individual students below — zero PGMantra fees.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close WhatsApp Group Builder"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {loading && !context && (
            <p className="text-xs text-slate-500 dark:text-slate-400">Loading live hostel dues and resident counts…</p>
          )}
          {loadError && (
            <div role="alert" className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-200">
              {loadError}
            </div>
          )}

          {context && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-950">
                <div className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
                  <Users className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  <span>
                    <strong>{activeProp ? activeProp.activeResidentsCount : context.allActiveStudentsCount}</strong> active residents ·{' '}
                    <strong>{context.pendingStudents.length}</strong> with dues
                  </span>
                </div>
                {context.properties.length > 1 && (
                  <select
                    aria-label="Select Hostel"
                    value={selectedPropertyId ?? ''}
                    onChange={(e) =>
                      setSelectedPropertyId(e.target.value ? Number(e.target.value) : null)
                    }
                    className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    <option value="">All Hostels</option>
                    {context.properties.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="flex flex-wrap gap-2" role="tablist" aria-label="Universal WhatsApp Templates">
                {TEMPLATE_TABS.map((tab) => {
                  const active = templateId === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setTemplateId(tab.id)}
                      className={`min-h-[40px] rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                        active
                          ? 'border-[#10B981] bg-emerald-600 text-white'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              {templateId === 'PENDING_FOLLOWUP' && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/70">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                    <Shield className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>Privacy Mode for Hostel Group</span>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-3">
                    {PRIVACY_MODES.map((mode) => {
                      const active = privacyMode === mode.id;
                      return (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => setPrivacyMode(mode.id)}
                          className={`rounded-lg border p-2 text-left transition ${
                            active
                              ? 'border-[#10B981] bg-emerald-500/10 text-emerald-900 dark:text-emerald-200'
                              : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300'
                          }`}
                        >
                          <p className="text-xs font-semibold">{mode.label}</p>
                          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                            {mode.hint}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label htmlFor="manual-wa-preview" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Editable Message Preview
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setDraftText(
                        buildUniversalGroupTemplateText({
                          templateId,
                          privacyMode,
                          context,
                          propertyId: selectedPropertyId,
                          appOrigin,
                        })
                      );
                    }}
                    className="text-[11px] font-medium text-emerald-700 hover:underline dark:text-emerald-400"
                  >
                    Reset template
                  </button>
                </div>
                <textarea
                  id="manual-wa-preview"
                  rows={8}
                  value={draftText}
                  onChange={(e) => setDraftText(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 font-sans text-sm leading-relaxed text-slate-900 focus:border-[#10B981] focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>

              {context.pendingStudents.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    1-Tap Individual Student WhatsApp Links ({context.pendingStudents.length} with pending dues)
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    Opens personal WhatsApp chat directly to the student with pre-filled balance.
                  </p>
                  <div className="mt-2 max-h-44 space-y-1.5 overflow-y-auto pr-1">
                    {context.pendingStudents.slice(0, 30).map((student) => {
                      const directMessage = [
                        `Hi ${student.name},`,
                        `Friendly reminder from ${student.propertyName}: your pending hostel rent balance is ₹${student.balanceDue.toLocaleString('en-IN')}.`,
                        context.upiId ? `UPI ID: ${context.upiId}` : '',
                        `Pay or upload screenshot here: ${appOrigin}/login`,
                      ]
                        .filter(Boolean)
                        .join('\n');
                      const directHref = buildWhatsAppDirectShareUrl(student.phone, directMessage);
                      return (
                        <div
                          key={student.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-slate-900 dark:text-white">
                              {student.name}
                              {student.roomNumber ? ` · Rm ${student.roomNumber}` : ''}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              Due: ₹{student.balanceDue.toLocaleString('en-IN')}
                            </p>
                          </div>
                          {directHref ? (
                            <a
                              href={directHref}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg bg-[#065F46] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#064E3B]"
                            >
                              <ExternalLink className="h-3 w-3" />
                              <span>WhatsApp</span>
                            </a>
                          ) : (
                            <span className="text-[11px] text-slate-400">No phone</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-800 dark:bg-slate-950">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Close
          </button>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopy()}
              disabled={!draftText.trim()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              {copied ? <Check className="h-4 w-4 text-emerald-500" /> : <Copy className="h-4 w-4" />}
              <span>{copied ? 'Copied!' : 'Copy Message'}</span>
            </button>
            <a
              href={groupShareUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-[#10B981] px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
            >
              <ExternalLink className="h-4 w-4" />
              <span>Open in WhatsApp</span>
            </a>
          </div>
        </div>
      </div>
    </AccessibleModal>
  );
}
