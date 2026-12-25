import { Router } from 'express';
import { and, desc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { db, schema } from '../../db/index.ts';
import { ensureSeeded } from '../../db/seed.ts';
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
import { checkRateLimit, isDemoModeEnabled } from '../../lib/security.ts';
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
  platformDemoRequestSchema,
  publicEnquirySchema,
  publicHostelClaimRequestSchema,
  publicPropertyReviewSchema,
} from '../../lib/validation.ts';
import { resolveAuthUser } from '../../middleware/auth.ts';
import { isPublicEnquiryEligible } from './authorization.ts';
import { emailTemplates, resolvePublicAppOrigin } from '../emailTemplates.ts';
import { geocodeIndianPlace, schedulePropertyCoordinateBackfill } from '../geocoding.ts';
import { validateEmailForAccountFlow } from '../emailValidation.ts';
import { isEmailDeliveryConfigured, sendTransactionalEmail } from '../mailer.ts';
import { getActivePlatformSettings } from '../platformSettings.ts';
import { logServerError } from '../safeLogger.ts';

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
    const fingerprint = createHash('sha256').update(`${parsed.data.hostelName.toLowerCase()}|${email}|${phone}`).digest('hex');
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const created = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${fingerprint}, 0))`);
      const [existing] = await tx.select({ id: schema.platformDemoLeads.id }).from(schema.platformDemoLeads)
        .where(and(eq(schema.platformDemoLeads.submissionFingerprint, fingerprint), gt(schema.platformDemoLeads.createdAt, cutoff))).limit(1);
      if (existing) return false;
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
      return true;
    });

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
              propertyId: schema.propertyReviews.propertyId,
              rating: schema.propertyReviews.rating,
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
      const reviewCount = pReviews.length;
      const avgRating =
        reviewCount > 0
          ? Math.round((pReviews.reduce((acc, r) => acc + r.rating, 0) / reviewCount) * 10) / 10
          : null;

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

    const finalProperties =
      searchInputText && sortMode === 'recommended'
        ? filteredPayload
        : sortPublicListings(filteredPayload, sortMode);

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
        .orderBy(desc(schema.propertyReviews.createdAt))
        .limit(40),
      loadUploadedMediaMetaMap([Array.isArray(prop.photos) ? prop.photos : []]),
      loadPropertyPublicExtrasMap(db, [prop.id]),
    ]);

    const inventorySummary = summarizeRoomsByType(pRooms, pBeds);

    const pricing = mergeRoomPricing(
      inventorySummary,
      Array.isArray(prop.roomPricingSummary) ? prop.roomPricingSummary : []
    );

    const reviewCount = reviews.length;
    const avgRating =
      reviewCount > 0
        ? Math.round((reviews.reduce((sum, r) => sum + r.rating, 0) / reviewCount) * 10) / 10
        : null;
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
        softwareFeatures,
        listingOrigin: prop.listingOrigin,
        ownerClaimStatus: prop.ownerClaimStatus,
        isOwnerConfigured: rawIsOwnerConfigured,
        reviews,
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
    if (!(await checkRateLimit(`property-review:${ip}:${req.params.slug}`, 5, 60 * 60 * 1000))) {
      return res.status(429).json({ error: 'Too many reviews submitted. Please try again later.' });
    }
    const parsed = publicPropertyReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid review data.' });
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
      // Anonymous public review remains allowed under rate limit
    }

    const [created] = await db
      .insert(schema.propertyReviews)
      .values({
        organizationId: prop.organizationId,
        propertyId: prop.id,
        reviewerUserId,
        reviewerName: parsed.data.reviewerName,
        stayDurationLabel: parsed.data.stayDurationLabel || 'Hostel Resident',
        rating: parsed.data.rating,
        title: parsed.data.title || '',
        comment: parsed.data.comment,
        isVerifiedStay,
        moderationStatus: 'APPROVED',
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

    return res.status(201).json({
      review: created,
      message: 'Review published! Thank you for helping future students choose safely.',
    });
  } catch (err) {
    logServerError('public.property_review_create_failed', err, { req, res });
    return res.status(500).json({ error: 'Could not save review right now.' });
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

    const [enquiry] = await db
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
        status: 'NEW_ENQUIRY',
        source: 'PUBLIC_LISTING',
      })
      .returning();

    return res.status(201).json({
      enquiry: { id: enquiry.id, status: enquiry.status },
      message: 'Enquiry received! Our property manager will reach out on WhatsApp/call shortly.',
    });
  } catch (err) {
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

    const emailCheck = await validateEmailForAccountFlow(parsed.data.claimantEmail);
    if (!emailCheck.ok) {
      return res.status(400).json({ code: emailCheck.code, error: emailCheck.error });
    }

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
      return res.status(404).json({ error: 'Hostel listing not found.' });
    }
    if (prop.ownerClaimStatus !== 'UNCLAIMED') {
      return res.status(409).json({
        error: 'This hostel already has an active owner account. Sign in or contact support.',
      });
    }

    const phone10 = parsed.data.claimantPhone.replace(/\D/g, '').slice(-10);
    const [created] = await db
      .insert(schema.hostelClaimRequests)
      .values({
        propertyId: prop.id,
        organizationId: prop.organizationId,
        claimantName: parsed.data.claimantName,
        claimantEmail: emailCheck.normalizedEmail,
        claimantPhone: phone10,
        requestedAccountTier: parsed.data.requestedAccountTier,
        verificationNote: parsed.data.verificationNote,
        status: 'PENDING',
      })
      .returning();

    return res.status(201).json({
      claimRequest: { id: created.id, status: created.status },
      message:
        'Handover request received! Our admin team will verify your details and email your hostel activation link.',
    });
  } catch (err) {
    logServerError('public.property_claim_failed', err, { req, res });
    return res.status(500).json({ error: 'Could not submit handover request right now.' });
  }
});
