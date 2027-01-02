import { Router } from 'express';
import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db, schema } from '../../db/index.ts';
import { checkPlanBedLimit, checkPlanFeatureAccess, checkPlanPropertyLimit, checkPlanRoomLimit } from '../../lib/billing.ts';
import {
  addRoomBedsSchema,
  bulkCreateRoomsSchema,
  convertRoomCategorySchema,
  createFloorSchema,
  createPropertySchema,
  createRoomSchema,
  rearrangeRoomBedsSchema,
  updateRoomCapacitySchema,
  updateRoomSchema,
  updateBedStatusSchema,
} from '../../lib/validation.ts';
import { createSelfRegistrationSettingsHandlers } from './registrations.ts';
import {
  formatFloorDisplayName,
  inferRoomTypeFromSharing,
} from '../../lib/bulkRoomWizard.ts';
import {
  AuthRequest,
  canAccessProperty,
  getAllowedPropertyIds,
  requireAuth,
  requireRole,
} from '../../middleware/auth.ts';
import {
  floorBelongsToProperty,
  isUploadedFileReference,
  parseUploadedFileId,
  validatePropertyPhotoReferences,
  type UploadedFileReferenceRecord,
} from './authorization.ts';
import { logAudit, recordAuditTx } from '../audit.ts';
import { geocodeIndianPlace } from '../geocoding.ts';
import {
  extractPlusCode,
  mergeRoomPricing,
  summarizeRoomsByType,
} from '../../lib/geoRanking.ts';
import {
  EMPTY_PROPERTY_PUBLIC_EXTRAS,
  EMPTY_PROPERTY_SOCIAL_LINKS,
  normalizeManualVacantBeds,
  sanitizePropertySocialLinks,
} from '../../lib/socialLinks.ts';
import {
  loadPropertyPublicExtrasMap,
  PROPERTY_SOCIAL_ACTION,
  PROPERTY_SOCIAL_ENTITY_TYPE,
} from '../propertySocialLinks.ts';
import {
  acquireAdvisoryLockIfSupported,
  buildConflictPayload,
  extractRequestIdempotencyKey,
  isPgUniqueViolation,
  normalizeComparableText,
} from '../utils/duplicatePrevention.ts';
import {
  mergePhotosAndVideos,
  resolveExternalVideoEmbed,
} from '../../lib/propertyMedia.ts';
import { loadUploadedMediaMetaMap, splitPropertyMedia } from '../propertyMediaDb.ts';
import { addRoomBeds, bedLabelForNumber, RoomCapacityError, setRoomCapacity } from '../roomCapacity.ts';
import {
  canPropertyBeArchived,
  createArchivedPropertySchema,
  isActiveHostelProperty,
} from '../historicalLogbookPolicy.ts';
import { logServerError } from '../safeLogger.ts';

export const propertiesRouter = Router();

function naturalRoomCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

class BedUpdateError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

async function validatePropertyPhotos(
  user: NonNullable<AuthRequest['user']>,
  photos: string[],
  existingPhotos: readonly string[] = [],
  executor: Pick<typeof db, 'select'> = db,
  lockRows = false
): Promise<{ ok: true } | { ok: false; status: 400 | 403; error: string }> {
  const fileIds: number[] = [];
  for (const photo of photos) {
    if (!isUploadedFileReference(photo)) continue;
    const fileId = parseUploadedFileId(photo);
    if (fileId === null) {
      return { ok: false, status: 400, error: 'Invalid property photo file URL' };
    }
    if (!existingPhotos.includes(photo)) {
      fileIds.push(fileId);
    }
  }

  const fileMap = new Map<number, UploadedFileReferenceRecord>();
  if (fileIds.length > 0) {
    const uniqueIds = [...new Set(fileIds)].sort((a, b) => a - b);
    const baseQuery = executor
      .select({
        id: schema.uploadedFiles.id,
        organizationId: schema.uploadedFiles.organizationId,
        ownerUserId: schema.uploadedFiles.ownerUserId,
        isPrivate: schema.uploadedFiles.isPrivate,
        status: schema.uploadedFiles.status,
        tenantId: schema.uploadedFiles.tenantId,
      })
      .from(schema.uploadedFiles)
      .where(inArray(schema.uploadedFiles.id, uniqueIds))
      .orderBy(asc(schema.uploadedFiles.id));
    const rows = lockRows ? await baseQuery.for('update') : await baseQuery;
    for (const row of rows) {
      fileMap.set(row.id, row);
    }
  }

  return validatePropertyPhotoReferences(user, photos, fileMap, existingPhotos);
}

propertiesRouter.get('/', requireAuth, requireRole('OWNER', 'MANAGER'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const includeArchived = String(req.query.includeArchived || '').toLowerCase() === 'true';
    const orgProps = await db
      .select()
      .from(schema.properties)
      .where(and(eq(schema.properties.organizationId, user.organizationId), isNull(schema.properties.deletedAt)))
      .orderBy(asc(schema.properties.id));

    const allowedIds = new Set(getAllowedPropertyIds(user, orgProps.map((p) => p.id)));
    const visibleProps = orgProps.filter((p) => allowedIds.has(p.id));
    if (visibleProps.length === 0) {
      return res.json({ properties: [], archivedProperties: [] });
    }

    const [allBeds, allRooms, historicalTenantCounts, mediaMetaMap, extrasMap] = await Promise.all([
      db
        .select()
        .from(schema.beds)
        .where(
          and(
            eq(schema.beds.organizationId, user.organizationId),
            inArray(schema.beds.propertyId, [...allowedIds])
          )
        ),
      db
        .select()
        .from(schema.rooms)
        .where(
          and(
            eq(schema.rooms.organizationId, user.organizationId),
            inArray(schema.rooms.propertyId, [...allowedIds])
          )
        ),
      db
        .select({
          propertyId: schema.tenants.propertyId,
          total: count(),
        })
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.organizationId, user.organizationId),
            inArray(schema.tenants.propertyId, [...allowedIds]),
            eq(schema.tenants.recordSource, 'HISTORICAL_IMPORT'),
            isNull(schema.tenants.deletedAt)
          )
        )
        .groupBy(schema.tenants.propertyId),
      loadUploadedMediaMetaMap(visibleProps.map((p) => (Array.isArray(p.photos) ? p.photos : []))),
      loadPropertyPublicExtrasMap(db, [...allowedIds]),
    ]);
    const historicalCountByProp = new Map(historicalTenantCounts.map((row) => [row.propertyId, Number(row.total)]));

    const enriched = visibleProps.map((p) => {
      const pBeds = allBeds.filter((b) => b.propertyId === p.id);
      const pRooms = allRooms.filter((r) => r.propertyId === p.id);
      const rentableRoomIds = new Set(
        pRooms.filter((r) => r.roomCategory !== 'MANAGEMENT').map((r) => r.id)
      );
      const rentableBeds = pBeds.filter((b) => rentableRoomIds.has(b.roomId));
      const split = splitPropertyMedia(Array.isArray(p.photos) ? p.photos : [], mediaMetaMap, false);
      const pricing = mergeRoomPricing(
        summarizeRoomsByType(pRooms, pBeds),
        Array.isArray(p.roomPricingSummary) ? p.roomPricingSummary : []
      );
      const extras = extrasMap.get(p.id) ?? EMPTY_PROPERTY_PUBLIC_EXTRAS;
      return {
        ...p,
        photos: split.photos,
        videos: split.videos,
        socialLinks: {
          instagramUrl: extras.instagramUrl || EMPTY_PROPERTY_SOCIAL_LINKS.instagramUrl,
          facebookUrl: extras.facebookUrl || EMPTY_PROPERTY_SOCIAL_LINKS.facebookUrl,
          youtubeUrl: extras.youtubeUrl || EMPTY_PROPERTY_SOCIAL_LINKS.youtubeUrl,
        },
        manualVacantBeds: extras.manualVacantBeds,
        roomSummary: pricing.roomSummary,
        stats: {
          totalRooms: pRooms.length,
          rentableRooms: rentableRoomIds.size,
          managementRoomsCount: pRooms.length - rentableRoomIds.size,
          totalBeds: rentableBeds.length,
          occupiedBeds: rentableBeds.filter((b) => b.status === 'OCCUPIED').length,
          vacantBeds: rentableBeds.filter((b) => b.status === 'VACANT').length,
          reservedBeds: rentableBeds.filter((b) => b.status === 'RESERVED').length,
          maintenanceBeds: rentableBeds.filter((b) => b.status === 'MAINTENANCE').length,
          historicalStayCount: historicalCountByProp.get(p.id) ?? 0,
        },
      };
    });

    const activeProperties = enriched.filter((p) => isActiveHostelProperty(p));
    const archivedProperties = enriched.filter((p) => !isActiveHostelProperty(p));

    return res.json({
      properties: includeArchived ? enriched : activeProperties,
      archivedProperties,
    });
  } catch (err) {
    logServerError('properties.list_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to load properties' });
  }
});

export interface PropertyAttachmentDeps {
  database?: typeof db;
  auditTxWriter?: typeof recordAuditTx;
}

