import { and, asc, eq, inArray, isNull, lte, lt, or, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import type { UserNotificationPrefs } from '../db/schema.ts';
import { addDaysYmd, reconcileInvoiceWithPayments } from '../lib/billing.ts';
import { sanitizeNotificationPrefs } from '../lib/studentPortalHelpers.ts';
import { isLogbookAutomationActive } from './logbookSetupPolicy.ts';
import { isActiveHostelProperty, isHistoricalTenantRecord } from './historicalLogbookPolicy.ts';
import { createNotificationProviders, type NotificationProviders } from './notificationProviders.ts';
import {
  createReminderIdempotencyKey,
  getRentReminderKind,
  isReminderConsentAllowed,
  type NotificationChannel,
  type RentReminderKind,
} from './notificationPolicy.ts';
import {
  processNotificationOutboxWithRepository,
  type NotificationContext,
  type NotificationOutboxRepository,
} from './notificationOutboxWorker.ts';
import { finalizeNotificationOutcomeTx, prepareNotificationDispatchTx } from './notificationCommerce.ts';
import { isEmailAddressSuppressedInOutbox } from './transactionalOutbox.ts';

function isReminderOptedIn(
  tenant: typeof schema.tenants.$inferSelect,
  channel: NotificationChannel,
  userPrefs: UserNotificationPrefs | null | undefined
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

function reminderPayload(invoiceId: number, kind: RentReminderKind) {
  return { invoiceId, reminderKind: kind };
}

export async function enqueueRentReminders(asOfDate: string): Promise<number> {
  const properties = await db.select().from(schema.properties).where(isNull(schema.properties.deletedAt));
  const activeProperties = properties.filter((p) => isActiveHostelProperty(p) && isLogbookAutomationActive(p));
  if (!activeProperties.length) return 0;

  const propertyIds = activeProperties.map((property) => property.id);
  const candidateDueDates = [addDaysYmd(asOfDate, 3), addDaysYmd(asOfDate, -1)];
  const invoices = await db
    .select()
    .from(schema.invoices)
    .where(
      and(
        inArray(schema.invoices.propertyId, propertyIds),
        inArray(schema.invoices.dueDate, candidateDueDates),
        eq(schema.invoices.source, 'NORMAL')
      )
    );
  if (!invoices.length) return 0;

  const invoiceIds = invoices.map((invoice) => invoice.id);
  const tenantIds = [...new Set(invoices.map((invoice) => invoice.tenantId))];
  const tenants = await db
    .select()
    .from(schema.tenants)
    .where(and(inArray(schema.tenants.id, tenantIds), isNull(schema.tenants.deletedAt)));
  if (!tenants.length) return 0;
  const userIds = tenants.map((tenant) => tenant.userId).filter((id): id is number => id !== null);
  const [payments, users] = await Promise.all([
    db
      .select()
      .from(schema.payments)
      .where(
        and(
          inArray(schema.payments.invoiceId, invoiceIds),
          eq(schema.payments.approvalStatus, 'APPROVED')
        )
      ),
    userIds.length
      ? db
          .select({ id: schema.users.id, notificationPrefs: schema.users.notificationPrefs })
          .from(schema.users)
          .where(inArray(schema.users.id, userIds))
      : Promise.resolve([]),
  ]);
  const propertyById = new Map(activeProperties.map((property) => [property.id, property]));
  const tenantById = new Map(tenants.map((tenant) => [tenant.id, tenant]));
  const userPrefsById = new Map(users.map((user) => [user.id, user.notificationPrefs]));
  const paymentsByInvoice = new Map<number, typeof payments>();
  for (const payment of payments) {
    const list = paymentsByInvoice.get(payment.invoiceId) ?? [];
    list.push(payment);
    paymentsByInvoice.set(payment.invoiceId, list);
  }

  const values: Array<typeof schema.notificationOutbox.$inferInsert> = [];
  for (const invoice of invoices) {
    const property = propertyById.get(invoice.propertyId);
    const tenant = tenantById.get(invoice.tenantId);
    if (
      !property?.logbookActivatedAt ||
      !isActiveHostelProperty(property) ||
      !tenant ||
      isHistoricalTenantRecord(tenant) ||
      invoice.isHistoricalImport ||
      invoice.source !== 'NORMAL' ||
      property.organizationId !== invoice.organizationId ||
      tenant.organizationId !== invoice.organizationId ||
      tenant.status === 'LEFT'
    ) {
      continue;
    }

    const reconciled = reconcileInvoiceWithPayments(
      invoice,
      paymentsByInvoice.get(invoice.id) ?? [],
      asOfDate
    );
    const kind = getRentReminderKind({
      dueDate: invoice.dueDate,
      asOfDate,
      balanceDue: reconciled.balanceDue,
      invoiceCreatedAt: invoice.createdAt,
      activatedAt: property.logbookActivatedAt,
      automationActive: isLogbookAutomationActive(property),
    });
    if (!kind) continue;

    const userPrefs = tenant.userId ? userPrefsById.get(tenant.userId) : null;
    for (const channel of ['WHATSAPP'] as const) {
      if (!isReminderOptedIn(tenant, channel, userPrefs)) continue;
      values.push({
        organizationId: invoice.organizationId,
        propertyId: property.id,
        tenantId: tenant.id,
        userId: tenant.userId,
        invoiceId: invoice.id,
        channel,
        notificationType: 'RENT_REMINDER',
        idempotencyKey: createReminderIdempotencyKey(invoice.id, kind, channel),
        payload: reminderPayload(invoice.id, kind),
      });
    }
    // Inbox delivery is part of event creation and does not depend on an
    // external channel being opted in or successfully delivered.
    if(tenant.userId)values.push({organizationId:invoice.organizationId,propertyId:property.id,tenantId:tenant.id,userId:tenant.userId,invoiceId:invoice.id,channel:'IN_APP',notificationType:'RENT_REMINDER',idempotencyKey:`rent-reminder:${invoice.id}:${kind.toLowerCase()}:in_app`,payload:reminderPayload(invoice.id,kind)});
  }

  if (!values.length) return 0;
  const invoiceNumberById = new Map(invoices.map((inv) => [inv.id, inv.invoiceNumber]));
  return db.transaction(async tx=>{
    const inserted=await tx.insert(schema.notificationOutbox).values(values).onConflictDoNothing({target:[schema.notificationOutbox.organizationId,schema.notificationOutbox.idempotencyKey]}).returning({id:schema.notificationOutbox.id,organizationId:schema.notificationOutbox.organizationId,userId:schema.notificationOutbox.userId,tenantId:schema.notificationOutbox.tenantId,channel:schema.notificationOutbox.channel,payload:schema.notificationOutbox.payload});
    const inboxRows=inserted.filter(row=>row.channel==='IN_APP'&&row.userId&&row.tenantId).map(row=>{
      const invId=typeof row.payload?.invoiceId==='number'?row.payload.invoiceId:-1;
      const invoiceLabel=invoiceNumberById.get(invId)??'your account';
      return {organizationId:row.organizationId,userId:row.userId!,tenantId:row.tenantId!,outboxId:row.id,type:'RENT_REMINDER',title:'Rent reminder',body:`A rent reminder is available for invoice ${invoiceLabel}.`,linkUrl:'/tenant?tab=payments'};
    });
    if(inboxRows.length)await tx.insert(schema.inAppNotifications).values(inboxRows).onConflictDoNothing();
    return inserted.length;
  });
}

export async function processNotificationOutbox(
  providers: NotificationProviders = createNotificationProviders(),
  now: Date = new Date(),
  limit: number = 50
) {
  const reclaimBefore = new Date(now.getTime() - 10 * 60_000);
  const repository: NotificationOutboxRepository = {
    findCandidates: async (at, staleBefore, batchLimit) =>
      db
        .select()
        .from(schema.notificationOutbox)
        .where(
          or(
            and(
              eq(schema.notificationOutbox.status, 'PENDING'),
              lte(schema.notificationOutbox.nextAttemptAt, at)
            ),
            and(
              eq(schema.notificationOutbox.status, 'PROCESSING'),
              lt(schema.notificationOutbox.updatedAt, staleBefore)
            )
          )
        )
        .orderBy(schema.notificationOutbox.nextAttemptAt, schema.notificationOutbox.id)
        .limit(batchLimit),
    claim: async (candidate, at, staleBefore) => {
      const [claimed] = await db
        .update(schema.notificationOutbox)
        .set({
          status: 'PROCESSING',
          attemptCount: sql`${schema.notificationOutbox.attemptCount} + 1`,
          updatedAt: at,
        })
        .where(
          and(
            eq(schema.notificationOutbox.id, candidate.id),
            eq(schema.notificationOutbox.organizationId, candidate.organizationId),
            eq(schema.notificationOutbox.idempotencyKey, candidate.idempotencyKey),
            or(
              and(
                eq(schema.notificationOutbox.status, 'PENDING'),
                lte(schema.notificationOutbox.nextAttemptAt, at)
              ),
              and(
                eq(schema.notificationOutbox.status, 'PROCESSING'),
                lt(schema.notificationOutbox.updatedAt, staleBefore)
              )
            )
          )
        )
        .returning();
      return claimed ?? null;
    },
    loadContext: async (claimed) => {
      const [[organization], [property], [invoice], [tenant]] = await Promise.all([
        db
          .select({
            whatsappAutomationEnabled: schema.organizations.whatsappAutomationEnabled,
            whatsappAutomationTriggers: schema.organizations.whatsappAutomationTriggers,
          })
          .from(schema.organizations)
          .where(eq(schema.organizations.id, claimed.organizationId))
          .limit(1),
        claimed.propertyId !== null
          ? db
              .select()
              .from(schema.properties)
              .where(
                and(
                  eq(schema.properties.id, claimed.propertyId),
                  eq(schema.properties.organizationId, claimed.organizationId),
                  isNull(schema.properties.deletedAt)
                )
              )
              .limit(1)
          : Promise.resolve([]),
        claimed.invoiceId !== null && claimed.tenantId !== null
          ? db
              .select()
              .from(schema.invoices)
              .where(
                and(
                  eq(schema.invoices.id, claimed.invoiceId),
                  eq(schema.invoices.organizationId, claimed.organizationId),
                  eq(schema.invoices.tenantId, claimed.tenantId)
                )
              )
              .limit(1)
          : Promise.resolve([]),
        claimed.tenantId !== null
          ? db
              .select()
              .from(schema.tenants)
              .where(
                and(
                  eq(schema.tenants.id, claimed.tenantId),
                  eq(schema.tenants.organizationId, claimed.organizationId),
                  isNull(schema.tenants.deletedAt)
                )
              )
              .limit(1)
          : Promise.resolve([]),
      ]);
      let approvedPayments: NotificationContext['approvedPayments'] = [];
      let notificationPrefs: UserNotificationPrefs | null = null;
      let userEmail: string | null = null;
      let userPhone: string | null = null;
      const targetUserId = claimed.userId ?? tenant?.userId ?? null;
      const [payments, targetUser] = await Promise.all([
        invoice
          ? db
              .select()
              .from(schema.payments)
              .where(
                and(
                  eq(schema.payments.invoiceId, invoice.id),
                  eq(schema.payments.organizationId, claimed.organizationId),
                  eq(schema.payments.approvalStatus, 'APPROVED')
                )
              )
          : Promise.resolve([]),
        targetUserId
          ? db
              .select({
                email: schema.users.email,
                phone: schema.users.phone,
                notificationPrefs: schema.users.notificationPrefs,
              })
              .from(schema.users)
              .where(
                and(
                  eq(schema.users.id, targetUserId),
                  eq(schema.users.organizationId, claimed.organizationId)
                )
              )
              .limit(1)
          : claimed.notificationType === 'SUBSCRIPTION_ALERT'
            ? db
                .select({
                  email: schema.users.email,
                  phone: schema.users.phone,
                  notificationPrefs: schema.users.notificationPrefs,
                })
                .from(schema.users)
                .where(
                  and(
                    eq(schema.users.organizationId, claimed.organizationId),
                    eq(schema.users.role, 'OWNER'),
                    eq(schema.users.isActive, true)
                  )
                )
                .orderBy(asc(schema.users.id))
                .limit(1)
            : Promise.resolve([]),
      ]);
      approvedPayments = payments;
      notificationPrefs = targetUser[0]?.notificationPrefs ?? null;
      userEmail = targetUser[0]?.email ?? null;
      userPhone = targetUser[0]?.phone ?? null;

      let emailSuppressed = false;
      if (claimed.channel === 'EMAIL') {
        const payloadRecipient =
          typeof claimed.payloadJson?.recipient === 'string' && claimed.payloadJson.recipient.trim()
            ? claimed.payloadJson.recipient.trim()
            : null;
        const emailTarget = payloadRecipient ?? tenant?.email ?? userEmail;
        if (emailTarget) {
          emailSuppressed = await isEmailAddressSuppressedInOutbox(emailTarget);
        }
      }

      return {
        organization: organization ?? null,
        property: property ?? null,
        invoice: invoice ?? null,
        tenant: tenant ?? null,
        approvedPayments,
        notificationPrefs,
        userEmail,
        userPhone,
        emailSuppressed,
      };
    },
    markSkipped: async (claimed, reason, at) => {
      return db.transaction(async (tx) => {
        const [updated] = await tx
          .update(schema.notificationOutbox)
          .set({ status: 'SKIPPED', lastError: reason, updatedAt: at })
          .where(
            and(
              eq(schema.notificationOutbox.id, claimed.id),
              eq(schema.notificationOutbox.organizationId, claimed.organizationId),
              eq(schema.notificationOutbox.status, 'PROCESSING'),
              eq(schema.notificationOutbox.updatedAt, claimed.updatedAt)
            )
          )
          .returning();
        if (!updated) return false;
        await finalizeNotificationOutcomeTx(tx, updated, 'SKIPPED', undefined, at);
        return true;
      });
    },
    markUnknown: async (claimed, at) => {
      const updated = await db
        .update(schema.notificationOutbox)
        .set({ status: 'UNKNOWN', updatedAt: at })
        .where(
          and(
            eq(schema.notificationOutbox.id, claimed.id),
            eq(schema.notificationOutbox.organizationId, claimed.organizationId),
            eq(schema.notificationOutbox.idempotencyKey, claimed.idempotencyKey),
            eq(schema.notificationOutbox.status, 'PROCESSING'),
            eq(schema.notificationOutbox.updatedAt, claimed.updatedAt)
          )
        )
        .returning({ id: schema.notificationOutbox.id });
      return updated.length === 1;
    },
    prepareDispatch: async (claimed, at) => db.transaction(tx => prepareNotificationDispatchTx(tx, claimed, at)),
    persistOutcome: async (claimed, update, billing) => {
      return db.transaction(async tx => {
        const [persisted] = await tx.update(schema.notificationOutbox).set({
          status: update.status,
          providerMessageId: update.providerMessageId,
          deliveredAt: update.deliveredAt,
          nextAttemptAt: update.nextAttemptAt,
          lastError: update.lastError,
          providerErrorCode: update.providerErrorCode ?? null,
          updatedAt: update.updatedAt,
        }).where(and(eq(schema.notificationOutbox.id, claimed.id),eq(schema.notificationOutbox.organizationId, claimed.organizationId),eq(schema.notificationOutbox.idempotencyKey, claimed.idempotencyKey),eq(schema.notificationOutbox.status, 'UNKNOWN'),eq(schema.notificationOutbox.updatedAt, now))).returning({id:schema.notificationOutbox.id});
        if(!persisted)return false;
        await finalizeNotificationOutcomeTx(tx,claimed,update.status,billing,update.updatedAt);
        const shouldCreateInAppRow =
          (claimed.channel === 'IN_APP' && update.status === 'SENT') ||
          (claimed.channel === 'WHATSAPP' &&
            update.status === 'SKIPPED' &&
            update.lastError &&
            !update.lastError.toLowerCase().includes('opted out'));
        if (shouldCreateInAppRow) {
          let recipientUserId = claimed.userId ?? null;
          if (!recipientUserId && claimed.tenantId) {
            const [tenantRow] = await tx
              .select({ userId: schema.tenants.userId })
              .from(schema.tenants)
              .where(
                and(
                  eq(schema.tenants.id, claimed.tenantId),
                  eq(schema.tenants.organizationId, claimed.organizationId)
                )
              )
              .limit(1);
            recipientUserId = tenantRow?.userId ?? null;
          }
          if (recipientUserId) {
            const reminderKind = claimed.payload?.reminderKind;
            const customSubject =
              typeof claimed.payloadJson?.subject === 'string' && claimed.payloadJson.subject.trim()
                ? claimed.payloadJson.subject.trim()
                : '';
            const title =
              customSubject ||
              (claimed.notificationType === 'RENT_REMINDER'
                ? reminderKind === 'OVERDUE'
                  ? 'Overdue rent reminder'
                  : 'Upcoming rent reminder'
                : claimed.notificationType.replaceAll('_', ' '));
            const body =
              typeof claimed.payloadJson?.body === 'string' && claimed.payloadJson.body.trim()
                ? claimed.payloadJson.body.trim()
                : claimed.notificationType === 'RENT_REMINDER'
                  ? 'You have a rent reminder pending in your hostel account.'
                  : `Notification update (${claimed.notificationType.replaceAll('_', ' ')}) from your hostel.`;
            const linkUrl =
              typeof claimed.payloadJson?.linkUrl === 'string' && claimed.payloadJson.linkUrl.trim()
                ? claimed.payloadJson.linkUrl.trim()
                : claimed.tenantId === null && claimed.notificationType === 'SUBSCRIPTION_ALERT'
                  ? '/dashboard/subscription-billing'
                  : claimed.notificationType === 'COMPLAINT_UPDATE'
                    ? claimed.tenantId
                      ? '/tenant?tab=complaints'
                      : '/dashboard/complaints'
                    : claimed.notificationType === 'NOTICE_BROADCAST'
                      ? '/tenant?tab=notices'
                      : claimed.notificationType === 'RENT_REMINDER' || claimed.notificationType === 'PAYMENT_RECEIPT'
                        ? claimed.tenantId
                          ? '/tenant?tab=payments'
                          : '/dashboard/billing'
                        : claimed.tenantId
                          ? '/tenant'
                          : '/dashboard';
            await tx
              .insert(schema.inAppNotifications)
              .values({
                organizationId: claimed.organizationId,
                userId: recipientUserId,
                tenantId: claimed.tenantId ?? null,
                outboxId: claimed.id,
                type: claimed.notificationType,
                title,
                body,
                status: 'UNREAD',
                linkUrl,
                createdAt: update.updatedAt,
              })
              .onConflictDoNothing();
          }
        }
        return true;
      });
    },
  };
  return processNotificationOutboxWithRepository(repository, providers, now, limit);
}
