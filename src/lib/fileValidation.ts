export const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_VIDEO_BYTES = 20 * 1024 * 1024; // 20 MB for hostel walkthrough videos
export const MAX_UPLOAD_BYTES = MAX_FILE_BYTES;

export const FILE_CATEGORIES = [
  'KYC_DOCUMENT',
  'PAYMENT_PROOF',
  'PAYMENT_SIGNATURE',
  'PAYMENT_QR',
  'COMPLAINT_PHOTO',
  'PROPERTY_IMAGE',
  'PROPERTY_VIDEO',
  'PROFILE_AVATAR',
  'OTHER',
] as const;

export type FileCategory = (typeof FILE_CATEGORIES)[number];

export const VALID_FILE_CATEGORIES: ReadonlySet<FileCategory> = new Set(FILE_CATEGORIES);

export const LEGACY_UPLOAD_FOLDERS = [
  'id-docs',
  'complaints',
  'receipts',
  'properties',
  'avatars',
] as const;

export type UploadFolder = (typeof LEGACY_UPLOAD_FOLDERS)[number];
export type StorageFolder = UploadFolder;

export const IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const VIDEO_MIME_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'] as const;
export const DOCUMENT_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const;
export const ALLOWED_MIME_TYPES = DOCUMENT_MIME_TYPES;

export const MIME_TO_EXTENSIONS: Record<string, readonly string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'application/pdf': ['pdf'],
  'video/mp4': ['mp4', 'm4v'],
  'video/webm': ['webm'],
  'video/quicktime': ['mov'],
};

export const ALLOWED_MIME_EXT = MIME_TO_EXTENSIONS;

export const EXTENSION_TO_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
};

export const CATEGORY_TO_FOLDER: Record<FileCategory, UploadFolder> = {
  KYC_DOCUMENT: 'id-docs',
  PAYMENT_PROOF: 'receipts',
  PAYMENT_SIGNATURE: 'receipts',
  PAYMENT_QR: 'receipts',
  COMPLAINT_PHOTO: 'complaints',
  PROPERTY_IMAGE: 'properties',
  PROPERTY_VIDEO: 'properties',
  PROFILE_AVATAR: 'avatars',
  OTHER: 'id-docs',
};

export const FOLDER_TO_CATEGORY: Record<UploadFolder, FileCategory> = {
  'id-docs': 'KYC_DOCUMENT',
  receipts: 'PAYMENT_PROOF',
  complaints: 'COMPLAINT_PHOTO',
  properties: 'PROPERTY_IMAGE',
  avatars: 'PROFILE_AVATAR',
};

export interface FileCategoryPolicy {
  maxBytes: number;
  allowedMimeTypes: readonly string[];
  accept: string;
  isPrivate: boolean;
  helperLabel: string;
}

