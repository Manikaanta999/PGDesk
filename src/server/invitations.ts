import { and, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { AuthenticatedRole, AppUserRole, normalizePhone10 } from '../lib/authRoles.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import {
  canLinkTenantAccount,
  isInvitationActive,
  matchesInvitationTarget,
  normalizeInvitationEmail,
  type InvitationRole,
  type TenantInviteDeliveryChannel,
} from '../lib/invitationPolicy.ts';
import { createInvitationToken, hashPassword, hashToken } from '../lib/security.ts';
import { PLATFORM_ORG_SLUG } from '../lib/platformAuth.ts';
import { isEmailDeliveryConfigured, sendTransactionalEmail } from './mailer.ts';
import { emailTemplates, resolvePublicAppOrigin } from './emailTemplates.ts';
import { enqueueOutboxNotificationTx } from './transactionalOutbox.ts';
import { recordAuditTx } from './audit.ts';
import { activateOwnerTrialIfEligibleTx, createDbSubscriptionTx } from './subscriptions.ts';

export const INVITATION_TTL_MS = 24 * 60 * 60 * 1000;

export class InvitationConflictError extends Error {
  readonly status = 409;
  constructor(message: string) {
    super(message);
    this.name = 'InvitationConflictError';
  }
}

export interface CreateInvitationInput {
  organizationId?: number;
  organization?: typeof schema.organizations.$inferInsert;
  createdByUserId: number;
  actorName: string;
  actorRole: AuthenticatedRole;
  name: string;
  email?: string | null;
  phone?: string | null;
  deliveryChannel?: TenantInviteDeliveryChannel;
  role: InvitationRole;
  tenantId?: number | null;
  assignedPropertyIds?: number[];
  idempotencyKey?: string | null;
}

export async function createInvitation(input: CreateInvitationInput, now = new Date()) {
  return db.transaction((tx) => createInvitationTx(tx, input, now));
}

