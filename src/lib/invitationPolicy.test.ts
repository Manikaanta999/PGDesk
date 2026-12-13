import assert from 'node:assert/strict';
import test from 'node:test';
import { invitationAcceptSchema } from './validation.ts';
import {
  canLinkTenantAccount,
  isInvitationActive,
  matchesInvitationTarget,
} from './invitationPolicy.ts';

const now = new Date('2026-03-10T12:00:00.000Z');

function activeInvitation() {
  return {
    organizationId: 12,
    role: 'TENANT',
    tenantId: 84,
    expiresAt: new Date(now.getTime() + 60_000),
    acceptedAt: null,
    revokedAt: null,
    expiredAt: null,
  };
}

test('invitation is single-use and expires at its deadline', () => {
  const invitation = activeInvitation();
  assert.equal(isInvitationActive(invitation, now), true);
  assert.equal(isInvitationActive({ ...invitation, acceptedAt: now }, now), false);
  assert.equal(isInvitationActive({ ...invitation, revokedAt: now }, now), false);
  assert.equal(isInvitationActive({ ...invitation, expiredAt: now }, now), false);
  assert.equal(isInvitationActive({ ...invitation, expiresAt: now }, now), false);
});

test('tenant invitation requires matching organization, role, and exact tenant record', () => {
  const invitation = activeInvitation();

  assert.equal(
    matchesInvitationTarget(invitation, { organizationId: 12, role: 'TENANT', tenantId: 84 }),
    true
  );
  assert.equal(
    matchesInvitationTarget(invitation, { organizationId: 13, role: 'TENANT', tenantId: 84 }),
    false
  );
  assert.equal(
    matchesInvitationTarget(invitation, { organizationId: 12, role: 'OWNER', tenantId: 84 }),
    false
  );
  assert.equal(
    matchesInvitationTarget(invitation, { organizationId: 12, role: 'TENANT', tenantId: 85 }),
    false
  );
});

test('tenant linking requires verified invitation-email proof, never contact matching', () => {
  const valid = {
    invitationRole: 'TENANT',
    invitationOrganizationId: 12,
    invitationTenantId: 84,
    tenantOrganizationId: 12,
    tenantId: 84,
    tenantEmail: 'resident@example.com',
    invitationEmail: ' Resident@Example.com ',
    emailOwnershipVerified: true,
    proofMethod: 'INVITATION_EMAIL' as const,
  };

  assert.equal(canLinkTenantAccount(valid), true);
  assert.equal(canLinkTenantAccount({ ...valid, emailOwnershipVerified: false }), false);
  assert.equal(canLinkTenantAccount({ ...valid, proofMethod: 'EMAIL_MATCH' }), false);
  assert.equal(canLinkTenantAccount({ ...valid, proofMethod: 'PHONE_MATCH' }), false);
  assert.equal(canLinkTenantAccount({ ...valid, invitationOrganizationId: 13 }), false);
  assert.equal(canLinkTenantAccount({ ...valid, invitationTenantId: 85 }), false);
});

test('invitation acceptance rejects caller-supplied role and tenant scope', () => {
  const valid = {
    token: 'a'.repeat(43),
    password: 'a-long-enough-password',
  };
  assert.equal(invitationAcceptSchema.safeParse(valid).success, true);
  assert.equal(
    invitationAcceptSchema.safeParse({ ...valid, role: 'OWNER', organizationId: 12, tenantId: 84 }).success,
    false
  );
});
