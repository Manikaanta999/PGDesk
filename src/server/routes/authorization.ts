import type { AuthenticatedRole } from '../../lib/authRoles.ts';
import { canAccessProperty } from '../../middleware/propertyAccess.ts';

export interface ScopedPropertyUser {
  id: number;
  organizationId: number;
  role: AuthenticatedRole;
  assignedPropertyIds: number[];
  organizationPropertyIds?: number[];
}

export type PropertyFilterResult =
  | { kind: 'all' }
  | { kind: 'selected'; propertyId: number }
  | { kind: 'invalid' }
  | { kind: 'forbidden' };

export function resolvePropertyFilter(value: unknown, allowedPropertyIds: number[]): PropertyFilterResult {
  if (value === undefined) return { kind: 'all' };
  if (typeof value !== 'string' && typeof value !== 'number') return { kind: 'invalid' };
  if (typeof value === 'string' && !/^\d+$/.test(value)) return { kind: 'invalid' };

  const propertyId = Number(value);
  if (!Number.isSafeInteger(propertyId) || propertyId < 1) return { kind: 'invalid' };
  if (!allowedPropertyIds.includes(propertyId)) return { kind: 'forbidden' };
  return { kind: 'selected', propertyId };
}

export function canAccessNoticeScope(user: ScopedPropertyUser, propertyId: number | null): boolean {
  return propertyId === null ? user.role === 'OWNER' : canAccessProperty(user, propertyId);
}

export function hasConsistentPaymentRelations(
  organizationId: number,
  payment: { organizationId: number; tenantId: number },
  invoice: { organizationId: number; tenantId: number; propertyId: number },
  tenant: { id: number; organizationId: number; propertyId: number }
): boolean {
  return (
    payment.organizationId === organizationId &&
    invoice.organizationId === organizationId &&
    tenant.organizationId === organizationId &&
    payment.tenantId === invoice.tenantId &&
    payment.tenantId === tenant.id &&
    invoice.tenantId === tenant.id &&
    invoice.propertyId === tenant.propertyId
  );
}

export function floorBelongsToProperty(
  floor: { organizationId: number; propertyId: number } | undefined,
  organizationId: number,
  propertyId: number
): boolean {
  return floor?.organizationId === organizationId && floor.propertyId === propertyId;
}

export function canAccessOrganizationSettings(role: AuthenticatedRole): boolean {
  return role === 'OWNER';
}

export function isPublicEnquiryEligible(
  property: { isPublic: boolean; deletedAt: Date | null },
  organizationSlug: string,
  demoEnabled: boolean,
  platformOrganizationSlug: string
): boolean {
  return (
    property.isPublic &&
    property.deletedAt === null &&
    organizationSlug !== platformOrganizationSlug &&
    (demoEnabled || organizationSlug !== 'sharma-residency')
  );
}

export function canAccessUploadedFile(
  user: ScopedPropertyUser,
  file: { organizationId: number; ownerUserId: number | null; isPrivate: boolean },
  linkedTenants: Array<{ userId: number | null; propertyId: number }>
): boolean {
  if (file.organizationId !== user.organizationId) return false;
  if (user.role === 'OWNER') return true;

  if (user.role === 'TENANT') {
    return file.ownerUserId === user.id || linkedTenants.some((tenant) => tenant.userId === user.id);
  }

  const linkedToAccessibleProperty = linkedTenants.some((tenant) => canAccessProperty(user, tenant.propertyId));
  if (file.isPrivate) return linkedToAccessibleProperty;
  return file.ownerUserId === user.id || linkedToAccessibleProperty;
}

export function isUploadedFileReference(url: string | null | undefined): boolean {
  if (!url) return false;
  return url.trim().toLowerCase().includes('/api/files');
}

export function parseUploadedFileId(url: string | null | undefined): number | null {
  if (!url) return null;
  const match = /^\/api\/files\/([1-9]\d*)$/.exec(url);
  if (!match) return null;

  const fileId = Number(match[1]);
  return Number.isSafeInteger(fileId) ? fileId : null;
}

export interface UploadedFileReferenceRecord {
  id: number;
  organizationId: number;
  ownerUserId: number | null;
  isPrivate: boolean;
  status?: string;
  tenantId?: number | null;
}

export function validatePropertyPhotoReferences(
  user: { id: number; organizationId: number },
  photos: string[],
  uploadedFilesById: ReadonlyMap<number, UploadedFileReferenceRecord>,
  existingPhotos: readonly string[] = []
): { ok: true } | { ok: false; status: 400 | 403; error: string } {
  const existingSet = new Set(existingPhotos);
  for (const photo of photos) {
    if (!isUploadedFileReference(photo)) continue;
    const fileId = parseUploadedFileId(photo);
    if (fileId === null) {
      return { ok: false, status: 400, error: 'Invalid property photo file URL' };
    }
    if (existingSet.has(photo)) continue;
    const file = uploadedFilesById.get(fileId);
    if (!file || !canAttachUploadedFileReference(user, file)) {
      return {
        ok: false,
        status: 403,
        error: 'You can only attach your own ready uploaded property photos',
      };
    }
  }
  return { ok: true };
}

export function canAssociateTenantDocument(
  user: { id: number; organizationId: number },
  tenant: { id: number; organizationId: number },
  file: {
    organizationId: number;
    ownerUserId: number | null;
    isPrivate: boolean;
    tenantId: number | null;
    status?: string;
  }
): boolean {
  return (
    tenant.organizationId === user.organizationId &&
    file.organizationId === tenant.organizationId &&
    file.ownerUserId === user.id &&
    file.isPrivate &&
    (file.status === undefined || file.status === 'READY') &&
    (file.tenantId === null || file.tenantId === tenant.id)
  );
}

export function canAttachUploadedFileReference(
  user: { id: number; organizationId: number },
  file: {
    organizationId: number;
    ownerUserId: number | null;
    isPrivate: boolean;
    status?: string;
    tenantId?: number | null;
  },
  opts?: { requirePrivate?: boolean; allowedTenantId?: number | null }
): boolean {
  if (file.organizationId !== user.organizationId) return false;
  if (file.ownerUserId !== user.id) return false;
  if (file.status !== undefined && file.status !== 'READY') return false;
  if (opts?.requirePrivate && !file.isPrivate) return false;
  if (
    opts?.allowedTenantId !== undefined &&
    file.tenantId !== undefined &&
    file.tenantId !== null &&
    file.tenantId !== opts.allowedTenantId
  ) {
    return false;
  }
  return true;
}
