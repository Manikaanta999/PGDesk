import type {
  WhatsAppAccountStatusEvent,
  WhatsAppDeliveryStatus,
  WhatsAppOptOutEvent,
  WhatsAppStatusUpdate,
  WhatsAppWebhookRepository,
} from './routes/whatsappWebhook.ts';

export interface WhatsAppOutboxMatch {
  id: number;
  organizationId: number;
  status: string;
  providerStatusAt: Date | null;
  deliveredAt: Date | null;
  readAt: Date | null;
}

export interface WhatsAppOutboxStatusPatch {
  status: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';
  updatedAt: Date;
  providerStatusAt: Date;
  deliveredAt?: Date;
  readAt?: Date;
  lastError: string | null;
  providerErrorCode?: string | null;
}

export interface WhatsAppWebhookStore {
  resolveOrganizationByPhoneNumberId?: (
    phoneNumberId: string
  ) => Promise<{ organizationId: number; phoneNumberId: string } | null>;
  findByProviderMessageId: (
    messageId: string,
    organizationId?: number | null
  ) => Promise<WhatsAppOutboxMatch[]>;
  updateMatchingRow: (input: {
    id: number;
    organizationId: number;
    providerMessageId: string;
    currentStatus: string;
    currentProviderStatusAt: Date | null;
    allowedStatuses: string[];
    patch: WhatsAppOutboxStatusPatch;
  }) => Promise<boolean>;
  applyOptOut?: (event: WhatsAppOptOutEvent) => Promise<{ updatedCount: number }>;
  applyAccountEvent?: (event: WhatsAppAccountStatusEvent) => Promise<void>;
}

function getTargetStatus(status: WhatsAppDeliveryStatus): WhatsAppOutboxStatusPatch['status'] {
  switch (status) {
    case 'sent':
      return 'SENT';
    case 'delivered':
      return 'DELIVERED';
    case 'read':
      return 'READ';
    case 'failed':
      return 'FAILED';
  }
}

function getAllowedCurrentStatuses(status: WhatsAppDeliveryStatus): string[] {
  switch (status) {
    case 'sent':
      return ['UNKNOWN', 'SENT'];
    case 'delivered':
      return ['UNKNOWN', 'SENT', 'FAILED', 'DELIVERED'];
    case 'read':
      return ['UNKNOWN', 'SENT', 'DELIVERED', 'FAILED', 'READ'];
    case 'failed':
      return ['UNKNOWN', 'SENT', 'FAILED'];
  }
}

function getStatusRank(status: string): number | null {
  switch (status) {
    case 'UNKNOWN':
      return 0;
    case 'SENT':
      return 1;
    case 'FAILED':
      return 2;
    case 'DELIVERED':
      return 3;
    case 'READ':
      return 4;
    default:
      return null;
  }
}

export function createWhatsAppWebhookRepository(
  store: WhatsAppWebhookStore
): WhatsAppWebhookRepository {
  return {
    ...(store.resolveOrganizationByPhoneNumberId
      ? { resolveOrganizationByPhoneNumberId: store.resolveOrganizationByPhoneNumberId }
      : {}),
    applyStatusUpdate: async (update: WhatsAppStatusUpdate) => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const matches = await store.findByProviderMessageId(
          update.messageId,
          update.organizationId
        );
        if (matches.length === 0) return 'not_found';
        if (matches.length !== 1) return 'ambiguous';

        const current = matches[0]!;
        const currentRank = getStatusRank(current.status);
        const targetStatus = getTargetStatus(update.status);
        const targetRank = getStatusRank(targetStatus);
        const allowedStatuses = getAllowedCurrentStatuses(update.status);
        const previousTimestamp = current.providerStatusAt?.getTime();
        const incomingTimestamp = update.occurredAt.getTime();
        if (
          currentRank === null ||
          targetRank === null ||
          !allowedStatuses.includes(current.status) ||
          (previousTimestamp !== undefined && incomingTimestamp < previousTimestamp) ||
          (previousTimestamp === incomingTimestamp && targetRank <= currentRank) ||
          targetRank < currentRank
        ) {
          return 'ignored';
        }

        const updated = await store.updateMatchingRow({
          id: current.id,
          organizationId: current.organizationId,
          providerMessageId: update.messageId,
          currentStatus: current.status,
          currentProviderStatusAt: current.providerStatusAt,
          allowedStatuses,
          patch: {
            status: targetStatus,
            updatedAt: new Date(),
            providerStatusAt: update.occurredAt,
            ...(update.status === 'delivered' || update.status === 'read'
              ? { deliveredAt: current.deliveredAt ?? update.occurredAt }
              : {}),
            ...(update.status === 'read'
              ? { readAt: current.readAt ?? update.occurredAt }
              : {}),
            lastError:
              update.status === 'failed'
                ? update.errorMessage ?? 'Meta reported delivery failure.'
                : null,
            ...(update.status === 'failed' && update.errorCode
              ? { providerErrorCode: update.errorCode }
              : update.status === 'delivered' || update.status === 'read'
                ? { providerErrorCode: null }
                : {}),
          },
        });
        if (updated) return 'applied';
      }
      return 'retry';
    },
    ...(store.applyOptOut ? { applyOptOut: store.applyOptOut } : {}),
    ...(store.applyAccountEvent ? { applyAccountEvent: store.applyAccountEvent } : {}),
  };
}
