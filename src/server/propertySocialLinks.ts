import { and, desc, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import {
  EMPTY_PROPERTY_PUBLIC_EXTRAS,
  EMPTY_PROPERTY_SOCIAL_LINKS,
  normalizeManualVacantBeds,
  type PropertyPublicExtras,
  type PropertySocialLinks,
  sanitizePropertySocialLinks,
} from '../lib/socialLinks.ts';

export const PROPERTY_SOCIAL_ENTITY_TYPE = 'PROPERTY_SOCIAL_LINKS';
export const PROPERTY_SOCIAL_ACTION = 'PROPERTY_SOCIAL_LINKS_UPDATED';

type DbExecutor = Pick<typeof db, 'select'>;

export async function loadPropertyPublicExtrasMap(
  executor: DbExecutor,
  propertyIds: number[]
): Promise<Map<number, PropertyPublicExtras>> {
  const uniqueIds = Array.from(
    new Set(propertyIds.filter((id) => Number.isSafeInteger(id) && id > 0))
  );
  const result = new Map<number, PropertyPublicExtras>();
  if (uniqueIds.length === 0) return result;

  const rows = await executor
    .select({
      entityId: schema.auditLogs.entityId,
      metadata: schema.auditLogs.metadata,
    })
    .from(schema.auditLogs)
    .where(
      and(
        eq(schema.auditLogs.entityType, PROPERTY_SOCIAL_ENTITY_TYPE),
        eq(schema.auditLogs.action, PROPERTY_SOCIAL_ACTION),
        inArray(
          schema.auditLogs.entityId,
          uniqueIds.map((id) => String(id))
        )
      )
    )
    .orderBy(desc(schema.auditLogs.id));

  for (const row of rows) {
    const propId = Number(row.entityId);
    if (!Number.isSafeInteger(propId) || result.has(propId)) continue;
    const meta = row.metadata ?? {};
    result.set(propId, {
      ...sanitizePropertySocialLinks({
        instagramUrl: meta.instagramUrl,
        facebookUrl: meta.facebookUrl,
        youtubeUrl: meta.youtubeUrl,
      }),
      manualVacantBeds: normalizeManualVacantBeds(meta.manualVacantBeds),
    });
  }

  for (const id of uniqueIds) {
    if (!result.has(id)) {
      result.set(id, { ...EMPTY_PROPERTY_PUBLIC_EXTRAS });
    }
  }

  return result;
}

export async function loadPropertySocialLinksMap(
  executor: DbExecutor,
  propertyIds: number[]
): Promise<Map<number, PropertySocialLinks>> {
  const extrasMap = await loadPropertyPublicExtrasMap(executor, propertyIds);
  const result = new Map<number, PropertySocialLinks>();
  for (const [id, extras] of extrasMap.entries()) {
    result.set(id, {
      instagramUrl: extras.instagramUrl || EMPTY_PROPERTY_SOCIAL_LINKS.instagramUrl,
      facebookUrl: extras.facebookUrl || EMPTY_PROPERTY_SOCIAL_LINKS.facebookUrl,
      youtubeUrl: extras.youtubeUrl || EMPTY_PROPERTY_SOCIAL_LINKS.youtubeUrl,
    });
  }
  return result;
}
