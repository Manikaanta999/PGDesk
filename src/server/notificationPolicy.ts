import { addDaysYmd } from '../lib/billing.ts';

export type RentReminderKind = 'BEFORE_DUE' | 'OVERDUE';
export type NotificationChannel = 'EMAIL' | 'WHATSAPP';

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
  return input.channel === 'EMAIL'
    ? input.emailConsent && input.emailConsentAt !== null && input.emailOptOutAt === null
    : input.whatsappConsent && input.whatsappConsentAt !== null && input.whatsappOptOutAt === null;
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
