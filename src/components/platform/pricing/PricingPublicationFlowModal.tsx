import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  Clock,
  KeyRound,
  Loader2,
  Mail,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useToast } from '../../../context/ToastContext';
import { useAccessibleDialog } from '../../ui/useAccessibleDialog';
import { formatDateIN } from '../../../lib/format';
import {
  getPricingErrorCode,
  getPricingErrorPayload,
  publishPricingVersion,
  requestPricingPublicationChallenge,
} from '../../../lib/pricingApi';
import {
  formatBasisPointsPercent,
  formatPaiseToINR,
  isValidIsoCalendarDate,
} from '../../../lib/pricingUi';
import type {
  PricingPublicationChallengeResponse,
  PricingVersionDetails,
} from '../../../lib/types/pricing';
import { PricingOfferBadge } from './PricingVersionBadges';

export type PublicationModalStep = 'review' | 'otp' | 'success';

interface PricingPublicationFlowModalProps {
  open: boolean;
  version: PricingVersionDetails | null;
  onClose: () => void;
  onPublished: (published: PricingVersionDetails) => void;
  onPreviewBeforePublish?: (version: PricingVersionDetails) => void;
  onReloadRequired?: (versionId: string) => void;
  initialStep?: PublicationModalStep;
  initialChallenge?: PricingPublicationChallengeResponse | null;
  initialError?: string | null;
}

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function PricingPublicationFlowModal({
  open,
  version,
  onClose,
  onPublished,
  onPreviewBeforePublish,
  onReloadRequired,
  initialStep = 'review',
  initialChallenge = null,
  initialError = null,
}: PricingPublicationFlowModalProps) {
  const { showToast } = useToast();

  const [step, setStep] = useState<PublicationModalStep>(initialStep);
  const [effectiveFrom, setEffectiveFrom] = useState<string>(version?.effectiveFrom ?? '');
  const [challenge, setChallenge] = useState<PricingPublicationChallengeResponse | null>(
    initialChallenge
  );
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [challengeInvalidated, setChallengeInvalidated] = useState(false);
  const [publishedResult, setPublishedResult] = useState<PricingVersionDetails | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [expirySeconds, setExpirySeconds] = useState(0);
  const dialogRef = useAccessibleDialog(open && Boolean(version), busy, onClose);

  useEffect(() => {
    if (!open || !version) return;
    setStep(initialStep);
    setEffectiveFrom(version.effectiveFrom);
    setChallenge(initialChallenge);
    setOtp('');
    setBusy(false);
    setError(initialError);
    setErrorCode(null);
    setChallengeInvalidated(false);
    setPublishedResult(null);
    setCooldownSeconds(0);
  }, [open, version?.versionId, version?.revision, initialStep, initialChallenge, initialError]);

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

  const isChallengeExpired = Boolean(challenge && expirySeconds <= 0);
  const effectiveDateValid = isValidIsoCalendarDate(effectiveFrom.trim());

  const handleRequestChallenge = async () => {
    if (!effectiveDateValid) {
      setError('Enter a valid effective date (YYYY-MM-DD) before requesting a verification code.');
      return;
    }
    setBusy(true);
    setError(null);
    setErrorCode(null);
    try {
      const issued = await requestPricingPublicationChallenge(version.versionId, {
        action: 'PUBLISH',
        revision: version.revision,
        effectiveFrom: effectiveFrom.trim(),
      });
      setChallenge(issued);
      setOtp('');
      setChallengeInvalidated(false);
      setCooldownSeconds(30);
      setStep('otp');
      showToast(`Verification code sent to ${issued.maskedRecipient}.`, 'info');
    } catch (err) {
      const code = getPricingErrorCode(err);
      const payload = getPricingErrorPayload(err);
      const message =
        err instanceof Error ? err.message : 'Unable to send step-up verification code.';
      setErrorCode(code);

      if (code === 'STEP_UP_EMAIL_UNAVAILABLE') {
        setError(
          'Step-up email delivery is not configured or temporarily unavailable (HTTP 503). Configure email delivery before publishing.'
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
      showToast(message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleChangeEffectiveDate = () => {
    setChallenge(null);
    setOtp('');
    setError(null);
    setErrorCode(null);
    setChallengeInvalidated(false);
    setStep('review');
  };

  const handleSubmitPublish = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!challenge) return;

    const trimmedOtp = otp.trim();
    if (!/^\d{6}$/.test(trimmedOtp)) {
      setError('Enter the 6-digit verification code sent to your email.');
      return;
    }

    setBusy(true);
    setError(null);
    setErrorCode(null);
    try {
      const published = await publishPricingVersion(version.versionId, {
        challengeId: challenge.challengeId,
        otp: trimmedOtp,
        revision: version.revision,
        effectiveFrom: challenge.effectiveFrom,
      });
      setPublishedResult(published);
      setStep('success');
      showToast(`Pricing version ${published.versionId} published.`);
      onPublished(published);
    } catch (err) {
      const code = getPricingErrorCode(err);
      const payload = getPricingErrorPayload(err);
      const message =
        err instanceof Error ? err.message : 'Pricing version publication failed.';
      setErrorCode(code);
      const isChallengeDead =
        code === 'STEP_UP_CHALLENGE_INVALIDATED' ||
        code === 'STEP_UP_CHALLENGE_ALREADY_USED' ||
        code === 'STEP_UP_CHALLENGE_EXPIRED' ||
        (code === 'STEP_UP_CHALLENGE_LOCKED' &&
          (typeof payload?.retryAfterSeconds !== 'number' ||
            payload.retryAfterSeconds >= 900 ||
            message.toLowerCase().includes('new verification code')));
      if (isChallengeDead) {
        setChallengeInvalidated(true);
      }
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
      aria-labelledby="publish-modal-title"
      aria-describedby="publish-modal-description"
    >
      <p id="publish-modal-description" className="sr-only">
        Review the pricing version and confirm publication with a single-use email verification code.
      </p>
      <div className="max-h-[92dvh] w-full max-w-xl overflow-y-auto rounded-t-2xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl sm:p-6 dark:border-slate-800 dark:bg-slate-900">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4 dark:border-slate-800">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-[#065F46] dark:text-emerald-400">
              Step-Up Verified Publication
            </p>
            <h2
              id="publish-modal-title"
              className="mt-1 font-display text-lg font-bold text-slate-900 dark:text-white"
            >
              Publish <span className="font-mono">{version.versionId}</span>
            </h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close publication dialog"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Step Indicator */}
        <ol className="mt-4 grid grid-cols-3 gap-2 text-xs" aria-label="Publication steps">
          <li
            className={`rounded-lg border px-2.5 py-2 text-center font-semibold ${
              step === 'review'
                ? 'border-emerald-600 bg-emerald-50 text-teal-900 dark:bg-teal-950/60 dark:text-teal-200'
                : 'border-slate-200 text-slate-600 dark:border-slate-800 dark:text-slate-400'
            }`}
          >
            1. Review &amp; Date
          </li>
          <li
            className={`rounded-lg border px-2.5 py-2 text-center font-semibold ${
              step === 'otp'
                ? 'border-emerald-600 bg-emerald-50 text-teal-900 dark:bg-teal-950/60 dark:text-teal-200'
                : 'border-slate-200 text-slate-600 dark:border-slate-800 dark:text-slate-400'
            }`}
          >
            2. Email OTP
          </li>
          <li
            className={`rounded-lg border px-2.5 py-2 text-center font-semibold ${
              step === 'success'
                ? 'border-emerald-600 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200'
                : 'border-slate-200 text-slate-600 dark:border-slate-800 dark:text-slate-400'
            }`}
          >
            3. Confirmed
          </li>
        </ol>

        {step === 'review' && (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-100">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-semibold">
                    Publication updates the catalog&apos;s effective pricing configuration
                  </p>
                  <p>
                    Once published, all pricing fields become immutable. Existing organizations are
                    NOT automatically assigned or repriced by publishing a catalog version.
                  </p>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs dark:border-slate-800 dark:bg-slate-950">
              <div className="mb-3 flex items-center justify-between">
                <span className="font-semibold text-slate-900 dark:text-white">
                  Draft Summary (Revision {version.revision})
                </span>
                <PricingOfferBadge offer={version.offer} />
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
                <div>
                  <dt className="text-slate-500 dark:text-slate-400">First / Additional Property</dt>
                  <dd className="font-mono font-semibold text-slate-900 tabular-nums dark:text-white">
                    {formatPaiseToINR(version.firstPropertyMonthlyPaise)} /{' '}
                    {formatPaiseToINR(version.additionalPropertyMonthlyPaise)}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500 dark:text-slate-400">Per Bed / Minimum</dt>
                  <dd className="font-mono font-semibold text-slate-900 tabular-nums dark:text-white">
                    {formatPaiseToINR(version.perBedMonthlyPaise)} /{' '}
                    {formatPaiseToINR(version.minimumMonthlyPaise)}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500 dark:text-slate-400">Annual Discount / Lock</dt>
                  <dd className="font-semibold text-slate-900 tabular-nums dark:text-white">
                    {formatBasisPointsPercent(version.annualDiscountBasisPoints)} ·{' '}
                    {version.priceLockMonths === null
                      ? 'No price lock'
                      : `${version.priceLockMonths} mo lock`}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500 dark:text-slate-400">WhatsApp Utility / Mktg</dt>
                  <dd className="font-mono font-semibold text-slate-900 tabular-nums dark:text-white">
                    {formatPaiseToINR(version.whatsappUtilityPerMessagePaise)} /{' '}
                    {formatPaiseToINR(version.whatsappMarketingPerMessagePaise)}
                  </dd>
                </div>
              </dl>

              {onPreviewBeforePublish && (
                <button
                  type="button"
                  onClick={() => onPreviewBeforePublish(version)}
                  className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-[#065F46] hover:underline dark:text-emerald-400"
                >
                  <Calculator className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Open pricing preview before publishing</span>
                </button>
              )}
            </div>

            <div>
              <label
                htmlFor="publish-effective-from"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Confirm Effective From Date (YYYY-MM-DD, Asia/Kolkata)
              </label>
              <input
                id="publish-effective-from"
                type="date"
                value={effectiveFrom}
                disabled={busy}
                onChange={(e) => {
                  setEffectiveFrom(e.target.value);
                  setError(null);
                }}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900 tabular-nums focus-visible:border-emerald-600 focus-visible:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                The OTP challenge will be bound to this exact effective date and revision{' '}
                {version.revision}. Changing it afterward requires a new OTP.
              </p>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
              >
                <p>{error}</p>
                {errorCode === 'STALE_PRICING_VERSION' && onReloadRequired && (
                  <button
                    type="button"
                    onClick={() => onReloadRequired(version.versionId)}
                    className="mt-2 font-semibold underline"
                  >
                    Reload latest version
                  </button>
                )}
              </div>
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
                disabled={busy || !effectiveDateValid || cooldownSeconds > 0}
                onClick={() => void handleRequestChallenge()}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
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
                      : 'Request Email Verification Code'}
                </span>
              </button>
            </div>
          </div>
        )}

        {step === 'otp' && challenge && (
          <form onSubmit={(e) => void handleSubmitPublish(e)} className="mt-5 space-y-4">
            <div className="rounded-xl border border-teal-200 bg-emerald-50 p-4 text-xs text-teal-950 dark:border-teal-900/60 dark:bg-teal-950/40 dark:text-teal-100">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="font-semibold">
                    Verification code sent to{' '}
                    <span className="font-mono">{challenge.maskedRecipient}</span>
                  </p>
                  <p>
                    Bound to <span className="font-mono font-semibold">{challenge.versionId}</span>{' '}
                    (Rev {challenge.revision}), effective{' '}
                    <span className="font-mono font-semibold">{challenge.effectiveFrom}</span>.
                  </p>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white px-2.5 py-1 font-mono text-xs font-semibold text-teal-800 tabular-nums dark:bg-slate-900 dark:text-emerald-300">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{formatCountdown(expirySeconds)}</span>
                </span>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={handleChangeEffectiveDate}
                className="mt-2 text-xs font-semibold text-teal-800 underline hover:text-teal-950 dark:text-emerald-300"
              >
                Change effective date (requires new verification code)
              </button>
            </div>

            {isChallengeExpired && (
              <p
                role="alert"
                className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-200"
              >
                This verification code has expired. Request a fresh code below.
              </p>
            )}

            <div>
              <label
                htmlFor="publish-otp-input"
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
                  id="publish-otp-input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="000000"
                  value={otp}
                  disabled={busy || challengeInvalidated}
                  onChange={(e) => {
                    setOtp(e.target.value.replace(/\D/g, '').slice(0, 6));
                    if (!challengeInvalidated) {
                      setError(null);
                    }
                  }}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2.5 pl-9 pr-3 font-mono text-base tracking-[0.35em] text-slate-900 tabular-nums focus-visible:border-emerald-600 focus-visible:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
              </div>
            </div>

            {error && (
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
                {errorCode === 'STALE_PRICING_VERSION' && onReloadRequired && (
                  <button
                    type="button"
                    onClick={() => onReloadRequired(version.versionId)}
                    className="mt-2 font-semibold underline"
                  >
                    Reload latest version
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-col gap-3 border-t border-slate-200 pt-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
              <button
                type="button"
                disabled={busy || cooldownSeconds > 0}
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
                  disabled={busy || otp.length !== 6 || isChallengeExpired || challengeInvalidated}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                >
                  {busy ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>{busy ? 'Publishing...' : 'Confirm & Publish'}</span>
                </button>
              </div>
            </div>
          </form>
        )}

        {step === 'success' && publishedResult && (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-100">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-semibold">
                    Pricing version <span className="font-mono">{publishedResult.versionId}</span>{' '}
                    is now PUBLISHED
                  </p>
                  <p className="text-xs">
                    Effective from {formatDateIN(publishedResult.effectiveFrom)} (
                    <span className="font-mono">{publishedResult.effectiveFrom}</span>). Existing
                    organizations were not automatically reassigned.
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
