import assert from 'node:assert/strict';
import test from 'node:test';
import { isRechargeAmountAllowedForProvider, mayInitiateRecharge, parseRechargeAmountPaise, resolveRechargeProviderOutcome, verifyRazorpayRechargeCheckoutThenReconcile } from './notificationWalletRechargePolicy.ts';

test('recharge amounts are positive integer paise and bounded to safe provider precision', () => {
  assert.equal(parseRechargeAmountPaise('50000'), 50000n);
  for (const value of ['0', '-1', '1.25', '01', 100]) assert.throws(() => parseRechargeAmountPaise(value));
});

test('Razorpay recharge minimum is 100 paise without changing Paytm or sandbox amount parsing',()=>{
  assert.equal(isRechargeAmountAllowedForProvider(99n,'RAZORPAY'),false);
  assert.equal(isRechargeAmountAllowedForProvider(100n,'RAZORPAY'),true);
  assert.equal(isRechargeAmountAllowedForProvider(1n,'PAYTM'),true);
  assert.equal(isRechargeAmountAllowedForProvider(1n,'SANDBOX'),true);
});

test('Razorpay wallet checkout verifies stored order signature before independent status reconciliation',async()=>{
  const steps:string[]=[];
  const success=await verifyRazorpayRechargeCheckoutThenReconcile({
    provider:'RAZORPAY',configured:true,status:'PENDING',storedOrderId:'order_server_1',checkoutOrderId:'order_server_1',paymentId:'pay_1',signature:'sig',
    verifySignature:({providerOrderId,providerPaymentId,signature})=>{steps.push(`signature:${providerOrderId}:${providerPaymentId}:${signature}`);return true;},
    reconcile:async()=>{steps.push('provider-status-read');return {status:'SUCCEEDED',credited:true};},
  });
  assert.deepEqual(success,{ok:true,result:{status:'SUCCEEDED',credited:true}});
  assert.deepEqual(steps,['signature:order_server_1:pay_1:sig','provider-status-read']);

  let reconciled=false;
  const invalid=await verifyRazorpayRechargeCheckoutThenReconcile({
    provider:'RAZORPAY',configured:true,status:'PENDING',storedOrderId:'order_server_1',checkoutOrderId:'order_server_1',paymentId:'pay_1',signature:'bad',
    verifySignature:()=>false,reconcile:async()=>{reconciled=true;return null;},
  });
  assert.deepEqual(invalid,{ok:false,reason:'INVALID_SIGNATURE'});
  assert.equal(reconciled,false);

  const wrongOrder=await verifyRazorpayRechargeCheckoutThenReconcile({
    provider:'RAZORPAY',configured:true,status:'PENDING',storedOrderId:'order_server_1',checkoutOrderId:'order_attacker',paymentId:'pay_1',signature:'sig',
    verifySignature:()=>{throw new Error('must not verify client-selected order');},reconcile:async()=>{throw new Error('must not reconcile mismatched order');},
  });
  assert.deepEqual(wrongOrder,{ok:false,reason:'ORDER_MISMATCH'});
});

test('uncertain recharge initiation cannot be sent as a replacement order', () => {
  assert.equal(mayInitiateRecharge('CREATED'), true);
  assert.equal(mayInitiateRecharge('INITIATION_UNKNOWN'), false);
  assert.equal(mayInitiateRecharge('PENDING'), false);
});

test('only a verified exact provider success requests one wallet credit', () => {
  const base = { current:'PENDING' as const, amountPaise:50_000n, expectedAmountPaise:50_000n, currency:'INR', expectedCurrency:'INR', providerOrderId:'PGW1', expectedProviderOrderId:'PGW1' };
  assert.deepEqual(resolveRechargeProviderOutcome({ ...base, providerStatus:'SUCCEEDED' }), { state:'CONFIRMED', shouldCredit:true });
  assert.deepEqual(resolveRechargeProviderOutcome({ ...base, current:'CONFIRMED', providerStatus:'SUCCEEDED' }), { state:'CONFIRMED', shouldCredit:false });
  assert.deepEqual(resolveRechargeProviderOutcome({ ...base, providerStatus:'UNKNOWN' }), { state:'PENDING', shouldCredit:false });
  assert.throws(() => resolveRechargeProviderOutcome({ ...base, amountPaise:49_999n, providerStatus:'SUCCEEDED' }), /IDENTITY_MISMATCH/);
  assert.throws(() => resolveRechargeProviderOutcome({ ...base, currency:'USD', providerStatus:'SUCCEEDED' }), /IDENTITY_MISMATCH/);
  assert.throws(() => resolveRechargeProviderOutcome({ ...base, providerOrderId:'OTHER', providerStatus:'SUCCEEDED' }), /IDENTITY_MISMATCH/);
});
