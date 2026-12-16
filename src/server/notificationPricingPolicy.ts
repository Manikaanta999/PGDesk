import { z } from 'zod';
import { isEmailNotificationCategoryAllowed } from './notificationPolicy.ts';

export function isCategoryEligibleForOwnerPricing(channel: string, messageCategory: string): boolean {
  const normalizedChannel = channel.trim().toUpperCase();
  const normalizedCategory = messageCategory.trim().toUpperCase();
  if (normalizedChannel === 'IN_APP' || normalizedChannel === 'EMAIL') return false;
  if (normalizedChannel === 'WHATSAPP') {
    return normalizedCategory === 'RENT_DUE_REMINDER' || normalizedCategory === 'RENT_OVERDUE_REMINDER' || normalizedCategory === 'RENT_REMINDER';
  }
  return false;
}

const paise = z.string().regex(/^(0|[1-9]\d{0,17})$/, 'Enter a non-negative amount in paise.')
  .refine(v => /^\d+$/.test(v) && BigInt(v) <= 9_223_372_036_854_775_807n, 'Amount exceeds supported range.');

export const notificationPricingRuleSchema = z.object({
  organizationId: z.number().int().positive().nullable(),
  provider: z.enum(['RESEND','META_WHATSAPP','IN_APP']),
  channel: z.enum(['EMAIL','WHATSAPP','IN_APP']),
  messageCategory: z.string().trim().min(2).max(80).regex(/^[A-Z][A-Z0-9_]*$/),
  fundingSource: z.enum(['PLATFORM','OWNER','FREE']),
  unitCostPaise: paise,
  customerChargePaise: paise,
  includedAllowancePerMonth: z.number().int().min(0).max(1_000_000),
  freeQuotaPerBedPerMonth: z.number().int().min(0).max(1_000_000),
  overagePricingConfirmed: z.boolean(),
  effectiveFrom: z.coerce.date(),
  reason: z.string().trim().min(3).max(500),
}).strict().superRefine((rule,ctx)=>{
  if ((rule.channel==='EMAIL'&&rule.provider!=='RESEND')||(rule.channel==='WHATSAPP'&&rule.provider!=='META_WHATSAPP')||(rule.channel==='IN_APP'&&rule.provider!=='IN_APP')) ctx.addIssue({code:'custom',path:['provider'],message:'Provider must match the selected channel.'});
  if(rule.channel==='EMAIL'&&!isEmailNotificationCategoryAllowed(rule.messageCategory))ctx.addIssue({code:'custom',path:['messageCategory'],message:'Routine operational and rent reminder notifications are not eligible for Email (Resend is reserved for auth, invitations, password resets, and subscription notices).'});
  if(rule.channel==='IN_APP'&&(rule.fundingSource!=='FREE'||rule.unitCostPaise!=='0'||rule.customerChargePaise!=='0'))ctx.addIssue({code:'custom',path:['fundingSource'],message:'In-app notifications must remain free.'});
  if(rule.fundingSource!=='OWNER'&&rule.customerChargePaise!=='0')ctx.addIssue({code:'custom',path:['customerChargePaise'],message:'Platform-funded and free messages cannot carry an owner charge.'});
  if(!isCategoryEligibleForOwnerPricing(rule.channel, rule.messageCategory)&&(rule.fundingSource==='OWNER'||rule.customerChargePaise!=='0'))ctx.addIssue({code:'custom',path:['fundingSource'],message:'Only WhatsApp rent due and overdue reminders may carry a hostel owner wallet charge.'});
  if(rule.organizationId!==null&&(!Number.isSafeInteger(rule.organizationId)||rule.organizationId<1))ctx.addIssue({code:'custom',path:['organizationId'],message:'Invalid organization.'});
});
