import { db, schema } from '../db/index.ts';
import type { AuthUser } from '../middleware/auth.ts';
import { logServerError } from './safeLogger.ts';

export type AuditModule =
  | 'HOSTEL'
  | 'ROOM'
  | 'STUDENT'
  | 'RENT'
  | 'PAYMENT'
  | 'EXPENSE'
  | 'COMPLAINT'
  | 'STAFF'
  | 'SECURITY'
  | 'NOTICE'
  | 'LOGBOOK'
  | 'SUBSCRIPTION'
  | 'SYSTEM';

export type AuditEventCategory =
  | 'CREATE'
  | 'UPDATE'
  | 'DELETE'
  | 'STATUS_CHANGE'
  | 'FINANCIAL'
  | 'SECURITY'
  | 'MANUAL_NOTE'
  | 'SYSTEM';

export interface AuditTxExecutor {
  insert: (table: typeof schema.auditLogs) => {
    values: (values: typeof schema.auditLogs.$inferInsert) => Promise<unknown>;
  };
}

export interface RecordAuditTxParams {
  organizationId: number;
  propertyId?: number | null;
  actorUserId?: number | null;
  actorName: string;
  actorRole: string;
  action: string;
  module?: AuditModule;
  eventCategory?: AuditEventCategory;
  entityType: string;
  entityId: string | number;
  description?: string | null;
  previousValue?: Record<string, unknown> | null;
  newValue?: Record<string, unknown> | null;
  correlationId?: string | null;
  idempotencyKey?: string | null;
  metadata?: Record<string, unknown>;
}

const SENSITIVE_KEY_EXACT = new Set([
  'otp',
  'otphash',
  'otpcode',
  'otpcodehash',
  'secret',
  'password',
  'passwordhash',
  'authorization',
  'cookie',
  'setcookie',
  'apikey',
  'privatekey',
  'accesskey',
  'credential',
  'credentials',
  'sessionid',
  'sessionsecret',
]);

const PII_KEY_EXACT = new Set([
  'email',
  'newemail',
  'targetemail',
  'replacementemail',
  'owneremail',
  'phone',
  'newphone',
  'mobile',
  'address',
  'permanentaddress',
  'upiid',
  'gstin',
  'pan',
  'aadhaar',
  'bankdetails',
  'accountnumber',
  'ifsc',
  'reference',
  'storagekey',
  'filename',
  'name',
  'ownername',
  'emergencycontactname',
  'emergencycontactphone',
  'idnumbermasked',
  'iddocumenturl',
  'screenshoturl',
]);

