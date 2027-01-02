import { Router, type RequestHandler, type Response } from 'express';
import { randomInt } from 'node:crypto';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db, schema } from '../../db/index.ts';
import { normalizePhone10 } from '../../lib/authRoles.ts';
import { compareYearMonth } from '../../lib/billing.ts';
import {
  approveRegistrationSchema,
  bulkApproveRegistrationsSchema,
  rejectRegistrationSchema,
  updateSelfRegistrationSettingsSchema,
} from '../../lib/validation.ts';
import {
  type AuthRequest,
  canAccessProperty,
  getAllowedPropertyIds,
  requireAuth,
  requireRole,
} from '../../middleware/auth.ts';
import { resolvePropertyFilter } from './authorization.ts';
import { recordAuditTx } from '../audit.ts';
import { resolvePublicAppOrigin } from '../emailTemplates.ts';
import { isActiveHostelProperty } from '../historicalLogbookPolicy.ts';
import { getIstTodayYmd } from '../paymentReceiptHelpers.ts';
import { logServerError } from '../safeLogger.ts';
import {
  acquireAdvisoryLockIfSupported,
  isPgUniqueViolation,
  normalizeComparableText,
} from '../utils/duplicatePrevention.ts';
import { AdmissionHttpError, admitTenantTx } from './tenants.ts';

export class RegistrationHttpError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function generateFourDigitJoinCode(): string {
  return String(randomInt(1000, 10000));
}

export function buildPublicJoinUrl(slug: string): string {
  const origin = resolvePublicAppOrigin();
  return `${origin}/join/${encodeURIComponent(slug)}`;
}

export interface RegistrationsDeps {
  database?: typeof db;
  auditWriter?: typeof recordAuditTx;
  authMiddleware?: RequestHandler;
}

export function createSelfRegistrationSettingsHandlers(deps: RegistrationsDeps = {}) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;

  const getSettingsHandler = async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const propId = Number(req.params.id);
      if (!Number.isSafeInteger(propId) || propId < 1) {
        return res.status(404).json({ error: 'Property not found' });
      }
      if (!canAccessProperty(user, propId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }

      const [prop] = await database
        .select({
          id: schema.properties.id,
          name: schema.properties.name,
          slug: schema.properties.slug,
          selfRegistrationEnabled: schema.properties.selfRegistrationEnabled,
          joinCode: schema.properties.joinCode,
          recordStatus: schema.properties.recordStatus,
          deletedAt: schema.properties.deletedAt,
        })
        .from(schema.properties)
        .where(
          and(
            eq(schema.properties.id, propId),
            eq(schema.properties.organizationId, user.organizationId),
            isNull(schema.properties.deletedAt)
          )
        )
        .limit(1);

      if (!prop || !isActiveHostelProperty(prop)) {
        return res.status(404).json({ error: 'Active hostel not found' });
      }

      return res.json({
        propertyId: prop.id,
        propertyName: prop.name,
        slug: prop.slug,
        selfRegistrationEnabled: prop.selfRegistrationEnabled,
        joinCode: prop.joinCode,
        joinUrl: buildPublicJoinUrl(prop.slug),
      });
    } catch (err) {
      logServerError('registrations.get_settings_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to load self-registration settings' });
    }
  };

  const updateSettingsHandler = async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const propId = Number(req.params.id);
      if (!Number.isSafeInteger(propId) || propId < 1) {
        return res.status(404).json({ error: 'Property not found' });
      }
      if (!canAccessProperty(user, propId)) {
        return res.status(403).json({ error: 'Access denied to this property' });
      }

      const parsed = updateSelfRegistrationSettingsSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid self-registration update' });
      }

      const updated = await database.transaction(async (tx) => {
        const [prop] = await tx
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

        if (!prop || !isActiveHostelProperty(prop)) {
          throw new RegistrationHttpError(404, 'Active hostel not found.');
        }

        const nextEnabled =
          parsed.data.selfRegistrationEnabled !== undefined
            ? parsed.data.selfRegistrationEnabled
            : prop.selfRegistrationEnabled;
        const shouldRotate =
          parsed.data.regenerateCode || (nextEnabled && !prop.joinCode);
        const nextCode = shouldRotate ? generateFourDigitJoinCode() : prop.joinCode;

        const [saved] = await tx
          .update(schema.properties)
          .set({
            selfRegistrationEnabled: nextEnabled,
            joinCode: nextCode,
            updatedAt: new Date(),
          })
          .where(eq(schema.properties.id, prop.id))
          .returning();

        await auditWriter(tx, {
          organizationId: user.organizationId,
          propertyId: prop.id,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'SELF_REGISTRATION_UPDATED',
          module: 'HOSTEL',
          eventCategory: 'UPDATE',
          entityType: 'PROPERTY',
          entityId: prop.id,
          metadata: {
            propertyId: prop.id,
            selfRegistrationEnabled: saved.selfRegistrationEnabled,
            codeRotated: shouldRotate,
          },
        });

        return saved;
      });

      return res.json({
        propertyId: updated.id,
        propertyName: updated.name,
        slug: updated.slug,
        selfRegistrationEnabled: updated.selfRegistrationEnabled,
        joinCode: updated.joinCode,
        joinUrl: buildPublicJoinUrl(updated.slug),
      });
    } catch (err) {
      if (err instanceof RegistrationHttpError) {
        return res.status(err.status).json({ error: err.message });
      }
      logServerError('registrations.update_settings_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to update self-registration settings' });
    }
  };

  return { getSettingsHandler, updateSettingsHandler };
}