export async function createInvitationTx(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  input: CreateInvitationInput,
  now = new Date()
) {
  if ((!input.organizationId && !input.organization) || (input.organizationId && input.organization)) {
    throw new Error('Exactly one invitation organization source is required.');
  }
  if ((input.role === 'TENANT') !== Boolean(input.tenantId)) {
    throw new Error('Tenant invitations must target exactly one tenant record.');
  }

  const token = createInvitationToken();
  const normalizedEmail = normalizeInvitationEmail(input.email);
  const email = normalizedEmail || null;
  const rawPhoneDigits = normalizePhone10(input.phone);
  const cleanPhone = rawPhoneDigits.length === 10 ? rawPhoneDigits : null;
  if (!email && !cleanPhone) {
    throw new InvitationConflictError('Add an email address or 10-digit mobile number before issuing an invitation.');
  }
  const deliveryChannel: TenantInviteDeliveryChannel =
    input.deliveryChannel ?? (email ? 'EMAIL' : 'WHATSAPP');

  let organization: typeof schema.organizations.$inferSelect | undefined;
  let createdOrganization = false;
  let organizationId = input.organizationId;
  if (input.organization) {
    const key = input.organization.onboardingIdempotencyKey?.trim() || null;
    if (key) {
      [organization] = await tx.insert(schema.organizations).values({ ...input.organization, onboardingIdempotencyKey: key })
        .onConflictDoNothing({ target: schema.organizations.onboardingIdempotencyKey })
        .returning();
      createdOrganization = Boolean(organization);
      if (!organization) {
        [organization] = await tx.select().from(schema.organizations)
          .where(eq(schema.organizations.onboardingIdempotencyKey, key)).for('update').limit(1);
      }
    } else {
      [organization] = await tx.insert(schema.organizations).values(input.organization).returning();
      createdOrganization = Boolean(organization);
    }
    if (!organization) throw new Error('Organization could not be created or resolved for onboarding.');
    organizationId = organization.id;
    if (createdOrganization) {
      const [existingSubscription] = await tx.select({id:schema.subscriptions.id}).from(schema.subscriptions).where(eq(schema.subscriptions.organizationId, organization.id)).limit(1);
      if (!existingSubscription) await tx.insert(schema.subscriptions).values({
        organizationId: organization.id,
        planTier: organization.planTier,
        status: organization.subscriptionStatus,
        billingPeriod: 'MONTHLY',
        trialStartedAt: organization.trialStartedAt,
        trialEndsAt: organization.trialEndsAt,
        isFirstSubscription: true,
        createdByUserId: input.createdByUserId,
        createdAt: now,
        updatedAt: now,
      });
    }
  } else {
    [organization] = await tx
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.id, organizationId!))
      .limit(1);
  }

  if (!organization || organization.slug === PLATFORM_ORG_SLUG) {
    throw new Error('Invitation organization is unavailable.');
  }

  // Serialize invitations for this organization so parallel admin requests cannot
  // leave multiple usable owner invitations for the same address.
  if (!input.organization) {
    const [lockedOrganization] = await tx.select({ id: schema.organizations.id })
      .from(schema.organizations).where(eq(schema.organizations.id, organization.id)).for('update').limit(1);
    if (!lockedOrganization) throw new Error('Invitation organization is unavailable.');
  }
  let existingUser:
    | {
        id: number;
        role: string;
        organizationId: number;
        isActive: boolean;
      }
    | undefined;
  if (email) {
    [existingUser] = await tx
      .select({
        id: schema.users.id,
        role: schema.users.role,
        organizationId: schema.users.organizationId,
        isActive: schema.users.isActive,
      })
      .from(schema.users)
      .where(sql`lower(${schema.users.email}) = ${email}`)
      .for('update')
      .limit(1);
  }
  if (!existingUser && cleanPhone) {
    [existingUser] = await tx
      .select({
        id: schema.users.id,
        role: schema.users.role,
        organizationId: schema.users.organizationId,
        isActive: schema.users.isActive,
      })
      .from(schema.users)
      .where(and(eq(schema.users.phone, cleanPhone), eq(schema.users.isActive, true)))
      .for('update')
      .limit(1);
  }
  if (existingUser) {
    let canRelinkUnlinkedTenant = false;
    if (
      input.role === 'TENANT' &&
      input.tenantId &&
      existingUser.role === 'TENANT' &&
      existingUser.organizationId === organization.id &&
      existingUser.isActive
    ) {
      const [otherLinkedTenant] = await tx
        .select({ id: schema.tenants.id })
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.userId, existingUser.id),
            isNull(schema.tenants.deletedAt),
            sql`${schema.tenants.id} <> ${input.tenantId}`
          )
        )
        .limit(1);
      canRelinkUnlinkedTenant = !otherLinkedTenant;
    }
    if (!canRelinkUnlinkedTenant) {
      throw new InvitationConflictError(
        existingUser.role === input.role
          ? 'An account already exists for this email or mobile number. Manage that account instead of issuing another invitation.'
          : 'This email or mobile number is already associated with another account.'
      );
    }
  }
  if (input.role === 'TENANT' && input.tenantId) {
    const [targetTenant] = await tx
      .select({ id: schema.tenants.id, userId: schema.tenants.userId })
      .from(schema.tenants)
      .where(
        and(
          eq(schema.tenants.id, input.tenantId),
          eq(schema.tenants.organizationId, organization.id),
          isNull(schema.tenants.deletedAt)
        )
      )
      .for('update')
      .limit(1);
    if (!targetTenant) {
      throw new InvitationConflictError('Student record not found in your organization.');
    }
    if (targetTenant.userId !== null) {
      throw new InvitationConflictError('This student already has an active linked portal account.');
    }
  }

  const priorInvConditions = [
    ...(email ? [and(eq(schema.invitations.email, email), eq(schema.invitations.role, input.role))] : []),
    ...(cleanPhone ? [and(eq(schema.invitations.phone, cleanPhone), eq(schema.invitations.role, input.role))] : []),
    ...(input.tenantId ? [eq(schema.invitations.tenantId, input.tenantId)] : []),
  ];
  const priorInvitations =
    priorInvConditions.length > 0
      ? await tx
          .select()
          .from(schema.invitations)
          .where(
            and(
              eq(schema.invitations.organizationId, organization.id),
              priorInvConditions.length === 1 ? priorInvConditions[0] : or(...priorInvConditions),
              isNull(schema.invitations.acceptedAt),
              isNull(schema.invitations.revokedAt),
              isNull(schema.invitations.expiredAt),
              gt(schema.invitations.expiresAt, now)
            )
          )
          .for('update')
      : [];
  for (const prior of priorInvitations) {
    await tx.update(schema.invitations).set({ revokedAt: now }).where(eq(schema.invitations.id, prior.id));
    await recordAuditTx(tx, {
      organizationId: organization.id,
      actorUserId: input.createdByUserId,
      actorName: input.actorName,
      actorRole: input.actorRole,
      action: 'INVITATION_REPLACED',
      entityType: 'INVITATION',
      entityId: prior.id,
      metadata: { role: input.role, replacedInvitationId: prior.id },
    });
  }

  const [invitation] = await tx
    .insert(schema.invitations)
    .values({
      organizationId: organization.id,
      tenantId: input.tenantId ?? null,
      createdByUserId: input.createdByUserId,
      name: input.name.trim(),
      email,
      phone: cleanPhone,
      deliveryChannel,
      role: input.role,
      assignedPropertyIds: input.assignedPropertyIds ?? [],
      tokenHash: hashToken(token),
      expiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
      idempotencyKey: input.idempotencyKey?.trim() || null,
    })
    .returning();

  await recordAuditTx(tx, {
    organizationId: organization.id,
    actorUserId: input.createdByUserId,
    actorName: input.actorName,
    actorRole: input.actorRole,
    action: 'INVITATION_CREATED',
    entityType: 'INVITATION',
    entityId: invitation.id,
    metadata: { role: input.role, tenantId: input.tenantId ?? null },
  });

  return { invitation, organization, token };
}