const DANGEROUS_PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const AUDIT_METADATA_ALLOWLIST: Readonly<Record<string, ReadonlySet<string>>> = {
  // Coupons
  COUPON_CREATED: new Set(['code', 'discountType', 'discountValue', 'maxDiscountCapPaise', 'requestId']),
  COUPON_UPDATED: new Set(['code', 'isActive', 'requestId']),
  COUPON_RETIRED: new Set(['code', 'reason', 'requestId']),
  COUPON_ASSIGNED_TO_ORGANIZATION: new Set(['code', 'targetOrganizationId', 'requestId']),
  COUPON_REMOVED_FROM_ORGANIZATION: new Set(['code', 'targetOrganizationId', 'requestId']),
  COUPON_REDEEMED: new Set([
    'couponId',
    'code',
    'subscriptionId',
    'subscriptionInvoiceId',
    'discountAppliedPaise',
    'subtotalBeforeDiscountPaise',
    'idempotencyKey',
    'requestId',
  ]),

  // Expenses
  EXPENSE_RECORDED: new Set(['propertyId', 'category', 'amount', 'expenseDate']),
  EXPENSE_CORRECTED: new Set(['adjustmentId', 'amountDelta', 'targetAmount', 'reason']),
  EXPENSE_REVERSED: new Set(['adjustmentId', 'amountDelta', 'targetAmount', 'reason']),

  // Notification Wallet & Pricing & Reconciliation
  NOTIFICATION_WALLET_RECHARGE_CONFIRMED: new Set([
    'merchantOrderId',
    'provider',
    'providerOrderId',
    'providerPaymentId',
    'amountPaise',
    'walletTransactionId',
  ]),
  NOTIFICATION_WALLET_RECHARGE_REFUNDED: new Set([
    'providerRefundId',
    'amountPaise',
    'walletTransactionId',
  ]),
  NOTIFICATION_WALLET_REFUND_FAILED_RELEASED: new Set([
    'providerRefundId',
    'amountPaise',
    'releaseTransactionId',
  ]),
  NOTIFICATION_WALLET_REFUND_REQUESTED: new Set(['amountPaise', 'reason', 'idempotencyKey']),
  NOTIFICATION_WALLET_ADJUSTED: new Set([
    'direction',
    'amountPaise',
    'reason',
    'idempotencyKey',
    'transactionId',
  ]),
  NOTIFICATION_PRICING_CREATED: new Set([
    'organizationId',
    'provider',
    'channel',
    'messageCategory',
    'fundingSource',
    'unitCostPaise',
    'customerChargePaise',
    'effectiveFrom',
    'reason',
  ]),
  NOTIFICATION_PRICING_ACTIVATED: new Set([
    'organizationId',
    'provider',
    'channel',
    'messageCategory',
    'reason',
  ]),
  NOTIFICATION_PRICING_DEACTIVATED: new Set([
    'organizationId',
    'provider',
    'channel',
    'messageCategory',
    'reason',
  ]),
  NOTIFICATION_RECONCILIATION_APPLIED: new Set([
    'action',
    'reason',
    'idempotencyKey',
    'outboxId',
    'reservationId',
    'usageLedgerId',
    'walletTransactionId',
    'before',
    'after',
    'result',
  ]),

  // Platform Settings & Pricing
  PLATFORM_SETTINGS_PUBLISHED: new Set([
    'versionNumber',
    'previousVersionNumber',
    'trialDurationDays',
    'gracePeriodDays',
    'defaultBillingPeriod',
    'commercialRuleConfirmed',
    'introEligibilityUnit',
    'introEligibilityThreshold',
    'paymentRetryMaxAttempts',
    'paymentRetryBackoffHours',
    'expiryBehavior',
    'suspensionPolicy',
    'walletLowBalanceThresholdPaise',
    'walletInsufficientBalancePolicy',
    'effectiveFrom',
    'isActive',
    'reason',
    'requestId',
  ]),
  PRICING_VERSION_DRAFT_CREATED: new Set(['revision', 'after', 'requestId']),
  PRICING_VERSION_DRAFT_UPDATED: new Set(['revision', 'previousRevision', 'before', 'after', 'requestId']),
  PRICING_VERSION_PUBLISHED: new Set([
    'previousStatus',
    'newStatus',
    'offer',
    'revision',
    'effectiveFrom',
    'publishedAt',
    'challengeId',
    'requestId',
  ]),
  PRICING_VERSION_RETIRED: new Set([
    'previousStatus',
    'newStatus',
    'offer',
    'revision',
    'effectiveFrom',
    'retiredAt',
    'challengeId',
    'requestId',
  ]),
  PRICING_RULE_DRAFT_CREATED: new Set(['revision', 'scope', 'commercialRuleConfirmed', 'requestId']),
  PRICING_RULE_DRAFT_UPDATED: new Set(['previousRevision', 'revision', 'requestId']),
  PRICING_RULE_PUBLISHED: new Set(['revision', 'challengeId', 'requestId']),
  PRICING_RULE_RETIRED: new Set(['revision', 'reason', 'requestId']),
  PRICING_RULE_ASSIGNED_TO_ORGANIZATION: new Set([
    'targetOrganizationId',
    'ruleId',
    'assignmentType',
    'reason',
    'requestId',
  ]),
  PRICING_RULE_ASSIGNMENT_REVOKED: new Set(['ruleId', 'deactivatedCount', 'reason', 'requestId']),

  // Account, Auth & Invitations
  ACCOUNT_PROFILE_UPDATED: new Set<string>(),
  PASSWORD_SET: new Set<string>(),
  PASSWORD_CHANGED: new Set<string>(),
  PASSWORD_RESET: new Set<string>(),
  ADMIN_PASSWORD_RESET: new Set(['targetRole']),
  EMAIL_CHANGED: new Set(['method']),
  PHONE_CHANGED: new Set(['method']),
  OTHER_SESSIONS_REVOKED: new Set<string>(),
  ALL_SESSIONS_REVOKED: new Set<string>(),
  TENANT_OTP_VERIFIED: new Set<string>(),
  RENT_REMINDER_CONSENT_UPDATED: new Set(['email', 'whatsapp']),
  WHATSAPP_OPT_OUT_RECEIVED: new Set(['keyword', 'matchedTenantCount', 'channel']),
  INVITATION_REPLACED: new Set(['role', 'replacedInvitationId']),
  INVITATION_CREATED: new Set(['role', 'tenantId']),
  INVITATION_EXPIRED: new Set(['role']),
  INVITATION_ACCEPTED: new Set(['role', 'tenantId']),
  INVITATION_REVOKED: new Set(['role', 'reason']),

  // Hostel Operations, Billing, Files & Properties
  INVOICES_GENERATED: new Set(['propertyId', 'createdCount', 'updatedOverdueCount', 'billingPeriod']),
  CRON_DAILY_BILLING: new Set(['propertyId', 'createdCount', 'updatedOverdueCount', 'asOfDate']),
  RENT_MARKED_OVERDUE: new Set(['propertyId', 'updatedOverdueCount', 'asOfDate']),
  PAYMENT_RECORDED: new Set(['propertyId', 'invoiceId', 'amount', 'method', 'isPartialPayment', 'remainingBalance']),
  PAYMENT_SUBMITTED: new Set(['propertyId', 'invoiceId', 'amount', 'method', 'hasReference']),
  UPI_PAYMENT_APPROVED: new Set(['propertyId', 'invoiceId', 'amount', 'method', 'hasReference', 'isPartialPayment']),
  UPI_PAYMENT_REJECTED: new Set(['propertyId', 'invoiceId', 'amount', 'method', 'hasReference']),
  PAYMENT_REVERSED: new Set(['propertyId', 'originalPaymentId', 'invoiceId', 'amount', 'reason']),
  PAYMENT_RECEIPT_RETRY_REQUESTED: new Set(['propertyId', 'invoiceId', 'paymentId']),
  FILE_DELETED: new Set(['category', 'isPrivate', 'propertyId']),
  COMPLAINT_CREATED: new Set(['propertyId', 'category', 'priority', 'tenantId']),
  COMPLAINT_UPDATED: new Set(['propertyId', 'status', 'priority', 'assignedToUserId']),
  COMPLAINT_ASSIGNED: new Set(['propertyId', 'assignedToUserId', 'status']),
  COMPLAINT_STATUS_CHANGED: new Set(['propertyId', 'status', 'priority']),
  COMPLAINT_RESOLVED: new Set(['propertyId', 'status', 'priority']),
  COMPLAINT_REOPENED: new Set(['propertyId', 'status', 'priority']),
  COMPLAINT_COMMENT_ADDED: new Set(['propertyId', 'complaintId']),
  NOTICE_PUBLISHED: new Set(['propertyId', 'pinned']),
  NOTICE_UPDATED: new Set(['propertyId', 'pinned']),
  NOTICE_ARCHIVED: new Set(['propertyId']),
  ORG_SETTINGS_UPDATED: new Set(['upiUpdated', 'gstinUpdated', 'lateFeePerDay', 'gstRatePct', 'changedFields']),
  ORGANIZATION_DETAILS_UPDATED: new Set(['changedFields']),
  OWNER_ACCOUNT_ACTIVATED: new Set(['reason', 'revokedSessions']),
  OWNER_ACCOUNT_DEACTIVATED: new Set(['reason', 'revokedSessions']),
  PROPERTY_CREATED: new Set(['propertyId', 'city', 'genderType']),
  PROPERTY_UPDATED: new Set(['propertyId', 'changedFields', 'isPublic']),
  PROPERTY_DELETED: new Set(['propertyId']),
  ARCHIVED_PROPERTY_CREATED: new Set(['propertyId', 'city']),
  PROPERTY_ARCHIVED: new Set(['propertyId']),
  PROPERTY_RESTORED: new Set(['propertyId']),
  FLOOR_CREATED: new Set(['propertyId', 'floorNumber', 'floorName']),
  ROOM_CREATED: new Set(['propertyId', 'floorId', 'roomNumber', 'roomType', 'bedCount', 'rentPerBed']),
  ROOM_UPDATED: new Set(['propertyId', 'roomNumber', 'roomType', 'rentPerBed', 'changedFields']),
  ROOM_CAPACITY_CHANGED: new Set(['propertyId', 'roomNumber', 'previousCapacity', 'newCapacity', 'addedCount']),
  BED_ADDED: new Set(['propertyId', 'roomNumber', 'addedCount', 'newCapacity']),
  BED_STATUS_UPDATED: new Set(['propertyId', 'roomId', 'bedLabel', 'previousStatus', 'newStatus']),
  LOGBOOK_SETUP_ACTIVATED: new Set(['propertyId', 'mode', 'tenantsImportedCount', 'paymentsImportedCount']),
  LOGBOOK_ENTRY_CREATED: new Set(['propertyId', 'entryDate', 'shift', 'category', 'tenantId', 'correctsEntryId']),
  LOGBOOK_ENTRY_VOIDED: new Set(['propertyId', 'entryDate', 'category', 'reason']),
  STUDENT_MOVE_OUT_REQUESTED: new Set(['propertyId', 'requestId', 'requestedLeaveDate']),
  TENANT_ONBOARDED: new Set([
    'propertyId',
    'bedId',
    'bedLabel',
    'invoiceId',
    'invoiceStatus',
    'initialPaidAmount',
    'admissionType',
    'bookBillingOption',
    'idempotencyKey',
  ]),
  TENANT_UPDATED: new Set(['propertyId', 'changedFields']),
  TENANT_ACCOUNT_UNLINKED: new Set(['propertyId']),
  SELF_REGISTRATION_UPDATED: new Set(['propertyId', 'selfRegistrationEnabled', 'codeRotated']),
  REGISTRATION_APPROVED: new Set(['propertyId', 'tenantId', 'bedId', 'loginType', 'bulk']),
  REGISTRATION_REJECTED: new Set(['propertyId']),
  TENANT_KYC_STATUS_UPDATED: new Set(['propertyId', 'kycVerifiedStatus']),
  TENANT_TRANSFERRED: new Set([
    'propertyId',
    'fromPropertyId',
    'fromBedId',
    'toPropertyId',
    'toBedId',
    'monthlyRentUpdated',
    'invoiceAndPaymentRecordsReassigned',
  ]),
  TENANT_BEDS_SWAPPED: new Set([
    'propertyId',
    'tenantAId',
    'tenantBId',
    'fromBedId',
    'toBedId',
    'fromPropertyId',
    'toPropertyId',
    'rentSynced',
  ]),
  ROOM_BEDS_REARRANGED: new Set(['propertyId', 'roomId', 'roomNumber', 'movedCount']),
  TENANT_MOVED_OUT: new Set(['propertyId', 'leaveDate', 'netRefundable', 'depositStatus']),
  HISTORICAL_STAY_CREATED: new Set(['propertyId', 'joinDate', 'leaveDate', 'paymentsCount']),
  HISTORICAL_STAY_UPDATED: new Set(['propertyId', 'changedFields']),
  ADMIN_DIRECTORY_HOSTEL_CREATED: new Set(['propertyId', 'listingOrigin', 'ownerClaimStatus', 'isPublic', 'locality', 'city']),
  ADMIN_DIRECTORY_HOSTEL_UPDATED: new Set(['propertyId', 'changedFields', 'isPublic']),
  ADMIN_DIRECTORY_HOSTEL_DELETED: new Set(['propertyId']),
  ADMIN_DIRECTORY_BULK_IMPORTED: new Set(['insertedCount', 'defaultCity', 'defaultLocality']),
  DIRECTORY_HANDOVER_INVITE_SENT: new Set(['propertyId', 'accountTier', 'claimId']),
  ADMIN_REVIEW_MODERATED: new Set(['propertyId', 'action']),
  ACCOUNT_TIER_UPGRADED: new Set(['fromTier', 'toTier']),
  ACCOUNT_DELETE_OTP_REQUESTED: new Set<string>(),
  ACCOUNT_DELETED: new Set(['role']),
  SUBSCRIPTION_PAYMENT_CANCELLED: new Set(['provider', 'providerOrderId', 'requestId']),
  SEED_INITIALIZED: new Set(['propertiesCount', 'tenantsCount', 'samplePendingInvoiceId']),
  PLATFORM_ADMIN_BOOTSTRAPPED: new Set<string>(),

  // Subscriptions & Subscription Billing
  SUBSCRIPTION_TRIAL_STARTED: new Set([
    'fromStatus',
    'toStatus',
    'activationEvent',
    'trialDurationDays',
    'trialStartedAt',
    'trialEndsAt',
    'requestId',
  ]),
  SUBSCRIPTION_TRIAL_EXTENDED: new Set([
    'fromStatus',
    'toStatus',
    'previousTrialEndsAt',
    'newTrialEndsAt',
    'reason',
    'requestId',
  ]),
  SUBSCRIPTION_TRIAL_EXPIRED: new Set(['fromStatus', 'toStatus', 'trialEndsAt', 'requestId']),
  SUBSCRIPTION_ACTIVATED: new Set([
    'fromStatus',
    'toStatus',
    'planTier',
    'billingPeriod',
    'renewalAt',
    'reason',
    'requestId',
  ]),
  SUBSCRIPTION_PLAN_CHANGED: new Set([
    'previousPlanTier',
    'newPlanTier',
    'changeDirection',
    'reason',
    'requestId',
  ]),
  SUBSCRIPTION_RENEWED: new Set([
    'fromStatus',
    'toStatus',
    'billingPeriod',
    'renewalAt',
    'reason',
    'requestId',
  ]),
  SUBSCRIPTION_MARKED_PAST_DUE: new Set([
    'fromStatus',
    'toStatus',
    'gracePeriodDays',
    'graceEndsAt',
    'reason',
    'requestId',
  ]),
  SUBSCRIPTION_SUSPENDED: new Set(['fromStatus', 'toStatus', 'reason', 'requestId']),
  SUBSCRIPTION_REACTIVATED: new Set(['fromStatus', 'toStatus', 'reason', 'requestId']),
  SUBSCRIPTION_CANCELLED: new Set(['fromStatus', 'toStatus', 'reason', 'requestId']),
  SUBSCRIPTION_ADMIN_OVERRIDE: new Set([
    'fromStatus',
    'toStatus',
    'planTier',
    'pilotEntitlement',
    'cohortPosition',
    'assignedPlatformFeePaise',
    'assignmentEvent',
    'pilotConversion',
    'reason',
    'requestId',
  ]),
  ORGANIZATION_PILOT_CONVERTED_TO_CUSTOMER: new Set([
    'previousClassification',
    'classification',
    'cohortPosition',
    'assignedPlatformFeePaise',
    'assignmentEvent',
    'reason',
    'requestId',
  ]),
  SUBSCRIPTION_PAST_DUE_EXPIRED: new Set(['fromStatus', 'toStatus', 'requestId']),
  SUBSCRIPTION_INVOICE_GENERATED: new Set([
    'invoiceNumber',
    'subscriptionId',
    'ruleId',
    'couponCode',
    'totalPaise',
    'idempotencyKey',
    'requestId',
  ]),
  SUBSCRIPTION_PAYMENT_ORDER_RESERVED: new Set([
    'subscriptionInvoiceId',
    'invoiceNumber',
    'provider',
    'providerOrderId',
    'amountPaise',
    'attemptNumber',
    'requestId',
  ]),
  SUBSCRIPTION_PAYMENT_ORDER_REJECTED: new Set([
    'provider',
    'providerOrderId',
    'failureCode',
    'requestId',
  ]),
  SUBSCRIPTION_PAYMENT_ORDER_OUTCOME_UNKNOWN: new Set([
    'provider',
    'providerOrderId',
    'failureCode',
    'requestId',
  ]),
  SUBSCRIPTION_PAYMENT_ORDER_CONFIRMED: new Set(['provider', 'providerOrderId', 'requestId']),
  SUBSCRIPTION_PAYMENT_RECONCILIATION_STARTED: new Set([
    'provider',
    'providerOrderId',
    'attemptNumber',
    'requestId',
  ]),
  SUBSCRIPTION_PAYMENT_RECONCILIATION_TERMINAL: new Set([
    'provider',
    'providerOrderId',
    'status',
    'errorCode',
    'requestId',
  ]),
  SUBSCRIPTION_PAYMENT_RECONCILIATION_RESULT: new Set([
    'provider',
    'providerOrderId',
    'status',
    'errorCode',
    'requestId',
  ]),
  SUBSCRIPTION_PAYMENT_SUCCEEDED: new Set([
    'subscriptionInvoiceId',
    'invoiceNumber',
    'provider',
    'eventId',
    'paidDeltaPaise',
    'requestId',
  ]),
  SUBSCRIPTION_PAYMENT_FAILED: new Set([
    'subscriptionInvoiceId',
    'invoiceNumber',
    'provider',
    'eventId',
    'failureCode',
    'nextRetryAt',
    'requestId',
  ]),
  SUBSCRIPTION_REFUND_INITIATED: new Set([
    'subscriptionInvoiceId',
    'paymentAttemptId',
    'amountPaise',
    'providerRefundReference',
    'reason',
    'requestId',
  ]),
  SUBSCRIPTION_REFUND_FAILED: new Set(['provider', 'providerRefundId', 'amountPaise', 'requestId']),
  SUBSCRIPTION_REFUND_SUCCEEDED: new Set([
    'subscriptionInvoiceId',
    'provider',
    'providerRefundId',
    'amountPaise',
    'requestId',
  ]),
};

