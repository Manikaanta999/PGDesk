import { desc, eq } from 'drizzle-orm';
import { Router } from 'express';
import { db, schema } from '../../db/index.ts';
import { AuthRequest, requireAuth, requireRole } from '../../middleware/auth.ts';
import { getSubscriptionPaymentAdapter } from '../paymentAdapter.ts';
import { confirmNotificationWalletRechargeCheckout, createNotificationWalletRecharge, NotificationWalletRechargeError, reconcileNotificationWalletRecharge } from '../notificationWalletRecharge.ts';
import { logServerError } from '../safeLogger.ts';

export const notificationWalletRouter = Router();
notificationWalletRouter.use(requireAuth, requireRole('OWNER'));

notificationWalletRouter.get('/recharges', async (req:AuthRequest,res) => {
  const organizationId=req.user!.organizationId;
  const rows=await db.select({id:schema.notificationWalletRechargeOrders.id,merchantOrderId:schema.notificationWalletRechargeOrders.merchantOrderId,provider:schema.notificationWalletRechargeOrders.provider,providerOrderId:schema.notificationWalletRechargeOrders.providerOrderId,amountPaise:schema.notificationWalletRechargeOrders.amountPaise,currency:schema.notificationWalletRechargeOrders.currency,status:schema.notificationWalletRechargeOrders.status,walletTransactionId:schema.notificationWalletRechargeOrders.walletTransactionId,createdAt:schema.notificationWalletRechargeOrders.createdAt,confirmedAt:schema.notificationWalletRechargeOrders.confirmedAt}).from(schema.notificationWalletRechargeOrders).where(eq(schema.notificationWalletRechargeOrders.organizationId,organizationId)).orderBy(desc(schema.notificationWalletRechargeOrders.createdAt)).limit(50);
  return res.json({recharges:rows.map(row=>({...row,amountPaise:String(row.amountPaise)}))});
});

notificationWalletRouter.post('/recharges', async (req:AuthRequest,res) => {
  try {
    const result=await createNotificationWalletRecharge({organizationId:req.user!.organizationId,actorUserId:req.user!.id,amountPaiseInput:req.body?.amountPaise,idempotencyKey:req.header('idempotency-key')??'',adapter:getSubscriptionPaymentAdapter('RAZORPAY')});
    if(!result.order)return res.status(409).json({error:'Recharge order state could not be loaded.'});
    return res.status(result.order.status==='CONFIRMED'?200:result.order.status==='PENDING'?201:202).json({recharge:{id:result.order.id,merchantOrderId:result.order.merchantOrderId,providerOrderId:result.order.providerOrderId,amountPaise:String(result.order.amountPaise),currency:result.order.currency,status:result.order.status},checkout:result.checkoutMetadata,idempotentReplay:result.idempotentReplay});
  } catch(error) {
    if(error instanceof NotificationWalletRechargeError)return res.status(error.statusCode).json({code:error.code,error:error.message});
    logServerError('notification_wallet.recharge_create_failed',error,{req,res,actorId:req.user?.id,organizationId:req.user?.organizationId});
    return res.status(400).json({error:error instanceof Error?error.message:'Recharge could not be created.'});
  }
});

notificationWalletRouter.post('/recharges/:id/reconcile', async (req:AuthRequest,res) => {
  const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'Invalid recharge ID.'});
  try {
    const result=await reconcileNotificationWalletRecharge({organizationId:req.user!.organizationId,rechargeId:id,adapter:getSubscriptionPaymentAdapter('RAZORPAY')});
    if(!result.order)return res.status(404).json({error:'Recharge order was not found.'});
    return res.json({recharge:{id:result.order.id,merchantOrderId:result.order.merchantOrderId,amountPaise:String(result.order.amountPaise),currency:result.order.currency,status:result.order.status},idempotentReplay:result.idempotentReplay});
  } catch(error) {
    if(error instanceof NotificationWalletRechargeError)return res.status(error.statusCode).json({code:error.code,error:error.message});
    logServerError('notification_wallet.recharge_reconcile_failed',error,{req,res,actorId:req.user?.id,organizationId:req.user?.organizationId,context:{rechargeId:id}});
    return res.status(503).json({error:'Recharge status could not be safely reconciled.'});
  }
});

notificationWalletRouter.post('/recharges/:id/confirm', async (req:AuthRequest,res) => {
  const id=Number(req.params.id);
  const providerOrderId=typeof req.body?.razorpay_order_id==='string'?req.body.razorpay_order_id.trim():'';
  const providerPaymentId=typeof req.body?.razorpay_payment_id==='string'?req.body.razorpay_payment_id.trim():'';
  const signature=typeof req.body?.razorpay_signature==='string'?req.body.razorpay_signature.trim():'';
  if(!Number.isSafeInteger(id)||id<1||!providerOrderId||!providerPaymentId||!signature)return res.status(400).json({error:'Razorpay confirmation fields are invalid.'});
  try {
    const result=await confirmNotificationWalletRechargeCheckout({organizationId:req.user!.organizationId,rechargeId:id,providerOrderId,providerPaymentId,signature,adapter:getSubscriptionPaymentAdapter('RAZORPAY')});
    if(!result.order)return res.status(404).json({error:'Recharge order was not found.'});
    return res.json({recharge:{id:result.order.id,status:result.order.status,amountPaise:String(result.order.amountPaise),currency:result.order.currency}});
  } catch(error) {
    if(error instanceof NotificationWalletRechargeError)return res.status(error.statusCode).json({code:error.code,error:error.message});
    logServerError('notification_wallet.recharge_confirm_failed',error,{req,res,actorId:req.user?.id,organizationId:req.user?.organizationId,context:{rechargeId:id}});
    return res.status(503).json({error:'Recharge status remains unresolved pending server verification.'});
  }
});
