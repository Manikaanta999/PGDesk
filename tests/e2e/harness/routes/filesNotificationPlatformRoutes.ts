import '../../helpers/safeEnv.ts';
import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { PLATFORM_ORG_SLUG } from '../../../../src/lib/platformAuth.ts';
import { createInvitationToken, hashToken, verifyCronSecret } from '../../../../src/lib/security.ts';
import { resolveLocalStoragePath } from '../../../../src/lib/storage.ts';
import { addOneCalendarMonth } from '../../../../src/lib/subscriptionPolicy.ts';
import {
  platformOrganizationInvitationSchema,
  platformOwnerInvitationSchema,
} from '../../../../src/lib/validation.ts';
import {
  canAccessProperty,
  type AuthRequest,
} from '../../../../src/middleware/auth.ts';
import { isInvitationActive } from '../../../../src/lib/invitationPolicy.ts';
import { canAccessUploadedFile, parseUploadedFileId } from '../../../../src/server/routes/authorization.ts';
import type { HarnessContext } from '../context.ts';
import type { FileCategory, OrganizationRecord } from '../types.ts';
import type { AppUserRole } from '../../../../src/lib/authRoles.ts';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME_EXT: Record<string, string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'application/pdf': ['pdf'],
};
const VALID_CATEGORIES = new Set<FileCategory>([
  'KYC_DOCUMENT',
  'PAYMENT_PROOF',
  'COMPLAINT_PHOTO',
  'PROPERTY_IMAGE',
  'PROFILE_AVATAR',
  'OTHER',
]);

const presignSchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().min(1),
  sizeBytes: z.coerce.number().int(),
  category: z.enum([
    'KYC_DOCUMENT',
    'PAYMENT_PROOF',
    'COMPLAINT_PHOTO',
    'PROPERTY_IMAGE',
    'PROFILE_AVATAR',
    'OTHER',
  ]),
});

const platformOrgPatchSchema = z.object({
  subscriptionStatus: z
    .enum(['TRIALING', 'PILOT', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'EXPIRED', 'CANCELLED'])
    .optional(),
  planTier: z.enum(['STARTER', 'GROWTH', 'ENTERPRISE']).optional(),
  pilotEntitlement: z.boolean().optional(),
  trialEndsAt: z.string().datetime().nullable().optional(),
  renewalAt: z.string().datetime().nullable().optional(),
  graceEndsAt: z.string().datetime().nullable().optional(),
});

function validateFileMimeAndExt(fileName: string, mimeType: string, sizeBytes: number): string | null {
  if (sizeBytes <= 0 || sizeBytes > MAX_UPLOAD_BYTES) {
    return 'File must be non-empty and under 5 MB.';
  }
  const allowedExts = ALLOWED_MIME_EXT[mimeType];
  if (!allowedExts) {
    return 'Unsupported file type. Only JPEG, PNG, WebP, and PDF are allowed.';
  }
  if (fileName.includes('..') || fileName.includes('/') || fileName.includes('\\') || fileName.includes('\0')) {
    return 'Invalid file name.';
  }
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx <= 0) {
    return 'File extension must match MIME type.';
  }
  const ext = fileName.slice(dotIdx + 1).toLowerCase();
  if (!allowedExts.includes(ext)) {
    return `File extension .${ext} does not match MIME type ${mimeType}.`;
  }
  return null;
}

