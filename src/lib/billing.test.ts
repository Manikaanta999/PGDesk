import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateAdmissionInvoice,
  calculateDepositSettlement,
  calculateGstBreakdown,
  calculateProRataRent,
  canDownloadInvoiceReceipt,
  checkPlanBedLimit,
  checkPlanPropertyLimit,
  computeApprovedPaidAmount,
  computeLateFee,
  deriveInvoiceStatus,
  formatFyInvoiceNumber,
  getIndianFinancialYearLabel,
  reconcileInvoiceWithPayments,
  validateMaskedIdNumber,
} from './billing.ts';
import { getActiveEntitlement, isFeatureAvailable, SUBSCRIPTIONS_ENABLED } from './entitlements.ts';
import { hashToken, isDemoModeEnabled, verifyCronSecret, verifyTokenHash } from './security.ts';
import {
  createTenantSchema,
  moveOutTenantSchema,
  recordPaymentSchema,
  reversePaymentSchema,
  tenantUpiSubmissionSchema,
  updateTenantProfileSchema,
} from './validation.ts';
import { parseDemoVideoSource } from './videoConfig.ts';

test('full month rent when joined in a previous month', () => {
  const res = calculateProRataRent({
    monthlyRent: 12000,
    year: 2026,
    month: 11,
    joinDate: '2026-08-05',
  });

  assert.equal(res.amount, 12000);
  assert.equal(res.isProRata, false);
  assert.equal(res.billableDays, 30);
  assert.equal(res.periodStart, '2026-11-01');
  assert.equal(res.periodEnd, '2026-11-30');
});

test('payment APIs require idempotency keys to prevent duplicate submissions', () => {
  const manualPayment = {
    invoiceId: 1,
    amount: 100,
    method: 'CASH',
    paidAt: '2026-11-26',
  };
  const tenantSubmission = {
    invoiceId: 1,
    amount: 100,
    reference: '123456789012',
  };

  assert.equal(recordPaymentSchema.safeParse(manualPayment).success, false);
  assert.equal(recordPaymentSchema.safeParse({ ...manualPayment, idempotencyKey: 'payment-key-123' }).success, true);
  assert.equal(tenantUpiSubmissionSchema.safeParse(tenantSubmission).success, false);
  assert.equal(
    tenantUpiSubmissionSchema.safeParse({ ...tenantSubmission, idempotencyKey: 'tenant-key-123' }).success,
    true
  );
  assert.equal(reversePaymentSchema.safeParse({ reason: 'wrong payment', idempotencyKey: 'reverse-key-123' }).success, true);
  assert.equal(reversePaymentSchema.safeParse({ reason: 'no', idempotencyKey: 'reverse-key-123' }).success, false);
});

test('rent payment amounts reject zero, negative, fractional, malformed, and out-of-range values', () => {
  const validTenantPayment = { invoiceId: 1, amount: 100, reference: '123456789012', idempotencyKey: 'tenant-key-123' };
  const validOwnerPayment = { invoiceId: 1, amount: 100, method: 'CASH', paidAt: '2026-11-26', idempotencyKey: 'payment-key-123' };

  for (const amount of [0, -1, 1.5, 'not-a-number', 1000001, Number.MAX_SAFE_INTEGER, Number.POSITIVE_INFINITY]) {
    assert.equal(tenantUpiSubmissionSchema.safeParse({ ...validTenantPayment, amount }).success, false, `tenant amount ${String(amount)}`);
    assert.equal(recordPaymentSchema.safeParse({ ...validOwnerPayment, amount }).success, false, `owner amount ${String(amount)}`);
  }
  assert.equal(tenantUpiSubmissionSchema.safeParse({ ...validTenantPayment, amount: '100' }).success, true);
});

