import { Router } from 'express';
import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { db, schema } from '../../db/index.ts';
import { ensureSeeded } from '../../db/seed.ts';
import { normalizePhone10 } from '../../lib/authRoles.ts';
import { adminAuth } from '../../lib/firebase-admin.ts';
import { validateNewPassword } from '../../lib/passwordPolicy.ts';
import {
  computeSoftwareBadges,
  haversineDistanceKm,
  lookupCityOrAreaCenter,
  mergeRoomPricing,
  resolvePropertyCoordinates,
  sortPublicListings,
  summarizeRoomsByType,
  type DirectorySortMode,
} from '../../lib/geoRanking.ts';
import { resolveStorageProvider } from '../../lib/storage.ts';
import { loadUploadedMediaMetaMap, splitPropertyMedia } from '../propertyMediaDb.ts';
import { checkRateLimit, hashPassword, isDemoModeEnabled } from '../../lib/security.ts';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';
import { resolveLeadMonetizationConfig } from '../../lib/leadMonetization.ts';
import {
  extractLocationHubsFromHostels,
  matchHostelsByDatabaseLocation,
} from '../../lib/autoLocationSeo.ts';
import {
  EMPTY_PROPERTY_PUBLIC_EXTRAS,
  EMPTY_PROPERTY_SOCIAL_LINKS,
  extractIndianDialDigits,
} from '../../lib/socialLinks.ts';
import { loadPropertyPublicExtrasMap } from '../propertySocialLinks.ts';
import {
  computeHostelRatingAggregate,
  computeOverallScaleRating,
  evaluateAntiSpamDecision,
  formatSubFeatureSummaryText,
  RATING_FEATURES,
  sanitizeSubFeatureRatings,
} from '../../lib/ratingPolicy.ts';
import {
  findExistingReviewForRater,
  hashReviewSignal,
  loadPropertyReviewMetaMap,
  loadRecentReviewAntiSpamSignals,
  recordPropertyReviewMetaTx,
} from '../propertyReviewMeta.ts';
import {
  platformDemoRequestSchema,
  publicEnquirySchema,
  publicHostelClaimRequestSchema,
  publicJoinStatusCheckSchema,
  publicPropertyReviewSchema,
  publicReceiptConfirmActionSchema,
  publicSelfRegistrationSubmitSchema,
  verifyJoinCodeSchema,
} from '../../lib/validation.ts';
import { formatMonthYear } from '../../lib/format.ts';
import { hashPaymentConfirmationToken } from '../paymentConfirmation.ts';
import { enqueueOutboxNotificationSafe } from '../transactionalOutbox.ts';
import { recordAuditTx } from '../audit.ts';
import { resolveAuthUser } from '../../middleware/auth.ts';
import { isPublicEnquiryEligible } from './authorization.ts';
import { emailTemplates, resolvePublicAppOrigin } from '../emailTemplates.ts';
import { geocodeIndianPlace, schedulePropertyCoordinateBackfill } from '../geocoding.ts';
import { validateEmailForAccountFlow } from '../emailValidation.ts';
import { isEmailDeliveryConfigured, sendTransactionalEmail } from '../mailer.ts';
import { getActivePlatformSettings } from '../platformSettings.ts';
import { logServerError } from '../safeLogger.ts';
import {
  acquireAdvisoryLockIfSupported,
  buildConflictPayload,
  extractRequestIdempotencyKey,
  isPgUniqueViolation,
  normalizeComparableText,
} from '../utils/duplicatePrevention.ts';

export const publicRouter = Router();

publicRouter.post('/demo-requests', async (req, res) => {
  const acknowledgement = { message: 'Thanks for your interest. Our team will review your request and contact you if it is a fit.' };
  try {
    const ip = req.ip || 'unknown';
    if (!(await checkRateLimit(`platform-demo:${ip}`, 5, 60 * 60 * 1000))) {
      return res.status(429).json({ error: 'Too many demo requests. Please try again later.' });
    }
    const parsed = platformDemoRequestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid demo request.' });
    if (parsed.data.consent === false) {
      return res.status(400).json({ error: 'Please confirm consent so our onboarding team can contact you.' });
    }
    if (parsed.data.website.trim()) return res.status(202).json(acknowledgement);
    const phoneDigits = parsed.data.phone.replace(/\D/g, '');
    const phone = phoneDigits.length === 12 && phoneDigits.startsWith('91') ? phoneDigits.slice(2) : phoneDigits.slice(-10);
    let email = parsed.data.email.trim().toLowerCase();
    if (email) {
      const emailCheck = await validateEmailForAccountFlow(email);
      if (!emailCheck.ok) {
        return res.status(400).json({ code: emailCheck.code, error: emailCheck.error });
      }
      email = emailCheck.normalizedEmail;
    }
    const noteLines = [
      parsed.data.currentManagementMethod ? `Current management method: ${parsed.data.currentManagementMethod}` : '',
      parsed.data.referralCode ? `Referral / Vendor Code: ${parsed.data.referralCode}` : '',
      parsed.data.message ? `Message: ${parsed.data.message}` : '',
    ].filter(Boolean);
    const fingerprint = createHash('sha256').update(`${normalizeComparableText(parsed.data.hostelName)}|${email}|${phone}`).digest('hex');
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const createdOutcome = await db.transaction(async (tx) => {
      await acquireAdvisoryLockIfSupported(tx, 'demo-req', phone || email || fingerprint);
      const [existing] = await tx.select({ id: schema.platformDemoLeads.id }).from(schema.platformDemoLeads)
        .where(and(eq(schema.platformDemoLeads.submissionFingerprint, fingerprint), gt(schema.platformDemoLeads.createdAt, cutoff))).limit(1);
      if (existing) return { duplicate: true as const, id: existing.id };

      if (phone.length >= 10) {
        const activeLeads = await tx
          .select({
            id: schema.platformDemoLeads.id,
            contactName: schema.platformDemoLeads.contactName,
            hostelName: schema.platformDemoLeads.hostelName,
            phone: schema.platformDemoLeads.phone,
            status: schema.platformDemoLeads.status,
          })
          .from(schema.platformDemoLeads)
          .where(inArray(schema.platformDemoLeads.status, ['NEW', 'CONTACTED', 'SCHEDULED']))
          .limit(200);
        const dupLead = activeLeads.find(
          (l) =>
            normalizePhone10(l.phone) === phone &&
            (normalizeComparableText(l.contactName) === normalizeComparableText(parsed.data.contactName) ||
              normalizeComparableText(l.hostelName) === normalizeComparableText(parsed.data.hostelName))
        );
        if (dupLead) return { duplicate: true as const, id: dupLead.id };
      }

      const [leadRow] = await tx.insert(schema.platformDemoLeads).values({
        hostelName: parsed.data.hostelName, contactName: parsed.data.contactName, email, phone,
        city: parsed.data.city, estimatedBedCount: parsed.data.estimatedBedCount,
        contactPreference: parsed.data.contactPreference, status: 'NEW', followUpStatus: 'PENDING',
        internalNotes: noteLines.join('\n'),
        requestedAccountTier: parsed.data.requestedAccountTier,
        source: parsed.data.source || 'PUBLIC_DEMO_FORM', submissionFingerprint: fingerprint,
      }).returning({ id: schema.platformDemoLeads.id });
      if (leadRow) {
        await tx.insert(schema.platformDemoLeadEvents).values({
          leadId: leadRow.id,
          eventType: 'CREATED',
          toStatus: 'NEW',
          note: noteLines.join(' | ') || 'Submitted via public demo request form.',
        });
      }
      return { duplicate: false as const, id: leadRow?.id ?? 0 };
    });

    if (createdOutcome.duplicate) {
      return res.status(409).json(
        buildConflictPayload({
          error: 'A demo request with the same name and mobile number is already active. Our team will reach out shortly.',
          code: 'DUPLICATE_DEMO_REQUEST',
        })
      );
    }

    const created = !createdOutcome.duplicate;

    if (created && isEmailDeliveryConfigured()) {
      const origin = resolvePublicAppOrigin();
      if (email) {
        const confirmation = emailTemplates.demoRequestConfirmation({
          contactName: parsed.data.contactName,
          hostelName: parsed.data.hostelName,
          city: parsed.data.city,
          bedCount: parsed.data.estimatedBedCount,
        });
        await sendTransactionalEmail({
          to: email,
          subject: confirmation.subject,
          text: confirmation.text,
          html: confirmation.html,
        }).catch(() => {});
      }
      const adminUsers = await db
        .select({ email: schema.users.email })
        .from(schema.users)
        .innerJoin(schema.organizations, eq(schema.users.organizationId, schema.organizations.id))
        .where(
          and(
            eq(schema.organizations.slug, PLATFORM_ORG_SLUG),
            eq(schema.users.role, 'ADMIN'),
            eq(schema.users.isActive, true)
          )
        )
        .limit(5);
      const adminAlert = emailTemplates.adminNewLeadNotification({
        hostelName: parsed.data.hostelName,
        contactName: parsed.data.contactName,
        email: email || undefined,
        phone,
        city: parsed.data.city,
        bedCount: parsed.data.estimatedBedCount,
        contactPreference: parsed.data.contactPreference,
        managementMethod: parsed.data.currentManagementMethod || undefined,
        message: parsed.data.message || undefined,
        adminUrl: `${origin}/platform-admin/leads`,
      });
      for (const admin of adminUsers) {
        if (admin.email?.trim()) {
          await sendTransactionalEmail({
            to: admin.email.trim(),
            subject: adminAlert.subject,
            text: adminAlert.text,
            html: adminAlert.html,
          }).catch(() => {});
        }
      }
    }

    return res.status(created ? 201 : 202).json(acknowledgement);
  } catch (err) {
    logServerError('public.demo_requests_failed', err, { req, res });
    return res.status(500).json({ error: 'Demo request could not be submitted right now.' });
  }
});

publicRouter.get('/listing-offer', async (_req, res) => {
  try {
    const settings = await getActivePlatformSettings();
    const leadMonetization = resolveLeadMonetizationConfig(settings.commercialDescriptionsJson);
    return res.json({
      showListingPricePublicly: settings.showListingPricePublicly,
      listingMonthlyPricePaise: settings.showListingPricePublicly
        ? settings.listingMonthlyPricePaise
        : null,
      leadMonetization,
    });
  } catch (err) {
    logServerError('public.listing_offer_failed', err, { res });
    return res.json({
      showListingPricePublicly: false,
      listingMonthlyPricePaise: null,
      leadMonetization: resolveLeadMonetizationConfig(null),
    });
  }
});

