export type PricingOffer = 'LAUNCH' | 'STANDARD';
export type PricingVersionStatus = 'DRAFT' | 'PUBLISHED' | 'RETIRED';
export type BillingInterval = 'MONTHLY' | 'ANNUAL';
export type PricingPublicationAction = 'PUBLISH' | 'RETIRE';

export type PricingLineType =
  | 'FIRST_PROPERTY'
  | 'ADDITIONAL_PROPERTY'
  | 'BILLABLE_BEDS'
  | 'MINIMUM_BILL_ADJUSTMENT'
  | 'ANNUAL_DISCOUNT'
  | 'WHATSAPP_UTILITY'
  | 'WHATSAPP_MARKETING'
  | 'TAX';

export type PricingApiErrorCode =
  | 'AUTHENTICATION_REQUIRED'
  | 'SESSION_REQUIRED'
  | 'PLATFORM_ADMIN_INACTIVE'
  | 'FORBIDDEN'
  | 'ADMIN_EMAIL_REQUIRED'
  | 'INVALID_VERSION_ID'
  | 'INVALID_PRICING_DRAFT'
  | 'INVALID_PRICING_CONFIGURATION'
  | 'INVALID_PRICING_PREVIEW_REQUEST'
  | 'INVALID_STEP_UP_PAYLOAD'
  | 'PRICING_VERSION_NOT_FOUND'
  | 'PRICING_VERSION_CONFLICT'
  | 'PRICING_VERSION_NOT_EDITABLE'
  | 'PRICING_VERSION_NOT_PUBLISHABLE'
  | 'PRICING_VERSION_NOT_RETIREABLE'
  | 'STALE_PRICING_VERSION'
  | 'UNSAFE_PRICING_RETIREMENT'
  | 'PRICING_PREVIEW_OVERFLOW'
  | 'EFFECTIVE_DATE_OUT_OF_RANGE'
  | 'OTP_RATE_LIMITED'
  | 'OTP_RESEND_COOLDOWN'
  | 'STEP_UP_EMAIL_UNAVAILABLE'
  | 'INVALID_STEP_UP_CHALLENGE'
  | 'STEP_UP_CHALLENGE_ALREADY_USED'
  | 'STEP_UP_CHALLENGE_INVALIDATED'
  | 'STEP_UP_CHALLENGE_EXPIRED'
  | 'STEP_UP_CHALLENGE_LOCKED'
  | 'STEP_UP_BINDING_MISMATCH'
  | 'STEP_UP_CHALLENGE_UNUSABLE'
  | 'INVALID_STEP_UP_OTP'
  | 'INTERNAL_SERVER_ERROR'
  | 'NETWORK_ERROR'
  | 'INVALID_SERVER_RESPONSE';

export interface PricingApiErrorPayload {
  error?: string;
  code?: PricingApiErrorCode | string;
  currentRevision?: number;
  status?: PricingVersionStatus | string;
  retryAfterSeconds?: number;
}

export interface PricingActorSummary {
  id: number;
  name: string;
}

export interface PricingVersionHistoryItem {
  versionId: string;
  offer: PricingOffer;
  effectiveFrom: string;
  status: PricingVersionStatus;
  createdBy: PricingActorSummary;
  createdAt: string;
  publishedBy: PricingActorSummary | null;
  publishedAt: string | null;
}

export interface PricingVersionHistoryQuery {
  offer?: PricingOffer;
  status?: PricingVersionStatus;
  page?: number;
  pageSize?: number;
}

