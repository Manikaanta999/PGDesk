import {
  ApiError,
  apiFetch,
  buildAuthHeaders,
  getStoredToken,
  isEmbeddedIframe,
} from './api.ts';
import {
  CATEGORY_TO_FOLDER,
  validateClientFile,
  type FileCategory,
} from './fileValidation.ts';
import {
  compressImageFile,
  type ImageCompressionResult,
} from './imageCompression.ts';

export class UploadCancelledError extends Error {
  constructor(message = 'File upload was cancelled.') {
    super(message);
    this.name = 'UploadCancelledError';
  }
}

export interface UploadedFileResult {
  id: number;
  url: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  provider: string;
  status?: string;
  category?: FileCategory;
}

export interface FileUploadEndpoints {
  presignUrl?: string;
  confirmUrl?: string;
  uploadUrl?: string;
  deleteUrlBase?: string;
}

export interface UploadFileWithProgressParams {
  file: File;
  category: FileCategory;
  onProgress?: (pct: number) => void;
  onPendingFileId?: (fileId: number) => void;
  registerAbort?: (abort: () => void) => void;
  endpoints?: FileUploadEndpoints;
  compressImage?: (file: File, category: FileCategory) => Promise<ImageCompressionResult>;
  onCompressionResult?: (result: ImageCompressionResult) => void;
}

interface PresignResponse {
  fileId?: number;
  uploadUrl?: string;
  method?: string;
  headers?: Record<string, string>;
  key?: string;
  expiresAt?: string;
  mode?: string;
  fallback?: boolean;
  code?: string;
}

export function parseFileIdFromUrl(url: string | null | undefined): number | null {
  if (!url) return null;
  const match = /^\/api\/files\/([1-9]\d*)(?:\?.*)?$/.exec(url.trim());
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

async function readFileAsDataUrl(file: File): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          resolve(reader.result);
        } else {
          reject(new Error('Could not read the selected file.'));
        }
      };
      reader.onerror = () => reject(new Error('Could not read the selected file.'));
      reader.onabort = () => reject(new UploadCancelledError());
      reader.readAsDataURL(file);
    });
  }

  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `data:${file.type || 'application/octet-stream'};base64,${btoa(binary)}`;
}

export async function deleteUploadedFile(
  fileId: number,
  opts?: { keepalive?: boolean; deleteUrlBase?: string }
): Promise<void> {
  const headers = await buildAuthHeaders();
  const base = (opts?.deleteUrlBase || '/api/files').replace(/\/$/, '');
  const res = await fetch(`${base}/${fileId}`, {
    method: 'DELETE',
    headers,
    credentials: 'include',
    ...(opts?.keepalive ? { keepalive: true } : {}),
  });
  if (res.status === 404) {
    return;
  }
  if (!res.ok) {
    throw new ApiError(`Failed to delete file (${res.status})`, res.status);
  }
}

