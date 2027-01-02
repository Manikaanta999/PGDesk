import { reconcileInvoiceWithPayments } from '../lib/billing.ts';
import { sanitizeNotificationPrefs } from '../lib/studentPortalHelpers.ts';
import {
  DEFAULT_WHATSAPP_AUTOMATION_TRIGGERS,
  type invoices,
  type notificationOutbox,
  type payments,
  type properties,
  type tenants,
  type UserNotificationPrefs,
  type WhatsAppAutomationTriggers,
} from '../db/schema.ts';
import { isLogbookAutomationActive } from './logbookSetupPolicy.ts';
import { getRetrySchedule, isEmailChannelAllowedForCategory, isReminderConsentAllowed } from './notificationPolicy.ts';
import type { OutboxEmailResult } from './mailer.ts';
import type { NotificationProviders, ReminderNotificationInput } from './notificationProviders.ts';
import type { WhatsAppProviderResult } from './whatsappCloudApi.ts';
import type { DispatchDecision } from './notificationCommercePolicy.ts';

type NotificationProviderResult = OutboxEmailResult | WhatsAppProviderResult;

export type NotificationOutboxWorkItem = Pick<
  typeof notificationOutbox.$inferSelect,
  | 'id'
  | 'organizationId'
  | 'notificationType'
  | 'propertyId'
  | 'tenantId'
  | 'invoiceId'
  | 'channel'
  | 'idempotencyKey'
  | 'payload'
  | 'status'
  | 'attemptCount'
  | 'nextAttemptAt'
  | 'updatedAt'
> & {
  userId?: number | null;
  payloadJson?: Record<string, unknown> | null;
};

type NotificationProperty = Pick<
  typeof properties.$inferSelect,
  | 'id'
  | 'organizationId'
  | 'name'
  | 'automationEnabled'
  | 'logbookActivatedAt'
  | 'logbookActivatedByUserId'
  | 'deletedAt'
> & {
  recordStatus?: string | null;
};

type NotificationInvoice = Pick<
  typeof invoices.$inferSelect,
  | 'id'
  | 'organizationId'
  | 'propertyId'
  | 'tenantId'
  | 'invoiceNumber'
  | 'amount'
  | 'dueDate'
  | 'source'
  | 'createdAt'
>;

type NotificationTenant = Pick<
  typeof tenants.$inferSelect,
  | 'id'
  | 'organizationId'
  | 'propertyId'
  | 'userId'
  | 'status'
  | 'email'
  | 'phone'
  | 'deletedAt'
  | 'emailNotificationConsent'
  | 'emailNotificationConsentAt'
  | 'emailNotificationOptOutAt'
  | 'whatsappNotificationConsent'
  | 'whatsappNotificationConsentAt'
  | 'whatsappNotificationOptOutAt'
> & {
  recordSource?: string | null;
};

type NotificationPayment = Pick<
  typeof payments.$inferSelect,
  'invoiceId' | 'organizationId' | 'approvalStatus' | 'amount'
>;

export interface OrganizationWhatsAppAutomationSettings {
  whatsappAutomationEnabled?: boolean | null;
  whatsappAutomationTriggers?: Partial<WhatsAppAutomationTriggers> | null;
}

export interface NotificationContext {
  organization?: OrganizationWhatsAppAutomationSettings | null;
  property: NotificationProperty | null;
  invoice: NotificationInvoice | null;
  tenant: NotificationTenant | null;
  approvedPayments: NotificationPayment[];
  notificationPrefs: UserNotificationPrefs | null;
  userEmail?: string | null;
  userPhone?: string | null;
  emailSuppressed?: boolean;
}

const PLATFORM_BYPASS_WHATSAPP_TYPES = new Set(['SUBSCRIPTION_ALERT', 'AUTH_OTP', 'PASSWORD_RESET']);

