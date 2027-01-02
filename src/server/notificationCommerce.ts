import { and, count, eq, gte, inArray, isNull, lt, lte, notInArray, or, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { classifyNotificationCategory, decideNotificationDispatch, getCandidatePricingCategories, isChargeableHostelCategory, paidNotificationSubscriptionAllowed, resolveNotificationPricing, type DispatchDecision, type NotificationPricingCandidate } from './notificationCommercePolicy.ts';
import { isEmailChannelAllowedForCategory } from './notificationPolicy.ts';
import {
  FREE_QUOTA_EXHAUSTED_MESSAGE,
  getMonthlyQuotaWindow,
  resolveWhatsAppBillingConfig,
  resolveWhatsAppSendingRoute,
  resolveWhatsAppTrialCredits,
  resolveWhatsAppUnitPricePaise,
} from './whatsappBillingConfig.ts';

export const NON_FREE_QUOTA_WHATSAPP_CATEGORIES = ['SUBSCRIPTION_ALERT', 'AUTH_OTP'] as const;

export type UsageQueryRunner = Pick<typeof db, 'select'>;

/**
 * Counts an organization's WhatsApp sends and active in-flight reservations
 * within the current Asia/Kolkata calendar month [monthStart, nextResetAt),
 * excluding platform-funded SUBSCRIPTION_ALERT, AUTH_OTP, and WAIVED rows.
 */
export async function countOrgWhatsAppMonthlyUsage(
  runner: UsageQueryRunner,
  organizationId: number,
  at: Date = new Date(),
  options: { excludeOutboxId?: number } = {}
): Promise<number> {
  const { monthStart, nextResetAt } = getMonthlyQuotaWindow(at);
  const reservationConditions = [
    eq(schema.notificationDeliveryReservations.organizationId, organizationId),
    eq(schema.notificationOutbox.channel, 'WHATSAPP'),
    notInArray(schema.notificationOutbox.notificationType, [...NON_FREE_QUOTA_WHATSAPP_CATEGORIES]),
    inArray(schema.notificationDeliveryReservations.status, ['RESERVED', 'UNKNOWN']),
    gte(schema.notificationDeliveryReservations.createdAt, monthStart),
    lt(schema.notificationDeliveryReservations.createdAt, nextResetAt),
    isNull(schema.notificationUsageLedger.id),
  ];
  if (options.excludeOutboxId !== undefined) {
    reservationConditions.push(
      sql`${schema.notificationDeliveryReservations.outboxId} <> ${options.excludeOutboxId}`
    );
  }

  const [usageRows, reservationRows] = await Promise.all([
    runner
      .select({
        quantity: sql<number>`coalesce(sum(${schema.notificationUsageLedger.unitQuantity}),0)::int`,
      })
      .from(schema.notificationUsageLedger)
      .where(
        and(
          eq(schema.notificationUsageLedger.organizationId, organizationId),
          eq(schema.notificationUsageLedger.channel, 'WHATSAPP'),
          notInArray(schema.notificationUsageLedger.messageCategory, [...NON_FREE_QUOTA_WHATSAPP_CATEGORIES]),
          gte(schema.notificationUsageLedger.recordedAt, monthStart),
          lt(schema.notificationUsageLedger.recordedAt, nextResetAt),
          sql`${schema.notificationUsageLedger.billingStatus} <> 'WAIVED'`
        )
      ),
    runner
      .select({ quantity: count() })
      .from(schema.notificationDeliveryReservations)
      .innerJoin(
        schema.notificationOutbox,
        eq(schema.notificationDeliveryReservations.outboxId, schema.notificationOutbox.id)
      )
      .leftJoin(
        schema.notificationUsageLedger,
        eq(schema.notificationDeliveryReservations.outboxId, schema.notificationUsageLedger.outboxId)
      )
      .where(and(...reservationConditions)),
  ]);

  return Number(usageRows[0]?.quantity ?? 0) + Number(reservationRows[0]?.quantity ?? 0);
}

export type CommerceTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type CommerceOutbox = { id:number;organizationId:number;channel:string;idempotencyKey:string;notificationType:string;payload:{reminderKind?:string}|null;attemptCount:number;status:string;updatedAt:Date };

async function syncCampaignOutcomeTx(tx:CommerceTx,item:CommerceOutbox,recipientStatus:'QUEUED'|'SENT'|'FAILED'|'UNKNOWN'|'SKIPPED',at:Date){
  const [recipient]=await tx.select().from(schema.notificationCampaignRecipients).where(eq(schema.notificationCampaignRecipients.outboxId,item.id)).for('update').limit(1);
  if(!recipient)return;
  const [campaignOwner]=await tx.select({organizationId:schema.notificationCampaigns.organizationId}).from(schema.notificationCampaigns).where(eq(schema.notificationCampaigns.id,recipient.campaignId)).limit(1);
  if(campaignOwner?.organizationId!==item.organizationId)return;
  await tx.update(schema.notificationCampaignRecipients).set({status:recipientStatus,updatedAt:at}).where(eq(schema.notificationCampaignRecipients.id,recipient.id));
  const rows=await tx.select({status:schema.notificationCampaignRecipients.status,charge:schema.notificationCampaignRecipients.customerChargePaise}).from(schema.notificationCampaignRecipients).where(eq(schema.notificationCampaignRecipients.campaignId,recipient.campaignId));
  const terminal=rows.every(r=>['SENT','FAILED','SKIPPED'].includes(r.status));
  const allSent=terminal&&rows.every(r=>r.status==='SENT');
  const captured=rows.filter(r=>r.status==='SENT').reduce((sum,r)=>sum+r.charge,0n);
  const released=rows.filter(r=>r.status==='FAILED'||r.status==='SKIPPED').reduce((sum,r)=>sum+r.charge,0n);
  await tx.update(schema.notificationCampaigns).set({status:terminal?(allSent?'COMPLETED':'PARTIAL'):'DISPATCHING',capturedChargePaise:captured,releasedChargePaise:released,updatedAt:at}).where(and(eq(schema.notificationCampaigns.id,recipient.campaignId),eq(schema.notificationCampaigns.organizationId,item.organizationId)));
}

function categoryOf(item:CommerceOutbox){return classifyNotificationCategory({notificationType:item.notificationType,payload:item.payload});}
function providerOf(channel:string){return channel==='EMAIL'?'RESEND':channel==='WHATSAPP'?'META_WHATSAPP':channel==='IN_APP'?'IN_APP':null;}
function billingStatus(decision:Extract<DispatchDecision,{allowed:true}>){return decision.billingStatus;}

async function lockWallet(tx:CommerceTx,organizationId:number,now:Date){
  await tx.insert(schema.ownerWallets).values({organizationId,updatedAt:now}).onConflictDoNothing({target:schema.ownerWallets.organizationId});
  const [wallet]=await tx.select().from(schema.ownerWallets).where(eq(schema.ownerWallets.organizationId,organizationId)).for('update').limit(1);
  return wallet??null;
}

export async function grantSignupWhatsAppTrialCreditIfEligibleTx(
  tx: CommerceTx,
  organizationId: number,
  now: Date = new Date(),
  env: NodeJS.ProcessEnv = process.env
): Promise<boolean> {
  const trialCredits = resolveWhatsAppTrialCredits(env);
  if (trialCredits <= 0) return false;
  const wallet = await lockWallet(tx, organizationId, now);
  if (!wallet) return false;
  const idempotencyKey = `whatsapp:signup_trial:${organizationId}`;
  const [existing] = await tx
    .select({ id: schema.walletTransactions.id })
    .from(schema.walletTransactions)
    .where(
      and(
        eq(schema.walletTransactions.organizationId, organizationId),
        eq(schema.walletTransactions.idempotencyKey, idempotencyKey)
      )
    )
    .limit(1);
  if (existing) return false;
  const amountPaise = BigInt(trialCredits) * BigInt(resolveWhatsAppUnitPricePaise(env));
  if (amountPaise <= 0n) return false;
  const nextBalance = wallet.balancePaise + amountPaise;
  await tx
    .update(schema.ownerWallets)
    .set({ balancePaise: nextBalance, updatedAt: now })
    .where(eq(schema.ownerWallets.id, wallet.id));
  await tx
    .insert(schema.walletTransactions)
    .values({
      walletId: wallet.id,
      organizationId,
      transactionType: 'TOP_UP_CREDIT',
      direction: 'CREDIT',
      amountPaise,
      balanceAfterPaise: nextBalance,
      reason: `Signup WhatsApp trial credits (${trialCredits} messages)`,
      usageLedgerId: null,
      idempotencyKey,
      actorUserId: null,
      createdAt: now,
    })
    .onConflictDoNothing({
      target: [schema.walletTransactions.organizationId, schema.walletTransactions.idempotencyKey],
    });
  return true;
}

async function createUsage(tx:CommerceTx,item:CommerceOutbox,decision:Extract<DispatchDecision,{allowed:true}>,deliveryState:string,now:Date,billingOverride?:'RECORDED'|'FREE_QUOTA'){
  const provider=providerOf(item.channel);if(!provider)throw new Error('Unsupported notification provider/channel.');
  const [existing]=await tx.select().from(schema.notificationUsageLedger).where(eq(schema.notificationUsageLedger.outboxId,item.id)).for('update').limit(1);
  if(existing){
    // Preserve the first immutable pricing decision; retries may update state,
    // but never rewrite the historical provider/customer amounts or rule.
    const [updated]=await tx.update(schema.notificationUsageLedger).set({deliveryState,billingStatus:billingOverride??billingStatus(decision),retryCount:Math.max(0,item.attemptCount-1)}).where(eq(schema.notificationUsageLedger.id,existing.id)).returning();
    return updated;
  }
  const [inserted]=await tx.insert(schema.notificationUsageLedger).values({organizationId:item.organizationId,outboxId:item.id,pricingRuleId:decision.pricingRuleId||null,channel:item.channel,provider,messageCategory:categoryOf(item),fundingSource:decision.fundingSource,unitQuantity:1,providerCostPaise:decision.providerCostPaise,customerChargePaise:decision.customerChargePaise,deliveryState,retryCount:Math.max(0,item.attemptCount-1),billingStatus:billingOverride??billingStatus(decision),idempotencyKey:`notification:${item.id}:usage`,recordedAt:now}).onConflictDoNothing({target:schema.notificationUsageLedger.idempotencyKey}).returning();
  return inserted??null;
}

export async function captureReservation(tx:CommerceTx,item:CommerceOutbox,at:Date){
  const [reservation]=await tx.select().from(schema.notificationDeliveryReservations).where(and(eq(schema.notificationDeliveryReservations.outboxId,item.id),eq(schema.notificationDeliveryReservations.organizationId,item.organizationId))).for('update').limit(1);
  if(!reservation||reservation.status==='CAPTURED'||reservation.status==='RELEASED')return reservation;
  const [priorCapture]=await tx.select().from(schema.walletTransactions).where(and(eq(schema.walletTransactions.organizationId,item.organizationId),eq(schema.walletTransactions.idempotencyKey,`notification:${item.id}:capture`))).for('update').limit(1);
  if(priorCapture){
    await tx.update(schema.notificationDeliveryReservations).set({status:'UNKNOWN',reason:priorCapture.amountPaise===reservation.customerChargePaise?'Capture transaction exists while reservation is not finalized; investigate wallet hold reconciliation.':'Capture transaction amount conflicts with the reservation snapshot; manual investigation required.',updatedAt:at}).where(eq(schema.notificationDeliveryReservations.id,reservation.id));
    return reservation;
  }
  let usage=await tx.select().from(schema.notificationUsageLedger).where(eq(schema.notificationUsageLedger.outboxId,item.id)).for('update').limit(1).then(rows=>rows[0]??null);
  // A late delivery callback may follow a confirmed-failure release, which
  // waived the provisional usage row. Restore the immutable reservation
  // snapshot before capturing so the ledger and wallet agree on the charge.
  if(usage){
    await tx.update(schema.notificationUsageLedger).set({
      providerCostPaise:reservation.providerCostPaise,
      customerChargePaise:reservation.customerChargePaise,
      pricingRuleId:reservation.pricingRuleId,
      fundingSource:reservation.fundingSource,
      deliveryState:'DELIVERED',
      billingStatus:reservation.fundingSource==='OWNER'&&reservation.customerChargePaise>0n?'RECORDED':reservation.fundingSource==='PLATFORM'?'PLATFORM_FUNDED':'FREE_QUOTA',
    }).where(eq(schema.notificationUsageLedger.id,usage.id));
  }
  if(!usage){
    const synthetic:Extract<DispatchDecision,{allowed:true}>={allowed:true,fundingSource:reservation.fundingSource as 'PLATFORM'|'OWNER'|'FREE',pricingRuleId:reservation.pricingRuleId??0,providerCostPaise:reservation.providerCostPaise,customerChargePaise:reservation.customerChargePaise,billingStatus:reservation.fundingSource==='OWNER'&&reservation.customerChargePaise>0n?'DEDUCTED':reservation.fundingSource==='PLATFORM'?'PLATFORM_FUNDED':'FREE_QUOTA'};
    usage=await createUsage(tx,item,synthetic,'DELIVERED',at);
  }
  if(reservation.fundingSource==='OWNER'&&reservation.customerChargePaise>0n&&reservation.walletId){
    const [wallet]=await tx.select().from(schema.ownerWallets).where(and(eq(schema.ownerWallets.id,reservation.walletId),eq(schema.ownerWallets.organizationId,item.organizationId))).for('update').limit(1);
    if(!wallet||wallet.balancePaise<reservation.customerChargePaise||wallet.reservedBalancePaise<reservation.customerChargePaise){
      if(usage)await tx.update(schema.notificationUsageLedger).set({billingStatus:'INSUFFICIENT_BALANCE'}).where(eq(schema.notificationUsageLedger.id,usage.id));
      await tx.update(schema.notificationDeliveryReservations).set({status:'UNKNOWN',reason:'Delivered, but reserved balance could not be captured; manual reconciliation required.',updatedAt:at}).where(eq(schema.notificationDeliveryReservations.id,reservation.id));
      return reservation;
    }
    const balance=wallet.balancePaise-reservation.customerChargePaise;const reserved=wallet.reservedBalancePaise-reservation.customerChargePaise;
    await tx.update(schema.ownerWallets).set({balancePaise:balance,reservedBalancePaise:reserved,updatedAt:at}).where(eq(schema.ownerWallets.id,wallet.id));
    await tx.insert(schema.walletTransactions).values({walletId:wallet.id,organizationId:item.organizationId,transactionType:'USAGE_DEDUCTION',direction:'DEBIT',amountPaise:reservation.customerChargePaise,balanceAfterPaise:balance,reason:`Notification usage ${item.idempotencyKey}`,usageLedgerId:usage?.id??null,idempotencyKey:`notification:${item.id}:capture`,actorUserId:null,createdAt:at}).onConflictDoNothing({target:[schema.walletTransactions.organizationId,schema.walletTransactions.idempotencyKey]});
    if(usage)await tx.update(schema.notificationUsageLedger).set({billingStatus:'DEDUCTED',deliveryState:'DELIVERED'}).where(eq(schema.notificationUsageLedger.id,usage.id));
  } else if(usage){
    await tx.update(schema.notificationUsageLedger).set({deliveryState:'DELIVERED',billingStatus:reservation.fundingSource==='PLATFORM'?'PLATFORM_FUNDED':'FREE_QUOTA'}).where(eq(schema.notificationUsageLedger.id,usage.id));
  }
  await tx.update(schema.notificationDeliveryReservations).set({status:'CAPTURED',updatedAt:at,resolvedAt:at}).where(eq(schema.notificationDeliveryReservations.id,reservation.id));
  return reservation;
}

export async function releaseReservation(tx:CommerceTx,item:CommerceOutbox,reason:string,at:Date){
  const [reservation]=await tx.select().from(schema.notificationDeliveryReservations).where(and(eq(schema.notificationDeliveryReservations.outboxId,item.id),eq(schema.notificationDeliveryReservations.organizationId,item.organizationId))).for('update').limit(1);
  if(!reservation||reservation.status==='RELEASED'||reservation.status==='CAPTURED')return;
  const [priorRelease]=await tx.select().from(schema.walletTransactions).where(and(eq(schema.walletTransactions.organizationId,item.organizationId),eq(schema.walletTransactions.idempotencyKey,`notification:${item.id}:release`))).for('update').limit(1);
  if(priorRelease){
    await tx.update(schema.notificationDeliveryReservations).set({status:'UNKNOWN',reason:priorRelease.amountPaise===reservation.customerChargePaise?'Release transaction exists while reservation is not finalized; investigate wallet hold reconciliation.':'Release transaction amount conflicts with the reservation snapshot; manual investigation required.',updatedAt:at}).where(eq(schema.notificationDeliveryReservations.id,reservation.id));
    return;
  }
  if(reservation.fundingSource==='OWNER'&&reservation.customerChargePaise>0n&&reservation.walletId){
    const [wallet]=await tx.select().from(schema.ownerWallets).where(and(eq(schema.ownerWallets.id,reservation.walletId),eq(schema.ownerWallets.organizationId,item.organizationId))).for('update').limit(1);
    if(!wallet||wallet.reservedBalancePaise<reservation.customerChargePaise)throw new Error('Wallet reservation reconciliation failed.');
    await tx.update(schema.ownerWallets).set({reservedBalancePaise:wallet.reservedBalancePaise-reservation.customerChargePaise,updatedAt:at}).where(eq(schema.ownerWallets.id,wallet.id));
    await tx.insert(schema.walletTransactions).values({walletId:wallet.id,organizationId:item.organizationId,transactionType:'RESERVATION_RELEASE',direction:'CREDIT',amountPaise:reservation.customerChargePaise,balanceAfterPaise:wallet.balancePaise,reason,usageLedgerId:null,idempotencyKey:`notification:${item.id}:release`,actorUserId:null,createdAt:at}).onConflictDoNothing({target:[schema.walletTransactions.organizationId,schema.walletTransactions.idempotencyKey]});
  }
  await tx.update(schema.notificationDeliveryReservations).set({status:'RELEASED',reason,updatedAt:at,resolvedAt:at}).where(eq(schema.notificationDeliveryReservations.id,reservation.id));
  await tx.update(schema.notificationUsageLedger).set({deliveryState:'FAILED',billingStatus:'WAIVED',customerChargePaise:0n}).where(eq(schema.notificationUsageLedger.outboxId,item.id));
}

export async function prepareNotificationDispatchTx(tx:CommerceTx,item:CommerceOutbox,at:Date):Promise<DispatchDecision|null>{
  const [lockedOutbox]=await tx.select().from(schema.notificationOutbox).where(and(eq(schema.notificationOutbox.id,item.id),eq(schema.notificationOutbox.organizationId,item.organizationId),eq(schema.notificationOutbox.idempotencyKey,item.idempotencyKey),eq(schema.notificationOutbox.status,'PROCESSING'),eq(schema.notificationOutbox.updatedAt,item.updatedAt))).for('update').limit(1);
  if(!lockedOutbox)return null;
  const [existing]=await tx.select().from(schema.notificationDeliveryReservations).where(and(eq(schema.notificationDeliveryReservations.outboxId,item.id),eq(schema.notificationDeliveryReservations.organizationId,item.organizationId))).for('update').limit(1);
  // Do not redispatch after an ambiguous provider result. Reconciliation or a
  // correlated provider callback must resolve the original attempt first.
  if(existing?.status==='UNKNOWN'){
    await tx.update(schema.notificationOutbox).set({status:'UNKNOWN',lastError:'Delivery remains unresolved; automatic retry is suppressed.',updatedAt:at}).where(and(eq(schema.notificationOutbox.id,item.id),eq(schema.notificationOutbox.organizationId,item.organizationId),eq(schema.notificationOutbox.status,'PROCESSING')));
    return null;
  }
  if(existing?.status==='RELEASED'||existing?.status==='CAPTURED'){
    const [finalized]=await tx.update(schema.notificationOutbox).set({status:existing.status==='CAPTURED'?'SENT':'FAILED',lastError:'A finalized reservation prevents another provider attempt.',updatedAt:at}).where(and(eq(schema.notificationOutbox.id,item.id),eq(schema.notificationOutbox.organizationId,item.organizationId),eq(schema.notificationOutbox.status,'PROCESSING'))).returning({id:schema.notificationOutbox.id});
    if(finalized)await syncCampaignOutcomeTx(tx,item,existing.status==='CAPTURED'?'SENT':'FAILED',at);
    return null;
  }
  if(existing?.status==='RESERVED'){
    const allowed:Extract<DispatchDecision,{allowed:true}>={allowed:true,fundingSource:existing.fundingSource as 'PLATFORM'|'OWNER'|'FREE',pricingRuleId:existing.pricingRuleId??0,providerCostPaise:existing.providerCostPaise,customerChargePaise:existing.customerChargePaise,billingStatus:existing.customerChargePaise>0n?'DEDUCTED':existing.fundingSource==='PLATFORM'?'PLATFORM_FUNDED':'FREE_QUOTA'};
    const [fenced]=await tx.update(schema.notificationOutbox).set({status:'UNKNOWN',updatedAt:at}).where(and(eq(schema.notificationOutbox.id,item.id),eq(schema.notificationOutbox.status,'PROCESSING'),eq(schema.notificationOutbox.updatedAt,item.updatedAt))).returning({id:schema.notificationOutbox.id});return fenced?allowed:null;
  }
  const provider=providerOf(item.channel);const category=categoryOf(item);
  if (!isEmailChannelAllowedForCategory(item.channel, category)) {
    const [skipped]=await tx.update(schema.notificationOutbox).set({status:'SKIPPED',lastError:'Email delivery is reserved for essential authentication, invitation, password-reset, and subscription alerts.',updatedAt:at}).where(and(eq(schema.notificationOutbox.id,item.id),eq(schema.notificationOutbox.organizationId,item.organizationId),eq(schema.notificationOutbox.status,'PROCESSING'),eq(schema.notificationOutbox.updatedAt,item.updatedAt))).returning({id:schema.notificationOutbox.id});
    if(skipped)await finalizeNotificationOutcomeTx(tx,item,'SKIPPED',undefined,at);
    return null;
  }
  const candidateCategories=getCandidatePricingCategories(category);
  const usageCategories = isChargeableHostelCategory(item.channel, category)
    ? ['RENT_DUE_REMINDER', 'RENT_OVERDUE_REMINDER', 'RENT_REMINDER']
    : candidateCategories;
  let reason:string|undefined;
  const whatsappRuntime = resolveWhatsAppBillingConfig();
  const isSubscriptionAlert = category === 'SUBSCRIPTION_ALERT';
  const whatsappRoute = item.channel === 'WHATSAPP'
    ? (isSubscriptionAlert
        ? 'PLATFORM_FALLBACK'
        : resolveWhatsAppSendingRoute({ platformFallbackAvailable: whatsappRuntime.platformFallbackAvailable }))
    : undefined;
  const rules=provider&&whatsappRoute!=='UNAVAILABLE'?await tx.select().from(schema.notificationPricingRules).where(and(eq(schema.notificationPricingRules.provider,provider),eq(schema.notificationPricingRules.channel,item.channel),inArray(schema.notificationPricingRules.messageCategory,candidateCategories),eq(schema.notificationPricingRules.isActive,true),lte(schema.notificationPricingRules.effectiveFrom,at),or(eq(schema.notificationPricingRules.organizationId,item.organizationId),isNull(schema.notificationPricingRules.organizationId)))):[];
  const resolution=resolveNotificationPricing({rules:rules as NotificationPricingCandidate[],organizationId:item.organizationId,provider:provider??'',channel:item.channel,messageCategory:category,at});
  const { monthStart, nextResetAt } = getMonthlyQuotaWindow(at);
  const chargeable = isChargeableHostelCategory(item.channel, category) && whatsappRoute !== 'UNAVAILABLE';
  let wallet=chargeable?await lockWallet(tx,item.organizationId,at):null;
  if(chargeable&&!wallet){reason='WALLET_UNAVAILABLE';}
  let used = 0;
  if (chargeable) {
    if (item.channel === 'WHATSAPP') {
      used = await countOrgWhatsAppMonthlyUsage(tx, item.organizationId, at, { excludeOutboxId: item.id });
    } else {
      const [usageRows, reservationRows] = await Promise.all([
        tx.select({quantity:sql<number>`coalesce(sum(${schema.notificationUsageLedger.unitQuantity}),0)::int`}).from(schema.notificationUsageLedger).where(and(eq(schema.notificationUsageLedger.organizationId,item.organizationId),eq(schema.notificationUsageLedger.channel,item.channel),inArray(schema.notificationUsageLedger.messageCategory,usageCategories),gte(schema.notificationUsageLedger.recordedAt,monthStart),lt(schema.notificationUsageLedger.recordedAt,nextResetAt),sql`${schema.notificationUsageLedger.billingStatus} <> 'WAIVED'`,sql`${schema.notificationUsageLedger.fundingSource} <> 'FREE'`)),
        tx.select({quantity:count()}).from(schema.notificationDeliveryReservations).innerJoin(schema.notificationOutbox,eq(schema.notificationDeliveryReservations.outboxId,schema.notificationOutbox.id)).leftJoin(schema.notificationUsageLedger,eq(schema.notificationDeliveryReservations.outboxId,schema.notificationUsageLedger.outboxId)).where(and(eq(schema.notificationDeliveryReservations.organizationId,item.organizationId),eq(schema.notificationOutbox.channel,item.channel),inArray(schema.notificationDeliveryReservations.status,['RESERVED','UNKNOWN']),sql`${schema.notificationDeliveryReservations.fundingSource} <> 'FREE'`,gte(schema.notificationDeliveryReservations.createdAt,monthStart),lt(schema.notificationDeliveryReservations.createdAt,nextResetAt),isNull(schema.notificationUsageLedger.id),sql`${schema.notificationDeliveryReservations.outboxId} <> ${item.id}`)),
      ]);
      used = (usageRows[0]?.quantity ?? 0) + (reservationRows[0]?.quantity ?? 0);
    }
  }
  const bedRows=chargeable?await tx.select({quantity:count()}).from(schema.beds).where(eq(schema.beds.organizationId,item.organizationId)):[];
  const available=wallet?wallet.balancePaise-wallet.reservedBalancePaise:0n;
  const decision=decideNotificationDispatch({resolution,channel:item.channel,messageCategory:category,usedThisMonth:used,bedCount:bedRows[0]?.quantity??0,availablePaise:available,whatsappRoute,envVerifiedAllowancePerMonth:whatsappRuntime.verifiedFreeAllowancePerMonth,platformOperatingCostPaise:isSubscriptionAlert?whatsappRuntime.metaUtilityCostPaise:0n});
  if(!decision.allowed){
    reason=decision.reason;
    const errorMessage =
      item.channel === 'WHATSAPP' && reason === 'INSUFFICIENT_BALANCE'
        ? FREE_QUOTA_EXHAUSTED_MESSAGE
        : `Notification not dispatched: ${reason}.`;
    const [skipped]=await tx.update(schema.notificationOutbox).set({status:'SKIPPED',lastError:errorMessage,updatedAt:at}).where(and(eq(schema.notificationOutbox.id,item.id),eq(schema.notificationOutbox.organizationId,item.organizationId),eq(schema.notificationOutbox.status,'PROCESSING'),eq(schema.notificationOutbox.updatedAt,item.updatedAt))).returning({id:schema.notificationOutbox.id});
    if(skipped)await finalizeNotificationOutcomeTx(tx,item,'SKIPPED',undefined,at);
    return null;
  }
  if(decision.customerChargePaise>0n){
    const [organization]=await tx.select({subscriptionStatus:schema.organizations.subscriptionStatus,trialStartedAt:schema.organizations.trialStartedAt,trialEndsAt:schema.organizations.trialEndsAt,pilotEntitlement:schema.organizations.pilotEntitlement,graceEndsAt:schema.organizations.graceEndsAt}).from(schema.organizations).where(eq(schema.organizations.id,item.organizationId)).limit(1);
    if(!paidNotificationSubscriptionAllowed(decision,organization??null,at)){
      const [skipped]=await tx.update(schema.notificationOutbox).set({status:'SKIPPED',lastError:'Paid external notification service is unavailable without an active subscription or grace access.',updatedAt:at}).where(and(eq(schema.notificationOutbox.id,item.id),eq(schema.notificationOutbox.organizationId,item.organizationId),eq(schema.notificationOutbox.status,'PROCESSING'),eq(schema.notificationOutbox.updatedAt,item.updatedAt))).returning({id:schema.notificationOutbox.id});
      if(skipped)await finalizeNotificationOutcomeTx(tx,item,'SKIPPED',undefined,at);
      return null;
    }
  }
  let walletId:number|null=null;
  if(decision.fundingSource==='OWNER'&&decision.customerChargePaise>0n){
    if(!wallet||wallet.status!=='ACTIVE'||wallet.balancePaise-wallet.reservedBalancePaise<decision.customerChargePaise){const [skipped]=await tx.update(schema.notificationOutbox).set({status:'SKIPPED',lastError:'Notification not dispatched: insufficient active wallet balance.',updatedAt:at}).where(and(eq(schema.notificationOutbox.id,item.id),eq(schema.notificationOutbox.organizationId,item.organizationId),eq(schema.notificationOutbox.status,'PROCESSING'),eq(schema.notificationOutbox.updatedAt,item.updatedAt))).returning({id:schema.notificationOutbox.id});if(skipped)await finalizeNotificationOutcomeTx(tx,item,'SKIPPED',undefined,at);return null;}
    walletId=wallet.id;const reserved=wallet.reservedBalancePaise+decision.customerChargePaise;await tx.update(schema.ownerWallets).set({reservedBalancePaise:reserved,updatedAt:at}).where(eq(schema.ownerWallets.id,wallet.id));
    await tx.insert(schema.walletTransactions).values({walletId:wallet.id,organizationId:item.organizationId,transactionType:'RESERVATION',direction:'DEBIT',amountPaise:decision.customerChargePaise,balanceAfterPaise:wallet.balancePaise,reason:`Held for notification ${item.idempotencyKey}`,usageLedgerId:null,idempotencyKey:`notification:${item.id}:reserve`,actorUserId:null,createdAt:at}).onConflictDoNothing({target:[schema.walletTransactions.organizationId,schema.walletTransactions.idempotencyKey]});
  }
  await tx.insert(schema.notificationDeliveryReservations).values({organizationId:item.organizationId,outboxId:item.id,walletId,pricingRuleId:decision.pricingRuleId||null,fundingSource:decision.fundingSource,providerCostPaise:decision.providerCostPaise,customerChargePaise:decision.customerChargePaise,status:'RESERVED',idempotencyKey:`notification:${item.id}:reservation`,createdAt:at,updatedAt:at}).onConflictDoNothing({target:schema.notificationDeliveryReservations.outboxId});
  const [fenced]=await tx.update(schema.notificationOutbox).set({status:'UNKNOWN',lastError:null,updatedAt:at}).where(and(eq(schema.notificationOutbox.id,item.id),eq(schema.notificationOutbox.organizationId,item.organizationId),eq(schema.notificationOutbox.status,'PROCESSING'),eq(schema.notificationOutbox.updatedAt,item.updatedAt))).returning({id:schema.notificationOutbox.id});
  return fenced?decision:null;
}

export async function finalizeNotificationOutcomeTx(tx:CommerceTx,item:CommerceOutbox,status:string,billing:Extract<DispatchDecision,{allowed:true}>|undefined,at:Date){
  if(status==='UNKNOWN'){await tx.update(schema.notificationDeliveryReservations).set({status:'UNKNOWN',updatedAt:at,reason:'Provider outcome is unknown; funds remain reserved.'}).where(and(eq(schema.notificationDeliveryReservations.outboxId,item.id),eq(schema.notificationDeliveryReservations.organizationId,item.organizationId),eq(schema.notificationDeliveryReservations.status,'RESERVED')));await syncCampaignOutcomeTx(tx,item,'UNKNOWN',at);return;}
  if(status==='PENDING'){await tx.update(schema.notificationDeliveryReservations).set({status:'RESERVED',updatedAt:at,reason:'Retry scheduled; existing reservation retained.'}).where(and(eq(schema.notificationDeliveryReservations.outboxId,item.id),eq(schema.notificationDeliveryReservations.organizationId,item.organizationId),eq(schema.notificationDeliveryReservations.status,'RESERVED')));await syncCampaignOutcomeTx(tx,item,'QUEUED',at);return;}
  if(status==='FAILED'||status==='SKIPPED'){await releaseReservation(tx,item,'Provider confirmed failure or dispatch was skipped.',at);await syncCampaignOutcomeTx(tx,item,status,at);return;}
  if(status==='SENT'&&billing){
    const usage=await createUsage(tx,item,billing,item.channel==='WHATSAPP'?'SENT':item.channel==='IN_APP'?'DELIVERED':'PROVIDER_ACCEPTED',at,item.channel==='WHATSAPP'?(billing.customerChargePaise===0n&&billing.fundingSource==='OWNER'?'FREE_QUOTA':'RECORDED'):undefined);
    if(item.channel==='WHATSAPP'){await syncCampaignOutcomeTx(tx,item,'QUEUED',at);return;}
    await captureReservation(tx,item,at);
    if(usage&&billing.fundingSource==='PLATFORM')await tx.update(schema.notificationUsageLedger).set({billingStatus:'PLATFORM_FUNDED'}).where(eq(schema.notificationUsageLedger.id,usage.id));
    await syncCampaignOutcomeTx(tx,item,'SENT',at);
  }
}

export async function resolveWhatsAppBillingTx(tx:CommerceTx,organizationId:number,outboxId:number,status:'DELIVERED'|'READ'|'FAILED',at:Date){
  const [item]=await tx.select().from(schema.notificationOutbox).where(and(eq(schema.notificationOutbox.id,outboxId),eq(schema.notificationOutbox.organizationId,organizationId),eq(schema.notificationOutbox.channel,'WHATSAPP'))).for('update').limit(1);
  if(!item)return;
  if(status==='DELIVERED'||status==='READ'){await captureReservation(tx,item,at);await syncCampaignOutcomeTx(tx,item,'SENT',at);}
  else{await releaseReservation(tx,item,'WhatsApp provider confirmed delivery failure.',at);await syncCampaignOutcomeTx(tx,item,'FAILED',at);}
}