function isSensitiveAuditKey(key: string): boolean {
  const normalized = key.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  if (!normalized) return false;
  if (SENSITIVE_KEY_EXACT.has(normalized)) return true;
  if (
    normalized.includes('password') ||
    normalized.includes('secret') ||
    normalized.includes('authorization') ||
    normalized.includes('cookie') ||
    normalized.includes('otp') ||
    normalized.includes('sessionid') ||
    normalized.includes('privatekey') ||
    normalized.includes('apikey') ||
    normalized.includes('accesskey') ||
    normalized.includes('credential')
  ) {
    return true;
  }
  if (normalized.includes('token') && normalized !== 'tokenversion') {
    return true;
  }
  return false;
}

function isPiiAuditKey(key: string, value: unknown): boolean {
  const normalized = key.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  if (!normalized) return false;
  // Preserve boolean rent-reminder consent & settings-updated flags
  if (
    (normalized === 'email' || normalized === 'gstinupdated' || normalized === 'upiupdated') &&
    typeof value === 'boolean'
  ) {
    return false;
  }
  if (PII_KEY_EXACT.has(normalized)) {
    return true;
  }
  if (
    normalized.endsWith('email') ||
    normalized.endsWith('phone') ||
    normalized.includes('aadhaar') ||
    (normalized.includes('gstin') && normalized !== 'gstinupdated') ||
    normalized.includes('bankdetails') ||
    normalized.includes('accountnumber') ||
    normalized.includes('storagekey')
  ) {
    return true;
  }
  return false;
}

