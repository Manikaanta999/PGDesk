import { ApiError, apiFetch } from './api.ts';
import { validateClientFile, type FileCategory } from './fileValidation.ts';

export interface PresignedUpload {
  fileId: number;
  uploadUrl: string;
  method: 'PUT';
  headers: { 'Content-Type': string };
  expiresAt: string;
}

export interface ConfirmedUploadedFile {
  id: number;
  url: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  status: 'READY';
  category: FileCategory;
}

export type FileUploadRequest = <T>(url: string, options?: RequestInit) => Promise<T>;

export interface FileUploadClientDependencies {
  request?: FileUploadRequest;
  createXhr?: () => XMLHttpRequest;
}

export interface UploadReservation {
  commit: () => Promise<boolean>;
  retain: () => boolean;
  rollback: (cleanupNewUploads?: boolean) => Promise<boolean>;
}

export function shouldCleanupUploadAfterParentFailure(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    [400, 401, 403, 404, 413, 415, 422].includes(error.status)
  );
}

export async function settleUploadReservationAfterParentFailure(
  reservation: UploadReservation | undefined,
  error: unknown
): Promise<boolean> {
  if (shouldCleanupUploadAfterParentFailure(error)) {
    await reservation?.rollback(true);
    return false;
  }
  return reservation?.retain() ?? false;
}

export function getAttachmentRemovalDisposition(
  url: string,
  ownedUrls: readonly string[],
  committedUrls: readonly string[],
  persistedUrls: readonly string[]
): 'delete-now' | 'defer-delete' | 'detach-only' {
  if (!getUploadedFileId(url)) return 'detach-only';
  if (ownedUrls.includes(url) && !committedUrls.includes(url)) return 'delete-now';
  if (ownedUrls.includes(url) || persistedUrls.includes(url)) return 'defer-delete';
  return 'detach-only';
}

export function getReplacementCleanupPlan(
  urls: readonly string[],
  ownedUrls: readonly string[],
  protectedUrls: readonly string[],
  persistedUrls: readonly string[]
): { deleteNow: string[]; deferDelete: string[] } {
  const plan = { deleteNow: [] as string[], deferDelete: [] as string[] };
  for (const url of new Set(urls)) {
    const disposition = getAttachmentRemovalDisposition(url, ownedUrls, protectedUrls, persistedUrls);
    if (disposition === 'delete-now') plan.deleteNow.push(url);
    if (disposition === 'defer-delete') plan.deferDelete.push(url);
  }
  return plan;
}

export function hasActiveUploadReservation(
  url: string,
  reservations: ReadonlyMap<string, ReadonlySet<symbol>>
): boolean {
  return (reservations.get(url)?.size ?? 0) > 0;
}

export function createUploadReservation(options: {
  newUrls: readonly string[];
  previousUrls: readonly string[];
  markCommitted: (url: string) => void;
  retainNew?: (url: string) => void;
  release: (url: string) => void;
  deleteNew?: (url: string) => Promise<void>;
  deletePrevious: (url: string) => Promise<void>;
}): UploadReservation {
  let settled = false;
  const reservedUrls = [...new Set([...options.newUrls, ...options.previousUrls])];
  const retain = (): boolean => {
    if (settled) return false;
    settled = true;
    options.newUrls.forEach((url) => (options.retainNew ?? options.markCommitted)(url));
    reservedUrls.forEach(options.release);
    return options.newUrls.length > 0;
  };
  return {
    async commit() {
      if (settled) return false;
      settled = true;
      options.newUrls.forEach(options.markCommitted);
      reservedUrls.forEach(options.release);

      let cleanupFailed = false;
      for (const url of new Set(options.previousUrls)) {
        try {
          await options.deletePrevious(url);
        } catch {
          cleanupFailed = true;
        }
      }
      return cleanupFailed;
    },
    retain,
    async rollback(cleanupNewUploads = false) {
      if (settled) return false;
      if (!cleanupNewUploads) {
        retain();
        return false;
      }
      settled = true;
      reservedUrls.forEach(options.release);
      if (!options.deleteNew) return false;
      let cleanupFailed = false;
      for (const url of new Set(options.newUrls)) {
        try {
          await options.deleteNew(url);
        } catch {
          cleanupFailed = true;
        }
      }
      return cleanupFailed;
    },
  };
}

export async function runUploadExclusive(
  lock: { current: boolean },
  action: () => Promise<void>
): Promise<boolean> {
  if (lock.current) return false;
  lock.current = true;
  try {
    await action();
    return true;
  } finally {
    lock.current = false;
  }
}

export async function processFilesSequentially<T>(
  files: readonly T[],
  upload: (file: T) => Promise<void>
): Promise<void> {
  for (const file of files) {
    await upload(file);
  }
}

export function getUploadedFileId(url: string): number | null {
  const match = /^\/api\/files\/([1-9]\d*)$/.exec(url);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) ? id : null;
}

export function shouldDeleteUploadedFile(url: string, persistedUrls: readonly string[] = []): boolean {
  return getUploadedFileId(url) !== null && !persistedUrls.includes(url);
}

