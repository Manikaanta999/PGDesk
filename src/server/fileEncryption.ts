import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import {
  generateOrganizationDataKey,
  loadEncryptionKeyring,
  rewrapOrganizationDataKey,
  unwrapOrganizationDataKey,
  wrapOrganizationDataKey,
  type EncryptionKeyring,
  type WrappedDataKey,
} from '../lib/encryption.ts';

export type OrganizationEncryptionKeyRow = typeof schema.organizationEncryptionKeys.$inferSelect;

export interface ResolvedOrganizationDataKey {
  organizationId: number;
  keyVersion: number;
  dataKey: Buffer;
  wrappingKeyVersion: string;
}

export interface OrganizationKeyStore {
  getOrCreateActiveKey(
    organizationId: number,
    keyring: EncryptionKeyring
  ): Promise<ResolvedOrganizationDataKey>;
  getDataKeyByVersion(
    organizationId: number,
    keyVersion: number,
    keyring: EncryptionKeyring
  ): Promise<ResolvedOrganizationDataKey | null>;
  rewrapOrganizationDataKeys(
    keyring: EncryptionKeyring,
    targetVersion?: string
  ): Promise<{ updatedCount: number }>;
  rotateOrganizationDataKey(
    organizationId: number,
    keyring: EncryptionKeyring
  ): Promise<ResolvedOrganizationDataKey>;
}

export class EncryptionServiceUnavailableError extends Error {
  constructor(message = 'Private document encryption service is unavailable.') {
    super(message);
    this.name = 'EncryptionServiceUnavailableError';
  }
}

export function loadEncryptionKeyringSafely(
  loader: () => EncryptionKeyring = () => loadEncryptionKeyring()
): EncryptionKeyring {
  try {
    return loader();
  } catch {
    throw new EncryptionServiceUnavailableError(
      'Private document encryption service is unavailable.'
    );
  }
}

function unwrapKeyRow(
  row: Pick<OrganizationEncryptionKeyRow, 'organizationId' | 'keyVersion' | 'wrappedKey' | 'wrappingKeyVersion'>,
  keyring: EncryptionKeyring
): ResolvedOrganizationDataKey {
  if (!keyring.keys.has(row.wrappedKey.wrappingKeyVersion)) {
    throw new EncryptionServiceUnavailableError(
      'Private document encryption key version is unavailable.'
    );
  }
  const dataKey = unwrapOrganizationDataKey(row.wrappedKey, keyring);
  return {
    organizationId: row.organizationId,
    keyVersion: row.keyVersion,
    dataKey,
    wrappingKeyVersion: row.wrappingKeyVersion,
  };
}

