import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  buildFileEncryptionAad,
  createEncryptionKeyring,
  decryptBinaryEnvelope,
  decryptSensitiveField,
  encryptBinaryEnvelope,
  encryptSensitiveField,
  generateOrganizationDataKey,
  isEncryptedEnvelopeBuffer,
  PGDENC_HEADER_BYTES,
  PGDENC_MAGIC,
  rewrapOrganizationDataKey,
  unwrapOrganizationDataKey,
  wrapOrganizationDataKey,
} from './encryption.ts';

function keyring(activeVersion: string, versions: string[] = [activeVersion]) {
  const keys = Object.fromEntries(
    versions.map((version) => [version, crypto.randomBytes(32).toString('base64url')])
  );
  return createEncryptionKeyring(JSON.stringify(keys), activeVersion);
}

test('encryption configuration fails closed when absent or malformed', () => {
  assert.throws(() => createEncryptionKeyring(undefined, undefined), /are required/);
  assert.throws(() => createEncryptionKeyring('not-json', 'v1'), /JSON object/);
  assert.throws(() => createEncryptionKeyring(JSON.stringify({ v1: 'short' }), 'v1'), /32-byte/);
  assert.throws(
    () => createEncryptionKeyring(JSON.stringify({ v1: crypto.randomBytes(32).toString('base64url') }), 'missing'),
    /not present/
  );
});

test('sensitive field ciphertext is authenticated to organization and field context', () => {
  const ring = keyring('v1');
  const dataKey = generateOrganizationDataKey();
  const context = { organizationId: 7, fieldName: 'emergencyContactPhone' };
  const encrypted = encryptSensitiveField('+919876543210', dataKey, context);

  assert.notEqual(encrypted.ciphertext, '+919876543210');
  assert.equal(decryptSensitiveField(encrypted, dataKey, context), '+919876543210');
  assert.equal(
    decryptSensitiveField(encryptSensitiveField('', dataKey, context), dataKey, context),
    ''
  );
  assert.throws(
    () => decryptSensitiveField(encrypted, dataKey, { ...context, organizationId: 8 }),
    /authenticate|Unsupported state/i
  );
  assert.throws(
    () => decryptSensitiveField(encrypted, dataKey, { ...context, fieldName: 'phone' }),
    /authenticate|Unsupported state/i
  );
  assert.equal(unwrapOrganizationDataKey(wrapOrganizationDataKey(dataKey, ring), ring).equals(dataKey), true);
});

test('data-key wrapping supports key version rotation while preserving field decryption', () => {
  const initialRing = keyring('v1');
  const oldDataKey = generateOrganizationDataKey();
  const oldWrapped = wrapOrganizationDataKey(oldDataKey, initialRing);
  const encryptedField = encryptSensitiveField('private value', oldDataKey, {
    organizationId: 2,
    fieldName: 'permanentAddress',
  });

  const rotatedRing = createEncryptionKeyring(
    JSON.stringify({
      v1: initialRing.keys.get('v1')!.toString('base64url'),
      v2: crypto.randomBytes(32).toString('base64url'),
    }),
    'v2'
  );
  const rewrapped = rewrapOrganizationDataKey(oldWrapped, rotatedRing);
  assert.equal(rewrapped.wrappingKeyVersion, 'v2');
  assert.equal(
    decryptSensitiveField(encryptedField, unwrapOrganizationDataKey(rewrapped, rotatedRing), {
      organizationId: 2,
      fieldName: 'permanentAddress',
    }),
    'private value'
  );
});

