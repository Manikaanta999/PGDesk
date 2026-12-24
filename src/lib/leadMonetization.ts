export interface LeadMonetizationConfig {
  /** When false (launch/pilot override), every hostel receives unlimited unmasked leads for free. */
  leadMonetizationEnabled: boolean;
  /** Number of free unmasked student leads per IST calendar month for LISTING_ONLY accounts. */
  freeLeadsPerMonth: number;
  /** Credits included in one prepaid lead pack (e.g., 5 leads). */
  leadPackCredits: number;
  /** Price of one prepaid lead pack in paise (e.g., 10000 = INR 100 => INR 20/lead). */
  leadPackPricePaise: number;
}

export const DEFAULT_LEAD_MONETIZATION_CONFIG: LeadMonetizationConfig = {
  leadMonetizationEnabled: false,
  freeLeadsPerMonth: 2,
  leadPackCredits: 5,
  leadPackPricePaise: 10000,
};

export type LeadAccessReason =
  | 'FREE_LAUNCH'
  | 'SOFTWARE_INCLUDED'
  | 'FREE_MONTHLY'
  | 'PAID_UNLOCK'
  | 'LOCKED';

export interface LeadMonetizationSummary {
  leadMonetizationEnabled: boolean;
  accountTier: string;
  monthKey: string;
  freeLeadsPerMonth: number;
  freeLeadsUsedThisMonth: number;
  freeLeadsRemainingThisMonth: number;
  totalLeadsThisMonth: number;
  lockedLeadsThisMonth: number;
  paidLeadCreditsTotal: number;
  paidLeadCreditsUsed: number;
  paidLeadCreditsRemaining: number;
  leadPackCredits: number;
  leadPackPricePaise: number;
  perLeadPricePaise: number;
}

export interface EnquiryAccessResult {
  enquiryId: number;
  monthKey: string;
  isUnlocked: boolean;
  isMasked: boolean;
  accessReason: LeadAccessReason;
}

const IST_OFFSET_MS = 330 * 60 * 1000;

