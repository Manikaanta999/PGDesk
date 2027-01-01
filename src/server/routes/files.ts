import crypto from 'node:crypto';
import { type NextFunction, type RequestHandler, type Response, Router } from 'express';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import { checkPlanFeatureAccess, checkPlanStorageLimit } from '../../lib/billing.ts';
import { isSubscriptionsEnabled } from '../../lib/entitlements.ts';
import {
  decryptBinaryEnvelope,
  encryptBinaryEnvelope,
  isEncryptedEnvelopeBuffer,
  loadEncryptionKeyring,
  type EncryptionKeyring,
} from '../../lib/encryption.ts';
import {
  FILE_CATEGORIES,
  FILE_CATEGORY_POLICIES,
  folderToCategory,
  isPrivateCategory,
  MAX_FILE_BYTES,
  sanitizeUploadFilename,
  VALID_FILE_CATEGORIES,
  validateFileMetadata,
  type FileCategory,
} from '../../lib/fileValidation.ts';
import { checkRateLimit } from '../../lib/security.ts';
import {
  buildStorageKey,
  getProviderStorageLocation,
  isSupportedStorageProvider,
  resolveStorageProvider,
  storageService,
  validateBufferMagicBytes,
  type StorageProvider,
  type StorageProviderKind,
} from '../../lib/storage.ts';
import { AuthRequest, requireAuth } from '../../middleware/auth.ts';
import { requireActiveSubscription } from '../../middleware/subscription.ts';
import { logAudit, recordAuditTx } from '../audit.ts';
import {
  EncryptionServiceUnavailableError,
  loadEncryptionKeyringSafely,
  organizationKeyStore,
  type OrganizationKeyStore,
} from '../fileEncryption.ts';
import { canAccessUploadedFile, parseUploadedFileId } from './authorization.ts';
import { logServerError, logServerWarn, sanitizeErrorForLog } from '../safeLogger.ts';
import { normalizePaymentMethodsList, resolveOrganizationPaymentMethods } from '../../lib/upiPayment.ts';

export type UploadedFileRecord = Omit<typeof schema.uploadedFiles.$inferSelect, 'contentSha256'> & {
  contentSha256?: string | null;
};
export type UploadedFileInsert = typeof schema.uploadedFiles.$inferInsert;
export type UploadedFileStatus = 'PENDING_UPLOAD' | 'READY' | 'DELETE_PENDING' | 'DELETED';

export const FILE_DELETE_FAST_ATTEMPTS = 8;
export const FILE_DELETE_LONG_TERM_INTERVAL_MINUTES = 24 * 60; // 1440 min (24h)
export const FILE_DELETE_LEASE_MS = 5 * 60 * 1000;

export type StorageDeletionFailureReason =
  | 'UNSUPPORTED_PROVIDER'
  | 'UNKNOWN_STORAGE_LOCATION'
  | 'STORAGE_LOCATION_MISMATCH'
  | 'PROVIDER_UNAVAILABLE';

export class StorageDeletionBlockedError extends Error {
  readonly reason: StorageDeletionFailureReason;
  constructor(reason: StorageDeletionFailureReason, message: string) {
    super(message);
    this.name = 'StorageDeletionBlockedError';
    this.reason = reason;
  }
}

export function getFileDeleteRetrySchedule(
  attemptCount: number,
  now: Date
): { isStuck: boolean; delayMinutes: number; nextAttemptAt: Date } {
  const safeAttempt = Math.max(1, Math.floor(attemptCount));
  if (safeAttempt > FILE_DELETE_FAST_ATTEMPTS) {
    return {
      isStuck: true,
      delayMinutes: FILE_DELETE_LONG_TERM_INTERVAL_MINUTES,
      nextAttemptAt: new Date(now.getTime() + FILE_DELETE_LONG_TERM_INTERVAL_MINUTES * 60_000),
    };
  }
  const delayMinutes = 2 ** (safeAttempt - 1);
  return {
    isStuck: false,
    delayMinutes,
    nextAttemptAt: new Date(now.getTime() + delayMinutes * 60_000),
  };
}

export function sanitizeDeleteErrorMessage(err: unknown): string {
  if (err instanceof StorageDeletionBlockedError) {
    return `${err.reason}: ${err.message}`.slice(0, 300);
  }
  const sanitized = sanitizeErrorForLog(err);
  const rawMessage =
    typeof (sanitized as { message?: unknown })?.message === 'string'
      ? (sanitized as { message: string }).message
      : 'Storage deletion failed';
  return rawMessage
    .replace(/https?:\/\/\S+/gi, '[URL_REDACTED]')
    .slice(0, 300);
}

export async function deleteStorageObjectForFile(
  file: Pick<UploadedFileRecord, 'id' | 'provider' | 'storageLocation' | 'storageKey'>,
  resolveActiveStorage: () => StorageProvider,
  resolveByProvider: (provider: StorageProviderKind) => StorageProvider = (provider) =>
    resolveStorageProvider(provider)
): Promise<boolean> {
  if (!isSupportedStorageProvider(file.provider)) {
    throw new StorageDeletionBlockedError(
      'UNSUPPORTED_PROVIDER',
      `Unsupported storage provider "${String(file.provider)}"; manual verification required.`
    );
  }
  if (!file.storageLocation || !file.storageLocation.trim()) {
    throw new StorageDeletionBlockedError(
      'UNKNOWN_STORAGE_LOCATION',
      'Immutable storage_location is missing; manual verification required.'
    );
  }

  const activeStorage = resolveActiveStorage();
  let targetProvider: StorageProvider;
  try {
    targetProvider =
      activeStorage.providerName === file.provider
        ? activeStorage
        : resolveByProvider(file.provider);
  } catch (err) {
    throw new StorageDeletionBlockedError(
      'PROVIDER_UNAVAILABLE',
      `Unable to initialize provider "${file.provider}": ${sanitizeDeleteErrorMessage(err)}`
    );
  }

  const info = targetProvider.getProviderInfo();
  if (!info.configured) {
    throw new StorageDeletionBlockedError(
      'PROVIDER_UNAVAILABLE',
      `Storage provider "${file.provider}" is not configured.`
    );
  }

  const currentLocation = getProviderStorageLocation(targetProvider);
  if (!currentLocation) {
    throw new StorageDeletionBlockedError(
      'PROVIDER_UNAVAILABLE',
      `Storage provider "${file.provider}" did not report a canonical location.`
    );
  }

  if (currentLocation !== file.storageLocation) {
    throw new StorageDeletionBlockedError(
      'STORAGE_LOCATION_MISMATCH',
      'Active storage destination does not match the recorded immutable storage_location.'
    );
  }

  return targetProvider.deleteObject(file.storageKey);
}

async function executeClaimedStorageDeletion(params: {
  file: UploadedFileRecord;
  claimToken: string;
  finishTime: Date;
  database: typeof db;
  resolveStorage: () => StorageProvider;
  resolveStorageByProvider: (provider: StorageProviderKind) => StorageProvider;
  updateUploadedFile?: FilesRouterDeps['updateUploadedFile'];
  useCustomPersistence?: boolean;
}): Promise<{
  outcome: 'deleted' | 'retry' | 'claim_lost';
  reason?: StorageDeletionFailureReason | 'TRANSIENT_FAILURE';
  isStuck?: boolean;
  nextAttemptAt?: Date;
  finalizeDbFailed?: boolean;
}> {
  const applyCasUpdate = async (set: Partial<UploadedFileInsert>): Promise<boolean> => {
    if (params.useCustomPersistence && params.updateUploadedFile) {
      const updated = await params.updateUploadedFile({
        id: params.file.id,
        organizationId: params.file.organizationId,
        expectedStatus: 'DELETE_PENDING',
        expectedClaimToken: params.claimToken,
        set,
      });
      return Boolean(updated);
    }
    const updatedRows = await params.database
      .update(schema.uploadedFiles)
      .set(set)
      .where(
        and(
          eq(schema.uploadedFiles.id, params.file.id),
          eq(schema.uploadedFiles.organizationId, params.file.organizationId),
          eq(schema.uploadedFiles.status, 'DELETE_PENDING'),
          eq(schema.uploadedFiles.deleteClaimToken, params.claimToken)
        )
      )
      .returning({ id: schema.uploadedFiles.id });
    return updatedRows.length > 0;
  };

  try {
    await deleteStorageObjectForFile(
      params.file,
      params.resolveStorage,
      params.resolveStorageByProvider
    );

    const finalizedSet: Partial<UploadedFileInsert> = {
      status: 'DELETED',
      contentBase64: null,
      deletedAt: params.finishTime,
      nextDeleteAttemptAt: null,
      lastDeleteError: null,
      deleteClaimToken: null,
    };

    try {
      const finalized = await applyCasUpdate(finalizedSet);
      if (!finalized) {
        logServerWarn('files.delete_claim_lost', {
          organizationId: params.file.organizationId,
          context: { fileId: params.file.id },
        });
        return { outcome: 'claim_lost' };
      }
      return { outcome: 'deleted' };
    } catch (finalizeErr) {
      logServerWarn('files.delete_finalize_db_failed', {
        organizationId: params.file.organizationId,
        context: {
          fileId: params.file.id,
          error: sanitizeErrorForLog(finalizeErr),
        },
      });
      return { outcome: 'deleted', finalizeDbFailed: true };
    }
  } catch (storageErr) {
    const reason: StorageDeletionFailureReason | 'TRANSIENT_FAILURE' =
      storageErr instanceof StorageDeletionBlockedError
        ? storageErr.reason
        : 'TRANSIENT_FAILURE';
    const isPermanentConfigBlock =
      reason === 'UNKNOWN_STORAGE_LOCATION' ||
      reason === 'STORAGE_LOCATION_MISMATCH' ||
      reason === 'UNSUPPORTED_PROVIDER';
    const nextAttempt = isPermanentConfigBlock
      ? Math.max((params.file.deleteAttempts ?? 0) + 1, FILE_DELETE_FAST_ATTEMPTS + 1)
      : (params.file.deleteAttempts ?? 0) + 1;
    const schedule = getFileDeleteRetrySchedule(nextAttempt, params.finishTime);
    const sanitizedError = sanitizeDeleteErrorMessage(storageErr);

    const retrySet: Partial<UploadedFileInsert> = {
      deleteAttempts: nextAttempt,
      nextDeleteAttemptAt: schedule.nextAttemptAt,
      lastDeleteError: sanitizedError,
      deleteClaimToken: null,
    };
    try {
      const recordedRetry = await applyCasUpdate(retrySet);
      if (!recordedRetry) {
        logServerWarn('files.delete_claim_lost', {
          organizationId: params.file.organizationId,
          context: { fileId: params.file.id },
        });
        return { outcome: 'claim_lost' };
      }
    } catch {
      // Lease expiration will allow cleanup worker reclaim if retry-state persist fails
    }

    return {
      outcome: 'retry',
      reason,
      isStuck: schedule.isStuck,
      nextAttemptAt: schedule.nextAttemptAt,
    };
  }
}

