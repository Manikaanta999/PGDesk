import assert from 'node:assert/strict';
import test from 'node:test';
import { createInvitationToken } from '../lib/security.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'invitation_test_unused';
process.env.SQL_USER = 'invitation_test_unused';
process.env.SQL_PASSWORD = 'invitation_test_unused';

const { buildInvitationEmail, deliverInvitation, getInvitationUrl } = await import('./invitations.ts');

test('invitation tokens have 256 bits of URL-safe random material', () => {
  const token = createInvitationToken();
  assert.equal(/^[A-Za-z0-9_-]{43}$/.test(token), true);
});

test('invitation tokens are placed in the URL fragment, not HTTP query parameters', () => {
  const token = createInvitationToken();
  const url = new URL(getInvitationUrl(token, {
    NODE_ENV: 'production',
    APP_URL: 'https://pgmantra.example',
  }));
  assert.equal(url.search.length === 0, true);
  assert.equal(new URLSearchParams(url.hash.slice(1)).get('token') === token, true);
});

test('production invitation URLs must be clean HTTPS origins', () => {
  assert.throws(() => getInvitationUrl(createInvitationToken(), {
    NODE_ENV: 'production',
    APP_URL: 'http://pgmantra.example',
  }));
  assert.throws(() => getInvitationUrl(createInvitationToken(), {
    NODE_ENV: 'production',
    APP_URL: 'https://user:password@pgmantra.example',
  }));
  assert.throws(() => getInvitationUrl(createInvitationToken(), {
    NODE_ENV: 'production',
    APP_URL: 'https://pgmantra.example/?redirect=elsewhere',
  }));
});

test('local authentication test mode returns an invitation preview without sending email', async (t) => {
  const keys = [
    'PGDESK_AUTH_TEST_MODE',
    'NODE_ENV',
    'RESEND_API_KEY',
    'EMAIL_FROM',
    'EMAIL_WEBHOOK_URL',
    'EMAIL_WEBHOOK_SECRET',
    'APP_URL',
  ] as const;
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  process.env.PGDESK_AUTH_TEST_MODE = 'true';
  process.env.NODE_ENV = 'development';
  process.env.RESEND_API_KEY = 'test-key';
  process.env.EMAIL_FROM = 'PGMantra <noreply@example.invalid>';
  process.env.EMAIL_WEBHOOK_URL = 'https://mail.example.invalid/hook';
  process.env.EMAIL_WEBHOOK_SECRET = 'test-secret';
  delete process.env.APP_URL;

  const result = await deliverInvitation({
    name: 'Local Test Owner',
    email: 'owner@example.invalid',
    role: 'OWNER',
    token: 'local-preview-token',
  });
  assert.match(result.invitationUrl ?? '', /^http:\/\/localhost/);
});

test('buildInvitationEmail renders branded HTML and role-specific context for OWNER, MANAGER, and TENANT', () => {
  const url = 'https://pgmantra.in/accept-invitation#token=test_token_123';
  const owner = buildInvitationEmail({
    name: 'Karthik Rao',
    role: 'OWNER',
    organizationName: 'Sri Sai Residency',
    url,
  });
  assert.match(owner.subject, /Sri Sai Residency/);
  assert.match(owner.html, /Owner Invitation/);
  assert.match(owner.html, /24 hours/);

  const manager = buildInvitationEmail({
    name: 'Meena <Manager>',
    role: 'MANAGER',
    organizationName: 'Sri Sai Residency',
    url,
  });
  assert.match(manager.html, /Manager Invitation/);
  assert.equal(manager.html.includes('<Manager>'), false);

  const student = buildInvitationEmail({
    name: 'Rahul Verma',
    role: 'TENANT',
    organizationName: 'Sri Sai Residency',
    propertyName: 'Guntur Main Block',
    roomLabel: 'Room 204 / Bed B',
    url,
  });
  assert.match(student.subject, /Guntur Main Block/);
  assert.match(student.html, /Room 204 \/ Bed B/);
});
