import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import { Router } from 'express';
import { db, schema } from '../../db/index.ts';
import { checkRateLimit, hashToken } from '../../lib/security.ts';
import { normalizePhone10 } from '../../lib/authRoles.ts';
import { invitationAcceptGoogleSchema, invitationAcceptSchema } from '../../lib/validation.ts';
import { AuthRequest, issueUserSession, requireAuth, requireRole } from '../../middleware/auth.ts';
import { canAccessProperty, getAllowedPropertyIds } from '../../middleware/propertyAccess.ts';
import { validateEmailForAccountFlow } from '../emailValidation.ts';
import { enqueueOutboxNotificationSafe } from '../transactionalOutbox.ts';
import { z } from 'zod';
import {
  acceptInvitation,
  acceptInvitationWithGoogle,
  createInvitation,
  createInvitationTx,
  deliverInvitation,
  getInvitationUrl,
  inspectInvitationToken,
  InvitationConflictError,
  revokeInvitation,
} from '../invitations.ts';
import {
  assertOrgAndPlatformInviteCapacity,
  EmailDailyQuotaExceededError,
  getEmailAndInviteQuotaStatus,
  ORG_TENANT_INVITE_DAILY_LIMIT,
  runWithOrgInviteQuotaLock,
} from '../emailQuota.ts';
import { isEmailDeliveryConfigured } from '../mailer.ts';
import type { InvitationRole } from '../../lib/invitationPolicy.ts';
import { isLogbookAutomationActive } from '../logbookSetupPolicy.ts';
import { logServerError } from '../safeLogger.ts';

async function markInvitationDeliveryFailed(invitationId: number, organizationId: number): Promise<void> {
  await db
    .update(schema.invitations)
    .set({ idempotencyKey: 'delivery-failed' })
    .where(
      and(
        eq(schema.invitations.id, invitationId),
        eq(schema.invitations.organizationId, organizationId)
      )
    );
}

const inviteChannelSchema = z.enum(['WHATSAPP', 'EMAIL', 'BOTH']);
type InviteChannel = z.infer<typeof inviteChannelSchema>;

function buildWhatsappShareUrl(phone: string | null | undefined, message: string): string | undefined {
  const p10 = normalizePhone10(phone);
  if (p10.length !== 10) return undefined;
  return `https://wa.me/91${p10}?text=${encodeURIComponent(message)}`;
}

function buildTenantWhatsappInviteMessage(params: {
  tenantName: string;
  propertyName: string;
  invitationUrl: string;
}): string {
  return `Hi ${params.tenantName}, your ${params.propertyName} Student Portal account is ready! Activate your login using this secure link (valid 24 hours): ${params.invitationUrl}`;
}

const bulkTenantInviteSchema = z.object({
  tenantIds: z.array(z.coerce.number().int().positive()).min(1, 'Select at least one student').max(100, 'Select at most 100 students per batch'),
  channel: inviteChannelSchema.optional(),
  sendWhatsapp: z.boolean().optional(),
});

export const invitationsRouter = Router();

const tokenLookupSchema = z.object({ token: z.string().trim().min(10).max(256) });

async function handleValidateInvitationToken(tokenRaw: string, ip: string, res: import('express').Response) {
  const parsed = tokenLookupSchema.safeParse({ token: tokenRaw });
  if (!parsed.success) {
    return res.status(400).json({ valid: false, status: 'INVALID', error: 'This invitation link is invalid.' });
  }
  if (!(await checkRateLimit(`invite-validate:${ip}`, 40, 15 * 60 * 1000))) {
    return res.status(429).json({ valid: false, status: 'INVALID', error: 'Too many invitation checks. Try again shortly.' });
  }
  const inspected = await inspectInvitationToken(parsed.data.token);
  if (!inspected.valid) {
    return res.status(inspected.status === 'INVALID' ? 404 : 410).json(inspected);
  }
  return res.json(inspected);
}

invitationsRouter.post('/validate', async (req, res) => {
  try {
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    return await handleValidateInvitationToken(token, req.ip || 'unknown', res);
  } catch (err) {
    logServerError('invitations.validate_failed', err, { req, res });
    return res.status(500).json({ valid: false, status: 'INVALID', error: 'Invitation check failed.' });
  }
});

invitationsRouter.get('/validate', async (req, res) => {
  try {
    const headerToken = req.header('x-invitation-token') || '';
    const queryToken = typeof req.query?.token === 'string' ? req.query.token : '';
    return await handleValidateInvitationToken(headerToken || queryToken, req.ip || 'unknown', res);
  } catch (err) {
    logServerError('invitations.validate_failed', err, { req, res });
    return res.status(500).json({ valid: false, status: 'INVALID', error: 'Invitation check failed.' });
  }
});

invitationsRouter.post(
  '/accept',
  async (req, res) => {
    const parsed = invitationAcceptSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invitation is invalid or expired.' });
    }

    const ip = req.ip || 'unknown';
    const tokenKey = hashToken(parsed.data.token);
    try {
      if (
        !(await checkRateLimit(`invitation-accept-ip:${ip}`, 20, 15 * 60 * 1000)) ||
        !(await checkRateLimit(`invitation-accept-token:${tokenKey}`, 8, 15 * 60 * 1000))
      ) {
        return res.status(429).json({ error: 'Too many invitation attempts. Please try again later.' });
      }

      const accepted = await acceptInvitation(
        parsed.data.token,
        parsed.data.password,
        parsed.data.email || null
      );
      if (!accepted) {
        return res.status(400).json({ error: 'Invitation is invalid or expired.' });
      }

      const { token, cookieOnly } = await issueUserSession(req, res, {
        id: accepted.user.id,
        organizationId: accepted.user.organizationId,
        role: accepted.user.role,
        tokenVersion: accepted.user.tokenVersion ?? 1,
      });

      return res.json({
        token: cookieOnly ? undefined : token,
        cookieOnly,
        user: {
          id: accepted.user.id,
          organizationId: accepted.user.organizationId,
          name: accepted.user.name,
          email: accepted.user.email,
          phone: accepted.user.phone,
          photoUrl: accepted.user.photoUrl,
          role: accepted.user.role,
          assignedPropertyIds: accepted.user.assignedPropertyIds,
        },
        organization: accepted.organization,
      });
    } catch (err) {
      if (err instanceof InvitationConflictError) {
        return res.status(err.status).json({ error: err.message });
      }
      logServerError('invitations.accept_failed', err, { req, res });
      return res.status(500).json({ error: 'Invitation could not be accepted. Please try again.' });
    }
  }
);