export async function uploadFileWithProgress({
  file,
  category,
  onProgress,
  onPendingFileId,
  registerAbort,
  endpoints,
  compressImage = compressImageFile,
  onCompressionResult,
}: UploadFileWithProgressParams): Promise<UploadedFileResult> {
  const presignEndpoint = endpoints?.presignUrl || '/api/files/presign';
  const confirmEndpoint = endpoints?.confirmUrl || '/api/files/confirm';
  const uploadEndpoint = endpoints?.uploadUrl || '/api/files/upload';
  const deleteUrlBase = endpoints?.deleteUrlBase || '/api/files';

  let aborted = false;
  let activeXhr: XMLHttpRequest | null = null;
  const presignController = new AbortController();
  const confirmController = new AbortController();

  registerAbort?.(() => {
    aborted = true;
    presignController.abort();
    confirmController.abort();
    activeXhr?.abort();
  });

  // Always check extension/type safely before compressing (compression never runs on PDFs/videos or bad extensions)
  const initialValidation = validateClientFile(
    { name: file.name, size: Math.min(file.size, 1024), type: file.type },
    category
  );
  if (!initialValidation.valid && file.size > 0) {
    throw new Error(initialValidation.error);
  }

  const compression = await compressImage(file, category);
  if (aborted) {
    throw new UploadCancelledError();
  }
  const fileToUpload = compression.file;
  onCompressionResult?.(compression);

  const validation = validateClientFile(fileToUpload, category);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  const { sanitizedFileName, mimeType } = validation;

  let presign: PresignResponse | null = null;
  let useDirectFallback = false;

  try {
    presign = await apiFetch<PresignResponse>(presignEndpoint, {
      method: 'POST',
      signal: presignController.signal,
      body: JSON.stringify({
        fileName: sanitizedFileName,
        mimeType,
        sizeBytes: fileToUpload.size,
        category,
      }),
    });
    if (presign?.mode === 'fallback' || presign?.fallback === true) {
      useDirectFallback = true;
    }
  } catch (err) {
    if (aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new UploadCancelledError();
    }
    if (
      err instanceof ApiError &&
      (err.status === 501 ||
        err.data?.code === 'PRESIGN_UNSUPPORTED' ||
        err.data?.fallback === true)
    ) {
      useDirectFallback = true;
    } else {
      throw err;
    }
  }

  if (aborted) {
    throw new UploadCancelledError();
  }

  if (!useDirectFallback) {
    if (!presign?.fileId || !presign?.uploadUrl) {
      throw new Error('Server returned incomplete upload instructions.');
    }

    const pendingFileId = presign.fileId;
    onPendingFileId?.(pendingFileId);

    try {
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        activeXhr = xhr;
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          if (activeXhr === xhr) activeXhr = null;
          fn();
        };

        xhr.open(presign.method || 'PUT', presign.uploadUrl!, true);
        xhr.withCredentials = false;

        let hasContentType = false;
        for (const [headerName, headerValue] of Object.entries(presign.headers || {})) {
          if (headerName.toLowerCase() === 'authorization') continue;
          if (headerName.toLowerCase() === 'content-type') hasContentType = true;
          xhr.setRequestHeader(headerName, headerValue);
        }
        if (!hasContentType) {
          xhr.setRequestHeader('Content-Type', mimeType);
        }

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable && event.total > 0) {
            const pct = Math.min(90, Math.round((event.loaded / event.total) * 90));
            onProgress?.(pct);
          }
        };

        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            finish(() => {
              onProgress?.(90);
              resolve();
            });
          } else {
            finish(() =>
              reject(new Error(`Storage upload failed (${xhr.status}). Please retry.`))
            );
          }
        };

        xhr.onerror = () =>
          finish(() => reject(new Error('Could not reach file storage. Please retry.')));
        xhr.ontimeout = () =>
          finish(() => reject(new Error('File upload timed out. Please retry.')));
        xhr.onabort = () => finish(() => reject(new UploadCancelledError()));

        xhr.send(fileToUpload);
      });

      if (aborted) {
        throw new UploadCancelledError();
      }

      onProgress?.(95);
      const confirmRes = await apiFetch<{ file: UploadedFileResult }>(confirmEndpoint, {
        method: 'POST',
        signal: confirmController.signal,
        body: JSON.stringify({ fileId: pendingFileId }),
      });

      if (aborted) {
        throw new UploadCancelledError();
      }

      onProgress?.(100);
      return confirmRes.file;
    } catch (err) {
      await deleteUploadedFile(pendingFileId, { deleteUrlBase }).catch(() => {});
      if (aborted && !(err instanceof UploadCancelledError)) {
        throw new UploadCancelledError();
      }
      throw err;
    }
  }

  // Fallback path: local_db / direct JSON upload via /api/files/upload
  const base64Data = await readFileAsDataUrl(fileToUpload);
  if (aborted) {
    throw new UploadCancelledError();
  }

  return new Promise<UploadedFileResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    activeXhr = xhr;
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (activeXhr === xhr) activeXhr = null;
      fn();
    };

    xhr.open('POST', uploadEndpoint, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', 'application/json');
    const token = getStoredToken();
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    }
    if (isEmbeddedIframe()) {
      xhr.setRequestHeader('X-PGDesk-Embedded', '1');
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
        onProgress?.(pct);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const parsed = JSON.parse(xhr.responseText || '{}') as { file?: UploadedFileResult };
          if (!parsed.file) {
            finish(() => reject(new Error('Upload completed without file metadata.')));
            return;
          }
          finish(() => {
            onProgress?.(100);
            resolve(parsed.file!);
          });
        } catch {
          finish(() => reject(new Error('Invalid upload response from server.')));
        }
      } else {
        let message = `Upload failed (${xhr.status})`;
        let payload: unknown;
        try {
          payload = JSON.parse(xhr.responseText || '{}');
          if (
            payload &&
            typeof payload === 'object' &&
            'error' in payload &&
            typeof (payload as { error?: unknown }).error === 'string'
          ) {
            message = (payload as { error: string }).error;
          }
        } catch {
          // ignore malformed error payload
        }
        finish(() => reject(new ApiError(message, xhr.status, payload)));
      }
    };

    xhr.onerror = () =>
      finish(() =>
        reject(new ApiError('Unable to reach server during upload.', 0, { code: 'NETWORK_ERROR' }))
      );
    xhr.ontimeout = () =>
      finish(() => reject(new ApiError('File upload timed out. Please retry.', 408)));
    xhr.onabort = () => finish(() => reject(new UploadCancelledError()));

    xhr.send(
      JSON.stringify({
        fileName: sanitizedFileName,
        mimeType,
        base64Data,
        folder: CATEGORY_TO_FOLDER[category],
        category,
      })
    );
  });
}
