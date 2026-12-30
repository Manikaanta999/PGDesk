import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Activity,
  Ban,
  Building2,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  ExternalLink,
  FileText,
  IndianRupee,
  Layers,
  NotebookPen,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  User,
  Wrench,
  X,
} from 'lucide-react';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { AccessibleModal } from '../../components/ui/AccessibleModal';
import { DuplicateConflictBanner } from '../../components/ui/DuplicateConflictBanner';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorRetryCard } from '../../components/ui/ErrorRetryCard';
import { PageSkeleton } from '../../components/ui/PageSkeleton';
import { Select } from '../../components/ui/Select';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';
import {
  type DuplicateConflictInfo,
  parseDuplicateConflict,
  useSubmissionLock,
} from '../../lib/duplicateProtection';
import { formatDateIN, formatDateTimeIST, formatLocalDateTime } from '../../lib/format';

interface ActivityEvent {
  id: number;
  organizationId: number;
  propertyId: number | null;
  propertyName: string | null;
  actorUserId: number | null;
  actorName: string;
  actorRole: string;
  action: string;
  module: string;
  eventCategory: string;
  entityType: string;
  entityId: string;
  entityUrl: string | null;
  description: string;
  previousValue: Record<string, unknown> | null;
  newValue: Record<string, unknown> | null;
  correlationId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

interface DailyLogEntry {
  id: number;
  propertyId: number;
  propertyName: string;
  entryDate: string;
  shift: 'MORNING' | 'EVENING' | 'NIGHT' | 'GENERAL';
  category: 'CHECK_IN' | 'CHECK_OUT' | 'VISITOR' | 'MAINTENANCE' | 'HANDOVER' | 'INCIDENT' | 'NOTE';
  summary: string;
  details: string | null;
  tenantId: number | null;
  recordedByUserId: number;
  recordedByName: string;
  recordedByRole: string;
  entryStatus: 'ACTIVE' | 'VOIDED';
  correctsEntryId: number | null;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
  createdAt: string;
}

interface Facets {
  properties: Array<{ id: number; name: string }>;
  actors: Array<{ id: number; name: string; role: string }>;
  modules: string[];
  categories: string[];
}

const DATE_PRESETS = [
  { id: 'ALL', label: 'All Dates' },
  { id: 'TODAY', label: 'Today' },
  { id: 'YESTERDAY', label: 'Yesterday' },
  { id: 'LAST_7_DAYS', label: 'Last 7 Days' },
  { id: 'LAST_30_DAYS', label: 'Last 30 Days' },
  { id: 'CUSTOM', label: 'Custom' },
] as const;

const SHIFT_OPTIONS = ['GENERAL', 'MORNING', 'EVENING', 'NIGHT'] as const;
const ENTRY_CATEGORY_OPTIONS = [
  'NOTE',
  'HANDOVER',
  'CHECK_IN',
  'CHECK_OUT',
  'VISITOR',
  'MAINTENANCE',
  'INCIDENT',
] as const;

const MODULE_LABELS: Record<string, string> = {
  STUDENT: 'Students',
  ROOM: 'Rooms & Beds',
  RENT: 'Rent Billing',
  PAYMENT: 'Payments',
  EXPENSE: 'Expenses',
  COMPLAINT: 'Complaints',
  STAFF: 'Staff & Access',
  NOTICE: 'Notices',
  HOSTEL: 'Hostels',
  LOGBOOK: 'Logbook',
  SECURITY: 'Security',
  SUBSCRIPTION: 'Subscription',
  SYSTEM: 'System',
};

const CATEGORY_BADGES: Record<string, { label: string; style: string }> = {
  CREATE: {
    label: 'Created',
    style: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  },
  UPDATE: {
    label: 'Updated',
    style: 'border-emerald-500/30 bg-emerald-500/10 text-[#065F46] dark:text-emerald-400',
  },
  STATUS_CHANGE: {
    label: 'Status Change',
    style: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  },
  FINANCIAL: {
    label: 'Financial',
    style: 'border-teal-500/30 bg-teal-500/10 text-teal-700 dark:text-teal-300',
  },
  DELETE: {
    label: 'Removed / Reversed',
    style: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300',
  },
  SECURITY: {
    label: 'Security',
    style: 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300',
  },
  MANUAL_NOTE: {
    label: 'Shift Note',
    style: 'border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300',
  },
  SYSTEM: {
    label: 'Automated',
    style: 'border-slate-400/30 bg-slate-500/10 text-slate-700 dark:text-slate-300',
  },
};

function CategoryIcon({ category }: { category: string }) {
  switch (category) {
    case 'CREATE':
      return <Plus className="h-4 w-4" aria-hidden="true" />;
    case 'UPDATE':
      return <Pencil className="h-4 w-4" aria-hidden="true" />;
    case 'FINANCIAL':
      return <IndianRupee className="h-4 w-4" aria-hidden="true" />;
    case 'DELETE':
      return <Trash2 className="h-4 w-4" aria-hidden="true" />;
    case 'SECURITY':
      return <ShieldAlert className="h-4 w-4" aria-hidden="true" />;
    case 'MANUAL_NOTE':
      return <NotebookPen className="h-4 w-4" aria-hidden="true" />;
    case 'STATUS_CHANGE':
      return <Layers className="h-4 w-4" aria-hidden="true" />;
    default:
      return <Wrench className="h-4 w-4" aria-hidden="true" />;
  }
}

export function LogbookActivityPage() {
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = searchParams.get('tab') === 'entries' ? 'entries' : 'activity';
  const [activeTab, setActiveTab] = useState<'activity' | 'entries'>(initialTab);

  // Shared filters
  const [datePreset, setDatePreset] = useState<string>('LAST_30_DAYS');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [propertyFilter, setPropertyFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  // Activity feed state
  const [moduleFilter, setModuleFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [actorFilter, setActorFilter] = useState('');
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [eventsTotal, setEventsTotal] = useState(0);
  const [eventsPage, setEventsPage] = useState(1);
  const [facets, setFacets] = useState<Facets>({
    properties: [],
    actors: [],
    modules: [],
    categories: [],
  });
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());

  // Daily operational entries state
  const [shiftFilter, setShiftFilter] = useState('');
  const [entryCatFilter, setEntryCatFilter] = useState('');
  const [includeVoided, setIncludeVoided] = useState(false);
  const [entries, setEntries] = useState<DailyLogEntry[]>([]);
  const [entriesTotal, setEntriesTotal] = useState(0);
  const [entriesPage, setEntriesPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Create Entry Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [entryForm, setEntryForm] = useState({
    propertyId: 0,
    entryDate: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
    shift: 'GENERAL' as (typeof SHIFT_OPTIONS)[number],
    category: 'NOTE' as (typeof ENTRY_CATEGORY_OPTIONS)[number],
    summary: '',
    details: '',
    correctsEntryId: null as number | null,
  });
  const [createConflict, setCreateConflict] = useState<DuplicateConflictInfo | null>(null);
  const entryLock = useSubmissionLock('logbook-entry');

  // Void Modal
  const [voidTarget, setVoidTarget] = useState<DailyLogEntry | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidBusy, setVoidBusy] = useState(false);
  const voidInFlightRef = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setEventsPage(1);
      setEntriesPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const switchTab = (next: 'activity' | 'entries') => {
    setActiveTab(next);
    const params = new URLSearchParams(searchParams);
    if (next === 'entries') {
      params.set('tab', 'entries');
    } else {
      params.delete('tab');
    }
    setSearchParams(params, { replace: true });
  };

  const loadEvents = useCallback(async () => {
    if (datePreset === 'CUSTOM' && !fromDate && !toDate) return;
    setLoading(true);
    setLoadError(null);
    try {
      const qs = new URLSearchParams({
        page: String(eventsPage),
        limit: '25',
        datePreset,
      });
      if (datePreset === 'CUSTOM') {
        if (fromDate) qs.set('fromDate', fromDate);
        if (toDate) qs.set('toDate', toDate);
      }
      if (propertyFilter) qs.set('propertyId', propertyFilter);
      if (moduleFilter) qs.set('module', moduleFilter);
      if (categoryFilter) qs.set('category', categoryFilter);
      if (actorFilter) qs.set('actorUserId', actorFilter);
      if (debouncedSearch) qs.set('search', debouncedSearch);

      const res = await apiFetch<{
        events: ActivityEvent[];
        total: number;
        facets: Facets;
      }>(`/api/logbook/events?${qs.toString()}`);

      setEvents(res.events);
      setEventsTotal(res.total);
      setFacets(res.facets);
      if (res.facets.properties.length > 0) {
        setEntryForm((f) => ({
          ...f,
          propertyId: f.propertyId || res.facets.properties[0].id,
        }));
      }
    } catch (err: any) {
      const msg = err?.message || 'Failed to load activity logbook';
      setLoadError(msg);
    } finally {
      setLoading(false);
    }
  }, [
    actorFilter,
    categoryFilter,
    datePreset,
    debouncedSearch,
    eventsPage,
    fromDate,
    moduleFilter,
    propertyFilter,
    toDate,
  ]);

  const loadEntries = useCallback(async () => {
    if (datePreset === 'CUSTOM' && !fromDate && !toDate) return;
    setLoading(true);
    setLoadError(null);
    try {
      const qs = new URLSearchParams({
        page: String(entriesPage),
        limit: '25',
        datePreset,
        includeVoided: String(includeVoided),
      });
      if (datePreset === 'CUSTOM') {
        if (fromDate) qs.set('fromDate', fromDate);
        if (toDate) qs.set('toDate', toDate);
      }
      if (propertyFilter) qs.set('propertyId', propertyFilter);
      if (shiftFilter) qs.set('shift', shiftFilter);
      if (entryCatFilter) qs.set('category', entryCatFilter);
      if (debouncedSearch) qs.set('search', debouncedSearch);

      const res = await apiFetch<{ entries: DailyLogEntry[]; total: number }>(
        `/api/logbook/entries?${qs.toString()}`
      );
      setEntries(res.entries);
      setEntriesTotal(res.total);
    } catch (err: any) {
      const msg = err?.message || 'Failed to load shift log entries';
      setLoadError(msg);
    } finally {
      setLoading(false);
    }
  }, [
    datePreset,
    debouncedSearch,
    entriesPage,
    entryCatFilter,
    fromDate,
    includeVoided,
    propertyFilter,
    shiftFilter,
    toDate,
  ]);

  useEffect(() => {
    if (activeTab === 'activity') {
      void loadEvents();
    } else {
      void loadEntries();
    }
  }, [activeTab, loadEvents, loadEntries]);

  // Also preload property facets once if landing straight on entries tab
  useEffect(() => {
    if (facets.properties.length === 0 && activeTab === 'entries') {
      void apiFetch<{ facets: Facets }>('/api/logbook/events?limit=1')
        .then((res) => {
          setFacets(res.facets);
          if (res.facets.properties.length > 0) {
            setEntryForm((f) => ({
              ...f,
              propertyId: f.propertyId || res.facets.properties[0].id,
            }));
          }
        })
        .catch(() => {});
    }
  }, [activeTab, facets.properties.length]);

  const toggleExpand = (id: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const resetAllFilters = () => {
    setDatePreset('LAST_30_DAYS');
    setFromDate('');
    setToDate('');
    setPropertyFilter('');
    setModuleFilter('');
    setCategoryFilter('');
    setActorFilter('');
    setShiftFilter('');
    setEntryCatFilter('');
    setIncludeVoided(false);
    setSearchInput('');
    setDebouncedSearch('');
    setEventsPage(1);
    setEntriesPage(1);
  };

  const hasActiveFilters = useMemo(
    () =>
      Boolean(
        datePreset !== 'LAST_30_DAYS' ||
          propertyFilter ||
          moduleFilter ||
          categoryFilter ||
          actorFilter ||
          shiftFilter ||
          entryCatFilter ||
          includeVoided ||
          debouncedSearch
      ),
    [
      actorFilter,
      categoryFilter,
      datePreset,
      debouncedSearch,
      entryCatFilter,
      includeVoided,
      moduleFilter,
      propertyFilter,
      shiftFilter,
    ]
  );

  const openCreateEntry = (correctionFor?: DailyLogEntry) => {
    setCreateConflict(null);
    setEntryForm({
      propertyId: correctionFor?.propertyId || Number(propertyFilter) || facets.properties[0]?.id || 0,
      entryDate: correctionFor?.entryDate || new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
      shift: correctionFor?.shift || 'GENERAL',
      category: correctionFor?.category || 'NOTE',
      summary: correctionFor ? `Correction: ${correctionFor.summary}` : '',
      details: correctionFor ? `Supersedes log #${correctionFor.id}. ` : '',
      correctsEntryId: correctionFor?.id ?? null,
    });
    setShowCreateModal(true);
  };

  const handleSaveEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!entryForm.propertyId) {
      showToast('Select a hostel first.', 'error');
      return;
    }
    await entryLock.runLocked(async (idempotencyKey) => {
      setCreateConflict(null);
      try {
        await apiFetch('/api/logbook/entries', {
          method: 'POST',
          headers: { 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify({
            ...entryForm,
            summary: entryForm.summary.trim(),
            details: entryForm.details.trim(),
            idempotencyKey,
          }),
        });
        showToast(entryForm.correctsEntryId ? 'Correction log entry saved' : 'Shift log entry recorded');
        setShowCreateModal(false);
        setEntryForm((f) => ({ ...f, summary: '', details: '', correctsEntryId: null }));
        if (activeTab === 'entries') {
          await loadEntries();
        } else {
          await loadEvents();
        }
      } catch (err: any) {
        const conflict = parseDuplicateConflict(err);
        if (conflict) {
          setCreateConflict(conflict);
        } else {
          showToast(err?.message || 'Could not save logbook entry', 'error');
        }
      }
    });
  };

  const handleVoidEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidTarget || voidBusy || voidInFlightRef.current) return;
    if (voidReason.trim().length < 3) {
      showToast('Enter a void reason (min 3 characters).', 'error');
      return;
    }
    voidInFlightRef.current = true;
    setVoidBusy(true);
    try {
      await apiFetch(`/api/logbook/entries/${voidTarget.id}/void`, {
        method: 'POST',
        body: JSON.stringify({ reason: voidReason.trim() }),
      });
      showToast(`Log entry #${voidTarget.id} marked as voided.`);
      setVoidTarget(null);
      setVoidReason('');
      await loadEntries();
    } catch (err: any) {
      showToast(err?.message || 'Could not void log entry', 'error');
    } finally {
      voidInFlightRef.current = false;
      setVoidBusy(false);
    }
  };

