import { Select } from '../../components/ui/Select';
import React, { useRef, useState } from 'react';
import { MessageSquare, Plus, Send, X } from 'lucide-react';
import { FileUploadField, type FileUploadFieldHandle } from '../../components/ui/FileUploadField';
import { AccessibleModal } from '../../components/ui/AccessibleModal';
import { AuthorizedImage } from '../../components/ui/AuthorizedImage';
import { DuplicateConflictBanner } from '../../components/ui/DuplicateConflictBanner';
import { EmptyState } from '../../components/ui/EmptyState';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';
import { type DuplicateConflictInfo, parseDuplicateConflict, useSubmissionLock } from '../../lib/duplicateProtection';
import { formatDateIN } from '../../lib/format';
import { formatPriorityLabel } from '../../lib/dashboardHelpers';
import {
  formatStudentComplaintCategory,
  STUDENT_COMPLAINT_CATEGORIES,
} from '../../lib/studentPortalHelpers';
import { TenantComplaintRow, TenantOverviewResponse } from './types';

interface TenantComplaintsTabProps {
  data: TenantOverviewResponse;
  onRefresh: () => Promise<void>;
  onOpenNewComplaint: () => void;
}

function getStudentComplaintStatusLabel(status: string): string {
  switch (status) {
    case 'RESOLVED':
      return 'Resolved';
    case 'IN_PROGRESS':
      return 'In Progress';
    default:
      return 'Pending';
  }
}

