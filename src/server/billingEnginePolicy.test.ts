import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  getTenantsWithExistingBillingCoverage,
  isPastBillingPeriod,
  requiresPastBillingPeriodConfirmation,
} from './billingEnginePolicy.ts';

test('normal invoices cover only their own billing period', () => {
  const covered = getTenantsWithExistingBillingCoverage(
    [
      { tenantId: 1, periodYear: 2026, periodMonth: 10, source: 'NORMAL' },
      { tenantId: 2, periodYear: 2026, periodMonth: 11, source: 'NORMAL' },
    ],
    2026,
    11
  );

  assert.deepEqual([...covered], [2]);
});

test('opening balances cover the recorded period and earlier manual billing periods', () => {
  const invoices = [
    { tenantId: 1, periodYear: 2026, periodMonth: 11, source: 'OPENING_BALANCE' },
    { tenantId: 2, periodYear: 2026, periodMonth: 10, source: 'OPENING_BALANCE' },
    { tenantId: 3, periodYear: 2026, periodMonth: 11, source: 'NORMAL' },
  ];

  assert.deepEqual([...getTenantsWithExistingBillingCoverage(invoices, 2026, 9)], [1, 2]);
  assert.deepEqual([...getTenantsWithExistingBillingCoverage(invoices, 2026, 11)], [1, 3]);
  assert.deepEqual([...getTenantsWithExistingBillingCoverage(invoices, 2026, 12)], []);
});

test('past billing periods require explicit confirmation based on the server date', () => {
  assert.equal(isPastBillingPeriod(2026, 10, '2026-11-01'), true);
  assert.equal(isPastBillingPeriod(2026, 11, '2026-11-30'), false);
  assert.equal(isPastBillingPeriod(2025, 12, '2026-01-01'), true);
  assert.equal(requiresPastBillingPeriodConfirmation(2026, 10, '2026-11-01', false), true);
  assert.equal(requiresPastBillingPeriodConfirmation(2026, 10, '2026-11-01', true), false);
  assert.equal(requiresPastBillingPeriodConfirmation(2026, 11, '2026-11-30', false), false);
});