publicRouter.get('/properties', async (req, res) => {
  try {
    await ensureSeeded();
    const demoEnabled = isDemoModeEnabled();
    const rawProps = await db
      .select({
        property: schema.properties,
        orgSlug: schema.organizations.slug,
        accountTier: schema.organizations.accountTier,
        subscriptionStatus: schema.organizations.subscriptionStatus,
      })
      .from(schema.properties)
      .innerJoin(schema.organizations, eq(schema.properties.organizationId, schema.organizations.id))
      .where(
        demoEnabled
          ? and(
              eq(schema.properties.isPublic, true),
              eq(schema.properties.recordStatus, 'ACTIVE'),
              isNull(schema.properties.deletedAt),
              ne(schema.organizations.slug, PLATFORM_ORG_SLUG)
            )
          : and(
              eq(schema.properties.isPublic, true),
              eq(schema.properties.recordStatus, 'ACTIVE'),
              isNull(schema.properties.deletedAt),
              ne(schema.organizations.slug, PLATFORM_ORG_SLUG),
              ne(schema.organizations.slug, 'sharma-residency')
            )
      );
    const propIds = rawProps.map((r) => r.property.id);

    const [allRooms, allBeds, allReviews, uploadedMediaMeta, extrasMap] = propIds.length > 0
      ? await Promise.all([
          db.select().from(schema.rooms).where(inArray(schema.rooms.propertyId, propIds)),
          db.select().from(schema.beds).where(inArray(schema.beds.propertyId, propIds)),
          db
            .select({
              id: schema.propertyReviews.id,
              propertyId: schema.propertyReviews.propertyId,
              rating: schema.propertyReviews.rating,
              isVerifiedStay: schema.propertyReviews.isVerifiedStay,
            })
            .from(schema.propertyReviews)
            .where(
              and(
                inArray(schema.propertyReviews.propertyId, propIds),
                eq(schema.propertyReviews.moderationStatus, 'APPROVED')
              )
            ),
          loadUploadedMediaMetaMap(rawProps.map((r) => (Array.isArray(r.property.photos) ? r.property.photos : []))),
          loadPropertyPublicExtrasMap(db, propIds),
        ])
      : [[], [], [], new Map(), new Map()];

    const allReviewMetaMap =
      allReviews.length > 0
        ? await loadPropertyReviewMetaMap(
            db,
            allReviews.map((r) => r.id)
          )
        : new Map();

    const latRaw = typeof req.query.lat === 'string' ? Number(req.query.lat) : NaN;
    const lngRaw = typeof req.query.lng === 'string' ? Number(req.query.lng) : NaN;
    const cityFilter = typeof req.query.city === 'string' ? req.query.city.trim().toLowerCase() : '';
    const genderFilter = typeof req.query.gender === 'string' ? req.query.gender.trim().toUpperCase() : '';
    const queryFilter = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const termsRaw = typeof req.query.terms === 'string' ? req.query.terms : '';
    const termsList = termsRaw
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length >= 2);
    const radiusKmRaw = typeof req.query.radiusKm === 'string' ? Number(req.query.radiusKm) : NaN;
    const sortParam = typeof req.query.sort === 'string' ? req.query.sort.trim().toLowerCase() : '';

    const hasUserCoords =
      Number.isFinite(latRaw) &&
      latRaw >= -90 &&
      latRaw <= 90 &&
      Number.isFinite(lngRaw) &&
      lngRaw >= -180 &&
      lngRaw <= 180;
    const searchAreaText = (queryFilter || cityFilter).trim();
    let referencePoint = hasUserCoords
      ? { latitude: latRaw, longitude: lngRaw }
      : lookupCityOrAreaCenter(searchAreaText);
    if (!hasUserCoords && !referencePoint && searchAreaText.length >= 3) {
      const geocodedSearch = await geocodeIndianPlace({ query: searchAreaText }).catch(() => null);
      if (geocodedSearch) {
        referencePoint = {
          latitude: geocodedSearch.latitude,
          longitude: geocodedSearch.longitude,
        };
      }
    }

    const payload = rawProps.map(({ property: p, accountTier, subscriptionStatus }) => {
      const pRooms = allRooms.filter((r) => r.propertyId === p.id);
      const pBeds = allBeds.filter((b) => b.propertyId === p.id);
      const inventorySummary = summarizeRoomsByType(pRooms, pBeds);

      const pricing = mergeRoomPricing(
        inventorySummary,
        Array.isArray(p.roomPricingSummary) ? p.roomPricingSummary : []
      );
      const pReviews = allReviews.filter((rev) => rev.propertyId === p.id);
      const ratingAgg = computeHostelRatingAggregate(
        pReviews.map((rev) => {
          const meta = allReviewMetaMap.get(rev.id);
          return {
            rating: rev.rating,
            isVerifiedStay: rev.isVerifiedStay,
            subRatings: meta?.subRatings,
            exactOverall: meta?.exactOverall,
            trustWeight: meta?.trustWeight,
          };
        })
      );
      const reviewCount = ratingAgg.reviewCount;
      const avgRating = ratingAgg.avgRating;

      const resolvedCoords = resolvePropertyCoordinates({
        latitude: p.latitude,
        longitude: p.longitude,
        address: p.address,
        locality: p.locality,
        nearbyLandmarks: Array.isArray(p.nearbyLandmarks) ? p.nearbyLandmarks : [],
        city: p.city,
      });

      // If database coordinates are still missing, queue sub-location / village geocoding once
      if (p.latitude == null || p.longitude == null) {
        schedulePropertyCoordinateBackfill({
          id: p.id,
          address: p.address,
          locality: p.locality,
          city: p.city,
          nearbyLandmarks: Array.isArray(p.nearbyLandmarks) ? p.nearbyLandmarks : [],
        });
      }

      const distanceKm =
        referencePoint && resolvedCoords.latitude !== null && resolvedCoords.longitude !== null
          ? haversineDistanceKm(
              referencePoint.latitude,
              referencePoint.longitude,
              resolvedCoords.latitude,
              resolvedCoords.longitude
            )
          : null;

      const rawIsOwnerConfigured =
        p.listingOrigin !== 'ADMIN_CURATED' || p.ownerClaimStatus === 'CONFIGURED';
      const softwareFeatures = rawIsOwnerConfigured
        ? computeSoftwareBadges({
            accountTier,
            subscriptionStatus,
          })
        : {
            isSoftwarePowered: false,
            hasWhatsappAlerts: false,
            hasDigitalReceipts: false,
            hasStudentPortal: false,
          };

      const media = splitPropertyMedia(
        Array.isArray(p.photos) ? p.photos : [],
        uploadedMediaMeta,
        true
      );

      const extras = extrasMap.get(p.id) ?? EMPTY_PROPERTY_PUBLIC_EXTRAS;
      const useManualAvailability =
        accountTier === 'LISTING_ONLY' && extras.manualVacantBeds !== null;
      const effectiveVacantBeds = rawIsOwnerConfigured
        ? useManualAvailability
          ? extras.manualVacantBeds!
          : pricing.vacantBeds
        : 0;
      const effectiveTotalBeds = rawIsOwnerConfigured
        ? useManualAvailability
          ? 0
          : pricing.totalBeds
        : 0;
      const vacantBedsIsTenPlus =
        rawIsOwnerConfigured && useManualAvailability && extras.manualVacantBeds! >= 10;

      return {
        id: p.id,
        name: p.name,
        slug: p.slug,
        address: p.address,
        locality: p.locality,
        city: p.city,
        latitude: resolvedCoords.latitude,
        longitude: resolvedCoords.longitude,
        isExactPin: resolvedCoords.isExactPin,
        coordinateSource: resolvedCoords.coordinateSource,
        distanceKm,
        nearbyLandmarks: Array.isArray(p.nearbyLandmarks) ? p.nearbyLandmarks : [],
        genderType: p.genderType,
        amenities: p.amenities,
        photos: media.photos,
        videos: media.videos,
        contactPhone: rawIsOwnerConfigured ? extractIndianDialDigits(p.contactPhone) : '',
        socialLinks: rawIsOwnerConfigured
          ? {
              instagramUrl: extras.instagramUrl || EMPTY_PROPERTY_SOCIAL_LINKS.instagramUrl,
              facebookUrl: extras.facebookUrl || EMPTY_PROPERTY_SOCIAL_LINKS.facebookUrl,
              youtubeUrl: extras.youtubeUrl || EMPTY_PROPERTY_SOCIAL_LINKS.youtubeUrl,
            }
          : { ...EMPTY_PROPERTY_SOCIAL_LINKS },
        description: p.description,
        totalBeds: effectiveTotalBeds,
        vacantBeds: effectiveVacantBeds,
        vacantBedsIsTenPlus,
        minRent: pricing.minRent,
        maxRent: pricing.maxRent,
        roomSummary: pricing.roomSummary,
        avgRating,
        reviewCount,
        bestFeatures: ratingAgg.bestFeatures,
        softwareFeatures,
        listingOrigin: p.listingOrigin,
        ownerClaimStatus: p.ownerClaimStatus,
        isOwnerConfigured: rawIsOwnerConfigured,
      };
    });

    const hubs = extractLocationHubsFromHostels(payload).slice(0, 18);
    const searchInputText = [queryFilter, termsList.join(' '), cityFilter].filter(Boolean).join(' ').trim();

    let candidateList: typeof payload = payload;
    let effectiveGender = genderFilter;
    let inferredClusterFound = false;

    if (searchInputText) {
      const dbMatch = matchHostelsByDatabaseLocation(payload, {
        queryOrSlug: searchInputText,
        referenceCoords: referencePoint,
        geoExpansionKm: Number.isFinite(radiusKmRaw) && radiusKmRaw > 0 ? radiusKmRaw : 10,
      });
      candidateList = dbMatch.results.map((r) => ({
        ...r,
        distanceKm: r.distanceKm ?? r.computedDistanceKm,
      }));
      inferredClusterFound = Boolean(dbMatch.clusterCenter);
      if (!effectiveGender && dbMatch.inferredGender) {
        effectiveGender = dbMatch.inferredGender;
      }
    }

    const filteredPayload = candidateList.filter((item) => {
      if (
        (effectiveGender === 'BOYS' || effectiveGender === 'GIRLS' || effectiveGender === 'COED') &&
        item.genderType !== effectiveGender
      ) {
        return false;
      }
      if (
        hasUserCoords &&
        Number.isFinite(radiusKmRaw) &&
        radiusKmRaw > 0 &&
        item.distanceKm !== null &&
        item.distanceKm > radiusKmRaw
      ) {
        return false;
      }
      return true;
    });

    const sortMode: DirectorySortMode =
      sortParam === 'nearest' ||
      sortParam === 'rating' ||
      sortParam === 'price_low' ||
      sortParam === 'recommended'
        ? sortParam
        : hasUserCoords
          ? 'nearest'
          : 'recommended';

    const finalProperties = sortPublicListings(filteredPayload, sortMode);

    return res.json({
      properties: finalProperties,
      hubs,
      locationMatched: Boolean(referencePoint) || inferredClusterFound,
    });
  } catch (err) {
    logServerError('public.properties_list_failed', err, { req, res });
    return res.status(500).json({ error: 'Failed to load public listings' });
  }
});

