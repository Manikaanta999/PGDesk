export type PricingOffer = 'LAUNCH' | 'STANDARD';
export type BillingInterval = 'MONTHLY' | 'ANNUAL';
export type WhatsAppMessageCategory = 'UTILITY' | 'MARKETING';

export interface PricingConfiguration {
  versionId: string;
  offer: PricingOffer;
  effectiveFrom: string;
  trialDurationDays: number;
  firstPropertyMonthlyPaise: number;
  additionalPropertyMonthlyPaise: number;
  perBedMonthlyPaise: number;
  minimumMonthlyPaise: number;
  annualDiscountBasisPoints: number;
  /**
   * Offer metadata only. Subscription lifecycle code must enforce this using
   * the customer's originally assigned pricing version and actual lock period.
   */
  priceLockMonths: number | null;
  inAppPerMessagePaise: 0;
  whatsappUtilityPerMessagePaise: number;
  whatsappMarketingPerMessagePaise: number;
  freeEmailsPerBedPerMonth: number;
}

export interface TaxConfiguration {
  enabled: boolean;
  rateBasisPoints: number;
  description: string;
  effectiveFrom: string;
}

export interface WhatsAppUsage {
  /**
   * Counts must include only provider-confirmed DELIVERED events. FAILED,
   * UNKNOWN, SENT, and READ-only events are not billable deliveries.
   */
  utilityDeliveredMessages: number;
  /** Same provider-confirmed DELIVERED-only contract as utility messages. */
  marketingDeliveredMessages: number;
}

export interface PricingCalculationInput {
  configuration: PricingConfiguration;
  propertyCount: number;
  billableBedCount: number;
  billingInterval: BillingInterval;
  effectiveDate: string;
  tax: TaxConfiguration;
  whatsappUsage?: WhatsAppUsage;
}

export type PricingLineType =
  | 'FIRST_PROPERTY'
  | 'ADDITIONAL_PROPERTY'
  | 'BILLABLE_BEDS'
  | 'MINIMUM_BILL_ADJUSTMENT'
  | 'ANNUAL_DISCOUNT'
  | 'WHATSAPP_UTILITY'
  | 'WHATSAPP_MARKETING'
  | 'TAX';

export interface PricingLineItem {
  type: PricingLineType;
  description: string;
  quantity: number;
  unitAmountPaise: number;
  amountPaise: number;
}

export interface PricingCalculation {
  pricingVersionId: string;
  offer: PricingOffer;
  effectiveDate: string;
  trialDurationDays: number;
  billingInterval: BillingInterval;
  propertyCount: number;
  billableBedCount: number;
  billingMonths: number;
  priceLockMonths: number | null;
  freeEmailAllowance: {
    emailsPerBedPerMonth: number;
    totalEmails: number;
  };
  rates: {
    firstPropertyMonthlyPaise: number;
    additionalPropertyMonthlyPaise: number;
    perBedMonthlyPaise: number;
    minimumMonthlyPaise: number;
    annualDiscountBasisPoints: number;
    inAppPerMessagePaise: 0;
    whatsappUtilityPerMessagePaise: number;
    whatsappMarketingPerMessagePaise: number;
  };
  taxSnapshot: TaxConfiguration;
  baseSubscriptionPaise: number;
  annualDiscountPaise: number;
  subscriptionAfterDiscountPaise: number;
  whatsappUsagePaise: number;
  taxableAmountPaise: number;
  taxPaise: number;
  totalPaise: number;
  lineItems: PricingLineItem[];
}

export type DeepReadonly<T> = T extends readonly (infer Item)[]
  ? readonly DeepReadonly<Item>[]
  : T extends object
    ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
    : T;

export interface PricingSnapshot {
  readonly schemaVersion: 1;
  readonly pricingVersionId: string;
  readonly offer: PricingOffer;
  readonly effectiveDate: string;
  readonly trialDurationDays: number;
  readonly priceLockMonths: number | null;
  readonly configuration: DeepReadonly<PricingConfiguration>;
  readonly input: DeepReadonly<Omit<PricingCalculationInput, 'configuration'> & {
    whatsappUsage: WhatsAppUsage;
  }>;
  readonly calculation: DeepReadonly<PricingCalculation>;
}