export function TenantComplaintsTab({ data, onRefresh, onOpenNewComplaint }: TenantComplaintsTabProps) {
  const { tHeading } = useLanguage();
  const { showToast } = useToast();

  const [selectedComplaint, setSelectedComplaint] = useState<TenantComplaintRow | null>(null);
  const [commentBody, setCommentBody] = useState('');
  const [commentConflict, setCommentConflict] = useState<DuplicateConflictInfo | null>(null);
  const commentLock = useSubmissionLock('tenant-cmt');
  const postingComment = commentLock.submitting;

  const openCount = data.complaints.filter((c) => c.status === 'OPEN').length;
  const inProgressCount = data.complaints.filter((c) => c.status === 'IN_PROGRESS').length;
  const resolvedCount = data.complaints.filter((c) => c.status === 'RESOLVED').length;

  const activeComplaint = selectedComplaint
    ? data.complaints.find((c) => c.id === selectedComplaint.id) || selectedComplaint
    : null;

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeComplaint || commentBody.trim().length < 2) return;
    await commentLock.runLocked(async (idempotencyKey) => {
      setCommentConflict(null);
      try {
        await apiFetch(`/api/tenant/complaints/${activeComplaint.id}/comments`, {
          method: 'POST',
          body: JSON.stringify({ body: commentBody.trim(), idempotencyKey }),
        });
        setCommentBody('');
        showToast('Reply sent to hostel management');
        await onRefresh();
      } catch (err: any) {
        const parsed = parseDuplicateConflict(err);
        if (parsed) {
          setCommentConflict(parsed);
        } else {
          showToast(err.message || 'Could not post reply', 'error');
        }
      }
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            {tHeading('heading.pageTenantComplaints')}
          </h1>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Report water, electricity, room maintenance, cleaning, food, or internet issues and track updates.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenNewComplaint}
          className="pg-btn-primary min-h-[40px] px-4 py-2 text-xs"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>Raise Complaint</span>
        </button>
      </div>

      {/* Status Summary Row */}
      <div className="grid grid-cols-3 gap-4">
        <div className="pg-card-static p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Pending</p>
          <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-amber-700 dark:text-amber-400">
            {openCount}
          </p>
        </div>
        <div className="pg-card-static p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">In Progress</p>
          <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {inProgressCount}
          </p>
        </div>
        <div className="pg-card-static p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Resolved</p>
          <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
            {resolvedCount}
          </p>
        </div>
      </div>

      {/* Complaints List */}
      <div className="pg-card-static overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-4 dark:border-white/10">
          <h2 className="font-display text-base font-semibold">{tHeading('heading.sectionTenantComplaints')}</h2>
        </div>

        {data.complaints.length === 0 ? (
          <div className="p-8">
            <EmptyState
              icon={<MessageSquare className="h-5 w-5" />}
              title="No complaints raised yet"
              description="Need something fixed in your room or common area? Tap Raise Complaint above."
            />
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-white/5">
            {data.complaints.map((c) => (
              <div
                key={c.id}
                className="flex flex-col justify-between gap-3 p-5 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-[#065F46] dark:text-emerald-400">
                      {formatStudentComplaintCategory(c.category)}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span className="text-slate-500 dark:text-slate-400">{formatPriorityLabel(c.priority)}</span>
                    <span className="text-slate-400">·</span>
                    <span className="text-slate-500 dark:text-slate-400">{formatDateIN(c.createdAt)}</span>
                  </div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">{c.title}</p>
                  <p className="line-clamp-2 text-xs text-slate-600 dark:text-slate-400">{c.description}</p>
                  {c.comments.length > 0 && (
                    <p className="inline-flex items-center gap-1 pt-0.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      <MessageSquare className="h-3 w-3" />
                      <span>{c.comments.length} update(s)</span>
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-3">
                  <span
                    className={`text-xs font-semibold ${
                      c.status === 'RESOLVED'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : c.status === 'IN_PROGRESS'
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {getStudentComplaintStatusLabel(c.status)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedComplaint(c)}
                    className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    View Details
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Complaint Details Modal */}
      {activeComplaint && (
        <AccessibleModal
          open
          busy={postingComment}
          onClose={() => setSelectedComplaint(null)}
          ariaLabel={activeComplaint.title}
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/65 p-0 backdrop-blur-md sm:items-center sm:p-4"
        >
          <div className="pg-modal-panel max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-slate-200 bg-white p-6 shadow-xl sm:rounded-2xl dark:border-white/10 dark:bg-[#0B1220]">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-4 dark:border-white/10">
              <div>
                <p className="text-xs font-semibold text-[#065F46] dark:text-emerald-400">
                  {formatStudentComplaintCategory(activeComplaint.category)} ·{' '}
                  {formatPriorityLabel(activeComplaint.priority)} ·{' '}
                  {getStudentComplaintStatusLabel(activeComplaint.status)}
                </p>
                <h3 className="mt-1 font-display text-lg font-bold text-slate-900 dark:text-white">
                  {activeComplaint.title}
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Submitted {formatDateIN(activeComplaint.createdAt)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedComplaint(null)}
                aria-label="Close complaint details"
                className="flex min-h-10 min-w-10 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs leading-relaxed text-slate-700 dark:border-white/10 dark:bg-[#050A14] dark:text-slate-300">
                {activeComplaint.description}
              </div>

              {activeComplaint.photoUrl && (
                <div>
                  <p className="mb-1.5 text-xs font-semibold text-slate-600 dark:text-slate-400">Attached Photo</p>
                  <AuthorizedImage
                    src={activeComplaint.photoUrl}
                    alt={activeComplaint.title}
                    className="max-h-56 w-full rounded-lg border border-slate-200 object-contain dark:border-slate-800"
                  />
                </div>
              )}

              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Owner &amp; Resident Updates
                </h4>
                <div className="mt-2 space-y-2">
                  {activeComplaint.comments.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">No replies yet.</p>
                  ) : (
                    activeComplaint.comments.map((cm) => (
                      <div
                        key={cm.id}
                        className="rounded-lg border border-slate-200 bg-white p-3 text-xs dark:border-slate-800 dark:bg-slate-950"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900 dark:text-white">
                            {cm.authorName} ({cm.authorRole === 'TENANT' ? 'You' : 'Hostel Management'})
                          </span>
                          {cm.createdAt && (
                            <span className="text-[11px] text-slate-400">{formatDateIN(cm.createdAt)}</span>
                          )}
                        </div>
                        <p className="mt-1 text-slate-600 dark:text-slate-300">{cm.body}</p>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {activeComplaint.status === 'RESOLVED' ? (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300">
                  This complaint is marked Resolved and closed. Raise a new complaint if you face the issue again.
                </div>
              ) : (
                <form onSubmit={handleAddComment} className="space-y-2 pt-2">
                  {commentConflict && (
                    <DuplicateConflictBanner
                      conflict={commentConflict}
                      onDismiss={() => setCommentConflict(null)}
                    />
                  )}
                  <div className="flex gap-2">
                    <input
                      required
                      value={commentBody}
                      onChange={(e) => {
                        commentLock.resetKey();
                        setCommentConflict(null);
                        setCommentBody(e.target.value);
                      }}
                      placeholder="Add a follow-up message..."
                      className="pg-input min-w-0 flex-1 text-xs"
                    />
                    <button
                      type="submit"
                      disabled={postingComment || commentBody.trim().length < 2}
                      className="pg-btn-primary shrink-0 px-3.5 py-2 text-xs disabled:opacity-60"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>{postingComment ? 'Sending...' : 'Reply'}</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </AccessibleModal>
      )}
    </div>
  );
}

interface RaiseComplaintModalProps {
  open: boolean;
  onClose: () => void;
  onSubmitted: () => Promise<void>;
}

export function RaiseComplaintModal({ open, onClose, onSubmitted }: RaiseComplaintModalProps) {
  const { showToast } = useToast();
  const [selectedLabel, setSelectedLabel] = useState<string>('Water');
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState('MEDIUM');
  const [description, setDescription] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');
  const [uploading, setUploading] = useState(false);
  const [complaintConflict, setComplaintConflict] = useState<DuplicateConflictInfo | null>(null);
  const complaintLock = useSubmissionLock('tenant-cmp');
  const submitting = complaintLock.submitting;
  const photoUploadRef = useRef<FileUploadFieldHandle | null>(null);

  const selectedCategoryObj =
    STUDENT_COMPLAINT_CATEGORIES.find((c) => c.label === selectedLabel) || STUDENT_COMPLAINT_CATEGORIES[0];

  const handleClose = () => {
    if (submitting) return;
    photoUploadRef.current?.cancel();
    setPhotoUrl('');
    setComplaintConflict(null);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uploading) return;
    await complaintLock.runLocked(async (idempotencyKey) => {
      setComplaintConflict(null);
      try {
        await apiFetch('/api/tenant/complaints', {
          method: 'POST',
          body: JSON.stringify({
            title: title.trim(),
            category: selectedCategoryObj.value,
            priority,
            description: description.trim(),
            photoUrl: photoUrl || null,
            idempotencyKey,
          }),
        });
        photoUploadRef.current?.markCommitted();
        showToast('Complaint submitted to hostel management');
        setTitle('');
        setDescription('');
        setPhotoUrl('');
        onClose();
        await onSubmitted();
      } catch (err: any) {
        const parsed = parseDuplicateConflict(err);
        if (parsed) {
          setComplaintConflict(parsed);
        } else {
          showToast(err.message || 'Could not submit complaint', 'error');
        }
      }
    });
  };

  const inputClass = 'pg-input mt-1 w-full text-sm';

  return (
    <AccessibleModal
      open={open}
      busy={submitting}
      onClose={handleClose}
      ariaLabel="Raise Maintenance Complaint"
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/65 p-0 backdrop-blur-md sm:items-center sm:p-4"
    >
      <form
        onSubmit={handleSubmit}
        className="pg-modal-panel max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-slate-200 bg-white p-6 shadow-xl sm:rounded-2xl dark:border-white/10 dark:bg-[#0B1220]"
      >
        <div className="flex items-center justify-between pb-4">
          <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Raise Maintenance Complaint</h3>
          <button
            type="button"
            onClick={handleClose}
            disabled={submitting}
            aria-label="Close complaint modal"
            className="flex min-h-10 min-w-10 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-xs font-medium">Complaint Title *</label>
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Washroom tap leaking"
              className={inputClass}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium">Category</label>
              <Select
                value={selectedLabel}
                onChange={(e) => setSelectedLabel(e.target.value)}
                className={inputClass}
              >
                {STUDENT_COMPLAINT_CATEGORIES.map((c) => (
                  <option key={c.label} value={c.label}>
                    {c.label}
                  </option>
                ))}
              </Select>
            </div>

            <div>
              <label className="block text-xs font-medium">Priority</label>
              <Select
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
                className={inputClass}
              >
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
                <option value="URGENT">Urgent</option>
              </Select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium">Details *</label>
            <textarea
              required
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe the problem and room area..."
              className={inputClass}
            />
          </div>

          <div>
            <FileUploadField
              ref={photoUploadRef}
              label="Attach Photo (Optional)"
              category="COMPLAINT_PHOTO"
              value={photoUrl || null}
              onChange={(url) => {
                setPhotoUrl(url || '');
                if (url) showToast('Photo attached to complaint');
              }}
              onBusyChange={setUploading}
              disabled={submitting}
              allowRemove
            />
          </div>
        </div>

        {complaintConflict && (
          <div className="mt-4">
            <DuplicateConflictBanner
              conflict={complaintConflict}
              onViewExisting={handleClose}
              onCancel={handleClose}
            />
          </div>
        )}

        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            onClick={handleClose}
            disabled={submitting}
            className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || uploading}
            className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-60"
          >
            {submitting ? 'Submitting...' : 'Submit Complaint'}
          </button>
        </div>
      </form>
    </AccessibleModal>
  );
}
