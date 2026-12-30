import { Select } from '../../components/ui/Select';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CheckCircle2, MessageSquare, Send } from 'lucide-react';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { AuthorizedImage } from '../../components/ui/AuthorizedImage';
import { DuplicateConflictBanner } from '../../components/ui/DuplicateConflictBanner';
import { ErrorRetryCard } from '../../components/ui/ErrorRetryCard';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';
import { createClientIdempotencyKey, type DuplicateConflictInfo, parseDuplicateConflict } from '../../lib/duplicateProtection';
import {
  formatComplaintCategory,
  formatComplaintStatus,
  formatPriorityLabel,
} from '../../lib/dashboardHelpers';
import { formatDateIN, formatIndianPhone, formatTitleCase } from '../../lib/format';

interface ComplaintItem {
  id: number;
  title: string;
  category: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED';
  description: string;
  photoUrl?: string | null;
  propertyName: string;
  roomNumber?: string;
  bedLabel?: string;
  tenantName: string;
  tenantPhone: string | null;
  assignedToUserId: number | null;
  assignedToName: string | null;
  createdAt: string;
  comments: Array<{
    id: number;
    authorName: string;
    authorRole: string;
    body: string;
    createdAt: string;
  }>;
}

interface StaffOption {
  id: number;
  name: string;
  role: string;
}

