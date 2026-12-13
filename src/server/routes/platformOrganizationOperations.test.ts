import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from 'express';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'platform_operations_offline_test';
process.env.SQL_USER = 'offline_test';
process.env.SQL_PASSWORD = 'offline_test_only';
const { createPilotConversionHandler } = await import('./platformOrganizationOperations.ts');

function responseRecorder() {
  const result: { statusCode: number; body: unknown } = { statusCode: 200, body: null };
  const response = {
    status(code: number) { result.statusCode = code; return response; },
    json(body: unknown) { result.body = body; return response; },
  } as unknown as Response;
  return { response, result };
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    params: { organizationId: '42' },
    body: { reason: 'Approved pilot conversion.' },
    get: () => 'request-42',
    user: { id: 7, name: 'Platform Admin', role: 'ADMIN' },
    ...overrides,
  } as unknown as Request;
}

test('pilot conversion endpoint passes an explicit reason and admin identity to the transactional service', async () => {
  let received: Record<string, unknown> | undefined;
  const handler = createPilotConversionHandler((async (params: Record<string, unknown>) => {
    received = params;
    return {
      organization: { id: 42, commercialClassification: 'CUSTOMER', subscriptionStatus: 'TRIALING' },
      subscription: { id: 9 },
      cohortAssignment: { cohortPosition: 101, assignedPlatformFeePaise: 10_000n },
    };
  }) as never);
  const { response, result } = responseRecorder();
  await handler(request() as never, response);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(received, {
    organizationId: 42,
    toStatus: 'TRIALING',
    reason: 'Approved pilot conversion.',
    actor: { id: 7, name: 'Platform Admin', role: 'ADMIN' },
    convertPilotToCustomer: true,
    requestId: 'request-42',
  });
  assert.deepEqual(result.body, {
    organization: { id: 42, commercialClassification: 'CUSTOMER', subscriptionStatus: 'TRIALING' },
    subscriptionId: 9,
    cohort: { position: 101, assignedPlatformFeePaise: '10000' },
  });
});

test('pilot conversion endpoint rejects missing admin identity and invalid reason before service invocation', async () => {
  let calls = 0;
  const handler = createPilotConversionHandler((async () => { calls += 1; throw new Error('must not call'); }) as never);
  const unauthorized = responseRecorder();
  await handler(request({ user: { id: 8, name: 'Owner', role: 'OWNER' } }) as never, unauthorized.response);
  assert.equal(unauthorized.result.statusCode, 403);

  const invalidReason = responseRecorder();
  await handler(request({ body: { reason: '  ' } }) as never, invalidReason.response);
  assert.equal(invalidReason.result.statusCode, 400);
  assert.equal(calls, 0);
});
