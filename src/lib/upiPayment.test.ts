import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildUpiAppIntentUrls,
  buildUpiPaymentUri,
  isValidUpiVpa,
  resolveOrganizationPaymentMethods,
  syncLegacyOrgPaymentFields,
} from './upiPayment.ts';
import { updateSettingsSchema } from './validation.ts';

if (!process.env.DATABASE_URL && !process.env.SQL_HOST) {
  process.env.SQL_HOST = '127.0.0.1';
  process.env.SQL_PORT = '1';
  process.env.SQL_DB_NAME = 'upi_payment_test_unused';
  process.env.SQL_USER = 'upi_payment_test_unused';
  process.env.SQL_PASSWORD = 'upi_payment_test_unused';
}

const [{ createPatchSettingsHandler }, { createGetBillingPaymentMethodsHandler }] = await Promise.all([
  import('../server/routes/operations.ts'),
  import('../server/routes/billing.ts'),
]);

test('buildUpiPaymentUri and buildUpiAppIntentUrls validate VPAs, prevent query injection, and support partial amounts', () => {
  assert.equal(isValidUpiVpa('hostel@okhdfcbank'), true);
  assert.equal(isValidUpiVpa('bad@upi&am=1'), false);
  assert.equal(isValidUpiVpa('not-a-vpa'), false);
  assert.equal(buildUpiPaymentUri({ upiId: 'bad@upi&am=1', amount: 3000 }), null);

  const uri = buildUpiPaymentUri({
    upiId: 'srisai@okhdfcbank',
    payeeName: 'Sri Sai & Boys=PG',
    amount: 3000,
    note: 'INV-101?am=1',
  });
  assert.ok(uri);
  assert.ok(uri.startsWith('upi://pay?'));
  assert.ok(uri.includes('pa=srisai%40okhdfcbank'));
  assert.ok(uri.includes('am=3000.00'));
  assert.ok(uri.includes('cu=INR'));
  assert.equal(uri.includes('+'), false, 'Spaces use %20 instead of +');
  assert.equal(uri.includes('am=1'), false, 'Injected am=1 parameter must be stripped');

  const intents = buildUpiAppIntentUrls({
    upiId: 'srisai@okhdfcbank',
    payeeName: 'Sri Sai PG',
    amount: 3000,
    note: 'INV-101 Rent',
  });
  assert.ok(intents);
  assert.ok(intents.upiUri.startsWith('upi://pay?'));
  assert.ok(intents.gpayUri.startsWith('tez://upi/pay?'));
  assert.ok(intents.phonepeUri.startsWith('phonepe://pay?'));
  assert.ok(intents.paytmUri.startsWith('paytmmp://pay?'));
});

test('resolveOrganizationPaymentMethods falls back immediately to legacy upiId and normalizes multi-bank/UPI configs', () => {
  const legacyOnly = resolveOrganizationPaymentMethods(
    { upiId: 'legacy@okicici', upiPayeeName: 'Green Nest PG', bankDetails: 'HDFC 12345' },
    { activeOnly: true }
  );
  assert.equal(legacyOnly.length, 2);
  assert.equal(legacyOnly[0].upiId, 'legacy@okicici');
  assert.equal(legacyOnly[0].isDefault, true);

  const multi = resolveOrganizationPaymentMethods(
    {
      upiId: 'old@upi',
      paymentMethods: [
        { id: 'bank-1', label: 'HDFC Main Bank', kind: 'BANK', bankName: 'HDFC Bank', accountNumber: '1111222233', ifsc: 'HDFC0001234', upiId: 'hdfc@okhdfcbank', payeeName: 'Hostel', isDefault: false, isActive: true },
        { id: 'bank-2', label: 'ICICI Backup Bank', kind: 'BANK', bankName: 'ICICI Bank', accountNumber: '9999888877', ifsc: 'ICIC0000123', upiId: 'icici@okicici', payeeName: 'Hostel', isDefault: true, isActive: false },
        { id: 'qr-1', label: 'Counter QR', kind: 'QR', qrImageUrl: '/api/files/15', isDefault: false, isActive: true },
      ],
    },
    { activeOnly: true }
  );
  assert.equal(multi.length, 2, 'Paused bank account must be hidden when activeOnly=true');
  assert.equal(multi[0].isDefault, true, 'First active method becomes default when default is paused');

  const synced = syncLegacyOrgPaymentFields(multi, { upiId: 'old@upi', upiPayeeName: 'Old' });
  assert.equal(synced.upiId, 'hdfc@okhdfcbank');
  assert.ok(synced.bankDetails.includes('HDFC Main Bank'));
});

