import { z } from 'zod';
import { calculatePricing, validatePricingConfiguration } from './calculation.ts';
import { formatINRFromPaise } from './currency.ts';
import {
  toPricingConfiguration,
  type PricingVersionConfigurationRow,
} from './persistedConfiguration.ts';
import { getPricingVersionDetails } from './pricingVersionHistory.ts';
import type {
  PricingConfiguration,
  PricingLineItem,
  PricingLineType,
  PricingOffer,
  TaxConfiguration,
} from './types.ts';
import { assertValidIsoDate } from './validation.ts';

export const PG_INT4_MAX = 2_147_483_647;

export const PREVIEW_DISCLAIMER =
  'Estimate only. Previewing does not publish pricing, assign versions, create invoices, or charge customers.';

export const EMAIL_OVERAGE_NOTE =
  'Email overage pricing is not finalized; overage is tracked/warned without charging an unapproved rate.';

export const WHATSAPP_TAXABILITY_NOTE =
  'WhatsApp usage taxability requires accounting confirmation; preview includes usage in taxable amount per pricing engine configuration.';

const safeNonNegIntSchema = z
  .number()
  .int()
  .min(0)
  .refine((value) => Number.isSafeInteger(value), 'Value must be a non-negative safe integer.');

const safePosIntSchema = z
  .number()
  .int()
  .min(1)
  .refine((value) => Number.isSafeInteger(value), 'Value must be a positive safe integer.');

const int4NonNegIntSchema = z
  .number()
  .int()
  .min(0)
  .max(PG_INT4_MAX, `Value must not exceed ${PG_INT4_MAX}.`);

const int4PositiveIntSchema = z
  .number()
  .int()
  .min(1)
  .max(PG_INT4_MAX, `Value must not exceed ${PG_INT4_MAX}.`);

const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be a valid YYYY-MM-DD date.')
  .refine((value) => {
    try {
      assertValidIsoDate(value, 'date');
      return true;
    } catch {
      return false;
    }
  }, 'Date must be a valid YYYY-MM-DD date.');

export const pricingPreviewDraftSchema = z
  .object({
    versionId: z.string().trim().min(1, 'draft.versionId must be a non-empty string.').max(100).optional(),
    offer: z.enum(['LAUNCH', 'STANDARD']),
    effectiveFrom: isoDateSchema,
    firstPropertyMonthlyPaise: safeNonNegIntSchema,
    additionalPropertyMonthlyPaise: safeNonNegIntSchema,
    perBedMonthlyPaise: safeNonNegIntSchema,
    minimumMonthlyPaise: safeNonNegIntSchema,
    annualDiscountBasisPoints: z.number().int().min(0).max(10_000),
    trialDurationDays: int4PositiveIntSchema,
    priceLockMonths: int4NonNegIntSchema.nullable(),
    whatsappUtilityPerMessagePaise: safeNonNegIntSchema,
    whatsappMarketingPerMessagePaise: safeNonNegIntSchema,
    emailFreePerBedPerMonth: int4NonNegIntSchema,
    inAppPerMessagePaise: z.literal(0).optional(),
  })
  .strict();

export const pricingPreviewTaxSchema = z
  .object({
    enabled: z.boolean(),
    rateBasisPoints: z.number().int().min(0).max(10_000),
    description: z.string().trim().min(1, 'tax.description must be a non-empty string.'),
    effectiveFrom: isoDateSchema.optional(),
  })
  .strict();

export const pricingPreviewWhatsAppUsageSchema = z
  .object({
    utilityDeliveredMessages: safeNonNegIntSchema,
    marketingDeliveredMessages: safeNonNegIntSchema,
  })
  .strict();

