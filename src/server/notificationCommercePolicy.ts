import { resolveSubscriptionAccess, type SubscriptionSnapshot } from '../lib/subscriptionPolicy.ts';

export type NotificationFunding = 'PLATFORM'|'OWNER'|'FREE';
export interface NotificationPricingCandidate {
  id:number; organizationId:number|null; provider:string; channel:string; messageCategory:string;
  fundingSource:NotificationFunding; unitCostPaise:bigint; customerChargePaise:bigint;
  includedAllowancePerMonth:number; freeQuotaPerBedPerMonth:number; overagePricingConfirmed:boolean;
  effectiveFrom:Date; isActive:boolean;
}
export type PricingResolution = {kind:'RULE';rule:NotificationPricingCandidate}|{kind:'MISSING'}|{kind:'AMBIGUOUS'};

export const CHARGEABLE_WHATSAPP_CATEGORIES = new Set([
  'RENT_DUE_REMINDER',
  'RENT_OVERDUE_REMINDER',
]);

export function classifyNotificationCategory(input: {
  notificationType: string;
  payload?: { reminderKind?: string | null } | null;
}): string {
  const normalizedType = (input.notificationType || '').trim().toUpperCase();
  if (normalizedType === 'RENT_REMINDER') {
    const kind = (input.payload?.reminderKind || '').trim().toUpperCase();
    if (kind === 'BEFORE_DUE' || kind === 'DUE') return 'RENT_DUE_REMINDER';
    if (kind === 'OVERDUE') return 'RENT_OVERDUE_REMINDER';
    return 'RENT_REMINDER';
  }
  return normalizedType;
}

export function isChargeableHostelCategory(channel: string, messageCategory: string): boolean {
  const normalizedChannel = (channel || '').trim().toUpperCase();
  const normalizedCategory = (messageCategory || '').trim().toUpperCase();
  if (normalizedChannel === 'IN_APP') return false;
  if (normalizedChannel === 'WHATSAPP') {
    return (
      CHARGEABLE_WHATSAPP_CATEGORIES.has(normalizedCategory) ||
      normalizedCategory === 'RENT_REMINDER'
    );
  }
  if (normalizedChannel === 'EMAIL') {
    return (
      CHARGEABLE_WHATSAPP_CATEGORIES.has(normalizedCategory) ||
      normalizedCategory === 'RENT_REMINDER'
    );
  }
  return false;
}

export function getCandidatePricingCategories(messageCategory: string): string[] {
  const normalized = (messageCategory || '').trim().toUpperCase();
  if (CHARGEABLE_WHATSAPP_CATEGORIES.has(normalized)) {
    return [normalized, 'RENT_REMINDER'];
  }
  if (normalized === 'RENT_REMINDER') {
    return ['RENT_REMINDER'];
  }
  return [normalized];
}

function resolveCandidateSet(
  eligible: NotificationPricingCandidate[],
  organizationId: number
): PricingResolution {
  const scoped = eligible.filter((r) => r.organizationId === organizationId);
  const candidates = scoped.length ? scoped : eligible.filter((r) => r.organizationId === null);
  if (!candidates.length) return { kind: 'MISSING' };
  const latest = Math.max(...candidates.map((r) => r.effectiveFrom.getTime()));
  const versions = candidates.filter((r) => r.effectiveFrom.getTime() === latest);
  if (versions.length !== 1) return { kind: 'AMBIGUOUS' };
  return { kind: 'RULE', rule: versions[0] };
}

export function resolveNotificationPricing(input:{rules:NotificationPricingCandidate[];organizationId:number;provider:string;channel:string;messageCategory:string;at:Date}):PricingResolution{
  const normalizedCategory = (input.messageCategory || '').trim().toUpperCase();
  const baseEligible = input.rules.filter(
    (r) =>
      r.isActive &&
      r.provider === input.provider &&
      r.channel === input.channel &&
      r.effectiveFrom.getTime() <= input.at.getTime()
  );
  const exactEligible = baseEligible.filter((r) => r.messageCategory === normalizedCategory);
  const exactResolution = resolveCandidateSet(exactEligible, input.organizationId);
  if (exactResolution.kind !== 'MISSING') {
    return exactResolution;
  }
  if (CHARGEABLE_WHATSAPP_CATEGORIES.has(normalizedCategory)) {
    const legacyEligible = baseEligible.filter((r) => r.messageCategory === 'RENT_REMINDER');
    return resolveCandidateSet(legacyEligible, input.organizationId);
  }
  return { kind: 'MISSING' };
}

export type DispatchDecision=
 |{allowed:true;fundingSource:NotificationFunding;pricingRuleId:number;providerCostPaise:bigint;customerChargePaise:bigint;billingStatus:'FREE_QUOTA'|'PLATFORM_FUNDED'|'RECORDED'|'DEDUCTED'}
 |{allowed:false;reason:'PRICING_MISSING'|'PRICING_AMBIGUOUS'|'OVERAGE_UNCONFIRMED'|'INSUFFICIENT_BALANCE'|'WALLET_UNAVAILABLE'};

export type CampaignEstimate =
 | { kind:'ESTIMATE'; estimatedWalletDeductionPaise:bigint; providerCostPaise:bigint; remainingAfterPaise:bigint; canProceed:boolean; includedQuantity:number }
 | { kind:'BLOCKED'; reason:'PRICING_MISSING'|'PRICING_AMBIGUOUS'|'OVERAGE_UNCONFIRMED' };

export function paidNotificationSubscriptionAllowed(
 decision:DispatchDecision,
 subscription:SubscriptionSnapshot|null,
 now:Date,
):boolean{
 if(!decision.allowed)return false;
 return subscriptionAllowsPaidNotificationCharge(decision.customerChargePaise,subscription,now);
}

