import crypto from 'node:crypto';
import { and, desc, eq, isNull, ne } from 'drizzle-orm';
import { Response, Router } from 'express';
import { db, schema } from '../../db/index.ts';
import { geocodeIndianPlace } from '../geocoding.ts';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';
import { checkRateLimit } from '../../lib/security.ts';
import {
  adminCreateDirectoryHostelSchema,
  adminSendDirectoryActivationSchema,
  adminUpdateDirectoryHostelSchema,
} from '../../lib/validation.ts';
import { AuthRequest } from '../../middleware/auth.ts';
import { recordAuditTx } from '../audit.ts';
import { emailTemplates } from '../emailTemplates.ts';
import { validateEmailForAccountFlow } from '../emailValidation.ts';
import {
  createInvitation,
  deliverInvitation,
  getInvitationUrl,
  InvitationConflictError,
  revokeInvitation,
} from '../invitations.ts';
import { logServerError } from '../safeLogger.ts';

function createUniqueSlug(baseName: string): string {
  const clean =
    baseName
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'hostel';
  return `${clean}-${crypto.randomBytes(3).toString('hex')}`;
}

export interface PlatformDirectoryHostelsDeps {
  database?: typeof db;
  geocode?: typeof geocodeIndianPlace;
  validateEmail?: typeof validateEmailForAccountFlow;
  deliverEmailInvitation?: typeof deliverInvitation;
}

