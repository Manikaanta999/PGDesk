import { inArray } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import {
  extractUploadedFileIdFromPath,
  splitPropertyMedia,
  type UploadedMediaMeta,
} from '../lib/propertyMedia.ts';

export async function loadUploadedMediaMetaMap(
  mediaArrays: ReadonlyArray<readonly string[]>,
  executor: Pick<typeof db, 'select'> = db
): Promise<Map<number, UploadedMediaMeta>> {
  const fileIds = new Set<number>();
  for (const list of mediaArrays) {
    if (!Array.isArray(list)) continue;
    for (const rawUrl of list) {
      const id = extractUploadedFileIdFromPath(rawUrl);
      if (id !== null) fileIds.add(id);
    }
  }
  const map = new Map<number, UploadedMediaMeta>();
  if (fileIds.size === 0) return map;

  const rows = await executor
    .select({
      id: schema.uploadedFiles.id,
      category: schema.uploadedFiles.category,
      mimeType: schema.uploadedFiles.mimeType,
    })
    .from(schema.uploadedFiles)
    .where(inArray(schema.uploadedFiles.id, [...fileIds]));

  for (const row of rows) {
    map.set(row.id, { category: row.category, mimeType: row.mimeType });
  }
  return map;
}

export { splitPropertyMedia };