test('rent, invoice, reversal, and deposit contracts remain whole rupees', () => {
  const admission = {
    name: 'Test Resident', phone: '9876501234', propertyId: 1, bedId: 1, joinDate: '2026-11-01',
    monthlyRent: 12000, securityDeposit: 24000, idempotencyKey: 'admission-currency-01',
  };
  assert.equal(createTenantSchema.safeParse(admission).success, true);
  for (const amount of [0, -1, 12000.5, 200001, Number.MAX_SAFE_INTEGER]) {
    assert.equal(createTenantSchema.safeParse({ ...admission, monthlyRent: amount }).success, false);
  }
  assert.equal(createTenantSchema.safeParse({ ...admission, securityDeposit: 0 }).success, true);
  for (const amount of [-1, 1.5, 500001, Number.MAX_SAFE_INTEGER]) {
    assert.equal(createTenantSchema.safeParse({ ...admission, securityDeposit: amount }).success, false);
  }

  const moveOut = { leaveDate: '2026-11-30', depositStatus: 'REFUNDED' as const };
  assert.equal(moveOutTenantSchema.safeParse(moveOut).success, true);
  for (const amount of [-1, 12.5, 500001, Number.MAX_SAFE_INTEGER]) {
    assert.equal(moveOutTenantSchema.safeParse({ ...moveOut, depositDeductions: amount }).success, false);
  }
  assert.equal(moveOutTenantSchema.safeParse({ ...moveOut, depositDeductions: 0 }).success, true);

  const reversal = reversePaymentSchema.safeParse({ reason: 'Duplicate receipt correction', idempotencyKey: 'reverse-currency-01' });
  assert.equal(reversal.success, true);
  if (reversal.success) assert.equal('amount' in reversal.data, false, 'reversal amount is derived from the immutable original payment');
});

test('rent calculation and balances round at whole-rupee boundaries', () => {
  const proRata = calculateProRataRent({ monthlyRent: 10001, year: 2026, month: 11, joinDate: '2026-11-16' });
  assert.equal(proRata.amount, 5001, 'half-rupee pro-rata result rounds to a whole rupee');
  assert.equal(Number.isSafeInteger(proRata.amount), true);

  const invoice = calculateAdmissionInvoice({
    monthlyRent: 10001, joinDate: '2026-11-16', gstRatePct: 18, dueDaysAfterInvoice: 5, asOfDate: '2026-11-16',
  });
  assert.equal(Number.isSafeInteger(invoice.amount), true);
  assert.equal(Number.isSafeInteger(invoice.taxableValue), true);
  assert.equal(Number.isSafeInteger(invoice.cgstAmount), true);
  assert.equal(Number.isSafeInteger(invoice.sgstAmount), true);
  assert.equal(invoice.amount, invoice.taxableValue + invoice.cgstAmount + invoice.sgstAmount);

  const settled = calculateDepositSettlement({
    securityDeposit: 24000, unpaidInvoicesBalance: 5001, damageOrNoticeDeductions: 1000,
  });
  assert.deepEqual(settled, {
    grossDeposit: 24000, totalDeductions: 6001, netRefundable: 17999, netPayableByTenant: 0, suggestedStatus: 'PARTIAL_REFUND',
  });

  const reversed = reconcileInvoiceWithPayments(
    { amount: 10001, dueDate: '2026-11-30' },
    [
      { amount: 5001, approvalStatus: 'APPROVED' },
      { amount: -5001, approvalStatus: 'APPROVED' },
      { amount: 5000, approvalStatus: 'PENDING_APPROVAL' },
    ],
    '2026-11-20'
  );
  assert.deepEqual(reversed, { paidAmount: 0, balanceDue: 10001, status: 'UNPAID', approvedCount: 1 });
});

test('approved payment reversals reduce collected rent without rewriting the original payment', () => {
  const payments = [
    { amount: 500, approvalStatus: 'APPROVED' },
    { amount: -200, approvalStatus: 'APPROVED' },
    { amount: 100, approvalStatus: 'PENDING_APPROVAL' },
  ];

  assert.equal(computeApprovedPaidAmount(payments), 300);
  assert.deepEqual(
    reconcileInvoiceWithPayments({ amount: 600, dueDate: '2026-11-30' }, payments, '2026-11-20'),
    { paidAmount: 300, balanceDue: 300, status: 'PARTIAL', approvedCount: 1 }
  );
  assert.equal(computeApprovedPaidAmount([{ amount: 400, approvalStatus: 'APPROVED' }, { amount: -400, approvalStatus: 'APPROVED' }]), 0);
});