publicRouter.get('/geocode', async (req, res) => {
  try {
    const ip = req.ip || 'unknown';
    if (!(await checkRateLimit(`public-geocode:${ip}`, 40, 60 * 1000))) {
      return res.status(429).json({ error: 'Too many location lookups. Please wait a moment.' });
    }
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < 2 || q.length > 200) {
      return res.status(400).json({ error: 'Enter at least 2 characters for village, college, or area name.' });
    }
    const result = await geocodeIndianPlace({ query: q });
    if (!result) {
      return res.status(404).json({ error: 'Location not found. Try adding your mandal or zilla name.' });
    }
    return res.json(result);
  } catch (err) {
    logServerError('public.geocode_failed', err, { req, res });
    return res.status(500).json({ error: 'Unable to lookup location right now.' });
  }
});

publicRouter.get('/media/:fileId', async (req, res) => {
  try {
    const rawId = String(req.params.fileId || '').trim();
    if (!/^[1-9]\d*$/.test(rawId)) {
      return res.status(400).json({ error: 'Invalid media ID' });
    }
    const fileId = Number(rawId);

    const [file] = await db
      .select()
      .from(schema.uploadedFiles)
      .where(
        and(
          eq(schema.uploadedFiles.id, fileId),
          eq(schema.uploadedFiles.status, 'READY'),
          eq(schema.uploadedFiles.isPrivate, false),
          eq(schema.uploadedFiles.encryptionVersion, 0),
          isNull(schema.uploadedFiles.deletedAt),
          inArray(schema.uploadedFiles.category, ['PROPERTY_IMAGE', 'PROPERTY_VIDEO'])
        )
      )
      .limit(1);

    if (!file) {
      return res.status(404).json({ error: 'Media not found' });
    }

    const expectedRef = `/api/files/${fileId}`;
    const publicOrgProps = await db
      .select({ id: schema.properties.id, photos: schema.properties.photos })
      .from(schema.properties)
      .where(
        and(
          eq(schema.properties.organizationId, file.organizationId),
          eq(schema.properties.isPublic, true),
          eq(schema.properties.recordStatus, 'ACTIVE'),
          isNull(schema.properties.deletedAt)
        )
      );

    const isAttachedToPublicProperty = publicOrgProps.some(
      (p) => Array.isArray(p.photos) && p.photos.includes(expectedRef)
    );
    if (!isAttachedToPublicProperty) {
      return res.status(404).json({ error: 'Media not found' });
    }

    const storage = resolveStorageProvider();
    const isRemote = ['r2', 's3', 'gcs'].includes(file.provider);
    if (isRemote && storage.getPresignedDownloadUrl) {
      const signedUrl = await storage.getPresignedDownloadUrl(file.storageKey, 900);
      if (signedUrl) {
        return res.redirect(302, signedUrl);
      }
    }

    const buffer = await storage.downloadObject(file.storageKey, file.contentBase64);
    if (!buffer) {
      return res.status(404).json({ error: 'Media content unavailable' });
    }

    res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Accept-Ranges', 'bytes');

    const rangeHeader = req.headers.range;
    if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader)) {
      const total = buffer.length;
      const [startStr, endStr] = rangeHeader.replace(/^bytes=/i, '').split('-');
      const start = startStr ? Number(startStr) : 0;
      const end = endStr ? Math.min(Number(endStr), total - 1) : total - 1;
      if (Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end >= start && start < total) {
        const chunk = buffer.subarray(start, end + 1);
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(chunk.length));
        return res.send(chunk);
      }
      return res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
    }

    res.setHeader('Content-Length', String(buffer.length));
    return res.status(200).send(buffer);
  } catch (err) {
    logServerError('public.media_fetch_failed', err, { req, res });
    return res.status(500).json({ error: 'Unable to load media' });
  }
});

publicRouter.get('/properties/:slug', async (req, res) => {
  try {
    await ensureSeeded();
    const [prop] = await db
      .select()
      .from(schema.properties)
      .where(
        and(
          eq(schema.properties.slug, req.params.slug),
          eq(schema.properties.isPublic, true),
          eq(schema.properties.recordStatus, 'ACTIVE'),
          isNull(schema.properties.deletedAt)
        )
      )
      .limit(1);

    if (!prop) {
      return res.status(404).json({ error: 'Property listing not found' });
    }

    const [org] = await db
      .select({
        name: schema.organizations.name,
        slug: schema.organizations.slug,
        phone: schema.organizations.phone,
        brandColor: schema.organizations.brandColor,
        accountTier: schema.organizations.accountTier,
        subscriptionStatus: schema.organizations.subscriptionStatus,
      })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, prop.organizationId))
      .limit(1);

    if (!isDemoModeEnabled() && org?.slug === 'sharma-residency') {
      return res.status(404).json({ error: 'Property listing not found' });
    }

    const [pRooms, pBeds, reviews, uploadedMediaMeta, extrasMap] = await Promise.all([
      db.select().from(schema.rooms).where(eq(schema.rooms.propertyId, prop.id)),
      db.select().from(schema.beds).where(eq(schema.beds.propertyId, prop.id)),
      db
        .select({
          id: schema.propertyReviews.id,
          reviewerName: schema.propertyReviews.reviewerName,
          stayDurationLabel: schema.propertyReviews.stayDurationLabel,
          rating: schema.propertyReviews.rating,
          title: schema.propertyReviews.title,
          comment: schema.propertyReviews.comment,
          isVerifiedStay: schema.propertyReviews.isVerifiedStay,
          createdAt: schema.propertyReviews.createdAt,
        })
        .from(schema.propertyReviews)
        .where(
          and(
            eq(schema.propertyReviews.propertyId, prop.id),
            eq(schema.propertyReviews.moderationStatus, 'APPROVED')
          )
        )
        .orderBy(desc(schema.propertyReviews.updatedAt), desc(schema.propertyReviews.createdAt))
        .limit(200),
      loadUploadedMediaMetaMap([Array.isArray(prop.photos) ? prop.photos : []]),
      loadPropertyPublicExtrasMap(db, [prop.id]),
    ]);

    const reviewMetaMap =
      reviews.length > 0
        ? await loadPropertyReviewMetaMap(
            db,
            reviews.map((r) => r.id)
          )
        : new Map();

    const inventorySummary = summarizeRoomsByType(pRooms, pBeds);

    const pricing = mergeRoomPricing(
      inventorySummary,
      Array.isArray(prop.roomPricingSummary) ? prop.roomPricingSummary : []
    );

    const ratingSummary = computeHostelRatingAggregate(
      reviews.map((r) => {
        const meta = reviewMetaMap.get(r.id);
        return {
          rating: r.rating,
          isVerifiedStay: r.isVerifiedStay,
          subRatings: meta?.subRatings,
          exactOverall: meta?.exactOverall,
          trustWeight: meta?.trustWeight,
        };
      })
    );
    const enrichedReviews = reviews.slice(0, 40).map((r) => {
      const meta = reviewMetaMap.get(r.id);
      return {
        ...r,
        subRatings: meta?.subRatings ?? null,
        exactOverall: meta?.exactOverall ?? r.rating,
      };
    });
    const reviewCount = ratingSummary.reviewCount;
    const avgRating = ratingSummary.avgRating;
    const resolvedCoords = resolvePropertyCoordinates({
      latitude: prop.latitude,
      longitude: prop.longitude,
      locality: prop.locality,
      city: prop.city,
    });
    const rawIsOwnerConfigured =
      prop.listingOrigin !== 'ADMIN_CURATED' || prop.ownerClaimStatus === 'CONFIGURED';
    const softwareFeatures = rawIsOwnerConfigured
      ? computeSoftwareBadges(org ?? null)
      : {
          isSoftwarePowered: false,
          hasWhatsappAlerts: false,
          hasDigitalReceipts: false,
          hasStudentPortal: false,
        };
    const media = splitPropertyMedia(
      Array.isArray(prop.photos) ? prop.photos : [],
      uploadedMediaMeta,
      true
    );

    const extras = extrasMap.get(prop.id) ?? EMPTY_PROPERTY_PUBLIC_EXTRAS;
    const useManualAvailability =
      org?.accountTier === 'LISTING_ONLY' && extras.manualVacantBeds !== null;
    const effectiveVacantBeds = rawIsOwnerConfigured
      ? useManualAvailability
        ? extras.manualVacantBeds!
        : pricing.vacantBeds
      : 0;
    const effectiveTotalBeds = rawIsOwnerConfigured
      ? useManualAvailability
        ? 0
        : pricing.totalBeds
      : 0;
    const vacantBedsIsTenPlus =
      rawIsOwnerConfigured && useManualAvailability && extras.manualVacantBeds! >= 10;

    return res.json({
      property: {
        id: prop.id,
        name: prop.name,
        slug: prop.slug,
        address: prop.address,
        locality: prop.locality,
        city: prop.city,
        latitude: resolvedCoords.latitude,
        longitude: resolvedCoords.longitude,
        nearbyLandmarks: Array.isArray(prop.nearbyLandmarks) ? prop.nearbyLandmarks : [],
        genderType: prop.genderType,
        amenities: prop.amenities,
        photos: media.photos,
        videos: media.videos,
        rules: prop.rules,
        contactName: rawIsOwnerConfigured ? prop.contactName : 'Pending Owner Verification',
        contactPhone: rawIsOwnerConfigured ? extractIndianDialDigits(prop.contactPhone) : '',
        socialLinks: rawIsOwnerConfigured
          ? {
              instagramUrl: extras.instagramUrl || EMPTY_PROPERTY_SOCIAL_LINKS.instagramUrl,
              facebookUrl: extras.facebookUrl || EMPTY_PROPERTY_SOCIAL_LINKS.facebookUrl,
              youtubeUrl: extras.youtubeUrl || EMPTY_PROPERTY_SOCIAL_LINKS.youtubeUrl,
            }
          : { ...EMPTY_PROPERTY_SOCIAL_LINKS },
        description: prop.description,
        totalBeds: effectiveTotalBeds,
        vacantBeds: effectiveVacantBeds,
        vacantBedsIsTenPlus,
        minRent: pricing.minRent,
        maxRent: pricing.maxRent,
        roomSummary: pricing.roomSummary,
        avgRating,
        reviewCount,
        ratingSummary,
        softwareFeatures,
        listingOrigin: prop.listingOrigin,
        ownerClaimStatus: prop.ownerClaimStatus,
        isOwnerConfigured: rawIsOwnerConfigured,
        reviews: enrichedReviews,
      },
      organization: org
        ? {
            name: org.name,
            slug: org.slug,
            phone: org.phone,
            brandColor: org.brandColor,
          }
        : null,
      appUrl: (process.env.APP_URL || '').replace(/\/$/, ''),
    });
  } catch (err) {
    logServerError('public.property_details_failed', err, { req, res });
    return res.status(500).json({ error: 'Failed to load property details' });
  }
});