export const FILE_CATEGORY_POLICIES: Record<FileCategory, FileCategoryPolicy> = {
  KYC_DOCUMENT: {
    maxBytes: MAX_FILE_BYTES,
    allowedMimeTypes: DOCUMENT_MIME_TYPES,
    accept: '.jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf',
    isPrivate: true,
    helperLabel: 'JPG, PNG, WebP, or PDF up to 5 MB',
  },
  PAYMENT_PROOF: {
    maxBytes: MAX_FILE_BYTES,
    allowedMimeTypes: IMAGE_MIME_TYPES,
    accept: '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp',
    isPrivate: true,
    helperLabel: 'JPG, PNG, or WebP up to 5 MB',
  },
  PAYMENT_SIGNATURE: {
    maxBytes: MAX_FILE_BYTES,
    allowedMimeTypes: IMAGE_MIME_TYPES,
    accept: '.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp',
    isPrivate: true,
    helperLabel: 'PNG/JPG signature image up to 5 MB',
  },
  PAYMENT_QR: {
    maxBytes: MAX_FILE_BYTES,
    allowedMimeTypes: IMAGE_MIME_TYPES,
    accept: '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp',
    isPrivate: true,
    helperLabel: 'JPG, PNG, or WebP QR image up to 5 MB',
  },
  COMPLAINT_PHOTO: {
    maxBytes: MAX_FILE_BYTES,
    allowedMimeTypes: IMAGE_MIME_TYPES,
    accept: '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp',
    isPrivate: false,
    helperLabel: 'JPG, PNG, or WebP up to 5 MB',
  },
  PROPERTY_IMAGE: {
    maxBytes: MAX_FILE_BYTES,
    allowedMimeTypes: IMAGE_MIME_TYPES,
    accept: '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp',
    isPrivate: false,
    helperLabel: 'JPG, PNG, or WebP up to 5 MB',
  },
  PROPERTY_VIDEO: {
    maxBytes: MAX_VIDEO_BYTES,
    allowedMimeTypes: VIDEO_MIME_TYPES,
    accept: '.mp4,.webm,.mov,video/mp4,video/webm,video/quicktime',
    isPrivate: false,
    helperLabel: 'MP4, WebM, or MOV up to 20 MB',
  },
  PROFILE_AVATAR: {
    maxBytes: MAX_FILE_BYTES,
    allowedMimeTypes: IMAGE_MIME_TYPES,
    accept: '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp',
    isPrivate: false,
    helperLabel: 'JPG, PNG, or WebP up to 5 MB',
  },
  OTHER: {
    maxBytes: MAX_FILE_BYTES,
    allowedMimeTypes: DOCUMENT_MIME_TYPES,
    accept: '.jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf',
    isPrivate: true,
    helperLabel: 'JPG, PNG, WebP, or PDF up to 5 MB',
  },
};

export function folderToCategory(folder?: string | null): FileCategory {
  if (!folder) return 'OTHER';
  const normalized = folder.trim().toLowerCase();
  if (normalized in FOLDER_TO_CATEGORY) {
    return FOLDER_TO_CATEGORY[normalized as UploadFolder];
  }
  return 'OTHER';
}

export function categoryToFolder(category: FileCategory): UploadFolder {
  return CATEGORY_TO_FOLDER[category] ?? 'id-docs';
}

export function isPrivateCategory(category: FileCategory): boolean {
  return FILE_CATEGORY_POLICIES[category]?.isPrivate ?? true;
}

export function sanitizeUploadFilename(fileName: string): string {
  const base = String(fileName || '')
    .trim()
    .split(/[\\/]/)
    .pop() || '';
  const cleaned = base
    .replace(/\0/g, '')
    .replace(/[^\w.-]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+/, '');

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'upload';
  }

  if (cleaned.length <= 120) {
    return cleaned;
  }

  const dotIdx = cleaned.lastIndexOf('.');
  if (dotIdx > 0 && cleaned.length - dotIdx <= 10) {
    const ext = cleaned.slice(dotIdx);
    const stem = cleaned.slice(0, 120 - ext.length) || 'file';
    return `${stem}${ext}`;
  }
  return cleaned.slice(0, 120);
}

export const sanitizeFileName = sanitizeUploadFilename;

function hasUnsafeFilenameSyntax(fileName: string): boolean {
  return (
    !fileName ||
    fileName.includes('..') ||
    fileName.includes('/') ||
    fileName.includes('\\') ||
    fileName.includes('\0')
  );
}

function extractLowercaseExtension(fileName: string): string | null {
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx >= fileName.length - 1) return null;
  return fileName.slice(dotIdx + 1).toLowerCase();
}

export type FileMetadataValidationResult =
  | {
      valid: true;
      ext: string;
      safeFileName: string;
      category: FileCategory;
      mimeType: string;
    }
  | {
      valid: false;
      error: string;
    };

