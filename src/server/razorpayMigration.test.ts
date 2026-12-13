import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('Razorpay recharge migration only expands the existing provider check and preserves historical providers', () => {
  const sql=readFileSync(new URL('../../drizzle/0028_razorpay_notification_wallet_provider.sql',import.meta.url),'utf8');
  assert.match(sql,/ALTER TABLE public\.notification_wallet_recharge_orders\s+DROP CONSTRAINT notification_wallet_recharge_provider_check/i);
  assert.match(sql,/ADD CONSTRAINT notification_wallet_recharge_provider_check\s+CHECK \(provider IN \('PAYTM', 'RAZORPAY', 'SANDBOX'\)\)/i);
  assert.doesNotMatch(sql,/(?:CREATE|DROP|ALTER)\s+(?:TABLE|DATABASE)\s+(?!public\.notification_wallet_recharge_orders)/i);
  assert.doesNotMatch(sql,/(?:DELETE|UPDATE|INSERT)\s+INTO/i);
});
