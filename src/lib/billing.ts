import {
  FUTURE_PLAN_ENTITLEMENTS,
  getActiveEntitlement,
  isFeatureAvailable,
  isSubscriptionsEnabled,
  type FeatureKey,
  type PlanEntitlement,
  PlanTier as EntitlementPlanTier,
} from './entitlements.ts';
import {
  resolveSubscriptionAccess,
  type SubscriptionSnapshot,
  type SubscriptionStatus,
} from './subscriptionPolicy.ts';

export interface ProRataCalculationInput {
  monthlyRent: number;
  year: number;
  month: number; // 1-12
  joinDate?: string | null; // YYYY-MM-DD
  leaveDate?: string | null; // YYYY-MM-DD
}

export interface ProRataCalculationResult {
  amount: number;
  billableDays: number;
  totalDaysInMonth: number;
  isProRata: boolean;
  periodStart: string;
  periodEnd: string;
}

export function getDaysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseYMD(ymd: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!m) return null;
  return {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
  };
}

/**
 * Computes monthly or pro-rata rent for a given billing month (1-12).
 * Mid-month joins start billing from joinDate through end of month;
 * mid-month leaves bill through leaveDate (inclusive).
 */
export function calculateProRataRent(input: ProRataCalculationInput): ProRataCalculationResult {
  const totalDaysInMonth = getDaysInMonth(input.year, input.month);
  let startDay = 1;
  let endDay = totalDaysInMonth;

  if (input.joinDate) {
    const j = parseYMD(input.joinDate);
    if (j) {
      if (j.year > input.year || (j.year === input.year && j.month > input.month)) {
        return {
          amount: 0,
          billableDays: 0,
          totalDaysInMonth,
          isProRata: true,
          periodStart: `${input.year}-${pad2(input.month)}-01`,
          periodEnd: `${input.year}-${pad2(input.month)}-${pad2(totalDaysInMonth)}`,
        };
      }
      if (j.year === input.year && j.month === input.month) {
        startDay = Math.max(1, Math.min(totalDaysInMonth, j.day));
      }
    }
  }

  if (input.leaveDate) {
    const l = parseYMD(input.leaveDate);
    if (l) {
      if (l.year < input.year || (l.year === input.year && l.month < input.month)) {
        return {
          amount: 0,
          billableDays: 0,
          totalDaysInMonth,
          isProRata: true,
          periodStart: `${input.year}-${pad2(input.month)}-01`,
          periodEnd: `${input.year}-${pad2(input.month)}-${pad2(totalDaysInMonth)}`,
        };
      }
      if (l.year === input.year && l.month === input.month) {
        endDay = Math.max(1, Math.min(totalDaysInMonth, l.day));
      }
    }
  }

  if (endDay < startDay) {
    return {
      amount: 0,
      billableDays: 0,
      totalDaysInMonth,
      isProRata: true,
      periodStart: `${input.year}-${pad2(input.month)}-${pad2(startDay)}`,
      periodEnd: `${input.year}-${pad2(input.month)}-${pad2(startDay)}`,
    };
  }

  const billableDays = endDay - startDay + 1;
  const isProRata = billableDays < totalDaysInMonth;
  const amount = isProRata
    ? Math.round((input.monthlyRent * billableDays) / totalDaysInMonth)
    : Math.round(input.monthlyRent);

  return {
    amount,
    billableDays,
    totalDaysInMonth,
    isProRata,
    periodStart: `${input.year}-${pad2(input.month)}-${pad2(startDay)}`,
    periodEnd: `${input.year}-${pad2(input.month)}-${pad2(endDay)}`,
  };
}

export function computeLateFee(params: {
  dueDate: string;
  asOfDate: string;
  graceDays: number;
  lateFeePerDay: number;
  balanceDue: number;
}): number {
  if (params.balanceDue <= 0 || params.lateFeePerDay <= 0) return 0;
  const due = new Date(`${params.dueDate}T00:00:00Z`).getTime();
  const asOf = new Date(`${params.asOfDate}T00:00:00Z`).getTime();
  if (Number.isNaN(due) || Number.isNaN(asOf)) return 0;
  const diffDays = Math.floor((asOf - due) / (1000 * 60 * 60 * 24));
  const chargeableDays = Math.max(0, diffDays - Math.max(0, params.graceDays));
  return chargeableDays * params.lateFeePerDay;
}

