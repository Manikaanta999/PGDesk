import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { encryptToken } from './utils/tokenCrypto.ts';
import {
  buildWhatsAppTemplateRequest,
  normalizeWhatsAppPhone,
  sendTemplateMessage,
  sendWhatsAppCloudMessage,
  type OrganizationWhatsAppSenderRecord,
  type WhatsAppEnvironment,
  type WhatsAppNotificationInput,
} from './whatsappCloudApi.ts';

const environment: WhatsAppEnvironment = {
  WHATSAPP_ACCESS_TOKEN: 'test-token',
  WHATSAPP_PHONE_NUMBER_ID: '123456789',
  WHATSAPP_GRAPH_API_VERSION: 'v99.0',
  WHATSAPP_TEMPLATE_LANGUAGE_CODE: 'en',
  WHATSAPP_DEFAULT_COUNTRY_CODE: '91',
  WHATSAPP_TEMPLATE_RENT_REMINDER: 'rent_reminder',
};

const rentReminder: WhatsAppNotificationInput = {
  type: 'RENT_REMINDER',
  recipient: '09876543210',
  propertyName: 'Maple House',
  invoiceNumber: 'INV-9',
  amountDue: 12000,
  dueDate: '2026-04-01',
  reminderKind: 'BEFORE_DUE',
};

function response(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status });
}

test('normalizes local and international numbers to E.164 and rejects invalid input', () => {
  assert.equal(normalizeWhatsAppPhone('09876543210', '91'), '+919876543210');
  assert.equal(normalizeWhatsAppPhone('+1 (202) 555-0100', '91'), '+12025550100');
  assert.equal(normalizeWhatsAppPhone('00 44 20 7946 0958', '91'), '+442079460958');
  assert.equal(normalizeWhatsAppPhone('not a number', '91'), null);
});

test('builds typed template payloads for all four notification types', () => {
  const payment: WhatsAppNotificationInput = {
    type: 'PAYMENT_CONFIRMATION',
    recipient: '+919876543210',
    propertyName: 'Maple House',
    amountPaid: 1000,
    paidDate: '2026-04-01',
    receiptNumber: 'R-9',
  };
  const admission: WhatsAppNotificationInput = {
    type: 'TENANT_ADMISSION',
    recipient: '+919876543210',
    propertyName: 'Maple House',
    tenantName: 'A. Tenant',
    roomLabel: 'A-12',
    joinDate: '2026-04-01',
  };
  const complaint: WhatsAppNotificationInput = {
    type: 'COMPLAINT_STATUS',
    recipient: '+919876543210',
    propertyName: 'Maple House',
    complaintTitle: 'Water supply',
    status: 'Resolved',
  };
  const cases: Array<[WhatsAppNotificationInput, string, string[]]> = [
    [rentReminder, 'rent_reminder', ['Maple House', 'INV-9', '12000', '2026-04-01', 'upcoming']],
    [payment, 'payment_confirmation', ['Maple House', '1000', '2026-04-01', 'R-9']],
    [admission, 'tenant_admission', ['Maple House', 'A. Tenant', 'A-12', '2026-04-01']],
    [complaint, 'complaint_status', ['Maple House', 'Water supply', 'Resolved']],
  ];

  for (const [input, template, expectedParameters] of cases) {
    const body = buildWhatsAppTemplateRequest(input, template, 'en', '91');
    assert.ok(body);
    assert.equal(body.to, '919876543210');
    assert.equal(body.template.name, template);
    assert.deepEqual(
      body.template.components?.[0]?.parameters.map((parameter) => parameter.text),
      expectedParameters
    );
  }
});

test('returns only the actual message ID when Meta confirms acceptance', async () => {
  let requestBody: unknown;
  const result = await sendWhatsAppCloudMessage(rentReminder, {
    environment,
    fetchImplementation: async (_url, init) => {
      requestBody = JSON.parse(String(init?.body));
      return response({ messages: [{ id: 'wamid.actual-123' }] });
    },
  });
  assert.deepEqual(result, {
    kind: 'accepted',
    channel: 'whatsapp',
    messageId: 'wamid.actual-123',
  });
  assert.equal(
    (requestBody as { template: { name: string } }).template.name,
    'rent_reminder'
  );
});

