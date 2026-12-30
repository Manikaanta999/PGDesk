import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { sql } from 'drizzle-orm';

export interface DuplicateConflictRecord {
  entityType:
    | 'PROPERTY'
    | 'FLOOR'
    | 'ROOM'
    | 'BED'
    | 'TENANT'
    | 'INVOICE'
    | 'PAYMENT'
    | 'EXPENSE'
    | 'COMPLAINT'
    | 'NOTICE'
    | 'ENQUIRY'
    | 'INVITATION'
    | 'MOVE_OUT_REQUEST'
    | 'COUPON'
    | 'CLAIM_REQUEST'
    | 'USER';
  id: number;
  label: string;
  viewUrl?: string;
  editUrl?: string;
  status?: string;
}

export interface DuplicateConflictPayload {
  error: string;
  code: string;
  conflictRecord?: DuplicateConflictRecord;
}

export function buildConflictPayload(
  params: DuplicateConflictPayload
): DuplicateConflictPayload {
  return params.conflictRecord
    ? {
        error: params.error,
        code: params.code,
        conflictRecord: params.conflictRecord,
      }
    : {
        error: params.error,
        code: params.code,
      };
}

export function normalizePhone10(raw: string | null | undefined): string {
  const digits = (raw ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

export function normalizeComparableText(raw: string | null | undefined): string {
  return (raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function isPgUniqueViolation(
  err: unknown,
  expectedConstraintOrIndex?: string
): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as {
    code?: unknown;
    constraint?: unknown;
    message?: unknown;
    cause?: { code?: unknown; constraint?: unknown; message?: unknown };
  };
  const code = candidate.code ?? candidate.cause?.code;
  if (code !== '23505') return false;
  if (!expectedConstraintOrIndex) return true;
  const constraint = String(
    candidate.constraint ??
      candidate.cause?.constraint ??
      candidate.message ??
      candidate.cause?.message ??
      ''
  );
  return constraint.includes(expectedConstraintOrIndex);
}

export function extractRequestIdempotencyKey(
  req: Pick<Request, 'header'>,
  bodyKey?: unknown
): { key: string | null; invalid: boolean } {
  const headerVal = req.header('idempotency-key')?.trim();
  const bodyVal = typeof bodyKey === 'string' ? bodyKey.trim() : '';
  const chosen = headerVal || bodyVal || '';
  if (!chosen) return { key: null, invalid: false };
  if (chosen.length < 8 || chosen.length > 128) {
    return { key: null, invalid: true };
  }
  return { key: chosen, invalid: false };
}

/**
 * Acquires a transaction-scoped PostgreSQL advisory lock when backed by a real
 * SQL executor (`tx.execute`). Gracefully no-ops for mocked in-memory test DBs.
 */
export async function acquireAdvisoryLockIfSupported(
  executor: unknown,
  namespace: string,
  key: string | number
): Promise<void> {
  if (!executor || typeof executor !== 'object') return;
  const maybeExec = (executor as { execute?: unknown }).execute;
  if (typeof maybeExec !== 'function') return;

  const lockTag = `${namespace}:${String(key)}`;
  const digest = createHash('sha256').update(lockTag).digest();
  // Convert first 63 bits to a safe signed BigInt/integer lock key for pg_advisory_xact_lock
  const lockId = digest.readBigInt64BE(0) & BigInt('0x7fffffffffffffff');
  await (executor as { execute: (query: unknown) => Promise<unknown> }).execute(
    sql`SELECT pg_advisory_xact_lock(${lockId.toString()}::bigint)`
  );
}
