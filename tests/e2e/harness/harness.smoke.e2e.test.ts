import '../helpers/safeEnv.ts';
import assert from 'node:assert/strict';
import process from 'node:process';
import { after, before, beforeEach, describe, it } from 'node:test';
import { assertSecurityHeaders } from '../helpers/assertions.ts';
import { createTestHarness, type TestHarness } from './e2eServer.ts';

describe('E2E Harness Smoke Sanity', () => {
  let harness: TestHarness;

  before(async () => {
    harness = await createTestHarness();
  });

  beforeEach(() => {
    harness.reset();
  });

  after(async () => {
    await harness.close();
  });

  it('boots on 127.0.0.1:0 with zero DB connections and serves /api/health with security headers', async () => {
    assert.equal(process.env.DATABASE_URL, undefined);
    assert.ok(harness.baseUrl.startsWith('http://127.0.0.1:'));

    const res = await harness.client().getJson<{ ok: boolean; service: string }>('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.service, 'pgdesk-e2e');
    assertSecurityHeaders(res.headers);
  });

  it('authenticates seeded owner, isolates cookie jars, and resets state cleanly', async () => {
    const { client, user, organization } = await harness.loginAs('owner');
    assert.equal(user.role, 'OWNER');
    assert.equal(organization.slug, 'sunrise-coliving');
    const cookie = client.getCookie('pgdesk_session');
    assert.ok(cookie?.httpOnly);

    const me = await client.getJson<{ user: { email: string } }>('/api/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.user.email, 'owner@pgdesk.in');

    // Mutate store via API, then reset and confirm clean baseline
    const exp = await client.postJson<{ expense: { id: number } }>('/api/expenses', {
      propertyId: harness.seed.propA1.id,
      category: 'ELECTRICITY',
      amount: 1200,
      expenseDate: '2026-11-26',
      vendor: 'BESCOM',
      note: 'Smoke test bill',
    });
    assert.equal(exp.status, 201);
    assert.equal(harness.store.expenses.length, 1);

    harness.reset();
    assert.equal(harness.store.expenses.length, 0);
  });

  it('admits into a vacant bed with an unpaid invoice and replays the same idempotency key', async () => {
    const { client } = await harness.loginAs('owner');
    const bed = harness.seed.bedsA101.find((candidate) => candidate.status === 'VACANT');
    assert.ok(bed);
    const body = {
      name: 'Workflow Test Resident',
      phone: '9876501234',
      propertyId: harness.seed.propA1.id,
      bedId: bed.id,
      joinDate: harness.clock.utcYmd(),
      monthlyRent: 12000,
      securityDeposit: 24000,
      generateJoiningInvoice: true,
      idempotencyKey: 'workflow-admission-replay-01',
    };

    const legacyPaid = await client.postJson('/api/tenants', {
      ...body,
      paymentOption: 'PAYMENT_RECEIVED',
      initialPaymentAmount: 1000,
    });
    assert.equal(legacyPaid.status, 400);

    const first = await client.postJson<{
      tenant: { id: number };
      invoice: { id: number; amount: number; paidAmount: number; status: string } | null;
      payment: unknown;
    }>('/api/tenants', body);
    assert.equal(first.status, 201, first.rawText);
    assert.equal(first.body.invoice?.amount && first.body.invoice.amount > 0, true);
    assert.equal(first.body.invoice?.paidAmount, 0);
    assert.equal(first.body.invoice?.status, 'UNPAID');
    assert.equal(first.body.payment, null);

    const replay = await client.postJson<{ tenant: { id: number }; invoice: { id: number } | null; idempotentReplay: boolean }>(
      '/api/tenants', body
    );
    assert.equal(replay.status, 200);
    assert.equal(replay.body.idempotentReplay, true);
    assert.equal(replay.body.tenant.id, first.body.tenant.id);
    assert.equal(replay.body.invoice?.id, first.body.invoice?.id);
    assert.equal(harness.store.tenants.filter((tenant) => tenant.id === first.body.tenant.id).length, 1);
    assert.equal(harness.store.invoices.filter((invoice) => invoice.tenantId === first.body.tenant.id).length, 1);
  });
});
