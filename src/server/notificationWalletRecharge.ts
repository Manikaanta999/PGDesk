import { and, eq } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { db, schema } from '../db/index.ts';
import { recordAuditTx } from './audit.ts';
import { isDefiniteOrderCreationRejection, PaymentAdapterError, type ParsedPaymentWebhookEvent, type SubscriptionPaymentAdapter, type SubscriptionPaymentProvider } from './paymentAdapter.ts';
import { isRechargeAmountAllowedForProvider, mayInitiateRecharge, parseRechargeAmountPaise, resolveRechargeProviderOutcome, verifyRazorpayRechargeCheckoutThenReconcile } from './notificationWalletRechargePolicy.ts';

const MAX_BIGINT = 9_223_372_036_854_775_807n;

export class NotificationWalletRechargeError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) { super(message); }
}

export async function createNotificationWalletRecharge(params: {
  organizationId: number; actorUserId: number; amountPaiseInput: unknown; idempotencyKey: string;
  adapter: SubscriptionPaymentAdapter; now?: Date;
}) {
  const amountPaise = parseRechargeAmountPaise(params.amountPaiseInput);
  if (!isRechargeAmountAllowedForProvider(amountPaise, params.adapter.provider)) throw new NotificationWalletRechargeError(400, 'RECHARGE_AMOUNT_BELOW_PROVIDER_MINIMUM', 'Razorpay recharge must be at least 100 paise.');
  const key = params.idempotencyKey.trim();
  if (key.length < 8 || key.length > 128) throw new NotificationWalletRechargeError(400, 'INVALID_IDEMPOTENCY_KEY', 'A stable 8–128 character idempotency key is required.');
  if (!['PAYTM','SANDBOX','RAZORPAY'].includes(params.adapter.provider) || !params.adapter.isConfigured()) throw new NotificationWalletRechargeError(503, 'RECHARGE_PROVIDER_UNAVAILABLE', 'Notification wallet recharge provider is not configured.');
  const now = params.now ?? new Date();
  const reserved = await db.transaction(async tx => {
    await tx.insert(schema.ownerWallets).values({organizationId:params.organizationId,updatedAt:now}).onConflictDoNothing({target:schema.ownerWallets.organizationId});
    const [wallet] = await tx.select().from(schema.ownerWallets).where(eq(schema.ownerWallets.organizationId,params.organizationId)).for('update').limit(1);
    if (!wallet) throw new NotificationWalletRechargeError(404,'WALLET_NOT_FOUND','Organization wallet is unavailable.');
    const [existing] = await tx.select().from(schema.notificationWalletRechargeOrders).where(and(eq(schema.notificationWalletRechargeOrders.organizationId,params.organizationId),eq(schema.notificationWalletRechargeOrders.idempotencyKey,key))).for('update').limit(1);
    if (existing) {
      if (existing.amountPaise !== amountPaise || existing.currency !== 'INR') throw new NotificationWalletRechargeError(409,'RECHARGE_IDEMPOTENCY_CONFLICT','Idempotency key was already used for a different recharge amount.');
      return {order:existing,wallet,created:false};
    }
    const merchantOrderId = `PGW${randomUUID().replaceAll('-','').toUpperCase()}`;
    const [order] = await tx.insert(schema.notificationWalletRechargeOrders).values({organizationId:params.organizationId,walletId:wallet.id,initiatedByUserId:params.actorUserId,merchantOrderId,provider:params.adapter.provider,amountPaise,currency:'INR',status:'CREATED',idempotencyKey:key,createdAt:now,updatedAt:now}).returning();
    if (!order) throw new Error('Notification recharge order could not be persisted.');
    return {order,wallet,created:true};
  });

  if (reserved.order.status !== 'CREATED' || !mayInitiateRecharge(reserved.order.status as never)) {
    return {order:reserved.order,checkoutMetadata:null,idempotentReplay:!reserved.created};
  }
  const input = {
    organizationId:params.organizationId, paymentPurpose:'NOTIFICATION_WALLET_RECHARGE' as const,
    referenceId:String(reserved.order.id), amountPaise:Number(reserved.order.amountPaise), currency:reserved.order.currency,
    idempotencyKey:reserved.order.idempotencyKey,
  };
  const providerOrderId = params.adapter.getOrderReference?.(input) ?? null;
  if (!providerOrderId) throw new NotificationWalletRechargeError(503,'PROVIDER_ORDER_REFERENCE_UNAVAILABLE','Provider does not support stable recharge order references.');
  const claimed = await db.transaction(async tx => {
    const [order] = await tx.select().from(schema.notificationWalletRechargeOrders).where(and(eq(schema.notificationWalletRechargeOrders.id,reserved.order.id),eq(schema.notificationWalletRechargeOrders.organizationId,params.organizationId))).for('update').limit(1);
    if (!order || order.status !== 'CREATED') return null;
    await tx.update(schema.notificationWalletRechargeOrders).set({status:'INITIATION_UNKNOWN',providerOrderId,updatedAt:now,nextReconcileAt:new Date(now.getTime()+60_000)}).where(eq(schema.notificationWalletRechargeOrders.id,order.id));
    return order;
  });
  if (!claimed) {
    const [order] = await db.select().from(schema.notificationWalletRechargeOrders).where(eq(schema.notificationWalletRechargeOrders.id,reserved.order.id)).limit(1);
    return {order,checkoutMetadata:null,idempotentReplay:true};
  }
  try {
    const providerResult = await params.adapter.createOrder({...input,providerOrderId});
    const referenceMatches = params.adapter.provider === 'RAZORPAY'
      ? providerResult.providerReference === providerOrderId && !!providerResult.providerOrderId
      : providerResult.providerOrderId === providerOrderId;
    if (providerResult.provider !== params.adapter.provider || !referenceMatches || providerResult.amountPaise !== Number(claimed.amountPaise) || providerResult.currency !== 'INR') throw new PaymentAdapterError(409,'RECHARGE_PROVIDER_IDENTITY_MISMATCH','Provider order did not match the stored recharge.');
    const [order] = await db.update(schema.notificationWalletRechargeOrders).set({status:'PENDING',providerOrderId:providerResult.providerOrderId,updatedAt:new Date(),nextReconcileAt:new Date(Date.now()+60_000)}).where(and(eq(schema.notificationWalletRechargeOrders.id,claimed.id),eq(schema.notificationWalletRechargeOrders.organizationId,params.organizationId),eq(schema.notificationWalletRechargeOrders.status,'INITIATION_UNKNOWN'))).returning();
    return {order,checkoutMetadata:providerResult.checkoutMetadata,idempotentReplay:false};
  } catch (error) {
    const confirmedNotCreated = error instanceof PaymentAdapterError && isDefiniteOrderCreationRejection(params.adapter.provider, error.code);
    await db.update(schema.notificationWalletRechargeOrders).set({status:confirmedNotCreated?'FAILED':'INITIATION_UNKNOWN',lastErrorCode:error instanceof PaymentAdapterError?error.code:'PROVIDER_OUTCOME_UNKNOWN',updatedAt:new Date(),nextReconcileAt:new Date(Date.now()+60_000)}).where(and(eq(schema.notificationWalletRechargeOrders.id,claimed.id),eq(schema.notificationWalletRechargeOrders.organizationId,params.organizationId),eq(schema.notificationWalletRechargeOrders.status,'INITIATION_UNKNOWN')));
    return {order:{...claimed,status:confirmedNotCreated?'FAILED':'INITIATION_UNKNOWN'},checkoutMetadata:null,idempotentReplay:false};
  }
}