export function createPropertyWriteHandlers(deps: PropertyAttachmentDeps = {}) {
  const database = deps.database ?? db;
  const auditTxWriter = deps.auditTxWriter ?? recordAuditTx;

  const createPropertyHandler = async (req: AuthRequest, res: import('express').Response) => {
    try {
      const user = req.user!;
      const parsed = createPropertySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid property data' });
      }
      const { key: idempotencyKey, invalid: invalidIdempotencyKey } = extractRequestIdempotencyKey(
        req,
        parsed.data.idempotencyKey
      );
      if (invalidIdempotencyKey) {
        return res.status(400).json({ error: 'Idempotency-Key must be between 8 and 128 characters.' });
      }

      const [org] = await database
        .select()
        .from(schema.organizations)
        .where(eq(schema.organizations.id, user.organizationId))
        .limit(1);
      const [propCountRow] = await database
        .select({ total: count() })
        .from(schema.properties)
        .where(
          and(
            eq(schema.properties.organizationId, user.organizationId),
            eq(schema.properties.recordStatus, 'ACTIVE'),
            isNull(schema.properties.deletedAt)
          )
        );

      const hostelFeature = checkPlanFeatureAccess({
        feature: 'hostels',
        planTier: org?.planTier,
        subscription: org ?? null,
      });
      if (!hostelFeature.allowed) {
        return res.status(hostelFeature.subscriptionBlocked ? 402 : 403).json({
          error: hostelFeature.message,
          ...(hostelFeature.subscriptionBlocked
            ? { code: 'SUBSCRIPTION_REQUIRED', subscriptionStatus: hostelFeature.subscriptionStatus }
            : { code: 'FEATURE_NOT_ENTITLED' }),
        });
      }

      const propLimit = checkPlanPropertyLimit({
        planTier: org?.planTier,
        currentProperties: propCountRow?.total ?? 0,
        subscription: org ?? null,
      });
      if (!propLimit.allowed) {
        return res.status(propLimit.subscriptionBlocked ? 402 : 403).json({
          error: propLimit.message,
          ...(propLimit.subscriptionBlocked
            ? { code: 'SUBSCRIPTION_REQUIRED', subscriptionStatus: propLimit.subscriptionStatus }
            : {}),
        });
      }

      const baseSlug = slugify(parsed.data.name) || 'pg-property';
      const slug = `${baseSlug}-${Date.now().toString().slice(-4)}`;

      let resolvedLat = parsed.data.latitude ?? null;
      let resolvedLng = parsed.data.longitude ?? null;
      if (resolvedLat === null || resolvedLng === null) {
        const autoGeo = await geocodeIndianPlace({
          address: parsed.data.address,
          locality: parsed.data.locality,
          landmarks: parsed.data.nearbyLandmarks,
          city: parsed.data.city,
        }).catch(() => null);
        if (autoGeo) {
          resolvedLat = autoGeo.latitude;
          resolvedLng = autoGeo.longitude;
        }
      }

      const videosList = parsed.data.videos ?? [];
      for (const vidUrl of videosList) {
        if (!isUploadedFileReference(vidUrl) && resolveExternalVideoEmbed(vidUrl) === null) {
          return res.status(400).json({
            error: 'Video must be an uploaded MP4/WebM/MOV file or a supported YouTube, Instagram Reel, Vimeo, Google Drive, or MP4 link.',
          });
        }
      }

      const initialPhotos = parsed.data.photos.length
        ? parsed.data.photos
        : ['/src/assets/images/hero_pg_coliving_1794584162558.jpg'];
      const combinedMedia = mergePhotosAndVideos(initialPhotos, videosList);

      const txResult = await database.transaction(async (tx) => {
        await acquireAdvisoryLockIfSupported(tx, 'org-property-create', user.organizationId);

        if (idempotencyKey) {
          const [replayProp] = await tx
            .select()
            .from(schema.properties)
            .where(
              and(
                eq(schema.properties.organizationId, user.organizationId),
                eq(schema.properties.idempotencyKey, idempotencyKey)
              )
            )
            .limit(1);
          if (replayProp) {
            return {
              created: replayProp,
              socialLinks: { ...EMPTY_PROPERTY_SOCIAL_LINKS },
              manualVacantBeds: null,
              idempotentReplay: true,
            };
          }
        }

        const existingActiveOrgProps = await tx
          .select({
            id: schema.properties.id,
            name: schema.properties.name,
            city: schema.properties.city,
          })
          .from(schema.properties)
          .where(
            and(
              eq(schema.properties.organizationId, user.organizationId),
              eq(schema.properties.recordStatus, 'ACTIVE'),
              isNull(schema.properties.deletedAt)
            )
          );
        const dupProp = existingActiveOrgProps.find(
          (p) =>
            normalizeComparableText(p.name) === normalizeComparableText(parsed.data.name) &&
            normalizeComparableText(p.city) === normalizeComparableText(parsed.data.city)
        );
        if (dupProp) {
          return {
            errorStatus: 409 as const,
            error: `A hostel named "${dupProp.name}" already exists in ${dupProp.city} under your account.`,
            code: 'DUPLICATE_PROPERTY',
            conflictRecord: {
              entityType: 'PROPERTY' as const,
              id: dupProp.id,
              label: `${dupProp.name} (${dupProp.city})`,
              viewUrl: `/dashboard/properties?propertyId=${dupProp.id}`,
              editUrl: `/dashboard/properties?propertyId=${dupProp.id}&edit=1`,
            },
          };
        }

        if (typeof (tx as { execute?: unknown }).execute === 'function') {
          const livePropLimit = checkPlanPropertyLimit({
            planTier: org?.planTier,
            currentProperties: existingActiveOrgProps.length,
            subscription: org ?? null,
          });
          if (!livePropLimit.allowed) {
            return {
              errorStatus: livePropLimit.subscriptionBlocked ? 402 : 403,
              error: livePropLimit.message || 'Property limit reached.',
            };
          }
        }

        const mediaCheck = await validatePropertyPhotos(user, combinedMedia, [], tx, true);
        if (!mediaCheck.ok) {
          return { errorStatus: mediaCheck.status, error: mediaCheck.error };
        }

        const [created] = await tx
          .insert(schema.properties)
          .values({
            organizationId: user.organizationId,
            name: parsed.data.name,
            slug,
            address: parsed.data.address,
            locality: parsed.data.locality,
            city: parsed.data.city,
            latitude: resolvedLat,
            longitude: resolvedLng,
            nearbyLandmarks: parsed.data.nearbyLandmarks ?? [],
            roomPricingSummary: parsed.data.roomPricingSummary ?? [],
            genderType: parsed.data.genderType,
            amenities: Array.from(new Set(parsed.data.amenities.map((s) => s.trim()).filter(Boolean))),
            rules: Array.from(new Set(parsed.data.rules.map((s) => s.trim()).filter(Boolean))),
            photos: combinedMedia,
            contactName: parsed.data.contactName,
            contactPhone: parsed.data.contactPhone.replace(/\D/g, '').slice(-10),
            description: parsed.data.description,
            isPublic: parsed.data.isPublic,
            billingMode: parsed.data.billingMode,
            billingDay: parsed.data.billingDay,
            automationEnabled: true,
            logbookActivatedAt: new Date(),
            logbookActivatedByUserId: user.id,
            idempotencyKey,
          })
          .returning();

        // Auto-create Ground/1st Floor so the bed-map is immediately usable
        await tx.insert(schema.floors).values({
          organizationId: user.organizationId,
          propertyId: created.id,
          name: '1st Floor',
          floorNumber: 1,
        });

        await auditTxWriter(tx, {
          organizationId: user.organizationId,
          propertyId: created.id,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'PROPERTY_CREATED',
          entityType: 'PROPERTY',
          entityId: created.id,
          idempotencyKey: `prop-created:${created.id}`,
          metadata: { propertyId: created.id, city: created.city, genderType: created.genderType },
        });

        const socialLinks = parsed.data.socialLinks
          ? sanitizePropertySocialLinks(parsed.data.socialLinks)
          : { ...EMPTY_PROPERTY_SOCIAL_LINKS };
        const manualVacantBeds = normalizeManualVacantBeds(parsed.data.manualVacantBeds);
        if (
          (parsed.data.socialLinks &&
            (socialLinks.instagramUrl || socialLinks.facebookUrl || socialLinks.youtubeUrl)) ||
          manualVacantBeds !== null
        ) {
          await auditTxWriter(tx, {
            organizationId: user.organizationId,
            actorUserId: user.id,
            actorName: user.name,
            actorRole: user.role,
            action: PROPERTY_SOCIAL_ACTION,
            entityType: PROPERTY_SOCIAL_ENTITY_TYPE,
            entityId: created.id,
            metadata: { ...socialLinks, manualVacantBeds },
          });
        }

        return { created, socialLinks, manualVacantBeds, idempotentReplay: false };
      });

      if ('errorStatus' in txResult && txResult.errorStatus !== undefined) {
        return res.status(txResult.errorStatus).json(
          buildConflictPayload({
            error: txResult.error || 'Could not create property',
            code: ('code' in txResult && txResult.code) || 'PROPERTY_CREATE_ERROR',
            conflictRecord: 'conflictRecord' in txResult ? txResult.conflictRecord : undefined,
          })
        );
      }

      return res.status(txResult.idempotentReplay ? 200 : 201).json({
        property: {
          ...txResult.created,
          photos: initialPhotos,
          videos: videosList,
          socialLinks: txResult.socialLinks,
          manualVacantBeds: txResult.manualVacantBeds,
        },
        idempotentReplay: txResult.idempotentReplay,
      });
    } catch (err) {
      if (
        isPgUniqueViolation(err, 'properties_org_active_name_city_unique_idx') ||
        isPgUniqueViolation(err, 'properties_active_name_city_locality_unique_idx')
      ) {
        return res.status(409).json(
          buildConflictPayload({
            error: 'A hostel with this name already exists in this city/locality.',
            code: 'DUPLICATE_PROPERTY',
          })
        );
      }
      if (isPgUniqueViolation(err, 'properties_org_idempotency_idx')) {
        return res.status(409).json(
          buildConflictPayload({
            error: 'Duplicate property submission prevented.',
            code: 'DUPLICATE_SUBMISSION',
          })
        );
      }
      logServerError('properties.create_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
      return res.status(500).json({ error: 'Failed to create property' });
    }
  };

  const updatePropertyHandler = async (req: AuthRequest, res: import('express').Response) => {
    try {
      const user = req.user!;
      const propId = Number(req.params.id);
      if (!canAccessProperty(user, propId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }

      const parsed = createPropertySchema.partial().safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update payload' });
      }

      if (parsed.data.videos !== undefined) {
        for (const vidUrl of parsed.data.videos) {
          if (!isUploadedFileReference(vidUrl) && resolveExternalVideoEmbed(vidUrl) === null) {
            return res.status(400).json({
              error: 'Video must be an uploaded MP4/WebM/MOV file or a supported YouTube, Instagram Reel, Vimeo, Google Drive, or MP4 link.',
            });
          }
        }
      }

      const updatePayload: Record<string, unknown> = {
        ...parsed.data,
        updatedAt: new Date(),
      };
      delete updatePayload.videos;
      delete updatePayload.socialLinks;
      delete updatePayload.manualVacantBeds;
      if (parsed.data.contactPhone) {
        updatePayload.contactPhone = parsed.data.contactPhone.replace(/\D/g, '').slice(-10);
      }
      if (parsed.data.amenities !== undefined) {
        updatePayload.amenities = Array.from(
          new Set(parsed.data.amenities.map((s) => s.trim()).filter(Boolean))
        );
      }
      if (parsed.data.rules !== undefined) {
        updatePayload.rules = Array.from(
          new Set(parsed.data.rules.map((s) => s.trim()).filter(Boolean))
        );
      }

      const needsAutoGeocode =
        ((parsed.data.latitude == null || parsed.data.longitude == null) &&
          Boolean(parsed.data.address || parsed.data.locality || parsed.data.city || parsed.data.nearbyLandmarks)) ||
        (parsed.data.latitude === undefined &&
          parsed.data.longitude === undefined &&
          Boolean(parsed.data.address && extractPlusCode(parsed.data.address)));
      if (needsAutoGeocode) {
        const autoGeo = await geocodeIndianPlace({
          address: parsed.data.address,
          locality: parsed.data.locality,
          landmarks: parsed.data.nearbyLandmarks,
          city: parsed.data.city,
        }).catch(() => null);
        if (autoGeo) {
          updatePayload.latitude = autoGeo.latitude;
          updatePayload.longitude = autoGeo.longitude;
        }
      }

      const incomingMediaCandidates = [
        ...(parsed.data.photos ?? []),
        ...(parsed.data.videos ?? []),
      ];

      const txResult = await database.transaction(async (tx) => {
        // Lock referenced uploaded_files first (ascending by ID) before locking property row
        let lockedFileMap: Map<number, UploadedFileReferenceRecord & { category?: string | null; mimeType?: string | null }> | null = null;
        if (incomingMediaCandidates.length > 0) {
          const requestedFileIds: number[] = [];
          for (const item of incomingMediaCandidates) {
            if (!isUploadedFileReference(item)) continue;
            const fileId = parseUploadedFileId(item);
            if (fileId === null) {
              return { errorStatus: 400 as const, error: 'Invalid property media file URL' };
            }
            requestedFileIds.push(fileId);
          }
          if (requestedFileIds.length > 0) {
            const uniqueIds = [...new Set(requestedFileIds)].sort((a, b) => a - b);
            const lockedRows = await tx
              .select({
                id: schema.uploadedFiles.id,
                organizationId: schema.uploadedFiles.organizationId,
                ownerUserId: schema.uploadedFiles.ownerUserId,
                isPrivate: schema.uploadedFiles.isPrivate,
                status: schema.uploadedFiles.status,
                tenantId: schema.uploadedFiles.tenantId,
                category: schema.uploadedFiles.category,
                mimeType: schema.uploadedFiles.mimeType,
              })
              .from(schema.uploadedFiles)
              .where(inArray(schema.uploadedFiles.id, uniqueIds))
              .orderBy(asc(schema.uploadedFiles.id))
              .for('update');
            lockedFileMap = new Map(lockedRows.map((row) => [row.id, row]));
          }
        }

        const [existing] = await tx
          .select()
          .from(schema.properties)
          .where(
            and(
              eq(schema.properties.id, propId),
              eq(schema.properties.organizationId, user.organizationId),
              isNull(schema.properties.deletedAt)
            )
          )
          .for('update')
          .limit(1);

        if (!existing) {
          return { notFound: true as const };
        }
        if ((existing.recordStatus ?? 'ACTIVE') === 'ARCHIVED' && parsed.data.isPublic === true) {
          return {
            errorStatus: 409 as const,
            error: 'Archived or closed hostels cannot be published to the public directory.',
          };
        }

        const existingMeta = await loadUploadedMediaMetaMap([existing.photos], tx);
        const existingSplit = splitPropertyMedia(existing.photos, existingMeta, false);
        const nextPhotos =
          parsed.data.photos !== undefined
            ? parsed.data.photos.length > 0
              ? parsed.data.photos
              : ['/src/assets/images/hero_pg_coliving_1794584162558.jpg']
            : existingSplit.photos;
        const nextVideos =
          parsed.data.videos !== undefined ? parsed.data.videos : existingSplit.videos;

        if (parsed.data.photos !== undefined || parsed.data.videos !== undefined) {
          const combinedNext = mergePhotosAndVideos(nextPhotos, nextVideos);
          const mediaCheck = validatePropertyPhotoReferences(
            user,
            combinedNext,
            lockedFileMap ?? new Map<number, UploadedFileReferenceRecord>(),
            existing.photos
          );
          if (!mediaCheck.ok) {
            return { errorStatus: mediaCheck.status, error: mediaCheck.error };
          }
          updatePayload.photos = combinedNext;
        }

        updatePayload.ownerClaimStatus = 'CONFIGURED';
        if (!existing.ownerConfiguredAt) {
          updatePayload.ownerConfiguredAt = new Date();
        }

        const [updated] = await tx
          .update(schema.properties)
          .set(updatePayload)
          .where(
            and(
              eq(schema.properties.id, propId),
              eq(schema.properties.organizationId, user.organizationId),
              isNull(schema.properties.deletedAt)
            )
          )
          .returning();

        if (!updated) {
          return { notFound: true as const };
        }

        await auditTxWriter(tx, {
          organizationId: user.organizationId,
          propertyId: updated.id,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'PROPERTY_UPDATED',
          entityType: 'PROPERTY',
          entityId: updated.id,
          metadata: { propertyId: updated.id, isPublic: updated.isPublic },
        });

        const hasExtrasUpdate =
          parsed.data.socialLinks !== undefined || parsed.data.manualVacantBeds !== undefined;
        let updatedSocialLinks: typeof EMPTY_PROPERTY_SOCIAL_LINKS | undefined;
        let updatedManualVacantBeds: number | null | undefined;
        if (hasExtrasUpdate) {
          const priorExtrasMap = await loadPropertyPublicExtrasMap(tx, [updated.id]);
          const priorExtras = priorExtrasMap.get(updated.id) ?? EMPTY_PROPERTY_PUBLIC_EXTRAS;
          updatedSocialLinks =
            parsed.data.socialLinks !== undefined
              ? sanitizePropertySocialLinks(parsed.data.socialLinks)
              : {
                  instagramUrl: priorExtras.instagramUrl,
                  facebookUrl: priorExtras.facebookUrl,
                  youtubeUrl: priorExtras.youtubeUrl,
                };
          updatedManualVacantBeds =
            parsed.data.manualVacantBeds !== undefined
              ? normalizeManualVacantBeds(parsed.data.manualVacantBeds)
              : priorExtras.manualVacantBeds;

          await auditTxWriter(tx, {
            organizationId: user.organizationId,
            actorUserId: user.id,
            actorName: user.name,
            actorRole: user.role,
            action: PROPERTY_SOCIAL_ACTION,
            entityType: PROPERTY_SOCIAL_ENTITY_TYPE,
            entityId: updated.id,
            metadata: {
              ...updatedSocialLinks,
              manualVacantBeds: updatedManualVacantBeds,
            },
          });
        }

        return { updated, nextPhotos, nextVideos, updatedSocialLinks, updatedManualVacantBeds };
      });

      if ('notFound' in txResult && txResult.notFound) {
        return res.status(404).json({ error: 'Property not found' });
      }
      if ('errorStatus' in txResult && txResult.errorStatus !== undefined) {
        return res.status(txResult.errorStatus).json({ error: txResult.error });
      }

      return res.json({
        property: {
          ...txResult.updated,
          photos: txResult.nextPhotos,
          videos: txResult.nextVideos,
          ...(txResult.updatedSocialLinks ? { socialLinks: txResult.updatedSocialLinks } : {}),
          ...(txResult.updatedManualVacantBeds !== undefined
            ? { manualVacantBeds: txResult.updatedManualVacantBeds }
            : {}),
        },
      });
    } catch (err) {
      logServerError('properties.update_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
      return res.status(500).json({ error: 'Failed to update property' });
    }
  };

  return { createPropertyHandler, updatePropertyHandler };
}

const propertyWriteHandlers = createPropertyWriteHandlers();

propertiesRouter.get('/geocode', requireAuth, requireRole('OWNER', 'MANAGER'), async (req: AuthRequest, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const address = typeof req.query.address === 'string' ? req.query.address.trim() : '';
    const locality = typeof req.query.locality === 'string' ? req.query.locality.trim() : '';
    const city = typeof req.query.city === 'string' ? req.query.city.trim() : '';
    const landmarksRaw = typeof req.query.landmarks === 'string' ? req.query.landmarks : '';
    const landmarks = landmarksRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    if (!q && !locality && !address && !city) {
      return res.status(400).json({ error: 'Enter village, area, landmark, or city to look up GPS pin.' });
    }

    const result = await geocodeIndianPlace({
      query: q || undefined,
      address: address || undefined,
      locality: locality || undefined,
      landmarks: landmarks.length > 0 ? landmarks : undefined,
      city: city || undefined,
    });
    if (!result) {
      return res.status(404).json({
        error: 'Could not auto-detect exact coordinates. Paste a Google Maps link or capture GPS at your hostel.',
      });
    }
    return res.json(result);
  } catch (err) {
    logServerError('properties.geocode_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to look up location coordinates.' });
  }
});

