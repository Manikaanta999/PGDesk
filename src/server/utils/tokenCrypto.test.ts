import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  decryptToken,
  encryptToken,
  isWhatsAppTokenEncryptionConfigured,
} from './tokenCrypto.ts';

test('encryptToken and decryptToken support 64-char hex keys and base64url 32-byte keys cleanly', () => {
  const hexKey = crypto.randomBytes(32).toString('hex');
  const b64UrlKey = crypto.randomBytes(32).toString('base64url');
  const plainToken = 'EAAZA_test_waba_access_token_1234567890';

  for (const key of [hexKey, b64UrlKey]) {
    const env = { WHATSAPP_TOKEN_ENCRYPTION_KEY: key } as NodeJS.ProcessEnv;
    assert.equal(isWhatsAppTokenEncryptionConfigured(env), true);

    const enc1 = encryptToken(plainToken, env);
    const enc2 = encryptToken(plainToken, env);
    assert.ok(enc1.startsWith('v1:'));
    assert.notEqual(enc1, enc2, 'random 12-byte IV must produce distinct ciphertexts');
    assert.equal(enc1.includes(plainToken), false);
    assert.equal(decryptToken(enc1, env), plainToken);
    assert.equal(decryptToken(enc2, env), plainToken);
  }
});

test('decryptToken rejects tampered ciphertext/auth tags and missing keys without leaking secrets', () => {
  const hexKey = crypto.randomBytes(32).toString('hex');
  const env = { WHATSAPP_TOKEN_ENCRYPTION_KEY: hexKey } as NodeJS.ProcessEnv;
  const encrypted = encryptToken('secret-token', env);
  const parts = encrypted.split(':');
  parts[3] = `${parts[3]!.slice(0, -1)}${parts[3]!.endsWith('A') ? 'B' : 'A'}`;

  assert.throws(() => decryptToken(parts.join(':'), env));
  assert.throws(
    () => encryptToken('secret-token', { WHATSAPP_TOKEN_ENCRYPTION_KEY: 'too-short' } as NodeJS.ProcessEnv),
    (err: unknown) => err instanceof Error && !err.message.includes('too-short')
  );
  assert.equal(isWhatsAppTokenEncryptionConfigured({}), false);
});
