import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Copy, Eraser, ExternalLink, PenTool, ShieldCheck, X } from 'lucide-react';
import { AccessibleModal } from '../ui/AccessibleModal';
import { apiFetch } from '../../lib/api';
import { uploadFileWithProgress } from '../../lib/fileUpload';
import { formatINR, formatTitleCase, isExternalMessagingDisabled } from '../../lib/format';
import {
  buildManualPaymentReceiptWhatsappText,
  buildWhatsAppDirectShareUrl,
} from '../../lib/whatsappTemplates';
import { useToast } from '../../context/ToastContext';

export interface DeskSignoffTarget {
  paymentId: number;
  tenantName: string;
  tenantPhone?: string | null;
  propertyName?: string | null;
  amount: number;
  method: string;
  periodLabel?: string;
  invoiceNumber?: string;
  remainingBalance?: number | null;
  confirmUrl?: string;
}

interface DeskSignoffModalProps {
  open: boolean;
  target: DeskSignoffTarget | null;
  onClose: () => void;
  onCompleted: () => Promise<void> | void;
}

export function DeskSignoffModal({
  open,
  target,
  onClose,
  onCompleted,
}: DeskSignoffModalProps) {
  const { showToast } = useToast();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const [hasStroke, setHasStroke] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    setHasStroke(false);
    setCopiedLink(false);
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  }, [target?.paymentId, open]);

  if (!open || !target) return null;

  const getPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    canvas.setPointerCapture?.(e.pointerId);
    const pt = getPoint(e);
    drawingRef.current = true;
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!ctx) return;
    const pt = getPoint(e);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    setHasStroke(true);
  };

  const handlePointerUp = () => {
    drawingRef.current = false;
  };

  const clearPad = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (canvas && ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    setHasStroke(false);
  };

  const exportSignatureFile = async (): Promise<File | null> => {
    const canvas = canvasRef.current;
    if (!canvas || !hasStroke) return null;
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/png')
    );
    if (!blob) return null;
    return new File([blob], `desk-signoff-${target.paymentId}.png`, { type: 'image/png' });
  };

  const handleConfirmSignoff = async (includeSignature: boolean) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      let signatureFileUrl: string | null = null;
      if (includeSignature && hasStroke) {
        const sigFile = await exportSignatureFile();
        if (sigFile) {
          const uploaded = await uploadFileWithProgress({
            file: sigFile,
            category: 'PAYMENT_SIGNATURE',
          });
          signatureFileUrl = uploaded.url;
        }
      }

      await apiFetch(`/api/billing/payments/${target.paymentId}/desk-signoff`, {
        method: 'POST',
        body: JSON.stringify({
          confirmedByName: target.tenantName,
          signatureFileUrl,
        }),
      });
      showToast(`Student digital sign-off saved for ${formatINR(target.amount)}!`, 'success');
      await onCompleted();
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not save sign-off', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AccessibleModal
      open={open}
      busy={submitting}
      onClose={onClose}
      ariaLabel="Student Digital Sign-Off"
    >
      <div className="pg-modal-panel flex max-h-[92dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:rounded-2xl dark:border-slate-800 dark:bg-[#0B1220]">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div className="min-w-0">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-[#065F46] dark:text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Digital Register Sign-Off
            </span>
            <h3 className="mt-1 font-display text-lg font-bold text-slate-900 dark:text-white">
              Hand Phone to Student
            </h3>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Skip sign-off"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto px-5 py-4">
          <div className="rounded-2xl border border-emerald-500/35 bg-emerald-50/80 p-4 text-sm text-slate-900 dark:border-emerald-500/30 dark:bg-emerald-950/25 dark:text-slate-100">
            <p className="leading-relaxed">
              &ldquo;I, <strong>{formatTitleCase(target.tenantName)}</strong>, confirm paying{' '}
              <strong className="font-mono text-[#065F46] dark:text-emerald-300">
                {formatINR(target.amount)}
              </strong>{' '}
              ({target.method})
              {target.periodLabel ? ` for ${target.periodLabel}` : ''}.&rdquo;
            </p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                <PenTool className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                Sign with finger below (optional)
              </span>
              {hasStroke && (
                <button
                  type="button"
                  onClick={clearPad}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <Eraser className="h-3 w-3" />
                  Clear
                </button>
              )}
            </div>
            <div className="overflow-hidden rounded-xl border-2 border-dashed border-slate-300 bg-white dark:border-slate-700">
              <canvas
                ref={canvasRef}
                width={380}
                height={140}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                className="h-36 w-full touch-none cursor-crosshair bg-white"
              />
            </div>
          </div>

          {(target.confirmUrl || target.tenantPhone) && (
            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-900/60">
              {target.confirmUrl && (
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-slate-600 dark:text-slate-300">
                    Student not at desk? Share 1-tap confirm link:
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const full =
                        target.confirmUrl!.startsWith('http') || typeof window === 'undefined'
                          ? target.confirmUrl!
                          : `${window.location.origin}${target.confirmUrl!}`;
                      navigator.clipboard?.writeText(full);
                      setCopiedLink(true);
                      showToast('1-tap confirmation link copied!');
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                  >
                    <Copy className="h-3 w-3" />
                    {copiedLink ? 'Copied' : 'Copy Link'}
                  </button>
                </div>
              )}
              {!isExternalMessagingDisabled() &&
                (() => {
                  const fullConfirm = target.confirmUrl
                    ? target.confirmUrl.startsWith('http') || typeof window === 'undefined'
                      ? target.confirmUrl
                      : `${window.location.origin}${target.confirmUrl}`
                    : null;
                  const waHref = buildWhatsAppDirectShareUrl(
                    target.tenantPhone,
                    buildManualPaymentReceiptWhatsappText({
                      tenantName: target.tenantName,
                      propertyName: target.propertyName,
                      amount: target.amount,
                      method: target.method,
                      periodLabel: target.periodLabel,
                      remainingBalance: target.remainingBalance ?? undefined,
                      confirmUrl: fullConfirm,
                    })
                  );
                  if (!waHref) return null;
                  return (
                    <a
                      href={waHref}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg bg-[#10B981]/15 px-3 py-2 text-xs font-semibold text-[#065F46] hover:bg-[#10B981]/25 dark:text-emerald-300"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>Share Receipt on WhatsApp (Free)</span>
                    </a>
                  );
                })()}
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-slate-200 bg-white px-5 py-3.5 pb-[max(0.85rem,env(safe-area-inset-bottom))] dark:border-slate-800 dark:bg-[#0B1220]">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="min-h-[44px] rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
          >
            Skip (Auto 72h)
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleConfirmSignoff(hasStroke)}
            className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60 dark:bg-emerald-600"
          >
            <CheckCircle2 className="h-4 w-4" />
            {submitting
              ? 'Saving...'
              : hasStroke
                ? `Confirm & Save Signature`
                : `I Confirm Paying ${formatINR(target.amount)}`}
          </button>
        </div>
      </div>
    </AccessibleModal>
  );
}
