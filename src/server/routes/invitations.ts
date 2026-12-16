import { and, eq, isNull } from 'drizzle-orm';
import { Router } from 'express';
import { db, schema } from '../../db/index.ts';
import { checkRateLimit, hashToken } from '../../lib/security.ts';
import { invitationAcceptSchema } from '../../lib/validation.ts';
import { AuthRequest, issueUserSession, requireAuth, requireRole } from '../../middleware/auth.ts';
import { canAccessProperty } from '../../middleware/propertyAccess.ts';
import { validateEmailForAccountFlow } from '../emailValidation.ts';
import { enqueueOutboxNotificationSafe } from '../transactionalOutbox.ts';
import { z } from 'zod';
import {
  acceptInvitation,
  createInvitation,
  deliverInvitation,
  inspectInvitationToken,
  InvitationConflictError,
  revokeInvitation,
} from '../invitations.ts';
import type { InvitationRole } from '../../lib/invitationPolicy.ts';
import { isLogbookAutomationActive } from '../logbookSetupPolicy.ts';
import { logServerError } from '../safeLogger.ts';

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

      const accepted = await acceptInvitation(parsed.data.token, parsed.data.password);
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
      logServerError('invitations.accept_failed', err, { req, res });
      return res.status(500).json({ error: 'Invitation could not be accepted. Please try again.' });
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
          error: 'Activate Logbook & Automation setup for this hostel before sending student portal invitations.',
          code: 'LOGBOOK_NOT_ACTIVE',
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
      if (!tenant.email?.trim()) {
        return res.status(400).json({ error: 'Add a valid email address to this student profile before generating an invite link.' });
      }

      const emailValidation = await validateEmailForAccountFlow(tenant.email);
      if (!emailValidation.ok) {
        return res.status(400).json({ code: emailValidation.code, error: emailValidation.error });
      }

      const [[orgRow], [bedRow]] = await Promise.all([
        db
          .select({ name: schema.organizations.name })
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

      const created = await createInvitation({
        organizationId: actor.organizationId,
        createdByUserId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        name: tenant.name,
        email: emailValidation.normalizedEmail,
        phone: tenant.phone,
        role: 'TENANT',
        tenantId: tenant.id,
        assignedPropertyIds: [tenant.propertyId],
      });

      try {
        const delivery = await deliverInvitation({
          name: tenant.name,
          email: emailValidation.normalizedEmail,
          role: 'TENANT',
          token: created.token,
          organizationName: orgRow?.name,
          propertyName: property.name,
          roomLabel,
        });

        if (
          tenant.whatsappNotificationConsent &&
          !tenant.whatsappNotificationOptOutAt &&
          tenant.phone?.trim()
        ) {
          await enqueueOutboxNotificationSafe({
            organizationId: actor.organizationId,
            propertyId: tenant.propertyId,
            tenantId: tenant.id,
            channel: 'WHATSAPP',
            notificationType: 'TENANT_INVITATION',
            idempotencyKey: `tenant-invite-wa:${created.invitation.id}`,
            payloadJson: {
              recipient: tenant.phone.trim(),
              tenantName: tenant.name,
              roomLabel: roomLabel ?? property.name,
            },
          });
        }

        return res.status(202).json({
          invitationId: created.invitation.id,
          message: delivery.invitationUrl
            ? 'Student portal invitation link generated. Copy and share it with the student.'
            : `Student portal invitation email sent to ${emailValidation.normalizedEmail}.`,
          ...(delivery.invitationUrl ? { invitationUrl: delivery.invitationUrl } : {}),
        });
      } catch (deliveryError) {
        await revokeInvitation({
          invitationId: created.invitation.id,
          organizationId: actor.organizationId,
          actorUserId: actor.id,
          actorName: actor.name,
          actorRole: actor.role,
        });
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

      const created = await createInvitation({
        organizationId: actor.organizationId,
        createdByUserId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        name: existing.name,
        email: existing.email,
        phone: existing.phone,
        role,
        tenantId: existing.tenantId,
        assignedPropertyIds: existing.assignedPropertyIds,
      });

      try {
        const delivery = await deliverInvitation({
          name: existing.name,
          email: existing.email,
          role,
          token: created.token,
          organizationName: created.organization.name,
          propertyName,
          roomLabel,
        });
        return res.status(202).json({
          invitationId: created.invitation.id,
          message: delivery.invitationUrl
            ? 'Fresh 24-hour invitation link generated.'
            : `Fresh invitation sent to ${existing.email}.`,
          ...(delivery.invitationUrl ? { invitationUrl: delivery.invitationUrl } : {}),
        });
      } catch (deliveryError) {
        await revokeInvitation({
          invitationId: created.invitation.id,
          organizationId: actor.organizationId,
          actorUserId: actor.id,
          actorName: actor.name,
          actorRole: actor.role,
        });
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