export async function acceptInvitation(
  token: string,
  password: string,
  nowOrEmail: Date | string | null = new Date(),
  maybeNow?: Date
) {
  const optionalEmail = typeof nowOrEmail === 'string' ? normalizeInvitationEmail(nowOrEmail) || null : null;
  const now = nowOrEmail instanceof Date ? nowOrEmail : maybeNow ?? new Date();
  const tokenHash = hashToken(token);
  return db.transaction(async (tx) => {
    const [invitation] = await tx
      .select()
      .from(schema.invitations)
      .where(eq(schema.invitations.tokenHash, tokenHash))
      .for('update')
      .limit(1);
    if (!invitation) return null;

    if (!isInvitationActive(invitation, now)) {
      if (
        invitation.acceptedAt === null &&
        invitation.revokedAt === null &&
        invitation.expiredAt === null &&
        invitation.expiresAt.getTime() <= now.getTime()
      ) {
        await tx
          .update(schema.invitations)
          .set({ expiredAt: now })
          .where(eq(schema.invitations.id, invitation.id));
        await recordAuditTx(tx, {
          organizationId: invitation.organizationId,
          actorUserId: null,
          actorName: 'System',
          actorRole: 'SYSTEM',
          action: 'INVITATION_EXPIRED',
          entityType: 'INVITATION',
          entityId: invitation.id,
          metadata: { role: invitation.role },
        });
      }
      return null;
    }

    if (
      invitation.role !== 'OWNER' &&
      invitation.role !== 'MANAGER' &&
      invitation.role !== 'TENANT'
    ) return null;

    const [organization] = await tx
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.id, invitation.organizationId))
      .limit(1);
    if (!organization || organization.slug === PLATFORM_ORG_SLUG) return null;

    const cleanInvPhone = normalizePhone10(invitation.phone);
    const invPhone = cleanInvPhone.length === 10 ? cleanInvPhone : null;
    const invEmail = normalizeInvitationEmail(invitation.email) || null;
    const targetEmail = invEmail || optionalEmail || null;

    let existingUser: typeof schema.users.$inferSelect | undefined;
    if (invEmail) {
      [existingUser] = await tx
        .select()
        .from(schema.users)
        .where(sql`lower(${schema.users.email}) = ${invEmail}`)
        .for('update')
        .limit(1);
    } else if (invPhone) {
      [existingUser] = await tx
        .select()
        .from(schema.users)
        .where(and(eq(schema.users.phone, invPhone), eq(schema.users.isActive, true)))
        .for('update')
        .limit(1);
    }

    if (optionalEmail && !invEmail) {
      const [emailTaken] = await tx
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(sql`lower(${schema.users.email}) = ${optionalEmail}`)
        .limit(1);
      if (emailTaken && emailTaken.id !== existingUser?.id) {
        throw new InvitationConflictError('This email address is already linked to another account.');
      }
    }

    let tenant: typeof schema.tenants.$inferSelect | undefined;
    if (invitation.role === 'TENANT') {
      if (!invitation.tenantId) return null;
      [tenant] = await tx
        .select()
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.id, invitation.tenantId),
            eq(schema.tenants.organizationId, invitation.organizationId),
            isNull(schema.tenants.deletedAt),
            isNull(schema.tenants.userId)
          )
        )
        .for('update')
        .limit(1);
      const proofMethod = invEmail ? ('INVITATION_EMAIL' as const) : ('INVITATION_WHATSAPP' as const);
      if (
        !tenant ||
        !matchesInvitationTarget(invitation, {
          organizationId: tenant.organizationId,
          role: 'TENANT',
          tenantId: tenant.id,
        }) ||
        !canLinkTenantAccount({
          invitationRole: invitation.role,
          invitationOrganizationId: invitation.organizationId,
          invitationTenantId: invitation.tenantId,
          tenantOrganizationId: tenant.organizationId,
          tenantId: tenant.id,
          tenantEmail: tenant.email,
          invitationEmail: invEmail,
          tenantPhone: tenant.phone,
          invitationPhone: invPhone,
          emailOwnershipVerified: true,
          proofMethod,
        })
      ) return null;
    } else if (invitation.tenantId !== null) {
      return null;
    }

    if (
      existingUser &&
      (
        invitation.role !== 'TENANT' ||
        existingUser.organizationId !== invitation.organizationId ||
        existingUser.role !== 'TENANT' ||
        !existingUser.isActive
      )
    ) return null;

    const [claimed] = await tx
      .update(schema.invitations)
      .set({ acceptedAt: now })
      .where(
        and(
          eq(schema.invitations.id, invitation.id),
          isNull(schema.invitations.acceptedAt),
          isNull(schema.invitations.revokedAt),
          isNull(schema.invitations.expiredAt),
          gt(schema.invitations.expiresAt, now)
        )
      )
      .returning({ id: schema.invitations.id });
    if (!claimed) return null;

    const isWhatsappDelivery =
      invitation.deliveryChannel === 'WHATSAPP' || invitation.deliveryChannel === 'BOTH';
    const resolvedUserPhone = invPhone || (normalizePhone10(tenant?.phone).length === 10 ? normalizePhone10(tenant?.phone) : null);

    let user: typeof schema.users.$inferSelect;
    if (existingUser) {
      [user] = await tx
        .update(schema.users)
        .set({
          emailVerified: Boolean(invEmail) || existingUser.emailVerified,
          phoneVerified: (isWhatsappDelivery && Boolean(resolvedUserPhone)) || existingUser.phoneVerified,
          ...(!existingUser.email && targetEmail ? { email: targetEmail } : {}),
          ...(!existingUser.phone && resolvedUserPhone ? { phone: resolvedUserPhone } : {}),
          ...(!existingUser.passwordHash ? { passwordHash: hashPassword(password) } : {}),
          updatedAt: now,
        })
        .where(
          and(
            eq(schema.users.id, existingUser.id),
            eq(schema.users.organizationId, invitation.organizationId),
            eq(schema.users.role, 'TENANT'),
            eq(schema.users.isActive, true)
          )
        )
        .returning();
      if (!user) throw new Error('Invited tenant account changed during acceptance.');
    } else {
      [user] = await tx
        .insert(schema.users)
        .values({
          organizationId: invitation.organizationId,
          name: invitation.name,
          email: targetEmail,
          phone: resolvedUserPhone,
          passwordHash: hashPassword(password),
          role: invitation.role,
          assignedPropertyIds: invitation.role === 'TENANT' && tenant
            ? [tenant.propertyId]
            : invitation.assignedPropertyIds,
          isActive: true,
          emailVerified: Boolean(invEmail),
          phoneVerified: isWhatsappDelivery && Boolean(resolvedUserPhone),
        })
        .returning();
    }

    if (tenant) {
      const [linkedTenant] = await tx
        .update(schema.tenants)
        .set({
          userId: user.id,
          accountLinkStatus: 'LINKED',
          linkedAt: now,
          ...(!tenant.email && targetEmail ? { email: targetEmail } : {}),
          linkCodeHash: null,
          linkCodeExpiresAt: null,
          linkRequestedByUserId: null,
          linkRequestedAt: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(schema.tenants.id, tenant.id),
            eq(schema.tenants.organizationId, invitation.organizationId),
            isNull(schema.tenants.deletedAt),
            isNull(schema.tenants.userId)
          )
        )
        .returning({ id: schema.tenants.id });
        if (!linkedTenant) throw new Error('Invited tenant record changed during acceptance.');

      if (user.email) {
        const [prop] = await tx
          .select({ name: schema.properties.name })
          .from(schema.properties)
          .where(eq(schema.properties.id, tenant.propertyId))
          .limit(1);
        const welcomeTemplate = emailTemplates.tenantWelcomeEmail({
          tenantName: user.name,
          propertyName: prop?.name || organization.name,
          portalUrl: `${resolvePublicAppOrigin()}/tenant`,
        });
        await enqueueOutboxNotificationTx(tx, {
          organizationId: invitation.organizationId,
          propertyId: tenant.propertyId,
          tenantId: tenant.id,
          userId: user.id,
          channel: 'EMAIL',
          notificationType: 'TENANT_INVITATION',
          idempotencyKey: `tenant-welcome:${invitation.id}:${user.id}`,
          payloadJson: {
            recipient: user.email,
            subject: welcomeTemplate.subject,
            text: welcomeTemplate.text,
            html: welcomeTemplate.html,
            actionLabel: 'Open Resident Portal',
            actionUrl: `${resolvePublicAppOrigin()}/tenant`,
          },
          now,
        });
      }
    }

    let finalOrganization = organization;
    if (invitation.role === 'OWNER') {
      const claimedProperties = await tx
        .update(schema.properties)
        .set({
          ownerClaimStatus: 'CLAIMED',
          isPublic: true,
          updatedAt: now,
        })
        .where(
          and(
            eq(schema.properties.organizationId, invitation.organizationId),
            eq(schema.properties.listingOrigin, 'ADMIN_CURATED'),
            eq(schema.properties.ownerClaimStatus, 'UNCLAIMED'),
            isNull(schema.properties.deletedAt)
          )
        )
        .returning({ id: schema.properties.id });

      if (claimedProperties.length > 0) {
        await tx
          .update(schema.uploadedFiles)
          .set({
            ownerUserId: user.id,
          })
          .where(
            and(
              eq(schema.uploadedFiles.organizationId, invitation.organizationId),
              eq(schema.uploadedFiles.isPrivate, false),
              eq(schema.uploadedFiles.status, 'READY'),
              inArray(schema.uploadedFiles.category, ['PROPERTY_IMAGE', 'PROPERTY_VIDEO']),
              isNull(schema.uploadedFiles.deletedAt)
            )
          );

        await tx
          .update(schema.hostelClaimRequests)
          .set({
            status: 'APPROVED',
            reviewedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(schema.hostelClaimRequests.organizationId, invitation.organizationId),
              eq(schema.hostelClaimRequests.invitationId, invitation.id)
            )
          );

        const [convertedOrg] = await tx
          .update(schema.organizations)
          .set({
            commercialClassification: 'CUSTOMER',
            ...(invitation.email ? { email: invitation.email } : {}),
            ...(invitation.phone ? { phone: invitation.phone } : {}),
            updatedAt: now,
          })
          .where(eq(schema.organizations.id, invitation.organizationId))
          .returning();
        if (convertedOrg) {
          finalOrganization = convertedOrg;
        }
      }

      if (finalOrganization.accountTier !== 'LISTING_ONLY') {
        const activation = await activateOwnerTrialIfEligibleTx(createDbSubscriptionTx(tx), {
          organizationId: invitation.organizationId,
          actorUserId: user.id,
          actorName: user.name,
          now,
        });
        finalOrganization = {
          ...finalOrganization,
          ...activation.organization,
        };
      }
    }

    await recordAuditTx(tx, {
      organizationId: invitation.organizationId,
      actorUserId: user.id,
      actorName: user.name,
      actorRole: user.role,
      action: 'INVITATION_ACCEPTED',
      entityType: 'INVITATION',
      entityId: invitation.id,
      metadata: { role: invitation.role, tenantId: invitation.tenantId },
    });

    return { user, organization: finalOrganization };
  });
}

