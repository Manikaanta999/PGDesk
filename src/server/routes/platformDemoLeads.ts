import crypto from 'node:crypto';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { Router } from 'express';
import { db, schema } from '../../db/index.ts';
import { AuthRequest } from '../../middleware/auth.ts';
import { createInvitationTx, deliverInvitation, InvitationConflictError } from '../invitations.ts';
import { logServerError } from '../safeLogger.ts';

export const platformDemoLeadsRouter = Router();
const LEAD_STATUSES = ['NEW', 'CONTACTED', 'DEMO_SCHEDULED', 'CONVERTED', 'REJECTED', 'LOST'] as const;
const FOLLOW_UP_STATUSES = ['PENDING', 'SCHEDULED', 'COMPLETED'] as const;

platformDemoLeadsRouter.get('/', async (req, res) => {
  const page = Number(req.query.page ?? 1), limit = Number(req.query.limit ?? 25);
  const status = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : undefined;
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      (status && !LEAD_STATUSES.includes(status as typeof LEAD_STATUSES[number])) ||
      (req.query.search !== undefined && typeof req.query.search !== 'string')) {
    return res.status(400).json({ error: 'Invalid demo lead filters.' });
  }
  const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 120) : '';
  const filters = [];
  if (status) filters.push(eq(schema.platformDemoLeads.status, status));
  if (search) {
    const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
    filters.push(or(ilike(schema.platformDemoLeads.hostelName, pattern), ilike(schema.platformDemoLeads.contactName, pattern), ilike(schema.platformDemoLeads.email, pattern), ilike(schema.platformDemoLeads.phone, pattern), ilike(schema.platformDemoLeads.city, pattern))!);
  }
  try {
    const where = filters.length ? and(...filters) : undefined;
    const [count] = await db.select({ total: sql<number>`count(*)::int` }).from(schema.platformDemoLeads).where(where);
    const leads = await db.select({ id: schema.platformDemoLeads.id, hostelName: schema.platformDemoLeads.hostelName,
      contactName: schema.platformDemoLeads.contactName, email: schema.platformDemoLeads.email,
      phone: schema.platformDemoLeads.phone, city: schema.platformDemoLeads.city,
      estimatedBedCount: schema.platformDemoLeads.estimatedBedCount, contactPreference: schema.platformDemoLeads.contactPreference,
      status: schema.platformDemoLeads.status, followUpStatus: schema.platformDemoLeads.followUpStatus,
      followUpAt: schema.platformDemoLeads.followUpAt, internalNotes: schema.platformDemoLeads.internalNotes,
      source: schema.platformDemoLeads.source, convertedOrganizationId: schema.platformDemoLeads.convertedOrganizationId,
      convertedAt: schema.platformDemoLeads.convertedAt, createdAt: schema.platformDemoLeads.createdAt,
    }).from(schema.platformDemoLeads).where(where).orderBy(desc(schema.platformDemoLeads.createdAt), desc(schema.platformDemoLeads.id)).limit(limit).offset((page - 1) * limit);
    return res.json({ leads, total: count?.total ?? 0, page, limit });
  } catch (err) {
    logServerError('platform.demo_leads_list_failed', err, { req, res });
    return res.status(500).json({ error: 'Demo leads are unavailable.' });
  }
});

platformDemoLeadsRouter.get('/:leadId/events', async (req, res) => {
  const id = Number(req.params.leadId);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid demo lead ID.' });
  try {
    const events = await db.select({ eventType: schema.platformDemoLeadEvents.eventType,
      fromStatus: schema.platformDemoLeadEvents.fromStatus, toStatus: schema.platformDemoLeadEvents.toStatus,
      note: schema.platformDemoLeadEvents.note, actorUserId: schema.platformDemoLeadEvents.actorUserId,
      createdAt: schema.platformDemoLeadEvents.createdAt,
    }).from(schema.platformDemoLeadEvents).where(eq(schema.platformDemoLeadEvents.leadId, id)).orderBy(desc(schema.platformDemoLeadEvents.createdAt));
    return res.json({ events });
  } catch (err) {
    logServerError('platform.demo_lead_events_failed', err, { req, res, context: { leadId: id } });
    return res.status(500).json({ error: 'Demo lead history is unavailable.' });
  }
});

