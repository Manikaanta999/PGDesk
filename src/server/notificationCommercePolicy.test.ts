import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFreeMessagesStatus,
  getMonthlyQuotaWindow,
  WHATSAPP_QUOTA_TIMEZONE,
} from './whatsappBillingConfig.ts';
import {
  classifyNotificationCategory,
  decideNotificationDispatch,
  estimateNotificationCampaign,
  getCandidatePricingCategories,
  isChargeableHostelCategory,
  paidNotificationSubscriptionAllowed,
  resolveNotificationPricing,
  subscriptionAllowsPaidNotificationCharge,
  type NotificationPricingCandidate,
} from './notificationCommercePolicy.ts';

const at=new Date('2026-12-01T00:00:00Z');
function rule(overrides:Partial<NotificationPricingCandidate>={}):NotificationPricingCandidate{return{id:1,organizationId:null,provider:'RESEND',channel:'EMAIL',messageCategory:'RENT_REMINDER',fundingSource:'OWNER',unitCostPaise:8n,customerChargePaise:15n,includedAllowancePerMonth:0,freeQuotaPerBedPerMonth:0,overagePricingConfirmed:true,effectiveFrom:new Date('2026-11-01T00:00:00Z'),isActive:true,...overrides};}

test('pricing resolution chooses current organization override then current global fallback',()=>{
 const global=rule();const oldOverride=rule({id:2,organizationId:5,effectiveFrom:new Date('2026-10-01T00:00:00Z')});const newerOverride=rule({id:3,organizationId:5,effectiveFrom:new Date('2026-11-15T00:00:00Z')});
 const args={organizationId:5,provider:'RESEND',channel:'EMAIL',messageCategory:'RENT_REMINDER',at};
 assert.equal(resolveNotificationPricing({...args,rules:[global,oldOverride,newerOverride]}).kind,'RULE');
 assert.equal((resolveNotificationPricing({...args,rules:[global,oldOverride,newerOverride]}) as {rule:NotificationPricingCandidate}).rule.id,3);
 assert.equal((resolveNotificationPricing({...args,rules:[global]}) as {rule:NotificationPricingCandidate}).rule.id,1);
});

test('pricing resolution rejects ambiguous same-effective rules and ignores future/inactive versions',()=>{
 const args={organizationId:5,provider:'RESEND',channel:'EMAIL',messageCategory:'RENT_REMINDER',at};
 assert.equal(resolveNotificationPricing({...args,rules:[rule({id:2}),rule({id:3})]}).kind,'AMBIGUOUS');
 assert.equal(resolveNotificationPricing({...args,rules:[rule({effectiveFrom:new Date('2027-01-01')}),rule({isActive:false})]}).kind,'MISSING');
});

test('dispatch policy applies allowances, blocks unconfirmed overage and insufficient wallets',()=>{
 const resolution={kind:'RULE' as const,rule:rule({includedAllowancePerMonth:2,freeQuotaPerBedPerMonth:1})};
 assert.deepEqual(decideNotificationDispatch({resolution,channel:'EMAIL',usedThisMonth:3,bedCount:2,availablePaise:0n}),{allowed:true,fundingSource:'OWNER',pricingRuleId:1,providerCostPaise:8n,customerChargePaise:0n,billingStatus:'FREE_QUOTA'});
 const owner={kind:'RULE' as const,rule:rule()};
 assert.equal(decideNotificationDispatch({resolution:{...owner,rule:rule({overagePricingConfirmed:false})},channel:'EMAIL',usedThisMonth:0,bedCount:0,availablePaise:100n}).allowed,false);
 assert.equal(decideNotificationDispatch({resolution:owner,channel:'EMAIL',usedThisMonth:0,bedCount:0,availablePaise:14n}).allowed,false);
 assert.equal(decideNotificationDispatch({resolution:owner,channel:'EMAIL',usedThisMonth:0,bedCount:0,availablePaise:15n}).allowed,true);
});

