import React from 'react';
import {
  Archive,
  ArrowLeft,
  Calculator,
  Edit3,
  Info,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import { formatDateIN } from '../../../lib/format';
import {
  formatBasisPointsPercent,
  formatPaiseToINR,
  type SafeRetirementGuidance,
} from '../../../lib/pricingUi';
import type { PricingVersionDetails } from '../../../lib/types/pricing';
import { ErrorRetryCard } from '../../ui/ErrorRetryCard';
import { PageSkeleton } from '../../ui/PageSkeleton';
import { PricingOfferBadge, PricingStatusBadge } from './PricingVersionBadges';

interface PricingVersionDetailViewProps {
  version: PricingVersionDetails | null;
  loading: boolean;
  error: string | null;
  retirementGuidance?: SafeRetirementGuidance | null;
  onRetry: () => void;
  onEditDraft: (version: PricingVersionDetails) => void;
  onOpenPreview: (version: PricingVersionDetails) => void;
  onOpenPublish: (version: PricingVersionDetails) => void;
  onOpenRetire: (version: PricingVersionDetails) => void;
  onBackToList?: () => void;
}

function DetailCard({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {title}
      </h3>
      <div className="mt-3 space-y-2.5">{children}</div>
    </section>
  );
}

function MetricRow({
  label,
  value,
  mono = false,
  muted = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
  muted?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <span className="text-slate-600 dark:text-slate-400">{label}</span>
      <span
        className={`text-right font-semibold ${
          mono ? 'font-mono tabular-nums' : 'tabular-nums'
        } ${
          muted
            ? 'text-slate-500 dark:text-slate-400'
            : 'text-slate-900 dark:text-white'
        }`}
      >
        {value}
      </span>
    </div>
  );
}

export function PricingVersionDetailView({
  version,
  loading,
  error,
  retirementGuidance,
  onRetry,
  onEditDraft,
  onOpenPreview,
  onOpenPublish,
  onOpenRetire,
  onBackToList,
}: PricingVersionDetailViewProps) {
  if (loading) {
    return <PageSkeleton variant="detail" rows={9} label="Loading pricing version details" />;
  }

  if (error) {
    return (
      <ErrorRetryCard
        title="Unable to load pricing version details"
        message={error}
        onRetry={onRetry}
        secondaryAction={
          onBackToList ? (
            <button
              type="button"
              onClick={onBackToList}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              Back to catalog
            </button>
          ) : undefined
        }
      />
    );
  }

  if (!version) {
    return null;
  }

  const isDraft = version.status === 'DRAFT';
  const isPublished = version.status === 'PUBLISHED';
  const isRetired = version.status === 'RETIRED';
  const retireBlockedByGuidance =
    isPublished && retirementGuidance !== undefined && retirementGuidance !== null && retirementGuidance.likelySafe === false;

  return (
    <div className="space-y-5">
      {/* Header & Scoped Actions */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-2">
            {onBackToList && (
              <button
                type="button"
                onClick={onBackToList}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#065F46] hover:text-teal-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:text-emerald-400"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>All pricing versions</span>
              </button>
            )}
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-mono text-xl font-bold text-slate-900 dark:text-white">
                {version.versionId}
              </h2>
              <PricingOfferBadge offer={version.offer} />
              <PricingStatusBadge status={version.status} />
              <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs font-medium text-slate-700 tabular-nums dark:bg-slate-800 dark:text-slate-300">
                Rev {version.revision}
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Effective from{' '}
              <span className="font-semibold text-slate-900 tabular-nums dark:text-white">
                {formatDateIN(version.effectiveFrom)}
              </span>{' '}
              (<span className="font-mono">{version.effectiveFrom}</span>) · All subscription and
              usage amounts are in INR before GST.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenPreview(version)}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Calculator className="h-4 w-4" aria-hidden="true" />
              <span>Preview</span>
            </button>

            {isDraft && (
              <>
                <button
                  type="button"
                  onClick={() => onEditDraft(version)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Edit3 className="h-4 w-4" aria-hidden="true" />
                  <span>Edit Draft</span>
                </button>
                <button
                  type="button"
                  onClick={() => onOpenPublish(version)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900"
                >
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>Publish Version</span>
                </button>
              </>
            )}

            {isPublished && (
              <button
                type="button"
                disabled={retireBlockedByGuidance}
                onClick={() => onOpenRetire(version)}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300 dark:hover:bg-red-950/70"
              >
                <Archive className="h-4 w-4" aria-hidden="true" />
                <span>Retire Version</span>
              </button>
            )}
          </div>
        </div>

        {/* Status-specific policy banner */}
        {isPublished && (
          <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#065F46] dark:text-emerald-400" aria-hidden="true" />
            <div className="space-y-1">
              <p>
                Published pricing fields are immutable. To adjust prices, create a new draft version
                with a new effective date. Publishing never auto-assigns or reprices existing
                organizations.
              </p>
              {retirementGuidance && (
                <p
                  className={
                    retirementGuidance.likelySafe === false
                      ? 'font-medium text-amber-800 dark:text-amber-300'
                      : 'text-slate-600 dark:text-slate-400'
                  }
                >
                  {retirementGuidance.message}
                </p>
              )}
            </div>
          </div>
        )}

        {isRetired && (
          <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
            <p>
              This pricing version is retired and read-only. It remains preserved as an immutable
              historical record for audit and past invoice verification.
            </p>
          </div>
        )}
      </div>

      {/* 9 Structured Pricing & Metadata Sections */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
        {/* 1. Property pricing */}
        <DetailCard title="1. Property Pricing">
          <MetricRow
            label="First property (monthly)"
            value={formatPaiseToINR(version.firstPropertyMonthlyPaise)}
            mono
          />
          <MetricRow
            label="Each additional property (monthly)"
            value={formatPaiseToINR(version.additionalPropertyMonthlyPaise)}
            mono
          />
        </DetailCard>

        {/* 2. Bed pricing */}
        <DetailCard title="2. Bed Pricing">
          <MetricRow
            label="Per billable bed (monthly)"
            value={formatPaiseToINR(version.perBedMonthlyPaise)}
            mono
          />
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Billable-bed eligibility rules are enforced at subscription billing time.
          </p>
        </DetailCard>

        {/* 3. Minimum charge */}
        <DetailCard title="3. Minimum Charge">
          <MetricRow
            label="Minimum monthly charge"
            value={formatPaiseToINR(version.minimumMonthlyPaise)}
            mono
          />
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Applied when first property + additional properties + beds fall below the floor.
          </p>
        </DetailCard>

        {/* 4. Trial and price lock */}
        <DetailCard title="4. Trial & Price Lock">
          <MetricRow
            label="Trial duration"
            value={`${version.trialDurationDays} days`}
          />
          <MetricRow
            label="Price lock period"
            value={
              version.priceLockMonths === null
                ? 'No price lock'
                : `${version.priceLockMonths} ${version.priceLockMonths === 1 ? 'month' : 'months'}`
            }
            muted={version.priceLockMonths === null}
          />
        </DetailCard>

        {/* 5. Annual discount */}
        <DetailCard title="5. Annual Discount">
          <MetricRow
            label="Annual prepayment discount"
            value={formatBasisPointsPercent(version.annualDiscountBasisPoints)}
            mono
          />
          <MetricRow
            label="Basis points"
            value={`${version.annualDiscountBasisPoints} bps`}
            mono
            muted
          />
        </DetailCard>

        {/* 6. WhatsApp usage */}
        <DetailCard title="6. WhatsApp Usage">
          <MetricRow
            label="Utility message (delivered)"
            value={formatPaiseToINR(version.whatsappUtilityPerMessagePaise)}
            mono
          />
          <MetricRow
            label="Marketing message (delivered)"
            value={formatPaiseToINR(version.whatsappMarketingPerMessagePaise)}
            mono
          />
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Annual subscription discounts do not apply to WhatsApp usage charges.
          </p>
        </DetailCard>

        {/* 7. Email allowance */}
        <DetailCard title="7. Email Allowance">
          <MetricRow
            label="Free emails per billable bed / month"
            value={String(version.emailFreePerBedPerMonth)}
            mono
          />
          <p className="text-xs text-amber-800 dark:text-amber-300">
            Email overage pricing is not finalized; overage is tracked/warned without charging an
            unapproved rate.
          </p>
        </DetailCard>

        {/* 8. In-app pricing */}
        <DetailCard title="8. In-App Pricing">
          <MetricRow
            label="In-app notification rate"
            value={`${formatPaiseToINR(version.inAppPerMessagePaise)} / Free`}
            mono
          />
          <p className="text-xs text-slate-500 dark:text-slate-400">
            In-app notifications remain free even if prepaid WhatsApp wallet balance reaches zero.
          </p>
        </DetailCard>

        {/* 9. Version metadata */}
        <DetailCard title="9. Version Metadata">
          <MetricRow label="Version ID" value={version.versionId} mono />
          <MetricRow label="Revision" value={String(version.revision)} mono />
          <MetricRow label="Effective from" value={version.effectiveFrom} mono />
          <MetricRow
            label="Created by"
            value={`${version.createdBy.name} (#${version.createdBy.id})`}
          />
          <MetricRow label="Created at" value={formatDateIN(version.createdAt)} />
          <MetricRow
            label="Published by"
            value={
              version.publishedBy
                ? `${version.publishedBy.name} (#${version.publishedBy.id})`
                : 'Not published'
            }
            muted={!version.publishedBy}
          />
          <MetricRow
            label="Published at"
            value={version.publishedAt ? formatDateIN(version.publishedAt) : 'Not published'}
            muted={!version.publishedAt}
          />
        </DetailCard>
      </div>
    </div>
  );
}