async function applyVerifiedRechargeOutcome(params: {
  provider: SubscriptionPaymentProvider; providerOrderId: string; providerPaymentId: string | null;
  status: 'SUCCEEDED'|'FAILED'|'PENDING'|'UNKNOWN'; amountPaise: number; currency: string; now: Date;
}) {
  return db.transaction(async tx => {
    const [order] = await tx.select().from(schema.notificationWalletRechargeOrders).where(and(eq(schema.notificationWalletRechargeOrders.provider,params.provider),eq(schema.notificationWalletRechargeOrders.providerOrderId,params.providerOrderId))).for('update').limit(1);
    if (!order) return {matched:false,credited:false};
    const result = resolveRechargeProviderOutcome({current:order.status as never,providerStatus:params.status,amountPaise:BigInt(params.amountPaise),expectedAmountPaise:order.amountPaise,currency:params.currency,expectedCurrency:order.currency,providerOrderId:params.providerOrderId,expectedProviderOrderId:order.providerOrderId});
    if (result.shouldCredit) {
      const [wallet] = await tx.select().from(schema.ownerWallets).where(and(eq(schema.ownerWallets.id,order.walletId),eq(schema.ownerWallets.organizationId,order.organizationId))).for('update').limit(1);
      if (!wallet) throw new NotificationWalletRechargeError(409,'RECHARGE_WALLET_MISMATCH','Recharge wallet does not belong to the order organization.');
      if (order.walletTransactionId) throw new NotificationWalletRechargeError(409,'RECHARGE_CREDIT_LINK_CONFLICT','Recharge is already linked to a credit transaction.');
      if (order.amountPaise > MAX_BIGINT - wallet.balancePaise) throw new NotificationWalletRechargeError(409,'WALLET_BALANCE_OVERFLOW','Recharge would exceed the wallet balance limit.');
      const balance = wallet.balancePaise + order.amountPaise;
      const idempotencyKey = `notification-recharge:${order.id}:credit`;
      const [prior] = await tx.select().from(schema.walletTransactions).where(and(eq(schema.walletTransactions.organizationId,order.organizationId),eq(schema.walletTransactions.idempotencyKey,idempotencyKey))).for('update').limit(1);
      let transactionId = prior?.id ?? null;
      if (prior && (prior.amountPaise !== order.amountPaise || prior.direction !== 'CREDIT' || prior.walletId !== wallet.id)) throw new NotificationWalletRechargeError(409,'RECHARGE_LEDGER_CONFLICT','Existing recharge ledger entry does not match the confirmed order.');
      if (!prior) {
        const [credit] = await tx.insert(schema.walletTransactions).values({walletId:wallet.id,organizationId:order.organizationId,transactionType:'CREDIT',direction:'CREDIT',amountPaise:order.amountPaise,balanceAfterPaise:balance,reason:`Confirmed notification wallet recharge ${order.merchantOrderId}`,usageLedgerId:null,idempotencyKey,actorUserId:order.initiatedByUserId,createdAt:params.now}).returning({id:schema.walletTransactions.id});
        if (!credit) throw new Error('Recharge credit transaction was not created.');
        transactionId=credit.id;
        await tx.update(schema.ownerWallets).set({balancePaise:balance,updatedAt:params.now}).where(eq(schema.ownerWallets.id,wallet.id));
      }
      const [updated] = await tx.update(schema.notificationWalletRechargeOrders).set({status:'CONFIRMED',providerPaymentId:params.providerPaymentId,walletTransactionId:transactionId,confirmedAt:params.now,updatedAt:params.now,nextReconcileAt:null,lastErrorCode:null}).where(eq(schema.notificationWalletRechargeOrders.id,order.id)).returning();
      await recordAuditTx(tx as never,{organizationId:order.organizationId,actorUserId:null,actorName:'Payment Provider',actorRole:'SYSTEM',action:'NOTIFICATION_WALLET_RECHARGE_CONFIRMED',entityType:'NOTIFICATION_WALLET_RECHARGE',entityId:order.id,metadata:{merchantOrderId:order.merchantOrderId,provider:order.provider,providerOrderId:order.providerOrderId,providerPaymentId:params.providerPaymentId,amountPaise:String(order.amountPaise),walletTransactionId:transactionId}});
      return {matched:true,credited:true,order:updated};
    }
    const [updated] = await tx.update(schema.notificationWalletRechargeOrders).set({status:result.state,providerPaymentId:params.providerPaymentId??order.providerPaymentId,updatedAt:params.now,nextReconcileAt:result.state==='FAILED'?null:new Date(params.now.getTime()+60_000)}).where(eq(schema.notificationWalletRechargeOrders.id,order.id)).returning();
    return {matched:true,credited:false,order:updated};
  });
}

