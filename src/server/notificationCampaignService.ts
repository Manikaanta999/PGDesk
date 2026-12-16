import { and, count, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { db, schema } from '../db/index.ts';
import { addDaysYmd, reconcileInvoiceWithPayments } from '../lib/billing.ts';
import { sanitizeNotificationPrefs } from '../lib/studentPortalHelpers.ts';
import { createReminderIdempotencyKey, getRentReminderKind, isEmailChannelAllowedForCategory, isReminderConsentAllowed } from './notificationPolicy.ts';
import { isLogbookAutomationActive } from './logbookSetupPolicy.ts';
import { decideNotificationDispatch, paidNotificationSubscriptionAllowed, resolveNotificationPricing, type NotificationPricingCandidate } from './notificationCommercePolicy.ts';
import { resolveWhatsAppBillingConfig, resolveWhatsAppSendingRoute } from './whatsappBillingConfig.ts';

export class NotificationCampaignError extends Error {
  constructor(readonly statusCode:number,readonly code:string,message:string){super(message);}
}

function hashSnapshot(rows:Array<{tenantId:number;invoiceId:number;channel:string;amountPaise:string;ruleId:number|null;fundingSource:string;providerCostPaise:string;customerChargePaise:string}>){
  const canonical=[...rows].sort((a,b)=>a.tenantId-b.tenantId||a.invoiceId-b.invoiceId||a.channel.localeCompare(b.channel));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export async function previewRentReminderCampaign(params:{organizationId:number;actorUserId:number;channel:'EMAIL'|'WHATSAPP';idempotencyKey:string;now?:Date}){
  if (!isEmailChannelAllowedForCategory(params.channel, 'RENT_REMINDER')) {
    throw new NotificationCampaignError(400, 'EMAIL_CATEGORY_NOT_ALLOWED', 'Rent reminder campaigns are available on WhatsApp only. Email is reserved for essential authentication, invitations, and account notices.');
  }
  const now=params.now??new Date();const key=params.idempotencyKey.trim();
  if(key.length<8||key.length>128)throw new NotificationCampaignError(400,'INVALID_IDEMPOTENCY_KEY','A stable 8–128 character idempotency key is required.');
  const whatsappRuntime = resolveWhatsAppBillingConfig();
  const monthStart=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1));
  const [properties,tenants,org,wallet,rules,usage,reservations,beds,orgWhatsappRows]=await Promise.all([
    db.select().from(schema.properties).where(and(eq(schema.properties.organizationId,params.organizationId),isNull(schema.properties.deletedAt),eq(schema.properties.recordStatus,'ACTIVE'))),
    db.select().from(schema.tenants).where(and(eq(schema.tenants.organizationId,params.organizationId),isNull(schema.tenants.deletedAt),eq(schema.tenants.recordSource,'LIVE'),inArray(schema.tenants.status,['ACTIVE','NOTICE']))),
    db.select().from(schema.organizations).where(eq(schema.organizations.id,params.organizationId)).limit(1),
    db.select().from(schema.ownerWallets).where(eq(schema.ownerWallets.organizationId,params.organizationId)).limit(1),
    db.select().from(schema.notificationPricingRules).where(and(eq(schema.notificationPricingRules.provider,params.channel==='EMAIL'?'RESEND':'META_WHATSAPP'),eq(schema.notificationPricingRules.channel,params.channel),inArray(schema.notificationPricingRules.messageCategory,['RENT_DUE_REMINDER','RENT_OVERDUE_REMINDER','RENT_REMINDER']),eq(schema.notificationPricingRules.isActive,true))),
    db.select({count:sql<number>`coalesce(sum(${schema.notificationUsageLedger.unitQuantity}),0)::int`}).from(schema.notificationUsageLedger).where(and(eq(schema.notificationUsageLedger.organizationId,params.organizationId),eq(schema.notificationUsageLedger.channel,params.channel),inArray(schema.notificationUsageLedger.messageCategory,['RENT_DUE_REMINDER','RENT_OVERDUE_REMINDER','RENT_REMINDER']),gte(schema.notificationUsageLedger.recordedAt,monthStart),sql`${schema.notificationUsageLedger.billingStatus} <> 'WAIVED'`,sql`${schema.notificationUsageLedger.fundingSource} <> 'FREE'`)),
    db.select({quantity:count()}).from(schema.notificationDeliveryReservations).innerJoin(schema.notificationOutbox,eq(schema.notificationDeliveryReservations.outboxId,schema.notificationOutbox.id)).leftJoin(schema.notificationUsageLedger,eq(schema.notificationDeliveryReservations.outboxId,schema.notificationUsageLedger.outboxId)).where(and(eq(schema.notificationDeliveryReservations.organizationId,params.organizationId),eq(schema.notificationOutbox.channel,params.channel),eq(schema.notificationOutbox.notificationType,'RENT_REMINDER'),inArray(schema.notificationDeliveryReservations.status,['RESERVED','UNKNOWN']),sql`${schema.notificationDeliveryReservations.fundingSource} <> 'FREE'`,gte(schema.notificationDeliveryReservations.createdAt,monthStart),isNull(schema.notificationUsageLedger.id))),
    db.select({count:sql<number>`count(*)::int`}).from(schema.beds).innerJoin(schema.properties,eq(schema.beds.propertyId,schema.properties.id)).where(and(eq(schema.beds.organizationId,params.organizationId),isNull(schema.properties.deletedAt),eq(schema.properties.recordStatus,'ACTIVE'))),
    db.select({status:schema.organizationWhatsappConfigs.status,usePlatformFallback:schema.organizationWhatsappConfigs.usePlatformFallback}).from(schema.organizationWhatsappConfigs).where(eq(schema.organizationWhatsappConfigs.organizationId,params.organizationId)).limit(1),
  ]);
  const whatsappRoute = resolveWhatsAppSendingRoute({
    orgConfig: orgWhatsappRows[0] ?? null,
    platformFallbackAvailable: whatsappRuntime.platformFallbackAvailable,
  });
  if (whatsappRoute === 'UNAVAILABLE') {
    throw new NotificationCampaignError(409, 'WHATSAPP_NOT_CONNECTED', 'Connect your WhatsApp Business account or enable PGMantra platform fallback before previewing rent reminders.');
  }
  if(!org[0])throw new NotificationCampaignError(404,'ORGANIZATION_NOT_FOUND','Organization not found.');
  const activeProperties=properties.filter(isLogbookAutomationActive);if(!activeProperties.length)throw new NotificationCampaignError(409,'NO_ELIGIBLE_RECIPIENTS','No logbook-enabled properties have eligible rent reminders.');
  const dueDates=[addDaysYmd(now.toISOString().slice(0,10),3),addDaysYmd(now.toISOString().slice(0,10),-1)];
  const invoices=await db.select().from(schema.invoices).where(and(eq(schema.invoices.organizationId,params.organizationId),inArray(schema.invoices.propertyId,activeProperties.map(p=>p.id)),inArray(schema.invoices.dueDate,dueDates),eq(schema.invoices.source,'NORMAL')));
  const invoiceIds=invoices.map(i=>i.id);if(!invoiceIds.length)throw new NotificationCampaignError(409,'NO_ELIGIBLE_RECIPIENTS','No due rent invoices qualify for reminders.');
  const [payments,users]=await Promise.all([
    db.select().from(schema.payments).where(and(eq(schema.payments.organizationId,params.organizationId),inArray(schema.payments.invoiceId,invoiceIds),eq(schema.payments.approvalStatus,'APPROVED'))),
    tenants.some(t=>t.userId!==null)?db.select({id:schema.users.id,notificationPrefs:schema.users.notificationPrefs}).from(schema.users).where(and(eq(schema.users.organizationId,params.organizationId),inArray(schema.users.id,tenants.map(t=>t.userId).filter((id):id is number=>id!==null)))):Promise.resolve([]),
  ]);
  const existingOutbox=await db.select({invoiceId:schema.notificationOutbox.invoiceId,channel:schema.notificationOutbox.channel,idempotencyKey:schema.notificationOutbox.idempotencyKey}).from(schema.notificationOutbox).where(and(eq(schema.notificationOutbox.organizationId,params.organizationId),inArray(schema.notificationOutbox.invoiceId,invoiceIds),eq(schema.notificationOutbox.notificationType,'RENT_REMINDER'),eq(schema.notificationOutbox.channel,params.channel)));
  const existingKeys=new Set(existingOutbox.map(row=>row.idempotencyKey));
  const propertyById=new Map(activeProperties.map(p=>[p.id,p]));const tenantById=new Map(tenants.map(t=>[t.id,t]));const prefs=new Map(users.map(u=>[u.id,u.notificationPrefs]));
  const paymentsByInvoice=new Map<number,typeof payments>();for(const payment of payments){const list=paymentsByInvoice.get(payment.invoiceId)??[];list.push(payment);paymentsByInvoice.set(payment.invoiceId,list);}
  const walletAvailable=wallet[0]?wallet[0].balancePaise-wallet[0].reservedBalancePaise:0n;
  const used=Number(usage[0]?.count??0)+Number(reservations[0]?.quantity??0);const bedCount=Number(beds[0]?.count??0);let chargeTotal=0n;let providerTotal=0n;let included=0;const previewRows:Array<{tenantId:number;invoiceId:number;channel:string;balanceDueRupees:string;ruleId:number|null;fundingSource:string;providerCostPaise:string;customerChargePaise:string;displayName:string;invoiceNumber:string;balanceDue:number;reminderKind:string;userId:number|null;propertyId:number}> = [];
  for(const invoice of invoices){const tenant=tenantById.get(invoice.tenantId);const property=propertyById.get(invoice.propertyId);if(!tenant||!property||tenant.status==='LEFT'||tenant.organizationId!==params.organizationId)continue;
    const reconciled=reconcileInvoiceWithPayments(invoice,paymentsByInvoice.get(invoice.id)??[],now.toISOString().slice(0,10));
    const kind=getRentReminderKind({dueDate:invoice.dueDate,asOfDate:now.toISOString().slice(0,10),balanceDue:reconciled.balanceDue,invoiceCreatedAt:invoice.createdAt,activatedAt:property.logbookActivatedAt!,automationActive:isLogbookAutomationActive(property)});if(!kind)continue;
    if(existingKeys.has(createReminderIdempotencyKey(invoice.id,kind,params.channel)))continue;
    const hasDestination=params.channel==='EMAIL'?Boolean(tenant.email?.trim()):Boolean(tenant.phone?.trim());if(!hasDestination)continue;
    const prefsRow=tenant.userId?prefs.get(tenant.userId):null;const allowed=isReminderConsentAllowed({channel:params.channel,emailConsent:tenant.emailNotificationConsent,emailConsentAt:tenant.emailNotificationConsentAt,emailOptOutAt:tenant.emailNotificationOptOutAt,whatsappConsent:tenant.whatsappNotificationConsent,whatsappConsentAt:tenant.whatsappNotificationConsentAt,whatsappOptOutAt:tenant.whatsappNotificationOptOutAt,rentRemindersEnabled:sanitizeNotificationPrefs(prefsRow).rentReminders});if(!allowed)continue;
    const reminderCategory=kind==='OVERDUE'?'RENT_OVERDUE_REMINDER':'RENT_DUE_REMINDER';
    const resolution=resolveNotificationPricing({rules:rules as NotificationPricingCandidate[],organizationId:params.organizationId,provider:params.channel==='EMAIL'?'RESEND':'META_WHATSAPP',channel:params.channel,messageCategory:reminderCategory,at:now});
    const decision=decideNotificationDispatch({resolution,channel:params.channel,messageCategory:reminderCategory,usedThisMonth:whatsappRoute==='OWNER_WABA'?0:used+previewRows.length,bedCount,availablePaise:MAX_PAise,whatsappRoute,envVerifiedAllowancePerMonth:whatsappRuntime.verifiedFreeAllowancePerMonth});if(!decision.allowed)throw new NotificationCampaignError(409,decision.reason,`Campaign pricing is blocked: ${decision.reason}.`);
    if(decision.customerChargePaise>0n&&!paidNotificationSubscriptionAllowed(decision,org[0],now))throw new NotificationCampaignError(409,'SUBSCRIPTION_REQUIRED','A paid subscription or active grace period is required for chargeable reminders.');
    chargeTotal+=decision.customerChargePaise;providerTotal+=decision.providerCostPaise;if(decision.customerChargePaise===0n)included++;
    previewRows.push({tenantId:tenant.id,invoiceId:invoice.id,channel:params.channel,balanceDueRupees:String(reconciled.balanceDue),ruleId:decision.pricingRuleId||null,fundingSource:decision.fundingSource,providerCostPaise:String(decision.providerCostPaise),customerChargePaise:String(decision.customerChargePaise),displayName:tenant.name,invoiceNumber:invoice.invoiceNumber,balanceDue:reconciled.balanceDue,reminderKind:kind,userId:tenant.userId,propertyId:property.id});
  }
  if(!previewRows.length)throw new NotificationCampaignError(409,'NO_ELIGIBLE_RECIPIENTS','No opted-in tenants have eligible reminders.');
  if(chargeTotal>(wallet[0]?.balancePaise??0n)-(wallet[0]?.reservedBalancePaise??0n))throw new NotificationCampaignError(409,'INSUFFICIENT_WALLET_BALANCE','Available wallet balance cannot cover this campaign estimate.');
  const hashRows=previewRows.map(({tenantId,invoiceId,channel,balanceDueRupees,ruleId,fundingSource,providerCostPaise,customerChargePaise})=>({tenantId,invoiceId,channel,amountPaise:balanceDueRupees,ruleId,fundingSource,providerCostPaise,customerChargePaise}));
  const snapshotHash=hashSnapshot(hashRows);const quoteExpiresAt=new Date(now.getTime()+10*60_000);
  const result=await db.transaction(async tx=>{
    const [existing]=await tx.select().from(schema.notificationCampaigns).where(and(eq(schema.notificationCampaigns.organizationId,params.organizationId),eq(schema.notificationCampaigns.idempotencyKey,key))).for('update').limit(1);
    if(existing){if(existing.recipientSnapshotHash!==snapshotHash)throw new NotificationCampaignError(409,'CAMPAIGN_IDEMPOTENCY_CONFLICT','Idempotency key is already used for a different recipient snapshot.');return existing;}
    const [campaign]=await tx.insert(schema.notificationCampaigns).values({organizationId:params.organizationId,createdByUserId:params.actorUserId,messageCategory:'RENT_REMINDER',channel:params.channel,status:'PREVIEWED',idempotencyKey:key,recipientSnapshotHash:snapshotHash,quoteExpiresAt,pricingSnapshotJson:{provider:params.channel==='EMAIL'?'RESEND':'META_WHATSAPP',channel:params.channel,messageCategory:'RENT_REMINDER',whatsappRoute,usageBaseline:whatsappRoute==='OWNER_WABA'?0:used,bedCount,rules:rules.map(r=>({id:r.id,organizationId:r.organizationId,unitCostPaise:String(r.unitCostPaise),customerChargePaise:String(r.customerChargePaise),includedAllowancePerMonth:r.includedAllowancePerMonth,freeQuotaPerBedPerMonth:r.freeQuotaPerBedPerMonth,overagePricingConfirmed:r.overagePricingConfirmed,effectiveFrom:r.effectiveFrom.toISOString()})),recipients:hashRows},recipientCount:previewRows.length,includedCount:included,customerChargePaise:chargeTotal,providerCostPaise:providerTotal,createdAt:now,updatedAt:now}).returning();
    if(!campaign)throw new Error('Campaign preview could not be saved.');
    if(previewRows.length)await tx.insert(schema.notificationCampaignRecipients).values(previewRows.map((r,i)=>({campaignId:campaign.id,tenantId:r.tenantId,invoiceId:r.invoiceId,channel:r.channel,pricingRuleId:r.ruleId,fundingSource:r.fundingSource,providerCostPaise:BigInt(r.providerCostPaise),customerChargePaise:BigInt(r.customerChargePaise),idempotencyKey:`campaign:${campaign.id}:${r.tenantId}:${r.invoiceId}:${r.channel.toLowerCase()}`,status:'PREVIEWED',createdAt:now,updatedAt:now})));
    return campaign;
  });
  return {campaign:{id:result.id,status:result.status,recipientCount:previewRows.length,includedCount:included,customerChargePaise:String(chargeTotal),providerCostPaise:String(providerTotal),availableBalancePaise:String(walletAvailable),projectedRemainingPaise:String(walletAvailable-chargeTotal),recipientSnapshotHash:snapshotHash,quoteExpiresAt},recipients:previewRows.map(({tenantId,invoiceId,channel,displayName,invoiceNumber,balanceDue})=>({tenantId,invoiceId,channel,tenantName:displayName,invoiceNumber,balanceDue}))};
}

