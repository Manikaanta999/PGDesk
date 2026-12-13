import { and, eq, isNull } from 'drizzle-orm';
import { Router } from 'express';
import { db, schema } from '../../db/index.ts';
import { checkRateLimit, hashToken } from '../../lib/security.ts';
import { invitationAcceptSchema } from '../../lib/validation.ts';
import { AuthRequest, issueUserSession, requireAuth, requireRole } from '../../middleware/auth.ts';
import {
  acceptInvitation,
  createInvitation,
  deliverInvitation,
  InvitationConflictError,
  revokeInvitation,
} from '../invitations.ts';
import { isLogbookAutomationActive } from '../logbookSetupPolicy.ts';
import { logServerError } from '../safeLogger.ts';

export const invitationsRouter = Router();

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
  requireRole('OWNER'),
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
      if (!tenant || !property || !actor.organizationPropertyIds?.includes(tenant.propertyId)) {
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
      if (tenant.status !== 'ACTIVE' && tenant.status !== 'NOTICE') {
        return res.status(409).json({ error: 'Only active or notice-period students can receive a portal invitation.' });
      }
      if (!tenant.email?.trim()) {
        return res.status(400).json({ error: 'Add a valid email address to this student profile before generating an invite link.' });
      }

      const created = await createInvitation({
        organizationId: actor.organizationId,
        createdByUserId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        name: tenant.name,
        email: tenant.email,
        phone: tenant.phone,
        role: 'TENANT',
        tenantId: tenant.id,
        assignedPropertyIds: [tenant.propertyId],
      });

      try {
        const delivery = await deliverInvitation({
          name: tenant.name,
          email: tenant.email,
          role: 'TENANT',
          token: created.token,
        });
        return res.status(202).json({
          message: delivery.invitationUrl
            ? 'Student portal invitation link generated. Copy and share it with the student.'
            : `Student portal invitation email sent to ${tenant.email}.`,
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