export interface LinkedAccessRecord {
  userId: number | null;
  propertyId: number;
}

export interface FilesRouterDeps {
  database?: typeof db;
  authMiddleware?: RequestHandler;
  subscriptionMiddleware?: RequestHandler;
  storage?: StorageProvider | (() => StorageProvider);
  now?: () => Date;
  checkUploadRateLimit?: (userId: number) => Promise<boolean> | boolean;
  insertUploadedFile?: (values: UploadedFileInsert) => Promise<UploadedFileRecord>;
  findUploadedFileById?: (params: {
    id: number;
    organizationId: number;
    includeDeleted?: boolean;
  }) => Promise<UploadedFileRecord | null>;
  updateUploadedFile?: (params: {
    id: number;
    organizationId: number;
    expectedStatus?: UploadedFileStatus;
    expectedClaimToken?: string | null;
    requireDeletableForTenant?: boolean;
    set: Partial<UploadedFileInsert>;
  }) => Promise<UploadedFileRecord | null>;
  findLinkedAccessRecords?: (params: {
    file: UploadedFileRecord;
    organizationId: number;
    includeNonPrivateLinks: boolean;
  }) => Promise<LinkedAccessRecord[]>;
  hasActiveFileReferences?: (params: { fileId: number; organizationId: number }) => Promise<boolean>;
  recordAudit?: typeof logAudit;
  recordAuditTx?: typeof recordAuditTx;
  resolveStorageByProvider?: (provider: StorageProviderKind) => StorageProvider;
  loadKeyring?: () => EncryptionKeyring;
  keyStore?: OrganizationKeyStore;
  checkStorageQuota?: (params: {
    organizationId: number;
    bytesToAdd: number;
    role: string;
  }) => Promise<{ allowed: boolean; status?: 402 | 403; code?: string; message?: string }>;
}

export const DEFAULT_READY_ORPHAN_RETENTION_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY = 'cron:cleanup-uploads:stage-b-cursor:v1';

export interface CleanupExpiredUploadsDeps {
  database?: typeof db;
  storage?: StorageProvider | (() => StorageProvider);
  resolveStorageByProvider?: (provider: StorageProviderKind) => StorageProvider;
  now?: () => Date;
  readyOrphanRetentionMs?: number;
  scopeOrganizationIds?: readonly number[];
  stageBCursorKey?: string;
  findExpiredPendingFiles?: (cutoff: Date, limit: number) => Promise<UploadedFileRecord[]>;
  findUnattachedReadyFiles?: (cutoff: Date, limit: number) => Promise<UploadedFileRecord[]>;
  findReferencedFileIds?: (organizationId: number, fileIds: number[]) => Promise<Set<number>>;
  markFileDeleted?: (fileId: number) => Promise<void>;
}

export interface CleanupExpiredUploadsResult {
  cleanedCount: number;
  pendingRetryCount: number;
  stuckCount: number;
  unknownLocationCount: number;
  locationMismatchCount: number;
  providerUnavailableCount: number;
}

const presignRequestSchema = z.object({
  fileName: z.string().trim().min(1, 'File name is required').max(200),
  mimeType: z.string().trim().min(1, 'MIME type is required'),
  sizeBytes: z.coerce.number().int(),
  category: z.enum(FILE_CATEGORIES).optional(),
  folder: z.string().trim().optional(),
});

const confirmRequestSchema = z.object({
  fileId: z.coerce.number().int().positive(),
});

export const requireOwnerManagerSubscription: RequestHandler = (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  if (req.user?.role === 'TENANT') return next();
  return requireActiveSubscription(req, res, next);
};

async function defaultInsertUploadedFile(
  values: UploadedFileInsert,
  executor: typeof db = db
): Promise<UploadedFileRecord> {
  const [record] = await executor.insert(schema.uploadedFiles).values(values).returning();
  return record;
}

async function defaultFindUploadedFileById(
  params: {
    id: number;
    organizationId: number;
    includeDeleted?: boolean;
  },
  executor: Pick<typeof db, 'select'> = db
): Promise<UploadedFileRecord | null> {
  const conditions = [
    eq(schema.uploadedFiles.id, params.id),
    eq(schema.uploadedFiles.organizationId, params.organizationId),
  ];
  if (!params.includeDeleted) {
    conditions.push(inArray(schema.uploadedFiles.status, ['PENDING_UPLOAD', 'READY']));
  }
  const [file] = await executor
    .select()
    .from(schema.uploadedFiles)
    .where(and(...conditions))
    .limit(1);
  return file ?? null;
}

async function defaultUpdateUploadedFile(
  params: {
    id: number;
    organizationId: number;
    expectedStatus?: UploadedFileStatus;
    expectedClaimToken?: string | null;
    requireDeletableForTenant?: boolean;
    set: Partial<UploadedFileInsert>;
  },
  executor: Pick<typeof db, 'update'> = db
): Promise<UploadedFileRecord | null> {
  const conditions = [
    eq(schema.uploadedFiles.id, params.id),
    eq(schema.uploadedFiles.organizationId, params.organizationId),
  ];
  if (params.expectedStatus !== undefined) {
    conditions.push(eq(schema.uploadedFiles.status, params.expectedStatus));
  }
  if (params.expectedClaimToken !== undefined) {
    conditions.push(
      params.expectedClaimToken === null
        ? isNull(schema.uploadedFiles.deleteClaimToken)
        : eq(schema.uploadedFiles.deleteClaimToken, params.expectedClaimToken)
    );
  }
  if (params.requireDeletableForTenant) {
    const deletableCondition = or(
      isNull(schema.uploadedFiles.tenantId),
      eq(schema.uploadedFiles.status, 'PENDING_UPLOAD')
    );
    if (deletableCondition) {
      conditions.push(deletableCondition);
    }
  }
  const [updated] = await executor
    .update(schema.uploadedFiles)
    .set(params.set)
    .where(and(...conditions))
    .returning();
  return updated ?? null;
}

export async function defaultFindLinkedAccessRecords(
  params: {
    file: UploadedFileRecord;
    organizationId: number;
    includeNonPrivateLinks: boolean;
  },
  executor: Pick<typeof db, 'select'> = db
): Promise<LinkedAccessRecord[]> {
  const linkedRecords: LinkedAccessRecord[] = await executor
    .select({ userId: schema.tenants.userId, propertyId: schema.tenants.propertyId })
    .from(schema.uploadedFiles)
    .innerJoin(schema.tenants, eq(schema.tenants.id, schema.uploadedFiles.tenantId))
    .where(
      and(
        eq(schema.uploadedFiles.id, params.file.id),
        eq(schema.uploadedFiles.organizationId, params.organizationId),
        eq(schema.tenants.organizationId, params.organizationId),
        isNull(schema.tenants.deletedAt)
      )
    );

  if (params.file.category === 'PAYMENT_QR') {
    const fileUrl = `/api/files/${params.file.id}`;
    const [orgRow] = await executor
      .select({
        upiId: schema.organizations.upiId,
        upiPayeeName: schema.organizations.upiPayeeName,
        bankDetails: schema.organizations.bankDetails,
        paymentMethods: schema.organizations.paymentMethods,
      })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, params.organizationId))
      .limit(1);

    const methods = resolveOrganizationPaymentMethods(orgRow);
    const matchedQr = methods.some((m) => m.qrImageUrl === fileUrl);
    if (!matchedQr) {
      return linkedRecords;
    }
    const hasActiveQr = methods.some((m) => m.qrImageUrl === fileUrl && m.isActive);
    const [orgProperties, activeTenants] = await Promise.all([
      executor
        .select({ id: schema.properties.id })
        .from(schema.properties)
        .where(and(eq(schema.properties.organizationId, params.organizationId), isNull(schema.properties.deletedAt))),
      hasActiveQr
        ? executor
            .select({ userId: schema.tenants.userId, propertyId: schema.tenants.propertyId })
            .from(schema.tenants)
            .where(
              and(
                eq(schema.tenants.organizationId, params.organizationId),
                isNull(schema.tenants.deletedAt),
                eq(schema.tenants.status, 'ACTIVE')
              )
            )
        : Promise.resolve([]),
    ]);
    linkedRecords.push(
      ...orgProperties.map((p) => ({ userId: null, propertyId: p.id })),
      ...activeTenants
    );
    return linkedRecords;
  }

  const includePaymentLinks =
    params.includeNonPrivateLinks ||
    params.file.category === 'PAYMENT_PROOF' ||
    params.file.category === 'PAYMENT_SIGNATURE';
  if (!includePaymentLinks) {
    return linkedRecords;
  }

  const fileUrl = `/api/files/${params.file.id}`;
  const paymentRecordsPromise = executor
    .select({ userId: schema.tenants.userId, propertyId: schema.invoices.propertyId })
    .from(schema.payments)
    .innerJoin(
      schema.invoices,
      and(
        eq(schema.invoices.id, schema.payments.invoiceId),
        eq(schema.invoices.organizationId, schema.payments.organizationId),
        eq(schema.invoices.tenantId, schema.payments.tenantId)
      )
    )
    .innerJoin(
      schema.tenants,
      and(
        eq(schema.tenants.id, schema.payments.tenantId),
        eq(schema.tenants.organizationId, schema.payments.organizationId),
        eq(schema.tenants.propertyId, schema.invoices.propertyId),
        isNull(schema.tenants.deletedAt)
      )
    )
    .where(
      and(
        eq(schema.payments.organizationId, params.organizationId),
        or(eq(schema.payments.screenshotUrl, fileUrl), eq(schema.payments.studentSignatureUrl, fileUrl))
      )
    );

  if (!params.includeNonPrivateLinks) {
    const paymentRecords = await paymentRecordsPromise;
    linkedRecords.push(...paymentRecords);
    return linkedRecords;
  }

  const [complaintRecords, paymentRecords, tenantPhotoRecords, properties] = await Promise.all([
    executor
      .select({ userId: schema.tenants.userId, propertyId: schema.complaints.propertyId })
      .from(schema.complaints)
      .innerJoin(
        schema.tenants,
        and(
          eq(schema.tenants.id, schema.complaints.tenantId),
          eq(schema.tenants.organizationId, schema.complaints.organizationId),
          eq(schema.tenants.propertyId, schema.complaints.propertyId),
          isNull(schema.tenants.deletedAt)
        )
      )
      .where(
        and(
          eq(schema.complaints.organizationId, params.organizationId),
          eq(schema.complaints.photoUrl, fileUrl)
        )
      ),
    paymentRecordsPromise,
    executor
      .select({ userId: schema.tenants.userId, propertyId: schema.tenants.propertyId })
      .from(schema.tenants)
      .where(
        and(
          eq(schema.tenants.organizationId, params.organizationId),
          eq(schema.tenants.photoUrl, fileUrl),
          isNull(schema.tenants.deletedAt)
        )
      ),
    executor
      .select({ id: schema.properties.id, photos: schema.properties.photos })
      .from(schema.properties)
      .where(
        and(
          eq(schema.properties.organizationId, params.organizationId),
          isNull(schema.properties.deletedAt)
        )
      ),
  ]);

  linkedRecords.push(...complaintRecords, ...paymentRecords, ...tenantPhotoRecords);
  linkedRecords.push(
    ...properties
      .filter((property) => property.photos.includes(fileUrl))
      .map((property) => ({ userId: null, propertyId: property.id }))
  );

  return linkedRecords;
}

