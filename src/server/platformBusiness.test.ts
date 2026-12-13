import assert from 'node:assert/strict';
import test from 'node:test';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'platform_business_metrics_test_unused';
process.env.SQL_USER = 'platform_business_metrics_test_unused';
process.env.SQL_PASSWORD = 'platform_business_metrics_test_unused';
const { calculateMonthlyRecurringRevenue } = await import('./routes/platformBusiness.ts');

test('monthly recurring revenue normalizes only standard paid invoice periods in integer paise', () => {
  const result = calculateMonthlyRecurringRevenue([
    { billingPeriod: 'MONTHLY', taxableAmountPaise: 10001n },
    { billingPeriod: 'QUARTERLY', taxableAmountPaise: 30001n },
    { billingPeriod: 'ANNUAL', taxableAmountPaise: 120006n },
    { billingPeriod: 'CUSTOM', taxableAmountPaise: 50000n },
  ]);
  assert.deepEqual(result, { monthlyRecurringPaise: '30002', excludedCustomBillingSubscriptions: 1 });
});

test('monthly recurring revenue rejects negative financial snapshots', () => {
  assert.throws(() => calculateMonthlyRecurringRevenue([{ billingPeriod: 'MONTHLY', taxableAmountPaise: -1n }]));
});