interface ApproveRegistrationInput {
  registrationId: number;
  name?: string;
  phone?: string;
  email?: string | null;
  collegeOrWorkplace?: string;
  roomId?: number;
  bedId?: number;
  monthlyRent?: number;
  securityDeposit?: number;
  joiningMonth?: string;
  joinDate?: string;
  currentMonthBilling?: {
    status: 'UNPAID' | 'PARTIAL' | 'PAID' | 'START_NEXT_MONTH';
    billingBasis?: 'FULL_MONTH' | 'PRO_RATA';
    dueAmount?: number;
    dueDate?: string;
  };
  pastDues?: Array<{
    periodMonth: string;
    dueAmount: number;
    originalRentAmount?: number;
    note?: string;
  }>;
}

async function approveSingleRegistrationTx(params: {
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0];
  actor: NonNullable<AuthRequest['user']>;
  input: ApproveRegistrationInput;
  isBulk: boolean;
  auditWriter: typeof recordAuditTx;
}) {
  const { tx, actor, input, isBulk, auditWriter } = params;
  const [reg] = await tx
    .select()
    .from(schema.pendingRegistrations)
    .where(
      and(
        eq(schema.pendingRegistrations.id, input.registrationId),
        eq(schema.pendingRegistrations.organizationId, actor.organizationId)
      )
    )
    .for('update')
    .limit(1);

  if (!reg) {
    throw new RegistrationHttpError(404, 'Pending registration not found.');
  }
  if (!canAccessProperty(actor, reg.propertyId)) {
    throw new RegistrationHttpError(403, 'Access denied to this hostel.');
  }
  if (reg.status !== 'PENDING') {
    throw new RegistrationHttpError(
      409,
      `This registration was already ${reg.status.toLowerCase()}.`
    );
  }

  const targetRoomId = input.roomId ?? reg.roomId;
  if (!targetRoomId && !input.bedId) {
    throw new RegistrationHttpError(400, 'Select a room or bed before approving.');
  }

  let resolvedBed: typeof schema.beds.$inferSelect | undefined;
  let resolvedRoom: typeof schema.rooms.$inferSelect | undefined;

  if (input.bedId) {
    const [bed] = await tx
      .select()
      .from(schema.beds)
      .where(
        and(
          eq(schema.beds.id, input.bedId),
          eq(schema.beds.propertyId, reg.propertyId),
          eq(schema.beds.organizationId, actor.organizationId)
        )
      )
      .for('update')
      .limit(1);
    if (!bed) {
      throw new RegistrationHttpError(404, 'Selected bed was not found in this hostel.');
    }
    const [room] = await tx
      .select()
      .from(schema.rooms)
      .where(
        and(
          eq(schema.rooms.id, bed.roomId),
          eq(schema.rooms.organizationId, actor.organizationId)
        )
      )
      .limit(1);
    if (!room || room.roomCategory === 'MANAGEMENT') {
      throw new RegistrationHttpError(400, 'Cannot approve resident into a Management room.');
    }
    if (bed.status !== 'VACANT') {
      throw new RegistrationHttpError(
        409,
        `${bed.bedLabel} in Room ${room.roomNumber} is currently ${bed.status}.`
      );
    }
    resolvedBed = bed;
    resolvedRoom = room;
  } else {
    const [room] = await tx
      .select()
      .from(schema.rooms)
      .where(
        and(
          eq(schema.rooms.id, targetRoomId!),
          eq(schema.rooms.propertyId, reg.propertyId),
          eq(schema.rooms.organizationId, actor.organizationId)
        )
      )
      .limit(1);
    if (!room) {
      throw new RegistrationHttpError(404, 'Selected room was not found in this hostel.');
    }
    if (room.roomCategory === 'MANAGEMENT') {
      throw new RegistrationHttpError(
        400,
        `Room ${room.roomNumber} is a Management room and cannot accept residents.`
      );
    }
    const vacantBeds = await tx
      .select()
      .from(schema.beds)
      .where(
        and(
          eq(schema.beds.roomId, room.id),
          eq(schema.beds.organizationId, actor.organizationId),
          eq(schema.beds.status, 'VACANT')
        )
      )
      .orderBy(asc(schema.beds.id))
      .for('update');
    if (vacantBeds.length === 0) {
      throw new RegistrationHttpError(
        409,
        `Room ${room.roomNumber} has no vacant beds left. Assign another room or bed.`
      );
    }
    resolvedRoom = room;
    resolvedBed = vacantBeds[0];
  }

  const finalName = (input.name ?? reg.name).trim();
  const finalPhone = normalizePhone10(input.phone ?? reg.phone);
  if (finalPhone.length !== 10) {
    throw new RegistrationHttpError(400, 'Enter a valid 10-digit Indian mobile number.');
  }
  const rawEmail = input.email !== undefined ? input.email : reg.email ?? reg.googleEmail;
  const finalEmail = rawEmail && rawEmail.trim() ? rawEmail.trim().toLowerCase() : null;
  const finalCollege = (input.collegeOrWorkplace ?? reg.collegeOrWorkplace ?? '').trim();
  const effectiveRent =
    input.monthlyRent ?? resolvedBed.monthlyRentOverride ?? resolvedRoom.rentPerBed;

  if (!Number.isFinite(effectiveRent) || effectiveRent < 1000) {
    throw new RegistrationHttpError(400, 'Monthly rent must be at least ₹1,000.');
  }

  // Ensure portal credentials do not conflict with existing active users before creating resident
  let matchedUser: typeof schema.users.$inferSelect | undefined;
  if (reg.googleUid) {
    const [byUid] = await tx
      .select()
      .from(schema.users)
      .where(eq(schema.users.uid, reg.googleUid))
      .for('update')
      .limit(1);
    if (byUid) {
      matchedUser = byUid;
    }
  }
  if (!matchedUser && finalEmail) {
    const [byEmail] = await tx
      .select()
      .from(schema.users)
      .where(sql`lower(trim(${schema.users.email})) = ${finalEmail}`)
      .for('update')
      .limit(1);
    if (byEmail) {
      matchedUser = byEmail;
    }
  }
  if (!matchedUser) {
    const [byPhone] = await tx
      .select()
      .from(schema.users)
      .where(and(eq(schema.users.phone, finalPhone), eq(schema.users.isActive, true)))
      .for('update')
      .limit(1);
    if (byPhone) {
      matchedUser = byPhone;
    }
  }

  if (matchedUser) {
    if (
      matchedUser.role !== 'TENANT' ||
      matchedUser.organizationId !== actor.organizationId ||
      !matchedUser.isActive
    ) {
      throw new RegistrationHttpError(
        409,
        'This mobile number, email, or Google account already belongs to another active user account.'
      );
    }
    const [linkedTenant] = await tx
      .select({ id: schema.tenants.id })
      .from(schema.tenants)
      .where(and(eq(schema.tenants.userId, matchedUser.id), isNull(schema.tenants.deletedAt)))
      .limit(1);
    if (linkedTenant) {
      throw new RegistrationHttpError(
        409,
        'This student portal login is already linked to an existing resident record.'
      );
    }
  }

  const todayStr = getIstTodayYmd();
  const currentYm = todayStr.slice(0, 7);
  const resolvedJoiningMonth = input.joiningMonth || reg.joiningMonth || currentYm;
  const resolvedJoinDate =
    input.joinDate ||
    (compareYearMonth(resolvedJoiningMonth, currentYm) >= 0
      ? todayStr
      : `${resolvedJoiningMonth}-01`);

  if (typeof (tx as { execute?: unknown }).execute === 'function') {
    await acquireAdvisoryLockIfSupported(tx, `reg-approve:${reg.propertyId}`, finalPhone);
    const activeOrgResidents = await tx
      .select({
        id: schema.tenants.id,
        propertyId: schema.tenants.propertyId,
        name: schema.tenants.name,
        phone: schema.tenants.phone,
      })
      .from(schema.tenants)
      .where(
        and(
          eq(schema.tenants.organizationId, actor.organizationId),
          isNull(schema.tenants.deletedAt),
          inArray(schema.tenants.status, ['ACTIVE', 'NOTICE'])
        )
      );
    const normFinalName = normalizeComparableText(finalName);
    const duplicateActive = activeOrgResidents.find((t) => {
      const tPhone = normalizePhone10(t.phone);
      if (t.propertyId === reg.propertyId && tPhone === finalPhone) return true;
      return tPhone === finalPhone && normalizeComparableText(t.name) === normFinalName;
    });
    if (duplicateActive) {
      throw new RegistrationHttpError(
        409,
        `Duplicate resident blocked: ${duplicateActive.name} (${finalPhone}) is already active.`,
        'DUPLICATE_STUDENT_PHONE'
      );
    }
  }
  const pastDues = (input.pastDues ?? [])
    .filter((d) => d.periodMonth < currentYm)
    .map((d) => ({
      periodMonth: d.periodMonth,
      dueAmount: d.dueAmount,
      ...(typeof d.originalRentAmount === 'number' ? { originalRentAmount: d.originalRentAmount } : {}),
      note: d.note ?? '',
    }));
  const isHistoricalMigration =
    compareYearMonth(resolvedJoiningMonth, currentYm) < 0 || pastDues.length > 0;
  const rawCurrentMonthBilling = input.currentMonthBilling ?? {
    status: 'START_NEXT_MONTH' as const,
    billingBasis: 'FULL_MONTH' as const,
  };
  const currentMonthBilling = {
    ...rawCurrentMonthBilling,
    billingBasis: rawCurrentMonthBilling.billingBasis ?? ('FULL_MONTH' as const),
  };

  const admission = await admitTenantTx({
    tx,
    actor,
    suppressNotifications: true,
    auditWriter,
    data: {
      name: finalName,
      phone: finalPhone,
      email: finalEmail ?? '',
      occupation: 'Resident',
      companyOrCollege: finalCollege,
      permanentAddress: '',
      emergencyContactName: '',
      emergencyContactPhone: '',
      idType: 'Aadhaar',
      idNumberMasked: '',
      idDocumentUrl: null,
      propertyId: reg.propertyId,
      bedId: resolvedBed.id,
      admissionType: isHistoricalMigration ? 'BOOK_MIGRATION' : 'NEW_JOINING',
      joiningMonth: resolvedJoiningMonth,
      joinDate: resolvedJoinDate,
      monthlyRent: effectiveRent,
      securityDeposit: input.securityDeposit ?? 0,
      currentMonthBilling,
      pastDues,
      generateJoiningInvoice: false,
      sendWhatsappWelcome: false,
      idempotencyKey: `reg-approve:${reg.id}`,
    },
  });

  const now = new Date();
  let portalUser: typeof schema.users.$inferSelect;
  if (matchedUser) {
    const [updatedUser] = await tx
      .update(schema.users)
      .set({
        name: finalName,
        phone: finalPhone,
        email: finalEmail ?? matchedUser.email,
        ...(reg.passwordHash ? { passwordHash: reg.passwordHash } : {}),
        ...(reg.googleUid ? { uid: reg.googleUid, emailVerified: true } : {}),
        updatedAt: now,
      })
      .where(eq(schema.users.id, matchedUser.id))
      .returning();
    portalUser = updatedUser;
  } else {
    const [insertedUser] = await tx
      .insert(schema.users)
      .values({
        organizationId: actor.organizationId,
        uid: reg.googleUid ?? null,
        name: finalName,
        phone: finalPhone,
        email: finalEmail ?? (reg.googleEmail || null),
        passwordHash: reg.passwordHash ?? null,
        role: 'TENANT',
        assignedPropertyIds: [reg.propertyId],
        isActive: true,
        emailVerified: Boolean(reg.googleUid),
        phoneVerified: false,
      })
      .returning();
    portalUser = insertedUser;
  }

  const [linkedTenant] = await tx
    .update(schema.tenants)
    .set({
      userId: portalUser.id,
      accountLinkStatus: 'LINKED',
      linkedAt: now,
      updatedAt: now,
    })
    .where(eq(schema.tenants.id, admission.tenant.id))
    .returning();

  const [approvedReg] = await tx
    .update(schema.pendingRegistrations)
    .set({
      name: finalName,
      phone: finalPhone,
      email: finalEmail,
      collegeOrWorkplace: finalCollege,
      roomId: resolvedRoom.id,
      preferredBedId: resolvedBed.id,
      joiningMonth: resolvedJoiningMonth,
      status: 'APPROVED',
      rejectionReason: null,
      reviewedByUserId: actor.id,
      reviewedAt: now,
      approvedTenantId: linkedTenant.id,
      updatedAt: now,
    })
    .where(eq(schema.pendingRegistrations.id, reg.id))
    .returning();

  await auditWriter(tx, {
    organizationId: actor.organizationId,
    propertyId: reg.propertyId,
    actorUserId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'REGISTRATION_APPROVED',
    module: 'STUDENT',
    eventCategory: 'UPDATE',
    entityType: 'TENANT',
    entityId: reg.id,
    metadata: {
      propertyId: reg.propertyId,
      tenantId: linkedTenant.id,
      bedId: resolvedBed.id,
      loginType: reg.googleUid ? 'GOOGLE' : 'PASSWORD',
      bulk: isBulk,
    },
  });

  return {
    registration: approvedReg,
    tenant: linkedTenant,
    bed: resolvedBed,
    room: resolvedRoom,
    invoice: admission.invoice,
  };
}

