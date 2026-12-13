export function resolvePlatformInvitationStatus(invitation: {
  acceptedAt: Date | null; revokedAt: Date | null; expiredAt: Date | null; expiresAt: Date;
}, now: Date): 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED' {
  if (invitation.acceptedAt) return 'ACCEPTED';
  if (invitation.revokedAt) return 'REVOKED';
  if (invitation.expiredAt || invitation.expiresAt.getTime() <= now.getTime()) return 'EXPIRED';
  return 'PENDING';
}