export const pricingPreviewRequestSchema = z
  .object({
    versionId: z.string().trim().min(1, 'versionId must be a non-empty string.').optional(),
    draft: pricingPreviewDraftSchema.optional(),
    propertyCount: safePosIntSchema,
    billableBedCount: safeNonNegIntSchema,
    billingInterval: z.enum(['MONTHLY', 'ANNUAL']),
    effectiveDate: isoDateSchema.optional(),
    tax: pricingPreviewTaxSchema,
    whatsappUsage: pricingPreviewWhatsAppUsageSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasVersionId = data.versionId !== undefined;
    const hasDraft = data.draft !== undefined;
    if (hasVersionId && hasDraft) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide either versionId or draft, not both.',
        path: ['versionId'],
      });
    } else if (!hasVersionId && !hasDraft) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide either versionId or draft.',
        path: ['versionId'],
      });
    }
  });

export type PricingPreviewRequest = z.infer<typeof pricingPreviewRequestSchema>;
export type PricingPreviewVersionLoader = (
  versionId: string
) => Promise<PricingVersionConfigurationRow | null>;

export interface PricingPreviewResponse {
  isEstimate: true;
  currency: 'INR';
  disclaimer: string;
  versionId: string;
  offer: PricingOffer;
  effectiveDate: string;
  billingInterval: 'MONTHLY' | 'ANNUAL';
  billingMonths: number;
  propertyCount: number;
  billableBedCount: number;
  trialDurationDays: number;
  priceLockMonths: number | null;
  subscription: {
    firstPropertyPaise: number;
    additionalPropertiesPaise: number;
    billableBedsPaise: number;
    minimumAdjustmentPaise: number;
    monthlySubtotalPaise: number;
    annualSubtotalPaise: number | null;
    annualDiscountPaise: number;
    discountedAnnualSubscriptionPaise: number | null;
    subscriptionAfterDiscountPaise: number;
  };
  usage: {
    whatsappUtilityPerMessagePaise: number;
    whatsappMarketingPerMessagePaise: number;
    whatsappUtilityDeliveredMessages: number;
    whatsappMarketingDeliveredMessages: number;
    whatsappUsagePaise: number;
    whatsappAnnualDiscountApplied: false;
    freeEmailAllowance: {
      emailsPerBedPerMonth: number;
      totalEmails: number;
    };
    emailOverageRatePaise: null;
    emailOverageChargeable: false;
    emailOverageNote: string;
    inAppPerMessagePaise: 0;
    inAppNotificationCostPaise: 0;
  };
  tax: {
    assumptions: TaxConfiguration;
    taxableAmountPaise: number;
    taxPaise: number;
    whatsappTaxabilityNote: string;
  };
  totalPayablePaise: number;
  lineItems: PricingLineItem[];
  formatted: {
    firstProperty: string;
    additionalProperties: string;
    billableBeds: string;
    minimumAdjustment: string;
    monthlySubtotal: string;
    annualSubtotal: string | null;
    annualDiscount: string;
    discountedAnnualSubscription: string | null;
    subscriptionAfterDiscount: string;
    whatsappUtilityPerMessage: string;
    whatsappMarketingPerMessage: string;
    whatsappUsage: string;
    inAppPerMessage: string;
    inAppNotificationCost: string;
    taxableAmount: string;
    tax: string;
    totalPayable: string;
  };
}

export class PricingPreviewError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'PricingPreviewError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function findLineItemAmount(lineItems: readonly PricingLineItem[], type: PricingLineType): number {
  let total = 0n;
  for (const item of lineItems) {
    if (item.type === type) {
      total += BigInt(item.amountPaise);
    }
  }
  return Number(total);
}

function classifyCalculationError(error: Error): string {
  const message = error.message.toLowerCase();
  if (message.includes('safe integer range')) {
    return 'PRICING_PREVIEW_OVERFLOW';
  }
  if (message.includes('not effective on effectivedate')) {
    return 'EFFECTIVE_DATE_OUT_OF_RANGE';
  }
  return 'INVALID_PRICING_CONFIGURATION';
}

