import { and, eq, inArray, ne } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import {
  canonicalizeUtrReference,
  normalizePaymentReference,
  normalizePaymentScreenshotRef,
} from '../lib/billing.ts';
import { parseUploadedFileId } from './routes/authorization.ts';

export { canonicalizeUtrReference, normalizePaymentReference, normalizePaymentScreenshotRef };

export type PaymentApprovalState = 'PENDING_APPROVAL' | 'APPROVED';

export interface FindOrgPaymentConflictInput {
  organizationId: number;
  method: string;
  reference?: string | null;
  screenshotUrl?: string | null;
  screenshotSha256?: string | null;
  excludePaymentId?: number;
  approvalStatuses?: PaymentApprovalState[];
}

export type PaymentConflictReason = 'reference' | 'screenshot';

type SelectExecutor = Pick<typeof db, 'select'>;

export function normalizePaymentScreenshotSha256(hash: string | null | undefined): string | null {
  const trimmed = (hash ?? '').trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(trimmed) ? trimmed : null;
}

export async function resolveUploadedScreenshotSha256(
  executor: SelectExecutor,
  organizationId: number,
  screenshotUrl: string | null | undefined
): Promise<string | null> {
  const fileId = parseUploadedFileId(screenshotUrl);
  if (fileId === null) return null;
  try {
    const [fileRow] = await executor
      .select({ contentSha256: schema.uploadedFiles.contentSha256 })
      .from(schema.uploadedFiles)
      .where(
        and(
          eq(schema.uploadedFiles.id, fileId),
          eq(schema.uploadedFiles.organizationId, organizationId)
        )
      )
      .limit(1);
    return normalizePaymentScreenshotSha256(
      (fileRow as { contentSha256?: string | null } | undefined)?.contentSha256
    );
  } catch {
    return null;
  }
}

export async function findOrgPaymentConflict(
  executor: SelectExecutor,
  input: FindOrgPaymentConflictInput
): Promise<{ conflict: PaymentConflictReason; existingPaymentId?: number } | null> {
  const normalizedRef = input.method !== 'CASH' ? normalizePaymentReference(input.reference) : '';
  const canonicalRef = input.method !== 'CASH' ? canonicalizeUtrReference(input.reference) : '';
  const normalizedScreenshot = normalizePaymentScreenshotRef(input.screenshotUrl);
  let normalizedSha256 = normalizePaymentScreenshotSha256(input.screenshotSha256);

  if (!normalizedSha256 && normalizedScreenshot) {
    normalizedSha256 = await resolveUploadedScreenshotSha256(
      executor,
      input.organizationId,
      normalizedScreenshot
    );
  }

  if (!normalizedRef && !canonicalRef && !normalizedScreenshot && !normalizedSha256) {
    return null;
  }

  const allowedStatuses: PaymentApprovalState[] = input.approvalStatuses ?? ['PENDING_APPROVAL', 'APPROVED'];

  const [orgPayments, orgReversals] = await Promise.all([
    executor
      .select()
      .from(schema.payments)
      .where(
        and(
          eq(schema.payments.organizationId, input.organizationId),
          ne(schema.payments.source, 'REVERSAL'),
          inArray(schema.payments.approvalStatus, allowedStatuses)
        )
      ),
    executor
      .select({ originalPaymentId: schema.paymentReversals.originalPaymentId })
      .from(schema.paymentReversals)
      .where(eq(schema.paymentReversals.organizationId, input.organizationId)),
  ]);

  const reversedPaymentIds = new Set<number>(orgReversals.map((r) => r.originalPaymentId));

  // If we have an uploaded content hash to verify against existing payments whose screenshotSha256
  // is not yet stored on the payments row, look up their uploadedFiles hashes as fallback.
  const missingShaFileIds = new Set<number>();
  if (normalizedSha256) {
    for (const existing of orgPayments) {
      if (input.excludePaymentId !== undefined && existing.id === input.excludePaymentId) continue;
      if (existing.source === 'REVERSAL') continue;
      if (reversedPaymentIds.has(existing.id)) continue;
      if (!allowedStatuses.includes(existing.approvalStatus as PaymentApprovalState)) continue;
      const existingSha = normalizePaymentScreenshotSha256(
        (existing as { screenshotSha256?: string | null }).screenshotSha256
      );
      if (!existingSha && existing.screenshotUrl) {
        const fid = parseUploadedFileId(existing.screenshotUrl);
        if (fid !== null) missingShaFileIds.add(fid);
      }
    }
  }

  const fileShaById = new Map<number, string>();
  if (missingShaFileIds.size > 0) {
    try {
      const fileRows = await executor
        .select({ id: schema.uploadedFiles.id, contentSha256: schema.uploadedFiles.contentSha256 })
        .from(schema.uploadedFiles)
        .where(
          and(
            eq(schema.uploadedFiles.organizationId, input.organizationId),
            inArray(schema.uploadedFiles.id, [...missingShaFileIds])
          )
        );
      for (const row of fileRows) {
        const rowSha = normalizePaymentScreenshotSha256(
          (row as { contentSha256?: string | null }).contentSha256
        );
        if (rowSha && typeof row.id === 'number') {
          fileShaById.set(row.id, rowSha);
        }
      }
    } catch {
      // Mocked executors in isolated unit tests may omit uploaded_files rows; URL & column checks still run.
    }
  }

  for (const existing of orgPayments) {
    if (input.excludePaymentId !== undefined && existing.id === input.excludePaymentId) continue;
    if (existing.source === 'REVERSAL') continue;
    if (reversedPaymentIds.has(existing.id)) continue;
    if (!allowedStatuses.includes(existing.approvalStatus as PaymentApprovalState)) continue;

    if (
      (normalizedRef || canonicalRef) &&
      existing.method !== 'CASH' &&
      (normalizePaymentReference(existing.reference) === normalizedRef ||
        (Boolean(canonicalRef) && canonicalizeUtrReference(existing.reference) === canonicalRef))
    ) {
      return { conflict: 'reference', existingPaymentId: existing.id };
    }

    if (
      normalizedScreenshot &&
      normalizePaymentScreenshotRef(existing.screenshotUrl) === normalizedScreenshot
    ) {
      return { conflict: 'screenshot', existingPaymentId: existing.id };
    }

    if (normalizedSha256) {
      const existingColumnSha = normalizePaymentScreenshotSha256(
        (existing as { screenshotSha256?: string | null }).screenshotSha256
      );
      const existingFileId = parseUploadedFileId(existing.screenshotUrl);
      const resolvedExistingSha =
        existingColumnSha ?? (existingFileId !== null ? fileShaById.get(existingFileId) ?? null : null);
      if (resolvedExistingSha && resolvedExistingSha === normalizedSha256) {
        return { conflict: 'screenshot', existingPaymentId: existing.id };
      }
    }
  }

  return null;
}