export function getUncommittedUploadedFileIds(
  uploadedUrls: readonly string[],
  committedUrls: readonly string[],
  reservedUrls: readonly string[] = []
): number[] {
  const committed = new Set(committedUrls);
  const reserved = new Set(reservedUrls);
  return Array.from(
    new Set(
      uploadedUrls
        .filter((url) => !committed.has(url) && !reserved.has(url))
        .map(getUploadedFileId)
        .filter((fileId): fileId is number => fileId !== null)
    )
  );
}

export function getReplacedPersistedFileIds(
  persistedUrls: readonly string[],
  currentUrls: readonly string[]
): number[] {
  const current = new Set(currentUrls);
  return Array.from(
    new Set(
      persistedUrls
        .filter((url) => !current.has(url))
        .map(getUploadedFileId)
        .filter((fileId): fileId is number => fileId !== null)
    )
  );
}

export function getUploadFailurePolicy(error: unknown): { restartUpload: boolean; retryable: boolean } {
  const status = error instanceof ApiError ? error.status : null;
  return {
    restartUpload: status !== null && [400, 404, 410].includes(status),
    retryable: status === null || ![401, 403].includes(status),
  };
}

export async function requestPresignedUpload(
  file: File,
  category: FileCategory,
  request: FileUploadRequest = apiFetch,
  signal?: AbortSignal
): Promise<PresignedUpload> {
  const validation = validateClientFile(file, category);
  if (!validation.valid) throw new Error(validation.error);

  const result = await request<PresignedUpload>('/api/files/presign', {
    method: 'POST',
    ...(signal ? { signal } : {}),
    body: JSON.stringify({
      fileName: validation.safeFileName,
      mimeType: validation.mimeType,
      sizeBytes: file.size,
      category,
    }),
  });

  let uploadUrl: URL;
  try {
    uploadUrl = new URL(result.uploadUrl);
  } catch {
    throw new Error('The server returned an invalid upload URL.');
  }
  if (
    !Number.isSafeInteger(result.fileId) ||
    result.fileId <= 0 ||
    result.method !== 'PUT' ||
    uploadUrl.protocol !== 'https:' ||
    result.headers?.['Content-Type'] !== validation.mimeType
  ) {
    throw new Error('The server returned invalid upload instructions.');
  }

  return result;
}

export function putFileToPresignedUrl(
  file: File,
  upload: PresignedUpload,
  onProgress: (progress: number) => void,
  createXhr: () => XMLHttpRequest = () => new XMLHttpRequest(),
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = createXhr();
    let settled = false;
    const cleanup = () => {
      signal?.removeEventListener('abort', handleSignalAbort);
      xhr.onload = null;
      xhr.onerror = null;
      xhr.ontimeout = null;
      xhr.onabort = null;
      xhr.upload.onprogress = null;
    };
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      action();
    };
    const handleSignalAbort = () => xhr.abort();

    if (signal?.aborted) {
      reject(new Error('File upload was cancelled.'));
      return;
    }

    xhr.open(upload.method, upload.uploadUrl, true);
    for (const [name, value] of Object.entries(upload.headers)) {
      xhr.setRequestHeader(name, value);
    }
    signal?.addEventListener('abort', handleSignalAbort, { once: true });

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        finish(() => {
          onProgress(100);
          resolve();
        });
      } else {
        finish(() => reject(new Error(`Storage upload failed (${xhr.status}). Please retry the upload.`)));
      }
    };
    xhr.onerror = () =>
      finish(() => reject(new Error('Could not reach file storage. Check your connection and retry.')));
    xhr.ontimeout = () => finish(() => reject(new Error('File upload timed out. Please retry.')));
    xhr.onabort = () => finish(() => reject(new Error('File upload was cancelled.')));
    xhr.timeout = 120_000;
    xhr.send(file);
  });
}

export async function confirmUploadedFile(
  fileId: number,
  request: FileUploadRequest = apiFetch,
  signal?: AbortSignal
): Promise<ConfirmedUploadedFile> {
  const result = await request<{ file: ConfirmedUploadedFile }>('/api/files/confirm', {
    method: 'POST',
    ...(signal ? { signal } : {}),
    body: JSON.stringify({ fileId }),
  });
  const file = result?.file;
  if (
    !file ||
    file.id !== fileId ||
    file.status !== 'READY' ||
    getUploadedFileId(file.url) !== fileId ||
    !file.fileName ||
    !Number.isFinite(file.sizeBytes) ||
    file.sizeBytes <= 0
  ) {
    throw new Error('The server did not confirm this file. Retry confirmation before attaching it.');
  }
  return file;
}

export async function deleteUploadedFile(
  fileId: number,
  request: FileUploadRequest = apiFetch
): Promise<void> {
  try {
    await request<{ ok: boolean }>(`/api/files/${fileId}`, { method: 'DELETE' });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return;
    throw error;
  }
}

export async function uploadPresignedFile(
  file: File,
  category: FileCategory,
  onProgress: (progress: number) => void,
  dependencies: FileUploadClientDependencies = {}
): Promise<ConfirmedUploadedFile> {
  const request = dependencies.request ?? apiFetch;
  const upload = await requestPresignedUpload(file, category, request);
  await putFileToPresignedUrl(file, upload, onProgress, dependencies.createXhr);
  return confirmUploadedFile(upload.fileId, request);
}