function scrubAuditString(raw: string): string {
  let output = raw;
  // UPI handles before generic emails
  output = output.replace(
    /\b[A-Za-z0-9._-]{2,}@(?:ok[a-z]+|ybl|ibl|axl|paytm|upi|sbi|icici|hdfcbank|kotak|axisbank|indus|airtel|jio|apl|freecharge|slice|jupiteraxis|fbl|federal|cnrb|barodampay|hsbc|citi|sc|dbs|rbl|yesbank|pnb|boi|ubi|indianbank|kvb|tmb|cub|idbi|aubank|equitas|ujjivan|bandhan|postbank|payu|razorpay|fam|sliceaxis|waicici|wahdfcbank|wasbi|waaxis)\b/gi,
    '[REDACTED_UPI]'
  );
  // Email addresses
  output = output.replace(
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    '[REDACTED_EMAIL]'
  );
  // Indian / E.164 phone numbers
  output = output.replace(
    /(?:\+91[\s-]?[6-9]\d{4}[\s-]?\d{5}\b|\b91[\s-]?[6-9]\d{4}[\s-]?\d{5}\b|\b[6-9]\d{9}\b|\+\d{10,15}\b)/g,
    '[REDACTED_PHONE]'
  );
  // GSTIN (before PAN, since GSTIN embeds a PAN-like substring)
  output = output.replace(
    /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g,
    '[REDACTED_GSTIN]'
  );
  // PAN
  output = output.replace(/\b[A-Z]{5}\d{4}[A-Z]\b/g, '[REDACTED_PAN]');
  // Aadhaar (12 digits with spaces/hyphens or contiguous)
  output = output.replace(/\b[2-9]\d{3}[\s-]\d{4}[\s-]\d{4}\b/g, '[REDACTED_AADHAAR]');
  output = output.replace(/\b[2-9]\d{11}\b/g, '[REDACTED_AADHAAR]');
  return output;
}