test('updateSettingsSchema and createPatchSettingsHandler reject external QR URLs and enforce PAYMENT_QR file ownership', async () => {
  const basePayload = {
    name: 'Sunrise Hostel',
    brandColor: '#0F766E',
    upiId: 'sunrise@okaxis',
    upiPayeeName: 'Sunrise Hostel',
    billingDayDefault: 1,
    dueDaysAfterInvoice: 5,
    lateFeePerDay: 50,
    graceDays: 3,
    noticePeriodDays: 30,
    phone: '9848012345',
    email: 'owner@sunrise.in',
  };

  const externalQr = updateSettingsSchema.safeParse({
    ...basePayload,
    paymentMethods: [
      { id: 'qr1', label: 'Phishing QR', kind: 'QR', qrImageUrl: 'https://evil.example/qr.png', isDefault: true, isActive: true },
    ],
  });
  assert.equal(externalQr.success, false, 'External QR image URLs must be rejected');

  const handler = createPatchSettingsHandler({
    loadUploadedFilesByIds: async () => [
      {
        id: 77,
        organizationId: 10,
        ownerUserId: 5,
        isPrivate: true,
        status: 'READY',
        category: 'KYC_DOCUMENT', // wrong category!
        mimeType: 'image/png',
      },
    ],
    updateOrganization: async (_orgId, values) => ({ id: 10, ...values } as never),
    recordAudit: async () => {},
  });

  let statusCode = 200;
  let body: Record<string, unknown> = {};
  const res = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: Record<string, unknown>) {
      body = payload;
      return this;
    },
  };

  await handler(
    {
      user: { id: 5, organizationId: 10, role: 'OWNER', email: 'owner@sunrise.in', name: 'Owner' },
      body: {
        ...basePayload,
        paymentMethods: [
          { id: 'qr1', label: 'Counter QR', kind: 'QR', qrImageUrl: '/api/files/77', isDefault: true, isActive: true },
        ],
      },
    } as never,
    res as never
  );

  assert.equal(statusCode, 403);
  assert.match(String(body.error), /verified PNG\/JPG\/WebP payment QR/i);
});

test('createGetBillingPaymentMethodsHandler returns active saved payment accounts for QR collection', async () => {
  const fakeDb = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              upiId: 'main@okicici',
              upiPayeeName: 'Sunrise PG',
              bankDetails: '',
              paymentMethods: [
                { id: 'pm1', label: 'Main HDFC', kind: 'UPI', upiId: 'main@okhdfcbank', isDefault: true, isActive: true },
                { id: 'pm2', label: 'Paused SBI', kind: 'UPI', upiId: 'paused@oksbi', isDefault: false, isActive: false },
              ],
            },
          ],
        }),
      }),
    }),
  };
  const handler = createGetBillingPaymentMethodsHandler(fakeDb as never);
  let jsonBody: Record<string, unknown> = {};
  await handler(
    { user: { id: 5, organizationId: 10, role: 'OWNER' } } as never,
    {
      status() {
        return this;
      },
      json(payload: Record<string, unknown>) {
        jsonBody = payload;
        return this;
      },
    } as never
  );
  const methods = jsonBody.paymentMethods as Array<{ label: string }>;
  assert.equal(methods.length, 1);
  assert.equal(methods[0].label, 'Main HDFC');
});