export async function reconcileNotificationWalletRecharge(params:{organizationId:number;rechargeId:number;adapter:SubscriptionPaymentAdapter;now?:Date}) {
  const [order] = await db.select().from(schema.notificationWalletRechargeOrders).where(and(eq(schema.notificationWalletRechargeOrders.id,params.rechargeId),eq(schema.notificationWalletRechargeOrders.organizationId,params.organizationId))).limit(1);
  if (!order) throw new NotificationWalletRechargeError(404,'RECHARGE_NOT_FOUND','Recharge order was not found.');
  if (order.provider !== params.adapter.provider) throw new NotificationWalletRechargeError(409,'RECHARGE_PROVIDER_MISMATCH','The configured payment adapter does not match the recharge provider.');
  if (['CONFIRMED','FAILED','EXPIRED','REFUNDED'].includes(order.status)) return {order,idempotentReplay:true};
  if (!order.providerOrderId || !params.adapter.getPaymentOrderStatus) return {order,idempotentReplay:true};
  const status = await params.adapter.getPaymentOrderStatus({providerOrderId:order.providerOrderId,amountPaise:Number(order.amountPaise),currency:order.currency});
  const referenceMatches = status.providerOrderId === order.providerOrderId || (params.adapter.provider === 'RAZORPAY' && status.providerReference === order.providerOrderId && !!status.resolvedProviderOrderId);
  if (status.provider !== params.adapter.provider || !referenceMatches || status.amountPaise !== Number(order.amountPaise) || status.currency !== order.currency) throw new NotificationWalletRechargeError(409,'RECHARGE_PROVIDER_MISMATCH','Provider status does not match the stored recharge identity, amount, or currency.');
  const resolvedOrderId = status.resolvedProviderOrderId ?? status.providerOrderId;
  if (params.adapter.provider === 'RAZORPAY' && resolvedOrderId !== order.providerOrderId) {
    const [updated] = await db.update(schema.notificationWalletRechargeOrders)
      .set({ providerOrderId: resolvedOrderId, updatedAt: params.now ?? new Date() })
      .where(and(eq(schema.notificationWalletRechargeOrders.id, order.id), eq(schema.notificationWalletRechargeOrders.organizationId, params.organizationId), eq(schema.notificationWalletRechargeOrders.providerOrderId, order.providerOrderId)))
      .returning({ id: schema.notificationWalletRechargeOrders.id });
    if (!updated) throw new NotificationWalletRechargeError(409,'RECHARGE_PROVIDER_ORDER_CHANGED','Recharge provider reference changed during reconciliation.');
  }
  const result = await applyVerifiedRechargeOutcome({provider:params.adapter.provider,providerOrderId:resolvedOrderId,providerPaymentId:status.providerPaymentId,status:status.status==='SUCCEEDED'?'SUCCEEDED':status.status==='FAILED'?'FAILED':status.status==='PENDING'?'PENDING':'UNKNOWN',amountPaise:status.amountPaise,currency:status.currency,now:params.now??new Date()});
  if (!result.matched) throw new NotificationWalletRechargeError(409,'RECHARGE_PROVIDER_ORDER_UNMATCHED','Provider order is not associated with this recharge.');
  return {order:result.order,idempotentReplay:false};
}

export async function confirmNotificationWalletRechargeCheckout(params:{organizationId:number;rechargeId:number;providerOrderId:string;providerPaymentId:string;signature:string;adapter:SubscriptionPaymentAdapter;now?:Date}) {
  const [order]=await db.select({provider:schema.notificationWalletRechargeOrders.provider,providerOrderId:schema.notificationWalletRechargeOrders.providerOrderId,status:schema.notificationWalletRechargeOrders.status})
    .from(schema.notificationWalletRechargeOrders)
    .where(and(eq(schema.notificationWalletRechargeOrders.id,params.rechargeId),eq(schema.notificationWalletRechargeOrders.organizationId,params.organizationId)))
    .limit(1);
  if(!order)throw new NotificationWalletRechargeError(404,'RECHARGE_NOT_FOUND','Recharge order was not found.');
  const verification=await verifyRazorpayRechargeCheckoutThenReconcile({
    provider:order.provider,configured:params.adapter.isConfigured(),status:order.status,storedOrderId:order.providerOrderId,
    checkoutOrderId:params.providerOrderId,paymentId:params.providerPaymentId,signature:params.signature,
    verifySignature:values=>!!params.adapter.verifyCheckoutSignature?.(values),
    // This separate authenticated API status read validates order/payment identity, amount and currency before wallet settlement.
    reconcile:()=>reconcileNotificationWalletRecharge({organizationId:params.organizationId,rechargeId:params.rechargeId,adapter:params.adapter,now:params.now}),
  });
  if(!verification.ok){
    if(verification.reason==='INVALID_SIGNATURE')throw new NotificationWalletRechargeError(401,'INVALID_CHECKOUT_SIGNATURE','Razorpay checkout signature is invalid.');
    if(verification.reason==='ORDER_MISMATCH')throw new NotificationWalletRechargeError(409,'RECHARGE_ORDER_MISMATCH','Razorpay order does not match this organization recharge.');
    if(verification.reason==='NOT_PENDING')throw new NotificationWalletRechargeError(409,'RECHARGE_NOT_CONFIRMABLE','This recharge is no longer awaiting checkout confirmation.');
    if(verification.reason==='PROVIDER_MISMATCH')throw new NotificationWalletRechargeError(409,'RECHARGE_PROVIDER_MISMATCH','Recharge is not a Razorpay order.');
    if(verification.reason==='NOT_CONFIGURED')throw new NotificationWalletRechargeError(503,'RECHARGE_PROVIDER_UNAVAILABLE','Razorpay Test Mode is not configured.');
    throw new NotificationWalletRechargeError(409,'RECHARGE_ORDER_REFERENCE_MISSING','Recharge has no stored Razorpay order reference.');
  }
  return verification.result;
}