test('pro-rata rent for mid-month join in a 30-day month', () => {
  // Joined Nov 16 -> 15 days (16..30 inclusive) out of 30 => 50%
  const res = calculateProRataRent({
    monthlyRent: 14000,
    year: 2026,
    month: 11,
    joinDate: '2026-11-16',
  });
  assert.equal(res.isProRata, true);
  assert.equal(res.billableDays, 15);
  assert.equal(res.amount, 7000);
});

test('pro-rata rent for mid-month leave in a 31-day month', () => {
  const res = calculateProRataRent({
    monthlyRent: 15500,
    year: 2026,
    month: 10,
    joinDate: '2026-06-01',
    leaveDate: '2026-10-10',
  });
  assert.equal(res.isProRata, true);
  assert.equal(res.billableDays, 10);
  assert.equal(res.amount, 5000);
});

test('pro-rata handles joining and leaving in the same month', () => {
  const res = calculateProRataRent({
    monthlyRent: 12000,
    year: 2026,
    month: 11,
    joinDate: '2026-11-10',
    leaveDate: '2026-11-19',
  });
  assert.equal(res.isProRata, true);
  assert.equal(res.billableDays, 10);
  assert.equal(res.amount, 4000);
});

test('computeLateFee respects grace days and balance due', () => {
  assert.equal(
    computeLateFee({
      dueDate: '2026-11-05',
      asOfDate: '2026-11-08',
      graceDays: 3,
      lateFeePerDay: 100,
      balanceDue: 12000,
    }),
    0
  );
  assert.equal(
    computeLateFee({
      dueDate: '2026-11-05',
      asOfDate: '2026-11-11',
      graceDays: 3,
      lateFeePerDay: 100,
      balanceDue: 12000,
    }),
    300
  );
  assert.equal(
    computeLateFee({
      dueDate: '2026-11-05',
      asOfDate: '2026-11-11',
      graceDays: 3,
      lateFeePerDay: 100,
      balanceDue: 0,
    }),
    0
  );
});

test('deriveInvoiceStatus resolves PAID, PARTIAL, UNPAID, and OVERDUE accurately', () => {
  assert.equal(
    deriveInvoiceStatus({ amount: 12000, paidAmount: 12000, dueDate: '2026-11-05', asOfDate: '2026-11-10' }),
    'PAID'
  );
  assert.equal(
    deriveInvoiceStatus({ amount: 12000, paidAmount: 6000, dueDate: '2026-11-15', asOfDate: '2026-11-10' }),
    'PARTIAL'
  );
  assert.equal(
    deriveInvoiceStatus({ amount: 12000, paidAmount: 6000, dueDate: '2026-11-05', asOfDate: '2026-11-10' }),
    'OVERDUE'
  );
  assert.equal(
    deriveInvoiceStatus({ amount: 12000, paidAmount: 0, dueDate: '2026-11-15', asOfDate: '2026-11-10' }),
    'UNPAID'
  );
  assert.equal(
    deriveInvoiceStatus({ amount: 12000, paidAmount: 0, dueDate: '2026-11-05', asOfDate: '2026-11-10' }),
    'OVERDUE'
  );
});

test('reconcileInvoiceWithPayments computes paidAmount and status strictly from APPROVED transactions', () => {
  const unpaid = reconcileInvoiceWithPayments(
    { amount: 6000, dueDate: '2026-11-20' },
    [
      { amount: 6000, approvalStatus: 'PENDING_APPROVAL' },
      { amount: 3000, approvalStatus: 'REJECTED' },
    ],
    '2026-11-16'
  );
  assert.equal(unpaid.paidAmount, 0);
  assert.equal(unpaid.balanceDue, 6000);
  assert.equal(unpaid.status, 'UNPAID');
  assert.equal(unpaid.approvedCount, 0);
  assert.equal(canDownloadInvoiceReceipt({ paidAmount: unpaid.paidAmount, approvedCount: unpaid.approvedCount }), false);

  const partial = reconcileInvoiceWithPayments(
    { amount: 6000, dueDate: '2026-11-20' },
    [
      { amount: 3000, approvalStatus: 'APPROVED' },
      { amount: 3000, approvalStatus: 'PENDING_APPROVAL' },
    ],
    '2026-11-16'
  );
  assert.equal(partial.paidAmount, 3000);
  assert.equal(partial.balanceDue, 3000);
  assert.equal(partial.status, 'PARTIAL');
  assert.equal(partial.approvedCount, 1);
  assert.equal(canDownloadInvoiceReceipt({ paidAmount: partial.paidAmount, approvedCount: partial.approvedCount }), true);

  const paid = reconcileInvoiceWithPayments(
    { amount: 6000, dueDate: '2026-11-10' },
    [
      { amount: 3000, approvalStatus: 'APPROVED' },
      { amount: 3000, approvalStatus: 'APPROVED' },
    ],
    '2026-11-16'
  );
  assert.equal(paid.paidAmount, 6000);
  assert.equal(paid.balanceDue, 0);
  assert.equal(paid.status, 'PAID');
  assert.equal(computeApprovedPaidAmount([{ amount: 2000, approvalStatus: 'APPROVED' }]), 2000);
});