export function createDatabaseOrganizationKeyStore(
  database: typeof db = db
): OrganizationKeyStore {
  return {
    async getOrCreateActiveKey(
      organizationId: number,
      keyring: EncryptionKeyring
    ): Promise<ResolvedOrganizationDataKey> {
      const [existing] = await database
        .select()
        .from(schema.organizationEncryptionKeys)
        .where(
          and(
            eq(schema.organizationEncryptionKeys.organizationId, organizationId),
            eq(schema.organizationEncryptionKeys.status, 'ACTIVE')
          )
        )
        .limit(1);

      if (existing) {
        return unwrapKeyRow(existing, keyring);
      }

      return database.transaction(async (tx) => {
        const [org] = await tx
          .select({ id: schema.organizations.id })
          .from(schema.organizations)
          .where(eq(schema.organizations.id, organizationId))
          .for('update')
          .limit(1);

        if (!org) {
          throw new Error('Organization not found.');
        }

        const [activeInTx] = await tx
          .select()
          .from(schema.organizationEncryptionKeys)
          .where(
            and(
              eq(schema.organizationEncryptionKeys.organizationId, organizationId),
              eq(schema.organizationEncryptionKeys.status, 'ACTIVE')
            )
          )
          .for('update')
          .limit(1);

        if (activeInTx) {
          return unwrapKeyRow(activeInTx, keyring);
        }

        const [latest] = await tx
          .select({ keyVersion: schema.organizationEncryptionKeys.keyVersion })
          .from(schema.organizationEncryptionKeys)
          .where(eq(schema.organizationEncryptionKeys.organizationId, organizationId))
          .orderBy(desc(schema.organizationEncryptionKeys.keyVersion))
          .limit(1);

        const nextKeyVersion = (latest?.keyVersion ?? 0) + 1;
        const dataKey = generateOrganizationDataKey();
        const wrappedKey = wrapOrganizationDataKey(dataKey, keyring);

        const [inserted] = await tx
          .insert(schema.organizationEncryptionKeys)
          .values({
            organizationId,
            keyVersion: nextKeyVersion,
            wrappedKey,
            wrappingKeyVersion: wrappedKey.wrappingKeyVersion,
            status: 'ACTIVE',
          })
          .onConflictDoNothing()
          .returning();

        if (!inserted) {
          const [concurrentActive] = await tx
            .select()
            .from(schema.organizationEncryptionKeys)
            .where(
              and(
                eq(schema.organizationEncryptionKeys.organizationId, organizationId),
                eq(schema.organizationEncryptionKeys.status, 'ACTIVE')
              )
            )
            .limit(1);
          if (!concurrentActive) {
            throw new Error('Failed to provision organization encryption key.');
          }
          return unwrapKeyRow(concurrentActive, keyring);
        }

        return {
          organizationId,
          keyVersion: inserted.keyVersion,
          dataKey,
          wrappingKeyVersion: inserted.wrappingKeyVersion,
        };
      });
    },

    async getDataKeyByVersion(
      organizationId: number,
      keyVersion: number,
      keyring: EncryptionKeyring
    ): Promise<ResolvedOrganizationDataKey | null> {
      const [row] = await database
        .select()
        .from(schema.organizationEncryptionKeys)
        .where(
          and(
            eq(schema.organizationEncryptionKeys.organizationId, organizationId),
            eq(schema.organizationEncryptionKeys.keyVersion, keyVersion),
            inArray(schema.organizationEncryptionKeys.status, ['ACTIVE', 'RETIRED'])
          )
        )
        .limit(1);

      if (!row) {
        return null;
      }
      return unwrapKeyRow(row, keyring);
    },

    async rewrapOrganizationDataKeys(
      keyring: EncryptionKeyring,
      targetVersion: string = keyring.activeVersion
    ): Promise<{ updatedCount: number }> {
      if (!keyring.keys.has(targetVersion)) {
        throw new EncryptionServiceUnavailableError(
          'Target encryption key version is unavailable.'
        );
      }

      const rows = await database
        .select()
        .from(schema.organizationEncryptionKeys)
        .where(ne(schema.organizationEncryptionKeys.wrappingKeyVersion, targetVersion));

      let updatedCount = 0;
      const now = new Date();
      for (const row of rows) {
        if (!keyring.keys.has(row.wrappedKey.wrappingKeyVersion)) {
          throw new EncryptionServiceUnavailableError(
            'Source encryption key version is unavailable for rewrap.'
          );
        }
        const rewrapped = rewrapOrganizationDataKey(row.wrappedKey, keyring, targetVersion);
        const [updated] = await database
          .update(schema.organizationEncryptionKeys)
          .set({
            wrappedKey: rewrapped,
            wrappingKeyVersion: targetVersion,
            rotatedAt: now,
          })
          .where(
            and(
              eq(schema.organizationEncryptionKeys.id, row.id),
              eq(schema.organizationEncryptionKeys.wrappingKeyVersion, row.wrappingKeyVersion)
            )
          )
          .returning({ id: schema.organizationEncryptionKeys.id });
        if (updated) {
          updatedCount += 1;
        }
      }
      return { updatedCount };
    },

    async rotateOrganizationDataKey(
      organizationId: number,
      keyring: EncryptionKeyring
    ): Promise<ResolvedOrganizationDataKey> {
      return database.transaction(async (tx) => {
        const [org] = await tx
          .select({ id: schema.organizations.id })
          .from(schema.organizations)
          .where(eq(schema.organizations.id, organizationId))
          .for('update')
          .limit(1);

        if (!org) {
          throw new Error('Organization not found.');
        }

        const existingKeys = await tx
          .select()
          .from(schema.organizationEncryptionKeys)
          .where(eq(schema.organizationEncryptionKeys.organizationId, organizationId))
          .orderBy(desc(schema.organizationEncryptionKeys.keyVersion))
          .for('update');

        const now = new Date();
        const maxVersion = existingKeys[0]?.keyVersion ?? 0;

        await tx
          .update(schema.organizationEncryptionKeys)
          .set({ status: 'RETIRED', rotatedAt: now })
          .where(
            and(
              eq(schema.organizationEncryptionKeys.organizationId, organizationId),
              eq(schema.organizationEncryptionKeys.status, 'ACTIVE')
            )
          );

        const nextKeyVersion = maxVersion + 1;
        const dataKey = generateOrganizationDataKey();
        const wrappedKey = wrapOrganizationDataKey(dataKey, keyring);

        const [inserted] = await tx
          .insert(schema.organizationEncryptionKeys)
          .values({
            organizationId,
            keyVersion: nextKeyVersion,
            wrappedKey,
            wrappingKeyVersion: wrappedKey.wrappingKeyVersion,
            status: 'ACTIVE',
          })
          .returning();

        return {
          organizationId,
          keyVersion: inserted.keyVersion,
          dataKey,
          wrappingKeyVersion: inserted.wrappingKeyVersion,
        };
      });
    },
  };
}