export async function findNotificationWalletRechargeByProviderOrder(provider: SubscriptionPaymentProvider, providerOrderId: string): Promise<boolean> {
  const [row] = await db.select({ id: schema.notificationWalletRechargeOrders.id })
    .from(schema.notificationWalletRechargeOrders)
    .where(and(eq(schema.notificationWalletRechargeOrders.provider, provider), eq(schema.notificationWalletRechargeOrders.providerOrderId, providerOrderId)))
    .limit(1);
  return !!row;
}

export async function findNotificationWalletRechargeByRefundReference(provider: SubscriptionPaymentProvider, providerRefundId: string): Promise<boolean> {
  const [row] = await db.select({ id: schema.notificationWalletRechargeOrders.id })
    .from(schema.notificationWalletRechargeOrders)
    .where(and(eq(schema.notificationWalletRechargeOrders.provider, provider), eq(schema.notificationWalletRechargeOrders.providerRefundId, providerRefundId)))
    .limit(1);
  return !!row;
}

export async function processNotificationWalletRechargeRefundWebhook(params:{provider:SubscriptionPaymentProvider;rawBody:Buffer;signatureHeader?:string;webhookSecret?:string;adapter:SubscriptionPaymentAdapter;eventId?:string;now?:Date}) {
  const verification=params.adapter.verifyWebhookSignature({rawBody:params.rawBody,signatureHeader:params.signatureHeader,secret:params.webhookSecret});
  if(!verification.valid)throw new NotificationWalletRechargeError(401,'INVALID_WEBHOOK_SIGNATURE',verification.reason??'Invalid payment webhook signature.');
  let payload:unknown;try{payload=JSON.parse(params.rawBody.toString('utf8'));}catch{throw new NotificationWalletRechargeError(400,'INVALID_WEBHOOK_PAYLOAD','Malformed payment webhook.');}
  if(params.eventId && payload && typeof payload==='object' && !Array.isArray(payload)) payload={...payload as Record<string,unknown>,_razorpayEventId:params.eventId};
  const event=params.adapter.parseWebhookEvent(payload);
  if(!event || !event.eventType.startsWith('refund.'))throw new NotificationWalletRechargeError(400,'INVALID_REFUND_CALLBACK','Webhook does not identify a refund event.');
  const confirmed=params.adapter.confirmPaymentEvent?await params.adapter.confirmPaymentEvent(event):null;
  if(!confirmed || !confirmed.providerRefundId || !confirmed.providerOrderId)throw new NotificationWalletRechargeError(503,'REFUND_OUTCOME_UNKNOWN','Provider refund outcome remains unresolved and requires reconciliation.');
  const confirmedRefundReference=confirmed.providerRefundId;
  const now=params.now??new Date();const payloadHash=createHash('sha256').update(params.rawBody).digest('hex');
  return db.transaction(async tx=>{
    const [eventRow]=await tx.insert(schema.paymentWebhookEvents).values({provider:params.provider,eventId:confirmed.eventId,eventType:confirmed.eventType,signatureVerified:true,processingStatus:'RECEIVED',payloadHash,payloadJson:{eventId:confirmed.eventId,eventType:confirmed.eventType,providerOrderId:confirmed.providerOrderId,providerRefundId:confirmed.providerRefundId,amountPaise:confirmed.amountPaise,currency:confirmed.currency},receivedAt:now}).onConflictDoNothing({target:[schema.paymentWebhookEvents.provider,schema.paymentWebhookEvents.eventId]}).returning({id:schema.paymentWebhookEvents.id});
    if(!eventRow)return {status:'IGNORED_REPLAY' as const,settled:false};
    const [order]=await tx.select().from(schema.notificationWalletRechargeOrders).where(and(eq(schema.notificationWalletRechargeOrders.provider,params.provider),eq(schema.notificationWalletRechargeOrders.providerRefundId,confirmedRefundReference))).for('update').limit(1);
    if(!order)throw new NotificationWalletRechargeError(404,'RECHARGE_REFUND_NOT_FOUND','Provider refund is not associated with a notification wallet recharge.');
    if(order.providerOrderId!==confirmed.providerOrderId||order.refundAmountPaise!==BigInt(confirmed.amountPaise??-1))throw new NotificationWalletRechargeError(409,'RECHARGE_REFUND_MISMATCH','Provider refund identity or amount does not match the recharge reservation.');
    if(order.status==='REFUNDED'){await tx.update(schema.paymentWebhookEvents).set({processingStatus:'PROCESSED',processedAt:now}).where(eq(schema.paymentWebhookEvents.id,eventRow.id));return {status:'PROCESSED' as const,settled:true};}
    if(order.status!=='REFUND_PENDING'&&order.status!=='REFUND_UNKNOWN')throw new NotificationWalletRechargeError(409,'RECHARGE_REFUND_NOT_PENDING','Recharge has no pending provider refund.');
    const [wallet]=await tx.select().from(schema.ownerWallets).where(and(eq(schema.ownerWallets.id,order.walletId),eq(schema.ownerWallets.organizationId,order.organizationId))).for('update').limit(1);
    if(!wallet||wallet.reservedBalancePaise<order.refundAmountPaise)throw new NotificationWalletRechargeError(409,'RECHARGE_REFUND_RESERVATION_MISSING','Refund reservation is unavailable; manual reconciliation is required.');
    if(confirmed.eventType==='refund.succeeded'){
      if(wallet.balancePaise<order.refundAmountPaise)throw new NotificationWalletRechargeError(409,'RECHARGE_REFUND_BALANCE_INVALID','Wallet balance is below its reserved refund amount.');
      const balance=wallet.balancePaise-order.refundAmountPaise;const key=`notification-recharge:${order.id}:refund-debit`;
      const [debit]=await tx.insert(schema.walletTransactions).values({walletId:wallet.id,organizationId:order.organizationId,transactionType:'REFUND',direction:'DEBIT',amountPaise:order.refundAmountPaise,balanceAfterPaise:balance,reason:`Confirmed notification wallet recharge refund ${order.merchantOrderId}`,usageLedgerId:null,idempotencyKey:key,actorUserId:null,createdAt:now}).onConflictDoNothing({target:[schema.walletTransactions.organizationId,schema.walletTransactions.idempotencyKey]}).returning({id:schema.walletTransactions.id});
      if(!debit)throw new NotificationWalletRechargeError(409,'RECHARGE_REFUND_LEDGER_DUPLICATE','Refund debit exists without completed order settlement.');
      await tx.update(schema.ownerWallets).set({balancePaise:balance,reservedBalancePaise:wallet.reservedBalancePaise-order.refundAmountPaise,updatedAt:now}).where(eq(schema.ownerWallets.id,wallet.id));
      await tx.update(schema.notificationWalletRechargeOrders).set({status:'REFUNDED',refundWalletTransactionId:debit.id,refundedAt:now,updatedAt:now,nextReconcileAt:null,lastErrorCode:null}).where(eq(schema.notificationWalletRechargeOrders.id,order.id));
    }else{
      const key=`notification-recharge:${order.id}:refund-release`;
      const [release]=await tx.insert(schema.walletTransactions).values({walletId:wallet.id,organizationId:order.organizationId,transactionType:'RESERVATION_RELEASE',direction:'CREDIT',amountPaise:order.refundAmountPaise,balanceAfterPaise:wallet.balancePaise,reason:`Released failed notification wallet refund ${order.merchantOrderId}`,usageLedgerId:null,idempotencyKey:key,actorUserId:null,createdAt:now}).onConflictDoNothing({target:[schema.walletTransactions.organizationId,schema.walletTransactions.idempotencyKey]}).returning({id:schema.walletTransactions.id});
      if(!release)throw new NotificationWalletRechargeError(409,'RECHARGE_REFUND_RELEASE_DUPLICATE','Refund release exists without completed order settlement.');
      await tx.update(schema.ownerWallets).set({reservedBalancePaise:wallet.reservedBalancePaise-order.refundAmountPaise,updatedAt:now}).where(eq(schema.ownerWallets.id,wallet.id));
      await tx.update(schema.notificationWalletRechargeOrders).set({status:'CONFIRMED',updatedAt:now,nextReconcileAt:null,lastErrorCode:'PROVIDER_REFUND_CONFIRMED_FAILED'}).where(eq(schema.notificationWalletRechargeOrders.id,order.id));
    }
    await tx.update(schema.paymentWebhookEvents).set({processingStatus:'PROCESSED',processedAt:now}).where(eq(schema.paymentWebhookEvents.id,eventRow.id));
    return {status:'PROCESSED' as const,settled:true};
  });
}

