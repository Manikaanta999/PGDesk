import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, Check, RefreshCw } from 'lucide-react';
import { EmptyState } from '../ui/EmptyState';
import { ErrorRetryCard } from '../ui/ErrorRetryCard';
import { PageSkeleton } from '../ui/PageSkeleton';
import { StatusBadge } from '../ui/StatusBadge';
import { apiFetch } from '../../lib/api';
import { formatDateTimeIST } from '../../lib/format';

type InboxRow = {
  id: number;
  type: string;
  title: string;
  body: string;
  status: 'UNREAD' | 'READ';
  linkUrl: string | null;
  createdAt: string;
  readAt: string | null;
};

export function NotificationInbox({ audience }: { audience: 'owner' | 'tenant' }) {
  const [rows, setRows] = useState<InboxRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const endpoint =
    audience === 'owner' ? '/api/account/notifications/inbox' : '/api/tenant/notifications/inbox';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await apiFetch<{ notifications: InboxRow[] }>(endpoint);
      setRows(result.notifications);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Inbox is unavailable.');
    } finally {
      setLoading(false);
    }
  }, [endpoint]);

  useEffect(() => {
    void load();
  }, [load]);

  const markRead = async (id: number) => {
    setBusy(id);
    try {
      await apiFetch(`${endpoint}/${id}/read`, { method: 'PATCH' });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Notification could not be marked read.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="pg-card-static space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Inbox</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            In-app notifications remain available when email or WhatsApp delivery fails.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="pg-btn-secondary min-h-[38px] px-3 py-1.5 text-sm"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      {error && (
        <ErrorRetryCard
          title="Unable to load inbox"
          message={error}
          onRetry={() => void load()}
        />
      )}

      {loading ? (
        <PageSkeleton variant="list" rows={4} label="Loading notifications" />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<Bell className="h-5 w-5" />}
          title="You’re all caught up"
          description="New notifications and delivery updates will appear here."
        />
      ) : (
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {rows.map((row) => (
            <article key={row.id} className="flex flex-wrap items-start justify-between gap-3 py-4">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                    {row.title}
                  </h3>
                  {row.status === 'UNREAD' && <StatusBadge tone="info">New</StatusBadge>}
                </div>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{row.body}</p>
                <time className="mt-2 block text-xs text-slate-500 dark:text-slate-400">
                  {formatDateTimeIST(row.createdAt)}
                </time>
                {row.linkUrl && (
                  <Link
                    to={row.linkUrl}
                    className="mt-2 inline-block text-sm font-medium text-[#065F46] hover:underline dark:text-emerald-400"
                  >
                    View details
                  </Link>
                )}
              </div>
              {row.status === 'UNREAD' && (
                <button
                  type="button"
                  disabled={busy === row.id}
                  onClick={() => void markRead(row.id)}
                  className="pg-btn-secondary min-h-[38px] px-3 py-1.5 text-xs disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{busy === row.id ? 'Saving…' : 'Mark read'}</span>
                </button>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
