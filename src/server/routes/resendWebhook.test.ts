import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import test, { afterEach } from 'node:test';
import express from 'express';
import type { ResendStatusUpdate, ResendWebhookRepository } from './resendWebhook.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_PORT = '1';
process.env.SQL_DB_NAME = 'resend_webhook_test_unused';
process.env.SQL_USER = 'resend_webhook_test_unused';
process.env.SQL_PASSWORD = 'resend_webhook_test_unused';

const { createResendWebhookRouter, verifyResendWebhookSignature } = await import('./resendWebhook.ts');

let activeServer: Server | null = null;

afterEach(async () => {
  if (activeServer) {
    const server = activeServer;
    activeServer = null;
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
});

async function startRouter(repository: ResendWebhookRepository, env: NodeJS.ProcessEnv): Promise<string> {
  const app = express();
  app.use('/api/webhooks/resend', createResendWebhookRouter(repository, env));
  const server = app.listen(0, '127.0.0.1');
  activeServer = server;
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Unexpected test server address.');
  }
  return `http://127.0.0.1:${address.port}`;
}

function signSvix(payload: string, secret: string, svixId: string, svixTimestamp: string): string {
  const key = secret.startsWith('whsec_')
    ? Buffer.from(secret.slice('whsec_'.length), 'base64')
    : Buffer.from(secret, 'utf8');
  const sig = crypto
    .createHmac('sha256', key)
    .update(`${svixId}.${svixTimestamp}.${payload}`)
    .digest('base64');
  return `v1,${sig}`;
}

test('verifyResendWebhookSignature validates whsec_ signatures and rejects stale or tampered payloads', () => {
  const rawSecret = `whsec_${crypto.randomBytes(32).toString('base64')}`;
  const rawBody = Buffer.from(JSON.stringify({ type: 'email.delivered', data: { email_id: 're_123' } }), 'utf8');
  const nowMs = 1_750_000_000_000;
  const ts = String(Math.floor(nowMs / 1000));
  const id = 'msg_test_1';
  const sig = signSvix(rawBody.toString('utf8'), rawSecret, id, ts);

  assert.equal(
    verifyResendWebhookSignature({
      rawBody,
      svixId: id,
      svixTimestamp: ts,
      svixSignature: `v1,invalid== ${sig}`,
      secret: rawSecret,
      nowMs,
    }),
    true
  );

  assert.equal(
    verifyResendWebhookSignature({
      rawBody,
      svixId: id,
      svixTimestamp: String(Math.floor(nowMs / 1000) - 600),
      svixSignature: sig,
      secret: rawSecret,
      nowMs,
    }),
    false
  );

  assert.equal(
    verifyResendWebhookSignature({
      rawBody: Buffer.from('{"tampered":true}', 'utf8'),
      svixId: id,
      svixTimestamp: ts,
      svixSignature: sig,
      secret: rawSecret,
      nowMs,
    }),
    false
  );
});

test('POST /api/webhooks/resend verifies Svix signatures and updates delivery status safely', async () => {
  const secret = `whsec_${crypto.randomBytes(32).toString('base64')}`;
  const updates: ResendStatusUpdate[] = [];
  const baseUrl = await startRouter(
    {
      applyStatusUpdate: async (update) => {
        updates.push(update);
        return 'applied';
      },
    },
    { RESEND_WEBHOOK_SECRET: secret }
  );

  const deliveredPayload = JSON.stringify({
    type: 'email.delivered',
    created_at: '2026-12-09T12:00:00.000Z',
    data: { email_id: 're_abc_1' },
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = signSvix(deliveredPayload, secret, 'msg_1', ts);

  const okRes = await fetch(`${baseUrl}/api/webhooks/resend`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'svix-id': 'msg_1',
      'svix-timestamp': ts,
      'svix-signature': sig,
    },
    body: deliveredPayload,
  });
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { ok: true, status: 'applied' });
  assert.equal(updates.length, 1);
  assert.equal(updates[0]?.emailId, 're_abc_1');
  assert.equal(updates[0]?.status, 'delivered');

  const bouncedPayload = JSON.stringify({
    type: 'email.bounced',
    created_at: '2026-12-09T12:01:00.000Z',
    data: { email_id: 're_abc_2', bounce: { message: 'Mailbox full' } },
  });
  const bounceRes = await fetch(`${baseUrl}/api/webhooks/resend`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'svix-id': 'msg_2',
      'svix-timestamp': ts,
      'svix-signature': signSvix(bouncedPayload, secret, 'msg_2', ts),
    },
    body: bouncedPayload,
  });
  assert.equal(bounceRes.status, 200);
  assert.equal(updates[1]?.status, 'failed');
  assert.equal(updates[1]?.errorSummary, 'Mailbox full');

  const badSigRes = await fetch(`${baseUrl}/api/webhooks/resend`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'svix-id': 'msg_3',
      'svix-timestamp': ts,
      'svix-signature': 'v1,invalid=',
    },
    body: deliveredPayload,
  });
  assert.equal(badSigRes.status, 401);
});

test('POST /api/webhooks/resend fails closed with 503 when RESEND_WEBHOOK_SECRET is unset', async () => {
  const baseUrl = await startRouter(
    { applyStatusUpdate: async () => 'applied' },
    {}
  );
  const res = await fetch(`${baseUrl}/api/webhooks/resend`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'email.sent', data: { email_id: 're_1' } }),
  });
  assert.equal(res.status, 503);
});

test('POST /api/webhooks/resend extracts delivery_delayed, suppressed, and complained status metadata', async () => {
  const secret = `whsec_${crypto.randomBytes(32).toString('base64')}`;
  const ts = String(Math.floor(Date.now() / 1000));
  const updates: ResendStatusUpdate[] = [];
  const baseUrl = await startRouter(
    {
      applyStatusUpdate: async (update) => {
        updates.push(update);
        return 'applied';
      },
    },
    { RESEND_WEBHOOK_SECRET: secret }
  );

  for (const [idx, evt] of [
    {
      type: 'email.delivery_delayed',
      created_at: '2026-12-09T12:02:00.000Z',
      data: { email_id: 're_delay_1', failed: { reason: 'Greylisted temporarily' } },
    },
    {
      type: 'email.suppressed',
      created_at: '2026-12-09T12:03:00.000Z',
      data: { email_id: 're_supp_1', suppressed: { message: 'Address on suppression list' } },
    },
    {
      type: 'email.complained',
      created_at: '2026-12-09T12:04:00.000Z',
      data: { email_id: 're_comp_1' },
    },
  ].entries()) {
    const body = JSON.stringify(evt);
    const id = `msg_extra_${idx}`;
    const res = await fetch(`${baseUrl}/api/webhooks/resend`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'svix-id': id,
        'svix-timestamp': ts,
        'svix-signature': signSvix(body, secret, id, ts),
      },
      body,
    });
    assert.equal(res.status, 200);
  }

  assert.equal(updates.length, 3);
  assert.equal(updates[0]?.status, 'delayed');
  assert.equal(updates[0]?.errorCode, 'DELAYED');
  assert.match(updates[0]?.errorSummary ?? '', /Greylisted/);
  assert.equal(updates[1]?.status, 'failed');
  assert.equal(updates[1]?.errorCode, 'SUPPRESSED');
  assert.match(updates[1]?.errorSummary ?? '', /suppression/i);
  assert.equal(updates[2]?.status, 'failed');
  assert.equal(updates[2]?.errorCode, 'COMPLAINED');
});
