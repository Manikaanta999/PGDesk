import { and, eq, isNull, ne } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';
import type { AuthRequest } from '../../middleware/auth.ts';
import { recordAuditTx } from '../audit.ts';
import { applyAdminSubscriptionOverride, reactivateSubscription, suspendSubscription } from '../subscriptions.ts';
import { logServerError } from '../safeLogger.ts';

const organizationPatchSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254),
  phone: z.string().trim().max(40),
  address: z.string().trim().max(500),
}).strict();
const reasonSchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();
const idOf = (value: string | undefined) => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

async function ensureCustomerOrganization(id: number) {
  const [org] = await db.select({ id: schema.organizations.id, slug: schema.organizations.slug })
    .from(schema.organizations).where(eq(schema.organizations.id, id)).limit(1);
  return org && org.slug !== PLATFORM_ORG_SLUG ? org : null;
}

export function createOrganizationEditHandler() {
  return async (req: Request, res: Response) => {
    const id = idOf(req.params.organizationId);
    const parsed = organizationPatchSchema.safeParse(req.body);
    if (!id) return res.status(400).json({ error: 'Invalid organization ID.' });
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid organization details.' });
    try {
      const result = await db.transaction(async tx => {
        const [before] = await tx.select({ id: schema.organizations.id, name: schema.organizations.name, email: schema.organizations.email, phone: schema.organizations.phone, address: schema.organizations.address, slug: schema.organizations.slug }).from(schema.organizations).where(eq(schema.organizations.id, id)).for('update').limit(1);
        if (!before || before.slug === PLATFORM_ORG_SLUG) return null;
        const [updated] = await tx.update(schema.organizations).set({ ...parsed.data, updatedAt: new Date() }).where(eq(schema.organizations.id, id)).returning({ id: schema.organizations.id, name: schema.organizations.name, email: schema.organizations.email, phone: schema.organizations.phone, address: schema.organizations.address });
        const actor = (req as AuthRequest).user!;
        const changedFields = (['name', 'email', 'phone', 'address'] as const).filter(
          (field) => before[field] !== parsed.data[field]
        );
        await recordAuditTx(tx as never, { organizationId: id, actorUserId: actor.id, actorName: actor.name, actorRole: 'ADMIN', action: 'ORGANIZATION_DETAILS_UPDATED', entityType: 'ORGANIZATION', entityId: id, metadata: { changedFields } });
        return updated;
      });
      return result ? res.json({ organization: result }) : res.status(404).json({ error: 'Organization not found.' });
    } catch (err) {
      logServerError('platform.organization_edit_failed', err, {
        req,
        res,
        actorId: (req as AuthRequest).user?.id,
        organizationId: id,
      });
      return res.status(500).json({ error: 'Organization details could not be updated.' });
    }
  };
}