function extractMatchingUploadedFileId(
  rawUrl: string | null | undefined,
  candidateIds: ReadonlySet<number>
): number | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  const match = /^\/api\/files\/([1-9]\d*)(?:\?.*)?$/i.exec(trimmed);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && candidateIds.has(id) ? id : null;
}

export async function findReferencedFileIds(
  organizationId: number,
  candidateFileIds: number[],
  executor: Pick<typeof db, 'select'> = db
): Promise<Set<number>> {
  const referenced = new Set<number>();
  const candidateSet = new Set(candidateFileIds.filter((id) => Number.isSafeInteger(id) && id > 0));
  if (candidateSet.size === 0) return referenced;

  const [orgRows, userRows, propertyRows, tenantRows, paymentRows, complaintRows] = await Promise.all([
    executor
      .select({
        logoUrl: schema.organizations.logoUrl,
        paymentMethods: schema.organizations.paymentMethods,
      })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, organizationId)),
    executor
      .select({ photoUrl: schema.users.photoUrl })
      .from(schema.users)
      .where(and(eq(schema.users.organizationId, organizationId), isNotNull(schema.users.photoUrl))),
    executor
      .select({ photos: schema.properties.photos })
      .from(schema.properties)
      .where(eq(schema.properties.organizationId, organizationId)),
    executor
      .select({
        photoUrl: schema.tenants.photoUrl,
        idDocumentUrl: schema.tenants.idDocumentUrl,
      })
      .from(schema.tenants)
      .where(
        and(
          eq(schema.tenants.organizationId, organizationId),
          or(isNotNull(schema.tenants.photoUrl), isNotNull(schema.tenants.idDocumentUrl))
        )
      ),
    executor
      .select({
        screenshotUrl: schema.payments.screenshotUrl,
        studentSignatureUrl: schema.payments.studentSignatureUrl,
      })
      .from(schema.payments)
      .where(
        and(
          eq(schema.payments.organizationId, organizationId),
          or(
            isNotNull(schema.payments.screenshotUrl),
            isNotNull(schema.payments.studentSignatureUrl)
          )
        )
      ),
    executor
      .select({ photoUrl: schema.complaints.photoUrl })
      .from(schema.complaints)
      .where(and(eq(schema.complaints.organizationId, organizationId), isNotNull(schema.complaints.photoUrl))),
  ]);

  const recordRef = (url: string | null | undefined) => {
    const id = extractMatchingUploadedFileId(url, candidateSet);
    if (id !== null) referenced.add(id);
  };

  for (const row of orgRows) {
    recordRef(row.logoUrl);
    for (const pm of normalizePaymentMethodsList(row.paymentMethods)) {
      recordRef(pm.qrImageUrl);
    }
  }
  for (const row of userRows) recordRef(row.photoUrl);
  for (const row of propertyRows) {
    if (Array.isArray(row.photos)) {
      for (const photoUrl of row.photos) recordRef(photoUrl);
    }
  }
  for (const row of tenantRows) {
    recordRef(row.photoUrl);
    recordRef(row.idDocumentUrl);
  }
  for (const row of paymentRows) {
    recordRef(row.screenshotUrl);
    recordRef(row.studentSignatureUrl);
  }
  for (const row of complaintRows) recordRef(row.photoUrl);

  return referenced;
}

export async function hasActiveFileReferences(
  params: { fileId: number; organizationId: number },
  executor: Pick<typeof db, 'select'> = db
): Promise<boolean> {
  const referenced = await findReferencedFileIds(params.organizationId, [params.fileId], executor);
  return referenced.has(params.fileId);
}