export async function processNotificationWalletRechargeWebhook(params:{provider:SubscriptionPaymentProvider;rawBody:Buffer;signatureHeader?:string;webhookSecret?:string;adapter:SubscriptionPaymentAdapter;eventId?:string;now?:Date}) {
  const verification=params.adapter.verifyWebhookSignature({rawBody:params.rawBody,signatureHeader:params.signatureHeader,secret:params.webhookSecret});
  if (!verification.valid) throw new NotificationWalletRechargeError(401,'INVALID_WEBHOOK_SIGNATURE',verification.reason??'Invalid payment callback signature.');
  let payload:unknown;
  try { payload=params.provider==='PAYTM'?Object.fromEntries(new URLSearchParams(params.rawBody.toString('utf8'))):JSON.parse(params.rawBody.toString('utf8')); }
  catch { throw new NotificationWalletRechargeError(400,'INVALID_WEBHOOK_PAYLOAD','Malformed payment callback.'); }
  if(params.provider==='RAZORPAY'&&params.eventId&&payload&&typeof payload==='object'&&!Array.isArray(payload))payload={...payload as Record<string,unknown>,_razorpayEventId:params.eventId};
  const event=params.adapter.parseWebhookEvent(payload);
  if (!event || (params.provider !== 'RAZORPAY' && !event.providerOrderId.startsWith('PGW'))) throw new NotificationWalletRechargeError(400,'INVALID_RECHARGE_CALLBACK','Callback does not identify a wallet recharge order.');
  const confirmed=params.adapter.confirmPaymentEvent?await params.adapter.confirmPaymentEvent(event):null;
  if (!confirmed) throw new NotificationWalletRechargeError(503,'RECHARGE_OUTCOME_UNKNOWN','Provider callback outcome remains unresolved and requires reconciliation.');
  if (confirmed.providerOrderId!==event.providerOrderId||confirmed.amountPaise!==event.amountPaise||confirmed.currency!==event.currency) throw new NotificationWalletRechargeError(409,'RECHARGE_CALLBACK_MISMATCH','Provider status does not match the signed callback.');
  const now=params.now??new Date();
  const payloadHash=createHash('sha256').update(params.rawBody).digest('hex');
  return db.transaction(async tx=>{
    const [eventRow]=await tx.insert(schema.paymentWebhookEvents).values({provider:params.provider,eventId:confirmed.eventId,eventType:confirmed.eventType,signatureVerified:true,processingStatus:'RECEIVED',payloadHash,payloadJson:{eventId:confirmed.eventId,eventType:confirmed.eventType,providerOrderId:confirmed.providerOrderId,providerPaymentId:confirmed.providerPaymentId,amountPaise:confirmed.amountPaise,currency:confirmed.currency},receivedAt:now}).onConflictDoNothing({target:[schema.paymentWebhookEvents.provider,schema.paymentWebhookEvents.eventId]}).returning();
    if(!eventRow){
      const [existing]=await tx.select({id:schema.paymentWebhookEvents.id}).from(schema.paymentWebhookEvents).where(and(eq(schema.paymentWebhookEvents.provider,params.provider),eq(schema.paymentWebhookEvents.eventId,confirmed.eventId))).limit(1);
      if(existing)return {status:'IGNORED_REPLAY' as const,credited:false};
      throw new Error('Recharge webhook receipt could not be recorded.');
    }
    const [order]=await tx.select().from(schema.notificationWalletRechargeOrders).where(and(eq(schema.notificationWalletRechargeOrders.provider,params.provider),eq(schema.notificationWalletRechargeOrders.providerOrderId,confirmed.providerOrderId))).for('update').limit(1);
    if(!order)throw new NotificationWalletRechargeError(404,'RECHARGE_NOT_FOUND','Recharge order was not found.');
    const outcome=resolveRechargeProviderOutcome({current:order.status as never,providerStatus:confirmed.eventType==='payment.succeeded'?'SUCCEEDED':confirmed.eventType==='payment.failed'?'FAILED':'UNKNOWN',amountPaise:BigInt(confirmed.amountPaise??0),expectedAmountPaise:order.amountPaise,currency:confirmed.currency,expectedCurrency:order.currency,providerOrderId:confirmed.providerOrderId,expectedProviderOrderId:order.providerOrderId});
    if(outcome.shouldCredit){
      const [wallet]=await tx.select().from(schema.ownerWallets).where(and(eq(schema.ownerWallets.id,order.walletId),eq(schema.ownerWallets.organizationId,order.organizationId))).for('update').limit(1);
      if(!wallet)throw new NotificationWalletRechargeError(409,'RECHARGE_WALLET_MISMATCH','Recharge wallet does not belong to the order organization.');
      if(order.amountPaise>MAX_BIGINT-wallet.balancePaise)throw new NotificationWalletRechargeError(409,'WALLET_BALANCE_OVERFLOW','Recharge would exceed the wallet balance limit.');
      const balance=wallet.balancePaise+order.amountPaise;const key=`notification-recharge:${order.id}:credit`;
      const [prior]=await tx.select().from(schema.walletTransactions).where(and(eq(schema.walletTransactions.organizationId,order.organizationId),eq(schema.walletTransactions.idempotencyKey,key))).for('update').limit(1);
      if(prior)throw new NotificationWalletRechargeError(409,'RECHARGE_CREDIT_ALREADY_LINKED','Recharge credit exists without its order linkage; reconcile before retrying.');
      const [credit]=await tx.insert(schema.walletTransactions).values({walletId:wallet.id,organizationId:order.organizationId,transactionType:'CREDIT',direction:'CREDIT',amountPaise:order.amountPaise,balanceAfterPaise:balance,reason:`Confirmed notification wallet recharge ${order.merchantOrderId}`,usageLedgerId:null,idempotencyKey:key,actorUserId:order.initiatedByUserId,createdAt:now}).returning({id:schema.walletTransactions.id});
      if(!credit)throw new Error('Recharge credit transaction was not created.');
      await tx.update(schema.ownerWallets).set({balancePaise:balance,updatedAt:now}).where(eq(schema.ownerWallets.id,wallet.id));
      await tx.update(schema.notificationWalletRechargeOrders).set({status:'CONFIRMED',providerPaymentId:confirmed.providerPaymentId,walletTransactionId:credit.id,confirmedAt:now,updatedAt:now,nextReconcileAt:null,lastErrorCode:null}).where(eq(schema.notificationWalletRechargeOrders.id,order.id));
    }else await tx.update(schema.notificationWalletRechargeOrders).set({status:outcome.state,providerPaymentId:confirmed.providerPaymentId??order.providerPaymentId,updatedAt:now,nextReconcileAt:outcome.state==='FAILED'?null:new Date(now.getTime()+60_000)}).where(eq(schema.notificationWalletRechargeOrders.id,order.id));
    await tx.update(schema.paymentWebhookEvents).set({processingStatus:'PROCESSED',processedAt:now}).where(eq(schema.paymentWebhookEvents.id,eventRow.id));
    return {status:'PROCESSED' as const,credited:outcome.shouldCredit};
  });
}