export async function revokeInvitation(params: {
  invitationId: number;
  organizationId: number;
  actorUserId: number;
  actorName: string;
  actorRole: AuthenticatedRole;
  reason?: string;
  now?: Date;
}): Promise<boolean> {
  const now = params.now ?? new Date();
  return db.transaction(async (tx) => {
    const [invitation] = await tx
      .select()
      .from(schema.invitations)
      .where(
        and(
          eq(schema.invitations.id, params.invitationId),
          eq(schema.invitations.organizationId, params.organizationId)
        )
      )
      .for('update')
      .limit(1);
    if (!invitation || !isInvitationActive(invitation, now)) return false;

    await tx
      .update(schema.invitations)
      .set({ revokedAt: now })
      .where(eq(schema.invitations.id, invitation.id));
    await recordAuditTx(tx, {
      organizationId: invitation.organizationId,
      actorUserId: params.actorUserId,
      actorName: params.actorName,
      actorRole: params.actorRole,
      action: 'INVITATION_REVOKED',
      entityType: 'INVITATION',
      entityId: invitation.id,
      metadata: { role: invitation.role, reason: params.reason?.trim() || null },
    });
    return true;
  });
}

export async function expirePendingInvitations(now = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    const expired = await tx
      .select()
      .from(schema.invitations)
      .where(
        and(
          lte(schema.invitations.expiresAt, now),
          isNull(schema.invitations.acceptedAt),
          isNull(schema.invitations.revokedAt),
          isNull(schema.invitations.expiredAt)
        )
      )
      .for('update');

    for (const invitation of expired) {
      await tx
        .update(schema.invitations)
        .set({ expiredAt: now })
        .where(eq(schema.invitations.id, invitation.id));
      await recordAuditTx(tx, {
        organizationId: invitation.organizationId,
        actorUserId: null,
        actorName: 'System',
        actorRole: 'SYSTEM',
        action: 'INVITATION_EXPIRED',
        entityType: 'INVITATION',
        entityId: invitation.id,
        metadata: { role: invitation.role },
      });
    }
    return expired.length;
  });
}