export function addDaysYmd(ymd: string, days: number): string {
  const parsed = parseYMD(ymd);
  if (!parsed) return ymd;
  const utc = Date.UTC(parsed.year, parsed.month - 1, parsed.day + Math.round(days));
  const d = new Date(utc);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function deriveInvoiceStatus(params: {
  amount: number;
  paidAmount: number;
  dueDate: string;
  asOfDate: string;
}): 'PAID' | 'PARTIAL' | 'OVERDUE' | 'UNPAID' {
  const totalAmount = Math.max(0, Math.round(params.amount));
  const paidAmount = Math.max(0, Math.round(params.paidAmount));
  if (totalAmount <= 0 || paidAmount >= totalAmount) return 'PAID';
  if (params.asOfDate > params.dueDate) return 'OVERDUE';
  if (paidAmount > 0) return 'PARTIAL';
  return 'UNPAID';
}

export interface PaymentLike {
  amount: number;
  approvalStatus?: string | null;
}

export function computeApprovedPaidAmount(payments: PaymentLike[]): number {
  const netPaid = payments.reduce((sum, p) => {
    if (String(p.approvalStatus || '').toUpperCase() === 'APPROVED') {
      return sum + Math.round(Number(p.amount) || 0);
    }
    return sum;
  }, 0);
  return Math.max(0, netPaid);
}

export function reconcileInvoiceWithPayments(
  invoice: { amount: number; dueDate: string },
  payments: PaymentLike[],
  asOfDate: string
): {
  paidAmount: number;
  balanceDue: number;
  status: 'PAID' | 'PARTIAL' | 'OVERDUE' | 'UNPAID';
  approvedCount: number;
} {
  const approved = payments.filter((p) => String(p.approvalStatus || '').toUpperCase() === 'APPROVED');
  const rawPaid = approved.reduce((s, p) => s + Math.round(Number(p.amount) || 0), 0);
  const totalAmount = Math.max(0, Math.round(invoice.amount));
  const paidAmount = Math.min(totalAmount, Math.max(0, rawPaid));
  const balanceDue = Math.max(0, totalAmount - paidAmount);
  const status = deriveInvoiceStatus({
    amount: totalAmount,
    paidAmount,
    dueDate: invoice.dueDate,
    asOfDate,
  });
  return {
    paidAmount,
    balanceDue,
    status,
    approvedCount: approved.filter((payment) => Number(payment.amount) > 0).length,
  };
}

export function canDownloadInvoiceReceipt(params: {
  paidAmount: number;
  approvedCount?: number;
}): boolean {
  if (!Number.isFinite(params.paidAmount) || params.paidAmount <= 0) return false;
  if (params.approvedCount !== undefined && params.approvedCount <= 0) return false;
  return true;
}

export interface AdmissionInvoiceInput {
  monthlyRent: number;
  joinDate: string; // YYYY-MM-DD
  gstRatePct?: number;
  dueDaysAfterInvoice?: number;
  asOfDate?: string; // YYYY-MM-DD
}

export interface AdmissionInvoiceResult {
  amount: number;
  taxableValue: number;
  cgstAmount: number;
  sgstAmount: number;
  gstRatePct: number;
  isProRata: boolean;
  billableDays: number;
  totalDaysInMonth: number;
  periodYear: number;
  periodMonth: number;
  periodStart: string;
  periodEnd: string;
  dueDate: string;
  status: 'UNPAID' | 'OVERDUE';
  items: Array<{ label: string; type: 'RENT' | 'OTHER'; amount: number }>;
}

export function calculateAdmissionInvoice(input: AdmissionInvoiceInput): AdmissionInvoiceResult {
  const parsedJoin = parseYMD(input.joinDate);
  const fallbackNow = new Date();
  const jy = parsedJoin?.year ?? fallbackNow.getUTCFullYear();
  const jm = parsedJoin?.month ?? fallbackNow.getUTCMonth() + 1;
  const normalizedJoin = parsedJoin ? input.joinDate : `${jy}-${pad2(jm)}-01`;

  const calc = calculateProRataRent({
    monthlyRent: Math.max(0, Math.round(input.monthlyRent)),
    year: jy,
    month: jm,
    joinDate: normalizedJoin,
  });

  const dueDays = Math.max(0, Math.round(input.dueDaysAfterInvoice ?? 5));
  const dueDate = addDaysYmd(normalizedJoin, dueDays);
  const gst = calculateGstBreakdown(calc.amount, input.gstRatePct ?? 0);
  const items: Array<{ label: string; type: 'RENT' | 'OTHER'; amount: number }> = [
    {
      label: calc.isProRata
        ? `Pro-rata Rent (${calc.billableDays}/${calc.totalDaysInMonth} days)`
        : 'Monthly Bed Rent',
      type: 'RENT',
      amount: gst.taxableValue,
    },
  ];
  if (gst.gstRatePct > 0) {
    items.push(
      { label: `CGST (${gst.cgstRatePct}%)`, type: 'OTHER', amount: gst.cgstAmount },
      { label: `SGST (${gst.sgstRatePct}%)`, type: 'OTHER', amount: gst.sgstAmount }
    );
  }

  const asOfDate = input.asOfDate || normalizedJoin;
  const derived = deriveInvoiceStatus({
    amount: gst.totalWithGst,
    paidAmount: 0,
    dueDate,
    asOfDate,
  });

  return {
    amount: gst.totalWithGst,
    taxableValue: gst.taxableValue,
    cgstAmount: gst.cgstAmount,
    sgstAmount: gst.sgstAmount,
    gstRatePct: gst.gstRatePct,
    isProRata: calc.isProRata,
    billableDays: calc.billableDays,
    totalDaysInMonth: calc.totalDaysInMonth,
    periodYear: jy,
    periodMonth: jm,
    periodStart: calc.periodStart,
    periodEnd: calc.periodEnd,
    dueDate,
    status: derived === 'OVERDUE' ? 'OVERDUE' : 'UNPAID',
    items,
  };
}

export function calculateDepositSettlement(params: {
  securityDeposit: number;
  unpaidInvoicesBalance: number;
  damageOrNoticeDeductions: number;
}): {
  grossDeposit: number;
  totalDeductions: number;
  netRefundable: number;
  netPayableByTenant: number;
  suggestedStatus: 'REFUNDED' | 'PARTIAL_REFUND' | 'FORFEITED';
} {
  const grossDeposit = Math.max(0, Math.round(params.securityDeposit));
  const totalDeductions = Math.max(
    0,
    Math.round(params.unpaidInvoicesBalance + params.damageOrNoticeDeductions)
  );
  const diff = grossDeposit - totalDeductions;
  const netRefundable = diff > 0 ? diff : 0;
  const netPayableByTenant = diff < 0 ? Math.abs(diff) : 0;

  let suggestedStatus: 'REFUNDED' | 'PARTIAL_REFUND' | 'FORFEITED' = 'REFUNDED';
  if (totalDeductions === 0) {
    suggestedStatus = 'REFUNDED';
  } else if (netRefundable > 0) {
    suggestedStatus = 'PARTIAL_REFUND';
  } else {
    suggestedStatus = 'FORFEITED';
  }

  return {
    grossDeposit,
    totalDeductions,
    netRefundable,
    netPayableByTenant,
    suggestedStatus,
  };
}

export function getIndianFinancialYearLabel(year: number, month: number): string {
  const fyStartYear = month >= 4 ? year : year - 1;
  const fyEndTwoDigits = String((fyStartYear + 1) % 100).padStart(2, '0');
  return `${fyStartYear}-${fyEndTwoDigits}`;
}

export function formatFyInvoiceNumber(
  prefix: string,
  year: number,
  month: number,
  sequenceNumber: number
): string {
  const cleanPrefix = (prefix || 'PGD').replace(/[^A-Z0-9]/gi, '').toUpperCase() || 'PGD';
  const fy = getIndianFinancialYearLabel(year, month);
  const seq = String(Math.max(1, Math.floor(sequenceNumber))).padStart(4, '0');
  return `${cleanPrefix}/${fy}/${seq}`;
}

export interface GstBreakdown {
  taxableValue: number;
  gstRatePct: number;
  cgstRatePct: number;
  sgstRatePct: number;
  cgstAmount: number;
  sgstAmount: number;
  totalWithGst: number;
}

export function calculateGstBreakdown(baseAmount: number, gstRatePct: number): GstBreakdown {
  const taxableValue = Math.max(0, Math.round(baseAmount));
  const rate = Math.max(0, Number(gstRatePct) || 0);
  if (rate <= 0) {
    return {
      taxableValue,
      gstRatePct: 0,
      cgstRatePct: 0,
      sgstRatePct: 0,
      cgstAmount: 0,
      sgstAmount: 0,
      totalWithGst: taxableValue,
    };
  }
  const halfRate = rate / 2;
  const totalGst = Math.round((taxableValue * rate) / 100);
  const cgstAmount = Math.floor(totalGst / 2);
  const sgstAmount = totalGst - cgstAmount;
  return {
    taxableValue,
    gstRatePct: rate,
    cgstRatePct: halfRate,
    sgstRatePct: halfRate,
    cgstAmount,
    sgstAmount,
    totalWithGst: taxableValue + cgstAmount + sgstAmount,
  };
}

export type PlanTier = Exclude<EntitlementPlanTier, 'FREE'>;

export const PLAN_LIMITS: Record<
  PlanTier,
  { label: string; maxProperties: number | null; maxBeds: number | null; priceInr: number }
> = {
  STARTER: FUTURE_PLAN_ENTITLEMENTS.STARTER,
  GROWTH: FUTURE_PLAN_ENTITLEMENTS.GROWTH,
  ENTERPRISE: FUTURE_PLAN_ENTITLEMENTS.ENTERPRISE,
};

export function checkPlanBedLimit(params: {
  planTier: string | null | undefined;
  currentBeds: number;
  bedsToAdd: number;
  enforceSubscriptionLimits?: boolean;
  subscription?: SubscriptionSnapshot | null;
  now?: Date;
}): {
  allowed: boolean;
  maxBeds: number | null;
  planLabel: string;
  message?: string;
  subscriptionBlocked?: boolean;
  subscriptionStatus?: SubscriptionStatus;
} {
  const enforce = params.enforceSubscriptionLimits ?? isSubscriptionsEnabled();
  const limits = getActiveEntitlement(params.planTier, enforce);
  if (enforce && params.subscription) {
    const access = resolveSubscriptionAccess(params.subscription, params.now);
    if (!access.accessAllowed) {
      return {
        allowed: false,
        maxBeds: limits.maxBeds,
        planLabel: limits.label,
        subscriptionBlocked: true,
        subscriptionStatus: access.status,
        message: 'Active subscription required to add beds.',
      };
    }
  }
  if (limits.maxBeds === null) {
    return { allowed: true, maxBeds: null, planLabel: limits.label };
  }
  if (params.currentBeds + params.bedsToAdd > limits.maxBeds) {
    return {
      allowed: false,
      maxBeds: limits.maxBeds,
      planLabel: limits.label,
      message: `${limits.label} plan allows up to ${limits.maxBeds} beds (currently ${params.currentBeds}).`,
    };
  }
  return { allowed: true, maxBeds: limits.maxBeds, planLabel: limits.label };
}

export function checkPlanPropertyLimit(params: {
  planTier: string | null | undefined;
  currentProperties: number;
  enforceSubscriptionLimits?: boolean;
  subscription?: SubscriptionSnapshot | null;
  customEntitlements?: Partial<Record<EntitlementPlanTier, Partial<PlanEntitlement>>> | Record<string, unknown> | null;
  now?: Date;
}): {
  allowed: boolean;
  maxProperties: number | null;
  planLabel: string;
  message?: string;
  subscriptionBlocked?: boolean;
  subscriptionStatus?: SubscriptionStatus;
} {
  const enforce = params.enforceSubscriptionLimits ?? isSubscriptionsEnabled();
  const limits = getActiveEntitlement(params.planTier, enforce, params.customEntitlements);
  if (enforce && params.subscription) {
    const access = resolveSubscriptionAccess(params.subscription, params.now);
    if (!access.accessAllowed) {
      return {
        allowed: false,
        maxProperties: limits.maxProperties,
        planLabel: limits.label,
        subscriptionBlocked: true,
        subscriptionStatus: access.status,
        message: 'Active subscription required to add properties.',
      };
    }
  }
  if (limits.maxProperties === null) {
    return { allowed: true, maxProperties: null, planLabel: limits.label };
  }
  if (params.currentProperties + 1 > limits.maxProperties) {
    return {
      allowed: false,
      maxProperties: limits.maxProperties,
      planLabel: limits.label,
      message: `${limits.label} plan allows up to ${limits.maxProperties} property(ies).`,
    };
  }
  return { allowed: true, maxProperties: limits.maxProperties, planLabel: limits.label };
}

export function checkPlanRoomLimit(params: {
  planTier: string | null | undefined;
  currentRooms: number;
  roomsToAdd?: number;
  enforceSubscriptionLimits?: boolean;
  subscription?: SubscriptionSnapshot | null;
  customEntitlements?: Partial<Record<EntitlementPlanTier, Partial<PlanEntitlement>>> | Record<string, unknown> | null;
  now?: Date;
}): {
  allowed: boolean;
  maxRooms: number | null;
  planLabel: string;
  message?: string;
  subscriptionBlocked?: boolean;
  subscriptionStatus?: SubscriptionStatus;
} {
  const enforce = params.enforceSubscriptionLimits ?? isSubscriptionsEnabled();
  const limits = getActiveEntitlement(params.planTier, enforce, params.customEntitlements);
  if (enforce && params.subscription) {
    const access = resolveSubscriptionAccess(params.subscription, params.now);
    if (!access.accessAllowed) {
      return {
        allowed: false,
        maxRooms: limits.maxRooms,
        planLabel: limits.label,
        subscriptionBlocked: true,
        subscriptionStatus: access.status,
        message: 'Active subscription required to add rooms.',
      };
    }
  }
  if (limits.maxRooms === null) {
    return { allowed: true, maxRooms: null, planLabel: limits.label };
  }
  const roomsToAdd = params.roomsToAdd ?? 1;
  if (params.currentRooms + roomsToAdd > limits.maxRooms) {
    return {
      allowed: false,
      maxRooms: limits.maxRooms,
      planLabel: limits.label,
      message: `${limits.label} plan allows up to ${limits.maxRooms} room(s) (currently ${params.currentRooms}).`,
    };
  }
  return { allowed: true, maxRooms: limits.maxRooms, planLabel: limits.label };
}

export function checkPlanManagerLimit(params: {
  planTier: string | null | undefined;
  currentManagers: number;
  managersToAdd?: number;
  enforceSubscriptionLimits?: boolean;
  subscription?: SubscriptionSnapshot | null;
  customEntitlements?: Partial<Record<EntitlementPlanTier, Partial<PlanEntitlement>>> | Record<string, unknown> | null;
  now?: Date;
}): {
  allowed: boolean;
  maxManagers: number | null;
  planLabel: string;
  message?: string;
  subscriptionBlocked?: boolean;
  subscriptionStatus?: SubscriptionStatus;
} {
  const enforce = params.enforceSubscriptionLimits ?? isSubscriptionsEnabled();
  const limits = getActiveEntitlement(params.planTier, enforce, params.customEntitlements);
  if (enforce && params.subscription) {
    const access = resolveSubscriptionAccess(params.subscription, params.now);
    if (!access.accessAllowed) {
      return {
        allowed: false,
        maxManagers: limits.maxManagers,
        planLabel: limits.label,
        subscriptionBlocked: true,
        subscriptionStatus: access.status,
        message: 'Active subscription required to invite managers.',
      };
    }
  }
  if (limits.maxManagers === null) {
    return { allowed: true, maxManagers: null, planLabel: limits.label };
  }
  const managersToAdd = params.managersToAdd ?? 1;
  if (params.currentManagers + managersToAdd > limits.maxManagers) {
    return {
      allowed: false,
      maxManagers: limits.maxManagers,
      planLabel: limits.label,
      message: `${limits.label} plan allows up to ${limits.maxManagers} manager(s) (currently ${params.currentManagers}).`,
    };
  }
  return { allowed: true, maxManagers: limits.maxManagers, planLabel: limits.label };
}

export function checkPlanTenantLimit(params: {
  planTier: string | null | undefined;
  currentTenants: number;
  tenantsToAdd?: number;
  enforceSubscriptionLimits?: boolean;
  subscription?: SubscriptionSnapshot | null;
  customEntitlements?: Partial<Record<EntitlementPlanTier, Partial<PlanEntitlement>>> | Record<string, unknown> | null;
  now?: Date;
}): {
  allowed: boolean;
  maxTenants: number | null;
  planLabel: string;
  message?: string;
  subscriptionBlocked?: boolean;
  subscriptionStatus?: SubscriptionStatus;
} {
  const enforce = params.enforceSubscriptionLimits ?? isSubscriptionsEnabled();
  const limits = getActiveEntitlement(params.planTier, enforce, params.customEntitlements);
  if (enforce && params.subscription) {
    const access = resolveSubscriptionAccess(params.subscription, params.now);
    if (!access.accessAllowed) {
      return {
        allowed: false,
        maxTenants: limits.maxTenants,
        planLabel: limits.label,
        subscriptionBlocked: true,
        subscriptionStatus: access.status,
        message: 'Active subscription required to admit residents.',
      };
    }
  }
  if (limits.maxTenants === null) {
    return { allowed: true, maxTenants: null, planLabel: limits.label };
  }
  const tenantsToAdd = params.tenantsToAdd ?? 1;
  if (params.currentTenants + tenantsToAdd > limits.maxTenants) {
    return {
      allowed: false,
      maxTenants: limits.maxTenants,
      planLabel: limits.label,
      message: `${limits.label} plan allows up to ${limits.maxTenants} active resident(s) (currently ${params.currentTenants}).`,
    };
  }
  return { allowed: true, maxTenants: limits.maxTenants, planLabel: limits.label };
}

export function checkPlanStorageLimit(params: {
  planTier: string | null | undefined;
  currentStorageBytes: number;
  bytesToAdd: number;
  enforceSubscriptionLimits?: boolean;
  subscription?: SubscriptionSnapshot | null;
  customEntitlements?: Partial<Record<EntitlementPlanTier, Partial<PlanEntitlement>>> | Record<string, unknown> | null;
  now?: Date;
}): {
  allowed: boolean;
  maxStorageBytes: number | null;
  planLabel: string;
  message?: string;
  subscriptionBlocked?: boolean;
  subscriptionStatus?: SubscriptionStatus;
} {
  const enforce = params.enforceSubscriptionLimits ?? isSubscriptionsEnabled();
  const limits = getActiveEntitlement(params.planTier, enforce, params.customEntitlements);
  if (enforce && params.subscription) {
    const access = resolveSubscriptionAccess(params.subscription, params.now);
    if (!access.accessAllowed) {
      return {
        allowed: false,
        maxStorageBytes: limits.maxStorageBytes,
        planLabel: limits.label,
        subscriptionBlocked: true,
        subscriptionStatus: access.status,
        message: 'Active subscription required to upload files.',
      };
    }
  }
  if (limits.maxStorageBytes === null) {
    return { allowed: true, maxStorageBytes: null, planLabel: limits.label };
  }
  if (params.currentStorageBytes + Math.max(0, params.bytesToAdd) > limits.maxStorageBytes) {
    return {
      allowed: false,
      maxStorageBytes: limits.maxStorageBytes,
      planLabel: limits.label,
      message: `${limits.label} plan storage quota (${limits.maxStorageBytes} bytes) exceeded.`,
    };
  }
  return { allowed: true, maxStorageBytes: limits.maxStorageBytes, planLabel: limits.label };
}

export function checkPlanFeatureAccess(params: {
  feature: FeatureKey;
  planTier: string | null | undefined;
  enforceSubscriptionLimits?: boolean;
  subscription?: SubscriptionSnapshot | null;
  customEntitlements?: Partial<Record<EntitlementPlanTier, Partial<PlanEntitlement>>> | Record<string, unknown> | null;
  now?: Date;
}): {
  allowed: boolean;
  feature: FeatureKey;
  planLabel: string;
  message?: string;
  subscriptionBlocked?: boolean;
  subscriptionStatus?: SubscriptionStatus;
} {
  const enforce = params.enforceSubscriptionLimits ?? isSubscriptionsEnabled();
  const limits = getActiveEntitlement(params.planTier, enforce, params.customEntitlements);
  if (!enforce) {
    return { allowed: true, feature: params.feature, planLabel: limits.label };
  }
  if (params.subscription) {
    const access = resolveSubscriptionAccess(params.subscription, params.now);
    if (!access.accessAllowed) {
      return {
        allowed: false,
        feature: params.feature,
        planLabel: limits.label,
        subscriptionBlocked: true,
        subscriptionStatus: access.status,
        message: 'Active subscription required to use this feature.',
      };
    }
  }
  if (!isFeatureAvailable(params.feature, params.planTier, enforce, params.customEntitlements)) {
    return {
      allowed: false,
      feature: params.feature,
      planLabel: limits.label,
      message: `${limits.label} plan does not include the "${params.feature}" feature.`,
    };
  }
  return { allowed: true, feature: params.feature, planLabel: limits.label };
}

export function validateMaskedIdNumber(idType: string, idNumberMasked: string): { valid: boolean; message?: string } {
  const trimmed = idNumberMasked.trim();
  if (trimmed.length < 4) {
    return { valid: false, message: 'ID number must be at least 4 characters.' };
  }
  if (idType === 'Aadhaar') {
    const cleaned = trimmed.replace(/[\s-]/g, '');
    if (/^\d{12}$/.test(cleaned)) {
      return {
        valid: false,
        message:
          'For UIDAI compliance, mask the first 8 digits of Aadhaar (e.g., XXXX-XXXX-1234). Never store full 12-digit Aadhaar numbers.',
      };
    }
    if (!/^[xX*]{4}[- ]?[xX*]{4}[- ]?\d{4}$/.test(trimmed) && !/^[xX*]{8}\d{4}$/.test(cleaned)) {
      return {
        valid: false,
        message: 'Enter Aadhaar in masked format XXXX-XXXX-1234 (showing only the last 4 digits).',
      };
    }
  }
  return { valid: true };
}

export function normalizePaymentReference(reference: string | null | undefined): string {
  return (reference ?? '').trim().replace(/\s+/g, '').toUpperCase();
}

export function canonicalizeUtrReference(reference: string | null | undefined): string {
  return (reference ?? '').trim().replace(/[\s_-]+/g, '').toUpperCase();
}

const KNOWN_BOGUS_UTR_PATTERNS = new Set([
  'TESTUTR',
  'FAKEUTR',
  'DUMMYUTR',
  'SAMPLEUTR',
]);

export function validateUpiTransactionReference(reference: string | null | undefined): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const normalized = normalizePaymentReference(reference);
  const canonical = canonicalizeUtrReference(reference);
  if (!canonical || canonical.length < 6) {
    return {
      valid: false,
      normalized,
      error: 'Enter a valid UTR / UPI transaction reference (at least 6 characters).',
    };
  }
  if (canonical.length > 40 || !/^[A-Z0-9]+$/.test(canonical)) {
    return {
      valid: false,
      normalized,
      error: 'UTR / UPI transaction reference may only contain letters, numbers, and hyphens.',
    };
  }
  if (/^\d+$/.test(canonical) && canonical.length !== 12) {
    return {
      valid: false,
      normalized,
      error: 'Enter the exact 12-digit UPI UTR number.',
    };
  }
  if (/^(.)\1+$/.test(canonical) || KNOWN_BOGUS_UTR_PATTERNS.has(canonical)) {
    return {
      valid: false,
      normalized,
      error: 'Enter your genuine 12-digit bank/UPI UTR reference number from the payment receipt.',
    };
  }
  return { valid: true, normalized };
}