propertiesRouter.post('/', requireAuth, requireRole('OWNER'), propertyWriteHandlers.createPropertyHandler);

propertiesRouter.patch('/:id', requireAuth, requireRole('OWNER', 'MANAGER'), propertyWriteHandlers.updatePropertyHandler);

propertiesRouter.delete('/:id', requireAuth, requireRole('OWNER'),  async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const propId = Number(req.params.id);

    const result = await db.transaction(async (tx) => {
      const [lockedOrganization] = await tx
        .select()
        .from(schema.organizations)
        .where(eq(schema.organizations.id, user.organizationId))
        .for('update')
        .limit(1);
      if (!lockedOrganization) return { kind: 'ORGANIZATION_NOT_FOUND' as const };

      const [property] = await tx
        .select()
        .from(schema.properties)
        .where(and(eq(schema.properties.id, propId), eq(schema.properties.organizationId, user.organizationId)))
        .for('update')
        .limit(1);
      if (!property) return { kind: 'PROPERTY_NOT_FOUND' as const };

      const activeTenants = await tx
        .select({ id: schema.tenants.id })
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.organizationId, user.organizationId),
            eq(schema.tenants.propertyId, property.id),
            eq(schema.tenants.status, 'ACTIVE'),
            isNull(schema.tenants.deletedAt)
          )
        );

      if (activeTenants.length > 0) {
        return { kind: 'ACTIVE_TENANTS' as const, count: activeTenants.length };
      }

      const [deleted] = await tx
        .update(schema.properties)
        .set({ deletedAt: new Date(), isPublic: false, updatedAt: new Date() })
        .where(and(eq(schema.properties.id, property.id), eq(schema.properties.organizationId, user.organizationId)))
        .returning();

      if (!deleted) return { kind: 'PROPERTY_NOT_FOUND' as const };

      await recordAuditTx(tx, {
        organizationId: user.organizationId,
        actorUserId: user.id,
        actorName: user.name,
        actorRole: user.role,
        action: 'PROPERTY_DELETED',
        entityType: 'PROPERTY',
        entityId: propId,
      });

      return { kind: 'DELETED' as const, property: deleted };
    });

    if (result.kind === 'ORGANIZATION_NOT_FOUND') {
      return res.status(404).json({ error: 'Organization not found' });
    }
    if (result.kind === 'PROPERTY_NOT_FOUND') {
      return res.status(404).json({ error: 'Property not found' });
    }
    if (result.kind === 'ACTIVE_TENANTS') {
      return res.status(409).json({
        error: `Cannot delete property with ${result.count} active residents. Move out residents first.`,
      });
    }

    return res.json({ ok: true });
  } catch (err) {
    logServerError('properties.delete_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to delete property' });
  }
});

propertiesRouter.get('/:id/bed-map', requireAuth, requireRole('OWNER', 'MANAGER'), async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const propId = Number(req.params.id);
    if (!canAccessProperty(user, propId)) {
      return res.status(403).json({ error: 'Access denied to this property' });
    }

    const [prop] = await db
      .select()
      .from(schema.properties)
      .where(
        and(
          eq(schema.properties.id, propId),
          eq(schema.properties.organizationId, user.organizationId),
          isNull(schema.properties.deletedAt)
        )
      )
      .limit(1);

    if (!prop) {
      return res.status(404).json({ error: 'Property not found' });
    }

    const [propFloors, propRooms, propBeds, propTenants] = await Promise.all([
      db
        .select()
        .from(schema.floors)
        .where(and(eq(schema.floors.propertyId, propId), eq(schema.floors.organizationId, user.organizationId)))
        .orderBy(asc(schema.floors.floorNumber)),
      db
        .select()
        .from(schema.rooms)
        .where(and(eq(schema.rooms.propertyId, propId), eq(schema.rooms.organizationId, user.organizationId)))
        .orderBy(asc(schema.rooms.roomNumber)),
      db
        .select()
        .from(schema.beds)
        .where(and(eq(schema.beds.propertyId, propId), eq(schema.beds.organizationId, user.organizationId)))
        .orderBy(asc(schema.beds.bedLabel)),
      db
        .select()
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.propertyId, propId),
            eq(schema.tenants.organizationId, user.organizationId),
            isNull(schema.tenants.deletedAt)
          )
        ),
    ]);

    const activeTenantByBed = new Map<number, typeof propTenants[number]>();
    for (const t of propTenants) {
      if (t.bedId && (t.status === 'ACTIVE' || t.status === 'NOTICE')) {
        activeTenantByBed.set(t.bedId, t);
      }
    }

    const floorsWithRooms = propFloors.map((floor) => {
      const floorRooms = propRooms
        .filter((r) => r.floorId === floor.id)
        .sort((a, b) => naturalRoomCompare(a.roomNumber, b.roomNumber))
        .map((room) => {
          if (room.roomCategory === 'MANAGEMENT') {
            return {
              ...room,
              capacity: 0,
              occupiedBeds: 0,
              availableBeds: 0,
              beds: [],
            };
          }
          const roomBeds = propBeds
            .filter((b) => b.roomId === room.id)
            .map((bed) => {
              const t = activeTenantByBed.get(bed.id);
              return {
                ...bed,
                effectiveRent: bed.monthlyRentOverride ?? room.rentPerBed,
                tenant: t
                  ? {
                      id: t.id,
                      name: t.name,
                      phone: t.phone,
                      status: t.status,
                      monthlyRent: t.monthlyRent,
                      joinDate: t.joinDate,
                      leaveDate: t.leaveDate,
                    }
                  : null,
              };
            });
          return {
            ...room,
            capacity: roomBeds.length,
            occupiedBeds: roomBeds.filter((bed) => Boolean(activeTenantByBed.get(bed.id))).length,
            availableBeds: roomBeds.filter(
              (bed) => bed.status === 'VACANT' && !activeTenantByBed.has(bed.id)
            ).length,
            beds: roomBeds,
          };
        });
      return { ...floor, rooms: floorRooms };
    });

    return res.json({ property: prop, floors: floorsWithRooms });
  } catch (err) {
    logServerError('properties.bed_map_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to load bed map' });
  }
});