export function getInvitationUrl(token: string, env: NodeJS.ProcessEnv = process.env): string {
  const configuredUrl = env.APP_URL?.trim();
  if (env.NODE_ENV === 'production' && !configuredUrl) {
    throw new Error('APP_URL is required in production to deliver invitation links.');
  }
  const baseUrl = (configuredUrl || 'http://localhost:3000').replace(/\/+$/, '');
  const parsedBaseUrl = new URL(baseUrl);
  if (
    env.NODE_ENV === 'production' &&
    (parsedBaseUrl.protocol !== 'https:' ||
      parsedBaseUrl.username ||
      parsedBaseUrl.password ||
      parsedBaseUrl.search ||
      parsedBaseUrl.hash)
  ) {
    throw new Error('APP_URL must be a clean HTTPS origin in production.');
  }
  const url = new URL('/accept-invitation', parsedBaseUrl);
  url.hash = new URLSearchParams({ token }).toString();
  return url.toString();
}

export async function inspectInvitationToken(token: string, now = new Date()): Promise<
  | {
      valid: true;
      status: 'PENDING';
      role: InvitationRole;
      name: string;
      email: string | null;
      phone: string | null;
      deliveryChannel: TenantInviteDeliveryChannel;
      organizationName: string;
      expiresAt: string;
    }
  | {
      valid: false;
      status: 'INVALID' | 'EXPIRED' | 'REVOKED' | 'ACCEPTED';
      error: string;
    }
