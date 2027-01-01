import crypto from 'node:crypto';
import { and, eq, inArray, isNull, lt, ne } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { recordAuditTx } from './audit.ts';
import { resolveStorageProvider } from '../lib/storage.ts';
import { parseUploadedFileId } from './routes/authorization.ts';
import { decryptBinaryEnvelope, isEncryptedEnvelopeBuffer } from '../lib/encryption.ts';
import { loadEncryptionKeyringSafely, organizationKeyStore } from './fileEncryption.ts';

export const CONFIRMATION_TOKEN_TTL_DAYS = 7;
export const AUTO_CONFIRM_HOURS = 72;

export function hashPaymentConfirmationToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
}

export function createPaymentConfirmationToken(now: Date = new Date()): {
  rawToken: string;
  tokenHash: string;
  expiresAt: Date;
} {
  const rawToken = crypto.randomBytes(24).toString('base64url');
  return {
    rawToken,
    tokenHash: hashPaymentConfirmationToken(rawToken),
    expiresAt: new Date(now.getTime() + CONFIRMATION_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000),
  };
}

export function buildReceiptConfirmationUrl(
  rawToken: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const path = `/receipt-confirm?token=${encodeURIComponent(rawToken)}`;
  const appUrl = (env.APP_URL || '').trim().replace(/\/$/, '');
  return appUrl ? `${appUrl}${path}` : path;
}

export async function autoConfirmExpiredPendingPayments(
  database: typeof db = db,
  now: Date = new Date(),
  auditWriter: typeof recordAuditTx = recordAuditTx
): Promise<number> {
  const cutoff = new Date(now.getTime() - AUTO_CONFIRM_HOURS * 60 * 60 * 1000);

  return database.transaction(async (tx) => {
    const candidates = await tx
      .select({
        id: schema.payments.id,
        organizationId: schema.payments.organizationId,
        invoiceId: schema.payments.invoiceId,
        tenantId: schema.payments.tenantId,
      })
      .from(schema.payments)
      .where(
        and(
          eq(schema.payments.approvalStatus, 'APPROVED'),
          ne(schema.payments.source, 'REVERSAL'),
          eq(schema.payments.studentConfirmationStatus, 'PENDING'),
          lt(schema.payments.createdAt, cutoff)
        )
      )
      .limit(200);

    if (candidates.length === 0) return 0;

    const candidateIds = candidates.map((c) => c.id);
    const updated = await tx
      .update(schema.payments)
      .set({
        studentConfirmationStatus: 'AUTO_CONFIRMED',
        studentConfirmationMethod: 'AUTO_72H',
        studentConfirmedAt: now,
        confirmationTokenHash: null,
        confirmationTokenExpiresAt: null,
        updatedAt: now,
      })
      .where(
        and(
          inArray(schema.payments.id, candidateIds),
          eq(schema.payments.studentConfirmationStatus, 'PENDING')
        )
      )
      .returning({
        id: schema.payments.id,
        organizationId: schema.payments.organizationId,
        invoiceId: schema.payments.invoiceId,
      });

    for (const row of updated) {
      await auditWriter(tx, {
        organizationId: row.organizationId,
        actorUserId: null,
        actorName: 'Auto-Confirmation Sweep',
        actorRole: 'SYSTEM',
        action: 'PAYMENT_AUTO_CONFIRMED_72H',
        module: 'PAYMENT',
        eventCategory: 'FINANCIAL',
        entityType: 'PAYMENT',
        entityId: row.id,
        idempotencyKey: `auto-confirm-72h:${row.id}`,
        metadata: {
          invoiceId: row.invoiceId,
          method: 'AUTO_72H',
        },
      });
    }

    return updated.length;
  });
}

export async function loadSignatureImageBytesForReceipt(
  database: typeof db,
  organizationId: number,
  signatureUrl: string | null | undefined
): Promise<{ mimeType: string; bytes: Buffer } | null> {
  const fileId = parseUploadedFileId(signatureUrl);
  if (fileId === null) return null;

  const [file] = await database
    .select()
    .from(schema.uploadedFiles)
    .where(
      and(
        eq(schema.uploadedFiles.id, fileId),
        eq(schema.uploadedFiles.organizationId, organizationId),
        eq(schema.uploadedFiles.status, 'READY'),
        isNull(schema.uploadedFiles.deletedAt)
      )
    )
    .limit(1);

  if (!file || (file.mimeType !== 'image/png' && file.mimeType !== 'image/jpeg')) {
    return null;
  }

  try {
    const provider = resolveStorageProvider(file.provider);
    let rawBuffer: Buffer | null = null;
    if (provider.readFileBuffer) {
      rawBuffer = await provider.readFileBuffer(file.storageKey);
    }
    if (!rawBuffer && file.contentBase64) {
      rawBuffer = Buffer.from(file.contentBase64, 'base64');
    }
    if (!rawBuffer) return null;

    if (file.encryptionVersion >= 1 || isEncryptedEnvelopeBuffer(rawBuffer)) {
      const keyring = loadEncryptionKeyringSafely();
      const keyVersion = file.encryptionKeyVersion ?? 1;
      const orgKey = await organizationKeyStore.getDataKeyByVersion(
        file.organizationId,
        keyVersion,
        keyring
      );
      if (!orgKey) return null;
      const decrypted = decryptBinaryEnvelope(rawBuffer, orgKey.dataKey, {
        organizationId: file.organizationId,
        storageKey: file.storageKey,
        category: file.category,
        expectedKeyVersion: file.encryptionKeyVersion ?? undefined,
      });
      return { mimeType: file.mimeType, bytes: decrypted };
    }

    return { mimeType: file.mimeType, bytes: rawBuffer };
  } catch {
    return null;
  }
}