export function subscriptionAllowsPaidNotificationCharge(
 chargePaise:bigint,
 subscription:SubscriptionSnapshot|null,
 now:Date,
):boolean{
 if(chargePaise<=0n)return true;
 return subscription?resolveSubscriptionAccess(subscription,now).accessAllowed:false;
}

/** Preview only: this does not reserve funds or authorize dispatch. */
export function estimateNotificationCampaign(input:{resolution:PricingResolution;channel:string;messageCategory?:string;quantity:number;usedThisMonth:number;bedCount:number;availablePaise:bigint}):CampaignEstimate{
 if(!Number.isSafeInteger(input.quantity)||input.quantity<1||input.quantity>10_000)throw new RangeError('quantity must be an integer between 1 and 10000.');
 const category=(input.messageCategory??'').trim().toUpperCase();
 const chargeable=category?isChargeableHostelCategory(input.channel,category):true;
 if(chargeable&&input.resolution.kind==='MISSING')return{kind:'BLOCKED',reason:'PRICING_MISSING'};
 if(input.resolution.kind==='AMBIGUOUS')return{kind:'BLOCKED',reason:'PRICING_AMBIGUOUS'};
 let charge=0n;let providerCost=0n;let includedQuantity=0;
 const unlimitedBalance=9_223_372_036_854_775_807n;
 for(let index=0;index<input.quantity;index+=1){
  const decision=decideNotificationDispatch({resolution:input.resolution,channel:input.channel,messageCategory:input.messageCategory,usedThisMonth:input.usedThisMonth+index,bedCount:input.bedCount,availablePaise:unlimitedBalance});
  if(!decision.allowed){if(decision.reason==='OVERAGE_UNCONFIRMED')return{kind:'BLOCKED',reason:decision.reason};if(decision.reason==='PRICING_MISSING'||decision.reason==='PRICING_AMBIGUOUS')return{kind:'BLOCKED',reason:decision.reason};throw new RangeError('Campaign estimate could not be calculated safely.');}
  charge+=decision.customerChargePaise;providerCost+=decision.providerCostPaise;if(decision.customerChargePaise===0n)includedQuantity+=1;
  if(charge>unlimitedBalance||providerCost>unlimitedBalance)throw new RangeError('Campaign estimate exceeds the supported amount range.');
 }
 return{kind:'ESTIMATE',estimatedWalletDeductionPaise:charge,providerCostPaise:providerCost,remainingAfterPaise:input.availablePaise-charge,canProceed:input.availablePaise>=charge,includedQuantity};
}

export function decideNotificationDispatch(input:{resolution:PricingResolution;channel:string;messageCategory?:string;usedThisMonth:number;bedCount:number;availablePaise:bigint}):DispatchDecision{
  if(input.channel==='IN_APP')return {allowed:true,fundingSource:'FREE',pricingRuleId:0,providerCostPaise:0n,customerChargePaise:0n,billingStatus:'FREE_QUOTA'};
  const category = (input.messageCategory ?? '').trim().toUpperCase();
  if (category && !isChargeableHostelCategory(input.channel, category)) {
    const rule = input.resolution.kind === 'RULE' ? input.resolution.rule : null;
    const providerCost = rule && rule.unitCostPaise >= 0n ? rule.unitCostPaise : 0n;
    const fundingSource: NotificationFunding = rule?.fundingSource === 'FREE' ? 'FREE' : 'PLATFORM';
    return {
      allowed: true,
      fundingSource,
      pricingRuleId: rule?.id ?? 0,
      providerCostPaise: providerCost,
      customerChargePaise: 0n,
      billingStatus: fundingSource === 'FREE' ? 'RECORDED' : 'PLATFORM_FUNDED',
    };
  }
  if(input.resolution.kind==='MISSING')return {allowed:false,reason:'PRICING_MISSING'};
  if(input.resolution.kind==='AMBIGUOUS')return {allowed:false,reason:'PRICING_AMBIGUOUS'};
  const rule=input.resolution.rule;
  if(rule.unitCostPaise<0n||rule.customerChargePaise<0n)return {allowed:false,reason:'PRICING_MISSING'};
  if(rule.fundingSource==='FREE')return {allowed:true,fundingSource:'FREE',pricingRuleId:rule.id,providerCostPaise:rule.unitCostPaise,customerChargePaise:0n,billingStatus:'RECORDED'};
  if(rule.fundingSource==='PLATFORM')return {allowed:true,fundingSource:'PLATFORM',pricingRuleId:rule.id,providerCostPaise:rule.unitCostPaise,customerChargePaise:0n,billingStatus:'PLATFORM_FUNDED'};
  const included=rule.includedAllowancePerMonth+rule.freeQuotaPerBedPerMonth*input.bedCount;
  if(input.usedThisMonth<included)return {allowed:true,fundingSource:'OWNER',pricingRuleId:rule.id,providerCostPaise:rule.unitCostPaise,customerChargePaise:0n,billingStatus:'FREE_QUOTA'};
  if(rule.customerChargePaise===0n)return {allowed:true,fundingSource:'OWNER',pricingRuleId:rule.id,providerCostPaise:rule.unitCostPaise,customerChargePaise:0n,billingStatus:'RECORDED'};
  if(!rule.overagePricingConfirmed)return {allowed:false,reason:'OVERAGE_UNCONFIRMED'};
  if(input.availablePaise<rule.customerChargePaise)return {allowed:false,reason:'INSUFFICIENT_BALANCE'};
  return {allowed:true,fundingSource:'OWNER',pricingRuleId:rule.id,providerCostPaise:rule.unitCostPaise,customerChargePaise:rule.customerChargePaise,billingStatus:'DEDUCTED'};
}
