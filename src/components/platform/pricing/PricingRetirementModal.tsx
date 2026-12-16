import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Clock,
  KeyRound,
  Loader2,
  Mail,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useToast } from '../../../context/ToastContext';
import { useAccessibleDialog } from '../../ui/useAccessibleDialog';
import { formatDateIN } from '../../../lib/format';
import {
  getPricingVersion,
  getPricingErrorCode,
  getPricingErrorPayload,
  requestPricingPublicationChallenge,
  retirePricingVersion,
} from '../../../lib/pricingApi';
import type { SafeRetirementGuidance } from '../../../lib/pricingUi';
import type {
  PricingPublicationChallengeResponse,
  PricingVersionDetails,
} from '../../../lib/types/pricing';

export type RetirementModalStep = 'confirm' | 'otp' | 'success';

interface PricingRetirementModalProps {
  open: boolean;
  version: PricingVersionDetails | null;
  guidance?: SafeRetirementGuidance | null;
  onClose: () => void;
  onRetired: (retired: PricingVersionDetails) => void;
  initialStep?: RetirementModalStep;
  initialChallenge?: PricingPublicationChallengeResponse | null;
  initialError?: string | null;
  initialErrorCode?: string | null;
  onReloadLatest?: (versionId: string) => Promise<PricingVersionDetails>;
}

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function PricingRetirementModal({
  open,
  version,
  guidance = null,
  onClose,
  onRetired,
  initialStep = 'confirm',
  initialChallenge = null,
  initialError = null,
  initialErrorCode = null,
  onReloadLatest,
}: PricingRetirementModalProps) {
  const { showToast } = useToast();

  const [step, setStep] = useState<RetirementModalStep>(initialStep);
  const [challenge, setChallenge] = useState<PricingPublicationChallengeResponse | null>(
    initialChallenge
  );
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [errorCode, setErrorCode] = useState<string | null>(initialErrorCode);
  const [challengeInvalidated, setChallengeInvalidated] = useState(false);
  const [retiredResult, setRetiredResult] = useState<PricingVersionDetails | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [expirySeconds, setExpirySeconds] = useState(0);
  const [latestServerState, setLatestServerState] = useState<PricingVersionDetails | null>(null);
  const [reconciliationRequired, setReconciliationRequired] = useState(false);
  const [reconciliationError, setReconciliationError] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const dialogRef = useAccessibleDialog(open && Boolean(version), busy, onClose);

  useEffect(() => {
    if (!open || !version) return;
    setStep(initialStep);
    setChallenge(initialChallenge);
    setOtp('');
    setBusy(false);
    setError(initialError);
    setErrorCode(initialErrorCode);
    setChallengeInvalidated(false);
    setRetiredResult(null);
    setCooldownSeconds(0);
    setLatestServerState(null);
    setReconciliationRequired(false);
    setReconciliationError(null);
    setReloading(false);
  }, [open, version?.versionId, version?.revision, initialStep, initialChallenge, initialError, initialErrorCode]);

  useEffect(() => {
    if (!challenge?.expiresAt) {
      setExpirySeconds(0);
      return;
    }
    const updateExpiry = () => {
      const remaining = Math.max(
        0,
        Math.ceil((new Date(challenge.expiresAt).getTime() - Date.now()) / 1000)
      );
      setExpirySeconds(remaining);
    };
    updateExpiry();
    const timer = setInterval(updateExpiry, 1000);
    return () => clearInterval(timer);
  }, [challenge?.expiresAt]);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = setInterval(() => {
      setCooldownSeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldownSeconds]);

  if (!open || !version) return null;

  const currentVersion = latestServerState ?? version;
  const lifecycleBlocked = currentVersion.status !== 'PUBLISHED';
  const isBlockedUnsafe =
    guidance?.likelySafe === false ||
    errorCode === 'UNSAFE_PRICING_RETIREMENT' ||
    lifecycleBlocked;
  const isChallengeExpired = Boolean(challenge && expirySeconds <= 0);
  const requiresStateReload = (code: string | null) =>
    code === 'STALE_PRICING_VERSION' || code === 'PRICING_VERSION_NOT_EDITABLE';
  const markStateConflict = () => {
    setReconciliationRequired(true);
    setLatestServerState(null);
    setChallengeInvalidated(true);
    setOtp('');
  };

  const handleReloadLatest = async () => {
    setReloading(true);
    setReconciliationError(null);
    try {
      const latest = onReloadLatest
        ? await onReloadLatest(currentVersion.versionId)
        : await getPricingVersion(currentVersion.versionId);
      setLatestServerState(latest);
      setReconciliationRequired(false);
      setChallenge(null);
      setOtp('');
      setChallengeInvalidated(false);
      setCooldownSeconds(0);
      setStep('confirm');
      setError(
        latest.status === 'PUBLISHED'
          ? `Latest server state is PUBLISHED at revision ${latest.revision}. Request a new verification code before retiring.`
          : `Latest server state is ${latest.status} at revision ${latest.revision}; this version cannot be retired.`
      );
      setErrorCode(latest.status === 'PUBLISHED' ? null : 'PRICING_VERSION_NOT_EDITABLE');
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to reload the latest pricing version.';
      setReconciliationError(message);
    } finally {
      setReloading(false);
    }
  };

  const handleRequestChallenge = async () => {
    if (isBlockedUnsafe || reconciliationRequired) return;
    setBusy(true);
    setError(null);
    setErrorCode(null);
    try {
      const issued = await requestPricingPublicationChallenge(currentVersion.versionId, {
        action: 'RETIRE',
        revision: currentVersion.revision,
        effectiveFrom: currentVersion.effectiveFrom,
      });
      setChallenge(issued);
      setOtp('');
      setChallengeInvalidated(false);
      setCooldownSeconds(30);
      setStep('otp');
      showToast(`Retirement verification code sent to ${issued.maskedRecipient}.`, 'info');
    } catch (err) {
      const code = getPricingErrorCode(err);
      const payload = getPricingErrorPayload(err);
      const message =
        err instanceof Error ? err.message : 'Unable to send retirement verification code.';
      setErrorCode(code);
      if (code === 'STEP_UP_EMAIL_UNAVAILABLE') {
        setError(
          'Step-up email delivery is currently unavailable (HTTP 503). Configure email delivery before retiring a version.'
        );
      } else if (
        (code === 'OTP_RESEND_COOLDOWN' || code === 'OTP_RATE_LIMITED') &&
        typeof payload?.retryAfterSeconds === 'number'
      ) {
        setCooldownSeconds(Math.max(1, Math.ceil(payload.retryAfterSeconds)));
        setError(`${message} Retry in ${Math.ceil(payload.retryAfterSeconds)}s.`);
      } else {
        setError(message);
      }
      if (requiresStateReload(code)) markStateConflict();
      showToast(message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitRetire = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!challenge || isBlockedUnsafe || reconciliationRequired || challengeInvalidated) return;

    const trimmedOtp = otp.trim();
    if (!/^\d{6}$/.test(trimmedOtp)) {
      setError('Enter the 6-digit verification code sent to your email.');
      return;
    }

    setBusy(true);
    setError(null);
    setErrorCode(null);
    try {
      const retired = await retirePricingVersion(currentVersion.versionId, {
        challengeId: challenge.challengeId,
        otp: trimmedOtp,
        revision: currentVersion.revision,
        effectiveFrom: currentVersion.effectiveFrom,
      });
      setRetiredResult(retired);
      setStep('success');
      showToast(`Pricing version ${retired.versionId} retired.`);
      onRetired(retired);
    } catch (err) {
      const code = getPricingErrorCode(err);
      const payload = getPricingErrorPayload(err);
      const message =
        err instanceof Error ? err.message : 'Pricing version retirement failed.';
      setErrorCode(code);
      const isChallengeDead =
        code === 'INVALID_STEP_UP_CHALLENGE' ||
        code === 'STEP_UP_CHALLENGE_INVALIDATED' ||
        code === 'STEP_UP_CHALLENGE_ALREADY_USED' ||
        code === 'STEP_UP_CHALLENGE_EXPIRED' ||
        code === 'STEP_UP_CHALLENGE_UNUSABLE' ||
        code === 'STALE_PRICING_VERSION' ||
        (code === 'STEP_UP_CHALLENGE_LOCKED' &&
          (typeof payload?.retryAfterSeconds !== 'number' ||
            payload.retryAfterSeconds >= 900 ||
            message.toLowerCase().includes('new verification code')));
      if (isChallengeDead) {
        setChallengeInvalidated(true);
      }
      if (requiresStateReload(code)) markStateConflict();
      setError(message);
      showToast(message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      ref={dialogRef}
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="retire-modal-title"
      aria-describedby="retire-modal-description"
    >
      <p id="retire-modal-description" className="sr-only">
        Review the pricing version and confirm retirement with a single-use email verification code.
      </p>
      <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl sm:p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4 dark:border-slate-800">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-red-700 dark:text-red-400">
              Step-Up Verified Retirement
            </p>
            <h2
              id="retire-modal-title"
              className="mt-1 font-display text-lg font-bold text-slate-900 dark:text-white"
            >
              Retire <span className="font-mono">{currentVersion.versionId}</span>
            </h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close retirement dialog"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {reconciliationRequired && (
          <div className="mt-4 space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-100">
            <p>
              The retirement request conflicted with the server&apos;s current revision or lifecycle state. The verification challenge is invalidated; reload before taking any further action.
            </p>
            {reconciliationError && <p role="alert">{reconciliationError}</p>}
            <button
              type="button"
              disabled={reloading || busy}
              onClick={() => void handleReloadLatest()}
              className="inline-flex min-h-[38px] items-center gap-2 rounded-lg bg-amber-700 px-3 py-1.5 font-semibold text-white disabled:opacity-60"
            >
              {reloading ? 'Reloading...' : 'Reload latest pricing state'}
            </button>
          </div>
        )}

        {step === 'confirm' && (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-950 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-100">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700 dark:text-red-400" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-semibold">Consequences of Retiring</p>
                  <p>
                    Retiring permanently transitions <span className="font-mono">{currentVersion.versionId}</span>{' '}
                    (effective {formatDateIN(currentVersion.effectiveFrom)}) to{' '}
                    <strong>RETIRED</strong>. Retired versions remain readable for historical
                    audit, cannot be republished, and cannot be retired if doing so leaves an offer
                    without an active price or silently falls back to an older version.
                  </p>
                </div>
              </div>
            </div>

            {isBlockedUnsafe && (
              <div
                role="alert"
                className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-100"
              >
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
                  <div className="space-y-1">
                    <p className="font-semibold">
                      {lifecycleBlocked
                        ? `Version is ${currentVersion.status} and cannot be retired`
                        : 'Retirement Blocked by Safe-Retirement Policy'}
                    </p>
                    <p>{lifecycleBlocked ? `Latest server revision: ${currentVersion.revision}.` : error || guidance?.message}</p>
                  </div>
                </div>
              </div>
            )}

            {!isBlockedUnsafe && guidance && (
              <p className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                {guidance.message}
              </p>
            )}

            {error && !isBlockedUnsafe && (
              <p
                role="alert"
                className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
              >
                {error}
              </p>
            )}

            <div className="flex flex-col-reverse gap-3 border-t border-slate-200 pt-4 sm:flex-row sm:justify-end dark:border-slate-800">
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || isBlockedUnsafe || reconciliationRequired || cooldownSeconds > 0}
                onClick={() => void handleRequestChallenge()}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
              >
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Mail className="h-4 w-4" aria-hidden="true" />
                )}
                <span>
                  {busy
                    ? 'Sending OTP...'
                    : cooldownSeconds > 0
                      ? `Wait ${cooldownSeconds}s`
                      : 'Request Step-Up Verification Code'}
                </span>
              </button>
            </div>
          </div>
        )}

        {step === 'otp' && challenge && (
          <form onSubmit={(e) => void handleSubmitRetire(e)} className="mt-5 space-y-4">
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-950 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-100">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="font-semibold">
                    Verification code sent to{' '}
                    <span className="font-mono">{challenge.maskedRecipient}</span>
                  </p>
                  <p>
                    Bound to <span className="font-mono font-semibold">{challenge.versionId}</span>{' '}
                    (RETIRE, Rev {challenge.revision}).
                  </p>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white px-2.5 py-1 font-mono text-xs font-semibold text-red-800 tabular-nums dark:bg-slate-900 dark:text-red-300">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{formatCountdown(expirySeconds)}</span>
                </span>
              </div>
            </div>

            {isBlockedUnsafe && (
              <div
                role="alert"
                className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-100"
              >
                <p className="font-semibold">
                  {lifecycleBlocked
                    ? `Version is ${currentVersion.status} and cannot be retired`
                    : 'Retirement Blocked by Safe-Retirement Policy'}
                </p>
                <p className="mt-1">{lifecycleBlocked ? `Latest server revision: ${currentVersion.revision}.` : error || guidance?.message}</p>
              </div>
            )}

            <div>
              <label
                htmlFor="retire-otp-input"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                6-Digit Email Verification Code
              </label>
              <div className="relative mt-1">
                <KeyRound
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="retire-otp-input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="000000"
                  value={otp}
                  disabled={busy || isBlockedUnsafe || challengeInvalidated}
                  onChange={(e) => {
                    setOtp(e.target.value.replace(/\D/g, '').slice(0, 6));
                    if (!challengeInvalidated) {
                      setError(null);
                    }
                  }}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2.5 pl-9 pr-3 font-mono text-base tracking-[0.35em] text-slate-900 tabular-nums focus-visible:border-red-600 focus-visible:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
              </div>
            </div>

            {error && !isBlockedUnsafe && (
              <div
                role="alert"
                className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
              >
                <p>{error}</p>
                {challengeInvalidated && (
                  <p className="mt-1 font-medium">
                    The locked verification challenge was invalidated. You can request a new code below.
                  </p>
                )}
              </div>
            )}

            <div className="flex flex-col gap-3 border-t border-slate-200 pt-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
              <button
                type="button"
                disabled={busy || isBlockedUnsafe || reconciliationRequired || cooldownSeconds > 0}
                onClick={() => void handleRequestChallenge()}
                className="inline-flex min-h-[40px] items-center justify-center rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                {cooldownSeconds > 0
                  ? `${challengeInvalidated || isChallengeExpired ? 'Request new code in' : 'Resend in'} ${cooldownSeconds}s`
                  : challengeInvalidated || isChallengeExpired || errorCode === 'STEP_UP_CHALLENGE_LOCKED'
                    ? 'Request new code'
                    : 'Resend code'}
              </button>

              <div className="flex flex-col-reverse gap-2 sm:flex-row">
                <button
                  type="button"
                  disabled={busy}
                  onClick={onClose}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    busy ||
                    isBlockedUnsafe ||
                    reconciliationRequired ||
                    otp.length !== 6 ||
                    isChallengeExpired ||
                    challengeInvalidated
                  }
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600"
                >
                  {busy ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Archive className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>{busy ? 'Retiring...' : 'Confirm & Retire'}</span>
                </button>
              </div>
            </div>
          </form>
        )}

        {step === 'success' && retiredResult && (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-100">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-semibold">
                    Pricing version <span className="font-mono">{retiredResult.versionId}</span>{' '}
                    has been RETIRED
                  </p>
                  <p className="text-xs">
                    The version remains preserved as an immutable historical record.
                  </p>
                </div>
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex min-h-[44px] items-center rounded-lg bg-[#065F46] px-5 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
