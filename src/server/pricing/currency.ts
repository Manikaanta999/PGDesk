import { assertSafeNonNegativeInteger } from './validation.ts';

const rupeeFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

export function formatINRFromPaise(amountPaise: number): string {
  if (!Number.isSafeInteger(amountPaise)) {
    throw new RangeError('amountPaise must be a safe integer.');
  }
  const negative = amountPaise < 0;
  const absolutePaise = Math.abs(amountPaise);
  assertSafeNonNegativeInteger(absolutePaise, 'amountPaise');
  const rupees = Math.floor(absolutePaise / 100);
  const paise = absolutePaise % 100;
  const formattedRupees = rupeeFormatter.format(rupees);
  const sign = negative ? '-' : '';
  return `${sign}${formattedRupees}${paise === 0 ? '' : `.${String(paise).padStart(2, '0')}`}`;
}
