import { randomUUID } from 'node:crypto';
import { and, asc, count, eq, inArray, isNull } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { checkPlanBedLimit } from '../lib/billing.ts';
import { recordAuditTx, type AuditTxExecutor } from './audit.ts';
import { isActiveHostelProperty } from './historicalLogbookPolicy.ts';
import { bedLabelForNumber, MAX_ROOM_CAPACITY } from './roomCapacityPolicy.ts';

export { bedLabelForNumber, MAX_ROOM_CAPACITY } from './roomCapacityPolicy.ts';

export class RoomCapacityError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'RoomCapacityError';
  }
}

interface RoomCapacityInput {
  roomId: number;
  organizationId: number;
  canAccessProperty: (propertyId: number) => boolean;
  actor?: { id: number; name: string; role: string };
  auditWriter?: typeof recordAuditTx;
  database?: typeof db;
}

async function changeCapacity(
  input: RoomCapacityInput,
  requestedCapacity: number | ((currentCapacity: number) => number),
  monthlyRentOverride: number | null = null
) {
  const database = input.database ?? db;
  return database.transaction(async (tx) => {
    const [room] = await tx
      .select()
      .from(schema.rooms)
      .where(
        and(
          eq(schema.rooms.id, input.roomId),
          eq(schema.rooms.organizationId, input.organizationId)
        )
      )
      .for('update')
      .limit(1);

    if (!room) throw new RoomCapacityError(404, 'Room not found.');
    if (!input.canAccessProperty(room.propertyId)) {
      throw new RoomCapacityError(403, 'Access denied.');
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
          eq(schema.properties.id, room.propertyId),
          eq(schema.properties.organizationId, input.organizationId)
        )
      )
      .for('update')
      .limit(1);

    if (!parentProperty || !isActiveHostelProperty(parentProperty)) {
      throw new RoomCapacityError(409, 'Archived or deleted hostels cannot add or modify rooms and beds.');
    }

    if (room.roomCategory === 'MANAGEMENT') {
      throw new RoomCapacityError(
        400,
        'Management (non-billable) rooms have 0 beds. Convert this room to Rentable first to configure beds.'
      );
    }

    const roomBeds = await tx
      .select()
      .from(schema.beds)
      .where(
        and(
          eq(schema.beds.roomId, room.id),
          eq(schema.beds.organizationId, input.organizationId),
          eq(schema.beds.propertyId, room.propertyId)
        )
      )
      .orderBy(asc(schema.beds.id))
      .for('update');
    const capacity =
      typeof requestedCapacity === 'number' ? requestedCapacity : requestedCapacity(roomBeds.length);
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX_ROOM_CAPACITY) {
      throw new RoomCapacityError(400, 'Room capacity must be between 1 and 8 beds.');
    }

    const bedIds = roomBeds.map((bed) => bed.id);
    const activeResidents = bedIds.length
      ? await tx
          .select({ bedId: schema.tenants.bedId })
          .from(schema.tenants)
          .where(
            and(
              eq(schema.tenants.organizationId, input.organizationId),
              inArray(schema.tenants.bedId, bedIds),
              inArray(schema.tenants.status, ['ACTIVE', 'NOTICE']),
              eq(schema.tenants.recordSource, 'LIVE'),
              isNull(schema.tenants.deletedAt)
            )
          )
      : [];
    const occupiedBedIds = new Set(activeResidents.map((tenant) => tenant.bedId));
    let addedBeds: typeof schema.beds.$inferSelect[] = [];

    if (occupiedBedIds.size > capacity) {
      throw new RoomCapacityError(409, 'Room capacity cannot be lower than its occupied bed count.');
    }

    if (roomBeds.length < capacity) {
      const currentLabels = new Set(roomBeds.map((bed) => bed.bedLabel));
      const labelsToCreate = Array.from({ length: capacity }, (_, index) => bedLabelForNumber(index + 1))
        .filter((label) => !currentLabels.has(label))
        .slice(0, capacity - roomBeds.length);

      if (labelsToCreate.length > 0) {
        const [organization] = await tx
          .select({
            planTier: schema.organizations.planTier,
            subscriptionStatus: schema.organizations.subscriptionStatus,
            trialStartedAt: schema.organizations.trialStartedAt,
            trialEndsAt: schema.organizations.trialEndsAt,
            pilotEntitlement: schema.organizations.pilotEntitlement,
            graceEndsAt: schema.organizations.graceEndsAt,
          })
          .from(schema.organizations)
          .where(eq(schema.organizations.id, input.organizationId))
          .limit(1);
        const [bedCount] = await tx
          .select({ total: count() })
          .from(schema.beds)
          .innerJoin(schema.rooms, eq(schema.beds.roomId, schema.rooms.id))
          .innerJoin(schema.properties, eq(schema.beds.propertyId, schema.properties.id))
          .where(
            and(
              eq(schema.beds.organizationId, input.organizationId),
              eq(schema.rooms.roomCategory, 'RENTABLE'),
              isNull(schema.properties.deletedAt),
              eq(schema.properties.recordStatus, 'ACTIVE')
            )
          );
        const bedLimit = checkPlanBedLimit({
          planTier: organization?.planTier,
          currentBeds: bedCount?.total ?? 0,
          bedsToAdd: labelsToCreate.length,
          subscription: organization ?? null,
        });
        if (!bedLimit.allowed) {
          throw new RoomCapacityError(
            bedLimit.subscriptionBlocked ? 402 : 403,
            bedLimit.message || 'Bed limit reached.'
          );
        }

        addedBeds = await tx.insert(schema.beds).values(
          labelsToCreate.map((bedLabel) => ({
            organizationId: input.organizationId,
            propertyId: room.propertyId,
            floorId: room.floorId,
            roomId: room.id,
            bedLabel,
            status: 'VACANT' as const,
            monthlyRentOverride,
          }))
        ).returning();
      }
    } else if (roomBeds.length > capacity) {
      const bedsToRemove = roomBeds.length - capacity;
      const historicalResidents = await tx
        .select({ bedId: schema.tenants.bedId })
        .from(schema.tenants)
        .where(
          and(
            eq(schema.tenants.organizationId, input.organizationId),
            inArray(schema.tenants.bedId, bedIds)
          )
        );
      const referencedBedIds = new Set(historicalResidents.map((tenant) => tenant.bedId));
      const removableBeds = roomBeds
        .filter((bed) => bed.status === 'VACANT' && !referencedBedIds.has(bed.id))
        .sort((left, right) => {
          const leftNumber = Number(/^Bed (\d+)$/.exec(left.bedLabel)?.[1] || 0);
          const rightNumber = Number(/^Bed (\d+)$/.exec(right.bedLabel)?.[1] || 0);
          return rightNumber - leftNumber || right.id - left.id;
        })
        .slice(0, bedsToRemove);

      if (removableBeds.length !== bedsToRemove) {
        throw new RoomCapacityError(409, 'Capacity can only be reduced by removing vacant beds with no tenant history.');
      }

      const removedIds = new Set(removableBeds.map((bed) => bed.id));
      await tx
        .delete(schema.beds)
        .where(
          and(
            eq(schema.beds.roomId, room.id),
            eq(schema.beds.organizationId, input.organizationId),
            inArray(schema.beds.id, [...removedIds])
          )
        );

      const remainingBeds = roomBeds.filter((bed) => !removedIds.has(bed.id));
      for (const bed of remainingBeds) {
        await tx
          .update(schema.beds)
          .set({ bedLabel: `__room_capacity_${room.id}_${randomUUID()}` })
          .where(eq(schema.beds.id, bed.id));
      }
      for (const [index, bed] of remainingBeds.entries()) {
        await tx
          .update(schema.beds)
          .set({ bedLabel: bedLabelForNumber(index + 1), updatedAt: new Date() })
          .where(eq(schema.beds.id, bed.id));
      }
    }

    const beds = await tx
      .select()
      .from(schema.beds)
      .where(
        and(
          eq(schema.beds.roomId, room.id),
          eq(schema.beds.organizationId, input.organizationId),
          eq(schema.beds.propertyId, room.propertyId)
        )
      )
      .orderBy(asc(schema.beds.id));

    if (beds.length !== roomBeds.length) {
      const auditFn = input.auditWriter ?? recordAuditTx;
      await auditFn(tx as unknown as AuditTxExecutor, {
        organizationId: input.organizationId,
        propertyId: room.propertyId,
        actorUserId: input.actor?.id ?? null,
        actorName: input.actor?.name ?? 'Hostel Staff',
        actorRole: input.actor?.role ?? 'OWNER',
        action: addedBeds.length > 0 && monthlyRentOverride !== undefined ? 'BED_ADDED' : 'ROOM_CAPACITY_CHANGED',
        module: 'ROOM',
        eventCategory: 'UPDATE',
        entityType: 'ROOM',
        entityId: room.id,
        previousValue: { capacity: roomBeds.length },
        newValue: { capacity: beds.length, addedCount: addedBeds.length },
        metadata: {
          propertyId: room.propertyId,
          roomNumber: room.roomNumber,
          previousCapacity: roomBeds.length,
          newCapacity: beds.length,
          addedCount: addedBeds.length,
        },
      });
    }

    return {
      capacity: beds.length,
      occupiedBeds: occupiedBedIds.size,
      availableBeds: beds.filter((bed) => bed.status === 'VACANT' && !occupiedBedIds.has(bed.id)).length,
      beds,
      addedBeds,
    };
  });
}

export function setRoomCapacity(input: RoomCapacityInput & { capacity: number }) {
  return changeCapacity(input, input.capacity);
}

export async function addRoomBeds(
  input: RoomCapacityInput & { count: number; monthlyRentOverride?: number | null }
) {
  if (!Number.isInteger(input.count) || input.count < 1) {
    throw new RoomCapacityError(400, 'Bed count must be at least one.');
  }

  return changeCapacity(
    input,
    (currentCapacity) => currentCapacity + input.count,
    input.monthlyRentOverride ?? null
  );
}