propertiesRouter.post('/:id/floors', requireAuth, requireRole('OWNER', 'MANAGER'),  async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const propId = Number(req.params.id);
    if (!canAccessProperty(user, propId)) {
      return res.status(403).json({ error: 'Access denied' });
    }
    const parsed = createFloorSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid floor data' });
    }

    const [prop] = await db
      .select({ id: schema.properties.id, recordStatus: schema.properties.recordStatus })
      .from(schema.properties)
      .where(
        and(
          eq(schema.properties.id, propId),
          eq(schema.properties.organizationId, user.organizationId),
          isNull(schema.properties.deletedAt)
        )
      )
      .limit(1);
    if (!prop) return res.status(404).json({ error: 'Property not found' });
    if (!isActiveHostelProperty(prop)) {
      return res.status(409).json({ error: 'Archived or closed hostels cannot add floors or rooms.' });
    }

    const floorResult = await db.transaction(async (tx) => {
      await acquireAdvisoryLockIfSupported(tx, 'property-floor', propId);
      const existingFloors = await tx
        .select()
        .from(schema.floors)
        .where(and(eq(schema.floors.propertyId, propId), eq(schema.floors.organizationId, user.organizationId)));
      const dupFloor = existingFloors.find(
        (f) =>
          f.floorNumber === parsed.data.floorNumber ||
          normalizeComparableText(f.name) === normalizeComparableText(parsed.data.name)
      );
      if (dupFloor) {
        return { conflict: dupFloor as typeof schema.floors.$inferSelect };
      }

      const [created] = await tx
        .insert(schema.floors)
        .values({
          organizationId: user.organizationId,
          propertyId: propId,
          name: parsed.data.name,
          floorNumber: parsed.data.floorNumber,
        })
        .returning();

      await recordAuditTx(tx, {
        organizationId: user.organizationId,
        propertyId: propId,
        actorUserId: user.id,
        actorName: user.name,
        actorRole: user.role,
        action: 'FLOOR_CREATED',
        module: 'ROOM',
        eventCategory: 'CREATE',
        entityType: 'FLOOR',
        entityId: created.id,
        idempotencyKey: `floor-created:${created.id}`,
        metadata: {
          propertyId: propId,
          floorNumber: created.floorNumber,
          floorName: created.name,
        },
      });
      return { created };
    });

    if ('conflict' in floorResult && floorResult.conflict) {
      return res.status(409).json(
        buildConflictPayload({
          error: `Floor "${floorResult.conflict.name}" (Floor #${floorResult.conflict.floorNumber}) already exists in this hostel.`,
          code: 'DUPLICATE_FLOOR',
          conflictRecord: {
            entityType: 'FLOOR',
            id: floorResult.conflict.id,
            label: floorResult.conflict.name,
            viewUrl: `/dashboard/properties?propertyId=${propId}`,
          },
        })
      );
    }

    return res.status(201).json({ floor: floorResult.created });
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return res.status(409).json(
        buildConflictPayload({
          error: 'A floor with this number or name already exists in this hostel.',
          code: 'DUPLICATE_FLOOR',
        })
      );
    }
    logServerError('properties.floor_create_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to add floor' });
  }
});

propertiesRouter.post('/:id/rooms', requireAuth, requireRole('OWNER', 'MANAGER'),  async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const propId = Number(req.params.id);
    if (!canAccessProperty(user, propId)) {
      return res.status(403).json({ error: 'Access denied' });
    }
    const parsed = createRoomSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room data' });
    }

    const [floor] = await db
      .select()
      .from(schema.floors)
      .where(
        and(
          eq(schema.floors.id, parsed.data.floorId),
          eq(schema.floors.propertyId, propId),
          eq(schema.floors.organizationId, user.organizationId)
        )
      )
      .limit(1);
    if (!floorBelongsToProperty(floor, user.organizationId, propId)) {
      return res.status(404).json({ error: 'Selected floor not found in this property' });
    }

    const isManagementRoom = parsed.data.roomCategory === 'MANAGEMENT';
    const defaultBedCount = isManagementRoom
      ? 0
      : parsed.data.bedCount ??
        (parsed.data.roomType === 'SINGLE'
          ? 1
          : parsed.data.roomType === 'DOUBLE'
            ? 2
            : parsed.data.roomType === 'TRIPLE'
              ? 3
              : 4);

    const result = await db.transaction(async (tx) => {
      await acquireAdvisoryLockIfSupported(tx, 'org-room-bed-limit', user.organizationId);
      await acquireAdvisoryLockIfSupported(tx, 'property-room', propId);
      const [prop] = await tx
        .select({ id: schema.properties.id, recordStatus: schema.properties.recordStatus })
        .from(schema.properties)
        .where(
          and(
            eq(schema.properties.id, propId),
            eq(schema.properties.organizationId, user.organizationId),
            isNull(schema.properties.deletedAt)
          )
        )
        .for('update')
        .limit(1);
      if (!prop || !isActiveHostelProperty(prop)) {
        throw new RoomCapacityError(409, 'Archived or closed hostels cannot add active rooms or beds.');
      }
      const existingRoomsInProp = await tx
        .select({ id: schema.rooms.id, roomNumber: schema.rooms.roomNumber, floorId: schema.rooms.floorId })
        .from(schema.rooms)
        .where(and(eq(schema.rooms.propertyId, propId), eq(schema.rooms.organizationId, user.organizationId)));
      const dupRoom = existingRoomsInProp.find(
        (r) => normalizeComparableText(r.roomNumber) === normalizeComparableText(parsed.data.roomNumber)
      );
      if (dupRoom) {
        return { dupRoom };
      }
      const [org] = await tx
        .select()
        .from(schema.organizations)
        .where(eq(schema.organizations.id, user.organizationId))
        .limit(1);
      const [roomCountRow] = await tx
        .select({ total: count() })
        .from(schema.rooms)
        .innerJoin(schema.properties, eq(schema.rooms.propertyId, schema.properties.id))
        .where(
          and(
            eq(schema.rooms.organizationId, user.organizationId),
            isNull(schema.properties.deletedAt),
            eq(schema.properties.recordStatus, 'ACTIVE')
          )
        );
      const roomLimit = checkPlanRoomLimit({
        planTier: org?.planTier,
        currentRooms: roomCountRow?.total ?? 0,
        roomsToAdd: 1,
        subscription: org ?? null,
      });
      if (!roomLimit.allowed) {
        throw new RoomCapacityError(
          roomLimit.subscriptionBlocked ? 402 : 403,
          roomLimit.message || 'Room limit reached.'
        );
      }

      if (!isManagementRoom && defaultBedCount > 0) {
        const [bedCountRow] = await tx
          .select({ total: count() })
          .from(schema.beds)
          .innerJoin(schema.rooms, eq(schema.beds.roomId, schema.rooms.id))
          .innerJoin(schema.properties, eq(schema.beds.propertyId, schema.properties.id))
          .where(
            and(
              eq(schema.beds.organizationId, user.organizationId),
              eq(schema.rooms.roomCategory, 'RENTABLE'),
              isNull(schema.properties.deletedAt),
              eq(schema.properties.recordStatus, 'ACTIVE')
            )
          );

        const bedLimit = checkPlanBedLimit({
          planTier: org?.planTier,
          currentBeds: bedCountRow?.total ?? 0,
          bedsToAdd: defaultBedCount,
          subscription: org ?? null,
        });
        if (!bedLimit.allowed) {
          throw new RoomCapacityError(
            bedLimit.subscriptionBlocked ? 402 : 403,
            bedLimit.message || 'Bed limit reached.'
          );
        }
      }

      const [room] = await tx
        .insert(schema.rooms)
        .values({
          organizationId: user.organizationId,
          propertyId: propId,
          floorId: parsed.data.floorId,
          roomNumber: parsed.data.roomNumber,
          roomType: isManagementRoom ? 'SINGLE' : parsed.data.roomType,
          roomCategory: isManagementRoom ? 'MANAGEMENT' : 'RENTABLE',
          managementPurpose: isManagementRoom ? (parsed.data.managementPurpose ?? 'OWNER_STAY') : null,
          managementNote: isManagementRoom ? (parsed.data.managementNote?.trim() || null) : null,
          isAc: parsed.data.isAc,
          attachedBath: parsed.data.attachedBath,
          rentPerBed: isManagementRoom ? 0 : parsed.data.rentPerBed,
        })
        .returning();

      const beds =
        !isManagementRoom && defaultBedCount > 0
          ? await tx
              .insert(schema.beds)
              .values(
                Array.from({ length: defaultBedCount }, (_, index) => ({
                  organizationId: user.organizationId,
                  propertyId: propId,
                  floorId: parsed.data.floorId,
                  roomId: room.id,
                  bedLabel: bedLabelForNumber(index + 1),
                  status: 'VACANT' as const,
                }))
              )
              .returning()
          : [];

      await recordAuditTx(tx, {
        organizationId: user.organizationId,
        propertyId: propId,
        actorUserId: user.id,
        actorName: user.name,
        actorRole: user.role,
        action: 'ROOM_CREATED',
        module: 'ROOM',
        eventCategory: 'CREATE',
        entityType: 'ROOM',
        entityId: room.id,
        idempotencyKey: `room-created:${room.id}`,
        metadata: {
          propertyId: propId,
          floorId: room.floorId,
          roomNumber: room.roomNumber,
          roomType: room.roomType,
          bedCount: beds.length,
          rentPerBed: room.rentPerBed,
        },
      });

      return { room, beds };
    });

    if ('dupRoom' in result && result.dupRoom) {
      return res.status(409).json(
        buildConflictPayload({
          error: `Room ${result.dupRoom.roomNumber} already exists in this hostel.`,
          code: 'DUPLICATE_ROOM',
          conflictRecord: {
            entityType: 'ROOM',
            id: result.dupRoom.id,
            label: `Room ${result.dupRoom.roomNumber}`,
            viewUrl: `/dashboard/properties?propertyId=${propId}`,
          },
        })
      );
    }

    return res.status(201).json({ ...result, capacity: result.beds.length });
  } catch (err) {
    if (err instanceof RoomCapacityError) {
      return res.status(err.status).json({ error: err.message });
    }
    if (isPgUniqueViolation(err)) {
      return res.status(409).json(
        buildConflictPayload({
          error: 'A room with this number already exists in this hostel.',
          code: 'DUPLICATE_ROOM',
        })
      );
    }
    logServerError('properties.room_create_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to add room and beds' });
  }
});