export async function cleanupExpiredUploads(
  deps: CleanupExpiredUploadsDeps = {}
): Promise<CleanupExpiredUploadsResult> {
  const database = deps.database ?? db;
  const storageDep = deps.storage;
  const resolveStorage: () => StorageProvider =
    typeof storageDep === 'function' ? storageDep : () => storageDep ?? storageService;
  const resolveByProvider =
    deps.resolveStorageByProvider ?? ((provider: StorageProviderKind) => resolveStorageProvider(provider));
  const nowFn = deps.now ?? (() => new Date());
  const now = nowFn();
  const retentionMs = Math.max(0, deps.readyOrphanRetentionMs ?? DEFAULT_READY_ORPHAN_RETENTION_MS);
  const readyCutoff = new Date(now.getTime() - retentionMs);

  let scopedOrgIds: number[] | undefined;
  let scopedOrgSet: Set<number> | undefined;
  if (deps.scopeOrganizationIds !== undefined) {
    if (!Array.isArray(deps.scopeOrganizationIds) || deps.scopeOrganizationIds.length === 0) {
      throw new Error('cleanupExpiredUploads scopeOrganizationIds must be a non-empty array when provided.');
    }
    const deduped: number[] = [];
    const seen = new Set<number>();
    for (const rawId of deps.scopeOrganizationIds) {
      if (!Number.isSafeInteger(rawId) || rawId <= 0) {
        throw new Error('cleanupExpiredUploads scopeOrganizationIds must contain positive integer organization IDs.');
      }
      if (!seen.has(rawId)) {
        seen.add(rawId);
        deduped.push(rawId);
      }
    }
    scopedOrgIds = deduped;
    scopedOrgSet = seen;
  }

  let stageBCursorKey = DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY;
  if (deps.stageBCursorKey !== undefined) {
    const trimmedKey = deps.stageBCursorKey.trim();
    if (!trimmedKey || trimmedKey.length > 200 || !/^[A-Za-z0-9:_-]+$/.test(trimmedKey)) {
      throw new Error('cleanupExpiredUploads stageBCursorKey contains invalid characters or is empty.');
    }
    if (trimmedKey === DEFAULT_STAGE_B_ORPHAN_CURSOR_KEY) {
      throw new Error('cleanupExpiredUploads custom stageBCursorKey cannot match the production cursor key.');
    }
    if (/^[0-9a-f]{64}$/i.test(trimmedKey)) {
      throw new Error('cleanupExpiredUploads custom stageBCursorKey cannot resemble a SHA-256 rate-limit hash.');
    }
    stageBCursorKey = trimmedKey;
  } else if (scopedOrgIds !== undefined) {
    throw new Error('cleanupExpiredUploads requires an isolated stageBCursorKey when scopeOrganizationIds is specified.');
  }

  const orgScopeCondition =
    scopedOrgIds !== undefined
      ? inArray(schema.uploadedFiles.organizationId, scopedOrgIds)
      : undefined;

  const isCustomTestHarness = Boolean(
    (deps.findExpiredPendingFiles || deps.findUnattachedReadyFiles || deps.markFileDeleted) &&
      !deps.database
  );

  let cleanedCount = 0;

  if (isCustomTestHarness) {
    let pendingRetryCount = 0;
    let stuckCount = 0;
    let unknownLocationCount = 0;
    let locationMismatchCount = 0;
    let providerUnavailableCount = 0;

    const rawExpiredRows = deps.findExpiredPendingFiles
      ? await deps.findExpiredPendingFiles(now, 100)
      : [];
    const expiredRows = scopedOrgSet
      ? rawExpiredRows.filter((file) => scopedOrgSet!.has(file.organizationId))
      : rawExpiredRows;
    for (const file of expiredRows) {
      try {
        await deleteStorageObjectForFile(file, resolveStorage, resolveByProvider);
        if (deps.markFileDeleted) {
          await deps.markFileDeleted(file.id);
        }
        cleanedCount += 1;
      } catch (err) {
        pendingRetryCount += 1;
        if (err instanceof StorageDeletionBlockedError) {
          if (err.reason === 'UNKNOWN_STORAGE_LOCATION') {
            unknownLocationCount += 1;
            stuckCount += 1;
          } else if (err.reason === 'STORAGE_LOCATION_MISMATCH') {
            locationMismatchCount += 1;
            stuckCount += 1;
          } else if (err.reason === 'PROVIDER_UNAVAILABLE') {
            providerUnavailableCount += 1;
          }
        }
        logServerWarn('files.cleanup_remote_delete_failed', {
          context: {
            fileId: file.id,
            storageKey: file.storageKey,
            error: sanitizeErrorForLog(err),
          },
        });
      }
    }

    const rawReadyOrphanCandidates = deps.findUnattachedReadyFiles
      ? await deps.findUnattachedReadyFiles(readyCutoff, 100)
      : [];
    const readyOrphanCandidates = scopedOrgSet
      ? rawReadyOrphanCandidates.filter((file) => scopedOrgSet!.has(file.organizationId))
      : rawReadyOrphanCandidates;
    if (readyOrphanCandidates.length > 0) {
      const candidatesByOrg = new Map<number, UploadedFileRecord[]>();
      for (const file of readyOrphanCandidates) {
        const list = candidatesByOrg.get(file.organizationId) ?? [];
        list.push(file);
        candidatesByOrg.set(file.organizationId, list);
      }

      const resolveReferencedIds =
        deps.findReferencedFileIds ??
        ((orgId: number, ids: number[]) => findReferencedFileIds(orgId, ids, database));

      for (const [organizationId, orgFiles] of candidatesByOrg.entries()) {
        const preScanReferenced = await resolveReferencedIds(
          organizationId,
          orgFiles.map((f) => f.id)
        );
        for (const file of orgFiles) {
          if (preScanReferenced.has(file.id)) continue;
          try {
            await deleteStorageObjectForFile(file, resolveStorage, resolveByProvider);
            if (deps.markFileDeleted) {
              await deps.markFileDeleted(file.id);
            }
            cleanedCount += 1;
          } catch (err) {
            pendingRetryCount += 1;
            if (err instanceof StorageDeletionBlockedError) {
              if (err.reason === 'UNKNOWN_STORAGE_LOCATION') {
                unknownLocationCount += 1;
                stuckCount += 1;
              } else if (err.reason === 'STORAGE_LOCATION_MISMATCH') {
                locationMismatchCount += 1;
                stuckCount += 1;
              } else if (err.reason === 'PROVIDER_UNAVAILABLE') {
                providerUnavailableCount += 1;
              }
            }
            logServerWarn('files.cleanup_orphan_ready_delete_failed', {
              context: {
                fileId: file.id,
                organizationId,
                error: sanitizeErrorForLog(err),
              },
            });
          }
        }
      }
    }

    return {
      cleanedCount,
      pendingRetryCount,
      stuckCount,
      unknownLocationCount,
      locationMismatchCount,
      providerUnavailableCount,
    };
  }

  // Stage A: Transition expired PENDING_UPLOAD rows to DELETE_PENDING (FOR UPDATE SKIP LOCKED)
  const CLEANUP_BATCH_SIZE = 100;
  for (let batch = 0; batch < 10; batch += 1) {
    const claimedExpiredIds = await database.transaction(async (tx) => {
      const rows = await tx
        .select({ id: schema.uploadedFiles.id })
        .from(schema.uploadedFiles)
        .where(
          and(
            eq(schema.uploadedFiles.status, 'PENDING_UPLOAD'),
            isNotNull(schema.uploadedFiles.expiresAt),
            lt(schema.uploadedFiles.expiresAt, now),
            orgScopeCondition
          )
        )
        .orderBy(asc(schema.uploadedFiles.id))
        .limit(CLEANUP_BATCH_SIZE)
        .for('update', { skipLocked: true });
      if (rows.length === 0) return [];
      const ids = rows.map((r) => r.id);
      await tx
        .update(schema.uploadedFiles)
        .set({
          status: 'DELETE_PENDING',
          deleteRequestedAt: now,
          nextDeleteAttemptAt: now,
          deleteClaimToken: null,
          lastDeleteError: null,
        })
        .where(
          and(
            inArray(schema.uploadedFiles.id, ids),
            eq(schema.uploadedFiles.status, 'PENDING_UPLOAD'),
            orgScopeCondition
          )
        );
      return ids;
    });
    if (claimedExpiredIds.length < CLEANUP_BATCH_SIZE) {
      break;
    }
  }

  // Stage B: Bounded cursor-paginated scan for unattached READY orphans, persisted across runs via rate_limit_buckets
  // Far-future resetAt prevents security.ts rate-limit expiry sweeps from pruning the cursor row
  const STAGE_B_ORPHAN_CURSOR_RESET_AT = new Date('9999-12-31T00:00:00.000Z');
  const STAGE_B_MAX_PAGES_PER_RUN = 50;

  await database
    .insert(schema.rateLimitBuckets)
    .values({
      keyHash: stageBCursorKey,
      count: 0,
      resetAt: STAGE_B_ORPHAN_CURSOR_RESET_AT,
    })
    .onConflictDoNothing({ target: schema.rateLimitBuckets.keyHash });

  const [cursorRow] = await database
    .select({ count: schema.rateLimitBuckets.count })
    .from(schema.rateLimitBuckets)
    .where(eq(schema.rateLimitBuckets.keyHash, stageBCursorKey))
    .limit(1);

  const initialDbCursor = Math.max(0, Number(cursorRow?.count ?? 0));
  let lastScannedReadyId = initialDbCursor;
  let reachedEnd = false;
  let wrappedFromEnd = false;
  const resolveReferencedIds =
    deps.findReferencedFileIds ??
    ((orgId: number, ids: number[]) => findReferencedFileIds(orgId, ids, database));

  while (true) {
    let scannedPagesInPass = 0;
    let emptyAtStartCursor = false;

    for (let page = 0; page < STAGE_B_MAX_PAGES_PER_RUN; page += 1) {
      const pageRows = await database
        .select()
        .from(schema.uploadedFiles)
        .where(
          and(
            eq(schema.uploadedFiles.status, 'READY'),
            isNull(schema.uploadedFiles.tenantId),
            lt(schema.uploadedFiles.createdAt, readyCutoff),
            gt(schema.uploadedFiles.id, lastScannedReadyId),
            orgScopeCondition
          )
        )
        .orderBy(asc(schema.uploadedFiles.id))
        .limit(CLEANUP_BATCH_SIZE);

      if (pageRows.length === 0) {
        if (page === 0 && lastScannedReadyId > 0 && !wrappedFromEnd) {
          emptyAtStartCursor = true;
        } else {
          reachedEnd = true;
        }
        break;
      }

      scannedPagesInPass += 1;
      lastScannedReadyId = pageRows[pageRows.length - 1]!.id;

      const candidatesByOrg = new Map<number, UploadedFileRecord[]>();
      for (const file of pageRows) {
        if (scopedOrgSet && !scopedOrgSet.has(file.organizationId)) {
          continue;
        }
        const list = candidatesByOrg.get(file.organizationId) ?? [];
        list.push(file);
        candidatesByOrg.set(file.organizationId, list);
      }

      for (const [organizationId, orgFiles] of candidatesByOrg.entries()) {
        const preScanReferenced = await resolveReferencedIds(
          organizationId,
          orgFiles.map((f) => f.id)
        );
        const unreferencedCandidates = orgFiles.filter((f) => !preScanReferenced.has(f.id));
        if (unreferencedCandidates.length === 0) {
          continue;
        }

        await database.transaction(async (tx) => {
          const lockedCandidates = await tx
            .select()
            .from(schema.uploadedFiles)
            .where(
              and(
                inArray(
                  schema.uploadedFiles.id,
                  unreferencedCandidates.map((f) => f.id)
                ),
                eq(schema.uploadedFiles.organizationId, organizationId),
                eq(schema.uploadedFiles.status, 'READY'),
                isNull(schema.uploadedFiles.tenantId),
                lt(schema.uploadedFiles.createdAt, readyCutoff),
                orgScopeCondition
              )
            )
            .orderBy(asc(schema.uploadedFiles.id))
            .for('update', { skipLocked: true });

          if (lockedCandidates.length === 0) {
            return;
          }

          const txReferenced = await findReferencedFileIds(
            organizationId,
            lockedCandidates.map((f) => f.id),
            tx
          );
          const claimIds = lockedCandidates
            .filter((f) => !txReferenced.has(f.id))
            .map((f) => f.id);
          if (claimIds.length === 0) {
            return;
          }

          await tx
            .update(schema.uploadedFiles)
            .set({
              status: 'DELETE_PENDING',
              deleteRequestedAt: now,
              nextDeleteAttemptAt: now,
              deleteClaimToken: null,
              lastDeleteError: null,
            })
            .where(
              and(
                inArray(schema.uploadedFiles.id, claimIds),
                eq(schema.uploadedFiles.organizationId, organizationId),
                eq(schema.uploadedFiles.status, 'READY'),
                isNull(schema.uploadedFiles.tenantId),
                orgScopeCondition
              )
            );
        });
      }

      if (pageRows.length < CLEANUP_BATCH_SIZE) {
        reachedEnd = true;
        break;
      }
    }

    if (emptyAtStartCursor && scannedPagesInPass === 0 && !wrappedFromEnd) {
      wrappedFromEnd = true;
      lastScannedReadyId = 0;
      continue;
    }
    break;
  }

  const nextCursor = reachedEnd ? 0 : lastScannedReadyId;
  await database
    .update(schema.rateLimitBuckets)
    .set({
      count: nextCursor,
      resetAt: STAGE_B_ORPHAN_CURSOR_RESET_AT,
    })
    .where(
      and(
        eq(schema.rateLimitBuckets.keyHash, stageBCursorKey),
        eq(schema.rateLimitBuckets.count, initialDbCursor)
      )
    );

  // Stage C: Claim due DELETE_PENDING rows with 5-minute lease + CAS deleteClaimToken and delete storage post-commit
  for (let batch = 0; batch < 10; batch += 1) {
    const claimTime = nowFn();
    const leaseUntil = new Date(claimTime.getTime() + FILE_DELETE_LEASE_MS);
    const claimedBatch = await database.transaction(async (tx) => {
      const dueRows = await tx
        .select()
        .from(schema.uploadedFiles)
        .where(
          and(
            eq(schema.uploadedFiles.status, 'DELETE_PENDING'),
            or(
              isNull(schema.uploadedFiles.nextDeleteAttemptAt),
              lte(schema.uploadedFiles.nextDeleteAttemptAt, claimTime)
            ),
            orgScopeCondition
          )
        )
        .orderBy(asc(schema.uploadedFiles.nextDeleteAttemptAt), asc(schema.uploadedFiles.id))
        .limit(CLEANUP_BATCH_SIZE)
        .for('update', { skipLocked: true });

      const claimed: Array<{ file: UploadedFileRecord; claimToken: string }> = [];
      for (const row of dueRows) {
        const claimToken = crypto.randomUUID();
        const [updatedRow] = await tx
          .update(schema.uploadedFiles)
          .set({
            deleteClaimToken: claimToken,
            nextDeleteAttemptAt: leaseUntil,
            deleteRequestedAt: row.deleteRequestedAt ?? claimTime,
          })
          .where(
            and(
              eq(schema.uploadedFiles.id, row.id),
              eq(schema.uploadedFiles.organizationId, row.organizationId),
              eq(schema.uploadedFiles.status, 'DELETE_PENDING'),
              orgScopeCondition
            )
          )
          .returning();
        if (updatedRow) {
          claimed.push({ file: updatedRow, claimToken });
        }
      }
      return claimed;
    });

    if (claimedBatch.length === 0) {
      break;
    }

    for (const item of claimedBatch) {
      const finishTime = nowFn();
      const result = await executeClaimedStorageDeletion({
        file: item.file,
        claimToken: item.claimToken,
        finishTime,
        database,
        resolveStorage,
        resolveStorageByProvider: resolveByProvider,
      });

      if (result.outcome === 'deleted' && !result.finalizeDbFailed) {
        cleanedCount += 1;
      } else if (result.outcome === 'retry') {
        logServerWarn('files.cleanup_delete_pending_retry', {
          organizationId: item.file.organizationId,
          context: {
            fileId: item.file.id,
            storageKey: item.file.storageKey,
            reason: result.reason,
            isStuck: Boolean(result.isStuck),
            nextAttemptAt: result.nextAttemptAt?.toISOString() ?? null,
          },
        });
      }
    }

    if (claimedBatch.length < CLEANUP_BATCH_SIZE) {
      break;
    }
  }

  const remainingDeletePending = await database
    .select({
      deleteAttempts: schema.uploadedFiles.deleteAttempts,
      lastDeleteError: schema.uploadedFiles.lastDeleteError,
    })
    .from(schema.uploadedFiles)
    .where(and(eq(schema.uploadedFiles.status, 'DELETE_PENDING'), orgScopeCondition));

  let pendingRetryCount = 0;
  let stuckCount = 0;
  let unknownLocationCount = 0;
  let locationMismatchCount = 0;
  let providerUnavailableCount = 0;

  for (const row of remainingDeletePending) {
    pendingRetryCount += 1;
    if ((row.deleteAttempts ?? 0) > FILE_DELETE_FAST_ATTEMPTS) {
      stuckCount += 1;
    }
    const err = row.lastDeleteError || '';
    if (err.startsWith('UNKNOWN_STORAGE_LOCATION:')) {
      unknownLocationCount += 1;
    } else if (err.startsWith('STORAGE_LOCATION_MISMATCH:')) {
      locationMismatchCount += 1;
    } else if (err.startsWith('PROVIDER_UNAVAILABLE:')) {
      providerUnavailableCount += 1;
    }
  }

  if (stuckCount > 0 || unknownLocationCount > 0 || locationMismatchCount > 0) {
    logServerWarn('files.cleanup_delete_pending_backlog', {
      context: {
        pendingRetryCount,
        stuckCount,
        unknownLocationCount,
        locationMismatchCount,
        providerUnavailableCount,
      },
    });
  }

  return {
    cleanedCount,
    pendingRetryCount,
    stuckCount,
    unknownLocationCount,
    locationMismatchCount,
    providerUnavailableCount,
  };
}