export async function previewPricing(
  input: PricingPreviewRequest,
  findVersion: PricingPreviewVersionLoader = getPricingVersionDetails
): Promise<PricingPreviewResponse> {
  let savedRow: PricingVersionConfigurationRow | null = null;
  if (input.versionId !== undefined) {
    savedRow = await findVersion(input.versionId);
    if (!savedRow) {
      throw new PricingPreviewError(404, 'PRICING_VERSION_NOT_FOUND', 'Pricing version not found.');
    }
  }

  try {
    let configuration: PricingConfiguration;
    if (savedRow) {
      configuration = toPricingConfiguration(savedRow);
    } else {
      const draft = input.draft!;
      configuration = {
        versionId: draft.versionId ?? 'preview-draft',
        offer: draft.offer,
        effectiveFrom: draft.effectiveFrom,
        trialDurationDays: draft.trialDurationDays,
        firstPropertyMonthlyPaise: draft.firstPropertyMonthlyPaise,
        additionalPropertyMonthlyPaise: draft.additionalPropertyMonthlyPaise,
        perBedMonthlyPaise: draft.perBedMonthlyPaise,
        minimumMonthlyPaise: draft.minimumMonthlyPaise,
        annualDiscountBasisPoints: draft.annualDiscountBasisPoints,
        priceLockMonths: draft.priceLockMonths,
        inAppPerMessagePaise: 0,
        whatsappUtilityPerMessagePaise: draft.whatsappUtilityPerMessagePaise,
        whatsappMarketingPerMessagePaise: draft.whatsappMarketingPerMessagePaise,
        freeEmailsPerBedPerMonth: draft.emailFreePerBedPerMonth,
      };
      validatePricingConfiguration(configuration);
    }

    const effectiveDate = input.effectiveDate ?? configuration.effectiveFrom;
    const tax: TaxConfiguration = {
      enabled: input.tax.enabled,
      rateBasisPoints: input.tax.rateBasisPoints,
      description: input.tax.description.trim(),
      effectiveFrom: input.tax.effectiveFrom ?? effectiveDate,
    };
    const whatsappUsage = input.whatsappUsage ?? {
      utilityDeliveredMessages: 0,
      marketingDeliveredMessages: 0,
    };

    const calculation = calculatePricing({
      configuration,
      propertyCount: input.propertyCount,
      billableBedCount: input.billableBedCount,
      billingInterval: input.billingInterval,
      effectiveDate,
      tax,
      whatsappUsage,
    });

    const monthlyBaseline =
      input.billingInterval === 'MONTHLY'
        ? calculation
        : calculatePricing({
            configuration,
            propertyCount: input.propertyCount,
            billableBedCount: input.billableBedCount,
            billingInterval: 'MONTHLY',
            effectiveDate,
            tax,
            whatsappUsage: { utilityDeliveredMessages: 0, marketingDeliveredMessages: 0 },
          });

    const firstPropertyPaise = findLineItemAmount(calculation.lineItems, 'FIRST_PROPERTY');
    const additionalPropertiesPaise = findLineItemAmount(
      calculation.lineItems,
      'ADDITIONAL_PROPERTY'
    );
    const billableBedsPaise = findLineItemAmount(calculation.lineItems, 'BILLABLE_BEDS');
    const minimumAdjustmentPaise = findLineItemAmount(
      calculation.lineItems,
      'MINIMUM_BILL_ADJUSTMENT'
    );

    const monthlySubtotalPaise = monthlyBaseline.baseSubscriptionPaise;
    const annualSubtotalPaise =
      input.billingInterval === 'ANNUAL' ? calculation.baseSubscriptionPaise : null;
    const discountedAnnualSubscriptionPaise =
      input.billingInterval === 'ANNUAL' ? calculation.subscriptionAfterDiscountPaise : null;

    return {
      isEstimate: true,
      currency: 'INR',
      disclaimer: PREVIEW_DISCLAIMER,
      versionId: calculation.pricingVersionId,
      offer: calculation.offer,
      effectiveDate: calculation.effectiveDate,
      billingInterval: calculation.billingInterval,
      billingMonths: calculation.billingMonths,
      propertyCount: calculation.propertyCount,
      billableBedCount: calculation.billableBedCount,
      trialDurationDays: calculation.trialDurationDays,
      priceLockMonths: calculation.priceLockMonths,
      subscription: {
        firstPropertyPaise,
        additionalPropertiesPaise,
        billableBedsPaise,
        minimumAdjustmentPaise,
        monthlySubtotalPaise,
        annualSubtotalPaise,
        annualDiscountPaise: calculation.annualDiscountPaise,
        discountedAnnualSubscriptionPaise,
        subscriptionAfterDiscountPaise: calculation.subscriptionAfterDiscountPaise,
      },
      usage: {
        whatsappUtilityPerMessagePaise: calculation.rates.whatsappUtilityPerMessagePaise,
        whatsappMarketingPerMessagePaise: calculation.rates.whatsappMarketingPerMessagePaise,
        whatsappUtilityDeliveredMessages: whatsappUsage.utilityDeliveredMessages,
        whatsappMarketingDeliveredMessages: whatsappUsage.marketingDeliveredMessages,
        whatsappUsagePaise: calculation.whatsappUsagePaise,
        whatsappAnnualDiscountApplied: false,
        freeEmailAllowance: {
          emailsPerBedPerMonth: calculation.freeEmailAllowance.emailsPerBedPerMonth,
          totalEmails: calculation.freeEmailAllowance.totalEmails,
        },
        emailOverageRatePaise: null,
        emailOverageChargeable: false,
        emailOverageNote: EMAIL_OVERAGE_NOTE,
        inAppPerMessagePaise: 0,
        inAppNotificationCostPaise: 0,
      },
      tax: {
        assumptions: calculation.taxSnapshot,
        taxableAmountPaise: calculation.taxableAmountPaise,
        taxPaise: calculation.taxPaise,
        whatsappTaxabilityNote: WHATSAPP_TAXABILITY_NOTE,
      },
      totalPayablePaise: calculation.totalPaise,
      lineItems: calculation.lineItems,
      formatted: {
        firstProperty: formatINRFromPaise(firstPropertyPaise),
        additionalProperties: formatINRFromPaise(additionalPropertiesPaise),
        billableBeds: formatINRFromPaise(billableBedsPaise),
        minimumAdjustment: formatINRFromPaise(minimumAdjustmentPaise),
        monthlySubtotal: formatINRFromPaise(monthlySubtotalPaise),
        annualSubtotal:
          annualSubtotalPaise === null ? null : formatINRFromPaise(annualSubtotalPaise),
        annualDiscount: formatINRFromPaise(calculation.annualDiscountPaise),
        discountedAnnualSubscription:
          discountedAnnualSubscriptionPaise === null
            ? null
            : formatINRFromPaise(discountedAnnualSubscriptionPaise),
        subscriptionAfterDiscount: formatINRFromPaise(calculation.subscriptionAfterDiscountPaise),
        whatsappUtilityPerMessage: formatINRFromPaise(
          calculation.rates.whatsappUtilityPerMessagePaise
        ),
        whatsappMarketingPerMessage: formatINRFromPaise(
          calculation.rates.whatsappMarketingPerMessagePaise
        ),
        whatsappUsage: formatINRFromPaise(calculation.whatsappUsagePaise),
        inAppPerMessage: formatINRFromPaise(0),
        inAppNotificationCost: formatINRFromPaise(0),
        taxableAmount: formatINRFromPaise(calculation.taxableAmountPaise),
        tax: formatINRFromPaise(calculation.taxPaise),
        totalPayable: formatINRFromPaise(calculation.totalPaise),
      },
    };
  } catch (error) {
    if (error instanceof PricingPreviewError) {
      throw error;
    }
    if (error instanceof RangeError || error instanceof TypeError || error instanceof Error) {
      throw new PricingPreviewError(400, classifyCalculationError(error), error.message);
    }
    throw error;
  }
}
