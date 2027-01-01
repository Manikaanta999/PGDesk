import assert from 'node:assert/strict';
import test from 'node:test';
import {
  categoryToFolder,
  extensionFromMimeOrFilename,
  FILE_CATEGORIES,
  folderToCategory,
  isPrivateCategory,
  MAX_FILE_BYTES,
  sanitizeUploadFilename,
  validateClientFile,
  validateFileMetadata,
} from './fileValidation.ts';

test('validateFileMetadata accepts matching MIME and extension for all supported types', () => {
  const validCases = [
    { fileName: 'id-front.jpg', mimeType: 'image/jpeg', sizeBytes: 1024, category: 'KYC_DOCUMENT' },
    { fileName: 'id-back.JPEG', mimeType: 'image/jpeg', sizeBytes: 2048, category: 'KYC_DOCUMENT' },
    { fileName: 'receipt.png', mimeType: 'image/png', sizeBytes: 4096, category: 'PAYMENT_PROOF' },
    { fileName: 'avatar.webp', mimeType: 'image/webp', sizeBytes: 1200, category: 'PROFILE_AVATAR' },
    { fileName: 'aadhaar.pdf', mimeType: 'application/pdf', sizeBytes: 50000, category: 'KYC_DOCUMENT' },
  ] as const;

  for (const input of validCases) {
    const res = validateFileMetadata(input);
    assert.equal(res.valid, true, `Expected ${input.fileName} (${input.mimeType}) to be valid`);
  }
});

test('validateFileMetadata rejects size violations, MIME/ext mismatches, traversal names, and category mismatches', () => {
  assert.equal(
    validateFileMetadata({ fileName: 'empty.jpg', mimeType: 'image/jpeg', sizeBytes: 0, category: 'KYC_DOCUMENT' }).valid,
    false
  );
  assert.equal(
    validateFileMetadata({
      fileName: 'huge.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: MAX_FILE_BYTES + 1,
      category: 'KYC_DOCUMENT',
    }).valid,
    false
  );
  assert.equal(
    validateFileMetadata({
      fileName: 'spoof.png',
      mimeType: 'image/jpeg',
      sizeBytes: 1024,
      category: 'KYC_DOCUMENT',
    }).valid,
    false
  );
  assert.equal(
    validateFileMetadata({
      fileName: 'script.exe',
      mimeType: 'image/jpeg',
      sizeBytes: 1024,
      category: 'KYC_DOCUMENT',
    }).valid,
    false
  );
  assert.equal(
    validateFileMetadata({
      fileName: 'noext',
      mimeType: 'image/jpeg',
      sizeBytes: 1024,
      category: 'KYC_DOCUMENT',
    }).valid,
    false
  );
  assert.equal(
    validateFileMetadata({
      fileName: '../evil.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1024,
      category: 'KYC_DOCUMENT',
    }).valid,
    false
  );
  assert.equal(
    validateFileMetadata({
      fileName: 'dir/evil.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1024,
      category: 'KYC_DOCUMENT',
    }).valid,
    false
  );
  assert.equal(
    validateFileMetadata({
      fileName: 'evil\0.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1024,
      category: 'KYC_DOCUMENT',
    }).valid,
    false
  );
  // PDF disallowed for image-only categories
  assert.equal(
    validateFileMetadata({
      fileName: 'avatar.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      category: 'PROFILE_AVATAR',
    }).valid,
    false
  );
  assert.equal(
    validateFileMetadata({
      fileName: 'receipt.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      category: 'PAYMENT_PROOF',
    }).valid,
    false
  );
  // Invalid category
  assert.equal(
    validateFileMetadata({
      fileName: 'doc.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1024,
      category: 'UNKNOWN_BUCKET',
    }).valid,
    false
  );
});

test('validateClientFile infers MIME when browser leaves file.type empty and enforces category policies', () => {
  const pdfWithEmptyType = validateClientFile(
    { name: 'kyc doc.pdf', size: 12000, type: '' },
    'KYC_DOCUMENT'
  );
  assert.equal(pdfWithEmptyType.valid, true);
  if (pdfWithEmptyType.valid) {
    assert.equal(pdfWithEmptyType.mimeType, 'application/pdf');
    assert.equal(pdfWithEmptyType.sanitizedFileName, 'kyc_doc.pdf');
  }

  const svgSpoof = validateClientFile(
    { name: 'avatar.svg', size: 512, type: 'image/png' },
    'PROFILE_AVATAR'
  );
  assert.equal(svgSpoof.valid, false);
});

test('sanitizeUploadFilename strips paths, unsafe chars, double dots, and caps length preserving extension', () => {
  assert.equal(sanitizeUploadFilename('../../my id (1).pdf'), 'my_id__1_.pdf');
  assert.equal(sanitizeUploadFilename('...hidden..png'), 'hidden.png');
  assert.equal(sanitizeUploadFilename(''), 'upload');

  const longName = `${'a'.repeat(150)}.jpeg`;
  const sanitizedLong = sanitizeUploadFilename(longName);
  assert.ok(sanitizedLong.length <= 120);
  assert.ok(sanitizedLong.endsWith('.jpeg'));
});

test('category/folder mappings, privacy flags, and extension inference cover all 9 categories', () => {
  assert.equal(FILE_CATEGORIES.length, 9);
  assert.equal(folderToCategory('id-docs'), 'KYC_DOCUMENT');
  assert.equal(folderToCategory('receipts'), 'PAYMENT_PROOF');
  assert.equal(folderToCategory('complaints'), 'COMPLAINT_PHOTO');
  assert.equal(folderToCategory('properties'), 'PROPERTY_IMAGE');
  assert.equal(folderToCategory('avatars'), 'PROFILE_AVATAR');
  assert.equal(folderToCategory('unexpected'), 'OTHER');

  assert.equal(categoryToFolder('KYC_DOCUMENT'), 'id-docs');
  assert.equal(categoryToFolder('PAYMENT_PROOF'), 'receipts');
  assert.equal(categoryToFolder('PAYMENT_QR'), 'receipts');
  assert.equal(categoryToFolder('PAYMENT_SIGNATURE'), 'receipts');
  assert.equal(categoryToFolder('PROPERTY_VIDEO'), 'properties');
  assert.equal(isPrivateCategory('KYC_DOCUMENT'), true);
  assert.equal(isPrivateCategory('OTHER'), true);
  assert.equal(isPrivateCategory('PAYMENT_PROOF'), true);
  assert.equal(isPrivateCategory('PAYMENT_QR'), true);
  assert.equal(isPrivateCategory('PAYMENT_SIGNATURE'), true);
  assert.equal(isPrivateCategory('COMPLAINT_PHOTO'), false);
  assert.equal(isPrivateCategory('PROPERTY_IMAGE'), false);
  assert.equal(isPrivateCategory('PROPERTY_VIDEO'), false);
  assert.equal(isPrivateCategory('PROFILE_AVATAR'), false);

  assert.equal(extensionFromMimeOrFilename('application/pdf', 'rahul-kyc'), 'pdf');
  assert.equal(extensionFromMimeOrFilename('image/png', 'photo.jpg'), 'jpg');
  assert.equal(extensionFromMimeOrFilename('application/octet-stream', null), null);
});