function formatFileSummary(file: UploadedFileRecord) {
  return {
    id: file.id,
    url: `/api/files/${file.id}`,
    fileName: file.fileName,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    provider: file.provider,
    status: file.status,
    category: file.category,
  };
}

async function checkStorageQuotaInTx(
  tx: Pick<typeof db, 'select'>,
  params: {
    organizationId: number;
    bytesToAdd: number;
    role: string;
  }
): Promise<{ allowed: boolean; status?: 402 | 403; code?: string; message?: string }> {
  if (!isSubscriptionsEnabled() || params.role === 'ADMIN') {
    return { allowed: true };
  }
  const [org] = await tx
    .select()
    .from(schema.organizations)
    .where(eq(schema.organizations.id, params.organizationId))
    .for('update')
    .limit(1);

  const [usageRow] = await tx
    .select({
      totalBytes: sql<string>`coalesce(sum(${schema.uploadedFiles.sizeBytes}), 0)::text`,
    })
    .from(schema.uploadedFiles)
    .where(
      and(
        eq(schema.uploadedFiles.organizationId, params.organizationId),
        inArray(schema.uploadedFiles.status, ['PENDING_UPLOAD', 'READY'])
      )
    );

  const featureCheck = checkPlanFeatureAccess({
    feature: 'file_uploads',
    planTier: org?.planTier,
    subscription: org ?? null,
  });
  if (!featureCheck.allowed) {
    return {
      allowed: false,
      status: featureCheck.subscriptionBlocked ? 402 : 403,
      code: featureCheck.subscriptionBlocked ? 'SUBSCRIPTION_REQUIRED' : 'FEATURE_NOT_ENTITLED',
      message: featureCheck.message,
    };
  }
  const storageCheck = checkPlanStorageLimit({
    planTier: org?.planTier,
    currentStorageBytes: Number(usageRow?.totalBytes ?? 0),
    bytesToAdd: params.bytesToAdd,
    subscription: org ?? null,
  });
  if (!storageCheck.allowed) {
    return {
      allowed: false,
      status: storageCheck.subscriptionBlocked ? 402 : 403,
      code: storageCheck.subscriptionBlocked ? 'SUBSCRIPTION_REQUIRED' : 'PLAN_LIMIT_EXCEEDED',
      message: storageCheck.message,
    };
  }
  return { allowed: true };
}

async function defaultCheckStorageQuota(params: {
  organizationId: number;
  bytesToAdd: number;
  role: string;
}): Promise<{ allowed: boolean; status?: 402 | 403; code?: string; message?: string }> {
  if (!isSubscriptionsEnabled() || params.role === 'ADMIN') {
    return { allowed: true };
  }
  return db.transaction((tx) => checkStorageQuotaInTx(tx, params));
}