invitationsRouter.post('/accept-google', async (req, res) => {
  const parsed = invitationAcceptGoogleSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid Google invitation activation request.' });
  }

  const ip = req.ip || 'unknown';
  const tokenKey = hashToken(parsed.data.token);
  try {
    if (
      !(await checkRateLimit(`invitation-accept-ip:${ip}`, 20, 15 * 60 * 1000)) ||
      !(await checkRateLimit(`invitation-accept-token:${tokenKey}`, 8, 15 * 60 * 1000))
    ) {
      return res.status(429).json({ error: 'Too many invitation attempts. Please try again later.' });
    }

    const result = await acceptInvitationWithGoogle({
      token: parsed.data.token,
      firebaseIdToken: parsed.data.firebaseIdToken,
    });
    if (result.kind === 'ERROR') {
      return res.status(result.status).json({ code: result.code, error: result.error });
    }

    const { token, cookieOnly } = await issueUserSession(
      req,
      res,
      {
        id: result.user.id,
        organizationId: result.user.organizationId,
        role: result.user.role,
        tokenVersion: result.user.tokenVersion ?? 1,
      },
      undefined,
      'GOOGLE'
    );

    return res.json({
      token: cookieOnly ? undefined : token,
      cookieOnly,
      user: {
        id: result.user.id,
        organizationId: result.user.organizationId,
        name: result.user.name,
        email: result.user.email,
        phone: result.user.phone,
        photoUrl: result.user.photoUrl,
        role: result.user.role,
        assignedPropertyIds: result.user.assignedPropertyIds,
      },
      organization: result.organization,
    });
  } catch (err) {
    logServerError('invitations.accept_google_failed', err, { req, res });
    return res.status(500).json({ error: 'Google invitation activation failed. Please try again.' });
  }
});

invitationsRouter.get(
  '/tenants/quota',
  requireAuth,
  requireRole('OWNER', 'MANAGER'),
  async (req: AuthRequest, res) => {
    const actor = req.user!;
    try {
      const emailConfigured = isEmailDeliveryConfigured();
      const quota = await getEmailAndInviteQuotaStatus({
        organizationId: actor.organizationId,
        emailDeliveryActive: emailConfigured,
      });
      return res.json({ quota, emailConfigured });
    } catch (err) {
      logServerError('invitations.quota_fetch_failed', err, {
        req,
        res,
        actorId: actor.id,
        organizationId: actor.organizationId,
      });
      return res.status(500).json({ error: 'Failed to load invitation quota.' });
    }
  }
);

