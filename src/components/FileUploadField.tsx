import React, { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import { FileText, RotateCw, Upload, X } from 'lucide-react';
import {
  confirmUploadedFile,
  createUploadReservation,
  deleteUploadedFile,
  getAttachmentRemovalDisposition,
  getReplacementCleanupPlan,
  hasActiveUploadReservation,
  getUncommittedUploadedFileIds,
  getUploadFailurePolicy,
  getUploadedFileId,
  processFilesSequentially,
  putFileToPresignedUrl,
  requestPresignedUpload,
  runUploadExclusive,
  type ConfirmedUploadedFile,
  type UploadReservation,
} from '../lib/fileUploadClient.ts';
import { compressImageFile } from '../lib/imageCompression.ts';
import { FILE_CATEGORY_POLICIES, validateClientFile, type FileCategory } from '../lib/fileValidation.ts';

interface UploadTask {
  key: string;
  file: File;
  status: 'uploading' | 'confirming' | 'failed';
  progress: number;
  error?: string;
  ticket?: Awaited<ReturnType<typeof requestPresignedUpload>>;
  uploadedToStorage?: boolean;
  retryable: boolean;
}

interface FileDetails {
  fileName: string;
  sizeBytes?: number;
}

export interface FileUploadFieldProps {
  label: string;
  category: FileCategory;
  value: string[];
  persistedUrls?: string[];
  onChange: (fileUrls: string[]) => void;
  multiple?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  helperText?: string;
  onBusyChange?: (busy: boolean) => void;
}

export interface FileUploadFieldHandle {
  reserve: () => UploadReservation;
}

function formatFileSize(sizeBytes?: number): string {
  if (!Number.isFinite(sizeBytes) || !sizeBytes || sizeBytes < 0) return 'Size unavailable';
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Upload failed. Please try again.';
}

export const FileUploadField = forwardRef<FileUploadFieldHandle, FileUploadFieldProps>(function FileUploadField({
  label,
  category,
  value,
  persistedUrls = [],
  onChange,
  multiple = false,
  disabled = false,
  readOnly = false,
  helperText,
  onBusyChange,
}, ref) {
  const inputId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [tasks, setTasks] = useState<UploadTask[]>([]);
  const [fileDetails, setFileDetails] = useState<Record<string, FileDetails>>({});
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const uploadLock = useRef(false);
  const mounted = useRef(false);
  const activeUpload = useRef<AbortController | null>(null);
  const ownedUploads = useRef(new Set<string>());
  const committedUploads = useRef(new Set<string>());
  const retainedUploads = useRef(new Set<string>());
  const pendingTicketIds = useRef(new Set<number>());
  const reservedUploads = useRef(new Map<string, Set<symbol>>());
  const persistedReplacements = useRef(new Set<string>());
  const currentValue = useRef(value);
  currentValue.current = value;
  const persistedUrlsRef = useRef(persistedUrls);
  persistedUrlsRef.current = persistedUrls;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      activeUpload.current?.abort();
      onBusyChange?.(false);
      for (const fileId of pendingTicketIds.current) {
        void deleteUploadedFile(fileId).catch((error) => {
          console.error('Failed to clean up an abandoned upload ticket:', error);
        });
      }
      for (const fileId of getUncommittedUploadedFileIds(
        [...ownedUploads.current],
        [...committedUploads.current, ...retainedUploads.current],
        [...reservedUploads.current.keys()]
      )) {
        void deleteUploadedFile(fileId).catch((error) => {
          console.error('Failed to clean up an abandoned uploaded file:', error);
        });
      }
    };
  }, []);

  const updateTask = (key: string, updates: Partial<UploadTask>) => {
    if (!mounted.current) return;
    setTasks((current) => current.map((task) => (task.key === key ? { ...task, ...updates } : task)));
  };

  const removeTask = (key: string) => {
    if (!mounted.current) return;
    setTasks((current) => current.filter((task) => task.key !== key));
  };

  const handleUpload = async (task: UploadTask, retry = false): Promise<void> => {
    if (!mounted.current) return;
    let ticket = task.ticket;
    let uploadedToStorage = task.uploadedToStorage ?? false;
    const controller = new AbortController();
    activeUpload.current = controller;
    try {
      if (uploadedToStorage && ticket) {
        updateTask(task.key, { status: 'confirming', error: undefined });
      } else {
        if (retry && ticket) {
          await deleteUploadedFile(ticket.fileId);
          pendingTicketIds.current.delete(ticket.fileId);
          ticket = undefined;
          if (!mounted.current) return;
        }

        const compression = await compressImageFile(task.file, category);
        const preparedFile = compression.file;
        const validation = validateClientFile(preparedFile, category);
        if (!validation.valid) {
          updateTask(task.key, { status: 'failed', error: validation.error, retryable: false });
          return;
        }

        ticket = await requestPresignedUpload(preparedFile, category, undefined, controller.signal);
        pendingTicketIds.current.add(ticket.fileId);
        if (controller.signal.aborted || !mounted.current) throw new Error('Upload was cancelled.');
        updateTask(task.key, {
          status: 'uploading',
          progress: 0,
          ticket,
          uploadedToStorage: false,
          error: undefined,
        });
        await putFileToPresignedUrl(preparedFile, ticket, (progress) => {
          updateTask(task.key, { progress });
        }, undefined, controller.signal);
        if (controller.signal.aborted || !mounted.current) throw new Error('Upload was cancelled.');
        uploadedToStorage = true;
        updateTask(task.key, { status: 'confirming', uploadedToStorage: true, progress: 100 });
      }

      if (!ticket) throw new Error('Upload could not be prepared. Please retry.');
      const confirmed = await confirmUploadedFile(ticket.fileId, undefined, controller.signal);
      if (controller.signal.aborted || !mounted.current) throw new Error('Upload was cancelled.');
      pendingTicketIds.current.delete(ticket.fileId);
      const attachment = toAttachmentDetails(confirmed);
      const replacementPlan = multiple
        ? { deleteNow: [], deferDelete: [] }
        : getReplacementCleanupPlan(
            currentValue.current,
            [...ownedUploads.current],
            [
              ...committedUploads.current,
              ...retainedUploads.current,
              ...reservedUploads.current.keys(),
            ],
            persistedUrlsRef.current
          );
      replacementPlan.deferDelete.forEach((url) => persistedReplacements.current.add(url));
      setFileDetails((current) => ({ ...current, [attachment.url]: attachment.details }));
      ownedUploads.current.add(attachment.url);
      const nextValue = multiple
        ? Array.from(new Set([...currentValue.current, attachment.url]))
        : [attachment.url];
      currentValue.current = nextValue;
      onChange(nextValue);
      removeTask(task.key);
      for (const replacedUrl of replacementPlan.deleteNow) {
        const replacedFileId = getUploadedFileId(replacedUrl);
        if (replacedFileId === null) continue;
        try {
          await deleteUploadedFile(replacedFileId);
          ownedUploads.current.delete(replacedUrl);
          committedUploads.current.delete(replacedUrl);
        } catch (error) {
          if (mounted.current) setActionError(getErrorMessage(error));
        }
      }
    } catch (error) {
      if (controller.signal.aborted || !mounted.current) {
        if (ticket) {
          try {
            await deleteUploadedFile(ticket.fileId);
            pendingTicketIds.current.delete(ticket.fileId);
          } catch (cleanupError) {
            console.error('Failed to clean up an abandoned upload ticket:', cleanupError);
          }
        }
        return;
      }
      const { restartUpload, retryable } = getUploadFailurePolicy(error);
      updateTask(task.key, {
        status: 'failed',
        ticket,
        uploadedToStorage: restartUpload ? false : uploadedToStorage,
        error: getErrorMessage(error),
        retryable,
      });
    } finally {
      if (activeUpload.current === controller) activeUpload.current = null;
    }
  };

  const handleSelection = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (files.length === 0 || disabled || readOnly) return;
    const selected = multiple ? files : files.slice(0, 1);
    const newTasks = selected.map((file): UploadTask => {
      const validation = validateClientFile(file, category);
      return {
        key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        file,
        status: validation.valid ? 'uploading' : 'failed',
        progress: 0,
        error: validation.valid ? undefined : validation.error,
        retryable: validation.valid,
      };
    });

    await runUploadExclusive(uploadLock, async () => {
      if (!mounted.current) return;
      setBusy(true);
      onBusyChange?.(true);
      setTasks((current) => [...current, ...newTasks]);
      try {
        await processFilesSequentially(
          newTasks.filter((task) => task.status !== 'failed'),
          (task) => handleUpload(task)
        );
      } finally {
        if (mounted.current) {
          setBusy(false);
          onBusyChange?.(false);
        }
      }
    });
  };

  const handleRetry = async (task: UploadTask) => {
    if (disabled || readOnly || !task.retryable) return;
    await runUploadExclusive(uploadLock, async () => {
      if (!mounted.current) return;
      setBusy(true);
      onBusyChange?.(true);
      try {
        await handleUpload(task, true);
      } finally {
        if (mounted.current) {
          setBusy(false);
          onBusyChange?.(false);
        }
      }
    });
  };

  const handleRemoveAttachment = async (url: string) => {
    const fileId = getUploadedFileId(url);
    if (fileId === null || disabled || readOnly) return;
    await runUploadExclusive(uploadLock, async () => {
      if (!mounted.current) return;
      setBusy(true);
      setActionError(null);
      onBusyChange?.(true);
      try {
        const disposition = getAttachmentRemovalDisposition(
          url,
          [...ownedUploads.current],
          [
            ...committedUploads.current,
            ...retainedUploads.current,
            ...reservedUploads.current.keys(),
          ],
          persistedUrlsRef.current
        );
        if (disposition === 'delete-now') {
          await deleteUploadedFile(fileId);
          if (!mounted.current) return;
          ownedUploads.current.delete(url);
          committedUploads.current.delete(url);
        } else if (disposition === 'defer-delete') {
          persistedReplacements.current.add(url);
        }
        const nextValue = currentValue.current.filter((item) => item !== url);
        currentValue.current = nextValue;
        onChange(nextValue);
        setFileDetails((current) => {
          const { [url]: _removed, ...remaining } = current;
          return remaining;
        });
      } catch (error) {
        if (mounted.current) setActionError(getErrorMessage(error));
      } finally {
        if (mounted.current) {
          setBusy(false);
          onBusyChange?.(false);
        }
      }
    });
  };

  const handleRemoveTask = async (task: UploadTask) => {
    if (disabled || readOnly) return;
    await runUploadExclusive(uploadLock, async () => {
      if (!mounted.current) return;
      setBusy(true);
      setActionError(null);
      onBusyChange?.(true);
      try {
        if (task.ticket) await deleteUploadedFile(task.ticket.fileId);
        if (task.ticket) pendingTicketIds.current.delete(task.ticket.fileId);
        removeTask(task.key);
      } catch (error) {
        updateTask(task.key, { error: getErrorMessage(error) });
      } finally {
        if (mounted.current) {
          setBusy(false);
          onBusyChange?.(false);
        }
      }
    });
  };

  useImperativeHandle(ref, () => ({
    reserve() {
      const newUrls = currentValue.current.filter(
        (url) => ownedUploads.current.has(url) && !committedUploads.current.has(url)
      );
      const previousUrls = [...persistedReplacements.current].filter(
        (url) => !currentValue.current.includes(url)
      );
      const token = Symbol('file-upload-reservation');
      for (const url of new Set([...newUrls, ...previousUrls])) {
        const reservations = reservedUploads.current.get(url) ?? new Set<symbol>();
        reservations.add(token);
        reservedUploads.current.set(url, reservations);
      }

      return createUploadReservation({
        newUrls,
        previousUrls,
        markCommitted: (url) => {
          if (ownedUploads.current.has(url)) {
            committedUploads.current.add(url);
            retainedUploads.current.delete(url);
          }
        },
        retainNew: (url) => {
          if (ownedUploads.current.has(url)) retainedUploads.current.add(url);
        },
        release: (url) => {
          const reservations = reservedUploads.current.get(url);
          reservations?.delete(token);
          if (reservations?.size === 0) reservedUploads.current.delete(url);
        },
        deleteNew: async (url) => {
          if (
            mounted.current ||
            committedUploads.current.has(url) ||
            retainedUploads.current.has(url) ||
            hasActiveUploadReservation(url, reservedUploads.current)
          ) {
            return;
          }
          const fileId = getUploadedFileId(url);
          if (fileId === null) return;
          try {
            await deleteUploadedFile(fileId);
            ownedUploads.current.delete(url);
          } catch (error) {
            console.error('Failed to clean up an upload after a rejected parent save:', error);
            throw error;
          }
        },
        deletePrevious: async (url) => {
          if (hasActiveUploadReservation(url, reservedUploads.current)) return;
          const fileId = getUploadedFileId(url);
          if (fileId !== null) {
            try {
              await deleteUploadedFile(fileId);
              ownedUploads.current.delete(url);
              committedUploads.current.delete(url);
              retainedUploads.current.delete(url);
            } catch (error) {
              if (mounted.current) setActionError(getErrorMessage(error));
              throw error;
            }
          }
          persistedReplacements.current.delete(url);
        },
      });
    },
  }));

  const visibleAttachments = value.map((url) => {
    const id = getUploadedFileId(url);
    const details = fileDetails[url];
    return {
      url,
      id,
      fileName: details?.fileName ?? (id === null ? 'Unrecognized file reference' : `Attachment ${id}`),
      sizeBytes: details?.sizeBytes,
    };
  });
  const locked = disabled || readOnly;
  const accept = FILE_CATEGORY_POLICIES[category].accept;

  return (
    <div className="w-full min-w-0">
      <label className="block text-xs font-medium text-slate-800 dark:text-slate-200">
        {label}
      </label>
      <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-center">
        {!readOnly && (
          <button
            type="button"
            aria-label={`${label}: ${multiple ? 'choose files' : 'choose file'}`}
            onClick={() => fileInput.current?.click()}
            disabled={locked || busy}
            className="inline-flex w-fit items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>{multiple ? 'Choose files' : value.length > 0 ? 'Replace file' : 'Choose file'}</span>
          </button>
        )}
        {!readOnly && (
          <input
            ref={fileInput}
            id={inputId}
            type="file"
            accept={accept}
            multiple={multiple}
            disabled={locked || busy}
            onChange={(event) => void handleSelection(event)}
            className="sr-only"
          />
        )}
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          {helperText ?? FILE_CATEGORY_POLICIES[category].helperLabel}
        </p>
      </div>

      {(visibleAttachments.length > 0 || tasks.length > 0) && (
        <ul className="mt-3 space-y-2" aria-label={`${label} attachments`}>
          {visibleAttachments.map((attachment) => (
            <li
              key={attachment.url}
              className="flex min-w-0 items-center gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"
            >
              <FileText className="h-4 w-4 shrink-0 text-teal-700 dark:text-teal-400" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium text-slate-800 dark:text-slate-200">{attachment.fileName}</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">{formatFileSize(attachment.sizeBytes)}</p>
              </div>
              {!locked && !busy && attachment.id !== null && (
                <button
                  type="button"
                  aria-label={`Remove ${attachment.fileName}`}
                  onClick={() => void handleRemoveAttachment(attachment.url)}
                  className="shrink-0 rounded-md p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-700 dark:hover:bg-red-950/40 dark:hover:text-red-300"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </li>
          ))}
          {tasks.map((task) => (
            <li
              key={task.key}
              className="min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950"
            >
              <div className="flex items-center gap-3">
                <FileText className="h-4 w-4 shrink-0 text-teal-700 dark:text-teal-400" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-slate-800 dark:text-slate-200">{task.file.name}</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">{formatFileSize(task.file.size)}</p>
                </div>
                {task.status === 'failed' && task.retryable && !locked && (
                  <button
                    type="button"
                    onClick={() => void handleRetry(task)}
                    disabled={busy}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-teal-700 hover:bg-teal-50 disabled:opacity-50 dark:text-teal-300 dark:hover:bg-teal-950/40"
                  >
                    <RotateCw className="h-3.5 w-3.5" />
                    Retry
                  </button>
                )}
                {!locked && task.status === 'failed' && (
                  <button
                    type="button"
                    aria-label={`Remove ${task.file.name}`}
                    onClick={() => void handleRemoveTask(task)}
                    disabled={busy}
                    className="shrink-0 rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              {task.status === 'uploading' && (
                <div className="mt-2">
                  <div
                    className="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"
                    role="progressbar"
                    aria-label={`Uploading ${task.file.name}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={task.progress}
                  >
                    <div className="h-full rounded-full bg-teal-600 transition-[width]" style={{ width: `${task.progress}%` }} />
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">Uploading {task.progress}%</p>
                </div>
              )}
              {task.status === 'confirming' && (
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">Confirming upload…</p>
              )}
              {task.error && (
                <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-300">
                  {task.error}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {actionError && (
        <p role="alert" className="mt-2 text-xs text-red-700 dark:text-red-300">
          {actionError}
        </p>
      )}
    </div>
  );
});

function toAttachmentDetails(file: ConfirmedUploadedFile): { url: string; details: FileDetails } {
  return {
    url: `/api/files/${file.id}`,
    details: { fileName: file.fileName, sizeBytes: file.sizeBytes },
  };
}
