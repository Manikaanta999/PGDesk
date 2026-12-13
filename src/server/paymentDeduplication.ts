import { and, eq, inArray, ne } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { normalizePaymentReference, normalizePaymentScreenshotRef } from '../lib/billing.ts';

export { normalizePaymentReference, normalizePaymentScreenshotRef };

export type PaymentApprovalState = 'PENDING_APPROVAL' | 'APPROVED';

export interface FindOrgPaymentConflictInput {
  organizationId: number;
  method: string;
  reference?: string | null;
  screenshotUrl?: string | null;
  excludePaymentId?: number;
  approvalStatuses?: PaymentApprovalState[];
}

export type PaymentConflictReason = 'reference' | 'screenshot';

type SelectExecutor = Pick<typeof db, 'select'>;

export async function findOrgPaymentConflict(
  executor: SelectExecutor,
  input: FindOrgPaymentConflictInput
): Promise<{ conflict: PaymentConflictReason } | null> {
  const normalizedRef = input.method !== 'CASH' ? normalizePaymentReference(input.reference) : '';
  const normalizedScreenshot = normalizePaymentScreenshotRef(input.screenshotUrl);

  if (!normalizedRef && !normalizedScreenshot) {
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

  for (const existing of orgPayments) {
    if (input.excludePaymentId !== undefined && existing.id === input.excludePaymentId) continue;
    if (existing.source === 'REVERSAL') continue;
    if (reversedPaymentIds.has(existing.id)) continue;
    if (!allowedStatuses.includes(existing.approvalStatus as PaymentApprovalState)) continue;

    if (
      normalizedRef &&
      existing.method !== 'CASH' &&
      normalizePaymentReference(existing.reference) === normalizedRef
    ) {
      return { conflict: 'reference' };
    }

    if (
      normalizedScreenshot &&
      normalizePaymentScreenshotRef(existing.screenshotUrl) === normalizedScreenshot
    ) {
      return { conflict: 'screenshot' };
    }
  }

  return null;
}