async function settleRechargeRefund(params:{rechargeId:number;providerRefundId:string;status:'SUCCEEDED'|'FAILED'|'PENDING';amountPaise:number;now:Date}){
  return db.transaction(async tx=>{
    const [order]=await tx.select().from(schema.notificationWalletRechargeOrders).where(eq(schema.notificationWalletRechargeOrders.id,params.rechargeId)).for('update').limit(1);
    if(!order)return null;
    if(order.status==='REFUNDED')return order;
    if(order.status!=='REFUND_PENDING'&&order.status!=='REFUND_UNKNOWN')throw new NotificationWalletRechargeError(409,'REFUND_NOT_PENDING','Recharge has no pending refund.');
    if(BigInt(params.amountPaise)!==order.refundAmountPaise||!order.providerRefundId||order.providerRefundId!==params.providerRefundId)throw new NotificationWalletRechargeError(409,'REFUND_IDENTITY_MISMATCH','Provider refund does not match the stored recharge refund.');
    if(params.status==='PENDING')return order;
    const [wallet]=await tx.select().from(schema.ownerWallets).where(and(eq(schema.ownerWallets.id,order.walletId),eq(schema.ownerWallets.organizationId,order.organizationId))).for('update').limit(1);
    if(!wallet||wallet.reservedBalancePaise<order.refundAmountPaise)throw new NotificationWalletRechargeError(409,'REFUND_RESERVATION_MISSING','Refund reservation is not available; manual reconciliation is required.');
    if(params.status==='SUCCEEDED'){
      if(wallet.balancePaise<order.refundAmountPaise)throw new NotificationWalletRechargeError(409,'REFUND_BALANCE_INSUFFICIENT','Wallet balance fell below the reserved refund amount; manual reconciliation is required.');
      const balance=wallet.balancePaise-order.refundAmountPaise;
      const key=`notification-recharge:${order.id}:refund-debit`;
      const [prior]=await tx.select({id:schema.walletTransactions.id}).from(schema.walletTransactions).where(and(eq(schema.walletTransactions.organizationId,order.organizationId),eq(schema.walletTransactions.idempotencyKey,key))).limit(1);
      if(prior)throw new NotificationWalletRechargeError(409,'REFUND_LEDGER_CONFLICT','Refund debit exists without order completion; reconcile before retrying.');
      const [debit]=await tx.insert(schema.walletTransactions).values({walletId:wallet.id,organizationId:order.organizationId,transactionType:'REFUND',direction:'DEBIT',amountPaise:order.refundAmountPaise,balanceAfterPaise:balance,reason:`Confirmed notification wallet recharge refund ${order.merchantOrderId}`,usageLedgerId:null,idempotencyKey:key,actorUserId:null,createdAt:params.now}).returning({id:schema.walletTransactions.id});
      if(!debit)throw new Error('Refund debit transaction was not created.');
      await tx.update(schema.ownerWallets).set({balancePaise:balance,reservedBalancePaise:wallet.reservedBalancePaise-order.refundAmountPaise,updatedAt:params.now}).where(eq(schema.ownerWallets.id,wallet.id));
      const [updated]=await tx.update(schema.notificationWalletRechargeOrders).set({status:'REFUNDED',refundWalletTransactionId:debit.id,refundedAt:params.now,updatedAt:params.now,nextReconcileAt:null,lastErrorCode:null}).where(eq(schema.notificationWalletRechargeOrders.id,order.id)).returning();
      await recordAuditTx(tx as never,{organizationId:order.organizationId,actorUserId:null,actorName:'Payment Provider',actorRole:'SYSTEM',action:'NOTIFICATION_WALLET_RECHARGE_REFUNDED',entityType:'NOTIFICATION_WALLET_RECHARGE',entityId:order.id,metadata:{providerRefundId:params.providerRefundId,amountPaise:String(order.refundAmountPaise),walletTransactionId:debit.id}});
      return updated;
    }
    const releaseKey=`notification-recharge:${order.id}:refund-release`;
    const [release]=await tx.insert(schema.walletTransactions).values({walletId:wallet.id,organizationId:order.organizationId,transactionType:'RESERVATION_RELEASE',direction:'CREDIT',amountPaise:order.refundAmountPaise,balanceAfterPaise:wallet.balancePaise,reason:`Released failed notification wallet refund ${order.merchantOrderId}`,usageLedgerId:null,idempotencyKey:releaseKey,actorUserId:null,createdAt:params.now}).onConflictDoNothing({target:[schema.walletTransactions.organizationId,schema.walletTransactions.idempotencyKey]}).returning({id:schema.walletTransactions.id});
    await tx.update(schema.ownerWallets).set({reservedBalancePaise:wallet.reservedBalancePaise-order.refundAmountPaise,updatedAt:params.now}).where(eq(schema.ownerWallets.id,wallet.id));
    const [updated]=await tx.update(schema.notificationWalletRechargeOrders).set({status:'CONFIRMED',updatedAt:params.now,nextReconcileAt:null,lastErrorCode:'PROVIDER_REFUND_CONFIRMED_FAILED'}).where(eq(schema.notificationWalletRechargeOrders.id,order.id)).returning();
    await recordAuditTx(tx as never,{organizationId:order.organizationId,actorUserId:null,actorName:'Payment Provider',actorRole:'SYSTEM',action:'NOTIFICATION_WALLET_REFUND_FAILED_RELEASED',entityType:'NOTIFICATION_WALLET_RECHARGE',entityId:order.id,metadata:{providerRefundId:params.providerRefundId,amountPaise:String(order.refundAmountPaise),releaseTransactionId:release?.id??null}});
    return updated;
  });
}