test('calculateAdmissionInvoice creates UNPAID joining invoice with pro-rata and due date', () => {
  const fullMonth = calculateAdmissionInvoice({
    monthlyRent: 6000,
    joinDate: '2026-11-01',
    dueDaysAfterInvoice: 5,
    asOfDate: '2026-11-01',
  });
  assert.equal(fullMonth.amount, 6000);
  assert.equal(fullMonth.isProRata, false);
  assert.equal(fullMonth.dueDate, '2026-11-06');
  assert.equal(fullMonth.status, 'UNPAID');

  const midMonth = calculateAdmissionInvoice({
    monthlyRent: 6000,
    joinDate: '2026-11-16',
    dueDaysAfterInvoice: 5,
    asOfDate: '2026-11-16',
  });
  assert.equal(midMonth.amount, 3000);
  assert.equal(midMonth.isProRata, true);
  assert.equal(midMonth.billableDays, 15);
  assert.equal(midMonth.dueDate, '2026-11-21');
  assert.equal(midMonth.status, 'UNPAID');
});

test('calculateDepositSettlement computes refundable and payable amounts', () => {
  const partial = calculateDepositSettlement({
    securityDeposit: 20000,
    unpaidInvoicesBalance: 5000,
    damageOrNoticeDeductions: 1500,
  });
  assert.equal(partial.netRefundable, 13500);
  assert.equal(partial.netPayableByTenant, 0);
  assert.equal(partial.suggestedStatus, 'PARTIAL_REFUND');

  const deficit = calculateDepositSettlement({
    securityDeposit: 10000,
    unpaidInvoicesBalance: 12000,
    damageOrNoticeDeductions: 1000,
  });
  assert.equal(deficit.netRefundable, 0);
  assert.equal(deficit.netPayableByTenant, 3000);
  assert.equal(deficit.suggestedStatus, 'FORFEITED');
});

test('Indian financial year label and sequential invoice formatting', () => {
  assert.equal(getIndianFinancialYearLabel(2026, 4), '2026-27');
  assert.equal(getIndianFinancialYearLabel(2027, 3), '2026-27');
  assert.equal(formatFyInvoiceNumber('pgd', 2026, 11, 42), 'PGD/2026-27/0042');
  assert.equal(formatFyInvoiceNumber('PGD', 2027, 2, 1), 'PGD/2026-27/0001');
});

test('calculateGstBreakdown splits CGST and SGST accurately', () => {
  const zero = calculateGstBreakdown(12000, 0);
  assert.equal(zero.totalWithGst, 12000);
  assert.equal(zero.cgstAmount, 0);
  assert.equal(zero.sgstAmount, 0);

  const gst12 = calculateGstBreakdown(10000, 12);
  assert.equal(gst12.cgstRatePct, 6);
  assert.equal(gst12.sgstRatePct, 6);
  assert.equal(gst12.cgstAmount, 600);
  assert.equal(gst12.sgstAmount, 600);
  assert.equal(gst12.totalWithGst, 11200);
});