export function resolveNormalizedAutomationTriggers(
  raw?: Partial<WhatsAppAutomationTriggers> | null
): WhatsAppAutomationTriggers {
  return {
    rentReminder: raw?.rentReminder ?? DEFAULT_WHATSAPP_AUTOMATION_TRIGGERS.rentReminder,
    paymentReceipt: raw?.paymentReceipt ?? DEFAULT_WHATSAPP_AUTOMATION_TRIGGERS.paymentReceipt,
    overdueReminder: raw?.overdueReminder ?? DEFAULT_WHATSAPP_AUTOMATION_TRIGGERS.overdueReminder,
    proofRejectedOrReversed:
      raw?.proofRejectedOrReversed ?? DEFAULT_WHATSAPP_AUTOMATION_TRIGGERS.proofRejectedOrReversed,
    tenantInvite: raw?.tenantInvite ?? DEFAULT_WHATSAPP_AUTOMATION_TRIGGERS.tenantInvite,
  };
}

export function getWhatsAppAutomationSkipReason(
  organization: OrganizationWhatsAppAutomationSettings | null | undefined,
  normalizedType: string,
  payload: NotificationOutboxWorkItem['payload'],
  payloadJson: NotificationOutboxWorkItem['payloadJson']
): string | null {
  if (PLATFORM_BYPASS_WHATSAPP_TYPES.has(normalizedType)) {
    return null;
  }
  if (organization === undefined) {
    return null;
  }
  if (!organization || organization.whatsappAutomationEnabled !== true) {
    return 'WHATSAPP_AUTOMATION_OFF';
  }
  const triggers = resolveNormalizedAutomationTriggers(organization.whatsappAutomationTriggers);
  if (normalizedType === 'RENT_REMINDER') {
    const reminderKind =
      payload?.reminderKind ??
      (typeof payloadJson?.reminderKind === 'string' ? payloadJson.reminderKind : null);
    if (reminderKind === 'OVERDUE') {
      return triggers.overdueReminder ? null : 'WHATSAPP_AUTOMATION_TRIGGER_DISABLED';
    }
    return triggers.rentReminder ? null : 'WHATSAPP_AUTOMATION_TRIGGER_DISABLED';
  }
  if (normalizedType === 'PAYMENT_RECEIPT') {
    return triggers.paymentReceipt ? null : 'WHATSAPP_AUTOMATION_TRIGGER_DISABLED';
  }
  if (
    normalizedType === 'PROOF_REJECTED' ||
    normalizedType === 'PAYMENT_REJECTED' ||
    normalizedType === 'PAYMENT_REVERSED'
  ) {
    return triggers.proofRejectedOrReversed ? null : 'WHATSAPP_AUTOMATION_TRIGGER_DISABLED';
  }
  if (normalizedType === 'TENANT_INVITATION' || normalizedType === 'TENANT_ADMISSION') {
    return triggers.tenantInvite ? null : 'WHATSAPP_AUTOMATION_TRIGGER_DISABLED';
  }
  return null;
}

export interface NotificationOutboxRepository {
  findCandidates: (
    now: Date,
    reclaimBefore: Date,
    limit: number
  ) => Promise<NotificationOutboxWorkItem[]>;
  claim: (
    candidate: NotificationOutboxWorkItem,
    now: Date,
    reclaimBefore: Date
  ) => Promise<NotificationOutboxWorkItem | null>;
  loadContext: (claimed: NotificationOutboxWorkItem) => Promise<NotificationContext>;
  markSkipped: (
    claimed: NotificationOutboxWorkItem,
    reason: string,
    now: Date
  ) => Promise<boolean>;
  markUnknown: (claimed: NotificationOutboxWorkItem, now: Date) => Promise<boolean>;
  prepareDispatch?: (claimed: NotificationOutboxWorkItem, now: Date) => Promise<DispatchDecision | null>;
  persistOutcome: (
    claimed: NotificationOutboxWorkItem,
    update: NotificationOutcomeUpdate,
    billing?: Extract<DispatchDecision,{allowed:true}>
  ) => Promise<boolean>;
}

