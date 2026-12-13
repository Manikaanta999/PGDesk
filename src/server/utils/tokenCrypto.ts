import crypto from 'node:crypto';

const TOKEN_FORMAT_PREFIX = 'v1';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;

function parseEncryptionKey(raw: string | undefined): Buffer {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) {
    throw new Error('WHATSAPP_TOKEN_ENCRYPTION_KEY is not configured.');
  }

  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }

  let decoded: Buffer;
  try {
    decoded = Buffer.from(trimmed, trimmed.includes('-') || trimmed.includes('_') ? 'base64url' : 'base64');
  } catch {
    throw new Error('WHATSAPP_TOKEN_ENCRYPTION_KEY has an invalid encoding.');
  }

  if (decoded.length !== 32) {
    throw new Error('WHATSAPP_TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes.');
  }
  return decoded;
}

export function isWhatsAppTokenEncryptionConfigured(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  try {
    parseEncryptionKey(env.WHATSAPP_TOKEN_ENCRYPTION_KEY);
    return true;
  } catch {
    return false;
  }
}

export function encryptToken(
  plainText: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  if (typeof plainText !== 'string' || plainText.length === 0) {
    throw new Error('Token plaintext must be a non-empty string.');
  }
  const key = parseEncryptionKey(env.WHATSAPP_TOKEN_ENCRYPTION_KEY);
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    TOKEN_FORMAT_PREFIX,
    iv.toString('base64url'),
    authTag.toString('base64url'),
    encrypted.toString('base64url'),
  ].join(':');
}

export function decryptToken(
  cipherText: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  if (typeof cipherText !== 'string' || !cipherText.trim()) {
    throw new Error('Encrypted token payload is empty.');
  }
  const parts = cipherText.trim().split(':');
  if (parts.length !== 4 || parts[0] !== TOKEN_FORMAT_PREFIX) {
    throw new Error('Encrypted token payload format is invalid.');
  }

  const key = parseEncryptionKey(env.WHATSAPP_TOKEN_ENCRYPTION_KEY);
  const iv = Buffer.from(parts[1]!, 'base64url');
  const authTag = Buffer.from(parts[2]!, 'base64url');
  const payload = Buffer.from(parts[3]!, 'base64url');

  if (iv.length !== IV_LENGTH_BYTES || authTag.length !== AUTH_TAG_LENGTH_BYTES || payload.length === 0) {
    throw new Error('Encrypted token payload metadata is malformed.');
  }

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(payload), decipher.final()]);
  return decrypted.toString('utf8');
}
