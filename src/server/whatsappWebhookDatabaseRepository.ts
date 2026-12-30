import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { recordAuditTx } from './audit.ts';
import type {
  WhatsAppAccountStatusEvent,
  WhatsAppOptOutEvent,
} from './routes/whatsappWebhook.ts';
import {
  createWhatsAppWebhookRepository,
  type WhatsAppWebhookStore,
} from './whatsappWebhookRepository.ts';
import { resolveWhatsAppBillingTx } from './notificationCommerce.ts';

export function normalizeWhatsAppPhoneCandidates(rawPhone: string): string[] {
  const digits = (rawPhone || '').replace(/\D/g, '');
  if (!digits) return [];
  const candidates = new Set<string>();
  let p10 = '';
  if (digits.length === 12 && digits.startsWith('91')) {
    p10 = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    p10 = digits.slice(1);
  } else if (digits.length === 10) {
    p10 = digits;
  }
  if (/^\d{10}$/.test(p10)) {
    candidates.add(p10);
    candidates.add(`91${p10}`);
    candidates.add(`+91${p10}`);
    candidates.add(`0${p10}`);
  }
  if (digits.length >= 8 && digits.length <= 15) {
    candidates.add(digits);
    candidates.add(`+${digits}`);
  }
  return Array.from(candidates);
}

export function createWhatsAppOptOutHandler(
  deps: {
    database?: Pick<typeof db, 'transaction'>;
    auditWriter?: typeof recordAuditTx;
  } = {}
) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;

  return async (event: WhatsAppOptOutEvent): Promise<{ updatedCount: number }> => {
    const candidates = normalizeWhatsAppPhoneCandidates(event.from);
    if (candidates.length === 0) {
      return { updatedCount: 0 };
    }

    return database.transaction(async (tx) => {
      const matchedTenants = await tx
        .select({
          id: schema.tenants.id,
          organizationId: schema.tenants.organizationId,
        })
        .from(schema.tenants)
        .where(
          and(
            isNull(schema.tenants.deletedAt),
            eq(schema.tenants.whatsappNotificationConsent, true),
            inArray(schema.tenants.phone, candidates),
            ...(typeof event.organizationId === 'number'
              ? [eq(schema.tenants.organizationId, event.organizationId)]
              : [])
          )
        );

      if (matchedTenants.length === 0) {
        return { updatedCount: 0 };
      }

      const tenantIds = matchedTenants.map((t) => t.id);
      await tx
        .update(schema.tenants)
        .set({
          whatsappNotificationConsent: false,
          whatsappNotificationOptOutAt: event.occurredAt,
          updatedAt: new Date(),
        })
        .where(
          and(
            inArray(schema.tenants.id, tenantIds),
            isNull(schema.tenants.deletedAt),
            ...(typeof event.organizationId === 'number'
              ? [eq(schema.tenants.organizationId, event.organizationId)]
              : [])
          )
        );

      const byOrg = new Map<number, number[]>();
      for (const t of matchedTenants) {
        const list = byOrg.get(t.organizationId) ?? [];
        list.push(t.id);
        byOrg.set(t.organizationId, list);
      }

      for (const [organizationId, orgTenantIds] of byOrg.entries()) {
        await auditWriter(tx, {
          organizationId,
          actorUserId: null,
          actorName: 'WhatsApp Webhook',
          actorRole: 'SYSTEM',
          action: 'WHATSAPP_OPT_OUT_RECEIVED',
          entityType: 'TENANT',
          entityId: orgTenantIds[0]!,
          metadata: {
            keyword: event.keyword,
            matchedTenantCount: orgTenantIds.length,
            channel: 'WHATSAPP',
          },
        });
      }

      return { updatedCount: matchedTenants.length };
    });
  };
}

const databaseStore: WhatsAppWebhookStore = {
  resolveOrganizationByPhoneNumberId: async (phoneNumberId) => {
    const [row] = await db
      .select({
        organizationId: schema.organizationWhatsappConfigs.organizationId,
        phoneNumberId: schema.organizationWhatsappConfigs.phoneNumberId,
      })
      .from(schema.organizationWhatsappConfigs)
      .where(eq(schema.organizationWhatsappConfigs.phoneNumberId, phoneNumberId))
      .limit(1);
    return row ?? null;
  },
  findByProviderMessageId: async (messageId, organizationId) =>
    db
      .select({
        id: schema.notificationOutbox.id,
        organizationId: schema.notificationOutbox.organizationId,
        status: schema.notificationOutbox.status,
        providerStatusAt: schema.notificationOutbox.providerStatusAt,
        deliveredAt: schema.notificationOutbox.deliveredAt,
        readAt: schema.notificationOutbox.readAt,
      })
      .from(schema.notificationOutbox)
      .where(
        and(
          eq(schema.notificationOutbox.providerMessageId, messageId),
          eq(schema.notificationOutbox.channel, 'WHATSAPP'),
          ...(typeof organizationId === 'number'
            ? [eq(schema.notificationOutbox.organizationId, organizationId)]
            : [])
        )
      )
      .limit(2),
  updateMatchingRow: async ({
    id,
    organizationId,
    providerMessageId,
    currentStatus,
    currentProviderStatusAt,
    allowedStatuses,
    patch,
  }) => {
    return db.transaction(async tx => {
      const [updated] = await tx.update(schema.notificationOutbox).set(patch).where(
        and(
          eq(schema.notificationOutbox.id, id),
          eq(schema.notificationOutbox.organizationId, organizationId),
          eq(schema.notificationOutbox.providerMessageId, providerMessageId),
          eq(schema.notificationOutbox.channel, 'WHATSAPP'),
          eq(schema.notificationOutbox.status, currentStatus),
          currentProviderStatusAt
            ? eq(schema.notificationOutbox.providerStatusAt, currentProviderStatusAt)
            : isNull(schema.notificationOutbox.providerStatusAt),
          inArray(schema.notificationOutbox.status, allowedStatuses)
        )
      ).returning({ id: schema.notificationOutbox.id });
      if(!updated)return false;
      if(patch.status==='DELIVERED'||patch.status==='READ'||patch.status==='FAILED') await resolveWhatsAppBillingTx(tx,organizationId,id,patch.status,patch.updatedAt);
      return true;
    });
  },
  applyOptOut: createWhatsAppOptOutHandler(),
  applyAccountEvent: async (event: WhatsAppAccountStatusEvent) => {
    if (!event.wabaId && !event.displayPhoneNumber) return;
    const patch: Partial<typeof schema.organizationWhatsappConfigs.$inferInsert> = {
      updatedAt: new Date(),
      ...(event.qualityRating ? { qualityRating: event.qualityRating } : {}),
      ...(event.verifiedName ? { verifiedName: event.verifiedName } : {}),
      ...(event.status ? { status: event.status } : {}),
    };
    const filters = [
      ...(event.wabaId ? [eq(schema.organizationWhatsappConfigs.wabaId, event.wabaId)] : []),
      ...(event.displayPhoneNumber
        ? [eq(schema.organizationWhatsappConfigs.displayPhoneNumber, event.displayPhoneNumber)]
        : []),
    ];
    if (filters.length === 0) return;
    await db
      .update(schema.organizationWhatsappConfigs)
      .set(patch)
      .where(and(...filters));
  },
};

export const whatsappWebhookRepository = createWhatsAppWebhookRepository(databaseStore);
