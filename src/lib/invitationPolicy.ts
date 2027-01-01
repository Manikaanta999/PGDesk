import { normalizePhone10, type AppUserRole } from './authRoles.ts';

export type InvitationRole = AppUserRole;
export type TenantInviteDeliveryChannel = 'WHATSAPP' | 'EMAIL' | 'BOTH' | 'LINK_ONLY';

export function normalizeInvitationEmail(email: string | null | undefined): string {
  return String(email || '').trim().toLowerCase();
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
  invitationEmail: string | null;
  tenantPhone?: string | null;
  invitationPhone?: string | null;
  emailOwnershipVerified: boolean;
  proofMethod: 'INVITATION_EMAIL' | 'INVITATION_WHATSAPP' | 'INVITATION_GOOGLE' | 'EMAIL_MATCH' | 'PHONE_MATCH';
}): boolean {
  if (
    params.invitationRole !== 'TENANT' ||
    params.invitationOrganizationId !== params.tenantOrganizationId ||
    params.invitationTenantId !== params.tenantId ||
    !params.emailOwnershipVerified
  ) {
    return false;
  }
  if (params.proofMethod === 'INVITATION_EMAIL') {
    const tEmail = normalizeInvitationEmail(params.tenantEmail);
    const iEmail = normalizeInvitationEmail(params.invitationEmail);
    return Boolean(tEmail && iEmail && tEmail === iEmail);
  }
  if (params.proofMethod === 'INVITATION_WHATSAPP') {
    const tPhone = normalizePhone10(params.tenantPhone);
    const iPhone = normalizePhone10(params.invitationPhone);
    const tEmail = normalizeInvitationEmail(params.tenantEmail);
    const iEmail = normalizeInvitationEmail(params.invitationEmail);
    const phoneOk = tPhone.length === 10 && iPhone.length === 10 && tPhone === iPhone;
    const emailOk = !iEmail || !tEmail || tEmail === iEmail;
    return phoneOk && emailOk;
  }
  if (params.proofMethod === 'INVITATION_GOOGLE') {
    const tEmail = normalizeInvitationEmail(params.tenantEmail);
    const iEmail = normalizeInvitationEmail(params.invitationEmail);
    return !iEmail || !tEmail || tEmail === iEmail;
  }
  return false;
}
