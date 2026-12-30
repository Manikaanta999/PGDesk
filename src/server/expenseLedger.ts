import { and, desc, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { recordAuditTx, type AuditTxExecutor } from './audit.ts';
import { isActiveHostelProperty } from './historicalLogbookPolicy.ts';
import { acquireAdvisoryLockIfSupported, normalizeComparableText } from './utils/duplicatePrevention.ts';
import type { AuthUser } from '../middleware/auth.ts';

export interface ExpenseInput {
  propertyId: number;
  category: 'ELECTRICITY' | 'WATER' | 'MAINTENANCE' | 'STAFF_SALARY' | 'FOOD_KITCHEN' | 'INTERNET' | 'HOUSEKEEPING' | 'OTHER';
  amount: number;
  expenseDate: string;
  vendor: string;
  note: string;
  reference?: string;
}

export type ExpenseAdjustmentInput =
  | { type: 'CORRECTION'; targetAmount: number; reason: string; idempotencyKey: string }
  | { type: 'REVERSAL'; reason: string; idempotencyKey: string };

type ExpenseAuditWriter = (tx: AuditTxExecutor, params: Parameters<typeof recordAuditTx>[1]) => Promise<void>;
type ExpenseRecord = typeof schema.expenses.$inferSelect;
type ExpenseAdjustmentRecord = typeof schema.expenseAdjustments.$inferSelect;

export interface ExpenseLedgerRow {
  id: number;
  organizationId: number;
  propertyId: number;
  category: ExpenseRecord['category'];
  amount: number;
  originalAmount: number;
  expenseDate: string;
  vendor: string;
  note: string;
  reference?: string;
  recordedByUserId: number | null;
  createdAt: Date;
  updatedAt: Date;
  status: 'ACTIVE' | 'REVERSED';
  adjustments: Array<{
    id: number;
    type: string;
    amountDelta: number;
    targetAmount: number | null;
    reason: string;
    createdByUserId: number | null;
    createdAt: Date;
  }>;
}

export type CreateExpenseResult =
  | { kind: 'created' | 'duplicate'; expense: ExpenseRecord }
  | { kind: 'idempotency-conflict' }
  | { kind: 'reference-duplicate'; existingExpense: ExpenseRecord }
  | { kind: 'recent-duplicate'; existingExpense: ExpenseRecord }
  | { kind: 'property-not-found' }
  | { kind: 'property-archived' };

export type AdjustExpenseResult =
  | { kind: 'not-found' }
  | { kind: 'idempotency-conflict' | 'already-reversed' | 'no-change' | 'no-balance' }
  | {
      kind: 'created' | 'duplicate';
      adjustment: ExpenseAdjustmentRecord;
      currentAmount: number;
    };

function matchesExpenseRequest(expense: ExpenseRecord, input: ExpenseInput): boolean {
  return (
    expense.propertyId === input.propertyId &&
    expense.category === input.category &&
    expense.amount === input.amount &&
    expense.expenseDate === input.expenseDate &&
    expense.vendor === input.vendor &&
    expense.note === input.note &&
    (expense.reference ?? '') === (input.reference ?? '')
  );
}

function matchesAdjustmentRequest(
  existing: ExpenseAdjustmentRecord,
  expenseId: number,
  input: ExpenseAdjustmentInput
): boolean {
  return (
    existing.expenseId === expenseId &&
    existing.adjustmentType === input.type &&
    existing.targetAmount === (input.type === 'CORRECTION' ? input.targetAmount : null) &&
    existing.reason === input.reason
  );
}

function currentExpenseAmount(expense: ExpenseRecord, adjustments: ExpenseAdjustmentRecord[]): number {
  return expense.amount + adjustments.reduce((total, adjustment) => total + adjustment.amountDelta, 0);
}

export async function createExpenseRecord(
  input: {
    actor: AuthUser;
    expense: ExpenseInput;
    idempotencyKey: string;
    confirmDuplicate?: boolean;
  },
  database: typeof db = db,
  auditWriter: ExpenseAuditWriter = recordAuditTx
): Promise<CreateExpenseResult> {
  return database.transaction(async (tx) => {
    const [property] = await tx
      .select({
        id: schema.properties.id,
        recordStatus: schema.properties.recordStatus,
        deletedAt: schema.properties.deletedAt,
      })
      .from(schema.properties)
      .where(
        and(
          eq(schema.properties.id, input.expense.propertyId),
          eq(schema.properties.organizationId, input.actor.organizationId)
        )
      )
      .for('update')
      .limit(1);

    if (!property) {
      return { kind: 'property-not-found' };
    }
    if (!isActiveHostelProperty(property)) {
      return { kind: 'property-archived' };
    }

    const normRef = normalizeComparableText(input.expense.reference);
    if (normRef && typeof (tx as { execute?: unknown }).execute === 'function') {
      const [existingByKey] = await tx
        .select()
        .from(schema.expenses)
        .where(
          and(
            eq(schema.expenses.organizationId, input.actor.organizationId),
            eq(schema.expenses.idempotencyKey, input.idempotencyKey)
          )
        )
        .limit(1);
      if (existingByKey) {
        return matchesExpenseRequest(existingByKey, input.expense)
          ? { kind: 'duplicate', expense: existingByKey }
          : { kind: 'idempotency-conflict' };
      }

      await acquireAdvisoryLockIfSupported(tx, `exp-ref:${input.actor.organizationId}`, normRef);
      const refCandidates = await tx
        .select()
        .from(schema.expenses)
        .where(eq(schema.expenses.organizationId, input.actor.organizationId));
      const matchingRef = refCandidates.find((e) => normalizeComparableText(e.reference) === normRef);
      if (matchingRef) {
        return { kind: 'reference-duplicate', existingExpense: matchingRef };
      }
    }

    if (!input.confirmDuplicate && typeof (tx as { execute?: unknown }).execute === 'function') {
      const [existingByKey] = await tx
        .select()
        .from(schema.expenses)
        .where(
          and(
            eq(schema.expenses.organizationId, input.actor.organizationId),
            eq(schema.expenses.idempotencyKey, input.idempotencyKey)
          )
        )
        .limit(1);
      if (existingByKey) {
        return matchesExpenseRequest(existingByKey, input.expense)
          ? { kind: 'duplicate', expense: existingByKey }
          : { kind: 'idempotency-conflict' };
      }

      const recentCutoffMs = Date.now() - 30_000;
      const sameDayCandidates = await tx
        .select()
        .from(schema.expenses)
        .where(
          and(
            eq(schema.expenses.organizationId, input.actor.organizationId),
            eq(schema.expenses.propertyId, input.expense.propertyId),
            eq(schema.expenses.expenseDate, input.expense.expenseDate)
          )
        );
      const recentMatch = sameDayCandidates.find(
        (e) =>
          e.category === input.expense.category &&
          e.amount === input.expense.amount &&
          normalizeComparableText(e.vendor) === normalizeComparableText(input.expense.vendor) &&
          normalizeComparableText(e.note) === normalizeComparableText(input.expense.note) &&
          new Date(e.createdAt).getTime() >= recentCutoffMs
      );
      if (recentMatch) {
        return { kind: 'recent-duplicate', existingExpense: recentMatch };
      }
    }

    const [created] = await tx
      .insert(schema.expenses)
      .values({
        organizationId: input.actor.organizationId,
        propertyId: input.expense.propertyId,
        category: input.expense.category,
        amount: input.expense.amount,
        expenseDate: input.expense.expenseDate,
        vendor: input.expense.vendor,
        note: input.expense.note,
        reference: (input.expense.reference ?? '').trim(),
        recordedByUserId: input.actor.id,
        idempotencyKey: input.idempotencyKey,
      })
      .onConflictDoNothing({
        target: [schema.expenses.organizationId, schema.expenses.idempotencyKey],
      })
      .returning();

    if (!created) {
      const [existing] = await tx
        .select()
        .from(schema.expenses)
        .where(
          and(
            eq(schema.expenses.organizationId, input.actor.organizationId),
            eq(schema.expenses.idempotencyKey, input.idempotencyKey)
          )
        )
        .limit(1);
      return existing && matchesExpenseRequest(existing, input.expense)
        ? { kind: 'duplicate', expense: existing }
        : { kind: 'idempotency-conflict' };
    }

    await auditWriter(tx, {
      organizationId: input.actor.organizationId,
      propertyId: created.propertyId,
      actorUserId: input.actor.id,
      actorName: input.actor.name,
      actorRole: input.actor.role,
      action: 'EXPENSE_RECORDED',
      module: 'EXPENSE',
      eventCategory: 'FINANCIAL',
      entityType: 'EXPENSE',
      entityId: created.id,
      idempotencyKey: `exp-created:${created.id}`,
      metadata: {
        propertyId: created.propertyId,
        category: created.category,
        amount: created.amount,
        expenseDate: created.expenseDate,
      },
    });

    return { kind: 'created', expense: created };
  });
}

export async function adjustExpense(
  input: {
    actor: AuthUser;
    expenseId: number;
    allowedPropertyIds: number[];
    adjustment: ExpenseAdjustmentInput;
  },
  database: typeof db = db,
  auditWriter: ExpenseAuditWriter = recordAuditTx
): Promise<AdjustExpenseResult> {
  if (input.allowedPropertyIds.length === 0) return { kind: 'not-found' };

  return database.transaction(async (tx) => {
    const [expense] = await tx
      .select()
      .from(schema.expenses)
      .where(
        and(
          eq(schema.expenses.id, input.expenseId),
          eq(schema.expenses.organizationId, input.actor.organizationId),
          inArray(schema.expenses.propertyId, input.allowedPropertyIds)
        )
      )
      .for('update')
      .limit(1);

    if (!expense) return { kind: 'not-found' };

    const [existingRequest] = await tx
      .select()
      .from(schema.expenseAdjustments)
      .where(
        and(
          eq(schema.expenseAdjustments.organizationId, input.actor.organizationId),
          eq(schema.expenseAdjustments.idempotencyKey, input.adjustment.idempotencyKey)
        )
      )
      .limit(1);

    const adjustments = await tx
      .select()
      .from(schema.expenseAdjustments)
      .where(
        and(
          eq(schema.expenseAdjustments.organizationId, input.actor.organizationId),
          eq(schema.expenseAdjustments.expenseId, expense.id)
        )
      )
      .orderBy(desc(schema.expenseAdjustments.createdAt), desc(schema.expenseAdjustments.id));
    const currentAmount = currentExpenseAmount(expense, adjustments);
    if (existingRequest) {
      return matchesAdjustmentRequest(existingRequest, expense.id, input.adjustment)
        ? { kind: 'duplicate', adjustment: existingRequest, currentAmount }
        : { kind: 'idempotency-conflict' };
    }

    if (adjustments.some((adjustment) => adjustment.adjustmentType === 'REVERSAL')) {
      return { kind: 'already-reversed' };
    }

    const targetAmount = input.adjustment.type === 'CORRECTION' ? input.adjustment.targetAmount : null;
    const amountDelta =
      input.adjustment.type === 'REVERSAL' ? -currentAmount : input.adjustment.targetAmount - currentAmount;
    if (input.adjustment.type === 'REVERSAL' && currentAmount <= 0) return { kind: 'no-balance' };
    if (amountDelta === 0) return { kind: 'no-change' };

    const [created] = await tx
      .insert(schema.expenseAdjustments)
      .values({
        organizationId: input.actor.organizationId,
        expenseId: expense.id,
        createdByUserId: input.actor.id,
        adjustmentType: input.adjustment.type,
        amountDelta,
        targetAmount,
        reason: input.adjustment.reason,
        idempotencyKey: input.adjustment.idempotencyKey,
      })
      .onConflictDoNothing({
        target: [schema.expenseAdjustments.organizationId, schema.expenseAdjustments.idempotencyKey],
      })
      .returning();

    if (!created) {
      const [conflictingRequest] = await tx
        .select()
        .from(schema.expenseAdjustments)
        .where(
          and(
            eq(schema.expenseAdjustments.organizationId, input.actor.organizationId),
            eq(schema.expenseAdjustments.idempotencyKey, input.adjustment.idempotencyKey)
          )
        )
        .limit(1);
      if (conflictingRequest) {
        return matchesAdjustmentRequest(conflictingRequest, expense.id, input.adjustment)
          ? {
              kind: 'duplicate',
              adjustment: conflictingRequest,
              currentAmount: currentAmount + conflictingRequest.amountDelta,
            }
          : { kind: 'idempotency-conflict' };
      }
      return { kind: 'already-reversed' };
    }

    await auditWriter(tx, {
      organizationId: input.actor.organizationId,
      propertyId: expense.propertyId,
      actorUserId: input.actor.id,
      actorName: input.actor.name,
      actorRole: input.actor.role,
      action: input.adjustment.type === 'CORRECTION' ? 'EXPENSE_CORRECTED' : 'EXPENSE_REVERSED',
      module: 'EXPENSE',
      eventCategory: 'FINANCIAL',
      entityType: 'EXPENSE',
      entityId: expense.id,
      previousValue: { amount: currentAmount },
      newValue: { amount: currentAmount + amountDelta, status: input.adjustment.type === 'REVERSAL' ? 'REVERSED' : 'ACTIVE' },
      idempotencyKey: `exp-adj:${created.id}`,
      metadata: {
        propertyId: expense.propertyId,
        adjustmentId: created.id,
        amountDelta: created.amountDelta,
        targetAmount: created.targetAmount,
        reason: created.reason,
      },
    });

    return { kind: 'created', adjustment: created, currentAmount: currentAmount + amountDelta };
  });
}

export async function listExpenseLedgerRows(
  organizationId: number,
  propertyIds: number[],
  database: typeof db = db
): Promise<ExpenseLedgerRow[]> {
  if (propertyIds.length === 0) return [];
  const expenses = await database
    .select()
    .from(schema.expenses)
    .where(
      and(
        eq(schema.expenses.organizationId, organizationId),
        inArray(schema.expenses.propertyId, propertyIds)
      )
    )
    .orderBy(desc(schema.expenses.expenseDate), desc(schema.expenses.id));
  if (expenses.length === 0) return [];

  const adjustments = await database
    .select()
    .from(schema.expenseAdjustments)
    .where(
      and(
        eq(schema.expenseAdjustments.organizationId, organizationId),
        inArray(
          schema.expenseAdjustments.expenseId,
          expenses.map((expense) => expense.id)
        )
      )
    )
    .orderBy(desc(schema.expenseAdjustments.createdAt), desc(schema.expenseAdjustments.id));
  const adjustmentsByExpense = new Map<number, ExpenseAdjustmentRecord[]>();
  for (const adjustment of adjustments) {
    const rows = adjustmentsByExpense.get(adjustment.expenseId) ?? [];
    rows.push(adjustment);
    adjustmentsByExpense.set(adjustment.expenseId, rows);
  }

  return expenses.map((expense) => {
    const expenseAdjustments = adjustmentsByExpense.get(expense.id) ?? [];
    const reversed = expenseAdjustments.some((adjustment) => adjustment.adjustmentType === 'REVERSAL');
    return {
      id: expense.id,
      organizationId: expense.organizationId,
      propertyId: expense.propertyId,
      category: expense.category,
      amount: currentExpenseAmount(expense, expenseAdjustments),
      originalAmount: expense.amount,
      expenseDate: expense.expenseDate,
      vendor: expense.vendor,
      note: expense.note,
      reference: expense.reference ?? '',
      recordedByUserId: expense.recordedByUserId,
      createdAt: expense.createdAt,
      updatedAt: expense.updatedAt,
      status: reversed ? 'REVERSED' : 'ACTIVE',
      adjustments: expenseAdjustments.map((adjustment) => ({
        id: adjustment.id,
        type: adjustment.adjustmentType,
        amountDelta: adjustment.amountDelta,
        targetAmount: adjustment.targetAmount,
        reason: adjustment.reason,
        createdByUserId: adjustment.createdByUserId,
        createdAt: adjustment.createdAt,
      })),
    };
  });
}
