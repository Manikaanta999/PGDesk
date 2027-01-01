import {
  EXTENSION_TO_MIME,
  IMAGE_MIME_TYPES,
  type FileCategory,
} from './fileValidation.ts';

export const MAX_RAW_IMAGE_BEFORE_COMPRESSION_BYTES = 25 * 1024 * 1024; // 25 MB safety ceiling

export interface ImageCompressionProfile {
  maxDimension: number;
  targetMaxBytes: number;
  skipBelowBytes: number;
  initialQuality: number;
  minQuality: number;
}

export const IMAGE_COMPRESSION_PROFILES: Record<FileCategory, ImageCompressionProfile> = {
  PROFILE_AVATAR: {
    maxDimension: 640,
    targetMaxBytes: 90 * 1024, // 90 KB
    skipBelowBytes: 45 * 1024,
    initialQuality: 0.82,
    minQuality: 0.45,
  },
  COMPLAINT_PHOTO: {
    maxDimension: 1280,
    targetMaxBytes: 180 * 1024, // 180 KB
    skipBelowBytes: 75 * 1024,
    initialQuality: 0.8,
    minQuality: 0.45,
  },
  PROPERTY_IMAGE: {
    maxDimension: 1600,
    targetMaxBytes: 220 * 1024, // 220 KB
    skipBelowBytes: 90 * 1024,
    initialQuality: 0.84,
    minQuality: 0.48,
  },
  PAYMENT_PROOF: {
    maxDimension: 1440,
    targetMaxBytes: 220 * 1024, // 220 KB (keeps UPI reference text readable)
    skipBelowBytes: 90 * 1024,
    initialQuality: 0.84,
    minQuality: 0.5,
  },
  PAYMENT_QR: {
    maxDimension: 1200,
    targetMaxBytes: 180 * 1024, // 180 KB (keeps QR finder modules sharp)
    skipBelowBytes: 60 * 1024,
    initialQuality: 0.88,
    minQuality: 0.6,
  },
  PAYMENT_SIGNATURE: {
    maxDimension: 800,
    targetMaxBytes: 90 * 1024,
    skipBelowBytes: 30 * 1024,
    initialQuality: 0.9,
    minQuality: 0.6,
  },
  KYC_DOCUMENT: {
    maxDimension: 1600,
    targetMaxBytes: 260 * 1024, // 260 KB (keeps ID text sharp)
    skipBelowBytes: 100 * 1024,
    initialQuality: 0.85,
    minQuality: 0.52,
  },
  PROPERTY_VIDEO: {
    maxDimension: 1600,
    targetMaxBytes: 220 * 1024,
    skipBelowBytes: 90 * 1024,
    initialQuality: 0.82,
    minQuality: 0.48,
  },
  OTHER: {
    maxDimension: 1440,
    targetMaxBytes: 220 * 1024, // 220 KB
    skipBelowBytes: 90 * 1024,
    initialQuality: 0.82,
    minQuality: 0.48,
  },
};

export interface DecodedImageSource {
  width: number;
  height: number;
  close?: () => void;
  raw: CanvasImageSource;
}

export interface ImageCompressionDeps {
  isBrowserSupported?: () => boolean;
  decodeImage?: (file: File) => Promise<DecodedImageSource>;
  renderToBlob?: (params: {
    source: DecodedImageSource;
    width: number;
    height: number;
    mimeType: 'image/webp' | 'image/jpeg';
    quality: number;
  }) => Promise<Blob | null>;
}

export interface ImageCompressionResult {
  file: File;
  compressed: boolean;
  originalBytes: number;
  finalBytes: number;
}

export function isCompressibleImageFile(file: Pick<File, 'name' | 'type' | 'size'>): boolean {
  if (!file || file.size <= 0 || file.size > MAX_RAW_IMAGE_BEFORE_COMPRESSION_BYTES) {
    return false;
  }
  const normalizedMime = String(file.type || '').trim().toLowerCase();
  if ((IMAGE_MIME_TYPES as readonly string[]).includes(normalizedMime)) {
    return true;
  }
  const extMatch = /\.([a-z0-9]+)$/i.exec(file.name || '');
  if (!extMatch) return false;
  const inferredMime = EXTENSION_TO_MIME[extMatch[1].toLowerCase()];
  return Boolean(inferredMime && (IMAGE_MIME_TYPES as readonly string[]).includes(inferredMime));
}

export function computeTargetDimensions(
  width: number,
  height: number,
  maxDimension: number
): { width: number; height: number; scaled: boolean } {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const safeMax = Math.max(64, Math.round(maxDimension));
  const longest = Math.max(safeW, safeH);
  if (longest <= safeMax) {
    return { width: safeW, height: safeH, scaled: false };
  }
  const ratio = safeMax / longest;
  return {
    width: Math.max(1, Math.round(safeW * ratio)),
    height: Math.max(1, Math.round(safeH * ratio)),
    scaled: true,
  };
}

export function replaceFilenameExtensionForMime(fileName: string, mimeType: string): string {
  const trimmed = String(fileName || 'image').trim() || 'image';
  const normalizedMime = mimeType.toLowerCase().split(';')[0].trim();
  const ext =
    normalizedMime === 'image/webp'
      ? 'webp'
      : normalizedMime === 'image/jpeg'
        ? 'jpg'
        : normalizedMime === 'image/png'
          ? 'png'
          : null;
  if (!ext) return trimmed;
  const lastDot = trimmed.lastIndexOf('.');
  const base = lastDot > 0 ? trimmed.slice(0, lastDot) : trimmed;
  return `${base}.${ext}`;
}

function defaultBrowserSupported(): boolean {
  return (
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function' &&
    (typeof createImageBitmap === 'function' || typeof Image !== 'undefined')
  );
}

