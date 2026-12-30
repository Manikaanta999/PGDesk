import type { AuditEventCategory, AuditModule } from './audit.ts';

export type LogbookDatePreset = 'ALL' | 'TODAY' | 'YESTERDAY' | 'LAST_7_DAYS' | 'LAST_30_DAYS' | 'CUSTOM';

export const AUDIT_MODULES: readonly AuditModule[] = [
  'STUDENT',
  'ROOM',
  'RENT',
  'PAYMENT',
  'EXPENSE',
  'COMPLAINT',
  'STAFF',
  'NOTICE',
  'HOSTEL',
  'LOGBOOK',
  'SECURITY',
  'SUBSCRIPTION',
  'SYSTEM',
] as const;

export const AUDIT_EVENT_CATEGORIES: readonly AuditEventCategory[] = [
  'CREATE',
  'UPDATE',
  'STATUS_CHANGE',
  'FINANCIAL',
  'DELETE',
  'SECURITY',
  'MANUAL_NOTE',
  'SYSTEM',
] as const;

const IST_OFFSET_MS = 330 * 60_000;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export function toIstYmd(date: Date = new Date()): string {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function addDaysYmdSimple(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function istYmdStartToUtcDate(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0) - IST_OFFSET_MS);
}

export type ResolvedDateWindow =
  | { ok: true; startUtc: Date | null; endExclusiveUtc: Date | null; startYmd: string | null; endYmd: string | null }
  | { ok: false; error: string };

export function resolveIstDateWindow(input: {
  preset?: string;
  fromDate?: string;
  toDate?: string;
  now?: Date;
}): ResolvedDateWindow {
  const preset = (input.preset || 'ALL').toUpperCase() as LogbookDatePreset;
  const todayIst = toIstYmd(input.now ?? new Date());

  switch (preset) {
    case 'ALL':
      return { ok: true, startUtc: null, endExclusiveUtc: null, startYmd: null, endYmd: null };
    case 'TODAY': {
      return {
        ok: true,
        startUtc: istYmdStartToUtcDate(todayIst),
        endExclusiveUtc: istYmdStartToUtcDate(addDaysYmdSimple(todayIst, 1)),
        startYmd: todayIst,
        endYmd: todayIst,
      };
    }
    case 'YESTERDAY': {
      const yesterdayIst = addDaysYmdSimple(todayIst, -1);
      return {
        ok: true,
        startUtc: istYmdStartToUtcDate(yesterdayIst),
        endExclusiveUtc: istYmdStartToUtcDate(todayIst),
        startYmd: yesterdayIst,
        endYmd: yesterdayIst,
      };
    }
    case 'LAST_7_DAYS': {
      const startYmd = addDaysYmdSimple(todayIst, -6);
      return {
        ok: true,
        startUtc: istYmdStartToUtcDate(startYmd),
        endExclusiveUtc: istYmdStartToUtcDate(addDaysYmdSimple(todayIst, 1)),
        startYmd,
        endYmd: todayIst,
      };
    }
    case 'LAST_30_DAYS': {
      const startYmd = addDaysYmdSimple(todayIst, -29);
      return {
        ok: true,
        startUtc: istYmdStartToUtcDate(startYmd),
        endExclusiveUtc: istYmdStartToUtcDate(addDaysYmdSimple(todayIst, 1)),
        startYmd,
        endYmd: todayIst,
      };
    }
    case 'CUSTOM': {
      const from = (input.fromDate || '').trim();
      const to = (input.toDate || '').trim();
      if (!from && !to) {
        return { ok: false, error: 'Select a start or end date for custom date filtering.' };
      }
      if (from && !YMD_RE.test(from)) {
        return { ok: false, error: 'Invalid fromDate format (expected YYYY-MM-DD).' };
      }
      if (to && !YMD_RE.test(to)) {
        return { ok: false, error: 'Invalid toDate format (expected YYYY-MM-DD).' };
      }
      const startYmd = from || to;
      const endYmd = to || from;
      if (startYmd > endYmd) {
        return { ok: false, error: 'Start date cannot be after end date.' };
      }
      return {
        ok: true,
        startUtc: istYmdStartToUtcDate(startYmd),
        endExclusiveUtc: istYmdStartToUtcDate(addDaysYmdSimple(endYmd, 1)),
        startYmd,
        endYmd,
      };
    }
    default:
      return { ok: false, error: 'Unsupported date range preset.' };
  }
}

export function resolveLogbookEntityUrl(input: {
  action: string;
  entityType: string;
  entityId: string | number;
  propertyId?: number | null;
}): string | null {
  const act = input.action.toUpperCase();
  const ent = input.entityType.toUpperCase();
  const id = String(input.entityId);

  if (act.startsWith('HISTORICAL_STAY_')) {
    return '/dashboard/properties?tab=historical';
  }
  if (ent === 'TENANT' && /^\d+$/.test(id)) {
    return `/dashboard/tenants/${id}`;
  }
  if (ent === 'MOVE_OUT_REQUEST') {
    return '/dashboard/tenants';
  }
  if (ent === 'PROPERTY' && /^\d+$/.test(id)) {
    return act === 'LOGBOOK_SETUP_ACTIVATED'
      ? `/dashboard/properties/${id}/logbook`
      : `/dashboard/properties?propertyId=${id}`;
  }
  if (ent === 'FLOOR' || ent === 'ROOM' || ent === 'BED') {
    return input.propertyId
      ? `/dashboard/properties?propertyId=${input.propertyId}&tab=rooms`
      : '/dashboard/properties?tab=rooms';
  }
  if (ent === 'PAYMENT' || ent === 'INVOICE' || ent === 'INVOICE_BATCH') {
    return '/dashboard/billing';
  }
  if (ent === 'EXPENSE') {
    return '/dashboard/expenses';
  }
  if (ent === 'COMPLAINT' && /^\d+$/.test(id)) {
    return `/dashboard/complaints?id=${id}`;
  }
  if (ent === 'NOTICE') {
    return '/dashboard/notices';
  }
  if (ent === 'LOGBOOK_ENTRY') {
    return '/dashboard/logbook?tab=entries';
  }
  if (ent === 'ORGANIZATION' || ent === 'INVITATION' || ent === 'USER') {
    return '/dashboard/settings';
  }
  if (ent === 'SUBSCRIPTION' || ent === 'SUBSCRIPTION_INVOICE' || ent === 'SUBSCRIPTION_PAYMENT_ATTEMPT') {
    return '/dashboard/subscription-billing';
  }
  if (ent === 'OWNER_WALLET' || ent === 'NOTIFICATION_WALLET_RECHARGE') {
    return '/dashboard/notification-billing';
  }
  return null;
}