export async function confirmRentReminderCampaign(params:{organizationId:number;actorUserId:number;campaignId:number;recipientSnapshotHash:string;now?:Date}){
  const now=params.now??new Date();
  return db.transaction(async tx=>{
    const [campaign]=await tx.select().from(schema.notificationCampaigns).where(and(eq(schema.notificationCampaigns.id,params.campaignId),eq(schema.notificationCampaigns.organizationId,params.organizationId))).for('update').limit(1);
    if(!campaign)throw new NotificationCampaignError(404,'CAMPAIGN_NOT_FOUND','Campaign not found.');
    if(campaign.status==='CONFIRMED'||campaign.status==='DISPATCHING'||campaign.status==='COMPLETED'||campaign.status==='PARTIAL')return{campaign,idempotentReplay:true};
    if(campaign.status!=='PREVIEWED'||campaign.quoteExpiresAt<=now||campaign.recipientSnapshotHash!==params.recipientSnapshotHash)throw new NotificationCampaignError(409,'CAMPAIGN_SNAPSHOT_EXPIRED','Campaign quote expired or recipient snapshot changed. Request a new preview.');
    const recipients=await tx.select({id:schema.notificationCampaignRecipients.id,tenantId:schema.notificationCampaignRecipients.tenantId,invoiceId:schema.notificationCampaignRecipients.invoiceId,channel:schema.notificationCampaignRecipients.channel,pricingRuleId:schema.notificationCampaignRecipients.pricingRuleId,fundingSource:schema.notificationCampaignRecipients.fundingSource,providerCostPaise:schema.notificationCampaignRecipients.providerCostPaise,customerChargePaise:schema.notificationCampaignRecipients.customerChargePaise,idempotencyKey:schema.notificationCampaignRecipients.idempotencyKey,tenantName:schema.tenants.name,tenantEmail:schema.tenants.email,tenantPhone:schema.tenants.phone,tenantStatus:schema.tenants.status,tenantUserId:schema.tenants.userId,tenantPropertyId:schema.tenants.propertyId,emailConsent:schema.tenants.emailNotificationConsent,emailConsentAt:schema.tenants.emailNotificationConsentAt,emailOptOutAt:schema.tenants.emailNotificationOptOutAt,whatsappConsent:schema.tenants.whatsappNotificationConsent,whatsappConsentAt:schema.tenants.whatsappNotificationConsentAt,whatsappOptOutAt:schema.tenants.whatsappNotificationOptOutAt,invoiceNumber:schema.invoices.invoiceNumber,dueDate:schema.invoices.dueDate,invoiceAmount:schema.invoices.amount,invoiceCreatedAt:schema.invoices.createdAt,invoiceSource:schema.invoices.source,propertyLogbookActivatedAt:schema.properties.logbookActivatedAt,propertyAutomationEnabled:schema.properties.automationEnabled,propertyDeletedAt:schema.properties.deletedAt})
      .from(schema.notificationCampaignRecipients).innerJoin(schema.tenants,eq(schema.notificationCampaignRecipients.tenantId,schema.tenants.id)).innerJoin(schema.invoices,eq(schema.notificationCampaignRecipients.invoiceId,schema.invoices.id)).innerJoin(schema.properties,eq(schema.invoices.propertyId,schema.properties.id)).where(eq(schema.notificationCampaignRecipients.campaignId,campaign.id)).for('update');
    if(recipients.length!==campaign.recipientCount||recipients.some(r=>r.tenantStatus==='LEFT'||r.invoiceSource!=='NORMAL'||r.propertyDeletedAt||r.propertyAutomationEnabled!==true||!r.propertyLogbookActivatedAt||(campaign.channel==='EMAIL'?!r.tenantEmail?.trim():!r.tenantPhone?.trim())))throw new NotificationCampaignError(409,'CAMPAIGN_RECIPIENTS_CHANGED','One or more campaign recipients are no longer eligible. Request a new preview.');
    const ruleIds=[...new Set(recipients.map(r=>r.pricingRuleId).filter((id):id is number=>id!==null))];
    const rules=ruleIds.length?await tx.select().from(schema.notificationPricingRules).where(and(inArray(schema.notificationPricingRules.id,ruleIds),eq(schema.notificationPricingRules.isActive,true))):[];
    const ruleById=new Map(rules.map(rule=>[rule.id,rule]));
    const userIds=[...new Set(recipients.map(r=>r.tenantUserId).filter((id):id is number=>id!==null))];
    const userPreferences=userIds.length?await tx.select({id:schema.users.id,notificationPrefs:schema.users.notificationPrefs}).from(schema.users).where(and(eq(schema.users.organizationId,params.organizationId),inArray(schema.users.id,userIds))):[];
    const preferencesByUser=new Map(userPreferences.map(user=>[user.id,user.notificationPrefs]));
    const approvedPayments=recipients.length?await tx.select().from(schema.payments).where(and(eq(schema.payments.organizationId,params.organizationId),inArray(schema.payments.invoiceId,recipients.map(r=>r.invoiceId)),eq(schema.payments.approvalStatus,'APPROVED'))):[];
    const paymentsByInvoice=new Map<number,typeof approvedPayments>();for(const payment of approvedPayments){const list=paymentsByInvoice.get(payment.invoiceId)??[];list.push(payment);paymentsByInvoice.set(payment.invoiceId,list);}
    const invoiceRows=await tx.select().from(schema.invoices).where(and(eq(schema.invoices.organizationId,params.organizationId),inArray(schema.invoices.id,recipients.map(r=>r.invoiceId))));
    const expectedRows=(campaign.pricingSnapshotJson.recipients as Array<{tenantId:number;invoiceId:number;channel:string;amountPaise:string;ruleId:number|null;fundingSource:string;providerCostPaise:string;customerChargePaise:string}>|undefined)??[];
    const whatsappRuntime = resolveWhatsAppBillingConfig();
    const [orgWhatsappNow] = await tx.select({status:schema.organizationWhatsappConfigs.status,usePlatformFallback:schema.organizationWhatsappConfigs.usePlatformFallback}).from(schema.organizationWhatsappConfigs).where(eq(schema.organizationWhatsappConfigs.organizationId,params.organizationId)).limit(1);
    const currentRoute = resolveWhatsAppSendingRoute({ orgConfig: orgWhatsappNow ?? null, platformFallbackAvailable: whatsappRuntime.platformFallbackAvailable });
    if (currentRoute === 'UNAVAILABLE') throw new NotificationCampaignError(409, 'WHATSAPP_NOT_CONNECTED', 'WhatsApp is no longer connected for this organization.');
    const snapshotRoute = campaign.pricingSnapshotJson?.whatsappRoute;
    if (typeof snapshotRoute === 'string' && snapshotRoute !== currentRoute) {
      throw new NotificationCampaignError(409, 'CAMPAIGN_PRICE_CHANGED', 'WhatsApp sending route changed after preview. Request a new preview.');
    }
    const baselineUsage=Number(campaign.pricingSnapshotJson.usageBaseline??-1);const monthStart=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1));
    if (currentRoute !== 'OWNER_WABA') {
      const usageNow=await tx.select({count:sql<number>`coalesce(sum(${schema.notificationUsageLedger.unitQuantity}),0)::int`}).from(schema.notificationUsageLedger).where(and(eq(schema.notificationUsageLedger.organizationId,params.organizationId),eq(schema.notificationUsageLedger.channel,campaign.channel),inArray(schema.notificationUsageLedger.messageCategory,['RENT_DUE_REMINDER','RENT_OVERDUE_REMINDER','RENT_REMINDER']),gte(schema.notificationUsageLedger.recordedAt,monthStart),sql`${schema.notificationUsageLedger.billingStatus} <> 'WAIVED'`,sql`${schema.notificationUsageLedger.fundingSource} <> 'FREE'`));
      const reservationsNow=await tx.select({quantity:count()}).from(schema.notificationDeliveryReservations).innerJoin(schema.notificationOutbox,eq(schema.notificationDeliveryReservations.outboxId,schema.notificationOutbox.id)).leftJoin(schema.notificationUsageLedger,eq(schema.notificationDeliveryReservations.outboxId,schema.notificationUsageLedger.outboxId)).where(and(eq(schema.notificationDeliveryReservations.organizationId,params.organizationId),eq(schema.notificationOutbox.channel,campaign.channel),eq(schema.notificationOutbox.notificationType,'RENT_REMINDER'),inArray(schema.notificationDeliveryReservations.status,['RESERVED','UNKNOWN']),sql`${schema.notificationDeliveryReservations.fundingSource} <> 'FREE'`,gte(schema.notificationDeliveryReservations.createdAt,monthStart),isNull(schema.notificationUsageLedger.id)));
      if(Number(usageNow[0]?.count??0)+Number(reservationsNow[0]?.quantity??0)!==baselineUsage)throw new NotificationCampaignError(409,'CAMPAIGN_ALLOWANCE_CHANGED','Notification usage changed after preview. Request a new estimate.');
    }
    const expectedBalance=new Map(expectedRows.map(r=>[r.invoiceId,r.amountPaise]));
    const currentBalance=new Map(invoiceRows.map(invoice=>[invoice.id,String(reconcileInvoiceWithPayments(invoice,paymentsByInvoice.get(invoice.id)??[],now.toISOString().slice(0,10)).balanceDue)]));
    const confirmedHash=hashSnapshot(recipients.map(r=>({tenantId:r.tenantId,invoiceId:r.invoiceId,channel:r.channel,amountPaise:currentBalance.get(r.invoiceId)??'0',ruleId:r.pricingRuleId,fundingSource:r.fundingSource,providerCostPaise:String(r.providerCostPaise),customerChargePaise:String(r.customerChargePaise)})));
    if(confirmedHash!==campaign.recipientSnapshotHash||recipients.some(r=>!expectedBalance.has(r.invoiceId)||expectedBalance.get(r.invoiceId)!==currentBalance.get(r.invoiceId)))throw new NotificationCampaignError(409,'CAMPAIGN_SNAPSHOT_CHANGED','Invoice balances or campaign recipients changed after preview. Request a new preview.');
    let ownerCharge=0n;
    for(const recipient of recipients){
      const consent=isReminderConsentAllowed({channel:recipient.channel as 'EMAIL'|'WHATSAPP',emailConsent:recipient.emailConsent,emailConsentAt:recipient.emailConsentAt,emailOptOutAt:recipient.emailOptOutAt,whatsappConsent:recipient.whatsappConsent,whatsappConsentAt:recipient.whatsappConsentAt,whatsappOptOutAt:recipient.whatsappOptOutAt,rentRemindersEnabled:sanitizeNotificationPrefs(recipient.tenantUserId?preferencesByUser.get(recipient.tenantUserId):null).rentReminders});
      if(!consent||!currentBalance.get(recipient.invoiceId)||BigInt(currentBalance.get(recipient.invoiceId)!)<=0n)throw new NotificationCampaignError(409,'CAMPAIGN_CONSENT_CHANGED','A recipient no longer has valid consent or an outstanding invoice. Request a new preview.');
      if(recipient.fundingSource==='OWNER')ownerCharge+=recipient.customerChargePaise;
      if(recipient.pricingRuleId!==null){const rule=ruleById.get(recipient.pricingRuleId);if(!rule||rule.organizationId!==null&&rule.organizationId!==params.organizationId||rule.channel!==campaign.channel||!['RENT_DUE_REMINDER','RENT_OVERDUE_REMINDER','RENT_REMINDER'].includes(rule.messageCategory)||rule.effectiveFrom>now||rule.customerChargePaise!==recipient.customerChargePaise||rule.unitCostPaise!==recipient.providerCostPaise)throw new NotificationCampaignError(409,'CAMPAIGN_PRICE_CHANGED','Notification pricing changed after preview. Request a new estimate.');}
    }
    const [wallet]=await tx.select().from(schema.ownerWallets).where(eq(schema.ownerWallets.organizationId,params.organizationId)).for('update').limit(1);
    if(ownerCharge>0n&&(!wallet||wallet.status!=='ACTIVE'||wallet.balancePaise-wallet.reservedBalancePaise<ownerCharge))throw new NotificationCampaignError(409,'INSUFFICIENT_WALLET_BALANCE','Available wallet balance cannot cover this campaign.');
    const [org]=await tx.select().from(schema.organizations).where(eq(schema.organizations.id,params.organizationId)).limit(1);
    if(ownerCharge>0n&&!paidNotificationSubscriptionAllowed({allowed:true,fundingSource:'OWNER',pricingRuleId:0,providerCostPaise:0n,customerChargePaise:ownerCharge,billingStatus:'DEDUCTED'},org??null,now))throw new NotificationCampaignError(409,'SUBSCRIPTION_REQUIRED','A paid subscription or active grace period is required for chargeable reminders.');
    const walletId=ownerCharge>0n?wallet!.id:null;
    if(wallet&&ownerCharge>0n)await tx.update(schema.ownerWallets).set({reservedBalancePaise:wallet.reservedBalancePaise+ownerCharge,updatedAt:now}).where(eq(schema.ownerWallets.id,wallet.id));
    const todayIst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    for(const recipient of recipients){
      const kind=recipient.dueDate>todayIst?'BEFORE_DUE':'OVERDUE';
      const idempotencyKey=createReminderIdempotencyKey(recipient.invoiceId,kind,campaign.channel as 'EMAIL'|'WHATSAPP');
      const [outbox]=await tx.insert(schema.notificationOutbox).values({organizationId:params.organizationId,propertyId:recipient.tenantPropertyId,tenantId:recipient.tenantId,userId:recipient.tenantUserId,invoiceId:recipient.invoiceId,channel:campaign.channel,notificationType:'RENT_REMINDER',idempotencyKey,payload:{invoiceId:recipient.invoiceId,reminderKind:kind},...(campaign.channel==='EMAIL'&&recipient.tenantEmail?.trim()?{payloadJson:{recipient:recipient.tenantEmail.trim().toLowerCase()}}:{}),status:'PENDING',attemptCount:0,nextAttemptAt:now,createdAt:now,updatedAt:now}).onConflictDoNothing({target:[schema.notificationOutbox.organizationId,schema.notificationOutbox.idempotencyKey]}).returning({id:schema.notificationOutbox.id});
      if(!outbox)throw new NotificationCampaignError(409,'REMINDER_ALREADY_QUEUED','A matching reminder is already queued. Request a new preview.');
      if(recipient.customerChargePaise>0n){
        await tx.insert(schema.walletTransactions).values({walletId:wallet!.id,organizationId:params.organizationId,transactionType:'RESERVATION',direction:'DEBIT',amountPaise:recipient.customerChargePaise,balanceAfterPaise:wallet!.balancePaise,reason:`Reserved for notification campaign ${campaign.id}`,usageLedgerId:null,idempotencyKey:`notification:${outbox.id}:reserve`,actorUserId:params.actorUserId,createdAt:now}).onConflictDoNothing({target:[schema.walletTransactions.organizationId,schema.walletTransactions.idempotencyKey]});
      }
      await tx.insert(schema.notificationDeliveryReservations).values({organizationId:params.organizationId,outboxId:outbox.id,walletId,pricingRuleId:recipient.pricingRuleId,fundingSource:recipient.fundingSource,providerCostPaise:recipient.providerCostPaise,customerChargePaise:recipient.customerChargePaise,status:'RESERVED',idempotencyKey:`notification:${outbox.id}:reservation`,reason:`Campaign ${campaign.id}`,createdAt:now,updatedAt:now}).onConflictDoNothing({target:schema.notificationDeliveryReservations.outboxId});
      await tx.update(schema.notificationCampaignRecipients).set({outboxId:outbox.id,status:'QUEUED',updatedAt:now}).where(eq(schema.notificationCampaignRecipients.id,recipient.id));
    }
    const [confirmed]=await tx.update(schema.notificationCampaigns).set({status:'CONFIRMED',confirmedByUserId:params.actorUserId,confirmedAt:now,updatedAt:now}).where(eq(schema.notificationCampaigns.id,campaign.id)).returning();
    return{campaign:confirmed,idempotentReplay:false};
  });
}

const MAX_PAise=9_223_372_036_854_775_807n;