test('platform-funded and in-app notifications never debit owner wallet',()=>{
 const platform={kind:'RULE' as const,rule:rule({fundingSource:'PLATFORM'})};
 const platformDecision=decideNotificationDispatch({resolution:platform,channel:'EMAIL',usedThisMonth:0,bedCount:0,availablePaise:0n});assert.equal(platformDecision.allowed,true);if(platformDecision.allowed)assert.equal(platformDecision.billingStatus,'PLATFORM_FUNDED');
 const appDecision=decideNotificationDispatch({resolution:{kind:'MISSING'},channel:'IN_APP',usedThisMonth:0,bedCount:0,availablePaise:0n});assert.equal(appDecision.allowed,true);if(appDecision.allowed)assert.equal(appDecision.fundingSource,'FREE');
});

test('campaign estimate applies remaining monthly allowance and reports wallet sufficiency without reserving funds',()=>{
 const resolution={kind:'RULE' as const,rule:rule({includedAllowancePerMonth:2,customerChargePaise:15n,unitCostPaise:8n})};
 const estimate=estimateNotificationCampaign({resolution,channel:'EMAIL',quantity:5,usedThisMonth:1,bedCount:0,availablePaise:45n});
 assert.equal(estimate.kind,'ESTIMATE');
 if(estimate.kind==='ESTIMATE'){
  assert.equal(estimate.includedQuantity,1);
  assert.equal(estimate.estimatedWalletDeductionPaise,60n);
  assert.equal(estimate.providerCostPaise,40n);
  assert.equal(estimate.remainingAfterPaise,-15n);
  assert.equal(estimate.canProceed,false);
 }
});

test('campaign estimate fails closed for missing, ambiguous, and unconfirmed overage pricing',()=>{
 const input={channel:'EMAIL',quantity:3,usedThisMonth:0,bedCount:0,availablePaise:100n};
 assert.deepEqual(estimateNotificationCampaign({...input,resolution:{kind:'MISSING'}}),{kind:'BLOCKED',reason:'PRICING_MISSING'});
 assert.deepEqual(estimateNotificationCampaign({...input,resolution:{kind:'AMBIGUOUS'}}),{kind:'BLOCKED',reason:'PRICING_AMBIGUOUS'});
 assert.deepEqual(estimateNotificationCampaign({...input,resolution:{kind:'RULE',rule:rule({overagePricingConfirmed:false})}}),{kind:'BLOCKED',reason:'OVERAGE_UNCONFIRMED'});
 assert.throws(()=>estimateNotificationCampaign({...input,quantity:0,resolution:{kind:'RULE',rule:rule()}}),RangeError);
});

test('paid external notification dispatch requires active, trial, pilot entitlement, or grace access',()=>{
 const chargeable=decideNotificationDispatch({resolution:{kind:'RULE',rule:rule()},channel:'EMAIL',usedThisMonth:0,bedCount:0,availablePaise:15n});
 const expired={subscriptionStatus:'EXPIRED',trialStartedAt:null,trialEndsAt:null,pilotEntitlement:false};
 const active={subscriptionStatus:'ACTIVE',trialStartedAt:null,trialEndsAt:null,pilotEntitlement:false};
 const trial={subscriptionStatus:'TRIALING',trialStartedAt:at,trialEndsAt:new Date('2026-12-31T00:00:00Z'),pilotEntitlement:false};
 const grace={subscriptionStatus:'PAST_DUE',trialStartedAt:null,trialEndsAt:null,pilotEntitlement:false,graceEndsAt:new Date('2026-12-31T00:00:00Z')};
 assert.equal(paidNotificationSubscriptionAllowed(chargeable,expired,at),false);
 assert.equal(paidNotificationSubscriptionAllowed(chargeable,active,at),true);
 assert.equal(paidNotificationSubscriptionAllowed(chargeable,trial,at),true);
 assert.equal(paidNotificationSubscriptionAllowed(chargeable,grace,at),true);
 const included={...chargeable,customerChargePaise:0n};
 assert.equal(paidNotificationSubscriptionAllowed(included,null,at),true);
 assert.equal(subscriptionAllowsPaidNotificationCharge(15n,expired,at),false);
 assert.equal(subscriptionAllowsPaidNotificationCharge(0n,null,at),true);
});

