import { Router } from 'express';
import { and, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { db, schema } from '../../db/index.ts';
import { ensureSeeded } from '../../db/seed.ts';
import { checkRateLimit, isDemoModeEnabled } from '../../lib/security.ts';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';
import { platformDemoRequestSchema, publicEnquirySchema } from '../../lib/validation.ts';
import { isPublicEnquiryEligible } from './authorization.ts';
import { emailTemplates, resolvePublicAppOrigin } from '../emailTemplates.ts';
import { validateEmailForAccountFlow } from '../emailValidation.ts';
import { isEmailDeliveryConfigured, sendTransactionalEmail } from '../mailer.ts';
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

publicRouter.get('/properties', async (req, res) => {
  try {
    await ensureSeeded();
    const demoEnabled = isDemoModeEnabled();
    const rawProps = await db
      .select({
        property: schema.properties,
        orgSlug: schema.organizations.slug,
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
    const props = rawProps.map((r) => r.property);
    const propIds = props.map((p) => p.id);

    const allRooms = propIds.length > 0
      ? await db.select().from(schema.rooms).where(inArray(schema.rooms.propertyId, propIds))
      : [];
    const allBeds = propIds.length > 0
      ? await db.select().from(schema.beds).where(inArray(schema.beds.propertyId, propIds))
      : [];

    const payload = props.map((p) => {
      const pRooms = allRooms.filter((r) => r.propertyId === p.id);
      const pBeds = allBeds.filter((b) => b.propertyId === p.id);
      const vacantBeds = pBeds.filter((b) => b.status === 'VACANT').length;
      const rents = pRooms.map((r) => r.rentPerBed);
      const minRent = rents.length ? Math.min(...rents) : 0;
      const maxRent = rents.length ? Math.max(...rents) : 0;

      return {
        id: p.id,
        name: p.name,
        slug: p.slug,
        address: p.address,
        locality: p.locality,
        city: p.city,
        genderType: p.genderType,
        amenities: p.amenities,
        photos: p.photos,
        description: p.description,
        totalBeds: pBeds.length,
        vacantBeds,
        minRent,
        maxRent,
      };
    });

    const cityFilter = typeof req.query.city === 'string' ? req.query.city.trim().toLowerCase() : '';
    const genderFilter = typeof req.query.gender === 'string' ? req.query.gender.trim().toUpperCase() : '';
    const queryFilter = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

    const filteredPayload = payload.filter((item) => {
      if (cityFilter && !item.city.toLowerCase().includes(cityFilter) && !item.locality.toLowerCase().includes(cityFilter)) {
        return false;
      }
      if (
        (genderFilter === 'BOYS' || genderFilter === 'GIRLS' || genderFilter === 'COED') &&
        item.genderType !== genderFilter
      ) {
        return false;
      }
      if (queryFilter) {
        const haystack = `${item.name} ${item.locality} ${item.city} ${item.address} ${item.description}`.toLowerCase();
        if (!haystack.includes(queryFilter)) {
          return false;
        }
      }
      return true;
    });

    return res.json({ properties: filteredPayload });
  } catch (err) {
    logServerError('public.properties_list_failed', err, { req, res });
    return res.status(500).json({ error: 'Failed to load public listings' });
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
      })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, prop.organizationId))
      .limit(1);

    if (!isDemoModeEnabled() && org?.slug === 'sharma-residency') {
      return res.status(404).json({ error: 'Property listing not found' });
    }

    const pRooms = await db
      .select()
      .from(schema.rooms)
      .where(eq(schema.rooms.propertyId, prop.id));
    const pBeds = await db
      .select()
      .from(schema.beds)
      .where(eq(schema.beds.propertyId, prop.id));

    const roomTypesMap = new Map<string, { roomType: string; minRent: number; vacantBeds: number; totalBeds: number; acAvailable: boolean }>();
    for (const r of pRooms) {
      const rBeds = pBeds.filter((b) => b.roomId === r.id);
      const rVacant = rBeds.filter((b) => b.status === 'VACANT').length;
      const existing = roomTypesMap.get(r.roomType);
      if (!existing) {
        roomTypesMap.set(r.roomType, {
          roomType: r.roomType,
          minRent: r.rentPerBed,
          vacantBeds: rVacant,
          totalBeds: rBeds.length,
          acAvailable: r.isAc,
        });
      } else {
        existing.minRent = Math.min(existing.minRent, r.rentPerBed);
        existing.vacantBeds += rVacant;
        existing.totalBeds += rBeds.length;
        existing.acAvailable = existing.acAvailable || r.isAc;
      }
    }

    const rents = pRooms.map((r) => r.rentPerBed);
    return res.json({
      property: {
        id: prop.id,
        name: prop.name,
        slug: prop.slug,
        address: prop.address,
        locality: prop.locality,
        city: prop.city,
        genderType: prop.genderType,
        amenities: prop.amenities,
        photos: prop.photos,
        rules: prop.rules,
        contactName: prop.contactName,
        contactPhone: prop.contactPhone,
        description: prop.description,
        totalBeds: pBeds.length,
        vacantBeds: pBeds.filter((b) => b.status === 'VACANT').length,
        minRent: rents.length ? Math.min(...rents) : 0,
        maxRent: rents.length ? Math.max(...rents) : 0,
        roomSummary: Array.from(roomTypesMap.values()),
      },
      organization: org || null,
      appUrl: (process.env.APP_URL || '').replace(/\/$/, ''),
    });
  } catch (err) {
    logServerError('public.property_details_failed', err, { req, res });
    return res.status(500).json({ error: 'Failed to load property details' });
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
