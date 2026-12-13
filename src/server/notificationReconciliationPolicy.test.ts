import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyNotificationReconciliationRecord } from './notificationReconciliationPolicy.ts';

const record=(overrides:Partial<Parameters<typeof classifyNotificationReconciliationRecord>[0]>={})=>({channel:'EMAIL',outboxStatus:'SENT',reservationStatus:'RESERVED',hasUsage:true,billingStatus:'RECORDED',hasCapture:false,hasRelease:false,ageMs:1,...overrides});

test('accepted email with held owner usage proposes capture from provider acceptance evidence',()=>{
 const found=classifyNotificationReconciliationRecord(record());
 assert.equal(found.some(x=>x.code==='ACCEPTED_UNCAPTURED'&&x.proposedAction==='CAPTURE_CONFIRMED'),true);
});

test('confirmed provider failure proposes release only for an active reservation',()=>{
 const found=classifyNotificationReconciliationRecord(record({outboxStatus:'FAILED'}));
 assert.equal(found.some(x=>x.code==='CONFIRMED_FAILURE_UNRELEASED'&&x.proposedAction==='RELEASE_CONFIRMED_FAILURE'),true);
});

test('released reservation followed by delivery requires compensating debit and cannot be recaptured',()=>{
 const found=classifyNotificationReconciliationRecord(record({channel:'WHATSAPP',outboxStatus:'DELIVERED',reservationStatus:'RELEASED'}));
 assert.equal(found.some(x=>x.code==='DELIVERED_AFTER_RELEASE'&&x.proposedAction==='COMPENSATING_DEBIT'),true);
 assert.equal(found.some(x=>x.proposedAction==='CAPTURE_CONFIRMED'),false);
});

test('unknown outcomes are classified for investigation and never proposed for capture or release',()=>{
 const found=classifyNotificationReconciliationRecord(record({outboxStatus:'UNKNOWN',reservationStatus:'UNKNOWN',hasUsage:false,ageMs:60*60_000}));
 assert.equal(found.some(x=>x.code==='PROVIDER_OUTCOME_UNKNOWN'&&x.proposedAction==='MARK_INVESTIGATION'),true);
 assert.equal(found.some(x=>x.proposedAction==='CAPTURE_CONFIRMED'||x.proposedAction==='RELEASE_CONFIRMED_FAILURE'),false);
});

test('captured usage and transaction status mismatches are surfaced without automatic mutation',()=>{
 const found=classifyNotificationReconciliationRecord(record({reservationStatus:'RELEASED',billingStatus:'DEDUCTED',hasRelease:true}));
 assert.equal(found.some(x=>x.code==='USAGE_MISSING_CAPTURE'&&x.proposedAction==='MARK_INVESTIGATION'),true);
});

test('capture transaction missing its usage foreign-key link proposes an audited relationship repair',()=>{
 const found=classifyNotificationReconciliationRecord(record({reservationStatus:'CAPTURED',billingStatus:'DEDUCTED',hasCapture:true,hasLinkedCapture:false}));
 assert.equal(found.some(x=>x.code==='CAPTURE_LINK_MISSING'&&x.proposedAction==='LINK_CAPTURE_TRANSACTION'),true);
});

test('sent in-app outbox without usage is surfaced without any wallet capture action',()=>{
 const found=classifyNotificationReconciliationRecord(record({channel:'IN_APP',outboxStatus:'SENT',reservationStatus:'CAPTURED',hasUsage:false,billingStatus:null}));
 assert.equal(found.some(x=>x.code==='ACCEPTED_MISSING_USAGE'&&x.proposedAction==='MARK_INVESTIGATION'),true);
});
