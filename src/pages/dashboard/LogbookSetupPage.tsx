import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Papa from 'papaparse';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  BedDouble,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  FileSpreadsheet,
  FileUp,
  MoreVertical,
  PieChart,
  Plus,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { BedPickerModal } from '../../components/properties/BedPickerModal';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { ErrorRetryCard } from '../../components/ui/ErrorRetryCard';
import { PageSkeleton } from '../../components/ui/PageSkeleton';
import { Select } from '../../components/ui/Select';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { ApiError, apiFetch } from '../../lib/api';
import { formatDateIN, formatINR } from '../../lib/format';
import {
  applyPaymentStatusChange,
  findNextFreeBed,
  getLogbookCopy,
  inferPaymentStatus,
  resolveSetupBedRent,
  type PaymentStatusChoice,
  type SetupBedInfo,
} from '../../lib/logbookCopy';

interface TenantDraft {
  key: string;
  name: string;
  phone: string;
  email: string;
  floorNumber: string | number;
  roomNumber: string;
  bedLabel: string;
  joinDate: string;
  monthlyRent: string | number;
  dueDate: string;
  openingBalance: string | number;
  paymentStatus: PaymentStatusChoice;
}

interface PaymentDraft {
  tenantKey: string;
  amount: string | number;
  paidAt: string;
  method: 'CASH' | 'UPI' | 'BANK' | 'ONLINE' | 'UNKNOWN';
  reference: string;
}

type SetupBed = SetupBedInfo;

interface SetupIssue {
  rowType: 'tenant' | 'payment' | 'setup';
  rowIndex?: number;
  key?: string;
  field?: string;
  message: string;
}

interface Review {
  issues: SetupIssue[];
  summary: {
    tenants: number;
    occupiedBeds: number;
    outstandingRent: number;
    historicalPayments: number;
  };
  existingData?: ExistingLogbookData;
}

interface ExistingLogbookData {
  tenantCount: number;
  activeTenantCount: number;
  invoiceCount: number;
  normalInvoiceCount: number;
  openingBalanceInvoiceCount: number;
  invoiceAmountTotal: number;
  invoicePaidAmountTotal: number;
  paymentCount: number;
  normalPaymentCount: number;
  historicalPaymentCount: number;
  paymentAmountTotal: number;
  historicalPaymentAmount: number;
  totalRecords: number;
}

const getTodayIso = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

const emptyTenant = (index: number): TenantDraft => ({
  key: `resident-${index}`,
  name: '',
  phone: '',
  email: '',
  floorNumber: '',
  roomNumber: '',
  bedLabel: '',
  joinDate: getTodayIso(),
  monthlyRent: '',
  dueDate: '',
  openingBalance: 0,
  paymentStatus: 'PAID',
});

function nextTenantKey(tenants: TenantDraft[]): number {
  const keys = new Set(tenants.map((tenant) => tenant.key));
  let index = tenants.length + 1;
  while (keys.has(`resident-${index}`)) index += 1;
  return index;
}

