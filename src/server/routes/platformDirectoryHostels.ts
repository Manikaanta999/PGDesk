import crypto from 'node:crypto';
import { and, asc, count, desc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { Response, Router } from 'express';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import {
  FILE_CATEGORY_POLICIES,
  MAX_FILE_BYTES,
  validateFileMetadata,
} from '../../lib/fileValidation.ts';
import {
  extractCoordinatesFromMapUrl,
  extractPlusCode,
} from '../../lib/geoRanking.ts';
import { buildCleanedDirectoryImportPreview } from '../../lib/directoryBulkImport.ts';
import { mergePhotosAndVideos, resolveExternalVideoEmbed } from '../../lib/propertyMedia.ts';
import {
  buildStorageKey,
  getProviderStorageLocation,
  resolveStorageProvider,
  storageService,
  validateBufferMagicBytes,
  type StorageProvider,
  type StorageProviderKind,
} from '../../lib/storage.ts';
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
import { EmailDailyQuotaExceededError } from '../emailQuota.ts';
import { emailTemplates } from '../emailTemplates.ts';
import { validateEmailForAccountFlow } from '../emailValidation.ts';
import {
  createInvitation,
  deliverInvitation,
  getInvitationUrl,
  InvitationConflictError,
  revokeInvitation,
} from '../invitations.ts';
import {
  extractEmailDomain,
  isEmailDeliveryConfigured,
  resolveEmailFromAddress,
} from '../mailer.ts';
import { loadUploadedMediaMetaMap, splitPropertyMedia } from '../propertyMediaDb.ts';
import { loadPropertyReviewMetaMap } from '../propertyReviewMeta.ts';
import { logServerError } from '../safeLogger.ts';
import {
  acquireAdvisoryLockIfSupported,
  buildConflictPayload,
  extractRequestIdempotencyKey,
  isPgUniqueViolation,
  normalizeComparableText,
} from '../utils/duplicatePrevention.ts';
import { isUploadedFileReference, parseUploadedFileId } from './authorization.ts';
import {
  deleteStorageObjectForFile,
  FILE_DELETE_LEASE_MS,
  findReferencedFileIds,
} from './files.ts';

const DEFAULT_DIRECTORY_FALLBACK_PHOTO = '/src/assets/images/hero_pg_coliving_1794584162558.jpg';
const ALLOWED_DIRECTORY_MEDIA_CATEGORIES = ['PROPERTY_IMAGE', 'PROPERTY_VIDEO'] as const;
type DirectoryMediaCategory = (typeof ALLOWED_DIRECTORY_MEDIA_CATEGORIES)[number];

const directoryMediaPresignSchema = z.object({
  fileName: z.string().trim().min(1, 'File name is required').max(200),
  mimeType: z.string().trim().min(1, 'MIME type is required'),
  sizeBytes: z.coerce.number().int(),
  category: z.enum(ALLOWED_DIRECTORY_MEDIA_CATEGORIES).optional(),
  folder: z.string().trim().optional(),
});

const directoryMediaConfirmSchema = z.object({
  fileId: z.coerce.number().int().positive(),
});

const directoryBulkImportSchema = z.object({
  csvText: z.string().max(1_500_000).optional(),
  rows: z.array(z.record(z.string(), z.unknown())).max(1000).optional(),
  defaultCity: z.string().trim().max(80).optional(),
  defaultLocality: z.string().trim().max(80).optional(),
  defaultLandmark: z.string().trim().max(120).optional(),
  dryRun: z.boolean().optional(),
  skipJunkFilter: z.boolean().optional(),
});

function resolveDirectoryMediaCategory(
  rawCategory?: string,
  rawFolder?: string
): DirectoryMediaCategory | null {
  const cat = (rawCategory || '').trim().toUpperCase();
  if (cat === 'PROPERTY_IMAGE' || cat === 'PROPERTY_VIDEO') {
    return cat;
  }
  if (cat) return null;
  const folder = (rawFolder || '').trim().toLowerCase();
  if (!folder || folder === 'properties') return 'PROPERTY_IMAGE';
  return null;
}

function isSafeExternalPhotoUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('/src/assets/')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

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
  resolveStorage?: () => StorageProvider;
  resolveStorageByProvider?: (provider: StorageProviderKind) => StorageProvider;
  checkUploadRateLimit?: (actorId: number) => Promise<boolean>;
  now?: () => Date;
}