test('category classification distinguishes RENT_DUE_REMINDER and RENT_OVERDUE_REMINDER from non-chargeable notifications', () => {
  assert.equal(classifyNotificationCategory({ notificationType: 'RENT_REMINDER', payload: { reminderKind: 'BEFORE_DUE' } }), 'RENT_DUE_REMINDER');
  assert.equal(classifyNotificationCategory({ notificationType: 'RENT_REMINDER', payload: { reminderKind: 'OVERDUE' } }), 'RENT_OVERDUE_REMINDER');
  assert.equal(classifyNotificationCategory({ notificationType: 'AUTH_OTP', payload: null }), 'AUTH_OTP');
  assert.equal(classifyNotificationCategory({ notificationType: 'PAYMENT_CONFIRMATION', payload: null }), 'PAYMENT_CONFIRMATION');
  assert.equal(classifyNotificationCategory({ notificationType: 'SEASONAL', payload: null }), 'SEASONAL');

  assert.equal(isChargeableHostelCategory('WHATSAPP', 'RENT_DUE_REMINDER'), true);
  assert.equal(isChargeableHostelCategory('WHATSAPP', 'RENT_OVERDUE_REMINDER'), true);
  assert.equal(isChargeableHostelCategory('WHATSAPP', 'AUTH_OTP'), false);
  assert.equal(isChargeableHostelCategory('WHATSAPP', 'PAYMENT_CONFIRMATION'), true);
  assert.equal(isChargeableHostelCategory('WHATSAPP', 'PAYMENT_RECEIPT'), true);
  assert.equal(isChargeableHostelCategory('WHATSAPP', 'INFORMATIONAL'), true);
  assert.equal(isChargeableHostelCategory('WHATSAPP', 'SEASONAL'), true);
  assert.equal(isChargeableHostelCategory('WHATSAPP', 'SUBSCRIPTION_ALERT'), false);
  assert.equal(isChargeableHostelCategory('IN_APP', 'RENT_DUE_REMINDER'), false);
  assert.equal(isChargeableHostelCategory('IN_APP', 'RENT_OVERDUE_REMINDER'), false);
});

test('pricing resolution selects exact RENT_DUE_REMINDER / RENT_OVERDUE_REMINDER rule before legacy RENT_REMINDER fallback and tracks provider vs customer charges', () => {
  const legacyRule = rule({ id: 10, provider: 'META_WHATSAPP', channel: 'WHATSAPP', messageCategory: 'RENT_REMINDER', unitCostPaise: 75n, customerChargePaise: 90n });
  const dueGlobal = rule({ id: 11, provider: 'META_WHATSAPP', channel: 'WHATSAPP', messageCategory: 'RENT_DUE_REMINDER', unitCostPaise: 78n, customerChargePaise: 85n });
  const dueOrgOverride = rule({ id: 12, organizationId: 5, provider: 'META_WHATSAPP', channel: 'WHATSAPP', messageCategory: 'RENT_DUE_REMINDER', unitCostPaise: 78n, customerChargePaise: 80n, effectiveFrom: new Date('2026-11-20T00:00:00Z') });

  const dueOrgRes = resolveNotificationPricing({ rules: [legacyRule, dueGlobal, dueOrgOverride], organizationId: 5, provider: 'META_WHATSAPP', channel: 'WHATSAPP', messageCategory: 'RENT_DUE_REMINDER', at });
  assert.equal(dueOrgRes.kind, 'RULE');
  if (dueOrgRes.kind === 'RULE') {
    assert.equal(dueOrgRes.rule.id, 12);
    const decision = decideNotificationDispatch({ resolution: dueOrgRes, channel: 'WHATSAPP', messageCategory: 'RENT_DUE_REMINDER', usedThisMonth: 150, bedCount: 0, availablePaise: 500n });
    assert.deepEqual(decision, { allowed: true, fundingSource: 'OWNER', pricingRuleId: 12, providerCostPaise: 78n, customerChargePaise: 80n, billingStatus: 'DEDUCTED' });
  }

  const overdueFallback = resolveNotificationPricing({ rules: [legacyRule, dueGlobal], organizationId: 5, provider: 'META_WHATSAPP', channel: 'WHATSAPP', messageCategory: 'RENT_OVERDUE_REMINDER', at });
  assert.equal(overdueFallback.kind, 'RULE');
  if (overdueFallback.kind === 'RULE') {
    assert.equal(overdueFallback.rule.id, 10);
    const decision = decideNotificationDispatch({ resolution: overdueFallback, channel: 'WHATSAPP', messageCategory: 'RENT_OVERDUE_REMINDER', usedThisMonth: 150, bedCount: 0, availablePaise: 500n });
    assert.deepEqual(decision, { allowed: true, fundingSource: 'OWNER', pricingRuleId: 10, providerCostPaise: 75n, customerChargePaise: 90n, billingStatus: 'DEDUCTED' });
  }

  assert.deepEqual(getCandidatePricingCategories('RENT_DUE_REMINDER'), ['RENT_DUE_REMINDER', 'RENT_REMINDER']);
  assert.deepEqual(getCandidatePricingCategories('AUTH_OTP'), ['AUTH_OTP']);
});