export function createInMemoryOrganizationKeyStore(
  initialRows: Array<{
    organizationId: number;
    keyVersion: number;
    wrappedKey: WrappedDataKey;
    wrappingKeyVersion: string;
    status: 'ACTIVE' | 'RETIRED';
    createdAt?: Date;
    rotatedAt?: Date | null;
  }> = []
): OrganizationKeyStore & { rows: OrganizationEncryptionKeyRow[] } {
  let nextId = 1;
  const rows: OrganizationEncryptionKeyRow[] = initialRows.map((row) => ({
    id: nextId++,
    organizationId: row.organizationId,
    keyVersion: row.keyVersion,
    wrappedKey: row.wrappedKey,
    wrappingKeyVersion: row.wrappingKeyVersion,
    status: row.status,
    createdAt: row.createdAt ?? new Date(),
    rotatedAt: row.rotatedAt ?? null,
  }));

  return {
    rows,
    async getOrCreateActiveKey(organizationId, keyring) {
      const existing = rows.find(
        (r) => r.organizationId === organizationId && r.status === 'ACTIVE'
      );
      if (existing) {
        return unwrapKeyRow(existing, keyring);
      }
      const maxVersion = rows
        .filter((r) => r.organizationId === organizationId)
        .reduce((max, r) => Math.max(max, r.keyVersion), 0);
      const nextKeyVersion = maxVersion + 1;
      const dataKey = generateOrganizationDataKey();
      const wrappedKey = wrapOrganizationDataKey(dataKey, keyring);
      rows.push({
        id: nextId++,
        organizationId,
        keyVersion: nextKeyVersion,
        wrappedKey,
        wrappingKeyVersion: wrappedKey.wrappingKeyVersion,
        status: 'ACTIVE',
        createdAt: new Date(),
        rotatedAt: null,
      });
      return {
        organizationId,
        keyVersion: nextKeyVersion,
        dataKey,
        wrappingKeyVersion: wrappedKey.wrappingKeyVersion,
      };
    },

    async getDataKeyByVersion(organizationId, keyVersion, keyring) {
      const row = rows.find(
        (r) =>
          r.organizationId === organizationId &&
          r.keyVersion === keyVersion &&
          (r.status === 'ACTIVE' || r.status === 'RETIRED')
      );
      if (!row) return null;
      return unwrapKeyRow(row, keyring);
    },

    async rewrapOrganizationDataKeys(keyring, targetVersion = keyring.activeVersion) {
      if (!keyring.keys.has(targetVersion)) {
        throw new EncryptionServiceUnavailableError(
          'Target encryption key version is unavailable.'
        );
      }
      let updatedCount = 0;
      const now = new Date();
      for (const row of rows) {
        if (row.wrappingKeyVersion === targetVersion) continue;
        if (!keyring.keys.has(row.wrappedKey.wrappingKeyVersion)) {
          throw new EncryptionServiceUnavailableError(
            'Source encryption key version is unavailable for rewrap.'
          );
        }
        row.wrappedKey = rewrapOrganizationDataKey(row.wrappedKey, keyring, targetVersion);
        row.wrappingKeyVersion = targetVersion;
        row.rotatedAt = now;
        updatedCount += 1;
      }
      return { updatedCount };
    },

    async rotateOrganizationDataKey(organizationId, keyring) {
      const now = new Date();
      let maxVersion = 0;
      for (const row of rows) {
        if (row.organizationId === organizationId) {
          maxVersion = Math.max(maxVersion, row.keyVersion);
          if (row.status === 'ACTIVE') {
            row.status = 'RETIRED';
            row.rotatedAt = now;
          }
        }
      }
      const nextKeyVersion = maxVersion + 1;
      const dataKey = generateOrganizationDataKey();
      const wrappedKey = wrapOrganizationDataKey(dataKey, keyring);
      rows.push({
        id: nextId++,
        organizationId,
        keyVersion: nextKeyVersion,
        wrappedKey,
        wrappingKeyVersion: wrappedKey.wrappingKeyVersion,
        status: 'ACTIVE',
        createdAt: now,
        rotatedAt: null,
      });
      return {
        organizationId,
        keyVersion: nextKeyVersion,
        dataKey,
        wrappingKeyVersion: wrappedKey.wrappingKeyVersion,
      };
    },
  };
}

export const organizationKeyStore = createDatabaseOrganizationKeyStore();