export function createRegistrationsRouter(deps: RegistrationsDeps = {}) {
  const database = deps.database ?? db;
  const auditWriter = deps.auditWriter ?? recordAuditTx;
  const authMiddleware = deps.authMiddleware ?? requireAuth;
  const router = Router();

  router.get('/', authMiddleware, requireRole('OWNER', 'MANAGER'), async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const statusParam = String(req.query.status || 'PENDING').toUpperCase();
      const statusFilter = ['PENDING', 'APPROVED', 'REJECTED'].includes(statusParam)
        ? statusParam
        : 'PENDING';

      const rawOrgProps = await database
        .select()
        .from(schema.properties)
        .where(
          and(
            eq(schema.properties.organizationId, user.organizationId),
            isNull(schema.properties.deletedAt)
          )
        );
      const activeProps = rawOrgProps.filter(isActiveHostelProperty);
      const allowedIds = getAllowedPropertyIds(
        user,
        activeProps.map((p) => p.id)
      );
      const propFilter = resolvePropertyFilter(req.query.propertyId, allowedIds);
      if (propFilter.kind === 'invalid') {
        return res.status(400).json({ error: 'Invalid propertyId filter' });
      }
      if (propFilter.kind === 'forbidden') {
        return res.status(403).json({ error: 'Access denied to this property' });
      }
      const targetPropIds = propFilter.kind === 'selected' ? [propFilter.propertyId] : allowedIds;
      if (targetPropIds.length === 0) {
        return res.json({ registrations: [], rooms: [], summary: { pendingCount: 0 } });
      }

      const [regs, propFloors, propRooms, propBeds, activeTenantsInProps, pendingAllForCount] = await Promise.all([
        database
          .select()
          .from(schema.pendingRegistrations)
          .where(
            and(
              eq(schema.pendingRegistrations.organizationId, user.organizationId),
              inArray(schema.pendingRegistrations.propertyId, targetPropIds),
              eq(schema.pendingRegistrations.status, statusFilter)
            )
          )
          .orderBy(asc(schema.pendingRegistrations.createdAt)),
        database
          .select()
          .from(schema.floors)
          .where(
            and(
              eq(schema.floors.organizationId, user.organizationId),
              inArray(schema.floors.propertyId, targetPropIds)
            )
          )
          .orderBy(asc(schema.floors.floorNumber)),
        database
          .select()
          .from(schema.rooms)
          .where(
            and(
              eq(schema.rooms.organizationId, user.organizationId),
              inArray(schema.rooms.propertyId, targetPropIds)
            )
          ),
        database
          .select()
          .from(schema.beds)
          .where(
            and(
              eq(schema.beds.organizationId, user.organizationId),
              inArray(schema.beds.propertyId, targetPropIds)
            )
          )
          .orderBy(asc(schema.beds.id)),
        database
          .select({
            bedId: schema.tenants.bedId,
            name: schema.tenants.name,
          })
          .from(schema.tenants)
          .where(
            and(
              eq(schema.tenants.organizationId, user.organizationId),
              inArray(schema.tenants.propertyId, targetPropIds),
              isNull(schema.tenants.deletedAt),
              inArray(schema.tenants.status, ['ACTIVE', 'NOTICE'])
            )
          ),
        statusFilter === 'PENDING'
          ? Promise.resolve(null)
          : database
              .select({ id: schema.pendingRegistrations.id, roomId: schema.pendingRegistrations.roomId })
              .from(schema.pendingRegistrations)
              .where(
                and(
                  eq(schema.pendingRegistrations.organizationId, user.organizationId),
                  inArray(schema.pendingRegistrations.propertyId, targetPropIds),
                  eq(schema.pendingRegistrations.status, 'PENDING')
                )
              ),
      ]);

      const occupantByBedId = new Map<number, string>();
      for (const t of activeTenantsInProps) {
        if (t.bedId) occupantByBedId.set(t.bedId, t.name);
      }

      const propMap = new Map(activeProps.map((p) => [p.id, p]));
      const floorMap = new Map(propFloors.map((f) => [f.id, f]));
      const pendingRowsForCount = pendingAllForCount ?? regs.filter((r) => r.status === 'PENDING');
      const pendingByRoomId = new Map<number, number>();
      for (const r of pendingRowsForCount) {
        if (r.roomId) {
          pendingByRoomId.set(r.roomId, (pendingByRoomId.get(r.roomId) ?? 0) + 1);
        }
      }

      const bedsByRoom = new Map<number, typeof propBeds>();
      for (const b of propBeds) {
        const arr = bedsByRoom.get(b.roomId) ?? [];
        arr.push(b);
        bedsByRoom.set(b.roomId, arr);
      }

      const rentableRooms = propRooms
        .filter((r) => r.roomCategory !== 'MANAGEMENT')
        .map((r) => {
          const floor = floorMap.get(r.floorId);
          const roomBeds = bedsByRoom.get(r.id) ?? [];
          const occupiedBeds = roomBeds.filter((b) => b.status === 'OCCUPIED').length;
          const vacantBeds = roomBeds.filter((b) => b.status === 'VACANT');
          const pendingCount = pendingByRoomId.get(r.id) ?? 0;
          return {
            id: r.id,
            propertyId: r.propertyId,
            propertyName: propMap.get(r.propertyId)?.name || '',
            floorId: r.floorId,
            floorNumber: floor?.floorNumber ?? 1,
            floorName: floor?.name || 'Floor 1',
            roomNumber: r.roomNumber,
            roomType: r.roomType,
            isAc: r.isAc,
            rentPerBed: r.rentPerBed,
            totalBeds: roomBeds.length,
            occupiedBeds,
            vacantBedsCount: vacantBeds.length,
            pendingCount,
            isOverCapacity: occupiedBeds + pendingCount > roomBeds.length,
            availableBeds: vacantBeds.map((b) => ({
              id: b.id,
              bedLabel: b.bedLabel,
              monthlyRentOverride: b.monthlyRentOverride,
              effectiveRent: b.monthlyRentOverride ?? r.rentPerBed,
            })),
            allBeds: roomBeds.map((b) => ({
              id: b.id,
              bedLabel: b.bedLabel,
              status: b.status,
              monthlyRentOverride: b.monthlyRentOverride,
              effectiveRent: b.monthlyRentOverride ?? r.rentPerBed,
              tenantName: occupantByBedId.get(b.id) ?? null,
            })),
          };
        })
        .sort((a, b) => a.floorNumber - b.floorNumber || a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true }));

      const roomMap = new Map(rentableRooms.map((r) => [r.id, r]));
      const serialized = regs.map((r) => {
        const room = r.roomId ? roomMap.get(r.roomId) : undefined;
        const prop = propMap.get(r.propertyId);
        return {
          id: r.id,
          propertyId: r.propertyId,
          propertyName: prop?.name || '',
          roomId: r.roomId,
          roomNumber: room?.roomNumber || null,
          floorNumber: room?.floorNumber ?? null,
          preferredBedId: r.preferredBedId,
          name: r.name,
          phone: r.phone,
          email: r.email,
          collegeOrWorkplace: r.collegeOrWorkplace || '',
          joiningMonth: r.joiningMonth,
          loginType: r.googleUid ? 'GOOGLE' : 'PASSWORD',
          googleEmail: r.googleEmail,
          defaultMonthlyRent: room?.rentPerBed ?? 6000,
          status: r.status,
          rejectionReason: r.rejectionReason,
          approvedTenantId: r.approvedTenantId,
          createdAt: r.createdAt,
          reviewedAt: r.reviewedAt,
        };
      });

      return res.json({
        registrations: serialized,
        rooms: rentableRooms,
        summary: {
          pendingCount: pendingRowsForCount.length,
        },
      });
    } catch (err) {
      logServerError('registrations.list_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to load pending registrations' });
    }
  });

  router.post('/:id/approve', authMiddleware, requireRole('OWNER', 'MANAGER'), async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const registrationId = Number(req.params.id);
      if (!Number.isSafeInteger(registrationId) || registrationId < 1) {
        return res.status(404).json({ error: 'Registration not found' });
      }
      const parsed = approveRegistrationSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid approval payload' });
      }

      const result = await database.transaction((tx) =>
        approveSingleRegistrationTx({
          tx,
          actor: user,
          isBulk: false,
          auditWriter,
          input: {
            registrationId,
            ...parsed.data,
          },
        })
      );

      return res.json({
        approved: true,
        registration: result.registration,
        tenant: result.tenant,
        bed: result.bed,
        room: result.room,
        invoice: result.invoice,
      });
    } catch (err) {
      if (err instanceof RegistrationHttpError || err instanceof AdmissionHttpError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      if (isPgUniqueViolation(err)) {
        return res.status(409).json({
          error: 'A resident or portal login with this mobile number, email, or bed already exists.',
        });
      }
      logServerError('registrations.approve_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to approve registration' });
    }
  });

  router.post('/bulk-approve', authMiddleware, requireRole('OWNER', 'MANAGER'), async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const parsed = bulkApproveRegistrationsSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bulk approval payload' });
      }

      if (!canAccessProperty(user, parsed.data.propertyId)) {
        return res.status(403).json({ error: 'Access denied to this hostel' });
      }

      const { defaultJoiningMonth, defaultCurrentMonthStatus, items } = parsed.data;
      const approved: Array<{ registrationId: number; tenantId: number; name: string }> = [];
      const failures: Array<{ registrationId: number; name: string; reason: string }> = [];

      for (const item of items) {
        try {
          const out = await database.transaction((tx) =>
            approveSingleRegistrationTx({
              tx,
              actor: user,
              isBulk: true,
              auditWriter,
              input: {
                registrationId: item.registrationId,
                name: item.name,
                phone: item.phone,
                email: item.email,
                collegeOrWorkplace: item.collegeOrWorkplace,
                roomId: item.roomId,
                bedId: item.bedId,
                monthlyRent: item.monthlyRent,
                joiningMonth: item.joiningMonth ?? defaultJoiningMonth,
                joinDate: item.joinDate,
                currentMonthBilling: item.currentMonthBilling ?? {
                  status: defaultCurrentMonthStatus,
                },
                pastDues: item.pastDues,
              },
            })
          );
          approved.push({
            registrationId: item.registrationId,
            tenantId: out.tenant.id,
            name: out.tenant.name,
          });
        } catch (err) {
          const message =
            err instanceof RegistrationHttpError || err instanceof AdmissionHttpError
              ? err.message
              : isPgUniqueViolation(err)
                ? 'Duplicate phone, email, or bed conflict.'
                : 'Could not approve resident.';
          failures.push({
            registrationId: item.registrationId,
            name: item.name || `#${item.registrationId}`,
            reason: message,
          });
        }
      }

      return res.json({
        approvedCount: approved.length,
        failedCount: failures.length,
        approved,
        failures,
      });
    } catch (err) {
      logServerError('registrations.bulk_approve_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Bulk approval failed' });
    }
  });

  router.post('/:id/reject', authMiddleware, requireRole('OWNER', 'MANAGER'), async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const registrationId = Number(req.params.id);
      if (!Number.isSafeInteger(registrationId) || registrationId < 1) {
        return res.status(404).json({ error: 'Registration not found' });
      }
      const parsed = rejectRegistrationSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid rejection payload' });
      }

      const updated = await database.transaction(async (tx) => {
        const [reg] = await tx
          .select()
          .from(schema.pendingRegistrations)
          .where(
            and(
              eq(schema.pendingRegistrations.id, registrationId),
              eq(schema.pendingRegistrations.organizationId, user.organizationId)
            )
          )
          .for('update')
          .limit(1);
        if (!reg) {
          throw new RegistrationHttpError(404, 'Registration not found.');
        }
        if (!canAccessProperty(user, reg.propertyId)) {
          throw new RegistrationHttpError(403, 'Access denied to this hostel.');
        }
        if (reg.status !== 'PENDING') {
          throw new RegistrationHttpError(
            409,
            `This registration was already ${reg.status.toLowerCase()}.`
          );
        }

        const now = new Date();
        const [saved] = await tx
          .update(schema.pendingRegistrations)
          .set({
            status: 'REJECTED',
            rejectionReason: parsed.data.reason.trim() || null,
            reviewedByUserId: user.id,
            reviewedAt: now,
            updatedAt: now,
          })
          .where(eq(schema.pendingRegistrations.id, reg.id))
          .returning();

        await auditWriter(tx, {
          organizationId: user.organizationId,
          propertyId: reg.propertyId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'REGISTRATION_REJECTED',
          module: 'STUDENT',
          eventCategory: 'UPDATE',
          entityType: 'TENANT',
          entityId: reg.id,
          metadata: { propertyId: reg.propertyId },
        });

        return saved;
      });

      return res.json({ rejected: true, registration: updated });
    } catch (err) {
      if (err instanceof RegistrationHttpError) {
        return res.status(err.status).json({ error: err.message });
      }
      logServerError('registrations.reject_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to reject registration' });
    }
  });

  return router;
}

export const registrationsRouter = createRegistrationsRouter();