export function normalizePaymentScreenshotRef(screenshotUrl: string | null | undefined): string | null {
  const trimmed = (screenshotUrl ?? '').trim();
  if (!trimmed) return null;
  const fileMatch = /^\/api\/files\/([1-9]\d*)(?:\?.*)?$/i.exec(trimmed);
  if (fileMatch) {
    return `/api/files/${fileMatch[1]}`;
  }
  return trimmed;
}

const MONTH_SHORT_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export function formatYearMonth(year: number, month: number): string {
  return `${year}-${pad2(month)}`;
}

export function formatYearMonthLabel(ym: string): string {
  const parsed = parseYearMonth(ym);
  if (!parsed) return ym;
  return `${MONTH_SHORT_LABELS[parsed.month - 1]} ${parsed.year}`;
}

export function parseYearMonth(ym: string | null | undefined): { year: number; month: number } | null {
  if (!ym || !/^\d{4}-(0[1-9]|1[0-2])$/.test(ym.trim())) return null;
  const [yStr, mStr] = ym.trim().split('-');
  return { year: Number(yStr), month: Number(mStr) };
}

export function compareYearMonth(a: string, b: string): number {
  return a.localeCompare(b);
}

export function addMonthsToYearMonth(ym: string, deltaMonths: number): string {
  const parsed = parseYearMonth(ym);
  if (!parsed) return ym;
  const d = new Date(Date.UTC(parsed.year, parsed.month - 1 + deltaMonths, 1));
  return formatYearMonth(d.getUTCFullYear(), d.getUTCMonth() + 1);
}