function downloadCsv(filename: string, columns: string[]) {
  const contents = Papa.unparse({ fields: columns, data: [] });
  const url = URL.createObjectURL(new Blob([contents], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function parseCsv(file: File): Promise<Array<Record<string, string>>> {
  if (file.size > 5 * 1024 * 1024) return Promise.reject(new Error('CSV files must be 5 MB or smaller.'));
  return new Promise((resolve, reject) => {
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: 'greedy',
      complete: (result) => {
        if (result.errors.length) {
          reject(new Error(result.errors[0].message));
          return;
        }
        resolve(result.data);
      },
      error: (error) => reject(error),
    });
  });
}

export function LogbookSetupPage() {
  const { id } = useParams<{ id: string }>();
  const { language } = useLanguage();
  const copy = useMemo(() => getLogbookCopy(language), [language]);
  const { showToast } = useToast();

  const [property, setProperty] = useState<{
    id: number;
    name: string;
    automationEnabled: boolean;
    logbookActivatedAt: string | null;
    logbookActivatedByUserId: number | null;
  } | null>(null);
  const [beds, setBeds] = useState<SetupBed[]>([]);
  const [existingData, setExistingData] = useState<ExistingLogbookData | null>(null);
  const [tenants, setTenants] = useState<TenantDraft[]>([emptyTenant(1)]);
  const [payments, setPayments] = useState<PaymentDraft[]>([]);
  const [review, setReview] = useState<Review | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState<'tenants' | 'payments' | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Progressive disclosure UI toggles
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [expandedDetailsByKey, setExpandedDetailsByKey] = useState<Record<string, boolean>>({});
  const [pastPaymentsOpen, setPastPaymentsOpen] = useState(false);
  const [csvImportOpen, setCsvImportOpen] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [startFreshConfirmOpen, setStartFreshConfirmOpen] = useState(false);
  const [pickerTenantIndex, setPickerTenantIndex] = useState<number | null>(null);
  const overflowMenuRef = useRef<HTMLDivElement | null>(null);

  const setupUrl = `/api/properties/${id}/logbook`;

  const loadSetup = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setLoadError(null);
    try {
      const result = await apiFetch<{
        property: typeof property;
        beds: SetupBed[];
        existingData: ExistingLogbookData;
      }>(setupUrl);
      setProperty(result.property);
      setBeds(result.beds);
      setExistingData(result.existingData);
    } catch (error: any) {
      const msg = error.message || 'Could not load logbook setup.';
      setLoadError(msg);
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [id, setupUrl, showToast]);

  useEffect(() => {
    void loadSetup();
  }, [loadSetup]);

  useEffect(() => {
    if (!overflowOpen) return;
    const handleOutsideClick = (event: MouseEvent) => {
      if (overflowMenuRef.current && !overflowMenuRef.current.contains(event.target as Node)) {
        setOverflowOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOverflowOpen(false);
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [overflowOpen]);

  const resetReview = () => {
    setReview(null);
    setConfirmed(false);
  };

  const updateTenant = (index: number, patch: Partial<TenantDraft>) => {
    setTenants((current) =>
      current.map((tenant, row) => {
        if (row !== index) return tenant;
        const next: TenantDraft = { ...tenant, ...patch };
        // Keep Pending balance synced with Monthly Rent if Pending is selected and balance matched previous rent or was blank
        if (
          patch.monthlyRent !== undefined &&
          patch.paymentStatus === undefined &&
          next.paymentStatus === 'PENDING' &&
          (tenant.openingBalance === '' ||
            Number(tenant.openingBalance) === 0 ||
            Number(tenant.openingBalance) === Number(tenant.monthlyRent))
        ) {
          const parsedRent = Number(patch.monthlyRent);
          next.openingBalance = Number.isFinite(parsedRent) && parsedRent > 0 ? parsedRent : '';
        }
        return next;
      })
    );
    resetReview();
  };

  const handlePaymentStatusSelect = (index: number, nextStatus: PaymentStatusChoice) => {
    const todayIso = getTodayIso();
    setTenants((current) =>
      current.map((tenant, row) => {
        if (row !== index) return tenant;
        const nextValues = applyPaymentStatusChange({
          nextStatus,
          monthlyRent: tenant.monthlyRent,
          currentBalance: tenant.openingBalance,
          currentDueDate: tenant.dueDate,
          todayIso,
        });
        return {
          ...tenant,
          paymentStatus: nextValues.paymentStatus,
          openingBalance: nextValues.openingBalance,
          dueDate: nextValues.dueDate,
        };
      })
    );
    resetReview();
  };

  const updatePayment = (index: number, patch: Partial<PaymentDraft>) => {
    setPayments((current) => current.map((payment, row) => (row === index ? { ...payment, ...patch } : payment)));
    resetReview();
  };

  const toggleDetails = (key: string) => {
    setExpandedDetailsByKey((current) => ({ ...current, [key]: !current[key] }));
  };

  const resolveBedForTenant = useCallback(
    (tenant: TenantDraft): SetupBed | undefined => {
      if (!tenant.roomNumber || !tenant.bedLabel) return undefined;
      const matchingBeds = beds.filter(
        (bed) => bed.roomNumber === tenant.roomNumber && bed.bedLabel === tenant.bedLabel
      );
      return tenant.floorNumber !== ''
        ? matchingBeds.find((bed) => bed.floorNumber === Number(tenant.floorNumber))
        : matchingBeds.length === 1
          ? matchingBeds[0]
          : undefined;
    },
    [beds]
  );

  const selectedBedIdsByRow = useMemo(
    () => tenants.map((t) => resolveBedForTenant(t)?.id),
    [tenants, resolveBedForTenant]
  );

  const assignedFreeBedsCount = useMemo(() => {
    const uniqueIds = new Set<number>();
    selectedBedIdsByRow.forEach((bedId) => {
      if (bedId !== undefined) uniqueIds.add(bedId);
    });
    return uniqueIds.size;
  }, [selectedBedIdsByRow]);

  const totalAssignableBeds = useMemo(
    () => beds.filter((b) => b.status === 'VACANT' || b.status === 'RESERVED').length,
    [beds]
  );

  const handleAssignBedToRow = (index: number, bed: SetupBed) => {
    const currentRent = Number(tenants[index]?.monthlyRent) || 0;
    const defaultRent = resolveSetupBedRent(bed);
    updateTenant(index, {
      floorNumber: bed.floorNumber,
      roomNumber: bed.roomNumber,
      bedLabel: bed.bedLabel,
      ...(currentRent <= 0 && defaultRent ? { monthlyRent: defaultRent } : {}),
    });
  };

  const handleAddStudentWithNextBed = () => {
    const usedIds = new Set<number>(
      selectedBedIdsByRow.filter((v): v is number => v !== undefined)
    );
    const nextBed = findNextFreeBed(beds, usedIds);
    const nextDraft = emptyTenant(nextTenantKey(tenants));
    if (nextBed) {
      nextDraft.floorNumber = nextBed.floorNumber;
      nextDraft.roomNumber = nextBed.roomNumber;
      nextDraft.bedLabel = nextBed.bedLabel;
      const defaultRent = resolveSetupBedRent(nextBed);
      if (defaultRent) {
        nextDraft.monthlyRent = defaultRent;
      }
    }
    setTenants((current) => [...current, nextDraft]);
    resetReview();
  };

  const buildTakenBedMapExcludingRow = useCallback(
    (excludeIndex: number): Map<number, string> => {
      const taken = new Map<number, string>();
      tenants.forEach((t, idx) => {
        if (idx === excludeIndex) return;
        const bedId = selectedBedIdsByRow[idx];
        if (bedId !== undefined && !taken.has(bedId)) {
          const label = t.name.trim() || copy.studentCardTitle(idx);
          taken.set(bedId, label);
        }
      });
      return taken;
    },
    [tenants, selectedBedIdsByRow, copy]
  );

  const handleTenantCsv = async (file?: File) => {
    if (!file) return;
    setUploading('tenants');
    try {
      const rows = await parseCsv(file);
      const imported: TenantDraft[] = rows.map((row, index) => {
        const monthlyRent = row.monthlyRent?.trim() || '';
        const openingBalance = row.openingBalance?.trim() || 0;
        const paymentStatus = inferPaymentStatus(monthlyRent, openingBalance);
        return {
          key: row.key?.trim() || `resident-${index + 1}`,
          name: row.name?.trim() || '',
          phone: row.phone?.trim() || '',
          email: row.email?.trim() || '',
          floorNumber: row.floorNumber?.trim() || '',
          roomNumber: row.roomNumber?.trim() || '',
          bedLabel: row.bedLabel?.trim() || '',
          joinDate: row.joinDate?.trim() || getTodayIso(),
          monthlyRent,
          dueDate: row.dueDate?.trim() || (Number(openingBalance) > 0 ? getTodayIso() : ''),
          openingBalance,
          paymentStatus,
        };
      });
      setTenants(imported.length ? imported : [emptyTenant(1)]);
      resetReview();
      showToast(`Loaded ${imported.length} student rows. Review them before continuing.`, 'success');
    } catch (error: any) {
      showToast(error.message || 'Could not read the student CSV.', 'error');
    } finally {
      setUploading(null);
    }
  };

  const handlePaymentCsv = async (file?: File) => {
    if (!file) return;
    setUploading('payments');
    try {
      const rows = await parseCsv(file);
      const imported = rows.map((row) => ({
        tenantKey: row.tenantKey?.trim() || '',
        amount: row.amount?.trim() || '',
        paidAt: row.paidAt?.trim() || '',
        method: (row.method?.trim().toUpperCase() || 'UNKNOWN') as PaymentDraft['method'],
        reference: row.reference?.trim() || '',
      }));
      setPayments(imported);
      if (imported.length > 0) setPastPaymentsOpen(true);
      resetReview();
      showToast(`Loaded ${imported.length} past payment rows. Review them before continuing.`, 'success');
    } catch (error: any) {
      showToast(error.message || 'Could not read the past payments CSV.', 'error');
    } finally {
      setUploading(null);
    }
  };

  const payload = () => {
    const todayIso = getTodayIso();
    return existingData?.totalRecords
      ? { mode: 'ADOPT_EXISTING' as const, tenants: [], payments: [] }
      : {
          mode: 'IMPORT' as const,
          tenants: tenants.map((tenant) => {
            const rentNum = Number(tenant.monthlyRent) || 0;
            const effectiveBalance =
              tenant.paymentStatus === 'PAID'
                ? 0
                : tenant.paymentStatus === 'PENDING' && (tenant.openingBalance === '' || tenant.openingBalance === undefined)
                  ? rentNum
                  : Number(tenant.openingBalance) || 0;
            return {
              key: tenant.key,
              name: tenant.name,
              phone: tenant.phone,
              email: tenant.email,
              floorNumber: tenant.floorNumber,
              roomNumber: tenant.roomNumber,
              bedLabel: tenant.bedLabel,
              joinDate: tenant.joinDate || todayIso,
              monthlyRent: tenant.monthlyRent,
              dueDate: effectiveBalance > 0 ? tenant.dueDate || todayIso : tenant.dueDate,
              openingBalance: effectiveBalance,
            };
          }),
          payments,
        };
  };

  const revealFieldsForIssues = (issues: SetupIssue[]) => {
    const detailKeys: Record<string, boolean> = {};
    let needAdvanced = false;
    let needPayments = false;
    for (const issue of issues) {
      if (issue.rowType === 'tenant' && issue.rowIndex) {
        const tenant = tenants[issue.rowIndex - 1];
        if (tenant && (issue.field === 'email' || issue.field === 'joinDate' || issue.field === 'dueDate')) {
          detailKeys[tenant.key] = true;
        }
        if (issue.field === 'key') needAdvanced = true;
      }
      if (issue.rowType === 'payment') {
        needPayments = true;
      }
    }
    if (Object.keys(detailKeys).length) {
      setExpandedDetailsByKey((current) => ({ ...current, ...detailKeys }));
    }
    if (needAdvanced) setShowAdvanced(true);
    if (needPayments) setPastPaymentsOpen(true);
  };

  const validateSetup = async () => {
    if (!existingData?.totalRecords) {
      const partialMissingBalance: SetupIssue[] = [];
      tenants.forEach((t, rowIdx) => {
        if (t.paymentStatus === 'PARTIAL' && (Number(t.openingBalance) || 0) <= 0) {
          partialMissingBalance.push({
            rowType: 'tenant',
            rowIndex: rowIdx + 1,
            field: 'openingBalance',
            message: `${copy.studentCardTitle(rowIdx)}: Enter pending balance (₹) greater than 0 for Partial status, or switch to Paid.`,
          });
        }
      });
      if (partialMissingBalance.length > 0) {
        setReview({
          issues: partialMissingBalance,
          summary: { tenants: tenants.length, occupiedBeds: 0, outstandingRent: 0, historicalPayments: 0 },
        });
        setConfirmed(false);
        showToast(partialMissingBalance[0].message, 'error');
        return;
      }

      const seenBedIds = new Map<number, number>();
      const dupIssues: SetupIssue[] = [];
      selectedBedIdsByRow.forEach((bedId, rowIdx) => {
        if (bedId === undefined) return;
        const prevRow = seenBedIds.get(bedId);
        if (prevRow !== undefined) {
          dupIssues.push({
            rowType: 'tenant',
            rowIndex: rowIdx + 1,
            field: 'bedLabel',
            message: `${copy.duplicateBedWarning} (${copy.studentCardTitle(prevRow)})`,
          });
        } else {
          seenBedIds.set(bedId, rowIdx);
        }
      });
      if (dupIssues.length > 0) {
        setReview({
          issues: dupIssues,
          summary: { tenants: tenants.length, occupiedBeds: 0, outstandingRent: 0, historicalPayments: 0 },
        });
        setConfirmed(false);
        showToast(copy.duplicateBedWarning, 'error');
        return;
      }
    }

    setBusy(true);
    try {
      const result = await apiFetch<Review>(`${setupUrl}/preview`, {
        method: 'POST',
        body: JSON.stringify(payload()),
      });
      setReview(result);
      setConfirmed(false);
      if (result.issues.length) {
        revealFieldsForIssues(result.issues);
        showToast('Correct the highlighted details, then review again.', 'error');
      } else {
        showToast('Everything looks good. Tick the box and click Finish.', 'success');
      }
    } catch (error: any) {
      const issues = (error as ApiError).data?.issues as SetupIssue[] | undefined;
      if (issues?.length) revealFieldsForIssues(issues);
      setReview({
        issues: issues || [{ rowType: 'setup', message: error.message || 'Could not check setup details.' }],
        summary: { tenants: tenants.length, occupiedBeds: 0, outstandingRent: 0, historicalPayments: 0 },
      });
      showToast(error.message || 'Could not check setup details.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const activateEmptyHostel = async () => {
    setBusy(true);
    try {
      await apiFetch(`${setupUrl}/preview`, {
        method: 'POST',
        body: JSON.stringify({ mode: 'START_EMPTY', tenants: [], payments: [] }),
      });
      await apiFetch(`${setupUrl}/activate`, {
        method: 'POST',
        body: JSON.stringify({ mode: 'START_EMPTY', tenants: [], payments: [], confirmation: true }),
      });
      setStartFreshConfirmOpen(false);
      showToast('Hostel activated cleanly with zero initial students. You can now add or invite students.', 'success');
      await loadSetup();
    } catch (error: any) {
      showToast(error.message || 'Could not start fresh.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const activateSetup = async () => {
    if (!confirmed || !review || review.issues.length) return;
    setBusy(true);
    try {
      await apiFetch(`${setupUrl}/activate`, {
        method: 'POST',
        body: JSON.stringify({ ...payload(), confirmation: true }),
      });
      showToast('Hostel setup finished. Billing automation is now turned on.', 'success');
      await loadSetup();
    } catch (error: any) {
      const issues = (error as ApiError).data?.issues as SetupIssue[] | undefined;
      if (issues?.length) {
        revealFieldsForIssues(issues);
        setReview((current) => (current ? { ...current, issues } : current));
      }
      showToast(error.message || 'Could not finish setup.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const bedStatusLabel = (status: SetupBed['status']) => {
    if (status === 'VACANT') return copy.bedFree;
    if (status === 'OCCUPIED') return copy.bedOccupied;
    if (status === 'RESERVED') return copy.bedReserved;
    return copy.bedFix;
  };
  void bedStatusLabel;

  const studentOptions = useMemo(
    () =>
      tenants.map((tenant, idx) => ({
        key: tenant.key,
        label: tenant.name.trim()
          ? showAdvanced
            ? `${tenant.name.trim()} (${tenant.key})`
            : tenant.name.trim()
          : showAdvanced
            ? `${copy.studentCardTitle(idx)} (${tenant.key})`
            : copy.studentCardTitle(idx),
      })),
    [tenants, showAdvanced, copy]
  );

  if (loading) {
    return (
      <DashboardLayout title={copy.loadingTitle} breadcrumb={copy.loadingBreadcrumb}>
        <div className="mx-auto max-w-4xl">
          <PageSkeleton variant="dashboard" rows={3} label="Loading hostel setup" />
        </div>
      </DashboardLayout>
    );
  }

  if (!property) {
    return (
      <DashboardLayout title={copy.loadingTitle} breadcrumb={copy.loadingBreadcrumb}>
        <ErrorRetryCard
          title="Could not load hostel setup"
          message={loadError || 'Property could not be loaded.'}
          onRetry={() => void loadSetup()}
        />
      </DashboardLayout>
    );
  }

  const isSetupActive = Boolean(
    property.automationEnabled && property.logbookActivatedAt && property.logbookActivatedByUserId
  );

  return (
    <DashboardLayout title={copy.pageTitle} breadcrumb={copy.breadcrumb(property.name)}>
      <div className="mx-auto max-w-4xl space-y-5 pb-16">
        {/* Top bar: Back link + subtle Advanced toggle + safe ⋮ overflow menu */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            to="/dashboard/properties"
            className="inline-flex min-h-10 items-center gap-2 text-sm font-medium text-[#065F46] hover:underline dark:text-emerald-400"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>{copy.backToHostels}</span>
          </Link>

          {!isSetupActive && !existingData?.totalRecords && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-pressed={showAdvanced}
                onClick={() => setShowAdvanced((value) => !value)}
                className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  showAdvanced
                    ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/50 dark:text-emerald-300'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:bg-slate-900/80 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>{copy.advancedToggle}</span>
              </button>

              <div ref={overflowMenuRef} className="relative">
                <button
                  type="button"
                  aria-label={copy.moreActionsAria}
                  aria-expanded={overflowOpen}
                  aria-haspopup="menu"
                  onClick={() => setOverflowOpen((open) => !open)}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:bg-slate-900/80 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <MoreVertical className="h-4 w-4" />
                </button>

                {overflowOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 z-30 mt-1.5 w-72 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-white/15 dark:bg-[#0D1821]"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      disabled={busy}
                      onClick={() => {
                        setOverflowOpen(false);
                        setStartFreshConfirmOpen(true);
                      }}
                      className="flex w-full items-start gap-2.5 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-white/5"
                    >
                      <RotateCcw className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <div>
                        <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {copy.startFreshMenuLabel}
                        </p>
                        <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                          {copy.startFreshMenuDesc}
                        </p>
                      </div>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {isSetupActive ? (
          <section className="space-y-4 rounded-xl border border-emerald-200 bg-emerald-50 p-5 dark:border-emerald-900 dark:bg-emerald-950/30">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-300" />
              <div>
                <h2 className="font-semibold text-emerald-950 dark:text-emerald-100">{copy.activeHeading}</h2>
                <p className="mt-1 text-sm text-emerald-900 dark:text-emerald-200">
                  {copy.activeDesc(
                    property.name,
                    property.logbookActivatedAt ? formatDateIN(property.logbookActivatedAt) : ''
                  )}
                </p>
                <p className="mt-1.5 text-xs text-emerald-800 dark:text-emerald-300">{copy.activePreviousHint}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Link
                    to={`/dashboard/tenants?historical=1&propertyId=${property.id}`}
                    className="pg-btn-primary min-h-9 px-3 py-1.5 text-xs"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {copy.addPreviousStay}
                  </Link>
                  <Link
                    to="/dashboard/properties#archived-hostels"
                    className="pg-btn-secondary min-h-9 px-3 py-1.5 text-xs"
                  >
                    {copy.manageClosedHostels}
                  </Link>
                </div>
              </div>
            </div>
          </section>
        ) : (
          <>
            {/* Clear Safety Banner */}
            <section className="flex items-start gap-3 rounded-xl border border-amber-300/60 bg-amber-50/90 px-4 py-3.5 text-sm font-medium text-amber-950 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-100">
              <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400" />
              <div>
                <p>{existingData?.totalRecords ? copy.safeModeAdoptBanner : copy.safeModeBanner}</p>
                {showAdvanced && !existingData?.totalRecords && (
                  <p className="mt-1 text-xs font-normal text-amber-800 dark:text-amber-300">{copy.advancedOnHint}</p>
                )}
              </div>
            </section>

            {existingData?.totalRecords ? (
              <section className="pg-card-static p-4 sm:p-5">
                <h2 className="font-display font-semibold text-slate-900 dark:text-white">{copy.existingHeading}</h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{copy.existingHint}</p>
                <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950/70">
                    <p className="text-xs text-slate-500 dark:text-slate-400">{copy.existingResidents}</p>
                    <p className="mt-1 font-semibold tabular-nums">
                      {existingData.activeTenantCount} / {existingData.tenantCount}
                    </p>
                  </div>
                  <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950/70">
                    <p className="text-xs text-slate-500 dark:text-slate-400">{copy.existingBills}</p>
                    <p className="mt-1 font-semibold tabular-nums">
                      {existingData.normalInvoiceCount} / {existingData.openingBalanceInvoiceCount}
                    </p>
                  </div>
                  <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950/70">
                    <p className="text-xs text-slate-500 dark:text-slate-400">{copy.existingPayments}</p>
                    <p className="mt-1 font-semibold tabular-nums">
                      {existingData.normalPaymentCount} / {existingData.historicalPaymentCount}
                    </p>
                  </div>
                  <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950/70">
                    <p className="text-xs text-slate-500 dark:text-slate-400">{copy.existingTotal}</p>
                    <p className="mt-1 font-semibold tabular-nums">{existingData.totalRecords}</p>
                  </div>
                </div>
              </section>
            ) : (
              <>
                {/* Main Student List */}
                <section className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-base font-semibold text-slate-900 dark:text-white">{copy.studentsHeading}</h2>
                        {totalAssignableBeds > 0 && (
                          <span className="inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[#065F46] dark:border-emerald-400/30 dark:bg-emerald-500/10 dark:text-emerald-400">
                            {copy.assignedProgress(assignedFreeBedsCount, totalAssignableBeds)}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">{copy.studentsSubheading}</p>
                    </div>
                    <button
                      type="button"
                      onClick={handleAddStudentWithNextBed}
                      className="pg-btn-primary min-h-10 shrink-0 px-3.5 py-2 text-xs"
                    >
                      <Plus className="h-4 w-4" />
                      <span>{copy.addStudent}</span>
                    </button>
                  </div>

                  {tenants.map((tenant, index) => {
                    const selectedBed = resolveBedForTenant(tenant);
                    const takenByOtherMap = buildTakenBedMapExcludingRow(index);
                    const duplicateAssignedBy =
                      selectedBed ? takenByOtherMap.get(selectedBed.id) : undefined;
                    const quickNextBed = !selectedBed
                      ? findNextFreeBed(beds, new Set(takenByOtherMap.keys()))
                      : null;
                    const detailsOpen = Boolean(expandedDetailsByKey[tenant.key]);
                    const rentNumber = Number(tenant.monthlyRent) || 0;
                    const pendingNumber = Number(tenant.openingBalance) || 0;

                    return (
                      <article
                        key={`${index}`}
                        className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-white/10 dark:bg-[#0E1B24]/90"
                      >
                        {/* Student Card Header */}
                        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex h-6 items-center rounded-md bg-slate-100 px-2 text-xs font-semibold text-slate-800 dark:bg-white/10 dark:text-slate-100">
                              {copy.studentCardTitle(index)}
                            </span>
                            {showAdvanced && (
                              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                                <span>{copy.studentKeyLabel}:</span>
                                <input
                                  aria-label={`${copy.studentKeyLabel} ${index + 1}`}
                                  value={tenant.key}
                                  onChange={(event) => updateTenant(index, { key: event.target.value })}
                                  className="w-28 rounded border border-slate-300 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-800 dark:border-white/15 dark:bg-slate-950 dark:text-slate-200"
                                />
                              </label>
                            )}
                          </div>

                          {tenants.length > 1 && (
                            <button
                              type="button"
                              aria-label={copy.removeStudentAria(index)}
                              onClick={() => {
                                setTenants((current) => current.filter((_, row) => row !== index));
                                resetReview();
                              }}
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/50 dark:hover:text-red-400"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>

                        {/* Short 4-field primary form: Name, Phone, Room & Bed, Monthly Rent */}
                        <div className="grid gap-3 sm:grid-cols-2">
                          <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            {copy.nameLabel}
                            <input
                              value={tenant.name}
                              placeholder={copy.namePlaceholder}
                              onChange={(event) => updateTenant(index, { name: event.target.value })}
                              className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-white/15 dark:bg-slate-950/70 dark:text-white"
                            />
                          </label>

                          <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            {copy.phoneLabel}
                            <input
                              type="tel"
                              inputMode="numeric"
                              value={tenant.phone}
                              placeholder={copy.phonePlaceholder}
                              onChange={(event) => updateTenant(index, { phone: event.target.value })}
                              className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-white/15 dark:bg-slate-950/70 dark:text-white"
                            />
                          </label>

                          <div>
                            <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                              {copy.roomBedLabel}
                            </span>
                            <div className="mt-1 flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setPickerTenantIndex(index)}
                                aria-label={`${copy.roomBedLabel} — ${copy.studentCardTitle(index)}`}
                                className={`flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 rounded-lg border px-3 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                                  duplicateAssignedBy
                                    ? 'border-rose-400 bg-rose-50/70 text-rose-900 dark:border-rose-500/60 dark:bg-rose-950/30 dark:text-rose-200'
                                    : selectedBed
                                      ? 'border-emerald-500/45 bg-emerald-500/8 text-slate-900 dark:border-emerald-400/40 dark:bg-emerald-950/25 dark:text-white'
                                      : 'border-slate-300 bg-white text-slate-500 hover:border-emerald-500/50 dark:border-white/15 dark:bg-slate-950/70 dark:text-slate-400'
                                }`}
                              >
                                <span className="flex min-w-0 items-center gap-2 truncate">
                                  <BedDouble className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                                  <span className="truncate font-medium">
                                    {selectedBed
                                      ? `${selectedBed.floorName} · Room ${selectedBed.roomNumber} · ${selectedBed.bedLabel}`
                                      : copy.selectBedPlaceholder}
                                  </span>
                                </span>
                                <ChevronRight className="h-4 w-4 shrink-0 opacity-70" aria-hidden="true" />
                              </button>

                              {quickNextBed && (
                                <button
                                  type="button"
                                  title={copy.nextFreeBed}
                                  onClick={() => handleAssignBedToRow(index, quickNextBed)}
                                  className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:text-emerald-300"
                                >
                                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span className="hidden sm:inline">{copy.nextFreeBed}</span>
                                </button>
                              )}
                            </div>
                            {duplicateAssignedBy && (
                              <p className="mt-1 text-[11px] font-medium text-rose-600 dark:text-rose-400">
                                {copy.duplicateBedWarning} ({duplicateAssignedBy})
                              </p>
                            )}
                          </div>

                          <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            {copy.monthlyRentLabel}
                            <input
                              type="number"
                              inputMode="numeric"
                              min="1000"
                              placeholder="e.g. 6000"
                              value={tenant.monthlyRent}
                              onChange={(event) => updateTenant(index, { monthlyRent: event.target.value })}
                              className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm tabular-nums text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none dark:border-white/15 dark:bg-slate-950/70 dark:text-white"
                            />
                          </label>
                        </div>

                        {/* Tap-to-mark Payment Status */}
                        <div className="mt-4 rounded-xl border border-slate-200/80 bg-slate-50/80 p-3 dark:border-white/10 dark:bg-slate-950/50">
                          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                            <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                              {copy.rentStatusLabel}
                            </span>

                            <div className="grid grid-cols-3 gap-2 sm:w-auto">
                              <button
                                type="button"
                                aria-pressed={tenant.paymentStatus === 'PAID'}
                                onClick={() => handlePaymentStatusSelect(index, 'PAID')}
                                className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-all ${
                                  tenant.paymentStatus === 'PAID'
                                    ? 'border-emerald-500 bg-emerald-600 text-white shadow-xs dark:border-emerald-400 dark:bg-emerald-600'
                                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-white/5'
                                }`}
                              >
                                <Check className="h-3.5 w-3.5" />
                                <span>{copy.statusPaid}</span>
                              </button>

                              <button
                                type="button"
                                aria-pressed={tenant.paymentStatus === 'PENDING'}
                                onClick={() => handlePaymentStatusSelect(index, 'PENDING')}
                                className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-all ${
                                  tenant.paymentStatus === 'PENDING'
                                    ? 'border-rose-500 bg-rose-600 text-white shadow-xs dark:border-rose-400 dark:bg-rose-600'
                                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-white/5'
                                }`}
                              >
                                <Clock className="h-3.5 w-3.5" />
                                <span>{copy.statusPending}</span>
                              </button>

                              <button
                                type="button"
                                aria-pressed={tenant.paymentStatus === 'PARTIAL'}
                                onClick={() => handlePaymentStatusSelect(index, 'PARTIAL')}
                                className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-all ${
                                  tenant.paymentStatus === 'PARTIAL'
                                    ? 'border-amber-500 bg-amber-600 text-white shadow-xs dark:border-amber-400 dark:bg-amber-600'
                                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-white/5'
                                }`}
                              >
                                <PieChart className="h-3.5 w-3.5" />
                                <span>{copy.statusPartial}</span>
                              </button>
                            </div>
                          </div>

                          {tenant.paymentStatus === 'PAID' ? (
                            <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-300">{copy.paidHint}</p>
                          ) : (
                            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end sm:gap-4">
                              <label className="text-xs font-medium text-slate-700 dark:text-slate-300 sm:w-56">
                                {copy.pendingBalanceLabel}
                                <input
                                  type="number"
                                  inputMode="numeric"
                                  min="0"
                                  placeholder="e.g. 2500"
                                  value={tenant.openingBalance}
                                  onChange={(event) =>
                                    updateTenant(index, {
                                      openingBalance: event.target.value,
                                      dueDate: tenant.dueDate || getTodayIso(),
                                    })
                                  }
                                  className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm tabular-nums text-slate-900 focus:border-emerald-500 focus:outline-none dark:border-white/15 dark:bg-slate-900 dark:text-white"
                                />
                              </label>
                              <p className="pb-1 text-xs text-slate-500 dark:text-slate-400">
                                {copy.pendingBalanceHint(rentNumber, pendingNumber)}
                              </p>
                            </div>
                          )}
                        </div>

                        {/* + More details toggle */}
                        <div className="mt-3">
                          <button
                            type="button"
                            aria-expanded={detailsOpen}
                            onClick={() => toggleDetails(tenant.key)}
                            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-white/5"
                          >
                            <span>{detailsOpen ? copy.moreDetailsHide : copy.moreDetailsShow}</span>
                          </button>

                          {detailsOpen && (
                            <div className="mt-2.5 grid gap-3 border-t border-slate-200 pt-3 sm:grid-cols-3 dark:border-white/10">
                              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                                {copy.emailLabel}
                                <input
                                  type="email"
                                  placeholder={copy.emailPlaceholder}
                                  value={tenant.email}
                                  onChange={(event) => updateTenant(index, { email: event.target.value })}
                                  className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm dark:border-white/15 dark:bg-slate-950/70 dark:text-white"
                                />
                              </label>
                              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                                {copy.joinDateLabel}
                                <input
                                  type="date"
                                  value={tenant.joinDate}
                                  onChange={(event) => updateTenant(index, { joinDate: event.target.value })}
                                  className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm dark:border-white/15 dark:bg-slate-950/70 dark:text-white"
                                />
                              </label>
                              <div>
                                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                                  {copy.dueDateLabel}
                                  <input
                                    type="date"
                                    value={tenant.dueDate}
                                    onChange={(event) => updateTenant(index, { dueDate: event.target.value })}
                                    className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm dark:border-white/15 dark:bg-slate-950/70 dark:text-white"
                                  />
                                </label>
                                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                                  {copy.dueDateAutoHint}
                                </p>
                              </div>
                            </div>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </section>

                {/* Optional Past Payments Accordion (not forced upfront) */}
                <section className="rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-[#0E1B24]/90">
                  <button
                    type="button"
                    aria-expanded={pastPaymentsOpen}
                    onClick={() => setPastPaymentsOpen((open) => !open)}
                    className="flex min-h-12 w-full items-center justify-between gap-3 px-4 py-3 text-left"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900 dark:text-white">
                        {copy.pastPaymentsTitle}
                      </span>
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-white/10 dark:text-slate-300">
                        {copy.pastPaymentsOptional}
                      </span>
                      {payments.length > 0 && (
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">
                          {payments.length}
                        </span>
                      )}
                    </div>
                    {pastPaymentsOpen ? (
                      <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                    )}
                  </button>

                  {pastPaymentsOpen && (
                    <div className="space-y-3 border-t border-slate-200 px-4 py-3.5 dark:border-white/10">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <p className="text-xs text-slate-500 dark:text-slate-400">{copy.pastPaymentsDesc}</p>
                        <button
                          type="button"
                          onClick={() => {
                            setPayments((current) => [
                              ...current,
                              { tenantKey: tenants[0]?.key || '', amount: '', paidAt: '', method: 'UNKNOWN', reference: '' },
                            ]);
                            resetReview();
                          }}
                          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/5"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          <span>{copy.addPastPayment}</span>
                        </button>
                      </div>

                      {payments.length === 0 ? (
                        <p className="text-xs text-slate-500 dark:text-slate-400">{copy.noPastPayments}</p>
                      ) : (
                        payments.map((payment, index) => (
                          <div
                            key={index}
                            className="grid gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-2 lg:grid-cols-5 dark:bg-slate-950/60"
                          >
                            <Select
                              aria-label={copy.pastPaymentStudentLabel}
                              value={payment.tenantKey}
                              onChange={(event) => updatePayment(index, { tenantKey: event.target.value })}
                              className="min-h-10 rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-white/15 dark:bg-slate-900"
                            >
                              {studentOptions.map((option) => (
                                <option key={option.key} value={option.key}>
                                  {option.label}
                                </option>
                              ))}
                            </Select>
                            <input
                              aria-label={copy.pastPaymentAmountAria}
                              type="number"
                              min="1"
                              value={payment.amount}
                              onChange={(event) => updatePayment(index, { amount: event.target.value })}
                              placeholder="₹ Amount"
                              className="min-h-10 rounded-lg border border-slate-300 bg-white px-2.5 text-sm dark:border-white/15 dark:bg-slate-900"
                            />
                            <input
                              aria-label={copy.pastPaymentDateAria}
                              type="date"
                              value={payment.paidAt}
                              onChange={(event) => updatePayment(index, { paidAt: event.target.value })}
                              className="min-h-10 rounded-lg border border-slate-300 bg-white px-2.5 text-sm dark:border-white/15 dark:bg-slate-900"
                            />
                            <Select
                              aria-label={copy.pastPaymentMethodAria}
                              value={payment.method}
                              onChange={(event) => updatePayment(index, { method: event.target.value as PaymentDraft['method'] })}
                              className="min-h-10 rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-white/15 dark:bg-slate-900"
                            >
                              <option value="UNKNOWN">{copy.methodUnknown}</option>
                              <option value="CASH">{copy.methodCash}</option>
                              <option value="UPI">{copy.methodUpi}</option>
                              <option value="BANK">{copy.methodBank}</option>
                              <option value="ONLINE">{copy.methodOnline}</option>
                            </Select>
                            <div className="flex gap-2">
                              <input
                                aria-label={copy.pastPaymentRefAria}
                                value={payment.reference}
                                onChange={(event) => updatePayment(index, { reference: event.target.value })}
                                placeholder="Note (optional)"
                                className="min-h-10 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 text-sm dark:border-white/15 dark:bg-slate-900"
                              />
                              <button
                                type="button"
                                aria-label="Remove payment"
                                onClick={() => {
                                  setPayments((current) => current.filter((_, row) => row !== index));
                                  resetReview();
                                }}
                                className="rounded p-2 text-slate-500 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/50"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </section>

                {/* Optional CSV Bulk Import Accordion */}
                <section className="rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-[#0E1B24]/90">
                  <button
                    type="button"
                    aria-expanded={csvImportOpen}
                    onClick={() => setCsvImportOpen((open) => !open)}
                    className="flex min-h-12 w-full items-center justify-between gap-3 px-4 py-3 text-left"
                  >
                    <div className="flex items-center gap-2">
                      <FileSpreadsheet className="h-4 w-4 text-slate-500 dark:text-slate-400" />
                      <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
                        {copy.csvSectionTitle}
                      </span>
                    </div>
                    {csvImportOpen ? (
                      <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                    )}
                  </button>

                  {csvImportOpen && (
                    <div className="space-y-3 border-t border-slate-200 px-4 py-4 dark:border-white/10">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <p className="text-xs text-slate-500 dark:text-slate-400">{copy.csvSectionHint}</p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              downloadCsv('pgmantra-residents-template.csv', [
                                'key',
                                'name',
                                'phone',
                                'email',
                                'floorNumber',
                                'roomNumber',
                                'bedLabel',
                                'joinDate',
                                'monthlyRent',
                                'dueDate',
                                'openingBalance',
                              ])
                            }
                            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/5"
                          >
                            {copy.downloadStudentsCsv}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              downloadCsv('pgmantra-payments-template.csv', [
                                'tenantKey',
                                'amount',
                                'paidAt',
                                'method',
                                'reference',
                              ])
                            }
                            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/5"
                          >
                            {copy.downloadPastPaymentsCsv}
                          </button>
                        </div>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/5">
                          <FileUp className="h-4 w-4" />
                          <span>{uploading === 'tenants' ? copy.readingStudentsCsv : copy.uploadStudentsCsv}</span>
                          <input
                            type="file"
                            accept=".csv,text/csv"
                            className="sr-only"
                            onChange={(event) => {
                              void handleTenantCsv(event.target.files?.[0]);
                              event.currentTarget.value = '';
                            }}
                          />
                        </label>
                        <label className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/5">
                          <FileUp className="h-4 w-4" />
                          <span>
                            {uploading === 'payments' ? copy.readingPastPaymentsCsv : copy.uploadPastPaymentsCsv}
                          </span>
                          <input
                            type="file"
                            accept=".csv,text/csv"
                            className="sr-only"
                            onChange={(event) => {
                              void handlePaymentCsv(event.target.files?.[0]);
                              event.currentTarget.value = '';
                            }}
                          />
                        </label>
                      </div>
                    </div>
                  )}
                </section>
              </>
            )}

            {/* Single Primary CTA */}
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={busy || (!existingData?.totalRecords && tenants.length === 0)}
                onClick={() => void validateSetup()}
                className="min-h-11 w-full rounded-xl bg-[#065F46] px-6 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#064E3B] disabled:opacity-50 sm:w-auto dark:bg-emerald-600 dark:hover:bg-emerald-500"
              >
                {busy ? copy.pleaseWait : copy.reviewButton}
              </button>
            </div>

            {review && (
              <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-white/10 dark:bg-[#0E1B24]/95">
                <div>
                  <h2 className="font-semibold text-slate-900 dark:text-white">{copy.reviewHeading}</h2>
                  <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {review.existingData ? (
                      <>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950/60">
                          <p className="text-xs text-slate-500 dark:text-slate-400">{copy.summaryStudents}</p>
                          <p className="mt-1 font-semibold tabular-nums">
                            {review.existingData.activeTenantCount} / {review.existingData.tenantCount}
                          </p>
                        </div>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950/60">
                          <p className="text-xs text-slate-500 dark:text-slate-400">{copy.existingBills}</p>
                          <p className="mt-1 font-semibold tabular-nums">{review.existingData.invoiceCount}</p>
                        </div>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950/60">
                          <p className="text-xs text-slate-500 dark:text-slate-400">{copy.existingPayments}</p>
                          <p className="mt-1 font-semibold tabular-nums">{review.existingData.paymentCount}</p>
                        </div>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950/60">
                          <p className="text-xs text-slate-500 dark:text-slate-400">{copy.summaryPastPayments}</p>
                          <p className="mt-1 font-semibold tabular-nums">
                            {formatINR(review.existingData.historicalPaymentAmount)}
                          </p>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950/60">
                          <p className="text-xs text-slate-500 dark:text-slate-400">{copy.summaryStudents}</p>
                          <p className="mt-1 font-semibold tabular-nums">{review.summary.tenants}</p>
                        </div>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950/60">
                          <p className="text-xs text-slate-500 dark:text-slate-400">{copy.summaryBedsFilled}</p>
                          <p className="mt-1 font-semibold tabular-nums">{review.summary.occupiedBeds}</p>
                        </div>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950/60">
                          <p className="text-xs text-slate-500 dark:text-slate-400">{copy.summaryPendingBalance}</p>
                          <p className="mt-1 font-semibold tabular-nums">{formatINR(review.summary.outstandingRent)}</p>
                        </div>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950/60">
                          <p className="text-xs text-slate-500 dark:text-slate-400">{copy.summaryPastPayments}</p>
                          <p className="mt-1 font-semibold tabular-nums">{formatINR(review.summary.historicalPayments)}</p>
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {review.issues.length > 0 ? (
                  <div
                    role="alert"
                    className="rounded-lg border border-red-200 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950/30"
                  >
                    <p className="font-semibold text-red-800 dark:text-red-200">{copy.issuesHeading}</p>
                    <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-red-800 dark:text-red-200">
                      {review.issues.map((issue, index) => (
                        <li key={`${issue.rowType}-${issue.rowIndex}-${issue.field}-${index}`}>
                          {issue.rowType === 'tenant'
                            ? copy.studentCardTitle((issue.rowIndex ?? 1) - 1)
                            : issue.rowType === 'payment'
                              ? `${copy.pastPaymentsTitle} #${issue.rowIndex}`
                              : copy.pageTitle}
                          {issue.field ? ` · ${issue.field}` : ''}: {issue.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <div className="space-y-3 border-t border-slate-200 pt-3 dark:border-white/10">
                    <label className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-200">
                      <input
                        type="checkbox"
                        checked={confirmed}
                        onChange={(event) => setConfirmed(event.target.checked)}
                        className="mt-0.5 h-4 w-4 accent-emerald-600"
                      />
                      <span>{existingData?.totalRecords ? copy.confirmAdoptLabel : copy.confirmLabel}</span>
                    </label>
                    <button
                      type="button"
                      disabled={!confirmed || busy}
                      onClick={() => void activateSetup()}
                      className="pg-btn-primary min-h-11 w-full px-6 py-2.5 text-sm disabled:opacity-50 sm:w-auto"
                    >
                      {busy ? copy.finishingButton : copy.finishButton}
                    </button>
                  </div>
                )}
              </section>
            )}
          </>
        )}

        <ConfirmDialog
          open={startFreshConfirmOpen}
          title={copy.startFreshConfirmTitle}
          description={copy.startFreshConfirmDesc}
          confirmLabel={copy.startFreshConfirmBtn}
          cancelLabel={copy.cancelBtn}
          loading={busy}
          onConfirm={() => void activateEmptyHostel()}
          onCancel={() => setStartFreshConfirmOpen(false)}
        />

        <BedPickerModal
          open={pickerTenantIndex !== null}
          beds={beds}
          selectedBedId={pickerTenantIndex !== null ? selectedBedIdsByRow[pickerTenantIndex] : undefined}
          takenBedToStudentLabel={
            pickerTenantIndex !== null ? buildTakenBedMapExcludingRow(pickerTenantIndex) : new Map()
          }
          copy={copy}
          onSelectBed={(bed) => {
            if (pickerTenantIndex !== null) {
              handleAssignBedToRow(pickerTenantIndex, bed);
            }
          }}
          onClose={() => setPickerTenantIndex(null)}
        />
      </div>
    </DashboardLayout>
  );
}