export function ComplaintsPage() {
  const { tHeading } = useLanguage();
  const { showToast } = useToast();
  const [searchParams] = useSearchParams();
  const urlStatus = String(searchParams.get('status') || '').toUpperCase();
  const urlId = Number(searchParams.get('id') || 0);
  const initialStatus: 'ALL' | 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' =
    urlStatus === 'OPEN' || urlStatus === 'IN_PROGRESS' || urlStatus === 'RESOLVED' ? urlStatus : 'ALL';

  const [complaints, setComplaints] = useState<ComplaintItem[]>([]);
  const [staff, setStaff] = useState<StaffOption[]>([]);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'OPEN' | 'IN_PROGRESS' | 'RESOLVED'>(initialStatus);
  const [activeId, setActiveId] = useState<number | null>(urlId > 0 ? urlId : null);
  const [commentText, setCommentText] = useState('');
  const [updatingId, setUpdatingId] = useState<number | null>(null);
  const [postingComment, setPostingComment] = useState(false);
  const updatingRef = useRef<number | null>(null);
  const commentInFlightRef = useRef(false);
  const commentKeyRef = useRef<string | null>(null);
  const [commentConflict, setCommentConflict] = useState<DuplicateConflictInfo | null>(null);
  const detailRef = useRef<HTMLDivElement | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (urlStatus === 'OPEN' || urlStatus === 'IN_PROGRESS' || urlStatus === 'RESOLVED' || urlStatus === 'ALL') {
      setStatusFilter(urlStatus);
    }
    if (urlId > 0) {
      setActiveId(urlId);
    }
  }, [urlStatus, urlId]);

  const loadComplaints = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await apiFetch<{ complaints: ComplaintItem[]; staff: StaffOption[] }>('/api/complaints');
      setComplaints(res.complaints);
      setStaff(res.staff);
      if (res.complaints.length > 0 && !activeId) {
        setActiveId(res.complaints[0].id);
      }
    } catch (err: any) {
      const msg = err.message || 'Failed to load complaints';
      setLoadError(msg);
      showToast(msg, 'error');
    }
  }, [activeId, showToast]);

  useEffect(() => {
    loadComplaints();
  }, [loadComplaints]);

  const counts = useMemo(
    () => ({
      OPEN: complaints.filter((c) => c.status === 'OPEN').length,
      IN_PROGRESS: complaints.filter((c) => c.status === 'IN_PROGRESS').length,
      RESOLVED: complaints.filter((c) => c.status === 'RESOLVED').length,
    }),
    [complaints]
  );

  const filtered = complaints.filter((c) => statusFilter === 'ALL' || c.status === statusFilter);
  const active = filtered.find((c) => c.id === activeId) || filtered[0] || null;

  const handleSelectComplaint = (id: number) => {
    setActiveId(id);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setTimeout(() => {
        detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  };

  const updateComplaint = async (
    id: number,
    patch: { status?: string; assignedToUserId?: number | null },
    successMessage = 'Complaint updated'
  ) => {
    if (updatingId === id || updatingRef.current === id) return;
    updatingRef.current = id;
    setUpdatingId(id);
    try {
      await apiFetch(`/api/complaints/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      showToast(successMessage);
      await loadComplaints();
    } catch (err: any) {
      showToast(err.message || 'Update failed', 'error');
    } finally {
      updatingRef.current = null;
      setUpdatingId(null);
    }
  };

  const postComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!active || !commentText.trim() || postingComment || commentInFlightRef.current) return;
    commentInFlightRef.current = true;
    const idempotencyKey = commentKeyRef.current ?? createClientIdempotencyKey('cmt');
    commentKeyRef.current = idempotencyKey;
    setPostingComment(true);
    setCommentConflict(null);
    try {
      await apiFetch(`/api/complaints/${active.id}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body: commentText, idempotencyKey }),
      });
      commentKeyRef.current = null;
      setCommentText('');
      showToast('Reply sent to student');
      await loadComplaints();
    } catch (err: any) {
      const parsed = parseDuplicateConflict(err);
      if (parsed) {
        commentKeyRef.current = null;
        setCommentConflict(parsed);
      } else {
        showToast(err.message || 'Could not post comment', 'error');
      }
    } finally {
      commentInFlightRef.current = false;
      setPostingComment(false);
    }
  };

  return (
    <DashboardLayout
      title={tHeading('heading.pageComplaints')}
      breadcrumb="Home / Complaints"
      actions={
        statusFilter !== 'ALL' ? (
          <button
            type="button"
            onClick={() => setStatusFilter('ALL')}
            className="pg-btn-secondary min-h-[38px] px-3 text-xs"
          >
            Show All Complaints
          </button>
        ) : undefined
      }
    >
      <div className="space-y-6">
        {loadError && (
          <ErrorRetryCard
            title="Could not load complaints"
            message={loadError}
            onRetry={() => void loadComplaints()}
          />
        )}
        {/* 3 Summary Filter Cards */}
        <div className="grid grid-cols-3 gap-2.5 sm:gap-4">
          <button
            type="button"
            aria-pressed={statusFilter === 'OPEN'}
            onClick={() => setStatusFilter((prev) => (prev === 'OPEN' ? 'ALL' : 'OPEN'))}
            className={`pg-card-static p-3.5 text-left transition-colors sm:p-4 ${
              statusFilter === 'OPEN'
                ? 'border-red-500 ring-2 ring-red-500/20 dark:border-red-500'
                : 'hover:border-red-400/50'
            }`}
          >
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Open</p>
            <p className="mt-1 font-mono text-xl font-bold tabular-nums text-red-600 sm:text-2xl dark:text-red-400">
              {counts.OPEN}
            </p>
            <p className="mt-0.5 hidden text-xs text-slate-500 sm:block dark:text-slate-400">Needs attention</p>
          </button>

          <button
            type="button"
            aria-pressed={statusFilter === 'IN_PROGRESS'}
            onClick={() => setStatusFilter((prev) => (prev === 'IN_PROGRESS' ? 'ALL' : 'IN_PROGRESS'))}
            className={`pg-card-static p-3.5 text-left transition-colors sm:p-4 ${
              statusFilter === 'IN_PROGRESS'
                ? 'border-amber-500 ring-2 ring-amber-500/20 dark:border-amber-500'
                : 'hover:border-amber-400/50'
            }`}
          >
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">In Progress</p>
            <p className="mt-1 font-mono text-xl font-bold tabular-nums text-amber-700 sm:text-2xl dark:text-amber-400">
              {counts.IN_PROGRESS}
            </p>
            <p className="mt-0.5 hidden text-xs text-slate-500 sm:block dark:text-slate-400">Work started</p>
          </button>

          <button
            type="button"
            aria-pressed={statusFilter === 'RESOLVED'}
            onClick={() => setStatusFilter((prev) => (prev === 'RESOLVED' ? 'ALL' : 'RESOLVED'))}
            className={`pg-card-static p-3.5 text-left transition-colors sm:p-4 ${
              statusFilter === 'RESOLVED'
                ? 'border-emerald-500 ring-2 ring-emerald-500/20 dark:border-emerald-500'
                : 'hover:border-emerald-400/50'
            }`}
          >
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Resolved</p>
            <p className="mt-1 font-mono text-xl font-bold tabular-nums text-emerald-700 sm:text-2xl dark:text-emerald-400">
              {counts.RESOLVED}
            </p>
            <p className="mt-0.5 hidden text-xs text-slate-500 sm:block dark:text-slate-400">Completed</p>
          </button>
        </div>

        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-5">
            {filtered.length === 0 ? (
              <div className="pg-card-static p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                No complaints in this view.
              </div>
            ) : (
              filtered.map((c) => {
                const selected = active?.id === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => handleSelectComplaint(c.id)}
                    className={`pg-card-static w-full p-4 text-left transition-colors ${
                      selected
                        ? 'border-[#065F46] ring-2 ring-emerald-500/15 dark:border-emerald-400'
                        : 'hover:border-emerald-500/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[#065F46] dark:text-emerald-400">
                        {formatComplaintCategory(c.category)} · {formatPriorityLabel(c.priority)} Priority
                      </span>
                      <span
                        className={`font-semibold ${
                          c.status === 'RESOLVED'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : c.status === 'IN_PROGRESS'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {formatComplaintStatus(c.status)}
                      </span>
                    </div>
                    <p className="mt-1.5 font-medium text-slate-900 dark:text-white">{c.title}</p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {formatTitleCase(c.tenantName)}
                      {c.roomNumber ? ` · Room ${c.roomNumber}` : ''}
                      {c.bedLabel ? ` (${c.bedLabel})` : ''} · {c.propertyName} · {formatDateIN(c.createdAt)}
                    </p>
                  </button>
                );
              })
            )}
          </div>

          <div ref={detailRef} className="lg:col-span-7">
            {active ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-4 sm:flex-row sm:items-start dark:border-slate-800">
                  <div>
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      {active.propertyName}
                      {active.roomNumber ? ` · Room ${active.roomNumber}` : ''}
                      {active.bedLabel ? ` (${active.bedLabel})` : ''} · Raised by {formatTitleCase(active.tenantName)} (
                      {formatIndianPhone(active.tenantPhone)})
                    </p>
                    <h2 className="mt-1 font-display text-xl font-semibold text-slate-900 dark:text-white">
                      {active.title}
                    </h2>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {formatComplaintCategory(active.category)} · {formatPriorityLabel(active.priority)} Priority ·{' '}
                      {formatComplaintStatus(active.status)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {active.status !== 'RESOLVED' && (
                      <button
                        type="button"
                        disabled={updatingId === active.id}
                        onClick={() =>
                          updateComplaint(active.id, { status: 'RESOLVED' }, 'Complaint marked as resolved')
                        }
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#065F46] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>{updatingId === active.id ? 'Updating...' : 'Mark Resolved'}</span>
                      </button>
                    )}
                    <Select
                      aria-label="Complaint status"
                      disabled={updatingId === active.id}
                      value={active.status}
                      onChange={(e) => updateComplaint(active.id, { status: e.target.value })}
                      className="min-h-[38px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value="OPEN">Open</option>
                      <option value="IN_PROGRESS">In Progress</option>
                      <option value="RESOLVED">Resolved</option>
                    </Select>
                    <Select
                      aria-label="Assign staff member"
                      disabled={updatingId === active.id}
                      value={active.assignedToUserId ?? ''}
                      onChange={(e) =>
                        updateComplaint(active.id, {
                          assignedToUserId: e.target.value ? Number(e.target.value) : null,
                        })
                      }
                      className="min-h-[38px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value="">Unassigned</option>
                      {staff.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                </div>

                <p className="mt-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                  {active.description}
                </p>

                {active.photoUrl && (
                  <div className="mt-4">
                    <AuthorizedImage
                      src={active.photoUrl}
                      alt={`Attachment for ${active.title}`}
                      className="max-h-64 rounded-xl border border-slate-200 object-contain dark:border-slate-800"
                    />
                  </div>
                )}

                <div className="mt-6 border-t border-slate-200 pt-5 dark:border-slate-800">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                    <MessageSquare className="h-3.5 w-3.5" />
                    <span>Updates &amp; Replies ({active.comments.length})</span>
                  </h3>
                  <div className="mt-3 space-y-3">
                    {active.comments.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        No updates posted yet. Send a quick update below.
                      </p>
                    ) : (
                      active.comments.map((cm) => (
                        <div
                          key={cm.id}
                          className="rounded-lg border border-slate-100 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-950"
                        >
                          <div className="flex justify-between font-medium text-slate-700 dark:text-slate-300">
                            <span>
                              {cm.authorName} · {cm.authorRole}
                            </span>
                            <span className="text-slate-400">{formatDateIN(cm.createdAt)}</span>
                          </div>
                          <p className="mt-1 text-slate-600 dark:text-slate-400">{cm.body}</p>
                        </div>
                      ))
                    )}
                  </div>

                  {commentConflict && (
                    <div className="mt-3">
                      <DuplicateConflictBanner
                        conflict={commentConflict}
                        onDismiss={() => setCommentConflict(null)}
                      />
                    </div>
                  )}
                  <form onSubmit={postComment} className="mt-4 flex gap-2">
                    <input
                      value={commentText}
                      onChange={(e) => {
                        commentKeyRef.current = null;
                        setCommentConflict(null);
                        setCommentText(e.target.value);
                      }}
                      placeholder="Add staff update or reply to student..."
                      className="min-h-[40px] flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:bg-slate-950"
                    />
                    <button
                      type="submit"
                      disabled={postingComment || !commentText.trim()}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>{postingComment ? 'Sending...' : 'Reply'}</span>
                    </button>
                  </form>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
                Select a complaint to view details and post updates.
              </div>
            )}
          </div>
        </div>
      </div>
    </DashboardLayout>
  );
}

