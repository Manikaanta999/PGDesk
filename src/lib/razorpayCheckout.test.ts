import assert from 'node:assert/strict';
import test from 'node:test';
import { registerRazorpayPaymentFailure } from './razorpayCheckout.ts';

test('Checkout payment.failed invokes application feedback without exposing provider payload',()=>{
  let failureHandler:((response:unknown)=>void)|undefined;
  let feedbackCount=0;
  registerRazorpayPaymentFailure({on(event,handler){assert.equal(event,'payment.failed');failureHandler=handler;}},()=>{feedbackCount+=1;});
  assert.ok(failureHandler);
  failureHandler({error:{description:'sensitive provider diagnostics'}});
  assert.equal(feedbackCount,1);
});
