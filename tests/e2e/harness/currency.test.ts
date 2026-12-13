import test from 'node:test';
import assert from 'node:assert/strict';
import { gatewayPaiseToRentRupees, rentRupeesToGatewayPaise } from './currency.ts';

test('rent gateway boundary converts whole rupees to exact paise and back', () => {
  for (const rupees of [1, 100, 12000, 200000]) {
    const paise = rentRupeesToGatewayPaise(rupees);
    assert.equal(paise, rupees * 100);
    assert.equal(gatewayPaiseToRentRupees(paise), rupees);
  }
});

test('rent gateway boundary rejects fractional, invalid, and unsafe amounts instead of rounding', () => {
  for (const rupees of [0, -1, 1.5, Number.MAX_SAFE_INTEGER, Number.POSITIVE_INFINITY]) {
    assert.throws(() => rentRupeesToGatewayPaise(rupees), RangeError);
  }
  for (const paise of [0, -100, 101, 9999, Number.MAX_SAFE_INTEGER, Number.POSITIVE_INFINITY]) {
    assert.throws(() => gatewayPaiseToRentRupees(paise), RangeError);
  }
});