publicRouter.post('/properties/:slug/reviews', async (req, res) => {
  try {
    const ip = req.ip || 'unknown';
    const parsed = publicPropertyReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid rating data.' });
    }
    if (parsed.data.website.trim()) {
      return res.status(202).json({ message: 'Thank you for your feedback.' });
    }

    const [prop] = await db
      .select({
        id: schema.properties.id,
        organizationId: schema.properties.organizationId,
      })
      .from(schema.properties)
      .where(
        and(
          eq(schema.properties.slug, req.params.slug),
          eq(schema.properties.isPublic, true),
          eq(schema.properties.recordStatus, 'ACTIVE'),
          isNull(schema.properties.deletedAt)
        )
      )
      .limit(1);
    if (!prop) {
      return res.status(404).json({ error: 'Property listing not found' });
    }

    let reviewerUserId: number | null = null;
    let isVerifiedStay = false;
    try {
      const authRes = await resolveAuthUser(req);
      if (authRes && 'user' in authRes && authRes.user) {
        reviewerUserId = authRes.user.id;
        if (
          authRes.user.role === 'TENANT' &&
          authRes.user.organizationId === prop.organizationId
        ) {
          isVerifiedStay = true;
        }
      }
    } catch {
      // Anonymous public rating remains allowed under anti-spam policy
    }

    const subRatings = sanitizeSubFeatureRatings(
      parsed.data.subRatings as Record<string, unknown>
    );
    const { exactOverall, roundedRating, ratedCount } = computeOverallScaleRating(subRatings);
    if (ratedCount < 5 || roundedRating < 1) {
      return res.status(400).json({
        error: 'Please rate all required hostel categories on the 1–5 scale.',
      });
    }

    const ipHash = hashReviewSignal(ip);
    const deviceHash = hashReviewSignal(
      parsed.data.clientToken || String(req.headers['x-device-id'] || '')
    );

    const topRatedTags = RATING_FEATURES.filter((f) => {
      const val = subRatings[f.key];
      return typeof val === 'number' && val >= 4;
    })
      .sort((a, b) => (subRatings[b.key] ?? 0) - (subRatings[a.key] ?? 0))
      .slice(0, 3)
      .map((f) => `${f.shortLabel} (${subRatings[f.key]}/5)`);

    const generatedTitle =
      parsed.data.title?.trim() ||
      (topRatedTags.length > 0
        ? `Best rated: ${topRatedTags.join(', ')}`
        : `Overall ${exactOverall.toFixed(1)}/5 scale rating`);
    const generatedComment =
      parsed.data.comment?.trim() || formatSubFeatureSummaryText(subRatings);

    const now = new Date();
    const txOutcome = await db.transaction(async (tx) => {
      await acquireAdvisoryLockIfSupported(tx, `review-prop:${prop.id}`, reviewerUserId ?? (deviceHash || ipHash || 'anon'));

      const [signals, existingPrior] = await Promise.all([
        loadRecentReviewAntiSpamSignals(tx, {
          propertyId: prop.id,
          deviceHash,
          ipHash,
          reviewerUserId,
        }),
        findExistingReviewForRater(tx, {
          propertyId: prop.id,
          deviceHash,
          reviewerUserId,
        }),
      ]);

      if (existingPrior?.moderationStatus === 'HIDDEN') {
        return {
          errorStatus: 403 as const,
          code: 'REVIEW_MODERATION_BLOCKED',
          error: 'Your previous rating for this hostel was removed by moderation and cannot be resubmitted.',
        };
      }

      if (existingPrior) {
        const effectiveVerified = isVerifiedStay || existingPrior.isVerifiedStay;
        const cooldownMs = effectiveVerified
          ? 14 * 24 * 60 * 60 * 1000
          : 24 * 60 * 60 * 1000;
        if (now.getTime() - existingPrior.lastRatedAt.getTime() < cooldownMs) {
          return {
            errorStatus: 429 as const,
            code: 'DEVICE_COOLDOWN_24H',
            error: effectiveVerified
              ? 'You already rated your stay within the last 14 days. You can update your rating after 14 days.'
              : 'You already submitted a rating for this hostel recently. To keep ratings fair, please wait 24 hours before updating it.',
          };
        }
      }

      const decision = evaluateAntiSpamDecision({
        isVerifiedStay,
        exactOverall,
        subRatings,
        recentLowUnverifiedIn6h: signals.recentLowUnverifiedIn6h,
        recentTotalUnverifiedIn2h: signals.recentTotalUnverifiedIn2h,
        sameDeviceRecentCount24h: isVerifiedStay
          ? signals.isWithinVerifiedCooldown14d
            ? 1
            : 0
          : signals.sameDeviceRecentCount24h,
        sameIpLowRecentCount24h: signals.sameIpLowRecentCount24h,
        sameIpTotalRecentCount24h: signals.sameIpTotalRecentCount24h,
      });

      if (decision.action === 'COOLDOWN') {
        return {
          errorStatus: decision.status,
          code: decision.reason,
          error:
            isVerifiedStay && signals.isWithinVerifiedCooldown14d
              ? 'You already rated your stay within the last 14 days. You can update your rating after 14 days.'
              : decision.message,
        };
      }

      const effectiveVerifiedOnWrite = Boolean(isVerifiedStay || existingPrior?.isVerifiedStay);
      if (existingPrior) {
        const [updatedRow] = await tx
          .update(schema.propertyReviews)
          .set({
            ...(reviewerUserId != null ? { reviewerUserId } : {}),
            reviewerName: parsed.data.reviewerName,
            stayDurationLabel:
              parsed.data.stayDurationLabel ||
              (effectiveVerifiedOnWrite ? 'Verified Resident' : 'Visitor / Student'),
            rating: roundedRating,
            title: generatedTitle.slice(0, 120),
            comment: generatedComment.slice(0, 800),
            isVerifiedStay: effectiveVerifiedOnWrite,
            moderationStatus: decision.moderationStatus,
            updatedAt: now,
          })
          .where(eq(schema.propertyReviews.id, existingPrior.id))
          .returning({
            id: schema.propertyReviews.id,
            reviewerName: schema.propertyReviews.reviewerName,
            stayDurationLabel: schema.propertyReviews.stayDurationLabel,
            rating: schema.propertyReviews.rating,
            title: schema.propertyReviews.title,
            comment: schema.propertyReviews.comment,
            isVerifiedStay: schema.propertyReviews.isVerifiedStay,
            createdAt: schema.propertyReviews.createdAt,
          });

        if (updatedRow) {
          await recordPropertyReviewMetaTx(tx, {
            organizationId: prop.organizationId,
            reviewId: updatedRow.id,
            propertyId: prop.id,
            actorUserId: reviewerUserId,
            actorName: parsed.data.reviewerName,
            subRatings,
            exactOverall,
            trustWeight: decision.trustWeight,
            ipHash,
            deviceHash,
            anomalyReason: decision.reason,
          });
        }
        return { saved: updatedRow, decision, isUpdate: true };
      }

      const [inserted] = await tx
        .insert(schema.propertyReviews)
        .values({
          organizationId: prop.organizationId,
          propertyId: prop.id,
          reviewerUserId,
          reviewerName: parsed.data.reviewerName,
          stayDurationLabel:
            parsed.data.stayDurationLabel ||
            (isVerifiedStay ? 'Verified Resident' : 'Visitor / Student'),
          rating: roundedRating,
          title: generatedTitle.slice(0, 120),
          comment: generatedComment.slice(0, 800),
          isVerifiedStay,
          moderationStatus: decision.moderationStatus,
        })
        .returning({
          id: schema.propertyReviews.id,
          reviewerName: schema.propertyReviews.reviewerName,
          stayDurationLabel: schema.propertyReviews.stayDurationLabel,
          rating: schema.propertyReviews.rating,
          title: schema.propertyReviews.title,
          comment: schema.propertyReviews.comment,
          isVerifiedStay: schema.propertyReviews.isVerifiedStay,
          createdAt: schema.propertyReviews.createdAt,
        });

      if (inserted) {
        await recordPropertyReviewMetaTx(tx, {
          organizationId: prop.organizationId,
          reviewId: inserted.id,
          propertyId: prop.id,
          actorUserId: reviewerUserId,
          actorName: parsed.data.reviewerName,
          subRatings,
          exactOverall,
          trustWeight: decision.trustWeight,
          ipHash,
          deviceHash,
          anomalyReason: decision.reason,
        });
      }
      return { saved: inserted, decision, isUpdate: false };
    });

    if ('errorStatus' in txOutcome && txOutcome.errorStatus) {
      return res.status(txOutcome.errorStatus).json({
        code: txOutcome.code,
        error: txOutcome.error,
      });
    }
    const { saved, decision, isUpdate } = txOutcome;

    const approvedReviews = await db
      .select({
        id: schema.propertyReviews.id,
        rating: schema.propertyReviews.rating,
        isVerifiedStay: schema.propertyReviews.isVerifiedStay,
      })
      .from(schema.propertyReviews)
      .where(
        and(
          eq(schema.propertyReviews.propertyId, prop.id),
          eq(schema.propertyReviews.moderationStatus, 'APPROVED')
        )
      )
      .limit(200);

    const metaMap =
      approvedReviews.length > 0
        ? await loadPropertyReviewMetaMap(
            db,
            approvedReviews.map((r) => r.id)
          )
        : new Map();

    const ratingSummary = computeHostelRatingAggregate(
      approvedReviews.map((r) => {
        const meta = metaMap.get(r.id);
        return {
          rating: r.rating,
          isVerifiedStay: r.isVerifiedStay,
          subRatings: meta?.subRatings,
          exactOverall: meta?.exactOverall,
          trustWeight: meta?.trustWeight,
        };
      })
    );

    const heldForVerification = decision.action === 'HOLD_SPIKE';
    const responseMessage = heldForVerification
      ? decision.message
      : isUpdate
        ? 'Your existing rating has been updated! Each person keeps one active score per hostel.'
        : decision.message;

    return res.status(heldForVerification ? 202 : isUpdate ? 200 : 201).json({
      review: {
        ...saved,
        subRatings,
        exactOverall,
      },
      updated: isUpdate,
      moderationStatus: decision.moderationStatus,
      heldForVerification,
      ratingSummary,
      message: responseMessage,
    });
  } catch (err) {
    logServerError('public.property_review_create_failed', err, { req, res });
    return res.status(500).json({ error: 'Could not save rating right now.' });
  }
});