export function createFilesRouter(deps: FilesRouterDeps = {}): Router {
  const router = Router();
  const database = deps.database ?? db;
  const hasCustomPersistence = Boolean(
    deps.findUploadedFileById || deps.updateUploadedFile || deps.insertUploadedFile
  );
  const auth = deps.authMiddleware ?? requireAuth;
  const subscriptionGuard = deps.subscriptionMiddleware ?? requireOwnerManagerSubscription;
  const storageDep = deps.storage;
  const resolveStorage: () => StorageProvider =
    typeof storageDep === 'function' ? storageDep : () => storageDep ?? storageService;
  const now = deps.now ?? (() => new Date());
  const checkUploadRateLimit =
    deps.checkUploadRateLimit ??
    ((userId: number) => checkRateLimit(`file-upload:${userId}`, 30, 15 * 60 * 1000));
  const insertUploadedFile =
    deps.insertUploadedFile ?? ((values) => defaultInsertUploadedFile(values, database));
  const findUploadedFileById =
    deps.findUploadedFileById ?? ((params) => defaultFindUploadedFileById(params, database));
  const updateUploadedFile =
    deps.updateUploadedFile ?? ((params) => defaultUpdateUploadedFile(params, database));
  const findLinkedAccessRecords =
    deps.findLinkedAccessRecords ?? ((params) => defaultFindLinkedAccessRecords(params, database));
  const checkActiveFileReferences =
    deps.hasActiveFileReferences ??
    (hasCustomPersistence && !deps.database
      ? async () => false
      : (params: { fileId: number; organizationId: number }) =>
          hasActiveFileReferences(params, database));
  const resolveStorageByProvider =
    deps.resolveStorageByProvider ?? ((provider: StorageProviderKind) => resolveStorageProvider(provider));
  const auditTxWriter =
    deps.recordAuditTx ??
    (deps.recordAudit
      ? async (
          _tx: Parameters<typeof recordAuditTx>[0],
          params: Parameters<typeof recordAuditTx>[1]
        ) => {
          await deps.recordAudit!({
            user: {
              id: params.actorUserId ?? 0,
              organizationId: params.organizationId,
              name: params.actorName,
              email: '',
              phone: null,
              role: params.actorRole as AuthRequest['user'] extends infer U
                ? U extends { role: infer R }
                  ? R
                  : never
                : never,
              assignedPropertyIds: [],
            },
            action: params.action,
            entityType: params.entityType,
            entityId: params.entityId,
            metadata: params.metadata,
          });
        }
      : recordAuditTx);
  const recordAudit = deps.recordAudit ?? logAudit;
  const loadKeyring = deps.loadKeyring ?? (() => loadEncryptionKeyring());
  const keyStore = deps.keyStore ?? organizationKeyStore;
  const checkStorageQuota = deps.checkStorageQuota ?? defaultCheckStorageQuota;
  const useCustomPersistence = Boolean(hasCustomPersistence && !deps.database);
  const customOrgQuotaQueue = new Map<number, Promise<void>>();

  const withCustomOrgQuotaLock = async <T>(organizationId: number, fn: () => Promise<T>): Promise<T> => {
    const prev = customOrgQuotaQueue.get(organizationId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => gate);
    customOrgQuotaQueue.set(organizationId, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (customOrgQuotaQueue.get(organizationId) === tail) {
        customOrgQuotaQueue.delete(organizationId);
      }
    }
  };

  const abandonPendingUploadAndDeleteStorage = async (
    file: Pick<UploadedFileRecord, 'id' | 'organizationId' | 'provider' | 'storageLocation' | 'storageKey' | 'deleteAttempts'>
  ): Promise<void> => {
    const claimTime = now();
    const claimToken = crypto.randomUUID();
    const leaseUntil = new Date(claimTime.getTime() + FILE_DELETE_LEASE_MS);
    const pendingPatch: Partial<UploadedFileInsert> = {
      status: 'DELETE_PENDING',
      deleteRequestedAt: claimTime,
      nextDeleteAttemptAt: leaseUntil,
      deleteClaimToken: claimToken,
      lastDeleteError: null,
    };

    let claimed: UploadedFileRecord | null = null;
    try {
      if (useCustomPersistence) {
        claimed = await updateUploadedFile({
          id: file.id,
          organizationId: file.organizationId,
          expectedStatus: 'PENDING_UPLOAD',
          set: pendingPatch,
        });
      } else {
        const [row] = await database
          .update(schema.uploadedFiles)
          .set(pendingPatch)
          .where(
            and(
              eq(schema.uploadedFiles.id, file.id),
              eq(schema.uploadedFiles.organizationId, file.organizationId),
              eq(schema.uploadedFiles.status, 'PENDING_UPLOAD')
            )
          )
          .returning();
        claimed = row ?? null;
      }
    } catch {
      return;
    }

    if (!claimed) {
      return;
    }

    await executeClaimedStorageDeletion({
      file: claimed,
      claimToken,
      finishTime: now(),
      database,
      resolveStorage,
      resolveStorageByProvider,
      updateUploadedFile,
      useCustomPersistence,
    });
  };

  router.post('/upload', auth, subscriptionGuard, async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      if (!(await checkUploadRateLimit(user.id))) {
        return res.status(429).json({ error: 'Too many file uploads. Please try again later.' });
      }

      const fileName = String(req.body?.fileName || 'document.jpg');
      const mimeType = String(req.body?.mimeType || '');
      const base64Data = String(req.body?.base64Data || '');
      const rawFolder = req.body?.folder ? String(req.body.folder) : '';
      const normalizedFolder = rawFolder.trim().toLowerCase();
      const rawCategory = req.body?.category ? String(req.body.category).trim() : '';

      if (!base64Data) {
        return res.status(400).json({ error: 'File content is required' });
      }

      let category: FileCategory;
      if (rawCategory) {
        if (!VALID_FILE_CATEGORIES.has(rawCategory as FileCategory)) {
          return res.status(400).json({ error: 'Invalid file category.' });
        }
        category = rawCategory as FileCategory;
      } else if (rawFolder) {
        category = folderToCategory(rawFolder);
      } else {
        category = 'KYC_DOCUMENT';
      }

      const cleanedBase64 = base64Data.includes(',') ? base64Data.split(',')[1] || '' : base64Data;
      const buffer = Buffer.from(cleanedBase64, 'base64');

      const meta = validateFileMetadata({
        fileName,
        mimeType,
        sizeBytes: buffer.length,
        category,
      });
      if (!meta.valid) {
        return res.status(400).json({ error: meta.error });
      }

      if (!validateBufferMagicBytes(buffer, meta.mimeType)) {
        return res.status(400).json({ error: 'File content does not match declared file type.' });
      }

      const isPrivate =
        isPrivateCategory(meta.category) ||
        normalizedFolder === 'id-docs' ||
        normalizedFolder === 'receipts';

      let orgKey: Awaited<ReturnType<OrganizationKeyStore['getOrCreateActiveKey']>> | null = null;
      if (isPrivate) {
        try {
          const keyring = loadEncryptionKeyringSafely(loadKeyring);
          orgKey = await keyStore.getOrCreateActiveKey(user.organizationId, keyring);
        } catch (encErr) {
          logServerError('files.upload_encryption_unavailable', encErr, {
            req,
            res,
            actorId: user.id,
            organizationId: user.organizationId,
          });
          return res.status(503).json({
            error: 'Private document encryption service is unavailable.',
          });
        }
      }

      const storage = resolveStorage();
      const providerInfo = storage.getProviderInfo();
      const storageLocation = getProviderStorageLocation(storage);
      if (!storageLocation) {
        return res.status(503).json({
          error: 'File storage destination is unavailable or unconfigured.',
        });
      }

      const storageKey = buildStorageKey(user.organizationId, meta.category, meta.safeFileName);
      const contentSha256 = crypto.createHash('sha256').update(buffer).digest('hex');
      const reserveExpiresAt = new Date(now().getTime() + 15 * 60 * 1000);
      const pendingInsert: UploadedFileInsert = {
        organizationId: user.organizationId,
        ownerUserId: user.id,
        tenantId: null,
        fileName: meta.safeFileName,
        mimeType: meta.mimeType,
        sizeBytes: buffer.length,
        storageKey,
        provider: providerInfo.provider,
        storageLocation,
        externalUrl: null,
        contentBase64: null,
        contentSha256,
        isPrivate,
        status: 'PENDING_UPLOAD',
        category: meta.category,
        encryptionVersion: orgKey ? 1 : 0,
        encryptionKeyVersion: orgKey ? orgKey.keyVersion : null,
        expiresAt: reserveExpiresAt,
      };

      type ReservationResult =
        | { kind: 'quota_exceeded'; quotaCheck: { status?: 402 | 403; code?: string; message?: string } }
        | { kind: 'reserved'; record: UploadedFileRecord };

      if (!deps.database && deps.checkStorageQuota && !useCustomPersistence) {
        const preQuotaCheck = await deps.checkStorageQuota({
          organizationId: user.organizationId,
          bytesToAdd: buffer.length,
          role: user.role,
        });
        if (!preQuotaCheck.allowed) {
          return res.status(preQuotaCheck.status ?? 403).json({
            error: preQuotaCheck.message || 'Storage quota exceeded.',
            ...(preQuotaCheck.code ? { code: preQuotaCheck.code } : {}),
          });
        }
      }

      const reservation: ReservationResult = useCustomPersistence
        ? await withCustomOrgQuotaLock(user.organizationId, async () => {
            const quotaCheck = await checkStorageQuota({
              organizationId: user.organizationId,
              bytesToAdd: buffer.length,
              role: user.role,
            });
            if (!quotaCheck.allowed) {
              return { kind: 'quota_exceeded' as const, quotaCheck };
            }
            const record = await insertUploadedFile(pendingInsert);
            return { kind: 'reserved' as const, record };
          })
        : await database.transaction(async (tx) => {
            const quotaCheck = deps.checkStorageQuota
              ? await deps.checkStorageQuota({
                  organizationId: user.organizationId,
                  bytesToAdd: buffer.length,
                  role: user.role,
                })
              : await checkStorageQuotaInTx(tx, {
                  organizationId: user.organizationId,
                  bytesToAdd: buffer.length,
                  role: user.role,
                });
            if (!quotaCheck.allowed) {
              return { kind: 'quota_exceeded' as const, quotaCheck };
            }
            const [record] = await tx.insert(schema.uploadedFiles).values(pendingInsert).returning();
            return { kind: 'reserved' as const, record };
          });

      if (reservation.kind === 'quota_exceeded') {
        return res.status(reservation.quotaCheck.status ?? 403).json({
          error: reservation.quotaCheck.message || 'Storage quota exceeded.',
          ...(reservation.quotaCheck.code ? { code: reservation.quotaCheck.code } : {}),
        });
      }

      const reservedRecord = reservation.record;
      let saved: Awaited<ReturnType<StorageProvider['uploadObject']>>;
      try {
        saved = await storage.uploadObject({
          key: storageKey,
          buffer,
          mimeType: meta.mimeType,
          fileName: meta.safeFileName,
          organizationId: user.organizationId,
          category: meta.category,
          ...(orgKey
            ? {
                transformBuffer: ({ buffer: plaintext, storageKey: resolvedKey, category: resolvedCategory }) => ({
                  buffer: encryptBinaryEnvelope(plaintext, orgKey.dataKey, {
                    organizationId: user.organizationId,
                    storageKey: resolvedKey,
                    category: resolvedCategory,
                    keyVersion: orgKey.keyVersion,
                  }),
                  contentType: 'application/octet-stream',
                }),
              }
            : {
                base64Data: cleanedBase64,
              }),
        });
      } catch (uploadErr) {
        await abandonPendingUploadAndDeleteStorage(reservedRecord);
        throw uploadErr;
      }

      const readySet: Partial<UploadedFileInsert> = {
        status: 'READY',
        expiresAt: null,
        sizeBytes: saved.sizeBytes,
        externalUrl: saved.externalUrl || null,
        contentBase64: saved.contentBase64 || null,
      };

      let record: UploadedFileRecord | null = null;
      try {
        if (useCustomPersistence) {
          record = await updateUploadedFile({
            id: reservedRecord.id,
            organizationId: user.organizationId,
            expectedStatus: 'PENDING_UPLOAD',
            set: readySet,
          });
        } else {
          const [updated] = await database
            .update(schema.uploadedFiles)
            .set(readySet)
            .where(
              and(
                eq(schema.uploadedFiles.id, reservedRecord.id),
                eq(schema.uploadedFiles.organizationId, user.organizationId),
                eq(schema.uploadedFiles.status, 'PENDING_UPLOAD')
              )
            )
            .returning();
          record = updated ?? null;
        }
      } catch (dbErr) {
        await abandonPendingUploadAndDeleteStorage(reservedRecord);
        throw dbErr;
      }

      if (!record) {
        await abandonPendingUploadAndDeleteStorage(reservedRecord);
        return res.status(409).json({ error: 'Upload was cancelled or expired.' });
      }

      return res.status(201).json({
        file: formatFileSummary(record),
      });
    } catch (err: unknown) {
      if (err instanceof EncryptionServiceUnavailableError) {
        return res.status(503).json({
          error: 'Private document encryption service is unavailable.',
        });
      }
      logServerError('files.upload_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Upload failed' });
    }
  });

  router.post('/presign', auth, subscriptionGuard, async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      if (!(await checkUploadRateLimit(user.id))) {
        return res.status(429).json({ error: 'Too many file uploads. Please try again later.' });
      }

      const parsed = presignRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid presign request',
        });
      }

      const rawFolder = (parsed.data.folder || '').trim().toLowerCase();
      const category: FileCategory =
        parsed.data.category ??
        (parsed.data.folder ? folderToCategory(parsed.data.folder) : 'OTHER');

      const meta = validateFileMetadata({
        fileName: parsed.data.fileName,
        mimeType: parsed.data.mimeType,
        sizeBytes: parsed.data.sizeBytes,
        category,
      });
      if (!meta.valid) {
        return res.status(400).json({ error: meta.error });
      }

      const isPrivate =
        isPrivateCategory(meta.category) || rawFolder === 'id-docs' || rawFolder === 'receipts';
      if (isPrivate) {
        return res.status(501).json({
          fallback: true,
          code: 'PRIVATE_FILE_SERVER_UPLOAD_REQUIRED',
          error: 'Private documents must be uploaded through the application server.',
        });
      }

      const storage = resolveStorage();
      const providerInfo = storage.getProviderInfo();
      if (!providerInfo.presignSupported) {
        return res.status(501).json({
          fallback: true,
          code: 'PRESIGN_UNSUPPORTED',
          error: 'Presigned uploads require R2 or S3 storage provider.',
        });
      }

      const storageLocation = getProviderStorageLocation(storage);
      if (!storageLocation) {
        return res.status(503).json({
          error: 'File storage destination is unavailable or unconfigured.',
        });
      }

      const storageKey = buildStorageKey(user.organizationId, meta.category, meta.safeFileName);
      const expiresAt = new Date(now().getTime() + 15 * 60 * 1000);
      const pendingInsert: UploadedFileInsert = {
        organizationId: user.organizationId,
        ownerUserId: user.id,
        tenantId: null,
        fileName: meta.safeFileName,
        mimeType: meta.mimeType,
        sizeBytes: parsed.data.sizeBytes,
        storageKey,
        provider: providerInfo.provider,
        storageLocation,
        externalUrl: providerInfo.bucket ? `${providerInfo.provider}://${providerInfo.bucket}/${storageKey}` : null,
        contentBase64: null,
        isPrivate: false,
        status: 'PENDING_UPLOAD',
        category: meta.category,
        encryptionVersion: 0,
        encryptionKeyVersion: null,
        expiresAt,
      };

      type PresignReservation =
        | { kind: 'quota_exceeded'; quotaCheck: { status?: 402 | 403; code?: string; message?: string } }
        | { kind: 'reserved'; record: UploadedFileRecord };

      if (!deps.database && deps.checkStorageQuota && !useCustomPersistence) {
        const preQuotaCheck = await deps.checkStorageQuota({
          organizationId: user.organizationId,
          bytesToAdd: parsed.data.sizeBytes,
          role: user.role,
        });
        if (!preQuotaCheck.allowed) {
          return res.status(preQuotaCheck.status ?? 403).json({
            error: preQuotaCheck.message || 'Storage quota exceeded.',
            ...(preQuotaCheck.code ? { code: preQuotaCheck.code } : {}),
          });
        }
      }

      const reservation: PresignReservation = useCustomPersistence
        ? await withCustomOrgQuotaLock(user.organizationId, async () => {
            const quotaCheck = await checkStorageQuota({
              organizationId: user.organizationId,
              bytesToAdd: parsed.data.sizeBytes,
              role: user.role,
            });
            if (!quotaCheck.allowed) {
              return { kind: 'quota_exceeded' as const, quotaCheck };
            }
            const record = await insertUploadedFile(pendingInsert);
            return { kind: 'reserved' as const, record };
          })
        : await database.transaction(async (tx) => {
            const quotaCheck = deps.checkStorageQuota
              ? await deps.checkStorageQuota({
                  organizationId: user.organizationId,
                  bytesToAdd: parsed.data.sizeBytes,
                  role: user.role,
                })
              : await checkStorageQuotaInTx(tx, {
                  organizationId: user.organizationId,
                  bytesToAdd: parsed.data.sizeBytes,
                  role: user.role,
                });
            if (!quotaCheck.allowed) {
              return { kind: 'quota_exceeded' as const, quotaCheck };
            }
            const [record] = await tx.insert(schema.uploadedFiles).values(pendingInsert).returning();
            return { kind: 'reserved' as const, record };
          });

      if (reservation.kind === 'quota_exceeded') {
        return res.status(reservation.quotaCheck.status ?? 403).json({
          error: reservation.quotaCheck.message || 'Storage quota exceeded.',
          ...(reservation.quotaCheck.code ? { code: reservation.quotaCheck.code } : {}),
        });
      }

      const record = reservation.record;
      let uploadUrl: string | null = null;
      try {
        uploadUrl = await storage.getPresignedUploadUrl({
          storageKey,
          mimeType: meta.mimeType,
          sizeBytes: parsed.data.sizeBytes,
          expiresSeconds: 300,
        });
      } catch (signErr) {
        await abandonPendingUploadAndDeleteStorage(record);
        throw signErr;
      }

      if (!uploadUrl) {
        await abandonPendingUploadAndDeleteStorage(record);
        return res.status(501).json({
          fallback: true,
          code: 'PRESIGN_UNSUPPORTED',
          error: 'Presigned upload URL unavailable for active storage provider.',
        });
      }

      return res.status(201).json({
        fileId: record.id,
        uploadUrl,
        method: 'PUT',
        headers: { 'Content-Type': meta.mimeType },
        key: storageKey,
        expiresAt: expiresAt.toISOString(),
      });
    } catch (err) {
      logServerError('files.presign_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to prepare file upload' });
    }
  });

  router.post('/confirm', auth, subscriptionGuard, async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const parsed = confirmRequestSchema.safeParse(req.body);
      if (!parsed.success || !Number.isSafeInteger(parsed.data.fileId)) {
        return res.status(400).json({ error: 'Valid fileId is required' });
      }

      const file = await findUploadedFileById({
        id: parsed.data.fileId,
        organizationId: user.organizationId,
        includeDeleted: false,
      });
      if (!file) {
        return res.status(404).json({ error: 'File not found' });
      }

      if (file.ownerUserId !== user.id && user.role !== 'OWNER') {
        return res.status(403).json({ error: 'Access denied to confirm this file' });
      }

      if (file.isPrivate || isPrivateCategory(file.category as FileCategory)) {
        return res.status(403).json({
          error: 'Private documents cannot be confirmed via direct presigned uploads.',
        });
      }

      if (file.status === 'READY') {
        return res.status(200).json({ file: formatFileSummary(file) });
      }

      const storage = resolveStorage();
      const currentTime = now();
      if (file.expiresAt && file.expiresAt.getTime() < currentTime.getTime()) {
        await abandonPendingUploadAndDeleteStorage(file);
        return res.status(410).json({ error: 'Upload window expired. Please upload again.' });
      }

      const head = await storage.objectExists(file.storageKey);
      if (!head.exists) {
        return res.status(400).json({ error: 'Uploaded object not found in storage.' });
      }

      const maxAllowedBytes =
        FILE_CATEGORY_POLICIES[file.category as FileCategory]?.maxBytes ?? MAX_FILE_BYTES;
      if (head.sizeBytes === undefined || head.sizeBytes <= 0 || head.sizeBytes > maxAllowedBytes) {
        const maxMb = Math.round(maxAllowedBytes / (1024 * 1024));
        await abandonPendingUploadAndDeleteStorage(file);
        return res.status(400).json({ error: `Uploaded file size is invalid or exceeds ${maxMb} MB limit.` });
      }
      const actualSizeBytes = head.sizeBytes;

      if (head.contentType !== undefined) {
        const normalizedHeadType = head.contentType.split(';')[0].trim().toLowerCase();
        if (normalizedHeadType !== file.mimeType.toLowerCase()) {
          await abandonPendingUploadAndDeleteStorage(file);
          return res.status(400).json({ error: 'Uploaded file MIME type does not match presigned upload.' });
        }
      }

      const headerBytes = storage.readObjectHeader
        ? await storage.readObjectHeader(file.storageKey, 16)
        : (await storage.downloadObject(file.storageKey, file.contentBase64))?.subarray(0, 16) ?? null;

      if (headerBytes === null) {
        const latest = await findUploadedFileById({
          id: file.id,
          organizationId: user.organizationId,
          includeDeleted: false,
        });
        if (!latest) {
          return res.status(409).json({ error: 'Upload was cancelled or expired.' });
        }
        if (latest.status === 'READY') {
          return res.status(200).json({ file: formatFileSummary(latest) });
        }
        return res.status(400).json({ error: 'Uploaded object not found in storage.' });
      }

      if (!validateBufferMagicBytes(headerBytes, file.mimeType)) {
        await abandonPendingUploadAndDeleteStorage(file);
        return res.status(400).json({ error: 'File content does not match declared file type.' });
      }

      if (useCustomPersistence) {
        if (actualSizeBytes > file.sizeBytes) {
          const deltaOutcome = await withCustomOrgQuotaLock(user.organizationId, async () => {
            const quotaCheck = await checkStorageQuota({
              organizationId: user.organizationId,
              bytesToAdd: actualSizeBytes - file.sizeBytes,
              role: user.role,
            });
            if (!quotaCheck.allowed) {
              return { allowed: false as const, quotaCheck };
            }
            const promoted = await updateUploadedFile({
              id: file.id,
              organizationId: user.organizationId,
              expectedStatus: 'PENDING_UPLOAD',
              set: {
                status: 'READY',
                expiresAt: null,
                sizeBytes: actualSizeBytes,
              },
            });
            return { allowed: true as const, promoted };
          });
          if (!deltaOutcome.allowed) {
            await abandonPendingUploadAndDeleteStorage(file);
            return res.status(deltaOutcome.quotaCheck.status ?? 403).json({
              error: deltaOutcome.quotaCheck.message || 'Storage quota exceeded.',
              ...(deltaOutcome.quotaCheck.code ? { code: deltaOutcome.quotaCheck.code } : {}),
            });
          }
          if (!deltaOutcome.promoted) {
            const latest = await findUploadedFileById({
              id: file.id,
              organizationId: user.organizationId,
              includeDeleted: false,
            });
            if (latest?.status === 'READY') {
              return res.status(200).json({ file: formatFileSummary(latest) });
            }
            return res.status(409).json({ error: 'Upload was cancelled or expired.' });
          }
          return res.status(200).json({ file: formatFileSummary(deltaOutcome.promoted) });
        }

        const updated = await updateUploadedFile({
          id: file.id,
          organizationId: user.organizationId,
          expectedStatus: 'PENDING_UPLOAD',
          set: {
            status: 'READY',
            expiresAt: null,
            sizeBytes: actualSizeBytes,
          },
        });
        if (!updated) {
          const latest = await findUploadedFileById({
            id: file.id,
            organizationId: user.organizationId,
            includeDeleted: false,
          });
          if (latest?.status === 'READY') {
            return res.status(200).json({ file: formatFileSummary(latest) });
          }
          return res.status(409).json({ error: 'Upload was cancelled or expired.' });
        }
        return res.status(200).json({ file: formatFileSummary(updated) });
      }

      const confirmClaimTime = now();
      const confirmClaimToken = crypto.randomUUID();
      const confirmLeaseUntil = new Date(confirmClaimTime.getTime() + FILE_DELETE_LEASE_MS);

      const txOutcome = await database.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.uploadedFiles)
          .where(
            and(
              eq(schema.uploadedFiles.id, file.id),
              eq(schema.uploadedFiles.organizationId, user.organizationId)
            )
          )
          .for('update')
          .limit(1);

        if (!locked) {
          return { kind: 'cancelled' as const };
        }
        if (locked.status === 'READY') {
          return { kind: 'already_ready' as const, file: locked };
        }
        if (locked.status !== 'PENDING_UPLOAD') {
          return { kind: 'cancelled' as const };
        }

        if (actualSizeBytes > locked.sizeBytes) {
          const quotaCheck = deps.checkStorageQuota
            ? await deps.checkStorageQuota({
                organizationId: user.organizationId,
                bytesToAdd: actualSizeBytes - locked.sizeBytes,
                role: user.role,
              })
            : await checkStorageQuotaInTx(tx, {
                organizationId: user.organizationId,
                bytesToAdd: actualSizeBytes - locked.sizeBytes,
                role: user.role,
              });

          if (!quotaCheck.allowed) {
            const [claimed] = await tx
              .update(schema.uploadedFiles)
              .set({
                status: 'DELETE_PENDING',
                deleteRequestedAt: confirmClaimTime,
                nextDeleteAttemptAt: confirmLeaseUntil,
                deleteClaimToken: confirmClaimToken,
                lastDeleteError: null,
              })
              .where(
                and(
                  eq(schema.uploadedFiles.id, locked.id),
                  eq(schema.uploadedFiles.status, 'PENDING_UPLOAD')
                )
              )
              .returning();
            return {
              kind: 'quota_exceeded' as const,
              quotaCheck,
              claimedFile: claimed ?? null,
            };
          }
        }

        const [confirmed] = await tx
          .update(schema.uploadedFiles)
          .set({
            status: 'READY',
            expiresAt: null,
            sizeBytes: actualSizeBytes,
          })
          .where(
            and(
              eq(schema.uploadedFiles.id, locked.id),
              eq(schema.uploadedFiles.organizationId, user.organizationId),
              eq(schema.uploadedFiles.status, 'PENDING_UPLOAD')
            )
          )
          .returning();

        return confirmed
          ? { kind: 'confirmed' as const, file: confirmed }
          : { kind: 'cancelled' as const };
      });

      if (txOutcome.kind === 'already_ready' || txOutcome.kind === 'confirmed') {
        return res.status(200).json({ file: formatFileSummary(txOutcome.file) });
      }

      if (txOutcome.kind === 'quota_exceeded') {
        if (txOutcome.claimedFile) {
          await executeClaimedStorageDeletion({
            file: txOutcome.claimedFile,
            claimToken: confirmClaimToken,
            finishTime: now(),
            database,
            resolveStorage,
            resolveStorageByProvider,
          });
        }
        return res.status(txOutcome.quotaCheck.status ?? 403).json({
          error: txOutcome.quotaCheck.message || 'Storage quota exceeded.',
          ...(txOutcome.quotaCheck.code ? { code: txOutcome.quotaCheck.code } : {}),
        });
      }

      return res.status(409).json({ error: 'Upload was cancelled or expired.' });
    } catch (err) {
      logServerError('files.confirm_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to confirm uploaded file' });
    }
  });

  router.get('/:id', auth, async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const fileId = parseUploadedFileId(`/api/files/${req.params.id}`);
      if (fileId === null) {
        return res.status(400).json({ error: 'Invalid file ID' });
      }

      const file = await findUploadedFileById({
        id: fileId,
        organizationId: user.organizationId,
        includeDeleted: false,
      });
      if (!file || file.status !== 'READY') {
        return res.status(404).json({ error: 'File not found' });
      }

      const includeNonPrivateLinks = !file.isPrivate && user.role !== 'OWNER';
      const linkedRecords = await findLinkedAccessRecords({
        file,
        organizationId: user.organizationId,
        includeNonPrivateLinks,
      });

      if (!canAccessUploadedFile(user, file, linkedRecords)) {
        return res.status(403).json({ error: 'Access denied to file' });
      }

      const storage = resolveStorage();
      const isRemoteProvider = ['r2', 's3', 'gcs'].includes(file.provider);
      const mustStreamServerSide = file.isPrivate || file.encryptionVersion >= 1;
      const wantsJson = req.query.format === 'json';
      const wantsStream =
        req.query.mode === 'stream' || req.query.stream === '1' || req.query.stream === 'true';

      if (wantsJson) {
        if (!mustStreamServerSide && !wantsStream && isRemoteProvider && storage.getPresignedDownloadUrl) {
          const signedUrl = await storage.getPresignedDownloadUrl(file.storageKey, 600);
          if (signedUrl) {
            return res.status(200).json({
              mode: 'redirect',
              url: signedUrl,
              fileName: file.fileName,
              mimeType: file.mimeType,
            });
          }
        }
        return res.status(200).json({
          mode: 'stream',
          url: null,
          fileName: file.fileName,
          mimeType: file.mimeType,
        });
      }

      if (!mustStreamServerSide && !wantsStream && isRemoteProvider && storage.getPresignedDownloadUrl) {
        const signedUrl = await storage.getPresignedDownloadUrl(file.storageKey, 600);
        if (signedUrl) {
          return res.redirect(302, signedUrl);
        }
      }

      const rawBuffer = await storage.downloadObject(file.storageKey, file.contentBase64);
      if (!rawBuffer) {
        return res.status(404).json({ error: 'File content unavailable' });
      }

      let payload: Buffer;
      if (file.encryptionVersion >= 1) {
        if (file.encryptionKeyVersion === null || file.encryptionKeyVersion < 1) {
          return res.status(500).json({ error: 'Encrypted file metadata is invalid.' });
        }
        let keyring: EncryptionKeyring;
        try {
          keyring = loadEncryptionKeyringSafely(loadKeyring);
        } catch {
          return res.status(503).json({
            error: 'Private document decryption service is unavailable.',
          });
        }
        try {
          const orgKey = await keyStore.getDataKeyByVersion(
            file.organizationId,
            file.encryptionKeyVersion,
            keyring
          );
          if (!orgKey) {
            return res.status(500).json({
              error: 'Private document decryption key is unavailable.',
            });
          }
          payload = decryptBinaryEnvelope(rawBuffer, orgKey.dataKey, {
            organizationId: file.organizationId,
            storageKey: file.storageKey,
            category: file.category,
            expectedKeyVersion: file.encryptionKeyVersion,
          });
        } catch (decErr) {
          if (decErr instanceof EncryptionServiceUnavailableError) {
            return res.status(503).json({
              error: 'Private document decryption service is unavailable.',
            });
          }
          logServerError('files.download_decryption_failed', decErr, {
            req,
            res,
            actorId: user.id,
            organizationId: file.organizationId,
            context: { fileId: file.id },
          });
          return res.status(500).json({ error: 'Failed to decrypt file.' });
        }
      } else {
        if (isEncryptedEnvelopeBuffer(rawBuffer)) {
          logServerError('files.download_unencrypted_metadata_mismatch', undefined, {
            req,
            res,
            actorId: user.id,
            organizationId: file.organizationId,
            context: { fileId: file.id },
          });
          return res.status(500).json({ error: 'File encryption metadata mismatch.' });
        }
        payload = rawBuffer;
      }

      const safeHeaderFileName = sanitizeUploadFilename(file.fileName).replace(/"/g, '');
      res.setHeader('Content-Type', file.mimeType);
      res.setHeader('Content-Disposition', `inline; filename="${safeHeaderFileName}"`);
      res.setHeader(
        'Cache-Control',
        mustStreamServerSide ? 'private, no-store' : 'private, max-age=300'
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.send(payload);
    } catch (err) {
      logServerError('files.download_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to retrieve file' });
    }
  });

  router.delete('/:id', auth, subscriptionGuard, async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const fileId = parseUploadedFileId(`/api/files/${req.params.id}`);
      if (fileId === null) {
        return res.status(400).json({ error: 'Invalid file ID' });
      }

      const file = await findUploadedFileById({
        id: fileId,
        organizationId: user.organizationId,
        includeDeleted: false,
      });
      if (!file) {
        return res.status(404).json({ error: 'File not found' });
      }

      if (file.ownerUserId !== user.id && user.role !== 'OWNER') {
        return res.status(403).json({ error: 'Access denied to delete file' });
      }

      if (user.role === 'TENANT' && file.tenantId !== null && file.status === 'READY') {
        return res.status(403).json({
          error: 'Attached resident documents cannot be deleted directly.',
        });
      }

      if (await checkActiveFileReferences({ fileId: file.id, organizationId: user.organizationId })) {
        return res.status(409).json({
          error: 'This file is referenced by an active record and cannot be deleted.',
        });
      }

      const currentTime = now();
      const claimToken = crypto.randomUUID();
      const leaseUntil = new Date(currentTime.getTime() + FILE_DELETE_LEASE_MS);
      let targetForDeletion: UploadedFileRecord;

      if (hasCustomPersistence && !deps.database) {
        const claimed = await updateUploadedFile({
          id: file.id,
          organizationId: user.organizationId,
          expectedStatus: file.status as UploadedFileStatus,
          ...(user.role === 'TENANT' ? { requireDeletableForTenant: true } : {}),
          set: {
            status: 'DELETE_PENDING',
            deleteRequestedAt: currentTime,
            deleteAttempts: 0,
            nextDeleteAttemptAt: leaseUntil,
            deleteClaimToken: claimToken,
            lastDeleteError: null,
          },
        });
        if (!claimed) {
          if (user.role === 'TENANT') {
            return res.status(403).json({
              error: 'Attached resident documents cannot be deleted directly.',
            });
          }
          return res.status(404).json({ error: 'File not found' });
        }

        try {
          await recordAudit({
            user,
            action: 'FILE_DELETED',
            entityType: 'UPLOADED_FILE',
            entityId: claimed.id,
            metadata: {
              category: claimed.category,
              isPrivate: claimed.isPrivate,
            },
          });
        } catch (auditErr) {
          await updateUploadedFile({
            id: claimed.id,
            organizationId: user.organizationId,
            expectedStatus: 'DELETE_PENDING',
            expectedClaimToken: claimToken,
            set: {
              status: file.status,
              deleteRequestedAt: file.deleteRequestedAt ?? null,
              deleteAttempts: file.deleteAttempts ?? 0,
              nextDeleteAttemptAt: file.nextDeleteAttemptAt ?? null,
              deleteClaimToken: file.deleteClaimToken ?? null,
              lastDeleteError: file.lastDeleteError ?? null,
            },
          }).catch(() => {});
          throw auditErr;
        }
        targetForDeletion = claimed;
      } else {
        const outcome = await database.transaction(async (tx) => {
          const [locked] = await tx
            .select()
            .from(schema.uploadedFiles)
            .where(
              and(
                eq(schema.uploadedFiles.id, file.id),
                eq(schema.uploadedFiles.organizationId, user.organizationId),
                inArray(schema.uploadedFiles.status, ['PENDING_UPLOAD', 'READY'])
              )
            )
            .for('update')
            .limit(1);
          if (!locked) return { kind: 'not_found' as const };
          if (user.role === 'TENANT' && locked.tenantId !== null && locked.status === 'READY') {
            return { kind: 'forbidden_tenant_attached' as const };
          }
          const txReferenced = await findReferencedFileIds(user.organizationId, [locked.id], tx);
          if (txReferenced.has(locked.id)) {
            return { kind: 'referenced' as const };
          }

          const [claimed] = await tx
            .update(schema.uploadedFiles)
            .set({
              status: 'DELETE_PENDING',
              deleteRequestedAt: currentTime,
              deleteAttempts: 0,
              nextDeleteAttemptAt: leaseUntil,
              deleteClaimToken: claimToken,
              lastDeleteError: null,
            })
            .where(eq(schema.uploadedFiles.id, locked.id))
            .returning();

          await auditTxWriter(tx, {
            organizationId: user.organizationId,
            actorUserId: user.id,
            actorName: user.name,
            actorRole: user.role,
            action: 'FILE_DELETED',
            entityType: 'UPLOADED_FILE',
            entityId: locked.id,
            metadata: {
              category: locked.category,
              isPrivate: locked.isPrivate,
            },
          });

          return { kind: 'claimed' as const, file: claimed ?? { ...locked, status: 'DELETE_PENDING' as const } };
        });

        if (outcome.kind === 'not_found') {
          return res.status(404).json({ error: 'File not found' });
        }
        if (outcome.kind === 'forbidden_tenant_attached') {
          return res.status(403).json({
            error: 'Attached resident documents cannot be deleted directly.',
          });
        }
        if (outcome.kind === 'referenced') {
          return res.status(409).json({
            error: 'This file is referenced by an active record and cannot be deleted.',
          });
        }
        targetForDeletion = outcome.file;
      }

      // Phase 2: Post-commit physical deletion outside any DB transaction
      const finishTime = now();
      const deleteResult = await executeClaimedStorageDeletion({
        file: targetForDeletion,
        claimToken,
        finishTime,
        database,
        resolveStorage,
        resolveStorageByProvider,
        updateUploadedFile,
        useCustomPersistence,
      });

      if (deleteResult.outcome === 'deleted') {
        return res.status(200).json(
          deleteResult.finalizeDbFailed
            ? { ok: true, storageCleanupPending: true }
            : { ok: true }
        );
      }

      logServerWarn('files.delete_storage_deferred', {
        actorId: user.id,
        organizationId: user.organizationId,
        context: {
          fileId: targetForDeletion.id,
          reason:
            deleteResult.outcome === 'claim_lost'
              ? 'CLAIM_LOST'
              : (deleteResult.reason ?? 'TRANSIENT_FAILURE'),
          nextAttemptAt: deleteResult.nextAttemptAt?.toISOString() ?? null,
        },
      });
      return res.status(200).json({ ok: true, storageCleanupPending: true });
    } catch (err) {
      logServerError('files.delete_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to delete file' });
    }
  });

  return router;
}

export const filesRouter = createFilesRouter();
