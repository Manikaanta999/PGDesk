import assert from 'node:assert/strict';
import http, { type Server } from 'node:http';
import { after, before, test } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import { SESSION_COOKIE_NAME } from '../lib/authRoles.ts';
import { signSessionToken } from '../lib/security.ts';
import { createCsrfOriginGuard, createSecurityHeadersMiddleware } from './security.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'security_http_test_unused';
process.env.SQL_USER = 'security_http_test_unused';
process.env.SQL_PASSWORD = 'security_http_test_unused';

const { resolveAuthUser } = await import('./auth.ts');

function startTestServer(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0);
    server.once('listening', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Invalid test server address'));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
    server.once('error', reject);
  });
}

function closeTestServer(server: Server | undefined): Promise<void> {
  if (!server) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

test('security headers middleware sets nosniff, referrer-policy, default frame policy, and prod HTTPS HSTS', async () => {
  const defaultApp = express();
  defaultApp.set('trust proxy', 1);
  defaultApp.use(createSecurityHeadersMiddleware({ NODE_ENV: 'production' } as NodeJS.ProcessEnv));
  defaultApp.get('/ping', (_req, res) => res.json({ ok: true }));

  const { server, baseUrl } = await startTestServer(defaultApp);
  try {
    const httpRes = await fetch(`${baseUrl}/ping`);
    assert.equal(httpRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(httpRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(httpRes.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(httpRes.headers.get('content-security-policy'), "frame-ancestors 'self'");
    assert.equal(httpRes.headers.get('strict-transport-security'), null);

    const httpsRes = await fetch(`${baseUrl}/ping`, {
      headers: { 'x-forwarded-proto': 'https' },
    });
    assert.equal(
      httpsRes.headers.get('strict-transport-security'),
      'max-age=31536000; includeSubDomains'
    );
  } finally {
    await closeTestServer(server);
  }
});

test('security headers middleware preserves ALLOWED_FRAME_ANCESTORS without X-Frame-Options blocking', async () => {
  const embedApp = express();
  embedApp.use(
    createSecurityHeadersMiddleware({
      NODE_ENV: 'production',
      ALLOWED_FRAME_ANCESTORS: 'https://aistudio.google.com, https://*.googleusercontent.com https://preview.example.com',
    } as NodeJS.ProcessEnv)
  );
  embedApp.get('/ping', (_req, res) => res.json({ ok: true }));

  const { server, baseUrl } = await startTestServer(embedApp);
  try {
    const res = await fetch(`${baseUrl}/ping`);
    assert.equal(res.headers.get('x-frame-options'), null);
    assert.equal(
      res.headers.get('content-security-policy'),
      "frame-ancestors 'self' https://aistudio.google.com https://preview.example.com"
    );
  } finally {
    await closeTestServer(server);
  }
});

let csrfServer: Server;
let csrfBaseUrl = '';

before(async () => {
  const app = express();
  app.use(cookieParser());
  app.use(
    '/api',
    createCsrfOriginGuard({
      APP_URL: 'https://app.pgdesk.in',
      CSRF_ALLOWED_ORIGINS: 'https://preview.pgdesk.in',
    } as NodeJS.ProcessEnv)
  );
  app.get('/api/items', (_req, res) => res.json({ ok: true }));
  app.post('/api/items', (_req, res) => res.json({ created: true }));
  app.post('/api/webhooks/resend', (_req, res) => res.json({ webhook: true }));
  app.post('/api/cron/daily', (_req, res) => res.json({ cron: true }));

  const started = await startTestServer(app);
  csrfServer = started.server;
  csrfBaseUrl = started.baseUrl;
});

after(async () => {
  await closeTestServer(csrfServer);
});

test('CSRF guard blocks cookie-authenticated mutations with missing or cross-site origin', async () => {
  const cookie = `${SESSION_COOKIE_NAME}=signed-cookie-value`;

  const missingOrigin = await fetch(`${csrfBaseUrl}/api/items`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(missingOrigin.status, 403);
  assert.equal((await missingOrigin.json()).code, 'CSRF_VALIDATION_FAILED');

  const crossSite = await fetch(`${csrfBaseUrl}/api/items`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: 'https://evil.example.com' },
  });
  assert.equal(crossSite.status, 403);
  assert.equal((await crossSite.json()).code, 'CSRF_VALIDATION_FAILED');

  const nullOrigin = await fetch(`${csrfBaseUrl}/api/items`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: 'null', Referer: `${csrfBaseUrl}/dashboard` },
  });
  assert.equal(nullOrigin.status, 403);
});

test('CSRF guard allows same-origin, configured origins, referer fallback, Bearer calls, safe methods, webhooks, and cron', async () => {
  const cookie = `${SESSION_COOKIE_NAME}=signed-cookie-value`;

  const sameOrigin = await fetch(`${csrfBaseUrl}/api/items`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: csrfBaseUrl },
  });
  assert.equal(sameOrigin.status, 200);

  const iframeSameHost = await fetch(`${csrfBaseUrl}/api/items`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      Origin: csrfBaseUrl,
      'X-PGDesk-Embedded': '1',
    },
  });
  assert.equal(iframeSameHost.status, 200);

  const configuredOrigin = await fetch(`${csrfBaseUrl}/api/items`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: 'https://app.pgdesk.in' },
  });
  assert.equal(configuredOrigin.status, 200);

  const refererFallback = await fetch(`${csrfBaseUrl}/api/items`, {
    method: 'POST',
    headers: { Cookie: cookie, Referer: `${csrfBaseUrl}/dashboard` },
  });
  assert.equal(refererFallback.status, 200);

  const bearerExempt = await fetch(`${csrfBaseUrl}/api/items`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      Origin: 'https://aistudio.google.com',
      Authorization: 'Bearer valid-session-token',
    },
  });
  assert.equal(bearerExempt.status, 200);

  const safeGet = await fetch(`${csrfBaseUrl}/api/items`, {
    method: 'GET',
    headers: { Cookie: cookie, Origin: 'https://evil.example.com' },
  });
  assert.equal(safeGet.status, 200);

  const webhook = await fetch(`${csrfBaseUrl}/api/webhooks/resend`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: 'https://evil.example.com' },
  });
  assert.equal(webhook.status, 200);

  const cron = await fetch(`${csrfBaseUrl}/api/cron/daily`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: 'https://evil.example.com' },
  });
  assert.equal(cron.status, 200);
});