export function listYearMonthsRange(startYm: string, endYm: string, maxMonths = 120): string[] {
  const start = parseYearMonth(startYm);
  const end = parseYearMonth(endYm);
  if (!start || !end || compareYearMonth(startYm, endYm) > 0) return [];
  const results: string[] = [];
  let cursor = formatYearMonth(start.year, start.month);
  const endKey = formatYearMonth(end.year, end.month);
  while (compareYearMonth(cursor, endKey) <= 0 && results.length < maxMonths) {
    results.push(cursor);
    cursor = addMonthsToYearMonth(cursor, 1);
  }
  return results;
}

export function getMonthDueDateYmd(year: number, month: number, billingDay = 5): string {
  const maxDay = getDaysInMonth(year, month);
  const clampedDay = Math.min(maxDay, Math.max(1, Math.round(billingDay || 5)));
  return `${year}-${pad2(month)}-${pad2(clampedDay)}`;
}

export interface ResidentInvoiceDueInput {
  id: number;
  invoiceNumber: string;
  periodYear: number;
  periodMonth: number;
  periodLabel?: string;
  amount: number;
  paidAmount: number;
  balanceDue: number;
  status: string;
  dueDate: string;
  source?: string | null;
  isHistoricalImport?: boolean | null;
  originalRentAmount?: number | null;
  notes?: string | null;
}