invitationsRouter.get(
  '/tenants/eligible',
  requireAuth,
  requireRole('OWNER', 'MANAGER'),
  async (req: AuthRequest, res) => {
    const actor = req.user!;
    try {
      const propertyIdParam = req.query.propertyId ? Number(req.query.propertyId) : null;
      const requestedChannelRaw = typeof req.query.channel === 'string' ? req.query.channel.toUpperCase() : null;
      const [orgRow, orgProps] = await Promise.all([
        db
          .select({ defaultTenantInviteChannel: schema.organizations.defaultTenantInviteChannel })
          .from(schema.organizations)
          .where(eq(schema.organizations.id, actor.organizationId))
          .limit(1)
          .then((r) => r[0]),
        db
          .select({
            id: schema.properties.id,
            name: schema.properties.name,
            automationEnabled: schema.properties.automationEnabled,
            logbookActivatedAt: schema.properties.logbookActivatedAt,
            logbookActivatedByUserId: schema.properties.logbookActivatedByUserId,
          })
          .from(schema.properties)
          .where(and(eq(schema.properties.organizationId, actor.organizationId), isNull(schema.properties.deletedAt))),
      ]);
      const defaultChannel: InviteChannel =
        orgRow?.defaultTenantInviteChannel === 'EMAIL' || orgRow?.defaultTenantInviteChannel === 'BOTH'
          ? orgRow.defaultTenantInviteChannel
          : 'WHATSAPP';
      const parsedChannel = inviteChannelSchema.safeParse(requestedChannelRaw);
      const effectiveChannel: InviteChannel = parsedChannel.success ? parsedChannel.data : defaultChannel;

      const allowedIds = getAllowedPropertyIds(actor, orgProps.map((p) => p.id));
      if (propertyIdParam !== null) {
        if (!Number.isSafeInteger(propertyIdParam) || propertyIdParam < 1 || !allowedIds.includes(propertyIdParam)) {
          return res.status(403).json({ error: 'Access denied to this hostel.' });
        }
      }
      const targetPropIds = propertyIdParam !== null ? [propertyIdParam] : allowedIds;
      const emailConfigured = isEmailDeliveryConfigured();
      const quota = await getEmailAndInviteQuotaStatus({
        organizationId: actor.organizationId,
        emailDeliveryActive: emailConfigured,
      });

      if (targetPropIds.length === 0) {
        return res.json({ tenants: [], quota, emailConfigured, defaultChannel, effectiveChannel });
      }

      const now = new Date();
      const [tenantRows, beds, rooms, activeInvites] = await Promise.all([
        db
          .select({
            id: schema.tenants.id,
            name: schema.tenants.name,
            email: schema.tenants.email,
            phone: schema.tenants.phone,
            propertyId: schema.tenants.propertyId,
            bedId: schema.tenants.bedId,
            userId: schema.tenants.userId,
            status: schema.tenants.status,
            recordSource: schema.tenants.recordSource,
            accountLinkStatus: schema.tenants.accountLinkStatus,
          })
          .from(schema.tenants)
          .where(
            and(
              eq(schema.tenants.organizationId, actor.organizationId),
              inArray(schema.tenants.propertyId, targetPropIds),
              inArray(schema.tenants.status, ['ACTIVE', 'NOTICE']),
              isNull(schema.tenants.deletedAt)
            )
          )
          .orderBy(desc(schema.tenants.createdAt)),
        db
          .select({ id: schema.beds.id, roomId: schema.beds.roomId, bedLabel: schema.beds.bedLabel })
          .from(schema.beds)
          .where(
            and(
              eq(schema.beds.organizationId, actor.organizationId),
              inArray(schema.beds.propertyId, targetPropIds)
            )
          ),
        db
          .select({ id: schema.rooms.id, roomNumber: schema.rooms.roomNumber })
          .from(schema.rooms)
          .where(
            and(
              eq(schema.rooms.organizationId, actor.organizationId),
              inArray(schema.rooms.propertyId, targetPropIds)
            )
          ),
        db
          .select({
            tenantId: schema.invitations.tenantId,
            expiresAt: schema.invitations.expiresAt,
            createdAt: schema.invitations.createdAt,
          })
          .from(schema.invitations)
          .where(
            and(
              eq(schema.invitations.organizationId, actor.organizationId),
              eq(schema.invitations.role, 'TENANT'),
              isNull(schema.invitations.acceptedAt),
              isNull(schema.invitations.revokedAt),
              isNull(schema.invitations.expiredAt),
              gt(schema.invitations.expiresAt, now)
            )
          ),
      ]);

      const propMap = new Map(orgProps.map((p) => [p.id, p]));
      const bedMap = new Map(beds.map((b) => [b.id, b]));
      const roomMap = new Map(rooms.map((r) => [r.id, r]));
      const pendingByTenant = new Map<number, Date>();
      for (const inv of activeInvites) {
        if (inv.tenantId && !pendingByTenant.has(inv.tenantId)) {
          pendingByTenant.set(inv.tenantId, inv.createdAt);
        }
      }

      const items = tenantRows
        .filter((t) => (t.recordSource ?? 'LIVE') !== 'HISTORICAL_IMPORT' && t.userId === null)
        .map((t) => {
          const prop = propMap.get(t.propertyId);
          const bed = t.bedId ? bedMap.get(t.bedId) : undefined;
          const room = bed ? roomMap.get(bed.roomId) : undefined;
          const logbookActive = prop ? isLogbookAutomationActive(prop) : false;
          const hasEmail = Boolean(t.email?.trim());
          const hasPhone = normalizePhone10(t.phone).length === 10;
          let canInvite = true;
          let skipReason: string | null = null;
          if (!logbookActive) {
            canInvite = false;
            skipReason = 'Logbook setup required for this hostel';
          } else if (effectiveChannel === 'WHATSAPP' && !hasPhone) {
            canInvite = false;
            skipReason = 'Missing 10-digit mobile number';
          } else if (effectiveChannel === 'EMAIL' && !hasEmail) {
            canInvite = false;
            skipReason = 'Missing email address';
          } else if (effectiveChannel === 'BOTH' && !hasPhone && !hasEmail) {
            canInvite = false;
            skipReason = 'Add mobile number or email';
          }
          return {
            id: t.id,
            name: t.name,
            email: t.email,
            phone: t.phone,
            propertyId: t.propertyId,
            propertyName: prop?.name || '',
            roomNumber: room?.roomNumber || '',
            bedLabel: bed?.bedLabel || '',
            status: t.status,
            accountLinkStatus: t.accountLinkStatus,
            hasPendingInvite: pendingByTenant.has(t.id),
            lastInvitedAt: pendingByTenant.get(t.id)?.toISOString() ?? null,
            canInvite,
            skipReason,
          };
        });

      return res.json({ tenants: items, quota, emailConfigured, defaultChannel, effectiveChannel });
    } catch (err) {
      logServerError('invitations.eligible_fetch_failed', err, {
        req,
        res,
        actorId: actor.id,
        organizationId: actor.organizationId,
      });
      return res.status(500).json({ error: 'Failed to load students for bulk invitations.' });
    }
  }
);

