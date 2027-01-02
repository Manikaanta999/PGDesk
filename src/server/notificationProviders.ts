import { emailTemplates } from './emailTemplates.ts';
import { sendOutboxEmail, type OutboxEmailResult } from './mailer.ts';
import { isEmailNotificationCategoryAllowed, type RentReminderKind } from './notificationPolicy.ts';
import {
  sendWhatsAppCloudMessage,
  type WhatsAppProviderResult,
} from './whatsappCloudApi.ts';

export interface ReminderNotificationInput {
  outboxId: number;
  organizationId?: number;
  notificationType?: string;
  idempotencyKey: string;
  recipient: string;
  propertyName: string;
  invoiceNumber: string;
  amountDue: number;
  dueDate: string;
  reminderKind: RentReminderKind;
  payloadJson?: Record<string, unknown> | null;
}

export interface NotificationProviders {
  email: (input: ReminderNotificationInput) => Promise<OutboxEmailResult>;
  whatsapp: (input: ReminderNotificationInput) => Promise<WhatsAppProviderResult>;
}

export function createNotificationProviders(
  sendEmail: typeof sendOutboxEmail = sendOutboxEmail,
  sendWhatsApp: typeof sendWhatsAppCloudMessage = sendWhatsAppCloudMessage
): NotificationProviders {
  return {
    email: async (input) => {
      const nType = (input.notificationType || 'RENT_REMINDER').trim().toUpperCase();
      if (!isEmailNotificationCategoryAllowed(nType)) {
        return {
          kind: 'rejected',
          channel: 'resend',
          status: 400,
          reason:
            'Email delivery is reserved for essential authentication, invitation, password-reset, and subscription alerts.',
        };
      }
      if (nType !== 'RENT_REMINDER') {
        const p = input.payloadJson ?? {};
        const customSubject =
          typeof p.subject === 'string' && p.subject.trim() ? p.subject.trim() : null;
        const customText =
          typeof p.text === 'string' && p.text.trim()
            ? p.text.trim()
            : typeof p.body === 'string' && p.body.trim()
              ? p.body.trim()
              : null;
        const customHtml =
          typeof p.html === 'string' && p.html.trim() ? p.html : null;

        if (customSubject && customText) {
          const html =
            customHtml ??
            emailTemplates.supportNotification({
              subject: customSubject,
              heading: customSubject,
              intro: customText,
              actionLabel: typeof p.actionLabel === 'string' ? p.actionLabel : undefined,
              actionUrl: typeof p.actionUrl === 'string' ? p.actionUrl : undefined,
            }).html;
          return sendEmail(
            { to: input.recipient, subject: customSubject, text: customText, html },
            { idempotencyKey: input.idempotencyKey }
          );
        }

        let rendered;
        if (nType === 'PASSWORD_RESET') {
          rendered = emailTemplates.passwordChangeSecurityAlert({
            recipientName: String(p.recipientName ?? 'User'),
            changedAt: String(p.changedAt ?? ''),
            actionLabelText: typeof p.actionLabelText === 'string' ? p.actionLabelText : undefined,
          });
        } else {
          rendered = emailTemplates.supportNotification({
            subject: `PGMantra notification - ${nType.replaceAll('_', ' ')}`,
            heading: nType.replaceAll('_', ' '),
            intro: `Update from ${input.propertyName || 'your hostel'} (${nType.replaceAll('_', ' ')}).`,
          });
        }
        return sendEmail(
          { to: input.recipient, subject: rendered.subject, text: rendered.text, html: rendered.html },
          { idempotencyKey: input.idempotencyKey }
        );
      }

      return {
        kind: 'rejected',
        channel: 'resend',
        status: 400,
        reason:
          'Email delivery is reserved for essential authentication, invitation, password-reset, and account security alerts.',
      };
    },
    whatsapp: async (input) => {
      const nType = (input.notificationType || 'RENT_REMINDER').trim().toUpperCase();
      if (nType === 'PAYMENT_RECEIPT' || nType === 'PAYMENT_CONFIRMATION') {
        const p = input.payloadJson ?? {};
        const noticeKind = typeof p.noticeKind === 'string' ? p.noticeKind.toUpperCase() : '';
        if (noticeKind === 'REJECTED' || noticeKind === 'REVERSED' || noticeKind === 'DISPUTED') {
          const alertTemplateKey = process.env.WHATSAPP_TEMPLATE_PAYMENT_ALERT?.trim();
          if (!alertTemplateKey) {
            return {
              kind: 'unavailable',
              channel: 'none',
              skipped: true,
              reason: `WhatsApp alert template not configured for payment ${noticeKind.toLowerCase()} notices.`,
            };
          }
          return sendWhatsApp({
            type: 'COMPLAINT_STATUS',
            ...(input.organizationId !== undefined ? { organizationId: input.organizationId } : {}),
            recipient: input.recipient,
            propertyName: input.propertyName,
            complaintTitle: String(p.subject ?? `Payment ${noticeKind.toLowerCase()} (${input.invoiceNumber})`),
            status: String(p.reason ?? noticeKind),
          });
        }
        const amountPaid = Number(p.amountPaid ?? input.amountDue ?? 0);
        const totalRent = typeof p.totalRent === 'number' ? p.totalRent : undefined;
        const previouslyPaid = typeof p.previouslyPaid === 'number' ? p.previouslyPaid : undefined;
        const remainingBalance = typeof p.remainingBalance === 'number' ? p.remainingBalance : undefined;
        return sendWhatsApp({
          type: 'PAYMENT_CONFIRMATION',
          ...(input.organizationId !== undefined ? { organizationId: input.organizationId } : {}),
          recipient: input.recipient,
          propertyName: input.propertyName,
          amountPaid,
          paidDate: String(p.paidDate ?? input.dueDate ?? ''),
          receiptNumber: String(p.receiptNumber ?? input.invoiceNumber ?? ''),
          ...(typeof p.tenantName === 'string' ? { tenantName: p.tenantName } : {}),
          ...(typeof p.invoiceNumber === 'string' ? { invoiceNumber: p.invoiceNumber } : { invoiceNumber: input.invoiceNumber }),
          ...(typeof p.paymentMethod === 'string' ? { paymentMethod: p.paymentMethod } : {}),
          ...(typeof p.periodLabel === 'string' ? { periodLabel: p.periodLabel } : {}),
          ...(typeof p.confirmationToken === 'string' ? { confirmationToken: p.confirmationToken } : {}),
          ...(totalRent !== undefined ? { totalRent } : {}),
          ...(previouslyPaid !== undefined ? { previouslyPaid } : {}),
          ...(remainingBalance !== undefined ? { remainingBalance } : {}),
        });
      }
      if (nType === 'TENANT_ADMISSION') {
        return sendWhatsApp({
          type: 'TENANT_ADMISSION',
          ...(input.organizationId !== undefined ? { organizationId: input.organizationId } : {}),
          recipient: input.recipient,
          propertyName: input.propertyName,
          tenantName: String(input.payloadJson?.tenantName ?? 'Resident'),
          roomLabel: String(input.payloadJson?.roomLabel ?? 'Assigned room'),
          joinDate: String(input.payloadJson?.joinDate ?? input.dueDate ?? ''),
        });
      }
      if (nType === 'TENANT_INVITATION') {
        const invitationUrl = String(input.payloadJson?.invitationUrl ?? '').trim();
        const invitationToken = String(input.payloadJson?.invitationToken ?? '').trim();
        if (!invitationUrl && !invitationToken) {
          return {
            kind: 'unavailable',
            channel: 'none',
            skipped: true,
            reason: 'Missing invitation token or URL for WhatsApp tenant invitation.',
          };
        }
        return sendWhatsApp({
          type: 'TENANT_INVITATION',
          ...(input.organizationId !== undefined ? { organizationId: input.organizationId } : {}),
          recipient: input.recipient,
          propertyName: String(input.payloadJson?.propertyName ?? input.propertyName ?? 'Your Hostel'),
          tenantName: String(input.payloadJson?.tenantName ?? 'Resident'),
          roomLabel: String(input.payloadJson?.roomLabel ?? input.propertyName ?? 'Student Portal'),
          ...(invitationUrl ? { invitationUrl } : {}),
          ...(invitationToken ? { token: invitationToken } : {}),
        });
      }
      if (nType === 'COMPLAINT_UPDATE' || nType === 'COMPLAINT_STATUS') {
        return sendWhatsApp({
          type: 'COMPLAINT_STATUS',
          ...(input.organizationId !== undefined ? { organizationId: input.organizationId } : {}),
          recipient: input.recipient,
          propertyName: input.propertyName,
          complaintTitle: String(input.payloadJson?.complaintTitle ?? 'Support request'),
          status: String(input.payloadJson?.status ?? 'UPDATED'),
        });
      }
      if (nType === 'SUBSCRIPTION_ALERT') {
        const p = input.payloadJson ?? {};
        const eventKind = String(p.eventKind ?? 'BILLING_ALERT').trim().toUpperCase();
        const orgName = String(p.organizationName ?? input.propertyName ?? 'Your Hostel');
        const amountRupees = String(p.amountRupees ?? '').trim();
        const invoiceNumber = String(p.invoiceNumber ?? input.invoiceNumber ?? '').trim();
        const actionDate = String(
          p.paidDate ?? p.expiresAt ?? p.expiredAt ?? input.dueDate ?? new Date().toISOString().slice(0, 10)
        );
        const summaryLine =
          eventKind === 'PAYMENT_RECEIPT'
            ? `Subscription payment received${amountRupees ? ` (${amountRupees})` : ''}`
            : eventKind === 'RENEWAL_CONFIRMATION'
              ? `Subscription renewed${amountRupees ? ` (${amountRupees})` : ''}`
              : eventKind === 'PAYMENT_FAILURE'
                ? `Subscription payment failed: ${String(p.reason ?? 'Please retry payment')}`
                : eventKind === 'EXPIRED'
                  ? 'PGMantra subscription expired'
                  : eventKind === 'EXPIRY_WARNING' || eventKind === 'RENEWAL_REMINDER'
                    ? `Subscription renewal due in ${Number(p.daysLeft ?? 3)} day(s)`
                    : 'PGMantra billing update';
        const referenceValue = invoiceNumber || amountRupees || orgName;
        return sendWhatsApp(
          {
            type: 'SUBSCRIPTION_ALERT',
            ...(input.organizationId !== undefined ? { organizationId: input.organizationId } : {}),
            recipient: input.recipient,
            propertyName: orgName,
            eventKind,
            summaryLine,
            referenceValue,
            actionDate,
          },
          { routePolicy: 'PLATFORM_ONLY' }
        );
      }
      if (nType !== 'RENT_REMINDER') {
        return {
          kind: 'unavailable',
          channel: 'none',
          skipped: true,
          reason: `WhatsApp template is not configured for ${nType}.`,
        };
      }
      return sendWhatsApp({
        type: 'RENT_REMINDER',
        ...(input.organizationId !== undefined ? { organizationId: input.organizationId } : {}),
        recipient: input.recipient,
        propertyName: input.propertyName,
        invoiceNumber: input.invoiceNumber,
        amountDue: input.amountDue,
        dueDate: input.dueDate,
        reminderKind: input.reminderKind === 'OVERDUE' ? 'OVERDUE' : 'BEFORE_DUE',
      });
    },
  };
}