export interface PastDueItemSummary {
  invoiceId: number;
  invoiceNumber: string;
  periodMonth: string;
  periodLabel: string;
  balanceDue: number;
  amount: number;
  paidAmount: number;
  originalRentAmount: number | null;
  status: string;
  dueDate: string;
  source: string;
  isHistoricalImport: boolean;
  isLegacyOpeningBalance: boolean;
  note: string | null;
}

export interface ResidentDueBreakdown {
  currentMonthYm: string;
  currentMonthLabel: string;
  currentMonthDue: number;
  currentMonthStatus: 'PAID' | 'PENDING' | 'PARTIAL' | 'OVERDUE' | 'UNPAID' | 'NO_INVOICE';
  currentMonthDueDate: string | null;
  currentMonthInvoiceId: number | null;
  currentMonthNote?: string | null;
  currentMonthIsOpening?: boolean;
  pastMonthsDue: number;
  pastMonthsCount: number;
  pastDuesBreakdown: PastDueItemSummary[];
  totalDue: number;
}

export interface ResidentDueContext {
  status?: string | null;
  joinDate?: string | null;
  billingMode?: string | null;
  billingDay?: number | null;
  asOfDate?: string | null;
}

export function computeResidentDueBreakdown(
  invoices: ReadonlyArray<ResidentInvoiceDueInput>,
  currentYm: string,
  context?: ResidentDueContext
): ResidentDueBreakdown {
  const currentInvoices: ResidentInvoiceDueInput[] = [];
  const pastDuesBreakdown: PastDueItemSummary[] = [];

  const hasNonOpeningCurrent = invoices.some((inv) => {
    const invYm = formatYearMonth(inv.periodYear, inv.periodMonth);
    const source = inv.source ?? 'NORMAL';
    return source !== 'OPENING_BALANCE' && invYm === currentYm;
  });

  for (const inv of invoices) {
    const invYm = formatYearMonth(inv.periodYear, inv.periodMonth);
    const source = inv.source ?? 'NORMAL';
    const isLegacyOpening = source === 'OPENING_BALANCE';

    // If an OPENING_BALANCE row sits in currentYm (e.g., old logbook setup for Jan 2027)
    // and there is no separate regular invoice for currentYm, show it under Current Month
    // instead of contradicting billing coverage with "Jan: Not billed".
    if (isLegacyOpening && !hasNonOpeningCurrent && compareYearMonth(invYm, currentYm) >= 0) {
      currentInvoices.push(inv);
      continue;
    }

    if (isLegacyOpening || compareYearMonth(invYm, currentYm) < 0) {
      if (inv.balanceDue > 0) {
        pastDuesBreakdown.push({
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          periodMonth: invYm,
          periodLabel: inv.periodLabel || formatYearMonthLabel(invYm),
          balanceDue: inv.balanceDue,
          amount: inv.amount,
          paidAmount: inv.paidAmount,
          originalRentAmount: inv.originalRentAmount ?? null,
          status: inv.status,
          dueDate: inv.dueDate,
          source,
          isHistoricalImport: Boolean(inv.isHistoricalImport) || source === 'HISTORICAL_ARREAR',
          isLegacyOpeningBalance: isLegacyOpening,
          note: inv.notes ?? null,
        });
      }
    } else if (invYm === currentYm) {
      currentInvoices.push(inv);
    }
  }

  pastDuesBreakdown.sort((a, b) => {
    const ymDiff = compareYearMonth(a.periodMonth, b.periodMonth);
    return ymDiff !== 0 ? ymDiff : a.invoiceId - b.invoiceId;
  });

  const currentMonthDue = currentInvoices.reduce((s, i) => s + Math.max(0, i.balanceDue), 0);
  const pastMonthsDue = pastDuesBreakdown.reduce((s, i) => s + Math.max(0, i.balanceDue), 0);

  let currentMonthStatus: ResidentDueBreakdown['currentMonthStatus'] = 'NO_INVOICE';
  let currentMonthNote: string | null = null;
  const currentMonthIsOpening =
    currentInvoices.length > 0 && currentInvoices.every((i) => (i.source ?? 'NORMAL') === 'OPENING_BALANCE');

  if (currentInvoices.length > 0) {
    if (currentMonthDue <= 0) {
      currentMonthStatus = 'PAID';
    } else if (currentInvoices.some((i) => String(i.status).toUpperCase() === 'OVERDUE')) {
      currentMonthStatus = 'OVERDUE';
    } else if (
      currentInvoices.some(
        (i) => String(i.status).toUpperCase() === 'PARTIAL' || (i.paidAmount > 0 && i.balanceDue > 0)
      )
    ) {
      currentMonthStatus = 'PARTIAL';
    } else if (currentInvoices.some((i) => String(i.status).toUpperCase() === 'PENDING')) {
      currentMonthStatus = 'PENDING';
    } else {
      currentMonthStatus = 'UNPAID';
    }
  } else if (context?.status === 'LEFT') {
    currentMonthNote = 'Moved out';
  } else if (context?.billingMode === 'JOIN_DATE' && context.joinDate) {
    const parsedCur = parseYearMonth(currentYm);
    const parsedJoin = parseYMD(context.joinDate);
    if (parsedCur && parsedJoin) {
      const daysInCur = getDaysInMonth(parsedCur.year, parsedCur.month);
      const triggerDay = Math.min(daysInCur, parsedJoin.day);
      const asOf = context.asOfDate || formatYearMonth(parsedCur.year, parsedCur.month) + '-01';
      const asOfDay = Number(asOf.slice(8, 10)) || 1;
      if (asOf.slice(0, 7) === currentYm && asOfDay < triggerDay) {
        const shortMo = MONTH_SHORT_LABELS[parsedCur.month - 1] || currentYm;
        currentMonthNote = `Bills ${shortMo} ${triggerDay}`;
      }
    }
  }

  const primaryCurrent =
    currentInvoices.find((i) => i.balanceDue > 0) ?? currentInvoices[0] ?? null;

  return {
    currentMonthYm: currentYm,
    currentMonthLabel: formatYearMonthLabel(currentYm),
    currentMonthDue,
    currentMonthStatus,
    currentMonthDueDate: primaryCurrent?.dueDate ?? null,
    currentMonthInvoiceId: primaryCurrent?.id ?? null,
    currentMonthNote,
    currentMonthIsOpening,
    pastMonthsDue,
    pastMonthsCount: pastDuesBreakdown.length,
    pastDuesBreakdown,
    totalDue: currentMonthDue + pastMonthsDue,
  };
}

