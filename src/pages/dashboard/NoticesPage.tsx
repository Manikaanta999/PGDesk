import { Select } from '../../components/ui/Select';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Pencil, Pin, Plus, Trash2, X } from 'lucide-react';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { AccessibleModal } from '../../components/ui/AccessibleModal';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { DuplicateConflictBanner } from '../../components/ui/DuplicateConflictBanner';
import { ErrorRetryCard } from '../../components/ui/ErrorRetryCard';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';
import {
  parseDuplicateConflict,
  useSubmissionLock,
  type DuplicateConflictInfo,
} from '../../lib/duplicateProtection';
import { detectPotentiallyOutdatedNoticeDate } from '../../lib/dashboardHelpers';
import { formatDateIN } from '../../lib/format';

interface NoticeItem {
  id: number;
  title: string;
  body: string;
  pinned: boolean;
  propertyId: number | null;
  propertyName: string;
  createdByName: string;
  createdAt: string;
}

export function NoticesPage() {
  const { tHeading } = useLanguage();
  const { showToast } = useToast();
  const [notices, setNotices] = useState<NoticeItem[]>([]);
  const [properties, setProperties] = useState<Array<{ id: number; name: string }>>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingNotice, setEditingNotice] = useState<NoticeItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ title: '', body: '', propertyId: '', pinned: false });
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [deletingNotice, setDeletingNotice] = useState(false);
  const [togglingPinId, setTogglingPinId] = useState<number | null>(null);
  const [noticeConflict, setNoticeConflict] = useState<DuplicateConflictInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const noticeLock = useSubmissionLock('notice');
  const pinLockRef = useRef(false);

  const loadData = useCallback(async () => {
    setLoadError(null);
    try {
      const [nRes, pRes] = await Promise.all([
        apiFetch<{ notices: NoticeItem[] }>('/api/notices'),
        apiFetch<{ properties: Array<{ id: number; name: string }> }>('/api/properties'),
      ]);
      setNotices(nRes.notices);
      setProperties(pRes.properties);
    } catch (err: any) {
      const msg = err.message || 'Failed to load notices';
      setLoadError(msg);
      showToast(msg, 'error');
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const openCreateModal = () => {
    setEditingNotice(null);
    setForm({ title: '', body: '', propertyId: '', pinned: false });
    setModalOpen(true);
  };

  const openEditModal = (n: NoticeItem) => {
    setEditingNotice(n);
    setForm({
      title: n.title,
      body: n.body,
      propertyId: n.propertyId ? String(n.propertyId) : '',
      pinned: n.pinned,
    });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || noticeLock.submitting) return;
    setNoticeConflict(null);
    setSaving(true);
    try {
      await noticeLock.runLocked(async (idempotencyKey) => {
        const payload = {
          title: form.title,
          body: form.body,
          propertyId: form.propertyId ? Number(form.propertyId) : null,
          pinned: form.pinned,
        };
        if (editingNotice) {
          await apiFetch(`/api/notices/${editingNotice.id}`, {
            method: 'PATCH',
            body: JSON.stringify(payload),
          });
          showToast('Notice updated');
        } else {
          await apiFetch('/api/notices', {
            method: 'POST',
            headers: { 'Idempotency-Key': idempotencyKey },
            body: JSON.stringify({ ...payload, idempotencyKey }),
          });
          showToast('Notice published to students');
        }
        setModalOpen(false);
        setEditingNotice(null);
        setForm({ title: '', body: '', propertyId: '', pinned: false });
        await loadData();
      });
    } catch (err: any) {
      const conflict = parseDuplicateConflict(err);
      if (conflict) {
        setNoticeConflict(conflict);
      } else {
        showToast(err.message || 'Failed to save notice', 'error');
      }
    } finally {
      setSaving(false);
    }
  };

  const togglePin = async (n: NoticeItem) => {
    if (pinLockRef.current || togglingPinId === n.id) return;
    pinLockRef.current = true;
    setTogglingPinId(n.id);
    try {
      await apiFetch(`/api/notices/${n.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ pinned: !n.pinned }),
      });
      showToast(n.pinned ? 'Notice unpinned' : 'Notice pinned to top');
      await loadData();
    } catch (err: any) {
      showToast(err.message || 'Could not update pin state', 'error');
    } finally {
      pinLockRef.current = false;
      setTogglingPinId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteId || deletingNotice) return;
    setDeletingNotice(true);
    try {
      await apiFetch(`/api/notices/${deleteId}`, { method: 'DELETE' });
      showToast('Notice removed');
      setDeleteId(null);
      await loadData();
    } catch (err: any) {
      showToast(err.message || 'Failed to delete notice', 'error');
    } finally {
      setDeletingNotice(false);
    }
  };

  return (
    <DashboardLayout
      title={tHeading('heading.pageNotices')}
      breadcrumb="Home / Notices"
      actions={
        <button
          type="button"
          onClick={openCreateModal}
          className="pg-btn-primary min-h-[40px] px-3.5 py-2 text-xs whitespace-nowrap"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Publish Notice</span>
        </button>
      }
    >
      {loadError ? (
        <ErrorRetryCard
          title="Could not load notices"
          message={loadError}
          onRetry={() => void loadData()}
        />
      ) : notices.length === 0 ? (
        <div className="pg-card-static p-12 text-center text-sm text-slate-500 dark:text-slate-400">
          No notices published yet. Click Publish Notice to send an announcement to your hostels.
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {notices.map((n) => {
            const dateWarning = detectPotentiallyOutdatedNoticeDate(n.title, n.body, n.createdAt);
            return (
              <div
                key={n.id}
                className={`pg-card-static flex flex-col justify-between p-5 ${
                  n.pinned
                    ? 'border-emerald-500/50 ring-1 ring-emerald-500/15 dark:border-emerald-400/50'
                    : ''
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-medium text-[#065F46] dark:text-emerald-400">
                        {n.propertyName} · {formatDateIN(n.createdAt)} {n.pinned ? '· Pinned' : ''}
                      </p>
                      <h2 className="mt-1 font-display text-base font-semibold text-slate-900 dark:text-white">
                        {n.title}
                      </h2>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEditModal(n)}
                        aria-label={`Edit ${n.title}`}
                        title="Edit Notice"
                        className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={togglingPinId === n.id}
                        onClick={() => togglePin(n)}
                        aria-label={n.pinned ? `Unpin ${n.title}` : `Pin ${n.title}`}
                        title={n.pinned ? 'Unpin Notice' : 'Pin Notice'}
                        className={`rounded p-1.5 disabled:opacity-50 ${
                          n.pinned
                            ? 'bg-emerald-50 text-[#065F46] dark:bg-teal-950 dark:text-emerald-400'
                            : 'text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Pin className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteId(n.id)}
                        aria-label={`Delete ${n.title}`}
                        title="Delete Notice"
                        className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{n.body}</p>

                  {dateWarning && (
                    <div className="mt-3 flex items-start justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
                        <span>{dateWarning}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => openEditModal(n)}
                        className="shrink-0 font-semibold text-amber-900 underline hover:no-underline dark:text-amber-200"
                      >
                        Edit
                      </button>
                    </div>
                  )}
                </div>

                <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  Posted by {n.createdByName}
                </p>
              </div>
            );
          })}
        </div>
      )}

      {modalOpen && (
        <AccessibleModal
          open
          busy={saving}
          onClose={() => {
            setModalOpen(false);
            setEditingNotice(null);
          }}
          ariaLabel={editingNotice ? 'Edit Notice' : 'Publish Notice'}
        >
          <form
            onSubmit={handleSave}
            className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl border border-slate-200 bg-white p-6 shadow-2xl sm:rounded-2xl dark:border-slate-800 dark:bg-[#0B1220]"
          >
            <div className="flex items-center justify-between pb-4">
              <h3 className="font-display text-lg font-semibold">
                {editingNotice ? 'Edit Notice' : 'Publish Notice'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setModalOpen(false);
                  setEditingNotice(null);
                }}
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium">Target Hostel</label>
                <Select
                  value={form.propertyId}
                  onChange={(e) => setForm({ ...form, propertyId: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="">All Hostels</option>
                  {properties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <label className="block text-xs font-medium">Title</label>
                <input
                  required
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Announcement Message</label>
                <textarea
                  required
                  rows={4}
                  value={form.body}
                  onChange={(e) => setForm({ ...form, body: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={form.pinned}
                  onChange={(e) => setForm({ ...form, pinned: e.target.checked })}
                />
                <span>Pin notice to top of Student Portal</span>
              </label>
            </div>
            {noticeConflict && (
              <DuplicateConflictBanner
                conflict={noticeConflict}
                className="mt-4"
                onDismiss={() => setNoticeConflict(null)}
                onCancel={() => {
                  setNoticeConflict(null);
                  setModalOpen(false);
                }}
              />
            )}
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  setNoticeConflict(null);
                  setModalOpen(false);
                  setEditingNotice(null);
                }}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
              >
                {saving ? 'Saving...' : editingNotice ? 'Save Changes' : 'Publish Notice'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      <ConfirmDialog
        open={Boolean(deleteId)}
        loading={deletingNotice}
        title="Delete Notice?"
        description="This announcement will be removed from both the dashboard and student portals."
        confirmLabel="Delete Notice"
        destructive
        onConfirm={confirmDelete}
        onCancel={() => setDeleteId(null)}
      />
    </DashboardLayout>
  );
}