function sanitizeAuditValue(
  value: unknown,
  seen: WeakSet<object>,
  allowedTopLevelKeys?: ReadonlySet<string>
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') return scrubAuditString(value);
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value !== 'object') {
    return scrubAuditString(String(value));
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      return value.map((item) => {
        const sanitized = sanitizeAuditValue(item, seen);
        return sanitized === undefined ? null : sanitized;
      });
    }

    const sanitizedObj: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (DANGEROUS_PROTOTYPE_KEYS.has(key) || isSensitiveAuditKey(key) || isPiiAuditKey(key, entry)) {
        continue;
      }
      if (allowedTopLevelKeys && !allowedTopLevelKeys.has(key)) {
        continue;
      }
      if (entry === undefined) continue;
      const sanitized = sanitizeAuditValue(entry, seen);
      if (sanitized !== undefined) {
        Object.defineProperty(sanitizedObj, key, {
          value: sanitized,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    return sanitizedObj;
  } finally {
    seen.delete(value);
  }
}

export function resolveAuditModuleAndCategory(
  action: string,
  entityType: string
): { module: AuditModule; eventCategory: AuditEventCategory } {
  const act = action.toUpperCase();
  const ent = entityType.toUpperCase();

  let module: AuditModule = 'SYSTEM';
  if (act.startsWith('LOGBOOK_') || ent.includes('LOGBOOK')) module = 'LOGBOOK';
  else if (act.startsWith('TENANT_') || act.startsWith('HISTORICAL_STAY_') || act === 'STUDENT_MOVE_OUT_REQUESTED' || ent === 'TENANT' || ent === 'MOVE_OUT_REQUEST') module = 'STUDENT';
  else if (act.startsWith('FLOOR_') || act.startsWith('ROOM_') || act.startsWith('BED_') || ent === 'ROOM' || ent === 'BED' || ent === 'FLOOR') module = 'ROOM';
  else if (act.startsWith('PROPERTY_') || act.startsWith('ARCHIVED_PROPERTY_') || act.startsWith('ADMIN_DIRECTORY_') || act === 'DIRECTORY_HANDOVER_INVITE_SENT' || act === 'ADMIN_REVIEW_MODERATED' || ent === 'PROPERTY') module = 'HOSTEL';
  else if (act.includes('PAYMENT') || ent === 'PAYMENT') module = 'PAYMENT';
  else if (act.startsWith('INVOICE') || act.startsWith('RENT_') || act === 'CRON_DAILY_BILLING' || ent === 'INVOICE' || ent === 'INVOICE_BATCH') module = 'RENT';
  else if (act.startsWith('EXPENSE_') || ent === 'EXPENSE') module = 'EXPENSE';
  else if (act.startsWith('COMPLAINT_') || ent === 'COMPLAINT') module = 'COMPLAINT';
  else if (act.startsWith('NOTICE_') || ent === 'NOTICE') module = 'NOTICE';
  else if (act.startsWith('INVITATION_') || act.startsWith('OWNER_ACCOUNT_') || ent === 'INVITATION') module = 'STAFF';
  else if (
    act.includes('PASSWORD') ||
    act.includes('SESSION') ||
    act.includes('EMAIL_') ||
    act.includes('PHONE_') ||
    act.includes('OTP') ||
    act.includes('ACCOUNT_') ||
    act.includes('ORG_SETTINGS') ||
    act.includes('WHATSAPP_OPT_OUT') ||
    act.includes('CONSENT')
  ) module = 'SECURITY';
  else if (act.startsWith('SUBSCRIPTION_') || act.startsWith('COUPON_') || act.startsWith('PRICING_') || act.startsWith('NOTIFICATION_') || act === 'ORGANIZATION_PILOT_CONVERTED_TO_CUSTOMER') module = 'SUBSCRIPTION';

  let eventCategory: AuditEventCategory = 'SYSTEM';
  if (act.includes('PASSWORD') || act.includes('SESSION') || act.includes('OTP') || act.includes('ACCOUNT_') || act.includes('CONSENT') || act.includes('OPT_OUT')) {
    eventCategory = 'SECURITY';
  } else if (module === 'LOGBOOK' && act.startsWith('LOGBOOK_ENTRY_')) {
    eventCategory = act.includes('VOID') ? 'DELETE' : 'MANUAL_NOTE';
  } else if (act.includes('PAYMENT') || act.includes('EXPENSE') || act.includes('INVOICE') || act.includes('RENT_') || act.includes('WALLET') || act.includes('REFUND')) {
    eventCategory = 'FINANCIAL';
  } else if (act.includes('STATUS') || act.includes('RESOLVED') || act.includes('REOPENED') || act.includes('ASSIGNED') || act.includes('TRANSFERRED') || act.includes('MOVED_OUT') || act.includes('ACCEPTED') || act.includes('EXPIRED') || act.includes('ARCHIVED') || act.includes('RESTORED') || act.includes('ACTIVATED') || act.includes('SUSPENDED') || act.includes('CANCELLED')) {
    eventCategory = 'STATUS_CHANGE';
  } else if (act.includes('DELETED') || act.includes('REVOKED') || act.includes('REVERSED') || act.includes('RETIRED') || act.includes('VOIDED') || act.includes('UNLINKED')) {
    eventCategory = 'DELETE';
  } else if (act.includes('CREATED') || act.includes('ONBOARDED') || act.includes('PUBLISHED') || act.includes('ADDED') || act.includes('GENERATED')) {
    eventCategory = 'CREATE';
  } else if (act.includes('UPDATED') || act.includes('CHANGED') || act.includes('EXTENDED') || act.includes('MODERATED')) {
    eventCategory = 'UPDATE';
  }

  return { module, eventCategory };
}

function formatRupeesText(val: unknown): string | null {
  const num = typeof val === 'number' ? val : typeof val === 'string' && /^\d+$/.test(val) ? Number(val) : null;
  if (num === null || !Number.isFinite(num)) return null;
  return `₹${num.toLocaleString('en-IN')}`;
}

export function formatAuditEventDescription(input: {
  action: string;
  actorName?: string | null;
  entityType: string;
  entityId: string | number;
  description?: string | null;
  metadata?: Record<string, unknown>;
  previousValue?: Record<string, unknown> | null;
  newValue?: Record<string, unknown> | null;
}): string {
  if (input.description && input.description.trim()) {
    return scrubAuditString(input.description.trim());
  }
  const actor = scrubAuditString(input.actorName?.trim() || 'System');
  const meta = input.metadata ?? {};
  const id = String(input.entityId);
  const act = input.action.toUpperCase();

  switch (act) {
    case 'TENANT_ONBOARDED':
      return `${actor} checked in student #${id}${meta.bedLabel ? ` to ${String(meta.bedLabel)}` : ''}.`;
    case 'TENANT_UPDATED': {
      const fields = Array.isArray(meta.changedFields) && meta.changedFields.length > 0 ? ` (${meta.changedFields.join(', ')})` : '';
      return `${actor} updated student #${id}${fields}.`;
    }
    case 'TENANT_TRANSFERRED':
      return `${actor} shifted student #${id} from bed #${String(meta.fromBedId ?? '—')} to bed #${String(meta.toBedId ?? '—')}.`;
    case 'TENANT_BEDS_SWAPPED':
      return `${actor} swapped beds between student #${String(meta.tenantAId ?? id)} (bed #${String(meta.fromBedId ?? '—')}) and student #${String(meta.tenantBId ?? '—')} (bed #${String(meta.toBedId ?? '—')}).`;
    case 'ROOM_BEDS_REARRANGED':
      return `${actor} rearranged beds in Room ${String(meta.roomNumber ?? `#${String(meta.roomId ?? id)}`)} (${String(meta.movedCount ?? 0)} bed(s) updated).`;
    case 'TENANT_MOVED_OUT':
      return `${actor} completed move-out settlement for student #${id}${meta.leaveDate ? ` (${String(meta.leaveDate)})` : ''}.`;
    case 'TENANT_KYC_STATUS_UPDATED':
      return `${actor} set KYC verification status of student #${id} to ${String(meta.kycVerifiedStatus ?? 'updated')}.`;
    case 'TENANT_ACCOUNT_UNLINKED':
      return `${actor} unlinked portal login from student #${id}.`;
    case 'SELF_REGISTRATION_UPDATED':
      return `${actor} ${meta.selfRegistrationEnabled ? 'enabled' : 'disabled'} self-registration link${meta.codeRotated ? ' and rotated the join code' : ''} for hostel #${String(meta.propertyId ?? id)}.`;
    case 'REGISTRATION_APPROVED':
      return `${actor} approved resident registration #${id} into bed #${String(meta.bedId ?? '—')}.`;
    case 'REGISTRATION_REJECTED':
      return `${actor} declined resident registration #${id}.`;
    case 'HISTORICAL_STAY_CREATED':
      return `${actor} recorded past stay #${id}${meta.joinDate && meta.leaveDate ? ` (${String(meta.joinDate)} to ${String(meta.leaveDate)})` : ''}.`;
    case 'HISTORICAL_STAY_UPDATED':
      return `${actor} updated past stay #${id}.`;
    case 'PROPERTY_CREATED':
      return `${actor} created hostel #${id}${meta.city ? ` in ${String(meta.city)}` : ''}.`;
    case 'PROPERTY_UPDATED':
      return `${actor} updated hostel #${id} settings.`;
    case 'PROPERTY_ARCHIVED':
      return `${actor} archived hostel #${id}.`;
    case 'PROPERTY_RESTORED':
      return `${actor} restored hostel #${id} to active status.`;
    case 'FLOOR_CREATED':
      return `${actor} added ${meta.floorName ? String(meta.floorName) : `Floor #${String(meta.floorNumber ?? id)}`}.`;
    case 'ROOM_CREATED':
      return `${actor} created Room ${String(meta.roomNumber ?? `#${id}`)}${meta.bedCount ? ` with ${String(meta.bedCount)} bed(s)` : ''}.`;
    case 'ROOM_UPDATED':
      return `${actor} updated Room ${String(meta.roomNumber ?? `#${id}`)}.`;
    case 'ROOM_CAPACITY_CHANGED':
    case 'BED_ADDED':
      return `${actor} changed capacity of Room ${String(meta.roomNumber ?? `#${id}`)}${meta.newCapacity !== undefined ? ` to ${String(meta.newCapacity)} bed(s)` : ''}.`;
    case 'BED_STATUS_UPDATED': {
      const cleanLabel = String(meta.bedLabel ?? `#${id}`).replace(/^(?:bed\s*)+/i, '').trim() || `#${id}`;
      return `${actor} marked Bed ${cleanLabel} as ${String(meta.newStatus ?? 'updated')}.`;
    }
    case 'LOGBOOK_SETUP_ACTIVATED':
      return `${actor} activated hostel billing logbook (${String(meta.mode ?? 'SETUP')}).`;
    case 'LOGBOOK_ENTRY_CREATED':
      return `${actor} logged ${String(meta.category ?? 'NOTE').toLowerCase().replaceAll('_', ' ')} entry for ${String(meta.entryDate ?? 'today')}.`;
    case 'LOGBOOK_ENTRY_VOIDED':
      return `${actor} voided shift log entry #${id}${meta.reason ? `: ${scrubAuditString(String(meta.reason))}` : ''}.`;
    case 'INVOICES_GENERATED':
    case 'CRON_DAILY_BILLING':
      return `${actor} generated ${String(meta.createdCount ?? 0)} rent invoice(s)${Number(meta.updatedOverdueCount ?? 0) > 0 ? ` and updated ${String(meta.updatedOverdueCount)} overdue` : ''}.`;
    case 'RENT_MARKED_OVERDUE':
      return `${actor} marked ${String(meta.updatedOverdueCount ?? 1)} invoice(s) as OVERDUE.`;
    case 'PAYMENT_RECORDED': {
      const amt = formatRupeesText(meta.amount) ?? 'payment';
      return `${actor} recorded ${String(meta.method ?? '')} ${meta.isPartialPayment ? 'partial ' : ''}payment of ${amt} for Invoice #${String(meta.invoiceId ?? id)}.`;
    }
    case 'PAYMENT_SUBMITTED': {
      const amt = formatRupeesText(meta.amount) ?? 'proof';
      return `Student submitted ${String(meta.method ?? 'UPI')} payment proof of ${amt} for Invoice #${String(meta.invoiceId ?? id)}.`;
    }
    case 'UPI_PAYMENT_APPROVED': {
      const amt = formatRupeesText(meta.amount) ?? '';
      return `${actor} approved UPI payment ${amt} for Invoice #${String(meta.invoiceId ?? id)}.`;
    }
    case 'UPI_PAYMENT_REJECTED': {
      const amt = formatRupeesText(meta.amount) ?? '';
      return `${actor} rejected UPI payment ${amt} for Invoice #${String(meta.invoiceId ?? id)}.`;
    }
    case 'PAYMENT_REVERSED':
      return `${actor} reversed payment #${String(meta.originalPaymentId ?? id)} on Invoice #${String(meta.invoiceId ?? '—')}.`;
    case 'EXPENSE_RECORDED': {
      const amt = formatRupeesText(meta.amount) ?? '';
      return `${actor} recorded ${String(meta.category ?? '').replaceAll('_', ' ').toLowerCase()} expense ${amt} (#${id}).`;
    }
    case 'EXPENSE_CORRECTED':
      return `${actor} corrected expense #${id} to ${formatRupeesText(meta.targetAmount) ?? 'new amount'}.`;
    case 'EXPENSE_REVERSED':
      return `${actor} reversed expense #${id}.`;
    case 'COMPLAINT_CREATED':
      return `${actor} logged complaint #${id} (${String(meta.category ?? 'GENERAL')}).`;
    case 'COMPLAINT_ASSIGNED':
      return `${actor} assigned complaint #${id} to staff #${String(meta.assignedToUserId ?? '—')}.`;
    case 'COMPLAINT_RESOLVED':
      return `${actor} marked complaint #${id} as RESOLVED.`;
    case 'COMPLAINT_REOPENED':
      return `${actor} reopened complaint #${id} (${String(meta.status ?? 'OPEN')}).`;
    case 'COMPLAINT_STATUS_CHANGED':
    case 'COMPLAINT_UPDATED':
      return `${actor} updated complaint #${id}${meta.status ? ` status to ${String(meta.status)}` : ''}.`;
    case 'COMPLAINT_COMMENT_ADDED':
      return `${actor} added a reply on complaint #${id}.`;
    case 'NOTICE_PUBLISHED':
      return `${actor} published hostel notice #${id}.`;
    case 'NOTICE_UPDATED':
      return `${actor} updated hostel notice #${id}.`;
    case 'NOTICE_ARCHIVED':
      return `${actor} archived hostel notice #${id}.`;
    case 'INVITATION_CREATED':
      return `${actor} invited ${String(meta.role ?? 'USER')} (#${id}).`;
    case 'INVITATION_ACCEPTED':
      return `${actor} accepted ${String(meta.role ?? 'USER')} invitation (#${id}).`;
    case 'INVITATION_REVOKED':
      return `${actor} revoked ${String(meta.role ?? 'USER')} invitation (#${id}).`;
    case 'ORG_SETTINGS_UPDATED':
      return `${actor} updated hostel billing & payout settings.`;
    default: {
      const label = act.toLowerCase().replaceAll('_', ' ');
      return `${actor} performed ${label} on ${input.entityType.toLowerCase()} #${id}.`;
    }
  }
}

function sanitizeDiffObject(value: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const sanitized = sanitizeAuditValue(value, new WeakSet<object>());
  if (!sanitized || typeof sanitized !== 'object' || Array.isArray(sanitized)) return null;
  const obj = sanitized as Record<string, unknown>;
  return Object.keys(obj).length > 0 ? obj : null;
}

export function sanitizeAuditMetadata(
  metadata?: Record<string, unknown> | null,
  options?: { action?: string }
): Record<string, unknown> {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return {};
  }
  const allowedTopLevelKeys =
    options?.action !== undefined
      ? (AUDIT_METADATA_ALLOWLIST[options.action] ?? new Set<string>())
      : undefined;
  const sanitized = sanitizeAuditValue(metadata, new WeakSet<object>(), allowedTopLevelKeys);
  return sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized)
    ? (sanitized as Record<string, unknown>)
    : {};
}

