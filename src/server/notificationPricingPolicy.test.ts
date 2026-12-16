import assert from 'node:assert/strict';
import test from 'node:test';
import { isCategoryEligibleForOwnerPricing, notificationPricingRuleSchema } from './notificationPricingPolicy.ts';

const base={organizationId:null,provider:'META_WHATSAPP',channel:'WHATSAPP',messageCategory:'RENT_DUE_REMINDER',fundingSource:'OWNER',unitCostPaise:'14',customerChargePaise:'20',includedAllowancePerMonth:0,freeQuotaPerBedPerMonth:0,overagePricingConfirmed:true,effectiveFrom:'2026-12-01T00:00:00.000Z',reason:'approved rate'};

test('notification prices require explicit paise values and preserve WhatsApp owner pricing',()=>{
  assert.equal(notificationPricingRuleSchema.safeParse(base).success,true);
  assert.equal(notificationPricingRuleSchema.safeParse({...base,unitCostPaise:''}).success,false);
  assert.equal(notificationPricingRuleSchema.safeParse({...base,customerChargePaise:'-1'}).success,false);
});

test('in-app notifications are always free and provider must match channel',()=>{
  assert.equal(notificationPricingRuleSchema.safeParse({...base,provider:'IN_APP',channel:'IN_APP',fundingSource:'FREE',unitCostPaise:'0',customerChargePaise:'0'}).success,true);
  assert.equal(notificationPricingRuleSchema.safeParse({...base,provider:'META_WHATSAPP',channel:'IN_APP',fundingSource:'OWNER',customerChargePaise:'1'}).success,false);
  assert.equal(notificationPricingRuleSchema.safeParse({...base,channel:'IN_APP',provider:'IN_APP',fundingSource:'OWNER',customerChargePaise:'0'}).success,false);
});

test('platform-funded and free rules cannot bill an owner; reason is required',()=>{
  assert.equal(notificationPricingRuleSchema.safeParse({...base,fundingSource:'PLATFORM'}).success,false);
  assert.equal(notificationPricingRuleSchema.safeParse({...base,fundingSource:'FREE',customerChargePaise:'0'}).success,true);
  assert.equal(notificationPricingRuleSchema.safeParse({...base,reason:'  '}).success,false);
});

test('prohibited Email categories cannot be published in notification pricing', () => {
  assert.equal(isCategoryEligibleForOwnerPricing('EMAIL', 'RENT_REMINDER'), false);
  for (const prohibitedEmailCategory of [
    'RENT_REMINDER',
    'RENT_DUE_REMINDER',
    'RENT_OVERDUE_REMINDER',
    'PAYMENT_RECEIPT',
    'TENANT_ADMISSION',
    'COMPLAINT_UPDATE',
    'NOTICE_BROADCAST',
    'SEASONAL',
  ]) {
    assert.equal(
      notificationPricingRuleSchema.safeParse({
        ...base,
        provider: 'RESEND',
        channel: 'EMAIL',
        messageCategory: prohibitedEmailCategory,
        fundingSource: 'OWNER',
        customerChargePaise: '10',
      }).success,
      false
    );
    assert.equal(
      notificationPricingRuleSchema.safeParse({
        ...base,
        provider: 'RESEND',
        channel: 'EMAIL',
        messageCategory: prohibitedEmailCategory,
        fundingSource: 'FREE',
        unitCostPaise: '0',
        customerChargePaise: '0',
      }).success,
      false
    );
  }
  assert.equal(
    notificationPricingRuleSchema.safeParse({
      ...base,
      provider: 'RESEND',
      channel: 'EMAIL',
      messageCategory: 'AUTH_OTP',
      fundingSource: 'PLATFORM',
      unitCostPaise: '0',
      customerChargePaise: '0',
    }).success,
    true
  );
});

test('only rent due and overdue reminders may be billed to hostel owner wallets', () => {
  assert.equal(isCategoryEligibleForOwnerPricing('WHATSAPP', 'RENT_DUE_REMINDER'), true);
  assert.equal(isCategoryEligibleForOwnerPricing('WHATSAPP', 'RENT_OVERDUE_REMINDER'), true);
  assert.equal(isCategoryEligibleForOwnerPricing('WHATSAPP', 'RENT_REMINDER'), true);
  assert.equal(isCategoryEligibleForOwnerPricing('IN_APP', 'RENT_DUE_REMINDER'), false);

  for (const freeCategory of [
    'AUTH_OTP',
    'PASSWORD_RESET',
    'PAYMENT_CONFIRMATION',
    'PAYMENT_RECEIPT',
    'PAYMENT_STATUS',
    'COMPLAINT_STATUS',
    'TENANT_ADMISSION',
    'NOTICE_BROADCAST',
    'INFORMATIONAL',
    'SEASONAL',
    'FESTIVAL',
  ]) {
    assert.equal(isCategoryEligibleForOwnerPricing('WHATSAPP', freeCategory), false);
    const ownerAttempt = notificationPricingRuleSchema.safeParse({
      ...base,
      provider: 'META_WHATSAPP',
      channel: 'WHATSAPP',
      messageCategory: freeCategory,
      fundingSource: 'OWNER',
      customerChargePaise: '90',
    });
    assert.equal(ownerAttempt.success, false);

    const platformFunded = notificationPricingRuleSchema.safeParse({
      ...base,
      provider: 'META_WHATSAPP',
      channel: 'WHATSAPP',
      messageCategory: freeCategory,
      fundingSource: 'PLATFORM',
      unitCostPaise: '80',
      customerChargePaise: '0',
    });
    assert.equal(platformFunded.success, true);
  }
});