test('runtime selects each configured non-rent template environment variable', async () => {
  const cases: Array<{
    input: WhatsAppNotificationInput;
    environmentKey:
      | 'WHATSAPP_TEMPLATE_PAYMENT_CONFIRMATION'
      | 'WHATSAPP_TEMPLATE_TENANT_ADMISSION'
      | 'WHATSAPP_TEMPLATE_COMPLAINT_STATUS';
    templateName: string;
  }> = [
    {
      input: {
        type: 'PAYMENT_CONFIRMATION',
        recipient: '+919876543210',
        propertyName: 'Maple House',
        amountPaid: 1000,
        paidDate: '2026-04-01',
        receiptNumber: 'R-9',
      },
      environmentKey: 'WHATSAPP_TEMPLATE_PAYMENT_CONFIRMATION',
      templateName: 'payment_confirmed',
    },
    {
      input: {
        type: 'TENANT_ADMISSION',
        recipient: '+919876543210',
        propertyName: 'Maple House',
        tenantName: 'A. Tenant',
        roomLabel: 'A-12',
        joinDate: '2026-04-01',
      },
      environmentKey: 'WHATSAPP_TEMPLATE_TENANT_ADMISSION',
      templateName: 'tenant_admitted',
    },
    {
      input: {
        type: 'COMPLAINT_STATUS',
        recipient: '+919876543210',
        propertyName: 'Maple House',
        complaintTitle: 'Water supply',
        status: 'Resolved',
      },
      environmentKey: 'WHATSAPP_TEMPLATE_COMPLAINT_STATUS',
      templateName: 'complaint_update',
    },
  ];

  for (const { input, environmentKey, templateName } of cases) {
    let requestBody: unknown;
    const result = await sendWhatsAppCloudMessage(input, {
      environment: { ...environment, [environmentKey]: templateName },
      fetchImplementation: async (_url, init) => {
        requestBody = JSON.parse(String(init?.body));
        return response({ messages: [{ id: 'wamid.runtime-test' }] });
      },
    });
    assert.equal(result.kind, 'accepted');
    assert.equal(
      (requestBody as { template: { name: string } }).template.name,
      templateName
    );
  }
});

test('classifies permanent, retryable, and ambiguous HTTP outcomes safely', async () => {
  const outcomes = [
    [400, 'rejected'],
    [429, 'retryable'],
    [408, 'ambiguous'],
    [409, 'ambiguous'],
    [503, 'ambiguous'],
  ] as const;
  for (const [status, kind] of outcomes) {
    const result = await sendWhatsAppCloudMessage(rentReminder, {
      environment,
      fetchImplementation: async () => response({}, status),
    });
    assert.equal(result.kind, kind, `HTTP ${status}`);
  }
});

test('reports missing runtime configuration as unavailable without making a request', async () => {
  let called = false;
  const result = await sendWhatsAppCloudMessage(rentReminder, {
    environment: {},
    fetchImplementation: async () => {
      called = true;
      return response({});
    },
  });
  assert.equal(result.kind, 'unavailable');
  assert.equal(called, false);
});

test('local authentication test mode blocks configured WhatsApp delivery', async () => {
  let called = false;
  const result = await sendWhatsAppCloudMessage(rentReminder, {
    environment: { ...environment, PGDESK_AUTH_TEST_MODE: 'true' },
    fetchImplementation: async () => {
      called = true;
      return response({ messages: [{ id: 'unexpected' }] });
    },
  });

  assert.equal(result.kind, 'unavailable');
  assert.equal(called, false);
});

test('treats a successful but malformed response as ambiguous', async () => {
  const result = await sendWhatsAppCloudMessage(rentReminder, {
    environment,
    fetchImplementation: async () => response({ messages: [{}] }),
  });
  assert.deepEqual(result, { kind: 'ambiguous', channel: 'whatsapp', reason: 'malformed' });
});

test('network failures and timeouts are ambiguous and bounded', async () => {
  const networkResult = await sendWhatsAppCloudMessage(rentReminder, {
    environment,
    fetchImplementation: async () => {
      throw new Error('test network error');
    },
  });
  assert.deepEqual(networkResult, { kind: 'ambiguous', channel: 'whatsapp', reason: 'network' });

  const startedAt = Date.now();
  const timeoutResult = await sendWhatsAppCloudMessage(rentReminder, {
    environment,
    timeoutMs: 15,
    fetchImplementation: async () => new Promise<Response>(() => {}),
  });
  assert.deepEqual(timeoutResult, { kind: 'ambiguous', channel: 'whatsapp', reason: 'timeout' });
  assert.ok(Date.now() - startedAt < 1000);
});