export function redactAuditLogForRead<
  T extends {
    action: string;
    entityType?: string;
    entityId?: string | number;
    actorName?: string | null;
    propertyId?: number | null;
    module?: string | null;
    eventCategory?: string | null;
    description?: string | null;
    previousValue?: Record<string, unknown> | null;
    newValue?: Record<string, unknown> | null;
    correlationId?: string | null;
    metadata?: unknown;
  },
>(
  row: T
): Omit<T, 'metadata' | 'previousValue' | 'newValue' | 'description' | 'module' | 'eventCategory' | 'propertyId'> & {
  metadata: Record<string, unknown>;
  propertyId: number | null;
  module: AuditModule;
  eventCategory: AuditEventCategory;
  description: string;
  previousValue: Record<string, unknown> | null;
  newValue: Record<string, unknown> | null;
  correlationId: string | null;
} {
  const rawMetadata =
    row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
      ? (row.metadata as Record<string, unknown>)
      : undefined;
  const metadata = sanitizeAuditMetadata(rawMetadata, { action: row.action });
  const derived = resolveAuditModuleAndCategory(row.action, row.entityType ?? 'SYSTEM');
  const metaPropId =
    typeof metadata.propertyId === 'number' && Number.isSafeInteger(metadata.propertyId)
      ? metadata.propertyId
      : null;
  const previousValue = sanitizeDiffObject(row.previousValue);
  const newValue = sanitizeDiffObject(row.newValue);
  const description = formatAuditEventDescription({
    action: row.action,
    actorName: row.actorName,
    entityType: row.entityType ?? 'RECORD',
    entityId: row.entityId ?? '',
    description: row.description,
    metadata,
    previousValue,
    newValue,
  });

  return {
    ...row,
    propertyId: row.propertyId ?? metaPropId,
    module: (row.module as AuditModule | undefined) || derived.module,
    eventCategory: (row.eventCategory as AuditEventCategory | undefined) || derived.eventCategory,
    description,
    previousValue,
    newValue,
    correlationId: row.correlationId ?? null,
    metadata,
  };
}

