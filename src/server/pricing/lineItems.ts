import type { PricingConfiguration, PricingLineItem } from './types.ts';

export interface SubscriptionLineInput {
  configuration: PricingConfiguration;
  propertyCount: number;
  billableBedCount: number;
  billingMonths: number;
  firstPropertyPaise: number;
  additionalPropertiesPaise: number;
  billableBedsPaise: number;
  minimumAdjustmentPaise: number;
  annualDiscountPaise: number;
  utilityMessages: number;
  marketingMessages: number;
  utilityUsagePaise: number;
  marketingUsagePaise: number;
  taxPaise: number;
  taxDescription: string;
}

export function generatePricingLineItems(input: SubscriptionLineInput): PricingLineItem[] {
  const lines: PricingLineItem[] = [];
  const { configuration } = input;

  lines.push({
    type: 'FIRST_PROPERTY',
    description: `First property (${input.billingMonths} month${input.billingMonths === 1 ? '' : 's'})`,
    quantity: 1,
    unitAmountPaise: input.firstPropertyPaise,
    amountPaise: input.firstPropertyPaise,
  });

  if (input.propertyCount > 1) {
    lines.push({
      type: 'ADDITIONAL_PROPERTY',
      description: `Additional properties (${input.billingMonths} month${input.billingMonths === 1 ? '' : 's'})`,
      quantity: input.propertyCount - 1,
      unitAmountPaise: input.additionalPropertiesPaise / (input.propertyCount - 1),
      amountPaise: input.additionalPropertiesPaise,
    });
  }

  if (input.billableBedCount > 0) {
    lines.push({
      type: 'BILLABLE_BEDS',
      description: `Billable beds (${input.billingMonths} month${input.billingMonths === 1 ? '' : 's'})`,
      quantity: input.billableBedCount,
      unitAmountPaise: input.billableBedsPaise / input.billableBedCount,
      amountPaise: input.billableBedsPaise,
    });
  }

  if (input.minimumAdjustmentPaise > 0) {
    lines.push({
      type: 'MINIMUM_BILL_ADJUSTMENT',
      description: `Minimum bill adjustment (${input.billingMonths} month${input.billingMonths === 1 ? '' : 's'})`,
      quantity: 1,
      unitAmountPaise: input.minimumAdjustmentPaise,
      amountPaise: input.minimumAdjustmentPaise,
    });
  }

  if (input.annualDiscountPaise > 0) {
    lines.push({
      type: 'ANNUAL_DISCOUNT',
      description: `Annual subscription discount (${configuration.annualDiscountBasisPoints} bps)`,
      quantity: 1,
      unitAmountPaise: -input.annualDiscountPaise,
      amountPaise: -input.annualDiscountPaise,
    });
  }

  if (input.utilityMessages > 0) {
    lines.push({
      type: 'WHATSAPP_UTILITY',
      description: 'WhatsApp utility messages delivered',
      quantity: input.utilityMessages,
      unitAmountPaise: configuration.whatsappUtilityPerMessagePaise,
      amountPaise: input.utilityUsagePaise,
    });
  }

  if (input.marketingMessages > 0) {
    lines.push({
      type: 'WHATSAPP_MARKETING',
      description: 'WhatsApp marketing messages delivered',
      quantity: input.marketingMessages,
      unitAmountPaise: configuration.whatsappMarketingPerMessagePaise,
      amountPaise: input.marketingUsagePaise,
    });
  }

  if (input.taxPaise > 0) {
    lines.push({
      type: 'TAX',
      description: input.taxDescription,
      quantity: 1,
      unitAmountPaise: input.taxPaise,
      amountPaise: input.taxPaise,
    });
  }

  return lines;
}