test('returns permanent rejection for invalid phone numbers before any request', async () => {
  let called = false;
  const result = await sendWhatsAppCloudMessage(
    { ...rentReminder, recipient: 'invalid' },
    {
      environment,
      fetchImplementation: async () => {
        called = true;
        return response({});
      },
    }
  );
  assert.equal(result.kind, 'rejected');
  assert.equal(called, false);
});

test('keeps non-rent template configuration optional until that producer is wired', async () => {
  const input: WhatsAppNotificationInput = {
    type: 'PAYMENT_CONFIRMATION',
    recipient: '+919876543210',
    propertyName: 'Maple House',
    amountPaid: 1000,
    paidDate: '2026-04-01',
    receiptNumber: 'R-9',
  };
  const result = await sendWhatsAppCloudMessage(input, {
    environment,
    fetchImplementation: async () => response({ messages: [{ id: 'unused' }] }),
  });
  assert.equal(result.kind, 'unavailable');
});

test('sendTemplateMessage routes via connected org WABA token, falls back when allowed, skips when disconnected, and maps Meta errors 131042 & 132001', async () => {
  const encKey = crypto.randomBytes(32).toString('hex');
  const orgEnv: WhatsAppEnvironment = {
    ...environment,
    WHATSAPP_TOKEN_ENCRYPTION_KEY: encKey,
    META_GRAPH_API_VERSION: 'v22.0',
  };
  const connectedRow: OrganizationWhatsAppSenderRecord = {
    organizationId: 21,
    wabaId: '444555666',
    phoneNumberId: '777888999',
    displayPhoneNumber: '+91 98480 00001',
    verifiedName: 'Brodipet Hostel',
    encryptedAccessToken: encryptToken('org-waba-secret-token', orgEnv),
    isCoexistence: true,
    usePlatformFallback: true,
    status: 'CONNECTED',
    qualityRating: 'GREEN',
  };

  let lastUrl = '';
  let lastAuth = '';
  const orgSend = await sendTemplateMessage(
    { organizationId: 21, to: '9848011111', templateName: 'hello_world' },
    {
      environment: orgEnv,
      resolveOrgConfig: async (id) => (id === 21 ? connectedRow : null),
      fetchImplementation: async (url, init) => {
        lastUrl = String(url);
        lastAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
        return response({ messages: [{ id: 'wamid.org-connected-1' }] });
      },
    }
  );
  assert.equal(orgSend.ok, true);
  assert.equal(orgSend.source, 'ORGANIZATION');
  assert.equal(orgSend.providerMessageId, 'wamid.org-connected-1');
  assert.ok(lastUrl.includes('/v22.0/777888999/messages'));
  assert.equal(lastAuth, 'Bearer org-waba-secret-token');

  const billingErr = await sendTemplateMessage(
    { organizationId: 21, to: '9848011111', templateName: 'pgmantra_rent_reminder' },
    {
      environment: orgEnv,
      resolveOrgConfig: async () => connectedRow,
      fetchImplementation: async () =>
        response({ error: { code: 131042, message: 'Payment method missing' } }, 400),
    }
  );
  assert.equal(billingErr.ok, false);
  assert.equal(billingErr.errorCode, '131042');
  assert.match(billingErr.errorMessage ?? '', /payment method/i);

  const templateErr = await sendTemplateMessage(
    { organizationId: 21, to: '9848011111', templateName: 'missing_tpl' },
    {
      environment: orgEnv,
      resolveOrgConfig: async () => connectedRow,
      fetchImplementation: async () =>
        response({ error: { code: 132001, message: 'Template does not exist' } }, 400),
    }
  );
  assert.equal(templateErr.ok, false);
  assert.equal(templateErr.errorCode, '132001');
  assert.match(templateErr.errorMessage ?? '', /template does not exist/i);

  const skipped = await sendTemplateMessage(
    { organizationId: 99, to: '9848011111', templateName: 'hello_world', allowPlatformFallback: false },
    {
      environment: { WHATSAPP_TOKEN_ENCRYPTION_KEY: encKey },
      resolveOrgConfig: async () => null,
    }
  );
  assert.equal(skipped.ok, false);
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.reason, 'WHATSAPP_NOT_CONNECTED');
});
