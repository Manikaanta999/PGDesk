import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPaymentStatusChange, getLogbookCopy, inferPaymentStatus } from './logbookCopy.ts';

test('getLogbookCopy removes technical jargon and preserves exact Safe mode banner', () => {
  const en = getLogbookCopy('en');
  assert.equal(en.safeModeBanner, 'Safe mode: No bills or WhatsApp messages will go out until you click Finish.');
  assert.equal(en.pendingBalanceLabel, 'Pending balance (₹)');
  assert.equal(en.pastPaymentsTitle, 'Past payments');
  assert.equal(en.moreDetailsShow, '+ More details');
  assert.equal(en.advancedToggle, 'Advanced');
  assert.equal(en.finishButton, 'Finish');

  const te = getLogbookCopy('te');
  assert.ok(te.safeModeBanner.includes('పూర్తి చేయి'));
  assert.ok(te.pendingBalanceLabel.includes('బాకీ'));
  assert.ok(te.pastPaymentsTitle.length > 0);
});

test('applyPaymentStatusChange maps Paid, Pending, and Partial cleanly with due-date safety', () => {
  const pending = applyPaymentStatusChange({
    nextStatus: 'PENDING',
    monthlyRent: 6000,
    currentBalance: 0,
    currentDueDate: '',
    todayIso: '2026-12-30',
  });
  assert.deepEqual(pending, {
    paymentStatus: 'PENDING',
    openingBalance: 6000,
    dueDate: '2026-12-30',
  });

  const partial = applyPaymentStatusChange({
    nextStatus: 'PARTIAL',
    monthlyRent: 6000,
    currentBalance: 6000,
    currentDueDate: '2026-12-30',
    todayIso: '2026-12-30',
  });
  assert.deepEqual(partial, {
    paymentStatus: 'PARTIAL',
    openingBalance: '',
    dueDate: '2026-12-30',
  });

  const paid = applyPaymentStatusChange({
    nextStatus: 'PAID',
    monthlyRent: 6000,
    currentBalance: 2500,
    currentDueDate: '2026-12-30',
    todayIso: '2026-12-30',
  });
  assert.deepEqual(paid, {
    paymentStatus: 'PAID',
    openingBalance: 0,
    dueDate: '2026-12-30',
  });

  assert.equal(inferPaymentStatus(6000, 0), 'PAID');
  assert.equal(inferPaymentStatus(6000, 6000), 'PENDING');
  assert.equal(inferPaymentStatus(6000, 2000), 'PARTIAL');
});
