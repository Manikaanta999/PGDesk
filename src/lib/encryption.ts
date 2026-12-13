import crypto from 'node:crypto';

const DATA_KEY_BYTES = 32;
const GCM_IV_BYTES = 12;
const GCM_AUTH_TAG_BYTES = 16;

export const PGDENC_MAGIC = Buffer.from('PGDENC', 'ascii');
export const PGDENC_ENVELOPE_VERSION = 1;
export const PGDENC_CIPHER_AES_256_GCM = 1;
export const PGDENC_HEADER_BYTES = 40;

export interface FileEncryptionContext {
  organizationId: number;
  storageKey: string;
  category: string;
  keyVersion: number;
}

export interface FileDecryptionContext {
  organizationId: number;
  storageKey: string;
  category: string;
  expectedKeyVersion?: number;
}

export interface EncryptionKeyring {
  activeVersion: string;
  keys: ReadonlyMap<string, Buffer>;
}

export interface WrappedDataKey {
  version: 1;
  wrappingKeyVersion: string;
  iv: string;
  authTag: string;
  ciphertext: string;
}

export interface EncryptedField {
  version: 1;
  iv: string;
  authTag: string;
  ciphertext: string;
}

function decodeKey(value: unknown, version: string): Buffer {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) {
    throw new Error(`Encryption key version "${version}" must be a canonical 32-byte base64url key.`);
  }
  const key = Buffer.from(value, 'base64url');
  if (key.length !== DATA_KEY_BYTES || key.toString('base64url') !== value) {
    throw new Error(`Encryption key version "${version}" must be a canonical 32-byte base64url key.`);
  }
  return key;
}