export function createPlatformDirectoryHostelsRouter(deps: PlatformDirectoryHostelsDeps = {}) {
  const router = Router();
  const database = deps.database ?? db;
  const geocode = deps.geocode ?? geocodeIndianPlace;
  const validateEmail = deps.validateEmail ?? validateEmailForAccountFlow;
  const deliverEmailInvitation = deps.deliverEmailInvitation ?? deliverInvitation;

  router.get('/', async (req: AuthRequest, res: Response) => {
    try {
      const [curatedRows, claimRows] = await Promise.all([
        database
          .select({
            property: schema.properties,
            organizationName: schema.organizations.name,
            accountTier: schema.organizations.accountTier,
            subscriptionStatus: schema.organizations.subscriptionStatus,
          })
          .from(schema.properties)
          .innerJoin(
            schema.organizations,
            eq(schema.properties.organizationId, schema.organizations.id)
          )
          .where(
            and(
              eq(schema.properties.listingOrigin, 'ADMIN_CURATED'),
              isNull(schema.properties.deletedAt),
              ne(schema.organizations.slug, PLATFORM_ORG_SLUG)
            )
          )
          .orderBy(desc(schema.properties.createdAt), desc(schema.properties.id))
          .limit(200),
        database
          .select({
            claim: schema.hostelClaimRequests,
            propertyName: schema.properties.name,
            propertySlug: schema.properties.slug,
            locality: schema.properties.locality,
            city: schema.properties.city,
          })
          .from(schema.hostelClaimRequests)
          .innerJoin(
            schema.properties,
            eq(schema.hostelClaimRequests.propertyId, schema.properties.id)
          )
          .orderBy(desc(schema.hostelClaimRequests.createdAt), desc(schema.hostelClaimRequests.id))
          .limit(150),
      ]);

      return res.json({
        hostels: curatedRows.map(({ property, accountTier, subscriptionStatus }) => ({
          id: property.id,
          organizationId: property.organizationId,
          name: property.name,
          slug: property.slug,
          address: property.address,
          locality: property.locality,
          city: property.city,
          genderType: property.genderType,
          nearbyLandmarks: property.nearbyLandmarks,
          amenities: property.amenities,
          description: property.description,
          roomPricingSummary: property.roomPricingSummary,
          latitude: property.latitude,
          longitude: property.longitude,
          contactPhone: property.contactPhone,
          isPublic: property.isPublic,
          listingOrigin: property.listingOrigin,
          ownerClaimStatus: property.ownerClaimStatus,
          ownerConfiguredAt: property.ownerConfiguredAt,
          accountTier,
          subscriptionStatus,
          createdAt: property.createdAt,
        })),
        claimRequests: claimRows.map(({ claim, propertyName, propertySlug, locality, city }) => ({
          ...claim,
          propertyName,
          propertySlug,
          locality,
          city,
        })),
      });
    } catch (err) {
      logServerError('platform.directory_hostels_list_failed', err, {
        req,
        res,
        actorId: req.user?.id,
      });
      return res.status(500).json({ error: 'Could not load curated directory hostels.' });
    }
  });

  router.post('/', async (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    try {
      const parsed = adminCreateDirectoryHostelSchema.safeParse(req.body);
      if (!parsed.success) {
        return res
          .status(400)
          .json({ error: parsed.error.issues[0]?.message || 'Invalid hostel listing details.' });
      }
      const data = parsed.data;
      const address =
        data.address.trim().length >= 3
          ? data.address.trim()
          : `${data.locality.trim()}, ${data.city.trim()}`;

      let resolvedLat = data.latitude ?? null;
      let resolvedLng = data.longitude ?? null;
      if (resolvedLat === null || resolvedLng === null) {
        const autoGeo = await geocode({
          address,
          locality: data.locality,
          landmarks: data.nearbyLandmarks,
          city: data.city,
        }).catch(() => null);
        if (autoGeo) {
          resolvedLat = autoGeo.latitude;
          resolvedLng = autoGeo.longitude;
        }
      }

      const roomPricingSummary =
        data.indicativeRentMin >= 500
          ? [
              {
                sharingType: 'TRIPLE' as const,
                monthlyRent: data.indicativeRentMin,
                acAvailable: false,
                vacantBeds: 0,
              },
              ...(data.indicativeRentMax >= data.indicativeRentMin && data.indicativeRentMax > 0
                ? [
                    {
                      sharingType: 'DOUBLE' as const,
                      monthlyRent: data.indicativeRentMax,
                      acAvailable: true,
                      vacantBeds: 0,
                    },
                  ]
                : []),
            ]
          : [];

      const created = await database.transaction(async (tx) => {
        const orgSlug = createUniqueSlug(`${data.name}-dir`);
        const [org] = await tx
          .insert(schema.organizations)
          .values({
            name: data.name,
            slug: orgSlug,
            upiPayeeName: data.name,
            planTier: 'FREE',
            accountTier: 'LISTING_ONLY',
            subscriptionStatus: 'PILOT',
            commercialClassification: 'UNCLASSIFIED',
            pilotEntitlement: true,
            phone: '',
            email: `curated+${orgSlug}@directory.pgmantra.invalid`,
            address,
            lateFeePerDay: 0,
          })
          .returning();

        const [prop] = await tx
          .insert(schema.properties)
          .values({
            organizationId: org.id,
            name: data.name,
            slug: createUniqueSlug(`${data.name}-${data.locality}`),
            address,
            locality: data.locality,
            city: data.city,
            latitude: resolvedLat,
            longitude: resolvedLng,
            nearbyLandmarks: Array.from(new Set(data.nearbyLandmarks.map((s) => s.trim()).filter(Boolean))),
            roomPricingSummary,
            genderType: data.genderType,
            amenities: Array.from(new Set(data.amenities.map((s) => s.trim()).filter(Boolean))),
            photos: ['/src/assets/images/hero_pg_coliving_1794584162558.jpg'],
            rules: [],
            contactName: 'Hostel Office (Pending Owner Setup)',
            // Mobile number is explicitly customized by owner only once claimed
            contactPhone: '',
            description:
              data.description.trim() ||
              `${data.name} is located in ${data.locality}, ${data.city}. Ask the owner to claim and configure exact tariff, mobile contact, and bed details on PGMantra.`,
            isPublic: Boolean(data.isPublic),
            recordStatus: 'ACTIVE',
            listingOrigin: 'ADMIN_CURATED',
            ownerClaimStatus: 'UNCLAIMED',
            ownerConfiguredAt: null,
            automationEnabled: false,
          })
          .returning();

        await recordAuditTx(tx, {
          organizationId: org.id,
          actorUserId: actor.id,
          actorName: actor.name,
          actorRole: 'ADMIN',
          action: 'ADMIN_DIRECTORY_HOSTEL_CREATED',
          entityType: 'PROPERTY',
          entityId: prop.id,
          metadata: {
            listingOrigin: 'ADMIN_CURATED',
            ownerClaimStatus: 'UNCLAIMED',
            isPublic: prop.isPublic,
            locality: prop.locality,
            city: prop.city,
          },
        });

        return { prop, org };
      });

      return res.status(201).json({
        hostel: {
          ...created.prop,
          accountTier: created.org.accountTier,
          subscriptionStatus: created.org.subscriptionStatus,
        },
        message: 'Directory hostel added. Toggle visibility when ready to show it on public search.',
      });
    } catch (err) {
      logServerError('platform.directory_hostel_create_failed', err, {
        req,
        res,
        actorId: actor.id,
      });
      return res.status(500).json({ error: 'Failed to create directory hostel.' });
    }
  });

  router.patch('/:propertyId', async (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    const propertyId = Number(req.params.propertyId);
    if (!Number.isSafeInteger(propertyId) || propertyId < 1) {
      return res.status(404).json({ error: 'Directory hostel not found.' });
    }
    const parsed = adminUpdateDirectoryHostelSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update.' });
    }

    try {
      const data = parsed.data;
      const result = await database.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(schema.properties)
          .where(
            and(
              eq(schema.properties.id, propertyId),
              eq(schema.properties.listingOrigin, 'ADMIN_CURATED'),
              isNull(schema.properties.deletedAt)
            )
          )
          .for('update')
          .limit(1);

        if (!existing) {
          return { notFound: true as const };
        }

        // Once claimed or configured by owner, only allow visibility toggle by admin;
        // owner owns mobile, social media, and detailed hostel values.
        const isUnclaimed = existing.ownerClaimStatus === 'UNCLAIMED';
        const patch: Record<string, unknown> = {
          updatedAt: new Date(),
        };
        if (typeof data.isPublic === 'boolean') {
          patch.isPublic = data.isPublic;
        }
        if (isUnclaimed) {
          if (data.name !== undefined) patch.name = data.name;
          if (data.locality !== undefined) patch.locality = data.locality;
          if (data.city !== undefined) patch.city = data.city;
          if (data.address !== undefined && data.address.trim()) patch.address = data.address.trim();
          if (data.genderType !== undefined) patch.genderType = data.genderType;
          if (data.nearbyLandmarks !== undefined) patch.nearbyLandmarks = data.nearbyLandmarks;
          if (data.amenities !== undefined) patch.amenities = data.amenities;
          if (data.description !== undefined) patch.description = data.description;
          if (data.latitude !== undefined) patch.latitude = data.latitude;
          if (data.longitude !== undefined) patch.longitude = data.longitude;
          if (data.indicativeRentMin !== undefined) {
            patch.roomPricingSummary =
              data.indicativeRentMin >= 500
                ? [
                    {
                      sharingType: 'TRIPLE' as const,
                      monthlyRent: data.indicativeRentMin,
                      acAvailable: false,
                      vacantBeds: 0,
                    },
                    ...(data.indicativeRentMax && data.indicativeRentMax >= data.indicativeRentMin
                      ? [
                          {
                            sharingType: 'DOUBLE' as const,
                            monthlyRent: data.indicativeRentMax,
                            acAvailable: true,
                            vacantBeds: 0,
                          },
                        ]
                      : []),
                  ]
                : [];
          }
        } else if (
          data.name !== undefined ||
          data.description !== undefined ||
          data.amenities !== undefined ||
          data.indicativeRentMin !== undefined
        ) {
          return {
            conflict:
              'This hostel has already been claimed by its owner. Details must be updated from the owner account.',
          };
        }

        const [updated] = await tx
          .update(schema.properties)
          .set(patch)
          .where(eq(schema.properties.id, propertyId))
          .returning();

        await recordAuditTx(tx, {
          organizationId: existing.organizationId,
          actorUserId: actor.id,
          actorName: actor.name,
          actorRole: 'ADMIN',
          action: 'ADMIN_DIRECTORY_HOSTEL_UPDATED',
          entityType: 'PROPERTY',
          entityId: existing.id,
          metadata: { isPublic: updated.isPublic, ownerClaimStatus: updated.ownerClaimStatus },
        });

        return { updated };
      });

      if ('notFound' in result) return res.status(404).json({ error: 'Directory hostel not found.' });
      if ('conflict' in result) return res.status(409).json({ error: result.conflict });

      return res.json({ hostel: result.updated });
    } catch (err) {
      logServerError('platform.directory_hostel_update_failed', err, {
        req,
        res,
        actorId: actor.id,
      });
      return res.status(500).json({ error: 'Failed to update directory hostel.' });
    }
  });

  router.delete('/:propertyId', async (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    const propertyId = Number(req.params.propertyId);
    if (!Number.isSafeInteger(propertyId) || propertyId < 1) {
      return res.status(404).json({ error: 'Directory hostel not found.' });
    }
    try {
      const now = new Date();
      const outcome = await database.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(schema.properties)
          .where(
            and(
              eq(schema.properties.id, propertyId),
              eq(schema.properties.listingOrigin, 'ADMIN_CURATED'),
              isNull(schema.properties.deletedAt)
            )
          )
          .for('update')
          .limit(1);

        if (!existing) return { status: 404 as const, error: 'Directory hostel not found.' };
        if (existing.ownerClaimStatus !== 'UNCLAIMED') {
          return {
            status: 409 as const,
            error: 'Claimed hostels cannot be deleted from curated directory manager.',
          };
        }

        await tx
          .update(schema.properties)
          .set({ isPublic: false, recordStatus: 'ARCHIVED', deletedAt: now, updatedAt: now })
          .where(eq(schema.properties.id, existing.id));

        await recordAuditTx(tx, {
          organizationId: existing.organizationId,
          actorUserId: actor.id,
          actorName: actor.name,
          actorRole: 'ADMIN',
          action: 'ADMIN_DIRECTORY_HOSTEL_DELETED',
          entityType: 'PROPERTY',
          entityId: existing.id,
        });

        return { status: 200 as const };
      });

      if (outcome.status !== 200) {
        return res.status(outcome.status).json({ error: outcome.error });
      }
      return res.json({ deleted: true });
    } catch (err) {
      logServerError('platform.directory_hostel_delete_failed', err, {
        req,
        res,
        actorId: actor.id,
      });
      return res.status(500).json({ error: 'Failed to remove directory hostel.' });
    }
  });

  router.post('/:propertyId/send-activation', async (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    const propertyId = Number(req.params.propertyId);
    if (!Number.isSafeInteger(propertyId) || propertyId < 1) {
      return res.status(404).json({ error: 'Directory hostel not found.' });
    }
    try {
      if (!(await checkRateLimit(`platform-invites:${actor.id}`, 25, 15 * 60 * 1000))) {
        return res.status(429).json({ error: 'Too many activation links sent. Try again shortly.' });
      }

      const parsed = adminSendDirectoryActivationSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid activation details.' });
      }
      const emailCheck = await validateEmail(parsed.data.ownerEmail);
      if (!emailCheck.ok) {
        return res.status(400).json({ code: emailCheck.code, error: emailCheck.error });
      }
      const ownerPhone10 = parsed.data.ownerPhone
        ? parsed.data.ownerPhone.replace(/\D/g, '').slice(-10)
        : '';

      const [prop] = await database
        .select()
        .from(schema.properties)
        .where(
          and(
            eq(schema.properties.id, propertyId),
            eq(schema.properties.listingOrigin, 'ADMIN_CURATED'),
            isNull(schema.properties.deletedAt)
          )
        )
        .limit(1);
      if (!prop) {
        return res.status(404).json({ error: 'Directory hostel not found.' });
      }
      if (prop.ownerClaimStatus !== 'UNCLAIMED') {
        return res.status(409).json({ error: 'This hostel has already been claimed by an owner.' });
      }

      await database
        .update(schema.organizations)
        .set({
          accountTier: parsed.data.accountTier,
          email: emailCheck.normalizedEmail,
          ...(ownerPhone10 ? { phone: ownerPhone10 } : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.organizations.id, prop.organizationId));

      const invitation = await createInvitation({
        organizationId: prop.organizationId,
        createdByUserId: actor.id,
        actorName: actor.name,
        actorRole: 'ADMIN',
        name: parsed.data.ownerName,
        email: emailCheck.normalizedEmail,
        phone: ownerPhone10 || undefined,
        role: 'OWNER',
      });

      const acceptUrl = getInvitationUrl(invitation.token);
      const customEmail = emailTemplates.hostelHandoverActivation({
        ownerName: parsed.data.ownerName,
        hostelName: prop.name,
        locality: prop.locality,
        city: prop.city,
        accountTier: parsed.data.accountTier,
        acceptUrl,
      });

      let deliveryResult: { invitationUrl?: string };
      try {
        deliveryResult = await deliverEmailInvitation({
          name: parsed.data.ownerName,
          email: emailCheck.normalizedEmail,
          role: 'OWNER',
          token: invitation.token,
          organizationName: prop.name,
          customEmail,
        });
      } catch (err) {
        await revokeInvitation({
          invitationId: invitation.invitation.id,
          organizationId: prop.organizationId,
          actorUserId: actor.id,
          actorName: actor.name,
          actorRole: 'ADMIN',
          reason: 'Handover activation email delivery failed',
        });
        logServerError('platform.directory_activation_email_failed', err, {
          req,
          res,
          actorId: actor.id,
          organizationId: prop.organizationId,
        });
        return res.status(503).json({
          error: 'Could not send activation email right now. Please verify email configuration.',
        });
      }

      if (parsed.data.claimId) {
        await database
          .update(schema.hostelClaimRequests)
          .set({
            status: 'INVITATION_SENT',
            invitationId: invitation.invitation.id,
            reviewedByUserId: actor.id,
            reviewedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(schema.hostelClaimRequests.id, parsed.data.claimId),
              eq(schema.hostelClaimRequests.propertyId, prop.id)
            )
          );
      }

      await database.transaction(async (tx) => {
        await recordAuditTx(tx, {
          organizationId: prop.organizationId,
          actorUserId: actor.id,
          actorName: actor.name,
          actorRole: 'ADMIN',
          action: 'DIRECTORY_HANDOVER_INVITE_SENT',
          entityType: 'PROPERTY',
          entityId: prop.id,
          metadata: {
            invitationId: invitation.invitation.id,
            claimId: parsed.data.claimId ?? null,
            accountTier: parsed.data.accountTier,
          },
        });
      });

      return res.status(202).json({
        message: 'Activation link issued for the hostel owner.',
        ...(deliveryResult.invitationUrl ? { invitationUrl: deliveryResult.invitationUrl } : {}),
      });
    } catch (err) {
      if (err instanceof InvitationConflictError) {
        return res.status(err.status).json({ error: err.message });
      }
      logServerError('platform.directory_send_activation_failed', err, {
        req,
        res,
        actorId: actor.id,
      });
      return res.status(500).json({ error: 'Could not send activation link.' });
    }
  });

  router.post('/claims/:claimId/reject', async (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    const claimId = Number(req.params.claimId);
    if (!Number.isSafeInteger(claimId) || claimId < 1) {
      return res.status(404).json({ error: 'Claim request not found.' });
    }
    try {
      const [updated] = await database
        .update(schema.hostelClaimRequests)
        .set({
          status: 'REJECTED',
          reviewedByUserId: actor.id,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.hostelClaimRequests.id, claimId),
            eq(schema.hostelClaimRequests.status, 'PENDING')
          )
        )
        .returning();
      if (!updated) {
        return res.status(404).json({ error: 'Pending claim request not found.' });
      }
      return res.json({ claim: updated, message: 'Claim request marked rejected.' });
    } catch (err) {
      logServerError('platform.directory_claim_reject_failed', err, {
        req,
        res,
        actorId: actor.id,
      });
      return res.status(500).json({ error: 'Failed to reject claim request.' });
    }
  });

  return router;
}

export const platformDirectoryHostelsRouter = createPlatformDirectoryHostelsRouter();