export function createRoomAndBedMutationHandlers(deps: PropertyAttachmentDeps = {}) {
  const database = deps.database ?? db;
  const auditTxWriter = deps.auditTxWriter ?? recordAuditTx;

  const updateRoomHandler = async (req: AuthRequest, res: import('express').Response) => {
    try {
      const user = req.user!;
      const roomId = Number(req.params.roomId);
      if (!Number.isSafeInteger(roomId) || roomId < 1) {
        return res.status(404).json({ error: 'Room not found' });
      }
      const parsed = updateRoomSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room details' });
      }

      const updated = await database.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(schema.rooms)
          .where(and(eq(schema.rooms.id, roomId), eq(schema.rooms.organizationId, user.organizationId)))
          .for('update')
          .limit(1);

        if (!existing) {
          return { kind: 'NOT_FOUND' as const };
        }
        if (!canAccessProperty(user, existing.propertyId)) {
          return { kind: 'FORBIDDEN' as const };
        }

        const [parentProperty] = await tx
          .select({
            id: schema.properties.id,
            recordStatus: schema.properties.recordStatus,
            deletedAt: schema.properties.deletedAt,
          })
          .from(schema.properties)
          .where(
            and(
              eq(schema.properties.id, existing.propertyId),
              eq(schema.properties.organizationId, user.organizationId)
            )
          )
          .for('update')
          .limit(1);
        if (!parentProperty || !isActiveHostelProperty(parentProperty)) {
          return { kind: 'ARCHIVED_PROPERTY' as const };
        }

        await acquireAdvisoryLockIfSupported(tx, 'property-room', existing.propertyId);
        const siblingRooms = await tx
          .select({ id: schema.rooms.id, roomNumber: schema.rooms.roomNumber })
          .from(schema.rooms)
          .where(and(eq(schema.rooms.propertyId, existing.propertyId), eq(schema.rooms.organizationId, user.organizationId)));
        const dupRoom = siblingRooms.find(
          (r) =>
            r.id !== existing.id &&
            normalizeComparableText(r.roomNumber) === normalizeComparableText(parsed.data.roomNumber)
        );
        if (dupRoom) {
          return { kind: 'DUPLICATE_ROOM' as const, dupRoom };
        }

        let nextFloorId = existing.floorId;
        if (parsed.data.floorId !== undefined && parsed.data.floorId !== existing.floorId) {
          const [targetFloor] = await tx
            .select()
            .from(schema.floors)
            .where(
              and(
                eq(schema.floors.id, parsed.data.floorId),
                eq(schema.floors.propertyId, existing.propertyId),
                eq(schema.floors.organizationId, user.organizationId)
              )
            )
            .limit(1);
          if (!floorBelongsToProperty(targetFloor, user.organizationId, existing.propertyId)) {
            return { kind: 'FLOOR_NOT_FOUND' as const };
          }
          nextFloorId = targetFloor.id;
        }

        const isExistingManagement = existing.roomCategory === 'MANAGEMENT';
        const nextPurpose = isExistingManagement
          ? (parsed.data.managementPurpose ?? existing.managementPurpose ?? 'OWNER_STAY')
          : null;
        const nextNote = isExistingManagement
          ? parsed.data.managementNote !== undefined
            ? (parsed.data.managementNote?.trim() || null)
            : existing.managementNote
          : null;

        const [room] = await tx
          .update(schema.rooms)
          .set({
            floorId: nextFloorId,
            roomNumber: parsed.data.roomNumber,
            roomType: isExistingManagement ? existing.roomType : parsed.data.roomType,
            managementPurpose: nextPurpose,
            managementNote: nextNote,
            isAc: parsed.data.isAc,
            attachedBath: parsed.data.attachedBath,
            rentPerBed: isExistingManagement ? 0 : parsed.data.rentPerBed,
            updatedAt: new Date(),
          })
          .where(eq(schema.rooms.id, existing.id))
          .returning();

        if (nextFloorId !== existing.floorId) {
          await tx
            .update(schema.beds)
            .set({ floorId: nextFloorId })
            .where(
              and(
                eq(schema.beds.roomId, existing.id),
                eq(schema.beds.organizationId, user.organizationId)
              )
            );
        }

        await auditTxWriter(tx, {
          organizationId: user.organizationId,
          propertyId: room.propertyId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'ROOM_UPDATED',
          module: 'ROOM',
          eventCategory: 'UPDATE',
          entityType: 'ROOM',
          entityId: room.id,
          previousValue: {
            floorId: existing.floorId,
            roomNumber: existing.roomNumber,
            roomType: existing.roomType,
            isAc: existing.isAc,
            attachedBath: existing.attachedBath,
            rentPerBed: existing.rentPerBed,
          },
          newValue: {
            floorId: room.floorId,
            roomNumber: room.roomNumber,
            roomType: room.roomType,
            isAc: room.isAc,
            attachedBath: room.attachedBath,
            rentPerBed: room.rentPerBed,
          },
          metadata: {
            propertyId: room.propertyId,
            floorId: room.floorId,
            roomNumber: room.roomNumber,
            roomType: room.roomType,
            isAc: room.isAc,
            attachedBath: room.attachedBath,
            rentPerBed: room.rentPerBed,
          },
        });

        return { kind: 'OK' as const, room };
      });

      if (updated.kind === 'NOT_FOUND') return res.status(404).json({ error: 'Room not found' });
      if (updated.kind === 'FLOOR_NOT_FOUND') {
        return res.status(404).json({ error: 'Selected floor not found in this hostel' });
      }
      if (updated.kind === 'FORBIDDEN') return res.status(403).json({ error: 'Access denied' });
      if (updated.kind === 'ARCHIVED_PROPERTY') {
        return res.status(409).json({ error: 'Archived or deleted hostels cannot edit rooms or beds.' });
      }
      if (updated.kind === 'DUPLICATE_ROOM') {
        return res.status(409).json(
          buildConflictPayload({
            error: `Room ${updated.dupRoom.roomNumber} already exists in this hostel.`,
            code: 'DUPLICATE_ROOM',
            conflictRecord: {
              entityType: 'ROOM',
              id: updated.dupRoom.id,
              label: `Room ${updated.dupRoom.roomNumber}`,
            },
          })
        );
      }

      return res.json({ room: updated.room });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        return res.status(409).json(
          buildConflictPayload({
            error: 'Another room with this room number already exists in this hostel.',
            code: 'DUPLICATE_ROOM',
          })
        );
      }
      logServerError('properties.room_update_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to update room details' });
    }
  };

  const updateBedHandler = async (req: AuthRequest, res: import('express').Response) => {
    try {
      const user = req.user!;
      const bedId = Number(req.params.bedId);
      const parsed = updateBedStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bed update' });
      }

      const updated = await database.transaction(async (tx) => {
        const [lockedOrganization] = await tx
          .select()
          .from(schema.organizations)
          .where(eq(schema.organizations.id, user.organizationId))
          .for('update')
          .limit(1);
        if (!lockedOrganization) throw new BedUpdateError(404, 'Organization not found');

        const [existing] = await tx
          .select()
          .from(schema.beds)
          .where(and(eq(schema.beds.id, bedId), eq(schema.beds.organizationId, user.organizationId)))
          .for('update')
          .limit(1);

        if (!existing) throw new BedUpdateError(404, 'Bed not found');
        if (!canAccessProperty(user, existing.propertyId)) {
          throw new BedUpdateError(403, 'Access denied');
        }

        const [parentProperty] = await tx
          .select({
            id: schema.properties.id,
            recordStatus: schema.properties.recordStatus,
            deletedAt: schema.properties.deletedAt,
          })
          .from(schema.properties)
          .where(
            and(
              eq(schema.properties.id, existing.propertyId),
              eq(schema.properties.organizationId, user.organizationId)
            )
          )
          .for('update')
          .limit(1);
        if (!parentProperty || !isActiveHostelProperty(parentProperty)) {
          throw new BedUpdateError(409, 'Archived or deleted hostels cannot edit rooms or beds.');
        }

        if (parsed.data.status !== 'OCCUPIED') {
          const [activeResident] = await tx
            .select({ name: schema.tenants.name })
            .from(schema.tenants)
            .where(
              and(
                eq(schema.tenants.bedId, bedId),
                eq(schema.tenants.organizationId, user.organizationId),
                inArray(schema.tenants.status, ['ACTIVE', 'NOTICE']),
                isNull(schema.tenants.deletedAt)
              )
            )
            .limit(1);

          if (activeResident) {
            throw new BedUpdateError(
              409,
              `Bed is currently assigned to ${activeResident.name}. Complete move-out settlement from the student profile to release this bed.`
            );
          }
        }

        const [saved] = await tx
          .update(schema.beds)
          .set({
            status: parsed.data.status,
            notes: parsed.data.notes !== undefined ? parsed.data.notes : existing.notes,
            monthlyRentOverride:
              parsed.data.monthlyRentOverride !== undefined
                ? parsed.data.monthlyRentOverride
                : existing.monthlyRentOverride,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(schema.beds.id, bedId),
              eq(schema.beds.organizationId, user.organizationId),
              eq(schema.beds.propertyId, existing.propertyId)
            )
          )
          .returning();

        if (
          saved.status !== existing.status ||
          saved.monthlyRentOverride !== existing.monthlyRentOverride ||
          saved.notes !== existing.notes
        ) {
          await auditTxWriter(tx, {
            organizationId: user.organizationId,
            propertyId: existing.propertyId,
            actorUserId: user.id,
            actorName: user.name,
            actorRole: user.role,
            action: 'BED_STATUS_UPDATED',
            module: 'ROOM',
            eventCategory: saved.status !== existing.status ? 'STATUS_CHANGE' : 'UPDATE',
            entityType: 'BED',
            entityId: saved.id,
            previousValue: {
              status: existing.status,
              monthlyRentOverride: existing.monthlyRentOverride,
            },
            newValue: {
              status: saved.status,
              monthlyRentOverride: saved.monthlyRentOverride,
            },
            metadata: {
              propertyId: existing.propertyId,
              roomId: existing.roomId,
              bedLabel: saved.bedLabel,
              previousStatus: existing.status,
              newStatus: saved.status,
            },
          });
        }
        return saved;
      });

      return res.json({ bed: updated });
    } catch (err) {
      if (err instanceof BedUpdateError) {
        return res.status(err.status).json({ error: err.message });
      }
      logServerError('properties.bed_update_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
      return res.status(500).json({ error: 'Failed to update bed' });
    }
  };

  const convertRoomCategoryHandler = async (req: AuthRequest, res: import('express').Response) => {
    try {
      const user = req.user!;
      const roomId = Number(req.params.roomId);
      if (!Number.isSafeInteger(roomId) || roomId < 1) {
        return res.status(404).json({ error: 'Room not found' });
      }
      const parsed = convertRoomCategorySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room conversion payload' });
      }
      const targetCategory = (parsed.data.roomCategory ?? parsed.data.roomType)!;

      const converted = await database.transaction(async (tx) => {
        const [room] = await tx
          .select()
          .from(schema.rooms)
          .where(and(eq(schema.rooms.id, roomId), eq(schema.rooms.organizationId, user.organizationId)))
          .for('update')
          .limit(1);
        if (!room) throw new RoomCapacityError(404, 'Room not found.');
        if (!canAccessProperty(user, room.propertyId)) throw new RoomCapacityError(403, 'Access denied.');

        const [parentProperty] = await tx
          .select({
            id: schema.properties.id,
            recordStatus: schema.properties.recordStatus,
            deletedAt: schema.properties.deletedAt,
          })
          .from(schema.properties)
          .where(
            and(
              eq(schema.properties.id, room.propertyId),
              eq(schema.properties.organizationId, user.organizationId)
            )
          )
          .for('update')
          .limit(1);
        if (!parentProperty || !isActiveHostelProperty(parentProperty)) {
          throw new RoomCapacityError(409, 'Archived or closed hostels cannot change room categories.');
        }

        await acquireAdvisoryLockIfSupported(tx, 'org-room-bed-limit', user.organizationId);
        await acquireAdvisoryLockIfSupported(tx, 'property-room', room.propertyId);

        const roomBeds = await tx
          .select()
          .from(schema.beds)
          .where(and(eq(schema.beds.roomId, room.id), eq(schema.beds.organizationId, user.organizationId)))
          .orderBy(asc(schema.beds.id))
          .for('update');
        const bedIds = roomBeds.map((b) => b.id);

        if (targetCategory === 'MANAGEMENT') {
          const hasOccupiedBed = roomBeds.some((b) => b.status === 'OCCUPIED');
          const activeTenants =
            bedIds.length > 0
              ? await tx
                  .select({ id: schema.tenants.id })
                  .from(schema.tenants)
                  .where(
                    and(
                      inArray(schema.tenants.bedId, bedIds),
                      eq(schema.tenants.organizationId, user.organizationId),
                      isNull(schema.tenants.deletedAt),
                      inArray(schema.tenants.status, ['ACTIVE', 'NOTICE'])
                    )
                  )
              : [];
          if (hasOccupiedBed || activeTenants.length > 0) {
            throw new RoomCapacityError(
              400,
              'Cannot mark an occupied room as a Management room. Please vacate or shift active students first.'
            );
          }

          if (bedIds.length > 0) {
            // Detach historical LEFT/soft-deleted tenant references so bed deletion never violates FKs
            await tx
              .update(schema.tenants)
              .set({ bedId: null, updatedAt: new Date() })
              .where(
                and(
                  inArray(schema.tenants.bedId, bedIds),
                  eq(schema.tenants.organizationId, user.organizationId)
                )
              );
            await tx
              .delete(schema.beds)
              .where(
                and(
                  inArray(schema.beds.id, bedIds),
                  eq(schema.beds.organizationId, user.organizationId)
                )
              );
          }

          const [updatedRoom] = await tx
            .update(schema.rooms)
            .set({
              roomCategory: 'MANAGEMENT',
              managementPurpose: parsed.data.managementPurpose ?? room.managementPurpose ?? 'OWNER_STAY',
              managementNote:
                parsed.data.managementNote !== undefined
                  ? (parsed.data.managementNote?.trim() || null)
                  : room.managementNote,
              rentPerBed: 0,
              updatedAt: new Date(),
            })
            .where(eq(schema.rooms.id, room.id))
            .returning();

          await auditTxWriter(tx, {
            organizationId: user.organizationId,
            propertyId: room.propertyId,
            actorUserId: user.id,
            actorName: user.name,
            actorRole: user.role,
            action: 'ROOM_CATEGORY_CONVERTED',
            module: 'ROOM',
            eventCategory: 'UPDATE',
            entityType: 'ROOM',
            entityId: room.id,
            previousValue: { roomCategory: room.roomCategory, bedCount: roomBeds.length },
            newValue: {
              roomCategory: 'MANAGEMENT',
              managementPurpose: updatedRoom.managementPurpose,
              bedCount: 0,
            },
            metadata: {
              propertyId: room.propertyId,
              roomNumber: room.roomNumber,
              managementPurpose: updatedRoom.managementPurpose,
            },
          });

          return { room: updatedRoom, beds: [] as typeof roomBeds };
        }

        // Convert to RENTABLE
        if (room.roomCategory === 'RENTABLE' && roomBeds.length > 0) {
          return { room, beds: roomBeds };
        }

        const sharingCapacity = parsed.data.sharingCapacity ?? 1;
        const rentPerBed = parsed.data.defaultMonthlyRent ?? 6000;
        const [org] = await tx
          .select()
          .from(schema.organizations)
          .where(eq(schema.organizations.id, user.organizationId))
          .limit(1);
        const [bedCountRow] = await tx
          .select({ total: count() })
          .from(schema.beds)
          .innerJoin(schema.rooms, eq(schema.beds.roomId, schema.rooms.id))
          .innerJoin(schema.properties, eq(schema.beds.propertyId, schema.properties.id))
          .where(
            and(
              eq(schema.beds.organizationId, user.organizationId),
              eq(schema.rooms.roomCategory, 'RENTABLE'),
              isNull(schema.properties.deletedAt),
              eq(schema.properties.recordStatus, 'ACTIVE')
            )
          );
        const bedLimit = checkPlanBedLimit({
          planTier: org?.planTier,
          currentBeds: bedCountRow?.total ?? 0,
          bedsToAdd: sharingCapacity,
          subscription: org ?? null,
        });
        if (!bedLimit.allowed) {
          throw new RoomCapacityError(
            bedLimit.subscriptionBlocked ? 402 : 403,
            bedLimit.message || 'Bed limit reached.'
          );
        }

        const [updatedRoom] = await tx
          .update(schema.rooms)
          .set({
            roomCategory: 'RENTABLE',
            roomType: inferRoomTypeFromSharing(sharingCapacity),
            managementPurpose: null,
            managementNote: null,
            rentPerBed,
            isAc: parsed.data.isAc ?? room.isAc,
            attachedBath: parsed.data.attachedBath ?? room.attachedBath,
            updatedAt: new Date(),
          })
          .where(eq(schema.rooms.id, room.id))
          .returning();

        const createdBeds = await tx
          .insert(schema.beds)
          .values(
            Array.from({ length: sharingCapacity }, (_, idx) => ({
              organizationId: user.organizationId,
              propertyId: room.propertyId,
              floorId: room.floorId,
              roomId: room.id,
              bedLabel: bedLabelForNumber(idx + 1),
              status: 'VACANT' as const,
            }))
          )
          .returning();

        await auditTxWriter(tx, {
          organizationId: user.organizationId,
          propertyId: room.propertyId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'ROOM_CATEGORY_CONVERTED',
          module: 'ROOM',
          eventCategory: 'UPDATE',
          entityType: 'ROOM',
          entityId: room.id,
          previousValue: { roomCategory: room.roomCategory, bedCount: roomBeds.length },
          newValue: { roomCategory: 'RENTABLE', bedCount: createdBeds.length, rentPerBed },
          metadata: {
            propertyId: room.propertyId,
            roomNumber: room.roomNumber,
            sharingCapacity,
            rentPerBed,
          },
        });

        return { room: updatedRoom, beds: createdBeds };
      });

      return res.json(converted);
    } catch (err) {
      if (err instanceof RoomCapacityError) {
        return res.status(err.status).json({ error: err.message });
      }
      logServerError('properties.room_category_convert_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to update room type' });
    }
  };

  return { updateRoomHandler, updateBedHandler, convertRoomCategoryHandler };
}