test('free-access model unlocks basic property and bed operations when subscriptions are disabled', () => {
  assert.equal(SUBSCRIPTIONS_ENABLED, false);
  assert.equal(checkPlanPropertyLimit({ planTier: 'STARTER', currentProperties: 5 }).allowed, true);
  assert.equal(checkPlanBedLimit({ planTier: 'STARTER', currentBeds: 200, bedsToAdd: 20 }).allowed, true);
  assert.equal(isFeatureAvailable('hostels', 'STARTER'), true);
  assert.equal(getActiveEntitlement('STARTER').label, 'Free Access');

  // Future tier limits remain cleanly testable when subscriptions are enabled
  assert.equal(
    checkPlanPropertyLimit({ planTier: 'STARTER', currentProperties: 1, enforceSubscriptionLimits: true }).allowed,
    false
  );
  assert.equal(
    checkPlanPropertyLimit({ planTier: 'GROWTH', currentProperties: 1, enforceSubscriptionLimits: true }).allowed,
    true
  );
  assert.equal(
    checkPlanBedLimit({ planTier: 'STARTER', currentBeds: 34, bedsToAdd: 2, enforceSubscriptionLimits: true }).allowed,
    false
  );
  assert.equal(
    checkPlanBedLimit({ planTier: 'STARTER', currentBeds: 32, bedsToAdd: 3, enforceSubscriptionLimits: true }).allowed,
    true
  );
  assert.equal(
    checkPlanBedLimit({ planTier: 'ENTERPRISE', currentBeds: 500, bedsToAdd: 10, enforceSubscriptionLimits: true }).allowed,
    true
  );
});

test('parseDemoVideoSource parses placeholder, MP4, YouTube, and Vimeo URLs', () => {
  assert.deepEqual(parseDemoVideoSource(''), { type: 'placeholder' });
  assert.deepEqual(parseDemoVideoSource('https://cdn.example.com/demo.mp4'), {
    type: 'mp4',
    src: 'https://cdn.example.com/demo.mp4',
  });
  assert.deepEqual(parseDemoVideoSource('/videos/pgdesk.mp4'), {
    type: 'mp4',
    src: '/videos/pgdesk.mp4',
  });
  assert.deepEqual(parseDemoVideoSource('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), {
    type: 'embed',
    src: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0',
  });
  assert.deepEqual(parseDemoVideoSource('https://youtu.be/abc123XYZ'), {
    type: 'embed',
    src: 'https://www.youtube-nocookie.com/embed/abc123XYZ?rel=0',
  });
  assert.deepEqual(parseDemoVideoSource('https://vimeo.com/123456789'), {
    type: 'embed',
    src: 'https://player.vimeo.com/video/123456789',
  });
});

test('validateMaskedIdNumber rejects full 12-digit Aadhaar and accepts masked format', () => {
  assert.equal(validateMaskedIdNumber('Aadhaar', '451289014512').valid, false);
  assert.equal(validateMaskedIdNumber('Aadhaar', '4512-8901-4512').valid, false);
  assert.equal(validateMaskedIdNumber('Aadhaar', 'XXXX-XXXX-4512').valid, true);
  assert.equal(validateMaskedIdNumber('Passport', 'Z4918201').valid, true);
});

test('security helpers: demo mode gating, OTP token hash, and cron secret check', () => {
  assert.equal(isDemoModeEnabled({ NODE_ENV: 'production' } as NodeJS.ProcessEnv), false);
  assert.equal(isDemoModeEnabled({ NODE_ENV: 'production', ENABLE_DEMO_MODE: 'true' } as NodeJS.ProcessEnv), false);
  assert.equal(isDemoModeEnabled({ NODE_ENV: 'development' } as NodeJS.ProcessEnv), false);
  assert.equal(isDemoModeEnabled({ NODE_ENV: 'development', ENABLE_DEMO_MODE: 'true' } as NodeJS.ProcessEnv), true);

  const otpHash = hashToken('482910');
  assert.equal(verifyTokenHash('482910', otpHash), true);
  assert.equal(verifyTokenHash('000000', otpHash), false);

  assert.equal(verifyCronSecret('Bearer super-secret-cron-key', 'super-secret-cron-key'), true);
  assert.equal(verifyCronSecret('Bearer wrong-key', 'super-secret-cron-key'), false);
  assert.equal(verifyCronSecret(undefined, 'super-secret-cron-key'), false);
});