publicRouter.post('/enquiries', async (req, res) => {
  try {
    await ensureSeeded();
    const ip = req.ip || 'unknown';
    if (!(await checkRateLimit(`enquiry:${ip}`, 10, 15 * 60 * 1000))) {
      return res.status(429).json({ error: 'Too many enquiries submitted. Please try again shortly.' });
    }

    const parsed = publicEnquirySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid enquiry data' });
    }
    const { key: idempotencyKey, invalid: invalidIdempotencyKey } = extractRequestIdempotencyKey(
      req,
      parsed.data.idempotencyKey
    );
    if (invalidIdempotencyKey) {
      return res.status(400).json({ error: 'Idempotency-Key must be between 8 and 128 characters.' });
    }

    const demoEnabled = isDemoModeEnabled();
    const [candidate] = await db
      .select({
        property: schema.properties,
        organizationSlug: schema.organizations.slug,
      })
      .from(schema.properties)
      .innerJoin(schema.organizations, eq(schema.organizations.id, schema.properties.organizationId))
      .where(and(eq(schema.properties.id, parsed.data.propertyId), eq(schema.properties.recordStatus, 'ACTIVE'), isNull(schema.properties.deletedAt)))
      .limit(1);

    if (
      !candidate ||
      !isPublicEnquiryEligible(
        candidate.property,
        candidate.organizationSlug,
        demoEnabled,
        PLATFORM_ORG_SLUG
      )
    ) {
      return res.status(404).json({ error: 'Selected property was not found' });
    }
    const prop = candidate.property;

    const digits = (parsed.data.phone || '').replace(/\D/g, '');
    const normalizedPhone =
      digits.length === 12 && digits.startsWith('91')
        ? digits.slice(2)
        : digits.length >= 10
          ? digits.slice(-10)
          : '';

    const enquiryOutcome = await db.transaction(async (tx) => {
      await acquireAdvisoryLockIfSupported(tx, `enquiry:${prop.id}`, normalizedPhone || idempotencyKey || 'anon');

      if (idempotencyKey) {
        const [replay] = await tx
          .select()
          .from(schema.enquiries)
          .where(
            and(
              eq(schema.enquiries.organizationId, prop.organizationId),
              eq(schema.enquiries.idempotencyKey, idempotencyKey)
            )
          )
          .limit(1);
        if (replay) return { enquiry: replay, duplicate: true as const };
      }

      const activePropEnquiries = await tx
        .select()
        .from(schema.enquiries)
        .where(
          and(
            eq(schema.enquiries.propertyId, prop.id),
            inArray(schema.enquiries.status, ['NEW_ENQUIRY', 'CONTACTED', 'APPROVED'])
          )
        );
      const normEnqName = normalizeComparableText(parsed.data.name);
      const normEnqEmail = parsed.data.email ? parsed.data.email.trim().toLowerCase() : '';
      const recentActive = activePropEnquiries.find((enq) => {
        const enqPhone = normalizePhone10(enq.phone);
        if (normalizedPhone && enqPhone === normalizedPhone) {
          return true;
        }
        if (
          normEnqEmail &&
          enq.email?.trim().toLowerCase() === normEnqEmail &&
          normalizeComparableText(enq.name) === normEnqName
        ) {
          return true;
        }
        return false;
      });
      if (recentActive) {
        return { duplicateActive: recentActive };
      }

      const [inserted] = await tx
        .insert(schema.enquiries)
        .values({
          organizationId: prop.organizationId,
          propertyId: prop.id,
          name: parsed.data.name,
          phone: normalizedPhone || null,
          email: parsed.data.email ? parsed.data.email.trim().toLowerCase() : null,
          preferredRoomType: parsed.data.preferredRoomType,
          moveInDate: parsed.data.moveInDate || null,
          message: parsed.data.message,
          idempotencyKey,
          status: 'NEW_ENQUIRY',
          source: 'PUBLIC_LISTING',
        })
        .returning();
      return { enquiry: inserted, duplicate: false as const };
    });

    if ('duplicateActive' in enquiryOutcome && enquiryOutcome.duplicateActive) {
      return res.status(409).json(
        buildConflictPayload({
          error: 'You already submitted an active enquiry for this hostel within the last 24 hours. The manager will contact you shortly.',
          code: 'DUPLICATE_ENQUIRY',
          conflictRecord: {
            entityType: 'ENQUIRY',
            id: enquiryOutcome.duplicateActive.id,
            label: `${prop.name} enquiry`,
            status: enquiryOutcome.duplicateActive.status,
          },
        })
      );
    }

    return res.status(enquiryOutcome.duplicate ? 200 : 201).json({
      enquiry: { id: enquiryOutcome.enquiry.id, status: enquiryOutcome.enquiry.status },
      idempotentReplay: enquiryOutcome.duplicate,
      message: 'Enquiry received! Our property manager will reach out on WhatsApp/call shortly.',
    });
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return res.status(409).json(
        buildConflictPayload({ error: 'Enquiry was already submitted.', code: 'DUPLICATE_ENQUIRY' })
      );
    }
    logServerError('public.enquiries_failed', err, { req, res });
    return res.status(500).json({ error: 'Failed to submit enquiry' });
  }
});

publicRouter.post('/properties/:slug/claim', async (req, res) => {
  try {
    await ensureSeeded();
    const ip = req.ip || 'unknown';
    if (!(await checkRateLimit(`property-claim:${ip}:${req.params.slug}`, 4, 60 * 60 * 1000))) {
      return res.status(429).json({ error: 'Too many handover requests. Please try again later.' });
    }

    const parsed = publicHostelClaimRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid claim details.' });
    }
    if (parsed.data.website.trim()) {
      return res.status(202).json({ message: 'Handover request submitted for verification.' });
    }
    const { key: idempotencyKey, invalid: invalidIdempotencyKey } = extractRequestIdempotencyKey(
      req,
      parsed.data.idempotencyKey
    );
    if (invalidIdempotencyKey) {
      return res.status(400).json({ error: 'Idempotency-Key must be between 8 and 128 characters.' });
    }

    const emailCheck = await validateEmailForAccountFlow(parsed.data.claimantEmail);
    if (!emailCheck.ok) {
      return res.status(400).json({ code: emailCheck.code, error: emailCheck.error });
    }

    const phone10 = parsed.data.claimantPhone.replace(/\D/g, '').slice(-10);
    const claimResult = await db.transaction(async (tx) => {
      const [prop] = await tx
        .select()
        .from(schema.properties)
        .where(
          and(
            eq(schema.properties.slug, req.params.slug),
            eq(schema.properties.isPublic, true),
            eq(schema.properties.recordStatus, 'ACTIVE'),
            isNull(schema.properties.deletedAt)
          )
        )
        .for('update')
        .limit(1);

      if (!prop) return { kind: 'NOT_FOUND' as const };
      if (prop.ownerClaimStatus !== 'UNCLAIMED') return { kind: 'ALREADY_CLAIMED' as const };

      if (idempotencyKey) {
        const [replayClaim] = await tx
          .select()
          .from(schema.hostelClaimRequests)
          .where(
            and(
              eq(schema.hostelClaimRequests.propertyId, prop.id),
              eq(schema.hostelClaimRequests.idempotencyKey, idempotencyKey)
            )
          )
          .limit(1);
        if (replayClaim) return { kind: 'REPLAY' as const, claim: replayClaim };
      }

      const pendingClaims = await tx
        .select()
        .from(schema.hostelClaimRequests)
        .where(
          and(
            eq(schema.hostelClaimRequests.propertyId, prop.id),
            inArray(schema.hostelClaimRequests.status, ['PENDING', 'INVITATION_SENT'])
          )
        );
      const existingClaim = pendingClaims.find(
        (c) =>
          c.claimantEmail === emailCheck.normalizedEmail ||
          (phone10.length >= 10 && normalizePhone10(c.claimantPhone) === phone10) ||
          (normalizeComparableText(c.claimantName) === normalizeComparableText(parsed.data.claimantName) &&
            normalizePhone10(c.claimantPhone) === phone10)
      );
      if (existingClaim) {
        return { kind: 'DUPLICATE' as const, claim: existingClaim };
      }

      const [created] = await tx
        .insert(schema.hostelClaimRequests)
        .values({
          propertyId: prop.id,
          organizationId: prop.organizationId,
          claimantName: parsed.data.claimantName,
          claimantEmail: emailCheck.normalizedEmail,
          claimantPhone: phone10,
          requestedAccountTier: parsed.data.requestedAccountTier,
          verificationNote: parsed.data.verificationNote,
          idempotencyKey,
          status: 'PENDING',
        })
        .returning();
      return { kind: 'CREATED' as const, claim: created };
    });

    if (claimResult.kind === 'NOT_FOUND') {
      return res.status(404).json({ error: 'Hostel listing not found.' });
    }
    if (claimResult.kind === 'ALREADY_CLAIMED') {
      return res.status(409).json(
        buildConflictPayload({
          error: 'This hostel already has an active owner account. Sign in or contact support.',
          code: 'HOSTEL_ALREADY_CLAIMED',
        })
      );
    }
    if (claimResult.kind === 'DUPLICATE') {
      return res.status(409).json(
        buildConflictPayload({
          error: 'A verification request for this email is already pending for this hostel.',
          code: 'DUPLICATE_CLAIM_REQUEST',
          conflictRecord: {
            entityType: 'CLAIM_REQUEST',
            id: claimResult.claim.id,
            label: claimResult.claim.claimantEmail,
            status: claimResult.claim.status,
          },
        })
      );
    }

    return res.status(claimResult.kind === 'REPLAY' ? 200 : 201).json({
      claimRequest: { id: claimResult.claim.id, status: claimResult.claim.status },
      idempotentReplay: claimResult.kind === 'REPLAY',
      message:
        'Handover request received! Our admin team will verify your details and email your hostel activation link.',
    });
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      return res.status(409).json(
        buildConflictPayload({
          error: 'A handover claim request for this hostel and email is already pending.',
          code: 'DUPLICATE_CLAIM_REQUEST',
        })
      );
    }
    logServerError('public.property_claim_failed', err, { req, res });
    return res.status(500).json({ error: 'Could not submit handover request right now.' });
  }
});