export async function recordAuditTx(
  tx: AuditTxExecutor,
  params: RecordAuditTxParams
): Promise<void> {
  const sanitizedMetadata = sanitizeAuditMetadata(params.metadata, { action: params.action });
  const derived = resolveAuditModuleAndCategory(params.action, params.entityType);
  const resolvedPropertyId =
    params.propertyId !== undefined
      ? params.propertyId
      : typeof sanitizedMetadata.propertyId === 'number'
        ? sanitizedMetadata.propertyId
        : null;
  const sanitizedPrev = sanitizeDiffObject(params.previousValue);
  const sanitizedNext = sanitizeDiffObject(params.newValue);
  const description = formatAuditEventDescription({
    action: params.action,
    actorName: params.actorName,
    entityType: params.entityType,
    entityId: params.entityId,
    description: params.description,
    metadata: sanitizedMetadata,
    previousValue: sanitizedPrev,
    newValue: sanitizedNext,
  });
  const idempotencyKey = params.idempotencyKey?.trim() || null;

  const insertBuilder = tx.insert(schema.auditLogs).values({
    organizationId: params.organizationId,
    propertyId: resolvedPropertyId,
    actorUserId: params.actorUserId ?? null,
    actorName: params.actorName,
    actorRole: params.actorRole,
    action: params.action,
    module: params.module ?? derived.module,
    eventCategory: params.eventCategory ?? derived.eventCategory,
    entityType: params.entityType,
    entityId: String(params.entityId),
    description,
    previousValue: sanitizedPrev,
    newValue: sanitizedNext,
    correlationId: params.correlationId?.trim() || null,
    idempotencyKey,
    metadata: sanitizedMetadata,
  }) as unknown as Promise<unknown> & { onConflictDoNothing?: () => Promise<unknown> };

  if (idempotencyKey && typeof insertBuilder.onConflictDoNothing === 'function') {
    await insertBuilder.onConflictDoNothing();
  } else {
    await insertBuilder;
  }
}

export async function logAudit(params: {
  user: AuthUser;
  propertyId?: number | null;
  action: string;
  module?: AuditModule;
  eventCategory?: AuditEventCategory;
  entityType: string;
  entityId: string | number;
  description?: string | null;
  previousValue?: Record<string, unknown> | null;
  newValue?: Record<string, unknown> | null;
  correlationId?: string | null;
  idempotencyKey?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    await recordAuditTx(db as unknown as AuditTxExecutor, {
      organizationId: params.user.organizationId,
      propertyId: params.propertyId,
      actorUserId: params.user.id,
      actorName: params.user.name,
      actorRole: params.user.role,
      action: params.action,
      module: params.module,
      eventCategory: params.eventCategory,
      entityType: params.entityType,
      entityId: params.entityId,
      description: params.description,
      previousValue: params.previousValue,
      newValue: params.newValue,
      correlationId: params.correlationId,
      idempotencyKey: params.idempotencyKey,
      metadata: params.metadata,
    });
  } catch (err) {
    logServerError('audit.write_failed', err, {
      actorId: params.user.id,
      organizationId: params.user.organizationId,
      context: { action: params.action, entityType: params.entityType },
    });
  }
}