test('CSRF guard rejects spoofed X-Forwarded-Host when trust proxy is disabled and even when trust proxy is enabled', async () => {
  const cookie = `${SESSION_COOKIE_NAME}=signed-cookie-value`;

  // Direct Express app (trust proxy disabled) -> X-Forwarded-Host must not whitelist evil origin
  const spoofDirect = await fetch(`${csrfBaseUrl}/api/items`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      Origin: 'https://evil.example.com',
      'X-Forwarded-Host': 'evil.example.com',
      'X-Forwarded-Proto': 'https',
    },
  });
  assert.equal(spoofDirect.status, 403);
  assert.equal((await spoofDirect.json()).code, 'CSRF_VALIDATION_FAILED');

  // Express app with trust proxy = 1 (matching Render server.ts)
  const proxiedApp = express();
  proxiedApp.set('trust proxy', 1);
  proxiedApp.use(cookieParser());
  proxiedApp.use('/api', createCsrfOriginGuard({} as NodeJS.ProcessEnv));
  proxiedApp.post('/api/items', (_req, res) => res.json({ created: true }));

  const sendRawPost = (targetUrl: string, headers: Record<string, string>) =>
    new Promise<{ status: number; json: unknown }>((resolve, reject) => {
      const url = new URL(targetUrl);
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname,
          method: 'POST',
          headers,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({
              status: res.statusCode ?? 0,
              json: text ? JSON.parse(text) : null,
            });
          });
        }
      );
      req.on('error', reject);
      req.end();
    });

  const { server, baseUrl } = await startTestServer(proxiedApp);
  try {
    // Valid proxied HTTPS request matching Host succeeds
    const validProxied = await sendRawPost(`${baseUrl}/api/items`, {
      Cookie: cookie,
      Host: 'app.pgdesk.in',
      'X-Forwarded-Proto': 'https',
      Origin: 'https://app.pgdesk.in',
    });
    assert.equal(validProxied.status, 200);

    // Spoofed X-Forwarded-Host must still be rejected
    const spoofProxied = await sendRawPost(`${baseUrl}/api/items`, {
      Cookie: cookie,
      Host: 'app.pgdesk.in',
      'X-Forwarded-Host': 'evil.example.com',
      'X-Forwarded-Proto': 'https',
      Origin: 'https://evil.example.com',
    });
    assert.equal(spoofProxied.status, 403);
    assert.equal((spoofProxied.json as { code?: string }).code, 'CSRF_VALIDATION_FAILED');
  } finally {
    await closeTestServer(server);
  }
});

test('resolveAuthUser rejects invalid Bearer tokens without falling back to valid session cookies', async () => {
  const validSid = '123e4567-e89b-42d3-a456-426614174000';
  const validToken = signSessionToken({
    userId: 7,
    organizationId: 1,
    role: 'OWNER',
    tv: 1,
    sid: validSid,
  });
  const cookie = `${SESSION_COOKIE_NAME}=${validToken}`;

  const app = express();
  app.use(cookieParser());
  app.use('/api', createCsrfOriginGuard({} as NodeJS.ProcessEnv));
  app.post('/api/protected', async (req, res) => {
    const resolved = await resolveAuthUser(req, {
      loadUser: async (userId) => ({
        id: userId,
        organizationId: 1,
        name: 'Owner',
        email: 'owner@example.com',
        phone: null,
        role: 'OWNER',
        assignedPropertyIds: [],
        tokenVersion: 1,
      }),
      isSessionActive: async () => true,
    });
    if (!resolved || 'authError' in resolved) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    return res.json({ ok: true, userId: resolved.user.id });
  });

  const { server, baseUrl } = await startTestServer(app);
  try {
    // Same-origin cookie works
    const validCookieRes = await fetch(`${baseUrl}/api/protected`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: baseUrl },
    });
    assert.equal(validCookieRes.status, 200);

    // Invalid Bearer + valid cookie + evil Origin must NOT bypass CSRF via cookie fallback -> 401
    const invalidBearerWithCookie = await fetch(`${baseUrl}/api/protected`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        Origin: 'https://evil.example.com',
        Authorization: 'Bearer invalid-junk-token',
      },
    });
    assert.equal(invalidBearerWithCookie.status, 401);

    // Valid Bearer + valid cookie + cross-site Origin succeeds
    const validBearerRes = await fetch(`${baseUrl}/api/protected`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        Origin: 'https://evil.example.com',
        Authorization: `Bearer ${validToken}`,
      },
    });
    assert.equal(validBearerRes.status, 200);
  } finally {
    await closeTestServer(server);
  }
});
