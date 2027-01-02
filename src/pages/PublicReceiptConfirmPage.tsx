import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Loader2, ShieldCheck } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatDateIN, formatINR } from '../lib/format';

interface PublicReceiptSummary {
  paymentId: number;
  hostelName: string;
  studentFirstName: string;
  amount: number;
  method: string;
  paidAt: string;
  invoiceNumber: string;
  periodLabel: string;
  studentConfirmationStatus: string;
  studentDisputeReason?: string | null;
}

function extractReceiptConfirmToken(search: string, hash: string): string {
  const fromQuery = new URLSearchParams(search).get('token')?.trim();
  if (fromQuery) return fromQuery;
  const fromHash = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash).get('token')?.trim();
  return fromHash || '';
}

export function PublicReceiptConfirmPage() {
  const location = useLocation();
  const [token, setToken] = useState(() => extractReceiptConfirmToken(location.search, location.hash));

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<PublicReceiptSummary | null>(null);
  const [showDisputeForm, setShowDisputeForm] = useState(false);
  const [disputeReason, setDisputeReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [completedStatus, setCompletedStatus] = useState<string | null>(null);

  useEffect(() => {
    const incoming = extractReceiptConfirmToken(location.search, location.hash);
    if (incoming && incoming !== token) {
      setToken(incoming);
    }
    if ((incoming || token) && typeof window !== 'undefined' && (window.location.search || window.location.hash)) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [location.search, location.hash, token]);

  useEffect(() => {
    if (!token) {
      setError('This confirmation link is missing or invalid.');
      setLoading(false);
      return;
    }
    let active = true;
    apiFetch<PublicReceiptSummary>(`/api/public/receipt-confirm/${encodeURIComponent(token)}`)
      .then((res) => {
        if (!active) return;
        setReceipt(res);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'This link is invalid or has expired.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  const handleAction = async (action: 'CONFIRM' | 'DISPUTE') => {
    if (!token || submitting) return;
    if (action === 'DISPUTE' && disputeReason.trim().length < 5) {
      setError('Please enter at least 5 characters explaining the mismatch.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiFetch<{ ok: boolean; studentConfirmationStatus: string }>(
        `/api/public/receipt-confirm/${encodeURIComponent(token)}`,
        {
          method: 'POST',
          body: JSON.stringify(
            action === 'CONFIRM'
              ? { action: 'CONFIRM' }
              : { action: 'DISPUTE', reason: disputeReason.trim() }
          ),
        }
      );
      setCompletedStatus(res.studentConfirmationStatus);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit response.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="pg-canvas-grid flex min-h-dvh items-center justify-center px-4 py-10 text-slate-900 dark:text-slate-100">
      <div className="pg-card-static w-full max-w-md space-y-5 p-6 shadow-xl">
        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#065F46] dark:text-emerald-400">
          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          <span>PGMantra Digital Receipt Verification</span>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Loading receipt details…</span>
          </div>
        ) : completedStatus === 'CONFIRMED' ? (
          <div className="space-y-4 text-center">
            <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-600 dark:text-emerald-400" />
            <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
              Receipt Confirmed
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Thank you, {receipt?.studentFirstName}! Your payment of{' '}
              <strong className="font-mono">{formatINR(receipt?.amount ?? 0)}</strong> to{' '}
              <strong>{receipt?.hostelName}</strong> is now confirmed on your digital register.
            </p>
            <Link to="/login" className="pg-btn-primary inline-flex min-h-[44px] px-5 py-2 text-sm">
              Open Student Portal
            </Link>
          </div>
        ) : completedStatus === 'DISPUTED' ? (
          <div className="space-y-4 text-center">
            <AlertTriangle className="mx-auto h-12 w-12 text-amber-600 dark:text-amber-400" />
            <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
              Mismatch Reported
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              We have alerted your hostel owner at <strong>{receipt?.hostelName}</strong> to review and update your payment entry.
            </p>
            <Link to="/login" className="pg-btn-secondary inline-flex min-h-[44px] px-5 py-2 text-sm">
              Open Student Portal
            </Link>
          </div>
        ) : error && !receipt ? (
          <div className="space-y-4 text-center">
            <AlertTriangle className="mx-auto h-10 w-10 text-amber-600 dark:text-amber-400" />
            <h1 className="font-display text-lg font-bold">Link Unavailable</h1>
            <p className="text-sm text-slate-600 dark:text-slate-300">{error}</p>
            <Link to="/login" className="pg-btn-primary inline-flex min-h-[44px] px-5 py-2 text-sm">
              Sign in to Student Portal
            </Link>
          </div>
        ) : receipt ? (
          <div className="space-y-4">
            <div>
              <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                Hi {receipt.studentFirstName}, please confirm your payment
              </h1>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {receipt.hostelName} recorded the rent entry below:
              </p>
            </div>

            <div className="space-y-2 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm dark:border-slate-800 dark:bg-slate-950/70">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Amount Recorded</span>
                <span className="font-mono text-base font-bold text-[#065F46] dark:text-emerald-400">
                  {formatINR(receipt.amount)}
                </span>
              </div>
              <div className="flex justify-between gap-2 text-xs">
                <span className="text-slate-500 dark:text-slate-400">Payment Mode</span>
                <span className="font-semibold">{receipt.method}</span>
              </div>
              <div className="flex justify-between gap-2 text-xs">
                <span className="text-slate-500 dark:text-slate-400">Rent Period / Invoice</span>
                <span className="font-semibold">
                  {receipt.periodLabel || receipt.invoiceNumber}
                </span>
              </div>
              <div className="flex justify-between gap-2 text-xs">
                <span className="text-slate-500 dark:text-slate-400">Date</span>
                <span className="font-semibold">{formatDateIN(receipt.paidAt)}</span>
              </div>
            </div>

            {error && <p className="text-xs font-medium text-rose-600 dark:text-rose-400">{error}</p>}

            {showDisputeForm ? (
              <div className="space-y-3 rounded-xl border border-amber-300/60 bg-amber-50/70 p-3.5 dark:border-amber-700/50 dark:bg-amber-950/25">
                <label htmlFor="public-dispute-reason" className="block text-xs font-semibold">
                  What is wrong with this entry?
                </label>
                <textarea
                  id="public-dispute-reason"
                  rows={2}
                  maxLength={240}
                  value={disputeReason}
                  onChange={(e) => setDisputeReason(e.target.value)}
                  placeholder="e.g., I paid ₹6,000 in Cash, not ₹4,000"
                  className="w-full rounded-xl border border-slate-300 bg-white p-2.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setShowDisputeForm(false)}
                    className="min-h-[42px] flex-1 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleAction('DISPUTE')}
                    className="min-h-[42px] flex-1 rounded-xl bg-amber-600 px-3 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-60"
                  >
                    {submitting ? 'Sending…' : 'Send Mismatch'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleAction('CONFIRM')}
                  className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#065F46] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60 dark:bg-emerald-600"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {submitting ? 'Confirming…' : `Yes, I Paid ${formatINR(receipt.amount)}`}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setShowDisputeForm(true)}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                  Report Mismatch
                </button>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </main>
  );
}