export function createFilesNotificationPlatformRouters(
  ctx: HarnessContext,
  deliverInvitationEmailOrUrl: (params: {
    name: string;
    email: string;
    role: AppUserRole;
    token: string;
    organizationId: number;
  }) => Promise<{ invitationUrl?: string }>,
  runBillingCycleForOrg: (params: {
    org: OrganizationRecord;
    targetPropertyIds?: number[];
    year: number;
    month: number;
    asOfDate: string;
    applyLateFees: boolean;
    respectBillingDay: boolean;
  }) => { createdCount: number; updatedOverdueCount: number }
) {
  const filesRouter = Router();
  const notificationsRouter = Router();
  const webhooksRouter = Router();
  const platformRouter = Router();
  const cronRouter = Router();

  function cleanupExpiredUploads(): number {
    const now = ctx.clock.now();
    let cleaned = 0;
    for (const file of ctx.store.uploadedFiles) {
      if (file.status === 'PENDING_UPLOAD' && file.expiresAt && file.expiresAt.getTime() < now.getTime()) {
        ctx.providers.r2.deleteObject(file.storageKey);
        file.status = 'DELETED';
        cleaned += 1;
      }
    }
    return cleaned;
  }

  // ---------- /api/files ----------
  filesRouter.post('/upload', ctx.requireAuth, (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const fileName = String(req.body?.fileName || 'document.jpg');
    const mimeType = String(req.body?.mimeType || '');
    const base64Data = String(req.body?.base64Data || '');
    const rawFolder = String(req.body?.folder || 'id-docs');
    const categoryRaw = String(req.body?.category || (rawFolder === 'id-docs' ? 'KYC_DOCUMENT' : 'OTHER'));

    if (!base64Data) {
      return res.status(400).json({ error: 'File must be non-empty and under 5 MB.' });
    }
    if (!VALID_CATEGORIES.has(categoryRaw as FileCategory)) {
      return res.status(400).json({ error: 'Invalid file category.' });
    }

    const cleanedBase64 = base64Data.includes(',') ? base64Data.split(',')[1]! : base64Data;
    const buffer = Buffer.from(cleanedBase64, 'base64');
    const validationErr = validateFileMimeAndExt(fileName, mimeType, buffer.length);
    if (validationErr) {
      return res.status(400).json({ error: validationErr });
    }

    const category = categoryRaw as FileCategory;
    const safeFileName = fileName.replace(/[^\w.-]/g, '_');
    const storageKey =
      ctx.flags.storageProvider === 'r2'
        ? `org/${user.organizationId}/${category.toLowerCase()}/${crypto.randomUUID()}-${safeFileName}`
        : `org_${user.organizationId}/${rawFolder}/${crypto.randomBytes(8).toString('hex')}-${safeFileName}`;

    if (ctx.flags.storageProvider === 'r2') {
      ctx.providers.r2.putObject(storageKey, buffer, mimeType);
    }

    const now = ctx.clock.now();
    const record = {
      id: ctx.store.nextId('uploadedFiles'),
      organizationId: user.organizationId,
      ownerUserId: user.id,
      tenantId: null,
      fileName: safeFileName,
      mimeType,
      sizeBytes: buffer.length,
      storageKey,
      provider: ctx.flags.storageProvider,
      externalUrl: ctx.flags.storageProvider === 'r2' ? `r2://pgmantra-e2e/${storageKey}` : null,
      contentBase64: ctx.flags.storageProvider === 'local_db' ? cleanedBase64 : null,
      isPrivate: rawFolder === 'id-docs' || category === 'KYC_DOCUMENT',
      status: 'READY' as const,
      category,
      expiresAt: null,
      createdAt: now,
    };
    ctx.store.uploadedFiles.push(record);

    return res.status(201).json({
      file: {
        id: record.id,
        url: `/api/files/${record.id}`,
        fileName: record.fileName,
        mimeType: record.mimeType,
        provider: record.provider,
        status: record.status,
      },
    });
  });

  filesRouter.post('/presign', ctx.requireAuth, (req: AuthRequest, res: Response) => {
    const user = req.user!;
    if (ctx.flags.storageProvider !== 'r2') {
      return res.status(501).json({
        fallback: true,
        error: 'Presigned uploads require R2 storage provider.',
      });
    }
    const parsed = presignSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid presign request' });
    }
    const validationErr = validateFileMimeAndExt(
      parsed.data.fileName,
      parsed.data.mimeType,
      parsed.data.sizeBytes
    );
    if (validationErr) {
      return res.status(400).json({ error: validationErr });
    }

    const safeFileName = parsed.data.fileName.replace(/[^\w.-]/g, '_');
    const storageKey = `org/${user.organizationId}/${parsed.data.category.toLowerCase()}/${crypto.randomUUID()}-${safeFileName}`;
    const now = ctx.clock.now();
    const expiresAt = new Date(now.getTime() + 15 * 60 * 1000);

    const record = {
      id: ctx.store.nextId('uploadedFiles'),
      organizationId: user.organizationId,
      ownerUserId: user.id,
      tenantId: null,
      fileName: safeFileName,
      mimeType: parsed.data.mimeType,
      sizeBytes: parsed.data.sizeBytes,
      storageKey,
      provider: 'r2' as const,
      externalUrl: `r2://pgmantra-e2e/${storageKey}`,
      contentBase64: null,
      isPrivate: parsed.data.category === 'KYC_DOCUMENT',
      status: 'PENDING_UPLOAD' as const,
      category: parsed.data.category,
      expiresAt,
      createdAt: now,
    };
    ctx.store.uploadedFiles.push(record);

    const uploadUrl = ctx.providers.r2.getPresignedUploadUrl(storageKey, 300);
    return res.status(201).json({
      fileId: record.id,
      uploadUrl,
      method: 'PUT',
      headers: { 'Content-Type': parsed.data.mimeType },
      key: storageKey,
      expiresAt: expiresAt.toISOString(),
    });
  });

  filesRouter.post('/confirm', ctx.requireAuth, (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const fileId = Number(req.body?.fileId);
    if (!Number.isSafeInteger(fileId) || fileId < 1) {
      return res.status(400).json({ error: 'Valid fileId is required' });
    }
    const file = ctx.store.uploadedFiles.find(
      (f) => f.id === fileId && f.organizationId === user.organizationId && f.status !== 'DELETED'
    );
    if (!file) return res.status(404).json({ error: 'File not found' });
    if (file.ownerUserId !== user.id && user.role !== 'OWNER') {
      return res.status(403).json({ error: 'Access denied to confirm this file' });
    }
    if (file.provider === 'r2') {
      const head = ctx.providers.r2.headObject(file.storageKey);
      if (!head.exists) {
        return res.status(400).json({ error: 'Uploaded object not found in R2 storage.' });
      }
    }
    file.status = 'READY';
    file.expiresAt = null;
    return res.json({
      file: {
        id: file.id,
        url: `/api/files/${file.id}`,
        fileName: file.fileName,
        mimeType: file.mimeType,
        provider: file.provider,
        status: file.status,
      },
    });
  });

  filesRouter.get('/:id', ctx.requireAuth, (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const fileId = parseUploadedFileId(`/api/files/${req.params.id}`);
    if (fileId === null) {
      return res.status(400).json({ error: 'Invalid file ID' });
    }
    const file = ctx.store.uploadedFiles.find(
      (f) => f.id === fileId && f.organizationId === user.organizationId && f.status === 'READY'
    );
    if (!file) return res.status(404).json({ error: 'File not found' });

    const linkedRecords: Array<{ userId: number | null; propertyId: number }> = [];
    if (file.tenantId) {
      const t = ctx.store.tenants.find(
        (row) => row.id === file.tenantId && row.organizationId === user.organizationId && row.deletedAt === null
      );
      if (t) linkedRecords.push({ userId: t.userId, propertyId: t.propertyId });
    }
    if (!file.isPrivate && user.role !== 'OWNER') {
      const fileUrl = `/api/files/${file.id}`;
      for (const c of ctx.store.complaints) {
        if (c.organizationId === user.organizationId && c.photoUrl === fileUrl) {
          const t = ctx.store.tenants.find((row) => row.id === c.tenantId && row.deletedAt === null);
          linkedRecords.push({ userId: t?.userId ?? null, propertyId: c.propertyId });
        }
      }
      for (const p of ctx.store.payments) {
        if (p.organizationId === user.organizationId && p.screenshotUrl === fileUrl) {
          const inv = ctx.store.invoices.find((i) => i.id === p.invoiceId);
          const t = ctx.store.tenants.find((row) => row.id === p.tenantId && row.deletedAt === null);
          if (inv) linkedRecords.push({ userId: t?.userId ?? null, propertyId: inv.propertyId });
        }
      }
      for (const prop of ctx.store.properties) {
        if (prop.organizationId === user.organizationId && prop.deletedAt === null && prop.photos.includes(fileUrl)) {
          linkedRecords.push({ userId: null, propertyId: prop.id });
        }
      }
    }

    if (!canAccessUploadedFile(user, file, linkedRecords)) {
      return res.status(403).json({ error: 'Access denied to file' });
    }

    if (file.provider === 'r2') {
      const signedUrl = ctx.providers.r2.getPresignedDownloadUrl(file.storageKey, 600);
      return res.redirect(302, signedUrl);
    }

    if (!file.contentBase64) {
      return res.status(404).json({ error: 'File content unavailable' });
    }
    const buf = Buffer.from(file.contentBase64, 'base64');
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${file.fileName}"`);
    return res.send(buf);
  });

  filesRouter.delete('/:id', ctx.requireAuth, (req: AuthRequest, res: Response) => {
    const user = req.user!;
    const fileId = parseUploadedFileId(`/api/files/${req.params.id}`);
    if (fileId === null) {
      return res.status(400).json({ error: 'Invalid file ID' });
    }
    const file = ctx.store.uploadedFiles.find(
      (f) => f.id === fileId && f.organizationId === user.organizationId && f.status !== 'DELETED'
    );
    if (!file) return res.status(404).json({ error: 'File not found' });
    if (file.ownerUserId !== user.id && user.role !== 'OWNER') {
      return res.status(403).json({ error: 'Access denied to delete file' });
    }
    if (file.provider === 'r2') {
      ctx.providers.r2.deleteObject(file.storageKey);
    }
    file.status = 'DELETED';
    file.contentBase64 = null;
    return res.json({ ok: true });
  });

  // ---------- /api/notifications ----------
  notificationsRouter.get(
    '/status',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const page = Math.max(1, Number(req.query.page || 1));
      const pageSize = Math.min(100, Math.max(5, Number(req.query.pageSize || 25)));
      const orgOutbox = ctx.store.notificationOutbox
        .filter(
          (n) =>
            n.organizationId === user.organizationId &&
            (n.propertyId === null || canAccessProperty(user, n.propertyId))
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

      const total = orgOutbox.length;
      const start = (page - 1) * pageSize;

      return res.json({
        integrations: {
          email: {
            provider: 'resend',
            configured: ctx.flags.resendConfigured,
            readyState: ctx.flags.resendConfigured ? 'CONFIGURED' : 'UNCONFIGURED',
          },
          whatsapp: {
            provider: 'meta_cloud_api',
            configured: ctx.flags.whatsappConfigured,
            readyState: ctx.flags.whatsappConfigured ? 'CONFIGURED' : 'UNCONFIGURED',
          },
        },
        outbox: orgOutbox.slice(start, start + pageSize),
        total,
        page,
        pageSize,
      });
    }
  );

  notificationsRouter.post(
    '/:id/retry',
    ctx.requireAuth,
    ctx.requireRole('OWNER', 'MANAGER'),
    async (req: AuthRequest, res: Response) => {
      const user = req.user!;
      const id = Number(req.params.id);
      const item = ctx.store.notificationOutbox.find(
        (n) => n.id === id && n.organizationId === user.organizationId
      );
      if (!item) return res.status(404).json({ error: 'Notification item not found' });
      if (item.propertyId !== null && !canAccessProperty(user, item.propertyId)) {
        return res.status(403).json({ error: 'Access denied' });
      }
      if (item.status === 'DELIVERED' || item.status === 'READ') {
        return res.status(409).json({ error: 'Notification has already been delivered.' });
      }
      const now = ctx.clock.now();
      item.status = 'QUEUED';
      item.attemptCount = 0;
      item.nextAttemptAt = now;
      item.lastError = null;
      item.updatedAt = now;
      return res.json({ notification: item });
    }
  );

  // ---------- /api/webhooks ----------
  webhooksRouter.post('/resend', (req: Request, res: Response) => {
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody ?? Buffer.from(JSON.stringify(req.body || {}));
    const valid = ctx.providers.resend.verifyWebhookSignature(
      rawBody,
      {
        svixId: req.header('svix-id'),
        svixTimestamp: req.header('svix-timestamp'),
        svixSignature: req.header('svix-signature'),
      },
      ctx.secrets.resendWebhookSecret
    );
    if (!valid) {
      return res.status(401).json({ error: 'Invalid Resend webhook signature' });
    }

    const event = req.body as { type?: string; data?: { email_id?: string; reason?: string } };
    const emailId = event?.data?.email_id;
    const now = ctx.clock.now();

    if (emailId) {
      const item = ctx.store.notificationOutbox.find((n) => n.providerMessageId === emailId);
      if (item) {
        if (event.type === 'email.sent' && item.status !== 'DELIVERED' && item.status !== 'READ') {
          item.status = 'SENT';
          item.sentAt = item.sentAt ?? now;
          item.updatedAt = now;
        } else if (event.type === 'email.delivered') {
          item.status = 'DELIVERED';
          item.deliveredAt = item.deliveredAt ?? now;
          item.updatedAt = now;
        } else if (event.type === 'email.bounced' || event.type === 'email.complained') {
          item.status = 'FAILED';
          item.lastError = event.data?.reason || event.type;
          item.updatedAt = now;
        }
      }
    }
    return res.json({ received: true });
  });

  webhooksRouter.get('/whatsapp', (req: Request, res: Response) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    if (mode === 'subscribe' && token === ctx.secrets.whatsappVerifyToken && typeof challenge === 'string') {
      return res.status(200).send(challenge);
    }
    return res.status(403).json({ error: 'WhatsApp webhook verification failed' });
  });

  webhooksRouter.post('/whatsapp', (req: Request, res: Response) => {
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody ?? Buffer.from(JSON.stringify(req.body || {}));
    const sig = req.header('x-hub-signature-256');
    if (!ctx.providers.whatsapp.verifyWebhookSignature(rawBody, sig, ctx.secrets.whatsappAppSecret)) {
      return res.status(401).json({ error: 'Invalid WhatsApp webhook signature' });
    }

    const now = ctx.clock.now();
    const payload = req.body as {
      entry?: Array<{
        changes?: Array<{
          value?: {
            statuses?: Array<{ id?: string; status?: string; errors?: Array<{ title?: string }> }>;
            messages?: Array<{ from?: string; text?: { body?: string } }>;
          };
        }>;
      }>;
    };

    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value;
        if (!value) continue;

        for (const st of value.statuses ?? []) {
          if (!st.id) continue;
          const item = ctx.store.notificationOutbox.find((n) => n.providerMessageId === st.id);
          if (!item) continue;
          const s = (st.status || '').toLowerCase();
          if (s === 'sent' && item.status !== 'DELIVERED' && item.status !== 'READ') {
            item.status = 'SENT';
            item.sentAt = item.sentAt ?? now;
            item.updatedAt = now;
          } else if (s === 'delivered' && item.status !== 'READ') {
            item.status = 'DELIVERED';
            item.deliveredAt = item.deliveredAt ?? now;
            item.updatedAt = now;
          } else if (s === 'read') {
            item.status = 'READ';
            item.deliveredAt = item.deliveredAt ?? now;
            item.readAt = item.readAt ?? now;
            item.updatedAt = now;
          } else if (s === 'failed') {
            item.status = 'FAILED';
            item.lastError = st.errors?.[0]?.title || 'WhatsApp delivery failed';
            item.updatedAt = now;
          }
        }

        for (const msg of value.messages ?? []) {
          const textBody = (msg.text?.body || '').trim().toUpperCase();
          const digits = (msg.from || '').replace(/\D/g, '');
          const phone10 = digits.length >= 10 ? digits.slice(-10) : digits;
          if (textBody === 'STOP' && phone10) {
            for (const tenant of ctx.store.tenants) {
              const tPhone = (tenant.phone || '').replace(/\D/g, '').slice(-10);
              if (tPhone === phone10 && tenant.deletedAt === null) {
                tenant.whatsappNotificationConsent = false;
                tenant.whatsappNotificationConsentAt = null;
                tenant.whatsappNotificationOptOutAt = now;
                tenant.updatedAt = now;
                ctx.logAudit({
                  organizationId: tenant.organizationId,
                  actorUserId: null,
                  actorName: 'WhatsApp Webhook',
                  actorRole: 'SYSTEM',
                  action: 'WHATSAPP_OPT_OUT',
                  entityType: 'TENANT',
                  entityId: tenant.id,
                });
              }
            }
          }
        }
      }
    }

    return res.json({ received: true });
  });

  // ---------- /api/platform ----------
  platformRouter.use(ctx.requireAuth, ctx.requirePlatformAdmin);

  platformRouter.get('/organizations', (req: AuthRequest, res: Response) => {
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(5, Number(req.query.pageSize || 20)));
    const search = String(req.query.search || '').trim().toLowerCase();
    const statusFilter = String(req.query.status || 'ALL').toUpperCase();

    let orgs = ctx.store.organizations.filter((o) => o.slug !== PLATFORM_ORG_SLUG);
    if (statusFilter !== 'ALL') {
      orgs = orgs.filter((o) => o.subscriptionStatus === statusFilter);
    }
    if (search) {
      orgs = orgs.filter(
        (o) =>
          o.name.toLowerCase().includes(search) ||
          o.slug.toLowerCase().includes(search) ||
          o.email.toLowerCase().includes(search)
      );
    }

    const total = orgs.length;
    const start = (page - 1) * pageSize;
    const enriched = orgs.slice(start, start + pageSize).map((o) => ({
      ...o,
      propertyCount: ctx.store.properties.filter((p) => p.organizationId === o.id && p.deletedAt === null).length,
      ownerCount: ctx.store.users.filter((u) => u.organizationId === o.id && u.role === 'OWNER').length,
    }));

    return res.json({ organizations: enriched, total, page, pageSize });
  });

  platformRouter.get('/organizations/:id', (req: AuthRequest, res: Response) => {
    const orgId = Number(req.params.id);
    const org = ctx.store.organizations.find((o) => o.id === orgId && o.slug !== PLATFORM_ORG_SLUG);
    if (!org) return res.status(404).json({ error: 'Organization not found.' });
    return res.json({
      organization: org,
      owners: ctx.store.users
        .filter((u) => u.organizationId === org.id && u.role === 'OWNER')
        .map((u) => ctx.sanitizeUser(u)),
      propertyCount: ctx.store.properties.filter((p) => p.organizationId === org.id && p.deletedAt === null).length,
    });
  });

  platformRouter.patch('/organizations/:id', (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    const orgId = Number(req.params.id);
    const org = ctx.store.organizations.find((o) => o.id === orgId && o.slug !== PLATFORM_ORG_SLUG);
    if (!org) return res.status(404).json({ error: 'Organization not found.' });

    const parsed = platformOrgPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid organization update.' });
    }
    const now = ctx.clock.now();
    const d = parsed.data;
    const prevStatus = org.subscriptionStatus;

    if (d.planTier !== undefined) org.planTier = d.planTier;
    if (d.pilotEntitlement !== undefined) org.pilotEntitlement = d.pilotEntitlement;
    if (d.trialEndsAt !== undefined) org.trialEndsAt = d.trialEndsAt ? new Date(d.trialEndsAt) : null;
    if (d.renewalAt !== undefined) org.renewalAt = d.renewalAt ? new Date(d.renewalAt) : null;
    if (d.graceEndsAt !== undefined) org.graceEndsAt = d.graceEndsAt ? new Date(d.graceEndsAt) : null;
    if (d.subscriptionStatus !== undefined) {
      org.subscriptionStatus = d.subscriptionStatus;
      if (d.subscriptionStatus === 'SUSPENDED') {
        org.suspendedAt = now;
      } else if (prevStatus === 'SUSPENDED' && d.subscriptionStatus === 'ACTIVE') {
        org.suspendedAt = null;
      }
      if (d.subscriptionStatus !== 'PILOT' && d.pilotEntitlement === undefined) {
        org.pilotEntitlement = false;
      }
    }
    org.subscriptionUpdatedAt = now;
    org.updatedAt = now;

    const action =
      org.subscriptionStatus === 'SUSPENDED'
        ? 'PLATFORM_ORG_SUSPENDED'
        : prevStatus === 'SUSPENDED' && org.subscriptionStatus === 'ACTIVE'
          ? 'PLATFORM_ORG_REACTIVATED'
          : 'PLATFORM_ORG_SUBSCRIPTION_UPDATED';

    ctx.logAudit({
      user: actor,
      organizationId: org.id,
      action,
      entityType: 'ORGANIZATION',
      entityId: org.id,
      metadata: {
        previousStatus: prevStatus,
        subscriptionStatus: org.subscriptionStatus,
        planTier: org.planTier,
      },
    });

    return res.json({ organization: org });
  });

  platformRouter.post('/organizations', async (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    if (!ctx.store.checkRateLimit(`platform-invites:${actor.id}`, 20, 15 * 60 * 1000, ctx.clock.nowMs())) {
      return res.status(429).json({ error: 'Too many invitation requests. Please try again later.' });
    }
    const parsed = platformOrganizationInvitationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid organization invitation.' });
    }

    const now = ctx.clock.now();
    const orgName = parsed.data.organizationName.trim();
    const baseSlug = orgName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'org';
    const slug = `${baseSlug}-${crypto.randomBytes(3).toString('hex')}`;
    const isPilot = parsed.data.pilotEntitlement;

    const org = ctx.store.insertOrganization({
      name: orgName,
      slug,
      brandColor: '#0F766E',
      logoUrl: null,
      upiId: `${baseSlug}@okicici`,
      upiPayeeName: orgName,
      gstin: '',
      gstRatePct: 0,
      planTier: 'STARTER',
      subscriptionStatus: isPilot ? 'PILOT' : 'TRIALING',
      trialStartedAt: isPilot ? null : now,
      trialEndsAt: isPilot ? null : addOneCalendarMonth(now),
      renewalAt: null,
      graceEndsAt: null,
      suspendedAt: null,
      pilotEntitlement: isPilot,
      subscriptionUpdatedAt: now,
      invoiceSeq: 1,
      billingDayDefault: 1,
      dueDaysAfterInvoice: 5,
      lateFeePerDay: 100,
      graceDays: 3,
      noticePeriodDays: 30,
      phone: parsed.data.ownerPhone?.replace(/\D/g, '').slice(-10) || '',
      email: parsed.data.ownerEmail.trim().toLowerCase(),
      address: '',
      bankDetails: '',
      paymentInstructions: '',
      createdAt: now,
      updatedAt: now,
    });

    const token = createInvitationToken();
    const invitation = ctx.store.insertInvitation({
      organizationId: org.id,
      tenantId: null,
      createdByUserId: actor.id,
      name: parsed.data.ownerName,
      email: parsed.data.ownerEmail.trim().toLowerCase(),
      phone: parsed.data.ownerPhone?.replace(/\D/g, '').slice(-10) || null,
      role: 'OWNER',
      assignedPropertyIds: [],
      tokenHash: hashToken(token),
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      acceptedAt: null,
      revokedAt: null,
      expiredAt: null,
      createdAt: now,
    });

    ctx.logAudit({
      user: actor,
      organizationId: org.id,
      action: 'INVITATION_CREATED',
      entityType: 'INVITATION',
      entityId: invitation.id,
      metadata: { role: 'OWNER' },
    });

    try {
      const delivery = await deliverInvitationEmailOrUrl({
        name: parsed.data.ownerName,
        email: parsed.data.ownerEmail,
        role: 'OWNER',
        token,
        organizationId: org.id,
      });
      return res.status(201).json({
        organization: {
          id: org.id,
          name: org.name,
          slug: org.slug,
          subscriptionStatus: org.subscriptionStatus,
          trialEndsAt: org.trialEndsAt,
          pilotEntitlement: org.pilotEntitlement,
        },
        invitationId: invitation.id,
        message: 'Organization created and its owner invitation issued.',
        ...(delivery.invitationUrl ? { invitationUrl: delivery.invitationUrl } : {}),
      });
    } catch {
      invitation.revokedAt = ctx.clock.now();
      return res.status(503).json({ error: 'Invitation delivery is unavailable. Please try again later.' });
    }
  });

  platformRouter.post('/organizations/:organizationId/owner-invitations', async (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    if (!ctx.store.checkRateLimit(`platform-invites:${actor.id}`, 20, 15 * 60 * 1000, ctx.clock.nowMs())) {
      return res.status(429).json({ error: 'Too many invitation requests. Please try again later.' });
    }
    const parsed = platformOwnerInvitationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid owner invitation.' });
    }
    const orgId = Number(req.params.organizationId);
    const org = ctx.store.organizations.find((o) => o.id === orgId && o.slug !== PLATFORM_ORG_SLUG);
    if (!org) return res.status(404).json({ error: 'Organization not found.' });

    const token = createInvitationToken();
    const now = ctx.clock.now();
    const invitation = ctx.store.insertInvitation({
      organizationId: org.id,
      tenantId: null,
      createdByUserId: actor.id,
      name: parsed.data.name,
      email: parsed.data.email.trim().toLowerCase(),
      phone: parsed.data.phone?.replace(/\D/g, '').slice(-10) || null,
      role: 'OWNER',
      assignedPropertyIds: [],
      tokenHash: hashToken(token),
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      acceptedAt: null,
      revokedAt: null,
      expiredAt: null,
      createdAt: now,
    });

    try {
      const delivery = await deliverInvitationEmailOrUrl({
        name: parsed.data.name,
        email: parsed.data.email,
        role: 'OWNER',
        token,
        organizationId: org.id,
      });
      return res.status(202).json({
        invitationId: invitation.id,
        message: 'If eligible, an owner invitation has been sent.',
        ...(delivery.invitationUrl ? { invitationUrl: delivery.invitationUrl } : {}),
      });
    } catch {
      invitation.revokedAt = ctx.clock.now();
      return res.status(503).json({ error: 'Invitation delivery is unavailable. Please try again later.' });
    }
  });

  platformRouter.post('/invitations/:invitationId/revoke', (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    const invitationId = Number(req.params.invitationId);
    const now = ctx.clock.now();
    const invitation = ctx.store.invitations.find((i) => i.id === invitationId);
    if (!invitation || !isInvitationActive(invitation, now)) {
      return res.status(404).json({ error: 'Invitation not found.' });
    }
    invitation.revokedAt = now;
    ctx.logAudit({
      user: actor,
      organizationId: invitation.organizationId,
      action: 'INVITATION_REVOKED',
      entityType: 'INVITATION',
      entityId: invitation.id,
      metadata: { role: invitation.role },
    });
    return res.status(204).end();
  });

  platformRouter.get('/audit-logs', (req: AuthRequest, res: Response) => {
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(5, Number(req.query.pageSize || 25)));
    const logs = [...ctx.store.auditLogs].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const start = (page - 1) * pageSize;
    return res.json({ auditLogs: logs.slice(start, start + pageSize), total: logs.length, page, pageSize });
  });

  // ---------- /api/cron ----------
  cronRouter.post('/expire-invitations', (req: Request, res: Response) => {
    if (!verifyCronSecret(req.headers.authorization, ctx.secrets.cronSecret)) {
      return res.status(401).json({ error: 'Unauthorized cron invocation' });
    }
    const now = ctx.clock.now();
    let expiredCount = 0;
    for (const inv of ctx.store.invitations) {
      if (
        inv.acceptedAt === null &&
        inv.revokedAt === null &&
        inv.expiredAt === null &&
        inv.expiresAt.getTime() <= now.getTime()
      ) {
        inv.expiredAt = now;
        expiredCount += 1;
        ctx.logAudit({
          organizationId: inv.organizationId,
          actorUserId: null,
          actorName: 'System',
          actorRole: 'SYSTEM',
          action: 'INVITATION_EXPIRED',
          entityType: 'INVITATION',
          entityId: inv.id,
        });
      }
    }
    return res.json({ ok: true, expiredCount });
  });

  cronRouter.post('/daily-billing', async (req: Request, res: Response) => {
    if (!verifyCronSecret(req.headers.authorization, ctx.secrets.cronSecret)) {
      return res.status(401).json({ error: 'Unauthorized cron invocation' });
    }
    const rawDate = typeof req.body?.asOfDate === 'string' ? req.body.asOfDate.trim() : '';
    const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rawDate);
    const asOfDate = dateMatch ? rawDate : ctx.clock.todayYmd();
    const year = Number(asOfDate.slice(0, 4));
    const month = Number(asOfDate.slice(5, 7));

    const orgs = ctx.store.organizations.filter((o) => o.slug !== PLATFORM_ORG_SLUG);
    let invoicesCreated = 0;
    let overdueUpdated = 0;

    for (const org of orgs) {
      const result = runBillingCycleForOrg({
        org,
        year,
        month,
        asOfDate,
        applyLateFees: true,
        respectBillingDay: true,
      });
      invoicesCreated += result.createdCount;
      overdueUpdated += result.updatedOverdueCount;
    }

    const remindersQueued = ctx.enqueueRentReminders(asOfDate);
    const notificationDelivery = await ctx.processNotificationOutbox();

    const now = ctx.clock.now();
    let trialsExpired = 0;
    for (const org of orgs) {
      if (
        org.subscriptionStatus === 'TRIALING' &&
        org.trialEndsAt !== null &&
        org.trialEndsAt.getTime() <= now.getTime()
      ) {
        org.subscriptionStatus = 'EXPIRED';
        org.subscriptionUpdatedAt = now;
        org.updatedAt = now;
        trialsExpired += 1;
      }
    }

    return res.json({
      ok: true,
      asOfDate,
      orgsProcessed: orgs.length,
      invoicesCreated,
      overdueUpdated,
      remindersQueued,
      notificationDelivery,
      trialsExpired,
    });
  });

  cronRouter.post('/cleanup-uploads', (req: Request, res: Response) => {
    if (!verifyCronSecret(req.headers.authorization, ctx.secrets.cronSecret)) {
      return res.status(401).json({ error: 'Unauthorized cron invocation' });
    }
    const cleanedCount = cleanupExpiredUploads();
    return res.json({ ok: true, cleanedCount });
  });

  void resolveLocalStoragePath;
  return {
    filesRouter,
    notificationsRouter,
    webhooksRouter,
    platformRouter,
    cronRouter,
    cleanupExpiredUploads,
  };
}
