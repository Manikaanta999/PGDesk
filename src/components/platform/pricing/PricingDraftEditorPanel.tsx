import { Select } from '../../ui/Select';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Calculator,
  Loader2,
  RefreshCw,
  Save,
} from 'lucide-react';
import { useToast } from '../../../context/ToastContext';
import {
  createPricingDraft,
  getPricingErrorCode,
  getPricingErrorPayload,
  getPricingVersion,
  updatePricingDraft,
} from '../../../lib/pricingApi';
import {
  createInitialDraftFormValues,
  draftFormValuesFromDetails,
  isDraftFormDirty,
  mergeLatestDraftPreservingEdits,
  toPreviewDraftPayload,
  toUpdateDraftPayload,
  validateDraftFormValues,
  type EditableDraftStringFieldKey,
  type PricingDraftFieldKey,
  type PricingDraftFormValues,
} from '../../../lib/pricingUi';
import type {
  PricingOffer,
  PricingPreviewDraftPayload,
  PricingVersionDetails,
} from '../../../lib/types/pricing';
import { ConfirmDialog } from '../../ui/ConfirmDialog';
import { PricingOfferBadge, PricingStatusBadge } from './PricingVersionBadges';

export interface DraftConflictBannerState {
  code: 'STALE_PRICING_VERSION' | 'PRICING_VERSION_NOT_EDITABLE' | 'PRICING_VERSION_CONFLICT';
  message: string;
  serverRevision?: number;
  preservedCount?: number;
  conflictingFields?: EditableDraftStringFieldKey[];
}

interface PricingDraftEditorPanelProps {
  mode: 'create' | 'edit';
  initialVersion?: PricingVersionDetails;
  editSessionKey?: string | number;
  onSaved: (saved: PricingVersionDetails) => void;
  onReloadLatest?: (versionId: string) => Promise<PricingVersionDetails>;
  onPreviewDraft?: (draft: PricingPreviewDraftPayload) => void;
  onCancel: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  initialConflictState?: DraftConflictBannerState | null;
}

const FIELD_LABELS: Record<EditableDraftStringFieldKey, string> = {
  effectiveFrom: 'Effective date',
  firstPropertyMonthlyRupees: 'First property monthly charge',
  additionalPropertyMonthlyRupees: 'Additional property monthly charge',
  perBedMonthlyRupees: 'Per billable bed monthly charge',
  minimumMonthlyRupees: 'Minimum monthly charge',
  annualDiscountPercent: 'Annual prepayment discount (%)',
  trialDurationDays: 'Trial duration (days)',
  priceLockMonths: 'Price lock (months)',
  whatsappUtilityPerMessageRupees: 'WhatsApp utility rate',
  whatsappMarketingPerMessageRupees: 'WhatsApp marketing rate',
  emailFreePerBedPerMonth: 'Free email allowance per bed/month',
};

const inputClass =
  'mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus-visible:border-emerald-600 focus-visible:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-white';

