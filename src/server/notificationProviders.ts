import { sendOutboxEmail, type OutboxEmailResult } from './mailer.ts';
import type { RentReminderKind } from './notificationPolicy.ts';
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
      if (nType !== 'RENT_REMINDER') {
        const subject =
          typeof input.payloadJson?.subject === 'string' && input.payloadJson.subject.trim()
            ? input.payloadJson.subject.trim()
            : `PGMantra notification - ${nType.replaceAll('_', ' ')}`;
        const text =
          typeof input.payloadJson?.text === 'string' && input.payloadJson.text.trim()
            ? input.payloadJson.text.trim()
            : typeof input.payloadJson?.body === 'string' && input.payloadJson.body.trim()
              ? input.payloadJson.body.trim()
              : `Update from ${input.propertyName || 'your hostel'} (${nType.replaceAll('_', ' ')}).`;
        return sendEmail(
          { to: input.recipient, subject, text },
          { idempotencyKey: input.idempotencyKey }
        );
      }
      return sendEmail(
        {
          to: input.recipient,
          subject:
            input.reminderKind === 'OVERDUE'
              ? `Overdue rent reminder - ${input.invoiceNumber}`
              : `Upcoming rent reminder - ${input.invoiceNumber}`,
          text: [
            `Rent reminder for invoice ${input.invoiceNumber}.`,
            `Amount due: ${input.amountDue}.`,
            `Due date: ${input.dueDate}.`,
          ].join('\n'),
        },
        { idempotencyKey: input.idempotencyKey }
      );
    },
    whatsapp: async (input) => {
      const nType = (input.notificationType || 'RENT_REMINDER').trim().toUpperCase();
      if (nType === 'PAYMENT_RECEIPT' || nType === 'PAYMENT_CONFIRMATION') {
        return sendWhatsApp({
          type: 'PAYMENT_CONFIRMATION',
          ...(input.organizationId !== undefined ? { organizationId: input.organizationId } : {}),
          recipient: input.recipient,
          propertyName: input.propertyName,
          amountPaid: Number(input.payloadJson?.amountPaid ?? input.amountDue ?? 0),
          paidDate: String(input.payloadJson?.paidDate ?? input.dueDate ?? ''),
          receiptNumber: String(input.payloadJson?.receiptNumber ?? input.invoiceNumber ?? ''),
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