  const activeTotal = activeTab === 'activity' ? eventsTotal : entriesTotal;
  const currentPage = activeTab === 'activity' ? eventsPage : entriesPage;
  const totalPages = Math.max(1, Math.ceil(activeTotal / 25));

  return (
    <DashboardLayout
      title="Activity Logbook"
      breadcrumb="Home / Activity Logbook"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void (activeTab === 'activity' ? loadEvents() : loadEntries())}
            className="pg-btn-secondary min-h-[40px] px-3 text-xs"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => openCreateEntry()}
            className="pg-btn-primary min-h-[40px] px-3.5 text-xs"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Log Shift Note</span>
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        {/* Intro & Mode Switcher */}
        <div className="pg-card-static p-4 sm:p-5">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-[#065F46] dark:border-emerald-400/30 dark:bg-emerald-500/10 dark:text-emerald-400">
                  <Activity className="h-3 w-3" aria-hidden="true" />
                  <span>{activeTotal.toLocaleString('en-IN')} {activeTab === 'activity' ? 'events' : 'entries'}</span>
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Append-only hostel activity &amp; shift log
                </span>
              </div>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                Track every resident admission, room change, rent payment, expense, complaint update, security action, and daily shift handover note.
              </p>
            </div>

            <div
              role="tablist"
              aria-label="Logbook views"
              className="inline-flex rounded-xl border border-slate-200 bg-slate-100/80 p-1 dark:border-white/10 dark:bg-[#050A14]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'activity'}
                onClick={() => switchTab('activity')}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  activeTab === 'activity'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-emerald-400'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Activity &amp; Audit Trail</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'entries'}
                onClick={() => switchTab('entries')}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  activeTab === 'entries'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-emerald-400'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                <NotebookPen className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Daily Shift &amp; Visitor Log</span>
              </button>
            </div>
          </div>
        </div>

        {/* Date Preset Strip & Multi-Filter Bar */}
        <div className="pg-card-static space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Date range presets">
              <CalendarDays className="mr-1 h-4 w-4 text-slate-400" aria-hidden="true" />
              {DATE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={datePreset === preset.id}
                  onClick={() => {
                    setDatePreset(preset.id);
                    setEventsPage(1);
                    setEntriesPage(1);
                  }}
                  className={`min-h-[32px] rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                    datePreset === preset.id
                      ? 'border-[#065F46] bg-[#065F46] text-white dark:border-emerald-400 dark:bg-emerald-500 dark:text-slate-950'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:bg-white/5 dark:text-slate-300 dark:hover:bg-white/10'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetAllFilters}
                className="inline-flex min-h-[32px] items-center gap-1 text-xs font-semibold text-[#065F46] hover:underline dark:text-emerald-400"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Reset filters</span>
              </button>
            )}
          </div>

          {datePreset === 'CUSTOM' && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-[#050A14]">
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>From</span>
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => {
                    setFromDate(e.target.value);
                    setEventsPage(1);
                    setEntriesPage(1);
                  }}
                  className="pg-input min-h-[36px] text-xs"
                />
              </label>
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>To</span>
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => {
                    setToDate(e.target.value);
                    setEventsPage(1);
                    setEntriesPage(1);
                  }}
                  className="pg-input min-h-[36px] text-xs"
                />
              </label>
            </div>
          )}

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            <div className="relative lg:col-span-2">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
              <input
                type="search"
                aria-label="Search logbook"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={
                  activeTab === 'activity'
                    ? 'Search description, actor, action, ID...'
                    : 'Search summary or note details...'
                }
                className="pg-input min-h-[40px] w-full pl-9 text-xs sm:text-sm"
              />
            </div>

            <Select
              aria-label="Filter by hostel"
              value={propertyFilter}
              onChange={(e) => {
                setPropertyFilter(e.target.value);
                setEventsPage(1);
                setEntriesPage(1);
              }}
              className="pg-input min-h-[40px] text-xs"
            >
              <option value="">All Permitted Hostels</option>
              {facets.properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>

            {activeTab === 'activity' ? (
              <>
                <Select
                  aria-label="Filter by module"
                  value={moduleFilter}
                  onChange={(e) => {
                    setModuleFilter(e.target.value);
                    setEventsPage(1);
                  }}
                  className="pg-input min-h-[40px] text-xs"
                >
                  <option value="">All Modules</option>
                  {facets.modules.map((m) => (
                    <option key={m} value={m}>
                      {MODULE_LABELS[m] ?? m}
                    </option>
                  ))}
                </Select>

                <div className="grid grid-cols-2 gap-2">
                  <Select
                    aria-label="Filter by category"
                    value={categoryFilter}
                    onChange={(e) => {
                      setCategoryFilter(e.target.value);
                      setEventsPage(1);
                    }}
                    className="pg-input min-h-[40px] text-xs"
                  >
                    <option value="">All Types</option>
                    {facets.categories.map((c) => (
                      <option key={c} value={c}>
                        {CATEGORY_BADGES[c]?.label ?? c}
                      </option>
                    ))}
                  </Select>

                  <Select
                    aria-label="Filter by staff member"
                    value={actorFilter}
                    onChange={(e) => {
                      setActorFilter(e.target.value);
                      setEventsPage(1);
                    }}
                    className="pg-input min-h-[40px] text-xs"
                  >
                    <option value="">All Users</option>
                    <option value="SYSTEM">System</option>
                    {facets.actors.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.role})
                      </option>
                    ))}
                  </Select>
                </div>
              </>
            ) : (
              <>
                <Select
                  aria-label="Filter by shift"
                  value={shiftFilter}
                  onChange={(e) => {
                    setShiftFilter(e.target.value);
                    setEntriesPage(1);
                  }}
                  className="pg-input min-h-[40px] text-xs"
                >
                  <option value="">All Shifts</option>
                  {SHIFT_OPTIONS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </Select>

                <div className="flex items-center gap-2">
                  <Select
                    aria-label="Filter by logbook entry category"
                    value={entryCatFilter}
                    onChange={(e) => {
                      setEntryCatFilter(e.target.value);
                      setEntriesPage(1);
                    }}
                    className="pg-input min-h-[40px] flex-1 text-xs"
                  >
                    <option value="">All Note Types</option>
                    {ENTRY_CATEGORY_OPTIONS.map((c) => (
                      <option key={c} value={c}>
                        {c.replaceAll('_', ' ')}
                      </option>
                    ))}
                  </Select>
                  <label className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs text-slate-600 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={includeVoided}
                      onChange={(e) => {
                        setIncludeVoided(e.target.checked);
                        setEntriesPage(1);
                      }}
                      className="rounded border-slate-300"
                    />
                    <span>Voided</span>
                  </label>
                </div>
              </>
            )}
          </div>
        </div>

        {loadError && (
          <ErrorRetryCard
            title="Could not load logbook"
            message={loadError}
            onRetry={() => void (activeTab === 'activity' ? loadEvents() : loadEntries())}
          />
        )}

        {loading ? (
          <PageSkeleton variant="list" rows={6} label="Loading activity timeline" />
        ) : activeTab === 'activity' ? (
          events.length === 0 ? (
            <div className="pg-card-static p-8">
              <EmptyState
                icon={<FileText className="h-5 w-5" />}
                title="No activity events match these filters"
                description="Try switching to All Dates, clearing search terms, or check your hostel operations as actions are recorded automatically."
              />
            </div>
          ) : (
            <div className="pg-card-static divide-y divide-slate-100 overflow-hidden dark:divide-white/5">
              {events.map((ev) => {
                const badge = CATEGORY_BADGES[ev.eventCategory] ?? CATEGORY_BADGES.SYSTEM;
                const expanded = expandedIds.has(ev.id);
                const hasMetadata = ev.metadata && Object.keys(ev.metadata).length > 0;
                const hasDiff = Boolean(ev.previousValue || ev.newValue);
                return (
                  <article
                    key={ev.id}
                    className="p-4 transition-colors hover:bg-slate-50/70 sm:p-5 dark:hover:bg-white/[0.02]"
                  >
                    <div className="flex items-start gap-3">
                      <div
                        className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${badge.style}`}
                      >
                        <CategoryIcon category={ev.eventCategory} />
                      </div>

                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-start">
                          <div className="min-w-0 space-y-1">
                            <p className="text-sm font-semibold leading-snug text-slate-900 dark:text-white">
                              {ev.description}
                            </p>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                              <span className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-300">
                                <User className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                                {ev.actorName} ({ev.actorRole})
                              </span>
                              <span>·</span>
                              <span className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium text-slate-700 dark:border-white/10 dark:bg-white/5 dark:text-slate-300">
                                {MODULE_LABELS[ev.module] ?? ev.module}
                              </span>
                              <span className={`rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${badge.style}`}>
                                {badge.label}
                              </span>
                              {ev.propertyName && (
                                <span className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300">
                                  <Building2 className="h-3 w-3 text-slate-400" aria-hidden="true" />
                                  {ev.propertyName}
                                </span>
                              )}
                              {ev.entityUrl ? (
                                <Link
                                  to={ev.entityUrl}
                                  className="inline-flex items-center gap-1 font-medium text-[#065F46] hover:underline dark:text-emerald-400"
                                >
                                  <span>
                                    {ev.entityType} #{ev.entityId}
                                  </span>
                                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                </Link>
                              ) : (
                                <span className="font-mono text-[11px]">
                                  {ev.entityType} #{ev.entityId}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center justify-between gap-2 sm:flex-col sm:items-end">
                            <time
                              dateTime={ev.createdAt}
                              title={`${formatDateTimeIST(ev.createdAt)} (${ev.createdAt})`}
                              className="inline-flex items-center gap-1 text-xs font-medium tabular-nums text-slate-500 dark:text-slate-400"
                            >
                              <Clock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                              {formatLocalDateTime(ev.createdAt)}
                            </time>
                            <button
                              type="button"
                              aria-expanded={expanded}
                              onClick={() => toggleExpand(ev.id)}
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                            >
                              <span>{expanded ? 'Hide details' : 'Details'}</span>
                              {expanded ? (
                                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                            </button>
                          </div>
                        </div>

                        {expanded && (
                          <div className="mt-3 space-y-3 rounded-xl border border-slate-200/80 bg-slate-50/80 p-3.5 text-xs dark:border-white/10 dark:bg-[#050A14]">
                            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                              <span>
                                <strong>Event ID:</strong> #{ev.id}
                              </span>
                              <span>
                                <strong>Action:</strong> <code className="font-mono">{ev.action}</code>
                              </span>
                              <span>
                                <strong>IST Timestamp:</strong> {formatDateTimeIST(ev.createdAt)}
                              </span>
                              {ev.correlationId && (
                                <span>
                                  <strong>Correlation:</strong> <code className="font-mono">{ev.correlationId}</code>
                                </span>
                              )}
                            </div>

                            {hasDiff && (
                              <div className="grid gap-2 sm:grid-cols-2">
                                {ev.previousValue && (
                                  <div className="rounded-lg border border-rose-200/70 bg-rose-50/50 p-2.5 dark:border-rose-900/40 dark:bg-rose-950/20">
                                    <p className="mb-1 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                                      Previous Value
                                    </p>
                                    <pre className="overflow-x-auto font-mono text-[11px] text-slate-700 dark:text-slate-300">
                                      {JSON.stringify(ev.previousValue, null, 2)}
                                    </pre>
                                  </div>
                                )}
                                {ev.newValue && (
                                  <div className="rounded-lg border border-emerald-200/70 bg-emerald-50/50 p-2.5 dark:border-emerald-900/40 dark:bg-emerald-950/20">
                                    <p className="mb-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                                      New Value
                                    </p>
                                    <pre className="overflow-x-auto font-mono text-[11px] text-slate-700 dark:text-slate-300">
                                      {JSON.stringify(ev.newValue, null, 2)}
                                    </pre>
                                  </div>
                                )}
                              </div>
                            )}

                            {hasMetadata && (
                              <div className="flex flex-wrap gap-1.5">
                                {Object.entries(ev.metadata).map(([k, v]) => (
                                  <span
                                    key={k}
                                    className="rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700 dark:border-white/10 dark:bg-[#0B1220] dark:text-slate-300"
                                  >
                                    {k}: {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )
        ) : entries.length === 0 ? (
          <div className="pg-card-static p-8">
            <EmptyState
              icon={<NotebookPen className="h-5 w-5" />}
              title="No daily shift notes recorded"
              description="Use Log Shift Note above to record visitor logs, shift handovers, maintenance visits, or check-in/out notes."
            />
          </div>
        ) : (
          <div className="pg-card-static divide-y divide-slate-100 overflow-hidden dark:divide-white/5">
            {entries.map((entry) => (
              <article
                key={entry.id}
                className={`p-4 sm:p-5 ${entry.entryStatus === 'VOIDED' ? 'bg-rose-50/30 opacity-75 dark:bg-rose-950/10' : ''}`}
              >
                <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                        {entry.category.replaceAll('_', ' ')}
                      </span>
                      <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:border-white/10 dark:bg-white/5 dark:text-slate-300">
                        {entry.shift} SHIFT
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {formatDateIN(entry.entryDate)}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                        <Building2 className="h-3 w-3 text-slate-400" aria-hidden="true" />
                        {entry.propertyName}
                      </span>
                      {entry.entryStatus === 'VOIDED' && (
                        <span className="rounded-md bg-rose-500/15 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                          VOIDED
                        </span>
                      )}
                      {entry.correctsEntryId && (
                        <span className="rounded-md bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300">
                          Correction for #{entry.correctsEntryId}
                        </span>
                      )}
                    </div>

                    <p
                      className={`text-sm font-semibold text-slate-900 dark:text-white ${
                        entry.entryStatus === 'VOIDED' ? 'line-through' : ''
                      }`}
                    >
                      {entry.summary}
                    </p>
                    {entry.details && (
                      <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">{entry.details}</p>
                    )}
                    {entry.entryStatus === 'VOIDED' && entry.voidReason && (
                      <p className="text-xs text-rose-700 dark:text-rose-300">
                        Voided by {entry.voidedByName ?? 'Staff'}: {entry.voidReason}
                      </p>
                    )}

                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Recorded by <strong className="text-slate-700 dark:text-slate-300">{entry.recordedByName}</strong> ({entry.recordedByRole}) ·{' '}
                      <time dateTime={entry.createdAt} title={formatDateTimeIST(entry.createdAt)}>
                        {formatLocalDateTime(entry.createdAt)}
                      </time>
                    </p>
                  </div>

                  {entry.entryStatus === 'ACTIVE' && (
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openCreateEntry(entry)}
                        className="pg-btn-secondary min-h-[34px] px-2.5 py-1 text-xs"
                      >
                        <Pencil className="h-3 w-3" aria-hidden="true" />
                        <span>Add Correction</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setVoidReason('');
                          setVoidTarget(entry);
                        }}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-rose-200 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-900/50 dark:text-rose-300 dark:hover:bg-rose-950/30"
                      >
                        <Ban className="h-3 w-3" aria-hidden="true" />
                        <span>Void</span>
                      </button>
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}

        {/* Pagination */}
        {activeTotal > 25 && (
          <div className="flex flex-col items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-white px-4 py-3 text-xs sm:flex-row dark:border-white/10 dark:bg-[#0B1220]">
            <span className="text-slate-500 tabular-nums dark:text-slate-400">
              Page {currentPage} of {totalPages} · {activeTotal.toLocaleString('en-IN')} total records
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={currentPage <= 1 || loading}
                onClick={() =>
                  activeTab === 'activity'
                    ? setEventsPage((p) => Math.max(1, p - 1))
                    : setEntriesPage((p) => Math.max(1, p - 1))
                }
                className="pg-btn-secondary min-h-[36px] px-3 py-1 text-xs disabled:opacity-50"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Previous</span>
              </button>
              <button
                type="button"
                disabled={currentPage >= totalPages || loading}
                onClick={() =>
                  activeTab === 'activity'
                    ? setEventsPage((p) => Math.min(totalPages, p + 1))
                    : setEntriesPage((p) => Math.min(totalPages, p + 1))
                }
                className="pg-btn-secondary min-h-[36px] px-3 py-1 text-xs disabled:opacity-50"
              >
                <span>Next</span>
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Add Daily Shift Log Entry Modal */}
      {showCreateModal && (
        <AccessibleModal
          open
          busy={entryLock.submitting}
          onClose={() => !entryLock.submitting && setShowCreateModal(false)}
          ariaLabel="Log Daily Shift Entry"
        >
          <form
            onSubmit={handleSaveEntry}
            className="pg-modal-panel max-h-[90vh] w-full max-w-md space-y-4 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-white/10 dark:bg-[#0B1220]"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                {entryForm.correctsEntryId ? `Add Correction for #${entryForm.correctsEntryId}` : 'Log Operational Shift Note'}
              </h3>
              <button
                type="button"
                disabled={entryLock.submitting}
                onClick={() => setShowCreateModal(false)}
                aria-label="Close modal"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {createConflict && (
              <DuplicateConflictBanner
                conflict={createConflict}
                onDismiss={() => setCreateConflict(null)}
              />
            )}

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium">Hostel *</label>
                <Select
                  required
                  disabled={entryLock.submitting}
                  value={entryForm.propertyId}
                  onChange={(e) => setEntryForm({ ...entryForm, propertyId: Number(e.target.value) })}
                  className="pg-input mt-1 w-full text-sm"
                >
                  {facets.properties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium">Date *</label>
                  <input
                    type="date"
                    required
                    disabled={entryLock.submitting}
                    value={entryForm.entryDate}
                    onChange={(e) => setEntryForm({ ...entryForm, entryDate: e.target.value })}
                    className="pg-input mt-1 w-full text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium">Shift</label>
                  <Select
                    disabled={entryLock.submitting}
                    value={entryForm.shift}
                    onChange={(e) =>
                      setEntryForm({
                        ...entryForm,
                        shift: e.target.value as (typeof SHIFT_OPTIONS)[number],
                      })
                    }
                    className="pg-input mt-1 w-full text-sm"
                  >
                    {SHIFT_OPTIONS.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium">Category *</label>
                <Select
                  disabled={entryLock.submitting}
                  value={entryForm.category}
                  onChange={(e) =>
                    setEntryForm({
                      ...entryForm,
                      category: e.target.value as (typeof ENTRY_CATEGORY_OPTIONS)[number],
                    })
                  }
                  className="pg-input mt-1 w-full text-sm"
                >
                  {ENTRY_CATEGORY_OPTIONS.map((c) => (
                    <option key={c} value={c}>
                      {c.replaceAll('_', ' ')}
                    </option>
                  ))}
                </Select>
              </div>

              <div>
                <label className="block text-xs font-medium">Summary *</label>
                <input
                  required
                  minLength={3}
                  maxLength={180}
                  disabled={entryLock.submitting}
                  value={entryForm.summary}
                  onChange={(e) => setEntryForm({ ...entryForm, summary: e.target.value })}
                  placeholder="e.g., Electrician inspected Block B water motor"
                  className="pg-input mt-1 w-full text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium">Details (Optional)</label>
                <textarea
                  rows={3}
                  maxLength={1500}
                  disabled={entryLock.submitting}
                  value={entryForm.details}
                  onChange={(e) => setEntryForm({ ...entryForm, details: e.target.value })}
                  placeholder="Additional context or handover instructions..."
                  className="pg-input mt-1 w-full text-sm"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={entryLock.submitting}
                onClick={() => setShowCreateModal(false)}
                className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={entryLock.submitting || !entryForm.propertyId}
                className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-60"
              >
                {entryLock.submitting ? 'Saving...' : 'Save Log Entry'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* Immutable Void Modal */}
      {voidTarget && (
        <AccessibleModal
          open
          busy={voidBusy}
          onClose={() => !voidBusy && setVoidTarget(null)}
          ariaLabel="Void Log Entry"
        >
          <form
            onSubmit={handleVoidEntry}
            className="pg-modal-panel max-h-[90vh] w-full max-w-md space-y-4 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-white/10 dark:bg-[#0B1220]"
          >
            <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              Void Log Entry #{voidTarget.id}
            </h3>
            <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              Historical logbook entries cannot be silently erased. Voiding marks this note as entered in error while preserving the original audit record.
            </p>
            <div>
              <label className="block text-xs font-medium">Reason for Voiding *</label>
              <input
                required
                minLength={3}
                maxLength={300}
                disabled={voidBusy}
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="e.g., Logged under wrong floor"
                className="pg-input mt-1 w-full text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={voidBusy}
                onClick={() => setVoidTarget(null)}
                className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={voidBusy}
                className="min-h-10 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
              >
                {voidBusy ? 'Voiding...' : 'Confirm Void'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}
    </DashboardLayout>
  );
}