export function createPlatformDirectoryHostelsRouter(deps: PlatformDirectoryHostelsDeps = {}) {
  const router = Router();
  const database = deps.database ?? db;
  const geocode = deps.geocode ?? geocodeIndianPlace;
  const validateEmail = deps.validateEmail ?? validateEmailForAccountFlow;
  const deliverEmailInvitation = deps.deliverEmailInvitation ?? deliverInvitation;
  const resolveStorage = deps.resolveStorage ?? (() => storageService);
  const resolveStorageByProvider =
    deps.resolveStorageByProvider ?? ((provider: StorageProviderKind) => resolveStorageProvider(provider));
  const checkUploadRateLimit =
    deps.checkUploadRateLimit ?? ((actorId: number) => checkRateLimit(`upload:${actorId}`, 30, 60 * 60 * 1000));
  const now = deps.now ?? (() => new Date());

  async function loadUnclaimedCuratedProperty(propertyId: number) {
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
      return { ok: false as const, status: 404 as const, error: 'Directory hostel not found.' };
    }
    if (prop.ownerClaimStatus !== 'UNCLAIMED') {
      return {
        ok: false as const,
        status: 409 as const,
        error: 'This hostel has already been claimed by its owner. Media can only be updated from the owner account.',
      };
    }
    return { ok: true as const, property: prop };
  }

  router.get('/geocode', async (req: AuthRequest, res: Response) => {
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
        return res
          .status(400)
          .json({ error: 'Enter a Google Maps link, Plus Code, address, or city to resolve pin.' });
      }

      const result = await geocode({
        query: q || undefined,
        address: address || undefined,
        locality: locality || undefined,
        landmarks: landmarks.length > 0 ? landmarks : undefined,
        city: city || undefined,
      });
      if (!result) {
        return res.status(404).json({
          error: 'Could not auto-detect exact coordinates. Paste a Google Maps link or Plus Code.',
        });
      }
      return res.json(result);
    } catch (err) {
      logServerError('platform.directory_geocode_failed', err, {
        req,
        res,
        actorId: req.user?.id,
      });
      return res.status(500).json({ error: 'Failed to resolve location coordinates.' });
    }
  });

  router.get('/reviews/pending', async (req: AuthRequest, res: Response) => {
    try {
      const rows = await database
        .select({
          id: schema.propertyReviews.id,
          propertyId: schema.propertyReviews.propertyId,
          propertyName: schema.properties.name,
          propertySlug: schema.properties.slug,
          locality: schema.properties.locality,
          city: schema.properties.city,
          reviewerName: schema.propertyReviews.reviewerName,
          stayDurationLabel: schema.propertyReviews.stayDurationLabel,
          rating: schema.propertyReviews.rating,
          title: schema.propertyReviews.title,
          comment: schema.propertyReviews.comment,
          isVerifiedStay: schema.propertyReviews.isVerifiedStay,
          moderationStatus: schema.propertyReviews.moderationStatus,
          createdAt: schema.propertyReviews.createdAt,
        })
        .from(schema.propertyReviews)
        .innerJoin(schema.properties, eq(schema.propertyReviews.propertyId, schema.properties.id))
        .where(eq(schema.propertyReviews.moderationStatus, 'PENDING'))
        .orderBy(desc(schema.propertyReviews.createdAt))
        .limit(100);

      const metaMap =
        rows.length > 0
          ? await loadPropertyReviewMetaMap(
              database,
              rows.map((r) => r.id)
            )
          : new Map();

      return res.json({
        reviews: rows.map((r) => {
          const meta = metaMap.get(r.id);
          return {
            ...r,
            subRatings: meta?.subRatings ?? null,
            exactOverall: meta?.exactOverall ?? r.rating,
            anomalyReason: meta?.anomalyReason ?? '',
          };
        }),
      });
    } catch (err) {
      logServerError('platform.pending_reviews_list_failed', err, {
        req,
        res,
        actorId: req.user?.id,
      });
      return res.status(500).json({ error: 'Failed to load held ratings.' });
    }
  });

  router.post('/reviews/:reviewId/moderate', async (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    const reviewId = Number(req.params.reviewId);
    if (!Number.isSafeInteger(reviewId) || reviewId < 1) {
      return res.status(404).json({ error: 'Rating entry not found.' });
    }
    const parsed = z.object({ action: z.enum(['APPROVE', 'HIDE']) }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Action must be APPROVE or HIDE.' });
    }
    try {
      const moderationStatus = parsed.data.action === 'APPROVE' ? 'APPROVED' : 'HIDDEN';
      const currentTime = (deps.now ?? (() => new Date()))();
      const updated = await database.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(schema.propertyReviews)
          .where(eq(schema.propertyReviews.id, reviewId))
          .limit(1);
        if (!row) return null;

        await tx
          .update(schema.propertyReviews)
          .set({ moderationStatus, updatedAt: currentTime })
          .where(eq(schema.propertyReviews.id, reviewId));

        await recordAuditTx(tx, {
          organizationId: row.organizationId,
          actorUserId: actor.id,
          actorName: actor.name,
          actorRole: 'ADMIN',
          action: 'ADMIN_REVIEW_MODERATED',
          entityType: 'PROPERTY_REVIEW',
          entityId: reviewId,
          metadata: {
            propertyId: row.propertyId,
            previousStatus: row.moderationStatus,
            newStatus: moderationStatus,
          },
        });
        return { ...row, moderationStatus };
      });

      if (!updated) {
        return res.status(404).json({ error: 'Rating entry not found.' });
      }
      return res.json({
        ok: true,
        id: reviewId,
        moderationStatus: updated.moderationStatus,
      });
    } catch (err) {
      logServerError('platform.review_moderate_failed', err, {
        req,
        res,
        actorId: actor.id,
      });
      return res.status(500).json({ error: 'Failed to update rating status.' });
    }
  });

  router.get('/', async (req: AuthRequest, res: Response) => {
    try {
      const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const searchTokens = rawQuery
        ? rawQuery
            .toLowerCase()
            .split(/\s+/)
            .map((token) => token.replace(/[%_\\]/g, '').trim())
            .filter(Boolean)
            .slice(0, 6)
        : [];

      const ALLOWED_GENDERS = ['BOYS', 'GIRLS', 'COED'] as const;
      type AllowedGender = (typeof ALLOWED_GENDERS)[number];
      const rawGenderParam =
        typeof req.query.gender === 'string'
          ? req.query.gender
          : typeof req.query.genderType === 'string'
            ? req.query.genderType
            : '';
      const parsedGenderTokens = rawGenderParam
        .split(',')
        .map((token) => token.trim().toUpperCase())
        .filter((token) => token.length > 0 && token !== 'ALL');

      const invalidGenders = parsedGenderTokens.filter(
        (token) => !(ALLOWED_GENDERS as readonly string[]).includes(token)
      );
      if (invalidGenders.length > 0) {
        return res.status(400).json({
          error: `Invalid gender filter. Allowed values: ${ALLOWED_GENDERS.join(', ')}.`,
        });
      }

      const validGenders = Array.from(new Set(parsedGenderTokens)) as AllowedGender[];
      const genderWhere =
        validGenders.length === 1
          ? eq(schema.properties.genderType, validGenders[0]!)
          : validGenders.length > 1
            ? inArray(schema.properties.genderType, validGenders)
            : undefined;

      const baseWhere = and(
        eq(schema.properties.listingOrigin, 'ADMIN_CURATED'),
        isNull(schema.properties.deletedAt),
        ne(schema.organizations.slug, PLATFORM_ORG_SLUG)
      );

      const filterClauses = [baseWhere];
      if (genderWhere) {
        filterClauses.push(genderWhere);
      }
      if (searchTokens.length > 0) {
        for (const token of searchTokens) {
          const pattern = `%${token}%`;
          filterClauses.push(
            or(
              ilike(schema.properties.name, pattern),
              ilike(schema.properties.locality, pattern),
              ilike(schema.properties.city, pattern),
              ilike(schema.properties.address, pattern),
              ilike(schema.properties.slug, pattern),
              sql`${schema.properties.genderType}::text ILIKE ${pattern}`,
              ilike(schema.properties.ownerClaimStatus, pattern),
              ilike(schema.properties.description, pattern),
              sql`${schema.properties.nearbyLandmarks}::text ILIKE ${pattern}`
            )!
          );
        }
      }

      const searchWhere = filterClauses.length === 1 ? baseWhere : and(...filterClauses);

      const [curatedRows, totalCountRows, claimRows] = await Promise.all([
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
          .where(searchWhere)
          .orderBy(desc(schema.properties.createdAt), desc(schema.properties.id))
          .limit(searchTokens.length > 0 ? 250 : 500),
        database
          .select({ total: count() })
          .from(schema.properties)
          .innerJoin(
            schema.organizations,
            eq(schema.properties.organizationId, schema.organizations.id)
          )
          .where(baseWhere),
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

      const totalHostels = Number(totalCountRows[0]?.total ?? curatedRows.length);

      const mediaMetaMap = await loadUploadedMediaMetaMap(
        curatedRows.map(({ property }) => (Array.isArray(property.photos) ? property.photos : [])),
        database
      );

      return res.json({
        totalHostels,
        hostels: curatedRows.map(({ property, accountTier, subscriptionStatus }) => {
          const media = splitPropertyMedia(
            Array.isArray(property.photos) ? property.photos : [],
            mediaMetaMap,
            false
          );
          return {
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
            photos: media.photos,
            videos: media.videos,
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
          };
        }),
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
      const { key: idempotencyKey, invalid: invalidIdempotencyKey } = extractRequestIdempotencyKey(
        req,
        req.body?.idempotencyKey
      );
      if (invalidIdempotencyKey) {
        return res.status(400).json({ error: 'Idempotency-Key must be between 8 and 128 characters.' });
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
        await acquireAdvisoryLockIfSupported(
          tx,
          `dir-hostel:${normalizeComparableText(data.city)}`,
          `${normalizeComparableText(data.name)}:${normalizeComparableText(data.locality)}`
        );

        if (typeof (tx as { execute?: unknown }).execute === 'function') {
          if (idempotencyKey) {
            const [replayProp] = await tx
              .select()
              .from(schema.properties)
              .where(eq(schema.properties.idempotencyKey, idempotencyKey))
              .limit(1);
            if (replayProp) {
              return { prop: replayProp, org: null, idempotentReplay: true as const };
            }
          }

          const existingProps = await tx
            .select({
              id: schema.properties.id,
              name: schema.properties.name,
              city: schema.properties.city,
              locality: schema.properties.locality,
            })
            .from(schema.properties)
            .where(and(eq(schema.properties.recordStatus, 'ACTIVE'), isNull(schema.properties.deletedAt)));
          const dupDir = existingProps.find(
            (p) =>
              normalizeComparableText(p.name) === normalizeComparableText(data.name) &&
              normalizeComparableText(p.city) === normalizeComparableText(data.city) &&
              normalizeComparableText(p.locality) === normalizeComparableText(data.locality)
          );
          if (dupDir) {
            return { duplicateHostel: dupDir };
          }
        }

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
            photos: mergePhotosAndVideos(
              data.photos.filter((u) => !isUploadedFileReference(u) && isSafeExternalPhotoUrl(u)),
              data.videos.filter((u) => !isUploadedFileReference(u) && resolveExternalVideoEmbed(u) !== null)
            ),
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
            idempotencyKey,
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

        return { prop, org, idempotentReplay: false as const };
      });

      if ('duplicateHostel' in created && created.duplicateHostel) {
        return res.status(409).json(
          buildConflictPayload({
            error: `Directory hostel "${created.duplicateHostel.name}" in ${created.duplicateHostel.locality}, ${created.duplicateHostel.city} already exists.`,
            code: 'DUPLICATE_DIRECTORY_HOSTEL',
            conflictRecord: {
              entityType: 'PROPERTY',
              id: created.duplicateHostel.id,
              label: `${created.duplicateHostel.name} · ${created.duplicateHostel.locality}`,
              viewUrl: '/platform-admin/directory-hostels',
              editUrl: '/platform-admin/directory-hostels',
            },
          })
        );
      }

      return res.status(created.idempotentReplay ? 200 : 201).json({
        hostel: {
          ...created.prop,
          accountTier: created.org?.accountTier ?? 'LISTING_ONLY',
          subscriptionStatus: created.org?.subscriptionStatus ?? 'PILOT',
        },
        idempotentReplay: created.idempotentReplay,
        message: 'Directory hostel added. Toggle visibility when ready to show it on public search.',
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        return res.status(409).json(
          buildConflictPayload({
            error: 'A directory hostel with this name already exists in this locality and city.',
            code: 'DUPLICATE_DIRECTORY_HOSTEL',
          })
        );
      }
      logServerError('platform.directory_hostel_create_failed', err, {
        req,
        res,
        actorId: actor.id,
      });
      return res.status(500).json({ error: 'Failed to create directory hostel.' });
    }
  });

  router.post('/import', async (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    try {
      const parsed = directoryBulkImportSchema.safeParse(req.body);
      if (!parsed.success) {
        return res
          .status(400)
          .json({ error: parsed.error.issues[0]?.message || 'Invalid bulk import payload.' });
      }
      const data = parsed.data;
      if (!data.csvText?.trim() && (!data.rows || data.rows.length === 0)) {
        return res
          .status(400)
          .json({ error: 'Provide CSV text or an array of rows to import.' });
      }

      if (data.dryRun) {
        const existingRows = await database
          .select({
            id: schema.properties.id,
            name: schema.properties.name,
            city: schema.properties.city,
            locality: schema.properties.locality,
            latitude: schema.properties.latitude,
            longitude: schema.properties.longitude,
          })
          .from(schema.properties)
          .where(isNull(schema.properties.deletedAt));

        const preview = buildCleanedDirectoryImportPreview({
          csvText: data.csvText,
          rows: data.rows,
          existingProperties: existingRows,
          defaultCity: data.defaultCity,
          defaultLocality: data.defaultLocality,
          defaultLandmark: data.defaultLandmark,
          skipJunkFilter: data.skipJunkFilter,
        });

        return res.json({
          dryRun: true,
          ...preview,
          accepted: preview.accepted.slice(0, 60),
          rejected: preview.rejected.slice(0, 60),
        });
      }

      const importResult = await database.transaction(async (tx) => {
        await acquireAdvisoryLockIfSupported(tx, 'dir-hostel-import', 'global');

        const existingRows = await tx
          .select({
            id: schema.properties.id,
            name: schema.properties.name,
            city: schema.properties.city,
            locality: schema.properties.locality,
            latitude: schema.properties.latitude,
            longitude: schema.properties.longitude,
          })
          .from(schema.properties)
          .where(isNull(schema.properties.deletedAt));

        const preview = buildCleanedDirectoryImportPreview({
          csvText: data.csvText,
          rows: data.rows,
          existingProperties: existingRows,
          defaultCity: data.defaultCity,
          defaultLocality: data.defaultLocality,
          defaultLandmark: data.defaultLandmark,
          skipJunkFilter: data.skipJunkFilter,
        });

        const batchToInsert = preview.accepted.slice(0, 500);
        if (batchToInsert.length === 0) {
          return {
            insertedIds: [] as number[],
            truncatedRemaining: 0,
            stats: preview.stats,
            rejected: preview.rejected.slice(0, 40),
          };
        }

        const createdIds: number[] = [];
        for (const item of batchToInsert) {
          const orgSlug = createUniqueSlug(`${item.name}-dir`);
          const [org] = await tx
            .insert(schema.organizations)
            .values({
              name: item.name,
              slug: orgSlug,
              upiPayeeName: item.name,
              planTier: 'FREE',
              accountTier: 'LISTING_ONLY',
              subscriptionStatus: 'PILOT',
              commercialClassification: 'UNCLASSIFIED',
              pilotEntitlement: true,
              phone: '',
              email: `curated+${orgSlug}@directory.pgmantra.invalid`,
              address: item.address,
              lateFeePerDay: 0,
            })
            .returning();

          const [prop] = await tx
            .insert(schema.properties)
            .values({
              organizationId: org.id,
              name: item.name,
              slug: createUniqueSlug(`${item.name}-${item.locality}`),
              address: item.address,
              locality: item.locality,
              city: item.city,
              latitude: item.latitude,
              longitude: item.longitude,
              nearbyLandmarks: item.nearbyLandmarks,
              roomPricingSummary: [],
              genderType: item.genderType,
              amenities: [],
              photos: [],
              rules: [],
              contactName: 'Hostel Office (Pending Owner Setup)',
              contactPhone: '',
              description: `${item.name} is located in ${item.locality}, ${item.city}. Ask the owner to claim and configure exact tariff, photos, mobile contact, and bed details on PGMantra.`,
              isPublic: true,
              recordStatus: 'ACTIVE',
              listingOrigin: 'ADMIN_CURATED',
              ownerClaimStatus: 'UNCLAIMED',
              ownerConfiguredAt: null,
              automationEnabled: false,
            })
            .returning();

          createdIds.push(prop.id);
        }

        await recordAuditTx(tx, {
          organizationId: actor.organizationId ?? 1,
          actorUserId: actor.id,
          actorName: actor.name,
          actorRole: 'ADMIN',
          action: 'ADMIN_DIRECTORY_BULK_IMPORTED',
          entityType: 'PROPERTY',
          entityId: createdIds[0] ?? 0,
          metadata: {
            insertedCount: createdIds.length,
            stats: preview.stats,
            defaultCity: data.defaultCity || null,
            defaultLocality: data.defaultLocality || null,
          },
        });

        return {
          insertedIds: createdIds,
          truncatedRemaining: Math.max(0, preview.accepted.length - batchToInsert.length),
          stats: preview.stats,
          rejected: preview.rejected.slice(0, 40),
        };
      });

      if (importResult.insertedIds.length === 0) {
        return res.json({
          dryRun: false,
          insertedCount: 0,
          stats: importResult.stats,
          rejected: importResult.rejected,
          message: 'No new valid hostels remained after junk and duplicate filtering.',
        });
      }

      return res.status(201).json({
        dryRun: false,
        insertedCount: importResult.insertedIds.length,
        truncatedRemaining: importResult.truncatedRemaining,
        stats: importResult.stats,
        rejected: importResult.rejected,
        message: `Imported ${importResult.insertedIds.length} clean location-only hostels into directory search.`,
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        return res.status(409).json(
          buildConflictPayload({
            error: 'One or more directory hostels in this import already exist in the directory.',
            code: 'DUPLICATE_DIRECTORY_IMPORT',
          })
        );
      }
      logServerError('platform.directory_hostel_bulk_import_failed', err, {
        req,
        res,
        actorId: actor.id,
      });
      return res.status(500).json({ error: 'Failed to import directory hostels.' });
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
      const incomingMediaCandidates = [...(data.photos ?? []), ...(data.videos ?? [])];
      const hasAddressOrPlaceChange =
        data.address !== undefined ||
        data.locality !== undefined ||
        data.city !== undefined ||
        data.nearbyLandmarks !== undefined;
      const addressHasExplicitPlusCodeOrCoords = Boolean(
        data.address && (extractPlusCode(data.address) || extractCoordinatesFromMapUrl(data.address))
      );

      let precomputedAutoGeo: { latitude: number; longitude: number } | null = null;
      if (data.latitude === undefined && data.longitude === undefined && hasAddressOrPlaceChange) {
        precomputedAutoGeo = await geocode({
          address: data.address,
          locality: data.locality,
          landmarks: data.nearbyLandmarks,
          city: data.city,
        }).catch(() => null);
      }

      const result = await database.transaction(async (tx) => {
        // Lock referenced uploaded_files ascending by ID before locking property row
        let lockedFilesById = new Map<
          number,
          {
            id: number;
            organizationId: number;
            isPrivate: boolean;
            status: string;
            category: string;
            mimeType: string;
          }
        >();
        if (incomingMediaCandidates.length > 0) {
          const requestedFileIds: number[] = [];
          for (const item of incomingMediaCandidates) {
            if (!isUploadedFileReference(item)) continue;
            const fileId = parseUploadedFileId(item);
            if (fileId === null) {
              return { status: 400 as const, error: 'Invalid property media file URL.' };
            }
            requestedFileIds.push(fileId);
          }
          if (requestedFileIds.length > 0) {
            const uniqueIds = [...new Set(requestedFileIds)].sort((a, b) => a - b);
            const lockedRows = await tx
              .select({
                id: schema.uploadedFiles.id,
                organizationId: schema.uploadedFiles.organizationId,
                isPrivate: schema.uploadedFiles.isPrivate,
                status: schema.uploadedFiles.status,
                category: schema.uploadedFiles.category,
                mimeType: schema.uploadedFiles.mimeType,
              })
              .from(schema.uploadedFiles)
              .where(inArray(schema.uploadedFiles.id, uniqueIds))
              .orderBy(asc(schema.uploadedFiles.id))
              .for('update');
            lockedFilesById = new Map(lockedRows.map((row) => [row.id, row]));
          }
        }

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
          return { status: 404 as const, error: 'Directory hostel not found.' };
        }

        // Once claimed or configured by owner, only allow visibility toggle by admin;
        // owner owns mobile, social media, media gallery, and detailed hostel values.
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
          if (
            data.latitude === undefined &&
            data.longitude === undefined &&
            precomputedAutoGeo &&
            (addressHasExplicitPlusCodeOrCoords || existing.latitude === null || existing.longitude === null)
          ) {
            patch.latitude = precomputedAutoGeo.latitude;
            patch.longitude = precomputedAutoGeo.longitude;
          }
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
          if (data.photos !== undefined || data.videos !== undefined) {
            const existingRawPhotos = Array.isArray(existing.photos) ? existing.photos : [];
            const existingMeta = await loadUploadedMediaMetaMap([existingRawPhotos], tx);
            const existingSplit = splitPropertyMedia(existingRawPhotos, existingMeta, false);
            const nextPhotos =
              data.photos !== undefined
                ? data.photos.length > 0
                  ? data.photos
                  : [DEFAULT_DIRECTORY_FALLBACK_PHOTO]
                : existingSplit.photos;
            const nextVideos = data.videos !== undefined ? data.videos : existingSplit.videos;

            for (const photoUrl of nextPhotos) {
              if (isUploadedFileReference(photoUrl)) {
                const fileId = parseUploadedFileId(photoUrl);
                const fileRow = fileId ? lockedFilesById.get(fileId) : undefined;
                if (
                  !fileRow ||
                  fileRow.organizationId !== existing.organizationId ||
                  fileRow.isPrivate ||
                  fileRow.status !== 'READY' ||
                  fileRow.category !== 'PROPERTY_IMAGE'
                ) {
                  return {
                    status: 403 as const,
                    error: 'Directory photos must be ready property images belonging to this hostel.',
                  };
                }
              } else if (!isSafeExternalPhotoUrl(photoUrl)) {
                return { status: 400 as const, error: 'Invalid hostel photo URL.' };
              }
            }

            for (const videoUrl of nextVideos) {
              if (isUploadedFileReference(videoUrl)) {
                const fileId = parseUploadedFileId(videoUrl);
                const fileRow = fileId ? lockedFilesById.get(fileId) : undefined;
                if (
                  !fileRow ||
                  fileRow.organizationId !== existing.organizationId ||
                  fileRow.isPrivate ||
                  fileRow.status !== 'READY' ||
                  fileRow.category !== 'PROPERTY_VIDEO'
                ) {
                  return {
                    status: 403 as const,
                    error: 'Directory videos must be ready property videos belonging to this hostel.',
                  };
                }
              } else if (resolveExternalVideoEmbed(videoUrl) === null) {
                return { status: 400 as const, error: 'Invalid hostel video URL.' };
              }
            }

            patch.photos = mergePhotosAndVideos(nextPhotos, nextVideos);
          }
        } else if (
          data.name !== undefined ||
          data.locality !== undefined ||
          data.city !== undefined ||
          data.address !== undefined ||
          data.genderType !== undefined ||
          data.nearbyLandmarks !== undefined ||
          data.description !== undefined ||
          data.amenities !== undefined ||
          data.indicativeRentMin !== undefined ||
          data.indicativeRentMax !== undefined ||
          data.photos !== undefined ||
          data.videos !== undefined
        ) {
          return {
            status: 409 as const,
            error:
              'This hostel has already been claimed by its owner. Details and media must be updated from the owner account.',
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

        const updatedMediaMeta = await loadUploadedMediaMetaMap(
          [Array.isArray(updated.photos) ? updated.photos : []],
          tx
        );
        const updatedSplit = splitPropertyMedia(
          Array.isArray(updated.photos) ? updated.photos : [],
          updatedMediaMeta,
          false
        );

        return {
          status: 200 as const,
          hostel: {
            ...updated,
            photos: updatedSplit.photos,
            videos: updatedSplit.videos,
          },
        };
      });

      if (result.status !== 200) {
        return res.status(result.status).json({ error: result.error });
      }

      return res.json({ hostel: result.hostel });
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

      const [priorOrg] = await database
        .select({
          accountTier: schema.organizations.accountTier,
          email: schema.organizations.email,
          phone: schema.organizations.phone,
        })
        .from(schema.organizations)
        .where(eq(schema.organizations.id, prop.organizationId))
        .limit(1);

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
          organizationId: prop.organizationId,
          actorUserId: actor.id,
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
        }).catch(() => {});
        await database
          .update(schema.invitations)
          .set({ idempotencyKey: 'delivery-failed' })
          .where(
            and(
              eq(schema.invitations.id, invitation.invitation.id),
              eq(schema.invitations.organizationId, prop.organizationId)
            )
          )
          .catch(() => {});
        if (priorOrg) {
          await database
            .update(schema.organizations)
            .set({
              accountTier: priorOrg.accountTier,
              email: priorOrg.email,
              phone: priorOrg.phone,
              updatedAt: new Date(),
            })
            .where(eq(schema.organizations.id, prop.organizationId))
            .catch(() => {});
        }
        logServerError('platform.directory_activation_email_failed', err, {
          req,
          res,
          actorId: actor.id,
          organizationId: prop.organizationId,
          context: {
            propertyId: prop.id,
            claimId: parsed.data.claimId ?? null,
            hasResendKey: Boolean(process.env.RESEND_API_KEY?.trim()),
            hasEmailWebhook: Boolean(process.env.EMAIL_WEBHOOK_URL?.trim()),
            fromDomain: extractEmailDomain(resolveEmailFromAddress()),
            requireEmailVerificationFlag: process.env.REQUIRE_EMAIL_VERIFICATION ?? 'unset',
            emailDeliveryConfigured: isEmailDeliveryConfigured(),
          },
        });
        if (err instanceof EmailDailyQuotaExceededError) {
          return res.status(429).json({
            error: err.message,
            code: err.code,
          });
        }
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

  router.post('/:propertyId/media/presign', async (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    const propertyId = Number(req.params.propertyId);
    if (!Number.isSafeInteger(propertyId) || propertyId < 1) {
      return res.status(404).json({ error: 'Directory hostel not found.' });
    }
    try {
      if (!(await checkUploadRateLimit(actor.id))) {
        return res.status(429).json({ error: 'Too many file uploads. Please try again later.' });
      }
      const parsed = directoryMediaPresignSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid upload request.' });
      }
      const category = resolveDirectoryMediaCategory(parsed.data.category, parsed.data.folder);
      if (!category) {
        return res.status(403).json({
          error: 'Admin directory uploads only support property images and walkthrough videos.',
        });
      }

      const target = await loadUnclaimedCuratedProperty(propertyId);
      if (!target.ok) {
        return res.status(target.status).json({ error: target.error });
      }
      const prop = target.property;

      const meta = validateFileMetadata({
        fileName: parsed.data.fileName,
        mimeType: parsed.data.mimeType,
        sizeBytes: parsed.data.sizeBytes,
        category,
      });
      if (!meta.valid) {
        return res.status(400).json({ error: meta.error });
      }

      const storage = resolveStorage();
      const providerInfo = storage.getProviderInfo();
      if (!providerInfo.presignSupported) {
        return res.status(501).json({
          fallback: true,
          code: 'PRESIGN_UNSUPPORTED',
          error: 'Presigned uploads require R2 or S3 storage provider.',
        });
      }
      const storageLocation = getProviderStorageLocation(storage);
      if (!storageLocation) {
        return res.status(503).json({ error: 'File storage destination is unavailable or unconfigured.' });
      }

      const storageKey = buildStorageKey(prop.organizationId, meta.category, meta.safeFileName);
      const expiresAt = new Date(now().getTime() + 15 * 60 * 1000);
      const [record] = await database
        .insert(schema.uploadedFiles)
        .values({
          organizationId: prop.organizationId,
          ownerUserId: actor.id,
          tenantId: null,
          fileName: meta.safeFileName,
          mimeType: meta.mimeType,
          sizeBytes: parsed.data.sizeBytes,
          storageKey,
          provider: providerInfo.provider,
          storageLocation,
          externalUrl: providerInfo.bucket ? `${providerInfo.provider}://${providerInfo.bucket}/${storageKey}` : null,
          contentBase64: null,
          isPrivate: false,
          status: 'PENDING_UPLOAD',
          category: meta.category,
          encryptionVersion: 0,
          encryptionKeyVersion: null,
          expiresAt,
        })
        .returning();

      const uploadUrl = await storage.getPresignedUploadUrl({
        storageKey,
        mimeType: meta.mimeType,
        sizeBytes: parsed.data.sizeBytes,
        expiresSeconds: 300,
      });
      if (!uploadUrl) {
        return res.status(501).json({
          fallback: true,
          code: 'PRESIGN_UNSUPPORTED',
          error: 'Presigned upload URL unavailable for active storage provider.',
        });
      }

      return res.status(201).json({
        fileId: record.id,
        uploadUrl,
        method: 'PUT',
        headers: { 'Content-Type': meta.mimeType },
        key: storageKey,
        expiresAt: expiresAt.toISOString(),
      });
    } catch (err) {
      logServerError('platform.directory_media_presign_failed', err, {
        req,
        res,
        actorId: actor.id,
      });
      return res.status(500).json({ error: 'Could not prepare media upload.' });
    }
  });

  router.post('/:propertyId/media/confirm', async (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    const propertyId = Number(req.params.propertyId);
    if (!Number.isSafeInteger(propertyId) || propertyId < 1) {
      return res.status(404).json({ error: 'Directory hostel not found.' });
    }
    try {
      const parsed = directoryMediaConfirmSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Valid fileId is required.' });
      }
      const target = await loadUnclaimedCuratedProperty(propertyId);
      if (!target.ok) {
        return res.status(target.status).json({ error: target.error });
      }
      const prop = target.property;

      const [file] = await database
        .select()
        .from(schema.uploadedFiles)
        .where(
          and(
            eq(schema.uploadedFiles.id, parsed.data.fileId),
            eq(schema.uploadedFiles.organizationId, prop.organizationId),
            eq(schema.uploadedFiles.isPrivate, false),
            inArray(schema.uploadedFiles.category, [...ALLOWED_DIRECTORY_MEDIA_CATEGORIES]),
            inArray(schema.uploadedFiles.status, ['PENDING_UPLOAD', 'READY'])
          )
        )
        .limit(1);

      if (!file) {
        return res.status(404).json({ error: 'Uploaded file not found for this directory hostel.' });
      }
      if (file.status === 'READY') {
        return res.json({
          file: {
            id: file.id,
            url: `/api/files/${file.id}`,
            fileName: file.fileName,
            mimeType: file.mimeType,
            sizeBytes: file.sizeBytes,
            provider: file.provider,
            status: file.status,
            category: file.category,
          },
        });
      }

      const currentTime = now();
      if (file.expiresAt && file.expiresAt.getTime() < currentTime.getTime()) {
        return res.status(410).json({ error: 'Upload window expired. Please upload again.' });
      }

      const storage = resolveStorage();
      const head = await storage.objectExists(file.storageKey);
      if (!head.exists) {
        return res.status(400).json({ error: 'Uploaded object not found in storage.' });
      }

      const maxAllowedBytes =
        FILE_CATEGORY_POLICIES[file.category as DirectoryMediaCategory]?.maxBytes ?? MAX_FILE_BYTES;
      if (head.sizeBytes === undefined || head.sizeBytes <= 0 || head.sizeBytes > maxAllowedBytes) {
        return res.status(400).json({ error: 'Uploaded file size is invalid or exceeds allowed limit.' });
      }
      if (head.contentType !== undefined) {
        const normalizedHeadType = head.contentType.split(';')[0].trim().toLowerCase();
        if (normalizedHeadType !== file.mimeType.toLowerCase()) {
          return res.status(400).json({ error: 'Uploaded file MIME type does not match.' });
        }
      }

      const headerBytes = storage.readObjectHeader
        ? await storage.readObjectHeader(file.storageKey, 16)
        : (await storage.downloadObject(file.storageKey, file.contentBase64))?.subarray(0, 16) ?? null;
      if (!headerBytes || !validateBufferMagicBytes(headerBytes, file.mimeType)) {
        return res.status(400).json({ error: 'File content does not match declared file type.' });
      }

      const [confirmed] = await database
        .update(schema.uploadedFiles)
        .set({
          status: 'READY',
          expiresAt: null,
          sizeBytes: head.sizeBytes,
        })
        .where(
          and(
            eq(schema.uploadedFiles.id, file.id),
            eq(schema.uploadedFiles.organizationId, prop.organizationId),
            eq(schema.uploadedFiles.status, 'PENDING_UPLOAD')
          )
        )
        .returning();

      const finalFile = confirmed ?? file;
      return res.json({
        file: {
          id: finalFile.id,
          url: `/api/files/${finalFile.id}`,
          fileName: finalFile.fileName,
          mimeType: finalFile.mimeType,
          sizeBytes: finalFile.sizeBytes,
          provider: finalFile.provider,
          status: finalFile.status,
          category: finalFile.category,
        },
      });
    } catch (err) {
      logServerError('platform.directory_media_confirm_failed', err, {
        req,
        res,
        actorId: actor.id,
      });
      return res.status(500).json({ error: 'Failed to confirm uploaded media.' });
    }
  });

  router.post('/:propertyId/media/upload', async (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    const propertyId = Number(req.params.propertyId);
    if (!Number.isSafeInteger(propertyId) || propertyId < 1) {
      return res.status(404).json({ error: 'Directory hostel not found.' });
    }
    try {
      if (!(await checkUploadRateLimit(actor.id))) {
        return res.status(429).json({ error: 'Too many file uploads. Please try again later.' });
      }
      const category = resolveDirectoryMediaCategory(
        req.body?.category ? String(req.body.category) : undefined,
        req.body?.folder ? String(req.body.folder) : undefined
      );
      if (!category) {
        return res.status(403).json({
          error: 'Admin directory uploads only support property images and walkthrough videos.',
        });
      }

      const target = await loadUnclaimedCuratedProperty(propertyId);
      if (!target.ok) {
        return res.status(target.status).json({ error: target.error });
      }
      const prop = target.property;

      const fileName = String(req.body?.fileName || 'hostel-photo.jpg');
      const mimeType = String(req.body?.mimeType || '');
      const base64Data = String(req.body?.base64Data || '');
      if (!base64Data) {
        return res.status(400).json({ error: 'File content is required.' });
      }
      const cleanedBase64 = base64Data.includes(',') ? base64Data.split(',')[1] || '' : base64Data;
      const buffer = Buffer.from(cleanedBase64, 'base64');

      const meta = validateFileMetadata({
        fileName,
        mimeType,
        sizeBytes: buffer.length,
        category,
      });
      if (!meta.valid) {
        return res.status(400).json({ error: meta.error });
      }
      if (!validateBufferMagicBytes(buffer, meta.mimeType)) {
        return res.status(400).json({ error: 'File content does not match declared file type.' });
      }

      const storage = resolveStorage();
      const storageLocation = getProviderStorageLocation(storage);
      if (!storageLocation) {
        return res.status(503).json({ error: 'File storage destination is unavailable or unconfigured.' });
      }

      const storageKey = buildStorageKey(prop.organizationId, meta.category, meta.safeFileName);
      const saved = await storage.uploadObject({
        key: storageKey,
        buffer,
        mimeType: meta.mimeType,
        fileName: meta.safeFileName,
        organizationId: prop.organizationId,
        category: meta.category,
        base64Data: cleanedBase64,
      });

      const [record] = await database
        .insert(schema.uploadedFiles)
        .values({
          organizationId: prop.organizationId,
          ownerUserId: actor.id,
          tenantId: null,
          fileName: meta.safeFileName,
          mimeType: meta.mimeType,
          sizeBytes: saved.sizeBytes,
          storageKey: saved.storageKey,
          provider: saved.provider,
          storageLocation,
          externalUrl: saved.externalUrl || null,
          contentBase64: saved.contentBase64 || null,
          isPrivate: false,
          status: 'READY',
          category: meta.category,
          encryptionVersion: 0,
          encryptionKeyVersion: null,
          expiresAt: null,
        })
        .returning();

      return res.status(201).json({
        file: {
          id: record.id,
          url: `/api/files/${record.id}`,
          fileName: record.fileName,
          mimeType: record.mimeType,
          sizeBytes: record.sizeBytes,
          provider: record.provider,
          status: record.status,
          category: record.category,
        },
      });
    } catch (err) {
      logServerError('platform.directory_media_upload_failed', err, {
        req,
        res,
        actorId: actor.id,
      });
      return res.status(500).json({ error: 'Media upload failed.' });
    }
  });

  router.get('/:propertyId/media/:fileId', async (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    const propertyId = Number(req.params.propertyId);
    const fileId = Number(req.params.fileId);
    if (!Number.isSafeInteger(propertyId) || propertyId < 1 || !Number.isSafeInteger(fileId) || fileId < 1) {
      return res.status(404).json({ error: 'Directory media not found.' });
    }
    try {
      const target = await loadUnclaimedCuratedProperty(propertyId);
      if (!target.ok) {
        return res.status(target.status).json({ error: target.error });
      }
      const prop = target.property;

      const [file] = await database
        .select()
        .from(schema.uploadedFiles)
        .where(
          and(
            eq(schema.uploadedFiles.id, fileId),
            eq(schema.uploadedFiles.organizationId, prop.organizationId),
            eq(schema.uploadedFiles.isPrivate, false),
            eq(schema.uploadedFiles.status, 'READY'),
            inArray(schema.uploadedFiles.category, [...ALLOWED_DIRECTORY_MEDIA_CATEGORIES]),
            isNull(schema.uploadedFiles.deletedAt)
          )
        )
        .limit(1);

      if (!file) {
        return res.status(404).json({ error: 'Media not found.' });
      }

      const storage = resolveStorage();
      const isRemote = ['r2', 's3', 'gcs'].includes(file.provider);
      if (isRemote && storage.getPresignedDownloadUrl) {
        const signedUrl = await storage.getPresignedDownloadUrl(file.storageKey, 600);
        if (signedUrl) {
          return res.redirect(302, signedUrl);
        }
      }

      const buffer = await storage.downloadObject(file.storageKey, file.contentBase64);
      if (!buffer) {
        return res.status(404).json({ error: 'Media content unavailable.' });
      }
      res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
      res.setHeader('Cache-Control', 'private, max-age=300');
      return res.send(buffer);
    } catch (err) {
      logServerError('platform.directory_media_get_failed', err, {
        req,
        res,
        actorId: actor.id,
      });
      return res.status(500).json({ error: 'Failed to load media.' });
    }
  });

  router.delete('/:propertyId/media/:fileId', async (req: AuthRequest, res: Response) => {
    const actor = req.user!;
    const propertyId = Number(req.params.propertyId);
    const fileId = Number(req.params.fileId);
    if (!Number.isSafeInteger(propertyId) || propertyId < 1 || !Number.isSafeInteger(fileId) || fileId < 1) {
      return res.status(404).json({ error: 'Directory media not found.' });
    }
    try {
      const target = await loadUnclaimedCuratedProperty(propertyId);
      if (!target.ok) {
        return res.status(target.status).json({ error: target.error });
      }
      const prop = target.property;

      const currentTime = now();
      const claimToken = crypto.randomUUID();
      const leaseUntil = new Date(currentTime.getTime() + FILE_DELETE_LEASE_MS);

      const claimedOutcome = await database.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.uploadedFiles)
          .where(
            and(
              eq(schema.uploadedFiles.id, fileId),
              eq(schema.uploadedFiles.organizationId, prop.organizationId),
              eq(schema.uploadedFiles.isPrivate, false),
              inArray(schema.uploadedFiles.category, [...ALLOWED_DIRECTORY_MEDIA_CATEGORIES]),
              inArray(schema.uploadedFiles.status, ['PENDING_UPLOAD', 'READY'])
            )
          )
          .for('update')
          .limit(1);

        if (!locked) return { status: 404 as const, error: 'Media file not found.' };

        const referenced = await findReferencedFileIds(prop.organizationId, [locked.id], tx);
        if (referenced.has(locked.id)) {
          return {
            status: 409 as const,
            error: 'Remove this photo or video from the hostel gallery before deleting it.',
          };
        }

        const [claimed] = await tx
          .update(schema.uploadedFiles)
          .set({
            status: 'DELETE_PENDING',
            deleteRequestedAt: currentTime,
            deleteAttempts: 0,
            nextDeleteAttemptAt: leaseUntil,
            deleteClaimToken: claimToken,
            lastDeleteError: null,
          })
          .where(eq(schema.uploadedFiles.id, locked.id))
          .returning();

        return { status: 200 as const, file: claimed ?? locked };
      });

      if (claimedOutcome.status !== 200) {
        return res.status(claimedOutcome.status).json({ error: claimedOutcome.error });
      }

      try {
        await deleteStorageObjectForFile(
          claimedOutcome.file,
          resolveStorage,
          resolveStorageByProvider
        );
        await database
          .update(schema.uploadedFiles)
          .set({
            status: 'DELETED',
            deletedAt: now(),
            contentBase64: null,
            deleteClaimToken: null,
            lastDeleteError: null,
          })
          .where(
            and(
              eq(schema.uploadedFiles.id, claimedOutcome.file.id),
              eq(schema.uploadedFiles.deleteClaimToken, claimToken)
            )
          );
        return res.json({ ok: true });
      } catch {
        return res.json({ ok: true, storageCleanupPending: true });
      }
    } catch (err) {
      logServerError('platform.directory_media_delete_failed', err, {
        req,
        res,
        actorId: actor.id,
      });
      return res.status(500).json({ error: 'Failed to delete media.' });
    }
  });

  return router;
}

export const platformDirectoryHostelsRouter = createPlatformDirectoryHostelsRouter();