export async function requestNotificationWalletRechargeRefund(params:{rechargeId:number;reason:string;amountPaiseInput:unknown;actorUserId:number;adapter:SubscriptionPaymentAdapter;now?:Date}){
  const amount=parseRechargeAmountPaise(params.amountPaiseInput);const reason=params.reason.trim();if(reason.length<3||reason.length>500)throw new NotificationWalletRechargeError(400,'REFUND_REASON_REQUIRED','A refund reason of 3–500 characters is required.');
  const now=params.now??new Date();
  const stableRefundReference=`PGWR${createHash('sha256').update(`${params.rechargeId}:${amount}`).digest('hex').slice(0,30).toUpperCase()}`;
  const order=await db.transaction(async tx=>{
    const [row]=await tx.select().from(schema.notificationWalletRechargeOrders).where(eq(schema.notificationWalletRechargeOrders.id,params.rechargeId)).for('update').limit(1);
    if(!row)throw new NotificationWalletRechargeError(404,'RECHARGE_NOT_FOUND','Recharge order was not found.');
    if(row.provider!==params.adapter.provider)throw new NotificationWalletRechargeError(409,'RECHARGE_PROVIDER_MISMATCH','The configured payment adapter does not match the recharge provider.');
    if(row.status==='REFUND_PENDING'||row.status==='REFUND_UNKNOWN'){
      if(row.refundAmountPaise!==amount)throw new NotificationWalletRechargeError(409,'REFUND_ALREADY_PENDING','A different refund amount is already unresolved.');
      return {row,replay:true};
    }
    if(row.status!=='CONFIRMED'||row.refundWalletTransactionId||row.refundAmountPaise>0n||row.providerRefundId)throw new NotificationWalletRechargeError(409,'RECHARGE_NOT_REFUNDABLE','Only a confirmed recharge without a prior refund attempt can be refunded.');
    if(amount>row.amountPaise)throw new NotificationWalletRechargeError(400,'REFUND_AMOUNT_INVALID','Refund cannot exceed the confirmed recharge amount.');
    const [wallet]=await tx.select().from(schema.ownerWallets).where(and(eq(schema.ownerWallets.id,row.walletId),eq(schema.ownerWallets.organizationId,row.organizationId))).for('update').limit(1);
    if(!wallet||wallet.balancePaise-wallet.reservedBalancePaise<amount)throw new NotificationWalletRechargeError(409,'REFUND_INSUFFICIENT_BALANCE','Available wallet balance is insufficient to authorize this refund.');
    await tx.update(schema.ownerWallets).set({reservedBalancePaise:wallet.reservedBalancePaise+amount,updatedAt:now}).where(eq(schema.ownerWallets.id,wallet.id));
    await tx.insert(schema.walletTransactions).values({walletId:wallet.id,organizationId:row.organizationId,transactionType:'RESERVATION',direction:'DEBIT',amountPaise:amount,balanceAfterPaise:wallet.balancePaise,reason:`Reserved for authorized recharge refund ${row.merchantOrderId}`,usageLedgerId:null,idempotencyKey:`notification-recharge:${row.id}:refund-reserve`,actorUserId:params.actorUserId,createdAt:now}).onConflictDoNothing({target:[schema.walletTransactions.organizationId,schema.walletTransactions.idempotencyKey]});
    const [updated]=await tx.update(schema.notificationWalletRechargeOrders).set({status:'REFUND_PENDING',refundAmountPaise:amount,providerRefundId:stableRefundReference,updatedAt:now,nextReconcileAt:new Date(now.getTime()+60_000)}).where(eq(schema.notificationWalletRechargeOrders.id,row.id)).returning();
    await recordAuditTx(tx as never,{organizationId:row.organizationId,actorUserId:params.actorUserId,actorName:'Platform Administrator',actorRole:'ADMIN',action:'NOTIFICATION_WALLET_REFUND_REQUESTED',entityType:'NOTIFICATION_WALLET_RECHARGE',entityId:row.id,metadata:{amountPaise:String(amount),reason,idempotencyKey:`notification-recharge:${row.id}:refund-reserve`}});
    return {row:updated??row,replay:false};
  });
  if(order.replay)return {status:order.row.status,replay:true};
  if(!order.row.providerPaymentId||!order.row.providerOrderId||!params.adapter.refundPayment)throw new NotificationWalletRechargeError(409,'REFUND_PROVIDER_REFERENCE_MISSING','Confirmed provider payment reference is unavailable for refund.');
  try{
    const result=await params.adapter.refundPayment({organizationId:order.row.organizationId,paymentPurpose:'NOTIFICATION_WALLET_RECHARGE',referenceId:String(order.row.id),providerOrderId:order.row.providerOrderId,providerPaymentId:order.row.providerPaymentId,amountPaise:Number(amount),reason,idempotencyKey:`notification-recharge:${order.row.id}:refund`,providerRefundReference:stableRefundReference});
    if(result.amountPaise!==Number(amount)||result.provider!==order.row.provider||result.providerRefundId!==stableRefundReference)throw new NotificationWalletRechargeError(409,'REFUND_PROVIDER_MISMATCH','Provider refund response does not match the requested recharge refund.');
    // The stable refund reference and pending state were committed before the provider call.
    // Do not rewrite the row here: a concurrent status reconciliation may already have settled it.
    if(result.status==='SUCCEEDED')await settleRechargeRefund({rechargeId:order.row.id,providerRefundId:result.providerRefundId,status:'SUCCEEDED',amountPaise:result.amountPaise,now:new Date()});
    if(result.status==='FAILED')await settleRechargeRefund({rechargeId:order.row.id,providerRefundId:result.providerRefundId,status:'FAILED',amountPaise:result.amountPaise,now:new Date()});
    return {status:result.status==='SUCCEEDED'?'REFUNDED':result.status==='FAILED'?'CONFIRMED':'REFUND_PENDING',providerRefundId:result.providerRefundId,replay:false};
  }catch(error){
    if(error instanceof NotificationWalletRechargeError)throw error;
    await db.update(schema.notificationWalletRechargeOrders).set({status:'REFUND_UNKNOWN',lastErrorCode:error instanceof PaymentAdapterError?error.code:'REFUND_OUTCOME_UNKNOWN',updatedAt:new Date(),nextReconcileAt:new Date(Date.now()+60_000)}).where(eq(schema.notificationWalletRechargeOrders.id,order.row.id));
    return {status:'REFUND_UNKNOWN',replay:false};
  }
}