async function defaultDecodeImage(file: File): Promise<DecodedImageSource> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    return {
      width: bitmap.width,
      height: bitmap.height,
      raw: bitmap,
      close: () => {
        try {
          bitmap.close();
        } catch {
          // ignore close errors
        }
      },
    };
  }

  return new Promise<DecodedImageSource>((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        raw: img,
        close: () => URL.revokeObjectURL(objectUrl),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not decode image for compression.'));
    };
    img.src = objectUrl;
  });
}

async function defaultRenderToBlob(params: {
  source: DecodedImageSource;
  width: number;
  height: number;
  mimeType: 'image/webp' | 'image/jpeg';
  quality: number;
}): Promise<Blob | null> {
  const canvas = document.createElement('canvas');
  canvas.width = params.width;
  canvas.height = params.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (params.mimeType === 'image/jpeg') {
    // Transparent PNGs turned into JPEG need a clean white background instead of black
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, params.width, params.height);
  }
  ctx.drawImage(params.source.raw, 0, 0, params.width, params.height);

  return new Promise<Blob | null>((resolve) => {
    canvas.toBlob((blob) => resolve(blob), params.mimeType, params.quality);
  });
}

export async function compressImageFile(
  file: File,
  category: FileCategory,
  deps: ImageCompressionDeps = {}
): Promise<ImageCompressionResult> {
  const originalBytes = file.size;
  if (category === 'PROPERTY_VIDEO' || !isCompressibleImageFile(file)) {
    return { file, compressed: false, originalBytes, finalBytes: originalBytes };
  }

  const profile = IMAGE_COMPRESSION_PROFILES[category] ?? IMAGE_COMPRESSION_PROFILES.OTHER;
  const supported = deps.isBrowserSupported ? deps.isBrowserSupported() : defaultBrowserSupported();
  if (!supported) {
    return { file, compressed: false, originalBytes, finalBytes: originalBytes };
  }

  const decodeImage = deps.decodeImage ?? defaultDecodeImage;
  const renderToBlob = deps.renderToBlob ?? defaultRenderToBlob;

  let source: DecodedImageSource | null = null;
  try {
    source = await decodeImage(file);
    if (!source || source.width <= 0 || source.height <= 0) {
      return { file, compressed: false, originalBytes, finalBytes: originalBytes };
    }

    const primaryDims = computeTargetDimensions(source.width, source.height, profile.maxDimension);
    const alreadySmallEnough =
      originalBytes <= profile.skipBelowBytes && !primaryDims.scaled;
    if (alreadySmallEnough) {
      return { file, compressed: false, originalBytes, finalBytes: originalBytes };
    }

    const qualitySteps = Array.from(
      new Set([
        profile.initialQuality,
        Math.max(profile.minQuality, Number((profile.initialQuality - 0.12).toFixed(2))),
        Math.max(profile.minQuality, Number((profile.initialQuality - 0.24).toFixed(2))),
        profile.minQuality,
      ])
    ).sort((a, b) => b - a);

    const dimensionPasses = [
      { width: primaryDims.width, height: primaryDims.height },
      {
        width: Math.max(320, Math.round(primaryDims.width * 0.78)),
        height: Math.max(320, Math.round(primaryDims.height * 0.78)),
      },
      {
        width: Math.max(240, Math.round(primaryDims.width * 0.6)),
        height: Math.max(240, Math.round(primaryDims.height * 0.6)),
      },
    ];

    let bestBlob: Blob | null = null;
    let preferredFormat: 'image/webp' | 'image/jpeg' = 'image/webp';

    for (let passIdx = 0; passIdx < dimensionPasses.length; passIdx += 1) {
      const dims = dimensionPasses[passIdx];
      const qualitiesForPass = passIdx === 0 ? qualitySteps : [0.68, profile.minQuality];

      for (const quality of qualitiesForPass) {
        let candidate = await renderToBlob({
          source,
          width: dims.width,
          height: dims.height,
          mimeType: preferredFormat,
          quality,
        });

        // If browser silently fell back from WebP to lossless PNG, switch to JPEG
        if (
          preferredFormat === 'image/webp' &&
          (!candidate || candidate.type.toLowerCase() === 'image/png')
        ) {
          preferredFormat = 'image/jpeg';
          candidate = await renderToBlob({
            source,
            width: dims.width,
            height: dims.height,
            mimeType: 'image/jpeg',
            quality,
          });
        }

        if (!candidate || candidate.size <= 0) continue;
        const candidateMime = candidate.type.toLowerCase().split(';')[0].trim();
        if (!(IMAGE_MIME_TYPES as readonly string[]).includes(candidateMime)) continue;

        if (!bestBlob || candidate.size < bestBlob.size) {
          bestBlob = candidate;
        }
        if (candidate.size <= profile.targetMaxBytes) {
          break;
        }
      }

      if (bestBlob && bestBlob.size <= profile.targetMaxBytes) {
        break;
      }
    }

    if (!bestBlob || bestBlob.size >= originalBytes) {
      return { file, compressed: false, originalBytes, finalBytes: originalBytes };
    }

    const finalMime = bestBlob.type.toLowerCase().split(';')[0].trim();
    const nextFileName = replaceFilenameExtensionForMime(file.name, finalMime);
    const compressedFile = new File([bestBlob], nextFileName, {
      type: finalMime,
      lastModified: file.lastModified || Date.now(),
    });

    return {
      file: compressedFile,
      compressed: true,
      originalBytes,
      finalBytes: compressedFile.size,
    };
  } catch {
    // Fail safe: fall back to original file if image decode/canvas is unavailable
    return { file, compressed: false, originalBytes, finalBytes: originalBytes };
  } finally {
    source?.close?.();
  }
}