/** Returns calendar month key (`YYYY-MM`) in Asia/Kolkata (IST) for consistent monthly resets. */
export function getIstMonthKey(value: Date | string = new Date()): string {
  const dt = value instanceof Date ? value : new Date(value);
  const ts = Number.isNaN(dt.getTime()) ? Date.now() : dt.getTime();
  const ist = new Date(ts + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const month = String(ist.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function resolveLeadMonetizationConfig(
  commercialDescriptionsJson?: Record<string, unknown> | null
): LeadMonetizationConfig {
  const raw =
    commercialDescriptionsJson &&
    typeof commercialDescriptionsJson.leadMonetization === 'object' &&
    commercialDescriptionsJson.leadMonetization !== null &&
    !Array.isArray(commercialDescriptionsJson.leadMonetization)
      ? (commercialDescriptionsJson.leadMonetization as Record<string, unknown>)
      : null;

  const freeLeadsRaw = Number(raw?.freeLeadsPerMonth);
  const packCreditsRaw = Number(raw?.leadPackCredits);
  const packPriceRaw = Number(raw?.leadPackPricePaise);

  return {
    leadMonetizationEnabled:
      typeof raw?.leadMonetizationEnabled === 'boolean'
        ? raw.leadMonetizationEnabled
        : DEFAULT_LEAD_MONETIZATION_CONFIG.leadMonetizationEnabled,
    freeLeadsPerMonth:
      Number.isSafeInteger(freeLeadsRaw) && freeLeadsRaw >= 0 && freeLeadsRaw <= 100
        ? freeLeadsRaw
        : DEFAULT_LEAD_MONETIZATION_CONFIG.freeLeadsPerMonth,
    leadPackCredits:
      Number.isSafeInteger(packCreditsRaw) && packCreditsRaw >= 1 && packCreditsRaw <= 200
        ? packCreditsRaw
        : DEFAULT_LEAD_MONETIZATION_CONFIG.leadPackCredits,
    leadPackPricePaise:
      Number.isSafeInteger(packPriceRaw) && packPriceRaw >= 100 && packPriceRaw <= 500000
        ? packPriceRaw
        : DEFAULT_LEAD_MONETIZATION_CONFIG.leadPackPricePaise,
  };
}

export function maskPhoneNumber(phone: string | null | undefined): string | null {
  const trimmed = (phone ?? '').trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/\D/g, '');
  const local =
    digits.length === 12 && digits.startsWith('91')
      ? digits.slice(2)
      : digits.length >= 10
        ? digits.slice(-10)
        : digits;
  if (local.length >= 6) {
    return `${local.slice(0, 2)}${'X'.repeat(local.length - 4)}${local.slice(-2)}`;
  }
  return 'X'.repeat(Math.max(4, local.length || 6));
}

export function maskEmailAddress(email: string | null | undefined): string | null {
  const trimmed = (email ?? '').trim();
  if (!trimmed) return null;
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0) return '***';
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  return `${local[0]}***@${domain}`;
}

export function computeLeadEntitlements(params: {
  accountTier: string;
  config: LeadMonetizationConfig;
  enquiries: Array<{ id: number; createdAt: Date | string }>;
  purchasedCreditsTotal: number;
  usedCreditsCount?: number;
  unlockedEnquiryIds: Iterable<number>;
  now?: Date;
}): {
  summary: LeadMonetizationSummary;
  accessByEnquiryId: Map<number, EnquiryAccessResult>;
} {
  const now = params.now ?? new Date();
  const currentMonthKey = getIstMonthKey(now);
  const unlockedSet = new Set<number>(params.unlockedEnquiryIds);
  const accessByEnquiryId = new Map<number, EnquiryAccessResult>();

  const perLeadPricePaise = Math.max(
    100,
    Math.round(params.config.leadPackPricePaise / Math.max(1, params.config.leadPackCredits))
  );

  // Order oldest-first within each IST calendar month so free slots never shuffle when new enquiries arrive.
  const ordered = [...params.enquiries].sort((a, b) => {
    const aMs = new Date(a.createdAt).getTime();
    const bMs = new Date(b.createdAt).getTime();
    if (aMs !== bMs) return aMs - bMs;
    return a.id - b.id;
  });

  const monthBuckets = new Map<string, number>();
  let totalLeadsThisMonth = 0;
  let freeLeadsUsedThisMonth = 0;
  let lockedLeadsThisMonth = 0;

  const isSoftwareIncluded = params.accountTier === 'LISTING_AND_SOFTWARE';
  const paidCreditsTotal = Math.max(0, Math.floor(params.purchasedCreditsTotal));
  const paidCreditsUsed = Math.max(0, Math.floor(params.usedCreditsCount ?? unlockedSet.size));
  const paidCreditsRemaining = Math.max(0, paidCreditsTotal - paidCreditsUsed);

  for (const item of ordered) {
    const monthKey = getIstMonthKey(item.createdAt);
    const prevCount = monthBuckets.get(monthKey) ?? 0;
    const rankInMonth = prevCount + 1;
    monthBuckets.set(monthKey, rankInMonth);

    if (monthKey === currentMonthKey) {
      totalLeadsThisMonth += 1;
    }

    if (!params.config.leadMonetizationEnabled) {
      accessByEnquiryId.set(item.id, {
        enquiryId: item.id,
        monthKey,
        isUnlocked: true,
        isMasked: false,
        accessReason: 'FREE_LAUNCH',
      });
      if (monthKey === currentMonthKey && freeLeadsUsedThisMonth < params.config.freeLeadsPerMonth) {
        freeLeadsUsedThisMonth += 1;
      }
      continue;
    }

    if (isSoftwareIncluded) {
      accessByEnquiryId.set(item.id, {
        enquiryId: item.id,
        monthKey,
        isUnlocked: true,
        isMasked: false,
        accessReason: 'SOFTWARE_INCLUDED',
      });
      if (monthKey === currentMonthKey && freeLeadsUsedThisMonth < params.config.freeLeadsPerMonth) {
        freeLeadsUsedThisMonth += 1;
      }
      continue;
    }

    if (rankInMonth <= params.config.freeLeadsPerMonth) {
      accessByEnquiryId.set(item.id, {
        enquiryId: item.id,
        monthKey,
        isUnlocked: true,
        isMasked: false,
        accessReason: 'FREE_MONTHLY',
      });
      if (monthKey === currentMonthKey) {
        freeLeadsUsedThisMonth += 1;
      }
      continue;
    }

    if (unlockedSet.has(item.id)) {
      accessByEnquiryId.set(item.id, {
        enquiryId: item.id,
        monthKey,
        isUnlocked: true,
        isMasked: false,
        accessReason: 'PAID_UNLOCK',
      });
      continue;
    }

    accessByEnquiryId.set(item.id, {
      enquiryId: item.id,
      monthKey,
      isUnlocked: false,
      isMasked: true,
      accessReason: 'LOCKED',
    });
    if (monthKey === currentMonthKey) {
      lockedLeadsThisMonth += 1;
    }
  }

  const freeLeadsRemainingThisMonth = Math.max(
    0,
    params.config.freeLeadsPerMonth - freeLeadsUsedThisMonth
  );

  return {
    summary: {
      leadMonetizationEnabled: params.config.leadMonetizationEnabled,
      accountTier: params.accountTier,
      monthKey: currentMonthKey,
      freeLeadsPerMonth: params.config.freeLeadsPerMonth,
      freeLeadsUsedThisMonth,
      freeLeadsRemainingThisMonth,
      totalLeadsThisMonth,
      lockedLeadsThisMonth,
      paidLeadCreditsTotal: paidCreditsTotal,
      paidLeadCreditsUsed: paidCreditsUsed,
      paidLeadCreditsRemaining: paidCreditsRemaining,
      leadPackCredits: params.config.leadPackCredits,
      leadPackPricePaise: params.config.leadPackPricePaise,
      perLeadPricePaise,
    },
    accessByEnquiryId,
  };
}

export function applyEnquiryMasking<
  T extends { id: number; phone: string | null; email?: string | null; createdAt: Date | string },
>(
  enquiry: T,
  access: EnquiryAccessResult
): T & {
  isUnlocked: boolean;
  isMasked: boolean;
  accessReason: LeadAccessReason;
  leadMonthKey: string;
} {
  if (access.isUnlocked) {
    return {
      ...enquiry,
      isUnlocked: true,
      isMasked: false,
      accessReason: access.accessReason,
      leadMonthKey: access.monthKey,
    };
  }
  return {
    ...enquiry,
    phone: maskPhoneNumber(enquiry.phone),
    ...(Object.prototype.hasOwnProperty.call(enquiry, 'email')
      ? { email: maskEmailAddress(enquiry.email ?? null) }
      : {}),
    isUnlocked: false,
    isMasked: true,
    accessReason: access.accessReason,
    leadMonthKey: access.monthKey,
  };
}