export type NotificationOutcomeUpdate = {
  status: 'SENT' | 'FAILED' | 'PENDING' | 'UNKNOWN' | 'SKIPPED';
  providerMessageId: string | null;
  deliveredAt: null;
  nextAttemptAt: Date;
  lastError: string | null;
  providerErrorCode?: string | null;
  updatedAt: Date;
};

export interface NotificationOutboxProcessResult {
  processedCount: number;
  sentCount: number;
  retryScheduledCount: number;
  failedCount: number;
  skippedCount: number;
  unknownCount: number;
}

export function isNotificationOutboxClaimable(
  item: NotificationOutboxWorkItem,
  now: Date,
  reclaimBefore: Date
): boolean {
  return (
    (item.status === 'PENDING' && item.nextAttemptAt <= now) ||
    (item.status === 'PROCESSING' && item.updatedAt < reclaimBefore)
  );
}

export function isReminderOptedIn(
  tenant: NotificationTenant,
  channel: 'EMAIL' | 'WHATSAPP',
  userPrefs: UserNotificationPrefs | null
): boolean {
  return isReminderConsentAllowed({
    channel,
    emailConsent: tenant.emailNotificationConsent,
    emailConsentAt: tenant.emailNotificationConsentAt,
    emailOptOutAt: tenant.emailNotificationOptOutAt,
    whatsappConsent: tenant.whatsappNotificationConsent,
    whatsappConsentAt: tenant.whatsappNotificationConsentAt,
    whatsappOptOutAt: tenant.whatsappNotificationOptOutAt,
    rentRemindersEnabled: sanitizeNotificationPrefs(userPrefs).rentReminders,
  });
}

function resolveOutboxRecipient(
  claimed: NotificationOutboxWorkItem,
  context: NotificationContext
): string | null {
  const payloadRecipient =
    typeof claimed.payloadJson?.recipient === 'string' && claimed.payloadJson.recipient.trim()
      ? claimed.payloadJson.recipient.trim()
      : null;
  if (payloadRecipient) return payloadRecipient;
  if (claimed.channel === 'EMAIL') {
    return context.tenant?.email?.trim() || context.userEmail?.trim() || null;
  }
  if (claimed.channel === 'WHATSAPP') {
    return context.tenant?.phone?.trim() || context.userPhone?.trim() || null;
  }
  return null;
}

