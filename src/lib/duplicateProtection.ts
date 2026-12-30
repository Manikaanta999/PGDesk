import { useCallback, useRef, useState } from 'react';
import { ApiError } from './api.ts';

export interface DuplicateConflictRecord {
  entityType: string;
  id: number;
  label: string;
  viewUrl?: string;
  editUrl?: string;
  status?: string;
}

export interface DuplicateConflictInfo {
  message: string;
  code: string;
  conflictRecord?: DuplicateConflictRecord;
}

export function createClientIdempotencyKey(prefix = 'pg'): string {
  const rawUuid =
    typeof globalThis !== 'undefined' &&
    globalThis.crypto &&
    typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return prefix ? `${prefix}-${rawUuid}`.slice(0, 120) : rawUuid;
}

export function normalizeFrontendPhone10(raw: string | null | undefined): string {
  const digits = (raw ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

export function normalizeFrontendText(raw: string | null | undefined): string {
  return (raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function parseDuplicateConflict(err: unknown): DuplicateConflictInfo | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status !== 409) return null;
  const data = (err.data ?? {}) as {
    error?: string;
    code?: string;
    conflictRecord?: DuplicateConflictRecord;
  };
  return {
    message: data.error || err.message || 'A matching record already exists.',
    code: data.code || 'DUPLICATE_CONFLICT',
    conflictRecord: data.conflictRecord,
  };
}

/**
 * Provides a synchronous double-submit ref lock, UI busy flag, and retry-safe
 * idempotency key that persists across transient 5xx/network errors and
 * rotates automatically after a successful completion or terminal 4xx.
 */
export function useSubmissionLock(prefix = 'req') {
  const inFlightRef = useRef(false);
  const keyRef = useRef<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const getKey = useCallback(() => {
    if (!keyRef.current) {
      keyRef.current = createClientIdempotencyKey(prefix);
    }
    return keyRef.current;
  }, [prefix]);

  const resetKey = useCallback(() => {
    keyRef.current = createClientIdempotencyKey(prefix);
  }, [prefix]);

  const runLocked = useCallback(
    async <T,>(task: (idempotencyKey: string) => Promise<T>): Promise<T | undefined> => {
      if (inFlightRef.current) return undefined;
      inFlightRef.current = true;
      setSubmitting(true);
      const key = getKey();
      try {
        const result = await task(key);
        keyRef.current = createClientIdempotencyKey(prefix);
        return result;
      } catch (err) {
        if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
          keyRef.current = createClientIdempotencyKey(prefix);
        }
        throw err;
      } finally {
        inFlightRef.current = false;
        setSubmitting(false);
      }
    },
    [getKey, prefix]
  );

  return {
    submitting,
    inFlightRef,
    getKey,
    resetKey,
    runLocked,
  };
}