invitationsRouter.post(
  '/tenants/bulk',
  requireAuth,
  requireRole('OWNER', 'MANAGER'),
  async (req: AuthRequest, res) => {
    const actor = req.user!;
    const parsed = bulkTenantInviteSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid invitation selection.' });
    }

    if (!(await checkRateLimit(`tenant-bulk-invite:${actor.id}`, 12, 15 * 60 * 1000))) {
      return res.status(429).json({ error: 'Too many bulk invitation requests. Please wait a few minutes.' });
    }

    const uniqueIds = Array.from(new Set(parsed.data.tenantIds)).slice(0, ORG_TENANT_INVITE_DAILY_LIMIT);

    try {
      const [orgRow, orgProps, selectedTenants] = await Promise.all([
        db
          .select({
            name: schema.organizations.name,
            defaultTenantInviteChannel: schema.organizations.defaultTenantInviteChannel,
          })
          .from(schema.organizations)
          .where(eq(schema.organizations.id, actor.organizationId))
          .limit(1)
          .then((r) => r[0]),
        db
          .select({
            id: schema.properties.id,
            name: schema.properties.name,
            automationEnabled: schema.properties.automationEnabled,
            logbookActivatedAt: schema.properties.logbookActivatedAt,
            logbookActivatedByUserId: schema.properties.logbookActivatedByUserId,
          })
          .from(schema.properties)
          .where(and(eq(schema.properties.organizationId, actor.organizationId), isNull(schema.properties.deletedAt))),
        db
          .select()
          .from(schema.tenants)
          .where(
            and(
              eq(schema.tenants.organizationId, actor.organizationId),
              inArray(schema.tenants.id, uniqueIds),
              isNull(schema.tenants.deletedAt)
            )
          ),
      ]);

      const orgDefaultChannel: InviteChannel =
        orgRow?.defaultTenantInviteChannel === 'EMAIL' || orgRow?.defaultTenantInviteChannel === 'BOTH'
          ? orgRow.defaultTenantInviteChannel
          : 'WHATSAPP';
      let effectiveChannel: InviteChannel = parsed.data.channel ?? orgDefaultChannel;
      if (parsed.data.sendWhatsapp === true && effectiveChannel === 'EMAIL') {
        effectiveChannel = 'BOTH';
      }

      const propMap = new Map(orgProps.map((p) => [p.id, p]));
      const tenantMap = new Map(selectedTenants.map((t) => [t.id, t]));
      const bedIds = selectedTenants.map((t) => t.bedId).filter((id): id is number => Boolean(id));
      const bedRows =
        bedIds.length > 0
          ? await db
              .select({
                bedId: schema.beds.id,
                bedLabel: schema.beds.bedLabel,
                roomNumber: schema.rooms.roomNumber,
              })
              .from(schema.beds)
              .innerJoin(schema.rooms, eq(schema.beds.roomId, schema.rooms.id))
              .where(and(eq(schema.beds.organizationId, actor.organizationId), inArray(schema.beds.id, bedIds)))
          : [];
      const bedRoomMap = new Map(bedRows.map((b) => [b.bedId, b]));

      type BulkItemResult = {
        tenantId: number;
        name: string;
        email: string | null;
        phone?: string | null;
        deliveryChannel?: InviteChannel;
        status: 'SENT' | 'SKIPPED' | 'FAILED';
        reason?: string;
        invitationUrl?: string;
        whatsappShareUrl?: string;
      };

      const skippedResults: BulkItemResult[] = [];
      const eligibleQueue: Array<{
        tenant: typeof schema.tenants.$inferSelect;
        propertyName: string;
        normalizedEmail: string | null;
        normalizedPhone: string | null;
        willSendEmail: boolean;
        willSendWhatsapp: boolean;
        deliveryChannel: InviteChannel;
        roomLabel?: string;
      }> = [];

      for (const id of uniqueIds) {
        const tenant = tenantMap.get(id);
        const prop = tenant ? propMap.get(tenant.propertyId) : undefined;
        if (!tenant || !prop || !canAccessProperty(actor, tenant.propertyId)) {
          skippedResults.push({
            tenantId: id,
            name: tenant?.name || `Student #${id}`,
            email: tenant?.email ?? null,
            status: 'SKIPPED',
            reason: 'Student record not accessible in your scope.',
          });
          continue;
        }
        if (!isLogbookAutomationActive(prop)) {
          skippedResults.push({
            tenantId: tenant.id,
            name: tenant.name,
            email: tenant.email,
            status: 'SKIPPED',
            reason: 'Archived or deleted hostel cannot issue invitations.',
          });
          continue;
        }
        if (tenant.userId !== null) {
          skippedResults.push({
            tenantId: tenant.id,
            name: tenant.name,
            email: tenant.email,
            status: 'SKIPPED',
            reason: 'Student already has an active portal account.',
          });
          continue;
        }
        if ((tenant.recordSource ?? 'LIVE') === 'HISTORICAL_IMPORT') {
          skippedResults.push({
            tenantId: tenant.id,
            name: tenant.name,
            email: tenant.email,
            status: 'SKIPPED',
            reason: 'Historical stay record cannot be invited.',
          });
          continue;
        }
        if (tenant.status !== 'ACTIVE' && tenant.status !== 'NOTICE') {
          skippedResults.push({
            tenantId: tenant.id,
            name: tenant.name,
            email: tenant.email,
            status: 'SKIPPED',
            reason: 'Only active or notice-period residents can be invited.',
          });
          continue;
        }

        const p10 = normalizePhone10(tenant.phone);
        const normalizedPhone = p10.length === 10 ? p10 : null;
        let normalizedEmail: string | null = null;
        if (tenant.email?.trim()) {
          const emailCheck = await validateEmailForAccountFlow(tenant.email);
          if (emailCheck.ok) {
            normalizedEmail = emailCheck.normalizedEmail;
          } else if (effectiveChannel === 'EMAIL') {
            skippedResults.push({
              tenantId: tenant.id,
              name: tenant.name,
              email: tenant.email,
              status: 'SKIPPED',
              reason: emailCheck.error,
            });
            continue;
          }
        }

        const willSendEmail =
          (effectiveChannel === 'EMAIL' || effectiveChannel === 'BOTH') && Boolean(normalizedEmail);
        const willSendWhatsapp =
          (effectiveChannel === 'WHATSAPP' || effectiveChannel === 'BOTH') && Boolean(normalizedPhone);

        if (effectiveChannel === 'EMAIL' && !normalizedEmail) {
          skippedResults.push({
            tenantId: tenant.id,
            name: tenant.name,
            email: null,
            phone: normalizedPhone,
            status: 'SKIPPED',
            reason: 'Missing email address on student profile.',
          });
          continue;
        }
        if (effectiveChannel === 'WHATSAPP' && !normalizedPhone) {
          skippedResults.push({
            tenantId: tenant.id,
            name: tenant.name,
            email: normalizedEmail,
            phone: null,
            status: 'SKIPPED',
            reason: 'Missing 10-digit mobile number on student profile.',
          });
          continue;
        }
        if (effectiveChannel === 'BOTH' && !willSendEmail && !willSendWhatsapp) {
          skippedResults.push({
            tenantId: tenant.id,
            name: tenant.name,
            email: tenant.email,
            phone: tenant.phone,
            status: 'SKIPPED',
            reason: 'Add a valid email or 10-digit mobile number on student profile.',
          });
          continue;
        }

        const bedInfo = tenant.bedId ? bedRoomMap.get(tenant.bedId) : undefined;
        eligibleQueue.push({
          tenant,
          propertyName: prop.name,
          normalizedEmail,
          normalizedPhone,
          willSendEmail,
          willSendWhatsapp,
          deliveryChannel:
            willSendEmail && willSendWhatsapp ? 'BOTH' : willSendEmail ? 'EMAIL' : 'WHATSAPP',
          roomLabel: bedInfo ? `Room ${bedInfo.roomNumber} · ${bedInfo.bedLabel}` : undefined,
        });
      }

      const emailConfigured = isEmailDeliveryConfigured();
      if (eligibleQueue.length === 0) {
        const quota = await getEmailAndInviteQuotaStatus({
          organizationId: actor.organizationId,
          emailDeliveryActive: emailConfigured,
        });
        return res.status(400).json({
          error: skippedResults[0]?.reason || 'None of the selected students are eligible for an invitation.',
          sentCount: 0,
          skippedCount: skippedResults.length,
          failedCount: 0,
          results: skippedResults,
          quota,
        });
      }

      const requestedEmailCount = eligibleQueue.filter((item) => item.willSendEmail).length;
      if (requestedEmailCount > 0) {
        await runWithOrgInviteQuotaLock(actor.organizationId, async (tx) => {
          await assertOrgAndPlatformInviteCapacity({
            organizationId: actor.organizationId,
            requestedCount: requestedEmailCount,
            emailDeliveryActive: emailConfigured,
            database: tx,
          });
        });
      }

      const deliveredResults: BulkItemResult[] = [];
      let quotaInterrupted = false;
      let quotaInterruptMessage: string | undefined;

      for (const item of eligibleQueue) {
        if (item.willSendEmail && quotaInterrupted) {
          deliveredResults.push({
            tenantId: item.tenant.id,
            name: item.tenant.name,
            email: item.normalizedEmail,
            phone: item.normalizedPhone,
            status: 'SKIPPED',
            reason: quotaInterruptMessage || 'Daily 24-hour email limit reached.',
          });
          continue;
        }

        let createdInvitationId: number | null = null;
        try {
          const created = await runWithOrgInviteQuotaLock(actor.organizationId, async (tx) => {
            if (item.willSendEmail) {
              await assertOrgAndPlatformInviteCapacity({
                organizationId: actor.organizationId,
                requestedCount: 1,
                emailDeliveryActive: isEmailDeliveryConfigured(),
                database: tx,
              });
            }
            return createInvitationTx(
              tx as Parameters<typeof createInvitationTx>[0],
              {
                organizationId: actor.organizationId,
                createdByUserId: actor.id,
                actorName: actor.name,
                actorRole: actor.role,
                name: item.tenant.name,
                email: item.normalizedEmail,
                phone: item.normalizedPhone,
                deliveryChannel: item.deliveryChannel,
                role: 'TENANT',
                tenantId: item.tenant.id,
                assignedPropertyIds: [item.tenant.propertyId],
              }
            );
          });
          createdInvitationId = created.invitation.id;

          const invitationUrl = getInvitationUrl(created.token);
          if (item.willSendEmail && item.normalizedEmail) {
            await deliverInvitation({
              name: item.tenant.name,
              email: item.normalizedEmail,
              role: 'TENANT',
              token: created.token,
              organizationName: orgRow?.name,
              propertyName: item.propertyName,
              roomLabel: item.roomLabel,
              organizationId: actor.organizationId,
              actorUserId: actor.id,
            });
          }

          if (
            item.willSendWhatsapp &&
            item.normalizedPhone &&
            item.tenant.whatsappNotificationConsent &&
            !item.tenant.whatsappNotificationOptOutAt
          ) {
            await enqueueOutboxNotificationSafe({
              organizationId: actor.organizationId,
              propertyId: item.tenant.propertyId,
              tenantId: item.tenant.id,
              channel: 'WHATSAPP',
              notificationType: 'TENANT_INVITATION',
              idempotencyKey: `tenant-invite-wa:${created.invitation.id}`,
              payloadJson: {
                recipient: item.normalizedPhone,
                propertyName: item.propertyName,
                tenantName: item.tenant.name,
                roomLabel: item.roomLabel ?? item.propertyName,
                invitationUrl,
                invitationToken: created.token,
              },
            });
          }

          const whatsappShareUrl = item.normalizedPhone
            ? buildWhatsappShareUrl(
                item.normalizedPhone,
                buildTenantWhatsappInviteMessage({
                  tenantName: item.tenant.name,
                  propertyName: item.propertyName,
                  invitationUrl,
                })
              )
            : undefined;

          deliveredResults.push({
            tenantId: item.tenant.id,
            name: item.tenant.name,
            email: item.normalizedEmail,
            phone: item.normalizedPhone,
            deliveryChannel: item.deliveryChannel,
            status: 'SENT',
            invitationUrl,
            ...(whatsappShareUrl ? { whatsappShareUrl } : {}),
          });
        } catch (err) {
          if (createdInvitationId !== null) {
            await revokeInvitation({
              invitationId: createdInvitationId,
              organizationId: actor.organizationId,
              actorUserId: actor.id,
              actorName: actor.name,
              actorRole: actor.role,
            }).catch(() => {});
            await markInvitationDeliveryFailed(createdInvitationId, actor.organizationId).catch(() => {});
          }
          if (err instanceof EmailDailyQuotaExceededError) {
            quotaInterrupted = true;
            quotaInterruptMessage = err.message;
            deliveredResults.push({
              tenantId: item.tenant.id,
              name: item.tenant.name,
              email: item.normalizedEmail,
              phone: item.normalizedPhone,
              status: 'FAILED',
              reason: err.message,
            });
          } else if (err instanceof InvitationConflictError) {
            deliveredResults.push({
              tenantId: item.tenant.id,
              name: item.tenant.name,
              email: item.normalizedEmail,
              phone: item.normalizedPhone,
              status: 'SKIPPED',
              reason: err.message,
            });
          } else {
            deliveredResults.push({
              tenantId: item.tenant.id,
              name: item.tenant.name,
              email: item.normalizedEmail,
              phone: item.normalizedPhone,
              status: 'FAILED',
              reason: item.willSendEmail ? 'Email delivery failed temporarily.' : 'Invitation link could not be prepared.',
            });
          }
        }
      }

      const allResults = [...deliveredResults, ...skippedResults];
      const sentCount = allResults.filter((r) => r.status === 'SENT').length;
      const skippedCount = allResults.filter((r) => r.status === 'SKIPPED').length;
      const failedCount = allResults.filter((r) => r.status === 'FAILED').length;
      const quota = await getEmailAndInviteQuotaStatus({
        organizationId: actor.organizationId,
        emailDeliveryActive: emailConfigured,
      });

      if (sentCount === 0 && quotaInterrupted) {
        return res.status(429).json({
          error: quotaInterruptMessage || '24-hour invitation email limit reached.',
          code: 'EMAIL_DAILY_LIMIT_REACHED',
          sentCount,
          skippedCount,
          failedCount,
          results: allResults,
          quota,
        });
      }

      return res.status(202).json({
        message:
          sentCount > 0
            ? `Sent ${sentCount} student portal invitation${sentCount === 1 ? '' : 's'}${
                skippedCount > 0 ? ` (${skippedCount} skipped)` : ''
              }.`
            : 'No invitations were sent.',
        sentCount,
        skippedCount,
        failedCount,
        results: allResults,
        quota,
      });
    } catch (err) {
      if (err instanceof EmailDailyQuotaExceededError) {
        const quota = await getEmailAndInviteQuotaStatus({
          organizationId: actor.organizationId,
          emailDeliveryActive: isEmailDeliveryConfigured(),
        }).catch(() => undefined);
        return res.status(429).json({
          error: err.message,
          code: err.code,
          scope: err.scope,
          limit: err.limit,
          remaining: err.remaining,
          resetsAt: err.resetsAt,
          ...(quota ? { quota } : {}),
        });
      }
      logServerError('invitations.bulk_issue_failed', err, {
        req,
        res,
        actorId: actor.id,
        organizationId: actor.organizationId,
      });
      return res.status(500).json({ error: 'Bulk invitations could not be processed.' });
    }
  }
);