function getPreDispatchSkipReason(
  claimed: NotificationOutboxWorkItem,
  context: NotificationContext,
  now: Date
): string | null {
  if (claimed.channel !== 'EMAIL' && claimed.channel !== 'WHATSAPP' && claimed.channel !== 'IN_APP') {
    return 'Notification channel is not supported.';
  }

  const normalizedType = (claimed.notificationType || 'RENT_REMINDER').trim().toUpperCase();
  if (!isEmailChannelAllowedForCategory(claimed.channel, normalizedType)) {
    return 'Email delivery is reserved for essential authentication, invitation, password-reset, and subscription alerts.';
  }
  if (normalizedType !== 'RENT_REMINDER') {
    const { property, invoice, tenant } = context;
    if (property && (property.organizationId !== claimed.organizationId || property.deletedAt || (property.recordStatus ?? 'ACTIVE') !== 'ACTIVE')) {
      return 'Activation or record eligibility changed before delivery.';
    }
    if (
      invoice &&
      (invoice.organizationId !== claimed.organizationId ||
        (claimed.tenantId !== null && invoice.tenantId !== claimed.tenantId))
    ) {
      return 'Activation or record eligibility changed before delivery.';
    }
    if (
      tenant &&
      (tenant.organizationId !== claimed.organizationId ||
        tenant.deletedAt ||
        tenant.status === 'LEFT' ||
        (tenant.recordSource ?? 'LIVE') === 'HISTORICAL_IMPORT')
    ) {
      return 'Activation or record eligibility changed before delivery.';
    }
    const isSecurityOrAuth = normalizedType === 'AUTH_OTP' || normalizedType === 'PASSWORD_RESET';
    if (tenant && !isSecurityOrAuth) {
      if (claimed.channel === 'WHATSAPP' && tenant.whatsappNotificationOptOutAt) {
        return 'Recipient opted out of WhatsApp notifications.';
      }
      if (claimed.channel === 'EMAIL' && tenant.emailNotificationOptOutAt) {
        return 'Recipient opted out of email notifications.';
      }
    }
    if (claimed.channel === 'IN_APP') {
      return claimed.userId || tenant?.userId ? null : 'No user recipient is available for in-app notification.';
    }
    if (normalizedType === 'SUBSCRIPTION_ALERT' && claimed.channel === 'WHATSAPP') {
      // Never route platform-to-owner subscription alerts to tenants or skip silently if owner phone is absent:
      // allow provider step to reject/fail safely so failure is logged and retryable by Platform Admin.
      return claimed.tenantId !== null ? 'Subscription alerts must target the organization owner, not a tenant.' : null;
    }
    if (!resolveOutboxRecipient(claimed, context)) {
      return 'No contact method is available for this channel.';
    }
    if (claimed.channel === 'EMAIL' && !isSecurityOrAuth && context.emailSuppressed) {
      return 'Recipient email address is suppressed due to a previous bounce or complaint.';
    }
    if (claimed.channel === 'WHATSAPP') {
      const waSkipReason = getWhatsAppAutomationSkipReason(
        context.organization,
        normalizedType,
        claimed.payload,
        claimed.payloadJson
      );
      if (waSkipReason) return waSkipReason;
    }
    return null;
  }

  const { property, invoice, tenant } = context;
  if (
    !property ||
    !invoice ||
    !tenant ||
    property.id !== claimed.propertyId ||
    invoice.id !== claimed.invoiceId ||
    tenant.id !== claimed.tenantId ||
    property.organizationId !== claimed.organizationId ||
    invoice.organizationId !== claimed.organizationId ||
    tenant.organizationId !== claimed.organizationId ||
    invoice.propertyId !== claimed.propertyId ||
    invoice.tenantId !== claimed.tenantId ||
    tenant.propertyId !== claimed.propertyId ||
    property.deletedAt ||
    (property.recordStatus ?? 'ACTIVE') !== 'ACTIVE' ||
    tenant.deletedAt ||
    tenant.status === 'LEFT' ||
    (tenant.recordSource ?? 'LIVE') === 'HISTORICAL_IMPORT' ||
    invoice.source !== 'NORMAL' ||
    !isLogbookAutomationActive(property) ||
    !property.logbookActivatedAt ||
    invoice.createdAt < property.logbookActivatedAt
  ) {
    return 'Activation or record eligibility changed before delivery.';
  }

  if (
    !claimed.payload ||
    (claimed.payload.reminderKind !== 'BEFORE_DUE' &&
      claimed.payload.reminderKind !== 'OVERDUE')
  ) {
    return 'Notification payload is not supported.';
  }
  if (
    (claimed.channel!=='IN_APP'&&!isReminderOptedIn(tenant, claimed.channel as 'EMAIL'|'WHATSAPP', context.notificationPrefs)) ||
    reconcileInvoiceWithPayments(
      invoice,
      context.approvedPayments,
      now.toISOString().slice(0, 10)
    ).balanceDue <= 0
  ) {
    return 'Recipient opted out or invoice is no longer due.';
  }
  if (claimed.channel!=='IN_APP'&&!(claimed.channel === 'EMAIL' ? tenant.email : tenant.phone)) {
    return 'No contact method is available for this channel.';
  }
  if (claimed.channel === 'EMAIL' && context.emailSuppressed) {
    return 'Recipient email address is suppressed due to a previous bounce or complaint.';
  }
  if (claimed.channel === 'WHATSAPP') {
    const waSkipReason = getWhatsAppAutomationSkipReason(
      context.organization,
      normalizedType,
      claimed.payload,
      claimed.payloadJson
    );
    if (waSkipReason) return waSkipReason;
  }
  return null;
}