> {
  const tokenHash = hashToken(token);
  const [inv] = await db
    .select()
    .from(schema.invitations)
    .where(eq(schema.invitations.tokenHash, tokenHash))
    .limit(1);
  if (!inv) {
    return { valid: false, status: 'INVALID', error: 'This invitation link is invalid.' };
  }
  if (inv.acceptedAt) {
    return { valid: false, status: 'ACCEPTED', error: 'This invitation has already been used.' };
  }
  if (inv.revokedAt) {
    return { valid: false, status: 'REVOKED', error: 'This invitation was revoked by an administrator.' };
  }
  if (inv.expiredAt || inv.expiresAt <= now) {
    return { valid: false, status: 'EXPIRED', error: 'This invitation link has expired. Request a fresh invitation.' };
  }
  const [org] = await db
    .select({ name: schema.organizations.name, slug: schema.organizations.slug })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, inv.organizationId))
    .limit(1);
  if (!org || org.slug === PLATFORM_ORG_SLUG) {
    return { valid: false, status: 'INVALID', error: 'This invitation organization is unavailable.' };
  }
  return {
    valid: true,
    status: 'PENDING',
    role: inv.role as InvitationRole,
    name: inv.name,
    email: inv.email,
    phone: inv.phone,
    deliveryChannel: (inv.deliveryChannel || (inv.email ? 'EMAIL' : 'WHATSAPP')) as TenantInviteDeliveryChannel,
    organizationName: org.name,
    expiresAt: inv.expiresAt.toISOString(),
  };
}

export function buildInvitationEmail(params: {
  name: string;
  role: InvitationRole;
  url: string;
  organizationName?: string;
  propertyName?: string;
  roomLabel?: string;
}): { subject: string; text: string; html: string } {
  if (params.role === 'OWNER') {
    return emailTemplates.ownerInvitation({
      name: params.name,
      organizationName: params.organizationName,
      url: params.url,
      expiresHours: 24,
    });
  }
  if (params.role === 'MANAGER') {
    return emailTemplates.managerInvitation({
      name: params.name,
      organizationName: params.organizationName,
      url: params.url,
      expiresHours: 24,
    });
  }
  return emailTemplates.studentInvitation({
    name: params.name,
    organizationName: params.organizationName,
    propertyName: params.propertyName,
    roomLabel: params.roomLabel,
    url: params.url,
    expiresHours: 24,
  });
}

export async function deliverInvitation(params: {
  name: string;
  email?: string | null;
  role: InvitationRole;
  token: string;
  organizationName?: string;
  propertyName?: string;
  roomLabel?: string;
  organizationId?: number;
  actorUserId?: number;
  customEmail?: { subject: string; text: string; html: string };
}): Promise<{ invitationUrl?: string }> {
  const url = getInvitationUrl(params.token);
  const recipientEmail = normalizeInvitationEmail(params.email);
  if (!recipientEmail) {
    return { invitationUrl: url };
  }
  if (!isEmailDeliveryConfigured()) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Invitation email delivery is not configured.');
    }
    return { invitationUrl: url };
  }

  const email =
    params.customEmail ??
    buildInvitationEmail({
      name: params.name,
      role: params.role,
      url,
      organizationName: params.organizationName,
      propertyName: params.propertyName,
      roomLabel: params.roomLabel,
    });
  const emailType =
    params.role === 'OWNER'
      ? 'OWNER_INVITATION'
      : params.role === 'MANAGER'
        ? 'MANAGER_INVITATION'
        : 'TENANT_INVITATION';
  const delivery = await sendTransactionalEmail(
    { to: recipientEmail, ...email },
    {
      emailType,
      organizationId: params.organizationId ?? null,
      actorUserId: params.actorUserId ?? null,
    }
  );
  if (delivery.quotaExceeded) {
    const { EmailDailyQuotaExceededError, PLATFORM_EMAIL_DAILY_LIMIT } = await import('./emailQuota.ts');
    throw new EmailDailyQuotaExceededError({
      scope: 'PLATFORM',
      limit: PLATFORM_EMAIL_DAILY_LIMIT,
      used: PLATFORM_EMAIL_DAILY_LIMIT,
      remaining: 0,
      resetsAt: null,
    });
  }
  if (!delivery.sent) {
    throw new Error('Invitation email delivery failed.');
  }
  return {};
}