test('WhatsApp categories use 150 free initial messages then require positive wallet balance, while subscription alerts stay platform-funded', () => {
  for (const category of ['PAYMENT_CONFIRMATION', 'PAYMENT_RECEIPT', 'TENANT_ADMISSION', 'COMPLAINT_STATUS', 'RENT_DUE_REMINDER']) {
    const pricing = rule({
      id: 40,
      provider: 'META_WHATSAPP',
      channel: 'WHATSAPP',
      messageCategory: category,
      fundingSource: 'OWNER',
      unitCostPaise: 14n,
      customerChargePaise: 14n,
    });

    // Within 150 free messages -> FREE_QUOTA with 0 charge even when wallet is 0
    const freeDecision = decideNotificationDispatch({
      resolution: { kind: 'RULE', rule: pricing },
      channel: 'WHATSAPP',
      messageCategory: category,
      usedThisMonth: 149,
      bedCount: 0,
      availablePaise: 0n,
    });
    assert.equal(freeDecision.allowed, true);
    if (freeDecision.allowed) {
      assert.equal(freeDecision.customerChargePaise, 0n);
      assert.equal(freeDecision.billingStatus, 'FREE_QUOTA');
    }

    // After 150 free messages with 0 wallet balance -> blocked (INSUFFICIENT_BALANCE)
    const blockedAfter150 = decideNotificationDispatch({
      resolution: { kind: 'MISSING' },
      channel: 'WHATSAPP',
      messageCategory: category,
      usedThisMonth: 150,
      bedCount: 0,
      availablePaise: 0n,
    });
    assert.deepEqual(blockedAfter150, { allowed: false, reason: 'INSUFFICIENT_BALANCE' });

    // After 150 free messages with positive balance -> DEDUCTED
    const paidDecision = decideNotificationDispatch({
      resolution: { kind: 'MISSING' },
      channel: 'WHATSAPP',
      messageCategory: category,
      usedThisMonth: 150,
      bedCount: 0,
      availablePaise: 500n,
    });
    assert.equal(paidDecision.allowed, true);
    if (paidDecision.allowed) {
      assert.equal(paidDecision.billingStatus, 'DEDUCTED');
      assert.equal(paidDecision.customerChargePaise, 14n);
    }
  }

  // Subscription alerts remain platform-funded even at used >= 150 and 0 wallet balance
  const subDecision = decideNotificationDispatch({
    resolution: { kind: 'MISSING' },
    channel: 'WHATSAPP',
    messageCategory: 'SUBSCRIPTION_ALERT',
    usedThisMonth: 250,
    bedCount: 0,
    availablePaise: 0n,
  });
  assert.equal(subDecision.allowed, true);
  if (subDecision.allowed) {
    assert.equal(subDecision.fundingSource, 'PLATFORM');
    assert.equal(subDecision.customerChargePaise, 0n);
  }
});