export function createEncryptionKeyring(
  serializedKeys: string | undefined,
  activeVersion: string | undefined
): EncryptionKeyring {
  if (!serializedKeys || !activeVersion) {
    throw new Error('PGDESK_ENCRYPTION_KEYS and PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION are required.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(serializedKeys);
  } catch {
    throw new Error('PGDESK_ENCRYPTION_KEYS must be a JSON object of versioned base64url keys.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('PGDESK_ENCRYPTION_KEYS must be a JSON object of versioned base64url keys.');
  }

  const entries = Object.entries(parsed);
  if (!entries.length || entries.some(([version]) => !/^[A-Za-z0-9._-]{1,32}$/.test(version))) {
    throw new Error('Encryption key versions must be non-empty identifiers.');
  }
  const keys = new Map(entries.map(([version, value]) => [version, decodeKey(value, version)]));
  if (!keys.has(activeVersion)) {
    throw new Error('The active encryption key version is not present in the keyring.');
  }
  return { activeVersion, keys };
}

export function loadEncryptionKeyring(env: NodeJS.ProcessEnv = process.env): EncryptionKeyring {
  return createEncryptionKeyring(
    env.PGDESK_ENCRYPTION_KEYS,
    env.PGDESK_ENCRYPTION_ACTIVE_KEY_VERSION
  );
}

function getKey(keyring: EncryptionKeyring, version: string): Buffer {
  const key = keyring.keys.get(version);
  if (!key || key.length !== DATA_KEY_BYTES) {
    throw new Error(`Encryption key version "${version}" is unavailable.`);
  }
  return key;
}

function encryptBuffer(
  plaintext: Buffer,
  key: Buffer,
  aad: Buffer
): { iv: string; authTag: string; ciphertext: string } {
  const iv = crypto.randomBytes(GCM_IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    iv: iv.toString('base64url'),
    authTag: cipher.getAuthTag().toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
  };
}

function decryptBuffer(
  record: { iv: string; authTag: string; ciphertext: string },
  key: Buffer,
  aad: Buffer
): Buffer {
  const decodeBase64Url = (value: string): Buffer => {
    if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error('Encrypted value is malformed.');
    const bytes = Buffer.from(value, 'base64url');
    if (bytes.toString('base64url') !== value) throw new Error('Encrypted value is malformed.');
    return bytes;
  };
  const iv = decodeBase64Url(record.iv);
  const authTag = decodeBase64Url(record.authTag);
  const ciphertext = decodeBase64Url(record.ciphertext);
  if (iv.length !== GCM_IV_BYTES || authTag.length !== 16) {
    throw new Error('Encrypted value is malformed.');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function generateOrganizationDataKey(): Buffer {
  return crypto.randomBytes(DATA_KEY_BYTES);
}

export function wrapOrganizationDataKey(dataKey: Buffer, keyring: EncryptionKeyring): WrappedDataKey {
  if (dataKey.length !== DATA_KEY_BYTES) throw new Error('Organization data keys must be 32 bytes.');
  const version = keyring.activeVersion;
  const encrypted = encryptBuffer(
    dataKey,
    getKey(keyring, version),
    Buffer.from(`pgdesk:wrapped-data-key:v1:${version}`)
  );
  return { version: 1, wrappingKeyVersion: version, ...encrypted };
}

export function unwrapOrganizationDataKey(
  wrapped: WrappedDataKey,
  keyring: EncryptionKeyring
): Buffer {
  if (wrapped.version !== 1) throw new Error('Unsupported wrapped data key version.');
  return decryptBuffer(
    wrapped,
    getKey(keyring, wrapped.wrappingKeyVersion),
    Buffer.from(`pgdesk:wrapped-data-key:v1:${wrapped.wrappingKeyVersion}`)
  );
}

export function encryptSensitiveField(
  plaintext: string,
  dataKey: Buffer,
  context: { organizationId: number; fieldName: string }
): EncryptedField {
  if (!Number.isSafeInteger(context.organizationId) || context.organizationId < 1 || !context.fieldName.trim()) {
    throw new Error('Encryption context requires an organization ID and field name.');
  }
  if (dataKey.length !== DATA_KEY_BYTES) throw new Error('Organization data keys must be 32 bytes.');
  const encrypted = encryptBuffer(
    Buffer.from(plaintext, 'utf8'),
    dataKey,
    Buffer.from(`pgdesk:field:v1:${context.organizationId}:${context.fieldName}`)
  );
  return { version: 1, ...encrypted };
}

export function decryptSensitiveField(
  encrypted: EncryptedField,
  dataKey: Buffer,
  context: { organizationId: number; fieldName: string }
): string {
  if (encrypted.version !== 1) throw new Error('Unsupported encrypted field version.');
  if (!Number.isSafeInteger(context.organizationId) || context.organizationId < 1 || !context.fieldName.trim()) {
    throw new Error('Encryption context requires an organization ID and field name.');
  }
  if (dataKey.length !== DATA_KEY_BYTES) throw new Error('Organization data keys must be 32 bytes.');
  return decryptBuffer(
    encrypted,
    dataKey,
    Buffer.from(`pgdesk:field:v1:${context.organizationId}:${context.fieldName}`)
  ).toString('utf8');
}

export function rewrapOrganizationDataKey(
  wrapped: WrappedDataKey,
  keyring: EncryptionKeyring,
  targetVersion: string = keyring.activeVersion
): WrappedDataKey {
  const dataKey = unwrapOrganizationDataKey(wrapped, keyring);
  const wrappingKey = getKey(keyring, targetVersion);
  const encrypted = encryptBuffer(
    dataKey,
    wrappingKey,
    Buffer.from(`pgdesk:wrapped-data-key:v1:${targetVersion}`)
  );
  return { version: 1, wrappingKeyVersion: targetVersion, ...encrypted };
}

export function isEncryptedEnvelopeBuffer(buf: Buffer): boolean {
  return (
    Buffer.isBuffer(buf) &&
    buf.length >= PGDENC_MAGIC.length &&
    buf.subarray(0, PGDENC_MAGIC.length).equals(PGDENC_MAGIC)
  );
}

export function buildFileEncryptionAad(context: FileEncryptionContext): Buffer {
  if (!Number.isSafeInteger(context.organizationId) || context.organizationId < 1) {
    throw new Error('File encryption context requires a valid organizationId.');
  }
  if (!context.storageKey || !context.storageKey.trim()) {
    throw new Error('File encryption context requires a storageKey.');
  }
  if (!context.category || !context.category.trim()) {
    throw new Error('File encryption context requires a category.');
  }
  if (
    !Number.isSafeInteger(context.keyVersion) ||
    context.keyVersion < 1 ||
    context.keyVersion > 0xffffffff
  ) {
    throw new Error('File encryption context requires a valid uint32 keyVersion >= 1.');
  }
  return Buffer.from(
    `pgdesk:file:v1:${context.organizationId}:${context.storageKey}:${context.category}:${context.keyVersion}`,
    'utf8'
  );
}

export function encryptBinaryEnvelope(
  plaintext: Buffer,
  dataKey: Buffer,
  context: FileEncryptionContext
): Buffer {
  if (!Buffer.isBuffer(plaintext)) {
    throw new Error('Plaintext payload must be a Buffer.');
  }
  if (!Buffer.isBuffer(dataKey) || dataKey.length !== DATA_KEY_BYTES) {
    throw new Error('Organization data keys must be 32 bytes.');
  }
  const aad = buildFileEncryptionAad(context);
  const iv = crypto.randomBytes(GCM_IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', dataKey, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  if (authTag.length !== GCM_AUTH_TAG_BYTES) {
    throw new Error('Unexpected GCM auth tag length.');
  }

  const header = Buffer.alloc(PGDENC_HEADER_BYTES);
  PGDENC_MAGIC.copy(header, 0);
  header.writeUInt8(PGDENC_ENVELOPE_VERSION, 6);
  header.writeUInt8(PGDENC_CIPHER_AES_256_GCM, 7);
  header.writeUInt32BE(context.keyVersion, 8);
  iv.copy(header, 12);
  authTag.copy(header, 24);

  return Buffer.concat([header, ciphertext]);
}

export function decryptBinaryEnvelope(
  envelope: Buffer,
  dataKey: Buffer,
  context: FileDecryptionContext
): Buffer {
  if (!Buffer.isBuffer(envelope) || envelope.length < PGDENC_HEADER_BYTES) {
    throw new Error('Encrypted file envelope is truncated or invalid.');
  }
  if (!Buffer.isBuffer(dataKey) || dataKey.length !== DATA_KEY_BYTES) {
    throw new Error('Organization data keys must be 32 bytes.');
  }
  if (!envelope.subarray(0, PGDENC_MAGIC.length).equals(PGDENC_MAGIC)) {
    throw new Error('Invalid encrypted file envelope magic bytes.');
  }

  const envelopeVersion = envelope.readUInt8(6);
  const cipherId = envelope.readUInt8(7);
  if (envelopeVersion !== PGDENC_ENVELOPE_VERSION) {
    throw new Error(`Unsupported encrypted file envelope version: ${envelopeVersion}.`);
  }
  if (cipherId !== PGDENC_CIPHER_AES_256_GCM) {
    throw new Error(`Unsupported encrypted file cipher suite: ${cipherId}.`);
  }

  const keyVersion = envelope.readUInt32BE(8);
  if (keyVersion < 1) {
    throw new Error('Encrypted file envelope has an invalid key version.');
  }
  if (context.expectedKeyVersion !== undefined) {
    if (
      !Number.isSafeInteger(context.expectedKeyVersion) ||
      context.expectedKeyVersion < 1 ||
      keyVersion !== context.expectedKeyVersion
    ) {
      throw new Error('Encrypted file envelope key version mismatch.');
    }
  }

  const aad = buildFileEncryptionAad({
    organizationId: context.organizationId,
    storageKey: context.storageKey,
    category: context.category,
    keyVersion,
  });
  const iv = envelope.subarray(12, 24);
  const authTag = envelope.subarray(24, 40);
  const ciphertext = envelope.subarray(40);

  const decipher = crypto.createDecipheriv('aes-256-gcm', dataKey, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