export function createBulkRoomsHandler(deps: PropertyAttachmentDeps = {}) {
  const database = deps.database ?? db;
  const auditTxWriter = deps.auditTxWriter ?? recordAuditTx;

  return async (req: AuthRequest, res: import('express').Response) => {
    try {
      const user = req.user!;
      const propId = Number(req.params.id);
      if (!Number.isSafeInteger(propId) || propId < 1) {
        return res.status(404).json({ error: 'Property not found' });
      }
      if (!canAccessProperty(user, propId)) {
        return res.status(403).json({ error: 'Access denied' });
      }
      const parsed = bulkCreateRoomsSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bulk room payload' });
      }

      const result = await database.transaction(async (tx) => {
        await acquireAdvisoryLockIfSupported(tx, 'org-room-bed-limit', user.organizationId);
        await acquireAdvisoryLockIfSupported(tx, 'property-floor', propId);
        await acquireAdvisoryLockIfSupported(tx, 'property-room', propId);

        const [prop] = await tx
          .select({ id: schema.properties.id, recordStatus: schema.properties.recordStatus })
          .from(schema.properties)
          .where(
            and(
              eq(schema.properties.id, propId),
              eq(schema.properties.organizationId, user.organizationId),
              isNull(schema.properties.deletedAt)
            )
          )
          .for('update')
          .limit(1);
        if (!prop) {
          throw new RoomCapacityError(404, 'Property not found.');
        }
        if (!isActiveHostelProperty(prop)) {
          throw new RoomCapacityError(409, 'Archived or closed hostels cannot add active rooms or beds.');
        }

        const existingFloors = await tx
          .select()
          .from(schema.floors)
          .where(and(eq(schema.floors.propertyId, propId), eq(schema.floors.organizationId, user.organizationId)))
          .for('update');
        const floorByNumber = new Map(existingFloors.map((f) => [f.floorNumber, f]));

        const existingRooms = await tx
          .select({ id: schema.rooms.id, roomNumber: schema.rooms.roomNumber })
          .from(schema.rooms)
          .where(and(eq(schema.rooms.propertyId, propId), eq(schema.rooms.organizationId, user.organizationId)))
          .for('update');
        const existingRoomByKey = new Map(
          existingRooms.map((r) => [normalizeComparableText(r.roomNumber), r])
        );

        const skippedRoomNumbers: string[] = [];
        const itemsToCreate: typeof parsed.data.rooms = [];
        const seenPayloadKeys = new Set<string>();

        for (const item of parsed.data.rooms) {
          const key = normalizeComparableText(item.roomNumber);
          if (seenPayloadKeys.has(key)) continue;
          seenPayloadKeys.add(key);

          const existingDup = existingRoomByKey.get(key);
          if (existingDup) {
            if (parsed.data.skipExisting) {
              skippedRoomNumbers.push(item.roomNumber);
              continue;
            }
            return { kind: 'DUPLICATE_ROOM' as const, dupRoom: existingDup };
          }
          itemsToCreate.push(item);
        }

        if (itemsToCreate.length === 0) {
          return {
            kind: 'OK' as const,
            createdFloorsCount: 0,
            createdRoomsCount: 0,
            createdBedsCount: 0,
            managementRoomsCount: 0,
            skippedRoomNumbers,
            createdRoomIds: [] as number[],
          };
        }

        const neededFloors = new Map<number, string>();
        for (const item of itemsToCreate) {
          if (!floorByNumber.has(item.floorNumber) && !neededFloors.has(item.floorNumber)) {
            neededFloors.set(
              item.floorNumber,
              item.floorLabel?.trim() || formatFloorDisplayName(item.floorNumber)
            );
          }
        }

        let createdFloorsCount = 0;
        if (neededFloors.size > 0) {
          const floorValues = [...neededFloors.entries()]
            .sort(([a], [b]) => a - b)
            .map(([floorNumber, name]) => ({
              organizationId: user.organizationId,
              propertyId: propId,
              floorNumber,
              name,
            }));
          const insertedFloors = await tx.insert(schema.floors).values(floorValues).returning();
          createdFloorsCount = insertedFloors.length;
          for (const f of insertedFloors) {
            floorByNumber.set(f.floorNumber, f);
          }
        }

        const [org] = await tx
          .select()
          .from(schema.organizations)
          .where(eq(schema.organizations.id, user.organizationId))
          .limit(1);
        const [roomCountRow] = await tx
          .select({ total: count() })
          .from(schema.rooms)
          .innerJoin(schema.properties, eq(schema.rooms.propertyId, schema.properties.id))
          .where(
            and(
              eq(schema.rooms.organizationId, user.organizationId),
              isNull(schema.properties.deletedAt),
              eq(schema.properties.recordStatus, 'ACTIVE')
            )
          );
        const roomLimit = checkPlanRoomLimit({
          planTier: org?.planTier,
          currentRooms: roomCountRow?.total ?? 0,
          roomsToAdd: itemsToCreate.length,
          subscription: org ?? null,
        });
        if (!roomLimit.allowed) {
          throw new RoomCapacityError(
            roomLimit.subscriptionBlocked ? 402 : 403,
            roomLimit.message || 'Room limit reached.'
          );
        }

        const totalBedsToAdd = itemsToCreate.reduce((sum, item) => {
          const cat =
            item.roomCategory ??
            (item.roomType === 'MANAGEMENT' ? 'MANAGEMENT' : 'RENTABLE');
          return sum + (cat === 'MANAGEMENT' ? 0 : item.sharingCapacity);
        }, 0);

        if (totalBedsToAdd > 0) {
          const [bedCountRow] = await tx
            .select({ total: count() })
            .from(schema.beds)
            .innerJoin(schema.rooms, eq(schema.beds.roomId, schema.rooms.id))
            .innerJoin(schema.properties, eq(schema.beds.propertyId, schema.properties.id))
            .where(
              and(
                eq(schema.beds.organizationId, user.organizationId),
                eq(schema.rooms.roomCategory, 'RENTABLE'),
                isNull(schema.properties.deletedAt),
                eq(schema.properties.recordStatus, 'ACTIVE')
              )
            );
          const bedLimit = checkPlanBedLimit({
            planTier: org?.planTier,
            currentBeds: bedCountRow?.total ?? 0,
            bedsToAdd: totalBedsToAdd,
            subscription: org ?? null,
          });
          if (!bedLimit.allowed) {
            throw new RoomCapacityError(
              bedLimit.subscriptionBlocked ? 402 : 403,
              bedLimit.message || 'Bed limit reached.'
            );
          }
        }

        const roomValues = itemsToCreate.map((item) => {
          const floor = floorByNumber.get(item.floorNumber)!;
          const cat =
            item.roomCategory ??
            (item.roomType === 'MANAGEMENT' ? 'MANAGEMENT' : 'RENTABLE');
          const isMgmt = cat === 'MANAGEMENT';
          return {
            organizationId: user.organizationId,
            propertyId: propId,
            floorId: floor.id,
            roomNumber: item.roomNumber.trim(),
            roomType: isMgmt ? ('SINGLE' as const) : inferRoomTypeFromSharing(item.sharingCapacity),
            roomCategory: isMgmt ? ('MANAGEMENT' as const) : ('RENTABLE' as const),
            managementPurpose: isMgmt ? (item.managementPurpose ?? 'OWNER_STAY') : null,
            managementNote: isMgmt ? (item.managementNote?.trim() || null) : null,
            isAc: item.isAc ?? false,
            attachedBath: item.attachedBath ?? true,
            rentPerBed: isMgmt ? 0 : item.defaultMonthlyRent,
          };
        });

        const insertedRooms = await tx.insert(schema.rooms).values(roomValues).returning();
        const itemByRoomNumber = new Map(
          itemsToCreate.map((item) => [normalizeComparableText(item.roomNumber), item])
        );

        const bedsToInsert: Array<{
          organizationId: number;
          propertyId: number;
          floorId: number;
          roomId: number;
          bedLabel: string;
          status: 'VACANT';
        }> = [];
        let managementRoomsCount = 0;

        for (const room of insertedRooms) {
          if (room.roomCategory === 'MANAGEMENT') {
            managementRoomsCount += 1;
            continue;
          }
          const src = itemByRoomNumber.get(normalizeComparableText(room.roomNumber));
          const cap = src?.sharingCapacity ?? 0;
          for (let i = 1; i <= cap; i++) {
            bedsToInsert.push({
              organizationId: user.organizationId,
              propertyId: propId,
              floorId: room.floorId,
              roomId: room.id,
              bedLabel: bedLabelForNumber(i),
              status: 'VACANT',
            });
          }
        }

        let createdBedsCount = 0;
        const CHUNK_SIZE = 250;
        for (let offset = 0; offset < bedsToInsert.length; offset += CHUNK_SIZE) {
          const chunk = bedsToInsert.slice(offset, offset + CHUNK_SIZE);
          const insertedBeds = await tx.insert(schema.beds).values(chunk).returning({ id: schema.beds.id });
          createdBedsCount += insertedBeds.length;
        }

        await auditTxWriter(tx, {
          organizationId: user.organizationId,
          propertyId: propId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'BULK_ROOMS_CREATED',
          module: 'ROOM',
          eventCategory: 'CREATE',
          entityType: 'PROPERTY',
          entityId: propId,
          idempotencyKey: parsed.data.idempotencyKey
            ? `bulk-rooms:${propId}:${parsed.data.idempotencyKey}`
            : undefined,
          metadata: {
            propertyId: propId,
            createdFloorsCount,
            createdRoomsCount: insertedRooms.length,
            createdBedsCount,
            managementRoomsCount,
            skippedCount: skippedRoomNumbers.length,
          },
        });

        return {
          kind: 'OK' as const,
          createdFloorsCount,
          createdRoomsCount: insertedRooms.length,
          createdBedsCount,
          managementRoomsCount,
          skippedRoomNumbers,
          createdRoomIds: insertedRooms.map((r) => r.id),
        };
      });

      if (result.kind === 'DUPLICATE_ROOM') {
        return res.status(409).json(
          buildConflictPayload({
            error: `Room ${result.dupRoom.roomNumber} already exists in this hostel.`,
            code: 'DUPLICATE_ROOM',
            conflictRecord: {
              entityType: 'ROOM',
              id: result.dupRoom.id,
              label: `Room ${result.dupRoom.roomNumber}`,
              viewUrl: `/dashboard/properties?propertyId=${propId}`,
            },
          })
        );
      }

      const { kind: _kind, ...payload } = result;
      return res.status(201).json(payload);
    } catch (err) {
      if (err instanceof RoomCapacityError) {
        return res.status(err.status).json({ error: err.message });
      }
      if (isPgUniqueViolation(err)) {
        return res.status(409).json(
          buildConflictPayload({
            error: 'One or more room numbers already exist in this hostel.',
            code: 'DUPLICATE_ROOM',
          })
        );
      }
      logServerError('properties.bulk_rooms_create_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to bulk-create rooms' });
    }
  };
}

