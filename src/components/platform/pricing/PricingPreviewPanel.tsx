import { Select } from '../../ui/Select';
import React, { useEffect, useState } from 'react';
import { ArrowLeft, Calculator, Info, Loader2 } from 'lucide-react';
import { previewPricingEstimate } from '../../../lib/pricingApi';
import {
  formatBasisPointsPercent,
  formatPaiseToINR,
  isValidIsoCalendarDate,
  parseBoundedIntegerInput,
  parsePercentInputToBasisPoints,
  PG_INT4_MAX,
} from '../../../lib/pricingUi';
import type {
  BillingInterval,
  PricingLineItem,
  PricingLineType,
  PricingPreviewDraftPayload,
  PricingPreviewResponse,
} from '../../../lib/types/pricing';
import { ErrorRetryCard } from '../../ui/ErrorRetryCard';

function getLineItemAmountPaise(
  lineItems: readonly PricingLineItem[],
  type: PricingLineType
): number {
  let total = 0n;
  for (const item of lineItems) {
    if (item.type === type) {
      total += BigInt(item.amountPaise);
    }
  }
  return Number(total);
}

interface PricingPreviewPanelProps {
  sourceLabel: string;
  versionId?: string;
  draft?: PricingPreviewDraftPayload;
  defaultEffectiveDate: string;
  onBack?: () => void;
  initialPreview?: PricingPreviewResponse | null;
}

const inputClass =
  'mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus-visible:border-emerald-600 focus-visible:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-950 dark:text-white';