export function createOwnerStatusHandler() {
  return async (req: Request, res: Response) => {
    const organizationId = idOf(req.params.organizationId);
    const ownerId = idOf(req.params.ownerId);
    const parsed = z.object({ isActive: z.boolean(), reason: z.string().trim().min(3).max(500) }).strict().safeParse(req.body);
    if (!organizationId || !ownerId) return res.status(400).json({ error: 'Invalid organization or owner ID.' });
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid owner status change.' });
    try {
      const result = await db.transaction(async tx => {
        const [org] = await tx.select({ id: schema.organizations.id, slug: schema.organizations.slug }).from(schema.organizations).where(eq(schema.organizations.id, organizationId)).limit(1);
        if (!org || org.slug === PLATFORM_ORG_SLUG) return 'not_found' as const;
        const [owner] = await tx.select({ id: schema.users.id, name: schema.users.name, isActive: schema.users.isActive, tokenVersion: schema.users.tokenVersion }).from(schema.users).where(and(eq(schema.users.id, ownerId), eq(schema.users.organizationId, organizationId), eq(schema.users.role, 'OWNER'))).for('update').limit(1);
        if (!owner) return 'not_found' as const;
        if (owner.isActive === parsed.data.isActive) return { id: owner.id, isActive: owner.isActive, changed: false };
        const [updated] = await tx.update(schema.users).set({ isActive: parsed.data.isActive, tokenVersion: owner.tokenVersion + 1, updatedAt: new Date() }).where(eq(schema.users.id, owner.id)).returning({ id: schema.users.id, isActive: schema.users.isActive });
        let revokedSessions = 0;
        if (!parsed.data.isActive) {
          const rows = await tx.update(schema.userSessions).set({ revokedAt: new Date() }).where(and(eq(schema.userSessions.userId, owner.id), isNull(schema.userSessions.revokedAt))).returning({ id: schema.userSessions.id });
          revokedSessions = rows.length;
        }
        const actor = (req as AuthRequest).user!;
        await recordAuditTx(tx as never, { organizationId, actorUserId: actor.id, actorName: actor.name, actorRole: 'ADMIN', action: parsed.data.isActive ? 'OWNER_ACCOUNT_ACTIVATED' : 'OWNER_ACCOUNT_DEACTIVATED', entityType: 'USER', entityId: owner.id, metadata: { reason: parsed.data.reason, revokedSessions } });
        return { ...updated, changed: true, revokedSessions };
      });
      if (result === 'not_found') return res.status(404).json({ error: 'Owner account not found.' });
      return res.json({ owner: result });
    } catch (err) {
      logServerError('platform.owner_status_update_failed', err, {
        req,
        res,
        actorId: (req as AuthRequest).user?.id,
        organizationId,
        context: { ownerId },
      });
      return res.status(500).json({ error: 'Owner account status could not be updated.' });
    }
  };
}

export function createOrganizationLifecycleHandler(action: 'suspend' | 'reactivate') {
  return async (req: Request, res: Response) => {
    const id = idOf(req.params.organizationId);
    const parsed = reasonSchema.safeParse(req.body);
    if (!id) return res.status(400).json({ error: 'Invalid organization ID.' });
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'A reason is required.' });
    try {
      if (!(await ensureCustomerOrganization(id))) return res.status(404).json({ error: 'Organization not found.' });
      const actor = (req as AuthRequest).user!;
      const params = { organizationId: id, reason: parsed.data.reason, actor: { id: actor.id, name: actor.name, role: 'ADMIN' }, requestId: req.get('x-request-id') };
      const result = action === 'suspend' ? await suspendSubscription(params) : await reactivateSubscription(params);
      return res.json({ organization: result.organization, subscriptionId: result.subscription.id });
    } catch (error) {
      const err = error as { statusCode?: number; message?: string };
      return res.status(err.statusCode ?? 500).json({ error: err.message ?? 'Organization status could not be updated.' });
    }
  };
}

export function createPilotConversionHandler(
  convert = applyAdminSubscriptionOverride
) {
  return async (req: Request, res: Response) => {
    const id = idOf(req.params.organizationId);
    const parsed = reasonSchema.safeParse(req.body);
    if (!id) return res.status(400).json({ error: 'Invalid organization ID.' });
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'A conversion reason is required.' });
    const actor = (req as AuthRequest).user;
    if (!actor || actor.role !== 'ADMIN') return res.status(403).json({ error: 'A platform administrator is required.' });
    try {
      const result = await convert({
        organizationId: id,
        toStatus: 'TRIALING',
        reason: parsed.data.reason,
        actor: { id: actor.id, name: actor.name, role: actor.role },
        convertPilotToCustomer: true,
        requestId: req.get('x-request-id') ?? undefined,
      });
      return res.json({
        organization: result.organization,
        subscriptionId: result.subscription.id,
        cohort: {
          position: result.cohortAssignment?.cohortPosition ?? null,
          assignedPlatformFeePaise: result.cohortAssignment?.assignedPlatformFeePaise.toString() ?? null,
        },
      });
    } catch (error) {
      const err = error as { statusCode?: number; message?: string };
      return res.status(err.statusCode ?? 500).json({ error: err.message ?? 'Pilot conversion could not be completed.' });
    }
  };
}