export interface FifoAllocationLine {
  invoiceId: number;
  invoiceNumber: string;
  periodMonth: string;
  periodLabel: string;
  previousBalance: number;
  appliedAmount: number;
  remainingAfter: number;
}

export function planFifoPaymentAllocations(
  openInvoices: ReadonlyArray<{
    id: number;
    invoiceNumber: string;
    periodYear: number;
    periodMonth: number;
    balanceDue: number;
  }>,
  paymentAmount: number
): {
  allocations: FifoAllocationLine[];
  totalAllocated: number;
  unappliedRemainder: number;
} {
  const sorted = [...openInvoices]
    .filter((i) => i.balanceDue > 0)
    .sort((a, b) => a.periodYear - b.periodYear || a.periodMonth - b.periodMonth || a.id - b.id);

  let remainingPayment = Math.max(0, Math.round(paymentAmount));
  const allocations: FifoAllocationLine[] = [];

  for (const inv of sorted) {
    if (remainingPayment <= 0) break;
    const applied = Math.min(inv.balanceDue, remainingPayment);
    const periodMonth = formatYearMonth(inv.periodYear, inv.periodMonth);
    allocations.push({
      invoiceId: inv.id,
      invoiceNumber: inv.invoiceNumber,
      periodMonth,
      periodLabel: formatYearMonthLabel(periodMonth),
      previousBalance: inv.balanceDue,
      appliedAmount: applied,
      remainingAfter: inv.balanceDue - applied,
    });
    remainingPayment -= applied;
  }

  return {
    allocations,
    totalAllocated: allocations.reduce((s, a) => s + a.appliedAmount, 0),
    unappliedRemainder: remainingPayment,
  };
}