publicRouter.get('/receipt-confirm/:token', async (req, res) => {
  try {
    const rawToken = String(req.params.token || '').trim();
    if (rawToken.length < 16 || rawToken.length > 128) {
      return res.status(404).json({ error: 'Confirmation link is invalid or expired.' });
    }
    const tokenHash = hashPaymentConfirmationToken(rawToken);
    const now = new Date();

    const [payment] = await db
      .select()
      .from(schema.payments)
      .where(
        and(
          eq(schema.payments.confirmationTokenHash, tokenHash),
          gt(schema.payments.confirmationTokenExpiresAt, now)
        )
      )
      .limit(1);

    if (!payment || payment.approvalStatus !== 'APPROVED' || payment.source === 'REVERSAL') {
      return res.status(404).json({ error: 'Confirmation link is invalid, already used, or expired.' });
    }

    const [[invoice], [tenant]] = await Promise.all([
      db.select().from(schema.invoices).where(eq(schema.invoices.id, payment.invoiceId)).limit(1),
      db
        .select({ name: schema.tenants.name })
        .from(schema.tenants)
        .where(eq(schema.tenants.id, payment.tenantId))
        .limit(1),
    ]);
    const [prop] = invoice
      ? await db
          .select({ name: schema.properties.name })
          .from(schema.properties)
          .where(eq(schema.properties.id, invoice.propertyId))
          .limit(1)
      : [];

    const firstName = String(tenant?.name || 'Resident').trim().split(/\s+/)[0] || 'Resident';
    return res.json({
      paymentId: payment.id,
      hostelName: prop?.name || 'Hostel',
      studentFirstName: firstName,
      amount: payment.amount,
      method: payment.method,
      paidAt: payment.paidAt,
      invoiceNumber: invoice?.invoiceNumber || `RCPT-${payment.id}`,
      periodLabel: invoice ? formatMonthYear(invoice.periodMonth, invoice.periodYear) : '',
      studentConfirmationStatus: payment.studentConfirmationStatus,
      studentDisputeReason: payment.studentDisputeReason,
    });
  } catch (err) {
    logServerError('public.receipt_confirm_lookup_failed', err, { req, res });
    return res.status(500).json({ error: 'Could not load payment confirmation details.' });
  }
});

publicRouter.post('/receipt-confirm/:token', async (req, res) => {
  try {
    const rawToken = String(req.params.token || '').trim();
    if (rawToken.length < 16 || rawToken.length > 128) {
      return res.status(404).json({ error: 'Confirmation link is invalid or expired.' });
    }
    const parsed = publicReceiptConfirmActionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid confirmation action' });
    }

    const tokenHash = hashPaymentConfirmationToken(rawToken);
    const now = new Date();

    const updated = await db.transaction(async (tx) => {
      const [payment] = await tx
        .select()
        .from(schema.payments)
        .where(
          and(
            eq(schema.payments.confirmationTokenHash, tokenHash),
            gt(schema.payments.confirmationTokenExpiresAt, now)
          )
        )
        .for('update')
        .limit(1);

      if (!payment || payment.approvalStatus !== 'APPROVED' || payment.source === 'REVERSAL') {
        return null;
      }

      const [invoice] = await tx
        .select()
        .from(schema.invoices)
        .where(eq(schema.invoices.id, payment.invoiceId))
        .limit(1);
      const [tenant] = await tx
        .select({ id: schema.tenants.id, name: schema.tenants.name, propertyId: schema.tenants.propertyId })
        .from(schema.tenants)
        .where(eq(schema.tenants.id, payment.tenantId))
        .limit(1);

      if (parsed.data.action === 'CONFIRM') {
        const [saved] = await tx
          .update(schema.payments)
          .set({
            studentConfirmationStatus: 'CONFIRMED',
            studentConfirmedAt: now,
            studentConfirmationMethod: 'WHATSAPP_LINK',
            confirmationTokenHash: null,
            confirmationTokenExpiresAt: null,
            updatedAt: now,
          })
          .where(eq(schema.payments.id, payment.id))
          .returning();

        await recordAuditTx(tx, {
          organizationId: payment.organizationId,
          propertyId: invoice?.propertyId ?? tenant?.propertyId ?? null,
          actorUserId: null,
          actorName: tenant?.name || 'Resident',
          actorRole: 'TENANT',
          action: 'PAYMENT_WHATSAPP_CONFIRMED',
          module: 'PAYMENT',
          eventCategory: 'FINANCIAL',
          entityType: 'PAYMENT',
          entityId: saved.id,
          idempotencyKey: `wa-link-confirm:${saved.id}`,
          metadata: { invoiceId: payment.invoiceId, amount: payment.amount, method: 'WHATSAPP_LINK' },
        });
        return { saved, invoice, tenant, action: 'CONFIRM' as const };
      }

      const reason = parsed.data.reason!.trim();
      const [saved] = await tx
        .update(schema.payments)
        .set({
          studentConfirmationStatus: 'DISPUTED',
          studentDisputeReason: reason,
          studentDisputedAt: now,
          confirmationTokenHash: null,
          confirmationTokenExpiresAt: null,
          updatedAt: now,
        })
        .where(eq(schema.payments.id, payment.id))
        .returning();

      await recordAuditTx(tx, {
        organizationId: payment.organizationId,
        propertyId: invoice?.propertyId ?? tenant?.propertyId ?? null,
        actorUserId: null,
        actorName: tenant?.name || 'Resident',
        actorRole: 'TENANT',
        action: 'PAYMENT_WHATSAPP_DISPUTED',
        module: 'PAYMENT',
        eventCategory: 'FINANCIAL',
        entityType: 'PAYMENT',
        entityId: saved.id,
        idempotencyKey: `wa-link-dispute:${saved.id}:${now.getTime()}`,
        metadata: { invoiceId: payment.invoiceId, amount: payment.amount, reason },
      });
      return { saved, invoice, tenant, action: 'DISPUTE' as const, reason };
    });

    if (!updated) {
      return res.status(404).json({ error: 'Confirmation link is invalid, already used, or expired.' });
    }

    if (updated.action === 'DISPUTE') {
      const owners = await db
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(
          and(
            eq(schema.users.organizationId, updated.saved.organizationId),
            eq(schema.users.role, 'OWNER'),
            eq(schema.users.isActive, true)
          )
        )
        .limit(10);
      for (const owner of owners) {
        await enqueueOutboxNotificationSafe({
          organizationId: updated.saved.organizationId,
          propertyId: updated.invoice?.propertyId ?? updated.tenant?.propertyId ?? null,
          userId: owner.id,
          invoiceId: updated.saved.invoiceId,
          channel: 'IN_APP',
          notificationType: 'PAYMENT_RECEIPT',
          idempotencyKey: `wa-pay-dispute:${updated.saved.id}:owner:${owner.id}:in_app`,
          payloadJson: {
            noticeKind: 'DISPUTED',
            subject: `Payment mismatch flagged by ${updated.tenant?.name || 'Resident'}`,
            body: `${updated.tenant?.name || 'Resident'} reported a mismatch on ₹${updated.saved.amount.toLocaleString('en-IN')}: "${updated.reason}"`,
            linkUrl: '/dashboard/billing?filter=disputed',
          },
        });
      }
    }

    return res.json({
      ok: true,
      studentConfirmationStatus: updated.saved.studentConfirmationStatus,
      message:
        updated.action === 'CONFIRM'
          ? 'Thank you! Your rent payment confirmation is saved.'
          : 'Mismatch reported. Your hostel owner has been alerted.',
    });
  } catch (err) {
    logServerError('public.receipt_confirm_submit_failed', err, { req, res });
    return res.status(500).json({ error: 'Could not save confirmation right now.' });
  }
});

export interface PublicSelfRegistrationDeps {
  database?: typeof db;
  checkRateLimitFn?: typeof checkRateLimit;
  verifyFirebaseToken?: (
    idToken: string
  ) => Promise<{ uid: string; email?: string; email_verified?: boolean }>;
  isGoogleAuthAvailable?: () => boolean;
}

