import { extractUtrFromOcrText } from './upiOcr.ts';

export type StudentConfirmationStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'AUTO_CONFIRMED'
  | 'DISPUTED';

export type StudentConfirmationMethod =
  | 'AUTO_STUDENT_SUBMITTED'
  | 'DESK_SIGNATURE'
  | 'IN_APP_TAP'
  | 'WHATSAPP_LINK'
  | 'AUTO_72H'
  | 'OWNER_RESOLVED';

export const QUICK_REJECT_REASONS = [
  'Not received in bank',
  'Wrong amount',
  'Unclear screenshot',
] as const;

export interface ParsedBankSmsOrQuery {
  raw: string;
  utr12: string | null;
  utrLast4: string | null;
  amount: number | null;
  textQuery: string;
}

export type BankMatchQuality =
  | 'EXACT_UTR_AND_AMOUNT'
  | 'UTR_MATCH'
  | 'LAST4_AND_AMOUNT'
  | 'TEXT_MATCH'
  | 'NONE';

/**
 * Parses either a manual search query (student name, room, last 4 UTR digits)
 * or a pasted Indian bank credit SMS (e.g., "INR 6,000.00 credited via UPI Ref 402918273645")
 * into structured matching tokens.
 */
export function parseBankSmsOrQuery(input: string | null | undefined): ParsedBankSmsOrQuery {
  const raw = String(input ?? '').trim();
  if (!raw) {
    return { raw: '', utr12: null, utrLast4: null, amount: null, textQuery: '' };
  }

  const ocrUtr = extractUtrFromOcrText(raw);
  const utr12 = ocrUtr.utr;

  // Match explicit currency/credit amounts in SMS: "INR 6,000.00", "Rs.6000", "₹ 6,500", "credited 6000"
  let amount: number | null = null;
  const amountPatterns = [
    /(?:INR|Rs\.?|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
    /(?:credited|received|paid|amt|amount)\s*(?:with|by|of|for|:)?\s*(?:INR|Rs\.?|₹)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
  ];
  for (const regex of amountPatterns) {
    const match = regex.exec(raw);
    if (match?.[1]) {
      const parsed = Math.round(Number(match[1].replace(/,/g, '')));
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 1_000_000) {
        amount = parsed;
        break;
      }
    }
  }

  let utrLast4: string | null = utr12 ? utr12.slice(-4) : null;
  if (!utrLast4) {
    const exact4Match = /\b(\d{4})\b/.exec(raw);
    if (exact4Match?.[1]) {
      utrLast4 = exact4Match[1];
    }
  }

  return {
    raw,
    utr12,
    utrLast4,
    amount,
    textQuery: raw.toLowerCase(),
  };
}

export function matchPendingApprovalWithQuery(
  item: {
    reference?: string | null;
    amount: number;
    tenantName?: string | null;
    invoiceNumber?: string | null;
    roomNumber?: string | null;
  },
  parsed: ParsedBankSmsOrQuery
): BankMatchQuality {
  if (!parsed.raw) return 'NONE';

  const refDigits = String(item.reference ?? '').replace(/\D/g, '');
  const refLower = String(item.reference ?? '').trim().toLowerCase();
  const amountMatches = parsed.amount !== null && Math.round(item.amount) === parsed.amount;

  if (parsed.utr12 && refDigits === parsed.utr12) {
    return amountMatches ? 'EXACT_UTR_AND_AMOUNT' : 'UTR_MATCH';
  }

  if (parsed.utrLast4 && refDigits.length >= 4 && refDigits.endsWith(parsed.utrLast4)) {
    if (amountMatches) return 'LAST4_AND_AMOUNT';
    if (!parsed.textQuery.includes(' ') && parsed.raw.length <= 6) {
      return 'UTR_MATCH';
    }
  }

  const haystacks = [
    refLower,
    refDigits,
    String(item.tenantName ?? '').toLowerCase(),
    String(item.invoiceNumber ?? '').toLowerCase(),
    String(item.roomNumber ?? '').toLowerCase(),
  ];

  if (haystacks.some((h) => h && h.includes(parsed.textQuery))) {
    return 'TEXT_MATCH';
  }

  if (parsed.utrLast4 && refDigits.endsWith(parsed.utrLast4)) {
    return 'TEXT_MATCH';
  }

  return 'NONE';
}

/**
 * Generates a short bank-statement-friendly UPI transaction remark such as "PG-102-JAN27".
 */
export function buildUpiShortRemark(params: {
  roomNumber?: string | null;
  periodLabel?: string | null;
  invoiceNumber?: string | null;
}): string {
  const cleanRoom = String(params.roomNumber ?? '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, 6);
  const cleanPeriod = String(params.periodLabel ?? '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, 6);
  const cleanInv = String(params.invoiceNumber ?? '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(-8);

  if (cleanRoom && cleanPeriod) {
    return `PG-${cleanRoom}-${cleanPeriod}`;
  }
  if (cleanRoom && cleanInv) {
    return `PG-${cleanRoom}-${cleanInv.slice(-4)}`;
  }
  if (cleanInv) {
    return `PG-${cleanInv}`;
  }
  return 'PG-RENT';
}

export function formatStudentConfirmationLabel(
  status?: string | null,
  method?: string | null
): {
  label: string;
  tone: 'emerald' | 'amber' | 'rose' | 'slate';
} {
  switch (status) {
    case 'CONFIRMED':
      if (method === 'DESK_SIGNATURE') {
        return { label: 'Signed at Desk', tone: 'emerald' };
      }
      if (method === 'AUTO_STUDENT_SUBMITTED') {
        return { label: 'Student Verified', tone: 'emerald' };
      }
      if (method === 'OWNER_RESOLVED') {
        return { label: 'Resolved & Confirmed', tone: 'emerald' };
      }
      return { label: 'Student Confirmed', tone: 'emerald' };
    case 'AUTO_CONFIRMED':
      return { label: 'Auto-Confirmed (72h)', tone: 'slate' };
    case 'DISPUTED':
      return { label: 'Disputed by Student', tone: 'rose' };
    case 'PENDING':
    default:
      return { label: 'Awaiting Student Confirm', tone: 'amber' };
  }
}