test('PGDENC v1 binary envelope encrypts with unique random IVs and round-trips cleanly', () => {
  const dataKey = generateOrganizationDataKey();
  const plaintext = Buffer.from('%PDF-1.4\n%sensitive-kyc-payload\n', 'ascii');
  const context = {
    organizationId: 4,
    storageKey: 'org/4/kyc_document/doc-1.pdf',
    category: 'KYC_DOCUMENT',
    keyVersion: 1,
  };

  const env1 = encryptBinaryEnvelope(plaintext, dataKey, context);
  const env2 = encryptBinaryEnvelope(plaintext, dataKey, context);

  assert.equal(env1.length, PGDENC_HEADER_BYTES + plaintext.length);
  assert.equal(env1.subarray(0, 6).equals(PGDENC_MAGIC), true);
  assert.equal(env1.readUInt8(6), 1);
  assert.equal(env1.readUInt8(7), 1);
  assert.equal(env1.readUInt32BE(8), 1);
  assert.equal(isEncryptedEnvelopeBuffer(env1), true);
  assert.equal(isEncryptedEnvelopeBuffer(plaintext), false);
  assert.equal(isEncryptedEnvelopeBuffer(Buffer.from([0x89, 0x50, 0x4e, 0x47])), false);
  // Random 12-byte IV ensures distinct ciphertexts
  assert.equal(env1.subarray(12, 24).equals(env2.subarray(12, 24)), false);
  assert.equal(env1.equals(env2), false);
  // No plaintext leakage in envelope
  assert.equal(env1.includes(Buffer.from('sensitive-kyc-payload')), false);

  const decrypted = decryptBinaryEnvelope(env1, dataKey, {
    organizationId: context.organizationId,
    storageKey: context.storageKey,
    category: context.category,
    expectedKeyVersion: 1,
  });
  assert.deepEqual(decrypted, plaintext);
  assert.equal(
    buildFileEncryptionAad(context).toString('utf8'),
    'pgdesk:file:v1:4:org/4/kyc_document/doc-1.pdf:KYC_DOCUMENT:1'
  );
});

test('PGDENC v1 binary envelope fails closed on wrong key, tampered tag, corrupted ciphertext, bad header, and AAD/keyVersion mismatch', () => {
  const dataKey = generateOrganizationDataKey();
  const wrongKey = generateOrganizationDataKey();
  const plaintext = Buffer.from('secret-aadhaar-bytes', 'utf8');
  const context = {
    organizationId: 12,
    storageKey: 'org/12/payment_proof/upi.png',
    category: 'PAYMENT_PROOF',
    keyVersion: 2,
  };
  const envelope = encryptBinaryEnvelope(plaintext, dataKey, context);

  // Wrong key
  assert.throws(() => decryptBinaryEnvelope(envelope, wrongKey, context));

  // Tampered GCM auth tag (offset 24..39)
  const badTag = Buffer.from(envelope);
  badTag[24] ^= 0xff;
  assert.throws(() => decryptBinaryEnvelope(badTag, dataKey, context));

  // Tampered ciphertext (offset >= 40)
  const badCiphertext = Buffer.from(envelope);
  badCiphertext[40] ^= 0x01;
  assert.throws(() => decryptBinaryEnvelope(badCiphertext, dataKey, context));

  // Truncated envelope
  assert.throws(
    () => decryptBinaryEnvelope(envelope.subarray(0, PGDENC_HEADER_BYTES - 1), dataKey, context),
    /truncated/i
  );

  // Bad magic bytes
  const badMagic = Buffer.from(envelope);
  badMagic[0] = 0x58;
  assert.throws(() => decryptBinaryEnvelope(badMagic, dataKey, context), /magic/i);

  // Unsupported version / cipher
  const badVersion = Buffer.from(envelope);
  badVersion[6] = 2;
  assert.throws(() => decryptBinaryEnvelope(badVersion, dataKey, context), /version/i);

  const badCipher = Buffer.from(envelope);
  badCipher[7] = 9;
  assert.throws(() => decryptBinaryEnvelope(badCipher, dataKey, context), /cipher/i);

  // Zero key version
  const zeroKeyVer = Buffer.from(envelope);
  zeroKeyVer.writeUInt32BE(0, 8);
  assert.throws(() => decryptBinaryEnvelope(zeroKeyVer, dataKey, context), /key version/i);

  // expectedKeyVersion mismatch
  assert.throws(
    () => decryptBinaryEnvelope(envelope, dataKey, { ...context, expectedKeyVersion: 1 }),
    /mismatch/i
  );

  // Cross-org / cross-storageKey / category AAD swaps
  assert.throws(() =>
    decryptBinaryEnvelope(envelope, dataKey, { ...context, organizationId: 13 })
  );
  assert.throws(() =>
    decryptBinaryEnvelope(envelope, dataKey, {
      ...context,
      storageKey: 'org/12/payment_proof/other.png',
    })
  );
  assert.throws(() =>
    decryptBinaryEnvelope(envelope, dataKey, { ...context, category: 'KYC_DOCUMENT' })
  );
});
