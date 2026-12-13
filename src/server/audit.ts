import { db, schema } from '../db/index.ts';
import type { AuthUser } from '../middleware/auth.ts';
import { logServerError } from './safeLogger.ts';

export interface AuditTxExecutor {
  insert: (table: typeof schema.auditLogs) => {
    values: (values: typeof schema.auditLogs.$inferInsert) => Promise<unknown>;
  };
}

export interface RecordAuditTxParams {
  organizationId: number;
  actorUserId?: number | null;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string | number;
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
  INVOICES_GENERATED: new Set(['createdCount', 'updatedOverdueCount']),
  CRON_DAILY_BILLING: new Set(['createdCount', 'updatedOverdueCount']),
  PAYMENT_RECORDED: new Set(['invoiceId', 'amount', 'method']),
  UPI_PAYMENT_APPROVED: new Set(['invoiceId', 'amount', 'method', 'hasReference']),
  UPI_PAYMENT_REJECTED: new Set(['invoiceId', 'amount', 'method', 'hasReference']),
  PAYMENT_REVERSED: new Set(['originalPaymentId', 'invoiceId']),
  FILE_DELETED: new Set(['category', 'isPrivate']),
  COMPLAINT_CREATED: new Set(['propertyId', 'category', 'priority']),
  COMPLAINT_UPDATED: new Set(['status', 'priority', 'assignedToUserId']),
  COMPLAINT_COMMENT_ADDED: new Set<string>(),
  NOTICE_PUBLISHED: new Set(['propertyId', 'pinned']),
  NOTICE_UPDATED: new Set(['propertyId', 'pinned']),
  NOTICE_ARCHIVED: new Set(['propertyId']),
  ORG_SETTINGS_UPDATED: new Set(['upiUpdated', 'gstinUpdated', 'lateFeePerDay', 'gstRatePct']),
  ORGANIZATION_DETAILS_UPDATED: new Set(['changedFields']),
  OWNER_ACCOUNT_ACTIVATED: new Set(['reason', 'revokedSessions']),
  OWNER_ACCOUNT_DEACTIVATED: new Set(['reason', 'revokedSessions']),
  PROPERTY_CREATED: new Set<string>(),
  PROPERTY_UPDATED: new Set<string>(),
  PROPERTY_DELETED: new Set<string>(),
  STUDENT_MOVE_OUT_REQUESTED: new Set(['requestId', 'requestedLeaveDate']),
  TENANT_ONBOARDED: new Set([
    'bedId',
    'bedLabel',
    'invoiceId',
    'invoiceStatus',
    'initialPaidAmount',
    'idempotencyKey',
  ]),
  TENANT_ACCOUNT_UNLINKED: new Set<string>(),
  TENANT_KYC_STATUS_UPDATED: new Set(['kycVerifiedStatus']),
  TENANT_TRANSFERRED: new Set([
    'fromPropertyId',
    'fromBedId',
    'toPropertyId',
    'toBedId',
    'invoiceAndPaymentRecordsReassigned',
  ]),
  TENANT_MOVED_OUT: new Set(['leaveDate', 'netRefundable', 'depositStatus']),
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

export function redactAuditLogForRead<T extends { action: string; metadata?: unknown }>(
  row: T
): Omit<T, 'metadata'> & { metadata: Record<string, unknown> } {
  const rawMetadata =
    row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
      ? (row.metadata as Record<string, unknown>)
      : undefined;
  return {
    ...row,
    metadata: sanitizeAuditMetadata(rawMetadata, { action: row.action }),
  };
}

export async function recordAuditTx(
  tx: AuditTxExecutor,
  params: RecordAuditTxParams
): Promise<void> {
  await tx.insert(schema.auditLogs).values({
    organizationId: params.organizationId,
    actorUserId: params.actorUserId ?? null,
    actorName: params.actorName,
    actorRole: params.actorRole,
    action: params.action,
    entityType: params.entityType,
    entityId: String(params.entityId),
    metadata: sanitizeAuditMetadata(params.metadata, { action: params.action }),
  });
}

export async function logAudit(params: {
  user: AuthUser;
  action: string;
  entityType: string;
  entityId: string | number;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    await db.insert(schema.auditLogs).values({
      organizationId: params.user.organizationId,
      actorUserId: params.user.id,
      actorName: params.user.name,
      actorRole: params.user.role,
      action: params.action,
      entityType: params.entityType,
      entityId: String(params.entityId),
      metadata: sanitizeAuditMetadata(params.metadata, { action: params.action }),
    });
  } catch (err) {
    logServerError('audit.write_failed', err, {
      actorId: params.user.id,
      organizationId: params.user.organizationId,
      context: { action: params.action, entityType: params.entityType },
    });
  }
}
