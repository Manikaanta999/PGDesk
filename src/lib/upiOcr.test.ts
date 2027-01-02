import assert from 'node:assert/strict';
import test from 'node:test';
import { extractAmountFromOcrText, extractUtrFromOcrText } from './upiOcr.ts';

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

test('extractAmountFromOcrText reads ₹80 and ₹3,000.00 cleanly across GPay, PhonePe, and Paytm while ignoring phone/UTR/cashback', () => {
  const gpaySmall = `
    Paid to Sri Sai Hostel
    ₹80
    Completed
    02 Jan 2027, 09:30 AM
    UPI transaction ID
    631198442019
    Phone: +91 9876543210
  `;
  assert.deepEqual(extractAmountFromOcrText(gpaySmall), {
    amount: 80,
    confidence: 'HIGH',
    rawCandidates: [80],
  });

  const phonePeComma = `
    Payment Successful
    Rs. 3,000.00
    Paid to Hostel PG
    Cashback ₹10
    UTR: 5012 8844 9021
  `;
  assert.equal(extractAmountFromOcrText(phonePeComma).amount, 3000);
  assert.equal(extractAmountFromOcrText(phonePeComma).confidence, 'HIGH');

  const paytmInr = `
    Sent Successfully
    INR 6500
    UPI Ref. No: 412377889900
  `;
  assert.equal(extractAmountFromOcrText(paytmInr).amount, 6500);
  assert.equal(extractAmountFromOcrText(paytmInr).confidence, 'HIGH');
});

test('extractAmountFromOcrText falls back to MEDIUM/LOW confidence when currency symbol is missed by OCR', () => {
  const blurryMedium = `
    Paid to Hostel Owner
    ? 80.00
    Completed
    02/01/2027 10:15
    UTR 402918273645
  `;
  const mediumRes = extractAmountFromOcrText(blurryMedium);
  assert.equal(mediumRes.amount, 80);
  assert.equal(mediumRes.confidence, 'MEDIUM');

  const completedHero = `
    Completed
    3000
    UPI Ref 402918273645
    02/01/2027
  `;
  const completedRes = extractAmountFromOcrText(completedHero);
  assert.equal(completedRes.amount, 3000);
  assert.equal(completedRes.confidence, 'MEDIUM');

  const isolatedLow = `
    Hello
    1250
    Done
  `;
  const isolatedLowRes = extractAmountFromOcrText(isolatedLow);
  assert.equal(isolatedLowRes.amount, 1250);
  assert.equal(isolatedLowRes.confidence, 'LOW');
});

test('extractAmountFromOcrText catches wide PhonePe rows, Paytm Rupees words, misread symbols, and ignores room/balance lines', () => {
  const phonePeWide = `
    Transaction Successful
    Paid to Sri Sai Boys Hostel       500
    UPI Lite balance ₹200
    Room 101 Bed 2
    UTR: 501288449021
  `;
  const wideRes = extractAmountFromOcrText(phonePeWide);
  assert.equal(wideRes.amount, 500);
  assert.equal(wideRes.confidence, 'HIGH');

  const paytmWords = `
    Paid Successfully
    Z 500
    Rupees Five Hundred Only
    UPI Ref. No: 412377889900
  `;
  const wordsRes = extractAmountFromOcrText(paytmWords);
  assert.equal(wordsRes.amount, 500);
  assert.equal(wordsRes.confidence, 'HIGH');

  const rupeeThreeThousandWords = `
    Paid Successfully
    Rupees Three Thousand Only
  `;
  assert.equal(extractAmountFromOcrText(rupeeThreeThousandWords).amount, 3000);

  const nextLineHero = `
    Paid to Hostel Owner
    80
    Completed
    2 Jan 2027, 4:05 pm
  `;
  const heroRes = extractAmountFromOcrText(nextLineHero);
  assert.equal(heroRes.amount, 80);
  assert.equal(heroRes.confidence, 'MEDIUM');
});