test('createTenantSchema requires an idempotency key and omits legacy admission payment fields', () => {
  const minimal = createTenantSchema.safeParse({
    name: 'Kiran Rao',
    phone: '9876501234',
    propertyId: 1,
    bedId: 2,
    joinDate: '2026-11-14',
    monthlyRent: 6000,
    securityDeposit: 12000,
    idempotencyKey: 'admission-request-01',
  });
  assert.equal(minimal.success, true);
  if (minimal.success) {
    assert.equal(minimal.data.generateJoiningInvoice, true);
    assert.equal(minimal.data.emergencyContactName, '');
    assert.equal(minimal.data.emergencyContactPhone, '');
    assert.equal(minimal.data.idNumberMasked, '');
  }

  const missingPaidAmount = createTenantSchema.safeParse({
    name: 'Kiran Rao',
    phone: '9876501234',
    propertyId: 1,
    bedId: 2,
    joinDate: '2026-11-14',
    monthlyRent: 6000,
    securityDeposit: 12000,
    idempotencyKey: 'admission-request-02',
    paymentOption: 'PAYMENT_RECEIVED',
    initialPaymentAmount: 0,
    initialPaymentMethod: 'UPI',
    initialPaymentDate: '2026-11-14',
  });
  assert.equal(missingPaidAmount.success, true);
  if (missingPaidAmount.success) {
    assert.equal('paymentOption' in missingPaidAmount.data, false);
    assert.equal('initialPaymentAmount' in missingPaidAmount.data, false);
  }

  const validPartialAdmission = createTenantSchema.safeParse({
    name: 'Kiran Rao',
    phone: '9876501234',
    propertyId: 1,
    bedId: 2,
    joinDate: '2026-11-14',
    monthlyRent: 6000,
    securityDeposit: 12000,
    idempotencyKey: 'admission-request-03',
    paymentOption: 'PAYMENT_RECEIVED',
    initialPaymentAmount: 3000,
    initialPaymentMethod: 'CASH',
    initialPaymentDate: '2026-11-14',
  });
  assert.equal(validPartialAdmission.success, true);
  if (validPartialAdmission.success) {
    assert.equal('paymentOption' in validPartialAdmission.data, false);
    assert.equal('initialPaymentAmount' in validPartialAdmission.data, false);
  }

  const missingIdempotencyKey = createTenantSchema.safeParse({
    name: 'Kiran Rao',
    phone: '9876501234',
    propertyId: 1,
    bedId: 2,
    joinDate: '2026-11-14',
    monthlyRent: 6000,
    securityDeposit: 12000,
  });
  assert.equal(missingIdempotencyKey.success, false);

  const badAadhaar = createTenantSchema.safeParse({
    name: 'Kiran Rao',
    phone: '9876501234',
    propertyId: 1,
    bedId: 2,
    idType: 'Aadhaar',
    idNumberMasked: '123456789012',
    joinDate: '2026-11-14',
    monthlyRent: 6000,
    securityDeposit: 12000,
    idempotencyKey: 'admission-request-04',
  });
  assert.equal(badAadhaar.success, false);
});

test('updateTenantProfileSchema validates profile updates and masked Aadhaar when provided', () => {
  const okProfile = updateTenantProfileSchema.safeParse({
    name: 'Kiran Rao',
    phone: '9876501234',
    occupation: 'Software Engineer',
    companyOrCollege: 'Razorpay',
    permanentAddress: '12 MG Road, Mysuru',
    emergencyContactName: 'Suresh Rao',
    emergencyContactPhone: '9845001122',
    idType: 'Aadhaar',
    idNumberMasked: 'XXXX-XXXX-4512',
  });
  assert.equal(okProfile.success, true);

  const badPhone = updateTenantProfileSchema.safeParse({
    name: 'Kiran Rao',
    emergencyContactPhone: '123',
  });
  assert.equal(badPhone.success, false);
});

test('tenantUpiSubmissionSchema requires exact 12 digits when UTR reference is numeric', () => {
  const valid = tenantUpiSubmissionSchema.safeParse({
    invoiceId: 1,
    amount: 5000,
    reference: '631198442019',
    idempotencyKey: 'tenant-utr-12digit-ok',
  });
  assert.equal(valid.success, true);

  for (const shortOrLong of ['123456', '12345678901', '1234567890123', '000000000000']) {
    const res = tenantUpiSubmissionSchema.safeParse({
      invoiceId: 1,
      amount: 5000,
      reference: shortOrLong,
      idempotencyKey: `tenant-utr-${shortOrLong}`,
    });
    assert.equal(res.success, false, `Expected ${shortOrLong} to fail validation`);
  }
});