invitationsRouter.post(
  '/tenants/:tenantId',
  requireAuth,
  requireRole('OWNER', 'MANAGER'),
  async (req: AuthRequest, res) => {
    const actor = req.user!;
    const tenantId = Number(req.params.tenantId);
    if (!Number.isSafeInteger(tenantId) || tenantId < 1) {
      return res.status(404).json({ error: 'Tenant invitation could not be issued.' });
    }

    try {
      if (!(await checkRateLimit(`tenant-invite:${actor.id}`, 20, 15 * 60 * 1000))) {
        return res.status(429).json({ error: 'Too many invitation attempts. Please try again later.' });
      }

      const [tenant] = await db
        .select()
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.id, tenantId),
            eq(schema.tenants.organizationId, actor.organizationId),
            isNull(schema.tenants.deletedAt)
          )
        )
        .limit(1);
      const [property] = tenant
        ? await db
            .select({
              id: schema.properties.id,
              name: schema.properties.name,
              automationEnabled: schema.properties.automationEnabled,
              logbookActivatedAt: schema.properties.logbookActivatedAt,
              logbookActivatedByUserId: schema.properties.logbookActivatedByUserId,
            })
            .from(schema.properties)
            .where(
              and(
                eq(schema.properties.id, tenant.propertyId),
                eq(schema.properties.organizationId, actor.organizationId),
                isNull(schema.properties.deletedAt)
              )
            )
            .limit(1)
        : [undefined];
      if (!tenant || !property || !canAccessProperty(actor, tenant.propertyId)) {
        return res.status(404).json({ error: 'Student record not found in your organization.' });
      }
      if (!isLogbookAutomationActive(property)) {
        return res.status(409).json({
          error: 'Archived or deleted hostels cannot send student portal invitations.',
          propertyId: tenant.propertyId,
        });
      }
      if (tenant.userId !== null) {
        return res.status(409).json({ error: 'This student already has an active linked portal account.' });
      }
      if ((tenant.recordSource ?? 'LIVE') === 'HISTORICAL_IMPORT') {
        return res.status(409).json({ error: 'Historical logbook stays cannot receive student portal invitations.' });
      }
      if (tenant.status !== 'ACTIVE' && tenant.status !== 'NOTICE') {
        return res.status(409).json({ error: 'Only active or notice-period students can receive a portal invitation.' });
      }

      const [[orgRow], [bedRow]] = await Promise.all([
        db
          .select({
            name: schema.organizations.name,
            defaultTenantInviteChannel: schema.organizations.defaultTenantInviteChannel,
          })
          .from(schema.organizations)
          .where(eq(schema.organizations.id, actor.organizationId))
          .limit(1),
        tenant.bedId
          ? db
              .select({
                bedLabel: schema.beds.bedLabel,
                roomNumber: schema.rooms.roomNumber,
              })
              .from(schema.beds)
              .innerJoin(schema.rooms, eq(schema.beds.roomId, schema.rooms.id))
              .where(eq(schema.beds.id, tenant.bedId))
              .limit(1)
          : Promise.resolve([]),
      ]);
      const roomLabel = bedRow
        ? `Room ${bedRow.roomNumber} · ${bedRow.bedLabel}`
        : undefined;

      const requestedChannelRaw =
        typeof req.body?.channel === 'string' ? req.body.channel.toUpperCase() : null;
      const orgDefaultChannel: InviteChannel =
        orgRow?.defaultTenantInviteChannel === 'EMAIL' || orgRow?.defaultTenantInviteChannel === 'BOTH'
          ? orgRow.defaultTenantInviteChannel
          : 'WHATSAPP';
      const parsedChannel = inviteChannelSchema.safeParse(requestedChannelRaw);
      const effectiveChannel: InviteChannel = parsedChannel.success ? parsedChannel.data : orgDefaultChannel;

      const p10 = normalizePhone10(tenant.phone);
      const normalizedPhone = p10.length === 10 ? p10 : null;
      let normalizedEmail: string | null = null;
      if (tenant.email?.trim()) {
        const emailValidation = await validateEmailForAccountFlow(tenant.email);
        if (emailValidation.ok) {
          normalizedEmail = emailValidation.normalizedEmail;
        } else if (effectiveChannel === 'EMAIL') {
          return res.status(400).json({ code: emailValidation.code, error: emailValidation.error });
        }
      }

      if (effectiveChannel === 'WHATSAPP' && !normalizedPhone) {
        return res.status(400).json({
          error: 'Add a valid 10-digit mobile number to this student profile to send a WhatsApp invite.',
        });
      }
      if (effectiveChannel === 'EMAIL' && !normalizedEmail) {
        return res.status(400).json({
          error: 'Add a valid email address to this student profile before sending an email invite.',
        });
      }
      if (effectiveChannel === 'BOTH' && !normalizedPhone && !normalizedEmail) {
        return res.status(400).json({
          error: 'Add a valid mobile number or email address to this student profile first.',
        });
      }

      const willSendEmail =
        (effectiveChannel === 'EMAIL' || effectiveChannel === 'BOTH') && Boolean(normalizedEmail);
      const willSendWhatsapp =
        (effectiveChannel === 'WHATSAPP' || effectiveChannel === 'BOTH') && Boolean(normalizedPhone);
      const deliveryChannel: InviteChannel =
        willSendEmail && willSendWhatsapp ? 'BOTH' : willSendEmail ? 'EMAIL' : 'WHATSAPP';

      const created = await runWithOrgInviteQuotaLock(actor.organizationId, async (tx) => {
        if (willSendEmail) {
          await assertOrgAndPlatformInviteCapacity({
            organizationId: actor.organizationId,
            requestedCount: 1,
            emailDeliveryActive: isEmailDeliveryConfigured(),
            database: tx,
          });
        }
        return createInvitationTx(
          tx as Parameters<typeof createInvitationTx>[0],
          {
            organizationId: actor.organizationId,
            createdByUserId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            name: tenant.name,
            email: normalizedEmail,
            phone: normalizedPhone,
            deliveryChannel,
            role: 'TENANT',
            tenantId: tenant.id,
            assignedPropertyIds: [tenant.propertyId],
          }
        );
      });

      try {
        const invitationUrl = getInvitationUrl(created.token);
        if (willSendEmail && normalizedEmail) {
          await deliverInvitation({
            name: tenant.name,
            email: normalizedEmail,
            role: 'TENANT',
            token: created.token,
            organizationName: orgRow?.name,
            propertyName: property.name,
            roomLabel,
            organizationId: actor.organizationId,
            actorUserId: actor.id,
          });
        }

        let whatsappQueued = false;
        if (
          willSendWhatsapp &&
          normalizedPhone &&
          tenant.whatsappNotificationConsent &&
          !tenant.whatsappNotificationOptOutAt
        ) {
          await enqueueOutboxNotificationSafe({
            organizationId: actor.organizationId,
            propertyId: tenant.propertyId,
            tenantId: tenant.id,
            channel: 'WHATSAPP',
            notificationType: 'TENANT_INVITATION',
            idempotencyKey: `tenant-invite-wa:${created.invitation.id}`,
            payloadJson: {
              recipient: normalizedPhone,
              propertyName: property.name,
              tenantName: tenant.name,
              roomLabel: roomLabel ?? property.name,
              invitationUrl,
              invitationToken: created.token,
            },
          });
          whatsappQueued = true;
        }

        const whatsappShareUrl = normalizedPhone
          ? buildWhatsappShareUrl(
              normalizedPhone,
              buildTenantWhatsappInviteMessage({
                tenantName: tenant.name,
                propertyName: property.name,
                invitationUrl,
              })
            )
          : undefined;

        const message =
          deliveryChannel === 'BOTH'
            ? `Student portal invitation prepared for WhatsApp & email (${normalizedEmail}).`
            : deliveryChannel === 'WHATSAPP'
              ? whatsappQueued
                ? `WhatsApp invite queued & link ready for ${tenant.name}.`
                : `Portal invite link ready — share on WhatsApp or copy link for ${tenant.name}.`
              : `Student portal invitation email sent to ${normalizedEmail}.`;

        return res.status(202).json({
          invitationId: created.invitation.id,
          deliveryChannel,
          message,
          invitationUrl,
          ...(whatsappShareUrl ? { whatsappShareUrl } : {}),
        });
      } catch (deliveryError) {
        await revokeInvitation({
          invitationId: created.invitation.id,
          organizationId: actor.organizationId,
          actorUserId: actor.id,
          actorName: actor.name,
          actorRole: actor.role,
        });
        await markInvitationDeliveryFailed(created.invitation.id, actor.organizationId).catch(() => {});
        if (deliveryError instanceof EmailDailyQuotaExceededError) {
          return res.status(429).json({
            error: deliveryError.message,
            code: deliveryError.code,
            scope: deliveryError.scope,
            limit: deliveryError.limit,
            remaining: deliveryError.remaining,
            resetsAt: deliveryError.resetsAt,
          });
        }
        logServerError('invitations.tenant_delivery_failed', deliveryError, {
          req,
          res,
          actorId: actor.id,
          organizationId: actor.organizationId,
          context: { tenantId },
        });
        return res.status(503).json({ error: 'Invitation delivery is unavailable. Please try again later.' });
      }
    } catch (err) {
      if (err instanceof EmailDailyQuotaExceededError) {
        return res.status(429).json({
          error: err.message,
          code: err.code,
          scope: err.scope,
          limit: err.limit,
          remaining: err.remaining,
          resetsAt: err.resetsAt,
        });
      }
      if (err instanceof InvitationConflictError) {
        return res.status(err.status).json({ error: err.message });
      }
      logServerError('invitations.tenant_issue_failed', err, {
        req,
        res,
        actorId: actor.id,
        organizationId: actor.organizationId,
        context: { tenantId },
      });
      return res.status(500).json({ error: 'Invitation could not be issued.' });
    }
  }
);