export async function reconcileNotificationWalletRechargeRefund(params:{rechargeId:number;adapter:SubscriptionPaymentAdapter;now?:Date}){
  const [order]=await db.select().from(schema.notificationWalletRechargeOrders).where(eq(schema.notificationWalletRechargeOrders.id,params.rechargeId)).limit(1);
  if(!order)throw new NotificationWalletRechargeError(404,'RECHARGE_NOT_FOUND','Recharge order was not found.');
  if(order.provider!==params.adapter.provider)throw new NotificationWalletRechargeError(409,'RECHARGE_PROVIDER_MISMATCH','The configured payment adapter does not match the recharge provider.');
  if(order.status==='REFUNDED'||order.status==='CONFIRMED')return order;
  if(!['REFUND_PENDING','REFUND_UNKNOWN'].includes(order.status)||!order.providerRefundId||!order.providerOrderId||!params.adapter.getRefundStatus)throw new NotificationWalletRechargeError(409,'REFUND_NOT_RECONCILABLE','Recharge refund is not in a reconcilable state.');
  const result=await params.adapter.getRefundStatus({providerOrderId:order.providerOrderId,providerRefundId:order.providerRefundId,amountPaise:Number(order.refundAmountPaise)});
  if(result.amountPaise!==Number(order.refundAmountPaise)||result.provider!==order.provider)throw new NotificationWalletRechargeError(409,'REFUND_PROVIDER_MISMATCH','Provider refund status does not match the stored refund.');
  return await settleRechargeRefund({rechargeId:order.id,providerRefundId:order.providerRefundId,status:result.status==='SUCCEEDED'?'SUCCEEDED':result.status==='FAILED'?'FAILED':'PENDING',amountPaise:result.amountPaise,now:params.now??new Date()});
}