export function createRearrangeRoomBedsHandler(deps: PropertyAttachmentDeps = {}) {
  const database = deps.database ?? db;
  const auditTxWriter = deps.auditTxWriter ?? recordAuditTx;

  return async (req: AuthRequest, res: import('express').Response) => {
    try {
      const user = req.user!;
      const propId = Number(req.params.id);
      const roomId = Number(req.params.roomId);
      if (!Number.isSafeInteger(propId) || propId < 1 || !Number.isSafeInteger(roomId) || roomId < 1) {
        return res.status(404).json({ error: 'Room not found' });
      }
      if (!canAccessProperty(user, propId)) {
        return res.status(403).json({ error: 'Access denied' });
      }

      const parsed = rearrangeRoomBedsSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bed arrangement payload' });
      }

      const { assignments } = parsed.data;
      const seenBedIds = new Set<number>();
      const seenTenantIds = new Set<number>();
      for (const item of assignments) {
        if (seenBedIds.has(item.bedId)) {
          return res.status(400).json({ error: 'Duplicate bed in arrangement list.' });
        }
        seenBedIds.add(item.bedId);
        if (item.tenantId !== null) {
          if (seenTenantIds.has(item.tenantId)) {
            return res.status(400).json({ error: 'Same resident cannot be assigned to multiple beds.' });
          }
          seenTenantIds.add(item.tenantId);
        }
      }

      const outcome = await database.transaction(async (tx) => {
        const [prop] = await tx
          .select({
            id: schema.properties.id,
            recordStatus: schema.properties.recordStatus,
            deletedAt: schema.properties.deletedAt,
          })
          .from(schema.properties)
          .where(and(eq(schema.properties.id, propId), eq(schema.properties.organizationId, user.organizationId)))
          .for('update')
          .limit(1);
        if (!prop || !isActiveHostelProperty(prop)) {
          throw new RoomCapacityError(409, 'Archived or closed hostels cannot rearrange room beds.');
        }

        const [room] = await tx
          .select()
          .from(schema.rooms)
          .where(
            and(
              eq(schema.rooms.id, roomId),
              eq(schema.rooms.propertyId, propId),
              eq(schema.rooms.organizationId, user.organizationId)
            )
          )
          .for('update')
          .limit(1);
        if (!room) {
          throw new RoomCapacityError(404, 'Room not found.');
        }
        if (room.roomCategory === 'MANAGEMENT') {
          throw new RoomCapacityError(400, 'Management rooms do not have billable beds to rearrange.');
        }

        const roomBeds = await tx
          .select()
          .from(schema.beds)
          .where(and(eq(schema.beds.roomId, room.id), eq(schema.beds.organizationId, user.organizationId)))
          .orderBy(asc(schema.beds.id))
          .for('update');
        const roomBedMap = new Map(roomBeds.map((b) => [b.id, b]));
        const roomBedIds = roomBeds.map((b) => b.id);

        for (const item of assignments) {
          const targetBed = roomBedMap.get(item.bedId);
          if (!targetBed) {
            throw new RoomCapacityError(400, 'All beds in the arrangement must belong to this room.');
          }
          if (item.tenantId !== null && targetBed.status === 'MAINTENANCE') {
            throw new RoomCapacityError(
              400,
              `${targetBed.bedLabel} is under Maintenance. Mark it vacant before assigning a resident.`
            );
          }
        }

        const roomTenants =
          roomBedIds.length > 0
            ? await tx
                .select()
                .from(schema.tenants)
                .where(
                  and(
                    inArray(schema.tenants.bedId, roomBedIds),
                    eq(schema.tenants.organizationId, user.organizationId),
                    isNull(schema.tenants.deletedAt),
                    inArray(schema.tenants.status, ['ACTIVE', 'NOTICE'])
                  )
                )
                .orderBy(asc(schema.tenants.id))
                .for('update')
            : [];
        const roomTenantMap = new Map(roomTenants.map((t) => [t.id, t]));

        for (const tenantId of seenTenantIds) {
          if (!roomTenantMap.has(tenantId)) {
            throw new RoomCapacityError(
              409,
              'Only residents currently staying in this room can be rearranged here. Use Shift / Swap to move across rooms.'
            );
          }
        }
        for (const tenant of roomTenants) {
          if (!seenTenantIds.has(tenant.id)) {
            throw new RoomCapacityError(
              400,
              'Every active resident in this room must keep a bed assignment.'
            );
          }
        }

        const movedTenants: Array<{ tenant: typeof roomTenants[number]; newBedId: number }> = [];
        for (const item of assignments) {
          if (item.tenantId === null) continue;
          const existingTenant = roomTenantMap.get(item.tenantId)!;
          if (existingTenant.bedId !== item.bedId) {
            movedTenants.push({ tenant: existingTenant, newBedId: item.bedId });
          }
        }

        if (movedTenants.length === 0) {
          return { movedCount: 0, beds: roomBeds };
        }

        const now = new Date();
        // Clear moving tenants' bedId first so tenants_active_bed_idx never collides during swaps
        await tx
          .update(schema.tenants)
          .set({ bedId: null, updatedAt: now })
          .where(
            and(
              inArray(
                schema.tenants.id,
                movedTenants.map((m) => m.tenant.id)
              ),
              eq(schema.tenants.organizationId, user.organizationId)
            )
          );

        for (const { tenant, newBedId } of movedTenants) {
          await tx
            .update(schema.tenants)
            .set({ bedId: newBedId, updatedAt: now })
            .where(and(eq(schema.tenants.id, tenant.id), eq(schema.tenants.organizationId, user.organizationId)));
        }

        const assignedByBedId = new Map(assignments.map((a) => [a.bedId, a.tenantId]));
        for (const bed of roomBeds) {
          const finalTenantId = assignedByBedId.has(bed.id)
            ? assignedByBedId.get(bed.id)!
            : (roomTenants.find((t) => t.bedId === bed.id)?.id ?? null);
          const nextStatus =
            finalTenantId !== null
              ? 'OCCUPIED'
              : bed.status === 'OCCUPIED'
                ? 'VACANT'
                : bed.status;
          if (nextStatus !== bed.status) {
            await tx
              .update(schema.beds)
              .set({ status: nextStatus, updatedAt: now })
              .where(and(eq(schema.beds.id, bed.id), eq(schema.beds.organizationId, user.organizationId)));
          }
        }

        await auditTxWriter(tx, {
          organizationId: user.organizationId,
          propertyId: propId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'ROOM_BEDS_REARRANGED',
          module: 'ROOM',
          eventCategory: 'UPDATE',
          entityType: 'ROOM',
          entityId: room.id,
          previousValue: {
            assignments: roomTenants.map((t) => ({ tenantId: t.id, bedId: t.bedId })),
          },
          newValue: {
            moved: movedTenants.map((m) => ({ tenantId: m.tenant.id, bedId: m.newBedId })),
          },
          metadata: {
            propertyId: propId,
            roomId: room.id,
            roomNumber: room.roomNumber,
            movedCount: movedTenants.length,
          },
        });

        const updatedBeds = await tx
          .select()
          .from(schema.beds)
          .where(and(eq(schema.beds.roomId, room.id), eq(schema.beds.organizationId, user.organizationId)))
          .orderBy(asc(schema.beds.id));
        return { movedCount: movedTenants.length, beds: updatedBeds };
      });

      return res.json(outcome);
    } catch (err) {
      if (err instanceof RoomCapacityError) {
        return res.status(err.status).json({ error: err.message });
      }
      if (isPgUniqueViolation(err)) {
        return res.status(409).json({ error: 'Bed assignment changed while rearranging. Please try again.' });
      }
      logServerError('properties.rearrange_beds_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to rearrange room beds' });
    }
  };
}

const roomAndBedHandlers = createRoomAndBedMutationHandlers();
const bulkRoomsHandler = createBulkRoomsHandler();
const rearrangeRoomBedsHandler = createRearrangeRoomBedsHandler();

