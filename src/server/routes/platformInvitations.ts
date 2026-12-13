import { and, desc, eq, gte, ilike, isNull, lte, ne, or, sql } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import { PLATFORM_ORG_SLUG } from '../../lib/platformAuth.ts';
import { resolvePlatformInvitationStatus } from '../platformInvitationPolicy.ts';
import { logServerError } from '../safeLogger.ts';

const querySchema = z.object({
  organizationId: z.coerce.number().int().positive().optional(),
  search: z.string().trim().max(120).default(''),
  status: z.enum(['PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED', 'ALL']).default('ALL'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(25),
}).strict();

export function createPlatformInvitationListHandler() {
  return async (req: Request, res: Response) => {
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid invitation filters.' });
    const { organizationId, search, status, page, limit } = parsed.data;
    const now = new Date();
    const where = [eq(schema.invitations.role, 'OWNER'), ne(schema.organizations.slug, PLATFORM_ORG_SLUG)];
    if (organizationId) where.push(eq(schema.invitations.organizationId, organizationId));
    if (search) {
      const safe = search.replace(/[\\%_]/g, '\\$&');
      const pattern = `%${safe}%`;
      where.push(or(ilike(schema.organizations.name, pattern), ilike(schema.invitations.email, pattern), ilike(schema.invitations.name, pattern))!);
    }
    switch (status) {
      case 'PENDING': where.push(isNull(schema.invitations.acceptedAt), isNull(schema.invitations.revokedAt), isNull(schema.invitations.expiredAt), gte(schema.invitations.expiresAt, now)); break;
      case 'ACCEPTED': where.push(sql`${schema.invitations.acceptedAt} IS NOT NULL`); break;
      case 'REVOKED': where.push(sql`${schema.invitations.revokedAt} IS NOT NULL`); break;
      case 'EXPIRED': where.push(isNull(schema.invitations.acceptedAt), isNull(schema.invitations.revokedAt), or(sql`${schema.invitations.expiredAt} IS NOT NULL`, lte(schema.invitations.expiresAt, now))!); break;
      case 'ALL': break;
    }
    try {
      const condition = and(...where);
      const [rows, counts] = await Promise.all([
        db.select({ id: schema.invitations.id, organizationId: schema.invitations.organizationId, organizationName: schema.organizations.name,
          name: schema.invitations.name, email: schema.invitations.email, createdAt: schema.invitations.createdAt, expiresAt: schema.invitations.expiresAt,
          acceptedAt: schema.invitations.acceptedAt, revokedAt: schema.invitations.revokedAt, expiredAt: schema.invitations.expiredAt,
          ownerActivated: sql<boolean>`coalesce(${schema.users.isActive}, false)`, ownerLastLoginAt: schema.users.lastLoginAt })
          .from(schema.invitations).innerJoin(schema.organizations, eq(schema.invitations.organizationId, schema.organizations.id))
          .leftJoin(schema.users, and(eq(schema.users.organizationId, schema.invitations.organizationId), eq(schema.users.role, 'OWNER'), sql`lower(${schema.users.email}) = lower(${schema.invitations.email})`))
          .where(condition).orderBy(desc(schema.invitations.createdAt), desc(schema.invitations.id)).limit(limit).offset((page - 1) * limit),
        db.select({ total: sql<number>`count(*)::int` }).from(schema.invitations).innerJoin(schema.organizations, eq(schema.invitations.organizationId, schema.organizations.id)).where(condition),
      ]);
      const invitations = rows.map(row => ({ ...row,
        status: resolvePlatformInvitationStatus(row, now),
        ownerActivated: row.acceptedAt ? row.ownerActivated : false,
      }));
      return res.json({ invitations, total: counts[0]?.total ?? 0, page, limit });
    } catch (error) {
      logServerError('platform.invitations_list_failed', error, { req, res });
      return res.status(500).json({ error: 'Invitation history is unavailable.' });
    }
  };
}