export function validateFileMetadata(params: {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  category?: string | null;
}): FileMetadataValidationResult {
  const rawCategory = params.category ?? 'OTHER';
  if (!VALID_FILE_CATEGORIES.has(rawCategory as FileCategory)) {
    return { valid: false, error: 'Invalid file category.' };
  }
  const category = rawCategory as FileCategory;
  const policy = FILE_CATEGORY_POLICIES[category];

  const maxMb = Math.round(policy.maxBytes / (1024 * 1024));
  if (!Number.isFinite(params.sizeBytes) || params.sizeBytes <= 0) {
    return { valid: false, error: `File must be non-empty and under ${maxMb} MB.` };
  }
  if (params.sizeBytes > policy.maxBytes) {
    return { valid: false, error: `File size exceeds the ${maxMb} MB limit.` };
  }

  const rawFileName = String(params.fileName || '').trim();
  if (hasUnsafeFilenameSyntax(rawFileName)) {
    return { valid: false, error: 'Invalid file name.' };
  }

  const normalizedMime = String(params.mimeType || '').trim().toLowerCase();
  const allowedExts = MIME_TO_EXTENSIONS[normalizedMime];
  if (!allowedExts) {
    return { valid: false, error: 'Unsupported file type. Only JPEG, PNG, WebP, and PDF are allowed.' };
  }

  if (!policy.allowedMimeTypes.includes(normalizedMime)) {
    return {
      valid: false,
      error: `File type ${normalizedMime} is not allowed for ${category}.`,
    };
  }

  const ext = extractLowercaseExtension(rawFileName);
  if (!ext) {
    return { valid: false, error: 'File name must include a valid extension.' };
  }

  if (!allowedExts.includes(ext)) {
    return {
      valid: false,
      error: `File extension .${ext} does not match MIME type ${normalizedMime}.`,
    };
  }

  return {
    valid: true,
    ext,
    safeFileName: sanitizeUploadFilename(rawFileName),
    category,
    mimeType: normalizedMime,
  };
}

export type ClientFileValidationResult =
  | {
      valid: true;
      mimeType: string;
      ext: string;
      sanitizedFileName: string;
      safeFileName: string;
      category: FileCategory;
    }
  | {
      valid: false;
      error: string;
    };

export function validateClientFile(
  file: { name: string; size: number; type?: string },
  category: FileCategory
): ClientFileValidationResult {
  if (!VALID_FILE_CATEGORIES.has(category)) {
    return { valid: false, error: 'Invalid file category.' };
  }

  const rawName = String(file.name || '').trim();
  if (hasUnsafeFilenameSyntax(rawName)) {
    return { valid: false, error: 'Invalid file name.' };
  }

  const ext = extractLowercaseExtension(rawName);
  if (!ext) {
    return { valid: false, error: 'Selected file must have a valid extension.' };
  }

  const inferredMime =
    file.type && file.type.trim().length > 0
      ? file.type.trim().toLowerCase()
      : EXTENSION_TO_MIME[ext] || '';

  const metadataCheck = validateFileMetadata({
    fileName: rawName,
    mimeType: inferredMime,
    sizeBytes: file.size,
    category,
  });
  if (!metadataCheck.valid) {
    return metadataCheck;
  }

  return {
    valid: true,
    mimeType: metadataCheck.mimeType,
    ext: metadataCheck.ext,
    sanitizedFileName: metadataCheck.safeFileName,
    safeFileName: metadataCheck.safeFileName,
    category: metadataCheck.category,
  };
}

export function extensionFromMimeOrFilename(
  mimeType?: string | null,
  fileName?: string | null
): string | null {
  if (fileName) {
    const ext = extractLowercaseExtension(fileName.trim());
    if (ext && ext in EXTENSION_TO_MIME) {
      return ext;
    }
  }
  if (mimeType) {
    const normalized = mimeType.trim().toLowerCase();
    const exts = MIME_TO_EXTENSIONS[normalized];
    if (exts && exts.length > 0) {
      return exts[0];
    }
  }
  return null;
}
