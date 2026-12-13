import assert from 'node:assert/strict';
import test from 'node:test';
import { resolvePlatformInvitationStatus } from '../platformInvitationPolicy.ts';

const now = new Date('2026-12-01T12:00:00.000Z');

test('invitation status distinguishes active, expired, revoked and accepted records', () => {
  const expiresAt = new Date('2026-12-02T12:00:00.000Z');
  assert.equal(resolvePlatformInvitationStatus({ acceptedAt: null, revokedAt: null, expiredAt: null, expiresAt }, now), 'PENDING');
  assert.equal(resolvePlatformInvitationStatus({ acceptedAt: null, revokedAt: null, expiredAt: null, expiresAt: now }, now), 'EXPIRED');
  assert.equal(resolvePlatformInvitationStatus({ acceptedAt: null, revokedAt: now, expiredAt: null, expiresAt }, now), 'REVOKED');
  assert.equal(resolvePlatformInvitationStatus({ acceptedAt: now, revokedAt: null, expiredAt: null, expiresAt }, now), 'ACCEPTED');
  assert.equal(resolvePlatformInvitationStatus({ acceptedAt: null, revokedAt: now, expiredAt: now, expiresAt }, now), 'REVOKED');
});
