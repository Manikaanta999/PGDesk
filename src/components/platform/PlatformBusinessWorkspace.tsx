import { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { formatDateDDMMYYYY, formatDateTimeIST } from '../../lib/format';
import { apiFetch } from '../../lib/api';
import { ErrorRetryCard } from '../ui/ErrorRetryCard';
import { PageSkeleton } from '../ui/PageSkeleton';

type Metrics = {
  asOf: string;
  collectionPeriodStart: string;
  organizations: {
    total: number;
    active: number;
    trialing: number;
    expired: number;
    suspended: number;
  };
  activeOwners: number;
  properties: number;
  beds: { total: number; occupied: number; occupancyBasisPoints: number };
  activeSubscriptions: number;
  subscriptionRevenue: {
    collected30DaysPaise: string;
    outstandingPaise: string;
    outstandingInvoiceCount: number;
    monthlyRecurringPaise: string;
    excludedCustomBillingSubscriptions: number;
  };
  coupons: { total: number; assigned: number };
  notifications30Days: {
    messages: number;
    providerCostPaise: string;
    customerChargePaise: string;
  };
  demoLeads: {
    total: number;
    fresh: number;
    converted: number;
    conversionRateBasisPoints: number;
  };
};

type AuditEvent = {
  id: number;
  organizationId: number;
  organizationName: string;
  actorUserId: number | null;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata: Record<string, unknown>;
  createdAt: string;
};

const card = 'pg-card-static p-4 sm:p-5';

function money(paise: string) {
  const n = BigInt(paise);
  const sign = n < 0n ? '-' : '';
  const abs = n < 0n ? -n : n;
  const whole = abs / 100n;
  return `${sign}₹${new Intl.NumberFormat('en-IN').format(whole)}.${String(abs % 100n).padStart(2, '0')}`;
}

function Metric({
  label,
  value,
  detail,
}: {
  label: string;
  value: string | number;
  detail?: string;
}) {
  return (
    <div className="pg-card-static min-w-0 p-4">
      <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</p>
      <p className="mt-1.5 truncate font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
        {value}
      </p>
      {detail && (
        <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">{detail}</p>
      )}
    </div>
  );
}

export function PlatformBusinessDashboard() {
  const [data, setData] = useState<Metrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    apiFetch<Metrics>('/api/platform/business/metrics')
      .then((value) => {
        if (live) {
          setData(value);
          setError(null);
        }
      })
      .catch((err) => {
        if (live) {
          setError(err instanceof Error ? err.message : 'Platform metrics are unavailable.');
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [reload]);

  if (loading) {
    return <PageSkeleton variant="cards" rows={6} label="Loading platform metrics" />;
  }

  if (error || !data) {
    return (
      <ErrorRetryCard
        title="Platform metrics are unavailable"
        message={error ?? 'Unable to load platform business overview.'}
        onRetry={() => setReload((v) => v + 1)}
      />
    );
  }

  const percent = (bp: number) => `${(bp / 100).toFixed(1)}%`;
  const vacantBeds = Math.max(0, data.beds.total - data.beds.occupied);

  const orgStatusChartData = [
    { label: 'Active', count: data.organizations.active, color: '#065F46' },
    { label: 'Trialing', count: data.organizations.trialing, color: '#0EA5E9' },
    { label: 'Expired', count: data.organizations.expired, color: '#F59E0B' },
    { label: 'Suspended', count: data.organizations.suspended, color: '#EF4444' },
  ];

  const capacityFunnelChartData = [
    { label: 'Occupied', count: data.beds.occupied, color: '#065F46' },
    { label: 'Vacant', count: vacantBeds, color: '#94A3B8' },
    { label: 'Leads', count: data.demoLeads.total, color: '#0284C7' },
    { label: 'Converted', count: data.demoLeads.converted, color: '#10B981' },
  ];

  return (
    <div className="space-y-6">
      <div className="pg-card-static p-4 sm:p-5">
        <h2 className="font-display text-lg font-bold text-slate-900 sm:text-xl dark:text-white">
          Business overview
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-slate-600 sm:text-sm dark:text-slate-400">
          As of {formatDateTimeIST(data.asOf)}. Revenue collection and notification usage cover the
          30 days since {formatDateDDMMYYYY(data.collectionPeriodStart)}.
        </p>
      </div>

      <section aria-labelledby="platform-orgs-ops-heading">
        <h3
          id="platform-orgs-ops-heading"
          className="mb-3 font-display text-sm font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300"
        >
          Organizations and operations
        </h3>
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
          <Metric
            label="Organizations"
            value={data.organizations.total}
            detail={`${data.organizations.active} active · ${data.organizations.trialing} trialing`}
          />
          <Metric
            label="Expired / suspended"
            value={`${data.organizations.expired} / ${data.organizations.suspended}`}
          />
          <Metric label="Active owners" value={data.activeOwners} />
          <Metric label="Properties" value={data.properties} />
          <Metric
            label="Registered beds"
            value={data.beds.total}
            detail={`${data.beds.occupied} occupied · ${percent(data.beds.occupancyBasisPoints)} occupancy`}
          />
          <Metric label="Active subscriptions" value={data.activeSubscriptions} />
        </div>
      </section>

      {/* Responsive Metrics Charts */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <section className={`${card} min-w-0`}>
          <div className="mb-3">
            <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
              Organization subscription states
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Live customer organizations grouped by subscription status
            </p>
          </div>
          <div className="h-56 w-full min-w-0 sm:h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={orgStatusChartData} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#64748b' }} tickMargin={6} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748b' }} />
                <Tooltip
                  contentStyle={{
                    borderRadius: '10px',
                    border: '1px solid #cbd5e1',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="count" name="Organizations" radius={[6, 6, 0, 0]} maxBarSize={48}>
                  {orgStatusChartData.map((entry) => (
                    <Cell key={entry.label} fill={entry.color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className={`${card} min-w-0`}>
          <div className="mb-3">
            <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
              Bed occupancy &amp; lead conversion
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Active bed utilization and demo funnel counts
            </p>
          </div>
          <div className="h-56 w-full min-w-0 sm:h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={capacityFunnelChartData} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#64748b' }} tickMargin={6} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748b' }} />
                <Tooltip
                  contentStyle={{
                    borderRadius: '10px',
                    border: '1px solid #cbd5e1',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="count" name="Count" radius={[6, 6, 0, 0]} maxBarSize={48}>
                  {capacityFunnelChartData.map((entry) => (
                    <Cell key={entry.label} fill={entry.color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>

      <section aria-labelledby="platform-sub-rev-heading">
        <h3
          id="platform-sub-rev-heading"
          className="mb-3 font-display text-sm font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300"
        >
          Subscription revenue
        </h3>
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
          <Metric
            label="Collected, last 30 days"
            value={money(data.subscriptionRevenue.collected30DaysPaise)}
            detail="Successful subscription payments less processed refunds"
          />
          <Metric
            label="Monthly recurring revenue"
            value={money(data.subscriptionRevenue.monthlyRecurringPaise)}
            detail="Paid taxable invoice totals normalized for active subscriptions; custom billing periods excluded"
          />
          <Metric
            label="Outstanding invoices"
            value={money(data.subscriptionRevenue.outstandingPaise)}
            detail={`${data.subscriptionRevenue.outstandingInvoiceCount} issued, partial or past-due invoices`}
          />
          <Metric
            label="Excluded custom billing"
            value={data.subscriptionRevenue.excludedCustomBillingSubscriptions}
            detail="No monthly equivalent is inferred"
          />
        </div>
      </section>

      <section aria-labelledby="platform-commercial-heading">
        <h3
          id="platform-commercial-heading"
          className="mb-3 font-display text-sm font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300"
        >
          Commercial activity
        </h3>
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
          <Metric
            label="Coupons"
            value={data.coupons.total}
            detail={`${data.coupons.assigned} active assignments`}
          />
          <Metric
            label="Demo leads"
            value={data.demoLeads.total}
            detail={`${data.demoLeads.fresh} new in last 30 days · ${data.demoLeads.converted} converted · ${percent(data.demoLeads.conversionRateBasisPoints)} all-time conversion`}
          />
          <Metric
            label="Notifications, last 30 days"
            value={data.notifications30Days.messages}
            detail={`${money(data.notifications30Days.providerCostPaise)} recorded provider cost`}
          />
          <Metric
            label="Notification charges, last 30 days"
            value={money(data.notifications30Days.customerChargePaise)}
            detail="Recorded owner/customer charges"
          />
        </div>
      </section>
    </div>
  );
}

export function PlatformAuditWorkspace() {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [organizationId, setOrganizationId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    const query = new URLSearchParams({ page: String(page), limit: '50', search });
    if (organizationId) query.set('organizationId', organizationId);
    apiFetch<{ events: AuditEvent[]; total: number }>(`/api/platform/business/audit?${query}`)
      .then((result) => {
        if (live) {
          setEvents(result.events);
          setTotal(result.total);
          setError(null);
        }
      })
      .catch((err) => {
        if (live) setError(err instanceof Error ? err.message : 'Audit history is unavailable.');
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [page, search, organizationId, reload]);

  const totalPages = Math.max(1, Math.ceil(total / 50));

  return (
    <section className={card}>
      <div className="flex flex-col gap-3 border-b border-slate-200/80 pb-4 lg:flex-row lg:items-end lg:justify-between dark:border-slate-800">
        <div className="min-w-0">
          <h2 className="font-display text-lg font-bold text-slate-900 sm:text-xl dark:text-white">
            Platform audit history
          </h2>
          <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
            {total} recorded operations across customer organizations.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center">
          <div className="relative min-w-0 sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              aria-label="Search audit events"
              placeholder="Search org, actor, action..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] py-2 pl-9 pr-3 text-sm text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
          <input
            aria-label="Filter by organization ID"
            inputMode="numeric"
            placeholder="Org ID"
            value={organizationId}
            onChange={(e) => {
              setOrganizationId(e.target.value);
              setPage(1);
            }}
            className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none sm:w-32 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
        </div>
      </div>

      {error && (
        <div className="mt-4">
          <ErrorRetryCard
            title="Audit history is unavailable"
            message={error}
            onRetry={() => setReload((v) => v + 1)}
          />
        </div>
      )}

      {loading ? (
        <div className="mt-4">
          <PageSkeleton variant="list" rows={6} label="Loading audit history" />
        </div>
      ) : (
        <div className="mt-2 divide-y divide-slate-200 dark:divide-slate-800">
          {events.map((event) => (
            <article key={event.id} className="min-w-0 py-4">
              <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                <div className="min-w-0">
                  <h3 className="break-words text-sm font-semibold text-slate-900 sm:text-base dark:text-white">
                    {event.action.replaceAll('_', ' ')}
                  </h3>
                  <p className="mt-0.5 break-words text-sm text-slate-600 dark:text-slate-300">
                    {event.organizationName} · {event.actorName} ({event.actorRole})
                  </p>
                  <p className="mt-0.5 break-all font-mono text-xs text-slate-500 dark:text-slate-400">
                    {event.entityType} #{event.entityId} · Org #{event.organizationId}
                  </p>
                </div>
                <time className="shrink-0 text-xs font-medium text-slate-500 tabular-nums dark:text-slate-400">
                  {formatDateTimeIST(event.createdAt)}
                </time>
              </div>
              {Object.keys(event.metadata).length > 0 && (
                <details className="mt-2 text-xs">
                  <summary className="inline-flex min-h-[32px] cursor-pointer items-center font-medium text-[#065F46] hover:underline dark:text-emerald-400">
                    Safe event details
                  </summary>
                  <pre className="mt-1.5 max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] dark:border-slate-800 dark:bg-slate-950">
                    {JSON.stringify(event.metadata, null, 2)}
                  </pre>
                </details>
              )}
            </article>
          ))}
          {!events.length && (
            <p className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
              No audit events match these filters.
            </p>
          )}
        </div>
      )}

      <div className="mt-4 flex flex-col gap-3 border-t border-slate-200/80 pt-4 text-sm sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
        <span className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
          Page <strong className="text-slate-900 dark:text-white">{page}</strong> of {totalPages} ·{' '}
          {total} events
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => p - 1)}
            className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 sm:flex-initial dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            <span>Previous</span>
          </button>
          <button
            type="button"
            disabled={page * 50 >= total || loading}
            onClick={() => setPage((p) => p + 1)}
            className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 sm:flex-initial dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <span>Next</span>
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}