export function PricingPreviewPanel({
  sourceLabel,
  versionId,
  draft,
  defaultEffectiveDate,
  onBack,
  initialPreview = null,
}: PricingPreviewPanelProps) {
  const [propertyCountInput, setPropertyCountInput] = useState('1');
  const [bedCountInput, setBedCountInput] = useState('30');
  const [billingInterval, setBillingInterval] = useState<BillingInterval>('MONTHLY');
  const [effectiveDate, setEffectiveDate] = useState(defaultEffectiveDate);
  const [taxEnabled, setTaxEnabled] = useState(true);
  const [taxRatePercentInput, setTaxRatePercentInput] = useState('18');
  const [taxDescription, setTaxDescription] = useState('GST (18% standard assumption)');
  const [utilityMessagesInput, setUtilityMessagesInput] = useState('0');
  const [marketingMessagesInput, setMarketingMessagesInput] = useState('0');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PricingPreviewResponse | null>(initialPreview);

  useEffect(() => {
    setEffectiveDate(defaultEffectiveDate);
  }, [defaultEffectiveDate]);

  const runPreview = async (event?: React.FormEvent) => {
    event?.preventDefault();
    setError(null);

    const parsedProps = parseBoundedIntegerInput(propertyCountInput, {
      label: 'Property count',
      min: 1,
      max: 1_000_000,
    });
    if (!parsedProps.ok) {
      setError(parsedProps.error);
      return;
    }

    const parsedBeds = parseBoundedIntegerInput(bedCountInput, {
      label: 'Billable bed count',
      min: 0,
      max: PG_INT4_MAX,
    });
    if (!parsedBeds.ok) {
      setError(parsedBeds.error);
      return;
    }

    if (!isValidIsoCalendarDate(effectiveDate)) {
      setError('Effective date must be a valid YYYY-MM-DD date.');
      return;
    }

    let taxRateBasisPoints = 0;
    if (taxEnabled) {
      const parsedTaxRate = parsePercentInputToBasisPoints(taxRatePercentInput);
      if (!parsedTaxRate.ok) {
        setError(parsedTaxRate.error);
        return;
      }
      taxRateBasisPoints = parsedTaxRate.value;
    }

    const trimmedTaxDesc = taxDescription.trim();
    if (!trimmedTaxDesc) {
      setError('Tax assumption description is required.');
      return;
    }

    const parsedUtility = parseBoundedIntegerInput(utilityMessagesInput || '0', {
      label: 'WhatsApp utility messages',
      min: 0,
      max: PG_INT4_MAX,
    });
    if (!parsedUtility.ok) {
      setError(parsedUtility.error);
      return;
    }

    const parsedMarketing = parseBoundedIntegerInput(marketingMessagesInput || '0', {
      label: 'WhatsApp marketing messages',
      min: 0,
      max: PG_INT4_MAX,
    });
    if (!parsedMarketing.ok) {
      setError(parsedMarketing.error);
      return;
    }

    setBusy(true);
    try {
      const response = await previewPricingEstimate({
        ...(draft ? { draft } : { versionId }),
        propertyCount: parsedProps.value,
        billableBedCount: parsedBeds.value,
        billingInterval,
        effectiveDate,
        tax: {
          enabled: taxEnabled,
          rateBasisPoints: taxEnabled ? taxRateBasisPoints : 0,
          description: trimmedTaxDesc,
          effectiveFrom: effectiveDate,
        },
        whatsappUsage: {
          utilityDeliveredMessages: parsedUtility.value,
          marketingDeliveredMessages: parsedMarketing.value,
        },
      });
      setPreview(response);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to calculate server pricing preview.'
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-labelledby="pricing-preview-heading"
      className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
    >
      <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
        <div className="space-y-1">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#065F46] hover:text-teal-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:text-emerald-400"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Back</span>
            </button>
          )}
          <h2
            id="pricing-preview-heading"
            className="font-display text-lg font-bold text-slate-900 dark:text-white"
          >
            Pricing Preview — <span className="font-mono">{sourceLabel}</span>
          </h2>
        </div>
      </div>

      {/* Prominent Estimate-Only Notice */}
      <div
        role="note"
        className="flex items-start gap-2.5 rounded-lg border border-teal-200 bg-emerald-50 px-3.5 py-3 text-xs text-teal-950 dark:border-teal-900/60 dark:bg-teal-950/40 dark:text-teal-100"
      >
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#065F46] dark:text-emerald-400" aria-hidden="true" />
        <p className="font-medium">
          Estimate only — previewing does not publish pricing, assign versions to organizations,
          create invoices, or charge customers. All totals are calculated by the server pricing
          engine in integer paise.
        </p>
      </div>

      {/* Interactive Inputs */}
      <form onSubmit={(e) => void runPreview(e)} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label
              htmlFor="preview-property-count"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Property count
            </label>
            <input
              id="preview-property-count"
              type="number"
              min={1}
              step={1}
              value={propertyCountInput}
              onChange={(e) => setPropertyCountInput(e.target.value)}
              className={`${inputClass} font-mono tabular-nums`}
            />
          </div>

          <div>
            <label
              htmlFor="preview-bed-count"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Billable bed count
            </label>
            <input
              id="preview-bed-count"
              type="number"
              min={0}
              step={1}
              value={bedCountInput}
              onChange={(e) => setBedCountInput(e.target.value)}
              className={`${inputClass} font-mono tabular-nums`}
            />
          </div>

          <div>
            <label
              htmlFor="preview-billing-interval"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Billing interval
            </label>
            <Select
              id="preview-billing-interval"
              value={billingInterval}
              onChange={(e) => setBillingInterval(e.target.value as BillingInterval)}
              className={inputClass}
            >
              <option value="MONTHLY">Monthly (1 month)</option>
              <option value="ANNUAL">Annual prepayment (12 months)</option>
            </Select>
          </div>

          <div>
            <label
              htmlFor="preview-effective-date"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Preview effective date
            </label>
            <input
              id="preview-effective-date"
              type="date"
              value={effectiveDate}
              onChange={(e) => setEffectiveDate(e.target.value)}
              className={`${inputClass} font-mono tabular-nums`}
            />
          </div>
        </div>

        {/* Tax & Usage Assumptions */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-slate-200 p-3.5 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
                Tax Assumptions
              </span>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={taxEnabled}
                  onChange={(e) => setTaxEnabled(e.target.checked)}
                  className="h-4 w-4 accent-teal-700"
                />
                <span>Include GST / Tax</span>
              </label>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="preview-tax-rate"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Tax rate (%)
                </label>
                <input
                  id="preview-tax-rate"
                  type="text"
                  inputMode="decimal"
                  disabled={!taxEnabled}
                  value={taxRatePercentInput}
                  onChange={(e) => setTaxRatePercentInput(e.target.value)}
                  className={`${inputClass} font-mono tabular-nums`}
                />
              </div>
              <div>
                <label
                  htmlFor="preview-tax-description"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Assumption label
                </label>
                <input
                  id="preview-tax-description"
                  type="text"
                  value={taxDescription}
                  onChange={(e) => setTaxDescription(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 p-3.5 dark:border-slate-800">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
              Optional WhatsApp Usage Simulation
            </span>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="preview-wa-utility-count"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Delivered utility messages
                </label>
                <input
                  id="preview-wa-utility-count"
                  type="number"
                  min={0}
                  step={1}
                  value={utilityMessagesInput}
                  onChange={(e) => setUtilityMessagesInput(e.target.value)}
                  className={`${inputClass} font-mono tabular-nums`}
                />
              </div>
              <div>
                <label
                  htmlFor="preview-wa-marketing-count"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Delivered marketing messages
                </label>
                <input
                  id="preview-wa-marketing-count"
                  type="number"
                  min={0}
                  step={1}
                  value={marketingMessagesInput}
                  onChange={(e) => setMarketingMessagesInput(e.target.value)}
                  className={`${inputClass} font-mono tabular-nums`}
                />
              </div>
            </div>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={busy}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#065F46] px-5 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900"
          >
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Calculator className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{busy ? 'Calculating estimate...' : 'Calculate Server Estimate'}</span>
          </button>
        </div>
      </form>

      {error && (
        <ErrorRetryCard
          title="Preview calculation failed"
          message={error}
          onRetry={() => void runPreview()}
        />
      )}

      {preview && (
        <div className="space-y-4 border-t border-slate-200 pt-5 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
              Server Breakdown (Estimate Only)
            </h3>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
              {preview.offer} · {preview.billingInterval} ({preview.billingMonths}{' '}
              {preview.billingMonths === 1 ? 'month' : 'months'}) · Trial {preview.trialDurationDays}{' '}
              days
            </span>
          </div>

          {/* 3 Distinct Sections: Subscription, Usage, Tax */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {/* 1. Subscription */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/60">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
                1. Subscription Charges
              </h4>
              <dl className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600 dark:text-slate-400">First property</dt>
                  <dd className="font-mono font-semibold text-slate-900 tabular-nums dark:text-white">
                    {formatPaiseToINR(preview.subscription.firstPropertyPaise)}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600 dark:text-slate-400">Additional properties</dt>
                  <dd className="font-mono font-semibold text-slate-900 tabular-nums dark:text-white">
                    {formatPaiseToINR(preview.subscription.additionalPropertiesPaise)}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600 dark:text-slate-400">Billable beds</dt>
                  <dd className="font-mono font-semibold text-slate-900 tabular-nums dark:text-white">
                    {formatPaiseToINR(preview.subscription.billableBedsPaise)}
                  </dd>
                </div>
                {preview.subscription.minimumAdjustmentPaise > 0 && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-600 dark:text-slate-400">Minimum charge adjustment</dt>
                    <dd className="font-mono font-semibold text-slate-900 tabular-nums dark:text-white">
                      {formatPaiseToINR(preview.subscription.minimumAdjustmentPaise)}
                    </dd>
                  </div>
                )}
                <div className="flex justify-between gap-2 border-t border-slate-200 pt-2 dark:border-slate-800">
                  <dt className="text-slate-700 dark:text-slate-300">Monthly subtotal</dt>
                  <dd className="font-mono font-semibold text-slate-900 tabular-nums dark:text-white">
                    {formatPaiseToINR(preview.subscription.monthlySubtotalPaise)}
                  </dd>
                </div>
                {preview.subscription.annualSubtotalPaise !== null && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-700 dark:text-slate-300">Annual subtotal (12 mo)</dt>
                    <dd className="font-mono font-semibold text-slate-900 tabular-nums dark:text-white">
                      {formatPaiseToINR(preview.subscription.annualSubtotalPaise)}
                    </dd>
                  </div>
                )}
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-700 dark:text-slate-300">Annual discount</dt>
                  <dd className="font-mono font-semibold text-emerald-700 tabular-nums dark:text-emerald-400">
                    -{formatPaiseToINR(preview.subscription.annualDiscountPaise)}
                  </dd>
                </div>
                <div className="flex justify-between gap-2 border-t border-slate-200 pt-2 dark:border-slate-800">
                  <dt className="font-semibold text-slate-900 dark:text-white">
                    {preview.subscription.discountedAnnualSubscriptionPaise !== null
                      ? 'Discounted annual subscription'
                      : 'Subscription total'}
                  </dt>
                  <dd className="font-mono font-bold text-slate-900 tabular-nums dark:text-white">
                    {formatPaiseToINR(preview.subscription.subscriptionAfterDiscountPaise)}
                  </dd>
                </div>
              </dl>
            </div>

            {/* 2. Usage-Based Notification Charges */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/60">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
                2. Usage Charges (No Annual Discount)
              </h4>
              <dl className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600 dark:text-slate-400">
                    WhatsApp utility ({preview.usage.whatsappUtilityDeliveredMessages} ×{' '}
                    {formatPaiseToINR(preview.usage.whatsappUtilityPerMessagePaise)})
                  </dt>
                  <dd className="font-mono font-semibold text-slate-900 tabular-nums dark:text-white">
                    {formatPaiseToINR(
                      getLineItemAmountPaise(preview.lineItems, 'WHATSAPP_UTILITY')
                    )}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600 dark:text-slate-400">
                    WhatsApp marketing ({preview.usage.whatsappMarketingDeliveredMessages} ×{' '}
                    {formatPaiseToINR(preview.usage.whatsappMarketingPerMessagePaise)})
                  </dt>
                  <dd className="font-mono font-semibold text-slate-900 tabular-nums dark:text-white">
                    {formatPaiseToINR(
                      getLineItemAmountPaise(preview.lineItems, 'WHATSAPP_MARKETING')
                    )}
                  </dd>
                </div>
                <div className="flex justify-between gap-2 border-t border-slate-200 pt-2 dark:border-slate-800">
                  <dt className="font-semibold text-slate-900 dark:text-white">WhatsApp usage total</dt>
                  <dd className="font-mono font-bold text-slate-900 tabular-nums dark:text-white">
                    {formatPaiseToINR(preview.usage.whatsappUsagePaise)}
                  </dd>
                </div>
                <div className="flex justify-between gap-2 pt-1">
                  <dt className="text-slate-600 dark:text-slate-400">Free email allowance</dt>
                  <dd className="font-mono font-semibold text-slate-900 tabular-nums dark:text-white">
                    {preview.usage.freeEmailAllowance.totalEmails} emails
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600 dark:text-slate-400">In-app notifications</dt>
                  <dd className="font-mono font-semibold text-slate-900 tabular-nums dark:text-white">
                    {formatPaiseToINR(preview.usage.inAppNotificationCostPaise)} / Free
                  </dd>
                </div>
              </dl>
              <p className="mt-3 text-[11px] leading-relaxed text-amber-800 dark:text-amber-300">
                {preview.usage.emailOverageNote}
              </p>
            </div>

            {/* 3. Tax & Total Payable */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/60">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
                3. Tax &amp; Estimated Total
              </h4>
              <dl className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600 dark:text-slate-400">Taxable amount</dt>
                  <dd className="font-mono font-semibold text-slate-900 tabular-nums dark:text-white">
                    {formatPaiseToINR(preview.tax.taxableAmountPaise)}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-600 dark:text-slate-400">
                    Tax (
                    {preview.tax.assumptions.enabled
                      ? formatBasisPointsPercent(preview.tax.assumptions.rateBasisPoints)
                      : 'Disabled'}
                    )
                  </dt>
                  <dd className="font-mono font-semibold text-slate-900 tabular-nums dark:text-white">
                    {formatPaiseToINR(preview.tax.taxPaise)}
                  </dd>
                </div>
                <div className="flex justify-between gap-2 border-t border-slate-200 pt-2.5 text-base dark:border-slate-800">
                  <dt className="font-bold text-slate-900 dark:text-white">
                    Estimated total payable
                  </dt>
                  <dd className="font-mono font-bold text-[#065F46] tabular-nums dark:text-emerald-400">
                    {formatPaiseToINR(preview.totalPayablePaise)}
                  </dd>
                </div>
              </dl>
              <div className="mt-3 space-y-1.5 rounded-lg border border-slate-200 bg-white p-2.5 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                <p>
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    Tax assumption:
                  </span>{' '}
                  {preview.tax.assumptions.description} (effective{' '}
                  {preview.tax.assumptions.effectiveFrom})
                </p>
                <p>{preview.tax.whatsappTaxabilityNote}</p>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