propertiesRouter.post('/:id/rooms/bulk', requireAuth, requireRole('OWNER', 'MANAGER'), bulkRoomsHandler);
propertiesRouter.post('/:id/rooms/:roomId/rearrange-beds', requireAuth, requireRole('OWNER', 'MANAGER'), rearrangeRoomBedsHandler);
propertiesRouter.patch('/rooms/:roomId', requireAuth, requireRole('OWNER', 'MANAGER'), roomAndBedHandlers.updateRoomHandler);
propertiesRouter.patch('/rooms/:roomId/type', requireAuth, requireRole('OWNER', 'MANAGER'), roomAndBedHandlers.convertRoomCategoryHandler);
propertiesRouter.patch('/rooms/:roomId/category', requireAuth, requireRole('OWNER', 'MANAGER'), roomAndBedHandlers.convertRoomCategoryHandler);

propertiesRouter.patch('/rooms/:roomId/capacity', requireAuth, requireRole('OWNER', 'MANAGER'),  async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const roomId = Number(req.params.roomId);
    const parsed = updateRoomCapacitySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room capacity' });
    }

    const result = await setRoomCapacity({
      roomId,
      organizationId: user.organizationId,
      canAccessProperty: (propertyId) => canAccessProperty(user, propertyId),
      capacity: parsed.data.capacity,
      actor: { id: user.id, name: user.name, role: user.role },
    });

    return res.json(result);
  } catch (err) {
    if (err instanceof RoomCapacityError) {
      return res.status(err.status).json({ error: err.message });
    }
    logServerError('properties.room_capacity_update_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to update room capacity' });
  }
});

propertiesRouter.post('/rooms/:roomId/beds', requireAuth, requireRole('OWNER', 'MANAGER'),  async (req: AuthRequest, res) => {
  try {
    const user = req.user!;
    const roomId = Number(req.params.roomId);
    const parsed = addRoomBedsSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bed count' });
    }

    const result = await addRoomBeds({
      roomId,
      organizationId: user.organizationId,
      canAccessProperty: (propertyId) => canAccessProperty(user, propertyId),
      count: parsed.data.count,
      monthlyRentOverride: parsed.data.monthlyRentOverride,
      actor: { id: user.id, name: user.name, role: user.role },
    });

    return res.status(201).json({ beds: result.addedBeds, capacity: result.capacity });
  } catch (err) {
    if (err instanceof RoomCapacityError) {
      return res.status(err.status).json({ error: err.message });
    }
    logServerError('properties.room_beds_create_failed', err, { req, res, actorId: req.user?.id, organizationId: req.user?.organizationId });
    return res.status(500).json({ error: 'Failed to add beds to room' });
  }
});

propertiesRouter.patch('/beds/:bedId', requireAuth, requireRole('OWNER', 'MANAGER'), roomAndBedHandlers.updateBedHandler);

export function createHistoricalPropertyHandlers(deps: PropertyAttachmentDeps = {}) {
  const database = deps.database ?? db;
  const auditTxWriter = deps.auditTxWriter ?? recordAuditTx;

  const createArchivedPropertyHandler = async (req: AuthRequest, res: import('express').Response) => {
    try {
      const user = req.user!;
      const parsed = createArchivedPropertySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid archived hostel details' });
      }
      const d = parsed.data;
      const { key: idempotencyKey, invalid: invalidIdempotencyKey } = extractRequestIdempotencyKey(
        req,
        req.body?.idempotencyKey
      );
      if (invalidIdempotencyKey) {
        return res.status(400).json({ error: 'Idempotency-Key must be between 8 and 128 characters.' });
      }
      const baseSlug = slugify(d.name) || 'archived-pg';
      const slug = `${baseSlug}-arch-${Date.now().toString().slice(-5)}`;
      const cleanPhone = d.contactPhone ? d.contactPhone.replace(/\D/g, '').slice(-10) : '';

      const created = await database.transaction(async (tx) => {
        await acquireAdvisoryLockIfSupported(tx, 'org-archived-prop', user.organizationId);
        if (idempotencyKey) {
          const [replay] = await tx
            .select()
            .from(schema.properties)
            .where(
              and(
                eq(schema.properties.organizationId, user.organizationId),
                eq(schema.properties.idempotencyKey, idempotencyKey)
              )
            )
            .limit(1);
          if (replay) return { prop: replay, idempotentReplay: true };
        }
        const [prop] = await tx
          .insert(schema.properties)
          .values({
            organizationId: user.organizationId,
            name: d.name,
            slug,
            address: d.address,
            locality: d.locality,
            city: d.city,
            genderType: d.genderType,
            amenities: [],
            rules: [],
            photos: [],
            contactName: d.contactName,
            contactPhone: cleanPhone,
            description: d.description,
            isPublic: false,
            automationEnabled: false,
            recordStatus: 'ARCHIVED',
            idempotencyKey,
          })
          .returning();

        await auditTxWriter(tx, {
          organizationId: user.organizationId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'ARCHIVED_PROPERTY_CREATED',
          entityType: 'PROPERTY',
          entityId: prop.id,
          metadata: { recordStatus: 'ARCHIVED' },
        });

        return { prop, idempotentReplay: false };
      });

      return res.status(created.idempotentReplay ? 200 : 201).json({
        property: created.prop,
        idempotentReplay: created.idempotentReplay,
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        return res.status(409).json(
          buildConflictPayload({
            error: 'Duplicate archived hostel submission prevented.',
            code: 'DUPLICATE_PROPERTY',
          })
        );
      }
      logServerError('properties.create_archived_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to create archived hostel' });
    }
  };

  const archivePropertyHandler = async (req: AuthRequest, res: import('express').Response) => {
    try {
      const user = req.user!;
      const propId = Number(req.params.id);
      if (!Number.isSafeInteger(propId) || propId < 1) {
        return res.status(404).json({ error: 'Property not found' });
      }
      if (!canAccessProperty(user, propId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }

      const result = await database.transaction(async (tx) => {
        const [property] = await tx
          .select()
          .from(schema.properties)
          .where(
            and(
              eq(schema.properties.id, propId),
              eq(schema.properties.organizationId, user.organizationId),
              isNull(schema.properties.deletedAt)
            )
          )
          .for('update')
          .limit(1);
        if (!property) return { kind: 'NOT_FOUND' as const };
        if (!isActiveHostelProperty(property)) {
          return { kind: 'ALREADY_ARCHIVED' as const, property };
        }

        const [liveTenantRows, occupiedBedRows] = await Promise.all([
          tx
            .select({ total: count() })
            .from(schema.tenants)
            .where(
              and(
                eq(schema.tenants.organizationId, user.organizationId),
                eq(schema.tenants.propertyId, propId),
                eq(schema.tenants.recordSource, 'LIVE'),
                inArray(schema.tenants.status, ['ACTIVE', 'NOTICE']),
                isNull(schema.tenants.deletedAt)
              )
            ),
          tx
            .select({ total: count() })
            .from(schema.beds)
            .where(
              and(
                eq(schema.beds.organizationId, user.organizationId),
                eq(schema.beds.propertyId, propId),
                eq(schema.beds.status, 'OCCUPIED')
              )
            ),
        ]);

        const archiveCheck = canPropertyBeArchived({
          activeLiveTenants: Number(liveTenantRows[0]?.total ?? 0),
          occupiedBeds: Number(occupiedBedRows[0]?.total ?? 0),
        });
        if (!archiveCheck.allowed) {
          return { kind: 'CONFLICT' as const, message: archiveCheck.reason || 'Hostel cannot be archived yet.' };
        }

        const [updated] = await tx
          .update(schema.properties)
          .set({
            recordStatus: 'ARCHIVED',
            isPublic: false,
            automationEnabled: false,
            updatedAt: new Date(),
          })
          .where(and(eq(schema.properties.id, propId), eq(schema.properties.organizationId, user.organizationId)))
          .returning();

        await auditTxWriter(tx, {
          organizationId: user.organizationId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'PROPERTY_ARCHIVED',
          entityType: 'PROPERTY',
          entityId: propId,
        });

        return { kind: 'ARCHIVED' as const, property: updated };
      });

      if (result.kind === 'NOT_FOUND') return res.status(404).json({ error: 'Property not found' });
      if (result.kind === 'CONFLICT') return res.status(409).json({ error: result.message });
      return res.json({ property: result.property });
    } catch (err) {
      logServerError('properties.archive_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to archive hostel' });
    }
  };

  const restorePropertyHandler = async (req: AuthRequest, res: import('express').Response) => {
    try {
      const user = req.user!;
      const propId = Number(req.params.id);
      if (!Number.isSafeInteger(propId) || propId < 1) {
        return res.status(404).json({ error: 'Property not found' });
      }
      if (!canAccessProperty(user, propId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }

      const result = await database.transaction(async (tx) => {
        const [org] = await tx
          .select()
          .from(schema.organizations)
          .where(eq(schema.organizations.id, user.organizationId))
          .for('update')
          .limit(1);
        const [property] = await tx
          .select()
          .from(schema.properties)
          .where(
            and(
              eq(schema.properties.id, propId),
              eq(schema.properties.organizationId, user.organizationId),
              isNull(schema.properties.deletedAt)
            )
          )
          .for('update')
          .limit(1);
        if (!property) return { kind: 'NOT_FOUND' as const };
        if (isActiveHostelProperty(property)) {
          return { kind: 'RESTORED' as const, property };
        }

        const [activeCountRow] = await tx
          .select({ total: count() })
          .from(schema.properties)
          .where(
            and(
              eq(schema.properties.organizationId, user.organizationId),
              eq(schema.properties.recordStatus, 'ACTIVE'),
              isNull(schema.properties.deletedAt)
            )
          );
        const propLimit = checkPlanPropertyLimit({
          planTier: org?.planTier,
          currentProperties: activeCountRow?.total ?? 0,
          subscription: org ?? null,
        });
        if (!propLimit.allowed) {
          return {
            kind: 'LIMIT_BLOCKED' as const,
            status: propLimit.subscriptionBlocked ? 402 : 403,
            error: propLimit.message,
          };
        }

        const [updated] = await tx
          .update(schema.properties)
          .set({
            recordStatus: 'ACTIVE',
            updatedAt: new Date(),
          })
          .where(and(eq(schema.properties.id, propId), eq(schema.properties.organizationId, user.organizationId)))
          .returning();

        await auditTxWriter(tx, {
          organizationId: user.organizationId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'PROPERTY_RESTORED',
          entityType: 'PROPERTY',
          entityId: propId,
        });

        return { kind: 'RESTORED' as const, property: updated };
      });

      if (result.kind === 'NOT_FOUND') return res.status(404).json({ error: 'Property not found' });
      if (result.kind === 'LIMIT_BLOCKED') return res.status(result.status).json({ error: result.error });
      return res.json({ property: result.property });
    } catch (err) {
      logServerError('properties.restore_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to restore hostel' });
    }
  };

  return {
    createArchivedPropertyHandler,
    archivePropertyHandler,
    restorePropertyHandler,
  };
}

const historicalPropertyHandlers = createHistoricalPropertyHandlers();
const selfRegHandlers = createSelfRegistrationSettingsHandlers();
propertiesRouter.get('/:id/self-registration', requireAuth, requireRole('OWNER', 'MANAGER'), selfRegHandlers.getSettingsHandler);
propertiesRouter.patch('/:id/self-registration', requireAuth, requireRole('OWNER', 'MANAGER'), selfRegHandlers.updateSettingsHandler);
propertiesRouter.post('/historical', requireAuth, requireRole('OWNER'), historicalPropertyHandlers.createArchivedPropertyHandler);
propertiesRouter.post('/:id/archive', requireAuth, requireRole('OWNER'), historicalPropertyHandlers.archivePropertyHandler);
propertiesRouter.post('/:id/restore', requireAuth, requireRole('OWNER'), historicalPropertyHandlers.restorePropertyHandler);
