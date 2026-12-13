import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import test, { afterEach } from 'node:test';
import express, { type RequestHandler } from 'express';
import type { OrganizationWhatsAppSenderRecord, SendTemplateMessageParams } from '../whatsappCloudApi.ts';
import type { WhatsAppManagementRepository, WhatsAppRouterDeps } from './whatsapp.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_PORT = '1';
process.env.SQL_DB_NAME = 'whatsapp_http_test_unused';
process.env.SQL_USER = 'whatsapp_http_test_unused';
process.env.SQL_PASSWORD = 'whatsapp_http_test_unused';

const [{ createWhatsAppRouter, WhatsAppConfigConflictError }, { decryptToken }] = await Promise.all([
  import('./whatsapp.ts'),
  import('../utils/tokenCrypto.ts'),
]);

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

async function startWhatsAppApp(options: {
  repository: WhatsAppManagementRepository;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  sendTemplate?: WhatsAppRouterDeps['sendTemplate'];
}) {
  if (activeServer) {
    const prev = activeServer;
    activeServer = null;
    await new Promise<void>((resolve, reject) => {
      prev.close((err) => (err ? reject(err) : resolve()));
    });
  }
  const app = express();
  app.use(express.json());
  const authenticate: RequestHandler = (req, res, next) => {
    const roleHeader = req.header('x-test-role');
    if (!roleHeader) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const orgId = Number(req.header('x-test-org') || 10);
    (req as unknown as { user: Record<string, unknown> }).user = {
      id: 7,
      organizationId: orgId,
      role: roleHeader,
      name: 'Hostel Owner',
      email: 'owner@example.com',
      isActive: true,
    };
    next();
  };

  app.use(
    '/api/whatsapp',
    createWhatsAppRouter({
      authenticate,
      repository: options.repository,
      fetchImplementation: options.fetchImpl,
      sendTemplate: options.sendTemplate,
      environment: options.env,
    })
  );

  const server = app.listen(0, '127.0.0.1');
  activeServer = server;
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

test('Embedded Signup handles Cloud API vs Coexistence registration, encrypts tokens at rest, prevents cross-org phone theft, and supports test messages & disconnect', async () => {
  const keyHex = crypto.randomBytes(32).toString('hex');
  const env: NodeJS.ProcessEnv = {
    META_APP_ID: '1482118213291777',
    META_APP_SECRET: 'super-secret-meta-app-secret',
    META_EMBEDDED_SIGNUP_CONFIG_ID: '1892909165080970',
    META_GRAPH_API_VERSION: 'v22.0',
    WHATSAPP_TOKEN_ENCRYPTION_KEY: keyHex,
  };

  const rows = new Map<number, OrganizationWhatsAppSenderRecord>();
  const graphCalls: string[] = [];

  const repository: WhatsAppManagementRepository = {
    getByOrganizationId: async (orgId) => rows.get(orgId) ?? null,
    upsertConnectedConfig: async (input) => {
      for (const existing of rows.values()) {
        if (existing.phoneNumberId === input.phoneNumberId && existing.organizationId !== input.organizationId) {
          throw new WhatsAppConfigConflictError();
        }
      }
      const saved: OrganizationWhatsAppSenderRecord = {
        organizationId: input.organizationId,
        wabaId: input.wabaId,
        phoneNumberId: input.phoneNumberId,
        displayPhoneNumber: input.displayPhoneNumber,
        verifiedName: input.verifiedName,
        encryptedAccessToken: input.encryptedAccessToken,
        isCoexistence: input.isCoexistence,
        usePlatformFallback: true,
        status: 'CONNECTED',
        qualityRating: input.qualityRating,
      };
      rows.set(input.organizationId, saved);
      return saved;
    },
    disconnectOrganization: async ({ organizationId }) => rows.delete(organizationId),
  };

  const fetchImpl: typeof fetch = async (url) => {
    const urlStr = String(url);
    graphCalls.push(urlStr);
    if (urlStr.includes('/oauth/access_token')) {
      return new Response(JSON.stringify({ access_token: 'EAA_plain_org_token' }), { status: 200 });
    }
    if (urlStr.includes('/subscribed_apps')) {
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }
    if (urlStr.includes('/999000111?fields=')) {
      return new Response(
        JSON.stringify({
          display_phone_number: '+91 98480 12345',
          verified_name: 'Sri Sai Boys Hostel',
          quality_rating: 'GREEN',
          platform_type: 'CLOUD_API',
        }),
        { status: 200 }
      );
    }
    if (urlStr.includes('/999000222?fields=')) {
      return new Response(
        JSON.stringify({
          display_phone_number: '+91 98480 99999',
          verified_name: 'Coexistence Hostel',
          quality_rating: 'YELLOW',
          platform_type: 'WHATSAPP_BUSINESS_APP',
        }),
        { status: 200 }
      );
    }
    if (urlStr.includes('/999000333?fields=')) {
      return new Response(
        JSON.stringify({
          display_phone_number: '+91 98480 33333',
          verified_name: 'Fresh Cloud Number',
          quality_rating: 'GREEN',
          platform_type: 'NOT_APPLICABLE',
        }),
        { status: 200 }
      );
    }
    if (urlStr.includes('/register')) {
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }
    if (urlStr.includes('/messages')) {
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.test-msg-1' }] }), { status: 200 });
    }
    if (urlStr.includes('/message_templates')) {
      return new Response(JSON.stringify({ error: { message: 'Already exists' } }), { status: 400 });
    }
    return new Response('{}', { status: 404 });
  };

  const baseUrl = await startWhatsAppApp({ repository, fetchImpl, env });

  // 1. Auth & Role Enforcement
  const unauthCfg = await fetch(`${baseUrl}/api/whatsapp/config`);
  assert.equal(unauthCfg.status, 401);

  const mgrStatus = await fetch(`${baseUrl}/api/whatsapp/status`, {
    headers: { 'x-test-role': 'MANAGER' },
  });
  assert.equal(mgrStatus.status, 403);

  // 2. Public config endpoint never exposes META_APP_SECRET or encryption keys
  const cfgRes = await fetch(`${baseUrl}/api/whatsapp/config`, {
    headers: { 'x-test-role': 'OWNER' },
  });
  assert.equal(cfgRes.status, 200);
  const cfgText = await cfgRes.text();
  assert.equal(cfgText.includes('super-secret-meta-app-secret'), false);
  assert.equal(cfgText.includes(keyHex), false);
  const cfgJson = JSON.parse(cfgText);
  assert.equal(cfgJson.appId, '1482118213291777');
  assert.equal(cfgJson.embeddedSignupConfigId, '1892909165080970');

  // 3. Coexistence signup skips /register completely and stores encrypted token
  const coexistRes = await fetch(`${baseUrl}/api/whatsapp/embedded-signup/callback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-role': 'OWNER', 'x-test-org': '10' },
    body: JSON.stringify({
      code: 'oauth-code-coex',
      wabaId: '111222333444',
      phoneNumberId: '999000222',
      isCoexistence: true,
    }),
  });
  assert.equal(coexistRes.status, 200);
  assert.equal(graphCalls.some((u) => u.includes('/999000222/register')), false);

  const org10Row = rows.get(10);
  assert.ok(org10Row);
  assert.equal(org10Row.isCoexistence, true);
  assert.ok(org10Row.encryptedAccessToken.startsWith('v1:'));
  assert.equal(org10Row.encryptedAccessToken.includes('EAA_plain_org_token'), false);
  assert.equal(decryptToken(org10Row.encryptedAccessToken, env), 'EAA_plain_org_token');

  // 4. Non-coexistence un-registered number calls /register
  const freshRes = await fetch(`${baseUrl}/api/whatsapp/embedded-signup/callback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-role': 'OWNER', 'x-test-org': '11' },
    body: JSON.stringify({
      code: 'oauth-code-cloud',
      wabaId: '222333444555',
      phoneNumberId: '999000333',
      isCoexistence: false,
    }),
  });
  assert.equal(freshRes.status, 200);
  assert.equal(graphCalls.some((u) => u.includes('/999000333/register')), true);

  // 5. Cross-organization duplicate phoneNumberId fails with 409 Conflict
  const conflictRes = await fetch(`${baseUrl}/api/whatsapp/embedded-signup/callback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-role': 'OWNER', 'x-test-org': '12' },
    body: JSON.stringify({
      code: 'oauth-code-dup',
      wabaId: '111222333444',
      phoneNumberId: '999000222',
      isCoexistence: true,
    }),
  });
  assert.equal(conflictRes.status, 409);

  // 6. Status returns metadata without encryptedAccessToken
  const statusRes = await fetch(`${baseUrl}/api/whatsapp/status`, {
    headers: { 'x-test-role': 'OWNER', 'x-test-org': '10' },
  });
  assert.equal(statusRes.status, 200);
  const statusJson = await statusRes.json();
  assert.equal(statusJson.connected, true);
  assert.equal(statusJson.isCoexistence, true);
  assert.equal('encryptedAccessToken' in statusJson, false);

  // 7. Test message endpoint works end-to-end (injecting org lookup via custom sendTemplate wrapper)
  const appWithSend = await startWhatsAppApp({
    repository,
    fetchImpl,
    env,
    sendTemplate: async (params: SendTemplateMessageParams) => {
      const { sendTemplateMessage } = await import('../whatsappCloudApi.ts');
      return sendTemplateMessage(params, {
        environment: env,
        fetchImplementation: fetchImpl,
        resolveOrgConfig: async (id) => rows.get(id) ?? null,
      });
    },
  });

  const testMsgRes = await fetch(`${appWithSend}/api/whatsapp/test-message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-role': 'OWNER', 'x-test-org': '10' },
    body: JSON.stringify({ to: '9848012345', templateName: 'hello_world' }),
  });
  assert.equal(testMsgRes.status, 200);
  const testMsgJson = await testMsgRes.json();
  assert.equal(testMsgJson.ok, true);
  assert.equal(testMsgJson.source, 'ORGANIZATION');
  assert.equal(testMsgJson.providerMessageId, 'wamid.test-msg-1');

  // 8. Disconnect clears org config cleanly and test message without fallback returns 409 skipped
  const discRes = await fetch(`${appWithSend}/api/whatsapp/disconnect`, {
    method: 'POST',
    headers: { 'x-test-role': 'OWNER', 'x-test-org': '10' },
  });
  assert.equal(discRes.status, 200);
  assert.equal(rows.has(10), false);

  const afterDiscMsg = await fetch(`${appWithSend}/api/whatsapp/test-message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-role': 'OWNER', 'x-test-org': '10' },
    body: JSON.stringify({ to: '9848012345', templateName: 'hello_world', usePlatformFallback: false }),
  });
  assert.equal(afterDiscMsg.status, 409);
});
