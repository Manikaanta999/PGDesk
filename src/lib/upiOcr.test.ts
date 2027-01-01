import assert from 'node:assert/strict';
import test from 'node:test';
import { extractUtrFromOcrText } from './upiOcr.ts';

test('extractUtrFromOcrText extracts 12-digit UTR from Google Pay multi-line receipt', () => {
  const gpayOcr = `
    Paid to Sri Sai Hostel
    ₹6,500
    Completed
    UPI transaction ID
    631198442019
    To: srisaipg@okicici
    From: student@oksbi
    Google transaction ID
    CICAgKDTk5b4aQ
  `;
  const res = extractUtrFromOcrText(gpayOcr);
  assert.equal(res.utr, '631198442019');
  assert.equal(res.source, 'LABELED');
});

test('extractUtrFromOcrText extracts 12-digit UTR from PhonePe and Paytm formats with spaces', () => {
  const phonePeOcr = `
    Payment Successful
    Transaction ID: T2601011942184930219421
    UTR: 5012 8844 9021
    Paid to HOSTEL PG
  `;
  assert.deepEqual(extractUtrFromOcrText(phonePeOcr), {
    utr: '501288449021',
    source: 'LABELED',
    matchedLabel: 'UTR',
  });

  const paytmOcr = `
    Paid Successfully ₹4,000
    UPI Ref. No: 4123-7788-9900
  `;
  assert.equal(extractUtrFromOcrText(paytmOcr).utr, '412377889900');
});

test('extractUtrFromOcrText ignores +91 mobile numbers, timestamps, and bogus repeated digits', () => {
  const noisyOcr = `
    Receipt generated 202701011430
    Contact +91 9876543210 or 919876543210
    Dummy: 000000000000
    439011223344
  `;
  const res = extractUtrFromOcrText(noisyOcr);
  assert.equal(res.utr, '439011223344');
  assert.equal(res.source, 'FALLBACK');
});

test('extractUtrFromOcrText returns NONE when no valid 12-digit UTR exists', () => {
  const res = extractUtrFromOcrText('Paid ₹5,000 via UPI Ref 919876543210 and 111111111111');
  assert.equal(res.utr, null);
  assert.equal(res.source, 'NONE');
});