export function createPublicSelfRegistrationHandlers(deps: PublicSelfRegistrationDeps = {}) {
  const database = deps.database ?? db;
  const rateLimitFn = deps.checkRateLimitFn ?? checkRateLimit;
  const verifyIdTokenFn =
    deps.verifyFirebaseToken ??
    (async (idToken: string) => {
      if (!adminAuth) {
        throw new Error('GOOGLE_AUTH_UNAVAILABLE');
      }
      return adminAuth.verifyIdToken(idToken, true);
    });
  const hasGoogleAuth = deps.isGoogleAuthAvailable ?? (() => Boolean(adminAuth));

  const loadSelfRegPropertyBySlug = async (slug: string) => {
    const cleanSlug = slug.trim().toLowerCase();
    if (!cleanSlug) return null;
    const [prop] = await database
      .select()
      .from(schema.properties)
      .where(
        and(
          eq(schema.properties.slug, cleanSlug),
          eq(schema.properties.recordStatus, 'ACTIVE'),
          isNull(schema.properties.deletedAt)
        )
      )
      .limit(1);
    return prop ?? null;
  };

  const buildRegistrationStatusResponse = async (
    prop: typeof schema.properties.$inferSelect,
    reg: typeof schema.pendingRegistrations.$inferSelect
  ) => {
    let roomNumber: string | null = null;
    let bedLabel: string | null = null;
    let displayName = reg.name;
    let displayPhone = reg.phone;
    let displayEmail = reg.email ?? reg.googleEmail ?? null;
    let displayCollege = reg.collegeOrWorkplace || '';

    if (reg.status === 'APPROVED' && reg.approvedTenantId) {
      const [tenant] = await database
        .select()
        .from(schema.tenants)
        .where(eq(schema.tenants.id, reg.approvedTenantId))
        .limit(1);
      if (tenant && !tenant.deletedAt && tenant.status !== 'LEFT') {
        displayName = tenant.name;
        displayPhone = tenant.phone || reg.phone;
        displayEmail = tenant.email ?? displayEmail;
        displayCollege = tenant.companyOrCollege || displayCollege;
        if (tenant.bedId) {
          const [bedRow] = await database
            .select({ bedLabel: schema.beds.bedLabel, roomId: schema.beds.roomId })
            .from(schema.beds)
            .where(eq(schema.beds.id, tenant.bedId))
            .limit(1);
          if (bedRow) {
            bedLabel = bedRow.bedLabel;
            const [roomRow] = await database
              .select({ roomNumber: schema.rooms.roomNumber })
              .from(schema.rooms)
              .where(eq(schema.rooms.id, bedRow.roomId))
              .limit(1);
            roomNumber = roomRow?.roomNumber ?? null;
          }
        }
      }
    }

    if (!roomNumber && reg.roomId) {
      const [roomRow] = await database
        .select({ roomNumber: schema.rooms.roomNumber })
        .from(schema.rooms)
        .where(eq(schema.rooms.id, reg.roomId))
        .limit(1);
      roomNumber = roomRow?.roomNumber ?? null;
    }

    return {
      status: reg.status as 'PENDING' | 'APPROVED' | 'REJECTED',
      rejectionReason: reg.rejectionReason || null,
      ownerContact: {
        name: prop.contactName,
        phone: prop.contactPhone,
      },
      registration: {
        id: reg.id,
        name: displayName,
        phone: displayPhone,
        email: displayEmail,
        collegeOrWorkplace: displayCollege,
        roomId: reg.roomId,
        roomNumber,
        bedLabel,
        joiningMonth: reg.joiningMonth,
        loginType: reg.googleUid ? ('GOOGLE' as const) : ('PASSWORD' as const),
        createdAt: reg.createdAt,
        reviewedAt: reg.reviewedAt,
      },
    };
  };

  const getMetaHandler = async (req: import('express').Request, res: import('express').Response) => {
    try {
      const prop = await loadSelfRegPropertyBySlug(req.params.slug || '');
      if (!prop) {
        return res.status(404).json({ error: 'Hostel link not found.' });
      }
      return res.json({
        propertyName: prop.name,
        city: prop.city,
        locality: prop.locality,
        selfRegistrationEnabled: prop.selfRegistrationEnabled,
      });
    } catch (err) {
      logServerError('public.join_meta_failed', err, { req, res });
      return res.status(500).json({ error: 'Could not load hostel registration page.' });
    }
  };

  const verifyHandler = async (req: import('express').Request, res: import('express').Response) => {
    try {
      const ip = req.ip || 'unknown';
      const slug = (req.params.slug || '').trim().toLowerCase();
      if (!(await rateLimitFn(`join-verify:${ip}:${slug}`, 15, 15 * 60 * 1000))) {
        return res.status(429).json({ error: 'Too many join code attempts. Please wait a few minutes.' });
      }

      const parsed = verifyJoinCodeSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter the 4-digit Join Code.' });
      }

      const prop = await loadSelfRegPropertyBySlug(slug);
      if (!prop || !prop.selfRegistrationEnabled || !prop.joinCode) {
        return res.status(404).json({ error: 'Self-registration is currently turned off for this hostel.' });
      }
      if (prop.joinCode !== parsed.data.joinCode) {
        return res.status(400).json({ error: 'Incorrect 4-digit Hostel Join Code. Ask your hostel owner for the latest code.' });
      }

      const [propFloors, propRooms] = await Promise.all([
        database
          .select()
          .from(schema.floors)
          .where(eq(schema.floors.propertyId, prop.id))
          .orderBy(asc(schema.floors.floorNumber)),
        database
          .select()
          .from(schema.rooms)
          .where(eq(schema.rooms.propertyId, prop.id)),
      ]);
      const floorNumberById = new Map(propFloors.map((f) => [f.id, f.floorNumber]));
      const rentableRooms = propRooms
        .filter((r) => r.roomCategory !== 'MANAGEMENT')
        .map((r) => ({
          id: r.id,
          roomNumber: r.roomNumber,
          floorNumber: floorNumberById.get(r.floorId) ?? 1,
          roomType: r.roomType,
          isAc: r.isAc,
        }))
        .sort(
          (a, b) =>
            a.floorNumber - b.floorNumber ||
            a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true })
        );

      return res.json({
        propertyId: prop.id,
        propertyName: prop.name,
        city: prop.city,
        locality: prop.locality,
        googleAuthEnabled: hasGoogleAuth(),
        ownerContact: {
          name: prop.contactName,
          phone: prop.contactPhone,
        },
        rooms: rentableRooms,
      });
    } catch (err) {
      logServerError('public.join_verify_failed', err, { req, res });
      return res.status(500).json({ error: 'Could not verify hostel join code.' });
    }
  };

  const statusHandler = async (req: import('express').Request, res: import('express').Response) => {
    try {
      const ip = req.ip || 'unknown';
      const slug = (req.params.slug || '').trim().toLowerCase();
      if (!(await rateLimitFn(`join-status:${ip}:${slug}`, 25, 15 * 60 * 1000))) {
        return res.status(429).json({ error: 'Too many status checks. Please wait a moment.' });
      }

      const parsed = publicJoinStatusCheckSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter your mobile number or Google login.' });
      }

      const prop = await loadSelfRegPropertyBySlug(slug);
      if (!prop || !prop.selfRegistrationEnabled || !prop.joinCode) {
        return res.status(404).json({ error: 'Self-registration is currently unavailable for this hostel.' });
      }
      if (prop.joinCode !== parsed.data.joinCode) {
        return res.status(400).json({ error: 'Incorrect 4-digit Hostel Join Code.' });
      }

      let googleUid: string | null = null;
      let googleEmail: string | null = null;
      if (parsed.data.firebaseIdToken) {
        try {
          const decoded = await verifyIdTokenFn(parsed.data.firebaseIdToken);
          if (decoded.email_verified !== true || !decoded.uid) {
            return res.status(400).json({ error: 'Google account email must be verified.' });
          }
          googleUid = decoded.uid;
          googleEmail = decoded.email?.trim().toLowerCase() || null;
        } catch {
          return res.status(400).json({
            code: 'GOOGLE_SIGNIN_FAILED',
            error: 'Something wrong with Google Sign-In. Try checking with your mobile number instead.',
          });
        }
      }

      const cleanPhone = normalizePhone10(parsed.data.phone || '');
      const matchingRegs = await database
        .select()
        .from(schema.pendingRegistrations)
        .where(
          and(
            eq(schema.pendingRegistrations.propertyId, prop.id),
            googleUid
              ? cleanPhone.length === 10
                ? or(
                    eq(schema.pendingRegistrations.googleUid, googleUid),
                    eq(schema.pendingRegistrations.phone, cleanPhone)
                  )
                : eq(schema.pendingRegistrations.googleUid, googleUid)
              : eq(schema.pendingRegistrations.phone, cleanPhone)
          )
        )
        .orderBy(desc(schema.pendingRegistrations.createdAt))
        .limit(5);

      const latest =
        matchingRegs.find((r) => r.status === 'PENDING') ?? matchingRegs[0];
      if (!latest) {
        return res.json({
          status: 'NOT_FOUND',
          message: 'No registration found for those details yet.',
        });
      }

      const payload = await buildRegistrationStatusResponse(prop, latest);
      const message =
        payload.status === 'PENDING'
          ? 'Your registration has not been verified by the hostel owner yet. Please contact your hostel owner.'
          : payload.status === 'REJECTED'
            ? `Your registration was declined${payload.rejectionReason ? `: ${payload.rejectionReason}` : '.'}`
            : 'Your registration is approved and your portal account is active.';

      return res.json({ ...payload, message });
    } catch (err) {
      logServerError('public.join_status_failed', err, { req, res });
      return res.status(500).json({ error: 'Could not check registration status.' });
    }
  };

  const submitHandler = async (req: import('express').Request, res: import('express').Response) => {
    try {
      const ip = req.ip || 'unknown';
      const slug = (req.params.slug || '').trim().toLowerCase();
      if (!(await rateLimitFn(`join-submit:${ip}:${slug}`, 20, 15 * 60 * 1000))) {
        return res.status(429).json({ error: 'Too many registration submissions. Please wait a few minutes.' });
      }

      const parsed = publicSelfRegistrationSubmitSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration details' });
      }

      const d = parsed.data;
      const allowResubmit = req.body?.resubmit === true;
      const prop = await loadSelfRegPropertyBySlug(slug);
      if (!prop || !prop.selfRegistrationEnabled || !prop.joinCode) {
        return res.status(404).json({ error: 'Self-registration is currently turned off for this hostel.' });
      }
      if (prop.joinCode !== d.joinCode) {
        return res.status(400).json({ error: 'Incorrect 4-digit Hostel Join Code.' });
      }

      const cleanPhone = normalizePhone10(d.phone);
      if (cleanPhone.length !== 10) {
        return res.status(400).json({ error: 'Enter a valid 10-digit Indian mobile number.' });
      }

      let passwordHash: string | null = null;
      let googleUid: string | null = null;
      let googleEmail: string | null = null;

      if (d.firebaseIdToken) {
        try {
          const decoded = await verifyIdTokenFn(d.firebaseIdToken);
          if (decoded.email_verified !== true || !decoded.uid) {
            return res.status(400).json({ error: 'Please use a verified Google account.' });
          }
          googleUid = decoded.uid;
          googleEmail = decoded.email?.trim().toLowerCase() || null;
        } catch {
          return res.status(400).json({
            code: 'GOOGLE_SIGNIN_FAILED',
            error: 'Something wrong with Google Sign-In. Please try Password instead.',
          });
        }
      } else {
        const pwCheck = validateNewPassword(
          d.password,
          { name: d.name, phone: cleanPhone, email: d.email?.trim() || undefined },
          'Password'
        );
        if (!pwCheck.valid) {
          return res.status(400).json({ error: pwCheck.message || 'Password does not meet requirements.' });
        }
        passwordHash = hashPassword(d.password);
      }

      const emailLower = (d.email?.trim().toLowerCase() || googleEmail || null);
      const normName = normalizeComparableText(d.name);

      const [room] = await database
        .select()
        .from(schema.rooms)
        .where(and(eq(schema.rooms.id, d.roomId), eq(schema.rooms.propertyId, prop.id)))
        .limit(1);
      if (!room || room.roomCategory === 'MANAGEMENT') {
        return res.status(400).json({ error: 'Please select a valid resident room in this hostel.' });
      }

      const txOutcome = await database.transaction(async (tx) => {
        await acquireAdvisoryLockIfSupported(tx, `join-submit:${prop.id}`, cleanPhone);
        await acquireAdvisoryLockIfSupported(tx, `join-submit-org:${prop.organizationId}`, `${normName}:${cleanPhone}`);

        // Check existing registrations across this organization so same name+phone or same hostel phone cannot duplicate
        const orgRegs = await tx
          .select()
          .from(schema.pendingRegistrations)
          .where(eq(schema.pendingRegistrations.organizationId, prop.organizationId))
          .orderBy(desc(schema.pendingRegistrations.createdAt));

        const propRegs = orgRegs.filter((r) => {
          if (r.propertyId !== prop.id) return false;
          const rPhone = normalizePhone10(r.phone);
          const samePhone = rPhone === cleanPhone;
          const sameGoogle = Boolean(googleUid && r.googleUid === googleUid);
          const sameEmail = Boolean(emailLower && r.email?.trim().toLowerCase() === emailLower);
          const sameNamePhone =
            normalizeComparableText(r.name) === normName && samePhone;
          return samePhone || sameGoogle || sameEmail || sameNamePhone;
        });

        const pendingMatch = propRegs.find((r) => r.status === 'PENDING');
        if (pendingMatch) {
          return { kind: 'PENDING' as const, reg: pendingMatch };
        }

        const otherHostelPending = orgRegs.find(
          (r) =>
            r.propertyId !== prop.id &&
            r.status === 'PENDING' &&
            normalizeComparableText(r.name) === normName &&
            normalizePhone10(r.phone) === cleanPhone
        );
        if (otherHostelPending) {
          return { kind: 'DUP_ORG_PENDING' as const, reg: otherHostelPending };
        }

        const approvedMatch = propRegs.find((r) => r.status === 'APPROVED');
        if (approvedMatch) {
          return { kind: 'APPROVED_CHECK' as const, reg: approvedMatch };
        }

        const rejectedMatch = propRegs.find((r) => r.status === 'REJECTED');
        if (rejectedMatch) {
          if (!allowResubmit) {
            return { kind: 'REJECTED' as const, reg: rejectedMatch };
          }
          const isUnchanged =
            normalizeComparableText(rejectedMatch.name) === normName &&
            normalizePhone10(rejectedMatch.phone) === cleanPhone &&
            rejectedMatch.roomId === room.id &&
            normalizeComparableText(rejectedMatch.collegeOrWorkplace) ===
              normalizeComparableText(d.collegeOrWorkplace) &&
            (rejectedMatch.email?.trim().toLowerCase() || null) === emailLower;
          if (isUnchanged) {
            return { kind: 'REJECTED_UNCHANGED' as const, reg: rejectedMatch };
          }
        }

        // Check active residents across property (by phone) AND across org (by normalized name + phone)
        const activeOrgTenants = await tx
          .select({
            id: schema.tenants.id,
            propertyId: schema.tenants.propertyId,
            name: schema.tenants.name,
            phone: schema.tenants.phone,
            status: schema.tenants.status,
            userId: schema.tenants.userId,
          })
          .from(schema.tenants)
          .where(
            and(
              eq(schema.tenants.organizationId, prop.organizationId),
              isNull(schema.tenants.deletedAt),
              inArray(schema.tenants.status, ['ACTIVE', 'NOTICE'])
            )
          );
        const activeResident = activeOrgTenants.find((t) => {
          const tPhone = normalizePhone10(t.phone);
          if (t.propertyId === prop.id && tPhone === cleanPhone) return true;
          return (
            tPhone === cleanPhone && normalizeComparableText(t.name) === normName
          );
        });
        if (activeResident) {
          return { kind: 'ACTIVE_RESIDENT' as const, tenant: activeResident };
        }

        // Check conflicting active portal users
        const conflictCandidates = await tx
          .select({
            id: schema.users.id,
            role: schema.users.role,
            organizationId: schema.users.organizationId,
            isActive: schema.users.isActive,
            phone: schema.users.phone,
            email: schema.users.email,
            uid: schema.users.uid,
          })
          .from(schema.users)
          .where(
            or(
              and(eq(schema.users.phone, cleanPhone), eq(schema.users.isActive, true)),
              ...(emailLower ? [sql`lower(trim(${schema.users.email})) = ${emailLower}`] : []),
              ...(googleUid ? [eq(schema.users.uid, googleUid)] : [])
            )
          )
          .limit(5);

        for (const existingUser of conflictCandidates) {
          if (
            existingUser.role !== 'TENANT' ||
            existingUser.organizationId !== prop.organizationId
          ) {
            return { kind: 'ACCOUNT_CONFLICT' as const };
          }
          const [linkedActiveTenant] = await tx
            .select({ id: schema.tenants.id })
            .from(schema.tenants)
            .where(
              and(
                eq(schema.tenants.userId, existingUser.id),
                isNull(schema.tenants.deletedAt),
                inArray(schema.tenants.status, ['ACTIVE', 'NOTICE'])
              )
            )
            .limit(1);
          if (linkedActiveTenant) {
            return { kind: 'ACCOUNT_CONFLICT_ACTIVE' as const };
          }
        }

        if (rejectedMatch && allowResubmit) {
          const [resubmitted] = await tx
            .update(schema.pendingRegistrations)
            .set({
              roomId: room.id,
              name: d.name.trim(),
              phone: cleanPhone,
              email: emailLower,
              collegeOrWorkplace: d.collegeOrWorkplace.trim(),
              joiningMonth: d.joiningMonth || null,
              passwordHash,
              googleUid,
              googleEmail,
              status: 'PENDING',
              rejectionReason: null,
              reviewedByUserId: null,
              reviewedAt: null,
              updatedAt: new Date(),
            })
            .where(eq(schema.pendingRegistrations.id, rejectedMatch.id))
            .returning();
          return { kind: 'CREATED' as const, reg: resubmitted };
        }

        const [created] = await tx
          .insert(schema.pendingRegistrations)
          .values({
            organizationId: prop.organizationId,
            propertyId: prop.id,
            roomId: room.id,
            name: d.name.trim(),
            phone: cleanPhone,
            email: emailLower,
            collegeOrWorkplace: d.collegeOrWorkplace.trim(),
            joiningMonth: d.joiningMonth || null,
            passwordHash,
            googleUid,
            googleEmail,
            status: 'PENDING',
          })
          .returning();
        return { kind: 'CREATED' as const, reg: created };
      });

      if (txOutcome.kind === 'PENDING') {
        const statusInfo = await buildRegistrationStatusResponse(prop, txOutcome.reg);
        return res.status(409).json({
          code: 'REGISTRATION_ALREADY_PENDING',
          error:
            'Duplicate submission blocked: your registration request for this name/mobile is already pending owner approval.',
          ...statusInfo,
        });
      }
      if (txOutcome.kind === 'DUP_ORG_PENDING') {
        return res.status(409).json({
          code: 'DUPLICATE_REGISTRATION',
          error:
            'Duplicate submission blocked: a pending registration with this name and mobile number already exists.',
        });
      }
      if (txOutcome.kind === 'APPROVED_CHECK') {
        const statusInfo = await buildRegistrationStatusResponse(prop, txOutcome.reg);
        if (statusInfo.registration.roomNumber || txOutcome.reg.approvedTenantId) {
          return res.status(409).json({
            code: 'REGISTRATION_ALREADY_APPROVED',
            error: 'Your hostel registration is already approved! Sign in on the login page.',
            ...statusInfo,
          });
        }
      }
      if (txOutcome.kind === 'REJECTED') {
        const statusInfo = await buildRegistrationStatusResponse(prop, txOutcome.reg);
        return res.status(409).json({
          code: 'REGISTRATION_PREVIOUSLY_REJECTED',
          error: txOutcome.reg.rejectionReason
            ? `Your previous submission was declined: ${txOutcome.reg.rejectionReason}`
            : 'Your previous submission was declined by the hostel owner.',
          ...statusInfo,
        });
      }
      if (txOutcome.kind === 'REJECTED_UNCHANGED') {
        const statusInfo = await buildRegistrationStatusResponse(prop, txOutcome.reg);
        return res.status(409).json({
          code: 'REGISTRATION_UNCHANGED_RESUBMIT',
          error: 'Please update the rejected details (such as name, mobile, college, or room) before submitting again.',
          ...statusInfo,
        });
      }
      if (txOutcome.kind === 'ACTIVE_RESIDENT') {
        return res.status(409).json({
          code: 'ALREADY_ACTIVE_RESIDENT',
          error:
            'This mobile number or resident record is already active in this hostel. Sign in at /login or contact your hostel owner.',
        });
      }
      if (txOutcome.kind === 'ACCOUNT_CONFLICT') {
        return res.status(409).json({
          code: 'ACCOUNT_CONFLICT',
          error:
            'This mobile number, email, or Google account is already used by another PGMantra account.',
        });
      }
      if (txOutcome.kind === 'ACCOUNT_CONFLICT_ACTIVE') {
        return res.status(409).json({
          code: 'ACCOUNT_CONFLICT',
          error:
            'This login is already linked to an active hostel stay. Please sign in at /login.',
        });
      }

      const created = txOutcome.reg;

      return res.status(201).json({
        registrationId: created.id,
        status: 'PENDING',
        roomNumber: room.roomNumber,
        ownerContact: {
          name: prop.contactName,
          phone: prop.contactPhone,
        },
        message:
          'Registration submitted! Your hostel owner will review and approve your room soon. Once approved, sign in using your mobile number or Google.',
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        return res.status(409).json({
          code: 'REGISTRATION_ALREADY_PENDING',
          error:
            'A pending registration with this mobile number already exists for this hostel. Please wait for owner approval.',
        });
      }
      logServerError('public.join_submit_failed', err, { req, res });
      return res.status(500).json({ error: 'Could not submit registration right now.' });
    }
  };

  return { getMetaHandler, verifyHandler, statusHandler, submitHandler };
}

const publicSelfRegHandlers = createPublicSelfRegistrationHandlers();
publicRouter.get('/join/:slug/meta', publicSelfRegHandlers.getMetaHandler);
publicRouter.post('/join/:slug/verify', publicSelfRegHandlers.verifyHandler);
publicRouter.post('/join/:slug/status', publicSelfRegHandlers.statusHandler);
publicRouter.post('/join/:slug/submit', publicSelfRegHandlers.submitHandler);