export interface PricingVersionHistoryResponse {
  versions: PricingVersionHistoryItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PricingVersionDetails {
  versionId: string;
  offer: PricingOffer;
  effectiveFrom: string;
  status: PricingVersionStatus;
  revision: number;
  firstPropertyMonthlyPaise: number;
  additionalPropertyMonthlyPaise: number;
  perBedMonthlyPaise: number;
  minimumMonthlyPaise: number;
  annualDiscountBasisPoints: number;
  trialDurationDays: number;
  priceLockMonths: number | null;
  whatsappUtilityPerMessagePaise: number;
  whatsappMarketingPerMessagePaise: number;
  emailFreePerBedPerMonth: number;
  inAppPerMessagePaise: number;
  createdBy: PricingActorSummary;
  createdAt: string;
  publishedBy: PricingActorSummary | null;
  publishedAt: string | null;
}

export interface CreatePricingDraftPayload {
  versionId: string;
  offer: PricingOffer;
  effectiveFrom: string;
  firstPropertyMonthlyPaise: number;
  additionalPropertyMonthlyPaise: number;
  perBedMonthlyPaise: number;
  minimumMonthlyPaise: number;
  annualDiscountBasisPoints: number;
  trialDurationDays: number;
  priceLockMonths: number | null;
  whatsappUtilityPerMessagePaise: number;
  whatsappMarketingPerMessagePaise: number;
  emailFreePerBedPerMonth: number;
  inAppPerMessagePaise?: 0;
}

export interface UpdatePricingDraftPayload {
  revision: number;
  effectiveFrom?: string;
  firstPropertyMonthlyPaise?: number;
  additionalPropertyMonthlyPaise?: number;
  perBedMonthlyPaise?: number;
  minimumMonthlyPaise?: number;
  annualDiscountBasisPoints?: number;
  trialDurationDays?: number;
  priceLockMonths?: number | null;
  whatsappUtilityPerMessagePaise?: number;
  whatsappMarketingPerMessagePaise?: number;
  emailFreePerBedPerMonth?: number;
  inAppPerMessagePaise?: 0;
}

export interface PricingPreviewDraftPayload {
  versionId?: string;
  offer: PricingOffer;
  effectiveFrom: string;
  firstPropertyMonthlyPaise: number;
  additionalPropertyMonthlyPaise: number;
  perBedMonthlyPaise: number;
  minimumMonthlyPaise: number;
  annualDiscountBasisPoints: number;
  trialDurationDays: number;
  priceLockMonths: number | null;
  whatsappUtilityPerMessagePaise: number;
  whatsappMarketingPerMessagePaise: number;
  emailFreePerBedPerMonth: number;
  inAppPerMessagePaise?: 0;
}

export interface PricingPreviewTaxInput {
  enabled: boolean;
  rateBasisPoints: number;
  description: string;
  effectiveFrom?: string;
}

export interface PricingPreviewWhatsAppUsageInput {
  utilityDeliveredMessages: number;
  marketingDeliveredMessages: number;
}

export interface PricingPreviewRequest {
  versionId?: string;
  draft?: PricingPreviewDraftPayload;
  propertyCount: number;
  billableBedCount: number;
  billingInterval: BillingInterval;
  effectiveDate?: string;
  tax: PricingPreviewTaxInput;
  whatsappUsage?: PricingPreviewWhatsAppUsageInput;
}

export interface PricingLineItem {
  type: PricingLineType;
  description: string;
  quantity: number;
  unitAmountPaise: number;
  amountPaise: number;
}

export interface PricingPreviewResponse {
  isEstimate: true;
  currency: 'INR';
  disclaimer: string;
  versionId: string;
  offer: PricingOffer;
  effectiveDate: string;
  billingInterval: BillingInterval;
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
    assumptions: {
      enabled: boolean;
      rateBasisPoints: number;
      description: string;
      effectiveFrom: string;
    };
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

export interface RequestPricingPublicationChallengePayload {
  action: PricingPublicationAction;
  revision: number;
  effectiveFrom: string;
}

export interface PricingPublicationChallengeResponse {
  challengeId: string;
  action: PricingPublicationAction;
  versionId: string;
  revision: number;
  effectiveFrom: string;
  expiresAt: string;
  deliveryChannel: 'EMAIL';
  maskedRecipient: string;
}

export interface ExecutePricingPublicationPayload {
  challengeId: string;
  otp: string;
  revision: number;
  effectiveFrom: string;
}