platformDemoLeadsRouter.patch('/:leadId', async (req: AuthRequest, res) => {
  const id = Number(req.params.leadId);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid demo lead ID.' });
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
  const allowed = ['status', 'followUpStatus', 'followUpAt', 'internalNotes'];
  if (!Object.keys(body).length || Object.keys(body).some(key => !allowed.includes(key)) ||
      (body.status !== undefined && !LEAD_STATUSES.includes(String(body.status) as typeof LEAD_STATUSES[number])) ||
      (body.followUpStatus !== undefined && !FOLLOW_UP_STATUSES.includes(String(body.followUpStatus) as typeof FOLLOW_UP_STATUSES[number])) ||
      (body.internalNotes !== undefined && (typeof body.internalNotes !== 'string' || body.internalNotes.length > 4000)) ||
      (body.followUpAt !== undefined && body.followUpAt !== null && (typeof body.followUpAt !== 'string' || !Number.isFinite(Date.parse(body.followUpAt)))) ||
      body.status === 'CONVERTED') return res.status(400).json({ error: 'Invalid demo lead update. Use the conversion workflow to convert a lead.' });
  const actor = req.user!;
  try {
    const updated = await db.transaction(async tx => {
      const [lead] = await tx.select().from(schema.platformDemoLeads).where(eq(schema.platformDemoLeads.id, id)).for('update').limit(1);
      if (!lead) return null;
      if (lead.status === 'CONVERTED') throw new Error('LEAD_ALREADY_CONVERTED');
      const patch: Partial<typeof schema.platformDemoLeads.$inferInsert> = { updatedAt: new Date() };
      if (typeof body.status === 'string') patch.status = body.status;
      if (typeof body.followUpStatus === 'string') patch.followUpStatus = body.followUpStatus;
      if (body.followUpAt !== undefined) patch.followUpAt = body.followUpAt === null ? null : new Date(body.followUpAt as string);
      if (typeof body.internalNotes === 'string') patch.internalNotes = body.internalNotes.trim();
      const [row] = await tx.update(schema.platformDemoLeads).set(patch).where(eq(schema.platformDemoLeads.id, id)).returning();
      if (lead.status !== row.status) await tx.insert(schema.platformDemoLeadEvents).values({ leadId: id, eventType: 'STATUS_CHANGED', fromStatus: lead.status, toStatus: row.status, actorUserId: actor.id });
      if (typeof body.internalNotes === 'string' && body.internalNotes.trim() !== lead.internalNotes) await tx.insert(schema.platformDemoLeadEvents).values({ leadId: id, eventType: 'NOTE_ADDED', note: body.internalNotes.trim(), actorUserId: actor.id });
      if (body.followUpAt !== undefined || body.followUpStatus !== undefined) await tx.insert(schema.platformDemoLeadEvents).values({ leadId: id, eventType: 'FOLLOW_UP_UPDATED', note: 'Follow-up details updated.', actorUserId: actor.id });
      return row;
    });
    if (!updated) return res.status(404).json({ error: 'Demo lead not found.' });
    return res.json({ lead: { id: updated.id, status: updated.status, followUpStatus: updated.followUpStatus, followUpAt: updated.followUpAt, internalNotes: updated.internalNotes } });
  } catch (err) {
    if (err instanceof Error && err.message === 'LEAD_ALREADY_CONVERTED') return res.status(409).json({ error: 'Converted demo leads cannot be changed.' });
    logServerError('platform.demo_lead_update_failed', err, { req, res, actorId: actor.id, organizationId: actor.organizationId, context: { leadId: id } });
    return res.status(500).json({ error: 'Demo lead could not be updated.' });
  }
});

platformDemoLeadsRouter.post('/:leadId/convert', async (req: AuthRequest, res) => {
  const id = Number(req.params.leadId);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid demo lead ID.' });
  const actor = req.user!;
  try {
    const invitation = await db.transaction(async tx => {
      const [lead] = await tx.select().from(schema.platformDemoLeads).where(eq(schema.platformDemoLeads.id, id)).for('update').limit(1);
      if (!lead) throw new Error('LEAD_NOT_FOUND');
      if (lead.status === 'CONVERTED' || lead.convertedOrganizationId) throw new Error('LEAD_ALREADY_CONVERTED');
      const slugBase = lead.hostelName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'hostel';
      const createdInvitation = await createInvitationTx(tx, {
        organization: { name: lead.hostelName, slug: `${slugBase}-${crypto.randomBytes(4).toString('hex')}`, commercialClassification: 'DEMO',
          upiPayeeName: lead.hostelName, planTier: 'STARTER', phone: lead.phone, email: lead.email,
          address: lead.city, lateFeePerDay: 0, subscriptionStatus: 'PILOT', trialStartedAt: null, trialEndsAt: null,
          pilotEntitlement: true, subscriptionUpdatedAt: new Date() },
        createdByUserId: actor.id, actorName: actor.name, actorRole: 'ADMIN',
        name: lead.contactName, email: lead.email, phone: lead.phone, role: 'OWNER',
      });
      const now = new Date();
      await tx.update(schema.platformDemoLeads).set({ status: 'CONVERTED', convertedOrganizationId: createdInvitation.organization.id,
        convertedByUserId: actor.id, convertedAt: now, updatedAt: now }).where(eq(schema.platformDemoLeads.id, id));
      await tx.insert(schema.platformDemoLeadEvents).values({ leadId: id, eventType: 'CONVERTED', fromStatus: lead.status,
        toStatus: 'CONVERTED', actorUserId: actor.id, note: `Organization ${createdInvitation.organization.id} created.` });
      return createdInvitation;
    });
    let delivery: { invitationUrl?: string } = {};
    let invitationSent = false;
    try { delivery = await deliverInvitation({ name: invitation.invitation.name, email: invitation.invitation.email, role: 'OWNER', token: invitation.token }); invitationSent = !delivery.invitationUrl; }
    catch (err) { logServerError('platform.demo_lead_conversion_delivery_failed', err, { req, res, actorId: actor.id, organizationId: invitation.organization.id, context: { leadId: id } }); }
    return res.status(201).json({ organization: { id: invitation.organization.id, name: invitation.organization.name,
      slug: invitation.organization.slug }, invitationUrl: delivery.invitationUrl,
      invitationDelivery: invitationSent ? 'SENT' : delivery.invitationUrl ? 'LOCAL_LINK' : 'PENDING',
      message: invitationSent ? 'Lead converted and owner invitation delivered.' : 'Lead converted. Owner invitation delivery is pending.' });
  } catch (err) {
    if (err instanceof InvitationConflictError) return res.status(err.status).json({ error: err.message });
    if (err instanceof Error && err.message === 'LEAD_NOT_FOUND') return res.status(404).json({ error: 'Demo lead not found.' });
    if (err instanceof Error && err.message === 'LEAD_ALREADY_CONVERTED') return res.status(409).json({ error: 'Demo lead has already been converted.' });
    logServerError('platform.demo_lead_conversion_failed', err, { req, res, actorId: actor.id, organizationId: actor.organizationId, context: { leadId: id } });
    return res.status(500).json({ error: 'Demo lead could not be converted.' });
  }
});
