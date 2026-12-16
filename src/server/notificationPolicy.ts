import { addDaysYmd } from '../lib/billing.ts';

export type RentReminderKind = 'BEFORE_DUE' | 'OVERDUE';
export type NotificationChannel = 'EMAIL' | 'WHATSAPP';

/**
 * M1 Pilot Notification Policy:
 * Email (Resend) is reserved strictly for essential authentication, account activation,
 * password recovery, and essential security alerts so free-tier sending stays
 * reliable and predictable (3,000/month, 100/day UTC cap).
 *
 * Subscription billing alerts MUST use PGMantra's official WhatsApp Business Account.
 * Routine rent due/overdue reminders, receipts, admissions, and complaint updates
 * MUST use WhatsApp and/or In-App notifications instead of Email.
 */
export const ALLOWED_EMAIL_NOTIFICATION_TYPES = new Set([
  'AUTH_OTP',
  'PASSWORD_RESET',
  'OWNER_INVITATION',
  'TENANT_INVITATION',
]);

export function isEmailNotificationCategoryAllowed(notificationType: string): boolean {
  const normalized = (notificationType || '').trim().toUpperCase();
  return ALLOWED_EMAIL_NOTIFICATION_TYPES.has(normalized);
}

export function isEmailChannelAllowedForCategory(
  channel: string,
  notificationType: string
): boolean {
  if ((channel || '').trim().toUpperCase() !== 'EMAIL') {
    return true;
  }
  return isEmailNotificationCategoryAllowed(notificationType);
}

export function isReminderConsentAllowed(input: {
  channel: NotificationChannel;
  emailConsent: boolean;
  emailConsentAt: Date | null;
  emailOptOutAt: Date | null;
  whatsappConsent: boolean;
  whatsappConsentAt: Date | null;
  whatsappOptOutAt: Date | null;
  rentRemindersEnabled: boolean;
}): boolean {
  if (!input.rentRemindersEnabled) return false;
  // Rent reminders are never dispatched via Email under the M1 pilot policy.
  if (input.channel === 'EMAIL') return false;
  return input.whatsappConsent && input.whatsappConsentAt !== null && input.whatsappOptOutAt === null;
}

export interface ReminderEligibility {
  dueDate: string;
  asOfDate: string;
  balanceDue: number;
  invoiceCreatedAt: Date;
  activatedAt: Date;
  automationActive: boolean;
}

export function getRentReminderKind(input: ReminderEligibility): RentReminderKind | null {
  if (
    !input.automationActive ||
    input.invoiceCreatedAt < input.activatedAt ||
    input.balanceDue <= 0
  ) {
    return null;
  }
  if (addDaysYmd(input.dueDate, -3) === input.asOfDate) return 'BEFORE_DUE';
  if (addDaysYmd(input.dueDate, 1) === input.asOfDate) return 'OVERDUE';
  return null;
}

export function createReminderIdempotencyKey(
  invoiceId: number,
  kind: RentReminderKind,
  channel: 'EMAIL' | 'WHATSAPP'
): string {
  return `rent-reminder:${invoiceId}:${kind.toLowerCase()}:${channel.toLowerCase()}`;
}

export function getRetrySchedule(attemptCount: number, now: Date): {
  status: 'PENDING' | 'FAILED';
  nextAttemptAt: Date;
} {
  const maxAttempts = 5;
  if (attemptCount >= maxAttempts) {
    return { status: 'FAILED', nextAttemptAt: now };
  }
  const delayMinutes = Math.min(60, 2 ** Math.max(0, attemptCount - 1));
  return {
    status: 'PENDING',
    nextAttemptAt: new Date(now.getTime() + delayMinutes * 60_000),
  };
}