test('M1: email rent reminders are blocked by policy while WhatsApp rent reminders use central 150 free quota + wallet fallback', () => {
  for (const category of ['RENT_DUE_REMINDER', 'RENT_OVERDUE_REMINDER', 'RENT_REMINDER']) {
    assert.equal(isChargeableHostelCategory('EMAIL', category), false);
    assert.equal(isChargeableHostelCategory('WHATSAPP', category), true);

    const emailDecision = decideNotificationDispatch({
      resolution: { kind: 'MISSING' },
      channel: 'EMAIL',
      messageCategory: category,
      usedThisMonth: 500,
      bedCount: 20,
      availablePaise: 0n,
    });
    assert.deepEqual(emailDecision, {
      allowed: false,
      reason: 'EMAIL_CATEGORY_NOT_ALLOWED',
    });

    const emailEstimate = estimateNotificationCampaign({
      resolution: { kind: 'MISSING' },
      channel: 'EMAIL',
      messageCategory: category,
      quantity: 40,
      usedThisMonth: 0,
      bedCount: 10,
      availablePaise: 0n,
    });
    assert.deepEqual(emailEstimate, {
      kind: 'BLOCKED',
      reason: 'EMAIL_CATEGORY_NOT_ALLOWED',
    });

    const whatsappFree = decideNotificationDispatch({
      resolution: { kind: 'MISSING' },
      channel: 'WHATSAPP',
      messageCategory: category,
      usedThisMonth: 0,
      bedCount: 10,
      availablePaise: 0n,
    });
    assert.equal(whatsappFree.allowed, true);
    if (whatsappFree.allowed) {
      assert.equal(whatsappFree.billingStatus, 'FREE_QUOTA');
      assert.equal(whatsappFree.customerChargePaise, 0n);
    }
  }
});

test('Monthly WhatsApp quota window resets strictly on calendar month boundaries in Asia/Kolkata without carryover', () => {
  const novLastMomentIst = new Date('2026-11-30T18:29:59.999Z'); // 2026-11-30 23:59:59.999 IST
  const decFirstMomentIst = new Date('2026-11-30T18:30:00.000Z'); // 2026-12-01 00:00:00.000 IST
  const decLastMomentIst = new Date('2026-12-31T18:29:59.999Z'); // 2026-12-31 23:59:59.999 IST
  const janFirstMomentIst = new Date('2026-12-31T18:30:00.000Z'); // 2027-01-01 00:00:00.000 IST

  const novWindow = getMonthlyQuotaWindow(novLastMomentIst);
  assert.equal(novWindow.timezone, WHATSAPP_QUOTA_TIMEZONE);
  assert.equal(novWindow.periodKey, '2026-11');
  assert.equal(novWindow.monthStart.toISOString(), '2026-10-31T18:30:00.000Z');
  assert.equal(novWindow.nextResetAt.toISOString(), '2026-11-30T18:30:00.000Z');

  const decWindow = getMonthlyQuotaWindow(decFirstMomentIst);
  assert.equal(decWindow.periodKey, '2026-12');
  assert.equal(decWindow.monthStart.toISOString(), '2026-11-30T18:30:00.000Z');
  assert.equal(decWindow.nextResetAt.toISOString(), '2026-12-31T18:30:00.000Z');

  const janWindow = getMonthlyQuotaWindow(janFirstMomentIst);
  assert.equal(janWindow.periodKey, '2027-01');
  assert.equal(janWindow.monthStart.toISOString(), '2026-12-31T18:30:00.000Z');
  assert.equal(janWindow.nextResetAt.toISOString(), '2027-01-31T18:30:00.000Z');

  // Unused Dec quota does not carry over, and Dec exhaustion resets to 0 used / 150 free in Jan
  const decStatusUsedPartial = buildFreeMessagesStatus(40, 150, decLastMomentIst);
  assert.equal(decStatusUsedPartial.free_messages_remaining, 110);
  assert.equal(decStatusUsedPartial.free_quota_period, '2026-12');
  assert.equal(decStatusUsedPartial.free_quota_resets_at, '2026-12-31T18:30:00.000Z');

  const decStatusExhausted = buildFreeMessagesStatus(150, 150, decLastMomentIst);
  assert.equal(decStatusExhausted.freeQuotaExhausted, true);
  assert.equal(decStatusExhausted.free_messages_remaining, 0);

  const janFreshStatus = buildFreeMessagesStatus(0, 150, janFirstMomentIst);
  assert.equal(janFreshStatus.free_messages_total, 150);
  assert.equal(janFreshStatus.free_messages_used, 0);
  assert.equal(janFreshStatus.free_messages_remaining, 150);
  assert.equal(janFreshStatus.freeQuotaExhausted, false);
  assert.equal(janFreshStatus.free_quota_period, '2027-01');
});
