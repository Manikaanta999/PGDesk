import React, {
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { CheckCircle2, Loader2, RotateCcw, Trash2, Upload, X } from 'lucide-react';
import {
  deleteUploadedFile,
  UploadCancelledError,
  uploadFileWithProgress,
  type UploadedFileResult,
} from '../../lib/fileUpload';
import {
  FILE_CATEGORY_POLICIES,
  type FileCategory,
} from '../../lib/fileValidation';

export interface FileUploadFieldHandle {
  markCommitted: () => void;
  cancel: () => void;
}

export interface FileUploadFieldProps {
  category: FileCategory;
  value: string | null | undefined;
  onChange: (url: string | null, fileMeta?: UploadedFileResult | null) => void;
  label: string;
  helperText?: string;
  disabled?: boolean;
  allowRemove?: boolean;
  variant?: 'default' | 'compact';
  cleanupOnUnmount?: boolean;
  committed?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onFileSelected?: (file: File) => void;
}

type UploadStatus = 'idle' | 'uploading' | 'confirming' | 'error';

export const FileUploadField = forwardRef<FileUploadFieldHandle, FileUploadFieldProps>(
  function FileUploadField(
    {
      category,
      value,
      onChange,
      label,
      helperText,
      disabled = false,
      allowRemove = false,
      variant = 'default',
      cleanupOnUnmount = true,
      committed,
      onBusyChange,
      onFileSelected,
    },
    ref
  ) {
    const inputId = useId();
    const helperId = useId();
    const inputRef = useRef<HTMLInputElement | null>(null);

    const [status, setStatus] = useState<UploadStatus>('idle');
    const [progress, setProgress] = useState<number>(0);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);

    const mountedRef = useRef(true);
    const committedRef = useRef<boolean>(Boolean(committed));
    if (committed !== undefined) {
      committedRef.current = committed;
    }

    const pendingFileIdRef = useRef<number | null>(null);
    const uncommittedFileIdRef = useRef<number | null>(null);
    const abortRef = useRef<(() => void) | null>(null);
    const lastFileRef = useRef<File | null>(null);
    const busyRef = useRef(false);
    const cleanupOnUnmountRef = useRef(cleanupOnUnmount);
    cleanupOnUnmountRef.current = cleanupOnUnmount;
    const onBusyChangeRef = useRef(onBusyChange);
    onBusyChangeRef.current = onBusyChange;

    const policy = FILE_CATEGORY_POLICIES[category];
    const isBusy = status === 'uploading' || status === 'confirming';

    useEffect(() => {
      if (!value) {
        setUploadedFileName(null);
      }
    }, [value]);

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
        abortRef.current?.();
        if (busyRef.current) {
          busyRef.current = false;
          onBusyChangeRef.current?.(false);
        }
        if (cleanupOnUnmountRef.current && !committedRef.current) {
          const pendingId = pendingFileIdRef.current;
          const uncommittedId = uncommittedFileIdRef.current;
          pendingFileIdRef.current = null;
          uncommittedFileIdRef.current = null;
          if (pendingId !== null) {
            void deleteUploadedFile(pendingId, { keepalive: true }).catch(() => {});
          }
          if (uncommittedId !== null && uncommittedId !== pendingId) {
            void deleteUploadedFile(uncommittedId, { keepalive: true }).catch(() => {});
          }
        }
      };
    }, []);

    const setBusy = (next: boolean) => {
      busyRef.current = next;
      onBusyChangeRef.current?.(next);
    };

    const startUpload = async (file: File) => {
      if (disabled || busyRef.current) return;
      lastFileRef.current = file;
      if (committed === undefined) {
        committedRef.current = false;
      }

      const previousUncommittedId = uncommittedFileIdRef.current;

      setStatus('uploading');
      setProgress(0);
      setErrorMessage(null);
      setBusy(true);

      try {
        const result = await uploadFileWithProgress({
          file,
          category,
          onProgress: (pct) => {
            if (!mountedRef.current) return;
            setProgress(pct);
            if (pct >= 95) {
              setStatus('confirming');
            }
          },
          onPendingFileId: (fileId) => {
            pendingFileIdRef.current = fileId;
          },
          registerAbort: (abortFn) => {
            abortRef.current = abortFn;
          },
        });

        pendingFileIdRef.current = null;
        abortRef.current = null;

        const idToDelete =
          previousUncommittedId !== null &&
          previousUncommittedId !== result.id &&
          uncommittedFileIdRef.current === previousUncommittedId
            ? previousUncommittedId
            : null;

        if (!mountedRef.current) {
          if (cleanupOnUnmountRef.current && !committedRef.current) {
            uncommittedFileIdRef.current = null;
            void deleteUploadedFile(result.id, { keepalive: true }).catch(() => {});
            if (idToDelete !== null) {
              void deleteUploadedFile(idToDelete, { keepalive: true }).catch(() => {});
            }
          }
          return;
        }

        uncommittedFileIdRef.current = result.id;
        if (idToDelete !== null) {
          void deleteUploadedFile(idToDelete).catch(() => {});
        }

        setUploadedFileName(result.fileName);
        setProgress(100);
        setStatus('idle');
        setBusy(false);
        onChange(result.url, result);
      } catch (err) {
        pendingFileIdRef.current = null;
        abortRef.current = null;

        if (!mountedRef.current) return;

        setBusy(false);
        if (err instanceof UploadCancelledError) {
          setStatus('idle');
          setProgress(0);
          setErrorMessage(null);
          return;
        }

        setStatus('error');
        setProgress(0);
        setErrorMessage(
          err instanceof Error ? err.message : 'Could not upload file. Please try again.'
        );
      }
    };

    const handleCancel = () => {
      abortRef.current?.();
    };

    const handleRetry = () => {
      if (lastFileRef.current && !disabled && !isBusy) {
        void startUpload(lastFileRef.current);
      }
    };

    const handleDismissError = () => {
      setStatus('idle');
      setErrorMessage(null);
      setProgress(0);
    };

    const handleRemove = () => {
      if (disabled || isBusy) return;
      const uncommittedId = uncommittedFileIdRef.current;
      if (uncommittedId !== null) {
        uncommittedFileIdRef.current = null;
        void deleteUploadedFile(uncommittedId).catch(() => {});
      }
      setUploadedFileName(null);
      setErrorMessage(null);
      setStatus('idle');
      onChange(null, null);
    };

    const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
      const selected = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (!selected) return;
      onFileSelected?.(selected);
      void startUpload(selected);
    };

    useImperativeHandle(
      ref,
      () => ({
        markCommitted() {
          committedRef.current = true;
          pendingFileIdRef.current = null;
          uncommittedFileIdRef.current = null;
        },
        cancel() {
          abortRef.current?.();
        },
      }),
      []
    );

    const isCompact = variant === 'compact';
    const buttonText = value ? 'Replace file' : 'Choose file';

    return (
      <div className="w-full min-w-0">
        <label
          htmlFor={inputId}
          className="block text-xs font-medium text-slate-800 dark:text-slate-200"
        >
          {label}
        </label>

        <div
          className={`mt-1.5 flex flex-wrap items-center gap-2 ${
            isCompact ? 'flex-row' : 'flex-col items-start sm:flex-row sm:items-center'
          }`}
        >
          <input
            ref={inputRef}
            id={inputId}
            type="file"
            accept={policy.accept}
            disabled={disabled || isBusy}
            aria-describedby={helperId}
            onChange={handleFileChange}
            className="sr-only"
          />

          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={disabled || isBusy}
            className={`inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800 ${
              isCompact ? 'min-h-[36px] px-3 py-1.5 text-xs' : 'min-h-[40px] px-3.5 py-2 text-xs'
            }`}
          >
            {isBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-700 dark:text-teal-400" />
            ) : (
              <Upload className="h-3.5 w-3.5 text-teal-700 dark:text-teal-400" />
            )}
            <span>{isBusy ? 'Uploading...' : buttonText}</span>
          </button>

          {value && !isBusy && (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span className="max-w-[200px] truncate">
                {uploadedFileName || 'File attached'}
              </span>
              {allowRemove && !disabled && (
                <button
                  type="button"
                  onClick={handleRemove}
                  aria-label={`Remove ${label}`}
                  className="ml-0.5 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-red-50 hover:text-red-700 dark:text-slate-400 dark:hover:bg-red-950/40 dark:hover:text-red-300"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Remove</span>
                </button>
              )}
            </span>
          )}
        </div>

        <p id={helperId} className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
          {helperText ?? policy.helperLabel}
        </p>

        {isBusy && (
          <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-800 dark:bg-slate-950">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                {status === 'confirming'
                  ? 'Confirming upload...'
                  : `Uploading ${progress}%`}
              </span>
              <button
                type="button"
                onClick={handleCancel}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <X className="h-3 w-3" />
                <span>Cancel</span>
              </button>
            </div>
            <div
              role="progressbar"
              aria-label={`Uploading ${label}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
              className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800"
            >
              <div
                className="h-full rounded-full bg-teal-600 transition-[width] duration-150"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
        )}

        {status === 'error' && errorMessage && (
          <div
            role="alert"
            className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300"
          >
            <span className="min-w-0 flex-1">{errorMessage}</span>
            <div className="flex items-center gap-1.5">
              {lastFileRef.current && !disabled && (
                <button
                  type="button"
                  onClick={handleRetry}
                  className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1 text-[11px] font-semibold text-teal-700 shadow-xs hover:bg-teal-50 dark:bg-slate-900 dark:text-teal-300 dark:hover:bg-slate-800"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Retry</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleDismissError}
                aria-label="Dismiss upload error"
                className="rounded-md p-1 text-red-600 hover:bg-red-100 dark:text-red-300 dark:hover:bg-red-900/40"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }
);