function createProviderInput(
  claimed: NotificationOutboxWorkItem,
  context: NotificationContext,
  now: Date
): ReminderNotificationInput {
  const { property, tenant, invoice } = context;
  const channel = claimed.channel;
  if (channel !== 'EMAIL' && channel !== 'WHATSAPP') {
    throw new Error('Cannot create a provider request for an unsupported channel.');
  }
  const normalizedType = (claimed.notificationType || 'RENT_REMINDER').trim().toUpperCase();
  if (!isEmailChannelAllowedForCategory(claimed.channel, normalizedType)) {
    throw new Error('Email delivery is reserved for essential authentication, invitation, password-reset, and subscription alerts.');
  }
  if (normalizedType !== 'RENT_REMINDER') {
    const recipient = resolveOutboxRecipient(claimed, context) ?? '';
    if (!recipient && !(normalizedType === 'SUBSCRIPTION_ALERT' && channel === 'WHATSAPP')) {
      throw new Error('Cannot create a provider request without a recipient.');
    }
    const payloadPropertyName =
      typeof claimed.payloadJson?.propertyName === 'string' && claimed.payloadJson.propertyName.trim()
        ? claimed.payloadJson.propertyName.trim()
        : null;
    return {
      outboxId: claimed.id,
      organizationId: claimed.organizationId,
      notificationType: normalizedType,
      idempotencyKey: claimed.idempotencyKey,
      recipient,
      propertyName: property?.name ?? payloadPropertyName ?? 'PGMantra Hostel',
      invoiceNumber: invoice?.invoiceNumber ?? String(claimed.payloadJson?.receiptNumber ?? ''),
      amountDue: invoice
        ? reconcileInvoiceWithPayments(
            invoice,
            context.approvedPayments,
            now.toISOString().slice(0, 10)
          ).balanceDue
        : Number(claimed.payloadJson?.amountPaid ?? 0),
      dueDate: invoice?.dueDate ?? String(claimed.payloadJson?.paidDate ?? now.toISOString().slice(0, 10)),
      reminderKind: 'BEFORE_DUE',
      payloadJson: claimed.payloadJson ?? null,
    };
  }
  if (!property || !tenant || !invoice || !claimed.payload) {
    throw new Error('Cannot create a provider request without validated outbox context.');
  }
  const recipient = channel === 'EMAIL' ? tenant.email : tenant.phone;
  if (!recipient) {
    throw new Error('Cannot create a provider request without a recipient.');
  }
  return {
    outboxId: claimed.id,
    organizationId: claimed.organizationId,
    notificationType: normalizedType,
    idempotencyKey: claimed.idempotencyKey,
    recipient,
    propertyName: property.name,
    invoiceNumber: invoice.invoiceNumber,
    amountDue: reconcileInvoiceWithPayments(
      invoice,
      context.approvedPayments,
      now.toISOString().slice(0, 10)
    ).balanceDue,
    dueDate: invoice.dueDate,
    reminderKind: claimed.payload.reminderKind,
    payloadJson: claimed.payloadJson ?? null,
  };
}

export function mapNotificationOutcome(
  result: NotificationProviderResult,
  attemptCount: number,
  now: Date
): NotificationOutcomeUpdate {
  const base = {
    providerMessageId: null,
    deliveredAt: null,
    nextAttemptAt: now,
    updatedAt: now,
  } as const;

  switch (result.kind) {
    case 'accepted':
      return {
        ...base,
        status: 'SENT',
        providerMessageId: result.messageId ?? null,
        lastError: null,
      };
    case 'unavailable': {
      const explicitFailure = 'skipped' in result && result.skipped === false;
      return {
        ...base,
        status: explicitFailure ? 'FAILED' : 'SKIPPED',
        lastError:
          'reason' in result && result.reason
            ? result.reason
            : 'Notification provider is unavailable.',
      };
    }
    case 'rejected':
      return {
        ...base,
        status: 'FAILED',
        ...(result.channel === 'whatsapp' && 'errorCode' in result && result.errorCode
          ? { providerErrorCode: result.errorCode }
          : {}),
        lastError:
          result.channel === 'whatsapp' && 'reason' in result && result.reason !== 'Meta rejected the request.'
            ? result.reason
            : `${result.channel} permanently rejected the request${
                result.status === undefined ? '.' : ` (HTTP ${result.status}).`
              }`,
      };
    case 'retryable': {
      const retry = getRetrySchedule(attemptCount, now);
      return {
        ...base,
        status: retry.status,
        nextAttemptAt: retry.nextAttemptAt,
        ...(result.channel === 'whatsapp' && 'errorCode' in result && result.errorCode
          ? { providerErrorCode: result.errorCode }
          : {}),
        lastError: `${result.channel} temporarily rejected the request${
          result.status === undefined ? '.' : ` (HTTP ${result.status}).`
        }`,
      };
    }
    case 'ambiguous':
      return {
        ...base,
        status: 'UNKNOWN',
        lastError: `Delivery outcome is ambiguous: ${result.channel} ${result.reason}${
          result.status === undefined ? '' : ` (HTTP ${result.status})`
        }. Automatic retry suppressed.`,
      };
  }
}