export function PricingDraftEditorPanel({
  mode,
  initialVersion,
  editSessionKey,
  onSaved,
  onReloadLatest,
  onPreviewDraft,
  onCancel,
  onDirtyChange,
  initialConflictState = null,
}: PricingDraftEditorPanelProps) {
  const { showToast } = useToast();

  const initialForm = useMemo(() => {
    if (mode === 'edit' && initialVersion) {
      return draftFormValuesFromDetails(initialVersion);
    }
    return createInitialDraftFormValues('LAUNCH');
  }, [mode, initialVersion]);

  const [baselineForm, setBaselineForm] = useState<PricingDraftFormValues>(initialForm);
  const [baselineDetails, setBaselineDetails] = useState<PricingVersionDetails | undefined>(
    initialVersion
  );
  const [form, setForm] = useState<PricingDraftFormValues>(initialForm);
  const [revision, setRevision] = useState<number>(initialVersion?.revision ?? 1);
  const [touched, setTouched] = useState<Partial<Record<PricingDraftFieldKey, boolean>>>({});
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [conflictState, setConflictState] = useState<DraftConflictBannerState | null>(
    initialConflictState
  );
  const [latestNonDraftVersion, setLatestNonDraftVersion] =
    useState<PricingVersionDetails | null>(null);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const [discardingLocalValues, setDiscardingLocalValues] = useState(false);

  const sessionKey =
    mode === 'edit'
      ? `edit:${initialVersion?.versionId ?? ''}:${editSessionKey ?? ''}`
      : `create:${editSessionKey ?? ''}`;
  const lastSessionKeyRef = useRef<string>(sessionKey);

  useEffect(() => {
    if (lastSessionKeyRef.current === sessionKey) {
      return;
    }
    lastSessionKeyRef.current = sessionKey;

    if (mode === 'edit' && initialVersion) {
      const next = draftFormValuesFromDetails(initialVersion);
      setBaselineForm(next);
      setBaselineDetails(initialVersion);
      setForm(next);
      setRevision(initialVersion.revision);
      setTouched({});
      setSubmitAttempted(false);
      setServerError(null);
      setConflictState(initialConflictState);
      setLatestNonDraftVersion(null);
    } else if (mode === 'create') {
      const defaults = createInitialDraftFormValues('LAUNCH');
      setBaselineForm(defaults);
      setBaselineDetails(undefined);
      setForm(defaults);
      setRevision(1);
      setTouched({});
      setSubmitAttempted(false);
      setServerError(null);
      setConflictState(initialConflictState);
      setLatestNonDraftVersion(null);
    }
  }, [sessionKey, mode, initialVersion, initialConflictState]);

  const isDirty = useMemo(() => isDraftFormDirty(form, baselineForm), [form, baselineForm]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    if (!isDirty || typeof window === 'undefined') return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  const validation = useMemo(() => validateDraftFormValues(form), [form]);

  const updateField = (key: EditableDraftStringFieldKey | 'versionId', value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setTouched((prev) => ({ ...prev, [key]: true }));
    setServerError(null);
  };

  const handleOfferChange = (nextOffer: PricingOffer) => {
    if (mode === 'edit') return;
    const defaults = createInitialDraftFormValues(nextOffer, form.effectiveFrom);
    setForm((prev) => ({
      ...defaults,
      versionId: prev.versionId,
      effectiveFrom: prev.effectiveFrom,
    }));
    setTouched({});
    setServerError(null);
    setConflictState(null);
  };

  const handleApplyOfferDefaults = () => {
    const defaults = createInitialDraftFormValues(form.offer, form.effectiveFrom);
    setForm((prev) => ({
      ...defaults,
      versionId: prev.versionId,
      effectiveFrom: prev.effectiveFrom,
    }));
    setServerError(null);
  };

  const showFieldError = (key: PricingDraftFieldKey) =>
    (touched[key] || submitAttempted) ? validation.errors[key] : undefined;

  const isStaleConflictBlocking =
    conflictState?.code === 'STALE_PRICING_VERSION' ||
    conflictState?.code === 'PRICING_VERSION_NOT_EDITABLE';
  const isNonDraftConflict = conflictState?.code === 'PRICING_VERSION_NOT_EDITABLE';
  const displayedVersion = latestNonDraftVersion ?? baselineDetails;
  const fieldsReadOnly = isNonDraftConflict || latestNonDraftVersion !== null;

  const updatePayload = useMemo(() => {
    if (mode !== 'edit' || !validation.valid || !validation.payload) return null;
    return toUpdateDraftPayload(revision, validation.payload, baselineDetails);
  }, [mode, validation, revision, baselineDetails]);

  const canSubmit = !busy && !reloading && !isStaleConflictBlocking && !fieldsReadOnly;

  const handleReloadLatest = async () => {
    const targetVersionId = baselineDetails?.versionId || form.versionId.trim();
    if (!targetVersionId) return;
    setReloading(true);
    setServerError(null);
    try {
      const latest = onReloadLatest
        ? await onReloadLatest(targetVersionId)
        : await getPricingVersion(targetVersionId);

      if (latest.status !== 'DRAFT') {
        setLatestNonDraftVersion(latest);
        setConflictState({
          code: 'PRICING_VERSION_NOT_EDITABLE',
          message: `Version ${latest.versionId} is now ${latest.status} (revision ${latest.revision}) and can no longer be edited as a draft.`,
          serverRevision: latest.revision,
        });
        showToast(
          `Loaded latest ${latest.status} state. Your unsaved form values were preserved.`,
          'info'
        );
        return;
      }

      setLatestNonDraftVersion(null);
      const merged = mergeLatestDraftPreservingEdits({
        currentForm: form,
        baselineForm,
        latestServerVersion: latest,
      });

      setBaselineDetails(latest);
      setBaselineForm(merged.newBaseline);
      setForm(merged.mergedForm);
      setRevision(merged.latestRevision);

      if (merged.conflictingFields.length > 0) {
        setConflictState({
          code: 'PRICING_VERSION_CONFLICT',
          message:
            'Latest server revision loaded. Your unsaved edits were preserved, but another administrator also modified one or more of the same fields. Please review highlighted fields before saving.',
          serverRevision: merged.latestRevision,
          preservedCount: merged.preservedFields.length,
          conflictingFields: merged.conflictingFields,
        });
      } else {
        setConflictState(null);
      }

      showToast(
        merged.preservedFields.length > 0
          ? `Reloaded revision ${merged.latestRevision} and preserved ${merged.preservedFields.length} unsaved field(s).`
          : `Reloaded latest draft revision ${merged.latestRevision}.`,
        'info'
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to reload the latest pricing draft.';
      setServerError(message);
      showToast(message, 'error');
    } finally {
      setReloading(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitAttempted(true);
    setServerError(null);

    if (isStaleConflictBlocking || fieldsReadOnly) return;

    if (!validation.valid || !validation.payload) {
      setServerError('Please fix the highlighted validation errors before saving.');
      return;
    }

    if (mode === 'edit' && !updatePayload) {
      showToast('No changes to save.', 'info');
      return;
    }

    setBusy(true);
    try {
      const saved =
        mode === 'create'
          ? await createPricingDraft(validation.payload)
          : await updatePricingDraft(baselineDetails!.versionId, updatePayload!);

      showToast(
        mode === 'create'
          ? `Draft ${saved.versionId} created (Revision ${saved.revision}).`
          : `Draft ${saved.versionId} saved (Revision ${saved.revision}).`
      );
      setConflictState(null);
      onDirtyChange?.(false);
      onSaved(saved);
    } catch (err) {
      const code = getPricingErrorCode(err);
      const payload = getPricingErrorPayload(err);
      const message =
        err instanceof Error ? err.message : 'Pricing draft could not be saved.';

      if (code === 'STALE_PRICING_VERSION') {
        setConflictState({
          code: 'STALE_PRICING_VERSION',
          message:
            'Another administrator updated this draft since you opened it. Reload the latest version to avoid overwriting their changes — your unsaved edits will be preserved.',
          serverRevision:
            typeof payload?.currentRevision === 'number' ? payload.currentRevision : undefined,
        });
      } else if (code === 'PRICING_VERSION_NOT_EDITABLE') {
        setConflictState({
          code: 'PRICING_VERSION_NOT_EDITABLE',
          message: `Only DRAFT versions can be edited (current status: ${payload?.status ?? 'non-draft'}). Reload the latest version to inspect it.`,
        });
      } else if (code === 'PRICING_VERSION_CONFLICT') {
        setConflictState({
          code: 'PRICING_VERSION_CONFLICT',
          message,
        });
      } else {
        setConflictState((prev) =>
          prev?.code === 'PRICING_VERSION_CONFLICT' ? null : prev
        );
        setServerError(message);
      }

      showToast(message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRequestCancel = () => {
    if (isDirty) {
      setDiscardingLocalValues(false);
      setShowDiscardConfirm(true);
    } else {
      onCancel();
    }
  };

  const handleCopyUnsavedValues = async () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      setServerError('Clipboard access is unavailable. You can inspect the unsaved values below.');
      return;
    }
    try {
      await navigator.clipboard.writeText(JSON.stringify(form, null, 2));
      showToast('Unsaved pricing values copied.', 'info');
    } catch {
      setServerError('Unable to copy the unsaved pricing values. You can inspect them below.');
    }
  };

  const handleDiscardLocalValues = () => {
    if (latestNonDraftVersion) {
      const currentServerForm = draftFormValuesFromDetails(latestNonDraftVersion);
      setForm(currentServerForm);
      setBaselineForm(currentServerForm);
      setBaselineDetails(latestNonDraftVersion);
      setRevision(latestNonDraftVersion.revision);
      setTouched({});
      setSubmitAttempted(false);
      setServerError(null);
      onDirtyChange?.(false);
    }
    setShowDiscardConfirm(false);
    setDiscardingLocalValues(false);
  };

  const conflictingFieldSet = new Set(conflictState?.conflictingFields ?? []);

  return (
    <section
      aria-labelledby="pricing-draft-editor-heading"
      className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
    >
      <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
        <div className="space-y-1">
          <button
            type="button"
            onClick={handleRequestCancel}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#065F46] hover:text-teal-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:text-emerald-400"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back</span>
          </button>
          <div className="flex flex-wrap items-center gap-2">
            <h2
              id="pricing-draft-editor-heading"
              className="font-display text-lg font-bold text-slate-900 dark:text-white"
            >
              {mode === 'create' ? 'Create Pricing Draft' : `Edit Draft: ${baselineDetails?.versionId}`}
            </h2>
            {mode === 'edit' && displayedVersion && (
              <>
              <PricingOfferBadge offer={displayedVersion.offer} />
              <PricingStatusBadge status={displayedVersion.status} />
                <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs font-medium text-slate-700 tabular-nums dark:bg-slate-800 dark:text-slate-300">
                Rev {displayedVersion.revision}
                </span>
              </>
            )}
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Drafts never affect customer pricing until explicitly published with step-up email
            verification. Enter rates in INR (₹) up to 2 decimal places (paise).
          </p>
        </div>

        {onPreviewDraft && (
          <button
            type="button"
            disabled={!validation.valid || !validation.payload || fieldsReadOnly}
            onClick={() => {
              if (validation.valid && validation.payload) {
                onPreviewDraft(toPreviewDraftPayload(validation.payload));
              }
            }}
            className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Calculator className="h-4 w-4" aria-hidden="true" />
            <span>Preview Unsaved Draft</span>
          </button>
        )}
      </div>

      {/* HTTP 409 Conflict Banner */}
      {conflictState && (
        <div
          role="alert"
          className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-100"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-semibold">
                  {conflictState.code === 'STALE_PRICING_VERSION'
                    ? 'Draft updated by another administrator (HTTP 409)'
                    : conflictState.code === 'PRICING_VERSION_NOT_EDITABLE'
                      ? 'Draft is no longer editable (HTTP 409)'
                      : 'Pricing version conflict (HTTP 409)'}
                </p>
                <p className="text-xs leading-relaxed text-amber-900 dark:text-amber-200">
                  {conflictState.message}
                  {conflictState.serverRevision !== undefined && (
                    <> Latest server revision: <strong className="font-mono">v{conflictState.serverRevision}</strong>.</>
                  )}
                </p>
                {conflictState.conflictingFields && conflictState.conflictingFields.length > 0 && (
                  <p className="text-xs font-medium text-amber-900 dark:text-amber-200">
                    Fields modified by both administrators:{' '}
                    {conflictState.conflictingFields.map((f) => FIELD_LABELS[f]).join(', ')}.
                  </p>
                )}
              </div>
            </div>

            {mode === 'edit' && (
              <button
                type="button"
                disabled={reloading}
                onClick={() => void handleReloadLatest()}
                className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 rounded-lg bg-amber-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
              >
                {reloading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Reload latest version</span>
              </button>
            )}
          </div>
        </div>
      )}

      {fieldsReadOnly && (
        <section
          aria-labelledby="pricing-draft-lifecycle-state"
          className="space-y-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-950 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-100"
        >
          <div>
            <h3 id="pricing-draft-lifecycle-state" className="font-semibold">
              This version is no longer editable
            </h3>
            <p className="mt-1 text-xs">
              {latestNonDraftVersion
                ? `The server reports ${latestNonDraftVersion.status} at revision ${latestNonDraftVersion.revision}. Your unsaved form values remain read-only below.`
                : 'The server rejected this version as non-editable. Reload its latest state before deciding what to discard.'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleCopyUnsavedValues()}
              className="inline-flex min-h-[38px] items-center rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-900 hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:border-red-800 dark:bg-slate-900 dark:text-red-100 dark:hover:bg-red-950"
            >
              Copy unsaved values
            </button>
            {isDirty && latestNonDraftVersion && (
              <button
                type="button"
                onClick={() => {
                  setDiscardingLocalValues(true);
                  setShowDiscardConfirm(true);
                }}
                className="inline-flex min-h-[38px] items-center rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-900 hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:border-red-800 dark:bg-slate-900 dark:text-red-100 dark:hover:bg-red-950"
              >
                Discard unsaved values
              </button>
            )}
          </div>
          <details className="rounded-lg border border-red-200 bg-white/70 p-3 text-xs dark:border-red-900/60 dark:bg-slate-950/50">
            <summary className="cursor-pointer font-semibold">Inspect unsaved local values</summary>
            <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono">
              {JSON.stringify(form, null, 2)}
            </pre>
          </details>
          {latestNonDraftVersion && (
            <details className="rounded-lg border border-red-200 bg-white/70 p-3 text-xs dark:border-red-900/60 dark:bg-slate-950/50">
              <summary className="cursor-pointer font-semibold">Inspect latest server state</summary>
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono">
                {JSON.stringify(latestNonDraftVersion, null, 2)}
              </pre>
            </details>
          )}
        </section>
      )}

      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-6">
        <fieldset disabled={busy || fieldsReadOnly} className="contents">
        {/* Identity & Offer */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label
              htmlFor="draft-version-id"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Version ID <span className="text-red-600">*</span>
            </label>
            <input
              id="draft-version-id"
              type="text"
              value={form.versionId}
              disabled={mode === 'edit' || busy}
              placeholder="e.g. launch-2026-12"
              aria-invalid={Boolean(showFieldError('versionId'))}
              aria-describedby="draft-version-id-help draft-version-id-error"
              onChange={(e) => updateField('versionId', e.target.value)}
              className={`${inputClass} font-mono`}
            />
            <p id="draft-version-id-help" className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Unique identifier (letters, digits, ., _, -). Immutable after creation.
            </p>
            {showFieldError('versionId') && (
              <p id="draft-version-id-error" role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                {showFieldError('versionId')}
              </p>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label
                htmlFor="draft-offer"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Offer Tier <span className="text-red-600">*</span>
              </label>
              {mode === 'create' && (
                <button
                  type="button"
                  onClick={handleApplyOfferDefaults}
                  className="text-[11px] font-semibold text-[#065F46] hover:underline dark:text-emerald-400"
                >
                  Reset to {form.offer === 'LAUNCH' ? 'Launch' : 'Standard'} defaults
                </button>
              )}
            </div>
            <Select
              id="draft-offer"
              value={form.offer}
              disabled={mode === 'edit' || busy}
              onChange={(e) => handleOfferChange(e.target.value as PricingOffer)}
              className={inputClass}
            >
              <option value="LAUNCH">Launch Offer</option>
              <option value="STANDARD">Standard Offer</option>
            </Select>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              {mode === 'edit'
                ? 'Offer tier is fixed for an existing draft.'
                : 'Selecting an offer pre-populates approved baseline rates.'}
            </p>
          </div>

          <div>
            <label
              htmlFor="draft-effective-from"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Effective From (YYYY-MM-DD) <span className="text-red-600">*</span>
            </label>
            <input
              id="draft-effective-from"
              type="date"
              value={form.effectiveFrom}
              disabled={busy}
              aria-invalid={Boolean(showFieldError('effectiveFrom'))}
              onChange={(e) => updateField('effectiveFrom', e.target.value)}
              className={`${inputClass} font-mono tabular-nums ${
                conflictingFieldSet.has('effectiveFrom') ? 'border-amber-500 ring-1 ring-amber-500' : ''
              }`}
            />
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Catalog effective date (evaluated in Asia/Kolkata IST).
            </p>
            {showFieldError('effectiveFrom') && (
              <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                {showFieldError('effectiveFrom')}
              </p>
            )}
          </div>
        </div>

        {/* Subscription Charges */}
        <fieldset className="rounded-xl border border-slate-200 p-4 dark:border-slate-800">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Subscription Rates (INR before GST)
          </legend>
          <div className="mt-2 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label
                htmlFor="draft-first-property"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                First property / month (₹)
              </label>
              <input
                id="draft-first-property"
                type="text"
                inputMode="decimal"
                value={form.firstPropertyMonthlyRupees}
                disabled={busy}
                aria-invalid={Boolean(showFieldError('firstPropertyMonthlyRupees'))}
                onChange={(e) => updateField('firstPropertyMonthlyRupees', e.target.value)}
                className={`${inputClass} font-mono tabular-nums ${
                  conflictingFieldSet.has('firstPropertyMonthlyRupees')
                    ? 'border-amber-500 ring-1 ring-amber-500'
                    : ''
                }`}
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Launch baseline ₹50; Standard ₹99.
              </p>
              {showFieldError('firstPropertyMonthlyRupees') && (
                <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                  {showFieldError('firstPropertyMonthlyRupees')}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="draft-additional-property"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Additional property / month (₹)
              </label>
              <input
                id="draft-additional-property"
                type="text"
                inputMode="decimal"
                value={form.additionalPropertyMonthlyRupees}
                disabled={busy}
                aria-invalid={Boolean(showFieldError('additionalPropertyMonthlyRupees'))}
                onChange={(e) => updateField('additionalPropertyMonthlyRupees', e.target.value)}
                className={`${inputClass} font-mono tabular-nums ${
                  conflictingFieldSet.has('additionalPropertyMonthlyRupees')
                    ? 'border-amber-500 ring-1 ring-amber-500'
                    : ''
                }`}
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Fee for each hostel after the 1st property (baseline ₹50).
              </p>
              {showFieldError('additionalPropertyMonthlyRupees') && (
                <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                  {showFieldError('additionalPropertyMonthlyRupees')}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="draft-per-bed"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Per billable bed / month (₹)
              </label>
              <input
                id="draft-per-bed"
                type="text"
                inputMode="decimal"
                value={form.perBedMonthlyRupees}
                disabled={busy}
                aria-invalid={Boolean(showFieldError('perBedMonthlyRupees'))}
                onChange={(e) => updateField('perBedMonthlyRupees', e.target.value)}
                className={`${inputClass} font-mono tabular-nums ${
                  conflictingFieldSet.has('perBedMonthlyRupees')
                    ? 'border-amber-500 ring-1 ring-amber-500'
                    : ''
                }`}
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Launch baseline ₹1; Standard ₹3.
              </p>
              {showFieldError('perBedMonthlyRupees') && (
                <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                  {showFieldError('perBedMonthlyRupees')}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="draft-minimum-monthly"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Minimum monthly charge (₹)
              </label>
              <input
                id="draft-minimum-monthly"
                type="text"
                inputMode="decimal"
                value={form.minimumMonthlyRupees}
                disabled={busy}
                aria-invalid={Boolean(showFieldError('minimumMonthlyRupees'))}
                onChange={(e) => updateField('minimumMonthlyRupees', e.target.value)}
                className={`${inputClass} font-mono tabular-nums ${
                  conflictingFieldSet.has('minimumMonthlyRupees')
                    ? 'border-amber-500 ring-1 ring-amber-500'
                    : ''
                }`}
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Monthly billing floor (Launch ₹99; Standard ₹149).
              </p>
              {showFieldError('minimumMonthlyRupees') && (
                <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                  {showFieldError('minimumMonthlyRupees')}
                </p>
              )}
            </div>
          </div>
        </fieldset>

        {/* Terms, Trial & Annual Discount */}
        <fieldset className="rounded-xl border border-slate-200 p-4 dark:border-slate-800">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Annual Discount, Trial &amp; Price Lock
          </legend>
          <div className="mt-2 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label
                htmlFor="draft-annual-discount"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Annual prepayment discount (%)
              </label>
              <input
                id="draft-annual-discount"
                type="text"
                inputMode="decimal"
                value={form.annualDiscountPercent}
                disabled={busy}
                aria-invalid={Boolean(showFieldError('annualDiscountPercent'))}
                onChange={(e) => updateField('annualDiscountPercent', e.target.value)}
                className={`${inputClass} font-mono tabular-nums ${
                  conflictingFieldSet.has('annualDiscountPercent')
                    ? 'border-amber-500 ring-1 ring-amber-500'
                    : ''
                }`}
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Applies only to annual subscription (0–100%, up to 2 decimals; Launch 10%, Standard 15%).
              </p>
              {showFieldError('annualDiscountPercent') && (
                <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                  {showFieldError('annualDiscountPercent')}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="draft-trial-days"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Trial duration (days)
              </label>
              <input
                id="draft-trial-days"
                type="text"
                inputMode="numeric"
                value={form.trialDurationDays}
                disabled={busy}
                aria-invalid={Boolean(showFieldError('trialDurationDays'))}
                onChange={(e) => updateField('trialDurationDays', e.target.value)}
                className={`${inputClass} font-mono tabular-nums ${
                  conflictingFieldSet.has('trialDurationDays')
                    ? 'border-amber-500 ring-1 ring-amber-500'
                    : ''
                }`}
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Positive integer days (standard baseline: 30 days).
              </p>
              {showFieldError('trialDurationDays') && (
                <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                  {showFieldError('trialDurationDays')}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="draft-price-lock"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Price lock (months, blank for none)
              </label>
              <input
                id="draft-price-lock"
                type="text"
                inputMode="numeric"
                value={form.priceLockMonths}
                disabled={busy}
                placeholder="No price lock"
                aria-invalid={Boolean(showFieldError('priceLockMonths'))}
                onChange={(e) => updateField('priceLockMonths', e.target.value)}
                className={`${inputClass} font-mono tabular-nums ${
                  conflictingFieldSet.has('priceLockMonths')
                    ? 'border-amber-500 ring-1 ring-amber-500'
                    : ''
                }`}
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Leave empty for no price lock (Launch: 12 months; Standard: none).
              </p>
              {showFieldError('priceLockMonths') && (
                <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                  {showFieldError('priceLockMonths')}
                </p>
              )}
            </div>
          </div>
        </fieldset>

        {/* Messaging & Notification Usage */}
        <fieldset className="rounded-xl border border-slate-200 p-4 dark:border-slate-800">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Notification &amp; Usage Allowances
          </legend>
          <div className="mt-2 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label
                htmlFor="draft-wa-utility"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                WhatsApp utility / delivered msg (₹)
              </label>
              <input
                id="draft-wa-utility"
                type="text"
                inputMode="decimal"
                value={form.whatsappUtilityPerMessageRupees}
                disabled={busy}
                aria-invalid={Boolean(showFieldError('whatsappUtilityPerMessageRupees'))}
                onChange={(e) => updateField('whatsappUtilityPerMessageRupees', e.target.value)}
                className={`${inputClass} font-mono tabular-nums ${
                  conflictingFieldSet.has('whatsappUtilityPerMessageRupees')
                    ? 'border-amber-500 ring-1 ring-amber-500'
                    : ''
                }`}
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Baseline ₹0.18 per confirmed delivered utility message.
              </p>
              {showFieldError('whatsappUtilityPerMessageRupees') && (
                <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                  {showFieldError('whatsappUtilityPerMessageRupees')}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="draft-wa-marketing"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                WhatsApp marketing / delivered msg (₹)
              </label>
              <input
                id="draft-wa-marketing"
                type="text"
                inputMode="decimal"
                value={form.whatsappMarketingPerMessageRupees}
                disabled={busy}
                aria-invalid={Boolean(showFieldError('whatsappMarketingPerMessageRupees'))}
                onChange={(e) => updateField('whatsappMarketingPerMessageRupees', e.target.value)}
                className={`${inputClass} font-mono tabular-nums ${
                  conflictingFieldSet.has('whatsappMarketingPerMessageRupees')
                    ? 'border-amber-500 ring-1 ring-amber-500'
                    : ''
                }`}
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Baseline ₹1.35 per confirmed delivered marketing message.
              </p>
              {showFieldError('whatsappMarketingPerMessageRupees') && (
                <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                  {showFieldError('whatsappMarketingPerMessageRupees')}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="draft-email-allowance"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Free emails / billable bed / month
              </label>
              <input
                id="draft-email-allowance"
                type="text"
                inputMode="numeric"
                value={form.emailFreePerBedPerMonth}
                disabled={busy}
                aria-invalid={Boolean(showFieldError('emailFreePerBedPerMonth'))}
                onChange={(e) => updateField('emailFreePerBedPerMonth', e.target.value)}
                className={`${inputClass} font-mono tabular-nums ${
                  conflictingFieldSet.has('emailFreePerBedPerMonth')
                    ? 'border-amber-500 ring-1 ring-amber-500'
                    : ''
                }`}
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Baseline 10. Email overage rate is not finalized and cannot be set here.
              </p>
              {showFieldError('emailFreePerBedPerMonth') && (
                <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                  {showFieldError('emailFreePerBedPerMonth')}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="draft-inapp-rate"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                In-app notification price (₹)
              </label>
              <input
                id="draft-inapp-rate"
                type="text"
                readOnly
                disabled
                value="₹0 (Free)"
                className={`${inputClass} font-mono`}
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                In-app notifications are permanently free per product policy.
              </p>
            </div>
          </div>
        </fieldset>
        </fieldset>

        {serverError && (
          <p
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
          >
            {serverError}
          </p>
        )}

        <div className="flex flex-col-reverse gap-3 border-t border-slate-200 pt-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
          <button
            type="button"
            disabled={busy || reloading}
            onClick={handleRequestCancel}
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Cancel
          </button>

          <button
            type="submit"
            disabled={!canSubmit}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#065F46] px-5 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900"
          >
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Save className="h-4 w-4" aria-hidden="true" />
            )}
            <span>
              {busy
                ? 'Saving draft...'
                : mode === 'create'
                  ? 'Create Draft'
                  : 'Save Draft Changes'}
            </span>
          </button>
        </div>
      </form>

      <ConfirmDialog
        open={showDiscardConfirm}
        destructive
        title={
          discardingLocalValues
            ? 'Discard preserved local values?'
            : 'Discard unsaved draft changes?'
        }
        description={
          discardingLocalValues
            ? 'This replaces your local form values with the latest server configuration. This action cannot be undone.'
            : 'You have unsaved changes in this pricing draft. Leaving now will discard your edits.'
        }
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        onConfirm={() => {
          if (discardingLocalValues) {
            handleDiscardLocalValues();
          } else {
            setShowDiscardConfirm(false);
            onDirtyChange?.(false);
            onCancel();
          }
        }}
        onCancel={() => {
          setShowDiscardConfirm(false);
          setDiscardingLocalValues(false);
        }}
      />
    </section>
  );
}