invitationsRouter.post(
  '/:invitationId/revoke',
  requireAuth,
  requireRole('OWNER'),
  async (req: AuthRequest, res) => {
    const actor = req.user!;
    const invitationId = Number(req.params.invitationId);
    if (!Number.isSafeInteger(invitationId) || invitationId < 1) {
      return res.status(404).json({ error: 'Invitation not found.' });
    }
    try {
      const revoked = await revokeInvitation({
        invitationId,
        organizationId: actor.organizationId,
        actorUserId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
      });
      if (!revoked) return res.status(404).json({ error: 'Invitation not found.' });
      return res.status(204).end();
    } catch (err) {
      logServerError('invitations.revoke_failed', err, {
        req,
        res,
        actorId: actor.id,
        organizationId: actor.organizationId,
        context: { invitationId },
      });
      return res.status(500).json({ error: 'Invitation could not be revoked.' });
    }
  }
);

invitationsRouter.post(
  '/:invitationId/resend',
  requireAuth,
  requireRole('OWNER', 'MANAGER'),
  async (req: AuthRequest, res) => {
    const actor = req.user!;
    if (!(await checkRateLimit(`org-invites-resend:${actor.id}`, 20, 15 * 60 * 1000))) {
      return res.status(429).json({ error: 'Too many resend requests. Please wait a few minutes.' });
    }
    const invitationId = Number(req.params.invitationId);
    if (!Number.isSafeInteger(invitationId) || invitationId < 1) {
      return res.status(404).json({ error: 'Invitation not found.' });
    }

    try {
      const [existing] = await db
        .select()
        .from(schema.invitations)
        .where(and(eq(schema.invitations.id, invitationId), eq(schema.invitations.organizationId, actor.organizationId)))
        .limit(1);
      if (!existing) return res.status(404).json({ error: 'Invitation not found.' });
      if (existing.acceptedAt) return res.status(409).json({ error: 'Accepted invitations cannot be resent.' });

      const role = existing.role as InvitationRole;
      if (role !== 'MANAGER' && role !== 'TENANT') {
        return res.status(403).json({ error: 'Only manager or resident invitations can be resent here.' });
      }
      if (actor.role === 'MANAGER' && role !== 'TENANT') {
        return res.status(403).json({ error: 'Only owners can resend manager invitations.' });
      }

      let propertyName: string | undefined;
      let roomLabel: string | undefined;
      if (role === 'TENANT' && existing.tenantId) {
        const [tenant] = await db
          .select()
          .from(schema.tenants)
          .where(and(eq(schema.tenants.id, existing.tenantId), eq(schema.tenants.organizationId, actor.organizationId)))
          .limit(1);
        if (!tenant) return res.status(404).json({ error: 'Resident record no longer exists.' });
        if (actor.role === 'MANAGER' && !canAccessProperty(actor, tenant.propertyId)) {
          return res.status(403).json({ error: 'Access denied for this hostel.' });
        }
        const [prop] = await db
          .select({ name: schema.properties.name })
          .from(schema.properties)
          .where(eq(schema.properties.id, tenant.propertyId))
          .limit(1);
        propertyName = prop?.name;
        if (tenant.bedId) {
          const [bedInfo] = await db
            .select({ roomNumber: schema.rooms.roomNumber, bedLabel: schema.beds.bedLabel })
            .from(schema.beds)
            .innerJoin(schema.rooms, eq(schema.beds.roomId, schema.rooms.id))
            .where(eq(schema.beds.id, tenant.bedId))
            .limit(1);
          if (bedInfo) roomLabel = `Room ${bedInfo.roomNumber} (${bedInfo.bedLabel})`;
        }
      }

      const resendChannel: InviteChannel =
        existing.deliveryChannel === 'WHATSAPP' || existing.deliveryChannel === 'EMAIL' || existing.deliveryChannel === 'BOTH'
          ? existing.deliveryChannel
          : existing.email
            ? 'EMAIL'
            : 'WHATSAPP';
      const willResendEmail =
        role !== 'TENANT' || ((resendChannel === 'EMAIL' || resendChannel === 'BOTH') && Boolean(existing.email));

      const created = await runWithOrgInviteQuotaLock(actor.organizationId, async (tx) => {
        if (role === 'TENANT' && willResendEmail) {
          await assertOrgAndPlatformInviteCapacity({
            organizationId: actor.organizationId,
            requestedCount: 1,
            emailDeliveryActive: isEmailDeliveryConfigured(),
            database: tx,
          });
        }
        return createInvitationTx(
          tx as Parameters<typeof createInvitationTx>[0],
          {
            organizationId: actor.organizationId,
            createdByUserId: actor.id,
            actorName: actor.name,
            actorRole: actor.role,
            name: existing.name,
            email: existing.email,
            phone: existing.phone,
            deliveryChannel: role === 'TENANT' ? resendChannel : 'EMAIL',
            role,
            tenantId: existing.tenantId,
            assignedPropertyIds: existing.assignedPropertyIds,
          }
        );
      });

      try {
        const delivery = willResendEmail
          ? await deliverInvitation({
              name: existing.name,
              email: existing.email,
              role,
              token: created.token,
              organizationName: created.organization.name,
              propertyName,
              roomLabel,
              organizationId: actor.organizationId,
              actorUserId: actor.id,
            })
          : { invitationUrl: getInvitationUrl(created.token) };
        const invitationUrl =
          role === 'TENANT' ? delivery.invitationUrl || getInvitationUrl(created.token) : delivery.invitationUrl;
        const whatsappShareUrl =
          role === 'TENANT' && existing.phone
            ? buildWhatsappShareUrl(
                existing.phone,
                buildTenantWhatsappInviteMessage({
                  tenantName: existing.name,
                  propertyName: propertyName || created.organization.name,
                  invitationUrl: invitationUrl || '',
                })
              )
            : undefined;
        return res.status(202).json({
          invitationId: created.invitation.id,
          message: !willResendEmail
            ? 'Fresh 24-hour WhatsApp/shareable invitation link generated.'
            : delivery.invitationUrl
              ? 'Fresh 24-hour invitation link generated.'
              : `Fresh invitation sent to ${existing.email}.`,
          ...(invitationUrl ? { invitationUrl } : {}),
          ...(whatsappShareUrl ? { whatsappShareUrl } : {}),
        });
      } catch (deliveryError) {
        await revokeInvitation({
          invitationId: created.invitation.id,
          organizationId: actor.organizationId,
          actorUserId: actor.id,
          actorName: actor.name,
          actorRole: actor.role,
        });
        await markInvitationDeliveryFailed(created.invitation.id, actor.organizationId).catch(() => {});
        if (deliveryError instanceof EmailDailyQuotaExceededError) {
          return res.status(429).json({
            error: deliveryError.message,
            code: deliveryError.code,
            scope: deliveryError.scope,
            limit: deliveryError.limit,
            remaining: deliveryError.remaining,
            resetsAt: deliveryError.resetsAt,
          });
        }
        logServerError('invitations.resend_delivery_failed', deliveryError, {
          req,
          res,
          actorId: actor.id,
          organizationId: actor.organizationId,
          context: { invitationId: created.invitation.id },
        });
        return res.status(503).json({ error: 'Invitation delivery failed. Please try again shortly.' });
      }
    } catch (err) {
      if (err instanceof EmailDailyQuotaExceededError) {
        return res.status(429).json({
          error: err.message,
          code: err.code,
          scope: err.scope,
          limit: err.limit,
          remaining: err.remaining,
          resetsAt: err.resetsAt,
        });
      }
      if (err instanceof InvitationConflictError) {
        return res.status(err.status).json({ error: err.message });
      }
      logServerError('invitations.resend_failed', err, {
        req,
        res,
        actorId: actor.id,
        organizationId: actor.organizationId,
        context: { invitationId },
      });
      return res.status(500).json({ error: 'Invitation could not be resent.' });
    }
  }
);