function mapUnexpectedProviderFailure(now: Date): NotificationOutcomeUpdate {
  return {
    status: 'UNKNOWN',
    providerMessageId: null,
    deliveredAt: null,
    nextAttemptAt: now,
    lastError: 'Provider invocation failed without a confirmed outcome. Automatic retry suppressed.',
    updatedAt: now,
  };
}

export async function processNotificationOutboxWithRepository(
  repository: NotificationOutboxRepository,
  providers: NotificationProviders,
  now: Date = new Date(),
  limit: number = 50
): Promise<NotificationOutboxProcessResult> {
  const reclaimBefore = new Date(now.getTime() - 10 * 60_000);
  const boundedLimit = Math.max(1, Math.min(100, limit));
  const candidates = await repository.findCandidates(now, reclaimBefore, boundedLimit);
  const result: NotificationOutboxProcessResult = {
    processedCount: 0,
    sentCount: 0,
    retryScheduledCount: 0,
    failedCount: 0,
    skippedCount: 0,
    unknownCount: 0,
  };

  for (const candidate of candidates) {
    if (!isNotificationOutboxClaimable(candidate, now, reclaimBefore)) continue;
    const claimed = await repository.claim(candidate, now, reclaimBefore);
    if (!claimed) continue;
    result.processedCount += 1;

    const context = await repository.loadContext(claimed);
    const skipReason = getPreDispatchSkipReason(claimed, context, now);
    if (skipReason) {
      if (await repository.markSkipped(claimed, skipReason, now)) result.skippedCount += 1;
      continue;
    }

    const input = claimed.channel==='IN_APP'?null:createProviderInput(claimed, context, now);
    let billing: Extract<DispatchDecision,{allowed:true}> | undefined;
    if(repository.prepareDispatch){
      const prepared=await repository.prepareDispatch(claimed,now);
      if(!prepared){result.skippedCount+=1;continue;}
      if(!prepared.allowed){result.skippedCount+=1;continue;}
      billing=prepared;
    } else {
      const fenced = await repository.markUnknown(claimed, now);
      if (!fenced) continue;
    }

    let update: NotificationOutcomeUpdate;
    try {
      if(claimed.channel==='IN_APP')update={status:'SENT',providerMessageId:null,deliveredAt:null,nextAttemptAt:now,lastError:null,updatedAt:now};
      else {const delivery = await providers[claimed.channel === 'EMAIL' ? 'email' : 'whatsapp'](input!);update = mapNotificationOutcome(delivery, claimed.attemptCount, now);}
    } catch {
      update = mapUnexpectedProviderFailure(now);
    }

    if (!(await repository.persistOutcome(claimed, update,billing))) {
      throw new Error('Notification outcome could not be persisted after dispatch.');
    }

    if (update.status === 'SENT') result.sentCount += 1;
    else if (update.status === 'PENDING') result.retryScheduledCount += 1;
    else if (update.status === 'FAILED') result.failedCount += 1;
    else if (update.status === 'SKIPPED') result.skippedCount += 1;
    else if (update.status === 'UNKNOWN') result.unknownCount += 1;
  }

  return result;
}