export async function acceptInvitationWithGoogle(params: {
  token: string;
  firebaseIdToken: string;
  verifyFirebaseToken?: (
    idToken: string
  ) => Promise<{ uid: string; email?: string; email_verified?: boolean }>;
  now?: Date;
}): Promise<
  | {
      kind: 'SUCCESS';
      user: typeof schema.users.$inferSelect;
      organization: typeof schema.organizations.$inferSelect;
    }
  | { kind: 'ERROR'; status: number; code: string; error: string }
> {
  const now = params.now ?? new Date();
  let decoded: { uid: string; email?: string; email_verified?: boolean };
  try {
    if (params.verifyFirebaseToken) {
      decoded = await params.verifyFirebaseToken(params.firebaseIdToken);
    } else {
      if (!adminAuth) {
        return {
          kind: 'ERROR',
          status: 503,
          code: 'GOOGLE_AUTH_UNAVAILABLE',
          error: 'Google Sign-In is not configured on this server.',
        };
      }
      decoded = await adminAuth.verifyIdToken(params.firebaseIdToken, true);
    }
  } catch {
    return {
      kind: 'ERROR',
      status: 401,
      code: 'GOOGLE_TOKEN_INVALID',
      error: 'Google verification expired or failed. Please try Continue with Google again.',
    };
  }

  const googleEmail = normalizeInvitationEmail(decoded.email);
  if (decoded.email_verified !== true || !decoded.uid || !googleEmail) {
    return {
      kind: 'ERROR',
      status: 400,
      code: 'GOOGLE_EMAIL_UNVERIFIED',
      error: 'Your Google account must have a verified email address.',
    };
  }

  const tokenHash = hashToken(params.token);
  return db.transaction(async (tx) => {
    const [invitation] = await tx
      .select()
      .from(schema.invitations)
      .where(eq(schema.invitations.tokenHash, tokenHash))
      .for('update')
      .limit(1);

    if (!invitation || !isInvitationActive(invitation, now)) {
      return {
        kind: 'ERROR' as const,
        status: 400,
        code: 'INVITATION_INVALID',
        error: 'Invitation is invalid or expired.',
      };
    }

    if (invitation.role !== 'TENANT' && invitation.role !== 'OWNER' && invitation.role !== 'MANAGER') {
      return {
        kind: 'ERROR' as const,
        status: 400,
        code: 'INVITATION_INVALID',
        error: 'Invitation is invalid or expired.',
      };
    }

    const invEmail = normalizeInvitationEmail(invitation.email) || null;
    if (invitation.role !== 'TENANT' && invEmail && invEmail !== googleEmail) {
      return {
        kind: 'ERROR' as const,
        status: 403,
        code: 'INVITATION_EMAIL_MISMATCH',
        error: `Please sign in with ${invEmail}, or set a password below instead.`,
      };
    }

    const [organization] = await tx
      .select()
      .from(schema.organizations)
      .where(eq(schema.organizations.id, invitation.organizationId))
      .limit(1);
    if (!organization || organization.slug === PLATFORM_ORG_SLUG) {
      return {
        kind: 'ERROR' as const,
        status: 400,
        code: 'INVITATION_INVALID',
        error: 'This invitation organization is unavailable.',
      };
    }

    const [uidOwner] = await tx
      .select()
      .from(schema.users)
      .where(eq(schema.users.uid, decoded.uid))
      .for('update')
      .limit(1);

    const [emailOwner] = await tx
      .select()
      .from(schema.users)
      .where(sql`lower(${schema.users.email}) = ${googleEmail}`)
      .for('update')
      .limit(1);

    if (uidOwner && emailOwner && uidOwner.id !== emailOwner.id) {
      return {
        kind: 'ERROR' as const,
        status: 409,
        code: 'GOOGLE_ACCOUNT_CONFLICT',
        error: 'This Google account is already linked to another user.',
      };
    }

    const candidateExisting = uidOwner ?? emailOwner;
    if (
      candidateExisting &&
      (invitation.role !== 'TENANT' ||
        candidateExisting.organizationId !== invitation.organizationId ||
        candidateExisting.role !== 'TENANT' ||
        !candidateExisting.isActive)
    ) {
      return {
        kind: 'ERROR' as const,
        status: 409,
        code: 'GOOGLE_ACCOUNT_CONFLICT',
        error: 'This Google account is already associated with another PGMantra account.',
      };
    }

    let tenant: typeof schema.tenants.$inferSelect | undefined;
    if (invitation.role === 'TENANT') {
      if (!invitation.tenantId) {
        return {
          kind: 'ERROR' as const,
          status: 400,
          code: 'INVITATION_INVALID',
          error: 'Invitation is missing tenant linkage.',
        };
      }
      [tenant] = await tx
        .select()
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.id, invitation.tenantId),
            eq(schema.tenants.organizationId, invitation.organizationId),
            isNull(schema.tenants.deletedAt),
            isNull(schema.tenants.userId)
          )
        )
        .for('update')
        .limit(1);
      if (!tenant) {
        return {
          kind: 'ERROR' as const,
          status: 409,
          code: 'TENANT_ALREADY_LINKED',
          error: 'This resident profile is already linked or no longer active.',
        };
      }
    }

    const cleanInvPhone = normalizePhone10(invitation.phone || tenant?.phone);
    const resolvedPhone = cleanInvPhone.length === 10 ? cleanInvPhone : null;

    if (!candidateExisting && resolvedPhone) {
      const [phoneOwner] = await tx
        .select()
        .from(schema.users)
        .where(and(eq(schema.users.phone, resolvedPhone), eq(schema.users.isActive, true)))
        .limit(1);
      if (phoneOwner) {
        return {
          kind: 'ERROR' as const,
          status: 409,
          code: 'PHONE_CONFLICT',
          error: 'An active account already exists for this mobile number. Sign in with that account first.',
        };
      }
    }

    const [claimed] = await tx
      .update(schema.invitations)
      .set({ acceptedAt: now })
      .where(
        and(
          eq(schema.invitations.id, invitation.id),
          isNull(schema.invitations.acceptedAt),
          isNull(schema.invitations.revokedAt),
          isNull(schema.invitations.expiredAt),
          gt(schema.invitations.expiresAt, now)
        )
      )
      .returning({ id: schema.invitations.id });
    if (!claimed) {
      return {
        kind: 'ERROR' as const,
        status: 400,
        code: 'INVITATION_INVALID',
        error: 'Invitation is invalid or expired.',
      };
    }

    let user: typeof schema.users.$inferSelect;
    if (candidateExisting) {
      [user] = await tx
        .update(schema.users)
        .set({
          uid: decoded.uid,
          email: googleEmail,
          emailVerified: true,
          phoneVerified: Boolean(resolvedPhone) || candidateExisting.phoneVerified,
          ...(!candidateExisting.phone && resolvedPhone ? { phone: resolvedPhone } : {}),
          lastLoginAt: now,
          updatedAt: now,
        })
        .where(eq(schema.users.id, candidateExisting.id))
        .returning();
    } else {
      [user] = await tx
        .insert(schema.users)
        .values({
          uid: decoded.uid,
          organizationId: invitation.organizationId,
          name: invitation.name,
          email: googleEmail,
          phone: resolvedPhone,
          passwordHash: null,
          role: invitation.role,
          assignedPropertyIds:
            invitation.role === 'TENANT' && tenant ? [tenant.propertyId] : invitation.assignedPropertyIds,
          isActive: true,
          emailVerified: true,
          phoneVerified: Boolean(resolvedPhone),
          lastLoginAt: now,
        })
        .returning();
    }

    if (tenant) {
      await tx
        .update(schema.tenants)
        .set({
          userId: user.id,
          accountLinkStatus: 'LINKED',
          linkedAt: now,
          ...(!tenant.email ? { email: googleEmail } : {}),
          linkCodeHash: null,
          linkCodeExpiresAt: null,
          linkRequestedByUserId: null,
          linkRequestedAt: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(schema.tenants.id, tenant.id),
            eq(schema.tenants.organizationId, invitation.organizationId),
            isNull(schema.tenants.deletedAt),
            isNull(schema.tenants.userId)
          )
        );
    }

    await recordAuditTx(tx, {
      organizationId: invitation.organizationId,
      actorUserId: user.id,
      actorName: user.name,
      actorRole: user.role,
      action: 'INVITATION_ACCEPTED',
      entityType: 'INVITATION',
      entityId: invitation.id,
      metadata: { role: invitation.role, tenantId: invitation.tenantId, method: 'GOOGLE' },
    });

    return { kind: 'SUCCESS' as const, user, organization };
  });
}
