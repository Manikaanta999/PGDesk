import type { AppUserRole } from './authRoles.ts';

export type InvitationRole = AppUserRole;

export function normalizeInvitationEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isInvitationActive(
  invitation: {
    expiresAt: Date;
    acceptedAt: Date | null;
    revokedAt: Date | null;
    expiredAt: Date | null;
  },
  now: Date
): boolean {
  return (
    invitation.acceptedAt === null &&
    invitation.revokedAt === null &&
    invitation.expiredAt === null &&
    invitation.expiresAt.getTime() > now.getTime()
  );
}

export function matchesInvitationTarget(
  invitation: {
    organizationId: number;
    role: string;
    tenantId: number | null;
  },
  expected: {
    organizationId: number;
    role: string;
    tenantId?: number | null;
  }
): boolean {
  return (
    invitation.organizationId === expected.organizationId &&
    invitation.role === expected.role &&
    (expected.tenantId === undefined || invitation.tenantId === expected.tenantId)
  );
}

export function canLinkTenantAccount(params: {
  invitationRole: string;
  invitationOrganizationId: number;
  invitationTenantId: number | null;
  tenantOrganizationId: number;
  tenantId: number;
  tenantEmail: string | null;
  invitationEmail: string;
  emailOwnershipVerified: boolean;
  proofMethod: 'INVITATION_EMAIL' | 'EMAIL_MATCH' | 'PHONE_MATCH';
}): boolean {
  return (
    params.invitationRole === 'TENANT' &&
    params.invitationOrganizationId === params.tenantOrganizationId &&
    params.invitationTenantId === params.tenantId &&
    normalizeInvitationEmail(params.tenantEmail || '') === normalizeInvitationEmail(params.invitationEmail) &&
    params.emailOwnershipVerified &&
    params.proofMethod === 'INVITATION_EMAIL'
  );
}
