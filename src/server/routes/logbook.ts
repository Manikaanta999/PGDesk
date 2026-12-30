import { and, desc, eq, gte, ilike, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { type RequestHandler, type Response, Router } from 'express';
import { db, schema } from '../../db/index.ts';
import {
  createDailyLogbookEntrySchema,
  voidDailyLogbookEntrySchema,
} from '../../lib/validation.ts';
import {
  type AuthRequest,
  canAccessProperty,
  getAllowedPropertyIds,
  requireAuth,
  requireRole,
} from '../../middleware/auth.ts';
import { resolvePropertyFilter } from './authorization.ts';
import {
  type AuditEventCategory,
  type AuditModule,
  recordAuditTx,
  redactAuditLogForRead,
} from '../audit.ts';
import {
  AUDIT_EVENT_CATEGORIES,
  AUDIT_MODULES,
  resolveIstDateWindow,
  resolveLogbookEntityUrl,
} from '../logbookActivity.ts';
import { isActiveHostelProperty } from '../historicalLogbookPolicy.ts';
import { logServerError } from '../safeLogger.ts';
import {
  acquireAdvisoryLockIfSupported,
  buildConflictPayload,
  extractRequestIdempotencyKey,
  isPgUniqueViolation,
} from '../utils/duplicatePrevention.ts';

export interface LogbookRouterDeps {
  database?: typeof db;
  authMiddleware?: RequestHandler;
}

export function createLogbookRouter(deps: LogbookRouterDeps = {}): Router {
  const database = deps.database ?? db;
  const authMw = deps.authMiddleware ?? requireAuth;
  const router = Router();

  router.use(authMw, requireRole('OWNER', 'MANAGER'));

  // GET /api/logbook/events — Unified filtered, searched & paginated operational/audit timeline
  router.get('/events', async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const page = Number(req.query.page ?? 1);
      const limit = Number(req.query.limit ?? 25);
      if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        return res.status(400).json({ error: 'Invalid pagination parameters.' });
      }

      const dateWindow = resolveIstDateWindow({
        preset: typeof req.query.datePreset === 'string' ? req.query.datePreset : 'ALL',
        fromDate: typeof req.query.fromDate === 'string' ? req.query.fromDate : undefined,
        toDate: typeof req.query.toDate === 'string' ? req.query.toDate : undefined,
      });
      if (!dateWindow.ok) {
        return res.status(400).json({ error: dateWindow.error });
      }

      const moduleFilter =
        typeof req.query.module === 'string' && req.query.module.trim()
          ? req.query.module.trim().toUpperCase()
          : '';
      if (moduleFilter && !AUDIT_MODULES.includes(moduleFilter as AuditModule)) {
        return res.status(400).json({ error: 'Invalid module filter.' });
      }

      const categoryFilter =
        typeof req.query.category === 'string' && req.query.category.trim()
          ? req.query.category.trim().toUpperCase()
          : '';
      if (categoryFilter && !AUDIT_EVENT_CATEGORIES.includes(categoryFilter as AuditEventCategory)) {
        return res.status(400).json({ error: 'Invalid event category filter.' });
      }

      const actorUserIdParam =
        typeof req.query.actorUserId === 'string' && req.query.actorUserId.trim()
          ? req.query.actorUserId.trim()
          : '';
      let actorUserId: number | null = null;
      let systemOnly = false;
      if (actorUserIdParam === 'SYSTEM') {
        systemOnly = true;
      } else if (actorUserIdParam) {
        const parsedActor = Number(actorUserIdParam);
        if (!Number.isSafeInteger(parsedActor) || parsedActor < 1) {
          return res.status(400).json({ error: 'Invalid actorUserId filter.' });
        }
        actorUserId = parsedActor;
      }

      const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 120) : '';

      const orgProps = await database
        .select({
          id: schema.properties.id,
          name: schema.properties.name,
          recordStatus: schema.properties.recordStatus,
        })
        .from(schema.properties)
        .where(and(eq(schema.properties.organizationId, user.organizationId), isNull(schema.properties.deletedAt)));

      const allowedIds = getAllowedPropertyIds(
        user,
        orgProps.map((p) => p.id)
      );
      const propFilter = resolvePropertyFilter(
        typeof req.query.propertyId === 'string' ? req.query.propertyId : undefined,
        allowedIds
      );
      if (propFilter.kind === 'invalid') {
        return res.status(400).json({ error: 'Invalid propertyId filter.' });
      }
      if (propFilter.kind === 'forbidden') {
        return res.status(403).json({ error: 'Access denied to this property.' });
      }

      if (user.role === 'MANAGER' && allowedIds.length === 0) {
        return res.json({
          events: [],
          total: 0,
          page,
          limit,
          facets: { properties: [], actors: [], modules: AUDIT_MODULES, categories: AUDIT_EVENT_CATEGORIES },
        });
      }

      const propNameMap = new Map(orgProps.map((p) => [p.id, p.name]));
      const filters = [eq(schema.auditLogs.organizationId, user.organizationId)];

      if (propFilter.kind === 'selected') {
        filters.push(eq(schema.auditLogs.propertyId, propFilter.propertyId));
      } else if (user.role === 'MANAGER') {
        filters.push(inArray(schema.auditLogs.propertyId, allowedIds));
      }

      if (dateWindow.startUtc) {
        filters.push(gte(schema.auditLogs.createdAt, dateWindow.startUtc));
      }
      if (dateWindow.endExclusiveUtc) {
        filters.push(lt(schema.auditLogs.createdAt, dateWindow.endExclusiveUtc));
      }
      if (moduleFilter) {
        filters.push(eq(schema.auditLogs.module, moduleFilter));
      }
      if (categoryFilter) {
        filters.push(eq(schema.auditLogs.eventCategory, categoryFilter));
      }
      if (systemOnly) {
        filters.push(isNull(schema.auditLogs.actorUserId));
      } else if (actorUserId !== null) {
        filters.push(eq(schema.auditLogs.actorUserId, actorUserId));
      }
      if (search) {
        const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
        filters.push(
          or(
            ilike(schema.auditLogs.description, pattern),
            ilike(schema.auditLogs.action, pattern),
            ilike(schema.auditLogs.actorName, pattern),
            ilike(schema.auditLogs.entityType, pattern),
            ilike(schema.auditLogs.entityId, pattern),
            sql`${schema.auditLogs.correlationId} ILIKE ${pattern}`
          )!
        );
      }

      const whereClause = and(...filters);

      const [[countRow], rawRows, orgUsers] = await Promise.all([
        database
          .select({ total: sql<number>`count(*)::int` })
          .from(schema.auditLogs)
          .where(whereClause),
        database
          .select({
            id: schema.auditLogs.id,
            organizationId: schema.auditLogs.organizationId,
            propertyId: schema.auditLogs.propertyId,
            actorUserId: schema.auditLogs.actorUserId,
            actorName: schema.auditLogs.actorName,
            actorRole: schema.auditLogs.actorRole,
            action: schema.auditLogs.action,
            module: schema.auditLogs.module,
            eventCategory: schema.auditLogs.eventCategory,
            entityType: schema.auditLogs.entityType,
            entityId: schema.auditLogs.entityId,
            description: schema.auditLogs.description,
            previousValue: schema.auditLogs.previousValue,
            newValue: schema.auditLogs.newValue,
            correlationId: schema.auditLogs.correlationId,
            metadata: schema.auditLogs.metadata,
            createdAt: schema.auditLogs.createdAt,
          })
          .from(schema.auditLogs)
          .where(whereClause)
          .orderBy(desc(schema.auditLogs.createdAt), desc(schema.auditLogs.id))
          .limit(limit)
          .offset((page - 1) * limit),
        database
          .select({
            id: schema.users.id,
            name: schema.users.name,
            role: schema.users.role,
          })
          .from(schema.users)
          .where(
            and(
              eq(schema.users.organizationId, user.organizationId),
              inArray(schema.users.role, ['OWNER', 'MANAGER'])
            )
          ),
      ]);

      const events = rawRows.map((row) => {
        const redacted = redactAuditLogForRead(row);
        const resolvedPropId = redacted.propertyId;
        return {
          ...redacted,
          propertyName: resolvedPropId ? propNameMap.get(resolvedPropId) ?? null : null,
          entityUrl: resolveLogbookEntityUrl({
            action: redacted.action,
            entityType: redacted.entityType,
            entityId: redacted.entityId,
            propertyId: resolvedPropId,
          }),
        };
      });

      const scopedProps = orgProps.filter((p) => allowedIds.includes(p.id));
      return res.json({
        events,
        total: countRow?.total ?? 0,
        page,
        limit,
        facets: {
          properties: scopedProps.map((p) => ({ id: p.id, name: p.name })),
          actors: orgUsers,
          modules: AUDIT_MODULES,
          categories: AUDIT_EVENT_CATEGORIES,
        },
      });
    } catch (err) {
      logServerError('logbook.events_list_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to load activity logbook.' });
    }
  });

  // GET /api/logbook/entries — Operational hostel shift/visitor/incident log entries
  router.get('/entries', async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const page = Number(req.query.page ?? 1);
      const limit = Number(req.query.limit ?? 25);
      if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        return res.status(400).json({ error: 'Invalid pagination parameters.' });
      }

      const dateWindow = resolveIstDateWindow({
        preset: typeof req.query.datePreset === 'string' ? req.query.datePreset : 'ALL',
        fromDate: typeof req.query.fromDate === 'string' ? req.query.fromDate : undefined,
        toDate: typeof req.query.toDate === 'string' ? req.query.toDate : undefined,
      });
      if (!dateWindow.ok) {
        return res.status(400).json({ error: dateWindow.error });
      }

      const shift = typeof req.query.shift === 'string' ? req.query.shift.trim().toUpperCase() : '';
      const category = typeof req.query.category === 'string' ? req.query.category.trim().toUpperCase() : '';
      const includeVoided = req.query.includeVoided === 'true';
      const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 120) : '';

      const orgProps = await database
        .select({ id: schema.properties.id, name: schema.properties.name })
        .from(schema.properties)
        .where(and(eq(schema.properties.organizationId, user.organizationId), isNull(schema.properties.deletedAt)));

      const allowedIds = getAllowedPropertyIds(
        user,
        orgProps.map((p) => p.id)
      );
      const propFilter = resolvePropertyFilter(
        typeof req.query.propertyId === 'string' ? req.query.propertyId : undefined,
        allowedIds
      );
      if (propFilter.kind === 'invalid') {
        return res.status(400).json({ error: 'Invalid propertyId filter.' });
      }
      if (propFilter.kind === 'forbidden') {
        return res.status(403).json({ error: 'Access denied to this property.' });
      }

      if (allowedIds.length === 0) {
        return res.json({ entries: [], total: 0, page, limit });
      }

      const targetPropIds = propFilter.kind === 'selected' ? [propFilter.propertyId] : allowedIds;
      const filters = [
        eq(schema.dailyLogbookEntries.organizationId, user.organizationId),
        inArray(schema.dailyLogbookEntries.propertyId, targetPropIds),
      ];
      if (!includeVoided) {
        filters.push(eq(schema.dailyLogbookEntries.entryStatus, 'ACTIVE'));
      }
      if (shift) {
        filters.push(eq(schema.dailyLogbookEntries.shift, shift));
      }
      if (category) {
        filters.push(eq(schema.dailyLogbookEntries.category, category));
      }
      if (dateWindow.startYmd) {
        filters.push(gte(schema.dailyLogbookEntries.entryDate, dateWindow.startYmd));
      }
      if (dateWindow.endYmd) {
        filters.push(lte(schema.dailyLogbookEntries.entryDate, dateWindow.endYmd));
      }
      if (search) {
        const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
        filters.push(
          or(
            ilike(schema.dailyLogbookEntries.summary, pattern),
            ilike(schema.dailyLogbookEntries.details, pattern)
          )!
        );
      }

      const whereClause = and(...filters);
      const [[countRow], rows, orgUsers] = await Promise.all([
        database
          .select({ total: sql<number>`count(*)::int` })
          .from(schema.dailyLogbookEntries)
          .where(whereClause),
        database
          .select()
          .from(schema.dailyLogbookEntries)
          .where(whereClause)
          .orderBy(
            desc(schema.dailyLogbookEntries.entryDate),
            desc(schema.dailyLogbookEntries.createdAt),
            desc(schema.dailyLogbookEntries.id)
          )
          .limit(limit)
          .offset((page - 1) * limit),
        database
          .select({ id: schema.users.id, name: schema.users.name, role: schema.users.role })
          .from(schema.users)
          .where(eq(schema.users.organizationId, user.organizationId)),
      ]);

      const propNameMap = new Map(orgProps.map((p) => [p.id, p.name]));
      const userMap = new Map(orgUsers.map((u) => [u.id, u]));

      const entries = rows.map((r) => {
        const recorder = userMap.get(r.recordedByUserId);
        const voidedBy = r.voidedByUserId ? userMap.get(r.voidedByUserId) : null;
        return {
          ...r,
          propertyName: propNameMap.get(r.propertyId) ?? 'Hostel',
          recordedByName: recorder?.name ?? 'Staff',
          recordedByRole: recorder?.role ?? 'OWNER',
          voidedByName: voidedBy?.name ?? null,
        };
      });

      return res.json({
        entries,
        total: countRow?.total ?? 0,
        page,
        limit,
      });
    } catch (err) {
      logServerError('logbook.entries_list_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to load daily logbook entries.' });
    }
  });

  // POST /api/logbook/entries — Append an immutable shift/visitor/handover/incident note + correlated audit event
  router.post('/entries', async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const parsed = createDailyLogbookEntrySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid logbook entry' });
      }
      const data = parsed.data;
      if (!canAccessProperty(user, data.propertyId)) {
        return res.status(403).json({ error: 'Access denied to this property.' });
      }

      const { key: idempotencyKey, invalid: invalidKey } = extractRequestIdempotencyKey(
        req,
        data.idempotencyKey
      );
      if (invalidKey) {
        return res.status(400).json({ error: 'Idempotency-Key must be between 8 and 128 characters.' });
      }

      const txResult = await database.transaction(async (tx) => {
        await acquireAdvisoryLockIfSupported(tx, 'logbook-entry', data.propertyId);

        if (idempotencyKey) {
          const [replay] = await tx
            .select()
            .from(schema.dailyLogbookEntries)
            .where(
              and(
                eq(schema.dailyLogbookEntries.organizationId, user.organizationId),
                eq(schema.dailyLogbookEntries.idempotencyKey, idempotencyKey)
              )
            )
            .limit(1);
          if (replay) {
            return { entry: replay, idempotentReplay: true as const };
          }
        }

        const [prop] = await tx
          .select({
            id: schema.properties.id,
            name: schema.properties.name,
            recordStatus: schema.properties.recordStatus,
            deletedAt: schema.properties.deletedAt,
          })
          .from(schema.properties)
          .where(
            and(
              eq(schema.properties.id, data.propertyId),
              eq(schema.properties.organizationId, user.organizationId)
            )
          )
          .limit(1);
        if (!prop || prop.deletedAt) {
          return { errorStatus: 404 as const, error: 'Hostel not found.' };
        }
        if (!isActiveHostelProperty(prop)) {
          return {
            errorStatus: 409 as const,
            error: 'Archived or deleted hostels cannot record new daily logbook entries.',
          };
        }

        if (data.tenantId) {
          const [tenantRow] = await tx
            .select({ id: schema.tenants.id })
            .from(schema.tenants)
            .where(
              and(
                eq(schema.tenants.id, data.tenantId),
                eq(schema.tenants.organizationId, user.organizationId),
                eq(schema.tenants.propertyId, data.propertyId),
                isNull(schema.tenants.deletedAt)
              )
            )
            .limit(1);
          if (!tenantRow) {
            return { errorStatus: 404 as const, error: 'Selected student does not belong to this hostel.' };
          }
        }

        if (data.correctsEntryId) {
          const [priorEntry] = await tx
            .select({ id: schema.dailyLogbookEntries.id })
            .from(schema.dailyLogbookEntries)
            .where(
              and(
                eq(schema.dailyLogbookEntries.id, data.correctsEntryId),
                eq(schema.dailyLogbookEntries.organizationId, user.organizationId),
                eq(schema.dailyLogbookEntries.propertyId, data.propertyId)
              )
            )
            .limit(1);
          if (!priorEntry) {
            return { errorStatus: 404 as const, error: 'Referenced prior logbook entry was not found.' };
          }
        }

        const [created] = await tx
          .insert(schema.dailyLogbookEntries)
          .values({
            organizationId: user.organizationId,
            propertyId: data.propertyId,
            entryDate: data.entryDate,
            shift: data.shift,
            category: data.category,
            summary: data.summary,
            details: data.details || null,
            tenantId: data.tenantId ?? null,
            recordedByUserId: user.id,
            entryStatus: 'ACTIVE',
            correctsEntryId: data.correctsEntryId ?? null,
            idempotencyKey,
          })
          .returning();

        await recordAuditTx(tx, {
          organizationId: user.organizationId,
          propertyId: data.propertyId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'LOGBOOK_ENTRY_CREATED',
          module: 'LOGBOOK',
          eventCategory: 'MANUAL_NOTE',
          entityType: 'LOGBOOK_ENTRY',
          entityId: created.id,
          correlationId: idempotencyKey ?? `logentry-${created.id}`,
          idempotencyKey: `logentry-audit:${created.id}`,
          description: `${user.name} logged ${data.category.toLowerCase().replaceAll('_', ' ')} note in ${prop.name}: "${data.summary}"`,
          metadata: {
            propertyId: data.propertyId,
            entryDate: data.entryDate,
            shift: data.shift,
            category: data.category,
            tenantId: data.tenantId ?? null,
            correctsEntryId: data.correctsEntryId ?? null,
          },
        });

        return { entry: created, idempotentReplay: false as const };
      });

      if ('errorStatus' in txResult && txResult.errorStatus) {
        return res.status(txResult.errorStatus).json({ error: txResult.error });
      }

      return res.status(txResult.idempotentReplay ? 200 : 201).json({
        entry: txResult.entry,
        idempotentReplay: txResult.idempotentReplay,
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        return res.status(409).json(
          buildConflictPayload({
            error: 'Duplicate logbook entry prevented.',
            code: 'DUPLICATE_LOGBOOK_ENTRY',
          })
        );
      }
      logServerError('logbook.entry_create_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to save logbook entry.' });
    }
  });

  // POST /api/logbook/entries/:id/void — Explicit immutable voiding (no silent edits or deletions)
  router.post('/entries/:id/void', async (req: AuthRequest, res: Response) => {
    try {
      const user = req.user!;
      const entryId = Number(req.params.id);
      if (!Number.isSafeInteger(entryId) || entryId < 1) {
        return res.status(404).json({ error: 'Logbook entry not found.' });
      }
      const parsed = voidDailyLogbookEntrySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Void reason is required.' });
      }

      const txResult = await database.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(schema.dailyLogbookEntries)
          .where(
            and(
              eq(schema.dailyLogbookEntries.id, entryId),
              eq(schema.dailyLogbookEntries.organizationId, user.organizationId)
            )
          )
          .for('update')
          .limit(1);
        if (!existing) {
          return { kind: 'NOT_FOUND' as const };
        }
        if (!canAccessProperty(user, existing.propertyId)) {
          return { kind: 'FORBIDDEN' as const };
        }
        if (existing.entryStatus === 'VOIDED') {
          return { kind: 'ALREADY_VOIDED' as const, existing };
        }

        const now = new Date();
        const [updated] = await tx
          .update(schema.dailyLogbookEntries)
          .set({
            entryStatus: 'VOIDED',
            voidedAt: now,
            voidedByUserId: user.id,
            voidReason: parsed.data.reason,
            updatedAt: now,
          })
          .where(eq(schema.dailyLogbookEntries.id, existing.id))
          .returning();

        await recordAuditTx(tx, {
          organizationId: user.organizationId,
          propertyId: existing.propertyId,
          actorUserId: user.id,
          actorName: user.name,
          actorRole: user.role,
          action: 'LOGBOOK_ENTRY_VOIDED',
          module: 'LOGBOOK',
          eventCategory: 'DELETE',
          entityType: 'LOGBOOK_ENTRY',
          entityId: existing.id,
          idempotencyKey: `logentry-void:${existing.id}`,
          previousValue: { entryStatus: 'ACTIVE', summary: existing.summary },
          newValue: { entryStatus: 'VOIDED', voidReason: parsed.data.reason },
          metadata: {
            propertyId: existing.propertyId,
            entryDate: existing.entryDate,
            category: existing.category,
            reason: parsed.data.reason,
          },
        });

        return { kind: 'VOIDED' as const, entry: updated };
      });

      if (txResult.kind === 'NOT_FOUND') {
        return res.status(404).json({ error: 'Logbook entry not found.' });
      }
      if (txResult.kind === 'FORBIDDEN') {
        return res.status(403).json({ error: 'Access denied to this property.' });
      }
      if (txResult.kind === 'ALREADY_VOIDED') {
        return res.status(409).json({ error: 'This logbook entry has already been voided.' });
      }

      return res.json({ entry: txResult.entry });
    } catch (err) {
      logServerError('logbook.entry_void_failed', err, {
        req,
        res,
        actorId: req.user?.id,
        organizationId: req.user?.organizationId,
      });
      return res.status(500).json({ error: 'Failed to void logbook entry.' });
    }
  });

  return router;
}

export const logbookRouter = createLogbookRouter();
